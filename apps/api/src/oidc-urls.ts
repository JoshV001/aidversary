import type { AppConfig } from "@aidversary/shared";

type OidcUrlConfig = Pick<AppConfig, "OIDC_ISSUER" | "OIDC_JWKS_URI"> & { OIDC_INTERNAL_ISSUER_URL?: string };

function trim(url: string): string {
  return url.replace(/\/+$/, "");
}

/**
 * Base URL the API process uses to reach the issuer. The public issuer is often a browser-facing
 * loopback name that is unreachable from a container, so prefer an explicit internal URL, then the
 * origin of the (already container-reachable) JWKS URI, then the public issuer itself.
 */
export function internalIssuerBase(config: OidcUrlConfig): string {
  if (config.OIDC_INTERNAL_ISSUER_URL) return trim(config.OIDC_INTERNAL_ISSUER_URL);
  const issuer = new URL(config.OIDC_ISSUER);
  if (config.OIDC_JWKS_URI) {
    const jwks = new URL(config.OIDC_JWKS_URI);
    if (jwks.origin !== issuer.origin) return trim(`${jwks.origin}${issuer.pathname}`);
  }
  return trim(config.OIDC_ISSUER);
}

export function discoveryUrl(config: OidcUrlConfig): string {
  return `${internalIssuerBase(config)}/.well-known/openid-configuration`;
}
