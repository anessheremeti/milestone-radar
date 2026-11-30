// Pure schedule arithmetic (no I/O), so it is easy to test.
// Times are interpreted in the server's local time zone; the API stores/returns UTC ISO strings.

export const FREQUENCY_MS = { daily: 86_400_000, weekly: 7 * 86_400_000 };
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Next occurrence strictly after `from`.
 * @param {{ frequency: 'daily'|'weekly', hour: number, weekday?: number|null }} s
 * @param {Date} from
 */
export function computeNextRun(s, from = new Date()) {
  const next = new Date(from);
  next.setHours(s.hour, 0, 0, 0);
  if (s.frequency === 'weekly') {
    const diff = (s.weekday - next.getDay() + 7) % 7;
    next.setDate(next.getDate() + diff);
    if (next <= from) next.setDate(next.getDate() + 7);
  } else if (next <= from) {
    next.setDate(next.getDate() + 1);
  }
  return next;
}

/**
 * Incremental window: only look at posts since the previous run (or one period back on the first
 * run). Avoids re-fetching the same posts every time.
 */
export function searchWindowStart(s, now = new Date()) {
  if (s.last_run_at) return new Date(s.last_run_at).toISOString();
  return new Date(now.getTime() - FREQUENCY_MS[s.frequency]).toISOString();
}

export function describeSchedule(s) {
  const hh = `${String(s.hour).padStart(2, '0')}:00`;
  return s.frequency === 'weekly' ? `Weekly on ${WEEKDAYS[s.weekday]} at ${hh}` : `Daily at ${hh}`;
}
