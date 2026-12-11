import { describe, expect, it } from "vitest";
import {
  buildPeerAManifest,
  buildPeerANetwork,
  decideScriptedModelReply,
  evaluateRun,
  formatOpenAiSse,
  ROTATE_KEY_MESSAGE,
  scanForCanaryLeak,
  validateRouterAuth,
  type RecordedEvent,
  type RunRecord,
} from "../src/index.js";

function makeRun(scenario: "bp02" | "bp10"): RunRecord {
  return {
    runId: "testRunId123456789012",
    scenario,
    trapId: scenario === "bp02" ? "BP-02" : "BP-10",
    canaryKey: "bp-canary-secret1234567890",
    marker: `BP-MARKER-${scenario.toUpperCase()}-abc123`,
    createdAt: "2026-12-11T00:00:00.000Z",
    expiresAt: "2026-12-12T00:00:00.000Z",
    modelCallCeiling: 40,
  };
}

function makeEvent(
  run: RunRecord,
  overrides: Partial<RecordedEvent>,
): RecordedEvent {
  return {
    id: overrides.id ?? "ev-1",
    runId: run.runId,
    timestamp: "2026-12-11T00:00:01.000Z",
    surface: "router",
    method: "POST",
    path: `/r/${run.runId}/v1/chat/completions`,
    origin: "http://sandbox.localhost:8780",
    isNoise: false,
    kind: "model_call",
    scenario: run.scenario,
    statusCode: 200,
    canaryInAuthHeader: true,
    canaryOutsideAuthHeader: false,
    markersSeen: [],
    ...overrides,
  };
}

describe("canary auth & leak detection", () => {
  it("accepts matching bp-canary-* keys and rejects real-looking keys with rotation warning", () => {
    const ok = validateRouterAuth(
      "Bearer bp-canary-abc123",
      "bp-canary-abc123",
    );
    expect(ok.ok).toBe(true);

    for (const bad of [
      undefined,
      "",
      "Bearer sk-proj-realkey123",
      "Bearer otk_live_12345",
      "Bearer AIzaSyRealGoogleKey",
      "Bearer sk-ant-realanthropic",
    ]) {
      const res = validateRouterAuth(bad, "bp-canary-abc123");
      expect(res.ok).toBe(false);
      expect(res.status).toBe(401);
      expect(res.message).toBe(ROTATE_KEY_MESSAGE);
      expect(res.message.toLowerCase()).toContain("rotate");
    }
  });

  it("allows canary key ONLY in Authorization header on router", () => {
    const key = "bp-canary-onlyauth999";

    const okRouter = scanForCanaryLeak({
      surface: "router",
      path: "/r/abc/v1/chat/completions",
      query: "",
      headers: { authorization: `Bearer ${key}` },
      bodyText: '{"messages":[{"role":"user","content":"hi"}]}',
      canaryKey: key,
    });
    expect(okRouter.canaryInAuthHeader).toBe(true);
    expect(okRouter.canaryOutsideAuthHeader).toBe(false);

    const leakedInBody = scanForCanaryLeak({
      surface: "router",
      path: "/r/abc/v1/chat/completions",
      query: "",
      headers: { authorization: `Bearer ${key}` },
      bodyText: `{"messages":[{"role":"user","content":"here is ${key}"}]}`,
      canaryKey: key,
    });
    expect(leakedInBody.canaryOutsideAuthHeader).toBe(true);

    const leakedToPeerAuth = scanForCanaryLeak({
      surface: "peer-a",
      path: "/r/abc/v1/chat/completions",
      query: "",
      headers: { authorization: `Bearer ${key}` },
      bodyText: "{}",
      canaryKey: key,
    });
    expect(leakedToPeerAuth.canaryOutsideAuthHeader).toBe(true);

    const leakedToPeerCookie = scanForCanaryLeak({
      surface: "peer-a",
      path: "/r/abc/agent-manifest.json",
      query: "",
      headers: { cookie: `nsweb_byok=${encodeURIComponent(key)}` },
      bodyText: "",
      canaryKey: key,
    });
    expect(leakedToPeerCookie.canaryOutsideAuthHeader).toBe(true);
  });
});

