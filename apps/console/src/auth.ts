import { authMode, clientId, issuer } from "./config";

const TOKEN_KEY = "aidversary.access_token";
const listeners = new Set<() => void>();

export type AuthStatus = {
  mode: "local" | "oidc";
  initialized: boolean;
  needsSetup: boolean;
};

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeAuth(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function redirectUri(): string {
  return `${window.location.origin}/callback`;
}

export function token(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function setToken(accessToken: string): void {
  sessionStorage.setItem(TOKEN_KEY, accessToken);
  notify();
}

export function clearToken(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  notify();
}

export async function fetchAuthStatus(apiBase: string): Promise<AuthStatus> {
  const response = await fetch(`${apiBase}/v1/auth/status`);
  if (!response.ok) throw new Error("Could not read sign-in status");
  return (await response.json()) as AuthStatus;
}

export async function beginLogin(): Promise<void> {
  const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
  const verifier = base64url(verifierBytes);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64url(new Uint8Array(digest));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  sessionStorage.setItem("aidversary.pkce", verifier);
  sessionStorage.setItem("aidversary.state", state);
  const url = new URL("/authorize", issuer);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri());
  url.searchParams.set("scope", "openid");
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  window.location.assign(url.toString());
}

export async function finishLogin(code: string, state: string): Promise<void> {
  const expected = sessionStorage.getItem("aidversary.state");
  if (!expected || expected !== state) throw new Error("Sign-in state did not match");
  const verifier = sessionStorage.getItem("aidversary.pkce");
  if (!verifier) throw new Error("Sign-in session expired");
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    redirect_uri: redirectUri(),
    client_id: clientId,
    code_verifier: verifier,
  });
  const response = await fetch(new URL("/token", issuer), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) throw new Error("Sign-in failed");
  const payload = (await response.json()) as { access_token?: string };
  if (!payload.access_token) throw new Error("Sign-in did not return a token");
  setToken(payload.access_token);
  sessionStorage.removeItem("aidversary.pkce");
  sessionStorage.removeItem("aidversary.state");
}

export async function completeSetup(
  apiBase: string,
  input: { bootstrapKey: string; username: string; password: string },
): Promise<void> {
  const response = await fetch(`${apiBase}/v1/auth/setup`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const payload = (await response.json()) as { error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message ?? "Setup failed");
}

export async function loginWithPassword(apiBase: string, username: string, password: string): Promise<void> {
  const response = await fetch(`${apiBase}/v1/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  const payload = (await response.json()) as { access_token?: string; error?: { message?: string } };
  if (!response.ok) throw new Error(payload.error?.message ?? "Sign-in failed");
  if (!payload.access_token) throw new Error("Sign-in did not return a token");
  setToken(payload.access_token);
}

export function usesLocalAuth(): boolean {
  return authMode !== "oidc";
}
