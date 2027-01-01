/**
 * The Librarian's notes about a character's vault that carry no audience.
 *
 * A note about a document in a character's vault goes only to the characters who
 * can read that vault, and says so in its targets (`vaultNoteAudience`,
 * `lib/services/librarian-notifications/vault-audience.ts`), also when that is
 * everyone. Before 5.1 it was posted to the whole room, a new file's full text
 * included, and such rows still arrive with an old chat, a restore or an import.
 * So a note that names a vault and has no targets is an old one, and the
 * visibility filter keeps it from every seat: the row does not say whose the
 * vault was, and the owner has the results of its own tools.
 *
 * Pure: no logger, no repositories.
 *
 * @module chat/vault-notes
 */

/** What the visibility filter knows of a row. */
interface NoteRow {
  content?: string | null
  systemSender?: string | null
  systemKind?: string | null
  targetParticipantIds?: string[] | null
}

/**
 * Notes that are for everyone whatever store they name: a file the operator
 * attached to the chat to show it, an upload, what the operator had the Librarian
 * announce, and notes about no document. And a note that something was not saved
 * (`edit-refused`): it quotes no text, and the room may have read that it was done.
 */
const ROOM_KINDS: ReadonlySet<string> = new Set(['attached', 'uploaded', 'summary', 'history-filed', 'scene-closed', 'announcement', 'edit-refused'])

/** A vault's name where a note prints a store: in quotes, or as the authority of an address. */
const NAMES_A_VAULT = /"[^"\n]* Character Vault(?: \(\d+\))*"|qtap:\/\/[^/\s]*%20Character%20Vault(?:%20(?:\(|%28)\d+(?:\)|%29))*\/|\bin a character's vault\b/i

/** Whether a stored row is a note about a character's vault that was posted to everyone. */
export function isUnmarkedVaultNote(row: NoteRow): boolean {
  if (row.systemSender !== 'librarian') return false
  if (row.targetParticipantIds && row.targetParticipantIds.length > 0) return false
  if (row.systemKind && ROOM_KINDS.has(row.systemKind)) return false
  // The note's own sentence. What follows the blank line is the document's text,
  // which may mention a vault without being in one.
  const sentence = (row.content ?? '').split('\n\n', 1)[0]
  return NAMES_A_VAULT.test(sentence)
}
