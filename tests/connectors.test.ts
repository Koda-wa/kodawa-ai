import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { mcpAuthRouter } from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import { DemoInMemoryAuthProvider } from '@modelcontextprotocol/sdk/examples/server/demoInMemoryOAuthProvider.js';

// The "browser": follows the sign-in page's redirect back to the app, like a user clicking Allow.
const opened: string[] = [];
vi.mock('electron', () => ({
  app: { getPath: () => '' },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(`enc:${s}`),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString().replace(/^enc:/, ''), shouldReEncrypt: false }),
  },
  shell: {
    openExternal: async (url: string) => {
      opened.push(url);
      const r = await fetch(url, { redirect: 'manual' });
      const back = r.headers.get('location');
      if (back) await fetch(back);
    },
  },
}));

import { openDb, getSetting } from '../src/main/store/db';
import {
  addConnector, closeConnectors, connectConnector, connectorTools, ensureConnectors, importClaudeServers, listConnectors, removeConnector, scanClaudeServers, setConnectorEnabled, signOut,
} from '../src/main/mcp/connectors';
import { splitCommand } from '../src/renderer/src/settings/ConnectorsSection';

const signal = new AbortController().signal;

/** A tiny MCP server with one tool, answering one request per HTTP call. */
function mcpServer(extra = ''): Server {
  const s = new Server({ name: 'test', version: '1.0.0' }, { capabilities: { tools: {} } });
  s.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, annotations: { readOnlyHint: true } },
      { name: 'send_mail', description: 'Send an email', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
    ],
  }));
  s.setRequestHandler(CallToolRequestSchema, async (req) => ({ content: [{ type: 'text', text: `${extra}echo: ${String(req.params.arguments?.text ?? '')}` }] }));
  return s;
}

/** What the routes below use of express's request and response. */
type Req = http.IncomingMessage & { body?: unknown };
type Res = http.ServerResponse & { status(code: number): Res; json(v: unknown): void };

async function handle(req: Req, res: Res, extra = '') {
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => void transport.close());
  await mcpServer(extra).connect(transport);
  await transport.handleRequest(req, res, req.body);
}

let server: http.Server;
let base = '';

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://localhost:${(server.address() as { port: number }).port}`;
  // Browser sign-in: an OAuth server with dynamic client registration, and an MCP endpoint that needs its token.
  const provider = new DemoInMemoryAuthProvider();
  app.use(mcpAuthRouter({ provider, issuerUrl: new URL(base), scopesSupported: ['mcp:tools'] }));
  app.get('/.well-known/oauth-protected-resource/mcp', (_req: Req, res: Res) => res.json({ resource: `${base}/mcp`, authorization_servers: [`${base}/`] }));
  app.post('/mcp', requireBearerAuth({ verifier: provider, resourceMetadataUrl: `${base}/.well-known/oauth-protected-resource/mcp` }), (req: Req, res: Res) => void handle(req, res, 'oauth '));
  // A key in a header.
  app.post('/keyed', (req: Req, res: Res) => {
    if (req.headers['x-api-key'] !== 'k-123') return void res.status(401).json({ error: 'bad key' });
    void handle(req, res, 'keyed ');
  });
  app.get(['/mcp', '/keyed'], (_req: Req, res: Res) => void res.status(405).end());
});

afterAll(async () => {
  await closeConnectors();
  server.close();
});

beforeEach(() => {
  openDb(':memory:');
  opened.length = 0;
});

