import { Injector, createEnvironmentInjector, runInInjectionContext, signal, EnvironmentInjector } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import { __resetRealtimeClientForTests, getRealtimeStatus } from '@/lib/realtime/client';
import { ALL_REALTIME_PREFIXES } from '@/lib/realtime/topic-map';
import { REALTIME_STREAM_PATH } from '@/lib/schemas/realtime.types';

import { FakeWebSocket } from '../testing/fake-web-socket';
import { configureQueryTestBed, createTestQueryClient } from '../testing/query-harness';
import { RealtimeService, provideRealtime } from './realtime.service';

/**
 * The hub against the shared socket client, on a fake `WebSocket`: the client
 * under the service is the real one.
 */
describe('RealtimeService', () => {
  let queryClient: QueryClient;

  function setup() {
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const service = TestBed.inject(RealtimeService);
    return { service, invalidate, socket: FakeWebSocket.last };
  }

  /** The keys invalidated since the last clear. */
  function keysFrom(spy: { mock: { calls: unknown[][] } }): unknown[] {
    return spy.mock.calls.map((call) => (call[0] as { queryKey: readonly unknown[] }).queryKey);
  }

  const hint = (topic: string, id?: string) => (id === undefined ? { v: 1, topic, at: 1 } : { v: 1, topic, id, at: 1 });

  beforeEach(() => {
    __resetRealtimeClientForTests();
    FakeWebSocket.reset();
    vi.stubGlobal('WebSocket', FakeWebSocket);
    queryClient = createTestQueryClient();
    configureQueryTestBed(queryClient);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    __resetRealtimeClientForTests();
    queryClient.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('the connection', () => {
    it('opens the one socket on the realtime stream path when it is made', () => {
      setup();
      expect(FakeWebSocket.sockets).toHaveLength(1);
      expect(FakeWebSocket.last.url).toBe(`ws://${window.location.host}${REALTIME_STREAM_PATH}`);
    });

    it('provideRealtime makes the hub at bootstrap, with no one asking for it', () => {
      TestBed.resetTestingModule();
      configureQueryTestBed(queryClient, [provideRealtime()]);
      TestBed.inject(EnvironmentInjector);
      expect(FakeWebSocket.sockets).toHaveLength(1);
    });

    it('reports connected only while the server holds an accepted socket', () => {
      const { service, socket } = setup();
      expect(service.connected()).toBe(false);

      socket.accept();
      expect(service.connected()).toBe(true);

      socket.drop();
      expect(service.connected()).toBe(false);
    });

    it('closes the socket when the app is torn down', () => {
      const { socket } = setup();
      socket.accept();
      TestBed.resetTestingModule();
      expect(socket.readyState).toBe(FakeWebSocket.CLOSED);
      expect(getRealtimeStatus()).toBe('idle');
    });
  });

  describe('the hint to invalidation path', () => {
    it('maps a topic onto its query keys', () => {
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.receive(hint('jobs'));
      expect(keysFrom(invalidate)).toEqual([queryKeys.system.jobs, queryKeys.system.tasksQueue]);
    });

    it('sweeps the namespace for a collection-wide hint', () => {
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.receive(hint('characters'));
      expect(keysFrom(invalidate)).toEqual([queryKeys.characters.all]);
    });

    it('narrows a row-scoped hint to that row and the lists that show it', () => {
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.receive(hint('characters', 'c1'));
      expect(keysFrom(invalidate)).toEqual([
        queryKeys.characters.detail('c1'),
        queryKeys.characters.prompts('c1'),
        queryKeys.characters.subprompts('c1'),
        queryKeys.characters.photos('c1'),
        queryKeys.characters.stats('c1'),
        queryKeys.characters.lists,
      ]);
    });

    it('ignores an unknown topic without touching the cache', () => {
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.receive(hint('a-topic-from-a-newer-server'));
      expect(invalidate).not.toHaveBeenCalled();
    });

    it('ignores a frame that is not a hint, and a frame that is not JSON', () => {
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.receive({ type: 'pong' });
      socket.receive('not json');
      expect(invalidate).not.toHaveBeenCalled();
    });

    it('is idempotent under duplicate hints', () => {
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.receive(hint('autonomousRooms'));
      socket.receive(hint('autonomousRooms'));
      // The topic refreshes the rooms' readout and the chat lists that show which rooms are running.
      const perHint = [queryKeys.system.autonomousRooms, queryKeys.chats.list({ includeAutonomous: true })];
      expect(keysFrom(invalidate)).toEqual([...perHint, ...perHint]);
    });
  });

  describe('the catch-up sweep', () => {
    it('invalidates every mapped prefix on connect', () => {
      const { invalidate, socket } = setup();
      expect(invalidate).not.toHaveBeenCalled();

      socket.accept();
      expect(keysFrom(invalidate)).toEqual([...ALL_REALTIME_PREFIXES]);
    });

    it('sweeps again when a dropped socket reconnects, and not while it is down', () => {
      vi.useFakeTimers();
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.drop();
      expect(invalidate).not.toHaveBeenCalled();

      // The client's backoff runs out and it dials again.
      vi.advanceTimersByTime(60_000);
      expect(FakeWebSocket.sockets).toHaveLength(2);
      expect(invalidate).not.toHaveBeenCalled();

      FakeWebSocket.last.accept();
      expect(keysFrom(invalidate)).toEqual([...ALL_REALTIME_PREFIXES]);
    });

    it('does not sweep, or report connected, for a socket the server opens and refuses', () => {
      const { service, invalidate, socket } = setup();

      socket.open();
      expect(service.connected()).toBe(false);
      socket.drop();
      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  describe('the topic all', () => {
    it('reads everything again, as a reconnect does', () => {
      const { invalidate, socket } = setup();
      socket.accept();
      invalidate.mockClear();

      socket.receive(hint('all'));
      expect(keysFrom(invalidate)).toEqual([...ALL_REALTIME_PREFIXES]);
    });

    it('runs the listeners of every topic once, those of one row among them, and its own', () => {
      const { service, socket } = setup();
      socket.accept();
      const calls = { jobs: vi.fn(), chats: vi.fn(), all: vi.fn() };
      TestBed.runInInjectionContext(() => {
        service.onTopic('jobs', calls.jobs);
        service.onTopic('chats', calls.chats, () => 'chat-1');
        service.onTopic('all', calls.all);
      });

      socket.receive(hint('all'));
      for (const call of Object.values(calls)) expect(call).toHaveBeenCalledTimes(1);

      // Another topic is no business of a listener for everything.
      socket.receive(hint('jobs'));
      expect(calls.all).toHaveBeenCalledTimes(1);
    });
  });

  describe('refetchInterval', () => {
    it('returns the cadence while down and false while connected', () => {
      const { service, socket } = setup();
      expect(service.refetchInterval(5_000)).toBe(5_000);
      socket.accept();
      expect(service.refetchInterval(5_000)).toBe(false);
    });

    it('passes false straight through, connected or not', () => {
      const { service, socket } = setup();
      expect(service.refetchInterval(false)).toBe(false);
      socket.accept();
      expect(service.refetchInterval(false)).toBe(false);
    });
  });

  describe('onTopic', () => {
    function listen(service: RealtimeService, topic: string, id?: () => string | null | undefined) {
      const calls = vi.fn();
      const scope = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
      runInInjectionContext(scope, () => service.onTopic(topic, calls, id));
      return { calls, scope };
    }

    it('fires on a matching topic and stays silent on others', () => {
      const { service, socket } = setup();
      socket.accept();
      const { calls } = listen(service, 'jobs');

      socket.receive(hint('chats'));
      expect(calls).not.toHaveBeenCalled();
      socket.receive(hint('jobs'));
      expect(calls).toHaveBeenCalledTimes(1);
    });

    it('with an id: fires for that row and for collection-wide hints, never for another row', () => {
      const { service, socket } = setup();
      socket.accept();
      const { calls } = listen(service, 'chats', () => 'chat-1');

      socket.receive(hint('chats', 'chat-2'));
      expect(calls).not.toHaveBeenCalled();
      socket.receive(hint('chats', 'chat-1'));
      socket.receive(hint('chats'));
      expect(calls).toHaveBeenCalledTimes(2);
    });

    it('reads the id at each event, so it follows a signal', () => {
      const { service, socket } = setup();
      socket.accept();
      const chatId = signal('chat-1');
      const { calls } = listen(service, 'chats', chatId);

      chatId.set('chat-2');
      socket.receive(hint('chats', 'chat-1'));
      expect(calls).not.toHaveBeenCalled();
      socket.receive(hint('chats', 'chat-2'));
      expect(calls).toHaveBeenCalledTimes(1);
    });

    it('fires on (re)connect too: a reconnecting client has no idea what it missed', () => {
      const { service, socket } = setup();
      const { calls } = listen(service, 'jobs');

      socket.accept();
      expect(calls).toHaveBeenCalledTimes(1);
    });

    it('releases the subscription when the caller is destroyed', () => {
      const { service, socket } = setup();
      socket.accept();
      const { calls, scope } = listen(service, 'jobs');

      scope.destroy();
      socket.receive(hint('jobs'));
      expect(calls).not.toHaveBeenCalled();
    });
  });

  describe('fallbackPoll', () => {
    it('ticks only while the socket is down and the watch is armed, and stops with its caller', () => {
      vi.useFakeTimers();
      const { service, socket } = setup();
      const tick = vi.fn();
      const armed = signal(true);
      const scope = createEnvironmentInjector([], TestBed.inject(EnvironmentInjector));
      runInInjectionContext(scope, () => service.fallbackPoll(1_000, tick, armed));
      TestBed.tick();

      vi.advanceTimersByTime(2_000);
      expect(tick).toHaveBeenCalledTimes(2);

      socket.accept();
      TestBed.tick();
      vi.advanceTimersByTime(5_000);
      expect(tick).toHaveBeenCalledTimes(2);

      socket.drop();
      TestBed.tick();
      vi.advanceTimersByTime(1_000);
      expect(tick).toHaveBeenCalledTimes(3);

      armed.set(false);
      TestBed.tick();
      vi.advanceTimersByTime(5_000);
      expect(tick).toHaveBeenCalledTimes(3);

      armed.set(true);
      TestBed.tick();
      scope.destroy();
      vi.advanceTimersByTime(5_000);
      expect(tick).toHaveBeenCalledTimes(3);
    });
  });

  describe('refreshUnlessConnected', () => {
    it('refreshes this tab’s own write only while the socket cannot', async () => {
      const { service, invalidate, socket } = setup();
      const keys = [queryKeys.characters.all, queryKeys.projects.all];

      await service.refreshUnlessConnected(keys);
      expect(keysFrom(invalidate)).toEqual(keys);

      socket.accept();
      invalidate.mockClear();
      await service.refreshUnlessConnected(keys);
      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  it('needs no injector beyond the root to be made', () => {
    expect(TestBed.inject(Injector).get(RealtimeService)).toBeInstanceOf(RealtimeService);
  });
});
