import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolRequestSchema, isInitializeRequest, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(`enc:${s}`),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString().replace(/^enc:/, ''), shouldReEncrypt: false }),
  },
  shell: { openExternal: async () => undefined },
}));

import { openDb } from '../src/main/store/db';
import { addConnector, closeConnectors, connectConnector, connectorTools, listConnectors } from '../src/main/mcp/connectors';
import { closeAll, dropConnection, isConnected, loadServerTools } from '../src/main/mcp/manager';
import { sessionGone } from '../src/main/mcp/lost';
import { releaseAll } from '../src/main/mcp/lease';

/** What the routes below use of express's request and response. */
type Req = http.IncomingMessage & { body?: unknown };
type Res = http.ServerResponse & { status(code: number): Res; json(v: unknown): void };

/** Every tool call the server ran, so a repeated call would show up twice. */
const ran: string[] = [];
let sessionsStarted = 0;

/** A server that keeps sessions, like the desktop and Zen servers. */
function mcpServer(): Server {
  const s = new Server({ name: 'sessions', version: '1.0.0' }, { capabilities: { tools: {} } });
  s.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      { name: 'echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true } },
      { name: 'fail', description: 'Fails with a message about a session', inputSchema: { type: 'object', properties: {} } },
    ],
  }));
  s.setRequestHandler(CallToolRequestSchema, async (req) => {
    ran.push(`${req.params.name}:${String(req.params.arguments?.text ?? '')}`);
    if (req.params.name === 'fail') throw new Error('Session not found in the browser');
    return { content: [{ type: 'text', text: `echo: ${String(req.params.arguments?.text ?? '')}` }] };
  });
  return s;
}

const sessions = new Map<string, StreamableHTTPServerTransport>();
/** The server restarts: every session it knew is gone. */
const restart = () => sessions.clear();

let server: http.Server;
let base = '';
let port = 0;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.post('/mcp', async (req: Req, res: Res) => {
    const id = req.headers['mcp-session-id'];
    const known = typeof id === 'string' ? sessions.get(id) : undefined;
    if (known) return void (await known.handleRequest(req, res, req.body));
    if (id !== undefined || !isInitializeRequest(req.body)) {
      return void res.status(404).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Session not found' }, id: null });
    }
    sessionsStarted++;
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (sid) => void sessions.set(sid, transport),
    });
    await mcpServer().connect(transport);
    await transport.handleRequest(req, res, req.body);
  });
  app.get('/mcp', (_req: Req, res: Res) => void res.status(405).end());
  app.delete('/mcp', (_req: Req, res: Res) => void res.status(405).end());
  server = await new Promise<http.Server>((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  port = (server.address() as { port: number }).port;
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await closeConnectors();
  await closeAll();
  server.close();
});

beforeEach(() => {
  ran.length = 0;
  sessionsStarted = 0;
});

const ctx = () => ({ signal: new AbortController().signal });

describe('telling a lost session from a tool error', () => {
  it('counts only refusals at the HTTP level', () => {
    expect(sessionGone(new StreamableHTTPError(404, 'Error POSTing to endpoint: {"error":{"message":"Session not found"}}'))).toBe(true);
    expect(sessionGone(new StreamableHTTPError(400, 'Error POSTing to endpoint: Bad Request: No valid session ID provided'))).toBe(true);
    expect(sessionGone(new Error('Error POSTing to endpoint (HTTP 404): Session not found'))).toBe(true);
    // A tool's own error, a server error or anything else is never retried.
    expect(sessionGone(new Error('MCP error -32603: Session not found in the browser'))).toBe(false);
    expect(sessionGone(new StreamableHTTPError(500, 'Error POSTing to endpoint: internal error'))).toBe(false);
    expect(sessionGone(new Error('fetch failed'))).toBe(false);
    expect(sessionGone('Session not found')).toBe(false);
  });
});

describe('desktop and Zen servers after a restart', () => {
  const cfg = () => ({ id: 'sessions-test', prefix: 'test', label: 'Test server', group: 'desktop' as const, url: `${base}/mcp`, port });

  it('connects again and makes the call once when the server forgot the session', async () => {
    const tools = await loadServerTools(cfg(), () => false);
    const echo = tools.find((t) => t.name === 'test_echo')!;
    expect((await echo.run({ text: 'a' }, ctx())).text).toBe('echo: a');

    restart();
    const r = await echo.run({ text: 'b' }, ctx());
    expect(r.isError).toBe(false);
    expect(r.text).toBe('echo: b');
    expect(ran).toEqual(['echo:a', 'echo:b']);
    expect(sessionsStarted).toBe(2);
    expect(isConnected('sessions-test')).toBe(true);

    // Tools listed before the restart keep working on the new connection.
    expect((await echo.run({ text: 'c' }, ctx())).text).toBe('echo: c');
    expect(sessionsStarted).toBe(2);
  }, 30_000);

  it('lets one chat at a time use the server, and the next one once that answer is done', async () => {
    const tools = await loadServerTools(cfg(), () => false);
    const echo = tools.find((t) => t.name === 'test_echo')!;
    const signal = new AbortController().signal;
    expect((await echo.run({ text: 'mine' }, { signal, chatId: 'chat-a' })).text).toBe('echo: mine');
    const busy = await echo.run({ text: 'theirs' }, { signal, chatId: 'chat-b' });
    expect(busy.isError).toBe(true);
    expect(busy.text).toContain('in use by another chat');
    expect(ran).toEqual(['echo:mine']);
    releaseAll('chat-a');
    expect((await echo.run({ text: 'theirs' }, { signal, chatId: 'chat-b' })).text).toBe('echo: theirs');
    releaseAll('chat-b');
  }, 30_000);

  it('never repeats a call that failed inside the tool', async () => {
    const tools = await loadServerTools(cfg(), () => false);
    const fail = tools.find((t) => t.name === 'test_fail')!;
    const r = await fail.run({}, ctx());
    expect(r.isError).toBe(true);
    expect(ran).toEqual(['fail:']);
    expect(isConnected('sessions-test')).toBe(true);
    dropConnection('sessions-test');
  }, 30_000);
});

describe('connectors after a restart', () => {
  it('connects again quietly and makes the call once', async () => {
    openDb(':memory:');
    const added = await addConnector({ name: 'Sessions', kind: 'http', url: `${base}/mcp`, auth: 'none' });
    expect((await connectConnector(added.config.id)).status).toBe('connected');
    const echo = connectorTools(() => false).find((t) => t.name === 'sessions_echo')!;
    expect((await echo.run({ text: 'a' }, ctx())).text).toBe('echo: a');

    restart();
    const r = await echo.run({ text: 'b' }, ctx());
    expect(r.isError).toBe(false);
    expect(r.text).toBe('echo: b');
    expect(ran).toEqual(['echo:a', 'echo:b']);
    expect(listConnectors().find((c) => c.config.id === added.config.id)?.status).toBe('connected');

    // A tool's own error is reported once and keeps the connection.
    const fail = connectorTools(() => false).find((t) => t.name === 'sessions_fail')!;
    expect((await fail.run({}, ctx())).isError).toBe(true);
    expect(ran.filter((x) => x.startsWith('fail'))).toHaveLength(1);
    expect(listConnectors().find((c) => c.config.id === added.config.id)?.status).toBe('connected');
  }, 30_000);
});
