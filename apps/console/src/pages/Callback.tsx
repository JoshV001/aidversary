import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { finishLogin } from "../auth";
import { BrandMark } from "../components/BrandMark";
import { ErrorBanner } from "../components/ErrorBanner";
import { usePageTitle } from "../lib/hooks";

export function Callback() {
  usePageTitle("Signing in");
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const code = params.get("code");
    const state = params.get("state");
    if (!code || !state) {
      setError(new Error("Missing sign-in code"));
      return;
    }
    finishLogin(code, state)
      .then(() => navigate("/missions", { replace: true }))
      .catch((reason: unknown) => setError(reason));
  }, [navigate, params]);

  return (
    <div className="shell shell-brand">
      <div className="atmosphere" aria-hidden="true" />
      <main className="hero-stage narrow-hero">
        <div className="hero-brand-row compact">
          <BrandMark size={56} className="hero-brand-mark" />
          <h1 className="hero-brand compact">
            <span>AIdversary</span>
          </h1>
        </div>
        <p className="hero-copy">Completing sign-in…</p>
        <ErrorBanner error={error} />
      </main>
    </div>
  );
}
