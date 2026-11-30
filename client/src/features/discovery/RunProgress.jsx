// Live progress of an asynchronous discovery run (driven by session.counts.progress).

const PHASES = [
  ['fetching', 'Searching'],
  ['screening', 'Safety & language checks'],
  ['classifying', 'AI classification'],
  ['saving', 'Saving results'],
];

export function RunProgress({ session }) {
  const p = session?.counts?.progress || { phase: 'fetching', total: 0, done: 0 };
  const c = session?.counts || {};
  const current = Math.max(0, PHASES.findIndex(([id]) => id === p.phase));
  const pct = p.total > 0 ? Math.round((p.done / p.total) * 100) : null;

  return (
    <div className="run-progress" role="status" aria-live="polite">
      <div className="run-steps">
        {PHASES.map(([id, label], i) => (
          <span key={id} className={`run-step ${i < current ? 'done' : i === current ? 'active' : ''}`}>
            <span className="run-dot" aria-hidden="true" />
            {label}
          </span>
        ))}
      </div>
      <div className="run-bar" aria-hidden="true">
        <div className={`run-fill ${pct === null ? 'indeterminate' : ''}`} style={pct === null ? undefined : { width: `${pct}%` }} />
      </div>
      <div className="small muted row spread">
        <span>
          {PHASES[current][1]}
          {p.total > 0 ? `: ${p.done} of ${p.total}` : '…'}
        </span>
        <span>
          {c.fetched || 0} fetched · {c.eligible || 0} eligible · {c.held || 0} on hold · {(c.excluded_sensitive || 0) + (c.excluded_not_relevant || 0)} excluded
        </span>
      </div>
      <p className="tiny muted">The search runs on the server. You can leave this page; it continues in the background.</p>
    </div>
  );
}
