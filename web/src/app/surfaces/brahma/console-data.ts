/**
 * The Brahma Console's conversations, as the app reads and changes them
 * (`/api/v1/brahma-console`). Kept in the one query cache. The `inject…`
 * functions are called in an injection context, and their arguments are
 * functions that read signals.
 */

import { inject } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { ResolvedConsoleContext } from '@/lib/brahma-console/writing-context.types';
import type { ConsoleAttachmentView } from '@/lib/console-engine/attachment-view.types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { ConsoleContextRef } from '@/lib/schemas/chat.types';

import { RealtimeService } from '../../data/realtime.service';
import { RUN_POLL_MS } from '../../data/stop-turn';

/** The Console's collection route. */
export const BRAHMA_CONSOLE_API = '/api/v1/brahma-console';

/** One past conversation, as the launcher lists it. */
export interface PastConsoleChat {
  id: string;
  title: string;
  messageCount: number;
  consoleConnectionProfileId: string | null;
  consoleMode: 'writing' | null;
  attachmentCount: number;
}

/** A stored message, its attachments resolved. An entry of another kind has no role. */
export interface ConsoleMessage {
  id: string;
  role?: string | null;
  content?: string | null;
  /** DISPLAY ONLY, never fed back to a model. */
  reasoningContent?: string | null;
  systemKind?: string | null;
  attachments?: Array<ConsoleAttachmentView | string> | null;
}

/** What a conversation holds, in one reading. */
export interface ConsoleTranscript {
  messages: ConsoleMessage[];
  /**
   * A reply is being written now, on this page's stream or another's. The
   * server asks before it reads the messages, so when it says no, they are all
   * there. That holds only for the messages of the same reading.
   */
  runOpen: boolean;
}

/** What a conversation is: its engine, its mode and its sources. */
export interface ConsoleChatDetail {
  id: string;
  title: string;
  consoleConnectionProfileId: string | null;
  consoleMode: 'writing' | null;
  context: ResolvedConsoleContext | null;
  contextRefs: ConsoleContextRef[] | null;
}

export interface NewConsoleChat {
  connectionProfileId?: string;
  mode?: 'writing';
  context?: ConsoleContextRef[];
}

/** Where a saved piece went. */
export interface SavedOutput {
  storeName: string;
  path: string;
  address: string;
}

const json = (method: 'POST' | 'PATCH', body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function injectPastConsoleChats(enabled: () => boolean) {
  return injectQuery(() => ({
    queryKey: queryKeys.brahmaConsole.pastChats,
    queryFn: ({ signal }) => apiFetch<{ chats: PastConsoleChat[] }>(BRAHMA_CONSOLE_API, { signal }),
    enabled: enabled(),
  }));
}

/** `gone` hears of a conversation that is no longer there. */
export function injectConsoleMessages(chatId: () => string | null, gone: (chatId: string, error: unknown) => void) {
  const realtime = inject(RealtimeService);
  return injectQuery(() => {
    const id = chatId() ?? '';
    return {
      queryKey: queryKeys.brahmaConsole.messages(id),
      queryFn: async ({ signal }: { signal: AbortSignal }): Promise<ConsoleTranscript> => {
        try {
          const { messages, runOpen } = await apiFetch<Partial<ConsoleTranscript>>(`/api/v1/brahma-console/${id}/messages`, { signal });
          return { messages: messages ?? [], runOpen: runOpen ?? false };
        } catch (error) {
          gone(id, error);
          throw error;
        }
      },
      refetchInterval: (query: { state: { data?: ConsoleTranscript } }) => realtime.refetchInterval(query.state.data?.runOpen ? RUN_POLL_MS : false),
      enabled: id !== '',
    };
  });
}

export function injectConsoleChat(chatId: () => string | null) {
  return injectQuery(() => {
    const id = chatId() ?? '';
    return {
      queryKey: queryKeys.brahmaConsole.chat(id),
      queryFn: async ({ signal }: { signal: AbortSignal }) =>
        (await apiFetch<{ chat: ConsoleChatDetail }>(`/api/v1/brahma-console/${id}`, { signal })).chat,
      enabled: id !== '',
    };
  });
}

export const createConsoleChat = async (wanted: NewConsoleChat): Promise<string> =>
  (await apiFetch<{ chat: { id: string } }>(BRAHMA_CONSOLE_API, json('POST', wanted))).chat.id;

export const deleteConsoleChat = (chatId: string): Promise<unknown> => apiFetch(`/api/v1/brahma-console/${chatId}`, { method: 'DELETE' });

export const setConsoleModel = (chatId: string, connectionProfileId: string): Promise<unknown> =>
  apiFetch(`/api/v1/brahma-console/${chatId}?action=set-model`, json('PATCH', { connectionProfileId }));

export const setConsoleContext = (chatId: string, context: ConsoleContextRef[]): Promise<Pick<ConsoleChatDetail, 'context' | 'contextRefs'>> =>
  apiFetch(`/api/v1/brahma-console/${chatId}?action=set-context`, json('PATCH', { context }));

/** File a piece in a store. The server reads its text from the stored message. */
export const saveConsoleOutput = (
  chatId: string,
  wanted: { messageId: string; mountPointId: string; folderPath: string; filename: string; onConflict: 'fail' | 'overwrite' },
): Promise<SavedOutput> => apiFetch(`/api/v1/brahma-console/${chatId}?action=save-output`, json('POST', wanted));
