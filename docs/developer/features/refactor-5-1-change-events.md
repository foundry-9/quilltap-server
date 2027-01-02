# Refactor 5.1 — Derived copies follow every writer (S6)

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. S6.P26 has landed without L358: the owner ruled on it on 2026-12-28 (D20), and S11.P11 builds the rule (§9). Part of the 5.1 backend refactor. Makes every repository say which realtime topic its rows belong to, puts the refresh of every derived copy behind one typed change event, gives stored copies a stamp that says what they were made from, and gives process caches one way to be dropped in both processes. Closes 18 bugs. Index: [refactor-5-1.md](refactor-5-1.md). Runbook: [refactor-5-1-runbook.md](refactor-5-1-runbook.md).

Line numbers drift, so sites are named by file and symbol. Find each one by name before editing.

## 1. The problem

A **derived copy** is anything made from a record and kept beside it: search chunks, a summary, a compressed history, a cached list, an open window's view. Quilltap has more than twenty kinds. A copy is right today only where its refresh hangs on the write itself: the full-text triggers, `publishRealtime` inside `ChatDocumentsRepository`, `invalidateMountPoint` inside the chunk and link repositories, thumbnails keyed by content hash. Wherever a caller must remember the refresh, some caller has forgotten.

Two foundations are missing.

1. **Nothing below the callers says "these lines changed" or "this record changed".** Each route or service carries its own list of refreshes, and the lists differ.
2. **No stored copy says which version of its source it was made from.** A reconcile can find a missing copy but not a stale one.

### 1.1 Counts

| Fact | Count | How counted |
|---|---|---|
| `publishRealtime(` calls in `lib/` and `server/` | 105: 14 in repositories, 18 in routes, 73 in other `lib/` files | `ggrep -rnE "publishRealtime\(" lib server --include=*.ts`, without `__tests__` and `lib/realtime/bus.ts` |
| Of the 18 in routes | 16 in character and chat routes, 2 in `system/jobs/[id]` | the same list |
| Repository files that publish | 11 of the 75 files in `lib/database/repositories/`, which hold 57 `*.repository.ts` files | `ggrep -l`, `ls` |
| Write calls in the repository files that go to a collection or to SQL | 172, of which 5 are the base class's own | a script that strips comments and counts `insertOne`, `updateOne`, `updateMany`, `deleteOne`, `deleteMany`, and `INSERT`, `UPDATE`, `DELETE` statements |
| `queryKeys` namespaces in `lib/query/keys.ts` | 45; 22 are named nowhere in `lib/realtime/topic-map.ts` | a script over the two files |
| Realtime topics | 22 | `REALTIME_TOPICS` |
| Places that queue a conversation render after a change to stored lines | 7: `messages/[id]` (3), `chats/[id]/messages/[messageId]` (2), `actions/bulk.ts`, `regenerate-swipe.service.ts`; Search & Replace has an eighth of its own | `ggrep "triggerConversationRender("` |
| Places that withdraw the running summary after a change to stored lines | 5: `messages/[id]` (3), `actions/bulk.ts`, `regenerate-swipe.service.ts` | `ggrep "invalidateContextSummaryIfMessageCovered("` |
| Places that withdraw the stored compression after a change to stored lines | 0 | `ggrep "invalidateCompressionCache("`: one caller, the full-context bypass in `pre-compute.service.ts` |
| Caches the job child can be told to drop | 2 (`vectorStore`, `mountPoint`) | `ParentInvalidateMessage` in `lib/background-jobs/ipc-types.ts` |
| Writers that file a message as a subject of a picture's link by hand | 4 | `ggrep "addSubject("` with a message id |

`refetchOnWindowFocus` is false (`lib/query/query-client.ts`), so a window that receives no hint stays wrong until its page is opened again or the socket reconnects.

### 1.2 Filed issues this explains

All are closed, each fixed at the reported site.

- **An open window not told:** #786, #866, #874, #927, #1040, #1064, #1098, #1153.
- **A copy of a chat's lines not refreshed:** #918, #954, #1015, #1018, #1078, #1093.
- **The job child's cache not dropped:** #910, #1012.
- **A vector for text that has since changed:** #907, #1076.
- **An "in use" question answered from the wrong place:** #886, #889.

## 2. Goal

- A repository cannot be written without saying which topic its rows belong to. The base class publishes. No route publishes.
- A change to a chat's lines, a chat's row, a character, a store file or a memory is one typed event, sent once, after the write has committed.
- One table names every copy and every event, and says for each pair what is refreshed or why nothing is. A missing answer does not compile.
- A stored copy carries a stamp of its source, or is checked against a digest where it is read, or is not stored.
- A cache of database facts is dropped by one function, in both processes.
- Which messages use a file is read from the messages.

## 3. Non-goals

| Not here | Owner |
|---|---|
| The transaction door and the unit of work. This spec needs one hook from it, "run after commit" | S3.P4, S3.P10 |
| Patch-only updates, `mutate`, `updateIf`. This spec's announcement sits inside them | S2.P4, S2.P5 |
| Which process a job runs in; deleting the child's document writes and their replay rules; moving memory writes out of the child; making the child's memory index read-only | S4.P17 to S4.P25 |
| The dedupe key of the render job: a full re-embed is lost when a plain render is waiting | S4.P1 |
| The operations that change a line, seat a character or replay a transcript, and the turn's own bookkeeping | S7 |
| The date and the transcript counter of an imported or replaced chat; queuing a render for an imported chat | S14.P3, then the replay door (S7.P11, S7.P12). S6.P18 turns that render into an event |
| What a change to a line does to the memories made from it | S7.P14 |
| Deletes and what they may take: `findPicturesOnlyIn`, which replaces `findExclusiveImagesForChats` and `findExclusiveImagesForCharacter` | S11.P1 |
| The strict lookup of the characters that use a picture | S1.P2 |
| `findAttachmentIdsInChats`, and deleting stored files in batches | S13.P4 |
| The single index writer for document stores. It sends this spec's `store.file` event | S9.P10 to S9.P12 |
| What has to be put right after a restore or an import (`afterDataReplaced`) | S15.P17 |
| Folder-tree and listing reads made cheaper; a transcript read with no text | S13.P16, S13.P22 |
| Conflicts between two windows saving one field | S5.P22 to S5.P25 |
| Unfiltered `findAll` listings | S13.P20, S13.P21, S13.P28 |

Also left out:

- **A general event bus for plugins.** Events are internal.
- **Moving every `publishRealtime` call.** State held in memory (runs, holds, agent runs, the activity mirror) publishes from the module that holds it. That is the right place and it stays.
- **Following an open document when its file moves.** `ChatDocumentsRepository` already publishes; following by link is S9.P20.

## 4. Known state

### 4.1 Items

"Traced" means the fault was followed through the code by two readers. Nothing was run.

