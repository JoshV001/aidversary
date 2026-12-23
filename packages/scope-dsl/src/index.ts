import {
  canonicalHost,
  distinctTargets,
  loadGuardrailConfig,
  platformCidrDenyReason,
  platformDenyReason,
  type GuardrailConfig,
} from "@aidversary/guardrails";
import { loadLabTargets, loadProviderRoutes, observeHintsFromLabels, type LabTarget, type ObserveHints } from "@aidversary/lab-catalog";
import {
  SCHEMA_VERSION,
  missionBudgetsSchema,
  profilesCollide,
  scopeDocumentSchema,
  type MissionBudgets,
  type ModelProfiles,
  type ScopeDocument,
} from "@aidversary/schema";

const TIERS = ["observe", "prove", "remediate"] as const;
type Tier = (typeof TIERS)[number];

const TOOLS: Record<Tier, string[]> = {
  observe: ["dns.resolve", "http.get"],
  prove: ["dns.resolve", "http.get", "http.request"],
  remediate: ["dns.resolve", "http.get", "http.request", "change.propose"],
};

export type PolicyDestination = {
  kind: string;
  value: string;
  host?: string;
  port?: number;
  /** Optional observe overrides carried from asset labels into the compiled policy. */
  observe?: ObserveHints;
};

export type ProxyRoute = {
  providerId: string;
  placeholder: string;
  host: string;
  port: number;
};

export type RuntimePolicy = {
  schemaVersion: typeof SCHEMA_VERSION;
  impactTierMax: Tier;
  tools: string[];
  destinations: PolicyDestination[];
  exclusions: Array<{ kind: string; value: string }>;
  proxyRoutes: ProxyRoute[];
  timeWindow: ScopeDocument["timeWindow"] | null;
  budgets: MissionBudgets;
  approvers: string[];
};

export type CompileResult =
  | { ok: true; policy: RuntimePolicy }
  | { ok: false; errors: string[] };

function isDefaultRoute(value: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (
    normalized === "0.0.0.0/0" ||
    normalized === "::/0" ||
    normalized === "0.0.0.0" ||
    normalized === "::" ||
    normalized === "*" ||
    normalized === "default" ||
    normalized.length === 0
  ) {
    return true;
  }
  if (normalized.includes("0.0.0.0/0") || normalized.includes("::/0")) return true;
  const cidr = /^(.+)\/(\d+)$/.exec(normalized);
  if (cidr && Number(cidr[2]) === 0) return true;
  return false;
}

function assetKey(kind: string, value: string): string {
  return `${kind}\n${value}`;
}

export type CompileOptions = {
  providerRoutes?: ReturnType<typeof loadProviderRoutes>;
  env?: NodeJS.ProcessEnv;
  /** org.settings.labTargets: supplies ports for host assets that carry no port label. */
  labTargets?: unknown;
  guardrails?: GuardrailConfig;
};

