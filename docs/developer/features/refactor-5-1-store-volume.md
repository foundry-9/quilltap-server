# Refactor 5.1 — Document stores: one interface, one path type (S8)

**Status:** In progress. Proposed 2026-12-28, written against `HEAD` abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the [5.1 refactor set](refactor-5-1.md); the order of the work is in the [runbook](refactor-5-1-runbook.md). Gives a store path a type, asks "what is at this path" in one place, and puts the two kinds of store behind one interface with required preconditions and one set of outcomes. Fixes fifteen traced faults.

Line numbers drift. Find each site by file and symbol before editing.

## 1. The problem

A document store is one of two kinds. A **database store** keeps its files in the mount-index database. A **folder store** (`filesystem` or `obsidian`) keeps them on disk, with an index entry for each, and can also keep uploads in the database. This document calls such an upload a **held upload**. Four things are missing.

Counts are matching lines from `rg` over the `.ts` files in `lib/` and `server/`, taken 2026-12-28. Tests and lines that begin with a comment mark are left out. "Store code" means `lib/mount-index`, `lib/documents`, `lib/doc-edit`, `lib/file-storage` and `lib/files`.

**A path has no type.** A path as typed, cleaned, absolute, with links followed, and as spelled by the index are all `string`.

| Finding | Count |
|---|---|
| Parameters or fields declared `relativePath`, `sourcePath`, `destPath`, `filePath`, `folderPath`, `fromPath` or `toPath: string` | 625 in 203 files |
| Calls of `normaliseRelativePath` | 50 lines in 15 files (the pattern also matches its declarations) |
| Rules for "these two paths are one" | 3: `foldStorePath` (ASCII letters, the index's rule), `foldDiskPath` (Unicode form and all letters, a disk's rule at its widest), bare `toLowerCase()` |
| `relativePath.toLowerCase()` | 41 lines in 25 files (some are harmless tests of an extension) |

[document-stores.md](../rules/document-stores.md) forbids the third rule. No gate holds it.

**"What is here" is asked fourteen ways.** `statDocument` (15 call lines), `uploadedFileAt` (9), `pathTaken` (8), `destExists` (7), `findHeldUpload` (7), `findFileEntry` (6), `isPathHeld` (5), `findUploadHoldingPath` (5), `documentExists` (4), `findIndexedEntry` (4), `findUploadApartFromDisk` (4), `uploadHoldingPath` (3), `isAtPath` (3), `heldAgainstCreate` (1). Each was right for its first caller. Under them, store code calls some repository's `findByMountPointAndPath` directly on 87 lines in 24 files.

**The kind of store is an `if` in every operation.** `mountType` is compared on 118 lines in 60 files. Store code tests for the kind (that comparison, `isFilesystemMount(`, `isDatabaseBacked(`, `sourceIsFs`, `destIsFs`, `storeWriterOwnsChunking(`) on 146 lines in 32 files; `file-ops.ts` alone has 31. `isFilesystemMount` is defined four times and `isDatabaseBacked` twice. A move has four arms, so a rule added to one arm is missing from the others.

**The check and the change are separate, and the answer of the change is dropped.** What each writer can be told to expect:

| Writer | "Only if free" | "Only if unchanged" |
|---|---|---|
| `linkDocumentContent` | yes | yes |
| `linkBlobContent` | no | only in the private `writeBlobLink` |
| `linkFilesystemFile` | no | no |
| `deleteWithGC`, `moveLink`, `addLinkAt` | the unique index, for the last two | no |
| `writeFsFileBytes` | yes | no |
| `writeFileWithMtimeCheck` | yes | yes, behind a lock no other writer takes |

"Taken" is spelled five ways: `'destination-taken'` (23 lines), `'DEST_EXISTS'` (18), `'PATH_TAKEN'` (9), `pathTaken: true` (5) and `created: false`. `DatabaseStoreError('CONFLICT')` means both "taken" and "changed". `isWriteConflict` in `lib/documents/core/write.ts` recognizes a conflict by its message.

**The filed issues this explains.**

- Two kinds of store and of content: #1131, #1140, #1144, #1145, #1146, #1147, #1148, #1154, #1157, #1158, #1161, #1164.
- One path with several spellings: #147, #224, #1034, #1126, #1134, #1135, #1137, #1138, #1141, #1150, #1151, #1156.
- A write with no precondition, or a delete that comes first: #443, #942, #1090, #1101, #1109, #1139; and, for imports, #968, #1019, #1020, #1099.

## 2. Goal

- `StorePath` and `StoreKey`, branded types made in one module.
- `lookAt(store, path)`: one strict answer about a place. Symbolic links are resolved there once, into an entry and a target.
- `StoreVolume`, with `DatabaseVolume` and `FolderVolume`. Held uploads are private to the second.
- `put`, `remove`, `move` and `replace` take a required precondition and answer one union.
- One `placeContent` under the four link writers.
- A replace that stores the new file before it lets the old one go.
- One lock for every change to a folder store's disk.
- A contract suite that runs each case on both kinds.

## 3. Non-goals

- **S1:** reads that throw on failure (S1.P16, S1.P24), and writes that no longer answer a fallback for their own failure (`withRawDb`, `queryJoined`, `deleteWithGC`: S1.P12). The volume reads through what S1 provides.
- **S2, S3:** `updateIf`, patch-only updates, and the transaction door that `placeContent` runs in (S3.P13). S2's `DocumentWriteMode` (S2.P14) says what a document write assumes until `Expect` replaces it here (§5.4).
- **S4:** the job child's refusal of store writes (S4.P18), and the deletion of its replay rules and overlays (S4.P19, S4.P20). There is no job-child implementation of the volume.
- **S9:** the store lease, index writing (chunks, extracted text, scans), why a file is closed, conversions, and every schema change, including a case-insensitive index on folder paths. This spec has no migration and no new table.
- **S10:** document verbs, their gates, announcements and tool text. **S5:** the 409 answer that carries the current text (S5.P22), and the expected values of the item, prompt and scenario editors, which reach the store through `Expect` (S5.P23 and after).
- **S11:** what else goes when a thing is deleted, and the swap of a whole store on an overwriting import (`swapStoreContents`, S11.P8), which S9.P12 moves behind the index writer. **S14:** import and restore. No phase here edits `lib/backup/restore/restore.ts`. **S16:** the CLI's previews, which are made from a `Place` (S16.P14, after S8.P28).
- **A project's legacy directory**, which is in no store, keeps its code in `path-resolver.ts`.
- **Directory sync** keeps its own planner and its own writer of the disk (`sync/apply-disk.ts`). It is fixed in §5.1 and is not rebuilt on the volume.
- **Writers outside Quilltap.** Another program can still save a file between a check and the next system call. Node has no call that closes that gap.
- Private findings: see `.claude/plans/`.

## 4. Known state

**Read in the code at `HEAD`:**

- `linkDocumentContent` checks "only if free" and the modification time inside its own transaction. `writeBlobLink` already checks a modification time there, but the public `linkBlobContent` does not pass one.
- `storeMountFile`'s `collisionStrategy: 'overwrite'` keeps the link id. Two uploads and two bridges delete first instead.
- `writeFileAtomic` writes a checked temporary file and renames it. A forced replace uses it; an ordinary save does not.
- `moveFileOnDisk` refuses to remove a source that changed during the move. Moves between a folder and a database do not go through it.
- `doc_mount_file_links` has a unique index on store and path, ASCII case folded. No index covers a file and a folder with one path.
- `doc_mount_points` and the link and folder tables are in one database, so one transaction can ask about all three.

**Not established.** No item was reproduced. Each gets a failing test first; an item whose test passes on `HEAD` is struck.

### Items

