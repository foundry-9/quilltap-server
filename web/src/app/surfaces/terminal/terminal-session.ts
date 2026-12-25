import { DestroyRef, effect, inject, signal, untracked, type Signal } from '@angular/core';

import type { PtySessionMeta, WsServerMessage } from '@/lib/schemas/terminal.types';
import { appendReplay, terminalStreamUrl, type ExitInfo, type TerminalState } from '@/lib/ui/terminal/session';

/** How often an open socket says it is still there. */
const PING_INTERVAL_MS = 30_000;
/** Each try to connect again waits this much longer than the one before. */
const RECONNECT_BACKOFF_MS = 2_000;
const MAX_RECONNECTS = 3;
/** RIS, the terminal's full reset: clears the screen and what has scrolled off it. */
const TERMINAL_RESET = '\x1bc';

/** One view of a terminal session: how it stands, and the way to and from its shell. */
export interface TerminalSession {
  readonly state: Signal<TerminalState>;
  readonly meta: Signal<PtySessionMeta | null>;
  /** How the shell ended, once it has. */
  readonly exitInfo: Signal<ExitInfo | null>;
  /** Types into the shell. Dropped while the socket is not open. */
  send(data: string): void;
  /** Tells the shell its size. Dropped while the socket is not open. */
  resize(cols: number, rows: number): void;
  /**
   * Hears the shell's output, everything received so far first. Returns the way
   * to stop. A chunk that repeats what was heard before (the first one after a
   * reconnect) begins with a terminal reset, so it takes the place of the old.
   */
  onData(callback: (chunk: string) => void): () => void;
}

/**
 * The socket of one terminal session. Open for the life of the caller.
 *
 * Connects again after a dropped connection (1006, 1011), up to three times,
 * waiting longer each time, and pings every 30 seconds. The server closes the
 * socket right after it reports the shell's exit, and that close reads as
 * `error`: whether a session has ended is `exitInfo`, not `state`.
 *
 * Call it in an injection context.
 */
export function injectTerminalSession(sessionId: () => string): TerminalSession {
  const state = signal<TerminalState>('connecting');
  const meta = signal<PtySessionMeta | null>(null);
  const exitInfo = signal<ExitInfo | null>(null);

  let socket: WebSocket | null = null;
  let reconnects = 0;
  let pingTimer: ReturnType<typeof setInterval> | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  // Output (the server's ring buffer, the shell's first prompt) can arrive
  // before xterm has loaded; it is kept for whoever listens later.
  let replay = '';
  const subscribers = new Set<(chunk: string) => void>();

  // Every socket's first output is the whole ring buffer, even an empty one. On
  // any socket after the first to bring output it replaces what is held. That
  // waits for the output itself: a session that is gone sends only its exit,
  // and what is on the screen then stays.
  let heardOutput = false;
  let startOver = false;

  const receive = (message: WsServerMessage): void => {
    if (message.type === 'output') {
      const reset = startOver;
      startOver = false;
      heardOutput = true;
      replay = appendReplay(reset ? '' : replay, message.data);
      const chunk = reset ? TERMINAL_RESET + message.data : message.data;
      for (const callback of subscribers) callback(chunk);
    } else if (message.type === 'meta') {
      meta.set(message.meta);
    } else if (message.type === 'exit') {
      state.set('exited');
      exitInfo.set({ code: message.code, signal: message.signal ?? undefined });
    } else if (message.type === 'chat-update') {
      // A message landed in the chat (Ariel's summary of the output, say):
      // the Salon reads its transcript again.
      window.dispatchEvent(new CustomEvent('quilltap:chat-update', { detail: { chatId: message.chatId, reason: message.reason } }));
    }
  };

  const connect = (id: string): void => {
    state.set('connecting');
    startOver = heardOutput;
    const ws = new WebSocket(terminalStreamUrl(id));
    socket = ws;

    ws.onopen = () => {
      state.set('live');
      reconnects = 0;
      pingTimer = setInterval(() => sendMessage({ type: 'ping' }), PING_INTERVAL_MS);
    };
    ws.onmessage = (event: MessageEvent<string>) => {
      try {
        receive(JSON.parse(event.data) as WsServerMessage);
      } catch (error) {
        console.error('Failed to parse WS message:', error);
      }
    };
    ws.onerror = () => state.set('error');
    ws.onclose = (event) => {
      clearInterval(pingTimer);
      if ((event.code === 1006 || event.code === 1011) && reconnects < MAX_RECONNECTS) {
        reconnects += 1;
        reconnectTimer = setTimeout(() => connect(id), RECONNECT_BACKOFF_MS * reconnects);
      } else {
        state.set('error');
      }
    };
  };

  /** Lets go of the socket; nothing it says afterwards is heard. */
  const disconnect = (): void => {
    clearInterval(pingTimer);
    clearTimeout(reconnectTimer);
    if (!socket) return;
    socket.onopen = socket.onmessage = socket.onerror = socket.onclose = null;
    socket.close();
    socket = null;
  };

  const sendMessage = (message: object): void => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  };

  effect(() => {
    const id = sessionId();
    untracked(() => {
      disconnect();
      connect(id);
    });
  });
  inject(DestroyRef).onDestroy(() => {
    disconnect();
    subscribers.clear();
  });

  return {
    state: state.asReadonly(),
    meta: meta.asReadonly(),
    exitInfo: exitInfo.asReadonly(),
    send: (data) => sendMessage({ type: 'input', data }),
    resize: (cols, rows) => sendMessage({ type: 'resize', cols, rows }),
    onData: (callback) => {
      subscribers.add(callback);
      if (replay.length > 0) callback(replay);
      return () => {
        subscribers.delete(callback);
      };
    },
  };
}
