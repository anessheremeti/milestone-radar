// Offline draft templates (used when AI_PROVIDER=offline, and as a safe fallback when an AI draft
// fails guardrails). Each passes checkDraft() by construction — enforced by tests.

const OPENERS = {
  home_purchase: ['Congratulations on the new home', 'Congratulations on getting the keys'],
  marriage: ['Congratulations on the wedding', 'Congratulations to you both'],
  new_business: ['Congratulations on launching your business', 'Congratulations on the new venture'],
  new_family_responsibilities: ['Congratulations on the new addition to your family', 'Congratulations on your growing family'],
  other_life_transition: ['Congratulations on the new chapter', 'Best wishes with the new chapter'],
};

const BODIES = [
  (c) =>
    `Hi, I'm with ${c}, a life insurance company. %OPENER%! Some people find it helpful to review their financial planning around milestones like this, and if you'd ever like general information, I'm happy to share some. No need to reply. Wishing you all the best.`,
  (c) =>
    `Hello from ${c}, a life insurance provider. %OPENER%. If it's ever useful, we have plain-language guides on how life insurance works, with no obligation at all. Totally fine to ignore this message. All the best.`,
  (c) =>
    `Hi there, I work at ${c}, an insurance company. %OPENER%! If you ever want to talk through how life insurance fits into planning for a milestone like this, I'm glad to answer general questions. No pressure whatsoever.`,
];

export function templateDraft({ category, variant = 0, brand }) {
  const openers = OPENERS[category] || OPENERS.other_life_transition;
  const opener = openers[variant % openers.length];
  const body = BODIES[variant % BODIES.length](brand.companyName).replace('%OPENER%', opener);
  return { message: `${body}\n\n${brand.senderSignature}`, tone_notes: 'Template draft: general acknowledgement, explicit opt-out, no assumptions.' };
}

export const TEMPLATE_VARIANTS = BODIES.length;

// Public replies: short, conversational, no product mention (see PUBLIC_REPLY_RULES).
const REPLY_CLOSERS = ['That is a big milestone. Wishing you all the best!', 'Wishing you many happy moments ahead.', 'Enjoy this new chapter, and all the best with it.'];

export function templateReply({ category, variant = 0 }) {
  const openers = OPENERS[category] || OPENERS.other_life_transition;
  const message = `${openers[variant % openers.length]}! ${REPLY_CLOSERS[variant % REPLY_CLOSERS.length]}`;
  return { message, tone_notes: 'Template reply: warm, general congratulations; no product mention.' };
}

/** Template for either kind of suggestion. Each passes checkDraft() for its kind — enforced by tests. */
export function templateFor({ kind, category, variant = 0, brand }) {
  return kind === 'public_reply' ? templateReply({ category, variant }) : templateDraft({ category, variant, brand });
}
