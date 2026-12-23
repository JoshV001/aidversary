import { FormEvent, useState } from "react";
import { completeSetup } from "../auth";
import { BrandMark } from "../components/BrandMark";
import { ErrorBanner } from "../components/ErrorBanner";
import { TextInput } from "../components/Field";
import { Icon } from "../components/Icon";
import { apiUrl } from "../config";
import { usePageTitle } from "../lib/hooks";

export function Setup({ onComplete }: { onComplete: () => void }) {
  usePageTitle("First launch");
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const form = new FormData(event.currentTarget);
    const password = String(form.get("password") ?? "");
    const confirm = String(form.get("confirm") ?? "");
    try {
      if (password !== confirm) throw new Error("Passwords do not match");
      await completeSetup(apiUrl, {
        bootstrapKey: String(form.get("bootstrapKey") ?? ""),
        username: String(form.get("username") ?? ""),
        password,
      });
      onComplete();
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
        <p className="eyebrow">First launch</p>
        <div className="hero-brand-row">
          <BrandMark size={72} className="hero-brand-mark" />
          <h1 className="hero-brand">
            <span>AIdversary</span>
            <em>Purple AI</em>
          </h1>
        </div>
        <p className="hero-copy">
          This install generated a first-launch key. Type that key from the API process output, then choose the operator
          account that will unlock later sign-in.
        </p>
        <form className="auth-form" onSubmit={(event) => void onSubmit(event)}>
          <TextInput label="First-launch key" name="bootstrapKey" autoComplete="off" required />
          <TextInput label="Username" name="username" autoComplete="username" required minLength={2} maxLength={64} />
          <TextInput label="Password" name="password" type="password" autoComplete="new-password" required minLength={8} />
          <TextInput label="Confirm password" name="confirm" type="password" autoComplete="new-password" required minLength={8} />
          <ErrorBanner error={error} />
          <div className="cta-row">
            <button type="submit" className="primary" disabled={busy}>
              <Icon name="fingerprint" size={18} />
              {busy ? "Saving…" : "Save operator and continue"}
            </button>
          </div>
        </form>
        <p className="fineprint">The console stays locked until the key is accepted. Later launches ask for this operator login.</p>
      </main>
    </div>
  );
}
