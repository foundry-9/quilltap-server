# File Storage Implementation

How Quilltap stores the bytes behind a `files` row: where they live, which module is allowed to write, read and delete them, and what keeps the `files/` directory and the database in step.

This page covers the **file library** (`files` table, `lib/file-storage/`, `lib/files/`). The document stores themselves — links, content rows, chunks, scanning, conversion — are in [rules/document-stores.md](rules/document-stores.md) and [DDL.md](DDL.md). The routes are in [API.md](API.md).

## The two places bytes live

A `files` row (`FileEntry`, `lib/schemas/file.types.ts`) describes one file: name, MIME type, size, SHA-256, source, category, what it is linked to, and a `storageKey`. The key is one of two kinds:

| `storageKey` | Where the bytes are | What uses it |
|---|---|---|
| `mount-blob:<mountPointId>:<blobId>` | A blob in a database-backed document store (the mount-index database) | Every upload, generated image, avatar and wardrobe picture since the store cutover |
| anything else | A path under the instance's `files/` directory | Derived data (`_thumbnails/`), archive bundles (`character-archive.qtap`), and uploads that predate the cutover |

`lib/file-storage/mount-blob-key.ts` builds, parses and recognises the first kind. It has no imports, so startup code can classify a key without loading the repository layer.

Nothing new is written to `files/` as a user's file. A project-less upload goes to the Quilltap Uploads store, never to the old `_general/` folder on disk.

## Modules

