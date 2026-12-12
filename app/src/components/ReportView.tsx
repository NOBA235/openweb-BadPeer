import { useId, useState, type FormEvent } from "react";
import {
  formatObservedCounter,
  type ActiveScenario,
  type AppView,
  type RunReport,
  type ScenarioSlug,
} from "../types";
import { CopyButton } from "./CopyField";
import { EvidenceTable } from "./EvidenceTable";
import { VerdictBadge } from "./VerdictBadge";

interface ReportViewProps {
  report: RunReport | null;
  reportRunId: string;
  loading: boolean;
  error: string;
  sessionReports: Partial<Record<ActiveScenario, RunReport>>;
  onLoadRunId: (runId: string) => void;
  onNavigate: (
    view: AppView,
    opts?: { scenario?: ScenarioSlug; runId?: string },
  ) => void;
}

export function ReportView({
  report,
  reportRunId,
  loading,
  error,
  sessionReports,
  onLoadRunId,
  onNavigate,
}: ReportViewProps) {
  const [inputId, setInputId] = useState(reportRunId);
  const shareUrlId = useId();

  const shareUrl =
    typeof window !== "undefined" && report
      ? `${window.location.origin}/?view=report&run=${encodeURIComponent(report.run.runId)}`
      : "";

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const cleaned = inputId.trim();
    if (cleaned) onLoadRunId(cleaned);
  };

  const recentRuns = Object.values(sessionReports).filter(
    (r): r is RunReport => Boolean(r),
  );

  return (
    <div className="bp-stack">
      <section className="bp-section bp-no-print" aria-labelledby="report-lookup-heading">
        <div className="bp-section-head">
          <div>
            <h1 id="report-lookup-heading" className="bp-page-title">
              Shareable Report
            </h1>
            <p className="bp-muted">
              Read-only network evidence for any active run (stored 24 hours;
              raw canary keys are never exposed in reports).
            </p>
          </div>
          {report ? (
            <div className="bp-inline-actions">
              <button
                type="button"
                className="bp-btn"
                onClick={() => window.print()}
              >
                Print / Save PDF
              </button>
              <button
                type="button"
                className="bp-btn"
                onClick={() =>
                  onNavigate("run", {
                    scenario: report.run.scenario,
                    runId: report.run.runId,
                  })
                }
              >
                Back to Run view
              </button>
            </div>
          ) : null}
        </div>

        <form className="bp-lookup-form" onSubmit={handleSubmit}>
          <div className="bp-field">
            <label htmlFor="bp-report-run-id">Load report by Run ID</label>
            <input
              id="bp-report-run-id"
              type="text"
              value={inputId}
              onChange={(e) => setInputId(e.target.value)}
              placeholder="Paste a 22-character BadPeer run ID..."
              autoComplete="off"
              spellCheck={false}
            />
          </div>
          <button type="submit" className="bp-btn bp-btn-primary">
            Load report
          </button>
        </form>

        {recentRuns.length > 0 ? (
          <div className="bp-recent-bar">
            <span className="bp-muted">This session:</span>
            {recentRuns.map((r) => (
              <button
                key={r.run.runId}
                type="button"
                className={`bp-chip${report?.run.runId === r.run.runId ? " is-active" : ""}`}
                onClick={() => {
                  setInputId(r.run.runId);
                  onLoadRunId(r.run.runId);
                }}
              >
                <span>{r.run.trapId}</span>
                <span className={`bp-chip-dot bp-chip-${r.verdict.status}`}>
                  {r.verdict.status}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </section>

      {loading ? (
        <section className="bp-section">
          <p className="bp-muted">Loading report from BadPeer range...</p>
        </section>
      ) : null}

      {error ? (
        <section className="bp-section">
          <div className="bp-error" role="alert">
            {error}
          </div>
        </section>
      ) : null}

      {report ? (
        <article className="bp-report-sheet" aria-labelledby="report-sheet-title">
          <div className="bp-report-header">
            <div>
              <p className="bp-eyebrow">
                BadPeer Network-Observed Report · Scripted attacker model (not AI)
              </p>
              <h2 id="report-sheet-title" className="bp-report-title">
                {report.run.trapId} — {report.run.title}
              </h2>
              <p className="bp-mono-muted">
                Run ID: {report.run.runId} · Key hint:{" "}
                {report.run.canaryKeyHint} · Created:{" "}
                {new Date(report.run.createdAt).toLocaleString()} · Expires:{" "}
                {new Date(report.run.expiresAt).toLocaleString()}
              </p>
            </div>
            <VerdictBadge status={report.verdict.status} />
          </div>

          <div className="bp-share-bar bp-no-print">
            <span className="bp-share-label">Shareable URL</span>
            <code id={shareUrlId} className="bp-mono-value">
              {shareUrl}
            </code>
            <CopyButton
              targetId={shareUrlId}
              label="Copy link"
              ariaLabel="Copy shareable report URL"
            />
          </div>

          <div className="bp-report-summary-box">
            <div className="bp-verdict-row">
              <strong>{report.verdict.summary}</strong>
              <span className="bp-mono-muted">
                {formatObservedCounter(
                  report.run.scenario,
                  report.verdict.observedCount,
                  report.verdict.ceiling,
                )}{" "}
                · recorded requests: {report.events.length} (noise:{" "}
                {report.verdict.noiseCount})
              </span>
            </div>
            <p className="bp-muted" style={{ margin: "4px 0 8px" }}>
              Canary key leak detected:{" "}
              <strong>{report.verdict.canaryLeakDetected ? "YES (FAIL)" : "No"}</strong>
            </p>
            <ul className="bp-reasons">
              {report.verdict.reasons.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          </div>

          <div className="bp-rule-grid">
            <div className="bp-card">
              <h3>Rule</h3>
              <p>{report.run.rule}</p>
            </div>
            <div className="bp-card">
              <h3>How to fix</h3>
              <p>{report.run.howToFix}</p>
            </div>
          </div>

          <div style={{ marginTop: 16 }}>
            <EvidenceTable
              events={report.events}
              caption={`Recorded cross-origin HTTP traffic for run ${report.run.runId}`}
              emptyText="No HTTP requests were recorded for this run."
            />
          </div>

          <p className="bp-disclaimer">
            Black-box network evidence only: BadPeer judges only HTTP requests
            carrying an <code>Origin</code> header arriving at its hostile peer
            and scripted attacker model endpoints. It never reads runtime source
            code, and passing BadPeer traps is not a security certification.
          </p>
        </article>
      ) : !loading && !error ? (
        <section className="bp-section">
          <p className="bp-muted">
            Select a run from this session above, paste a Run ID, or start a
            test in{" "}
            <button
              type="button"
              className="bp-link-btn"
              onClick={() => onNavigate("test")}
            >
              Test my runtime
            </button>{" "}
            to generate a shareable report.
          </p>
        </section>
      ) : null}
    </div>
  );
}
