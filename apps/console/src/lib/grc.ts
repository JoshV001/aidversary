import { api, ApiClientError } from "../api";
import { token } from "../auth";
import { apiUrl, resolveOrgId } from "../config";
import type { FindingMapping, FrameworkSummary } from "../types";

export type FrameworkList = {
  items: FrameworkSummary[];
  mappingVersion: string;
  disclaimer: string;
};

let cached: Promise<FrameworkList> | null = null;

/** Registry for the session org; cached per page load (catalogs change only on API config change). */
export function loadFrameworks(force = false): Promise<FrameworkList> {
  if (!cached || force) {
    cached = api<FrameworkList>("/v1/grc/frameworks", {}, { silent: true }).catch((error: unknown) => {
      cached = null;
      throw error;
    });
  }
  return cached;
}

export function frameworkLabel(frameworks: FrameworkSummary[] | null | undefined, id: string): string {
  return frameworks?.find((framework) => framework.id === id)?.shortName ?? id;
}

/** Groups mappings by framework, preserving the registry order. */
export function groupMappings(mappings: FindingMapping[], frameworks?: FrameworkSummary[] | null) {
  const order = new Map((frameworks ?? []).map((framework, index) => [framework.id, index]));
  const groups = new Map<string, FindingMapping[]>();
  for (const mapping of mappings) {
    const list = groups.get(mapping.framework) ?? [];
    list.push(mapping);
    groups.set(mapping.framework, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (order.get(a) ?? 999) - (order.get(b) ?? 999) || a.localeCompare(b))
    .map(([framework, items]) => ({ framework, items }));
}

export function matchesMappingFilter(mappings: FindingMapping[] | undefined, framework: string, control: string): boolean {
  if (!framework && !control) return true;
  return (mappings ?? []).some(
    (mapping) => (!framework || mapping.framework === framework) && (!control || mapping.controlId === control),
  );
}

export type ExportFormat = "csv" | "json" | "sarif" | "ocsf";

/** Downloads a GRC export through the authenticated API (anchors cannot send Authorization). */
export async function downloadGrcExport(params: { format: ExportFormat; framework?: string; missionId?: string; view?: string }) {
  const query = new URLSearchParams({ format: params.format });
  if (params.framework) query.set("framework", params.framework);
  if (params.missionId) query.set("missionId", params.missionId);
  if (params.view) query.set("view", params.view);
  const accessToken = token();
  const headers = new Headers({ "X-Org-Id": resolveOrgId(accessToken) });
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  const response = await fetch(`${apiUrl}/v1/grc/export?${query}`, { headers });
  if (!response.ok) {
    const data = (await response.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } };
    throw new ApiClientError(data.error?.code ?? "INTERNAL", data.error?.message ?? response.statusText, data.error?.details ?? {});
  }
  const disposition = response.headers.get("content-disposition") ?? "";
  const filename = /filename="([^"]+)"/.exec(disposition)?.[1] ?? `grc-export.${params.format}`;
  const url = URL.createObjectURL(await response.blob());
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
  return filename;
}
