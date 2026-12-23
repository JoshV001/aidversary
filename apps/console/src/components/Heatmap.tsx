import { staggerDelay } from "../lib/motion";
import type { ControlRecord } from "../types";

const ORDER = ["failing", "compensating", "passing", "untested"] as const;

function tone(status: string): string {
  if (status === "failing") return "heat fail";
  if (status === "passing") return "heat pass";
  if (status === "compensating") return "heat compensate";
  return "heat untested";
}

export function Heatmap({ controls }: { controls: ControlRecord[] }) {
  const counts = { failing: 0, passing: 0, untested: 0, compensating: 0 };
  for (const row of controls) {
    if (row.status in counts) counts[row.status as keyof typeof counts] += 1;
  }

  const cells = [...controls].sort((a, b) => {
    const ai = ORDER.indexOf(a.status as (typeof ORDER)[number]);
    const bi = ORDER.indexOf(b.status as (typeof ORDER)[number]);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });

  return (
    <div className="heatmap">
      <div className="heat-legend">
        {ORDER.map((key) => (
          <span key={key} className={tone(key)}>
            {key} {counts[key]}
          </span>
        ))}
      </div>
      <div className="heat-grid" aria-label="Control impact heatmap">
        {cells.map((row, index) => {
          const id = row.controlIds.join(",") || `row-${index}`;
          return (
            <div
              key={`${id}-${index}`}
              className={tone(row.status)}
              title={`${id} · ${row.status}${row.findingId ? ` · finding ${row.findingId}` : ""}`}
              style={staggerDelay(index, 18, 16)}
            >
              <span>{row.controlIds[0] ?? "?"}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}
