import { describe, expect, it } from 'vitest';
import { afterWakeWord, speakableSentences } from '../src/renderer/src/voice';

describe('afterWakeWord', () => {
  it.each([
    ['Kodawa, open my website.', 'open my website.'],
    ['hey kodava open notepad', 'open notepad'],
    ['Jarvis: what time is it?', 'what time is it?'],
    ['Kodawa.', ''],
    ['कोड़ावा, मेरी वेबसाइट खोलो.', 'मेरी वेबसाइट खोलो.'],
    ['Oh, Dawa, open notepad', 'open notepad'],
  ])('%s -> %s', (input, out) => expect(afterWakeWord(input, true)).toBe(out));

  it('ignores speech without the wake word when wake mode is on', () => {
    expect(afterWakeWord('open my website', true)).toBeNull();
    expect(afterWakeWord('open my website', false)).toBe('open my website');
  });
});

describe('speakableSentences', () => {
  it('drops code, links and markdown and splits Hindi and English sentences', () => {
    const s = speakableSentences('**Done!** Opened [kodawa.dev](https://kodawa.dev).\n\n```js\nconsole.log(1)\n```\nकाम हो गया। Kuch aur?');
    expect(s).toEqual(['Done!', 'Opened kodawa.dev.', 'काम हो गया।', 'Kuch aur?']);
  });
});

import { splitSpoken, visiblePart } from '../src/shared/speech';

describe('hidden speech line', () => {
  const reply = 'Arre Alex bhai, kya haal hai?\n<<say>> अरे एलेक्स भाई, क्या हाल है?';
  it('shows Hinglish and speaks Devanagari', () => {
    expect(splitSpoken(reply)).toEqual({ shown: 'Arre Alex bhai, kya haal hai?', spoken: 'अरे एलेक्स भाई, क्या हाल है?' });
    expect(splitSpoken('Just text')).toEqual({ shown: 'Just text', spoken: 'Just text' });
  });
  it('hides the marker while it streams in', () => {
    expect(visiblePart('Kya haal hai?\n<<sa')).toBe('Kya haal hai?\n');
    expect(visiblePart(reply)).toBe('Arre Alex bhai, kya haal hai?');
  });
});

import { cleanTranscript } from '../src/shared/transcript';

describe('cleanTranscript', () => {
  it('cuts runaway repetition', () => {
    expect(cleanTranscript('the output, like, English, English, English, English, English')).toBe('the output, like, English');
    expect(cleanTranscript('हाँ हाँ हाँ हाँ ठीक है')).toBe('हाँ ठीक है');
  });
  it('drops invented noise phrases and keeps real speech', () => {
    expect(cleanTranscript('Thank you.')).toBe('');
    expect(cleanTranscript('धन्यवाद।')).toBe('');
    expect(cleanTranscript('मेरे लिए notepad खोलो')).toBe('मेरे लिए notepad खोलो');
  });
});
