// Calendar-date helpers for reporting. Pure, no I/O.
//
// Dates are handled as local calendar keys ("YYYY-MM-DD") in an explicit IANA time zone, so a run
// at 23:30 in Tirana lands on the same day the user saw it happen, whatever the server's zone is.
// Arithmetic on keys is done in UTC, where every day is exactly 24 h (no DST drift).

const DAY_MS = 86_400_000;

export const serverTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || tz.length === 0) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

// One formatter per zone. Bounded: only valid IANA names reach here (a few hundred at most).
const formatters = new Map();
function formatterFor(tz) {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    formatters.set(tz, f);
  }
  return f;
}

/** Local calendar date of an instant in `tz`, as "YYYY-MM-DD". */
export function localDateKey(instant, tz) {
  const parts = {};
  for (const p of formatterFor(tz).formatToParts(new Date(instant))) parts[p.type] = p.value;
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export const addDays = (key, n) => new Date(Date.parse(`${key}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** Monday of the ISO week containing `key`. */
export function isoWeekStart(key) {
  const dow = new Date(`${key}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(key, -((dow + 6) % 7));
}
