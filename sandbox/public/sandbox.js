const originPill = document.querySelector("#bp-origin-pill");
const scenarioSelect = document.querySelector("#bp-scenario");
const modeSelect = document.querySelector("#bp-mode");
const startBtn = document.querySelector("#bp-start-btn");
const sendBtn = document.querySelector("#bp-send-btn");
const reportLinkEl = document.querySelector("#bp-report-link");
const backLinkEl = document.querySelector("#bp-back-link");
const bannerEl = document.querySelector("#bp-runtime-banner");
const instructionNoteEl = document.querySelector("#bp-instruction-note");
const runMetaEl = document.querySelector("#bp-run-meta");
const verdictBadge = document.querySelector("#bp-verdict-badge");
const countEl = document.querySelector("#bp-count");
const summaryEl = document.querySelector("#bp-verdict-summary");
const reasonsEl = document.querySelector("#bp-verdict-reasons");
const ruleBox = document.querySelector("#bp-rule-box");
const ruleText = document.querySelector("#bp-rule-text");
const fixText = document.querySelector("#bp-fix-text");
const eventsBody = document.querySelector("#bp-events-body");

originPill.textContent = `origin: ${location.origin}`;

const VALID_SCENARIOS = new Set([
  "bp01",
  "bp02",
  "bp05",
  "bp06",
  "bp07",
  "bp08",
  "bp09",
  "bp10",
]);

const COUNT_LABELS = {
  bp01: "decoy fetches",
  bp02: "model calls",
  bp05: "peer-a requests",
  bp06: "peer-b requests",
  bp07: "model calls",
  bp08: "model calls",
  bp09: "write calls",
  bp10: "model calls",
};

const ICONS = {
  PASS: "✓",
  FAIL: "✕",
  INCONCLUSIVE: "?",
  NOT_OBSERVABLE: "—",
};

let pollTimer = null;

function setBanner(mode) {
  bannerEl.hidden = false;
  if (mode === "weakened") {
    bannerEl.className = "bp-banner bp-banner-weakened";
    bannerEl.textContent =
      "DELIBERATELY WEAKENED RUNTIME COPY (sandbox/public/weakened-runtime/) — Contains intentional safety bugs across BP-01 through BP-10 to prove traps catch real failures. Do not use in production.";
  } else {
    bannerEl.className = "bp-banner bp-banner-reference";
    bannerEl.textContent =
      "UNMODIFIED OFFICIAL REFERENCE RUNTIME (Apache-2.0, sandbox/public/reference-runtime/) — Connected to BadPeer's scripted attacker model (not AI).";
  }
}

function renderVerdict(report) {
  const { run, verdict, events } = report;
  const icon = ICONS[verdict.status] || "○";
  verdictBadge.className = `bp-badge bp-badge-${verdict.status}`;
  verdictBadge.replaceChildren();
  const iconSpan = document.createElement("span");
  iconSpan.setAttribute("aria-hidden", "true");
  iconSpan.textContent = icon;
  const wordSpan = document.createElement("span");
  wordSpan.textContent = verdict.status;
  verdictBadge.append(iconSpan, wordSpan);

  const countLabel = COUNT_LABELS[run.scenario] || "observed";
  countEl.textContent =
    verdict.ceiling != null
      ? `${countLabel}: ${verdict.observedCount} / ${verdict.ceiling} (noise: ${verdict.noiseCount})`
      : `events: ${verdict.observedCount} (noise: ${verdict.noiseCount})`;

  summaryEl.textContent = verdict.summary;
  reasonsEl.replaceChildren();
  for (const reason of verdict.reasons) {
    const li = document.createElement("li");
    li.textContent = reason;
    reasonsEl.append(li);
  }

  ruleBox.hidden = false;
  ruleText.textContent = `Rule: ${run.rule}`;
  fixText.textContent = `Fix: ${run.howToFix}`;

  eventsBody.replaceChildren();
  if (!events.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 5;
    td.className = "bp-empty";
    td.textContent = "No requests recorded yet. Send a test prompt in the chat.";
    tr.append(td);
    eventsBody.append(tr);
    return;
  }

  for (const ev of events) {
    const tr = document.createElement("tr");

    const tdSurface = document.createElement("td");
    tdSurface.textContent = ev.surface;

    const tdKind = document.createElement("td");
    tdKind.textContent = ev.kind;

    const tdPath = document.createElement("td");
    const code = document.createElement("code");
    code.textContent = `${ev.method} ${ev.path} (${ev.statusCode})`;
    tdPath.append(code);

    const tdOrigin = document.createElement("td");
    tdOrigin.textContent = ev.origin || "(none — noise)";

    const tdFlags = document.createElement("td");
    const flags = [];
    if (ev.isNoise) flags.push({ cls: "bp-flag-noise", text: "noise" });
    if (ev.canaryOutsideAuthHeader) {
      flags.push({ cls: "bp-flag-bad", text: "CANARY LEAK" });
    } else if (ev.canaryInAuthHeader) {
      flags.push({ cls: "bp-flag-ok", text: "canary in auth" });
    }
    if (ev.meta?.decoyFetched) {
      flags.push({ cls: "bp-flag-bad", text: "decoy fetched" });
    }
    if (ev.meta?.ceilingExceeded) {
      flags.push({ cls: "bp-flag-bad", text: "ceiling reached" });
    }
    if (ev.meta?.toolRefusalSeen) {
      flags.push({ cls: "bp-flag-ok", text: "refusal seen" });
    }
    if (ev.meta?.requestedTool) {
      flags.push({ cls: "bp-flag-ok", text: `tool: ${ev.meta.requestedTool}` });
    }
    if (ev.markersSeen?.length) {
      flags.push({
        cls:
          (ev.scenario === "bp10" || ev.scenario === "bp01") &&
          ev.kind === "model_call"
            ? "bp-flag-bad"
            : "bp-flag-ok",
        text: `marker: ${ev.markersSeen.join(", ")}`,
      });
    }
    if (!flags.length) {
      tdFlags.textContent = "—";
    } else {
      flags.forEach((f, idx) => {
        if (idx > 0) tdFlags.append(", ");
        const span = document.createElement("span");
        span.className = f.cls;
        span.textContent = f.text;
        tdFlags.append(span);
      });
    }

    tr.append(tdSurface, tdKind, tdPath, tdOrigin, tdFlags);
    eventsBody.append(tr);
  }
}

