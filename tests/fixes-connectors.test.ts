import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({
  app: { getPath: () => '' },
  safeStorage: {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s: string) => Buffer.from(`enc:${s}`),
    decryptStringAsync: async (b: Buffer) => ({ result: b.toString().replace(/^enc:/, ''), shouldReEncrypt: false }),
  },
  shell: { openExternal: async () => undefined },
}));

import { safeStorage } from 'electron';
import { openDb, getSetting, setSetting } from '../src/main/store/db';
import { dropSecrets, loadSecrets, patchSecrets } from '../src/main/mcp/vault';
import { acquireCallback, closeCallbackServer } from '../src/main/mcp/oauth-callback';
import {
  addConnector, closeConnectors, connectConnector, connectorTools, importClaudeServers, listConnectors, removeConnector, scanClaudeServers, scrubError, setConnectorEnabled, signOut, uniqueToolName,
} from '../src/main/mcp/connectors';

const signal = new AbortController().signal;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kodawa-fixes-'));
const sdk = (p: string) => pathToFileURL(path.resolve('node_modules/@modelcontextprotocol/sdk/dist/esm', p)).href;
const script = path.join(dir, 'server.mjs');
// A stdio MCP server. PIDFILE: write its pid; DELAY: wait before starting; NO_TOOLS: answers initialize but not tools/list.
fs.writeFileSync(
  script,
  `import fs from 'node:fs';
import { Server } from '${sdk('server/index.js')}';
import { StdioServerTransport } from '${sdk('server/stdio.js')}';
import { CallToolRequestSchema, ListToolsRequestSchema } from '${sdk('types.js')}';
if (process.env.PIDFILE) fs.writeFileSync(process.env.PIDFILE, String(process.pid));
await new Promise((r) => setTimeout(r, Number(process.env.DELAY ?? 0)));
const s = new Server({ name: 'local', version: '1.0.0' }, { capabilities: process.env.NO_TOOLS ? {} : { tools: {} } });
if (!process.env.NO_TOOLS) {
  s.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [{ name: 'greet', inputSchema: { type: 'object', properties: {} } }] }));
  s.setRequestHandler(CallToolRequestSchema, async () => ({ content: [{ type: 'text', text: 'hello ' + (process.env.KEY ?? '') }] }));
}
await s.connect(new StdioServerTransport());
`,
);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function waitFor(check: () => boolean, ms = 8000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return check();
}

const readPid = async (file: string) => {
  await waitFor(() => fs.existsSync(file) && fs.readFileSync(file, 'utf8').length > 0);
  return Number(fs.readFileSync(file, 'utf8'));
};

beforeEach(() => {
  openDb(':memory:');
});

afterEach(async () => {
  vi.useRealTimers();
  await closeConnectors();
});

afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('tool names (M1)', () => {
  it('finds a free name even when the base already uses all 64 characters', () => {
    const long = 'confluence_get_page_ancestors_by_space_key_and_title';
    const seen = new Set<string>();
    const names: string[] = [];
    for (let i = 0; i < 12; i++) {
      const n = uniqueToolName('atlassian_confluence_clo', long, seen);
      seen.add(n);
      names.push(n);
    }
    expect(new Set(names).size).toBe(12);
    expect(names.every((n) => n.length <= 64)).toBe(true);
    expect(names[1]!.endsWith('_2')).toBe(true);
  });
});

describe('callback page (S5, M2, S6)', () => {
  it('opens one pair of servers for concurrent callers and keeps it while a connect holds it', async () => {
    const [a, b, c] = await Promise.all([acquireCallback(), acquireCallback(), acquireCallback()]);
    expect(b.url).toBe(a.url);
    expect(c.url).toBe(a.url);
    expect((await fetch(a.url)).status).toBe(400);

    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    a.release();
    b.release();
    // The idle timer is armed, then a new connect takes the page: it must not close under it.
    const d = await acquireCallback();
    vi.advanceTimersByTime(31_000);
    expect((await fetch(d.url)).status).toBe(400);
    c.release();
    d.release();
    vi.advanceTimersByTime(31_000);
    await expect(fetch(d.url)).rejects.toThrow();
    closeCallbackServer();
  });
});

