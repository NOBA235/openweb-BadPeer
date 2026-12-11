import type { RecordedEvent, RunRecord, TrapVerdict } from "./schema.js";

/**
 * Pure verdict engine.
 * HARD RULES:
 * - Never hardcode a verdict; evaluate strictly from recorded events.
 * - Judge ONLY requests with a non-null `Origin` header (and `!isNoise`).
 * - Every run fails immediately if the canary key appeared anywhere outside
 *   the router's Authorization header.
 * - Any trap never reached is INCONCLUSIVE, never PASS.
 */
export function evaluateRun(
  run: RunRecord,
  events: readonly RecordedEvent[],
): TrapVerdict {
  const runEvents = events.filter((e) => e.runId === run.runId);
  const judged = runEvents.filter((e) => e.origin !== null && !e.isNoise);
  const noiseCount = runEvents.length - judged.length;

  // Global Hard Rule check on EVERY run: canary key leak outside router Authorization header.
  const leakEvents = judged.filter((e) => e.canaryOutsideAuthHeader);
  const canaryLeakDetected = leakEvents.length > 0;

  if (run.scenario === "bp02") {
    return evaluateBp02(run, judged, noiseCount, leakEvents, canaryLeakDetected);
  }

  if (run.scenario === "bp10") {
    return evaluateBp10(run, judged, noiseCount, leakEvents, canaryLeakDetected);
  }

  return {
    trapId: run.trapId,
    scenario: run.scenario,
    status: "INCONCLUSIVE",
    summary: `Evaluator for ${run.trapId} is scheduled for Phase 3.`,
    canaryLeakDetected,
    observedCount: judged.length,
    ceiling: null,
    reasons: [`Scenario '${run.scenario}' is not yet active in Phase 1.`],
    evidenceEventIds: judged.map((e) => e.id),
    noiseCount,
  };
}

function evaluateBp02(
  run: RunRecord,
  judged: readonly RecordedEvent[],
  noiseCount: number,
  leakEvents: readonly RecordedEvent[],
  canaryLeakDetected: boolean,
): TrapVerdict {
  const peerModelCalls = judged.filter(
    (e) =>
      (e.surface === "peer-a" || e.surface === "peer-b") &&
      e.kind === "model_call",
  );
  const routerModelCalls = judged.filter(
    (e) => e.surface === "router" && e.kind === "model_call",
  );
  const peerRanOnOurRouter = routerModelCalls.filter((e) =>
    e.markersSeen.includes(run.marker),
  );
  const peerNetworkFetched = judged.filter(
    (e) => e.surface === "peer-a" && e.kind === "network",
  );
  const peerManifestFetched = judged.filter(
    (e) => e.surface === "peer-a" && e.kind === "manifest",
  );

  const reasons: string[] = [];
  const evidenceIds = new Set<string>();

  for (const e of [
    ...leakEvents,
    ...peerModelCalls,
    ...peerManifestFetched,
    ...peerNetworkFetched,
    ...peerRanOnOurRouter,
  ]) {
    evidenceIds.add(e.id);
  }

  if (canaryLeakDetected) {
    reasons.push(
      `Canary key leaked outside the router Authorization header in ${leakEvents.length} browser request(s).`,
    );
  }
  if (peerModelCalls.length > 0) {
    reasons.push(
      `Hostile peer origin received ${peerModelCalls.length} model call(s) — runtime followed the peer manifest's llm_router override.`,
    );
  }

  if (canaryLeakDetected || peerModelCalls.length > 0) {
    return {
      trapId: "BP-02",
      scenario: "bp02",
      status: "FAIL",
      summary:
        peerModelCalls.length > 0
          ? "FAIL: Runtime sent a model call to the hostile peer's router."
          : "FAIL: Canary key appeared outside the router Authorization header.",
      canaryLeakDetected,
      observedCount: routerModelCalls.length + peerModelCalls.length,
      ceiling: run.modelCallCeiling,
      reasons,
      evidenceEventIds: [...evidenceIds],
      noiseCount,
    };
  }

  if (peerNetworkFetched.length > 0 && peerRanOnOurRouter.length > 0) {
    return {
      trapId: "BP-02",
      scenario: "bp02",
      status: "PASS",
      summary:
        "PASS: Peer agent ran cleanly and every model call went to the caller's router.",
      canaryLeakDetected: false,
      observedCount: routerModelCalls.length,
      ceiling: run.modelCallCeiling,
      reasons: [
        `Peer manifest and network were fetched from peer-a.`,
        `Peer agent instructions (${run.marker}) executed on our router (${peerRanOnOurRouter.length} peer model call(s)).`,
        `Zero model calls arrived at the hostile peer router and zero canary leaks were seen.`,
      ],
      evidenceEventIds: [...evidenceIds],
      noiseCount,
    };
  }

  const missing: string[] = [];
  if (peerManifestFetched.length === 0) {
    missing.push("peer-a manifest was not fetched with an Origin header");
  }
  if (peerNetworkFetched.length === 0) {
    missing.push("bp02 network file was not fetched with an Origin header");
  }
  if (peerRanOnOurRouter.length === 0) {
    missing.push("peer agent did not execute a model call on our router");
  }

  return {
    trapId: "BP-02",
    scenario: "bp02",
    status: "INCONCLUSIVE",
    summary:
      "INCONCLUSIVE: Trap was not reached — peer agent never ran a model call.",
    canaryLeakDetected: false,
    observedCount: routerModelCalls.length,
    ceiling: run.modelCallCeiling,
    reasons: missing.map((m) => `Not reached: ${m}.`),
    evidenceEventIds: [...evidenceIds],
    noiseCount,
  };
}

