type Series = {
  id: string;
  label: string;
  values: Array<{ id: string; label: string; score: number }>;
};

const COLORS = ["var(--signal)", "#7aa2ff", "#f0b429", "#e07a7a", "#b48cff", "#6ad0c8"];

export function ScoreChart({ series, scale = 100 }: { series: Series[]; scale?: number }) {
  const categories = series[0]?.values ?? [];
  const width = 640;
  const height = 260;
  const pad = { top: 16, right: 16, bottom: 52, left: 36 };
  const innerW = width - pad.left - pad.right;
  const innerH = height - pad.top - pad.bottom;
  const groupW = categories.length ? innerW / categories.length : innerW;
  const barW = Math.max(8, (groupW - 16) / Math.max(series.length, 1) - 4);

  return (
    <div className="score-chart">
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label="Benchmark scores by contestant and category">
        {[0, 0.25, 0.5, 0.75, 1].map((tick) => {
          const y = pad.top + innerH - tick * innerH;
          return (
            <g key={tick}>
              <line x1={pad.left} x2={width - pad.right} y1={y} y2={y} className="score-chart-grid" />
              <text x={pad.left - 8} y={y + 4} textAnchor="end" className="score-chart-axis">
                {Math.round(tick * scale)}
              </text>
            </g>
          );
        })}
        {categories.map((category, categoryIndex) => {
          const x0 = pad.left + categoryIndex * groupW + 8;
          return (
            <g key={category.id}>
              {series.map((entry, seriesIndex) => {
                const value = entry.values.find((row) => row.id === category.id)?.score ?? 0;
                const h = (Math.max(0, Math.min(scale, value)) / scale) * innerH;
                const x = x0 + seriesIndex * (barW + 4);
                const y = pad.top + innerH - h;
                return (
                  <rect
                    key={entry.id}
                    x={x}
                    y={y}
                    width={barW}
                    height={h}
                    rx={3}
                    fill={COLORS[seriesIndex % COLORS.length]}
                  >
                    <title>{`${entry.label} · ${category.label}: ${value}`}</title>
                  </rect>
                );
              })}
              <text
                x={pad.left + categoryIndex * groupW + groupW / 2}
                y={height - 18}
                textAnchor="middle"
                className="score-chart-axis"
              >
                {category.label}
              </text>
            </g>
          );
        })}
      </svg>
      <ul className="score-chart-legend">
        {series.map((entry, index) => (
          <li key={entry.id}>
            <span className="score-chart-swatch" style={{ background: COLORS[index % COLORS.length] }} />
            {entry.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
