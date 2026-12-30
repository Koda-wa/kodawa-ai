/** Small word-overlap helpers, used to skip imported text the app already knows. */

const STOP = new Set(['the', 'and', 'for', 'with', 'are', 'you', 'your', 'not', 'but', 'all', 'any', 'can', 'has', 'have', 'this', 'that', 'from', 'into', 'its', 'was', 'his', 'her', 'their', 'will', 'use', 'via', 'per', 'out']);

export function tokens(text: string): string[] {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/https?:\/\/\S+/g, ' ')
    .split(/[^\p{L}\p{N}\p{M}]+/u)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

/** Share of `part`'s words that also appear in `known` (0 to 1). */
export function containment(part: string, known: Set<string>): number {
  const words = tokens(part);
  if (!words.length) return 1;
  return words.filter((w) => known.has(w)).length / words.length;
}

/** Lines of `text` that are mostly new compared with `knownText` (lines of one word are dropped). */
export function novelLines(text: string, knownText: string, threshold = 0.6): string[] {
  const known = new Set(tokens(knownText));
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => tokens(l).length >= 2 && containment(l, known) < threshold);
}
