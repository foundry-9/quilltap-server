# Refactor 5.1 — Data that travels: backup, restore, import, export (S14)

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the 5.1 backend refactor: the index is [refactor-5-1.md](refactor-5-1.md), the order of the rows is in the [runbook](refactor-5-1-runbook.md). A backup or export that could not read something says so or fails. What a row must satisfy when it arrives is written once for each kind of row, and import and restore both use it.

Counts are from the tree on 2026-12-28. Line numbers drift, so sites are named by file and symbol. Other specs are named S1 to S17.

"Import" is a `.qtap` file or a SillyTavern chat. "Restore" is a backup, in one of two modes: **Replace** (the instance is emptied first) and **Import as New Data** (`new-account` in the code: the rows arrive beside what is here, under new ids).

## 1. The problem

**On the way out, "could not read" is written down as "nothing there".** The door for recording a gap exists (`BackupGaps`, `lib/backup/unread-parts.ts`), and a Replace restore refuses a backup that names one. Most of the reads never tell it.

| Measure | Count | How counted |
|---|---|---|
| Repository calls in `collectUserData` (`lib/backup/backup-service.ts`), down to the instance settings | 29, of which 4 are strict | script over the function's text |
| of the other 25, calls whose dropped rows reach `gaps` | 2 (disguise ledger, held mail) | read |
| Uses of `withStrictRepositoryFailures` under `lib/backup/` or `lib/export/` | 0 | `ggrep` |
| Catches in `lib/export/ndjson-writer.ts` that go on without what they could not read | 20 of 24 | `ggrep` for `catch`, then read; one of the others rethrows and three belong to the stream |

Chats, transcripts, memories, profiles, templates and tags are all in the unreported part. A row that no longer validates is dropped by every list read, and that needs no database fault at all.

**On the way in, the rules of arrival are spelled at each caller.** `insertUnderPolicy` (`lib/backup/insert-policy.ts`) decides *whether* a row goes in. It says nothing about the row's name, its dates, its references, what it must not bring, or which copies must be made afresh. Nine call sites write that out by hand. About 68 lines under `lib/import/` and `lib/backup/` create rows (`ggrep` for `.create(`, `.createMany(`, `.createBoundToStore(` and `.upsertRows(`, leaving out `insert-policy.ts` and `types.ts`). The two sides disagree:

| Rule | `.qtap` import | Restore |
|---|---|---|
| A tag whose name is taken | refused by the unique index, unless the id matches | refused by the unique index |
| `createdAt`, `updatedAt` | dropped for tags, templates, projects, groups, characters, chats and memories | kept (`archivedTimestamps`) |
| `lastMessageAt` after the transcript is replayed | the time of the import | worked out from the transcript |
| Search index of a chat | nothing is queued | carried; nothing is queued for a compact backup |
| A room's schedule and run | carried as they were | carried as they were |
| An inform's batch id | carried as it was | issued again |
| A disguise's portrait | follows its file | left behind |

**The id table is kept beside the schema, not taken from it.** `lib/backup/id-fields.ts` has 157 written entries and 17 generated from the settings registry. A guard test walks the schemas for `z.uuid()` fields and fails for one that is missing. It cannot see an id stored as a plain string (`message.pascalMeta.definitionMountId`), a group key (`chatInform.batchId`), or an id inside a stored file. And 44 entries carry a `bespoke` note, which is a sentence, not code. For a memory's `chatId` the table says `keep`; the code clears it.

**A repair of stored rows is recorded as done, and an older backup brings the fault back.** Restore runs no migrations. The rule says a repair must also run on restore (`rules/data-and-jobs.md`) and nothing checks it. 85 of the migration scripts contain an `UPDATE` (script over `migrations/scripts/*.ts`). Restore calls repairs from three files in `migrations/lib/`.

**"Skip" leaves the row alone and then writes around it.** Group members, group stores and project links are added to rows the person asked to keep.

**A transcript is replayed through the live message door.** Five loops call `chats.addMessage` for old rows and then undo parts of its effect, each a different part. S7.P11 builds the replay door. This spec fixes what the person sees first.

**Filed issues this explains.** Gaps not told: #202, #204, #445, #1001. Arrival rules on one side only: #188, #190, #193, #195, #200, #454, #512, #989, #1017, #1019, #1020, #1023, #1099. Repairs that a restore undoes: #455, #1002, #1118. Each was fixed at its own site.

## 2. Goal

1. A backup names every part it could not read and every row it left out. A Replace restore refuses it until the person accepts the loss.
2. An export that could not read something fails. A row too damaged to export is counted in the file, and the import says so.
3. Each kind of row has one arrival descriptor. Import, restore, waking an archived character, seeding and SillyTavern all use it. A kind with no descriptor does not compile.
4. A schema field that names a row says which kind. The id table is derived from that.
5. A migration that repairs rows says whether a restore must run the repair.
6. Rows that belong to a parent can only be written through a parent this run wrote.
7. An imported chat keeps its dates, can be read by its characters, is found by search, and starts nothing by itself.

## 3. Non-goals

- **Making the reads strict, and the enumerators that report skipped rows:** S1 (S1.P1, S1.P10). This spec moves backup and export onto them (P13, P14).
- **The wipe, the exclusive scope, the safety copy, and putting old data back after a failed restore:** S11. The wipe becomes a table that reads no rows, so it needs no reader from here.
- **Building before removing; `remove` and `atomically` as one option; a prompt template overwrite that keeps its id; a store overwrite that swaps at the end:** S11.P6 and S11.P8. *When* a store's contents may be replaced is P9's.
- **Holding jobs still during a restore, and clearing the queue:** S4.P2.
- **The transcript replay door** (batches, counts in SQL, one announcement): S7.P11 and S7.P12. They move P3's dates and render into the door as they are. **The unit of work under an overwrite:** S3.P17.
- **Which start-up markers and `state` settings a restore may write, and the self-heals afterwards:** S15.P3 and S15.P17. This spec decides that a `.qtap` import runs those self-heals too (P27).
- **What a delete does to a reference:** S11.P13 adds `onDelete` to the id table, and P19 keeps it.
- **The walker for long lists, and reads that leave vectors out:** S13.P14 and S13.P15. This spec uses them so that a backup does not hold everything in memory (P26). A restore still parses its archive as it does now.
- **The SillyTavern route's body and its errors matched by text:** S5 (S5.P18).
- **New mount-index columns and tables:** S9.P16, S9.P17 and S9.P19 make them, with the backup, restore and import lines each needs. S9.P17 also makes the insert order that the foreign keys ask for. P24 follows S9.P19 and turns those lines, in that order, into descriptors.
- **What travels is not changed.** API keys, jobs, terminal sessions, help pages, storyteller rounds and the full-text index still stay behind.
- **Carrying a damaged row through a backup.** The restore would have to refuse it.
- **Compile-time separation of every id in the application.** §5.5 says how far the types go.

## 4. Known state

