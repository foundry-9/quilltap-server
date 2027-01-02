# Refactor 5.1 — S2: Writes that change only what they mean to

**Status:** In progress. Proposed 2026-12-28, written against HEAD `abc30168f` (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here.

One spec of the 5.1 backend refactor. The index is [refactor-5-1.md](refactor-5-1.md) and the order of work is in the [runbook](refactor-5-1-runbook.md). The specs are named here as S1 to S17, and a phase of another spec as `S3.P10`: S1 strict reads, S3 database layer, S4 jobs, S5 API layer, S6 change events, S7 chat doors, S8 store volume, S9 store index, S10 document acts, S11 ownership and deletes, S12 replies and tool loops, S13 reads at scale, S14 transfer, S15 start-up and state, S16 CLI, S17 gates and tests.

Counts are of non-test files under `lib/` and `server/` unless a line says otherwise. Code is named by file and symbol, because line numbers drift.

## 1. The problem

A save in Quilltap usually writes more than the person, tool or job changed. The extra part comes from an older read. Whatever another writer did to it in between is undone, and nobody is told.

This happens at three levels.

**A row.** `AbstractBaseRepository._update` (`lib/database/repositories/base.repository.ts`) reads the row, lays the patch over it, validates the result and writes every column back. The same body exists four times:

| Where | What it writes |
|---|---|
| `base.repository.ts`, `_update` | every column, except those a repository listed in `patchOnlyFields()` |
| `store-backed.repository.ts`, `_update` (characters, projects, groups) | every column; it never asks `patchOnlyFields()` |
| `connection-profiles.repository.ts`, `patchApiKey` | every column of an API key |
| `chats-messages.ops.ts`, `updateMessage` | every column of a message |

Two defences have grown around it. Three repositories override `patchOnlyFields()`: 16 chat columns, 10 usage counters on connection profiles, 2 columns on stores. And six chat columns are left out of the Zod schema, so that an update cannot see them: `transcriptVersion`, `moderationRefusalCount`, `lastModerationRefusalAt`, `openingState`, `openingPhase`, `openingPlan`.

**A value inside a row or a small JSON file.** `update(id, { state })` takes the whole new object. It cannot say what the object was made from, or which key was meant. A syntax-tree count over the calls `<repos>.<name>.update(...)` for 13 repositories finds 154 calls, 100 of them on `chats`. 110 pass an object literal, and 42 of those name at least one JSON or list column. The other 44 pass a variable, so a reader has to go and look.

**A file.** `writeDatabaseDocument` (`lib/mount-index/database-store.ts`) has 39 awaited call lines in 19 files. Five can pass `expectedMtime`. The other 34 replace whatever is at the path, and create the file again if it was deleted. The item families go further: `projectArrayIntoVaultFolder` (`lib/mount-index/vault-projection.ts`) writes **every** record on a shelf each time one of them changes, through `createItemFolderStore` (Inventory, Atlas, Disguises) and `projectVaultWardrobe` (Wardrobe).

### 1.1 How wide the gap is

The SQLite collection methods (`SQLiteCollection`, `lib/database/backends/sqlite/backend.ts`) are `async` over synchronous calls. An `await` on one does not let another request run. So a read and a write in a row are in practice safe from other requests, by accident: nothing in the types says so, and one real wait added between them removes it.

The gap is real where something slow sits between the read and the write:

- a model call (Auto-Configure, the head-and-shoulders backfill, the history sweep);
- a request body that arrives after the headers (the roster actions);
- a browser that kept a list for a while (the scenario cards);
- **the whole rest of a job.** A job handler runs in the child process and its writes are applied by the parent when it ends. For an autonomous turn that is minutes. The value written is absolute, so it lands on top of what the person did meanwhile.

The child has overlays that make a job see its own earlier writes (`WHOLE_OBJECT_FIELDS`, `recordBufferedOutfitWrite` and `recordBufferedInventoryWrite` in `lib/background-jobs/child/child-repositories-proxy.ts`). They make a job agree with itself. None makes it agree with the person.

S4 moves room turns, history sweeps and item pictures into the server process (S4.P16, S4.P17) and then deletes those overlays (S4.P20). That shortens the gap from a whole turn to one tool call. It does not remove it: a custom tool still holds a state or a fact sheet across a consult or an operator's hold, and a shelf is still read, awaited over and written whole. The doors here are written for that server, after S4.P20.

### 1.2 A failed read makes it worse

Several of these writes start from a read that answers "empty" when it failed, or when the file did not parse. The write then saves the emptiness. The `state` tool, the fact-sheet effects, the settings routes and `setEquippedOutfit` all do this.

### 1.3 It has been fixed one place at a time

Closed issues of this class, each with its own remedy:

| Remedy | Issues |
|---|---|
| a named single-key writer | #900 |
| a key patch for one route | #872 |
| a re-read just before the write | #929 |
| a hash or mtime condition | #443, #869, #907, #1007, #1076 |
| a value sent back by the client | #1095 |
| an overlay in the job child | #967, #1045 |
| an entry in `patchOnlyFields` | #1102 |
| a plan made inside the write chain, for one family | #450 |

The good pattern is already in the code: a named method that reads and writes inside itself, such as `chats.setCharacterAvatar` and `characters.setChatAvatarOverride`. For a job that still runs in the child it is stored as a call and run in the parent on the live row. This spec makes that the default.

## 2. Goal

1. An ordinary update writes the columns the caller named, and nothing else.
2. A change that depends on the current value is made on the current value, in one synchronous transaction, or carries what it expects and reports a miss.
3. A JSON or list column cannot be passed to `update` by accident. Its door takes keys, not the whole object.
4. A door that cannot read what it is about to change refuses. It never starts from "empty".
5. A record file is written only when that record changed, under a stated condition, and keeps the frontmatter keys Quilltap does not own.
6. Each rule has a gate.

## 3. Non-goals

- **Making reads strict in general** is S1. The doors here read strictly inside themselves and do not wait for its flips. The base update does: S1.P11 changes how `_update` reads, and S2.P4 follows it with what is written. The readers of settings are S1.P14; the settings door and the repair of a damaged value are S2.P1. A rollback that takes an unreadable wardrobe tier for deleted items also needs S1's reach report and is not fixed here.
- **The unit of work, the synchronous table, the table registry and the filter language** are S3. The primitives here are built on `unitOfWork` and `Table` (S3.P10). That includes removing `$push`, `$pull` and `$addToSet` from the translator; nothing calls them, and this spec does not start to.
- **Where jobs run, what the applier does with a missed write, and the deletion of every overlay in the job child** (documents, outfits, carried sets, whole objects) are S4. S4.P20 owns that deletion. This spec adds no replay rule and no overlay.
- **An old vector put back by re-applying an embedding profile** is S3.P4, which reads and writes each page in one turn.
- **Preconditions on HTTP saves**, the 409 `CHANGED_ELSEWHERE` answer, the key-patch request for state, and the editors that show a newer value are S5: S5.P22 to S5.P25, S5.P30 and S5.P31 (item text, the wardrobe instructions), S5.P32 (standing facts) and S5.P33 (a chat's scene). This spec gives S5 the server doors and the live value to put in the answer: `updateIf`, the `expected` of an item patch (§5.10) and `editDatabaseDocument`.
- **Publishing after a write** is S6. The methods here publish what the ones they replace publish today.
- **The other chat columns** (participants, turn queue and cycle columns, impersonation, compiled identity stacks, recall and scene caches, compression cache, summary anchors, danger categories, courier checkpoints, scene state, run counters) are S7. It uses the primitives here and closes the rest of the `chats.update` type.
- **The storage interface** is S8, and S8's `Expect` and `Refused` are the one shape of a store precondition. `writeDatabaseDocument` keeps its name here and gains a required mode, which is a wrapper that maps onto `Expect` and goes in S8.P32.
- **What a delete must clear**, tags included, is S11. `clearReferencesTo` (S11.P14) takes a deleted tag off every record.
- **Tool outcomes** ("done, but a later step failed") are S12.
- **Whether Auto-Configure may clear the uncensored mark** when no model answered is S12. S12.P10 says which fields a run may write to a saved profile, and S12.P21 gives the answer its schema. Between them, this spec stops a run overwriting newer edits (S2.P6).
- **The CLI's own SQL** is S16.
- No schema change, no new table and no migration. No plugin or SDK change. No phase here edits `lib/backup/restore/restore.ts`.

## 4. Known state

What already works and stays:

- `runAtomicallyOnMainDb` (`lib/database/repositories/main-db.ts`) runs a synchronous function in one transaction and nests as a savepoint inside the job applier's.
- `linkDocumentContent` (`doc-mount-file-links.repository.ts`) checks `expectedMtime` inside the write's own transaction, and with `mergeBase` refuses to bring back a deleted file.
- `updateInstanceSettings` (`lib/instance-settings/index.ts`) reads and merges preference groups inside one transaction under one lock. It is the model for §5.6.
- `characters.patchMetadata` refuses a malformed `metadata.json` (`CharacterMetadataUnreadableError`). It is the model for §5.4.
- `readProjectStoreUnreadableState`, its group twin and `readGeneralStateTier` already tell an unreadable `state.json` from an empty one. The custom tools ask them; the `state` tool does not.
- The Atlas and the Disguises already check a title inside the folder's write chain (`nameFree`) for a create, a rename and a restore from the archive. A duplicate and a copy choose their title outside it and pass no check.
- `createItemFolderStore.updateMany` applies patches inside the folder's write chain. Only the write that follows is too wide.
- `updateFrontmatterInContent` (`lib/doc-edit/markdown-parser.ts`) already merges keys into existing frontmatter.
- The State dialog reads the tier again at save time and lays only the changed top-level keys over it (`applyStateEdit`, `web/src/app/surfaces/salon-tools/state-editor.ts`). What is left is one round trip, and two changes under the same top-level key.
- `ScenarioLocation` for a character is read-only and its writes go through the characters repository, which merges a scenario patch correctly. The store tiers do not.

### 4.1 Items

"Traced" means the path was followed in code from the entry to the wrong result. None was run. The first act of each phase is the failing test; an item whose test passes on HEAD `abc30168f` is struck, here and in the ledger. An item is not struck when its test passes only because a phase of another spec landed first: the ledger then names that phase as the one that closed it. This matters most for L033, L035 and L042, which were traced through the job child. S4.P17 takes that path away, so their tests are written for a tool call in the server, with the other person's save made inside a step between the tool's read and its write.

| Id | Severity | Title | Site | State | Phase |
|---|---|---|---|---|---|
| L033 | high | An autonomous turn that creates or edits one item undoes the person's edits to the others | `lib/mount-index/vault-projection.ts`, `projectArrayIntoVaultFolder` | traced | S2.P15 |
| L034 (#1174) | high | A custom tool's fact-sheet effect erases a fact sheet that has a typo in it | `lib/characters/vault/layout.ts`, `METADATA_ENTRY`; `lib/pascal/side-effects.ts`, `applyWriteEffects` | traced | S2.P22 |
| L035 | high | An autonomous turn's state or fact-sheet write undoes edits made while the turn ran | `lib/tools/handlers/state-handler.ts`, `resolveTier`; `lib/pascal/side-effects.ts`, `applyWriteEffects` | traced | S2.P9 (the state half is mended in S2.P8) |
| L036 (#1175) | high | The state tool wipes a project, group or general state it could not read | `lib/tools/handlers/state-handler.ts`, `resolveTier` | traced | S2.P22 |
| L037 (#1231) | medium | Saving part of a setting after a failed read resets the rest of that setting to defaults | `lib/api/instance-setting-handlers.ts`, `createInstanceSettingHandlers`; `lib/instance-settings/index.ts`, `readJsonSetting` | traced | S2.P1 |
| L038 | medium | A briefly invalid garment file is removed from every outfit for good | `lib/wardrobe/vault-parsers.ts`, `resolveAndCheckComponentItems` | traced | S2.P16 |
| L039 | medium | World-change facts are lost when the standing proposal is settled while a history sweep is drafting | `lib/history/sweep.ts`, `runHistorySweep`; `lib/history/standing.ts`, `planStandingProposal` | traced | S2.P6 |
| L040 | medium | A stretch closed or dismissed while a history sweep runs is filed by the sweep as well | `lib/history/sweep.ts`, `runHistorySweep` | traced | S2.P6 |
| L041 | medium | A character or project save can undo a change made during its store writes | `lib/database/repositories/store-backed.repository.ts`, `update` | struck: its test passes. No wait that lets another request in was found | S2.P4 |
| L042 | medium | An autonomous turn's clothes or inventory change undoes the person's change to the same character | `lib/wardrobe/outfit-displacement.ts`, `applyDisplacement`; `lib/inventory/equip.ts`, `writeCarriedSet` | traced | S2.P11 |
| L043 | medium | The head-and-shoulders backfill puts back the physical description it read before its model call | `lib/background-jobs/handlers/character-headshoulders-backfill.ts` | traced; the job is queued once per database | S2.P10 |
| L044 | medium | Auto-Configure overwrites profile edits made while it runs, and applies results for a model no longer selected | `lib/profiles/routes/descriptors.ts`, `handleAutoConfigureProfile` | traced | S2.P6 |
| L045 | medium | Set as default or Archive on a store scenario reverts a newer edit of its text | `lib/scenarios/location.ts`, `update`; `lib/ui/scenario/scenario-file.ts`, `defaultScenarioInput` | traced | S2.P3 (#1667) |
| L046 | low | Deleting a tag can leave it on records and undo a tag change made meanwhile | `server/routes/v1/tags/[id]/route.ts`, `DELETE` | traced; the second half has no reachable gap today | closed by S11.P14 |
| L047 | low | Marking a letter announced can bring back a letter discarded meanwhile | `lib/post-office/mailbox.ts`, `markAlerted` | traced, through `read_mail` in an autonomous turn | S2.P2 (#1658) |
| L048 | low | After a failed read or write, an outfit change is reported as saved when it was not, or undresses everyone in the chat | `lib/database/repositories/chats.repository.ts`, `setEquippedOutfit` | traced; needs one read to fail and the next to succeed, or the chat to go | S2.P11 |
| L049 | low | Two project roster changes made close together lose one | `server/routes/v1/projects/[id]/actions/roster.ts` | traced; needs a body that arrives after its headers | S2.P13 |
| L050 | low | Keeping one Calliope proposal from two windows applies its changes twice | `server/routes/v1/calliope/[id]/route.ts`, `handleKeep` | traced, unproven: no wait that lets another request in was found | S2.P6 |
| L051 | low | Updating a scenario clears the name, description and default flag the update does not mention | `lib/scenarios/location.ts`, `update` | traced; API callers only | S2.P3 (#1668) |
| L052 | low | The shared wardrobe move can overwrite an item already in Quilltap General | `lib/startup/move-shared-wardrobe-to-general.ts` | traced; upgrades from before 4.7 | S2.P2 (#1659) |
| L053 | low | Rolling back an outfit after a change in the same reply goes one outfit too far | `lib/wardrobe/history/rollback.ts`, `rollbackWardrobe` | traced | S2.P12 |
| L307 (#1239) | low | The Run Tool form says nothing is stored in a project, group or general state that it could not read | `lib/tools/operator-form/resolve.ts`, `statePathChoices` | traced; left by S2.P22 | S2.P24 |
| L365 (#1296) | medium | Setting one character's memory cap can erase the caps set for other characters | `web/src/app/surfaces/settings-cards/memory/memory-cap-settings.ts`, `commitOverride`; `server/routes/v1/memories/route.ts`, `handleWriteMaintenanceConfig` | traced; left by S2.P1 | S2.P25 |
| L366 (#1297) | medium | Changing one switch on a chat settings card can undo another window's change to the same card | `server/routes/v1/settings/chat/route.ts`, `updateChatSettings`; `web/src/app/surfaces/settings-cards/shared/chat-settings-edits.ts`, `merge` | traced; left by S2.P1 | S2.P25 |

### 4.2 Further candidates, unverified

None of these was given a second reading. The named phase removes the cause, or the named spec owns it. Each needs its own test before an issue is filed.

| Candidate | Site | Where |
|---|---|---|
| unverified: an unrelated save of a shelf makes an open editor on a sibling file say it was modified elsewhere | `projectArrayIntoVaultFolder` | S2.P15 |
| unverified: frontmatter keys a person added to an item are lost when another item is saved | item family parsers | S2.P15, S2.P16 |
| unverified: two duplicates made at once in the Atlas or Disguises can land under one name | `lib/atlas/item-mutations.ts`, `lib/disguises/item-mutations.ts` | S2.P23 |
| unverified: a transfer lands the record as it was before its pictures were copied | `lib/mount-index/item-transfer.ts` | S11.P9 |
| unverified: a store scenario created twice at once replaces the first | `lib/scenarios/location.ts`, `create` | S2.P3 (#1669; shown by a failing test) |
| unverified: a custom tool takes a character it could not find for one with an empty fact sheet | `lib/tools/handlers/run-custom-handler.ts` | S2.P9 |
| unverified: the operator's edited text is dropped when accepting standing facts meets a changed file | `acceptStandingProposal` | S2.P6 keeps the live row; S5.P32 carries the edited text back in its 409 |
| unverified: re-applying an embedding profile puts an old vector back over one made meanwhile | `lib/embedding/reapply-profile.ts` | S3.P4 |
| unverified: a compiled identity stack made meanwhile is lost when all chats are recompiled | `lib/services/system-prompt-compiler/` | nowhere: it falls away when S6.P5 stops reading the map |
| unverified: a corrupt JSON column is replaced by its schema default on the next unrelated update | `SQLiteCollection.hydrateRow` | S2.P4 |
| unverified: a deleted tag stays on templates and memories | `server/routes/v1/tags/[id]/route.ts` | S11.P14 |
| unverified: five `chats.update(id, {})` calls change nothing, though they look like a "touch" | message routes, `bulk.ts`, `regenerate-swipe.service.ts` | S7.P13 |

Private findings: see `.claude/plans/`.

## 5. Design

### 5.1 The base update writes the named columns

S1.P11 lands first. After it, `_update` reads the stored row unvalidated through `readForUpdate`, merges the patch and validates the result, with its own error for each way that can fail. This spec keeps all of that and changes only the write:

```ts
// lib/database/repositories/base.repository.ts (data)
/** The columns an update writes: what the patch names, taken from the validated row, and `updatedAt`. */
protected namedColumns(validated: T, patch: object): Record<string, unknown>
```

- "Named" means `key in patch`, so naming a field with `undefined` still clears it, as it does today. The base turns that into `null` before the write, because S3's table layer reads `undefined` as "leave alone".
- The value is taken from the **validated** merged row, so schema transforms and defaults still apply to what was named.
- `id` and `createdAt` are never written. A key the schema does not know is not written, as today.
- `toPersistedRow` runs on the result, so a store-backed row still drops its store fields.
- The return value is still the whole validated row.
- **One rule for an invalid row, shared with S1:** the stored row is read unvalidated, and the merged row must be valid. A patch that repairs the bad field lands, even on a row a reader would refuse. A patch that leaves the merged row invalid writes nothing and throws.

The other three bodies are deleted. `AbstractStoreBackedRepository._update` calls the base one with its raw reader. `patchApiKey` and `updateMessage` use the same helper with their own collections and schemas.

A repository that counted on the whole row being written must name what it changes. Two are known: `RoleplayTemplatesRepository.update` encodes `narrationDelimiters` again even when the patch does not name it, and that line goes; `DocMountPointsRepository.validate` tidies an old error text only when that column is written, which is still right.

**Deleted:** `patchOnlyFields()`, its three overrides and the constants that only fed them.

**Kept:** the six chat columns outside the schema. Their protection against a rewind is no longer needed, but their absence also keeps them out of exports, backups and the entity type, which is wanted. Their comments change to give that reason.

### 5.2 Three primitives on the base

The primitives stand on S3.P10: `unitOfWork(target, who, work)` gives the transaction, and `tx.table(definition)` the synchronous reads and writes, by the definition each repository passes to `super` since S3.P7. `SQLiteCollection` gains nothing. An `await` inside does not compile, because `unitOfWork` refuses a body that may return a promise.

```ts
// base.repository.ts

/**
 * Read the live row, work out a patch from it, write it: one synchronous transaction.
 * `change` answers null to leave the row alone. The row it is given is the stored one, unvalidated.
 * Throws when the read fails, or when the row with the patch laid over it is not valid.
 */
protected async mutate(id: string, change: (row: T) => RowPatch<T, S> | null): Promise<MutateResult<T>>

/** The same for one JSON or list column. Throws UnreadableColumnError when the stored text does not parse. */
protected async mutateJson<V>(id: string, column: S, change: (value: V | null) => V | null | typeof UNCHANGED): Promise<MutateResult<T>>

/** Write `patch` only while every column in `expected` still holds that value. */
async updateIf(id: string, expected: ExpectedColumns<T>, patch: RowPatch<T, S>): Promise<ConditionalResult<T>>

type MutateResult<T> =
  | { outcome: 'written'; row: T }
  | { outcome: 'unchanged'; row: T }
  | { outcome: 'gone' }

type ConditionalResult<T> =
  | { outcome: 'written'; row: T }
  | { outcome: 'changed'; row: T }   // the live row, for the caller's answer
  | { outcome: 'gone' }
```

- The repository is made ready **before** the unit of work opens, so nothing inside waits. A nested call is a savepoint. This works for the main database and for `AbstractDedicatedDbRepository`.
- `mutate` reads through the synchronous body of S1's `readForUpdate`, so there is one unvalidated read for both. A failed query throws `RepositoryReadError`. An invalid stored row does not throw by itself: `mutate`, like `_update`, throws only when the **merged** row is not valid (`InvalidRowError` for a field the patch did not name, the `ZodError` otherwise).
- A column whose stored text or bytes do not decode is an invalid field of the row, not a failed read, so a patch that replaces it lands.
- `mutateJson` needs the present value of its column, so text that does not parse is refused there. Replacing such a value on purpose is a plain named write.
- `expected` takes scalar columns only. `null` matches NULL. `undefined` is refused with a throw, because the filter layer would read it as NULL.
- `mutate` and `mutateJson` are `protected`. A function cannot cross to the parent, so a repository exposes a **named method with plain arguments** and calls the primitive inside. The method is what a job stores and the parent runs.
- `updateIf` is public. Its name classifies as a write (`update` prefix), and its arguments are plain data. In the job child it returns `undefined`, as every buffered write does, so a caller that needs the outcome runs in the server. When the parent replays one that misses, it logs the method, the id and the outcome.
- A `mutate` whose result is `unchanged` writes nothing and does not move `updatedAt`.
- Every primitive announces from `afterCommit`, through the publish the repository has: today's, then S6.P8's `announce`.
- On characters, projects and groups some fields live in store files. Their `updateIf` splits `expected` and `patch` between the row and the files. Under the store's lock it reads the files strictly, compares both halves, and writes each file with the mtime it read (§5.4). The row and the files are two databases, so it checks everything first and then writes the files, then the row, in the order `update` uses today. It runs in the server process only. S5.P22 and S5.P23 use it.

### 5.3 A change as plain data

```ts
// lib/utils/json-ops.ts (core)
export type JsonPath = ReadonlyArray<string | number>
export type JsonOp =
  | { op: 'set'; path: JsonPath; value: unknown }
  | { op: 'delete'; path: JsonPath }
  | { op: 'addToSet'; path: JsonPath; value: unknown }
  | { op: 'pull'; path: JsonPath; value: unknown }

/** Apply ops in order to a copy. Throws JsonOpError where a path runs through something that is not an object or list. */
export function applyJsonOps(value: Record<string, unknown>, ops: readonly JsonOp[]): Record<string, unknown>
```

`parsePath`, `getAtPath`, `setAtPath` and `deleteAtPath` move from `lib/state/state-paths.ts` (domain) to `lib/utils/json-path.ts` (core), because the data layer needs them. The four source files and one test that import them follow, and `state-handler.ts` stops re-exporting them. The old file is deleted.

`patch` joins `WRITE_PREFIXES` in `lib/repositories/method-classification.ts`, and `characters.patchMetadata` leaves the guard test's parent-only list.

**Failure.** An op that cannot be applied (the file is malformed, the path runs through a string) throws, and nothing is written. The caller is in the server process, so it hears of it: the `state` tool answers an error, and an effect is reported as not applied. There is no overlay for ops in the job child and no special error in the applier. S4.P20 has deleted the absolute overlays by then, and no job that is left in the child changes state or a fact sheet.

### 5.4 Store files: read, change, write under a condition

`writeDatabaseDocument` takes a required mode in place of its fourth argument:

```ts
// lib/mount-index/database-store.ts (domain)
export type DocumentWriteMode =
  | { createOnly: true }
  | { ifMtime: number }                 // the file I read, still there and unchanged
  | { overwrite: OverwriteReason }

export type OverwriteReason =
  | 'derived-copy'      // Quilltap alone writes it, from data it still has
  | 'whole-by-request'  // the person is replacing the whole file
  | 'seed'              // a new store's own files, before anyone can have edited them
  | 'unreviewed'        // baseline only; may only shrink
```

`ifMtime` refuses a file that changed **and** a file that is gone, so a deleted file is never made again by a late save. Before S4.P20 the store has that refusal only as a side of `mergeBase`, so S2.P2 and S2.P3 pass it. S4.P20 deletes the line merge and the replay origins and keeps the refusal, and S2.P14 gives it the name above. The type therefore never carries `base`, `neverReplace` or `announced`.

The mode is a wrapper, not a second shape. It maps one to one onto S8's `Expect`:

| Mode | `Expect` | A miss is |
|---|---|---|
| `createOnly` | `'absent'` | `taken` |
| `ifMtime` | `{ mtime }` | `changed` or `gone` |
| `overwrite` | the "any" case, which carries the `OverwriteReason` | none |

S8 declares `Expect` and `Refused`, and S8.P20 moves `OverwriteReason` beside them, to `lib/database/repositories/doc-mount-expect.ts`. When S8.P22 makes the precondition required in the repository, the wrapper calls it. S8.P32 removes the wrapper.

One door for "change this file":

```ts
/** Read the document strictly, change its text, write it if it is still what was read. One retry from a fresh read, then CONFLICT. */
export async function editDatabaseDocument(
  mountPointId: string,
  relativePath: string,
  change: (current: { text: string; mtime: number }) => string | null,
): Promise<{ outcome: 'written' | 'unchanged' | 'absent'; mtime?: number }>
```

The read uses `docMountDocuments.findByMountPointAndPathOrThrow`. Until S4.P20, a call in the job child reads through the overlaid finder instead, because the strict one does not see the job's own writes. That branch goes with the others in S4.P20.

A caller that holds a value from a person compares it inside `change` and throws when it differs. That is how S5 checks a wardrobe instruction, a history document or a standing fact.

**Files with several fields.** The two engines that hold a character's vault and a project's or group's store keep their shape and gain one rule. Each JSON file has a codec with three answers: absent, a value, malformed. A write that would start from "malformed" throws the file's unreadable error, in the engine, for every field:

| File | Today on a malformed file | After |
|---|---|---|
| `properties.json` | refused | unchanged |
| `metadata.json` | overwritten by `update({ metadata })`, refused by `patchMetadata` | refused |
| `physical-prompts.json` | overwritten; `humanoid` read as unset | refused |
| project and group `state.json` | overwritten | refused, except by a deliberate repair |
| General `state.json` | overwritten | refused, except by a deliberate repair |

The character engine (`lib/characters/vault/write.ts`) takes the per-store lock that `document-store-overlay.ts` already has, so two partial saves of `properties.json` cannot pass each other.

### 5.5 State and fact sheets

```ts
// lib/state/tier-store.ts (domain)
export type StateTierRef =
  | { tier: 'chat'; chatId: string }
  | { tier: 'project'; projectId: string }
  | { tier: 'group'; groupId: string }
  | { tier: 'general' }

/** The tier's own state, or why it cannot be used. Never `{}` for a failure. */
export async function readTier(ref: StateTierRef): Promise<
  | { readable: true; state: Record<string, unknown> }
  | { readable: false; reason: 'unparseable' | 'not-object' | 'read-failed'; raw: string | null }>

/** Change keys on the live tier. Refuses a tier that cannot be read. */
export async function patchTier(ref: StateTierRef, ops: readonly JsonOp[]): Promise<{ state: Record<string, unknown> | undefined }>

/** Replace the whole tier: the State dialog's save and reset. `mend` lets it replace a file that does not parse. */
export async function replaceTier(ref: StateTierRef, state: Record<string, unknown>, opts?: { mend?: boolean }): Promise<void>
```

Underneath:

- `chats.patchState(id, ops)` is `mutateJson` on the column.
- `projects.patchState` and `groups.patchState` go through a new `editState` on the store overlay: its lock, a strict read, the ops, a conditional write.
- General goes through `editDatabaseDocument`.

Callers: the `state` tool (its private `resolveTier` keeps the ladder and loses `persist`), Pascal's effects, `createSetStateHandler`, `createResetStateHandler`, and the general-state route. `writeGeneralState` becomes private to the tier store.

The `state` tool asks `readTier` first. On an unreadable tier `set` and `delete` answer an error that names the tier and says that its `state.json` must be mended, and `fetch` says the same in place of "nothing there". S2.P22 brings that refusal early, with the readers that exist today; `readTier` then replaces them.

`characters.patchMetadata(id, ops)` takes the same ops. The route's `{ set, unset }` body becomes ops in the handler, so the API does not change. Pascal's effects send one op per key. A progression field is a `set` at `['progressions', id, field]`, with one more for `updatedAt`. A progression the run created is set whole. After the ops, each touched progression is checked with `ProgressionSchema` against the merged entry; one that no longer validates goes back to what the live sheet had, and the rest stand. The check lives with the `metadata` codec in `lib/characters/vault/layout.ts`, so the repository gains no new import.

`freshEffectBases` (`lib/pascal/run-service.ts`) stays for one purpose: to choose the tier a key lives in and to report the previous value. It is no longer what makes the write safe.

### 5.6 Settings

```ts
// lib/instance-settings/index.ts (data), not exported from the module
async function patchJsonSetting<T extends object>(
  key: InstanceSettingKey, schema: z.ZodType<T>, defaults: T, change: (current: T) => T,
): Promise<T>
```

One transaction on the settings write chain: a strict read, `change`, validation, the write. It throws in the job child (`InstanceSettingsWriteInChildError`).

- A failed read throws, and the route answers its 500.
- A row that was never written starts from the defaults.
- A stored value that fails its schema is repaired field by field by one function, `salvageSetting(schema, defaults, raw)`: each field that parses on its own is kept, a field that is a map keeps its good entries, the rest take the default. Its length and the bad field names are logged at `warn`, never the value. S1's `readSettingForEdit` (S1.P14) calls the same function, so the card shows what a save would keep.

Every exported setter takes a partial value or a change function, never a whole object made from an earlier read. `createInstanceSettingHandlers` gets a required `patch(body)` in place of `set`, and validates the merged value inside the transaction. The five memory settings writers in `server/routes/v1/memories/route.ts` stop reading first. `updateInstanceSettings` also accepts a function of the current settings, and the theme preference route (`server/routes/v1/user/profile/route.ts`) uses it.

### 5.7 Clothes and carried objects

An outfit change is data:

```ts
// lib/schemas/wardrobe.types.ts (data), beside normalizeEquippedSlots
export type OutfitChange =
  | { kind: 'gesture'; slots: Partial<Record<WardrobeItemType, { clear?: true; remove?: string[]; add?: string[] }>> }
  | { kind: 'replace'; slots: EquippedSlots }      // a whole fitting, an arrival, a rollback

export function applyOutfitChange(current: EquippedSlots, change: OutfitChange): EquippedSlots
```

- `outfitGestureOf(current, options)` in `lib/wardrobe/slot-ops.ts` turns a `ComputeDisplacedOptions` into a gesture. A garment that replaces says `clear` for its slots; one that layers says `add`. A test checks that applying the gesture equals `computeDisplacedSlots` for every mode.
- S3.P16 makes `commitEquippedOutfitSync` read the prior slots inside its unit of work. Here `commitEquippedOutfit` and its synchronous form take `change` in place of `nextSlots`, so the new slots are worked out inside too, beside the column write and the wear credits. It throws when the chat is gone.
- `chats.setEquippedOutfit` is deleted. The chokepoint fence then guards the column name.
- `removeEquippedItemFromAllChats` uses the same strict read.
- `chats.changeEquippedInventory(chatId, characterId, change)` replaces `setEquippedInventory` and `removeEquippedInventoryId`, with `change` being `{ add?, remove? }`, `{ replace: ids }` or `{ clear: true }`. The per-chat lock in `lib/inventory/equip.ts` stays, because the cap check reads several files before the write. S4's list of writes the child refuses names the two old methods; it names the new one instead.

### 5.8 The other keyed doors

| Field | Door | Replaces |
|---|---|---|
| `chats.characterAvatars` | `setCharacterAvatar`, and `clearCharacterAvatar(chatId, characterId, imageIds)`, which removes the entry only if it still names one of those pictures | the whole map in `scrubChatAvatars` (`lib/photos/avatar-rolls-service.ts`) |
| `characters.avatarOverrides` | `setChatAvatarOverride`, and `removeAvatarOverridesNaming(characterId, imageIds)` | the whole list in `dissociateCharacters` |
| `tags` on every taggable table | `addTags(id, ids)` and `removeTag` on `TaggableBaseRepository`. Taking a deleted tag off every record is S11's `clearReferencesTo` | the merges in `chats/[id]/helpers.ts` and `apply-chat-merge.ts` |
| `projects.characterRoster` | `addToRoster(id, characterId)`, `removeFromRoster(id, characterId)`, through `editProperties` on the store overlay | the lists in `roster.ts` |
| physical description | `characters.patchPhysicalDescription(id, tiers, { onlyIfEmpty? })`: strict read of both files, named tiers only | the whole object in the backfill, the character PUT and `character-plan.ts` |
| history filing status and proposal | `historyFilings.settle(id, from, to, at)`, `historyFilings.updateProposal(...)`, both on `updateIf` | `markSettled`, and the plain update in the sweep |
| connection profile after Auto-Configure | `connections.applyAutoConfigure(id, started, result)` on `mutate`, with the fields S12.P10 allows | the plain update |
| a stored message, when the decision depends on it | `chats.mutateMessage` inside the ops, exposed as `chats.decideProposal(chatId, messageId, decision)` | `recordProposalDecision`'s whole-content write. S7.P13 builds its line door on it |

### 5.9 Closing the update type

```ts
type RowPatch<T, S extends keyof T> = Partial<Omit<T, S>> & { [K in S]?: never }

abstract class AbstractBaseRepository<T extends BaseEntity, S extends keyof T = never> {
  async update(id: string, data: RowPatch<T, S>): Promise<T | null>
}
```

`S` is a repository's **structured columns**: those with their own door. `?: never` makes the compiler refuse them in a variable as well as in a literal.

Import reconciliation still writes whole records on purpose, and so does an import that overwrites a record. They use `overwriteColumns(id, data, reason)`, and a test holds the list of files that may call it.

This spec closes these columns:

| Repository | Columns |
|---|---|
| chats | `state`, `equippedOutfit`, `equippedInventory`, `characterAvatars`, `tags` |
| characters | `metadata`, `physicalDescription`, `avatarOverrides`, `tags` |
| projects, groups | `state`; `characterRoster` on projects |
| connection, image and embedding profiles | `tags` |
| history filings | `status`, `facts`, `proposedText` |

**Chats have one column table, and it is not kept here.** S6.P11 begins it in the data layer: for each column its audience, the group that owns it, and whether `update` may write it. S7.P16 reads it to close `chats.update`, in the type and at run time. S2.P21 enters the five columns above with their owners and adds no list of its own. For chats, `S` is derived from that table.

For the other repositories a gate lists every remaining JSON or list column with the phase that closes it, or the reason it may be written whole (a setting the person picks as one value, such as `disabledTools`). For chats the same gate reads the table. A new JSON column fails the test until it is on one side.

### 5.10 One record, one file

`projectArrayIntoVaultFolder` splits in two.

`replaceVaultFolder` keeps today's behaviour for the one job that means it: laying down a whole folder for a new or replaced character (`lib/characters/vault/write.ts`).

`writeRecordChanges` is new and is what the item families use:

```ts
// lib/mount-index/record-files.ts (domain)
interface ScannedRecord<T> { record: T; path: string; text: string; mtime: number }

export async function writeRecordChanges<T extends { id: string }>(args: {
  mountPointId: string
  root: string
  before: readonly ScannedRecord<T>[]
  after: readonly T[]
  removed: readonly string[]            // ids the operation asked to delete
  format: RecordFormat<T>               // file name, owned keys, render
  reserved: ReadonlySet<string>         // names held by files the family does not own
}): Promise<void>
```

- A scan keeps each record's own path, text and mtime.
- A record is written when `render(before)` differs from `render(after)`, or its file name must change. Rendering both sides, and not comparing with the text on disk, is what leaves a hand-formatted file alone. It also catches an outfit whose parts are named by title when one of those titles changes, because the title map is part of the render.
- A changed record is written with `{ ifMtime }` from its own scan. A new one is written with `{ createOnly: true }`.
- Only the files of `removed` ids, and the old path of a record that moved, are deleted. A listing that came back empty can no longer sweep a shelf.
- A conflict, on a changed record or on a new one, means the scan is stale. The operation runs once more from a fresh scan, guards included, then fails with the store's conflict error. The file name's next free suffix is chosen from that scan, so a new record never lands on a file made meanwhile.
- A patch may say what it was made from: `ItemPatch` gains `expected?: Partial<T>`, compared with the scanned record inside the chain. A difference refuses the patch and answers the live record. S5.P30 uses it for the free text of Wardrobe and Inventory items, and S5.P31 for Atlas entries and Disguises.

**A title that must be the only one.** In the Atlas and the Disguises a live title is held by one item in a tier. The rule becomes part of how a family binds the store (`uniqueTitle?: (record: T) => string | null`, null for an archived record) and runs in the kernel on every create, rename, restore, duplicate, copy and transfer, against the scan the write is made from. A title already taken is a refusal (`NAME_TAKEN`), not a second file. A duplicate or a copy is never asked for a title, so it chooses its "(copy)" title inside the same chain. The Wardrobe and the Inventory allow two items of one title and bind no such rule; there the suffix keeps the files apart.

The Wardrobe binds the same function. `createInMount`, `updateManyInMount` and `deleteInMount` in `lib/wardrobe/vault-writes.ts` keep their chain and their cycle check. Joining the Wardrobe to `createItemFolderStore` is not part of this spec.

### 5.11 Rendering a record keeps what Quilltap does not own

```ts
// lib/mount-index/record-files.ts
interface RecordFormat<T> {
  ownedKeys: readonly string[]
  fileName(record: T): string
  keys(record: T): Record<string, unknown>   // only owned keys; an absent key is removed
  body(record: T): string
  ext: '.md' | '.json'
}
export function renderRecord<T>(format: RecordFormat<T>, record: T, previousText: string | null): string
```

An owned key takes the record's value or is removed. Any other top-level key in the previous text stays where it was. This holds for Markdown frontmatter and for the Inventory's JSON. A previous text that starts a frontmatter block which cannot be parsed, or never ends, is refused, not replaced: `readFrontmatter` and its `FrontmatterUnreadableError` (S10.P2) decide it. A file closed because of such a block therefore stays as it is until a person mends it. YAML comments inside the block are still lost when that record itself is rewritten, because the block is parsed and written again.

`withPolicyLinesOf` is replaced by this. The serializers become formats: `buildWardrobeItemFile`, the three family `serialize` functions, `buildSystemPromptFile`, `buildScenarioFile`, `buildScenarioFileContent` and `composeSubpromptContent`.

**Component references that do not resolve.** `resolveAndCheckComponentItems` stops dropping them. It returns `heldRefs`, by item: titles that match nothing in the folder now, and the parts of a composite in a cycle. The item the rest of the app sees is unchanged. The render writes them back. A save that names new parts keeps a reference that did not resolve and replaces the parts that caused a cycle.

### 5.12 The five questions

1. **What can change while this runs?** Each door reads the live value inside its write, or names what it expects. That is the subject of the spec.
2. **What if a step fails?** A failed or malformed read throws before anything is written. A rename writes the new file before it deletes the old. A refused op costs that op, and its caller is told.
3. **Who else writes this?** Each door is a repository or store method, so tools, routes, effects and jobs share it. An import keeps a named whole write; a restore creates its records and updates none of these columns.
4. **Where else does this run?** `mutate` never leaves the process that calls it. Named methods with plain arguments run in either process; the doors that must hear their outcome are called in the server. Rows from older versions are still validated whole before a write; only the named part is stored.
5. **Zero, two, many, huge?** An empty op list writes nothing. A shelf of a thousand garments costs one write for one change. Two items made at once under one title are one item and one refusal where a title must be unique.

## 6. Phases

Every phase leaves `npm run lint`, `npx tsc`, `npm run typecheck:tests` and the unit and integration suites green. The failing test comes first. When it proves an item, the issue is filed and the commit says `Fixes #N`. An item whose test passes on HEAD is struck, with the exception in §4.1 for a test that another spec's phase has already turned green. Every phase with a B adds a CHANGELOG entry.

Flags: **B** a bug fix a user could notice; **W** a change under `web/`; **n** neutral, edits no existing test; **!** a high-risk diff, read by a second reviewer and the owner before it lands. No phase has M (schema), P (plugins or SDK) or C (the CLI package).

### S2.P1 A settings patch door
- **Changes:** `lib/instance-settings/index.ts` (`patchJsonSetting`, `salvageSetting`, the setters, `recordConsoleUpload`, `forgetConsoleUploads`, `updateInstanceSettings` taking a function), `lib/api/instance-setting-handlers.ts` and its nine routes, the five writers in `server/routes/v1/memories/route.ts`, `server/routes/v1/user/profile/route.ts`.
- **Needs:** nothing. S1.P14 follows it: it makes the plain readers strict and calls `salvageSetting` from `readSettingForEdit`.
- **Closes:** L037.
- **Failing test:** `__tests__/unit/lib/instance-settings/patch-json-setting.test.ts`. The read of `memoryMaintenance` throws once; a PUT of one field must fail and leave the row as it was. A second case stores a value with one bad cap override; changing `enabled` must keep the good overrides.
- **Gate:** `settings-store-chokepoint.test.ts` also fails when `writeJsonSetting` is called outside `patchJsonSetting`.
- **Docs:** `rules/data-and-jobs.md` (instance settings).
- **Flags:** B. **Size** medium, **risk** low.

### S2.P2 A door for changing one store file; the mailbox and the shared wardrobe move
- **Changes:** `editDatabaseDocument` in `lib/mount-index/database-store.ts`, over today's `expectedMtime` and `mergeBase`. `markAlerted` uses it, and keeps S10.P2's refusal of a letter whose front matter cannot be read; a letter that is gone is left gone. A new letter is written create-only. `move-shared-wardrobe-to-general.ts` writes create-only and takes the next free suffix; when the file at the name already carries the same `id`, the item counts as moved and its row is deleted.
- **Needs:** S10.P2, which changes `markAlerted` first (what a letter with unreadable front matter means). This phase writes the helper `__tests__/helpers/job-replay.ts` (§7).
- **Closes:** L047, L052.
- **Failing tests:** `lib/post-office/__tests__/mailbox.test.ts`: mark a letter, delete it, replay the buffered write through the applier; no letter may come back. `__tests__/integration/lib/mount-index/move-shared-wardrobe.integration.test.ts`: an item of the same title is already in General; both must exist afterwards. A second start after a failed row delete makes no copy. The mailbox case goes through the job child as it is before S4.P17. S4.P20 removes that path, and the case is then stated on `editDatabaseDocument` alone: a letter deleted between the read and the write stays deleted.
- **Docs:** `rules/document-stores.md` (the door).
- **Flags:** B. **Size** small, **risk** low.

### S2.P3 Scenario updates change what they name
- **Changes:** `updateScenarioSchema` (`lib/mount-index/scenarios-common.ts`) makes `body` optional and lets `description` be `''`. `ScenarioLocation.update` merges the patch over the file through `editDatabaseDocument`; a field that is absent is kept, an empty description removes it. `create` is create-only. `setScenarioDefaultInFolder` uses the door. `defaultScenarioInput` sends `{ isDefault: true }`; `archivedScenarioInput` sends `{ archived }`, with `isDefault: false` when archiving. `scenario-editor-modal.ts` always sends `description`.
- **Needs:** S2.P2.
- **Closes:** L045, L051.
- **Failing tests:** `lib/scenarios/__tests__/location.test.ts`: change the file's body, then update with only `isDefault`; the new body must stand. Update with only `body`; name, description and default must stand. `__tests__/unit/lib/ui/scenario/scenario-file.test.ts`: neither helper sends a body. `scenario-editor-modal.spec.ts`: emptying the description sends `''`.
- **Docs:** `rules/item-families.md` (scenarios); API.md through its generator; `help/project-scenarios.md` and `help/general-scenarios.md` only if they describe the old result.
- **Flags:** B W. **Size** medium, **risk** low.

### S2.P4 The base update writes the named columns
- **Changes:** §5.1. `base.repository.ts`, `store-backed.repository.ts`, `connection-profiles.repository.ts` (`patchApiKey`), `chats-messages.ops.ts` (`updateMessage`), `roleplay-templates.repository.ts`. `patchOnlyFields` and its three overrides go. The comments on the six hidden columns change.
- **Needs:** S1.P11, which rewrites the read half of the same functions. The rule that a repairing patch may land on an invalid row stays, and its test stays green unedited. First step, in its own commit: a characterization suite on HEAD that records, for each repository, what a one-field update leaves in every column.
- **Closes:** L041.
- **Failing tests:** `__tests__/integration/lib/database/repositories/named-column-updates.integration.test.ts`, on real SQLite. For each repository, a wrapped collection changes column B between the update's own read and its write, while the caller updates column A; B must stand. It fails on HEAD by construction. For L041 itself, one more case saves a character's description and lands `setChatAvatarOverride` from a `setImmediate` during the save. If that case passes on HEAD, L041 is struck as a bug, and the phase still lands as a change of default.
- **Gate:** the suite walks the repository container, so a new repository is covered without being listed. `base-repository-patch-only.test.ts` is rewritten to state the new rule. A grep-test refuses `$set: validated` in `lib/database/repositories/`.
- **Docs:** `rules/data-and-jobs.md` (Repositories); `rules/salon-turn.md` and `rules/concierge-and-images.md` where they say "patch-only"; the "patch-only" notes in `DDL.md`.
- **Flags:** B !. Every save in the product goes through this. **Size** medium, **risk** high.

### S2.P5 The primitives
- **Changes:** §5.2 and §5.3. `mutate`, `mutateJson` and `updateIf` on `unitOfWork` and `Table`; the synchronous body of `readForUpdate`; `mutateJson` throws `UnreadableColumnError`, which S3.P10 defines and this phase imports; `lib/utils/json-ops.ts`; `lib/utils/json-path.ts` with the importers of `lib/state/state-paths.ts`; the `patch` prefix. `setCharacterAvatar`, `setChatAvatarOverride`, `setEquippedInventory`, `removeEquippedInventoryId` and `setConciergeMode` are rebuilt on them with the same behaviour.
- **Needs:** S2.P4, S3.P7 (a repository knows its table definition), S3.P10 (the unit of work and the synchronous table), S1.P11 (`readForUpdate`).
- **Closes:** none.
- **Tests:** `__tests__/unit/lib/database/repositories/row-primitives-real-sqlite.test.ts`: each outcome; a failed read throws; a patch that repairs an invalid row lands, and one that leaves it invalid throws and writes nothing; unparseable JSON throws from `mutateJson`; `undefined` in `expected` throws; a nested call is a savepoint; the llm-logs and mount-index databases work the same. `__tests__/unit/lib/utils/json-ops.test.ts`. A type test that an async callback does not compile.
- **Gate:** `method-classification-guard.test.ts` covers the new names.
- **Docs:** `rules/data-and-jobs.md` (which primitive to use).
- **Flags:** none. Neutral but for one existing test, which imports the moved path module and changes that line only. **Size** medium, **risk** medium.

### S2.P6 Decisions made before a slow call
- **Changes:**
  - *History, proposals.* `historyFilings.settle` and `updateProposal`, both on `updateIf`. The sweep runs in the server (S4.P16), so it hears a miss. It reads the pending proposal again before it writes, and the write carries `status: 'pending'` as its condition. If the proposal was settled meanwhile, the sweep plans once more from the new state. If that misses too, it files a new proposal holding only the new facts, whose text is the current standing file with those facts added as lines, made without a model. `acceptStandingProposal`'s redraft is conditional too, and on a miss answers with the live row.
  - *History, entries.* After drafting and before the first write, `runHistorySweep` reads the cursors again. A chat whose cursor moved is dropped from the run, with its items and its world changes. The cursor moves are conditional inside the one transaction S4.P16 gives the sweep, so a stretch settled in the last moment rolls that transaction back; S4.P16's take-back removes the documents and the retry starts from the new cursors.
  - *Auto-Configure.* `connections.applyAutoConfigure` reads the live row and calls `profileUpdateFromAutoConfigure` as S12.P10 leaves it, which says which fields may be written at all. If provider, model or base URL differ from when the run started, nothing is written and the route answers 409 with a sentence saying so. Otherwise it writes the result over the live parameters, and leaves alone each field whose value changed during the run.
  - *Calliope.* `chats.decideProposal` records a decision only on an undecided proposal. The second window gets the existing "already kept" 409.
- **Needs:** S2.P5, S4.P16 (the sweep in the server, with one transaction), S12.P10 (which fields a run may write). S12.P21 follows it with the answer's schema, and S7.P13 builds on `decideProposal`.
- **Closes:** L039, L040, L044, L050.
- **Failing tests:** `__tests__/unit/lib/history/history-sweep-run.test.ts`: settle the pending row inside the mocked draft; a pending row with the new facts must exist afterwards. Move the cursor inside the mocked draft; no entry may be filed for that chat. `__tests__/unit/lib/services/auto-configure-apply.test.ts`: change `parameters` during the run, and in a second case the model. `__tests__/integration/lib/repositories/calliope-keep-twice.integration.test.ts`: two `?action=keep` calls together on a real database store; exactly one may succeed. If one already answers 409 on HEAD, L050 is struck and the conditional write still lands.
- **Docs:** `help/histories.md`; `help/connection-profiles.md` (what happens when the profile is edited during a run); `rules/data-and-jobs.md`.
- **Flags:** B. **Size** large, **risk** medium.

### S2.P7 Adding tags, and the avatar maps
- **Changes:** `TaggableBaseRepository.addTags`, used by `helpers.ts` and `apply-chat-merge.ts`. `clearCharacterAvatar` and `removeAvatarOverridesNaming`, with their two callers. The tag DELETE route is not part of this phase: S11.P14 moves it onto `clearReferencesTo` and deletes `characters.removeTagFromAll`.
- **Needs:** S2.P5, S11.P14.
- **Closes:** none. L046 is closed by S11.P14.
- **Tests first:** `__tests__/integration/lib/repositories/keyed-lists.integration.test.ts`. The two halves of a merge add different tags, one inside the other's read; both must be there. An avatar set while a deleted picture is being scrubbed from the chat stays.
- **Docs:** `rules/data-and-jobs.md` (tags).
- **Flags:** B. **Size** small, **risk** low.

### S2.P8 One door for state
- **Changes:** §5.5, state only. `lib/state/tier-store.ts`; `patchState` on chats, projects and groups; `editState` on `document-store-overlay.ts`; the `state` tool, the state half of `side-effects.ts`, `lib/api/state-handlers.ts`, the general-state route. The guards of S2.P22 on state become `readTier`.
- **Needs:** S2.P2, S2.P5, S2.P22, S4.P18 with its measurement recorded, S4.P20 (which deletes the overlays).
- **Closes:** nothing by itself. It mends the state half of L035, which S2.P9 closes. The issue for L035 is filed here.
- **Failing tests:** `__tests__/integration/lib/repositories/state-during-turn.integration.test.ts`, in the server process on real databases. The `state` tool sets one key, and the person saves another inside a read the tool makes between its own read of the tier and its write; both must stand. The same for a custom tool that consults a model, for all four tiers, with the person's save made inside the last read before the effects land. Two sets in one turn both stand. A file that becomes malformed inside the call is refused and its text left alone, and the turn goes on. The refusals of S2.P22 keep passing unedited, and the chat's own column joins them: a state column that does not parse is not overwritten.
- **Gate:** `__tests__/unit/lib/state/state-tier-chokepoint.test.ts` fails on a `state:` key in an `update(` call and on `writeGeneralState` outside the tier store.
- **Docs:** `rules/tools-and-consoles.md` (the state door); `help/chat-state.md` (two changes to different keys both stand).
- **Flags:** B. **Size** large, **risk** medium.

### S2.P9 One door for the fact sheet
- **Changes:** §5.5, fact sheets. `patchMetadata(id, ops)`; the malformed rule in `METADATA_ENTRY`; effects and progressions as ops; `run-custom-handler.ts` stops the run when the character cannot be read; `replaceMetadata` for the character PUT, which refuses a malformed file with the 409 that `patch-metadata` gives. The guard of S2.P22 becomes the engine's rule.
- **Needs:** S2.P8, S2.P22, S4.P18 with its measurement recorded, S4.P20.
- **Closes:** L035.
- **Failing tests:** `__tests__/integration/lib/repositories/metadata-during-turn.integration.test.ts`: as in S2.P8, plus two progressions changed by two writers and one that no longer validates after the merge. `characters.update({ metadata })` on a sheet that does not parse throws and leaves the text alone. `side-effects-metadata-unreadable.integration.test.ts` from S2.P22 passes unedited.
- **Gate:** the malformed rule is tested through the layout table, so a new JSON file in a vault is covered. A grep-test refuses `metadata:` in `characters.update(`.
- **Docs:** `rules/characters.md`, `rules/tools-and-consoles.md`; `SYSTEM_FLOWCHARTS.md` (the metadata chart); `help/custom-tools.md` only where it describes the old result.
- **Flags:** B. **Size** medium, **risk** medium.

### S2.P10 One door for the physical description
- **Changes:** `characters.patchPhysicalDescription`; the malformed rule in `PHYSICAL_ENTRY`; the backfill job (`onlyIfEmpty`), the character PUT, `lib/search-replace/character-plan.ts`; the lock in the character vault engine. S3.P18 gives the method its entry among the writes a job may still send.
- **Needs:** S2.P5, S2.P9 (the codec rule).
- **Closes:** L043.
- **Failing test:** `__tests__/unit/lib/background-jobs/handlers/character-headshoulders-backfill.test.ts`: change another tier inside the mocked model call, then apply the job's writes; the change must stand. In a second case the head-and-shoulders text itself is written by hand meanwhile and must stand. The job stays in the child, so the case uses `job-replay.ts`: the named method is stored and the parent runs it on the live files.
- **Docs:** `rules/characters.md`.
- **Flags:** B. **Size** medium, **risk** low.

### S2.P11 Clothes and carried objects as changes
- **Changes:** §5.7. `OutfitChange`, `outfitGestureOf`, `commitEquippedOutfit`, `changeEquippedInventory` and their callers (`outfit-displacement.ts`, `fitting.ts`, `apply-outfit-selections.ts`, `rollback.ts`, `equip.ts`). `setEquippedOutfit` goes. In S4's list of writes the job child refuses, `changeEquippedInventory` takes the place of the two methods it replaces. The new methods announce as those did.
- **Needs:** S2.P5, S3.P16 (`commitEquippedOutfitSync`, with the read inside), S4.P18 with its measurement recorded, S4.P20.
- **Closes:** L042, L048.
- **Failing tests:** `__tests__/integration/lib/repositories/outfit-during-turn.integration.test.ts`, in the server process: a tool adds a hat, and the person changes shoes inside a read the tool makes between its own read of the outfit and its write; both must stand, and the hat is credited once. The same for two carried objects. `__tests__/unit/lib/database/repositories/wardrobe-wear.repository.test.ts`: the first read fails; the call must throw and the other characters keep their clothes. The chat is gone; the call must throw and credit nothing.
- **Gate:** `equip-chokepoint-fence.test.ts` fails on any write of `equippedOutfit` or `equippedInventory` outside `chats.repository.ts` and `wardrobe-wear.repository.ts`.
- **Live:** the by-hand pass of §7, which may be deferred.
- **Docs:** `rules/item-families.md`, the `equippedOutfit` and `equippedInventory` notes in `DDL.md`.
- **Flags:** B. **Size** large, **risk** medium.

### S2.P12 A rollback counts the change just made
- **Changes:** `rollbackWardrobe` settles this character's pending `append` intent before it chooses a target, and takes it out of the turn's container. The current outfit is then the one being worn.
- **Needs:** S2.P11.
- **Closes:** L053.
- **Failing test:** `lib/wardrobe/__tests__/rollback.test.ts`: in outfit 3, put on a coat, roll back with no number; the result must be outfit 3, with the coat outfit recorded as 4. Ask for 3 by number; it must be allowed. The same inside a room's turn, which runs in the server.
- **Docs:** `help/wardrobe.md` (it says that a change made earlier in the same reply may not appear yet); `rules/item-families.md`.
- **Flags:** B. **Size** small, **risk** low.

### S2.P13 The project roster, and conditional saves of store fields
- **Changes:** `editProperties` on the store overlay; `projects.addToRoster` and `removeFromRoster`; the two roster actions. `updateIf` on the store-backed base (§5.2), for characters, projects and groups. The rule that an archived character may not join stays in the action; S5.P28 moves it.
- **Needs:** S2.P2, S2.P5, S2.P10 (the lock in the character vault engine).
- **Closes:** L049.
- **Failing test:** `__tests__/unit/server/routes/v1/projects/[id]/roster-concurrent.test.ts`: two removals whose bodies are held on promises, then released together; both characters must be gone. `__tests__/integration/lib/repositories/store-backed-update-if.integration.test.ts`: a project's instructions changed meanwhile answer `changed` with the live text, and neither the file nor the row is written.
- **Docs:** `rules/data-and-jobs.md`.
- **Flags:** B. **Size** medium, **risk** low.

### S2.P14 A write to a store file says what it assumes
- **Changes:** `DocumentWriteMode` (§5.4) becomes required on `writeDatabaseDocument`, as a wrapper that maps onto S8's `Expect`. The refusal of a file that is gone, which S4.P20 leaves in the store, takes the name `ifMtime`. The writers converted by then state theirs. Every other call states `{ overwrite: 'unreviewed' }`, which is what it does today.
- **Needs:** S2.P2, S2.P3, S2.P8, S4.P20.
- **Closes:** none.
- **Gate:** `__tests__/unit/lib/mount-index/document-write-mode-chokepoint.test.ts` holds the number of `'unreviewed'` calls per file. The numbers may only fall. It also lists the files that may use each other reason. S8.P22 later adds a fourth reason, `delete-by-request`, and S8.P22 and S8.P32 extend this gate.
- **Docs:** `rules/document-stores.md`.
- **Flags:** none; behaviour does not change, but test doubles of the function do. **Size** medium, **risk** low.

### S2.P15 One item save writes one file
- **Changes:** §5.10. `lib/mount-index/record-files.ts`; scans that keep path, text and mtime; `createItemFolderStore`, `lib/wardrobe/vault-sync.ts`, `lib/wardrobe/vault-writes.ts`; the folder operations in `item-folder-ops.ts` that project again; `expected` on `ItemPatch`, for S5. `replaceVaultFolder` for the character vault.
- **Needs:** S2.P14, S4.P20 (no store write is replayed from a job).
- **Closes:** L033.
- **Failing tests:** `__tests__/integration/lib/repositories/shelf-during-turn.integration.test.ts`, in the server process, for each of the four families: a tool creates one item, and between its scan of the shelf and its first write the person edits a second file, renames a third and deletes a fourth through the document routes; all four results must stand, with no second file under one id. `__tests__/unit/lib/mount-index/item-store.test.ts`: change one of three records; exactly one write. A create after a folder listing that came back empty deletes nothing. A patch whose `expected` differs writes nothing and answers the live record.
- **Kept from before:** the four `vault-projection-*` suites, `projection-foreign-files.integration.test.ts` and `open-documents-follow-renames.integration.test.ts` keep their assertions about names, suffixes, foreign files and open documents. Only assertions that untouched siblings are written again change.
- **Gate:** `writeRecordChanges` is the only item-family caller of the store writer (grep-test).
- **Docs:** `rules/item-families.md`, `rules/document-stores.md`.
- **Flags:** B !. It decides which files on a shelf are written and which are deleted. **Size** large, **risk** high.

### S2.P16 Item files keep what Quilltap does not own
- **Changes:** §5.11 for the four item families. `RecordFormat` and `renderRecord`, Markdown and JSON; `heldRefs` in the wardrobe parser and format. The loss of YAML comments when a record itself is saved is filed as an issue.
- **Needs:** S2.P15, S10.P2 (`readFrontmatter`, which says when a block cannot be read).
- **Closes:** L038.
- **Failing tests:** `__tests__/unit/lib/wardrobe/held-component-refs.test.ts`: make a coat's `types` invalid, save the outfit that contains it, mend the coat; the outfit must still contain it. The same for a cycle, when the outfit is saved without naming its parts. `__tests__/unit/lib/mount-index/record-files.test.ts`: an unknown key survives a save, for each format, in Markdown and JSON.
- **Gate:** the format test runs over every registered format, so a new record kind must pass it.
- **Docs:** `rules/item-families.md`; `help/wardrobe.md` (parts that cannot be read are kept).
- **Flags:** B. **Size** medium, **risk** medium.

### S2.P17 Prompts, scenarios and subprompts keep it too
- **Changes:** the same render for `lib/characters/vault/items.ts` (`addFolderItem`, `rewriteFolderItem`), the store scenarios and `lib/subprompts/subprompts.ts`. Rewrites carry the scanned mtime, and new files are create-only. `withPolicyLinesOf` is deleted, because `renderRecord` covers it.
- **Needs:** S2.P16.
- **Closes:** none. S5.P23 builds on it.
- **Tests:** `record-files.test.ts` gains the four formats. `__tests__/unit/lib/characters/vault-items-conditional.test.ts`: a prompt changed by another writer between the scan and the save is not overwritten.
- **Gate:** `__tests__/unit/lib/mount-index/record-file-chokepoint.test.ts` fails on a store write of rendered frontmatter outside `record-files.ts` and `editDatabaseDocument`.
- **Live:** the by-hand pass of §7, which may be deferred.
- **Docs:** `rules/document-stores.md`, `rules/characters.md`.
- **Flags:** B. **Size** medium, **risk** medium.
- Private findings: see `.claude/plans/`.

### S2.P18 The last unreviewed store writes: vaults and owner stores
- **Changes:** `lib/characters/vault/write.ts`, `lib/characters/vault/scaffold.ts` and `lib/database/document-store-overlay.ts` give each write its mode: `seed` or create-only for a new store, `ifMtime` for each later one.
- **Needs:** S2.P10, S2.P13, S2.P14.
- **Closes:** none.
- **Gate:** the baseline for these files reaches zero.
- **Flags:** none. **Size** medium, **risk** medium.

### S2.P19 The last unreviewed store writes: everything else
- **Changes:** `lib/file-storage/commonplace-digest-vault-bridge.ts`, `lib/file-storage/conversation-summary-vault-bridge.ts`, `lib/startup/sync-conversation-summary-titles.ts`, `lib/image-gen/aesthetic.ts`, `lib/wardrobe/wardrobe-instructions.ts`, `lib/services/character-optimizer.service.ts`, and what remains in `lib/mount-index/` and `lib/doc-edit/path-resolver.ts`.
- **Needs:** S2.P14, S2.P17.
- **Closes:** none.
- **Gate:** `'unreviewed'` is removed from the type, and the baseline with it.
- **Docs:** `rules/document-stores.md` (the list of reasons).
- **Flags:** none. **Size** small, **risk** low.

### S2.P20 Structured columns leave the update type: characters, projects, groups, profiles
- **Changes:** §5.9. `RowPatch`; `overwriteColumns`; the columns listed for these repositories; the callers that pass a variable (the character, project and group PUTs, `owner-records.ts`, `character-plan.ts`, the import reconcile, and the project and group overwrites in `import-entities.ts`). `lib/backup/restore/` needs no change: it passes none of these columns to `update`.
- **Needs:** S2.P7, S2.P8, S2.P9, S2.P10, S2.P13.
- **Closes:** none.
- **Gate:** `__tests__/unit/lib/database/structured-columns-chokepoint.test.ts`: every JSON or list column in a repository schema is closed, or listed with an owner or a reason. The columns of chats are left to S2.P21. The list of `overwriteColumns` callers is fixed.
- **Docs:** `rules/data-and-jobs.md`.
- **Flags:** none. **Size** medium, **risk** low.

### S2.P21 Structured columns leave the update type: chats and history filings
- **Changes:** the five chat columns and the three filing columns of §5.9. The chat columns are entered in the column table that S6.P11 begins, each with its owner; S7.P16 reads the same table. The job child's overlays are not touched here: S4.P20 has deleted them.
- **Needs:** S2.P6, S2.P7, S2.P8, S2.P11, S2.P20, S4.P18 with its measurement recorded, S4.P20, S6.P11 (the column table).
- **Closes:** none.
- **Gate:** the same test, which reads the column table for chats. A JSON column that `update` may still write has a reason or the S7 phase that closes it.
- **Docs:** `rules/data-and-jobs.md`.
- **Flags:** none. **Size** medium, **risk** low.

### S2.P22 A tool does not write over a sheet or a state it could not read
- **Changes:** a guard only, on the readers that exist. In `applyWriteEffects`, before the fact sheet is written, `metadata.json` is read strictly; when it does not parse, is not an object, or the read fails, the sheet's effects are dropped with a warning and reported as not applied, and the state effects go on. In the `state` tool, `resolveTier` asks `readProjectStoreUnreadableState`, its group twin and `readGeneralStateTier`. On an unreadable tier `set` and `delete` answer an error that names the tier and says that its `state.json` must be mended, and `fetch` of that tier says the same. An absent file is still an empty one. It holds in the server and in the job child, because it only reads.
- **Needs:** nothing. It runs early, before the job model moves. S2.P8 and S2.P9 later put the rule in the door every writer shares; a character PUT and a state route keep today's behaviour until then.
- **Closes:** L034, L036.
- **Failing tests:** `__tests__/integration/lib/pascal/side-effects-metadata-unreadable.integration.test.ts`: a sheet with a typo, and an effect on one key; the text must be unchanged and the effect reported as not applied. The same for a progression, for a read that fails, and for a run that also writes state, whose state effect lands. `__tests__/integration/lib/tools/state-tool-unreadable-tier.integration.test.ts`: General, project and group `state.json` with a trailing comma, and holding a list; `set` and `delete` must refuse and leave the text alone. A tier with no file still takes a `set`.
- **Gate:** none of its own. The tests above run unedited through S2.P8 and S2.P9, whose gates take over.
- **Docs:** `rules/tools-and-consoles.md`; `help/chat-state.md` (the state tool refuses an unreadable tier); `help/custom-tools.md` (an effect is skipped when the sheet cannot be read).
- **Flags:** B. **Size** small, **risk** low.

### S2.P23 One title, one item, in the Atlas and the Disguises
- **Changes:** §5.10, "A title that must be the only one". `uniqueTitle` on `ItemFolderStoreConfig`, bound by `lib/atlas/vault-writes.ts` and `lib/disguises/vault-writes.ts`. The kernel checks it in `create`, `createMany`, `updateMany` and the folder operations, on the scan the create-only write is made from. `nameFree` and the `guard` option it needed go from both `item-mutations.ts`. `duplicateAtlasEntry`, `copyAtlasEntriesToFolder` and their Disguises twins choose the "(copy)" title inside the chain, through a record made from the scan.
- **Needs:** S2.P15. It runs after it.
- **Closes:** none in the ledger; the candidate in §4.2. An issue is filed only if its test fails first.
- **Failing tests:** `__tests__/integration/lib/mount-index/unique-item-titles.integration.test.ts`, for both families: two duplicates of one entry made at once get two different titles; two creates of one title at once give one item and one `NAME_TAKEN`; a file with that title written through the document routes between the scan and the create is a refusal, not a second file; two titles that make the same file name both land; an archived item holds no title. A Wardrobe case shows that two garments of one title are still allowed.
- **Gate:** the same suite walks every family bound to the store, and each must say whether its titles are unique.
- **Docs:** `rules/item-families.md`.
- **Flags:** B. **Size** small, **risk** low.

**Order.** P22 comes first of all and needs nothing. P1 needs nothing built either, and P2 and P3 only S10.P2. P4 waits for S1.P11, and P5 for S3.P10. P7 waits for S11.P14. P6 to P21 and P23 run after S4.P20, because the job child's overlays are gone by then and nothing here has to serve them; within them, any order that respects the needs. P14 opens the file half, P15 to P19 and P23 finish it, and P20 and P21 close the types.

The high items L034 and L036 are split off as S2.P22, a guard that needs nothing built. L033 and L035 cannot be split the same way: a refusal would have to know that the value changed, and that is the keyed or conditional write itself.

**What other specs take from here.** S1.P14 takes `salvageSetting` and the patch door (P1). S3.P14 follows P4, and S3.P18 follows P10 and P11. S5.P22 takes `updateIf` (P5) and its form for store fields (P13); S5.P23 takes P17; S5.P24 takes P8; S5.P28 takes the roster (P13). S7.P13 takes `decideProposal` (P6), and S7.P16 the primitives (P5). S8 takes `OverwriteReason` (P14).

### S2.P24 Cases left by S2.P22

Flags: B. Closes L307. Needs S2.P22.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L307** (a fault; its test fails first, and it gets an issue). From S2.P22. In `statePathChoices` (lib/tools/operator-form/resolve.ts), tell an unreadable tier from an empty one. Use the readers the `state` tool uses (`readGeneralStateTier`, `isStateUnreadable` with the project and group store readers, `loadGroupCandidates` with its `incomplete` flag, in the strict scope), or `readTier` once S2.P8 has landed. For an unreadable tier return no options and an `emptyNote` that says the tier's saved state could not be read, in place of 'Nothing is stored there yet'. Test first, in `__tests__/unit/lib/tools/operator-form/resolve.test.ts` or an integration suite on real stores: for each of project, group and general, a malformed `state.json` and a failed read give the new note, and a missing file still gives the old one.

2. From S2.P22. Until this phase lands, a `state` tool `set` on the general tier can still replace the whole `state.json` when only the first read of General's store id fails, because `writeGeneralState` reads the id again. Add to the planned tests a case in `state-tool-unreadable-tier.integration.test.ts`: the pointer read fails once, `set` and `delete` on `general` refuse, and the file's text is unchanged. Also correct the last leftover in section 9 of refactor-5-1-atomic-writes.md, which says only that the tier 'still reads as empty'. (It was given to S1.P5, which has landed or is not in the queue: check whether that row took it, and do it here if not.)

3. From S2.P22. In docs/developer/features/refactor-5-1-atomic-writes.md, section 9, the paragraph 'The high items L034 and L036 are split off as S2.P22...' sits after two blank lines under the S2.P22 outcome entry. Move it above the '### S2.P22 - 2026-12-28' heading (or to the end of section 6, beside 'Order'), so that later outcome entries are not appended after it, and leave single blank lines. Docs only, no test.

4. From S2.P22. In side-effects-metadata-unreadable.integration.test.ts, case 'drops the effect when the sheet cannot be read before the write', make the findByMountPointAndPath spy throw only while strictRepositoryFailuresActive() is true and call the real method otherwise (today it answers null outside the strict scope, so the vault write's own path check can fail and hide a missing guard). Also spy on characters.update and assert that it was never called with a metadata key. Prove it by taking the strict read out of factSheetBase in lib/pascal/side-effects.ts: the case must then fail. Land it before S2.P9, which must pass this suite unedited.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S2.P25 Cases left by S2.P1

Flags: B. Closes L365, L366. Needs S2.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L365** (a fault; its test fails first, and it gets an issue). From S2.P1. Send only the changed cap. In lib/api/contract/schemas/memories.ts (maintenanceConfigSchema) let perCharacterCapOverrides carry changed keys, a number to set and null to remove, and in handleWriteMaintenanceConfig (server/routes/v1/memories/route.ts) lay them over current.perCharacterCapOverrides inside the function given to setMemoryMaintenanceSettings, as `phases` already is. In MemoryCapSettings.commitOverride post only the one character's key. Update API.md through its generator, and strike the last sentence of the S2.P1 outcome in the spec. Tests that must fail first: a route test on the real in-memory settings table where a cap for A is stored, a POST naming only B is sent, and both remain, and a null removes only its own key; and a Vitest case in memory-cards.spec.ts where a card showing an empty map posts only the character that was edited, and clearing one posts null for it.

2. **L366** (a fault; its test fails first, and it gets an issue). From S2.P1. Make PUT /api/v1/settings/chat take part of a nested preference object and merge it inside the door. In ChatSettingsPutSchema make the nested objects patches with no defaults filled in (patchSchemaOf, conciergeSettings and its inner display and preScreen included; patchSchemaOf itself strips defaults one level deep only), and have updateChatSettings call updateInstanceSettings with a function that lays the sent fields over `current`; maps and arrays inside an object are still replaced whole. The debug log in updateChatSettings reads conciergeSettings.preScreen.enabled and must stand a partial object. In web/src/app/surfaces/settings-cards/shared/chat-settings-edits.ts have merge() and concierge() send only the changed fields, keeping the optimistic cache write whole (injectChatSettingsMutation in web/src/app/data/chat-settings.ts lays the patch over the cached row one level deep, so a partial object would blank the rest). Do the same for every other writer that sends a whole object: web/src/app/surfaces/settings-cards/system/auto-lock-card.ts; web/src/app/surfaces/settings-cards/chat/core-whisper-card.ts; answerMemoryQuestion in web/src/app/surfaces/salon/message-actions.ts, which sends memoryCascadePreferences with a guessed onSwipeRegenerate of DELETE_MEMORIES when the settings are not loaded, and should send only onMessageDelete; and the quick setup's cheapLLMSettings (lib/ui/first-run/wizard-api.ts, lib/ui/first-run/save-configuration.ts, web/src/app/startup/first-run/quick-setup.ts). Then grep putChatSettings and injectChatSettingsMutation for any other. A whole object must still be accepted. Correct the comments that say cards send whole objects, in the route and in lib/instance-settings/realtime.ts (S2.P25 item 4). Tests that must fail first, on a real in-memory settings table: two PUTs that each send a different field of one nested object both stand; the same for a field inside conciergeSettings.preScreen; a PUT of one field over a stored object with one damaged field keeps the other good fields; a Vitest case that a card's switch sends only its own field while the cached object stays whole; and one that remembering a delete answer in the Salon sends onMessageDelete alone.

3. From S2.P1. In lib/tools/legacy/__tests__/text-block-parser.test.ts, replace the 2,000 ms wall-clock limit in 'reads a very long reply full of openings without stalling' with a check that does not depend on the load: for instance compare processor time (process.cpuUsage) at size n and 4n and refuse worse than the expected growth, or use smaller inputs with a wide limit. Show that the new check still fails when findUnfinishedTextBlock is given a pattern that backtracks badly. If the measurement shows findUnfinishedTextBlock itself growing quadratically on these inputs, say so and bound it.

4. From S2.P1. Land with S2.P25 item 2. Rewrite the second paragraph of the module comment in lib/instance-settings/realtime.ts to say what is true then: a card sends the fields it changed and the door merges them, while a list or map saved whole (the Taboo phrases) can still be written from an old copy, so every window must be told to read again. Keep the #1064 reference.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S2.P26 Cases left by S2.P1

Flags: none. Needs S2.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S2.P1. In the Fixes entry 'Saving part of a setting no longer resets the rest of it' in docs/CHANGELOG.md, limit the claim to saves that send only the changed field: the memory settings, the other instance settings and the theme. Say that a card which sends a whole object or list still starts from what it shows. If S1.P15 and the per-character caps fix (S2.P25 item 1) have both landed first, check the sentence against the code and narrow only what is still untrue. Docs only, no test.

2. From S2.P1. In docs/developer/rules/data-and-jobs.md, in the rule 'A change to part of a setting is made on the stored value, inside the write', add a clause after 'are changed only by patchJsonSetting': two writers replace a value whole and do not use the door, setMaxConcurrentJobs (a single number) and writeImportedInstanceSetting (an import), and the WRITERS list in settings-store-chokepoint.test.ts allows them by name. Docs only, no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S2.P27 Cases left by S2.P24

Flags: B. Closes L392. Needs S2.P24.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L392** (a fault; its test fails first, and it gets an issue). From S2.P24. Let a list say that it is partial. Add an optional note to `ToolFieldChoices` (lib/tools/operator-form/types.ts, and the API contract's schema if it names the fields) that is shown beside a list that is not empty. In `groupChoices` (lib/tools/operator-form/resolve.ts) set it when `incomplete` is true and some groups loaded: one of the character's groups could not be read, and its name can be typed. Draw it in web/src/app/surfaces/salon-tools/choice-field.ts through the `note` computed, together with the `truncated` text when both apply; today `emptyNote` is drawn only when nothing is listed. Tests that must fail first: in operator-form-state-paths.integration.test.ts, a character in two groups of which one cannot be read gets the other as an option and the note; and a Vitest case that the choice field shows the note beside a list with options. Check the CHANGELOG sentence 'Its list of groups does the same' against the result.

2. From S2.P24. In docs/developer/API.md (the `?action=run-tool-choices` bullet) and in the module header of lib/tools/operator-form/resolve.ts, both of which say that a list that cannot be read is left out so the field stays a text box, add the exception: for `state`, a tier or group list that could not be read comes back as an open list whose `emptyNote` says so. Docs and comment only, no test.

3. From S2.P24. In docs/developer/rules/tools-and-consoles.md, the paragraph 'What Run Tool offers for a parameter is one table and one resolver', reword the last sentence ('An empty list says "none" only when the read succeeded'): state it as the rule for any new or changed list, say that `state`'s paths and groups keep it today, and that the other lists follow with S1.P21. If S1.P21 has landed first, check every list and leave the general sentence if it is then true. Do it with S2.P27 item 2. Docs only, no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S2.P28 Cases left by S2.P24

Flags: B. Closes L402. Needs S2.P24.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L402** (a fault; its test fails first, and it gets an issue). From S2.P24. In lib/tools/operator-form/resolve.ts, make loadTierState (and readTierForPaths, which passes its result on) tell 'no group chosen' from an empty state. In the catch for StateGroupResolutionError, keep null when `incomplete`, keep {} only for the code NO_GROUPS, and for GROUP_REF_REQUIRED, GROUP_NOT_FOUND and GROUP_AMBIGUOUS return a distinct result. statePathChoices then answers open([], { dependsOn, emptyNote }) with a note such as 'Choose a group first to list its paths — or type a path.', as the files field does when no store is chosen. Do not say that nothing is stored. Tests that must fail first, in __tests__/integration/lib/tools/operator-form-state-paths.integration.test.ts: a character in two readable groups with context 'group' and no group named gets no path options and the choose-a-group note, not 'Nothing is stored there yet'; the same with a name that matches neither group. Naming one of the two must still list its paths, and the existing cases for a character in no group and for an unreadable group must pass unedited. It touches the same file as S2.P27, so land it with or after that row.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Test | Phase | Fails when |
|---|---|---|
| `settings-store-chokepoint.test.ts` (extended) | P1 | a setting is written outside the patch door |
| `named-column-updates.integration.test.ts` | P4 | an update writes a column the patch did not name, in any repository |
| `row-primitives-real-sqlite.test.ts` | P5 | a primitive reads softly, or misreports a miss |
| `side-effects-metadata-unreadable.integration.test.ts` and `state-tool-unreadable-tier.integration.test.ts` | P22, P8, P9 | a tool writes over a sheet or state it could not read |
| `state-tier-chokepoint.test.ts` | P8 | state is written outside the tier store |
| the vault layout codec test | P9, P10 | a write starts from a malformed file |
| `equip-chokepoint-fence.test.ts` (tightened) | P11 | an equipped column is written elsewhere |
| `document-write-mode-chokepoint.test.ts` | P14, P18, P19 | an unconditional store write is added |
| `item-store.test.ts` (one record, one write) | P15 | a save touches a sibling file |
| `unique-item-titles.integration.test.ts` | P23 | a family does not say whether titles are unique, or two live items share one |
| `record-files.test.ts` over every format | P16, P17 | an unknown key is dropped |
| `record-file-chokepoint.test.ts` | P17 | a record is rendered and written outside the door |
| `structured-columns-chokepoint.test.ts` | P20, P21 | a JSON column has neither a door nor a listed reason; for chats it reads S6.P11's table |

Tests that must keep passing with their assertions unchanged: `history-sweep-cursors-forward-only.test.ts`, `characters-set-chat-avatar-override.test.ts`, `chats-set-character-avatar.test.ts`, `metadata-vault-roundtrip.test.ts`, `physical-description-clear.test.ts`, `upsert-by-key-real-sqlite.test.ts`, `item-folder-write-chain.test.ts`, and S1.P11's `base-repository-update-unreadable-real-sqlite.test.ts`.

**The "during a turn" tests** (P8, P9, P11, P15) run a tool in the server process against real databases. The other person's save is made inside a named step between the tool's read and its write, by a wrapped repository read or a mocked consult, so the test does not depend on timing. They replace tests that would have buffered a job and applied it: after S4.P17 a room's turn no longer runs that way, and such a test would pass while the fault remained.

**`__tests__/helpers/job-replay.ts`** serves the two items that do run in the child: run a handler in a job scope against real databases, do something as the person, then apply the batch with the real applier. It is written in S2.P2 and used again in S2.P10. S17 owns it afterwards.

By hand on the scratch instance, once after S2.P11 and once after S2.P17: start an autonomous room whose characters may dress themselves and keep state. While a turn runs, edit another key of the state, change shoes, and edit and delete two garments. All of it must stand when the turn ends. Both passes may be deferred: when the scratch server cannot run, the phase lands on its tests and the pass is listed under "Waiting on the owner".

## 8. Decisions

**From the owner (2026-12-28), binding here:** D2 (scope, `web/` callers included), D3 (an issue per bug, security findings private), D4 (change the defaults), D5 (autonomous turns move to the server process, and no overlay goes before the delay is measured; so the phases that rely on that wait for S4.P18 and S4.P20), D6 (failed reads throw; writes never hide their own failure), D7 (keyed records merge; free text and whole values are checked, in S5, on the doors built here), D11 (policy front matter is honoured whatever the file; S9 records why a file is closed), D14 (a block that cannot be parsed is never rewritten).

**Settled in this spec:**

| Choice | Reason | Overrule before |
|---|---|---|
| Two writers of one state object or fact sheet merge by key. The same key: the last write stands. | It is what the audit recommended and what D7 asks for keyed records. Refusing would lose a character's action over an unrelated key. | S2.P8 |
| When a person and a character change the **same** item, the character's change is laid over the item as it stands: only the fields it named change. The same field: the last write stands. | The turn now runs in the server, so the change is applied at once and the lines need no merging. It is the rule for state and fact sheets too. | S2.P15 |
| An item a person deleted while a tool was changing it stays deleted, and the tool is told. | The deletion is a decision by the person. | S2.P15 |
| In the Atlas and the Disguises a title already taken is refused, not saved as a second file. In the Wardrobe and the Inventory two items may share a title. | A name must lead to one entry there. Two identical garments are ordinary. | S2.P23 |
| Until the doors exist, a tool that finds a fact sheet or state it cannot read changes nothing and says so. | A small guard now is worth more than the whole door later. | S2.P22 |
| Frontmatter keys Quilltap does not own are the person's and are kept, in every record file. | People use these files in other editors. | S2.P16 |
| A stored setting with one bad field keeps its good fields. The bad one takes its default, and the log names the bad fields, not their contents. | Refusing would leave a card that cannot be saved at all. The log is a file people share. | S2.P1 |
| Auto-Configure writes nothing when the model changed under it, and leaves alone each field the person changed during the run. | A result for another model is wrong. A person's later choice wins. | S2.P6 |
| A stretch closed or dismissed during a sweep is dropped from that sweep, with its world changes. | The dialog promises that nothing from a dismissed stretch is filed. | S2.P6 |
| When the standing proposal was settled meanwhile, the new facts get a proposal of their own, whose text is made without a model if need be. | Facts are not lost, and a job is not run twice for a wording. | S2.P6 |
| An outfit part that does not resolve is kept in the file. | A file that is wrong for a minute must not cost data. The cost is a stale line, which can be deleted by hand. | S2.P16 |
| `state.json` that does not parse is refused by tools and effects. Only the State dialog may replace it, after showing the text. | The dialog already works that way, and custom tools already skip such a tier. | S2.P8 |
| The stored row is read unvalidated and the merged row must be valid, for `update` and `mutate` alike. | A patch that repairs a bad field must land (S1's choice), and no write may leave a row the reader would refuse. | S2.P4 |
| The six hidden chat columns stay outside the schema. | Putting them in would put them into exports and backups. | S2.P4 |
| `mutate` takes a synchronous function and is not public. | An `await` inside would make it unsafe without anyone noticing. A function cannot be sent to the parent. | S2.P5 |
| The Wardrobe stays outside `createItemFolderStore`. | It would double the riskiest phase for no fix. | S2.P15 |

## 9. Outcome

### S2.P1 — 2026-12-28

L037 was reproduced and is fixed. Nothing was struck.

Landed as planned: `patchJsonSetting` in `lib/instance-settings/index.ts` is the only writer of a JSON setting. Every setter takes the fields to set, or a function of the current value that answers them, and returns what was stored. `createInstanceSettingHandlers` takes `patch` in place of `set` and answers a `ZodError` from the door with 400. The five memory settings writers and the theme preference no longer read first. `updateInstanceSettings` takes a function of the current settings. `settings-store-chokepoint.test.ts` names which function may call each writing primitive.

Beyond the plan, in the same class:

- A function given to `updateInstanceSettings` sees the good fields of a damaged one-column preference, through `salvageSetting`. The reader answers the default for the whole value, so changing the colour mode would still have dropped the chosen theme.
- `salvageSetting` also keeps the good entries of a list, and the good fields of a nested object. One bad phrase would otherwise empty the Taboo list, and one bad switch reset the three phases.
- A field passed as `undefined` counts as not sent. Laid over the value, it took the schema's default.

Departures:

- `salvageSetting` is in a file of its own, `lib/instance-settings/salvage.ts`, and takes the setting's key first, because the log line has to name the setting. S1.P14 imports it from there.
- A bad map entry is logged under the map's name, without its key. The key is data.
- The handler factory lost `schema`, since the door validates. Two routes check the body before the door: web search (the provider must be installed) and Taboo (a blank phrase is a 400, while the setter tidies it away). A web search `PUT` that does not name a provider no longer fails because the stored one was removed.
- The console upload ledger shares the settings write chain, and its own lock is gone.
- The setters' unit suites and four route suites ran on a mock of `rawQuery` or of the setter, which the door does not use. They now run on a real in-memory table (`__tests__/helpers/instance-settings-table.ts`), with the same assertions on what is stored.

What the guard does to an ordinary request: while a setting cannot be read, no part of it can be saved, and the card shows an error. The next save after a good read goes through. Two saves at once run one after the other, and both stand.

Left for later rows: a card still opens on the defaults after a failed read, because the readers are soft until S1.P14. ~~The per-character caps are sent as one map, built from what the card shows, so a cap added on such a card, or beside a second window, still replaces the stored map. No phase names that second case.~~ (Closed by S2.P25.)

### S2.P22 — 2026-12-28

L034 and L036 were reproduced and are fixed. Nothing was struck.

Landed as planned: `factSheetBase` in `side-effects.ts` reads `metadata.json` strictly before the fact-sheet effects are folded, and drops them with a warning when the file cannot be used. The `state` tool refuses `fetch`, `set` and `delete` on a tier whose `state.json` cannot be used, with an error that names the tier. A tier with no file still takes a `set`.

Beyond the plan, in the same class:

- The reading a run began with can fail softly while the later one succeeds, and an empty snapshot over a full sheet erased it just the same. When the snapshot is empty and the file is not, the character is read again through its repository, so a sheet that an earlier run in the same job left empty is still the base.
- `characters.patchMetadata` had its own copy of the check, and took a failed query for "no file". It now shares `readCharacterVaultMetadataForWrite` with the effects.
- The `state` tool hydrates the project and the groups in the strict scope. A failed query for `state.json` alone was an empty tier, and a `set` then erased it.
- A group that could not be loaded was left out of the candidates, so a `set` with no group named went to the one that was left. The group must now be named.
- The project is loaded only when its tier is asked for. A project with a broken store had stopped every use of the tool, the chat's own tier included.

Departures:

- Both tests are integration suites on a real instance, and not the two unit files first named here. The unit files mock the very readers and `update` calls that S2.P8 and S2.P9 replace, so they could not pass unedited through those phases. The unit suites of the effects gained a `findByIdRaw` in their repository mocks.
- A tier whose read failed is told apart from one whose file is malformed. Only the second error says that `state.json` must be mended, because after a failed read the file may be sound.

What the guards do to an ordinary request: a sheet or tier whose file is malformed refuses every write by a tool until a person mends it. A character in two groups, one of them broken, has to name the other each time.

Left for later rows:

- In the job child the write lands when the job ends. A file that becomes malformed, or is mended, between the check and that moment is still replaced: L035, S2.P9 (state in S2.P8).
- A sheet mended while a roll is held keeps its other keys, but the roll's value was worked out from the empty sheet. No phase names this case; S2.P9 changes the same code.
- The merged `fetch`, with no tier named, still answers "not set" for a key that may live in an unreadable tier. No phase names this case; S2.P8 changes the same code.
- When only the first read of General's store id failed, its tier read as empty, and a `set` replaced the whole `state.json`, because `writeGeneralState` reads the id again. Settled by S1.P5: the tool refuses, and `state-tool-unreadable-tier.integration.test.ts` has the case.

### S2.P24 — 2026-12-28

L307 was reproduced and is fixed. Nothing was struck.

Landed as planned:

- `statePathChoices` reads a project's, a group's and General's state in the strict scope, with the readers the `state` tool uses. A tier it could not read gives no options and a note that says so. A missing or empty file still says that nothing is stored there.
- The case of General's store id that fails once was already done by S1.P5, for `set`, `delete` and `fetch`. Only the leftover under S2.P22 was corrected here.
- The paragraph about splitting off L034 and L036 moved to the end of section 6's order.
- The fact-sheet suite's failed read now fails only in the strict scope, and the case asserts that `characters.update` is never given a `metadata` key. With the strict read taken out of `factSheetBase`, the case fails; the older form of it passed.

Beyond the plan, in the same class:

- The form's list of groups said "This character belongs to no group", and took no typed name, when the memberships or a group could not be read. It now says that they could not be read and takes a name. It reads through `loadGroupCandidates`, once for both fields, so it lists the groups the tool would reach.
- With one of a character's groups unread and none named, the path list no longer shows the paths of the group that is left. The tool refuses that call.

Departures:

- `resolveGroupCandidates` is removed. It dropped the `incomplete` flag, and the form was its last caller.

What the guard does to an ordinary request: nothing is blocked. A path can still be typed for an unread tier, and the tool gives its own answer.

Left for later rows: the form's other lists (memories, pictures, letters, stores and files) still show their "none" notes when a soft reader answers a failed read with nothing. When those readers throw (S1.P16 to S1.P19), the resolver leaves the field an ordinary text box.

### S2.P25 — 2026-12-28

L365 and L366 were reproduced and are fixed. Nothing was struck.

Landed as planned:

- `nestedPatchSchemaOf` and `layPatchOver` are in `lib/schemas/patch-schema.ts`, beside `patchSchemaOf`. The first strips the defaults at every depth. The second lays such a patch over a value by its schema, so a map (`tagStyles`) and a list are still replaced whole.
- `PUT /api/v1/settings/chat` parses with the first and merges with the second, inside the function it gives `updateInstanceSettings`.
- `perCharacterCapOverrides` of `maintenance-config` carries the characters that changed, `null` to take a cap away.
- Every writer of the chat settings row sends the fields it changed: `merge` and `concierge` of `ChatSettingsEdits`, Auto-Lock, Core Whisper, the remembered delete answer in the Salon, and the background model settings of both the setup wizard and Quick Setup, which share `saveStackConfiguration`.
- The comments that said cards send whole objects now say what is true (item 4).

Item 3: the measurement showed `findUnfinishedTextBlock` growing with the square of the reply's length, for a reply full of closed wiki links (through `parseTextBlockCalls`, which read to the end of the text for a closing tag at every opening) and for one full of openings that never end. Both are bounded: an opening is tried only when its closing tag comes later. `stripTextBlockMarkers` had the same fault and now looks for blocks only up to the last closing tag. The tests compare processor time at one length and at four times that length, and failed on the old code for these inputs.

Beyond the plan, in the same class:

- The maintenance card sent all three phase switches when one was changed. The server already merged them, so it now sends the one.

Departures:

- The optimistic write lays the patch over the cached row in `injectChatSettingsMutation`, by `laySettingsOver` (`lib/settings/chat-settings-row.ts`), and not in each caller, so two quick changes cannot start from the same old copy. It is a second merge, without the schema, to keep Zod out of the module. `chat-settings-row.test.ts` holds it equal to the server's. A card passes `defaults` for an object the row does not hold; they are shown and never sent.
- `mergeConciergeUpdate` had no caller left and is removed.
- The five route suites of the chat settings ran on a stub that echoed the patch. They now run on the in-memory table.
- The import dialog's test of #899 (`import-dialog.spec.ts`) expected the Agent Mode card to send its whole object after an import. It now expects the one field, and checks that the card shows both imported values and that the other one is still stored after the save.

What changes for an API caller: a nested field left out of the `PUT` keeps its stored value, where it used to go back to its default; a cap left out of `perCharacterCapOverrides` stays, where it used to be removed. `null` clears either. Two saves of the same field: the last one stands. No request is dropped or refused that was not before.

Left for later rows: a list saved whole, the Taboo phrases, can still be written from an old copy; the `settings` hint makes that window short.

### S2.P4 — 2026-12-29

L041 is struck: its test passes on HEAD. A chat avatar set from a `setImmediate` while a character is saved lands after the save, because nothing on the save's path waits for anything but the synchronous driver. The two writes do undo each other when one chain of code starts both without waiting (`Promise.all`), or when a real wait is put between the read and the write; tests for both failed on HEAD and pass now. A search for `Promise.all` over the chat, character, project and group writers found no caller that does the first; work started and not waited for was not searched. So the phase lands as a change of default.

Landed as planned:

- `_update` writes what the patch names, from the validated row, and `updatedAt`. `patchOnlyFields`, its overrides and the constants that only fed them are gone.
- `patchApiKey` and `updateMessage` use the same function, `namedColumns` in `stored-row.ts`.
- The comments on the six hidden chat columns give the reason that is left: they do not travel, and are not part of the chat other code is given.
- `named-column-updates.integration.test.ts` walks the repository container. Another writer changes every column the update does not name, just before the update's own write. The 44 repositories on the base class run it twice, naming the first column and then the last. The document stores passed before, since they had listed every column; the other 43 failed. Eight repositories without the base class are listed with how they change a row, and the suite fails when one of them gains it.
- The case left by S8.P4: a file replaced while `docMountFileLinks.update(id, { plainTextLength })` runs keeps its new content.

Beyond the plan, in the same class:

- An update of a chat that names no `updatedAt` leaves the column out. It wrote back the date it had read, which could undo the date of a message that arrived meanwhile. The hook `updatedAtAfter` became the flag `updatesMoveDate`, since the write has to know as well. An update that then names nothing writes nothing: this is what the five `chats.update(id, {})` calls do until S7.P13.
- The candidate of §4.2 about a damaged JSON column is reproduced and fixed for a column the update does not name: a list whose text does not parse is no longer replaced by its default. Reading such a row still answers the default.

Departures:

- The characterization suite is not in a commit of its own, because a lane does not commit. It is the walk's third case, "leaves every column it does not name as it was, to the byte", which passed before the change for every repository.
- `toPersistedRow` runs on the whole validated row and the named columns are picked from its result, not the other way round: the plugin-data codec cannot encode a row without its `data`.
- Four overrides of `patchOnlyFields` went, not three: plugin data had gained one. The store-backed repository had no `_update` left to delete, and the roleplay template line had gone, both with S1.P11.
- `updateMessage` still answers null for a failed read and for a message that does not validate. Only its write changed.
- The test rows are made from the schemas by `__tests__/helpers/schema-values.ts`.

What it does to an ordinary request: nothing is refused or dropped. Two updates that name different fields both stand; for the same field the last write stands. Only a repository that hands `_update` the row it read could have saved a field by changing it on that row without naming it. Three hand it one, and none changes it.

Left for later rows: a patch that names a field and holds an old value of it still stores that value. S2.P5 to S2.P13 give those columns their doors.

### S2.P2 — 2027-01-01

L047 and L052 were reproduced and are fixed. Nothing was struck. On the old code 12 of the 13 cases about letters failed, and 9 of the 11 about the move.

Landed as planned:

- `editDatabaseDocument` in `lib/mount-index/database-store.ts`, over `expectedMtime` and `mergeBase`.
- `markAlerted` uses it. A letter that was discarded or renamed meanwhile is not made again, and an edit made meanwhile stands with the mark put beside it.
- A new letter is create-only, and so is each item of the shared wardrobe move. Both take the next free name.
- `__tests__/helpers/job-replay.ts`.

Beyond the plan, in the same class:

- **A refused mark is told to nobody.** With `mergeBase` the parent can refuse the write, and the Librarian's note would have given the whole room the letter's address and whose vault it is in, or given the operator one about a letter for a disguise. `quiet` on the buffered write keeps her silent. It is read by the replay alone and is in S4.P20's list of what goes. The mark is also made `besideToolCall`: when a vault was frozen during the turn, `read_mail`'s caller was told that "something that a tool was to store was not stored".
- **A letter whose name was taken before the turn ended** was written over the other one. Now it is left out, and Suparṇā tells the sender alone (`collided` in the writer of these notes). Two such letters of one turn both arrive.
- **`markAlerted` never throws.** A failed read or write of the mark made `read_mail` refuse a letter it had already read.
- **The move looks for an item's id in every garment file in General,** not only at the name it would take. An item that a person had renamed or filed in a folder after a first start that could not delete its row would have been copied. When General cannot be read, nothing is moved and the next start tries again.
- **An item titled "Instructions"** replaced the dressing instructions, or became them. It takes a suffix.
- **An outfit keeps its own parts.** An outfit file can name a part by the slug of its title, and with two coats in General the slug can come to mean the other one. An outfit already there is made to name such a part by its id, through the new door, before anything arrives. An item that arrives names its parts by id too. The next save in that wardrobe writes slugs again where they are clear.

Departures:

- **The mailbox case is an integration suite,** `__tests__/integration/lib/post-office/letters-while-others-write.integration.test.ts`. `mailbox.test.ts` runs on a stand-in for the store, which is where the fault was. The door has its own suite, `edit-database-document.integration.test.ts`, which S4.P20 can keep.
- **One read for the server and the job child:** the overlaid finder in the strict scope. The finder that always throws does not see the job's own writes, and a branch on the process would have been one more thing for S4.P20 to take out.
- **The free name is a function of its own,** `writeDocumentAtFreeName`, beside the naming rule of the item folders. `writeAtFreePath` names an upload `Coat (2).md`, which the next save of the wardrobe would rename.

What the guards do to an ordinary request: a mark on an unchanged letter, a letter and a garment whose name is free are written as before. A mark refused because somebody changed the mark's own line leaves the letter as it is, and it is announced again if that line does not say `true`. Of two letters with one name, both arrive in the server; in a job the later one is refused and told.

The five questions:

1. *What changes while it runs?* The door reads again when its write finds another text, once. The store's time has milliseconds, so two saves in one millisecond are one to it, as everywhere until S8's version.
2. *What does a failed step leave?* A failed read writes nothing. An item that could not be written keeps its row and is tried at the next start; a row that could not be deleted is deleted then, and its file left alone.
3. *Who else writes?* `read_mail`, the end of a turn and the operator's own post all mark through `markAlerted`; the tool, Compose Mail and held letters all deliver through `deliverLetter`.
4. *Where else does it run?* A letter in the server and in the job child. The move runs at start-up, in the server, in no write-through scope: it asks whether General takes a write, and waits for a later start when it is being converted or was left frozen by an older version.
5. *Zero, two, many?* An empty wardrobe and an empty table are as before. Each garment asks for its name by itself, so many of one title ask many times, once in the life of an instance.

Left as they are:

- **The other writers that read a file and write it whole** are in S2.P3, P8 and P13 to P19, as planned. `sync-conversation-summary-titles.ts` is one of them that runs at start-up (S2.P19).
- **A document deleted together with its folder during an edit** leaves the empty folder again, because the store makes the folder before it writes.
- **A garment that a person moved into another store or deleted,** after a start that could not delete its row, is put in General again.
- **An old row whose types cannot be read** becomes a file with none, which the wardrobe does not list. This is older.
- **The three memory suites with their own job child** (`cursor-follows-its-message`, `fold-cursor-commits`, `scene-close-cursor`) are left to S17.P14. `scene-close-cursor` was run on the helper as a trial and passed.
- Left: #1661.

### S2.P3 — 2027-01-01

L045 and L051 were reproduced and are fixed, and so was the unverified item of §4.2 about two scenarios created at once: both requests answered 201 and one text was lost. Nothing was struck. On the old code every case of the new integration suite failed, and it failed for its own reason when the request carried the `body` that was then required.

Landed as planned:

- `updateScenarioSchema` makes `body` optional. An empty `description` was allowed already; it now removes the line.
- `ScenarioLocation.update` goes through `editDatabaseDocument`, and the refusal of front matter that cannot be read is asked of the text that is being replaced.
- `create` is create-only, and a name that was taken after the look is the same 400 as one that was taken before it.
- `setScenarioDefaultInFolder` uses the door for the chosen file and for each one it demotes.
- "Set as default" sends `{ isDefault: true }`, "Archive" `{ archived: true, isDefault: false }` and "Restore" `{ archived: false }`. The editor always sends `description`.

Beyond the plan, in the same class:

- **A property that is not one of Quilltap's stays in the file,** and the block is left as it is written when only the text changes. This comes with merging the patch. S2.P17 still moves the store scenarios to `renderRecord`.
- **An update that changes nothing writes nothing.**
- **A save that loses to another one twice is a 409 with a sentence,** in `scenarioErrorResponse`; it would have been a 500.
- **The default is found under another letter case of its name.** `PUT .../TEA` with `isDefault: true` for `tea.md` saved the file and then answered 500.

Departures:

- `StoreScenarioLocation.setDefault` is gone: only tests called it. With it went the clearing of a default by `setScenarioDefaultInFolder(…, null)`. `update({ isDefault: false })` clears one. `isScenarioContentArchived` had no caller left and is gone too.
- The two helpers take no scenario, and the shelf no longer looks a scenario up in its list before it asks. One that is not there is the server's 404.
- A chosen scenario that is deleted before the old default is demoted leaves the old default in place, and the request is a 404.
- A scenario file with no text, which no list shows and every read answers with 404, is a 404 for an update that brings no text. Without `body` in the request the update would have written to it first.
- The races are in `__tests__/integration/lib/scenarios/scenario-updates.integration.test.ts`, on a real store and the real routes. `location.test.ts` runs on a stand-in for the store, which now has the door as well (`editOverFiles`).

What the guards do to an ordinary request: an edit by one person is written as before. A new scenario under a free name is made, and one whose name is taken is refused as before. A change made while another is being written is laid over it. The same field: the last write stands.

The five questions:

1. *What changes while it runs?* The patch is laid over the text that is replaced, once more if that changed. The list of files to demote is read before, and each is asked again at its write whether it is still a default.
2. *What does a failed step leave?* A failed read of the file writes nothing. When the new default is saved and the old one cannot be demoted, two files say they are the default: the first by name wins and the page warns, as before. A store that is shut in between says what was saved.
3. *Who else writes these files?* The documents core (a person in the Scriptorium or Document Mode, a character's tools), which has its own check. A character's scenarios go through the characters repository.
4. *Where else does it run?* In the server only, from the routes of the three tiers. Files of older versions have no id and get theirs at the first change.
5. *Zero, two, many?* No other default, two and more are each demoted in turn. An empty request answers the list.

Left as they are:

- **The editor sends all its fields,** so a save from an editor that was open while somebody else edited the scenario still replaces their text, and its checkbox can take the default back. S5 gives it expected values.
- **Two scenarios made the default at the same moment** can each demote the other, which leaves none. This is older. It needs one lock over the folder.
- **A file that is saved by somebody and then deleted, in the two moments of one update,** is answered with the 409 and not a 404 (#1661). Nothing is made again.
- Left: #1671.
