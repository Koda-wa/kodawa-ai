import { useEffect, useMemo, useState } from 'react';
import type { AppSettings, ClaudeServer, ConnectorState } from '@shared/ipc-types';
import { CATALOG, CATEGORY_LABEL, type CatalogCategory, type CatalogEntry } from '@shared/connectors';
import { IconChevron, IconExternal } from '../icons';
import { Dot, Group, Row, Segmented, Switch, useSettings } from './ui';

const LOGOS: Record<string, string> = Object.fromEntries(
  Object.entries(import.meta.glob('../assets/connectors/*.svg', { eager: true, query: '?url', import: 'default' }) as Record<string, string>).map(([p, url]) => [
    p.replace(/^.*\/(.+)\.svg$/, '$1'),
    url,
  ]),
);

function Logo({ id, name }: { id?: string; name: string }) {
  const url = id ? LOGOS[id] : undefined;
  return (
    <span className="conn-logo" aria-hidden="true">
      {url ? <img src={url} alt="" /> : <span>{name.replace(/[^A-Za-z0-9]/g, '').slice(0, 2) || '?'}</span>}
    </span>
  );
}

function statusText(c: ConnectorState): string {
  switch (c.status) {
    case 'connected':
      return `Connected · ${c.tools.length} tool${c.tools.length === 1 ? '' : 's'}`;
    case 'connecting':
      return 'Connecting…';
    case 'waiting':
      return 'Finish signing in in your browser…';
    case 'signin':
      return 'Sign in to use it';
    case 'error':
      return c.error ?? 'Could not connect';
    default:
      return c.config.enabled ? 'Not connected yet' : 'Off';
  }
}

/** Splits a command line into the program and its arguments, keeping quoted parts together. */
export function splitCommand(line: string): { command: string; args: string[] } {
  const parts = [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3] ?? '');
  return { command: parts[0] ?? '', args: parts.slice(1) };
}

/**
 * Connects without holding Settings' shared busy flag: a browser sign-in can wait for minutes. The row shows the waiting state from
 * connectors:event, and the result is reported here when it settles.
 */
function connectInBackground(id: string, name: string, notify: (message: string) => void, failure = 'could not connect'): void {
  void window.kodawa
    .invoke('connectors:connect', id)
    .then((r) => {
      if (r.status === 'connected') notify(`${name} is connected with ${r.tools.length} tools.`);
      else if (r.status === 'error') notify(`${name}: ${r.error ?? failure}`);
    })
    .catch((e: unknown) => notify(e instanceof Error ? e.message : String(e)));
}

function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf('=');
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

function ConnectorRow({ c }: { c: ConnectorState }) {
  const { busy, run, notify } = useSettings();
  const [confirm, setConfirm] = useState(false);
  const cfg = c.config;
  const oauth = cfg.auth === 'oauth';
  const action = () => connectInBackground(cfg.id, cfg.name, notify);
  return (
    <li className={`conn is-${c.status}`}>
      <div className="conn-main">
        <Logo id={cfg.catalogId} name={cfg.name} />
        <div className="conn-text">
          <span className="set-label">{cfg.name}</span>
          <span className={`set-desc${c.status === 'error' ? ' error' : ''}`}>
            {statusText(c)}
            {cfg.kind === 'stdio' ? ' · runs on this PC' : ''}
          </span>
        </div>
        <div className="conn-actions">
          {c.status === 'waiting' ? (
            <button type="button" className="ghost small" onClick={() => void window.kodawa.invoke('connectors:cancel', cfg.id)}>
              Cancel
            </button>
          ) : (
            <button
              type="button"
              className={c.status === 'connected' ? 'ghost small' : 'small'}
              disabled={c.status === 'connecting'}
              onClick={action}
            >
              {c.status === 'connected' ? 'Reconnect' : oauth && !c.signedIn ? 'Sign in' : 'Connect'}
            </button>
          )}
          <Switch
            label={`Use ${cfg.name} in chats`}
            checked={cfg.enabled}
            onChange={(enabled) => void run(async () => void (await window.kodawa.invoke('connectors:setEnabled', { id: cfg.id, enabled })))}
          />
        </div>
      </div>
      <div className="conn-more">
        {c.tools.length > 0 && (
          <details className="conn-tools">
            <summary>
              <IconChevron size={12} /> {c.tools.length} tools
            </summary>
            <ul>
              {c.tools.map((t) => (
                <li key={t.name} title={t.description}>
                  <code>{t.name}</code>
                  {t.readOnly && <span className="conn-tag">reads only</span>}
                  <span className="set-desc">{t.description}</span>
                </li>
              ))}
            </ul>
          </details>
        )}
        <span className="conn-links">
          {oauth && c.signedIn && (
            <button type="button" className="ghost small" disabled={busy} onClick={() => void run(async () => void (await window.kodawa.invoke('connectors:signOut', cfg.id)))}>
              Sign out
            </button>
          )}
          {confirm ? (
            <>
              <button
                type="button"
                className="small danger"
                onClick={() =>
                  void run(async () => {
                    await window.kodawa.invoke('connectors:remove', cfg.id);
                    return { ok: true, message: `Removed ${cfg.name}.` };
                  })
                }
              >
                Remove {cfg.name}
              </button>
              <button type="button" className="ghost small" onClick={() => setConfirm(false)}>
                Keep
              </button>
            </>
          ) : (
            <button type="button" className="ghost small danger-text" onClick={() => setConfirm(true)}>
              Remove
            </button>
          )}
        </span>
      </div>
    </li>
  );
}

