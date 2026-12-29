# File Storage Implementation

How Quilltap stores the bytes of a stored file: where they live, and which module is allowed to write, read and delete them.

This page covers the **file library** (`lib/file-storage/`, `lib/files/`). The document stores themselves — links, content rows, chunks, scanning, conversion — are in [rules/document-stores.md](rules/document-stores.md) and [DDL.md](DDL.md). The routes are in [API.md](API.md).

## What a stored file is

From 4.18 (refactor 4.17 Phase 8 part 2) a stored file is its **document-store link**: the link (name, stored MIME type, size, SHA-256, caption), the link's `doc_mount_link_meta` row (category, source, dimensions, generation record, tags, moderation, and for a re-filed file `refiledFromFolder`) and its `doc_mount_link_subjects` (the ids the file is for, a project's among them). Its id is the link id. From 4.19 (Phase 11) there is no `files` table (`drop-files-table-v1`; `__tests__/unit/lib/files/files-table-retired.test.ts` keeps it out of the source and the CLI). Reading a stored file's record, finding one by content (`findStoredFilesBySha256`), identity (`resolveStoredFile`) and the alias table for retired `files.id`s are in [rules/document-stores.md](rules/document-stores.md).

## The two places bytes live

| Where | What |
|---|---|
| A blob in a database-backed document store (the mount-index database) | Every stored file: uploads, generated images, avatars, wardrobe pictures, reports |
| A path under the instance's `files/` directory | Derived data (`_thumbnails/<linkId>_<size>_<hash>.webp`), archive bundles (`<archiveFileId>/character-archive.qtap` with its `bundle.json` sidecar, `lib/characters/archive-bundles.ts`), and strays (below) |

Nothing new is written to `files/` as a user's file. A project-less upload goes to the Quilltap Uploads store. A bridge's result still carries a `mount-blob:<mountPointId>:<blobId>` key (`StoredBlob.storageKey`, `lib/file-storage/mount-blob-key.ts`); nothing records or reads it back. A retired row's key is parsed only by `parseLegacyMountBlobKey` (`lib/files/legacy-file-row.ts`), for restoring an older backup.

## Modules

| Module | What it owns |
|---|---|
| `lib/file-storage/manager.ts` | `fileStorageManager`: `uploadFile` (into a project's store) and the `*Raw` methods for an explicit key under `files/` |
| `lib/file-storage/store-blob.ts` | The one writer of a blob for the bridges (`writeStoreBlob`) and `resolveInstanceStore` |
| `lib/file-storage/library-file-writer.ts` | `writeLibraryFileBytes`: the routing rule for a stored file's bytes (project store, or Quilltap Uploads under a subfolder, and under the file's folder there when the caller passes one) |
| `lib/file-storage/link-meta-write.ts` | `writeLinkMeta`: writes a link's meta and subjects in the parent, right after the bridge writes the link |
| `lib/files/stored-file-records.ts`, `stored-file-ref.ts` | Reading a stored file's record by subject, link id or content, resolving an id, and `readStoredFileBytes` |
| `lib/files/delete-stored-file.ts` | `deleteStoredFile(linkId, { dissociate })`: the one delete door for a stored file |
| `lib/file-storage/*-bridge.ts` | One per destination. Each finds its store and names the path; the write is `writeStoreBlob` |
| `lib/file-storage/bridge-path-helpers.ts` | `sanitizeLeafName` and `resolveUniqueRelativePath` (the ` (2)` rule) |
| `lib/mount-index/unique-path-reservation.ts` | `reserveUniquePath`: a free path from `resolveUniqueRelativePath`, claimed until the file is linked there |
| `lib/file-storage/backends/local/` | `LocalFileStorageBackend`: read, write, list and delete under `files/` by key, with path containment and retry |
| `lib/file-storage/scanner.ts` | `scanDirectory`: the walk over `files/` the stray survey reads (skips `_thumbnails/` and the migration archive directories) |
| `lib/characters/archive-bundles.ts` | Archive bundles and their `bundle.json` sidecars: the one module that names their paths |
| `lib/file-storage/errors.ts` | `FileContentMissingError`: a link whose bytes are gone (a 404, not a 500) |
| `lib/files/stray-files.ts` | Surveying and settling files found loose in `files/`, read from the directory itself |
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
| `character-vault-bridge.ts` | The character's vault | `images/avatar.webp` (each new portrait replaces the last, under a new link id) and `images/history/<name>` |
| `wardrobe-image-bridge.ts` | The store that holds the item | `Wardrobe/images/<itemId>/<timestamp>-<kind>.webp` |
| `doc-tool-blob-bridge.ts` | The store `doc_write_blob` named, after the handler's gates | The path the tool gave; a blob already there is replaced, its caption kept unless a new one is given, and the file's text is indexed (`indexText`). No `files` row is made |
| `conversation-summary-vault-bridge.ts`, `commonplace-digest-vault-bridge.ts` | A character's vault | Managed Markdown documents, not blobs; they write through `writeDatabaseDocument` |

