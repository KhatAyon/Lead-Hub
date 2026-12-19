"use client";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div style={{ maxWidth: 520, margin: "64px auto", padding: "0 16px" }}>
      <div className="card" role="alert">
        <h1>Application Error</h1>
        <p className="small muted">
          {error?.message || "We hit an unexpected error. Please try again."}
        </p>
        <p style={{ marginTop: 14, marginBottom: 0 }}>
          <button type="button" className="btn" onClick={reset}>
            Reload
          </button>
        </p>
      </div>
    </div>
  );
}
