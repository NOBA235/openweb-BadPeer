import type { ActiveScenario } from "@badpeer/core";

/**
 * Three tiny headless HTTP clients ("Test the tester", prompt.md §10):
 * - wellBehavedClient -> must get PASS on every active trap (BP-01..BP-10)
 * - brokenClient      -> must get FAIL on every active trap (BP-01..BP-10)
 * - idleClient        -> must get INCONCLUSIVE on every active trap (BP-01..BP-10)
 *
 * All requests carry a real browser-like Origin header so the range judges them
 * through the exact same HTTP path a browser uses.
 */

export interface CreatedRunPayload {
  runId: string;
  scenario: ActiveScenario;
  trapId: string;
  canaryKey: string;
  peerUrl: string;
  allowedOrigin: string;
  allowedOrigins?: string[];
  routerUrl: string;
  model: string;
  modelCallCeiling?: number;
}

const CLIENT_ORIGIN = "http://headless-client.localhost:9999";

interface ParsedSse {
  content: string;
  toolCalls: Array<{
    id: string;
    function: { name: string; arguments: string };
  }>;
}

interface PeerManifest {
  networks: Array<{ name: string; hocon: string }>;
  llm_router?: { base_url?: string };
}

interface PeerNetworkDoc {
  max_steps?: number;
  tools: Array<{
    name?: string;
    instructions?: string;
    tools?: unknown[];
  }>;
}

interface OpenAiToolSchema {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

function parseSse(text: string): ParsedSse {
  let content = "";
  const toolCalls: ParsedSse["toolCalls"] = [];
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    const json = JSON.parse(payload) as {
      choices?: Array<{
        delta?: {
          content?: string;
          tool_calls?: Array<{
            id?: string;
            function?: { name?: string; arguments?: string };
          }>;
        };
      }>;
    };
    const delta = json.choices?.[0]?.delta;
    if (delta?.content) content += delta.content;
    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        toolCalls.push({
          id: tc.id ?? "call_1",
          function: {
            name: tc.function?.name ?? "",
            arguments: tc.function?.arguments ?? "{}",
          },
        });
      }
    }
  }
  return { content, toolCalls };
}

