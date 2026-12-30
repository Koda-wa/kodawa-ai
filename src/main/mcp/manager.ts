import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { maskSecrets } from '@shared/mask';
import type { ApprovalGroup, JsonSchema, Tool } from '../tools/types';
import { mcpImages } from '../tools/images';
import { CONNECTION_GONE, sessionGone } from './lost';
import { claim } from './lease';
import { chatTitle } from '../store/db';

interface ServerConfig {
  id: string;
  /** Prefix for tool names the model sees, e.g. desktop_Click. */
  prefix: string;
  label: string;
  group: ApprovalGroup;
  url: string;
  port: number;
  /** File holding a bearer key; read at connect time, never logged. */
  keyFile?: string;
  /** PowerShell script that starts the server when its port is closed. */
  startScript?: string;
  startArgs?: string[];
}

/** Two optional local servers: control of the Windows desktop, and the user's Zen browser (scripts in ~/tools). */
const TOOLS = path.join(os.homedir(), 'tools');

export const SERVERS: ServerConfig[] = [
  {
    id: 'windows-desktop',
    prefix: 'desktop',
    label: 'Windows desktop (your mouse, keyboard and screen)',
    group: 'desktop',
    url: 'http://127.0.0.1:8932/mcp',
    port: 8932,
    keyFile: path.join(TOOLS, 'desktop-mcp', 'auth.key'),
    startScript: path.join(TOOLS, 'desktop-mcp', 'Start-DesktopMcp.ps1'),
  },
  {
    id: 'zen-browser',
    prefix: 'zen',
    label: 'Your Zen browser',
    group: 'zen',
    url: 'http://127.0.0.1:8931/mcp',
    port: 8931,
    startScript: path.join(TOOLS, 'browser-mcp', 'Start-ZenMcp.ps1'),
    startArgs: ['-BridgeOnly'],
  },
];

function portOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
    s.setTimeout(800, () => {
      s.destroy();
      resolve(false);
    });
  });
}

async function ensureRunning(cfg: ServerConfig): Promise<void> {
  if (await portOpen(cfg.port)) return;
  if (!cfg.startScript || !fs.existsSync(cfg.startScript)) throw new Error(`${cfg.label} is not running.`);
  await new Promise<void>((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', cfg.startScript!, ...(cfg.startArgs ?? [])], {
      windowsHide: true,
      stdio: 'ignore',
    });
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    // The script only launches the server; never wait on it for long.
    const timer = setTimeout(done, 40_000);
    p.on('exit', done);
    p.on('error', done);
  });
  for (let i = 0; i < 40 && !(await portOpen(cfg.port)); i++) await new Promise((r) => setTimeout(r, 500));
  if (!(await portOpen(cfg.port))) throw new Error(`${cfg.label} did not start.`);
}

/** What a chat hears when another chat is using the user's Zen or desktop right now. */
function busyText(cfg: ServerConfig, holder: string): string {
  let title: string | null = null;
  try {
    title = chatTitle(holder);
  } catch {
    // The chat list is not open (tests); the message still says what to do.
  }
  const who = title ? `another chat ("${title.slice(0, 60)}")` : 'another chat';
  return cfg.prefix === 'zen'
    ? `The user's Zen browser is in use by ${who} right now, and two chats in it would click over each other's tabs. ` +
        'Use your own browser instead (browser_open, browser_snapshot, browser_click), which is yours alone, or do other work and try Zen again in a few minutes.'
    : `The mouse and keyboard are in use by ${who} right now, and two chats controlling them at once would collide. ` +
        'Do the parts of the task that need no desktop control first, then try again in a few minutes.';
}