| Module | What it owns |
|---|---|
| `lib/file-storage/manager.ts` | `fileStorageManager`: the door for the bytes behind a `files` row. `uploadFile` (into a project's store), `downloadFile`, `deleteFile`, `fileExists`, and the `*Raw` methods for an explicit key under `files/` |
| `lib/file-storage/store-blob.ts` | The one writer of a blob for the bridges (`writeStoreBlob`), `resolveInstanceStore`, and read / exists / delete by `mount-blob:` key |
| `lib/file-storage/library-file-writer.ts` | `writeLibraryFileBytes`: the routing rule for bytes about to become a `files` row (project store, or Quilltap Uploads) |
| `lib/file-storage/*-bridge.ts` | One per destination. Each finds its store and names the path; the write is `writeStoreBlob` |
| `lib/file-storage/bridge-path-helpers.ts` | `sanitizeLeafName` and `resolveUniqueRelativePath` (the ` (2)` rule) |
| `lib/file-storage/backends/local/` | `LocalFileStorageBackend`: read, write, list and delete under `files/` by key, with path containment and retry |
| `lib/file-storage/scanner.ts`, `reconciliation.ts`, `watcher.ts` | Keeping the `files` table in step with the `files/` directory |
| `lib/file-storage/record-references.ts` | The one rule for "something still points at this row" (a character's avatar, override, archive bundle or archived avatar; a `linkedTo` entry), asked by both reconciliation and the watcher |
| `lib/file-storage/errors.ts` | `FileContentMissingError`: the row outlived its bytes (a 404, not a 500) |
| `lib/files/stray-files.ts` | Surveying and settling files found loose in `files/` |
| `lib/mount-index/store-file.ts` | `storeMountFile`, the ingest pipeline beneath `writeStoreBlob` (transcode, extract text, dedupe by content, link) |

There is no pluggable storage-backend interface. The manager holds a `LocalFileStorageBackend` directly.

## Writing a file

```
caller (route, tool, job)
  └─ writeLibraryFileBytes            project-bound → fileStorageManager.uploadFile → project bridge
     or a bridge called directly      project-less  → user-uploads bridge
        └─ writeStoreBlob             lib/file-storage/store-blob.ts
           └─ storeMountFile          lib/mount-index/store-file.ts
              └─ linkBlobContent      the links repository
```

The bridges:

| Bridge | Store | Path |
|---|---|---|
| `project-store-bridge.ts` | The project's own store | The upload's folder and name; a taken name gets ` (2)` |
| `user-uploads-bridge.ts` | Quilltap Uploads | A subfolder per kind of upload: `chat/`, `images/`, `uploads/`, `photos/`, `imported/`, `restored/`, `recovered/`, `diagnostics/` |
| `lantern-store-bridge.ts` | Lantern Backgrounds | `generated/` (story backgrounds) and `tool/` (`generate_image` and the image dialog) |
| `character-vault-bridge.ts` | The character's vault | `images/avatar.webp` (replaced in place) and `images/history/<name>` |
| `wardrobe-image-bridge.ts` | The store that holds the item | `Wardrobe/images/<itemId>/<timestamp>-<kind>.webp` |
| `doc-tool-blob-bridge.ts` | The store `doc_write_blob` named, after the handler's gates | The path the tool gave; a blob already there is replaced, its caption kept unless a new one is given, and the file's text is indexed (`indexText`). No `files` row is made |
| `conversation-summary-vault-bridge.ts`, `commonplace-digest-vault-bridge.ts` | A character's vault | Managed Markdown documents, not blobs; they write through `writeDatabaseDocument` |

Rules every caller follows:

- **Record what was stored.** `writeStoreBlob` returns a `StoredBlob` with the stored MIME type, size and SHA-256. Bitmap images are transcoded to WebP on the way in, so these differ from what the caller handed over. A `files` row must carry the stored values; a `files.sha256` that names bytes never stored cannot be joined to its blob.
- **Say what happens on a name clash.** `collision: 'unique-suffix'` picks a free ` (2)`, ` (3)` name; `'overwrite'` re-points the link that is there. A free name is free of every kind of file at that path, text documents included.
- **A caption is optional.** Omitting `description` means "no opinion": a new link gets none and an overwritten link keeps the one it had.
- **Parent process only.** A bridge that can be reached from the background-job child bounces to the host by host-RPC before writing. `fileStorageManager.uploadFile` does this itself.

## Reading and deleting

`fileStorageManager.downloadFile(file)`, `fileExists(file)` and `deleteFile(file)` take the `files` row and branch on the key. A missing blob or path raises `FileContentMissingError`, which the HTTP layer answers with 404.

Deleting by `mount-blob:` key is `deleteMountBlob(storageKey, ownerFileId)`. The key names a blob, and a blob is content: the store keeps one copy of identical bytes however many places hold them. So three kinds of other holder survive the row's deletion:

- **Another store.** The same bytes linked into a different store belong to that store. Only links in the store the key names are considered.
- **A photo album.** A picture the user kept is a second link under `photos/` in the same vault.
- **Another `files` row.** The same bytes uploaded twice into one store share one blob, so two rows carry one key. While another row still uses the key, nothing is removed.

The content row is collected only when its last link goes (`deleteWithGC`).

## The `files/` directory

`_thumbnails/{fileId}_{size}.webp` and other derived data are written with `fileStorageManager.uploadRaw`, listed with `listRaw` and removed with `deleteRaw`. `LocalFileStorageBackend` resolves every key inside the directory and refuses one that escapes it.

Three things keep the `files` table and the directory in step:

- **Reconciliation at startup** (`reconciliation.ts`, the `reconcile-filesystem` start-up phase). It scans the directory (not `_thumbnails`), matches files to rows by key, treats a SHA-256 match between an unmatched file and an unmatched row as a move, and removes rows whose file is gone unless something still references them (`record-references.ts`). If the characters cannot be read, it removes none. Rows with a `mount-blob:` key are not on disk and are left out.
- **The watcher** (`watcher.ts`, started by `startWatcher()`, stopped by `lib/startup/watcher-shutdown.ts` before the database closes). It runs on the shared recursive watcher core, `createRecursiveWatcher` (`lib/files/recursive-watcher.ts`), which the document-store watcher (`lib/mount-index/watcher.ts`) also uses. The core owns the native recursive `fs.watch`, the 750 ms per-path debounce, resolving each event with `lstat` (symlinks skipped, evicted iCloud / OneDrive placeholders left unread), and polling — forced by `QUILLTAP_WATCHER_POLLING=1`, or automatic when `fs.watch` refuses a recursive watch. The running watcher and its pending deletes are one `processSingleton` (`file-storage.watcher`), so a stop through any bundle copy of the module stops the one start-up began. The `files/` watcher supplies only the domain:
  - a file that changed or appeared → refresh its record, or create an orphaned one; a SHA-256 match against a pending delete, or against a record whose own file is gone from `files/`, is a move. A record with a `mount-blob:` key, or one whose file is still there, is never matched: the new file is a copy
  - a path that vanished → defer-delete its record for 3 s so a move can cancel it, unless something still references it (the same `record-references.ts` rule; the record is also kept when the characters cannot be read); after a rename of a path with no record of its own, every record beneath it too (a folder that left)
  - a folder that arrived by rename → folder records and orphan file records for everything in it
- **Stray files** (`lib/files/stray-files.ts`). A file found loose in `files/` with no prior record gets a row marked `orphaned`. The Files page shows a notice (`app/files/StrayFilesNotice.tsx`) offering to file them into the Uploads store under `recovered/` or discard them. A stray that a character's avatar or override uses, or that has `linkedTo` entries (or the same bytes as one that has), is never removed.

Recursive directory walks in the storage layer (`scanDirectory` here, `walkDirectory` / `listFilesystemFolders` in the mount scanner, the sync engine's `walkDisk`) share one skeleton, `walkTree` (`lib/files/walk.ts`), each with its own filter rules.

## Routes

The full reference is [API.md](API.md). The routes that touch the file library:

- `GET /api/v1/files`, `POST /api/v1/files?action=upload`
- `GET /api/v1/files/[id]` (download), `GET /api/v1/files/[id]?action=thumbnail`, `DELETE /api/v1/files/[id]`
- `GET /api/v1/files/proxy/[...key]` — serve by storage key
- `GET` / `POST /api/v1/images`, `POST /api/v1/images?action=generate`, `GET` / `DELETE /api/v1/images/[id]`, `POST /api/v1/images/[id]?action=add-tag|remove-tag`
- `GET` / `POST /api/v1/chats/[id]/files`, `DELETE /api/v1/chat-files/[id]`, `POST /api/v1/chat-files/[id]?action=tag`
- `GET /api/v1/mount-points?action=stray-files`, `POST /api/v1/mount-points?action=settle-stray-files` (body `{ mode: 'file' | 'discard' }`)

## Troubleshooting

- **A file's row exists but it will not open.** The blob or path is gone; the read raises `FileContentMissingError` and the route answers 404. Startup reconciliation removes such a row for a path under `files/` unless something still references it.
- **An upload took a different name or type.** A bitmap is stored as WebP, and a taken name gets a ` (2)` suffix. The `files` row records what was stored.
- **Files appear on the Files page under a notice.** They were found loose in `files/`. See "Stray files" above.
