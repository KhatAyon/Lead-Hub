export default function PipelineLoading() {
  return (
    <div className="loading-delayed" aria-busy="true" aria-label="Loading pipeline">
      <div className="skel" style={{ height: 42, width: 200, borderRadius: 12, marginBottom: 14 }} />
      <div className="kanban">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="col">
            <div className="skel" style={{ height: 20, width: 120, borderRadius: 8, marginBottom: 12 }} />
            <div className="skel" style={{ height: 110, borderRadius: 16, marginBottom: 10 }} />
            <div className="skel" style={{ height: 110, borderRadius: 16 }} />
          </div>
        ))}
      </div>
    </div>
  );
}
