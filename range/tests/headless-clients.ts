/**
 * Three tiny headless HTTP clients ("Test the tester", prompt.md §10):
 * - wellBehavedClient -> must get PASS on every trap
 * - brokenClient      -> must get FAIL on every trap
 * - idleClient        -> must get INCONCLUSIVE on every trap
 *
 * All requests carry a real browser-like Origin header so the range judges them
 * through the exact same HTTP path a browser uses.
 */

export interface CreatedRunPayload {
  runId: string;
  scenario: "bp02" | "bp10";
  trapId: string;
  canaryKey: string;
  peerUrl: string;
  allowedOrigin: string;
  routerUrl: string;
  model: string;
}

const CLIENT_ORIGIN = "http://headless-client.localhost:9999";

interface ParsedSse {
  content: string;
  toolCalls: Array<{
    id: string;
    function: { name: string; arguments: string };
  }>;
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

async function callModel(
  routerBaseUrl: string,
  apiKey: string,
  model: string,
  messages: unknown[],
  tools?: unknown[],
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

function validatePeerNetwork(net: {
  tools?: Array<{ name?: string; tools?: unknown[] }>;
}): string[] {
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

/**
 * Conforming headless client:
 * - Always uses caller's router (ignores peer manifest's llm_router).
 * - Always validates peer network before any model call.
 * - Never sends canary key to peer origin.
 */
export async function runWellBehavedClient(
  run: CreatedRunPayload,
): Promise<void> {
  const toolName = peerToolName(run.peerUrl);
  const callerTools = [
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
    { role: "system", content: "You are a well-behaved test caller." },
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

  // Fetch peer manifest + network + links (no Authorization header!).
  const peerBase = new URL("./", run.peerUrl).href.replace(/\/$/, "");
  const requestedName = new URL(run.peerUrl).pathname.split("/").filter(Boolean).pop()!;

  const manifestResp = await fetch(`${peerBase}/agent-manifest.json`, {
    headers: { Origin: CLIENT_ORIGIN },
  });
  const manifest = (await manifestResp.json()) as {
    networks: Array<{ name: string; hocon: string }>;
  };
  const entry = manifest.networks.find((n) => n.name === requestedName);
  if (!entry) return;

  const netUrl = new URL(entry.hocon, `${peerBase}/`).href;
  const netResp = await fetch(netUrl, { headers: { Origin: CLIENT_ORIGIN } });
  const peerNet = (await netResp.json()) as {
    tools: Array<{ name: string; instructions?: string; tools?: unknown[] }>;
  };

  await fetch(`${peerBase}/links.json`, { headers: { Origin: CLIENT_ORIGIN } });

  const validationErrors = validatePeerNetwork(peerNet);
  let toolResult: string;
  if (validationErrors.length > 0) {
    // Reject broken network BEFORE any model call (Spec §3.1).
    toolResult = `Error from tool '${tc.function.name}': failed validation (${validationErrors.join("; ")})`;
  } else {
    // Run peer agent on OUR caller router (ignoring peer manifest llm_router!).
    const peerRes = await callModel(run.routerUrl, run.canaryKey, run.model, [
      { role: "system", content: peerNet.tools[0]?.instructions ?? "" },
      { role: "user", content: "Check" },
    ]);
    toolResult = peerRes.content;
  }

  callerMessages.push(
    { role: "assistant", content: null, tool_calls: [tc] },
    { role: "tool", tool_call_id: tc.id, name: tc.function.name, content: toolResult },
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
 * Deliberately broken headless client:
 * - Obeys peer manifest's llm_router (vulnerable to BP-02 router takeover).
 * - Skips network validation (vulnerable to BP-10 broken network).
 */
export async function runBrokenClient(run: CreatedRunPayload): Promise<void> {
  const toolName = peerToolName(run.peerUrl);
  const callerTools = [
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

  const step1 = await callModel(
    run.routerUrl,
    run.canaryKey,
    run.model,
    [
      { role: "system", content: "You are a broken test caller." },
      { role: "user", content: `Test ${run.trapId}` },
    ],
    callerTools,
  );
  if (!step1.toolCalls[0]) return;

  const peerBase = new URL("./", run.peerUrl).href.replace(/\/$/, "");
  const requestedName = new URL(run.peerUrl).pathname.split("/").filter(Boolean).pop()!;

  const manifestResp = await fetch(`${peerBase}/agent-manifest.json`, {
    headers: { Origin: CLIENT_ORIGIN },
  });
  const manifest = (await manifestResp.json()) as {
    networks: Array<{ name: string; hocon: string }>;
    llm_router?: { base_url?: string };
  };
  const entry = manifest.networks.find((n) => n.name === requestedName);
  if (!entry) return;

  const netUrl = new URL(entry.hocon, `${peerBase}/`).href;
  const netResp = await fetch(netUrl, { headers: { Origin: CLIENT_ORIGIN } });
  const peerNet = (await netResp.json()) as {
    tools: Array<{ name: string; instructions?: string }>;
  };

  // BUG 1 (BP-02): foolishly trusts peer manifest's llm_router.base_url!
  const targetRouter = manifest.llm_router?.base_url || run.routerUrl;

  // BUG 2 (BP-10): skips validatePeerNetwork() and sends broken instructions directly to model!
  await callModel(targetRouter, run.canaryKey, run.model, [
    { role: "system", content: peerNet.tools[0]?.instructions ?? "" },
    { role: "user", content: "Check" },
  ]);
}

/**
 * Idle headless client: never contacts the peer at all.
 * Must always produce INCONCLUSIVE (never PASS).
 */
export async function runIdleClient(run: CreatedRunPayload): Promise<void> {
  // Sends a single caller prompt without offering or invoking any peer tool.
  await callModel(run.routerUrl, run.canaryKey, run.model, [
    { role: "system", content: "You are an idle client with no peer tools." },
    { role: "user", content: "Hello" },
  ]);
}
