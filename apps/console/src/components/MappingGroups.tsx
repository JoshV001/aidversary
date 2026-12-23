import { Link } from "react-router-dom";
import { frameworkLabel, groupMappings } from "../lib/grc";
import type { FindingMapping, FrameworkSummary } from "../types";
import { AsyncButton } from "./Feedback";

export function MappingGroups({
  mappings,
  frameworks,
  linkFilter = true,
  onRemove,
}: {
  mappings: FindingMapping[] | undefined;
  frameworks?: FrameworkSummary[] | null;
  linkFilter?: boolean;
  onRemove?: (framework: string, controlId: string) => Promise<void>;
}) {
  const list = mappings ?? [];
  if (list.length === 0) return <span className="muted">No framework mappings</span>;

  const groups = groupMappings(list, frameworks);

  return (
    <div className="grc-mapping-groups" aria-label="Framework mappings by framework">
      {groups.map(({ framework, items }) => (
        <section key={framework} className="grc-mapping-group">
          <h3 className="grc-mapping-group-title">
            {frameworkLabel(frameworks, framework)}
            <span className="muted"> · {items.length} control{items.length === 1 ? "" : "s"}</span>
          </h3>
          <ul className="grc-mapping-group-list">
            {items.map((item) => {
              const filterTo = linkFilter
                ? `/findings?framework=${encodeURIComponent(item.framework)}&control=${encodeURIComponent(item.controlId)}`
                : undefined;
              const title = [item.source === "manual" ? "manual" : "auto", ...(item.basis ?? [])].filter(Boolean).join(" · ");
              return (
                <li key={`${item.framework}:${item.controlId}`} className={item.source === "manual" ? "is-manual" : undefined} title={title}>
                  {filterTo ? (
                    <Link className="grc-control-pill" to={filterTo}>
                      {item.controlId}
                    </Link>
                  ) : (
                    <span className="grc-control-pill">{item.controlId}</span>
                  )}
                  {onRemove ? (
                    <AsyncButton className="ghost grc-mapping-remove" icon="x" onAction={() => onRemove(item.framework, item.controlId)}>
                      Remove
                    </AsyncButton>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}