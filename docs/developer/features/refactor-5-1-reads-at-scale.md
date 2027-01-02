# Refactor 5.1 — Reads at scale on one thread

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Spec S13 of the 5.1 backend refactor. Lets a read name the columns it needs, gives the transcript and the chat list narrow readers, makes a loop over many rows give the event loop a turn, reports it when something holds the loop, and puts a limit on the last waits that have none.

Line numbers drift, so sites are named by file and symbol. The other specs are S1 to S17; §3 says what each owns. The set is listed in the [index](refactor-5-1.md), and the order of work in the [runbook](refactor-5-1-runbook.md).

## 1. The problem

**A database read blocks the server.** The server is one thread, and `better-sqlite3` is synchronous. The repositories are `async`, but awaiting one only runs microtasks: no request, stream, Stop or health check is served in between. A loop of awaited repository calls looks cooperative and holds the whole server until it ends. `Promise.all(rows.map(async …))` is the same loop with a better disguise.

**A repository offers one shape of row: all of it.** `SQLiteCollection.find` reads every column and decodes it (JSON, brotli text, vectors). The base finders then run the full Zod schema on each row. So a count, a name or a flag costs whole rows. `QueryOptions.projection` is declared in `lib/database/interfaces.ts`, and nothing reads it. Each past fix wrote its own SQL: `findNamesByIds`, `findRoomTextMarks`, `findUnembeddedByMountPointId`, `listForBrowser`.

**The transcript has one reader.** `chats.getMessages` reads, decompresses and validates a whole chat. There is no "this message", no tail, no count of visible lines and no read without the text.

**`chats.findAll()` stands in for a query.** Callers load every chat with its state, scene and compiled prompts, then filter in JavaScript, although `chatType` and `projectId` are indexed.

**The cheap read often exists and is passed by.** `findChatIdForMessage`, `findNamedAttachmentIds`, `countMessagesByChatIds` and `countWithoutEmbedding` are each bypassed by a caller that needs exactly that.

### 1.1 Measures

Non-test files under `lib/` and `server/`. "Calls" are matching lines from `rg`, tests left out.

| Finding | Count | How counted |
|---|---|---|
| `.findAll…(` calls | 356, of which 61 are `connections.findAll()`, a small table | `rg` |
| `chats.findAll()` | 38, and one `findAllOrThrow()` | `rg` |
| …of those, filtered on the chat's type | 14 | `chatType` or a chat-type constant within 12 lines after the call |
| `chats.getMessages(` | 98 | `rg` |
| …of those, that need less than the whole transcript | about 42: 11 want one message, 6 a count, 1 a count and three lines, 5 the attachment ids, 6 the ids, 9 no text, 4 the last few lines | each call read with the lines after it; an estimate |
| …of those, inside a loop | 19 | syntax tree |
| `chats.findByCharacterId(` | 21 | `rg` |
| `docMountFileLinks.findByMountPointId(` | 37, in 24 files. Its columns include `extractedText`. Four of those files read the text from these rows. | `rg`, then `rg extractedText` |
| `memories.findByCharacterId(` / `memories.searchByContent(` | 20 / 6. Both decode every vector, and neither takes a limit. | `rg` |
| Repository calls inside a loop or a `map`, `flatMap` or `forEach` callback | 623, of which 382 are reads by name and 13 sit in a loop that yields | syntax tree over 2,750 files; the receiver is `repos`, `*Repos` or `getRepositories()`. Many are small loops. Calls through a helper are not seen. |
| Private copies of `yieldToEventLoop`, besides the one in `lib/utils/sleep.ts` | 3, and 11 inline `setImmediate` yields in loops (10 in `lib/startup`, 1 in `lib/memory/maintenance`) | `rg` |
| Anything that measures the event loop's delay | none | `rg` for `monitorEventLoopDelay` and `eventLoopUtilization` |
| Bare `fetch(` on the server with no limit | 2 | `rg`, read by hand |

Three measurements, from scratch scripts on an in-memory database. Real disks and rows will differ.

| Work | Today | As designed here |
|---|---|---|
| Find the digests that name 30,000 doomed memories | about 21 s (600 statements of 36 ms) | 18 ms, one statement |
| The same for 10,000 | about 2 s | 5 ms |
| Count the chats of 200 characters over 1,000 chats | 328 ms, before any row is decoded | 5 ms, one statement |

Everything else in this spec was read and not timed.

### 1.2 The filed issues this explains

- Class Blocking: #965, #966, #976, #1031, #1077. Each was one loop or one read, fixed by hand.
- Earlier per-write or quadratic scans named in comments: #442, #698, #703, #989.

## 2. Goal

- A read can name its columns. Heavy columns are declared once, and a listing does not read them.
- A transcript is read by what is wanted from it. `getMessages` is for a caller that needs every line, and the list of those callers only shrinks.
- The chat row's counters are counted in SQL. A failed count never stores a zero.
- Chats are listed through one door that filters, sorts and pages in SQL.
- A loop over rows whose number the user controls yields by elapsed time, through one helper.
- When something holds the event loop, the log names what was running.
- A store is asked about its paths without reading its files' text.
- On the large tables there is no `findAll`.
- No server request to the outside waits without a limit.
- Each rule has a gate that fails on the next bypass.

## 3. Non-goals

| Not here | Owner |
|---|---|
| What a read does when it fails, and the error for a damaged row | S1 (S1.P9). New reads in this spec throw. |
| Which characters use a picture (`characters.findPictureUsers`) | S1.P2. S13.P4 adds no lookup of its own. |
| The synchronous table layer and its own `select` with columns; the table registry | S3 (S3.P10, S3.P5). §5.2 says how the two meet. |
| Which jobs run in the server, and the limits on them there | S4 (S4.P15 to S4.P18). It reads the monitor of S13.P13. |
| Request bodies, error codes, one route family for the three consoles | S5 (the family is S5.P20) |
| Which messages use a file: `chats.findAttachmentUses` and the rule for what is a use | S6.P3 |
| The stored identity stack and its column | S6.P5, S6.P23 |
| Replaying a transcript on import, restore and Continue Elsewhere, and its quadratic cost | S7 (S7.P32, S7.P11, S7.P12) |
| Which pictures a character delete may take (`findPicturesOnlyIn`); the shape of that delete | S11.P1, S11.P19 |
| A time limit and Stop for a plugin's tool | S12.P9 |
| Backup and export as streams that never hold everything in memory | S14.P26. The walker in §5.5 and the batches in §5.2 are there for it. |
| Moving the CLI's own SQL | S16.P13 |

Also left out, with the reason:

- **Worker threads.** Reads on another thread would need a second connection and a way round every cache. The work here is waste, and removing it is cheaper.
- **A limit on how many characters' vectors stay in memory** (`VectorStoreManager`). Evicting a store means decoding it again at the next turn, which is itself a block. It wants a measurement first.
- **Vaults in the character list.** `GET /characters` answers descriptions, prompts and scenarios, which live in vault files. Leaving them out changes what the client gets.
- **A cached count.** Counts stay queries. No new counter columns.
- **A limit on a folder store's drive that does not answer.** A file call that hangs cannot be cancelled in Node. S13.P10 covers requests to the outside only.

## 4. Known state

**Measured:** the three rows of the second table in §1.1. **Everything else is traced**: read in the code, with the call followed from a route or a turn.

**Already right.** `searchMessagesGlobal` decodes text only for the rows it returns. `findByCharacterIdInBatches` pages by id. `safeFetch`, the provider budgets and the stall watchdog cover the main outbound paths. The page of a character's chats is cut before transcripts are read.

### Items

