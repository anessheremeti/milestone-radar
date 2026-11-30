import { ELIGIBLE_EVENTS } from '../../../../shared/constants/index.js';
import { Button, ErrorNote, Notice } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { eventLabel } from '../../utils/format.js';
import { viewerTimeZone } from '../analytics/model.js';
import { Legend, TrendChart } from '../analytics/TrendChart.jsx';

const PIPELINE = [
  ['Search', 'Approved phrases on an authorised source'],
  ['Normalise', 'Keep the minimum fields. Profiles are dropped'],
  ['Language', 'English only for now'],
  ['Safety gate', 'Sensitive content is excluded and discarded', true],
  ['Classify', 'AI labels the event, with schema validation'],
  ['Score', 'Transparent relevance, eligible posts only'],
  ['Human review', 'A person decides. Drafts are never sent'],
];

function Stat({ label, value, note, color }) {
  return (
    <div className="card stat">
      <div className="stat-label">
        <span className="stat-dot" style={{ background: color }} aria-hidden="true" />
        {label}
      </div>
      <div className="stat-value">{value ?? '—'}</div>
      {note && <div className="stat-note">{note}</div>}
    </div>
  );
}

export function Overview({ onNavigate }) {
  const { data, error, loading } = useAsync(() => api.overview(), []);
  const s = data?.stats;
  const excluded = s ? s.excluded_sensitive + s.excluded_not_relevant : null;
  const byCat = s?.eligible_by_category || {};
  const max = Math.max(1, ...Object.values(byCat));
  // Independent request: the totals render even if the trend is slow or fails.
  const trend = useAsync(() => api.analytics({ days: 14, interval: 'day', tz: viewerTimeZone() }), []);

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p>What the discovery pipeline has processed. Excluded content is counted but never stored or shown.</p>
        </div>
        <div className="row">
          <Button onClick={() => onNavigate('discovery')}>New discovery run</Button>
          <Button className="primary" onClick={() => onNavigate('review')}>
            Open review queue
          </Button>
        </div>
      </div>

      <ErrorNote error={error} />

      <div className="grid cols-5" aria-busy={loading}>
        <Stat label="Total processed" value={s?.processed} note={s ? `${s.sessions} discovery run${s.sessions === 1 ? '' : 's'}` : ' '} color="var(--ink-3)" />
        <Stat label="Eligible for review" value={s?.eligible} note="Passed every safety check" color="var(--ok)" />
        <Stat label="On hold" value={s?.on_hold} note="Ambiguous. Needs human judgement" color="var(--hold)" />
        <Stat label="Excluded" value={excluded} note={s ? `${s.excluded_sensitive} sensitive · ${s.excluded_not_relevant} not relevant` : ' '} color="var(--excl)" />
        <Stat label="Reviewed" value={s?.reviewed} note="Decided by a person" color="var(--info)" />
      </div>

      <section className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <div>
            <h2>Last 14 days</h2>
            <p>New posts assessed per day, by outcome</p>
          </div>
          <Button className="sm" onClick={() => onNavigate('analytics')}>
            Trends and phrase stats
          </Button>
        </div>
        <div className="card-pad stack">
          <ErrorNote error={trend.error} />
          <Legend />
          {trend.data ? <TrendChart buckets={trend.data.buckets} interval="day" height={180} label="Pipeline outcomes per day, last 14 days" /> : <div style={{ height: 180 }} />}
        </div>
      </section>

      <div className="grid cols-2" style={{ marginTop: 16 }}>
        <section className="card">
          <div className="card-head">
            <div>
              <h2>Eligible candidates by life event</h2>
              <p>Candidates currently in the review queue</p>
            </div>
          </div>
          <div className="bars" role="table" aria-label="Eligible candidates by life event">
            {ELIGIBLE_EVENTS.map((cat) => {
              const n = byCat[cat] || 0;
              return (
                <div className="bar-row" role="row" key={cat} title={`${eventLabel(cat)}: ${n} candidate${n === 1 ? '' : 's'}`}>
                  <span role="cell">{eventLabel(cat)}</span>
                  <div className="bar-track" role="presentation">
                    <div className="bar-fill" style={{ width: `${(n / max) * 100}%` }} />
                  </div>
                  <span role="cell" className="num" style={{ textAlign: 'right', fontWeight: 650 }}>
                    {n}
                  </span>
                </div>
              );
            })}
          </div>
        </section>

        <section className="card card-pad stack">
          <h2>How safety works</h2>
          <Notice kind="ok">
            <b>Safety is a gate, not a score.</b> Deterministic rules run before and after the AI, and the most restrictive decision always wins. A high relevance score can never override an exclusion.
          </Notice>
          <Notice kind="info">
            Bereavement, illness, mental health, divorce, financial hardship and debt are <b>never</b> treated as opportunities. The content is discarded immediately and only a one-way hash is kept so it isn't processed again.
          </Notice>
          <Notice kind="warn">
            A relevance score orders the review queue. It is <b>not</b> evidence that anyone needs insurance.
          </Notice>
        </section>
      </div>

      <section className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <h2>Pipeline</h2>
          <span className="muted small">Each run follows these steps in order</span>
        </div>
        <div className="steps">
          {PIPELINE.map(([title, text, gate], i) => (
            <div className={`step ${gate ? 'gate' : ''}`} key={title}>
              <div className="step-n">STEP {String(i + 1).padStart(2, '0')}</div>
              <h3>{title}</h3>
              <p>{text}</p>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
