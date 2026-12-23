import { ReactNode } from "react";

/** Shared page chrome: eyebrow + title + lede (+ optional hint/actions). */
export function PageHead({
  eyebrow,
  title,
  lede,
  hint,
  className = "page-head",
  children,
}: {
  eyebrow?: ReactNode;
  title: ReactNode;
  lede?: ReactNode;
  hint?: ReactNode;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <section className={className}>
      {eyebrow != null && <p className="eyebrow">{eyebrow}</p>}
      {typeof title === "string" || typeof title === "number" ? <h1>{title}</h1> : title}
      {lede != null && <p className="lede">{lede}</p>}
      {hint != null && <p className="hint">{hint}</p>}
      {children}
    </section>
  );
}
