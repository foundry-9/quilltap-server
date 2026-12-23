/**
 * What a terminal's stream is on the client: its states, its exit, its address
 * and its replay buffer. Shared by React's `useTerminalSession` and the Angular
 * `injectTerminalSession`, which each keep the socket itself.
 *
 * @module lib/ui/terminal/session
 */

export type TerminalState = 'connecting' | 'live' | 'exited' | 'error';

export interface ExitInfo {
  code: number | null;
  signal?: string;
}

const MAX_REPLAY_BYTES = 512 * 1024;

/** The replay buffer with `chunk` added, cut to its newest part when it is full. */
export function appendReplay(buffer: string, chunk: string): string {
  const next = buffer + chunk;
  return next.length > MAX_REPLAY_BYTES ? next.slice(-MAX_REPLAY_BYTES) : next;
}

/** A session's stream on this server. */
export function terminalStreamUrl(sessionId: string): string {
  const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
  return `${protocol}://${window.location.host}/api/v1/terminals/${sessionId}/stream`;
}