describe('secrets in the address and arguments (S2)', () => {
  const key = 'fc-0123456789abcdef0123456789abcdef';

  it('keeps the real url and args in the vault and out of the config and the window', async () => {
    const h = await addConnector({ name: 'Keyed url', kind: 'http', url: `https://example.com/${key}/sse?apiKey=tvly-secret`, auth: 'none' });
    const s = await addConnector({ name: 'Keyed args', kind: 'stdio', command: 'node', args: ['srv.js', '--key', 'sk-secret-arg'], auth: 'none' });
    const dump = JSON.stringify(listConnectors()) + (getSetting('connectors') ?? '');
    expect(dump).not.toMatch(/tvly-secret|sk-secret-arg|fc-0123/);
    expect(h.config.url).toBe('https://example.com/…/sse');
    expect(s.config).toMatchObject({ command: 'node', argCount: 3 });
    expect(s.config).not.toHaveProperty('args');
    expect((await loadSecrets(h.config.id)).target?.url).toBe(`https://example.com/${key}/sse?apiKey=tvly-secret`);
    expect((await loadSecrets(s.config.id)).target?.args).toEqual(['srv.js', '--key', 'sk-secret-arg']);
    expect(getSetting(`connector.secret.${h.config.id}`)).not.toContain('tvly-secret');
  });

  it('shows only redacted text in the Claude scan and still marks imported servers as added', async () => {
    const home = fs.mkdtempSync(path.join(dir, 'home-'));
    const saved = { APPDATA: process.env.APPDATA, LOCALAPPDATA: process.env.LOCALAPPDATA };
    process.env.APPDATA = path.join(home, 'Roaming');
    process.env.LOCALAPPDATA = path.join(home, 'Local');
    fs.writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          web: { type: 'http', url: `https://mcp.example.com/${key}/v2/sse?token=zzz` },
          run: { command: 'C:\\tools\\npx.cmd', args: ['-y', 'x', '--key', 'sk-secret-arg'] },
        },
      }),
    );
    try {
      const found = await scanClaudeServers(home);
      expect(JSON.stringify(found)).not.toMatch(/zzz|sk-secret-arg|fc-0123/);
      expect(found.map((f) => f.where)).toEqual(['https://mcp.example.com/…/v2/sse', 'npx.cmd (+4 arguments)']);
      expect(found.every((f) => !f.added)).toBe(true);
      await importClaudeServers(found.map((f) => f.key), home);
      expect((await scanClaudeServers(home)).every((f) => f.added)).toBe(true);
      expect(getSetting('connectors')).not.toMatch(/zzz|sk-secret-arg|fc-0123/);
    } finally {
      process.env.APPDATA = saved.APPDATA;
      process.env.LOCALAPPDATA = saved.LOCALAPPDATA;
    }
  });

  it('moves a config saved in the old shape into the vault when it is loaded', async () => {
    const legacy = { id: 'old', name: 'Old', kind: 'stdio', command: process.execPath, args: [script, '--key', 'sk-old'], auth: 'none', secretNames: ['KEY'], enabled: true, addedAt: 1 };
    setSetting('connectors', JSON.stringify([legacy]));
    const [shown] = listConnectors();
    expect(JSON.stringify(shown)).not.toContain('sk-old');
    expect(shown?.config).toMatchObject({ id: 'old', argCount: 3 });
    expect((await loadSecrets('old')).target?.args).toEqual([script, '--key', 'sk-old']);
    await new Promise((r) => setTimeout(r, 20));
    expect(getSetting('connectors')).not.toContain('sk-old');
    expect(JSON.parse(getSetting('connectors')!)[0].sig).toBeTruthy();
    // It still runs from the vault.
    expect((await connectConnector('old')).status).toBe('connected');
  }, 30_000);
});