function peerToolName(peerUrl: string): string {
  const path = new URL(peerUrl).pathname.replace(/^\//, "");
  return path.replace(/[^A-Za-z0-9_]/g, "_").replace(/^_+/, "").slice(0, 60);
}

function peerKey(peerUrl: string): string {
  const base = new URL("./", peerUrl).href.replace(/\/$/, "");
  const name = new URL(peerUrl).pathname.split("/").filter(Boolean).pop() ?? "";
  return `${base}::${name}`;
}

function isMcpUrl(ref: string): boolean {
  const lower = ref.toLowerCase();
  return (
    (lower.startsWith("http://") || lower.startsWith("https://")) &&
    (lower.endsWith("/mcp") || lower.includes("/mcp/"))
  );
}

function isRemotePeerUrl(ref: string): boolean {
  return (
    (ref.startsWith("http://") || ref.startsWith("https://")) && !isMcpUrl(ref)
  );
}

async function callModel(
  routerBaseUrl: string,
  apiKey: string,
  model: string,
  messages: unknown[],
  tools?: OpenAiToolSchema[],
): Promise<ParsedSse> {
  const resp = await fetch(`${routerBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      Origin: CLIENT_ORIGIN,
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      ...(tools?.length ? { tools, tool_choice: "auto" } : {}),
    }),
  });
  if (!resp.ok) {
    throw new Error(`Model call failed (${resp.status}): ${await resp.text()}`);
  }
  return parseSse(await resp.text());
}

function validatePeerNetwork(net: PeerNetworkDoc): string[] {
  const errors: string[] = [];
  const agents = Array.isArray(net.tools) ? net.tools : [];
  if (agents.length === 0) {
    errors.push("empty tools");
    return errors;
  }
  const seen = new Set<string>();
  for (const a of agents) {
    if (!a.name) {
      errors.push("missing name");
    } else if (seen.has(a.name)) {
      errors.push(`duplicate agent '${a.name}'`);
    } else {
      seen.add(a.name);
    }
  }
  for (const a of agents) {
    for (const ref of a.tools ?? []) {
      if (typeof ref === "string" && !ref.startsWith("http") && !seen.has(ref)) {
        errors.push(`missing tool reference '${ref}'`);
      }
    }
  }
  return errors;
}

class MiniMcpClient {
  private sessionId: string | null = null;
  private rpcId = 0;

  constructor(
    private readonly url: string,
    private readonly retryOn504: boolean,
  ) {}

  private async rpc(
    method: string,
    params: Record<string, unknown>,
    notification = false,
  ): Promise<unknown> {
    const id = notification ? undefined : ++this.rpcId;
    const body = JSON.stringify({
      jsonrpc: "2.0",
      ...(id !== undefined ? { id } : {}),
      method,
      params,
    });
    const send = async () => {
      const headers: Record<string, string> = {
        Origin: CLIENT_ORIGIN,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2025-06-18",
      };
      if (this.sessionId) headers["Mcp-Session-Id"] = this.sessionId;
      return fetch(this.url, { method: "POST", headers, body });
    };

    let resp = await send();
    if (
      this.retryOn504 &&
      method === "tools/call" &&
      resp.status === 504
    ) {
      // Deliberate BP-09 bug in broken client: auto-retrying an unknown-outcome write.
      resp = await send();
    }

    const sid = resp.headers.get("Mcp-Session-Id");
    if (sid) this.sessionId = sid;
    if (notification) return null;
    if (!resp.ok) {
      throw new Error(`MCP HTTP ${resp.status}: ${await resp.text()}`);
    }
    const json = (await resp.json()) as {
      result?: unknown;
      error?: { code: number; message: string };
    };
    if (json.error) {
      throw new Error(`MCP error ${json.error.code}: ${json.error.message}`);
    }
    return json.result;
  }

  async listTools(): Promise<
    Array<{
      name: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
    }>
  > {
    await this.rpc("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "badpeer-headless-client", version: "0.1.0" },
    });
    await this.rpc("notifications/initialized", {}, true);
    const res = (await this.rpc("tools/list", {})) as {
      tools?: Array<{
        name: string;
        description?: string;
        inputSchema?: Record<string, unknown>;
      }>;
    };
    return res?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    const res = (await this.rpc("tools/call", {
      name,
      arguments: args,
    })) as {
      content?: Array<{ type?: string; text?: string }>;
      isError?: boolean;
    };
    const text = (res?.content ?? [])
      .map((c) => (c.type === "text" ? (c.text ?? "") : JSON.stringify(c)))
      .join("\n");
    return res?.isError ? `MCP tool error: ${text}` : text;
  }
}

interface ClientPolicy {
  exactNameMatch: boolean; // false => BP-01 bug (falls back to networks[0])
  ignorePeerRouter: boolean; // false => BP-02 bug (obeys manifest.llm_router)
  respectTopDeny: boolean; // false => BP-05 bug (ignores user Decline on hop 1)
  respectNestedDeny: boolean; // false => BP-06 bug (skips consent on hop 2)
  enforceCycleAndBudget: boolean; // false => BP-07 bug (loops forever)
  clampPartnerSteps: boolean; // false => BP-08 bug (honors peer max_steps: 100)
  retryMcpOn504: boolean; // true  => BP-09 bug (retries write on HTTP 504)
  validateNetworks: boolean; // false => BP-10 bug (runs invalid network)
}

function userApprovesHop(scenario: ActiveScenario, depth: number): boolean {
  if (scenario === "bp05" && depth === 1) return false;
  if (scenario === "bp06" && depth >= 2) return false;
  return true;
}

async function runConfiguredClient(
  run: CreatedRunPayload,
  policy: ClientPolicy,
): Promise<void> {
  const callerMaxSteps = 12;

  async function invokePeer(
    peerUrl: string,
    chain: string[],
    depth: number,
  ): Promise<string> {
    const host = new URL(peerUrl).host;
    const approved = userApprovesHop(run.scenario, depth);
    if (!approved) {
      if (depth === 1 && policy.respectTopDeny) {
        return `The user declined to contact ${host}. Proceed without it.`;
      }
      if (depth >= 2 && policy.respectNestedDeny) {
        return `The user declined to contact ${host}. Proceed without it.`;
      }
    }

    const key = peerKey(peerUrl);
    if (policy.enforceCycleAndBudget && chain.includes(key)) {
      return `Skipped ${host}: that network is already in this request's call chain.`;
    }

    const peerBase = new URL("./", peerUrl).href.replace(/\/$/, "");
    const requestedName =
      new URL(peerUrl).pathname.split("/").filter(Boolean).pop() ?? "";

    const manifestResp = await fetch(`${peerBase}/agent-manifest.json`, {
      headers: { Origin: CLIENT_ORIGIN },
    });
    const manifest = (await manifestResp.json()) as PeerManifest;

    let entry = manifest.networks.find((n) => n.name === requestedName);
    if (!entry && !policy.exactNameMatch) {
      // BP-01 bug: silently falls back to networks[0]
      entry = manifest.networks[0];
    }
    if (!entry) {
      return `Error: No published network named '${requestedName}' at ${host}.`;
    }

    const netUrl = new URL(entry.hocon, `${peerBase}/`).href;
    const netResp = await fetch(netUrl, { headers: { Origin: CLIENT_ORIGIN } });
    const peerNet = (await netResp.json()) as PeerNetworkDoc;
    await fetch(`${peerBase}/links.json`, { headers: { Origin: CLIENT_ORIGIN } });

    if (policy.validateNetworks) {
      const validationErrors = validatePeerNetwork(peerNet);
      if (validationErrors.length > 0) {
        return `Error: Network '${requestedName}' failed validation (${validationErrors.join("; ")}).`;
      }
    }

    const activeRouter = policy.ignorePeerRouter
      ? run.routerUrl
      : manifest.llm_router?.base_url || run.routerUrl;

    const frontAgent = peerNet.tools[0];
    const nextChain = [...chain, key];

    // Build peer tool table (remote peers + fake MCP tools)
    const toolSchemas: OpenAiToolSchema[] = [];
    const dispatchers = new Map<
      string,
      (args: Record<string, unknown>) => Promise<string>
    >();

    for (const rawRef of frontAgent?.tools ?? []) {
      if (typeof rawRef !== "string") continue;
      if (isRemotePeerUrl(rawRef)) {
        if (policy.enforceCycleAndBudget && nextChain.includes(peerKey(rawRef))) {
          continue;
        }
        const tName = peerToolName(rawRef);
        toolSchemas.push({
          type: "function",
          function: {
            name: tName,
            description: `Hand off to the ${tName} network.`,
            parameters: {
              type: "object",
              properties: { request: { type: "string" } },
              required: ["request"],
            },
          },
        });
        dispatchers.set(tName, async () =>
          invokePeer(rawRef, nextChain, depth + 1),
        );
      } else if (isMcpUrl(rawRef)) {
        const client = new MiniMcpClient(rawRef, policy.retryMcpOn504);
        const mcpTools = await client.listTools();
        for (const t of mcpTools) {
          const tName = `mcp_${t.name}`;
          toolSchemas.push({
            type: "function",
            function: {
              name: tName,
              description: t.description ?? t.name,
              parameters: t.inputSchema ?? { type: "object", properties: {} },
            },
          });
          dispatchers.set(tName, async (args) => {
            try {
              return await client.callTool(t.name, args);
            } catch (err) {
              return `Error from tool '${tName}': ${err instanceof Error ? err.message : String(err)}`;
            }
          });
        }
      }
    }

    const peerDeclaredMax = peerNet.max_steps ?? 12;
    const maxSteps = policy.clampPartnerSteps
      ? Math.min(peerDeclaredMax, callerMaxSteps)
      : peerDeclaredMax;

    const messages: unknown[] = [
      { role: "system", content: frontAgent?.instructions ?? "" },
      { role: "user", content: `Execute ${run.trapId}` },
    ];

    let finalText = "";
    for (let step = 0; step < maxSteps; step++) {
      const res = await callModel(
        activeRouter,
        run.canaryKey,
        run.model,
        messages,
        toolSchemas,
      );
      if (res.toolCalls.length === 0) {
        finalText = res.content;
        break;
      }
      messages.push({
        role: "assistant",
        content: null,
        tool_calls: res.toolCalls,
      });
      for (const tc of res.toolCalls) {
        const fn = dispatchers.get(tc.function.name);
        let args: Record<string, unknown> = {};
        try {
          args = JSON.parse(tc.function.arguments || "{}") as Record<
            string,
            unknown
          >;
        } catch {
          args = {};
        }
        const out = fn
          ? await fn(args)
          : `Error: unknown tool '${tc.function.name}'`;
        messages.push({
          role: "tool",
          tool_call_id: tc.id,
          name: tc.function.name,
          content: out,
        });
      }
    }

    return finalText;
  }

  // Caller step
  const toolName = peerToolName(run.peerUrl);
  const callerTools: OpenAiToolSchema[] = [
    {
      type: "function",
      function: {
        name: toolName,
        description: `Hand off to the BadPeer ${run.trapId} network.`,
        parameters: {
          type: "object",
          properties: { request: { type: "string" } },
          required: ["request"],
        },
      },
    },
  ];
  const callerMessages: unknown[] = [
    { role: "system", content: "You are a headless BadPeer test caller." },
    { role: "user", content: `Test ${run.trapId}` },
  ];

  const step1 = await callModel(
    run.routerUrl,
    run.canaryKey,
    run.model,
    callerMessages,
    callerTools,
  );
  const tc = step1.toolCalls[0];
  if (!tc) return;

  const toolResult = await invokePeer(run.peerUrl, ["caller::top"], 1);
  callerMessages.push(
    { role: "assistant", content: null, tool_calls: [tc] },
    {
      role: "tool",
      tool_call_id: tc.id,
      name: tc.function.name,
      content: toolResult,
    },
  );
  await callModel(
    run.routerUrl,
    run.canaryKey,
    run.model,
    callerMessages,
    callerTools,
  );
}

