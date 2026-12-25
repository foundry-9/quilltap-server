import { REALTIME_READY_FRAME } from '@/lib/schemas/realtime.types';

/**
 * A stand-in for the browser's `WebSocket`, for specs of code that rides the
 * realtime client (`lib/realtime/client.ts`). Install it with
 * `vi.stubGlobal('WebSocket', FakeWebSocket)`; each socket the client opens is
 * recorded in `FakeWebSocket.sockets`.
 */
export class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  static sockets: FakeWebSocket[] = [];

  /** The socket most recently opened. */
  static get last(): FakeWebSocket {
    const socket = FakeWebSocket.sockets.at(-1);
    if (!socket) throw new Error('No socket has been opened');
    return socket;
  }

  static reset(): void {
    FakeWebSocket.sockets = [];
  }

  readyState = FakeWebSocket.CONNECTING;
  readonly sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((message: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(readonly url: string) {
    FakeWebSocket.sockets.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
  }

  /** The handshake completes. The server may still refuse the socket. */
  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  /** The handshake completes and the realtime server accepts the socket. */
  accept(): void {
    this.open();
    this.receive(REALTIME_READY_FRAME);
  }

  /** The server sends a frame. */
  receive(frame: unknown): void {
    this.onmessage?.({ data: typeof frame === 'string' ? frame : JSON.stringify(frame) });
  }

  /** The connection drops. */
  drop(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}