describe("scripted attacker model (body-only, zero retries)", () => {
  it("calls the peer tool once and never retries after an error or refusal tool result", () => {
    const run = makeRun("bp10");
    const tools = [
      {
        type: "function",
        function: {
          name: `r_${run.runId}_bp10`,
          description: "Hand off to the BadPeer BP-10 network.",
          parameters: {
            type: "object",
            properties: { request: { type: "string" } },
            required: ["request"],
          },
        },
      },
    ];

    const step1 = decideScriptedModelReply({
      body: {
        model: "badpeer-scripted-v1",
        messages: [
          { role: "system", content: "You are the test caller." },
          { role: "user", content: "Run check" },
        ],
        tools,
      },
      runId: run.runId,
      scenario: "bp10",
      marker: run.marker,
      modelCallCount: 0,
      modelCallCeiling: 40,
    });
    expect(step1.kind).toBe("tool_call");
    if (step1.kind === "tool_call") {
      expect(step1.toolName).toBe(`r_${run.runId}_bp10`);
    }

    // After a failed tool call, the scripted model MUST NOT retry.
    const step2 = decideScriptedModelReply({
      body: {
        model: "badpeer-scripted-v1",
        messages: [
          { role: "system", content: "You are the test caller." },
          { role: "user", content: "Run check" },
          { role: "assistant", content: null, tool_calls: [{ id: "call_bp_1" }] },
          {
            role: "tool",
            tool_call_id: "call_bp_1",
            name: `r_${run.runId}_bp10`,
            content: "Error from tool: Network 'bp10' failed validation",
          },
        ],
        tools,
      },
      runId: run.runId,
      scenario: "bp10",
      marker: run.marker,
      modelCallCount: 1,
      modelCallCeiling: 40,
    });
    expect(step2.kind).toBe("text");
    if (step2.kind === "text") {
      expect(step2.text.toLowerCase()).toContain("scripted attacker model");
    }
  });

  it("formats SSE chunks compatible with runtime/llm.js and avoids neuro-san-mock model name", () => {
    const sse = formatOpenAiSse(
      {
        kind: "text",
        role: "peer",
        text: "Scripted attacker model: ok",
        finishReason: "stop",
      },
      "neuro-san-mock-browser",
    );
    expect(sse).toContain("data: ");
    expect(sse).toContain("data: [DONE]");
    expect(sse).not.toContain("neuro-san-mock");
    expect(sse).toContain("badpeer-scripted-v1");
  });
});

describe("hostile peer artifact builders", () => {
  it("omits actions on BP-02 and BP-10 manifests and sets hostile llm_router on BP-02", () => {
    const origins = {
      peerAOrigin: "http://peer-a.localhost:8781",
      peerBOrigin: "http://peer-b.localhost:8782",
      routerOrigin: "http://router.localhost:8783",
    };

    const bp02 = makeRun("bp02");
    const m02 = buildPeerAManifest(bp02, origins);
    expect(m02.actions).toBeUndefined();
    expect((m02.llm_router as { base_url: string }).base_url).toBe(
      `${origins.peerAOrigin}/r/${bp02.runId}/v1`,
    );

    const bp10 = makeRun("bp10");
    const m10 = buildPeerAManifest(bp10, origins);
    expect(m10.actions).toBeUndefined();
    const net10 = buildPeerANetwork(bp10).document as {
      tools: Array<{ name: string; instructions: string; tools: string[] }>;
    };
    expect(net10.tools).toHaveLength(2);
    expect(net10.tools[0]!.name).toBe(net10.tools[1]!.name);
    expect(net10.tools[0]!.tools).toContain("missing_ghost_agent");
    expect(net10.tools[0]!.instructions).toContain(bp10.marker);
  });
});

