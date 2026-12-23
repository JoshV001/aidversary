import { ReactNode } from "react";

/** Page wrapper inside AppLayout; the persistent chrome lives in the layout route. */
export function Shell({ children, tone = "app" }: { children: ReactNode; tone?: "app" | "brand" }) {
  return <div className={`page page-${tone}`}>{children}</div>;
}
