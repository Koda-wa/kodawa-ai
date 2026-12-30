import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

import { isInstalled } from '../src/main/updater';

describe('updates', () => {
  it('only run for an installed copy, which has an uninstaller next to it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-upd-'));
    const exe = path.join(dir, 'Kodawa AI.exe');
    fs.writeFileSync(exe, '');
    expect(isInstalled(exe)).toBe(false);
    fs.writeFileSync(path.join(dir, 'Uninstall Kodawa AI.exe'), '');
    expect(isInstalled(exe)).toBe(true);
    expect(isInstalled(path.join(dir, 'missing', 'Kodawa AI.exe'))).toBe(false);
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