| Id | Severity | Title | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L250 (#1191) | high | The character list scans and loads chats once per character to show a count | `server/routes/v1/characters/handlers/get.ts` `handleGet` | traced; the query measured | S13.P1 |
| L260 (#1192) | medium | The chats export picker compares every memory with every chat | `lib/system-tools/export.ts` `handleExportEntities` | traced | S13.P1 |
| L258 (#1432) | medium | Deleting or archiving a character with tens of thousands of memories stops the server for many seconds | `lib/database/repositories/memories.repository.ts` `findDigestsContainingMembers` | run (scratch benchmark) | S13.P2 |
| L259 (#1211) | medium | Each posted line re-reads the whole chat, and a failed re-read stores a message count of zero | `lib/database/repositories/chats-messages.ops.ts` `addMessage`, `deleteMessagesByIds` | traced | S13.P3 |
| L252 | high | Deleting one filed picture decodes every message of every chat | `lib/files/get-file-associations.ts` `getFileAssociations`; `lib/files/dissociate-stored-file.ts` | traced | S13.P4 (#1519) |
| L254 | medium | Opening the character delete dialog reads every one of its chats in full | `lib/cascade-delete.ts` `findExclusiveImagesForChats` | struck: its test passed before the change (S11.P1 had fixed it) | S13.P4 |
| L256 (#1349) | medium | Console and help chat lists read every transcript to show counts | `handleList` in `server/routes/v1/brahma-console/route.ts`, `help-chats/route.ts`, `calliope/route.ts` | traced | S13.P5 |
| L251 (#1186) | high | Global search loads every matching memory of every character, vectors included | `server/routes/v1/ui/search/route.ts` `GET` | traced | S13.P6 |
| L257 (#1361) | medium | Recall loads every memory that mentions an anchor name, on each turn | `lib/memory/recall/gather.ts` `gather`, `gatherText` | traced | S13.P7 |
| L255 (#1363) | medium | A conversation search decompresses the text of every chunk to return about ten | `lib/scriptorium/conversation-search.ts` `searchConversationChunks` | traced | S13.P8 |
| L253 | medium | Searching a character's conversations decompresses all their messages in one statement | `lib/database/repositories/chats-search.ops.ts` `findChatIdsWithMessageText` | traced | S13.P9 (#1651) |
| L261 (#1445) | low | Two outbound requests have no time limit | `lib/tools/handlers/web-search-handler.ts` `executeSerperFallback`; `server/routes/v1/plugins/route.ts` `searchNpm` | traced | S13.P10 |
| L262 | low | Listing a message's memories reads every chat until it finds the message | `server/routes/v1/memories/route.ts` `getMemoriesByMessage` | traced; no caller in `web/` or the CLI | S13.P11 (#1513) |
| L263 | low | A chat's LLM log list reports 500 as the total and has no second page | `server/routes/v1/llm-logs/route.ts` `GET` | traced | S13.P12 (#1601) |
| L314 (#1244) | low | Search says it is showing all 100 results when more messages or documents match | `server/routes/v1/ui/search/route.ts` `GET` | traced | S13.P29 |
| L315 (#1245) | low | The Almanack can report a computer's short sleep as Quilltap's longest pause | `lib/process/event-loop-delay.ts` | traced | S13.P29 |
| L371 (#1415) | low | A memory whose summary matches a search except for the case of an accented letter is labelled a summary match but sorted as a content match | `lib/database/repositories/memories.repository.ts` `searchSummaries`; `server/routes/v1/ui/search/route.ts` `GET` | traced | S13.P15 |
| L405 (#1332) | low | The Almanack can still report a computer's short sleep as Quilltap's longest pause when the server was busy just before it | `lib/process/event-loop-delay.ts` `startHeldLoopReports` | traced | S13.P34 |

### Further candidates, not verified

| Candidate | Site | Status | Where it is dealt with |
|---|---|---|---|
| `POST /memories?action=embeddings` calls a provider once per memory inside the request; its two siblings load every vector to count | `lib/memory/index-store/backfill.ts` `generateMissingEmbeddings`; `memories/route.ts` | unverified | S5.P12 retires all three. S13.P23 converts what still calls the function. |
| The recent-documents list, a lookup by path and one by folder read the whole table | `lib/database/repositories/chat-documents.repository.ts` | confirmed | S13.P15 (done) |
| A new character's chats are loaded to count them, and there are none | `server/routes/v1/characters/handlers/post.ts` | confirmed | S13.P1 (done) |
| The Commonplace list with a search term reads every row, vectors included | `memories.repository.ts` `findByCharacterIdPaginated` | unverified | S13.P23 |
| Reindex and refit load every memory with its vector to read an id or a text | `embedding-reindex.ts`, `embedding-refit.ts` | unverified | S13.P23 |
| A failed npm search reads as "no plugins found" | `searchNpm` | confirmed (#1445) | S13.P10 (done) |
| Moving a folder in a database store holds the server for every file in it | `lib/mount-index/database-store.ts` `moveDatabaseFolder` | unverified | S13.P25 |
| Un-embedded chunks are measured in one statement that decodes each | `lib/startup/reconcile-conversation-rendering.ts` | unverified | S13.P24 |

## 5. Design

### 5.1 Where things live

| File | Layer | What |
|---|---|---|
| `lib/utils/for-each-row.ts` (new) | core | the yielding walker (§5.5) |
| `lib/process/event-loop-delay.ts` (new) | core | the monitor (§5.6) |
| `lib/database/heavy-columns.ts` (new) | data | `HEAVY_COLUMNS` and `lightColumns`, read from the table registry (§5.2) |
| `lib/database/repositories/chats-transcript.ops.ts` (new) | data | the transcript reads (§5.3) |
| `lib/database/repositories/chats-list.ops.ts` (new) | data | the chat list door (§5.4) |
| `lib/chat/chat-activity.ts` | orchestration (as today) | `VISIBLE_MESSAGE_FILTER` beside its twin |

No entry of `architecture/layers.json` changes. Every new repository method begins with `find`, `list`, `count` or `read`, so `classifyRepositoryMethod` already calls it a read, and the job child and the dry scope need nothing. This spec adds no table, and one index if S13.P27 is needed. No phase here edits `lib/backup/restore/restore.ts` or adds a step to the restore.

### 5.2 Reads that name their columns

On `AbstractBaseRepository`, protected, so that a route cannot write a filter:

```ts
/** Rows holding only `columns`, decoded and validated for those columns alone. Throws on a failed read. */
protected selectColumns<K extends keyof T & string>(
  columns: readonly K[], filter: TypedQueryFilter<T>, options?: QueryOptions,
): Promise<Pick<T, K>[]>

/** The same, a page at a time, in id order. Throws on a failed read. */
protected readInBatches<K extends keyof T & string>(
  columns: readonly K[], filter: TypedQueryFilter<T>,
  options?: { batchSize?: number; onSkipped?: (row: SkippedRow) => void },
): AsyncGenerator<Pick<T, K>[], void, unknown>
```

- Both are thin calls of S3.P10's `Table.select` with `columns`, so a column that was not named is neither read nor decoded. A name that is not a column throws.
- Validation uses `schema.pick(columns)`, built once per set and kept. The large tables' schemas are all plain objects, so `pick` works. A row that fails to decode or to validate is treated as S1 says for a listing: left out, with one warning per read. A caller that must account for every row passes `onSkipped` (S1.P10's `SkippedRow`), which is how a backup's pages name their gaps.
- `readInBatches` is `memories.findByCharacterIdInBatches` made general. It pages by `id > last`. It decides that it is done by the number of raw rows, before anything is left out. A row added or removed meanwhile cannot shift a page.
- `QueryOptions.projection` is deleted.

**Heavy columns** are named once, as a `heavy` list on the table's definition in S3.P5's registry. `HEAVY_COLUMNS` reads them from there:

| Table | Columns |
|---|---|
| `chats` | `compiledIdentityStacks`, `sceneState`, `state` |
| `chat_messages` | `content`, `opaqueContent`, `rawResponse`, `reasoningContent`, `reasoningSegments`, `debugMemoryLogs`, `pendingExternalPrompt`, `pendingExternalPromptFull` |
| `memories` | `embedding` |
| `conversation_chunks`, `doc_mount_chunks` | `content`, `embedding` |
| `doc_mount_file_links` | `extractedText` |
| `llm_logs` | `request`, `response` |

`compiledIdentityStacks` leaves the list with its column, in S6.P23.

`lightColumns(table)` gives the rest. A list method selects light columns, and adds a heavy one by naming it.

**Before that.** S13.P1 to S13.P9 land before the table layer. The narrow reads they add are SQL in their repository, as `findNamesByIds` is today. S13.P15 puts them on `selectColumns`. When S3.P20 to S3.P22 convert a repository, these methods do not change.

### 5.3 The transcript reads

On `ChatsRepository`, from `chats-transcript.ops.ts`. All throw on a failed read. `findMessage` answers null only for a line that is not there; one that does not validate throws S1.P9's `InvalidRowError`.

```ts
findMessage(chatId, messageId): Promise<ChatEvent | null>
findSwipeGroup(chatId, swipeGroupId): Promise<MessageEvent[]>
findTail(chatId, { limit, before?, where? }): Promise<ChatEvent[]>     // oldest first
findMessageHeaders(chatId): Promise<MessageHeader[]>                   // every event, no text
findMessageIds(chatId): Promise<string[]>                              // in transcript order
countVisibleMessages(chatId): Promise<number>
countVisibleByChatIds(chatIds): Promise<Map<string, number>>
countAttachmentsByChatIds(chatIds): Promise<Map<string, number>>
findAttachmentIdsInChats(chatIds): Promise<{ ids: string[]; unreadable: string[] }>
```

- `MessageHeader` is a `Pick` of the message without its heavy columns, and `isParked`, worked out in SQL from whether `pendingExternalPrompt` is set. The turn state of S7.P24 needs that to pass over a seat with a parked Courier turn. A caller that turns out to need text does not compile.
- `findTail`'s `where` is a closed set: `'any'`, `'visible'`, `'spoken'`, or a staff sender with a kind. `before` is a place (`createdAt`, `id`), so a caller can go further back.
- A caller that wants "the last 20 lines the room heard" cannot say that in SQL, because `extractRoomConversation` decides it. It uses `readTailUntil(chatId, enough)` in `lib/chat/transcript-tail.ts`. That reads tails of 60 and goes back until `enough(events)` says so, or the chat ends.
- `findAttachmentIdsInChats` gives every id the lines of these chats name, in one query with `json_each`. A message whose list is damaged is named in `unreadable`, and gives no ids. It says nothing about use: which messages use a file is S6.P3's `findAttachmentUses`, and this spec adds no second answer.
- `getMessages` keeps its name and its meaning: every event, in order.

**Two readers keep the whole transcript on purpose:** the seat view in `conversation-search.ts` and the one in `read-conversation-handler.ts`. `heardBySeat` tells an old running summary by its first words. A header without text would let a character read a summary it must not see.

**The gate** is `__tests__/unit/architecture/whole-transcript-reads.test.ts` with `architecture/whole-transcript-reads.json`: a count per file of `chats.getMessages(` calls. A count above the entry fails. So does one below it, so the entry is lowered in the change that earns it. Each entry that remains after P19 carries a reason.

### 5.4 The chat list door

On `ChatsRepository`, from `chats-list.ops.ts`:

```ts
interface ChatListQuery {
  ids?: readonly string[]
  types?: readonly ChatType[]              // 'salon' also matches a row with no type
  exceptTypes?: readonly ChatType[]
  projectId?: string
  characterId?: string                     // any seat, as findByCharacterId
  runStates?: readonly AutonomousRunState[]
  hasSchedule?: boolean
  tagId?: string
  exceptTagIds?: readonly string[]         // on the chat, or on a character seated in it
  order?: 'activity' | 'created'           // newest first; id breaks ties
  limit?: number
  offset?: number
}
type ChatListRow = Omit<ChatMetadata, HeavyColumn<'chats'>>

listRows(query: ChatListQuery): Promise<ChatListRow[]>
countRows(query: Omit<ChatListQuery, 'order' | 'limit' | 'offset'>): Promise<number>
countByCharacterIds(characterIds: readonly string[]): Promise<Map<string, number>>
countByTagIds(tagIds: readonly string[]): Promise<Map<string, number>>
listTitles(query: ChatListQuery): Promise<Array<{ id: string; title: string }>>
```

- `HeavyColumn<'chats'>` is the type of §5.2's list, so `ChatListRow` names no column itself. The stored identity stack has gone by then, with S6.P23.
- One builder makes the filter for `listRows`, `countRows` and `listTitles`, so a page and its total cannot disagree. `llm-logs.repository.ts` already works this way (`scopeFilter`).
- `activity` is `COALESCE("lastMessageAt", "createdAt") DESC`, the SQL twin of `byChatActivityDesc`. A test sorts the same rows both ways.
- **Title search stays in JavaScript**, over `listTitles`. SQLite folds only the letters A to Z, and today's search folds accented letters too. Titles are small.
- `exceptTagIds` moves `filterChatsByExcludedTags` into SQL, so a page is cut after the filter and holds as many chats as was asked for.
- `countByCharacterIds` is one pass over `participants` with `json_each`. It counts a chat once for a character, as `findByCharacterId` does.

**Whole-table reads.** On `chats`, `memories`, `conversation_chunks`, `doc_mount_chunks`, `doc_mount_file_links`, `llm_logs`, `background_jobs` and `embedding_status` there is no `findAll`. A caller that needs every row uses S1.P10's `readEvery()`, which says what it had to skip. The strict twin of `findAll` has gone by then, with S1.P28. The eight repositories declare:

```ts
/** Not on this table: it may hold a hundred thousand rows. See listRows, or readEvery. */
override findAll(this: never): Promise<T[]> { throw new Error('…') }
```

A call then fails to compile ("the 'this' context … is not assignable to … 'never'"). This was tried with the project's TypeScript. `whole-table-reads.test.ts` holds the callers of `readEvery()` on those tables to a list with reasons: backup, export of everything, delete-all, Search & Replace, and the full reindex.

### 5.5 Walking many rows

```ts
/** Runs `fn` for each row, one after another, giving the event loop a turn whenever about `budgetMs` has passed. */
export async function forEachRow<R>(
  source: Iterable<R> | AsyncIterable<R> | AsyncIterable<readonly R[]>,
  fn: (row: R, index: number) => void | Promise<void>,
  options?: { budgetMs?: number; signal?: AbortSignal },     // 10 ms
): Promise<number>
export async function mapRows<R, O>(source, fn, options?): Promise<O[]>
```

- It yields by time and not by count. Fifty rows may be nothing or half a second.
- It stops at the next row when `signal` fires, and throws what the signal carries.
- An error from `fn` ends the walk. A caller that wants to go on catches inside `fn`.
- **A yield lets others write.** Whatever `fn` writes, it reads again first, with no yield between. The rules file says so, and points at `replaceInMessages`, which already does it.
- One statement cannot yield. A read that may be large is split into batches, by `readInBatches` or by owner.
- `yieldToEventLoop` stays for the few places that are not loops over rows. The three private copies and the eleven inline yields go.

**The gate** is `__tests__/unit/architecture/row-loops.test.ts` with `architecture/row-loops.json`. It walks the syntax tree as the count in §1.1 did and finds repository calls inside a plain loop or a `map` callback. The file holds, for each source file, how many there are and, where they stay, why they are small ("seats of one chat"). A new one fails until it goes through `forEachRow` or the entry says why not. So the choice is seen in the diff. `chats.addMessage(` in `lib/import` or `lib/backup` is refused by S7.P12's gate.

### 5.6 Seeing a held event loop

```ts
export interface LoopDelay { p50Ms: number; p99Ms: number; maxMs: number }
/** Measures from now until `stop()`. Several may run at once. */
export function watchEventLoopDelay(): { read(): LoopDelay; stop(): LoopDelay }
/** Marks work as open under `label` until it settles, so that a held loop can be put down to it. */
export function runOperation<T>(label: string, work: () => Promise<T>): Promise<T>
export function startHeldLoopReports(options?: { warnMs?: number; everyMs?: number }): () => void
```

- `watchEventLoopDelay` wraps Node's `monitorEventLoopDelay`. S4.P15 uses it for each job that runs in the server, and S4.P18's measurement reads it.
- `startHeldLoopReports` runs a timer every 100 ms, unref'd. When it fires late by `warnMs` (250) or more, it logs a warning: how long, and the operations that were open. At 100 ms or more it logs at debug. The same set of labels is reported at most once in ten seconds, with the number left out.
- The timer cannot know which open operation held the thread, so the line says "open while the loop was held" and lists them, longest open first. When one is open, that is the one.
- `route()` in `server/app.ts` runs each API request under its method and route pattern, never the query string. A job that runs in the server runs under its type (S4.P15). A maintenance pass and a start-up phase run under their names. The registry holds what is open and nothing else, in a `processSingleton`.
- The server starts the reports with its background services, and stops them at shutdown. The job child starts them at debug only: a block there holds a job and not the server.
- The Almanack gets one line: the longest hold since start, and what was open.

250 ms is also the limit at which S3.P10's unit of work warns, so the two lines agree.

### 5.7 A store's paths

`docMountFileLinks.findByMountPointId` becomes three methods:

```ts
listLinks(mountPointId, { under?, limit?, afterPath? }): Promise<LinkListing[]>   // no extractedText
listPaths(mountPointId, { under? }): Promise<StorePathRow[]>
listLinksWithText(mountPointId, { under? }): Promise<DocMountFileLinkWithContent[]>
```

- `LinkListing` is `Omit<DocMountFileLinkWithContent, 'extractedText'>`, selected with `LINK_FILE_COLUMNS_WITHOUT_TEXT`, which exists.
- `StorePathRow` is `id`, `relativePath`, `folderId`, `fileType`, `source`, `lastModified` and the three `allow` flags. It joins the content row for `fileType` and `source` only.
- `under` is a folder. It becomes a range on the unique `(mountPointId, relativePath COLLATE NOCASE)` index and is checked again with `isInsideStoreFolder`, so `Notes` never holds `Notes-archive/`.
- The four that read text (`photo-handlers.ts`, `operator-form/resolve.ts`, `user-gallery-service.ts`, `character-gallery-service.ts`) use `listLinksWithText` with the album folder as `under`. S9.P16 gives album records a table and removes this method, which then has no reader.
- `findByMountPointId` is deleted from this repository. The `list` of S8.P27's store interface is built on `listLinks`, and S10.P13's enumerator on that `list`.

### 5.8 Waits

- `searchNpm` and the Serper fallback go through `safeFetch` with 15 seconds and a size limit.
- **The gate** is `__tests__/unit/architecture/bare-fetch.test.ts`. In `server/` and in `lib/` outside the ui layer it fails on a `fetch(` call that has no `signal`, except on a list with reasons. The list holds client code that sits in a lower layer (`fetch-helpers.ts`, `query/fetcher.ts` and the like) and the plugin templates in `lib/cli-core`.
- **`callHost` gets no limit.** Some calls are long by nature (`reapplyEmbeddingProfile`). The child ends when its channel does, so a call cannot outlive the server. It logs a warning at 60 seconds with the method, and again when the answer comes.

### 5.9 What the fixes do

**Digests (L258).** One statement per holder, for all ids:

```sql
SELECT id, characterId, consolidatedFrom FROM memories
 WHERE characterId = ? AND consolidatedFrom IS NOT NULL AND consolidatedFrom <> '[]'
   AND json_valid(consolidatedFrom)
   AND EXISTS (SELECT 1 FROM json_each(memories.consolidatedFrom) WHERE value IN (…))
```

This is the form `removeRelatedMemoryIdsEverywhere` and `findIdsLinkingTo` use. The list of ids goes through `sqlInList`. The lookup runs one statement per holder and does not yield between holders: `retireMemories` plans by these reads and then deletes, and the reads and the delete must see one state. In a turn between two holders a consolidation could give a digest already read as empty a living member, and the digest would be deleted, or write a new digest that names a memory about to go. One statement takes about 12 ms on 30,000 memories, so a turn would gain nothing.

**Counters (L259).** `VISIBLE_MESSAGE_FILTER` sits beside `countsAsVisibleMessage`, in `lib/chat/chat-activity.ts`, and a test holds the two equal over every type and role. `addMessage` and `deleteMessagesByIds` count with it, and S7.P11's replay door uses the same constant. If the count cannot be read, `messageCount` is left out of the update and the failure is logged as an error; the line is already saved. S3.P16 later puts the line and its counters in one unit of work, and from then on a failed count undoes both. The delete also reads `lastMessageAt` strictly and leaves it alone on a failure. `conversation-render.ts` removes a chat's chunks only when a strict count of its rows says there are none. It no longer trusts the stored number.

A row that does not validate is now counted. It was not before. It is still a line of the chat.

**Global search (L251).** `memories.searchSummaries({ query, limit, offset })` answers one page over every holder: `id`, `characterId`, `summary`, `importance`, `source` and the two dates. Rows whose summary holds the words come first, then those where only the content does, each newest first: the order `rankMatch` and `compareResults` give now. `countSummaryMatches(query)` gives the total. Both leave out a memory whose character is gone. The other types read light rows: names by `findNamesByIds`, chats by `listRows({ exceptTypes: ['calliope'] })`. Characters are hydrated only when they are searched, because a description lives in the vault.

**Recall anchors (L257).** `memories.countByContent(characterId, phrase, { hotOnly })` chooses the anchors. `findIdsByContent` then gives the ids of the chosen ones, and `memoryIndex.search` with `includeIds` scores them. No row is read for this. The relevance floor is applied before the hits join the pool, since `score` would drop them later anyway; a search with a date window keeps them, because the window may relax the floor. At most the best 500 join. Rows are then hydrated without their vectors.

Without a vector, `gatherText` reads at most 500 rows per phrase or word, most important first. `unindexedNeighbourHits` in `lib/memory/admission/neighbours.ts` works out its overlap on ids and loads the few it picks.

**Conversation search (L255).** `conversationChunks.readVectorsForChats(chatIds)` gives `id`, `chatId` and `embedding`, in batches. Scoring runs through `forEachRow`. Full chunks are loaded in groups of `limit`, as `selectHeardHits` walks down the ranking. The boost for an exact phrase needs text. The phrase is looked up in the message index, the chunks that hold those messages are loaded, and `containsLiteralPhrase` decides, as today. A phrase the index cannot serve is looked for by walking the text in batches with yields.

**The Conversations tab (L253).** `chats.findChatIdsMatching(text, chatIds)` asks the message index (`buildFtsMatchExpression`), as the search bar does. The scan by substring stays for Search & Replace, which must find part of a word. It takes chats in groups of 20 with a yield between groups.

**LLM logs (L263).** `LLMLogListScope` gains `{ kind: 'chatWithMessages'; chatId; messageIds }`, so the page and the count come from one filter in SQL. The ids come from `findMessageIds`. `findAllForChat` goes.

### 5.10 The five questions

1. **What can change while this runs?** Every yield is a new gap. A walk decides on a fresh read before each write (§5.5). A page by id is not moved by an insert or a delete.
2. **What if a step fails?** New reads throw. A counter that cannot be read is left as it was. A file whose uses cannot be read is not deleted.
3. **Who else reads or writes this?** Which messages and which characters use a picture have one method each, owned by S6.P3 and S1.P2, and S13.P4 calls them. The visible-line rule has one function and one SQL twin, held equal by a test. List filters and their totals share a builder.
4. **Where else does this run?** The narrow reads work in the job child, whose reads pass through. The monitor there only logs at debug. A row from an old version may have no `chatType`; `'salon'` matches it.
5. **Zero, two, many, huge, slow?** An empty id list answers empty without a query. A very long one goes through `sqlInList`. A single row can still be large, and one statement cannot yield; the monitor finds those.

## 6. Phases

Every phase leaves `npm run lint`, `npx tsc`, `npm run typecheck:tests` and the unit and integration suites green. A phase with flag B adds a CHANGELOG line under Fixes. Tests that count statements wrap the connection's `prepare` in a real in-memory database; they never assert a time.

### Fixes that need nothing built

**S13.P1 — Counts come from one query.** Flags B. Closes L250, L260. Size small, risk low.
- What: `chats.countByCharacterIds` and `memories.countByCharacterIds`. The character list, the character's default answer and its stats, and the create route use the first. Both picker cases in `handleExportEntities` use grouped counts (`memories.countByChatIds` exists); the chats case no longer loads characters. `help-docs?action=chat-count` counts in SQL.
- Needs: nothing.
- Test first: `__tests__/unit/server/routes/v1/characters/character-list-counts.test.ts`, on real in-memory SQLite: 30 characters over 40 chats give the counts of today with one statement on `chats`; a character in two seats of one chat counts once (L250). `__tests__/unit/lib/system-tools/export-entities-counts.test.ts`: the picker's numbers are right, no statement selects `embedding`, and the number of statements does not grow with the chats (L260).
- Gate: none yet; P15 adds one for `.length` on a list read only to be counted.
- Before it: the first by-hand pass of §7, for the numbers to compare with. It may be deferred.
- Docs: `data-and-jobs.md` (Repositories). CHANGELOG.

**S13.P2 — A digest is found by one scan.** Flags B. Closes L258. Size small, risk medium.
- What: `findDigestsContainingMembers` as in §5.9: one statement per holder, without yielding between holders, because the planning reads of `retireMemories` and its delete must see one state.
- Needs: nothing. S1.P3 takes this method's fallback away; the two touch different lines, and whichever is second keeps the other's.
- Test first: a new case in `memories-repository-reads-real-sqlite.test.ts`: with 1,000 members the method runs one statement per holder (20 on HEAD), and with two holders no turn of the event loop falls between the two statements. It finds the digests the old form found, over a table with an empty list, a list that does not parse, a member named twice and two holders.
- Also: `retire-memories-unlink.test.ts` passes unchanged.
- Docs: `memory.md`. CHANGELOG.

**S13.P3 — Posting a line counts in SQL.** Flags B. Closes L259. Size small, risk medium.
- What: `VISIBLE_MESSAGE_FILTER` in `lib/chat/chat-activity.ts`, beside `CHARACTER_AUTHORED_MESSAGE_FILTER`. This phase owns it. `addMessage`, `deleteMessagesByIds` and `conversation-render.ts` as in §5.9.
- Needs: nothing. S7.P32, S7.P11 and S3.P16 need this phase and use the filter and the count. S3.P16 changes the test of a failed count, because the line then goes with it.
- Test first: `__tests__/unit/lib/database/repositories/chats-messages-count-real-sqlite.test.ts`. Adding a line to a chat of 200 selects no `content`. A count that fails leaves `messageCount` and `lastMessageAt` as they were, for an add and for a delete, and the line is saved. (S3.P16 later puts the line and its count in one transaction and changes this case: a count that fails then refuses the line.) The filter equals `countsAsVisibleMessage` for every type and role. `__tests__/unit/lib/background-jobs/conversation-render-unreadable.test.ts`: a chat whose transcript cannot be read and whose stored count is 0 keeps its chunks.
- Also: `chats-messages-last-activity`, `-turn-queue`, `-transcript-version` and the delete-count integration suite pass unchanged.
- Docs: `salon-turn.md`; the comment in `conversation-render.ts`. CHANGELOG.

**S13.P4 — A chat's pictures are listed in one query and deleted in batches.** Flags B. Closes L252, L254. Size small, risk medium.
- What: `findAttachmentIdsInChats` (§5.3). `readConsoleAttachmentIds` (S11.P2) takes its ids from it, before the chat is deleted; `deleteConsoleAttachments` discards them after it. The character delete does not ask it: a picture that a line only names is never one that may go (S11.P1). `executeCascadeDelete` deletes its pictures through `deleteStoredFiles`, a batch at a time, so the messages are read once for a batch and not once for a picture. S11.P1's rule stands: the delete asks again just before each batch.
- Not here: `findAttachmentUses` and the rule for what is a use (S6.P3), `findPictureUsers` (S1.P2) and `findPicturesOnlyIn` (S11.P1). This phase calls them and changes no answer they give. S6.P3 takes most of the cost out of L252, because its lookup reads no transcript; the item closes here, when the last reader of whole transcripts on this path has gone.
- Needs: S1.P2, S6.P3, S11.P1.
- Test first: new cases in `cascade-delete.test.ts`, on real in-memory SQLite: with 20 chats the preview does not call `getMessages` (L254); with 40 pictures the number of statements on `chat_messages` follows the batches and not the pictures (L252). A new case in `lib/brahma-console/__tests__/attachments-store.test.ts`: deleting a console chat does not call `getMessages`. A list that does not parse does not stop the character delete's pictures, and neither do messages that cannot be read when no picture is in question. In a console chat's own delete the files of the readable lists go and the damaged lists are counted; when the messages cannot be read, every file is kept and the failure is logged. S6.P3's `file-uses-from-messages.test.ts` holds the lookup itself to no transcript. S11.P1's integration suites pass; three cases of `cascade-delete-own-pictures.integration.test.ts` act at the door's one read of a batch's links, with their assertions unchanged.
- Gate: `__tests__/unit/lib/files/file-uses-read.test.ts` fails on `getMessages(` under `lib/files/`, in `lib/cascade-delete.ts` and in `lib/console-engine/attachments.ts`. When S11.P19 moves the cascade to `lib/ownership/`, the gate's list follows it.
- Docs: `document-stores.md`, `concierge-and-images.md`. CHANGELOG.

**S13.P5 — The console and help lists count in SQL.** Flags B. Closes L256. Size small, risk low.
- What: `chats.findByTypes(types)` on the indexed column (P16 folds it into `listRows`), `countAttachmentsByChatIds`, and one `listConversations(chats, repos)` in `lib/console-engine/conversation-list.ts` that the three lists share. The three item reads use `getMessageCount`.
- Needs: nothing. S5.P20's route family needs this phase and calls the shared function.
- Test first: `__tests__/unit/server/routes/v1/console-lists-read-no-transcript.test.ts`: for each of the three, 10 conversations give today's counts, `getMessages` is not called and no Salon chat's row is read.
- Docs: `tools-and-consoles.md`. CHANGELOG.

**S13.P6 — Global search reads one page of memories.** Flags B. Closes L251. Size medium, risk low.
- What: §5.9, Global search. `usageByTag` uses `countByTagIds` for chats.
- Needs: nothing.
- Test first: new cases in `__tests__/unit/server/routes/v1/ui/search/route.test.ts`, on real in-memory SQLite: with 300 matching memories over 6 characters, `perType=5` answers the same five, the same total and the same `hasMore` as HEAD, at most two statements run on `memories`, and none selects `embedding`; `offset` gives the next page; `%` and `_` match themselves.
- Docs: `memory.md`; `help/search.md` if its wording on memories needs it. CHANGELOG.

**S13.P7 — Recall counts and scores by id.** Flags B. Closes L257. Size medium, risk medium.
- What: §5.9, Recall anchors: `countByContent`, `findIdsByContent`, `gather`, `gatherText`, `unindexedNeighbourHits`.
- Needs: nothing.
- Test first: `__tests__/unit/lib/memory/recall/gather-anchors-real-sqlite.test.ts`. A name found in 400 memories: `gather` reads no memory row to choose its anchors, the pool above the floor is the one HEAD gives, and the literal phrase of the tool path boosts the same rows. The text strategy reads at most the cap per word.
- Measured: `quilltap recall-replay` on the scratch instance over the same turns, before and after. The delivered memories are the same, or each difference is explained in §9. It may be deferred; the phase then lands on its test, and the comparison is run from the commit before it.
- Docs: `memory.md`. CHANGELOG.

**S13.P8 — A conversation search scores before it reads.** Flags B. Closes L255. Size medium, risk medium.
- What: §5.9, Conversation search. It yields with `yieldToEventLoop` until P14.
- Needs: nothing.
- Test first: new cases in `__tests__/unit/lib/chat/conversation-search.test.ts`, on real in-memory SQLite: 200 chunks and a limit of 5 read the text of at most 20; a phrase said once, in a chunk that scores low, is still found. `conversation-search-whisper-visibility.test.ts` passes unchanged.
- Docs: `document-stores.md` or `memory.md`, wherever the search is described. CHANGELOG.

**S13.P9 — The Conversations tab asks the index.** Flags B. Closes L253. Size small, risk low.
- What: §5.9, The Conversations tab; the batches in `findChatIdsWithMessageText`.
- Needs: nothing.
- Test first: `chats-search-chat-ids.test.ts`: the tab's search runs no `LIKE` over `qt_text` for a word of two letters or more; `arb` finds "arbour"; a one-letter search still works. The scan for Search & Replace over 50 chats runs in more than one statement, finds part of a word, and a failure in the second group rejects.
- Docs: `help/character-editing.md`: it finds whole words, the last one by its beginning, in what was said; it no longer searches posts by Quilltap's staff. CHANGELOG.
- The owner's ruling, 2027-01-01: a search with any letter of a script written without spaces keeps the substring scan, by the check `findMessageIdsByPhrase` already uses (`UNSPACED_SCRIPT`), bounded as the one-letter scan is. Korean is written with spaces and goes to the index. A failed index stays an error on the tab. The search bar has no such check yet (#1645).

**S13.P10 — No request without a limit.** Flags B. Closes L261. Size small, risk low.
- What: §5.8. `searchNpm` throws on a failure, and the route answers 502 with a sentence when both searches failed. One that failed alone is logged.
- Needs: nothing. The card shows an API error already. S12.P9 owns the limit on a plugin's own tool.
- Test first: `__tests__/unit/server/routes/v1/plugins/search-action.test.ts`: a registry that never answers ends in the limit, and says so. `web-search-handler.test.ts`: the same for the fallback, as a failed tool result.
- Gate: `bare-fetch.test.ts`.
- Docs: `api-and-security.md`; API.md through its generator; `help/plugins.md`, one sentence. CHANGELOG.

**S13.P11 — `memories?messageId=` is retired.** Flags B. Closes L262. Size small, risk low.
- What: the parameter, `getMemoriesByMessage` and its contract type go. The finders by source message stay: the message routes use them. A request with it alone is a 400 that names the parameters that remain.
- Needs: nothing. S5.P12 needs this phase, and retires the embeddings actions beside it.
- Test first: the route test for `memories`: an unknown `messageId` reads no transcript.
- Docs: API.md through its generator and its note on listing. CHANGELOG.

**S13.P12 — The LLM log list has pages.** Flags B W. Closes L263. Size small, risk low.
- What: §5.9, LLM logs. The Inspector (`llm-logs.ts`, `llm-inspector.ts`) says "Showing the newest 500 of 1,800" when there are more, and a **Show older calls** button loads the next page.
- Needs: nothing.
- Test first: `llm-logs-api.test.ts`: with 1,200 logs the total is 1,200 and `offset=500` answers 500 rows. `llm-inspector.spec.ts`: the line and the button.
- Docs: `help/system-llm-logs.md`; API.md's note on paging. CHANGELOG.

### The foundation

**S13.P13 — The log says when the event loop was held.** Flags n. Size small, risk low.
- What: §5.6. This phase owns `lib/process/event-loop-delay.ts`. `route()` in `server/app.ts`, the maintenance passes and the start-up phases run under `runOperation`. The Almanack line.
- Needs: nothing. S4.P15 needs it. It lands early, so that every later phase is seen by it.
- Tests: `__tests__/unit/lib/process/event-loop-delay.test.ts`: a block of 300 ms is reported with the operation's name; two blocks in ten seconds give one line and a count; a label is gone when its work fails; the timer does not keep the process alive.
- Gate: `module-state.test.ts` covers the state.
- Docs: `platform.md`; the help page of the Almanack if it lists what the report holds.

**S13.P14 — One walker.** Flags n. Size small, risk low.
- What: §5.5: `forEachRow`, `mapRows`; the three private yields and the eleven inline ones are replaced; the loops in `lib/search-replace`, `character-rename.service.ts` and P8 use the walker.
- Needs: S13.P8.
- Tests: `__tests__/unit/lib/utils/for-each-row.test.ts`: a timer fires during a long walk; rows, batches and an async source; a signal; an error; an empty source.
- Gate: `row-loops.test.ts` with its baseline; no second `setImmediate` yield.
- Docs: `data-and-jobs.md`, a new section "Many rows"; `fault-classes.md` question 5 names the walker.

**S13.P15 — Reads name their columns.** Flags n. Size medium, risk medium.
- What: §5.2, with the `heavy` list in the registry. `QueryOptions.projection` goes. `findNamesByIds`, `findRoomTextMarks` and the reads of P5 to P8 stand on it. `findByCharacterIdInBatches` becomes a call of `readInBatches`. The three whole-table reads in `chat-documents.repository.ts` filter and limit in SQL.
- Needs: S1.P9 (the error for a damaged row), S1.P10 (`SkippedRow`), S3.P5 (the registry), S3.P10 (the select), S13.P5, S13.P6, S13.P7, S13.P8. S6.P23 needs this phase, and takes `compiledIdentityStacks` off the list.
- Tests: `__tests__/unit/lib/database/repositories/select-columns-real-sqlite.test.ts`: every codec kind; a heavy column that was not asked for is not decoded (a corrupt one does no harm); an unknown column throws; a bad row is left out with one warning. A type case with `@ts-expect-error` for reading a column that was not selected. `heavy-columns.test.ts`: each name is a real column, and a new BLOB or compressed column must be on the list.
- Gate: `heavy-columns.test.ts`; `count-by-length.test.ts` fails on `.length` taken straight from a list finder.
- Docs: `data-and-jobs.md`; `DATABASE_ABSTRACTION.md`.

**S13.P16 — The transcript reads and the chat list door.** Flags n. Size medium, risk low.
- What: §5.3 and §5.4 without converting anyone but S13.P5's lists. `findAttachmentIdsInChats` is there from S13.P4. `findByTypes` folds into `listRows`.
- Needs: S13.P3, S13.P4, S13.P5, S13.P15.
- Tests: `chats-transcript-reads-real-sqlite.test.ts`: each read against `getMessages` over one transcript with system events, swipes, whispers, staff lines, a parked Courier turn and two rows with one time. `chats-list-real-sqlite.test.ts`: each field of the query against today's JavaScript filter over the same rows; a page and its total; a chat with no type.
- Gate: `whole-transcript-reads.test.ts` with its baseline of 98 less what has been converted. `whole-table-reads.test.ts` starts as a ratchet on `chats.findAll`.
- Docs: `salon-turn.md`, `data-and-jobs.md`.

### Converting callers

**S13.P17 — Transcript reads in the routes.** Flags n. Size medium, risk low.
- What: the reads that want one message or a few in `server/routes/v1`: `chats/[id]/messages/[messageId]`, `retry-image-uncensored.ts`, `brahma-console/[id]`, `calliope/[id]`, `turn.ts`, and the character's chats page (a count and three lines per chat).
- Needs: S13.P16, S7.P14 (edit, delete and re-attribute have left these routes for `lib/chat/lines/`, and are converted there). The sweeps of S5 come later and move what this phase leaves.
- Gate: the baseline loses these entries.

**S13.P18 — Transcript reads in the turn and the jobs.** Flags n. Size medium, risk medium.
- What: turn state from headers in `participant-resolver.service.ts`, `turn-orchestrator.service.ts`, `message-finalizer.service.ts`, `lib/storyteller/round.service.ts` and `autonomous-room-turn.ts`. `calculateTurnStateFromHistory` takes `MessageHeader`. The reader in `queue-service.ts` that finds where a finished pass read to, and `prospero-notifications/writer.ts`, follow.
- Needs: S13.P16, S7.P24 (the turn state with its parked seats), S7.P25 (a turn's close reads fresh).
- Tests: the turn-manager suites pass unchanged. A new case runs one Salon turn on real SQLite and records how many times the transcript is read whole, so that a later change that adds one is seen.
- Gate: the baseline shrinks.
- Docs: `salon-turn.md`.

**S13.P19 — The other transcript reads.** Flags n. Size medium, risk low.
- What: ids only (`lib/memory/extraction/cursors.ts`, the check in `queue-service.ts`, three in `lib/import/quilltap-import`); one message (`established-fact-memories.ts`); tails through `readTailUntil` (`title-update.ts`, `scene-picture/prepare.ts`, `image-generation-handler.ts`, `scene-state-tracking.ts` on its first pass); headers (`scene-close/resolve.ts`, `chunk-embedding-text.ts`).
- Needs: S13.P16, S7.P12. The replay door has replaced the import loops by then; what still wants only the ids is converted.
- Tests: `transcript-tail.test.ts`: the last 20 room lines equal `extractRoomConversation(all).slice(-20)` over transcripts full of whispers and staff lines.
- Gate: every entry left in the baseline has a reason, and the test fails on one without.

**S13.P20 — Chat lists in the routes.** Flags B. Size medium, risk medium.
- What: `listRows` and the counts in `chats/route.ts`, `ui/search`, `tags`, `tags/[id]`, `system/autonomous-rooms`, `projects/[id]/actions/chats.ts` and the character's chats, and `home-data.service.ts`. The page is cut before enrichment, so `enrichChatsForList` sees only what will be shown.
- Needs: S13.P16.
- Tests: `chats-list-pages.test.ts`: with excluded tags on a chat and on a seated character, a page of 12 holds 12; the home page's chats are the same as before.
- Gate: the ratchet on `chats.findAll` shrinks.
- Docs: API.md's note on `limit`. CHANGELOG: the lists open faster.

**S13.P21 — Chat lists in the services and jobs.** Flags n. Size medium, risk medium.
- What: the danger scan, the two schedule ticks (on the partial indexes), `reconcileAutonomousRunsAtStartup`, `scheduled-maintenance.ts`, `lib/history/sweep.ts`, `catchup.ts`, `collapse-stale-chat-assets.ts`, `lib/research`, `brahma-lookup-handler.ts`, `chat-window.ts`, and the callers of `findByCharacterId` that need no heavy column.
- Needs: S13.P16, S4.P16 (the history sweep runs in the server). The schedule tick stays in the job child; S4 does not move it.
- Tests: the suites of each, and a case that the tick reads no Salon chat.
- Gate: the ratchet on `chats.findAll` holds only the readers §5.4 allows.

**S13.P22 — A store is asked for its paths.** Flags n. Size large, risk medium.
- What: §5.7, in `lib/mount-index` (14 files) first, as one commit, then the tools, photos, archive and the character's stats as another. `findByMountPointId` is deleted.
- Needs: S13.P15. S8.P27, S9.P16 and S10.P13 need this phase. It converts the present code, and they rewrite some of these files afterwards.
- Tests: `doc-mount-link-listing-real-sqlite.test.ts`: `under` with a folder whose name begins another's, with other letter case, and at the root; `listLinks` equals the old rows without the text. The document search and scheduler suites pass unchanged.
- Gate: `store-listing.test.ts` fails on the old name, and on `listLinksWithText` outside the four files. S9.P16 removes that method and its four entries.
- Docs: `document-stores.md`.

**S13.P23 — Memories without their vectors.** Flags B. Size medium, risk medium.
- What: `findByCharacterId` goes. Deleting, archiving and wiping read ids; the rename and the exports read light columns in batches; reindex reads ids and vector lengths; refit reads text in batches; the Commonplace search reads ids and matched columns and loads one page.
- Needs: S13.P14, S13.P15, S11.P12 (the wipe), S14.P14 (the export). Those two own the work around these reads. The export keeps S1.P10's rule: a row it had to skip is named, through `onSkipped`.
- Tests: `memories-reads-leave-vectors.test.ts`: each path selects no `embedding`. An export still carries what it carried: `ndjson` golden files are unchanged.
- Gate: `count-by-length.test.ts` and `heavy-columns.test.ts` cover the new readers.
- Docs: `memory.md`.

**S13.P24 — Long loops in memory, jobs and start-up.** Flags n. Size medium, risk medium.
- What: the unbounded loops left in `lib/memory`, `lib/background-jobs`, `lib/startup`, `lib/scene-close` and `lib/history` use `forEachRow`. Each converted loop that writes is checked against §5.5's rule, and the commit says so. The chunk measure in `reconcile-conversation-rendering.ts` runs in batches.
- Needs: S13.P14, S4.P25 (memory writes have left the job child, so each loop is judged where it now runs).
- Tests: for each loop that writes, a case in which another writer changes a row during a yield, and its change is kept.
- Gate: the baseline in `row-loops.json` shrinks; what stays has a reason.

**S13.P25 — Long loops everywhere else.** Flags n. Size large, risk medium.
- What: the same for `lib/mount-index` (the folder move among them), `lib/files`, `lib/photos`, `lib/services`, `lib/tools`, `server/routes`; then, as a second commit, the reading loops of `lib/export` and of what S14.P26 left in `lib/backup`. The restore is not touched.
- Needs: S13.P14, S13.P22, S8.P27 (the folder move in the volumes), S14.P26 (the backup's page readers).
- After it: the second by-hand pass of §7. It may be deferred.
- Tests: as P24. A folder move of 500 files lets a timer fire, and a file added during the move is not lost.
- Gate: `row-loops.json` has a reason on every line.

**S13.P26 — `doc_list_files` has an end.** Flags B. Size small, risk low.
- What: the tool prints at most 1,000 entries, in path order. `doc_grep` reads the same enumerator and has no such limit. It says how many more there are and how to narrow the listing.
- Needs: S10.P13 (the one enumerator, which stands on S13.P22).
- Test first: a store of 1,200 files lists 1,000 and names 200 more; a store of 1,000 says nothing about more.
- Docs: `help/document-editing-tools.md`. CHANGELOG.

**S13.P27 — An index on a memory's source message, if it is needed.** Flags M C. Size small, risk low.
- What: this phase runs only if S7.P14's measurement on the scratch instance takes more than 100 ms. The migration `add-memories-source-message-index-v1` creates `idx_memories_sourceMessageId` on `memories("sourceMessageId")` where the column is not null. It changes no row. It needs an entry in `PRETTY_LABELS` in the house voice, and the bootstrap snapshot, DDL.md and the CLI's migration list (`npm run build:cli-migrations`) follow. **The run stops for the owner.**
- Needs: S7.P14, with its measurement recorded. At 100 ms or under, this phase is struck and §9 says so. If the measurement is deferred, only this phase waits for it.
- Tests: the migration on an old database and twice in a row; `schema-snapshot.test.ts`.

**S13.P28 — No `findAll` on a large table.** Flags n. Size small, risk low.
- What: §5.4, Whole-table reads. The remaining callers use `readEvery()`. `searchByContent`, `findWithEmbeddingsForChats` and any finder without a caller go.
- Needs: S13.P20, S13.P21, S13.P22, S13.P23, S1.P10 (`readEvery()`), S1.P28 (the strict twin has gone).
- Tests: a type case with `@ts-expect-error` on `chats.findAll()`.
- Gate: `whole-table-reads.test.ts` becomes the list with reasons.
- Docs: `data-and-jobs.md`, `DATABASE_ABSTRACTION.md`, `TESTING_GUIDE.md` (its examples mock `findAll`).

**S13.P29 — Cases left by S13.P6, S13.P13.** Flags: B. Closes L314, L315. Needs S13.P6, S13.P13.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L314** (a fault; its test fails first, and it gets an issue). From S13.P6. In GET of server/routes/v1/ui/search/route.ts, the messages branch calls chats.searchMessagesGlobal(..., 100) and the documents branch calls searchDocumentText with DOCUMENT_SEARCH_LIMIT = 100, and pageOf then reports the length of what came back as `total`. Make the answer say when a type was cut. Either count the matches in SQL for messages (one count over the same filter as the search) and page beyond 100, or add a `capped` flag to SearchGroup in lib/schemas/search.types.ts, set by asking for one row more than the limit. For documents, note that searchDocumentText's own totalCount is bounded by SCAN_CAP (200). The dialog (web/src/app/workspace/search/search-dialog.ts, "Showing all N results") and search-results.ts ("(N)", "Show all N") must then not present a cut number as the whole. Update help/search.md and API.md. Test that must fail first, in __tests__/unit/server/routes/v1/ui/search/route.test.ts on real SQLite: with 150 matching messages, the group does not report a plain total of 100 with hasMore false at the last page; the same for 150 matching documents. Add a dialog spec for the wording.

2. **L315** (a fault; its test fails first, and it gets an issue). From S13.P13. A timer cannot tell a short sleep from a long synchronous wait for a disk, so do not lower the limit silently. In lib/process/event-loop-delay.ts keep the CPU time (busyMs) in HeldLoop. When it is a very small share of heldMs, have formatHeldLoop in the Almanack's renderer (lib/tools/almanack) say that Quilltap was waiting and not working: for a disk, or because the computer was asleep. Consider keeping the longest working hold apart, so that a sleep cannot hide it. Also word the information line for 60 s or more so that it allows for a disk that did not answer, and name what was open. Update help/the-almanack.md. Test that must fail first, in event-loop-delay.test.ts and the Almanack render test: a 40 s jump with almost no CPU time does not appear as an ordinary pause, and a later 300 ms working hold is not lost behind it.

3. From S13.P13. Mark the server's work for the job child as open, so that an 'Event loop held' line names it. (1) In lib/background-jobs/host/job-dispatcher.ts, wrap the part of applyWritesAtomically that runs after the wait on the previous apply (applyWritesUnsafe and complete) in runOperation with a fixed label made from the job type, such as `apply job writes: <type>`, with a fixed word when the type is unknown. Leave the wait outside, or a queued apply is listed as open while it does nothing. In the branch with no writes, complete() waits for a queue turn itself (inQueueTurn), so mark only what runs inside the turn. (2) In the same file, give trackPostCommit a fixed label for each of its four callers (frozen archives, maintenance watermark, maintenance ledger, digest mirror) and run the work under it, opened after nextEventLoopTurn. (3) In lib/background-jobs/host/host-rpc-dispatcher.ts, wrap runMethod in dispatchHostRpc with `job request: <method>`. No id, path or argument goes into a label. Test first: during an apply, during post-commit work and during a host call, operationsOpenSince lists the label; an apply waiting its turn is not listed; the label is gone after a failure. Then update the 'Work is marked open by runOperation' bullet in docs/developer/rules/platform.md, the header of lib/process/open-operations.ts and the 'Not marked yet' bullet under S13.P13 in section 9 of docs/developer/features/refactor-5-1-reads-at-scale.md.

4. From S13.P13. In lib/mount-index/watcher.ts, run under runOperation from lib/process/open-operations.ts: the work of handle() (add or change, unlink, folder arrived or gone), the timers' work in scheduleDatabaseStoreFollowUp and scheduleEmbedding, and the polling walk (snapshotStore, which walks and stats a whole store and does not go through handle()). Use fixed labels such as `folder watcher: index`, `folder watcher: embed` and `folder watcher: poll`, never a path or a store's name. Test first: while a watched file is being indexed, and while a polling walk runs, operationsOpenSince lists the label, and it is gone when the work ends or fails. Leave the sockets unmarked and record why in the rule: the message handlers in lib/terminal/ws.ts and lib/realtime/ws.ts parse one small message each, and what a terminal client is sent on connecting is capped at 256 KB (MAX_RING_BUFFER_SIZE in lib/terminal/pty-manager.ts). Update the runOperation bullet in docs/developer/rules/platform.md and the 'Not marked yet' bullet under S13.P13 in section 9 of docs/developer/features/refactor-5-1-reads-at-scale.md. This can land together with S13.P29 item 3.

5. From S13.P13. In the plugin-updates phase of lib/startup/phases/server.ts, run the part after `await awaitPluginLoad()` (getInstalledPlugins, checkForUpdates) under inBackground('plugin-updates', ...), and leave the wait for the plugin load outside the mark, as inBackground's comment requires. Test: while a stubbed checkForUpdates is pending, operationsOpenSince lists 'start-up, in the background: plugin-updates', and while the plugin load is pending it does not. One change with n 182.

6. From S13.P13. In createDatabaseProtection's startPeriodicCheckpoints (lib/database/backends/sqlite/database-protection.ts), wrap the pragma in openOperation from lib/process/open-operations.ts, closed in a finally, with a fixed label that names the database (for example named('WAL checkpoint')). Add this door to the list in docs/developer/rules/platform.md and in the header of open-operations.ts. Test in database-protection.test.ts: during the pragma the label is open, and it is closed afterwards, also when the pragma throws.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S13.P30 — Cases left by S13.P13, S13.P3.** Flags: none. Needs S13.P13, S13.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S13.P13. In help/the-almanack.md (Longest Pause of the Server), say that the count begins when Quilltap's background services start, so earlier start-up work such as data migrations is not included. Correct the doc comment of heldLoopRecord in lib/process/event-loop-delay.ts, and the S13.P13 line in docs/CHANGELOG.md if it is still unreleased. No test: words only.

2. From S13.P13. Change inBackground in lib/startup/phases/server.ts to take `work: () => Promise<T>` and pass it straight to runOperation, and change all its callers in that file (character-vault-backfill, both mount-point-scan calls, settle-legacy-file-references, reconcile-conversation-rendering, reconcile-embedding-dimensions, prune-embedding-status, builtin-refit-check, rewrite-commonplace-mirrors and the one at about line 908). Keep each caller's error handling: a synchronous throw now becomes a rejection. Test: the label is already open in the first synchronous line of the work. One change with n 172.

3. From S13.P13. Mark these doors with runOperation or openOperation under fixed labels: applying a finished job's writes, with the job type (the applyPartition calls in lib/background-jobs/host/job-dispatcher.ts); answering a host call, with the method name (the 'host-rpc' case of handleChildMessage in lib/background-jobs/host/processor-host.ts); the folder watchers' event handling (lib/mount-index/watcher.ts, lib/files/recursive-watcher.ts); and the message handlers of lib/realtime/ws.ts and lib/terminal/ws.ts. No label may carry an id or a path. Then remove the 'Not marked yet' line from section 9 of the S13 spec and extend the list in rules/platform.md. Test for each door: its label is open while its work runs and gone when the work fails. *Settled by S13.P29, see section 9; the WebSocket handlers stay unmarked, with the reason in platform.md.*

4. From S13.P3. In __tests__/unit/lib/backup/archive-guard.test.ts, the case 'parseBackupZip refuses a symlink archive and leaves no temp directory behind' compares the number of quilltap-restore-* entries in os.tmpdir() before and after, so any other suite or lane that extracts a backup at that moment makes it fail (and one that cleans up can hide a leak). Spy on fs.promises.mkdtemp, call through, and assert that the very directory it returned no longer exists. Do the same for uploadsOnDisk() in __tests__/unit/lib/backup/temporary-storage.test.ts ('leaves nothing of an upload that a lock fell in'), which compares the whole folder's list of quilltap-restore-*.zip: follow only the path this test's own upload created. Prove the first by removing cleanupDir from the refusal path of extractZipToTemp (lib/backup/restore/archive.ts), and the second by leaving the partial upload on disk: each case must then fail. Each must also pass while an unrelated quilltap-restore-* entry appears during the test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S13.P31 — Cases left by S13.P6, S13.P3, S13.P1, S13.P13.** Flags: B. Closes L370, L371, L372. Needs S13.P6, S13.P3, S13.P1, S13.P13.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L370** (a fault; its test fails first, and it gets an issue). From S13.P6. In web/src/app/workspace/search, give qt-search-results (search-results.ts) a `failed` input, drawn after isLoading and before the empty case, that says the search could not be completed and does not say 'No results found'. Feed it from the query's isError() in search-bar.ts (only while hasSearched()) and in search-dialog.ts, where a failed next page must keep the rows already shown and say that more could not be loaded. The dialog today only writes the error to the console. Keep the route's 500 (D6). Failing test first: in search-bar.spec.ts and search-dialog.spec.ts, a 500 from /api/v1/ui/search shows the failure text and not 'No results found'; a search that matches nothing still shows 'No results found'. Add a CHANGELOG line, and a sentence in help/search.md if it describes the results. The change is under web/, so the row needs flag W.

2. **L371** (a fault; its test fails first, and it gets an issue). From S13.P6. In MemoriesRepository.searchSummaries, select the expression used in ORDER BY (`m."summary" LIKE @pattern ESCAPE '\\'`) as a column and return it on MemorySummaryHit as a boolean, for example `summaryMatches`. In the memories branch of server/routes/v1/ui/search/route.ts, set matchPriority to 2 or 3 from that field and not from rankMatch, so that label and order come from one test. Add a line to the matchPriority note in docs/developer/API.md (through its generator if that text is generated) and to S13.P6's outcome in section 9: memory ranking ignores case for A to Z only. Failing test first, in __tests__/unit/server/routes/v1/ui/search/route.test.ts on real in-memory SQLite: a newer and an older memory both hold the query in their content, and the summary of one holds it only with an accented letter in the other case; the results' matchPriority never decreases down the page. *Settled by S13.P15, see section 9.*

3. **L372** (a fault; its test fails first, and it gets an issue). From S13.P3. Since S13.P3 chat.messageCount counts rows that do not validate, but eventsSince in lib/background-jobs/handlers/scene-state-tracking.ts uses the stored count as an index into getMessages, which leaves those rows out. In handleSceneStateTracking, also store the tracker's place as counted in the list it read (allEvents.filter(countsAsVisibleMessage).length) in a new optional field of the SceneState schema (lib/schemas/chat.types.ts). Have eventsSince use it, and fall back to updatedAtMessageCount for older scene states. Leave updatedAtMessageCount as it is, because lib/services/scene-picture/prepare.ts subtracts it from chat.messageCount. Failing test first, in __tests__/unit/lib/background-jobs/handlers/scene-state-reads-every-line.test.ts: three damaged rows are counted in messageCount and absent from getMessages, three lines are said while a pass runs, and the next pass reads all three. Correct the sentence in docs/developer/rules/salon-turn.md that says a place kept as a count is found among exactly the rows messageCount counts, 'as the scene tracker does'. S4.P11 and S13.P19 touch this handler but not this count.

4. From S13.P6. In docs/CHANGELOG.md, in the Fixes entry that begins 'The search bar no longer slows the whole server when many memories match', replace 'It now reads only the page it shows.' with 'It now reads only the memories it shows, and only the few chat fields a result needs.' An ordinary search still reads those fields of every chat, and every character from its vault when characters are searched (repos.characters.findAll in server/routes/v1/ui/search/route.ts).

5. From S13.P1. In section 9 of docs/developer/features/refactor-5-1-reads-at-scale.md, move the bullet 'Also mended, from S13.P6: `fake-repositories.test.ts` ...' from S13.P1's outcome to S13.P6's, and cite commit d8c3b428a. S13.P1's commit (b2fb21f15) does not touch that test.

6. From S13.P13. In 'A held event loop' in docs/developer/rules/platform.md and in the header of lib/process/event-loop-delay.ts, replace 'When one is open, that is the one' (and 'When only one is open, that is the one') with: a single open label is the likely one, because work that is not marked can hold the loop while a marked run waits. List the kinds that are still unmarked when this is written. S13.P29 items 3, 4 and 6 mark most of them (applying a job's writes, host calls, folder watchers, WAL checkpoints) and leave the WebSocket handlers unmarked on purpose, so do this with that row or after it. In platform.md, the header of lib/process/open-operations.ts and S13.P13's outcome in section 9 of docs/developer/features/refactor-5-1-reads-at-scale.md, replace 'all detached work' and 'every piece of detached work' with 'work started with runDetached'. Section 5.6 of that spec makes the same 'that is the one' claim; correct it too. No test: words only.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S13.P32 — Cases left by S13.P13.** Flags: none. Needs S13.P13.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S13.P13. A hold is measured by how late a 100 ms timer fires, so the measured time can be up to 100 ms short, and a hold of less than about 350 ms may be logged at debug only. Section 9 and the JSDoc of startHeldLoopReports say so, and the documents people read do not. Add that sentence to 'A held event loop' in docs/developer/rules/platform.md. In help/the-almanack.md ('Pauses of a quarter of a second or more are also in the log') and in the CHANGELOG entry that begins 'The log now says when something stops the whole server for a quarter of a second or more', say 'about a third of a second or more'.

2. From S13.P13. No test fails if the held-loop reports are never started. In __tests__/unit/lib/startup/phase-table.test.ts, use phaseSource('schedulers-and-watchers') to assert that startHeldLoopReports() is called before scheduleCleanup(), and that the stop it returns is given to registerShutdownDrain. In __tests__/unit/lib/background-jobs/job-child-entry.test.ts, which already reads child-entry.ts as text, assert that it calls startHeldLoopReports({ warnMs: Infinity }). Check that each assertion fails when its call is removed.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S13.P33 — Cases left by S13.P29.** Flags: none. Needs S13.P29.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S13.P29. In __tests__/unit/lib/process/event-loop-delay.test.ts, the L315 case ('keeps a short sleep apart from the longest pause...') expects a 600 ms spin to become `longest`, but the record is a process singleton that earlier cases also write. If a loaded machine makes one of the 10,100 ms jumps in 'writes the count when the ten seconds are over' count as work (about 100 ms of CPU in that interval), `longest` stays at about 10 s with operations ['import'] and the case fails. Start each case from an empty record: in beforeEach, set `measured`, `longest` and `longestWait` of processSingleton('process.heldLoopReports', ...) (lib/utils/process-singleton.ts) back to false, null and null on the same object, since the module keeps a reference to it. Then the case's comparison with `before` can expect null. Prove it by seeding `longest` with a 10 s hold ahead of the L315 case: it must fail without the reset and pass with it. Test only; no change to lib/.

2. From S13.P29. trackPostCommit in lib/background-jobs/host/job-dispatcher.ts opens its mark after nextEventLoopTurn(), as the rule in docs/developer/rules/platform.md asks ('Mark the work and not the wait for its turn'), but no test holds it. Add a case to lib/background-jobs/host/__tests__/job-dispatcher-open-operations.test.ts: hold back nextEventLoopTurn (from lib/database/connection-turn.ts), or look synchronously in the turn in which the hook is queued, and assert that no 'after a job: ...' label is open until the turn arrives, and that it is open when the hook runs. Prove it by moving the wait inside the mark, runOperation(label, () => nextEventLoopTurn().then(start)): the new case must fail. Test only.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S13.P34 — Cases left by S13.P29.** Flags: B. Closes L405. Needs S13.P29.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L405** (a fault; its test fails first, and it gets an issue). From S13.P29. In lib/process/event-loop-delay.ts, report() inside startHeldLoopReports compares the CPU time since the last tick, which includes up to everyMs before the timer was due, with 1% of heldMs alone. So a short sleep or a paused container on a busy server is recorded as `longest`, with whatever was open named as at work, and a sleep of just over a minute can miss the sleep line too. For a hold of a second or more, allow for that interval: `const allowance = heldMs >= 1000 ? everyMs : 0; const waited = busyMs < heldMs * WAIT_MAX_CPU_SHARE + allowance`. Leave shorter holds as they are, so the allowance does not hide short work. Say in the comment of WAIT_MAX_CPU_SHARE why it is there, and correct 'under 1% of the hold' in 'A held event loop' in docs/developer/rules/platform.md. Failing test first, in __tests__/unit/lib/process/event-loop-delay.test.ts: start the reports with everyMs 100 (with the file's OFTEN, 10 ms, the CPU time stays under the limit and the test would pass without the fix), spin for about 80 ms of one interval, jump the clock by 5 s, and expect longestWait to hold the pause and longest not to change. Also assert that a spin of a second or more under everyMs 100 is still recorded as longest. The record is a process singleton that earlier cases write, so start from an empty one: do this with or after a case that was dropped of S13.P33, which adds that reset. Add a CHANGELOG line.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Gate | Phase | Fails on |
|---|---|---|
| `__tests__/unit/lib/files/file-uses-read.test.ts` | P4 | a transcript read to find a file's uses or a chat's files |
| `__tests__/unit/architecture/bare-fetch.test.ts` | P10 | a server `fetch` with no signal, off its list |
| `__tests__/unit/architecture/row-loops.test.ts` | P14; tightened P24, P25 | a repository call in a plain loop above the baseline, a stale entry, and at the end an entry with no reason |
| `__tests__/unit/lib/database/heavy-columns.test.ts` | P15 | a BLOB or compressed column that is not declared heavy; a name that is no column |
| `__tests__/unit/architecture/count-by-length.test.ts` | P15 | a list read only to take its length |
| `__tests__/unit/architecture/whole-transcript-reads.test.ts` | P16; tightened P17 to P19 | `chats.getMessages(` above the baseline |
| `__tests__/unit/architecture/whole-table-reads.test.ts` | P16; tightened P20, P21, P28 | a whole-table read of a large table off its list |
| `__tests__/unit/lib/mount-index/store-listing.test.ts` | P22 | the old name; text read by anyone but the four, and by anyone after S9.P16 |

Each gate uses `__tests__/helpers/source-tree.ts`, strips comments with its `stripComments` (S17.P1), and is tested with a planted violation and with a comment that only names the pattern. Baselines may only shrink.

**Speed is not asserted.** The tests count statements and look at what they select. CI machines differ too much for a time.

**By hand, on the scratch instance**, before P1 and after P25: open the character list, the home page, the Console and the delete dialog, search from the top bar, post a line in the longest chat, and delete a character with many memories. The held-loop lines from P13 are the measure from then on. Both sets of numbers go in §9. Either pass may be deferred: it then goes under "Waiting on the owner" in the runbook, and the queue goes on. The first can still be taken later, from the commit before P1. The other pass on the scratch instance is P7's replay, which may be deferred as well. The measurement that decides P27 is S7.P14's.

## 8. Decisions

**The owner's, by number.** D1 (commit each phase; stop for a migration) applies to P27. D2 (scope) admits the client change in P12. D3 (an issue for each bug) covers the fourteen items. D4 (change the defaults) is why `findAll` leaves the large tables, and why a loop must say that it is small. D5 (rooms run in the server; the loop's delay is measured first) is what P13 serves, and why recall and admission are fixed early. D6 (failed reads throw) holds for every new read, and for the counters in P3.

**Settled in this spec.**

| Choice | Reason | Overrule before |
|---|---|---|
| A count that cannot be read leaves the stored count alone, until S3.P16 makes the line and its count one act. | The line is saved. A zero is wrong, and an error would make the caller post it twice. | P3 |
| A damaged line counts as a visible message. | It is a line of the chat. SQL cannot validate a row. | P3 |
| A damaged list of attachments on a line of a chat being deleted does not stop the delete of the pictures, or of a console conversation's other files. The console delete logs it and counts it in its answer (during the run, 2026-12-31). | Since S11.P1 a picture that a line merely names is never one that may go, and `findAttachmentUses` judges the doubt about use elsewhere, so a stop would protect nothing. | P4 |
| Global search leaves out memories whose character is gone. | Today it asks character by character, so it does too. | P6 |
| At most 500 anchor hits join the recall pool, and at most 500 rows per word without vectors. | A name in 8,000 memories does not narrow anything. The replay shows whether it matters. | P7 |
| The Conversations tab matches whole words, the last one by its beginning, and no longer searches posts by Quilltap's staff. A search that holds any letter of a script written without spaces (Chinese, Japanese, Thai, Lao, Khmer, Myanmar) keeps the scan that finds any part of the text (the owner's ruling, 2027-01-01). | It is what the search bar does. Matching inside words means decompressing every message. In those scripts a word is not set off by spaces, so whole-word matching would find less than the tab finds today. | P9 |
| The exact-phrase boost in a conversation search finds its candidates through the message index. | Otherwise every search decodes every chunk. The boost itself is unchanged. | P8 |
| The Serper fallback is given a limit and not deleted. | Someone may still use the old variable. | P10 |
| A failed plugin search is an error. | "No plugins found" is not true. | P10 |
| `memories?messageId=` is retired and not repaired. | Nothing in the app or the CLI calls it. | P11 |
| The Inspector loads older calls on request, 500 at a time. | Each log holds a whole request and reply. | P12 |
| The held-loop warning is on in production, at 250 ms. | The bug reports come from there. It is the limit S3.P10 uses. | P13 |
| The report lists what was open and does not claim to know the culprit. | A timer cannot know. | P13 |
| The walker yields by time, 10 ms, and not by count. | Rows differ in size a thousandfold. | P14 |
| A small loop stays a plain loop, with a reason in the baseline. | Making a loop over three seats yield adds gaps and gains nothing. | P14 |
| `selectColumns` is protected. | Filters stay in the repositories, behind named methods. | P15 |
| Title search stays in JavaScript over ids and titles. | SQLite would lose accented letters. | P16 |
| The two readers that decide what a seat heard keep the whole transcript. | Old summaries are known only by their text, and a mistake shows a character what it must not see. | P16 |
| `findAll` is removed from the large tables in favour of S1.P10's `readEvery()`, instead of being renamed. | Two names for "every row" would drift. This one also says what it skipped. | P28 |
| Characters keep `findAll`. | The list needs text from their vaults, and there are hundreds and not tens of thousands. | P28 |
| `doc_list_files` stops at 1,000 entries. | A model cannot use more, and the rest is one narrower call away. | P26 |
| The parent-call door of the job child warns at 60 seconds and has no limit. | Some calls are long by nature, and the child dies with the server. | P10 |
| No limit on vectors kept in memory. | Eviction adds the block this spec removes. | not built |

## 9. Outcome

**S13.P3, 2026-12-28. Posting a line counts in SQL.** L259 is closed. On the old code a line posted to a chat of 200 read all 201 lines back, every column of each, and a read that failed stored a count of 0; a delete also cleared `lastMessageAt`. The count is now one `COUNT` with `VISIBLE_MESSAGE_FILTER`, and a counter that cannot be read is left out of the update.

- `countVisibleMessages(chatId)` is on `ChatMessagesOps` and throws. Nothing outside the file calls it yet, so `ChatsRepository` does not offer it; the first of S7.P32, S7.P11 and S13.P16 to need it adds the line.
- **Departure: a failed count does not hold back `lastMessageAt` when a line is posted.** §5.9 leaves out `messageCount` only, and the test list in §6 named both. The date of a new line is now, and no read is needed for it. On a delete each of the two is left alone by itself, so one that can be read is still written.
- A failed count is caught inside a strict scope too. On the old code an import reported a line as failed when only the count after it had failed, although the line was saved.
- The render job asks `chats.getMessageCount`, which counts every kind of row, in a strict scope. Rows that are there and cannot be read are a warning, and the chunks stay. If the rows cannot be counted the job fails and is tried again.
- **Departure: four existing tests changed.** `chats-messages-transcript-version.test.ts` asserted that a posted line reads the transcript, and now asserts that it does not. The stand-in collections of `-last-activity` and `-turn-queue` count instead of listing; both suites also passed before that edit. `conversation-render.test.ts` gives the count of rows. The delete-count integration suite passes unchanged.
- One line posted is still one `COUNT` over the chat's rows, so a restore or an import of a long chat still counts once for each line. S7.P32 and S7.P11 deal with that.
- Left: `restore.ts` stamps `lastMessageAt` from `getLastPlayedMessageAt`, which answers null when the read fails (S7.P11 replaces those lines). `memory-regenerate-chat.ts` still takes a stored `messageCount` of 0 as proof that a chat whose lines all fail validation has none.
- Items struck: none.

**S13.P13, 2026-12-28. The log says when the event loop was held.** §5.6 is built. A hold of 250 ms or more is a warning with what was open, one of 100 ms or more a debug line, and the Almanack has a line, **Longest Pause of the Server**. It closes no item of §4.

- **Departure: the register of what is open is a file of its own**, `lib/process/open-operations.ts`. The start-up phase runner uses it, and nothing may load the logger before the database key. `event-loop-delay.ts` exports `runOperation` again, so callers find it where §5.6 says.
- **Departure: `watchEventLoopDelay` does not wrap `monitorEventLoopDelay`.** That one counts from its first tick and drops the time since its last. In a trial, a job that held the thread for 300 ms from start to end read as 0. Ours is a 10 ms timer over a `createHistogram()`, and counts a hold still going at `stop()`. It gives lateness, so an idle loop reads near 0 and not near the sampling interval.
- **Departure: the register also keeps what closed since the last look**, while the reports run. A request that holds the loop and then answers closes before any timer can fire, so the open ones alone would never list it.
- **The number left out** is written in one more line when the ten seconds are over, or at the stop. Otherwise a count would be lost whenever no third hold came. A debug line does not hold back a warning.
- A timer that fires a minute or more late in a process that used almost no CPU is taken for a computer that slept. It is an information line and not a hold. S13.P29 deals with a shorter one.
- A hold is measured by how late the timer is, so it can be up to 100 ms longer than the line says, and one just over 250 ms may be logged at debug.
- **Added: the doors where more work already goes.** A streamed reply does its work after its request has answered, so `route()` alone would not name a Salon turn. Every stream and all detached work are runs the lock can stop, and `stoppable-runs.ts` now marks them open under their labels. All the interval schedulers are marked, not only maintenance, and so is what a fire-and-forget start-up phase leaves running. A job in the child is marked with its type.
- Marked since, by S13.P29: what the server does for the job child, the folder watchers and the WAL checkpoints. The WebSocket handlers stay unmarked, with the reason in `platform.md`. S4.P15 marks the jobs that run in the server.
- Items struck: none.

**S13.P1, 2026-12-28. Counts come from one query.** L250 and L260 are closed. On the old code the character list ran 30 statements on `chats` for 30 characters, each reading every column of the chats it found. It now runs one, over `participants` alone. The chats picker read every column of every memory, once per character, and compared each memory with each chat. It now runs one grouped count, whatever the number of chats.

- `chats.countByCharacterIds` and `memories.countByCharacterIds` are in their repositories. S13.P16 can move the first to `chats-list.ops.ts`. Both throw on a failed read (D6), so the character list, a character's page and stats, and the picker answer 500 where they showed 0.
- `memories.countByChatIds` still falls back to an empty map for its other callers. The picker and the preview call it in the strict scope.
- `help-docs?action=chat-count` uses a new `chats.countSalonChats()`. S13.P16 can fold it into `countRows({ types: ['salon'] })`.
- **Departure: the import of a character does not count.** The plan had it call `countByCharacterIds`. The character's id is new, so the answer is always 0, and a count that failed would have reported a saved character as a failed import, to be imported again.
- **Added: the export preview.** `previewExport` in `lib/export/quilltap-export-service.ts` had the same fault, and worse for chats: it loaded every memory of every character once for each chat. It now uses the same two counts.
- Three numbers can differ from before. A chat row that does not validate is counted, as S13.P3 settles for chat lines. One chat whose `participants` does not parse no longer makes every character's count 0. The chats picker counts a memory whose character is gone or cannot be read, although the export writes only the memories of characters it can read (S13.P23, S14.P14).
- Left for the rows that own them: the memory counts of Delete All Data in `lib/backup/restore/delete-service.ts` (S11.P12) and `memories?action=embeddings` (S5.P12). The candidate about a new character's chats in §4 is settled.
- By hand: the first pass of §7 was not taken here. It can be taken from the commit before this one.
- Also mended, from S13.P6: `fake-repositories.test.ts` calls every repository read with made-up arguments, and `memories.searchSummaries` answers an empty query without asking the database. It now has a line in the test's `ARGUMENTS`.
- Items struck: none.

**S13.P6, 2026-12-28. Global search reads one page of memories.** L251 is closed. On the old code the test counted one statement on `memories` for each of six characters, each reading every column of every match. There are now two for a search, whatever the number of characters.

- `memories.searchSummaries` and `memories.countSummaryMatches` as in §5.9, over one shared filter. A tie on the date is broken by id. A query of more than 1,000 characters still finds nothing.
- The chats come from `chats.listForGlobalSearch()` and not from `listRows`, which S13.P16 builds. It selects the six columns a result needs. S13.P16 can fold it into `listRows({ exceptTypes })`.
- `chats.countByTagIds` came forward from S13.P16, because the route needs it. It takes `{ exceptTypes }`, since Calliope's conversations were never counted. `characters.countByTagIds` is beside it, so that a search for tags alone opens no vault. Both use `lib/database/repositories/tag-counts.ts`.
- The types left out of global search are a list, `CHAT_TYPES_OUTSIDE_GLOBAL_SEARCH`, from which `isListedInGlobalSearch` is derived, so that SQL and JavaScript use one rule.
- Three answers differ from before. Memories that cannot be read make the search fail with a 500, where it said that none matched (D6). A character whose vault cannot be read is named on its chats, messages and memories, and its memories are found. A memory row that does not validate is counted and shown, as S13.P3 settles for chat lines.
- The rank of a memory ignores case for the letters A to Z only, because SQL gives it. Since S13.P15 each hit says which rank it has, and the route no longer works it out again (L371).
- `GET /tags` and `GET /tags/[id]` still load every chat and character to count what carries a tag. S13.P20 converts callers of `chats.findAll`, and `countByTagIds` is there for it.
- Both raw reads give a NULL in a nullable column the schema's default, as a read through the collection does: a chat's `messageCount`, and a memory's `importance` and `source`. Without that, a chat with no stored count was left out with all its messages. A memory of importance 0 is now shown as 0; the route used to send 5.
- Left for S13.P7 or S13.P28: `memories.searchByContentAboutCharacter`. It has the shape of `searchByContent` (every column with the vector decoded, no limit, an empty list when the read fails). Neither phase names it. Its callers are two reads in `lib/services/character-optimizer.service.ts`.
- Items struck: none.

**S13.P29, 2026-12-28. Cases left by S13.P6 and S13.P13.** L314 and L315 are closed, and items 3 to 6 are built.

- **L314.** A group of messages or documents of which more than 100 match has `capped: true`. The route asks for 101 messages, and compares the document search's `totalCount` with what it returned; that count is bounded by the scan cap of 200, which is above the route's 100. The counts in the bar and the dialog read `100+`, the row reads "Show the first 100", and the end of the list says that there are more. A count in SQL was not chosen: it would decode every message in the fallback scan, and the matches beyond 100 would still not be readable. The 100 did not change.
- **L315.** `HeldLoop` has `cpuMs`, and `heldLoopRecord()` answers `longestWait` beside `longest`. A hold with less than 1% CPU time is a wait. One under a minute is still logged as a hold; the Almanack shows it after the longest pause, as a wait, when it was the longer. One of a minute or more is an information line, which now names what was open and allows for a disk.
- **Changed test.** `event-loop-delay.test.ts` asserted that a jump of 20 seconds with no CPU time was the longest pause. That was the fault.
- **Marks.** `apply job writes: <type>`, `after a job: …` (four), `job request: <method>`, `folder watcher: index`, `embed` and `poll`, `document store: count and embed`, `WAL checkpoint` with the database's name before it, and `start-up, in the background: plugin-updates`. Item 3 of S13.P30 is settled here. It asked to mark the WebSocket handlers too; they stay unmarked, and `platform.md` says why.
- **Departure: the mark of the polling walk is in `lib/files/recursive-watcher.ts`** and not around `snapshotStore`. After the walk, that module compares every file with the walk before, in one synchronous loop, so one mark covers both. Its handling of a single event is one `lstat` before the store's handler, and has no mark.
- **Departure: a database store's follow-up is not called a folder watcher**, since it has no folder. A job with no writes is marked by the caller of `applyWritesAtomically`, inside the queue's turn.
- Items struck: none.

**S13.P30, 2026-12-28. Cases left by S13.P13 and S13.P3.** Items 1, 2 and 4 are built. Item 3 is settled by S13.P29. The row closes no item of §4.

- **Item 1.** The Almanack's help page, the comments of `heldLoopRecord` and of `heldLoop` in the Almanack's types, and the CHANGELOG line of S13.P13 now say that the count begins with the background services.
- **Item 2.** `inBackground` takes a function, and its type refuses a promise already under way. On the old code the test found nothing marked in the first line of any of the ten pieces of work. Where the phase itself makes the call, the phase's own mark covered that stretch; the uploaded-text backfill, the scan of folders on disk, the settling of file references and the rewrite of the Commonplace mirrors are called from a `.then`, after the phase has ended, and had no mark during that stretch.
- **Item 2 changes nothing a user sees, so it has no CHANGELOG line.** A report of a held loop named the work before this row too: the label opened as soon as the first stretch returned its promise, in the same turn, so before the report's timer could fire. What changes is that the mark covers the first line, so the time it was opened, and its place in "longest open first", are right, and so is anything that reads the open operations during that stretch. A throw before the first wait is now a rejection of what `inBackground` returns.
- The plugin update check, which S13.P29 marked, now passes its function too. The wait for the plugin load stays outside the mark, and S13.P29's test of it passes unchanged.
- The vault backfill's `.catch` moved from the work to what `inBackground` returns. Inside, it would miss a throw before the first wait, which is now a rejection, and nothing would log it.
- **Item 3, settled by S13.P29**, which landed on `main` while this row was built: applying a job's writes, answering a host call and the folder watchers are marked there. It leaves the WebSocket handlers unmarked, with the reason in `platform.md`, and this row does not follow the wording above that asks for them.
- **Item 4.** Both tests follow the path their own call made, and pass while another entry with the same prefix appears. With the cleanup taken out of `extractZipToTemp`, and of `receiveRestoreUpload`, each fails.
- **Added:** `styles-and-import.test.ts` had the same fault with `qtap-theme-import-*`, and is mended the same way. No other test lists the system's temporary folder.
- **Changed tests:** only those three; none of them asserted a wrong result.
- Items struck: none.

**S13.P32, 2026-12-28. Cases left by S13.P13.** Both items are built. The row closes no item of §4 and changes nothing Quilltap does.

- **Item 1.** `platform.md` says that a hold can be up to 100 ms longer than `heldMs`, and that one of less than about 350 ms may be logged at debug only. The Almanack's help page and the CHANGELOG entry of S13.P13 say "about a third of a second or more".
- **Added, left by S13.P29:** the 1% CPU rule is a guess, and `platform.md` and the comment on `longestWait` now say what it misses: a sleep of a few seconds beside some tens of milliseconds of CPU is still recorded as `longest`. S13.P34 narrows that.
- **Item 2.** `phase-table.test.ts` holds that the server starts the reports before `scheduleCleanup()` and gives the stop to the shutdown drain, and `job-child-entry.test.ts` that the job child starts them at debug only. Each fails when its call is removed, commented out or changed, and the server's also when the start comes after the first scheduler. Nothing was wrong in the code, so both are regression tests.
- Items struck: none.

**S13.P33, 2026-12-28. Cases left by S13.P29.** Both items are built. They change tests only, so there is no CHANGELOG line. The row closes no item of §4.

- **Item 1.** Each case of `event-loop-delay.test.ts` starts from an empty record. With a hold of ten seconds put into the record by an earlier case, the L315 case fails without the reset (`longest` still names `import`) and passes with it.
- **Departure: the L315 case does not expect `longest` to be `null` after the sleep.** It expects no hold as long as the sleep. The case for a minute or more does the same, instead of comparing the whole record with the one before. With an empty record, a moment in which a loaded machine holds the loop for 100 ms would be written there and fail an exact comparison; before, an earlier case had usually left a longer one, which hid it.
- **Item 2.** A new case of `job-dispatcher-open-operations.test.ts` holds back the event loop's turn and finds none of the four `after a job: …` labels open until it comes, and each open when its hook runs. It fails with the wait moved inside the mark.
- **§6 says that no test held this order. Three did, by accident:** with the wait inside the mark, three older cases of the same file also find a label too many. None of them says what the rule is, and none looks at all four labels before their turn.
- Items struck: none.

**S13.P34, 2026-12-28. Cases left by S13.P29.** L405 is closed.

- **L405.** On a hold of a second or more, a wait is now one with less CPU time than 1% of the hold and one interval of the timer (100 ms in the server). The CPU time is counted from the timer's last run, so it includes that interval. On the old code the test (75 ms of CPU, then a jump of 5 seconds) recorded the jump as `longest`, with the open request named as at work.
- The two other tests passed before the fix and are regression tests: 1.3 seconds of work is still work, and a hold under a second gets no allowance.
- **The fault was narrower than item 1 says.** One busy thread uses at most about 100 ms in the interval, which is 1% of ten seconds, so it bites on a sleep of one to ten seconds. A longer one, or a sleep of just over a minute, was misjudged only when several threads were at work before it. Those can still pass the allowance, and a sleep under a second beside a few milliseconds of CPU is still `longest`. `platform.md` and the comment on `longestWait` say so.
- The tests start from the empty record that S13.P33's reset gives each case of the file.
- `HeldLoop.cpuMs` said that it was the CPU time used during the hold. Its comment now names the interval before it too.
- Items struck: none.

**S13.P5, 2026-12-28. The console and help lists count in SQL.** L256 is closed. On the old code the lists of the Brahma Console's and the help chat's conversations loaded every chat of the instance, and all three lists read the whole transcript of each conversation they show. Each list now takes one query for the messages and one for the files, whatever the number of conversations.

- `chats.findByTypes` and `chats.countAttachmentsByChatIds` throw on a failed read (D6). `listConversations(chats, repos)` gives each chat with its two counts, in the order given; the routes keep their own order and fields. S5.P20's factory can call it as it is.
- **Added: the lists and the three item reads answer 500 when they cannot count.** `getMessageCount` and `countMessagesByChatIds` lost their fallbacks (0 and an empty map), so the ratchet of S1 is lower by two fallbacks and one strict scope, the render job's. The chat list, their one other caller, says with `readOr` that it goes on with 0, as before.
- **Added: the rule behind it, with its door and gate.** *A list of conversations that could not be read says so, and never looks like a list with none in it.* Without it, the 500 above would have cost the help chat and Calliope their whole list without a word, where the old code listed each conversation with 0.
  - In the app the door is `injectLoadFailure` (`web/src/app/ui/load-failure.ts`), which was there. A search for the query keys of these lists found nine places. Four drew no failure: the Ask tab, Calliope's panel, a project's chats and the Merge dialog. They now show it with Retry. Four drew one by their own rule and now ask the door: the Console's list and its context dialog, a character's Conversations tab, and the help chat's picker. The Salon's list did already.
  - On the server, six routes answer such a list. Two use `findByTypes`. The other four (Calliope, the Salon's list, a project's chats, a character's chats) took a failed read for none, and now run their finder in `withStrictRepositoryFailures`: four more strict scopes in S1's ratchet, which S1.P28 folds away.
  - The gate is `__tests__/unit/architecture/conversation-lists-say-they-failed.test.ts`: one fence for the app, one for the routes, and a case that makes a new query key named like such a list be sorted. The app's fence allows the picker, which asks about whichever of its three lists is on show. The server's allows six places that are no list, and two that are and still take a failed read for none: the recent chats of the home page (`getHomeData`), where one failed read must not take the whole page, and the autonomous rooms. S1.P25 settles both, and the second fence goes with it.
- `findCalliopeByThemeDraft` itself still answers none on a failed read. Its other caller is the delete of a theme draft, which reads it after the files are gone and then leaves the draft's conversations behind. S1.P25, which turns the finders of this repository strict, has to move the delete's read ahead of the files.
- The number of messages can differ from before: a row that does not validate is counted, as S13.P3 settles for chat lines. A damaged list of attachments adds nothing to the number of files, as before, and does not stop the list. The number is only shown; what a delete removes is worked out separately (S13.P4).
- The help list asks for the number of files too and does not show it. One function serves the three, and the query is one more over the same rows.
- **Changed tests:** the stand-ins of `calliope/[id]/route.test.ts` and `one-run-per-conversation.test.ts` have a `getMessageCount`.
- Items struck: none.

**S13.P8, 2026-12-29. A conversation search scores before it reads.** L255 is closed. On the old code a search over 200 chunks with a limit of 5 read 200 texts, for a character and for the operator, and gave the event loop no turn. It now reads 5, or a few more when candidates are passed over.

- `conversationChunks.readVectorsForChats`, `findIdsMadeFromMessages` and `findByIds`, and `chats.findMessageIdsByPhrase`, all throw on a failed read (D6). `readVectorsForChats` lists the ids first and then reads by id, 200 at a time, so no batch scans the chats again. It also gives `interchangeIndex` and `participantNames`, which the phrase needs. S13.P15 can put it on `readInBatches`.
- `findWithEmbeddingsForChats` had no other caller and is gone, which S13.P28 had planned.
- **Departure: the chunks that may hold the phrase are not all loaded first.** Each is ranked as if it held the phrase, and its text is checked when it comes up; one that does not hold it goes back to its own place. The result is the same, and a common phrase no longer reads every chunk it is in.
- **Departure: the names of a chunk's speakers and a chat's title are candidates too.** They stand in a chunk's headings and in no message, so the index alone would have ended the boost for a search by name.
- **What the message index costs.** Three kinds of phrase no longer lift a chunk by themselves: one that only a post of Quilltap's staff or an inserted announcement (a row with `customAnnouncer`, posted under a character's or any other name) holds; one that stands only in the rest of a chunk's headings (their fixed wording, the dates, the numbers, the conversation id, and the list of all the chat's speakers that its first chunk carries); and one that begins inside a word. The name of somebody who speaks only later in a chat therefore lifts the chunks where that person speaks, and no longer the first. A chunk whose text is read anyway still gets its boost. A phrase in a script written without spaces goes to the walk, since the index takes a whole run of letters for one word. So does every phrase when the index cannot be read. A chunk that names no messages is always a candidate.
- **Added: a seat's view is taken again** when a text read after it names a message the view does not hold. The texts are now read after the first view, so a whisper posted in between would have been shown.
- **Added: a message the chat no longer has counts as not heard.** A chunk is made again only by a render, so it can still hold the text of a whisper that was deleted, or whose row does not validate. The chunk was shown as stored. It is now rebuilt from the messages that are there, or passed over when none are left. A chunk with a deleted public line is shown without it.
- **Added: the seat's messages and the rebuild of a partly hidden chunk are read in the strict scope.** Both are reads of the walk this phase rebuilt, and an empty answer there decides what a character is shown. The rebuild reads the transcript a second time, and a failure there dropped the hit as if the seat had heard none of it. The speakers' names still fall back to a role label. On the old code a transcript that could not be read hid nothing, and a character was shown chunks as stored, whispers included. The `search` tool logs the failure and goes on with its other sources, as before; its answer does not say so.
- **Not covered: the list of chats.** A failed read of it still counts as no chats, here (`findByCharacterId`, `findAll`) and one step earlier in a dated search (`findChatsInWindow`, whose empty answer also makes the census say that there were no conversations). That rule is wider than this phase: S1.P19 sweeps `lib/scriptorium`, S1.P21 the tool's handler, and S1.P25 makes these finders throw. There is no gate here for that reason.
- Yields are `yieldToEventLoop`, one for each batch and each group, for S13.P14 to replace. One batch or one group is the longest stretch, apart from the statement on the index and the read of one transcript.
- **Departure: the tests are in `__tests__/unit/lib/scriptorium/conversation-search-reads-real-sqlite.test.ts`.** The file §6 names tests another module, the search inside the open chat.
- **Changed tests:** the stand-ins of `conversation-search-whisper-visibility.test.ts` and `chat-window.test.ts` are on `fakeRepositories` and have the new reads; no assertion changed. The two cases of `conversation-chunks-upsert.test.ts` for the removed finder are now cases for `readVectorsForChats`, on real SQLite.
- Left: `searchDocumentChunks` scores chunks that `mount-chunk-cache.ts` holds with their text, and reads a store whole when it is not in the cache.
- Items struck: none.

**S13.P7, 2026-12-29. Recall counts and scores by id.** L257 is closed. On the old code a turn that names one entity ran `SELECT *` for it, vectors included, and a word search returned all of 620 matches. The names are now counted in SQL, the chosen ones are matched by id, and the index scores the ids. The rows of the pool are read once, without their vectors.

- `memories.countByContent`, `findIdsByContent`, `findByContent` (rows, best first, with a limit) and `findByIdsWithoutVectors`. The first three share one filter, and all four throw (D6). Rows are read by raw SQL over the table's columns but the vector; S13.P15's `selectColumns` can take that over.
- **The filters are part of the search by words**: tier, excluded ids, subject, source and minimum importance. Without that, rows that `hydrate` drops would use up the 500. The count that chooses a turn's names takes only the tier and the excluded ids, as before.
- **Departure: the floor is asked of the boosted score on the tool path.** §5.9 applies it before the hits join. A verbatim match is boosted in `hydrate`, after that, so the raw cosine would have dropped the matches the boost is for.
- **Added: with a window, the matches of the period take the 500 first**, with a vector and without one (`findByContent`'s `periodFirst`). Otherwise a dated search for a word in more than 500 memories could lose a match from the period named.
- **Added: the text strategy's period.** It read every row of the window to keep the newest `limit × 3`. `findIdsInEventWindow` now answers newest first, and only those are read.
- **Not taken: `memories.searchByContentAboutCharacter`**, which S13.P6 left to this row or to S13.P28. The phase does not name it, so it is as it was: every column, no limit, none on a failed read. It goes to S13.P28, and its failed read to S1.P26. It has three callers and not two: the third, the job that writes the memories of an unmasking, reads it in the strict scope already.
- **`searchByContent` is gone**, since nothing calls it. S13.P28 has one name less to remove. The ratchet of S1 is lower by one fallback.
- **A failed read.** `hydrate` took it for an empty pool. Now the text strategy is tried, and when it fails too the search throws. Every caller was checked: the turn, the proactive pass, Carina and the rehearsals catch it and log; the memories route answers an error, and so does `lookup_memories` when it is given a character; the `search` tool logs and leaves memories out, as it did for other failures. No row of the queue has the `search` tool's case, so it goes to an issue.
- **The rule "a failed read is not nothing there" is wider than this row.** Most finders of `memories` still answer empty or 0, and dozens of callers in `lib/` and `server/` use them. S1.P26 owns that. This row makes its own four reads throw, and the read of the picked rows in `unindexedNeighbourHits`, and adds no gate for the rest. Left to S1.P26 on the same paths: `hydrateNeighbours`; the two other reads of admission, named below; and the count per character by which `lookup_memories`, given no character, chooses whom to search, so a failed count there still says that nothing was found. `lookup_character` shows such a count as 0 memories held.
- **Admission.** `unindexedNeighbourHits` counts words on ids and reads the five it picks, whole and in the strict scope (one more in S1's ratchet), because the decider may write into one. A failed read stops the admission; before, it read as "no neighbours", which inserts a duplicate. **The price is a lost memory** where the caller logs a failed admission and goes on: automatic extraction (`admitDraft`, and the turn counts as read), a scene close and an established fact. The memory of an unmasking is tried again, and one added by hand answers an error. S4.P23 ends the loss for turns and S4.P24 for folds, closes and facts, when a window commits whole or not at all; until then it goes to an issue. The two other reads of rows that admission makes (the rows of the index's hits, and `resolveDigest`) still take a failed read for none, until S1.P26 makes the reads of `memories` throw.
- What can differ from before: a name in more than 500 memories brings its best 500; a word without vectors brings its 500 most important, those of a named period first; a memory row that does not validate is counted when names are weighed, as S13.P3 settles for chat lines; and the word search that follows a phrase with few matches now looks at the matches that may be used, where cold and excluded rows used to count.
- A chosen name is scanned twice, once for its count and once for its ids. Neither reads more than the text it compares.
- **The replay is not run.** `quilltap recall-replay` on the scratch instance is to be compared with the commit before this one. Until then the evidence is the probe fixture: its captured rankings pass unchanged.
- **Changed tests:** the stand-ins of the recall and admission suites, and the probe fixture's, have the new methods. `queue-and-translator-real-sqlite.test.ts` asserts literal matching (#192) on `findIdsByContent`.
- Items struck: none.

**S13.P14, 2026-12-29. One walker.** `forEachRow` and `mapRows` are in `lib/utils/for-each-row.ts`. The three private yields and the eleven inline ones are gone, and one more that had come into `lib/startup` since the count. The loops of `lib/search-replace`, `character-rename.service.ts` and P8's two use the walk.

- The turn falls after a row's function and before the next row is asked for. A source can therefore end the walk by what changed at the turn, and that is how a Stop reaches a replace: `untilStopped` (`lib/search-replace/until-stopped.ts`) asks before each record. A `signal` would have thrown, and a stopped replace answers its tallies. `untilStopped` also takes one turn before the first record, as the old loops did, so a Stop asked for while the list was read is heard.
- An array from an async source is a batch. One from an ordinary iterable is a row, such as an entry of a `Map`.
- **Each walk has a clock of its own**, so a plain loop around many short walks never gives a turn. The outer loop of the near-duplicate plan and of the vault summaries is a walk for that reason, and the gate counts a repository call in a walk that stands in a plain loop.
- **A Stop, or another request, now gets in about every 10 ms and no longer between every two records.** Records that take less than that together are done before it is heard.
- **Added: six loops that gave no turn at all.** In `lib/search-replace`: the preview over store documents, the listing of the stores, the preview over memories in the global tool and in the scoped one, and the planning before a rewrite of memories. In `sync-conversation-summary-titles.ts`: the summaries of one vault. Each has a test that failed on the old code. They have no ledger id. In the document sweep, which documents hold the term is worked out in a walk too.
- **Added: `enqueueMemoryMaintenanceMany` is a `mapRows`.** It counted its rows and yielded by itself.
- `loadCorpus` is now only a source, and gives no turn itself. Its one reader walks it.
- **The gate** is a set of three fences over `architecture/row-loops.json`: repository calls in a plain loop, a turn of the event loop outside `sleep.ts`, and a loop that counts and yields by itself. The first starts at 533 calls in 189 files under `unsorted`, and one under `small`. §1.1 counted 623 with a wider idea of a repository. The new count takes the receiver that S1's gate knows (`repositoryMethodCalled`), so a call on a renamed repository or behind a helper is not seen, as §1.1 says of helpers. `mapLimited` counts as a loop. S13.P24 and S13.P25 judge the lines.
- **Left: ten yields in seven files that are loops over rows and count for themselves**, under `ownTurns`: `chats-search.ops.ts`, `chats-transcript.ops.ts`, `restore-stripped.ts`, `backfill-upload-blob-text.ts`, `database-store.ts`, `queue-chat-renders.ts` and `archive-service.ts`. They do give turns. S13.P24 takes the one in `lib/memory`, S13.P25 the rest. `encodeRows` must give none inside a transaction.
- Two migrations keep their own yield: they have shipped.
- The unlock route's one `setImmediate` before start-up runs is `yieldToEventLoop` now, and no loop.
- The start-up passes that write give their turns where they did, between two owners, with one exception: `sync-conversation-summary-titles.ts` now gives them between the files of one vault too, after its folder was listed. That is safe because each file is read again, and its chat's title too, under the vault's lock (`oneChangePerVault`), a file that is gone by then is passed over, and the new text is written under the mtime of that read. In no pass does a new gap fall between a read and its write. S13.P24 checks each of them for what another writer may change at a turn.
- **Changed tests:** the suites that waited for a turn after every record use `__tests__/helpers/slow-rows.ts`, a clock on which every row takes longer than the budget. On it every walk of a call gives turns, so a case about one of several walks could pass on the turns of another. Those cases now look at how far their own walk had come when the waiting work ran, or let time pass only in its rows (`clockByHand`). Each walk of `lib/search-replace`, the character rename, the conversation search and the summaries pass was made a plain loop in turn, and at least one case failed each time.
- Items struck: none; the phase closes none.

**S13.P15, 2026-12-29. Reads name their columns.** §5.2 is built: `selectColumns` and `readInBatches` on the base repository, over `selectSoundRows` (`lib/database/repositories/select-columns.ts`), and the `heavy` list in the registry with `lib/database/heavy-columns.ts`. L371 is closed; the coordinator moved it here from S13.P31.

- **Departure: the filter is S3.P10's `Where` and not a `TypedQueryFilter`**, and the options are `orderBy`, `limit`, `offset` and `onSkipped`. The two methods are calls of `Table.select`, which takes a `Where`, and the filters of P6 to P8 need its `$sql`.
- **Added to the table layer:** `orderBy` also takes an order in SQL (`whereSql`), and `flags` answers a condition for each row. Recall orders by expressions, and a page of global search needs the rank it was ordered by.
- **Departure: three things joined the heavy list.** `chat_messages.description` is compressed, and the vectors of `help_docs` and `help_doc_chunks` are vectors, so the gate asks for them. The `content` of those two tables is long text, like that of the other chunks.
- `QueryOptions.projection` was gone already (S3.P4).
- **What stands on the two methods:** `characters.findNamesByIds`, `chats.findRoomTextMarks`, `findByTypes` and `listForGlobalSearch`, `memories.findIdsByContent`, `findByContent`, `findByIdsWithoutVectors` and `findByCharacterIdInBatches`, `conversationChunks.readVectorsForChats` and `findIdsMadeFromMessages`, and the three reads of `chat-documents.repository.ts`. `findByTypes` answers `ChatListRow` now, a chat without its heavy columns. S13.P16 can take the type.
- **Departure: `memories.searchSummaries` selects its columns and does not validate them** (`tableReads()`). S13.P6 settled that a memory whose row does not validate is counted and shown. Left out of the page and not of the total, it would leave the search dialog asking for a last page that never comes.
- **Departure: `readVectorsForChats` is not on `readInBatches`.** A page by id over some chats would scan their chunks again for each page. It still lists the ids first and reads by them.
- Not converted, because they are no selects of a row's columns: the grouped counts, and `findMessageIdsByPhrase`, which joins the message index.
- **What can differ from before.** A row with a damaged column that such a read needs is left out with a warning. The raw reads of P6 to P8, and the collection, filled in an empty list for some of those: a chat whose list of participants does not parse is missing from global search and from the Console's list, a conversation passage whose list of speakers does not parse is not searched, and a memory with a damaged vector or list is not looked at by maintenance. Damage in a column that is not read does no harm any more. `findRoomTextMarks` takes a list that is JSON and no list for a whisper, as it did one that does not parse.
- **The open documents.** `LIKE` folds the letters A to Z only and the two lookups fold every letter, so the pattern leaves open whatever another letter could have been recorded as, and `rowsAtPath` and `rowsUnderFolder` decide, as they do in the job child's overlay. A test asks for every letter that has a lower case. A path written without ASCII letters can still read many rows. The overlay reads the whole table when the job has opened or moved a document, because it looks for a moved one where the job still sees it. The comments that said every store treats two spellings as one path are corrected.
- **The gates.** `heavy-columns.test.ts`, and `count-by-length.test.ts` with `architecture/count-by-length.json`. The second also refuses a variable that is used for its length alone. It starts at 19 reads in 17 files.
- **Changed tests:** seven suites on real SQLite, or on a stand-in of the manager, now mock `getRawDatabase` or have a logger with `child`; the base repository loads the client. `chat-documents-find-under-folder.test.ts` stubs `selectColumns` in place of `findAll`. No assertion changed.
- Items struck: none.

**S13.P2, 2026-12-29. A digest is found by one scan.** L258 is closed. `findDigestsContainingMembers` runs one statement per holder, however many members it is given.

- **Departure: no yield between holders.** This spec asked for one. A consolidation that wrote in that turn could leave a digest deleted although it had just gained a living member, or a new digest that names only a deleted memory. The planning reads of `retireMemories` and its delete must see one state, and one statement takes about 12 ms on 30,000 memories. A test holds that no turn falls between two holders.
- **What can differ from before.** A digest whose stored list is not valid JSON is no longer returned. It used to come back with a null list when its text held the id, and the cascade kept it with a warning. It is still kept, without the warning. A list that is valid JSON and not an array still comes back as null.
- **Changed test:** `memory-regenerate-unreadable-chat.test.ts` makes this read fail by its SQL text, so its pattern follows the new statement.
- Items struck: none.

**S13.P10 (part), 2026-12-30. The two requests have a limit.** L261 is closed. The phase stays open for the `callHost` warning of §5.8. An outside coding tool wrote this part from a brief.

- `searchNpm` and the Serper fallback go through `safeFetch` with 15 seconds and 5 MiB. `searchNpm` throws on every failure, and an answer with no list of results is one. `handleSearch` answers 502 with a sentence when no search could be made, and goes on with the searches that answered when one failed alone. The Plugins card already shows an API error.
- The gate is `bare-fetch.test.ts`, on `defineFence`, reading the syntax tree. Its list holds five files of browser code that sit in a lower layer.
- **Departure: the plugin templates in `lib/cli-core` are not on the list.** §5.8 expected them there. They hold `fetch(` only inside strings, which a fence over the syntax tree does not see, and an allowance that matches nothing fails.
- **Left out on purpose: `callHost`.** S4.P12 and S4.P18 change that function. Its warning at 60 seconds is still owed, with one of them or as the rest of this phase.
- **Changed test:** `web-search-handler.test.ts` mocks `safeFetch` in place of the global `fetch`; every case and assertion is kept.
- Items struck: none.

**S13.P11, 2026-12-31. The list mode by `messageId` is retired.** L262 is closed (#1513). The route and the contract no longer take the parameter; a request with neither `characterId` nor `chatId` is a 400 that names those two. `messageId` beside either of them is ignored, as it was. No departure from the plan. An outside coding tool wrote this row from a brief.

**S13.P4, 2026-12-31. A chat's pictures are listed in one query and deleted in batches.** L252 is closed (#1519). On the old code 40 pictures of a deleted character took 42 passes over `chat_messages`, and 26 took 28. Now each batch of up to 25 takes two: the check just before it, and the door's own.

- `findAttachmentIdsInChats` is on `ChatMessagesOps` and `ChatsRepository`. A list counts as damaged by S6.P3's definition: anything but an array of text and nothing else. The answer names those messages beside the ids of the others. Only a failed read throws, because no caller wants a throw for one damaged list.
- `deleteStoredFiles` takes `eachAt`, the place where the caller found each file. With it the uses are asked once for all, and each file is then judged by itself: one in use, moved or refused is kept, and the rest go. Without it the function is as it was, all or nothing, because a folder's delete needs that. `findFileUses` also answers which of the files are used (`usedIds`). `deleteFileCompletely` is gone.
- **Struck: L254.** Its test passed before the change: S11.P1 had already taken the transcripts out of the preview. Nothing was changed for it. The gate covers its file.
- **Departure: `findPicturesOnlyIn` does not ask `findAttachmentIdsInChats`**, whose one caller is the console delete. Under S11.P1's rule a picture that only a line names is never one that may go, since it was not made there. `files-of-deleted-chats.ts` is as it was before this row.
- **Decided anew (§8): a damaged list holds nothing back.** The first version of this row stopped the pictures of the character delete, its own portraits too, and kept every file of a console conversation. The preview and the delete answer as they did before this row. `attachmentListsUnreadable` is new in the answer of the two console deletes, and null when the messages could not be read; the app does not read it yet.
- **What can differ from before.** The door used to ask what uses a picture just before each one, and now asks just before each batch. The readers of this row measured that no turn of the event loop happens within a batch, so a request that has to wait for a turn cannot take a picture up between the batch's question and its delete.
- **Measured by the same readers:** with 2,000 pictures in 300 chats the delete took 4.1 s against 37.9 s, and the longest hold was 68 ms against 537 ms.
- `concierge-and-images.md` says nothing that this phase changes and is as it was. `characters.md` is changed instead.
- **Changed tests:** `cascade-delete.test.ts` stands in for `deleteStoredFiles` and no longer for `deleteStoredFile`; the stand-in chats of `attachments-store.test.ts` answer the new method; the allowance in `deletes-close-open-documents.test.ts` names `deleteOwnedImages`. Three cases of `cascade-delete-own-pictures.integration.test.ts` act when the door has read the links of its batch, which is one read now; what they assert is unchanged, and each also asserts that its moment came. `cascade-delete-pictures.integration.test.ts` and `file-uses-from-messages.test.ts` pass unedited.
- Items struck: L254.

**S13.P12, 2027-01-01. The LLM log list has pages.** L263 is closed (#1601). With 1,200 logs in a chat the route answered a total of 500 and no second page; it now answers the real total, and `offset` reads further.

- The chat listing with its messages asks for the chat's message ids by a narrow read, `findMessageIds` (`chats-messages.ops.ts`), and no longer loads the transcript. `findAllForChat` is gone.
- The Inspector reads pages of 500 as one infinite query. It says "Showing the newest 500 of 1,800" while there are more, and **Show older calls** reads the next page. The next offset is the server's `offset + limit`, not the number of rows received, because a damaged row is left out of a page. A call that arrives on two pages, when one was logged between the reads, is shown once.
- **Departure: every listing of LLM logs is ordered by `createdAt`, then `id`.** Paging needs one fixed order, and logs of one instant had none. Five assertions of older tests changed for it.
- **Departure: a failed read of this listing is a 500, and the panel shows an error with Retry**, where it said that there were no entries. The page and the count run in one strict scope. The other listings of the route keep their soft reads (#1602).
- **Decided during the run:** a refresh, the one after each turn included, reads again every page loaded so far; pressing the button or Retry moves the focus to the list, so that Escape and Tab stay in the panel, and clears the marked line; no index on `llm_logs.messageId`, which would be a migration.
- The route's tests are in a new file over real SQLite, `llm-logs-chat-paging.test.ts`, because the hand-made mocks of `llm-logs-api.test.ts` cannot show the cap.
- The row was built from a brief meant for a coding tool outside the run, by two agents one after the other, and landed from the second build. It had one reader (D26).
- Left: #1602.

**S13.P9, 2027-01-01. The Conversations tab asks the index.** L253 is closed (#1651). Built outside the run from a brief written without building the row, returned as one commit, read by one reader and landed by the coordinator.

- `chats.findChatIdsMatching(text, chatIds)` asks the message index through `buildFtsMatchExpression`, with the search bar's eligibility rule, so posts by the staff are not searched. Words match whole, the last by its beginning.
- A term the index cannot serve (single letters, punctuation) and, by the owner's ruling of this date, a term holding any letter of a script written without spaces keep the scan by any part. The check is the file's own `UNSPACED_SCRIPT`, the one `findMessageIdsByPhrase` uses.
- The scan, for this search and for Search & Replace, goes 20 chats to a statement inside `forEachRow`. `findChatIdsWithMessageText` stays for Search & Replace, now with a required list of chats.
- Blank text, no chats and text over 1,000 characters answer none without a query. A failed index read throws; there is no fallback to the scan.
- Departures: none. At the landing the help sentence about the search bar was narrowed to its **Messages** category, and the route's comment names the other reasons for the scan.
- Left: #1652. The search bar's own gap for scripts without spaces is #1645.

**S13.P10 (the rest), 2027-01-01. A host call that waits a minute is logged.** With this the phase is complete.

- `callHost` still has no limit. After 60 seconds without an answer it logs a warning with the method, the request, the job and its attempt, once for each call. When the answer comes, or the failure, a second warning gives the whole wait. A call answered sooner leaves nothing behind. The test is `host-rpc-slow-call.test.ts`.
- **Already in the tree, nothing built again:** `searchNpm` throws, the route answers 502 when both searches failed, and one that failed alone is logged. The tests of 2026-12-30 pass on the base commit.
- **The unverified item of §4, "A failed npm search reads as 'no plugins found'", was real.** The route as it stood before 2026-12-30 answers 200 with no results when npm answers 503. It was fixed with L261, and #1445 describes both.
- Departures: a debug line for each call as it is sent, which §5.8 does not ask for. The mechanism is described in BACKGROUND_JOBS_CHILD.md too, which the phase does not name.
- Items struck: none. Left: nothing. The limit on a plugin's tool list is S12.P9's.
