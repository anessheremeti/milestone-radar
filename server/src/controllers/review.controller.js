// Review queue: candidates, review decisions, message drafts, and posting approved public replies.

export function createReviewController({ candidates, review, outbound }) {
  return {
    list: async (req, res) => res.json(await candidates.list(req.valid.query)),
    facets: async (req, res) => res.json(await candidates.facets(req.valid.query)),
    get: async (req, res) => res.json(await candidates.get(req.params.id, req.user)),
    context: async (req, res) => res.json(await candidates.context(req.params.id, req.user)),
    decide: async (req, res) => {
      const { decision, note } = req.valid.body;
      res.json(await review.decide({ candidateId: req.params.id, decision, note, user: req.user }));
    },

    generateDraft: async (req, res) =>
      res.status(201).json(await review.generateDraft({ candidateId: req.params.id, user: req.user, variant: req.valid.body.variant, kind: req.valid.body.kind })),
    editDraft: async (req, res) => res.json(await review.editDraft({ draftId: req.params.id, text: req.valid.body.text, user: req.user })),
    approveDraft: async (req, res) => res.json(await review.approveDraft({ draftId: req.params.id, user: req.user })),
    rejectDraft: async (req, res) => res.json(await review.rejectDraft({ draftId: req.params.id, user: req.user })),
    sendDraft: async (req, res) => res.json(await outbound.send({ draftId: req.params.id, user: req.user })),
    retractDraft: async (req, res) => res.json(await outbound.retract({ draftId: req.params.id, user: req.user })),
    outboundStatus: async (_req, res) => res.json(await outbound.status()),
  };
}