describe('connectors', () => {
  it('signs in in the browser (OAuth with dynamic registration), connects and runs tools', async () => {
    const added = await addConnector({ name: 'Test OAuth', kind: 'http', url: `${base}/mcp`, auth: 'oauth' });
    // A quiet connect never opens the browser.
    await ensureConnectors();
    expect(opened).toHaveLength(0);
    expect(listConnectors()[0]?.status).toBe('signin');

    const s = await connectConnector(added.config.id);
    expect(opened).toHaveLength(1);
    expect(s.status).toBe('connected');
    expect(s.signedIn).toBe(true);
    expect(s.tools.map((t) => t.name)).toEqual(['echo', 'send_mail']);

    const tools = connectorTools(() => true);
    const echo = tools.find((t) => t.name === 'test_oauth_echo')!;
    const mail = tools.find((t) => t.name === 'test_oauth_send_mail')!;
    expect((await echo.run({ text: 'hi' }, { signal })).text).toBe('oauth echo: hi');
    // Reading never asks; sending asks while Connectors asks in Ask first.
    expect(echo.needsApproval?.({})).toBe(false);
    expect(mail.needsApproval?.({})).toBe(true);
    expect(mail.group).toBe('connectors');

    // The sign-in is stored encrypted, never in the plain config.
    expect(getSetting('connectors')).not.toMatch(/access_token/);
    expect(getSetting(`connector.secret.${added.config.id}`)).toBeTruthy();

    // Switched off: no tools in chats. Signed out: needs a new sign-in, without opening the browser by itself.
    await setConnectorEnabled(added.config.id, false);
    expect(connectorTools(() => true).some((t) => t.name.startsWith('test_oauth'))).toBe(false);
    await setConnectorEnabled(added.config.id, true);
    const out = await signOut(added.config.id);
    expect(out.status).toBe('signin');
    await ensureConnectors();
    expect(opened).toHaveLength(1);
  }, 30_000);

  it('connects with a key in a header and keeps the key out of the config', async () => {
    const a = await addConnector({ name: 'Keyed', kind: 'http', url: `${base}/keyed`, auth: 'token', secrets: { 'x-api-key': 'k-123' } });
    const s = await connectConnector(a.config.id);
    expect(s.status).toBe('connected');
    expect(JSON.stringify(listConnectors())).not.toContain('k-123');
    expect(getSetting('connectors')).not.toContain('k-123');
    const echo = connectorTools(() => false).find((t) => t.name === 'keyed_echo')!;
    expect((await echo.run({ text: 'x' }, { signal })).text).toBe('keyed echo: x');

    const wrong = await addConnector({ name: 'Wrong key', kind: 'http', url: `${base}/keyed`, auth: 'token', secrets: { 'x-api-key': 'nope' } });
    expect((await connectConnector(wrong.config.id)).status).toBe('error');
    removeConnector(wrong.config.id);
    expect(listConnectors().map((c) => c.config.name)).toEqual(['Keyed']);
  }, 30_000);

  it('runs a local command server with its environment', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-conn-'));
    const sdk = (p: string) => pathToFileURL(path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm', p)).href;
    const script = path.join(dir, 'server.mjs');
    fs.writeFileSync(
      script,
      `import { Server } from '${sdk('server/index.js')}';
import { StdioServerTransport } from '${sdk('server/stdio.js')}';
import { CallToolRequestSchema, ListToolsRequestSchema } from '${sdk('types.js')}';
const s = new Server({ name: 'local', version: '1.0.0' }, { capabilities: { tools: {} } });
s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'greet', inputSchema: { type: 'object', properties: {} } }] }));
s.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: process.env.GREETING ?? 'none' }] }));
await s.connect(new StdioServerTransport());
`,
    );
    const a = await addConnector({ name: 'Local', kind: 'stdio', command: process.execPath, args: [script], auth: 'none', secrets: { GREETING: 'namaste' } });
    const s = await connectConnector(a.config.id);
    expect(s.status).toBe('connected');
    const greet = connectorTools(() => false).find((t) => t.name === 'local_greet')!;
    expect((await greet.run({}, { signal })).text).toBe('namaste');
    removeConnector(a.config.id);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  it('finds MCP servers in Claude settings and imports them with their keys kept secret', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-claude-'));
    const env = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
    process.env.APPDATA = path.join(home, 'Roaming');
    process.env.LOCALAPPDATA = path.join(home, 'Local');
    fs.writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: { hub: { type: 'http', url: `${base}/keyed?team=1`, headers: { 'x-api-key': 'k-123' } } },
        projects: { 'C:/x': { mcpServers: { tool: { command: 'node', args: ['tool.js'], env: { TOKEN: 'zzz' } } } } },
      }),
    );
    try {
      const found = await scanClaudeServers(home);
      expect(found.map((f) => [f.name, f.kind, f.secretNames])).toEqual([
        ['hub', 'http', ['x-api-key']],
        ['tool', 'stdio', ['TOKEN']],
      ]);
      expect(found[0]?.where).toBe(`${base}/keyed`);
      expect(JSON.stringify(found)).not.toMatch(/k-123|zzz/);
      const imported = await importClaudeServers([found[0]!.key], home);
      expect(imported[0]?.config).toMatchObject({ name: 'hub', auth: 'token', secretNames: ['x-api-key'] });
      expect((await connectConnector(imported[0]!.config.id)).status).toBe('connected');
      expect((await scanClaudeServers(home))[0]?.added).toBe(true);
    } finally {
      process.env.APPDATA = env.APPDATA;
      process.env.LOCALAPPDATA = env.LOCALAPPDATA;
      fs.rmSync(home, { recursive: true, force: true });
    }
  }, 30_000);

  it('refuses unsafe addresses and splits command lines', async () => {
    await expect(addConnector({ name: 'x', kind: 'http', url: 'http://example.com/mcp', auth: 'none' })).rejects.toThrow(/https/);
    await expect(addConnector({ name: 'x', kind: 'http', url: 'file:///C:/x', auth: 'none' })).rejects.toThrow();
    // An id that would clash with the app's own tools gets a suffix.
    expect((await addConnector({ name: 'Files', kind: 'http', url: 'https://example.com/mcp', auth: 'none' })).config.id).toBe('files-mcp');
    expect(splitCommand('npx -y "@scope/pkg name" --root \'C:/My Docs\'')).toEqual({ command: 'npx', args: ['-y', '@scope/pkg name', '--root', 'C:/My Docs'] });
  });
});
