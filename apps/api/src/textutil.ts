const STOPWORDS = new Set(
  `a about above after again against all am an and any are as at be because been before being below between both but by
  can could did do does doing down during each few for from further had has have having he her here hers herself him himself
  his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours
  ourselves out over own same she should so some such than that the their theirs them themselves then there these they this
  those through to too under until up very was we were what when where which while who whom why will with would you your
  yours yourself yourselves tell show give find please document documents doc docs file files say says said mention mentions
  according regarding whats there's what's does anything something`
    .split(/\s+/)
    .filter(Boolean),
);

/** Lowercased word tokens (letters/digits), stopwords removed. */
export function contentTokens(text: string): string[] {
  const words = text.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+(?:[.,][\p{N}]+)*/gu) ?? [];
  return words.filter((w) => (w.length > 1 || /\d/.test(w)) && !STOPWORDS.has(w));
}

/** A light suffix-stripping stemmer, good enough for overlap scoring. */
export function stem(word: string): string {
  if (word.length <= 4 || /\d/.test(word)) return word;
  return word
    .replace(/(ational|tional)$/, "te")
    .replace(/(ization|isation)$/, "ize")
    .replace(/(iveness|fulness|ousness)$/, "")
    .replace(/(ations?|ments?|ness|ities|ity|ingly|edly|ings?|ies|ied|ed|es|ly|s)$/, "")
    .replace(/(.)\1$/, "$1");
}

/**
 * Normalisation used to verify that a quote occurs in a passage: case,
 * whitespace, typographic quotes/dashes, table pipes and the tag-escape
 * character are all ignored, so formatting differences don't cause false
 * rejections while any change of words still does.
 */
export function normalizeForMatch(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/‹/g, "<")
    .replace(/[‘’‛′]/g, "'")
    .replace(/[“”‟″]/g, '"')
    .replace(/[‐-―−]/g, "-")
    .replace(/[|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
