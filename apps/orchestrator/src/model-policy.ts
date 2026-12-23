import { loadLabTargets, type ObserveDestination } from "@aidversary/lab-catalog";
import { modelResolutionForTarget, type ModelResolutionMode } from "@aidversary/model-gateway";

const STANDARD_PORTS: Readonly<Record<string, number>> = { "http:": 80, "https:": 443, "ldap:": 389, "ldaps:": 636 };

function urlDestination(value: string) {
  try {
    const url = new URL(value);
    if (!Object.hasOwn(STANDARD_PORTS, url.protocol)) return undefined;
    return { host: url.hostname, port: url.port ? Number(url.port) : STANDARD_PORTS[url.protocol] };
  } catch {
    return undefined;
  }
}

/** Lab exemption is based on the operator's catalog, not on asset labels or org BYO overlays. */
export function observeModelResolution(
  destinations: readonly ObserveDestination[],
  observedUrl: string,
  override?: ModelResolutionMode,
  env: NodeJS.ProcessEnv = process.env,
): ModelResolutionMode {
  if (override) return override;
  const catalog = loadLabTargets({ env });
  const inCatalog = (entry?: { host: string; port?: number }) =>
    entry !== undefined && catalog.some((target) =>
      [target.id, target.host, ...target.aliases].some((host) => host.toLowerCase() === entry.host.trim().toLowerCase()) &&
      (entry.port === undefined || target.ports.includes(entry.port) || urlDestination(target.url ?? "")?.port === entry.port));
  const lab = destinations.length > 0 && inCatalog(urlDestination(observedUrl)) && destinations.every((destination) => {
    if (destination.kind === "url" || /^https?:\/\//i.test(destination.value)) return inCatalog(urlDestination(destination.value));
    if (destination.kind && destination.kind !== "host" && destination.kind !== "service") return false;
    return inCatalog({ host: destination.host ?? destination.value, port: destination.port ?? destination.observe?.port });
  });
  return modelResolutionForTarget(lab);
}