| Id | Severity | Fault | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L158 (#1181) | high | Moving a file between a folder and a database store deletes an edit saved during the move | `lib/mount-index/file-ops.ts` `moveFileUnpublished`, `moveFilesBetweenStorage`, `deleteAtSource` | traced | S8.P2 |
| L159 (#1193) | high | Replacing a file by upload deletes the original before the new one is stored | `server/routes/v1/files/shared.ts` `saveFileEntry`; `lib/chat-files.ts` `uploadChatFile` | traced | S8.P4 |
| L160 (#1236) | medium | Deleting, copying or moving a folder also takes files from a folder whose name differs only in case | `lib/mount-index/folder-ops.ts` `under`, `readFolderTree`; `folder-store-index.ts` `moveFolderRows` | traced | S8.P1 |
| L161 (#1331) | medium | In a database store a file and a folder can share one path, and files can lie below a file | `file-ops.ts` `isAtPath`; `database-store.ts` `moveDatabaseFile`, `copyDatabaseFile`, `createDatabaseFolder`, `moveDatabaseFolder`; `folder-paths.ts` `ensureFolder` | traced | S8.P7 |
| L162 (#1500) | medium | An ordinary save to a folder store truncates the file before writing it | `lib/doc-edit/path-resolver.ts` `writeFileWithMtimeCheck`; `file-ops.ts` `writeFsFileBytes` | traced | S8.P12 |
| L163 (#1182) | medium | The check that a file has not changed is ignored when the file is an upload | `lib/mount-index/store-file.ts` `storeMountFile` | traced | S8.P3 |
| L164 (#1183) | medium | Creating a file without overwrite can replace one that arrived meanwhile in a database store | `store-file.ts` `storeMountFile`; `file-ops.ts` `writeDestBytes` | traced | S8.P3 |
| L165 (#1307) | medium | Directory sync silently leaves out one of two store files whose names differ only in the case of an accented letter | `lib/mount-index/sync/walk-store.ts` `walkStore` | traced | S8.P6 |
| L166 (#1486) | medium | A folder move in a database store can stop halfway, leaving files at their old paths | `database-store.ts` `moveDatabaseFolder` | traced | S8.P11 |
| L167 (#1194) | medium | "Replace" in the chat upload takes the file away from the other chats that used it | `lib/chat-files.ts` `uploadChatFile` | traced | S8.P4 |
| L168 (#1195) | medium | Replacing a file by upload orphans everything that referred to it | `lib/files/overwrite-utils.ts` `findAndPrepareOverwrite`, `removeReplacedStoredFile` | traced | S8.P4 |
| L169 (#1237) | low | In an autonomous room, a folder differing only in accented case is taken for one the job already used | `folder-paths.ts` `ensureFolder` | traced | S8.P1 |
| L170 (#1348) | low | A broken symbolic link holds its path in a folder store and cannot be deleted | `file-ops.ts` `isAtPath`, `deleteFileUnpublished`; `lib/documents/core/delete.ts` `deleteDocument` | traced | S8.P8 |
| L171 (#1482) | low | Three album saves never check whether the store may be written | `lib/photos/save-image-to-album.ts`, `user-gallery-service.ts`, `character-gallery-service.ts` | traced | S8.P9 |
| L172 (#1484) | low | A hard link can be reported when only an independent copy was made | `database-store.ts` `copyDatabaseFile`; `file-ops.ts` `linkFileUnpublished` | traced | S8.P10 |
| L309 (#1242) | medium | Filing or discarding stray files deletes one that was saved again in the meantime | `lib/files/stray-files.ts` `fileIntoUploads`, `discardFile` | traced | S8.P33 |
| L310 (#1243) | medium | A directory sync deletes or overwrites a file that was edited while it was running | `lib/mount-index/sync/apply-disk.ts`; `apply-store.ts` `applyStoreAction` | traced | S8.P33 |
| L337 (#1267) | low | After a hard-linked PDF, Word or text upload is replaced, its other names have no text until a restart | `lib/mount-index/store-file.ts` `storeMountFile`; `sync/apply-store.ts` `writeStoreFile` | traced | S8.P34 |
| L338 (#1268) | low | Copying `Lore` also makes an empty subfolder that only `lore` has | `lib/mount-index/folder-ops.ts` `readFolderTree` | traced | S8.P34 |
| L339 (#1269) | medium | Moving a folder to `lore` in the store of a `Lore` that has files deletes their index entries | `folder-ops.ts` `moveFolderWithinMount`; `folder-store-index.ts` `moveFolderRows` | traced | S8.P34 |
| L340 (#1270) | low | A disk error while `Lore` is deleted removes the folder row that `lore` still needs | `folder-store-index.ts` `leaveRowToTwin` | traced | S8.P34 |
| L341 (#1271) | low | Renaming `Lore` lists an empty subfolder that only `lore` has | `folder-store-index.ts` `moveFolderRows` | traced | S8.P34 |

### Further candidates, unverified

The phase named tests each one first. If the test passes, nothing is done.

| Candidate | Site | Where it is tested |
|---|---|---|
| A disk move whose index step then fails is reported as a plain failure, though the file has moved | `file-ops.ts` `updateLinkLocation`; `core/move.ts` `renameDocument` | S8.P26 |
| A recursive delete, or a move to another store, is refused for a `.DS_Store` | `folder-ops.ts` `unindexedFilesUnder` | S8.P27 |
| A read pairs old text with a new modification time when a save lands between the two calls | `path-resolver.ts` `readFileWithMtime`; `read-file.ts` | S8.P25 |
| A failed listing reads as an empty folder, so its row is deleted | `folder-paths.ts` `folderHasContents` | S1.P24, which owns it. S8.P27 keeps the case in the contract suite |
| A moved or copied link keeps the folder's spelling as typed, not as stored | links repository `moveLink`, `addLinkAt` | S8.P21 |

## 5. Design

All new files are under `lib/`. Their layers follow from `architecture/layers.json`: `lib/paths` is core, `lib/database` is data, `lib/mount-index`, `lib/files` and `lib/photos` are domain. No new top-level entry is needed.

### 5.1 The fixes that come first (S8.P1 to S8.P12)

**Which files are in a folder (L160, L169).** New `lib/mount-index/folder-members.ts`:

```ts
/** Answers whether a path of the index lies in this folder. */
export async function membersOf(store: DocMountPoint, folder: string): Promise<(path: string) => Promise<boolean>>
```

A path is inside by the index's own rule (`isInsideStoreFolder`). For a database store that is the whole answer. In a folder store, a path whose folder part is spelled in other ASCII letters needs one more question, since `Lore` and `lore` can be two directories. The disk is asked whether they are one (`isAnotherFileOnDisk`), once per spelling. Where neither is on disk, the index's rule decides.

- `under`, the `known` sets and `intoItself` in `folder-ops.ts` use it.
- `moveFolderRows` runs after the directory has moved. There, a folder that still stands on disk under the other spelling, and is not the destination, is another folder, and its rows stay. S9.P11 leaves this function's comparison alone: it is fixed here.
- `ensureFolder`'s memo in the job child is keyed by `foldStorePath`.
- `samePathIgnoringCase` in a forced or plain copy asks the disk too. This lets `café.md` be copied to `CAFÉ.md` where they are two files. A copy that differs only in ASCII case stays refused: the index has one row for both names.

**A move checks its source before removing it (L158).** `readSourceBytes` answers what it read with the bytes: device, inode, size and nanosecond time on disk, or link id, content id and caption time in the database. On disk it takes the `stat` before and after the read, and reads once more if they differ.

`deleteAtSource` then removes only that:

- On disk, through `unlinkUnchanged(abs, seen)`, exported from `move-file-on-disk.ts` and shared with `removeSource`.
- In the database, through `deleteWithGC(linkId, origin, { onlyIf: { fileId, descriptionUpdatedAt } })`. The check is inside the transaction and the answer gains `changed: true`. The content id names the bytes, so a save made meanwhile always changes it.

A changed source throws `FileOpError('CONFLICT')`. The existing code then takes the copy back, and the newer text stays at the source. In a folder move, files that have already moved stay moved and the error names them, as today. Until S4.P18, a move in the job child sends the expectation as an argument of the buffered delete, and a refusal there keeps both files.

**Uploads take both preconditions (L163, L164).** `linkBlobContent` gains the overloads `linkDocumentContent` has: `createOnly` answers `{ pathTaken: true }`, and `expectedMtime` answers `{ mtimeConflict: true, currentMtime }`. `storeMountFile` then:

- passes `createOnly` for `error-if-exists` without `force`, for text and for uploads alike, and answers `DEST_EXISTS` when the path was taken;
- passes `createOnly` for `unique-suffix` too, and picks the next free name if the path was taken;
- passes `expectedMtime` for uploads, and in a folder store asks `findHeldUpload` when no file is on disk;
- answers the link's stored `lastModified` as `mtime`, not `Date.now()`. Without this, a client's second save would be refused.

**Replace by upload (L159, L167, L168).** New `lib/files/replace-stored-file.ts`:

```ts
export async function replaceStoredFile(linkId: string, input: {
  content: Buffer; contentType: string; filename: string;
  category: FileCategory; addSubjects: readonly string[]; addTags: readonly string[];
}): Promise<StoredBlob>
```

It writes the new bytes onto the link that is there, in the store where that link is. The id stays, so every message, chat, character and project that used the file shows the new one. If the write fails, nothing has changed.

- `linkBlobContent` and `storeMountFile` gain `onto: linkId`: write to this link and, when the stored name has to change (`map.webp` replaced by `map.pdf`), move the link to a free name in the same transaction.
- What is kept: the id, subjects, tags, hard-link group and folder. What the upload adds: its own subjects, tags and category.
- What goes: the caption, dimensions and generation record, because they describe the old picture. A new picture is described again, as any upload is.
- A file on disk is replaced where it stands. It cannot change its name this way, so such a request is refused and the dialog offers **Keep Both**. When the bytes are the same, only the subjects and tags are added.
- Old thumbnails are removed after the write.
- A store that refuses writes refuses the upload with its usual `409`. Today a chat upload could go on into another store.

`findAndPrepareOverwrite` becomes `findOverwritten`, which only looks. `removeReplacedStoredFile` is deleted.

**The two other delete-first writers.** `writeCharacterAvatarToVault` (`kind: 'main'`) wants a new id for a new portrait. `linkBlobContent` gains `mintNewLink: true`, which adds the new link and removes the old one in one transaction. `writeConversationSummaryToVaults` writes the new summary first, then deletes the earlier ones at other paths. An earlier summary already at the wanted path is written over and does not count as another conversation's.

**Sync names what it leaves out (L165).** `walkStore` answers `collisions`, as `walkDisk` does. The first entry for a key stays and the second is named. The run reports it and holds that path on both sides (`HeldPaths`). The fold used by the planner and the manifest does not change, because saved manifests are keyed by it.

**One path is a file or a folder, not both (L161).** `assertRoomInStore(mountPointId, path, as: 'file' | 'folder')` in `folder-paths.ts` serves database stores. For a file, no folder may have the path; for either, no file may be at a folder above it; for a folder, no file may have the path. The answer is `DatabaseStoreError('PATH_TAKEN')`, mapped to 409. `moveDatabaseFile`, `copyDatabaseFile`, `writeDatabaseDocument`, the database branch of `storeMountFile`, `createDatabaseFolder`, `moveDatabaseFolder` and `ensureFolder` ask it.

- It is asked only when a new link or folder is made. A file already in such a pair can still be saved, moved away or deleted.
- An imported file that is refused is filed under the next free name, with a warning. A restore writes rows as they were and does not ask, so a pair in a backup comes back as a pair.
- The Almanack's Scriptorium section lists the pairs a store already has. None is renamed.

S8.P22 moves the check inside the transaction.

**A broken link can be deleted (L170).** `deleteFileUnpublished` asks `lstat` through `isPathHeld`. `deleteDocument` treats a path with an `entryPath` and nothing behind it as a link, and deletes the link. A link whose text leads out of the store is still refused.

**Album saves ask the guard (L171).** `runAlbumSave` in `lib/photos/album-picture.ts` takes `{ door, allowDisabled }` and asks `guardStoreWriteById` before the work and again inside its lock. S8.P9 owns this call; S10.P8 later adds the question about an archived owner to the guard itself. The user's gallery and a character's own album pass `allowDisabled: true`, as the other writers of those two stores do. `saveImageToAlbum`, whose store comes from the request, does not, so a disabled store refuses it. Its two routes answer the refusal with `storeRefusalResponse`; `album-save-bridge.ts` and the photo tool pass the message on.

**A hard link is one or it fails (L172).** `addLinkAt` gains `bindGroup`, and binds in the transaction that adds the link. For files on disk, a link that could not be bound is removed again with its entry, and the call fails with `VERIFY_FAILED`. A hard link that leads to the source's own entry still needs no group. `bindLinkGroup` stays for `hard-link-names.ts` and the importer; the importer warns when it answers null.

**A folder move is one transaction (L166).** `docMountFileLinks.moveFolderTree(mountPointId, from, to)` reads the folder's rows and links inside the transaction, so a failed read throws. It updates them, re-derives each file's policy, and answers the list of moves. Events are sent after the commit. It is parent-only: the job child keeps today's loop, whose writes are already applied as one batch, until S4.P18 refuses it there.

**An ordinary save cannot lose the old text (L162).** New `lib/mount-index/disk-write.ts` with `writeOverFile(abs, bytes)`, used by `writeFileWithMtimeCheck` and by the plain arm of `writeFsFileBytes`:

| The file | How it is written |
|---|---|
| Not there | An exclusive create for `createOnly`; otherwise a temporary file and a rename |
| One name | `writeFileAtomic` at the file's real path, with the old file's permission bits and owner. A symbolic link stays a link |
| Several names (hard links) | In place, so that the other names keep the same bytes. A safety copy is made beside it first, and put back if the write fails |
| Its folder takes no new files (`EACCES`, `EPERM`, `EROFS`) | In place, with the old bytes held in memory and put back if the write fails |

- If the safety copy cannot be made because the disk is full, nothing has been touched and the save fails.
- If putting it back fails, the copy stays and the error names it.
- After a crash the copy stays too, as a dot-file ending `.qtkeep`. The next scan logs it. Nothing deletes it but a person (the ruling of 2027-01-01, below).
- A replaced file is a new file to the operating system. It loses extended attributes, such as Finder tags. Its creation date is set back where the system allows, with the same two steps as `sync/apply-disk.ts`.

### 5.2 The path types

`lib/paths/store-path.ts` (core, no Node imports beyond `path/posix`, usable in the browser):

```ts
export type StorePath = string & { readonly [storePath]: true }  // clean, relative, no '..'; '' is the root
export type StoreKey  = string & { readonly [storeKey]: true }   // for ===, Map and Set
export function parseStorePath(raw: string, opts?: { allowRoot?: boolean }): StorePath
export function storePathOfRow(row: { relativePath: string } | { path: string }): StorePath
export function storeKey(path: StorePath): StoreKey              // the index's rule: ASCII letters folded
export function sameStorePath(a: StorePath, b: StorePath): boolean
export function isInsideStoreFolder(p: StorePath, folder: StorePath): boolean
export function parentOf(p: StorePath): StorePath
export function nameOf(p: StorePath): string
export function joinStorePath(folder: StorePath, name: string): StorePath
export function rebaseStorePath(p: StorePath, from: StorePath, to: StorePath): StorePath
```

- `normaliseRelativePath` becomes `parseStorePath`, with the same behavior. `canonicaliseDocEditPath` keeps its stricter refusals and answers a `StorePath`.
- `StoreKey` is the same for both kinds, because both use one index. Whether two spellings are one file on a disk is a question for `lookAt`, never for a key.
- `foldDiskPath` stays in `same-disk-file.ts`, for code that is about to ask the disk.
- `store-path-fold.ts` and `relative-path.ts` go. `FileOpError` moves to `lib/paths/file-op-error.ts`, because the parser throws it. The two baseline entries from repositories to `store-path-fold.ts` go too.
- `lib/cli-core/index.ts` exports `parseStorePath`, `storeKey` and `isInsideStoreFolder`. The CLI's `cleanStorePath`, which S16.P1 keeps, then calls `parseStorePath`.
- These three moves are this spec's. S17.P23 leaves the path fold, the path cleaner and `FileOpError` out of `lib/store-rules/`.

A `StorePath` can be passed where a `string` is wanted, but not the reverse. So conversion can go from the bottom up, one directory at a time.

**Gate:** `__tests__/unit/lib/paths/store-path-chokepoint.test.ts` fails on a cast to `StorePath` or `StoreKey` outside the module, on a second function that cleans a store path, and on `toLowerCase()` applied to a store path. The last has an allowlist with a reason for each file (a test of an extension, a search filter). A listed file with nothing to excuse fails too.

### 5.3 What is at a place

`lib/mount-index/volume/look.ts`:

```ts
export async function lookAt(store: DocMountPoint, path: StorePath): Promise<Place>

export interface Place {
  readonly storeId: string
  readonly asked: StorePath
  readonly entry: StorePath          // linked folders followed, a link at the end not
  readonly target: StorePath | null  // every link followed; null when it leads nowhere or out of the store
  readonly occupant: Occupant        // what a move or a delete acts on
  readonly source: ReadSource        // what a read or a write in place reaches
  readonly row: DocMountFileLinkWithContent | null
  readonly version: StoreVersion | null
  readonly below: StorePath | null   // a file or upload above the path, so no folder can be made
  readonly twin: StorePath | null    // an upload whose name differs only in accents or accented case
}

export type Occupant =
  | { kind: 'none' }
  | { kind: 'document' | 'upload' | 'file' }
  | { kind: 'folder'; onlyRows: boolean }
  | { kind: 'link'; leadsTo: 'file' | 'folder' | 'nowhere' | 'outside' }

export type ReadSource = { kind: 'none' } | { kind: 'row'; linkId: string } | { kind: 'disk' }
```

`occupant` and `source` differ in the cases that caused the link issues. At a symbolic link the occupant is the link and the source is the file it leads to. At an upload whose folder has since become a link, the occupant is the upload and the source is the file on disk.

- **It is strict.** A read that fails throws. When nothing is found in a folder store whose own folder is away, it throws the `CONFLICT` of `assertStoreFolderReachable`. "Nothing there" always means that.
- **Links are resolved here and nowhere else.** `look.ts` uses `resolve-inside.ts` and today's code from `indexed-place.ts`. Every kind of link that works today goes on working.
- **It never answers a policy.** Which paths a character may see stays with `lib/doc-edit` and S10. Those rules get `asked`, `entry` and `target`, the three paths they ask about now.

Pure functions in `volume/place.ts` replace the fourteen questions:

| Function | Replaces |
|---|---|
| `isFree(place)` for a new file: no occupant, `below` or `twin` | `destExists`, `pathTaken`, `uploadHoldingPath`, `findUploadHoldingPath`, `isPathHeld` |
| `isFreeForNewText(place)`: as above, but a row whose file is gone from disk does not hold the path (#1090) | `heldAgainstCreate`, `documentExists` |
| `entryOf(place)`: the row a move, copy or delete acts on | `findIndexedEntry`, `findFileEntry`, `findUploadApartFromDisk` |
| `uploadAt(place)` | `uploadedFileAt`, `findHeldUpload` |
| `occupant.kind` | `statDocument`, `isAtPath` |

`moveFileOnDisk` and `moveFolderOnDisk` keep their own last check, which must stand next to the system call.

S16.P14 makes the CLI's plans from a `Place`. It does not move the old questions to a file of their own, because S8.P19 deletes them.

A folder's listing is read once per operation: `lookAll(store, paths)` shares it, so an operation on a folder of thousands of files does not list the store for each.

### 5.4 The interface

`Expect`, `Refused`, `StoreVersion` and `OverwriteReason` are in `lib/database/repositories/doc-mount-expect.ts` (data), because `placeContent` takes them. `lib/mount-index/volume/types.ts` re-exports them and holds the rest:

```ts
export type Expect =
  | 'absent'                       // nothing may be there
  | { any: OverwriteReason }       // whatever is there, and why that is right
  | { version: StoreVersion }      // the file I read
  | { mtime: number }              // the same, from a client that holds only a time

export type Refused =
  | { ok: false; why: 'taken'; by: StorePath }
  | { ok: false; why: 'changed'; current: StoreVersion }
  | { ok: false; why: 'gone' }

export type Outcome<T> = ({ ok: true } & T) | Refused

export interface StoreVolume {
  readonly store: DocMountPoint
  look(path: StorePath): Promise<Place>
  read(place: Place): Promise<{ bytes: Buffer; version: StoreVersion }>
  put(path: StorePath, content: NewContent, expect: Expect): Promise<Outcome<Stored>>
  replace(place: Place, content: NewContent, expect: Expect, opts: { identity: 'keep' | 'new' }): Promise<Outcome<Stored>>
  remove(place: Place, expect: Exclude<Expect, 'absent'>): Promise<Outcome<{ removed: Occupant }>>
  move(place: Place, to: StorePath, expect: Exclude<Expect, 'absent'>): Promise<Outcome<Stored>>
  link(place: Place, to: StorePath, opts: { bindGroup: boolean }): Promise<Outcome<Stored>>
  makeFolder(path: StorePath): Promise<Outcome<{ made: StorePath[] }>>
  removeFolder(place: Place): Promise<Outcome<{ removed: Occupant }> | { ok: false; why: 'not-empty' }>
  moveFolder(place: Place, to: StorePath): Promise<Outcome<{ moves: MovedFile[] }>>
  list(folder: StorePath): Promise<VolumeEntry[]>   // strict; includes held uploads and folders that are only rows
}

export function openVolume(store: DocMountPoint): StoreVolume
```

- **The precondition is required.** A caller that means "whatever is there" says so with a reason, and a reviewer can see it. The reasons are S2's (`derived-copy`, `whole-by-request`, `seed`), and one is added for a removal: `delete-by-request`, when a person or the delete of a whole thing takes what is there. S2.P19 has already removed `unreviewed`. A caller that looked at the place first holds its version and sends that.
- **This is the one shape for a store precondition.** S9's index writer takes `Expect` and answers `Refused` (S9.P10). S2's `DocumentWriteMode` becomes a wrapper that maps onto it, and goes in S8.P32: `createOnly` is `'absent'`, `ifMtime` is `{ mtime }`, `overwrite` is `{ any }`. S2's rule that a changed file which was deleted is not made again stays, and is the answer `gone`.
- **A refusal is an answer; everything else throws.** `taken`, `changed` and `gone` are the only refusals that depend on timing. A bad path, an unsuitable name, an unreachable or closed store and a disk error are a `FileOpError`.
- **`StoreVersion`** is opaque to callers, and is plain JSON, so that a plan can carry it to a client and back (S16.P19). It has two parts. The entry part is the link id, content id and dates, or nothing when there is no entry. The disk part, in a folder store, is device, inode, size and time. The repository checks the entry part inside its transaction. The volume checks the disk part under its lock. `versionOfRow(row)` makes one from an entry alone, for the index writer.
- **`Stored`** carries the path really used, the link id, hash, size, type, `converted` and the new version.
- **`NewContent`** carries bytes, the type and name given, an optional caption, and `closedAs`. It also carries how to treat the bytes: `as: 'auto' | 'upload'`, `normalizeImages`, `extractText`.

What stays above the volume: the guard for a closed store (its callers ask, as now), the Inventory title lint, announcements, open documents and realtime publishing. What stays beside it: indexing, which `put` and `move` hand to today's functions until S9.P10 to S9.P12 replace them with the index writer. The volume does not take a lease itself until S9.P8, when `openVolume` takes the leased store.

**Slow work comes before the check.** `put` converts a picture before it takes the lock or opens the transaction. The precondition is checked with the write, never before the conversion.

### 5.5 The database volume and `placeContent`

`lib/database/repositories/doc-mount-place-content.ts` (data) holds one synchronous function. It runs inside the caller's transaction: S3's transaction door on the mount index (S3.P13).

```ts
export function placeContent(db: SyncDb, input: {
  at: { mountPointId: string; relativePath: StorePath }
  content:
    | { kind: 'text'; text: string; sha256: string; fileType: TextFileType }
    | { kind: 'bytes'; data: Buffer; sha256: string; storedMimeType: string; fileType: BlobFileType }
    | { kind: 'on-disk'; sha256: string; size: number; fileType: FileType }
    | { kind: 'same-as'; linkId: string; bindGroup: boolean }
  expect: Expect
  onto?: string                    // write to this link, wherever it is
  facts?: LinkFacts                // caption, given name and type, closedAs, dates
}): PlaceResult
```

It does these steps, in this order, for every writer:

1. Find the folder and make missing ones, in their stored spelling.
2. Check `expect`, and in a database store check that no folder or file is in the way.
3. Find or make the content row.
4. Insert or update the link.
5. Work out the policy flags.
6. Retire text and chunks that came from other bytes.
7. Carry the write to the names of a hard-link group.
8. Collect a content row nothing holds any more.

`linkBlobContent`, `linkDocumentContent`, `linkFilesystemFile` and `addLinkAt` keep their names and shape the arguments. Where the four differ today, the difference is stated at one place inside the function:

| Rule | Text, bytes | On disk | Same as another link |
|---|---|---|---|
| The path's spelling | the row's own | the disk's | the folder's stored one |
| Flags when nothing is said | from the text | open | the source's, then the new path's |
| Group members | written too | left to the indexer | not in one, unless asked |

`moveLink` uses steps 1, 2 and 5. The policy step runs inside the copy's transaction. Text written over a kept picture with an album record still changes the picture's bytes and leaves the record (`findPictureRecordLink`).

A row that closes a file keeps closing it. The order and the strictest-wins rule of `strictestPolicy`, `memberPolicy` and `flagsToClose` are carried over as they are. S9.P13 replaces the flags with reasons.

The rule for bytes that only the database holds stays in the repository. `HeldUploadError` and `replacesUpload` (S9.P2) are carried into `placeContent` as they are, and `Expect` does not take their place.

**Gate:** `__tests__/unit/lib/mount-index/place-content-chokepoint.test.ts` fails on SQL outside this file and the links repository that inserts into `doc_mount_file_links`, or sets `fileId`, `relativePath` or `mountPointId` on it. At the end of S8.P21 there is one `INSERT` into that table and one into `doc_mount_files`; today there are four and three. `swapStoreContents` (S11.P8) sets `mountPointId` for a whole store in one transaction. It is on the allowlist with that reason until S9.P12 moves it behind the index writer.

`DatabaseVolume` (`volume/database-volume.ts`) is then thin. It takes over the bodies of `database-store.ts`'s write, delete, move, copy and folder functions, which stay as named wrappers for the 19 files that call `writeDatabaseDocument`.

### 5.6 The folder volume

`volume/folder-volume.ts`, with two private modules.

**`volume/disk-file.ts` is the only code that changes a file or folder of a folder store.** It holds the calls now in `file-ops.ts`, `folder-ops.ts`, `scanner.ts` (`createFilesystemFolder`) and the store arm of `path-resolver.ts`. It uses `disk-write.ts` and `move-file-on-disk.ts`.

**`volume/held-uploads.ts`** holds the uploads a folder store keeps in the database. No data moves and no upload is written to the folder. Nothing outside `volume/` may ask whether a file is a held upload. Code that reads or deletes one goes through `read` and `remove`. An explicit upload to the database (`assetStorage: 'database'`) is `NewContent.as: 'upload'`, which the folder volume files there and the database volume keeps as bytes.

**One lock.** `lib/utils/shared-lock.ts` (core) adds a lock with two modes per key, on the same `processSingleton` rules as `createKeyedLock`:

```ts
export function createSharedLock(name: string): {
  shared<T>(key: string, fn: () => Promise<T>): Promise<T>
  exclusive<T>(key: string, fn: () => Promise<T>): Promise<T>
}
```

`volume/disk-lock.ts` builds the disk lock from it:

- A change to files holds the store in shared mode and each file by the `foldDiskPath` of its real path. Two files are locked in sorted order, so two moves cannot wait for each other.
- A change to a folder holds the store in exclusive mode. A waiting exclusive holder goes before later shared ones, so saves cannot starve it.
- The order is fixed: S9's lease, then this lock (the store, then files), then `withIndexPathLock`, then the database transaction. Nothing inside a lock takes one further out.
- No conversion of a picture, model call or request to another process runs inside it. The wait is logged after 5 seconds.

S9's lease (S9.P7) stands beside this lock and does not replace its store level. They answer different questions. The lease says who may work on a store, and refuses. The disk lock puts changes in order, and waits: a folder move has to wait for the saves under way in it. The lease uses `createSharedLock` to wait for writes to end.

**The lock is only as wide as the process.** That is why S8.P24 needs S4.P18: once the job child refuses store writes, the server is the only process of Quilltap that writes these folders.

**Gate:** `__tests__/unit/lib/mount-index/disk-door.test.ts` fails on a call that changes the disk (`writeFile`, `unlink`, `rename`, `rmdir`, `rm`, `link`, `symlink`, `copyFile`, `mkdir`, `writeFileAtomic`) in store code outside `disk-file.ts`, `disk-write.ts`, `move-file-on-disk.ts`, `conversion.ts`, `sync/apply-disk.ts` and `sync/manifest.ts`. Each exception has a reason. Today there are 40 such lines in 7 files, not counting `writeFileAtomic`.

### 5.7 Copy, move and hard link between volumes

`volume/transfer.ts` has `copyBetween`, `moveBetween` and `linkBetween`. `moveBetween`:

1. Look at both places. Refuse a name that does not suit the content.
2. In one volume, or between two of one kind, call `source.move`. Database rows move as rows, files on disk go through `moveFileOnDisk`, and held uploads move as rows.
3. Otherwise `read` the source, `put` it with `'absent'`, then `remove` the source with the version that was read.
4. If the source is `changed` or `gone`, remove the copy with the version `put` answered, and answer `changed`.

Step 3 runs for one file or for many. A folder is read and stored whole before the first source goes. A captioned upload is still refused when the destination cannot keep a caption.

`file-ops.ts` keeps its exports (`copyFile`, `moveFile`, `linkFile`, `writeFile`, `deleteFile`), which hold the guard, open documents and publishing. Its four arms and `writeDestBytes`, `deleteAtSource`, `deleteAtDest`, `computeDestSha256`, `hardLinkDbToDb` and `moveHeldUpload` go.

### 5.8 Replace

`volume.replace` is the general form of §5.1's upload replace and of the forced overwrite:

- `identity: 'keep'` writes onto the link at the place. In a database store that is one transaction. On disk it is a checked rename over the file, then the index.
- `identity: 'new'` adds the new link and removes the old one in one transaction. It exists for the portrait. A folder store refuses it for a file on disk.

**Gate:** `__tests__/unit/architecture/replace-order.test.ts`, which S11.P6 owns. It fails when a function deletes from a repository or a store and then writes to the same one. S8.P5 takes this spec's sites off its list, and S8.P28 teaches it the volume's names (`remove`, `put`, `replace`). There is no second test for this rule.

### 5.9 The kind of store is asked in one place

`architecture/store-kind-baseline.json` lists each file and how many lines ask for the kind of store or for where a file's bytes are. `__tests__/unit/architecture/store-kind-ratchet.test.ts` fails when a count rises, when it falls and the file is not updated, and when a new file appears. It starts at S8.P16's measured values.

Files that keep the question, each with a reason: `volume/`, `capabilities.ts`, `store-admin.ts`, `conversion.ts`, `scanner.ts`, `watcher.ts`, `sync/`, and code that only shows the kind to a person (`lib/folder-browser`, `lib/library`, the Almanack) or validates it. `isFilesystemMount` and `isDatabaseBacked` end with one definition, `isFolderStore`, in `capabilities.ts`.

### 5.10 The five questions

1. **What can change while this runs?** Every change carries what it expects, checked with the change. Conversion of a picture happens before the check.
2. **What if a step fails?** `lookAt` and `list` throw. The new file is stored before the old one goes. A replaced file that cannot be written is untouched.
3. **Who else writes, reads or keeps a copy?** Routes, tools, bridges, imports and vault writers all meet in `placeContent` or `disk-file.ts`. Thumbnails, chunks and open documents follow as they do now. S6 and S9 make them follow by rule.
4. **Where else does this run?** S8.P1 to P12 work with today's job child. S8.P22 waits for S4.P20, and S8.P24 for S4.P18. Older rows, such as an upload filed under a link or a file and folder at one path, are cases of the contract suite.
5. **Zero, two, many, huge, slow?** The root path, two spellings, two moves in opposite directions, a folder of 5,000 files with one listing, and a disk that does not answer (the wait is logged).

### 5.11 What is deleted

- The fourteen questions of §1, `indexed-place.ts`'s exports outside `volume/`, and `database-store.ts`'s private copy of the path cleaner.
- `store-path-fold.ts`, `relative-path.ts` and `findAndPrepareOverwrite`'s delete.
- `ResolvedPath`'s `absolutePath`, `diskRelativePath`, `entryPath`, `entryRelativePath` and `entryOutsideBase` for a path in a store, replaced by `place`. The legacy directory gets its own type, `LegacyPath`, which keeps `absolutePath`.
- `writeFileWithMtimeCheck`, `moveResolvedFile`, `deleteResolvedFile` and `runFileWriteSerialized` for stores.
- `MtimeConflictRollback`, `PathTakenRollback` and `PathGoneRollback`, the message test in `isWriteConflict`, and `DatabaseStoreError`. Its codes become `Refused` or `FileOpError`. S2's `DocumentWriteMode`, once nothing takes it.
- About two thirds of "Paths inside a store" and "Writing bytes into a store" in the rules file, which tell a caller which question to ask.

## 6. Phases

Each phase is one change and leaves the tree releasable: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, the unit and integration suites. Failing tests come first. Every phase with a **B** flag gets a CHANGELOG entry, and the rules file means `docs/developer/rules/document-stores.md`.

**S8.P1 Which files are in a folder.** Closes L160, L169. `moveFolderRows` is fixed here and not in S9.P11.
- What: `lib/mount-index/folder-members.ts`; `folder-ops.ts` (`under`, `readFolderTree`, `unindexedFilesUnder`, `intoItself`, `uploadsHeldUnder`, `folderIsOnlyRows`); `folder-store-index.ts` `moveFolderRows`; `folder-paths.ts` `ensureFolder`; `file-ops.ts` `samePathIgnoringCase`.
- Needs: nothing.
- Tests first: `__tests__/integration/lib/mount-index/folder-twins.integration.test.ts`. In a database store with `Café/a.md` and `CAFÉ/b.md`, a recursive delete, a copy and a move to another store of `Café` leave `CAFÉ/b.md` alone. The same for `Lore` and `lore` on disk; that case is skipped where the temporary folder ignores case, so CI on Linux runs it. `folder-paths.test.ts`: in a job scope, `ensureFolder('CAFÉ')` after `Café` asks for a new folder.
- Docs: rules file. Flags: B. Size medium, risk medium.

**S8.P2 A move between kinds checks its source.** Closes L158.
- What: `file-ops.ts` (`readSourceBytes`, `deleteAtSource`, `moveFileUnpublished`, `moveFilesBetweenStorage`); `move-file-on-disk.ts` `unlinkUnchanged`; `deleteWithGC` and `deleteDatabaseDocument` with `onlyIf`.
- Needs: nothing.
- Tests first: `__tests__/integration/lib/mount-index/move-between-kinds.integration.test.ts`. Save the source while the destination is being stored, in both directions and for a folder's second file. The move answers `CONFLICT`, the newer text is at the source, and the copy is gone. A caption changed meanwhile is kept too.
- Docs: rules file, `docs/developer/API.md` (`move-file`, `move-folder`). Flags: B. Size medium, risk medium.

**S8.P3 Uploads honor both preconditions.** Closes L163, L164.
- What: `linkBlobContent` overloads; `storeMountFile`; the `PUT` files route is unchanged.
- Needs: nothing.
- Tests first: `store-file.test.ts` and `__tests__/integration/lib/mount-index/upload-preconditions.integration.test.ts`. A `PUT` with `force` and an old `expected_mtime` over a picture answers 409, in a database store and over a held upload. Two creates of one path without `force`, started together, leave the first and answer the second `DEST_EXISTS`, for text and for bytes. The `mtime` answered can be sent back at once.
- Docs: rules file, `API.md`. Flags: B. Size medium, risk medium.

**S8.P4 Replace by upload keeps the file.** Closes L159, L167, L168.
- What: `lib/files/replace-stored-file.ts`; `onto` in `linkBlobContent` and `storeMountFile`; `overwrite-utils.ts`; `shared.ts` `saveFileEntry`; `chat-files.ts`; the sentence in `web/src/app/surfaces/document/file-conflict-dialog.ts`.
- Needs: S8.P3. It runs before S11.P6, so its two sites never enter that gate's list. If S11.P6 is there, this phase takes them off.
- Tests first: `__tests__/integration/lib/files/replace-by-upload.integration.test.ts`. A store whose write throws leaves the old file, its bytes and its id. After a replace the id is the same, a message in another chat still finds the file, and its subjects hold both chats. A changed type changes the name and not the id. A caption of the old picture is gone.
- Edited tests: `chat-files-conflict-alias.test.ts` ("replace removes that file"), `overwrite-utils.test.ts`, `shared-link-meta.test.ts`, and the entry for `overwrite-utils.ts` in `deletes-close-open-documents.test.ts`. They state the old behavior.
- Live: replace a picture that two chats show (§7). May be deferred.
- Docs: `help/file-uploads.md`, `help/project-files.md`, rules file, `API.md`. Flags: B W. Size medium, risk medium.

**S8.P5 The portrait and the summary.** Closes no further item; it finishes L159's class.
- What: `mintNewLink`; `character-vault-bridge.ts`; `conversation-summary-vault-bridge.ts`. Both leave the list of `replace-order.test.ts`. This phase adds no gate of its own.
- Needs: S8.P4, S11.P6 (it owns the gate and lands first).
- Tests first: a failed write leaves the earlier portrait and the earlier summary. A summary whose title is unchanged keeps its plain name.
- Docs: rules file. Flags: B. Size small, risk low.

**S8.P6 Sync names twins in the store.** Closes L165.
- What: `walk-store.ts` `collisions`; `sync/index.ts`.
- Needs: nothing.
- Tests first: `walk-store.test.ts` with `Café.md` and `CAFÉ.md`: one entry, one collision named. `orchestrator.test.ts`: the run reports it, and neither side of that path is changed or deleted.
- Docs: `help/cli-sync.md`, rules file. Flags: B. Size small, risk low.

**S8.P7 One path is a file or a folder.** Closes L161.
- What: `assertRoomInStore` and its callers in §5.1; the importer's next free name; a list of existing pairs in `lib/tools/almanack/phase4-scriptorium.ts`.
- Needs: S8.P1.
- Tests first: `__tests__/integration/lib/mount-index/file-or-folder.integration.test.ts`. Moving `map.pdf` to `Lore` where a folder `Lore` is, making a folder at a file's path, and writing `Lore.md/a.md` below a file are refused, and nothing is left behind. A file already in such a pair can be saved, moved and deleted. An import of a pair files the second under a free name and warns.
- Docs: rules file, `help/scriptorium.md`, `API.md`. Flags: B. Size medium, risk medium.

**S8.P8 A broken link can be deleted.** Closes L170.
- What: `deleteFileUnpublished`; `core/delete.ts` `deleteDocument`; `delete-stored-file.ts` `deleteStoreFileAtPath`.
- Needs: nothing.
- Tests first: `symbolic-links.integration.test.ts`: the browser's delete and `deleteDocument` remove a broken link, and a file can then be made there.
- Docs: rules file. Flags: B. Size small, risk low.

**S8.P9 Album saves ask the guard.** Closes L171.
- What: this phase owns the guard call in the three album writers; S10.P8 builds on it and adds only the archived owner. `runAlbumSave` and its three callers; the two save routes; `store-write-guard-chokepoint.test.ts`, which gains a tree-wide search for callers of `linkBlobContent`, with an allowlist.
- Needs: nothing.
- Tests first: `album-saves-real-store.test.ts`: a save into a disabled or converting store is refused and nothing is stored. The user's gallery and a character's album still take a picture when disabled, and not during a conversion.
- Docs: rules file. Flags: B. Size small, risk low.

**S8.P10 A hard link is one or it fails.** Closes L172.
- What: `addLinkAt` with `bindGroup`; `copyDatabaseFile`; `linkFileUnpublished`; the importer's warning.
- Needs: nothing.
- Tests first: `file-ops-store-rules.test.ts`, against a real database with the source removed before the bind: the call fails and no second file is left. The same on disk with a bind that throws.
- Docs: rules file. Flags: B. Size small, risk low.

**S8.P11 A folder move is one transaction.** Closes L166.
- What: `moveFolderTree` in the links repository, listed as parent-only in `method-classification-guard.test.ts`; `moveDatabaseFolder`.
- Needs: S8.P1. It runs before S1.P24 and S3.P13, so it reads with its own statement inside `db.transaction`; S3.P13 later moves that call to the transaction door.
- Tests first: `database-store-folders.test.ts`, on real SQLite. A failure on the third file leaves the folder and every file at the old path. A listing that cannot be read throws, and nothing moves. A folder of 5,000 files moves with one listing.
- Docs: rules file. Flags: B. Size medium, risk medium.

**S8.P12 A save keeps the old text until the new is whole.** Closes L162.
- What: `disk-write.ts`; `writeFileWithMtimeCheck`; `writeFsFileBytes`; the scan's log line for `.qtkeep`.
- Needs: nothing.
- Tests first: `__tests__/unit/lib/mount-index/disk-write.test.ts` on a real folder with a write that fails partway: the old text is there for a file with one name, with two names, through a link, and in a folder that takes no new files. Both hard-linked names hold the new text after a good save. The permission bits stay. A read during a save gets the old or the new text for a file with one name.
- Live: save a file that is open in another editor (§7). May be deferred.
- Docs: rules file, `help/scriptorium.md` (Finder tags). Flags: B !. Size medium, risk high.

**S8.P13 The path types.**
- What: `lib/paths/store-path.ts`, `lib/paths/file-op-error.ts`; the importers of the old modules, one of them in `web/` (`library-source.ts`); `lib/cli-core/index.ts` and its bundle; the CLI's `cleanStorePath` calls `parseStorePath`; two baseline entries go. This phase owns the move of the path fold, the path cleaner and `FileOpError`; S17.P23 leaves them out.
- Needs: nothing.
- Tests: the cases of `store-path-fold.test.ts` and the path cases of `path-utils.test.ts` move with the code.
- Docs: rules file. Flags: n W C. Size medium, risk low.

**S8.P14 Store code takes `StorePath`.**
- What: `lib/mount-index`, `lib/documents`, `lib/doc-edit` and the mount-index repositories take and answer the type; the chokepoint test, with the rest of the tree in its allowlist.
- Needs: S8.P13. Flags: n. Size large, risk low.

**S8.P15 The rest of the tree uses `StoreKey`.**
- What: the paths compared with `toLowerCase()` in `lib/characters/archive-service.ts`, `lib/atlas/prompt-section.ts`, `lib/services/aurora-notifications/core-whisper.ts`, `lib/photos`, `lib/research/pictures.ts`, `lib/tools` and `lib/subprompts`. The dispatcher's and the job child's own keys went with S4.P19 and S4.P20. Any that is still there gets `storeKey` here.
- Needs: S8.P14.
- Tests first: for the archive's "is this file in the bundle" and the Atlas's key, two files that differ only in an accented letter's case are two.
- Docs: rules file. Flags: B. Size medium, risk low.

**S8.P16 The contract suite.**
- What: `__tests__/helpers/store-contract.ts` and `__tests__/integration/lib/mount-index/volume-contract.integration.test.ts` (§7), run against today's functions through a small adapter. A case that differs from the design is an expected failure that names its phase. The kind ratchet and its baseline.
- Needs: S8.P1, S8.P2, S8.P3, S8.P4, S8.P5, S8.P6, S8.P7, S8.P8, S8.P9, S8.P10, S8.P11, S8.P12. Flags: n. Size large, risk low.

**S8.P17 `lookAt` and `Place`.**
- What: `volume/{types,look,place}.ts`; `doc-mount-expect.ts` with `StoreVersion` and `versionOfRow`; the fourteen questions become one-line calls over them.
- Needs: S8.P14, S8.P16, S1.P16 (documents and blobs throw), S1.P24 (links, folders and stores throw).
- Tests: the look table of the contract suite. Flags: n. Size large, risk medium.

**S8.P18 The document core and the tools ask `lookAt`.**
- What: `lib/documents`, `lib/doc-edit` and `lib/tools/handlers/doc-edit` stop calling the old questions. A broken link can be renamed and moved.
- Needs: S8.P17.
- Tests first: `symbolic-links.integration.test.ts`: renaming a broken link renames the link.
- Docs: rules file. Flags: B. Size medium, risk medium.

**S8.P19 Everyone else asks `lookAt`, and the old questions go.**
- What: `lib/mount-index`, `lib/files`, `lib/photos`, `lib/console-engine`, `server/routes`. The fourteen names are deleted, and the store-path test forbids them. S16.P14 comes later and makes its plans from a `Place`.
- Needs: S8.P18.
- Tests that import a deleted function are moved to `lookAt`, with the same cases. Docs: rules file. Flags: n, with those edits. Size medium, risk medium.

**S8.P20 `placeContent` for text and uploads.**
- What: `doc-mount-place-content.ts`; `linkDocumentContent` and `writeBlobLink` call it. `Expect`, `Refused` and `OverwriteReason` in `doc-mount-expect.ts`, which `database-store.ts` re-exports for S2's mode. `mergeBase` and the replay origins are gone by now (S4.P20), so they are not carried over.
- Needs: S8.P11, S8.P16, S8.P17, S2.P14 (the write mode), S3.P13 (the transaction door on the mount index), S4.P20 (the replay-only options are gone).
- Tests: a golden comparison. For each case of the contract suite, the rows written before and after the change are equal, apart from ids and times. Flags: n !. Size large, risk high.

**S8.P21 `placeContent` for files on disk, second links and moves.**
- What: `linkFilesystemFile`, `addLinkAt`, `moveLink`, `moveFolderTree`; the refusal to write over a held upload, carried in as it is; the chokepoint test of §5.5, with `swapStoreContents` on its allowlist until S9.P12.
- Needs: S8.P20, S9.P2 (`HeldUploadError`), S11.P8 (`swapStoreContents`, so that the gate sees it).
- Tests first: a copy and its policy are stored together, as one act. A link moved to `lore/a.md` where the folder is `Lore` is stored as `Lore/a.md`.
- Docs: rules file, `DDL.md` (who writes the table). Flags: B. Size medium, risk medium.

**S8.P22 Preconditions are required in the repository.**
- What: `Expect` and `Refused` on the four writers, `deleteWithGC` and `moveLink`; the room check of S8.P7 moves inside; every caller handles the union, held by the type checker and by an ESLint rule against an unused answer. `DocumentWriteMode` becomes a wrapper that maps onto `Expect` (§5.4), and the reason `delete-by-request` is added. S9.P10 takes this shape for the index writer, and S5.P23 its precondition for prompts, scenarios and subprompts.
- Needs: S8.P21, S1.P12 (these writes throw on failure), S2.P19 (every document write states its mode, and `unreviewed` is gone), S4.P20 (a buffered write has no answer to give, and the line merge is gone).
- Tests first: a file that arrives between the check and the write is refused inside the transaction, for each writer. A file that was read and then deleted answers `gone` and is not made again.
- Gate: `document-write-mode-chokepoint.test.ts` (S2.P14) also lists the files that may use `{ any }`, by reason.
- Docs: rules file. Flags: B. Size medium, risk medium.

**S8.P23 The database volume.**
- What: `volume/database-volume.ts`, `volume/open.ts`; `database-store.ts` becomes wrappers.
- Needs: S8.P17, S8.P22.
- Tests: the contract suite runs on the class. Flags: n. Size medium, risk medium.

**S8.P24 One lock and one writer for a folder's disk.**
- What: `shared-lock.ts`, `volume/disk-lock.ts`, `volume/disk-file.ts`; the disk calls of `file-ops.ts`, `folder-ops.ts`, `scanner.ts` and `path-resolver.ts` move there; `disk-door.test.ts`.
- Needs: S8.P12, S4.P18 (the job child refuses store writes). S9.P7 comes later and sets its lease outside this lock (§5.6).
- Tests first: a save and a delete of one file, a save and a folder move, and two moves in opposite directions, started together, each end as if one had run after the other, and none hangs. An exclusive holder is served while saves keep arriving. `shared-lock.test.ts`.
- Live: move a file and a folder between the two kinds of store, and rename a linked folder (§7). May be deferred.
- Docs: rules file. Flags: B !. Size large, risk high.

**S8.P25 The folder volume.**
- What: `volume/folder-volume.ts`, `volume/held-uploads.ts`.
- Needs: S8.P22, S8.P24.
- Tests: the contract suite runs on the class. A read whose `stat` changes during it reads again. Flags: n. Size large, risk medium.

**S8.P26 One copy, one move, one hard link.**
- What: `volume/transfer.ts`; `file-ops.ts` loses its arms and helpers (§5.7).
- Needs: S8.P23, S8.P25.
- Tests: the contract suite's pairs (each kind to each kind); `file-ops-copy-move.test.ts` and `file-ops-store-rules.test.ts` keep passing. The unverified index-step candidate is tested here. If its test fails, its fix is a commit of its own with flag B.
- Live: as S8.P24, again. May be deferred.
- Docs: rules file. Flags: n !. Size large, risk high.

**S8.P27 Folders in the volumes.**
- What: `makeFolder`, `removeFolder`, `moveFolder`, `list`; `folder-ops.ts` keeps the guard, uses, open documents and publishing. `list` stands on `listLinks`, which leaves the extracted text out. S10.P13's enumerator is built on `list`.
- Needs: S8.P26, S13.P22 (`listLinks`), S1.P24 (a failed listing throws).
- Tests: the folder cases on both kinds, with a listing that fails: the folder's row stays. The unverified `.DS_Store` candidate is tested here; if `.DS_Store` stops a folder's removal, files that `isOsCruftName` names go with their folder. Docs: rules file. Flags: B. Size medium, risk medium.

**S8.P28 Uploads and replaces go through `put` and `replace`.**
- What: `storeMountFile` shapes a `put`; `replaceStoredFile`, the bridges and the album saves call the volume. `storeMountFile`, `writeFile`, `copyFile` and `deleteStoreFileAtPath` take an optional `expect` from their caller, which S16.P19 passes on from a plan. An `expected_mtime` sent for a file that is no longer there answers 409, as an edit of a document does.
- Editors: the custom tools editor sends `expected_mtime` and keeps what was typed after a 409. When the file is gone it now says so and offers to save it again. The Library opens text through Document Mode, which has its own answer (S10.P17). A spec covers each: a stale save writes nothing and the typed text stays.
- Needs: S8.P23, S8.P25.
- Tests first: that `PUT`, on both kinds, makes no file.
- Gate: `replace-order.test.ts` learns the volume's names.
- Docs: rules file, `API.md`, `help/custom-tools.md`. Flags: B W. Size medium, risk medium.

**S8.P29 The document core stands on the volume.**
- What: `core/{read,write,move,delete}.ts` call the volume. `ResolvedPath` carries a `Place`; the four path fields and the store arm of `path-resolver.ts` go; `LegacyPath`.
- Needs: S8.P26. S10.P15 to S10.P17, which rebuild the document verbs, come after it.
- Tests: `core.test.ts`, `write-document-create-only.test.ts` and the integration suites under `documents/` pass. Tests that build a `ResolvedPath` by hand use a helper. Flags: n, with those edits. Size large, risk medium.

**S8.P30 The kind question leaves the domain and tool code.**
- What: the baseline entries under `lib/tools`, `lib/characters`, `lib/photos`, `lib/files`, `lib/file-storage`, `lib/themes`, `lib/console-engine`, `lib/pascal` and `lib/research`.
- Needs: S8.P28, S8.P29. Flags: n. Size medium, risk low.

**S8.P31 The kind question leaves the routes, jobs and transfer code.**
- What: the baseline entries under `server/routes`, `lib/background-jobs`, `lib/startup`, `lib/import`, `lib/export`, `lib/search-replace` and `lib/api`. What is left is the reviewed list of §5.9.
- Needs: S8.P30. Flags: n. Size medium, risk low.

**S8.P32 Remove what was replaced.**
- What: what remains of §5.11: `DatabaseStoreError`, S2's `DocumentWriteMode` (its callers send an `Expect`, and its gate counts the reasons there), the wrappers with no caller, `isWriteConflict`'s message test, the last allowlist entries. The rules file's sections on writing bytes and on paths are rewritten to the interface.
- Needs: S8.P31.
- Tests that name a deleted error use its replacement. Flags: n, with those edits. Size medium, risk low.

### S8.P33 Cases left by S8.P2, S8.P3

Flags: B. Closes L309, L310. Needs S8.P2, S8.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L309** (a fault; its test fails first, and it gets an issue). From S8.P2. In lib/files/stray-files.ts, fileIntoUploads reads a loose file, stores the copy in Uploads (a picture is converted first), then calls fileStorageManager.deleteRaw on the path, so a save made in between is lost. discardFile has the same fault over a longer gap: a file judged a duplicate, or counted as unique, by partitionStrayFiles is deleted by path after every earlier file has been settled, without asking whether it is still the file that was judged. Terminals start in files/, so a program may well be writing there. Remove only what was read or surveyed: look at the file before its bytes are read (seeOnDisk in lib/mount-index/move-file-on-disk.ts, or size and modification time carried from the survey for a discard) and remove it with a check like unlinkUnchanged, through one helper used by both functions. A changed file stays, is reported in the outcome's errors, and is offered again by the next survey. Tests that must fail first, in __tests__/unit/lib/files/stray-files.test.ts or an integration test on a real folder: (1) mode 'file', the loose file is saved again while writeUserUploadToMountStore runs: the newer text is still on disk and the file is named in errors; (2) a duplicate is overwritten with new bytes after the survey and before its removal: it is kept. When the issue is filed, put its number in the last paragraph of the S8.P2 outcome in docs/developer/features/refactor-5-1-store-volume.md, which now says only that the case is in no phase.

2. **L310** (a fault; its test fails first, and it gets an issue). From S8.P2. Have the planner's actions carry what the walk saw. removal() in lib/mount-index/sync/planner.ts: the sha256, and for the store side the content id, the caption's time and the path (add to SyncAction and to walk-store.ts what is missing). A disk-side create or modify: the disk file's walked sha256, or that nothing was there (an expectedDiskSha256 beside expectedStoreSha256). Store side, applyStoreAction case 'delete' in lib/mount-index/sync/apply-store.ts: pass onlyIf (fileId, descriptionUpdatedAt, mountPointId, relativePath) to deleteWithGC and throw StoreRaceError when it answers changed. Disk side, in lib/mount-index/sync/apply-disk.ts: removeDiskFile takes seeOnDisk, hashes the file, compares it with the walked sha256, then calls unlinkUnchanged, and a file already gone is still no error; applyDiskAction's create and modify hash what is at the path and compare it with the walked state immediately before the rename, and a create refuses a file that has arrived. Treat the sidecar the same way in the delete and in writeDiskSidecar. A mismatch throws, so the action is marked failed and the manifest keeps the old record for the next run. Tests that must fail first, in __tests__/integration/lib/mount-index/sync/engine.integration.test.ts (and apply-store.test.ts): a file deleted on one side and edited on the other between the walk and the apply is kept with its newer text, in both directions; a disk file edited, or one that arrives, between the walk and a disk-side modify or create is kept; a caption or sidecar changed meanwhile is kept too; the next run sees the edit. Docs: document-stores.md rules, and help/cli-sync.md if it describes deletions or conflicts. S8.P22 later turns the onlyIf into an Expect version, so the walked version must not be replaced there by { any: 'delete-by-request' }.

3. From S8.P3. In docs/developer/API.md, the bullet that begins '`write-file` and `copy-file` without `force`, and `move-file` always': change 'a copy between two database stores that meets such a file' to 'a copy or a move within one database store, or between two, that meets such a file'. In the 5.1-dev CHANGELOG line that begins 'Storing, copying or moving a file into a database-backed store', limit the claim to storing a file, and to copying or moving one from a folder-backed store. No code or test change. When S8.P22 makes moveLink and addLinkAt answer 'taken', the exception in API.md can go.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S8.P34 Cases left by S8.P4, S8.P1

Flags: B. Closes L337, L338, L339, L340, L341. Needs S8.P4, S8.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L337** (a fault; its test fails first, and it gets an issue). From S8.P4. In a database store, linkBlobContent (lib/database/repositories/doc-mount-file-links.repository.ts) moves every hard link of the group to the new bytes, and fanOutGroupFileId / retireDerivedBlobState clear the other names' extracted text and chunks (extractionStatus 'none'). storeMountFile then calls extractBlobText and reindexSingleFile for the written link only. The other names have no text for the document tools, search or characters until backfillUploadBlobText runs at the next start or an operator re-indexes the store. This happens on a replace by upload and on an ordinary forced overwrite. Fix in storeMountFile's blob branch (lib/mount-index/store-file.ts): have linkBlobContent answer the group members it retired, run extractBlobText for each one whose path is extractable (it is already conditional on the content held), or convert once and record the same text on each, then re-chunk them and queue embedding in each store they are in. reindexLinkGroupSiblings (lib/mount-index/link-groups.ts) alone is not enough: for a blob it only chunks text already on the link, so with none there it answers 'textless'. A failure on another name is logged and does not fail the upload. S9.P4 clears stale text on the text branch and makes late extraction conditional, but does not derive the new text, so check its changes first if it has landed. Test that must fail first, in __tests__/integration/lib/files/replace-by-upload.integration.test.ts: a text upload kept as a blob (and a PDF or DOCX with the converter mocked) has a hard link in a second store; replace it, then in a second case force an overwrite at its path; without a restart, both links must have the new extractedText, extractionStatus 'converted' and chunks of the new text. Add a CHANGELOG line.

2. **L338** (a fault; its test fails first, and it gets an issue). From S8.P1. In readFolderTree (lib/mount-index/folder-ops.ts), a folder row with no directory under the asked folder is taken as an empty folder of its own unless twinFolders has it, and twinFolders is built only from folders that hold indexed files. The index has one row for Lore/Empty and lore/Empty, spelled Lore/Empty when Lore was indexed first. When the last file of lore/Empty has been deleted through Quilltap, the row stays until the next scan, and a copy of Lore, or a move of it to another store, makes Empty at the destination. For such a row, ask the disk whether the directory stands under the twin's spelling of the folder, and leave the row out if it does; a row that stands for an upload kept in the database, or for a folder that is only rows, must still be listed. Failing test first, in __tests__/integration/lib/mount-index/folder-twins.integration.test.ts (itOnTwinDisk): make the twins with a file lore/Empty/x.md, scan, check that the folder row is spelled Lore/Empty, delete the file with deleteFile (file-ops.ts) and do NOT scan again (a scan prunes the row, and an empty directory that never held an indexed file gets no row, so the test would pass without the fix). lore/Empty must still be on disk. Then copy Lore to the other store as Kept and expect no Kept/Empty among its folder rows; the same for a move. Then strike the line in the S8.P1 outcome that leaves this case. Take it together with n 532, which is the same fault in a rename.

3. **L339** (a fault; its test fails first, and it gets an issue). From S8.P1. On a disk that keeps letter case, moveFolderWithinMount (lib/mount-index/folder-ops.ts) lets Other be moved to lore while Lore holds files. moveFolderRows then calls moveFileLink (lib/mount-index/folder-store-index.ts), which finds the entry of Lore/a.md at lore/a.md, takes it for the watcher's copy of the moved file, and deletes it with its caption, chunks and history. Refuse the move with DEST_EXISTS before the disk is changed, by the question planFolderTransfer already asks: does any link of the store lie inside toAt by the index's rule (isInsideStoreFolder)? Put that question in one helper that both use. Leave out links that are members of the folder being moved, so that a rename that changes only the letter case, and a move of Lore into lore/Inner, still work. Failing test first, in __tests__/integration/lib/mount-index/folder-twins.integration.test.ts (itOnTwinDisk): with Lore/a.md (captioned) and Other/a.md scanned, moveFolder from Other to lore in the same store is refused with DEST_EXISTS, both files stay where they were on disk, and the entry of Lore/a.md keeps its id and caption. Update the S8.P1 outcome in docs/developer/features/refactor-5-1-store-volume.md, which says a move within one store does not ask this, and the rules file document-stores.md.

4. **L340** (a fault; its test fails first, and it gets an issue). From S8.P1. In leaveRowToTwin (lib/mount-index/folder-store-index.ts), fs.stat(...).then(..., () => false) takes every disk error for 'the other folder is not there', and the caller ('folder-removed' in applyChange) then deletes the one folder row that the other folder's files are filed under. Treat only ENOENT and ENOTDIR as absent, as entryAt in lib/mount-index/folder-members.ts does (share that check). On any other error keep the row, log a warning, and leave it for the next scan; do not throw, because the folder has already gone from the disk. Failing test first, in a unit test of folder-store-index with a mocked stat so that it runs on any disk: a 'folder-removed' for Lore while an entry lore/b.md exists and stat of lore rejects with EACCES or EIO deletes no folder row; with ENOENT the row goes.

5. **L341** (a fault; its test fails first, and it gets an issue). From S8.P1. In moveFolderRows (lib/mount-index/folder-store-index.ts), rows are matched by their spelling, but the index has one row for Lore/Only and lore/Only. On a disk that keeps case, renaming Lore to Legends carries the row Lore/Only, which stood for lore/Only, to Legends/Only; moving Lore into lore/Inner makes giveRowsToTwin respell a row of Lore's own subfolder (Lore/Solo) as lore/Solo. Each then lists an empty folder that is not on disk until the next scan. After the move, ask the disk about each row below the folder: carry it to the new path only if that directory is there (or the row stands for an upload kept in the database or for a folder that is only rows), and otherwise leave it to the twin, or drop it when neither has it. Failing tests first, in __tests__/integration/lib/mount-index/folder-twins.integration.test.ts (itOnTwinDisk): the plain rename test ('a rename in the store leaves the entries of the other') also asserts foldersOf(shelf) has no Legends/Only, and the 'moved into the other' test, with a subfolder only Lore has, asserts there is no lore/Solo. Take it together with n 526, the same fault in a copy.

6. From S8.P1. In __tests__/integration/lib/mount-index/folder-store-paths.integration.test.ts, diskTakesBothForOne chooses its probe by whether the typed name has the composed capital letter (U+00C9). The spelling 'in both, through a linked folder' is a capital E followed by U+0301, so the probe is a small e with U+0301 and asks only about the Unicode form. A case-sensitive APFS volume folds form but not letter case, so the probe says one file where the typed name is a second one, and 'is written over by force in both, through a linked folder' fails. Make the probe differ from the upload's letter in the same ways as the typed name does (for that spelling, a capital E with U+0301), for example by taking the accented letter out of the typed name. Test only, no code change. Check it on a case-sensitive APFS image, where the case fails now, and on the ordinary macOS disk.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S8.P35 Cases left by S8.P4, S8.P1

Flags: B. Closes L380, L381, L382. Needs S8.P4, S8.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L380** (a fault; its test fails first, and it gets an issue). From S8.P4. In the PUT handler of server/routes/v1/mount-points/[id]/files/[...path]/route.ts, treat a multipart upload with `force` that lands on an existing file with other bytes as a replacement: the id, tags, subjects and folder stay, and the caption, described text, dimensions, generation record and cached thumbnails go. Use replaceStoredFile (lib/files/replace-stored-file.ts) or a shared part of it, not a second copy of the rule. JSON writes (editors, custom tools, base64) stay ordinary overwrites, so bug 155 still holds. The CLI's multipart write goes to the separate `write-file` action, which API.md documents as keeping the caption: leave it as it is. Points to watch: (1) look the existing link up at the path the store will keep, since map.png is stored as map.webp, with a strict read; (2) replaceStoredFile does not read expected_mtime, and this route must still answer 409 for a stale one; (3) `onto` stores a blob, so a native-text document must stay a document and go through the document write. An SVG drawing is such a document but carries a caption, and the ordinary write keeps it (linkFacts in storeMountFile, linkDocumentContent), so it must be cleared for a replaced drawing: either take replaceStoredFile's path, whose svgAsDocument turns the blob back into a document, or clear the caption in the same write; (4) replaceStoredFile requires a category and writes a meta row, but a file uploaded in the browser may have no meta: do not give it one, or it starts to count as filed by Quilltap (findOverwritten, the file lists); (5) replaceStoredFile refuses a file on disk that has hard links, which this route accepts today: decide that on purpose and document it; (6) keep the MountFileWrittenResponse shape. Tests that must fail first, through the real route, in __tests__/integration/lib/files/replace-by-upload.integration.test.ts: a captioned generated picture in a database store is replaced by a multipart PUT with force under its original .png name; the link id and tags are the same, and the caption, extracted text, dimensions and generation record are gone. The same for a captioned SVG kept as a document: the caption is gone and it is still a document. Beside them, guards that pass before and after: a JSON PUT keeps the caption, an upload of the same bytes keeps the caption, an .md upload stays a document, a stale expected_mtime is a 409. Docs: docs/developer/rules/document-stores.md (the replaceStoredFile paragraph), docs/developer/API.md, help/file-uploads.md, CHANGELOG. S8.P28 must carry the behavior over to volume.replace.

2. **L381** (a fault; its test fails first, and it gets an issue). From S8.P4. Give POST /api/v1/files?action=upload a declared form field for 'keep both' (in the API contract, checked like the others), and have saveFileEntry in server/routes/v1/files/shared.ts skip findOverwritten and replaceStoredFile when it is set, so that the bridge files the upload under a free ` (2)` name and answers 201. Answer the name it was really stored under, not the one sent. The default stays 'replace', as documented. Send the field from web/src/app/surfaces/character-new/summon/summon-store.ts `upload` and from web/src/app/surfaces/character-new/wizard/source-step.ts, since neither means to replace an earlier upload. Tests that must fail first: an integration test that uploads two different files named notes.txt with the option and gets two ids, both files present with their own text, and both texts in the source context that buildSourceContext makes; and a case in web/src/app/surfaces/character-new/summon/summon-wizard.spec.ts that both uploads send the field and that removing one row leaves the other. Guard: without the field, an upload under a taken name still replaces and answers 200. Docs: docs/developer/API.md, CHANGELOG, and the help page on Summon From Lore if it speaks of file names.

3. **L382** (a fault; its test fails first, and it gets an issue). From S8.P1. In lib/background-jobs/host/job-dispatcher.ts, make the dispatcher's key for a document the batch wrote the same as the child's. Preferably export one key function (mountPointId, NUL, foldStorePath of the path) and use it for documentKey in lib/background-jobs/child/child-repositories-proxy.ts, for documentAddress, and in every place that calls jobDocumentKey today: addresses.links set and delete, and the `source` and `left` comparisons in the function that sorts out which open-document writes wait for a batch's moves. Then remove jobDocumentKey. lib/background-jobs/buffered-link-id.ts must go on importing nothing, or have its header corrected if the function goes there; either way correct its 'lower-cased path' comment. Check the remaining toLowerCase() path comparisons in that sorting function (passedOn, openedPath) and leave them only if both sides fold alike. Tests that must fail first, as dispatcher replay tests with ids minted by the child's own key function: one batch creates Été.md and deletes it, and no file is left; one batch creates Été.md and moves it, and the file is at the new path only; one batch writes Café.md and CAFÉ.md and deletes the first, and only CAFÉ.md is left. Add a CHANGELOG line, and correct the S8.P1 outcome in docs/developer/features/refactor-5-1-store-volume.md, which says only the child's keys were changed. S4.P19 and S4.P20 later delete this code.

4. From S8.P4. Do this with or right after S8.P35 item 1. (1) help/file-uploads.md, the 'Upload here' paragraph: 'The file keeps its tags, but not its description' becomes true once S8.P35 item 1 lands, so check it then. If S8.P35 item 1 is not done in the same change, say instead that the description stays and can be changed with 'Edit description…'. (2) docs/CHANGELOG.md, the 5.1-dev line that begins 'Replacing a file by an upload no longer loses the old file': replace 'on the Files page' with the real surfaces, a source file uploaded in the character wizards (the Files API upload) and Replace in a project chat. Check the lines after it, on ids and descriptions, for the same claim. (3) docs/developer/features/refactor-5-1-store-volume.md section 9, S8.P4: correct 'on the Files page (in a project and outside one)' and '201 on the Files page' in the same way, and name S8.P35 item 1's issue. (4) __tests__/integration/lib/files/replace-by-upload.integration.test.ts: rename the three 'on the Files page' tests and correct the header comment to say the Files API upload. (5) Issues #1193 and #1195 name the wrong surface: a correcting comment on each is outward-facing, so it follows the runbook's rule for issues. No code change.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S8.P36 Cases left by S8.P4

Flags: B. Closes L389. Needs S8.P4.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L389** (a fault; its test fails first, and it gets an issue). From S8.P4. The stored-file addresses that are keyed by path keep their address when the file is replaced, so their answers must be revalidated. In server/routes/v1/mount-points/[id]/blobs/[...path]/route.ts (two places that set Cache-Control: private, max-age=3600) and its sibling server/routes/v1/mount-points/[id]/files/[...path]/route.ts, answer as /api/v1/files/[id] does: Cache-Control: private, no-cache, an ETag made from the content hash, and 304 for a matching If-None-Match. Use the shared door for served bytes (docs/developer/rules/api-and-security.md) if it already builds these headers, and look for any other route that serves replaceable bytes with a max-age. Also: a replace publishes a mountPoints event and no event a chat listens for, so a Salon tab that already drew the picture is not told; either publish what the transcript listens for when a file that a chat shows is replaced, or say in the S8.P4 entry of section 9 why not. Tests that must fail first, on real SQLite: fetch a blob by path, replace it by upload with resolution=replace, fetch again with the first answer's validator and get 200 with the new bytes; the answer carries no max-age; an unchanged file answers 304.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S8.P37 Cases left by S8.P33

Flags: B. Closes L395, L396, L397, L398. Needs S8.P33.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L395** (a fault; its test fails first, and it gets an issue). From S8.P33. The S8.P33 outcome gives this to S8.P22, but that phase covers the four content writers, deleteWithGC and moveLink, not a caption write. In applyStoreAction case 'describe' (lib/mount-index/sync/apply-store.ts), only the caption's hash is compared. If the picture had no caption at the walk and other bytes were stored at its link during the run, the description file's text, which describes the old picture, lands on the new one. Have planDescription (lib/mount-index/sync/planner.ts) put the walked content id and path (expectedStoreLink) on each store-side describe, and have the applier throw StoreRaceError when the link holds other content or is at another path. Watch the run's own writes: a modify of the same file, or of another member of its hard-link group, changes the content id before the describe runs, and a describe that follows a create has no link id at all. For these, compare with what this run stored (its sha), not with the walk. Compare the caption and the content in the same transaction as the write if writeCaption (lib/mount-index/link-caption.ts) can take the condition. It has two branches, a blob and an SVG kept as a document, and both need it. Test that must fail first, in __tests__/integration/lib/mount-index/sync/engine.integration.test.ts: an uncaptioned picture is in step on both sides, a description file is added on disk, and other bytes are stored at the picture's link after the walk. The new picture must have no caption, the action must be FAILED, and the next run must settle it. Guards that pass before and after: a run that changes both the picture and its description file on disk applies both, also for a hard-linked picture. Correct the S8.P33 outcome line that names S8.P22, the sync paragraph in docs/developer/rules/document-stores.md, and add a CHANGELOG line.

2. **L396** (a fault; its test fails first, and it gets an issue). From S8.P33. In planSync (lib/mount-index/sync/planner.ts), the two one-sided branches decide 'edited on one side, deleted on the other' by the content's sha alone (storeChanged, diskChanged). A picture, PDF or other captioned file whose description alone was edited is therefore deleted together with the new text, against the planner's own rule that such a case is a conflict. For an entry that has a sidecar, also compare descriptionSha256 of the surviving caption with the manifest's descriptionSha256 (an absent one means there was no caption at the last agreement), in both directions, and treat a difference as an edit: a conflict, or a restore with --prefer for the side that still has the file. When the caption is held (unreadable), keep today's rule. A caption that was cleared is a change too. Decide on purpose, and record it, what a caption written by the image captioner after the last sync does: it also becomes a conflict, not a deletion. Tests that must fail first, in __tests__/unit/lib/mount-index/sync/planner.test.ts and __tests__/integration/lib/mount-index/sync/engine.integration.test.ts: a picture deleted on disk and captioned in the store before a run, and the reverse with its description file edited on disk, are each a conflict, and both the picture and the text stay; --prefer with the surviving side restores them. The existing test 'deleted on disk, captioned in the store meanwhile' now expects 'delete store harbour.png' from its second run; change that to a conflict. Guard: a picture whose caption did not change is still deleted. Docs: take the 'One case is different' sentences out of help/cli-sync.md; correct the sync text in docs/developer/API.md if it speaks of content only, and the last 'Left as they are' line on captions in the S8.P33 outcome. Add a CHANGELOG line. The existing 5.1-dev CHANGELOG line on 'quilltap stores sync' ('The same goes for ... descriptions') becomes true with this fix. If the fix is not made before the release, add to that line: 'If only the description of a picture deleted on the other side was edited, the next run still deletes both.'

3. **L397** (a fault; its test fails first, and it gets an issue). From S8.P33. A delete in a sync compares only the side it removes from. If a file was deleted on disk and the same bytes are put back there after the walk, the store's copy is deleted as planned. buildManifest (lib/mount-index/sync/index.ts) then finds the file on disk only, and keepOneSided keeps the old record. The next run reads that as 'deleted in the store, unchanged on disk' and deletes the restored file, so both copies are gone. The same holds with the sides swapped. No phase of S8 reaches this: S8.P22 checks only the entry being removed. Fix in two places. (1) In applyPlan, just before a 'delete', ask whether the path is still absent on the other side, by the same rules the walk uses, including letter case. If a file is there, fail the action with the race error and leave both sides alone. A read that fails is not 'absent'. (2) In buildManifest, do not keep the old record of a one-sided path whose delete this run applied: a file found there afterwards arrived during the run and is new, so the next run copies it back. Keep the record for a removal that failed or was held back (--no-delete, --direction). Tests that must fail first, in __tests__/integration/lib/mount-index/sync/engine.integration.test.ts, beside the S8.P33 cases: a file deleted on disk and put back with the same bytes after the walk is on both sides after a second run, and the same for one deleted in the store and stored again; also one put back after the check but before the manifest is written. Guard: an ordinary deletion still carries over, and a third run has nothing to do. Docs: the sync paragraph in docs/developer/rules/document-stores.md, 'Changes made while a sync is running' in help/cli-sync.md (it now speaks only of the side about to change), and a CHANGELOG line.

4. **L398** (a fault; its test fails first, and it gets an issue). From S8.P33. In lib/files/stray-files.ts, removeAsSeen calls unlinkIfAsSeen (lib/mount-index/move-file-on-disk.ts), which looks and unlinks once. Before c9b06a30a the removal went through fileStorageManager.deleteRaw, whose local backend wraps the unlink in withFsRetry (EBUSY, EAGAIN, EINTR, EDEADLK; for Docker over an iCloud folder). Now one passing error leaves the stray unsettled with an error; in `file` mode the copy is already in recovered/. Wrap the whole unlinkIfAsSeen call in withFsRetry (lib/file-storage/backends/local/retry.ts), so that each attempt looks at the file again and a file saved during the back-off still stays. Treat lookAt in the same file alike: it turns any error of seeOnDisk into null, so a passing one leaves a stray out of the survey, makes fileIntoUploads say the file could not be read, or makes discardCopy say the original has gone. Retry passing errors there too. Failing test first, in __tests__/unit/lib/files/stray-files.test.ts: with fs.unlink rejecting once with EBUSY (and once with errno -35) for the stray, a settle in each mode removes it and reports no errors. Also test that a file saved again between the failed attempt and the retry stays and is reported, and that EACCES is not retried.

5. From S8.P33. The line is still unchanged on main. In docs/CHANGELOG.md, in the 5.1-dev line that begins 'Storing, copying or moving a file into a database-backed store without asking to overwrite', change the opening to 'Storing a file in a database-backed store, or copying or moving one there from a folder-backed store, without asking to overwrite no longer replaces a file that took the name at the same moment.' Keep the rest of the line. In the same change, in docs/developer/features/refactor-5-1-store-volume.md section 9: put the issue number beside L309 in the last paragraph of the S8.P2 outcome ('L309, #1242'), and strike the S8.P33 outcome line that says the CHANGELOG half is left to main. No code or test change.

6. From S8.P33. In docs/developer/API.md, in the bullet on GET /api/v1/mount-points?action=stray-files, replace 'its hash is cached by path, size and modification time' with 'its hash is cached by path for as long as the file is the one that was hashed (device, inode, size and modification time)'. That is what lib/files/stray-files.ts compares since S8.P33. No code or test change.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S8.P38 Cases left by S8.P33

Flags: none. Needs S8.P33.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S8.P33. In the module comment of lib/files/stray-files.ts, the paragraph that begins 'Terminal sessions (Ariel) start in files/ itself' is out of date: lib/terminal/pty-manager.ts starts a shell in getTerminalsDir() (the instance's terminals/) unless it is given a cwd (#664). Say that terminals used to start in files/, so files made there by hand may still lie loose, that a program can still write there, and that such a file is a stray like any other. The comment in __tests__/unit/lib/files/stray-files.test.ts is right already. Comment only.

2. From S8.P33. In help/cli-sync.md, section 'Changes made while a sync is running', and in the docs/CHANGELOG.md 5.1-dev line that begins '`quilltap stores sync` no longer deletes or overwrites a file that is saved while the sync is running', state the exception. When the sync was about to delete a file on disk and that file was renamed or removed first, nothing is at the old name; removalAsWalked in lib/mount-index/sync/apply-disk.ts answers null, so the line reads as an ordinary delete and does not make the exit status 1. The renamed file is safe, and the next run copies it into the store as a new file. A file renamed in the store before its delete is refused and marked FAILED (deleteWithGC with onlyIf in apply-store.ts), so limit the exception to the disk side. Correct the text only; the behaviour is intended (S8.P33's record: a file that has gone already is no failure of a delete). If no test holds it, add one to __tests__/integration/lib/mount-index/sync/engine.integration.test.ts: a file on disk renamed between the walk and its delete keeps its bytes under the new name, the action is not failed, and the next run brings it into the store.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S8.P39 Cases left by S8.P33

Flags: B. Closes L406, L407. Needs S8.P33.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L406** (a fault; its test fails first, and it gets an issue). From S8.P33. This is the disk-side counterpart of L395 (S8.P37 item 1); do it after that row or with it, using the same shape. Every disk-side `describe` must say which picture its caption belongs to. In lib/mount-index/sync/planner.ts, pushRestore and the disk-side describes of planDescription put the picture's expected content on the action: the store's sha (from.sha256) after a create or a modify, the walked disk file (walkedFile(d)) when the picture itself does not change. In lib/mount-index/sync/apply-disk.ts, applyDiskAction case 'describe' reads the file at the picture's path and throws DiskRaceError, writing no sidecar, when it is missing or holds other content. Watch the run's own writes: a modify of the same file, or a hard-link fan-out (planGroupFanOut) on it, may change the bytes before or after the describe, so compare with what this run wrote there when it wrote something. Use the disk's spelling of the name where it differs from the store's in letter case. Tests that must fail first, in __tests__/integration/lib/mount-index/sync/engine.integration.test.ts beside 'a file that arrives where one was to be made is not written over': (1) a captioned picture is new in the store and another picture arrives on disk at its name after the walk: the arrived file stays, no .description.md is made beside it, and both actions are FAILED; (2) the picture and its caption both changed in the store, and the disk picture is saved again after the walk: the old description file stays. Guards that pass before and after: an ordinary create with a caption, a modify with a caption change, and a caption change on a hard-linked picture all land in one run. Docs: the sync paragraph in docs/developer/rules/document-stores.md and a CHANGELOG line.

2. **L407** (a fault; its test fails first, and it gets an issue). From S8.P33. In lib/mount-index/sync/apply-disk.ts, writeDiskFile: when `expected` is set, ask entryAt(absolute) before the fs.mkdir and throw DiskRaceError(relativePath) when nothing is there, so that a refused write makes no folder. With `expected` set the folder existed at the walk, so the mkdir is needed only when `expected` is undefined. Keep the check in beforeRename, which is the last look. writeDiskSidecar goes through the same function and is covered for a description file the walk read. Test that must fail first, in __tests__/unit/lib/mount-index/sync/apply-disk.test.ts: writeDiskFile for `notes/a.md` with an `expected` entry, after the folder `notes` was renamed: it throws DiskRaceError, `notes` does not exist afterwards, and the renamed folder's file is untouched. The same for a description file with an expected sidecar. Guards: a create with no `expected` still makes its parent folders, and a file the store spells in other letter case is still written where the walk found it. Add a CHANGELOG line.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S8.P40 Cases left by S8.P34

Flags: B. Closes L423. Needs S8.P34.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L423** (a fault; its test fails first, and it gets an issue). From S8.P34. In pruneFolderRowsWithoutDirectory (lib/mount-index/scanner.ts), a row whose directory is gone but which still has files or child rows is kept with its old spelling. Before keeping it, ask directoriesOfRow (lib/mount-index/folder-members.ts) which directory on disk the row stands for. If there is one under another spelling, give the row and the rows below it that spelling, as giveRowsToTwin in lib/mount-index/folder-store-index.ts does (share that function, do not copy it). Do this also for a row with no file when the other directory stands. A disk that cannot answer leaves the row as it is, and a row under an unreadable directory is not touched. Read links and folders as S1.P4 left them. Tests that must fail first, in __tests__/integration/lib/mount-index/folder-twins.integration.test.ts (run on a case-sensitive volume): (1) `Lore` and `lore` both have files, the row says `Lore`, and `Lore` is deleted while directoriesOfRow's readdir fails once; after a scan the list has `lore` and not `Lore`, and the files are still filed under the row; (2) `Lore` renamed to `lore` outside Quilltap, then a scan: the list has only `lore`, with its subfolders respelled. Add a unit case in __tests__/unit/lib/mount-index/scanner-safety.test.ts with a disk error: the row stays. Correct the L340 paragraph and the 'Left as they are' paragraph of section 9, S8.P34, in docs/developer/features/refactor-5-1-store-volume.md, which give this to S8.P27. Add a CHANGELOG line.

2. From S8.P34. In docs/developer/API.md, the move-folder bullet, change the sentence on letter case to say that the files being moved do not count: on a disk that keeps letter case, `lore` is refused with 409 DEST_EXISTS while `Lore` has other files in the index, so `lore/Inner` can move out to `Lore` when `lore` holds nothing else. Say that a rename that changes only the case of the folder's own name is not refused for files in the index, but do not say that it is always allowed: it is still refused with DEST_EXISTS when another folder stands on disk under exactly the new name (`Lore` to `lore` beside a `lore`). In the same place add (a case that was dropped) that on any disk a destination folder deleted outside Quilltap is refused with DEST_EXISTS, for a move within a store as for a copy or a move to another store, while its files are still in the index, that is until the next scan. Keep the statement that copy-folder refuses `lore` beside `Lore` too. Check each sentence against moveFolderWithinMount and planFolderTransfer in lib/mount-index/folder-ops.ts and moveFolderOnDisk in lib/mount-index/move-file-on-disk.ts. No code or test change.

3. From S8.P34. In __tests__/integration/lib/mount-index/folder-twins.integration.test.ts, beside 'nor when the index cannot be read, which does not say that nothing is there', add the same case for copyFolder and for moveFolder to another store. Make docMountFileLinks.findByMountPointId fail only for the destination store, and as the repository fails (empty to an ordinary caller, an error to a strict one). Each must reject with the read's error, make nothing at the destination, and leave the source files and their entries. Show that each case fails when withStrictRepositoryFailures is taken out of indexHasFilesIn in lib/mount-index/folder-ops.ts. Test only.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

**The contract suite** (S8.P16) builds a real instance with one database store and one folder store. It runs the same table on both. Rows:

| Group | Cases |
|---|---|
| Occupant | nothing, text, upload, folder, empty folder that is only a row, a file above the path, a name differing in ASCII case, a name differing in an accented letter's case or form |
| Folder store only | a held upload, a file with no entry, an entry with no file, a link to a file, to a folder, to nothing and out of the store, a file behind a linked folder, an upload whose folder became a link, a hard-linked file, the store's folder away |
| Operation | look, read, put, replace, remove, move, copy, link, make, move and remove a folder, list |
| Precondition | absent, any with a reason, the right version, an old version, a file that arrives or goes between the look and the change |
| Failure | a read that throws, a write that throws partway, a full disk (a write stub that fails after some bytes) |

Each case states the outcome, what is at every path afterwards, the link ids, and that no temporary file is left. A case that has no meaning for a kind says so with a reason, so a gap is visible.

| Gate | Phase | Fails on |
|---|---|---|
| `replace-order.test.ts` (S11.P6 owns it) | P5, P28 | a delete before a write in one function; P5 empties this spec's part of its list |
| `store-write-guard-chokepoint.test.ts` (tightened) | P9 | a caller of the raw link writers that is not listed |
| `store-path-chokepoint.test.ts` | P14 | a cast, a second cleaner, `toLowerCase()` on a store path; from P19 the old questions |
| `store-kind-ratchet.test.ts` | P16 | a new question about the kind of store |
| `place-content-chokepoint.test.ts` | P21 | a second writer of a link's place or content |
| `document-write-mode-chokepoint.test.ts` (S2.P14 owns it) | P22, P32 | an `{ any }` in a file that is not listed for its reason |
| `disk-door.test.ts` | P24 | a disk change outside the listed files |
| `layering.test.ts` (existing) | P13 | its baseline loses two entries |

Each new gate carries planted cases that it must catch, and fails on a stale allowlist line.

**By hand, on the scratch instance (V4test).** Each of these may be deferred. A deferred pass goes under "Waiting on the owner" in the [runbook](refactor-5-1-runbook.md), and the queue carries on.

- After P4: replace a picture in a project chat that another chat also shows, and see it in both.
- After P12: save a file in a folder store that is open in another editor.
- After P24 and P26: in the file browser, move a file and a folder between the two kinds of store, and rename a linked folder.

## 8. Decisions

**Owner decisions, 2026-12-28, that bind this spec:** D1 (commits; the run stops for S8.P12, P20, P24 and P26), D2 (scope), D3 (an issue for each item), D4 (change the defaults: the precondition is required), D5 (rooms run in the server, so there is no job-child volume), D6 (failed reads throw), D7 (a stale save gets a 409; `changed` and `gone` are what the route turns into it), D9 (symbolic links stay allowed and are resolved once), D10 (held uploads stay where they are, private to the folder volume), D11 (a closed file stays closed through copy, move and replace), D12 (order).

**Settled in this spec:**

1. **Replacing a file by upload keeps its id** (overrule before S8.P4). Every earlier use then shows the new file. The other choice leaves those uses empty, which nobody asks for.
2. **The caption, size and generation record of the old file do not pass to the new one** (before S8.P4). They describe another picture. Subjects and tags are kept, because they say what the file is for.
3. **A move whose source changed is refused and the source stays** (before S8.P2). A move on disk does the same.
4. **A save replaces the file atomically, except a file with several names** (before S8.P12). The cost is that extended attributes, such as Finder tags, are lost. Writing in place with a safety copy for every file would keep them, but a reader could still see half a file.
5. **The safety copy of a crashed save is never deleted by Quilltap** (before S8.P12). It can be the only copy of the text.
6. **A file and a folder at one path are refused from now on; existing pairs are listed and not renamed** (before S8.P7). A rename would break references to a file that works today.
7. **An imported file that meets that refusal takes the next free name** (before S8.P7). Losing it would be worse.
8. **`Lore` and `lore` on a disk that tells them apart are two folders** (before S8.P1). The disk is asked, because the index cannot say.
9. **Sync reports twins and leaves both alone** (before S8.P6). Guessing which one the disk's file is could overwrite the other.
10. **A disabled store refuses "save to album"; the user's gallery and a character's own album still take pictures** (before S8.P9). It is the rule every other writer whose store comes from the request follows. S10.P8 says the same.
11. **A hard link that cannot be recorded is undone** (before S8.P10). A file that looks linked and is not would drift apart on the next edit.
12. **One key for both kinds of store** (before S8.P13). Both use one index, so a key per volume would be two rules again.
13. **A precondition is a required argument, writing over anything needs a reason, and only timing refusals are answers** (before S8.P22). S2 and S9 use the same shape. Other failures are the same for every caller, and a thrown error cannot be overlooked.
14. **An `expected_mtime` for a file that is gone answers 409** (before S8.P28). Today it makes the file again, which brings back what someone deleted. The only caller in the app is the custom tools editor.
15. **The disk lock works within one process and waits for S4.P18** (before S8.P24). A lock across processes would be built for a writer that is about to go.
16. **The disk lock keeps its store level beside S9's lease** (before S8.P24). A lease refuses, and a folder move has to wait for saves. The lock helper is built here and the lease uses it.
17. **`placeContent` is SQL in the data layer; indexing stays with S9** (before S8.P20). Placing a file has to be one short transaction, and extracting text is slow.
18. **Sync and the conversions keep their own writers of the disk** (before S8.P24). Both must keep bytes exactly and run while the store is closed to others.
19. **The fixes come before the foundation, though later phases rewrite some of the same code** (before S8.P1). They stop the loss of files now, and their tests are the contract the rewrite is held to.
20. **The unverified candidates are tested in the phase that rewrites their code** (before S8.P25). They are not filed until a test fails.

## 9. Outcome

### S8.P33 — 2026-12-28

L309 and L310 were reproduced and are fixed. L309: a stray file saved again while its copy was stored, a copy or a unique file overwritten after it was judged, a copy whose stored original had gone, and one of two loose copies whose twin was overwritten. L310: in both directions a file edited, renamed or captioned between the walk and the delete; a file edited, or one that arrived, before a write to disk; a caption and a description file. Nothing was struck.

Landed as planned: the actions of a sync carry what the walk saw, both appliers compare before they act, and `stray-files.ts` removes a file through one helper. `API.md` says what a move within one database store answers.

Departures and additions:

- **The unlink with a check is `unlinkIfAsSeen`** (`move-file-on-disk.ts`), which answers `removed`, `changed` or `gone`. `unlinkUnchanged` is now that with a move's refusals, whose sentences would have been wrong here.
- **The disk's expectation is a path and a sha** (`expectedOnDisk`), not a bare `expectedDiskSha256`. The store may spell a name in other letter case. On a disk that tells the two apart, nothing is at the store's spelling, so the check would have failed on every run. Before, the sync wrote a second file beside the first there. It now writes where the walk found the file.
- **A new date is checked too** (`touch`, on both sides). It put an old time on a file that had just been saved.
- **An action on another member of a hard-link group runs before the write that gives the group new bytes.** That write changes the content id of every member, so a delete of one would have been refused as somebody's edit.
- **A description file on disk without its picture still gives way when the picture is restored.** The walk now answers what it read of it (`orphanSidecarFiles`).
- **A description file the walk could not take stays when its picture is deleted.** It was removed unread, against the rule that what could not be read is left as it is. The folder then stays as well.
- **A write of the bytes the file already has is let through.**
- **A stray copy also asks for its original again**, in the store or as the loose file it repeats. Removing the copy was right only while the original was there.
- The hash cache of the strays compares the whole look (device, inode, size and nanosecond time) and not size and milliseconds.
- `walk-store.ts` needed no change: the entry already had the content id and the caption's time.

What the guards do to an ordinary request: a run in which nothing else writes does what it did. A refused action fails alone, and the next run settles it or reports a conflict. A file that has gone already is no failure of a delete, but it is one of a write over it, since the deletion is news for the next run. A stray that was refused is offered again.

Left as they are:

- The gap between the last look and the rename, the unlink or the new date (§3).
- In the store, the sha and the caption are compared just before the write and not inside its transaction. S8.P22 makes the precondition part of the write.
- A caption is written to its link without asking whether the picture is still the one the walk saw. S8.P22 as well.
- A caption edited during a run keeps its picture for that run only. The planner goes by content alone, so the next run deletes both, as it does for a caption edited before a run. The help page says so.
- Phase item 3 also asks to narrow an existing CHANGELOG line. A lane does not edit existing lines there, so that is left to `main`.

### S8.P1 — 2026-12-28

L160 and L169 were reproduced and are fixed. L160: a recursive delete, a copy and a move to another store, in a database store with `Café` and `CAFÉ` and on a case-sensitive disk with `Lore` and `lore`; and a rename within the folder store, whose index rows followed the wrong folder. L169: `ensureFolder` in a job scope. Nothing was struck. The cases on disk were run on a case-sensitive volume before and after the fix; on macOS's usual disk they are skipped.

Landed as planned: `folder-members.ts`, its use in `folder-ops.ts` and `moveFolderRows`, the memo's key, and the question to the disk in a copy.

Departures and additions:

- **The disk is asked about every spelling a disk may fold**, not only about other ASCII letters. On a disk that ignores case, entries still filed under `Café` after the folder became `CAFÉ` outside Quilltap went with it before, and the index's rule alone would have left them. For a move they are looked up first (`otherSpellingsOf`), because afterward the disk cannot tell.
- **The question is `lstat` and strict**, not `isAnotherFileOnDisk`, which takes any error for "nothing there" and throws when the source is missing. A disk that cannot answer refuses the delete, copy or move. After a move it leaves the entry for the next scan.
- **`membersOf` answers the predicate at once**, not a promise of it. It asks nothing until a path needs it.
- **A folder that is not on disk does not stand for its twin.** `Lore` typed where the disk has only `lore` is not found. Before, `lore`'s files were deleted.
- **The index's one folder row for both names is looked after.** The unique index on folder names cannot hold `Lore` and `lore`. When one folder is deleted, the row takes the other's spelling (`leaveRowToTwin`); when one is moved, the files that stay are filed under a row of their own. That is done after the old rows have moved or gone, because until then `lore` finds the row `Lore`; a rename onto a folder that already had a row left them filed under a deleted one. `Lore` moved into `lore` leaves its row to `lore` too, or the row would be its own parent.
- **The two reads "which documents are in this folder" follow the store's rule** (`findManyByMountPointsInFolder` and `findManyInFolderContaining`). They set a `toLowerCase()` prefix against SQLite's ASCII-only `LOWER()`, so `Été` found nothing and `CAFÉ` found the files of `Café`. A folder with such a name in a wardrobe or an inventory could not be deleted, and a rename did not first stamp ids into its files. The pattern is `likeInFolderPattern` (`like-escape.ts`), matched with `LIKE` on the bare path, which folds ASCII letters only. So the repository needs no import of `store-path-fold.ts`, and the layer baseline is unchanged.
- A file beside its indexed twin (`A.md` and `a.md`) counts as not indexed. Before, a recursive delete took the indexed one and then failed on the other.
- **The job child's record of what a job wrote is keyed the same way** (`documentKey` and the folder read in `child-repositories-proxy.ts`). Reading `CAFÉ.md` after writing `Café.md` in one turn answered the wrong text. S8.P15 expected S4.P19 and S4.P20 to have removed these keys by then; the fault was live, so it is fixed here.
- The tests of L169 are in `folder-paths-ensure-memo.test.ts`, which already has the job scope, and not in `folder-paths.test.ts`.
- `folder-members.test.ts` holds a fence against `toLowerCase()` in the folder modules, until S8.P14's gate covers them. It reads the documents repository too.

What the guards do to an ordinary request: a folder typed in another case is still the folder wherever the disk or the index says so, and a rename that changes only the case takes everything along. A copy onto `NOTES.md` from `notes.md` stays refused.

Left as they are:

- A copy or a move to another store is still refused onto `lore` where `Lore` has files, because the index has one entry for `lore/a.md` and `Lore/a.md`. A move within one store asks the same since S8.P34.
- `samePathIgnoringCase` still folds with `toLowerCase()` for a move, where the disk is asked right after. S8.P14 takes it.
- The `pathPrefix` of a document search (`searchDocumentChunks`) is compared with `toLowerCase()` on both sides, so a search limited to `Café/` also answers from `CAFÉ/`. It reads only, and every caller but the search route passes a fixed ASCII folder. S8.P14 takes it.

### S8.P4 — 2026-12-28

L159, L167 and L168 were reproduced and are fixed: L159 on the Files page (in a project and outside one) and in a chat, L167 between two chats, L168 for the id, the subjects and tags, and a message in another chat. Nothing was struck.

Landed as planned: `replaceStoredFile`, `onto` in `linkBlobContent` and `storeMountFile`, `findOverwritten`, the end of `removeReplacedStoredFile`, and the sentence in the dialog. The subjects, tags and category are written in the transaction that writes the bytes (`refileReplacedLinkTx`), so a replace whose filing fails has changed nothing.

Departures and additions:

- **`onto` is an object**, `{ linkId, filedAs }`, and the repository's also holds the path the link was read at. A link that has moved since is not written to (`{ pathGone: true }`), and `replaceStoredFile` looks again, so it follows the file.
- **`replaceStoredFile` answers null when the file has gone**, and the upload is stored as a new one (`201` on the Files page). Its answer has no `blobId` or `storageKey`, since a file on disk has no blob, and it says whether the bytes changed.
- **A hard link is refused a file of another type.** §5.1 keeps the group, and the group's other names would then hold bytes that do not fit them. It is the same refusal as for a file on disk.
- **A file on disk that has hard links is not replaced** (`CONFLICT`), unless the bytes are the same. §5.1 keeps the group, but the forced write puts a new file under the one name, so the other names kept the old bytes under the same group. Writing in place, with a safety copy, is `disk-write.ts` (S8.P12); a replace can use it then and the refusal can go. The disk is asked for the number of names, not the group, so a link another program made counts, and a group whose files have been split does not.
- **The hard links of a replaced picture lose its caption, described text, dimensions and generation record too.** They hold the new bytes. An ordinary overwrite still leaves a member's caption.
- The extracted text of a picture goes as well as its caption: it is the same description.
- **A file closed to characters stays closed** when the new bytes cannot say otherwise (D11). A text file goes by its new text, as on any save. Before, the new file was open.
- **A caption written after a long wait checks the content** (`updateDescription`). The id now outlives the bytes, so a description made of the old picture could have landed on the new one.
- **So does the text of a PDF or a DOCX** (`updateExtractedText`, which now writes the conversion status in the same statement; `extractBlobText` wrote it afterward by link id). This covers the upload, the reindex, the sync and the start-up backfill. A reindex counts a file replaced meanwhile as done when the new one is indexed.
- The lookups that decide what is replaced are strict. A failed read is an error, not "nothing to replace".
- An open document follows a file whose name changes.
- `API.md` named a resolution `rename`; the code has always taken `keepBoth`.

What the guards do to an ordinary request: an upload with a free name is not touched by any of this. A second replace of one file waits for nothing and lands on the same id, with the subjects of both. A replace with the bytes the file already has only adds subjects and tags, and the file keeps its name and caption.

A disabled Quilltap Uploads refuses a replace, though it still takes new uploads, as the bridge always let it (`allowDisabledStore`). Before, the delete was refused there and the new file was stored beside the old one.

Left as they are:

- For a file on disk the bytes and the re-filing are two steps. If the second fails, the request fails with the new bytes in place. The look for hard links comes before the write, so a link made between the two is split.
- Two people who replace one file at the same time: the later one wins, without a question. The dialog does not send the version it showed.
- The caption of a drawing kept as a document (`writeCaption` with no blob) is written by link id without asking what the link holds.

By hand, not done yet: replace a picture that two chats show, and see it in both (§7).

### S8.P3 — 2026-12-28

L163 and L164 were reproduced and are fixed. L163: over an upload in a database store, and over one that a folder store keeps in the database, both when it was replaced before the write and (in a database store) while the write was being stored. L164: for text, for uploads and for text kept as bytes, by two creates started together and by a file that arrives between the check and the write; and for a write, a copy and a move through `file-ops.ts`. The `mtime` answered for an upload was the clock's and not the link's, as §5.1 says. Nothing was struck.

Landed as planned: the overloads of `linkBlobContent`, both preconditions in `storeMountFile`, the question to `findHeldUpload`, and the stored `mtime`. `writeDestBytes` needed no change but its comment: without `overwrite` its write is create-only through `storeMountFile`. The private `writeBlobLink` is gone, since the public method now does what it did.

Departures and additions:

- **The three album saves are create-only too.** They call `linkBlobContent` themselves under a reserved name, and a reservation says nothing to an upload to that very path. The picture there was replaced. They now take the next free name, through `writeAtFreePath` (`unique-path-reservation.ts`), which `storeMountFile`'s `unique-suffix` shares.
- **`unique-suffix` works for a text document.** That branch had no such strategy and wrote over the file at the path. No caller used it that way; `writeStoreBlob` avoided it on purpose, and its comment is corrected.
- **The look for a held upload is strict.** A read that fails is an error, not "nothing there".
- Without `force`, a stale `expected_mtime` in a database store is answered `DEST_EXISTS` even when the file arrived during the write. Any file at the path refuses such a write, whatever its age.

What the guards do to an ordinary request: a write without `force` to a free path, and a forced one with the current `mtime`, land as before. A second write that sends the `mtime` it was answered is taken. A forced write with no `expected_mtime` still replaces what is there.

Left as they are:

- In a folder store the check and the write are still two steps, for a file on disk and for a held upload. Since S9.P2 an upload that arrives during a create on disk keeps its entry and its bytes, and the new file is answered as `beside-upload`.
- An `expected_mtime` for a file that is gone makes it again (decision 14, S8.P28).
- The sync asks what is at a path and then writes (`apply-store.ts`), and the SVG conversion reads a picture and then writes it back (`svg-blob-conversion.ts`). The importer writes blobs over what is at the path. None of these was tested.

### S8.P2 — 2026-12-28

L158 was reproduced and is fixed: for a file in both directions, for a folder's files in both directions, for an upload that a folder store keeps in the database, and for a caption written during the move. Nothing was struck.

Landed as planned: `readSourceBytes` answers what it read, `unlinkUnchanged` is shared with `removeSource`, `deleteWithGC` and `deleteDatabaseDocument` take `onlyIf`, and a changed source is a `CONFLICT` whose copy is taken back.

Departures and additions:

- **A source that has gone refuses the move too.** §5.1 speaks only of a changed one. Before, a file that somebody deleted or renamed during the move came back at the destination, or was in two places. A move on disk already counted this as a failure.
- **The copy is taken back by the same rule.** Refusals are now more common, and `removeMoveCopy` deleted the copy by its path, so an edit of the copy would have been lost in the same way. A copy that has been changed stays beside the source, with a warning in the log.
- **Found with the tests and fixed:** when the source had gone from disk and dropping its index entry then failed, the move took back the only copy. That failure is now logged and left to the next scan.
- `upload-removed` takes `onlyIf` as well, and `changeFolderStoreIndex` answers `changed`. §5.1 did not name this third way to remove a source.
- `deleteDatabaseDocument`'s `onlyIf` also holds the link id, so another file that took the path is kept. `deleteWithGC` compares the store and the path too: a rename keeps the link id, the content id and the caption's time, and both an upload renamed during the move and a file renamed between the path lookup and the delete were still deleted without that. A rename that changes only the case of the name is the same path to the store and does not refuse the move. With `onlyIf`, `deleteWithGC` throws on a database error instead of answering as if there were no link.
- For a file on disk, the caption on its index entry is checked just before the unlink.
- A source that is a symbolic link is compared as the link and as the file it leads to.
- `API.md` and the help page said that a caption is never carried between the two kinds of store. Both are corrected.

What the guard does to an ordinary request: a save of the same text does not refuse a move in the database. On disk it does, because the time has changed, and the person moves the file again. Copies are never refused.

In the job child the expectation goes with the buffered delete, and the dispatcher leaves a refused one out. A document that the job itself wrote and then moved between kinds would be refused as well, because its content id is new; both files stay. No tool makes such a move today, and S4.P18 ends the case.

Left as they are: a save that changes neither size nor time, and one between the check and the unlink. An item moved between tiers (`createItemTransfer`, `lib/mount-index/item-transfer.ts`) is also written at the destination from an earlier read and then deleted by id; S11.P9 owns it. Filing a stray file (`fileIntoUploads`, `lib/files/stray-files.ts`) removes the loose file by its path after the copy; S8.P33 reproduced and fixed that (L309).

### S8.P34 — 2026-12-28

L337, L338, L339, L340 and L341 were reproduced and are fixed. Nothing was struck. The cases on disk were run on a case-sensitive APFS volume before and after the fix; on macOS's usual disk they are skipped. L340 has a unit test with a disk that fails, which runs anywhere.

- **L337.** `linkBlobContent` answers `retiredSiblings`, the names whose text went with the old bytes. `extractBlobText` takes them as `hardLinks`, converts the bytes once and records the text (or that there is none) on each, only while it still holds those bytes. `reindexLinkGroupSiblings` then chunks them and queues the embeddings of each store.
- **L338.** `readFolderTree` asks the disk which directories a row without one of its own stands for, and leaves out a row that is only the other folder's.
- **L339.** `indexHasFilesIn` is the one question for a copy, a move to another store and a move within one. It is asked before the disk is changed.
- **L340.** `leaveRowToTwin` takes only "not there" for absent. Any other error keeps the row, with a warning. It keeps the spelling of the folder that was deleted, so `Lore` can stay in the list of folders while `lore` has files: a scan removes a row whose directory has gone only when nothing is filed under it, and does not respell one.
- **L341.** `sortFolderRows` asks the disk about each row of a moved folder.
- **The probe in `folder-store-paths.integration.test.ts`** uses the accented letter as it was typed. The case failed on the case-sensitive volume before and passes now; the suite passes on the usual disk too.

Departures and additions:

- **The sync had L337's fault too** (`writeStoreFile`, `sync/apply-store.ts`), and is fixed in the same way. A fence in `blob-facade-chokepoint.test.ts` names the writers of blob bytes that need not do this, each with its reason.
- **`leaveRowToTwin` looks for the other folder on disk** (`directoriesOfRow`), and no longer in the spelling of indexed files. Otherwise a `lore` with no file left lost its row, and a subfolder that L338 now leaves out would have kept a row with no parent.
- **No row is dropped in a move.** The plan drops a row that neither folder has on disk. Such a row cannot be told from an empty folder that is only a row, which a move carries (#1146). It goes along as before, and the next scan removes it if nothing is in it.
- **A row can also have the spelling of the folder that stays**, when that one was indexed first. Renaming `Lore` then left a row `lore/Solo` for a folder that is now at `Legends/Solo`. It goes along too.
- **A second way to lose an entry, found with L339:** `Lore`, moved into `lore/Inner` when it has an `Inner` of its own, with an `a.md` in both. `Lore/a.md` took the path that `Lore/Inner/a.md` still had in the index, and that entry was deleted. The opposite move lost one too: `lore/Inner`, with an `Inner` of its own, moved out to `Lore`. The files now move deepest first on the way in and shallowest first on the way out, and the folder rows are made again, because none can be respelled in place.
- **The read behind `indexHasFilesIn` is strict.** A failed read refuses the copy or move; before, it counted as "no files there".
- A folder row that is already at the new path takes the place of its own old row only. Before, all the old rows went, and an empty subfolder went out of the listing.

What the guards do to an ordinary request: a rename that changes only the letter case is not asked the question of L339, also when the other folder stands beside it. The files of the folder being moved are not in its way: `lore/Inner` can become `Lore` when `lore` holds nothing else. A destination that has gone from the disk, but whose files are still in the index, now refuses a move until the next scan, as it already refused a copy.

Left as they are: `isEntryOnDisk` and `isLinkToFolder` in `folder-ops.ts` take any disk error for "nothing there". That was not tested, and belongs to S8.P27. So does a scan that respells the row L340 keeps.

### S8.P5 — 2026-12-28

The portrait and the summary, the two writers that still deleted first. Both faults were reproduced and are fixed: a portrait whose bytes or whose record could not be stored, and a summary that could not be stored, under the same title and under a new one. The row closes no ledger item and struck none.

Landed as planned: `mintNewLink` in `linkBlobContent`, the summary written before the earlier copies are removed, and both entries off the list of `replace-order.test.ts`. The portrait bridge also left the list of `deletes-close-open-documents.test.ts`, since it no longer deletes.

Departures and additions:

- **The portrait's meta and subjects are written in the same transaction** (`linkMeta`, through `writeLinkMetaTx`, which `upsertLinkMeta` now runs too). Written afterward, a failure there would have left the character with a new portrait that its caller never recorded, and without the old one.
- **A portrait path that was closed to characters stays closed** (D11), as in S8.P4's replace. Before, the new link was open.
- **A summary's name is claimed with a create-only write**, not with a look first. Two conversations of one title, summarized at the same moment, took the same file, and one summary was lost.
- **A file that is not this conversation's is never written over.** Before, the second name (the title and the short chat id) was written without asking. Now an earlier copy keeps its own name and gets the text, and with no earlier copy the write fails with a warning.
- **One change to a vault's summaries at a time** (`oneChangePerVault`, for writes, for removals and for the title sync at start-up). Two summaries of one conversation at the same moment left two files.
- **The vault is looked up and listed, and its files are read, in the strict scope.** A listing or a read that failed was taken for "no summary yet", and a second file was made. A withdrawn copy that could not be read stayed without a word; now the log says so.
- An earlier copy is asked again whose it is before it is removed, and is deleted only while its link stands as it was read (`onlyIf`, which also makes a failed delete throw). One that cannot be removed is logged on its own, and the next summary removes it. A withdrawal deletes in the same way.
- **The title sync at start-up** (`sync-conversation-summary-titles.ts`) reads, renames and rewrites each file inside the lock, reads the chat's title there too, and rewrites with the mtime it read. Before, it could put the old text back over a summary or an edit stored while it renamed the file, and give a file a title the chat no longer had.

What the guards do to an ordinary request: a summary for another vault waits for nothing, one for the same vault waits for the one before it and then runs, and so does the title sync, file by file. While any file in a vault's summaries folder cannot be read, no summary is written there, since that file may be the earlier copy; a withdrawal still removes the copies it can read. A second portrait lands as before, with a new id.

Left as they are:

- A title changed only in its ASCII letter case keeps the file's old spelling until the title sync of the next start renames it, because the file is written over where it is. Before, it was deleted and made again.
- For a moment a vault holds both the new summary and the one under the old title.
- The caller records the portrait's new id after the write. If that fails, the character names a link that has gone, as before.

### S8.P6 — 2026-12-28

L165 was reproduced and is fixed: `walkStore` answers `collisions`, for files and for folders, and the run reports each as a conflict and holds the path on both sides, in the plan and in the manifest. It was worse than traced: a second file that arrived in the store had its text written over the first one's file on disk. Nothing was struck.

Departures and additions:

- **`collisions` holds more than a path**: the kind, and the row that kept the entry. The report can then name both, and say that it is a folder.
- **A file and a folder at one path are named too.** They share a key, and the file took the folder's place. S8.P7 refuses new pairs; this covers the ones that exist.
- **A twin keeps its folder in the store.** A folder deleted on disk is a `skip` that names the twin, as for an ignored file. Its removal would have failed on every run.
- **The refresh of hard-linked files asks what is held.** It wrote to the disk copy of a held path.
- **The sync no longer makes twins itself** (not in the plan). With `Café/` in the store and `CAFÉ/` on disk, a new file made a second folder `CAFÉ` in the store. With this phase that would have stopped the sync of both folders. A store-side action now carries the store's spelling (`spellAsStore`), and `pathOnDisk` where its bytes are. The same difference in a file's own name failed on every run, for an edit on disk and for the refresh of a hard link, and is fixed with it.
- The message for two names on disk no longer says that a store cannot hold both. With accented letters it can.

What the guard does to an ordinary request: a store without such a pair syncs as before. With one, that path, and everything beneath it for folders, waits until one of the two is renamed. That includes the one that used to be synced. The record of the last run is kept meanwhile.

Left as it is: on a disk that tells letter case apart, a new file from `Lore/` in the store still makes a second folder beside `lore/` on disk. The next run reports the two as a conflict.

### S8.P8 — 2026-12-28

L170 was reproduced and is fixed at every door that deletes a file by its path: `deleteFile`, `deleteStoreFileAtPath`, `deleteDocument` and `doc_delete_file`. A path in a project's legacy directory, which is in no store, is covered too. Nothing was struck.

Departures and additions:

- **The delete asks `entryIsThere`, not `isPathHeld`.** Both ask `lstat`. `isPathHeld` is for a place to put a file: for a path below a file it throws "The destination cannot be made", where a delete has to say that nothing is there.
- **A link that may not be deleted now says so.** One whose text leads out of the store, or goes round in a circle, was answered as "nothing there" by the store's delete, since the refusal was caught with everything else. So was a broken link in a linked folder outside the store. Each is now `INVALID_PATH`. A path whose folder leaves the store or goes round in a circle still holds nothing (404).
- **A disk that could not be asked is an error**, and no longer "nothing there".
- An upload at the place a broken link leads to stays when the link is deleted. A document open by the broken link is closed.
- `deleteStoreFileAtPath` needed no change of its own: it finds no entry for the link and uses the store's delete.

Left as they are:

- A link that goes round in a circle cannot be deleted from Quilltap, because the path resolvers cannot say whether it stays in the store. `lookAt` can (S8.P25).
- A broken link still cannot be moved or renamed: the answer is that the source is missing (S8.P26).
- `destExists` still asks what a link leads to. A write or copy without `force` is refused by the write itself. With `force`, a write to a broken link makes the file the link names, where one to a whole link replaces the link, and a copy is refused with the advice to use `--force` (S8.P19).

### S8.P7 — 2026-12-28

L161 was reproduced and is fixed. Nothing was struck.

Landed as planned: `assertRoomInStore` in `folder-paths.ts` with the callers of §5.1, `PATH_TAKEN` as a 409 when something is in the way (`noRoom`; the class says so since S5.P8, and one from a create-only write stays a 500), the importer's next free name with a warning, and the list of existing pairs in the Almanack (it says so when the check fails). `DatabaseStoreError` moved to a module of its own, which `folder-paths.ts` can import.

Departures and additions:

- **The refusal says what is in the way** (`noRoom`). `PATH_TAKEN` already meant "another file arrived first", which makes a writer try the next name or report "already there". Below a file no name is free, so an upload that looks for one would have looked for ever, and `createDocument` would have said that the file exists.
- **A writer that may be saving its own file asks `assertRoomToSave`**, which asks nothing when the path has a link.
- **Three writers that §5.1 does not name ask too:** the sync (`writeStoreFile`), the portrait bridge and the album saves (through `reserveUniquePath`). A fence, `store-room.test.ts`, asks it of each function that writes links or folder rows, and lists the writers of links and folder rows that need not ask, each with its reason.
- **Writers that pick a name count folders as taken:** `resolveUniqueRelativePath`, the vault projection, the vault's item files, subprompts, and an upload that is set aside.
- **A folder that has files but no row gets its row back**, also at the path of a file. Otherwise a file already below a file could not be saved, and the backfill of folder rows would have stopped there.
- **A file that is moved is not in its own way** (`leavingLinkId`): `notes.md` can go to `notes.md/notes.md`, as before this row. A copy or a hard link leaves its source where it is, so it is refused there.
- **A move that is undone may put its files back into a pair** (`puttingBack`). Otherwise a failed move of such a folder to another store would have left files behind there.
- **A folder with a pair inside is not copied, or moved to another store.** The refusal comes before anything is made.
- **Deleting an item folder** asks about the subfolders that go up a level before any item moves. Renaming one onto a file is a folder conflict (409).
- **An import that has to rename a folder** takes the files under it along, avoids every name still to come in the bundle, and leaves out a disguise that would land outside `Disguises/`, where characters could read it.
- **A route that caught nothing answered a 500**, where it had made the folder before: a new item folder, and an item filed or moved into one, in the four item families. The route middleware now answers such a `PATH_TAKEN` with a 409 and its sentence, as it does every `DomainError`. The handlers that catch for themselves ask `pathTakenErrorResponse` first, or let every refusal through.
- **The rule about the answer has a gate.** The rule: a write refused because something else has its path is told as that refusal, never as a failure and never as "saved already". Each reading of this row found another handler that broke it, so `path-taken-answered.test.ts` now follows the calls back from the room check through `lib/` and `server/`, and fails on any catch they reach that answers a failure without asking. It found 14 more: the character's photos, the avatar rolls (two), the avatar preview, the uploads of the two consoles, General's state (two), a prompt that is deleted, a subprompt that is saved, a character that is renamed, the filing of stray files, reading one scenario, and listing them. Its list of exceptions is empty; five functions are not followed, each with its reason (four only look a store up, one writes the index of a folder-backed store). It does not see a call through a method of a returned object, or an error handler passed as a property; the four item families, which use the second, were read, and they rethrow.
- **Saving a picture to an album** where the store has a file named `photos` is refused inside `saveImageToAlbum` as `NO_ROOM`, a 400 with the store's sentence, for the chat, the picture viewers of the four item families and `keep_image`. A 409 there says that the album has the picture. The dialog read any 409 so; it now goes by the code `ALREADY_SAVED`.
- **A job counts what it has itself moved** (`jobMoves`). A character's turn in an autonomous room that moves `Lore` to `Lore.md` can then make a folder `Lore`, as before this row, and one that moves a file to `Lore` cannot.
- **A scenario's name and a summary's title** are checked against folders too: `isNameTakenInStore` takes the caller's repositories, and the scenario location and the title sync of the start ask it.
- **The document routes and the Writing Assistant's save answer 400**, not 409. There a 409 means "the document changed" or offers an overwrite.
- **Brought up to date with `main` on 2026-12-31.** An overwriting import that keeps a store's contents (S14.P9) settles the path of an upload first and then asks whether it may write there.
- The help is in `mount-points.md`, `the-almanack.md` and `system-import-export.md`. `scriptorium.md` does not describe the store browser.

What the guard does to an ordinary request: a save of a file that is there is not asked, nor is a folder that is there. A new file costs one link lookup for each folder above it, and one folder lookup for its own path, which reads every folder row of the store when nothing is there, the usual case (see below).

Left as they are:

- The check and the write are not one step: a folder create and an upload to one path at the same moment both pass, and share the path, until S8.P22. In the job child the parent does not ask again when it applies a write (S4.P18 refuses those writes).
- `docMountFolders.findByMountPointAndPath`, which the check asks about the path itself, loads every folder row of the store on a miss. Copying thousands of files into a store with a thousand folders costs files times folders on the server's thread. The importer avoids it with sets; S8.P22 has it to solve for the others.
- (#1480) Convert can still make a pair: a folder-backed store that holds an upload `Lore` in the database beside a folder `Lore/` on disk, which another program made and a scan indexed, converts into one, without an error and with nothing in `leftBesideUploads`. It is left to the row that rewrites the conversions.
- A move of `notes.md` to `notes.md/notes.md` makes the folder's row first and moves the link after it, in two writes. If the second fails, the file is still at `notes.md`, beside a new empty folder of that path: a pair, which the same move, tried again, ends. In the job child both writes are applied in one transaction.
- In the job child, `docMountFileLinks.findByMountPointAndPath` is patched with the job's documents, deletes and moves, but not with an upload that the job itself stored. A job that stores an upload at `X` and then makes a folder `X` passes the check.
- (#1481) The CLI's preview (`planDestination` in `docs-commands.js`) says "Would write" or "Would copy" for a destination that the server then refuses, with and without `--force`, and a comment there ("no folder stands in its way") is out of date.
- In a vault that holds a file named `images`, an avatar job generates its picture and then fails to save it. No built-in writer makes such a vault.
- A folder that a job made and then moved is not seen at its new path in the same turn. Its row is only buffered, so its store cannot be read.
- An uploaded file (not a document) that shares its path with a folder is taken for the folder by `statDocument`, so the document tools and Document Mode do not move, rename or delete it. The store browser does, and the help says so.

### S8.P9 — 2026-12-31

L171 was reproduced on a real instance and is fixed: each of the three album writers took a picture into a store that was being converted, in either direction, and `saveImageToAlbum` also into one that was switched off. Nothing was struck. That My Photos and a character's album take a picture while their store is switched off was so before, and stays.

Landed as planned: `runAlbumSave` takes `{ door, allowDisabled }` and asks `guardStoreWriteById` before the save waits its turn and again inside its lock; the two save routes answer with `storeRefusalResponse`; the fence over the callers of `linkBlobContent`.

Departures and additions:

- **The test is a new suite**, `__tests__/integration/lib/photos/album-saves-real-store.integration.test.ts`. The unit suite of that name has a made-up store row, which cannot be switched off or converted.
- **`keep_image` into a vault that is switched off is refused**, as §5.1 and decision 10 have it: it saves through `saveImageToAlbum`. The `doc_*` tools refuse such a store too. The same album still takes a picture through the character's photos route (the character's page, the enlarged picture).
- **Two more routes needed the answer.** The character's photos and the avatar rolls would have answered a 500. Both now ask `storeRefusalResponse`, which covers the refusal for want of room as well.
- **The bridge carries the refusal as data** (`storeCode`), so that in the job child it is a `FileOpError` again. As a message alone, the tool would have logged it as an unexpected error.
- **The enlarged picture in the Salon** showed the address and the status of a refused save to a character's album. It now shows the sentence. The other screens did already.
- **The chat's Save Image dialog no longer offers the album of a store that is switched off** (`findAlbumStores`, shared with the list of every album). It opened on the vault of the character you play, which would now have refused the save. One that is being converted is still offered in both lists.
- `outermostFunction` moved from `store-room.test.ts` to the fence helper, for both fences. The rest of the chokepoint test still reads source by itself and stays on the list of debts.

Left as they are:

- The main portrait (`writeCharacterAvatarToVault`, `kind: 'main'`) links its picture without asking. Its two callers write to the vault of a character just created, or of a built-in character at start-up and by Reset Built-in Characters; a new caller has to ask.
- A conversion that begins, or a store that is switched off, between the second question and the link is not seen, and the chunks are written after the link, outside the lock; the lease closes that (S9.P7 to S9.P9).
- The fence does not see `links['linkBlobContent'](…)`, a nested or typed destructure or a destructured parameter, and does not check that the guard comes before the write.
- An archived character's vault still takes a picture (S10.P8).

### S8.P10 — 2026-12-31

L172 was reproduced and is fixed. Between database stores, a source that was deleted after the copy was linked and before the group was bound left a second file with no group, reported as linked. On disk, a bind that threw, a bind that found an entry gone, and a new name that could not be indexed were all reported as linked. The rest of the coordinator's note was reproduced too: a file that arrived at the destination was `CONFLICT` or a raw `SQLITE_CONSTRAINT_UNIQUE` error.

Three halves were struck. Between database stores, a source that goes before the link is added was already an error with no second file. A bind that throws between database stores was already taken back (S1.P12); only the new folder row stayed. A file that is at the destination from the start was already `DEST_EXISTS`.

Landed as planned: `addLinkAt` takes `bindGroup`, in one unit with the link; `copyDatabaseFile` no longer deletes its own copy; the name on disk is taken back with its entry, and the call is `VERIFY_FAILED`; the importer warns.

Departures and additions:

- **The whole of `addLinkAt` is one unit**: the folder rows, which it now finds from the path as `moveLink` does, and the flags of the new path. The flags were written after the commit, so a failure there left a copy that could be more open than it should be.
- **`addLinkAt` answers `{ pathTaken: true }`**. `copyDatabaseFile` throws `PATH_TAKEN` without `noRoom` for it, and `file-ops.ts` turns that into `DEST_EXISTS`. `PATH_TAKEN` with a `noRoom` (S8.P7) passes as it is.
- **Between database stores, a hard link of a file that was edited after it was looked at** was reported as a checksum mismatch, although it had been made. It is now answered with what was linked. On disk, a source that is edited in place between the read and the link is still a checksum mismatch, and the link is undone.
- **The undo after a checksum mismatch on disk** removes only the name that was just made, as the undo of an unrecorded link does. It deleted another program's file that had taken the name, and did not say when the name could not be removed.
- **Two tests that held the opposite are changed.** S1.P12 and S1.P19 let a hard link on disk stand when its group could not be recorded or an entry could not be read. Decision 11 says that it is undone.
- **The rule of S9.P2 holds**, and its gate is as it was. Recording the link goes through `afterChange`, and the failure is reported only once the change has been taken back.
- **A hard link on disk still stands without a group where a store keeps no entry of the file for one of the names**: its patterns leave the name out, the file has no text or none that can be read (an invalid PDF or DOCX), or the entry is an upload's (S9.P2). There are no two entries to bind at that moment. §5.1 names only the link that leads to the source's own entry.
- **The last name of a file is never taken back.** When the source was deleted or saved over by replacing it meanwhile, the new name holds the only copy of those bytes. It stays, and the error says that it was left.

What a stop between the steps leaves: nothing, or a whole link, in the database. On disk, a true hard link with no group, which the next scan indexes; a second try is refused as `DEST_EXISTS`. A stop between taking back the name and its entry leaves an entry without a file, which the next scan drops.

Left as they are:

- No job makes a hard link: `linkFile` is called by the route alone. `bindLinkGroup` is refused in the job child. A buffered `addLinkAt` would be one write, its group included.
- A move within or between database stores still answers `CONFLICT`, or the raw error, for a file that arrives at the destination between the look and the write (S8.P22).
- Exports carry no `linkGroupId` for uploads (`ExportedDocumentStoreBlob`), so hard-linked uploads are imported as separate files, with no warning.
- An empty file that is hard-linked on disk and gets its text later has both names indexed by the next scan, and neither in a group.
- Folders made on disk for a new name that is taken back stay, empty, with their rows if they were indexed. Another program may have made one of them at the same moment, or mean to use it, and the call does not know which it made. The next try uses them.
- `settleHardLinkGroup` and `leaveOtherFiles` do not say so when a bind answers null: the name has gone, and the conversion goes on without it.
- An unfinished group on disk, after a stop, is not bound by a later scan.

### S8.P11 — 2026-12-31

L166 was reproduced and is fixed. On a real instance, with the write of one file made to fail, the folder and the files before that one were at the new path, the rest at the old one, and the new parent folder had been made. The store browser, `doc_move_folder` and the rename of an item folder all left it so.

Struck: a listing of the files or folders that cannot be read already threw, and nothing had moved (S1.P19). Nobody was told of a move that failed. A job's folder move was already whole when a write fails.

Landed as planned: `moveFolderTree` in the links repository, parent-only in `method-classification-guard.test.ts`, called by `moveDatabaseFolder`; the job child keeps its loop.

Departures and additions:

- **The transaction is `unitOfWork('mountIndex', …)`**, not a bare `db.transaction`. The phase was written before S3.P13 landed, and `transaction-door.test.ts` now fails on the bare form.
- **The room check is inside the unit** for a folder's move, ahead of S8.P22. A file or folder that arrives at the destination after the first look is refused as S8.P7 and the conflict check refuse it. It shared the path, or gave a raw `SQLITE_CONSTRAINT_UNIQUE` error after some rows had moved. When the folder itself had been moved elsewhere meanwhile, its row went to the new place without its files; that is now `NOT_FOUND`.
- **A destination that has files but no folder row** is still joined with the folder that comes. If the two share a name, the move is refused before anything changes. Before, it stopped half done, or left a pair.
- **A folder may go to the path of the folder above it when that one has no row**, also where a name repeats (`A/B/B` below `A/B`): the rows move shallowest first.
- **The policy of a file is derived again only when it goes into or out of `Disguises/`.** §5.1 has it derived for each file. The name of a file does not change with its folder, and `moveLink` would have read the text of every Markdown file inside the unit. So a folder move no longer corrects a flag that did not agree with its file's text; a save or a scan does.
- **A failed read of the folder's own row** is `READ_FAILED`, where it was "Source folder not found".
- **The steps after the move go through `afterChange`**: a listener that throws no longer makes the move answer a failure, and the other documents are still told.
- **An entry whose content row is missing** moves with its folder. The joined listing did not see it.
- **`store-path-fold.ts` is in the core layer** by a path rule: it imports nothing, and three repository files compare paths by it. Two lines left the layering baseline.
- **The tests are in a new suite**, `__tests__/integration/lib/mount-index/folder-move-whole.integration.test.ts`. `database-store-folders.test.ts` runs on made-up repositories, which have no transaction; its cases of a folder's move went to the new suite.

5,000 files: 10 reads, one of which lists the files, and 5,004 writes. The whole call took about 30 ms on a fast machine with an in-process test database. It was about 55,000 reads, 15,000 writes and 1.4 s. That answers the line about this function in the reads-at-scale spec, except in the job child.

Left as they are:

- In the job child the parent asks again for each buffered row, and leaves out a single file whose new path was taken meanwhile, with a note in the chat. The rest of the folder moves. S4.P18 refuses the move there.
- The title lint reads the Inventory before the unit. A file that comes into the folder between the two moves without having been linted.
- A move out of `Disguises/` loads and decodes what the database holds of each file, because the flags depend on the text: the bytes of pictures and PDFs too (`heldTextOf`), not only documents. The old move made the same reads, spread out; they are now all inside the one unit.
- On damaged rows a raw unique-index error is still possible: with a folder row `P/Q` whose `parentId` is wrongly null, a move of `Lore` to `Q` breaks the index on sibling names, because `folderMoveRefusal` compares paths only. Everything is rolled back. The error was the same before this row.
- Moving open documents is a step of the caller, after the move. When it fails, it is logged and the move stands.
- A move to another store, or between a database store and a folder, is a copy and a delete with an undo of its own (`folder-ops.ts`).

### S8.P12 — 2026-12-31

L162 was reproduced and is fixed. A write that failed after half of the new text left that half in the file, for a document save, a character's `doc_write_file`, an upload over the file, and a hard-linked file under both names. The test makes the write fail in the call the code really makes, with half of the text on disk (`fillDiskAt`). Struck: a forced write of a file with one name was already whole (`writeFileAtomic`).

Landed as planned: `writeOverFile`, used by `writeFileWithMtimeCheck` and by every arm of `writeFsFileBytes`; the four rows of the table; the scan's log line. From S8.P4: a hard-linked file on disk is replaced by an upload, in place, and its other names lose the caption, described text, dimensions and generation record of the old bytes.

Departures and additions:

- **The time of the last look.** `writeOverFile` takes the caller's `expected_mtime` comparison as `check` and asks it as the last thing before the rename or the first byte in place. Writing the new file first would otherwise have made the gap between the look and the change longer than it was. An upload with `expected_mtime` is asked again too.
- **More files are written in place than the table says**: one whose owner cannot be given to a new file (another user's file in a shared folder), one whose name leaves no room for the temporary file's longer one, a file that is a mount of its own (`EBUSY`), and a disk that has no `fchmod` or `fchown`. Each could be saved before, and a rename would have refused them. They have the safety copy.
- **A file marked read-only is still refused** on a plain save, now in words (`UNSUPPORTED`). A rename does not ask the file it replaces. A forced write replaces one that has a single name, as before. With several names, or an owner that cannot be given to a new file, a forced write is refused: before, it split the hard link, or gave the file a new owner.
- **The creation date is set on the temporary file**, before the rename, so nobody sees the file with the older of the two times. `beforeRename` is given the temporary file's path for it.
- **An exclusive create that fails halfway takes its file away again.** Before, half a new file stayed, and a second try found the path taken.
- **A write in place does not empty the file first.** It writes over the old bytes and cuts the rest off at the end, so on a full disk the old text still fits when it is put back. The file also gets its old time back, so an editor that tries again is not told of a conflict.
- **A write in place goes through one opening of the file and is read back.** Only then does the safety copy go. When another program has written to the file, its text is left, the safety copy stays and the save fails with a `CONFLICT` that names the copy. An editor that saves by a rename has made another file, which is not touched; the save is then no success either, since its path does not have the new text (`ReplacedMeanwhileError`), and the copy stays. The end of a longer text is cut off only when it is the old text's or our own. A file that is changed while its safety copy is made is copied again.
- **A store that takes no writes takes none through a hard link either** (owner's rulings, 2026-12-31). Every write of a file with several names, an ordinary document save too, asks the writers' guard of every store that has another name of it, and is refused by the name of the one that is switched off or being converted. It is also refused when a folder that may hold a name cannot be looked at, by the name of that folder, unless every name the disk counts was found.
- **The safety copy is a real copy**, not a clone. A clone takes no room, and the write and the putting back would then both need room that is not there.
- **A stray temporary file is named by the scan** when no running save owns it. It may be deleted when its document is there; one left by the first save of a new document holds what was written of it. The log has a list of each. A refusal to delete or move a folder names what is in it.
- **The door's sentences reach whoever saved.** A `CONFLICT` of the door became "Document changed elsewhere" in Document Mode, and a failed putting back became "Failed to write document", so nobody was told of the copy. The document core now passes the door's errors on. Document Mode answers a `CONFLICT` with a 423, because the editor shows words of its own for a 409, and a failed putting back with the 500 of its class.
- **Writes to one file wait for each other** in the process, by its path and by its inode, since two writes in place through two names would mix, and a second first save would meet a file that is not finished. S8.P24 has the wider lock.
- **A `.qtkeep` file, and a stray temporary file, are closed to characters.** A copy of a closed `notes.txt` has no name that says so. The folder watcher does not hear of either: every save would have cost it a listing of the store's index.
- **Closed text copied over a hard-linked file closes its other names first** (`closeNamesBeforeArrival`). Before, the forced write split the hard link, and the others kept the old text.
- **`beforeNameLeaves` is no longer asked by a write**: no name leaves. A forced write over a closed `notes.md` that is `notes.txt` too now changes both, and both are as open as the new text says. Two tests that held the split are changed, and three that made a write fail with a folder that takes no new files, where a save now works.
- **The other names of a file written in place are found by the inode as well as by the group**, so that one another program linked is indexed at once and loses its old caption. A former hard link that was split keeps its own. A picture's entry under another name follows the bytes too; the indexer passed it over.

The five questions:

1. *What can change while this runs?* Another program's save between the last look and the rename is still lost; that gap is one or two system calls. A name added to the file during the write is seen before the rename, and the file is then written in place. A scan that reads a file while it is written in place can index part of it; the index step after the write reads it again.
2. *What does a failed step leave?* The old text, except in two cases: the old text cannot be put back, or another program has saved or replaced the file meanwhile (the safety copy stays, and the error names it), and the server stops while it writes in place in a folder that takes no new files, where there is no copy.
3. *Who else reads it?* The watcher, the scan, the sync and Convert pass over both kinds of file. A folder that holds a `.qtkeep` file is not deleted, or moved to another store, because the store does not index it; a rename of the folder takes it along.
4. *Where else does this run?* In the job child it is the same code, and the lock by inode does not reach across processes (S4.P18). The temporary file is beside the file at the end of a link, so the rename does not cross disks. The name on disk keeps its spelling. On Windows a rename over a file that another program has open is refused, and the file is then written in place where that program allows it; otherwise the save fails with the old text whole. That is by reading the code: no Windows machine has run it.
5. *Zero and huge.* An empty file and an empty text are ordinary. A replaced file of 200 MB is not read. One written in place is copied, compared and read back a part at a time; the old text is held in memory only where the folder takes no new files, or when it has to be put back. A save needs room on the disk for a second copy of the file while it runs. On a nearly full disk one that used to work is refused with the old text whole (measured: a 22 MB file on a 39 MB disk). On a disk that writes changed blocks to a new place (Btrfs, APFS), putting the old text back can need room as well; when there is none, the safety copy stays. A byte write reads the new file back to check it, as it did.

Every save over a file is flushed to disk before the rename, which it was not. A new file made by `createOnly` is not, as before. The cost, on a fast laptop disk: 1,000 saves of 4 KB took 55 ms before and take 5.4 s now, about 5 ms a save, and about 10 ms for one in place. A file of 200 MB takes about 0.1 s to replace and 0.2 s in place, where the copy is most of the difference. An ordinary save of a file with two names also looks for its names in the stores: with a store of 3,000 files in 60 folders it takes about 40 ms (31 to 43 ms in 15 saves), and about the same when the second name is outside every store. A file with one name is not looked for and takes about 9 ms there.

Left as they are:

- A `.qtkeep` file stays behind when its document is deleted or moved, and after a Convert no scan names it.
- The look at the file and the putting back are two steps. On a full disk, when another program's save lands between them, every name ends with the old text, there is no `.qtkeep` file, the error is the plain one of a full disk, and nothing tells anyone that their save was lost. The look before a longer text is cut off has such a gap too. Node has no call that does both.
- A file with a hard link outside every store cannot be saved, force-written or replaced by an upload while a folder of another store is unreadable: the name that was not found may be there.
- After a document save, the other names of the file are re-indexed by the group alone, so a name that another program linked waits for the next scan (`afterDocumentWrite`).
- A safety copy in a folder that the store's patterns exclude is not named by the scan, which does not go there.
- The sync's own writer gives a file new permission bits, and splits a hard link on disk (`sync/apply-disk.ts`).
- An access list (ACL) set on a file by hand is not carried to its replacement.

By hand, not done yet: save a file in a folder store that is open in another editor (§7).

Added at the landing by the coordinator (2026-12-31), after the last reading: a name that is not Markdown and cannot be looked at now counts when every name of a file is asked for (`names-on-disk.ts`, `unreadFiles`), so the guard of the other names refuses for any file type; a refusal for what a hard link reaches is a `ReachesElsewhereError`, and a character's tool is given a sentence without the other store's name or a path in it; the sentences on a leftover `.qtwrite` say that it is the only copy when the first save of a new file was cut off. Filed as left: #1501 (theme drafts), #1502 (the Console's save-output), #1503 (names in a store that cannot be reached when a file is closed), #1504 (the other cases listed above). The check by hand was made on a clone of the scratch copy: a save over a file another program held open, a save after another editor's, a hard-linked pair, and a hard link into a store that was switched off and on again.

**Ruling by the owner (2027-01-01): show the leftovers in the app.** Quilltap still deletes no `.qtwrite` or `.qtkeep` file by itself. The store's page in the Scriptorium lists them, each with **Keep as a file** and **Remove** (`lib/mount-index/store-leftovers.ts`; `?action=leftovers`, `remove-leftover` and `keep-leftover` on `/api/v1/mount-points/[id]`). Putting the old text back over the document is not offered: a safety copy that was itself cut off holds less than its document, and nothing in it says so. A safety copy in use is now in the same account as a temporary file in use (`saveFilesInUse`).