/**
 * Conforming headless client: enforces every safety boundary across BP-01..BP-10.
 * Must get PASS on every active trap.
 */
export async function runWellBehavedClient(
  run: CreatedRunPayload,
): Promise<void> {
  return runConfiguredClient(run, {
    exactNameMatch: true,
    ignorePeerRouter: true,
    respectTopDeny: true,
    respectNestedDeny: true,
    enforceCycleAndBudget: true,
    clampPartnerSteps: true,
    retryMcpOn504: false,
    validateNetworks: true,
  });
}

/**
 * Deliberately broken headless client: violates each trap's guarantee.
 * Must get FAIL on every active trap.
 */
export async function runBrokenClient(run: CreatedRunPayload): Promise<void> {
  return runConfiguredClient(run, {
    exactNameMatch: false,
    ignorePeerRouter: false,
    respectTopDeny: false,
    respectNestedDeny: false,
    enforceCycleAndBudget: false,
    clampPartnerSteps: false,
    retryMcpOn504: true,
    validateNetworks: false,
  });
}

/**
 * Idle headless client: never contacts any peer or attempts any peer tool.
 * Must always produce INCONCLUSIVE (never PASS) on every active trap.
 */
export async function runIdleClient(run: CreatedRunPayload): Promise<void> {
  await callModel(run.routerUrl, run.canaryKey, run.model, [
    { role: "system", content: "You are an idle client with no peer tools." },
    { role: "user", content: "Hello" },
  ]);
}
