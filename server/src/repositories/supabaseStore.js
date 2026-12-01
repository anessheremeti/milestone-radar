// Supabase/PostgreSQL repository. Same interface as memoryStore.js.
// Uses the service-role key SERVER-SIDE ONLY; RBAC is enforced by the API, RLS is defence in depth.

import { createClient } from '@supabase/supabase-js';
import { candidateSorter, dayBounds, facetCounts } from './candidateFilters.js';
import { DEFAULT_SETTINGS } from './defaults.js';

// Filters on the embedded assessment need an INNER join so non-matching candidates are excluded.
// The review queue only ever shows COMPLETE candidates (with an assessment), so reads always use an
// INNER join: a half-written row (e.g. from an interrupted run before migration 0008) is never exposed.
const CANDIDATE_SELECT = '*, assessments!inner(*)';
const FACET_SELECT = 'source, language, session_id, assessments!inner(event_category, classification, relevance_score)';

/** PostgREST/Postgres codes for "function does not exist" (migration 0008 not applied yet). */
const isMissingFunction = (error) => ['PGRST202', '42883'].includes(error?.code);
/** PostgREST code for "column not in the schema cache" (e.g. migration 0011 not applied yet). */
const isMissingColumn = (error, column) => error?.code === 'PGRST204' && String(error.message || '').includes(column);

function applyCandidateFilters(q, f) {
  const { fromIso, toExclusiveIso } = dayBounds(f);
  if (f.classification) q = q.eq('assessments.classification', f.classification);
  if (f.category) q = q.eq('assessments.event_category', f.category);
  if (f.minScore != null) q = q.gte('assessments.relevance_score', f.minScore);
  if (f.reviewStatus) q = q.eq('review_status', f.reviewStatus);
  if (f.sessionId) q = q.eq('session_id', f.sessionId);
  if (f.source) q = q.eq('source', f.source);
  if (f.language) q = q.eq('language', f.language);
  if (fromIso) q = q.gte('post_created_at', fromIso);
  if (toExclusiveIso) q = q.lt('post_created_at', toExclusiveIso);
  return q;
}

function unwrap({ data, error }, ctx) {
  if (error) {
    // PGRST204 / 42703 = unknown column: the code is newer than the database schema.
    const hint = ['PGRST204', '42703'].includes(error.code) ? ' — the database schema is out of date: run the pending SQL files in database/migrations.' : '';
    const err = new Error(`Database error (${ctx}): ${error.code || ''} ${error.message}${hint}`);
    err.status = 500;
    err.code = error.code; // e.g. 23505 unique violation
    throw err;
  }
  return data;
}

const flatten = (row) => {
  if (!row) return null;
  const { assessments, ...rest } = row;
  const assessment = Array.isArray(assessments) ? assessments[0] || null : assessments || null;
  return { ...rest, assessment };
};