export function compileScope(input: unknown, options?: CompileOptions): CompileResult {
  const parsed = scopeDocumentSchema.safeParse(input);
  const errors: string[] = [];
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push(`${issue.path.join(".") || "scope"}: ${issue.message}`);
    }
    return { ok: false, errors };
  }
  const scope = parsed.data;

  if (!TIERS.includes(scope.impactTierMax)) {
    errors.push("unknown impact tier");
  }
  if (!scope.assets.length) {
    errors.push("assets must not be empty");
  }

  const window = scope.timeWindow;
  if (window && Boolean(window.start) !== Boolean(window.end)) {
    errors.push("time window requires both start and end");
  }
  if (window?.start && window.end && Date.parse(window.end) <= Date.parse(window.start)) {
    errors.push("time window end is before start");
  }

  if (scope.impactTierMax === "remediate") {
    const distinct = new Set(scope.approvers);
    if (distinct.size < 2) {
      errors.push("remediate requires two distinct approver ids");
    }
  }

  if (profilesCollide(scope.modelProfiles, "validator", "red")) {
    errors.push("validator provider+model must differ from red");
  }
  if (profilesCollide(scope.modelProfiles, "fix_eval", "blue")) {
    errors.push("fix_eval provider+model must differ from blue");
  }

  const excluded = new Set(scope.exclusions.map((entry) => assetKey(entry.kind, entry.value)));
  for (const exclusion of scope.exclusions) {
    if (isDefaultRoute(exclusion.value) || exclusion.value.includes("*")) {
      errors.push(`exclusion is a default route: ${exclusion.value}`);
    }
  }

  const env = options?.env ?? process.env;
  let guardrails: GuardrailConfig | null = options?.guardrails ?? null;
  let labTargets: LabTarget[] = [];
  try {
    guardrails ??= loadGuardrailConfig(env);
    labTargets = loadLabTargets({ env, orgLabTargets: options?.labTargets });
  } catch (error) {
    errors.push(error instanceof Error ? error.message : String(error));
  }

  const destinations: PolicyDestination[] = [];
  for (const asset of scope.assets) {
    if (isDefaultRoute(asset.value) || asset.value.includes("*")) {
      errors.push(`default route rejected: ${asset.value}`);
      continue;
    }
    if (excluded.has(assetKey(asset.kind, asset.value))) continue;
    const destination = destinationFor(asset.kind, asset.value, asset.labels, labTargets);
    if (!destination.ok) {
      errors.push(destination.error);
      continue;
    }
    for (const entry of destination.destinations) {
      const denied = guardrails ? platformReason(entry, guardrails) : "guardrail config unavailable";
      if (denied) {
        errors.push(`platform service rejected: ${asset.value} (${denied})`);
        break;
      }
      destinations.push(entry);
    }
  }

  if (scope.assets.length > 0 && destinations.length === 0 && errors.length === 0) {
    errors.push("effective destination allowlist is empty");
  }

  const budgets = missionBudgetsSchema.parse(scope.budgets ?? {});
  const targetCount = distinctTargets(destinations).length;
  if (targetCount > budgets.maxTargets) {
    errors.push(`scope names ${targetCount} targets, over maxTargets ${budgets.maxTargets}`);
  }

  const providerRoutes =
    options?.providerRoutes ?? loadProviderRoutes({ env: options?.env ?? process.env });
  const proxyRoutes: ProxyRoute[] = [];
  const seenProviders = new Set<string>();
  const profiles = scope.modelProfiles ?? {};
  for (const ref of Object.values(profiles)) {
    if (!ref || seenProviders.has(ref.providerId)) continue;
    seenProviders.add(ref.providerId);
    const route = providerRoutes[ref.providerId];
    if (!route || isDefaultRoute(route.host)) {
      errors.push(`unknown provider has no explicit route: ${ref.providerId}`);
      continue;
    }
    proxyRoutes.push({
      providerId: ref.providerId,
      placeholder: `__${ref.providerId.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_KEY__`,
      host: route.host,
      port: route.port,
    });
  }

  if (errors.length) return { ok: false, errors };

  const policy: RuntimePolicy = {
    schemaVersion: SCHEMA_VERSION,
    impactTierMax: scope.impactTierMax,
    tools: TOOLS[scope.impactTierMax],
    destinations,
    exclusions: scope.exclusions.map((entry) => ({ kind: entry.kind, value: entry.value })),
    proxyRoutes,
    timeWindow: scope.timeWindow ?? null,
    budgets,
    approvers: [...new Set(scope.approvers)],
  };
  if (JSON.stringify(policy).includes("0.0.0.0/0") || "openshell" in (policy as object)) {
    return { ok: false, errors: ["compiler emitted a forbidden route"] };
  }
  return { ok: true, policy };
}

function platformReason(destination: PolicyDestination, guardrails: GuardrailConfig): string | null {
  if (destination.kind === "cidr") return platformCidrDenyReason(destination.value, guardrails);
  if (destination.host) return platformDenyReason(destination.host, guardrails);
  return null;
}

function catalogPorts(host: string, targets: LabTarget[]): number[] {
  const match = targets.find((target) => target.host.toLowerCase() === host || target.aliases.some((alias) => alias.toLowerCase() === host));
  return match?.ports ?? [];
}

