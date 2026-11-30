import { useMemo, useState } from 'react';
import { OUTCOME_SERIES, eligibleRate, fmtInt, fmtRate } from './model.js';

const excluded = (p) => p.excluded_sensitive + p.excluded_not_relevant;

const COLUMNS = [
  { key: 'phrase', label: 'Phrase', value: (p) => p.phrase, text: true },
  { key: 'runs', label: 'Runs', value: (p) => p.runs },
  { key: 'matched', label: 'Found', value: (p) => p.matched, hint: 'Posts the phrase returned, including ones already seen in earlier runs' },
  { key: 'processed', label: 'New', value: (p) => p.processed, hint: 'New posts assessed by the pipeline' },
  { key: 'mix', label: 'Outcome mix', sortable: false },
  { key: 'eligible', label: 'Eligible', value: (p) => p.eligible },
  { key: 'rate', label: 'Eligible rate', value: (p) => eligibleRate(p) ?? -1, hint: 'Eligible ÷ new posts assessed' },
  { key: 'excluded', label: 'Excluded', value: excluded },
  { key: 'trend', label: 'Eligible trend', sortable: false },
];

/** Thin part-to-whole bar of a phrase's outcomes. Name, amount and share are in the accessible label. */
function OutcomeMix({ p }) {
  const total = OUTCOME_SERIES.reduce((s, x) => s + x.value(p), 0);
  if (!total) return <span className="muted tiny">No new posts</span>;
  const desc = OUTCOME_SERIES.map((s) => `${s.label} ${s.value(p)} (${Math.round((s.value(p) / total) * 100)}%)`).join(', ');
  return (
    <div className="mix" role="img" aria-label={desc} title={desc}>
      {OUTCOME_SERIES.map((s) => (s.value(p) > 0 ? <span key={s.key} style={{ flexGrow: s.value(p), background: s.color }} /> : null))}
    </div>
  );
}

/** Eligible per period, de-emphasised line with the current period marked. */
function Sparkline({ values, w = 88, h = 24 }) {
  const max = Math.max(1, ...values);
  if (values.length < 2 || values.every((v) => v === 0)) return <span className="muted tiny">—</span>;
  const pts = values.map((v, i) => [2 + (i / (values.length - 1)) * (w - 4), h - 3 - (v / max) * (h - 6)]);
  const [lx, ly] = pts.at(-1);
  return (
    <svg width={w} height={h} className="spark" aria-hidden="true">
      <polyline points={pts.map((p) => p.join(',')).join(' ')} />
      <circle cx={lx} cy={ly} r="3" />
    </svg>
  );
}

export function PhraseTable({ phrases }) {
  const [sort, setSort] = useState({ key: 'eligible', dir: 'desc' });
  const rows = useMemo(() => {
    const col = COLUMNS.find((c) => c.key === sort.key);
    const sign = sort.dir === 'asc' ? 1 : -1;
    return [...phrases].sort((a, b) => {
      const va = col.value(a);
      const vb = col.value(b);
      const c = col.text ? String(va).localeCompare(String(vb)) : va - vb;
      return sign * c || a.phrase.localeCompare(b.phrase);
    });
  }, [phrases, sort]);

  const toggle = (col) =>
    setSort((s) => (s.key === col.key ? { key: col.key, dir: s.dir === 'asc' ? 'desc' : 'asc' } : { key: col.key, dir: col.text ? 'asc' : 'desc' }));

  return (
    <div className="table-scroll">
      <table className="table compact phrase-table">
        <thead>
          <tr>
            {COLUMNS.map((c) => {
              const sorted = sort.key === c.key;
              return (
                <th key={c.key} scope="col" className={c.text || c.sortable === false ? undefined : 'r'} aria-sort={sorted ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined} title={c.hint}>
                  {c.sortable === false ? (
                    c.label
                  ) : (
                    <button type="button" className={`th-sort ${sorted ? 'on' : ''}`} onClick={() => toggle(c)}>
                      {c.label}
                      <span aria-hidden="true">{sorted ? (sort.dir === 'asc' ? '↑' : '↓') : '↕'}</span>
                    </button>
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.phrase}>
              <th scope="row" className="phrase-cell">
                <span className="mono">{p.phrase}</span>
              </th>
              <td className="num r">{fmtInt(p.runs)}</td>
              <td className="num r">{fmtInt(p.matched)}</td>
              <td className="num r">{fmtInt(p.processed)}</td>
              <td>
                <OutcomeMix p={p} />
              </td>
              <td className="num r strong">{fmtInt(p.eligible)}</td>
              <td className="num r">{fmtRate(eligibleRate(p))}</td>
              <td className="num r">
                {fmtInt(excluded(p))}
                {p.excluded_sensitive > 0 && <div className="tiny muted">{fmtInt(p.excluded_sensitive)} sensitive</div>}
              </td>
              <td>
                <Sparkline values={p.trend} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
