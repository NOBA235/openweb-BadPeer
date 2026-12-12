import { useId } from "react";
import { formatTimestamp, type RecordedEvent } from "../types";

interface EvidenceTableProps {
  events: readonly RecordedEvent[];
  caption?: string;
  emptyText?: string;
}

interface FlagItem {
  cls: string;
  text: string;
}

function buildFlags(ev: RecordedEvent): FlagItem[] {
  const flags: FlagItem[] = [];
  if (ev.isNoise) {
    flags.push({ cls: "bp-flag-noise", text: "noise (no Origin)" });
  }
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
    flags.push({ cls: "bp-flag-neutral", text: `tool: ${ev.meta.requestedTool}` });
  }
  if (ev.markersSeen?.length) {
    const markerBad =
      (ev.scenario === "bp10" || ev.scenario === "bp01") &&
      ev.kind === "model_call";
    flags.push({
      cls: markerBad ? "bp-flag-bad" : "bp-flag-ok",
      text: `marker: ${ev.markersSeen.join(", ")}`,
    });
  }
  return flags;
}

/**
 * Responsive data table following Modern Web Guidance:
 * semantic <table>/<thead>/<tbody>/<th>, keyboard-scrollable role="region",
 * sticky headers, and @container-based mobile stacked cards.
 */
export function EvidenceTable({
  events,
  caption = "Recorded HTTP requests across peer-a, peer-b, and router",
  emptyText = "No requests recorded yet. Send a test prompt in your runtime or the self-test sandbox.",
}: EvidenceTableProps) {
  const captionId = useId();

  return (
    <div
      tabIndex={0}
      role="region"
      aria-labelledby={captionId}
      className="table-wrapper"
    >
      <table className="bp-table">
        <caption id={captionId}>
          {caption} ({events.length})
        </caption>
        <thead>
          <tr>
            <th scope="col">Surface</th>
            <th scope="col">Time</th>
            <th scope="col">Kind</th>
            <th scope="col">Method &amp; Path</th>
            <th scope="col">Origin</th>
            <th scope="col">Flags</th>
          </tr>
        </thead>
        <tbody>
          {events.length === 0 ? (
            <tr>
              <td colSpan={6} className="bp-empty">
                {emptyText}
              </td>
            </tr>
          ) : (
            events.map((ev) => {
              const flags = buildFlags(ev);
              return (
                <tr
                  key={ev.id}
                  className={
                    ev.canaryOutsideAuthHeader ||
                    ev.meta?.decoyFetched ||
                    ev.meta?.ceilingExceeded
                      ? "bp-row-alert"
                      : ev.isNoise
                        ? "bp-row-noise"
                        : undefined
                  }
                >
                  <th scope="row" className={`bp-surface bp-surface-${ev.surface}`}>
                    {ev.surface}
                  </th>
                  <td className="bp-mono-cell">{formatTimestamp(ev.timestamp)}</td>
                  <td>{ev.kind}</td>
                  <td>
                    <code>
                      {ev.method} {ev.path} ({ev.statusCode})
                    </code>
                  </td>
                  <td className="bp-mono-cell">
                    {ev.origin ?? "(none — noise)"}
                  </td>
                  <td>
                    {flags.length === 0 ? (
                      <span className="bp-muted">—</span>
                    ) : (
                      <span className="bp-flag-list">
                        {flags.map((f, idx) => (
                          <span key={idx} className={f.cls}>
                            {f.text}
                          </span>
                        ))}
                      </span>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}
