# Refactor 5.1 — Reads and writes that report failure (S1)

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the 5.1 backend refactor: the index is [refactor-5-1.md](refactor-5-1.md) and the order of work is in [refactor-5-1-runbook.md](refactor-5-1-runbook.md). The other specs are named S2 to S17. A repository or settings read that fails throws; a listing opts out at the call; a damaged row is its own error; a write never hides its own failure. Fixes 32 traced bugs (§4) and removes the default that made them.

Line numbers drift. Every site is named by file and symbol; find it by name before editing.

## 1. The problem

**A failed read answers "nothing there".** `safeQuery` (`lib/database/repositories/safe-query.ts`) takes a fallback. The base finders all pass one: `_findById`, `_findAll`, `findByFilter`, `findOneByFilter`, `count` and `exists` in `base.repository.ts`. The type `T | null` says nothing about failure, so no caller, compiler or lint rule can tell a missing row from a locked database. The callers then delete, reset, re-create or report success on that answer.

Counted on HEAD:

| Measure | Count | How |
|---|---|---|
| Public repository methods / reads | 596 / 317 | TypeScript type checker over `lib/`, `server/`, `migrations/` (3,087 files, tests left out) |
| Reads that answer empty, null, 0 or false when the read fails | about 248 | a method is soft when it, or a repository method it calls, has a fallback or a catch that does not throw |
| Calls to repository methods from outside the layer | 3,173 | same program |
| of those, calls to a soft read | 2,176 | same program; by directory in §6.3 |
| soft reads tested for absence, or followed by a repository write in the same function | about 896 | heuristic: a write after a read is not always fed by it |
| `update()` calls from outside / that drop the result | 193 / 137 | same program |
| Fallbacks passed to `safeQuery` or left on in `withRawDb`, in the repository files | 243: 177 in reads, 57 in writes, 9 in methods the name rule does not classify | syntax tree, with the real `classifyRepositoryMethod` |
| Catch clauses in the repository files that do not throw | 62 of 91 | syntax tree; some are JSON parsers or boot checks and are right |
| Names ending in `OrThrow` in the repository files | 21, 3 of them protected | syntax tree |
| `.catch(() => <literal>)` written straight on a repository call | 30 lines | `ggrep` over `lib/` and `server/` |
| Instance-settings getters / lines calling `getInstanceSettings()` | 24 / 84 | `ggrep` |

**The strict versions are a second name, and some are not strict.**

- `docMountFileLinks.findByIdsWithContentOrThrow` never throws. It calls `queryJoined`, which calls `withRawDb([], …)` in its default fallback mode. All six callers rely on the throw. Their tests mock a rejection that the real method cannot make.
- `withRawDb` in `'rethrow'` mode still answers the fallback when the database cannot be opened. `dedicated-db-repository.test.ts` pins this.
- `doc-mount-blobs`, `doc-mount-link-meta` and `doc-mount-link-aliases` catch by hand. `withStrictRepositoryFailures`, which the `.qtap` import runs under, does not reach them.
- `readSetting` (`lib/instance-settings/index.ts`) catches everything, below the strict scope. Three catches elsewhere were written for a throw that cannot happen: in `resolveStaleChatDays`, `resolveTieredMountPool` and `resolveCastPool`.
- `docMountDocuments.findByMountPointAndPathOrThrow` works, but the job child's overlay does not know its name. A tool in a job must choose between a read that sees its own writes and one that reports failure.

**A row that no longer validates is taken for a deleted one.** `_findById` validates inside the fallback, so an invalid row is null. The list finders drop it with a log line, and so do the strict ones. This needs no fault at all: it happens every time for that row. A schema that tightened, an old row, a restore or a damaged JSON column is enough.

**A row whose store cannot be read is dropped from lists.** `applyDocumentStoreOverlay` (characters) and `createDocumentStoreOverlay`'s list half (projects, groups) leave it out. A question about a plain column, such as "which characters use this picture", inherits that.

**A write answers for its own failure.** `updateMessage` answers null, `deleteMessagesByIds` 0, `deleteWithGC` "no such link". The caller reports success, or 404. In the job applier (`applyPartition`, `lib/background-jobs/host/job-dispatcher.ts`) the rest of the batch commits and the job is marked completed.

**`safeQuery` cannot tell a bug from a busy disk.** Only `QueryTranslationError` escapes the fallback. A filter on a column that does not exist is "no rows".

This is the class "Failure read as empty" in [BUG_ORIGINS_5_0.md](../BUG_ORIGINS_5_0.md): 28 issues, among them #413, #646, #896, #908, #921, #969, #1001, #1029, #1046, #1059, #1066 and #1080. Most were fixed by adding one more strict sibling or by wrapping one call.

## 2. Goal

- A finder throws when the read fails. Null, `[]` and 0 mean that the read was made and found nothing.
- A single-row read of a row that is there and does not validate throws an error that names it. A list skips such a row, and a caller that must account for every row can ask which were skipped.
- A caller that prefers an empty answer says so at the call, through one helper, `readOr`, with a reason. A gate counts those calls and says where they may be.
- A write throws when it fails. The few writes that may fail quietly are on one list.
- A programming error is never turned into an answer.
- One name for each read. `…OrThrow`, `withStrictRepositoryFailures` and `withRepositoryFallbacks` are gone.
- A walk over the reach of a character says which tiers it could not read.

## 3. Non-goals

- Writing only the changed columns (S2.P4), compare-and-set and `mutate` (S2.P5), and the settings patch door with its repair of a damaged value (S2.P1): S2.
- One transaction door, one table registry, no DDL at run time, the filter language, and the narrower `isUniqueConstraintError` (S3.P3): S3.
- Which process a job runs in, the overlays, completion inside the apply transaction, and the writes that travel at once (S4.P7). `claimNextJob` taking a row before it validates it: S4.
- The full error map, strict bodies, and route handlers that stop catching: S5. This spec adds two arms to the existing map, and S5.P8 folds them in.
- The order of steps in a message edit, delete or re-attribution: S7.
- One answer to "what is at this path": S8. Why a file is closed, and the scan lease: S9. A listing that names what it could not read in a document tool's text: S10.
- Which messages use a file (`chats.findAttachmentUses`): S6.P3. Which pictures a character delete may take (`findPicturesOnlyIn`): S11.P1. This spec owns the one lookup of the characters that use a picture, and both that delete and S13.P4 call it.
- Budgets of an autonomous room when the log database cannot be read, or logging is off: S12.P8.
- Heavy reads, `findAll` on large tables, counters in SQL: S13. A read made strict here is as heavy as before.
- Backup, wipe and `.qtap` export: S14. This spec builds the enumerators; S14.P13 (backup) and S14.P14 (export) move onto them, and the wipe is S11.P12's table.
- What start-up does with a phase that failed: S15.
- The typed `fakeRepositories` and the first version of `sqlite-fault.ts`: S17.P11. The phases here edit the mocks they touch and no more.
- Rewriting every `try` block that surrounds a repository read. A gate can see `.catch(() => [])` on the call; it cannot judge a `try` around forty lines. The sweeps (§6.3) read them, and the rule stays guidance.

Private findings: see .claude/plans/.

## 4. Known state

**Verified by reading, and by the counts in §1.** No failure was injected and no test was run, so every item below is "traced". Each gets a failing test before its fix. If that test passes on HEAD, the item is struck and this table says so.

Facts the design rests on:

- `upsertByKey` is already right: its read is strict and an invalid row throws.
- The histories, history cursors, history filings, scene closes, extraction cursors and disguise repositories already throw under plain names. They show that the ordinary name can be the strict one.
- `convertMountPointToDatabase` checks its list against a count that throws. `pruneEmbeddingStatus` treats null as unknown. Both survive this change.
- `updateInstanceSettings` reads and writes in one transaction and is right.
- `handleRouteError` (`lib/api/middleware/context.ts`) turns a `ZodError` into a 400. A stored row that fails validation must therefore not leave the repository as a `ZodError`.
- In the job child a buffered write returns `undefined` or a made-up row. A caller must not read that as a failure.
- When SQLite reports a full disk or an I/O error it can roll the whole transaction back by itself. Code that swallows such an error inside a transaction goes on in autocommit.
- Some tables are still made on first use, so "no such table" can be an ordinary state. S3.P9 ends that for the main database and S9.P17 for the mount index. The LLM-logs tables keep it, by S3's decision.

### Items

All are traced.

