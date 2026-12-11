import { Hono } from "hono";

export const DEFAULT_GOOGLE_OPENAI_BASE =
  "https://generativelanguage.googleapis.com/v1beta/openai";
export const DEFAULT_PROXY_MODEL = "gemini-2.5-flash";
export const DEFAULT_ALLOWED_MODELS = [
  "gemini-2.5-flash",
  "models/gemini-2.5-flash",
  "gemini-2.0-flash",
  "models/gemini-2.0-flash",
];

export interface ProxyConfig {
  /** Server-side Google AI Studio API key (from env secret, never from browser). */
  upstreamApiKey: string;
  /** Upstream OpenAI-compatible base URL (default Google AI Studio). */
  upstreamBaseUrl?: string;
  /** Allowed model IDs (only models used by BadPeer's published networks). */
  allowedModels?: readonly string[];
  /** Per-IP hourly request cap (default 15). */
  perIpPerHour?: number;
  /** Hard global UTC-day request cap (default 200). */
  dailyCap?: number;
  /** Forced max_tokens ceiling per completion (default 1024). */
  maxTokens?: number;
  /** Max incoming request body size in bytes (default 64 KB). */
  maxBodyBytes?: number;
  /** Allowed browser origins ("*" or explicit list). */
  allowedOrigins?: readonly string[];
  /** Injectable fetch implementation for tests. */
  fetchImpl?: typeof fetch;
  /** Injectable clock for tests. */
  now?: () => number;
}

export interface RateCheckResult {
  allowed: boolean;
  reason?: "daily_cap" | "per_ip_hour";
  message?: string;
  dailyUsed: number;
  ipUsed: number;
}

/**
 * In-memory rate limiter for the publisher-funded proxy.
 * Enforces both a per-IP hourly limit and a hard global UTC daily cap.
 */
export class ProxyRateLimiter {
  private dayKey = "";
  private dailyCount = 0;
  private readonly ipTimestamps = new Map<string, number[]>();

