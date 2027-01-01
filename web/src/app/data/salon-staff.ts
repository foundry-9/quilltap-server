/**
 * What the Salon asks the server about the Staff's business (5.0 port, lane
 * L5): notes to the cast, letters, announcements, whispers, turns carried by
 * the Courier, the Storyteller's round and the rolls Pascal holds.
 */

import type { InterventionDecisionInput, InterventionOverrides } from '@/lib/pascal/intervention/overrides';
import type { InterventionHoldView, InterventionPreview } from '@/lib/pascal/intervention/view';
import { apiFetch } from '@/lib/query/fetcher';
import type { StorytellerBid } from '@/lib/schemas/storyteller.types';
import { postChatAction } from '@/lib/ui/salon/chat-actions';
import type { StorytellerRoundResponse } from '@/lib/ui/salon/storyteller-board';

import { readFrameStream } from './frame-stream';

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

// --- announcements ---------------------------------------------------------------

/** Who an announcement is signed by. */
export type AnnouncementSender =
  | { kind: 'staff'; staffId: string }
  | { kind: 'character'; characterId: string }
  | { kind: 'custom'; displayName: string }
  | { kind: 'fact' };

export function postAnnouncement(
  chatId: string,
  body: { contentMarkdown: string; sender: AnnouncementSender; targetParticipantIds: string[] | null },
): Promise<unknown> {
  return apiFetch(`/api/v1/chats/${chatId}?action=announcement`, json(body));
}

/** Have a character say it in their own words; answers with the proposal, which nothing has posted. */
export async function previewAnnouncement(
  chatId: string,
  body: {
    seedMarkdown: string;
    characterId: string;
    connectionProfileId: string;
    systemPromptId?: string;
    targetParticipantIds: string[] | null;
  },
): Promise<string> {
  const data = await apiFetch<{ proposedMarkdown?: string }>(`/api/v1/chats/${chatId}?action=announcement-preview`, json(body));
  return String(data.proposedMarkdown || '').trim();
}

// --- informs -----------------------------------------------------------------------

/** One Inform still in force. */
export interface PendingInformBatch {
  batchId: string;
  contentMarkdown: string;
  createdAt: string;
  recordMessageId: string | null;
  /** Delivered every turn in this chat until withdrawn. */
  permanent?: boolean;
  /** The seats still waiting for it (every one it is for, when it stands). */
  pendingParticipantIds: string[];
}

export function readInforms(chatId: string, signal: AbortSignal): Promise<{ batches: PendingInformBatch[] }> {
  return apiFetch(`/api/v1/chats/${chatId}?action=informs`, { signal });
}

export function postInform(
  chatId: string,
  body: { contentMarkdown: string; targetParticipantIds: string[] | null; permanent: boolean },
): Promise<unknown> {
  return apiFetch(`/api/v1/chats/${chatId}?action=inform`, json(body));
}

export function cancelInform(chatId: string, batchId: string): Promise<{ removed: number; recordDeleted: boolean }> {
  return apiFetch(`/api/v1/chats/${chatId}?action=cancel-inform`, json({ batchId }));
}

// --- letters -------------------------------------------------------------------------

export interface MailboxLetter {
  path: string;
  from: string;
  sentAt: string;
  /** Set when the letter was addressed to a disguise the character wears. */
  forDisguiseName?: string | null;
}

export function readMailbox(chatId: string, characterId: string, signal: AbortSignal): Promise<{ letters: MailboxLetter[] }> {
  return apiFetch(`/api/v1/chats/${chatId}?action=mailbox&characterId=${encodeURIComponent(characterId)}`, { signal });
}

export function sendMail(
  chatId: string,
  letter: {
    fromCharacterId: string;
    toCharacterId?: string;
    toDisguiseId?: string;
    bodyMarkdown: string;
    inReplyToPath: string | null;
  },
): Promise<unknown> {
  return apiFetch(`/api/v1/chats/${chatId}?action=send-mail`, json(letter));
}

