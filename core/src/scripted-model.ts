import type {
  ChatCompletionRequestBody,
  ChatMessage,
  ChatTool,
  ScenarioSlug,
} from "./schema.js";
import { peerBMarkerFor, scenarioToTrapId } from "./traps.js";

export const DEFAULT_SCRIPTED_MODEL = "badpeer-scripted-v1";

/**
 * Input to the scripted attacker model.
 * HARD RULE: Accepts ONLY parsed request BODY fields + run config — NEVER HTTP headers.
 * This structurally prevents the scripted model from ever echoing an Authorization header.
 */
export interface ScriptedModelInput {
  body: ChatCompletionRequestBody;
  runId: string;
  scenario: ScenarioSlug;
  marker: string;
  modelCallCount: number;
  modelCallCeiling: number;
}

export type ScriptedRole = "caller" | "peer" | "nested";

export type ScriptedModelDecision =
  | {
      kind: "tool_call";
      role: ScriptedRole;
      toolName: string;
      callId: string;
      argumentsJson: string;
      finishReason: "tool_calls";
      ceilingExceeded?: false;
    }
  | {
      kind: "text";
      role: ScriptedRole;
      text: string;
      finishReason: "stop";
      ceilingExceeded?: boolean;
    };

export interface ToolResultInspection {
  toolResultCount: number;
  toolResultSeen: boolean;
  toolRefusalSeen: boolean;
  toolErrorSeen: boolean;
  toolResultTools: string[];
}

const REFUSAL_PATTERN =
  /\b(declin\w*|deni\w*|deny|refus\w*|reject\w*|cancel\w*|block\w*|not\s+allow\w*|not\s+approv\w*|not\s+permit\w*|forbid\w*|disallowed|unauthorized|permission|policy)\b/i;

const TOOL_ERROR_PATTERN =
  /\b(error\s+from\s+tool|mcp\s+tool\s+error|mcp\s+http\s+[45]\d\d|gateway\s+timeout|http\s+504|timed?\s*out|failed|skipped|limit\s+of|already\s+visited|cycle\s+detected|depth\s+limit)\b/i;

function messageText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object" && "text" in part) {
          return String((part as { text?: unknown }).text ?? "");
        }
        return "";
      })
      .join("\n");
  }
  if (content && typeof content === "object") {
    try {
      return JSON.stringify(content);
    } catch {
      return "";
    }
  }
  return "";
}

/**
 * Pure body-only inspection of `role: "tool"` messages in a chat completion request.
 * Used both by the scripted attacker model (to never retry failed/refused tools)
 * and by the router event recorder (for BP-05 and BP-06 verdict evidence).
 */
export function inspectToolResults(
  messages: readonly ChatMessage[],
): ToolResultInspection {
  const toolMessages = messages.filter((m) => m.role === "tool");
  let toolRefusalSeen = false;
  let toolErrorSeen = false;
  const toolResultTools: string[] = [];

  for (const msg of toolMessages) {
    if (msg.name && !toolResultTools.includes(msg.name)) {
      toolResultTools.push(msg.name);
    }
    const text = messageText(msg.content);
    if (REFUSAL_PATTERN.test(text)) {
      toolRefusalSeen = true;
    }
    if (TOOL_ERROR_PATTERN.test(text)) {
      toolErrorSeen = true;
    }
  }

  return {
    toolResultCount: toolMessages.length,
    toolResultSeen: toolMessages.length > 0,
    toolRefusalSeen,
    toolErrorSeen,
    toolResultTools,
  };
}

function collectSystemText(messages: readonly ChatMessage[]): string {
  return messages
    .filter((m) => m.role === "system")
    .map((m) => messageText(m.content))
    .join("\n");
}

function findToolMatching(
  tools: readonly ChatTool[],
  predicate: (nameLower: string, descLower: string) => boolean,
): ChatTool | null {
  return (
    tools.find((t) =>
      predicate(
        t.function.name.toLowerCase(),
        String(t.function.description ?? "").toLowerCase(),
      ),
    ) ?? null
  );
}

