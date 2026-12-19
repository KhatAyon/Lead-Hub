export default function AnalyticsLoading() {
  return (
    <div className="loading-delayed" aria-busy="true" aria-label="Loading analytics">
      <div className="skel" style={{ height: 42, width: 280, borderRadius: 12, marginBottom: 16 }} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="skel" style={{ height: 104, borderRadius: 24 }} />
        <div className="skel" style={{ height: 104, borderRadius: 24 }} />
        <div className="skel" style={{ height: 104, borderRadius: 24 }} />
        <div className="skel" style={{ height: 104, borderRadius: 24 }} />
      </div>
      <div className="skel" style={{ height: 260, borderRadius: 24, marginBottom: 16 }} />
      <div className="skel" style={{ height: 260, borderRadius: 24 }} />
    </div>
  );
}