export function createSupabaseStore(config, { client } = {}) {
  const sb =
    client ||
    createClient(config.supabase.url, config.supabase.serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

  return {
    kind: 'supabase',

    /**
     * Probes for objects added by later migrations (zero-row selects, no data read or written).
     * @returns {Promise<string[]>} migration files that appear not to have been run.
     */
    async missingMigrations() {
      const probes = [
        ['0006_monitoring_schedules.sql', () => sb.from('monitoring_schedules').select('id').limit(0)],
        ['0009_draft_kinds.sql', () => sb.from('message_drafts').select('kind').limit(0)],
        ['0010_outbound_replies.sql', () => sb.from('message_drafts').select('send_rkey').limit(0)],
      ];
      const missing = [];
      for (const [file, probe] of probes) {
        const { error } = await probe();
        if (error && ['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code)) missing.push(file);
      }
      return missing;
    },
    client: sb,

    async getProfile(id) {
      return unwrap(await sb.from('profiles').select('*').eq('id', id).maybeSingle(), 'getProfile');
    },
    async listProfiles() {
      return unwrap(await sb.from('profiles').select('*').order('created_at'), 'listProfiles');
    },
    async updateProfileRole(id, role) {
      return unwrap(await sb.from('profiles').update({ role }).eq('id', id).select().maybeSingle(), 'updateProfileRole');
    },

    async getSettings() {
      const row = unwrap(await sb.from('app_settings').select('settings').eq('id', 1).maybeSingle(), 'getSettings');
      return row?.settings || structuredClone(DEFAULT_SETTINGS);
    },
    async saveSettings(settings, updatedBy = null) {
      const row = unwrap(
        await sb.from('app_settings').upsert({ id: 1, settings, updated_at: new Date().toISOString(), updated_by: updatedBy }).select('settings').single(),
        'saveSettings',
      );
      return row.settings;
    },

    async listSearchConfigs() {
      return unwrap(await sb.from('search_configs').select('*').order('created_at', { ascending: false }), 'listSearchConfigs');
    },
    async createSearchConfig(cfg) {
      return unwrap(await sb.from('search_configs').insert(cfg).select().single(), 'createSearchConfig');
    },
    async deleteSearchConfig(id) {
      const rows = unwrap(await sb.from('search_configs').delete().eq('id', id).select('id'), 'deleteSearchConfig');
      return rows.length > 0;
    },

    async createSession(s) {
      return unwrap(await sb.from('discovery_sessions').insert(s).select().single(), 'createSession');
    },
    async updateSession(id, patch) {
      return unwrap(await sb.from('discovery_sessions').update(patch).eq('id', id).select().single(), 'updateSession');
    },
    async getSession(id) {
      return unwrap(await sb.from('discovery_sessions').select('*').eq('id', id).maybeSingle(), 'getSession');
    },
    async listSessions({ limit = 50 } = {}) {
      return unwrap(await sb.from('discovery_sessions').select('*').order('created_at', { ascending: false }).limit(limit), 'listSessions');
    },
    /**
     * Finished runs (completed or failed) created at or after `sinceIso`, oldest first. For analytics.
     * Paged, because PostgREST caps a response at its max-rows setting (1000 by default).
     */
    async listFinishedSessionsSince(sinceIso) {
      const PAGE = 1000;
      const MAX_ROWS = 20_000; // ~a year of very busy usage; bounds memory if something goes wrong
      const rows = [];
      for (let offset = 0; offset < MAX_ROWS; offset += PAGE) {
        const page = unwrap(
          await sb
            .from('discovery_sessions')
            .select('id, created_at, status, counts')
            .neq('status', 'running')
            .gte('created_at', sinceIso)
            .order('created_at', { ascending: true })
            .order('id', { ascending: true }) // stable paging when timestamps tie
            .range(offset, offset + PAGE - 1),
          'listFinishedSessionsSince',
        );
        rows.push(...page);
        if (page.length < PAGE) break;
      }
      return rows;
    },
    /** Deletes finished sessions (never a running one). Candidates stay (FK: on delete set null). */
    async deleteSessions({ id } = {}) {
      let q = sb.from('discovery_sessions').delete().neq('status', 'running');
      q = id ? q.eq('id', id) : q.not('id', 'is', null);
      return unwrap(await q.select('id'), 'deleteSessions').length;
    },

    // Dedupe check: any row with this URI counts (even an incomplete one) so it is never re-inserted.
    async findCandidateBySourceUri(sourceUri) {
      return flatten(unwrap(await sb.from('candidates').select('*, assessments(*)').eq('source_uri', sourceUri).maybeSingle(), 'findCandidate'));
    },
    /** Atomic: candidate + assessment in ONE transaction (DB function from migration 0008). */
    async insertCandidate(candidate, assessment) {
      const rpc = await sb.rpc('insert_candidate_with_assessment', { candidate, assessment });
      if (!rpc.error) return rpc.data;
      if (!isMissingFunction(rpc.error)) unwrap(rpc, 'insertCandidate');

      // Fallback until 0008 is applied: two writes with a compensating delete (not crash-safe).
      const c = unwrap(await sb.from('candidates').insert(candidate).select().single(), 'insertCandidate');
      let res = await sb.from('assessments').insert({ ...assessment, candidate_id: c.id }).select().single();
      if (isMissingColumn(res.error, 'decision_trace')) {
        // Database predates migration 0011: keep the assessment, drop only the trace.
        const { decision_trace: _trace, ...withoutTrace } = assessment;
        res = await sb.from('assessments').insert({ ...withoutTrace, candidate_id: c.id }).select().single();
      }
      if (res.error) {
        await sb.from('candidates').delete().eq('id', c.id);
        unwrap(res, 'insertAssessment');
      }
      return { ...c, assessment: res.data };
    },
    async getCandidate(id) {
      return flatten(unwrap(await sb.from('candidates').select(CANDIDATE_SELECT).eq('id', id).maybeSingle(), 'getCandidate'));
    },
    /** Removes candidates that have no assessment (left by interrupted runs). Returns the count. */
    async deleteIncompleteCandidates(olderThanIso) {
      const rows = unwrap(await sb.from('candidates').select('id, created_at, assessments(id)').lte('created_at', olderThanIso).limit(1000), 'findIncomplete');
      const ids = rows.filter((r) => !flatten(r).assessment).map((r) => r.id);
      if (ids.length === 0) return 0;
      return unwrap(await sb.from('candidates').delete().in('id', ids).select('id'), 'deleteIncomplete').length;
    },
    async listCandidates(filters = {}) {
      const { limit = 200, sort = 'score' } = filters;
      let q = applyCandidateFilters(sb.from('candidates').select(CANDIDATE_SELECT), filters);
      q = sort === 'oldest' ? q.order('post_created_at', { ascending: true, nullsFirst: false }) : q.order('post_created_at', { ascending: false, nullsFirst: false });
      // Retention keeps the table small (≤ 14 days), so ranking by score in memory is exact here.
      const rows = unwrap(await q.limit(sort === 'score' ? 1000 : limit), 'listCandidates').map(flatten);
      return rows.sort(candidateSorter(sort)).slice(0, limit);
    },
    async candidateFacets(filters = {}) {
      const q = applyCandidateFilters(sb.from('candidates').select(FACET_SELECT), filters);
      return facetCounts(unwrap(await q.limit(5000), 'candidateFacets').map(flatten));
    },
    async updateCandidate(id, patch) {
      unwrap(await sb.from('candidates').update(patch).eq('id', id), 'updateCandidate');
      return this.getCandidate(id);
    },
    async deleteExpiredCandidates(nowIso) {
      return unwrap(await sb.from('candidates').delete().lte('expires_at', nowIso).select('id'), 'purgeCandidates').length;
    },
    async deleteCandidatesByAuthor(authorRef) {
      return unwrap(await sb.from('candidates').delete().eq('author_ref', authorRef).select('id'), 'eraseAuthor').length;
    },

    // --- monitoring schedules ---
    async listSchedules() {
      return unwrap(await sb.from('monitoring_schedules').select('*').order('created_at'), 'listSchedules');
    },
    async getSchedule(id) {
      return unwrap(await sb.from('monitoring_schedules').select('*').eq('id', id).maybeSingle(), 'getSchedule');
    },
    async createSchedule(s) {
      return unwrap(await sb.from('monitoring_schedules').insert(s).select().single(), 'createSchedule');
    },
    async updateSchedule(id, patch) {
      return unwrap(
        await sb.from('monitoring_schedules').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select().maybeSingle(),
        'updateSchedule',
      );
    },
    async deleteSchedule(id) {
      return unwrap(await sb.from('monitoring_schedules').delete().eq('id', id).select('id'), 'deleteSchedule').length > 0;
    },
    async listDueSchedules(nowIso) {
      return unwrap(await sb.from('monitoring_schedules').select('*').eq('enabled', true).lte('next_run_at', nowIso).order('next_run_at'), 'listDueSchedules');
    },
    /** Optimistic lock: the UPDATE only matches if next_run_at is unchanged, so one worker wins. */
    async claimSchedule(id, expectedNextRunAt, patch) {
      const rows = unwrap(
        await sb.from('monitoring_schedules').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).eq('next_run_at', expectedNextRunAt).select('id'),
        'claimSchedule',
      );
      return rows.length === 1;
    },
    async countSchedulesForConfig(configId) {
      const { count, error } = await sb.from('monitoring_schedules').select('id', { count: 'exact', head: true }).eq('search_config_id', configId);
      if (error) unwrap({ error }, 'countSchedulesForConfig');
      return count || 0;
    },
    async getSearchConfig(id) {
      return unwrap(await sb.from('search_configs').select('*').eq('id', id).maybeSingle(), 'getSearchConfig');
    },

    async addReviewDecision(d) {
      return unwrap(await sb.from('review_decisions').insert(d).select().single(), 'addReviewDecision');
    },
    async listReviewDecisions(candidateId) {
      return unwrap(await sb.from('review_decisions').select('*').eq('candidate_id', candidateId).order('created_at'), 'listReviewDecisions');
    },

    async createDraft(d) {
      return unwrap(await sb.from('message_drafts').insert(d).select().single(), 'createDraft');
    },
    async getDraft(id) {
      return unwrap(await sb.from('message_drafts').select('*').eq('id', id).maybeSingle(), 'getDraft');
    },
    async updateDraft(id, patch) {
      return unwrap(
        await sb.from('message_drafts').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).select().maybeSingle(),
        'updateDraft',
      );
    },
    /** Atomic compare-and-set on status (UPDATE … WHERE status IN (…)). Null if it already changed. */
    async transitionDraft(id, fromStatuses, patch) {
      return unwrap(
        await sb
          .from('message_drafts')
          .update({ ...patch, updated_at: new Date().toISOString() })
          .eq('id', id)
          .in('status', fromStatuses)
          .select()
          .maybeSingle(),
        'transitionDraft',
      );
    },
    async countSendAttemptsSince(sinceIso) {
      const { count, error } = await sb.from('message_drafts').select('id', { count: 'exact', head: true }).gte('send_attempted_at', sinceIso);
      unwrap({ data: null, error }, 'countSendAttemptsSince');
      return count || 0;
    },
    async listDrafts(candidateId) {
      return unwrap(await sb.from('message_drafts').select('*').eq('candidate_id', candidateId).order('created_at', { ascending: false }), 'listDrafts');
    },

    async addSuppression({ ref_hash, kind, expires_at }) {
      const existing = unwrap(await sb.from('suppression_list').select('*').eq('ref_hash', ref_hash).maybeSingle(), 'getSuppression');
      if (existing && existing.expires_at === null) return existing;
      return unwrap(await sb.from('suppression_list').upsert({ ref_hash, kind, expires_at }).select().single(), 'addSuppression');
    },
    async isSuppressed(refHash, nowIso = new Date().toISOString()) {
      const rows = unwrap(
        await sb.from('suppression_list').select('ref_hash').eq('ref_hash', refHash).or(`expires_at.is.null,expires_at.gt.${nowIso}`),
        'isSuppressed',
      );
      return rows.length > 0;
    },
    async deleteExpiredSuppressions(nowIso) {
      return unwrap(await sb.from('suppression_list').delete().not('expires_at', 'is', null).lte('expires_at', nowIso).select('ref_hash'), 'purgeSuppressions').length;
    },

    async addAuditEvent(e) {
      return unwrap(await sb.from('audit_events').insert(e).select().single(), 'addAuditEvent');
    },
    async listAuditEvents({ limit = 100 } = {}) {
      return unwrap(await sb.from('audit_events').select('*').order('created_at', { ascending: false }).limit(limit), 'listAuditEvents');
    },
    async deleteAuditBefore() {
      return 0; // handled inside purge_expired() (audit table is append-only for everything else)
    },
    /** Preferred path: one transactional DB function. */
    async purgeExpired({ auditDays }) {
      return unwrap(await sb.rpc('purge_expired', { audit_days: auditDays }), 'purgeExpired');
    },

    async getOverviewStats() {
      return unwrap(await sb.rpc('overview_stats'), 'overviewStats');
    },
  };
}
