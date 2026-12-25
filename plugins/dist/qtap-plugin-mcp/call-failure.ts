/**
 * Why a tool call failed
 *
 * Decides whether reconnecting can help, and whether the call may be sent
 * again. A tool may change something, so only a call the server certainly did
 * not run is repeated.
 */

import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';

/**
 * - `stale-session`: the server answered that it does not know the session
 *   (it restarted, or the session expired). The tool did not run.
 * - `unreachable`: no connection to the server was made. The tool did not run.
 * - `lost`: the connection broke. The tool may have run.
 * - `other`: the server's own error, or a timeout. Reconnecting does not help.
 */
export type CallFailure = 'stale-session' | 'unreachable' | 'lost' | 'other';

/** Refusals of an unknown session that come with a status other than 404. */
const STALE_SESSION_TEXT = /session not found|no valid session|no transport found|server not initialized/i;

/** Codes that mean no connection was made. */
const UNREACHABLE_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);

/** Codes of a connection that broke, when it is not wrapped in a fetch error. */
const LOST_CODES = new Set(['ECONNRESET', 'ECONNABORTED', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET']);

/** Every string `code` on an error, its causes and the errors it gathers. */
function errorCodes(error: unknown, depth = 0): string[] {
  if (typeof error !== 'object' || error === null || depth > 5) return [];
  const { code, cause, errors } = error as { code?: unknown; cause?: unknown; errors?: unknown };
  return [
    ...(typeof code === 'string' ? [code] : []),
    ...errorCodes(cause, depth + 1),
    ...(Array.isArray(errors) ? errors.flatMap((inner) => errorCodes(inner, depth + 1)) : []),
  ];
}

export function classifyCallFailure(error: unknown): CallFailure {
  const message = error instanceof Error ? error.message : String(error);

  // An answer in the protocol. Its text may be the tool's own ("browser
  // session not found"), so only the server's refusal to start counts.
  if (error instanceof McpError) {
    if (error.code === ErrorCode.ConnectionClosed && /connection closed/i.test(message)) return 'lost';
    return /server not initialized/i.test(message) ? 'stale-session' : 'other';
  }

  // An HTTP error status: Streamable HTTP has it as a code, SSE in the text
  const sseStatus = /\(HTTP (\d{3})\)/.exec(message)?.[1];
  if (error instanceof StreamableHTTPError || sseStatus) {
    const status = Number(error instanceof StreamableHTTPError ? error.code : sseStatus);
    return status === 404 || (status < 500 && STALE_SESSION_TEXT.test(message)) ? 'stale-session' : 'other';
  }

  const codes = errorCodes(error);
  if (codes.some((code) => UNREACHABLE_CODES.has(code))) return 'unreachable';
  if (codes.some((code) => LOST_CODES.has(code)) || /fetch failed|terminated|socket hang up/i.test(message)) return 'lost';
  return 'other';
}
