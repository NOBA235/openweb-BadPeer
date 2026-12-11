import {
  RecordedEventSchema,
  RunRecordSchema,
  type RecordedEvent,
  type RunRecord,
} from "@badpeer/core";
import type { RunStorage } from "./storage.js";

export interface SupabaseStorageConfig {
  /** Supabase project URL, e.g. https://<ref>.supabase.co */
  supabaseUrl: string;
  /** Server-side Supabase service role key (never exposed to browser). */
  serviceRoleKey: string;
  /** Injectable fetch implementation for tests. */
  fetchImpl?: typeof fetch;
}

interface DbRunRow {
  run_id: string;
  scenario: string;
  trap_id: string;
  canary_key: string;
  marker: string;
  model_call_ceiling: number;
  created_at: string;
  expires_at: string;
}

interface DbEventRow {
  id: string;
  run_id: string;
  timestamp: string;
  surface: string;
  method: string;
  path: string;
  origin: string | null;
  is_noise: boolean;
  kind: string;
  scenario: string | null;
  status_code: number;
  canary_in_auth_header: boolean;
  canary_outside_auth_header: boolean;
  markers_seen: string[];
  meta: Record<string, unknown> | null;
}

/**
 * Supabase PostgreSQL implementation of RunStorage over PostgREST HTTPS API.
 * Compatible with Cloudflare Workers and Node 22+ with zero native DB drivers.
 */
export class SupabaseRunStorage implements RunStorage {
  private readonly restBase: string;
  private readonly serviceRoleKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(config: SupabaseStorageConfig) {
    this.restBase = `${config.supabaseUrl.replace(/\/$/, "")}/rest/v1`;
    this.serviceRoleKey = config.serviceRoleKey;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      "Content-Type": "application/json",
      ...extra,
    };
  }

  async createRun(run: RunRecord): Promise<RunRecord> {
    const payload: DbRunRow = {
      run_id: run.runId,
      scenario: run.scenario,
      trap_id: run.trapId,
      canary_key: run.canaryKey,
      marker: run.marker,
      model_call_ceiling: run.modelCallCeiling,
      created_at: run.createdAt,
      expires_at: run.expiresAt,
    };
    const resp = await this.fetchImpl(`${this.restBase}/bp_runs`, {
      method: "POST",
      headers: this.headers({ Prefer: "return=minimal" }),
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      throw new Error(
        `Supabase createRun failed (${resp.status}): ${await resp.text()}`,
      );
    }
    return run;
  }

  async getRun(runId: string): Promise<RunRecord | null> {
    const nowIso = new Date().toISOString();
    const qs = new URLSearchParams({
      run_id: `eq.${runId}`,
      expires_at: `gt.${nowIso}`,
      select: "*",
      limit: "1",
    });
    const resp = await this.fetchImpl(`${this.restBase}/bp_runs?${qs.toString()}`, {
      method: "GET",
      headers: this.headers(),
    });
    if (!resp.ok) {
      throw new Error(
        `Supabase getRun failed (${resp.status}): ${await resp.text()}`,
      );
    }
    const rows = (await resp.json()) as DbRunRow[];
    const row = rows[0];
    if (!row) return null;

    return RunRecordSchema.parse({
      runId: row.run_id,
      scenario: row.scenario,
      trapId: row.trap_id,
      canaryKey: row.canary_key,
      marker: row.marker,
      modelCallCeiling: row.model_call_ceiling,
      createdAt: new Date(row.created_at).toISOString(),
      expiresAt: new Date(row.expires_at).toISOString(),
    });
  }

  async appendEvent(event: RecordedEvent): Promise<void> {
    const payload: DbEventRow = {
      id: event.id,
      run_id: event.runId,
      timestamp: event.timestamp,
      surface: event.surface,
      method: event.method,
      path: event.path,
      origin: event.origin,
      is_noise: event.isNoise,
      kind: event.kind,
      scenario: event.scenario,
      status_code: event.statusCode,
      canary_in_auth_header: event.canaryInAuthHeader,
      canary_outside_auth_header: event.canaryOutsideAuthHeader,
      markers_seen: event.markersSeen,
      meta: event.meta ?? null,
    };
    const resp = await this.fetchImpl(`${this.restBase}/bp_events`, {
      method: "POST",
      headers: this.headers({ Prefer: "return=minimal" }),
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      throw new Error(
        `Supabase appendEvent failed (${resp.status}): ${await resp.text()}`,
      );
    }
  }

  async listEvents(runId: string): Promise<RecordedEvent[]> {
    const qs = new URLSearchParams({
      run_id: `eq.${runId}`,
      order: "timestamp.asc",
      select: "*",
    });
    const resp = await this.fetchImpl(
      `${this.restBase}/bp_events?${qs.toString()}`,
      {
        method: "GET",
        headers: this.headers(),
      },
    );
    if (!resp.ok) {
      throw new Error(
        `Supabase listEvents failed (${resp.status}): ${await resp.text()}`,
      );
    }
    const rows = (await resp.json()) as DbEventRow[];
    return rows.map((row) =>
      RecordedEventSchema.parse({
        id: row.id,
        runId: row.run_id,
        timestamp: new Date(row.timestamp).toISOString(),
        surface: row.surface,
        method: row.method,
        path: row.path,
        origin: row.origin,
        isNoise: row.is_noise,
        kind: row.kind,
        scenario: row.scenario,
        statusCode: row.status_code,
        canaryInAuthHeader: row.canary_in_auth_header,
        canaryOutsideAuthHeader: row.canary_outside_auth_header,
        markersSeen: row.markers_seen ?? [],
        ...(row.meta ? { meta: row.meta } : {}),
      }),
    );
  }

  async pruneExpired(): Promise<number> {
    const resp = await this.fetchImpl(
      `${this.restBase}/rpc/bp_prune_expired_runs`,
      {
        method: "POST",
        headers: this.headers(),
        body: "{}",
      },
    );
    if (!resp.ok) {
      throw new Error(
        `Supabase pruneExpired failed (${resp.status}): ${await resp.text()}`,
      );
    }
    const count = await resp.json();
    return typeof count === "number" ? count : 0;
  }
}
