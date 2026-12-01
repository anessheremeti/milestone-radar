import { useId, useState } from 'react';
import { ELIGIBLE_EVENTS } from '../../../../shared/constants/index.js';
import { eventLabel } from '../../utils/format.js';

export const EMPTY_FILTERS = { source: '', category: '', language: '', from: '', to: '', minScore: '', sort: 'score' };
const FILTER_KEYS = Object.keys(EMPTY_FILTERS);

const SOURCE_LABELS = { bluesky: 'Bluesky', synthetic: 'Synthetic' };
const LANGUAGE_LABELS = { en: 'English' };
const SCORE_OPTIONS = [
  ['', 'Any score'],
  ['50', '50+'],
  ['70', '70+'],
  ['85', '85+'],
];
const SORT_OPTIONS = [
  ['score', 'Highest score'],
  ['newest', 'Newest posts'],
  ['oldest', 'Oldest posts'],
];

/** Filters live in the URL (#/review?category=marriage…) so Back, refresh and shared links keep them. */
export function readFiltersFromUrl() {
  const qs = new URLSearchParams(window.location.hash.split('?')[1] || '');
  const out = { ...EMPTY_FILTERS };
  for (const k of FILTER_KEYS) if (qs.get(k)) out[k] = qs.get(k);
  return out;
}

export function writeFiltersToUrl(filters, tab) {
  const qs = new URLSearchParams();
  if (tab && tab !== 'eligible') qs.set('tab', tab);
  for (const k of FILTER_KEYS) if (filters[k] && !(k === 'sort' && filters[k] === 'score')) qs.set(k, filters[k]);
  const next = `#/review${qs.toString() ? `?${qs}` : ''}`;
  if (window.location.hash !== next) window.history.replaceState(null, '', next);
}

export const activeFilterCount = (f) => FILTER_KEYS.filter((k) => k !== 'sort' && f[k]).length;

/** Options = known values ∪ values present in the data, each with its count. */
function options(known, counts = {}, labels = {}) {
  const keys = [...new Set([...known, ...Object.keys(counts)])];
  return keys.map((k) => ({ value: k, label: `${labels[k] || k} (${counts[k] || 0})`, empty: !counts[k] }));
}

export function QueueFilters({ filters, onChange, facets }) {
  const set = (key, value) => onChange({ ...filters, [key]: value });
  const dateError = filters.from && filters.to && filters.from > filters.to;
  const count = activeFilterCount(filters);
  // Only matters on narrow screens: the fields fold behind a toggle there (see .filter-bar in styles.css).
  const [open, setOpen] = useState(false);
  const fieldsId = useId();

  return (
    <div className="card filter-bar" role="search" aria-label="Filter the review queue">
      <div className="filter-head">
        <button type="button" className="btn sm" aria-expanded={open} aria-controls={fieldsId} onClick={() => setOpen((o) => !o)}>
          Filters{count ? ` (${count})` : ''}
          <span aria-hidden="true" className={`chevron ${open ? 'up' : ''}`}>▾</span>
        </button>
        {count > 0 && (
          <button type="button" className="btn sm ghost" onClick={() => onChange({ ...EMPTY_FILTERS, sort: filters.sort })}>
            Clear
          </button>
        )}
      </div>
      <div id={fieldsId} className={`filter-body ${open ? 'open' : ''}`}>
        <div className="filter-fields">
          <label className="label">
            Source
            <select className="select" value={filters.source} onChange={(e) => set('source', e.target.value)}>
              <option value="">All sources</option>
              {options(['bluesky', 'synthetic'], facets?.sources, SOURCE_LABELS).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="label">
            Topic
            <select className="select" value={filters.category} onChange={(e) => set('category', e.target.value)}>
              <option value="">All topics</option>
              {options([...ELIGIBLE_EVENTS, 'not_relevant'], facets?.categories, Object.fromEntries([...ELIGIBLE_EVENTS, 'not_relevant'].map((c) => [c, eventLabel(c)]))).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="label">
            Language
            <select className="select" value={filters.language} onChange={(e) => set('language', e.target.value)}>
              <option value="">All languages</option>
              {options(['en'], facets?.languages, LANGUAGE_LABELS).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </label>
          <label className="label">
            Posted from
            <input className="input" type="date" value={filters.from} max={filters.to || undefined} onChange={(e) => set('from', e.target.value)} aria-invalid={Boolean(dateError)} />
          </label>
          <label className="label">
            Posted to
            <input className="input" type="date" value={filters.to} min={filters.from || undefined} onChange={(e) => set('to', e.target.value)} aria-invalid={Boolean(dateError)} />
          </label>
          <label className="label">
            Min. score
            <select className="select" value={filters.minScore} onChange={(e) => set('minScore', e.target.value)}>
              {SCORE_OPTIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <label className="label">
            Sort by
            <select className="select" value={filters.sort} onChange={(e) => set('sort', e.target.value)}>
              {SORT_OPTIONS.map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="filter-actions">
          <button type="button" className="btn sm" disabled={count === 0} onClick={() => onChange({ ...EMPTY_FILTERS, sort: filters.sort })}>
            Clear filters{count ? ` (${count})` : ''}
          </button>
        </div>
      </div>
      {dateError && <p className="small filter-error">"Posted from" must not be after "Posted to".</p>}
    </div>
  );
}
