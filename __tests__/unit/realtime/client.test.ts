/**
 * @jest-environment jsdom
 *
 * Unit tests for the client-side realtime hub.
 *
 * The socket is stubbed: what's under test is the lifecycle around it —
 * one connection shared by every subscriber, reconnect with backoff, and the
 * on-open catch-up that makes a missed event harmless.
 */

import {
  __resetRealtimeClientForTests,
  getRealtimeStatus,
  subscribeRealtime,
} from '@/lib/realtime/client';

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readyState = FakeWebSocket.CONNECTING;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;

  constructor(public url: string) {
    FakeWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }

  /** Test helper: complete the handshake. */
  open() {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.();
  }

  /** Test helper: complete the handshake, and have the server accept the socket. */
  accept() {
    this.open();
    this.deliver({ type: 'ready' });
  }

  /** Test helper: deliver a server frame. */
  deliver(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  /** Test helper: drop the connection from the server side. */
  drop() {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.();
  }
}

const originalWebSocket = global.WebSocket;

describe('realtime client', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    FakeWebSocket.instances = [];
    (global as unknown as { WebSocket: unknown }).WebSocket = FakeWebSocket;
    __resetRealtimeClientForTests();
  });

  afterEach(() => {
    __resetRealtimeClientForTests();
    (global as unknown as { WebSocket: unknown }).WebSocket = originalWebSocket;
    jest.useRealTimers();
  });

  function latest(): FakeWebSocket {
    const socket = FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
    if (!socket) throw new Error('no socket was opened');
    return socket;
  }

  it('opens one socket for many subscribers', () => {
    subscribeRealtime({ onEvent: jest.fn() });
    subscribeRealtime({ onEvent: jest.fn() });
    subscribeRealtime({ onEvent: jest.fn() });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(latest().url).toContain('/api/v1/system/realtime/stream');
  });

  it('reports connected once the server accepts the socket, not at the handshake', () => {
    subscribeRealtime({ onEvent: jest.fn() });
    expect(getRealtimeStatus()).toBe('connecting');
    latest().open();
    expect(getRealtimeStatus()).toBe('connecting');
    latest().deliver({ type: 'ready' });
    expect(getRealtimeStatus()).toBe('connected');
  });

  it('fans a valid event out to every subscriber', () => {
    const a = jest.fn();
    const b = jest.fn();
    subscribeRealtime({ onEvent: a });
    subscribeRealtime({ onEvent: b });
    latest().accept();

    latest().deliver({ v: 1, topic: 'jobs', at: 1 });

    expect(a).toHaveBeenCalledWith({ v: 1, topic: 'jobs', at: 1 });
    expect(b).toHaveBeenCalledTimes(1);
  });

  it('ignores a malformed frame instead of tearing the socket down', () => {
    const onEvent = jest.fn();
    subscribeRealtime({ onEvent });
    latest().accept();

    latest().deliver({ topic: 'jobs' }); // no version, no timestamp
    latest().onmessage?.({ data: 'not json at all' });

    expect(onEvent).not.toHaveBeenCalled();
    expect(getRealtimeStatus()).toBe('connected');
  });

  it('fires onOpen for the catch-up sweep, on first connect and on reconnect', () => {
    const onOpen = jest.fn();
    subscribeRealtime({ onEvent: jest.fn(), onOpen });
    latest().accept();
    expect(onOpen).toHaveBeenCalledTimes(1);

    latest().drop();
    jest.advanceTimersByTime(31_000);
    latest().accept();
    expect(onOpen).toHaveBeenCalledTimes(2);
  });

  it('reconnects after a drop', () => {
    subscribeRealtime({ onEvent: jest.fn() });
    latest().accept();
    expect(FakeWebSocket.instances).toHaveLength(1);

    latest().drop();
    expect(getRealtimeStatus()).toBe('idle');

    jest.advanceTimersByTime(31_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('sends a keepalive ping on the interval', () => {
    subscribeRealtime({ onEvent: jest.fn() });
    const socket = latest();
    socket.accept();

    jest.advanceTimersByTime(30_000);
    expect(socket.sent).toEqual([JSON.stringify({ type: 'ping' })]);
  });

  it('closes the socket when the last subscriber leaves', () => {
    const first = subscribeRealtime({ onEvent: jest.fn() });
    const second = subscribeRealtime({ onEvent: jest.fn() });
    const socket = latest();
    socket.accept();

    first();
    expect(socket.readyState).toBe(FakeWebSocket.OPEN);

    second();
    expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
    expect(getRealtimeStatus()).toBe('idle');
  });

  it('does not reconnect once every subscriber has gone', () => {
    const unsubscribe = subscribeRealtime({ onEvent: jest.fn() });
    latest().accept();
    unsubscribe();

    const count = FakeWebSocket.instances.length;
    jest.advanceTimersByTime(120_000);
    expect(FakeWebSocket.instances).toHaveLength(count);
  });

  it('takes a hint as acceptance too, and still delivers it', () => {
    const onEvent = jest.fn();
    const onOpen = jest.fn();
    subscribeRealtime({ onEvent, onOpen });
    latest().open();

    latest().deliver({ v: 1, topic: 'jobs', at: 1 });
    latest().deliver({ type: 'ready' });

    expect(getRealtimeStatus()).toBe('connected');
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onEvent).toHaveBeenCalledTimes(1);
  });

  it('does not take a malformed frame as acceptance', () => {
    const onOpen = jest.fn();
    subscribeRealtime({ onEvent: jest.fn(), onOpen });
    latest().open();

    latest().deliver({ topic: 'jobs' });
    latest().onmessage?.({ data: 'not json at all' });

    expect(getRealtimeStatus()).toBe('connecting');
    expect(onOpen).not.toHaveBeenCalled();
  });

  describe('when the server opens each socket and then refuses it', () => {
    beforeEach(() => {
      // The top of the jitter range, so each delay is the backoff ceiling.
      jest.spyOn(Math, 'random').mockReturnValue(1);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** How long the client waits before it dials again. */
    function delayUntilNextSocket(): number {
      const count = FakeWebSocket.instances.length;
      const start = Date.now();
      jest.advanceTimersToNextTimer();
      expect(FakeWebSocket.instances).toHaveLength(count + 1);
      return Date.now() - start;
    }

    it('backs off further each time and never runs the catch-up', () => {
      const onOpen = jest.fn();
      subscribeRealtime({ onEvent: jest.fn(), onOpen });

      const delays: number[] = [];
      for (let i = 0; i < 7; i++) {
        latest().open();
        latest().drop();
        delays.push(delayUntilNextSocket());
      }

      expect(delays).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
      expect(onOpen).not.toHaveBeenCalled();
    });

    it('starts the backoff over once a socket is accepted', () => {
      const onOpen = jest.fn();
      subscribeRealtime({ onEvent: jest.fn(), onOpen });
      for (let i = 0; i < 4; i++) {
        latest().open();
        latest().drop();
        delayUntilNextSocket();
      }

      latest().accept();
      expect(onOpen).toHaveBeenCalledTimes(1);
      latest().drop();
      expect(delayUntilNextSocket()).toBe(1_000);
    });
  });
});
