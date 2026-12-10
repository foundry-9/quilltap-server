# Refactor 4.17 — One identity for a stored file; one Library browser

**Status:** In progress (Phase 1 landed 2026-12-07; Phases 2 and 3 landed 2026-12-09; Phases 4, 5 and 6 landed 2026-12-10). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Makes the document-store link the only identity a stored file has, in two steps that each ship on their own (every reference rewritten to a link id; then the `files` table's leftover metadata moved beside the link and the table retired), drops the write-only `folders` table, puts the six places a user meets stored files on one Library browser, and settles what "general" means among the three instance stores. Fixes #520.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

Since the store cutover every upload's bytes live in a document store. A **link** (`doc_mount_file_links` row, mount-index database) is one visible location of a file: a store, a path, a caption, policy flags. A **content row** (`doc_mount_files`) is the bytes, shared by sha between every link that holds them. On top of that, most uploaded and generated pictures still get a third record, a **`files` row** in the main database, which points at the content by `storageKey = mount-blob:<mountPointId>:<blobId>` and holds the metadata a link lacks (category, source, generation record, avatar cache key, moderation, tags, dimensions, `linkedTo`). So one picture has two metadata records and can be named by three ids:

| Id space | Where it ends up stored today (verified by reading) |
|---|---|
| `files.id` | chat attachments (`chat_messages.attachments`), generated avatars bound by the avatar job (`characters.avatarOverrides[].imageId`, `chats.characterAvatars`, `chat_avatar_timeline.imageId`), a portrait picked in `AvatarSelector` or promoted from Avatar Rolls (`characters.defaultImageId`), story backgrounds (`chats.storyBackgroundImageId`, a project's `storyBackgroundImageId` in its store's `properties.json`), item pictures (`imageFileId` in Wardrobe, Inventory, Atlas and Disguises files), `pendingExternalAttachments[].fileId`, archive bundles (`characters.archiveFileId`), ids returned to models by `generate_image` and quoted in Librarian announcements, `/api/v1/files/<id>` URLs in message prose |
| link id | portraits set from a character's album, Console (Brahma, Calliope) attachments, album saves, `keep_image` results |
| content id (`doc_mount_files.id`) | chat attachments of some older chats: `loadMountFileAsAttachment` (`lib/chat-files-v2.ts`) falls back to `findByFileId` |

Measured on the V4test scratch instance (2026-12-07): 32 `files` rows, 30 of them with no `mountLinkId`; the references in messages, characters and chats name 31 distinct ids, 25 of them `files.id` and 6 link ids; 29 of the 32 rows have exactly one link in their key's store, and 3 point at bytes that are in no store any more. `chats.characterAvatars` there holds a `files.id` written by the avatar job.

Every reader therefore probes twice. Verified dual-probe sites ("link id first, else `files.id`", or the reverse):

| Site | Probe |
|---|---|
| `lib/photos/resolve-character-avatar.ts` | `kind: 'vault-link' \| 'legacy-file'`; used by `enrichWithDefaultImage` (`lib/api/middleware/enrichment.ts`), the chat avatar actions, cascade delete, reconciliation |
| `lib/chat-files-v2.ts` | attachment id as `files.id`, else link id, else content id |
| `lib/photos/chat-gallery.ts`, `lib/cascade-delete.ts` | branch on `kind === 'legacy-file'` |
| `lib/services/chat-enrichment.service.ts` | batches avatar ids into the `files` lookup "because one picked from Avatar Rolls is a `files` row" (#468) |
| `app/api/v1/images/[id]/route.ts` | `files.findById`, then `docMountFileLinks.findByIdWithContent` (GET and DELETE) |
| `lib/photos/user-gallery-service.ts`, `app/api/v1/photos/route.ts`, `app/api/v1/characters/[id]/photos/route.ts` | "Provide exactly one of fileId or linkId" |
| `lib/tools/handlers/doc-edit/photo-handlers.ts`, `lib/tools/describe-image-tool.ts` | a `uuid` that may be either |
| `components/images/image-detail/hooks/useImageActions.ts` | sends `{ linkId }` or `{ fileId }` |
| `lib/import/quilltap-import/execute.ts`, `reconcile.ts` | existence checks in both tables |

The comment in `resolve-character-avatar.ts` says avatars moved to link ids in "Phase 3" of the photo-albums work. That migration ran once; three live writers have written `files.id` into the same fields since: the avatar job (`bindAvatarToChat`), Avatar Rolls promotion, and the character `?action=avatar` handler fed by `AvatarSelector`, which lists `files` rows from `GET /api/v1/images`.

Writers: 19 code paths create a `files` row (13 direct `files.create` sites plus the six callers of `createGeneratedFileRow`); 76 non-test files under `lib/`, `app/` and `components/` use `repos.files`. Four of the writers run inside job handlers (avatar, story background, wardrobe item picture, and the image tool during an autonomous room turn).

The legacy `folders` table has two writers (`lib/file-storage/watcher.ts`, the story-background job's non-Lantern branch) and no request-path reader; backup, restore, export, import and delete-all only carry it.

For the user the same storage appears through six doors with six components: **Files** (Quilltap Uploads in `DocumentStoreBrowser`), **My Photos** (a 683-line `app/photos/PhotosView.tsx` over `GET /api/v1/photos`), a **character's album** and its **Avatar Rolls** (`components/images/embedded-gallery/`), a project's **Files card** (its own list plus `ProjectStoreBrowser` in a modal), and **the Scriptorium**. Two pickers add their own grids (`AvatarSelector` over `components/images/image-gallery.tsx`; the gallery step of `LibraryFilePickerModal`).

Names: "the general shelves" means Quilltap Uploads in the Files page, its help and `document-stores.md`, while "General shelf" in three server modules (`lib/chat/opening/staff.ts`, `lib/services/prospero-notifications/writer.ts`, `turn-preparation.service.ts`) and the doc tools' `general` scope mean Quilltap General. 29 lines in 14 files use the phrase. `help/navigation.md` says Files shows "every file Quilltap keeps for you"; it shows only Quilltap Uploads (#520).

## 2. Goal

- A stored file is a link. Every stored reference to a stored file holds a link id; the one door that turns an id into a stored file is `resolveStoredFile`.
- What only the `files` row knows lives beside the link in the mount-index database and leaves with the link in the same transaction. The `files` and `folders` tables are gone; bytes outside any store (thumbnails, archive bundles) need no row.
- Ids that reach Quilltap from text it cannot rewrite (old prose URLs, uuids models quote from old chat history, pre-cutover `.qtap` bundles and backups) still resolve, through one alias table and one function.
- One `LibraryBrowser` component; Files, My Photos, a character's album, Avatar Rolls, a project's Files card and the Scriptorium's store page are saved views of it, defined as data. The pickers are the same browser in pick mode.
- "General" means Quilltap General and nothing else.

## 3. Non-goals

- `userId` on `files` and `folders`: both tables go here, so the [data-model leftovers spec](refactor-4-17-data-model-leftovers.md) skips them. `projects.staticBackgroundImageId` has no writer (`lib/schemas/project.types.ts` says so); this spec translates a stored value if one exists and leaves dropping the field to that spec.
- The three general-store pointers in `instance_settings` stay as they are ([the settings spec](refactor-4-17-settings-and-inheritance.md)).
- Labels on the rail, tabs and headings, the Scriptorium's double meaning (stores and conversation search), and the destructive-confirmation door belong to [the dialogs and wording spec](refactor-4-17-dialogs-feedback-wording.md). This spec decides only the Library's view names and the general stores' names, in §5.11, and hands them over.
- `?action=` registration and API.md: [the API contract spec](refactor-4-17-api-contract.md). #524 (a chat attachment delete guessing the chat from `linkedTo`) is that spec's; Phase 8 here replaces `linkedTo` with subject rows, after which the route asks which subjects are chats.
- Image generation, the Concierge, moderation routing, the chat gallery's enumeration (`lib/photos/chat-gallery.ts`, beyond its reads), item-family storage rules, and the store write, move and delete doors in `document-stores.md`, which this spec uses unchanged.
- No store merge: Quilltap Uploads and Lantern Backgrounds stay separate stores (§8).

## 4. Known state

**Verified** (read in the code on 2026-12-07, or run read-only against V4test where marked):

- The id spaces, dual probes and live `files.id` writers in §1 (read). `bindAvatarToChat` binds the new `files.id` into `avatarTimeline.record`, `chats.characterAvatars` and `avatarOverrides` (`lib/background-jobs/handlers/character-avatar.ts`). The character `avatar` action resolves through `resolveCharacterAvatar` and stores whatever id it was given (`app/api/v1/characters/[id]/handlers/post.ts`).
- In the job child every store write of image bytes (`writeCharacterAvatarToVault`, `writeLanternBackgroundToMountStore`, `writeWardrobeItemImage`, `uploadFile`) goes to the parent over host-RPC and returns the new `linkId` (the bridges in `lib/file-storage/`; `docs/developer/BACKGROUND_JOBS_CHILD.md`). A job handler therefore knows a picture's link id before it writes anything else.
- For an autonomous room turn the mount-index partition of the buffered batch is best-effort after the main partition commits (`BACKGROUND_JOBS_CHILD.md`, main-primary jobs).
- `deleteMountBlob` (`lib/file-storage/store-blob.ts`) chooses a null-`mountLinkId` row's link by `likelyLinkOf`: same store as the key, outside `photos/`, file name first, then nearest creation time. `files.mountLinkId` is deliberately not backfilled (DDL.md).
- Message prose can carry `/api/v1/files/<uuid>` references, which the chat gallery's fourth pass reads. V4test: 0 of 3,508 messages contain one.
- `describe_image`, `show_image` and `keep_image` accept a `files.id` or a link id (`lib/tools/describe-image-tool.ts`, `photo-handlers.ts`).
- Characters reach their own vault, the other participants' vaults, project and group stores and Quilltap General, not Quilltap Uploads (`collectAccessibleMountPointIds`, `lib/doc-edit/path-resolver.ts`).
- Kept pictures already carry their provenance beside the link, as Markdown in `extractedText` (`lib/photos/keep-image-markdown.ts`).
- V4test (run read-only): 1,363 links in 87 stores against 32 `files` rows, all with `mount-blob:` keys; 0 `folders` rows; no archived characters; of the 3 rows whose bytes are gone, one is named in one message's `attachments`.
- #520: `help/navigation.md` Library table, the Files row (read).

**Traced, not reproduced** (each gets a failing test before its fix, and is struck if the test passes on `HEAD`):

- Item pictures' `imageFileId` values in vault files are `files.id` (`lib/wardrobe/item-images.ts` and `lib/mount-index/item-family-images.ts` say so). Not counted on V4test.
- On an instance with many null-`mountLinkId` rows, `likelyLinkOf` can name one link for two rows (two uploads of identical bytes under one name). Seen in the code's `contested` branch, not in data.
- The startup reconciliation adopts files in a store-less project's legacy `files/<projectId>/` directory as `orphaned` rows. Followed in `reconciliation.ts`; the Phase 11 survey must keep excluding that directory.

## 5. Design

### 5.1 The resolver door

`lib/files/stored-file-ref.ts` (server-only):

```ts
resolveStoredFile(id: string, repos, opts?: { fromText?: boolean }):
  Promise<{ linkId: string; link: DocMountFileLinkWithContent; via: 'link' | 'alias' | 'legacy-row' } | null>
assertLinkId(id: string, repos): Promise<void>   // throws StoredFileRefError('NOT_A_LINK') for a reference write
storedFileUrl(linkId: string): string            // `/api/v1/files/<linkId>`
```

Order: a link with that id; else, with `fromText`, an alias (§5.4); else, only inside the Step A window (Phases 3–5), a `files` row whose link is found the way §5.4 maps it. It replaces `resolveCharacterAvatar` / `readCharacterAvatarBuffer`, `buildLegacyFileUrl`, the attachment probe chain, and every branch in the §1 table. `fromText` is passed only at three doors: the byte-serving routes (`/api/v1/files/[id]`, `/api/v1/images/[id]`), the image tools' `uuid` argument, and the chat gallery's prose pass. Importers and restore never use aliases; they translate through their own in-bundle maps (§5.9).

The stable URL of a stored file is `/api/v1/files/<linkId>`; the route keeps its path and its `?action=` set (`download`, `thumbnail`). `/api/v1/mount-points/<id>/blobs/<path>` stays for path-addressed reads.

Grep-test `__tests__/unit/lib/files/stored-file-ref-chokepoint.test.ts`: no `kind: 'legacy-file'`, no `buildLegacyFileUrl`, no `docMountFileLinks.findByIdWithContent` next to a `files.findById` in one function, and (from Phase 5) no `files.findById` outside the files repository, the Phase 11 retirement list and the migration.

### 5.2 Where a stored file's id is held

| Holder | Database / place | Written by today | Step A treatment |
|---|---|---|---|
| `characters.defaultImageId` | main | album, `AvatarSelector`, Rolls promote | Phase 3 writers pass link ids; Phase 4 rewrites |
| `characters.avatarOverrides[].imageId` | main (JSON) | avatar job, chat `set-avatar` | same |
| `chats.characterAvatars{}.imageId` | main (JSON) | avatar job | same |
| `chats.storyBackgroundImageId` | main | story-background job | same |
| `chat_avatar_timeline.imageId` | main | avatar job, chat avatar actions | same |
| `chat_messages.attachments[]` | main (JSON) | uploads, Lantern notices, image tool, operator post, finalizer | same (a content id is mapped to its oldest link in the same pass) |
| `chat_messages.pendingExternalAttachments[].fileId` / `downloadUrl` | main (JSON) | the Courier | same; `downloadUrl` rebuilt with `storedFileUrl` |
| `chat_disguise_timeline` snapshot `portraitImageId` | main (JSON) | disguise ledger | same |
| project `storyBackgroundImageId`, `staticBackgroundImageId` | project store `properties.json` | story-background job (first only) | boot step through `repos.projects.update` |
| `imageFileId` on Wardrobe, Inventory, Atlas, Disguises items | vault and store files | the families' `item-images` modules | boot step through each family's write door |
| `files.linkedTo` | main (JSON) | upload and image writers, `addLink` | stays until Step B (§5.5) |
| `characters.archiveFileId` | main | archive service | not a store file (§5.7) |
| `characters.archivedAvatarFileId` | main | nothing since the archive revision (only cleared at rehydrate) | Phase 4 nulls it; its disk file becomes a stray |
| `/api/v1/files/<id>` in prose, uuids in old tool results and Librarian announcements | message text | image tool, models | never rewritten; resolved through aliases |
| request bodies: `?action=avatar`, `set-avatar`, photos `fileId`, item image choice, chat send `fileIds`, profile avatar, character wizard `imageId`/`documentId`, AI import `fileId`, project `add-file`/`remove-file`, avatar-roll `[fileId]` | API | clients | Phase 3 accepts both through the resolver; Phase 5 accepts link ids only |

`ID_FIELDS` (`lib/backup/id-fields.ts`) has every holder above with `target: 'file'` or `'any'`; Phase 5 moves them to `'docMountFileLink'`.

### 5.3 Step A writers (Phase 3)

Every writer keeps writing its `files` row during Step A, always with `mountLinkId` (the Almanack report writer in `lib/system-tools/almanack-reports.ts` is the one that leaves it null today), and binds or returns `written.linkId` instead of the row id: `bindAvatarToChat` and the cache-hit path (the cached roll's `mountLinkId`), the story-background job, `generate_image`'s result (`id`, `url`) and its Lantern notice, `postLanternImageNotification`, chat uploads (`lib/chat-files-v2.ts`: response and `attachments`; the sha dedupe reuses an existing link in the same store instead of an existing row), `images-v2.ts`, `app/api/v1/files/shared.ts`, `app/api/v1/images/route.ts`, the item-image modules (`imageFileId`), the wardrobe preview route, Avatar Rolls (`AvatarRollEntry` gains `linkId`; promote and keep send it), and `GET /api/v1/images` (entries' `id` is the link id). Thumbnails are keyed by the id requested (`_thumbnails/<linkId>_<size>.webp`).

### 5.4 The Step A migration and boot step (Phase 4)

**`doc_mount_link_aliases`** (mount-index, Zod schema in `lib/schemas/mount-index.types.ts`, repository `doc-mount-link-aliases.repository.ts`):

```sql
CREATE TABLE "doc_mount_link_aliases" (
  "legacyFileId" TEXT PRIMARY KEY,   -- a retired files.id
  "linkId" TEXT NOT NULL,            -- doc_mount_file_links.id
  "matchedBy" TEXT NOT NULL,         -- 'recorded' (files.mountLinkId) | 'inferred' (store, content, name, time)
  "createdAt" TEXT NOT NULL
);
CREATE INDEX "idx_doc_mount_link_aliases_link" ON "doc_mount_link_aliases" ("linkId");
```

It is permanent and read only by `resolveStoredFile(…, { fromText: true })`. `removeLinkTx` deletes a link's aliases in its transaction.

**Migration `retarget-file-references-to-links-v1`** (opens main and mount-index, as `migrate-character-photos-to-vault-v1` does). Label: `'Re-addressing every portrait and parcel to the shelf where it actually sits…'`.

1. For every `files` row with a `mount-blob:` key: its link is `mountLinkId` when that link still exists and holds the key's content (`recorded`); otherwise the key's store's links to that content, matched to rows one to one by file name and nearest creation time, `photos/` links used only when no other exists (`inferred`). Rows with no link anywhere get no alias. Write aliases with `INSERT OR IGNORE`. `files.mountLinkId` is not written: the #401 rule (a guess is never recorded as fact) holds for `deleteMountBlob` until Phase 11.
2. Rewrite every main-database holder in §5.2 through the alias map, one table per transaction, `reportProgress` per batch. A value that is already a link id, or names nothing, is left as it is: a reference to bytes that are gone already names nothing, as a reference to a deleted link does. A content id in `attachments` becomes the content's oldest link.
3. Disk-keyed rows (not `mount-blob:`, not `ARCHIVE`) are left for the boot step.

Resumable: every step is idempotent (the alias table is the memo), so a migration cut off mid-run redoes only what is left.

**Boot step `settleLegacyFileReferences`** (`lib/startup/settle-legacy-file-references.ts`, registered in `lib/startup/index.ts` after the vault backfills), following `rekey-project-roleplay-template-pointers.ts`: files each disk-keyed row into Quilltap Uploads under `recovered/` (or its project's store) through `writeUserUploadToMountStore` / `writeLibraryFileBytes`, records the alias, and rewrites its main-database references; then rewrites store-held references (project `properties.json`, item `imageFileId`) through `repos.projects.update` and each family's `vault-writes.ts` door. It records `fileReferenceRetarget: 'done'` in `instance_settings` when a full pass finds nothing left; until then it runs at every boot, and an item that fails to save is retried next boot.

### 5.5 Link metadata beside the link (Step B)

Two tables in the mount-index database, Zod-minted, no foreign keys (none of the mount-index tables carry them):

```sql
CREATE TABLE "doc_mount_link_meta" (
  "linkId" TEXT PRIMARY KEY,
  "category" TEXT NOT NULL,              -- FileCategoryEnum less BACKUP and ARCHIVE
  "source" TEXT NOT NULL,                -- UPLOADED | GENERATED | IMPORTED | SYSTEM
  "width" INTEGER, "height" INTEGER,     -- measured from the stored bytes
  "generationPrompt" TEXT, "generationModel" TEXT, "generationRevisedPrompt" TEXT,
  "generationKey" TEXT,                  -- avatar cache key; derived only by lib/image-gen/avatar-cache.ts
  "generationModeration" TEXT,           -- GenerationModerationEnum
  "tags" TEXT NOT NULL DEFAULT '[]',
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
);
CREATE INDEX "idx_doc_mount_link_meta_generationKey" ON "doc_mount_link_meta" ("generationKey") WHERE "generationKey" IS NOT NULL;

CREATE TABLE "doc_mount_link_subjects" (   -- was files.linkedTo
  "linkId" TEXT NOT NULL, "subjectId" TEXT NOT NULL, "createdAt" TEXT NOT NULL,
  PRIMARY KEY ("linkId", "subjectId")
);
CREATE INDEX "idx_doc_mount_link_subjects_subject" ON "doc_mount_link_subjects" ("subjectId");
```

The rest of a `files` row already has a home: `originalFilename` → `link.originalFileName`; `mimeType` → `link.originalMimeType` / the blob's stored type; `sha256`, `size` → the content row; `description` → `link.description` (copied in only where the caption is empty); `isPlainText` → the content's file type; `storageKey`, `projectId`, `folderPath` → the link's store and folder; `userId`, `fileStatus`, `mountLinkId` → nothing.

Rules, in `DocMountLinkMetaRepository` (`lib/database/repositories/doc-mount-link-meta.repository.ts`) and the links repository:

- **Delete.** `removeLinkTx` / `removeLinksTx` delete the link's meta, subjects and aliases in their transaction, so no metadata outlives its link and none is orphaned across databases. `delete-path-chokepoint.test.ts` already confines raw `DELETE FROM doc_mount_*` to those sites.
- **Move.** `moveLink` keeps the link id, so meta, subjects and aliases stay.
- **Copy and hard link.** `addLinkAt` (and so `copyDatabaseFile`, `keep_image`, album saves) copies the descriptive meta (category, source, dimensions, generation record, moderation, tags) to the new link in the same transaction, as it already copies the caption and policy flags. It does not copy `generationKey` (a roll is one link; a kept copy in `photos/` is not a roll) or subjects (a copy filed in an album is not the chat's attachment).
- **Where it is written.** In the parent, by the bridge that writes the link, immediately after `storeMountFile` returns: bridge inputs gain `meta?: LinkMetaInput` and `subjects?: string[]`, so a job handler's metadata crosses with its host-RPC call and is never a buffered write. Later additions (`addSubject` for a message id from the finalizer, operator post, tool execution or Lantern writer; `setDescription` from auto-describe; tag edits) are ordinary repository writes, buffered in the child like any other.
- **Readers** go through the repository: `findByLinkIds`, `findByGenerationKey`, `findLinksBySubject(s)`, and the uncensored lookup by content sha (`lib/photos/uncensored-images.ts`), which becomes one mount-index query joining meta, links and content.

### 5.6 How each writer changes

| Writer | Runs in | Phase 3 (Step A) | Phase 7 (dual write) | Phase 8 on |
|---|---|---|---|---|
| Chat uploads `lib/chat-files-v2.ts` | parent | binds and returns link id | + meta, subjects (chat, message) via bridge | no row |
| `lib/images-v2.ts`, `app/api/v1/files/shared.ts` | parent | returns link id | + meta | no row |
| Image dialog `app/api/v1/images/route.ts` | parent | returns link id | + meta (moderation) | no row |
| `createGeneratedFileRow` callers: avatar job, story-background job | child | bind `written.linkId` | meta in the host-RPC write | helper becomes `linkMetaForGenerated` (no row) |
| image tool | parent or child (autonomous turn) | result and Lantern notice carry link id | meta via bridge | no row |
| wardrobe item pictures (also the wardrobe-item-image job, child), Atlas and Inventory pictures, wardrobe preview | parent / child | `imageFileId` = link id | meta via `writeWardrobeItemImage` | history read from subjects |
| wardrobe transfer copy (`lib/wardrobe/item-images.ts`, `files.create` copy) | parent | new link id | `addLinkAt` copies meta | no row |
| `addLink` callers (finalizer, operator post, tool execution, Lantern writer) | parent / child | unchanged | + `addSubject` | subjects only |
| Almanack reports | parent | records `mountLinkId` | + meta (DOCUMENT, SYSTEM) | no row |
| Archive service | parent | unchanged | unchanged | Phase 11: sidecar, no row |
| `files/` watcher, startup reconciliation | parent | unchanged | unchanged | Phase 11: deleted |
| Restore (carried and replayed rows), `.qtap` import (`import-files.ts`, `import-wardrobe-images.ts`) | parent | record aliases / in-bundle maps | + meta | Phase 10: new shape plus legacy fold |

### 5.7 Bytes outside any store

- **Thumbnails** stay a derived disk cache, `files/_thumbnails/<linkId>_<size>.webp`, with no row. `sweep-orphaned-thumbnails.ts` judges a thumbnail by whether its link exists (Phase 11).
- **Archive bundles** stay where they are, `files/<archiveFileId>/character-archive.qtap`. `characters.archiveFileId` keeps its name and becomes the bundle's id, not a row id. What the `files` row held (plaintext sha256, encrypted size, original file name, created time) moves to a sidecar `files/<archiveFileId>/bundle.json`, written by the archive service and rewritten by `archive-reencrypt.ts`. The CLI's two readers (`packages/quilltap/lib/db-commands.js`, `characters archives` and the offline export) read the sidecar.
- **Strays**: `lib/files/stray-files.ts` surveys the `files/` directory itself (the scanner's skip list, archive bundle directories, and the legacy directory of a project that names no store), with no rows: a unique file is filed into Uploads `recovered/` or discarded; a copy of stored bytes is removed. The "referenced" class goes, because no reference names a disk file after Phase 4.

### 5.8 Deleting

One door, `deleteStoredFile(linkId, { dissociate })` in `lib/files/delete-stored-file.ts`, used by `DELETE /api/v1/files/[id]`, `DELETE /api/v1/images/[id]`, `DELETE /api/v1/chat-files/[id]`, the avatar-roll delete and the Library's ⋮ Delete:

1. `getFileAssociations(linkId)` (rewritten over subjects and the character avatar queries) lists what uses it. Without `dissociate` and with associations, it answers `FILE_HAS_ASSOCIATIONS` as today; the Library's confirmation shows the list and sends `dissociate` (deletes stay permanent; owner decision 16).
2. `dissociateFileFromAll` removes the id from attachments and avatar fields.
3. The document core's `deleteDocument` removes the link (through `deleteDatabaseDocument` / `deleteFile`, and so `removeLinkTx`). The bytes leave only when no link holds the content (`gcOrphanedFileRow`). Other links to the same bytes (album keeps, copies, hard links) stay, each with its own meta.

What the others see: a reference to a deleted link names nothing. Attachments draw `DeletedImagePlaceholder`; the avatar timeline falls back as DDL.md describes; an item whose `imageFileId` is gone shows its newest remaining picture; an alias to a deleted link is deleted with it, so an old prose URL answers 404. The store browser's delete, which today skips the association check, gains it.

### 5.9 Export, import, backup, restore

- **Export after Step B.** The `files` export type keeps its id and wizard entry ("Files"). Its records become `library_file` (link id, file name, original name, mime type, sha256, size, caption, folder, source store kind, `projectId` when the store is a project's, meta, subjects) followed by the existing `file_blob` / `file_blob_chunk` pair keyed by link id. `folder` records are no longer written (Phase 2). Document-store and character exports add a `doc_mount_link_meta` record after each link record they carry; the wardrobe's `_imageFiles` is no longer written, because the vault's links carry their meta. `public/schemas/qtap-export.schema.json`: new `ExportedLibraryFile` and `ExportedLinkMeta`; `ExportedFile`, `folder` and `_imageFiles` stay as import-only definitions, described as pre-4.17.
- **Import.** `library_file` records land in Uploads `imported/` or the mapped project's store; meta written; subjects remapped through the id maps and dropped when missing (today's `LINKED_TO` rule). Old `file` records go through the same path; the importer keeps an `idMaps.storedFiles` (old `files.id` or old link id → new link id) that `remapEntity` uses for every `ID_FIELDS` entry whose target is a stored file, so a pre-cutover bundle's attachments and avatars arrive as link ids. Old `_imageFiles` become meta on the vault's links.
- **Backup.** From Phase 7 backups carry the three mount-index tables (`dumpMountIndexTable`); from Phase 11 they no longer carry `files.json` or `folders.json`, and archive bundles carry their sidecar.
- **Restore.** A pure fold, `foldLegacyFileRows` in `lib/backup/restore/legacy-migrations.ts` (where outfit presets and equipped slots have been folded since 4.5), turns an archived `files.json` into meta and alias rows against the archived links (recorded, else inferred as in §5.4), queues disk-keyed and unmatched rows for today's replay through `writeLibraryFileBytes`, and builds the `files.id → link id` map the reference remap uses. `ARCHIVE` rows become sidecars.
- **For how long.** Import and restore read the pre-cutover shapes permanently. A backup can be a user's only copy, and refusing it loses data.

### 5.10 The Library browser

**Components** (`components/library/`): `LibraryBrowser.tsx` is `DocumentStoreBrowser` moved and given a `view` prop; `DocumentRow`, `DocumentTile`, `DocumentViewer`, `DocumentDestinationDialog`, `DocumentFileDialogs` and `document-item.tsx` move with it unchanged; `LibraryPickerModal.tsx` is the browser in pick mode inside a `BaseModal`. It stays on the 4.12 `FolderBrowserShell` (`components/item-browser/`). Image viewing stays `ImageDetailModal` / `FullScreenImageViewer`.

**Saved views as data** (`lib/library/views.ts`, client-safe):

```ts
type StoreRef = { id: string } | { uploads: true } | { projectId: string } | { characterVault: string }
type LibrarySource =
  | { kind: 'store'; store: StoreRef; folder?: string }   // one store, optionally rooted at a folder
  | { kind: 'photo-albums'; album?: string | null }       // the My Photos roll-up, GET /api/v1/photos
  | { kind: 'avatar-rolls'; characterId: string }         // GET /api/v1/characters/[id]/avatar-rolls
interface LibraryView {
  id: 'files' | 'photos' | 'character-album' | 'avatar-rolls' | 'project-files' | 'store'
  source: LibrarySource
  layout: 'list' | 'grid'                                // default; the user's toggle is remembered per view id
  imagesOnly?: boolean
  actions: readonly LibraryActionId[]                    // open, download, share, move, copy, link, delete,
                                                         // caption, set-avatar, keep-in-album, upload
}
filesView(), photosView(album?), characterAlbumView(characterId),
avatarRollsView(characterId), projectFilesView(projectId), storeView(storeId)
```

**Data hooks.** `useLibrarySource(view)` (`components/library/useLibrarySource.ts`, grown from `useDocumentStoreSource`) resolves the `StoreRef` with the existing hooks (`useUploadsStoreId`, `useProjectStoreId`, the character's vault id) and reads through the existing endpoints and `queryKeys` blocks, so the `mountPoints` and photos realtime topics keep invalidating it: `queryKeys.mountPoints.files(id)`, `queryKeys.photos.list(filters)`, `queryKeys.characters.avatarRolls(id)`. No new route and no new key block. Entries are normalised to `LibraryEntry = DocMountBrowserEntry & { folder: string; meta: LinkMetaSummary | null }`; from Phase 8 the store listing (`GET /api/v1/mount-points/[id]/files`) joins `meta` in the same mount-index query. Writes stay the existing `/api/v1/mount-points` verbs and the album, roll and avatar actions.

**The doors.**

| Door | Today: component, route, data | Afterwards | What the user sees change |
|---|---|---|---|
| Files | `app/files/FilesView.tsx` → `UploadsStoreBrowser` → `DocumentStoreBrowser`; `/files`; store listing | `LibraryBrowser` + `filesView()` | the subtitle wording only |
| My Photos | `app/photos/PhotosView.tsx` (own grid, album selector); `/photos`; `GET /api/v1/photos` (`user-gallery-service.ts`) | `LibraryBrowser` + `photosView(album)`, grid by default, album selector above it | a list layout; with one album chosen, its folders; the same ⋮ menu as Files (move, copy, link, share, caption) |
| A character's album | `EmbeddedPhotoGallery` in `app/aurora/[id]/sections/AppearanceSection.tsx`; `PhotoGalleryModal` character modes in the Salon; `GET /api/v1/characters/[id]/photos` | `characterAlbumView` (the vault rooted at `photos/`), in the section and in a `LibraryPickerModal` | list and grid; the store browser's ⋮ menu |
| Avatar Rolls | `AvatarRollsSection` under the album; `GET …/avatar-rolls` (`files` rows with `generationKey`) | `avatarRollsView`, collapsed under the album as today | the same rows and menu as the album |
| A project's Files card | `app/prospero/[id]/components/FilesCard.tsx` (own list from `?action=list-files`, `ProjectStoreBrowser` in a modal) | `LibraryBrowser` + `projectFilesView` in the card, compact list; Browse All opens the same view in the modal | rows look like Files' rows and carry the ⋮ menu |
| The Scriptorium | `ScriptoriumView` (store cards); `DocumentStoreDetailView` with `DocumentStoreBrowser`; `/scriptorium`, `/scriptorium/[id]` | unchanged pages; the detail renders `storeView(id)`. It stays the administrative view: create, edit, scan, convert, delete stores | nothing |
| Pickers | `AvatarSelector` over `image-gallery.tsx` (`GET /api/v1/images`, every IMAGE row filtered by tag); `LibraryFilePickerModal` gallery step | `LibraryPickerModal` over the character's album and rolls (or the persona's), and over `photosView` for attachments | the avatar picker shows that character's album and rolls with an "All photos" choice, not every image row in the instance |

Deleted after Phase 9: `UploadsStoreBrowser.tsx` and `ProjectStoreBrowser.tsx` as components (their id hooks move to `lib/library/`), `PhotosView`'s grid, `EmbeddedPhotoGallery`'s album grid (`GalleryGrid`, `GalleryControls`, `GalleryImage`, `useGalleryData`), `AvatarRollsSection`, `image-gallery.tsx`, `avatar-selector.tsx`, `PhotoGalleryModal`'s character modes (its chat mode stays: a chat's gallery is not a store view), and `GET /api/v1/images`' list once nothing calls it (kept and marked agent-only per the API spec if an agent caller remains). `WardrobeImagesSection` stays with the item families.

**Rail and tabs afterwards.** The Library group keeps its six entries in today's order (Projects, Files, The Scriptorium, My Photos, Open Document…, Search & Replace). `/files` and `/photos` and their tab kinds stay; each page renders `LibraryBrowser` with its view. Labels are the wording spec's.

Grep-test `__tests__/unit/components/library/one-browser.test.ts`: outside `components/library/`, nothing renders `FolderBrowserShell` over a store, or fetches `/api/v1/photos`, `/api/v1/mount-points/*/files` or `/avatar-rolls` for a listing.

### 5.11 Names

The three instance stores keep their names, which are also their `qtap://` addresses: **Quilltap General**, **Quilltap Uploads**, **Lantern Backgrounds**. "General" means Quilltap General only. "The general shelves" is retired from the UI, help and developer rules; the Files page subtitle becomes "Your uploads: files that belong to no project" and help calls the store Quilltap Uploads. Library view names handed to the wording spec: **Files** (Quilltap Uploads), **My Photos**, **Photo Album** (a character's), **Avatar Rolls**, **Project Files**.

### 5.12 `folders`

Delete the two writers, stop exporting and backing up `folder` / `folders.json`, accept and ignore both on import and restore, stop deleting them in delete-all, delete `FoldersRepository`, drop the table (`drop-legacy-folders-table-v1`, label `'Clearing out the old card index nobody has consulted since the move…'`). The "Legacy `folders` rows" section of `document-stores.md` and the `folders.ensureByPath` mention in `data-and-jobs.md` go.

### 5.13 Documentation every phase keeps current

DDL.md (`files`, `folders`, `chat_avatar_timeline`, the mount-index sections, the new tables, Known keys for `fileReferenceRetarget`); `document-stores.md` ("Deleting by `mount-blob:` key" is replaced by §5.8's door in Phase 11; "The general shelves and stray files" rewritten in Phases 1 and 11); `concierge-and-images.md` ("the file row … records the prompt" → the link's meta, Phase 8); `data-and-jobs.md` export exclusions (`isFileExcludedFromExport` loses its `files` categories in Phase 11); `BACKGROUND_JOBS_CHILD.md` (bridge writes carry meta, Phase 7); `CHANGELOG.md` for every phase; help pages as listed per phase.

## 6. Phases

Step A is Phases 3–5; its window, in which readers accept a `files.id` in a stored reference, opens with Phase 3 and closes with Phase 5. Step B is Phases 7, 8, 10 and 11; its window, in which `files` rows and link meta are both written, opens with Phase 7 and closes with Phase 11. Phases 6 and 9 are the browser. A migration phase is a hard stop in CLAUDE.md's sense only for its checks (`reportProgress`, pretty label, `npm run build:cli-migrations`). No phase changes `packages/` contents other than `packages/quilltap` (Phase 11), which publishes at release; no plugin changes.

1. **Names and #520.** `help/navigation.md` Files row ("Files that belong to no project, in the Quilltap Uploads store"); "general shelves" replaced in `app/files/FilesView.tsx`, `UploadsStoreBrowser.tsx`, `LibraryFilePickerModal.tsx`, `help/files.md`, `file-uploads.md`, `file-organization.md`, `file-search-preview.md`, `files-with-ai.md`, `docs/developer/rules/README.md` and `document-stores.md`; the three server comments say "Quilltap General". Copy only.
2. **Drop `folders`** (§5.12). Migration `drop-legacy-folders-table-v1`. Behaviour-neutral. V4test: `db --instance V4test "SELECT name FROM sqlite_master WHERE name='folders'"` returns nothing.
3. **One resolver; new references are link ids** (§5.1, §5.3). Adds `stored-file-ref.ts`; replaces every §1 dual probe with it (the `legacy-row` branch keeps old data readable); switches the writers and API outputs. Before: Phase 1. Not behaviour-neutral: ids in API responses and tool results become link ids (CHANGELOG). Tests: each writer's test asserts the bound id is the bridge's `linkId`; the chokepoint test.
4. **Rewrite existing references** (§5.4). Migration `retarget-file-references-to-links-v1`, the alias table and repository, the boot step. Before: Phase 3 shipped (else new `files.id` references keep arriving). V4test, before and after: the counts in §7.
5. **Refuse the old shape in stored references.** Delete the `legacy-row` branch; `assertLinkId` at every reference write (character `avatar`, chat `set-avatar`, item image choice, message send, persona avatar); request bodies take `linkId` only (a `fileId` is a 400 naming the field); `ID_FIELDS` targets become `docMountFileLink`; import and restore build `idMaps.storedFiles`. Before: Phase 4 has run on V4test. Not behaviour-neutral for API callers that still send `fileId`.
6. **Library browser core.** `components/library/`, `lib/library/views.ts`, `useLibrarySource`; Files, the Scriptorium detail, the project Files card and Document Mode's picker on it. Behaviour-neutral (they are `DocumentStoreBrowser` today). Can start after Phase 1.
7. **Link meta beside the link** (§5.5). Tables, repository, `removeLinkTx` / `addLinkAt` changes, bridge `meta` / `subjects` inputs, dual write from every writer in §5.6; migration `copy-file-metadata-beside-links-v1` (label `'Pinning each picture’s provenance to the picture itself…'`) backfills from `files` rows through `mountLinkId` or the alias, resumable by `INSERT OR IGNORE`. Backups carry the new tables. Behaviour-neutral (readers unchanged).
8. **Readers on meta; writers stop writing rows.** Avatar cache, Avatar Rolls, uncensored lookup, dynamic-background pools, chat gallery, context builder, transcript projection, item picture history, `getFileAssociations`, `collapse-stale-chat-assets`, home data, project info, help chats, the store listing's `meta`; `files.linkedTo` readers move to subjects; project `add-file` / `remove-file` become store moves (`moveFile`) into or out of the project's store. Every writer but the archive service stops creating rows. Behaviour-neutral for the user. Tests: the existing suites for each reader, re-pointed at meta fixtures.
9. **Library views for pictures** (§5.10). My Photos, the character album, Avatar Rolls, the persona and character avatar pickers, the attachment picker; the project Files card's own list as a compact Library list (§5.10's table; Phase 6 moved only its Browse All dialog, since the card's list is a visible change, and this phase's help list already names `project-files.md`; settled during the run, 2026-12-10); the deletions listed in §5.10; `deleteStoredFile` (§5.8) behind every delete. Before: Phases 6 and 8. Help: `photo-gallery.md`, `character-gallery.md`, `profile-avatar.md`, `project-files.md`, `file-uploads.md`, `files.md`.
10. **Export, import, backup, restore on the new shape** (§5.9). Export schema, `foldLegacyFileRows`, `idMaps.storedFiles`. Before: Phase 8. Not behaviour-neutral (the `files` export format). Help: `system-import-export.md` ("Files & Folders" becomes "Files").
11. **Retire `files`.** Archive sidecars (the archive service, `archive-reencrypt.ts`, the CLI readers); thumbnails by link id and the sweep; strays from disk; `watcher.ts` and `reconciliation.ts` and their start-up subsystem entry deleted; `deleteMountBlob` and the `mount-blob:` storage-key helpers deleted with their last caller; `FilesRepository`, `FileEntrySchema` and `BinaryIndexEntrySchema` deleted (the enums move to the link-meta types); `/api/v1/files/[id]` and `/api/v1/images/[id]` serve by link or alias only. Migration `drop-files-table-v1` (label `'Retiring the old parcel ledger, every entry now kept on the shelf beside its parcel…'`): `shouldRun` is true only when every row is accounted for (meta or alias present, or an `ARCHIVE` row with its sidecar), with `skipMeansNotYet: true`; until then the start-up log names the count. Before: Phases 8 and 10 in a release that has shipped, so every instance has written meta for its rows.

## 7. Tests and gates

- Phase 2: `__tests__/unit/migrations/drop-legacy-folders-table.test.ts`; the backup, export and import tests lose their folder fixtures and gain one asserting an old `folder` record is ignored.
- Phase 3: `__tests__/unit/lib/files/stored-file-ref.test.ts` (link, alias, legacy row, nothing); `stored-file-ref-chokepoint.test.ts` (§5.1); updated writer tests for the avatar job, story background, image tool, chat uploads and item pictures.
- Phase 4: `__tests__/unit/migrations/retarget-file-references-to-links.test.ts` over a fixture with a recorded row, an inferred row, two rows with identical bytes and name, a disk-keyed row, a row with no bytes, a content id in `attachments`, and a second run that changes nothing; `__tests__/unit/lib/startup/settle-legacy-file-references.test.ts` (project properties and one item family; a failed item save leaves the flag unset).
- Phase 5: `id-fields-guard.test.ts` keeps passing with the new targets; an import test of a pre-cutover bundle whose attachments arrive as link ids.
- Phase 7: `doc-mount-link-meta.repository.test.ts`; extended `delete-path-chokepoint.test.ts` and `removeLinkTx` tests (meta, subjects and aliases go with the link); an `addLinkAt` test (descriptive meta copied, `generationKey` and subjects not); `method-classification-guard.test.ts` covers the new repositories; the backfill migration test.
- Phase 9: `one-browser.test.ts`; component tests for `LibraryBrowser` per view with `renderWithQuery`; `deleteStoredFile` tests (associations, dissociate, a shared-content delete that keeps the other link).
- Phase 10: export, import and restore round trips of a `files` export and of a pre-cutover backup through `foldLegacyFileRows`.
- Phase 11: a grep-test that nothing under `lib/`, `app/`, `components/` or `packages/quilltap/lib` names `repos.files` or `FROM files`; the drop migration's waiting case.

**On V4test after each migration phase** (read-only; `Q='node packages/quilltap/bin/quilltap.js db --instance V4test'`):

- Before Phase 4 (baseline, 2026-12-07): `$Q "SELECT COUNT(*) FROM files"` → 32; `$Q "SELECT COUNT(*) FROM chat_messages m, json_each(m.attachments) j WHERE j.value IN (SELECT id FROM files)"` → the number of attachment references that are `files.id` (nonzero).
- After Phase 4: that attachment count, and the same query for `characters.defaultImageId`, `json_each(characters.avatarOverrides)`, `chats.characterAvatars`, `chats.storyBackgroundImageId` and `chat_avatar_timeline.imageId`, return 0 except for ids whose row has no bytes (3 rows on V4test have none; one of them, a Markdown attachment, is referenced by one message, so the attachment query returns 1). `$Q --mount-points "SELECT matchedBy, COUNT(*) FROM doc_mount_link_aliases GROUP BY 1"` totals 29. `$Q "SELECT value FROM instance_settings WHERE key='fileReferenceRetarget'"` → `"done"` after one boot.
- After Phase 7: `$Q --mount-points "SELECT COUNT(*), SUM(generationKey IS NOT NULL) FROM doc_mount_link_meta"` equals the number of non-`ARCHIVE` rows with an alias or `mountLinkId`, and the `files` count of rows with a `generationKey`.
- After Phase 11: `$Q "SELECT name FROM sqlite_master WHERE name='files'"` returns nothing; the meta count is unchanged; `node packages/quilltap/bin/quilltap.js db characters archives --instance V4test` runs.
- By hand after Phase 9: open each door in §5.10, set a portrait from the album and from Avatar Rolls, delete a picture that is a chat attachment and see the associations in the confirmation, and attach a picture from My Photos to a chat.

## 8. Decisions

**Decided by the owner (2026-12-07):**

- Decision 10: the document-store link becomes a stored file's only identity, in two steps: first rewrite the remaining `files.id` references to link ids and delete the dual-probe code; then move the leftover metadata beside the link and retire the `files` table. Files, My Photos, a character's album, a project's Files card, the Scriptorium and avatar rolls become saved views of one Library browser. A multi-release programme.
- Decision 16: deletes stay permanent; no undo and no Trash. Only confirmations improve.
- Settled defaults this spec follows: the three general stores stay three stores, with user-facing names fixed so "general" means one thing; the legacy `folders` table goes.

**Settled in this spec** (each with the phase it would have to be overruled before):

1. Link metadata is a side table in the mount-index database keyed by link id, not columns on `doc_mount_file_links`: it leaves with the link in `removeLinkTx`'s transaction, `moveLink` needs nothing, and 32 of V4test's 1,363 links would use it. Before Phase 7.
2. Subjects stay untyped ids, as `linkedTo` is: classifying item ids would mean reading every vault, and every reader asks "files for this id". Before Phase 7.
3. A copy or hard link carries the descriptive meta but not `generationKey` or subjects; a move keeps everything. Before Phase 7.
4. Meta is written in the parent with the link, through the bridge's host-RPC call, never buffered, because an autonomous turn's mount-index partition is best-effort. Before Phase 7.
5. Aliases are permanent and read by one function at three doors (byte routes, image tools, chat gallery prose), because prose and quoted uuids in old chats cannot be rewritten. Before Phase 4.
6. Rows without a recorded link are matched by store, content, name and time, recorded as `inferred`, and `files.mountLinkId` is still never backfilled. Before Phase 4.
7. A reference to bytes that are gone is left as it is; it already names nothing, as a reference to a deleted link does. Before Phase 4.
8. Store-held references (project properties, item `imageFileId`) are rewritten by a boot step through their own write doors, not by raw SQL in the migration, following the 4.13 built-in template rekey. Before Phase 4.
9. `characters.archivedAvatarFileId` is nulled in Phase 4; nothing has written it since the archive revision. Before Phase 4.
10. Import and restore read pre-cutover shapes permanently. Before Phase 10.
11. The `files` export type keeps its id and label and carries `library_file` records; `_imageFiles` and `folder` records are import-only. Before Phase 10.
12. Archive bundles stay on disk at today's key with a `bundle.json` sidecar; `archiveFileId` keeps its name. Before Phase 11.
13. Thumbnails stay a disk cache keyed by link id, with no row. Before Phase 3.
14. Every delete goes through `deleteStoredFile`, which always checks associations; the store browser's delete gains the check. Before Phase 9.
15. The Library reuses existing endpoints and query keys; no `/api/v1/library` route. Before Phase 6.
16. `/files`, `/photos` and their tab kinds stay; each renders the Library with its view. Before Phase 6.
17. The avatar picker lists the character's (or persona's) album and rolls with an "All photos" choice, not every image row. Before Phase 9.
18. Store names are unchanged (they are addresses); "the general shelves" is retired. Before Phase 1.
19. `drop-files-table-v1` waits (`skipMeansNotYet`) while any row is unaccounted for, rather than failing start-up. Before Phase 11.

## 9. Outcome

### Phase 1 (S7.P1), 2026-12-07

Copy only. "The general shelves" is now "Quilltap Uploads" on the Files page, in the attachment picker comment, in the Files help pages and in `document-stores.md`; `help/navigation.md` says Files holds files that belong to no project, in the Quilltap Uploads store. The three server comments and `PROMPT_ARCHITECTURE.md` say "Quilltap General". Fixes #520.

### Phase 2 (S7.P2), 2026-12-09

The legacy `folders` table is dropped by `drop-legacy-folders-table-v1` (label "Clearing out the old card index nobody has consulted since the move…"), registered after `rehome-retired-user-rows-v1` and depending on it, on `sqlite-initial-schema-v1` and on `collapse-duplicate-folders-v1`. Its two writers are gone: the `files/` watcher no longer records a folder that arrives on disk (it still records every file beneath it), and the story-background job no longer ensures a `/story-backgrounds/` row. `FoldersRepository`, `FolderSchema`, the `folders.ensureByPath` method classification, the `folder` id-field entries, the restore step, the import's folder tree and the delete-all pass are deleted. `files` exports no longer write `folder` records and backups no longer write `data/folders.json`; import (stream and the legacy single-JSON path) and restore accept both and ignore them with a debug log. `ExportedFolder`, `QtapFolderRecord` and the schema's `ExportedFolder` (and `counts.folders`) stay as import-only definitions. `folders` leaves `LEGACY_OWNER_COLUMN_TABLES`. `document-stores.md` loses its "Legacy `folders` rows" section, `data-and-jobs.md` its `folders.ensureByPath` mention, and DDL.md records the drop. No help page said anything that became false.

Departures and notes:

- The drop does not snapshot the rows (as `drop-outfit-presets-table-v1` did): they held only paths, which every `files` row and store link still carries.
- `sqlite-initial-schema-v1` still lists the table, as it lists `file_permissions`: a new instance creates it and drops it at the same start-up. `OWNER_TABLES_NOT_REHOMED` in `lib/database/rehome-owner-rows.ts` keeps `folders` as documentation of the initial schema's owner tables (its test compares against that schema); neither the re-home migration nor `migrateUserId` queries it.
- `docs/developer/BACKGROUND_JOBS_CHILD.md` also changed: its method-override list named `folders.ensureByPath`, and the story-background and character-avatar rows named `folders.create` / `folders.findByPath` (the avatar row was already stale).
- The single-user equivalence snapshot changed: it seeded a folder and recorded two `folders` reads, and the files export and backup counts carried it. Every other change in the snapshot is an id placeholder renumbered after the dropped folder id.
- The spec's import test is the export round trip's (an older `files` bundle's `folder` record is ignored and not counted as an unknown kind); there is no executor-level files-import test to extend.

### Phase 3 (S7.P3), 2026-12-09

`lib/files/stored-file-ref.ts` is the resolver: `resolveStoredFile` (link, then legacy row), `assertLinkId`, `storedFileUrl`, and the helpers its readers needed — `resolveStoredFiles` (a batch for chat lists), `resolveStoredFileImage` (id, link id, mount URL, MIME type, sha), `readStoredFileBytes`, `linkIdForFileRow`, `findLinkByContentId` (the older content-id attachments) and `buildMountFileUrl` (moved here). The legacy-row step is `findLinkForLegacyFileRow` in the new `lib/file-storage/legacy-row-link.ts`, beside `likelyLinkOf`, which moved there from `store-blob.ts` so readers do not import the write pipeline; it is §5.4 step 1's mapping. Every §1 dual probe now goes through it: the character-avatar readers (`lib/photos/resolve-character-avatar.ts` and its test are deleted; chat enrichment, the Salon avatar loader, the opening defaults, the enrichment middleware, seeding, absent mentions, disguises and stale-asset collapse take `resolveStoredFileImage`), the character PNG export, the attachment loader in `chat-files-v2.ts`, the chat gallery (rows, attachments, current avatars and the prose pass), transcript projection, cascade delete, `/api/v1/files/[id]` (download, thumbnail, delete), `/api/v1/images/[id]` (GET, DELETE, tags), the photos routes and `user-gallery-service`, the photo tools' `uuid`, `useImageActions` (it sends `{ linkId }` with whichever id it holds) and the import reconcile's avatar checks. `fromText: true` is passed at the byte routes, the image tools and the chat gallery's prose pass only. The grep-test `stored-file-ref-chokepoint.test.ts` holds §5.1's three Phase 3 clauses; run against the pre-change `images/[id]/route.ts` and `resolve-character-avatar.ts` it fails on both.

Writers bind or return the bridge's `linkId`: the avatar job (`bindAvatarToChat`, the timeline, overrides and the notice; a cache hit binds the cached row's link through `linkIdForFileRow` and regenerates when no link holds it), the story-background job (chat and project), `generate_image` (`id`, `url`, `filepath`, Lantern notice), `postLanternImageNotification` (its parameter is now `linkId`), chat uploads (answer and `attachments`), `images-v2.ts`, `app/api/v1/files/shared.ts` (`id` is the link id, `fileId` the row's), `app/api/v1/images/route.ts` (list and generate), the item-image modules and routes, the wardrobe preview route and Avatar Rolls (`AvatarRollEntry.linkId`; the client's promote and keep send it). The chat `set-avatar`, character `?action=avatar`, story-background and profile avatar routes store the resolved link id whatever id they are sent. Thumbnails are generated and cached under the id requested; delete and overwrite clean both of a row's ids, and the orphan sweep keeps a thumbnail named by a link. The Almanack writer already recorded `mountLinkId` (§5.3 was stale) and is unchanged.

The traced item held: an item-image test asserting the bound `imageFileId` is the bridge's `linkId` failed on HEAD (it bound the row's id) and passes now.

Departures and notes:

- **The alias step.** `StoredFileVia` is `'link' | 'legacy-row'` in this phase: there is no alias table to read, and a branch that always answers nothing would be a stub. `fromText` is accepted, logged and passed at exactly the three doors, so Phase 4 adds `'alias'` to the union and one lookup between the link and legacy-row steps without touching a caller. §7's "alias" case in `stored-file-ref.test.ts` arrives with it.
- **Readers of the row behind a reference.** About twenty readers outside the §1 table look up a `files` row by the id a reference holds (provenance, tags, `linkedTo`, the context builder, Courier, the project file actions, the wizard and AI import). They take `files.findByIdOrMountLinkId` / `findByIdsOrMountLinkIds` (new, with `findByMountLinkId`), and `files.addLink`, `addTag` and `removeTag` accept a link id. That keeps §5.6's `addLink` callers unchanged, and the job child's buffered `addLink` replays correctly in the parent. `files.mountLinkId` has no index, so these lookups scan; adding one needs a migration, which this phase does not have.
- **Bytes outside any store: kept readable through a row fallback until Phase 4's boot step.** The resolver answers null for a row no store holds (a disk-keyed row, or a mount-blob row whose links are gone) and for an archive bundle. Those rows stay readable as before this phase through one fallback in `stored-file-ref.ts`: `findUnstoredLegacyRow` (a row with a storage key that is not an `ARCHIVE` bundle), `readUnstoredLegacyRowBytes` (through the file storage manager) and `legacyRowUrl` (the row's `/api/v1/files/<id>`, which the byte route still serves). `resolveStoredFileImage` / `resolveStoredFileImages` answer such a row with `via: 'unstored-row'` and `linkId: null`, which covers the avatar display paths (chat enrichment, the enrichment middleware, the Salon avatar loader, the chat gallery's avatars and portraits, the opening defaults, absent mentions, disguise portraits, seeding's "already has an avatar" check and stale-asset collapse's kept hashes) and story-background display (chat enrichment, the project chat list and background, the character's chat list). The attachment loader (`loadUnstoredLegacyRowAsAttachment`, same transport shrink and provider resize backstop as a stored file), the chat story-background action, the chat gallery's prose pass, `describe_image` / `show_image`, Courier descriptors, My Photos and character-album saves, the profile avatar, the character PNG export, cascade delete and the import's avatar existence check each take the same fallback. Chat `set-avatar`, character `?action=avatar` and the avatar job's cache hit bind the row's id for such a row (there is no link to bind). `/api/v1/files/[id]` (download and thumbnail) falls back to the row by its id or its recorded link id, so archives still download. Phase 4's `settleLegacyFileReferences` files these rows into a store and rewrites their references; Phase 5 deletes the fallback with the `legacy-row` branch.
- **Paths that already failed for a disk-keyed row before this phase, left as they were:** a message attachment by `files.id` in the chat gallery's attachment pass and in transcript projection (both list such a row through the row's `linkedTo` pass instead, unchanged). The avatar job's cache hit on a disk-keyed roll binds the row's id, as before; a mount-blob roll no link holds any more (its bytes went with its last link) is now treated as a miss and drawn again, where before this phase it bound a picture that no longer existed.
- **Avatar URLs.** A character whose reference is still a `files.id` now gets the link's mount URL (`/api/v1/mount-points/<id>/blobs/<path>`), as a link reference always did, rather than `/api/v1/files/<files.id>`. Story backgrounds use `storedFileUrl(linkId)`.
- **Chat upload dedupe.** A project-less upload reuses an earlier row only when its recorded link is in Quilltap Uploads (§5.3's "same store"); a project upload no longer matches uploads elsewhere, and writes its own link. A duplicate-name answer's `existingFile.id` is the reference id.
- **Listings that enumerate rows.** The chat gallery and `GET /api/v1/chats/[id]/files` still list a row by its row id (they enumerate rows, and enumeration moves with Step B); a row and its link are recognised as one entry, so an attachment held by link id is not listed twice.
- **`keep_image`** answers its album link as before, but its result's `file_id` is still the kept row's id. `show_image` given a picture outside the album shows the character's kept copy found by content, and asks for `keep_image` when there is none.
- **Import `execute.ts`.** Its id checks are per-table `preserveIds` collision checks, not dual probes, and are unchanged; only `reconcile.ts`'s avatar existence checks were probes.
- **Found, not fixed (outside the row):** `DELETE /api/v1/images/[id]` given an album link id (no row) answers its metadata and deletes nothing, as before this phase.
- The layering baseline lost `chat-enrichment.service.ts → lib/api/middleware/file-path.ts`, and the `typecheck:tests` baseline fell from 1339 to 1338.
- No help page said anything that became false.

### Phase 4 (S7.P4), 2026-12-10

`doc_mount_link_aliases` is in the mount-index database with §5.4's DDL (single source `lib/database/backends/sqlite/doc-mount-link-aliases-ddl.ts`), `DocMountLinkAliasSchema` in `lib/schemas/mount-index.types.ts`, and `DocMountLinkAliasesRepository` (`findLinkIdByLegacyFileId`, `findAllWithLiveLink`, `addAliases`, `verifyStructure`) in the container and the mount-index write partition. `removeLinkTx` / `removeLinksTx` (and so `removeMountLinksTx`) delete a link's aliases in their transaction. `resolveStoredFile` has the alias step between the link and legacy-row steps, for `fromText` only (`via: 'alias'`); no caller changed. Migration `retarget-file-references-to-links-v1` (label as §5.4) writes the aliases (step 1, `matchLegacyRowsToLinks` beside `likelyLinkOf`), rewrites the eight main-database holders through `lib/files/retarget-references.ts` (one function per holder, one table per transaction), nulls `characters.archivedAvatarFileId` (deleting those thumbnails' `files` rows that nothing else names), and adds `idx_files_mountLinkId` last. The boot step `settleLegacyFileReferences` files disk-keyed rows, rewrites the main database through every live alias, and rewrites project backgrounds and item pictures in all four families; it records `fileReferenceRetarget: "done"`. Backups carry the table (`data/doc-mount-link-aliases.json`, no format change); restore puts it back in both modes; delete-all and a replace restore empty it. The §7 tests are in place, with `link-aliases-backup.test.ts` beside them.

Departures and notes:

- **More rows than links.** When the rows naming one content in one store outnumber its links (after links other rows recorded are taken out), the extra rows share the link they most likely made (`likelyLinkOf`), still `inferred`. Two rows with identical bytes and name get two links whenever two exist. Sharing keeps a leftover row's references showing the same picture (every candidate holds the same bytes), as the legacy-row read already did; leaving it without an alias would have made those references name nothing after Phase 5. The migration's result message counts the shared ones.
- **Which links count as taken.** A link another row recorded (`mountLinkId`) or was given by an earlier run is out of the inferred pool. A recorded link is not exclusive among recording rows: two rows that both recorded one link both get it, as recorded fact.
- **The table is not minted from the Zod schema.** The generated-DDL repository base assumes an `id` key; this table's key is `legacyFileId`. The repository follows `DocMountBlobsRepository` (raw connection, `dbTarget: 'mountIndex'`, DDL from its single source, none on a read-only handle). `findAllWithLiveLink` joins the links table, so the boot step never rewrites to a link that has gone.
- **`shouldRun`** is "the `files` table exists and `idx_files_mountLinkId` does not": two `sqlite_master` lookups. The index is created last, so a run cut off anywhere is asked again, and rows that can never be aliased do not hold it true. The migration is `resumable` (review round 1): a failure defers it, the server starts, and the next start redoes only what is left (the alias table is the memo; every holder skips values that are already link ids). The boot step does nothing until the migration is in `migrations_state` (`isMigrationRecordedIn`, `migrations/lib/ledger-read.ts`), so it never records itself done over a half-written alias table.
- **The boot step is registered in `instrumentation.ts`**, not `lib/startup/index.ts` (which only re-exports the plugin and start-up state modules): as Phase 3.4c, after both the vault backfill chain and the database-store scan settle, and inside the UI start-up gate's settle list, so the progress screen holds while it runs and nobody is editing an item it rewrites.
- **`fileReferenceRetarget` is a `state` key with its own accessors** (`isFileReferenceRetargetDone`, `markFileReferenceRetargetDone`), stored as JSON `"done"`, not a field of `getInstanceSettings` / `updateInstanceSettings`, which serve only the 25 preference keys. The writer refuses in the job child as `updateInstanceSettings` does. Being `state`, it is not in the Instance Settings export.
- **The boot step repoints each row it files** (`storageKey`, `mountLinkId`, and the stored type, size and hash), as the stray-file tool's "file" does. §5.4 does not say; it is recorded fact (Quilltap wrote that link), it makes the row stop being disk-keyed (so no later boot files it twice), and it lets `deleteMountBlob` and the legacy-row read find the link. An alias written before a pass was cut off is the memo: the next pass repoints from it instead of filing a second copy. The loose original is **not** deleted (the stray tool deletes it when it files a stray): a bitmap is stored transcoded to WebP, so the original may be the only lossless copy. The next boot's reconciliation lists it as a stray; `help/files.md` says so.
- **Strays are filed only when something names them; `BACKUP` rows never.** A row `isLoose` (`lib/files/stray-files.ts`, now exported) calls a stray is filed when it already has an alias or a stored reference names it (a main-database holder, a project background, an item picture); an unreferenced stray is left for the stray tool (counted as `straysLeft`), since filing it here too would leave two copies once the operator files strays, and every original this step leaves becomes such a row. `BACKUP` rows are backup archives, never a stored file a reference names.
- **A disk-keyed row's project.** It is filed into its project's store when the row names a project that exists, that store takes uploads, and the row's folder is a valid store path. Otherwise it goes to Uploads `recovered/` under its own name (counted as `projectFallbacks`; the row's `projectId` is cleared), so a project with no database-backed store or a folder the normaliser refuses can never hold the step open.
- **Bytes the store already holds are not written twice.** Before writing, the step looks in the target store for a link whose content has the row's SHA-256 (the hash of the bytes as read, or of what `transcodeBlobForStore` would store, since a bitmap is kept as WebP) and aliases that link, preferring one no other alias claims, then one outside `photos/`. This also closes the window where a pass wrote the bytes and was cut off before the alias. A match is by hash only, never by name: a transcode that is not byte-stable would miss, and the step then writes a second copy, which costs space and loses nothing.
- **What holds the step open.** Only a failure a retry could cure leaves the flag unset: a write that throws, Uploads not provisioned, a project, item folder, store list or alias read that fails, or an item changed since it was read. A row whose bytes are gone from disk is counted (`noBytes`), logged, and its references are left as they are; it is not a failure, so the step can finish. A malformed alias row is skipped with a warning (`findAllWithLiveLink` safe-parses each row). Two reads stay strict, because a failure there must not read as "nothing to do": `files.findAllOrThrow` and `projects.findAllRawOrThrow`. The store list is read with the non-strict `docMountPoints.findAll`, and an empty answer while a General store id exists counts as a failure.
- **Archived avatar thumbnails.** The migration collects every `characters.archivedAvatarFileId`, deletes each one's `files` row unless a holder in §5.2 also names that id (checked by running the holders with a recording retargeter that writes nothing), and nulls the column, in one transaction. The bytes on disk stay and become strays. §8 item 9 says only "nulled"; without the delete each thumbnail row would be a disk-keyed row the boot step files into Uploads for no reader.
- **Item pictures in an archived character's vault are not rewritten** (a tombstone takes no write), and keep their `files.id`; logged and counted, and not a failure, so the step can finish. Item folders are read in database-backed stores only (every vault, project, group and General store is one); a folder-backed store is skipped and counted (`folderStoresSkipped`) in the result and the log. An item is rewritten inside its folder's write chain against the item as it is then: the Wardrobe's plan form, and for the kernel families `updateMany` with a guard that refuses the batch when an item no longer holds the id it was read with (retried next boot). The Disguises grep-test (`lib/disguises/chokepoints.test.ts`) lists the boot step as a writer.
- **A recorded link is not taken from its row by a twin.** When one row recorded a non-`photos/` link and a twin with the same bytes and name has none, the twin's pool is the non-`photos/` links less those claimed; if that is empty it shares the recorded link (`likelyLinkOf`) rather than taking a `photos/` copy, keeping `photos/` links for rows that only a `photos/` copy can serve. When the store holds only `photos/` links for the content, they are the pool. Tested in "more matching cases".
- **`deleteMountBlob` reads the alias table** for a row with no `mountLinkId`, before its guess: the row's alias link is taken when it is in the key's store, outside `photos/`, unclaimed by another row's `mountLinkId` and not shared with another row's alias; an alias that fails that leaves the link alone. So of two twins each delete removes its own link. It never writes the alias back into `mountLinkId`.
- **`pendingExternalAttachments[].fileId`** is mapped like an attachment (a content id becomes its oldest link), since the Courier's descriptors are built from a message's attachments.
- **Backups and exports.** Restore never translates ids through aliases (§5.4); it only puts the table back. In new-account mode `linkId` follows the link remap (an alias whose link the backup does not carry is dropped) and `legacyFileId` is kept verbatim: the text that quotes it is not rewritten (`docMountLinkAlias` in `ID_FIELDS`, `legacyFileId` exempt). `.qtap` exports do not carry aliases: the retired ids are this instance's own.
- **Found, not fixed:** a replace-mode restore of a backup made before this phase brings back `files.id` references (and no aliases), and this migration is already in the ledger and the boot step already done, so they are not re-addressed. They still resolve through the legacy-row step until Phase 5; Phase 5 or 10 (`idMaps.storedFiles`, `foldLegacyFileRows`) must cover them before the legacy-row step goes. The same holds for item pictures in archived characters' vaults, on rehydrate.
- No change to the `typecheck:tests` baseline (1338).

### Phase 5 (S7.P5), 2026-12-10

The `legacy-row` step is gone from `resolveStoredFile`: an id is a link, else (from text only) an alias, else nothing; `StoredFileVia` is `'link' | 'alias'`. The unstored-row fallback goes with it (`findUnstoredLegacyRow`, `readUnstoredLegacyRowBytes`, `legacyRowUrl`, and `via: 'unstored-row'` in `resolveStoredFileImage(s)`), as Phase 3's notes said it would, and every caller that leaned on it (the attachment loader, chat enrichment, the chat gallery, My Photos, the photo tools, the Courier, cascade delete, the avatar job's cache, the character PNG export, the profile avatar, character photos, story backgrounds) now reads by link only. `assertLinkId` returns the link and takes the request field it is checking, so the 400 names it; `requireLinkIdField` / `requireLinkIdsField` (`lib/api/stored-file-field.ts`) turn that into the response. Reference writes that assert: character `?action=avatar` (`imageId`), chat `?action=set-avatar` (`imageId`), the persona avatar (`PATCH /api/v1/user/profile?action=set-avatar`, `imageId`), the item picture choice (`assertItemImageChoice` refuses an own picture named by its row id; `set-current` asserts `linkId`), message send (`linkIds`, both send routes). Added to the list because each stores or binds a reference the same way: the project `add-file` / `remove-file` (`linkId`), the gallery saves (`POST /api/v1/photos` and character photos JSON, `linkId`), the Wardrobe's `link-image` (`linkId`), the character wizard's `imageId` / `documentId`, and the AI import's `sourceFileIds`. A body that still sends `fileId` (or `fileIds` on a send) is refused by the schema (`refusedFileIdField`, `z.never()`, `lib/schemas/stored-file-fields.ts`) with a message that names the field; the in-repo clients send `linkId` / `linkIds`. `ID_FIELDS` names `docMountFileLink` for every stored-file reference field (`archiveFileId` and `archivedAvatarFileId` stay `file`); `id-fields-guard.test.ts` passes unchanged. The chokepoint grep-test gains the §5.1 clause: no `files.findById(` outside the repository, the migrations and a named list of row readers Phase 11 retires (it fails when a listed file no longer reads rows, so the list only shrinks).

Restore and import leave only link ids behind:

- **Import** keeps `idMaps.storedFiles` (the renamed `idMaps.docMountFileLinks`): an exported `files.id` → the new link id its record produced or the link that already holds its bytes, and an exported link id → the new link. `remapEntity` resolves `docMountFileLink` targets through it, and a new pass (`reconcileMessageAttachments`) remaps messages' `attachments` and `pendingExternalAttachments` once the files are in. Tests: `stored-files-import.test.ts` (a pre-cutover bundle whose attachments and avatar are `files.id`s; a bundle whose attachments arrive as link ids; an avatar the bundle does not carry).
- **Restore** (both modes) ends with `settleRestoredFileReferences` (`lib/backup/restore/stored-file-map.ts`, step 22p): each restored `files` row is mapped to a link (the backup's own alias for its archived id first, else the S7.P4 planner, now shared from `lib/files/legacy-row-aliases.ts`), an alias is written under the archived id, and the main database and the store-held holders (project backgrounds, item pictures; `rewriteStoreHeldReferences`, factored out of the boot step) are rewritten. A row whose bytes are gone gets no alias and its references are left. Failures are restore warnings, never a failed restore. Test: `restore/stored-file-map.test.ts` on real SQLite (a pre-S7.P4 backup's attachments and avatar end as link ids that resolve; carried aliases win; gone bytes are left; nothing to do when nothing was restored).


Review round 1 (2026-12-10) fixed two regressions this phase caused on real data, where about 95% of `files` rows record no `mountLinkId` and are known only through their alias (Phase 4 rewrote each reference to that alias's link and never backfills `mountLinkId`):

- **The alias is the row-in-hand answer.** A `files` row's link is its recorded `mountLinkId`, else its alias's link while that link exists, else none. Read without `fromText` (none of the three text doors changed): `linkIdsForFileRows` (one batched `findLinkIdsByLegacyFileIds` read, joined to the live links) for a listing's rows; `linkIdForFileRow` now tries the alias, while its link still holds the row's content, before the `likelyLinkOf` guess; and the reverse, `findFileRowForId` (`findLegacyFileIdsByLinkId`), the row behind a link id. Callers of `linkIdForFileRow` checked: chat uploads' dedup (`chat-files-v2`), the upload and generation answers of `images-v2`, the avatar job's cache hit and `import-files`' skipped rows now all hand out the alias's link. (Round 1 claimed `GET /api/v1/images` too; that list did not go through `linkIdForFileRow`, see round 2.)
- **Item pictures** (Wardrobe, Inventory, Atlas, Disguises) are resolved once where they are listed (`resolveItemPictures` in `listWardrobeItemImages`): `ItemPicture.linkId` feeds `pictureIdOf`, `isPictureRef`, the summaries, `handleList`'s `current`, set-current, remove (`nextCurrentPicture` promotes only a picture with a link) and `assertItemImageChoice`. A picture with no link is listed under its row id and refused by set-current (400) and never promoted. `carryItemImages` maps the alias link too. The Wardrobe gallery (`gallery-images.ts`) reads the same way.
- **Listings that hand a row's id to a client** now answer that link: `GET /api/v1/files` (`id`), the project `list-files` fallback, Avatar Rolls (`linkId`, preferring the alias's link over another link to the same bytes). The character album and My Photos list links, so they already answered link ids. Doors handed such a link that need the row now find it through `findFileRowForId`: project `add-file` / `remove-file`, the wizard's `imageId` / `documentId`, AI import's `sourceFileIds`, Avatar Rolls actions (`findRoll`), the Wardrobe's `link-image` source.
- **Rehydrate.** `readdressRehydratedVault` (in the boot step module) rewrites the rehydrated character's vault item pictures through every live alias, through `rewriteStoreHeldReferences` scoped to that vault (`StoreHeldRewriteScope`) and the families' own write doors; an id with no alias is left. It runs in the main process, called by the rehydrate route (`POST /api/v1/characters/[id]?action=rehydrate`) after `rehydrateCharacter` returns, not inside `lib/characters/archive-service.ts`: the layer map forbids a domain module importing `lib/startup` (orchestration), and the ratchet admits no new edge. A failure is logged and added to the rehydrate's warnings; the rehydrate stands. Character-level references cannot have the problem: the character row is never pruned or re-imported on rehydrate (the bundle import skips the present row), and the Phase 4 migration rewrote `defaultImageId` and `avatarOverrides` on archived rows too. (Round 1 also said the bundle's documents hold no stored-file references; that was wrong for a character archived before Phase 4, see round 2.)

Review round 2 (2026-12-10), after an independent review and two live passes:

- **`GET /api/v1/images` answered pre-4.17 pictures by their row id** (the blocker). It called `resolveStoredFiles` with `files.id`s, which only the deleted legacy-row step had answered, so most entries came back as `id == fileId`; the avatar picker, the profile avatar and the wizard's gallery source then got a 400, and the usage counts missed references to the alias link. It now uses `linkIdsForFileRows`. Every other caller of `resolveStoredFile` / `resolveStoredFiles` / `resolveStoredFileImage(s)` was checked and passes a stored reference, a request body's link id or an id from text, never a row's own id.
- **`linkIdsForFileRows` checks recorded links** in one batched `findByIdsWithContent` and falls back to the alias for a row whose recorded link is gone, agreeing with `linkIdForFileRow`.
- **New-account restore.** Restore builds its carried-alias map from the backup's own aliases (as restored), never the instance's table, so a new-account restore of this same instance's backup ends on the copy's links. For every mapped row whose id here differs from its archived id it also writes an alias under the new row id, so the row-in-hand reads work on the restored rows; `mountLinkId` is not written from an inferred match.
- **Rehydrate, `Atlas/` and `Disguises/`.** The reviewer's reading holds: the archive prune keeps only `Wardrobe/`, `Inventory/` and the avatar links, so a character archived before Phase 4 lost its `Atlas/` and `Disguises/` picture links, and the migration found no link for those rows (or the alias left with the link). The `files` rows are main-database rows the prune never touches, and the bundle import restores links, contents and blobs at their preserved ids (`importDocumentStores` passes `blobId`, `fileId` and `linkId` through under preserve-ids). `readdressRehydratedVault` now first plans aliases for the vault's `files` rows that have none (`planLegacyRowAliases`, as restore does; `readMountBlobFileRows` gained a store filter), writes them, rewrites the main database's holders through them (the disguise ledger's portraits among them), then rewrites the item pictures.
- **Cascade delete** finds the row behind an alias-only avatar with `findFileRowForId`, so a shared picture is kept and an exclusive one goes as a row (its bytes through `deleteMountBlob`, which takes the alias link), never as a bare vault link.
- **Import order.** The file library step now runs before the avatar and disguise timelines (everything it depends on lands earlier), and a read-only pass (`mapWardrobePictureLinks`) maps wardrobe pictures' exported `files.id`s to their imported vault links before anything remaps a reference. The wardrobe picture rows are still written after reconciliation, which points the character at its imported vault.
- **An unchanged `imageFileId`** sent back on an item PUT is accepted even when it is a `files.id` not yet rewritten (`assertItemImageChoice` takes the stored value); a new non-link value is still refused.
- **Ids handed out and refused.** An Avatar Roll whose only link is its album copy keeps its row id as `id` (the roll's own action paths take it) and carries `linkId` = that album link, which the modal's set-as-avatar and save-to-gallery send; `useImageActions.setAsAvatar` sends `image.linkId ?? image.id`. The project `list-files` fallback still answers a row id for a row with neither a link nor an alias (its bytes are gone), which `add-file` refuses.
- **Provenance reads** now use `findFileRowForId`: the image metadata route and its DELETE (tested: an unused picture's row and bytes go and nothing else; a picture in use is refused), its tag actions, the chat gallery's row lookups, `describe_image` / `keep_image`'s own-row check, `save-image-to-album`, My Photos' save provenance, the profile avatar's type check and the story-background row. A second chokepoint clause names the files that still call `files.findByIdOrMountLinkId`, each with its reason, and fails on a new one or a stale entry.

Departures and notes:

- **Restore settles after the insert, not as a pure fold.** §5.9 has restore build the map in `foldLegacyFileRows` before insert; that fold belongs to Phase 10 with the new export shape. Until then restore cannot know a row's link before the row's bytes are replayed into a store, so the map is built from the rows as restored. Phase 10 replaces the step; the shared planner keeps one matching rule.
- **No unstored-row window guard.** The brief's default was to keep the unstored fallback behind `isFileReferenceRetargetDone() === false` if the spec were silent; Phase 3's notes say Phase 5 deletes it, so it is deleted. Once the boot step has finished nothing can reference a disk-keyed row with live bytes: writers assert links, restore and import create no disk-keyed rows, and the boot step files every referenced loose row. Before it finishes (an instance upgraded straight past Phase 4 whose boot step is still being retried), such references show nothing until it does.
- **Left on `fileId`:** the save-image bodies (`SaveImageRequestSchema`: chat and message `save-image`, the item `save-to-store`) name a gallery entry, and gallery entries enumerated from rows still carry `files.id` (`idKind: 'file'`) until Phase 9; the console uploads (`brahma-console`, `calliope` `discard-upload` and their `fileIds`, already link ids under the console's own check); the Avatar Rolls `[fileId]` path segment; the byte routes' row fallback for archive bundles (Phase 11).
- **New-account restores of link-id item pictures.** `uuid-remap.ts`'s Wardrobe and kernel item pointer fixes looked only at `files` ids, so an item whose `imageFileId` held a link id kept the archived link id; both now take the archived link ids too (`storedFilePointerIds`). Found while writing the restore step; inside the row, fixed.
- **Wardrobe import set the item's current picture to the row id.** `import-wardrobe-images.ts` now points it at the link and records the mapping. Inside the row, fixed.
- **An imported avatar** that names neither a file in the bundle nor an existing link is cleared with a warning instead of left as an id that resolves to nothing.
- **The API reference generator** renders a refused field (`{ not: {} }`) as `refused (400)`.
- **Found, not fixed:** the delete paths still read the row with `files.findByIdOrMountLinkId`, so they miss a row known only by alias when handed its link id: `DELETE /api/v1/files/[id]`, `/api/v1/chat-files/[id]` (tag and delete) and a chat upload's skip/replace conflict. The first two answer not found; the conflict stores the new upload beside the old one. None deletes anything it should not; switching them needs a test per path. `findExclusiveImagesForChats` (deleting an exclusive chat's images) still reads attachments with `findByIdsOrMountLinkIds`, so an alias-only attachment is kept rather than deleted.
- The `typecheck:tests` baseline fell from 1338 to 1335.

### Phase 6 (S7.P6), 2026-12-10

Behaviour-neutral. The store browser is the Library browser: `components/document-browser/` is now `components/library/`, `DocumentStoreBrowser` is `LibraryBrowser` (a `view` prop in place of `storeId`; `onOpenStore`, `scrollList`, `onPickFile` and `footerActions` as before), `useDocumentStoreSource` is `useLibrarySource(view)` and `DocumentEntry` is `LibraryEntry`; `DocumentRow`, `DocumentTile`, `DocumentViewer`, `DocumentDestinationDialog`, `DocumentFileDialogs` and `document-item.tsx` moved unchanged (module paths and the entry type's name only). `lib/library/views.ts` holds the views as data (`filesView()`, `projectFilesView(projectId)`, `storeView(storeId)`, `viewAllows`, `STORE_ACTIONS`, `STORE_LAYOUT_KEY`), and `components/library/store-ids.ts` the store lookups (`useUploadsStoreId` and `useProjectStoreId`, moved from the two wrapper components, and `useStoreRefId`). `lib/library` is in the ui layer. The four screens: Files renders `LibraryBrowser` with `filesView()`; the Scriptorium's store page with `storeView(store.id)`; the project Files card's Browse All dialog with `projectFilesView(projectId)`; Document Mode's picker with `storeView(id)` in pick mode. The attachment picker (`LibraryFilePickerModal`), which rendered the same two components, takes `storeView` for General, group and document stores and `projectFilesView` for a project; its gallery step is Phase 9's. `UploadsStoreBrowser` and `ProjectStoreBrowser` are deleted, since nothing renders them; their loading and missing-store lines live in `LibraryBrowser`, word for word, chosen by the view's `StoreRef`. No route, query key, schema or migration changed. `document-stores.md` gains "The Library browser" and `frontend.md` a pointer to it.

Tests: `library-screens.test.tsx` renders the four screens whole against a mocked API and pins what each shows (Files' heading and Uploads found by its flag, or its "not built yet" line; the store page's heading and controls above the browser; Browse All's "Project Files" dialog on the project's official store, or "no document store of its own"; the picker's Select File step, a pick sent as `document_store` with the store id, and New document here in the folder browsed). Run against the previous commit (with the old module path for the one mock), the same file passes. `use-library-source.test.tsx` (each `StoreRef`, the reads and keys, a store by id asks nothing else), `library-browser-view.test.tsx` (a narrower `actions` narrows the row and folder menus and Upload here; the layout key shared and not shared; the lookup lines), `views.test.ts`, and the grep-test `one-browser.test.ts`.

Departures and notes:

- **The project Files card's own list is unchanged.** §5.10's table has the card itself become a compact `LibraryBrowser` with Files' rows and ⋮ menu, which is a visible change ("rows look like Files' rows and carry the ⋮ menu"); the phase is behaviour-neutral and §6 item 6 says the four screens "are `DocumentStoreBrowser` today", which holds for the card's Browse All dialog only. So only the dialog moved. The card's list (from `?action=list-files`, `FileThumbnail`, `FilePreviewModal`, its own Upload Files button through `useProjectFileUpload`) goes with Phase 9 (the coordinator added it to §6 item 9 on 2026-12-10; that phase's help list already names `project-files.md`).
- **The layout is remembered per key, not per view id.** §5.10 says the toggle is remembered per view id; today one `localStorage` key (`quilltap.documentBrowser.layout`) serves every store browser, and a change in one follows in every open one. A view carries `layoutKey` instead, and the three store views share that key, so nothing changes; a picture view can take its own key.
- **Only what this phase renders is built.** `StoreRef` is `{ id } | { uploads: true } | { projectId }` and `LibrarySource` is the store kind with no `folder`; `{ characterVault }`, `folder`, the `photo-albums` and `avatar-rolls` sources, `imagesOnly`, the `set-avatar` and `keep-in-album` actions, `LinkMetaSummary` on `LibraryEntry`, `LibraryPickerModal` and the picture views' builders arrive with Phase 9 (and the entry's `meta` with Phase 8). Each would have no caller here. Document Mode's picker keeps its own two-step `BaseModal` (sources, then the browser in pick mode); it is not a `LibraryPickerModal`.
- **`actions` is an allow-list over the store's capabilities.** It filters the file ⋮ menu, the folder ⋮ menu's Move and Copy, the select-mode Move…, Copy… and Delete buttons, and Upload here. New folder, folder rename and folder delete stay with the store's `canWrite`, as before. Every store view allows every action.
- **The wrapper components went now, not after Phase 9; their id hooks went to `components/library/`, not `lib/library/`.** `UploadsStoreBrowser` and `ProjectStoreBrowser` had no caller left once their screens took views, so they are deleted here. §5.10 moves their hooks to `lib/library/`; there `useProjectStoreId`'s read of `officialMountPointId` falls inside the reach fence (`reach-chokepoint.test.ts` scans `lib/` and `app/`, not `components/`), which would mean adding a sanctioned site to an existing test in a behaviour-neutral row. They sit beside the browser instead (`components/library/store-ids.ts`), where the fence did not look before either. A later row that wants them in `lib/library/` adds the sanction with its reason (a client display lookup of the same pointer `pickPrimaryProjectStore` is given).
- **The grep-test arrives early, with the store clauses.** §7 puts `one-browser.test.ts` in Phase 9. Its store half holds now: outside `components/library/`, only the four item-family browsers (Wardrobe, Inventory, Atlas, Disguises) render `FolderBrowserShell`, and nothing fetches a store's listing; it also keeps the retired names out. The `/api/v1/photos` and `/avatar-rolls` clauses come with Phase 9.
- **Existing tests changed only by the move:** `library-browser.test.tsx` (moved from `__tests__/unit/components/document-browser/document-store-browser.test.tsx`; renders `<LibraryBrowser view={storeView('store-a')} />` and mocks `@/components/library/DocumentViewer`; no assertion changed), the two attachment-picker tests (`library-file-picker-general`, `library-file-picker-quick-hide`: one mock of `LibraryBrowser` in place of the two old components, telling a store view from a project view by its ref), and the path keys in `utility-chokepoints.test.ts`, `client-action-literals.test.ts` and `scripts/check-modal-shell.mjs`'s `MODAL_DRAFT_BASELINE`.
- **Found, not fixed:** `app/files/StrayFilesNotice.tsx`'s module comment still says "the general shelves" (Phase 1 changed the copy but not this comment). `refactor-4-17-dialogs-feedback-wording.md`'s table of destructive confirmations names `DocumentStoreBrowser.tsx`; the file is now `components/library/LibraryBrowser.tsx`.
- No help page changed: nothing a user sees changed.
