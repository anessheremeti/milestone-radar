// Privacy utilities: excerpt redaction, retention computation, purge and erasure.

import { CLASSIFICATION } from '../../../../shared/constants/index.js';
import { hashRef } from '../../utils/crypto.js';
import { badRequest } from '../../utils/errors.js';

export const DEFAULT_RETENTION = Object.freeze({
  candidateDays: 14, // ALLOW_REVIEW candidates (incl. excerpt, assessment, drafts)
  holdDays: 3, // HOLD candidates — short, they are ambiguous by definition
  suppressionDays: 90, // hashed refs of excluded posts (prevents re-processing)
  auditDays: 365, // audit events contain no content
});

const EXCERPT_MAX = 280;

/** Redact direct identifiers and third-party references from a stored excerpt. */
export function redactExcerpt(text) {
  return String(text || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/https?:\/\/\S+|www\.\S+/gi, '[link]')
    .replace(/(?<![\w@])@[\w-]+(?:\.[\w-]+)*/g, '[mention]')
    .replace(/(?:\+?\d[\s().-]*){7,}\d/g, '[phone]')
    .replace(/\b\d{1,5}\s+(?:[A-Z][\w-]*\s+){1,3}(?:street|st|avenue|ave|road|rd|lane|ln|drive|dr|boulevard|blvd|way|court|ct)\b\.?/gi, '[address]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, EXCERPT_MAX);
}

export function retentionFor(classification, retention = DEFAULT_RETENTION, now = Date.now()) {
  const days = classification === CLASSIFICATION.HOLD ? retention.holdDays : retention.candidateDays;
  return new Date(now + days * 86_400_000).toISOString();
}

export const suppressionRefForPost = (sourceUri) => hashRef(`post:${sourceUri}`);
export const suppressionRefForAuthor = (authorRef) => hashRef(`author:${authorRef}`);

/** Delete expired data. Returns counts (no content). */
export async function purgeExpired(store, { retention = DEFAULT_RETENTION, now = new Date() } = {}) {
  if (typeof store.purgeExpired === 'function') return store.purgeExpired({ auditDays: retention.auditDays });
  const nowIso = now.toISOString();
  const candidates = await store.deleteExpiredCandidates(nowIso);
  const suppressions = await store.deleteExpiredSuppressions(nowIso);
  const auditCutoff = new Date(now.getTime() - retention.auditDays * 86_400_000).toISOString();
  const audit = await store.deleteAuditBefore(auditCutoff);
  return { candidates, suppressions, audit_events: audit };
}

/**
 * Data-subject erasure / objection: delete everything about an author and suppress future processing.
 * Accepts a Bluesky DID, a bsky.app post URL, an at:// URI or a synthetic ref.
 */
export function parseAuthorRef(input) {
  const s = String(input || '').trim();
  let m = /^at:\/\/(did:[^/]+)\//.exec(s);
  if (m) return m[1];
  m = /^https:\/\/bsky\.app\/profile\/(did:[^/]+)(?:\/|$)/.exec(s);
  if (m) return m[1];
  if (/^did:[a-z]+:[\w.:%-]+$/i.test(s)) return s;
  if (/^synthetic:persona-[\w-]+$/.test(s)) return s;
  return null;
}

/** Privacy use cases exposed to admins. The audit records THAT something happened, never whose data. */
export function createPrivacyService({ store, audit }) {
  return {
    async erase(reference, user) {
      const authorRef = parseAuthorRef(reference);
      if (!authorRef) throw badRequest('Provide a DID, an at:// URI, or a bsky.app profile/post URL');
      const result = await eraseAuthor(store, authorRef);
      await audit.record(user.id, 'privacy.erasure', { metadata: result });
      return { ...result, suppressed_future_processing: true };
    },
    async purge(user) {
      const settings = await store.getSettings();
      const result = await purgeExpired(store, { retention: settings.retention });
      await audit.record(user.id, 'privacy.purge', { metadata: result });
      return result;
    },
    auditLog: () => store.listAuditEvents({ limit: 200 }),
  };
}

export async function eraseAuthor(store, authorRef) {
  const deleted = await store.deleteCandidatesByAuthor(authorRef);
  // Objection must be honoured going forward: keep only a one-way hash, without expiry.
  await store.addSuppression({ ref_hash: suppressionRefForAuthor(authorRef), kind: 'author_objection', expires_at: null });
  return { deleted_candidates: deleted };
}
