const STATUS_CLASS: Record<string, string> = {
  draft: "status draft",
  authorized: "status authorized",
  running: "status running",
  paused: "status paused",
  kill_requested: "status kill pending",
  killed: "status kill",
  completed: "status done",
  failed: "status fail",
  candidate: "status draft",
  validated: "status authorized",
  rejected: "status fail",
  remediating: "status paused",
  retesting: "status running",
  closed: "status done",
  regressed: "status fail",
  failing: "status fail",
  passing: "status done",
  untested: "status draft",
  compensating: "status paused",
};

export function StatusMark({ value }: { value: string }) {
  const label = value.replaceAll("_", " ");
  return (
    <span className={STATUS_CLASS[value] ?? "status"}>
      <span className="status-dot" aria-hidden="true" />
      <span className="status-label">{label}</span>
    </span>
  );
}
