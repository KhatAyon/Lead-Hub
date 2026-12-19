"use client";

import Link from "next/link";

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <div className="card" role="alert" style={{ maxWidth: 560, margin: "32px auto" }}>
      <h1>Something went wrong</h1>
      <p className="small muted">
        {error?.message || "An unexpected error occurred while loading this view."}
      </p>
      <div className="row" style={{ marginTop: 14 }}>
        <button type="button" className="btn" onClick={reset}>
          Try again
        </button>
        <Link href="/" className="btn ghost">
          Back to Dashboard
        </Link>
      </div>
    </div>
  );
}
