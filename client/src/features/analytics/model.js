// Presentation model for analytics: series definitions, derived rates and date labels.
// The API returns raw counts only; every ratio is derived here so all views agree.

// Stack order, bottom → top. Colours were run through the dataviz palette validator (light surface):
// adjacent pairs pass the colour-vision-deficiency check; amber is below 3:1 contrast,
// so every value is also in the legend, tooltip and table view.
export const OUTCOME_SERIES = [
  { key: 'eligible', label: 'Eligible for review', color: '#15803d', value: (b) => b.eligible },
  { key: 'held', label: 'On hold', color: '#e0a100', value: (b) => b.held },
  { key: 'excluded', label: 'Excluded', color: '#c2410c', value: (b) => b.excluded_sensitive + b.excluded_not_relevant },
  { key: 'filtered_language', label: 'Not English', color: '#2563eb', value: (b) => b.filtered_language },
];

export const RANGE_PRESETS = [
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '12 months' },
];
export const INTERVALS = [
  { id: 'day', label: 'Daily' },
  { id: 'week', label: 'Weekly' },
];

export const viewerTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

/** eligible ÷ new posts assessed. null when nothing was assessed (not 0%: there is no rate). */
export const eligibleRate = (c) => (c.processed > 0 ? c.eligible / c.processed : null);

const nf = new Intl.NumberFormat();
export const fmtInt = (n) => (n == null ? '—' : nf.format(n));
export const fmtRate = (r) => (r == null ? '—' : `${(r * 100).toFixed(r < 0.1 && r > 0 ? 1 : 0)}%`);

// Keys are local calendar dates already ("YYYY-MM-DD"), so format them in UTC to avoid shifting.
const dayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayYearFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const asDate = (key) => new Date(`${key}T00:00:00Z`);
export const shortDate = (key) => dayFmt.format(asDate(key));

/** "Nov 29" for a day, "Nov 23 – Nov 29" for a week. */
export function periodLabel(b, interval, { year = false } = {}) {
  const f = year ? dayYearFmt : dayFmt;
  return interval === 'week' && b.start !== b.end ? `${dayFmt.format(asDate(b.start))} – ${f.format(asDate(b.end))}` : f.format(asDate(b.start));
}

/**
 * Change vs the previous period. `kind: 'count'` → relative %, `kind: 'rate'` → percentage points.
 * Returns null when there is nothing meaningful to compare against.
 */
export function delta(current, previous, kind = 'count') {
  if (current == null || previous == null) return null;
  if (kind === 'rate') {
    const pp = (current - previous) * 100;
    return { direction: Math.sign(Math.round(pp * 10)), text: `${pp >= 0 ? '+' : '−'}${Math.abs(pp).toFixed(1)} pp` };
  }
  if (previous === 0) return current === 0 ? { direction: 0, text: 'No change' } : null;
  const pct = ((current - previous) / previous) * 100;
  const r = Math.round(pct);
  return { direction: Math.sign(r), text: r === 0 ? 'No change' : `${r > 0 ? '+' : '−'}${Math.abs(r)}%` };
}

/** Round up to a 1/2/5 × 10ⁿ step so axis ticks are clean numbers. */
export function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw));
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  return ticks;
}

export function readAnalyticsUrl() {
  const qs = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const days = Number(qs.get('days'));
  return {
    days: RANGE_PRESETS.some((p) => p.days === days) ? days : 30,
    interval: INTERVALS.some((i) => i.id === qs.get('interval')) ? qs.get('interval') : 'day',
  };
}

/** Filters live in the URL (#/analytics?days=90&interval=week) so refresh and shared links keep them. */
export function writeAnalyticsUrl({ days, interval }) {
  const qs = new URLSearchParams();
  if (days !== 30) qs.set('days', String(days));
  if (interval !== 'day') qs.set('interval', interval);
  const next = `#/analytics${qs.toString() ? `?${qs}` : ''}`;
  if (window.location.hash !== next) window.history.replaceState(null, '', next);
}