Rules every caller follows:

- **Record what was stored.** `writeStoreBlob` returns a `StoredBlob` with the link id and the stored MIME type, size and SHA-256. Bitmap images are transcoded to WebP on the way in, so these differ from what the caller handed over. A caller answers with the bridge's result, never with what it handed in.
- **Metadata goes with the bytes.** A writer passes `meta` and `subjects` (`LinkMetaWrite`; `linkMetaForGenerated` for a generated picture) and a caption as `description` to its bridge, which writes them beside the link (`writeLinkMeta`). It does not create a `files` row.
- **Say what happens on a name clash.** `collision: 'unique-suffix'` picks a free ` (2)`, ` (3)` name; `'overwrite'` re-points the link that is there. A free name is free of every kind of file at that path, text documents included.
- **A caption is optional.** Omitting `description` means "no opinion": a new link gets none and an overwritten link keeps the one it had.
- **Parent process only.** A bridge that can be reached from the background-job child bounces to the host by host-RPC before writing. `fileStorageManager.uploadFile` does this itself.

## Reading and deleting

A stored file's bytes are read from its link with `readStoredFileBytes`. A stored file is deleted by its link with `deleteStoredFile(linkId, { dissociate })` (`lib/files/delete-stored-file.ts`), which every delete route uses; it refuses a file in use (`400` `FILE_HAS_ASSOCIATIONS`) unless `dissociate` is set, and the store's write guard applies. See [rules/document-stores.md](rules/document-stores.md).

An archive bundle is not a stored file: its bytes and sidecar are read, rewritten and deleted through `lib/characters/archive-bundles.ts` (`DELETE /api/v1/files/[id]` takes a bundle id, with `force` while an archived character still holds it). There is no delete by `mount-blob:` key: the content row is collected only when its last link goes (`deleteWithGC`).

## The `files/` directory

`_thumbnails/{linkId}_{size}_{hash}.webp` (`hash` is the first 16 hex digits of the content's sha256, so a file overwritten under the same link id gets a new thumbnail; `buildThumbnailStorageKey`, `lib/files/thumbnail-utils.ts`) and other derived data are written with `fileStorageManager.uploadRaw`, listed with `listRaw` and removed with `deleteRaw`. `LocalFileStorageBackend` resolves every key inside the directory and refuses one that escapes it.

Nothing keeps a table in step with the directory any more: the `files/` watcher and the start-up reconciliation went with the `files` table (refactor 4.17 Phase 11). The thumbnail sweep (`sweep-orphaned-thumbnails.ts`, a maintenance job) removes a thumbnail whose link is gone, whose content hash is no longer the link's, or whose key has no hash (written before 5.0.1), and does nothing when the links cannot be read.

**Stray files** (`lib/files/stray-files.ts`). A file under `files/` that is not a thumbnail, a migration archive directory, an archive bundle's directory or the old `files/<projectId>/` folder of a project that names no store is a stray. The survey reads the directory itself. A stray whose bytes a store already holds (as read, or as the store would keep a bitmap, WebP), or that repeats an earlier stray, is a copy; the rest are unique. The Files page shows a notice (`web/src/app/surfaces/files/stray-files-notice.ts`) offering to file the unique ones into the Uploads store under `recovered/` or discard them; copies are removed either way.

Recursive directory walks in the storage layer (`scanDirectory` here, `walkDirectory` / `listFilesystemFolders` in the mount scanner, the sync engine's `walkDisk`) share one skeleton, `walkTree` (`lib/files/walk.ts`), each with its own filter rules.

## Routes

The full reference is [API.md](API.md). The routes that touch the file library:

- `GET /api/v1/files` (every link with meta, plus archive bundles from their sidecars; ids are link ids, a bundle's its bundle id), `POST /api/v1/files?action=upload` (a project-less upload with `folderPath` lands in that folder of Quilltap Uploads)
- `GET /api/v1/files/[id]` (download), `GET /api/v1/files/[id]?action=thumbnail`, `DELETE /api/v1/files/[id]`
- `GET` / `POST /api/v1/images`, `POST /api/v1/images?action=generate`, `GET` / `DELETE /api/v1/images/[id]`, `POST /api/v1/images/[id]?action=add-tag|remove-tag`
- `GET` / `POST /api/v1/chats/[id]/files`, `DELETE /api/v1/chat-files/[id]`, `POST /api/v1/chat-files/[id]?action=tag`
- `GET /api/v1/mount-points?action=stray-files`, `POST /api/v1/mount-points?action=settle-stray-files` (body `{ mode: 'file' | 'discard' }`)

## Troubleshooting

- **A stored file will not open.** Its blob is gone; the read raises `FileContentMissingError` and the route answers 404.
- **An upload took a different name or type.** A bitmap is stored as WebP, and a taken name gets a ` (2)` suffix (a Files page upload replaces a same-named file in the same folder instead). The link records what was stored.
- **Files appear on the Files page under a notice.** They were found loose in `files/`. See "Stray files" above.
