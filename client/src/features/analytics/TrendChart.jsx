import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { OUTCOME_SERIES, fmtInt, niceTicks, periodLabel, shortDate } from './model.js';

const M = { top: 10, right: 8, bottom: 26, left: 40 }; // bottom = x-axis band, included in the height
const BAR_MAX = 24;
const GAP = 2; // surface gap between stacked segments
const LABEL_SPACING = 64; // min px between x-axis labels

function useWidth() {
  const ref = useRef(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([e]) => setWidth(Math.floor(e.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** Rect with rounded top corners only: the data end is rounded, the baseline end stays square. */
function topRoundedRect(x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h}V${y + rr}Q${x},${y} ${x + rr},${y}H${x + w - rr}Q${x + w},${y} ${x + w},${y + rr}V${y + h}Z`;
}

// Only the first bucket (clipped week) and the last one (today / this week) can be incomplete.
const partialNote = (i, n, interval) => (i === n - 1 ? (interval === 'week' ? 'this week, in progress' : 'today, in progress') : 'partial week');

export function Legend() {
  return (
    <ul className="legend" aria-label="Legend">
      {OUTCOME_SERIES.map((s) => (
        <li key={s.key}>
          <span className="legend-swatch" style={{ background: s.color }} aria-hidden="true" />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Stacked columns of pipeline outcomes per day or week.
 * Hover or arrow keys show every series for that period; the table view carries the same values.
 */
export function TrendChart({ buckets, interval, height = 240, label }) {
  const [wrapRef, width] = useWidth();
  const [active, setActive] = useState(null);
  const n = buckets.length;
  useEffect(() => setActive(null), [buckets]);

  const plotW = Math.max(0, width - M.left - M.right);
  const plotH = height - M.top - M.bottom;
  const totals = buckets.map((b) => OUTCOME_SERIES.reduce((s, x) => s + x.value(b), 0));
  const ticks = niceTicks(Math.max(0, ...totals));
  const yMax = ticks.at(-1);
  const y = (v) => M.top + plotH - (v / yMax) * plotH;
  const band = n ? plotW / n : 0;
  const barW = Math.max(1, Math.min(BAR_MAX, band * 0.64));
  const cx = (i) => M.left + band * i + band / 2;
  const labelStep = Math.max(1, Math.ceil(LABEL_SPACING / Math.max(band, 1)));
  const empty = totals.every((t) => t === 0);

  const onKeyDown = (e) => {
    const map = { ArrowLeft: -1, ArrowRight: 1 };
    if (e.key in map) setActive((a) => Math.min(n - 1, Math.max(0, (a ?? n - 1) + (a == null ? 0 : map[e.key]))));
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(n - 1);
    else if (e.key === 'Escape') setActive(null);
    else return;
    e.preventDefault();
  };

  const a = active != null ? buckets[active] : null;
  const tipLeft = active != null ? Math.min(Math.max(cx(active), 110), Math.max(110, width - 110)) : 0;

  return (
    <div
      ref={wrapRef}
      className="trend"
      style={{ height }}
      tabIndex={0}
      role="group"
      aria-label={`${label}. Use the left and right arrow keys to read each ${interval === 'week' ? 'week' : 'day'}.`}
      onKeyDown={onKeyDown}
      onFocus={() => setActive((x) => x ?? n - 1)}
      onBlur={() => setActive(null)}
      onPointerLeave={() => setActive(null)}
    >
      {width > 0 && (
        <svg width={width} height={height} aria-hidden="true">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.left} x2={width - M.right} y1={y(t)} y2={y(t)} className="grid-line" />
              <text x={M.left - 8} y={y(t)} dy="0.32em" textAnchor="end" className="axis-text">
                {fmtInt(t)}
              </text>
            </g>
          ))}

          {active != null && <rect x={M.left + band * active} y={M.top} width={band} height={plotH} className="hover-band" />}

          {buckets.map((b, i) => {
            let cum = 0;
            const segs = [];
            const visible = OUTCOME_SERIES.filter((s) => s.value(b) > 0);
            visible.forEach((s, si) => {
              const v = s.value(b);
              const bottom = y(cum);
              cum += v;
              const top = y(cum);
              const isTop = si === visible.length - 1;
              // The gap separates segments; skip it when it would swallow a very small segment.
              const gap = si > 0 && bottom - top > GAP + 1 ? GAP : 0;
              const x = cx(i) - barW / 2;
              const h = Math.max(1, bottom - top - gap);
              segs.push(
                isTop ? (
                  <path key={s.key} d={topRoundedRect(x, bottom - gap - h, barW, h, 4)} fill={s.color} />
                ) : (
                  <rect key={s.key} x={x} y={bottom - gap - h} width={barW} height={h} fill={s.color} />
                ),
              );
            });
            return (
              <g key={b.start} className={b.complete ? undefined : 'partial'}>
                {segs}
              </g>
            );
          })}

          <line x1={M.left} x2={width - M.right} y1={y(0)} y2={y(0)} className="axis-line" />
          {buckets.map((b, i) =>
            (n - 1 - i) % labelStep === 0 ? (
              <text key={b.start} x={cx(i)} y={height - 8} textAnchor={cx(i) < M.left + 24 ? 'start' : cx(i) > width - 24 ? 'end' : 'middle'} className="axis-text">
                {shortDate(b.start)}
              </text>
            ) : null,
          )}

          {/* Hit targets: the whole column band, much larger than the painted bar. */}
          {buckets.map((b, i) => (
            <rect key={b.start} x={M.left + band * i} y={M.top} width={band} height={plotH} fill="transparent" onPointerEnter={() => setActive(i)} onPointerMove={() => setActive(i)} />
          ))}
        </svg>
      )}

      {empty && width > 0 && <div className="trend-empty">No discovery runs in this period</div>}

      {a && (
        <div className="tooltip" style={{ left: tipLeft }} role="presentation">
          <div className="tooltip-head">
            {periodLabel(a, interval, { year: true })}
            {!a.complete && <span className="muted"> · {partialNote(active, n, interval)}</span>}
          </div>
          <div className="tooltip-total">
            <b>{fmtInt(a.processed)}</b> new posts assessed · {fmtInt(a.runs)} run{a.runs === 1 ? '' : 's'}
          </div>
          {OUTCOME_SERIES.map((s) => (
            <div key={s.key}>
              <div className="tooltip-row">
                <span className="line-key" style={{ background: s.color }} aria-hidden="true" />
                <b>{fmtInt(s.value(a))}</b>
                <span className="muted">{s.label}</span>
              </div>
              {s.key === 'excluded' && s.value(a) > 0 && (
                <div className="tooltip-sub muted tiny">
                  {fmtInt(a.excluded_sensitive)} sensitive · {fmtInt(a.excluded_not_relevant)} not relevant
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="sr-only" aria-live="polite">
        {a ? `${periodLabel(a, interval, { year: true })}: ${OUTCOME_SERIES.map((s) => `${s.value(a)} ${s.label}`).join(', ')}.` : ''}
      </div>
    </div>
  );
}

/** Table twin of the chart: every value, no hovering required. */
export function TrendTable({ buckets, interval }) {
  return (
    <div className="table-scroll">
      <table className="table compact">
        <thead>
          <tr>
            <th scope="col">{interval === 'week' ? 'Week' : 'Day'}</th>
            <th scope="col" className="r">Runs</th>
            <th scope="col" className="r">Assessed</th>
            <th scope="col" className="r">Eligible</th>
            <th scope="col" className="r">On hold</th>
            <th scope="col" className="r">Excl. sensitive</th>
            <th scope="col" className="r">Excl. not relevant</th>
            <th scope="col" className="r">Not English</th>
          </tr>
        </thead>
        <tbody>
          {[...buckets].reverse().map((b) => (
            <tr key={b.start}>
              <th scope="row">
                {periodLabel(b, interval, { year: true })}
                {!b.complete && <span className="muted tiny"> (partial)</span>}
              </th>
              {['runs', 'processed', 'eligible', 'held', 'excluded_sensitive', 'excluded_not_relevant', 'filtered_language'].map((k) => (
                <td key={k} className="num r">
                  {fmtInt(b[k])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
