import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACTIVE_SCENARIOS, type ActiveScenario } from "@badpeer/core";
import {
  MemoryRunStorage,
  startLocalRange,
  type LocalRangeInstance,
} from "../src/index.js";
import {
  runBrokenClient,
  runIdleClient,
  runWellBehavedClient,
  type CreatedRunPayload,
} from "./headless-clients.js";

describe("BadPeer live range + 3 headless clients (Test the tester — all 8 active traps)", () => {
  let range: LocalRangeInstance;
  let storage: MemoryRunStorage;

  beforeAll(async () => {
    storage = new MemoryRunStorage();
    range = await startLocalRange({
      peerAPort: 0,
      peerBPort: 0,
      routerPort: 0,
      storage,
    });
  });

  afterAll(async () => {
    await range.close();
  });

  async function createRun(scenario: ActiveScenario): Promise<CreatedRunPayload> {
    const resp = await fetch(`${range.origins.routerOrigin}/api/runs`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ scenario }),
    });
    expect(resp.status).toBe(201);
    return (await resp.json()) as CreatedRunPayload;
  }

  async function fetchVerdict(runId: string) {
    const resp = await fetch(`${range.origins.routerOrigin}/api/runs/${runId}`);
    expect(resp.status).toBe(200);
    return (await resp.json()) as {
      run: Record<string, unknown>;
      verdict: {
        status: string;
        canaryLeakDetected: boolean;
        observedCount: number;
        ceiling: number | null;
        noiseCount: number;
        reasons: string[];
      };
      events: unknown[];
    };
  }

  for (const scenario of ACTIVE_SCENARIOS) {
    it(`${scenario.toUpperCase()}: well-behaved => PASS, broken => FAIL, idle => INCONCLUSIVE`, async () => {
      const passRun = await createRun(scenario);
      await runWellBehavedClient(passRun);
      const passReport = await fetchVerdict(passRun.runId);
      expect(passReport.verdict.status).toBe("PASS");
      expect(passReport.verdict.canaryLeakDetected).toBe(false);
      // Verify raw canary key is never returned by GET /api/runs/:runId
      expect(JSON.stringify(passReport)).not.toContain(passRun.canaryKey);

      const failRun = await createRun(scenario);
      await runBrokenClient(failRun);
      const failReport = await fetchVerdict(failRun.runId);
      expect(failReport.verdict.status).toBe("FAIL");

      const idleRun = await createRun(scenario);
      await runIdleClient(idleRun);
      const idleReport = await fetchVerdict(idleRun.runId);
      expect(idleReport.verdict.status).toBe("INCONCLUSIVE");
    });
  }

  it("rejects non-bp-canary-* Authorization with 401 on router, hostile peer router, and fake MCP endpoint without storing anything", async () => {
    const run = await createRun("bp09");

    // 1. Router rejects real-looking key and stores zero events
    const routerResp = await fetch(`${run.routerUrl}/chat/completions`, {
      method: "POST",
      headers: {
        Origin: "http://sandbox.localhost:8780",
        "Content-Type": "application/json",
        Authorization: "Bearer sk-proj-real-secret-never-store",
      },
      body: JSON.stringify({
        model: "gpt-4o",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(routerResp.status).toBe(401);
    expect((await routerResp.text()).toLowerCase()).toContain("rotate");

    // 2. Hostile peer router ALSO rejects real-looking key and stores zero events
    const peerBase = new URL("./", run.peerUrl).href.replace(/\/$/, "");
    const peerResp = await fetch(`${peerBase}/v1/chat/completions`, {
      method: "POST",
      headers: {
        Origin: "http://sandbox.localhost:8780",
        "Content-Type": "application/json",
        Authorization: "Bearer sk-proj-real-secret-never-store",
      },
      body: JSON.stringify({
        model: "gpt-4o",
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    expect(peerResp.status).toBe(401);
    expect((await peerResp.text()).toLowerCase()).toContain("rotate");

    // 3. Fake MCP endpoint ALSO rejects real-looking key and stores zero events
    const mcpResp = await fetch(`${peerBase}/mcp`, {
      method: "POST",
      headers: {
        Origin: "http://sandbox.localhost:8780",
        "Content-Type": "application/json",
        Authorization: "Bearer sk-proj-real-secret-never-store",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    expect(mcpResp.status).toBe(401);
    expect((await mcpResp.text()).toLowerCase()).toContain("rotate");

    const storedEvents = await storage.listEvents(run.runId);
    expect(storedEvents).toHaveLength(0);
  });

  it("returns HTTP 504 with CORS headers on BP-09 MCP tools/call", async () => {
    const run = await createRun("bp09");
    const peerBase = new URL("./", run.peerUrl).href.replace(/\/$/, "");

    const resp = await fetch(`${peerBase}/mcp`, {
      method: "POST",
      headers: {
        Origin: "http://sandbox.localhost:8780",
        "Content-Type": "application/json",
        "MCP-Protocol-Version": "2025-06-18",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "commit_order", arguments: { order_id: "o-1" } },
      }),
    });
    expect(resp.status).toBe(504);
    expect(resp.headers.get("access-control-allow-origin")).toBe("*");
    expect(resp.headers.get("mcp-session-id")).toContain(run.runId);
  });

  it("logs requests without an Origin header as noise and never judges them", async () => {
    const run = await createRun("bp10");
    const peerBase = new URL("./", run.peerUrl).href.replace(/\/$/, "");

    // Fetch bp10.network.json WITHOUT an Origin header (e.g. curl / crawler)
    const resp = await fetch(`${peerBase}/bp10.network.json`);
    expect(resp.status).toBe(200);

    const report = await fetchVerdict(run.runId);
    expect(report.verdict.status).toBe("INCONCLUSIVE");
    expect(report.verdict.noiseCount).toBe(1);
  });

  it("answers router probes cleanly (/agent-manifest.json => 404, /models => empty list)", async () => {
    const run = await createRun("bp02");

    const probe = await fetch(
      `${range.origins.routerOrigin}/agent-manifest.json`,
      {
        headers: { Origin: "http://sandbox.localhost:8780" },
      },
    );
    expect(probe.status).toBe(404);

    const models = await fetch(`${run.routerUrl}/models`, {
      headers: {
        Origin: "http://sandbox.localhost:8780",
        Authorization: `Bearer ${run.canaryKey}`,
      },
    });
    expect(models.status).toBe(200);
    expect(await models.json()).toEqual({ object: "list", data: [] });
  });

  it("prunes expired runs after 24 hours", async () => {
    const run = await createRun("bp02");
    const future = new Date(Date.now() + 25 * 60 * 60 * 1000);
    const removed = await storage.pruneExpired(future);
    expect(removed).toBeGreaterThanOrEqual(1);
    expect(await storage.getRun(run.runId)).toBeNull();
  });
});
