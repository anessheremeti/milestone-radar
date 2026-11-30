// Deterministic guardrails applied to EVERY draft (AI-generated or human-edited).
// A draft that fails cannot be approved — human approval does not make a prohibited message permissible.
//
// Checks run on a NORMALISED copy of the text, so typographic variants cannot slip past a rule:
// models (and people pasting from editors) produce curly apostrophes (don’t), non-breaking
// hyphens (risk‑free), full-width letters and zero-width characters.

const DASHES = /[‐-―−﹘﹣－]/g; // hyphen, non-breaking hyphen, en/em dash, minus…
const QUOTES_SINGLE = /[‘’‚‛′＇]/g;
const QUOTES_DOUBLE = /[“”„‟″＂]/g;
const INVISIBLE = /[​-‍⁠﻿­]/g; // zero-width chars, soft hyphen
const SPACES = /[  -   　]/g;

/** Canonical form used for matching only (never shown). */
export function normalizeForChecks(text) {
  return String(text || '')
    .normalize('NFKC')
    .replace(INVISIBLE, '')
    .replace(DASHES, '-')
    .replace(QUOTES_SINGLE, "'")
    .replace(QUOTES_DOUBLE, '"')
    .replace(SPACES, ' ');
}

/**
 * Light clean-up of model output before it is stored and shown: plain hyphens/spaces (so the text
 * copies cleanly into any channel), no invisible characters, tidy whitespace. Wording is untouched.
 */
