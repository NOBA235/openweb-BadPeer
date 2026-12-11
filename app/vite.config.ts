import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const PUBLIC_CORS_PATHS = new Set([
  "/agent-manifest.json",
  "/badpeer_examiner.network.json",
  "/badpeer_guide.network.json",
  "/links.json",
  "/agent-mcp.json",
  "/.well-known/nsdeploy.json",
  "/.well-known/nsdeploy-agent.json",
]);

const WORKER_CSP =
  "default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'";

/**
 * Mirrors production `_headers` during `vite dev` and `vite preview` so other
 * Open Agentic Websites (and `check_partner.mjs`) can fetch BadPeer's public files.
 */
function openAgenticHeadersPlugin(): Plugin {
  const applyHeaders = (
    req: { url?: string },
    res: { setHeader(name: string, value: string): void },
    next: () => void,
  ) => {
    const pathname = (req.url ?? "/").split("?")[0] ?? "/";
    if (PUBLIC_CORS_PATHS.has(pathname)) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-store");
    }
    if (pathname === "/runtime/sandbox-worker.js") {
      res.setHeader("Content-Security-Policy", WORKER_CSP);
    }
    next();
  };

  return {
    name: "badpeer-open-agentic-headers",
    configureServer(server) {
      server.middlewares.use(applyHeaders);
    },
    configurePreviewServer(server) {
      server.middlewares.use(applyHeaders);
    },
  };
}

export default defineConfig({
  plugins: [react(), openAgenticHeadersPlugin()],
  build: {
    target: "esnext",
  },
  server: {
    host: "app.localhost",
    port: 5173,
    strictPort: true,
  },
  preview: {
    host: "app.localhost",
    port: 5173,
    strictPort: true,
  },
});
