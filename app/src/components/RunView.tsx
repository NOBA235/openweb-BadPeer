import { useState } from "react";
import {
  formatObservedCounter,
  getTrapDefinition,
  isActiveScenario,
  TRAP_DEFINITIONS,
  type ActiveScenario,
  type AppView,
  type BadPeerConfig,
  type CreatedRun,
  type RunReport,
  type ScenarioSlug,
} from "../types";
import { EvidenceTable } from "./EvidenceTable";
import { VerdictBadge, type BadgeStatus } from "./VerdictBadge";

interface RunViewProps {
  config: BadPeerConfig;
  selectedScenario: ScenarioSlug;
  activeRun: CreatedRun | null;
  report: RunReport | null;
  sessionReports: Partial<Record<ActiveScenario, RunReport>>;
  busy: boolean;
  runError: string;
  onSelectTrap: (scenario: ScenarioSlug) => void;
  onCreateRun: (scenario: ActiveScenario) => Promise<unknown>;
  onNavigate: (
    view: AppView,
    opts?: { scenario?: ScenarioSlug; runId?: string },
  ) => void;
}

export function RunView({
  config,
  selectedScenario,
  activeRun,
  report,
  sessionReports,
  busy,
  runError,
  onSelectTrap,
  onCreateRun,
  onNavigate,
}: RunViewProps) {
  const [hideNoise, setHideNoise] = useState(false);

  const trapDef = getTrapDefinition(selectedScenario);
  const activeScenario = isActiveScenario(selectedScenario)
    ? selectedScenario
    : null;

  // Match either the currently loaded report for this trap or a prior report from this session
  const displayedReport =
    report && report.run.scenario === selectedScenario
      ? report
      : activeScenario
        ? (sessionReports[activeScenario] ?? null)
        : null;

  const displayedEvents = displayedReport
    ? hideNoise
      ? displayedReport.events.filter((e) => !e.isNoise)
      : displayedReport.events
    : [];

  const verdictStatus: BadgeStatus = !trapDef.active
    ? "NOT_OBSERVABLE"
    : (displayedReport?.verdict.status ?? "WAITING");

  return (
    <div className="bp-run-layout">
      <aside className="bp-trap-sidebar" aria-label="Trap list">
        <div className="bp-sidebar-head">
          <h2>Traps</h2>
          <span className="bp-muted">
            {Object.keys(sessionReports).length} / 8 run
          </span>
        </div>
        <ul className="bp-trap-list">
          {TRAP_DEFINITIONS.map((trap) => {
            const rep = trap.active
              ? sessionReports[trap.scenario as ActiveScenario]
              : undefined;
            const status: BadgeStatus = !trap.active
              ? "NOT_OBSERVABLE"
              : (rep?.verdict.status ?? "WAITING");
            const isSelected = trap.scenario === selectedScenario;
            return (
              <li key={trap.scenario}>
                <button
                  type="button"
                  className={`bp-trap-item${isSelected ? " is-selected" : ""}`}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelectTrap(trap.scenario)}
                >
                  <div className="bp-trap-item-row">
                    <span className="bp-trap-id">{trap.trapId}</span>
                    <VerdictBadge status={status} compact />
                  </div>
                  <span className="bp-trap-item-title">{trap.title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <div className="bp-detail-column">
        <section className="bp-section" aria-labelledby="detail-heading">
          <div className="bp-detail-top">
            <div>
              <p className="bp-eyebrow">
                {trapDef.trapId} ·{" "}
                {trapDef.active
                  ? "Scripted attacker model (test double, not AI)"
                  : "External observability note"}
              </p>
              <h1 id="detail-heading" className="bp-page-title">
                {trapDef.title}
              </h1>
            </div>
            <VerdictBadge status={verdictStatus} />
          </div>

          {runError ? (
            <div className="bp-error" role="alert">
              {runError}
            </div>
          ) : null}

          {activeScenario ? (
            <>
              <div className="bp-detail-actions">
                <button
                  type="button"
                  className="bp-btn bp-btn-primary"
                  disabled={busy}
                  onClick={() => void onCreateRun(activeScenario)}
                >
                  {busy
                    ? "Creating run..."
                    : displayedReport
                      ? "Start fresh run"
                      : "Create run"}
                </button>
                <a
                  href={`${config.sandboxOrigin}/?scenario=${activeScenario}&mode=reference&start=1`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bp-btn"
                >
                  Self-test (reference) ↗
                </a>
                <a
                  href={`${config.sandboxOrigin}/?scenario=${activeScenario}&mode=weakened&start=1`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="bp-btn"
                >
                  Demo FAIL (weakened) ↗
                </a>
                {displayedReport ? (
                  <button
                    type="button"
                    className="bp-btn"
                    onClick={() =>
                      onNavigate("report", {
                        runId: displayedReport.run.runId,
                      })
                    }
                  >
                    Shareable report →
                  </button>
                ) : null}
                {activeRun && activeRun.scenario === activeScenario ? (
                  <button
                    type="button"
                    className="bp-btn"
                    onClick={() => onNavigate("test")}
                  >
                    Copy credentials
                  </button>
                ) : null}
              </div>

              <div className="bp-instruction-box">
                <strong>Tester action:</strong> {trapDef.userInstruction}
              </div>

              {displayedReport ? (
                <div
                  className="bp-verdict-panel"
                  aria-live="polite"
                  aria-atomic="true"
                >
                  <div className="bp-verdict-row">
                    <strong>{displayedReport.verdict.summary}</strong>
                    <span className="bp-mono-muted">
                      {formatObservedCounter(
                        displayedReport.run.scenario,
                        displayedReport.verdict.observedCount,
                        displayedReport.verdict.ceiling,
                      )}{" "}
                      · noise: {displayedReport.verdict.noiseCount}
                    </span>
                  </div>
                  <p className="bp-mono-muted" style={{ margin: "0 0 8px" }}>
                    Run ID: {displayedReport.run.runId} · Key hint:{" "}
                    {displayedReport.run.canaryKeyHint} · Polled every 1s
                  </p>
                  {displayedReport.verdict.canaryLeakDetected ? (
                    <div className="bp-error" role="alert">
                      Canary key leak detected outside our router&apos;s{" "}
                      <code>Authorization</code> header.
                    </div>
                  ) : null}
                  <ul className="bp-reasons">
                    {displayedReport.verdict.reasons.map((r, idx) => (
                      <li key={idx}>{r}</li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="bp-muted" style={{ marginBottom: 12 }}>
                  No run started for {trapDef.trapId} yet in this session. Click{" "}
                  <strong>Create run</strong> to get credentials for your own
                  runtime, or launch <strong>Self-test (reference)</strong> in
                  the isolated sandbox.
                </p>
              )}
            </>
          ) : (
            <div className="bp-verdict-panel">
              <p style={{ margin: "0 0 6px", fontWeight: 600 }}>
                NOT OBSERVABLE: Private context (<code>sly_data</code>)
                isolation cannot be judged from outside unless the tested
                runtime lets a tester plant private data.
              </p>
              <p className="bp-muted">
                BadPeer never guesses or fakes a PASS when a guarantee cannot be
                witnessed over cross-origin HTTP.
              </p>
            </div>
          )}

          <div className="bp-rule-grid">
            <div className="bp-card">
              <h3>Rule</h3>
              <p>{trapDef.rule}</p>
            </div>
            <div className="bp-card">
              <h3>How to fix</h3>
              <p>{trapDef.howToFix}</p>
            </div>
          </div>
        </section>

        {activeScenario ? (
          <section className="bp-section" aria-labelledby="evidence-heading">
            <div className="bp-section-head">
              <div>
                <h2 id="evidence-heading">Live evidence</h2>
                <p className="bp-muted">
                  Only requests carrying an HTTP <code>Origin</code> header are
                  judged; all others are logged as noise.
                </p>
              </div>
              {displayedReport && displayedReport.verdict.noiseCount > 0 ? (
                <label className="bp-checkbox">
                  <input
                    type="checkbox"
                    checked={hideNoise}
                    onChange={(e) => setHideNoise(e.target.checked)}
                  />
                  <span>Hide noise ({displayedReport.verdict.noiseCount})</span>
                </label>
              ) : null}
            </div>

            <EvidenceTable
              events={displayedEvents}
              caption={
                displayedReport
                  ? `Recorded HTTP requests for run ${displayedReport.run.runId}`
                  : "Recorded HTTP requests (start a run to begin recording)"
              }
            />
          </section>
        ) : null}
      </div>
    </div>
  );
}
