import { Children, cloneElement, isValidElement, type CSSProperties, type ReactElement, type ReactNode } from "react";
import { staggerDelay } from "../lib/motion";

type DataRowProps = {
  title: ReactNode;
  mono?: boolean;
  meta?: ReactNode;
  aside?: ReactNode;
  style?: CSSProperties;
};

export function DataList({ children }: { children: ReactNode }) {
  return (
    <ul className="data-list">
      {Children.map(children, (child, index) =>
        isValidElement(child)
          ? cloneElement(child as ReactElement<DataRowProps>, { style: staggerDelay(index) })
          : child,
      )}
    </ul>
  );
}

/** One row: primary label, optional wrapped meta lines, optional trailing slot (status, actions). */
export function DataRow({
  title,
  mono = false,
  meta,
  aside,
  style,
}: DataRowProps) {
  return (
    <li className="data-row" style={style}>
      <div className="data-row-main">
        {mono ? <code className="data-row-title mono">{title}</code> : <strong className="data-row-title">{title}</strong>}
        {meta != null && <p className="data-row-meta">{meta}</p>}
      </div>
      {aside != null && <div className="data-row-aside">{aside}</div>}
    </li>
  );
}
