# Refactor 5.1 — Ownership, cascades and replaces (S11)

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the 5.1 backend refactor. It gives every reference to a row an answer to "what happens when that row is deleted", puts every delete of an owner behind one function, makes every replace build the new thing before the old one goes, and lets a failed replace restore put the old data back. The index of the specs is [refactor-5-1.md](refactor-5-1.md), and the order of the phases is in the [runbook](refactor-5-1-runbook.md).

Counts are from the tree on 2026-12-28. Line numbers drift, so sites are named by file and symbol.

## 1. The problem

**No delete is declared.** Nothing in the code says what hangs off a character, a project or a tag. Each delete is a list its author wrote by hand, and each list is short of something.

| Deleted | Where the list is | What it leaves |
|---|---|---|
| Character | `executeCascadeDelete`, `lib/cascade-delete.ts` | group memberships, project roster entries, other characters' partner links |
| Project | `handleDeleteProject`, `server/routes/v1/projects/[id]/actions/project-crud.ts` | its `project_doc_mount_links` rows |
| Tag | `DELETE`, `server/routes/v1/tags/[id]/route.ts` | roleplay template, prompt template and memory tags |
| Connection profile | `delete`, `connection-profiles.repository.ts` | every pointer but `fallbackProfileId` |
| Image profile, roleplay template | the row only | every pointer |
| Chat | `delete`, `chats.repository.ts` | `chat_documents` rows, waiting jobs, and the messages when their delete fails |
| API key | `deleteApiKey`, `connection-profiles.repository.ts` | the `apiKeyId` of every connection, image and embedding profile that used it |

The list of references already exists. `lib/backup/id-fields.ts` names every field that holds another row's id, and `id-fields-guard.test.ts` fails for a new one that is not listed. Only import and restore read it.

**The thing itself goes last, after steps that cannot be undone.** A project's chats are unfiled and its history deleted before the project row goes. A garment is taken off everyone before its file is deleted. A failure part-way leaves the owner alive and stripped.

**A step that fails is treated as a step with nothing to do.** A failed read of a file's uses reads as "used by nobody", and the file is deleted.

**A replace deletes first.** An overwrite import empties a document store before it writes anything. Reset Built-in Characters deletes both characters before it looks for the seed file. A replace restore wipes three databases and then writes for minutes, with no way back.

| Measure | Count | How it was counted |
|---|---|---|
| Entries in the id-field table | 174: 157 written out, 17 from the settings registry | A regular expression over the `ID_FIELDS` literal; the settings paths listed in `id-fields-guard.test.ts` |
| Entries that name a character / chat / tag / connection profile / image profile / project | 19 / 15 / 8 / 6 / 5 / 5 of the 157 | The same script, by `target` |
| Tables in the three databases | 56 (41 main, 13 mount index, 2 LLM logs) | `CREATE TABLE` statements in `migrations/bootstrap/current-schema.generated.json` |
| Columns whose name ends in `Id` or `Ids`, less `userId` | 123, of which 25 are not in the id-field table | A script over the same file, compared by table and first path segment |
| Tables with a foreign key to `chats` | 11; `chat_messages` and `chat_documents` have none | `REFERENCES` clauses in the same file |
| Direct deletes of an owner row outside the wipe | 16 calls | `rg` for `repos.<kind>.delete(` over eleven repositories in `lib` and `server`, less tests, plus `repo.delete(id)` in `profile-route-factory.ts` |
| Functions that issue two or more repository writes | 142, of which 42 delete or clear | An AST walk by repository key and verb. Lexical: a map, not a list of faults |
| Tables the wipe names by hand | 18 main and 13 mount index, each in its own `try` that logs a failure at debug | Counted in `clearFormat3Entities` |

**The class keeps coming back.** Issues #188, #968, #1019, #1020 and #1099 were all replaces that removed first. #1139 was a delete that cleared a file's uses before the file was gone. #911 and #624 were deletes that missed a reference. Each was fixed where it was reported.

## 2. Goal

1. Every id field says what a delete of its target does to it. A new one cannot ship without an answer.
2. One function, `deleteEntity`, deletes an owner. It plans with strict reads, commits in one main-database transaction that holds the row itself, and then runs repeatable after-steps.
3. An after-step that did not run is remembered and finished later, even if the server stops.
4. No replace removes the old thing before the new one is ready, and the types make the wrong order hard to write.
5. A replace restore or a full wipe runs alone, and a failure puts the instance back as it was.
6. A character delete takes only what belongs to that character.

## 3. Non-goals

- **Reads that throw by default, and writes that report failure:** S1. Until S1.P28, this spec's early phases use the strict readers that exist.
- **The unit of work and the table registry:** S3.P10 and S3.P5. **The synchronous delete of a chat's rows that others can join:** S3.P16, which takes P2's body as it is. **Keyed doors for JSON columns:** S2.
- **Running jobs of a deleted subject finishing quietly, and suspending the processor and clearing the queue around a wipe:** S4 (S4.P14, S4.P2). This spec removes a deleted chat's or character's waiting jobs.
- **Deleting a chat line and its memories, stopping a run before its chat is deleted, and the deletion of a theme draft (`lib/calliope/delete-theme-draft.ts`):** S7 (S7.P14, S7.P27). `deleteEntity` runs its commit inside S7.P27's `withRunStopped`, and it owns the rows.
- **Replacing one stored file by another (an upload over a file, a portrait, a conversation summary):** S8 (S8.P4, S8.P5). This spec owns the one gate for the class, and S8.P5 takes its sites off the gate's list.
- **What deleting a document store removes inside the mount index:** S8 and S9. `deleteStoreCascade` stays as it is.
- **What a file is used by, in general:** `chats.findAttachmentUses` and the rule for what is a use are S6.P3's. **Which characters use a picture:** `characters.findPictureUsers` is S1.P2's. **The batched reads and deletes under a character's delete:** S13.P4. This spec owns `findPicturesOnlyIn`, which asks the first two.
- **Self-heals after a restore or wipe (built-in stores, watchers, markers):** `afterDataReplaced`, S15.P17.
- **Copying an open database to a file:** `snapshotDatabase`, S16.P4. The safety copy is built on it.
- **Refusing a call whose API key is switched off:** S12.P12. This spec clears the pointers to a key that is deleted.
- **Backup reading strictly, and arrival descriptors:** S14. **An import and an "Import as New Data" restore:** they add rows and do not need the exclusive scope.
- **An undo or a recycle bin.** Deletes stay permanent.
- **Files on disk in the safety copy.** It covers the three databases. The wipe deletes archive bundles only after everything else has succeeded.
- **One general framework for cross-database work.** The record of intent serves deletes and held letters only.

## 4. Known state

- `deleteStoreCascade` (`lib/mount-index/delete-store-cascade.ts`) is the model: one transaction, the row inside it, a refusal checked inside it.
- `characters.replaceWith` builds the new character beside the old one and swaps ids in one transaction. It is the model for a replace.
- `deleteStoredFile` (`lib/files/delete-stored-file.ts`) removes a file and then its uses. It stays the only door for a stored file.
- `sweepUnsentConsoleUploads` reads strictly before it deletes. It is the model for a sweep.
- `runAtomicallyOnMainDb` (`lib/database/repositories/main-db.ts`) gives a synchronous transaction on the main database today, and nests as a savepoint. The early phases use it. S3's `unitOfWork` replaces it.
- Histories, their cursors and their filings are main-database tables, so a project's or group's history can go in the same transaction as its row.
- `chats.repository.ts` has three dynamic imports in its delete (console attachments, terminals, vault summaries). All three are upward edges in `architecture/baseline.json`.
- `suspendProcessor`, `suspendIntervalSchedulers` and `suspendDatabase` already hold the instance still for a lock (`performLock` in the unlock route). A restore uses none of them.
- `createBackup` in `physical-backup.ts` answers null when it fails and skips when a backup is recent, so it cannot serve as a safety copy as written.

Private findings: see `.claude/plans/`.

### Items

All were traced in the code and confirmed by a second reading. None was run.

