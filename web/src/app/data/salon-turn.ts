/**
 * The requests the Salon makes for a chat's transcript and its turns. The
 * streaming ones hand back the raw `Response`: a turn's stream is read by
 * `readTurnStreamWith` (`lib/ui/salon/read-turn-stream.ts`), never cached and
 * never a query (the TanStack Query boundary in `useSSEStreaming.ts`).
 */

import type { ChatMemoryCountResponse } from '@/lib/api/contract/responses/memories';
import type { MessageDeletedResponse, MessageDeleteResponse } from '@/lib/api/contract/responses/messages';
import { apiFetch } from '@/lib/query/fetcher';
import type { MessageEditImpact } from '@/lib/schemas/message-edit-impact.types';
import type { StorytellerOrder } from '@/lib/schemas/storyteller.types';
import type { Chat, Message } from '@/lib/ui/salon/types';

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

/** Read a chat: housekeeping first, so what it announces is in the read. A failed visit never blocks it. */
export async function readSalonChat(chatId: string): Promise<Chat> {
  await fetch(`/api/v1/chats/${chatId}?action=visit`, { method: 'POST' }).catch(() => undefined);
  const res = await fetch(`/api/v1/chats/${chatId}`, { cache: 'no-store' });
  if (!res.ok) throw new Error('Failed to fetch chat');
  return ((await res.json()) as { chat: Chat }).chat;
}

/** What `?action=transcript` answers. */
export interface TranscriptRead {
  unchanged?: boolean;
  version?: number;
  messages?: Message[];
  offSceneCharacters?: Chat['offSceneCharacters'];
}

/** The conditional re-read of a transcript; null when the server refused. */
export async function readTranscript(chatId: string, knownVersion: number | null): Promise<TranscriptRead | null> {
  const known = knownVersion === null ? '' : `&knownVersion=${knownVersion}`;
  const res = await fetch(`/api/v1/messages?chatId=${encodeURIComponent(chatId)}&action=transcript${known}`, {
    cache: 'no-store',
  });
  return res.ok ? ((await res.json()) as TranscriptRead) : null;
}

export async function readChatMemoryCount(chatId: string): Promise<number> {
  const data = await apiFetch<ChatMemoryCountResponse>(`/api/v1/memories?chatId=${chatId}`, { cache: 'no-store' });
  return data.memoryCount || 0;
}

/** Post a line, or ask a seat to speak (`continueMode`): the turn streams back. */
export function postTurn(chatId: string, body: Record<string, unknown>, signal: AbortSignal): Promise<Response> {
  return fetch(`/api/v1/messages?chatId=${chatId}`, { ...json(body), signal });
}

/** Open a chat that was cast but not yet opened: the opening streams back. */
export function postOpening(chatId: string, speakingAsParticipantId: string | undefined, signal: AbortSignal): Promise<Response> {
  return fetch(`/api/v1/chats/${chatId}/messages`, {
    ...json({ continueMode: true, opening: true, speakingAsParticipantId }),
    signal,
  });
}

/** Bring a character into a chat. Asked to narrate it, the server answers with a stream of the arrival. */
export function postArrival(chatId: string, arrival: Record<string, unknown>): Promise<Response> {
  return fetch(`/api/v1/chats/${chatId}?action=add-participant`, json(arrival));
}

/** Run the operator's selection for an open Storyteller round. */
export function postStorytellerRun(
  chatId: string,
  selection: { roundId: string; participantIds: string[]; order: StorytellerOrder; keepOrder: boolean },
  signal: AbortSignal,
): Promise<Response> {
  return fetch(`/api/v1/chats/${chatId}?action=storyteller-run`, { ...json(selection), signal });
}

/** Re-roll a line (`url` for the Concierge's desk), narrated as a stream. */
export function postSwipe(messageId: string, url?: string): Promise<Response> {
  return fetch(url ?? `/api/v1/messages/${messageId}?action=swipe&stream=1`, { method: 'POST' });
}

/** Ask the server to stop the turn. Says whether it had one to stop; throws when it could not be told. */
export async function requestStopTurn(chatId: string): Promise<boolean> {
  const res = await fetch(`/api/v1/chats/${chatId}?action=stop-turn`, { method: 'POST' });
  if (!res.ok) return false;
  return (((await res.json()) as { stopped?: number }).stopped ?? 0) > 0;
}

export async function requestRaiseHand(chatId: string, raised: boolean): Promise<{ active?: boolean }> {
  const res = await fetch(`/api/v1/chats/${chatId}?action=raise-hand`, json({ raised }));
  if (!res.ok) throw new Error(res.statusText || 'Request failed');
  return (await res.json()) as { active?: boolean };
}

export async function readEditImpact(messageId: string): Promise<MessageEditImpact> {
  return (await apiFetch<{ impact: MessageEditImpact }>(`/api/v1/messages/${messageId}?action=edit-impact`)).impact;
}

/** What saving an edited line answers with. */
export interface SavedMessageEdit {
  message?: { content?: string };
  memoryRegenerateFailed?: boolean;
  memoryJobId?: string | null;
  memoriesRetired?: number;
}

export async function saveMessageEdit(
  messageId: string,
  edit: { content: string; regenerateMemories: boolean },
): Promise<SavedMessageEdit> {
  const res = await fetch(`/api/v1/messages/${messageId}`, { ...json(edit), method: 'PUT' });
  if (!res.ok) throw new Error('Failed to update message');
  return (await res.json()) as SavedMessageEdit;
}

/** Delete a line. The server answers with a question instead when memories hang on it. */
export async function askDeleteMessage(messageId: string): Promise<{ ok: boolean; result: MessageDeleteResponse }> {
  const res = await fetch(`/api/v1/messages/${messageId}`, { method: 'DELETE' });
  return { ok: res.ok, result: (await res.json()) as MessageDeleteResponse };
}

/** Delete a line, its memories dealt with as `memoryAction` says; the server never asks. */
export async function deleteMessageWithMemories(messageId: string, memoryAction: string): Promise<MessageDeletedResponse> {
  const res = await fetch(`/api/v1/messages/${messageId}?memoryAction=${memoryAction}&skipConfirmation=true`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete message');
  return (await res.json()) as MessageDeletedResponse;
}
