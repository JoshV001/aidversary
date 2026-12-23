import { Icon } from "./Icon";

export function StubNotice({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="stub" role="note">
      <Icon name="info" size={18} />
      <div>
        <strong>{title}</strong>
        <p>{detail}</p>
      </div>
    </div>
  );
}
