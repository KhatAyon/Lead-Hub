import Link from "next/link";

export default function EmptyState({
  title,
  description,
  actionLabel,
  actionHref,
  onAction,
}: {
  title: string;
  description: string;
  actionLabel?: string;
  actionHref?: string;
  onAction?: () => void;
}) {
  return (
    <div className="empty-state" role="status">
      <div className="empty-icon" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="12 2 21 7 21 17 12 22 3 17 3 7 12 2" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <circle cx="12" cy="16" r="0.8" fill="currentColor" />
        </svg>
      </div>
      <h2>{title}</h2>
      <p className="small muted" style={{ maxWidth: 420, margin: "0 auto" }}>
        {description}
      </p>
      {actionLabel && actionHref && (
        <p style={{ marginTop: 14, marginBottom: 0 }}>
          <Link href={actionHref} className="btn">
            {actionLabel}
          </Link>
        </p>
      )}
      {actionLabel && !actionHref && onAction && (
        <p style={{ marginTop: 14, marginBottom: 0 }}>
          <button type="button" className="btn" onClick={onAction}>
            {actionLabel}
          </button>
        </p>
      )}
    </div>
  );
}
