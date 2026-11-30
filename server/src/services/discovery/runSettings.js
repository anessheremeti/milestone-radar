// Effective settings and caps for a discovery run — shared by manual runs and scheduled runs
// so both obey exactly the same limits.

export function effectiveRunSettings(config, settings) {
  let cap = settings.search.maxResultsPerRun;
  let effective = settings;
  if (config.live.testMode) {
    // Technical test against real data: small runs, everything expires within 24h.
    cap = Math.min(cap, config.live.testMaxResults);
    effective = { ...settings, retention: { ...settings.retention, candidateDays: 1, holdDays: 1, suppressionDays: 1 } };
  }
  return { settings: effective, cap };
}
