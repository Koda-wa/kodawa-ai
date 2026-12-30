import fs from 'node:fs';
import path from 'node:path';
import { app, type BrowserWindow } from 'electron';
import type { UpdateState } from '@shared/ipc-types';

/*
 * Updates come from the GitHub releases of Koda-wa/kodawa-ai. An installed app checks a little after start and then every
 * few hours, downloads a new version in the background and installs it when the app quits, or at once when the user
 * presses Restart. Copies that were not installed (a folder from the build) never update themselves.
 */

const FIRST_CHECK_MS = 15_000;
const EVERY_MS = 4 * 60 * 60 * 1000;

let state: UpdateState = { status: 'idle' };
let send: (s: UpdateState) => void = () => undefined;
type Updater = (typeof import('electron-updater'))['autoUpdater'];
let updater: Updater | null = null;

function set(next: UpdateState): void {
  state = next;
  send(state);
}

export function updateState(): UpdateState {
  return state;
}

/** The installer puts an uninstaller next to the app; a copy run from a build folder has none. */
export function isInstalled(exe = process.execPath): boolean {
  const dir = path.dirname(exe);
  try {
    return fs.readdirSync(dir).some((f) => /^Uninstall .*\.exe$/i.test(f));
  } catch {
    return false;
  }
}

/** Starts checking for updates. A test can point it at its own feed with KODAWA_UPDATE_URL. */
export async function startUpdates(win: BrowserWindow): Promise<void> {
  send = (s) => {
    if (!win.isDestroyed()) win.webContents.send('app:update', s);
  };
  const feed = process.env.KODAWA_UPDATE_URL;
  if (!app.isPackaged || (!feed && !isInstalled())) return;
  // electron-updater is CommonJS: from an ES module its exports arrive under default.
  const mod = (await import('electron-updater')) as unknown as { autoUpdater?: Updater; default?: { autoUpdater: Updater } };
  const autoUpdater = mod.autoUpdater ?? mod.default?.autoUpdater;
  if (!autoUpdater) return;
  updater = autoUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = null;
  if (feed) autoUpdater.setFeedURL({ provider: 'generic', url: feed });
  autoUpdater.on('checking-for-update', () => set({ status: 'checking' }));
  autoUpdater.on('update-not-available', () => set({ status: 'idle' }));
  autoUpdater.on('update-available', (info) => set({ status: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', (p) => set({ status: 'downloading', version: state.version, percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => set({ status: 'ready', version: info.version }));
  // Offline or GitHub unreachable: try again at the next check, quietly.
  autoUpdater.on('error', (e) => {
    if (process.env.KODAWA_DEBUG) console.error(`[update] ${e.message}`);
    set({ status: 'idle' });
  });
  const check = () =>
    void autoUpdater.checkForUpdates().catch((e: Error) => {
      if (process.env.KODAWA_DEBUG) console.error(`[update] ${e.message}`);
      set({ status: 'idle' });
    });
  setTimeout(check, feed ? 1_000 : FIRST_CHECK_MS);
  setInterval(check, EVERY_MS).unref?.();
}

/** Restarts into the downloaded version. */
export function installUpdate(): void {
  if (state.status === 'ready' && updater) updater.quitAndInstall(false, true);
}
