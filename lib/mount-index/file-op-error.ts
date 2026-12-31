/**
 * Shared error type for mount-point file operations.
 *
 * Lives in its own leaf module (it imports only the base of every refusal,
 * which imports nothing) so the canonical write pipeline (`store-file.ts`), the
 * path utilities (`path-utils.ts`) and the cross-mount operations
 * (`file-ops.ts`) can all share one error class without an import cycle.
 * `file-ops.ts` re-exports `FileOpError` so existing
 * `import { FileOpError } from '@/lib/mount-index/file-ops'` call sites keep
 * working.
 */

import { DomainError, isDomainError, type RefusalStatus } from '@/lib/domain-error';

export type FileOpErrorCode =
  | 'SOURCE_NOT_FOUND'
  | 'DEST_EXISTS'
  | 'MOUNT_NOT_FOUND'
  | 'INVALID_PATH'
  | 'UNSUPPORTED'
  | 'VERIFY_FAILED'
  | 'CONFLICT';

const STATUS: Record<FileOpErrorCode, RefusalStatus> = {
  SOURCE_NOT_FOUND: 404,
  DEST_EXISTS: 409,
  MOUNT_NOT_FOUND: 404,
  INVALID_PATH: 400,
  UNSUPPORTED: 400,
  VERIFY_FAILED: 500,
  CONFLICT: 409,
};

export class FileOpError extends DomainError {
  constructor(
    message: string,
    public readonly code: FileOpErrorCode,
    extra?: Readonly<Record<string, unknown>>,
  ) {
    super(message, { status: STATUS[code], code, ...(extra && { extra }) });
    this.name = 'FileOpError';
  }
}

/**
 * What the answer of such a refusal carries beside its sentence. Its status and code
 * are those of a file that changed under the person's hand, whose cure (reload, or
 * write over it) is no cure here: a page tells the two apart by this key
 * (`isStoreShutAnswer`, `lib/query/fetcher.ts`).
 */
const STORE_SHUT = { storeShut: true } as const;

/**
 * A write refused because its store is switched off or is being converted
 * (`assertStoreWritable`). The sentence names the store, which the person may read.
 * A character may have no way into that store, so a tool gives `forCharacter`.
 */
export class StoreShutError extends FileOpError {
  static readonly NAME = 'StoreShutError';
  readonly forCharacter = 'The place where this is kept cannot be changed right now, so nothing was saved. Do not try again in this turn; its owner can see the reason in the Scriptorium.';

  constructor(message: string) {
    super(message, 'CONFLICT', STORE_SHUT);
    this.name = StoreShutError.NAME;
  }
}

/** A read refused because the store may not be read (`assertStoreMayBeRead`). The sentence names no store and no folder. */
export class StoreOutOfSightError extends FileOpError {
  constructor(message: string) {
    super(message, 'CONFLICT');
    this.name = 'StoreOutOfSightError';
  }
}

/**
 * A write refused for what it would reach through a hard link: a store that takes
 * no write, or a place nobody could look at. Its sentence names that store, a path
 * in it or a folder, which the person who owns the instance may read and a
 * character may not: the character may have no way into that store, and the path
 * may be of a file closed to characters. `forCharacter` is the sentence a tool gives.
 */
export class ReachesElsewhereError extends FileOpError {
  static readonly NAME = 'ReachesElsewhereError';
  readonly forCharacter = 'This file is also filed in another place (a hard link) that cannot be changed right now, so nothing was written. Its owner can see the reason by saving it themselves.';

  constructor(message: string, code: FileOpErrorCode) {
    super(message, code, STORE_SHUT);
    this.name = ReachesElsewhereError.NAME;
  }
}

/**
 * A change of several writes that stopped after some of them, and could not be taken
 * back. Both sentences say what is there now, `forCharacter` without a store's name
 * or a path.
 */
export class StoppedPartWayError extends FileOpError {
  static readonly NAME = 'StoppedPartWayError';

  /**
   * `cause` is what stopped it. A refusal's own reason is told: its `because` when it
   * has one, since its sentence says that nothing changed. Any other is in the log alone.
   */
  constructor(cause: unknown, whatIsThere: string, readonly forCharacter: string) {
    const why = isDomainError(cause)
      ? (cause as { because?: string }).because ?? cause.sentence.replace(/ Nothing was written\.$/, '')
      : 'The change could not be finished.';
    super(`${why} ${whatIsThere}`, 'CONFLICT', isStoreShut(cause) ? STORE_SHUT : undefined);
    this.name = StoppedPartWayError.NAME;
  }
}

/**
 * The same where that store is out of sight: its name is on its card, and the sentence
 * says nothing of what is in its folder but that this file is.
 */
export const linkedStoreUnseenError = (relativePath: string, storeName: string): ReachesElsewhereError => new ReachesElsewhereError(
  `${relativePath} is also in the document store "${storeName}" (a hard link), so a write would change both, and the folder of that store has not been scanned here yet. Nothing was written. Unfreeze the store in the Scriptorium, let the scan finish and try again.`,
  'CONFLICT',
);

/** The refusal of a write that would also change the file's other name in a store that takes none. */
export function linkedStoreShutError(relativePath: string, otherPath: string, why: string): ReachesElsewhereError {
  return new ReachesElsewhereError(
    `${relativePath} is hard-linked to ${otherPath} in another document store, so a write would change both. ${why} Nothing was written.`,
    'CONFLICT',
  );
}

/**
 * Whether a write failed because a store takes none right now: its own, or one
 * that a hard link reaches. Background work asks it to tell "leave this for now"
 * from a fault.
 */
export function isStoreShut(error: unknown): error is StoreShutError | ReachesElsewhereError {
  // By its sentence and not its class: the development server can load this module twice.
  return error instanceof Error && typeof (error as Partial<StoreShutError>).forCharacter === 'string';
}

/** What a character is told of such a refusal, without a store's name; null for any other error. */
export function storeShutForCharacter(error: unknown): string | null {
  return isStoreShut(error) ? error.forCharacter : null;
}
