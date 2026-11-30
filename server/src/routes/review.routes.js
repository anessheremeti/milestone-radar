import { Router } from 'express';
import { requireRole } from '../middleware/auth.js';
import { asyncHandler as h, validate } from '../middleware/http.js';
import { CandidateQuerySchema, DraftEditSchema, DraftGenerateSchema, ReviewDecisionSchema, SendConfirmSchema } from '../validators/requests.js';

/** Mounted at /candidates. */
export function candidateRoutes(c) {
  const r = Router();
  r.get('/', requireRole('analyst'), validate({ query: CandidateQuerySchema }), h(c.list));
  r.get('/facets', requireRole('analyst'), validate({ query: CandidateQuerySchema }), h(c.facets)); // before /:id
  r.get('/:id', requireRole('analyst'), h(c.get));
  r.get('/:id/context', requireRole('reviewer'), h(c.context));
  r.post('/:id/review', requireRole('reviewer'), validate({ body: ReviewDecisionSchema }), h(c.decide));
  r.post('/:id/drafts', requireRole('reviewer'), validate({ body: DraftGenerateSchema }), h(c.generateDraft));
  return r;
}

/**
 * Mounted at /drafts. The only outbound action is posting an approved PUBLIC REPLY (and deleting it
 * again), each requiring { confirm: true }. There is no endpoint that sends direct messages.
 */
export function draftRoutes(c) {
  const r = Router();
  r.patch('/:id', requireRole('reviewer'), validate({ body: DraftEditSchema }), h(c.editDraft));
  r.post('/:id/approve', requireRole('reviewer'), h(c.approveDraft));
  r.post('/:id/reject', requireRole('reviewer'), h(c.rejectDraft));
  r.post('/:id/send', requireRole('reviewer'), validate({ body: SendConfirmSchema }), h(c.sendDraft));
  r.post('/:id/retract', requireRole('reviewer'), validate({ body: SendConfirmSchema }), h(c.retractDraft));
  return r;
}

/** Mounted at /outbound: mode and remaining hourly sends, for the UI. */
export function outboundRoutes(c) {
  const r = Router();
  r.get('/status', requireRole('analyst'), h(c.outboundStatus));
  return r;
}
