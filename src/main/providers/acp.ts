import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';

/*
 * A small client for the Agent Client Protocol (JSON-RPC 2.0, one message per line over stdio), the protocol agent
 * CLIs such as Antigravity (`agy acp`) speak. The CLI does its own sign-in and keeps its own credentials; this client
 * only sends prompts and reads back what the agent says and does.
 */

export interface AcpUpdate {
  sessionUpdate: string;
  content?: { type: string; text?: string };
  toolCallId?: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  [k: string]: unknown;
}

export interface PermissionOption {
  optionId: string;
  name: string;
  kind?: string;
}

export interface PermissionRequest {
  sessionId: string;
  toolCall?: { toolCallId?: string; title?: string; kind?: string };
  options: PermissionOption[];
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

export class AcpClient {
  private proc: ChildProcessWithoutNullStreams;
  private buf = '';
  private nextId = 0;
  private pending = new Map<number, Pending>();
  private listeners = new Map<string, (u: AcpUpdate) => void>();
  private stderr = '';
  /** Answers the agent's permission requests; a client without one rejects them. */
  onPermission: (req: PermissionRequest) => Promise<string | null> = async () => null;
  closed = false;

  constructor(command: string, args: string[], cwd?: string) {
    this.proc = spawn(command, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (d: string) => this.read(d));
    this.proc.stderr.on('data', (d: Buffer) => {
      this.stderr = (this.stderr + d.toString('utf8')).slice(-2000);
    });
    const gone = (why: string) => {
      if (this.closed) return;
      this.closed = true;
      const err = new Error(`${why}${this.stderr.trim() ? ` (${this.stderr.trim().split('\n').slice(-2).join(' ')})` : ''}`);
      for (const p of this.pending.values()) p.reject(err);
      this.pending.clear();
    };
    this.proc.on('error', (e) => gone(`The agent did not start: ${e.message}`));
    this.proc.on('exit', (code) => gone(`The agent stopped (exit code ${code ?? 'unknown'})`));
  }

  private write(msg: object): void {
    if (!this.closed) this.proc.stdin.write(`${JSON.stringify(msg)}\n`);
  }

  private read(chunk: string): void {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let m: { id?: number; method?: string; params?: Record<string, unknown>; result?: unknown; error?: { message?: string } };
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.method) void this.handle(m.method, m.params ?? {}, m.id);
      else if (typeof m.id === 'number' && this.pending.has(m.id)) {
        const p = this.pending.get(m.id)!;
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message ?? 'The agent refused the request.'));
        else p.resolve(m.result);
      }
    }
  }

  private async handle(method: string, params: Record<string, unknown>, id?: number): Promise<void> {
    if (method === 'session/update') {
      const sid = String(params.sessionId ?? '');
      const u = params.update as AcpUpdate | undefined;
      if (u) this.listeners.get(sid)?.(u);
      return;
    }
    if (id === undefined) return;
    if (method === 'session/request_permission') {
      const req = params as unknown as PermissionRequest;
      let optionId: string | null;
      try {
        optionId = await this.onPermission(req);
      } catch {
        optionId = null;
      }
      this.write({ jsonrpc: '2.0', id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } });
      return;
    }
    // File and terminal requests are not offered (the agent uses its own tools).
    this.write({ jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not supported by this client` } });
  }

  request<T = unknown>(method: string, params: object, timeoutMs = 0): Promise<T> {
    if (this.closed) return Promise.reject(new Error('The agent is not running.'));
    const id = ++this.nextId;
    return new Promise<T>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      this.pending.set(id, {
        resolve: (v) => {
          if (timer) clearTimeout(timer);
          resolve(v as T);
        },
        reject: (e) => {
          if (timer) clearTimeout(timer);
          reject(e);
        },
      });
      if (timeoutMs) {
        timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`The agent did not answer ${method} in time.`));
        }, timeoutMs);
      }
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  notify(method: string, params: object): void {
    this.write({ jsonrpc: '2.0', method, params });
  }

  /** Receives the updates of one session while a prompt runs. */
  listen(sessionId: string, fn: ((u: AcpUpdate) => void) | null): void {
    if (fn) this.listeners.set(sessionId, fn);
    else this.listeners.delete(sessionId);
  }

  close(): void {
    this.closed = true;
    try {
      this.proc.kill();
    } catch {
      // Already gone.
    }
  }
}
