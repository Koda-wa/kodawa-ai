import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { shell } from 'electron';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { auth, UnauthorizedError, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { ApprovalGroup, ClaudeServer, ConnectorConfig, ConnectorInput, ConnectorState, ConnectorTool } from '@shared/ipc-types';
import { CATALOG } from '@shared/connectors';
import { maskSecrets } from '@shared/mask';
import { getSetting, setSetting } from '../store/db';
import type { JsonSchema, Tool, ToolContext, ToolGroup } from '../tools/types';
import { mcpImages } from '../tools/images';
import { CONNECTION_GONE, sessionGone } from './lost';
import { acquireCallback, closeCallbackServer, waitForCode } from './oauth-callback';
import { dropSecrets, loadSecrets, patchSecrets, signText, type ConnectorSecrets } from './vault';
import pkg from '../../../package.json';

const CONFIG_KEY = 'connectors';
const CALL_TIMEOUT_MS = 5 * 60 * 1000;
const CONNECT_TIMEOUT_MS = 45_000;
const RETRY_AFTER_MS = 2 * 60 * 1000;
/** Tool name starts the app's own tools use; a connector with one of these ids gets "-mcp" added. */
const RESERVED = new Set(['browser', 'files', 'shell', 'memory', 'desktop', 'zen', 'agents', 'skill', 'skills', 'plan', 'terminal', 'image']);

interface Live {
  /** Changes whenever a connect starts or the connector is disabled, removed or edited; a connect from an older one is stale. */
  gen: number;
  client: Client | null;
  tools: Tool[];
  info: ConnectorTool[];
  status: ConnectorState['status'];
  error?: string;
  signedIn: boolean;
  failedAt?: number;
  signIn?: AbortController;
  connecting?: Promise<void>;
  /** The connect in flight may open a browser sign-in. */
  interactive?: boolean;
}

const live = new Map<string, Live>();
/** Calls being made again after a lost session, so a second loss is reported instead of retried again. */
const retried = new WeakSet<ToolContext>();
let nextGen = 0;
let sink: (list: ConnectorState[]) => void = () => undefined;

export function setConnectorsSink(fn: (list: ConnectorState[]) => void): void {
  sink = fn;
}

/* Saved connectors */

/** A config as older versions saved it, with the real address and arguments in plain text. */
type StoredConfig = ConnectorConfig & { args?: string[] };

/** A path segment that looks like a token: long, and with a digit, mixed case, hex or base64 characters. */
function looksLikeToken(seg: string): boolean {
  if (seg.length < 12) return false;
  return /\d/.test(seg) || (/[a-z]/.test(seg) && /[A-Z]/.test(seg)) || /^[0-9a-f]+$/i.test(seg) || /[+=]/.test(seg);
}

/** The address with its query, userinfo and token-like path segments removed. */
function redactUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname
      .split('/')
      .map((seg) => (looksLikeToken(seg) ? '…' : seg))
      .join('/');
    return `${u.origin}${path}`;
  } catch {
    return 'address';
  }
}

/** Keyed hash of the real address or command line; stands in for them in the plain config. Never sent to the window. */
function signature(kind: 'http' | 'stdio', url?: string, command?: string, args?: string[]): Promise<string> {
  const text = kind === 'http' ? `http\0${(url ?? '').trim()}` : `stdio\0${(command ?? '').trim()}\0${(args ?? []).join('\0')}`;
  return signText(text);
}

/** The plain config without its real address and arguments (and without a signature; see migrate). */
function redacted(c: StoredConfig): ConnectorConfig {
  const { args, url, ...rest } = c;
  return {
    ...rest,
    ...(c.kind === 'http' ? (url ? { url: redactUrl(url) } : {}) : { argCount: args?.length ?? c.argCount ?? 0 }),
  };
}

