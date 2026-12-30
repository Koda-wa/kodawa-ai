import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { getPath: () => os.tmpdir() }, nativeImage: { createFromBuffer: () => ({ getSize: () => ({ width: 0, height: 0 }) }) } }));
vi.mock('../src/main/store/images', () => ({ saveImage: () => ({ url: 'kodawa-img://x.png', file: '' }) }));

import { filesNote, saveFileAttachments } from '../src/main/attachments';
import { mediaTools, spread } from '../src/main/tools/media-tools';
import { fileKind, formatBytes } from '../src/shared/attachments';
import { fileBadge } from '../src/renderer/src/Parts';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-files-'));
const hasFfmpeg = (() => {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
})();

describe('attached files', () => {
  it('point at a file where it is, save a pasted one, and refuse folders and missing files', () => {
    const video = path.join(dir, 'intro.mp4');
    fs.writeFileSync(video, Buffer.alloc(2048));
    const pasted = path.join(dir, 'pasted');
    const [kept, saved] = saveFileAttachments(
      [
        { name: 'intro.mp4', size: 2048, mime: 'video/mp4', path: video },
        { name: 'notes:draft?.txt', size: 5, mime: 'text/plain', bytes: new TextEncoder().encode('hello') },
      ],
      pasted,
    );
    // The video is not copied: the message points at the user's own file.
    expect(kept).toEqual({ type: 'file', path: video, name: 'intro.mp4', size: 2048, mime: 'video/mp4' });
    expect(path.dirname(saved!.path)).toBe(pasted);
    expect(path.basename(saved!.path)).toMatch(/^[0-9a-f]{8}-notes_draft_\.txt$/);
    expect(fs.readFileSync(saved!.path, 'utf8')).toBe('hello');
    expect(() => saveFileAttachments([{ name: 'a', size: 0, mime: '', path: dir }], pasted)).toThrow(/is a folder/);
    expect(() => saveFileAttachments([{ name: 'gone.mov', size: 0, mime: '', path: path.join(dir, 'gone.mov') }], pasted)).toThrow(/not on this PC any more/);
    expect(() => saveFileAttachments(Array.from({ length: 11 }, () => ({ name: 'x', size: 1, mime: '', path: video })), pasted)).toThrow(/At most 10 files/);
  });

  it('tell the model where they are and how to work with them', () => {
    const note = filesNote([{ type: 'file', path: 'C:\\Videos\\intro.mp4', name: 'intro.mp4', size: 48_200_000, mime: 'video/mp4' }]);
    expect(note).toContain('The user attached a file.');
    expect(note).toContain('media_frames');
    expect(note).toContain('- intro.mp4 (video, 46 MB): C:\\Videos\\intro.mp4');
    expect(filesNote([])).toBe('');
  });

  it('are named by kind and size the way people read them', () => {
    expect(fileKind('Mix.WAV')).toBe('audio');
    expect(fileKind('scan', 'application/pdf')).toBe('pdf');
    expect(fileKind('thing.xyz')).toBe('file');
    expect(formatBytes(18)).toBe('18 bytes');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(48_200_000)).toBe('46 MB');
    expect(fileBadge('intro.mp4')).toBe('MP4');
    expect(fileBadge('Makefile')).toBe('FILE');
  });

  it('spreads frames evenly through a video', () => {
    expect(spread(4, 8)).toEqual([1, 3, 5, 7]);
    expect(spread(3, 0)).toEqual([0]);
  });

  it.skipIf(!hasFfmpeg)('shows frames of a real video to the model', async () => {
    const video = path.join(dir, 'red.mp4');
    execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=2:r=25', '-pix_fmt', 'yuv420p', video]);
    const look = mediaTools().find((t) => t.name === 'media_frames')!;
    const r = await look.run({ path: video, count: 3 }, { signal: new AbortController().signal });
    expect(r.isError).toBeFalsy();
    expect(r.text).toContain('red.mp4: 0:02.0 long, 320x240, 25 fps, h264, no sound.');
    expect(r.images).toHaveLength(3);
    // JPEG files start with FF D8.
    expect([...r.images![0]!.bytes.slice(0, 2)]).toEqual([0xff, 0xd8]);
    const missing = await look.run({ path: path.join(dir, 'nope.mp4') }, { signal: new AbortController().signal });
    expect(missing.isError).toBe(true);
  }, 60_000);
});
