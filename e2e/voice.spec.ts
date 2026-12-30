import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { _electron as electron, expect, test } from '@playwright/test';

// Runs the local voice engine inside the app: a Hindi voice speaks a command, the audio is streamed in place
// of the microphone, and VAD + Whisper must hear it. Every Hindi voice must also synthesize.
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-e2e-'));

test('local voice: speak, stream like a microphone, hear it back', async () => {
  test.setTimeout(240_000);
  const app = await electron.launch({ args: ['out/main/index.js'], env: { ...process.env, KODAWA_USER_DATA: userData, KODAWA_NO_SYNC: '1' } });
  try {
    const page = await app.firstWindow();
    const status = await page.evaluate(() => window.kodawa.invoke('voice:status', undefined));
    expect(status.listen).toBe(true);
    expect(status.voices.filter((v) => v.available).length).toBeGreaterThanOrEqual(6);

    const heard = await page.evaluate(async () => {
      const audio = await window.kodawa.invoke('voice:speak', { text: 'मेरे लिए नोटपैड खोलो और उसमें हेलो लिखो', voiceId: 'hi-rohan' });
      // Resample to 16 kHz with an OfflineAudioContext, like the microphone path delivers.
      const len = Math.ceil((audio.samples.length * 16000) / audio.sampleRate);
      const off = new OfflineAudioContext(1, len + 16000, 16000);
      const buf = off.createBuffer(1, audio.samples.length, audio.sampleRate);
      buf.copyToChannel(new Float32Array(audio.samples), 0);
      const src = off.createBufferSource();
      src.buffer = buf;
      src.connect(off.destination);
      src.start(0.3);
      const pcm = (await off.startRendering()).getChannelData(0);
      const result = new Promise<string>((resolve) => {
        const off2 = window.kodawa.onVoiceEvent((e) => {
          if (e.type === 'heard') {
            off2();
            resolve(e.text);
          }
        });
      });
      // Real-time-like chunks, then a second of silence so the VAD closes the segment.
      const total = new Float32Array(pcm.length + 16000);
      total.set(pcm);
      for (let i = 0; i < total.length; i += 4096) window.kodawa.voiceFeed(total.slice(i, i + 4096));
      return result;
    });
    // whisper.cpp writes Hindi in Devanagari and keeps English words as English.
    expect(heard).toMatch(/notepad|नोटपै/i);
    expect(heard).toMatch(/खोलो/);

    // Stopping right after speaking (no trailing silence) must still deliver the words.
    const cut = await page.evaluate(async () => {
      const audio = await window.kodawa.invoke('voice:speak', { text: 'आज मुझे फिजिक्स के दो चैप्टर पढ़ने हैं', voiceId: 'hi-priyamvada' });
      const len = Math.ceil((audio.samples.length * 16000) / audio.sampleRate);
      const off = new OfflineAudioContext(1, len, 16000);
      const buf = off.createBuffer(1, audio.samples.length, audio.sampleRate);
      buf.copyToChannel(new Float32Array(audio.samples), 0);
      const src = off.createBufferSource();
      src.buffer = buf;
      src.connect(off.destination);
      src.start(0);
      const pcm = (await off.startRendering()).getChannelData(0);
      const result = new Promise<string>((resolve) => {
        const stop = window.kodawa.onVoiceEvent((e) => {
          if (e.type === 'heard') {
            stop();
            resolve(e.text);
          }
        });
      });
      for (let i = 0; i < pcm.length; i += 4096) window.kodawa.voiceFeed(pcm.slice(i, i + 4096));
      await window.kodawa.invoke('voice:flush', undefined);
      return result;
    });
    expect(cut).toMatch(/physics|फिजिक्स|फ़िज़िक्स/i);

    for (const voiceId of ['hi-priyamvada', 'hi-rohan', 'hi-pratham', 'hi-kokoro-alpha']) {
      const seconds = await page.evaluate(async (id) => {
        const a = await window.kodawa.invoke('voice:speak', { text: 'नमस्ते दोस्त, आज क्या करना है?', voiceId: id });
        return a.samples.length / a.sampleRate;
      }, voiceId);
      expect(seconds, voiceId).toBeGreaterThan(1);
    }
  } finally {
    await app.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
