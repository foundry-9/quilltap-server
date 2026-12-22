/**
 * The realtime hub's Angular binding (spec 2 §5.4): the port of
 * `components/providers/realtime-provider.tsx` and `hooks/useRealtime.ts`,
 * over the socket both UIs share, `lib/realtime/client.ts`.
 *
 * The contract is one-way and content-free: the server says that something
 * under a topic changed, and the matching query keys are marked stale
 * (`queryKeysForTopic`, the table React uses). TanStack then refetches what is
 * on screen through the ordinary HTTP API, which stays the single source of
 * truth for what the data is.
 *
 * On every (re)connect the hub invalidates every prefix this build knows
 * about (`ALL_REALTIME_PREFIXES`): a client that was disconnected cannot learn
 * what it missed, so a dropped connection costs latency, never correctness.
 *
 * Shape harvested from the donor's `core/realtime.service.ts`; the connection
 * is this repository's WebSocket client, not the donor's event stream.
 */

import {
  DestroyRef,
  Injectable,
  effect,
  inject,
  provideEnvironmentInitializer,
  signal,
  untracked,
  type EnvironmentProviders,
  type Signal,
} from '@angular/core';
import { QueryClient, type QueryKey } from '@tanstack/angular-query';

import { refreshUnlessRealtime } from '@/lib/query/refresh-unless-realtime';
import {
  getRealtimeStatus,
  subscribeRealtime,
  subscribeRealtimeStatus,
  type RealtimeSubscriber,
} from '@/lib/realtime/client';
import { ALL_REALTIME_PREFIXES, queryKeysForTopic } from '@/lib/realtime/topic-map';

@Injectable({ providedIn: 'root' })
export class RealtimeService {
  private readonly queryClient = inject(QueryClient);

  private readonly connectedState = signal(getRealtimeStatus() === 'connected');

  /**
   * Whether the realtime socket is up. Read by every fallback gate: a query
   * that polled before realtime existed keeps its cadence, used only while
   * this is false.
   */
  readonly connected: Signal<boolean> = this.connectedState.asReadonly();

  /**
   * The hub wires itself on construction. Nothing constructs a root service
   * on its own, so `provideRealtime()` does it once at bootstrap.
   */
  constructor() {
    const destroyRef = inject(DestroyRef);

    destroyRef.onDestroy(
      subscribeRealtimeStatus(() => this.connectedState.set(getRealtimeStatus() === 'connected')),
    );

    destroyRef.onDestroy(
      subscribeRealtime({
        onEvent: (event) => {
          // An unknown topic (an older client meeting a newer server) maps to
          // no keys, and is ignored.
          for (const queryKey of queryKeysForTopic(event.topic, event.id)) {
            void this.queryClient.invalidateQueries({ queryKey });
          }
        },
        onOpen: () => {
          for (const queryKey of ALL_REALTIME_PREFIXES) {
            void this.queryClient.invalidateQueries({ queryKey });
          }
        },
      }),
    );
  }

  /**
   * Subscribe to hints directly. The escape hatch for a readout whose live
   * path is not a query invalidation.
   *
   * @returns An unsubscribe function.
   */
  subscribe(subscriber: RealtimeSubscriber): () => void {
    return subscribeRealtime(subscriber);
  }

  /**
   * Run `onChange` whenever the server announces a change under `topic`, and
   * again on every (re)connect. The port of `useRealtimeTopic`.
   *
   * Call it in an injection context; the subscription ends with the caller.
   *
   * @param id Optional entity id, read at each event. When it gives one, only
   *   events for that row fire, plus collection-wide events for the topic,
   *   which carry no id and so say nothing about which rows they cover.
   */
  onTopic(topic: string, onChange: () => void, id?: () => string | null | undefined): void {
    inject(DestroyRef).onDestroy(
      subscribeRealtime({
        onEvent: (event) => {
          if (event.topic !== topic) return;
          const scope = id?.();
          if (scope && event.id && event.id !== scope) return;
          onChange();
        },
        onOpen: () => onChange(),
      }),
    );
  }

  /**
   * A `refetchInterval` value that polls only while the socket is down. The
   * port of `useRealtimeRefetchInterval`. Read it inside a query's options so
   * the interval engages the moment the socket drops.
   *
   * @param pollMs The pre-realtime cadence, or `false` to disable polling.
   */
  refetchInterval(pollMs: number | false): number | false {
    if (pollMs === false) return false;
    return this.connected() ? false : pollMs;
  }

  /**
   * Run `tick` on a timer, but only while the socket is down and, when
   * `armed` is given, only while it answers true. The port of
   * `useRealtimeFallbackPoll`, for a readout that is not a query.
   *
   * Call it in an injection context; the timer ends with the caller.
   */
  fallbackPoll(pollMs: number, tick: () => void, armed?: () => boolean): void {
    let handle: ReturnType<typeof setInterval> | null = null;
    const stop = () => {
      if (handle !== null) {
        clearInterval(handle);
        handle = null;
      }
    };
    effect((onCleanup) => {
      const shouldPoll = !this.connected() && (armed?.() ?? true);
      untracked(() => {
        stop();
        if (shouldPoll) handle = setInterval(tick, pollMs);
      });
      onCleanup(stop);
    });
  }

  /**
   * After this tab's own write to something whose server path publishes a
   * realtime topic: refresh `keys` only while the socket is down
   * (`refreshUnlessRealtime`). While it is up, the server's publish refreshes
   * them. Only for writes that really do publish.
   */
  refreshUnlessConnected(keys: readonly QueryKey[]): Promise<unknown> {
    return refreshUnlessRealtime(this.queryClient, keys);
  }
}

/** Opens the realtime socket at bootstrap and ties it to the query cache. */
export function provideRealtime(): EnvironmentProviders {
  return provideEnvironmentInitializer(() => {
    inject(RealtimeService);
  });
}
