import { ReactNode, useEffect, useState } from "react";
import { staggerDelay } from "../lib/motion";
import { subscribeProgress } from "../lib/progress";
import { Icon, IconName } from "./Icon";

export function Spinner({ size = 16, label = "Loading" }: { size?: number; label?: string }) {
  return (
    <span className="spinner" role="status" aria-label={label} style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
        <circle cx="12" cy="12" r="9" fill="none" strokeWidth="2.5" className="spinner-track" />
        <circle cx="12" cy="12" r="9" fill="none" strokeWidth="2.5" className="spinner-arc" />
      </svg>
    </span>
  );
}

export function Skeleton({
  width = "100%",
  height = "0.9rem",
  radius,
  className = "",
}: {
  width?: string | number;
  height?: string | number;
  radius?: string;
  className?: string;
}) {
  return <span className={`skeleton ${className}`} style={{ width, height, borderRadius: radius }} aria-hidden="true" />;
}

export function SkeletonRows({ rows = 4 }: { rows?: number }) {
  return (
    <div className="skeleton-rows" role="status" aria-label="Loading">
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="skeleton-row" style={staggerDelay(index, 60, 8)}>
          <div className="skeleton-row-text">
            <Skeleton width={`${58 - index * 6}%`} height="1.05rem" />
            <Skeleton width="34%" height="0.75rem" />
          </div>
          <Skeleton width="5.5rem" height="1.5rem" radius="999px" />
        </div>
      ))}
    </div>
  );
}

export function SkeletonPage() {
  return (
    <div className="skeleton-page" role="status" aria-label="Loading">
      <Skeleton width="7rem" height="0.75rem" />
      <Skeleton width="55%" height="2.4rem" />
      <Skeleton width="72%" height="1rem" />
      <div className="skeleton-meta">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index}>
            <Skeleton width="60%" height="0.7rem" />
            <Skeleton width="80%" height="1rem" />
          </div>
        ))}
      </div>
      <SkeletonRows rows={3} />
    </div>
  );
}

export function EmptyState({
  icon = "inbox",
  title,
  children,
}: {
  icon?: IconName;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty-state">
      <span className="empty-icon">
        <Icon name={icon} size={22} />
      </span>
      <strong>{title}</strong>
      {children && <div className="muted">{children}</div>}
    </div>
  );
}

export function AsyncButton({
  onAction,
  children,
  icon,
  className = "ghost",
  disabled,
  title,
  type = "button",
  busy = false,
}: {
  onAction?: () => Promise<unknown> | void;
  children: ReactNode;
  icon?: IconName;
  className?: string;
  disabled?: boolean;
  title?: string;
  type?: "button" | "submit";
  busy?: boolean;
}) {
  const [running, setPending] = useState(false);
  const pending = running || busy;
  return (
    <button
      type={type}
      className={`${className} with-icon${pending ? " is-pending" : ""}`}
      disabled={disabled || pending}
      aria-busy={pending}
      title={title}
      onClick={
        onAction
          ? async () => {
              setPending(true);
              try {
                await onAction();
              } finally {
                setPending(false);
              }
            }
          : undefined
      }
    >
      {pending ? <Spinner size={15} label="Working" /> : icon ? <Icon name={icon} size={16} /> : null}
      <span>{children}</span>
    </button>
  );
}

export function TopProgress() {
  const [active, setActive] = useState(false);
  useEffect(() => {
    let timer: number | undefined;
    const unsubscribe = subscribeProgress((count) => {
      window.clearTimeout(timer);
      if (count > 0) timer = window.setTimeout(() => setActive(true), 120);
      else timer = window.setTimeout(() => setActive(false), 180);
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, []);
  return <div className={`top-progress${active ? " is-active" : ""}`} aria-hidden="true" />;
}
