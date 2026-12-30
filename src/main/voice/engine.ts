import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import type { VoiceInfo, VoiceStatus } from '@shared/ipc-types';
import { cleanTranscript } from '@shared/transcript';
import { transcribeWhisperCpp, warmUpWhisper, whisperAvailable } from './whisper-server';

/*
 * Local speech, no credits: Silero VAD finds where speech starts and ends, Whisper turbo turns it into
 * text, Piper / Kokoro speak replies. Everything runs on this PC.
 *
 * Whisper runs in English mode: Hindi speech comes out as English text with the same meaning. The
 * Hindi-script output of this sherpa-onnx build drops parts of some letters, which the model then
 * misreads; English text avoids that and is understood just as well by the chat models.
 */

const nodeRequire = createRequire(import.meta.url);
type Sherpa = typeof import('sherpa-onnx-node');

export const VOICE_DIR = process.env.KODAWA_VOICE_DIR ?? path.join(os.homedir(), '.kodawa', 'voice-models');
const SAMPLE_RATE = 16000;

interface VoiceDef extends VoiceInfo {
  build: (dir: string) => object;
  sid: number;
  files: string[];
}

const piper = (name: string, label: string): VoiceDef => {
  const d = `vits-piper-hi_IN-${name}-medium`;
  return {
    id: `hi-${name}`,
    label,
    lang: 'hi',
    sid: 0,
    files: [d],
    build: (dir) => ({
      model: { vits: { model: path.join(dir, d, `hi_IN-${name}-medium.onnx`), tokens: path.join(dir, d, 'tokens.txt'), dataDir: path.join(dir, d, 'espeak-ng-data') }, numThreads: 4 },
      maxNumSentences: 1,
    }),
  };
};

const KOKORO = 'kokoro-int8-multi-lang-v1_0';
const kokoro = (id: string, label: string, sid: number, lang: 'hi' | 'en'): VoiceDef => ({
  id,
  label,
  lang,
  sid,
  files: [KOKORO],
  build: (dir) => {
    const k = path.join(dir, KOKORO);
    return {
      model: {
        kokoro: {
          model: path.join(k, 'model.int8.onnx'),
          voices: path.join(k, 'voices.bin'),
          tokens: path.join(k, 'tokens.txt'),
          dataDir: path.join(k, 'espeak-ng-data'),
          lexicon: path.join(k, 'lexicon-us-en.txt'),
          lang: lang === 'hi' ? 'hi' : 'en-us',
        },
        numThreads: 4,
      },
      maxNumSentences: 1,
    };
  },
});

export const VOICES: VoiceDef[] = [
  piper('priyamvada', 'Priyamvada · Hindi, female'),
  piper('rohan', 'Rohan · Hindi, male'),
  piper('pratham', 'Pratham · Hindi, male'),
  kokoro('hi-kokoro-alpha', 'Alpha · Hindi, female (Kokoro)', 31, 'hi'),
  kokoro('hi-kokoro-omega', 'Omega · Hindi, male (Kokoro)', 33, 'hi'),
  kokoro('en-heart', 'Heart · English, female', 3, 'en'),
  kokoro('en-adam', 'Adam · English, male', 11, 'en'),
  kokoro('en-george', 'George · British English, male', 26, 'en'),
];

const ASR_DIR = 'sherpa-onnx-whisper-turbo';
const VAD_FILE = 'silero_vad.onnx';

let sherpa: Sherpa | null = null;
let recognizer: import('sherpa-onnx-node').OfflineRecognizer | null = null;
let vad: import('sherpa-onnx-node').Vad | null = null;
const ttsCache = new Map<string, import('sherpa-onnx-node').OfflineTts>();

function lib(): Sherpa {
  sherpa ??= nodeRequire('sherpa-onnx-node') as Sherpa;
  return sherpa;
}

const exists = (rel: string) => fs.existsSync(path.join(VOICE_DIR, rel));

export function voiceStatus(): VoiceStatus {
  return {
    dir: VOICE_DIR,
    listen: exists(VAD_FILE) && (whisperAvailable() || exists(ASR_DIR)),
    voices: VOICES.map(({ id, label, lang, files }) => ({ id, label, lang, available: files.every(exists) })),
  };
}