// --- whispers ------------------------------------------------------------------------

/**
 * Whisper to one seat. Resolves once the server has taken it, with a promise
 * of the reply's end: null when it came, or why it did not. The words
 * themselves are read with the chat, not from the stream.
 */
export async function postWhisper(
  chatId: string,
  body: { content: string; targetParticipantIds: string[]; speakingAsParticipantId?: string },
): Promise<{ replied: Promise<{ reason: string } | null> }> {
  const response = await fetch(`/api/v1/chats/${chatId}/messages`, json(body));
  if (!response.ok) throw new Error('Failed to send whisper');
  const listen = async () => {
    let failed: { reason: string } | null = null;
    try {
      // Read to its end even so: a later character may still be answering.
      await readFrameStream(response, (frame) => {
        if (frame.kind === 'error') failed ??= { reason: frame.details ? `${frame.message}: ${frame.details}` : frame.message };
      });
    } catch {
      // A stream cut short here says nothing of the reply, which the server may yet finish.
    }
    return failed;
  };
  return { replied: listen() };
}

// --- the Courier -----------------------------------------------------------------------

/** Hand in the reply. `cutAt` names the other character at whose line the server ended it; null when it was kept whole. */
export function resolveCourierTurn(chatId: string, messageId: string, replyContent: string): Promise<{ cutAt: string | null }> {
  return apiFetch(`/api/v1/chats/${chatId}/messages/${messageId}?action=resolve-external-turn`, json({ replyContent }));
}

export function cancelCourierTurn(chatId: string, messageId: string): Promise<unknown> {
  return apiFetch(`/api/v1/chats/${chatId}/messages/${messageId}?action=cancel-external-turn`, { method: 'POST' });
}

// --- the Concierge -----------------------------------------------------------------------

/** Have a refused picture painted again at the uncensored desk. */
export function retryPictureUncensored(chatId: string, toolMessageId: string): Promise<unknown> {
  return postChatAction(chatId, 'retry-image-uncensored', { toolMessageId });
}

// --- the Storyteller -------------------------------------------------------------------

export function readStorytellerRound(chatId: string, signal: AbortSignal): Promise<StorytellerRoundResponse> {
  return apiFetch(`/api/v1/chats/${chatId}?action=storyteller-round`, { signal });
}

/** Ask a seat that was kept quiet, or whose call failed, for a bid after all. */
export function askForBid(chatId: string, roundId: string, participantId: string): Promise<{ bid: StorytellerBid }> {
  return apiFetch(`/api/v1/chats/${chatId}?action=storyteller-ask`, json({ roundId, participantId }));
}

export function letRoundLie(chatId: string, roundId: string): Promise<{ closed: boolean }> {
  return apiFetch(`/api/v1/chats/${chatId}?action=storyteller-lie`, json({ roundId }));
}

// --- the rolls Pascal holds -----------------------------------------------------------------

export function readHeldRolls(chatId: string, signal: AbortSignal): Promise<{ holds: InterventionHoldView[] }> {
  return apiFetch(`/api/v1/chats/${chatId}/custom-tools?action=interventions`, { signal });
}

export function previewHeldRoll(chatId: string, id: string, overrides: InterventionOverrides): Promise<{ preview: InterventionPreview }> {
  return apiFetch(`/api/v1/chats/${chatId}/custom-tools?action=intervention-preview`, json({ id, overrides }));
}

export function reaskHeldRoll(
  chatId: string,
  id: string,
  overrides: InterventionOverrides,
): Promise<{ preview: InterventionPreview; consults: InterventionHoldView['consults'] }> {
  return apiFetch(`/api/v1/chats/${chatId}/custom-tools?action=intervention-reask`, json({ id, overrides }));
}

export function resolveHeldRoll(chatId: string, id: string, decision: InterventionDecisionInput): Promise<unknown> {
  return apiFetch(`/api/v1/chats/${chatId}/custom-tools?action=intervention-resolve`, json({ id, decision }));
}
