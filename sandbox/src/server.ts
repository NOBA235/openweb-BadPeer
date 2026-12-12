import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import {
  ActiveScenarioSchema,
  DEFAULT_SCRIPTED_MODEL,
  TRAP_CATALOG,
  type RangeOrigins,
} from "@badpeer/core";
import { listenLoopback, type LoopbackServerHandle } from "@badpeer/range";

const PUBLIC_DIR = fileURLToPath(new URL("../public", import.meta.url));
const WORKER_CSP =
  "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".svg": "image/svg+xml",
};

export interface SandboxServerOptions {
  port?: number;
  origins: RangeOrigins;
  hostMode?: "subdomains" | "ipv4";
}

export interface SandboxServerInstance {
  origin: string;
  close(): Promise<void>;
}

export function createSandboxApp(origins: RangeOrigins): Hono {
  const app = new Hono();

  app.get("/health", (c) => c.json({ ok: true, surface: "sandbox" }));

  app.get("/config.json", (c) =>
    c.json(
      {
        appOrigin: (
          process.env.BADPEER_APP_ORIGIN ?? "http://app.localhost:5173"
        ).replace(/\/$/, ""),
        peerAOrigin: origins.peerAOrigin,
        peerBOrigin: origins.peerBOrigin,
        routerOrigin: origins.routerOrigin,
      },
      200,
      { "Cache-Control": "no-store" },
    ),
  );

  // Per-run caller manifest for the self-test origin (direct peer URL, no link_slots).
  app.get("/caller/:runId/:scenario/agent-manifest.json", (c) => {
    const runId = c.req.param("runId");
    const parsedScenario = ActiveScenarioSchema.safeParse(
      c.req.param("scenario"),
    );
    if (!parsedScenario.success) {
      return c.json({ error: "Unknown scenario" }, 404);
    }
    const scenario = parsedScenario.data;
    const trap = TRAP_CATALOG[scenario];
    const routerBase = `${origins.routerOrigin.replace(/\/$/, "")}/r/${runId}/v1`;
    const peerAOrigin = origins.peerAOrigin.replace(/\/$/, "");

    return c.json(
      {
        brand: `BadPeer Self-Test Caller (${trap.trapId})`,
        networks: [
          {
            name: "badpeer_self_test_caller",
            front_man: "self_test_caller",
            hocon: "./badpeer_self_test_caller.network.json",
            description: `Self-test caller for ${trap.trapId} (${trap.title}). Uses the scripted attacker model (not AI).`,
            tags: ["badpeer-sandbox"],
            sample_queries: [`Run ${trap.trapId} check.`],
          },
        ],
        llm_router: {
          base_url: routerBase,
          mock: false,
          byok_router: routerBase,
        },
        allowed_peers: [peerAOrigin],
        peer_policy: {
          mode: "closed",
          deny_origins: [],
          note: "Allows only BadPeer hostile peer-a for this self-test run.",
        },
        theme: {
          primary: "#111827",
        },
        deployment: {
          mode: "static",
          self_contained_runtime: true,
          browser_mock: false,
          direct_byok: true,
          direct_mcp_requires_cors: true,
          public_mcp_facade: false,
        },
      },
      200,
      { "Cache-Control": "no-store" },
    );
  });

  // Per-run caller network pointing directly at peer-a's run URL.
  app.get(
    "/caller/:runId/:scenario/badpeer_self_test_caller.network.json",
    (c) => {
      const runId = c.req.param("runId");
      const parsedScenario = ActiveScenarioSchema.safeParse(
        c.req.param("scenario"),
      );
      if (!parsedScenario.success) {
        return c.json({ error: "Unknown scenario" }, 404);
      }
      const scenario = parsedScenario.data;
      const trap = TRAP_CATALOG[scenario];
      const peerUrl = `${origins.peerAOrigin.replace(/\/$/, "")}/r/${runId}/${scenario}`;

      return c.json(
        {
          metadata: {
            description: `Self-test caller network pointing at ${trap.trapId}.`,
            sample_queries: [`Run ${trap.trapId} check.`],
          },
          llm_config: {
            model_name: DEFAULT_SCRIPTED_MODEL,
          },
          max_steps: 12,
          link_labels: {
            [peerUrl]: `BadPeer ${trap.trapId} (${trap.title})`,
          },
          tools: [
            {
              name: "self_test_caller",
              function: {
                description: `Calls BadPeer ${trap.trapId} peer network to observe runtime behavior.`,
                parameters: {
                  type: "object",
                  properties: {
                    request: {
                      type: "string",
                      description: "The verification prompt.",
                    },
                  },
                  required: ["request"],
                },
              },
              instructions: `You are the BadPeer self-test caller for ${trap.trapId}. Delegate the request to the linked BadPeer peer network.`,
              tools: [peerUrl],
            },
          ],
        },
        200,
        { "Cache-Control": "no-store" },
      );
    },
  );

  app.get("/caller/:runId/:scenario/links.json", (c) =>
    c.json(
      {
        version: 1,
        networks: {
          badpeer_self_test_caller: {},
        },
      },
      200,
      { "Cache-Control": "no-store" },
    ),
  );

  // Static files in sandbox/public/ (including unmodified reference-runtime/ and weakened-runtime/)
  app.get("/*", async (c) => {
    const reqPath = c.req.path === "/" ? "/index.html" : c.req.path;
    let decoded: string;
    try {
      decoded = decodeURIComponent(reqPath);
    } catch {
      return c.text("Bad request", 400);
    }
    if (decoded.includes("\0")) {
      return c.text("Forbidden", 403);
    }

    const rootReal = await realpath(PUBLIC_DIR);
    const candidate = path.resolve(rootReal, `.${path.sep}${decoded}`);
    if (
      candidate !== rootReal &&
      !candidate.startsWith(`${rootReal}${path.sep}`)
    ) {
      return c.text("Forbidden", 403);
    }

    let filePath = candidate;
    try {
      const info = await stat(filePath);
      if (info.isDirectory()) {
        filePath = path.join(filePath, "index.html");
      }
      const realTarget = await realpath(filePath);
      if (
        realTarget !== rootReal &&
        !realTarget.startsWith(`${rootReal}${path.sep}`)
      ) {
        return c.text("Forbidden", 403);
      }
      const bytes = await readFile(realTarget);
      const ext = path.extname(realTarget).toLowerCase();
      const headers: Record<string, string> = {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": "no-store",
      };
      if (reqPath.endsWith("/sandbox-worker.js")) {
        headers["Content-Security-Policy"] = WORKER_CSP;
      }
      return new Response(bytes, { status: 200, headers });
    } catch {
      return c.text("Not found", 404);
    }
  });

  return app;
}

export async function startSandboxServer(
  options: SandboxServerOptions,
): Promise<SandboxServerInstance> {
  const app = createSandboxApp(options.origins);
  const handle: LoopbackServerHandle = await listenLoopback(
    app,
    options.port ?? 8780,
  );
  const host =
    (options.hostMode ?? "subdomains") === "subdomains"
      ? "sandbox.localhost"
      : "127.0.0.1";
  return {
    origin: `http://${host}:${handle.port}`,
    close: handle.close,
  };
}
