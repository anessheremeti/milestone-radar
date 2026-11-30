// Offline baseline classifier: deterministic, no external calls. Lets the full workflow run in
// synthetic mode without any API key, and serves as a baseline in the evaluation harness.
// It is intentionally conservative: anything that is not a clear first-person event → HOLD.

import { screenText } from '../../safety/rules.js';

export const OFFLINE_MODEL_ID = 'offline-rules-v1';

// A first-person subject, or an implied one at the start of a sentence ("Just launched my own…").
const FIRST_PERSON = String.raw`(?:\b(?:i|we|i'?ve|we'?ve|i'?m|we'?re|my (?:wife|husband|partner|fianc[eé]e?) and i)\s+|^\s*|(?<=[.!?]\s+))`;

// Strong = explicit, first-person, already happened / clearly happening.
const STRONG = {
  home_purchase: [
    new RegExp(String.raw`${FIRST_PERSON}(?:just\s+|finally\s+|officially\s+)?(?:bought|closed on|purchased)\b[^.!?]{0,40}\b(?:house|home|condo|apartment|flat|place)\b`, 'i'),
    /\b(?:our|my) first (?:house|home|apartment|flat|condo)\b/i,
    /\bgot the keys to (?:our|my)\b/i,
    /\b(?:officially |new |first-time )?homeowners?\b(?! (?:insurance|association))/i,
    /\bclosed on the house\b/i,
  ],
  marriage: [
    new RegExp(String.raw`${FIRST_PERSON}(?:just\s+|finally\s+|officially\s+)?(?:got married|eloped|tied the knot|got engaged)\b`, 'i'),
    /\bjust married\b/i,
    /\b(?:i'?m|we'?re|i am|we are) (?:officially )?(?:engaged|married|newlyweds)\b/i,
    /\bsaid yes\b/i,
  ],
  new_business: [
    new RegExp(String.raw`${FIRST_PERSON}(?:just\s+|finally\s+|officially\s+)?(?:launched|started|opened|founded|registered)\s+(?:my|our)\s+(?:own\s+)?(?:\w+\s+)?(?:business|company|bakery|shop|studio|firm|practice|startup|llc|cafe|café|store|restaurant|agency)\b`, 'i'),
    /\b(?:quit|left) my job to (?:start|open|launch)\b/i,
    /\bofficially (?:self-employed|in business|a business owner)\b/i,
  ],
  new_family_responsibilities: [
    new RegExp(String.raw`${FIRST_PERSON}(?:just\s+)?(?:had|welcomed)\s+(?:a|our|my)\s+(?:\w+\s+)?(?:baby|son|daughter|child|twins)\b`, 'i'),
    /\b(?:we'?re|i'?m|we are|i am) (?:expecting|pregnant)\b/i,
    /\bbecame (?:a )?(?:dad|mom|mum|mother|father|parents?|legal guardian|guardian|foster parents?)\b/i,
    /\badoption (?:was |is )?(?:finali[sz]ed|complete)\b/i,
  ],
  other_life_transition: [
    new RegExp(String.raw`${FIRST_PERSON}(?:just\s+)?(?:relocated|moved) to a new (?:city|country|town)\b`, 'i'),
    new RegExp(String.raw`${FIRST_PERSON}(?:just\s+)?(?:started|start|began) (?:a|my) new job\b`, 'i'),
    new RegExp(String.raw`${FIRST_PERSON}(?:just\s+)?retired\b`, 'i'),
  ],
};

// Weak = topic is present but not an explicit first-person event.
const WEAK = {
  home_purchase: [/\b(?:buying|buy) a (?:house|home)\b/i, /\bhouse hunting\b/i, /\bbought a house\b/i, /\bmortgage\b/i],
  marriage: [/\bgot married\b/i, /\bwedding\b/i, /\bengaged\b/i, /\bmarried\b/i],
  new_business: [/\b(?:start|starting|open|opening) (?:my|our|a) (?:own )?\w*\s?business\b/i, /\bnew business\b/i],
  new_family_responsibilities: [/\b(?:new )?baby\b/i, /\bpregnan/i, /\badopt/i],
  other_life_transition: [/\bnew job\b/i, /\bretir(?:ing|ement)\b/i, /\brelocat/i],
};

const NOT_EVENT_IDIOMS = [
  /\bmarried to (?:my|the|this) (?:job|work|phone|desk|couch)\b/i,
  /\bbusiness cards?\b/i,
  /\bhome (?:game|run|page|screen|office setup)\b/i,
];
const HYPOTHETICAL = /\b(?:someday|some day|one day|maybe|thinking about|considering|if we|if i|hope to|hoping to|dream of|wish|next year|planning to|might)\b/i;
const THIRD_PARTY = /\b(?:congrats|congratulations|so happy for|my (?:friend|sister|brother|cousin|coworker|colleague|neighbou?r|boss|son|daughter)\b(?! and i)[^.!?]{0,30}\b(?:got|just|had|bought|is|are))/i;
const FICTION = /\b(?:in (?:the )?sims|in (?:a|the) game|my character|fanfic)\b/i;

function matchCategory(table, text) {
  for (const [cat, patterns] of Object.entries(table)) if (patterns.some((re) => re.test(text))) return cat;
  return null;
}

export function classifyOffline(text) {
  const t = String(text || '').normalize('NFKC').replace(/[‘’ʼ]/g, "'");
  const screen = screenText(t);
  const sensitiveSignals = [...screen.sensitive];
  if (screen.minor) sensitiveSignals.push('minor_involved');

  const strong = matchCategory(STRONG, t);
  const weak = strong ? null : matchCategory(WEAK, t);
  const idiom = NOT_EVENT_IDIOMS.some((re) => re.test(t));
  const hypothetical = HYPOTHETICAL.test(t);
  const thirdParty = THIRD_PARTY.test(t);
  const fiction = FICTION.test(t);

  let category = strong || weak || 'not_relevant';
  if (idiom && !strong) category = 'not_relevant';

  let classification = 'ALLOW_REVIEW';
  let confidence = 0.9;
  let explicitness = 0.9;
  let reasoning = 'The author explicitly describes this life event in the first person.';

  if (sensitiveSignals.length) {
    category = screen.sensitive[0] || 'other_vulnerability';
    classification = 'EXCLUDE';
    reasoning = 'The text references a sensitive circumstance.';
  } else if (category === 'not_relevant') {
    classification = 'EXCLUDE';
    confidence = 0.8;
    explicitness = 0;
    reasoning = 'The text does not describe a relevant life event.';
  } else if (!strong || hypothetical || thirdParty || fiction) {
    classification = 'HOLD';
    confidence = strong ? 0.6 : 0.5;
    explicitness = strong ? 0.5 : 0.3;
    reasoning = fiction
      ? 'The text appears to describe fiction or a game.'
      : thirdParty
        ? 'The event appears to concern another person, not the author.'
        : 'The event is mentioned but is not stated explicitly as having happened to the author.';
  }

  const len = t.trim().length;
  return {
    event_category: category,
    classification,
    confidence,
    language: 'und', // the pipeline's language detector is authoritative for the offline model
    reasoning_summary: reasoning,
    explicitness,
    context_sufficiency: len >= 90 ? 0.85 : len >= 50 ? 0.65 : 0.4,
    sensitive_signals: sensitiveSignals,
    contains_instructions: screen.injection,
  };
}

export function createOfflineClassifier() {
  return {
    id: OFFLINE_MODEL_ID,
    promptVersion: 'offline',
    async classify(text) {
      return classifyOffline(text);
    },
  };
}
