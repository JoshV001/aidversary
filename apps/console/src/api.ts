import { apiUrl, resolveOrgId } from "./config";
import { clearToken, token } from "./auth";
import { beginRequest, endRequest } from "./lib/progress";

export class ApiClientError extends Error {
  constructor(
    public code: string,
    message: string,
    public details: Record<string, unknown>,
  ) {
    super(message);
  }
}

function authHeaders(init?: HeadersInit) {
  const headers = new Headers(init);
  const accessToken = token();
  headers.set("X-Org-Id", resolveOrgId(accessToken));
  if (accessToken) headers.set("Authorization", `Bearer ${accessToken}`);
  return headers;
}

function throwIfError(response: Response, data: { error?: { code?: string; message?: string; details?: Record<string, unknown> } }) {
  if (response.ok) return;
  if (response.status === 401) clearToken();
  const error = data.error ?? {};
  throw new ApiClientError(error.code ?? "INTERNAL", error.message ?? response.statusText, error.details ?? {});
}

/** `silent` skips the global progress bar, for background polling. */
export async function api<T>(path: string, options: RequestInit = {}, { silent = false } = {}): Promise<T> {
  const headers = authHeaders(options.headers);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (!silent) beginRequest();
  let response: Response;
  let text: string;
  try {
    response = await fetch(`${apiUrl}${path}`, { ...options, headers });
    text = response.status === 204 ? "" : await response.text();
  } finally {
    if (!silent) endRequest();
  }
  if (response.status === 204) return undefined as T;
  const data = text ? (JSON.parse(text) as { error?: { code?: string; message?: string; details?: Record<string, unknown> } }) : {};
  throwIfError(response, data);
  return data as T;
}

export async function apiPages<T>(path: string, signal?: AbortSignal): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const query = new URLSearchParams({ limit: "200" });
    if (cursor) query.set("cursor", cursor);
    const page: { items: T[]; nextCursor: string | null } = await api(
      `${path}${path.includes("?") ? "&" : "?"}${query}`,
      { signal },
      { silent: true },
    );
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return items;
}

export type SseFrame = { event: string; data: string; id?: string };

/**
 * Authenticated SSE via fetch (EventSource cannot send Authorization / X-Org-Id).
 * Resolves when the stream ends or aborts; calls onEvent for each complete frame.
 */
export async function apiStream(
  path: string,
  {
    signal,
    onEvent,
    lastEventId,
  }: {
    signal?: AbortSignal;
    onEvent: (frame: SseFrame) => void;
    lastEventId?: string;
  },
): Promise<void> {
  const headers = authHeaders();
  headers.set("Accept", "text/event-stream");
  if (lastEventId) headers.set("Last-Event-ID", lastEventId);

  const response = await fetch(`${apiUrl}${path}`, { headers, signal });
  if (!response.ok) {
    const text = await response.text();
    let data: { error?: { code?: string; message?: string; details?: Record<string, unknown> } } = {};
    try {
      data = text ? (JSON.parse(text) as typeof data) : {};
    } catch {
      data = { error: { message: text || response.statusText } };
    }
    throwIfError(response, data);
    return;
  }
  if (!response.body) throw new ApiClientError("INTERNAL", "Agent map stream had no body", {});

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "message";
  let dataLines: string[] = [];
  let id: string | undefined;

  const emit = () => {
    if (!dataLines.length && event === "message" && id === undefined) return;
    onEvent({ event, data: dataLines.join("\n"), id });
    event = "message";
    dataLines = [];
    id = undefined;
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let newline = buffer.indexOf("\n");
    while (newline >= 0) {
      let line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (line === "") {
        emit();
      } else if (line.startsWith(":")) {
        /* comment / keepalive */
      } else if (line.startsWith("event:")) {
        event = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      } else if (line.startsWith("id:")) {
        id = line.slice(3).trim();
      }
      newline = buffer.indexOf("\n");
    }
  }
  if (buffer.trim()) {
    // final incomplete line without trailing newline — ignore partial fields
  }
  emit();
}
