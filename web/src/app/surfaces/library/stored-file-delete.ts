import { Injectable, inject } from '@angular/core';

import { requestStoredFileDelete, requestStoredFolderDelete, type DeleteStoredFileRequestOptions } from '@/lib/library/stored-file-delete';

import { DialogService } from '../../ui/dialog.service';

export { onlyInChat, type DeleteStoredFileRequestOptions, type StoredFileUses } from '@/lib/library/stored-file-delete';

/**
 * The one way the app deletes a stored file. A file still in use comes back
 * with its uses, which a second confirmation lists before it is taken out of
 * them and deleted. The caller asks its own first question.
 */
@Injectable({ providedIn: 'root' })
export class StoredFileDelete {
  private readonly dialogs = inject(DialogService);

  /** Answers `'deleted'`, or `'kept'` when the person said no to the second question; any other failure is thrown. */
  request(url: string, fileName: string, options?: DeleteStoredFileRequestOptions): Promise<'deleted' | 'kept'> {
    return requestStoredFileDelete((ask) => this.dialogs.confirm(ask), url, fileName, options);
  }

  /** The same for a folder deleted with everything in it: `send` sends the delete, `name` is the folder's own. */
  requestFolder(send: (opts: { dissociate: boolean }) => Promise<unknown>, name: string): Promise<'deleted' | 'kept'> {
    return requestStoredFolderDelete((ask) => this.dialogs.confirm(ask), send, name);
  }
}
