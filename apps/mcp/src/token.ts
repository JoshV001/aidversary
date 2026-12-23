export type TokenProvider = {
  /** Current bearer token, minting or refreshing it when the cached one is near expiry. */
  get(): Promise<string>;
  /** Drop the cached token (the API rejected it) so the next get() mints a new one. */
  invalidate(): void;
};

export function staticTokenProvider(token: string): TokenProvider {
  return { get: async () => token, invalidate: () => undefined };
}

export type TokenEndpointConfig = {
  url: string;
  /** application/x-www-form-urlencoded body, e.g. "grant_type=refresh_token&client_id=x&refresh_token=y". */
  form: string;
  skewSeconds?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
};

type TokenResponse = { access_token?: string; expires_in?: number; refresh_token?: string };

function jwtExpiry(token: string): number | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { exp?: number };
    return typeof claims.exp === "number" ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Mints short-lived access tokens from any OAuth2-style token endpoint; rotates refresh tokens when issued. */
export function endpointTokenProvider(config: TokenEndpointConfig): TokenProvider {
  const fetchImpl = config.fetchImpl ?? fetch;
  const now = config.now ?? Date.now;
  const skewMs = (config.skewSeconds ?? 60) * 1000;
  const form = new URLSearchParams(config.form);
  let cached: { token: string; expiresAt: number } | null = null;
  let inflight: Promise<string> | null = null;

  async function mint(): Promise<string> {
    const response = await fetchImpl(config.url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: form.toString(),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`token endpoint returned ${response.status}`);
    let body: TokenResponse;
    try {
      body = JSON.parse(text) as TokenResponse;
    } catch {
      throw new Error("token endpoint returned a non-JSON body");
    }
    if (!body.access_token) throw new Error("token endpoint response has no access_token");
    if (body.refresh_token && form.get("grant_type") === "refresh_token") form.set("refresh_token", body.refresh_token);
    const expiresAt = typeof body.expires_in === "number" ? now() + body.expires_in * 1000 : (jwtExpiry(body.access_token) ?? now() + 5 * 60_000);
    cached = { token: body.access_token, expiresAt };
    return body.access_token;
  }

  return {
    async get() {
      if (cached && cached.expiresAt - skewMs > now()) return cached.token;
      inflight ??= mint().finally(() => {
        inflight = null;
      });
      return inflight;
    },
    invalidate() {
      cached = null;
    },
  };
}
