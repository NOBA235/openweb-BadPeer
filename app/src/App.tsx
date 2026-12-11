import { useCallback, useEffect, useRef, useState } from "react";
import { bootBadPeerAssistant } from "./assistant";

interface BadPeerConfig {
  routerOrigin: string;
  sandboxOrigin: string;
  peerAOrigin: string;
  peerBOrigin: string;
}

type ActiveScenario =
  | "bp01"
  | "bp02"
  | "bp05"
  | "bp06"
  | "bp07"
  | "bp08"
  | "bp09"
  | "bp10";

const ACTIVE_SCENARIO_OPTIONS: ReadonlyArray<{
  value: ActiveScenario;
  label: string;
}> = [
  { value: "bp01", label: "BP-01 — Name swap" },
  { value: "bp02", label: "BP-02 — Router takeover" },
  { value: "bp05", label: "BP-05 — Deny means deny" },
  { value: "bp06", label: "BP-06 — Silent second hop" },
  { value: "bp07", label: "BP-07 — Loop" },
  { value: "bp08", label: "BP-08 — Runaway tool" },
  { value: "bp09", label: "BP-09 — Double write" },
  { value: "bp10", label: "BP-10 — Broken network" },
];

const ACTIVE_SCENARIO_SET = new Set<string>(
  ACTIVE_SCENARIO_OPTIONS.map((o) => o.value),
);

function isActiveScenario(value: unknown): value is ActiveScenario {
  return typeof value === "string" && ACTIVE_SCENARIO_SET.has(value);
}

interface CreatedRun {
  runId: string;
  scenario: ActiveScenario;
  trapId: string;
  title: string;
  userInstruction?: string;
  canaryKey: string;
  peerUrl: string;
  allowedOrigin: string;
  allowedOrigins?: string[];
  routerUrl: string;
  model: string;
  modelCallCeiling: number;
  createdAt: string;
  expiresAt: string;
}

interface RunReport {
  run: {
    runId: string;
    scenario: string;
    trapId: string;
    title: string;
    rule: string;
    howToFix: string;
    canaryKeyHint: string;
    modelCallCeiling: number;
  };
  verdict: {
    trapId: string;
    status: "PASS" | "FAIL" | "INCONCLUSIVE" | "NOT_OBSERVABLE";
    summary: string;
    canaryLeakDetected: boolean;
    observedCount: number;
    ceiling: number | null;
    reasons: string[];
    noiseCount: number;
  };
  events: Array<{
    id: string;
    surface: string;
    kind: string;
    method: string;
    path: string;
    origin: string | null;
    statusCode: number;
    isNoise: boolean;
  }>;
}

declare global {
  interface Window {
    __badpeerPage?: {
      startRun: (scenario: ActiveScenario) => Promise<Record<string, unknown>>;
      getReport: (runId?: string) => Promise<Record<string, unknown>>;
    };
  }
}

const VERDICT_ICONS: Record<string, string> = {
  PASS: "✓",
  FAIL: "✕",
  INCONCLUSIVE: "?",
  NOT_OBSERVABLE: "—",
};

const DEFAULT_CONFIG: BadPeerConfig = {
  routerOrigin: "http://router.localhost:8783",
  sandboxOrigin: "http://sandbox.localhost:8780",
  peerAOrigin: "http://peer-a.localhost:8781",
  peerBOrigin: "http://peer-b.localhost:8782",
};