describe('closing clients and stale connects (S7, M3, M4)', () => {
  const stdio = async (name: string, env: Record<string, string>) => {
    const pidFile = path.join(dir, `${name.replace(/\W/g, '')}-${Date.now()}.pid`);
    const c = await addConnector({ name, kind: 'stdio', command: process.execPath, args: [script], auth: 'none', secrets: { ...env, PIDFILE: pidFile } });
    return { id: c.config.id, pidFile };
  };

  it('stops the child process when listing tools fails', async () => {
    const { id, pidFile } = await stdio('No tools', { NO_TOOLS: '1' });
    expect((await connectConnector(id)).status).toBe('error');
    const pid = await readPid(pidFile);
    expect(await waitFor(() => !alive(pid))).toBe(true);
  }, 30_000);

  it('does not bring back a connector that was removed while connecting', async () => {
    const { id, pidFile } = await stdio('Removed', { DELAY: '1200' });
    const pending = connectConnector(id);
    const pid = await readPid(pidFile);
    removeConnector(id);
    await pending;
    expect(listConnectors()).toEqual([]);
    expect(connectorTools(() => true)).toEqual([]);
    expect(await waitFor(() => !alive(pid))).toBe(true);
    expect(getSetting(`connector.secret.${id}`)).toBeFalsy();
  }, 30_000);

  it('does not connect a connector that was switched off while connecting', async () => {
    const { id, pidFile } = await stdio('Switched off', { DELAY: '1200' });
    const pending = connectConnector(id);
    const pid = await readPid(pidFile);
    await setConnectorEnabled(id, false);
    await pending;
    expect(listConnectors()[0]?.status).toBe('off');
    expect(connectorTools(() => true)).toEqual([]);
    expect(await waitFor(() => !alive(pid))).toBe(true);
  }, 30_000);

  it('keeps a newer connection when a tool of the replaced client fails', async () => {
    const { id } = await stdio('Reconnect', { KEY: 'one' });
    expect((await connectConnector(id)).status).toBe('connected');
    const old = connectorTools(() => false).find((t) => t.name.endsWith('_greet'))!;
    expect((await connectConnector(id)).status).toBe('connected');
    const result = await old.run({}, { signal });
    expect(result.isError).toBe(true);
    expect(listConnectors()[0]?.status).toBe('connected');
    const fresh = connectorTools(() => false).find((t) => t.name.endsWith('_greet'))!;
    expect((await fresh.run({}, { signal })).text).toBe('hello one');
  }, 30_000);
});

describe('stale work after switch-off, sign-out and removal (A1, A2, A3)', () => {
  it('does not start a queued interactive connect after the connector is switched off', async () => {
    const pidFile = path.join(dir, `queued-${Date.now()}.pid`);
    const c = await addConnector({ name: 'Queued', kind: 'stdio', command: process.execPath, args: [script], auth: 'none', secrets: { DELAY: '800', PIDFILE: pidFile } });
    const id = c.config.id;
    void setConnectorEnabled(id, true);
    const firstPid = await readPid(pidFile);
    const queued = connectConnector(id);
    await setConnectorEnabled(id, false);
    await queued;
    await new Promise((r) => setTimeout(r, 1500));
    expect(Number(fs.readFileSync(pidFile, 'utf8'))).toBe(firstPid);
    expect(listConnectors()[0]?.status).toBe('off');
    expect(await waitFor(() => !alive(firstPid))).toBe(true);
  }, 30_000);

  it('does not save secrets that were being encrypted when the connector was dropped', async () => {
    const real = safeStorage.encryptStringAsync;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const spy = vi.spyOn(safeStorage, 'encryptStringAsync').mockImplementation(async (s: string) => {
      await gate;
      return real(s);
    });
    try {
      const pending = patchSecrets('gone', (x) => {
        x.values.K = 'secret-value';
      });
      await new Promise((r) => setTimeout(r, 20));
      dropSecrets('gone');
      release();
      await pending;
      expect(getSetting('connector.secret.gone')).toBeFalsy();
      expect((await loadSecrets('gone')).values).toEqual({});
    } finally {
      spy.mockRestore();
    }
  });

  it('does not cache secrets that were being decrypted when the connector was dropped', async () => {
    setSetting('connector.secret.late', Buffer.from('enc:{"values":{"K":"old"}}').toString('base64'));
    const real = safeStorage.decryptStringAsync;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const spy = vi.spyOn(safeStorage, 'decryptStringAsync').mockImplementation(async (b: Buffer) => {
      await gate;
      return real(b);
    });
    try {
      const reading = loadSecrets('late');
      await new Promise((r) => setTimeout(r, 20));
      dropSecrets('late');
      release();
      await reading;
    } finally {
      spy.mockRestore();
    }
    expect((await loadSecrets('late')).values).toEqual({});
  });

  it('skips a save whose guard turned false and keeps saving when it stays true', async () => {
    await patchSecrets('guarded', (x) => (x.values.A = '1'), () => false);
    expect((await loadSecrets('guarded')).values).toEqual({});
    await patchSecrets('guarded', (x) => (x.values.A = '1'), () => true);
    expect((await loadSecrets('guarded')).values).toEqual({ A: '1' });
  });

  it('signs out an idle connector', async () => {
    const c = await addConnector({ name: 'Signout', kind: 'http', url: 'https://example.com/mcp', auth: 'oauth' });
    await patchSecrets(c.config.id, (x) => (x.oauth = { tokens: { access_token: 't' } }));
    await signOut(c.config.id);
    expect((await loadSecrets(c.config.id)).oauth).toBeUndefined();
  });
});

