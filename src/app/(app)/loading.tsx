export default function AppLoading() {
  return (
    <div className="loading-delayed" aria-busy="true" aria-label="Loading dashboard">
      <div className="skel" style={{ height: 86, borderRadius: 24, marginBottom: 16 }} />
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <div className="skel" style={{ height: 118, borderRadius: 24 }} />
        <div className="skel" style={{ height: 118, borderRadius: 24 }} />
        <div className="skel" style={{ height: 118, borderRadius: 24 }} />
        <div className="skel" style={{ height: 118, borderRadius: 24 }} />
      </div>
      <div className="skel" style={{ height: 280, borderRadius: 24 }} />
    </div>
  );
}
