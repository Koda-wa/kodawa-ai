/** Marks the hidden Devanagari copy of a voice reply, used only for speech. */
export const SAY_MARKER = '<<say>>';

/** Splits a reply into the text to show and the text to speak. */
export function splitSpoken(text: string): { shown: string; spoken: string } {
  const i = text.indexOf(SAY_MARKER);
  if (i < 0) return { shown: text, spoken: text };
  const shown = text.slice(0, i).trim();
  const spoken = text.slice(i + SAY_MARKER.length).trim();
  return { shown, spoken: spoken || shown };
}

/** While a reply streams, hide the speech line as soon as its marker starts to appear. */
export function visiblePart(text: string): string {
  const i = text.indexOf(SAY_MARKER);
  if (i >= 0) return text.slice(0, i).trimEnd();
  for (let n = SAY_MARKER.length - 1; n > 0; n--) {
    if (text.endsWith(SAY_MARKER.slice(0, n))) return text.slice(0, -n);
  }
  return text;
}
