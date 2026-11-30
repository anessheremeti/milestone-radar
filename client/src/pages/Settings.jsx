import { useEffect, useState } from 'react';
import { ELIGIBLE_EVENTS, ROLES } from '../../../shared/constants/index.js';
import { Button, ErrorNote, Notice, useToast } from '../components/ui.jsx';
import { useAsync } from '../hooks/useAsync.js';
import { api } from '../services/api.js';
import { dateTime, eventLabel, ROLE_LABELS } from '../utils/format.js';

const TABS = [
  ['ai', 'AI & scoring'],
  ['search', 'Search'],
  ['retention', 'Retention'],
  ['users', 'User roles'],
  ['integrations', 'Integration status'],
  ['privacy', 'Privacy & audit'],
];
const WEIGHT_LABELS = { confidence: 'Classification confidence', explicitness: 'Explicitness', offering_relevance: 'Offering relevance', context_sufficiency: 'Context sufficiency' };

function Slider({ label, value, onChange, disabled, min = 0, max = 1, step = 0.05, format = (v) => `${Math.round(v * 100)}%` }) {
  return (
    <label className="label">
      <span className="row spread">
        {label} <span className="num">{format(value)}</span>
      </span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} style={{ accentColor: 'var(--accent)' }} />
    </label>
  );
}

function NumberField({ label, hint, value, onChange, disabled, min, max }) {
  return (
    <label className="label">
      {label} {hint && <span className="hint">{hint}</span>}
      <input className="input" type="number" min={min} max={max} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))} />
    </label>
  );
}

