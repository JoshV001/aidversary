import { Link } from "react-router-dom";
import { staggerDelay } from "../lib/motion";
import type { CoverageControl, CoverageStatus } from "../types";

const ORDER: CoverageStatus[] = ["failing", "candidate", "passing", "untested"];

function tone(status: CoverageStatus | string): string {
  if (status === "failing") return "heat fail";
  if (status === "passing") return "heat pass";
  if (status === "candidate") return "heat compensate";
  return "heat untested";
}

export function CoverageGrid({ controls, frameworkId }: { controls: CoverageControl[]; frameworkId: string }) {
  const counts = { failing: 0, candidate: 0, passing: 0, untested: 0 };
  for (const row of controls) {
    if (row.status in counts) counts[row.status as keyof typeof counts] += 1;
  }
  const cells = [...controls].sort((a, b) => {
    const ai = ORDER.indexOf(a.status as CoverageStatus);
    const bi = ORDER.indexOf(b.status as CoverageStatus);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi) || a.id.localeCompare(b.id, undefined, { numeric: true });
  });

  return (
    <div className="heatmap grc-coverage-grid">
      <div className="heat-legend">
        {ORDER.map((key) => (
          <span key={key} className={tone(key)}>
            {key} {counts[key]}
          </span>
        ))}
      </div>
      <div className="heat-grid" aria-label="Framework control coverage">
        {cells.map((row, index) => (
          <Link
            key={row.id}
            className={tone(row.status)}
            title={`${row.id} · ${row.title} · ${row.status} · ${row.findingCount} finding(s)`}
            to={`/findings?framework=${encodeURIComponent(frameworkId)}&control=${encodeURIComponent(row.id)}`}
            style={staggerDelay(index, 18, 16)}
          >
            <span>{row.id}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}