/**
 * A stored file is deleted by the app through `StoredFileDelete`
 * (`web/src/app/surfaces/library/stored-file-delete.ts`) and nothing else. The
 * server refuses the delete of a file in use; that door lists the uses, asks
 * again and sends the second request. A bare `DELETE` shows the person an error
 * and no way on (L387).
 *
 * A file that names a stored file's address and sends a `DELETE` is a match. A
 * file whose `DELETE` is for something else than a stored file is allowed here
 * by name, with the reason.
 */

import { defineFence, hitAt } from '../../helpers/fence'

const DOOR = 'web/src/app/surfaces/library/stored-file-delete.ts'

/** The addresses a stored file is deleted at, built or written out. */
const STORED_FILE_ADDRESS =
  /\bbuildMount(?:FileItem|FileRaw|Blob)Url\b|\/api\/v1\/(?:files|images|chat-files|photos)\/|\/mount-points\/[^`'"\s]*\/(?:files|blobs)\/|\/(?:photos|avatar-rolls)\/\$\{/
const DELETE_SENT = /(['"`])(?:DELETE|delete-file)\1/g

defineFence({
  name: 'a stored file deleted without its uses being asked about',
  door: `StoredFileDelete.request (${DOOR})`,
  roots: ['web/src/app', 'lib/library', 'lib/ui', 'lib/query'],
  sees: [DOOR, 'web/src/app/surfaces/custom-tools/workbench-library.ts', 'web/src/app/surfaces/custom-tools/workbench-editor.ts', 'lib/library/stored-file-delete.ts'],
  find: (file) =>
    STORED_FILE_ADDRESS.test(file.code)
      ? [...file.code.matchAll(DELETE_SENT)].map((match) => hitAt(file, match.index, match[0].length))
      : [],
  allowed: {
    'web/src/app/surfaces/character/rehydrate-bundle-dialog.ts': {
      reason: 'The bundle an archived character was kept in is outside every store, so nothing can be using it.',
      matches: 1,
    },
  },
  catches: [
    `await apiFetch(buildMountFileItemUrl(id, path), { method: 'DELETE' })`,
    'const url = `/api/v1/chat-files/${id}`;\nawait fetchJson(url, { method: "DELETE" })',
    'await apiFetch(`/api/v1/mount-points/${id}/files/${path}`, { method: \'DELETE\' })',
    'await apiFetch(`/api/v1/characters/${id}/photos/${linkId}`, { method: \'DELETE\' })',
    'const url = buildMountBlobUrl(id, path);\nawait act(id, \'delete-file\', { path })',
  ],
  passes: [
    `await this.deletes.request(buildMountFileItemUrl(id, path), fileName)`,
    'await apiFetch(`/api/v1/chats/${chatId}`, { method: \'DELETE\' })',
    `await apiFetch(buildMountFileItemUrl(id, path), { method: 'PATCH' })`,
  ],
})