export function Settings({ user, status }) {
  const toast = useToast();
  const isAdmin = user.role === ROLES.ADMIN;
  const [tab, setTab] = useState('ai');
  const loaded = useAsync(() => api.settings(), []);
  const [s, setS] = useState(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (loaded.data) setS(structuredClone(loaded.data));
  }, [loaded.data]);

  const set = (path, value) =>
    setS((prev) => {
      const next = structuredClone(prev);
      const keys = path.split('.');
      let o = next;
      keys.slice(0, -1).forEach((k) => (o = o[k]));
      o[keys.at(-1)] = value;
      return next;
    });

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const saved = await api.saveSettings(s);
      setS(saved);
      toast('Settings saved');
    } catch (e) {
      setError(e);
    } finally {
      setSaving(false);
    }
  }

  const editable = ['ai', 'search', 'retention'].includes(tab);
  const weightSum = s ? Object.values(s.scoring.weights).reduce((a, b) => a + b, 0) : 1;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p>{isAdmin ? 'Admins can change configuration. Every change is audited.' : 'Read-only view. Only admins can change settings.'}</p>
        </div>
        <div className="tabs" role="tablist">
          {TABS.filter(([id]) => isAdmin || !['users', 'privacy'].includes(id)).map(([id, label]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={`tab ${tab === id ? 'active' : ''}`} onClick={() => setTab(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <ErrorNote error={loaded.error || error} />
      {error?.details && (
        <ul className="small" style={{ color: 'var(--excl)' }}>
          {error.details.map((d) => (
            <li key={d.path}>
              {d.path}: {d.message}
            </li>
          ))}
        </ul>
      )}

      {s && tab === 'ai' && (
        <div className="grid cols-2">
          <section className="card card-pad stack">
            <h2>Relevance weights</h2>
            <p className="small muted">These are starting hypotheses. Weights are normalised to 100% when saved. Safety is never a weight: it runs as a gate before scoring.</p>
            {Object.keys(s.scoring.weights).map((k) => (
              <Slider key={k} label={WEIGHT_LABELS[k]} value={s.scoring.weights[k]} disabled={!isAdmin} onChange={(v) => set(`scoring.weights.${k}`, v)} format={(v) => `${Math.round((v / (weightSum || 1)) * 100)}%`} />
            ))}
            <div className="divider" />
            <Slider label="Minimum confidence for eligibility (below this → HOLD)" value={s.scoring.minConfidence} min={0.5} max={0.99} step={0.01} disabled={!isAdmin} onChange={(v) => set('scoring.minConfidence', v)} />
          </section>
          <section className="card card-pad stack">
            <h2>Relevance to approved offering</h2>
            <p className="small muted">How relevant each eligible life event is to AMANET's life-insurance information offering. Sensitive categories can't be configured here.</p>
            {ELIGIBLE_EVENTS.map((k) => (
              <Slider key={k} label={eventLabel(k)} value={s.scoring.offeringRelevance[k]} disabled={!isAdmin} onChange={(v) => set(`scoring.offeringRelevance.${k}`, v)} />
            ))}
            <div className="divider" />
            <h3>AI provider</h3>
            <p className="small">
              Classifier: <span className="mono">{status?.classifier}</span> · Provider: <b>{status?.ai.provider}</b>
              {status?.ai.keyConfigured != null && ` · key ${status.ai.keyConfigured ? 'configured (server-side)' : 'missing'}`}
            </p>
            {status?.ai.dataLeavesMachine && (
              <p className="tiny" style={{ color: 'var(--hold)' }}>Post text is sent to an external AI provider. For real data this needs a data processing agreement.</p>
            )}
            {status?.ai.provider === 'ollama' && <p className="tiny" style={{ color: 'var(--ok)' }}>Local model: post text never leaves this machine.</p>}
            <p className="tiny muted">The provider and API key are set in server environment variables and never reach the browser. Only post text is sent for classification. Drafting sends only the generic event category.</p>
          </section>
        </div>
      )}

      {s && tab === 'search' && (
        <section className="card card-pad stack" style={{ maxWidth: 720 }}>
          <h2>Search defaults</h2>
          <label className="label">
            Default phrases <span className="hint">One per line, up to 10</span>
            <textarea className="textarea" style={{ minHeight: 160 }} disabled={!isAdmin} value={s.search.defaultQueries.join('\n')} onChange={(e) => set('search.defaultQueries', e.target.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 10))} />
          </label>
          <NumberField label="Max results per run" hint="Hard cap 500" min={1} max={500} disabled={!isAdmin} value={s.search.maxResultsPerRun} onChange={(v) => set('search.maxResultsPerRun', v)} />
          <label className="label">
            Target market / jurisdiction <span className="hint">Set by compliance. Never inferred from posts.</span>
            <input className="input" disabled={!isAdmin} value={s.jurisdiction.market} maxLength={80} onChange={(e) => set('jurisdiction.market', e.target.value)} />
          </label>
          <label className="label">
            Brand signature
            <input className="input" disabled={!isAdmin} value={s.brand.senderSignature} maxLength={80} onChange={(e) => set('brand.senderSignature', e.target.value)} />
          </label>
          <Notice>Language is fixed to English for the MVP. The pipeline is built to support more languages later.</Notice>
        </section>
      )}

      {s && tab === 'retention' && (
        <section className="card card-pad stack" style={{ maxWidth: 720 }}>
          <h2>Data retention</h2>
          <p className="small muted">Expired data is purged automatically every hour. Excluded content is never stored, so it has nothing to retain.</p>
          <div className="grid cols-2">
            <NumberField label="Eligible candidates (days)" min={1} max={90} disabled={!isAdmin} value={s.retention.candidateDays} onChange={(v) => set('retention.candidateDays', v)} />
            <NumberField label="On-hold candidates (days)" min={1} max={30} disabled={!isAdmin} value={s.retention.holdDays} onChange={(v) => set('retention.holdDays', v)} />
            <NumberField label="Suppression hashes (days)" hint="Stops excluded posts being re-processed" min={1} max={365} disabled={!isAdmin} value={s.retention.suppressionDays} onChange={(v) => set('retention.suppressionDays', v)} />
            <NumberField label="Audit events (days)" min={30} max={3650} disabled={!isAdmin} value={s.retention.auditDays} onChange={(v) => set('retention.auditDays', v)} />
          </div>
          <Notice kind="warn">Retention periods must be approved by your data-protection officer. New periods apply to new candidates.</Notice>
        </section>
      )}

      {editable && isAdmin && s && (
        <div className="row" style={{ marginTop: 16 }}>
          <Button className="primary" loading={saving} onClick={save}>
            Save settings
          </Button>
          <Button onClick={() => setS(structuredClone(loaded.data))}>Discard changes</Button>
        </div>
      )}

      {tab === 'users' && isAdmin && <Users me={user} />}
      {tab === 'integrations' && <Integrations status={status} />}
      {tab === 'privacy' && isAdmin && <Privacy />}
    </>
  );
}

function Users({ me }) {
  const toast = useToast();
  const { data, error, reload } = useAsync(() => api.users(), []);
  return (
    <section className="card">
      <div className="card-head">
        <h2>User roles</h2>
        <span className="small muted">Admin: everything · Reviewer: discovery, review, drafts · Analyst: read-only</span>
      </div>
      <ErrorNote error={error} />
      <table className="table">
        <thead>
          <tr>
            <th>User</th>
            <th>Email</th>
            <th>Role</th>
          </tr>
        </thead>
        <tbody>
          {data?.items.map((u) => (
            <tr key={u.id}>
              <td>{u.display_name}</td>
              <td className="muted">{u.email}</td>
              <td>
                <select
                  className="select"
                  style={{ width: 200 }}
                  value={u.role}
                  disabled={u.id === me.id}
                  onChange={(e) => api.setRole(u.id, e.target.value).then(() => (toast('Role updated'), reload())).catch((err) => toast(err.message, 'error'))}
                >
                  {Object.values(ROLES).map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABELS[r]}
                    </option>
                  ))}
                </select>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Integrations({ status }) {
  if (!status) return null;
  const rows = [
    ['Data source', status.sourceProvider.label, status.sourceProvider.isSynthetic ? 'syn' : 'ok'],
    ['Live Bluesky access', status.liveSource.enabled && status.liveSource.approvalRecorded ? 'Enabled, approval recorded' : 'Locked (needs legal + platform approval)', status.liveSource.enabled ? 'ok' : 'hold'],
    ['Bluesky account', status.liveSource.accountConfigured ? 'App password configured (server-side)' : 'Not configured', status.liveSource.accountConfigured ? 'ok' : 'neutral'],
    ['AI provider', `${status.ai.provider} · ${status.ai.model}`, 'info'],
    ['Database', status.store === 'supabase' ? 'Supabase (PostgreSQL + RLS)' : 'In-memory (development only)', status.store === 'supabase' ? 'ok' : 'hold'],
    ['Authentication', status.authMode === 'supabase' ? 'Supabase Auth' : 'Demo accounts (development only)', status.authMode === 'supabase' ? 'ok' : 'hold'],
    ['Outbound messaging', 'Disabled. No send capability', 'ok'],
  ];
  return (
    <section className="card">
      <div className="card-head">
        <h2>Integration status</h2>
      </div>
      <table className="table">
        <tbody>
          {rows.map(([k, v, cls]) => (
            <tr key={k}>
              <td style={{ width: 240, fontWeight: 600 }}>{k}</td>
              <td>
                <span className={`pill ${cls}`}>{v}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function Privacy() {
  const toast = useToast();
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(null);
  const audit = useAsync(() => api.audit(), []);

  async function erase() {
    if (!window.confirm('Delete all stored data for this person and block them from future processing? This cannot be undone.')) return;
    setBusy('erase');
    try {
      const r = await api.erasure(ref);
      toast(`Erasure complete: ${r.deleted_candidates} candidate(s) deleted, future processing blocked.`);
      setRef('');
      audit.reload();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(null);
    }
  }
  async function purge() {
    setBusy('purge');
    try {
      const r = await api.purge();
      toast(`Purged ${r.candidates} candidates, ${r.suppressions} suppressions, ${r.audit_events} audit events`);
      audit.reload();
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid" style={{ gap: 16 }}>
      <div className="grid cols-2">
        <section className="card card-pad stack">
          <h2>Data-subject request (erasure or objection)</h2>
          <p className="small muted">Paste the person's Bluesky DID, an at:// URI or a bsky.app link. Their data is deleted, and a one-way hash is kept so they are never processed again.</p>
          <input className="input" placeholder="did:plc:… or https://bsky.app/profile/did:plc:…/post/…" value={ref} onChange={(e) => setRef(e.target.value)} />
          <div>
            <Button className="danger" loading={busy === 'erase'} disabled={ref.trim().length < 5} onClick={erase}>
              Erase and suppress
            </Button>
          </div>
        </section>
        <section className="card card-pad stack">
          <h2>Retention purge</h2>
          <p className="small muted">Runs automatically every hour. Use this to run it now, for example after shortening a retention period.</p>
          <div>
            <Button loading={busy === 'purge'} onClick={purge}>
              Run purge now
            </Button>
          </div>
        </section>
      </div>
      <section className="card">
        <div className="card-head">
          <h2>Audit log</h2>
          <span className="small muted">Append-only. Records actions, never content.</span>
        </div>
        <div style={{ maxHeight: 420, overflow: 'auto' }}>
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Action</th>
                <th>Entity</th>
                <th>Actor</th>
              </tr>
            </thead>
            <tbody>
              {audit.data?.items.map((e) => (
                <tr key={e.id}>
                  <td className="small">{dateTime(e.created_at)}</td>
                  <td className="mono">{e.action}</td>
                  <td className="small muted">{e.entity_type ? `${e.entity_type} ${String(e.entity_id || '').slice(0, 8)}` : '—'}</td>
                  <td className="small muted mono">{e.actor_id ? e.actor_id.slice(0, 8) : 'system'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