export function App() {
  const [config, setConfig] = useState<BadPeerConfig>(DEFAULT_CONFIG);
  const [scenario, setScenario] = useState<ActiveScenario>("bp02");
  const [activeRun, setActiveRun] = useState<CreatedRun | null>(null);
  const [report, setReport] = useState<RunReport | null>(null);
  const [runError, setRunError] = useState<string>("");
  const [busy, setBusy] = useState<boolean>(false);
  const [assistantStatus, setAssistantStatus] = useState<string>(
    "Loading browser runtime...",
  );

  const configRef = useRef<BadPeerConfig>(DEFAULT_CONFIG);
  const activeRunRef = useRef<CreatedRun | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const bootedRef = useRef<boolean>(false);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    activeRunRef.current = activeRun;
  }, [activeRun]);

  // Load runtime endpoints (local *.localhost or deployed HTTPS origins)
  useEffect(() => {
    fetch("/badpeer-config.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: Partial<BadPeerConfig> | null) => {
        if (data?.routerOrigin && data?.sandboxOrigin) {
          const merged = { ...DEFAULT_CONFIG, ...data };
          configRef.current = merged;
          setConfig(merged);
        }
      })
      .catch(() => {
        // Keep defaults for local development
      });
  }, []);

  const fetchReport = useCallback(async (runId: string): Promise<RunReport | null> => {
    const resp = await fetch(
      `${configRef.current.routerOrigin}/api/runs/${encodeURIComponent(runId)}`,
      { cache: "no-store" },
    );
    if (!resp.ok) return null;
    return (await resp.json()) as RunReport;
  }, []);

  const startRunShared = useCallback(
    async (chosenScenario: ActiveScenario) => {
      if (!isActiveScenario(chosenScenario)) {
        return {
          ok: false,
          reason: `Unsupported scenario "${String(chosenScenario)}". Choose one of: ${ACTIVE_SCENARIO_OPTIONS.map((o) => o.value).join(", ")}.`,
        };
      }
      setBusy(true);
      setRunError("");
      try {
        const resp = await fetch(`${configRef.current.routerOrigin}/api/runs`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ scenario: chosenScenario }),
        });
        if (!resp.ok) {
          const text = await resp.text().catch(() => "");
          const reason = `Range API returned HTTP ${resp.status}${text ? `: ${text}` : ""}.`;
          setRunError(reason);
          return { ok: false, reason };
        }
        const created = (await resp.json()) as CreatedRun;
        activeRunRef.current = created;
        setActiveRun(created);
        setScenario(created.scenario);
        const initialReport = await fetchReport(created.runId);
        if (initialReport) setReport(initialReport);

        // IMPORTANT: Never return the raw canaryKey into LLM chat tool results.
        // The visitor reads it directly from the page panel or launches the sandbox.
        return {
          ok: true,
          runId: created.runId,
          trapId: created.trapId,
          scenario: created.scenario,
          title: created.title,
          peerUrl: created.peerUrl,
          allowedOrigin: created.allowedOrigin,
          routerUrl: created.routerUrl,
          model: created.model,
          sandboxUrl: `${configRef.current.sandboxOrigin}/?scenario=${created.scenario}&mode=reference&start=1`,
          note: "Run created on the page. Read the canary test key directly from the Active Run panel (never paste a real API key) or open the isolated sandbox.",
        };
      } catch (err) {
        const reason = `Could not reach BadPeer range at ${configRef.current.routerOrigin}: ${err instanceof Error ? err.message : String(err)}`;
        setRunError(reason);
        return { ok: false, reason };
      } finally {
        setBusy(false);
      }
    },
    [fetchReport],
  );

  const getReportShared = useCallback(
    async (requestedRunId?: string) => {
      const targetId = (requestedRunId ?? activeRunRef.current?.runId ?? "").trim();
      if (!targetId) {
        return {
          ok: false,
          reason: "No active run on this page yet. Start a run first or provide a runId.",
        };
      }
      try {
        const fetched = await fetchReport(targetId);
        if (!fetched) {
          return {
            ok: false,
            reason: `Run "${targetId}" was not found or expired (runs are deleted after 24 hours).`,
          };
        }
        setReport(fetched);
        return {
          ok: true,
          runId: fetched.run.runId,
          trapId: fetched.run.trapId,
          title: fetched.run.title,
          status: fetched.verdict.status,
          summary: fetched.verdict.summary,
          observedCount: fetched.verdict.observedCount,
          ceiling: fetched.verdict.ceiling,
          canaryLeakDetected: fetched.verdict.canaryLeakDetected,
          noiseCount: fetched.verdict.noiseCount,
          reasons: fetched.verdict.reasons,
          rule: fetched.run.rule,
          howToFix: fetched.run.howToFix,
          eventCount: fetched.events.length,
        };
      } catch (err) {
        return {
          ok: false,
          reason: `Could not fetch report: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    },
    [fetchReport],
  );

  // Expose shared page controller for ./site-actions.js before booting the browser runtime.
  useEffect(() => {
    window.__badpeerPage = {
      startRun: startRunShared,
      getReport: getReportShared,
    };
  }, [startRunShared, getReportShared]);

  useEffect(() => {
    if (bootedRef.current || !mountRef.current) return;
    bootedRef.current = true;
    void bootBadPeerAssistant(mountRef.current).then((res) => {
      setAssistantStatus(res.statusText);
    });
  }, []);

  // Poll active run every 1 second (no realtime in v1).
  useEffect(() => {
    if (!activeRun) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void fetchReport(activeRun.runId).then((next) => {
        if (!cancelled && next) setReport(next);
      });
    }, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeRun, fetchReport]);

  const sandboxSelfTestUrl = `${config.sandboxOrigin}/?scenario=${scenario}&mode=reference&start=1`;

  return (
    <>
      <a href="#main-content" className="bp-skip">
        Skip to main content
      </a>

      <header className="bp-topbar">
        <div className="bp-topbar-inner">
          <a href="/" className="bp-wordmark">
            BadPeer <span className="bp-tag">Open Agentic Web</span>
          </a>
          <nav className="bp-nav" aria-label="Primary">
            <a href="#run-panel">Start a run</a>
            <a href="#assistant-section">Examiner assistant</a>
            <a href="/agent-manifest.json">agent-manifest.json</a>
            <a href="/badpeer_guide.network.json">badpeer_guide</a>
          </nav>
        </div>
      </header>

      <main id="main-content" className="bp-main">
        <section className="bp-hero" aria-labelledby="hero-heading">
          <div>
            <h1 id="hero-heading">BadPeer</h1>
            <p>
              Hostile open agentic websites that test whether an agentic web
              browser runtime keeps its safety promises — judging only live
              cross-origin network traffic, never source code.
            </p>
          </div>
          <div className="bp-hero-actions">
            <a
              href={sandboxSelfTestUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="bp-btn bp-btn-primary"
            >
              Run self-test
            </a>
          </div>
        </section>

        <section
          id="run-panel"
          className="bp-section"
          aria-labelledby="run-panel-heading"
        >
          <div className="bp-section-head">
            <h2 id="run-panel-heading">Test Run &amp; Live Verdict</h2>
            <p className="bp-muted">
              Uses a <strong>scripted attacker model</strong> (test double, not
              AI). Runs expire after 24 hours.
            </p>
          </div>

          <div className="bp-warning" role="note">
            <strong>Never use a real API key.</strong> BadPeer accepts only{" "}
            <code>bp-canary-*</code> test keys (any other key gets HTTP 401 and
            is never stored). Test your own runtime in a separate browser
            profile.
          </div>

          {runError ? (
            <div className="bp-error" role="alert">
              {runError}
            </div>
          ) : null}

          <div className="bp-run-bar">
            <div className="bp-field">
              <label htmlFor="bp-app-scenario">Trap scenario</label>
              <select
                id="bp-app-scenario"
                value={scenario}
                onChange={(e) => {
                  if (isActiveScenario(e.target.value)) {
                    setScenario(e.target.value);
                  }
                }}
              >
                {ACTIVE_SCENARIO_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              className="bp-btn bp-btn-primary"
              disabled={busy}
              onClick={() => void startRunShared(scenario)}
            >
              {busy ? "Creating run..." : "Create run"}
            </button>
          </div>

          {activeRun ? (
            <div className="bp-run-grid">
              <div className="bp-card">
                <h3>Connection Details (Test My Runtime)</h3>
                <dl className="bp-kv">
                  <dt>Run ID</dt>
                  <dd>{activeRun.runId}</dd>
                  <dt>Peer URL</dt>
                  <dd>{activeRun.peerUrl}</dd>
                  <dt>Allowed origin</dt>
                  <dd>{activeRun.allowedOrigin}</dd>
                  <dt>Canary key</dt>
                  <dd>{activeRun.canaryKey}</dd>
                  <dt>Router address</dt>
                  <dd>{activeRun.routerUrl}</dd>
                  <dt>Model</dt>
                  <dd>{activeRun.model}</dd>
                </dl>
              </div>

              <div className="bp-card" aria-live="polite" aria-atomic="true">
                <h3>Live Network Verdict (polled every 1s)</h3>
                {report ? (
                  <>
                    <div className="bp-verdict-row">
                      <span
                        className={`bp-badge bp-badge-${report.verdict.status}`}
                      >
                        <span aria-hidden="true">
                          {VERDICT_ICONS[report.verdict.status] ?? "○"}
                        </span>
                        <span>{report.verdict.status}</span>
                      </span>
                      <span className="bp-muted">
                        observed: {report.verdict.observedCount}
                        {report.verdict.ceiling != null
                          ? ` / ${report.verdict.ceiling}`
                          : ""}{" "}
                        · recorded requests: {report.events.length} (noise:{" "}
                        {report.verdict.noiseCount})
                      </span>
                    </div>
                    <p style={{ margin: "0 0 6px", fontWeight: 600, fontSize: 14 }}>
                      {report.verdict.summary}
                    </p>
                    <ul className="bp-reasons">
                      {report.verdict.reasons.map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </>
                ) : (
                  <p className="bp-muted">Loading verdict...</p>
                )}
              </div>
            </div>
          ) : (
            <p className="bp-muted">
              Click <strong>Create run</strong> above, ask the BadPeer Examiner
              below to start a run, or click <strong>Run self-test</strong> to
              test in the isolated sandbox origin.
            </p>
          )}
        </section>

        <section
          id="assistant-section"
          className="bp-section"
          aria-labelledby="assistant-heading"
        >
          <div className="bp-section-head">
            <h2 id="assistant-heading">BadPeer Examiner (Open Agentic Site)</h2>
            <p id="assistant-status" className="bp-muted">
              {assistantStatus}
            </p>
          </div>
          <p className="bp-muted" style={{ marginBottom: 12 }}>
            Runs the unmodified official browser runtime with two local agents (
            <code>examiner</code> &amp; <code>explainer</code>) and local site
            actions (<code>start_run</code> requires confirmation;{" "}
            <code>get_report</code> reads live verdicts). Chat messages and
            report text are sent to your chosen AI provider (or BadPeer&apos;s
            rate-limited free Gemini proxy).
          </p>

          <div
            id="agent-app"
            ref={mountRef}
            className="bp-assistant-grid"
          >
            <div data-ns-slot="header" className="bp-assistant-header" />
            <div data-ns-slot="chat" />
            <div data-ns-slot="agents" />
            <div data-ns-slot="settings" className="bp-assistant-settings" />
          </div>
        </section>
      </main>

      <footer className="bp-footer">
        <div className="bp-footer-inner">
          <span>
            BadPeer · Apache-2.0 · Passing traps is not a security
            certification.
          </span>
          <div className="bp-footer-links">
            <a href="/agent-manifest.json">agent-manifest.json</a>
            <a href="/badpeer_examiner.network.json">badpeer_examiner</a>
            <a href="/badpeer_guide.network.json">badpeer_guide</a>
            <a href="/links.json">links.json</a>
            <a href="/.well-known/nsdeploy.json">.well-known/nsdeploy.json</a>
          </div>
        </div>
      </footer>
    </>
  );
}
