import { useEffect, useRef, useState } from "react";
import { prefersReducedMotion, runViewTransition } from "./motion";

export type ThemePreference = "system" | "dark" | "light";

const KEY = "aidversary.theme";
const FALLBACK_MS = 480;

let fallbackTimer: number | undefined;

function systemTheme(): "dark" | "light" {
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

function setAttributes(resolved: "dark" | "light") {
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.colorScheme = resolved;
}

function apply(preference: ThemePreference, animate: boolean) {
  const resolved = preference === "system" ? systemTheme() : preference;
  const root = document.documentElement;
  if (root.dataset.theme === resolved) return;

  if (!animate || prefersReducedMotion()) {
    setAttributes(resolved);
    return;
  }

  const doc = document as Document & { startViewTransition?: (update: () => void) => unknown };
  if (typeof doc.startViewTransition === "function") {
    runViewTransition(() => setAttributes(resolved));
    return;
  }

  // Gradients can't interpolate, so browsers without view transitions get a color tween plus an atmosphere fade.
  root.classList.add("theme-switching");
  setAttributes(resolved);
  window.clearTimeout(fallbackTimer);
  fallbackTimer = window.setTimeout(() => root.classList.remove("theme-switching"), FALLBACK_MS);
}

export function useTheme() {
  const [preference, setPreference] = useState<ThemePreference>(() => {
    const stored = localStorage.getItem(KEY);
    return stored === "dark" || stored === "light" || stored === "system" ? stored : "system";
  });
  const mounted = useRef(false);

  useEffect(() => {
    localStorage.setItem(KEY, preference);
    apply(preference, mounted.current);
    mounted.current = true;
    if (preference !== "system") return;
    const media = window.matchMedia("(prefers-color-scheme: light)");
    const onChange = () => apply("system", true);
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [preference]);

  function cycle() {
    setPreference((current) => (current === "system" ? "dark" : current === "dark" ? "light" : "system"));
  }

  return { preference, setPreference, cycle };
}
