/**
 * What the message routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. The handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only.
 */

/** `DELETE /api/v1/messages/[id]` when memories came from the message and the caller has not said what to do with them: nothing was deleted. */
export interface MessageDeleteConfirmationResponse {
  requiresConfirmation: true;
  memoryCount: number;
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
}

/** `DELETE /api/v1/messages/[id]`: a confirmation request, or the deletion. */
export type MessageDeleteResponse = MessageDeleteConfirmationResponse | MessageDeletedResponse;
