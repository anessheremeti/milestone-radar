// Lightweight, dependency-free language identification by stop-word frequency.
// Good enough to prioritise English and drop clearly non-English posts; extensible by adding
// stop-word lists. Combined with the platform-declared `langs` field.

const STOPWORDS = {
  en: 'the and to of a in is it you that we i my our for on with was this be just are have so at but not me all',
  es: 'el la de que y en los las un una por con para es mi nuestra nuestro muy estamos acabamos del se lo',
  de: 'der die das und ist nicht ich wir ein eine zu mit auf für unser unsere haben sind es den dem',
  fr: 'le la les et est je nous un une de des pour avec pas mon notre sur dans que qui sont',
  it: 'il la di che e un una per con non sono siamo mio nostra nostro gli del della',
  pt: 'o a os as de que e um uma para com não meu nossa nosso estamos somos do da',
  sq: 'dhe të në një për me është jam jemi u sot faleminderit gjithëve shumë që nga ka do',
};

const SETS = Object.fromEntries(Object.entries(STOPWORDS).map(([k, v]) => [k, new Set(v.split(' '))]));

export function detectLanguage(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/https?:\/\/\S+|@[\w.-]+/g, ' ')
    .split(/[^\p{L}']+/u)
    .filter(Boolean);
  if (words.length < 3) return { language: 'und', confidence: 0 };
  let best = 'und';
  let bestScore = 0;
  let second = 0;
  for (const [lang, set] of Object.entries(SETS)) {
    const score = words.filter((w) => set.has(w)).length / words.length;
    if (score > bestScore) {
      second = bestScore;
      bestScore = score;
      best = lang;
    } else if (score > second) second = score;
  }
  if (bestScore < 0.08) return { language: 'und', confidence: bestScore };
  return { language: best, confidence: Math.min(1, bestScore - second + 0.5) };
}

/**
 * Decide whether a post is in the target language. The platform-declared language is a hint;
 * the detector is the tie-breaker. Unknown/too-short text passes only if declared as target.
 */
export function resolveLanguage({ text, langs = [] }, target = 'en') {
  const detected = detectLanguage(text);
  const declared = langs.map((l) => String(l).toLowerCase().split('-')[0]);
  let language = detected.language;
  if (language === 'und' && declared.length) language = declared[0];
  const inTarget = language === target && (declared.length === 0 || declared.includes(target));
  return { language, declared, detected: detected.language, inTarget };
}
