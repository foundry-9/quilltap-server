/**
 * What the Help dialog reads and asks of the server. The `inject…` functions
 * are called in an injection context; an argument that is a function reads
 * signals.
 */

import { injectQuery } from '@tanstack/angular-query';

import type { ChatListResponse } from '@/lib/api/contract/responses/chats';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

export interface HelpCharacter {
  id: string;
  name: string;
  avatarUrl: string | null;
  hasToolCapableProfile: boolean;
}

export interface PastHelpChat {
  id: string;
  title: string;
  messageCount: number;
}

export interface HelpMessage {
  id: string;
  role: string;
  content: string;
  participantId?: string | null;
}

/** Who answers, as the bubbles show them. */
export interface HelpSpeaker {
  name: string;
  avatarUrl: string | null;
}

/** A participant as either route sends one: with its character nested, or flat. */
export interface HelpParticipant {
  id: string;
  characterId?: string | null;
  name?: string | null;
  avatarUrl?: string | null;
  character?: { id: string; name: string; avatarUrl?: string | null } | null;
}

export interface HelpDocument {
  /** The file name in `help/` without `.md`: the page's public identity. */
  slug: string;
  title: string;
  url: string;
}

const CHATS = '/api/v1/help-chats';
const DOCS = '/api/v1/help-docs';

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export function injectHelpCharacters() {
  return injectQuery(() => ({
    queryKey: queryKeys.helpChat.eligibility,
    queryFn: ({ signal }) => apiFetch<{ characters: HelpCharacter[] }>('/api/v1/help-chats?action=eligibility', { signal }),
  }));
}

export function injectPastHelpChats(enabled: () => boolean) {
  return injectQuery(() => ({
    queryKey: queryKeys.helpChat.pastChats,
    queryFn: ({ signal }) => apiFetch<{ chats: PastHelpChat[] }>(CHATS, { signal }),
    enabled: enabled(),
  }));
}

export function injectHelpIndex() {
  return injectQuery(() => ({
    queryKey: queryKeys.helpDocs.index,
    queryFn: ({ signal }) => apiFetch<{ documents?: HelpDocument[] }>(DOCS, { signal }),
  }));
}

export function injectHelpChatCount() {
  return injectQuery(() => ({
    queryKey: queryKeys.helpDocs.chatCount,
    queryFn: ({ signal }) => apiFetch<{ count?: number | null }>('/api/v1/help-docs?action=chat-count', { signal }),
  }));
}

export function injectHelpTextSearch(query: () => string) {
  return injectQuery(() => {
    const asked = query();
    return {
      queryKey: queryKeys.helpDocs.search(asked),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ matches?: Array<{ slug: string; snippet?: string | null }> }>(
          `/api/v1/help-docs?action=search&q=${encodeURIComponent(asked)}`,
          { signal },
        ),
      enabled: asked.length >= 2,
    };
  });
}

export function injectHelpDocument(slug: () => string) {
  return injectQuery(() => {
    const asked = slug();
    return {
      queryKey: queryKeys.helpDocs.doc(asked),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<{ document: { content: string; title: string } }>(`/api/v1/help-docs/${encodeURIComponent(asked)}`, { signal }),
    };
  });
}

/** Every chat, for a help link that names a chat without saying which. */
export function injectChatChoices(enabled: () => boolean) {
  return injectQuery(() => ({
    queryKey: queryKeys.helpChat.entity('/api/v1/chats'),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<ChatListResponse>('/api/v1/chats', { signal }),
    select: (data: ChatListResponse) => data.chats ?? [],
    enabled: enabled(),
  }));
}

export async function createHelpChat(characterIds: string[], pageUrl: string): Promise<{ id: string; participants: HelpParticipant[] }> {
  const { chat } = await apiFetch<{ chat?: { id?: string; participants?: HelpParticipant[] } }>(CHATS, json('POST', { characterIds, pageUrl }));
  if (!chat?.id) throw new Error('Could not start the conversation. Please try again.');
  return { id: chat.id, participants: chat.participants ?? [] };
}

/** What a conversation holds, and whether a reply is being written in it now. */
export interface HelpTranscript {
  messages: HelpMessage[];
  runOpen: boolean;
}

/** The conversation's lines. The route sends every event of the chat; one with no speaker (a summary, a record of tokens) is not a line. */
export async function fetchHelpMessages(chatId: string): Promise<HelpTranscript> {
  const { messages, runOpen } = await apiFetch<{ messages?: Array<Partial<HelpMessage>>; runOpen?: boolean }>(`/api/v1/help-chats/${chatId}/messages`);
  return {
    messages: (messages ?? []).filter((event): event is HelpMessage => typeof event.role === 'string' && typeof event.content === 'string'),
    runOpen: runOpen ?? false,
  };
}

export async function fetchHelpParticipants(chatId: string): Promise<HelpParticipant[]> {
  return (await apiFetch<{ chat?: { participants?: HelpParticipant[] } }>(`/api/v1/help-chats/${chatId}`)).chat?.participants ?? [];
}

export async function deleteHelpChat(chatId: string): Promise<void> {
  await apiFetch(`/api/v1/help-chats/${chatId}`, { method: 'DELETE' });
}

/** Tell a conversation which page its reader is on now. */
export async function updateHelpChatPage(chatId: string, pageUrl: string): Promise<void> {
  await apiFetch(`/api/v1/help-chats/${chatId}?action=update-context`, json('PATCH', { pageUrl }));
}
