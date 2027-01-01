import { contextBridge, ipcRenderer, type IpcRendererEvent, webUtils } from 'electron';
import type { BrowserState, ChatEvent, ConnectorState, InvokeChannel, KodawaApi, PaneEvent, TerminalEvent, UpdateState, VoiceEvent } from '@shared/ipc-types';

/** Every invoke channel the renderer may use. Typed as a full record, so a new channel cannot be forgotten here. */
const ALLOWED: Record<InvokeChannel, true> = {
  'models:list': true,
  'secrets:status': true,
  'secrets:importLibreChat': true,
  'secrets:setAws': true,
  'chats:list': true,
  'chats:messages': true,
  'chats:delete': true,
  'chats:move': true,
  'chats:setPrefs': true,
  'projects:list': true,
  'projects:create': true,
  'projects:rename': true,
  'projects:setNotes': true,
  'projects:delete': true,
  'chat:send': true,
  'chat:abort': true,
  'chat:approve': true,
  'chat:answer': true,
  'settings:get': true,
  'settings:setAsk': true,
  'mcp:connect': true,
  'memories:list': true,
  'memories:save': true,
  'memories:delete': true,
  'memories:importLibreChat': true,
  'import:scan': true,
  'import:run': true,
  'voice:status': true,
  'voice:speak': true,
  'voice:reset': true,
  'voice:flush': true,
  'voice:warmup': true,
  'browser:state': true,
  'browser:setVisible': true,
  'browser:setBounds': true,
  'browser:navigate': true,
  'browser:focus': true,
  'browser:back': true,
  'browser:forward': true,
  'browser:reload': true,
  'memories:importProfiles': true,
  'skills:list': true,
  'skills:openFolder': true,
  'bedrock:retention': true,
  'chat:live': true,
  'chats:running': true,
  'bedrock:allowFable': true,
  'tasks:list': true,
  'tasks:stop': true,
  'plan:get': true,
  'changes:list': true,
  'changes:file': true,
  'changes:revert': true,
  'files:root': true,
  'files:list': true,
  'files:preview': true,
  'files:open': true,
  'files:reveal': true,
  'terminal:state': true,
  'terminal:run': true,
  'terminal:stop': true,
  'terminal:clear': true,
  'chats:side': true,
  'chats:fork': true,
  'messages:pin': true,
  'clipboard:write': true,
  'app:info': true,
  'app:openData': true,
  'app:loginItem': true,
  'app:setLoginItem': true,
  'app:setZoom': true,
  'app:updateState': true,
  'browser:newTab': true,
  'browser:switchTab': true,
  'browser:closeTab': true,
  'app:installUpdate': true,
  'agents:list': true,
  'agents:signIn': true,
  'agents:setHidden': true,
  'usage:summary': true,
  'chats:export': true,
  'memories:export': true,
  'browser:clearData': true,
  'kodava:status': true,
  'connectors:list': true,
  'connectors:add': true,
  'connectors:connect': true,
  'connectors:cancel': true,
  'connectors:signOut': true,
  'connectors:remove': true,
  'connectors:setEnabled': true,
  'connectors:claudeScan': true,
  'connectors:claudeImport': true,
};
const CHANNELS: ReadonlySet<string> = new Set(Object.keys(ALLOWED));

function subscribe<T>(channel: string, listener: (value: T) => void): () => void {
  const wrapped = (_e: IpcRendererEvent, value: T) => listener(value);
  ipcRenderer.on(channel, wrapped);
  return () => ipcRenderer.removeListener(channel, wrapped);
}

const api: KodawaApi = {
  invoke: (channel, arg) => {
    if (!CHANNELS.has(channel)) return Promise.reject(new Error(`Unknown channel ${channel}`));
    return ipcRenderer.invoke(channel, arg);
  },
  onChatEvent: (listener) => subscribe<ChatEvent>('chat:event', listener),
  onBrowserState: (listener) => subscribe<BrowserState>('browser:state', listener),
  voiceFeed: (samples) => ipcRenderer.send('voice:feed', samples),
  onVoiceEvent: (listener) => subscribe<VoiceEvent>('voice:event', listener),
  onChatsChanged: (listener) => subscribe<void>('chats:changed', () => listener()),
  onUpdate: (listener) => subscribe<UpdateState>('app:update', listener),
  onModelsChanged: (listener) => subscribe<void>('models:changed', () => listener()),
  onPaneEvent: (listener) => subscribe<PaneEvent>('pane:event', listener),
  onTerminalEvent: (listener) => subscribe<TerminalEvent>('terminal:event', listener),
  onConnectorsEvent: (listener) => subscribe<ConnectorState[]>('connectors:event', listener),
  pathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return '';
    }
  },
};

contextBridge.exposeInMainWorld('kodawa', api);
