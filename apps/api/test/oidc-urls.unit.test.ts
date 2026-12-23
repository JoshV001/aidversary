import { describe, expect, it } from "vitest";
import { discoveryUrl, internalIssuerBase } from "../src/oidc-urls";

describe("oidc internal urls", () => {
  it("prefers the explicit internal issuer", () => {
    const config = { OIDC_ISSUER: "http://127.0.0.1:8090", OIDC_INTERNAL_ISSUER_URL: "http://idp.internal:9000/", OIDC_JWKS_URI: "http://other:1/jwks" };
    expect(internalIssuerBase(config)).toBe("http://idp.internal:9000");
    expect(discoveryUrl(config)).toBe("http://idp.internal:9000/.well-known/openid-configuration");
  });

  it("falls back to the JWKS origin when the public issuer is on another host", () => {
    expect(internalIssuerBase({ OIDC_ISSUER: "http://127.0.0.1:8090", OIDC_JWKS_URI: "http://host.docker.internal:8090/jwks" })).toBe(
      "http://host.docker.internal:8090",
    );
    expect(internalIssuerBase({ OIDC_ISSUER: "https://idp.example/realm/a", OIDC_JWKS_URI: "http://idp-int:8080/certs" })).toBe("http://idp-int:8080/realm/a");
  });

  it("uses the public issuer when nothing else differs", () => {
    expect(internalIssuerBase({ OIDC_ISSUER: "https://idp.example/", OIDC_JWKS_URI: "https://idp.example/jwks" })).toBe("https://idp.example");
    expect(internalIssuerBase({ OIDC_ISSUER: "https://idp.example" })).toBe("https://idp.example");
  });
});
