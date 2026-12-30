import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, type ChildProcess } from 'node:child_process';

/*
 * Speech to text with whisper.cpp (large-v3-turbo) on the GPU. It writes Hindi correctly in Devanagari,
 * keeps English words as English, and takes about a second per utterance. A local whisper-server is
 * started on first use and stopped when the app quits.
 */

export const WHISPER_DIR = process.env.KODAWA_WHISPER_DIR ?? path.join(os.homedir(), '.kodawa', 'whisper-cpp');
const EXE = path.join(WHISPER_DIR, 'bin', 'Release', 'whisper-server.exe');
const MODEL = path.join(WHISPER_DIR, 'ggml-large-v3-turbo-q5_0.bin');
const PORT = 8178;
const SAMPLE_RATE = 16000;

let child: ChildProcess | null = null;
let starting: Promise<void> | null = null;

export function whisperAvailable(): boolean {
  return fs.existsSync(EXE) && fs.existsSync(MODEL);
}

function portOpen(): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port: PORT });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
  });
}

/** True when something on the port answers like whisper-server (and not some other program). */
async function isWhisper(): Promise<boolean> {
  if (!(await portOpen())) return false;
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/`, { signal: AbortSignal.timeout(1500) });
    return res.ok || res.status === 404;
  } catch {
    return false;
  }
}

async function ensureServer(): Promise<void> {
  if (child && (await portOpen())) return;
  if (!child && (await isWhisper())) return;
  starting ??= (async () => {
    const proc = spawn(EXE, ['-m', MODEL, '-l', 'hi', '--host', '127.0.0.1', '--port', String(PORT), '-sns', '-nth', '0.6'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    child = proc;
    let ended: string | null = null;
    // Only this process clears the reference: an older one exiting late must not drop a newer one.
    proc.once('exit', (code) => {
      ended = `Speech server stopped (exit code ${code ?? 'unknown'}).`;
      if (child === proc) child = null;
    });
    proc.once('error', (e) => {
      ended = `Speech server could not start: ${e.message}`;
      if (child === proc) child = null;
    });
    // The first start on a new GPU builds kernels, which can take a minute.
    for (let i = 0; i < 360 && !ended && !(await portOpen()); i++) await new Promise((r) => setTimeout(r, 250));
    if (ended) throw new Error(ended);
    if (!(await portOpen())) {
      proc.kill();
      throw new Error('Speech server did not start in time.');
    }
  })().finally(() => {
    starting = null;
  });
  return starting;
}

export function warmUpWhisper(): Promise<void> {
  return ensureServer();
}

export function stopWhisperServer(): void {
  child?.kill();
  child = null;
}

/** 16-bit PCM WAV, 16 kHz mono. */
export function toWav(samples: Float32Array): Buffer {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVEfmt ', 8);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(SAMPLE_RATE, 24);
  h.writeUInt32LE(SAMPLE_RATE * 2, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// Context for the decoder: app names people say in commands, spelled the way they should come out.
// Hindi stays in Devanagari and English names stay in English, which is also how the answer is read back.
const PROMPT = 'Notepad खोलो, Chrome में YouTube चलाओ, VS Code, WhatsApp, Spotify, File Explorer, Settings, Kodawa.';

export async function transcribeWhisperCpp(samples: Float32Array): Promise<string> {
  await ensureServer();
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(toWav(samples))], { type: 'audio/wav' }), 'speech.wav');
  form.append('response_format', 'json');
  form.append('temperature', '0.0');
  form.append('temperature_inc', '0.2');
  form.append('prompt', PROMPT);
  const res = await fetch(`http://127.0.0.1:${PORT}/inference`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`Speech server error ${res.status}`);
  const json = (await res.json()) as { text?: string };
  return (json.text ?? '').trim();
}
