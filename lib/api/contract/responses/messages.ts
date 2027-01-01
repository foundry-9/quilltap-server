/**
 * What the message routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. The handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only.
 */

import type { EditedMessageMemorySourceKind } from '@/lib/schemas/message-edit-impact.types';
import type { MemoryCascadeAction } from '@/lib/schemas/settings.types';

/**
 * `DELETE /api/v1/messages/[id]` when the person has to say first what becomes of
 * the memories: nothing was deleted. `POST …?action=swipe` and `?action=retry-uncensored`
 * answer it too, as JSON where a stream would be: nothing was generated.
 */
export interface MessageDeleteConfirmationResponse {
  requiresConfirmation: true;
  /** The memories of the whole turn the message is in, without those that stay whatever is chosen. */
  memoryCount: number;
  /** How many of them are tied to other messages of the turn, not to this one (or its swipe group). */
  memoryCountBeyondLine: number;
  /** The saved choice that is not followed without asking, since it was saved before people were told that it covers the whole turn; null when there is none, or when the person was asked and is asked again. */
  savedAction: MemoryCascadeAction | null;
  /** What formed them: the turn, a Carina answer or an established fact (`memorySubject` puts it in words). */
  memorySource: EditedMessageMemorySourceKind | null;
  /** Whether anything of the turn would be left to read again; false, `REGENERATE_MEMORIES` only removes. Always true for a regenerate. */
  rereadable: boolean;
  /** The message, or every message of its swipe group. */
  messageIds: string[];
  isSwipeGroup: boolean;
}

/** `DELETE /api/v1/messages/[id]` when the message (or its swipe group) was deleted. */
export interface MessageDeletedResponse {
  /** Never set on this answer; lets a reader test `requiresConfirmation` on either. */
  requiresConfirmation?: never;
  success: true;
  memoriesDeleted: number;
  /** The job that reads the rest of the turn again; null when there is none. */
  memoryJobId: string | null;
  /** The message is gone, but memories that were to go with it could not be removed; some or all may still be there. */
  memoryDeleteFailed: boolean;
  /** The message is gone, a reread of its turn was asked for, and none is coming. With `memoriesDeleted` 0 the old memories are still there. */
  memoryRegenerateFailed: boolean;
}

/** `DELETE /api/v1/messages/[id]`: a confirmation request, or the deletion. */
export type MessageDeleteResponse = MessageDeleteConfirmationResponse | MessageDeletedResponse;
