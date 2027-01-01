import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, clipboard, dialog, ipcMain, shell, type WebContents } from 'electron';
import { isEffort, isMode } from '@shared/modes';
import type { InvokeChannel, InvokeMap } from '@shared/ipc-types';
import { maskSecrets } from '@shared/mask';
import { listModels, resetModelCache } from './bedrock/catalog';
import type { AiBrowser } from './browser/ai-browser';
import { abortChat, answerApproval, answerQuestion, chatLive, runningChatIds, sendMessage } from './chat';
import { deleteMemory, importLibreChatMemories, listMemories, saveMemory } from './store/memory';
import { appSettings, connectMcp, setAsk } from './tools/setup';
import { importClaudeMemories, runImport, scanImports } from './importers';
import { importProfiles } from './importers/profile';
import { importProjectRules } from './importers/rules';
import { listSkills, userSkillsDir } from './skills';
import { allowFable, retentionStatus } from './bedrock/retention';
import { feed, flushVad, resetVad, speak, transcribe, voiceStatus, warmUp, type VadEvent } from './voice/engine';
import type { VoiceEvent } from '@shared/ipc-types';
import { createProject, deleteChat, deleteProject, forkChat, latestSideChat, sideChatIds, listChats, listMessages, listProjects, moveChat, renameProject, setPinned, setProjectNotes, setChatPrefs } from './store/db';
import { forgetTasks, listTasks, stopTask } from './panes/tasks';
import { getPlan } from './panes/plan';
import { changeDetail, listChanges, revertChange } from './panes/changes';
import { checkLocal, filesRoot, listDir, openMode, previewFile } from './panes/files';
import { clearTerminal, runInTerminal, stopTerminal, terminalState } from './panes/terminal';
import { usageSummary } from './store/usage';
import { exportChats, exportMemories } from './store/export';
import { kodavaStatus } from './providers/kodava';
import pkg from '../../package.json';
import {
  addConnector, cancelSignIn, connectConnector, importClaudeServers, listConnectors, removeConnector, scanClaudeServers, setConnectorEnabled, signOut,
} from './mcp/connectors';
import { importFromLibreChat, saveAws, secretsStatus } from './store/secrets';
import { installUpdate, updateState } from './updater';
import { agentApps, setAgentHidden, signInAgent } from './providers/agents';

type Handler<C extends InvokeChannel> = (arg: InvokeMap[C][0], sender: WebContents) => InvokeMap[C][1] | Promise<InvokeMap[C][1]>;

function handle<C extends InvokeChannel>(channel: C, fn: Handler<C>): void {
  ipcMain.handle(channel, async (event, arg) => {
    try {
      return await fn(arg as InvokeMap[C][0], event.sender);
    } catch (e) {
      // The original error is not attached as `cause`: its message may hold the secret being hidden.
      // eslint-disable-next-line preserve-caught-error
      throw new Error(maskSecrets((e as Error).message));
    }
  });
}

