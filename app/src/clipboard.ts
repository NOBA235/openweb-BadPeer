// Shared copy-button handler using Modern Web Guidance Invoker Commands
// (`command="--copy"` + `commandfor="<id>"`) with a lightweight fallback
// for browsers without `CommandEvent`, Async Clipboard + safe last-resort fallback,
// and VoiceOver live-region deduplication.

const timers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();
let lastAnnouncement = "";
let initialized = false;

function reportOutcome(button: HTMLElement, ok: boolean): void {
  const tip = button.nextElementSibling;
  const prior = timers.get(button);
  if (prior) clearTimeout(prior);

  button.removeAttribute("data-copied");
  button.removeAttribute("data-failed");

  let message = ok ? "Copied" : "Copy failed";
  // VoiceOver skips identical consecutive announcements from the same live region.
  if (message === lastAnnouncement) {
    message += "\u00A0";
  }
  lastAnnouncement = message;

  if (tip) tip.textContent = "";
  void button.offsetWidth;
  button.setAttribute(ok ? "data-copied" : "data-failed", "");
  requestAnimationFrame(() => {
    if (tip) tip.textContent = message;
  });

  timers.set(
    button,
    setTimeout(() => {
      button.removeAttribute("data-copied");
      button.removeAttribute("data-failed");
      if (tip) tip.textContent = "";
    }, 2000),
  );
}

function legacyCopy(text: string): boolean {
  const previousFocus = document.activeElement as HTMLElement | null;
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.cssText = "position:fixed;inset-block-start:0;opacity:0";
  document.body.append(field);
  field.select();
  try {
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    field.remove();
    previousFocus?.focus?.({ preventScroll: true });
  }
}

async function copyTarget(
  button: HTMLElement,
  target: HTMLElement,
): Promise<void> {
  const text = target.matches("input, textarea")
    ? (target as HTMLInputElement | HTMLTextAreaElement).value
    : (target.innerText || target.textContent || "").trim();
  if (!text) return;

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else if (!legacyCopy(text)) {
      throw new Error("Copy failed");
    }
    reportOutcome(button, true);
  } catch {
    if (legacyCopy(text)) {
      reportOutcome(button, true);
    } else {
      reportOutcome(button, false);
    }
  }
}

export function initCopyCommands(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  if ("CommandEvent" in window) {
    // Native Invoker Commands (`command` events do not bubble — capture phase).
    document.addEventListener(
      "command",
      (rawEvent: Event) => {
        const event = rawEvent as Event & {
          command?: string;
          source?: HTMLElement | null;
          target?: EventTarget | null;
        };
        if (
          event.command === "--copy" &&
          event.source instanceof HTMLElement &&
          event.target instanceof HTMLElement
        ) {
          void copyTarget(event.source, event.target);
        }
      },
      true,
    );
  } else {
    // Progressive fallback for browsers lacking Invoker Commands.
    document.addEventListener("click", (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      const el = event.target as HTMLElement | null;
      const button = el?.closest<HTMLButtonElement>('button[command="--copy"]');
      if (!button) return;
      const targetId = button.getAttribute("commandfor");
      if (!targetId) return;
      const target = document.getElementById(targetId);
      if (target) {
        void copyTarget(button, target);
      }
    });
  }
}
