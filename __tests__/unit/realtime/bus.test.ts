/**
 * Unit tests for the realtime invalidation bus.
 *
 * The contract worth pinning down is the coalescing: a storm of publishes for
 * the same topic must reach a client as one event, and distinct topics (or
 * distinct ids under one topic) must not be collapsed into each other.
 */

import {
  __resetRealtimeBusForTests,
  attachRealtimeSocket,
  holdRealtime,
  holdRealtimeWhile,
  publishRealtime,
  realtimeListenerCount,
  releaseRealtime,
} from '@/lib/realtime/bus';

jest.mock('@/lib/logger', () => ({
  logger: {
    child: () => ({
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    }),
  },
}));

interface FakeSocket {
  sent: string[];
  send: (frame: string) => void;
}

function fakeSocket(onSend?: () => void): FakeSocket {
  const sent: string[] = [];
  return {
    sent,
    send(frame: string) {
      onSend?.();
      sent.push(frame);
    },
  };
}

function frames(socket: FakeSocket): Array<{ v: number; topic: string; id?: string; at: number }> {
  return socket.sent.map((frame) => JSON.parse(frame));
}

describe('realtime bus', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    __resetRealtimeBusForTests();
  });

  afterEach(() => {
    __resetRealtimeBusForTests();
    jest.useRealTimers();
  });

  it('lets no event out while a change of several writes is under way (#1165)', async () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);
    let finish!: () => void;
    const change = holdRealtimeWhile(async () => {
      publishRealtime('chatDocuments', 'chat-1');
      await new Promise<void>((resolve) => { finish = resolve; });
      publishRealtime('chats', 'chat-1');
      return 'done';
    });
    // The first write's hint comes due long before the second write is made.
    jest.advanceTimersByTime(1000);
    expect(socket.sent).toHaveLength(0);

    finish();
    await expect(change).resolves.toBe('done');
    expect(frames(socket).map((f) => f.topic)).toEqual(['chatDocuments']);
    jest.advanceTimersByTime(1000);
    expect(frames(socket).map((f) => f.topic)).toEqual(['chatDocuments', 'chats']);
  });

  it('delivers what a failed change held, and waits for the last of two changes', async () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);
    let finishOuter!: () => void;
    const outer = holdRealtimeWhile(() => new Promise<void>((resolve) => { finishOuter = resolve; }));
    const failed = holdRealtimeWhile(async () => {
      publishRealtime('chatDocuments', 'chat-1');
      throw new Error('the second write failed');
    });
    await expect(failed).rejects.toThrow('the second write failed');
    jest.advanceTimersByTime(1000);
    expect(socket.sent).toHaveLength(0);

    finishOuter();
    await outer;
    expect(frames(socket).map((f) => f.topic)).toEqual(['chatDocuments']);
  });

  it('keeps an event that a change released while the instance is locked', async () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);
    let finish!: () => void;
    const change = holdRealtimeWhile(() => {
      publishRealtime('chatDocuments', 'chat-1');
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    jest.advanceTimersByTime(1000);
    holdRealtime();
    finish();
    await change;
    expect(socket.sent).toHaveLength(0);
    releaseRealtime();
    expect(frames(socket).map((f) => f.topic)).toEqual(['chatDocuments']);
  });

  it('holds events for a lock, and delivers each once after the unlock', () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);
    publishRealtime('chats', 'chat-1');
    holdRealtime();
    jest.advanceTimersByTime(60_000);
    publishRealtime('chats', 'chat-1');
    jest.advanceTimersByTime(60_000);
    expect(socket.sent).toEqual([]);

    releaseRealtime();
    expect(frames(socket)).toEqual([expect.objectContaining({ topic: 'chats', id: 'chat-1' })]);

    publishRealtime('jobs');
    jest.advanceTimersByTime(1_000);
    expect(frames(socket).map((frame) => frame.topic)).toEqual(['chats', 'jobs']);
  });

  it('delivers a published event to attached sockets on the trailing edge', () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);

    publishRealtime('jobs');
    expect(socket.sent).toHaveLength(0);

    jest.advanceTimersByTime(250);
    expect(frames(socket)).toEqual([
      expect.objectContaining({ v: 1, topic: 'jobs' }),
    ]);
  });

  it('coalesces a storm of publishes for one topic into a single event', () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);

    for (let i = 0; i < 500; i++) publishRealtime('jobs');
    jest.advanceTimersByTime(250);

    expect(socket.sent).toHaveLength(1);
  });

  it('keeps distinct topics and distinct ids separate', () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);

    publishRealtime('jobs');
    publishRealtime('chats', 'chat-a');
    publishRealtime('chats', 'chat-b');
    publishRealtime('chats', 'chat-a');
    jest.advanceTimersByTime(250);

    const delivered = frames(socket);
    expect(delivered).toHaveLength(3);
    expect(delivered.map((e) => `${e.topic}:${e.id ?? ''}`).sort()).toEqual([
      'chats:chat-a',
      'chats:chat-b',
      'jobs:',
    ]);
  });

  it('starts a fresh window after a flush', () => {
    const socket = fakeSocket();
    attachRealtimeSocket(socket as never);

    publishRealtime('jobs');
    jest.advanceTimersByTime(250);
    publishRealtime('jobs');
    jest.advanceTimersByTime(250);

    expect(socket.sent).toHaveLength(2);
  });

  it('fans out to every attached socket', () => {
    const a = fakeSocket();
    const b = fakeSocket();
    attachRealtimeSocket(a as never);
    attachRealtimeSocket(b as never);
    expect(realtimeListenerCount()).toBe(2);

    publishRealtime('autonomousRooms');
    jest.advanceTimersByTime(250);

    expect(a.sent).toHaveLength(1);
    expect(b.sent).toHaveLength(1);
  });

  it('drops a socket whose send throws without stalling the others', () => {
    const broken = fakeSocket(() => {
      throw new Error('socket is gone');
    });
    const healthy = fakeSocket();
    attachRealtimeSocket(broken as never);
    attachRealtimeSocket(healthy as never);

    publishRealtime('jobs');
    jest.advanceTimersByTime(250);

    expect(healthy.sent).toHaveLength(1);
    expect(realtimeListenerCount()).toBe(1);
  });

  it('stops delivering to a detached socket', () => {
    const socket = fakeSocket();
    const detach = attachRealtimeSocket(socket as never);
    detach();
    // Detaching twice must not corrupt the count.
    detach();
    expect(realtimeListenerCount()).toBe(0);

    publishRealtime('jobs');
    jest.advanceTimersByTime(250);

    expect(socket.sent).toHaveLength(0);
  });
});

/**
 * The forked job child owns no sockets, so publishing there must be a no-op —
 * and it must be a no-op *by construction*, because that is what lets shared
 * chokepoints call `publishRealtime` without a guard of their own. The message
 * funnel (`chats-messages.ops.ts`) is the load-bearing example: it publishes on
 * every write, runs in both worlds, and relies on this to avoid a double
 * announcement when the parent replays a child's buffered writes.
 */
describe('realtime bus — the job child', () => {
  const JOB_CHILD_ENV = 'QUILLTAP_JOB_CHILD';

  beforeEach(() => {
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.resetModules();
    delete process.env[JOB_CHILD_ENV];
  });

  it('publishes nothing when running in the forked child', () => {
    jest.resetModules();
    process.env[JOB_CHILD_ENV] = '1';

    // The flag is read once at module load, so the child's bus has to be a
    // fresh import rather than the one at the top of this file.
    const bus = require('@/lib/realtime/bus') as typeof import('@/lib/realtime/bus');

    const socket = fakeSocket();
    bus.attachRealtimeSocket(socket as never);
    bus.publishRealtime('chats', 'c0ffee');
    jest.advanceTimersByTime(250);

    expect(socket.sent).toHaveLength(0);
  });
});
