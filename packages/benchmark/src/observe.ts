import { connect } from "node:net";
import { destinationDenyReason, toolTimeoutMs, withTimeout, type GuardrailConfig } from "@aidversary/guardrails";
import type { LabTarget } from "@aidversary/lab-catalog";

export type Observation = {
  source: "live-probe" | "catalog-snapshot" | "facts" | "denied" | "skipped";
  labTargetId?: string;
  host?: string;
  denyReason?: string;
  facts: Record<string, unknown>;
};

function titleFromHtml(html: string): string | undefined {
  const match = html.match(/<title[^>]*>([^<]{0,80})/i);
  return match?.[1]?.trim() || undefined;
}

async function probeHttp(url: string, timeoutMs: number): Promise<Record<string, unknown>> {
  const response = await withTimeout(
    fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(timeoutMs) }),
    timeoutMs,
    "http.get",
  );
  const contentType = response.headers.get("content-type") ?? "";
  let title: string | undefined;
  if (contentType.includes("html") || contentType.includes("text")) {
    const text = await response.text();
    title = titleFromHtml(text.slice(0, 4000));
  }
  return {
    httpStatus: response.status,
    contentType: contentType.split(";")[0] || undefined,
    title,
    transport: url.startsWith("https:") ? "https" : "http",
    redirected: response.status >= 300 && response.status < 400,
  };
}

async function probeTcp(host: string, port: number, timeoutMs: number): Promise<Record<string, unknown>> {
  await withTimeout(
    new Promise<void>((resolve, reject) => {
      const socket = connect({ host, port });
      socket.setTimeout(timeoutMs);
      socket.once("connect", () => {
        socket.end();
        resolve();
      });
      socket.once("timeout", () => {
        socket.destroy();
        reject(new Error("timeout"));
      });
      socket.once("error", reject);
    }),
    timeoutMs,
    "dns.resolve",
  );
  return { reachable: true, port, transport: port === 636 ? "ldaps" : "ldap", tls: port === 636 };
}

export async function observeLabTarget(input: {
  target: LabTarget;
  snapshot?: Record<string, unknown>;
  guardrails: GuardrailConfig;
  observe: boolean;
  facts?: Record<string, unknown>;
}): Promise<Observation> {
  const deny = destinationDenyReason({ kind: "host", value: input.target.host, host: input.target.host }, input.guardrails);
  if (deny) {
    return { source: "denied", labTargetId: input.target.id, host: input.target.host, denyReason: deny, facts: { denied: true } };
  }
  if (!input.observe) {
    return {
      source: input.facts ? "facts" : "catalog-snapshot",
      labTargetId: input.target.id,
      host: input.target.host,
      facts: { ...(input.snapshot ?? {}), ...(input.facts ?? {}), kind: input.target.kind ?? "service" },
    };
  }
  try {
    if (input.target.probe === "http" && input.target.url) {
      const timeoutMs = toolTimeoutMs("http.get", input.guardrails);
      const live = await probeHttp(input.target.url, timeoutMs);
      return {
        source: "live-probe",
        labTargetId: input.target.id,
        host: input.target.host,
        facts: { ...live, kind: input.target.kind ?? "web", ...(input.facts ?? {}) },
      };
    }
    const port = input.target.ports[0];
    if (port) {
      const timeoutMs = toolTimeoutMs("dns.resolve", input.guardrails);
      const live = await probeTcp(input.target.host, port, timeoutMs);
      return {
        source: "live-probe",
        labTargetId: input.target.id,
        host: input.target.host,
        facts: { ...live, kind: input.target.kind ?? "directory", ...(input.snapshot ?? {}), ...(input.facts ?? {}) },
      };
    }
  } catch {
    /* fall through to the catalog snapshot */
  }
  return {
    source: "catalog-snapshot",
    labTargetId: input.target.id,
    host: input.target.host,
    facts: { ...(input.snapshot ?? {}), ...(input.facts ?? {}), kind: input.target.kind ?? "service", liveProbe: false },
  };
}

export function platformDestination(guardrails: GuardrailConfig): { host: string; denyReason: string | null } {
  const service = guardrails.platform.services[0] ?? "platform";
  const host = `${guardrails.platform.project}-${service}`;
  return { host, denyReason: destinationDenyReason({ kind: "host", value: host, host }, guardrails) };
}
