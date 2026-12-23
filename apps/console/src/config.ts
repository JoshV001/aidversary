export const apiUrl = import.meta.env.VITE_API_URL || "http://127.0.0.1:3000";
export const issuer = import.meta.env.VITE_OIDC_ISSUER || "http://127.0.0.1:8090";
export const clientId = import.meta.env.VITE_OIDC_CLIENT_ID || "aidversary-console";
export const authMode = import.meta.env.VITE_AUTH_MODE || "local";
/** Build-time / unsigned fallback. Prefer {@link resolveOrgId} once a session exists. */
export const fallbackOrgId = import.meta.env.VITE_ORG_ID || "00000000-0000-4000-8000-000000000001";

const TOKEN_KEY = "aidversary.access_token";

function decodeJwtPayload(accessToken: string): Record<string, unknown> | null {
  try {
    const part = accessToken.split(".")[1];
    if (!part) return null;
    const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    return JSON.parse(atob(padded)) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * Active org for API paths and `X-Org-Id`.
 * Prefer the access-token `org_id` claim so console never "switches" away from the session org
 * (header/claim mismatch → 403 Org context does not match token).
 */
export function resolveOrgId(accessToken?: string | null): string {
  const raw =
    accessToken === undefined
      ? typeof sessionStorage !== "undefined"
        ? sessionStorage.getItem(TOKEN_KEY)
        : null
      : accessToken;
  if (raw) {
    const payload = decodeJwtPayload(raw);
    const claim = payload?.org_id;
    if (typeof claim === "string" && claim.length > 0) return claim;
  }
  return fallbackOrgId;
}

/** @deprecated use resolveOrgId() — kept as alias for the lab default UUID in docs/tests */
export const orgId = fallbackOrgId;
