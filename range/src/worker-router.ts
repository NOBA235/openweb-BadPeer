import { createRouterApp } from "./apps.js";
import { DEFAULT_ALLOWED_MODELS } from "./proxy.js";
import { SupabaseRunStorage } from "./supabase-storage.js";
import type { PeerWorkerEnv } from "./worker-peer-a.js";

export interface RouterWorkerEnv extends PeerWorkerEnv {
  GEMINI_API_KEY?: string;
  PROXY_UPSTREAM_BASE_URL?: string;
  PROXY_ALLOWED_MODELS?: string;
  PROXY_PER_IP_PER_HOUR?: string;
  PROXY_DAILY_CAP?: string;
  PROXY_MAX_TOKENS?: string;
  PROXY_ALLOWED_ORIGINS?: string;
}

// Keep one router app instance per isolate so the in-memory rate limiter persists across requests.
let cachedKey = "";
let cachedApp: ReturnType<typeof createRouterApp> | null = null;

export default {
  fetch(request: Request, env: RouterWorkerEnv): Response | Promise<Response> {
    const configKey = [
      env.SUPABASE_URL,
      env.BADPEER_PEER_A_ORIGIN,
      env.BADPEER_PEER_B_ORIGIN,
      env.BADPEER_ROUTER_ORIGIN,
      env.PROXY_ALLOWED_ORIGINS ?? "*",
      env.PROXY_PER_IP_PER_HOUR ?? "15",
      env.PROXY_DAILY_CAP ?? "200",
    ].join("|");

    if (!cachedApp || cachedKey !== configKey) {
      const storage = new SupabaseRunStorage({
        supabaseUrl: env.SUPABASE_URL,
        serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
      });
      const allowedModels = env.PROXY_ALLOWED_MODELS
        ? env.PROXY_ALLOWED_MODELS.split(",").map((s) => s.trim()).filter(Boolean)
        : DEFAULT_ALLOWED_MODELS;
      const allowedOrigins = env.PROXY_ALLOWED_ORIGINS
        ? env.PROXY_ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
        : ["*"];

      cachedApp = createRouterApp({
        storage,
        origins: {
          peerAOrigin: env.BADPEER_PEER_A_ORIGIN,
          peerBOrigin: env.BADPEER_PEER_B_ORIGIN,
          routerOrigin: env.BADPEER_ROUTER_ORIGIN,
        },
        proxyConfig: {
          upstreamApiKey: env.GEMINI_API_KEY ?? "",
          upstreamBaseUrl: env.PROXY_UPSTREAM_BASE_URL,
          allowedModels,
          perIpPerHour: Number(env.PROXY_PER_IP_PER_HOUR ?? 15),
          dailyCap: Number(env.PROXY_DAILY_CAP ?? 200),
          maxTokens: Number(env.PROXY_MAX_TOKENS ?? 1024),
          allowedOrigins,
        },
      });
      cachedKey = configKey;
    }

    return cachedApp.fetch(request);
  },

  // Daily Cloudflare Cron trigger to delete run data older than 24 hours.
  async scheduled(_event: unknown, env: RouterWorkerEnv): Promise<void> {
    const storage = new SupabaseRunStorage({
      supabaseUrl: env.SUPABASE_URL,
      serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
    });
    await storage.pruneExpired();
  },
};
