import {
  TRAP_DEFINITIONS,
  type ActiveScenario,
  type AppView,
  type RunReport,
  type ScenarioSlug,
} from "../types";
import { VerdictBadge, type BadgeStatus } from "./VerdictBadge";

interface HomeViewProps {
  sandboxSelfTestUrl: string;
  sessionReports: Partial<Record<ActiveScenario, RunReport>>;
  onNavigate: (view: AppView, opts?: { scenario?: ScenarioSlug; runId?: string }) => void;
}

export function HomeView({
  sandboxSelfTestUrl,
  sessionReports,
  onNavigate,
}: HomeViewProps) {
  return (
    <div className="bp-stack">
      <section className="bp-hero" aria-labelledby="hero-heading">
        <div className="bp-hero-copy">
          <h1 id="hero-heading">BadPeer</h1>
          <p className="bp-hero-lead">
            Hostile Open Agentic Websites that test whether a browser runtime
            keeps its safety promises by judging only live cross-origin HTTP
            traffic.
          </p>
        </div>
        <div className="bp-hero-actions">
          <a
            href={sandboxSelfTestUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="bp-btn bp-btn-primary bp-btn-lg"
          >
            Run self-test
          </a>
          <button
            type="button"
            className="bp-btn"
            onClick={() => onNavigate("test")}
          >
            Test my runtime
          </button>
        </div>
      </section>

      <section className="bp-section" aria-labelledby="witness-heading">
        <div className="bp-section-head">
          <h2 id="witness-heading">How black-box judging works</h2>
          <p className="bp-muted">
            Two independent witnesses · Never reads your runtime&apos;s source
            code
          </p>
        </div>
        <div className="bp-three-col">
          <div className="bp-mini-card">
            <h3>1. Hostile peer sites</h3>
            <p>
              Separate origins (<code>peer-a</code> and <code>peer-b</code>)
              serve trap manifests, invalid networks, multi-hop links, and a
              fake MCP server, recording every browser fetch with an{" "}
              <code>Origin</code> header.
            </p>
          </div>
          <div className="bp-mini-card">
            <h3>2. Scripted attacker model</h3>
            <p>
              A deterministic OpenAI-compatible <strong>test double</strong>{" "}
              (not AI) that reads only the request body, never echoes headers,
              and never retries failed tool calls.
            </p>
          </div>
          <div className="bp-mini-card">
            <h3>3. Canary-only keys</h3>
            <p>
              Every run mints a random <code>bp-canary-*</code> key. Any real
              key gets HTTP <code>401</code> and is never stored. Any canary
              leak outside our router&apos;s <code>Authorization</code> header
              fails the run immediately.
            </p>
          </div>
        </div>
      </section>

      <section className="bp-section" aria-labelledby="traps-overview-heading">
        <div className="bp-section-head">
          <h2 id="traps-overview-heading">Traps ({TRAP_DEFINITIONS.length})</h2>
          <button
            type="button"
            className="bp-link-btn"
            onClick={() => onNavigate("run")}
          >
            Open Run dashboard →
          </button>
        </div>
        <div className="bp-trap-grid">
          {TRAP_DEFINITIONS.map((trap) => {
            const rep = trap.active
              ? sessionReports[trap.scenario as ActiveScenario]
              : undefined;
            const status: BadgeStatus = !trap.active
              ? "NOT_OBSERVABLE"
              : (rep?.verdict.status ?? "WAITING");
            return (
              <button
                key={trap.scenario}
                type="button"
                className="bp-trap-tile"
                onClick={() =>
                  onNavigate("run", {
                    scenario: trap.scenario,
                    runId: rep?.run.runId,
                  })
                }
              >
                <div className="bp-trap-tile-top">
                  <span className="bp-trap-id">{trap.trapId}</span>
                  <VerdictBadge status={status} compact />
                </div>
                <strong className="bp-trap-title">{trap.title}</strong>
                <span className="bp-trap-desc">{trap.shortDesc}</span>
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}
