export default function DiscoverLoading() {
  return (
    <div className="loading-delayed" aria-busy="true" aria-label="Loading AI Lead Engine">
      <div className="skel" style={{ height: 92, borderRadius: 24, marginBottom: 16 }} />
      <div className="row" style={{ marginBottom: 16 }}>
        <div className="skel" style={{ height: 40, width: 190, borderRadius: 12 }} />
        <div className="skel" style={{ height: 40, width: 210, borderRadius: 12 }} />
        <div className="skel" style={{ height: 40, width: 150, borderRadius: 12 }} />
      </div>
      <div className="skel" style={{ height: 280, borderRadius: 24, marginBottom: 16 }} />
      <div className="skel" style={{ height: 320, borderRadius: 24 }} />
    </div>
  );
}
