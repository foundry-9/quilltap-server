/**
 * Whether what is being written drew on a file that is closed to embedding.
 *
 * A file's `embed: false` keeps its text from the embedding provider. A character may
 * still read the file, and then the lines it writes may repeat it. So a line written
 * after such a read carries a mark (`drewOnClosedFile` on the message), and a marked line
 * is left out of embedded chat text and out of memory extraction
 * (`isLeftOutOfRoomText`, `lib/schemas/chat.types.ts`).
 *
 * - **{@link whileWritingLines}** opens a scope around the work that makes lines: one
 *   character's reply, a console's answer, a tool that the operator runs by hand.
 * - **{@link noteClosedFileText}** says, inside it, that text of a closed file was given
 *   out. Callers do not decide that themselves: `noteFileText`
 *   (`lib/mount-index/closed-file-text.ts`) asks whether the file is closed.
 * - **{@link withClosedFileMark}** is what the one write of a line asks
 *   (`ChatsRepository.addMessage`, and the job child's buffer in its place), so that every
 *   line written from then on in the scope is marked, whoever writes it.
 *
 * The scope is the work and not a chat or a table, so it is the same in the job child,
 * where a line is only buffered and cannot be read back. What an earlier run of the same
 * turn read is taken from its stored lines (`turnDrewOnClosedFile`,
 * `lib/services/chat-message/turn-transcript.ts`).
 *
 * @module process/closed-file-text
 */

import { AsyncLocalStorage } from 'node:async_hooks';
import { processSingleton } from '@/lib/utils/process-singleton';

interface LinesBeingWritten {
  drewOnClosedFile: boolean;
}

const scopes = processSingleton('process.closedFileText', () => new AsyncLocalStorage<LinesBeingWritten>());

/** Run `work`, which writes lines of its own: nothing that was read before it, in another scope, marks them. */
export function whileWritingLines<T>(work: () => Promise<T>): Promise<T> {
  return scopes.run({ drewOnClosedFile: false }, work);
}

/**
 * For work that another request does for the lines being written here (the operator's
 * Re-ask of a held custom-tool run): what that work reads marks these lines.
 */
export function scopeOfTheseLines(): <T>(work: () => Promise<T>) => Promise<T> {
  const scope = scopes.getStore();
  return (work) => (scope ? scopes.run(scope, work) : work());
}

/** Whether lines are being written, so that it matters which files are read. */
export function isWritingLines(): boolean {
  return scopes.getStore() !== undefined;
}

/** From now on, each line of this scope is marked. Outside a scope no line is made of what was read. */
export function noteClosedFileText(): void {
  const scope = scopes.getStore();
  if (scope) scope.drewOnClosedFile = true;
}

/** Whether a file closed to embedding has been read in this scope. */
export function hasClosedFileText(): boolean {
  return scopes.getStore()?.drewOnClosedFile === true;
}

/** A row about to be written, marked when this scope read a closed file. A row that is no line is left as it is. */
export function withClosedFileMark<T extends object>(row: T): T {
  if (!hasClosedFileText() || (row as { type?: unknown }).type !== 'message') return row;
  return { ...row, drewOnClosedFile: true };
}
