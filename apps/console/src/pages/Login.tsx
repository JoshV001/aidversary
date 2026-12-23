import { FormEvent, useState } from "react";
import { beginLogin, loginWithPassword, usesLocalAuth } from "../auth";
import { BrandMark } from "../components/BrandMark";
import { ErrorBanner } from "../components/ErrorBanner";
import { TextInput } from "../components/Field";
import { Icon } from "../components/Icon";
import { apiUrl } from "../config";
import { usePageTitle } from "../lib/hooks";

export function Login({ setupDone = false }: { setupDone?: boolean }) {
  usePageTitle("Sign in");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const local = usesLocalAuth();

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    try {
      await loginWithPassword(apiUrl, String(form.get("username") ?? ""), String(form.get("password") ?? ""));
    } catch (reason: unknown) {
      setError(reason);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell shell-brand">
      <div className="atmosphere" aria-hidden="true" />
      <main className="hero-stage">
        <p className="eyebrow">Lab control plane</p>
        <div className="hero-brand-row">
          <BrandMark size={72} className="hero-brand-mark" />
          <h1 className="hero-brand">
            <span>AIdversary</span>
            <em>Purple AI</em>
          </h1>
        </div>
        <p className="hero-copy">
          Authorize lab missions, hold the kill switch, and prove control impact — without exposing secrets or exploit playbooks.
        </p>
        {setupDone ? <p className="fineprint">Operator saved. Sign in with the username and password you just chose.</p> : null}
        {local ? (
          <form className="auth-form" onSubmit={(event) => void onSubmit(event)}>
            <TextInput label="Username" name="username" autoComplete="username" required />
            <TextInput label="Password" name="password" type="password" autoComplete="current-password" required />
            <ErrorBanner error={error} />
            <div className="cta-row">
              <button type="submit" className="primary" disabled={busy}>
                <Icon name="fingerprint" size={18} />
                {busy ? "Signing in…" : "Sign in"}
              </button>
            </div>
          </form>
        ) : (
          <div className="cta-row">
            <button type="button" className="primary" onClick={() => void beginLogin()}>
              <Icon name="fingerprint" size={18} />
              Continue to sign-in
              <Icon name="chevronRight" size={16} />
            </button>
          </div>
        )}
        <p className="fineprint">Targets stay in the lab. Provider keys are write-only. Platform admin cannot launch or approve.</p>
      </main>
    </div>
  );
}
