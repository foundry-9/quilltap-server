/**
 * `injectPatchChat(chatId)`: the component-side way to write a chat row. The
 * port of `lib/hooks/use-patch-chat.ts`.
 *
 * Wraps `putChatUpdate` (`lib/chat/patch-chat.ts`) in one mutation: on success
 * it reports (when given a line) and runs `onSaved`; on failure it reports the
 * server's sentence and resolves `false` so the caller can roll its control
 * back. Either way it refreshes every cached read of the chat: the detail,
 * the chat lists (a title or project shows there) and the project the
 * wardrobe folds in (a move changes the project tier).
 *
 * Callers that show a pending value hold it themselves and roll it back on
 * `false`.
 */

import { inject } from '@angular/core';
import { injectMutation, QueryClient } from '@tanstack/angular-query';

import {
  chatUpdateTouches,
  putChatUpdate,
  type ChatPatch,
  type ChatUpdateRequest,
  type PatchChatMessages,
} from '@/lib/chat/patch-chat';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { DataFeedback } from './feedback';
import { readReactive, type Reactive } from './reactive';

export type { ChatPatch, ChatUpdateRequest, PatchChatMessages } from '@/lib/chat/patch-chat';

export interface PatchChatWriter {
  /** Write `{ chat: updates }`. Resolves `true` on success. */
  patch: (updates: ChatPatch, messages: PatchChatMessages) => Promise<boolean>;
  /** Write a whole update request (top-level fields). Resolves `true` on success. */
  update: (request: ChatUpdateRequest, messages: PatchChatMessages) => Promise<boolean>;
  /** Whether a write touching `field` (top-level or under `chat`) is in flight. Reads signals. */
  isSaving: (field: string) => boolean;
}

interface Variables {
  chatId: string;
  request: ChatUpdateRequest;
}

/**
 * Call it in an injection context. `chatId` may be a function that reads a signal.
 * `through` is told of each write as it goes: the Salon's own copy of the chat keeps older reads off it.
 */
export function injectPatchChat(chatId: Reactive<string>, options?: { onSaved?: () => void; through?: (write: Promise<unknown>) => Promise<unknown> }): PatchChatWriter {
  const queryClient = inject(QueryClient);
  const feedback = inject(DataFeedback);
  const onSaved = options?.onSaved;

  const mutation = injectMutation(() => ({
    mutationFn: ({ chatId: id, request }: Variables) => {
      const write = putChatUpdate(id, request);
      return options?.through ? options.through(write) : write;
    },
    onSettled: (_data: unknown, _error: Error | null, { chatId: id }: Variables) => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(id) });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.lists });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.project(id) });
    },
  }));

  const update = async (request: ChatUpdateRequest, messages: PatchChatMessages): Promise<boolean> => {
    // The chat as of the write: a later change of chat must not move the refresh.
    const id = readReactive(chatId);
    try {
      await mutation.mutateAsync({ chatId: id, request });
      if (messages.success) feedback.success(messages.success);
      onSaved?.();
      return true;
    } catch (error) {
      const message = apiErrorMessage(error, messages.failure);
      console.error('[injectPatchChat] chat update failed', {
        chatId: id,
        fields: Object.keys(request.chat ?? request),
        error: message,
      });
      feedback.error(message);
      return false;
    }
  };

  return {
    update,
    patch: (updates, messages) => update({ chat: updates }, messages),
    isSaving: (field) => mutation.isPending() && chatUpdateTouches(mutation.variables()?.request, field),
  };
}
