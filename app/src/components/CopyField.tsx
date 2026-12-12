import { useId } from "react";

interface CopyButtonProps {
  targetId: string;
  label: string;
  ariaLabel?: string;
}

/**
 * Copy button using declarative Invoker Commands (`command="--copy"` + `commandfor`)
 * with an adjacent `role="status"` live region outside the button.
 */
export function CopyButton({ targetId, label, ariaLabel }: CopyButtonProps) {
  const cmdAttrs = {
    command: "--copy",
    commandfor: targetId,
  } as Record<string, string>;

  return (
    <span className="bp-copy-wrap">
      <button
        type="button"
        className="bp-btn bp-btn-sm bp-copy-btn"
        aria-label={ariaLabel}
        {...cmdAttrs}
      >
        <span className="bp-copy-label">{label}</span>
      </button>
      <span className="bp-copy-tip" role="status" />
    </span>
  );
}

interface CopyableRowProps {
  label: string;
  value: string;
  hint?: string;
  emphasize?: boolean;
}

export function CopyableRow({
  label,
  value,
  hint,
  emphasize = false,
}: CopyableRowProps) {
  const valueId = useId();
  return (
    <div className={`bp-copy-row${emphasize ? " bp-copy-row-emphasis" : ""}`}>
      <div className="bp-copy-row-meta">
        <span className="bp-copy-row-label">{label}</span>
        {hint ? <span className="bp-copy-row-hint">{hint}</span> : null}
      </div>
      <div className="bp-copy-row-value">
        <code id={valueId} className="bp-mono-value">
          {value}
        </code>
        <CopyButton
          targetId={valueId}
          label="Copy"
          ariaLabel={`Copy ${label}`}
        />
      </div>
    </div>
  );
}
