/**
 * The refusal of a database-backed store. In a module of its own, so that what
 * the store's doors ask first (`folder-paths.ts`) can throw it too;
 * `database-store.ts` re-exports it. It imports only the base of every refusal.
 *
 * @module mount-index/database-store-error
 */

import { DomainError, type RefusalStatus } from '@/lib/domain-error';

export type DatabaseStoreErrorCode = 'NOT_FOUND' | 'UNSUPPORTED' | 'CONFLICT' | 'INVALID' | 'NOT_EMPTY' | 'PATH_TAKEN';

/**
 * What has the path in a `PATH_TAKEN` of `assertRoomInStore`: a folder where a
 * file was to go, a file where a folder was to go, or a file at a folder above.
 * Not set when a create-only write found another file there.
 */
export type NoRoomReason = 'folder-there' | 'file-there' | 'below-file';

const REFUSAL_STATUS: Record<DatabaseStoreErrorCode, RefusalStatus> = {
  NOT_FOUND: 404,
  UNSUPPORTED: 400,
  CONFLICT: 409,
  INVALID: 400,
  NOT_EMPTY: 409,
  // For the caller that asked for a create only, which takes another name.
  // One that lets it out has a fault of its own.
  PATH_TAKEN: 500,
};

export class DatabaseStoreError extends DomainError {
  constructor(
    message: string,
    public readonly code: DatabaseStoreErrorCode,
    public readonly noRoom?: NoRoomReason,
  ) {
    // A path that has no room is the person's to change: the sentence names what is in the way.
    super(message, { status: noRoom === undefined ? REFUSAL_STATUS[code] : 409, code });
    this.name = 'DatabaseStoreError';
  }
}

/**
 * Whether a create found its own name taken, by a file or by a folder, so that
 * another name in the same folder may be free. False below a file, where no name
 * is. By its fields, since the disk's writers throw the code on a class of their own.
 */
export function isNameTakenError(error: unknown): boolean {
  const { code, noRoom } = (error ?? {}) as { code?: unknown; noRoom?: NoRoomReason };
  return code === 'PATH_TAKEN' && (noRoom === undefined || noRoom === 'folder-there');
}
