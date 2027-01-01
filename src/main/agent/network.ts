import { lookup } from 'node:dns/promises';

/**
 * The computer lost its connection: the name of the endpoint did not resolve, the route is gone, or the
 * connection was cut mid-request. A refused connection is not one of them: it means a local server is not running.
 * Unlike a Bedrock error, the same request works once the internet is back.
 */
const OFFLINE =
  /ENOTFOUND|EAI_AGAIN|ENETUNREACH|ENETDOWN|EHOSTUNREACH|ECONNABORTED|ETIMEDOUT|EPIPE|pending stream has been canceled|network (?:is )?(?:unreachable|down|error)|getaddrinfo|socket disconnected|TimeoutError|RequestTimeout/i;

export function isNetworkError(e: unknown): boolean {
  let err = e as { name?: string; code?: string; message?: string; cause?: unknown } | null | undefined;
  // The AWS SDK and fetch wrap the system error; look a few causes deep.
  for (let depth = 0; err && depth < 4; depth++) {
    if (OFFLINE.test(`${err.name ?? ''} ${err.code ?? ''} ${err.message ?? ''}`)) return true;
    err = err.cause as typeof err;
  }
  return false;
}

/** How long a run waits for the internet to come back before it gives up. */
export const OFFLINE_WAIT_MS = 15 * 60_000;

export interface WaitOptions {
  signal: AbortSignal;
  /** A host name the request needs; resolving it means the connection is back. */
  host?: string;
  maxMs?: number;
  /** Time between checks. */
  everyMs?: number;
  /** Lets tests replace the DNS check. */
  check?: (host: string) => Promise<boolean>;
}

const resolves = async (host: string) => {
  try {
    await lookup(host);
    return true;
  } catch {
    return false;
  }
};

/**
 * Waits until `host` resolves again. Resolves true when the connection is back, false when `maxMs` passed first.
 * Rejects with "aborted" as soon as the run is stopped.
 */
export async function waitForNetwork({ signal, host = 'amazonaws.com', maxMs = OFFLINE_WAIT_MS, everyMs = 3_000, check = resolves }: WaitOptions): Promise<boolean> {
  const until = Date.now() + maxMs;
  for (;;) {
    if (signal.aborted) throw new Error('aborted');
    if (await check(host)) return true;
    if (Date.now() >= until) return false;
    if (signal.aborted) throw new Error('aborted');
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(done, everyMs);
      function done() {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }
      function onAbort() {
        clearTimeout(timer);
        reject(new Error('aborted'));
      }
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }
}

/** The Bedrock runtime host for a Region, the one a model call needs. */
export const bedrockHost = (region?: string) => (region ? `bedrock-runtime.${region}.amazonaws.com` : 'amazonaws.com');
