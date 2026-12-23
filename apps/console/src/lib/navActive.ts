/** Sidebar highlight rules, including nested mission and org section routes. */
export function isNavActive(to: string, pathname: string): boolean {
  if (to === "/missions") {
    return pathname === "/" || pathname === "/missions" || pathname.startsWith("/missions/");
  }
  if (to === "/findings") {
    return pathname === "/findings" || pathname.includes("/findings/");
  }
  if (to === "/audit") {
    return pathname === "/audit" || /^\/missions\/[^/]+\/audit$/.test(pathname);
  }
  if (to === "/agent-map") {
    return pathname === "/agent-map" || /^\/missions\/[^/]+\/map$/.test(pathname);
  }
  if (to === "/org") return pathname === "/org";
  return pathname === to;
}

export function orgSectionFromPath(pathname: string, hash: string): string {
  const fromHash = hash.replace(/^#/, "");
  if (fromHash) return fromHash;
  if (pathname === "/org/members") return "members";
  if (pathname === "/org/profiles") return "profiles";
  if (pathname === "/org/keys") return "keys";
  return "";
}
