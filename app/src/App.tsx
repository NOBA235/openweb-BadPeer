import { useCallback, useEffect, useRef, useState } from "react";
import { bootBadPeerAssistant } from "./assistant";
import { initCopyCommands } from "./clipboard";
import { HomeView } from "./components/HomeView";
import { ReportView } from "./components/ReportView";
import { RunView } from "./components/RunView";
import { TestRuntimeView } from "./components/TestRuntimeView";
import {
  DEFAULT_CONFIG,
  isActiveScenario,
  TRAP_DEFINITIONS,
  type ActiveScenario,
  type AppView,
  type BadPeerConfig,
  type CreatedRun,
  type RunReport,
  type ScenarioSlug,
} from "./types";

declare global {
  interface Window {
    __badpeerPage?: {
      startRun: (scenario: ActiveScenario) => Promise<Record<string, unknown>>;
      getReport: (runId?: string) => Promise<Record<string, unknown>>;
    };
  }
}

interface RouteState {
  view: AppView;
  runId: string;
  scenario: ScenarioSlug;
}

const VALID_VIEWS = new Set<AppView>(["home", "test", "run", "report"]);
const VALID_SCENARIOS = new Set<string>(
  TRAP_DEFINITIONS.map((t) => t.scenario),
);
const SESSION_IDS_KEY = "badpeer_session_run_ids_v1";

function readRouteFromUrl(): RouteState {
  if (typeof window === "undefined") {
    return { view: "home", runId: "", scenario: "bp02" };
  }
  const params = new URLSearchParams(window.location.search);
  const rawView = params.get("view") ?? "";
  const rawRun = (params.get("run") ?? params.get("report") ?? "").trim();
  const rawScenario = (params.get("scenario") ?? "").trim();

  const view: AppView = VALID_VIEWS.has(rawView as AppView)
    ? (rawView as AppView)
    : rawRun
      ? "report"
      : "home";
  const scenario: ScenarioSlug = VALID_SCENARIOS.has(rawScenario)
    ? (rawScenario as ScenarioSlug)
    : "bp02";

  return { view, runId: rawRun, scenario };
}

function writeRouteToUrl(next: RouteState, replace = false): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams();
  if (next.view !== "home") params.set("view", next.view);
  if (next.runId) params.set("run", next.runId);
  if (next.view === "run" || next.view === "test") {
    params.set("scenario", next.scenario);
  }
  const qs = params.toString();
  const url = qs ? `/?${qs}` : "/";
  if (replace) {
    window.history.replaceState(null, "", url);
  } else {
    window.history.pushState(null, "", url);
  }
}

