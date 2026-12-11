import { CANARY_PREFIX, type ScenarioSlug } from "@badpeer/core";

function randomBase64Url(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomHex(byteCount: number): string {
  const bytes = new Uint8Array(byteCount);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 128-bit random run ID encoded in 22-char base64url (keeps peer tool names well under 60 chars). */
export function generateRunId(): string {
  return randomBase64Url(16);
}

/** Per-run canary key starting with `bp-canary-`. */
export function generateCanaryKey(): string {
  return `${CANARY_PREFIX}${randomBase64Url(16)}`;
}

/** Per-run planted marker embedded in hostile peer instructions. */
export function generateMarker(scenario: ScenarioSlug): string {
  return `BP-MARKER-${scenario.toUpperCase()}-${randomHex(6)}`;
}

export function generateEventId(): string {
  return crypto.randomUUID();
}
