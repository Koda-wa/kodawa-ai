import http from 'node:http';

/**
 * The local page a browser sign-in returns to (http://localhost:PORT/callback). A fixed port keeps the address a
 * service registered for this app stable; the next ones are used only when it is taken.
 */
const PORTS = [33418, 33419, 33420, 33421];
const PATH = '/callback';

interface Waiting {
  name: string;
  resolve: (code: string) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

const waiting = new Map<string, Waiting>();
let servers: http.Server[] = [];
let port: number | null = null;
let idle: NodeJS.Timeout | null = null;
let starting: Promise<number> | null = null;
/** Connects in progress that may need the page. */
let pins = 0;

const escape = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(title: string, body: string): string {
  return `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#121211;color:#ecebe6;font:16px/1.6 'Segoe UI',system-ui,sans-serif}main{max-width:460px;padding:32px}h1{font-size:22px;margin:0 0 8px}p{color:#9a998f;margin:0}</style><main><h1>${escape(title)}</h1><p>${escape(body)}</p></main>`;
}

function onRequest(req: http.IncomingMessage, res: http.ServerResponse): void {
  const url = new URL(req.url ?? '/', 'http://localhost');
  if (url.pathname !== PATH) {
    res.writeHead(404).end();
    return;
  }
  const state = url.searchParams.get('state') ?? '';
  const w = waiting.get(state);
  // Only a sign-in this app started is answered; anything else is ignored.
  if (!w) {
    res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(page('Nothing to finish', 'This sign-in was not started by Kodawa AI, or it already finished.'));
    return;
  }
  waiting.delete(state);
  clearTimeout(w.timer);
  const error = url.searchParams.get('error');
  const code = url.searchParams.get('code');
  if (error || !code) {
    const why = url.searchParams.get('error_description') ?? error ?? 'No sign-in code came back.';
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(`${w.name} was not connected`, why));
    w.reject(new Error(why));
  } else {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(page(`${w.name} is connected`, 'You can close this tab and go back to Kodawa AI.'));
    w.resolve(code);
  }
  closeWhenIdle();
}

function listen(p: number, host: string): Promise<http.Server> {
  return new Promise((resolve, reject) => {
    const s = http.createServer(onRequest);
    s.once('error', reject);
    s.listen(p, host, () => resolve(s));
  });
}

function closeServers(): void {
  for (const s of servers) s.close();
  servers = [];
  port = null;
}

/** Closes the page 30 s after the last use, unless a sign-in is waiting or a connect that may need it is still running. */
function closeWhenIdle(): void {
  if (idle) clearTimeout(idle);
  idle = setTimeout(() => {
    idle = null;
    if (waiting.size || pins) return;
    closeServers();
  }, 30_000);
}

async function startServers(): Promise<number> {
  for (const p of PORTS) {
    let v4: http.Server;
    try {
      v4 = await listen(p, '127.0.0.1');
    } catch {
      // Port taken; try the next one.
      continue;
    }
    // Browsers may try ::1 for "localhost" first; listen there too when this PC has IPv6.
    const v6 = await listen(p, '::1').catch(() => null);
    servers = v6 ? [v4, v6] : [v4];
    port = p;
    return p;
  }
  throw new Error(`Ports ${PORTS.join(', ')} are all in use, so the sign-in page cannot open.`);
}

/** Concurrent callers share one start, so only one pair of servers is ever opened. */
function ensureStarted(): Promise<number> {
  if (port !== null) return Promise.resolve(port);
  starting ??= startServers().finally(() => {
    starting = null;
  });
  return starting;
}

/**
 * Starts the callback page if needed and returns its address. The page stays open until `release` is called (and nothing is
 * waiting), so a connect that may need it cannot lose it to the idle timer.
 */
export async function acquireCallback(): Promise<{ url: string; release: () => void }> {
  pins++;
  if (idle) {
    clearTimeout(idle);
    idle = null;
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    pins--;
    closeWhenIdle();
  };
  try {
    const p = await ensureStarted();
    return { url: `http://localhost:${p}${PATH}`, release };
  } catch (e) {
    release();
    throw e;
  }
}

/** Closes the callback page now (app quit). */
export function closeCallbackServer(): void {
  if (idle) clearTimeout(idle);
  idle = null;
  for (const w of [...waiting.values()]) {
    clearTimeout(w.timer);
    w.reject(new Error('Sign-in cancelled.'));
  }
  waiting.clear();
  closeServers();
}

/** Resolves with the code the browser brings back for `state`. */
export function waitForCode(state: string, name: string, signal: AbortSignal, ms = 5 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(state);
      reject(new Error('The sign-in took too long. Try Connect again.'));
      closeWhenIdle();
    }, ms);
    waiting.set(state, { name, resolve, reject, timer });
    signal.addEventListener(
      'abort',
      () => {
        if (!waiting.delete(state)) return;
        clearTimeout(timer);
        reject(new Error('Sign-in cancelled.'));
        closeWhenIdle();
      },
      { once: true },
    );
  });
}
