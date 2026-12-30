/** Phrases Whisper tends to invent for silence or noise. */
const NOISE = /^(?:thank you|thanks for watching|please subscribe|subscribe|you|bye|धन्यवाद|शुक्रिया|सब्सक्राइब(?: करें)?|\[[^\]]*\]|\([^)]*\))[\s.!।,]*$/i;

/**
 * Cleans a transcript: cuts runaway repetition ("English, English, English..."), drops invented
 * noise phrases and empty results. Returns '' when nothing usable is left.
 */
export function cleanTranscript(raw: string): string {
  let text = raw.replace(/\s+/g, ' ').trim();
  // A word or short phrase repeated 3+ times in a row is kept once.
  // (JavaScript's \b only knows ASCII letters, so word edges are Unicode lookarounds.)
  text = text.replace(/(?<![\p{L}\p{M}])([\p{L}\p{M}'’]+(?:\s+[\p{L}\p{M}'’]+){0,3})(?:[\s,.।]+\1(?![\p{L}\p{M}])){2,}/giu, '$1');
  text = text.replace(/\s+([,.!?।])/g, '$1').trim();
  if (!text || NOISE.test(text)) return '';
  return text;
}