function loadStored(): StoredConfig[] {
  try {
    const v = JSON.parse(getSetting(CONFIG_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? (v as StoredConfig[]).filter((c) => c && typeof c.id === 'string' && (c.kind === 'http' || c.kind === 'stdio')) : [];
  } catch {
    return [];
  }
}

const migrating = new Set<string>();

/** Moves the plain address and arguments of a config saved by an older version into the vault, then rewrites it redacted. */
function migrate(c: StoredConfig): void {
  if (migrating.has(c.id)) return;
  migrating.add(c.id);
  const target = c.kind === 'http' ? { url: c.url } : { args: c.args ?? [] };
  void patchSecrets(c.id, (s) => {
    s.target ??= target;
  })
    .then(async () => {
      const sig = await signature(c.kind, c.url, c.command, c.args);
      const list = loadStored();
      if (!list.some((x) => x.id === c.id)) return dropSecrets(c.id);
      saveConfigs(list.map((x) => (x.id === c.id && !x.sig ? { ...redacted(x), sig } : x)));
    })
    .catch(() => undefined)
    .finally(() => migrating.delete(c.id));
}

/** Saved connectors, always in their redacted form. */
function loadConfigs(): ConnectorConfig[] {
  return loadStored().map((c) => {
    if (c.sig) return c;
    migrate(c);
    return redacted(c);
  });
}

function saveConfigs(list: ConnectorConfig[]): void {
  setSetting(CONFIG_KEY, JSON.stringify(list));
}

function configOf(id: string): ConnectorConfig {
  const c = loadConfigs().find((x) => x.id === id);
  if (!c) throw new Error('Connector not found.');
  return c;
}

function state(id: string): Live {
  let l = live.get(id);
  if (!l) {
    l = { gen: 0, client: null, tools: [], info: [], status: 'off', signedIn: false };
    live.set(id, l);
  }
  return l;
}

function snapshot(c: ConnectorConfig): ConnectorState {
  const l = state(c.id);
  // The signature stays in the main process.
  const config = { ...c };
  delete config.sig;
  return { config, status: l.status, tools: l.info, signedIn: l.signedIn, ...(l.error ? { error: l.error } : {}) };
}

export function listConnectors(): ConnectorState[] {
  return loadConfigs().map(snapshot);
}

function emit(): void {
  sink(listConnectors());
}

function set(id: string, patch: Partial<Live>): void {
  Object.assign(state(id), patch);
  emit();
}

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24) || 'connector';

function freeId(base: string, taken: Set<string>): string {
  let id = RESERVED.has(base) ? `${base}-mcp` : base;
  for (let n = 2; taken.has(id); n++) id = `${base}-${n}`;
  return id;
}

/* Browser sign-in (OAuth with dynamic client registration and PKCE) */

class SignIn implements OAuthClientProvider {
  authUrl: URL | null = null;
  lastState = '';

  constructor(
    private readonly id: string,
    private readonly redirect: string,
    private readonly gen: number,
  ) {}

  get redirectUrl(): string {
    return this.redirect;
  }

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Kodawa AI',
      redirect_uris: [this.redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  state(): string {
    this.lastState = randomUUID();
    return this.lastState;
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    const c = (await loadSecrets(this.id)).oauth?.client as (OAuthClientInformationMixed & { redirect_uris?: string[] }) | undefined;
    // Registered for another callback port: register again.
    if (c?.redirect_uris && !c.redirect_uris.includes(this.redirect)) return undefined;
    return c;
  }

  /** Saves nothing once the connector was removed, signed out or reconnected since this sign-in's connect began. */
  private patch(change: (s: ConnectorSecrets) => void): Promise<void> {
    const live = () => isCurrent(this.id, this.gen) && loadStored().some((c) => c.id === this.id);
    return live() ? patchSecrets(this.id, change, live) : Promise.resolve();
  }

  async saveClientInformation(client: OAuthClientInformationMixed): Promise<void> {
    await this.patch((s) => {
      s.oauth = { ...s.oauth, client };
    });
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    return (await loadSecrets(this.id)).oauth?.tokens as OAuthTokens | undefined;
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.patch((s) => {
      s.oauth = { ...s.oauth, tokens };
    });
  }

  /** Only remembered here: the browser opens when the user asked to connect, never on its own. */
  redirectToAuthorization(url: URL): void {
    this.authUrl = url;
  }

  async saveCodeVerifier(verifier: string): Promise<void> {
    await this.patch((s) => {
      s.oauth = { ...s.oauth, verifier };
    });
  }

  async codeVerifier(): Promise<string> {
    const v = (await loadSecrets(this.id)).oauth?.verifier;
    if (!v) throw new Error('No sign-in is in progress.');
    return v;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    await this.patch((s) => {
      if (scope === 'all') delete s.oauth;
      else if (s.oauth) delete s.oauth[scope === 'client' ? 'client' : scope === 'tokens' ? 'tokens' : scope === 'verifier' ? 'verifier' : 'discovery'];
    });
  }

  async saveDiscoveryState(discovery: OAuthDiscoveryState): Promise<void> {
    await this.patch((s) => {
      s.oauth = { ...s.oauth, discovery };
    });
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    return (await loadSecrets(this.id)).oauth?.discovery as OAuthDiscoveryState | undefined;
  }
}

/* Connector errors */

const HIDDEN = '[hidden]';

/** The connector's own secret values: header and environment values, arguments, and the parts of its address that carry keys. */
/** Header or environment names whose values are secret whatever they look like. */
const SECRET_NAME = /key|token|secret|pass|auth|cookie|session|credential|bearer/i;
/** Error text is cut to this before scrubbing: the server controls it, and the UI shows one status line. */
const MAX_ERROR = 2000;

/**
 * Values to hide in error text: secrets by their name, query values and userinfo of the address, and other values (arguments,
 * environment, path segments) only when they look like tokens, so ordinary words such as "serve" or "true" stay readable.
 */
function secretStrings(s: ConnectorSecrets): string[] {
  const out = new Set<string>();
  const add = (v: unknown, always = false) => {
    if (typeof v === 'string' && v.length >= 4 && (always || looksLikeToken(v))) out.add(v);
  };
  for (const [name, v] of Object.entries(s.values)) add(v, SECRET_NAME.test(name));
  for (const a of s.target?.args ?? []) {
    if (!a.startsWith('-')) add(a);
    else if (a.includes('=')) add(a.slice(a.indexOf('=') + 1), SECRET_NAME.test(a.slice(0, a.indexOf('='))));
  }
  if (s.target?.url) {
    try {
      const u = new URL(s.target.url);
      // A user name is often just a name; a password never is.
      add(u.username);
      add(u.password, true);
      for (const pair of u.search.slice(1).split('&')) {
        const v = pair.slice(pair.indexOf('=') + 1);
        add(v, true);
        try {
          add(decodeURIComponent(v), true);
        } catch {
          // Not valid percent-encoding: the raw value is already covered.
        }
      }
      for (const seg of u.pathname.split('/')) add(seg);
    } catch {
      // Not a URL: its parts cannot be told apart.
    }
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** Error text safe to store and show: addresses lose their query, userinfo and token-like segments, then the connector's secrets are hidden. */
export function scrubError(secrets: ConnectorSecrets, text: string): string {
  const raw = String(text);
  let out = raw.length > MAX_ERROR ? `${raw.slice(0, MAX_ERROR)}…` : raw;
  // Bounded quantifiers keep this linear on long, server-made text.
  out = out.replace(/\b[a-z][a-z0-9+.-]{0,31}:\/\/[^\s"'<>`]{1,2048}/gi, (m) => {
    let url = m;
    let tail = '';
    while (url.length && ').,;]'.includes(url[url.length - 1]!)) {
      tail = url[url.length - 1] + tail;
      url = url.slice(0, -1);
    }
    return (/^(?:https?|wss?):/i.test(url) ? redactUrl(url) : url.replace(/\/\/[^/@\s]*@/, '//').replace(/[?#].*$/, '')) + tail;
  });
  for (const v of secretStrings(secrets)) out = out.split(v).join(HIDDEN);
  return maskSecrets(out);
}

async function cleanError(id: string, text: string): Promise<string> {
  return scrubError(await loadSecrets(id).catch((): ConnectorSecrets => ({ values: {} })), text);
}

/* Connecting */

function within<T>(ms: number, work: Promise<T>, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(message)), ms);
    work.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(t);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

/** The real address and arguments from the vault. */
async function targetOf(cfg: ConnectorConfig): Promise<NonNullable<ConnectorSecrets['target']>> {
  const t = (await loadSecrets(cfg.id)).target;
  if (!t || (cfg.kind === 'http' && !t.url) || (cfg.kind === 'stdio' && !t.args && (cfg.argCount ?? 0) > 0)) {
    throw new Error('The saved address is not available. Add the connector again.');
  }
  return t;
}

/** Connects `client`; on any failure closes it so no transport or child process is left behind. */
async function connectClosing(client: Client, transport: Parameters<Client['connect']>[0], message: string, onFail?: () => Promise<void>): Promise<void> {
  try {
    await within(CONNECT_TIMEOUT_MS, client.connect(transport), message);
  } catch (e) {
    await onFail?.();
    await client.close().catch(() => undefined);
    throw e;
  }
}

async function openClient(cfg: ConnectorConfig, target: NonNullable<ConnectorSecrets['target']>, signIn?: SignIn): Promise<Client> {
  const secrets = await loadSecrets(cfg.id);
  const client = new Client({ name: 'kodawa-ai', version: pkg.version });
  if (cfg.kind === 'stdio') {
    if (!cfg.command) throw new Error('No command set.');
    const transport = new StdioClientTransport({
      command: cfg.command,
      args: target.args ?? [],
      ...(cfg.cwd ? { cwd: cfg.cwd } : {}),
      env: { ...getDefaultEnvironment(), ...secrets.values },
      stderr: 'pipe',
    });
    let errText = '';
    transport.stderr?.on('data', (d: Buffer) => {
      errText = (errText + d.toString('utf8')).slice(-600);
    });
    try {
      await connectClosing(client, transport, 'The command did not start an MCP server in time.', () => transport.close().catch(() => undefined));
    } catch (e) {
      const tail = errText.trim().split('\n').slice(-3).join(' ');
      throw new Error(`${(e as Error).message}${tail ? ` (${tail})` : ''}`, { cause: e });
    }
    return client;
  }
  if (!target.url) throw new Error('No address set.');
  const url = new URL(target.url);
  const headers = cfg.auth === 'oauth' ? {} : { ...secrets.values };
  const authProvider = cfg.auth === 'oauth' ? signIn : undefined;
  const sse = () => new SSEClientTransport(url, { ...(authProvider ? { authProvider } : {}), requestInit: { headers } });
  if (/\/sse\/?$/.test(url.pathname)) {
    await connectClosing(client, sse(), 'The server did not answer in time.');
    return client;
  }
  try {
    await connectClosing(
      client,
      new StreamableHTTPClientTransport(url, { ...(authProvider ? { authProvider } : {}), requestInit: { headers } }),
      'The server did not answer in time.',
    );
    return client;
  } catch (e) {
    if (e instanceof UnauthorizedError || !/\b(404|405)\b|Not Found|Method Not Allowed/i.test((e as Error).message)) throw e;
    // An older server that speaks MCP over SSE.
    const again = new Client({ name: 'kodawa-ai', version: pkg.version });
    await connectClosing(again, sse(), 'The server did not answer in time.');
    return again;
  }
}

function toolName(prefix: string, name: string): string {
  return `${prefix}_${name}`.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

/** A free tool name: the base is cut short enough that the numeric suffix always fits in 64 characters. */
export function uniqueToolName(prefix: string, name: string, seen: Set<string>): string {
  const base = toolName(prefix, name);
  let out = base;
  for (let n = 2; seen.has(out); n++) {
    const suffix = `_${n}`;
    out = base.slice(0, 64 - suffix.length) + suffix;
  }
  return out;
}

function toSchema(schema: unknown): JsonSchema {
  const s = (schema ?? {}) as Record<string, unknown>;
  return {
    type: 'object',
    properties: (s.properties as Record<string, unknown>) ?? {},
    ...(Array.isArray(s.required) ? { required: s.required as string[] } : {}),
    ...(s.$defs ? { $defs: s.$defs } : {}),
    ...(s.definitions ? { definitions: s.definitions } : {}),
  } as JsonSchema;
}

type Content = { type: string; text?: string; data?: string; mimeType?: string; resource?: { text?: string; uri?: string } };

async function listAllTools(client: Client) {
  const all: Awaited<ReturnType<Client['listTools']>>['tools'] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const r = await client.listTools(cursor ? { cursor } : undefined);
    all.push(...r.tools);
    cursor = r.nextCursor;
    if (!cursor) break;
  }
  return all;
}

/** Thrown when the connector was disabled, removed, edited or reconnected while this connect was running. */
class StaleConnect extends Error {
  constructor() {
    super('This connect was replaced.');
  }
}

const isCurrent = (id: string, gen: number) => live.get(id)?.gen === gen;

function assertCurrent(id: string, gen: number): void {
  if (!isCurrent(id, gen)) throw new StaleConnect();
}

/** Lists the tools of a connected client and makes it the connector's live client. Closes `client` on any failure or when stale. */
async function adopt(cfg: ConnectorConfig, gen: number, client: Client): Promise<void> {
  try {
    assertCurrent(cfg.id, gen);
    await finishConnect(cfg, client, gen);
  } catch (e) {
    await client.close().catch(() => undefined);
    throw e;
  }
}

async function finishConnect(cfg: ConnectorConfig, client: Client, gen: number): Promise<void> {
  const tools = await within(CONNECT_TIMEOUT_MS, listAllTools(client), 'The server did not list its tools in time.');
  assertCurrent(cfg.id, gen);
  const prefix = cfg.id.replace(/-/g, '_');
  const seen = new Set<string>();
  const mapped: Tool[] = [];
  const info: ConnectorTool[] = [];
  for (const t of tools) {
    const name = uniqueToolName(prefix, t.name, seen);
    seen.add(name);
    const readOnly = t.annotations?.readOnlyHint === true;
    info.push({ name: t.name, description: (t.description ?? '').slice(0, 300), readOnly });
    mapped.push({
      name,
      title: `${cfg.name}: ${t.title ?? t.annotations?.title ?? t.name}`,
      description: `[${cfg.name}] ${t.description ?? t.name}`.slice(0, 4000),
      inputSchema: toSchema(t.inputSchema),
      group: 'connectors',
      // Reading never asks; anything else asks in Ask first when Connectors is switched on in Settings.
      needsApproval: () => !readOnly && approvalFor('connectors'),
      summarize: (input) => {
        const brief = Object.entries(input)
          .slice(0, 3)
          .map(([k, v]) => `${k}=${typeof v === 'string' ? v.slice(0, 40) : JSON.stringify(v)?.slice(0, 40)}`)
          .join(', ');
        return `${cfg.name} ${t.name}${brief ? ` (${brief})` : ''}`;
      },
      run: async (input, ctx) => {
        try {
          const res = await client.callTool({ name: t.name, arguments: input }, undefined, { signal: ctx.signal, timeout: CALL_TIMEOUT_MS });
          const content = (res.content ?? []) as Content[];
          const texts = content.flatMap((c) => (c.type === 'text' ? [c.text ?? ''] : c.type === 'resource' && c.resource?.text ? [c.resource.text] : []));
          if (!texts.length && res.structuredContent) texts.push(JSON.stringify(res.structuredContent, null, 2));
          const { images, skipped } = mcpImages(content);
          const note = skipped ? `\n(${skipped} image${skipped === 1 ? '' : 's'} in a format the model cannot read left out)` : '';
          const text = texts.join('\n').trim();
          return { text: (text || (images.length ? 'Image attached.' : 'Done.')) + note, images, isError: res.isError === true };
        } catch (e) {
          if (ctx.signal.aborted) throw e;
          const msg = (e as Error).message;
          const lost = sessionGone(e);
          // Only the client this tool was built for may be torn down; a newer connection is left alone.
          if (live.get(cfg.id)?.client === client) {
            if (e instanceof UnauthorizedError) drop(cfg.id, 'signin', 'Sign in again.');
            else if (lost || CONNECTION_GONE.test(msg)) drop(cfg.id, 'off');
          }
          if (lost && !retried.has(ctx)) {
            // The server refused the call before running it: make the same call once more on a new connection.
            const again = await reconnected(cfg.id, client, name);
            if (again) {
              const retry = { ...ctx };
              retried.add(retry);
              return again.run(input, retry);
            }
          }
          return { text: await cleanError(cfg.id, msg), isError: true };
        }
      },
    });
  }
  client.onclose = () => {
    const l = live.get(cfg.id);
    if (l?.client === client) set(cfg.id, { client: null, tools: [], status: 'off' });
  };
  const secrets = await loadSecrets(cfg.id);
  assertCurrent(cfg.id, gen);
  const previous = state(cfg.id).client;
  set(cfg.id, { client, tools: mapped, info, status: 'connected', error: undefined, failedAt: undefined, signedIn: !!secrets.oauth?.tokens });
  if (previous && previous !== client) void previous.close().catch(() => undefined);
}

/**
 * After a server forgot the session: connects again quietly, unless the connector was switched off or removed meanwhile,
 * and returns the same tool on the new connection. A connection another call already made is used as it is.
 */
async function reconnected(id: string, old: Client, name: string): Promise<Tool | undefined> {
  try {
    const cfg = loadConfigs().find((c) => c.id === id);
    if (!cfg?.enabled) return undefined;
    if (!live.get(id)?.client) await connectOnce(cfg, false);
    const l = live.get(id);
    return l?.client && l.client !== old ? l.tools.find((t) => t.name === name) : undefined;
  } catch {
    return undefined;
  }
}

function drop(id: string, status: ConnectorState['status'] = 'off', error?: string): void {
  const l = live.get(id);
  const client = l?.client;
  if (l) Object.assign(l, { client: null, tools: [], status, ...(error ? { error } : {}) });
  void client?.close().catch(() => undefined);
  emit();
}

/** Ends everything of the connector that is running (a connect, a browser sign-in, its client) so none of it can come back. */
function retire(id: string): void {
  const l = live.get(id);
  if (l) {
    l.gen = ++nextGen;
    l.signIn?.abort();
    l.signIn = undefined;
    l.connecting = undefined;
    l.interactive = false;
  }
  drop(id, 'off');
}

/** Opens a browser sign-in only when the user asked for it (interactive); otherwise a missing sign-in is just reported. */
async function connect(cfg: ConnectorConfig, interactive: boolean, gen: number): Promise<void> {
  set(cfg.id, { status: 'connecting', error: undefined });
  const target = await targetOf(cfg);
  let page: { url: string; release: () => void } | undefined;
  try {
    let signIn: SignIn | undefined;
    if (cfg.auth === 'oauth') {
      // A quiet reconnect reuses the address its client was registered with, so it needs no callback page.
      const stored = interactive ? undefined : storedRedirect(await loadSecrets(cfg.id));
      if (stored) signIn = new SignIn(cfg.id, stored, gen);
      else {
        page = await acquireCallback();
        signIn = new SignIn(cfg.id, page.url, gen);
      }
    }
    try {
      await adopt(cfg, gen, await openClient(cfg, target, signIn));
    } catch (e) {
      if (!(e instanceof UnauthorizedError) || !signIn) throw e;
      assertCurrent(cfg.id, gen);
      if (!interactive || !signIn.authUrl) {
        set(cfg.id, { status: 'signin', signedIn: false });
        return;
      }
      const authUrl = signIn.authUrl;
      // Sign-in pages are web pages; anything else is refused.
      if (authUrl.protocol !== 'https:' && !(authUrl.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/.test(authUrl.hostname))) {
        throw new Error('The server asked to open an unsafe sign-in address.', { cause: e });
      }
      const abort = new AbortController();
      set(cfg.id, { status: 'waiting', signIn: abort });
      const code = waitForCode(signIn.lastState, cfg.name, abort.signal);
      // Awaited below; this only keeps an early failure from being reported as unhandled.
      code.catch(() => undefined);
      try {
        await shell.openExternal(authUrl.toString());
      } catch (err) {
        abort.abort();
        throw new Error(`Could not open the browser: ${(err as Error).message}`, { cause: err });
      }
      try {
        await auth(signIn, { serverUrl: target.url!, authorizationCode: await code });
      } finally {
        const l = live.get(cfg.id);
        if (l?.signIn === abort) l.signIn = undefined;
      }
      assertCurrent(cfg.id, gen);
      set(cfg.id, { status: 'connecting', signedIn: true });
      await adopt(cfg, gen, await openClient(cfg, target, signIn));
    }
  } finally {
    page?.release();
  }
}

/** The callback address the saved client registration already uses, if any. */
function storedRedirect(secrets: ConnectorSecrets): string | undefined {
  const uris = (secrets.oauth?.client as { redirect_uris?: unknown } | undefined)?.redirect_uris;
  return Array.isArray(uris) ? uris.find((u): u is string => typeof u === 'string' && /^http:\/\/localhost:\d+\/callback$/.test(u)) : undefined;
}

function connectOnce(cfg: ConnectorConfig, interactive: boolean): Promise<void> {
  const l = state(cfg.id);
  // A quiet background connect is running and the user clicked Connect: let it finish, then sign in if still needed.
  if (l.connecting && interactive && !l.interactive) {
    const queued = l.gen;
    return l.connecting.then(() => {
      // Switched off, signed out, removed or edited while waiting: the queued sign-in must not start.
      const cur = live.get(cfg.id);
      return !cur || cur.gen !== queued || cur.status === 'connected' ? undefined : connectOnce(cfg, true);
    });
  }
  if (l.connecting) return l.connecting;
  const gen = (l.gen = ++nextGen);
  l.interactive = interactive;
  const work: Promise<void> = connect(cfg, interactive, gen)
    .catch(async (e: unknown) => {
      // Replaced, disabled or removed meanwhile: whoever did that owns the state now.
      if (!isCurrent(cfg.id, gen)) return;
      const raw = (e as Error).message || String(e);
      const message = await cleanError(cfg.id, raw);
      if (!isCurrent(cfg.id, gen)) return;
      set(cfg.id, { status: raw === 'Sign-in cancelled.' ? 'signin' : 'error', error: message, failedAt: Date.now(), client: null, tools: [] });
    })
    .finally(() => {
      const cur = live.get(cfg.id);
      if (cur?.connecting === work) cur.connecting = undefined;
    });
  l.connecting = work;
  return work;
}

let approvalFor: (group: ApprovalGroup) => boolean = () => true;

/** Tools of every connector that is switched on and connected. */
/** Connected apps as groups of tools, for offering them by name when there are too many to send every time. */
export function connectorGroups(approval: (group: ApprovalGroup) => boolean): ToolGroup[] {
  approvalFor = approval;
  return loadConfigs()
    .filter((c) => c.enabled)
    .flatMap((c) => {
      const l = live.get(c.id);
      if (!l || l.status !== 'connected' || !l.tools.length) return [];
      const names = l.info.map((t) => t.name);
      const summary = `${names.length} tool${names.length === 1 ? '' : 's'}: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', and more' : ''}.`;
      return [{ id: c.id, title: c.name, summary, tools: l.tools }];
    });
}

export function connectorTools(approval: (group: ApprovalGroup) => boolean): Tool[] {
  approvalFor = approval;
  const on = new Set(
    loadConfigs()
      .filter((c) => c.enabled)
      .map((c) => c.id),
  );
  return [...live.entries()].filter(([id, l]) => on.has(id) && l.status === 'connected').flatMap(([, l]) => l.tools);
}

/** Connects switched-on connectors that are not connected yet, without opening a browser. */
export async function ensureConnectors(): Promise<void> {
  const now = Date.now();
  await Promise.all(
    loadConfigs()
      .filter((c) => c.enabled)
      .filter((c) => {
        const l = state(c.id);
        if (l.status === 'connected' || l.status === 'waiting' || l.status === 'signin') return false;
        return !l.failedAt || now - l.failedAt > RETRY_AFTER_MS;
      })
      .map((c) => connectOnce(c, false)),
  );
}

export async function addConnector(input: ConnectorInput): Promise<ConnectorState> {
  const list = loadConfigs();
  const name = input.name.trim();
  if (!name) throw new Error('Give the connector a name.');
  if (input.kind === 'http') {
    const u = new URL(input.url ?? '');
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname)))
      throw new Error('Use an https:// address (http only for this PC).');
  } else if (!input.command?.trim()) throw new Error('Give the command that starts the server.');
  const existing = input.id ? list.find((c) => c.id === input.id) : undefined;
  const secrets = Object.fromEntries(Object.entries(input.secrets ?? {}).filter(([k]) => k.trim()));
  const url = input.kind === 'http' ? input.url!.trim() : undefined;
  const command = input.kind === 'stdio' ? input.command!.trim() : undefined;
  const args = input.kind === 'stdio' ? (input.args ?? []) : undefined;
  const cfg: ConnectorConfig = {
    id: existing?.id ?? freeId(input.catalogId ?? slug(name), new Set(list.map((c) => c.id))),
    name,
    ...(input.catalogId ? { catalogId: input.catalogId } : {}),
    kind: input.kind,
    ...(url
      ? { url: redactUrl(url) }
      : {
          command,
          argCount: args?.length ?? 0,
          ...(input.cwd ? { cwd: input.cwd } : {}),
        }),
    sig: await signature(input.kind, url, command, args),
    auth: input.kind === 'stdio' ? 'none' : input.auth,
    secretNames: [...new Set([...(existing?.secretNames ?? []).filter((n) => n in secrets || !input.secrets), ...Object.keys(secrets)])],
    enabled: existing?.enabled ?? true,
    addedAt: existing?.addedAt ?? Date.now(),
  };
  // The real address and arguments live only in the vault.
  await patchSecrets(cfg.id, (s) => {
    s.target = url ? { url } : { args: args ?? [] };
    for (const [k, v] of Object.entries(secrets)) if (v) s.values[k] = v;
  });
  saveConfigs(existing ? list.map((c) => (c.id === cfg.id ? cfg : c)) : [...list, cfg]);
  if (existing) retire(cfg.id);
  emit();
  return snapshot(cfg);
}

/** Connects now, signing in in the browser if the connector needs it. Resolves when that is done or failed. */
export async function connectConnector(id: string): Promise<ConnectorState> {
  const cfg = configOf(id);
  if (!state(id).connecting) drop(id, 'off');
  await connectOnce(cfg, true);
  return snapshot(cfg);
}

export function cancelSignIn(id: string): void {
  state(id).signIn?.abort();
}

export async function signOut(id: string): Promise<ConnectorState> {
  const cfg = configOf(id);
  cancelSignIn(id);
  retire(id);
  drop(id, 'signin');
  await patchSecrets(id, (s) => {
    delete s.oauth;
  });
  set(id, { signedIn: false, error: undefined });
  return snapshot(cfg);
}

export function removeConnector(id: string): void {
  retire(id);
  live.delete(id);
  dropSecrets(id);
  saveConfigs(loadConfigs().filter((c) => c.id !== id));
  emit();
}

export async function setConnectorEnabled(id: string, enabled: boolean): Promise<ConnectorState> {
  const list = loadConfigs().map((c) => (c.id === id ? { ...c, enabled } : c));
  saveConfigs(list);
  const cfg = configOf(id);
  if (!enabled) retire(id);
  else void connectOnce(cfg, false);
  emit();
  return snapshot(cfg);
}

export async function closeConnectors(): Promise<void> {
  const closing = [...live.values()].map((l) => {
    // A connect still running sees itself replaced and closes what it opened.
    l.gen = ++nextGen;
    l.signIn?.abort();
    return l.client?.close().catch(() => undefined);
  });
  live.clear();
  closeCallbackServer();
  await Promise.race([Promise.all(closing), new Promise((r) => setTimeout(r, 2000))]);
}

/* Import from Claude */

interface FoundServer {
  key: string;
  name: string;
  source: string;
  def: { type?: string; url?: string; headers?: Record<string, string>; command?: string; args?: string[]; env?: Record<string, string>; cwd?: string };
}

function claudeFiles(home: string): Array<{ source: string; file: string }> {
  const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
  const local = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  return [
    { source: 'Claude Code', file: path.join(home, '.claude.json') },
    {
      source: 'Claude Desktop',
      file: path.join(appData, 'Claude', 'claude_desktop_config.json'),
    },
    {
      source: 'Claude Desktop',
      file: path.join(local, 'Claude-3p', 'claude_desktop_config.json'),
    },
    {
      source: 'Claude Desktop',
      file: path.join(appData, 'Claude-3p', 'claude_desktop_config.json'),
    },
  ];
}

/** What the scan list shows: a redacted address, or the program name only (argument values can hold keys). */
const where = (d: FoundServer['def']) => {
  if (d.url) return redactUrl(d.url);
  const program = (d.command ?? '').split(/[\\/]/).pop() ?? '';
  const n = d.args?.length ?? 0;
  return `${program}${n ? ` (+${n} argument${n === 1 ? '' : 's'})` : ''}`.slice(0, 160);
};

async function readClaudeServers(home = os.homedir()): Promise<FoundServer[]> {
  const found: FoundServer[] = [];
  const seen = new Set<string>();
  for (const { source, file } of claudeFiles(home)) {
    let json: { mcpServers?: Record<string, FoundServer['def']>; projects?: Record<string, { mcpServers?: Record<string, FoundServer['def']> }> };
    try {
      json = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as typeof json;
    } catch {
      continue;
    }
    const groups = [json.mcpServers ?? {}, ...Object.values(json.projects ?? {}).map((p) => p?.mcpServers ?? {})];
    for (const group of groups) {
      for (const [name, def] of Object.entries(group)) {
        if (!def || (typeof def.url !== 'string' && typeof def.command !== 'string')) continue;
        const sig = await signText(def.url ?? `${def.command} ${(def.args ?? []).join(' ')}`, 12);
        // The same program set up in two places (a bare name in one file, its full path in another) is one server.
        const program = def.url ? def.url : `${name.toLowerCase()}|${(def.command ?? '').split(/[\\/]/).pop()?.toLowerCase()}|${(def.args ?? []).join(' ')}`;
        if (seen.has(sig) || seen.has(program)) continue;
        seen.add(sig);
        seen.add(program);
        found.push({ key: `${name}#${sig}`, name, source, def });
      }
    }
  }
  return found;
}

export async function scanClaudeServers(home?: string): Promise<ClaudeServer[]> {
  const configs = loadConfigs();
  const servers = await readClaudeServers(home);
  return Promise.all(
    servers.map(async (s): Promise<ClaudeServer> => {
      const sig = await signature(s.def.url ? 'http' : 'stdio', s.def.url, s.def.command, s.def.args);
      return {
        key: s.key,
        name: s.name,
        source: s.source,
        kind: s.def.url ? 'http' : 'stdio',
        where: where(s.def),
        secretNames: Object.keys(s.def.url ? (s.def.headers ?? {}) : (s.def.env ?? {})),
        added: configs.some((c) => c.sig === sig),
      };
    }),
  );
}

/** How servers people often have in Claude's settings are named here. */
const KNOWN_NAMES: Record<string, string> = {
  soundcraft: 'SoundCraft',
  filmcraft: 'FilmCraft',
  'fl-studio': 'FL Studio',
  flstudio: 'FL Studio',
  github: 'GitHub',
  playwright: 'Playwright',
  filesystem: 'Filesystem',
  memory: 'Memory',
  fetch: 'Fetch',
  duckduckgo: 'DuckDuckGo',
  composio: 'Composio',
  obscura: 'Obscura',
  antigravity: 'Antigravity',
  'ask-gpt': 'Ask GPT',
  graphify: 'Graphify',
  webclaw: 'Webclaw',
  context7: 'Context7',
};

export async function importClaudeServers(keys: string[], home?: string): Promise<ConnectorState[]> {
  const out: ConnectorState[] = [];
  for (const s of (await readClaudeServers(home)).filter((x) => keys.includes(x.key))) {
    const http = !!s.def.url;
    const values = (http ? s.def.headers : s.def.env) ?? {};
    // A remote server without a key in Claude's settings signs in in the browser here.
    out.push(
      await addConnector({
        name: KNOWN_NAMES[s.name.toLowerCase()] ?? s.name,
        ...(CATALOG.some((c) => c.url === s.def.url) ? { catalogId: CATALOG.find((c) => c.url === s.def.url)!.id } : {}),
        kind: http ? 'http' : 'stdio',
        ...(http
          ? { url: s.def.url! }
          : {
              command: s.def.command!,
              args: s.def.args ?? [],
              ...(s.def.cwd ? { cwd: s.def.cwd } : {}),
            }),
        auth: http ? (Object.keys(values).length ? 'token' : 'oauth') : 'none',
        secrets: values,
      }),
    );
  }
  return out;
}
