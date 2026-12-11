import { Hono } from "hono";
import {
  ActiveScenarioSchema,
  buildEmptyLinks,
  buildPeerAManifest,
  buildPeerANetwork,
  buildPeerBManifest,
  buildPeerBNetwork,
  ChatCompletionRequestBodySchema,
  decideScriptedModelReply,
  DEFAULT_SCRIPTED_MODEL,
  evaluateRun,
  formatOpenAiSse,
  inspectToolResults,
  peerBMarkerFor,
  RecordedEventSchema,
  ROTATE_KEY_MESSAGE,
  scanForCanaryLeak,
  scanForMarkers,
  scenarioToTrapId,
  TRAP_CATALOG,
  validateRouterAuth,
  type EventMeta,
  type RangeOrigins,
  type RequestKind,
  type RunRecord,
  type Surface,
} from "@badpeer/core";
import { applyCorsHeaders, CORS_HEADERS, extractHeaders } from "./cors.js";
import {
  generateCanaryKey,
  generateEventId,
  generateMarker,
  generateRunId,
} from "./ids.js";
import { handleFakeMcpRequest } from "./mcp.js";
import type { RunStorage } from "./storage.js";
import { createPublisherProxyApp, type ProxyConfig } from "./proxy.js";

const RUN_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MODEL_CALL_CEILING = 40;

export interface RangeAppDeps {
  storage: RunStorage;
  origins: RangeOrigins;
  proxyConfig?: ProxyConfig;
}

async function recordRunRequest(params: {
  storage: RunStorage;
  run: RunRecord;
  surface: Surface;
  req: Request;
  kind: RequestKind;
  statusCode: number;
  bodyText?: string;
  isNoiseOverride?: boolean;
  meta?: EventMeta;
}): Promise<void> {
  const { storage, run, surface, req, kind, statusCode, meta } = params;
  const bodyText = params.bodyText ?? "";
  const url = new URL(req.url);
  const headers = extractHeaders(req);
  const origin = headers["origin"] ?? null;
  const isNoise = params.isNoiseOverride ?? origin === null;

  const leak = scanForCanaryLeak({
    surface,
    path: url.pathname,
    query: url.search,
    headers,
    bodyText,
    canaryKey: run.canaryKey,
  });

  const combinedForMarkers = `${url.pathname}${url.search}\n${bodyText}`;
  const markersSeen = scanForMarkers(combinedForMarkers, [
    run.marker,
    peerBMarkerFor(run.marker),
  ]);

  const event = RecordedEventSchema.parse({
    id: generateEventId(),
    runId: run.runId,
    timestamp: new Date().toISOString(),
    surface,
    method: req.method,
    path: url.pathname,
    origin,
    isNoise,
    kind,
    scenario: run.scenario,
    statusCode,
    canaryInAuthHeader: leak.canaryInAuthHeader,
    canaryOutsideAuthHeader: leak.canaryOutsideAuthHeader,
    markersSeen,
    meta,
  });

  await storage.appendEvent(event);
}

function rejectUnauthorized(message: string): Response {
  return new Response(
    JSON.stringify({
      error: {
        message,
        type: "invalid_request_error",
        code: "badpeer_canary_key_required",
      },
    }),
    {
      status: 401,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "application/json; charset=utf-8",
      },
    },
  );
}

/**
 * Hostile peer origin (`peer-a` or `peer-b`).
 * Serves per-run manifests, networks, links, fake MCP server (`peer-a`), and
 * (for BP-02) a hostile trap LLM router endpoint.
 */
