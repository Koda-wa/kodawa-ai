import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import type { AgentAppStatus, AskQuestion } from '@shared/ipc-types';
import { AGENT_PREFIX, type ModelInfo } from '@shared/models';
import type { PermissionMode } from '@shared/modes';
import { getSetting, setSetting } from '../store/db';
import type { AgentRequest, AgentResult, ToolEvent } from '../agent/loop';
import { AcpClient, type AcpUpdate, type PermissionRequest } from './acp';

/*
 * Agent apps the user has installed and signed in to with their own account (Antigravity with Google, Gemini CLI,
 * Codex with ChatGPT). Each runs as its own program; Kodawa AI talks to it over the Agent Client Protocol and never
 * sees the account's credentials. The app's own tools, limits and billing apply.
 */

interface AgentApp {
  id: string;
  name: string;
  account: string;
  /** Where the program may be. A bare name is looked up on PATH. */
  commands: string[];
  args: string[];
  /** Arguments that start the app's own sign-in in a console window; empty means "run it once and sign in there". */
  login: string[];
  site: string;
  /** What to install when the program is not found. */
  missing: string;
}

export const AGENT_APPS: AgentApp[] = [
  {
    id: 'antigravity',
    name: 'Antigravity',
    account: 'Google account',
    commands: [path.join(process.env.LOCALAPPDATA ?? '', 'agy', 'bin', 'agy.exe'), 'agy'],
    args: ['acp'],
    login: ['login'],
    site: 'https://antigravity.google',
    missing: 'Not installed on this PC. Install Antigravity, then sign in with your Google account.',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    account: 'Google account',
    commands: ['gemini'],
    args: ['--experimental-acp'],
    login: [],
    site: 'https://github.com/google-gemini/gemini-cli',
    missing: 'Not installed on this PC. Install Gemini CLI (npm install -g @google/gemini-cli) and run gemini once to sign in.',
  },
  {
    id: 'codex',
    name: 'Codex',
    account: 'ChatGPT account',
    commands: ['codex-acp'],
    args: [],
    login: [],
    site: 'https://github.com/zed-industries/codex-acp',
    missing: 'Needs codex-acp, the bridge that lets apps talk to Codex. Install it, then sign in once with codex login.',
  },
];

/** A program on PATH, with Windows' extensions. */
function which(name: string): string | null {
  if (path.isAbsolute(name)) return fs.existsSync(name) ? name : null;
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of ['', ...exts]) {
      const p = path.join(dir, name + ext.toLowerCase());
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
  }
  return null;
}

function locate(app: AgentApp): string | null {
  for (const c of app.commands) {
    const p = which(c);
    if (p) return p;
  }
  return null;
}

/** How to start a program: .cmd and .bat files run through cmd.exe. */
function launch(file: string, args: string[]): { command: string; args: string[] } {
  return /\.(cmd|bat)$/i.test(file) ? { command: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', file, ...args] } : { command: file, args };
}

function start(app: AgentApp, file: string, cwd?: string): AcpClient {
  const l = launch(file, app.args);
  return new AcpClient(l.command, l.args, cwd);
}

interface SessionNew {
  sessionId: string;
  models?: { availableModels?: Array<{ modelId: string; name: string }>; currentModelId?: string };
  modes?: { availableModes?: Array<{ id: string; name: string }>; currentModeId?: string };
}

const INIT = { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false } };
const MODELS_KEY = 'agents.models';

type Known = Record<string, Array<{ id: string; name: string }>>;

function known(): Known {
  try {
    return JSON.parse(getSetting(MODELS_KEY) ?? '{}') as Known;
  } catch {
    return {};
  }
}

const statusCache = new Map<string, AgentAppStatus>();

/** Apps the user took out of the model menu. Their models stay saved, so showing them again needs no new check. */
const HIDDEN_KEY = 'agents.hidden';