- `insertUnderPolicy`, `OutcomeTally` and `assertCreatable` are sound and stay.
- `lib/profiles/transfer.ts` already has one loop for each way in over a descriptor (`ProfileKindBase`). It is the model for §5.4.
- `importChats` replaces a chat and its attached rows in one transaction (#1020, #1099), and rows attached to a skipped chat are not written (#193). Both stay.
- `withStrictRepositoryFailures` wraps `.qtap` import and preview only. It does not reach reads that catch by hand; S1.P1 mends those.
- `findByCharacterIdInBatches` (`memories.repository.ts`) pages by raw id, so a bad row does not end the read (#204).
- `lateJoinCutFor` (`lib/chat/context/message-attribution.ts`) knows that the seats of an imported chat are dated late. A turn uses `historyCutFor`, which does not.
- `help/system-import-export.md` says that Skip keeps your item as it is, that importing the same file twice does not add a chat's rows twice, and that an export stops when files cannot be read. It says nothing of memories.
- Code comments say "bug 228" and the like for the old in-repo catalogue. Those are not GitHub numbers.

### Items

All were traced in the code and confirmed by a second reading. None was run.

| Id | Severity | Item | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L264 (#1416) | high | A store export finishes with documents, uploads or folders missing after a failed read | `lib/export/ndjson-writer.ts` `streamOneStore` | traced | P14 |
| L265 (#1433) | high | A backup that could not read some chats, transcripts or memories says it is whole, and a Replace restore then loses them | `lib/backup/backup-service.ts` `collectUserData` | traced | P13 |
| L266 (#1187) | high | Waking an archived character strips its memories' chat, project and dates | `lib/import/quilltap-import/import-entities.ts` `importMemories`, called by the wake in `lib/characters/archive-service.ts` with `preserveIds` | traced | P1 |
| L267 (#1196) | high | Characters in an imported SillyTavern chat cannot read the imported conversation | `lib/import/sillytavern-import-service.ts` `importMultiCharacterChat`, `importLegacyChat` | traced | P2. P17 mends the chats already here |
| L268 (#1208) | medium | Imported chats are all dated to the moment of the import | `import-entities.ts` `importChats`; both SillyTavern paths | traced | P3 |
| L269 (#1417) | medium | An export can contain a chat with no messages and no warning | `ndjson-writer.ts` `streamChats` | traced | P14 |
| L270 (#1703) | medium | A SillyTavern import that fails leaves new characters and half a chat, and a retry makes them again | `sillytavern-import-service.ts` `importMultiCharacterChat` | traced | P4 |
| L271 (#1635) | medium | An imported or duplicated autonomous room starts running on its own | `importChats`; `restore` in new-account mode; read by `handleAutonomousRoomScheduleTick` and `healWedgedRuns` | traced | P5 |
| L272 (#1359) | medium | A chats export reads every character's whole memory table once per chat | `ndjson-writer.ts` `streamChats` | traced | P12 |
| L273 (#1713) | medium | Import as New Data drops every tag whose name is already here | `lib/backup/restore/restore.ts` step 1; the same in `importTags` | traced | P7 |
| L274 (#1695) | medium | Importing the same file again adds every memory again | `importMemories` | traced | P8 |
| L275 (#1333) | medium | Overwriting a converted store from an older bundle deletes all its documents | `lib/import/quilltap-import/import-document-stores.ts` `importDocumentStores` | traced | P9 |
| L276 (#1360) | medium | One invalid log row cuts all older LLM logs from a backup | `lib/backup/owned-rows.ts` `readAllLlmLogs` | traced | P12 |
| L277 (#1710) | medium | An import with Skip still adds members and stores to a group already here | `lib/import/quilltap-import/execute.ts` step 7d | traced | P6 |
| L278 | medium | After a Duplicate import, a pending inform cannot be withdrawn in either chat | `lib/import/quilltap-import/reconcile.ts` `remapChatInform`; `handleCancelInform` | traced | P10 (#1681) |
| L279 | medium | Import as New Data leaves every disguise without its portrait | `restore.ts` steps 22f-ter and 22f-quater | traced | P11 (#1530) |
| L280 (#1209) | low | Imported chats, and chats of a compact restore, are missing from conversation search until a turn, a restart or the daily sweep | `lib/import/`; `restore.ts` step 24a. The help states the limit for a compact restore, not for an import | traced | P3 |
| L281 (#1306) | low | Restoring an older backup brings back the retired multi-character prefill | `lib/llm/connection-profile-legacy-fields.ts` `seedLegacyConnectionProfileFields` | traced | P15 |
| L316 (#1256) | medium | Memories of a character woken before 5.1 have lost their chat, project and dates | `lib/characters/archive-service.ts` | reproduced by its test | P28 |
| L317 (#1257) | low | An import warning about a record that does not fit shows raw error JSON | `lib/public-error-text.ts` `publicErrorMessage` | reproduced by its test | P28 |
| L318 (#1258) | medium | An imported SillyTavern chat loses its dates when the file uses SillyTavern's own date form | `lib/sillytavern/chat.ts` `parseSendDate` | reproduced by its test | P28 |
| L319 (#1259) | medium | After restoring a compact backup, documents stay out of search, and opening their store does not bring them back | `lib/backup/restore/restore.ts` step 22d | reproduced by its test | P28 |
| L373 (#1299) | medium | Re-extracting a chat's memories deletes those of a duplicated character, and nothing writes them again | `lib/background-jobs/handlers/memory-regenerate-chat.ts` `handleMemoryRegenerateChat`; `lib/scene-close/regenerate.ts` | traced | P29 |
| L374 (#1300) | medium | Analyzing an old imported SillyTavern chat can leave out what the characters learned about each other in part of it | `lib/import/sillytavern-import-service.ts` `queueMemoryExtractionJobs`; `server/routes/v1/chats/[id]/actions/memories.ts` `handleQueueMemories` | traced | P29 |
| L419 (#1352) | low | A repaired memory digest can stay missing from the character's Commonplace file when that file could not be written | `lib/memory/restore-stripped.ts` `restoreStrippedMemories` | reproduced by its test | P30 |
| L420 (#1353) | low | The background text pass indexes the uploads of a document store that is switched off | `lib/mount-index/backfill-upload-blob-text.ts` `backfillUploadBlobText` | reproduced by its test | P30 |
| L421 (#1354) | medium | A SillyTavern line whose date is a day written as digits, a count of seconds or 0 is dated 1970 | `lib/sillytavern/chat.ts` `parseSendDate` | reproduced by its test | P30 |
| L422 (#1355) | medium | A full re-embedding deletes embedding tasks queued while it reads, and nothing queues them again | `lib/background-jobs/handlers/embedding-reindex.ts` `handleEmbeddingReindexAll` | reproduced by its test | P30 |

### Further candidates, not verified

Each gets a failing test in the phase named. One that passes on HEAD is struck here.

| Candidate | Site | Status | Phase |
|---|---|---|---|
| Skip re-makes the project links of a store when both ends were skipped | `importDocumentStores`, the `projectLinks` loop | unverified | P6 |
| A backup made while the LLM-logs database is degraded has no logs and does not say so | `collectUserData` | reproduced for The Log (`log_entries`), filed with L265; P12 had closed it for the LLM logs | P13 |
| A theme bundle or plugin folder that could not be copied into a backup is only logged | `backup-service.ts` | reproduced by its test, filed with L265 | P13 |
| `_tagNames` is written in exports and read nowhere, so tags are lost between instances | `ndjson-writer.ts`; no reader found in `lib`, `server` or `web/src` | unverified | P7 |
| A SillyTavern chat's message count includes every swipe | `importMultiCharacterChat` | struck: its test passes. Every chat's count does (`countsAsVisibleMessage`) | P3 |
| A SillyTavern line whose date cannot be read is dated now, out of order | `parseSendDate`, in both `sillytavern-import-service.ts` and `lib/sillytavern/chat.ts` | unverified | P2 |
| The example chat of Summon From Lore dates its seat after its lines, so the first character loses them when a second is seated | `lib/services/ai-import.service.ts` | unverified | P2 |
| Memory dates, one-way memory links and prefill return with an older backup | the five repairs named in §5.6 | reproduced for the memory dates (both repairs), the links and the prefill (L281); struck for the built-in templates: its test passes, no file has ever held one | P15 |
| A Replace restore writes every archived `state` key, the highest version seen among them | `lib/instance-settings/restore-rows.ts` | unverified | S15.P3 (L288) |
| A failed export read plus an overwrite import replaces a good transcript with an empty one | `transcriptRefusal`, `import-entities.ts` | unverified; the export half goes with L269 | P14 |

## 5. Design

### 5.1 What a backup reads

One reader, `lib/backup/backup-reader.ts` (orchestration):

```ts
export class BackupReader {
  constructor(readonly gaps: BackupGaps) {}
  /** Rows of one part of the instance. A failed read is a gap and answers []; skipped rows are a gap with their count. */
  rows<T>(part: BackupPart, read: () => Promise<EveryRow<T>>): Promise<T[]>;
}
export interface BackupPart { name: string; one: string; many: string; of?: { label: string; id: string } }
```

- `EveryRow` is S1.P10's shape: `{ rows, skipped }`.
- A failed read becomes one `unreadPart` naming the part ("the messages of the chat “Harbour Lights”"). The backup goes on. A programming error is not a gap; it stops the backup.
- Skipped rows become one `unreadPart` of kind `rows` with a count, as the disguise ledger's do now.
- A chat whose own row does not validate is still named, and so are its messages, because the reader asks for transcripts by the raw list of chat ids.
- `collectUserData` calls no repository but through the reader. The raw mount-index dumps keep `noteUnreadTable`.
- A degraded LLM-logs database is a gap of kind `llm-logs`. A theme or plugin folder that could not be copied is a gap too.
- `readOwnedCharacters`, `readOwnedProjects` and `readOwnedGroups` keep their overlay of whole rows on bare ones, on strict reads.
- Derived parts (chunks, vocabularies, embedding status) are read the same way but reported with `gaps.note`: they can be rebuilt, so they must not stop a Replace.

**Gate:** `__tests__/unit/lib/backup/backup-reader-chokepoint.test.ts` fails on a repository call in `backup-service.ts` or `owned-rows.ts` outside a `reader.rows(...)` callback, and on a `kind` the reader does not know.

### 5.2 What an export reads

An export has nobody to warn while it streams. So:

- **A read that fails, fails the export.** 18 of the 20 catches go. `streamExportRecords` wraps its generator in `inStrictScope`, which runs every `next()` inside `withStrictRepositoryFailures`. A plain wrap would not work, because a generator's body runs in the scope of whoever asks for the next record. S1.P28 removes the scope, and the wrapper with it.
- **A row that no longer validates is left out and counted.** The footer gains `omitted?: Array<{ kind: string; count: number; of?: string }>`. The assembler puts it on the manifest, and the import shows one warning for each entry. A file without the field reads as before.
- **An archive of a character refuses a bundle with anything omitted** (`verifyArchiveBundle`), because the prune that follows would delete what the bundle lacks.
- **Export All** leaves out an owner whose store cannot be read and counts it as omitted. **A selected item** whose store cannot be read fails the export: the person asked for that one.
- A blob whose row has gone since the list was read is skipped. One whose bytes cannot be read fails the export.
- Two things may still be left off when they cannot be read, each on the `readOr` allowlist of S1.P9 with its reason: the label of an API key, and the file count on a project's record. Neither is the person's data. Names of seats come from the raw character row, which needs no vault.
- A chat's memories come from `memories.findByChatId`, once.

**Gate:** `__tests__/unit/lib/export/export-reads-chokepoint.test.ts` fails on a `catch` in `ndjson-writer.ts` or `library-files.ts` that does not throw, except the stream's own three and the two above.

### 5.3 What the first phases settle

**Memories (P1, P8).** `importMemories` keeps `createdAt` and `updatedAt`. A chat or project id resolves to the row this import wrote, else to a row here with that id, else, when ids are preserved, stays as it is. Otherwise it is cleared. The lookup is a raw, strict read, cached for the run.

A memory is already here when the same character holds a memory with its id, or one with the same text, summary, source message (after mapping) and event date. The rule is `findHeldMemory` in `lib/import/quilltap-import/held-memory.ts`. It reads the character's memories once, without vectors. A new memory takes its source id when that id is free, so the next import of the file finds it. Under Skip and Overwrite a memory already here is counted as skipped, and one that was edited here stays edited. Under Duplicate the memories go to the copy, all of them, under new ids. Two equal memories in one file both arrive the first time: the check is against what was here before the import began.

A caller may name memories it is about to retire (`retiring`, a set of ids). `findHeldMemory` does not count those as already here, by id or by content. Reset Built-in Characters needs this (S11.P5): it imports the seed while the old memories still stand and retires them last. Without it, a seed memory would be skipped for the sake of one that is then retired, and the character would have none. An id that a retiring memory still holds is not free, so the arriving one takes a new id.

**Dates (P1, P3).** `ImportOptions` gains `dates: 'kept' | 'now'`. The import tool and the wake of an archived character pass `'kept'`. The first-start seed and Reset Built-in Characters pass `'now'`, because a sample character's memories should not be as old as the release that packed them.

**Seats of an imported chat (P2).** All rows are built first. The chat's `createdAt` is the file's `create_date` when it is valid and not after the first line, else the first line's date. Every seat takes the same date. Then `historyCutFor` hides nothing, and a character added later still joins late. A line whose date cannot be read takes the date of the line before it, or of the next readable one when it is the first. `parseSendDate` keeps one home, `lib/sillytavern/chat.ts`, and answers null when it cannot tell.

**A room (P5).** One function, `settleArrivedRoom(chat, way)` in `lib/backup/arrival/room.ts`:

| Way in | Schedule | Run |
|---|---|---|
| Import (all strategies), Import as New Data | kept, with `runState: 'stopped'`, which the tick already passes over; `scheduleNextRunAt` null | `currentRunId` null, counters and run dates cleared |
| Replace restore | kept as it was | a `running` room becomes `idle`; counters cleared |

`runStateMessage` is `arrival:stopped`, which `describeRunStateMessage` (`lib/ui/salon/room-run-state.ts`) puts into words. A warning names each room. Starting it by hand starts the schedule again, as after any Stop. Budgets are kept.

**Search (P3).** The import queues one `CONVERSATION_RENDER` in the backfill lane for each chat it wrote. A restore calls `reconcileConversationRendering()` once at the end, which queues only chats that lack chunks. This spec owns the rule and its tests. The code moves twice: S7.P11 takes the import's queueing into the replay door, and S15.P17 removes the restore's call, because the same step is in its table of repairs.

**Tags (P7).** `arriveTag` finds a tag by id, then by `nameLower`. A tag of the same name is the same tag: it is mapped, counted as skipped, and never renamed or doubled, under every strategy. Overwrite still updates its colours and glyph. Restore resolves tags before `remapBackupData`, so every reference gets the id that is here. For characters, chats and roleplay templates from an export, `_tagNames` is paired with nothing (the writer drops names it could not read), so the export writes `_tags: Array<{ id, name }>` beside it; the import maps an id it does not know by that name and creates the tag when there is none (`tags` repository's find-or-create). A file with `_tagNames` alone is used when the two lists have the same length.

**A group or project that was skipped (P6).** Members, linked stores and project links are written only when this import wrote the group, or wrote at least one end of the link.

**A store overwrite (P9).** The contents are replaced only when both the bundle's store and the one here are kept in the database. A folder-backed bundle never carried its documents. In every other pairing the settings are updated, the contents are left alone, and a warning says so and suggests Duplicate. Uploads that the bundle does carry are written over the same paths. This is the rule on *when* contents are replaced. S11.P8 changes *how*, and keeps the rule.

**Informs (P10).** An imported chat that got new message ids gets new batch ids, one map for each chat. `findByBatchId` and `deletePendingByBatch` take the chat id, so pairs made by earlier imports can be withdrawn too.

**Item pictures (P11).** One table, `RESTORED_ITEM_PICTURES` in `lib/backup/item-picture-kinds.ts`, holds wardrobe, Inventory, Atlas and Disguises: which paths are items, and how to read the id and picture. `planItemImagePointerFixes` and the restore's repointing loop run over it; the writing is `itemFamilies()`'s, which the start-up pass and the import use. The three planning wrappers and the hand-written wardrobe loop go. A test holds the table equal to the families that `rewriteStoreHeldReferences` rewrites.

**The end of an import (P27).** `executeImport` closes with S15's table of repairs, `afterDataReplaced('merge')`, as a restore does.

**A SillyTavern import (P4).** Everything that can refuse is asked first: every mapped character and profile is read, the seat rule is checked, and every line is validated. Then characters are created, then the chat, then its transcript through the replay door (S7.P12), 500 rows to a transaction with a yield between. The whole import is not one transaction, because a long chat would hold the server until it ended. So when a step fails, the chat with the lines that landed is deleted first, through the chat's own delete, and then the characters this import made, through the character delete door. The error says what could not be removed. A server that stops in the middle leaves what had landed, as it does for a `.qtap` file.

### 5.4 Arrival descriptors

In `lib/backup/arrival/` (orchestration, beside the insert policy; `lib/import` already imports from there):

```ts
/** How a row comes in. */
export type ArrivalWay = 'import' | 'wake' | 'seed' | 'restore-replace' | 'restore-beside';

export interface Arrival<K extends ArrivalKind, Row extends { id: string }> {
  kind: K;
  noun: string;
  /** What makes an incoming row the same as one here, beyond its id. */
  key:
    | { by: 'id' }
    | { by: 'name'; find: (ctx: ArrivalContext, row: Row) => Promise<Row | null>;
        clash: 'use-the-one-here' | 'rename' | 'same-row' }
    | { by: 'content'; find: (ctx: ArrivalContext, row: Row) => Promise<Row | null> };
  /** Columns this instance sets for itself: a key, a store pointer, a default flag. */
  staysBehind: ReadonlyArray<keyof Row & string>;
  /** Fill in what an older file could not carry. */
  seed?: (row: Row, origin: ArchiveOrigin) => Row;
  /** What the row becomes for this way in (a room, a default flag). */
  settle?: (row: Row, way: ArrivalWay) => Row;
  dates: 'kept' | { restamped: string };
  parent?: { kind: ArrivalKind; must: 'be-written' | 'be-here' };
  /** Copies made afresh once the row is in. */
  copies: readonly ArrivalCopy[] | { none: string };
  write: ArrivalWriter<Row>;           // create, and the `overwrite` member of S11.P6, synchronous since S3.P17
}

export type ArrivalCopy = 'conversation-render' | 'memory-embedding';
export interface ArchiveOrigin { appVersion: string | null; rowRepairs: readonly string[] | null }
```

`arriveRow(arrival, row, ctx)` in `arrive.ts` is the one caller of `insertUnderPolicy`. In order: seed, settle, strip, map references through the id table, find, insert, note what was written, collect copies. `flushArrivalCopies(ctx)` queues each copy once, after everything is in, under ordinary fallbacks as the memory embeddings are now. A chat's render is by then the business of the replay door's `replayed` event (S6.P18), so its descriptor names that and queues nothing itself. The text of an arriving store is indexed by a step of the repairs that end an import (P27).

`registry.ts` holds the total record:

```ts
export const ARRIVALS: { [K in ArrivalKind]: Arrival<K, RowOf<K>> | ArrivesInside } = { … };
export interface ArrivesInside { inside: ArrivalKind; by: string }   // a message arrives with its chat
```

`ArrivalKind` is the id table's entity union (46 kinds today). A new kind does not compile until it has an answer.

**A table answers too.** The type cannot see a table that has no entry in the id table. So `registry.ts` also holds `DOES_NOT_ARRIVE`, a record of table name to reason, and `arrival-registry.test.ts` fails for a table of S3.P5's registry that belongs to no kind and is not in that record. This is the fourth of the five answers that a new table owes. The tables this refactor adds all land before P20, each with its own backup, restore and import lines, and P20 to P24 give them these answers:

| Table | Made by | Answer | Entered by |
|---|---|---|---|
| `autonomous_run_usage` | S12.P8 | arrives with its chat, in a restore only. An imported room has no run | P20 marks it pending, P22 converts it |
| `pending_operations` | S11.P15 | does not arrive: it speaks of deletes in this database | P20 |
| `doc_mount_album_records` | S9.P16 | arrives inside its store, with its link; in an export as `albumRecord` | P20 marks it pending, P24 converts it |
| `doc_mount_link_groups` | S9.P17 | does not travel: its rows are made from the groups that the arriving links name, two members or more | P24 |
| `doc_mount_quarantine` | S9.P17 | does not arrive: its rows name things that are gone | P24 |
| `doc_mount_store_status` | S9.P19 | does not arrive: it is counted again | P24 |

| Kind | Same as one here when | Stays behind | Dates | Parent |
|---|---|---|---|---|
| tag | same name | owner | kept | |
| connection, image, embedding profile | same id; a taken name is numbered | key; default flag, except in a Replace | kept | |
| roleplay template | same id | built-in flag | kept | |
| prompt template | same name among the person's own | built-in flag | kept | |
| project, group | same id | store pointer, except when the store travels | kept | |
| group member, group store link, project store link | same pair | | restamped: the link is made now | group or project, written |
| character | same id, then same name (import only) | store pointer, except when the vault travels | kept | |
| chat | same id | recall history, scene cache | kept; activity from the transcript | |
| rows attached to a chat | by the chat | | kept | chat, written |
| memory | same id or content, for one character | vector, on import | kept | character, here |
| store | same id; a taken name is numbered | path and enabled flag of a folder store | kept | |
| store rows (folders, links, documents, blobs) | path in the store | | kept on restore | store, written |
| settings, provider model, plugin configuration, text replacement rule | key, or provider and model, or plugin, or trigger | secrets | restamped where they are today | |
| LLM log, Log entry, histories, wear ledger, held mail | same id | | kept | history rows: their history |

An overwrite in place keeps the existing row's `createdAt` and takes a new `updatedAt`. A row that is created keeps both dates from the file.

**The parent rule in the types.**

```ts
export type Arrived<K> =
  | { status: 'created' | 'updated'; id: string; parent: WrittenParent<K> }
  | { status: 'skipped'; id: string }
  | { status: 'failed'; warning: string };
```

`WrittenParent` is a class whose constructor `arrive.ts` does not export. A kind whose parent must be written takes one as an argument, so a skipped group gives nothing to add a member to. A memory's parent need only be here: the ruling is that missing memories are added to a character that was kept.

**The ratchet:** `__tests__/unit/lib/backup/arrival-chokepoint.test.ts` lists every file under `lib/import/` and `lib/backup/` that creates a row or calls `insertUnderPolicy` outside `lib/backup/arrival/`, with its count. The list may only shrink, and a stale entry fails. `arrival-registry.test.ts` runs one case table over every descriptor: each way in, the three strategies, a clash, a skipped parent, and the dates.

### 5.5 Ids that say what they name

`lib/schemas/ids.ts` (data):

```ts
export type IdTarget = …;                                  // moves here from id-fields.ts
export type IdOf<T extends IdTarget> = string & { readonly __names?: T };
export function idOf<T extends IdTarget>(target: T): z.ZodType<IdOf<T>, string>;
/** An id that is not a UUID, or not a row: a group key, a slug, an id kept in a file. */
export function idLike(what: { target: IdTarget } | { groupKey: string } | { notARow: string }, schema: z.ZodType<string>): z.ZodType<string>;
export const idFacts: z.core.$ZodRegistry<IdFact>;          // Zod's own registry
```

- The fact lives in a Zod registry of our own, not in `.meta()`, so generated JSON schemas do not change.
- `__names` is optional. A plain string still fits, so no caller has to change. But a chat id is refused where a character id is asked for, once both sides are typed.
- `lib/schemas/id-walk.ts` (data) finds every fact under a schema, with the path grammar the guard test uses now. Array elements and map keys are walked, so `chat_informs.batchId`, `pascalMeta.definitionMountId` and the character-keyed chat columns are found.
- `lib/backup/id-fields.ts` then derives entity, path, target and encoding. What cannot be derived stays there as a rule for each path: `onMissing`, the `onDelete` of S11.P13, and `by`.
- `bespoke` sentences become `by: { import?: IdRewriter; restore?: IdRewriter }`, a reference to the function that rewrites the field. Memories lose theirs, because `arriveRow` maps them like any row. A field with `by` is skipped by `remapEntity`, as now.
- A group key is issued again, once for each run and chat, by `remapEntity` on both sides.
- Ids inside stored files are listed once, in `RESTORED_ITEM_PICTURES` and a second table for a vault summary's `conversationId`. S11.P13's `onDelete` answers move onto the rules as they are.

**Gate:** `id-fields-guard.test.ts` fails for a bare `z.uuid()` in a schema that travels (other than `id`), for a derived path with no rule, for a rule with no path, and for a string field whose name ends in `Id`, `Ids` or `Key` with neither a fact nor an exemption.

### 5.6 Repairs that a restore must run

`Migration` (`migrations/types.ts`) gains:

```ts
/** For a migration that changes rows a backup carries: the repair a restore runs, or why none is needed. */
carriedRows?: { repair: RowRepair } | { noRepair: string };
```

`migrations/lib/row-repairs/` holds one file for each repair and an index. As now, a repair logs nothing and takes its database handle from the caller.

```ts
export interface RowRepair {
  id: string;                                   // the migration's id
  since: string;                                // the version that first ran it
  /** On rows as the file holds them, before anything is written. Runs for `.qtap` too. */
  onFile?: (rows: FileRows) => RepairReport;
  /** On the rows a restore wrote, and no others. Keeps each row's updatedAt. */
  onDatabase?: {
    at: 'links-in' | 'all-in';                  // see below
    run: (db: RepairDatabases, written: WrittenRows) => RepairReport;
  };
}
export interface RepairReport { changed: number; skipped: number; note?: string }
```

- A backup and an export write `rowRepairs: string[]` in the manifest: the ids of the declared repairs this instance has recorded.
- `lib/backup/row-repairs.ts` runs what the file lacks. With no list, a repair runs when the file's `appVersion` is older than `since`, or cannot be read. A development build counts as older than its release, which is the rule `backupPredatesOtherTextPass` has now.
- An `onDatabase` repair runs at one of two places in the restore. `links-in` is straight after the file links are written, and only the missing folders use it. `all-in` is after the last step that writes a store file, when every row is in. Repairs of one place run in the order of the index, which is the order of their migrations.
- Later phases add entries and replace none: S9.P13, S9.P15, S9.P16, S9.P20, S6.P16 and S12.P8 each declare `carriedRows`. The older passes that close files stay their own entries and run before S9.P13's, which records the reason for what they closed.
- Every repair must be safe to run twice.
- A failure is a warning. It does not stop the restore.

The first members are the calls restore makes today (annotation seats, missing folders, Markdown and other text files closed by their front matter) and five that it does not: `repair-memory-occurred-at-from-source-v1`, `rezone-legacy-memory-occurred-at-v1`, `symmetrize-memory-links-v1`, `reset-default-multi-character-prefill-v1` and `rekey-built-in-roleplay-templates-v1`. The last one repairs only what the file can say; the help already states its limit.

**Gate:** `__tests__/unit/migrations/carried-rows-declared.test.ts` fails for a migration that has an `UPDATE` of a table a backup carries and no `carriedRows`. It starts with a list of those not yet judged, which only shrinks. A migration written after P15 cannot join the list: it declares its answer.

### 5.7 The five questions

1. **What can change while this runs?** A person can work during an import. The import looks a row up and writes it in the same step, or in a transaction for a replaced chat. Memories already here are listed once per character; one added meanwhile can only cause a double, never a loss. A backup is not a snapshot: rows added during it may be missing, as now, and are not reported as gaps.
2. **What if a step fails?** That is §5.1 and §5.2. A failed find makes the row a named failure, never "not here". The SillyTavern import undoes what it made. An import that failed partway still runs the closing repairs over what had landed (P27).
3. **Who else writes this?** The import tool, the archive's wake, the seed, Reset Built-in Characters, Summon From Lore and both restore modes all reach the same descriptors. The CLI's `relink-from-backup` reads a manifest and writes no rows of these kinds; it ignores the new fields.
4. **Where else does this run, and on what data?** All of it is in the server process. Older files lack `rowRepairs`, `omitted`, `_tags`: each absence has a stated meaning. A newer file read by an older build carries fields that build ignores.
5. **Zero, two, many, huge, slow?** An empty file is a file with nothing in it. Two tags in one file with one name become one. Ten thousand imported chats queue ten thousand small backfill jobs, which yield to live work. An imported chat that is months old falls under the stale-chat sweep at once, as a restored one does; the sweep removes only what can be made again. A long SillyTavern transcript goes in batches and yields between them.

### 5.8 What is deleted

- The 18 export catches; `StoreLinkMetaReadError`, once every failed read ends an export.
- `planWardrobeImagePointerFixes`, `planInventoryImagePointerFixes`, `planAtlasImagePointerFixes`, `WardrobeImagePointerFix`, and restore's steps 22f-ter and 22f-quater as separate loops.
- `unreadableRowsWarning` and the `onSkipped` callers, once the reader has them.
- `backupPredatesOtherTextPass` and its file (P15): `since` says the same. The pass itself stays, as a repair.
- `importProfilesOfKind` and `restoreProfilesOfKind`; `associateKeysOfKind` stays.
- `restoreRow` and `archivedTimestamps` in `restore.ts`; `getPreserveIdsCreateOptions`; `noteWritten`.
- The second `parseSendDate`.
- The `bespoke` sentences and the hand-written targets of the id table.
- The import's own calls of `reconcileStoreNames` and `reconcileChatDocumentStores` (P27).

### 5.9 Where these phases sit in a restore

`lib/backup/restore/restore.ts` is edited by several specs. This is the place of each step of this one. The numbers in the code's comments are those of HEAD.

| Place | Phase | Step |
|---|---|---|
| After the archive is read and checked, before the wipe | P15, P17 | the `onFile` repairs. They change rows in memory only |
| The same place, Import as New Data (which has no wipe) | P7, P19 | a tag that is here gives its id to the remapper, then every row is remapped, group keys included |
| Rows, first (step 1) | P7 | tags |
| Rows, the chats (step 7) | P5 | `settleArrivedRoom`, before each chat is created. The dates are kept there as now, and S7.P11 moves them |
| Rows, straight after the file links (22d-i) | P15 | the `links-in` repair |
| Store files, after the blobs are in (22f-ter, 22f-quater) | P11 | the item pictures, in one loop |
| After the last step that writes a store file (22q-bis) | P15 | the `all-in` repairs. The pass over Markdown files (22g-bis) moves here |
| At the end, after the vectors of a compact backup are queued and the embedding check (24a, 25) | P3 | the renders, until S15.P17 takes them into `afterDataReplaced` |

P20 to P24 change what each step calls and not its place. They keep the insert order of S9.P17: stores, folders from the top down, content, groups, links, the rest. P25 turns the numbered steps into a list of kinds in that order. No phase here takes a step before the wipe that writes anything.

## 6. Phases

P1 to P12 fix what a person sees. They can run in any order, but P8 needs P1, and P4 waits for the replay door. P13 and P14 wait only for S1 and should run as soon as it allows: they close two of the four high items. P27 was added last and runs before P24. A Need written `P<n>` is in this spec. "None" under Gate means the phase's tests hold it.

Flags: **B** a fix a person could notice, **M** a migration, **C** the CLI package, **W** a change under `web/`, **n** neutral, **!** high risk. Seven phases have a proof on the scratch instance: P13, P14, P17, P22, P24, P26 and P27. Each may be deferred: it then goes under "Waiting on the owner" in the runbook and the queue carries on. The other phases have none.

### S14.P1 — A woken character's memories keep their chat, project and dates

- **Changes:** `importMemories`, `ImportOptions.dates` and its four callers (§5.3). The id table's `bespoke` note for the two fields says what the code now does.
- **Needs:** nothing.
- **Closes:** L266.
- **Tests first:** `__tests__/integration/lib/characters/wake-keeps-memories.integration.test.ts`, a real instance: archive and wake a character with memories from a chat in a project; every memory has its old chat, project, `createdAt` and `updatedAt`. A second case: a characters file imported into another instance clears the two ids that name nothing there. A third: a seeded character's memories are dated now.
- **Gate:** none.
- **Docs:** `rules/data-and-jobs.md`, `rules/memory.md`, CHANGELOG. `help/system-import-export.md` (memories keep their dates).
- **Flags:** B. Small, medium risk.

### S14.P2 — Characters can read an imported SillyTavern conversation

- **Changes:** §5.3, seats. Both paths in `sillytavern-import-service.ts`; the seat of the example chat in `ai-import.service.ts`; one `parseSendDate`.
- **Needs:** nothing.
- **Closes:** L267. P17 mends the chats already here.
- **Tests first:** `__tests__/integration/lib/import/sillytavern-history.integration.test.ts`: import a chat with a persona and one character; `historyCutFor` on each seat hides no line, and the context built for the character (`buildContext`, `lib/chat/context-manager.ts`) holds the whole history. A character added later still starts at its joining. A one-seat import keeps its history after a second seat is added. In `sillytavern-chat-import-attribution.test.ts`, a line with an unreadable date stays between its neighbours.
- **Gate:** none.
- **Docs:** `rules/salon-turn.md` (imported seats are no longer dated late), `help/chats.md`, CHANGELOG.
- **Flags:** B. Small, low risk.

### S14.P3 — An imported chat keeps its dates and can be searched

- **Changes:** `importChats` passes the file's dates to `create` and writes `lastMessageAt` (by `getLastPlayedMessageAt`) and `updatedAt` with the rotation. Both SillyTavern paths do the same, and stop writing their own message count. Renders are queued, and a restore calls `reconcileConversationRendering` (§5.3).
- **Needs:** nothing. This phase owns the behaviour and its tests. S7.P11 and S7.P12 follow it and only move the code into `replayTranscript`; S15.P17 later removes the restore's call of `reconcileConversationRendering` and keeps its test.
- **Restore:** the call goes at the end, after the embedding check (§5.9).
- **Closes:** L268, L280.
- **Tests first:** `__tests__/integration/lib/import/imported-chat-dates.integration.test.ts`: a `.qtap` chat whose last line is a year old comes in with that `createdAt`, `updatedAt` and `lastMessageAt`, under each strategy, and sorts below a chat of today; a SillyTavern chat likewise, with swipes counted once; one render job in the backfill lane for each chat written and none for a skipped one. In `compact-backup.test.ts`, a compact restore queues a render for each chat with lines.
- **Gate:** none.
- **Docs:** `rules/data-and-jobs.md`, `help/system-import-export.md`, `help/system-backup-restore.md` (search data of chats is rebuilt after a compact restore, not when a chat is opened), CHANGELOG.
- **Flags:** B. Small, low risk.

### S14.P4 — A SillyTavern import that fails leaves nothing

- **Changes:** §5.3, "A SillyTavern import": what can refuse is asked first, and what landed is removed. The clean-up calls `chats.delete` and then `executeCascadeDelete`; S11.P18 and S11.P19 move those calls to `deleteEntity`. The replay itself is S7.P12's.
- **Needs:** P2; S7.P12 (the replay door for SillyTavern, in batches); S11.P2 (a chat delete that leaves nothing).
- **Closes:** L270.
- **Tests first:** `__tests__/integration/lib/import/sillytavern-import-failed.integration.test.ts`: with a second mapping whose character is gone, no character is made; with a failing write in the third batch of a transcript of 1,500 lines, no chat, no message and no new character is left, and a retry makes one of each; a character that was there before and was only mapped is kept; a new character that cannot be removed is named in the error.
- **Gate:** none.
- **Docs:** `help/chats.md`, CHANGELOG.
- **Flags:** B. Medium, medium risk.

### S14.P5 — An imported room waits to be started

- **Changes:** `settleArrivedRoom`, called by `importChats` and by restore's chat step in both modes; the wording in `room-run-state.ts`; one warning for each room.
- **Needs:** nothing.
- **Restore:** inside the step that writes the chats, before each is created.
- **Closes:** L271.
- **Tests first:** `__tests__/integration/lib/import/arrived-room.integration.test.ts`: a room exported with a due schedule, and one exported while running, are imported; `handleAutonomousRoomScheduleTick` and `healWedgedRuns` queue nothing for either. The same for Import as New Data. After a Replace, the schedule is as it was and no run goes on. Starting an imported room by hand arms its schedule.
- **Gate:** none.
- **Docs:** `rules/data-and-jobs.md`, `help/system-import-export.md`, `help/system-backup-restore.md`, the help page on autonomous rooms, CHANGELOG.
- **Flags:** B W. Small, low risk.

### S14.P6 — Skip leaves a group and its links alone

- **Changes:** step 7d of `execute.ts` asks `idMaps.writtenRows`; the project-link loop asks for one written end (§5.3).
- **Needs:** nothing.
- **Closes:** L277.
- **Tests first:** in `import-order-group-stores.test.ts`, a Skip case: a member and a store taken out here stay out. In a new `project-links-skip.test.ts`, a link removed here stays removed when both ends are skipped, and is made when the store is new.
- **Gate:** none until P20.
- **Docs:** `help/system-import-export.md`, CHANGELOG.
- **Flags:** B. Small, low risk.

### S14.P7 — Tags are matched by name

- **Changes:** §5.3, tags: `arriveTag`, `importTags`, restore's step 1 and `issueBackupRowIds` (a tag that is here gives its id to the remapper before anything is remapped), `_tags` in the writer, the types and `qtap-export.schema.json`, and its reading in the character, chat and template importers.
- **Needs:** nothing.
- **Restore:** tags are matched before the rows are remapped, and stay the first rows written.
- **Closes:** L273.
- **Tests first:** `__tests__/integration/lib/backup/tags-by-name.integration.test.ts`: Import as New Data into the instance the backup came from keeps every character, chat, profile and memory tagged, with one tag of each name and no warning. A tags file from another instance maps to the tags here. A characters file from another instance brings its tags by name. An older file with `_tagNames` of a different length adds none and says nothing false.
- **Gate:** `id-fields-guard.test.ts` keeps `tags[]` entries unchanged.
- **Docs:** `rules/data-and-jobs.md`, `help/system-import-export.md`, `help/system-backup-restore.md`, CHANGELOG.
- **Flags:** B. Medium, medium risk.

### S14.P8 — Importing a file twice adds no memory twice

- **Changes:** §5.3, `findHeldMemory`, with the option `retiring` that S11.P5 passes. No caller passes it yet: today's reset deletes the characters before it imports.
- **Needs:** P1. S11.P5 follows this phase.
- **Closes:** L274.
- **Tests first:** `__tests__/integration/lib/import/memories-twice.integration.test.ts`: the same characters file imported twice, under Skip and under Overwrite, leaves the count as it was after the first; an edited memory stays edited; a file with one new memory adds that one; memories brought in by an older version under other ids are recognised by their text; under Duplicate the copy gets all of them; two equal memories in one file both arrive once; with every held memory named as `retiring`, all of the file's memories arrive, none under an id still held. S11.P5's `reset-builtins.integration.test.ts` holds the other end: the count after a reset is the seed's.
- **Gate:** none.
- **Docs:** `rules/memory.md`, `help/system-import-export.md`, `help/character-import-export.md`, CHANGELOG.
- **Flags:** B. Small, medium risk.

### S14.P9 — An overwrite never empties a store for nothing

- **Changes:** §5.3, "A store overwrite".
- **Needs:** nothing. S11.P8 follows it, changes how contents are swapped, and passes this suite unedited.
- **Closes:** L275.
- **Tests first:** `__tests__/integration/lib/import/store-overwrite-kinds.integration.test.ts`: a file made while the store was a folder, imported with Overwrite after the store was converted, leaves every document, link id and caption, updates the name and patterns, and warns. Both folder-backed: links keep their ids. Both in the database: replaced as now.
- **Gate:** none.
- **Docs:** `rules/document-stores.md`, `help/system-import-export.md`, CHANGELOG.
- **Flags:** B. Small, medium risk.

### S14.P10 — A copied inform can be withdrawn

- **Changes:** §5.3, informs: `remapChatInform`, the two repository methods, `handleCancelInform`.
- **Needs:** nothing.
- **Closes:** L278.
- **Tests first:** in `chat-informs-import.test.ts`, a duplicate's rows share one new batch id, different from the original's, and an overwrite keeps its own. In the route's `inform.test.ts`, with two chats holding one batch id, each withdraws its own rows and leaves the other's.
- **Gate:** none until P19.
- **Docs:** `rules/data-and-jobs.md`, CHANGELOG.
- **Flags:** B. Small, low risk.

### S14.P11 — A restored disguise keeps its portrait

- **Changes:** §5.3, item pictures.
- **Needs:** nothing.
- **Restore:** in the place of steps 22f-ter and 22f-quater, after the stores' blobs.
- **Closes:** L279.
- **Tests first:** `__tests__/integration/lib/backup/item-pictures-beside.integration.test.ts`: one item with a picture in each of the four families, restored as new data; each names the new link, whose bytes are the picture. An archived character's vault is not written.
- **Gate:** `item-picture-kinds.test.ts` holds the table equal to the families that `rewriteStoreHeldReferences` covers.
- **Docs:** `rules/item-families.md`, `rules/data-and-jobs.md`, CHANGELOG.
- **Flags:** B. Small, low risk.

### S14.P12 — Logs are read to the end, and a chat's memories once

- **Changes:** `llmLogs.readEveryInBatches(size)`, newest first, paged on `(createdAt, id)` of the raw row, which throws on a failed page and counts skipped rows; `readAllLlmLogs` uses it. `streamChats` reads `memories.findByChatId`.
- **Needs:** nothing.
- **Closes:** L272, L276.
- **Tests first:** in `owned-rows.test.ts` on real SQLite: 2,500 logs with one bad row on the first page give 2,499 and one skipped; a failed second page rejects. In `ndjson-writer.test.ts`: three chats and fifty characters make three memory reads; a chat's memories travel when one character's vault cannot be read.
- **Gate:** none.
- **Docs:** CHANGELOG.
- **Flags:** B. Small, low risk.

### S14.P13 — A backup names every gap

- **Changes:** §5.1: `backup-reader.ts`, `collectUserData`, `owned-rows.ts`, the `llm-logs` and `files-on-disk` kinds in `BackupUnreadKind`.
- **Needs:** P12; S1.P10 (`readEvery` and its kin, which report skipped rows).
- **Closes:** L265.
- **Tests first:** `__tests__/integration/lib/backup/unread-rows-backup.integration.test.ts`: with one damaged chat, one damaged message, one damaged memory and one damaged profile, the manifest names each with a count, and a Replace is refused with nothing deleted. With a failing read of `chat_messages`, the backup is made and names the chat. With the logs database degraded it says so. A damaged search chunk is a warning and does not stop a Replace. A programming error (a filter on a missing column) stops the backup.
- **Gate:** `backup-reader-chokepoint.test.ts`.
- **Docs:** `rules/data-and-jobs.md`, `help/system-backup-restore.md` (what the list means, and that you can accept the loss), CHANGELOG.
- **Flags:** B. Medium, medium risk. Scratch pass: a full backup and a Replace. May be deferred.

### S14.P14 — An export is whole or it fails

- **Changes:** §5.2.
- **Needs:** P12; S1.P1 (the hand-written catches of the store repositories reach the strict scope); S1.P9 (`readOr` and its allowlist); S1.P10 (the enumerators). `inStrictScope` is one more use of the scope, and S1.P28 waits for this phase and removes it.
- **Closes:** L264, L269.
- **Tests first:** `__tests__/integration/lib/export/export-unreadable.integration.test.ts`, with real failures made by a dropped table or a trigger, not by a mocked rejection: a failed read of documents, folders, blobs, blob bytes, messages, memories or informs rejects the stream. A damaged message is left out, counted in the footer, and named by the import. Export All with one unreadable vault finishes and counts it; the same character selected fails. In `archive-service.test.ts`, a bundle with anything omitted is refused and nothing is pruned.
- **Gate:** `export-reads-chokepoint.test.ts`.
- **Docs:** `rules/data-and-jobs.md` (export exclusions), `public/schemas/qtap-export.schema.json`, `help/system-import-export.md`, CHANGELOG.
- **Flags:** B. Medium, medium risk. Scratch pass: an export of each type. May be deferred.

### S14.P15 — A repair says whether a restore must run it

- **Changes:** §5.6: `carriedRows`, `migrations/lib/row-repairs/`, `lib/backup/row-repairs.ts`, `rowRepairs` in both manifests, the calls restore makes today, and the five that are missing.
- **Needs:** nothing. It runs early, because later migrations meet its gate and declare `carriedRows`: S6.P16, S9.P13, S9.P15, S9.P16, S9.P17, S9.P20 and S12.P8. S9.P13's repair is an entry beside the closed-file repairs moved here and replaces none of them.
- **Restore:** the three places of §5.9: `onFile` before the wipe, `links-in` after the file links, `all-in` after the last store file.
- **Closes:** L281.
- **Tests first:** `__tests__/integration/lib/backup/row-repairs-restore.integration.test.ts`: a backup marked 4.15 with `multiCharacterPrefill: true` restores as never chosen, and one marked 4.16 keeps it; the same for a `.qtap` profile. One case for each of the other four, each failing on HEAD or struck. A backup that lists a repair does not get it again. A repair run twice changes nothing. Archived `updatedAt` stays.
- **Gate:** `carried-rows-declared.test.ts`, with the migrations not yet judged as its list. The existing tests of the four moved repairs pass unedited, but for `other-text-pass.test.ts`, which moves.
- **Docs:** `rules/data-and-jobs.md` (the rule now has a door, and a new migration that updates a carried table must answer), `migrations/README.md`, `help/system-backup-restore.md`, `qtap-export.schema.json`, CHANGELOG.
- **Flags:** B. Large, medium risk. No migration is added or changed in what it does, so not M.

### S14.P16 — Every older repair is judged

- **Changes:** each migration on P15's list gets a repair or a `noRepair` reason. It is read, not guessed: does its table still exist, does a backup carry the value, and would a restored row show the fault? One that needs a repair gets it with a failing test. Two commits if the reading is long: 4.9 and later (38 scripts), then the 47 before.
- **Needs:** P15.
- **Closes:** none.
- **Tests first:** one for each repair added.
- **Gate:** the list in `carried-rows-declared.test.ts` is empty and goes.
- **Docs:** `help/system-backup-restore.md` where an old backup now comes back better, CHANGELOG.
- **Flags:** B. Medium, low risk.

### S14.P17 — SillyTavern chats that are already here

- **Changes:** migration `date-imported-chat-seats-v1`, main database. In a chat where no seat was there at the first line, and which is not a continuation, the earliest seats take the date of the first line. That is the rule `lateJoinCutFor` already uses to recognise an import. In the same pass, `lastMessageAt` is put to the last character's line where it is more than an hour later, as `recompute-chat-last-message-at` did in 4.9. `updatedAt` is not touched. The repair is a `RowRepair` with `onFile`, so restores and `.qtap` files get it, and the migration runs the same rule over the table.
- **Restore:** with the other `onFile` repairs, before the wipe.
- **Needs:** P2, P3, P15.
- **Closes:** none. P2 closes L267 and P3 closes L268 for what is imported from then on; this phase mends the rows already here.
- **Tests first:** `__tests__/unit/migrations/date-imported-chat-seats.test.ts` on real SQLite: an imported chat is mended; an ordinary chat, a late joiner, a removed seat that came back and a continuation are untouched; a second run changes nothing.
- **Gate:** none.
- **Docs:** `DDL.md` (the ledger only; no table changes), `rules/salon-turn.md`, CHANGELOG.
- **Flags:** B M C. Small, medium risk. The run stops for the owner. It needs a pretty label for the loading screen. No table changes, so the bootstrap snapshot is rebuilt only for the new id, and so is the CLI's migration list (`npm run build:cli-migrations`), which is why it carries C. Scratch pass: with a backup first, the number of chats changed before and after. May be deferred.

### S14.P18 — Ids say what they name

- **Changes:** `lib/schemas/ids.ts`, `id-walk.ts`, and `idOf` / `idLike` on every id field of the 46 kinds and the settings registry. The table is not derived yet; a test holds the facts equal to it.
- **Needs:** nothing.
- **Closes:** none.
- **Tests first:** `__tests__/unit/lib/schemas/id-walk.test.ts`; a type test that a chat id is refused as a character id and a string is accepted; generated API and export schemas are byte for byte the same.
- **Gate:** `id-facts-match-table.test.ts`, for this phase only.
- **Docs:** `rules/data-and-jobs.md`.
- **Flags:** n. Medium, low risk.

### S14.P19 — The id table is derived

- **Changes:** §5.5: `ID_FIELDS` from the walk and the rules; group keys; `by` in place of `bespoke`; the string ids the old walk missed.
- **Needs:** P10, P18; S11.P13 (the `onDelete` answers, which move onto the rules as they are).
- **Restore:** group keys are issued with the other ids, when the rows are remapped.
- **Closes:** none.
- **Tests first:** the derived table equals the old one, entry for entry, apart from a written list of additions; each addition has a round-trip case in `restore-id-field-remap.test.ts` (a custom-tool line names its store's new id after a restore beside).
- **Gate:** `id-fields-guard.test.ts` as §5.5 says. `id-facts-match-table.test.ts` goes. S11.P13's `ownership-columns.test.ts` reads the derived table from here on.
- **Docs:** `rules/data-and-jobs.md`.
- **Flags:** B. Medium, medium risk.

### S14.P20 — Arrival descriptors: tags, templates, projects, groups and their links

- **Changes:** §5.4: types, `arriveRow`, the total registry, with a kind not yet converted marked `{ pending: 'S14.P21' }` and so on. The kinds named are converted on both sides, `WrittenParent` included. `DOES_NOT_ARRIVE` answers for the tables that do not travel, and the tables that other specs have added get the answers of §5.4: `autonomous_run_usage` (S12.P8) is registered here as pending, and S14.P22 converts it with the chat's other rows. Two rules of these kinds come later, as S5.P28 moves them out of the routes: the archived member of a group, and the pattern derivation of a roleplay template. Each is then called from the descriptor made here.
- **Needs:** P6, P7, P19; S11.P6 (`remove` and `atomically` as one option, and prompt templates on the policy); S3.P6 (the table registry, checked against the snapshot). A table added after this phase enters its answer itself; the test fails until it does.
- **Closes:** none. Dates of these kinds are now kept by an import.
- **Tests first:** `arrival-registry.test.ts` for these kinds, and for every table of the registry; an import keeps `createdAt` of a project and a template.
- **Gate:** `arrival-chokepoint.test.ts` with today's counts.
- **Docs:** `rules/data-and-jobs.md`, `rules/fault-classes.md` (question 3, the door for arrival), CHANGELOG.
- **Flags:** B. Large, medium risk.

### S14.P21 — Arrival: characters and memories

- **Changes:** characters (`createBoundToStore`, `replaceWith` and the wake among them) and memories.
- **Needs:** P8, P20; S11.P5 (the reset's `replace-listed` mode and `retiring`, which the descriptors take over).
- **Closes:** none.
- **Tests:** the suites of P1 and P8, `character-overwrite-failed`, `character-create-refused`, `unreadable-vault-memories` and `archive-service.test.ts` unedited. New: an imported character keeps its dates.
- **Gate:** the ratchet shrinks.
- **Docs:** `rules/characters.md`, `rules/data-and-jobs.md`, CHANGELOG.
- **Flags:** B. Medium, medium risk.

### S14.P22 — Arrival: chats and what hangs on them

- **Changes:** chats, transcripts by the replay door, the attached rows (`CHAT_SIDECAR_KINDS`), for import, restore and SillyTavern. `settleArrivedRoom` becomes the chat's `settle`. The usage rows of a room (`autonomous_run_usage`) join the attached rows, in a restore only. An open document's `linkId` is mapped like any id, and one that names nothing becomes null. The chat's entry keeps both calls of `stampArrivedCopies`: the replay door's for the danger verdict, and the restore's after the chunks are in. A chat is always written before its lines, which the key on `chat_messages` (S11.P25) requires.
- **Needs:** P3, P4, P5, P10, P21; S7.P12 (the replay door, on all its callers); S3.P17 (the overwriting import as one unit of work); S6.P18 (the arrival stamp and the `replayed` event); S12.P8 (the usage table); S9.P20 (an open document's link); S11.P25 (the key on messages).
- **Closes:** none.
- **Tests:** `chat-overwrite-refused`, `system-events-round-trip`, `annotation-seats-round-trip`, `turn-rotation-and-mirror-marker` and the suites of P2 to P5 unedited. New: a file with one chat of every kind (Salon, autonomous, consoles) goes out and comes in under each way, and every column is equal or named in the descriptor.
- **Gate:** the ratchet shrinks.
- **Docs:** `rules/data-and-jobs.md`.
- **Flags:** !. Large, high risk: a mistake loses a transcript. The run stops for the owner to see the diff. Scratch pass: an import over an open chat, and a restore with a long chat. May be deferred.

### S14.P23 — Arrival: profiles, settings and the other small kinds

- **Changes:** the three profile kinds (their facts stay in `kind-descriptors.ts`), provider models, plugin configurations, instance settings, text replacement rules, plugin data, held mail, the wear ledger, histories, scene closes, logs and embedding rows.
- **Needs:** P20; S15.P3 (`applyStateFacts` decides which state keys a restore writes; the settings' descriptor calls it and decides nothing itself).
- **Closes:** none.
- **Tests:** `profile-import-default`, `profile-import-names`, `restore-folded-settings`, `restore-general-history-merge`, `plugin-config-import` unedited.
- **Gate:** the ratchet shrinks; `profile-kernel-chokepoints.test.ts` names the new home.
- **Docs:** `rules/data-and-jobs.md`.
- **Flags:** none. Large, medium risk.

### S14.P24 — Arrival: document stores and stored files

- **Changes:** stores, folders, links, documents, blobs, aliases, meta, subjects and stored files. An import still writes through the store's own doors; a restore still writes rows as they were. The descriptor states which. The order in which S9.P17 has restore and import insert is carried over as it is. The lines that S9.P16, S9.P17 and S9.P19 put in for their tables become the answers of §5.4. A store overwrite keeps P9's rule and calls the swap of S11.P8, which S9.P12 has moved into the index writer.
- **Needs:** P9, P11, P20, P27; S8.P31 (the import and the export on the store interface); S9.P19 (the last of the new mount-index tables; it needs S9.P17, whose insert order this keeps); S11.P8 (the store swap).
- **Closes:** none.
- **Tests:** `import-files`, `library-files-import`, `stored-files-import`, `restore-store-binding`, `restore-field-fidelity` unedited. New: a store with a hard-linked pair, an album record and nested folders goes out and comes in under each way, and a restore of an archive with orphan rows reports them and goes on (S9.P17's `mount-index-keys.integration.test.ts` unedited). P27's test that an imported store is searchable without a restart passes unedited.
- **Gate:** the ratchet shrinks.
- **Docs:** `rules/document-stores.md`, `rules/data-and-jobs.md`, `help/system-import-export.md`, CHANGELOG.
- **Flags:** B. Large, medium risk. Scratch pass: a store with uploads, both kinds. May be deferred.

### S14.P25 — What the descriptors replaced goes

- **Changes:** everything left in §5.8; the `pending` arm of the registry; the numbered steps of `restore.ts` become a list of kinds in order.
- **Needs:** P21, P22, P23, P24.
- **Closes:** none.
- **Tests:** no existing test is edited, except to drop imports of deleted helpers.
- **Gate:** `arrival-chokepoint.test.ts` has no list left and fails on any create outside `lib/backup/arrival/`.
- **Docs:** `rules/data-and-jobs.md` (Import and restore, rewritten around the registry), `fault-classes.md`.
- **Flags:** none. Medium, medium risk.

### S14.P26 — A backup is written as it is read

- **Changes:** `collectUserData` holds every transcript, memory, log and chunk before the first file is written. Those four parts become page readers: `BackupReader.pages(part, read)` yields pages, and `writeJsonArrayFile` takes an async source and answers the count for the manifest. The files keep their names and format. The small parts stay as they are. What compact mode strips from a memory is stripped page by page.
- **Needs:** P13; S13.P14 (the yielding walker); S13.P15 (reads in batches by named column). S13.P25 leaves the loops this phase rewrites alone.
- **Closes:** none.
- **Tests:** a backup made before and after the change holds equal files for one instance, full and compact; a page that fails is a gap and the pages already written stay; no more than one page of messages is held at a time, counted through a stubbed reader; the event loop gets a turn between pages.
- **Gate:** `backup-reader-chokepoint.test.ts` also fails on a whole-table read of the four parts.
- **Docs:** `rules/data-and-jobs.md`, CHANGELOG.
- **Flags:** none. Medium, medium risk. It can run any time after its needs. Scratch pass: the time and the peak memory of a full backup, before and after. May be deferred.

### S14.P27 — An import ends with the same repairs as a restore

- **Runs:** after S15.P17 and before P24.
- **Changes:** `executeImport` calls `afterDataReplaced('merge')` (S15.P17) as its last step but one, after every row is in and the memory embeddings are queued. The steps' problems become warnings of the import. `startBehind()` follows, and then the topic `all` (S6.P7), which stays last. The call is outside the strict scope, so the steps behave as they do at start-up.
  - It runs whenever the import wrote something, also when it then failed. An import refused before anything was written runs nothing.
  - Every caller of `executeImport` gets it: the import tool, Reset Built-in Characters, the waking of an archived character and Summon From Lore. The one exception is the seeding at first start, because the start-up phases after it run the same table. It passes `closingRepairs: { skip: reason }`; the option has no other value.
  - The import's own calls of `reconcileStoreNames` and `reconcileChatDocumentStores` go, since both are steps of the table.
  - An imported document store is therefore scanned and indexed at once, where today it waits for the next start. The renders of imported chats that are already queued are not queued twice, because the queue keeps one for each chat.
  - It starts no paid work of its own. The one-time passes keep their markers after a `.qtap` import, the head-and-shoulders pass among them (S15.P3, S15.P17).
  - A SillyTavern import does not need it: it writes through the doors that the application uses for new characters and chats.
- **Needs:** S15.P17, S6.P7.
- **Closes:** none.
- **Tests first:** `__tests__/integration/lib/import/import-ends-with-repairs.integration.test.ts`: a project that arrives with no scenario folder has one, with no restart; a store that arrives is searchable once its jobs are done; a step that fails is a warning and the rest run; a failed import that wrote a store runs the table, and a refused one does not; the seed does not; the event `all` comes last; one imported chat has one render job.
- **Gate:** `self-heals.test.ts` (S15.P17) also covers `lib/import/`: a step of the table is called there only through `afterDataReplaced`.
- **Docs:** `rules/data-and-jobs.md`, `rules/platform.md`, `help/system-import-export.md`, CHANGELOG.
- **Flags:** B. Small, medium risk. Scratch pass: the time of a one-character import before and after, and the longest pause of the server. May be deferred.

### S14.P28 Cases left by S14.P1, S14.P2, S14.P3

Flags: B. Closes L316, L317, L318, L319. Needs S14.P1, S14.P2, S14.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L316** (a fault; its test fails first, and it gets an issue). From S14.P1. S14.P1 fixed the wake from then on. Rows stripped by an earlier wake still have an empty chatId, projectId or aboutCharacterId, and the dates of the wake. The right values are in the bundle: rehydrateCharacter leaves files/<archiveFileId>/character-archive.qtap on disk and keeps the memory ids. Add a repair beside restoreArchiveBundle in lib/characters/archive-service.ts that can be run twice. For each bundle still on disk whose character is awake, read the bundle as the wake does. For each memory with the same id and the same character, fill chatId, projectId and aboutCharacterId only where the row holds nothing and the bundle holds a value whose target is still here. Put back createdAt where the row's date is later than the bundle's. Put back updatedAt only where the text still equals the bundle's, so a later edit keeps its date. Leave the vector alone. A bundle that is missing or cannot be read is logged and passed over, never an error. The waking code clears characters.archiveFileId, so bundles must be found through the archive folders and matched by the character id inside them. Failing test first, an integration suite beside __tests__/integration/lib/characters/wake-keeps-memories.integration.test.ts: a woken character whose memories were stripped, with its bundle on disk, gets chat, project, subject and dates back; a memory edited since keeps its text and updatedAt; a second run changes nothing; without a bundle nothing changes.

2. **L317** (a fault; its test fails first, and it gets an issue). From S14.P1. publicErrorMessage passes on a ZodError's message, which is a JSON dump of its issues, and withoutDiskPaths then replaces parts of a date pattern with 'a path on the server'. In publicErrorMessage (lib/public-error-text.ts), recognise a schema error by its name and issues array, so the module stays free of imports, and answer a short plain sentence made of field path and message for the first few issues, with no pattern and no stored value. That settles every import warning that uses this door, such as the catch in importMemories (lib/import/quilltap-import/import-entities.ts), and not only that one. The log line beside it keeps the whole error. S1.P9 will turn a damaged row that is read into InvalidRowError, but a row refused on create still throws a ZodError. Failing test first: in the unit suite of public-error-text, a ZodError from a bad date gives text with the field name, no '[' or '{', and no 'a path on the server'; and an import of a memory that fails its schema gives a readable warning.

3. **L318** (a fault; its test fails first, and it gets an issue). From S14.P2. Checked on main: parseSendDate (lib/sillytavern/chat.ts) tries new Date(value) and then one 'November 16, 2025 7:45am' form, so '2023-11-16@07h45m32s' answers null, and so does a string of digits only (epoch milliseconds as text). In a file where every line has that form, stChatDates dates every line, the chat and the seats to the moment of the import, so an old conversation sorts as today's. Teach parseSendDate SillyTavern's compact form, read as local time like the other forms without a zone: 'YYYY-MM-DD@HHhMMmSSs', with optional milliseconds ('123ms'), optional spaces around the parts and one-digit parts. Also read a string of digits as the number it holds, under the same four-digit-year check. An impossible date (month 13) stays null. Tests first: in the send-parser unit suite, each form gives the right moment under TZ=UTC and TZ=Asia/Tokyo, and nonsense still answers null; in __tests__/integration/lib/import/sillytavern-history.integration.test.ts, a file whose create_date and lines are all in the compact form comes in with those dates on the chat, the seats and the lines, through both importers. Correct the 'Left' paragraph of S14.P2 in section 9 of docs/developer/features/refactor-5-1-transfer.md, and add a CHANGELOG line.

4. **L319** (a fault; its test fails first, and it gets an issue). From S14.P3. Checked on main, and it is worse than the item says. A compact backup leaves doc_mount_chunks out, but restore step 22 writes each doc_mount_file_links row with its archived chunkCount and conversionStatus 'converted'. Everything that would make the chunks again trusts that count: rescanDatabaseMountPoint (lib/mount-index/database-store.ts) re-chunks only where chunkCount is 0 or the conversion is unfinished; shouldProcess and reindexFolderLink (lib/mount-index/reindex.ts) ask the same; processMountFile (lib/mount-index/scanner.ts) answers 'unchanged' for equal bytes; listExtractedWithoutChunks asks for chunkCount = 0; and the full reindex queued at step 24a only embeds chunks that exist. So neither a scan nor a restart rebuilds them, only an edit of each file or a forced reindex. The start-up table that S15.P17 runs after a restore will not help while the count stands. Fix: when the archive carries no chunks for a link (manifest.compact, or a gap in that part), write the link with chunkCount 0. In processMountFile, treat an entry with plainTextLength above 0 and chunkCount 0 as one to index again, so that a truly empty file is not re-read at every scan. At the end of the restore, queue or start the store scan (scanAllMountPoints, and backfillUploadBlobText for uploads held in folder stores) without holding the answer, until S15.P17's 'database-store-scan' and 'upload-text' steps take that over. Once S9.P15 has landed, such a link must also arrive with derivedFromSha256 null. Test first, a new integration suite beside __tests__/integration/lib/backup/compact-restore-renders.integration.test.ts: back up compact and restore, in both modes, an instance with a Markdown file and an uploaded text file in a database store and a file in a folder store; after the restore's follow-up work each has its chunk rows and a matching chunkCount. A full backup restores with its chunks untouched and nothing re-chunked. Then correct the restore warning ('Document chunks are rebuilt as those stores are next touched') and the sentence 'Document search data is rebuilt as you open those stores' in help/system-backup-restore.md, and add a CHANGELOG line.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S14.P29 Cases left by S14.P1, S14.P3, S14.P2

Flags: B. Closes L373, L374. Needs S14.P1, S14.P3, S14.P2.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L373** (a fault; its test fails first, and it gets an issue). From S14.P1. In lib/scene-close/regenerate.ts or a helper beside planEpisodeRebuild, add one function that answers which memories of a chat a rebuild cannot write again: the episodes planEpisodeRebuild keeps, plus every memory whose holder (characterId) has no seat of any status in chat.participants. Use it for keepIds in handleMemoryRegenerateChat (lib/background-jobs/handlers/memory-regenerate-chat.ts), only when the chat still exists, and for wipeKeepIds of the extraction dry run (server/routes/v1/chats/[id]/actions/memories.ts, previewChatWipe), so both agree. The reads stay in the strict scope. A chat that is gone keeps today's wipe. Decide whether the explicit Delete Memories action (retireChatMemories through DELETE /memories?chatId=) also spares them, and state the answer in help/memory-regenerate.md under 'What it leaves alone'. Test that must fail first: an integration test that imports a character file with memories under Duplicate on its own instance, runs handleMemoryRegenerateChat for the original's chat, and finds the copy's memories still there while the original's extracted ones are gone; a second case holds previewChatWipe to the same set.

2. **L374** (a fault; its test fails first, and it gets an issue). From S14.P3. Give a by-hand analysis of a whole chat the fold-grain pass. Put one helper beside enqueueMemoryExtractionBatch (lib/background-jobs/queue-service.ts) or in lib/memory that, unless getMemoryExtractionModeSettings().otherPass is 'turn', enqueues one MEMORY_EXTRACTION job with pass 'other-fold', turnOpenerMessageId null, the last message's id as extractionAnchorMessageId, ignoreIdle: true and backfill: true, as handleMemoryRegenerateChat does. Call it after the turn batch in queueMemoryExtractionJobs (lib/import/sillytavern-import-service.ts) and in handleQueueMemories (server/routes/v1/chats/[id]/actions/memories.ts), which the wizard's 'Analyze for Memories...' button uses. Do not start a second chain when a catch-up of that pass is already queued or running for the chat (see chatsWithCatchupInFlight in lib/background-jobs/maintenance/fold-catchup.ts). Keep the counts shown to the person as turns. Test that must fail first: import a SillyTavern chat whose last line is a year old with createMemories, and find one other-fold job for it beside the turn jobs; the same for ?action=queue-memories on that chat; none when otherPass is 'turn'.

3. From S14.P2. In help/chats.md, 'Importing a SillyTavern chat', after the sentence about a message with no readable date, add that messages at the start with no readable date take the date of the first message that has one, and that when no message has a readable date they take the chat's creation date from the file, or the date of the import when that cannot be read either. Check the wording against stChatDates (lib/sillytavern/chat.ts). It is still needed after the compact date form is read (the note given to S14.P28), and belongs in the same change.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S14.P30 Cases left by S14.P28

Flags: B. Closes L419, L420, L421, L422. Needs S14.P28.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L419** (a fault; its test fails first, and it gets an issue). From S14.P28. In restoreStrippedMemories (lib/memory/restore-stripped.ts), make the Commonplace files owed before the rows are written, not only written after them. The simplest door is the existing one-time pass in lib/startup/rewrite-commonplace-mirrors.ts: when a batch gives a digest its subject back, clear its marker (commonplace_mirrors_rewritten_v2, with its count of clearings raised, so a pass already running does not record itself) before or in the same transaction as the rows. After the files are written, set the marker again only if it was set before, nothing cleared it meanwhile, and rewriteCommonplaceMirror answers failed 0. Export one function for this from the module that owns the marker; do not write the key by hand. If S15.P3 or S15.P17 has landed, use the registry's count of data changes. Check the order of the start-up phases, so that a marker cleared by the repair is seen in the same start or the next. Failing test first, in __tests__/integration/lib/characters/repair-woken-memories.integration.test.ts: the vault write of a repaired digest's file fails once, the memory pass ends, and the next start's passes write the file; a second case stops between the rows and the file and expects the same. With no failure the marker ends as it was.

2. **L420** (a fault; its test fails first, and it gets an issue). From S14.P28. Make the start-up text pass leave switched-off stores alone, as the scans do. In listTextWithoutChunks (lib/database/repositories/doc-mount-file-links.repository.ts) join doc_mount_points and require enabled = 1, and add the same condition to listUnextractedByExtensions (lib/database/repositories/doc-mount-blobs.repository.ts), whose files the same pass (lib/startup/backfill-upload-blob-text.ts) extracts, chunks and queues. Then settle what happens when the store is switched on again: updating the store (lib/mount-index/store-admin.ts) only settles its watcher, and a scan reaches neither uploads nor pictures, so either start the pass for that store when enabled turns true, or say in the help that these files are indexed at the next start. Correct the header of lib/backup/restore/scan-stores.ts and the sentence in help/system-backup-restore.md to match. Failing test first, beside __tests__/integration/lib/backup/compact-restore-documents.integration.test.ts: a switched-off store with an uploaded text file and a kept picture gets no chunks and no embedding job from backfillUploadBlobText, and gets both once it is switched on by the route chosen above. An enabled store beside it is indexed as before.

3. **L421** (a fault; its test fails first, and it gets an issue). From S14.P28. In parseSendDate (lib/sillytavern/chat.ts), accept a count of milliseconds only when the moment is plausible for a chat (for example not before the year 2000, with the upper check as it is), and answer null otherwise, so that stChatDates takes the neighbouring line's date. Apply the same rule to a number as to digits in text, and say so in the comment. Decide whether ten digits are read as seconds when that gives a plausible moment; if so, do it for both forms, and otherwise answer null. Failing test first, in the send-parser unit suite: '20231116', '1700000000' and the number 1700000000 do not answer a date in 1970, and '1700000000000' still gives its moment. In __tests__/integration/lib/import/sillytavern-history.integration.test.ts, a file with one such line between dated lines keeps its order and its chat date through both importers. Add a CHANGELOG line.

4. **L422** (a fault; its test fails first, and it gets an issue). From S14.P28. By reading, not reproduced: at scope 'all', handleEmbeddingReindexAll deletes every unfinished EMBEDDING_GENERATE job with no time bound. In the job child that delete is buffered and applied when the job commits, after the handler has read all memories, conversation chunks, help docs and store chunks. A job queued in between, for a row the handler did not read, is deleted and nothing replaces it. It affects every entity type, not only the store scan after a compact restore; S9.P6 would later catch store chunks only, and S4.P13 changes this handler's createBatch but not its delete. Fix in handleEmbeddingReindexAll: take a cutoff before the first entity read and pass it as olderThan to deleteByTypesAndStatuses(['EMBEDDING_GENERATE'], UNFINISHED, ...), so that a job queued after the reads began survives. Check that a job's createdAt cannot be earlier than the commit of the row it names; if it can, use job.createdAt as the cutoff, as the whole-corpus purges below it do. A job that survives for a row the handler did read is only a second embed; avoid it if cheap, since a restore's scan may queue thousands. Correct the comment above the delete. Failing test first, in __tests__/integration/lib/background-jobs/starting-over-clears-unfinished-jobs.integration.test.ts: run the reindex with its writes applied after its reads, as the child does; add a store chunk and a conversation chunk with their EMBEDDING_GENERATE jobs after the handler has read those tables; after the commit both jobs are still waiting, while jobs queued before the reindex, paused and held ones included, are gone. Add a CHANGELOG line.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S14.P31 Cases left by S14.P28

Flags: B. Closes L435, L436. Needs S14.P28.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L435** (a fault; its test fails first, and it gets an issue). From S14.P28. A bundle locked by another passphrase is not damaged for good. reencryptArchiveBundles leaves a bundle behind when it fails, and that bundle opens again once the passphrase is changed back. A repair that runs while the passphrase is being changed can also meet bundles that are not yet re-encrypted, count them as unreadable and record itself as done. Preferred fix: in handleChangePassphrase (server/routes/v1/system/unlock/route.ts), once the re-encryption sweep has ended, whether it succeeded, left bundles behind or threw, call makeWokenMemoryRepairDue (lib/characters/woken-memory-marker.ts) and start repairWokenMemoriesOnce detached. Do it through one exported function in lib/startup/repair-woken-memories.ts, beside repairWokenMemoriesAfterRestore. A marker that cannot be cleared is logged and does not fail the passphrase change. Clearing the marker raises its count, so a pass already running does not record itself. The other choice is to take ArchivePassphraseMismatchError out of isUnreadableBundle so that it counts as failed, but then every start opens every bundle for as long as one mismatched bundle remains. Correct the comments that say such a bundle never comes right: on isUnreadableBundle, on WokenMemoryRepairResult.unreadable, and on repairWokenMemoriesOnce. Failing test first, in __tests__/integration/lib/characters/repair-woken-memories.integration.test.ts: seal a woken character's bundle under another passphrase and run repairWokenMemoriesOnce, so the marker is set and the rows stay stripped. Then change the passphrase, through the route's handler, to the one that opens the bundle, and expect the rows repaired and the marker set again. A second case changes the passphrase while a pass is running and expects that pass not to record itself. Add a CHANGELOG line.

2. **L436** (a fault; its test fails first, and it gets an issue). From S14.P28. In wokenMemoryRepairDue (lib/characters/archive-service.ts), the catch must answer a due that can never record, { wasRecorded: false, cleared: false, turn: -1 }, and the return type becomes DueWokenMemoryRepair without undefined. Better, make the mistake impossible in lib/characters/woken-memory-marker.ts: have runWokenMemoryRepair told outright whether a repair covers the whole instance or one character, so that a missing `due` no longer means the whole instance. The callers to keep right are rehydrateCharacter, repairWokenMemoriesOnce and the test helper wakesRepairEnded. A marker that was set and could not be deleted stays set, as now; say so in the comment. Failing test first, in __tests__/integration/lib/characters/repair-woken-memories.integration.test.ts: two characters have stripped memories and the marker is unset. The delete of the marker throws once while one of them is woken. After that wake's repair has ended the marker is still unset, and the next repairWokenMemoriesOnce repairs the other character and sets it. Add a second case in which reading the marker throws. Add a CHANGELOG line.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Gate | Fails on | From |
|---|---|---|
| `__tests__/unit/lib/backup/backup-reader-chokepoint.test.ts` | a repository call in the backup outside the reader | P13 |
| `__tests__/unit/lib/export/export-reads-chokepoint.test.ts` | a catch in the export that goes on | P14 |
| `__tests__/unit/migrations/carried-rows-declared.test.ts` | a migration that changes carried rows and does not say what a restore does | P15, tightened P16 |
| `__tests__/unit/lib/backup/id-fields-guard.test.ts` | an id field that does not say what it names, or has no rule | tightened P19 |
| `__tests__/unit/lib/backup/arrival-chokepoint.test.ts` | a row created by import or restore outside a descriptor | P20, tightened to P25 |
| `__tests__/unit/lib/backup/arrival-registry.test.ts` | a descriptor that does not behave as it declares, or a table with no answer | P20 |
| `__tests__/unit/lib/backup/item-picture-kinds.test.ts` | an item family missing from the picture table | P11 |
| `__tests__/unit/architecture/commonplace-files-owed.test.ts` | a write to memory rows that does not owe the digest's `Commonplace/` file | P30 |
| `__tests__/unit/architecture/job-bulk-writes.test.ts` | a sweep over the queue or the embeddings outside its door, and a job handler's write that names a condition and no rows | P30 |
| `__tests__/unit/lib/startup/self-heals.test.ts` (S15's) | a repair of S15's table called by an import other than through its door | P27 |

Tests of failure use a real database and a real failure. The writer's older suites mocked rejections that the repositories never make; those cases are moved to the integration suites as their phases land.

The full round trip is one suite, `__tests__/integration/lib/backup/round-trip-every-kind.integration.test.ts`, started in P20 and finished in P24. It fills one row of every kind, then compares backup and Replace, backup and Import as New Data, and export and import, column by column. A difference must be named by the kind's descriptor.

By hand on the scratch instance: P13 (a full backup and a Replace), P14 (an export of each type), P17 (with a backup first, and the number of chats changed before and after), P22 (import over an open chat; restore with a long chat), P24 (a store with uploads, both kinds), P26 (the time and memory of a full backup), P27 (the time of a small import). Every one may be deferred.

### S14.P32 — Skip adds what is missing from a store and changes nothing that is there

- **Why.** #1701, reproduced on a throwaway instance while the brief for P6 was written: under Skip, `importStoresAndContents` (`import-document-stores.ts`) only maps the id of a store that is already here, and then writes the file's documents into it all the same. A document edited since the export goes back to the exported text, with no warning. By reading, folders and uploads take the same route. P9 fixed the like for Overwrite and left this case for P6, whose phase does not name it.
- **Changes.** Under Skip, for a store that is already here: a document, a folder or an upload of the file whose path the store does not have is added; one whose path the store has is left as it is, bytes, frontmatter and dates, and is counted as skipped. Nothing is removed. Whether a path is here is asked strictly: if it cannot be read, nothing is written into that store and a warning names it. Overwrite and Duplicate do what they do today.
- **Needs.** P6 (the same importer, and the rule that a skipped row gets no links).
- **Closes.** #1701.
- **Tests first.** On a real instance: the steps of #1701, and the edit stays; a file missing here arrives; a folder missing here arrives with its files; an upload that is here keeps its bytes; a store that is new gets all of its contents; a failed read of the store's paths writes nothing there and warns; Overwrite and Duplicate as guards.
- **Docs.** `help/system-import-export.md` (what Skip does to a document store), `rules/data-and-jobs.md`, CHANGELOG.
- **Flags.** B. Small, medium risk.

## 8. Decisions

**Owner decisions that bind this spec:** D1 (the run stops at P17, a migration, and P22, a high-risk diff), D2, D3 (an issue for each item once its test fails), D4 (the defaults change), D5 (a room's schedule still decides when it runs, so an arriving one must be switched off), D6 (reads throw; §5.1 and §5.2 say what then), D7 (it binds no save here; an import is an explicit overwrite), D10 (a folder store's uploads still travel as blobs), D11 and D14 (closed files keep their recorded reason; the repairs of P15 that close files run before S9.P13's, which records it), D12, D15 (P17 and P22 are committed only through the coordinator).

**Ruled by the owner during the run.** 2027-01-02, for #1701 (row P32): under Skip, a document, folder or upload that is in the file and missing from a store that is already here is added, and one that is here is never changed or removed. 2027-01-02, for P8: under Skip and Overwrite, memories aimed at an archived character are skipped, with a warning.

**Settled in this spec:**

1. **A backup that cannot read something is made, and names it. An export that cannot read something fails.** A backup of a damaged instance is better than none, and its restore can refuse. An export has nobody to ask. Overrule before P13.
2. **One damaged row is enough to make a Replace ask.** The person can accept the loss, and accepting is one tick. Damage to search data does not ask. Overrule before P13.
3. **An export leaves a damaged row out and counts it**, where failing would mean a chat with one bad line could never leave. Archiving a character does refuse, because it deletes afterwards. Overrule before P14.
4. **Export All leaves out an owner whose store cannot be read, and says so in the file; a selected one fails the export.** Overrule before P14.
5. **Importing memories adds only those not already here, on every strategy but Duplicate.** The audit recommended it, and the help says Skip keeps what you have. An edited memory is kept as edited. Memories that a reset is about to retire do not count as here. Overrule before P8.
6. **A memory's chat and project are kept when they are here, or when a character is woken, and cleared otherwise.** An id that names nothing here would only change what recall takes for the same project. Overrule before P1.
7. **A tag of the same name is the same tag.** Names are unique in the database. Numbering them, as profiles are, would make two tags where the person sees one. Overrule before P7.
8. **An imported chat keeps the file's dates**, for `.qtap` and SillyTavern alike, as a restore does. It will not be at the top of the list. Overrule before P3.
9. **Seed files are dated now.** Their dates are ours, not the person's. Overrule before P1.
10. **Imported chats are indexed at once in the backfill lane.** It costs embedding calls that the daily sweep would make anyway. Overrule before P3.
11. **An imported room arrives with its schedule switched off. A Replace keeps the schedule and ends the run.** A copy must not spend money by itself. Overrule before P5.
12. **A store overwrite replaces contents only between two database stores.** Overrule before P9.
13. **SillyTavern chats already here are mended by a migration.** The other way is to let a turn use `lateJoinCutFor`. That would leave two rules for one question in the busiest path. Overrule before P17.
14. **The first line's date is the seats' date.** Giving the seats access to the history would work too, but would also give it to them for ever, through a removal and a return. Overrule before P2.
15. **A failed SillyTavern import deletes the characters it made.** Nothing else can have used them yet. The chat goes first, with the lines that had landed: the transcript is written in batches, not in one transaction, so that a long one does not stop the server. Overrule before P4.
16. **Id types accept a plain string.** A strict brand would touch most files in the application for little more safety. Overrule before P18.
17. **What an id names is in the schema; what becomes of it is in the table.** Schemas are read by the web app and must not know about restore. Overrule before P18.
18. **A manifest lists the repairs an instance has had, not its whole migration ledger.** The list is short and means one thing. Overrule before P15.
19. **All 85 older migrations that rewrite rows are judged.** Stopping at a version would leave the gate with a hole and a guess. Overrule before P16.
20. **Descriptors live in `lib/backup/arrival/`, not beside each repository.** They need the insert policy and the job queue, which are above the repositories. Overrule before P20.
21. **An import does not stop background jobs.** The audit recommended that it should. S11.P22 opens the exclusive scope for a Replace and a full wipe only: an import adds rows and can be long. What an import must not have running, an arriving room, is switched off instead. Overrule before P5.
22. **Going back after a failed restore is S11.P23's**, by a copy taken first, which is what the audit recommended. Overrule before S11.P23.
23. **An import ends with the repairs that a restore ends with.** It costs a pass over the instance after each import, and no model call. Without it, what an import brings is put right only at the next start. Overrule before P27.
24. **A table with no arrival says why.** A list that names only the tables that travel cannot tell a decision from an oversight. Overrule before P20.

## 9. Outcome

### S14.P1 — 2026-12-28

Closes L266. Its test failed before the fix, for the wake and for a characters file imported beside its chat and project. Nothing was struck.

**What landed.** `importMemories` keeps a memory's dates, and its chat and project, by the rule of §5.3. `ImportOptions.dates` is read through `arrivalDates` and passed by the four callers. The tests are in `__tests__/integration/lib/characters/wake-keeps-memories.integration.test.ts`: a wake, a file on the same instance, a file on another instance through the import tool, a first start, a damaged project or subject row, a lookup that fails (chats, projects, characters), a file with bad dates, and an edit saved while a vector is being written.

**Departures.**

- `dates` is optional, and `kept` when left out. Required, it broke the types of 95 import calls in 18 existing test files, which other rows are editing. A caller that forgets it keeps the dates, which loses nothing.
- When ids are preserved nothing is looked up: every answer is the id itself, and a read that is not made cannot fail.
- The lookup is `findExistingIds`, one read of the id column for all the memories of the file. It sees a damaged row, which a raw row read would refuse.
- `aboutCharacterId` follows the same rule, through the same lookup. A wake cleared it when the memory was about another archived or deleted character. Who holds a memory is still read as a raw row, because an archived holder is given none.
- `memories.updateForCharacter` writes only the embedding column for a patch that is only an embedding, so `updatedAt` stays. Without it, the job that indexes a woken memory a moment later dated it to the wake again.
- A date the file lacks, or that the schema refuses, becomes now. The memory is not refused for it.

**Left.** Memories stripped by an earlier wake were not repaired here. S14.P28 repairs them from the bundle, where it was kept (L316).

### S14.P2 — 2026-12-28

Closes L267. Its tests failed before the fix, for the wizard import, the one-character import and the example chat of Summon From Lore. Nothing was struck.

**What landed.** `stChatDates` (`lib/sillytavern/chat.ts`) dates a file once for both importers: when the chat began, and when each line and swipe was said. The chat and every seat take the first. `parseSendDate` has its one home beside it and answers null when it cannot tell. The wizard path builds every row before it makes the chat; `importSTChat` already did for the other. In `ai-import.service.ts` the example chat and its seat take the first line's date, and `restampStructuralFields` puts a seat that the repair step left undated, or dated after a line, at the first line. The tests are in `__tests__/integration/lib/import/sillytavern-history.integration.test.ts`, with cases added to the four suites beside it.

**Departures.**

- The chat begins at the oldest line of the file, not at the first one, and `create_date` is taken only when no line is older. Lines can be out of order, and a swipe can be older than the line it belongs to. With the first line's date, a seat would still not have read those.
- It never begins later than now. The dates in a file are often local times with no zone, so a file from another zone can lie some hours ahead, and what is said after the import would then be hidden from its own seats.
- An undated line takes the latest date among the swipes of the line before it. With that line's own date it would stand between two of the swipes.
- A line without any date is dated by the same rule. Before, a missing `send_date` stopped the import with an error after the chat had been made.
- A number whose year has more than four digits counts as unreadable, because the message schema refuses it. Spaces around a date are trimmed.

**Left.** Chats already here are P17's. `parseSendDate` did not read SillyTavern's own compact form (`2023-11-16@07h45m32s`), nor milliseconds written as text; S14.P28 taught it both (L318).

### S14.P3 — 2026-12-28

Closes L268 and L280. Their tests failed before the fix: L268 for a `.qtap` file under each strategy and for both SillyTavern paths; L280 for the same, and for a compact restore in both modes. The candidate about swipes in the message count was struck.

**What landed.** `settleReplayedChat` (`lib/backup/replayed-chat.ts`) dates a chat by its last stored line once its transcript has been replayed, and writes the archived `updatedAt` and turn rotation with it. `importChats`, both SillyTavern paths and restore call it. `importChats` also creates the chat with the file's dates, through `arrivalDates`. `queueImportedChatRenders` (`lib/import/queue-chat-renders.ts`) queues one render in the backfill lane for each chat written. A restore calls `reconcileConversationRendering` after the embedding check (step 25a), and its warning about a compact backup no longer says that chats wait to be touched. The tests are in `__tests__/integration/lib/import/imported-chat-dates.integration.test.ts` and `__tests__/integration/lib/backup/compact-restore-renders.integration.test.ts`.

**Struck.** A SillyTavern chat's count does include every swipe, and so does the count of a chat whose reply was regenerated here: `countsAsVisibleMessage` counts each version as one row, and S13.P3 and S7.P11 keep that rule. The importers no longer write a count of their own, which gave the same number.

**Departures.**

- Restore's own copy of the write after a replay moved into `settleReplayedChat`, so there is one. S7.P11 and S7.P12 take it into the replay door.
- The last line is read in the strict scope. A failed read answered null, which would have been written as "no character ever spoke". It is now a warning (a log line for SillyTavern), and the chat keeps the date of the replay.
- A SillyTavern file has no date of a last change, so `updatedAt` is the date of its last line.
- With `dates: 'now'` only the rotation is written back.
- The renders of a `.qtap` import are queued at its end and not as each chat is written, because the render names the speakers, and the seats are matched to the characters here only then. An import that fails partway queues them for the chats that landed.
- The test of a compact restore is a new integration suite. `compact-backup.test.ts` mocks the database and makes backups only.
- Seven existing integration suites now stand in for the job processor or, in one case, index their chat first, because an import or a restore of a chat queues a job.

**Left.** Chats imported before this kept the date of their import until P17. It mends `lastMessageAt` in every one of them, those from a `.qtap` file included. Their `createdAt` and `updatedAt` stay the import's, because the file's own values are not recorded anywhere.

### S14.P28 — 2026-12-28

Closes L316, L317, L318 and L319. Their tests failed before the fix. Nothing was struck.

**What landed.**

- **L316.** `repairWokenMemories` (`lib/characters/archive-service.ts`) opens each bundle on disk as the wake does, through the shared `openArchiveBundle`, newest first, and `restoreStrippedMemories` (`lib/memory/restore-stripped.ts`) puts the fields back over `memories.restoreStrippedFields`. It then drops the character's frozen archive, publishes `memories` and rewrites the Commonplace file of each subject that a digest was given back. `lib/startup/repair-woken-memories.ts` runs it once per instance, as the start-up phase `repair-woken-memories`, under the marker `woken_memories_repaired_v1`. Tests: `__tests__/integration/lib/characters/repair-woken-memories.integration.test.ts`.
- **L317.** `publicErrorMessage` tells a schema error as the field and reason of its first three issues and counts the rest. A quoted pattern, the name of an unknown field and anything with a bracket or a brace in it become a plain phrase. Our own messages are told as they are, one that speaks of a pattern included.
- **L318.** `parseSendDate` reads the compact form and digits. `sillytavern-history.integration.test.ts` holds both importers to it.
- **L319.** The rule: a link never claims chunks that are not there. Its door is `docMountFileLinks.settleChunkCounts`, which puts at 0 the `chunkCount` of every link that claims more chunks than it has. The restore calls it when links and chunks are in, and start-up calls it before the first scan, which also mends an instance that restored a compact backup before this. Every other writer changes the count with the rows. `processMountFile` indexes such a file again though its bytes are unchanged. `scanStoresAfterRestore` (`lib/backup/restore/scan-stores.ts`) runs the start-up passes behind the answer, only when a link was put at 0. Tests: `__tests__/integration/lib/backup/compact-restore-documents.integration.test.ts`.
- **L319, the gate.** `__tests__/unit/lib/mount-index/chunk-count-chokepoint.test.ts` is three fences (`defineFence`) over `lib/`, `server/`, `scripts/` and the CLI. The first fails on the next function that writes a link's count, or adds or removes chunk rows, in another way. It found 23 such writes in nine files. Two of them, the restore's, broke the rule. Its allow-list gives the reason for each function. The other two hold the two calls of the door to their place. Shipped migrations are exempt, because each start settles the counts after them.

**Departures.**

- L316: a row is touched only when its `createdAt` is later than the bundle's, which is the mark of such a wake. So a subject or chat that a person cleared after a sound wake stays cleared, and a later change that is not to the text keeps its `updatedAt`.
- L316: the plan named no caller. The pass runs at start-up and after a Replace restore, since an older backup brings the stripped rows back. A wake also looks at the character's other bundles: a character stripped by one wake and archived again was asleep when the pass ran. It clears the marker before the wake is committed and sets it again when its own look succeeded, so a repair that a lock or a stop cut short, or that failed, is made by the next start (`lib/characters/woken-memory-marker.ts`). Two wakes at once leave the marker clear, which costs the next start one pass over every bundle. Import as New Data gives rows ids that no bundle knows, so it repairs nothing.
- L316: a missing or damaged bundle does not keep the pass from being recorded. One that failed for another reason, a database read for example, does.
- L318: the parts are checked in UTC and not against the local date built from them. An hour that the clocks skipped here is refused by the second check, though the file may come from a zone where it was a time. Text of up to four digits is still read as a year.
- L319: the plan took it that the rescan of a database store chunks an uploaded text file. It passes over every link of file type `blob`, which such an upload is. No scan chunks the record of a kept picture either. So `listTextWithoutChunks` replaces `listExtractedWithoutChunks`, and `backfillUploadBlobText` chunks both, in both kinds of store. At a start it also gives pictures of an imported store the chunks they never had. `reindexLinks` takes such pictures too, through the same `rechunkPictureText`, and a PDF or Word file whose text has no chunks, so a reindex and the wake of a character reach them.
- L319: the plan wrote the link with 0 when the archive lacks its chunks. The count is checked against the rows instead, once they are in. That also covers a file with only a part of its chunks and a chunk row that the restore refused.
- L319: a store that was being scanned when the backup was made arrives `idle`. Its old claim kept the scan after the restore from it.
- L319: a diagram has text and no chunks by design, so the scanner's new rule leaves it out. `rescanDatabaseMountPoint` yields after each file it chunks, because it now runs while the server answers requests.
- `deconvert-keeps-index.test.ts` had entries with text, no chunks and a count of 0 for files that were meant to be indexed. Its helper now sets the count.

**For later rows.** S15.P17's table takes over `scanStoresAfterRestore` (its `database-store-scan` and `upload-text` steps) and `repairWokenMemoriesAfterRestore`; the new marker belongs in S15.P3's registry with the rule of `commonplace_mirrors_rewritten_v1`, for a Replace only. S9.P15 must write `derivedFromSha256` null on a link that arrives without its chunks.

**Left.** The pictures of an imported store get their chunks at the next start and not at the end of the import. If the vault file of a repaired digest cannot be written, or the server stops between the rows and the file, the file stays as it was until maintenance next touches that subject, as after any other change to a digest.

### S14.P15 — 2026-12-28

Closes L281. Its tests failed before the fix, for a backup in both modes and for a `.qtap` file. So did those for the two repairs of memory dates and the one of memory links. The one for the built-in roleplay templates was struck.

**What landed.** `Migration.carriedRows`; `migrations/lib/row-repairs/` with eight repairs; `lib/backup/row-repairs.ts`, the one door that runs them; `rowRepairs` in both manifests. Restore's own calls for annotation seats, missing folders and closed files are gone, and so are the import's call for annotation seats and `other-text-pass.ts`. The tests are `__tests__/integration/lib/backup/row-repairs-restore.integration.test.ts`, `__tests__/unit/lib/backup/row-repairs.test.ts` (where the cases of `other-text-pass.test.ts` moved) and the gate, `__tests__/unit/migrations/carried-rows-declared.test.ts`.

**Struck.** `rekey-built-in-roleplay-templates-v1` declares `noRepair`. Built-in templates never belonged to a user, and every backup and export since they exist has left them out, so no file can say which one an old id named.

**Departures.**

- Three repairs run on every file, whatever it lists: `RowRepair.always`, with the reason. They are annotation seats, missing folders and closed Markdown files. §5.6 says that a listed repair is not made again, and also that the existing tests pass unedited; those tests restore a backup of the current version and expect these three. Today's restore makes them every time, a restore that could not write a folder row leaves the same fault behind, and none of them changes a sound row. The other five go by the list or the version.
- `held-markdown-policy-restore.integration.test.ts` is edited all the same: it mocked the module that went. It now restores a backup whose manifest says 5.0.5. Its cases and what they expect are as they were, and it also checks that a Markdown file that was here before is left alone.
- `transfer-restore.test.ts` checks that a restore keeps a prefill the backup carries. Its backup now says 4.16, since one with no version counts as older.
- The recorded exports of `single-user-equivalence.integration.test.ts` were taken again: each of the 15 manifests gained `rowRepairs`, and nothing else in them changed. A later row that adds a repair takes them again too.
- `since` does not say all that `backupPredatesOtherTextPass` did: 5.1.0 development builds may lack a repair of 5.0.6. `notInDevBuildsOf` says it. It is asked only of a file with no list.
- `RepairReport` has `notes` and `details` in place of `note`: one pass has two things to say, and the log names each file.
- A repair may be asynchronous, and `FileRows.timeZone` is asked only when a memory is dated to a day. It is the zone the calendar will have once the settings are in, so it follows the rule of `restoreInstanceSettingRows` (`timeZoneOnceRestored` in `restore.ts`). For a replace it is the backup's own setting. Beside what is here it is this instance's when there is a row for it, even one that names no zone, and otherwise the backup's, which the restore then brings with it. For a `.qtap` file it is this instance's, because no file that carries memories carries a zone. The row is read strictly (`getStoredTimeZoneOrThrow`): when it cannot be read, no date is written, and the warnings say so.
- A memory dated by its writing takes the date of the file's own message first, and otherwise of the message this instance holds under that id (`FileRows.messageDates`, `chats.findMessageDates`). A characters file and an archived character's bundle carry no chats, while the chats are normally still here, so a character archived before 4.20 would have been woken with the wrong dates. Every restore and import may ask, whether or not it keeps ids: an id names one message wherever it is. When the messages here cannot be read, the dates the file could settle are kept, and the warnings say so.
- When the store rows that were here before cannot be listed, the repairs of folders and Markdown files take all rows, as they did before, and the one of other text files is not made, with a warning.
- The gate also sees an `UPDATE` made through a shared module of `migrations/lib/`. 81 migrations in 79 files wait for P16.

**Left.** The migrations of the baseline are not judged, so a restore does not make their corrections: P16. An instance that restored an old backup before this lists the repairs as made, although the rows it took in then were not mended, and nothing looks at them again. The gate reads `UPDATE` statements only: a migration that changes carried rows by other SQL, or through a repository, is not seen.

### S14.P29 — 2026-12-28

Closes L373 and L374. Their tests failed before the fix: L373 for the re-extraction, for the dry run, and for a dry run that cannot read the memories; L374 for the SillyTavern import and for `queue-memories`. Nothing was struck.

**What landed.**

- `planMemoryRebuild(chat, messages)` (`lib/scene-close/regenerate.ts`) says what a regenerate keeps: the automatic episodes a close stands in for, and every memory whose holder has no seat of any status in the chat. The regenerate job and the extraction dry run both call it, and `planEpisodeRebuild` is private to the file. The test is `__tests__/integration/lib/memory/regenerate-spares-unseated-holders.integration.test.ts`.
- `enqueueWholeChatCatchups` (`lib/background-jobs/maintenance/fold-catchup.ts`) queues, after the turns of a chat read by hand, one `other-fold` catch-up (unless `otherPass` is `turn`) and one `episode-fold` catch-up. The SillyTavern import and `queue-memories` call it. The counts shown stay counts of turns. The import wizard always asks for a title too, and that starts a summary fold whose two memory passes read from the same cursors. So while a fold of the chat runs in the server process, the jobs are queued an hour ahead and made due when the fold ends (`whenContextSummaryFoldsSettled` in `lib/chat/context-summary.ts`, `makeDueNow` in the jobs repository, which runs in the server process only and is listed so in the method classification guard). They then read only what the fold left: for observations the last five turns, what lies past four slices, or everything when the fold failed; for episodes the folded lines past four slices, or past where the fold stopped: at a slice lost to a timeout, or, since S12.P37, after too many answers that were not whole. The rows are in the queue at once, so a restart does not lose them and a second request adds no second ones. The test is `__tests__/integration/lib/import/sillytavern-observations.integration.test.ts`.
- `help/chats.md` says how undated messages at the start of a SillyTavern file are dated.

**Decided.** Delete Memories does not spare the memories of holders without a seat. It rebuilds nothing, so "would not be written again" is true of all it takes, and the person asked for the chat's memories to go. `help/memory-regenerate.md` and `help/chat-participants.md` say so.

**Departures.**

- The dry run now reads in the strict scope, as the regenerate does. A failed read refuses it, where it would have shown a wrong preview.
- The rule also keeps the memories of a character who answered a question in the chat without a seat. A rebuild never wrote those again either.
- A catch-up that failed and waits for its retry counts as one in flight (`QUEUED_OR_RUNNING`). The sweep's own list still leaves it out; S4.P13 decides that one.
- S4.P30 landed while this row was being built: a waiting extraction takes the connection profile of the latest request. A catch-up that is already queued does so too, through `enqueueMemoryExtraction`; a running one, or one that waits for its retry, keeps its own. Its test failed before the change.
- The spec names the `other-fold` pass only. The `episode-fold` pass had the same gap, whatever `otherPass` is: the title fold reads four slices of it, and the daily sweep leaves out a chat quiet for more than 30 days. Both passes are queued, as `handleMemoryRegenerateChat` does. The tests for episodes failed before this was added.
- A job that rewrites the episodes of a reopened scene (`episodeRange`) has the same pass name but does not count as a catch-up in flight, since it neither reads nor moves the cursor.
- `enqueueWholeChatCatchups` never throws, and one pass that cannot be queued does not stop the other. The turns are queued by then, or the chat is imported, and an error would have the person ask again and get both twice. It is logged as an error.

**Left.** The catch-ups do not see a summary fold that runs in the job child (`CONTEXT_SUMMARY`, an autonomous room's turn), one that starts after they were queued, or one that takes more than an hour. The catch-ups a regenerate queues do not wait for a fold at all. In each case both may read the same lines from one cursor. An episode catch-up that runs before such a fold has stored its summary finds nothing to read, so what the fold leaves waits for the chat's next fold, or for the sweep when the chat is not older than 30 days. Nor does anything here fold a chat: one whose title fold failed gets its episodes when it is next folded. An edit or a new version of a line still retires the memories a duplicated character has from that turn, and the turn's rereading does not write them again (`findSourcedMemoryIds`, `lib/services/chat-message/message-edit-impact.ts`). Whether they should outlive the old text is not decided here. A regenerate still takes the memories that a seated character formed as an answerer (`CARINA_MEMORY_EXTRACTION`), which no turn job writes, and those of a seated character whose vault cannot be read at that moment.

### S14.P9 — 2026-12-28

Closes L275. Its tests failed before the fix. Nothing was struck.

**What landed.** An overwrite in `importDocumentStores` replaces a store's contents only when the file's store and the one here are both kept in the database. In every other pairing it writes the settings, leaves the documents and folders, and warns, suggesting **Import as duplicates**. `lib/import/quilltap-import/kept-store-contents.ts` holds the warnings and `mayWriteKeptStoreUpload`, which says whether an upload the file carries may go to its path. The tests are in `__tests__/integration/lib/import/store-overwrite-kinds.integration.test.ts`.

From S9.P1:

- The settings are written in one step by `updateSettingsUnlessConverting`, before anything is removed. A store that a conversion holds keeps its settings and its contents, in every pairing, and a warning names it. A store whose new name was taken meanwhile keeps both too. References to a store left alone still resolve to it.
- When the patterns of a store in a folder changed, its watcher is started again. A change of name alone does not restart it, because a restart drops the events the watcher is holding.

**Departures.**

- An upload is written over an upload or at a free path, and not over a document or a file on disk. The spec says only "over the same paths". An upload written over a file on disk would make the index name the wrong bytes. The ones left out are named in a warning. An upload written over takes the file's details (its meta) as well as its caption.
- When the store's folder cannot be reached (a store that came from another computer, an unplugged drive), an upload goes by the index alone. A first import writes the uploads of such a store too, and their bytes never go to the folder.
- An upload is written with `thisLinkOnly`, a new option of `linkBlobContent`. Its hard links, in this store and in others, keep their bytes, and the link leaves its group in the same transaction when the bytes are other ones. Before S14.P9 the store was emptied first, which had the same effect. `clearLinkGroup` and the option share `leaveLinkGroupTx`.
- The store is read again, strictly, when its turn comes, and again before each upload. What may be replaced depends on its kind, and the list was read before the stores ahead of it were written.
- A store whose contents were kept is not in `writtenRows`, so the pass that repoints item pictures does not rewrite its documents.

**Left.** Two database stores are still emptied before the new contents are written (S11.P8), and that path does not ask whether a scan holds the store. A file that was put in an unreachable folder after its last scan is not in the index, so an upload may be filed at its path; the scan that follows when the folder is back then takes the file on disk for that entry. The documents and folders of an import are written without asking whether a conversion has begun since the settings were written (S9's lease). With **Skip existing entities**, the documents, folders and uploads in the file are still written into a store that is already here (for P6).

### S14.P30 — 2026-12-28

Closes L419, L420, L421 and L422. Their tests failed before the fix. Nothing was struck.

**What landed.**

- **L419.** The rule: a `Commonplace/` file that a changed digest makes out of date is owed from before the change is committed until the file is written. The door is `whileDigestsChange` (`lib/memory/commonplace-owed.ts`). It keeps the owed files in `commonplace_files_owed_v1`, as pairs of holder and subject, and every start writes what is left, before the one-time pass. A holder's rounds of writing run one at a time, from their reading of the digests on, so that an older text is never written last. The writer (`rewriteCommonplaceMirror`) takes a file off the list, but not when somebody changed the digest after the round began. Tests: `commonplace-files-owed.integration.test.ts`, `repair-woken-memories.integration.test.ts`, `commonplace-owed.test.ts`.
- **L419, the places.** Seven places change what such a file says, and all go through the door: the repair of stripped memories, maintenance (`applyBatch`, for a job and in the process), a hand edit (`writeEdit`), a retirement, the deletes in a job's batch (`applyWritesUnsafe`), a memory that a digest takes in (`applyDecision`, new) and a `.qtap` import. Two of them wrote no file at all before: the taking in and the import.
- **L419, the gate.** `__tests__/unit/architecture/commonplace-files-owed.test.ts` reads every write to memory rows in `lib/` and `server/` outside the repository and fails on one in a function that does not call `owe`. Its list has 13 places that need not, each with its number of writes and its reason. A second fence keeps the files' writer and the list to their modules.
- **L420.** `listTextWithoutChunks` and `listUnextractedByExtensions` list only stores that are switched on, and the pass asks again before each file. `updateStore` starts the pass for a store that is switched on again, behind its answer. Test: `__tests__/integration/lib/mount-index/switched-off-store-uploads.integration.test.ts`.
- **L421.** A count, as a number or as digits in text, is milliseconds from the year 2000 on, or seconds when it has ten digits, and otherwise no date. Tests: `send-parser.test.ts`, `sillytavern-history.integration.test.ts`.
- **L422.** The rule: a job's bulk write lands when the job commits, after everything it read, so it names the rows the job read or takes only what is older than the job. The door is `lib/background-jobs/superseded-embeddings.ts`. Of its own profile's embedding jobs, a full re-embedding deletes those older than itself, and, just before it inserts its own, the later ones of the rows it read (`ofProfile` of `deleteByTypesAndStatuses`, which cannot be given without the profile). It deletes other profiles' jobs whenever they were queued. The same rule was broken in three more places of the handler, now bounded: the marks set to pending (`olderThan`), and the vectors of help pages and of their sections (by the pages read).
- **L422, a default that changes while the job reads.** A re-embedding, of everything or of mismatched vectors only, asks again as part of its batch whether its profile is the default (`embeddingProfiles.requireStillDefault`, buffered like a write). When it is not, the commit fails and nothing of the job lands: not its deletes, its marks, its clearing of vectors or its own jobs. The next attempt finds that it is not wanted and ends. Test for both: `starting-over-clears-unfinished-jobs.integration.test.ts`, in the job child.
- **L422, the gate.** `__tests__/unit/architecture/job-bulk-writes.test.ts` has two fences. One finds every sweep over the queue or the embeddings in `lib/` and `server/`: ten, of which eight are in the door and two run in the server for a route, before the new work is queued (`startRegenerateAll`, `invalidateAllEmbeddings`). The other reads the job handlers for any write that names a condition and no rows, whatever the table: one is left, the reading places of one chat that `handleMemoryRegenerateChat` clears, whose lines the jobs it queues all read again.

**Decided.** Ten digits are read as seconds: as milliseconds they would be in 1970, so nothing is lost. The cutoff of L422 is `job.createdAt` and not the time of the first read, because a job and its row can commit together some time after the job was dated. Switching a store on starts the pass, and does not wait for a restart.

**Departures.**

- L419: the item asked for the marker of the one-time pass to be cleared with the rows. A list of files took its place. That pass starts from the digests there are, so it never finds the file of a digest that was deleted or moved to another subject; and with every writer going through it, each maintenance run would have made the whole pass due. The marker is as it was, but that an archive with owed files counts as not done.
- L419: `rewriteCommonplaceMirror` took a holder or a subject whose row could not be read for one that is gone, and answered `failed` 0, which would have settled the file. It reads both in the strict scope now and counts them as failed. `writeCommonplaceDigestsToVault` had the same fault one step later, for the holder and its vault, and for the file in the way: one that could not be read was written over or left. It reads all of them in the strict scope. For that, `getCharacterVaultStore` rethrows a failed lookup inside that scope, which the conversation summary bridge already relied on.
- L419: `digestBucketsDeletedByWrites` took digests it could not read for none. It throws now, and the job fails before anything of its batch is written.
- L420: the pass moved from `lib/startup/` to `lib/mount-index/`, since `updateStore` may not import from start-up. Passes run one at a time: a second one waits and then finds only what the first left.
- L420: for one store the pass always asks for the vectors of its chunks, because a store switched off during a pass can have chunks that were never queued.
- L421: text of one to three digits is no longer read as a year; four digits still are. Fixtures in `sillytavern.test.ts` and `sillytavern-chat-import-attribution.test.ts` that dated lines in 1970 now use 2024, and two cases of `send-parser.test.ts` that expected 1970 and 1969 now expect no date.
- L422: the item asked for a cutoff only. With it alone, the jobs that a re-embedding for the profile before this one queued late would have survived and put that profile's vectors back; they are deleted without a bound, as before.
- L422: the check at the commit replaces the option `exceptDefaultProfile` that an earlier draft of this row had. Sparing the newer default's jobs was not enough: this job's own would still have been queued beside them, and their vectors written last.

**For later rows.** S15.P17's table names the text pass at its new place.

**Left.** A digest that admission only counts again does not have its file written: the count can move it up in the file, it happens turn after turn, and each new file is a document to embed. The files of an import wait for the next start. An attempt of a re-embedding that fails because the default changed is logged as a failed attempt, though nothing is wrong. Outside the strict scope, `getCharacterVaultStore` still answers null for a failed read, so its other callers (the galleries, avatars, album saves, start-up seeding) still take that for a character with no vault; S1.P28 decides it with the default. A count of 14 digits, such as `20231116074532`, is still read as milliseconds, which gives the year 2611. The plain documents of a store that was switched off when a compact backup was restored wait for a scan or the next start, as the help says.

### S14.P12 — 2026-12-29

Closes L272 and L276. Their tests failed before the fix. Nothing was struck.

**What landed.**

- **L276.** The rule: whether a read in pages has come to its end is decided from the stored rows, and a page that could not be read is an error. `llmLogs.readEveryInBatches(size)` pages on `(createdAt, id)` of the stored row, newest first, counts the rows that do not validate and throws on a failed page. `readAllLlmLogs` uses it and answers `{ rows, skipped }`. A log written during the read no longer shifts the pages, which put one log into the backup twice. Test: `__tests__/integration/lib/backup/every-llm-log.integration.test.ts`.
- **L272.** `streamChats` asks for a chat's memories by the chat, with `memories.findByChatId`, and no longer reads the characters for them. A memory whose holder is gone, or whose holder's vault cannot be read, travels, so the file holds as many as the picker and the preview announce. Test: `__tests__/integration/lib/export/chat-memories.integration.test.ts`.

**Departures.**

- `collectUserData` tells `gaps` how many logs were skipped, and that the logs are missing when they could not be read or their database is not open (`collectLlmLogs`). This is P13's, but a read that throws would otherwise have stopped the whole backup, which decision 1 rules out. It uses the kinds there are (`rows`, `table`). P13 brings `llm-logs` and moves this into the reader.
- The name of a seat comes from the bare character row, as §5.2 asks of P14. With the vault read, a chat that seats the character with the unreadable vault could not be exported at all, and its memories with it. The other places that read a character only for its name do the same now: the roster of a project (`streamProjects`) and the limits per character in the memory settings (`createInstanceSettingNameIndex`) stopped the export, and the members of a group (`streamGroups`) were cut off after such a character, in the file and without a word. The import of settings shares that index, so a limit for a character that is here with an unreadable vault is now kept there. Test: `__tests__/integration/lib/export/unreadable-vault-names.integration.test.ts`.
- The recorded reads of `single-user-equivalence.integration.test.ts` were taken again: `readAllLlmLogs` answers `{ rows, skipped }` where it answered the list. The logs and their order are the same, and no other entry changed.
- The tests are integration suites on a real instance, not cases of `owned-rows.test.ts` and `ndjson-writer.test.ts`, which mock their repositories. The count of memory reads is taken at the driver, with three chats and five characters.
- `skipped` is a number. S1.P10's `EveryRow` lists the rows; P13 changes it with the rest.

**Left.** For P14: a read of a chat's memories that fails still answers none, so the export finishes without them, and a memory that does not validate is counted by the picker and the preview and is not written. For P13: The Log (`logEntries.findAllEntries`), in the same database, is still empty without a word when that database is not open. All logs are still held in memory at once (P26). Importing such a chats file where the holder is not here skips each of its memories with a warning, as before.

### S14.P14 — 2026-12-29

Closes L264 and L269. Their tests failed before the fix. Nothing was struck.

**What landed.** The rule of both: an answer that could not be read, or that left rows out, is never passed on as all there is.

- `streamExportRecords` runs every step in the strict scope, and the catches that went on are gone. `readOr` has the two hints of §5.2. Before, a store lost its folders, its project links or an upload, a character lost its memories, plugin data, wear ledger or whole vault, a chat any of its rows, and every list of Export All answered nothing.
- `lib/export/left-out.ts` counts the damaged rows (`LeftOut`), and has their words. The footer's `omitted` reaches the manifest, the import's warnings, and `verifyArchiveBundle`, which refuses. The repositories the export reads have a `readEvery…` for a part of their table.
- Export All of characters failed as a whole on one vault whose `properties.json` does not parse. It now leaves that character out and counts it.
- Gate: `export-reads-chokepoint.test.ts`, on catches and on list finders that drop rows. Tests: `export-unreadable.integration.test.ts`, which damages each table in turn, `left-out.test.ts`, and a case in `archive-service.test.ts`.

**Departures.**

- For a store, failed reads of the documents, the list of uploads and the link meta already failed the export (S1.P16 and earlier). Those three cases are kept as regression tests.
- The gate reads all of `lib/export/`. The preview's sizes of the vaults keep their catch, since they are only shown.
- A selected row that is itself damaged fails the export, as one whose store cannot be read does. §5.2 named only the store.
- A name beside an id (a tag, a seat, a roster entry, what a setting points at) is left off without being counted when its row is damaged, because the id travels. When its read fails, the export fails.
- The cursors of a chat are read strictly too. Backups still go by the lenient helper (`loadBundleCursors`), which is P13's to judge.
- A `files` export asked which project a file belongs to with a lookup that answered none when it failed, and skipped a project whose store cannot be read. The file then landed in Quilltap Uploads. It now uses the bare rows and `readProjectOwnStoreId`, which throws.
- A stored file whose bytes are not there still travels as its record (`_bytesMissing`). `readStoredFileBytes` has an option to tell that from a read that failed.
- Held mail is read for the exported disguises only (`readEveryOfDisguises`), so that a damaged letter for another disguise does not stop an archive.
- The cases of the older suites that mocked a rejected read and expected the export to go on are gone. The integration suite has them the other way round.

**Left.** The picker and the preview still answer from the ordinary finders: a failed read shows an empty list until the strict read is the default (S1.P24 to S1.P28), and their counts of memories include damaged ones. The export dialog does not say that something was left out; only the file and its import do.

### S14.P13 — 2026-12-29

Closes L265 and the two candidates of §4 that name this phase. Their tests failed before the fix. Nothing was struck.

**What landed.** The rule: a backup never takes "could not read" or "does not validate" for "not there". `BackupReader` (`lib/backup/backup-reader.ts`) has `rows` for a table, `every` for a caller that also needs the skipped ids, `rowsOf` for what hangs on each chat or character, and `rowsHeldBy` for a table read whole whose rows hang on a chat. `lib/backup/backup-parts.ts` holds the parts and the words for them. `collectUserData` calls no repository but through it. `owned-rows.ts` reads with `readEveryRaw` and `readEvery`. The kinds `llm-logs` and `files-on-disk` are in `BackupUnreadKind`. Tests: `__tests__/integration/lib/backup/unread-rows-backup.integration.test.ts` (28 tables made unreadable one by one, damaged rows, a mistake in our own code), `backup-reader.test.ts`, `owned-rows.test.ts` (rewritten on the shared stand-in) and the gate `backup-reader-chokepoint.test.ts`.

**Departures.**

- `rowsOf` is not in §5.1, whose `BackupPart` has an `of` for one chat. With one gap for each chat, a messages table that cannot be read would put thousands of lines into the manifest and the dialog. It makes one gap of all the owners and names twenty. It walks with `forEachRow`, so the seven plain loops of `backup-service.ts` are off the list in `row-loops.json`.
- What hangs on a damaged chat or character (messages, notes, open documents, informs, scene closes, outfit history, portrait timeline, disguise ledger, the cursors of the memory passes and of the histories, memories, plugin data) is counted as left out, because nothing in the archive can hold it. A damaged chat is named by its id: `SkippedRow` has no title.
- The files in the folder of a damaged project are named with the kind `project-files` and not carried. `resolveProjectStore` answers "no project" for such a row, so which store it names cannot be told, and the archive has no project to put them in. A Replace leaves them on the disk, belonging to no project, and the sentence says so.
- `plugin_configs` and `provider_models` are only told of: the wipe keeps both tables. `noLossBecause` asks the wipe itself (`wipeKeeps` in `restore/wipe.ts`), because only the wipe and the delete service may import `WIPE_PLAN` (`memory-index-and-retire.test.ts`), and a test fails for a part whose table the plan does not know.
- `files-on-disk` is in `unread` and does not stop a Replace. A restore does not remove installed themes and plugins, so the question, "these will be deleted", would be untrue. `partsLostByReplace` decides this for the refusal and the preview.
- The chunks of document stores (`doc_mount_chunks`) are search data by decision 2, and a restore makes the missing ones again since P28. They are now only told of, and the case in `unread-stores-backup.integration.test.ts` that expected a refusal is changed.
- The kind `llm-logs` is said once, for the LLM logs and The Log. One table of that database that cannot be read is still a `table`.
- When the files of the vaults cannot be read, every character, project and group travels as its bare row. Before, that failed the whole backup.
- The cursors of the memory passes are read through the reader and are a gap when they fail. `loadBundleCursors` answered nothing and went on. P14 had taken the export off it, so it is deleted.
- An archived character's bundle whose `bundle.json` cannot be read (the read fails, for that file or for the whole folder) is a gap of the kind `archive-bundles`, and a Replace asks: the file may be readable when the wipe runs, which would then delete the bundle. A bundle whose `bundle.json` is missing or does not parse is only told of: the wipe goes by the same list and leaves it on the disk.
- The gate reads two rules: every read stands in a callback of the reader, and every repository method called is a `readEvery…`. The second is what holds for `owned-rows.ts`, whose calls stand in functions of their own. A `kind` that the reader does not know is refused by the compiler, not by the gate.
- `findAllEntries` of The Log and `findAll` of the outfit history and the portrait timeline are now `readEvery`. `readEveryInBatches` of the LLM logs gives the skipped rows and not their number, as P12 left for this phase. The recorded reads of `single-user-equivalence.integration.test.ts` were taken again: `skipped` is a list, and `owned-rows` has one.
- `readOwnedProjects` and `readOwnedGroups` are always strict, so their `strict` option is gone from Search & Replace too. When no store can be read, a replace now reports each project and group as not read, where the whole class failed before.
- Unit suites that stub the container by hand had their stubs renamed to the new reads.

**Left.** Rows that hang on a chat or character that no longer exists at all are not carried and not named, as before: they are leftovers, and naming them would make every Replace of an old instance ask. The outfit history and the portrait timeline read any row, so a damaged field in one travels as an empty one. A file in a store-less project's folder that the scan cannot look at is only logged (`scanDirectory`). The cursors and filings of a damaged history, and the memberships and store links of a damaged project or group, are still carried, though what they hang on is not. The mount-index database when it is neither open nor marked degraded reads as empty. Search & Replace does not say that a project or group whose own row is damaged was not searched. The pass on the scratch instance (a full backup and a Replace) is deferred.

### S14.P17 — 2026-12-31

Closes no finding. Its tests failed without the rule: the migration's, and those of a restore in both modes and of a `.qtap` import. Nothing was struck.

**What landed.** The migration `date-imported-chat-seats-v1`, the repair of the same id (`migrations/lib/row-repairs/chat-dates.ts`, `onFile`) and the one rule both use, `ChatDates` (`migrations/lib/chat-dates.ts`): it is given a chat, then its lines one by one, and answers what changes. The migration reads 200 chats at a time with one query for their lines, and writes each page in one transaction. Tests: `__tests__/unit/migrations/date-imported-chat-seats.test.ts`, where every case runs through the migration and the repair and the two must agree, and three cases in `row-repairs-restore.integration.test.ts`.

**Departures.**

- The seats take the date of the oldest line a character said, swipes included, and not of the first line, as P2 dates them now.
- `lastMessageAt` is judged in every chat, continuations and chats from a `.qtap` file too. A chat in which no character spoke keeps what it has.
- The rule that finds an import is narrower than `lateJoinCutFor`. Until 3.3 a removed seat was deleted from its chat, so a character who joined later can be the earliest seat left, in a chat that was never imported. That rule only decides what such a character may take elsewhere; dating the row would let it read what was said before it came. So the earliest seat must also be no younger than the chat (an importer dated the seats before it made the chat), and no line from before the seats may name a seat that is gone. Neither helps for the oldest chats, whose lines name no seat and whose own date a restore or an import may have replaced. So the chat must also carry its `sillyTavernMetadata`, which only the SillyTavern importers write.
- What cannot be read is not guessed: a seat with no usable date leaves all the seats alone, and a line with no usable date leaves `lastMessageAt` alone. Such chats are counted in the log.
- The migration asks to run wherever there is a chat, because finding out whether one needs it is the whole work. It is resumable: a failure is logged and it runs again at the next start.
- The recorded exports of `single-user-equivalence.integration.test.ts` were taken again: each manifest lists one more repair.

**Left.**

- With the condition on `sillyTavernMetadata` no known chat is dated wrongly. What is missed instead: an import with no metadata (a one-character import of a file that had none), an import whose first seat was deleted from it, and one with a seat whose date cannot be read. They keep the exception of `lateJoinCutFor`, so nothing gets worse for them.
- A `lastMessageAt` that cannot be read is left alone and is not counted.
- A chat of 500,000 lines is one unbroken read, of under a second.
- A chat whose write always fails keeps its page and the later pages from being mended, at every start; each failure is logged.
- The `participants` JSON of a mended chat is written anew: escapes and the form of a number can change, values do not.
- The memories and summaries made while a character could not read an imported chat are not made again.

### S14.P11 — 2026-12-31

Closes L279. Its tests failed before the fix for the Disguises, in Import as New Data only. The other three families passed there before, and so did all four in a Replace and in a `.qtap` import. Nothing was struck.

**What landed.** `RESTORED_ITEM_PICTURES` (`lib/backup/item-picture-kinds.ts`) and one repointing step in the restore, `repointItemPictures` (`lib/backup/restore/repoint-item-pictures.ts`), at 22f-ter. The three planning wrappers, the hand-written wardrobe loop, step 22f-quater and `updateMountWardrobeItem`, which only that loop used, are gone. The list of families whose ids are kept as they are is read from the same table. Tests: `__tests__/integration/lib/backup/item-pictures-beside.integration.test.ts` and the gate, `__tests__/unit/lib/backup/item-picture-kinds.test.ts`.

**Departures.**

- The table is typed by `ItemFamilyKind`, so a family added there and not here does not compile. It says how to read an item and not how to write one: the pictures of every family are written by `itemFamilies()`, as the start-up pass and the import do, and the test holds the two lists equal.
- An item is written only while it holds the picture id its file was planned with. Two files of one store can carry one item id, because a copy of an item file does. Before, the picture of the copy could be given to the item, in the wardrobe, the Inventory and the Atlas too.
- The pictures of a store are written in one batch for each family. A batch that fails is halved until each item that cannot be written stands alone, however many there are. So an outfit in a component loop, or a file hard-linked into another store that takes no write, costs only its own picture. A store that is itself being converted is refused whole.
- What is reported is read back from the store. A warning for each family and store names every item that still holds its old id (for a store that is being converted, it gives the number), and another counts the files that are no valid item. A second file with an item's id, a copy, is only logged. The answers of the writes would not do: a fault can stop a batch after some of its files, and a file hard-linked into two stores is changed in both by the first write.
- A garment's id is read from its file alone. A backup that holds a garment both as a file and as a row from before 4.7 restores it as two garments. The picture now goes with the file's garment, while a chat's worn-outfit records follow the row's copy.

50 stores of 40 garments took 124 s in this step before, and 3.7 s now. That is when nothing is refused. With one garment in a loop, one store of 2,000 took 34 s, for about eleven writes of the whole folder; many refused items in a large store cost more.

**Left.**

- A disguise that was imported as new data before this keeps its old id. Its portrait is still among its images and can be chosen again.
- A repointed item file is written again in the app's own form, so keys added by hand to a disguise file are dropped, as in the other families before.
- A repointed disguise ends with two chunk rows while its `chunkCount` says 1. The wardrobe already did.
- An archived character's vault is not written, so a character woken after the restore still names the picture links of the original vault.
- The step does not yield: about 4 s for 2,000 garments when nothing is refused, where it was about 124 s, and longer when something is.

**S14.P5, 2027-01-01. An imported room waits to be started.** L271 is closed (#1635). The row was built by a coding tool outside the run, from a brief written without building the row first (D26), and landed after one reader; its tests are the brief's, unchanged.

- `settleArrivedRoom(chat, 'copy' | 'replace')` (`lib/backup/arrival/room.ts`) is pure and answers a new row and, where it changed one, a warning. The `.qtap` import and the restore call it before the row is created, so a room is never created running and stopped afterwards: a tick that falls due during the replay of its lines finds a stopped room.
- **A copy** (any `.qtap` strategy, and Import as New Data) arrives stopped, with its run cleared and no next run. Its schedule is kept: the cron, the freshness window, the budgets, the visibility and the tool permission. Every such room is named in a warning, also one with no schedule.
- **A Replace** keeps every schedule. Only a room that was running when the backup was made changes: it comes back idle, and a warning names it.
- The room shows a sentence of its own for the state (`room-run-state.ts`), and the help pages say how a schedule is armed again: Start, then Pause.
- **Departure, declared by the commit: an allowance in `room-busy-chokepoint.test.ts`** for the new file, which compares `runState` with `'running'`. The fence's door asks the database about a room that is here; this function reads a row from a file that has no turn yet, so the allowance is right. The brief had missed the fence.
- Left: #1636.

**S14.P10, 2027-01-01. A copied inform can be withdrawn.** Closes L278. On a real instance, after a Duplicate import, the withdrawal was refused in the copy and in the original ("That inform belongs to another conversation."). Nothing was struck.

- `remapChatInform` gives the informs of a chat that got new message ids new batch ids, one for each batch of each chat. A chat that kept its ids (an overwrite, a wake) keeps them. Two chats of one file that share a batch id, as a pair from an older import does, are parted.
- `findByBatchId` and `deletePendingByBatch` take the chat id first, as the other finders of that repository do. So pairs made by earlier imports can be withdrawn, each by itself.
- Tests: the cases §6 names, and `__tests__/integration/lib/import/inform-copy-withdrawn.integration.test.ts`, which exports, imports and withdraws on a real database.
- **Departure: `clearRecordMessage` takes the chat id too.** S3.P2 added it after this spec was written, and it is the third method that named a batch by its id alone. Its one caller passes a batch id made a moment before, so nothing was wrong yet.
- **Departure: a batch of another chat is now a 404, where it was a 400.** The read asks for this chat's rows only, so it cannot tell the two apart. `API.md` says so.
- Backup needed no change: a Replace keeps batch ids, and Import as New Data already gave new ones, one map for the whole file. A pair that shared an id before it shares one after it, which no longer matters.
- Left: `deletePendingByBatch` still writes row by row (S3.P15), and with `findByBatchId` still answers empty when the database fails (the strict reads of S1).
- Left: #1683.

**S14.P8, 2027-01-02. Importing a file twice adds no memory twice.** Closes L274 (#1695). Built by a coding tool outside the run from a written brief, in two commits, each read by one reviewer. Before the change 22 of the 23 cases of `memories-twice.integration.test.ts` failed. Nothing was struck.

- Under Skip and Overwrite `importMemories` asks `findHeldMemory` (`lib/import/quilltap-import/held-memory.ts`) whether the character holds the memory: by its id, else by the same content, summary, source message and event date. A held memory is skipped and no column of it is written. A new one takes the file's id when that is a valid id that no memory has. `readHeldMemories` reads what is here once, before the first insert; when that read fails, no memory of the file is imported. `ImportOptions.retiring` is there for S11.P5 and has no caller yet.
- **Departure, found by the reviewer of the first commit: memories aimed at an archived character are skipped, with one warning for each such character** (the owner's ruling of 2027-01-02). Archiving takes a character's memories out of the table, so the file's ids looked free; the old text went in under them, and the wake then took those rows for the bundle's own and left the bundle's edited copies out. The brief had missed it.
- Not changed: Duplicate, which adds every memory under a new id, and `preserveIds`, where the preflight answers.
- Left: #1696 (waking an archived character is refused when another character has taken one of its memory ids, which this row made possible) and #1697.

**S14.P4, 2027-01-02. A SillyTavern import that fails leaves nothing.** Closes L270. On a real instance, a write that failed in the third batch of 1,500 lines left the chat, 400 lines and both new characters. The one-character import left the chat and the lines.

- Both importers plan everything first, ids included, and hand the plan to `makeImportedChat` (`sillytavern-import-service.ts`). It asks the schemas about the characters, the chat and every line, and only then writes. A connection profile that a mapping names is now read too; before, a seat could be given one that was gone.
- `undoFailedImport` (`lib/import/undo-failed-import.ts`) removes the chat and then the new characters. When all of it went, the import fails with its own error; otherwise the error also names the chat, each character and each store that is still here. An id is noted before its create is called, because a create can fail after its row is in.
- **Struck: a second mapping whose character is gone.** Its test passed before the change. S1.P23 had already put the reads of the mapped characters, the seat rule, the default profile and the roleplay template first.
- **Departure: the vault of a removed character goes too**, by `deleteStore`. `executeCascadeDelete` leaves a vault in the Scriptorium for the person to keep, and each retry would have left another. What the vault held when it was made is noted; if a file was added or changed since, the character is kept with its vault, and named.
- **Departure: a new character that has a place in a chat is kept and named.** Decision 15 says that nothing else can have used it yet, but the server answers requests between batches. The same rule keeps the characters when the chat itself could not be deleted, so no chat is left with empty seats.
- **Departure: a saved chat is answered as saved when its memory work cannot be queued**, with a `warning` that the wizard shows. Before, the answer was a failure, and a retry made a second chat. A catch-up pass that cannot be queued after the turns is only logged, as `enqueueWholeChatCatchups` has it.
- `characters.assertCreatable` now takes what `characters.create` takes.
- Two imports of one file at the same time are two imports, each with its own ids. Neither removes anything of the other's, and both may succeed. The wizard shows no Import button while one runs.
- **Departure: the create of a character, project or group takes back the store it made** when that cannot be filled. It removed only its row, so an import whose new vault could not be written left a store at every try. The store is named to `create` when it is made, because the row does not point at it until its scaffold is written. An adopted store stays. If the store cannot be removed either, it stays without an owner, and a `CreateNotUndoneError` names it; the import tries once more. If the row cannot be removed, the error names the row, and the store stays only if the row points at it.
- **Departure: what decides whether an import may begin is read strictly**, in both importers. A failed read was answered as "not found".
- `deleteStore` now says `mountPoints` to open windows, for every store delete.
- S11.P19's move of the clean-up to `deleteEntity` has to take the vault along.
- Left: a start-up pass or a restore that makes a store for an owner who is here, and then cannot scaffold it or point the owner at it, leaves that store. The next start makes another.
- Left: an import of a character card makes the card's tags before the character, so a refused card can leave unused tags. A retry finds them by name.
- Left: #1704.

**S14.P6, 2027-01-02. Skip leaves a group and its links alone.** Closes L277 (#1710). Built by a coding tool outside the run from a written brief, and read by one reviewer. Before the change 5 of the 12 cases of `import-order-group-stores.test.ts` and 2 of the 10 of `project-links-skip.integration.test.ts` failed. Nothing was struck.

- Step 7d of `executeImportStrict` and the project-link loop of `import-document-stores.ts` ask `idMaps.writtenRows`, never the conflict strategy. A group that the import did not write gets no member lookups, no store links and no warnings, even when the file brings a member that is new. A project link is made when at least one of its ends was written.
- The fallback to the file's id for a group with no mapping is gone: a group whose own import failed gets nothing.
- No Quilltap export holds both projects and stores, so the project-link half acts only on a combined file.
- Left: #1701 (under Skip the file's documents are still written into a store that is already here; row P32) and #1702.

**S14.P7, 2027-01-02. Tags are matched by name.** Closes L273. On a real instance, Import as New Data beside the instance a backup came from left all seven kinds of tagged rows with ids that name no tag. The candidate about `_tagNames` is confirmed: a character, a chat and a roleplay template from another instance arrived without their tags. Nothing was struck.

- Names are compared in one place, `tagNameKey` (`lib/tags/name.ts`): trimmed, lower-cased, in one Unicode form. `findByName` of the repository uses it, and so the create and rename routes and the character cards do. It reads every tag, because an older row's `nameLower` can be spelled another way, and it throws when it cannot read. Of two older tags that share a name by this rule, the one spelled as asked is taken.
- `lib/backup/arrival/tags.ts` holds the arrival: `TagArrivals` for a `.qtap`, `matchBackupTags` for Import as New Data. Both read the tags here once.
- `issueBackupRowIds` did not change: `UuidRemapper.adopt` settles the id of a matched tag before it runs, and it issues no second one.
- The id-field table and `id-fields-guard.test.ts` did not change: an id that is neither here nor named is kept.
- **Skip and the tags of a row it kept.** P6's rule binds tags: they are brought in only for a row that the import wrote. So a tag that was deleted here does not come back because a skipped character had it. It does come back with a character, chat or template that is written, and from a file of tags, under every strategy.
- **Departure: Overwrite takes the quick-hide of a listed tag too**, as before, and not only its look. Its name was overwritten before and is not now.
- **Departure: a tag that is made for a row that names it counts as added** in the summary. One that is matched for a row counts as nothing, because the file does not list it.
- **Departure: two tags of a backup with one name by today's rule become one** in Import as New Data, when neither is here. A Replace keeps both.
- **When the tags here cannot be read**, Import as New Data stops before its first write, with `TagsUnreadableError`; the coordinator's ruling, because that read feeds every write. A `.qtap` import goes on: it makes no tag, and `withoutUnreadTags` takes the tags out of the file's rows first, so that none is written with an id that may name nothing. An overwritten character, chat, profile or template keeps the tags it had. One warning says so. A wake keeps its ids, which are this instance's own.
- **Two tags of a file can be one tag here**, one by its id and the other by its name, and a row had it twice. Every mapper of tag ids now calls `mapTagIds` (`lib/tags/ids.ts`), the id-field table among them, and so does the import of a character card. Found by the reader.
- **`nameLower` stays as it is when a tag's new name is the same one by the rule.** Two older tags can share a key, and an edit of the second answered 500. A name that another tag takes while the change is made is now refused as a duplicate (400). `GET /api/v1/tags?search=` compares by `tagNameKey` too.
- The preview marks a tag as here by its name too. The name index of the instance settings compares tags by the same rule.
- Left: the tags of profiles, prompt templates, memories and files in a `.qtap` have ids and no names, so they do not reach another instance (S14.P21, P23 and P24 have those arrivals). The help says so.
- Left: a damaged tag here with the same name gives the raw "UNIQUE constraint failed: tags.userId, tags.nameLower" as the warning, and the row's tag dangles.
- Left: a restore has no recovery for a tag that is added between the match and step 1, as a `.qtap` import has: it fails with a warning and leaves dangling ids.
- Left: `preserveIds` with `refuse-on-collision` has no tag test.
- Left: when the tags here cannot be read, a file that shows tag ids only in the details of its files (a files or a document-stores export) keeps them, because those lists hold other ids too and nothing says which are tags.
- Left: a roleplay template is matched by id only (P20), and characters are compared by a lower-cased name in two places, the import and its preview (P21).
- Found by the reader of the rework and mended at the landing: a prompt template that an import overwrites while the tags here cannot be read lost its tags (the importer wrote an empty list where the file had none); it keeps them now. A file or a picture that is overwritten then can still lose tags it had, and the warning and the help say so.
- Left: #1714.

**S14.P32, 2027-01-02. Skip adds what is missing from a store and changes nothing that is there.** Closes #1701. Built by a coding tool outside the run from a written brief, in two commits, each read by one reviewer. Before the change 11 of the 19 cases of `store-skip.integration.test.ts` failed. Nothing was struck.

- Under Skip `importStoresAndContents` reads the paths of a store that is here once (`readHeldContents`), compared as the store compares them (`foldStorePath`). A folder, a document or an upload whose path the store lacks is added, with `createOnly`; one it has is left as it is, with its details, its dates and its hard links, and is counted as skipped. When that read fails, nothing is written into the store and one warning names it. The warning for each folder that was already there is gone.
- A store kept in a folder on disk gets the uploads it lacks and not the documents; a warning counts them. A store that is frozen or being converted, and the vault of an archived character, get nothing, as before.
- **Departure, found by the reviewer of the first commit: the file's vault of a character that the import creates is made as a new store under a fresh id, as Duplicate makes a copy** (the owner's ruling of 2027-01-02). A character that was deleted leaves its vault behind under the same id; the first commit kept that vault's documents and pointed the new character at it, so the character came back as the leftover had it and not as the file has it. The brief had missed it. The vault that was left behind is not touched.
- Mended at the landing: a file that lists the vault twice made two new stores; and a help sentence said of every strategy what holds for Skip.
- Left: #1711 (an item added by a Skip import comes back without its picture) and #1715 (what Overwrite does to a vault that was left behind).
