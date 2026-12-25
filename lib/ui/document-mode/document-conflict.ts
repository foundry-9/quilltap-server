/**
 * A document changed elsewhere while it held unsaved text: what the person is
 * asked, in both front ends. The rules are `DocumentSaver`'s
 * (`document-saver.ts`). No framework.
 *
 * @module lib/ui/document-mode/document-conflict
 */

/** Which version is kept: the pane's, the store's, or both (the pane's as a copy). */
export type ConflictChoice = 'mine' | 'theirs' | 'both'

export const CONFLICT_TITLE = 'Another hand has been at this document.'

export const CONFLICT_BODY =
  'It was altered elsewhere while your own edits sat unfiled, and the Librarian will file nothing further until you choose. To keep both is to file yours as a copy beside the original.'

/** The buttons, in order. */
export const CONFLICT_CHOICES: readonly { choice: ConflictChoice; label: string }[] = [
  { choice: 'mine', label: 'Keep mine, replace theirs' },
  { choice: 'theirs', label: 'Take theirs, discard mine' },
  { choice: 'both', label: 'Keep both' },
]

/** The pane's save status while the question stands. */
export const CONFLICT_STATUS = 'Changed elsewhere'

/** Toast when a close or rename is held until the person has chosen. */
export const CONFLICT_HELD_MESSAGE =
  'This document was altered elsewhere, so it stays open with your edits intact. Kindly choose which version to keep before going on.'

/** Toast when the choice could not be carried out. */
export const CONFLICT_UNSETTLED_MESSAGE =
  'The Librarian could not settle the matter just now, and your edits are still in the pane. Do try again in a moment.'

/** Toast when both versions are kept. */
export function conflictCopiedMessage(copyPath: string): string {
  return `Your version has been filed as "${copyPath}".`
}

/** Where the person's version is filed beside `filePath`: `notes (my copy).md`, then `notes (my copy 2).md`. */
export function conflictCopyPath(filePath: string, attempt: number): string {
  const [, stem, extension] = /^(.*?[^/])(\.[^./]*)?$/.exec(filePath) ?? ['', filePath, '']
  return `${stem} (my copy${attempt > 1 ? ` ${attempt}` : ''})${extension ?? ''}`
}