| Id | Severity | Item | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L198 | high | A character delete with its exclusive images can delete pictures others use | `findExclusiveImagesForCharacter`, `findExclusiveImagesForChats`, `lib/cascade-delete.ts`. A character whose vault cannot be read is dropped from the lookup, so no failed read is needed | traced | P1 |
| L199 | high | The same option deletes original Library files attached to the chats | `findExclusiveImagesForChats`: no type or store check, and a link with no subject counts as exclusive | traced | P1 |
| L207 | medium | The same option leaves the pictures uploaded and generated in the chats | `findExclusiveImagesForChats`: a message id among the subjects reads as another owner | traced | P1 |
| L200 (#1301) | medium | A chat delete reports success and leaves its messages for good | `delete`, `lib/database/repositories/chats.repository.ts` | traced | P2 |
| L211 (#1302) | low | A chat delete leaves its waiting jobs to fail and retry | `executeCascadeDelete`; `handleDeleteChat`, `server/routes/v1/chats/[id]/handlers/delete.ts` | traced | P2 |
| L202 | medium | A project or group whose store cannot be read cannot be deleted | `handleDeleteProject`; `handleDeleteGroup`, `server/routes/v1/groups/[id]/actions/group-crud.ts` | traced | P3 (#1654) |
| L209 | low | A project delete can leave chats pointing at it | `handleDeleteProject`: `findByProjectId` answers `[]` on failure and drops invalid rows | traced | P3 (#1655) |
| L216 | low | A project or group delete that fails late leaves it stripped | `handleDeleteProject`, `handleDeleteGroup` | traced | P3 (#1656) |
| L217 | low | A project delete leaves its store links | `handleDeleteProject` | traced | P3 (#1657) |
| L206 | medium | A deleted character stays in its groups and project rosters | `executeCascadeDelete` | traced | P4 (#1672) |
| L213 | low | A character is deleted although its memories were not | `executeCascadeDelete`: the failure is caught, and a failed count reads as 0 | traced | P4 (#1673) |
| L208 | medium | Reset Built-in Characters deletes both before it knows it can put them back | `handleResetBuiltins`, `server/routes/v1/characters/handlers/post.ts` | traced | P5 |
| L203 (#1229) | medium | An overwrite import of a prompt template that is refused deletes the person's own | `importPromptTemplates`, `lib/import/quilltap-import/import-configuration.ts` | traced | P6 |
| L204 | medium | An error just after a character is archived deletes the bundle it needs | `archiveCharacter`, `lib/characters/archive-service.ts` | traced | P7 (#1666) |
| L205 (#1487) | medium | An overwrite import of a store empties it before anything is written | `importDocumentStores`, `lib/import/quilltap-import/import-document-stores.ts` | traced | P8 |
| L215 | low | A wardrobe item is taken off everyone before its delete can fail | `DELETE`, `lib/wardrobe/routes/wardrobe-route-factory.ts`. A failed file delete is also answered as success, in all four item families | traced | P9 (#1542) |
| L214 | low | An inventory object can end up archived but still carried | `handleUpdate`, `lib/inventory/routes/inventory-route-factory.ts`; `findInventoryCarriers`, `removeEquippedInventoryId` | traced | P9 (#1541) |
| L210 | low | private findings: see .claude/plans/ | private findings: see .claude/plans/ | traced | P10 |
| L212 (#1705) | low | The stale-chat sweep never removes superseded avatars | `skipReason`, `lib/background-jobs/maintenance/collapse-stale-chat-assets.ts` | traced | P11 |
| L358 (#1706) | medium | The nightly clean-up of a quiet chat deletes generated pictures that messages still show (found by S6.P26; its detail is in the S6 spec) | `collapseOneChat`, `lib/background-jobs/maintenance/collapse-stale-chat-assets.ts` | reproduced | P11 |
| L046 | low | Deleting a tag can leave it on records and undo a tag change made meanwhile | `DELETE`, `server/routes/v1/tags/[id]/route.ts`. Moved here from S2.P7 | traced; the second half has no reachable gap today | P14 |
| L201 (#1210) | medium | "Delete all data" can leave API keys and rows and report a complete reset | `deleteUserData`, `deleteAllUserData`, `lib/backup/restore/delete-service.ts`. A key that does not validate survives every time | traced | P12 |
| L349 (#1289) | low | Delete All Data reports archived-character bundles as deleted when some could not be removed | `wipe`, `lib/backup/restore/delete-service.ts` | reproduced | P26 |
| L350 (#1290) | medium | A backup says nothing about old wardrobe items that are in no vault, and restoring it with Replace deletes them for good | `collectUserData`, `lib/backup/backup-service.ts` | reproduced | P26 |
| L351 (#1291) | low | Delete All Data says the account is clean when one of the databases could not be opened | `previewDeleteAllUserData`, `lib/backup/restore/delete-service.ts`; `DeleteAllDataCard` | reproduced | P26 |
| L352 (#1292) | medium | Two characters with the same name share one Commonplace digest file | `commonplacePathFor`, `lib/memory/commonplace-file.ts`; `writeCommonplaceDigestsToVault`; `loadCommonplaceCanon` | reproduced | P26 |

### Further candidates, not verified

Each gets a failing test first, in the phase named. One that passes on HEAD is struck here.

| Candidate | Site | Status | Phase |
|---|---|---|---|
| A chat delete leaves its `chat_documents` rows | `chats.repository.ts` `delete`; only the overwrite import clears them | confirmed by P2's test, and fixed there | P2; rows already left behind, P25 |
| A forced delete of an inventory archetype detaches its instances even when the delete then fails | `deleteInventoryItem`, `lib/inventory/item-mutations.ts` | confirmed by P9's test, and fixed there: the instances are linked again | P9 |
| A moved item can land as it was before its pictures were copied | `lib/mount-index/item-transfer.ts` | unverified | P9 |
| A deleted tag stays on roleplay templates, prompt templates and memories | `server/routes/v1/tags/[id]/route.ts` | unverified | P14 |
| A deleted image profile or roleplay template stays in every pointer; a connection profile in all but one | `image-profiles`, `roleplay-templates`, `connection-profiles` repositories | unverified | P16 |
| A deleted API key stays in every profile that used it | `DELETE`, `server/routes/v1/api-keys/[id]/route.ts`; `deleteApiKey` | unverified | P16 |
| Message rows whose chat is gone stay in the search index, and count as a use of the files they name | `chat_messages` has no foreign key to `chats` | unverified | P25 |
| A held letter that was delivered and not struck is delivered again | `releaseHeldMailOnHost`, `lib/post-office/held-mail.ts` | unverified | P21 |

Jobs queued for wiped data that run against restored data are L058, which S4.P2 closes.

## 5. Design

### 5.1 An onDelete answer on every id field

`IdField` in `lib/backup/id-fields.ts` gains a required member:

```ts
export type OnDelete =
  | { do: 'clear' }                    // null the field, or take the id out of its array or map
  | { do: 'drop-element' }             // take the whole object out of its array
  | { do: 'drop-row' }                 // the row means nothing without its target
  | { do: 'fold'; by: string }         // merged by a named function
  | { do: 'by-door'; door: string }    // the target is only deleted through this door, which handles it
  | { do: 'keep'; reason: string };    // left on purpose
```

`onMissing` and `onDelete` answer different questions and are not derived from each other. A bundle's unknown tag is kept, because the tag may be here. A deleted tag is cleared.

The answers:

| Target | Answer | Exceptions |
|---|---|---|
| character | `drop-row`: own memories, plugin data, memberships, outfit, avatar and disguise timelines. `clear`: default partner, project roster. `drop-element`: partner links. `fold`: the wear ledger | `keep`: chat seats, the ids on message lines, other characters' memories about it, LLM logs, the Log, scene-close witnesses, who changed an outfit. They are the record of what happened |
| chat | `drop-row`: documents, informs, sweep cursors, scene closes, annotations, chunks, the three timelines. `drop-element`: per-chat avatar choices. `clear`: last-worn chat | `keep`: memories (they outlive the chat), logs, a filing's sources, a room's usage rows (`autonomous_run_usage`, S12.P8), because a deleted room still counts toward the day; maintenance removes them |
| project | `clear`: `chat.projectId`. `drop-row`: store links | `keep`: `memory.projectId` (recall must not change its scope). `keep`: `history.sourceProjectIds`, because an emptied list means "every project" and clearing would widen a group's history |
| group | `drop-row`: store links, memberships | |
| tag | `clear` everywhere, tag styles and file tags included | |
| connection profile | `clear` | `keep`: a chat seat (a seat with no profile is the person's own) and LLM logs |
| image profile, roleplay template | `clear` | `keep`: LLM logs |
| API key | `clear`, in the three profile kinds | |
| embedding profile, history | `drop-row` | |
| message, participant, memory, scene close | `by-door`: S7's line and seat doors, `retireMemories`, the scene-close removal | |
| mount point, folder, file, link | `by-door`: `deleteStoreCascade`, `removeLinkTx`, `deleteStoredFile` | |
| `any` | by the target's own rule for `history.ownerId`, file subjects and file tags; `keep` for the rest | |

**The API key.** `apiKeyId` on the three profile kinds is an exemption in the id-field table today, because a key never travels. A delete needs an answer all the same. `IdTarget` gains `apiKey`, and the three fields move from the exemptions into the table with `onMissing: 'null'`, which is what an import and a restore already do with them. That makes 177 entries.

A settings field is cleared through the settings registry's own path. A character key in a settings map is removed.

**Where a row lives.** `lib/ownership/entity-home.ts` holds `ENTITY_HOME: Record<IdEntity, { db; table } | { store: 'properties.json' } | { retired: string }>`. A project roster is the one reference that lives in a store file.

**Gates.** `id-fields-guard.test.ts` fails for an entry with no answer, a `keep` with no reason, and a `by-door` whose function does not exist. A new `__tests__/unit/architecture/ownership-columns.test.ts` reads the schema snapshot and fails for a column ending in `Id` or `Ids` that is not in the id-field table, in the registry of §5.3, or in a list of exemptions with reasons. Of the 25 columns outside the table today, the three key pointers join it and the other 22 are the first entries. A phase that adds a table with an id column adds its answer here in the same change. Once S14.P19 derives the table from branded types, both gates read the derived table.

### 5.2 clearReferencesTo

`lib/ownership/clear-references.ts`:

```ts
/** Apply onDelete to every field in this database that names `id`. Synchronous. */
export function clearReferencesTo(tx: UnitOfWork, target: DeletableKind, id: string): ReferenceCounts;
```

- It walks the table for the target, restricted to the database `tx` is on.
- A plain column is one `UPDATE` or `DELETE` by value, so a row that does not validate is covered.
- A list or JSON column selects candidate rows by text match, rewrites each through the walker `remapEntity` already uses, and writes only that column. A value that cannot be parsed is left alone, counted and logged by table and row id. A damaged value does not block the delete.
- It never reads through a store overlay.
- It announces each table it changed, in `tx.afterCommit`, with the topic that table's repository publishes. From S6.P8 on, it calls that phase's `announceTables` with the tables it changed. A rolled-back delete announces nothing.
- A row's `updatedAt` is not touched: losing a tag is not an edit.

Layer: `lib/ownership/` is a new entry under orchestration in `architecture/layers.json`, because deletes need memory, stores, terminals and jobs. Repositories do not call it. They keep row-level methods only.

### 5.3 deleteEntity

`lib/ownership/delete-entity.ts`:

```ts
export type DeletableKind =
  | 'character' | 'chat' | 'project' | 'group' | 'tag' | 'history'
  | 'connectionProfile' | 'imageProfile' | 'embeddingProfile'
  | 'roleplayTemplate' | 'promptTemplate' | 'apiKey';

export type DeleteOutcome =
  | { status: 'deleted'; id: string; counts: Record<string, number>; leftovers: string[] }
  | { status: 'not-found' }
  | { status: 'refused'; code: string; message: string };

export function deleteEntity<K extends DeletableKind>(
  kind: K, id: string, options?: DeleteOptions[K],
): Promise<DeleteOutcome>;
```

Each kind has one entry in `lib/ownership/registry.ts`, a total record:

```ts
interface EntityDeletion<Plan> {
  /** Strict reads and every refusal. Writes nothing. Reads the raw row, never the store. */
  plan(id, options): Promise<Plan | null | Refusal>;
  /** Hold still what is using it while the commit runs. Only a chat has one. */
  within?<T>(id: string, commit: () => Promise<T>): Promise<T>;
  /** Rows this kind owns that the id-field table does not list. */
  owns: readonly OwnedRows[];
  /** Anything else that belongs in the main transaction. Synchronous. */
  commit?(tx: UnitOfWork, plan: Plan): Counts;
  /** Repeatable steps in the other databases, on disk and in memory, in order. */
  after: readonly AfterStep[];
}
```

1. **Plan.** A read that fails throws, and nothing has changed. A built-in template is refused here. For a kind with a `within`, the commit runs inside it.
2. **Commit.** One main-database unit of work: read the row again and answer `not-found` if it has gone, `clearReferencesTo`, the owned rows, `commit`, the row itself, and one `pending_operations` row when the kind has after-steps. A throw rolls all of it back, and the caller reports a failure that is true.
3. **After.** The steps run in order. A failed step is logged and does not stop the next. The outcome names it in `leftovers`, and the pending row stays. When all have run, the pending row goes.

`deleteEntity` throws in the job child. No job deletes an owner.

What each kind adds:

| Kind | In the commit | After-steps |
|---|---|---|
| chat | messages, cursors, terminal sessions, storyteller rounds, waiting jobs whose payload names the chat | end its shells; delete its console attachments; remove its summary from each vault; drop its id from file subjects |
| project, group | its history, cursors and filings | store links, memberships, file subjects; the store itself when asked (§5.8) |
| character | its memories, the wear fold, waiting jobs that name it | memberships; rosters; file subjects; pictures (§5.4); retire the vault's name; drop its memory index |
| tag | | tags on file meta |
| profiles, templates | status rows and vocabulary for an embedding profile | |
| API key | the pointer in every profile that used it | |

**Stopping a chat.** The chat's `within` is S7.P27's `withRunStopped`: it stops the reply under way, ends an autonomous run with its queued turns, and runs the commit while no new turn can start. A run that will not end does not hold the delete, and `ChatGoneError` (S7.P13) keeps its late reply out. `deleteEntity('chat', …)` is the function the routes call. It takes the place of `deleteConversation`, and S7's gate then names it.

**A new key pointer after the plan.** `apiKeyId` is cleared by value inside the commit, so a profile saved with the key meanwhile is covered.

**Chats go before their character.** "Delete exclusive chats" runs `deleteEntity('chat', …)` for each, then the character. Each chat is its own commit, so one huge set of transcripts is not one long transaction. If a chat fails, the character stays, the answer is a failure that says how many chats went, and a second try finishes.

**Memories in the commit.** `lib/memory/retire.ts` splits into `planRetirement` (the reads) and `applyRetirementSync(tx, plan)`. `retireMemories` stays as the door for every other caller and is built from the two. For a character, the rows are deleted by owner inside the transaction, so a memory written after the plan goes too.

**Hints.** The row's own hint is sent in `tx.afterCommit`, through `announceTables` (S6.P8).

**Gate.** `__tests__/unit/architecture/owner-delete-chokepoint.test.ts` fails for `.delete(` on any of the eleven repositories, and for `deleteApiKey(`, outside `lib/ownership/` and the repository layer. Its baseline is what is left of the 16 calls of §1 and the API key route's one, and it only shrinks. The wipe has none by then, because P12 reads no rows. The baseline is removed in P20.

### 5.4 What a character delete may take

The rule, in `lib/files/files-of-deleted-chats.ts` (domain):

```ts
export async function findPicturesOnlyIn(
  input: { chatIds: readonly string[]; characterId: string }, repos,
): Promise<OwnedPicture[]>;
```

A picture goes only when all of these hold. A read that fails throws, and nothing is deleted.

1. Its link has meta with category `IMAGE` or `AVATAR` and source `UPLOADED` or `GENERATED`.
2. It is in Quilltap Uploads, in Lantern Backgrounds, or in the deleted character's own vault. A picture in any other store is the person's file and stays.
3. It is not in an album.
4. It was made in one of the deleted chats: the chat itself is among its subjects. An upload in the composer, a generated picture, a backdrop and a portrait are all filed so today. Every other subject is a deleted chat, a character (who is in the picture), or, on an older picture, a line of a deleted chat. Any other subject is another owner, and the picture stays. A picture with no chat among its subjects was attached, not made here, and stays.
5. No line of any other chat names it. `chats.findAttachmentUses` (S6.P3) answers which lines do, and the uses in the deleted chats are left out.
6. No other character uses it. `characters.findPictureUsers` (S1.P2) reads the column and needs no vault. A list of overrides that does not parse throws and names the damaged row, so no picture goes.
7. No other chat shows it as a backdrop or a portrait, and no project shows it as a background.

A character's own portraits follow rules 3, 5, 6 and 7. The store rule for them is the character's vault or Quilltap Uploads.

**Made here, or attached.** A file attached to a chat from the Library, an album or any document store is never made in that chat. Only a picture generated in the chat, or uploaded straight into the chat's composer, is the chat's own, and only those may go. The subject a writer files on a picture says which of the two it is, and no column is added for it. The chat's id means "made here", and only the writers of generated pictures and composer uploads file it, at the moment the picture is stored. A file that is only attached is filed as attached: under the line's id until S6.P24, and in the line's own `attachments` from then on. It never gets the chat's id. So a picture that was put in Quilltap Uploads from the Library and then attached stays.

Rule 4 does not depend on a line being a subject, so it holds before and after S6.P24 stops writing those. An older picture keeps such rows, and a line of a deleted chat is not another owner. This is the one place under `lib/files/` that compares a subject with a line's id, and it goes on the list of S6.P3's gate with that reason.

The candidates are the pictures filed for the deleted chats. A picture that a line only names is not one (S13.P4 confirmed this and reads no list of attachments on this path).

The preview and the delete call the same function. When it throws, the preview still answers its other figures, says that the pictures could not be checked, and turns that option off, so one damaged row does not keep a character from being deleted. The delete asks again just before each batch of files goes, because another chat may have named one since.

### 5.5 Replaces build first

**The policy's type.** In `lib/backup/insert-policy.ts`, `update`, `remove` and `atomically` become one member:

```ts
overwrite?:
  | { update: (existing: E) => Promise<unknown> }
  | { remove: (existing: E) => Promise<unknown>; atomically: <T>(work: () => Promise<T>) => Promise<T> };
```

An overwrite with no `overwrite` member is a failed outcome that touches nothing.

S3.P17 later makes `atomically` take a synchronous body. The member keeps its place and its rule.

**A store.** Whether an overwrite may replace the contents at all is S14.P9's rule: only when both the bundle's store and the one here are kept in the database. This section is how they are replaced when it may.

An overwrite import builds the bundle's store beside the old one, under a new id, through the code that imports a new store. Then `swapStoreContents(existingId, builtId, settings)` in `lib/mount-index/swap-store.ts` (domain) does one mount-index transaction: refuse if a scan or conversion holds the old store, remove its links and folders, move the built folders, links and chunks to the old id, write the new settings, delete the built row. Link ids do not change, so the import's id maps stay right.

- A failed write stops the swap. The built store is deleted, the old one is untouched, and the import says so.
- A record the bundle itself spells wrongly (a path that cannot be stored) is left out with a warning, as now.
- Project links are written after the swap.
- The swap writes links, folders and chunks itself. S9.P12 moves it behind the index writer.

**The gate.** `__tests__/unit/architecture/replace-order.test.ts` walks each function in `lib` and `server` and fails when a delete on a repository or store is followed by a create or write on the same one. This is the only gate for the rule: S8 adds no second one. S8.P4 has already moved the two callers of `removeReplacedStoredFile` when this lands. The list starts with the two sites S8.P5 owns (`character-vault-bridge.ts`, `conversation-summary-vault-bridge.ts`), each with a reason, and S8.P5 takes them off.

### 5.6 A record of intent

One table in the main database:

| Column | Meaning |
|---|---|
| `id` | key |
| `kind` | `delete-entity` or `release-held-mail` |
| `subjectKind`, `subjectId` | what it is about |
| `payload` | JSON: what the after-steps need, since the row they came from is gone |
| `stepsDone` | JSON list of step names |
| `attempts`, `lastError`, `createdAt`, `updatedAt` | |

`lib/ownership/pending-operations.ts` has `recordPending(tx, …)`, `runPending(id)` and `finishPendingOperations()`. The last runs as a start-up phase after the stores are ready, and as a step of the daily maintenance sweep, which becomes an entry of S16.P9's registry.

- Every step can run twice.
- Before a retry, the runner reads strictly whether the subject exists again (an import can bring a row back under its id). If it does, the record is dropped and the steps are not run.
- A record is never given up on. From the fifth failed attempt it is logged as an error, with the step's name.
- The table is not in backups, and a wipe clears it.
- Only the parent process writes it.

### 5.7 The exclusive scope and the safety copy

**One way to hold the instance still.** The steps `performLock` runs by hand move to `lib/startup/quiesce.ts` (orchestration): `quiesceInstance({ except })` and `wakeInstance()`. They stop other runs, the terminals, the job processor and the interval schedulers, in the lock's order. The lock calls them. The processor and the schedulers are held through S4.P2's set of holders, so a restore that ends does not release a lock's hold. Room turns that run in the server are drained with the processor (S4.P15).

**The scope.** `runExclusiveMaintenance(label, work)` in `lib/backup/maintenance-scope.ts` (orchestration):

1. Take the gate in `lib/process/maintenance-gate.ts` (core, `processSingleton`). A second caller gets 409 `MAINTENANCE_BUSY`.
2. `checkServerReadiness` answers every other request 503 `MAINTENANCE` with the label and `Retry-After`. `/api/health` still answers.
3. Quiesce. This takes the place of `withJobsSuspended` around the restore and Delete All Data. Hold realtime hints with `holdRealtimeWhile`.
4. Run `work`.
5. Always: wake, release the gate, and send the topic `all` (S6.P7) as the last act.

A lock asked for meanwhile is refused as it is now (`mustFinish`).

**The wipe is a table.** `lib/backup/restore/wipe-plan.ts` holds a total record of the 56 tables: `clear`, `clear-where` (user-made templates only) or `keep` with a reason. The wipe counts and deletes by table in one transaction per database, with foreign keys deferred. It reads no rows through a repository, so a damaged row goes like any other. A missing table is told from every other error, and any other error throws. The counts it reports are the rows it deleted. `wipe-plan.test.ts` compares the record with the schema snapshot. This replaces `clearFormat3Entities`, the per-row deletes and the three copies of the enumeration.

`api_keys` is cleared by Delete All Data and kept by a replace restore, as today. `background_jobs` is cleared by both: S4.P2 clears it with the processor held still, and the plan takes that line over. `wardrobe_items`, the retired table, is cleared by both, which S15.P3 relies on. `instance_settings` is `keep` here: its settings outlive a wipe, and S15.P3's `applyStateFacts` removes the keys that speak of the data.

**A table added later** is not in the plan until its own phase adds it, and `wipe-plan.test.ts` fails until then. That holds for `autonomous_run_usage` (S12.P8), `pending_operations` (P15), and the mount-index tables S9 adds: `doc_mount_album_records`, `doc_mount_link_groups`, `doc_mount_quarantine` and `doc_mount_store_status`. All five answers a new table owes are in the entry of the phase that adds it. All of these tables are `clear`, because they speak only of the data that is going.

**The safety copy.** `lib/database/backends/sqlite/safety-copy.ts` (data):

```ts
export function checkSafetyCopySpace(): { needed: number; free: number; enough: boolean };
export function takeSafetyCopy(reason: 'restore' | 'delete-data'): SafetyCopy;   // throws on failure
export async function putBackSafetyCopy(copy: SafetyCopy): Promise<void>;
export function discardSafetyCopy(copy: SafetyCopy): void;
```

- It writes `data/backups/before-<reason>-<timestamp>/` through S16.P4's `snapshotDatabase`, which works beside open connections and leaves no partial file. A database that could not be opened is copied as a plain file, so a damaged one does not stop the restore that would mend it.
- A marker, `data/maintenance.json`, is written and flushed before the first delete and names the copy. It is a file because the databases it is about are being replaced.
- With too little free space, the route answers 409 `SAFETY_COPY_NO_SPACE` with both sizes. The person may go on with `withoutSafetyCopy: true`.
- If the work throws, `putBackSafetyCopy` suspends the databases, puts the three files in place through a temporary name and a rename, removes leftover journal files, and resumes. `afterDataReplaced('replace')` (S15.P17) runs next, and its `startBehind()` once the scope has ended.
- If the put-back fails, the marker and the copy stay, the answer names the folder, and the next start tries again.
- After a full delete succeeds, the copy is deleted at once: the person asked for the data to go. After a restore succeeds, it is kept for seven days, because a restore can succeed with warnings.

**Where this sits in `restore.ts`.** The archive is read and checked first, as now. Then, in order: the scope opens (P22), the safety copy is taken and the marker written (P23), the wipe runs (P12), and the rows, the files and `afterDataReplaced` follow. The marker is closed after those. The put-back is in the `catch` around everything from the wipe on. The scope ends last.

**A stop in the middle.** A start-up phase, `put-back-interrupted-maintenance`, runs after `claim-instance-lock` and before `encrypt-databases`. If the marker says the work had not finished, it puts the copy back and says so on the loading screen. If it had finished, it removes the marker. It is not one of S15.P16's repairs, and it goes on that table's excused list: it must run before the databases are opened.

### 5.8 A deleted project's or group's own store

The confirmation gains a tick box, off by default: also delete its document store. Unticked, the store stays, as now. Ticked, it is an after-step that calls `deleteStore` in `store-admin.ts`. A store that another project or group links, or that a scan or conversion holds, is not deleted: the first is kept and named in the answer, the second is retried.

### 5.9 What is deleted

- `lib/cascade-delete.ts`, and its line in `layers.json`.
- `deleteHistoryOfOwner` (P3), `cancelHeldAvatarRefreshes` (P2), `characters.removeTagFromAll` (P14), and the fallback clearing in the connection profile delete.
- The four per-kind loops in the tag route.
- `emptyStore`, once an overwrite swaps (P8).
- The options `syncVaults` and `endTerminals` and the three dynamic imports in `chats.delete`, with their six baseline entries.
- `deleteConversation` (S7.P27), whose callers move to `deleteEntity` (P18). `withRunStopped` stays.
- `clearFormat3Entities` and the enumeration in `deleteUserData`, `deleteAllUserData` and `previewDeleteAllUserData`.

## 6. Phases

P1 to P12 need nothing built. P13 to P20 are the foundation and its callers. P21 to P24 use it or stand beside it. P25 was added later and runs soon after P2.

Where an early phase adds something a later one replaces, the phase says so. The tests stay.

A need written `P<n>` is in this spec. Flags: **B** a fix a user could notice, **M** a migration, **C** the CLI package, **W** a change under `web/`, **n** neutral, **!** high risk. "Scratch pass" says whether the phase has a proof on the scratch instance, and whether that may be deferred. None of this spec's passes holds the queue: a deferred one goes under "Waiting on the owner" in the runbook.

### S11.P1 — A character delete takes only its own pictures

- **Changes:** `findPicturesOnlyIn` (§5.4), which asks `characters.findPictureUsers` and `chats.findAttachmentUses` and adds no query of its own for either. `findExclusiveImagesForCharacter` and `findExclusiveImagesForChats` are rebuilt on them, with `findSubjectsByLinkIdsOrThrow`, inside `withStrictRepositoryFailures`, which S1.P28 later takes off. S13.P4 runs after this phase and changes only how the candidates are read and the files deleted, in batches. In `executeCascadeDelete`, pictures go last. The dialog's sentence names what will go.
- **Needs:** S1.P2 (`findPictureUsers`), S6.P3 (`findAttachmentUses` and what counts as a use).
- **Closes:** L198, L199, L207.
- **Tests first:** `__tests__/integration/lib/cascade-delete-pictures.integration.test.ts`, on a real instance. (a) Two characters share a portrait and the second's vault is unreadable: the portrait is not listed. (b) A document, an album picture and a Library picture in Quilltap Uploads, each only attached to the chat, are not listed. (c) An uploaded and a generated picture, filed for the chat and its message, are listed and deleted. (d) A picture a second chat also names stays. (e) A failed subject read deletes nothing. (f) A character whose list of overrides does not parse: no picture is listed, the preview says why, and a delete without the option works. (g) A generated picture filed for the chat and not for its line is listed, as S6.P24 will leave them.
- **Gate:** the preview and the delete share one function; `cascade-delete.test.ts` asserts it.
- **Docs:** `help/character-management.md`, `docs/developer/rules/characters.md`, CHANGELOG.
- **Flags:** B W ! — the option starts deleting pictures it never did.
- **Size** medium, **risk** high. **Scratch pass:** none.

### S11.P2 — A chat delete is one transaction

- **Changes:** `chats.delete` removes the row, messages, annotations, open-document rows and waiting jobs (`PENDING`, `FAILED`, `HELD`) whose payload names the chat, in one `runAtomicallyOnMainDb`. Shells, attachments and vault summaries follow. `cancelHeldAvatarRefreshes` loses its two callers and goes.
- **Needs:** nothing. A job already claimed goes on until S4.P14, which ends it quietly as `subject-gone`. S3.P16 later takes this transaction's body, unchanged, as `deleteSync`.
- **Closes:** L200, L211.
- **Tests first:** `__tests__/integration/lib/database/repositories/chat-delete-whole.integration.test.ts`. (a) With a trigger that refuses message deletes, the delete throws and the chat is still there. (b) No message, annotation or open-document row is left. (c) A waiting title job and a held avatar job are gone, and another chat's job is not.
- **Docs:** `data-and-jobs.md`, CHANGELOG.
- **Flags:** B.
- **Size** medium, **risk** medium. **Scratch pass:** none.

### S11.P3 — A project or group is deleted whole

- **Changes:** both handlers read the raw row. One main transaction clears `chats.projectId` by SQL and removes the history, its cursors and filings, and the row. Store links, memberships and file subjects follow. `projectDocMountLinks.deleteByProjectId` is new. It and the group twins lose their fallbacks. Both handlers call one new function, `deleteStoreOwner(kind, id)` in `lib/projects/delete-owner.ts`, which also does what `deleteHistoryOfOwner` did. P17 replaces it.
- **Needs:** nothing.
- **Closes:** L202, L209, L216, L217.
- **Tests first:** `__tests__/integration/server/project-group-delete.integration.test.ts`. (a) A project whose `properties.json` does not parse is deleted. (b) A chat row that does not validate loses its `projectId`. (c) With the project row's delete refused by a trigger, the chats are still filed and the history is still there. (d) No link row is left. The same for a group.
- **Docs:** `data-and-jobs.md`, `API.md` through its generator if the group's 503 goes from the contract, CHANGELOG.
- **Flags:** B.
- **Size** medium, **risk** medium. **Scratch pass:** none.

### S11.P4 — A deleted character leaves its groups and rosters

- **Changes:** `executeCascadeDelete` counts and reads memories strictly, and a failure to retire them stops the delete. A chat that cannot be deleted stops it too. After the row: memberships (`groupCharacterMembers.deleteByCharacterId`), rosters, other characters' `defaultPartnerId` and `partnerLinks`. A failed clean-up is logged, and from P19 on it is an after-step that is tried again. The roster is changed through the store writer of today; S2.P13's roster door replaces that in P19.
- **Needs:** P1.
- **Closes:** L206, L213.
- **Tests first:** in `__tests__/integration/lib/character-delete.integration.test.ts`. (a) After the delete, the group's member count is right and the roster does not name the character. (b) With the retirement failing, the character is still there and the answer is a failure. (c) A reset of the built-ins keeps their memberships.
- **Note:** (c) must hold when P4 lands before P5, so the scrub takes a `keepReferences` option that the reset passes. P5 removes the option.
- **Docs:** `characters.md`, `help/character-management.md`, `help/groups.md`, CHANGELOG.
- **Flags:** B.
- **Size** medium, **risk** medium. **Scratch pass:** none.

### S11.P5 — Reset Built-in Characters replaces in place

- **Changes:** `handleResetBuiltins` first finds the seed and reads the two characters from raw rows, strictly, and the ids of their memories. It then plans the ids and imports with a new `preserveIdsMode`, `{ mode: 'replace-listed', ids }`: those two ids may exist and are overwritten through `characters.replaceWith`. It hands the import the ids of the old memories as `retiring`, and `findHeldMemory` (S14.P8) does not count those as already here. Without that, a seed memory with the same text would be skipped and the old one then retired, and the character would have none. Only when both are in does it retire the old memories, by those ids. If one failed, the answer is an error that names it. It no longer calls a delete.
- **Needs:** P4, S14.P8 (`findHeldMemory`).
- **Closes:** L208.
- **Tests first:** `__tests__/integration/server/reset-builtins.integration.test.ts`. (a) With no seed, both characters and their memories are still there. (b) With an import that fails, the same, and a second try keeps the ids. (c) A built-in with an unreadable vault is replaced under its own id, not doubled. (d) Its group membership and chat seat still resolve. (e) After a reset, and after a second one, the count of each character's memories equals the seed's, although the old memories had the same text.
- **Docs:** `help/character-management.md`, `characters.md`, CHANGELOG.
- **Flags:** B.
- **Size** medium, **risk** medium. **Scratch pass:** none.

### S11.P6 — Remove and atomically are one option

- **Changes:** §5.5's `overwrite` member and its callers in `lib/import` and `lib/backup`. `importPromptTemplates` moves onto `insertUnderPolicy` with an in-place update, so the template keeps its id.
- **Needs:** nothing. It lands before S8.P5, which takes its sites off the gate's list. S3.P17 comes later and makes `atomically` synchronous.
- **Closes:** L203.
- **Tests first:** `__tests__/unit/lib/import/prompt-template-overwrite.test.ts`, on a real table: an incoming template with empty content leaves the existing one as it was; a good one keeps the id.
- **Gate:** `replace-order.test.ts`, the one gate for "build before remove", with S8.P5's two sites as its first list (and S8.P4's two, if that has not landed).
- **Docs:** `data-and-jobs.md` (import and restore), `fault-classes.md` (the door for "build before you remove"), CHANGELOG.
- **Flags:** B.
- **Size** medium, **risk** low. **Scratch pass:** none.

### S11.P7 — An archived character keeps its bundle

- **Changes:** in `archiveCharacter`, the commit has its own `try`. When it throws, the raw row is read strictly. If the row names the new bundle, the commit stood: the bundle is kept and the archive goes on. If the row cannot be read, the bundle is kept too. Only a row that does not name it lets the bundle be discarded. Seats and prune are outside that `try`.
- **Needs:** nothing.
- **Closes:** L204.
- **Tests first:** in `archive-service.test.ts`: `update` writes the row and then throws; the bundle is not deleted and the result is archived.
- **Docs:** `characters.md`, CHANGELOG.
- **Flags:** B.
- **Size** small, **risk** low. **Scratch pass:** none.

### S11.P8 — A store overwrite swaps at the end

- **Changes:** `swapStoreContents` and the new shape of the overwrite in `importDocumentStores` (§5.5). S14.P9's rule on when contents may be replaced stays as it is, and its suite passes unedited. `emptyStore`, whose only caller this was, is deleted.
- **Needs:** P6, S14.P9. S9.P12 later moves the swap behind the index writer.
- **Closes:** L205.
- **Tests first:** `__tests__/integration/lib/import/store-overwrite-failed.integration.test.ts`. (a) With the second document's write failing, every old document is still there under its own link id. (b) A good overwrite leaves only the bundle's content, and link meta and project links name it. (c) A store being converted is refused and untouched. (d) No built store is left after either.
- **Docs:** `document-stores.md`, `data-and-jobs.md`, `help/character-import-export.md` (what an overwrite that fails leaves), CHANGELOG.
- **Flags:** B !
- **Size** medium, **risk** high. **Scratch pass:** none.

### S11.P9 — Items: the file first, then what names it

- **Changes:** the wardrobe `DELETE` deletes the file and then clears slots and ledger. `projectArrayIntoVaultFolder` reports files it could not delete, and the four families' deletes throw on one instead of answering success. The inventory `PUT` drops an archived object from carried sets on every archive request, not only the first. `findInventoryCarriers` and `removeEquippedInventoryId` lose their fallbacks. If its candidate is proved, a forced archetype delete bakes its instances first and, when the archetype then stays, links them to it again (settled during the run, §8). If its candidate is proved, an item transfer writes the target record with the copied pictures before the source goes.
- **Needs:** nothing. S2.P15 later stops one save from rewriting the shelf.
- **Closes:** L214, L215.
- **Tests first:** in `wardrobe-route-factory.test.ts`: a refused delete leaves slots and ledger alone. The two tests that assert "before deleting" are changed to "after". In `__tests__/unit/lib/inventory/routes.test.ts`: a failed drop is an error, and a second archive drops the object. In `__tests__/integration/lib/mount-index/item-delete-failed.integration.test.ts`: a garment whose file could not be deleted is not reported as deleted.
- **Docs:** `item-families.md`, CHANGELOG.
- **Flags:** B.
- **Size** medium, **risk** medium. **Scratch pass:** none.

### S11.P10 — A private fix

This row carries a private fix: private findings: see .claude/plans/.

- **Needs:** nothing.
- **Closes:** L210, which is never filed as an issue.
- **Flags:** B C.
- **Size** small, **risk** low. **Scratch pass:** none.

### S11.P11 — Superseded portraits of quiet chats

- **Changes:** in `skipReason`, a candidate's own link in its character's vault no longer protects it. A portrait is kept when it is the chat's current one, in an album, a character's default or override, linked from any other vault place, named by any avatar timeline row (old lines draw with it), or the newest for its outfit (`generationKey`). The rest go. The album summary and the picture's users are read strictly since S1.P2; the timeline read becomes strict here.
- **Needs:** S1.P2 (the strict reads in `skipReason`).
- **Closes:** L212, and L358 from S6. For L358 the owner ruled on 2026-12-28 (D20): only a superseded story backdrop or outfit avatar is ever a candidate, a picture made with the image tool never is, a candidate that a message of another chat shows stays, and a failed read of the messages deletes nothing of that chat.
- **Tests first:** in `collapse-stale-chat-assets.test.ts`: the test whose lookup mock is empty gets the summary a real avatar has, and must still pass. New cases: a portrait an old line draws with stays; the newest per outfit stays; a failed timeline read deletes nothing.
- **Docs:** `help/data-retention.md` says what is kept, `data-and-jobs.md`, CHANGELOG.
- **Flags:** B ! — a daily delete with nobody watching.
- **Size** small, **risk** high. **Scratch pass:** none.

### S11.P12 — The wipe is a table

- **Changes:** §5.7's `wipe-plan.ts` and the wipe built on it. The preview counts with the same record. Live shells are ended first. `background_jobs` is `clear`, in place of the line S4.P2 added, and the wipe still runs inside S4.P2's `withJobsSuspended`. In `restore.ts` the wipe stays where it is: after the archive is read and checked, before the first row is written.
- **Needs:** S4.P2 (the processor held still, and the queue cleared).
- **Closes:** L201.
- **Tests first:** `__tests__/integration/lib/backup/wipe-everything.integration.test.ts`. (a) An API key, a memory and a chat that do not validate are gone afterwards, and are counted. (b) A table that cannot be cleared makes the wipe throw. (c) No row of `background_jobs` is left, and S4.P2's suite passes unedited. (d) Built-in templates and every `keep` table are untouched.
- **Gate:** `wipe-plan.test.ts` against the schema snapshot. `delete-service.test.ts` and `delete-service-annotations.test.ts`, which mock the per-row deletes, are replaced by the integration suite. The memory delete rule lists the wipe as its one exception.
- **Docs:** `data-and-jobs.md`, `memory.md`, `help/system-delete-data.md`, CHANGELOG.
- **Flags:** B !
- **Size** medium, **risk** high. **Scratch pass:** none.

### S11.P13 — Every id field answers for a delete

- **Changes:** `OnDelete` and the 177 answers of §5.1, the new `apiKey` target with its three fields among them, `lib/ownership/entity-home.ts`, `lib/ownership/` in `layers.json`. The `chatId` of `autonomous_run_usage` (S12.P8) is recorded as kept and removed by maintenance: a deleted room still counts toward the day. Nothing reads the answers yet.
- **Needs:** nothing. S14.P19 comes later and moves the answers onto its derived entries.
- **Closes:** none.
- **Gate:** `id-fields-guard.test.ts` extended; `ownership-columns.test.ts` new. A round trip through an import and a restore leaves `apiKeyId` as it does today.
- **Docs:** `data-and-jobs.md`, `update-documentation.md` if it lists the table.
- **Flags:** n.
- **Size** medium, **risk** low. **Scratch pass:** none.

### S11.P14 — clearReferencesTo, first used by tags

- **Changes:** §5.2. The tag route takes the tag off stored-file meta first, with a strict read, since that is another database. It then calls `clearReferencesTo` in one unit of work with the row's delete, in place of its loops. `characters.removeTagFromAll` goes, and S2.P7 builds no such method.
- **Needs:** P13, S3.P7 (codecs from the registry), S3.P10 (the unit of work).
- **Closes:** L046, and the tag candidate of §4.
- **Tests first:** `__tests__/integration/lib/ownership/clear-references.integration.test.ts` seeds one row for every entry of every deletable target, runs it, and checks each against its answer. A second case has a row that does not validate and a column that does not parse. A third deletes a tag that two templates and a memory carry. A fourth checks that each table changed is announced once after the commit, `characters` among them, and none after a rollback. `__tests__/unit/server/routes/v1/tags/id-delete-strict.test.ts` (L046): a failed read of the file meta, or a refused write on the chats, answers an error and the tag is still there; a chat row that does not validate loses the tag.
- **Docs:** `data-and-jobs.md`, CHANGELOG.
- **Flags:** B.
- **Size** medium, **risk** medium. **Scratch pass:** none.

### S11.P15 — The record of intent

- **Changes:** migration `add-pending-operations-table-v1` creates the empty table of §5.6. It needs a pretty label in `prettify.ts`, `npm run build:cli-migrations`, a regenerated bootstrap snapshot and `DDL.md`. `pending-operations.ts`, its start-up phase `finish-pending-operations`, and its step in `runScheduledMaintenance`, which S16.P9 takes into its registry with a plan mode that counts the records. The phase belongs on the excused list of S15.P16's table: a restore and a wipe leave no record to finish.
- **What a new table owes:** its entry in S3.P5's registry; `clear` in P12's wipe plan; `realtime: null` on its repository for S6.P8, because no screen lists these records; no arrival, because it is left out of backups and exports, which S14.P20's registry states; `DDL.md` and the bootstrap snapshot. Its `subjectId` goes on the exemption list of P13's `ownership-columns.test.ts`: the record is about a row that is gone. A test covers the wipe and the backup.
- **Needs:** P12, P13, S3.P9, S3.P10, S6.P8, S15.P13 (a phase returns an outcome). If S15.P16's table is not there yet, S15.P16 puts the phase on its excused list.
- **Closes:** none.
- **Tests:** a step that throws once is finished by the sweep; a step already done is not run again; a subject that exists again drops the record; two records for one subject both finish.
- **Docs:** `DDL.md`, `data-and-jobs.md`, CHANGELOG.
- **Flags:** M.
- **Size** medium, **risk** medium. **Scratch pass:** the migration on V4test; may be deferred.

### S11.P16 — deleteEntity, and the small kinds

- **Changes:** §5.3's runner and registry. Tags, the three profile kinds, both templates and API keys delete through it. Deleting a key now clears it from the profiles that used it, and those profiles show "No API Key" as the help page says. A tag's file meta moves to an after-step. The connection profile's own clearing and `descriptors.ts`'s `afterDelete` go.
- **Needs:** P14, P15, S1.P28 (every read throws), S3.P14 (row deletes that join a unit of work, `deleteRowSync` for the store-backed kinds among them), S6.P8 (`announceTables`).
- **Closes:** none in the ledger; the profile, template and API key candidates of §4.
- **Tests first:** one suite per property, run over every kind in the registry: a failed plan read changes nothing; a refused row delete changes nothing; a failed after-step answers `deleted` with a leftover and the sweep finishes it. `__tests__/integration/server/api-key-delete.integration.test.ts`: a key used by a connection, an image and an embedding profile is deleted; all three have no key, another profile keeps its own, and a refused write on one of them leaves the key and all three as they were.
- **Gate:** `owner-delete-chokepoint.test.ts`, with its baseline.
- **Docs:** a new "Deleting an owner" section in `data-and-jobs.md`, `fault-classes.md`, `help/api-keys-settings.md`, CHANGELOG.
- **Flags:** B.
- **Size** large, **risk** medium. **Scratch pass:** none.

### S11.P17 — Projects, groups and histories on deleteEntity

- **Changes:** the three entries. `lib/projects/delete-owner.ts` goes, and the baseline shrinks.
- **Needs:** P3, P16.
- **Closes:** none. P3's suite passes unedited.
- **Docs:** CHANGELOG only if an answer changes.
- **Flags:** n.
- **Size** medium, **risk** low. **Scratch pass:** none.

### S11.P18 — Chats on deleteEntity

- **Changes:** the chat entry. The four routes that delete a chat (Salon, Brahma, help chat, Calliope) and `deleteDraftConversations` call it. For a theme draft, S7.P27's `lib/calliope/delete-theme-draft.ts` is the caller. `deleteConversation` goes, and `withRunStopped` is this kind's `within`. The row-level delete is S3.P16's `chats.deleteSync`, which the overwrite import also uses: a replaced chat keeps its id, so its references are not cleared. The console attachments, terminals and vault summaries leave the repository and become after-steps.
- **Needs:** P2, P16, S3.P16, S6.P11 (the chat row's own announcement), S7.P27 (`withRunStopped`, and the draft's deletion).
- **Closes:** none. P2's suite and S7.P27's pass; S7's change only in the name they call.
- **Gate:** S7.P27's `delete-conversation-chokepoint.test.ts` names `deleteEntity` as the door; the delete baseline shrinks to the character's own call; the layering baseline shrinks by the six entries of §5.9.
- **Docs:** `salon-turn.md`, `tools-and-consoles.md`.
- **Flags:** !
- **Size** large, **risk** high. **Scratch pass:** none.

### S11.P19 — Characters on deleteEntity

- **Changes:** the character entry, with `planRetirement` and `applyRetirementSync`. Pictures are an after-step that asks again before each batch. The roster is cleared through S2.P13's door. The clean-up of a failed SillyTavern import (S14.P4) calls `deleteEntity`. The route's answer gains `leftovers`. `executeCascadeDelete` goes, and the preview moves to `lib/ownership/character-preview.ts`.
- **Needs:** P1, P4, P18, S2.P13 (the roster's door), S4.P25 (no memory is written from the job child), S13.P4 (stored files deleted in batches). S6.P24 runs after this phase.
- **Pictures:** what may go is still what P1's `findPicturesOnlyIn` answers: pictures generated in the deleted chats or uploaded into their composers. A file attached from the Library, an album or any store is never one of them (§5.4).
- **Closes:** none. The suites of P1 and P4 pass; the test that asserts "still deletes the character when the wear-ledger fold fails" changes, because the fold is now in the commit.
- **By hand:** on V4test, the time of the commit for the character with the most memories.
- **Docs:** `characters.md`, `memory.md`, `API.md` through its generator.
- **Flags:** B !
- **Size** large, **risk** high. **Scratch pass:** the timing above; may be deferred.

### S11.P20 — What the door replaced is deleted

- **Changes:** §5.9's list, as far as it is still there. `owner-delete-chokepoint.test.ts` loses its baseline.
- **Needs:** P17, P18, P19.
- **Closes:** none.
- **Docs:** the rules files name `deleteEntity` only.
- **Flags:** n.
- **Size** small, **risk** low. **Scratch pass:** none.

### S11.P21 — A held letter is delivered once

- **Changes:** `releaseHeldMailOnHost` strikes the letters and records them as one pending operation in a single main transaction, then delivers. Delivery writes the held row's id into the letter's front matter, and a retry looks for it first.
- **Needs:** P15.
- **Closes:** none in the ledger; the letter candidate of §4. Struck if its test passes on HEAD.
- **Tests first:** `__tests__/integration/lib/post-office/held-mail-once.integration.test.ts`: with the strike failing after delivery, a second release delivers nothing more. With the server stopped between, the letter arrives at the next start.
- **Docs:** `item-families.md` (disguises), CHANGELOG.
- **Flags:** B.
- **Size** small, **risk** medium. **Scratch pass:** none.

### S11.P22 — The exclusive scope

- **Changes:** `quiesce.ts`, `maintenance-gate.ts`, `maintenance-scope.ts`, the 503 in `checkServerReadiness`. A replace restore and Delete All Data run inside it, in place of S4.P2's `withJobsSuspended` alone; the processor is held through the same set of holders. In `restore.ts` the scope opens after the archive is read and checked and ends last, with `startBehind()` after it. The Angular app shows "Quilltap is restoring a backup" for the 503 instead of an error.
- **Needs:** P12, S4.P2 (the holders), S4.P15 (server-run jobs drained), S15.P17.
- **Closes:** none.
- **Tests first:** `__tests__/integration/lib/backup/maintenance-scope.integration.test.ts`. (a) S4.P2's suite passes unedited, inside the scope. (b) A second restore is 409. (c) A chat write during a restore is 503. (d) After a throw, the processor, terminals and schedulers run again. (e) The lock's own suites pass on the shared steps.
- **Docs:** `platform.md`, `data-and-jobs.md`, `API.md`, `help/system-backup-restore.md`, `help/system-delete-data.md`, CHANGELOG.
- **Flags:** B W.
- **Size** large, **risk** medium. **Scratch pass:** a replace restore on V4test, with a second window open; may be deferred.

### S11.P23 — A failed restore puts the old data back

- **Changes:** the safety copy, built on `snapshotDatabase` with the space check and the plain copy of a database that will not open added here, the marker, the put-back, the start-up phase, the seven-day rule in `applyRetentionPolicy`, and `withoutSafetyCopy` in the two request contracts with its question in the Angular dialogs (§5.7). In `restore.ts` the copy is taken just before the wipe, and the put-back is in the `catch` around the wipe and everything after it. The start-up phase joins the excused list of S15.P16.
- **Needs:** P22, S15.P13 (a start-up phase that can report), S15.P17 (`afterDataReplaced`), S16.P4 (`snapshotDatabase`).
- **Closes:** none in the ledger.
- **Tests first:** `__tests__/integration/lib/backup/restore-put-back.integration.test.ts`, on real encrypted files. (a) A restore that throws after the wipe leaves the three databases row for row as they were. (b) A start with an unfinished marker puts them back. (c) Too little space is 409 with nothing deleted. (d) A database that will not open does not stop the restore. (e) After Delete All Data no copy is left.
- **By hand:** on V4test, kill the server during a replace restore and start it again. Measure the copy's time and the wipe's longest pause.
- **Docs:** `help/system-backup-restore.md`, `help/system-delete-data.md`, `help/database-protection.md`, `data-and-jobs.md`, `platform.md` (the phase), CHANGELOG.
- **Flags:** B W !
- **Size** large, **risk** high. **Scratch pass:** the pass above; may be deferred.

### S11.P24 — Offer to delete a project's or group's store

- **Changes:** §5.8. `DELETE ?deleteStore=true` in both contracts, the after-step, and the tick box in the Prospero and Aurora confirmations.
- **Needs:** P17.
- **Closes:** none.
- **Tests:** ticked, the store goes; unticked, it stays; a store another project links stays and is named; a busy store is retried.
- **Docs:** `help/projects.md`, `help/groups.md`, `API.md` through its generator, CHANGELOG.
- **Flags:** B W.
- **Size** small, **risk** low. **Scratch pass:** none.

### S11.P25 — No line without its chat

- **Runs:** after P2, which stops new orphans, and best beside S3.P8, the other migration of the main database.
- **Changes:** migration `chat-rows-belong-to-a-chat-v1` on the main database.
  1. It deletes the rows of `chat_messages` and `chat_documents` whose `chatId` names no row of `chats`. That is asked of the raw id column, so a chat that does not validate still counts as there. The search triggers are live, so the index loses the lines too. The two counts are logged, and nothing about the content.
  2. It rebuilds both tables with `FOREIGN KEY ("chatId") REFERENCES "chats"("id") ON DELETE CASCADE`, as the 11 other tables have it, through `migrations/lib/table-rebuild.ts`, one transaction for each table. That module gains two things: it compares foreign keys as well as columns, and it can drop the triggers it is given and make them again from their frozen statements. Without the second it leaves `chat_messages` alone, because the three full-text triggers name it. Message ids do not change, so the full-text map stays right.
  3. If the disk has no room for the copy, the sweep stands, the migration fails and says so, and it runs again at the next start.
- **What stays:** P2's explicit deletes. They give the counts, and an instance may run with `SQLITE_FOREIGN_KEYS=false`. A memory that names a swept line keeps its id, as it does when a line is deleted.
- **It needs also:** a pretty label in `prettify.ts`, `npm run build:cli-migrations`, a regenerated bootstrap snapshot and `DDL.md`. No table and no column is added, so exports, backups and the wipe plan do not change. A restore and an import write the chat before its lines, and the tests hold that.
- **Needs:** P2.
- **Closes:** none in the ledger; the orphan-row candidates of §4.
- **Tests first:** `__tests__/integration/migrations/chat-rows-belong-to-a-chat.integration.test.ts`. (a) Lines and an open-document row of a chat that is gone are removed, from the search index too, and a picture only they named has no use left. (b) Every row of a chat that is there, one that does not validate included, is byte for byte the same, compressed text included, and is still found by a search. (c) A line inserted for no chat is refused. (d) A chat row deleted by SQL takes its lines and their index entries. (e) A second run changes nothing. (f) A failure in the middle of the copy leaves the old table and its triggers. Then the existing restore, `.qtap` and Continue Elsewhere suites. Suites that store a line for no chat are given one.
- **Gate:** `bootstrap-matches-chain`, `rerun-leaves-schema` and `upgrade-from-last-release`, as they are.
- **By hand:** on V4test, after a backup of it: row counts of both tables before and after, the copy's time, and the longest pause at start-up.
- **Docs:** `DDL.md`, `data-and-jobs.md`, CHANGELOG.
- **Flags:** B M ! — it copies the table that holds every transcript.
- **Size** medium, **risk** high. **Scratch pass:** the pass above; may be deferred.

### S11.P26 Cases left by S11.P12, S11.P6

Flags: B. Closes L349, L350, L351, L352. Needs S11.P12, S11.P6.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L349** (a fault; its test fails first, and it gets an issue). From S11.P12. In lib/backup/restore/delete-service.ts, wipe() returns archiveBundles: archiveBundles.length (the number found) even when keepArchivedCharacterBundles is false and some deletes failed, while DeleteSummary (lib/backup/delete-summary.ts) documents the number wiped. Return the number deleted when the bundles are not kept, and the number found when they are. Failing test first, in __tests__/integration/lib/backup/wipe-everything.integration.test.ts: with two bundles, one of which cannot be deleted, deleteAllUserData({ keepArchivedCharacterBundles: false }) answers archiveBundles: 1 and a warning naming one bundle. The existing cases for kept bundles and for a clean delete keep their numbers.

2. **L350** (a fault; its test fails first, and it gets an issue). From S11.P12. In collectUserData (lib/backup/backup-service.ts), where `wardrobeItems` is a constant empty array, look at the retired wardrobe_items table if it is still there. Find the rows that are not proven to be in a vault: rows of characters that wardrobeOwnersUnproven (migrations/lib/wardrobe-projection-evidence.ts) reports as vaultless or unprojected, and shared rows (characterId null) while shared_wardrobe_moved_to_general_v1 is unset. Put the table read in migrations/lib/legacy-wardrobe-rows.ts, which already owns the table's name. Record them with gaps.unreadPart (lib/backup/unread-parts.ts), with a count and a sentence for the person, so that a Replace restore is refused until the loss is accepted. Carry the rows in data.wardrobeItems as well only if restore step 22f-bis can place them; if the character has no vault there, naming them is enough. A table that cannot be checked is a gap too, not an empty one. Leave the wipe's clear as it is, because S15.P3 relies on it. Test that must fail first, an integration test on real SQLite: an instance with a character without a vault and two wardrobe_items rows is backed up; the manifest names the two items, and a Replace restore of that backup is refused with the rows still in the table. A second case: rows already proven to be in a vault are not named. Update help/system-backup-restore.md and the CHANGELOG.

3. **L351** (a fault; its test fails first, and it gets an issue). From S11.P12. In previewDeleteAllUserData (lib/backup/restore/delete-service.ts), pass on `unopened` from countWipe as `warnings` on the DeleteSummary, saying that the database could not be opened and nothing in it is counted or will be deleted. Share the sentence builder with wipe(), using DATABASE_LABELS. In DeleteAllDataCard, show the preview's warnings in the preview step. In the finished step, show 'Your account is now clean' and the 'All data has been deleted' toast only when the summary has no warnings; otherwise say that some data was left. Correct the comment on DeleteSummary.warnings (lib/backup/delete-summary.ts), which speaks only of the time after the deletion. Tests that must fail first: a server test with the mount index closed, where previewDeleteAllUserData names it in `warnings`; and cases in web/src/app/surfaces/settings-cards/system/system-cards.spec.ts, where a preview with a warning shows it and a finished summary with a warning does not say the account is clean. Update help/system-delete-data.md and the CHANGELOG.

4. **L352** (a fault; its test fails first, and it gets an issue). From S11.P6. commonplacePathFor (lib/memory/commonplace-file.ts) names a subject's file by the sanitized name alone; only a character called Self gets an id suffix. With two subjects of one name, or names that sanitize alike or differ only in letter case, writeCommonplaceDigestsToVault (lib/file-storage/commonplace-digest-vault-bridge.ts) overwrites one's file with the other's and, when one bucket empties, deletes the file that holds the other's digests. loadCommonplaceCanon (lib/memory/cheap-llm-tasks/canon.ts) then gives the extractor the wrong character's facts as already established. S2.P19 only gives these writes a mode and does not settle this. Fix it at one door shared by the writer, the remover and the reader: the frontmatter's subjectCharacterId says whose file it is. Use `<Name>.md` when it is free or already this subject's, otherwise `<Name> (<id prefix>).md`. Remove only a file whose frontmatter names this subject. The reader accepts a file only if its frontmatter names the subject asked for, and otherwise tries the suffixed path. Existing single-subject files keep their paths. Update the file-name sentence in help/memory-maintenance.md. Tests that must fail first, on a real store: (a) two subjects with the same name, each with a digest, leave two files, and loadCommonplaceCanon returns each one's own text; (b) emptying one bucket leaves the other's file; (c) the same for two names that differ only in letter case.

5. From S11.P6. In __tests__/helpers/fence.ts an allowance keyed `file#function` covers every match in that function, so a new delete-then-write added to a long allowed function (importDocumentStores, handleEmbeddingReindexAll) passes replace-order.test.ts. Let an allowance optionally state how many matches it covers (for example `{ reason, matches: n }` beside the plain string), and have scan and the cases fail when the count is higher or lower. Leave the fences that use plain strings unchanged. Give the count to every entry still on the replace-order list. Test first, in the fence helper's own suite: a planted function with two matches under an allowance for one is refused, and one with fewer matches than stated asks for the number to be lowered.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S11.P27 Cases left by S11.P12

Flags: B. Closes L386. Needs S11.P12.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L386** (a fault; its test fails first, and it gets an issue). From S11.P12. In web/src/app/surfaces/settings-cards/system/delete-all-data-card.ts, make DeleteAllDataCard.anything `preview !== null && (getTotalCount(preview) > 0 || (preview.archiveBundles > 0 && !this.keepArchives()))`. Leave getTotalCount as it is, since bundles are reported apart. On the completion step, when archiveBundlesKept is false and archiveBundles > 0, do not let 'Successfully deleted 0 items' be the only account of a bundles-only deletion: say the bundles were dealt with, without claiming success when a warning says some could not be deleted (after a deletion, archiveBundles is the count deleted, since S11.P26). In help/system-delete-data.md, add to the 'The Continue button is greyed out' entry, and to step 5, that when only archived-character bundles are left the box must be unticked first. Add a CHANGELOG line. Test that must fail first, in web/src/app/surfaces/settings-cards/system/system-cards.spec.ts: with a preview whose every count is 0 and archiveBundles is 1, Continue is disabled while the box is ticked and enabled once it is unticked, and going through sends keepArchivedCharacterBundles: false. Also assert that with every count 0 and archiveBundles 0, Continue stays disabled.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S11.P28 Cases left by S11.P26

Flags: B. Closes L427, L428, L429, L430. Needs S11.P26.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L427** (a fault; its test fails first, and it gets an issue). From S11.P26. Covers a case that was dropped and S11.P28 item 1. Do it with or after S11.P28 item 4, whose lookup by subject id it uses. (1) rewriteCommonplaceMirror (lib/memory/commonplace-mirror.ts) skips a bucket whose subject has no character row, so when the holder's last digest about a deleted character is itself deleted, the Commonplace file stays and the holder's document tools and search still find the deleted text. When the subject is truly gone, read the bucket strictly. If it is empty, remove the file whose front matter names that id; if digests remain, leave the file. A lookup that fails must not count as gone. Today both catch blocks turn a failed read of the subject into null, so tell the two apart and count the failure. (2) A character imported or restored as a copy before 5.1 can hold <Name>.md naming the original subject beside its own <Name> (<id>).md. In the mirror round for that holder, remove a mirror file that names another subject only when all of these hold: the holder has no digest about that subject, the file has the mirror's front matter type, and the holder has a mirror of its own for a subject of the same name. Leave every other file whose subject has no digests, because after an import without memories it may be the only copy. Tests that must fail first, on a real store (beside __tests__/integration/lib/memory/commonplace-same-name.integration.test.ts): (a) the subject's row is deleted, then the holder's last digest about it, and the file is gone, while with one digest left it stays; (b) the copy's old file goes and its own stays; (c) a file naming an id nobody has, with no digests and no sibling, stays. Update the last bullet of section 9 of the S11 spec, help/memory-maintenance.md if its wording changes, and the CHANGELOG.

2. **L428** (a fault; its test fails first, and it gets an issue). From S11.P26. Checked by reading, not reproduced. collectUserData writes no files.json and never looks at the retired `files` table, while runWipe (lib/backup/restore/wipe.ts) empties it through clearLegacyFileRows. On an instance upgraded from before 4.17 whose settleLegacyFileReferences has not finished (waiting for its migration, or errors it retries at the next start), some rows still name bytes under files/ that are in no store. The backup carries neither the rows nor the bytes and says nothing. Add a reader for the rows the settle still owes. It must follow the settle's own markers (isFileReferenceRetargetDone and isFileReferenceSweepArchiveDone, lib/instance-settings): (a) retarget not done: the disk-keyed rows that have no live alias and whose bytes are still on disk or in a sweep archive; (b) retarget done and the archive pass not done: only the rows with no live alias whose bytes are in a sweep archive; (c) both done: none. The markers matter because the settle never deletes the loose original. After it has finished, a row with no live alias is one whose filed copy the person deleted, or one it left on purpose. Naming it would refuse every Replace restore over a deleted file, and a restart would not clear it. Leave out ARCHIVE and BACKUP rows and strays nothing references. Reuse the rules of lib/startup/settle-legacy-file-references.ts (isDiskKeyedRow, isLoose, storedReferencesAmong, the sweep-archive lookup) and do not copy them; the table itself is read only through migrations/lib/legacy-file-rows.ts, which owns its name. Record what it finds with gaps.unreadPart, with a count, some names and the advice to restart Quilltap and back up again, as collectUnprovenWardrobe does for wardrobe_items, so that a Replace restore is refused until the loss is accepted. A table, marker or alias list that cannot be read is a gap too; no table is no gap. Test that must fail first, on real SQLite: an instance whose settle is not done, with one unfiled disk-keyed row and its bytes, is backed up, the manifest names one file, and a Replace restore of that backup is refused with the row still there. Further cases, none of them named: a row with a live alias; a row whose bytes are gone; and, with both markers done, a row whose filed copy was deleted while its loose original is still on disk. If the first test passes on the current code, strike the item. Update docs/BACKUP-RESTORE.md, help/system-backup-restore.md and the CHANGELOG.

3. **L429** (a fault; its test fails first, and it gets an issue). From S11.P26. deleteUserData (lib/backup/restore/delete-service.ts) puts the sentence about a database that is not open into the restore's warnings, which the person sees only once the main database has been wiped and refilled. previewRestore (lib/backup/restore/preview.ts) and the restore dialog say nothing beforehand, though since S11.P26 the Delete All Data preview does. Have previewRestore answer a list of the databases that are not open, taken from the same check (countWipe's `unopened`, or a cheaper function in wipe.ts that only asks which are open) and worded through unopenedWarnings, saying that a Replace will neither clear that database nor put the backup's part of it in place, and to restart Quilltap first. Show it in the restore dialog in the step where Replace is chosen and confirmed. Do not refuse the restore: S11.P23 requires that a database that will not open does not stop the restore that would mend it. Keep the warning after the restore. Tests that must fail first: a server test with the mount index closed, where previewRestore names it; and a case in the Angular spec of the restore dialog where the sentence is shown before the confirmation for Replace. Update help/system-backup-restore.md, API.md through its generator, and the CHANGELOG.

4. **L430** (a fault; its test fails first, and it gets an issue). From S11.P26. `locateCommonplaceFile` (lib/memory/commonplace-file.ts) looks only at the paths made from the subject's present name (`commonplacePathsFor`), though the file says whose it is by `subjectCharacterId`. After a rename, or a `.qtap` import with the 'duplicate' strategy (import-characters.ts adds ' (imported)' to the name), `loadCommonplaceCanon` finds nothing. The file is unread until that subject's digests next change; then a second file is written at the new name and the old one stays for good. If the bucket empties instead, `mirrorFiles` does not find the old file to remove it. Fix it in the locator: when no path of the present name holds the subject's own file, look through the other files of the vault's `Commonplace/` folder for one of type `commonplace-digest` whose `subjectCharacterId` is the subject, and answer it as `own`. Give reader, writer and remover the same folder listing; a listing that fails must throw and not read as 'none' (the reader already catches it, logs it and goes on without the digest). A vault may ALREADY hold several files of one subject, left by earlier renames, so the locator must also be able to answer all of them: when a bucket empties, the remover deletes every digest file of that subject, and after a successful write, or when the present-name file is 'unchanged', the writer removes the subject's other files. Otherwise removing the present-name file would let the reader fall back to an old one and state deleted digests as established fact. When the reader finds several and none at a present-name path, it takes the one with the latest `updatedAt`. The writer (`mirrorFiles`, lib/file-storage/commonplace-digest-vault-bridge.ts) writes the file at the path for the present name first and only then removes the old ones; the 'unchanged' shortcut must not leave a file at an old name. Never take or remove a file that names another subject, or one that is not a digest. Keep the self file as it is: `Commonplace/Self.md` only. Tests that must fail first, in __tests__/integration/lib/memory/commonplace-same-name.integration.test.ts: (1) rename a subject through the repository, and `loadCommonplaceCanon` with the new name still returns the digest; (2) the next mirror round leaves one file, at the new name; (3) emptying the bucket after a rename removes the old file; (4) the existing `.qtap` 'duplicate' case asks by the copy's real new name and not by `one.name`. Add a guard case, which passes today and must still pass: (5) with files of one subject at both an old and the present name, emptying the bucket leaves neither, and `loadCommonplaceCanon` returns null. Then correct the sentence about a renamed subject under 'What it does not do' in the S11.P26 record of refactor-5-1-ownership-and-deletes.md.

5. From S11.P26. In section 9, S11.P26, 'What it does not do', the second bullet speaks only of .qtap files made by an earlier version. Say instead that any bundle, one made by 5.1 included, that carries a holder's vault without the subject keeps the foreign id, because idMaps.characters has no entry for it. A character of the same name who is already here is not taken for the subject, the memories' aboutCharacterId is null in that case, and so no digest round is sure to rewrite the file. The cost is that extraction may record known facts again. Add the same sentence to the module comment of readdressCommonplaceFile (lib/memory/commonplace-file.ts). Add a case to the import tests that pins it: a bundle without the subject, imported where a character of that name exists, leaves the file's id as it was, and loadCommonplaceCanon answers null for the character of that name.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

- **Real SQLite.** Every suite here that decides, deletes or swaps runs on `startRealInstance` (`__tests__/helpers/real-instance.ts`). Refusals are made with a trigger or a closed store, not a mocked rejection, so the real error path is taken.
- **Neighbours.** Each fix's suite also covers the second kind (project and group), an empty owner, a damaged row and a failure after the step the fix added.

| Gate | File | Fails on |
|---|---|---|
| Every id field answers | `__tests__/unit/lib/backup/id-fields-guard.test.ts` | a field with no `onDelete`, a `keep` with no reason, a door that does not exist |
| Every id column is owned | `__tests__/unit/architecture/ownership-columns.test.ts` | an id column in the schema snapshot that nothing names |
| One door for deletes | `__tests__/unit/architecture/owner-delete-chokepoint.test.ts` | an owner row deleted outside `lib/ownership/` |
| Build before remove (the only gate for it; S8.P5 takes its sites off the list) | `__tests__/unit/architecture/replace-order.test.ts` | a delete followed by a create on the same repository or store |
| Every table has a wipe rule | `__tests__/unit/lib/backup/wipe-plan.test.ts` | a table in the snapshot with no rule, or a rule for no table |
| No line without its chat | the foreign keys of P25, with `bootstrap-matches-chain` | a line or an open-document row stored for no chat |

**The five questions.**

1. *What can change while this runs?* The commit reads the row again and cannot wait. Pictures are asked about again before each goes. Nothing else writes during a wipe or a replace.
2. *What if a step fails?* Before the commit, nothing has changed. After it, the step is recorded and repeated. A failed wipe or restore puts the copy back.
3. *Who else writes or reads this?* One registry serves the routes, the daily sweep and start-up. The wipe and the schema are compared by a test.
4. *Where else does this run?* Parent process only. Rows an older version wrote, and rows that do not validate, are reached by SQL. An older version ignores the marker file and the new table.
5. *Zero, two, many, huge, slow?* Chats go one commit at a time. A character's memories are one transaction, and its time is measured on the scratch instance in P19. The wipe's pause is measured in P23, and the copy of the transcripts in P25.

## 8. Decisions

**Owner decisions that bind this spec:** D1 (the migrations P15 and P25, and the phases flagged `!`, stop for the owner), D2, D3 (an issue for each item once its test fails), D4, D5 (a room's turn runs in the server, so the exclusive scope must stop it), D6 (plans read strictly; no delete swallows its failure), D7 (a restore refusal is a 409 the person can answer), D12.

**Settled in this spec:**

| Choice | Reason | Overrule before |
|---|---|---|
| "Delete exclusive images" takes only pictures generated in the deleted chats or uploaded into their composers, from Quilltap Uploads, Lantern Backgrounds or the character's vault. A picture in a project's or other store stays, and so does a file that was only attached, and an uploaded PDF | A file in a store is the person's own, and today's option does the reverse of what it says | P1 |
| A picture used by a character whose vault cannot be read counts as in use | The use is a column; a temporary fault must not cost a portrait | P1 |
| When any character's list of portraits is damaged, no picture is deleted and the damaged row is named; the character can still be deleted without the option | The picture may be in the list that cannot be read | P1 |
| A chat delete removes its waiting jobs rather than marking them dead | A dead job shows as a failure of something the person deleted | P2 |
| Memberships, rosters and partner links are cleared for a deleted character; chat seats and message references stay | Counts are taken from those lists; old lines need their speaker | P4 |
| A character delete stops when its memories or an asked-for chat cannot be deleted | Nothing sweeps memories with no owner, and a second try finishes | P4 |
| Reset Built-in Characters keeps timelines and memberships, and retires old memories only at the end | It is a replace, and the ids must go on resolving | P5 |
| Any failed write stops a store overwrite; only a badly spelled path is skipped | A half-filled store must not replace a whole one | P8 |
| The daily sweep keeps every portrait an old line draws with, and the newest for each outfit | The newest saves paying for the same picture again; the others would leave old lines blank | P11 |
| Deleting an API key clears it from the profiles that used it | A pointer to nothing reads as "has a key" in some places, and the help page already says the profile shows no key | P16 |
| Lines left behind by a chat that is gone are deleted for good, not kept aside | The person deleted the chat; nothing can open the lines, and they still count as a use of its pictures | P25 |
| A memory keeps the id of its deleted chat and project | Recall's scope must not change because something else was deleted | P13 |
| A group history keeps a deleted project among its sources | An empty list means every project | P13 |
| `deleteEntity` lives in orchestration and repositories do not call it | It needs memory, terminals, stores and jobs | P13 |
| When the main transaction commits, the answer is success, with leftovers named and finished later | The thing is gone, so "failed" would be untrue, and a second try would answer "not found" | P16 |
| Chats are deleted one commit each, before their character | One transaction over many transcripts would hold the server's one thread | P19 |
| The exclusive scope covers a replace and a full wipe, not an import or an additive restore | Those two only add rows, and an import can be long | P22 |
| Both clear the job queue (built in S4.P2, kept by the wipe plan) | The jobs name data that is gone | S4.P2 |
| A safety copy is always taken, unless space is short and the person says to go on | Nothing else can undo the wipe; a full disk must not trap a person who needs the restore | P23 |
| The copy is kept seven days after a restore and removed at once after a full delete | A restore can succeed with warnings; a person who deletes everything means it | P23 |
| A restore or wipe cut off by a stop is put back at the next start, not continued | The old state is whole; the half-written one cannot be judged | P23 |
| A forced archetype delete bakes the instances first, deletes the archetype second, and links them again when it stays (during the run, 2026-12-31) | An instance takes its text from the archetype: this way a stop or a failed undo costs links, and the other way it costs text | P9 |
| A delete or a move of an item is refused while another file in the same store carries its id (the owner, 2026-12-31) | A delete removes only what the person named | P9 |
| A project's or group's store is offered for deletion, off by default; a character's vault is not | The person is not asked today. A vault is the last copy of a character, and help already says where it is kept | P24 |

## 9. Outcome

### S11.P6 — 2026-12-28

L203 was reproduced and is fixed. Nothing was struck.

Landed as planned: the `overwrite` member (`OverwriteMethod`, `lib/backup/insert-policy.ts`) and every caller, prompt templates on the policy with an update in place, and `replace-order.test.ts`. The callers are in `lib/import` and in `lib/profiles/transfer.ts`, which the plan did not name. `lib/backup` has none: a restore never overwrites.

Departures and additions:

- An `update` that answers `null` is now a failed outcome, for every kind. The repositories answer that when the row is not there and nothing was written; the import counted it as overwritten. A template deleted between the lookup and the write is named in the warnings and not made again.
- An overwritten prompt template is replaced whole, as before: a description, category, model hint or tag list the file lacks is cleared, and content it lacks is refused.
- An incoming prompt template never becomes a built-in, as for roleplay templates. With an update in place, a file that said so would have turned the person's own template into one, and the next start removes a built-in that is not shipped.
- The policy's warnings go through `publicErrorMessage`, as the prompt template importer's did.
- The gate's list has eight functions and not two. Beside S8.P5's two sites: `importDocumentStores` (P8 takes it off), `replaceForDoc` of the help document chunks (S3.P15), and four that cannot lose anything, each with its reason. S8.P4 had landed, so its sites are not there.
- The gate reads one function at a time. It does not see a delete in one function and the write in another it calls, nor raw SQL.

### S11.P12 — 2026-12-28

L201 was reproduced and is fixed. Nothing was struck. The candidate in S15 §4 about rows left in the retired `wardrobe_items` table was reproduced too, and the same change fixes it.

Landed as planned: `WIPE_PLAN` (`lib/backup/restore/wipe-plan.ts`), `wipe-plan.test.ts` against the schema snapshot, and `wipe-everything.integration.test.ts`. The preview counts with the same record. `clearFormat3Entities`, the per-row deletes and the three copies of the enumeration are gone. S4.P2's suite passes unedited. `restore` calls the wipe where it did.

Departures and additions:

- The wipe itself is `lib/backup/restore/wipe.ts` (`runWipe`, `countWipe`). The plan file is data only.
- The three transactions, one for each database, are nested. A table that cannot be cleared in any of them rolls back all three, where the plan promised that only for its own database. The main database commits first. A commit that fails after that (a full disk) can still leave stores or logs behind, which a second wipe takes; P23's copy covers it.
- The plan has 57 entries, not 56: the count in §1 left out the virtual table `chat_messages_fts`. It has a rule of its own, `clear-index`, and goes before the messages, or the delete trigger would work through the index line by line.
- The order of the entries is part of the plan: a table stands before the ones it points at, or the cascade takes its rows and its count reads zero. The test holds this.
- Two retired tables an instance can still have are cleared as well: `wardrobe_items` (`RETIRED_MAIN_TABLES`), and `files` through `clearLegacyFileRows` as before.
- `instance_settings` is `keep`, as §5.7 says, but for the preference keys, which a wipe has removed since 4.17. `deleteInstancePreferences` is now synchronous and runs inside the main database's transaction. It used to run after the wipe in a transaction of its own, so a failure there would have been reported with everything already gone, and would have stopped a replace restore before its first row. A test holds this.
- A database that is not open cannot be cleared, and does not make the wipe throw: P23 wants a damaged one not to stop the restore that would mend it. It is named in the restore's warnings and in the `warnings` of Delete All Data. Before, a closed mount index was passed over in silence. An archive bundle that cannot be deleted is named there too.
- The wipe drops the memory index, the frozen archives and the mount chunk cache in the server process. The per-row deletes did that only for the memories they found.
- `ptyManager.disposeAllSessions` ends the live shells. It does not wait for them or refuse new ones; the exclusive scope (P22) does.
- Removed because nothing calls them now: `deleteAll` of the job, LLM log and log entry repositories, and the retire reason `restore-replace`. `restore-service.test.ts`, whose cases all counted mocked rows for the preview, went with the two suites the phase names.

The wipe holds the server's one thread while it runs. With 100,000 messages in a test instance it took 0.6 seconds.

### S11.P26 — 2026-12-28

L349, L350, L351 and L352 were reproduced and are fixed. Nothing was struck.

Landed as planned: the count of deleted bundles; the preview's warnings and the card's two steps; `readUnprovenLegacyWardrobe` and its gap in the backup; `locateCommonplaceFile` for the writer, the remover and the reader, with a fence; and `{ reason, matches }` for a fence's allowance, stated for every entry of `replace-order.test.ts`. `handleEmbeddingReindexAll` states three, the others one.

Departures and additions:

- L350: rows that the backup carries are not named in `unread` as well. `unread` means "the backup does not hold this", and a replace puts these rows into a vault, so refusing it would be untrue. A row is carried when it validates and its character has a vault that is there and is not archived, or when it is shared; without an open mount index nothing is carried. Every other unproven row is named by title, up to 20.
- L351: the finished step says that some data may still be here, not that some was left. The same list of warnings holds "a built-in store could not be made", where everything was deleted.
- L352: a restore as new data and a `.qtap` import give a vault's characters new ids, and its mirrors still named the old ones. The reader would no longer have taken them, so both ways in now put the new id into the file (`readdressCommonplaceFile`; `planCommonplaceReaddress` for the restore). An archived character's vault is left as it is.
- L352: rounds for one vault run one at a time, or two subjects of one name written at once could both find its path free. A later round waits and is not dropped. `mirrorFiles` holds the loop now, so the replace-order allowance names it.
- L352: a file whose subject has no character row is nobody's to the writer (`subjectIsGone` over `characters.findExistingIds`). Without that, a character deleted and brought back under a new id got `<Name> (<id>).md` beside the dead one's file. A failed lookup is not "gone": nothing is written, and the file counts as failed.
- L352: the one-time pass is due once more, under `commonplace_mirrors_rewritten_v2`. Before this row, an import or a restore as new data left the old ids in the mirrors, and the reader would have ignored those files with nothing to repair them. The pass also gives two subjects that already shared a file one each. A backup that carries only the `_v1` marker of 5.0 makes the pass due after a restore. `_v2` takes the place of `_v1` in the settings registry; an old `_v1` row stays and is not read.
- L352: a file that names nobody is written over, as before, but is not read. When all three names a subject may have are another's, the file is counted as failed and nothing is written.

What it does not do:

- The pass goes by the digests saved here. A mirror that came without them (a `.qtap` import without memories, before 5.1) and names an id nobody has is left, and is not read.
- A `.qtap` file made by an earlier version can still carry a mirror that names an id nobody has. The import cannot know whose it is; the file is not read until its subject's digests next change, which writes over it.
- Copies imported before 5.1 beside their originals have mirrors that name the originals, who still exist. The pass gives each copy a file of its own, and the old one stays in the copy's vault. The file of a subject who was deleted, or renamed, also stays when nobody takes the path, as before.

For S11.P27: `archiveBundles` is now the number deleted when the bundles go too, not the number found, so a run in which none could be deleted answers 0 with a warning.

### S11.P2 — A chat delete is one transaction (2026-12-28)

**Landed.** `ChatsRepository.delete` removes the row, the messages, the annotations, the open-document rows and the waiting jobs in one `runAtomicallyOnMainDb` (`deleteChatRows`; the jobs by `deleteWaitingJobsOfChat`, `background-jobs.repository.ts`). A delete that is refused throws and leaves the chat whole. The shells, a console conversation's attachments and the vault summaries come after the commit. `cancelHeldAvatarRefreshes` is gone. L200, L211 and the `chat_documents` candidate of §4 each failed in `chat-delete-whole.integration.test.ts` before the fix. Nothing was struck.

**Departures.**

- Paused jobs go too. A paused job of a deleted chat could only be resumed to fail.
- The Brahma and Calliope delete routes discarded the attachments themselves, before the delete, to count them in their answer. They now read the ids first (`readConsoleAttachmentIds`), delete the chat with the new option `discardAttachments: false`, and discard after it (`deleteConsoleAttachments`). `deleteConsoleAttachmentsForChat` is gone. P18 removes the option with the other two.
- The overwrite import no longer deletes the open-document rows itself, because the chat's delete does. `conversationAnnotations.deleteAllForChat` had no caller left and is gone. `chatDocuments.deleteByChatId` has none either, but the job child's overlay knows it by name, so it stays. The work-around in S7.P33's `chat-deleted-while-filling.integration.test.ts` is gone too: a chat's delete is all it needs.
- The statuses come from `lib/schemas/job-status-sets.ts` (S4.P5): `UNFINISHED` without `RUNNING`.
- The delete publishes `jobs` and `chatDocuments` hints when such rows went.

**What the removal does to other work.** An overwrite import deletes the chat under its own id, so the waiting jobs of the replaced chat go with it, and come back if the import is rolled back. This includes a memory extraction still waiting for lines that the import brings back. A garment's picture queued from a chat goes with that chat, though the garment stays; it can be drawn from the wardrobe.

**Left.** Lines and open-document rows left by earlier deletes are P25's. A job already running goes on until S4.P14.

### S11.P1 — A character delete takes only its own pictures (2026-12-30)

L199 (#1310) and L207 (#1311) were reproduced and are fixed. L198 (#1309) was fixed before this phase by pull request 1357 and its follow-up; its cases pass without this change and are kept. This phase is built on that code: the order (chats, memories, the character, pictures last), the count of chats really deleted, the preview without the hydrated character, `characters.findForDelete` and `chats.findShownPictures` are from there.

Landed: `findPicturesOnlyIn` and `picturesStillOnlyIn` (`lib/files/files-of-deleted-chats.ts`), asked by the preview and the delete alike. The two older lookups are gone. Suites on a real instance: `cascade-delete-own-pictures.integration.test.ts`, and `cascade-delete-pictures.integration.test.ts` as extended.

Departures from §5.4, and additions:

- **The place is a second witness of "made here"** (rule 4). An upload whose bytes are already stored, and a `.qtap` import, file the chat on a file that was here before, so the subject alone would let the option take a Library picture. A composer upload counts only directly in `chat/` of Quilltap Uploads, and a generated picture only in Lantern Backgrounds or the character's vault. The cost: one that was moved, imported or restored elsewhere is kept.
- **A portrait goes only from where Quilltap stores one in the character's own vault** (`images/avatar.webp` and `images/history/`), not from Quilltap Uploads, which is the Library: one that was chosen there is the person's file. The cost: a portrait uploaded while a character was being created is stored there and is kept. Portraits are held to rule 4's second half too, and need no meta: a starter's or an imported card's portrait has none.
- **An uploaded picture that is filed for another character stays.** A generated one may name other characters, who are in it.
- **Candidates are the pictures filed for the chats and the portraits.** Those that only a line names can never go under rule 4, so no transcript is loaded.
- **No strict scope.** Every read throws by itself. `docMountLinkMeta.findLinkIdsFiledFor` and `characters.findIdsAmong` are new for that.
- **Damage casts less doubt.** A chat's damaged portraits and a project's damaged `properties.json` count for the ids in their text, and an odd entry in a character's list of avatars counts for every id in it. A character's list that does not parse still turns the option off, as §8 says, and so does a project with no settings to be found (no store, or no `properties.json`): there is no text to look in. When no picture is in question neither is asked.
- **A delete that asks for the pictures when they cannot be checked is refused** with a `409`, and nothing is deleted. When the second check fails, the character is gone, and the answer counts the kept pictures and gives the reason.
- **A picture that is moved after the check stays**: `deleteStoredFile` takes `onlyAt`.
- Reset Built-in Characters goes on when a built-in is already gone.

- **The operator's profile picture protects a picture** (a rule §5.4 lacks). The profile is asked by the rule and by the delete door, which now refuses such a file for every delete, names the use, and clears the profile when the person goes ahead. How an address names a picture is the chat gallery's rule, moved to `lib/files/picture-references.ts` and shared; it now also reads an address with a pair of parentheses or an escaped character in the file name. It reads brackets in the alt text and an address in angle brackets as well.
- **The text of other chats' lines does not protect a picture** (the owner's ruling, 2027-01-01). The phase first added that rule; it was taken out, with the queries and the reader it needed. Only attachments count as a line's use of a picture, as §5.4 has it.
- A generated picture in the vault counts as made in its chat only where portraits are stored.

Left:

- A backdrop, chat portrait or project background that is set while a batch of up to 25 pictures is being deleted, after that batch was checked, is not seen; an attachment, a portrait of a character or the profile picture that takes one up in that time is, by the door.
- (#1478) A document in a store that only mentions a picture by its address does not protect it. No repository read asks the text of every document at once.
- An open Profile view beside the Library goes on showing a deleted profile picture until its tab is activated: no realtime topic covers the profile.
- (#1476) The same bytes uploaded again by hand are answered with the chat's own link (`createFile`, `lib/images.ts`), so an untagged, unused upload by hand goes with the chat. A test records this.
- (#1476) Another chat's composer that uploads the same bytes after the batch check and before the delete: the door does not read the subjects again.
- (#1477) A delete that stops after the chats have gone leaves their pictures filed for chats that nothing knows, and no later delete takes them.
- (#1477) More can go than the dialog showed, when a picture or a chat was added after the preview.
- The door reads every line and every character once for each picture; that is S13.P4's.
- The nightly removal of a quiet chat's generated pictures (`collapse-stale-chat-assets`) is S11.P11's.

### S11.P8 — A store overwrite swaps at the end (2026-12-31)

L205 was reproduced and is fixed: with the second document's write failing, an overwriting import left the store without that document and without anything it had held. Two halves of the phase text passed before the change and are kept as guards: (c) for a conversion that held the store from the start (S14.P9 had done that), and in (b) that link meta and project links name the new content.

Landed as §5.5 has it: `swapStoreContents` (`lib/mount-index/swap-store.ts`), and the overwrite's new shape in `lib/import/quilltap-import/store-overwrites.ts`, which `importDocumentStores` asks. `emptyStore` is deleted, and the importer is off the list in `replace-order.test.ts`. S14.P9's suite passes unedited. The swap writes the settings through `writeSettingsUnlessConverting`, the body of `updateSettingsUnlessConverting` taken out of the class so that it can join a unit of work.

Departures and additions:

- **The swap also refuses a store that was changed while the new contents were built.** §5.5 does not speak of it. The old order kept a document that somebody wrote after the emptying; a swap would have dropped it without a word. `readStoreToOverwrite` takes a mark of the files (place, bytes, caption), the folders and the settings before the build, and the swap compares it in its transaction. What Quilltap derives in the background (chunks, extracted text) does not count; a caption it writes by itself does.
- **The built store is switched off and marked `converting`**, so that nobody can use it. It is on a list, `store_builds_v1` in `instance_settings`, from before it is made, and the start-up phase `settle-interrupted-store-work` removes what is left on it. No schema change.
- **A store that the file lists twice is built once.** Quilltap's own export writes such a file for two characters with one vault. The later list wins at a path that both hold and in the settings, as when both were written into the store itself. What is stored once is counted once. When the store cannot be read again at a later list, its build is dropped and it is left alone (`StoreOverwrites.leave`, and `mayBeSwapped` before the swap).
- **A build that cannot begin leaves the store alone** as one that fails later does, and the character keeps its old vault. When the store was deleted during the import, nothing is pointed at it, and the character keeps the vault it was made with.
- The swap takes away project and group links that somebody gave the store while it was built. Both tables are in the mount-index database, so it does it in its transaction.
- A damaged record is told in plain words; Node's and SQLite's are in the log.
- The folders of a build are made with `ensureFolderPath` and not with the repository's `create`, so that a file that lists a folder twice, or after one inside it, is not refused for good.
- The conversion of a file's older `.svg` uploads into documents runs after the swap, because its door refuses a store marked as converting. One that fails is a warning, as before, and the upload stays.
- **A vault that was left alone keeps the pictures its garments name.** `importWardrobeItemImages` would have cleared them, since the file's pictures had not landed. The new `idMaps.storesLeftAlone` tells it, also for a store that a conversion holds, where the fault was there before.
- The store's counts are recounted after a swap. They used to be those of the old content until the next scan.
- The store's watcher is not refreshed: contents are swapped only between database stores, which have none.

Measured on a store of 5,000 documents with 15,000 chunks, overwritten by a file of 5,000: the import takes 2.9 seconds, and the swap holds the thread for 0.5 of them. The removal of the old files is 0.43 of that, and was one transaction before as well.

Left:

- A failed overwrite of a character's vault does not undo the overwrite of the character's own row, which came before. The character points at its old vault, and the warning names it.
- (#1489) A vault that is left alone can still cost the character its portrait: when the character was overwritten from the same file once before, its links have new ids, the file's character names a `defaultImageId` that is no link here, and reconciliation clears it with a warning. Avatar overrides go the same way.
- When the server stops while a vault is built, the old vault is whole, but the character points at the new vault it was made with until the file is imported again.
- A change to a file's tags, details, policy flags or hard-link grouping while the new contents are built is lost at the swap without a word.
- Overwriting Quilltap Uploads or Lantern Backgrounds still leaves chats naming link ids that are gone, as before.
- A stored document or upload whose bytes no longer match its recorded hash is not healed by an overwrite any more: the build finds the old row by its hash and uses it. Emptying the store first deleted the row, when no other store shared it. A repair has to read back the stored bytes of every file, or change `findContentRow`, which every writer shares.
- The bypass that opens the start-up gate after 30 seconds could let an import begin while the start still removes left builds. The swap of a build that was removed throws and rolls back, and the store stays as it was.
- A full backup made while an import builds a store carries the built store. A Replace restore brings the list with it, and the next start removes the store; an Import as New Data restore does not, and the store stays, switched off, until somebody deletes it.
- The mark `converting` stands in for the lease of S9.P7 to S9.P12, which also move the swap behind the index writer.
- `docMountFolders.deleteByMountPointId` has no caller outside the tests now.

### S11.P9 — Items: the file first, then what names it (2026-12-31)

L214 and L215 were reproduced on real stores and are fixed, and so is #1525. Both candidates of §4 were proved by a failing test, and both conditional parts are built.

Landed as the phase has it. The rule and its details are in `docs/developer/rules/item-families.md` ("An item's file goes first, and what names it only after"), and `item-file-first.test.ts` holds it. S9.P32's asking (`assertDeletable`) stays, before everything.

Departures and additions:

- **The Wardrobe writes its outfits before the file goes; the other three families after.** A kit loses a member by that write. An outfit loses nothing: a piece named by its title is then named by its id. After the file had gone, a failure would leave a title that names nothing, and a garment that only moved would be lost to its outfit.
- **A forced archetype delete bakes first and undoes the bake when the archetype stays** (§8). The phase first had the archetype go before the bakes, and a first version put it back when one failed. That lost an edit made to the archetype meanwhile, and a stop in between lost the inherited text.
- **An item whose id another file in the store carries is neither deleted nor moved** (the owner's decision, §8). The Wardrobe's sweep skipped a garment's own file when a copy of any garment had the same file name, and answered success. With that cured, the copy would have been read as the item once the item's own file had gone. The skip also renamed a garment's file (`A/Coat-1.md`) at each write to its wardrobe while such a copy was there, and left the old one; that is cured, for all four families.
- **Deletes of one object run one at a time.** While its instances are baked an archetype has none, so a second delete needed no `force` and removed the archetype as the first linked the instances again: they had neither the link nor the text. The undo also looks for the archetype again after it, and bakes again from the text kept when it has gone.
- **A take-back that fails is told with the refusal that caused it**, and the pictures of what did go are dropped.
- **The transfer candidate is wider than §4 says.** The record already landed with its copied pictures. What was lost was any edit made at the source while the move ran. The source's `delete` now takes a guard, which refuses an item that was edited or taken. `refuseLostRace`, which put items back after a lost race, is gone, because nothing is removed any more in that case.
- `findChatIdsCarryingInventoryId` loses its fallback with the other two: `inventory_archive` had the same fault through it. A give goes on when the drop after it fails, and logs it.
- A kit or an outfit that cannot be saved once the item's file is gone does not make the delete a failure.

A delete in a wardrobe of 400 takes as long as before.

Left:

- A stop between the bakes and the archetype's delete leaves its instances detached, with every detail. An instance made from the archetype in that moment keeps a link to nothing, as before.
- A move made in a background job compares with what the job read. An edit made before the parent makes the job's writes is lost, as before.
- Nothing runs a failed clearing of worn slots or ledger rows again. The readers pass over an id that is in no tier.
- An item renamed or filed elsewhere whose old file could not be removed is answered as saved, with the old file left beside the new one. The same holds for a character's prompt or scenario that was deleted (`projectFolderEntry`, `lib/characters/vault/write.ts`): there the deleted one comes back.
- A file under an item folder that is deleted as a document (the Scriptorium, `doc_delete_file`, a store sync) clears nothing that names the item, as before.

### S11.P3 — A project or group is deleted whole (2027-01-01)

L202, L209, L216 and L217 were reproduced on a real instance and are fixed. Nothing was struck.

Landed as the phase has it: `deleteStoreOwner(kind, id)` (`lib/projects/delete-owner.ts`) is the one delete of both, and the two handlers only answer. One unit of work on the main database takes the row, the chats' pointer, and the history with its cursors and filings. The links, the memberships and the id on files follow. `deleteHistoryOfOwner` and `assertHistoryReadable` are gone.

Departures and additions:

- **The row is not read at all, only counted by its id.** `findByIdRaw` answers nothing for a row that does not validate, and the delete then said "not found". A damaged history row goes the same way.
- **What follows is counted strictly before the commit**: the history, the links, the memberships and the stores with files of the project. While one of them cannot be read, nothing changes.
- **A step that fails after the commit is logged and the answer is a success**, as §8 has it for P16. Nothing repeats it until P15 and P16.
- **The id on files comes off after the delete and no longer before it.** S9.P33 took it off twice, so that no settle in between could lose the debt. `deleteWithItsId` now reads the stores first, hands `remove` a function that writes the debt, and takes the id off afterwards. A project's delete writes the debt in its transaction, so it is owed from the moment the project is gone. Tags use the same function, so a tag whose row cannot be deleted keeps its files as well; its debt is written straight after the delete. When that one write fails, nothing is owed and the files keep the id of a tag that is gone; the log says so.
- **The test refuses the writing of the debt as well**, so a debt that is not written in the project's transaction fails it. `history-chokepoints.test.ts` now also sees a write through a transaction's `table(…)`, and lists `deleteStoreOwner`.
- `histories.deleteByOwner`, `historyFilings.deleteByHistoryId` and `historySweepCursors.deleteByHistoryId` had no caller left and are gone.
- **The transaction takes a turn on the connection**, so that it cannot land in a job's or an import's open transaction and be undone with it after the links have gone.
- The hints go out with the commit: `projects` and `chatLists` once each, where each chat sent its own before, and `histories`, which was not sent.

What P17 takes over: the two strict counts of the mount index become the plan, `deleteRows` the commit, and `follow` the after-steps.

Left:

- Rows that earlier deletes left behind are not cleaned up: store links of projects that are gone, and chats that name one.
- A link or a membership whose delete fails after the commit stays until P15 gives such a step a record. Its group or project is gone, so no screen lists it.
- A project or group with a broken store is still left out of the Projects page and of Aurora's list, and its page does not open (S1's §9 has this), so the delete is reached from a list that was loaded before, or by the API.
- A chat that is put into the project, a history that is started, or a store that is linked by a request that had looked the project up before the delete and writes after it, still names it. S7.P18 has the chat.
- No gate refuses a second caller of `projects.delete` or `groups.delete` yet: that is P16's `owner-delete-chokepoint.test.ts`.
- Left: #1660.

### S11.P7 — An archived character keeps its bundle (2027-01-01)

L204 was reproduced on a real instance and is fixed. Nothing was struck. The way in: `update` writes the row in the main database and then reads the vault in the mount index. When that read failed, the row named a bundle that the archive had just deleted.

Landed as the phase has it. `commitTombstone` (`lib/characters/archive-service.ts`) is the commit with its own `try`; the seats and the prune come after it, where nothing takes the bundle. `archive-keeps-its-bundle.integration.test.ts` fails the real reads.

Departures and additions:

- **The characters are asked who holds the bundle** (`characters.findArchiveHolder`) and the raw row is not read. It is the door that `characters.md` names for this question, it throws when it cannot tell, and it finds a holder whose row does not validate, which a strict raw read cannot answer for.
- When the characters cannot be read, the archive answers the update's error and not the second one. Nothing is pruned and no seat is parked, because nobody knows that the character is archived.
- A bundle whose sidecar could not be written is discarded by `writeArchiveBundle` itself. A test covers it now.
- `archive-service.test.ts` is on `fakeRepositories`, and its line in `architecture/repository-mocks.json` is gone.

Left:

- **The wake has the same fault the other way round** (reproduced, not fixed). When the vault cannot be read just after `rehydrateCharacter` clears `archivedAt`, the wake answers an error although the character is awake. Its seats stay absent and the row still names the bundle, and a second try answers "not archived". By reading, the same happens when the write that clears `archiveFileId` fails. No bundle is lost.
- An archive that ended because the characters could not be read, and whose commit stood, leaves the seats as they were. A second archive runs the prune only, as it did before for one cut off by a stop.
- S1.P29 left this phase the archive's validated read of the memories. A damaged memory stops an archive before anything is written, because the bundle would lack it. One that is damaged after the bundle was made is still passed over by the prune, and stays as a row.
- A bundle that was kept and that nobody holds stays in `files/` until a person deletes it.
- Left: #1670.

### S11.P4 — A deleted character leaves its groups and rosters (2027-01-01)

L206 and L213 were reproduced on a real instance and are fixed. Nothing was struck. Case (c) of the tests, a reset that keeps the memberships, passed before the change and is a guard: it fails without `keepReferences`.

Landed as the phase has it, in `executeCascadeDelete`. After the row, and each step on its own: the memberships (`groupCharacterMembers.deleteByCharacterId`), the rosters (`removeFromRosters`, `lib/projects/remove-from-rosters.ts`) and the partner fields of others (`characters.removePartnerFromAll`). The suite is `__tests__/integration/lib/character-delete.integration.test.ts`, which is new.

Departures and additions:

- **The memories are chosen by a raw, throwing read of their ids**, `memories.findStoredIdsByCharacterId`. The validated read, strict or not, leaves out a damaged row, which then stayed behind with no owner. All go through `retireMemories`. The archive's prune is as it was: it deletes only what the bundle carries.
- **They are read before the chats go as well**, so that nothing at all is deleted while they cannot be read.
- **The preview counts strictly too.** It said that there were no memories when they could not be counted. It is now a failure, and the dialog says that the preview did not load.
- **The partner fields are cleared by the columns in one transaction**, which takes a turn on the connection. Archived characters and rows that do not validate are reached, and `updatedAt` stays. A list of partners that is not a JSON list is left alone and logged.
- **A roster is looked for in the text of each `properties.json`**, so that a damaged project costs only itself. The change goes through `projects.update`.
- **The two pages that delete a character read the groups again**, because a group's card counts its members and no realtime topic covers the groups. This is a change under `web/`, which the phase did not flag.
- A chat that somebody else deleted meanwhile does not stop the delete, as before.
- **With `keepReferences`, memories that cannot be read or deleted do not stop the delete.** The reset deletes one built-in, then the other, and only then imports both. A stop at the second would leave the first one gone and its id lost, because a later reset finds the ids by the characters that are there. The memories that stay have their owner again after the import. The other ways in which a reset can lose a built-in are L208. P5 ends them all, with this exception, because it deletes nothing before the import.
- **A project on whose roster the character stands is read strictly** before the write, so that one that cannot be read is logged and not passed over. Ids are compared without regard to capitals, as the search compares them.

What P19 takes over: the read of the ids becomes the plan, and the three steps the after-steps. P5 removes `keepReferences`.

Left:

- A clean-up that fails after the row is not tried again until P19, and references that earlier deletes left behind are not cleaned up.
- The roster is read and then written whole, as its route does it, so a change of the same roster in that moment can be lost. S2.P13's door ends that.
- (#1477) A delete that stops at a chat leaves the pictures of the chats that went before it, and no later delete takes them. Before this phase such a delete went on and took them.
- A memory, a membership, a roster entry or a partner that is written for the character after its step has run still names it. P19 has the memories.
- Another window that shows a group goes on counting the character until it reads the group again.
- Plugin data, the wear ledger and the timelines still go before the row, each with a failure that is only logged. P19 moves them into the transaction.
- Left: #1676.

### S11.P11 — Superseded portraits of quiet chats (2027-01-02)

L212 and L358 were reproduced and are fixed. Nothing was struck. Of the cases the phase names, "an old line draws with it" passed before the change, because every portrait in a vault stayed; it guards the new rule. In "the newest per outfit" only the keeping half already held.

Landed: the rule in `collapse-stale-chat-assets.ts`, as `kindsOf` (what is ever a candidate), `skipReason` (each picture by itself) and `whatStillShows` (the pictures of all chats together, and each again just before it goes). `findPicturesShown` is taken out of S11.P1's `withoutThoseInUse` and shared. New reads: `avatarTimeline.findImagesNamed`, `chats.findAttachmentUsesInSlices`, `docMountLinkMeta.findFilingTimes`, and `isReusableAvatar` (`avatar-cache.ts`), which shares its order and filter with the cache's own lookup. Suites: `collapse-stale-chat-assets.test.ts`, now on `fakeRepositories`, and `superseded-pictures-of-quiet-chats.integration.test.ts` on a real instance.

What it does in practice: each portrait that the avatar job binds gets a timeline row, so most stay. One that goes has no such row, because it was bound before the timeline existed or its row was not written, and a newer one of the same outfit is there.

What a sweep costs: the messages are read only for pictures that nothing else keeps. So a sweep in which the timeline and the other checks keep every picture reads none, and any other reads them once, in slices of 2,000, however many chats there are. Each picture that goes costs a few short reads more. A picture that only a message of another chat keeps, or whose store refuses the delete, brings that one pass every day. Measured on a throwaway instance with 50 quiet chats, 100,000 messages and two worn portraits in each chat: 0.4 s with nothing to delete, and 1.0 s when 50 portraits went. On a busy machine the event loop was held for up to 48 ms at a time.

Departures and additions:

- **The place is asked together with the store, and with a mark.** `generated/` counts in the Lantern's store only, `images/history/`, directly, in a character's vault only, and `story-backgrounds/` and `character-avatars/` in a project's own store or for a file that was filed again. A backdrop must also have the name the Lantern has stored every backdrop under since 2.10 (`story_background_…`), which the link keeps through a move, and a portrait its key. So an image-tool picture that somebody moves among the backdrops stays.
- **A picture that is less than a day old stays.** A job stores its picture before the chat is pointed at it, and an import files what its chats are to show. The latest of three times decides: when the link was made, when the picture was, and when it was filed for the chat. A move changes none of them. A time that cannot be read counts as now.
- **The newest of an outfit is what the cache can hand out.** So the newest that no uncensored profile drew stays too, for a chat that may use no other, and the newest is asked for each character. A portrait with no outfit or no character recorded stays.
- **More readers than the phase lists protect a picture**: a project's background, the operator's profile picture, another chat's backdrop or portraits, and another chat that the picture is filed for, whose gallery lists it. A backdrop that was set by hand as a face counts as drawn by old lines.
- **A picture is asked for by its older ids as well**: the content's id, which some old lines hold, and the `files.id`s from before 4.17.
- **Everything is asked again just before a picture goes**, with its chat as it is then, and the messages stored since the pass. One that was moved, or whose chat is active again, stays. So does what stands in its place under the same link: an upload that replaced it, other content, or other details. In a folder on disk the file itself is read and compared, because the index may not know of a change yet.
- **How far the pass came is a rowid together with the message's id.** SQLite gives the last rowid out again when its message is deleted, and may number the rows afresh in a `VACUUM`. When the two no longer belong together, the messages are read from the first again. No column of `chat_messages` counts the writes, and the full-text index's own numbers cover only the messages it indexes.
- **What no chat decides is read before the walk.** A project with no settings to be found, or a character whose list of avatars is damaged, stops the sweep there, once. The summary of the sweep and of the maintenance pass counts the chats and pictures that were not done, a store that refused a delete included, and says why; one warning does too.
- **`isStale` throws when the messages cannot be read**, in the cache sweep too, which then passes that chat over. `filedFolderPaths` has a strict form. The walk over the chats is a `forEachRow`, for the cache sweep too.
- `help/keep-image-tools.md` said that a character's generated pictures are tidied up. D20 ends that.

Left:

- A project with no settings, or a character with a damaged list of avatars, stops this clean-up until it is mended, as it does a character's delete.
- What the text of a line shows does not protect a picture (the owner's ruling, 2027-01-01), nor does a document that names one by its address (#1478).
- In a project store that is a folder on disk, a use that is set while the file is being removed is not seen.
- A backdrop that lost its stored name stays for good.
- An import with Overwrite reuses an old link, with its old times, before its chat is replaced. A sweep in those moments could take the picture; the bundle still has the bytes.
- An import's reconcile rewrites the attachments of messages that the pass may already have read, so a use it puts there is not seen.
- A conversion or a disk sync resets the stored name to the file's current name. An image-tool picture that a person named `story_background_…` and put where backdrops are could then count as one.
- The list of a character's avatar rolls gets shorter: older takes of one outfit go with the quiet chat they were made for.
- The sweep still loads every chat whole; that is S13.P21's.
- Left: #1707.
