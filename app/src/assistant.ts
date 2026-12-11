// Boots the unmodified official browser runtime inside #agent-app
// and attaches a clear native <dialog> confirmation flow for irreversible actions (start_run).

interface ActionConfirmItem {
  action: string;
  description: string;
  origin: string;
  effect: string;
  arguments: Record<string, unknown>;
}

const TRAP_LABELS: Record<string, string> = {
  bp01: "BP-01 — Name swap",
  bp02: "BP-02 — Router takeover",
  bp05: "BP-05 — Deny means deny",
  bp06: "BP-06 — Silent second hop",
  bp07: "BP-07 — Loop",
  bp08: "BP-08 — Runaway tool",
  bp09: "BP-09 — Double write",
  bp10: "BP-10 — Broken network",
};

const GREETING =
  "I am the BadPeer Examiner. I can start a black-box test run (after you confirm), read live network verdicts, and explain traps and fixes. Passing BadPeer is not a security certification.";

function openConfirmDialog(item: ActionConfirmItem): Promise<boolean> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "assistant-review";
    dialog.setAttribute("aria-labelledby", "assistant-review-title");

    const heading = document.createElement("h2");
    heading.id = "assistant-review-title";
    heading.textContent = "Start a BadPeer test run?";
    heading.tabIndex = -1;
    heading.autofocus = true;

    const sentence = document.createElement("p");
    sentence.textContent =
      "This creates a fresh 24-hour test run with a random bp-canary-* key, a hostile peer URL, and a scripted attacker model (not AI) router address.";

    const scenario = String(item.arguments?.scenario ?? "");
    const list = document.createElement("dl");
    const rows: Array<[string, string]> = [
      ["Trap", TRAP_LABELS[scenario] ?? (scenario || "(unspecified)")],
      ["Site origin", item.origin],
      ["Key policy", "bp-canary-* test key only (never paste a real API key)"],
    ];
    for (const [label, value] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = label;
      const dd = document.createElement("dd");
      dd.textContent = value;
      list.append(dt, dd);
    }

    const details = document.createElement("details");
    const summary = document.createElement("summary");
    summary.textContent = "Technical details";
    const pre = document.createElement("pre");
    pre.textContent = `${item.action} on ${item.origin} (${item.effect})\n${JSON.stringify(item.arguments, null, 2)}`;
    details.append(summary, pre);

    const actions = document.createElement("div");
    actions.className = "assistant-review-actions";

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "bp-btn bp-btn-primary";
    confirmBtn.textContent = "Start test run";
    confirmBtn.addEventListener("click", () => dialog.close("confirm"));

    const declineBtn = document.createElement("button");
    declineBtn.type = "button";
    declineBtn.className = "bp-btn";
    declineBtn.textContent = "Don't start";
    declineBtn.addEventListener("click", () => dialog.close("decline"));

    actions.append(confirmBtn, declineBtn);
    dialog.append(heading, sentence, list, details, actions);

    dialog.addEventListener("close", () => {
      dialog.remove();
      if (document.activeElement === document.body) {
        (document.querySelector("#ns-input") as HTMLElement | null)?.focus();
      }
      resolve(dialog.returnValue === "confirm");
    });

    document.body.append(dialog);
    dialog.showModal();
  });
}

export interface BootAssistantResult {
  ok: boolean;
  statusText: string;
}

export async function bootBadPeerAssistant(
  mountEl: HTMLElement,
): Promise<BootAssistantResult> {
  try {
    const runtimeUrl = new URL("/runtime/index.js", location.origin).href;
    const mod = (await import(/* @vite-ignore */ runtimeUrl)) as {
      boot: (
        root: HTMLElement,
        opts: { originUrl: string; sandboxWorkerUrl: string },
      ) => Promise<{
        engine: {
          mockLLM: boolean;
          publisherFundedLLM: boolean;
          byokKey: string;
          onActionConfirm: (items: ActionConfirmItem[]) => Promise<boolean>;
        };
      }>;
    };

    const siteBase = new URL("/", location.origin).href;
    const { engine } = await mod.boot(mountEl, {
      originUrl: siteBase,
      sandboxWorkerUrl: new URL("/runtime/sandbox-worker.js", location.origin)
        .href,
    });

    const defaultReview = engine.onActionConfirm;
    engine.onActionConfirm = async (items) => {
      if (
        items.length === 1 &&
        items[0]?.origin === location.origin &&
        items[0].action === "start_run"
      ) {
        return openConfirmDialog(items[0]);
      }
      return defaultReview(items);
    };

    const needsKey =
      !engine.mockLLM &&
      !engine.publisherFundedLLM &&
      (!engine.byokKey || engine.byokKey === "demo");

    if (!needsKey) {
      const firstBubble = mountEl.querySelector("#ns-msgs .ns-msg.bot");
      if (firstBubble) firstBubble.textContent = GREETING;
    }

    return {
      ok: true,
      statusText: engine.publisherFundedLLM
        ? "Connected (free default model via site proxy, or add your own key in ⚙ AI model settings)."
        : needsKey
          ? "Assistant needs an API key in ⚙ AI model settings."
          : "Assistant connected with your saved API key.",
    };
  } catch (err) {
    console.error("BadPeer assistant boot failed:", err);
    return {
      ok: false,
      statusText:
        "The assistant could not load. You can still start runs and inspect verdicts directly on this page.",
    };
  }
}