| Id | Severity | Title | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L096 | medium | A character's or project's own file edited as a document does not refresh its open page | `lib/mount-index/realtime.ts` `publishMountChange`; `lib/mount-index/db-store-events.ts` | traced | S6.P14 |
| L097 | medium | The stored history compression keeps the old words after a line is edited, regenerated, re-attributed or deleted | `lib/services/chat-message/compression-cache.service.ts` `isCacheValid` | traced | S6.P4 (#1686) |
| L098 | medium | Editing a character's personality, prompt or other identity field does not reach chats already under way | `server/routes/v1/characters/[id]/handlers/put.ts` `handleUpdateCharacter`; `lib/services/system-prompt-compiler/compiler.ts` `getCompiledIdentityStack` | traced | S6.P5 (#1679) |
| L099 | medium | In an autonomous room, a deleted or edited memory stays in the Memory Anchors | `lib/memory/recall/archive.ts` `invalidateFrozenArchive` | traced | S6.P6 (#1662) |
| L100 (#1626) | medium | A memory edited while it is being re-embedded can end up with the old text's search vector | `lib/memory/admission/apply.ts` `reembedRow` | traced | S6.P1 |
| L101 | medium | Adding a character the operator plays leaves the other characters' cached prompts with the old `{{user}}` | `server/routes/v1/chats/[id]/actions/participants.ts` `handleAddParticipantAction`; `lib/chat/opening/arrival.ts` | struck: its test passed before the change (a seat the operator plays already dropped every stored stack) | S6.P5 |
| L102 (#1646) | medium | A new Built-in embedding profile saved as default clears help vectors and fails every embedding job | `lib/profiles/routes/descriptors.ts` `reembedForNewDefault` | traced; see note 1 | S6.P2 |
| L103 | medium | A replace restore can leave another open window with an empty character list | `lib/backup/restore/restore.ts` `restore` | traced | S6.P7 (#1674) |
| L104 | low | A retitled chat keeps its old title in the characters' vault summaries, which recall quotes, until a restart or the next summary | `lib/startup/sync-conversation-summary-titles.ts` `syncConversationSummaryTitles` | traced | S6.P21 |
| L105 | low | Per-chat settings, pause and participant changes made in one window do not reach another | `lib/database/repositories/chats.repository.ts` `update` | traced | S6.P11 |
| L106 | low | Renaming a character leaves the old name in finished chats' search text and vectors | `server/routes/v1/characters/[id]/handlers/put.ts`; `lib/scriptorium/render-chat.ts` | traced | S6.P20 |
| L107 | low | Group changes never reach another open window | `lib/realtime/topic-map.ts` `queryKeysForTopic` | traced | S6.P9 |
| L108 | low | An Atlas, Wardrobe, Inventory or Disguises file changed as a document does not refresh its browser or the chat's chips | `lib/mount-index/db-store-events.ts` | traced; see note 2 | S6.P14 |
| L109 | low | After lines are deleted from a chat judged safe, new lines are not classified until the old count is passed | `lib/background-jobs/handlers/chat-danger-classification.ts` `handleChatDangerClassification`; `lib/background-jobs/scheduled-danger-scan.ts` | traced | S6.P17 |
| L110 (#1215) | low | Deleting a Library file that is attached to a chat does not say it is in use | `lib/files/get-file-associations.ts` `getFileAssociations` | traced | S6.P3 |
| L111 | low | Lines said while the danger classifier runs count as already classified | `lib/background-jobs/handlers/chat-danger-classification.ts` (the re-read of `messageCount` after the model call) | traced | S6.P17 |
| L112 | low | A portrait set from the avatar rolls, or a character changed by Search & Replace, does not reach other windows | `lib/photos/avatar-rolls-service.ts` `setAvatarRollAsPortrait`; `lib/search-replace/global/characters.ts` | traced | S6.P10 |
| L113 | low | Uninstalling a theme is not announced to other windows | `server/routes/v1/themes/[themeId]/route.ts` `handleUninstall` | traced | S6.P7 (#1675) |

Note 1. The jobs of L102 do not fail. `handleEmbeddingGenerate` returns quietly for a Built-in profile that has no vocabulary, so each job completes having done nothing. Search stays cold until something else asks for a fit.

Note 2. For L108, the Atlas, Inventory and Wardrobe dialogs read again when their own tab is brought back. What stays old is a browser in view: a second window or a split pane. The Disguises library has no such re-read.

### 4.2 Further candidates, not verified

These came up in reading and were not checked by a second reader. A phase that touches the site looks at each and either writes the failing test or drops it.

| Candidate | Site | Status | Where it is looked at |
|---|---|---|---|
| Deleting a stored file appends a note to each message that held it, with no render and no summary check | `lib/files/dissociate-stored-file.ts` `dissociateStoredFile` | unverified | S6.P18 closes it by construction |
| A withdrawal of the running summary that fails is logged and answered as "not covered" | `lib/chat/context-summary.ts` `invalidateContextSummaryIfMessageCovered` | unverified | S6.P18, S6.P19 |
| Search & Replace on messages without "Running summaries" ticked leaves the old words in a summary, and does not say so | `lib/search-replace/global/messages.ts` | unverified as a fault; the behaviour is chosen | S6.P22 |
| An edit leaves the offsets that place a reply's thinking pointing into the old text | `lib/schemas/chat.types.ts` `reasoningSegments` | unverified; display clamps them | S6.P18 checks it; if it is real, an issue is filed |
| `invalidateAllFrozenArchives` and `clearModelCatalogCache` have no callers | `lib/memory/recall/archive.ts`; the model catalogue cache | unverified | S6.P15 removes the first |
| A chunk made only of whispers never gets a vector, so opening the chat queues the same embedding jobs again | `lib/scriptorium/cold-chunk-reembed.ts` | unverified; a render no longer stores such a chunk, so only old rows are in question | S6.P19 |
| A failed job in the child leaves the child's memory index with vectors that never committed | `lib/memory/index-store/memory-index.ts` | known | S4.P22, which makes the child's index read-only |

## 5. Design

### 5.1 A repository declares its topic

`lib/database/repositories/realtime-declaration.ts` (data):

```ts
export type RealtimeDeclaration<T> =
  | {
      topic: RealtimeTopic
      /** 'collection' sends no id; 'row' sends the row's id; a function reads another id from the row. */
      scope: 'collection' | 'row' | ((row: Partial<T>) => string | undefined)
      /** Columns whose change alone tells nobody anything (a usage counter, a vector). */
      quiet?: readonly (keyof T & string)[]
    }
  | { topic: null; reason: string }
```

`AbstractBaseRepository` gains two members:

```ts
protected abstract readonly realtime: RealtimeDeclaration<T>
protected announce(change: 'created' | 'updated' | 'deleted' | 'many', row?: Partial<T>, fields?: readonly string[]): void
```

- `_create`, `_update`, `_delete`, `updateMany` and `deleteMany` call `announce` after the write has succeeded. So do S2's `mutate`, `mutateJson` and `updateIf`, and S3's `createSync`, `updateSync` and `deleteSync`.
- `created`, `deleted` and `many` send the bare topic for `scope: 'collection'` and `scope: 'row'`: a list or a picker changed. A function scope sends its id when the row gives one. `updated` sends the scoped hint.
- An update whose patch names only `quiet` columns sends nothing.
- `announce` calls `publishRealtime` through the after-commit hook of §5.4 from S6.P13 on, and directly before that.
- `announceTables(tables)` is the same for a statement that no repository runs. It takes table names, finds each declaration, and sends its topic without an id. `clearReferencesTo` (S11.P14) calls it for each table it changed, and `deleteEntity` (S11.P16 to S11.P19) for the rows it deletes in its commit.
- A repository that writes a column outside the base methods calls `announce` itself.
- A repository that does not extend the base (`HeldMailRepository`, `WardrobeRepository`, `DocMountBlobsRepository`, `DocMountLinkMetaRepository`, `DocMountLinkAliasesRepository` and the three timelines) carries the same `realtime` property. The gate reads it.

Store-backed repositories (`AbstractStoreBackedRepository`: characters, projects, groups) announce from their public `create`, `update` and `delete`, not from the slim row write beneath, because the store files are written after the row. The base suppresses the inner announcement with a protected flag set by the store-backed class.

**What each repository declares.**

| Topic | Repositories |
|---|---|
| `characters`, row | characters |
| `projects` | projects (row); projectDocMountLinks (by project id) |
| `groups` (new) | groups (row); groupCharacterMembers and groupDocMountLinks (by group id) |
| `tags` (new), `promptTemplates` (new), `roleplayTemplates` (new), `plugins` (new), `userProfile` (new), all collection | tags; prompt templates; roleplay templates; plugin configs; users |
| `chats`, by chat id | chat informs, conversation annotations, the avatar, outfit and disguise timelines |
| `chatLists`, `chatSettings` (new), `chats` | chats: see §5.3 |
| `chatDocuments`, by chat id | chat documents |
| `histories` | histories, history filings, history sweep cursors, chat scene closes |
| `storytellerRounds`, by chat id | storyteller rounds |
| `memories`, by chat id | memories; quiet: `embedding`, `tier`, `lastAccessedAt` and the reinforcement counters |
| `profiles` | connection, image and embedding profiles; quiet: the usage counters. API keys keep their own `apiKeys` announcement |
| `settings` | text replacement rules |
| `wardrobe` | wardrobe wear |
| `jobs` | background jobs |
| `mountPoints`, by store id | mount points, files, links, folders, documents, blobs |
| none, "the store file it writes announces itself" | wardrobe (store files), mount chunks, link meta, link aliases |
| none, "read only by a process, never by a page" | held mail, memory extraction cursors, TF-IDF vocabulary, character plugin data, embedding status, conversation chunks |
| none, "changes only with an upgrade" | help docs, help doc chunks |
| none, "written with every model call; the card that shows it re-reads with the turn" | LLM logs, log entries |
| none, "filled by the read of the window that asks" | provider models |
| none, "has a socket of its own" | terminal sessions |
| none, "counted with every model call; a page shows the totals on the chat row" | autonomous run usage (S12.P8) |

**A table added later.** The property is abstract, so a new repository does not compile without its answer. A phase that adds a table after S6.P8 declares it in that phase. S11.P15's `pending_operations` is `null`, "read only by a process". S9's store status takes `mountPoints` with the store's id. Its album records and link groups are `null`, because they are written with a link and the link's write announces the store. Its quarantine table has no repository, so it has nothing to declare.

### 5.2 Every query namespace has an answer

`lib/realtime/topic-map.ts` gains a total record:

```ts
export const NAMESPACE_TOPICS: Record<keyof typeof queryKeys, readonly RealtimeTopic[] | { none: string }>
```

A new namespace does not compile until it is answered. The 22 that have no answer today are settled like this:

| Namespace | Answer |
|---|---|
| groups, tags, promptTemplates, roleplayTemplates, plugins, userProfile | the new topic of the same name |
| scenarios | a new topic `scenarios`, sent by the store-file event for a path under `Scenarios/` |
| photos, files, images, mailbox | `mountPoints`: they list what a store holds |
| casting, home | `characters`, `projects`, `chatLists` |
| tools | `plugins`, `settings`, `chatSettings` |
| scenarioBuilder, providers, dynamicBackgrounds | `profiles`, `apiKeys`, and `settings` for the last |
| helpChat | `chatLists` |
| llmLogs, providerModels, helpDocs, uiSearch | none, with the reason |

`ALL_REALTIME_PREFIXES` is derived from the record, so a reconnect re-reads everything a topic can reach.

**A topic `all`.** After a restore, an import or Delete All Data, hints sent row by row describe a half-made state. `publishRealtime('all')` says "read everything again". `queryKeysForTopic('all')` returns `ALL_REALTIME_PREFIXES`, and `RealtimeService.onTopic` (web) runs its handler on it, as it already does on a reconnect. `restore`, `deleteAllUserData` and `executeImport` send it in a `finally`, so a run that stops halfway sends it too. It is their last act. Once S11.P22 has put a restore and a wipe in an exclusive scope, it is sent when that scope ends, because a window that reads inside it is refused.

### 5.3 The chat row

`chats.update` serves about 110 columns, and "changed" means different things for them. `lib/database/repositories/chat-field-audience.ts` (data) holds the one table over the chat's columns:

```ts
export interface ChatColumnRule {
  /** Who is told when it changes. */
  audience: 'lists' | 'settings' | 'quiet'
  /** The group whose named methods write it; null while none does. */
  owner: ChatColumnGroup | null
  /** Whether the ordinary `update` may write it. */
  update: 'allowed' | 'refused'
}
export const CHAT_COLUMNS: Record<keyof ChatMetadata, ChatColumnRule>
```

S6.P11 begins the table and answers `audience` for every column. Every column starts with no owner and `allowed`. S2.P21 enters the five columns it closes, and S7.P16 to S7.P19 and S7.P31 the rest, group by group. S7's list of owned columns is derived from here, and S2's structured-columns gate reads it. There is no second list.

A named method on the chat row announces by the same audiences as `update`, whichever spec adds it.

The audiences:

- `lists`: `title`, `projectId`, `tags`, `storyBackgroundImageId`. Sends `chatLists`, and the `projects` row hint as today.
- `settings`: what a person or a tool sets and the chat GET shows (`handlers/get.ts`): participants, pause, turn mode, turn queue, impersonation, templates, profiles, tool switches, scenario, the Concierge's state, avatars, outfit, layout. Sends `chatSettings` with the chat id.
- `quiet`: counters, token totals, summary bookkeeping, `compressionCache`, `courierCheckpoints` and other machine state. The line that moves them already sends `chats`.

`title` and `projectId` also send `chatSettings`, because the open chat shows them.

A new column does not compile until it has all three answers.

**The open chat.** Today a `chats` hint re-reads the transcript only (`SalonChatData.refreshTranscript`), which is right for a hint sent on every line. `SalonChatData.connect` adds `onTopic('chatSettings', () => void this.fetchChat(), () => chatId)`. `fetchChat` already leaves out fields a write in this window is changing (`changing`).

`GET /api/v1/chats/[id]` takes an optional `knownVersion`. When it equals the stored `transcriptVersion`, the answer leaves out the projected messages and says `transcriptUnchanged: true`. So a settings hint does not send a long transcript again. The version is read before the projection, as `handleTranscript` does.

### 5.4 Change events

**The channel.** `lib/change-events/` (data):

- `events.ts`: the types.

```ts
export type ChangeEvent =
  | { kind: 'chat.lines'; chatId: string; messageIds: readonly string[]
      what: 'added' | 'rewritten' | 'removed' | 'replayed'; by?: 'search-replace' }
  | { kind: 'chat.title'; chatId: string; title: string }
  | { kind: 'character'; characterId: string; what: 'created' | 'changed' | 'deleted'
      fields: readonly CharacterField[] | 'unknown' }
  | { kind: 'store.file'; mountPointId: string; path: string; linkId?: string
      was?: { mountPointId: string; path: string }
      what: 'written' | 'deleted' | 'moved' }
  | { kind: 'memory'; characterId: string; what: 'edited' | 'removed' | 'reshaped' }
```

- `on-commit.ts`: `onCommit(fn)` runs `fn` now when no transaction is open in this chain of calls. Inside S3's `unitOfWork` it is `tx.afterCommit`; inside S3's `withAsyncTransaction` it waits for that one's commit, until S3.P18 deletes that door. A rollback drops it.
- `emit.ts`: `emitChange(event): void` and `settleChanges(): Promise<void>`. `emitChange` goes through `onCommit`, so it can be called in a synchronous unit of work. `settleChanges` waits for the `inline` refreshers that this chain's commits have started. The async repository methods that send an event await it before they return; a door that writes in a unit of work awaits it after the unit. In the job child `emitChange` does nothing: the parent replays the write and sends the event then.
- `fold.ts`: `foldChanges(work)`. Inside it, events with the same kind and subject become one, sent when `work` ends, done or failed. For `store.file` the subject is the link, or the path when there is no link. An import, a restore and a Search & Replace run in it.

**The refreshers.** `lib/derived/` (orchestration):

- `copies.ts`: the ids.

```ts
export type DerivedCopyId =
  | 'conversationChunks' | 'runningSummary' | 'historyCompression' | 'dangerVerdict'
  | 'summaryVaultTitles' | 'frozenArchive' | 'openWindows'
```

- `refreshers.ts`: the table, one row per event kind and one entry per copy.

```ts
type Answer<E> = { refresh: (event: E) => Promise<void>; when: 'inline' | 'after' } | { none: string }
export const REFRESHERS: { [K in ChangeEvent['kind']]: Record<DerivedCopyId, Answer<EventOf<K>>> }
```

- `run.ts`: runs the row for an event. A refresher that throws is logged with the event and the copy; it never fails the write that caused it. The stamp (§5.5) is what finds a copy whose refresh was lost.
- `as-copy.ts`: `writeAsCopy(copy, work)`. While `work` runs, events it causes carry `cause: copy`, and the runner skips that copy. A fold deletes the Librarian's old summary line; without this it would withdraw the summary it is writing, or wait for the lock it holds (`summaryWriteLock`). A fold made in the job child stores its result through a host call (`storeFoldedSummaryOnHost`), so the mark is set in the server process, where the event is sent.

`lib/database` may not import orchestration (`architecture/layers.json`), so a start-up phase `register-derived-refreshers`, before `schedulers-and-watchers`, registers a loader (`() => import('@/lib/derived/run')`) with the channel. A loader, not the function, so a saved change reaches the development server. With nothing registered (a unit test, the job child) an event is dropped with a debug line.

**The answers.**

| | chunks | running summary | compression | danger verdict | vault titles | frozen archive | open windows |
|---|---|---|---|---|---|---|---|
| `chat.lines` added | none: asked for once after the turns; the stamp finds the rest | none: folds keep their own pace | none: digest | none: stamp | none | none | none: the repository publishes |
| rewritten, removed | render, after | withdraw if covered, **inline**; restamp when `by` is `search-replace` | none: digest | none: stamp | none | none | none |
| replayed | render, backfill lane, unless the stamp is level: the archive brought the chunks | none: carried with the archive | none | none: stamped on arrival | none | none | none |
| `chat.title` | none: the title is not in a chunk | none | none | none | that chat's copies, after | none | none |
| `character` | on `name`: mark and render, backfill | none | none | none | none | none | store edits: `characters` hint |
| `store.file` | none | none | none | none | none | none | topics by path |
| `memory` | none | none | none | none | none | drop in both processes, inline | none: the repository publishes |

The withdrawal is inline because the next turn must not read the old summary. The routes await it today.

S9.P20 adds a copy to this table, `openDocumentAddresses`: the last known address of an open document, refreshed inline on a `store.file` event that says `moved`.

**Who sends what.**

- `ChatMessagesOps`: `addMessage`, `updateMessage`, `deleteMessagesByIds`; `ChatSearchReplaceOps.replaceInMessages` with `by: 'search-replace'`. `updateMessage` sends `rewritten` only when the patch changes a line field (§5.5). When S7.P13 puts row writers under its line door, those writers send the event in place of these methods, once for each commit.
- `replayTranscript` (S7.P11): `replayed`, once for each chat.
- `ChatsRepository.update`: `chat.title` when the title changed. S7.P18's `renameChat` sends it when it takes the column over.
- `CharactersRepository`: `character`, with the fields of the patch.
- `lib/mount-index/db-store-events.ts`: `emitDocumentWritten`, `emitDocumentDeleted` and `emitDocumentMoved` send `store.file`. The three existing listeners in `lib/mount-index/watcher.ts` stay on the module's own emitter.
- `lib/memory/`: `updateMemory`, `retireMemories`, the staleness pass, and maintenance, in place of their `invalidateFrozenArchive` calls.

**Store files.** `lib/mount-index/file-topics.ts` (domain) answers `topicsForStoreFile(mountPointId, path)`:

- under `Atlas/`, `Inventory/`, `Disguises/`, `Wardrobe/`, `Scenarios/`: that topic. The table of folders is a total record over `ItemFamilyKind` (`lib/mount-index/item-tiers.ts`) plus `SCENARIOS_FOLDER`, so a new family does not compile without its topic.
- a file its owner reads back as a field: `characters`, `projects` or `groups` with the owner's id. The owner is `classifyMount` (`lib/mount-index/reach.ts`). Which paths count is `classifyVaultManagedFile` for a vault, and `PROJECT_SINGLE_FILE_OVERLAY_PATHS` / `GROUP_SINGLE_FILE_OVERLAY_PATHS` for the other two. `Subprompts/` counts for a character.
- always `mountPoints` with the store's id.

A character field changed this way also sends `character` with the field named, so a name or a prompt changed in a file is treated like one changed on the page.

From S9.P10 to S9.P12 the index writer sends the events, for both kinds of store, and the functions here stop. Until then today's functions send them. Today `emitDocumentMoved` is the only one sent for a folder-backed store (`folder-store-index.ts`), and other writes call `publishMountChange`, which names no path. Each such call that knows a path is changed to the event. A folder operation sends one event with the folder's path (a move carries both paths) and no `linkId`, and `topicsForStoreFile` treats a folder like a file inside it.

### 5.5 A stamp on every stored copy

**`chats.linesVersion`.** A second counter beside `transcriptVersion`, which also moves for debug logs and danger flags. It moves only when a line is added, removed, or has a **line field** changed. Which fields those are is a total record in `lib/schemas/chat-line-fields.ts` (data):

```ts
export const MESSAGE_FIELD_ROLE: Record<keyof MessageEvent, 'line' | 'aside'>
```

`line`: `content`, `opaqueContent`, `role`, `participantId`, `targetParticipantIds`, `swipeGroupId`, `swipeIndex`, `isSilentMessage`, `isEstablishedFact`, `systemSender`, `customAnnouncer`, `createdAt`. The rest are `aside`. A system event is not a line.

Like `transcriptVersion`, the column is not in the entity schema (S3's registry lists it and the three stamps under `extraColumns`), so a whole-row update cannot rewind it and it does not travel in a backup or an export. `announceTranscriptChange` moves both counters in one statement. It is raised in the same unit of work as the row (S3.P16).

**The stamps.**

| Copy | Stamp | Compared where |
|---|---|---|
| Conversation chunks | `chats.renderedLinesVersion`: the counter as the render read it, before it read the lines | the reconcile: `renderedLinesVersion IS NOT linesVersion` |
| Danger verdict | `chats.dangerLinesVersion`: the same, by the classifier | the three gates, through one function |
| Running summary | `chats.summaryLinesDigest`: `coveredLinesDigest` of the lines it was made from | the next fold, which has the lines in hand |
| History compression | `coveredCount` and `coveredDigest` in the stored entry | the lookup, every turn |
| Identity stack | none: it is no longer stored (§5.6) | – |
| Vault summary titles | the title is in the file | the start-up pass, as today |

**A name is part of a chunk.** A chunk's text holds the speakers' names, and a rename changes no line. `ChatsRepository.forgetRender(characterId)` sets `renderedLinesVersion` to NULL, in one statement, on every chat that has ever seated the character. NULL is "not rendered as it now stands", so the reconcile finds the chat even when the queued render is lost.

**The reconcile.** `findIncompleteConversationChats` (`lib/startup/reconcile-conversation-rendering.ts`) gains an arm: a chat that has chunks and whose stamp is not its counter. It runs at start-up and daily, in the backfill lane. The render handler re-embeds only a chunk whose text changed, so a chat re-rendered for nothing costs no embedding call.

**The danger verdict.** `isDangerVerdictCurrent({ isDangerousChat, dangerLinesVersion, linesVersion })` in `lib/concierge/danger-verdict.ts` (domain) replaces three comparisons of `dangerClassifiedAtMessageCount`: in the handler, in `sweepUnclassifiedChats`, and in the trigger in `memory-trigger.service.ts`. The handler reads the counter before it reads its input and stores that value. Lines said meanwhile then leave the verdict behind, as they should. A verdict of dangerous stays final.

**Arrival.** A restored or imported chat gets new counters. `ChatsRepository.stampArrivedCopies(chatId, { chunksArrived, verdictCovered })` sets `renderedLinesVersion` when the archive brought the chunks, and `dangerLinesVersion` when the archive's own `dangerClassifiedAtMessageCount` covered its `messageCount`. That count stays in the schema and is still written: it is the form in which the fact travels, and nothing else reads it. The replay door (S7.P11, S7.P12) calls it for the verdict. A restore calls it for the chunks after they are in. S14.P22's arrival entry for a chat keeps both calls.

**History compression.** `applyContextCompression` summarises `messages.slice(0, n - windowSize)`. The stored entry records how many lines that was and a sha256 over their role, seat and content, made by one function, `coveredDigestOf(messages, count)`, in `lib/chat/context/compression.ts`. The lookup computes the digest of the first `coveredCount` lines of the seat's conversation as it stands. Equal means valid. This needs no event: whatever changed a covered line, the digest differs. A change inside the window kept word for word leaves it valid, so a regenerated last reply does not cost a new summary.

The window is then `visible.length - coveredCount` in `turn-compression.ts`. It is placed by what the summary covers, not by how many lines were counted when it was made, so a deleted line leaves no gap. The rules on the seat's `scope` and on an entry too far behind stay. An entry without a digest (stored before this change) is not used.

The digest covers what the summarising model was given: each line's text, its role, and the seat (`participantId`) whose name labels it. A re-attribution changes only the seat, and the entry is then not used, because its summary credits the line to the old speaker. (Amended 2027-01-01. Until #1587 the input held no names, and this paragraph left the seat out.) The name itself is no part of the digest: a speaker's new name alone does not cost a new summary.

### 5.6 The identity stack is built, not stored

`chats.compiledIdentityStacks` keeps each seat's compiled identity. Its inputs are the character, the operator's character as the others see it, the selected prompt and subprompts, and the scenario. A reader can only tell a stale one by gathering all of those. Having gathered them, building the stack is joining strings. So a stamp would cost as much as the copy saves, and the copy goes.

`lib/chat/context/seat-identity-stack.ts` (orchestration):

```ts
export async function seatIdentityStack(
  chat: ChatMetadataBase,
  seat: ChatParticipantBase,
  given: { character: Character; characters?: ReadonlyMap<string, Character> },
): Promise<string>
```

It is `buildStackFor` from `compiler.ts` without the storage. Two things must stay as they are:

- **The binding.** `{{user}}` is the chat's first operator seat (`loadUserBinding(chat)`), not whoever the operator is speaking as this turn. Every seat gets the same prefix, and it does not change when the operator switches characters. `buildTurnSystemPrompt` must not pass its own `userCharacter` here.
- **The bytes.** Same inputs, same output. `__tests__/unit/cache-determinism/system-prompt.test.ts` and its golden hashes hold that. `IDENTITY_STACK_BUILDER_VERSION` goes with the stored copy; the goldens stay.

The callers are `buildTurnSystemPrompt` and `in-scene-voiced.ts`. The turn already holds the character and, in a room, the cast, so the extra reads are the operator's character in a one-to-one chat and the subprompts of a seat that has some ticked.

Cost: an edit to a character changes the prompt's prefix, so each running chat with that character misses the provider's prompt cache once.

What goes: `compiler.ts`, `character-fanout.ts`, `refreshOwnIdentityStacks`, the compile calls in `opening/run.ts`, `opening/arrival.ts`, `disguises/wear-effects.ts`, `helpers.ts` and `actions/scenario.ts`, the `rebuild-system-prompt` action, its button, and the column. S7.P17 gives this column no keyed door, because it is on its way out. `lib/subprompts/chat-fanout.ts` keeps one job: when a subprompt is deleted, its id is taken off the seats that had it ticked.

### 5.7 One cache-invalidation door

`createCache` (`lib/utils/cache.ts`) takes a required `holds`:

```ts
holds: 'computed' | { facts: string }   // 'computed': the value follows from the key alone, or lives by its ttl
```

`lib/process/cache-invalidation.ts` (core):

```ts
export function registerDroppable(name: DroppableCache, drop: (key: string | typeof EVERY_KEY) => void): void
export function invalidateCache(name: DroppableCache, key: string | typeof EVERY_KEY): void
export type DroppableCache = 'memoryIndex' | 'mountChunks' | 'frozenArchive'
```

`invalidateCache` drops the local copy at once and tells the other process after commit. In the parent the job dispatcher registers the one sender. In the child nothing is registered, so a drop stops there. The IPC message becomes `{ type: 'invalidate', cache: DroppableCache, key: string }`.

It replaces `setMountChunkInvalidationListener`, `setMemoryIndexChildListener`, `dropChildMemoryIndex`, `notifyChild`'s two targets, `forwardMountInvalidationToChild` and `holdMountInvalidations`. `memory-index-patch` stays: it patches a loaded index and keeps a running job's work.

Rooms (S4.P17) and memory writes (S4.P25) run in the server process by then. The child holds only what the jobs left in it read. The door stays, because those jobs still read vectors and chunks.

### 5.8 Which messages use a file

`message.attachments` is the fact. `ChatsRepository.findAttachmentUses(ids)` reads it, strictly, in one pass over the column, like `findNamedAttachmentIds`:

```ts
findAttachmentUses(ids: readonly string[]): Promise<Array<{ fileId: string; chatId: string; messageId: string }>>
```

`json_each` over the row's list decides the match. A row whose list will not parse counts as a use when its text contains the id. A failed read throws.

- `getFileAssociations` asks it, and no longer reads subjects for messages. The `subjects` option goes.
- `dissociateStoredFile` takes the uses in place of `subjects` and `chatIds`, and changes exactly those messages. `chatsCarrying`, which looked for them by reading transcripts, goes.
- `projectChatTranscript` lists a message's files from `attachments`, resolved in one batch, instead of from subjects.
- The four hand-written `addSubject(link, messageId)` calls go, and nothing takes their place. Which of two things a picture is to a chat stays plain from what is filed (S11 §5.4). The chat as a subject means "made here": a picture generated in the chat, or uploaded straight into its composer, has it from the moment it is stored. A file attached from the Library, an album or any document store is attached, never made here: the message's `attachments` says so, and no writer files the chat on it. Subjects then name owners: a chat, a character, a project.
- Rows already naming a message stay. Nothing reads them as a use, and they go with their link. S11's rule for what a character delete may take still accepts one as a sign that a picture was filed for a deleted chat.

### 5.9 The five questions

1. **What can change while this runs?** The render and the classifier read the counter before the lines, so a line that arrives meanwhile leaves the stamp behind. Events go out after commit. The compression entry is compared at use.
2. **What if a step fails?** A refresher that fails is logged and does not fail the write. Chunks, the verdict, the summary and the compression are found stale by their stamp or digest. The frozen archive is dropped inline from memory, which cannot fail; the message to the child is best effort, as today.
3. **Who else writes this?** That is the subject of this spec. The raw SQL writers of `chat_messages` outside the repository are the stale-chat sweep (`collapse-stale-chat-caches.ts`), which clears only `aside` fields, and the full-text module. Statements that no repository runs (`clearReferencesTo`) announce through `announceTables`.
4. **Where else does this run?** In the job child every publish and event is a no-op, and the parent's replay sends it. An older row has a NULL stamp or none. A restored chat is stamped on arrival.
5. **Zero, two, many, huge?** Hints are merged for 250 ms. A bulk writer folds its events. A rename marks its chats in one statement and queues renders in the backfill lane, yielding between them as the reconcile does. The digest is one hash over text already in memory.

## 6. Phases

Flags: **B** a fix a user could notice, **M** a migration, **P** a plugin or SDK change, **C** a change to a file under `packages/quilltap` (here only the generated migration list), **W** a change under `web/`, **n** neutral, **!** high risk. No phase here touches a plugin or the SDK. **Live** says that a phase is also checked by hand on the scratch instance. Each such check may be deferred: it goes under "Waiting on the owner" in the runbook, and the queue carries on.

Every phase leaves lint, `npx tsc`, `npm run typecheck:tests` and the unit and integration suites green. Every traced item's test is written first. **If a test for an item passes on HEAD, the item is struck here and §9 says so.** A new repository method is added to `lib/repositories/method-classification.ts` in the same change.

**Where these phases sit in a restore** (`lib/backup/restore/restore.ts`), in order: the fold of S6.P18 opens before the wipe; the replay door stamps the verdict as each chat's lines land (S6.P16); the chunk stamp follows the conversation chunks (step 22k, S6.P16); the full re-embed is step 24a, after the rows, the files, the plugins and the themes (S6.P2); the fold closes at the end; the topic `all` is the last act, in the `finally` (S6.P7).

### Fixes that need nothing built

**S6.P1 — A memory vector says which text it was made from.** Flags: B. Size small, risk low. Closes L100.
- What: `MemoryIndexUpsert.expectedTextHash` in `lib/memory/index-store/memory-index.ts` becomes the required `madeFrom: string | 'written-together'`. The second value is for text and vector written in one update by a writer that holds the row's lock. The five callers of `memoryIndex.upsert` are `reembedRow`, the digest update in `applyBatch` (`consolidation-writes.ts`), `updateMemory`, the backfill and the embedding job. `reembedRow` passes `embeddedMemoryHash(memory)` and answers null when the row had changed: the edit that changed it embeds its own text.
- Needs: nothing.
- Test first: `__tests__/unit/lib/memory/reembed-row-stale-text.test.ts`. The provider call is held, the row's text is edited with its own vector, the call is released. The row keeps the edit's vector.
- Gate: the required field. `memory-index-and-retire.test.ts` keeps its grep.
- Docs: `rules/memory.md` "Vectors and tiers"; CHANGELOG.

**S6.P2 — One way to queue a full re-embed.** Flags: B. Size small, risk low. Closes L102.
- What: `lib/background-jobs/reembed-all.ts` with `queueFullReembed(profile)`. A Built-in profile that `isEmbeddingProfileReady` says is not fitted gets `enqueueEmbeddingRefit({ triggerReindex: true })`. Any other gets `enqueueEmbeddingReindexAll`. With no memories there is nothing to fit: it queues nothing, leaves the help vectors, and logs why. S5.P27's `saveProfile` calls it once profiles have moved there. Callers: `reembedForNewDefault`, the full branches of `reembedAfterUpdate` (where Built-in always refits, as now), the `reindex` action at full scope, and step 24a of `restore`, which keeps its place: after the rows, the files, the plugins and the themes, and before the embedding reconcile.
- Needs: nothing.
- Test first: `__tests__/unit/lib/profiles/new-builtin-default-refits.test.ts`. Creating a Built-in profile as default queues one `EMBEDDING_REFIT` and no `EMBEDDING_REINDEX_ALL`; `?action=reindex` on an unfitted one does the same.
- Gate: `__tests__/unit/lib/embedding/reembed-door.test.ts` fails on `enqueueEmbeddingReindexAll(` outside this module, the queue service, the refit handler and the dimension reconcile.
- Docs: `rules/data-and-jobs.md` "Background jobs"; the embedding profile help page if it tells the user to press re-embed after creating a Built-in profile; CHANGELOG.

**S6.P3 — Which messages use a file is read from the messages.** Flags: B. Size medium, risk medium. Closes L110.
- What: `findAttachmentUses` on `ChatsRepository` and `ChatMessagesOps`; `getFileAssociations`, `deleteStoredFile`, `deleteStoredFiles` and `dissociateStoredFile` as in §5.8. This phase owns the function and the rule for what is a use. It also takes away the cost in L252, since none of these reads a transcript any more; the item closes in S13.P4, which runs after it and S11.P1 and adds `findAttachmentIdsInChats` and the batched delete. The writers of message subjects stay until S6.P24.
- Needs: S1.P2 (the strict lookup of the characters that use a picture, in the same function; this phase keeps it and its tests). S11.P1 comes after and owns the pictures a character's delete may take.
- Test first: `__tests__/unit/lib/files/file-uses-from-messages.test.ts` on real in-memory SQLite. A Librarian note attaches a store file, no subject is written, and `getFileAssociations` lists the message; the delete answers `in-use`. A second case: a failed read throws and the file stays. A third: with 20 chats, no lookup calls `getMessages`.
- Gate: the same file greps that no file under `lib/files/` compares a subject with a message id. S11.P1 adds the one exception, `findPicturesOnlyIn`, with its reason.
- Docs: `rules/document-stores.md`; the Library help page's paragraph on deleting a file in use; CHANGELOG.

**S6.P4 — The stored compression is checked against the lines it covers.** Flags: B. Size medium, risk medium. Closes L097.
- What: §5.5 "History compression". Files: `lib/chat/context/compression.ts` (`coveredDigestOf`), `compression-cache.service.ts` (entry shape, `isCacheValid`, `getCachedCompression` takes the seat's messages in place of a count), `pre-compute.service.ts`, `turn-compression.ts` (`effectiveWindowSize` takes `coveredCount`), `context-builder.service.ts`, `context-manager.ts`.
- Needs: nothing.
- Test first: `__tests__/unit/lib/services/chat-message/compression-covered-lines.test.ts`. A stored entry is not used after a covered line is edited, after one is replaced by a newer version, and after one is deleted. It is still used after a line in the window is regenerated. After a delete in the window, every line is in the summary or in the window. A re-attribution of a covered line drops it, although it changes neither role nor text. The digest the finalizer stores equals the one the lookup computes from the same rows.
- Gate: these tests. The entry's `coveredDigest` is required by type.
- Docs: `PROMPT_ARCHITECTURE.md` (compression); CHANGELOG.

**S6.P5 — The turn builds the identity stack.** Flags: B. Size medium, risk medium. Closes L098, L101.
- What: `seatIdentityStack` (§5.6). `buildTurnSystemPrompt` and `in-scene-voiced.ts` use it. `getCompiledIdentityStack` loses its readers. The writers stay until S6.P23, so this phase can be reverted alone.
- Needs: nothing.
- Test first: `__tests__/unit/lib/chat/context/seat-identity-stack.test.ts`. A stored stack holds the old personality and the character has the new one: the turn's prompt has the new one. A room with a stored stack that says "User" gains an operator seat: the other seats' prompts name that character. Switching who the operator speaks as leaves the prompt byte-identical. For unchanged inputs the prompt equals the one built from the stored stack.
- Live (deferrable): edit a character in a running chat, take a turn, read the request in the LLM log.
- Docs: `rules/characters.md`, `PROMPT_ARCHITECTURE.md`; `help/character-system-prompts.md` and `help/chat-participants.md` (an edit applies from the character's next reply); CHANGELOG.

**S6.P6 — The job child drops its frozen archive.** Flags: B. Size small, risk low. Closes L099.
- What: `ParentInvalidateMessage` gets the target `frozenArchive`. `invalidateFrozenArchive` tells the child through a registered listener, as `dropChildMemoryIndex` does, and `handleInvalidate` drops the child's copy. This covers `updateMemory`, `retireMemories`, the staleness pass, maintenance and `invalidateFrozenArchivesForCompletedJob`, which all call it in the parent.
- Needs: nothing. Once S4.P17 runs rooms in the server process the message has less to do; S6.P15 folds it into the one door either way.
- Test first: `lib/background-jobs/host/__tests__/frozen-archive-reaches-child.test.ts`. The child's cache holds an archive with a memory; the parent retires it; the child's next archive for the same chat and generation does not hold it. The same for an edit.
- Docs: `rules/memory.md`, `BACKGROUND_JOBS_CHILD.md`; the header of `archive.ts`, which says the cache lives only in the parent; CHANGELOG.

**S6.P7 — Whole-instance writes and theme changes are announced.** Flags: B W. Size small, risk low. Closes L103, L113.
- What: the topic `all` (§5.2) in `REALTIME_TOPICS`, `topic-map.ts` and `web/src/app/data/realtime.service.ts`; sent by `restore`, `deleteAllUserData` and `executeImport` in a `finally`, as their last act. S11.P22 moves the first two to the end of its exclusive scope. In an import it follows the call of `afterDataReplaced('merge')` that S14 adds; steps S15.P17 leaves running behind announce their own writes. `themeRegistry.registerBundleTheme` (outside the initial load), `unregisterTheme` and `forgetRefused` publish `themes`; `hotLoadInstalledTheme` no longer does.
- Needs: nothing.
- Test first: `__tests__/unit/lib/backup/restore-announces-when-whole.test.ts` (after a replace restore the last event is `all`, sent after the vault files are written; a restore that throws sends it too) and `__tests__/unit/lib/themes/theme-registry-announces.test.ts` (uninstalling a theme and forgetting a refused one each publish `themes`). `web/src/app/data/realtime.service.spec.ts` gains a case: `all` refreshes every prefix and runs each `onTopic` handler.
- Docs: `rules/data-and-jobs.md` "Realtime hints"; CHANGELOG.

### Every repository declares its topic

**S6.P8 — The declaration and the base publish.** Flags: none. Size medium, risk medium. Closes none.
- What: §5.1. `realtime` is declared on every repository. Those that publish today move to it: chat documents, profiles, API keys, text replacement rules, projects, background jobs, and the three timelines. Those that have no topic yet declare `null` with the reason "topic comes in S6.P9". Characters and chats declare theirs and keep their own publishing until S6.P10 and S6.P11. The two publishes in `system/jobs/[id]/route.ts` and those in `queue-service.ts` that stand beside a repository write go. `announceTables` (§5.1) lands here with its test, and `clearReferencesTo` calls it through `tx.afterCommit` in place of its own publishes. Every table that exists by then has its answer, `autonomous_run_usage` included; a phase that adds one later declares it itself. `REPOSITORY_TOPICS` and `TOPIC_ID_FIELDS` in `job-topics.ts` are deleted: a replayed write publishes from the repository like any other.
- Needs: S2.P5 (`mutate`, `updateIf`), S3.P14 (the synchronous base writes), S11.P14 (`clearReferencesTo`, which replaced `removeTagFromAll`).
- Not neutral: `job-topics.test.ts` and `job-actions-publish.test.ts` change with the code they test.
- Gate: `__tests__/unit/lib/database/repositories/realtime-declared.test.ts`. Every class exported from a `*.repository.ts` has a `realtime`; a `null` has a reason; every topic is in `REALTIME_TOPICS`. `__tests__/unit/lib/database/repositories/writes-announce.test.ts` with `architecture/unannounced-writes.json`: a repository method that writes a collection or runs an `INSERT`, `UPDATE` or `DELETE` and neither goes through a base method nor calls `announce` must be listed. It knows collection calls, SQL statements and the write methods of S3.P10's tables, so a repository converted by S3.P19 to S3.P22 is still seen. The baseline may only shrink.
- Docs: `rules/data-and-jobs.md`; CHANGELOG (one line, no behaviour).

**S6.P9 — Topics for the records that had none.** Flags: B. Size medium, risk low. Closes L107.
- What: `groups`, `tags`, `promptTemplates`, `roleplayTemplates`, `plugins`, `userProfile`. `NAMESPACE_TOPICS` (§5.2) with `ALL_REALTIME_PREFIXES` derived from it. Membership and store links of a group announce by group id. The topic `scenarios` is named and mapped here; its sender is S6.P14. `pluginRegistry` publishes `plugins` when a load ends or a plugin is switched, as the theme registry does.
- Needs: S6.P8.
- Test first: `__tests__/unit/lib/database/repositories/groups-realtime-hints.test.ts`. Create, rename, delete, add a member and remove a member each publish `groups`.
- Gate: `NAMESPACE_TOPICS` is total by type. `topic-map.test.ts` checks that each topic a namespace names does reach that namespace's prefix.
- Docs: `rules/data-and-jobs.md`, `rules/frontend.md`; CHANGELOG.

**S6.P10 — A character announces itself.** Flags: B. Size medium, risk low. Closes L112.
- What: `AbstractStoreBackedRepository` announces from `create`, `update` and `delete`; `CharactersRepository` announces from its prompt, scenario, metadata, tag, override and archive methods. Of the 14 `publishRealtime('characters', …)` calls in routes, 10 go, with `announceCharacterChange` and the true-or-false column of `HYDRATED_ACTIONS`. So does the one in `lib/pascal/side-effects.ts`. The other four stand beside a store-file write (three in the subprompt routes, one in the PUT's `depiction-guidelines` action). They stay until S6.P14, listed in the gate.
- Needs: S6.P8, S6.P9 (the topics of the other tables a tag is on), S2.P7 (`clearCharacterAvatar`).
- Test first: `__tests__/unit/lib/database/repositories/characters-announce-updates.test.ts`. `setAvatarRollAsPortrait`, a Search & Replace over a character and a cleared portrait in `dissociateStoredFile` each publish `characters` with the id. Deleting a tag, through `clearReferencesTo`, publishes the topic of each table it changed, `characters` among them, and nothing when it rolls back.
- Gate: `__tests__/unit/server/routes/no-route-realtime.test.ts` fails on `publishRealtime(` under `server/`. It starts with a list of what is left (the four store-file sites, `inform.ts`, `rebuild-summary.ts`), which may only shrink.
- Docs: `rules/data-and-jobs.md` (the sentence that says an update is published by its route goes); CHANGELOG.

**S6.P11 — The chat row announces by audience.** Flags: B W. Size medium, risk medium. Closes L105.
- What: §5.3. `CHAT_COLUMNS`, the one table over the chat's columns, the topic `chatSettings`, `knownVersion` on `GET /api/v1/chats/[id]`, and `SalonChatData`. The publishes in `actions/inform.ts` and `actions/rebuild-summary.ts` go: the first is `ChatInformsRepository`'s, the second the chat row's. The column writers outside `update` (`setTurnMode`, `setConciergeMode`, `setCharacterAvatar`, `setEquippedInventory`, `removeEquippedInventoryId`, `removeAvatarOverridesNaming`) announce. The refusal ledger and the opening state are listed as quiet.
- Needs: S6.P8. S2.P21 and S7.P16 come after this phase and fill in the owners.
- Test first: `__tests__/unit/lib/database/repositories/chats-settings-hints.test.ts` (pausing, adding a seat, a tool switch and a turn mode each publish `chatSettings` for that chat; a token count publishes nothing) and `web/src/app/surfaces/salon/chat-data.spec.ts` (on `chatSettings` the chat is read again; a field being written in this window is not overwritten; an unchanged transcript is not sent).
- Live (deferrable): the first check of §7.
- Gate: the total record. The route gate's list loses two.
- Docs: `API.md` through `npm run generate:route-table` and its written part; `rules/data-and-jobs.md`; CHANGELOG.

**S6.P12 — Direct column writers.** Flags: none. Size medium, risk low. Closes none.
- What: the entries left in `architecture/unannounced-writes.json`, by group: chat side tables, memories, plugin and template repositories, wear ledger. Each calls `announce` or gets a reason (`quiet`, or `owned-by: S9` for the store index's statements in `doc-mount-file-links.repository.ts` and its neighbours).
- Needs: S6.P9, S6.P10, S6.P11.
- Gate: the baseline holds only entries with a reason.
- Docs: CHANGELOG (one line).

### Events

**S6.P13 — The channel and the refresher table.** Flags: n. Size medium, risk medium. Closes none.
- What: `lib/change-events/` and `lib/derived/` as in §5.4, both named in `architecture/layers.json`; the start-up phase; `announce` goes through `onCommit`. No event is sent yet, and each answer is written with its reason.
- Needs: S6.P8, S3.P4 (`withAsyncTransaction`), S3.P10 (`unitOfWork` with `afterCommit`).
- Tests: `__tests__/unit/lib/change-events/on-commit-real-sqlite.test.ts` (nothing runs before the outer commit, in a unit of work and in an async transaction; a rollback drops it; `settleChanges` waits for an inline refresher and not for another request's), `__tests__/unit/lib/derived/run.test.ts` (a throwing refresher does not reach the writer; a copy's own writes do not refresh it), `__tests__/unit/lib/change-events/fold.test.ts` (a thousand line changes in one chat are one event).
- Gate: `REFRESHERS` is total by type. `async-local-storage-process-wide.test.ts` covers the store `settleChanges` uses.
- Docs: `rules/platform.md` (layers, start-up phases), a new section "Derived copies" in `rules/data-and-jobs.md`.

**S6.P14 — A store file is an event with a path.** Flags: B. Size medium, risk medium. Closes L096, L108.
- What: `store.file` and `topicsForStoreFile` (§5.4). Every `publishMountChange` that knows a path becomes the event: `file-ops.ts`, `folder-ops.ts`, `folder-store-index.ts`, `watcher.ts`, `documents/core/move.ts`, the folder routes. A bare `publishMountChange` stays for a change with no path (a rename of the store, a scan's end). `FOLDER_TOPICS` and `topicsForWriteBatch` go. `locationWriter` in `item-store.ts` and `lib/wardrobe/location.ts` stop publishing, and so do the four route sites S6.P10 left: the file they write announces.
- Needs: S6.P10, S6.P13, S4.P19 (the child writes no document and nothing is replayed, so every write is made where its event is sent). S9.P10 to S9.P12 come after this phase and move the sending into the index writer.
- Test first: `__tests__/unit/lib/mount-index/store-file-topics.test.ts`. `personality.md` written by a document tool publishes `characters` for its owner; `description.md` of a project's store publishes `projects`; an `Atlas/` file saved in Document Mode, moved by a file operation, and changed on disk in a folder store each publish `atlas`; the same for the other three families and `Scenarios/`; a write in an unrelated store publishes only `mountPoints`; a folder move sends one event, with both paths, and publishes the topic of its family.
- Live (deferrable): the second check of §7.
- Gate: the total record over `ItemFamilyKind`. The route gate's list is empty.
- Docs: `rules/document-stores.md`, `rules/item-families.md`, `rules/data-and-jobs.md`; `help/atlas.md`, `help/inventory.md` and `help/wardrobe.md` already promise this, so check the wording; CHANGELOG.

**S6.P15 — One cache-invalidation door.** Flags: n. Size medium, risk medium. Closes none.
- What: §5.7. The `memory` event drops the frozen archive through it. `invalidateAllFrozenArchives` goes. `createCache` callers state `holds`.
- Needs: S6.P6, S6.P13. What S4.P19 to S4.P25 have already deleted from the list in §5.7 is not looked for.
- Tests: `__tests__/unit/lib/process/cache-invalidation.test.ts`: held until commit, sent once per key, dropped locally at once, silent in the child. The tests of S6.P6 and of #910 and #1012 pass with their mocks moved to the new door; this is the one edit a neutral phase makes here, and the commit says so.
- Gate: `__tests__/unit/lib/process/cache-door.test.ts` fails on a second `type: 'invalidate'` sender, on a listener setter outside the door, and on a `createCache` with `holds: { facts }` that is not registered as droppable and has no `ttlMs`.
- Docs: `rules/platform.md` "Shared helpers", `BACKGROUND_JOBS_CHILD.md`, `rules/memory.md`.

### Stamps

**S6.P16 — The lines counter and the stamp columns.** Flags: M C. Size medium, risk medium. Closes none.
- What: migration `add-chat-lines-version-columns-v1` on `chats`: `linesVersion INTEGER DEFAULT 0`, `renderedLinesVersion INTEGER`, `dangerLinesVersion INTEGER`, `summaryLinesDigest TEXT`. It sets `renderedLinesVersion` to 0 where the chat has chunks, and `dangerLinesVersion` to 0 where a safe verdict's `dangerClassifiedAtMessageCount` is not below `messageCount`. So no chat is re-rendered or re-classified because of the upgrade. `summaryLinesDigest` stays NULL, which reads as "not known". No row is decoded. It needs an entry in `PRETTY_LABELS` (house voice). `MESSAGE_FIELD_ROLE`; `announceTranscriptChange` takes whether a line changed and moves both counters; `getLinesVersion` (strict), `setRenderedLinesVersion`, `stampArrivedCopies`. `replayTranscript` calls the last for the verdict, for every caller of the replay door. A restore calls it once more for the chats whose chunks the archive brought: after the conversation chunks are written (step 22k) and before S14.P3's reconcile of the renders. The migration updates `chats`, which a backup carries, so it answers `carriedRows` with `noRepair`: "the columns do not travel; an arriving chat is stamped by `stampArrivedCopies`". The four columns go into the registry's `extraColumns` for `chats`.
- **The run stops here for the owner.**
- Needs: S3.P6 (the registry's `extraColumns`), S3.P16 (the counter moves in the row's own unit of work), S7.P11 and S7.P12 (the replay door), S14.P15 (`carriedRows`).
- Tests: `__tests__/unit/migrations/add-chat-lines-version-columns.test.ts`; `__tests__/unit/lib/database/repositories/lines-version.test.ts` (moves for an added, edited, re-attributed and deleted line; not for a debug log, a danger flag or a system event; a whole-row update cannot rewind it); `__tests__/integration/lib/backup/arrived-copies-stamped.integration.test.ts` (a full restore leaves every chat with chunks level, and a covered verdict current; a compact one leaves the chunk stamp NULL).
- Gate: `MESSAGE_FIELD_ROLE` is total by type. The schema drift test covers the snapshot.
- Docs: `DDL.md`; `npm run build:schema-bootstrap`; `npm run build:cli-migrations`; `rules/data-and-jobs.md` "Export exclusions" (the four columns do not travel); CHANGELOG.

**S6.P17 — The danger verdict knows which lines it covers.** Flags: B. Size small, risk low. Closes L109, L111.
- What: `isDangerVerdictCurrent` and the three gates (§5.5). `setDangerClassification` takes `linesVersion`. `manual-flip.ts` and the reset action clear the stamp with the count. The comment in the handler about a system event moving the count is no longer true and goes.
- Needs: S6.P16.
- Test first: `__tests__/unit/background-jobs/danger-verdict-stamp.test.ts`. A chat judged safe at 40 lines loses 10 and gains 1: it is classified again. A line said during the model call leaves the verdict behind. An edited line does too. A chat with no change is left alone at start-up, so the scan cannot loop.
- Docs: `rules/concierge-and-images.md`; `help/` only if a page says when a chat is checked again; CHANGELOG.

**S6.P18 — A change to a line refreshes its copies.** Flags: B !. Size large, risk high. Closes none.
- It settles the first candidate of §4.2.
- What: `chat.lines` is sent from the repository, with the render and the summary withdrawal as refreshers. The withdrawal, the fold and the rewrite run inside `writeAsCopy('runningSummary', …)`. The seven render calls and five withdrawal calls of §1.1 go, and so does the render in `replaceInChatMessages`. A route that logs or answers `summaryCleared` compares the summary before and after. `replayTranscript` sends `replayed` in place of queuing a render itself; S14.P3's tests hold the result. `foldChanges` wraps a restore, an import and the global Search & Replace. In a restore it opens before the wipe and closes after the last step but before the hint `all`, so the refreshers run when the chunks and their stamps are in.
- **The run stops for the owner to see this diff** (D1).
- Why `!`: folds, edits and the withdrawal share one lock. A write that is not marked as the summary's own would wait for itself, and every long chat would stop folding.
- Needs: S6.P13, S6.P16, S7.P11, S7.P12. This phase owns the render and the withdrawal after a changed line. S7.P13 to S7.P15 come after it: their aftermath table has the `memories` column only, and their commit raises `chat.lines`.
- Test first: `__tests__/unit/lib/derived/chat-lines-refresh.test.ts`. For edit, bulk re-attribution, regenerate, delete, a deleted attachment's note and Search & Replace: one render is queued in the right lane, and a covering summary is gone when the write returns (kept for Search & Replace). A fold that sweeps its own old line ends, and keeps its summary. The deleted attachment's note is the case that fails on HEAD. A restored chat with its chunks queues no render, and one without queues one.
- Live (deferrable): the third check of §7.
- Gate: `__tests__/unit/lib/derived/refresher-door.test.ts` fails on `enqueueConversationRender(`, `invalidateContextSummaryIfMessageCovered(` and `invalidateFrozenArchive(` outside `lib/derived/`, the queue service and a named list: after-turns housekeeping, the operator's render action, `refresh-archive`, and the reconcile.
- Docs: `rules/data-and-jobs.md` "Search and replace" (the paragraph that tells a new path to call `triggerConversationRender`), `rules/salon-turn.md`; CHANGELOG.

**S6.P19 — A reconcile that finds stale copies.** Flags: B. Size small, risk low. Closes none.
- What: the render handler reads the counter first and writes `renderedLinesVersion` with its chunks, also when the chat rendered to nothing. The new arm of the reconcile. The fold stores `summaryLinesDigest`, and the next fold withdraws the summary first when the digest no longer matches; a Search & Replace restamps it. This heals a withdrawal that failed.
- Needs: S6.P16, S6.P18.
- Tests: `reconcile-conversation-rendering-sql.test.ts` gains the arm (behind, NULL, level, no chunks); `__tests__/unit/lib/chat/summary-digest-heals.test.ts` (a covered line is edited with the withdrawal made to fail; the next fold rebuilds).
- Docs: `rules/data-and-jobs.md`; CHANGELOG.

**S6.P20 — A renamed character reaches the search chunks.** Flags: B. Size small, risk medium. Closes L106.
- What: `character` is sent by `CharactersRepository` and by the store-file event for a vault's managed files. On `name`, `forgetRender(characterId)` marks the chats and queues a render for each in the backfill lane. The Rename tool (`character-rename.service.ts`) writes the name through the repository, so it is covered; its message rewrite is unchanged, and the render queue merges the two requests for one chat.
- Needs: S6.P14, S6.P19.
- Test first: `__tests__/unit/lib/derived/character-rename-chunks.test.ts` on real SQLite. A rename through the PUT marks and queues every chat with a present or past seat of the character, and no other; with the queue made to fail, the reconcile finds them; an edit of the personality queues nothing.
- Live (deferrable): the fourth check of §7.
- Docs: `help/` page on conversation search if it mentions refreshing the archive after a rename; `rules/characters.md`; CHANGELOG.

**S6.P21 — A new title reaches the vault summaries.** Flags: B. Size small, risk low. Closes L104.
- What: the per-chat part of `syncConversationSummaryTitles` becomes `syncSummaryTitleOf(chatId)` in `lib/chat/summary-vault-copies.ts`. The start-up pass calls it for each chat it finds a file for, and stays as the reconcile. `chat.title` runs it. It takes `summaryWriteLock`, so it and a fold do not rename one file at once.
- Needs: S6.P13.
- Test first: `__tests__/unit/lib/chat/retitle-reaches-vault-summaries.test.ts`. A title set by the PUT, by the automatic title job and by a tool each rename the file and its front matter in every participant's vault that has one; two titles in quick succession leave the second.
- Docs: `rules/salon-turn.md` "Automatic chat titles"; CHANGELOG.

**S6.P22 — A Search & Replace says which summaries it left.** Flags: B W. Size small, risk low. Closes none.
- What: when messages were changed and "Running summaries" was not ticked, the answer carries `summariesLeft`, the number of changed chats whose summary covers a changed line. The result panel says so in one line and names the class to tick. Nothing is withdrawn.
- Needs: S6.P18.
- Test: `__tests__/unit/lib/search-replace/summaries-left.test.ts`; a case in the panel's spec.
- Docs: `help/search-and-replace.md`; `API.md`; CHANGELOG.

### Deletions

**S6.P23 — The stored identity stack goes.** Flags: B M W C. Size medium, risk medium. Closes none.
- What: everything listed at the end of §5.6. Migration `drop-compiled-identity-stacks-v1` drops the column, with a pretty label. A bundle or backup that still carries the field is accepted and the field ignored. `collapse-stale-chat-caches.ts` clears only the compression. The name also leaves the table registry (S3.P5), `CHAT_COLUMNS`, and S13.P15's `HEAVY_COLUMNS`, from which S13.P16's `ChatListRow` is derived. A restore takes no step for it: the field is dropped as the chat row is read from the archive.
- **The run stops here for the owner.**
- Needs: S6.P5, S6.P11, S6.P14 (the character's own document write no longer fans out), S3.P6, S13.P15.
- Tests: the compiler and fan-out tests are deleted with their code; `chat-fanout.test.ts` keeps the deleted-subprompt case; the restore fidelity test covers an old backup.
- Gate: the schema drift test. The action's contract entry goes, so the route table check fails if the page still calls it.
- Docs: `DDL.md`, the bootstrap snapshot, the CLI's migration list (`npm run build:cli-migrations`), `API.md`, `PROMPT_ARCHITECTURE.md`, `rules/characters.md`; `help/character-system-prompts.md` and `help/chat-participants.md` lose the rebuild button; CHANGELOG.

**S6.P24 — Message subjects go.** Flags: none. Size medium, risk medium. Closes none.
- What: `projectChatTranscript` reads `attachments`. The four `addSubject(link, messageId)` writers go, with nothing in their place (§5.8). A picture generated in the chat or uploaded into its composer already carries the chat, which means "made here". A file attached from the Library, an album or any store is filed only in the message's `attachments`, and never gets the chat. The writers: `message-finalizer.service.ts`, `operator-post.service.ts`, `tool-execution.service.ts`, `lantern-notifications/writer.ts`.
- Needs: S6.P3, S11.P1, S11.P19. The deletes must ask the messages and not the subjects before this lands, or a picture used in two chats would look like one chat's own. Rule 4 of S11's §5.4 holds with and without a message as subject, and says what is made in a chat.
- Tests: `__tests__/unit/lib/chat/transcript-files-from-attachments.test.ts`. For a user post, a generated picture, a tool row, a Lantern line and a Librarian note, the projection lists the same files as before. In `cascade-delete-pictures.integration.test.ts` (S11.P1), a picture generated after this phase is still listed and deleted with its character's exclusive chat, one that a second chat's message names stays, and one that a post only attached from the Library, an album or a store stays.
- Gate: `file-uses-from-messages.test.ts` keeps its one exception, `findPicturesOnlyIn`, which still reads the old rows. It also fails on an `addSubject` or `addSubjects` call that passes a message id, and on one that passes a chat id outside the writers of generated pictures and composer uploads.
- Docs: `rules/document-stores.md`; CHANGELOG.

**S6.P25 — What the replaced paths leave behind.** Flags: n. Size small, risk low. Closes none.
- What: `job-topics.ts` keeps only `topicsForCompletedJob`, cut to the job types whose change is not a repository write. The rules files are read once more against the code.
- Needs: S6.P15, S4.P19, S4.P25. S4.P22 has already made the memory index's writers throw in the job child; this phase keeps that test and changes nothing there. S17.P33 owns the fence around what the child loads.
- Gate: `writes-announce.test.ts` and `realtime-declared.test.ts` pass with `job-topics.ts` cut; a case in `job-topics.test.ts` fails for a job type listed there whose change is a repository write.
- Docs: `BACKGROUND_JOBS_CHILD.md`, `rules/data-and-jobs.md`, `rules/memory.md`.

### S6.P26 Cases left by S6.P3

Flags: B. Closes L357 (#1303), L359 (#1304). L358 moved to S11.P11 after the owner's ruling (D20). Needs S6.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L357** (#1303) (a fault; its test fails first, and it gets an issue). From S6.P3. Confirmed by reading: a store file attached to a chat is named only by the Librarian message's attachments, with no chat subject, so findLinkedChat finds no chat and DELETE /api/v1/chat-files/[id] answers 404. The Salon's image dialog (web/src/app/surfaces/salon/image-modal.ts) offers Delete for every picture with a fileId, and its removeMissing clean-up uses the same route. The chat gallery is not affected: it marks message attachments deletable: false. Change the DELETE handler so a file belongs to a chat when a subject is a live chat or when chats.findAttachmentUses([linkId]) names a message in a live chat; a failed read of the messages must be an error and not a 404. The delete still goes through deleteStoredFile. Because the original then belongs to a store or an album and not to the chat, the dialog must not delete it on the plain 'delete this photo' question: either offer Delete only for the chat's own files, as OWNED_SOURCES does in lib/photos/chat-gallery.ts, or say that the original in its store goes too. removeMissing must work for such a file either way. Decide whether ?action=tag, which shares findLinkedChat, follows the same rule. Test first, in __tests__/unit/api/chat-files-chat-resolution.test.ts: a file with no chat subject that a message of a live chat names is deleted with dissociate=true (404 today); one that neither a subject nor a message ties to a live chat still answers 404; a failed findAttachmentUses deletes nothing. Add a case to the image dialog's spec for a store-owned picture.

2. **L358** (moved to S11.P11: on 2026-12-28 the owner ruled, D20, that only superseded story backdrops and outfit avatars may go; a fault; its test fails first, and it gets an issue). From S6.P3. Found by reading, not reproduced. collapseOneChat takes as candidates every stored file filed for a stale chat whose meta is GENERATED/IMAGE. That includes pictures from generate_image (lib/tools/handlers/image-generation-handler.ts files them for the chat), not only backdrops and avatars. skipReason keeps the current backdrop and avatars, album and character-vault copies, and pictures a character uses. It never asks which messages name the picture. deleteCandidate then calls file-ops.deleteFile, so the bytes go and the line shows the deleted-picture placeholder, also when the line is in another, active chat. help/data-retention.md promises that only superseded story backgrounds and outfit avatars go and that attachments are never cleared. The comment on deleteCandidate leaves the question to the owner, so put the rule to the owner first. Proposed rule: only a backdrop or an avatar (lib/photos/generated-image-kind.ts) is ever a candidate; any candidate that a message of another chat names (chats.findAttachmentUses, strict, asked once for all candidates of a chat) stays. A Lantern announcement in the same chat must not protect a superseded backdrop, or the sweep stops clearing them when image alerts are on. A failed read of the messages deletes nothing. Do it with or just after S11.P11, which changes skipReason for portraits, and keep both rules in that one function. Test first, in __tests__/unit/background-jobs/maintenance/collapse-stale-chat-assets.test.ts: a generate_image picture on a line of the stale chat stays; a superseded backdrop that an active chat's message names stays; a superseded backdrop named only by its own chat's Lantern line goes; a failed findAttachmentUses deletes nothing. Correct the comment, docs/developer/rules/document-stores.md and help/data-retention.md to the rule chosen.

3. **L359** (#1304) (a fault; its test fails first, and it gets an issue). From S6.P3. sweepUnsentConsoleUploads reads findNamedAttachmentIds once for all due uploads, then deletes them one at a time with discardConsoleAttachment, which does not ask about uses. An upload over seven days old that is sent in between is deleted although a message now names it. reasonToKeep already calls getFileAssociations for each upload, and since S6.P3 its messages part is a strict read of the messages, but only uses.characters is looked at. Return 'sent' from reasonToKeep when uses.messages is not empty. No remaining row owns this: S16.P11 adds only plan mode to this sweep and is flagged as no behaviour change. Test first, in __tests__/unit/background-jobs/maintenance/sweep-unsent-console-uploads.test.ts: findNamedAttachmentIds answers an empty set, then getFileAssociations lists a message; the file is kept, counted as kept and taken off the ledger. Today it is deleted.

4. From S6.P3. ChatMessagesOps.findAttachmentUses falls back to a text match only when attachments is not a valid JSON array. A valid array with an element that is not text ([{"id":"X"}] or [["X"]]) names X in its text but is not counted, although the doc comment, docs/developer/rules/document-stores.md and section 9 of the S6 spec say a damaged list uses every file its text names. No writer can store that shape. Make the query match the sentence: treat an array as sound only when no json_each element has a type other than 'text', and use the text match otherwise, still in one pass over the table. Test first: add both shapes to the 'counts a message whose list is damaged' it.each in __tests__/unit/lib/files/file-uses-from-messages.test.ts; they fail today.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S6.P27 Cases left by S6.P3

Flags: B. Closes L387. Needs S6.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L387** (#1347) (a fault; its test fails first, and it gets an issue). From S6.P3. Both calls still send a raw DELETE to the store file item route, which since S6.P3 answers 400 FILE_HAS_ASSOCIATIONS for a definition attached to a chat message. No remaining row reaches them: S10.P15 covers only Document Mode and the doc_* tools, and S8.P28 only the PUT. (1) `WorkbenchLibrary.remove` (workbench-library.ts): send the delete through `StoredFileDelete.request(buildMountFileItemUrl(...), fileName)`. Show the success toast and invalidate the library only on 'deleted'; say nothing on 'kept'. (2) `WorkbenchEditor.saveRenamed` (web/src/app/surfaces/custom-tools/workbench-editor.ts): today it PUTs the new file and then fails on the DELETE, leaving two definitions. After the exists and mtime checks, rename with the item route's `PATCH { rename: path }` (`moveFile`, which keeps the link and so the attachment), then PUT the new content over it with the mtime guard. The rename may change the mtime, so read it again before the PUT and check that the content is still what was read. If the PUT fails after the rename, the editor's place must be the new path with the right mtime, the text must stay unsaved, and the error must be shown. Check that no other raw DELETE of a stored file URL is left in web/src/app, and add a fence so that a store file delete goes through StoredFileDelete. Tests that must fail first: in workbench-library.spec.ts, a DELETE answered with FILE_HAS_ASSOCIATIONS shows the uses, a yes sends `dissociate=true` and then the success toast, and a no sends nothing more and shows no success toast. In workbench-editor.spec.ts, a rename sends PATCH then PUT and no DELETE, and a PUT that fails after the rename leaves the editor at the new path with unsaved changes. The existing specs that expect PUT then DELETE, and the one where the old file would not go, change with it. Add a CHANGELOG line.

2. From S6.P3. In docs/CHANGELOG.md, limit the line that begins 'Deleting a file that is attached to a chat now always lists the message that carries it and asks again' to the deletes it is true of: the Files page, a document store in the Scriptorium, and the CLI. Check each of the three against its caller first. Drop 'always'. Do not claim it for Document Mode's delete, `doc_delete_file` or `doc_delete_blob`, which still delete without asking until S10.P15 (L193) lands and writes its own line. Documentation only; no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Gate | Phase | Fails on |
|---|---|---|
| `lib/database/repositories/realtime-declared.test.ts` | P8 | a repository with no topic and no reason |
| `lib/database/repositories/writes-announce.test.ts`, `architecture/unannounced-writes.json` | P8, P12 | a repository write that tells no one and is not listed; a stale entry |
| `lib/embedding/reembed-door.test.ts` | P2 | a full re-embed queued without the door |
| `lib/files/file-uses-from-messages.test.ts` | P3, P24 | a message use read from, or written to, link subjects |
| `web-gates/stored-file-delete-door.test.ts` | P27 | a file of the app that sends the `DELETE` of a stored file itself |
| `NAMESPACE_TOPICS` (type), `realtime/topic-map.test.ts` | P9 | a query namespace with no answer; an answer the map does not honour |
| `server/routes/no-route-realtime.test.ts` | P10, P11, P14 | `publishRealtime(` under `server/` |
| `CHAT_COLUMNS`, `MESSAGE_FIELD_ROLE` (types) | P11, P16 | a new chat or message field with no answer |
| `REFRESHERS` (type) | P13 | a new event or copy with a pair unanswered |
| `lib/process/cache-door.test.ts` | P15 | a cache of database facts that nothing can drop, or a second way to tell the child |
| `lib/derived/refresher-door.test.ts` | P18 | a refresh called by hand |

Paths are under `__tests__/unit/`. Each grep gate strips comments, and has a planted case that must fail. They run on S17.P5's `fence.ts`; P3's, which lands before it, is moved over by S17.P5.

Tests that decide on stored rows use real in-memory SQLite, not mocks: P3, P16, P17, P19, P20.

Checks on the scratch instance, with two browser windows on it. Each may be deferred (§6):

1. After P11: pause a chat and add a participant in one window; the other follows without a reload.
2. After P14: edit a character's `personality.md` in Document Mode; the character's page in the other window changes.
3. After P18: edit an old line in a chat with a summary; the summary is withdrawn before the next reply, and a search finds the new words.
4. After P20: rename a character with a few finished chats; search results show the new name when the queue is empty.

## 8. Decisions

### Owner decisions that bind this spec

- **D1, D12:** phases are committed as they pass. The run stops at the two migrations, S6.P16 and S6.P23, and at the high-risk diff of S6.P18.
- **D2:** `web/` is touched only where these changes need it (P7, P11, P22, P23).
- **D3:** an issue for each item of §4.1, closed by its phase.
- **D4:** defaults change: a repository must answer, a field must answer.
- **D5:** autonomous rooms move to the server process (S4.P17). P6 fixes the child's archive for as long as they are in the child.
- **D6:** `findAttachmentUses` and `getLinesVersion` throw on a failed read.
- **D7:** two windows saving one field is S5.P22 to S5.P25; P11 only makes the other window show the change.
- **D11:** not affected.

### Settled in this spec

| # | Choice | Reason | Overrule before |
|---|---|---|---|
| 1 | An edit to a character reaches running chats by itself, from the next reply | The recommended ruling. The help page already says "a turn or two". Cost: one missed prompt cache per running chat | S6.P5 |
| 2 | The identity stack is not stamped but no longer stored | Checking the stamp needs every input, and building from them is joining strings. A copy that is not kept cannot be stale | S6.P23 (P5 stands without it) |
| 3 | The Rebuild System Prompt button and its action go | It would do nothing | S6.P23 |
| 4 | Search & Replace leaves a covering summary when its class is not ticked, and says so | The recommended ruling. The operator ticks classes on purpose | S6.P22 |
| 5 | Renaming a character re-renders and re-embeds the chats it took part in, in the backfill lane | Without it, search shows the old name for ever. Cost: an embedding call for each chunk that names the character | S6.P20 |
| 6 | The compression is checked by a digest and not by a version or an event | It is exact, needs no migration, and does not throw a summary away when only the last reply is regenerated | S6.P4 |
| 7 | A new topic `chatSettings`, not a wider `chats` | `chats` is sent for every line. Reading the whole chat on each would be costly | S6.P11 |
| 8 | A chat judged safe is checked again after an edit or a delete, not only after new lines | The verdict is about words. Only instances that turned on summary classification pay | S6.P17 |
| 9 | The upgrade treats every existing copy as up to date | A re-render or re-classification of a whole instance on upgrade is a cost nobody asked for. Names that went stale earlier stay stale until the next render of that chat or the operator's archive refresh | S6.P16 |
| 10 | The counter and the stamps do not travel in backups or exports | They count this database's writes. An archive's verdict travels as its message count | S6.P16 |
| 11 | A refresher that fails never fails the write | The write is what the person asked for, and the stamp finds the copy | S6.P13 |
| 12 | No event is sent from the job child | The parent replays every write and is the one place where it has committed | S6.P13 |
| 13 | Imported chats keep the archive's dates and are indexed at once in the backfill lane | The recommended rulings. The work is S14.P3's and S7.P11's; this spec gives them `replayed` and `stampArrivedCopies` | S14.P3 |
| 14 | Link subjects that name a message are left in the table | After P24 only a character delete reads them (S11.P1), as a sign that a picture was made in a deleted chat and never as a use. Removing them would be a third migration, across two databases | S6.P24 |
| 15 | LLM logs have no topic | They are written with every call, and the cards that show them read again with the turn | S6.P8 |
| 16 | One table answers for each chat column: who is told, who owns it, whether `update` may write it | Three total tables over the same columns would have to agree | S6.P11 |

## 9. Outcome

### S6.P3 — 2026-12-28

L110 was reproduced and is fixed. Nothing was struck.

Landed as planned: `chats.findAttachmentUses` reads the messages' `attachments` strictly, in one statement for any number of ids. `getFileAssociations` asks it and has no `subjects` option. `dissociateStoredFile` takes the uses in place of `subjects` and `chatIds`, and changes exactly those messages. `chatsCarrying` and the subjects read before a forced delete are gone. No lookup under `lib/files/` reads a transcript. The writers of message subjects stay until S6.P24.

What counts as a use: a row of type `message`, in any chat, whose list holds the id. A list that is cut short, is not an array or was put in quotes counts when its text holds the id. A message whose own row or whose chat does not validate counts, and so does one whose chat is gone. The list a person sees calls such a chat "a chat that cannot be opened".

Departures:

- `findFileUses` stands beside `getFileAssociations` in `get-file-associations.ts` and also answers which message holds which file. The delete of a folder needs that for each file, and the answer a client gets (`FileAssociation`) keeps its shape.
- `ChatsRepository.findMessage(chatId, messageId)` came with this phase, with the contract S13 §5.3 gives it. `dissociateStoredFile` reads each message again just before it writes it, so that an edit made during the delete is kept, and the only other way to read one message is the whole transcript. A row that does not validate throws the validator's own error until S1.P9 has `InvalidRowError`.
- `linkId` is required in `dissociateStoredFile`. The null was for a `files` row that no link holds, which no caller passes.
- Neither method needed an entry in `method-classification.ts`: the `find` prefix makes both reads, and its guard test refuses an entry that repeats the prefix rule.
- `__tests__/helpers/chat-rows.ts` gives a suite the real chats repository over an in-memory database, as `character-rows.ts` does for characters.

The gate is a fence in `file-uses-from-messages.test.ts`, on `defineFence`, which had landed. It fails on a file under `lib/files/` that reads a link's subjects, or that compares a subject with a message id. `findPicturesOnlyIn` (S11.P1) will need an allowance.

What the guard does to an ordinary request: a forced delete of a file named by a message that does not validate, or whose list is damaged, goes ahead. That message is left as it is, and the log says so.

Left for later rows:

- `findExclusiveImagesForChats` and `findExclusiveImagesForCharacter` (`lib/cascade-delete.ts`) still judge a picture by its subjects: S11.P1.
- `subjectFacts` (`lib/research/pictures.ts`) names the chats a picture belongs to by its message subjects, so it does not name a chat that only attached the picture, and after S6.P24 it will name fewer. It belongs in that phase.

### S6.P26 — 2026-12-28

L357 (#1303), L359 (#1304) and item 4 were reproduced and are fixed. **L358 was reproduced and stays open**: the owner ruled on 2026-12-28 (D20) that the daily clean-up of a quiet chat may delete only superseded story backdrops and outfit avatars, and S11.P11, which rewrites the same function (`skipReason`), builds that rule. Nothing in that clean-up was changed.

Landed:

- **L357.** `DELETE /api/v1/chat-files/[id]` takes a file that is filed for a live chat, or that a message of a live chat carries. The id, the subjects, the chats and the messages are read strictly, so a failed read is a 500 and not a 404. The refusal of a file in use carries `filedForChats`. The plain "delete this photo" question covers a picture only when it is filed for that chat. Otherwise the second question lists the uses and says that the original goes. The clean-up of a missing picture uses the same route and says the same.
- **L359.** The sweep of unsent console uploads keeps an upload that a message names by the time it is settled, and takes it off the ledger.
- **Item 4.** `findAttachmentUses` unpacks a list only when every entry is text. Any other list is searched as text. It is still one statement.

Choices the entry left open:

- The dialog says that the original goes and still offers Delete. The answer comes from the server when the delete is asked, so it holds for every place the dialog is opened from, and the transcript carries nothing new.
- A file filed only for another chat is treated like one from a store: it is not this chat's own.
- `?action=tag` follows the same rule, because both ask the one function (`findFileChats`). It also reads the file's meta strictly now, so a failed read is a 500 and not "File not found".

What the guard does to an ordinary request: a picture uploaded to the chat or made in it is deleted on one question, as before. One whose only tie to the chat is a message now brings a second question.

The owner ruled on 2026-12-28 (D20), and S11.P11 built L358. What it was told: a picture of `generate_image` is stored under `tool/` in Lantern Backgrounds, and a backdrop under `generated/` or `story-backgrounds/`, so `generated-image-kind.ts` can tell them apart. For a picture that was filed again after an upgrade, a restore or an import it needs the folder from `filedFolderPaths`, as the chat gallery asks for it.

Left for later rows: a character's portrait opened from the avatar beside a message still offers Delete, and the route still answers "Chat not found" when no message carries the portrait.

### S6.P27 — 2026-12-28

L387 was reproduced and is fixed, and item 2 is done. Nothing was struck.

Landed:

- **The delete.** `WorkbenchLibrary.remove` goes through `StoredFileDelete`. A file in use brings the second question; a no leaves everything as it was and says nothing.
- **The rename.** `WorkbenchEditor.saveRenamed` renames the file with `PATCH { rename }`, reads it again, and writes the definition over it with the time it then has. If the text is not what was read before the rename, or the write meets a conflict, the editor asks whose to keep, at the new path. If the write fails, the editor stands at the new path with its changes unsaved.
- **The gate.** `stored-file-delete-door.test.ts` fails on a file under `web/src/app` (or `lib/library`, `lib/ui`, `lib/query`) that names a stored file's address and sends a `DELETE`. These two were the only ones left. `rehydrate-bundle-dialog.ts` is allowed: an archived character's bundle is outside every store, and nothing can be using it.
- **Item 2.** The three callers were checked. The Files page and the Scriptorium share `library-listing.ts`, which asks again. The CLI does not ask: it refuses, lists the uses and points to `--dissociate`, so the CHANGELOG line now says that.

Additions to the plan, both in `saveRenamed`:

- A rename whose answer was lost counts as done when the file is gone from the old path and found at the new one. Otherwise the next save would find the new name taken and go to a file that is not there.
- The definition is taken once, before the first request. The rename adds two requests before the write, and a name typed during them would have been written into a file named for the earlier one.

Left for later rows: a scenario deleted from its own page goes through the scenario door (`lib/scenarios/location.ts`), which does not ask what uses the file.

### S6.P4 (part) — 2026-12-30

Two edges of the phase have landed. L097 and the phase stay open: the check of a stored summary against the lines it covers is not built. An outside coding tool wrote this part from a brief.

- **The window.** `effectiveWindowSize` takes the number of lines the summary in force covers (`compressionDetails.compressedMessageCount`), and the window is every visible line after them. Before, a summary made under one Sliding Window Size and used under another left lines in neither the summary nor the window, or sent them in both. With an unchanged setting the window starts where it did. A summary that does not say what it covers is treated as before.
- **The wipe.** `wipe()` in `delete-service.ts` calls `clearCompressionCache()` beside the other in-memory copies it drops. A pass still running cannot store its summary afterwards, because `mayPersist` refuses one whose entry is gone.
- After the setting is changed, the new size takes effect when the next summary is made.
- Items struck: none.

### S6.P1 — 2027-01-01

L100 was reproduced and is fixed. Nothing was struck.

Landed as planned: `madeFrom` is required on every entry of `memoryIndex.upsert`. `reembedRow` passes the hash of the row it embedded, and answers null when the row had changed or was gone. `updateMemory`, the embedding job and the backfill pass their hash under the new name; the last two go through `storeMemoryVector`, which came with S4.P22, so there are four callers and not five. The digest revision passes `'written-together'`. Its update sets every field the vector is made from, and a test holds that.

Departures:

- **`applyFold` reads the survivor again when it did not take the new vector.** The field alone was not enough. An archived memory that a fold brings back is sent to the job child with its vector, and that was the one from before the edit. The same holds when the fold's embedding fails after an edit. If the row cannot be found again, no vector is handed on, and the job child is told to drop its copy.
- **A fold reads its target again, before it plans and before it re-embeds.** While the index holds vectors of another length (after a change of embedding profile), admission scores up to five rows by embedding each again, and it read them before that. An edit made in that time had three effects: the fold's vector was made with the old summary and refused, so the row's vector lacked the added detail; anchors that another writer had set were overwritten; and an archived memory brought back by a count alone was sent to the job child with its older vector.
- **A grep-test lets only `consolidation-writes.ts` say `'written-together'`.** The type cannot refuse it for a vector written alone.
- The option of `updateForCharacter` and the field of `StoreMemoryVectorRequest` keep the name `expectedTextHash`. The chunk repositories use the same name.

What the check does to an ordinary request: a fold whose survivor nobody touched stores its vector as before. A refused vector is not made again.

Left:

- Admission decides on the neighbours as it first read them. An edit made while they are scored does not make it decide again, so a memory can still be folded into one whose text has just changed. Nothing of the edit is lost, and the vector fits the combined text.
- For a digest that took a memory in, admission sends the job child the new vector after the Commonplace file is written. An edit in that time is overwritten in the child's copy only, until that copy is next dropped.

### S6.P2 — 2027-01-01

L102 was reproduced and is fixed. Nothing was struck.

Landed as planned: `queueFullReembed(profile)` in `lib/background-jobs/reembed-all.ts`, called by `reembedForNewDefault`, both full branches of `reembedAfterUpdate`, the `reindex` action at full scope, and step 24a of `restore`, which keeps its place. `reembed-door.test.ts` is the gate.

Departures:

- **The door marks the status rows pending.** Two of the callers did it before they queued the job. When nothing is queued nothing may be marked, or the count of pending items would never fall. A new default and a compact restore now mark them too, as the job itself does when it runs.
- **The door answers what it queued.** With no memories and no vocabulary, `reembeddingTriggered` is false, the `reindex` action says that nothing was queued (`jobId` is null), and the restore no longer says that search is being rebuilt.
- **A changed Built-in profile with a vocabulary and no memories is re-embedded with the vocabulary it has.** The refit queued before ended without doing anything, and the help pages kept the vectors of the earlier default.
- **A failed read of the vocabulary or the memories fails the request** and is not taken for none. Creating a profile logs it, as it does a queue that fails.
- **`queueMismatchedReembed` stands beside the door.** The `reindex` action at the scope `mismatched-dim` also calls `enqueueEmbeddingReindexAll`, which the gate's list did not allow for.
- **`POST /api/v1/system/jobs` refuses `EMBEDDING_REINDEX_ALL` for a Built-in profile with no vocabulary**, and names the refit. It was the one other way to start the same job. It was not in the plan.

What the door does to an ordinary request: a profile from a provider, and a Built-in one that is fitted, queue the same job as before.

Left:

- A compact backup restored with Import as New Data keeps a Built-in default's vocabulary, as before, and no refit follows by itself: the restored memories keep their dates, so the drift rule does not count the older ones. The help pages say to click Refit Vocabulary. Passing `refitBuiltin` at step 24a would do it without the click.
- The embedding profile editor shows its notice that re-embedding has begun for every new default, and not by the server's answer. With a Built-in profile and no memories it is wrong, as it was before. A create does not answer `reembeddingTriggered`; the notice needs that and a change under `web/` (D2). The help page says so.
- S5.P27 moves the callers in the profile routes into `saveProfile`.

### S6.P6 — 2027-01-01

L099 was reproduced and is fixed. Nothing was struck.

Landed as planned: `ParentInvalidateMessage` has the target `frozenArchive`. `invalidateFrozenArchive` tells the child through `dropChildFrozenArchive` (`lib/memory/recall/child-archive.ts`), whose one listener `startDispatcher` registers, and the child's `handleInvalidate` drops its copy.

Departures:

- **A deletion made by a job in the child was announced in neither process.** The entry says that `retireMemories` calls the door in the parent. In the child it buffers the delete and leaves the announcing to the dispatcher, whose hook ran for maintenance only. So the memories removed by Re-extract Memories, or by the pass that replaces automatic episodes after a scene close, stayed in the Memory Anchors of ordinary chats too. The dispatcher now drops the archives of every character a batch deletes memories of, once it has committed (`charactersLosingMemories`).
- **An archive read while its character's were being dropped is not kept.** The computation waits between its reads, and it stored what it had read before the change, after the drop. Its caller still gets it; the next turn reads again.
- `handleInvalidate` moved from `child-entry.ts` to `lib/background-jobs/child/cache-invalidation.ts`, because a test cannot load the entry. The targets have one type, `ChildCacheTarget`.
- The test is `__tests__/integration/lib/memory/frozen-archive-reaches-child.integration.test.ts`, on a real instance, and not a unit test beside the dispatcher.
- `invalidateAllFrozenArchives` does not tell the child. Only the wipe calls it, and the child is stopped then.

What the drop does to an ordinary request: the next turn of that character, in each of its chats, reads its archive again and misses the provider's prompt cache once. A turn's own memory writes drop nothing, as before.

Left, all as they were before:

- Three writes that fail partway announce nothing, in either process, although part of them has landed: `updateMemory` when a neighbour's link cannot be written after the edit, `retireMemories` when the delete fails for a second character, and a maintenance job that fails after some of its clusters were consolidated. S6.P13 moves these calls to events.
- A memory that an ordinary turn adds detail to keeps its earlier wording in the archives until they are next rebuilt. That is the rule of the archive.
- Left: #1664.

### S6.P7 — 2027-01-01

L103 was reproduced and is fixed. L113 was half done: since 2026-12-30 the uninstall route has published `themes`. The other window still showed the theme, because the list on the Appearance card is no query and nothing there listened. That half was reproduced and is fixed. Nothing was struck.

Landed as planned: the topic `all`, sent in a `finally` as the last act of `restore`, `deleteAllUserData` and `executeImport`. `queryKeysForTopic('all')` gives `ALL_REALTIME_PREFIXES`, and `RealtimeService.onTopic` runs every listener on it. `registerBundleTheme`, `unregisterTheme` and `forgetRefused` publish `themes`, and `hotLoadInstalledTheme` and the uninstall route no longer do.

Which writers of the whole instance announce:

| Writer | Announced |
|---|---|
| A restore, in both modes | `all` |
| Delete All Data | `all` |
| An import: a file, Summon From Lore's result, waking an archived character | `all` |
| The relink from a backup, which the CLI starts on a running server | `all`; it announced nothing before |
| The first-run seed | sends it, with no window open |
| Global Search & Replace | by its repositories' own topics, which miss updated characters: S6.P10 |
| The CLI's own database writes | cannot, and only run while no server does |
| A job | none writes the whole instance |

Departures:

- **The wipe itself announces nothing.** `WIPED_TOPICS` and the separate `apiKeys` are gone. A replace restore used to send them while the tables were empty, which is how a window came by an empty list.
- **`ALL_REALTIME_PREFIXES` holds every namespace with something of the instance**, and not only what a narrower topic reaches. Groups, tags, templates, scenarios and others were missing, so `all` would have left them stale. A reconnect reads them again too. `providerModels`, `helpDocs`, the rest of `system` and the dressing instructions in an open editor are left out, with the reasons in the file. `topic-map.test.ts` holds the list until `NAMESPACE_TOPICS` (S6.P9) derives it; that phase then needs an answer for `llmLogs`, which a wipe clears.
- **An open Salon reads its chat whole on `all` and when its socket comes back**: it forgets its transcript version, drops a read that set out earlier, and has the hinted reads wait. The Help conversation reads itself again.
- **`ThemeService` listens for `themes` and `settings`.** A theme or colour mode chosen in one window is worn in the others. A list that cannot be read leaves the one on show; before, it came back empty.
- `themeRegistry.dropUninstalled` is what the route calls. It announces a folder that the registry never held as well. A reload of the themes is announced once. `addSource` and `removeSource` publish `themes`. The topic goes without an id, which nothing read.
- The restore test is an integration test on a real instance, `whole-instance-writes-announce.integration.test.ts`.
- A restore whose backup cannot be read, or is refused before the wipe, sends nothing, and neither does a relink that matched nothing. An import that `preflightPreserveIds` refuses, and a Delete All Data that finds the jobs not suspended, send `all` with nothing written: harmless, one more reading.
- **A failed read of the themes or of the preference drops nothing.** At the start of a page each is read twice, once by `initialize` and once when the socket opens. An older answer is now dropped only when a newer one was answered, not when it failed.
- `topic-map.test.ts` holds the sentence of `help/settings.md` that names what another window does not show without a reload. A phase that gives tags, templates, prompts or plugins a topic changes that sentence with it.

What `all` does to an ordinary request: every window on screen reads its open views once more.

Left:

- A theme that is worn and is then installed again in a new version keeps its old CSS until a reload, in the window that installed it too.
- The dressing instructions of a wardrobe, when their editor is open in another window, are not read again.
- A tab of a chat that a wipe deleted stays open and says that the chat could not be refreshed. Any open chat whose reading fails after a reconnect says so too; before, the hinted read failed in silence.
- A chat whose first reading is still under way when `all` arrives ignores it, and can keep what it read just before the end until the next hint or reconnect. The socket's first opening runs the same listener, so remembering it would read every chat twice as it opens.
- A stored theme that cannot be worn is asked for again at each `settings` hint.
- The Help composer is off for the moment in which the conversation is read again; its text is kept.
- Left: #1677.

### S6.P5 — 2027-01-01

L098 was reproduced and is fixed. **L101 is struck:** on the base commit, adding a character the operator plays already dropped every stored stack of the chat in the same write, and the next prompt named the character. A test holds it. A chat whose stored stacks went stale before that was changed still sent the old `{{user}}`; that was reproduced with a stored stack, and it ends with this phase.

Landed as planned: `seatIdentityStack` in `lib/chat/context/seat-identity-stack.ts`, called by `buildTurnSystemPrompt` and `in-scene-voiced.ts`. The writers and the column stay until S6.P23. `getCompiledIdentityStack` has no reader left, and a fence in `seat-identity-stack.test.ts` fails on a new one.

Departures:

- **What follows the stack in system block 1 no longer names the voice chosen for the turn.** The stack was already the same for every voice, but the roleplay template, the story section, the standing instructions and the tool instructions were filled with whoever the operator was speaking as. So a switch of voice changed the prompt of every roleplay character, and the test of this phase failed on it. They now name the operator as with no voice chosen (`operatorOfThePrompt`). In a chat where a second voice is chosen at the time of the upgrade, these blocks change once; in every other chat the bytes stay.
- **The prompt picked in the restatement dialog is honored.** It was ignored whenever the seat had a stored stack. The rehearsal now builds the seat's stack under the picked prompt. The `subprompts` parameter of `generateInSceneVoicedLine` is gone, since the door resolves them.
- **An operator's character whose vault cannot be read keeps its name in the stack**, without its description, as `resolveUserIdentity` has it. A stored stack used to cover that case.
- **The note on a character's write to its own file says "live from your next turn" in the job child too.** It said that running conversations might keep the earlier version, which is no longer so.
- **The compiler keeps its own `buildStackFor`** and does not call the new function. The test that compares the two prompts would otherwise compare a function with itself.

What it does to an ordinary request: a turn reads the operator's character in a one-to-one chat, the disguise ledger once more, the seats of a room that are not present, and the subprompts of a seat that has some ticked. An edit misses the provider's prompt cache once in each running chat.

A Courier turn in delta mode is the exception, as it was before: its short bundle carries no system prompt, so the outside app keeps the old text until the person clicks **Use full context**. The Courier help page says so, and every help paragraph that promises an edit from the next reply links to it (`__tests__/unit/help/character-edits-reach-chats.test.ts`). The same test holds that no help page says a room keeps an earlier version.

Checked by a person still: on the scratch instance, edit the personality of a character in a running chat, send a line, and read the newest request in the LLM log. Its first system message has the new text.

Left:

- A chat where the operator plays nobody has "User" for `{{user}}` in the identity stack, and the name on the profile in the blocks after it. That is as it was for a chat with a stored stack. A chat without one (its caches collapsed while it was idle, a stack of another builder version, or a compile that failed) had the answer of `resolveUserIdentity` in both: the name and description of the operator's character when the instance has exactly one, and otherwise the name on the profile. It now has "User" in the stack.
- Subprompts that cannot be read are left out of that turn's prompt, with a warning. A stored stack covered such a failure.
- The `prompt` section of `self_inventory` builds its own copy of the prompt. It leaves out the subprompts and names the operator's first seat even when that seat is away.
- The Rebuild System Prompt button and its comment stay until S6.P23.
- Left: #1680.

### S6.P4 — 2027-01-01

The rest of the phase. L097 was reproduced and is fixed: on the base commit a stored summary, in memory and in the database alike, was used after a covered line was edited, replaced by a newer version, deleted (once the chat had grown again), inserted or re-attributed, and after every line was replaced under the same chat id. Nothing was struck.

Landed as planned: an entry holds `coveredCount` and `coveredDigest`, both required by type. `coverageOf` makes them from the lines a pass is given, before it runs, and `endOfCovered` compares them at each look-up and each time a reply asks whether a new pass is due. An entry without them is not used, and is cleared. The rules on `scope` and on an entry more than 50 messages behind stay. The rule that an entry may not count more messages than the chat has is gone, so a delete in the window keeps the summary.

What a turn does when the check fails: it drops the entry, in memory and in the database (only if it is still the stored one), and goes on as with no summary. If its prompt is over the budget it compresses on the spot, with the short time limit: one cheap-model call that the operator waits for, and a prompt-cache miss from system block 3 on. If that call fails, the lines are sent without a summary and packed into the budget, as before. The saved reply then starts the next background pass. A failed pass stores nothing. An answer cut off at the output limit is still taken for a whole one: that is L244, which S12.P17 closes at the door that all background calls share.

Departures:

- **The digest holds each line's seat.** §5.5 left it out, because the summarising model was given no names when it was written. Since #1587 it is. A re-attribution writes `participantId` and nothing else, so without the seat no re-attribution would have been noticed. §5.5 and the phase's test line are amended.
- **The turn and the look-up read a seat's rows through one function, `readSeat`.** The look-up only counted lines, so it left out the announcers' names, the frame of an established fact, the whisper marks with their names and the opaque wording. Compared word for word, no summary in a chat with any of these would have been found again. It moved out of `buildMessageContext` unchanged.
- **A tool result is compared by its whole text.** A result is cut short once enough replies follow it. By the letter of §5.5 (exactly what the model was given) each one that grows old would have dropped the summary.
- **Staff lines that a fresher copy replaces are not counted**: the running summary, the recalled conversations and Aurora's Core whisper. Every fold, about every five turns, deletes the first two and posts new ones, and each would have cost a compression that the operator waits for. `coveredCount` is therefore a count without them, and the look-up answers where the covered lines end in the chat as it stands. Which lines these are is one table, `lib/chat/snapshot-whispers.ts`, from which `sweepPriorWhispers` now takes its kinds. A snapshot that stood just before the window can be sent beside the summary that has absorbed it.
- **The stored summary and how far it reaches travel as one value**, `cachedCompression`, from the look-up to `compressTurnHistory`. The older placing by the message count, which the first part kept for a summary that does not say what it covers, is gone.
- An entry after which no line would be left to send word for word is not used. No pass is started while only replaceable Staff lines stand before the window, because its summary could not be used.

An ordinary request: a turn reads the seat's rows twice, and hashes the covered text once or twice. A chat whose Staff wording changes (a character joins who may not hear the Staff by name), or whose character is renamed while it has whispers in the covered part, makes its summary anew once.

Where else it runs: no job stores a compression. The pass is started by a saved reply in the server process, and never in an autonomous room. A room's turn in the job child does look one up. It reads the committed row with its own read-only connection and compares it in the same way; if it drops one, that write is buffered and the parent makes it when the turn lands. A disguise ledger that cannot be read costs that turn its stored summary, and nothing is cleared.

Left:

- L244, above.
- A character record that cannot be read for a moment leaves an announcer or a whisper's recipient unnamed for that reading, so the summary is made again once.
- A renamed character keeps its old name in a stored summary until the next pass, unless the chat makes it anew for another reason (above). A rename does not withdraw the running summary either.
- Left: #1687.