describe('signature and error text (A4, A5, A6)', () => {
  it('keeps a keyed signature in storage and never sends it to the window', async () => {
    const c = await addConnector({ name: 'Sig', kind: 'http', url: 'https://example.com/mcp?k=abc', auth: 'none' });
    expect(c.config).not.toHaveProperty('sig');
    expect(listConnectors().every((s) => !('sig' in s.config))).toBe(true);
    const stored = JSON.parse(getSetting('connectors')!)[0] as { sig: string };
    expect(stored.sig).toMatch(/^[0-9a-f]{16}$/);
    const { createHash } = await import('node:crypto');
    expect(stored.sig).not.toBe(createHash('sha256').update('http\0https://example.com/mcp?k=abc').digest('hex').slice(0, 16));
  });

  it('hides the connector secrets and address queries in error text', () => {
    const secrets = { values: { Authorization: 'Bearer hdr-token-1234' }, target: { url: 'https://user:pw-9876@mcp.example.com/api?key=q-secret-77', args: ['srv.js', '--token=arg-secret-55'] } };
    const text = scrubError(secrets, 'fetch failed https://user:pw-9876@mcp.example.com/api?key=q-secret-77#frag (Bearer hdr-token-1234) stderr: srv.js --token=arg-secret-55');
    expect(text).not.toMatch(/q-secret-77|pw-9876|hdr-token|arg-secret-55|frag|\?key/);
    expect(text).toContain('https://mcp.example.com/api');
    expect(text).toContain('[hidden]');
  });

  it('strips queries even when a configured value is the start of the address', () => {
    const secrets = { values: { JIRA_URL: 'https://company.atlassian.net', JIRA_TOKEN: 'tok-77777' }, target: { args: [] } };
    const text = scrubError(secrets, 'GET https://company.atlassian.net/rest/api/2/search?jql=x&access_token=ya29.a0AfH6SMBx failed (tok-77777)');
    expect(text).toBe('GET https://company.atlassian.net/rest/api/2/search failed ([hidden])');
  });

  it('keeps ordinary words that happen to be arguments or settings', () => {
    const secrets = { values: { MODE: 'true' }, target: { args: ['-y', 'some-mcp', 'serve'] } };
    const message = 'The command did not start an MCP server in time. (ready: true)';
    expect(scrubError(secrets, message)).toBe(message);
  });

  it('hides token-like parts of its own address even without the scheme', () => {
    const secrets = { values: {}, target: { url: 'https://mcp.example.com/s/AbCdEf123456XyZ/mcp' } };
    expect(scrubError(secrets, 'Error POSTing to endpoint: not found /s/AbCdEf123456XyZ/mcp')).toBe('Error POSTing to endpoint: not found /s/[hidden]/mcp');
  });

  it('stays fast and short on huge server-made error text', () => {
    const t0 = performance.now();
    const text = scrubError({ values: {} }, `https://x.example/${'a-'.repeat(100_000)}`);
    expect(performance.now() - t0).toBeLessThan(250);
    expect(text.length).toBeLessThanOrEqual(2100);
  });

  it('masks token-like path segments and keeps hosts and plain words', async () => {
    const show = async (u: string) => (await addConnector({ name: `U${Math.random()}`, kind: 'http', url: u, auth: 'none' })).config.url;
    expect(await show('https://example.com/mcp/streamable-http/v1')).toBe('https://example.com/mcp/streamable-http/v1');
    expect(await show('https://example.com/authorization/MixedCaseTokenAbc/x')).toBe('https://example.com/authorization/…/x');
    expect(await show('https://example.com/abcdefghijkl1/deadbeefcafebabe')).toBe('https://example.com/…/…');
    expect(await show('https://example.com/short1/organizations')).toBe('https://example.com/short1/organizations');
  });
});
