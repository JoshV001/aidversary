import { useEffect, useState } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { isNavActive } from "../lib/navActive";
import { NAV_SECTIONS } from "../nav";
import { BrandMark } from "./BrandMark";
import { Icon } from "./Icon";

const STORAGE_KEY = "aidversary.sidebar.collapsed";
const MOBILE_QUERY = "(max-width: 820px)";

export function useSidebarCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    if (window.matchMedia(MOBILE_QUERY).matches) return true;
    try {
      return localStorage.getItem(STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useEffect(() => {
    if (window.matchMedia(MOBILE_QUERY).matches) return;
    try {
      localStorage.setItem(STORAGE_KEY, collapsed ? "1" : "0");
    } catch {
      /* storage unavailable */
    }
  }, [collapsed]);

  return { collapsed, setCollapsed, toggle: () => setCollapsed((value) => !value) };
}

export function isMobileViewport() {
  return window.matchMedia(MOBILE_QUERY).matches;
}

export function Sidebar({
  collapsed,
  onToggle,
  onNavigate,
}: {
  collapsed: boolean;
  onToggle: () => void;
  onNavigate: () => void;
}) {
  const { pathname } = useLocation();
  return (
    <aside id="platform-sidebar" className={`sidebar${collapsed ? " is-collapsed" : ""}`} aria-label="Platform features">
      <div className="sidebar-head">
        <span className="sidebar-logo" aria-hidden="true">
          <BrandMark size={34} />
        </span>
        <span className="sidebar-wordmark">AIdversary</span>
        <button
          type="button"
          className="icon-button sidebar-toggle"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls="platform-sidebar"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          <Icon name="chevronLeft" className="sidebar-chevron" />
        </button>
      </div>
      <nav className="sidebar-nav">
        {NAV_SECTIONS.map((section) => (
          <div key={section.id} className="sidebar-section">
            <p className="sidebar-section-label">{section.label}</p>
            <ul>
              {section.items.map((item) => (
                <li key={item.id}>
                  <NavLink
                    to={item.to}
                    end={item.to === "/missions" || item.to === "/org"}
                    data-label={item.label}
                    title={collapsed ? item.label : undefined}
                    aria-label={collapsed ? item.label : undefined}
                    onClick={onNavigate}
                    className={() =>
                      `sidebar-link${isNavActive(item.to, pathname) ? " active" : ""}${item.live ? "" : " planned"}`
                    }
                    aria-current={isNavActive(item.to, pathname) ? "page" : undefined}
                  >
                    <span className="sidebar-icon">
                      <Icon name={item.icon} />
                    </span>
                    <span className="sidebar-text">
                      <span className="sidebar-label">{item.label}</span>
                      {!item.live && <span className="sidebar-badge">{item.phase ?? "soon"}</span>}
                    </span>
                  </NavLink>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
    </aside>
  );
}