export function registerIpc(browser: AiBrowser): void {
  handle('models:list', (arg) => listModels(arg?.refresh));
  handle('secrets:status', () => secretsStatus());
  handle('secrets:importLibreChat', async () => {
    const r = await importFromLibreChat();
    resetModelCache();
    return r;
  });
  handle('secrets:setAws', async (keys) => {
    await saveAws(keys);
    // New keys or region: the model list is fetched again.
    resetModelCache();
    return { ok: true, message: 'Saved.' };
  });
  handle('chats:list', () => listChats());
  handle('chats:messages', (chatId) => listMessages(chatId));
  // A chat that is answering is stopped first, so its tools do not keep running for a deleted chat.
  handle('chats:delete', (chatId) => {
    abortChat(chatId);
    for (const side of sideChatIds(chatId)) abortChat(side);
    forgetTasks(chatId);
    deleteChat(chatId);
  });
  handle('chats:side', (chatId) => latestSideChat(String(chatId)));
  handle('chats:fork', ({ chatId, messageId }) => ({ chatId: forkChat(chatId, messageId) }));
  handle('messages:pin', ({ messageId, pinned }) => setPinned(messageId, pinned === true));
  handle('clipboard:write', (text) => clipboard.writeText(String(text)));

  handle('tasks:list', (chatId) => listTasks(String(chatId)));
  handle('tasks:stop', (id) => stopTask(String(id)));
  handle('plan:get', (chatId) => getPlan(String(chatId)));
  handle('changes:list', (chatId) => listChanges(String(chatId)));
  handle('changes:file', ({ chatId, path: file }) => changeDetail(chatId, file));
  handle('changes:revert', ({ chatId, path: file, force }) => revertChange(chatId, file, force === true));
  handle('files:root', (chatId) => filesRoot(chatId ? String(chatId) : null));
  handle('files:list', (dir) => listDir(String(dir)));
  handle('files:preview', (file) => previewFile(String(file)));
  handle('files:open', async (file) => {
    const full = checkLocal(String(file));
    const mode = openMode(full);
    if (mode === 'edit') {
      // Notepad shows the file; it never runs it.
      spawn('notepad.exe', [full], { detached: true, stdio: 'ignore', windowsHide: false }).on('error', () => shell.showItemInFolder(full)).unref();
    } else if (mode === 'open') {
      const err = await shell.openPath(full);
      if (err) throw new Error(err);
    } else shell.showItemInFolder(full);
  });
  handle('files:reveal', (file) => shell.showItemInFolder(checkLocal(String(file))));
  handle('terminal:state', (startIn) => terminalState(typeof startIn === 'string' ? startIn : null));
  handle('terminal:run', (command) => runInTerminal(String(command)));
  handle('terminal:stop', () => stopTerminal());
  handle('terminal:clear', () => clearTerminal());

  handle('app:info', () => ({
    // A development build runs Electron straight from out/, where app.getVersion() is Electron's own version.
    version: pkg.version,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    userData: app.getPath('userData'),
    packaged: app.isPackaged,
  }));
  handle('app:openData', async () => {
    await shell.openPath(app.getPath('userData'));
  });
  // Starting with Windows only makes sense for the installed app, not a development build.
  const loginItem = () => ({ available: app.isPackaged, on: app.isPackaged && app.getLoginItemSettings().openAtLogin });
  handle('app:loginItem', () => loginItem());
  handle('agents:list', async (o) => {
    const list = await agentApps(o?.refresh === true);
    resetModelCache();
    return list;
  });
  handle('agents:signIn', (id) => signInAgent(String(id)));
  handle('agents:setHidden', async (o) => {
    setAgentHidden(String(o.id), o.hidden === true);
    resetModelCache();
    return agentApps();
  });
  handle('app:updateState', () => updateState());
  handle('app:installUpdate', () => installUpdate());
  handle('app:setZoom', (factor, sender) => {
    const f = Number(factor);
    if (Number.isFinite(f)) sender.setZoomFactor(Math.min(2, Math.max(0.5, f)));
  });
  handle('app:setLoginItem', (on) => {
    if (!app.isPackaged) throw new Error('Starting with Windows works in the installed app.');
    app.setLoginItemSettings({ openAtLogin: on === true });
    return loginItem();
  });
  handle('usage:summary', (days) => usageSummary(Number(days)));
  const exportsDir = () => path.join(app.getPath('documents'), 'Kodawa AI', 'Exports');
  handle('chats:export', async () => {
    const r = exportChats(exportsDir());
    await shell.openPath(r.folder);
    return r;
  });
  handle('memories:export', () => {
    const r = exportMemories(exportsDir());
    shell.showItemInFolder(r.file);
    return r;
  });
  handle('browser:clearData', () => browser.clearData());
  handle('kodava:status', () => kodavaStatus());
  handle('connectors:list', () => listConnectors());
  handle('connectors:add', (input) => addConnector(input));
  handle('connectors:connect', (id) => connectConnector(String(id)));
  handle('connectors:cancel', (id) => cancelSignIn(String(id)));
  handle('connectors:signOut', (id) => signOut(String(id)));
  handle('connectors:remove', (id) => removeConnector(String(id)));
  handle('connectors:setEnabled', ({ id, enabled }) => setConnectorEnabled(id, enabled === true));
  handle('connectors:claudeScan', () => scanClaudeServers());
  handle('connectors:claudeImport', (keys) => importClaudeServers(Array.isArray(keys) ? keys.map(String) : []));
  handle('chats:move', ({ chatId, projectId }) => moveChat(chatId, projectId));
  handle('chats:setPrefs', ({ chatId, modelId, prefs }) => setChatPrefs(String(chatId), String(modelId), prefs ?? {}));
  handle('projects:list', () => listProjects());
  handle('projects:create', async ({ name, pickFolder }, sender) => {
    let folder: string | null = null;
    if (pickFolder) {
      const win = BrowserWindow.fromWebContents(sender);
      const opts = { title: 'Choose the project folder', properties: ['openDirectory' as const, 'createDirectory' as const] };
      const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
      if (res.canceled || !res.filePaths[0]) return null;
      folder = res.filePaths[0];
    }
    return createProject(name.trim() || (folder ? path.basename(folder) : 'New project'), folder);
  });
  handle('projects:rename', ({ id, name }) => renameProject(id, name));
  handle('projects:setNotes', ({ id, notes }) => setProjectNotes(id, notes));
  handle('projects:delete', (id) => deleteProject(id));
  handle('chat:send', (input, sender) =>
    sendMessage({ ...input, effort: isEffort(input.effort) ? input.effort : undefined, mode: isMode(input.mode) ? input.mode : undefined }, (event) => {
      if (!sender.isDestroyed()) sender.send('chat:event', event);
    }),
  );
  handle('chat:abort', (chatId) => abortChat(chatId));
  handle('chat:live', (chatId) => chatLive(String(chatId)));
  handle('chats:running', () => runningChatIds());
  handle('chat:approve', ({ toolUseId, allow }) => answerApproval(toolUseId, allow));
  handle('chat:answer', ({ toolUseId, answer }) => answerQuestion(String(toolUseId), String(answer ?? '')));

  handle('settings:get', () => appSettings());
  handle('settings:setAsk', ({ group, ask }) => setAsk(group, ask));
  handle('mcp:connect', async () => {
    await connectMcp();
    return appSettings();
  });
  handle('memories:list', () => listMemories());
  handle('memories:save', ({ key, value }) => saveMemory(key, value));
  handle('memories:delete', (key) => deleteMemory(key));
  handle('memories:importLibreChat', () => importLibreChatMemories());
  handle('memories:importProfiles', () => importProfiles());
  handle('skills:list', () => listSkills());
  handle('bedrock:retention', () => retentionStatus());
  handle('bedrock:allowFable', (allow) => allowFable(allow === true));
  handle('skills:openFolder', async () => {
    fs.mkdirSync(userSkillsDir(), { recursive: true });
    await shell.openPath(userSkillsDir());
  });

  handle('import:scan', () => scanImports());
  handle('import:run', async () => {
    const r = await runImport();
    importClaudeMemories();
    importProjectRules();
    return r;
  });
  handle('voice:status', () => voiceStatus());
  handle('voice:speak', ({ text, voiceId }) => speak(text, voiceId));
  handle('voice:reset', () => resetVad());
  // Microphone audio arrives as a stream of small chunks; utterances are transcribed one at a time.
  let queue = Promise.resolve();
  const onVad = (sender: WebContents) => (e: VadEvent) => {
    const send = (ev: VoiceEvent) => {
      if (!sender.isDestroyed()) sender.send('voice:event', ev);
    };
    if (e.type === 'speech-start') return send(e);
    send({ type: 'transcribing' });
    queue = queue.then(async () => {
      try {
        const text = await transcribe(e.samples);
        send(text ? { type: 'heard', text } : { type: 'nothing' });
      } catch (err) {
        send({ type: 'error', message: maskSecrets((err as Error).message) });
      }
    });
  };
  ipcMain.on('voice:feed', (event, chunk: Float32Array) => {
    try {
      feed(chunk, onVad(event.sender));
    } catch (err) {
      if (!event.sender.isDestroyed()) event.sender.send('voice:event', { type: 'error', message: maskSecrets((err as Error).message) });
    }
  });
  handle('voice:flush', (_arg, sender) => flushVad(onVad(sender)));
  handle('voice:warmup', async () => {
    await warmUp();
  });

  handle('browser:state', () => browser.getState());
  handle('browser:setVisible', (visible) => browser.setVisible(visible));
  handle('browser:setBounds', (rect) => browser.setBounds(rect));
  handle('browser:navigate', (url) => browser.openShown(url));
  handle('browser:focus', (chatId) => browser.focus(chatId ? String(chatId) : null));
  handle('browser:newTab', async (url) => {
    await browser.newTabShown(url ? String(url) : undefined);
  });
  handle('browser:switchTab', (id) => {
    browser.switchTabShown(String(id));
  });
  handle('browser:closeTab', (id) => {
    browser.closeTabShown(String(id));
  });
  handle('browser:back', () => browser.back());
  handle('browser:forward', () => browser.forward());
  handle('browser:reload', () => browser.reload());
}