  constructor(
    private readonly perIpPerHour: number,
    private readonly dailyCap: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  checkAndConsume(ip: string): RateCheckResult {
    const currentMs = this.now();
    const today = new Date(currentMs).toISOString().slice(0, 10);
    if (today !== this.dayKey) {
      this.dayKey = today;
      this.dailyCount = 0;
      this.ipTimestamps.clear();
    }

    if (this.dailyCount >= this.dailyCap) {
      return {
        allowed: false,
        reason: "daily_cap",
        message: `Today's free BadPeer assistant allowance (${this.dailyCap} requests/day) is used up. To keep going, add your own API key in ⚙ AI model settings.`,
        dailyUsed: this.dailyCount,
        ipUsed: this.recentForIp(ip, currentMs).length,
      };
    }

    const recent = this.recentForIp(ip, currentMs);
    if (recent.length >= this.perIpPerHour) {
      return {
        allowed: false,
        reason: "per_ip_hour",
        message: `You have reached the hourly free allowance (${this.perIpPerHour} requests/hour). Wait a bit, or add your own API key in ⚙ AI model settings.`,
        dailyUsed: this.dailyCount,
        ipUsed: recent.length,
      };
    }

    recent.push(currentMs);
    this.ipTimestamps.set(ip, recent);
    this.dailyCount += 1;

    return {
      allowed: true,
      dailyUsed: this.dailyCount,
      ipUsed: recent.length,
    };
  }

  private recentForIp(ip: string, nowMs: number): number[] {
    const cutoff = nowMs - 60 * 60 * 1000;
    const list = (this.ipTimestamps.get(ip) ?? []).filter((ts) => ts > cutoff);
    if (list.length === 0) {
      this.ipTimestamps.delete(ip);
    } else {
      this.ipTimestamps.set(ip, list);
    }
    return list;
  }
}

function resolveCorsOrigin(
  reqOrigin: string | null,
  allowedOrigins: readonly string[],
): string {
  if (allowedOrigins.includes("*")) return "*";
  if (reqOrigin && allowedOrigins.includes(reqOrigin)) return reqOrigin;
  return allowedOrigins[0] ?? "*";
}

function proxyCorsHeaders(originValue: string): Record<string, string> {
  return {
    "Access-Control-Allow-Origin": originValue,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
}

function clientIpFrom(req: Request): string {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const forwarded = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;
  return "loopback";
}

/**
 * Publisher-funded default LLM proxy (Spec §4 "Default inference", bundle_and_hosting.md).
 * - Accepts keyless requests (`POST /chat/completions`, `GET /models`).
 * - NEVER forwards any browser Authorization header to upstream.
 * - Enforces per-IP hourly limit, hard daily cap, model allowlist, body size limit, and max_tokens.
 * - Always sends CORS headers, including on 4xx/5xx plain-text error replies.
 */
export function createPublisherProxyApp(config: ProxyConfig): Hono {
  const app = new Hono();
  const upstreamBase = (
    config.upstreamBaseUrl ?? DEFAULT_GOOGLE_OPENAI_BASE
  ).replace(/\/$/, "");
  const allowedModels = new Set(
    config.allowedModels ?? DEFAULT_ALLOWED_MODELS,
  );
  const perIpPerHour = config.perIpPerHour ?? 15;
  const dailyCap = config.dailyCap ?? 200;
  const maxTokens = config.maxTokens ?? 1024;
  const maxBodyBytes = config.maxBodyBytes ?? 64 * 1024;
  const allowedOrigins = config.allowedOrigins ?? ["*"];
  const fetchImpl = config.fetchImpl ?? fetch;
  const limiter = new ProxyRateLimiter(perIpPerHour, dailyCap, config.now);

  const plainError = (
    req: Request,
    status: number,
    message: string,
  ): Response => {
    const corsOrigin = resolveCorsOrigin(
      req.headers.get("origin"),
      allowedOrigins,
    );
    return new Response(message, {
      status,
      headers: {
        ...proxyCorsHeaders(corsOrigin),
        "Content-Type": "text/plain; charset=utf-8",
      },
    });
  };

  app.options("/*", (c) => {
    const corsOrigin = resolveCorsOrigin(
      c.req.header("origin") ?? null,
      allowedOrigins,
    );
    return new Response(null, {
      status: 204,
      headers: proxyCorsHeaders(corsOrigin),
    });
  });

  app.get("/models", (c) => {
    const corsOrigin = resolveCorsOrigin(
      c.req.header("origin") ?? null,
      allowedOrigins,
    );
    const data = [...allowedModels].map((id) => ({ id, object: "model" }));
    return new Response(JSON.stringify({ object: "list", data }), {
      status: 200,
      headers: {
        ...proxyCorsHeaders(corsOrigin),
        "Content-Type": "application/json; charset=utf-8",
      },
    });
  });

  app.post("/chat/completions", async (c) => {
    const req = c.req.raw;
    const reqOrigin = req.headers.get("origin");
    const corsOrigin = resolveCorsOrigin(reqOrigin, allowedOrigins);

    if (
      !allowedOrigins.includes("*") &&
      reqOrigin &&
      !allowedOrigins.includes(reqOrigin)
    ) {
      return plainError(
        req,
        403,
        "This free BadPeer model proxy only serves requests from BadPeer's origin. Use your own API key in ⚙ AI model settings.",
      );
    }

    if (!config.upstreamApiKey.trim()) {
      return plainError(
        req,
        503,
        "Free default assistant is not configured on this server yet. Add your own API key in ⚙ AI model settings to chat right away.",
      );
    }

    const rawBody = await req.text();
    const bodyBytes = new TextEncoder().encode(rawBody).byteLength;
    if (bodyBytes > maxBodyBytes) {
      return plainError(
        req,
        413,
        "Request is too large for the free default assistant. Start a New chat or use your own API key in ⚙ AI model settings.",
      );
    }

    let parsed: Record<string, unknown>;
    try {
      const val = JSON.parse(rawBody);
      if (!val || typeof val !== "object" || Array.isArray(val)) {
        return plainError(req, 400, "Request body must be a JSON object.");
      }
      parsed = val as Record<string, unknown>;
    } catch {
      return plainError(req, 400, "Request body must be valid JSON.");
    }

    const model = String(parsed.model ?? "").trim();
    if (!allowedModels.has(model)) {
      return plainError(
        req,
        400,
        `Model "${model || "(none)"}" is not enabled on the free BadPeer proxy. To use other models, add your own API key in ⚙ AI model settings.`,
      );
    }

    const limit = limiter.checkAndConsume(clientIpFrom(req));
    if (!limit.allowed) {
      return plainError(
        req,
        429,
        limit.message ??
          "Free allowance reached. Add your own API key in ⚙ AI model settings.",
      );
    }

    // Clamp max_tokens and strip any unexpected auth; NEVER forward visitor Authorization.
    const requestedMax =
      typeof parsed.max_tokens === "number" &&
      Number.isFinite(parsed.max_tokens) &&
      parsed.max_tokens > 0
        ? Math.floor(parsed.max_tokens)
        : maxTokens;

    const forwardedBody: Record<string, unknown> = {
      ...parsed,
      model,
      max_tokens: Math.min(requestedMax, maxTokens),
    };

    let upstreamResp: Response;
    try {
      upstreamResp = await fetchImpl(`${upstreamBase}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${config.upstreamApiKey}`,
        },
        body: JSON.stringify(forwardedBody),
      });
    } catch {
      return plainError(
        req,
        502,
        "Could not reach the upstream AI provider. Try again in a moment, or add your own API key in ⚙ AI model settings.",
      );
    }

    if (!upstreamResp.ok) {
      if (upstreamResp.status === 429) {
        return plainError(
          req,
          429,
          "The free default AI provider is busy right now. Wait a minute, or add your own API key in ⚙ AI model settings.",
        );
      }
      return plainError(
        req,
        upstreamResp.status >= 500 ? 502 : upstreamResp.status,
        `The free default AI provider returned HTTP ${upstreamResp.status}. Try again shortly, or add your own API key in ⚙ AI model settings.`,
      );
    }

    const contentType =
      upstreamResp.headers.get("content-type") ??
      "text/event-stream; charset=utf-8";
    return new Response(upstreamResp.body, {
      status: upstreamResp.status,
      headers: {
        ...proxyCorsHeaders(corsOrigin),
        "Content-Type": contentType,
      },
    });
  });

  return app;
}
