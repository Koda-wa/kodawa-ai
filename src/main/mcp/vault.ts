import { createHmac, randomBytes } from 'node:crypto';
import { safeStorage } from 'electron';
import { deleteSetting, getSetting, setSetting } from '../store/db';

/** A connector's secrets: header or environment values, and its browser sign-in. Encrypted with Windows (DPAPI). */
export interface ConnectorSecrets {
  values: Record<string, string>;
  /** The real address (http) or command arguments (stdio); the plain config keeps only a redacted form. */
  target?: { url?: string; args?: string[] };
  oauth?: { client?: unknown; tokens?: unknown; verifier?: string; discovery?: unknown };
}

const key = (id: string) => `connector.secret.${id}`;
const cache = new Map<string, ConnectorSecrets>();
/** Writes for one connector run one after another, so a token save cannot undo a verifier save. */
const queues = new Map<string, Promise<unknown>>();
/** Bumped when a connector's secrets are dropped, so a write queued before that is skipped. */
const epochs = new Map<string, number>();

export async function loadSecrets(id: string): Promise<ConnectorSecrets> {
  // A save in progress (for example a moved address) finishes first.
  await queues.get(id);
  return readSecrets(id);
}

async function readSecrets(id: string): Promise<ConnectorSecrets> {
  const hit = cache.get(id);
  if (hit) return hit;
  const epoch = epochs.get(id) ?? 0;
  let value: ConnectorSecrets = { values: {} };
  const raw = getSetting(key(id));
  if (raw) {
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(raw, 'base64'));
      const parsed = JSON.parse(result) as Partial<ConnectorSecrets>;
      value = { values: parsed.values ?? {}, ...(parsed.target ? { target: parsed.target } : {}), ...(parsed.oauth ? { oauth: parsed.oauth } : {}) };
    } catch {
      // Unreadable (another Windows user, a damaged value): start empty.
    }
  }
  // Dropped while decrypting: the old secrets must not come back through the cache.
  if ((epochs.get(id) ?? 0) !== epoch) return { values: {} };
  cache.set(id, value);
  return value;
}

/** `guard` is checked before the change and again right before it is saved; when it returns false nothing is saved. */
export function patchSecrets(id: string, change: (s: ConnectorSecrets) => void, guard?: () => boolean): Promise<void> {
  const epoch = epochs.get(id) ?? 0;
  const run = (queues.get(id) ?? Promise.resolve()).then(async () => {
    if ((epochs.get(id) ?? 0) !== epoch || guard?.() === false) return;
    const next = structuredClone(await readSecrets(id));
    change(next);
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Windows encryption (DPAPI) is not available.');
    const encrypted = (await safeStorage.encryptStringAsync(JSON.stringify(next))).toString('base64');
    // Dropped (or the guard turned false) while encrypting: do not bring the secrets back.
    if ((epochs.get(id) ?? 0) !== epoch || guard?.() === false) return;
    setSetting(key(id), encrypted);
    cache.set(id, next);
  });
  queues.set(id, run.catch(() => undefined));
  return run;
}

export function dropSecrets(id: string): void {
  epochs.set(id, (epochs.get(id) ?? 0) + 1);
  cache.delete(id);
  deleteSetting(key(id));
}

const SIG_KEY = 'connector.sigkey';
let sigKey: Promise<Buffer> | undefined;

async function loadSigKey(): Promise<Buffer> {
  const raw = getSetting(SIG_KEY);
  if (raw) {
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(raw, 'base64'));
      const bytes = Buffer.from(result, 'hex');
      if (bytes.length === 32) return bytes;
    } catch {
      // Unreadable: a new key is made; older signatures then simply no longer match.
    }
  }
  if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new Error('Windows encryption (DPAPI) is not available.');
  const fresh = randomBytes(32);
  setSetting(SIG_KEY, (await safeStorage.encryptStringAsync(fresh.toString('hex'))).toString('base64'));
  return fresh;
}

/** Keyed hash (HMAC) of `text` with a random per-install key kept encrypted; safe to store, useless to brute-force without the key. */
export async function signText(text: string, length = 16): Promise<string> {
  sigKey ??= loadSigKey().catch((e: unknown) => {
    sigKey = undefined;
    throw e;
  });
  return createHmac('sha256', await sigKey).update(text).digest('hex').slice(0, length);
}
