import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, globalShortcut, session, shell } from 'electron';
import { abortAll } from './chat';
import { openDb } from './store/db';
import { initMemory } from './store/memory';
import { firstRunSetup } from './store/first-run';
import { syncImports } from './importers';
import { initImageStore, registerImageScheme } from './store/images';
import { AiBrowser } from './browser/ai-browser';
import { registerBuiltInTools } from './tools/setup';
import { closeAll } from './mcp/manager';
import { stopWhisperServer } from './voice/whisper-server';
import { setPaneSinks } from './panes/events';
import { closeConnectors, ensureConnectors, setConnectorsSink } from './mcp/connectors';
import { stopTerminalOnQuit } from './panes/terminal';
import { registerIpc } from './ipc';
import { startUpdates } from './updater';
import { agentApps, closeAgentApps } from './providers/agents';
import { onModelListChanged, resetModelCache } from './bedrock/catalog';

const isDev = !!process.env.ELECTRON_RENDERER_URL;

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    title: 'Kodawa AI',
    backgroundColor: '#121211',
    autoHideMenuBar: true,
    // No system title bar: the app's own top bar is the drag area, and the window buttons sit on it in its colors
    // (one pixel short of the 56 px bar, so its bottom line runs under them).
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#121211', symbolColor: '#9a998f', height: 55 },
    // Packaged builds take the window icon from the exe.
    icon: app.isPackaged ? undefined : path.join(import.meta.dirname, '../../build/icon.png'),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // Links in answers open in the user's default browser, never inside the app window.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url !== win.webContents.getURL()) e.preventDefault();
  });

  if (isDev) void win.loadURL(process.env.ELECTRON_RENDERER_URL!);
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
  return win;
}

app.setAppUserModelId('dev.kodawa.ai');

// Tests run against a throwaway data folder so they never touch real chats or keys.
if (process.env.KODAWA_USER_DATA) app.setPath('userData', process.env.KODAWA_USER_DATA);

registerImageScheme();

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  void app.whenReady().then(() => {
    const data = app.getPath('userData');
    const dbFile = path.join(data, 'kodawa.sqlite');
    try {
      initMemory(openDb(dbFile));
    } catch (e) {
      // A broken database must not leave an invisible app holding the single-instance lock:
      // keep the old file aside, start fresh, and say so.
      const aside = `${dbFile}.broken-${Date.now()}`;
      try {
        fs.renameSync(dbFile, aside);
        initMemory(openDb(dbFile));
        dialog.showErrorBox('Kodawa AI', `The chat database could not be opened (${(e as Error).message}). It was kept as ${aside} and a new one was started.`);
      } catch (again) {
        dialog.showErrorBox('Kodawa AI could not start', `The chat database at ${dbFile} could not be opened: ${(again as Error).message}`);
        app.exit(1);
        return;
      }
    }
    void firstRunSetup();
    initImageStore(path.join(data, 'images'));
    const win = createWindow();
    const browser = new AiBrowser(win, (state) => {
      if (!win.isDestroyed()) win.webContents.send('browser:state', state);
    });
    setPaneSinks(
      (e) => !win.isDestroyed() && win.webContents.send('pane:event', e),
      (e) => !win.isDestroyed() && win.webContents.send('terminal:event', e),
    );
    setConnectorsSink((list) => !win.isDestroyed() && win.webContents.send('connectors:event', list));
    registerBuiltInTools(browser);
    registerIpc(browser);
    void startUpdates(win);
    // A model list fetched offline is completed in the background; the picker then reloads it.
    onModelListChanged(() => !win.isDestroyed() && win.webContents.send('models:changed'));
    // Agent apps signed in on this PC (Antigravity and others): their models join the picker without opening Settings.
    setTimeout(() => {
      void agentApps()
        .then((list) => {
          if (list.some((a) => a.signedIn)) {
            resetModelCache();
            if (!win.isDestroyed()) win.webContents.send('models:changed');
          }
        })
        .catch(() => undefined);
    }, 4000);
    // Connectors the user switched on come up in the background; one that needs a new sign-in waits for a click.
    void ensureConnectors();
    // Bring in new chats from Claude Code, Codex and Antigravity in the background, then refresh the sidebar.
    // (Tests that need an empty sidebar turn this off with KODAWA_NO_SYNC.)
    if (!process.env.KODAWA_NO_SYNC) void syncImports()
      .then((n) => {
        if (n > 0 && !win.isDestroyed()) win.webContents.send('chats:changed');
      })
      .catch(() => {});
    // Microphone for voice mode; every other permission request from the app window is refused.
    session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(wc === win.webContents && permission === 'media'));
    // Ctrl+Alt+Space turns voice mode on or off from anywhere (Ctrl+Space works inside the app). A plain
    // Ctrl+Space would take autocomplete away from editors such as VS Code while the app runs.
    const voiceKey = globalShortcut.register('Control+Alt+Space', () => {
      if (!win.isDestroyed()) win.webContents.send('voice:event', { type: 'toggle' });
    });
    if (!voiceKey) console.warn('Ctrl+Alt+Space is taken by another app; use the Voice button or Ctrl+Space in the window.');
  });

  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', () => {
    // Running chats are stopped so the commands they started are killed with them.
    abortAll();
    stopTerminalOnQuit();
    void closeAll();
    void closeConnectors();
    closeAgentApps();
  });
  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    stopWhisperServer();
  });
}
