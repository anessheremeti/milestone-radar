// In-memory repository (development & tests). Same interface as supabaseStore.js.
// Data is lost on restart — appropriate for synthetic demos.

import { newId } from '../utils/crypto.js';
import { candidateSorter, facetCounts, matchesCandidateFilters } from './candidateFilters.js';
import { DEFAULT_SETTINGS, DEMO_USERS } from './defaults.js';

const clone = (v) => structuredClone(v);
const nowIso = () => new Date().toISOString();

export function createMemoryStore({ seedDemoUsers = true } = {}) {
  const db = {
    profiles: new Map(),
    settings: clone(DEFAULT_SETTINGS),
    searchConfigs: new Map(),
    sessions: new Map(),
    candidates: new Map(),
    assessments: new Map(), // candidate_id → assessment
    reviews: [],
    drafts: new Map(),
    suppressions: new Map(),
    audit: [],
    schedules: new Map(),
  };
  if (seedDemoUsers) for (const u of DEMO_USERS) db.profiles.set(u.id, { ...u, created_at: nowIso() });

  const withAssessment = (c) => (c ? { ...clone(c), assessment: clone(db.assessments.get(c.id) || null) } : null);

  return {
    kind: 'memory',
    async missingMigrations() {
      return []; // no schema
    },

    // --- profiles / roles ---
    async getProfile(id) {
      return clone(db.profiles.get(id) || null);
    },
    async listProfiles() {
      return [...db.profiles.values()].map(clone);
    },
    async updateProfileRole(id, role) {
      const p = db.profiles.get(id);
      if (!p) return null;
      p.role = role;
      return clone(p);
    },

    // --- settings ---
    async getSettings() {
      return clone(db.settings);
    },
    async saveSettings(settings) {
      db.settings = clone(settings);
      return clone(db.settings);
    },

    // --- search configurations ---
    async listSearchConfigs() {
      return [...db.searchConfigs.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).map(clone);
    },
    async createSearchConfig(cfg) {
      const row = { id: newId(), created_at: nowIso(), ...clone(cfg) };
      db.searchConfigs.set(row.id, row);
      return clone(row);
    },
    async deleteSearchConfig(id) {
      return db.searchConfigs.delete(id);
    },

    // --- discovery sessions ---
    async createSession(s) {
      const row = { id: newId(), created_at: nowIso(), ...clone(s) };
      db.sessions.set(row.id, row);
      return clone(row);
    },
    async updateSession(id, patch) {
      const row = db.sessions.get(id);
      Object.assign(row, clone(patch));
      return clone(row);
    },
    async getSession(id) {
      return clone(db.sessions.get(id) || null);
    },
    async listSessions({ limit = 50 } = {}) {
      return [...db.sessions.values()].sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, limit).map(clone);
    },
    /** Finished runs (completed or failed) created at or after `sinceIso`, oldest first. For analytics. */
    async listFinishedSessionsSince(sinceIso) {
      return [...db.sessions.values()]
        .filter((s) => s.status !== 'running' && s.created_at >= sinceIso)
        .sort((a, b) => a.created_at.localeCompare(b.created_at))
        .map(({ id, created_at, status, counts }) => clone({ id, created_at, status, counts }));
    },
    /** Deletes finished sessions (never a running one). Candidates stay, unlinked (session_id → null). */
    async deleteSessions({ id } = {}) {
      let n = 0;
      for (const s of [...db.sessions.values()]) {
        if ((id && s.id !== id) || s.status === 'running') continue;
        db.sessions.delete(s.id);
        for (const c of db.candidates.values()) if (c.session_id === s.id) c.session_id = null;
        n += 1;
      }
      return n;
    },

    // --- candidates + assessments ---
    async findCandidateBySourceUri(sourceUri) {
      for (const c of db.candidates.values()) if (c.source_uri === sourceUri) return withAssessment(c);
      return null;
    },
    async insertCandidate(candidate, assessment) {
      const c = { id: newId(), created_at: nowIso(), ...clone(candidate) };
      const a = { id: newId(), created_at: nowIso(), candidate_id: c.id, ...clone(assessment) };
      db.candidates.set(c.id, c);
      db.assessments.set(c.id, a);
      return withAssessment(c);
    },
    async getCandidate(id) {
      const c = withAssessment(db.candidates.get(id));
      return c?.assessment ? c : null; // same as the Supabase inner join: incomplete rows are never exposed
    },
    async listCandidates(filters = {}) {
      const { limit = 200, sort = 'score' } = filters;
      return [...db.candidates.values()]
        .map(withAssessment)
        .filter((c) => c.assessment && matchesCandidateFilters(c, filters))
        .sort(candidateSorter(sort))
        .slice(0, limit);
    },
    async candidateFacets(filters = {}) {
      return facetCounts([...db.candidates.values()].map(withAssessment).filter((c) => c.assessment && matchesCandidateFilters(c, filters)));
    },
    async updateCandidate(id, patch) {
      const c = db.candidates.get(id);
      if (!c) return null;
      Object.assign(c, clone(patch));
      return withAssessment(c);
    },
    async deleteExpiredCandidates(nowIsoStr) {
      let n = 0;
      for (const c of [...db.candidates.values()]) {
        if (c.expires_at && c.expires_at <= nowIsoStr) {
          removeCandidate(c.id);
          n += 1;
        }
      }
      return n;
    },
    /** Candidates without an assessment (cannot occur here: inserts are atomic). Kept for parity. */
    async deleteIncompleteCandidates(olderThanIso) {
      let n = 0;
      for (const c of [...db.candidates.values()]) {
        if (!db.assessments.has(c.id) && c.created_at <= olderThanIso) {
          removeCandidate(c.id);
          n += 1;
        }
      }
      return n;
    },
    async deleteCandidatesByAuthor(authorRef) {
      let n = 0;
      for (const c of [...db.candidates.values()]) {
        if (c.author_ref === authorRef) {
          removeCandidate(c.id);
          n += 1;
        }
      }
      return n;
    },

    // --- monitoring schedules ---
    async listSchedules() {
      return [...db.schedules.values()].sort((a, b) => a.created_at.localeCompare(b.created_at)).map(clone);
    },
    async getSchedule(id) {
      return clone(db.schedules.get(id) || null);
    },
    async createSchedule(s) {
      const row = { id: newId(), created_at: nowIso(), updated_at: nowIso(), enabled: true, consecutive_failures: 0, last_run_at: null, last_status: null, last_session_id: null, paused_reason: null, weekday: null, ...clone(s) };
      db.schedules.set(row.id, row);
      return clone(row);
    },
    async updateSchedule(id, patch) {
      const row = db.schedules.get(id);
      if (!row) return null;
      Object.assign(row, clone(patch), { updated_at: nowIso() });
      return clone(row);
    },
    async deleteSchedule(id) {
      return db.schedules.delete(id);
    },
    async listDueSchedules(nowIsoStr) {
      return [...db.schedules.values()].filter((s) => s.enabled && s.next_run_at && s.next_run_at <= nowIsoStr).map(clone);
    },
    /** Atomic claim: only succeeds if next_run_at is still the value this worker saw. */
    async claimSchedule(id, expectedNextRunAt, patch) {
      const row = db.schedules.get(id);
      if (!row || row.next_run_at !== expectedNextRunAt) return false;
      Object.assign(row, clone(patch), { updated_at: nowIso() });
      return true;
    },
    async countSchedulesForConfig(configId) {
      return [...db.schedules.values()].filter((s) => s.search_config_id === configId).length;
    },
    async getSearchConfig(id) {
      return clone(db.searchConfigs.get(id) || null);
    },

    // --- review decisions ---
    async addReviewDecision(d) {
      const row = { id: newId(), created_at: nowIso(), ...clone(d) };
      db.reviews.push(row);
      return clone(row);
    },
    async listReviewDecisions(candidateId) {
      return db.reviews.filter((r) => r.candidate_id === candidateId).map(clone);
    },

    // --- drafts ---
    async createDraft(d) {
      const row = { id: newId(), created_at: nowIso(), updated_at: nowIso(), ...clone(d) };
      db.drafts.set(row.id, row);
      return clone(row);
    },
    async getDraft(id) {
      return clone(db.drafts.get(id) || null);
    },
    async updateDraft(id, patch) {
      const row = db.drafts.get(id);
      if (!row) return null;
      Object.assign(row, clone(patch), { updated_at: nowIso() });
      return clone(row);
    },
    /**
     * Atomic compare-and-set on status: applies `patch` only if the draft is in one of `fromStatuses`.
     * Mirrors the partial unique index of migration 0010 (one sending/sent reply per candidate).
     * @returns the updated draft, or null if the status had already changed.
     */
    async transitionDraft(id, fromStatuses, patch) {
      const row = db.drafts.get(id);
      if (!row || !fromStatuses.includes(row.status)) return null;
      if (['sending', 'sent'].includes(patch.status)) {
        for (const d of db.drafts.values()) {
          if (d.id !== id && d.candidate_id === row.candidate_id && ['sending', 'sent'].includes(d.status)) {
            throw Object.assign(new Error('duplicate key value violates unique constraint "message_drafts_one_live_reply_idx"'), { code: '23505' });
          }
        }
      }
      Object.assign(row, clone(patch), { updated_at: nowIso() });
      return clone(row);
    },
    /** Send attempts (claims) since `sinceIso` — the basis of the hourly send limit. */
    async countSendAttemptsSince(sinceIso) {
      return [...db.drafts.values()].filter((d) => d.send_attempted_at && d.send_attempted_at >= sinceIso).length;
    },
    async listDrafts(candidateId) {
      return [...db.drafts.values()].filter((d) => d.candidate_id === candidateId).sort((a, b) => b.created_at.localeCompare(a.created_at)).map(clone);
    },

    // --- suppression ---
    async addSuppression({ ref_hash, kind, expires_at }) {
      const existing = db.suppressions.get(ref_hash);
      // Never shorten an indefinite suppression (e.g. an objection).
      if (existing && existing.expires_at === null) return clone(existing);
      const row = { ref_hash, kind, expires_at, created_at: nowIso() };
      db.suppressions.set(ref_hash, row);
      return clone(row);
    },
    async isSuppressed(refHash, nowIsoStr = nowIso()) {
      const row = db.suppressions.get(refHash);
      return Boolean(row && (row.expires_at === null || row.expires_at > nowIsoStr));
    },
    async deleteExpiredSuppressions(nowIsoStr) {
      let n = 0;
      for (const [k, v] of db.suppressions) {
        if (v.expires_at !== null && v.expires_at <= nowIsoStr) {
          db.suppressions.delete(k);
          n += 1;
        }
      }
      return n;
    },

    // --- audit ---
    async addAuditEvent(e) {
      const row = { id: newId(), created_at: nowIso(), ...clone(e) };
      db.audit.push(row);
      return clone(row);
    },
    async listAuditEvents({ limit = 100 } = {}) {
      return db.audit.slice(-limit).reverse().map(clone);
    },
    async deleteAuditBefore(iso) {
      const before = db.audit.length;
      db.audit = db.audit.filter((e) => e.created_at >= iso);
      return before - db.audit.length;
    },

    // --- overview ---
    async getOverviewStats() {
      const sessions = [...db.sessions.values()];
      const sum = (k) => sessions.reduce((s, x) => s + (x.counts?.[k] || 0), 0);
      const cands = [...db.candidates.values()].map(withAssessment);
      const byCat = {};
      for (const c of cands) {
        if (c.assessment?.classification === 'ALLOW_REVIEW') byCat[c.assessment.event_category] = (byCat[c.assessment.event_category] || 0) + 1;
      }
      return {
        sessions: sessions.length,
        processed: sum('processed'),
        filtered_language: sum('filtered_language'),
        excluded_sensitive: sum('excluded_sensitive'),
        excluded_not_relevant: sum('excluded_not_relevant'),
        eligible: cands.filter((c) => c.assessment?.classification === 'ALLOW_REVIEW').length,
        on_hold: cands.filter((c) => c.assessment?.classification === 'HOLD').length,
        reviewed: cands.filter((c) => c.review_status !== 'pending').length,
        eligible_by_category: byCat,
      };
    },
  };

  function removeCandidate(id) {
    db.candidates.delete(id);
    db.assessments.delete(id);
    db.reviews = db.reviews.filter((r) => r.candidate_id !== id);
    for (const [k, d] of db.drafts) if (d.candidate_id === id) db.drafts.delete(k);
  }
}