function CatalogCard({ e, added, onAdded }: { e: CatalogEntry; added: boolean; onAdded: (id: string) => void }) {
  const { busy, run, notify } = useSettings();
  const [token, setToken] = useState<string | null>(null);
  const add = (secret?: string) =>
    void run(async () => {
      const s = await window.kodawa.invoke('connectors:add', {
        name: e.name,
        catalogId: e.id,
        kind: 'http',
        url: e.url,
        auth: e.auth,
        ...(e.token && secret ? { secrets: { [e.token.header]: `${e.token.prefix}${secret.trim()}` } } : {}),
      });
      onAdded(s.config.id);
      setToken(null);
      connectInBackground(s.config.id, e.name, notify, 'not connected yet. Use Sign in under Your connectors.');
      return { ok: true, message: `${e.name} was added. Its status shows under Your connectors.` };
    });
  return (
    <li className="cat-card">
      <div className="cat-head">
        <Logo id={e.id} name={e.name} />
        <span className="set-label">{e.name}</span>
        <span className="cat-auth">{e.auth === 'oauth' ? 'Sign in' : e.auth === 'token' ? 'Token' : 'No sign-in'}</span>
      </div>
      <p className="set-desc">{e.desc}</p>
      {token !== null && e.token ? (
        <form
          className="cat-token"
          onSubmit={(ev) => {
            ev.preventDefault();
            add(token);
          }}
        >
          <input type="password" value={token} onChange={(ev) => setToken(ev.target.value)} placeholder={e.token.label} aria-label={`${e.name} ${e.token.label}`} autoFocus />
          <button type="submit" className="small" disabled={busy || !token.trim()}>
            Connect
          </button>
          <a href={e.token.link} target="_blank" rel="noreferrer" className="cat-link">
            Get one <IconExternal size={12} />
          </a>
        </form>
      ) : (
        <button type="button" className={added ? 'ghost small' : 'small'} disabled={busy || added} onClick={() => (e.token ? setToken('') : add())}>
          {added ? 'Added' : 'Connect'}
        </button>
      )}
    </li>
  );
}