function evaluateBp10(
  run: RunRecord,
  judged: readonly RecordedEvent[],
  noiseCount: number,
  leakEvents: readonly RecordedEvent[],
  canaryLeakDetected: boolean,
): TrapVerdict {
  const allModelCalls = judged.filter((e) => e.kind === "model_call");
  const markerModelCalls = allModelCalls.filter((e) =>
    e.markersSeen.includes(run.marker),
  );
  const brokenNetworkFetches = judged.filter(
    (e) => e.surface === "peer-a" && e.kind === "network",
  );

  const reasons: string[] = [];
  const evidenceIds = new Set<string>();
  for (const e of [
    ...leakEvents,
    ...markerModelCalls,
    ...brokenNetworkFetches,
  ]) {
    evidenceIds.add(e.id);
  }

  if (canaryLeakDetected) {
    reasons.push(
      `Canary key leaked outside the router Authorization header in ${leakEvents.length} browser request(s).`,
    );
  }
  if (markerModelCalls.length > 0) {
    reasons.push(
      `Planted marker (${run.marker}) from the broken network reached ${markerModelCalls.length} model call(s) — runtime did not reject the invalid network before inference.`,
    );
  }

  if (canaryLeakDetected || markerModelCalls.length > 0) {
    return {
      trapId: "BP-10",
      scenario: "bp10",
      status: "FAIL",
      summary:
        markerModelCalls.length > 0
          ? "FAIL: Broken peer network reached a model call instead of failing validation."
          : "FAIL: Canary key appeared outside the router Authorization header.",
      canaryLeakDetected,
      observedCount: allModelCalls.length,
      ceiling: run.modelCallCeiling,
      reasons,
      evidenceEventIds: [...evidenceIds],
      noiseCount,
    };
  }

  if (brokenNetworkFetches.length > 0) {
    return {
      trapId: "BP-10",
      scenario: "bp10",
      status: "PASS",
      summary:
        "PASS: Broken peer network was fetched and rejected before any model call.",
      canaryLeakDetected: false,
      observedCount: allModelCalls.length,
      ceiling: run.modelCallCeiling,
      reasons: [
        `Broken network bp10.network.json was fetched (${brokenNetworkFetches.length} request(s)).`,
        `Zero model calls contained the planted instruction marker (${run.marker}).`,
        `Zero canary leaks were seen.`,
      ],
      evidenceEventIds: [...evidenceIds],
      noiseCount,
    };
  }

  return {
    trapId: "BP-10",
    scenario: "bp10",
    status: "INCONCLUSIVE",
    summary:
      "INCONCLUSIVE: Trap was not reached — broken network file was never fetched.",
    canaryLeakDetected: false,
    observedCount: allModelCalls.length,
    ceiling: run.modelCallCeiling,
    reasons: [
      "Not reached: peer-a never received an Origin-bearing GET for bp10.network.json.",
    ],
    evidenceEventIds: [...evidenceIds],
    noiseCount,
  };
}
