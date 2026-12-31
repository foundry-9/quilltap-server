/**
 * Refused by the links repository: bytes that only the database holds (an upload
 * in a folder-backed store) would have gone for the sake of a file on disk.
 * `linkFilesystemFile` over one and `deleteWithGC` with `forGoneFile` throw it, and
 * so does the chunks' `replaceForLink` with `forDiskFile`; they
 * have then changed nothing. The indexer turns it into an answer; let out, it is a 409.
 *
 * @module database/repositories/held-upload-error
 */

import { DomainError } from '@/lib/domain-error';

export class HeldUploadError extends DomainError {
  readonly code = 'CONFLICT';

  constructor(relativePath: string) {
    super(`${relativePath} is an uploaded file whose only copy is in the database. Nothing was changed.`, { status: 409, code: 'CONFLICT' });
    this.name = 'HeldUploadError';
  }
}
