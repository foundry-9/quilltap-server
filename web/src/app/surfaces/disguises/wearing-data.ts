/**
 * What the Salon and the arrival dialogs read of disguises, and the one
 * client door to a change of face: a chat's ledger, the disguises a character
 * can be given, and `POST /api/v1/chats/[id]?action=disguise`. The ports of
 * `lib/hooks/use-disguise-ledger.ts`, `use-reachable-disguises.ts` and
 * `use-wear-disguise.ts`; what they share with React is in
 * `lib/ui/disguises/`.
 *
 * Every `inject…` function is called in an injection context, and follows the
 * signals its arguments read.
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectMutation, injectQueries, injectQuery, QueryClient } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  buildDisguiseOverlay,
  EMPTY_DISGUISE_OVERLAY,
  type DisguiseLedgerResponse,
  type DisguiseOverlay,
} from '@/lib/ui/disguises/ledger-overlay';
import { reachableDisguisesQuery, type DisguiseReachResponse, type ReachableDisguise } from '@/lib/ui/disguises/reach';
import {
  DISGUISE_DONE,
  wearRefusalMessage,
  type DisguiseActionResult,
  type DisguiseRequestBody,
} from '@/lib/ui/disguises/wear';

import { readReactive, type Reactive } from '../../data/reactive';
import { RealtimeService } from '../../data/realtime.service';
import { ToastService } from '../../ui/toast.service';

/** Fallback re-read cadence while the realtime socket is down. */
const LEDGER_FALLBACK_POLL_MS = 30_000;

export interface DisguiseLedgerRead {
  /** Names and faces by time; the empty overlay until the read lands, or when nobody was ever disguised. */
  readonly overlay: Signal<DisguiseOverlay>;
  readonly loading: Signal<boolean>;
}

/** A chat's disguise ledger, read and built. A null chat reads nothing. */
export function injectDisguiseLedger(chatId: Reactive<string | null | undefined>): DisguiseLedgerRead {
  const realtime = inject(RealtimeService);
  const query = injectQuery(() => {
    const id = readReactive(chatId) ?? '';
    return {
      queryKey: queryKeys.chats.disguiseLedger(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<DisguiseLedgerResponse>(`/api/v1/chats/${id}?action=disguise-ledger`, { signal }),
      enabled: id !== '',
      refetchInterval: realtime.refetchInterval(LEDGER_FALLBACK_POLL_MS),
    };
  });
  return {
    overlay: computed(() => {
      const data = query.data()?.data;
      return data && data.rows.length > 0 ? buildDisguiseOverlay(data.rows, data.portraitUrls) : EMPTY_DISGUISE_OVERLAY;
    }),
    loading: query.isLoading,
  };
}

export interface DisguiseReachScope {
  projectId?: string | null;
  chatId?: string | null;
}

export interface DisguisePool {
  readonly disguises: Signal<ReachableDisguise[]>;
  readonly loading: Signal<boolean>;
}

const NO_POOL: ReachableDisguise[] = [];

/** The disguises one character can be given. A null character reads nothing. */
export function injectReachableDisguises(
  characterId: Reactive<string | null | undefined>,
  scope: Reactive<DisguiseReachScope>,
): DisguisePool {
  const query = injectQuery(() => {
    const id = readReactive(characterId);
    return { ...reachableDisguisesQuery(id ?? '', readReactive(scope)), enabled: Boolean(id) };
  });
  return { disguises: computed(() => query.data()?.disguises ?? NO_POOL), loading: query.isLoading };
}

/** Every character's pool, in the order given, read once each (shared with the Salon's dialog). */
export function injectReachablePools(
  characterIds: () => readonly string[],
  scope: () => DisguiseReachScope,
): Signal<{ disguises: ReachableDisguise[]; loading: boolean }[]> {
  const queries = injectQueries(() => ({
    queries: characterIds().map((id) => reachableDisguisesQuery(id, scope())),
  }));
  return computed(() =>
    queries().map((query) => ({
      disguises: (query.data() as DisguiseReachResponse | undefined)?.disguises ?? NO_POOL,
      loading: query.isLoading(),
    })),
  );
}

export interface WearDisguiseCallbacks {
  /** The change was made (after its toasts). */
  onDone?: () => void;
  /** The change was refused, in words (already toasted). */
  onRefused?: (message: string) => void;
}

/**
 * Make a change of face in a chat, with the toasts that say how it went. The
 * server waits for a running turn chain, so it can be pending for a while; it
 * is refused while an autonomous run is running.
 */
export function injectWearDisguise(chatId: () => string, { onDone, onRefused }: WearDisguiseCallbacks = {}) {
  const queryClient = inject(QueryClient);
  const toasts = inject(ToastService);
  return injectMutation(() => {
    const id = chatId();
    return {
      mutationFn: (body: DisguiseRequestBody) =>
        apiFetch<DisguiseActionResult>(`/api/v1/chats/${id}?action=disguise`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
      onSuccess: (result: DisguiseActionResult, body: DisguiseRequestBody) => {
        const { impostorOf = [], outfitSkipped = [], mailReleased } = result?.data ?? {};
        toasts.success(DISGUISE_DONE[body.op]);
        if (impostorOf.length > 0) {
          toasts.warning(`An impostor walks among us: the room will take them for ${impostorOf.join(', ')}.`);
        }
        if (outfitSkipped.length > 0) toasts.info(`Not to be found in the wardrobe: ${outfitSkipped.join(', ')}.`);
        const released = typeof mailReleased === 'number' ? mailReleased : mailReleased ? 1 : 0;
        if (released > 0) {
          toasts.info(
            released === 1
              ? 'A letter that was waiting has been delivered.'
              : `${released} letters that were waiting have been delivered.`,
          );
        }
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.disguiseLedger(id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.avatarTimeline(id) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(id) });
        onDone?.();
      },
      onError: (error: unknown) => {
        const message = wearRefusalMessage(error);
        toasts.error(message);
        onRefused?.(message);
      },
    };
  });
}