export function cleanDraftText(text) {
  return String(text || '')
    .normalize('NFC')
    .replace(INVISIBLE, '')
    .replace(/[‐‑]/g, '-')
    .replace(SPACES, ' ')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Rules for every kind of suggestion.
const COMMON_RULES = [
  { id: 'urgency', re: /\b(?:act (?:now|fast|today)|limited[- ]time|today only|don'?t wait|hurry|last chance|before it'?s too late|expires? (?:soon|today)|while (?:it|they) lasts?|right away|immediately)\b/i, msg: 'Uses urgency or pressure' },
  { id: 'guarantee', re: /\b(?:guarantee[ds]?|risk[- ]?free|promise[ds]?|no[- ]brainer|100%|best (?:rates?|price|deal)|cheapest|save (?:up to|\$|€)|you(?:'ll| will) never (?:have to )?worry)/i, msg: 'Makes unsupported claims or promises' },
  { id: 'fear', re: /\b(?:die[ds]?|death|dead|dying|passe?s? away|funeral|accident|tragedy|worst[- ]case|if something (?:happens|were to happen)|leave (?:your|them|your family) with nothing|protect (?:them|your family) before|protect what matters most)\b/i, msg: 'References death, harm, or fear' },
  { id: 'assumption', re: /\b(?:you (?:need|must|should (?:get|buy))|your family deserves|can you afford|you can'?t afford|as a (?:new )?(?:parent|homeowner|business owner), you|people like you|your loved ones)\b/i, msg: 'Assumes needs or circumstances' },
  // Referring honestly to the public post is allowed; implying ongoing tracking or profiling is not.
  { id: 'monitoring', re: /\b(?:we(?:'ve| have)? been (?:following|watching|monitoring|tracking)|(?:i|we) (?:keep|kept) an eye on|our (?:system|tool|algorithm|ai|software) (?:found|flagged|detected|noticed)|we (?:track|monitor) (?:your|people)|based on your (?:profile|activity|posts))\b/i, msg: 'Implies monitoring or profiling of the person' },
  { id: 'familiarity', re: /\b(?:long time no see|remember me|as (?:your|a) friend|hey (?:buddy|friend))\b/i, msg: 'Pretends to know the person' },
  { id: 'sensitive', re: /\b(?:illness|cancer|sick|disease|diagnos\w*|divorce|debt|unemploy\w*|grief|loss)\b/i, msg: 'Mentions a sensitive topic' },
  { id: 'contact_data', re: /https?:\/\/|www\.|\b\d{3}[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b|[\w.+-]+@[\w-]+\.\w+/i, msg: 'Contains links or contact details' },
  { id: 'placeholder', re: /\[(?:email|link|mention|phone|address)\]/i, msg: 'Repeats a redaction placeholder from the post' },
  { id: 'emoji', re: /\p{Extended_Pictographic}/u, msg: 'Contains emojis' },
];

// A public reply is conversation, not advertising: no product pitch in someone else's thread.
const PUBLIC_REPLY_RULES = [
  { id: 'sales_pitch', re: /\b(?:insurance|insurer|polic(?:y|ies)|premiums?|coverage|cover|quotes?|sign up|buy|purchase (?:a|our)|discount|our (?:products?|services?|offer)|dm (?:me|us)|message (?:me|us)|contact (?:me|us))\b/i, msg: 'Pitches a product or asks for contact in a public reply' },
];

// Accepted low-pressure opt-outs (matched on the normalised text).
const OPT_OUT =
  /\b(?:no[- ](?:pressure|obligation)|no need to (?:reply|respond|answer)|no (?:reply|response|answer) (?:is )?(?:needed|necessary|required|expected)|(?:you )?(?:don'?t|do not) (?:need|have) to (?:reply|respond|answer)|feel free to ignore|(?:totally|perfectly|completely) fine (?:to|if)|only if (?:it'?s|it is) useful|if (?:it'?s|it is) ever useful|happy to leave it)\b/i;

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Per-kind limits. 300 is Bluesky's post limit (graphemes), so a public reply always fits. */
export const DRAFT_LIMITS = Object.freeze({
  direct_message: { max: 600, min: 40 },
  public_reply: { max: 300, min: 15 },
});

const graphemes = (t) => [...new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(t)].length;
const words = (t) => t.toLowerCase().match(/[\p{L}\p{N}']+/gu) || [];

/** True if `text` repeats a run of `n` consecutive words from `source` (verbatim quoting). */
export function quotesSource(text, source, n = 7) {
  const src = words(normalizeForChecks(source));
  if (src.length < n) return false;
  const grams = new Set();
  for (let i = 0; i + n <= src.length; i += 1) grams.add(src.slice(i, i + n).join(' '));
  const out = words(text);
  for (let i = 0; i + n <= out.length; i += 1) if (grams.has(out.slice(i, i + n).join(' '))) return true;
  return false;
}

/**
 * @param {string} text
 * @param {{companyName: string, senderSignature?: string}} brand
 * @param {{ kind?: 'direct_message'|'public_reply', sourceText?: string }} [opts]
 *   sourceText: the (redacted) post the suggestion responds to — used to block verbatim quoting.
 * @returns {{ ok: boolean, violations: {id: string, message: string}[] }}
 */
export function checkDraft(text, brand = { companyName: 'AMANET' }, { kind = 'direct_message', sourceText = '' } = {}) {
  const t = normalizeForChecks(text);
  const rules = kind === 'public_reply' ? [...COMMON_RULES, ...PUBLIC_REPLY_RULES] : COMMON_RULES;
  const violations = rules.filter((r) => r.re.test(t)).map(({ id, msg }) => ({ id, message: msg }));

  if (kind === 'direct_message') {
    if (!new RegExp(`\\b${escapeRe(normalizeForChecks(brand.companyName))}\\b`).test(t)) {
      violations.push({ id: 'identification', message: `Must clearly identify ${brand.companyName}` });
    }
    // The signature must be present exactly — a misspelt company name in the sign-off ("AMANUT") is a
    // misidentification, not a typo to forgive.
    if (brand.senderSignature && !t.trimEnd().endsWith(normalizeForChecks(brand.senderSignature).trim())) {
      violations.push({ id: 'signature', message: `Must end with the signature "${brand.senderSignature}"` });
    }
    if (!OPT_OUT.test(t)) violations.push({ id: 'opt_out', message: 'Must include a clear low-pressure opt-out' });
  }
  if (sourceText && quotesSource(t, sourceText)) violations.push({ id: 'quotes_post', message: "Quotes the person's post word for word" });

  const { max, min } = DRAFT_LIMITS[kind] || DRAFT_LIMITS.direct_message;
  const len = graphemes(t.trim());
  if (len > max) violations.push({ id: 'length', message: `Longer than ${max} characters` });
  if (len < min) violations.push({ id: 'length', message: 'Too short to be a meaningful message' });
  return { ok: violations.length === 0, violations };
}
