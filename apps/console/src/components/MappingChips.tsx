import { Link } from "react-router-dom";
import type { FindingMapping, FrameworkSummary } from "../types";
import { frameworkLabel, groupMappings } from "../lib/grc";

export function MappingChips({
  mappings,
  frameworks,
  compact = false,
  limit = compact ? 4 : 24,
  linkFilter = true,
}: {
  mappings: FindingMapping[] | undefined;
  frameworks?: FrameworkSummary[] | null;
  compact?: boolean;
  limit?: number;
  linkFilter?: boolean;
}) {
  const list = mappings ?? [];
  if (list.length === 0) {
    return compact ? null : <span className="muted">No framework mappings</span>;
  }
  const groups = groupMappings(list, frameworks);
  const flat = groups.flatMap((group) =>
    group.items.map((item) => ({ ...item, frameworkLabel: frameworkLabel(frameworks, group.framework) })),
  );
  const shown = flat.slice(0, limit);
  const rest = flat.length - shown.length;
  return (
    <ul className={`grc-chip-list${compact ? " is-compact" : ""}`} aria-label="Framework mappings">
      {shown.map((item) => {
        const text = `${item.frameworkLabel}:${item.controlId}`;
        const to = linkFilter ? `/findings?framework=${encodeURIComponent(item.framework)}&control=${encodeURIComponent(item.controlId)}` : undefined;
        const title = [item.source === "manual" ? "manual" : "auto", ...(item.basis ?? [])].filter(Boolean).join(" · ");
        return (
          <li key={`${item.framework}:${item.controlId}`} className={item.source === "manual" ? "is-manual" : undefined} title={title}>
            {to ? (
              <Link className="grc-chip" to={to}>
                {text}
              </Link>
            ) : (
              <span className="grc-chip">{text}</span>
            )}
          </li>
        );
      })}
      {rest > 0 ? <li className="grc-chip-more muted">+{rest}</li> : null}
    </ul>
  );
}