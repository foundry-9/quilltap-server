/**
 * The requests the Salon makes for a chat's transcript and its turns. The
 * streaming ones hand back the raw `Response`: a turn's stream is read by
 * `readTurnStreamWith` (`lib/ui/salon/read-turn-stream.ts`), never cached and
 * never a query.
 */

import type { ChatMemoryCountResponse } from '@/lib/api/contract/responses/memories';
import type { MessageDeleteConfirmationResponse, MessageDeleteResponse } from '@/lib/api/contract/responses/messages';
import { ApiFetchError, apiFetch } from '@/lib/query/fetcher';
import type { MessageEditImpact } from '@/lib/schemas/message-edit-impact.types';
import type { MemoryCascadeAction } from '@/lib/schemas/settings.types';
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
  if (!res.ok) throw new ApiFetchError('Failed to fetch chat', res.status);
  return ((await res.json()) as { chat: Chat }).chat;
}

/** What `?action=transcript` answers. */
export interface TranscriptRead {
  unchanged?: boolean;
  version?: number;
  /** A reply is being written now, on this page's stream or another's. */
  runOpen?: boolean;
  /** The chat's title, in the "unchanged" answer too: a retitle alone adds no line. */
  title?: string;
  messages?: Message[];
  offSceneCharacters?: Chat['offSceneCharacters'];
}

/** The conditional re-read of a transcript; `'gone'` when there is no such chat, null when the server refused for another reason. */
export async function readTranscript(chatId: string, knownVersion: number | null): Promise<TranscriptRead | 'gone' | null> {
  const known = knownVersion === null ? '' : `&knownVersion=${knownVersion}`;
  const res = await fetch(`/api/v1/messages?chatId=${encodeURIComponent(chatId)}&action=transcript${known}`, {
    cache: 'no-store',
  });
  if (res.status === 404) return 'gone';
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

/**
 * What a person said of the memories of a line they delete or regenerate: a
 * choice `saved` earlier, or their answer to the question, with the number of
 * other lines' memories they were shown (`warnedOf`).
 */
export type LineMemoryAnswer = { saved?: MemoryCascadeAction } | { answer: MemoryCascadeAction; warnedOf?: number };

/** The query fields that say so, each with its `&`. */
function memoryFields(said: LineMemoryAnswer): string {
  if (!('answer' in said)) return said.saved ? `&memoryAction=${said.saved}` : '';
  return `&memoryAction=${said.answer}&skipConfirmation=true${said.warnedOf === undefined ? '' : `&warnedOf=${said.warnedOf}`}`;
}

/** What a re-roll answers: the question about the turn's memories, with nothing generated yet, or the response to read. */
export type SwipeAnswer = { question: MessageDeleteConfirmationResponse } | { question: null; res: Response };

/** Re-roll a line (`url` for the Concierge's desk), narrated as a stream. The server asks about the memories first when it must. */
export async function postSwipe(messageId: string, url: string | undefined, said: LineMemoryAnswer): Promise<SwipeAnswer> {
  const res = await fetch(`${url ?? `/api/v1/messages/${messageId}?action=swipe&stream=1`}${memoryFields(said)}`, { method: 'POST' });
  if (!res.ok || !res.headers.get('content-type')?.includes('application/json')) return { question: null, res };
  return { question: (await res.json()) as MessageDeleteConfirmationResponse };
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

/**
 * Delete a line, by the choice `saved` for its memories if there is one. The
 * server decides whether the person must be asked first, and answers with the
 * question then.
 */
export async function askDeleteMessage(
  messageId: string,
  saved?: MemoryCascadeAction,
): Promise<{ ok: boolean; result: MessageDeleteResponse }> {
  const res = await fetch(`/api/v1/messages/${messageId}${saved ? `?memoryAction=${saved}` : ''}`, { method: 'DELETE' });
  return { ok: res.ok, result: (await res.json()) as MessageDeleteResponse };
}

/**
 * Delete a line, its memories dealt with as `memoryAction` says: the person was
 * asked. `warnedOf` is the number of other lines' memories they were shown; the
 * server answers with a new question when there are more by now.
 */
export async function deleteMessageWithMemories(
  messageId: string,
  memoryAction: MemoryCascadeAction,
  warnedOf?: number,
): Promise<MessageDeleteResponse> {
  const shown = warnedOf === undefined ? '' : `&warnedOf=${warnedOf}`;
  const res = await fetch(`/api/v1/messages/${messageId}?memoryAction=${memoryAction}&skipConfirmation=true${shown}`, {
    method: 'DELETE',
  });
  if (!res.ok) throw new Error('Failed to delete message');
  return (await res.json()) as MessageDeleteResponse;
}
