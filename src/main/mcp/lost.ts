import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** The server went away or the connection broke; the next use connects again. */
export const CONNECTION_GONE = /ECONNREFUSED|ECONNRESET|fetch failed|socket hang up|not connected|closed/i;

/**
 * The server no longer knows this connection's session (it restarted, or the session timed out) and refused the request
 * at the HTTP level, before running it, as the MCP spec asks (404). A new session can safely make the same call again.
 * A tool's own error that mentions a session is a result of running it, not a lost session, so only transport errors count.
 */
export function sessionGone(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  if (e instanceof StreamableHTTPError || e.message.startsWith('Streamable HTTP error:')) {
    return (e as StreamableHTTPError).code === 404 || /Session not found|No valid session ID/i.test(e.message);
  }
  // The older SSE transport puts the status in its message.
  return /^Error POSTing to endpoint \(HTTP 404\)/.test(e.message);
}