| Id | Severity | Title | Site | Phase |
|---|---|---|---|---|
| L001 (#1171) | high | Regenerating memories wipes those of a chat whose row could not be read or no longer validates | `lib/background-jobs/handlers/memory-regenerate-chat.ts` `handleMemoryRegenerateChat`; `memory-regenerate-all.ts` | S1.P3 |
| L002 (#1170) | high | The strict read of stored files answers "no such file" when the query fails | `doc-mount-file-links.repository.ts` `queryJoined`, `findByIdsWithContentOrThrow` | S1.P1 |
| L003 (#1558) | medium | One failed read leaves a store empty in semantic search until its next write | `lib/mount-index/mount-chunk-cache.ts` `loadMountPoint` | S1.P8 |
| L004 (#1559) | medium | A failed read of the disguises shows every disguised character as themselves | `lib/disguises/ledger-loader.ts` `loadDisguiseLedger` | S1.P8 |
| L005 (#1372) | medium | A failed wardrobe read followed by a create deletes every garment | `lib/wardrobe/vault-writes.ts` `scanMountItems` | S1.P16 |
| L006 (#1373) | medium | A failed read during a character or project save resets the other settings to defaults | `lib/mount-index/database-store.ts` `readDatabaseDocument` | S1.P16 |
| L007 (#1555) | medium | A scene close whose entry could not be filed still reports success | `lib/scene-close/service.ts` `fileClose` | S1.P7 |
| L008 (#1203) | medium | The stale-chat sweep can delete a character's portrait after a failed read | `lib/background-jobs/maintenance/collapse-stale-chat-assets.ts` `isCharacterReferenced` | S1.P2 |
| L009 | medium | A background job is marked completed although one of its writes failed | `lib/background-jobs/host/job-dispatcher.ts` `applyPartition` | S1.P13 |
| L010 (#1434) | medium | A message edit that failed to save is answered "Message not found" | `chats-messages.ops.ts` `updateMessage` | S1.P12 |
| L011 (#1204) | medium | Pictures used by a character with an unreadable vault are judged unused | `lib/files/get-file-associations.ts` `getFileAssociations` | S1.P2 |
| L012 (#1172) | medium | A memory digest is deleted because its surviving members could not be read | `lib/memory/retire.ts` `digestsWithLivingMember` | S1.P3 |
| L013 (#1435) | medium | A document delete that failed in a database store is reported and announced as done | `doc-mount-file-links.repository.ts` `deleteWithGC`; `database-store.ts` `deleteDatabaseDocument` | S1.P12 |
| L014 (#1205) | medium | A failed read of a file's uses lets the file be deleted as unused | `lib/files/get-file-associations.ts` `getFileAssociations` | S1.P2 |
| L015 (#1351) | medium | Edits to a row that cannot be read or no longer validates are lost, and often reported as saved | `base.repository.ts` `_update`; `store-backed.repository.ts` `update`, `_update` | S1.P11 |
| L016 (#1572) | medium | An unreadable store row gives a project or group a second, empty official store | `lib/mount-index/ensure-official-store.ts` `ensureOfficialStore` | S1.P4 |
| L017 (#1573) | medium | A failed character read lets an archived character's bundle be deleted without force | `server/routes/v1/files/[id]/actions/delete.ts` | S1.P4 |
| L018 (#1224) | medium | A failed settings read makes the log cleanup delete LLM logs older than 30 days | `lib/instance-settings/index.ts` `getInstanceSettings`; `lib/background-jobs/scheduled-cleanup.ts` | S1.P5 |
| L019 (#1225) | medium | The plugin settings form opens on defaults when the saved settings cannot be read | `server/routes/v1/plugins/[name]/route.ts` `handleGetConfig` | S1.P5 |
| L020 (#1226) | medium | An unreadable stale-chat window falls back to 30 days, and the sweep deletes pictures by it | `lib/background-jobs/maintenance/retention-constants.ts` `resolveStaleChatDays` | S1.P5 |
| L021 (#1409) | medium | Wardrobe rollback treats items from a wardrobe it could not read as deleted | `lib/wardrobe/history/rollback.ts` `rollbackWardrobe`, `filterStaleItems` | S1.P17 |
| L022 (#1374) | low | A failed read of an aesthetic or depiction guidelines is taken for none | `lib/image-gen/aesthetic.ts` `readStoreFileInternal` | S1.P16 |
| L023 (#1206) | low | Deleting a stored file counts a message as cleaned when its update failed | `lib/files/dissociate-stored-file.ts` `dissociateStoredFile` | S1.P2 |
| L024 (#1574) | low | A failed read during a scan deletes folder rows that still hold uploads | `lib/mount-index/scanner.ts` `pruneFolderRowsWithoutDirectory` | S1.P4 |
| L025 (#1375) | low | Force-deleting an inventory archetype can leave its objects empty or orphaned after a failed read | `lib/inventory/item-mutations.ts` `detachAll` | S1.P16 |
| L026 | low | A help page that cannot be read during a sync is deleted from the help index | `lib/help/help-doc-sync.ts` `syncHelpDocs`, `findMarkdownFiles` | S1.P6 (#1534) |
| L027 | low | A history sweep that cannot read its rubric files entries without it and moves on | `lib/history/store.ts` `readHistoryDocument` | S1.P6 (#1535) |
| L028 | low | A failed read of the help index is taken as empty, so the sync finishes without its retry | `lib/help/help-doc-sync.ts` `syncHelpDocs` | S1.P6 (#1536) |
| L029 (#1173) | low | The keystone limit is passed when its count cannot be read | `memories.repository.ts` `countKeystones` | S1.P3 |
| L030 (#1410) | low | One failed read of characters renames every character vault to its retired name | `lib/mount-index/reconcile-store-names.ts` `reconcileStoreNames` | S1.P4; fixed by S1.P10 |
| L031 (#1227) | low | When the General store's id cannot be read, general state and the default aesthetic are shown as empty | `lib/mount-index/general-state.ts`; `server/routes/v1/system/image-aesthetics/route.ts` | S1.P5 |
| L032 (#1575) | low | The one-time repair of projects' roleplay template links is marked done though some projects were not looked at | `lib/startup/rekey-project-roleplay-template-pointers.ts` | S1.P4 |

L001 and L012 need no fault: an invalid row is enough. L011 needs only a vault that cannot be read. Most of the others need one read to fail between reads that succeed. That is rare in the server process and less rare in the job child, which reads beside the server's writes and can meet a lock.

### Further candidates, unverified

Seen in the same files, not traced a second time. Each is looked at in the phase named, and gets an issue if its test fails.

| Site | What may happen | Where |
|---|---|---|
| `server/routes/v1/api-keys/route.ts`, the import action's `getApiKeys` | a failed read stores every key twice (unverified) | S5.P4, whose import reads with `getApiKeysOrThrow` |
| `server/routes/v1/projects/[id]/actions/project-crud.ts`, `findByProjectId` before the delete | chats keep the id of a deleted project | L209, S11.P3 |
| `memory-regenerate-chat.ts`, an empty transcript | memories wiped and no rebuild queued (reproduced and fixed with L001) | S1.P3 |
| `memory-regenerate-chat.ts`, a transcript with some invalid lines | the memories of the skipped lines are wiped and not written again (unverified; found by S1.P3) | S1.P25 |
| `lib/cascade-delete.ts`, `countByCharacterId` | a failed count skips the memories, then the character goes | L213, S11.P4 |
| `lib/mount-index/folder-paths.ts` `folderHasContents` | a full folder's row is deleted as empty (unverified) | S1.P24 for the failed read; S8.P27 keeps the case on both kinds of store |
| `chats.repository.ts` `ensureMessagesCollectionInitialized` | a swallowed failure makes a transcript read as empty (unverified) | S1.P25 |
| `lib/database/text-compression.ts` `blobToText` | a corrupt payload is answered as text, and a later save stores it (unverified) | S3.P10 (its strict decode); §5.3 says what the caller sees |
| `background-jobs.repository.ts` `claimNextJob` | a job this build cannot parse is claimed, and the queue reads as empty (unverified) | S4.P11 |
| `tags.repository.ts` `findOrCreateByName` | a lost race is an error, not the winning row (unverified) | S1.P27 |
| `help-doc-chunks.repository.ts` `replaceForDoc` | deletes before it inserts, in no transaction (unverified) | S3.P15 |
| `chats.repository.ts` `setTurnMode` | moves `updatedAt` against its own rule (unverified) | S7.P18 |
| `chats.update(id, {})` in the message routes and `regenerate-swipe.service.ts` | meant to move `updatedAt`, does not (unverified) | S7.P16, where an empty patch is refused |
| `lib/embedding/reapply-profile.ts` | a vector made meanwhile is overwritten (unverified) | S3.P4 |
| `store-file.ts` `storeMountFile`, a blob's `mtime` | answers the present time, not the link's (confirmed and fixed) | S8.P3 |
| `moveLink`, `addLinkAt` | the folder is stored in the casing typed (unverified) | S8.P21 |
| `lib/console-engine/engine.ts` and the help chat's `orchestrator.service.ts`, `getMessages` | a failed transcript read sends the model an empty history (unverified; found by S12) | S1.P25 |

## 5. Design

### 5.1 The errors

New file `lib/database/repository-errors.ts` (data layer, no imports, so the web and the domain error classes can use it):

```ts
/** Something is there, or may be there, and could not be read. Never "absent". */
export abstract class UnreadableError extends Error {
  readonly unreadable = true as const;
  abstract readonly code: string;
}

/** The read itself failed: locked, damaged or unopened database. */
export class RepositoryReadError extends UnreadableError {
  readonly code = 'READ_FAILED';
  constructor(readonly collection: string, readonly operation: string, options: { cause: unknown });
}

/** The row is there and does not fit its schema. */
export class InvalidRowError extends UnreadableError {
  readonly code = 'INVALID_ROW';
  constructor(readonly collection: string, readonly id: string | null, readonly issues: string[]);
}

/** A dedicated database that is degraded or was never opened. */
export class DatabaseUnavailableError extends Error { readonly code = 'DATABASE_UNAVAILABLE'; }

/** True for any of the above, whichever copy of the module made it. */
export function isUnreadableError(error: unknown): error is UnreadableError;
```

- `isUnreadableError` tests the `unreadable` property and not the class. The development server can evaluate a module twice.
- `issues` holds field paths and messages, never stored values, because it is logged.
- `CharacterVaultUnavailableError`, `ProjectStoreUnavailableError` and `GroupStoreUnavailableError` extend `UnreadableError` and keep their names, fields and 503 answers.
- `InvalidSettingError` (`lib/instance-settings/errors.ts`, data) extends it with the settings key.
- The error for a stored column that does not decode is one class, `UnreadableColumnError`. S3.P10 defines it, it extends `UnreadableError` with the code `INVALID_ROW`, and S2.P5 imports it.
- `requireMountIndexDb` and `requireLLMLogsDb` throw `DatabaseUnavailableError` with today's messages.

### 5.2 What `safeQuery` does with an error

`classifyDatabaseError(error)` joins `isUniqueConstraintError` in `lib/database/sqlite-errors.ts`:

| Class | What it holds | `safeQuery` |
|---|---|---|
| `environment` | `SQLITE_BUSY`, `LOCKED`, `IOERR`, `CORRUPT`, `NOTADB`, `CANTOPEN`, `FULL`, `PROTOCOL`, `NOMEM`, `INTERRUPT`, `SCHEMA` and their extended codes; `DatabaseUnavailableError`; "no such table" | a read throws `RepositoryReadError` with the cause |
| `constraint` | `SQLITE_CONSTRAINT_*` | always rethrown as it is |
| `programming` | other `SQLITE_ERROR`, `SQLITE_MISUSE`, `SQLITE_RANGE`, `SQLITE_READONLY`, bind errors, `QueryTranslationError`, a plain `TypeError` | always rethrown as it is, logged with `programmingError: true` |
| `null` | anything else, such as a domain refusal | always rethrown as it is |

- Only an `environment` error may ever become a fallback, and only while fallbacks still exist.
- An error that is already an `UnreadableError` passes through untouched and is not logged again. Today 185 `safeQuery` calls wrap a base helper that is already guarded (syntax-tree count), and a failure there is logged twice.
- Writes are never wrapped. `isUniqueConstraintError` and every `instanceof` on a write's refusal go on working.
- S3.P3 owns `isUniqueConstraintError` and lands first. It narrows it to `SQLITE_CONSTRAINT_UNIQUE` and `SQLITE_CONSTRAINT_PRIMARYKEY`, adds `isConstraintError`, and moves the overwriting import's two callers to that. `classifyDatabaseError` uses `isConstraintError` for its `constraint` class and changes neither function.
- "No such table" stays an environment error for good. The LLM-logs tables are still made on first use, and a table missing from the main database after S3.P9 means a damaged database, not a wrong query.

### 5.3 Reads

After the last phase the base has one set of finders:

| Method | Absent | Read failed | Row does not validate |
|---|---|---|---|
| `findById`, `findOneByFilter` | null | throws `RepositoryReadError` | throws `InvalidRowError` |
| `findAll`, `findByFilter`, `findByIds` | `[]` | throws | left out; one warning per read with the count and up to 20 ids |
| `count`, `exists` | 0, false | throws | counted: these read beneath validation |
| `findExistingIds` | not in the set | throws (today null) | in the set |
| `readEvery…` (§5.5) | empty | throws | reported in `skipped` |

`validate` stays for payloads and keeps throwing a `ZodError`. Stored rows go through a new `validateStored(row)`, which throws `InvalidRowError`.

The old collection keeps its lenient decode of a JSON or compressed column. A repository gets the strict decode when it moves onto its table (S3.P19 to S3.P22). From then on an `UnreadableColumnError` counts as a row that does not validate: a single-row read throws it, and a list leaves the row out and names it.

While the flip is under way, a protected `readFailure: 'throw' | 'fallback'` on `AbstractBaseRepository` says which side a repository is on. It starts as `'fallback'`. S1.P28 deletes it.

### 5.4 The one way to opt out: `readOr`

`lib/database/repositories/read-or.ts` (data layer):

```ts
/**
 * A read whose failure this caller may show as `fallback`. For a listing or a
 * decoration only: never where the answer feeds a write, a delete or a decision.
 */
export async function readOr<T>(fallback: T, read: () => Promise<T>, why: string): Promise<T>;
```

- It catches only what `isUnreadableError` accepts. A programming error and a domain refusal pass.
- It logs one warning with `why`.
- It does not reach across calls. There is no ambient scope, so the choice is visible where it is made.

The gate, `__tests__/unit/lib/database/read-or-chokepoint.test.ts`, parses the source and fails on:

- a `readOr` whose `why` is not a string literal of at least three words;
- a `readOr` whose callback calls a repository method that `classifyRepositoryMethod` calls a write;
- a `readOr` under `lib/background-jobs/`, `lib/memory/`, `lib/backup/`, `lib/export/`, `lib/import/`, `lib/startup/`, `lib/instance-settings/` or `migrations/`, unless the file is on the test's allowlist with a reason. S14.P14 adds two entries: the label of an API key, and the file count on a project's record;
- a file whose count is above its entry in `architecture/read-or.json`. A new call edits that file, so it shows in the diff. A stale entry fails too.

Which calls may opt out: a count or name beside a list row, one card of a page that has others, a debug or report line, and an optional section of a prompt whose absence cannot mislead a character about who is present or what is private.

### 5.5 Every row, and what was skipped

`lib/database/repositories/every-row.ts` (data layer) holds the types. The methods sit on the repositories.

```ts
export interface SkippedRow {
  id: string | null;
  reason: 'invalid' | 'store-unreadable';
  issues: string[];
}
export interface EveryRow<T> { rows: T[]; skipped: SkippedRow[] }
```

| Method | Where | Note |
|---|---|---|
| `readEvery()` | `AbstractBaseRepository` | the table; throws on a failed read |
| `readEveryRaw()` | `AbstractStoreBackedRepository` | slim rows, no store read |
| `readEvery()` | `AbstractStoreBackedRepository` | hydrated; a row whose store cannot be read is in `skipped` |
| `readEveryEvent(chatId)` | `ChatsRepository` | a transcript, messages and system events |
| `readEveryOfCharacter(characterId)` | `MemoriesRepository` | |
| `readEveryApiKey()` | `ConnectionProfilesRepository` | |

The prefix `read` is already classified as a read, so the child proxy and the dry scope need nothing. The ledger repositories' `findAll({ onSkipped })` (disguises, held mail) answers the same shape, and `onSkipped` goes. S14.P13 uses these for the backup and S14.P14 for the export. S13.P28 makes `readEvery()` the only way to read every row of a large table. S13.P14's row walker may go beneath them; the shape stays.

### 5.6 Writes

- `safeWrite(operation, message, context)` in `safe-query.ts` logs and rethrows. It has no fallback parameter. Write methods use it.
- `withRawDb` loses its fallback and its mode at the end. It becomes `withRawDb(fn, message, context)`: the connection and the result, or a throw.
- A delete answers true, or the count, for what went, and false or 0 for "it was not there". Failure throws.
- Work after a commit is not part of the write's answer. `deleteMessagesByIds` answers the number removed once its transaction has committed. If the counters after it fail, that is logged as an error and the transcript change is still announced. S13.P3 counts in SQL, and S7.P13 makes the two one act.
- `_update` reads the stored row without validating it (`readForUpdate(id)`, protected; the roleplay repository overrides it to decode its delimiters). It merges the patch and validates the result.
  - No row: null, as today.
  - The read failed: `RepositoryReadError`.
  - The merged row is valid: written, even if the stored row was not. A patch that repairs the bad field now lands.
  - Still invalid because of a field the patch did not name: `InvalidRowError`, and nothing is written.
  - Invalid because of the patch: the `ZodError` of today.
- The rule in one sentence: the stored row is read unvalidated, and the merged row must be valid. S2 keeps it. S2.P4 changes only which columns `_update` writes, and S2.P5's `mutate` reads through `readForUpdate` and throws only when the merged row is not valid.

**The writes that may fail quietly** are a column of one table, not a list of their own. S4.P7 creates the table in `lib/repositories/method-classification.ts` with the fact "travels at once": the job child sends the write to the parent as it is made, outside the batch. S1.P13 adds the fact "may fail quietly".

The table is `SPECIAL_WRITES` in `lib/repositories/method-classification.ts`. S4.P7 creates it with the first fact, and S1.P13 adds the second.

| Method | Travels at once (S4.P7) | May fail quietly (S1.P13) |
|---|---|---|
| `chats.addCallUsage` | yes | yes |
| `chats.addEstimatedCost` | yes | yes |
| `chats.incrementModerationRefusalCount` | yes | yes |
| `connections.incrementUsage` | yes | yes |
| `connections.recordApiKeyUsage` | yes | yes |
| `memories.updateAccessTimeBulk` | no | yes |
| `wardrobeHistory.settle` | no | yes |
| `avatarTimeline.record` | no | yes |
| `llmLogs.create` | yes | no: a restore counts each row it could not write, and the logging service has its own catch |
| `embeddingStatus.markAsFailed` | yes | no |

All of them throw like any other write. The caller of a write that may fail quietly says so through `bestEffortWrite(write, why)` in `lib/database/repositories/best-effort-write.ts`. The applier reads the same table when it replays a batch:

- a write that travels at once is not in the batch. If the parent cannot apply it, that is logged as an error, and the job is not failed for it;
- a write in the batch that may fail quietly and fails is logged and the batch goes on, but only after `db.inTransaction` says that the transaction is still open. If SQLite has rolled it back, the applier throws;
- any other write that fails rolls the partition back and fails the job, as a throw does today.

`disguiseTimeline.record` may not fail quietly. A lost row there shows a character's real name.

### 5.7 Instance settings

In `lib/instance-settings/index.ts`:

- `readSetting` throws `RepositoryReadError`. `readSettingOrThrow` and `getGeneralMountPointIdOrThrow` fold into the plain names.
- `readJsonSetting` answers the defaults only when the key was never written. A stored value that does not parse or validate throws `InvalidSettingError`.
- `getInstanceSettings(options?: { require?: readonly InstanceSettingsField[] })` throws on a failed read. A preference whose stored value is damaged reads as its default, with a warning, unless it is named in `require`; then it throws. One damaged preference must not stop every turn, and a sweep that deletes by a preference must not run on its default.
- `readSettingForEdit(key)` serves the settings cards. It throws on a failed read. For a damaged value it calls the repair function of S2.P1's patch door, which keeps the fields that validate and takes defaults for the rest. So a card shows what a save would keep, and there is one repair. Without it a damaged setting could not be opened to be mended.
- A reader that may go on with defaults uses `readOr(DEFAULTS, getX, 'why')`. There are no `…OrDefault` names.

### 5.8 Reach and tiers

In `lib/mount-index/tiered-mount-pool.ts` and `reach.ts` (domain):

```ts
export interface UnreadTier {
  tier: 'character' | 'participant' | 'group' | 'project' | 'general';
  /** The character, group or project whose stores could not be listed. */
  ownerId: string | null;
  error: string;
}
export interface TierMounts { mountPointIds: string[]; unread: UnreadTier[] }
```

- `resolveProjectMountPointIds`, `resolveGroupMountPointIdsForCharacter` and `resolveMountPointIdsForGroup` answer `TierMounts`. `resolveGroupMountsForCharacter` answers its groups with `unread`.
- `TieredMountPool` and the cast pool carry `unread`.
- `requireWholeReach(pool, act)` throws `ReachUnreadableError` (an `UnreadableError`) when anything is unread. A writer that picks a tier, a reader that shadows one tier with another, and a rewrite of a whole set call it, or hold what they could not judge.
- `readTiers` (`item-tiers.ts`) takes the unread tiers of its spec and joins them with the mounts it could not read. `heldForUnreadTiers` and the title lint then work in the case they were written for.
- A search or listing goes on with what it has and passes `unread` on. What a document tool says to the reader is S10.P13's.

The gate extends `reach-chokepoint.test.ts`: each of the 27 files outside `lib/mount-index/` that calls a resolver must use `unread` or `requireWholeReach`, or be on a list with a reason.

### 5.9 The API

`handleRouteError` gets two arms, above the last one:

| Error | Answer | Code |
|---|---|---|
| `RepositoryReadError`, `ReachUnreadableError`, `DatabaseUnavailableError` | 503, "could not be read; try again", in the house voice | `READ_FAILED` |
| `InvalidRowError`, `InvalidSettingError` | 500, "is stored but damaged", in the house voice, with the table and id in `details` | `INVALID_ROW` |

Neither answer carries the driver's message. S5.P8 folds both into its one map, and S5's sweeps remove the route-level catches that hide them; until then a route with its own catch answers its own 500. The document acts follow the same rule (S10.P15): 503 `READ_FAILED` when a read failed, and a 500 with a code only for content that is damaged. The web app needs no change: a failed query already draws an error.

### 5.10 The ratchet

`architecture/repository-failures.json` and `__tests__/unit/architecture/repository-failures.test.ts`. The test reads the syntax tree and counts, per file:

- fallback arguments of `safeQuery` and `withRawDb`, reads and writes apart;
- catch clauses in `lib/database/repositories/` that do not throw;
- names ending in `OrThrow`, and calls to them;
- uses of `withStrictRepositoryFailures` and `withRepositoryFallbacks`;
- outside the layer, `.catch(() => <literal>)` on a repository call.

A count above the baseline fails, and so does one below it, so the baseline is lowered in the change that earns it. The test has planted cases for each rule, and one with the pattern inside a comment. A directory listed under `swept` must have none of the last kind.

### 5.11 What is deleted

`strict-failures.ts` with both its functions and its `AsyncLocalStorage`; the 21 `…OrThrow` names in the repository files, `getGeneralMountPointIdOrThrow` and `classifyMountOrThrow`; `readFailure`; the fallback overload of `safeQuery` in both places; the fallback and mode of `withRawDb`; `findByDefaultImageId(s)` and `findByAvatarOverrideImageId(s)`; `onSkipped`; `readOrNull` in the Almanack's `phase6-wire-records.ts`, which becomes `readOr(null, …)`.

### 5.12 The five questions

1. **What can change while this runs?** A strict read is as stale as a soft one. S2's conditional writes (S2.P5) answer that. The per-chat regenerate job asks for the row's id and the row itself; a chat deleted between the two is absent in both senses, and its memories are orphans either way.
2. **What if a step fails?** That is the subject. The other side: a failure that used to be hidden now stops something. A turn or job that fails can be run again. Jobs with one attempt go to DEAD and show in the queue. An autonomous turn's failure is a pause that can be resumed.
3. **Who else writes or reads this?** The rule sits in the base class, so the UI, tools, jobs, imports and restores all get it. The child's overlays match on method names, and the plain name is the one they know.
4. **Where else does this run?** In the child, a buffered write returns nothing. `deleteDatabaseDocument` treats only an explicit null file id as "it was not there". On old data an invalid row now shows itself; the list stays up and the row is named.
5. **Zero, two, many, huge, slow?** An empty table is still `[]`. The warning for skipped rows is one line per read with at most 20 ids. `readEvery` holds a whole table in memory, as `findAll` does.

## 6. Phases

Every phase leaves the tree green: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, the unit and integration suites. Every phase adds to `docs/CHANGELOG.md`. The failing test comes first. "Rules" means a file under `docs/developer/rules/`. Flags: **B** a fix a person could notice; **W** a change under `web/`; **n** neutral, edits no existing test; **!** a high-risk diff, for which the run stops. No phase has a migration, adds a table, touches a plugin or changes the CLI. None adds a step to `lib/backup/restore/restore.ts`; S1.P23 may change a read there where it stands, and the order of the restore stays as it is. S1.P13, S1.P17 and S1.P25 end with a pass on the scratch instance (§7). That pass may be deferred: it goes under "Waiting on the owner" in the runbook and the queue carries on.

### 6.1 Fixes that need nothing built

**S1.P1 — The strict reads that exist are strict.** Flags: B. Closes L002. Size medium, risk medium. Needs nothing.
- `queryJoined` throws; the soft finders around it keep their own fallback, so only the strict one changes.
- `withRawDb` rethrows an unopened database in `'rethrow'` mode and inside the strict scope.
- The hand-written read catches in `doc-mount-blobs`, `doc-mount-link-meta` and `doc-mount-link-aliases` become `safeQuery` with the same fallback, so the strict scope reaches them. `llmLogs.hasProfileAttributionColumns` likewise.
- Private findings: see .claude/plans/.
- Test first: `__tests__/unit/lib/database/repositories/strict-means-strict-real-sqlite.test.ts`. On a real in-memory database it calls every public `…OrThrow` with the table dropped and again with the database unopened, and asserts that each rejects. It repeats this for the three repositories' reads inside `withStrictRepositoryFailures`.
- S14.P14 relies on the third point, since an export runs in the strict scope.
- Edited test: the case in `dedicated-db-repository.test.ts` that pins the fallback in `'rethrow'` mode.
- Gate: the new test finds the methods by name, so a new `…OrThrow` is covered.
- Docs: Rules `data-and-jobs.md` (Repositories).

**S1.P2 — Who uses a picture is asked of the row.** Flags: B. Closes L008, L011, L014, L023. Size medium, risk medium. Needs S1.P1.
- New `characters.findPictureUsers(linkIds)`, the one method that answers which characters use a picture. It takes many ids and answers `{ linkId, characterId, name }` for each use, from one raw query over `id`, `name`, `defaultImageId` and `avatarOverrides`. No vault, no row validation, throws on failure. An override list that does not parse throws and names the character, because the picture may be in it: the picture stays and the damaged row is known. From S1.P9 that is an `InvalidRowError`.
- `getFileAssociations`, `isCharacterReferenced`, `dissociateCharacters` and both lookups in `lib/cascade-delete.ts` use it. The four finders by image id go. S11.P1, which replaces those two lookups with `findPicturesOnlyIn`, and S13.P4 call this method and add none of their own.
- `getFileAssociations` drops its per-chat catch and reads subjects, chats and transcripts strictly, using the strict scope until S1.P28. S6.P3 then replaces the part about messages with `chats.findAttachmentUses` and owns what counts as a use. It keeps this phase's character lookup and its tests of a failed read.
- `skipReason` in the sweep asks for the album summary through a new `readPhotoLinkSummaryBySha256` that throws. `getPhotoLinkSummaryBySha256` stays as a soft wrapper around it for the display callers, until S1.P19 turns those into `readOr`. A picture that cannot be judged is kept and the sweep goes on.
- `dissociateStoredFile` counts a message only when `updateMessage` answered a row.
- Test first: `get-file-associations.test.ts` (a character with an unreadable vault is a user; a failed character, subject or transcript read rejects; an override list that does not parse rejects and names the character); `delete-stored-file.test.ts` (that character's portrait answers `in-use`; a failed read deletes nothing); `collapse-stale-chat-assets.test.ts` (both cases keep the picture); `dissociate-stored-file.test.ts` (a null from `updateMessage` is not counted).
- Docs: Rules `concierge-and-images.md`, `document-stores.md`.

**S1.P3 — Memories are not wiped or passed on a doubt.** Flags: B. Closes L001, L012, L029. Size small, risk medium. Needs nothing.
- `handleMemoryRegenerateAll` takes its orphans from `findDistinctChatIds` less `chats.findExistingIds`. A null answer fails the job. A chat that exists and does not validate is logged and left alone.
- `handleMemoryRegenerateChat` asks `findExistingIds` when `findById` is null. Not there: wipe, as today. There, or unknown: throw before anything is removed. The transcript is read in the strict scope, and an empty one for a chat whose `messageCount` is above zero throws too.
- `digestsWithLivingMember` reads its members through `resolveRows`, which is raw and throws. `findDigestsContainingMembers` loses its fallback.
- `countKeystones` loses its fallback. Both callers let it throw.
- S4.P12 later makes a second press replace the first one's jobs. It keeps the check here, which comes before anything is removed.
- Test first: new `__tests__/unit/lib/background-jobs/memory-regenerate-unreadable-chat.test.ts` (invalid row, failed read and truly absent chat; only the last retires); `retire-memories-unlink.test.ts` (a digest with one invalid living member stays); `memories-repository-reads-real-sqlite.test.ts` (`countKeystones` rejects on a broken table).
- Docs: Rules `memory.md`.

**S1.P4 — Stores, names and owners.** Flags: B. Closes L016, L017, L024, L030, L032. Size medium, risk medium. Needs S1.P1.
- `ensureOfficialStore` asks `docMountPoints.findExistingIds` about the pointer. Present, valid or not: keep it. Unknown: throw. Its adoption lookups read the owner's links strictly, and an invalid store among them stops the adoption.
- New `characters.findArchiveHolder(archiveFileId)`: raw, id and name, throws. The bundle delete route uses it.
- `reconcileStoreNames` reads stores with `findAllOrThrow` and owners with a raw projection of the columns `VaultOwnerRow` names. A failed read skips the pass and logs why. An owner that does not validate still owns its vault.
- `pruneFolderRowsWithoutDirectory` reads links and folders strictly. A failed read prunes nothing and does not fail the scan.
- `rekeyProjectRoleplayTemplatePointers` lists projects with `findAllRawOrThrow` and hydrates each by id. Any project it could not read counts as an error, so the map is kept for the next start.
- Test first: `ensure-store-raw-fk.test.ts` (failed pointer read and invalid store row: no store made or adopted); `__tests__/unit/server/routes/v1/files/[id]/actions/delete.test.ts` (failed read and invalid holder: refused); `reconcile-store-names.test.ts` (failed read: no rename; invalid owner row: its vault keeps its name); `scanner-safety.test.ts` (failed link read: no folder row deleted); new `__tests__/unit/lib/startup/rekey-project-roleplay-template-pointers.test.ts` (an unreadable project keeps the map).
- Docs: Rules `document-stores.md`, `characters.md`.

**S1.P5 — Settings that decide something.** Flags: B. Closes L018, L019, L020, L031. Size small, risk low. Needs nothing.
- Strict twins for this phase only, folded in by S1.P14 and S1.P15: `getInstanceSettingsOrThrow({ require })` and `getDataRetentionSettingsOrThrow()`. Both throw on a failed read and on a damaged value.
- `runScheduledCleanup` and `handleLLMLogCleanup` use the first with `require: ['llmLoggingSettings']`. The handler no longer trusts a number in a scheduled job's payload over the setting it reads. `resolveStaleChatDays` uses the second and loses its catch. A sweep that cannot read its window does nothing and logs an error.
- `readGeneralStateTier`, `readGeneralStateUnreadable` and both verbs of the image-aesthetics route use `getGeneralMountPointIdOrThrow`. The tier answers `readable: false`; the route answers an error.
- `pluginConfigs.findByPlugin` throws. Its five callers are read: the plugin route and the two in `lib/import/` let it throw, `web-capabilities.ts` and the Almanack keep their local catch.
- Test first: new `__tests__/unit/background-jobs/scheduled-cleanup-unreadable-settings.test.ts` (failed read and damaged value: no job, nothing deleted); `data-retention.test.ts` (`resolveStaleChatDays` rejects); `general-state.test.ts` (failed pointer read: `readable: false`, and `readGeneralStateUnreadable` rejects); `aesthetic-get-read-failure.test.ts` (failed pointer read is an error); new `__tests__/unit/server/routes/v1/plugins/config-read-failure.test.ts`.
- Docs: Rules `data-and-jobs.md`.

**S1.P6 — Help pages and history files.** Flags: B. Closes L026, L027, L028. Size small, risk low. Needs nothing.
- `syncHelpDocs` puts a page whose read fails into `pathsOnDisk`, so it is not pruned. A blank page still is, as today. `findMarkdownFiles` handles each entry by itself and reports directories it could not list; with any, nothing is pruned.
- `HelpDocsRepository.findAll` throws. `reconcileHelpDocs` then rejects and `reconcilePromise` is cleared, as its test already claims.
- `readHistoryDocument` answers null only for "not there" and throws otherwise. A sweep that cannot read its rubric or its standing facts fails before it drafts, and its cursors stay. A proposal is not drafted from a file that could not be read. `resolveStandingFacts` keeps its own rule and leaves the section out for that history, with a warning. This phase owns the difference between a failed read and an absent file; S10.P12 only moves `readHistoryDocument` onto `lookAtDocument`.
- Test first: `help-doc-sync.test.ts` (unreadable page: row kept; one bad `stat`: siblings kept; a repository whose real query fails: the next call retries); `history-sweep-run.test.ts` (unreadable rubric: rejects, no entry, cursors unmoved).
- Docs: none beyond the changelog.

**S1.P7 — A scene close says which histories it could not file.** Flags: B W. Closes L007. Size medium, risk low. Needs nothing.
- `FileCloseResult` gains `failed: Array<{ scope, name, reason }>`. The close is kept, as today.
- The filing loop becomes `fileCloseEntries(close, scopes)` in `lib/scene-close/service.ts`. A new action, `POST /api/v1/chats/[id]?action=scene-close-refile` with `{ sceneCloseId }`, files the scopes of the stored `record` that have no `historyFilings` row for that close. Asking twice files once.
- The dialog names the histories that failed and offers **Try again**. The Librarian's announcement names only what was filed, which it already does.
- Test first: new `__tests__/unit/lib/scene-close/scene-close-failed-entry.test.ts` (one store refuses: `failed` names it; refile writes only that one; a second refile writes nothing). Web: `scene-close.spec.ts` (the failure is shown and retried).
- Docs: `help/scene-closing.md`; `API.md` through `npm run generate:api-reference`.

**S1.P8 — A failed read is not kept, and does not undress a disguise.** Flags: B. Closes L003, L004. Size small, risk medium. Needs nothing.
- `docMountChunks.findAllWithEmbeddingsByMountPointIds` throws. `getChunksForMountPoints` caches nothing on a throw. Semantic search over the other stores goes on and logs the one it lost.
- `loadDisguiseLedger` throws. This phase owns that; S10.P23 builds the branded name on it. `loadOutwardCast` throws when the ledger or the cast cannot be read. The three functions in `vault-privacy.ts` lose the catches that answered "no disguise". The 16 calls in 10 files are read; none may answer an empty ledger.
- What a person sees: the turn fails and can be sent again; an extraction job is retried.
- Test first: `mount-chunk-cache.test.ts` (a failed load rejects, and the next one reads again); new `__tests__/unit/lib/disguises/ledger-unreadable.test.ts` (the loader, the cast and speaker names reject, and no real name is returned).
- Gate: `__tests__/unit/lib/disguises/chokepoints.test.ts` refuses `EMPTY_DISGUISE_LEDGER` inside a catch.
- Docs: Rules `item-families.md` (disguises), `salon-turn.md`.

### 6.2 The foundation

**S1.P9 — One vocabulary for failure.** Flags: B. Closes nothing in the ledger. Size medium, risk medium. Needs S1.P1, S3.P3, S17.P11.
- `repository-errors.ts`, `classifyDatabaseError` beside S3.P3's two predicates, `readOr`, `safeWrite`, `validateStored`, `readFailure` (all on `'fallback'`), and the two arms of `handleRouteError`.
- A programming error is rethrown from now on, fallback or not. Any call this uncovers is fixed here.
- `__tests__/helpers/sqlite-fault.ts`, which S17.P11 writes as §7 describes, gains makers for the error classes of §5.1. Suites that mock a bare `new Error('database is locked')` use it.
- Test first: new `safe-query-classification.test.ts` (a filter on a missing column rejects through a fallback; `SQLITE_BUSY` becomes `RepositoryReadError`; a constraint error keeps its code; a NOT NULL and a foreign-key failure are rethrown as they are; a nested error is logged once); a middleware test for the two arms.
- Gate: the ratchet (§5.10) with today's counts, and `read-or-chokepoint.test.ts`.
- Docs: Rules `data-and-jobs.md`, `api-and-security.md`, `fault-classes.md` (question 2), `docs/developer/DATABASE_ABSTRACTION.md`, `docs/developer/TESTING_GUIDE.md`.

**S1.P10 — Every row, and what was skipped.** Flags: none. Closes nothing. Size small, risk low. Needs S1.P9.
- §5.5. Callers moved here: `handleMemoryRegenerateAll`, `embedding-refit.ts` (a corpus that could not be read whole is not fitted), `embedding-reindex.ts`, `reconcileStoreNames`, `pruneEmbeddingStatus`, `settle-legacy-file-references.ts`, and the two ledger repositories with their backup caller.
- S14.P13 and S14.P14 need this phase for the backup and the export, S11.P16 for the plan step of a delete, and S13.P28 to take `findAll` off the large tables.
- Test first: `every-row-real-sqlite.test.ts` (a valid row, an invalid row and a row with an unreadable store; a failed read rejects).
- Docs: Rules `data-and-jobs.md`.

**S1.P11 — An update that cannot be made says so.** Flags: B !. Closes L015. Size medium, risk high. Needs S1.P9.
- §5.6, `_update` in the base and `update` / `_update` in the store-backed base, with `addTag`, `removeTag` and the overrides that call them.
- The 56 outside calls that keep an update's result are read. A null there now means only that the row is gone.
- This phase lands before S2.P4, which changes only the columns written and keeps the rule that a repairing patch may land. S2.P5's `mutate` reads through `readForUpdate`.
- Test first: `base-repository-update-unreadable-real-sqlite.test.ts` (failed read rejects; a repairing patch lands; a patch to another field rejects with `InvalidRowError` and leaves the row's bytes alone; an absent row is null), run for a plain, a store-backed and a roleplay repository.
- Why high risk: every edit in the application goes through it.
- Docs: Rules `data-and-jobs.md`.

**S1.P12 — Message and store-file writes throw.** Flags: B. Closes L010, L013. Size medium, risk medium. Needs S1.P9.
- `updateMessage`, `deleteMessagesByIds`, `deleteWithGC`, `bindLinkGroup`, `clearLinkGroup`, `setLinkTimestamps`, `updateDescription`, `updateExtractedText`, `docMountChunks.delete` and `clearEmbeddingsByLinkId`, and the two sweeps of orphaned store rows.
- `deleteDatabaseDocument` emits and answers true only when a link went. An explicit null file id is "it was not there"; `undefined`, the child's answer, is a buffered delete.
- The 14 callers of `deleteWithGC` and the 20 calls of the two message writes outside the layer are read. The re-list in `archive-service.ts` stays as a check and its comment is corrected.
- The message routes answer 500 or 503 for a failed save and 404 only for a missing line. Re-attribution still retires memories before its write; S7.P14 changes the order.
- Test first: `chats-messages` on real SQLite (a trigger that aborts the update: `updateMessage` rejects); `server/routes/v1/messages/[id]` test (that failure is not a 404); `database-store` test (a failed delete rejects, no event, `deleteDocument` does not answer "deleted").
- Docs: Rules `document-stores.md`, `salon-turn.md`.

**S1.P13 — No write hides its failure, and a job sees it.** Flags: B !. Closes L009. Size medium, risk high. Needs S1.P11, S1.P12, S4.P7.
- The remaining write fallbacks go: background jobs, chat documents, chat informs, scene closes, usage and the chat row's column writers, connection usage, group members and links, help docs and chunks, histories and their children, log entries, memories, extraction cursors, terminal sessions, text rules, provider models, and `disguiseTimeline.record`.
- The "may fail quietly" fact on S4.P7's table, the row for `connections.recordApiKeyUsage` if S4.P7 did not make it, `bestEffortWrite`, and the applier's use of the table (§5.6). Every caller of a method that may fail quietly goes through the helper.
- `setEquippedOutfit` throws when its update answers null.
- S3.P18 later makes the applier one unit of work and keeps this rule.
- Test first: `job-dispatcher-apply.test.ts`, on a real database with a trigger that aborts one statement (`updateTierBulk` in a batch: the partition is rolled back and the job fails; `memories.updateAccessTimeBulk` in a batch: the rest commits; `addCallUsage`, which travels at once: its failure is logged and the job completes; an error that ends the transaction: nothing commits).
- Gate: the ratchet's write column is zero, and a test over `classifyRepositoryMethod` refuses a fallback in a method classified as a write.
- Why high risk: a turn that used to complete with one write missing now fails. The table must be right.
- Docs: Rules `data-and-jobs.md`, `docs/developer/BACKGROUND_JOBS_CHILD.md`.

**S1.P14 — Settings keys and store pointers throw.** Flags: B. Closes nothing further. Size medium, risk medium. Needs S1.P5, S1.P9, S2.P1.
- `readSetting`, `readJsonSetting`, `InvalidSettingError` and `readSettingForEdit` (§5.7; S1.P30 built the last one, and the nine routes read with it). The JSON-setting getters, the three store pointers, the state markers and the readers of the console-upload ledger.
- S2.P1 owns the write side: the patch door, the PUT of the nine routes built by `createInstanceSettingHandlers`, the memory settings writers, and the function that repairs a damaged value. This phase owns the readers. The GET of those routes and of the memory settings uses `readSettingForEdit`, which calls that function.
- The catches written for a throw that never came now run; each is read. Readers inside a turn that may use a default use `readOr`.
- Test first: a failed read of a JSON setting makes the settings route's GET an error and not the defaults; a damaged value opens with its good fields, the same ones a save keeps; a plain getter rejects on both.
- Docs: Rules `data-and-jobs.md`, `api-and-security.md`.

**S1.P15 — Preferences throw.** Flags: B. Closes nothing further. Size medium, risk medium. Needs S1.P14.
- `getInstanceSettings` throws on a failed read and takes `require`. Its 84 lines of callers are read. Moderation, retention, memory and budget readers name what they require. Display readers may use `readOr`.
- `getInstanceSettingsOrThrow` and `getDataRetentionSettingsOrThrow` go.
- Test first: a failed read of the preferences rejects and is not the defaults; a damaged `require`d field rejects; a damaged other field does not.
- Gate: `read-or-chokepoint.test.ts` refuses `readOr` around a call of `getInstanceSettings` that passes `require`, and the repository-failure ratchet counts catches in `lib/instance-settings/` that do not throw.
- Docs: Rules `data-and-jobs.md`.

**S1.P16 — Vault documents and blobs throw.** Flags: B. Closes L005, L006, L022, L025. Size large, risk medium. Needs S1.P9.
- `docMountDocuments` and `docMountBlobs` flip: every finder throws under its plain name, and `findByMountPointAndPathOrThrow` goes. About 110 outside calls are read. The plain names are the ones the child's overlay knows, so a job now gets a read that is both strict and sees its own writes.
- `readDatabaseDocument`, `readVaultFileStrict`, the store overlay's `readProperties` and `patchMetadata` become what their comments say.
- `scanMountItems` rejects on a failed folder read, so no projection runs. As a second guard, `projectVaultWardrobe` refuses to delete garment files when the scan it was given is empty and the folder is not.
- `detachAll` takes the archetype `deleteInventoryItem` already holds. A failed lookup of dependents refuses the delete.
- `readStoreFileInternal` throws on a failed read. A project aesthetic that cannot be read no longer falls through to the general one. The picture fails with a sentence; a job is retried.
- Private findings: see .claude/plans/.
- Test first: `wardrobe-folder-writes.test.ts` (failed folder read, then a create: rejects, every garment there); `store-backed` and character save tests (failed read of `properties.json`: the save rejects and the file is unchanged); `lib/image-gen/__tests__/aesthetic.test.ts` (failed project read rejects; the cases that pin "absent" are changed); `__tests__/unit/lib/inventory/item-mutations.test.ts` (failed archetype or dependents read: nothing baked, nothing deleted).
- Docs: Rules `characters.md`, `item-families.md`, `concierge-and-images.md`; `docs/developer/IMAGE_GENERATION.md` (it says every read fails soft); `help/image-aesthetics.md`.

**S1.P17 — Reach says what it could not read.** Flags: B. Closes L021. Size medium, risk medium. Needs S1.P14, S1.P16.
- §5.8. The four item pools pass `unread` through, and `createSharedTierLoader`'s catch goes.
- `rollbackWardrobe` keeps an item it cannot find while any tier is unread, as the Inventory does, and says so in its result.
- S10.P11 takes `unread` for what a character may see, and S10.P13 for what a tool says.
- Test first: `lib/wardrobe/__tests__/rollback.test.ts` (one unread tier: its garments stay on and are not called missing); `tiered-mount-pool.test.ts` (a failed membership, link or pointer read is in `unread`); a pool test for each item family.
- Gate: the extended `reach-chokepoint.test.ts`.
- Docs: Rules `document-stores.md`, `item-families.md`.

### 6.3 The sweeps

Six phases, one per area. Each reads every soft call in its directories, by the method in §1, and does one of three things: leaves it (a throw is right), wraps it in `readOr`, or rewrites a local catch that would now hide a decision. While the finders are still soft, `readOr` changes nothing, so these phases are neutral and edit no existing test. A decision site that turns out to be a bug gets its own issue and test.

All six are flags n, close nothing, and need S1.P9. S1.P17 comes before S1.P19, because it changes some of the same calls. The directory joins the ratchet's `swept` list at the end of its phase.

| Phase | Directories | Soft calls | Size | Risk | Take care with |
|---|---|---|---|---|---|
| **S1.P18** | `server/routes`, `lib/api` | 436 | large | low | almost none need a wrap: the middleware answers |
| **S1.P19** | `lib/mount-index`, `doc-edit`, `documents`, `file-storage`, `files`, `photos`, `scriptorium`, `chat-documents`, `image-gen`, `scenarios`, `state`, `groups`, `projects` | 412, less those S1.P16 did | large | medium | "is this path free", "is this folder empty" |
| **S1.P20** | `lib/chat`, `services`, `chat-files.ts`, `disguises`, `characters`, `post-office`, `storyteller`, `scene-close`, `dynamic-backgrounds` | 358 | large | medium | optional prompt sections; the turn must not end for a missing name |
| **S1.P21** | `lib/tools`, `research`, `pascal`, `console-engine`, `brahma-console`, `search-replace`, `system-tools`, `help-search.ts` | 304 | medium | low | a tool answers an error sentence, not "none found" |
| **S1.P22** | `lib/background-jobs`, `memory`, `embedding`, `history`, `startup`, `help`, `terminal`, `auth`, `migrations` | 307 | large | medium | jobs with one attempt; the applier's own reads; a start-up phase that now throws |
| **S1.P23** | `lib/import`, `export`, `backup`, `wardrobe`, `inventory`, `atlas`, `profiles`, `cascade-delete.ts`, `llm`, `themes`, `api-keys`, `settings`, `subprompts`, `plugins`, `database` | 359 | large | medium | the backup (S14.P13), the export (S14.P14) and the wipe (S11.P12) have their own phases; here they only lose catches those left |

Docs for each: none beyond the changelog.

### 6.4 The flips

Each sets `readFailure = 'throw'`, removes the fallbacks in those files, folds `…OrThrow` into the plain name, renames the mocks that used the old name, and lowers the ratchet.

**S1.P24 — Mount-index repositories.** Flags: B. Closes nothing in the ledger. Size medium, risk medium. Needs S1.P17 to S1.P23.
- File links, files, folders, chunks, points, link meta, aliases, and the project and group links. `classifyMountOrThrow` folds into `classifyMount`.
- With the mount index away, a page of stores answers an error. Lists elsewhere that only decorate with a store's name go on.
- Private findings: see .claude/plans/.
- Test first: `strict-means-strict-real-sqlite.test.ts` is widened from the `…OrThrow` names to every read of these repositories; it fails before the flip. Also `folderHasContents` on a failed read; S8.P27 keeps that case when folders move into the volumes.
- Docs: Rules `document-stores.md`.

**S1.P25 — Chats, messages and what hangs on a chat.** Flags: B !. Closes nothing in the ledger. Size medium, risk high. Needs S1.P20 to S1.P23.
- `ChatsRepository` and its ops, chat documents, informs, annotations, conversation chunks, storyteller rounds, terminal sessions. `ensureMessagesCollectionInitialized` throws.
- `getMessages` skips an invalid line and names it in one warning; it throws on a failed read.
- `handleMemoryRegenerateChat` learns from its transcript read which lines were skipped, not only from the log. While there are any, it either fails before the wipe or spares the memories of those lines. S1.P3 closed only the transcript in which no line reads. The change updates `help/memory-regenerate.md`, which tells the user of the loss, and the open case in Rules `memory.md`.
- Test first: the widened strict test for these repositories; a turn test in which a failed transcript read ends the turn and stores no reply; the same for a console and the help chat, whose model must not be sent an empty history; in `memory-regenerate-unreadable-chat.test.ts`, a chat with one invalid line among valid ones, whose memory from that line is still there after a regenerate.
- Why high risk: every turn reads through these. A missed optional read ends turns.
- Docs: Rules `salon-turn.md`, `memory.md`; `help/memory-regenerate.md`.

**S1.P26 — Characters, projects, groups and memories.** Flags: B. Closes nothing in the ledger. Size medium, risk medium. Needs S1.P20 to S1.P23.
- The store-backed base, `characters`, `projects`, `groups`, `groupCharacterMembers`, `memories`, `characterPluginData`, `wardrobeWear`. Hydrating lists still leave out a row whose store cannot be read, with one warning; `readEvery` names it.
- Test first: the widened strict test.
- Docs: Rules `characters.md`, `memory.md`.

**S1.P27 — Everything else.** Flags: B. Closes nothing in the ledger. Size medium, risk low. Needs S1.P18 to S1.P23.
- Connection, image and embedding profiles, prompt and roleplay templates, tags, users, background jobs, embedding status, vocabulary, LLM logs, log entries, help docs and chunks, provider models, plugin configs, text rules.
- The LLM-log sums throw. S12.P8 counts a room's budget elsewhere; until it lands, the turn job fails and the room pauses, which is safe.
- `findOrCreateByName` in tags becomes `upsertByKey`.
- With `users` on `'throw'`, `getServerSession` lets an `UnreadableError` and a `DatabaseUnavailableError` through, so a request that meets one is a 503 (§9, S1.P9).
- Test first: the widened strict test.
- Docs: Rules `data-and-jobs.md`.

**S1.P28 — The default is the only way.** Flags: none. Closes nothing. Size small, risk low. Needs S1.P24 to S1.P27, S14.P14.
- Everything in §5.11 goes. The users of the strict scope call plain finders. On HEAD they are the import, its preview, the state cascade, the console-upload sweep and the Almanack. S1.P2, S7.P1, S11.P1 and S14.P14 (`inStrictScope`, which goes) add more. The phase starts with a search for every use of `withStrictRepositoryFailures`, `withRepositoryFallbacks` and `…OrThrow` in `lib/`, `server/`, `migrations/` and `__tests__/`, and that search is the list. A phase that lands later and was written for the scope (S4.P14, S7.P13, S16.P9) uses the plain finders. In the import, the optional reads that `withRepositoryFallbacks` protected use `readOr`, on the gate's allowlist.
- Gate: the ratchet becomes a ban. `safeQuery` has no fallback parameter to pass, a catch that does not throw in `lib/database/repositories/` must be on a list with a reason, and no name may end in `OrThrow` there. `architecture/repository-failures.json` goes; `architecture/read-or.json` stays.
- Docs: Rules `data-and-jobs.md` (the paragraph on strict names becomes two sentences), `fault-classes.md`, `CLAUDE.md` if its question 2 names an old function.

### S1.P29 Cases left by S1.P3

Flags: B. Closes L305 (#1246), L306 (#1247). Needs S1.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L305** (#1246) (a fault; its test fails first, and it gets an issue). From S1.P3. memories.findByChatId drops a row that does not validate, so chatWipeIds (lib/memory/retire.ts) never asks for it: the chat wipe leaves the row, and countByChatId, which counts in SQL, still reports it. removeLatestClose (lib/scene-close/service.ts) likewise leaves a damaged memory naming a close that is gone. S1.P26 makes the read throw on failure but still drops invalid rows. Add a raw, throwing id read to MemoriesRepository (id, sceneCloseId, and the columns planEpisodeRebuild needs, by chatId), and use it in chatWipeIds and in the retirement of removeLatestClose; retireMemories already resolves rows raw. In the same change make planEpisodeRebuild (lib/scene-close/regenerate.ts) build keepIds and its remembered closes from the raw read, or a damaged episode it should keep would now be wiped and not rebuilt. Tests that must fail first, on real SQLite in memory-regenerate-unreadable-chat.test.ts: a chat with one valid AUTO memory and one whose importance does not validate, where retireChatMemories removes both and countByChatId is 0; and the same for a scene close's damaged memory in removeLatestClose. Guard case: a damaged episode inside a remembered close survives a regenerate.

2. **L306** (#1247) (a fault; its test fails first, and it gets an issue). From S1.P3. parseIdList (lib/memory/retire.ts) and parseJsonIdList (memories.repository.ts, used by findDigestsContainingMembers) turn a consolidatedFrom that does not parse into [], and digestsWithLivingMember takes [] for 'no living member', so the digest is retired. Make DigestRef.consolidatedFrom string[] | null, with null when the stored text is non-empty and is not a JSON array; set it in findDigestsContainingMembers and in applyKeepManual's mapping. In digestsWithLivingMember, add every digest with a null list to alive, with a warning, before the early return for no member ids. S13.P2 rewrites findDigestsContainingMembers with json_valid, which would leave such a digest out of the cascade but does not reach applyKeepManual; keep the two consistent whichever lands first. Tests that must fail first, in memory-regenerate-unreadable-chat.test.ts: a digest whose consolidatedFrom is truncated but still names the retired member, with another member living, survives (a) retireMemories([member], { reason: 'item-delete' }) and (b) retireChatMemories on the digest's own chat.

3. From S1.P3. In the troubleshooting section of help/memory-regenerate.md, add a short entry for the regenerate-all job failing on a read (handleMemoryRegenerateAll). No chat is queued and no memory is removed, the job has one attempt and only adds to the dead count on the Tasks Queue card, the reason is in Quilltap's log, and the user should press the button again once the cause is gone. Do it together with item 4, which touches the next paragraph.

4. From S1.P3. help/memory-regenerate.md says a damaged chat that gets no job 'is named in Quilltap's log', but findOrphanChatIds logs at most 20 ids (unreadable.slice(0, 20)) and only chats that memories name; the repository's own validation warning carries no id. Log all the unreadable ids, in several lines of a bounded size if there are many, and narrow the help sentence to a damaged chat that has memories. Test: in memory-regenerate-unreadable-chat.test.ts, with 21 damaged chats that have memories, every id appears in the warnings.

5. From S1.P3. 'removes nothing when the members cannot be read' passes on the code before S1.P3: there the soft member read answers [], and the next resolveRows (of the emptied digest) meets the lock that lockAfter(1, ...) still holds, so the call rejects anyway. Pass the params to the mockLockedSql matcher in the rawQuery mock, and lock the 'SELECT id, characterId, source' statement only when its params include the surviving member's id (members[1]). Keep mockLockedReads.push('memories') and the assertions that the call rejects and that the digest and both members remain. Prove it by putting the old soft member read back temporarily: the digest is then deleted and the test fails.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S1.P30 Cases left by S1.P2, S1.P5

Flags: B. Closes L345 (#1276), L346 (#1277), L347 (#1278), L348 (#1279). Needs S1.P2, S1.P5.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L345** (#1276) (a fault; its test fails first, and it gets an issue). From S1.P2. linkedAlbumFolder (lib/photos/album-places.ts) catches every error and answers null, so albumPathTester says 'not in the album' when a folder-backed store's photos folder is a symbolic link and the disk read fails. Three callers decide by it: readPhotoLinkSummaryBySha256, the stale-chat sweep's isInAlbum, and findExistingPhotosLink (lib/photos/save-image-to-album.ts), which then saves a second copy. The strict repository scope does not reach a disk read. Rethrowing from the catch is not enough: realpathDeepest (lib/paths/resolve-inside.ts) also swallows a failed realpath and lstat and answers the path as typed. Give the deciding callers a strict form of linkedAlbumFolder, albumPathTester and isInAlbum that tells 'not there', 'leads outside the store' and 'goes round in a circle' (null, as today) from any other disk error (throws). Use it in readPhotoLinkSummaryBySha256, in skipReason of collapse-stale-chat-assets.ts and in findExistingPhotosLink. Display and search callers keep the soft form. Tests that must fail first, with a photos folder that is a symbolic link and an lstat or realpath that fails with EIO: readPhotoLinkSummaryBySha256 rejects, the sweep keeps the picture, and a save into that store's album rejects and writes no second link. Guard cases: a store with no photos folder, and one whose link leads outside, still answer 'not an album' without a throw.

2. **L346** (#1277) (a fault; its test fails first, and it gets an issue). From S1.P5. In handleGetState (server/routes/v1/chats/[id]/actions/state.ts), add cascade.unreadableTiers to the answer (left out when empty, like the empty tiers). In web/src/app/surfaces/salon-tools/state-editor.ts, for a chat, show a line naming each inherited tier that could not be read, beside the list of inherited keys, so a missing layer is not taken for an empty one; the merged state shown is then known to be incomplete. Saving stays allowed, since it writes only the chat's own state. Tests that must fail first: in __tests__/unit/server/routes/v1/chats/[id]/actions/state-get.test.ts, a cascade with unreadableTiers ['project'] is named in the answer; in state-editor.spec.ts, an answer with an unreadable tier shows the line and one without it does not. Add a sentence to the state help page and a CHANGELOG line.

3. **L347** (#1278) (a fault; its test fails first, and it gets an issue). From S1.P5. In collectInstanceSettings (lib/tools/almanack/phase3-ledgers.ts), read the stale-chat candidates so that a failed query reaches the surrounding catch and leaves `eligible` null: call rawQuery directly there, or add a throwing variant of mainRows in lib/tools/almanack/db.ts. Log that catch as a warning. The renderer already prints 'could not be counted' for null. In the same change, look through the other callers of mainRows, mainRow and mainCount for fields whose type already allows null for 'could not be counted' and that get 0 or an empty list instead, and treat them alike; the soft helpers stay for the rest. Test that must fail first, in __tests__/unit/lib/tools/almanack/ledgers.test.ts: the candidates query rejects, and chatsEligibleForNextSweep is null, not 0; a query that answers no rows still gives 0.

4. **L348** (#1279) (a fault; its test fails first, and it gets an issue). From S1.P5. Do this after S1.P14, on its readSettingForEdit. Let the GET built by createInstanceSettingHandlers (lib/api/instance-setting-handlers.ts) say when the stored value was damaged and what is shown is the repaired form, as a read-only field beside the setting that is never stored. In InstanceNumberSetting (web/src/app/surfaces/settings-cards/shared/instance-number-setting.ts), when that sign is set, show a short line saying that the saved value was damaged, and let commit() send an entry equal to the value shown (it needs the user to have made an entry; a mere blur sends nothing). Tests that must fail first: in web/src/app/surfaces/settings-cards/system/system-cards.spec.ts, a damaged data-retention answer showing 30, with 30 entered, sends the PUT, and an undamaged one still sends nothing; a route test that a damaged row carries the sign and that a healthy or missing row does not. Then take the 'enter another number first and then 30' advice out of help/data-retention.md, and add a CHANGELOG line.

5. From S1.P5. In help/the-log.md, section 'How long lines are kept', qualify the sentence that says the lines are kept or removed by this setting alone: if the LLM Logging settings cannot be read or are damaged, the nightly clean-up removes nothing, from the LLM logs or from the Log, and tries again the next day. Match the wording in help/system-llm-logs.md and keep the link to it. Docs only, no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S1.P31 Cases left by S1.P2, S1.P5

Flags: B. Closes L384 (#1325), L385 (#1326). Needs S1.P2, S1.P5.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L384** (#1325) (a fault; its test fails first, and it gets an issue). From S1.P2. resolveLinkSummary (lib/photos/photo-link-summary.ts) asks docMountFiles.findBySha256, which answers one content row, and then lists only that row's links. The sha256 index is deliberately not unique (doc-mount-files.repository.ts, onTableEnsured; S9 keeps the duplicate rows), so links on a second content row of the same bytes are left out. readPhotoLinkSummaryBySha256 promises every link, and skipReason in collapse-stale-chat-assets.ts deletes by it. Replace the two lookups with repos.docMountFileLinks.findBySha256(sha256), which joins over every content row and goes through safeQuery, so it throws in the strict scope. The display summary then counts those links too. Test that must fail first, on real SQLite: one hash on a 'database' content row and on a 'filesystem' content row, with the photos/ link on the second; readPhotoLinkSummaryBySha256 must name both links and isPhotoAlbum must be true for the second. Update the mocks in photo-link-summary.test.ts and the other suites that stub docMountFiles.findBySha256 for this. Best landed before S11.P11, which makes the same sweep delete more.

2. **L385** (#1326) (a fault; its test fails first, and it gets an issue). From S1.P5. In PluginConfigModal the footer's Save is disabled only by query.isLoading(). After a failed get-config the modal shows the error, but Save is live, and save() posts the draft, which is the empty NO_CONFIG, so the stored settings are replaced: the loss that #1225 (L019) describes. Bind [disabled]="!query.data()" and return early from save() when query.data() is undefined. Derive the load error from the query (an error with no data) and show it with a Retry that refetches, as web/src/app/surfaces/salon-tools/state-editor.ts does; keep the error signal for a failed save only, because today it is not cleared when a later refetch succeeds. A failed background refetch with data already shown must not lock or hide the form. Tests that must fail first, in plugin-config-modal.spec.ts: get-config answers 500, Save is disabled and no set-config POST is sent; after Retry succeeds the error is gone, the stored values show and Save works. Add the case to the CHANGELOG line S1.P5 wrote for the plugin settings window, or beside it. Flags: B W.

3. From S1.P2. Delete the bullet in docs/CHANGELOG.md that begins 'Uploading a file over one with the same name keeps its link to the chats and messages the old file belongs to, also when they cannot be read at that moment.' S1.P2 (56691a120) added it but made no such change: its own outcome record says S8.P4 landed first and replaceStoredFile keeps the link, so there is no read left to fail. The S8.P4 bullet 'A file that an upload replaces keeps its id, so messages, chats, portraits and projects that used it show the new file' already covers what a user sees.

4. From S1.P2. For the coordinator, since it is a change on GitHub and not in the tree: in the body of issue #1205 (closed), under 'Fix site', remove the line '`lib/files/overwrite-utils.ts`: `findAndPrepareOverwrite`', or add that S8.P4 made that read unnecessary before S1.P2 landed. The function is no longer in lib/, server/ or __tests__/. The repository's own record (the S1.P2 outcome in refactor-5-1-strict-reads.md) already says this, so no file changes.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S1.P32 Cases left by S1.P29

Flags: B. Closes L399, L400. Needs S1.P29.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L399** (a fault; its test fails first, and it gets an issue). From S1.P29. DELETE in server/routes/v1/memories/[id]/route.ts finds the memory with the validated repos.memories.findById. For a row that does not validate, that answers null today, so the route says 404 before retireMemories, which resolves rows raw, is asked. After S1.P9 and S1.P26 the same lookup throws InvalidRowError, so the answer becomes a 500 and the row still cannot be deleted. Give MemoriesRepository a raw, throwing read of one row's id and characterId (or reuse the raw resolve in lib/memory/retire.ts) and let DELETE use it for the existence and holder checks; a failed read must be an error, not a 404. GET and PUT keep the validated lookup: a damaged row cannot be shown, and what they answer for it is settled by S1.P9, S1.P11 and S5.P8. The character's memory list leaves the row out by the spec's list rule (section 8, item 1), so do not change the list. Test that must fail first, on real SQLite: a memory whose importance does not validate, and one whose consolidatedFrom is JSON but not an array, are each deleted by DELETE with 200 and the row is gone; an id that names no row still answers 404. Take the matching sentence out of 'Left for later rows' in the S1.P29 record, and add a CHANGELOG line.

2. **L400** (a fault; its test fails first, and it gets an issue). From S1.P29. mutateIdList (lib/database/repositories/memories.repository.ts) reads the stored list with parseJsonIdList, which turns text that does not parse into [], so an 'add' replaces the damaged text with only the new ids. For consolidatedFrom the older members are no longer listed, and the digest, whose list now parses, can later be retired while they live: the guard S1.P29 added no longer sees any damage. The same happens to relatedMemoryIds through addRelatedMemoryIds. Read the list with readStoredIdList; when it is null, write nothing, warn with the row id and column, and report the list as unreadable in a way the caller can tell from a missing row. In lib/memory/admission/consolidation-writes.ts, do not revise a digest in place when its stored consolidatedFrom cannot be read: the validated read gives it an empty list, so priorMembers is empty and every member is counted as new. Leave that digest and its members as they are for the run, with a warning, before any member goes cold under it. Then parseJsonIdList is left with findIdsLinkingTo only; check that one too. Tests that must fail first, on real SQLite: (a) addConsolidatedMembers on a digest whose consolidatedFrom is truncated leaves the text byte for byte; (b) the same for addRelatedMemoryIds; (c) a consolidation that would add a member to such a digest leaves the digest's text, count and list alone and the member hot, and retiring that member's older sibling still keeps the digest. Guard cases: an empty or null column still takes an add. Update the S1.P29 record and docs/developer/rules/memory.md, and add a CHANGELOG line.

3. From S1.P29. docs/developer/rules/memory.md says that what retires a chat's memories, or decides which of them stay, reads them with memories.findStoredRowsByChatId, but no test holds it. Add an architecture test that lists every call of memories.findByChatId in lib/ and server/ and fails for a file not on a short allowlist, each entry with a reason. Today the only call is the witness read in removeLatestClose (lib/scene-close/service.ts), which decides who still keeps an episode and not what is retired. S14.P12 adds the export (streamChats in the ndjson writer) and puts its entry on the list; if it has landed first, start with both. A stale entry fails too. Prove the gate by putting findByChatId back into chatWipeIds (lib/memory/retire.ts) for a moment. Name the test in the rule's paragraph.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S1.P33 Cases left by S1.P29

Flags: none. Needs S1.P29.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S1.P29. Documents only, no behaviour change. In docs/developer/API.md, in the `reextract-memories` bullet under 'Memory extraction', add to the spared rows: rows whose source or tier is not a known value, and digests whose member list cannot be read. Add the same in short form to the descriptions of `regenerate-all` and of the default DELETE in lib/api/contract/resources/memories.ts, then regenerate the API tables with the project's generator so the two matching table lines in API.md follow; do not edit those by hand. Check the wording against planRetirement and digestsWithLivingMember in lib/memory/retire.ts and against help/memory-regenerate.md, which already says it. No new test; the check that the generated tables are current must pass.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S1.P34 Cases left by S1.P30

Flags: B. Closes L424, L425, L426. Needs S1.P30.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L424** (a fault; its test fails first, and it gets an issue). From S1.P30. In collectWireRecords (lib/tools/almanack/phase6-wire-records.ts) the names of the connection and image profiles come from the soft mainRows, so a failed query gives an empty map and labelFor labels every row '(deleted profile ...)'. Read both with mainRowsOrFail and catch each failure on its own as null, with a warning. When the names are null, label the row by its short id with words that say the name could not be read, and never 'deleted'; the figures stay. This applies to the two usage tables and to the cache table by profile. In the same change, take collectProfileLifetime, which reads the same table softly: a failed read makes renderProfileLifetime (render.ts) print 'No connection profiles'. Let connectionProfileLifetime be null for a failed read, in types.ts and emptyWireRecords too, and print the 'could not be read' line the other tables use. Tests that must fail first: in __tests__/unit/lib/tools/almanack/wire-records.test.ts, the connection names query rejects and no label says 'deleted profile', the same for the image names, and a failed lifetime query gives null; in render.test.ts, a null lifetime does not print 'No connection profiles'. Guard cases: a profile that really is gone is still labelled deleted, and an instance with no profiles still says so. Take the matching line out of 'Left for later rows' in the S1.P30 record and add a CHANGELOG line.

2. **L425** (a fault; its test fails first, and it gets an issue). From S1.P30. In linkedAlbumFolder (lib/photos/album-places.ts), the strict form asks checkBasePathAvailability before it reads the photos link. If the store's folder goes away between the two, every name in it reads as not there and the answer is null, 'no linked album', on which the stale-chat sweep deletes and a save files a second copy. In the strict form, ask the availability again before any null is returned (the folder that is plain or missing, and the leadsNowhere branch in the catch), and throw the same FileOpError CONFLICT when it is gone. Keep the first check. The plain form is unchanged. Test that must fail first, in album-places-unreadable.test.ts: the store's folder is available at the first check and gone at the link read, and the strict linkedAlbumFolder rejects. Guard cases: a healthy store with no photos folder, with a plain one, and with a link that leads outside or nowhere still answers null.

3. **L426** (a fault; its test fails first, and it gets an issue). From S1.P30. With strict, realpathDeepest (lib/paths/resolve-inside.ts) throws for every realpath error but ENOENT, ENOTDIR and ELOOP. On Windows the native realpath can fail with EISDIR or EINVAL on a RAM disk or a substituted drive that is healthy, so since S1.P30 an album save, a conversion and a search and replace for a folder store there are refused where they used to fall back to lstat. For those two codes only (check them against Node's and libuv's documentation first), let the strict form fall through to the lstat and readlink walk, which is already strict: a name whose lstat fails for any other reason than what is there still throws. EIO, EACCES and the rest from realpath go on throwing at once. Test that must fail first, with fs.realpath mocked to reject with EISDIR (and EINVAL) and a real folder: the strict resolveInsideDetailed answers the path, and follows a linked photos folder to where it leads. Guard cases: the same with an lstat that fails with EIO rejects, and a realpath that fails with EIO rejects. Rebuild packages/quilltap/lib/theme-engine.generated.js, which bundles this file. Correct the sentence about the three codes in the S1.P30 record and add a CHANGELOG line.

4. From S1.P30. tracked() in scripts/check-qt-classes.mjs lists files with a plain 'git ls-files', and scripts/check-conflict-markers.mjs uses a plain 'git grep', so both miss a new file that has not been added: lint can pass over a violation in it, or fail because a new stylesheet that defines the class is not read. Give the first '--cached --others --exclude-standard', as check-css-vars.mjs, check-theme-hooks.ts and check-quilltap-spelling.mjs already do (keep the existsSync filter), and the second 'git grep --untracked', which also honours the ignore files. Correct the words 'tracked file' in their comments and messages. Test first, in the gates' self-tests: in a temporary git repository or by the scripts' existing test options, an untracked file with a conflict marker, and an untracked source with an undefined qt- class, are each reported, and an ignored file is not.

5. From S1.P30. Since S1.P30, InstanceNumberSetting shows 'The saved value was damaged...' on every card with a number dial, and only the pages for data retention, the Log, Taboo and web search explain it. Add one or two plain sentences where each of these pages describes its settings card: help/histories.md (Running History), help/brahma-console.md, help/theme-editor.md (Calliope's settings), help/character-generation.md and help/chat-parallel-calls.md. Say that the card shows what could be salvaged, that the setting does not take effect until it is saved again, and that entering a number, the one shown or another, saves it. Check against the card what each setting does until then (the server uses the default), and match the wording in help/data-retention.md. Docs only, no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S1.P35 A private fix

Flags: B. Needs S1.P8.

This row carries a private fix: private findings: see .claude/plans/. It is never filed as an issue.

### S1.P36 A private fix

Flags: B. Needs S1.P4.

This row carries a private fix: private findings: see .claude/plans/. It is never filed as an issue.

### S1.P37 A private fix

Flags: B. Needs S1.P35.

This row carries a private fix: private findings: see .claude/plans/. It is never filed as an issue.

### S1.P38 A private fix

Flags: B W. Needs S1.P35.

This row carries a private fix: private findings: see .claude/plans/. It is never filed as an issue.

2026-12-31: A private fix landed (private findings: see .claude/plans/).

## 7. Tests and gates

| File | Fails on | Phase |
|---|---|---|
| `__tests__/unit/lib/database/repositories/strict-means-strict-real-sqlite.test.ts` | a strict read that answers, with a broken table or an unopened database; from S1.P24, any read | P1, widened P24 to P27 |
| `__tests__/unit/lib/database/repositories/safe-query-classification.test.ts` | a programming or constraint error turned into a value | P9 |
| `__tests__/unit/architecture/repository-failures.test.ts` with `architecture/repository-failures.json` | a new fallback, silent catch, `…OrThrow`, strict scope or `.catch(() => literal)`; a stale entry | P9, a ban from P28 |
| `__tests__/unit/architecture/updated-row-looked-at.test.ts` | an update whose null answer is dropped, replaced or never tested | P11 |
| `__tests__/unit/lib/database/read-or-chokepoint.test.ts` with `architecture/read-or.json` | an opt-out with no reason, around a write, in a directory that decides, or above its count | P9 |
| the write rule, in `repository-failures.test.ts` | a method classified as a write that has a fallback; a `bestEffortWrite` of a method that the table does not let fail quietly, or a call of one that does without the helper | P13 |
| `__tests__/unit/lib/mount-index/reach-chokepoint.test.ts` | a caller of a resolver that ignores `unread` | P17 |
| `__tests__/unit/lib/disguises/chokepoints.test.ts` | an empty ledger answered from a catch | P8 |

Rules for the tests of this spec:

- A failure is made the way the real one happens: a dropped table, an aborting trigger, a closed handle, or an error from `sqlite-fault.ts`. A mock may reject only where the real method now rejects. S17.P11's `failReads` takes over that contract.
- `sqlite-fault.ts` has one maker, `sqliteError(code: SqliteErrorCode, message?: string): Error`. It answers an error with the driver's class name (`SqliteError`), its `code` and its usual message for that code. `SqliteErrorCode` lists the codes of §5.2's first three classes. It does not load the driver, because the unit suites replace it. S17.P11 writes it; S1.P9 adds makers for `RepositoryReadError`, `InvalidRowError` and `DatabaseUnavailableError`.
- Each fix is tested with its neighbors: the failed read, the invalid row, the row that is truly absent, and the good read.
- Mocks that resolve `null` or `[]` mean "absent" and stay.
- A live pass on the V4test instance follows P13, P17 and P25: a chat turn, an autonomous turn, a document edit and delete, a settings save, and a start with the mount index moved aside. It may be deferred; the tests are what lets the phase land.

## 8. Decisions

### Owner decisions that bind this spec

D1 (commits; the run stops before P11, P13 and P25), D2 (scope), D3 (an issue for each bug, once its test has failed), D4 (change the defaults), D5 (the autonomous turn's home; nothing here depends on the order), D6 (this spec), D7 (S2 and S5 use the errors here), D12 (the order).

### Settled in this spec

Each is overruled before the phase named.

1. **Lists skip an invalid row and log it; single-row reads throw.** One bad row must not empty a screen. Before S1.P9.
2. **`readOr` takes a fallback and a reason, and there are no `…OrNull` or `…OrDefault` finder names.** A second name is how this began. Before S1.P9.
3. **"No such table" counts as an environment error.** The LLM-logs tables are still made on first use, and anywhere else it means a damaged database. Before S1.P9.
4. **A failed read answers 503, a damaged row 500, each with a code.** The first can be tried again; the second cannot. The document acts (S10) follow the same rule. Before S1.P9.
5. **A turn fails when the disguises cannot be read.** A real name cannot be taken back; a turn can be sent again. This reverses a choice written in `ledger-loader.ts`. Before S1.P8.
6. **A picture fails when its aesthetic or a character's depiction guidelines cannot be read.** The guidelines are mandatory, and the wrong tier's look is wrong. This reverses "image generation never breaks on an unreadable guidance file". Before S1.P16.
7. **A picture whose user is a character with an unreadable vault is in use.** The link is a column and needs no vault. A character whose list of pictures does not parse stops the delete, which names the character. Some pictures stay until the character is repaired. Before S1.P2.
8. **A scene close is kept when a history could not take its entry, and offers to file it again.** Refusing would undo what did succeed. Before S1.P7.
9. **The writes that may fail quietly are the eight in §5.6.** Counters, access times and two timelines. Everything else fails the job, although that repeats its model calls. Before S1.P13.
10. **One damaged preference reads as its default, unless the caller requires it.** Throwing for all would stop every turn for one bad field. Deleting by a default is what `require` prevents. Before S1.P5.
11. **A damaged setting opens in its card with its good fields.** Otherwise it could not be repaired. The repair itself is S2.P1's. Before S1.P14.
12. **A repairing patch may update an invalid row.** The stored row is read unvalidated and the merged row must be valid; S2 says the same. Without it the row could never be mended from the interface. Before S1.P11.
13. **With the mount index away, pages about stores show an error and other pages go on without store names.** Before S1.P24.
14. **Rollback keeps on an item it cannot judge.** The Inventory does the same. Before S1.P17.
15. **Repositories flip one group at a time, after the callers were read by directory.** Flipping the ambient scope at once would hide the choice from the call and would flip the writes with it. Before S1.P18.
16. **A sweep that cannot read its window does nothing.** It runs again the next day. Before S1.P5.
17. **A budgeted room pauses when its spending cannot be read.** The strict sums give that by failing the turn; how it is told is S12.P8's. Before S1.P27.
18. **A backup that cannot read a chat is made, and names the gap.** Built by S14.P13 on `readEvery`. Before S1.P10.

## 9. Outcome

### S1.P3 — 2026-12-28

L001, L012 and L029 were reproduced and are fixed. Nothing was struck. The candidate about an empty transcript (§4) was reproduced too, and is fixed with L001.

Landed as planned: `handleMemoryRegenerateAll` takes its orphans from `findDistinctChatIds` less `chats.findExistingIds`, and a null answer fails the job; `handleMemoryRegenerateChat` wipes only for a chat with no row, and an empty transcript for a chat that counts messages fails it before the wipe; `digestsWithLivingMember` reads through `resolveRows`; `findDigestsContainingMembers` and `countKeystones` throw.

Beyond the plan, in the same class:

- `handleMemoryRegenerateAll` reads its list of chats and the ids that memories name in the strict scope, and reads both before its first enqueue. A failed list was a sweep that finished having done nothing.
- The scene closes and their memories (`planEpisodeRebuild`) are read in the strict scope with the transcript. A failed read there lost the list of episodes the wipe must keep.
- `chatWipeIds` reads in the strict scope. A failed read was "nothing to wipe": the delete route answered success, and a regenerate would have written every memory again beside the old one.
- `findIdsSupersededByAny`, whose only caller is the same retirement, loses its fallback as well. Both link reads now come before the first write of `retireMemories`, so a failure leaves the neighbours' links alone.
- `POST /api/v1/memories` catches a throw from the keystone mark it makes after the memory is saved, and answers its usual warning. Otherwise the count that now throws would report a saved memory as an error.

Departures:

- The digest tests are in `memory-regenerate-unreadable-chat.test.ts` and not in `retire-memories-unlink.test.ts`. The first runs the real repository over a real database, where an invalid row is dropped as it is in use; the second mocks the repository.

What the guards do to an ordinary request: a chat whose stored `messageCount` is above zero while it has no messages at all fails its regenerate each time and keeps its memories. **Delete Memories** still removes them.

Left for later rows:

- A transcript in which only some lines validate is still rebuilt from those lines, and the memories of the others go with the wipe. S1.P25 now carries this case, with its test (§4, §6), and the help page tells the user of it until then.
- `findByChatId` leaves out a memory whose row does not validate, so a wipe leaves that row in place.

### S1.P1 — 2026-12-28

L002 was reproduced and is fixed. Nothing was struck.

Landed as planned: `queryJoined` throws and each finder around it keeps its own fallback; `withRawDb` throws for an unopened or degraded database in `'rethrow'` mode and in the strict scope; the reads of `doc-mount-blobs`, `doc-mount-link-meta` and `doc-mount-link-aliases` are `safeQuery`. The gate is `strict-means-strict-real-sqlite.test.ts`. On HEAD, `findByIdsWithContentOrThrow` was the only `…OrThrow` that answered on a missing table, an unopened database and a degraded one.

Departures:

- `queryJoined` uses `ensureRawDb` and not `withRawDb`, so a failure is logged once, by the finder that decides what it means. The cost is that a soft link finder now logs an error, and not a debug line, while the mount index is degraded, as the finders that go through `getCollection` already do.
- `llmLogs.hasProfileAttributionColumns` was synchronous and threw only for a failed query in the strict scope. It now goes through `withRawDb`, so it is asynchronous. Its one caller already awaited it. With the logs database away, the Almanack takes the check as failed (null) and not as "no such columns".
- A failed read of the three repositories is logged as an error, by `safeQuery`, where it was a warning. One assertion in `doc-mount-link-meta.repository.test.ts` changed for that.
- `findLinkIdsByLegacyFileIds` reads in slices. When a later slice fails it now answers an empty map, as its comment says, and not the part it had.
- The new test drops the tables and also makes the connection refuse writes, because `connections.getApiKeysOrThrow` runs its DDL before every read and would answer from the empty table it had just made. S3.P9 ends that.

Left for later rows:

- `resolveLinkSources` (`doc-mount-link-projection.ts`) still catches a failed read of the store kinds, so a strict link read can answer with the content row's `source`. No row is taken for absent by it.
- `updateDescription` and `updateExtractedText` on the blobs still answer null for a failure, the strict scope's included: S1.P12.

### S1.P2 — 2026-12-28

L008, L011, L014 and L023 were reproduced and are fixed. Nothing was struck.

Landed as planned: `characters.findPictureUsers` is the one lookup of the characters that use a picture, and the four finders by image id are gone; `getFileAssociations` reads everything in the strict scope and has no catch; the sweep judges each picture by strict reads and keeps one it cannot judge; `readPhotoLinkSummaryBySha256` throws, and `getPhotoLinkSummaryBySha256` is the soft one for display; `dissociateStoredFile` counts a message only when `updateMessage` answered a row.

Beyond the plan, in the same class:

- The subjects a forced delete takes along, in `deleteStoredFile` and `deleteStoredFiles`, are read with `findSubjectsByLinkIdsOrThrow`. A failed read passed for "filed for nothing", and the messages kept the id of a deleted file. `chatsCarrying` and the transcripts read in `dissociateStoredFile` are strict too.
- `deleteStoreFileAtPath` reads the store and the file's index entry strictly. A failed read made the file one "the index does not hold", which is deleted without asking what uses it.
- An upload over a file of the same name needs no such read: S8.P4 landed first, and `replaceStoredFile` keeps the file's link with its subjects.
- Both lookups in `lib/cascade-delete.ts` read subjects strictly as well.
- The sweep resolves the pictures a chat shows (`buildKeepSet`) in the strict scope. Its comment relied on a throw that could not come.
- `readPhotoLinkSummaryBySha256` also throws for a store that is there and does not validate, because it may be a vault.
- `dissociateCharacters` counts what the row says. An update of a character with an unreadable vault throws after the column was written, so on a throw or a null the row is read again.

Departures:

- `findPictureUsers` also answers `usage` (`default` or `override`). The list of uses a person sees names it, and the two are cleared differently.
- An override list that does not parse throws `CharacterPicturesUnreadableError`, in `characters.repository.ts`, until S1.P9 has `InvalidRowError`. An entry without an image id inside a list that does parse is passed over.
- `getCascadeDeletePreview` lists no pictures when what uses them cannot be read, and logs it. Without that, one damaged list would keep every character with a portrait from being deleted, with the pictures' option off too. S11.P1 makes the preview say so.
- The sweep's tests are in a new file, `collapse-stale-chat-assets-unreadable.test.ts`, because the old one mocks the modules whose failure is the point. `__tests__/helpers/character-rows.ts` gives a suite the real characters repository over an in-memory database. `characters-image-id-lookups.test.ts` is now `characters-picture-users.test.ts`, and holds the gate against a second lookup.

What the guards do to an ordinary request: while one character's list of chat avatars does not parse, no stored file can be deleted through the door, and the sweep removes nothing. The log names the character. The routes catch the error themselves, so the page shows their general message until S1.P9 and S5 give it a code.

Left for later rows:

- A chat or a message whose row does not validate is still left out of `getFileAssociations`, so a file only it carries counts as unused. S6.P3's lookup reads the column and ends that.
- `findPhotoLinkerByHashes` (`lib/photos/album-picture.ts`) asks "is it here already?" of the soft summary, so a failed read saves a second copy: S1.P19.

### S1.P5 — 2026-12-28

L018, L019, L020 and L031 were reproduced and are fixed. Nothing was struck.

Landed as planned: `runScheduledCleanup` and `handleLLMLogCleanup` read with `getInstanceSettingsOrThrow({ require: ['llmLoggingSettings'] })`; `resolveStaleChatDays` reads with the new `getDataRetentionSettingsOrThrow` and has no catch; the readers of General's state and both verbs of the image-aesthetics route ask `getGeneralMountPointIdOrThrow`; `pluginConfigs.findByPlugin` throws. Its five callers were read and none needed a change: the import's preview and run were in the strict scope already.

`getInstanceSettingsOrThrow` was there: S12.P36 built it in the form this phase plans.

Beyond the plan, in the same class:

- A `set` or `delete` of general state through the `state` tool (left by S2.P22). When only the first read of the store's id failed, the tier read as empty and the whole `state.json` was replaced by the one key. `readGeneralStateTier` now answers `readable: false`, and the tool refuses. The integration test makes exactly that sequence.
- The General State route read the store's id and the file twice, side by side, and dropped `readable`. When only one of the two reads failed it answered an empty state and nothing wrong. It now makes one strict read, `readGeneralStateForEditor`. The file's own read was soft there too, so a failed one showed as an empty state. A reset reads the same way, and is refused when the state cannot be read. A file with a typing error can still be reset.
- `writeGeneralState` asks the strict pointer, so a failed read is no longer reported as "not provisioned".
- The project's and the group's `get-state`, and the read before every `reset-state` (`createResetStateHandler`, which the chat shares), run in the strict scope. The store overlay took a failed query for `state.json` as no file, so the route answered an empty state and nothing wrong, and a reset emptied a state it had reported as empty. Both were reproduced on a real instance.
- The State dialog (`state-editor.ts`, for all four tiers) drew a failed load as an empty editor with Edit on. It now shows the error with Retry, and offers neither Edit nor Reset until there is an answer.

Departures:

- The cleanup job's payload is empty. The plan was only to stop trusting its numbers; nothing would then have read them. A number in a job that an older build queued is ignored. `triggerUserCleanup`, which had no caller and existed to pass such a number, is gone.
- The characters' Log retention is still read with the soft reader. Its default is 0, which deletes nothing. S1.P14 makes that getter throw.
- The Almanack asks `resolveStaleChatDays` as well, so its Instance Settings section would have fallen back to defaults as a whole. It now says that the window could not be read, and gives the other settings.
- `findByPlugin` also throws for a row that does not validate. The Configure form shows an error for it; a save over such a row failed before as well.

What the guards do to an ordinary request: while the stored logging settings are damaged, neither the LLM logs nor the Log are pruned. While the stale-chat window is damaged, both idle-chat sweeps do nothing, and the rest of the maintenance pass runs. A save from the settings card replaces the damaged value.

Left for later rows:

- The other callers of `getGeneralMountPointId` still read a failed lookup as "no General store": S1.P14.
- `quilltap maintenance status` reads the raw row itself and prints 30 days for a damaged window, where the server now does nothing.
- A chat's `get-state` leaves out an inherited tier that could not be read and does not say so. A save there writes only the chat's own state, so nothing is lost. The cascade already names such tiers (`unreadableTiers`); the route does not pass them on. Settled by S1.P30.
- The path picker for the `state` tool in the Run Tool form says "Nothing is stored there yet" when General's or a project's state cannot be read. It is a hint and writes nothing. Settled by S2.P24.

### S1.P29 — 2026-12-28

L305 (#1246) and L306 (#1247) were reproduced and are fixed. Nothing was struck. All five numbered items are done.

Landed as planned: `memories.findStoredRowsByChatId` is the raw, throwing read of a chat's memories, and `chatWipeIds`, `planEpisodeRebuild` and `removeLatestClose` use it; `DigestRef.consolidatedFrom` is null when the stored text is not a JSON array, and `digestsWithLivingMember` keeps such a digest with a warning; `findOrphanChatIds` logs every unreadable id, 20 to a line; the help page has both troubleshooting entries. The test of item 5 now fails when the soft member read is put back (tried, then undone).

Beyond the plan, in the same class:

- `runSceneClosePass` picked the episodes it replaces through `findByChatId` too, so a damaged one stayed beside the close's memories. It uses the raw read. Its catch for a failed read relied on a throw that could not come, and now it can.
- `removeLatestClose` read the chat's memories softly: a failed read removed the close and left its memories. Both of its reads now throw, before the first write.
- A chat wipe spares a row whose `source` or `tier` is not a known value (`sparedBy.unreadable`). Until now the validated read kept such rows out of the wipe. With the raw read, one that may be written by hand would have been taken for automatic.
- A damaged close memory did not mark its close as remembered, so a regenerate wiped the episodes the close stands for. The raw read ends that.
- An episode whose `keywords` do not parse hydrates with an empty list, and a regenerate took it for a turn memory. `planEpisodeRebuild` now keeps an automatic episodic row whose keywords cannot be read. It also keeps a row whose `kind` is not a known value, or whose `sourceMessageId` is not an id, when the rest of the row says it may be such an episode. The validated read left those out of the wipe, and the raw one would have taken them, with nothing to write them again. One whose links do not parse may straddle the start of a stretch, and a close leaves it.

Departures:

- `removeLatestClose` still asks the validated rows, in the strict scope, which holders keep an episode in the stretch. A damaged episode stands in for nothing, so its holder gets a new one, as before. S1.P28 takes the scope away.
- The parse is one function, `readStoredIdList` (`lib/database/repositories/stored-id-list.ts`), on `parseJsonOr`. It replaces the two hand copies, and the `safe-json` baseline goes down by two.

What the guards do to an ordinary request: a digest with a damaged list stays when its last member goes, because that cannot be known. The same is true of a row with an unknown source or tier. `retireMemories` still removes such a row when it is asked for by id, but a person cannot always ask: `DELETE /api/v1/memories/[id]` looks the memory up with `findById` first and answers 404 for a row that does not validate, and the character's memory list leaves that row out. Only a digest whose list does not parse at all hydrates (with an empty list), so it is listed and can be deleted. One whose list is JSON but not an array cannot, nor can a row with an unknown source or tier.

An episode with a damaged `sourceMessageId` is kept wherever it stood, because its place cannot be told. If it came after the close, the rebuild may write a like episode beside it, and each later regenerate keeps it again.

S13.P2's `json_valid` leaves a digest with a damaged list out of the cascade, which keeps it as well. The test of the cascade asserts the rows and not the warning, so it holds for both forms.

Left for later rows:

- `DELETE /api/v1/memories/[id]` finds the memory with the validated `findById`, so a memory whose row does not validate answers 404 and cannot be deleted one at a time. No row has this yet.
- Retirements that choose their rows by message or by character still use validated reads and leave a damaged row behind: `findBySourceMessageId` (S7.P1's `findBySourceMessageIds` should read raw), the character's delete (S11.P4, and S11.P19, whose `planRetirement` must keep taking damaged rows) and the archive (S14.P14, whose `verifyArchiveBundle` refuses a bundle with an omitted memory).
- A digest whose list does not parse hydrates with an empty list, so consolidation can add a member to it, and `mutateIdList` then replaces the damaged text with that one member. Its older members are no longer listed. No row has this yet.

### S1.P30 — 2026-12-28

L345 (#1276), L346 (#1277), L347 (#1278) and L348 (#1279) were reproduced and are fixed. Nothing was struck. All five numbered items are done.

Landed as planned: `linkedAlbumFolder`, `albumPathTester` and `isInAlbum` take `{ strict: true }`, over a `strict` option of `resolveInsideDetailed` that throws what `realpathDeepest` otherwise swallows (anything but `ENOENT`, `ENOTDIR` and `ELOOP`); the album summary a delete is decided by, the stale-chat sweep and `findExistingPhotosLink` use it. The chat's `get-state` passes `unreadableTiers` on, and the State editor names them. The Almanack's candidates are read with the new `mainRowsOrFail`. `help/the-log.md` says when the nightly clean-up removes nothing; `help/system-llm-logs.md` said it already, in words the first now shares.

Beyond the plan, in the same class:

- The strict album question is also refused while the store's own folder is away. On an unplugged drive every name in the store is "not there", so the plan's rule for a missing `photos` folder would have answered "no album" in the likeliest failure of all.
- Two more callers decide by where the album is. `convertStoreToDatabase` left the album under its folder's own name for good, because after the conversion nothing says where the link led; it now stops before anything is converted. Search and Replace took text files in the album for plain documents; it now leaves the store alone, with its usual note.
- `findExistingPhotosLink` reads the store's links and the store's row in the strict scope. A failed read there filed a second copy as well.
- A fence in `album-places-unreadable.test.ts` lists the six files that may ask the plain form, each with what a wrong answer costs.
- `isStale` runs in the strict scope for the Almanack's count, so a chat whose last line cannot be read is not counted as stale. The section that stands in when the whole collector fails gives null for the count, not 0.
- `InstanceNumberSetting` also sends an entry equal to the number shown when the setting could not be loaded: what it shows then is the default, and not known to be stored.

Departures:

- S1.P14 has not landed, so its `readSettingForEdit` was built here as §5.7 describes it, with S2.P1's `salvageSetting`. It answers `{ value, damaged }`. The `GET` of the nine routes of `createInstanceSettingHandlers` reads with it, so for those nine the first two tests of S1.P14 hold already: a failed read is a 500, and a damaged value opens with its good fields. Before, a damaged Taboo list opened empty, and adding a phrase replaced the good ones. S1.P14 keeps the memory settings' `GET`, the plain readers and the error classes.
- The sign is sent for all nine settings. The plan had only the number dials show it. The Taboo and Web Search cards have no dial, and with the salvaged value on show they would have presented as in force a setting the plain readers still answer with its default. They show the sign too, with a button that saves the value as shown (`DamagedSettingNotice`).
- The web search `GET` also carries the list of providers, so its new 500 reached the project page and the chat sidebar. `WebSearchProviderSelect` drew that as "no longer installed"; it now says that the list could not be loaded, and is shut.
- None of the other callers of `mainRows`, `mainRow` and `mainCount` fills a field in which null means "could not be counted" with 0 or an empty list, so they stay soft. Where their types allow null, it means "none" (the last history sweep, the oldest waiting job) or is already printed as unknown (the SQLite version).

`lib/paths/resolve-inside.ts` is bundled into the CLI's theme engine, so `packages/quilltap/lib/theme-engine.generated.js` was rebuilt. The theme engine does not pass `strict`, and its behaviour is the same.

What the guards do to an ordinary request: a picture with a copy in a store whose folder is away is kept by the sweep until the folder can be read or the store is removed. A save to such a store was refused before, in the same words. A store on a healthy disk answers as before, a `photos` link that leads outside, nowhere or in a circle included.

Left for later rows:

- `findPhotoLinkerByHashes` still asks the soft summary, for the character's album and the user's gallery: S1.P19. The CHANGELOG says that these two saves are not covered.
- When the names of the connection and image profiles cannot be read, the Almanack's usage tables call every profile deleted (`phase6-wire-records.ts`). No row has this yet.

### S1.P9 — 2026-12-28

The row closes no ledger item, so nothing was struck. Its tests failed before the change: the classification suite on real SQLite files, and the middleware's two arms.

Landed as planned: `repository-errors.ts`, `classifyDatabaseError`, `safeWrite`, `validateStored`, `readFailure` (every repository on `'fallback'`), `readOr`, the two arms of `handleRouteError`, the makers in `sqlite-fault.ts`, the ratchet and the `readOr` gate. The three errors of a missing store extend `UnreadableError`, each with a code of its own. `CharacterPicturesUnreadableError` is gone: `findPictureUsers` throws an `InvalidRowError`, which names the character by id and not by name.

No call in the code was found to rely on a programming error becoming an answer: the unit and integration suites met none. What had to be settled by reading:

- **Stored rows were validated with `ZodError` inside fallbacks.** The new rule throws a `ZodError` through a fallback, so each such read (`_findById`, `findOneByFilter`, `claimNextJob`, `findApiKeyById`, the blobs' metadata) now makes an `InvalidRowError`, which a fallback still covers. `findMessage` and the job transitions (`markCompleted`, `markFailed`, `returnToQueue`, `pause`, `resume`) throw it. `updateMessage` makes one too when the merged message is not valid, whether the patch or the stored row is at fault. It still answers null for it, except inside the strict scope, where it throws, so an import still warns. S1.P12 makes it throw everywhere.
- **A database that is not open threw a bare `Error`** in the main database's code too (`manager.ts`, `client.ts`, `backend.ts`, `main-db.ts`, the wear ledger) and in five places outside it (`store-row-counts.ts`, `delete-store-cascade.ts`, `reapply-profile.ts`, `job-dispatcher.ts`, `backup-service.ts`). It is a `DatabaseUnavailableError` in all of them, and so is whatever keeps `getDatabaseAsync` from opening it.

Departures:

- **An `UnreadableError` that meets a fallback becomes the fallback**, for as long as fallbacks exist. §5.2 says it passes through untouched; that holds for a guard without a fallback. Otherwise every soft method that calls a strict one would have flipped here, before its callers were read (decision 15): the project roster check, for one, would have thrown for a project without a store.
- **"Malformed JSON" and a closed handle are environment errors.** SQLite reports the first as a plain `SQLITE_ERROR`, but the fault is a damaged column. The driver throws a `TypeError` for the second.
- **112 calls of `safeQuery` in write methods became `safeWrite` here**, four of them written by rows that landed while this one was built (`insertTranscript`, `restoreStrippedFields`, `settleChunkCounts`, `makeDueNow`), and `withRawDb` has a mode `'write'`. Without that, a locked file during a write would have been called a failed read, and `TranscriptInsertError`, which repeats its cause's words, would have lost its class. The writes that still have a fallback stay in `safeQuery` until S1.P12 and S1.P13. Inside the strict scope such a write is therefore still named as a failed read.
- **A failure is sorted by one predicate.** A stored row that does not fit is no longer a `ZodError`, so code that knew "the data is at fault" by that class alone would have taken a damaged row for a failed write. `isRefusedBySchema` (`repository-errors.ts`) covers both, with `isSchemaError` for the payload alone. The search through `lib/`, `server/`, `migrations/`, `packages/` and `plugins/` found four places that a repository's failure reaches:
  - `isRowAtFault` (`import-chat-sidecars.ts`), also the `abortOn` of `reconcileCourierDeliveries`: a damaged local row put a replaced chat back. It is a warning again, and a read that fails still puts the chat back.
  - `classifyFallbackTrigger`: a damaged row would have sent the turn to another model. It, a failed read and a database that is not open are now no trigger, and that is asked before any pattern reads the message. This arm prepares for the reads that S1.P27 makes throw. No request to a model reaches it with a failed read yet: a failed read of the connection profile or its key is still null in `getApiKeyForConnectionProfile`, the cheap call says "No API key available", and that still goes to another model.
  - `publicErrorMessage` and the turn's error frame: a damaged row is told like a schema error, by its first three faults and without a pattern, after its table and id. The module is in the core layer, so `repository-errors.ts` has a path rule there.

  Every other test for the class answers for a request body or the environment. They are listed with a reason each in a fence of `repository-failures.test.ts`, which refuses a new one. In those routes a damaged row that was a 400 is now their 500.
- **Whoever finds that something cannot be read says so in the log.** The guards no longer log an `UnreadableError`, and one with a fallback answers empty, so a store error that was not logged where it was made was lost: a character was told it was not on a project's roster, and nothing said that the project's store was broken. The door is `loggedUnreadable` (`lib/database/log-unreadable.ts`), which logs the error with its reason and hands it back to be thrown. The gate is two fences in `repository-failures.test.ts`: one refuses a `new` of any class of the family, or a call of the overlay's `createUnavailableError`, outside the door, and the other refuses a class of the family that the first does not know. The gate found 16 places in 9 files. Thirteen go through the door. On a single read, three of those had no error line: a project's or group's store whose `properties.json` is missing or does not parse, and a character's vault whose `properties.json` is missing. Three are on its list: `safeQuery`, which logs the driver's error itself, and the two one-line makers of the project and group stores, whose error the overlay engine logs. A list still logs one line for each entity it drops, now written where the fault is found.
- `getCollection`, the messages collection and the API-key collection no longer guard their own set-up: the read or write that asked logs and names the failure, once.
- `buildRequestContext` runs inside `handleRouteError`, so whatever the read of the request's own user throws is mapped. A failed read does not throw there yet. `users.findById` answers null (`readFailure` is `'fallback'`), and `getServerSession` turns every error into null. A database that cannot be read is therefore still a 500 there, "Internal server error" or "User not found", and a middleware test over the real failing read says so.
- The two arms answer only for reads that throw, which are few until §6.4. A single-row read through a base finder is still a 404, and a list is still empty. Starting to regenerate all memories is one path followed from its route to the 503.
- `findMessage`'s case in `file-uses-from-messages.test.ts` now asks for `INVALID_ROW` with the table and id, and for `READ_FAILED` over a dropped table. The old assertion passed with the `ZodError` too.
- `parseStored` (`stored-row.ts`) is the body of `validateStored`, for the reads that have no base class. `DocMountPointsRepository` overrides `parseEntity`, which both kinds of validation call.
- `InvalidSettingError` and `ReachUnreadableError` come with S1.P14 and S1.P17. The arms go by the code, so an error with `READ_FAILED` is mapped at once; the 500 arm reads the table and id of an `InvalidRowError` and has to learn the settings key.
- The ratchet has a third column of fallbacks, for methods whose name says neither read nor write.
- Only the suites whose mocks fail beneath a repository's guard took the makers of `sqlite-fault.ts`. About 70 others still reject a mocked method with a bare `new Error('database is locked')`, where nothing asks what kind of error it is.

What the guards do to an ordinary request: a query with a mistake in it now fails where it used to answer empty. A read the database could not answer is as before wherever a fallback is left.

Left for later rows:

- A list still logs two lines for every row it leaves out. The one warning per read with the count and up to 20 ids (§5.3) goes with S1.P10.
- An embedding whose bytes cannot be decoded throws a `RangeError` from the codec, which now leaves a list that loads it as an error. S3.P10's `UnreadableColumnError` ends that.
- `findExistingIds` on the main database has a catch of its own, and answers null inside the strict scope too: S1.P28.
- The connection profile and its key: once S1.P27 has their reads throw, `getApiKeyForConnectionProfile` has to let the failure through, so that the cheap call and the Salon do not go to another model for it. Its test goes through the cheap call over `failReads('connections')`.
- The request's own user: S1.P27 moves `users` to `'throw'`, and has to stop `getServerSession` from answering null for an `UnreadableError` or a `DatabaseUnavailableError`. The middleware test named above then turns into the 503.

### S1.P31 — 2026-12-28

L384 (#1325) and L385 (#1326) were reproduced and are fixed. Nothing was struck. Items 1 to 3 are done; item 4 is a change to an issue on GitHub and is the coordinator's.

Landed as planned: `resolveLinkSummary` reads the links with `docMountFileLinks.findBySha256`, so both forms of the album summary name the links of every content row the bytes have. `PluginConfigModal` takes its load error from the query (an error with no data), offers Retry, and refuses to save, at the button and in `save()`, until the settings have been read. The CHANGELOG bullet about an upload that S1.P2 did not change is gone.

Beyond the plan:

- A fence in `photo-link-summary-content-rows.test.ts` refuses a new `docMountFiles.findBySha256` in `lib/` and `server/`. It answers one content row, and a hash can have several: one in the database and one on disk, each for text and for other kinds. The method itself stays, because many suites make the table with it.
- The settings window drew its form only when there was no error at all, so a failed save took away what had been typed. The save's error is now shown above the form. A read that waits for the network shows as loading, not as a plugin without settings.

The same rule in the other forms: the State editor, the Taboo list, the enclave dialog, a group's page and the tool settings already refuse to save, or show no form, when what they edit did not load.

What the guard does to an ordinary request: once the settings have been read, Save works as before, also after a later read that failed. The sweep keeps more pictures, those with a copy in an album or a vault under another content row.

Left for later rows:

- `autoDescribeChatImageAttachment` (`lib/photos/auto-describe-attachment.ts`) also asks for one content row by the hash, beside the described file's own, so a copy of another kind can go without the description. It is the fence's one allowance. Asking for every link is not enough: an SVG in a folder store is indexed by its own text, which the description would replace. No row has this yet.
- `injectWardrobeInstructions` (`web/src/app/surfaces/wardrobe/wardrobe-data.ts`) turns a failed load into "no instructions" on purpose, so that the panel opens. The panel then says "None on file", and text typed and saved there replaces a page nobody saw. It needs what the plugin window now has. S5.P30, which changes this editor, can take it.

### S1.P11 — 2026-12-29

L015 is closed. Its tests failed before the change on a real instance, over eleven tables and the API keys. Nothing was struck. In two tables part of it was closed already: `chatDocuments.update` and `textReplacementRules.update` read strictly, so a failed read and a damaged row threw there, but a repairing patch was refused.

Landed as planned: `readForUpdate`, with the merge in `mergeForUpdate` and `parseMerged` (`stored-row.ts`), and the four outcomes of §5.6. An update that both patch and stored row spoil is the patch's `ZodError`, about the patch's own fields, because that is the part the caller can correct. A patch that breaks a rule over several fields of a sound row is the patch's too.

Departures:

- **`AbstractStoreBackedRepository._update` is gone**, and the base one does its work. The base `_update` now runs `toPersistedRow`. The roleplay narration marks and a plugin's data are decoded in `readForUpdate` and encoded in `toPersistedRow`, so `RoleplayTemplatesRepository.update` no longer encodes the marks again when the patch does not name them. S2.P4 finds both done.
- **`readValidForUpdate`** is the strict read for a write that works its patch out from the row: `addTag` and `removeTag`, the seat and impersonation methods, `convertAutonomousRoomToSalon`, a character's tags, fact sheet, prompts and scenarios, and the Storyteller's bids. Each of them took a failed read for "no such row" before it reached `update`.
- **Overrides that read first** (prompt and roleplay templates, connection profiles, document stores, chats, chat documents, text rules, `memories.updateForCharacter`), and the checks of a vector against its text, use `readForUpdate`. `patchApiKey` follows the rule with its own collection.
- **What an update does before its row write waits for the check**: the store files of a character, project or group, the rename of a store, and the removal of a chat document's older row. The store files were written before a refused patch was refused.
- **The overlay of projects and groups takes the row from its caller**, as the characters' does. It read the row again with a soft finder, and a null there dropped the store fields of the patch while the row was saved.
- **A chat keeps its date through `updatedAtAfter`**, not through a second read whose failure moved it.
- **Callers that took null for success are corrected**, those that kept the result and those that threw it away. Null is now answered "not found" by:
  - the PUT of a tag, a group, a roleplay template, a chat and a character; seven actions of a character (portrait, favorite, who controls it, asides, both tag actions, default partner) and the choice of a generated avatar as the portrait;
  - for a chat: both tag actions, the persisted turn and the turn actions, impersonation and its end with the profile that goes with it, the follow-up writes of a seat's change, arrival and removal, tool settings, agent mode, avatar generation, scenario, reclassification, and opening a document. Those of them that did look at the result answered a 500;
  - the project roster, a project's tool settings and its chats; the state of a chat, a project and a group (`lib/api/state-handlers.ts`); the two tag actions of a connection profile.
  The history sweep's settings, a standing-facts proposal drafted again, the tools `state`, `request_full_context`, `upsert_annotation` and `doc_open_document`, a custom tool's effects, a character's own rename, and Search & Replace on chat titles, characters, projects and groups say it in their own way. In a tool only an explicit null is "gone", because the job child answers `undefined`; the four functions the write-return gate now sees are on its list with that reason.
- **The rule for callers has a door and a gate**, which the phase did not plan: an update that finds no row says so to whoever asked for it, and nobody takes that null for done. The door is `stillThere` (`repository-errors.ts`), which throws `RowGoneError` (the middleware answers 404), or the caller's own test of the answer. The gate is `updated-row-looked-at.test.ts`. It takes the methods from the repository classes (a write declared to answer null) and found 189 calls outside the repositories and the job handlers. The first run left some thirty-five that lost an edit without saying so; they are corrected here. Its list allows 59 calls, with a count and a reason for each group: a turn's bookkeeping (17), caches of a chat (7), the date of a chat whose lines were just written (5), clearing what a gone record no longer has (10), repairs nobody asked for (8), nine callbacks whose receiver looks at the answer, and three more.
  - The four controls of an autonomous room and the start of a run answer 404, and queue no turn for a room that is gone. Pausing and stopping answered 400 for a missing chat and now answer 404 as well.
  - `archiveCharacter` and `rehydrateCharacter` throw, so the bundle just written is discarded and no seat is touched.
  - Also corrected: `set-active-speaker` (its first write), a title made again, a fold of the summary and its rewrite, the Courier's reply and its cancellation, the pause of a stop, a Storyteller round let lie, the reorder and reset of connection profiles, the replacement of an API key and its link to profiles, the tags of a merge, the turn state of a continued chat, a new title for disguises, a store's conversion, imports that put references right, a history's proposal, a scenario or prompt of a rewritten character, a chat title in a rename, and the count of chats a deleted portrait was taken from.
  - The rename of an open document whose entry has gone still answers 200 with the document, on purpose: the file has its new name by then, and a failure would have the person rename it again.
- **`applyCharacterRewrite` answers false when it wrote nothing**, so both of its callers ask `characterRewriteIsEmpty` first. A rename whose text is only in memories or chats has an empty plan for the character, which is not a character that has gone.
- **`setDefaultSystemPrompt` reads its character back strictly.** Its null means "no such prompt" to the PUT of a character, and a soft read gave it for a default that had just been set. A failure of that last read is an error after the write; asking again sets the same default.
- The gate inside the repositories is a new fence in `repository-failures.test.ts`, "an update that starts from a finder". Its one allowance is `conversationChunks.upsert`, which finds its row by chat and place.
- **Two callers were reshaped by other rows while this one waited, and need `stillThere` no longer.** The import of API keys (S5.P4) names a key that has gone in its errors. An import that overwrites a document store (S14.P9) reads the store strictly and then writes it through `updateSettingsUnlessConverting`, whose `false` it looks at. The favorite, control and Carina switches of a character lost their own catches (S5.P3), so a failed read answers a 503 there and not a 500.

What the change does to an ordinary request: nothing. An update of a sound row reads, merges and writes as before. In a job's batch, an update that cannot be made now rolls the partition back and fails the job, where it used to be left out.

Left for later rows:

- Most routes look the row up with a finder before they update it, and a damaged row is a 404 there. A repairing patch reaches the repository from the PATCH of a text rule and from code that calls the repository. S1.P25 to S1.P27 make the lookups throw; S5.P8 settles what a route answers, and has to let a repairing patch past the lookup.
- `addMessage` and `deleteMessagesByIds` (`chats-messages.ops.ts`) work out the chat's counts, dates and turn state from the soft `findById`. A failed read or a damaged chat answers null, and `commitTranscriptChange` then leaves the chat's row as it was: the message is stored or removed, and the counts and the turn state stay stale. A strict read in the same place would report a failure after the effect and invite a second send, so the chat has to be read before the message is written. The fence "an update that starts from a finder" does not see the two, because it does not follow `commitTranscriptChange`. S1.P12, which works in this file, or S1.P25.
- `conversationChunks.upsert` takes a failed read for "no such chunk" and then inserts: S1.P25.
- `closeDocumentById`, `setEquippedOutfit`, `setTurnMode` and `chatInforms.markConsumed` still hide a failed update behind a fallback: S1.P13. The PUT of a chat does not look at what `setTurnMode` answers, because its `false` is a failed write as well as a chat that has gone.
- `updateMessage` still answers null for a failure, and the override of a message's danger flags and the Courier's reply do not look at its answer: S1.P12, which reads its callers.
- The gate leaves out nine tables and two methods: `updateMessage` and the index of files (`docMountFileLinks`, `docMountBlobs`, `docMountFolders`) for S1.P12, `recordApiKeyUsage` for S1.P13, and the job queue, vector statuses, extraction cursors, memories, help pages and terminal sessions, where a null is expected or nobody is told of the write. Methods that answer a boolean or nothing (`setTurnMode`, `setEquippedOutfit`) are not in it either: S1.P13.
- `set-active-speaker` answers a 500 for the null of its second write, which there is also a seat the operator no longer speaks for. The renames and the other settings of the consoles and help chats, a profile's PUT, a prompt template's PUT and the PUT of an API key answer a 500 for a row that has gone. None reports a success: S5.P8.
- The delete of a prompt or roleplay template answers "not there" for one it could not read: S1.P27.
- A row that is deleted between an update's read and its write is still answered as updated: S2.P5.

### S1.P14 — 2026-12-29

The row closes no ledger item, so nothing was struck. Its tests failed before the change: every getter over a real table, the `GET` of the five memory settings documents, the item pools, the clean-up, the regenerate job, the Almanack and the cards.

Landed as planned: `readSetting` throws a `RepositoryReadError` and `readJsonSetting` an `InvalidSettingError`; `readSettingOrThrow`, `readJsonSettingOrThrow` and `getGeneralMountPointIdOrThrow` are folded into the plain names; the store pointers, the state markers and the console-upload ledger throw; the memory settings' `GET` reads with `readSettingForEdit`, which now takes their five keys.

Departures:

- `InvalidSettingError` extends `InvalidRowError`, as `UnreadableColumnError` does, and not `UnreadableError` directly. The 500 arm, `isRefusedBySchema` and `publicErrorMessage` then know it without a word about settings: the table is `instance_settings` and the id is the key.
- `getDataRetentionSettingsOrThrow` went here and not with S1.P15: once `getDataRetentionSettings` throws, the two are the same.
- `maxConcurrentJobs` throws on a failed read, and the dispatcher keeps the cap it has. A stored value that is no number still reads as the default, with a warning. It is no JSON setting, and its card has no repair to offer.
- `getBuiltInStoreIdOrThrow` and `getStoredTimeZoneOrThrow` keep their names. Neither has a soft twin.
- `listPortableInstanceSettings` throws too. It answered an empty list for a failed read, and an export of nothing looked like a good one.
- `resolveInstanceStore` has lost its catch, which turned a failed read of the pointer into "no such store".

The callers of `getGeneralMountPointId` were read. In most of them the throw is right: a route or a tool then says that a read failed, and an export, a restore, a sweep or a start-up step stops or is tried again. The others:

- The Wardrobe, Inventory and Atlas pools ask `generalTierMounts`, which notes General as an unread source under its name. The pool was silent about it, so the Inventory took what a character carried from General for gone and pruned it. S1.P17 replaces the note with its `UnreadTier`.
- `resolveTieredMountPool` and `resolveCastPool` still drop the tier, each with a warning, until S1.P17 gives them `unread`.
- `readOr`: the dressing instructions of a nearer tier are used without General's, and a picture is drawn without the instance-wide aesthetic. The second keeps `resolveAesthetic` as documented until S1.P16 makes all of it throw: today its caller in the image tool would drop the mandatory depiction guidelines as well.

Readers that go on with a default, each through `readOr`: the number of calls at once (the tool calls, the fold, the extraction, the three character generators), the recall settings of a turn, the ceiling of the standing facts and the word cap on the history card. The extraction is on the list of `read-or-chokepoint.test.ts`, because `lib/memory/` may not opt out otherwise. The catches that were there already (Taboo, web search, the two consoles, Recent History, the chat's setting ladder) were read and stay.

Beyond the plan:

- Nothing is removed for a job to write again while that job could not run. `buildExtractionContext` reads the five memory settings together, so since this row one damaged setting stops every extraction. `handleMemoryRegenerateChat`, `startRegenerateAll`, `reextract-memories` and `regenerateEditedMessageMemories` now make the same read, `resolveMemorySettings()`, before they retire a memory or delete a waiting job. The two regenerate buttons answer a `409` that names the cards; an edit is saved and keeps the old memories. The job's own check stays, for damage that comes after the press.
- `readDraftingSettings` (`lib/history/route.ts`) is the read of the `history` setting for a draft. Before this row a damaged value drafted on the defaults, so on the chat's own model and not the chosen one, which may be a local model. It is not taken with `readOr`: a damaged value is a `HistorySettingsDamagedError`, and the draft of a scene close, a standing-facts proposal and **Sweep now** answer it as a `409` that names the Running Histories card. The daily sweep's job fails before it files anything, and its cursors stay.
- The Almanack lists the settings it could not read, and prints that in place of a default.
- The cards. `injectMemorySettingsDocument` has `ready`, `damaged` and `saveAsShown`; a memory card draws no control until its setting has been read. `InstanceNumberSetting` draws no field then either. S1.P30 let it take an entry equal to the default it showed; that case is gone with the field. The engine pickers of the Brahma Console, Calliope and Running History cards wait for the setting as well, and the dial beside them says why. The row therefore has the flag W too.

What the throws do to an ordinary request: nothing while the settings can be read. While one of the five memory settings is damaged, extraction and maintenance fail for every character, because `resolveMemorySettings` reads the five together; the card says so, and regenerating is refused. While the `history` setting is damaged, nothing is drafted for a history or a scene close, the Recent History list is left out of an opening recap, and the History card shows the default word cap; the Running Histories card says that the value was damaged, and saving any of its fields repairs it. While the Log's window is damaged, the LLM logs are not pruned either.

Left for later rows:

- No row has this yet: removing a scene close whose stretch the episode bookmark has passed queues one job for the stretch's episodes (`removeLatestClose`, `lib/scene-close/service.ts`). When that job uses up its attempts, for example while a memory setting is damaged, nothing queues it again, and only a re-extract of the chat writes the episodes.
- S1.P16: `resolveAesthetic`, and the catch around it and the depiction guidelines in `image-generation-handler.ts`.
- S1.P17: `unread` for the two mount pools, and the catch in `createSharedTierLoader`, which now meets only mistakes in our own code.
- S10.P13: `resolveGeneralStoreMount` still answers null for a failed read, so `doc_list_files` with the `general` scope lists nothing and does not say why.

### S1.P18 — 2026-12-29

The row closes no ledger item, so nothing was struck. All 420 soft calls that a scan with the type checker found in `server/routes` and `lib/api` were read, with every catch in the two directories that neither throws nor answers an error, and the reads that follow a write. Most stay as they are: a throw is right, and the middleware or the route's own catch answers it.

What changed falls under three rules:

- **A name or a picture beside a row costs that detail and not the list.** 32 calls in 18 files are now `readOr`, counted in `architecture/read-or.json`. Where only the pointer to a project's store is wanted (the album list, the document picker), the row is read without its store (`findByIdRaw`), so the store stays under its own heading and the damaged file in it can be reached.
- **"Could not be read" is not "nobody".** The scenario owner's lookup, the cast of the Scenario Builder, the perspectives of a custom tool and the availability of a chat's tools caught every error of a read, and an image request took a chat it could not read for one with the default Concierge settings. Those catches let a failed read through now. `isReadFailure` (`repository-errors.ts`) tells it from one broken vault, which is still passed over; the middleware's 503 arm uses it too.
- **A read made for a notice or an answer does not report a saved change as failed.** What a notice says is read before the change (a seat's name and profiles in `handleParticipantUpdate`, the seat that is removed, there and in `processChatUpdates`, the chat of a clothing change, the profile of a Courier reply). What only the answer shows is read after it, through `readOr`: in a chat update, the chat after its turn mode or Concierge state is set, and the details of each seat. The reset of the built-in characters plans its import before it deletes them.

The spec calls the sweeps neutral, and with the finders still soft most of this is. Six things differ today, because a character or project whose store is broken throws already. Each was reproduced in `failed-reads-in-routes.integration.test.ts` before it was changed, and is in the CHANGELOG:

- one such project failed a character's list of chats, the list of autonomous rooms, the album list and the document picker (#1370);
- a Courier reply for such a character was saved and answered as failed (#1367);
- so was every update of a chat with such a character in it (`PUT /api/v1/chats/[id]`), a new title for one (#1366);
- the same held for starting and stopping to play such a character (#1369);
- a scenario that no readable character owned cleared the chat's scene, though such a character may own it (#1371);
- a custom tool asked for as such a character answered that the character is not in the chat (#1368).

An issue is filed for each (§6.3).

The other tests run the routes in the strict scope over a damaged table, which is how a repository behaves once it is on `'throw'`.

Departures:

- `lib/database/repository-errors.ts` and a comment in `lib/characters/builtin-reset.ts` are outside the two directories.
- `handleParticipantUpdate` recompiles the identity stacks from the row its last write answered when the chat cannot be read again. It skipped them.
- A character's vault that cannot be read does not refuse a Courier reply; a database that does not answer does, before anything is saved.
- Neither directory had a `.catch(() => <literal>)` left. Both are in the ratchet's `swept` list, which keeps it so.

What the guards do to an ordinary request: nothing, while the database answers. A change of clothes, a Courier reply and a change of seat read a row or two earlier than before.

Left for later rows:

- The project roster, the members of a group and the store pickers read each entry with a single-row read. Once those throw, one damaged character or store row fails the whole list, where §8 item 1 wants it left out. They were not wrapped, because `readOr` would also show an empty list when the database does not answer. They need a read by several ids that skips and names a damaged row: S1.P24 for the stores, S1.P26 for the characters.
- After a help chat is created, its participants are described by `enrichParticipantSummary`, and after a character arrives in a chat, the join note reads the name in force. Both are in `lib/services` and `lib/chat`: S1.P20.
- `GET /api/v1/chats/[id]` still answers 500 when the vault of one of the chat's characters cannot be read, because `enrichParticipantDetail` (`lib/services/chat-enrichment.service.ts`) reads the character whole. Such a chat cannot be opened in the Salon, so the acts above that now succeed there are reached only from a page loaded earlier. Letting it open means deciding what the Salon shows for a seat without a name: its participant card is drawn only for a seat that has a character. S1.P20 owns the service; when its enrichment goes on without a detail, `enrichSavedSeat` in `handlers/put.ts` can go.
- `processChatUpdates` closes the open storyteller round after the turn mode is saved, and `abandonStorytellerRound` reads the rounds first. Once that read throws, the mode is saved and the round stays open, and a second try no longer sees the change of mode. S1.P20 has `lib/storyteller`.
- An image request goes on with the default Concierge settings when the instance's settings cannot be read. Settled by S1.P15.

### S1.P16 — 2026-12-29

L005, L006, L022 and L025 were reproduced and are fixed. Nothing was struck. Each test makes one statement fail with the driver's disk error between reads that succeed, on a real instance (`vault-reads-that-fail.integration.test.ts`).

Landed as planned: every read of `docMountDocuments` and `docMountBlobs` throws under its plain name, and `findByMountPointAndPathOrThrow` is gone; the settings, the fact sheet and the store overlay refuse a save over a file they could not read; `scanMountItems` rejects; `detachAll` takes the archetype; the aesthetic reads throw, and the picture is not made. The outside calls were read. In four of them a throw was wrong:

- the knowledge injector offers a passage as a pointer when its file's text cannot be read (`readOr`);
- `storeMountFile` and the blob upload route read a record after the file is stored, only to put it in the answer (`readOr`): a failure there would have reported a stored file as a failed upload;
- the start-up pass over uploads without text counts an upload it cannot read as failed and goes on. The throw would have ended the pass at the same damaged upload at every start.

Beyond the plan, in the same class:

- An older `wardrobe.json` that could not be read was "no wardrobe", and the projection then deleted the file. The wardrobe reader now reads it with a read that throws.
- `findDependents` read the list of stores softly, and `mountOwnerResolver` the owner: an archived holder that could not be read was written to. Both throw. The moves and copies of kits, and the check before an archetype becomes an ordinary object, ask the same functions.
- `resolveVaultFolderMount` reads the character in the strict scope, as it does General. A failed read was "no vault": a forced delete skipped that character's objects and removed the archetype.
- `getProjectOfficialMountPointId` and the General store's id: a failed read of either sent a picture to another tier's look, or to none.
- The reads that lead to the guidance. `generate_image` read the chat, the characters and the connection profiles softly, and a failed one gave a picture without the guidelines or the prompt as typed; `prepareScenePicture` left out a character it could not read. All go through `readGuidance`, which now runs its read in the strict scope. `resolvePlaceholders` reads the seats' characters itself, because `loadOutwardCast` catches that failure. The proof fails each read of a real instance in turn (`picture-guidance-unreadable.integration.test.ts`).
- A write that was made is never reported as failed because of the read after it: `updateExtractedText` answers whether its UPDATE was made, and `updateDescription` answers from a read made before the write. The flip had turned such a read into a failed upload.
- The wardrobe's folder operations keep their scan (`treeScans`), as the item-store kernel does. Without it, a folder rename read the shelf twice and swept a garment that arrived between the two reads.
- One upload that cannot be read no longer takes the ones after it along: `streamOneStore` leaves out that upload with a warning, as it did before the flip, and `resolveMessageAttachmentEntries` catches for each attachment.
- `readWardrobeInstructionsFile`, the read of the dressing-instructions editor, throws. The panel in the app still turns the error into "None on file" (S5.P30).

Departures:

- The second guard of the wardrobe is wider than planned. The plan had `projectVaultWardrobe` refuse when the scan is empty and the folder is not. It now owns only the files its scan read, as the other item families do, so a garment that arrived after the scan is not swept either, and the new item takes a free name beside it.
- A failed guidance read is an error of its own, `ImageGuidanceUnreadableError`, with the code `READ_FAILED` and a sentence that names what was not read. `generate_image` answers `GUIDANCE_UNREADABLE`, and it is made wherever a read fails before the prompt is crafted. Its handler caught every failure twice on the way and painted the prompt as typed; both catches let this one through.
- `withRawDb` takes its default mode from `readFailure`, so that `findExistingIds` of a repository on `'throw'` throws too.
- The ratchet rises in three places: a strict scope each in `item-folder-ops.ts` and `guidance-error.ts`, and two strict names in `dependents.ts`. S1.P24, S1.P26 and S1.P28 take them away. `withStrictRepositoryFailures` around document reads elsewhere is now redundant and was left for S1.P28.
- The tests of the wardrobe, the settings and the archetypes are in one integration suite and not in the four unit suites §6.2 names, whose stand-ins cannot fail as a database does. S2.P22's claim about `patchMetadata` is pinned in `side-effects-metadata-unreadable.integration.test.ts`.

What the guards do to an ordinary request: nothing on a sound database. While the documents cannot be read, a list of characters, projects or groups is an error, where it was empty. A wardrobe picture that a character asked for has one attempt, so a failed read ends it.

Left for later rows:

- `resolveLinkSources` still catches a failed read of the store kinds, below every link read: S1.P24.
- The character export catches a failure of the vault's documents and finishes without them, with a warning in the log: S14.P14. Before, it wrote the vault without its documents and logged only the read.
- `readVaultFile` still answers null for a failed read to `resolveWardrobeInstructions` (the next tier's instructions are then used) and the memory canon (`canon.ts`): S1.P23 and S1.P22. The character `PUT` reads the old `humanoid` flag with it too, and S1.P18 left that call as it was: S1.P20, which has `lib/characters`.
- A character or store export leaves out an upload whose bytes cannot be read and ends normally, with a warning in the log only: S14.P14. Archiving compares the counts and refuses.
- When the Atlas cannot be read, `resolvePromptAtlas` answers "nothing named", so a `generate_image` prompt that names an Atlas entry and no character is painted as typed, without the style notes: S1.P17, which gives the pools `unread`.
- `loadDisguiseLedger` answers "no disguise" for a failed read, so a picture can show a disguised character as themself: S1.P20.
- An older `wardrobe.json` that can be read but does not parse is still taken for no wardrobe, and the next garment saved deletes it (by reading, not reproduced).

### S1.P22 — 2026-12-29

The row closes no ledger item, so nothing was struck. All 349 soft calls that a scan with the type checker found in the nine directories were read, with every catch outside `migrations/` that does not throw, and the reads that follow a write or paid work. Most stay as they are: the throw fails the job, the start-up phase logs it and goes on, or a catch already keeps what cannot be judged.

Read and left on purpose:

- **The applier.** Its reads before and inside a transaction must throw: SQLite may have ended the transaction by itself, and code that goes on would write in autocommit. What follows the commit is inside catches already (`followOpenDocuments`, `followUpCommit`), so a committed job is not marked failed. A claim that throws is tried again by the poll.
- **Start-up.** Every phase that reads through a repository has an `onError` that goes on, or a catch around its background work. The reads before a "done" flag throw past it.
- **Migrations.** Three call repositories. Once their reads throw, the run ends as failed with nothing dropped. Their other catches are around raw SQL and are outside this scan.
- **The queue's own lookups** (the merge of a request, the wait for a turn's other job, how far a turn was read) go on without an answer and say so in the log. Each ends in work done twice, never in work left out.

What changed falls under four rules:

- **A name or a pointer beside the work costs that detail and not the work.** The start banner of a room, Aurora's note of a change of clothes, the owner's name of a history and the check for a carried project read the row (`findByIdRaw`). The scene tracker leaves out a character whose vault is broken.
- **A read after work that is paid for does not lose it.** The room after its turn, the project that may show a new backdrop and the names in the start banner are `readOr`, the first in directories that otherwise may not use it; the test's list has the reason for each. A room that cannot be read after its turn keeps the reply and queues no turn, and `healWedgedRuns` goes on with the run within a few minutes. If it was the first of the two reads, that turn is not counted against the room's limit on turns; its tokens are.
- **"Could not be read" is not "nobody", "no provider" or "gone".** The cast of an extraction, the source chat of the name-presence check, the holder, subject and embedding profile of a maintenance run, the profiles of a history's draft and the store of a history let a failed read through. A consolidation cluster whose chat cannot be read waits for the next run; one whose chat is damaged counts as Locked, which costs no other cluster its place. A history's entry is not offered as gone when its document could not be looked for.
- **What is read for a write or an answer is read before the first write.** The links to memories that go cold (`applyBatch`, `supersedeStaleMemoriesOnHost`), the count in `enqueueMissingEmbeddings`, and the history of a project or group that is being deleted (`assertHistoryReadable`). The history itself is still deleted last, just before its owner, so a step that fails between the two leaves it whole; it is read again there, so one started in between goes too.

The sweeps are neutral while the finders are soft, and most of this is. Five things differ today for a person, because the reads of a history and those of a broken store throw already. Each was reproduced in `failed-reads-in-jobs.integration.test.ts` before it was changed, and is in the CHANGELOG. An issue is filed for each. An earlier step still stops some of them, as told here:

- a project or group was deleted and its history left behind, because `deleteHistoryOfOwner` took a failed read for no history (#1387);
- the start of a room was answered as failed after the run had begun, for one character with a broken vault (#1388);
- a change of clothes of such a character was never announced (#1389). The clothes are changed in a chat that was open already, because `GET /api/v1/chats/[id]` still answers an error for such a character (S1.P18's entry);
- a story background for a chat in a project with a broken store was painted, paid for and dropped, once for each attempt (#1390). **Regenerate Background** reaches this in a chat that has its own image profile. Without one, `resolveImageProfileForChat` (`lib/image-gen/profile-resolution.ts`) reads the project whole for its default profile and throws, and nothing is queued. The automatic background follows a turn, and a turn in such a project fails earlier (below);
- the history of a group with a broken store took the whole Recent History block of each member with it, in all their chats (#1391). The read behind the history card (`readHistoryView`) goes on without the store too, but nobody sees that yet on a freshly opened page: `GET /api/v1/projects/[id]` and `GET /api/v1/groups/[id]` read the owner whole and answer an error, so the page draws no card. A project's own chats gain nothing either: `handleSendMessage` (`lib/services/chat-message/orchestrator.service.ts`) reads the project whole with no catch, so the turn ends before any Recent History is built.

The change to the scene tracker is hardening, and is not in the CHANGELOG. `SCENE_STATE_TRACKING` is queued only by a finished turn, with the ids of the characters that the turn loaded, and `loadRoomCharacters` leaves out one with a broken vault. So the job meets such a character only when its vault breaks after the job was queued.

**How far the row goes.** The rule is: a read that fails, of the database or of one owner's store, costs only what needs its answer, and is never taken for "nothing there". It is wider than this row: S1.P18 to S1.P23 own it by directory, and S1.P24 to S1.P28 make the finders throw. So the row mends the nine directories and lists below the other places it met. It makes no new gate. `repository-failures.test.ts` refuses a `.catch(() => <literal>)` on a repository call in the nine directories (the `swept` list), and `read-or-chokepoint.test.ts` a new `readOr` in jobs, memory, start-up and migrations. Nothing refuses a whole read of an owner where its row would do. The one change outside the nine directories is in the two routes that call `deleteHistoryOfOwner`. It throws now, near the end of their delete, so without the question at the start a failed read would leave a project without its chats or a group without its members.

Departures:

- Three existing test files got a stub for a read that used to fail unseen inside a catch (`embeddingProfiles.findDefault`, twice) or moved to the raw row (`characters.findByIdRaw`). The mocks of `lib/history/manage` in the two delete tests got `assertHistoryReadable`; the order that `group-crud.test.ts` pins did not change.
- `server/routes/v1/projects/[id]/actions/project-crud.ts` and `server/routes/v1/groups/[id]/actions/group-crud.ts` are outside the nine directories; the reason is above.
- The two `.catch(() => <literal>)` left in these directories are gone, and all nine are in the ratchet's `swept` list.

What the guards do to an ordinary request: nothing, while the database answers.

Left for later rows:

- `embedding-reindex.ts` logs a failed read of the help pages, the conversation chunks or the stores' chunks and completes, so those vectors are not made again; `embedding-refit.ts` fits a vocabulary without the help pages in the same case. Failing the whole job would cost the memories their vectors while a store database is away, so the job has to say what it left out: S1.P10, which has both files.
- `enqueue-headshoulders-backfill.ts` sets its "done" flag although the hydrated list leaves out a character whose vault is broken, so that character is never looked at. It is the fault of L032 in another step: S1.P4.
- `enqueueMemoryMaintenanceForUser` lists the characters hydrated, so a run for everybody leaves out one with a broken vault, whom the scheduled run takes: S1.P26.
- `withBundleCursorFields` leaves a chat's extraction cursors out of a backup or an export when they cannot be read, with a log line only: S14.P13 and S14.P14.
- A turn in a chat of a project with a broken store still fails, at `projects.findById` in `handleSendMessage`. `resolveStandingFacts` (`lib/chat/context/standing-facts.ts`) reads the project and each group whole for a name only, so the standing facts of one with a broken store are left out of every prompt, although their file can be read. `scopesOnOffer` (`lib/scene-close/service.ts`) does the same for a group's label with no catch, so one such group fails the whole list of scopes. All three need `findByIdRaw` or a way on without the store: S1.P20.
- `prepareScenePicture` (`lib/services/scene-picture/prepare.ts`) loads the depicted characters in one `Promise.all`, so one with a broken vault costs the chat its picture. Nothing is painted by then: S1.P20.
- `resolveImageProfileForChat` (`lib/image-gen/profile-resolution.ts`) fails for a chat without its own image profile in a project with a broken store, as told above: S1.P19.
- Four pools read the project whole for a label, and show "Project" when its store is broken: `lib/disguises/pool.ts` (S1.P20), `lib/wardrobe/pool.ts`, `lib/inventory/pool.ts` and `lib/atlas/pool.ts` (S1.P23).
- The import asks whether a character, project or group is here with a whole read (`execute.ts` and `import-files.ts` in `lib/import/quilltap-import`), and the restore asks it of a project (`lib/backup/restore/stored-file-map.ts`). One with a broken store throws there, although its row answers the question: S1.P23.
- `PUT /api/v1/chats/[id]` (`helpers.ts`), `POST /api/v1/memories` and the project's own chat actions (`actions/chats.ts`) ask the same of a project. S1.P18 has landed, so no row has these.
- The project and group pages still do not open for an owner with a broken store, because `handleGetDefault` in `project-crud.ts` and `group-crud.ts` reads it whole, and the lists leave it out. S1.P18 swept the routes and has landed, so no row has this; it needs a decision on what the page shows, as the Salon does for a character.

### S1.P21 — 2026-12-29

The row closes no ledger item, so nothing was struck. A scan with the type checker found 313 soft calls in the row's directories; they were read, with the catches around them that neither throw nor answer an error. Most stay as they are: a throw is right, and the tool's own catch or the general one answers it with a sentence.

The spec calls the sweep neutral. It is not in the places where earlier rows had left a tool that says "none" after a failed read, because a tool's answer is taken for a fact by the model that reads it. There the reads are strict now, ahead of the flips:

- **Run Tool's form.** Every field is resolved in the strict scope, so a failed read reaches the catch that leaves the field a text box. Where a reader catches the failure itself, the form looks at what it reports: `unread` of the wardrobe and inventory pools and of the stores, a new `incomplete` on the custom-tool roster and on `doc_list_files`, and a `strict` option of `listChatGallery`. A list that is then missing something takes a typed value, and says so beside its choices (`unreadNote`, drawn by `choice-field.ts`).
- **The lookups** of the research kit (`runResearchTool`), of the consoles (`brahma-lookup-handler.ts`) and the builders' briefs. A part that cannot be read is named and the rest is given. A brief no longer says "do not search again" of a store that was not searched. On the operator's surfaces the reach is every enabled store, and `findEnabled` drops a damaged row even in the strict scope, so the ids come from the new `docMountPoints.findEnabledWithUnread`.
- **The searches**: `search` names the sources it could not search, each read in a `try` of its own, and a dated search still lists the period's conversations. `resolveSearchableStores` answers the damaged stores as `unread`, which the operator's `search` and Search & Replace say. An earlier soft read hid the failure from a strict search, because `mount-chunk-cache.ts` kept the empty answer: a load that fails is no longer kept. `help_search`, whose list of pages is no longer kept when it could not be read; `log_grep` and `log_read`; `doc_grep`, `doc_list_files` and the album tools.
- **Search & Replace**: the preview, the lists, and the second read of a record just before it is rewritten, whose null meant "gone since".

**A new door, `readEach`** (`lib/database/repositories/read-each.ts`), reads one row for each of many ids strictly and answers the rows with those it could not read. Without it, one damaged row in the strict scope ends a loop of `findById`. Its walk is `forEachRow` (S13.P14), so the loops that it replaced leave `architecture/row-loops.json`. `getAccessibleMountPoints` takes a list for the stores it could not read, and `unreadStoresNote` words them.

**The gate of that door** is `__tests__/unit/architecture/one-damaged-row.test.ts`. The rule: one row that cannot be read costs itself and is named, and never the sound rows read with it. The gate refuses a read of one row in a loop that stands neither in `readEach`, in `readOr` nor in a `try` of its own. It covers the row's directories, and `lib/photos`, `lib/doc-edit`, `lib/scriptorium` and six files of `lib/mount-index` whose loops the row's tools run in the strict scope. In its first form, which knew only `findById…` written in the loop itself, it found seven places. Six now go through the door: the groups of `lookup_character`; the peers and their vaults in the check of a write to a peer's vault (two); the stores of `project_info`; and in `self_inventory` the stores of the groups' files and of the context's project and groups. One is allowed, with its reason: the depiction guidelines of a picture, which S1.P16 makes fail together. The projects of `lookup_character` came from a list that drops a project with an unreadable store, and are read through `readEach` too.

**The gate now follows a call into its helper.** The first form missed the picture list of a chat (`listChatGallery`), where the read stands in `isInAlbum`: one damaged store emptied the list for `lookup_pictures` and for Run Tool. The scan (`__tests__/helpers/one-row-reads.ts`) follows a function by name, through imports, and knows every repository method declared to answer one row or null, not only `findById…`. It found 17 more places. Three were faults, all in the galleries that this row moved into the strict scope, and are `readOr` now, because the read decides a label or a document and never a picture:

- the album question of `passMessageAttachments`;
- an attached document whose row is damaged, in `resolveMessageAttachmentEntries`, which cost a chat all its pictures in the same way;
- `getPhotoLinkSummaryBySha256`, where one damaged store lost what the others say of a picture's other places.

The other 14, and the strict form of that summary, are allowed in the gate, with the reason beside each: most ask a store that the call has just read, or the same row at each turn. The gate does not follow a method, or a function handed over as an argument. The rule fits in this row, with a door and a gate, so it was finished here; the loops of the rest of `lib/mount-index`, `lib/files`, `lib/inventory`, `lib/wardrobe` and `lib/post-office` are not in its roots, and the sweeps that own those directories add them. `lookup_pictures` also names the damaged stores that My Photos leaves out.

**An open document that could not be checked is not a closed one.** `mayNameOpenDocument` turned every failure into "no", so `doc_focus` told a character that nothing was open, and `self_inventory` that no files were attached. It is `openDocumentStanding` now, with three answers, and always reads in the strict scope: outside it, a policy that could not be read would have counted as none. `PathResolutionError.storeUnread` tells a store whose row could not be read from one that is gone. `doc_focus` says "could not be checked" whether or not the path asked for is the one, so the answer does not tell that a document is open. Its two callers are the only ones.

The wider rule, that no catch may turn a failed read into a "no" or a "none", is not gated here. The row's directories hold over a hundred catches that go on without an answer, most of them deliberate or about something else, and the other sweeps own the rest of the tree. The ones found that still hide something from a reader are in the list below.

`upsert_annotation` still takes a note that could not be read for none, and can add a second one, until its finders throw (S1.P27).

Three faults need no failed read, only one character with a broken vault: `project_info` failed for the whole project, `self_inventory` could not say who has access to a vault, and a write to a store named in a chat with shared vaults was refused. They read the character for its name or pointer, and now read the row. `log_read` and the `aboutCharacter` of `search` had the same fault for a vault without its `properties.json`: they looked a name up in the hydrated list, which leaves such a character out.

An issue is filed for each of the seven faults that a person could meet (§6.3): #1393 to #1399. Their tests failed before the change. Four guards change nothing until the finders beneath them throw: the custom-tool roster and the presets with a store whose row cannot be read, the web search whose keys cannot be read, and the notes of `wardrobe_list` and `inventory_list`. Their tests run in the strict scope.

Departures:

- Part of L003 is done here, because `search` could not be made to tell the truth without it: a failed load of a store's chunks is not kept. It throws in the strict scope and is left out elsewhere, as before. S1.P8 still owns the item, its issue, and the change that makes the load throw for every caller.
- One change under `web/`: the note beside a list that was read only in part (`choice-field.ts`).
- Files outside the row's directories: `lib/services/character-resolver.ts`, `lib/embedding/` (`EmbeddingNotSetUpError` and its test), `findEnabledWithUnread` in `doc-mount-points.repository.ts`, `lib/doc-edit/path-resolver.ts`, `lib/mount-index/` (`tiered-mount-pool.ts`, where a roster that cannot be read withholds the project tier and no longer stops the walk; `searchable-stores.ts`; `mount-chunk-cache.ts`; the new `unread-stores.ts`), `lib/photos/chat-gallery.ts` and `photo-link-summary.ts`, `lib/scriptorium/chat-window.ts`, `lib/chat/tool-executor.ts` and `replaceInMessages` in `chats-search.ops.ts`. Each is what a tool of this row stands on.
- `architecture/repository-failures.json` has 33 more strict scopes, in 22 files. They go with the scope in S1.P28. The 15 catches into a literal are gone, and all the row's directories are in `swept`.
- Existing tests were edited where a stand-in had to answer the row's read and not the character's.

What the guards do to an ordinary request: nothing, while the database and the embedding provider answer. Without embeddings there are two differences. A query to `lookup_pictures` or `list_images` now says that the pictures were not searched by meaning. And `search` names conversations, documents and knowledge as not searched, where it said "Nothing matched": also when the provider does not answer, and while a new instance is being embedded again and the sizes do not match. It suggests trying later only where that can help, so not when no profile is set up or its key is missing.

Left for later rows:

- Which stores a character reaches is still worked out by walks that drop a tier they could not read (`tiered-mount-pool.ts`, `groupMountsFor`), and `createSharedTierLoader` answers empty tiers with an empty `unread`. Until S1.P17, Run Tool can therefore say that no store is within reach, and a custom tool, an object or a garment in such a tier is missing without a word. S1.P17 passes `unread` on; the form's store, file and custom-tool lists, `search`, `doc_grep`, `doc_list_files`, `run_custom`, the counts of `self_inventory`'s holdings, and the research of a custom tool with the reach of its chat (`resolveConsultReach` in `lib/pascal/llm-research.ts`, and through its pool `find_documents` and `list_documents`, which still say "it is not in the stores") have to use it. `search` is silent, too, when the project's roster cannot be read and the project tier is withheld; `doc_grep` and `doc_list_files` say that. In the same place, a project whose roster cannot be read makes the wardrobe and inventory fields of the form text boxes (`resolveProjectTierForChat`, `projectShelfOpenTo`).
- `resolveSelfVaultMountPointId` (`lib/doc-edit/path-resolver.ts`) and `getCharacterVaultStore` (`lib/file-storage/character-vault-bridge.ts`) turn a failed read into "no vault": `mount_point: "self"` then lists nothing, and an album is left out. The galleries of `lib/photos/` and the document searches of `lib/mount-index/` are soft for their other callers, and the search bar and the `#` menu (`document-text-search.ts`, `document-file-search.ts`) do not pass on the `unread` of `resolveSearchableStores`. S1.P19.
- In `lib/post-office/address.ts`, `disguiseNamed` and `originalLetter` turn a failed read into "nothing there", and a letter whose header cannot be parsed counts as one without a disguise. A letter's address is looked up in the hydrated list (`resolveCharacterByNameOrId`), which leaves out a character whose vault is broken. A character's own **Rename / Replace** (`lib/services/character-rename.service.ts`) reads with fallbacks. `loadSpeakerNames` leaves out a name it cannot read, so a lookup can say "no named participants". S1.P20.
- The search box over a character's memories is soft in its route while the CLI's action is strict: S1.P26, when `memories` is on `'throw'`.
- The Writing Assistant's context bar says that a reference is "no longer on the books" when its store or chat could not be read (`resolveConsoleContext`). It needs a word of its own for that in the answer and in the web app. No row has this yet.
- Four catches of the row's directories go on without telling their reader. No row has them. The gates of a custom tool take a fact sheet or an Inventory that could not be read for an empty one (`loadInvokerMetadata` and `loadInvokerInventory` in `custom-tools.ts`, `loadRunInventory` in `run-service.ts`), so a tool may be missing or decline without a reason. A consult whose conversation could not be read researches without it, and the researcher is not told (`readConversation` in `llm-research.ts`). The prompt section of `self_inventory` leaves out a roleplay template it could not read (`buildPromptSection`).
- A list leaves out a damaged row with a warning in the log (§8, 1), so `lookup_group` and `lookup_project` answer "no match" for one, and `lookup_character` does not count a project whose own row is damaged. No row has this: it needs the ids of what a list skipped.

### S1.P23 — 2026-12-29

The row closes no ledger item, so nothing was struck. The 360 soft calls that a scan with the type checker found in the row's directories, outside the repositories themselves, were read, with every catch there that neither throws nor answers an error. Most stay as they are: a throw is right, or the catch already names the failure and goes on with a decoration.

Eight faults were reproduced and are fixed. Each has its own issue (§6.3):

- **A move left an item's pictures behind (#1400).** `listWardrobeItemImages` and `resolvePictureRefs` (`lib/wardrobe/item-images.ts`) read in the strict scope, and `carryItemImages` reads the pictures, their subjects and their older ids before its first write. All four item families use them. A delete of a picture settles what will be current before it removes the link, there and in `item-family-images.ts`.
- **What a character carries was pruned (#1401)** when the character's row could not be read: its own tier was absent and not unread. `readTierRow` (`lib/mount-index/item-tiers.ts`) reads such a row strictly and answers an `UnreadMount` under a name. The Inventory pool uses it for the character and the chat, the Wardrobe pool for the chat. `resetInventoryToDefaults` throws a `RepositoryReadError` while `unreadMounts` names anything. It no longer clears the entry first: `equipItemsHoldingLock` takes `startOver`, plans as if nothing were carried, and one write replaces the set. It runs in the strict scope, because `setEquippedInventory` still answers false for a write that the database did not do, so a reset that fails at any step throws and leaves what was carried. An instance that it had already made for a kit stays in the vault, and the next try uses it. A failed lookup of a group's or a project's stores is not in `unreadMounts` yet: a reset, an equip or an arrival at such a moment still loses what is carried from there (S1.P17). An arrival with an unread tier that ends with nothing records no entry, so the next arrival tries again; one that found some of its defaults records those, and the reset gives the rest. S1.P17 replaces the note with its `UnreadTier`, as with `generalTierMounts`.
- **Something here whose store is broken was "not here", or ended the import (#1402)**: a member of an imported group, a file's subject, a file's project, the projects of a restore's file rows, the preview, the preserve-IDs check, and the look for an existing character (by id and by name), project or group that decides between skip, overwrite and duplicate. All ask the raw row. An overwrite of such a project or group still fails with a warning, since its store is written in place; one of a character builds a new vault.
- **The disguises of an imported chat (#1403)** lost their source store when the stores could not be read (null now means "not known", and every pointer is kept), and were left out without a warning when the chat could not be read back.
- **Pascal's line for a carried object (#1404)** needed the character's vault for a name that is on the row.
- **The image profiles sorted for a character (#1405)** needed its vault for tags that are on the row.
- **A SillyTavern import that was refused (#1406)** had made characters by then. Whatever refuses comes first: the profile, every character the mappings name, whether a seat is AI-controlled (`charactersOfMappings`), and the default roleplay template.
- **A copy into a wardrobe folder that stopped part-way (#1407)** left the copies already made, and a second try made them again. `fileItemsToFolder` carries all pictures before the first copy and takes back what it made.

One thing that S1.P22 passed on is done without an issue of its own: the wardrobe, Inventory and Atlas pools take the name of a project from its row, so a shelf of one whose store is broken no longer reads "Project". `lib/disguises/pool.ts` is still S1.P20's.

Prepared for the flips, with tests that run in the strict scope:

- A SillyTavern import that is saved is answered as saved. What the answer, the title and the memory tasks read is `readOr`; the lines fall back to those that were just put in. The file is on the list of `read-or-chokepoint.test.ts`, as `lib/import/` may not opt out otherwise.
- A picture of a wardrobe item is not drawn when the database does not answer for its wearer or its chat. The chat was taken for one with the default Concierge settings. One broken vault still costs the figure only.
- `refreshCheapModel` and `refreshLocalReachability` keep what they know, and store nothing, when the API key cannot be read. They kept "no model" and "not answering".
- The title check says why a store could not be looked up, and not that there is no such store. The vocabulary figures of an embedding profile are optional, as its counts were.

Notes of the coordinator: both are done. The import's preserve-IDs check of blobs has its test at the import, which passed before this row, as expected.

Departures:

- The reset has a strict scope of its own, although the write under it is S1.P13's: it was the one gesture that took the old set away before it wrote the new one. The other gestures keep the old set when their write fails, and are left (below). The refresh of the portrait is taken out of the scope (`withRepositoryFallbacks` in `equip-effects.ts`). The proof on a real database is `__tests__/integration/lib/inventory/reset-to-defaults.integration.test.ts`. S1.P28 takes both away.
- `carryItemImages` uses the strict scope and not `findSubjectsByLinkIdsOrThrow`, because the listing and the aliases beside it have no strict name. S1.P28 takes the scope away.
- `resolvePictureRefs` throws, and its two callers that only mark the current picture (the wardrobe pictures of a character, the list of an item's pictures) are `readOr`.
- The rule is "a failed read is not an answer that nothing is there". It is wider than this row: the sweeps, S1.P17 and the flips own it between them. The row therefore stays inside its directories and adds no gate of its own; the ratchet's `swept` list holds what it did. The change to `handlers/wardrobe-announcement.ts`, the sibling of the Pascal fix, was taken back, as the file is S1.P22's. That row has landed with the same change.
- The row is flagged n, but twelve existing suites and the shared `mock-repositories.ts` changed. In nine a mock is now `findByIdRaw`. `resolveProjectTierForChat` answers `{ mountPointIds, unread }`, so two suites read a field. Two loggers gained `child`.
- `lib/mount-index/item-tiers.ts`, `item-family-images.ts` and `item-images-route.ts` are outside the row's directories. They are the shared half of the pools and pictures of the item families, and change only with them.
- All the row's directories are in the ratchet's `swept` list. They had no `.catch(() => <literal>)` on a repository call.

What the guards do to an ordinary request: nothing, while the database answers.

Left for later rows:

- S1.P13, for the rule "a write that the database did not do is not reported as done". A search of the row's directories for calls of the repository writes that still have a fallback, outside an import (which runs in the strict scope), finds two methods, both in `lib/inventory/equip.ts`. `writeCarriedSet` drops the false of `setEquippedInventory`: `equipItems`, `unequipItems` and `pickUpItems` answer success, and Pascal says so, with nothing changed; an arrival records nothing and logs success. `dropCarriedEverywhere` and `dropCarriedByEveryone` drop that of `removeEquippedInventoryId`: an object that was given away or archived stays in the carried set. Once the two throw, a give and an archive fail after the object has moved, and a second `pickUpItems` makes a second instance. S1.P13 has to settle both.
- S1.P25: `findChatIdsCarryingInventoryId` and `findInventoryCarriers` answer none for a failed read, and the same two functions then drop nothing.
- S14.P14: the catches of `ndjson-writer.ts` and `summarizeCharacterVaults` (`quilltap-export-service.ts`). A character is still exported without memories or plugin data, and a chat without messages, when they cannot be read, and only the log says so. S14.P13: the reads of `collectUserData`. S11.P4: the memories in `executeCascadeDelete`.
- S1.P17: `ownTierOf` in the Atlas pool, the catch of `createSharedTierLoader`, and the resolvers of project and group stores (`resolveProjectMountPointIds`, `resolveGroupMountsForCharacter`), which still answer no stores for a failed read. When they do, `heldForUnreadTiers`, **Reset to defaults** and an arrival's entry take the objects of that shelf for gone. The changelog line and the sentence in `help/inventory.md` can be widened then. `resolveOperatorProjectTier` still drops `unread`; only the browser's list uses it.
- S1.P26: `resolveWearers` (`lib/wardrobe/wear-history.ts`) calls a wearer whose row could not be read "a departed character", and `wardrobe_read` tells the model that the person is no longer in the household. Two tests pin it.
- `handleWardrobeOutfitAnnouncement` reads the row alone for the name since S1.P22, and does not look at the `unread` of the pool. An outfit can therefore be announced without the pieces of a tier that could not be read (by reading, not reproduced). No row has this yet.
- `resolveWardrobeInstructions` still takes a file that could not be read for none (`readVaultFile`), so the next tier's instructions are used. S1.P16 named this row for it; it was left as it was, by the function's documented rule that it never fails the choice of an outfit. No row has this yet.
- `copyInventoryItemsToFolder`, `copyAtlasEntriesToFolder` and `copyDisguisesToFolder` make their copies one by one and take none back when a later one is refused or fails. In the Inventory a title that a tool gates on is enough, with no fault of the database. It is filed as #1408. No row has this yet.
- `carryItemImages` leaves out a picture whose bytes cannot be read, for whatever reason, and the move goes on. `readStoredFileBytes` answers null for "gone" and "failed" alike. No row has this yet.
- A SillyTavern import whose second new character, or whose chat, cannot be written still leaves the characters made before it. That is a failed write and no refusal. No row has this yet.
- A move of an outfit with copies of its pieces keeps the copies when the move itself fails after they landed (`fileItemsToFolder`): the outfit may name them by then. No row has this yet.
- A group member or a store link that could not be added by an import is only in the log (`execute.ts`). No row has this yet.
- `previous_chat` (`apply-outfit-selections.ts`) dresses a character in the default outfit when the earlier chat's outfit cannot be read. It stays by its documented rule, that nobody arrives undressed.

### S1.P10 — 2026-12-29

The row closes no ledger item of its own. L030 is fixed here all the same, because `reconcileStoreNames` is one of the callers that §6.2 moves: its test failed before the change. S1.P4 finds that part done. Nothing was struck.

Landed as planned: `every-row.ts` with `SkippedRow` and `EveryRow`; `readEvery`, `readEveryRaw`, `readEveryEvent`, `readEveryOfCharacter` and `readEveryApiKey`; `readEvery` of the disguise ledger and the held mail, in place of `findAll({ onSkipped })`, with the backup, the export and the import on it; and the six callers. A list now logs one warning for each read, with the count and up to 20 ids (§5.3): `keepSound` in `stored-row.ts`, which every list of the base classes uses.

The rule behind the callers: **a row that was left out of a list is there, and must not be treated as one that is gone.** Reproduced before the change, in `every-row-accounted-for.integration.test.ts` and in `settle-legacy-file-references.test.ts`:

- the vault of a character whose row is damaged was retired by name, and a namesake could take its name; so was every vault when the characters could not be read (L030, #1410);
- the vocabulary was fitted on what could be read of the memories and the help pages (#1411);
- a full re-embedding passed over the conversation chunks of a damaged chat, and completed without the memories, or without anything said, when a read failed (#1412);
- the embedding status of a damaged profile was deleted as that of a deleted one (#1413);
- a loose file of a project whose row is damaged was filed into Quilltap Uploads, and the step was marked done with a project or a store not looked at (#1414).

How each choice of the spec was read:

- **"A corpus that could not be read whole is not fitted" means a read that failed.** One damaged memory or help page is left out, and the fit goes on. Nothing can embed such a row, and it stays damaged until somebody mends it, so refusing for it would keep the vocabulary old for good.
- **The re-embedding says what it left out in the log**, as the last line of the job. It does not fail for the help pages, a chat's chunks or a store's chunks (S1.P22's note), because in the job child a job that throws loses all it has queued. Each chat and each store is read on its own, so one failure does not cost the ones after it.

Departures:

- `conversationChunks.readEveryOfChat` and `docMountChunks.readEveryOfMountPoint` are not in the table of §5.5. The re-embedding reads by chat and by store, and those finders still answer empty for a failed read.
- `memories.findDistinctCharacterIds` throws now, ahead of S1.P26. Its three callers (the refit, the re-embedding, the scheduled maintenance) walk the memories by it.
- A damaged character has no pointer that can be read from `readEveryRaw`, so the store names ask the pointer column (`findStorePointersOrThrow`, now `findStorePointers`: it always threw). If a damaged character has no vault that can be found there, nothing is retired in that pass.
- `reconcileStoreNames` throws on a failed read, where S1.P4 says that it skips the pass. All its callers catch. The one at start-up did not, and does now (`lib/startup/phases/server.ts`), so the steps after it still run.
- `validateSafe` and `ValidationResult` are gone: nothing used them any more. A list no longer takes an error that is not about the row for a damaged row.
- What is said of a row whose store cannot be used is the error's code and not its message, which can quote the file. The log has the reason.

What the guards do to an ordinary request: nothing, while every row can be read. With one damaged character, project or store, the pass goes on for the others; the step that settles old files stays open and runs again at each start until the row is mended.

Left for later rows:

- `findAllOrThrow` leaves out a damaged store in two places that decide by it: `storeFoldersUnderFiles` (`lib/files/stray-files.ts`) then does not protect the folder of that store from the clean-up of loose files, and `readAllInventoryRecords` (`lib/inventory/dependents.ts`) does not find the objects in it that depend on an archetype about to be deleted. Both need `readEvery()`, and a decision on what a damaged store should stop: S1.P24, which folds `findAllOrThrow`.
- `getMessages` still logs a line for each message it leaves out: S1.P25. So does `hydrateRawRows` of the memories: S1.P26.
- What a re-embedding left out is not queued again by itself, and only the log says so. No row has this.
- Nothing refuses a new caller that decides by `findAll`. S13.P28 makes `readEvery()` the only way on the large tables.

### S1.P17 — 2026-12-29

L021 was reproduced and is fixed. Nothing was struck. The proof fails one read at a time with the driver's disk error on a real instance (`reach-that-cannot-be-read.integration.test.ts`): a membership, a group or project row, its links, the chat, the character, General's id. Before the change a rollback committed the outfit without the garments of the tier and called them missing.

Landed as planned: the walks answer `TierMounts`, the four item pools and the cast pool carry `unread`, `readTiers` takes a tier's `unread` with its mounts, `requireWholeReach` throws a `ReachUnreadableError`, the catch in `createSharedTierLoader` is gone, and so are the notes of S1.P14 and S1.P23 (`GENERAL_ID_UNREAD`, `readTierRow` with `CHAT_PROJECT_UNREAD`): the pools read those rows through `readForTier`. **Reset to defaults** and an arrival's entry (S1.P23) go by the same `unreadMounts`, so they now hold back for a group's or a project's stores that could not be looked up, too. `rollbackWardrobe` answers `unverified`, the ids it put back without finding them.

Who asks for the whole reach, and why:

- the wardrobe's transfer, which takes the item from the nearest shelf that has it, and the Inventory's check of what a kit can reach (`groupLocationsForCharacter` in both, `projectLocations`);
- a save of a composite with a piece that was not found (`requireComponentsRead`): the stored `types` are made from the pieces, so an unread one cost the outfit its slots;
- `self_inventory` for groups and project stores, whose empty answer was "none";
- the scenarios of a cast's groups, for the memberships only. A group whose row cannot be read is named in the route's `unread` and the others are listed. The file picker's group stores refuse nothing and carry `unread`, as `accessible-stores` does. Both first refused whenever anything was unread, which took the sound groups away for as long as one row was damaged.

Departures:

- The types, `readForTier` and `requireWholeReach` are in a module of their own, `lib/mount-index/unread-tier.ts`, and not in the two §5.8 names. Many suites replace `tiered-mount-pool` whole.
- `UnreadTier` stands beside `UnreadMount` and does not replace it. A pool's `unread` holds both: a tier whose stores could not be listed, and a store whose files could not be read.
- The Wardrobe reads the character's own tier inside `readForTier`. The vault overlay looks up the character's row with a soft finder and takes no row for an empty wardrobe, so a failed read of that row left L021 open for the nearest tier until the rework. A failed read of the vault's files is therefore named as the `character` tier too, and not as a store.
- `readForTier` runs its read in the strict scope, because the repositories of groups, projects, characters and links are still soft (S1.P24, S1.P26). It is the one new entry of `strictScope`; S1.P28 takes it away.
- A group whose links or row cannot be read keeps what the other read gave, as a project does. The unit test said that it was dropped, over a mock that threw where the real repository answers empty.
- The project tier is passed as `TierMounts` to the wardrobe pool and everything between, where it was a list of ids. A list could not carry `unread`. That renamed a parameter in about fifteen files and their tests.
- An error that is not about a read is thrown by the walks, as `generalTierMounts` did. A few test fakes lacked a method that the walk calls and passed because the failure was swallowed.
- `resolveHistorySlots` marks an id `unread` and not `missing`. The dialog stages a return from those marks, so it would otherwise have shown the garment as left off.
- `resolvePromptAtlas` (left by S1.P16) says when the Atlas was not read whole, and the prompt then goes to the crafter, which has the style notes. It is not refused: a look from the Atlas is no guideline.

What the guards do to an ordinary request: nothing while the reads succeed. While a group's row is damaged, which does not pass by itself, `self_inventory` cannot list the groups of its members, a wardrobe item that is not in the character's own vault cannot be moved from that character's view, and titles in their Inventory are refused. The log names the group.

Left for later rows:

- S10.P11 and S10.P13: the document tools and `search` do not say that a tier was unread, and `doc_list_files` lists a group's store as an ordinary one. The same goes for the lists of Run Tool's form that come from them, and for the research of a custom tool with the reach of its chat, which only logs it. They name a store whose row is damaged (S1.P21), which is another `unread`, so the gate's list holds them by name.
- S1.P20: what a character wears is described without the garments of an unread tier, in the announcements, the scene state and the turn's prompt; a character with nothing else on is described as unclothed. Avatars and scene pictures have the same gap.
- A custom tool of a farther store is offered while a nearer tier that may switch it off is unread, and the roster's `incomplete` (S1.P21) is not set for a tier; the wardrobe tools answer "not found" for an item that may be in the unread tier. S1.P21 landed before this row, so no row has these.
- S1.P23: the dressing instructions of a farther tier are used while a nearer one is unread (it already has `readVaultFile`); an outfit is put on without a piece that is unread, and a chat's opening outfit is chosen from what could be read.
- The other readers of a character's own wardrobe (`findByCharacterId` in the character `GET`, the export's writer, the optimizer and the Brahma lookup) still get an empty list when the character's row cannot be read, and a transfer answers "not found": S1.P26, which makes that finder throw.
- The Wardrobe dialog does not show `unverified`, and the document picker does not show `unread`. New Chat (`new-chat-store.ts`) and the Salon's scenario control (`chat-scenario-control.ts`) show neither the failed request for group scenarios nor its `unread`, and the file picker (`library-file-picker.ts`) shows neither for the group stores: the group's section is absent without a word. No row has these.

### S1.P15 — 2026-12-29

The row closes no ledger item, so nothing was struck. Its tests failed before the change: the reader and its `require` over a real table, the settings route, the log lines, and each kind of caller below.

Landed as planned: `getInstanceSettings` throws a `RepositoryReadError` on a failed read and takes `require`, whose damaged field is an `InvalidSettingError`; `getInstanceSettingsOrThrow` is gone (`getDataRetentionSettingsOrThrow` went with S1.P14); `read-or-chokepoint.test.ts` refuses `readOr` around a read with `require`; the ratchet counts the catches of `lib/instance-settings/` that do not throw (eight, each a parse that answers "damaged" or "not done").

Left by S2.P1 and done here:

- No log line quotes a stored preference, on a read or a save. One warning for each damaged key gives the key, the bad fields and the length.
- `readInstanceSettingsForEdit` answers the good fields of a damaged preference, and `updateInstanceSettings` answers the same. The `GET` of the chat settings uses it, and has lost its own catch, so a failed read is the middleware's 503. The theme preference's `GET` and the auto-lock's minutes use it too, so that the lock runs as its card shows it. `settingsToChange` became an argument of `assembleInstanceSettings`.

**What requires what.** §8 item 10 stands: a turn, a regenerated reply, a post nobody answers and a Courier reply require nothing. Outside a turn a reader names what a default would mislead:

| Preference | Required by |
|---|---|
| `conciergeSettings` | the item pictures, the avatar preview and the retry of a picture, a retry of a reply on the uncensored desk, the voice preview and a researched consult of an Unmoderated chat, the auto-switch, the duty check at a refusal, the scan of the chats and its trigger, the state of a new chat, the route of a history draft, consolidation on a profile named for it |
| `cheapLLMSettings` | the title a person asks for or an import asks for, the recall replay, the wardrobe's prompt review, the head-and-shoulders backfill, the profile of an extraction by hand |
| both (`MODEL_ROUTE_PREFERENCES`) | extraction, consolidation, the summary fold wherever it is started, the pre-compression after a reply, the title, scene and classification jobs, a custom tool's consult, and the pictures whose prompt the background model may word or check: the dialog's route, the image tool, the portraits, the scene pictures and backdrops |
| `wardrobeImageSettings` | the profile that draws the picture of a garment, a disguise, or an Inventory or Atlas item, unless one was picked for that picture |
| `imageDescriptionProfileId` | the profile that describes a picture: after an upload, for an attachment, for a chat model that cannot see, for `describe_image`, and for the wardrobe's image analysis unless one was picked |
| `autonomousRoomSettings` | the room's turn, the schedule tick, a start by hand, an edit that gives a room destructive tools and a new room made with them |
| `llmLoggingSettings` | the log clean-up and what the Almanack says of it |
| `memoryCascadePreferences` | what becomes of the memories of a regenerated line; they are kept when the choice is not known |

`required-preferences-chokepoint.test.ts` is a gate the plan did not have. The rule is: a read of the preferences names each one whose default would choose for the operator where something goes, what it may cost or do, or what is deleted. The door is `require`, and the first fence lists **every** read in `lib/` and `server/` that requires nothing, with the reason (37 in 28 files). At first it looked only at files that named one of five preferences, and so could not see the two in the table that name a picture's provider; reading all 37 found those two and no other. A second fence there refuses a file that builds the background model's selection from a read that requires something else. A third refuses a `trigger…`, an `enqueue…` or a detached run that is handed a choice of the background model or of the Concierge. The rule is: work that nobody waits for chooses its model from preferences it has read and required itself, never from a turn's copy. The search for it, over every start of such work in `lib/` and `server/`, found two places that took a turn's choice, the summary fold and the pre-compression, and both now read for themselves. Three more calls only say that there are cheap-model settings; the fence lists them. The picture description after an upload reads for itself.

Beyond the plan, in the same class:

- `readExtractionSettings` (`lib/memory/settings.ts`) is the read of every extraction job, the five memory settings and the two that choose the model. The four places that remove memories for a job to write again make it first, as S1.P14 had them do for the five. The `409` names the card, also when no seat has a profile and the read that looks for one meets the damage. `queue-memories` refuses with it too, where it queued jobs that would all fail.
- The summary fold took the turn's copy of the settings, in which a damaged one is already its default. `runContextSummaryFold` now reads `MODEL_ROUTE_PREFERENCES` itself, and no caller hands it any: a reply, a help chat, a console, the Courier, a room and an import all come through it. A damaged one asks no model and stores no summary; the next reply asks again, and the log has a line each time.
- The pre-compression that starts after a saved reply (`triggerAsyncCompression`) took the turn's model and Concierge policy. It is now handed neither, and `AsyncCompressionOptions` has no field for them; `resolvePassRoute` reads both preferences inside the detached run. While one is damaged or cannot be read, nothing is sent, the log has a line, and the cache is left as if the pass had not begun: the summary made before stays in use, and the next reply asks again. A turn that then has no usable summary compresses in line on the default model, as part of the turn (§8 item 10).
- Consolidation with a damaged route leaves its clusters for a later run and reports `setting-damaged`; demotion, retirement and the mirror use no model and run. A failed read still fails the run.
- The report shown when a message is edited goes on without the profile: it says what was read and remembered, and offers no regenerate.
- The image tool requires both settings inside a turn as well. A picture is not the reply: the tool call fails with its reason, and the turn goes on.
- The image request that §9 (S1.P18) left open requires the Concierge's settings and has no default. The image tool had the same catch and has lost it, and with it the one that took a chat it could not read for a Moderated one.
- Reads moved before the change they answer for: a new chat's Concierge state (a failure left a chat half cast) and the agent-mode switch (a saved change was reported as failed).
- Reads after something is saved or paid for go on: an imported chat keeps its title (its fold asks no model), a fold's title asks for no new background, and an arriving character is dressed on the default model.
- The Almanack prints no default for preferences it could not read.
- A damaged choice of describer is answered by `generateImageDescription` as a picture without a description, with the card to open, and not as an error: a turn (§8 item 10), an upload and an attachment all go on without one. The wardrobe's image analysis answers `409` with the same sentence, and its list of profiles still opens, with none named as usual. Calliope's picture gate, which names the describer before anything is stored, does not catch it: nothing is sent.
- An edit of a room that does not give it the tools requires nothing, because the dialog sends every field each time. A room that already has them keeps them; its turn reads the ceiling itself.
- `resolveCastingDefaults` requires nothing: the Add Character dialog reads it too. `castChat` requires the Concierge's settings before there is a chat.
- An import asked for memories reads `readExtractionSettings` before it queues any. When they cannot be read it keeps the chat and answers no count, so the wizard offers the dialog, whose `409` names the card.
- Three settings cards drew their defaults when the row could not be read: Core Whisper, Auto-Lock, and the default template of the Roleplay Templates card. They now draw inside `qt-with-chat-settings`, and a fence in the same test holds every card under `settings-cards/` to it.

What the throws do to an ordinary request: nothing while the settings can be read. While the Concierge's or the background model's settings are damaged, summaries, titles, scene tracking and memories stop for every chat, their jobs end as failed, and turns go on. Changing any field on the card repairs the whole setting.

Left for later rows:

- The cards of these preferences do not say that a value was damaged, as the cards of the other settings do since S1.P14. The person learns it from the failed action, the help pages and the log. It needs a flag beside the settings in the `GET` and a line on each card. No row has this yet.
- The answer to a damaged setting outside the memory actions is the middleware's sentence for a damaged row, which names the key only in `details`. The developer's dry run of an extraction answers the same way. An edit that gives a room destructive tools answers the route's own plain `500`, without the reason. A wardrobe tool that is asked for a picture while `wardrobeImageSettings` is damaged says that the operator has not allowed pictures. No row has this yet.
- `castChat` stores `runDestructiveToolsAllowed` as asked and does not hold it to the ceiling, as an edit of the room does. The room's turn applies the ceiling, so nothing runs past it. No row has this yet.
- S1.P20: `seatArrivals` still reads the chat after the seat is saved, so once that read throws a join is reported as failed with the seat in place.

### S1.P19 — 2026-12-29

The row closes no ledger item, so nothing was struck. All 410 soft calls that a scan with the type checker found in the thirteen directories were read, with their catches that do not throw, and the reads that follow a write. Most stay as they are: once the finders throw, "is this path free", "is this folder empty" and "which file is at this path" are refused where they are asked, and the catches around them either name the failure or were written for that throw.

What changed falls under four rules. Each fault was reproduced in `failed-reads-in-stores.integration.test.ts` on a real instance, or in the unit suite named, before it was changed, and is in the CHANGELOG:

- **"Could not be read" is not "none".** `getCharacterVaultStore`, `getProjectDocumentStore`, `resolveInstanceStore` and `resolveSelfVaultMountPointId` have lost their catches and read in the strict scope, so an upload is not filed beside the file it replaces and `self` is not "no personal vault". The archived vaults (`getArchivedCharacterVaultMountPointIds`) are read strictly too: the catch in `resolveSearchableStores` that leaves every vault out was written for a throw that could not come. `findUncensoredImages` throws, for the collage, which is now its one caller outside its module; every gallery's badge, `GET /api/v1/images` and the wardrobe pictures among them, asks the new `findUncensoredBadges`. `scanAllMountPoints` takes its list from `findEnabledWithUnread` and reports a store that it could not read, in its results and in the count of errors that it logs; its callers do not use the results. A damaged row does not say what backs its store, so the pass over the database stores reports it and the pass over the folders on disk does not.
- **What a write needs is read before the first write.** `moveDatabaseFolder` moved the folder's row, read the files softly and left them behind. It now lists them before it makes the destination's parent.
- **An owner's row answers for its name, tags and pointers.** The albums and rolls of a character, the byline of a saved picture, the tags a file inherits, the headings of the album list and the document picker, and the question whether an owner of item folders is there no longer read the store.
- **A read after the write fills in the answer and does not fail it.** 14 calls are `readOr`, among them the check after a delete, the ids of a stored file, the group of a new hard link and the store after a conversion. While the finders are soft these change nothing; their tests run in the strict scope. The three that ask, after a picture is removed, whether another link holds its bytes count the links in SQL, as the gate of S13.P15 asks, so their lines are gone from `architecture/count-by-length.json`.

The coordinator's notes:

1. Left as it is. While the mount index is degraded each joined link finder logs one error line for each call. S1.P24 makes those reads throw, and a caller then ends at its first one, so a second door for the log would last a few rows only. How many lines a degraded instance writes was not measured.
2. Done; S1.P14 had taken the catch away, and the read of the store's row is now strict. Both bridges and `restoreWardrobeItem` pass the reason on.
3. and 6. Done for the two saves that S1.P30 left. `readPhotoLinkSummaryBySha256` takes `onlyIn`, the store that is saved to. Without it, a damaged store or a drive that is away would have refused the save of every picture that also lies there.
4. Done. `loadCollagePool` passes the throw on, and `lookup_pictures` names the album it could not read.
5. Done. `dissociateCharacters` reads through a function that logs and goes on.

Left to this row by earlier ones: the search bar, the search window and the `#` menu pass on what `resolveSearchableStores` could not read (S1.P21), so the row has the flag W too.

Two rules turned up one more place at each reading, and each was then looked for in the whole tree:

- **A search of every store says which it left out.** This one fits in the row. The gate is `__tests__/unit/architecture/search-says-what-it-left-out.test.ts`, with no exceptions. It finds seven calls: the five of `resolveSearchableStores` (the two searches by text, the semantic-search route, `search_scriptorium`, Search & Replace) and the two routes that hand on what a search by text answers. One was silent: `searchDocumentChunks` resolved the stores itself when it was given none, and dropped the rest. It has no default scope now; its type asks for the stores or a project. `POST /api/v1/mount-points?action=semantic-search`, which alone used the default, resolves them and answers `unreadStores` and `vaultsUnread`, and `quilltap stores grep --semantic` warns. So the row touches the CLI too (flag C); nothing was published.
- **An owner's name and pointers are asked of the row.** This one is wider than the row: more than two hundred calls of `findById` and `findAll` read a character or a project whole, most of them in directories of other rows. Only the thirteen directories were changed. The two lists of a chat are left (below), and the CHANGELOG says so.

Departures:

- **`resolveImageProfileForChat` was read and left** (S1.P22 named it for this row). The project's default image profile is in the project's store and not on its row. Going on to the next profile would send the picture's prompt to a provider that the person did not choose, and S1.P14 refused the same for a history's model. The request fails and names the project.
- The gate `one-damaged-row.test.ts` has all thirteen directories as roots now, with an allowance and a reason for each loop that stays. It found the pass over uploads without text, which one damaged store ended at every start, and the list of an owner's linked stores. That list goes through `readEach`, and `GET` answers `unread` beside it.
- Files outside the directories: `managedFieldNoteFor` (`lib/tools/handlers/doc-edit/shared.ts`) makes a note after a write, and the album list of a chat asks for each participant's vault; both take `readOr` now that the lookup throws. `lib/ui/search.ts`, `lib/schemas/search.types.ts`, two routes, the web app's search and a comment in `lib/dynamic-backgrounds/eligibility.ts` changed with what they show.
- `writeStoreFile` of the sync takes the stored hash from the write and reads nothing again.
- `architecture/repository-failures.json` has eight more strict scopes and one more strict name, which S1.P24, S1.P26 and S1.P28 take away. Its eleven catches into a literal in these directories are gone, and all thirteen are in `swept`. `refreshStatsInBackground` (`lib/mount-index/refresh-stats.ts`) is the recount after a write that logs its failure.
- Twenty-three existing test files changed: a stand-in answers the row's read, a case that pinned "a failed read is none" asks for the throw, or a search by meaning names its stores.

What the guards do to an ordinary request: nothing, while the database answers. While it does not, an upload, an album save, a folder move and a document tool addressed to `self` are refused, and can be tried again.

Left for later rows:

- No row has these two (S1.P18 swept `server/routes`): `handleGetPhotoAlbums` (`photo-albums.ts`) and `handleAccessibleStores` in its default mode (`documents.ts`), both under `server/routes/v1/chats/[id]/actions/`, read a participant whole for the name, so a vault with a damaged file is listed under the store's name. `findByIdRaw` inside the `readOr` that is there mends both. By reading, not reproduced.
- S1.P20, which has `lib/dynamic-backgrounds`: `filterForCollage` still reads the subjects and the chats of a picture without a record softly, so a failed read there lets it into a collage; and `loadProjectCandidates` reads the project whole, so one with a broken store has no collage.
- S1.P20 (`lib/chat-files.ts`): `projectOwnStoreId` (`lib/projects/project-file-stats.ts`) answers null for a failed lookup, which suits its file counts. `findProjectHoldings` decides by it whether a chat attachment repeats a file of the project, and offers no conflict then. The strict form is `readProjectOwnStoreId`, which S14.P14 made for the export of stored files; until the finders throw it needs a strict scope around it, as the export has.
- S1.P24: `documentHiddenFromCharacters`, `folderHasContents` and the checks for a free path and a held upload are right once the finders throw, and not before.
- No row has these. The page of a project or group does not show the `unread` of its linked stores, and the `#` menu says that stores went unsearched only when it has nothing to list. A picture woven into a chat's prose, or a portrait, that cannot be read is left out of `listChatGallery` in the strict form too. `saveToCharacterGallery` and `saveToUserGallery` write the chunks of the picture's text after the picture is filed, so a failure there reports a saved picture as failed (by reading, not reproduced). `readStoredFileBytes` answers null for a file that is gone and for one that could not be read (S1.P23's entry).

### S1.P12 — 2026-12-29

L010 and L013 were reproduced and are fixed. Nothing was struck.

Landed as planned: every write the phase names throws when it fails (`safeWrite`, or `withRawDb` in the mode `'write'`). `deleteDatabaseDocument` emits and answers true only when a link went, or when the job child has buffered the delete. The callers were read. The message routes answer 500 for a failed save, and 404 for a null. The re-list in `archive-service.ts` stays, with its comment corrected. The ratchet's counts went down in five places, and `doc-mount-file-links` has no fallback left in a write.

Beyond the plan, in the same class:

- What follows a write of lines is not part of its answer, for an edit as for a delete (`afterLinesWritten`). A delete whose counters could not be stored had answered 0.
- `updateDescription` and `updateExtractedText` answered null and false for a failed write, and now throw. The update itself asks whether the link still holds the blob. The caption's answer still comes from a read made before the write (S1.P16), and a failure of that read throws as well.
- `deleteWardrobeItemImageLink` announced a delete that had not been made. It now goes by the same rule as `deleteDatabaseDocument`.
- `copyDatabaseFile` takes its copy back when it cannot be made a hard link. Otherwise the error would leave a file in the way of the next try.

Where a caller now catches, because the failure is not its own:

- A bulk re-attribution goes on with the other lines, and throws the first failure when no line moved.
- `extractBlobText` never throws, as before: the file is stored.
- A hard link on disk stands when its group cannot be recorded, with a warning, as it already did when an index entry was missing.
- A deconversion is done when only the sweep of the database copies failed. The daily pass sweeps again.
- The import keeps a file whose extracted text could not be stored, and warns. When the attachments of one message cannot be updated, it goes on with the other messages of the chat and warns once for the chat.
- A summary fold posts the new summary's whisper although the old one could not be swept (`trySweepSummaryWhispers`, which a withdrawal uses too). The next fold sweeps what stayed.
- A scan goes on when the entry of a file that is gone cannot be deleted. It names the entry in its errors, as it does for a file that it could not index, and finishes. The folder watcher does the same for the files of a folder that left, with a warning in the log. The entry stays until a later scan can delete it.
- `finishExtractionJob` writes its debug lines only on a line the transcript holds. The write is buffered, and for a damaged line it would now fail the job, its memories with it, at every try.

Where stopping is the safe answer: a conversion of a folder store into the database is refused when the entry of a file that is gone cannot be deleted. It still goes through the other files, and then leaves the store folder-backed with that file among its errors, as for any file it could not account for. The prune of an archived character's vault ends at the first failed delete and reports an incomplete prune.

Departures:

- The test of the failing update does not use a trigger that aborts it. That is a constraint error, which S1.P9 already lets through any fallback, so the test would have passed before the fix. The database is locked by another connection instead (`__tests__/helpers/locked-database.ts`), or a statement is refused with the driver's own error.
- A message that does not fit its schema with the changes made to it is an `InvalidRowError`, whether the patch or the stored row is at fault. S1.P9 chose that.
- `deleteWardrobeItemImageLink` now branches on what the delete answers, so the fence on what a buffered write returns has one more allowance: the function refuses to run in the job child. That fence does not see a repository or an answer that is destructured, nor a variable assigned after it is declared, so both deletes hold the answer in a `const` of their own. The allowance for `deleteDatabaseDocument` is still needed.
- `deleteMessagesByIds` no longer reads the chat before it stores the counters: `update` answers null for a chat that has gone, and throws for one it cannot read, which is logged. S1.P11 had left that soft read to this row. `addMessage` still has its own.
- `docMountChunks.delete` already threw when the delete failed. What it hid was the failed read before it, after which the store's cached chunks stayed.

What the change does to an ordinary request: nothing, unless a write fails. In a job, a failed write of these now rolls its partition back and fails the job, or drops the store changes of an autonomous turn with a notice, where the rest of the batch used to commit.

Left for later rows:

- The reads before these writes still have their fallback. A message, or a file's link, that cannot be read is still a 404 or "not there": S1.P24 for the stores and S1.P25 for the messages.
- `announceTranscriptChange` keeps its fallback, the last one in a write of `chats-messages.ops.ts`: S1.P13.
- The two Courier actions and the danger-flag override (`server/routes/v1/chats/[id]/messages/[messageId]/route.ts`) and `recordProposalDecision` do not look at a null, so they report success for a line deleted meanwhile.

### S1.P20 — 2026-12-29

The row closes no ledger item, so nothing was struck. All 372 soft calls in the nine directories were read, by the method of §1, with every catch around them. Most stay plain reads, for which a throw is right. 40 new `readOr` calls in 19 files say what may go missing, and the directories are on the ratchet's `swept` list. No existing test was changed; three test files gained a case.

The method had to be widened. `characters.findById` and `projects.findById` answer null for a failed query, but throw for a damaged store, because the overlay runs outside the guard. So a bare read of one for a name was a fault already, and one damaged `properties.json` is enough to show it. These were reproduced and are fixed (S1.P19 and S1.P22 landed first, and had mended some of them):

- **A chat with one damaged vault did not open** (#1439), and the answer to a change of its cast failed (`chat-enrichment.service.ts`). The seat is answered with `character: null`, for which `ParticipantCard` draws no card; the strip shows "Unknown", and the turn of such a seat still fails.
- **The chat's document picker and album list** open since S1.P19, but showed a damaged vault under the store's name (`handleAccessibleStores`, `handleGetPhotoAlbums`). They read the name from the row now, inside the `readOr` that was there. The other GET actions of a chat were run against a damaged vault, project store and group store, and answered.
- **The offer of a scene close failed** (#1439) for one damaged group store (`scopesOnOffer`). The name is read raw, so the group stays on offer, as a project with a damaged store does: the close writes to the store, which is there.
- **A project whose store cannot be read ended every turn of its chats** (#1440) (`processMessage`), and cost the opening briefing the general store and the Lantern its notice. A damaged vault of the operator's own character ended the turn too (`resolveUserIdentity`); the steps after it would have taken the operator for the one other character they play, so the seat's name is asked instead, which needs no vault. In a help chat, one character's vault kept the other from answering.
- **The scene named a disguised seat by its own name** (#1441) when the character could not be read (`outwardSceneOverlay`): the ledger has the face, and is now asked first. When the room cannot be read at all, the scene is left out and the stored one no longer stands.
- **An answer to a disguise's letter was refused as "no such recipient"** (#1442) when the disguise ledger could not be read (`disguiseNamed`, `address.ts`). In the same file, an answer to a letter addressed to a disguise is no longer signed with the wearer's own name when that letter cannot be read. **Compose Mail** still refuses the recipient, because it asks `loadDisguiseLedger` first (S1.P8).
- **Storyteller mode chained on** (#1443) after a nudge when the chat could not be read (`handleSendMessage`).

Prepared for the flips, and tested in the strict scope:

- The reads after a reply is written or saved: `shouldChainNext`, `endsTurnsRound`, the finalizer's next speaker, the transcript an answer is checked against. They log and end the chain, or skip the check. These are catches of `isUnreadableError` and not `readOr`, because the answer decides something.
- A scene close whose embedding profile cannot be read queues the memories. It said that no profile is set.
- `resolveSceneStretch` and the two cost breakdowns no longer turn a failure into "gone" or zero.
- A character rename says which memories or titles could not be read again, and goes on.
- A store that cannot be read costs Prospero's list that store and not the list.

When the chat named with a picture cannot be read, only the ordinary describer is asked (`getUncensoredImageDescriptionProfile`).

Departures:

- `enrichChatsForList` reads its characters plainly, and `enrichTags` the chats' own tags. Both kinds of tags decide which chats are hidden, so the list fails when either cannot be read.
- `prepareScenePicture` is as S1.P16 left it. The row had made the picture without a character whose vault cannot be read. The rule is now that no picture is made without guidance that could not be read, and such a character's depiction guidelines are part of it. A test of this row holds that the picture is refused.
- Step 13 of `story-background.ts`, which reads the project after the picture is stored, needed nothing: S1.P22 has given it a `readOr`.
- When the chat cannot be read back after its Concierge state is applied at casting (`applyRequestedConciergeState`), the answer gives the state it was made with. The page reads the chat again.
- `lib/disguises/ledger-loader.ts`, `vault-privacy.ts` and `lib/characters/outward/cast.ts` were left as they are: S1.P8 owns their catches.

What the change does to an ordinary request: nothing. A chat, project or character that can be read is read as before.

Left for later rows:

- Private findings: see .claude/plans/.
- S1.P26: in `server/routes/v1/chats/[id]/helpers.ts` the seat's character is read with `findById` for the Host's announcement. With a damaged vault a change of status is saved and answered with an error, and a removal is refused, because it reads the name first. `skipUserTurn` (`actions/turn.ts`) refuses the skip of such a seat. A seat with `character: null` has no card, so it cannot be silenced or removed from the drawer.
- S1.P8: once `loadDisguiseLedger` throws, `outwardSceneOverlay` leaves the scene out, which its test already covers.
- S1.P25: `disguiseTimeline`'s reads throw the driver's error and not a `RepositoryReadError`, so a route answers a 500 for them and `readOr` does not cover them.
- S1.P27: `resolveBrahmaConnectionProfileForProject` and `settingProfile` have to be read again when the connection finders throw. With the LLM logs away, `assessMessageEditImpact` will fail for want of one count.
- S1.P7: in `fileClose`, a failure in `moveSweepCursorsPast` or after it is reported as a failed close, though the close is stored.
- Rows that landed while this one waited passed these on to it, and they are still open: the read of the chat in `seatArrivals` after the seat is saved (S1.P15); `loadProjectCandidates` and `filterForCollage` in `lib/dynamic-backgrounds`, and `findProjectHoldings` in `lib/chat-files.ts` (S1.P19); the whole read of a project or group for its name in `resolveStandingFacts` and `lib/disguises/pool.ts`, and the lookup of a letter's address in the hydrated list (S1.P22); an outfit described without the garments of an unread tier (S1.P17). `enrichSavedSeat` in `handlers/put.ts` can go now that the enrichment goes on without a detail (S1.P18). No row has these.

### S1.P6, 2026-12-31

L026, L027 and L028 are closed. Each failed in a test first; none was struck.

- **The help files (L026).** A page whose file cannot be read, or looked at, keeps its row and its search data as they are. `findMarkdownFiles` looks at each entry by itself; a page at or under an entry that could not be examined (a folder that cannot be listed, anything whose `stat` fails) keeps its row too. The rest is synced and pruned as usual. Both are warnings with the path and the code, and count in `failed`. `ENOENT` and `ENOTDIR` still mean gone. Nothing asks again within the process: the next start or full reindex does.
- **The help index (L028).** `HelpDocsRepository.findAll` throws. The sync ends before its first write, and `ensureHelpDocsSynced` forgets the run, so the first use of help after the start runs it again. In a full reindex the help pages go on the list of what was left out, and the rest goes on.
- **The history files (L027).** `readHistoryDocument` answers null for no file, and for a store that is gone or switched off. It throws for anything else. A failing disk, a store row that is damaged, and a store whose folder is away, where every file reads as missing, are a `HistoryDocumentUnreadableError` (`READ_FAILED`, so a route answers 503). An error that says already that something could not be read keeps its name: a failed query is a `RepositoryReadError` (also a 503), and a damaged document row an `InvalidRowError` (`INVALID_ROW`, a 500). A mistake in our own code is thrown as it is. It reads in the strict scope. A sweep fails before it asks a model, files nothing and leaves its cursors; the job has its three attempts and then waits for the next daily pass or **Sweep now**. No standing facts are proposed.
- **A scene close that amends several histories.** `proposeCloseStanding` reads every file before it asks the model. A history is left out when its file, its own row or the row of its project or group cannot be read. It is named in the answer's `unread` with a plain reason, and the others get their proposals. `resolveHistoryOwnerStore` finds the store in the strict scope unless it is to make one: an owner whose row could not be read was an owner with no store, so a proposal was drafted from an empty text, and filing it could replace the facts. With `ensure` the answer is still null, and each caller refuses. The first commit of this row let one unreadable file reject the whole action, after the model had been paid. The dialog shows what was left out. The other loops over histories already kept a failure to itself: `resolveStandingFacts` (a catch for each), `fileClose` (a catch for each scope) and `findHistoriesDueForSweep`; a sweep job, the history card and an accepted proposal have one history each.

Departures:

- `helpDocChunks.countByDoc` throws too. It answered an empty map for a failed read, and `reconcileHelpDocs` then sliced every page again, which removes the sections and their vectors.
- The history card goes on without the standing facts when their file cannot be read (`readOr`), because the same view is the answer to a saved change. It shows 0 words, as it did before.
- The sweep is tested on a real instance (`unreadable-history-files.integration.test.ts`) and not in `history-sweep-run.test.ts`, which replaces the store module, so a rejected read there would have passed before the fix.
- `help/histories.md` says what a sweep does when a file cannot be read.

Left for later rows:

- S1.P27: a help page whose row is damaged is left out by `findAll`, so the sync makes it again and the unique path refuses it; in the job child that refusal comes when the batch is replayed. `findAllWithEmbeddings` of the pages and of their sections, and the profiles and users that `enqueueHelpDocEmbeddings` reads, still answer empty for a failed read. `handleHelpDocEmbedding` takes a failed read of its page for a page that was dropped, and removes its status row; the next start queues the page again.
- S1.P25 and S1.P26: a sweep whose list of chats (`chats.findAll`) or of group members (`groupCharacterMembers.findByGroupId`) cannot be read finds no source and marks the history as swept. Its cursors stay, so nothing is lost.
- S1.P7: when a close cannot read the standing facts, `fileClose` counts it in `standingConflicts`, and the dialog says that they changed meanwhile.
- No row: `HelpSearch` keeps the pages it has loaded, so if the second run fails too and the pages can be read just after it, the index waits for the next start.
- No row: when the standing facts cannot be read, the history card shows a pending proposal against an empty current text, and cannot say why.
- S1.P26: `projects.findByIdRaw` and `groups.findByIdRaw` still answer null for a row that could not be read. The history card and `startHistory` then say that there is no such project or group (a 404), `scopesOnOffer` leaves the group out of the close dialog, a filing with `ensure` says that the history has no store, and `resolveStandingFacts`, which reads them hydrated, leaves the facts out of a prompt with no word in the log. None of these writes, drafts or asks a model.
- S1.P7: the last step of the close dialog still says that an item is filed to a history whose folder is away. No row: `fileClose` accepts a proposal with no base over a current file of six lines or fewer.
- The decision that a store that is switched off is frozen and still readable landed the same day (S9.P33, part 1) and turned round what this row held for a database store: a frozen store's history files are read like any other. A folder store that is switched off and was never scanned is out of sight and still reads as nothing. The test in `unreadable-history-files.integration.test.ts` holds both.

### S1.P7, 2026-12-31

L007 is closed. It failed in tests first (21 integration cases and 18 of the dialog's 41); nothing was struck.

- **What landed.** `fileClose` answers three more fields with the close kept and the status 200: `failed` (histories that did not get their entry, or not all of it), `standingFailed` (standing facts that were not written; `standingConflicts` now holds only a file that really changed after it was read) and `sweepsUntold`. One function, `leftOutReason`, makes the sentence a person reads for `unread`, `failed` and `standingFailed`; it never carries a driver's words or a path. A new action, `POST ?action=scene-close-refile` with `{ sceneCloseId }`, files what was not filed and only that, under a keyed lock per close that `fileClose` takes for its filing too. An entry file whose row cannot be written is taken back. A step that fails after the close is stored no longer fails the request.
- **The page.** The Close the scene dialog has a fourth step, reached only when something is left undone. It names each failure with its reason in one alert region, offers **Try again** when another try can mend something and **Done** always, and takes the focus so that Escape reaches the dialog.
- **Departures from this entry.** The entry said `name`; the field is `label`, the shape the `unread` list has since S1.P6. "Already filed" is the sum of the `itemCount`s of the close's entry rows for a history, so a refile also goes on where a long entry broke off. A refile neither reads nor writes `standing.md`: the record does not hold that text, and the dialog says the change must be written by hand. The sweep cursors move also for a history that failed, so that a sweep does not file what the person kept to the witnesses; **Try again** is the only way back for the entry, and the dialog says so. The second try does not use `injectMutation`: it uses the request helper and `busy` flag of the dialog's other two requests, so that a second click that comes at once is stopped.
- **Left.** `removeLatestClose` does not take the lock, so removing a close while a refile of it runs in a second window can file an entry for a close that was struck out. No test holds the lock around `fileClose`'s own filing, a refile's realtime message, or the day taken from the stretch's end. An error toast can cover the dialog's buttons in a narrow window.

### S1.P8, 2026-12-31

L003 and L004 are closed. Each failed in a test first; none was struck. S1.P21 had done part of L003, and the rest is done here.

- **A store's chunks (L003).** `findAllWithEmbeddingsByMountPointIds` throws, so `mount-chunk-cache.ts` needs the strict scope no longer. `getChunksForMountPoints` throws and keeps nothing of the store that failed; the stores read before it stay. `searchDocumentChunks` asks for one store at a time, leaves out one that could not be read, with a warning, and searches the others. When none could be read it throws: "nothing found" would be untrue. In the strict scope any failure throws, as before.
- **The ledger (L004).** `loadDisguiseLedger` throws, and `findByChatId` answers a `RepositoryReadError` for a failed read, so a route answers 503 and `readOr` covers it. `loadOutwardCast` throws for the ledger and for the characters, which it reads in the strict scope. One character with a damaged vault still costs only its own seat, and a disguised seat not even that. The three functions of `vault-privacy.ts` have lost their catches.
- **What stands on them.** `loadUserBinding` and `loadSeatNameTerms` answered null for a failure, and their callers took the character's own name for null. They throw now. So does `disguiseNamesKnownTo`, whose "no names" filed a memory of the wearer under the holder; admission keeps the subject that was proposed.

Every reader was read: the 17 calls of `loadDisguiseLedger` in 11 files (the row says 16 in 10), 32 of `loadOutwardCast`, 3 of `loadUserBinding`, 48 of the names, and the five of `vault-privacy.ts` and `memory-names.ts`. Most needed nothing: the turn, the tool call, the request or the job fails before it writes, and asking again works. These did:

- **After a reply is written.** `toolWhisperContextFor` keeps a vault read with the calling seat and the operator, whether or not the seat is disguised, so a reply and the tools that ran are not lost. The answer check is left out (`maybeConfirmAnswer`), and the names are read only when there is something to check. The next speaker goes unnamed and the chain goes on (`seatNameInForce`, turn orchestrator). The Courier reads the seat's name before it parks the turn.
- **The Librarian's line** named the character when the chat or the ledger could not be read (`seatNameInForce`, `doc-edit/shared.ts`). It says "A character".
- **The Host's welcome and join note** leave `{{user}}` as written, as they did for a chat that could not be read.
- **A letter** is not signed when the chat cannot be read, either (`postalIdentityFor`).
- **A Staff row about a vault** is not posted when the wearer's row or the store's name cannot be read (`narrowRowNamingDisguisedVault`): both reads answered "nothing", which left the row public.
- **Stored prompts.** A turn uses a stored stack as it stands and builds its own only when there is none. So after a change of scene, prompt, player or face, a failed compile left the old one in use for good, and the comments said otherwise. The compiler now drops each stack that it could not compile anew, compiles the other seats, and then throws. The callers that catch it (the scene, the participant update, the fan-out, the change of face, the opening and the arrival) need do nothing. The fan-out compiles a seat even when it could not prepare it, and reads the chat again before each seat: from the row as it was, a second seat of the same character put the first one's old stack back.
- **A chat's opening.** A failed read of the room or the ledger closed the opening for good, with nobody welcomed or the operator not introduced, in a chat without disguises too. When a phase throws one, `walkPhases` now puts it back to `'pending'` with the finished phases on record, as for a lock, and throws. Nothing resumes it by itself: the next open of the chat does, the next send, or the next start of the room's run. One attempt per request is all there is.
- **Lines after a seat is saved.** `seatArrival` answers the ledger it leaves, and the join note and the room's conversion notice name the seat from it. An update that hands a seat of an autonomous room to the operator reads what it will announce before the room is converted (`readParticipantNotice`). A continuation names those left behind from the ledger that casting read.
- **One bad room, chat or character.** An autonomous room that cannot be read is left for the next schedule tick, and the others start. The tick runs in the job child and the start in the parent, so a failed read now keeps its code over host-RPC (`reviveError`), where it arrived as a plain error. The history sweep leaves a chat whose speakers cannot be named for its next run, and files the others. A help character who cannot be named costs that character's turn alone.
- **What is said of it.** `publicErrorMessage` tells a repository's failed read, and a database that is not open, as one plain sentence each, so a tool's answer to a model names no table and quotes no driver. The notice about a later character's failed turn is told the same way. An unreadable error written to be told keeps its own sentence. A merge that fails on a read answers 503 `READ_FAILED`.
- **Seating somebody.** A loader that throws once the seat is saved would leave the seat in the room as itself, and before this row a failed read did that silently. A join and a merge now read the ledgers first and hand them in (`readArrivalDisguises`; the type of `SeatArrivalOptions` asks for it), so the seat is not added. `castChat` reads a continuation's source ledger before it makes the chat; `carryDisguises` copies the rows from it, before the replay and whatever becomes of the replay. A new chat's own ledger is not read at casting at all. A merge in which nobody came across because of a failed read fails, and no longer says "already present". A room that cannot be read refuses no arriving disguise: it is worn unchecked.

The integration test `ledger-unreadable-while-seating.integration.test.ts` fails each read of the ledger in turn during a cast, an opening, a join, a return, a merge, a continuation, a change of scene, of player and of face.

Departures:

- `disguiseNamesKnownTo`, `loadUserBinding`, `loadSeatNameTerms` and the seating doors are not in the row's text. They are callers of the loader that showed a real name for a failure.
- `toolWhisperContextFor` goes on with the narrowest audience, where the row says that the turn fails. The reply is written by then, and tools that ran would run again.
- The spec has the failed load reject and the search go on. So the choice sits in `searchDocumentChunks`, and a search whose every store failed rejects.
- The fence also refuses `buildDisguiseLedger([])`, and looks into `.catch()` handlers, the second argument of `.then()` and the fallback of `readOr`.
- The compiler, the opening and `publicErrorMessage` are not in the row's text. Each of them made a failed read last, or told a model of it, once the loader threw.
- About 50 unit suites had no `disguiseTimeline` in their repositories and passed because the loader swallowed the `TypeError`. They say now that nobody is disguised.
- `architecture/repository-failures.json`: one fallback fewer, one strict scope fewer and five more (`cast.ts`, `vault-privacy.ts`, `address.ts`, `doc-edit/shared.ts`, `character-fanout.ts`), and one call of `findByFilterOrThrow`.

What the change does to an ordinary request: nothing, while the ledger can be read. Nothing is kept from a failure, so the next request is right.

Left for later rows:

- No row: `recompileCharacterSeats` compiles nothing when the chats of the character cannot be listed, so their stored prompts stay as they were until the next change.
- S1.P25: a phase of the opening whose finder still answers null for a failed read does not count as failed. So a Host line (the scene, an introduction, a welcome) whose `chats.findById` fails in `postHostMessage` is never posted, and the opening goes on.
- No row: Prospero's phase catches its own failures (`postProsperoOpening`, `lib/chat/opening/staff.ts`). With one failed read there the opening ends `'done'`, and the briefing, or a seat's whisper, is never posted.
- Nothing is lost by `runFoldMemoryPasses` (`lib/chat/context-summary.ts`), which logs a failed extraction while the fold goes on: no pass has started by then and no cursor has moved, so the next fold takes the stretch, or the daily catch-up (`lib/memory/extraction/catchup.ts`) does.
- No row: an Inventory change whose seat names cannot be read is made and not announced, and the avatar is not refreshed (`notifyInventoryChanged`).
- S1.P25: the other finders of `chat-disguise-timeline.repository.ts` still throw the driver's error.
- S1.P26: `getOrComputeFrozenArchive` (`lib/memory/recall/archive.ts`) keeps an archive computed from the soft finders of `memories`, so one failed read leaves a chat's frozen archive empty until the next compaction. The draft fonts' facts (`fontFactsCache`, `lib/themes/drafts/service.ts`) keep a failed read as null until the next start, for no row. No other cache in `lib/` was found to keep one for long: `isEmbeddingReindexInProgress` keeps a false for its few seconds, and the memory index and the help pages keep none.
- `searchAlbums` asks again for a store whose album is a symbolic link; if only that store cannot be read, the whole search by meaning fails.

### S1.P35, 2026-12-31

S1.P35, 2026-12-31. A private fix landed (private findings: see .claude/plans/).

### S1.P4, 2026-12-31

L016, L017, L024 and L032 are closed; each failed in a test first. L030 is struck here: S1.P10 had fixed it, and its tests passed before the change. The cases are in `stores-names-and-owners.integration.test.ts`, on a real instance, and in the unit suites.

- **The official store (L016).** `ensureOfficialStore` asks `findExistingIds` about the pointer and throws when the answer is unknown. Adoption for a project or a group leaves out every store that somebody else points at (below). Of the others it takes the sound linked store that has the owner's own-store name, whatever else is damaged. Without one, a damaged linked store, or a damaged link to one, throws an `InvalidRowError` if its stored columns allow it to be the owner's store; one that is kept in a folder or is of type `character` is passed over. The second store was really made only when the owner's name and the store's differ (after a rename), or when the links could not be read; otherwise the unique name refused it, with an error about a name.
- **A store that another owner points at is never adopted** (decided during the run, 2026-12-31). Neither its name nor the order of the links makes it a candidate. Two projects can share a name, and a store keeps its name when its project is renamed, so the name does not prove whose a store is. An owner that is linked only to somebody else's store gets a new one of its own; before this row it took the other's when that one came first, and both then had one set of settings, description and state. An owner of another kind counts too: a group's store can be linked to a project and is of the very shape that is adopted, and so can be a store that a character points at. `findHoldersOfStores` reads the id and pointer columns of the projects, the groups and the characters, one question each for all the linked stores, and a failed one throws. Quilltap General, Quilltap Uploads and Lantern Backgrounds are left out in the same way: a setting points at them and no owner does, and a project or group that was linked to one and to no store of its own took it.
- **The last step of the adoption.** With no store of its own name and no damaged row that may be its store, an owner adopts a linked store named as such owners' stores are (`Project Files: …`, `Group Files: …`), then any other. A store is left out of this step when it has the own-store name of another project or group that has no usable pointer, which is none or one to a store that is gone. When nothing is left, a new store is made. Without that exception a guest that was looked at first took the other's own store for good, and the other got a new, empty one. `findOwnersWithoutStore` reads the id and name columns, one question to each of the two tables, and a failed one throws.
- **A character's vault.** The same function serves it. A failed read made a second vault beside a populated one. A namesake whose own row is damaged was read as "nobody's vault", and lost its live vault to the character that had none. In the character cutover migration that overwrote the first one's text. Whose a vault is, is asked of the id and pointer columns now (`findHoldersOfStores`), and the second character gets a vault of its own, `<Name> Character Vault (2)`, the name that a second character of one name has had since before. A damaged store that has the vault's name and is nobody else's throws an `InvalidRowError` that names it.
- **The repair of a vault.** `inspectCharacterVault` asks `storeExists` and reads strictly. A damaged store row, or one failed read, was "no vault", and the repair moved the character to a new, blank one. The seed of an absent `properties.json` looks strictly as well: a failed look was "absent", and the defaults were written over the settings.
- **The bundle (L017).** `characters.findArchiveHolder` reads `id` and `name` by the column. A failed read is a 503 `READ_FAILED`, because the route leaves that promise to the middleware. The id is compared without regard to case: the route takes an id in capitals, and on a disk that ignores case that is the same folder.
- **The folder rows (L024).** S9.P2 had made the read of the links strict, so no row was deleted, but the failed read then failed the whole scan. Now the scan ends as usual and a warning says why nothing was pruned. What did delete a row that is in use was a damaged row: a folder whose child's row does not validate was pruned from above it. The damaged row and the folders above it, by its stored `path` and `parentId`, stay; the rest is pruned as before, and the scan's `errors` have a line that names the folder. The command line prints how many errors a scan had; the app's message after a scan does not mention them. The prune also stops when the store's own folder has gone since the walk. Every directory then reads as missing. A failed read of the folders themselves never deleted anything: its test is a guard and did not fail first.
- **The templates (L032).** `rekeyProjectRoleplayTemplatePointers` reads with `projects.readEvery()`. A damaged row and a store that cannot be used count as errors; a failed list throws, and the phase catches it. The map stays in each case.
- **The routes.** What the scenario routes that write (project, group and General) and the project's GET could not read goes to the middleware, which names the table and the row, or says to try again. They answered a plain 500 of their own. Item transfers, the item routes and the start of a history already let it through.

Departures:

- `readEvery()` and not `findAllRawOrThrow` with a read by id: the strict list still leaves a damaged row out without saying so, and S1.P10 had built the one that says it. It is also one batch and not a read for each project.
- "An invalid store among them stops the adoption" holds only for one that may be the owner's. The first commit of this row took the sentence as it stands, and an unrelated damaged store then kept a project from its own sound one at every start.
- `reconcileStoreNames` is as S1.P10 left it. It throws on a failed read where the entry says that it skips the pass: nothing is renamed, every caller catches, and a restore and an import tell the person, which a quiet skip would end.
- The repair of a vault, the seed and the routes are not in the entry. Each broke the same rule at the same door, or hid what it says.
- The failed reads of the prune and of the reconcile, and the damaged holder, are in the integration suite and not in `scanner-safety.test.ts`, `reconcile-store-names.test.ts` and `delete.test.ts`, whose stand-ins cannot fail or be damaged as the real ones are.

What the change does to an ordinary request: nothing, while the rows can be read. An owner with no pointer, no sound store of its own name and a damaged row that may be its store gets an error at each try until the row is mended. Owners that share one store already, each with its pointer set, go on sharing it.

What stays as it was: the reconcile names a frozen store and the vault of an archived character like any other, because a name is the store's record and not its content. The prune runs only in a scan, which a frozen store does not have, and only on a store in a folder, which a character's vault is not.

Left for later rows:

- No row: `enqueue-headshoulders-backfill.ts` sets its one-time flag though the list left a character out. S1.P21 had named S1.P4 for it, but the entry does not. `refresh-vault-wardrobe.ts` does the same with `findAllRaw`.
- No row: two calls at once for an owner whose store has gone. One makes the store, and the other fails with the raw error of the unique name index. Older than this row.
- No row: nothing in the app shows a damaged row or mends it.
- No row: the app shows nothing about a scan's error lines (the toast gives counts only; the text is in the API answer and the CLI's `--json`).
- No row: two owners with no pointer that are looked at at exactly the same moment can both adopt one store that nobody holds. Before this row they could too.
- No row: of two owners with no pointer, the name of a store is all that says whose it is. If both are linked to a store that neither is named after, the first to be looked at takes it. If one was renamed, and its store still has a name that the other now bears, it gets a new store, and the old one stays linked to it.
- No row: a project or group that was backed up with no pointer gets a second store when it is restored, beside the one that the backup carries. Older.
- No row: a character's vault with a number in its name ("… Character Vault (4)") is not found again when its link is lost, because adoption looks only for the name without one. Older.
- No row: an upload filed into a folder between the prune's read of the files and its delete of the row is left naming a folder row that is gone.
- No row: the cutover migration asks `findById` whether a character's own vault is there, so one whose store row is damaged counts as gone. If it has the vault's name the migration stops, as before; if it has another, the character gets a new vault filled from its row.
- No row: the other actions of a project that catch for themselves (delete, state, background, files, chats, roster) still answer their own 500 for a store that cannot be used.
- Tests: "recoverInterrupted waits up to ~2 seconds…" in `staged-swap.test.ts` depends on timing and can fail on a loaded machine.