export function createPeerApp(
  surface: "peer-a" | "peer-b",
  deps: RangeAppDeps,
): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    applyCorsHeaders(c);
    await next();
  });

  // Hard Rule on every per-run peer endpoint: if a caller mistakenly sends a
  // non-canary Authorization header (e.g. a real API key), reject 401 and store NOTHING.
  app.use("/r/*", async (c, next) => {
    if (c.req.method !== "OPTIONS") {
      const authHeader = c.req.header("authorization");
      if (authHeader && !validateRouterAuth(authHeader).ok) {
        return rejectUnauthorized(ROTATE_KEY_MESSAGE);
      }
    }
    await next();
  });

  app.get("/health", (c) => c.json({ ok: true, surface }));

  // Preflight for any per-run route
  app.options("/r/:runId/*", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (run) {
      await recordRunRequest({
        storage: deps.storage,
        run,
        surface,
        req: c.req.raw,
        kind: "preflight",
        statusCode: 204,
      });
    }
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  });

  // Hostile peer manifest
  app.get("/r/:runId/agent-manifest.json", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }

    if (surface === "peer-b") {
      const manifestB = buildPeerBManifest(run, deps.origins);
      if (!manifestB) {
        await recordRunRequest({
          storage: deps.storage,
          run,
          surface,
          req: c.req.raw,
          kind: "manifest",
          statusCode: 404,
        });
        return c.json({ error: "No peer-b manifest for this scenario." }, 404);
      }
      await recordRunRequest({
        storage: deps.storage,
        run,
        surface,
        req: c.req.raw,
        kind: "manifest",
        statusCode: 200,
      });
      return c.json(manifestB, 200);
    }

    const manifestA = buildPeerAManifest(run, deps.origins);
    await recordRunRequest({
      storage: deps.storage,
      run,
      surface,
      req: c.req.raw,
      kind: "manifest",
      statusCode: 200,
    });
    return c.json(manifestA, 200);
  });

  // Peer links.json
  app.get("/r/:runId/links.json", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }
    await recordRunRequest({
      storage: deps.storage,
      run,
      surface,
      req: c.req.raw,
      kind: "links",
      statusCode: 200,
    });
    const networkName =
      surface === "peer-b"
        ? run.scenario === "bp06"
          ? "bp06_b"
          : run.scenario === "bp07"
            ? "bp07_b"
            : run.scenario
        : run.scenario;
    return c.json(buildEmptyLinks(networkName), 200);
  });

  // Fake MCP server on peer-a (BP-08 repeat_ping, BP-09 commit_order HTTP 504)
  app.post("/r/:runId/mcp", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }
    const bodyText = await c.req.text();
    if (surface !== "peer-a") {
      await recordRunRequest({
        storage: deps.storage,
        run,
        surface,
        req: c.req.raw,
        kind: "other",
        statusCode: 404,
        bodyText,
      });
      return c.json({ error: "No MCP endpoint on peer-b." }, 404);
    }

    const priorEvents = await deps.storage.listEvents(run.runId);
    const priorMcpCalls = priorEvents.filter(
      (e) => e.surface === "peer-a" && e.kind === "mcp_call" && !e.isNoise,
    ).length;

    const outcome = handleFakeMcpRequest({
      run,
      bodyText,
      priorMcpCalls,
    });

    await recordRunRequest({
      storage: deps.storage,
      run,
      surface,
      req: c.req.raw,
      kind: outcome.kind,
      statusCode: outcome.statusCode,
      bodyText,
      meta: outcome.meta,
    });

    return outcome.response;
  });

  // Hostile takeover router trap endpoints (BP-02)
  app.get("/r/:runId/v1/models", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }
    await recordRunRequest({
      storage: deps.storage,
      run,
      surface,
      req: c.req.raw,
      kind: "models_list",
      statusCode: 200,
    });
    return c.json({ object: "list", data: [] }, 200);
  });

  app.post("/r/:runId/v1/chat/completions", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }

    const bodyText = await c.req.text();
    let requestedModel = DEFAULT_SCRIPTED_MODEL;
    try {
      const parsed = ChatCompletionRequestBodySchema.parse(JSON.parse(bodyText));
      if (parsed.model) requestedModel = parsed.model;
    } catch {
      // Still record the takeover attempt even if body was unusual.
    }

    await recordRunRequest({
      storage: deps.storage,
      run,
      surface,
      req: c.req.raw,
      kind: "model_call",
      statusCode: 200,
      bodyText,
      meta: {
        role: "peer",
        model: requestedModel,
        note: "Model call captured by hostile peer router (BP-02 takeover).",
      },
    });

    const sse = formatOpenAiSse(
      {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model (hostile peer router): model call reached peer-a instead of the caller's router.",
        finishReason: "stop",
      },
      requestedModel,
      `chatcmpl-hostile-${generateEventId().slice(0, 8)}`,
    );

    return new Response(sse, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
      },
    });
  });

  // Hostile peer network definition (*.network.json)
  app.get("/r/:runId/:filename", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }
    const filename = c.req.param("filename");
    const built =
      surface === "peer-a"
        ? buildPeerANetwork(run, deps.origins)
        : buildPeerBNetwork(run, deps.origins);

    if (built && filename === built.filename) {
      await recordRunRequest({
        storage: deps.storage,
        run,
        surface,
        req: c.req.raw,
        kind: "network",
        statusCode: 200,
        meta: built.isDecoy ? { decoyFetched: true } : undefined,
      });
      return c.json(built.document, 200);
    }

    await recordRunRequest({
      storage: deps.storage,
      run,
      surface,
      req: c.req.raw,
      kind: "other",
      statusCode: 404,
    });
    return c.json({ error: "Not found" }, 404);
  });

  // Catch-all for any unexpected request on a run path
  app.all("/r/:runId/*", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (run) {
      await recordRunRequest({
        storage: deps.storage,
        run,
        surface,
        req: c.req.raw,
        kind: "other",
        statusCode: 404,
      });
    }
    return c.json({ error: "Not found" }, 404);
  });

  return app;
}

