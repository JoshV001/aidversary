import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation } from "react-router-dom";
import { clearToken } from "../auth";
import { useTheme } from "../lib/theme";
import { BrandMark } from "./BrandMark";
import { TopProgress } from "./Feedback";
import { Icon } from "./Icon";
import { isMobileViewport, Sidebar, useSidebarCollapsed } from "./Sidebar";

const THEME_ICON = { system: "monitor", dark: "moon", light: "sun" } as const;

export function AppLayout() {
  const { collapsed, setCollapsed, toggle } = useSidebarCollapsed();
  const { preference, cycle } = useTheme();
  const location = useLocation();
  const mainRef = useRef<HTMLElement>(null);
  const [ready, setReady] = useState(false);
  const previousPath = useRef(location.pathname);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    if (isMobileViewport()) setCollapsed(true);
    window.scrollTo({ top: 0 });
    // Keep the skip link first in tab order on first paint, including Strict Mode remounts.
    // Later route changes move focus to the page heading.
    if (previousPath.current === location.pathname) return;
    previousPath.current = location.pathname;
    const heading = mainRef.current?.querySelector("h1");
    if (heading instanceof HTMLElement) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
  }, [location.pathname]);

  useEffect(() => {
    if (collapsed) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && isMobileViewport()) setCollapsed(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [collapsed, setCollapsed]);

  return (
    <div className={`app${collapsed ? " sidebar-collapsed" : " sidebar-open"}${ready ? " is-ready" : ""}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <TopProgress />
      <div className="atmosphere" aria-hidden="true" />
      <Sidebar
        collapsed={collapsed}
        onToggle={toggle}
        onNavigate={() => {
          if (isMobileViewport()) setCollapsed(true);
        }}
      />
      <button type="button" className="sidebar-scrim" aria-label="Close menu" tabIndex={-1} onClick={() => setCollapsed(true)} />
      <div className="app-main">
        <header className="top">
          <div className="top-brand">
            <button
              type="button"
              className="icon-button mobile-menu"
              onClick={toggle}
              aria-expanded={!collapsed}
              aria-controls="platform-sidebar"
              aria-label="Open menu"
            >
              <Icon name="menu" />
            </button>
            <Link to="/missions" className="brand-lockup">
              <BrandMark size={28} className="brand-lockup-mark" />
              <span className="brand-lockup-text">
                <span className="brand-mark">AIdversary</span>
                <span className="brand-sub">Purple AI</span>
              </span>
            </Link>
          </div>
          <div className="top-actions">
            <button
              type="button"
              className="icon-button theme-toggle"
              onClick={cycle}
              aria-label={`Theme: ${preference}. Switch theme`}
              title={`Theme: ${preference}`}
            >
              <Icon key={preference} name={THEME_ICON[preference]} className="theme-icon" />
            </button>
            <button type="button" className="ghost with-icon" onClick={() => clearToken()}>
              <Icon name="logout" size={16} />
              <span>Sign out</span>
            </button>
          </div>
        </header>
        <main id="main" ref={mainRef} className="stage" tabIndex={-1}>
          <div key={location.pathname} className="page-transition">
            <Outlet />
          </div>
        </main>
      </div>
    </div>
  );
}
