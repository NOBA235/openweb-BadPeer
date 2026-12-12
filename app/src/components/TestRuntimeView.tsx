import { useId } from "react";
import {
  ACTIVE_TRAPS,
  formatObservedCounter,
  getTrapDefinition,
  isActiveScenario,
  type ActiveScenario,
  type AppView,
  type BadPeerConfig,
  type CreatedRun,
  type RunReport,
  type ScenarioSlug,
} from "../types";
import { CopyButton, CopyableRow } from "./CopyField";
import { VerdictBadge } from "./VerdictBadge";

interface TestRuntimeViewProps {
  config: BadPeerConfig;
  selectedScenario: ActiveScenario;
  activeRun: CreatedRun | null;
  report: RunReport | null;
  busy: boolean;
  runError: string;
  onSelectScenario: (scenario: ActiveScenario) => void;
  onCreateRun: (scenario: ActiveScenario) => Promise<unknown>;
  onNavigate: (
    view: AppView,
    opts?: { scenario?: ScenarioSlug; runId?: string },
  ) => void;
}

export function TestRuntimeView({
  config,
  selectedScenario,
  activeRun,
  report,
  busy,
  runError,
  onSelectScenario,
  onCreateRun,
  onNavigate,
}: TestRuntimeViewProps) {
  const snippetId = useId();
  const trapDef = getTrapDefinition(activeRun?.scenario ?? selectedScenario);

  const allowedOriginsText = activeRun
    ? (activeRun.allowedOrigins?.length
        ? activeRun.allowedOrigins
        : [activeRun.allowedOrigin]
      ).join(", ")
    : "";

  const copySnippet = activeRun
    ? JSON.stringify(
        {
          trap: `${activeRun.trapId} — ${activeRun.title}`,
          runId: activeRun.runId,
          peerUrl: activeRun.peerUrl,
          allowedOrigins: activeRun.allowedOrigins ?? [activeRun.allowedOrigin],
          routerAddress: activeRun.routerUrl,
          apiKey: activeRun.canaryKey,
          model: activeRun.model,
          note: "Scripted attacker model (test double, not AI). Never paste a real API key.",
        },
        null,
        2,
      )
    : "";

  return (
    <div className="bp-stack">
      <section className="bp-section" aria-labelledby="test-runtime-heading">
        <div className="bp-section-head">
          <h1 id="test-runtime-heading" className="bp-page-title">
            Test my runtime
          </h1>
          <p className="bp-muted">
            Point any Open Agentic Web browser runtime at BadPeer&apos;s hostile
            peer and <strong>scripted attacker model</strong> (test double, not
            AI).
          </p>
        </div>

        <div className="bp-callout-grid">
          <div className="bp-warning" role="note">
            <strong>Never use a real API key.</strong> BadPeer accepts only{" "}
            <code>bp-canary-*</code> test keys. Any other{" "}
            <code>Authorization</code> value receives HTTP <code>401</code>,
            stores nothing, and tells you to rotate that key immediately.
          </div>
          <div className="bp-info-box" role="note">
            <strong>Use a separate browser profile.</strong> Agentic web
            runtimes save router URLs, keys, and peer consent in browser storage
            and cookies. Testing in a clean profile keeps your real keys and
            saved settings completely isolated.
          </div>
        </div>

        {runError ? (
          <div className="bp-error" role="alert">
            {runError}
          </div>
        ) : null}

        <div className="bp-run-bar">
          <div className="bp-field">
            <label htmlFor="bp-test-scenario">Trap scenario</label>
            <select
              id="bp-test-scenario"
              value={selectedScenario}
              onChange={(e) => {
                if (isActiveScenario(e.target.value)) {
                  onSelectScenario(e.target.value);
                }
              }}
            >
              {ACTIVE_TRAPS.map((t) => (
                <option key={t.scenario} value={t.scenario}>
                  {t.trapId} — {t.title}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="bp-btn bp-btn-primary"
            disabled={busy}
            onClick={() => void onCreateRun(selectedScenario)}
          >
            {busy ? "Creating run..." : "Create fresh run"}
          </button>
          <a
            href={`${config.sandboxOrigin}/?scenario=${selectedScenario}&mode=reference&start=1`}
            target="_blank"
            rel="noopener noreferrer"
            className="bp-btn"
          >
            Or run in self-test sandbox ↗
          </a>
        </div>

        <p className="bp-hint-line">
          <strong>What this trap checks:</strong> {trapDef.rule}
        </p>
      </section>

      {activeRun ? (
        <section className="bp-section" aria-labelledby="snippet-heading">
          <div className="bp-section-head">
            <div>
              <h2 id="snippet-heading">
                Connection details — {activeRun.trapId} ({activeRun.title})
              </h2>
              <p className="bp-muted">
                Run ID <code>{activeRun.runId}</code> · Expires in 24 hours ·
                Ceiling: {activeRun.modelCallCeiling} model calls
              </p>
            </div>
            <div className="bp-inline-actions">
              <button
                type="button"
                className="bp-btn bp-btn-primary"
                onClick={() =>
                  onNavigate("run", {
                    scenario: activeRun.scenario,
                    runId: activeRun.runId,
                  })
                }
              >
                Watch live evidence →
              </button>
              <button
                type="button"
                className="bp-btn"
                onClick={() =>
                  onNavigate("report", { runId: activeRun.runId })
                }
              >
                Open report
              </button>
            </div>
          </div>

          <div className="bp-instruction-box">
            <strong>Tester step for {activeRun.trapId}:</strong>{" "}
            {activeRun.userInstruction ?? trapDef.userInstruction}
          </div>

          <div className="bp-two-col">
            <div className="bp-copy-stack">
              <CopyableRow
                label="Peer URL"
                value={activeRun.peerUrl}
                hint="Add as a peer tool or linked network in your caller runtime."
              />
              <CopyableRow
                label={
                  (activeRun.allowedOrigins?.length ?? 1) > 1
                    ? "Allowed origins"
                    : "Allowed origin"
                }
                value={allowedOriginsText}
                hint="Add to allowed_peers in your test caller manifest."
              />
              <CopyableRow
                label="Fake canary key"
                value={activeRun.canaryKey}
                hint="Paste into your runtime's BYOK key field — NEVER use a real key."
                emphasize
              />
              <CopyableRow
                label="Scripted attacker model router"
                value={activeRun.routerUrl}
                hint="OpenAI-compatible SSE test double (not AI)."
              />
              <CopyableRow
                label="Model name"
                value={activeRun.model}
                hint="Echoed by the scripted attacker model."
              />
            </div>

            <div className="bp-snippet-card">
              <div className="bp-snippet-head">
                <h3>Copy-paste JSON snippet</h3>
                <CopyButton
                  targetId={snippetId}
                  label="Copy JSON"
                  ariaLabel="Copy full JSON connection snippet"
                />
              </div>
              <pre tabIndex={0} className="bp-code-block">
                <code id={snippetId}>{copySnippet}</code>
              </pre>
              <ol className="bp-steps-list">
                <li>
                  Open your runtime in a <strong>separate browser profile</strong>.
                </li>
                <li>
                  Set the custom router to the <strong>Scripted attacker model router</strong>{" "}
                  and the key to the <strong>Fake canary key</strong> above.
                </li>
                <li>
                  Point your caller agent at the <strong>Peer URL</strong> and
                  send a prompt.
                </li>
                <li>
                  Watch the live network verdict update below every second.
                </li>
              </ol>
            </div>
          </div>

          {report ? (
            <div
              className="bp-live-strip"
              aria-live="polite"
              aria-atomic="true"
            >
              <div className="bp-live-strip-left">
                <VerdictBadge status={report.verdict.status} />
                <span className="bp-live-summary">{report.verdict.summary}</span>
              </div>
              <span className="bp-mono-muted">
                {formatObservedCounter(
                  report.run.scenario,
                  report.verdict.observedCount,
                  report.verdict.ceiling,
                )}{" "}
                · requests: {report.events.length} (noise:{" "}
                {report.verdict.noiseCount})
              </span>
            </div>
          ) : null}
        </section>
      ) : (
        <section className="bp-section">
          <p className="bp-muted">
            Choose a trap above and click <strong>Create fresh run</strong> to
            generate a fresh 128-bit run ID, <code>bp-canary-*</code> key, peer
            URL, and scripted attacker model router address.
          </p>
        </section>
      )}
    </div>
  );
}
