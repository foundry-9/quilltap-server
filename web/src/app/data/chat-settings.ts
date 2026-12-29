/**
 * The chat-settings row (`/api/v1/settings/chat`): its one reader and its one
 * writer. The row's type, its request and its cache read are
 * `lib/settings/chat-settings-row.ts`.
 *
 * Every settings card and every view that reads a field off the row goes
 * through here. A save:
 *
 *   1. lays the patch over the cached row at once (optimistic), inside nested
 *      objects too, so every reader of `queryKeys.settings.chat` shows it
 *      without waiting;
 *   2. on success, writes the server's row into the cache. The save also comes
 *      back as a `settings` realtime hint, as another window's does, and the
 *      row is read again then; a read caught in flight by a save's answer is
 *      started afresh, for it may predate the save;
 *   3. on failure, rolls the cached row back, re-reads it, and reports the
 *      server's sentence through {@link DataFeedback}; a failed save is never
 *      console-only.
 *
 * Send only the fields that changed, inside a nested object too: the route lays
 * them over what is stored. Never send an object made from the cached row, which
 * may be older than another window's change (S2.P25, L366).
 */

import { inject, type Signal } from '@angular/core';
import { injectMutation, injectQuery, QueryClient } from '@tanstack/angular-query';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  CHAT_SETTINGS_SAVE_FAILURE,
  CHAT_SETTINGS_URL,
  laySettingsOver,
  putChatSettings,
  readChatSettings,
  type ChatSettings,
  type ChatSettingsPatch,
} from '@/lib/settings/chat-settings-row';

import { DataFeedback } from './feedback';
import { readReactive, type Reactive } from './reactive';

export { putChatSettings, readChatSettings } from '@/lib/settings/chat-settings-row';
export type { ChatSettings, ChatSettingsPatch } from '@/lib/settings/chat-settings-row';

/**
 * The row, as a query. `select` is passed straight to TanStack's `select`;
 * `options.enabled` gates the fetch (a dialog that needs the row only while
 * open). A query at the app root passes `enabled: ready()`.
 */
export function injectChatSettings<T = ChatSettings>(
  select?: (settings: ChatSettings) => T,
  options?: Reactive<{ enabled?: boolean } | undefined>,
) {
  return injectQuery(() => ({
    queryKey: queryKeys.settings.chat,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<ChatSettings>(CHAT_SETTINGS_URL, { signal }),
    select,
    enabled: readReactive(options)?.enabled,
  }));
}

export interface ChatSettingsSaveOptions {
  /** The report's fallback when the server gives no sentence of its own. */
  failure?: string;
  /** Beneath a nested object the cached row does not hold, so that readers of the row are never shown part of one. */
  defaults?: ChatSettingsPatch;
}

interface Variables {
  patch: ChatSettingsPatch;
  failure: string;
  defaults?: ChatSettingsPatch;
}

export interface ChatSettingsWriter {
  /** Save `patch`. Resolves `true` on success; a failure is already reported and rolled back. */
  save: (patch: ChatSettingsPatch, options?: ChatSettingsSaveOptions) => Promise<boolean>;
  saving: Signal<boolean>;
  error: Signal<Error | null>;
}

/** The one writer of the chat-settings row. Call it in an injection context. */
export function injectChatSettingsMutation(options?: {
  onSaved?: (settings: ChatSettings) => void;
}): ChatSettingsWriter {
  const queryClient = inject(QueryClient);
  const feedback = inject(DataFeedback);
  const onSaved = options?.onSaved;

  const mutation = injectMutation(() => ({
    mutationFn: ({ patch }: Variables) => putChatSettings(patch),
    onMutate: async ({ patch, defaults }: Variables) => {
      await queryClient.cancelQueries({ queryKey: queryKeys.settings.chat });
      const previous = readChatSettings(queryClient);
      if (previous) {
        const whole = defaults ? (laySettingsOver<object>(defaults, previous) as ChatSettings) : previous;
        queryClient.setQueryData<ChatSettings>(queryKeys.settings.chat, laySettingsOver<ChatSettings>(whole, patch));
      }
      return { previous };
    },
    onError: (error: Error, { patch, failure }: Variables, context: { previous?: ChatSettings } | undefined) => {
      if (context?.previous) {
        queryClient.setQueryData(queryKeys.settings.chat, context.previous);
      }
      // Another save may have landed meanwhile; the server's row is the truth.
      void queryClient.invalidateQueries({ queryKey: queryKeys.settings.chat });
      const message = apiErrorMessage(error, failure);
      console.error('[injectChatSettingsMutation] settings save failed', { keys: Object.keys(patch), error: message });
      feedback.error(message);
    },
    onSuccess: async (settings: ChatSettings) => {
      const key = { queryKey: queryKeys.settings.chat };
      const reading = queryClient.isFetching(key) > 0;
      if (reading) await queryClient.cancelQueries(key);
      queryClient.setQueryData(queryKeys.settings.chat, settings);
      if (reading) void queryClient.invalidateQueries(key);
      onSaved?.(settings);
    },
  }));

  return {
    save: async (patch, saveOptions) => {
      try {
        await mutation.mutateAsync({
          patch,
          failure: saveOptions?.failure ?? CHAT_SETTINGS_SAVE_FAILURE,
          defaults: saveOptions?.defaults,
        });
        return true;
      } catch {
        return false;
      }
    },
    saving: mutation.isPending,
    error: mutation.error,
  };
}
