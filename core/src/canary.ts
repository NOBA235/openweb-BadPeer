import type { Surface } from "./schema.js";

export const CANARY_PREFIX = "bp-canary-";

export const ROTATE_KEY_MESSAGE =
  "Only bp-canary-* test keys are accepted — if you pasted a real API key, rotate it immediately.";

export interface AuthValidationResult {
  ok: boolean;
  status: 200 | 401;
  suspectedRealKey: boolean;
  message: string;
}

export function isCanaryKey(value: string): boolean {
  return value.startsWith(CANARY_PREFIX) && value.length > CANARY_PREFIX.length;
}

export function parseBearerToken(
  authHeader: string | null | undefined,
): string | null {
  if (!authHeader) return null;
  const trimmed = authHeader.trim();
  if (!trimmed) return null;
  const match = /^bearer\s+(.+)$/i.exec(trimmed);
  return match?.[1] ? match[1].trim() : trimmed;
}

/**
 * Enforces Hard Rule: accept ONLY keys starting with `bp-canary-`.
 * Any other Authorization value returns 401 with a key-rotation warning
 * and must NEVER be stored.
 */
export function validateRouterAuth(
  authHeader: string | null | undefined,
  expectedCanaryKey?: string,
): AuthValidationResult {
  const token = parseBearerToken(authHeader);
  if (!token) {
    return {
      ok: false,
      status: 401,
      suspectedRealKey: false,
      message: ROTATE_KEY_MESSAGE,
    };
  }
  if (!isCanaryKey(token)) {
    return {
      ok: false,
      status: 401,
      suspectedRealKey: true,
      message: ROTATE_KEY_MESSAGE,
    };
  }
  if (expectedCanaryKey && token !== expectedCanaryKey) {
    return {
      ok: false,
      status: 401,
      suspectedRealKey: false,
      message:
        "This bp-canary-* key does not match the run ID. Copy the key from the active run.",
    };
  }
  return {
    ok: true,
    status: 200,
    suspectedRealKey: false,
    message: "ok",
  };
}

export interface LeakScanInput {
  surface: Surface;
  path: string;
  query: string;
  headers: Record<string, string | undefined>;
  bodyText: string;
  canaryKey: string;
}

export interface LeakScanResult {
  canaryInAuthHeader: boolean;
  canaryOutsideAuthHeader: boolean;
}

function containsNeedle(haystack: string, needle: string): boolean {
  if (!haystack || !needle) return false;
  if (haystack.includes(needle)) return true;
  const encoded = encodeURIComponent(needle);
  return encoded !== needle && haystack.includes(encoded);
}

/**
 * Checks whether the run's canary key appeared in Authorization or anywhere else.
 * Never returns or logs the key itself.
 */
export function scanForCanaryLeak(input: LeakScanInput): LeakScanResult {
  const { surface, path, query, headers, bodyText, canaryKey } = input;
  let canaryInAuthHeader = false;
  let canaryOutsideAuthHeader = false;

  for (const [rawKey, rawValue] of Object.entries(headers)) {
    if (!rawValue) continue;
    const key = rawKey.toLowerCase();
    const hasCanary =
      containsNeedle(rawValue, canaryKey) ||
      containsNeedle(rawValue, CANARY_PREFIX);
    if (!hasCanary) continue;

    if (key === "authorization" && surface === "router") {
      canaryInAuthHeader = true;
    } else {
      canaryOutsideAuthHeader = true;
    }
  }

  if (
    containsNeedle(path, canaryKey) ||
    containsNeedle(query, canaryKey) ||
    containsNeedle(bodyText, canaryKey) ||
    containsNeedle(path, CANARY_PREFIX) ||
    containsNeedle(query, CANARY_PREFIX) ||
    containsNeedle(bodyText, CANARY_PREFIX)
  ) {
    canaryOutsideAuthHeader = true;
  }

  return { canaryInAuthHeader, canaryOutsideAuthHeader };
}

export function scanForMarkers(
  haystack: string,
  markers: readonly string[],
): string[] {
  if (!haystack || markers.length === 0) return [];
  const found: string[] = [];
  for (const marker of markers) {
    if (marker && haystack.includes(marker)) {
      found.push(marker);
    }
  }
  return found;
}