async function getRecognizer() {
  if (recognizer) return recognizer;
  const d = path.join(VOICE_DIR, ASR_DIR);
  recognizer = await lib().OfflineRecognizer.createAsync({
    featConfig: { sampleRate: SAMPLE_RATE, featureDim: 128 },
    modelConfig: {
      whisper: { encoder: path.join(d, 'turbo-encoder.int8.onnx'), decoder: path.join(d, 'turbo-decoder.int8.onnx'), language: 'en', task: 'transcribe', tailPaddings: 3000 },
      tokens: path.join(d, 'turbo-tokens.txt'),
      numThreads: Math.max(2, Math.min(8, os.cpus().length - 2)),
      debug: 0,
    },
  });
  return recognizer;
}

/**
 * Turns one finished utterance (16 kHz mono) into text. whisper.cpp on the GPU is preferred (correct
 * Hindi); the sherpa-onnx Whisper (English output) is the fallback when whisper.cpp is not installed.
 */
export async function transcribe(samples: Float32Array): Promise<string> {
  if (samples.length < SAMPLE_RATE * 0.3) return '';
  let raw: string;
  if (whisperAvailable()) {
    try {
      raw = await transcribeWhisperCpp(samples);
    } catch (e) {
      // GPU speech failed (server would not start, out of GPU memory): use the CPU recognizer when it is installed.
      if (!fs.existsSync(path.join(VOICE_DIR, ASR_DIR))) throw e;
      raw = await transcribeSherpa(samples);
    }
  } else raw = await transcribeSherpa(samples);
  return cleanTranscript(raw);
}

async function transcribeSherpa(samples: Float32Array): Promise<string> {
  const r = await getRecognizer();
  const stream = r.createStream();
  const pad = new Float32Array(SAMPLE_RATE / 4);
  const padded = new Float32Array(pad.length * 2 + samples.length);
  padded.set(samples, pad.length);
  stream.acceptWaveform({ samples: padded, sampleRate: SAMPLE_RATE });
  await r.decodeAsync(stream);
  return r.getResult(stream).text.trim();
}

export type VadEvent = { type: 'speech-start' } | { type: 'segment'; samples: Float32Array };

let speaking = false;

/** Feeds microphone audio (16 kHz mono); reports when speech starts and each finished segment. */
export function feed(chunk: Float32Array, onEvent: (e: VadEvent) => void): void {
  vad ??= new (lib().Vad)(
    {
      sileroVad: { model: path.join(VOICE_DIR, VAD_FILE), threshold: 0.5, minSilenceDuration: 0.6, minSpeechDuration: 0.25, windowSize: 512, maxSpeechDuration: 20 },
      sampleRate: SAMPLE_RATE,
      numThreads: 1,
    },
    30,
  );
  const window = 512;
  for (let i = 0; i + window <= chunk.length; i += window) {
    vad.acceptWaveform(chunk.subarray(i, i + window));
    const detected = vad.isDetected();
    if (detected && !speaking) onEvent({ type: 'speech-start' });
    speaking = detected;
    while (!vad.isEmpty()) {
      const seg = vad.front(false);
      vad.pop();
      onEvent({ type: 'segment', samples: new Float32Array(seg.samples) });
    }
  }
}

export function resetVad(): void {
  vad?.reset();
  speaking = false;
}

/** Closes the current utterance when the user stops listening mid-sentence, so it is not lost. */
export function flushVad(onEvent: (e: VadEvent) => void): void {
  if (!vad) return;
  vad.flush();
  while (!vad.isEmpty()) {
    const seg = vad.front(false);
    vad.pop();
    onEvent({ type: 'segment', samples: new Float32Array(seg.samples) });
  }
  vad.reset();
  speaking = false;
}

/** Starts the speech server early so the first command does not wait for it. */
export async function warmUp(): Promise<void> {
  if (whisperAvailable()) await warmUpWhisper();
}

/** Speaks text with one of the voices; returns PCM for the renderer to play. */
export async function speak(text: string, voiceId: string): Promise<{ samples: Float32Array; sampleRate: number }> {
  const def = VOICES.find((v) => v.id === voiceId) ?? VOICES[0]!;
  const key = def.files[0]! + (def.lang === 'hi' && def.files[0] === KOKORO ? ':hi' : ':en');
  let tts = ttsCache.get(key);
  if (!tts) {
    tts = await lib().OfflineTts.createAsync(def.build(VOICE_DIR) as never);
    ttsCache.set(key, tts);
  }
  // Electron's memory sandbox refuses external buffers, so the audio is copied into a normal one.
  const audio = await tts.generateAsync({ text, sid: def.sid, speed: 1.0, enableExternalBuffer: false });
  return { samples: new Float32Array(audio.samples), sampleRate: audio.sampleRate };
}
