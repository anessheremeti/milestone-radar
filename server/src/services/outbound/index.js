// Outbound: posting an approved PUBLIC REPLY into the person's thread, and taking it back.
// Direct messages are never sent from AMANET (copy-only): unsolicited private commercial messages
// are the riskiest channel legally and under Bluesky's spam rules.
//
// Send = a guarded state machine, every step re-checked on the server at send time:
//
//   approved_not_sent ──claim (atomic CAS, reserves record key)──▶ sending ──post ok──▶ sent ──undo──▶ retracted
//          ▲                                                           │
//          └──────────────────── post failed (key kept for retry) ─────┘
//
// Guarantees:
//  - explicit human action (route requires { confirm: true }) by a reviewer/admin, per reply;
//  - kill switch OUTBOUND_MODE (off | dry_run | live), and an hourly cap OUTBOUND_MAX_PER_HOUR;
//  - re-validated at send time: candidate still ALLOW_REVIEW and approved, draft approved and
//    guardrail-clean for its kind, author has not objected (suppression list), real post in live mode;
//  - no double posting: the claim is a compare-and-set on status, a partial unique index allows one
//    live reply per person, and the reserved TID record key makes retries idempotent at Bluesky;
//  - audited (metadata only, never the text); reversible (retract deletes the posted record).

import { CLASSIFICATION, DRAFT_KIND, DRAFT_STATUS, REVIEW_STATUS, SENDABLE_KINDS } from '../../../../shared/constants/index.js';
import { PublishError } from '../../integrations/bluesky/publisher.js';
import { badGateway, conflict, forbidden, notFound, tooManyRequests } from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';
import { newTid } from '../../utils/tid.js';
import { checkDraft } from '../messaging/guardrails.js';
import { guardrailContext } from '../messaging/index.js';
import { suppressionRefForAuthor } from '../privacy/index.js';

const HOUR_MS = 3_600_000;
/** A claim older than this with no outcome is considered abandoned (e.g. server restart) and may be retried. */
export const STALE_SENDING_MS = 2 * 60_000;

const kindOf = (d) => d.kind || DRAFT_KIND.DIRECT_MESSAGE;

/**
 * @param {{ config, store, audit, publisher: { mode, postReply, deleteReply } | null, now?: () => number }} deps
 */
