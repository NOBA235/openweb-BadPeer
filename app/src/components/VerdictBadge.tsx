import type { VerdictStatus } from "../types";

export type BadgeStatus = VerdictStatus | "WAITING";

const BADGE_META: Record<BadgeStatus, { icon: string; label: string }> = {
  PASS: { icon: "✓", label: "PASS" },
  FAIL: { icon: "✕", label: "FAIL" },
  INCONCLUSIVE: { icon: "?", label: "INCONCLUSIVE" },
  NOT_OBSERVABLE: { icon: "—", label: "NOT OBSERVABLE" },
  WAITING: { icon: "○", label: "NOT RUN" },
};

export function VerdictBadge({
  status,
  compact = false,
}: {
  status: BadgeStatus;
  compact?: boolean;
}) {
  const meta = BADGE_META[status];
  return (
    <span
      className={`bp-badge bp-badge-${status}${compact ? " bp-badge-compact" : ""}`}
    >
      <span aria-hidden="true" className="bp-badge-icon">
        {meta.icon}
      </span>
      <span>{meta.label}</span>
    </span>
  );
}