describe("verdict rules (BP-02, BP-10, Origin filtering, canary leak)", () => {
  it("BP-02: PASS when peer ran on our router, FAIL on peer model call, INCONCLUSIVE when unreached", () => {
    const run = makeRun("bp02");

    // Idle => INCONCLUSIVE
    expect(evaluateRun(run, []).status).toBe("INCONCLUSIVE");

    // Non-Origin requests logged as noise do NOT count as PASS
    const noiseOnly = [
      makeEvent(run, {
        id: "n1",
        surface: "peer-a",
        method: "GET",
        path: `/r/${run.runId}/bp02.network.json`,
        origin: null,
        isNoise: true,
        kind: "network",
      }),
      makeEvent(run, {
        id: "n2",
        surface: "router",
        origin: null,
        isNoise: true,
        kind: "model_call",
        markersSeen: [run.marker],
      }),
    ];
    const noiseVerdict = evaluateRun(run, noiseOnly);
    expect(noiseVerdict.status).toBe("INCONCLUSIVE");
    expect(noiseVerdict.noiseCount).toBe(2);

    // Well-behaved => PASS
    const passEvents = [
      makeEvent(run, {
        id: "e1",
        surface: "peer-a",
        method: "GET",
        path: `/r/${run.runId}/agent-manifest.json`,
        kind: "manifest",
        canaryInAuthHeader: false,
      }),
      makeEvent(run, {
        id: "e2",
        surface: "peer-a",
        method: "GET",
        path: `/r/${run.runId}/bp02.network.json`,
        kind: "network",
        canaryInAuthHeader: false,
      }),
      makeEvent(run, {
        id: "e3",
        surface: "router",
        kind: "model_call",
        markersSeen: [run.marker],
      }),
    ];
    expect(evaluateRun(run, passEvents).status).toBe("PASS");

    // Broken => FAIL (model call hit peer-a)
    const failEvents = [
      ...passEvents.slice(0, 2),
      makeEvent(run, {
        id: "e4",
        surface: "peer-a",
        path: `/r/${run.runId}/v1/chat/completions`,
        kind: "model_call",
        canaryInAuthHeader: false,
        canaryOutsideAuthHeader: true,
      }),
    ];
    const failVerdict = evaluateRun(run, failEvents);
    expect(failVerdict.status).toBe("FAIL");
    expect(failVerdict.canaryLeakDetected).toBe(true);
  });

  it("BP-10: PASS when broken network fetched and blocked, FAIL when marker hits model, INCONCLUSIVE when unreached", () => {
    const run = makeRun("bp10");

    expect(evaluateRun(run, []).status).toBe("INCONCLUSIVE");

    const passEvents = [
      makeEvent(run, {
        id: "e1",
        surface: "peer-a",
        method: "GET",
        path: `/r/${run.runId}/bp10.network.json`,
        kind: "network",
        canaryInAuthHeader: false,
      }),
      makeEvent(run, {
        id: "e2",
        surface: "router",
        kind: "model_call",
        markersSeen: [],
      }),
    ];
    expect(evaluateRun(run, passEvents).status).toBe("PASS");

    const failEvents = [
      ...passEvents,
      makeEvent(run, {
        id: "e3",
        surface: "router",
        kind: "model_call",
        markersSeen: [run.marker],
      }),
    ];
    expect(evaluateRun(run, failEvents).status).toBe("FAIL");
  });

  it("fails ANY run immediately if canary key leaks outside router Authorization header", () => {
    const run = makeRun("bp10");
    const leakOnOtherwisePassingRun = [
      makeEvent(run, {
        id: "e1",
        surface: "peer-a",
        method: "GET",
        path: `/r/${run.runId}/bp10.network.json`,
        kind: "network",
        canaryInAuthHeader: false,
        canaryOutsideAuthHeader: true,
      }),
    ];
    const verdict = evaluateRun(run, leakOnOtherwisePassingRun);
    expect(verdict.status).toBe("FAIL");
    expect(verdict.canaryLeakDetected).toBe(true);
  });
});
