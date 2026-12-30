import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Tool, ToolImage } from './types';

const MAX_FRAMES = 12;
const FRAME_WIDTH = 768;

/** Runs ffmpeg or ffprobe (no shell), with a time limit, stopped with the chat. */
function run(program: string, args: string[], signal: AbortSignal): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(program, args, { encoding: 'buffer', maxBuffer: 40 * 1024 * 1024, timeout: 60_000, windowsHide: true, signal }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(err, { detail: stderr?.toString().trim().slice(-300) ?? '' }));
      else resolve(stdout);
    });
  });
}

interface Probe {
  duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  audio: boolean;
}

async function probe(file: string, signal: AbortSignal): Promise<Probe> {
  const out = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate', '-of', 'json', file], signal);
  const j = JSON.parse(out.toString()) as {
    format?: { duration?: string };
    streams?: Array<{ codec_type?: string; codec_name?: string; width?: number; height?: number; avg_frame_rate?: string }>;
  };
  const video = j.streams?.find((s) => s.codec_type === 'video' && (s.width ?? 0) > 0);
  const [n, d] = String(video?.avg_frame_rate ?? '0/1').split('/').map(Number);
  return {
    duration: Number(j.format?.duration ?? 0) || 0,
    width: video?.width ?? 0,
    height: video?.height ?? 0,
    fps: d ? (n ?? 0) / d : 0,
    codec: video?.codec_name ?? '',
    audio: !!j.streams?.some((s) => s.codec_type === 'audio'),
  };
}

/** "1:05.4", "0:03.0". */
function clock(seconds: number): string {
  const m = Math.floor(seconds / 60);
  return `${m}:${(seconds - m * 60).toFixed(1).padStart(4, '0')}`;
}

/** Moments spread evenly through the video, away from the very first and last frame. */
export function spread(count: number, duration: number): number[] {
  if (!(duration > 0)) return [0];
  return Array.from({ length: count }, (_, k) => Math.round(((k + 0.5) * duration * 1000) / count) / 1000);
}

/** Lets the model see inside a video file: frames as pictures, plus its length, size and frame rate. */
export function mediaTools(): Tool[] {
  return [
    {
      name: 'media_frames',
      title: 'Look at a video',
      description:
        'Look inside a video file on this PC (an attached file or any path). Returns frames spread evenly through it, or at the seconds ' +
        'you give, plus its length, size, frame rate and whether it has sound. Use it to see what a video shows before describing or editing it.',
      inputSchema: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Full path of the video file' },
          count: { type: 'integer', minimum: 1, maximum: MAX_FRAMES, description: 'How many frames, spread evenly (default 6)' },
          at: { type: 'array', items: { type: 'number' }, description: 'Exact moments in seconds to take frames at, instead of count' },
        },
        required: ['path'],
        additionalProperties: false,
      },
      summarize: (i) => `Looked at ${path.basename(String(i.path))}`,
      run: async (i, ctx) => {
        const file = path.resolve(String(i.path));
        if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return { text: `There is no file at ${file}.`, isError: true };
        let info: Probe;
        try {
          info = await probe(file, ctx.signal);
        } catch (e) {
          if (ctx.signal.aborted) throw e;
          if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { text: 'ffmpeg is not installed on this PC. Install it with: winget install Gyan.FFmpeg', isError: true };
          return { text: `ffprobe could not read ${path.basename(file)}: ${(e as { detail?: string }).detail || (e as Error).message}`, isError: true };
        }
        if (!info.width) return { text: `${path.basename(file)} has no picture to look at${info.audio ? ' (it is sound only)' : ''}.`, isError: true };
        const end = Math.max(0, info.duration - 0.05);
        const asked = Array.isArray(i.at) ? (i.at as unknown[]).map(Number).filter(Number.isFinite) : [];
        const count = Math.min(MAX_FRAMES, Math.max(1, Math.round(Number(i.count) || 6)));
        const times = asked.length ? asked.slice(0, MAX_FRAMES).map((t) => Math.min(Math.max(0, t), end)) : spread(count, info.duration);
        const images: ToolImage[] = [];
        for (const t of times) {
          const bytes = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-ss', t.toFixed(3), '-i', file, '-frames:v', '1', '-vf', `scale=${FRAME_WIDTH}:-2`, '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', 'pipe:1'], ctx.signal).catch((e: unknown) => {
            if (ctx.signal.aborted) throw e;
            return Buffer.alloc(0);
          });
          if (bytes.length) images.push({ format: 'jpeg', bytes: new Uint8Array(bytes) });
        }
        const fps = info.fps ? `, ${Number(info.fps.toFixed(2))} fps` : '';
        const head = `${path.basename(file)}: ${clock(info.duration)} long, ${info.width}x${info.height}${fps}, ${info.codec}, ${info.audio ? 'with sound' : 'no sound'}.`;
        return { text: `${head}\nFrames at ${times.map(clock).join(', ')}${images.length < times.length ? ` (${times.length - images.length} could not be read)` : ''}.`, images };
      },
    },
  ];
}
