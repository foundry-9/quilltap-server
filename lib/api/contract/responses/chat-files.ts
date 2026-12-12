/**
 * What the chat-file routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. The handler builds its
 * body as the type named here.
 *
 * Data layer: types only.
 */

/** `DELETE /api/v1/chat-files/[id]`. */
export interface ChatFileDeletedResponse {
  success: true;
}
