export default function LeadsLoading() {
  return (
    <div className="loading-delayed" aria-busy="true" aria-label="Loading leads">
      <div className="skel" style={{ height: 42, width: 220, borderRadius: 12, marginBottom: 14 }} />
      <div className="skel" style={{ height: 58, borderRadius: 18, marginBottom: 14 }} />
      <div className="card">
        <div className="grid" style={{ gap: 10 }}>
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="skel" style={{ height: 48, borderRadius: 12 }} />
          ))}
        </div>
      </div>
    </div>
  );
}
