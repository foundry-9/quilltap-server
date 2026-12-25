/**
 * A console message's attachment as the messages route answers with it, as a
 * type only (`./attachments.ts` resolves it; both consoles' panels draw it).
 *
 * @module lib/console-engine/attachment-view.types
 */

/** One message attachment resolved for rendering. */
export interface ConsoleAttachmentView {
  id: string
  filename: string
  mimeType: string
  isImage: boolean
  /** Path inside its store (null when missing). */
  path: string | null
  /** The store the link now lives in (null when missing). */
  mountPointId: string | null
  /** True when the link no longer exists. */
  missing: boolean
}
