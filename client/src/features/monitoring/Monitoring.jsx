import { useEffect, useState } from 'react';
import { IconPlay, IconTrash } from '../../components/Icons.jsx';
import { Button, Empty, ErrorNote, Notice, useToast } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { api } from '../../services/api.js';
import { dateTime, relTime } from '../../utils/format.js';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const EMPTY = { name: '', search_config_id: '', frequency: 'daily', hour: 8, weekday: 1 };
const STATUS_CLS = { completed: 'ok', failed: 'excl' };

function untilLabel(iso) {
  if (!iso) return '—';
  const mins = Math.round((Date.parse(iso) - Date.now()) / 60000);
  if (mins <= 0) return 'due now';
  if (mins < 60) return `in ${mins} min`;
  if (mins < 1440) return `in ${Math.round(mins / 60)} h`;
  return `in ${Math.round(mins / 1440)} d`;
}

export function Monitoring({ user, onNavigate }) {
  const toast = useToast();
  const isAdmin = user.role === 'admin';
  const list = useAsync(() => api.schedules(), []);
  const configs = useAsync(() => api.searchConfigs(), []);
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(null);

  // Keep "next run" / "last run" fresh while the page is open.
  useEffect(() => {
    const t = setInterval(list.reload, 30_000);
    return () => clearInterval(t);
  }, [list.reload]);

  const items = list.data?.items || [];
  const activeCount = items.filter((s) => s.enabled).length;
  const maxActive = list.data?.maxActive ?? 5;
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const formError = !form.name.trim() ? 'Enter a name' : !form.search_config_id ? 'Choose a saved configuration' : null;

  async function act(key, fn, ok) {
    setBusy(key);
    try {
      const out = await fn();
      if (ok) toast(typeof ok === 'function' ? ok(out) : ok);
      await list.reload();
      return out;
    } catch (e) {
      toast(e.message, 'error');
      return null;
    } finally {
      setBusy(null);
    }
  }

  const create = () =>
    act(
      'create',
      () =>
        api.createSchedule({
          name: form.name.trim(),
          search_config_id: form.search_config_id,
          frequency: form.frequency,
          hour: Number(form.hour),
          ...(form.frequency === 'weekly' ? { weekday: Number(form.weekday) } : {}),
        }),
      (s) => `Schedule "${s.name}" created`,
    ).then((s) => s && setForm(EMPTY));

  const toggle = (s) => act(`toggle:${s.id}`, () => api.updateSchedule(s.id, { enabled: !s.enabled }), s.enabled ? `"${s.name}" paused` : `"${s.name}" activated`);
  const runNow = (s) =>
    act(`run:${s.id}`, () => api.runSchedule(s.id), (r) =>
      r.status === 'running'
        ? `"${s.name}" started. Follow its progress on the Discovery page.`
        : `Run complete: ${r.counts.eligible} eligible, ${r.counts.held} on hold, ${r.counts.duplicates + r.counts.suppressed} already seen`,
    );
  const remove = (s) => {
    if (!window.confirm(`Delete the schedule "${s.name}"? Past runs stay in the search history.`)) return;
    act(`del:${s.id}`, () => api.deleteSchedule(s.id), `Schedule "${s.name}" deleted`);
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Monitoring</h1>
          <p>Re-run a saved search automatically every day or week. Each run only looks at posts published since the previous run, and goes through the same safety checks and limits as a manual search.</p>
        </div>
        <span className="pill neutral">
          {activeCount} of {maxActive} active
        </span>
      </div>

      <div className="stack" style={{ marginBottom: 16 }}>
        {list.data && !list.data.schedulerEnabled && <Notice kind="warn">The scheduler is turned off on the server (SCHEDULER_ENABLED=false). Schedules will not run automatically.</Notice>}
        <Notice>
          Schedules run only while the AMANET server is running. Times use the server's time zone
          {list.data?.serverTimeZone ? ` (${list.data.serverTimeZone})` : ''}. If the server was off at the scheduled time, the schedule runs once when it is back. Missed runs are not repeated.
        </Notice>
      </div>
      <ErrorNote error={list.error} />

      {isAdmin && (
        <section className="card" style={{ marginBottom: 16 }}>
          <div className="card-head">
            <h2>New schedule</h2>
            <span className="small muted">Daily or weekly only</span>
          </div>
          <div className="card-pad">
            {configs.data && configs.data.items.length === 0 ? (
              <Notice>
                A schedule re-runs a <b>saved configuration</b>, and there are none yet.{' '}
                <a href="#/discovery" onClick={(e) => (e.preventDefault(), onNavigate('discovery'))}>
                  Save one on the Discovery page →
                </a>
              </Notice>
            ) : (
              <div className="schedule-form">
                <label className="label">
                  Name *
                  <input className="input" value={form.name} maxLength={80} placeholder="e.g. Daily home buyers" onChange={(e) => set('name', e.target.value)} />
                </label>
                <label className="label">
                  Saved configuration *
                  <select className="select" value={form.search_config_id} onChange={(e) => set('search_config_id', e.target.value)}>
                    <option value="">Choose…</option>
                    {configs.data?.items.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.queries.length} phrases)
                      </option>
                    ))}
                  </select>
                </label>
                <label className="label">
                  Frequency
                  <select className="select" value={form.frequency} onChange={(e) => set('frequency', e.target.value)}>
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                  </select>
                </label>
                {form.frequency === 'weekly' && (
                  <label className="label">
                    Day
                    <select className="select" value={form.weekday} onChange={(e) => set('weekday', e.target.value)}>
                      {WEEKDAYS.map((d, i) => (
                        <option key={d} value={i}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="label">
                  Time
                  <select className="select" value={form.hour} onChange={(e) => set('hour', e.target.value)}>
                    {HOURS.map((h) => (
                      <option key={h} value={h}>
                        {String(h).padStart(2, '0')}:00
                      </option>
                    ))}
                  </select>
                </label>
                <Button className="primary" loading={busy === 'create'} disabled={Boolean(formError)} title={formError || undefined} onClick={create}>
                  Create schedule
                </Button>
              </div>
            )}
          </div>
        </section>
      )}

      <section className="card">
        <div className="card-head">
          <h2>Schedules</h2>
          <Button className="sm" onClick={list.reload}>
            Refresh
          </Button>
        </div>
        {items.length === 0 ? (
          <Empty title="No schedules yet">{isAdmin ? 'Create one above.' : 'An admin can create schedules.'}</Empty>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Saved search</th>
                  <th>Schedule</th>
                  <th>Next run</th>
                  <th>Last run</th>
                  <th>Active</th>
                  {isAdmin && <th aria-label="Actions" />}
                </tr>
              </thead>
              <tbody>
                {items.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <b>{s.name}</b>
                      {s.paused_reason && <div className="tiny" style={{ color: 'var(--hold)', maxWidth: 260 }}>{s.paused_reason}</div>}
                    </td>
                    <td className="small">
                      {s.search_config ? (
                        <>
                          {s.search_config.name}
                          <div className="tiny muted">{s.search_config.queries.join(', ')}</div>
                        </>
                      ) : (
                        <span className="muted">deleted</span>
                      )}
                    </td>
                    <td className="small">{s.description}</td>
                    <td className="small" title={dateTime(s.next_run_at)}>
                      {s.enabled ? (
                        <>
                          {dateTime(s.next_run_at)}
                          <div className="tiny muted">{untilLabel(s.next_run_at)}</div>
                        </>
                      ) : (
                        <span className="muted">paused</span>
                      )}
                    </td>
                    <td className="small">
                      {s.last_run_at ? (
                        <>
                          <span className={`pill ${STATUS_CLS[s.last_status] || 'neutral'}`}>{s.last_status}</span>
                          <div className="tiny muted" title={dateTime(s.last_run_at)}>
                            {relTime(s.last_run_at)}
                          </div>
                        </>
                      ) : (
                        <span className="muted">never</span>
                      )}
                    </td>
                    <td>
                      <label className="switch" title={isAdmin ? (s.enabled ? 'Pause' : 'Activate') : undefined}>
                        <input type="checkbox" checked={s.enabled} disabled={!isAdmin || busy === `toggle:${s.id}`} onChange={() => toggle(s)} aria-label={`${s.enabled ? 'Pause' : 'Activate'} ${s.name}`} />
                        <span />
                      </label>
                    </td>
                    {isAdmin && (
                      <td style={{ whiteSpace: 'nowrap' }}>
                        <Button className="sm" loading={busy === `run:${s.id}`} disabled={Boolean(busy)} onClick={() => runNow(s)} title="Run this schedule now">
                          <IconPlay width={12} height={12} /> Run now
                        </Button>{' '}
                        <button className="btn ghost sm" aria-label={`Delete ${s.name}`} disabled={Boolean(busy)} onClick={() => remove(s)}>
                          <IconTrash width={14} height={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
