import { useCallback, useEffect, useRef, useState } from 'react';

export interface VoicePrefs {
  voiceId: string;
  /** Only act on speech that starts with the wake word ("Kodawa" or "Jarvis"). Off: everything heard is a command. */
  requireWake: boolean;
}

const PREFS_KEY = 'kodawa.voice';
// Wake words as Whisper writes them: Latin and Devanagari spellings, and common mishearings.
const WAKE_RE = /^\s*(?:hey\s+|ok\s+|okay\s+|हे\s+|ओके\s+)?(?:kodawa|kodava|kodaba|codawa|(?:oh|o|ko)[,\s]+dawa|कोडावा|कोड़ावा|कोडवा|कोड़वा|jarvis|जार्विस)(?![\p{L}\p{M}])[\s,.!?:।-]*/iu;

export function loadVoicePrefs(): VoicePrefs {
  const defaults: VoicePrefs = { voiceId: 'hi-priyamvada', requireWake: false };
  try {
    const stored = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<VoicePrefs>;
    return { voiceId: stored.voiceId ?? defaults.voiceId, requireWake: stored.requireWake ?? defaults.requireWake };
  } catch {
    return defaults;
  }
}

export function saveVoicePrefs(p: VoicePrefs): void {
  localStorage.setItem(PREFS_KEY, JSON.stringify(p));
}

/** Strips the wake word. Returns null when wake mode is on and the wake word is missing. */
export function afterWakeWord(text: string, wake: boolean): string | null {
  const m = text.match(WAKE_RE);
  if (m) return text.slice(m[0].length).trim();
  return wake ? null : text.trim();
}

/** Reduces a chat answer to speakable sentences: drops code, links and markdown marks. */
export function speakableSentences(text: string): string[] {
  const plain = text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/[*_#>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 1)
    .slice(0, 8);
}

/** Speaks text sentence by sentence with the local voice engine. */
class Speaker {
  private ctx: AudioContext | null = null;
  private source: AudioBufferSourceNode | null = null;
  private token = 0;
  private onState: ((speaking: boolean) => void) | null = null;

  async say(text: string, voiceId: string, onState: (speaking: boolean) => void): Promise<void> {
    const my = ++this.token;
    const sentences = speakableSentences(text);
    if (!sentences.length) return;
    this.ctx ??= new AudioContext();
    this.onState = onState;
    onState(true);
    try {
      // Synthesis of the next sentence overlaps playback of the current one.
      let next = window.kodawa.invoke('voice:speak', { text: sentences[0]!, voiceId });
      for (let i = 0; i < sentences.length; i++) {
        const audio = await next;
        if (my !== this.token) return;
        if (i + 1 < sentences.length) next = window.kodawa.invoke('voice:speak', { text: sentences[i + 1]!, voiceId });
        await this.play(audio.samples, audio.sampleRate);
        if (my !== this.token) return;
      }
    } finally {
      if (my === this.token) onState(false);
    }
  }

  private play(samples: Float32Array, rate: number): Promise<void> {
    // A sentence the engine could not voice is skipped rather than breaking the rest.
    if (!samples.length) return Promise.resolve();
    const ctx = this.ctx!;
    const buf = ctx.createBuffer(1, samples.length, rate);
    buf.copyToChannel(new Float32Array(samples), 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(ctx.destination);
    this.source = src;
    return new Promise((resolve) => {
      src.onended = () => resolve();
      src.start();
    });
  }

  stop(): void {
    this.token++;
    try {
      this.source?.stop();
    } catch {
      // Already stopped.
    }
    this.source = null;
    // The interrupted say() no longer reports, so report the end here.
    this.onState?.(false);
  }
}

/** Microphone capture at 16 kHz mono, streamed to the main process voice engine. */
export function useVoice(onHeard: (text: string) => void) {
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [status, setStatus] = useState('');
  const speaker = useRef(new Speaker());
  const mic = useRef<{ ctx: AudioContext; stream: MediaStream; node: ScriptProcessorNode } | null>(null);
  /** True while the microphone is being opened; a second press then cancels instead of opening another. */
  const starting = useRef(false);
  const cancelStart = useRef(false);
  const heardRef = useRef(onHeard);

  useEffect(() => {
    heardRef.current = onHeard;
  }, [onHeard]);

  const stop = useCallback(() => {
    const m = mic.current;
    mic.current = null;
    if (m) {
      m.node.disconnect();
      m.stream.getTracks().forEach((t) => t.stop());
      void m.ctx.close();
    }
    // Whatever was said before the button was pressed again still gets transcribed.
    void window.kodawa.invoke('voice:flush', undefined);
    setListening(false);
  }, []);

  const start = useCallback(async () => {
    if (mic.current || starting.current) return;
    starting.current = true;
    cancelStart.current = false;
    let stream: MediaStream | null = null;
    try {
      const vs = await window.kodawa.invoke('voice:status', undefined);
      if (!vs.listen) {
        setStatus(`Voice models missing in ${vs.dir}`);
        return;
      }
      setStatus('Opening the microphone…');
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
      if (cancelStart.current) {
        stream.getTracks().forEach((t) => t.stop());
        setStatus('');
        return;
      }
      const ctx = new AudioContext({ sampleRate: 16000 });
      const source = ctx.createMediaStreamSource(stream);
      // ScriptProcessorNode is deprecated but needs no extra module file under the app's strict CSP.
      const node = ctx.createScriptProcessor(4096, 1, 1);
      node.onaudioprocess = (e) => window.kodawa.voiceFeed(new Float32Array(e.inputBuffer.getChannelData(0)));
      source.connect(node);
      node.connect(ctx.destination);
      mic.current = { ctx, stream, node };
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop());
      throw e;
    } finally {
      starting.current = false;
    }
    setListening(true);
    setStatus('Listening… press again to stop');
    // Get the speech server ready while the user starts talking.
    void window.kodawa.invoke('voice:warmup', undefined).catch(() => {});
  }, []);

  const toggle = useCallback(() => {
    if (starting.current) cancelStart.current = true;
    else if (mic.current) stop();
    else void start().catch((e: Error) => setStatus(e.message));
  }, [start, stop]);

  useEffect(() => {
    return window.kodawa.onVoiceEvent((e) => {
      if (e.type === 'toggle') toggle();
      else if (e.type === 'speech-start') {
        // Barge-in: the user talking stops the spoken reply.
        speaker.current.stop();
        setStatus('Hearing you…');
      } else if (e.type === 'transcribing') setStatus('Samajh raha hoon…');
      else if (e.type === 'nothing') setStatus(mic.current ? 'Listening… press again to stop' : 'Kuch suna nahi, dobara bolo.');
      else if (e.type === 'heard') {
        setStatus(`Heard: ${e.text}`);
        heardRef.current(e.text);
      } else if (e.type === 'error') setStatus(e.message);
    });
  }, [toggle]);

  useEffect(() => stop, [stop]);

  const say = useCallback((text: string, voiceId: string) => speaker.current.say(text, voiceId, setSpeaking), []);
  const hush = useCallback(() => speaker.current.stop(), []);

  return { listening, speaking, status, setStatus, toggle, say, hush };
}