export function createOutboundService({ config, store, audit, publisher, now = () => Date.now() }) {
  const { mode, maxPerHour } = config.outbound;
  const enabled = mode !== 'off' && Boolean(publisher);
  const iso = (ms = now()) => new Date(ms).toISOString();

  async function usedLastHour() {
    return enabled ? store.countSendAttemptsSince(iso(now() - HOUR_MS)) : 0;
  }

  async function loadDraft(id) {
    const d = await store.getDraft(id);
    if (!d) throw notFound('Draft not found');
    return d;
  }

  /** Everything that must still be true at the moment of sending. Throws the first failure. */
  async function assertSendable(d, brand) {
    if (!SENDABLE_KINDS.includes(kindOf(d))) throw forbidden('Only public replies can be sent from AMANET. Direct messages are copy-only.');
    const c = await store.getCandidate(d.candidate_id);
    if (!c) throw notFound('Candidate not found');
    const a = c.assessment;
    if (a?.classification !== CLASSIFICATION.ALLOW_REVIEW || !a.message_generation_allowed) throw forbidden('This person is no longer eligible for contact.');
    if (c.review_status !== REVIEW_STATUS.APPROVED) throw conflict('Approve the candidate in the review queue before sending.');
    if (mode === 'live' && (c.is_synthetic || c.source !== 'bluesky')) {
      throw forbidden('Synthetic candidates cannot be posted to Bluesky. Use OUTBOUND_MODE=dry_run to try the flow.');
    }
    if (await store.isSuppressed(suppressionRefForAuthor(c.author_ref))) throw forbidden('This person has objected to processing. Do not contact them.');
    const check = checkDraft(d.text, brand, guardrailContext(c, kindOf(d)));
    if (!check.ok) throw conflict('The reply fails communication guardrails and cannot be sent', { violations: check.violations });
    return c;
  }

  return {
    async status() {
      const used = await usedLastHour();
      return { mode, enabled, maxPerHour, usedLastHour: used, remaining: Math.max(0, maxPerHour - used), kinds: SENDABLE_KINDS };
    },

    async send({ draftId, user }) {
      if (!enabled) throw forbidden('Sending is turned off (OUTBOUND_MODE=off). Copy the text instead.');
      const d = await loadDraft(draftId);
      if (d.status === DRAFT_STATUS.SENT) throw conflict('This reply was already posted.');
      const abandoned = d.status === DRAFT_STATUS.SENDING && Date.parse(d.send_attempted_at || 0) < now() - STALE_SENDING_MS;
      if (d.status === DRAFT_STATUS.SENDING && !abandoned) throw conflict('This reply is already being posted.');
      if (d.status !== DRAFT_STATUS.APPROVED_NOT_SENT && !abandoned) throw conflict('Approve the reply before sending it.');

      const brand = (await store.getSettings()).brand;
      const c = await assertSendable(d, brand);
      if (!abandoned && (await usedLastHour()) >= maxPerHour) {
        throw tooManyRequests(`Hourly send limit reached (${maxPerHour} per hour). Try again later.`);
      }

      // Claim: compare-and-set on status. Reuse a previously reserved key so a retry is idempotent.
      const rkey = d.send_rkey || newTid({ nowMs: now() });
      let claimed;
      try {
        claimed = await store.transitionDraft(d.id, [abandoned ? DRAFT_STATUS.SENDING : DRAFT_STATUS.APPROVED_NOT_SENT], {
          status: DRAFT_STATUS.SENDING,
          send_rkey: rkey,
          send_attempted_at: iso(),
          send_error: null,
        });
      } catch (err) {
        if (err.code === '23505') throw conflict('A reply to this person is already posted or being posted.');
        throw err;
      }
      if (!claimed) throw conflict('This reply is already being posted.');

      let result;
      try {
        result = await publisher.postReply({ parentUri: c.source_uri, text: d.text, rkey });
      } catch (err) {
        const code = err instanceof PublishError ? err.code : 'send_failed';
        logger.warn('reply_send_failed', { code, mode, status: err?.status });
        // Back to "approved" so a person decides again; the reserved key stays for an idempotent retry.
        await store.transitionDraft(d.id, [DRAFT_STATUS.SENDING], { status: DRAFT_STATUS.APPROVED_NOT_SENT, send_error: code });
        await audit.record(user.id, 'draft.send_failed', { entityType: 'message_draft', entityId: d.id, metadata: { code, mode } });
        if (err instanceof PublishError && !err.retryable) throw conflict(err.message, { code });
        throw badGateway('Bluesky did not accept the reply right now. Nothing was posted twice; you can try again.', { code });
      }

      const sent = await store.transitionDraft(d.id, [DRAFT_STATUS.SENDING], {
        status: DRAFT_STATUS.SENT,
        sent_at: iso(),
        sent_by: user.id,
        sent_uri: result.uri,
        send_error: null,
      });
      await audit.record(user.id, 'draft.sent', {
        entityType: 'message_draft',
        entityId: d.id,
        metadata: { candidate: d.candidate_id, mode, recovered: Boolean(result.recovered) },
      });
      return { ...sent, sent_url: result.url, dry_run: mode === 'dry_run' };
    },

    /** Deletes a posted reply (undo). The draft is kept as "retracted" for the record. */
    async retract({ draftId, user }) {
      if (!enabled) throw forbidden('Sending is turned off (OUTBOUND_MODE=off), so replies cannot be deleted from here.');
      const d = await loadDraft(draftId);
      if (d.status !== DRAFT_STATUS.SENT) throw conflict('Only a posted reply can be deleted.');
      const dryRunRecord = String(d.sent_uri).startsWith('at://dry-run/');
      if (!dryRunRecord && publisher.mode !== 'live') throw conflict('This reply was really posted. Switch OUTBOUND_MODE to live to delete it.');
      if (!dryRunRecord) await publisher.deleteReply({ rkey: d.send_rkey }); // idempotent: already gone is fine
      const row = await store.transitionDraft(d.id, [DRAFT_STATUS.SENT], { status: DRAFT_STATUS.RETRACTED, retracted_at: iso() });
      await audit.record(user.id, 'draft.retracted', { entityType: 'message_draft', entityId: d.id, metadata: { mode: dryRunRecord ? 'dry_run' : 'live' } });
      return row;
    },
  };
}