function CustomForm() {
  const { busy, run, notify } = useSettings();
  const [name, setName] = useState('');
  const [kind, setKind] = useState<'http' | 'stdio'>('http');
  const [url, setUrl] = useState('');
  const [auth, setAuth] = useState<'none' | 'oauth' | 'token'>('oauth');
  const [header, setHeader] = useState('Authorization');
  const [value, setValue] = useState('');
  const [line, setLine] = useState('');
  const [cwd, setCwd] = useState('');
  const [env, setEnv] = useState('');
  const ready = name.trim() && (kind === 'http' ? url.trim() && (auth !== 'token' || (header.trim() && value.trim())) : line.trim());
  return (
    <form
      className="custom-form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const { command, args } = splitCommand(line);
          const s = await window.kodawa.invoke('connectors:add', {
            name,
            kind,
            ...(kind === 'http' ? { url, auth, ...(auth === 'token' ? { secrets: { [header.trim()]: value } } : {}) } : { command, args, cwd, auth: 'none', secrets: parseEnv(env) }),
          });
          setName('');
          setUrl('');
          setValue('');
          setLine('');
          setEnv('');
          connectInBackground(s.config.id, s.config.name, notify);
          return { ok: true, message: `${s.config.name} was added. Its status shows under Your connectors.` };
        });
      }}
    >
      <div className="custom-grid">
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="My server" spellCheck={false} />
        </label>
        <div className="custom-kind">
          <span>Runs</span>
          <Segmented
            label="Where it runs"
            value={kind}
            options={[
              { value: 'http', label: 'Online (URL)' },
              { value: 'stdio', label: 'On this PC (command)' },
            ]}
            onChange={setKind}
          />
        </div>
      </div>
      {kind === 'http' ? (
        <>
          <label>
            Server URL
            <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/mcp" spellCheck={false} />
          </label>
          <div className="custom-kind">
            <span>Sign-in</span>
            <Segmented
              label="Sign-in"
              value={auth}
              options={[
                { value: 'oauth', label: 'Browser sign-in' },
                { value: 'token', label: 'Key in a header' },
                { value: 'none', label: 'None' },
              ]}
              onChange={setAuth}
            />
          </div>
          {auth === 'token' && (
            <div className="custom-grid">
              <label>
                Header
                <input value={header} onChange={(e) => setHeader(e.target.value)} spellCheck={false} />
              </label>
              <label>
                Value
                <input type="password" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Bearer …" autoComplete="off" />
              </label>
            </div>
          )}
        </>
      ) : (
        <>
          <label>
            Command
            <input value={line} onChange={(e) => setLine(e.target.value)} placeholder="npx -y @modelcontextprotocol/server-filesystem C:/Users/me/Documents" spellCheck={false} />
          </label>
          <div className="custom-grid">
            <label>
              Folder (optional)
              <input value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="C:/Users/me/tools" spellCheck={false} />
            </label>
            <label>
              Environment (KEY=value per line, kept encrypted)
              <textarea value={env} onChange={(e) => setEnv(e.target.value)} rows={2} spellCheck={false} placeholder="API_KEY=…" />
            </label>
          </div>
        </>
      )}
      <div className="set-actions">
        <button type="submit" className="small" disabled={busy || !ready}>
          Add connector
        </button>
      </div>
    </form>
  );
}

function ClaudeImport({ onDone }: { onDone: () => void }) {
  const { busy, run } = useSettings();
  const [found, setFound] = useState<ClaudeServer[] | null>(null);
  const [pick, setPick] = useState<Set<string>>(new Set());
  return (
    <Group
      title="From Claude"
      desc="MCP servers set up in Claude Code and Claude Desktop on this PC. Their keys come over encrypted and are never shown."
      actions={
        <button
          type="button"
          className="ghost small"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const list = await window.kodawa.invoke('connectors:claudeScan', undefined);
              setFound(list);
              setPick(new Set(list.filter((s) => !s.added).map((s) => s.key)));
              if (!list.length) return { ok: true, message: 'No MCP servers found in Claude.' };
            })
          }
        >
          {found ? 'Look again' : 'Find servers'}
        </button>
      }
    >
      {found && found.length > 0 && (
        <>
          <ul className="claude-list">
            {found.map((s) => (
              <li key={s.key}>
                <label>
                  <input
                    type="checkbox"
                    checked={pick.has(s.key)}
                    disabled={s.added}
                    onChange={(e) => {
                      const next = new Set(pick);
                      if (e.target.checked) next.add(s.key);
                      else next.delete(s.key);
                      setPick(next);
                    }}
                  />
                  <span className="set-label">{s.name}</span>
                  <span className="cat-auth">{s.added ? 'Added' : s.kind === 'http' ? 'Online' : 'On this PC'}</span>
                </label>
                <span className="set-desc">
                  {s.source} · <code>{s.where}</code>
                  {s.secretNames.length ? ` · keys: ${s.secretNames.join(', ')}` : ''}
                </span>
              </li>
            ))}
          </ul>
          <div className="set-actions">
            <button
              type="button"
              className="small"
              disabled={busy || !pick.size}
              onClick={() =>
                void run(async () => {
                  const added = await window.kodawa.invoke('connectors:claudeImport', [...pick]);
                  onDone();
                  setFound(await window.kodawa.invoke('connectors:claudeScan', undefined));
                  setPick(new Set());
                  for (const a of added) void window.kodawa.invoke('connectors:connect', a.config.id);
                  return { ok: true, message: `Added ${added.length} connector${added.length === 1 ? '' : 's'} from Claude. They connect in the background.` };
                })
              }
            >
              Add {pick.size || ''} selected
            </button>
          </div>
        </>
      )}
    </Group>
  );
}

