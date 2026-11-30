import { useEffect, useState } from 'react';
import { IconTrash } from '../../components/Icons.jsx';
import { Button, Empty, ErrorNote, Notice, SourceTag, useToast } from '../../components/ui.jsx';
import { useAsync } from '../../hooks/useAsync.js';
import { useRunPolling } from '../../hooks/useRunPolling.js';
import { RunProgress } from './RunProgress.jsx';
import { api } from '../../services/api.js';
import { dateTime, relTime } from '../../utils/format.js';

const STATUS_CLS = { completed: 'ok', running: 'info', failed: 'excl' };

export function Discovery({ user, status, onNavigate }) {
  const toast = useToast();
  const canRun = user.role !== 'analyst';
  const settings = useAsync(() => api.settings(), []);
  const configs = useAsync(() => api.searchConfigs(), []);
  const sessions = useAsync(() => api.sessions(), []);

  const [queries, setQueries] = useState([]);
  const [draft, setDraft] = useState('');
  const [since, setSince] = useState('');
  const [until, setUntil] = useState('');
  const [maxResults, setMaxResults] = useState(100);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [configName, setConfigName] = useState('');

  useEffect(() => {
    if (settings.data && queries.length === 0) setQueries(settings.data.search.defaultQueries);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings.data]);

  const addQuery = () => {
    const q = draft.trim();
    if (q.length >= 2 && !queries.includes(q) && queries.length < 10) setQueries([...queries, q]);
    setDraft('');
  };

  // A reversed date range can never match a post (that caused the "0 fetched" runs).
  const dateError = since && until && since >= until ? '"Posted since" must be earlier than "Posted before".' : null;
  const futureSince = since && since > new Date().toISOString().slice(0, 10) ? '"Posted since" is in the future, so no posts can match.' : null;
  const rangeProblem = dateError || futureSince;

  // Runs are asynchronous: the API answers 202 immediately and we follow the run's progress.
  const runFinished = (s) => {
    setResult(s);
    sessions.reload();
    if (s.status === 'completed') {
      toast(`Run complete: ${s.counts.eligible} eligible, ${s.counts.held} on hold, ${s.counts.excluded_sensitive + s.counts.excluded_not_relevant} excluded`);
    } else {
      toast(s.error_code === 'interrupted' ? 'The run was interrupted (the server restarted). Please run it again.' : `Run failed (${s.error_code})`, 'error');
    }
  };
  const progress = useRunPolling({ onFinish: runFinished });
  const busy = running || progress.active;

  // Coming back to the page while a run is still going: pick it up again.
  useEffect(() => {
    const live = sessions.data?.items.find((s) => s.status === 'running');
    if (live && !progress.run) progress.track(live);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessions.data]);

  async function run() {
    if (rangeProblem) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const r = await api.runDiscovery({ queries, language: 'en', since: since || undefined, until: until || undefined, maxResults: Number(maxResults) });
      if (r.status === 'running') {
        progress.track(r);
        sessions.reload();
      } else {
        runFinished(r);
      }
    } catch (e) {
      setError(e);
    } finally {
      setRunning(false);
    }
  }

  const trimmedName = configName.trim();
  const duplicateName = Boolean(trimmedName) && (configs.data?.items || []).some((c) => c.name.toLowerCase() === trimmedName.toLowerCase());
  const saveBlockedReason = rangeProblem
    ? rangeProblem
    : !trimmedName
    ? 'Enter a name to save this configuration'
    : queries.length === 0
      ? 'Add at least one search phrase'
      : duplicateName
        ? 'A configuration with this name already exists'
        : null;

  async function saveConfig() {
    if (saveBlockedReason) {
      toast(saveBlockedReason, 'error');
      return;
    }
    try {
      await api.createSearchConfig({ name: trimmedName, queries, language: 'en', since: since || undefined, until: until || undefined });
      setConfigName('');
      configs.reload();
      toast('Search configuration saved');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function deleteRun(s) {
    try {
      await api.deleteSession(s.id);
      sessions.reload();
      toast('Run removed from search history');
    } catch (e) {
      toast(`Could not delete this run: ${e.message}`, 'error');
    }
  }

  async function clearHistory() {
    if (!window.confirm('Delete the entire search history? Candidates already in the review queue are kept.')) return;
    try {
      const { deleted } = await api.clearSessions();
      sessions.reload();
      toast(`Search history cleared (${deleted} run${deleted === 1 ? '' : 's'} deleted)`);
    } catch (e) {
      toast(`Could not clear history: ${e.message}`, 'error');
    }
  }

  async function deleteConfig(c) {
    try {
      await api.deleteSearchConfig(c.id);
      configs.reload();
      toast(`Configuration "${c.name}" deleted`);
    } catch (e) {
      toast(`Could not delete "${c.name}": ${e.message}`, 'error');
    }
  }

  const live = status?.dataMode === 'bluesky';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Discovery</h1>
          <p>Run a controlled, human-started search over approved phrases. This is not a crawler: runs are capped, throttled, and limited to English public posts.</p>
        </div>
      </div>

      <div className="grid discovery-grid">
        <section className="card">
          <div className="card-head">
            <h2>Search configuration</h2>
            <span className="pill neutral">Language: English</span>
          </div>
          <div className="card-pad stack">
            <label className="label">
              Search phrases <span className="hint">Up to 10. Quote multi-word phrases. Searches that target specific accounts are blocked.</span>
              <div className="row" style={{ gap: 8 }}>
                {queries.map((q) => (
                  <span className="chip" key={q}>
                    {q}
                    {canRun && (
                      <button aria-label={`Remove ${q}`} onClick={() => setQueries(queries.filter((x) => x !== q))}>
                        ×
                      </button>
                    )}
                  </span>
                ))}
              </div>
            </label>
            {canRun && (
              <div className="row">
                <input className="input" style={{ flex: 1, minWidth: 200 }} placeholder='e.g. "closed on our house"' value={draft} maxLength={100} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addQuery())} />
                <Button onClick={addQuery} disabled={draft.trim().length < 2}>
                  Add phrase
                </Button>
              </div>
            )}
            <div className="grid cols-3">
              <label className="label">
                Posted since
                <input className="input" type="date" value={since} max={until || undefined} aria-invalid={Boolean(rangeProblem)} style={rangeProblem ? { borderColor: 'var(--excl)' } : undefined} onChange={(e) => setSince(e.target.value)} />
              </label>
              <label className="label">
                Posted before
                <input className="input" type="date" value={until} min={since || undefined} aria-invalid={Boolean(dateError)} style={dateError ? { borderColor: 'var(--excl)' } : undefined} onChange={(e) => setUntil(e.target.value)} />
              </label>
              <label className="label">
                Max results per run
                <input className="input" type="number" min={1} max={settings.data?.search.maxResultsPerRun || 200} value={maxResults} onChange={(e) => setMaxResults(e.target.value)} />
              </label>
            </div>
            {rangeProblem && (
              <Notice kind="danger">
                {rangeProblem}{' '}
                <button className="btn ghost sm" style={{ padding: 0, height: 'auto', textDecoration: 'underline' }} onClick={() => (setSince(''), setUntil(''))}>
                  Clear dates
                </button>
              </Notice>
            )}
            <ErrorNote error={error} />
            {progress.active && <RunProgress session={progress.run} />}
            {result?.status === 'completed' && result.counts.fetched === 0 && (
              <Notice kind="warn">
                Bluesky returned <b>no posts</b> for these phrases and dates. Try a wider date range, or fewer and more common phrases.
              </Notice>
            )}
            {result && (
              <Notice kind={result.status === 'completed' ? 'ok' : 'danger'}>
                {result.status === 'completed' ? (
                  <>
                    <b>Run complete.</b> Fetched {result.counts.fetched}, processed {result.counts.processed}.{' '}
                    <b>{result.counts.eligible}</b> eligible, <b>{result.counts.held}</b> on hold, <b>{result.counts.excluded_sensitive}</b> excluded as sensitive,{' '}
                    {result.counts.excluded_not_relevant} not relevant, {result.counts.filtered_language} other language, {result.counts.duplicates + result.counts.suppressed} already seen.{' '}
                    <a href="#/review" onClick={(e) => (e.preventDefault(), onNavigate('review'))}>
                      Review candidates →
                    </a>
                  </>
                ) : (
                  <>
                    {result.error_code === 'interrupted'
                      ? 'The run was interrupted because the server restarted. Results saved before that point are kept. Run it again.'
                      : `Run failed (${result.error_code}). No partial content was kept beyond what had passed the safety gate.`}
                  </>
                )}
              </Notice>
            )}
            {result?.counts?.model_errors > 0 && (
              <Notice kind="warn">
                The AI provider failed for <b>{result.counts.model_errors}</b> post(s), for example because it is out of credits or unreachable. They were put <b>on hold</b> rather than classified. Check Settings → Integration status.
              </Notice>
            )}
            {canRun ? (
              <div className="row spread">
                <div className="stack" style={{ gap: 4 }}>
                  <div className="row">
                    <input
                      className="input"
                      style={{ width: 220, ...(duplicateName ? { borderColor: 'var(--excl)' } : {}) }}
                      placeholder="Name this configuration *"
                      aria-label="Configuration name (required)"
                      aria-invalid={duplicateName}
                      value={configName}
                      maxLength={80}
                      onChange={(e) => setConfigName(e.target.value)}
                      onKeyDown={(e) => e.key === 'Enter' && !saveBlockedReason && saveConfig()}
                    />
                    <Button onClick={saveConfig} disabled={Boolean(saveBlockedReason)} title={saveBlockedReason || undefined}>
                      Save configuration
                    </Button>
                  </div>
                  {saveBlockedReason && (configName.length > 0 || queries.length === 0) && (
                    <span className="tiny" style={{ color: duplicateName ? 'var(--excl)' : 'var(--ink-3)' }}>
                      {saveBlockedReason}
                    </span>
                  )}
                </div>
                <Button className="primary" loading={busy} onClick={run} disabled={queries.length === 0 || Boolean(rangeProblem)} title={rangeProblem || (progress.active ? 'A run is in progress' : undefined)}>
                  {progress.active ? 'Running in background…' : 'Run discovery'}
                </Button>
              </div>
            ) : (
              <Notice>Your role is read-only. Ask a reviewer to run discovery.</Notice>
            )}
          </div>
        </section>

        <div className="stack">
          <section className="card card-pad stack">
            <h2>Source</h2>
            <SourceTag source={live ? 'bluesky' : 'synthetic'} />
            {live ? (
              <p className="small muted">
                Authenticated, read-only <span className="mono">app.bsky.feed.searchPosts</span>, throttled to {status.liveSource.requestsPerSecond} req/s and at most {status.liveSource.maxPages} pages of {status.liveSource.pageSize} per phrase. Posts with
                the <span className="mono">!no-unauthenticated</span> label are skipped.
              </p>
            ) : (
              <p className="small muted">
                50 fictional posts covering eligible events, ambiguous cases, sensitive situations, prompt-injection attempts and other languages. Live Bluesky access stays locked until legal and platform approval is recorded.
              </p>
            )}
          </section>
          <section className="card">
            <div className="card-head">
              <h2>Saved configurations</h2>
            </div>
            <div className="card-pad stack" style={{ paddingTop: 12 }}>
              {configs.data?.items.length ? (
                configs.data.items.map((c) => (
                  <div key={c.id} className="row spread">
                    <button className="btn ghost sm" style={{ padding: 0 }} onClick={() => (setQueries(c.queries), setSince(c.since || ''), setUntil(c.until || ''))} title="Load">
                      <b>{c.name}</b>
                      <span className="muted">· {c.queries.length} phrases</span>
                    </button>
                    {canRun && (
                      <button className="btn ghost sm" aria-label={`Delete ${c.name}`} onClick={() => deleteConfig(c)}>
                        <IconTrash width={14} height={14} />
                      </button>
                    )}
                  </div>
                ))
              ) : (
                <p className="small muted">No saved configurations yet.</p>
              )}
            </div>
          </section>
        </div>
      </div>

      <section className="card" style={{ marginTop: 16 }}>
        <div className="card-head">
          <h2>Search history</h2>
          <div className="row">
            <Button className="sm" onClick={sessions.reload}>
              Refresh
            </Button>
            {canRun && sessions.data?.items.length > 0 && (
              <Button className="sm danger" onClick={clearHistory}>
                <IconTrash width={14} height={14} /> Clear history
              </Button>
            )}
          </div>
        </div>
        {sessions.data?.items.length ? (
          <div style={{ overflowX: 'auto' }}>
            <table className="table">
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Source</th>
                  <th>Status</th>
                  <th>Phrases</th>
                  <th className="num">Processed</th>
                  <th className="num">Eligible</th>
                  <th className="num">Hold</th>
                  <th className="num">Excluded</th>
                  {canRun && <th aria-label="Actions" />}
                </tr>
              </thead>
              <tbody>
                {sessions.data.items.map((s) => (
                  <tr key={s.id}>
                    <td title={dateTime(s.created_at)}>{relTime(s.created_at)}</td>
                    <td>
                      <SourceTag source={s.source} />
                    </td>
                    <td>
                      <span className={`pill ${STATUS_CLS[s.status] || 'neutral'}`}>{s.status}</span>
                      {s.params.trigger === 'schedule' && (
                        <span className="pill info" style={{ marginLeft: 6 }} title={s.params.schedule_name ? `Schedule: ${s.params.schedule_name}` : 'Started by a monitoring schedule'}>
                          Scheduled
                        </span>
                      )}
                    </td>
                    <td className="small muted" style={{ maxWidth: 320 }}>
                      {s.params.queries.join(', ')}
                      {s.params.since && ` · since ${s.params.since}`}
                    </td>
                    <td className="num">{s.counts.processed}</td>
                    <td className="num">{s.counts.eligible}</td>
                    <td className="num">{s.counts.held}</td>
                    <td className="num">{s.counts.excluded_sensitive + s.counts.excluded_not_relevant}</td>
                    {canRun && (
                      <td style={{ width: 48 }}>
                        <button
                          className="btn ghost sm"
                          aria-label="Delete this run from history"
                          title={s.status === 'running' ? 'Still running' : 'Delete from history'}
                          disabled={s.status === 'running'}
                          onClick={() => deleteRun(s)}
                        >
                          <IconTrash width={14} height={14} />
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty title="No runs yet">Run a discovery search to populate the review queue.</Empty>
        )}
      </section>
    </>
  );
}
