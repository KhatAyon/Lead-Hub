export default function LeadDetailLoading() {
  return (
    <div className="loading-delayed" aria-busy="true" aria-label="Loading lead">
      <div className="skel" style={{ height: 56, borderRadius: 16, marginBottom: 16 }} />
      <div className="grid g2">
        <div className="skel" style={{ height: 340, borderRadius: 24 }} />
        <div className="skel" style={{ height: 340, borderRadius: 24 }} />
      </div>
    </div>
  );
}