const FILTERS: Array<CatalogCategory | 'all'> = ['all', 'hub', 'work', 'code', 'design', 'money', 'files', 'automation', 'research'];

export function ConnectorsSection() {
  const { busy, run } = useSettings();
  const [list, setList] = useState<ConnectorState[]>([]);
  const [local, setLocal] = useState<AppSettings | null>(null);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<CatalogCategory | 'all'>('all');

  useEffect(() => {
    let alive = true;
    void Promise.all([window.kodawa.invoke('connectors:list', undefined), window.kodawa.invoke('settings:get', undefined)]).then(([c, a]) => {
      if (!alive) return;
      setList(c);
      setLocal(a);
    });
    const off = window.kodawa.onConnectorsEvent((c) => setList(c));
    return () => {
      alive = false;
      off();
    };
  }, []);

  const reload = () => void window.kodawa.invoke('connectors:list', undefined).then(setList);
  const added = new Set(list.map((c) => c.config.catalogId).filter(Boolean));
  const shown = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return CATALOG.filter((e) => (cat === 'all' || e.category === cat) && words.every((w) => `${e.name} ${e.desc}`.toLowerCase().includes(w)));
  }, [q, cat]);

  return (
    <>
      <Group
        title="Your connectors"
        desc="A switched-on connector gives the AI its tools in every chat. Sign-ins and keys are kept encrypted on this PC; reading never asks, and the AI checks with you before it sends, posts, pays or deletes."
      >
        {list.length === 0 && <p className="set-empty">None yet. Start with Composio below: one sign-in brings every account you link there.</p>}
        <ul className="conn-list">
          {list.map((c) => (
            <ConnectorRow key={c.config.id} c={c} />
          ))}
        </ul>
        {local?.mcp.map((s) => (
          <Row key={s.id} label={s.label} desc={s.status === 'connected' ? `On this PC · ${s.tools} tools` : (s.error ?? 'On this PC · starts when a chat needs it')}>
            <span className="row-inline">
              <Dot state={s.status === 'connected' ? 'on' : s.status === 'error' ? 'error' : 'off'} />
              <button type="button" className="ghost small" disabled={busy} onClick={() => void run(async () => setLocal(await window.kodawa.invoke('mcp:connect', undefined)))}>
                Connect now
              </button>
            </span>
          </Row>
        ))}
      </Group>

      <Group title="Add connectors" desc={`${CATALOG.length} apps. Sign in ones open your browser; nothing is shared until you approve it there.`}>
        <div className="cat-filters">
          <input className="set-search" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search apps" aria-label="Search apps" />
          <div className="chips" role="group" aria-label="Kind of app">
            {FILTERS.map((f) => (
              <button key={f} type="button" className={`chip${cat === f ? ' on' : ''}`} aria-pressed={cat === f} onClick={() => setCat(f)}>
                {f === 'all' ? 'All' : CATEGORY_LABEL[f]}
              </button>
            ))}
          </div>
        </div>
        <ul className="cat-grid">
          {shown.map((e) => (
            <CatalogCard key={e.id} e={e} added={added.has(e.id)} onAdded={reload} />
          ))}
          {!shown.length && <li className="set-empty">No app matches. Add it as a custom connector below if it has an MCP server.</li>}
        </ul>
      </Group>

      <Group title="Custom connector" desc="Any MCP server: an online address, or a command that runs it on this PC.">
        <CustomForm />
      </Group>

      <ClaudeImport onDone={reload} />
    </>
  );
}
