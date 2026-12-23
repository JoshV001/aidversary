import { endpointTokenProvider, staticTokenProvider, type TokenProvider } from "./token";

export type McpApiConfig = {
  apiUrl: string;
  /** Static bearer token. Ignored when tokenProvider is set. */
  token: string;
  orgId: string;
  tokenProvider?: TokenProvider;
};

export class ApiClient {
  private readonly tokens: TokenProvider;

  constructor(private readonly config: McpApiConfig) {
    this.tokens = config.tokenProvider ?? staticTokenProvider(config.token);
  }

  async request<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
    try {
      return await this.send<T>(method, path, body);
    } catch (error) {
      if (!(error instanceof ApiRequestError) || error.status !== 401 || !this.config.tokenProvider) throw error;
      this.tokens.invalidate();
      return this.send<T>(method, path, body);
    }
  }

  private async send<T>(method: string, path: string, body?: unknown): Promise<T> {
    const url = `${this.config.apiUrl.replace(/\/$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
    const response = await fetch(url, {
      method,
      headers: {
        authorization: `Bearer ${await this.tokens.get()}`,
        "content-type": "application/json",
        "x-org-id": this.config.orgId,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        payload = { raw: text };
      }
    }
    if (!response.ok) {
      const error = payload && typeof payload === "object" ? (payload as { error?: { code?: string; message?: string } }).error : undefined;
      throw new ApiRequestError(
        response.status,
        error?.code ?? "HTTP_ERROR",
        error?.message ?? `API ${method} ${path} failed with ${response.status}`,
        payload,
      );
    }
    return payload as T;
  }
}

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown,
  ) {
    super(message);
    this.name = "ApiRequestError";
  }
}

export function loadMcpConfig(env: NodeJS.ProcessEnv = process.env): McpApiConfig {
  const apiUrl = env.AIDVERSARY_API_URL ?? env.API_URL ?? "http://127.0.0.1:3000";
  const token = env.AIDVERSARY_ACCESS_TOKEN ?? env.MCP_BEARER_TOKEN ?? "";
  const orgId = env.AIDVERSARY_ORG_ID ?? env.OIDC_ORG_ID ?? "00000000-0000-4000-8000-000000000001";
  const tokenUrl = env.AIDVERSARY_TOKEN_URL;
  const tokenForm = env.AIDVERSARY_TOKEN_FORM;
  if (tokenUrl && tokenForm) {
    return { apiUrl, token, orgId, tokenProvider: endpointTokenProvider({ url: tokenUrl, form: tokenForm }) };
  }
  if (!token) {
    throw new Error("Set AIDVERSARY_ACCESS_TOKEN (or MCP_BEARER_TOKEN), or AIDVERSARY_TOKEN_URL with AIDVERSARY_TOKEN_FORM to mint short-lived tokens");
  }
  return { apiUrl, token, orgId };
}
