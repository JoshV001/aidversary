import { flushSync } from "react-dom";

/** Shared console motion helpers. Timing and easing live in CSS tokens. */

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Cap stagger so long lists finish with the same cadence as mission and finding rows. */
export function staggerDelay(index: number, stepMs = 30, cap = 8): { animationDelay: string } {
  return { animationDelay: `${Math.min(index, cap) * stepMs}ms` };
}

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => unknown;
};

/** View Transitions when available and motion is allowed; otherwise apply the update immediately. */
export function runViewTransition(update: () => void): void {
  if (prefersReducedMotion()) {
    update();
    return;
  }
  const doc = document as ViewTransitionDocument;
  if (typeof doc.startViewTransition === "function") {
    doc.startViewTransition(() => {
      flushSync(update);
    });
    return;
  }
  update();
}
