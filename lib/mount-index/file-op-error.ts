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

import { DomainError, type RefusalStatus } from '@/lib/domain-error';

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
    public readonly code: FileOpErrorCode
  ) {
    super(message, { status: STATUS[code], code });
    this.name = 'FileOpError';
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
  readonly forCharacter = 'This file has another name on disk (a hard link) in a place that cannot be changed right now, so nothing was written. Its owner can see the reason by saving it themselves.';
}