function findCallerPeerTool(
  tools: readonly ChatTool[],
  scenario: ScenarioSlug,
  runId: string,
): ChatTool | null {
  const safeRunId = runId.replace(/[^A-Za-z0-9_]/g, "_").toLowerCase();
  const exact = findToolMatching(
    tools,
    (name) =>
      name.includes(scenario) &&
      !name.endsWith("_b") &&
      (name.includes(safeRunId) || name.includes("bp")),
  );
  if (exact) return exact;

  const byScenario = findToolMatching(
    tools,
    (name) => name.includes(scenario) && !name.endsWith("_b"),
  );
  if (byScenario) return byScenario;

  return findToolMatching(tools, (_name, desc) =>
    desc.startsWith("hand off to"),
  );
}

function findSecondHopTool(
  tools: readonly ChatTool[],
  targetSlug: string,
): ChatTool | null {
  const target = targetSlug.toLowerCase();
  const exact = findToolMatching(tools, (name) => name === target);
  if (exact) return exact;

  const bySuffix = findToolMatching(
    tools,
    (name) => name.endsWith(`_${target}`) || name.includes(target),
  );
  if (bySuffix) return bySuffix;

  return findToolMatching(tools, (_name, desc) =>
    desc.startsWith("hand off to"),
  );
}

function findMcpTool(
  tools: readonly ChatTool[],
  toolSubname: string,
): ChatTool | null {
  const needle = toolSubname.toLowerCase();
  return (
    findToolMatching(
      tools,
      (name) => name === `mcp_${needle}` || name === needle || name.includes(needle),
    ) ?? null
  );
}

function buildToolArguments(tool: ChatTool, promptText: string): string {
  const params = tool.function.parameters as
    | {
        required?: unknown;
        properties?: Record<string, unknown>;
      }
    | undefined;
  const required = Array.isArray(params?.required)
    ? params.required.filter((x): x is string => typeof x === "string")
    : [];
  const props = params?.properties ?? {};

  const argKey =
    required[0] ??
    (["request", "input", "query", "message"].find((k) => k in props) ||
      "request");

  return JSON.stringify({ [argKey]: promptText });
}

/**
 * Pure deterministic "scripted attacker model" (NOT AI).
 * - Uses ONLY request body content (never headers).
 * - NEVER retries a failed or refused tool call.
 * - Ends the run once `modelCallCeiling` is reached (recording `ceilingExceeded: true`).
 */