function hiddenApps(): Set<string> {
  try {
    return new Set(JSON.parse(getSetting(HIDDEN_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}

export function setAgentHidden(id: string, hidden: boolean): void {
  const set = hiddenApps();
  if (hidden) set.add(id);
  else set.delete(id);
  setSetting(HIDDEN_KEY, JSON.stringify([...set]));
  const s = statusCache.get(id);
  if (s) statusCache.set(id, { ...s, hidden });
}

/** Whether each app is installed and signed in, and its models. Starting an app costs no tokens. */
export async function agentApps(refresh = false): Promise<AgentAppStatus[]> {
  return Promise.all(
    AGENT_APPS.map(async (app): Promise<AgentAppStatus> => {
      const hidden = hiddenApps().has(app.id);
      const cached = statusCache.get(app.id);
      if (cached && !refresh) return { ...cached, hidden };
      const file = locate(app);
      const base = { id: app.id, name: app.name, account: app.account, site: app.site, canSignIn: true, missing: app.missing, hidden };
      // A hidden app is not started at launch; Check again still checks it.
      if (hidden && !refresh) return { ...base, installed: !!file, signedIn: (known()[app.id] ?? []).length > 0, models: known()[app.id] ?? [] };
      if (!file) return remember({ ...base, installed: false, signedIn: false, models: [] });
      const client = start(app, file, os.homedir());
      try {
        await client.request('initialize', INIT, 30_000);
        const s = await client.request<SessionNew>('session/new', { cwd: os.homedir(), mcpServers: [] }, 45_000);
        const models = (s.models?.availableModels ?? []).map((m) => ({ id: m.modelId, name: m.name }));
        const all = known();
        all[app.id] = models;
        setSetting(MODELS_KEY, JSON.stringify(all));
        return remember({ ...base, installed: true, signedIn: true, models });
      } catch (e) {
        const msg = (e as Error).message;
        const signIn = /auth|sign ?in|log ?in|credential|unauthori/i.test(msg);
        return remember({ ...base, installed: true, signedIn: false, models: [], ...(signIn ? {} : { error: msg.slice(0, 200) }) });
      } finally {
        client.close();
      }
    }),
  );
}

function remember(s: AgentAppStatus): AgentAppStatus {
  statusCache.set(s.id, s);
  return s;
}

/** Opens the app's own sign-in in a console window; the user signs in there with their account. */
export function signInAgent(id: string): void {
  const app = AGENT_APPS.find((a) => a.id === id);
  const file = app && locate(app);
  if (!app || !file) throw new Error('That app is not installed on this PC.');
  statusCache.delete(id);
  const l = launch(file, app.login);
  // `start` gives the sign-in its own console window, where the app asks for a browser login.
  spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/c', 'start', `${app.name} sign-in`, l.command, ...l.args], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

/** Models of signed-in agent apps for the model picker (from the last check, so the list never waits on an app). */
export function agentModels(): ModelInfo[] {
  const all = known();
  const hidden = hiddenApps();
  return AGENT_APPS.filter((app) => !hidden.has(app.id)).flatMap((app) =>
    (all[app.id] ?? []).map((m) => ({
      id: `${AGENT_PREFIX}${app.id}:${m.id}`,
      label: m.name,
      provider: app.name,
      pinned: false,
      local: false,
      available: true,
      note: `Your ${app.account}`,
      inputs: ['text', 'image'],
      thinks: true,
    })),
  );
}

/* Running chats */

const clients = new Map<string, AcpClient>();
const sessions = new Map<string, { app: string; sessionId: string; modes: string[] }>();

function clientFor(app: AgentApp): AcpClient {
  const have = clients.get(app.id);
  if (have && !have.closed) return have;
  const file = locate(app);
  if (!file) throw new Error(`${app.name} is not installed on this PC. Install it and sign in, then try again.`);
  const c = start(app, file, os.homedir());
  clients.set(app.id, c);
  for (const [k, s] of sessions) if (s.app === app.id) sessions.delete(k);
  return c;
}

/** The agent app's mode for the chat's permission mode, when the app has one. */
export function modeFor(mode: PermissionMode | undefined, available: string[]): string | null {
  const want = mode === 'full' ? ['auto', 'bypassPermissions', 'yolo'] : mode === 'edits' ? ['accept-edits', 'acceptEdits', 'auto_edit'] : ['default'];
  return want.find((m) => available.includes(m)) ?? null;
}

/** The earlier part of the chat, for a session that starts in the middle of it (after a restart, or a model switch). */
export function earlier(turns: AgentRequest['turns']): string {
  const before = turns.slice(0, -1).filter((t) => t.text.trim());
  if (!before.length) return '';
  let text = before.map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.text.trim()}`).join('\n\n');
  if (text.length > 60_000) text = `[... earlier messages left out]\n\n${text.slice(-60_000)}`;
  return `This conversation started earlier; here is what was said so far:\n\n${text}\n\n---\n\n`;
}

/** Runs one answer of a chat on an agent app, with the same events as the Bedrock agent loop. */
export async function runAgentApp(req: AgentRequest): Promise<AgentResult> {
  const [, appId, ...rest] = req.modelId.split(':');
  const app = AGENT_APPS.find((a) => a.id === appId);
  const model = rest.join(':');
  if (!app) throw new Error('Unknown agent app.');
  const client = clientFor(app);
  const key = req.chatId ?? `run-${Date.now()}`;
  let s = sessions.get(key);
  let fresh = false;
  if (!s || s.app !== app.id) {
    await client.request('initialize', INIT, 30_000);
    const made = await client.request<SessionNew>('session/new', { cwd: req.workdir ?? os.homedir(), mcpServers: [] }, 60_000);
    s = { app: app.id, sessionId: made.sessionId, modes: (made.modes?.availableModes ?? []).map((m) => m.id) };
    sessions.set(key, s);
    fresh = true;
  }
  const sid = s.sessionId;
  if (model) await client.request('session/set_model', { sessionId: sid, modelId: model }, 30_000).catch(() => undefined);
  const mode = modeFor(req.mode, s.modes);
  if (mode) await client.request('session/set_mode', { sessionId: sid, modeId: mode }, 30_000).catch(() => undefined);

  const last = req.turns[req.turns.length - 1];
  const text = `${fresh ? earlier(req.turns) : ''}${last?.text ?? ''}`;
  const prompt: object[] = [{ type: 'text', text }];
  for (const img of last?.images ?? []) prompt.push({ type: 'image', mimeType: `image/${img.format === 'jpeg' ? 'jpeg' : img.format}`, data: Buffer.from(img.bytes).toString('base64') });

  const tools = new Map<string, ToolEvent>();
  const toolEvent = (u: AcpUpdate): ToolEvent | null => {
    const id = u.toolCallId;
    if (!id) return null;
    const prev = tools.get(id);
    const title = u.title ?? prev?.title ?? String(u.kind ?? 'Step');
    const status: ToolEvent['status'] = u.status === 'completed' ? 'done' : u.status === 'failed' ? 'error' : 'running';
    const e: ToolEvent = { toolUseId: id, name: String(u.kind ?? prev?.name ?? 'tool'), title, summary: title, status, ...(status === 'error' ? { error: 'The step failed.' } : {}) };
    tools.set(id, e);
    return e;
  };
  client.listen(sid, (u) => {
    if (u.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' && u.content.text) {
      req.onText(u.content.text);
      req.onStream?.(u.content.text.length);
    } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
      const e = toolEvent(u);
      if (e) req.onTool(e);
    }
  });
  client.onPermission = async (p: PermissionRequest) => {
    if (p.sessionId !== sid) return null;
    const allow = p.options.find((o) => o.kind === 'allow_once') ?? p.options.find((o) => /allow/i.test(o.kind ?? o.name));
    if (req.mode === 'full' && allow) return allow.optionId;
    if (!req.answer) return null;
    const ask: AskQuestion = { question: `${app.name} wants to: ${p.toolCall?.title ?? 'run a step'}`, options: p.options.map((o) => ({ label: o.name })) };
    const toolUseId = `perm-${p.toolCall?.toolCallId ?? Date.now()}`;
    const waiting: ToolEvent = { toolUseId, name: 'ask_user', title: 'Permission', summary: ask.question, status: 'waiting', ask };
    req.onTool(waiting);
    const given = await req.answer(waiting, req.signal);
    req.onTool({ ...waiting, status: 'done', detail: given ?? 'Stopped' });
    return p.options.find((o) => o.name === given)?.optionId ?? null;
  };
  const stop = () => client.notify('session/cancel', { sessionId: sid });
  req.signal.addEventListener('abort', stop, { once: true });
  try {
    const r = await client.request<{ stopReason?: string; usage?: { inputTokens?: number; outputTokens?: number; cachedReadTokens?: number; cachedWriteTokens?: number } }>(
      'session/prompt',
      { sessionId: sid, prompt },
    );
    const usage = {
      inputTokens: Math.max(0, (r.usage?.inputTokens ?? 0) - (r.usage?.cachedReadTokens ?? 0)),
      outputTokens: r.usage?.outputTokens ?? 0,
      cacheReadTokens: r.usage?.cachedReadTokens ?? 0,
      cacheWriteTokens: r.usage?.cachedWriteTokens ?? 0,
    };
    req.onUsage?.(usage);
    // The chat's running total, saved with the answer.
    if (req.usage) for (const k of Object.keys(usage) as Array<keyof typeof usage>) req.usage[k] += usage[k];
    if (req.signal.aborted || r.stopReason === 'cancelled') throw new Error('aborted');
    return { ...usage, steps: tools.size + 1, stopReason: r.stopReason ?? 'end_turn' };
  } catch (e) {
    if (client.closed) sessions.delete(key);
    throw e;
  } finally {
    req.signal.removeEventListener('abort', stop);
    client.listen(sid, null);
  }
}

/** Forgets a chat's agent session (the chat was deleted). */
export function dropAgentSession(chatId: string): void {
  sessions.delete(chatId);
}

export function closeAgentApps(): void {
  for (const c of clients.values()) c.close();
  clients.clear();
  sessions.clear();
}
