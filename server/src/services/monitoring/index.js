// Scheduled monitoring: re-runs a saved search configuration daily or weekly.
//
// Safeguards (this moves the tool towards continuous collection, so it is deliberately fenced):
//  * daily/weekly only, max MAX_ACTIVE_SCHEDULES enabled, admin-managed, every change audited;
//  * the same caps, retention and safety pipeline as manual runs (effectiveRunSettings + runDiscovery);
//  * incremental window: each run only asks for posts since the previous run;
//  * one run at a time (shared runLock) + atomic claim, so two server instances never double-run;
//  * missed runs (server was off) are NOT replayed one by one: the next tick runs once, then reschedules;
//  * auto-pause after MAX_CONSECUTIVE_FAILURES failed runs, with the reason shown in the UI.

import { badRequest, conflict, notFound } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { serverTimeZone } from '../../utils/time.js';
import { MAX_ACTIVE_SCHEDULES } from '../../validators/requests.js';
import { runDiscovery } from '../discovery/pipeline.js';
import { startRun } from '../discovery/service.js';
import { effectiveRunSettings } from '../discovery/runSettings.js';
import { computeNextRun, describeSchedule, searchWindowStart } from './schedule.js';

export const MAX_CONSECUTIVE_FAILURES = 3;

export function createMonitoringService({ config, store, provider, classifier, audit, runLock, now = () => new Date() }) {
  let timer = null;
  let firstTick = null;

  async function activeCount(excludeId) {
    return (await store.listSchedules()).filter((s) => s.enabled && s.id !== excludeId).length;
  }

  async function requireConfig(id) {
    const cfg = await store.getSearchConfig(id);
    if (!cfg) throw badRequest('The selected saved configuration does not exist.');
    return cfg;
  }

  /** Runs one schedule. Caller must hold the run lock. */
  async function execute(schedule, { actorId = null, onStart } = {}) {
    const cfg = await store.getSearchConfig(schedule.search_config_id);
    if (!cfg) {
      await store.updateSchedule(schedule.id, { enabled: false, paused_reason: 'Its saved configuration no longer exists.', last_status: 'failed' });
      await audit.record(actorId, 'monitoring.paused', { entityType: 'monitoring_schedule', entityId: schedule.id, metadata: { reason: 'config_missing' } });
      return null;
    }
    const { settings, cap } = effectiveRunSettings(config, await store.getSettings());
    const startedAt = now().toISOString();
    const params = {
      queries: cfg.queries,
      language: cfg.language || 'en',
      since: searchWindowStart(schedule, now()),
      maxResults: cap,
      trigger: 'schedule',
      schedule_id: schedule.id,
      schedule_name: schedule.name,
    };
    const session = await runDiscovery({ store, provider, classifier, settings, params, actorId, audit, onStart, batchSize: config.ai.batchSize });

    const failed = session.status !== 'completed';
    const failures = failed ? (schedule.consecutive_failures || 0) + 1 : 0;
    const patch = { last_run_at: startedAt, last_status: session.status, last_session_id: session.id, consecutive_failures: failures };
    if (failures >= MAX_CONSECUTIVE_FAILURES) {
      Object.assign(patch, { enabled: false, paused_reason: `Paused after ${failures} failed runs in a row (last error: ${session.error_code || 'unknown'}).` });
      await audit.record(null, 'monitoring.paused', { entityType: 'monitoring_schedule', entityId: schedule.id, metadata: { reason: 'consecutive_failures', failures } });
      logger.warn('monitoring_schedule_paused', { schedule: schedule.id, failures });
    }
    await store.updateSchedule(schedule.id, patch);
    return session;
  }

  const service = {
    /** Schedules plus the metadata the UI needs to explain them. */
    async list() {
      const [schedules, configs] = await Promise.all([store.listSchedules(), store.listSearchConfigs()]);
      const byId = new Map(configs.map((c) => [c.id, c]));
      const items = schedules.map((s) => {
        const cfg = byId.get(s.search_config_id);
        return { ...s, description: describeSchedule(s), search_config: cfg ? { id: cfg.id, name: cfg.name, queries: cfg.queries } : null };
      });
      return { items, maxActive: MAX_ACTIVE_SCHEDULES, schedulerEnabled: config.scheduler.enabled, serverTimeZone: serverTimeZone() };
    },

    async create(body, user) {
      await requireConfig(body.search_config_id);
      const enabled = body.enabled ?? true;
      if (enabled && (await activeCount()) >= MAX_ACTIVE_SCHEDULES) throw conflict(`At most ${MAX_ACTIVE_SCHEDULES} schedules can be active. Pause one first.`);
      const timing = { frequency: body.frequency, hour: body.hour, weekday: body.frequency === 'weekly' ? body.weekday : null };
      const row = await store.createSchedule({
        name: body.name,
        search_config_id: body.search_config_id,
        ...timing,
        enabled,
        next_run_at: computeNextRun(timing, now()).toISOString(),
        created_by: user.id,
      });
      await audit.record(user.id, 'monitoring.created', { entityType: 'monitoring_schedule', entityId: row.id, metadata: { frequency: row.frequency } });
      return row;
    },

    async update(id, patch, user) {
      const s = await store.getSchedule(id);
      if (!s) throw notFound('Schedule not found');
      const merged = { ...s, ...patch };
      if (merged.frequency === 'weekly' && (merged.weekday === null || merged.weekday === undefined)) throw badRequest('Weekly schedules need a weekday.');
      if (patch.search_config_id) await requireConfig(patch.search_config_id);

      const update = { ...patch };
      if (merged.frequency === 'daily') update.weekday = null;
      const enabling = patch.enabled === true && !s.enabled;
      if (enabling) {
        if ((await activeCount(id)) >= MAX_ACTIVE_SCHEDULES) throw conflict(`At most ${MAX_ACTIVE_SCHEDULES} schedules can be active. Pause one first.`);
        Object.assign(update, { consecutive_failures: 0, paused_reason: null });
      }
      if (enabling || 'frequency' in patch || 'hour' in patch || 'weekday' in patch) {
        update.next_run_at = computeNextRun(merged, now()).toISOString();
      }
      const row = await store.updateSchedule(id, update);
      const action = patch.enabled === false ? 'monitoring.disabled' : enabling ? 'monitoring.enabled' : 'monitoring.updated';
      await audit.record(user.id, action, { entityType: 'monitoring_schedule', entityId: id });
      return row;
    },

    async remove(id, user) {
      if (!(await store.deleteSchedule(id))) throw notFound('Schedule not found');
      await audit.record(user.id, 'monitoring.deleted', { entityType: 'monitoring_schedule', entityId: id });
    },

    /** Manual "Run now". Does not move the regular next_run_at. */
    /** Manual "Run now": asynchronous like a manual discovery run (or `wait: true` to block). */
    async runNow(id, user, { wait = false } = {}) {
      const s = await store.getSchedule(id);
      if (!s) throw notFound('Schedule not found');
      const session = await startRun({ runLock, label: `schedule:${id}`, wait, run: ({ onStart }) => execute(s, { actorId: user.id, onStart }) });
      if (!session) throw conflict('This schedule was paused because its saved configuration no longer exists.');
      return session;
    },

    /** One scheduler pass. Exported for tests; the timer calls it every minute. */
    async tick() {
      if (runLock.busy) return { ran: 0, skipped: 'busy' };
      let ran = 0;
      for (const s of await store.listDueSchedules(now().toISOString())) {
        if (!runLock.tryAcquire(`schedule:${s.id}`)) break; // a manual run started meanwhile
        try {
          // Claim first (moves next_run_at forward atomically); losing the race means another instance runs it.
          const claimed = await store.claimSchedule(s.id, s.next_run_at, { next_run_at: computeNextRun(s, now()).toISOString() });
          if (!claimed) continue;
          await execute(s, {
            onStart: (session) => {
              runLock.sessionId = session.id;
            },
          });
          ran += 1;
        } catch (err) {
          logger.error('monitoring_run_failed', { schedule: s.id, error: err.message });
        } finally {
          runLock.release();
        }
      }
      return { ran };
    },

    start({ intervalMs = 60_000, firstDelayMs = 5_000 } = {}) {
      if (timer) return;
      const safeTick = () => service.tick().catch((err) => logger.error('monitoring_tick_failed', { error: err.message }));
      firstTick = setTimeout(safeTick, firstDelayMs);
      timer = setInterval(safeTick, intervalMs);
      firstTick.unref?.();
      timer.unref?.();
      logger.info('monitoring_scheduler_started', { intervalMs });
    },

    stop() {
      clearInterval(timer);
      clearTimeout(firstTick);
      timer = null;
    },
  };
  return service;
}