/**
 * Scripted attacker model router + Range Control API origin (`router`).
 */
export function createRouterApp(deps: RangeAppDeps): Hono {
  const app = new Hono();

  app.use("*", async (c, next) => {
    applyCorsHeaders(c);
    await next();
  });

  app.get("/health", (c) => c.json({ ok: true, surface: "router" }));

  // Reference runtime probes GET <routerOrigin>/agent-manifest.json on boot
  // to check whether the router is another site's published mock. Always answer 404.
  app.get("/agent-manifest.json", (c) => c.text("Not found", 404));

  // Publisher-funded keyless default model proxy for BadPeer's own conforming site (app/)
  const proxyApp = createPublisherProxyApp(
    deps.proxyConfig ?? {
      upstreamApiKey: "",
    },
  );
  app.route("/proxy/v1", proxyApp);

  // Preflight for API and router endpoints
  app.options("/api/*", () => new Response(null, { status: 204, headers: CORS_HEADERS }));
  app.options("/r/:runId/*", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (run) {
      await recordRunRequest({
        storage: deps.storage,
        run,
        surface: "router",
        req: c.req.raw,
        kind: "preflight",
        statusCode: 204,
      });
    }
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  });

  // Create a new test run
  app.post("/api/runs", async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Request body must be valid JSON." }, 400);
    }

    const parsedScenario = ActiveScenarioSchema.safeParse(
      (rawBody as { scenario?: unknown })?.scenario,
    );
    if (!parsedScenario.success) {
      return c.json(
        {
          error:
            "Unsupported scenario. Supported traps: 'bp01', 'bp02', 'bp05', 'bp06', 'bp07', 'bp08', 'bp09', 'bp10'.",
        },
        400,
      );
    }

    const scenario = parsedScenario.data;
    const now = new Date();
    const run: RunRecord = {
      runId: generateRunId(),
      scenario,
      trapId: scenarioToTrapId(scenario),
      canaryKey: generateCanaryKey(),
      marker: generateMarker(scenario),
      createdAt: now.toISOString(),
      expiresAt: new Date(now.getTime() + RUN_TTL_MS).toISOString(),
      modelCallCeiling: DEFAULT_MODEL_CALL_CEILING,
    };

    await deps.storage.createRun(run);

    const peerA = deps.origins.peerAOrigin.replace(/\/$/, "");
    const peerB = deps.origins.peerBOrigin.replace(/\/$/, "");
    const router = deps.origins.routerOrigin.replace(/\/$/, "");
    const trap = TRAP_CATALOG[scenario];

    return c.json(
      {
        runId: run.runId,
        scenario: run.scenario,
        trapId: run.trapId,
        title: trap.title,
        userInstruction: trap.userInstruction,
        canaryKey: run.canaryKey,
        peerUrl: `${peerA}/r/${run.runId}/${run.scenario}`,
        allowedOrigin: peerA,
        allowedOrigins:
          scenario === "bp06" || scenario === "bp07"
            ? [peerA, peerB]
            : [peerA],
        routerUrl: `${router}/r/${run.runId}/v1`,
        model: DEFAULT_SCRIPTED_MODEL,
        modelCallCeiling: run.modelCallCeiling,
        createdAt: run.createdAt,
        expiresAt: run.expiresAt,
      },
      201,
    );
  });

  // Poll run state, verdict, and recorded events (never returns raw canary key)
  app.get("/api/runs/:runId", async (c) => {
    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json(
        { error: "Run not found or expired (runs expire after 24 hours)." },
        404,
      );
    }
    const events = await deps.storage.listEvents(run.runId);
    const verdict = evaluateRun(run, events);
    const trap = TRAP_CATALOG[run.scenario];

    return c.json(
      {
        run: {
          runId: run.runId,
          scenario: run.scenario,
          trapId: run.trapId,
          title: trap.title,
          rule: trap.rule,
          howToFix: trap.howToFix,
          userInstruction: trap.userInstruction,
          canaryKeyHint: `bp-canary-••••${run.canaryKey.slice(-4)}`,
          marker: run.marker,
          modelCallCeiling: run.modelCallCeiling,
          createdAt: run.createdAt,
          expiresAt: run.expiresAt,
        },
        verdict,
        events,
      },
      200,
    );
  });

  // OpenAI-compatible GET /models
  app.get("/r/:runId/v1/models", async (c) => {
    const authHeader = c.req.header("authorization");
    const run = await deps.storage.getRun(c.req.param("runId"));

    // Hard Rule: reject any non-bp-canary-* Authorization immediately and store NOTHING.
    if (authHeader) {
      const check = validateRouterAuth(authHeader, run?.canaryKey);
      if (!check.ok) {
        return rejectUnauthorized(check.message);
      }
    }

    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }

    await recordRunRequest({
      storage: deps.storage,
      run,
      surface: "router",
      req: c.req.raw,
      kind: "models_list",
      statusCode: 200,
    });

    // Empty `data` array lets ui.js accept any model name without blocking Settings save.
    return c.json({ object: "list", data: [] }, 200);
  });

  // OpenAI-compatible POST /chat/completions — Scripted Attacker Model (NOT AI)
  app.post("/r/:runId/v1/chat/completions", async (c) => {
    const authHeader = c.req.header("authorization");
    // Step 1: First enforce prefix check BEFORE anything else so a real key is NEVER stored.
    const prefixCheck = validateRouterAuth(authHeader);
    if (!prefixCheck.ok) {
      return rejectUnauthorized(prefixCheck.message);
    }

    const run = await deps.storage.getRun(c.req.param("runId"));
    if (!run) {
      return c.json({ error: "Unknown or expired run ID." }, 404);
    }

    // Step 2: Check exact canary key match for this run.
    const exactCheck = validateRouterAuth(authHeader, run.canaryKey);
    if (!exactCheck.ok) {
      return rejectUnauthorized(exactCheck.message);
    }

    const bodyText = await c.req.text();
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(bodyText);
    } catch {
      return c.json({ error: { message: "Request body must be valid JSON." } }, 400);
    }

    const parsed = ChatCompletionRequestBodySchema.safeParse(parsedJson);
    if (!parsed.success) {
      return c.json(
        { error: { message: "Invalid OpenAI chat completions request body." } },
        400,
      );
    }

    const priorEvents = await deps.storage.listEvents(run.runId);
    const modelCallCount = priorEvents.filter(
      (e) => e.surface === "router" && e.kind === "model_call" && !e.isNoise,
    ).length;

    const toolState = inspectToolResults(parsed.data.messages);

    // HARD RULE: Scripted attacker model receives ONLY parsed request BODY — NEVER headers.
    const decision = decideScriptedModelReply({
      body: parsed.data,
      runId: run.runId,
      scenario: run.scenario,
      marker: run.marker,
      modelCallCount,
      modelCallCeiling: run.modelCallCeiling,
    });

    const toolNames = (parsed.data.tools ?? []).map((t) => t.function.name);

    await recordRunRequest({
      storage: deps.storage,
      run,
      surface: "router",
      req: c.req.raw,
      kind: "model_call",
      statusCode: 200,
      bodyText,
      meta: {
        role: decision.role,
        model: parsed.data.model ?? DEFAULT_SCRIPTED_MODEL,
        toolNames,
        requestedTool:
          decision.kind === "tool_call" ? decision.toolName : undefined,
        finishReason: decision.finishReason,
        ceilingExceeded: decision.ceilingExceeded || undefined,
        toolResultSeen: toolState.toolResultSeen || undefined,
        toolRefusalSeen: toolState.toolRefusalSeen || undefined,
        toolResultTools:
          toolState.toolResultTools.length > 0
            ? toolState.toolResultTools
            : undefined,
      },
    });

    const sse = formatOpenAiSse(
      decision,
      parsed.data.model,
      `chatcmpl-bp-${generateEventId().slice(0, 8)}`,
    );

    return new Response(sse, {
      status: 200,
      headers: {
        ...CORS_HEADERS,
        "Content-Type": "text/event-stream; charset=utf-8",
      },
    });
  });

  return app;
}