function loadSessionRunIds(): Partial<Record<ActiveScenario, string>> {
  try {
    const raw = sessionStorage.getItem(SESSION_IDS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Record<ActiveScenario, string>> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (isActiveScenario(k) && typeof v === "string" && v.length >= 16) {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveSessionRunId(scenario: ActiveScenario, runId: string): void {
  try {
    const current = loadSessionRunIds();
    current[scenario] = runId;
    // Stores ONLY public run IDs — NEVER canary keys.
    sessionStorage.setItem(SESSION_IDS_KEY, JSON.stringify(current));
  } catch {
    // Ignore storage quota / private mode restrictions.
  }
}

export function App() {
  const [config, setConfig] = useState<BadPeerConfig>(DEFAULT_CONFIG);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [route, setRoute] = useState<RouteState>(() => readRouteFromUrl());
  const [activeRun, setActiveRun] = useState<CreatedRun | null>(null);
  const [report, setReport] = useState<RunReport | null>(null);
  const [sessionReports, setSessionReports] = useState<
    Partial<Record<ActiveScenario, RunReport>>
  >({});
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState("");
  const [runError, setRunError] = useState("");
  const [busy, setBusy] = useState(false);
  const [assistantStatus, setAssistantStatus] = useState(
    "Loading browser runtime...",
  );

  const configRef = useRef<BadPeerConfig>(DEFAULT_CONFIG);
  const activeRunRef = useRef<CreatedRun | null>(null);
  const mountRef = useRef<HTMLDivElement | null>(null);
  const bootedRef = useRef(false);

  useEffect(() => {
    initCopyCommands();
  }, []);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    activeRunRef.current = activeRun;
  }, [activeRun]);

  // Sync browser Back/Forward navigation
  useEffect(() => {
    const onPop = () => setRoute(readRouteFromUrl());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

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
        // Keep local defaults
      })
      .finally(() => {
        setConfigLoaded(true);
      });
  }, []);

  const fetchReport = useCallback(
    async (runId: string): Promise<RunReport | null> => {
      const resp = await fetch(
        `${configRef.current.routerOrigin}/api/runs/${encodeURIComponent(runId)}`,
        { cache: "no-store" },
      );
      if (!resp.ok) return null;
      return (await resp.json()) as RunReport;
    },
    [],
  );

  const rememberReport = useCallback((fetched: RunReport) => {
    if (isActiveScenario(fetched.run.scenario)) {
      const slug = fetched.run.scenario;
      saveSessionRunId(slug, fetched.run.runId);
      setSessionReports((prev) => ({ ...prev, [slug]: fetched }));
    }
  }, []);

  // Restore any non-expired session run verdicts once config is ready
  useEffect(() => {
    if (!configLoaded) return;
    const saved = loadSessionRunIds();
    const entries = Object.values(saved).filter((id): id is string =>
      Boolean(id),
    );
    if (entries.length === 0) return;

    let cancelled = false;
    void Promise.all(entries.map((id) => fetchReport(id).catch(() => null))).then(
      (results) => {
        if (cancelled) return;
        const map: Partial<Record<ActiveScenario, RunReport>> = {};
        for (const r of results) {
          if (r && isActiveScenario(r.run.scenario)) {
            map[r.run.scenario] = r;
          }
        }
        if (Object.keys(map).length > 0) {
          setSessionReports((prev) => ({ ...map, ...prev }));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [configLoaded, fetchReport]);

  // Load report whenever URL specifies a runId (e.g., direct shareable report link)
  useEffect(() => {
    if (!configLoaded || !route.runId) {
      setReportError("");
      setReportLoading(false);
      return;
    }
    let cancelled = false;
    setReportLoading(true);
    setReportError("");
    void fetchReport(route.runId)
      .then((fetched) => {
        if (cancelled) return;
        if (!fetched) {
          setReport(null);
          setReportError(
            `Run "${route.runId}" was not found or expired (runs are deleted after 24 hours).`,
          );
          return;
        }
        setReport(fetched);
        rememberReport(fetched);
      })
      .catch((err) => {
        if (cancelled) return;
        setReportError(
          `Could not reach BadPeer range at ${configRef.current.routerOrigin}: ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        if (!cancelled) setReportLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [configLoaded, route.runId, fetchReport, rememberReport]);

  const navigate = useCallback(
    (
      view: AppView,
      opts?: { scenario?: ScenarioSlug; runId?: string },
    ) => {
      setRoute((prev) => {
        const nextScenario = opts?.scenario ?? prev.scenario;
        const nextRunId =
          opts?.runId !== undefined
            ? opts.runId
            : view === "report" || view === "run"
              ? prev.runId || activeRunRef.current?.runId || ""
              : prev.runId;
        const next: RouteState = {
          view,
          scenario: nextScenario,
          runId: nextRunId,
        };
        writeRouteToUrl(next);
        return next;
      });
    },
    [],
  );

  const startRunShared = useCallback(
    async (chosenScenario: ActiveScenario) => {
      if (!isActiveScenario(chosenScenario)) {
        return {
          ok: false,
          reason: `Unsupported scenario "${String(chosenScenario)}". Choose one of: bp01, bp02, bp05, bp06, bp07, bp08, bp09, bp10.`,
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
        saveSessionRunId(created.scenario, created.runId);

        const initialReport = await fetchReport(created.runId);
        if (initialReport) {
          setReport(initialReport);
          rememberReport(initialReport);
        }

        setRoute((prev) => {
          const next: RouteState = {
            ...prev,
            scenario: created.scenario,
            runId: created.runId,
          };
          writeRouteToUrl(next, true);
          return next;
        });

        // IMPORTANT: Never return the raw canaryKey into LLM chat tool results.
        // The visitor reads it directly from the Test my runtime panel or launches the sandbox.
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
          reportUrl: `${window.location.origin}/?view=report&run=${created.runId}`,
          note: "Run created on the page. Read the canary test key directly from the Test my runtime panel (never paste a real API key) or open the isolated sandbox.",
        };
      } catch (err) {
        const reason = `Could not reach BadPeer range at ${configRef.current.routerOrigin}: ${err instanceof Error ? err.message : String(err)}`;
        setRunError(reason);
        return { ok: false, reason };
      } finally {
        setBusy(false);
      }
    },
    [fetchReport, rememberReport],
  );

  const getReportShared = useCallback(
    async (requestedRunId?: string) => {
      const targetId = (
        requestedRunId ??
        activeRunRef.current?.runId ??
        route.runId ??
        ""
      ).trim();
      if (!targetId) {
        return {
          ok: false,
          reason:
            "No active run on this page yet. Start a run first or provide a runId.",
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
        rememberReport(fetched);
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
    [fetchReport, rememberReport, route.runId],
  );

  // Expose shared page controller for ./site-actions.js
  useEffect(() => {
    window.__badpeerPage = {
      startRun: startRunShared,
      getReport: getReportShared,
    };
  }, [startRunShared, getReportShared]);

  // Boot unmodified official browser runtime once into #agent-app
  useEffect(() => {
    if (bootedRef.current || !mountRef.current) return;
    bootedRef.current = true;
    void bootBadPeerAssistant(mountRef.current).then((res) => {
      setAssistantStatus(res.statusText);
    });
  }, []);

  // Poll the active or inspected run every 1 second (no realtime in v1).
  const polledRunId =
    route.view === "report"
      ? route.runId
      : route.view === "run"
        ? (report?.run.scenario === route.scenario
            ? report.run.runId
            : isActiveScenario(route.scenario)
              ? sessionReports[route.scenario]?.run.runId
              : "") || ""
        : activeRun?.runId || "";

  useEffect(() => {
    if (!configLoaded || !polledRunId) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void fetchReport(polledRunId)
        .then((next) => {
          if (!cancelled && next) {
            setReport(next);
            rememberReport(next);
          }
        })
        .catch(() => {
          // Transient polling failure; retry on next 1-second tick.
        });
    }, 1000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [configLoaded, polledRunId, fetchReport, rememberReport]);

  const activeScenarioForControls: ActiveScenario = isActiveScenario(
    route.scenario,
  )
    ? route.scenario
    : "bp02";

  const sandboxSelfTestUrl = `${config.sandboxOrigin}/?scenario=${activeScenarioForControls}&mode=reference&start=1`;

  return (
    <>
      <a href="#main-content" className="bp-skip">
        Skip to main content
      </a>

      <header className="bp-topbar bp-no-print">
        <div className="bp-topbar-inner">
          <a
            href="/"
            className="bp-wordmark"
            onClick={(e) => {
              e.preventDefault();
              navigate("home");
            }}
          >
            <span>BadPeer</span>
            <span className="bp-tag">Open Agentic Web</span>
          </a>

          <nav className="bp-nav" aria-label="Primary">
            {(
              [
                ["home", "Home"],
                ["test", "Test my runtime"],
                ["run", "Run"],
                ["report", "Report"],
              ] as const
            ).map(([viewKey, label]) => (
              <a
                key={viewKey}
                href={viewKey === "home" ? "/" : `/?view=${viewKey}`}
                className="bp-nav-link"
                aria-current={route.view === viewKey ? "page" : undefined}
                onClick={(e) => {
                  e.preventDefault();
                  navigate(viewKey);
                }}
              >
                {label}
              </a>
            ))}
          </nav>
        </div>
      </header>

      <main id="main-content" className="bp-main">
        {route.view === "home" ? (
          <HomeView
            sandboxSelfTestUrl={sandboxSelfTestUrl}
            sessionReports={sessionReports}
            onNavigate={navigate}
          />
        ) : null}

        {route.view === "test" ? (
          <TestRuntimeView
            config={config}
            selectedScenario={activeScenarioForControls}
            activeRun={activeRun}
            report={
              report && activeRun && report.run.runId === activeRun.runId
                ? report
                : null
            }
            busy={busy}
            runError={runError}
            onSelectScenario={(s) =>
              setRoute((prev) => {
                const next = { ...prev, scenario: s };
                writeRouteToUrl(next, true);
                return next;
              })
            }
            onCreateRun={startRunShared}
            onNavigate={navigate}
          />
        ) : null}

        {route.view === "run" ? (
          <RunView
            config={config}
            selectedScenario={route.scenario}
            activeRun={activeRun}
            report={report}
            sessionReports={sessionReports}
            busy={busy}
            runError={runError}
            onSelectTrap={(s) => {
              const knownRunId = isActiveScenario(s)
                ? (sessionReports[s]?.run.runId ?? "")
                : "";
              navigate("run", { scenario: s, runId: knownRunId });
            }}
            onCreateRun={startRunShared}
            onNavigate={navigate}
          />
        ) : null}

        {route.view === "report" ? (
          <ReportView
            report={report}
            reportRunId={route.runId}
            loading={reportLoading}
            error={reportError}
            sessionReports={sessionReports}
            onLoadRunId={(id) => navigate("report", { runId: id })}
            onNavigate={navigate}
          />
        ) : null}

        {/* Keep the conforming Open Agentic Website runtime mounted at all times so
            window.__badpeerPage and chat history never reset across views; visible on Home. */}
        <section
          id="assistant-section"
          className="bp-section bp-no-print"
          aria-labelledby="assistant-heading"
          hidden={route.view !== "home"}
        >
          <div className="bp-section-head">
            <h2 id="assistant-heading">BadPeer Examiner (Open Agentic Site)</h2>
            <p id="assistant-status" className="bp-muted">
              {assistantStatus}
            </p>
          </div>
          <p className="bp-muted" style={{ marginBottom: 12 }}>
            Runs the unmodified official browser runtime with two local agents (
            <code>examiner</code> &amp; <code>explainer</code>) and registered
            site actions (<code>start_run</code> requires browser confirmation;{" "}
            <code>get_report</code> reads live verdicts). Chat messages and
            report summaries go to your chosen model or BadPeer&apos;s
            rate-limited free Gemini proxy.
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

      <footer className="bp-footer bp-no-print">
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
