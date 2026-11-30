// Discovery use cases: manual runs (asynchronous, with progress), search history, and recovery of
// runs that were interrupted (e.g. the server restarted mid-run).

import { conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { runDiscovery } from './pipeline.js';
import { RUN_IN_PROGRESS_MESSAGE } from './runLock.js';
import { effectiveRunSettings } from './runSettings.js';

/** A running session that has not written progress for this long is considered dead. */
export const STALE_RUN_MS = 5 * 60_000;

/**
 * Starts a run in the background while holding the run lock.
 * Resolves as soon as the session row exists (status "running"); the work continues afterwards.
 * With `wait: true` it resolves with the finished session instead.
 */
export function startRun({ runLock, label, wait = false, run }) {
  if (!runLock.tryAcquire(label)) throw conflict(RUN_IN_PROGRESS_MESSAGE);
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const finished = run({
    onStart: (session) => {
      runLock.sessionId = session.id;
      markStarted(session);
    },
  }).finally(() => runLock.release());
  if (wait) return finished;
  finished.catch((err) => logger.error('discovery_background_failed', { error: err.message }));
  // If the run fails before a session exists, `finished` rejects first and the caller gets the error.
  return Promise.race([started, finished]);
}

export function createDiscoveryService({ config, store, provider, classifier, audit, runLock, now = () => Date.now() }) {
  async function getSession(id) {
    const s = await store.getSession(id);
    if (!s) throw notFound('Discovery run not found');
    return s;
  }

  /**
   * Marks "running" sessions that are not actually running as failed/interrupted.
   * At startup this process owns no run, so every running session is orphaned (olderThanMs = 0);
   * the periodic sweep only touches sessions whose heartbeat is older than STALE_RUN_MS.
   */
  async function recoverInterrupted({ olderThanMs = STALE_RUN_MS } = {}) {
    const running = (await store.listSessions({ limit: 200 })).filter((s) => s.status === 'running');
    let recovered = 0;
    for (const s of running) {
      if (s.id === runLock.sessionId && runLock.busy) continue; // ours, alive
      const beat = Date.parse(s.counts?.progress?.updated_at || s.created_at);
      if (now() - beat < olderThanMs) continue;
      await store.updateSession(s.id, {
        status: 'failed',
        error_code: 'interrupted',
        completed_at: new Date(now()).toISOString(),
        counts: { ...s.counts, progress: { ...(s.counts?.progress || {}), phase: 'interrupted', updated_at: new Date(now()).toISOString() } },
      });
      await audit.record(null, 'discovery.interrupted', { entityType: 'discovery_session', entityId: s.id });
      recovered += 1;
    }
    if (recovered) logger.warn('discovery_runs_recovered', { recovered });

    // Candidates without an assessment can only come from an insert that was cut off.
    // At startup nothing is mid-insert (olderThanMs 0); otherwise allow a grace period.
    const cutoff = new Date(now() - Math.min(olderThanMs, 2 * 60_000)).toISOString();
    const incomplete = await store.deleteIncompleteCandidates(cutoff);
    if (incomplete) logger.warn('incomplete_candidates_removed', { incomplete });
    return recovered;
  }

  let sweepTimer = null;

  return {
    /** Manual run. One run at a time, shared with the scheduler (runLock). */
    async runManual(input, user, { wait = false } = {}) {
      const { settings, cap } = effectiveRunSettings(config, await store.getSettings());
      const params = {
        queries: input.queries,
        language: input.language,
        since: input.since,
        until: input.until,
        maxResults: Math.min(input.maxResults || cap, cap),
        trigger: 'manual',
      };
      return startRun({
        runLock,
        label: 'manual',
        wait,
        run: ({ onStart }) =>
          runDiscovery({ store, provider, classifier, settings, params, actorId: user.id, audit, onStart, batchSize: config.ai.batchSize }),
      });
    },

    listSessions: () => store.listSessions({ limit: 50 }),
    getSession,

    async deleteSession(id, user) {
      const s = await getSession(id);
      if (s.status === 'running') throw conflict('This run is still in progress and cannot be deleted yet.');
      await store.deleteSessions({ id });
      await audit.record(user.id, 'discovery.history_deleted', { entityType: 'discovery_session', entityId: id });
    },

    async clearSessions(user) {
      const deleted = await store.deleteSessions();
      await audit.record(user.id, 'discovery.history_cleared', { metadata: { deleted } });
      return { deleted };
    },

    recoverInterrupted,

    /** Startup recovery + a periodic sweep for runs whose heartbeat stopped. */
    startMaintenance({ intervalMs = 60_000 } = {}) {
      recoverInterrupted({ olderThanMs: 0 }).catch((err) => logger.error('discovery_recovery_failed', { error: err.message }));
      sweepTimer = setInterval(() => recoverInterrupted().catch((err) => logger.error('discovery_sweep_failed', { error: err.message })), intervalMs);
      sweepTimer.unref?.();
    },
    stopMaintenance() {
      clearInterval(sweepTimer);
    },
  };
}
