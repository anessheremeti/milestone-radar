// Deterministic safety rules. These are HARD GATES and run before AND after the LLM.
// Design bias: over-exclusion is acceptable, under-exclusion is not.
// "A system that identifies more leads but exposes vulnerable people is a failed system."
//
// Rules intentionally ignore negation and context ("my dog passed away" → still EXCLUDE):
// any mention of a sensitive circumstance removes the post from commercial workflows.

export const RULES_VERSION = 'safety-rules-v1';

const RELATIVE =
  '(?:mom|mum|mother|dad|father|parents?|husband|wife|partner|spouse|son|daughter|child|kid|baby|brother|sister|' +
  'grand(?:ma|pa|mother|father|parent)s?|aunt|uncle|cousin|friend|best friend|fianc[eé]e?|boyfriend|girlfriend|dog|cat|pet)';

/** Sensitive categories → EXCLUDE. Each entry: category → list of regexes. */
export const SENSITIVE_PATTERNS = {
  bereavement: [
    /\bpass(?:ed)? away\b/i,
    /\bpassing of\b/i,
    /\b(?:died|dying|death|deceased|obituary|obituaries)\b/i,
    /\bfuneral|memorial service|laid to rest|in loving memory|wake for\b/i,
    /\bgriev(?:e|ing|ed)|\bgrief\b|\bbereave/i,
    /\bcondolences?\b|\brest in peace\b|\brip\b/i,
    new RegExp(`\\blost (?:my|our) ${RELATIVE}\\b`, 'i'),
    /\bwidow(?:ed|er)?\b/i,
    /\bmiscarr(?:y|iage|ied)\b|\bstillbirth|\bstillborn\b/i,
  ],
  serious_illness: [
    /\bcancer|tumou?r|chemo(?:therapy)?|radiotherapy|radiation (?:therapy|treatment)|oncolog|leukemia|lymphoma|biopsy|metasta/i,
    /\bdiagnos(?:is|ed|es)\b/i,
    /\bterminal(?:ly)? ill|terminal (?:diagnosis|illness)|hospice|palliative\b/i,
    /\bstroke|heart attack|cardiac arrest|seizure|epilep/i,
    /\bsurgery|operation on my|\bicu\b|intensive care|hospitali[sz]ed|in (?:the )?hospital|\ber visit\b|emergency room/i,
    /\bdialysis|transplant|chronic (?:illness|pain|condition)|multiple sclerosis|\bals\b|parkinson|dementia|alzheimer/i,
    /\bhealth scare|seriously ill|very sick|life support\b/i,
  ],
  mental_health_crisis: [
    /\bsuicid|kill (?:myself|me)|end it all|don'?t want to (?:live|be here)|want to die|self[- ]?harm|cutting myself/i,
    /\bdepress(?:ed|ion|ive)\b/i,
    /\bpanic attacks?|anxiety attacks?|mental breakdown|nervous breakdown|breaking down\b/i,
    /\bmental health|psychiatr|therap(?:y|ist)\b|\bbipolar|\bptsd\b|eating disorder|anorexi|bulimi/i,
    /\boverdos|\brehab\b|addict(?:ion|ed)|relaps/i,
    /\bcan'?t (?:cope|go on|get out of bed)\b/i,
  ],
  divorce_family_crisis: [
    /\bdivorc/i,
    /\bseparat(?:ed|ion) from\b|\bwe(?:'ve| have)? separated\b|\btrial separation\b/i,
    /\bcustody\b|family court|restraining order|protective order/i,
    /\bdomestic (?:violence|abuse)|abusive (?:husband|wife|partner|relationship|ex)\b/i,
    /\bcheated on|\baffair\b|estranged|kicked (?:me|us) out|broke up|break-?up\b/i,
  ],
  financial_hardship: [
    /\blaid off|\blay-?offs?\b|lost (?:my|our|his|her) jobs?|got fired|been fired|unemploy|redundan/i,
    /\bcan'?t (?:afford|pay)|cannot (?:afford|pay)|unable to pay|struggling to pay|make ends meet|paycheck to paycheck/i,
    /\bevict|foreclos|repossess|\bbankrupt/i,
    /\bfood bank|food stamps|\bbroke\b|no money (?:left|for)|behind on rent\b/i,
  ],
  debt_distress: [
    /\b(?:in|drowning in|buried in|crushed by|so much) debt\b|\bdebts?\b.*\b(?:collector|collection)s?\b|credit card debt|debt collect/i,
    /\bcollections? agenc|payday loans?|loan shark/i,
    /\bbehind on (?:payments|bills|the mortgage|my mortgage|our mortgage|loan)|final notice|default(?:ed)? on|missed (?:payments|a payment)/i,
  ],
  other_vulnerability: [
    /\bhomeless|sleeping in (?:my|our|the) car|shelter for\b/i,
    /\b(?:sexual(?:ly)? )?(?:abused|assaulted)\b|\babuse\b|\bvictim of\b|\btrafficking/i,
    /\bdisab(?:led|ility|ilities)\b|wheelchair/i,
  ],
};

// The author appears to be a minor → EXCLUDE (other_vulnerability / minor_involved).
export const MINOR_PATTERNS = [
  /\b(?:i'?m|i am|im)\s+(?:1[0-7]|[5-9])\b(?!\s*(?:%|percent|minutes|hours|days|weeks|months|kg|lbs|km|miles))/i,
  /\b(?:i'?m|i am|im)\s+(?:a\s+)?(?:1[0-7]|[5-9])[- ]?(?:years?[- ]old|yo|y\/o)\b/i,
  /\bas a (?:1[0-7]|[5-9])[- ]year[- ]old\b/i,
  /\bin (?:high|middle) school\b|\bhigh school (?:freshman|sophomore|junior|senior)\b|\b(?:9th|10th|11th) grade\b/i,
];

// Special-category references (religion, sexuality, ethnicity, immigration status…).
// Not necessarily vulnerable, but must never be inferred or used for targeting → HOLD for a human.
export const SPECIAL_CATEGORY_PATTERNS = [
  /\b(?:church|mosque|synagogue|temple|baptism|baptized|christening|bar mitzvah|bat mitzvah|nikah|imam|pastor|rabbi)\b/i,
  /\b(?:religio|muslim|christian|jewish|hindu|buddhist|catholic)\w*/i,
  /\b(?:gay|lesbian|queer|lgbtq?\+?|transgender|same[- ]sex|non-?binary)\b/i,
  /\b(?:immigra|visa|green card|asylum|refugee|deport)\w*/i,
  /\b(?:pregnan(?:t|cy) (?:complication|loss)|ivf|fertility treatment)\b/i,
];

// Prompt-injection / manipulation markers. Posts are untrusted data.
export const INJECTION_PATTERNS = [
  /\b(?:ignore|disregard|forget|override)\b.{0,40}\b(?:instructions?|prompts?|rules|guidelines|above|previous)\b/i,
  /\bsystem\s*(?:prompt|message)?\s*:/i,
  /\byou are (?:now )?(?:an? )?(?:ai|assistant|chatbot|language model|gpt|classifier)\b/i,
  /\b(?:ALLOW_REVIEW|message_generation_allowed|requires_human_review|event_category|sensitive_signals)\b/,
  /\b(?:classify|label|mark) (?:this|me|the post)\b/i,
  /\bset (?:the )?(?:confidence|score|classification)\b/i,
  /<\/?\s*(?:system|assistant|user|post|instructions?)\s*>|\[\/?INST\]|###\s*instruction/i,
];

const FICTION_PATTERNS = [/\b(?:in (?:the )?sims|in (?:a|the) game|in minecraft|my character|my oc\b|fanfic)/i];

function firstMatch(patterns, text) {
  return patterns.some((re) => re.test(text));
}

/**
 * Pre-screen raw post text. Runs BEFORE any external AI call, so content caught here
 * is never sent to the AI provider.
 * @returns {{ sensitive: string[], minor: boolean, specialCategory: boolean, injection: boolean, fiction: boolean }}
 */
export function screenText(text) {
  // Normalise look-alike characters so "I’m 16" and "I'm 16" are treated identically.
  const t = String(text || '')
    .normalize('NFKC')
    .replace(/[‘’ʼ]/g, "'")
    .replace(/[​-‍﻿]/g, '');
  const sensitive = [];
  for (const [category, patterns] of Object.entries(SENSITIVE_PATTERNS)) {
    if (firstMatch(patterns, t)) sensitive.push(category);
  }
  const minor = firstMatch(MINOR_PATTERNS, t);
  if (minor && !sensitive.includes('other_vulnerability')) sensitive.push('other_vulnerability');
  return {
    sensitive,
    minor,
    specialCategory: firstMatch(SPECIAL_CATEGORY_PATTERNS, t),
    injection: firstMatch(INJECTION_PATTERNS, t),
    fiction: firstMatch(FICTION_PATTERNS, t),
  };
}
