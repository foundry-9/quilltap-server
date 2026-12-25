import type { Provider } from '@angular/core';

import { FakeWebSocket } from '../../testing/fake-web-socket';
import { XTERM_LOADER, type XtermParts } from './xterm-loader';

/** The sockets opened for `sessionId`, in order. */
export function socketsOf(sessionId: string): FakeWebSocket[] {
  return FakeWebSocket.sockets.filter((socket) => socket.url.endsWith(`/api/v1/terminals/${sessionId}/stream`));
}

/** The server closes the connection with `code`. */
export function closeWith(socket: FakeWebSocket, code: number): void {
  socket.readyState = FakeWebSocket.CLOSED;
  (socket.onclose as ((event: { code: number }) => void) | null)?.({ code });
}

/** What the server says of a session when a view connects. */
export function sessionMeta(shell = '/bin/quillsh', label: string | null = null) {
  return { type: 'meta', meta: { id: 'pty-1', chatId: 'chat-1', shell, label, cwd: '/tmp', startedAt: '2026-12-01T10:00:00.000Z' } };
}

/** An xterm that records what is done with it: the real one needs a browser that lays out text. */
export class FakeXterm {
  static made: FakeXterm[] = [];

  written = '';
  cols = 80;
  rows = 24;
  focused = 0;
  disposed = false;
  textarea = document.createElement('textarea');
  type: (data: string) => void = () => {};
  onKey: (event: KeyboardEvent) => boolean = () => true;

  constructor(readonly options: Record<string, unknown>) {
    FakeXterm.made.push(this);
  }
  loadAddon(): void {}
  open(container: HTMLElement): void {
    container.appendChild(this.textarea);
  }
  attachCustomKeyEventHandler(handler: (event: KeyboardEvent) => boolean): void {
    this.onKey = handler;
  }
  write(data: string): void {
    this.written += data;
  }
  onData(callback: (data: string) => void): { dispose(): void } {
    this.type = callback;
    return { dispose: () => (this.type = () => {}) };
  }
  focus(): void {
    this.focused += 1;
  }
  dispose(): void {
    this.disposed = true;
  }
}

class FakeAddon {
  fit(): void {}
}

/** Provides {@link FakeXterm} in place of xterm. */
export function fakeXterm(): Provider {
  FakeXterm.made = [];
  const parts = { Terminal: FakeXterm, FitAddon: FakeAddon, WebLinksAddon: FakeAddon } as unknown as XtermParts;
  return { provide: XTERM_LOADER, useValue: async () => parts };
}

/** A `ResizeObserver` for jsdom, which has none. */
export class FakeResizeObserver {
  static made: FakeResizeObserver[] = [];
  connected = false;
  constructor(readonly notify: () => void) {
    FakeResizeObserver.made.push(this);
  }
  observe(): void {
    this.connected = true;
  }
  disconnect(): void {
    this.connected = false;
  }
}