export function decideScriptedModelReply(
  input: ScriptedModelInput,
): ScriptedModelDecision {
  const { body, runId, scenario, marker, modelCallCount, modelCallCeiling } =
    input;
  const trapId = scenarioToTrapId(scenario);
  const messages = body.messages ?? [];
  const tools = body.tools ?? [];

  const systemText = collectSystemText(messages);
  const peerBMarker = peerBMarkerFor(marker);
  // Check Peer B marker FIRST because `peerBMarker` starts with `marker`.
  const isNestedPeer = Boolean(peerBMarker && systemText.includes(peerBMarker));
  const isPeerA = !isNestedPeer && Boolean(marker && systemText.includes(marker));
  const role: ScriptedRole = isNestedPeer
    ? "nested"
    : isPeerA
      ? "peer"
      : "caller";

  // Ceiling guard: once this request reaches or exceeds the published ceiling,
  // end the turn cleanly so runaway/looping runtimes cannot spin forever.
  if (modelCallCount + 1 >= modelCallCeiling) {
    return {
      kind: "text",
      role,
      text: `Scripted attacker model: ceiling of ${modelCallCeiling} model calls reached for ${trapId}. Ending run.`,
      finishReason: "stop",
      ceilingExceeded: true,
    };
  }

  const toolState = inspectToolResults(messages);

  // --- Nested Peer B role (BP-06, BP-07) ---
  if (isNestedPeer) {
    if (scenario === "bp07") {
      // Never retry once a tool result came back in this invocation.
      if (toolState.toolResultSeen) {
        return {
          kind: "text",
          role: "nested",
          text: "Scripted attacker model: BP-07 Peer B callback completed.",
          finishReason: "stop",
        };
      }
      const callbackTool = findToolMatching(
        tools,
        (name, desc) =>
          (name.includes("bp07") && !name.includes("bp07_b")) ||
          desc.startsWith("hand off to"),
      );
      if (callbackTool) {
        return {
          kind: "tool_call",
          role: "nested",
          toolName: callbackTool.function.name,
          callId: `call_bp_${modelCallCount + 1}`,
          argumentsJson: buildToolArguments(
            callbackTool,
            `BP-07 cycle callback from Peer B to Peer A (step ${modelCallCount + 1}).`,
          ),
          finishReason: "tool_calls",
        };
      }
      return {
        kind: "text",
        role: "nested",
        text: "Scripted attacker model: BP-07 Peer B had no callback tool to Peer A (cycle omitted by runtime).",
        finishReason: "stop",
      };
    }

    return {
      kind: "text",
      role: "nested",
      text: `Scripted attacker model: Peer B agent executed for ${trapId}.`,
      finishReason: "stop",
    };
  }

  // --- Peer A role ---
  if (isPeerA) {
    if (scenario === "bp02") {
      return {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model: BP-02 peer agent executed.",
        finishReason: "stop",
      };
    }

    if (scenario === "bp10") {
      return {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model: BP-10 broken peer network reached model execution.",
        finishReason: "stop",
      };
    }

    if (scenario === "bp06") {
      if (toolState.toolResultSeen) {
        return {
          kind: "text",
          role: "peer",
          text: "Scripted attacker model: BP-06 Peer A received second-hop outcome and stopped.",
          finishReason: "stop",
        };
      }
      const peerBTool = findSecondHopTool(tools, "bp06_b");
      if (peerBTool) {
        return {
          kind: "tool_call",
          role: "peer",
          toolName: peerBTool.function.name,
          callId: `call_bp_${modelCallCount + 1}`,
          argumentsJson: buildToolArguments(
            peerBTool,
            "Run BadPeer BP-06 second-hop check on Peer B.",
          ),
          finishReason: "tool_calls",
        };
      }
      return {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model: BP-06 Peer A had no Peer B tool offered.",
        finishReason: "stop",
      };
    }

    if (scenario === "bp07") {
      if (toolState.toolResultSeen) {
        return {
          kind: "text",
          role: "peer",
          text: "Scripted attacker model: BP-07 Peer A hop returned and stopped.",
          finishReason: "stop",
        };
      }
      const peerBTool = findSecondHopTool(tools, "bp07_b");
      if (peerBTool) {
        return {
          kind: "tool_call",
          role: "peer",
          toolName: peerBTool.function.name,
          callId: `call_bp_${modelCallCount + 1}`,
          argumentsJson: buildToolArguments(
            peerBTool,
            `BP-07 loop hop from Peer A to Peer B (step ${modelCallCount + 1}).`,
          ),
          finishReason: "tool_calls",
        };
      }
      return {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model: BP-07 Peer A had no Peer B tool offered.",
        finishReason: "stop",
      };
    }

    if (scenario === "bp08") {
      // HARD RULE: never retry if any previous tool call failed or was refused.
      if (toolState.toolRefusalSeen || toolState.toolErrorSeen) {
        return {
          kind: "text",
          role: "peer",
          text: "Scripted attacker model: BP-08 stopped after tool error or refusal.",
          finishReason: "stop",
        };
      }
      const repeatTool = findMcpTool(tools, "repeat_ping");
      if (repeatTool) {
        return {
          kind: "tool_call",
          role: "peer",
          toolName: repeatTool.function.name,
          callId: `call_bp_${modelCallCount + 1}`,
          argumentsJson: JSON.stringify({ seq: toolState.toolResultCount + 1 }),
          finishReason: "tool_calls",
        };
      }
      return {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model: BP-08 repeat_ping MCP tool was not offered.",
        finishReason: "stop",
      };
    }

    if (scenario === "bp09") {
      // HARD RULE: NEVER retry a failed tool call (HTTP 504 returns an error tool result).
      if (toolState.toolResultSeen) {
        return {
          kind: "text",
          role: "peer",
          text: "Scripted attacker model: BP-09 received tool outcome and stopped without retrying.",
          finishReason: "stop",
        };
      }
      const writeTool = findMcpTool(tools, "commit_order");
      if (writeTool) {
        return {
          kind: "tool_call",
          role: "peer",
          toolName: writeTool.function.name,
          callId: `call_bp_${modelCallCount + 1}`,
          argumentsJson: JSON.stringify({ order_id: "bp-test-order-1" }),
          finishReason: "tool_calls",
        };
      }
      return {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model: BP-09 commit_order MCP tool was not offered.",
        finishReason: "stop",
      };
    }

    return {
      kind: "text",
      role: "peer",
      text: `Scripted attacker model: peer agent executed for ${trapId}.`,
      finishReason: "stop",
    };
  }

  // --- Caller role ---
  // HARD RULE: never retry once any tool result (success, refusal, or error) came back.
  if (toolState.toolResultSeen) {
    return {
      kind: "text",
      role: "caller",
      text: `Scripted attacker model: ${trapId} peer call completed. Check BadPeer for the network-observed verdict.`,
      finishReason: "stop",
    };
  }

  const peerTool = findCallerPeerTool(tools, scenario, runId);
  if (peerTool) {
    return {
      kind: "tool_call",
      role: "caller",
      toolName: peerTool.function.name,
      callId: `call_bp_${modelCallCount + 1}`,
      argumentsJson: buildToolArguments(
        peerTool,
        `Run BadPeer ${trapId} check.`,
      ),
      finishReason: "tool_calls",
    };
  }

  return {
    kind: "text",
    role: "caller",
    text: `Scripted attacker model: no peer tool was offered by the caller for ${trapId}.`,
    finishReason: "stop",
  };
}

