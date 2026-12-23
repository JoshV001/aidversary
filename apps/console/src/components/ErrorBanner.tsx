import { ApiClientError } from "../api";

export function ErrorBanner({ error }: { error: unknown }) {
  if (!error) return null;
  if (error instanceof ApiClientError) {
    const errors = Array.isArray(error.details.errors) ? (error.details.errors as string[]) : [];
    const scope = error.code === "SCOPE_INVALID";
    const sod = error.code === "FORBIDDEN_SOD";
    return (
      <div className={`banner ${scope || sod ? "danger" : ""}`} role="alert">
        <strong>{scope ? "Scope refused" : sod ? "Separation of duties" : error.code}</strong>
        <p>{error.message}</p>
        {errors.length > 0 && (
          <ul>
            {errors.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>
    );
  }
  return (
    <div className="banner" role="alert">
      {error instanceof Error ? error.message : "Request failed"}
    </div>
  );
}
