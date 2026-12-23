import type { CSSProperties } from "react";

const SEVERITY_META: Record<
  string,
  { label: string; level: number; blurb: string }
> = {
  critical: { label: "Critical", level: 5, blurb: "Immediate blast radius" },
  high: { label: "High", level: 4, blurb: "Urgent exposure" },
  medium: { label: "Medium", level: 3, blurb: "Material risk" },
  low: { label: "Low", level: 2, blurb: "Contained impact" },
  info: { label: "Info", level: 1, blurb: "Informational" },
};

/** On-brand severity: compact bars in tables; radar + copy in detail. */
export function SeverityMark({
  value,
  compact = false,
}: {
  value: string;
  compact?: boolean;
}) {
  const key = value.toLowerCase();
  const meta = SEVERITY_META[key] ?? {
    label: value.replaceAll("_", " "),
    level: 1,
    blurb: "Severity",
  };
  const style = { "--sev-level": String(meta.level) } as CSSProperties;

  return (
    <span
      className={`severity-mark sev-${key in SEVERITY_META ? key : "unknown"}${compact ? " is-compact" : ""}`}
      style={style}
      title={meta.blurb}
    >
      {compact ? (
        <span className="severity-bars only" aria-hidden="true">
          {[1, 2, 3, 4, 5].map((bar) => (
            <i key={bar} className={bar <= meta.level ? "is-lit" : undefined} />
          ))}
        </span>
      ) : (
        <span className="severity-radar" aria-hidden="true">
          <span className="severity-arc a1" />
          <span className="severity-arc a2" />
          <span className="severity-arc a3" />
          <span className="severity-core" />
          <span className="severity-bars">
            {[1, 2, 3, 4, 5].map((bar) => (
              <i key={bar} className={bar <= meta.level ? "is-lit" : undefined} />
            ))}
          </span>
        </span>
      )}
      <span className="severity-copy">
        <strong>{meta.label}</strong>
        {!compact && <span className="severity-blurb">{meta.blurb}</span>}
      </span>
    </span>
  );
}
