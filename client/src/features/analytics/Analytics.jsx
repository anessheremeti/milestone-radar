import { useEffect, useState } from 'react';
import { Button, Empty, ErrorNote, Notice } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { INTERVALS, RANGE_PRESETS, delta, eligibleRate, fmtInt, fmtRate, readAnalyticsUrl, viewerTimeZone, writeAnalyticsUrl } from './model.js';
import { PhraseTable } from './PhraseTable.jsx';
import { Legend, TrendChart, TrendTable } from './TrendChart.jsx';

/** upGood: true → up is green, false → up is red, undefined → neutral. */
function Kpi({ label, value, change, upGood, period, extra }) {
  const tone = !change || change.direction === 0 || upGood === undefined ? 'flat' : (change.direction > 0) === upGood ? 'good' : 'bad';
  return (
    <div className="card stat">
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      <div className="stat-note">
        {change ? (
          <>
            <span className={`delta ${tone}`}>
              <span aria-hidden="true">{change.direction > 0 ? '▲' : change.direction < 0 ? '▼' : '•'}</span> {change.text}
            </span>{' '}
            vs previous {period}
          </>
        ) : (
          `No data for the previous ${period}`
        )}
        {extra && <div>{extra}</div>}
      </div>
    </div>
  );
}

function Segmented({ label, options, value, onChange }) {
  return (
    <div className="tabs" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={`tab ${value === o.value ? 'active' : ''}`} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Analytics({ onNavigate }) {
  const [filters, setFilters] = useState(readAnalyticsUrl);
  const [showTable, setShowTable] = useState(false);
  const { days, interval } = filters;
  useEffect(() => writeAnalyticsUrl(filters), [filters]);

  const { data, error, loading } = useAsync(() => api.analytics({ days, interval, tz: viewerTimeZone() }), [days, interval]);
  const t = data?.totals;
  const prev = data?.previous;
  const period = RANGE_PRESETS.find((p) => p.days === days)?.label || `${days} days`;
  const legacyRuns = data ? data.coverage.runs - data.coverage.runs_with_phrase_breakdown : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Analytics</h1>
          <p>How discovery output changes over time, and how well each search phrase performs. Counts only: excluded posts are counted here but never stored.</p>
        </div>
      </div>

      {/* One filter row, scoping everything below it. */}
      <div className="row filter-row">
        <Segmented label="Date range" value={days} onChange={(v) => setFilters((f) => ({ ...f, days: v }))} options={RANGE_PRESETS.map((p) => ({ value: p.days, label: p.label }))} />
        <Segmented label="Interval" value={interval} onChange={(v) => setFilters((f) => ({ ...f, interval: v }))} options={INTERVALS.map((i) => ({ value: i.id, label: i.label }))} />
        {data && <span className="muted small">Times in {data.tz}</span>}
      </div>

      <ErrorNote error={error} />

      {/* Refetch keeps the frame: the previous render stays, dimmed, until new data arrives. */}
      <div className={`stack analytics ${loading && data ? 'refreshing' : ''}`} aria-busy={loading} style={{ gap: 16 }}>
        <div className="grid cols-4">
          <Kpi label="Discovery runs" value={fmtInt(t?.runs)} change={t && delta(t.runs, prev.runs)} period={period} extra={t?.failed_runs ? `${t.failed_runs} failed` : null} />
          <Kpi label="New posts assessed" value={fmtInt(t?.processed)} change={t && delta(t.processed, prev.processed)} period={period} />
          <Kpi label="Eligible for review" value={fmtInt(t?.eligible)} change={t && delta(t.eligible, prev.eligible)} upGood period={period} />
          <Kpi label="Eligible rate" value={t ? fmtRate(eligibleRate(t)) : '—'} change={t && delta(eligibleRate(t), eligibleRate(prev), 'rate')} upGood period={period} />
        </div>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>Pipeline outcomes per {interval === 'week' ? 'week' : 'day'}</h2>
              <p>New posts assessed, by outcome. Runs are counted on the day they started.</p>
            </div>
            <Button className="sm" onClick={() => setShowTable((s) => !s)} aria-expanded={showTable}>
              {showTable ? 'Hide table' : 'Show as table'}
            </Button>
          </div>
          <div className="card-pad stack">
            <Legend />
            {data ? <TrendChart buckets={data.buckets} interval={interval} label={`Pipeline outcomes per ${interval}, ${data.range.from} to ${data.range.to}`} /> : <div style={{ height: 240 }} />}
            {data && showTable && <TrendTable buckets={data.buckets} interval={interval} />}
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>Search phrases</h2>
              <p>A post found by several phrases counts toward each, so rows can add up to more than the totals.</p>
            </div>
          </div>
          {legacyRuns > 0 && (
            <div className="card-pad" style={{ paddingBottom: 0 }}>
              <Notice kind="info">
                {legacyRuns} run{legacyRuns === 1 ? ' was' : 's were'} recorded before per-phrase tracking. {legacyRuns === 1 ? 'It is' : 'They are'} included in the totals and chart above, but not in this table.
              </Notice>
            </div>
          )}
          {data && data.phrases.length === 0 ? (
            <Empty title="No phrase data in this period">
              Run discovery to see how each phrase performs.{' '}
              <button type="button" className="link-btn" onClick={() => onNavigate('discovery')}>
                Go to Discovery
              </button>
            </Empty>
          ) : (
            data && <PhraseTable phrases={data.phrases} />
          )}
          {data && data.phrase_count > data.phrases.length && (
            <p className="card-pad small muted">
              Showing the top {data.phrases.length} of {data.phrase_count} phrases, ranked by eligible posts.
            </p>
          )}
        </section>
      </div>
    </>
  );
}
