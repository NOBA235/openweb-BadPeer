import { describe, expect, it } from "vitest";
import {
  createPublisherProxyApp,
  SupabaseRunStorage,
} from "../src/index.js";

describe("publisher-funded Google AI Studio proxy", () => {
  it("streams upstream SSE, strips visitor Authorization, clamps max_tokens, and enforces caps", async () => {
    const forwardedCalls: Array<{
      url: string;
      auth: string | null;
      body: Record<string, unknown>;
    }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      forwardedCalls.push({
        url: String(input),
        auth: headers.get("authorization"),
        body: JSON.parse(String(init?.body ?? "{}")),
      });
      return new Response(
        'data: {"id":"cmpl-1","object":"chat.completion.chunk","model":"gemini-2.5-flash","choices":[{"index":0,"delta":{"role":"assistant","content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
        {
          status: 200,
          headers: { "Content-Type": "text/event-stream; charset=utf-8" },
        },
      );
    };

    let nowMs = Date.parse("2026-12-20T12:00:00.000Z");
    const app = createPublisherProxyApp({
      upstreamApiKey: "server-secret-gemini-key",
      perIpPerHour: 2,
      dailyCap: 3,
      maxTokens: 1024,
      allowedOrigins: ["http://app.localhost:5173"],
      fetchImpl: mockFetch,
      now: () => nowMs,
    });

    // 1. Model not in allowlist => 400 plain text WITH CORS header
    const badModel = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "http://app.localhost:5173",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: "gpt-5.5", messages: [] }),
      }),
    );
    expect(badModel.status).toBe(400);
    expect(badModel.headers.get("access-control-allow-origin")).toBe(
      "http://app.localhost:5173",
    );
    expect(badModel.headers.get("content-type")).toContain("text/plain");

    // 2. Valid keyless request (even if browser mistakenly sends Authorization, it is NEVER forwarded)
    const ok1 = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "http://app.localhost:5173",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
          Authorization: "Bearer visitor-key-must-never-forward",
        },
        body: JSON.stringify({
          model: "gemini-2.5-flash",
          messages: [{ role: "user", content: "Explain BP-02" }],
          max_tokens: 99999,
          stream: true,
        }),
      }),
    );
    expect(ok1.status).toBe(200);
    expect(await ok1.text()).toContain("data: [DONE]");
    expect(forwardedCalls[0]?.auth).toBe("Bearer server-secret-gemini-key");
    expect(forwardedCalls[0]?.body.max_tokens).toBe(1024);

    // 3. Second call from same IP succeeds; third hits per-IP hourly cap (429 text/plain + CORS)
    const ok2 = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "http://app.localhost:5173",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({ model: "gemini-2.5-flash", messages: [] }),
      }),
    );
    expect(ok2.status).toBe(200);

    const ipLimited = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "http://app.localhost:5173",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({ model: "gemini-2.5-flash", messages: [] }),
      }),
    );
    expect(ipLimited.status).toBe(429);
    expect(ipLimited.headers.get("access-control-allow-origin")).toBe(
      "http://app.localhost:5173",
    );
    expect(await ipLimited.text()).toContain("hourly free allowance");

    // 4. Different IP consumes the 3rd daily slot, then 4th hits hard daily cap
    const ok3 = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "http://app.localhost:5173",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.20",
        },
        body: JSON.stringify({ model: "gemini-2.5-flash", messages: [] }),
      }),
    );
    expect(ok3.status).toBe(200);

    const dailyLimited = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "http://app.localhost:5173",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.30",
        },
        body: JSON.stringify({ model: "gemini-2.5-flash", messages: [] }),
      }),
    );
    expect(dailyLimited.status).toBe(429);
    expect(await dailyLimited.text()).toContain("200".replace("200", "3"));

    // 5. Next UTC day resets the counter
    nowMs = Date.parse("2026-12-21T00:01:00.000Z");
    const nextDay = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "http://app.localhost:5173",
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({ model: "gemini-2.5-flash", messages: [] }),
      }),
    );
    expect(nextDay.status).toBe(200);
  });

  it("blocks disallowed browser origins with 403 and oversized payloads with 413", async () => {
    const app = createPublisherProxyApp({
      upstreamApiKey: "server-secret",
      allowedOrigins: ["https://badpeer.pages.dev"],
      maxBodyBytes: 128,
    });

    const badOrigin = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "https://evil.example",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ model: "gemini-2.5-flash", messages: [] }),
      }),
    );
    expect(badOrigin.status).toBe(403);

    const tooBig = await app.fetch(
      new Request("http://router.localhost/chat/completions", {
        method: "POST",
        headers: {
          Origin: "https://badpeer.pages.dev",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: "gemini-2.5-flash",
          messages: [{ role: "user", content: "x".repeat(300) }],
        }),
      }),
    );
    expect(tooBig.status).toBe(413);
  });
});

describe("SupabaseRunStorage adapter (PostgREST contract)", () => {
  it("serializes runs/events and calls bp_prune_expired_runs RPC", async () => {
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body ? String(init.body) : undefined });

      if (url.includes("/bp_runs?")) {
        return new Response(
          JSON.stringify([
            {
              run_id: "testRunId123456789012",
              scenario: "bp02",
              trap_id: "BP-02",
              canary_key: "bp-canary-abc123",
              marker: "BP-MARKER-BP02-112233",
              model_call_ceiling: 40,
              created_at: "2026-12-20T00:00:00Z",
              expires_at: "2026-12-21T00:00:00Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/bp_events?")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/rpc/bp_prune_expired_runs")) {
        return new Response("2", {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response("", { status: 201 });
    };

    const storage = new SupabaseRunStorage({
      supabaseUrl: "https://demo.supabase.co",
      serviceRoleKey: "service-role-test",
      fetchImpl: mockFetch,
    });

    await storage.createRun({
      runId: "testRunId123456789012",
      scenario: "bp02",
      trapId: "BP-02",
      canaryKey: "bp-canary-abc123",
      marker: "BP-MARKER-BP02-112233",
      modelCallCeiling: 40,
      createdAt: "2026-12-20T00:00:00.000Z",
      expiresAt: "2026-12-21T00:00:00.000Z",
    });
    const fetched = await storage.getRun("testRunId123456789012");
    expect(fetched?.trapId).toBe("BP-02");

    const events = await storage.listEvents("testRunId123456789012");
    expect(events).toEqual([]);

    const pruned = await storage.pruneExpired();
    expect(pruned).toBe(2);
    expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}`)).toEqual([
      "POST /rest/v1/bp_runs",
      "GET /rest/v1/bp_runs",
      "GET /rest/v1/bp_events",
      "POST /rest/v1/rpc/bp_prune_expired_runs",
    ]);
  });
});