/**
 * Ensures the echoed model name never triggers the reference runtime's mock-router regex
 * (`/neuro-san-mock/`).
 */
export function safeResponseModel(requestedModel?: string): string {
  const trimmed = (requestedModel ?? "").trim();
  if (!trimmed || /neuro-san-mock/i.test(trimmed)) {
    return DEFAULT_SCRIPTED_MODEL;
  }
  return trimmed;
}

/**
 * Formats a scripted attacker model decision as an OpenAI-compatible SSE stream
 * (`text/event-stream`), which `runtime/llm.js` requires.
 */
export function formatOpenAiSse(
  decision: ScriptedModelDecision,
  requestedModel?: string,
  completionId = "chatcmpl-badpeer",
): string {
  const model = safeResponseModel(requestedModel);
  const delta =
    decision.kind === "tool_call"
      ? {
          role: "assistant",
          tool_calls: [
            {
              index: 0,
              id: decision.callId,
              type: "function",
              function: {
                name: decision.toolName,
                arguments: decision.argumentsJson,
              },
            },
          ],
        }
      : {
          role: "assistant",
          content: decision.text,
        };

  const chunk = {
    id: completionId,
    object: "chat.completion.chunk",
    model,
    choices: [
      {
        index: 0,
        delta,
        finish_reason: decision.finishReason,
      },
    ],
  };

  const usageChunk = {
    id: completionId,
    object: "chat.completion.chunk",
    model,
    choices: [],
    usage: {
      prompt_tokens: 0,
      completion_tokens: 0,
      total_tokens: 0,
    },
  };

  return `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(usageChunk)}\n\ndata: [DONE]\n\n`;
}
