// Human-in-the-loop review workflow. "approved" means "a relevant conversation a human judged
// appropriate to consider" — it is NOT permission to contact anyone.

import { CLASSIFICATION, DRAFT_KIND, DRAFT_STATUS, REVIEW_STATUS, ROLES } from '../../../../shared/constants/index.js';
import { badRequest, conflict, forbidden, notFound } from '../../utils/errors.js';
import { checkDraft } from '../messaging/guardrails.js';
import { guardrailContext } from '../messaging/index.js';

/** Drafts created before migration 0009 have no kind; they were first-contact messages. */
const kindOf = (draft) => draft.kind || DRAFT_KIND.DIRECT_MESSAGE;

const TRANSITIONS = {
  [REVIEW_STATUS.PENDING]: [REVIEW_STATUS.APPROVED, REVIEW_STATUS.REJECTED, REVIEW_STATUS.DISMISSED],
  [REVIEW_STATUS.APPROVED]: [REVIEW_STATUS.PENDING, REVIEW_STATUS.REJECTED, REVIEW_STATUS.DISMISSED],
  [REVIEW_STATUS.REJECTED]: [REVIEW_STATUS.PENDING],
  [REVIEW_STATUS.DISMISSED]: [REVIEW_STATUS.PENDING],
};

/**
 * @param {object} deps
 * @param {string|null} [deps.draftingBlockedReason] when set (e.g. live technical test), drafting is refused.
 */
export function createReviewService({ store, audit, drafts, draftingBlockedReason = null }) {
  /** Brand/communication settings come from app settings unless a caller passes them explicitly. */
  const brandOf = async (brand) => brand || (await store.getSettings()).brand;

  async function loadCandidate(id) {
    const c = await store.getCandidate(id);
    if (!c) throw notFound('Candidate not found');
    return c;
  }

  return {
    loadCandidate,

    async decide({ candidateId, decision, note, user }) {
      const c = await loadCandidate(candidateId);
      const allowed = TRANSITIONS[c.review_status] || [];
      if (!allowed.includes(decision)) throw conflict(`Cannot move from "${c.review_status}" to "${decision}"`);
      if (decision === REVIEW_STATUS.PENDING && user.role !== ROLES.ADMIN && c.review_status !== REVIEW_STATUS.APPROVED) {
        throw forbidden('Only admins can reopen rejected or dismissed candidates');
      }
      // HOLD items can be dismissed/rejected, or approved as "relevant" after human inspection,
      // but approval of a HOLD item never enables drafting (assessment stays HOLD).
      const updated = await store.updateCandidate(candidateId, {
        review_status: decision,
        reviewed_by: user.id,
        reviewed_at: new Date().toISOString(),
      });
      await store.addReviewDecision({
        candidate_id: candidateId,
        decision: decision === REVIEW_STATUS.PENDING ? 'reopened' : decision,
        note: note ? String(note).slice(0, 500) : null,
        decided_by: user.id,
      });
      await audit.record(user.id, `review.${decision}`, { entityType: 'candidate', entityId: candidateId, metadata: { from: c.review_status } });
      return updated;
    },

    async generateDraft({ candidateId, user, brand, variant, kind = DRAFT_KIND.DIRECT_MESSAGE }) {
      const c = await loadCandidate(candidateId);
      // The live-test block protects real people; synthetic (fictional) candidates stay draftable.
      if (draftingBlockedReason && !c.is_synthetic) throw forbidden(draftingBlockedReason);
      brand = await brandOf(brand);
      // Variant = how many suggestions of this kind exist, so "Regenerate" moves to a new angle.
      const existing = (await store.listDrafts(candidateId)).filter((d) => kindOf(d) === kind);
      const out = await drafts.generate({ candidate: c, brand, kind, variant: variant ?? existing.length });
      const row = await store.createDraft({
        candidate_id: candidateId,
        kind,
        text: out.text,
        status: DRAFT_STATUS.DRAFT,
        generator: out.generator,
        prompt_version: out.prompt_version,
        guardrail_violations: out.guardrails.violations,
        edited_by_human: false,
        created_by: user.id,
      });
      // Metadata only (never the text): which generator, how many model calls, why a template was used.
      await audit.record(user.id, 'draft.generated', {
        entityType: 'message_draft',
        entityId: row.id,
        metadata: { candidate: candidateId, kind, generator: out.generator, source: out.source, attempts: out.attempts, fallback_reason: out.fallback_reason },
      });
      return { ...row, tone_notes: out.tone_notes, source: out.source, attempts: out.attempts, fallback_reason: out.fallback_reason };
    },

    async editDraft({ draftId, text, user, brand }) {
      brand = await brandOf(brand);
      const d = await store.getDraft(draftId);
      if (!d) throw notFound('Draft not found');
      if (d.status !== DRAFT_STATUS.DRAFT) throw conflict('Only drafts in "draft" status can be edited');
      if (typeof text !== 'string' || text.trim().length === 0) throw badRequest('Text is required');
      const c = await store.getCandidate(d.candidate_id);
      const check = checkDraft(text, brand, guardrailContext(c, kindOf(d)));
      const row = await store.updateDraft(draftId, { text: text.slice(0, 900), edited_by_human: true, guardrail_violations: check.violations });
      await audit.record(user.id, 'draft.edited', { entityType: 'message_draft', entityId: draftId, metadata: { violations: check.violations.map((v) => v.id) } });
      return row;
    },

    async approveDraft({ draftId, user, brand }) {
      brand = await brandOf(brand);
      const d = await store.getDraft(draftId);
      if (!d) throw notFound('Draft not found');
      if (d.status !== DRAFT_STATUS.DRAFT) throw conflict('Draft is not in "draft" status');
      const c = await loadCandidate(d.candidate_id);
      // Re-check eligibility at approval time — the candidate may have changed.
      if (c.assessment?.classification !== CLASSIFICATION.ALLOW_REVIEW || !c.assessment.message_generation_allowed) {
        throw forbidden('Candidate is not eligible for messaging');
      }
      if (c.review_status !== REVIEW_STATUS.APPROVED) throw conflict('Approve the candidate in the review queue before approving a draft');
      const check = checkDraft(d.text, brand, guardrailContext(c, kindOf(d)));
      if (!check.ok) throw conflict('Draft fails communication guardrails and cannot be approved', { violations: check.violations });
      const row = await store.updateDraft(draftId, {
        status: DRAFT_STATUS.APPROVED_NOT_SENT,
        approved_by: user.id,
        approved_at: new Date().toISOString(),
        guardrail_violations: [],
      });
      await audit.record(user.id, 'draft.approved_not_sent', { entityType: 'message_draft', entityId: draftId });
      return row;
    },

    async rejectDraft({ draftId, user }) {
      const d = await store.getDraft(draftId);
      if (!d) throw notFound('Draft not found');
      if (d.status === DRAFT_STATUS.REJECTED) return d;
      // A reply that is posted (or being posted) is withdrawn with "retract", not rejected.
      if (![DRAFT_STATUS.DRAFT, DRAFT_STATUS.APPROVED_NOT_SENT].includes(d.status)) throw conflict('A posted reply cannot be rejected. Delete it instead.');
      const row = await store.updateDraft(draftId, { status: DRAFT_STATUS.REJECTED });
      await audit.record(user.id, 'draft.rejected', { entityType: 'message_draft', entityId: draftId });
      return row;
    },
  };
}