function destinationFor(
  kind: string,
  value: string,
  labels: Record<string, string> | undefined,
  labTargets: LabTarget[],
): { ok: true; destinations: PolicyDestination[] } | { ok: false; error: string } {
  const observe = observeHintsFromLabels(labels);
  const hints = observe ? { observe } : {};
  if (kind === "url") {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return { ok: false, error: `invalid url: ${value}` };
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { ok: false, error: `url scheme is not allowed: ${value}` };
    }
    const host = canonicalHost(url.hostname);
    if (!host || isDefaultRoute(host) || host.includes("*")) {
      return { ok: false, error: `default route rejected: ${value}` };
    }
    const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
    return { ok: true, destinations: [{ kind, value, host, port, ...hints }] };
  }
  if (kind === "host") {
    if (value.includes("/") || value.includes("*")) {
      return { ok: false, error: `host must be a single name: ${value}` };
    }
    const host = canonicalHost(value);
    if (!host || isDefaultRoute(host)) return { ok: false, error: `default route rejected: ${value}` };
    const ports = observe?.port ? [observe.port] : catalogPorts(host, labTargets);
    if (!ports.length) {
      return { ok: false, error: `host asset needs an explicit port (label port=<n> or a lab target entry): ${value}` };
    }
    return { ok: true, destinations: ports.map((port) => ({ kind, value, host, port, ...hints })) };
  }
  if (kind === "cidr") {
    if (!/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(value) || isDefaultRoute(value)) {
      return { ok: false, error: `cidr rejected: ${value}` };
    }
    return { ok: true, destinations: [{ kind, value, ...hints }] };
  }
  if (kind === "repo" || kind === "service") {
    return { ok: true, destinations: [{ kind, value, ...hints }] };
  }
  return { ok: false, error: `unknown asset kind: ${kind}` };
}

export type { ModelProfiles, ScopeDocument };

export function assertNetworkPolicy(policy: { destinations?: Array<{ value?: string; host?: string }> }): void {
  const destinations = policy.destinations ?? [];
  if (destinations.length === 0) {
    throw new Error("missing destination allowlist");
  }
  for (const destination of destinations) {
    const value = `${destination.host ?? ""} ${destination.value ?? ""}`.trim().toLowerCase();
    if (!value || value.includes("0.0.0.0") || value.includes("::/0") || value.includes("*") || value === "default") {
      throw new Error("default route rejected");
    }
  }
}

export function inQuietHours(
  window: { quietHours?: Array<{ start: string; end: string }> } | null | undefined,
  now = new Date(),
): boolean {
  const spans = window?.quietHours ?? [];
  if (spans.length === 0) return false;
  const minutes = now.getHours() * 60 + now.getMinutes();
  return spans.some((span) => {
    const [startHour, startMinute] = span.start.split(":").map(Number);
    const [endHour, endMinute] = span.end.split(":").map(Number);
    const start = startHour * 60 + startMinute;
    const end = endHour * 60 + endMinute;
    if (start === end) return true;
    if (start < end) return minutes >= start && minutes < end;
    return minutes >= start || minutes < end;
  });
}

export type OpenShellPolicy = {
  landlock: "hard_requirement";
  user: "65532:65532";
  seccomp: "runtime-default";
  egress: "deny";
  binary: { path: string; sha256: string };
  fs: { read: string[] };
  fsImmutable: true;
  networkReloadable: true;
  credentialedRoutes: "inspect";
  tlsSkip: false;
  mode: "enforce";
};

export function compileOpenShellPolicy(input: { binaryPath: string; binarySha256: string; readPaths: string[] }): OpenShellPolicy {
  return {
    landlock: "hard_requirement",
    user: "65532:65532",
    seccomp: "runtime-default",
    egress: "deny",
    binary: { path: input.binaryPath, sha256: input.binarySha256 },
    fs: { read: input.readPaths },
    fsImmutable: true,
    networkReloadable: true,
    credentialedRoutes: "inspect",
    tlsSkip: false,
    mode: "enforce",
  };
}

export function assertOpenShellPolicy(
  policy: {
    landlock?: string;
    user?: string;
    seccomp?: string;
    egress?: string;
    binary?: { path?: string; sha256?: string };
    fs?: { read?: string[] };
    fsImmutable?: boolean;
    credentialedRoutes?: string;
    tlsSkip?: boolean;
    mode?: string;
  },
  expectedSha256: string,
): void {
  if (policy.mode !== "enforce") throw new Error("best_effort refused");
  if (policy.landlock !== "hard_requirement") throw new Error("Landlock hard_requirement refused");
  if (!policy.user || policy.user.startsWith("0:") || policy.user === "root") throw new Error("root refused");
  if (policy.seccomp !== "runtime-default") throw new Error("seccomp refused");
  if (policy.egress !== "deny") throw new Error("egress must deny by default");
  if (policy.tlsSkip) throw new Error("tls skip refused");
  if (policy.credentialedRoutes !== "inspect") throw new Error("credentialed routes must be inspected");
  if (!policy.fsImmutable) throw new Error("filesystem policy is immutable");
  if (policy.binary?.sha256 !== expectedSha256) throw new Error("binary hash mismatch");
  if ((policy.binary?.path ?? "").includes("/**") || (policy.fs?.read ?? []).some((path) => path.includes("/**"))) {
    throw new Error("binary glob refused");
  }
}
