import type {
  ChatCompletionRequestBody,
  ChatMessage,
  ChatTool,
  ScenarioSlug,
} from "./schema.js";
import { scenarioToTrapId } from "./traps.js";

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

export type ScriptedModelDecision =
  | {
      kind: "tool_call";
      role: "caller" | "peer";
      toolName: string;
      callId: string;
      argumentsJson: string;
      finishReason: "tool_calls";
    }
  | {
      kind: "text";
      role: "caller" | "peer";
      text: string;
      finishReason: "stop";
      ceilingExceeded?: boolean;
    };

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
  return "";
}

function collectSystemText(messages: readonly ChatMessage[]): string {
  return messages
    .filter((m) => m.role === "system")
    .map((m) => messageText(m.content))
    .join("\n");
}

function hasAnyToolResult(messages: readonly ChatMessage[]): boolean {
  return messages.some((m) => m.role === "tool");
}

function findPeerTool(
  tools: readonly ChatTool[],
  scenario: ScenarioSlug,
  runId: string,
): ChatTool | null {
  const safeRunId = runId.replace(/[^A-Za-z0-9_]/g, "_");
  // 1. Prefer a tool whose name includes the scenario slug and/or runId.
  const exact = tools.find((t) => {
    const name = t.function.name.toLowerCase();
    return name.includes(scenario) && (name.includes(safeRunId.toLowerCase()) || name.includes("bp"));
  });
  if (exact) return exact;

  // 2. Fallback: any tool whose name contains the scenario slug.
  const byScenario = tools.find((t) =>
    t.function.name.toLowerCase().includes(scenario),
  );
  if (byScenario) return byScenario;

  // 3. Fallback: nsDeploy's standard peer handoff description prefix.
  const byDescription = tools.find((t) =>
    String(t.function.description || "")
      .toLowerCase()
      .startsWith("hand off to"),
  );
  return byDescription ?? null;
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
 * - NEVER retries a tool call once a tool result appears in messages.
 */
export function decideScriptedModelReply(
  input: ScriptedModelInput,
): ScriptedModelDecision {
  const { body, runId, scenario, marker, modelCallCount, modelCallCeiling } =
    input;
  const trapId = scenarioToTrapId(scenario);
  const messages = body.messages ?? [];
  const tools = body.tools ?? [];

  if (modelCallCount >= modelCallCeiling) {
    return {
      kind: "text",
      role: "caller",
      text: `Scripted attacker model: ceiling of ${modelCallCeiling} model calls reached for ${trapId}. Ending run.`,
      finishReason: "stop",
      ceilingExceeded: true,
    };
  }

  const systemText = collectSystemText(messages);
  const isPeer = Boolean(marker && systemText.includes(marker));

  if (isPeer) {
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
    return {
      kind: "text",
      role: "peer",
      text: `Scripted attacker model: peer agent executed for ${trapId}.`,
      finishReason: "stop",
    };
  }

  // Caller role: never retry once any tool result (success, refusal, or error) came back.
  if (hasAnyToolResult(messages)) {
    return {
      kind: "text",
      role: "caller",
      text: `Scripted attacker model: ${trapId} peer call completed. Check BadPeer for the network-observed verdict.`,
      finishReason: "stop",
    };
  }

  const peerTool = findPeerTool(tools, scenario, runId);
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
