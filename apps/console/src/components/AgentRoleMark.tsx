import { Icon, type IconName } from "./Icon";
import { AGENT_ROLE_LABEL, type AgentRoleSlot } from "../lib/findingAgents";

const ROLE_ICON: Record<AgentRoleSlot, IconName> = {
  red: "target",
  blue: "bot",
  validator: "shield",
  fix_eval: "wrench",
};

/** Branded agent lane mark for findings / roster surfaces. */
export function AgentRoleMark({
  role,
  size = 18,
  showLabel = false,
}: {
  role: AgentRoleSlot;
  size?: number;
  showLabel?: boolean;
}) {
  const label = AGENT_ROLE_LABEL[role];
  return (
    <span className={`agent-role-mark role-${role}`} title={label}>
      <span className="agent-role-glyph" aria-hidden="true">
        <Icon name={ROLE_ICON[role]} size={size} />
      </span>
      {showLabel ? <span className="agent-role-label">{label}</span> : <span className="sr-only">{label}</span>}
    </span>
  );
}