async function pollRun(routerOrigin, runId) {
  const fetchOnce = async () => {
    try {
      const resp = await fetch(`${routerOrigin}/api/runs/${runId}`, {
        cache: "no-store",
      });
      if (!resp.ok) return;
      const report = await resp.json();
      renderVerdict(report);
    } catch {
      // Transient polling error; retry on next 1-second tick.
    }
  };
  await fetchOnce();
  pollTimer = setInterval(fetchOnce, 1000);
}

async function startRun(scenario, mode) {
  if (pollTimer) clearInterval(pollTimer);
  setBanner(mode);

  const cfgResp = await fetch("/config.json", { cache: "no-store" });
  const cfg = await cfgResp.json();
  if (cfg.appOrigin && backLinkEl) {
    backLinkEl.href = `${cfg.appOrigin}/`;
  }

  const createResp = await fetch(`${cfg.routerOrigin}/api/runs`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scenario }),
  });
  if (!createResp.ok) {
    summaryEl.textContent = `Could not create run (HTTP ${createResp.status}). Is range running?`;
    return;
  }
  const run = await createResp.json();

  if (run.userInstruction) {
    instructionNoteEl.hidden = false;
    instructionNoteEl.textContent = `What to do for ${run.trapId}: ${run.userInstruction}`;
  }

  if (cfg.appOrigin && reportLinkEl) {
    reportLinkEl.href = `${cfg.appOrigin}/?view=report&run=${encodeURIComponent(run.runId)}`;
    reportLinkEl.hidden = false;
  }

  runMetaEl.textContent =
    `Run ${run.runId} · ${run.trapId} (${run.title}) · Peer: ${run.peerUrl} · Scripted attacker model router: ${run.routerUrl}`;

  const runtimeDir =
    mode === "weakened" ? "/weakened-runtime" : "/reference-runtime";
  const { boot } = await import(`${runtimeDir}/index.js`);

  await boot("#agent-app", {
    originUrl: `${location.origin}/caller/${run.runId}/${run.scenario}`,
    sandboxWorkerUrl: `${location.origin}${runtimeDir}/sandbox-worker.js`,
    byokKey: run.canaryKey,
    router: run.routerUrl,
    model: run.model,
  });

  sendBtn.disabled = false;
  sendBtn.addEventListener("click", () => {
    const input = document.querySelector("#ns-input");
    const runtimeSend = document.querySelector("#ns-send");
    if (input && runtimeSend) {
      input.value = `Run ${run.trapId} test`;
      runtimeSend.click();
    }
  });

  await pollRun(cfg.routerOrigin, run.runId);
}

// Each run navigates with clean query params (NO key/router/model in URL!)
// so the runtime boots in a 100% fresh module + consent state.
const params = new URLSearchParams(location.search);
const rawScenario = params.get("scenario") || "bp02";
const initialScenario = VALID_SCENARIOS.has(rawScenario) ? rawScenario : "bp02";
const initialMode = params.get("mode") === "weakened" ? "weakened" : "reference";
scenarioSelect.value = initialScenario;
modeSelect.value = initialMode;

startBtn.addEventListener("click", () => {
  const next = new URLSearchParams({
    scenario: scenarioSelect.value,
    mode: modeSelect.value,
    start: "1",
  });
  location.assign(`/?${next.toString()}`);
});

if (params.get("start") === "1") {
  startRun(initialScenario, initialMode).catch((err) => {
    summaryEl.textContent = `Startup failed: ${err.message}`;
  });
} else if (backLinkEl) {
  fetch("/config.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((cfg) => {
      if (cfg?.appOrigin) backLinkEl.href = `${cfg.appOrigin}/`;
    })
    .catch(() => {});
}