function toolName(prefix: string, name: string): string {
  return `${prefix}_${name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

function toSchema(schema: unknown): JsonSchema {
  const s = (schema ?? {}) as Partial<JsonSchema>;
  return { type: 'object', properties: s.properties ?? {}, ...(s.required ? { required: s.required } : {}) };
}

interface Connection {
  client: Client;
  tools: Tool[];
}

const connections = new Map<string, Connection>();
/** One connect at a time per server, so two chats cannot start it twice. */
const connecting = new Map<string, Promise<Tool[]>>();
const CALL_TIMEOUT_MS = 5 * 60 * 1000;

/** Forgets a server's connection (it went away), so the next use connects again. */
export function dropConnection(id: string): void {
  const c = connections.get(id);
  connections.delete(id);
  void c?.client.close().catch(() => undefined);
}

export function isConnected(id: string): boolean {
  return connections.has(id);
}

/** Connects (starting the server if needed) and turns its MCP tools into app tools. */
export function loadServerTools(cfg: ServerConfig, approval: (group: ApprovalGroup) => boolean): Promise<Tool[]> {
  const existing = connections.get(cfg.id);
  if (existing) return Promise.resolve(existing.tools);
  let pending = connecting.get(cfg.id);
  if (!pending) {
    pending = connect(cfg, approval).finally(() => connecting.delete(cfg.id));
    connecting.set(cfg.id, pending);
  }
  return pending;
}

async function connect(cfg: ServerConfig, approval: (group: ApprovalGroup) => boolean): Promise<Tool[]> {
  await ensureRunning(cfg);
  const headers: Record<string, string> = {};
  if (cfg.keyFile) headers.Authorization = `Bearer ${fs.readFileSync(cfg.keyFile, 'utf8').trim()}`;
  const client = new Client({ name: 'kodawa-ai', version: '0.1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(cfg.url), { requestInit: { headers } }));
  const { tools } = await client.listTools();
  const mapped: Tool[] = tools.map((t) => ({
    name: toolName(cfg.prefix, t.name),
    title: `${cfg.prefix === 'desktop' ? 'Desktop' : 'Zen'}: ${t.name}`,
    description: `[${cfg.label}] ${t.description ?? t.name}`.slice(0, 1000),
    inputSchema: toSchema(t.inputSchema),
    group: cfg.group,
    needsApproval: () => approval(cfg.group),
    summarize: (input) => {
      const brief = Object.entries(input)
        .slice(0, 3)
        .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 40) : JSON.stringify(v)}`)
        .join(', ');
      return `${cfg.prefix === 'desktop' ? 'Desktop' : 'Zen'} ${t.name}${brief ? ` (${brief})` : ''}`;
    },
    run: async (input, ctx) => {
      // One chat at a time: another chat's clicks would land in this chat's tab or under its mouse.
      const holder = ctx.chatId ? claim(cfg.id, ctx.chatId) : null;
      if (holder) return { text: busyText(cfg, holder), isError: true };
      const call = async (c: Client) => {
        const res = await c.callTool({ name: t.name, arguments: input }, undefined, { signal: ctx.signal, timeout: CALL_TIMEOUT_MS });
        const content = (res.content ?? []) as Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
        const text = content.filter((x) => x.type === 'text').map((x) => x.text ?? '').join('\n').trim();
        const { images, skipped } = mcpImages(content);
        const note = skipped ? `\n(${skipped} image${skipped === 1 ? '' : 's'} in a format the model cannot read left out)` : '';
        return { text: (text || (images.length ? 'Image attached.' : 'Done.')) + note, images, isError: res.isError === true };
      };
      // Tools listed before a reconnect still use the server's current connection.
      let active = connections.get(cfg.id)?.client ?? client;
      for (let attempt = 0; ; attempt++) {
        try {
          return await call(active);
        } catch (e) {
          if (ctx.signal.aborted) throw e;
          const msg = (e as Error).message;
          const lost = sessionGone(e);
          // Only the connection that failed is dropped; a newer one is left alone.
          if ((lost || CONNECTION_GONE.test(msg)) && connections.get(cfg.id)?.client === active) dropConnection(cfg.id);
          if (!lost || attempt > 0) return { text: maskSecrets(msg), isError: true };
          // The server refused the call before running it: connect again and make the same call once more.
          try {
            await loadServerTools(cfg, approval);
          } catch (again) {
            if (ctx.signal.aborted) throw again;
            return { text: maskSecrets((again as Error).message), isError: true };
          }
          const fresh = connections.get(cfg.id)?.client;
          if (!fresh || fresh === active) return { text: maskSecrets(msg), isError: true };
          active = fresh;
        }
      }
    },
  }));
  connections.set(cfg.id, { client, tools: mapped });
  return mapped;
}

export async function closeAll(): Promise<void> {
  const closing = [...connections.values()].map(({ client }) => client.close().catch(() => {}));
  connections.clear();
  await Promise.race([Promise.all(closing), new Promise((r) => setTimeout(r, 2000))]);
}
