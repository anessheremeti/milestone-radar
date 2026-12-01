import { useEffect, useState } from 'react';
import { ClassificationPill, Empty, ErrorNote, ReviewPill, SourceTag, SyntheticPill } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { eventLabel, relTime } from '../../utils/format.js';
import { CandidateDetail } from './CandidateDetail.jsx';
import { EMPTY_FILTERS, QueueFilters, activeFilterCount, readFiltersFromUrl, writeFiltersToUrl } from './QueueFilters.jsx';

const FILTERS = [
  { id: 'eligible', label: 'Eligible', q: { classification: 'ALLOW_REVIEW', status: 'pending' } },
  { id: 'hold', label: 'On hold', q: { classification: 'HOLD', status: 'pending' } },
  { id: 'approved', label: 'Approved', q: { status: 'approved' } },
  { id: 'closed', label: 'Rejected', q: { status: 'rejected' } },
  { id: 'all', label: 'All', q: {} },
];

const initialTab = () => {
  const t = new URLSearchParams(window.location.hash.split('?')[1] || '').get('tab');
  return FILTERS.some((x) => x.id === t) ? t : 'eligible';
};

export function ReviewQueue({ user, status }) {
  const [filter, setFilter] = useState(initialTab);
  const [filters, setFilters] = useState(readFiltersFromUrl);
  const [selected, setSelected] = useState(null);
  const f = FILTERS.find((x) => x.id === filter);
  const invalidDates = filters.from && filters.to && filters.from > filters.to;
  const query = { ...f.q, ...filters };
  const queryKey = JSON.stringify(query);

  useEffect(() => writeFiltersToUrl(filters, filter), [filters, filter]);

  // { signal } lets useAsync cancel an outdated request when the tab or filters change quickly.
  const list = useAsync(({ signal }) => (invalidDates ? Promise.resolve({ items: [] }) : api.candidates(query, { signal })), [queryKey]);
  const facets = useAsync(({ signal }) => (invalidDates ? Promise.resolve(null) : api.candidateFacets(f.q, { signal })), [filter, invalidDates]);
  const items = list.data?.items || [];
  const filtered = activeFilterCount(filters) > 0;

  const changeFilters = (next) => {
    setFilters(next);
    setSelected(null);
  };

  // Keep the reviewer on the candidate they are working on, even if a decision moves it out of
  // the current filter. Only auto-select when nothing is selected.
  useEffect(() => {
    if (!selected && items.length) setSelected(items[0].id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list.data]);

  const changeFilter = (id) => {
    setFilter(id);
    setSelected(null);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Review queue</h1>
          <p>Each candidate passed the safety gate. Check the context and decide. Approving a candidate is not permission to contact anyone.</p>
        </div>
        <div className="tabs" role="tablist">
          {FILTERS.map((x) => (
            <button key={x.id} role="tab" aria-selected={filter === x.id} className={`tab ${filter === x.id ? 'active' : ''}`} onClick={() => changeFilter(x.id)}>
              {x.label}
              {filter === x.id && list.data && <span className="n">{items.length}</span>}
            </button>
          ))}
        </div>
      </div>
      <QueueFilters filters={filters} onChange={changeFilters} facets={facets.data} />
      <ErrorNote error={list.error} />

      <div className="review">
        <div className="queue" aria-busy={list.loading}>
          {!list.loading && list.data && (
            <p className="small muted" aria-live="polite">
              {items.length} candidate{items.length === 1 ? '' : 's'}
              {filtered ? ' match your filters' : ''}
              {list.data.truncated ? ` (showing the first ${list.data.limit})` : ''}
            </p>
          )}
          {list.loading && [1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 120 }} />)}
          {!list.loading && items.length === 0 && (
            <div className="card">
              {filtered ? (
                <Empty title="No candidates match these filters">
                  <button className="btn sm" onClick={() => changeFilters({ ...EMPTY_FILTERS, sort: filters.sort })}>
                    Clear filters
                  </button>
                </Empty>
              ) : (
                <Empty title="Nothing here">Run a discovery search, or pick another tab.</Empty>
              )}
            </div>
          )}
          {items.map((c) => (
            <button key={c.id} className={`lead ${selected === c.id ? 'active' : ''}`} onClick={() => setSelected(c.id)}>
              <div className="lead-top">
                <SourceTag source={c.source} />
                {c.is_synthetic && <SyntheticPill />}
                <span className={`score ${c.assessment?.relevance_score == null ? 'none' : ''}`} title="Relevance score (0–100)">
                  {c.assessment?.relevance_score ?? 'n/a'}
                </span>
              </div>
              <div className="lead-excerpt">{c.excerpt}</div>
              <div className="lead-meta">
                {c.assessment ? (
                  <>
                    <span className="pill info">{eventLabel(c.assessment.event_category)}</span>
                    <ClassificationPill value={c.assessment.classification} />
                  </>
                ) : (
                  <span className="pill hold">Assessment missing</span>
                )}
                <ReviewPill value={c.review_status} />
                <span className="tiny muted" style={{ marginLeft: 'auto' }}>
                  posted {relTime(c.post_created_at)}
                </span>
              </div>
            </button>
          ))}
        </div>

        <div>
          {selected ? (
            <CandidateDetail key={selected} id={selected} user={user} draftingDisabled={Boolean(status?.liveSource?.testMode && !status?.liveSource?.draftingEnabled)} onChanged={list.reload} />
          ) : (
            <div className="card">
              <Empty title="Select a candidate">Details, the AI assessment and the message assistant appear here.</Empty>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
