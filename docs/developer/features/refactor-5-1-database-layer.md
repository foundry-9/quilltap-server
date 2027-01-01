# Refactor 5.1 — The database layer: one transaction door

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Spec S3 of the [5.1 backend refactor](refactor-5-1.md); its phases are queued in the [runbook](refactor-5-1-runbook.md). It gives the repositories a synchronous typed table layer and one unit of work, moves both async transactions onto it, replaces the two definitions of each table with one registry, and makes the filter language refuse what it cannot answer before shrinking it.

Line numbers drift, so sites are named by file and symbol. The other specs are named S1 to S17; what each owns is in §3.

## 1. The problem

**A transaction is open to other writers.** `better-sqlite3` is synchronous, but the repositories are `async`, and `db.transaction` needs a synchronous body. So a group of ordinary repository writes that must land together has two choices today: raw SQL, or a transaction opened by hand around `await`s on the one shared connection. Two places do the second:

- `applyPartition` (`lib/background-jobs/host/job-dispatcher.ts`) commits a job's writes. It runs `BEGIN IMMEDIATE`, awaits each replayed repository call, then `COMMIT`.
- `withTransaction` (`lib/database/manager.ts`, through `SQLiteTransaction` in `lib/database/backends/sqlite/backend.ts`) has two callers: the overwriting chat import (`importChats`, `lib/import/quilltap-import/import-entities.ts`) and `UsersRepository.migrateUserId`.

Any other promise chain that is runnable in the same microtask drain can write between two of those `await`s. Its writes join the open transaction and are undone if it rolls back. This has been reproduced. When two job results arrive together, `applyWritesAtomically` releases the apply chain, job B's transaction opens, and job A's `pumpClaim` claims job C inside it. If B's batch then fails, C's claim is rolled back while the job child is already running C. C is claimed again with the same attempt number, passes the stale-attempt check, and its writes are applied twice.

The only guard is `watchForEventLoopYield` in the dispatcher. It is off in production, it runs after the fact, and it cannot see a microtask. The import has a comment instead.

**Ordinary work goes without a transaction.** Because joining one is hard, multi-statement work mostly has none: `ChatsRepository.delete` (row, messages, annotations), `addMessage` (message, then the chat row), `ChatDocumentsRepository.update` (delete the twin, then update), `HelpDocChunksRepository.replaceForDoc`, `ConnectionProfilesRepository.delete`, `ChatInformsRepository.createBatch` and `markConsumed`, `WardrobeWearRepository.commitEquippedOutfit`. A failure between two statements leaves half the change.

**Each table is defined twice.** The migrations and the bootstrap snapshot make the real tables. `generateDDL` (`lib/database/schema-translator.ts`) makes another version from the Zod schema the first time a repository is used, hidden by `IF NOT EXISTS`. A dropped table has come back this way once: `drop-resurrected-wardrobe-items-table-v1` exists to remove it. Column codecs (JSON, boolean, array) hang on the same first-use call, and BLOB and compressed columns are a third, hand-kept list in `initializeDatabase`. A collection fetched before its table was "ensured" returns JSON as text and may decode an unexpected buffer as an embedding.

**The filter language is a second query dialect that can answer wrongly without failing.** `{ field: undefined }` means `IS NULL`, on deletes as well. `{ $or: [] }` and `{ tags: [] }` match every row. `updateOne` updates every match and reports one. `insertMany` binds by position using the first row's keys. `findOneAndUpdate({ upsert: true })` logs a warning and does nothing. `projection` is accepted and ignored.

### Measures

Non-test files. Line counts are `rg -n`; the rest name their method.

| Finding | Measure | How counted |
|---|---|---|
| `.transaction(` in `lib/` and `server/` | 44 lines in 21 files, some of them comments | `rg` |
| Calls of the synchronous main-database door | 16 of `runAtomicallyOnMainDb`, plus 2 of the private copy in `wardrobe-wear.repository.ts` | `rg`, read by hand |
| Async transactions driven by hand | 2 | `rg` for `BEGIN` and `COMMIT` |
| Repositories with a generated schema | 44: 33 on main, 9 on the mount index, 2 on the LLM logs | scratch script over the repository container |
| Generated `CREATE TABLE`s that differ from the snapshot | 36 of 44 | scratch script: `generateDDL` in an in-memory database, `pragma_table_info` compared by column |
| Schema fields with no column | none, except the store-resident fields of `projects` (21) and `groups` (6), which are stripped before a write | same script |
| Tables in the snapshot | main 42, mount index 13, LLM logs 2 | same script |
| Main tables outside those 33 repositories | 9: `chat_messages` and `api_keys` (a schema, reached through another repository) and 7 written with raw SQL, 4 of which have a row schema | same script |
| Unique indexes and foreign-key tables on main | 12 and 14; generated DDL emits neither | same script |
| `idx_<table>_createdAt` indexes on main | 35, of which 27 are named in no migration: they exist only because a repository was used | snapshot against `rg` |
| Collection filters written as object literals | 223 calls; none has a value whose type can be `undefined`; 4 use a spread | TypeScript checker over `lib/` and `server/` |
| Casts that switch filter checking off | 152 `as TypedQueryFilter`, 59 `as never`, `as QueryFilter` or `as UpdateSpec` | `rg` in the repositories |
| Raw SQL beside the filters | 196 `.prepare(` and 76 `rawQuery` lines in the repositories | `rg` |
| Operators with no caller | `$push`, `$pull`, `$addToSet`, `$unset`, `$ieq`, `$startsWith`, `$not`, `$regex`, `$and` | `rg` outside the backend |

Issues this explains: #404 (first-use DDL in the job child), #414 (find-then-create with no unique index), #767 (indexes only a used instance has), #1020 and #1099 (an overwriting import that stopped partway).

## 2. Goal

- One way to open a transaction on any of the three databases: `unitOfWork(target, who, work)`. Its body is synchronous by type and at run time, and it nests as savepoints.
- Ordinary repository writes can join it.
- No `BEGIN` is driven by hand in server code. Nothing can write inside somebody else's transaction, because nothing else can run while one is open.
- One registry says what tables exist, where, with what columns and codecs. A test compares it with the snapshot.
- No statement creates or alters a table on the main database at run time, outside a named list of start-up steps.
- A filter that names an unknown field, holds `undefined` or is empty where that is dangerous throws. The operators left are the ones in use, and they are checked by the compiler.

## 3. Non-goals

| Not here | Owner |
|---|---|
| Whether a failed read throws or falls back, what `safeQuery` may swallow, and the error for a damaged row | S1 |
| Patch-only `update`, `mutate`, `updateIf`, JSON and list deltas, keyed doors | S2. S2.P5 builds its primitives on S3.P10's unit of work and table. |
| Which jobs run in the child, the document overlays and replay rules, completion inside the apply transaction, typed outcomes, enqueue dedupe | S4 |
| Status codes and route bodies | S5 |
| Change events. This spec supplies `afterCommit` only. | S6 |
| The line door, the transcript replay door, the Staff post door | S7 |
| Writing to a store's files from a unit of work | S8 |
| Mount-index schema, and making its tables when the database is opened | S9 |
| Work that spans two databases | S11. SQLite gives no transaction across them here, and this spec does not pretend to. The job applier keeps the order it has today: the siblings commit inside the open main transaction (S4 §5.4). |
| Which reads leave out heavy columns, yielding loops, transcript counters in SQL | S13. The table layer supplies the column select, and S13.P15 the list of heavy columns. |
| The CLI's own transactions in `packages/quilltap` | S16 |
| Typed fake repositories, and inverting older gates | S17 |

Also left out on purpose:

- **Raw SQL stays where it is the clearer tool**: joins, aggregates, full-text search, `qt_text()`. It gains the unit of work, not a query builder.
- **The LLM-logs tables keep their first-use DDL.** A failed open of that file must not stop the server, and the file can be recreated while the main ledger says every migration has run.
- **Store-backed writes cannot join a unit of work.** Projects, groups and characters keep fields in vault files, and a file write is not a row write.

## 4. Known state

**Verified by reading or by a script on 2026-12-28:** every count in §1. The driver is built so that an unknown quoted name is an error (`SQLITE_ERROR: no such column`), so the comment on `translateSort` that says SQLite reads it as a string is wrong for this driver. `better-sqlite3` nests `.immediate()` inside an open transaction as a savepoint, and throws when a transaction function returns a promise. The promise's own code has started by then, so the compile-time refusal matters too.

**Run:** the double claim in L054, against the real dispatcher and queue on a throwaway instance: the third job was sent to the child twice in every run where the second job's batch failed, and once in every control run. The loss of a *completion* was not seen in those runs; it was expected to follow from the same mechanism, but its test passed when S3.P1 landed (§9).

**Traced only:** L055.

**Why this is not worse today.** A web request normally starts in its own event-loop turn, and an apply body has no real wait in it, so the two do not interleave. That is luck, not a rule: one real wait added to any replayed method removes it.

### Items

| Id | Severity | Title | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L054 (#1180) | high | A job whose writes fail can undo another job's completion or claim, so that job runs twice | `lib/background-jobs/host/job-dispatcher.ts`: `applyPartition`, `applyWritesAtomically`, `handleChildJobResult`, `pumpClaim` | run (the claim, and the pause of a failed room); the completion half struck: its test passes | S3.P1; made impossible by S3.P18 |
| L055 (#1611) | low | An Inform that was not stored leaves its record in the transcript | `server/routes/v1/chats/[id]/actions/inform.ts`: `handleInform`; `lib/database/repositories/chat-informs.repository.ts`: `createBatch` | traced | S3.P2 |
| L360 (#1298) | medium | Data a plugin saves for a character comes back as JSON text instead of the value that was saved | `lib/database/repositories/character-plugin-data.repository.ts` | run | S3.P25 |

### Further candidates, not verified

| Candidate | Site | Status | Where it is dealt with |
|---|---|---|---|
| A failed set-up of the messages collection is swallowed; every message then fails validation and the transcript reads as empty | `ChatsRepository.ensureMessagesCollectionInitialized` | its test failed on HEAD, so the method had the fault; an instance cannot reach it, because the first migration makes the table and its index, so that the set-up had nothing to do. Fixed, no issue | S3.P7 deleted the method |
| `insertMany` puts a value in the wrong column when two rows have different optional keys | `SQLiteCollection.insertMany` | its test failed on HEAD, so the method had the fault; no caller reached it, because the one there is builds uniform rows. Fixed, no issue | S3.P3 |
| A corrupt compressed value is answered as the raw bytes, and a later whole-row update stores that | `blobToText`, `lib/database/text-compression.ts` | unverified | S3.P10 gives the table layer a strict decode; S3.P20 and S3.P22 move the repositories that hold compressed columns onto it. S1.P9 owns the error callers see |
| A vector embedded again during a wait is overwritten by the old one, shortened | `reapplyTable`, `lib/embedding/reapply-profile.ts` | its test failed on HEAD, on real SQLite: the page had been read when another transaction held the connection. Fixed (#1379) | S3.P4, which owned it for S1 and S2 as well |
| A job of a type this build does not know is claimed, then fails validation, and is retried until dead | `BackgroundJobsRepository.claimNextJob` | unverified | S4.P9: a payload that does not parse is given up at the claim |
| Editing a message answers 404 when the database write failed | the message edit route | unverified | S1.P12 |

## 5. Design

Everything new in `lib/` is under `lib/database/`, which `architecture/layers.json` puts in the data layer. No layer entry changes.

### 5.1 The unit of work

`lib/database/unit-of-work.ts`:

```ts
/** Refuses a body that is, or may be, a promise. */
type NotAPromise<R> = [Extract<R, PromiseLike<unknown>>] extends [never] ? unknown : never

export interface UnitOfWork {
  readonly target: RepositoryDbTarget            // 'main' | 'mountIndex' | 'llmLogs'
  /** The raw connection, for SQL the table layer does not write. */
  readonly db: DatabaseType
  /** The typed table; a table of another database does not compile. */
  table<D extends TableDefinition>(definition: D): Table<RowOf<D>>
  /** Runs once the outermost transaction has committed; dropped if this level rolls back. */
  afterCommit(fn: () => void): void
}

export function unitOfWork<R>(
  target: RepositoryDbTarget,
  who: string,
  work: (tx: UnitOfWork) => R & NotAPromise<R>,
): R
```

Rules:

- **It is synchronous.** An `async` body, or one that may return a promise, does not compile. If a cast gets one through, the driver throws and the transaction rolls back.
- **It nests.** The outermost call runs `BEGIN IMMEDIATE`. A call inside another on the same database is a savepoint, so a caught failure inside undoes only the inner part.
- **A handle dies with its level.** Using `tx` after its call has returned throws `UnitOfWorkClosedError`. This catches a handle kept by a callback.
- **It throws on failure**, always, whatever fallback scope it is in. There is no fallback argument.
- **`afterCommit`** callbacks run in order, after the outer `COMMIT` and before `unitOfWork` returns. A callback that throws is logged at error and the rest still run: the data is already saved. This is where hints and cache drops go. S6.P13 builds its change events on it.
- **Units on two databases may nest, and stay separate.** Each has its own `COMMIT` and its own `afterCommit` list. An inner unit on another database that throws takes the outer one down with it; one that has committed stays committed if the outer one then fails. Only work that can be repeated may be written this way. The job applier is the one caller (§5.6).
- **It refuses where it cannot be right.** In the job child (`isJobChild()`, whose connections are read-only) and in a dry scope (`isInDryScope()`, except for the LLM logs) it throws before `BEGIN`, naming `who`.
- **It says how long it held the thread.** A debug line with `who`, target, depth and duration; a warning over 250 ms.

Real I/O is refused by refusing `await`, and there is no exception. A synchronous disk call would still compile, so the rule is written in the rules file too: files are read before a unit opens and written after it commits. The one caller that broke it, the staged-file rename in the job applier, has no writer left and is deleted by S4.P8.

The open level is kept per connection in a `processSingleton` (`database.unitOfWork`), as the platform rules ask.

`runAtomicallyOnMainDb`, `WardrobeWearRepository.runAtomically`, and the three helpers in `backends/sqlite/client.ts` that nobody calls (`withTransaction`, `withImmediateTransaction`, `withExclusiveTransaction`) are deleted. `requireMainDb` stays for reads.

### 5.2 The table layer

`lib/database/table.ts`. A `Table<Row>` is made from a registry entry and an open connection. All methods are synchronous and all throw.

```ts
export interface Table<Row> {
  get(id: string): Row | null
  getStored(id: string): { row: Partial<Row>; unreadable: readonly UnreadableColumnError[] } | null
  select(where: Where<Row> | AllRows): Row[]
  select<K extends keyof Row>(where: Where<Row> | AllRows, o: SelectOptions<Row> & { columns: readonly K[] }): Pick<Row, K>[]
  select(where: Where<Row> | AllRows, o: SelectOptions<Row>): Row[]
  count(where: Where<Row> | AllRows): number
  insert(row: Row): void
  insertAll(rows: readonly Row[]): number
  updateById(id: string, set: Partial<Row>): boolean
  updateWhere(where: Where<Row> | AllRows, set: Partial<Row>): number
  increment(id: string, by: NumericPatch<Row>, set?: Partial<Row>): boolean
  deleteById(id: string): boolean
  deleteWhere(where: Where<Row> | AllRows): number
}
export const ALL_ROWS: unique symbol
```

- `SelectOptions` has `orderBy`, `limit`, `offset`, `columns` and `onUnreadable`. A column that `columns` does not name is neither read nor decoded. Which columns are heavy is S13.P15's list; it becomes a `heavy` list on the table's definition.
- `Where<Row>` keeps the object-literal form the repositories use today, so converting a caller is mostly deleting a cast. Per field: a value, `null`, or `$in`, `$nin`, `$ne`, `$lt`, `$lte`, `$gt`, `$gte`, `$exists`, `$contains`. Across fields: `$or`. A `$eq` is written as the plain value.
- Two operators replace meanings that depend on the column kind today: `$hasAny` for a JSON list (`tags`, `keywords`), and `$hasMatch` for a list of objects (`participants` by `characterId`).
- `$expr`, dotted paths (`payload.chatId`), and `$like` are not carried over. Their callers use `whereSql(text, params)`, a fragment that can be placed in a `Where`. Only `background-jobs`, `chats` and `characters` need it.
- The empty object is refused by `updateWhere` and `deleteWhere`. A caller that means every row says `ALL_ROWS`.
- `undefined` in a `where` throws. `undefined` in a `set` means "leave this column alone", and `null` clears it. At the repository, S2.P4's rule is that a field *named* with `undefined` is cleared, as it is today; the base turns that into `null` before it reaches the table, so the two rules do not meet.
- `insertAll` prepares one statement per distinct set of keys, never one for all.
- Decoding is strict: JSON or compressed bytes that cannot be read throw `UnreadableColumnError` (table, column, row id; never the value). It extends S1.P9's `UnreadableError`, and S2.P5's `mutateJson` throws the same class. Rows are not validated here: the repository validates.
- One bad row must not empty a list (S1's rule). `onUnreadable(error)` leaves the row out and tells the caller, and the base list finders pass it, so an undecodable row is treated as an invalid one: left out, with one warning. Without the option, `select` throws. `get` always throws.
- `getStored(id)` answers the row with the columns that would not decode left out and named beside it. Only S1.P11's `readForUpdate` uses it, so a patch that replaces a damaged column can still land.
- The legacy `userId` column is still filled at the insert (`withLegacyOwner`).

SQL is built in one file, `lib/database/table-sql.ts`, from the parts of `query-translator.ts` that remain. Codecs live in `lib/database/table-codec.ts`, taken from `hydrateRow` and `documentToRow`.

### 5.3 The registry

`lib/database/tables/` has one file per area (`chats.ts`, `characters.ts`, `memory.ts`, `jobs.ts`, `settings.ts`, `help.ts`, `mount-index.ts`, `llm-logs.ts`) and `index.ts`, which exports `ALL_TABLES`.

```ts
export const chatMessages = defineTable({
  name: 'chat_messages',
  database: 'main',
  schema: ChatMessageRowSchema,
  compressed: ['content', 'opaqueContent', 'description'],
  booleans: ['isSilentMessage', 'isEstablishedFact'],
  extraColumns: ['context'],
})
```

- `blob`, `compressed` and `booleans` are typed as keys of the schema.
- `booleans` names a boolean column whose schema type hides it. Two columns need it, both on `chat_messages`: they are a union of a boolean and a number, so today only the name guess below decodes them.
- `extraColumns` names a column the schema leaves out: the legacy `userId`, and the six columns of `chats` that were kept out of the schema so that a whole-row update could not rewind them. S2.P4 removes that danger, but they stay outside, because what is outside the schema does not travel in an export or a backup. S6.P16's four columns on `chats` join the list for the same reason.
- A definition describes the stored row. So `projects` and `groups` are registered with `ProjectRowSchema` and `GroupRowSchema`, which already match their columns, while their repositories go on validating the whole entity.
- `held_mail`, `chat_wardrobe_history`, `chat_avatar_timeline` and `chat_disguise_timeline` already have row schemas that match, and are registered with them.
- A table with no schema is `defineRawTable({ name, database, columns })`: `instance_settings`, `chat_messages_fts`, `chat_messages_fts_map`, and on the mount index `doc_mount_blobs`, `doc_mount_link_aliases`, `doc_mount_link_meta` and `doc_mount_link_subjects`.
- `ChatMessageRowSchema` moves out of `chats-messages.ops.ts` to `lib/schemas/`, so that the registry imports no repository.
- Codecs are worked out by `defineTable` at import, with today's `classifySchemaColumns`. There is no registration step, so there is no moment at which a table is known but its codecs are not.
- **A new table is an entry here first.** Its migration creates it, and its definition goes into the file for its area; the check of S3.P6 fails until both are there. Its other answers are given elsewhere: its wipe rule (S11.P12), its realtime declaration (S6.P8), its arrival in an import and a restore (S14.P20), and `DDL.md` with the bootstrap snapshot. The phase that adds the table lists all five. If it lands before S3.P5, S3.P5 adds the definition with the rest.

Repositories pass their definition to `super(...)` in place of a table name, and keep their own schema for validation where it is wider than the row.

**Deleted:** `registerBlobColumns` and `registerCompressedColumns` on the backend and the manager, the hand-kept list in `initializeDatabase`, the `registerBlobColumns` calls in four repositories, `ensureMessagesCollectionInitialized`, decoding a boolean by its name (`key.startsWith('is')`), and the "unexpected buffer is an embedding" branch.

### 5.4 No table is made on the main database at run time

- `ensureCollection` and its callers are deleted. `generateDDL` stays for the dedicated databases. S9.P17 makes the mount-index tables when the database is opened, and then only the LLM logs use it. `compareSchemas`, `generateAlterStatements` and `SchemaDiff`, which only a test uses, go.
- **A migration must come first.** `add-created-at-indexes-v1` creates the 35 `idx_<table>_createdAt` indexes, from a frozen list, wherever the table exists and the index does not. Until now an upgraded instance got them by being used. It changes no row.
- The start-up check `verifyStructuralTables` covers every registered main table, not one. A missing table or column is logged once and reported by `/api/health`, as it is for the mount index. It does not stop the start.

What is lost: a main table deleted by hand used to come back empty. Now its reads fail and the health check says which table. That is the safer answer, since the table that came back had none of its unique indexes or foreign keys.

### 5.5 How a repository write joins

Every repository write gets a synchronous core that takes the open unit of work. The async method becomes a thin wrapper:

```ts
createSync(tx: UnitOfWork, data: NewRow<T>, options?: CreateOptions): T
updateSync(tx: UnitOfWork, id: string, patch: Partial<T>): T | null
deleteSync(tx: UnitOfWork, id: string): boolean

async create(data, options) {
  return this.safeWrite(() => unitOfWork(this.dbTarget, this.who, (tx) => this.createSync(tx, data, options)), …)
}
```

`safeWrite` is S1.P9's wrapper: it logs and rethrows, and takes no fallback.

A caller that needs several writes to land together:

```ts
unitOfWork('main', 'Inform', (tx) => {
  repos.chatInforms.createBatchSync(tx, batch)
  repos.chats.addMessageSync(tx, chatId, record)
})
```

- **An override must not be skipped.** 17 classes override `create`, 15 `update` and 13 `delete`, mostly to add a guard. Moving the body into the `Sync` form is what converts a class. Until then, calling the base core on a class that overrides only the async form throws `NotJoinableError`. The unconverted classes are a list in the gate that can only shrink.
- `AbstractStoreBackedRepository` cannot join a create or an update, because those also write vault files: its `createSync`, `updateSync` and `deleteSync` always throw. It has one door for the row alone, `deleteRowSync(tx, id)`, which its own `delete` uses before the clean-up in the other databases. S11.P17 and S11.P19 call it from their commit. `CharactersRepository.replaceWith` keeps its own unit around its rows.
- The name rule: a method ending in `Sync` takes a `UnitOfWork` first and is parent-only. `classifyRepositoryMethod` gains the kind `parentOnly`. The job child's proxy and the dry scope throw on it, where the `create` prefix would otherwise have had it buffered.
- Hints published after a write move into `tx.afterCommit`, so a rolled-back write is never announced.
- The cores make no decision about a chat's lines, seats or turns. S7 shapes its line door on them (S7.P13) and opens no transaction of its own.
- `upsertByKey` becomes a find and an insert in one unit of work, so its keyed lock and its re-read after a lost race go. The three repositories that still do it by hand use it: `embedding-status` (`upsertStatus`), `conversation-chunks` (`upsert`) and `owner-doc-mount-links` (`link`). S1.P27 converts the fourth, `tags`. The table's unique index stays as the backstop.

### 5.6 The two async transactions

They cannot become synchronous on the first day, because everything they call is async. They change in three steps.

**Step 1: a turn on the connection (P1).** `lib/database/connection-turn.ts`:

```ts
export function withConnectionTurn<R>(target: RepositoryDbTarget, who: string, work: () => Promise<R>): Promise<R>
```

One keyed lock per database (`createKeyedLock('database.connection-turn')`), held from `BEGIN` to `COMMIT`. An `AsyncLocalStorage` marks the holder, so a nested call by the same chain runs at once instead of waiting for itself. The mark is dead once the turn ends, so work the holder started and left behind waits like anybody else. The dispatcher's own row writes take a turn too: the claim, completion, failure, and the orphan and stuck resets. A claim can then no longer land in another job's transaction.

This turn is the only queue for the purpose. S4.P10 takes it for the changes it adds (a hand-back, a deferral) and builds no second one; what S4.P10 adds is completion as the first statement of the transaction.

S4.P10 also makes the main transaction the outermost, with the mount index and the LLM logs inside it. So turns nest in one order, main, then mount index, then LLM logs. Asking for an earlier one while holding a later one throws, since two chains doing it both ways round would wait for each other for ever.

The work that follows a commit (`trackPostCommit`) and calls from the child (`dispatchHostRpc`) do real I/O, so they must not hold a turn. They start in their own event-loop turn (`setImmediate`) instead, and so cannot begin in the same drain as an apply body.

A turn delays a claim; it never drops one. Work that holds a turn for ten seconds is logged as a warning with its name.

**Step 2: one door for both (P4).** `lib/database/async-transaction.ts` exports `withAsyncTransaction(target, who, work)`: a turn, `BEGIN IMMEDIATE`, the body, `COMMIT`, or a rollback that copes with SQLite having ended the transaction itself. `applyPartition` and the import use it. It nests across databases in the order above. It carries the event-loop watch, now on in production too, and it logs at error when a collection writes on the connection from outside the holding chain. That line reports; it does not wait. Waiting there could deadlock: the holder may be waiting for a keyed lock that the waiter owns. `afterCommit` callbacks from a unit of work inside it are held until it commits.

**Step 3: synchronous bodies (P17, P18).** The import and the applier become `unitOfWork` bodies, and `withAsyncTransaction`, `withConnectionTurn`, `withTransaction`, `SQLiteTransaction` and the watch are deleted.

The applier is one unit of work on the main database. Its first statement is S4.P10's completion of the row. The mount-index writes and the LLM-log writes are each a unit of their own inside it, and then come the main writes and the jobs asked for (S4.P13). A failure in any of them rolls the main unit back.

Each write the child may still send, the ones S4.P7 sends at once included, has an entry in `lib/background-jobs/host/replayable-writes.ts`:

```ts
export const REPLAYABLE_WRITES = {
  'backgroundJobs.requestJob': (tx, args) => …,
  // one entry per method the child may send
} satisfies Record<string, (tx: UnitOfWork, args: readonly unknown[]) => unknown>
```

A method without an entry is refused in the child, when it is buffered, not in the parent after the job has done its work. This is possible only after S4 has taken documents, folders and open documents (S4.P18 to S4.P20) and memories (S4.P25) out of the child. There is no entry for a store-backed write: S4.P18 turns the two that were left, `characters.update` in the head-and-shoulders backfill and `projects.update` for a project's background, into host calls, or moves their handlers to the server.

### 5.7 Hardening, then shrinking, the filter layer

Hardening (P3) changes the existing translator, so every caller is covered before anything is converted:

| Shape | Today | After |
|---|---|---|
| `undefined` as a filter value, at any depth | `IS NULL` | `QueryTranslationError` naming table and field |
| `{ $or: [] }` | every row | no row |
| `{ field: [] }` | every row | `QueryTranslationError` |
| a field that is not a column, in a filter or a `$set` | an SQLite error a fallback can hide | `QueryTranslationError`, which `safeQuery` always rethrows; same live-column check as `sort` |
| `null` against a field of an object list | no row in one spelling, a match in the other | `QueryTranslationError` |
| `updateOne` matching two rows | both updated, one reported | throws before writing |
| `insertMany` with differing keys | values in the wrong column, or a bind error | one statement per key set |
| `upsert: true` | a warning and `null` | option removed |

`updateOne`, `deleteOne` and `findOneAndUpdate` also stop awaiting between their own statements. `updateOne`'s first read becomes `SELECT "id" … LIMIT 2`, where today it reads and decompresses the whole row.

Shrinking (P4 on) removes the operators nobody uses, then converts callers to `Table` by group (P19 to P22), then deletes `DatabaseCollection`, `SQLiteCollection`, `QueryFilter`, `TypedQueryFilter`, `UpdateSpec` and `query-translator.ts` (P23).

`isUniqueConstraintError` (`lib/database/sqlite-errors.ts`) also answers true for a NOT NULL, CHECK or foreign-key failure. P3 narrows it to `SQLITE_CONSTRAINT_UNIQUE` and `SQLITE_CONSTRAINT_PRIMARYKEY`. The overwriting import asks a different question of it ("is this row at fault?"), so it gets `isConstraintError`. Both belong to S3.P3, which lands before S1.P9; S1.P9 adds `classifyDatabaseError` beside them and does not narrow anything again.

### 5.8 Gates

| Gate | Fails on | Phase |
|---|---|---|
| `__tests__/unit/architecture/transaction-door.test.ts` | `BEGIN`, `COMMIT` or `ROLLBACK` run as a statement, or `.transaction(` called, outside `unit-of-work.ts` and a baseline that may only shrink; a stale baseline line | P4; tightened P12, P13, P17, P18; empty once S9.P12 has converted `lib/mount-index` |
| `__tests__/unit/lib/database/table-registry.test.ts` | a snapshot table not in the registry, or the reverse; a schema field with no column; a column in neither the schema nor `extraColumns`; a stale `extraColumns` entry | P6 |
| `__tests__/unit/architecture/no-runtime-ddl.test.ts` | `CREATE`, `ALTER` or `DROP` in `lib/` or `server/` outside an allowlist with reasons: `version-guard.ts` and `pepper-vault.ts` (both run before the migrations), `chat-message-fts.ts` (the start-up index repair), the DDL modules migrations import, and the dedicated-database files | P9 |
| `__tests__/unit/architecture/sync-writers.test.ts` | a `Sync` repository method whose first parameter is not a `UnitOfWork`; an unconverted override not in the baseline; a stale baseline line | P14 |
| `__tests__/unit/architecture/table-filters.test.ts` | a `collection.*` call or a filter cast in a repository not in the baseline | P19; empty at P23 |

Each gate is tested with a planted violation and with a comment that only names the forbidden word.

### 5.9 The five questions

1. **What can change while this runs?** Inside a unit of work, nothing: it cannot await. A value read before one opens may be stale, so a write that depends on a read does that read inside.
2. **What if a step fails?** The whole unit rolls back and throws. Nothing is announced, because `afterCommit` has not run. An undecodable column is an error, not a default.
3. **Who else writes this?** The main process is the only writer. Every writer ends at `unitOfWork`, and the gate finds a second door. The CLI's direct writes are S16's.
4. **Where else does this run?** In the job child and in a dry scope it refuses. A migration has its own connection and does not use it. A row an older version wrote is decoded by the same codecs, which still read plain text in compressed and BLOB columns.
5. **Zero, two, many, huge, slow?** Empty and ambiguous filters are §5.7. A long unit holds the server's one thread, as an apply does today; the warning at 250 ms finds it, and S13 bounds the work.

## 6. Phases

Every phase leaves `npm run lint`, `npx tsc`, `npm run typecheck:tests`, and the unit and integration suites green. Every phase that changes behaviour or a rule adds a CHANGELOG line; neutral phases add one only if a developer would look for it.

A live proof is a pass on the scratch instance V4test. Every one named here may be deferred: it then goes under "Waiting on the owner" in the runbook and the queue carries on. No phase here edits `lib/backup/restore/restore.ts`; the repository methods it calls keep their names, and its steps keep their places.

### S3.P1 — A claim or completion cannot land in another job's transaction

- **What:** `lib/database/connection-turn.ts` (§5.6 step 1). In `job-dispatcher.ts`: `applyPartition` takes a turn from `BEGIN` to `COMMIT`; `claimNextJob` in `pumpClaim`, every `markCompleted` and `markFailed` (`dispatchJob`, `handleChildJobResult`, `abandonInFlightJobs`), the orphan reset and the stuck sweep take one too; `markCompleted` runs before the apply chain is released; turns nest in the order main, mount index, LLM logs, and the other way round throws; `trackPostCommit` work started after an apply begins on its own event-loop turn. In `processor-host.ts`, `dispatchHostRpc` begins on its own turn, inside `trackParentWork` so that shutdown still waits for it.
- **Needs:** nothing. This phase owns the turn: S4.P10 uses it, and S3.P18 deletes it.
- **Closes:** L054.
- **Failing test first:** `__tests__/integration/lib/background-jobs/apply-does-not-undo-other-jobs.integration.test.ts`, on a real throwaway instance: jobs A and B finish together, C waits, B's batch fails on its last write. C is sent to the child once, its row is `PROCESSING` with one attempt, A is `COMPLETED`, and none of B's writes remain. Cases with 1, 6 and 25 writes before the failure, and a control with none failing. A second case checks that no claim or completion starts while `db.inTransaction` is true. If the completion half passes on HEAD, only that half is struck and this spec says so.
- **Also:** `__tests__/unit/lib/database/connection-turn.test.ts`: order, re-entry, work left behind by a finished holder waits its turn, a failed holder does not jam the next, the two databases do not wait for each other, a turn asked for in the wrong order throws.
- **Docs:** `BACKGROUND_JOBS_CHILD.md` (the apply section), `rules/data-and-jobs.md` (Background jobs).
- **Flags:** B. **Size** medium, **risk** medium. **Live proof:** deferrable: several jobs at once, one made to fail.

### S3.P2 — An Inform is stored before its record is posted

- **What:** `ChatInformsRepository.createBatch` validates every row and writes them with one `insertMany`, which is one transaction. `handleInform` makes the record's message id first, stores the batch carrying it, and only then posts the record; `postInformRecord` takes an optional `messageId`. If the record cannot be posted, the informs still deliver, as now, and a new `clearRecordMessage(batchId)` empties the id so that no row names a message that does not exist.
- **Needs:** nothing.
- **Closes:** L055.
- **Failing test first:** `__tests__/integration/server/inform-not-stored.integration.test.ts`: a trigger makes the second `chat_informs` insert fail. The transcript has no new message and no inform row is left. After the trigger is dropped, the same request leaves one record and one full batch. A third case makes the record fail and checks that the batch stands with an empty `recordMessageId`.
- **Docs:** CHANGELOG. `help/` describes what an Inform does, not how it fails, so no page changes.
- **Flags:** B. **Size** small, **risk** low. **Live proof:** none.

### S3.P3 — The filter layer refuses what it would answer wrongly

- **What:** the table in §5.7, in `query-translator.ts`, `backend.ts` and `interfaces.ts`; the narrower `isUniqueConstraintError` and the new `isConstraintError` in `sqlite-errors.ts`, with the import's two callers moved to the second. The wrong comment on `translateSort` is corrected.
- **Needs:** nothing. It lands before S1.P9, which adds `classifyDatabaseError` beside the narrowed function.
- **Closes:** no ledger item.
- **Tests:** `isUniqueConstraintError` is false and `isConstraintError` true for a NOT NULL, a CHECK and a foreign-key failure, and an overwriting import still reports a row with such a failure and goes on. One case per row of the table in `queue-and-translator-real-sqlite.test.ts`, each seen to fail first. The 4 filters with a spread and the filters passed as variables are read by hand, since the checker cannot clear them.
- **Docs:** `DATABASE_ABSTRACTION.md`, `rules/data-and-jobs.md` (Repositories).
- **Flags:** none. **Size** medium, **risk** medium. **Live proof:** none.

### S3.P4 — One door for the two async transactions; the unused operators go

- **What:** `lib/database/async-transaction.ts` (§5.6 step 2). `applyPartition` and `withTransaction` use it, with the watch on in production. `UsersRepository.migrateUserId` moves to `runAtomicallyOnMainDb`, since all it does is synchronous. `runWhenIdle` in `lib/embedding/reapply-profile.ts` takes a turn instead of polling `inTransaction` for up to 60 seconds. `reapplyTable` takes one turn for each page, and in it reads, shortens and writes the page in one synchronous transaction, so a vector embedded meanwhile is not overwritten. This phase owns that change; S2.P6 leaves the file alone. Deleted: the nine operators with no caller, `projection`, and the three helpers in `client.ts`.
- **Needs:** S3.P1, S3.P3.
- **Closes:** no ledger item.
- **Tests:** two async transactions on one database run one after the other; a body that waits on a timer is logged at error in production mode; a write from outside the holder is logged; a vector changed between a page's read and its write survives a re-apply (written first: this is an unverified candidate, and an issue is filed only if the test fails on HEAD). Translator tests for deleted operators are removed.
- **Gate:** `transaction-door.test.ts`, with today's sites as its baseline.
- **Docs:** `rules/data-and-jobs.md` (a new "Transactions" section, listed in the rules index).
- **Flags:** B. **Size** medium, **risk** medium. **Live proof:** none.

### S3.P5 — The table registry

- **What:** `lib/database/tables/`, `defineTable`, `defineRawTable`, `ALL_TABLES`: the 57 tables of §1, and any that a phase before this one has added. `ChatMessageRowSchema` moves to `lib/schemas/`. Nothing reads it yet.
- **Needs:** nothing.
- **Closes:** none.
- **Tests:** codecs from `defineTable` equal today's for every table, the hand-kept BLOB and compressed lists included, and so do the booleans that today's name guess finds.
- **Flags:** n. **Size** medium, **risk** low. **Live proof:** none.

### S3.P6 — The registry is checked against the snapshot

- **What:** the gate in §5.8. It loads `migrations/bootstrap/current-schema.generated.json` into three in-memory databases and compares both ways. The drift test already ties that snapshot to the migrations.
- **Needs:** S3.P5.
- **Closes:** none.
- **Gate:** `table-registry.test.ts`.
- **Docs:** `rules/data-and-jobs.md` (Data and schema changes): a new column goes in the migration, the snapshot and the schema, and this test fails if one is missed; a new table gives the five answers of §5.3. S6.P16's columns and S12.P8's table are the first to meet it.
- **Flags:** n. **Size** small, **risk** low. **Live proof:** none.

### S3.P7 — Codecs come from the registry

- **What:** repositories pass their definition to `super`; `SQLiteBackend.getCollection` and `AbstractDedicatedDbRepository.getCollection` read codecs from it; asking for an unregistered table throws. The registration calls and the guessing branches in §5.3 are deleted. `ensureCollection` still runs its DDL in this phase.
- **Needs:** S3.P5, S3.P6.
- **Closes:** none.
- **Tests:** on real SQLite, a table read through a new backend with nothing "ensured" hydrates JSON, booleans, BLOBs and compressed text; the same after `suspendDatabase` and `resumeDatabase`. Tests that call the registration functions are edited.
- **Docs:** `DATABASE_ABSTRACTION.md`, including its wrong statements that backups are non-blocking and that clients register keys by hand.
- **Flags:** none. **Size** medium, **risk** medium. **Live proof:** none.

### S3.P8 — The migration for the indexes only use created

- **What:** `migrations/scripts/add-created-at-indexes-v1.ts` creates the 35 indexes of §5.4 from a frozen list, `IF NOT EXISTS`, for tables that exist. No row changes. `shouldRun` answers true when a listed table lacks its index, and never throws. It reports progress and needs a pretty label in house voice in `lib/startup/prettify.ts`. Then `npm run build:schema-bootstrap` and `npm run build:cli-migrations`.
- **Needs:** nothing.
- **Closes:** none.
- **Tests:** a database with 8 of the 35 gains the other 27; a second run changes nothing; a missing table is passed over. In `bootstrap-matches-chain.integration.test.ts`, the case that allowed the chain to lack `createdAt` indexes becomes "lacks nothing". That is seen to fail first.
- **Docs:** `DDL.md`.
- **Flags:** M. The run stops for the owner. An index build on a large `chat_messages` or `memories` table takes a moment once, and only where the index is missing. **Size** small, **risk** low. **Live proof:** deferrable: a start from the previous release's database, taken with P9's.

### S3.P9 — No table is made on the main database at run time

- **What:** §5.4. `ensureCollection` is deleted from the backend, the manager, the base repository, `ChatsRepository` and `ConnectionProfilesRepository`; `verifyStructuralTables` checks every registered main table; the unused schema-comparison functions go. S1.P9's `classifyDatabaseError` goes on calling "no such table" an environment error, and its comment changes: on the main database it now means a damaged file, and on the LLM logs it can still mean a table not yet made. Either way the read throws.
- **Needs:** S3.P7, S3.P8.
- **Closes:** none.
- **Tests:** a table dropped from a running instance is not re-made, and is named by the start-up check and `/api/health`; every repository's first read and first write leave `sqlite_master` unchanged on a new instance and on an upgraded one.
- **Gate:** `no-runtime-ddl.test.ts`.
- **Docs:** `rules/data-and-jobs.md`, `DDL.md`, `DATABASE_ABSTRACTION.md`; the comment in `real-instance.ts` that explains touching every repository.
- **Flags:** none. **Size** medium, **risk** medium. **Live proof:** deferrable: a start from the previous release's database, with `/api/health` clean.

### S3.P10 — The table layer and the unit of work

- **What:** `table.ts`, `table-sql.ts`, `table-codec.ts`, `unit-of-work.ts` (§5.1, §5.2). No callers yet. This phase owns the synchronous table and the transaction. S2.P5 follows it and builds `mutate`, `mutateJson` and `updateIf` on it, and writes no transaction helper of its own.
- **Needs:** S3.P5; S1.P9 (`UnreadableError`).
- **Closes:** none.
- **Tests:** `__tests__/unit/lib/database/unit-of-work-real-sqlite.test.ts`: commit, rollback, nested savepoint, caught inner failure, `afterCommit` order and its dropping on rollback, a dead handle, refusal in the job child and in a dry scope, inside an async transaction. `table-real-sqlite.test.ts`: every method and operator against a row of every codec kind, `ALL_ROWS`, a corrupt JSON and a corrupt compressed value (`get` throws, a list with `onUnreadable` leaves the row out and names it, `getStored` names the column). A failed inner unit on another database rolls the outer one back. Type cases with `@ts-expect-error` for an async body, a body that may return a promise, a table of another database and an unknown column.
- **Docs:** `rules/data-and-jobs.md` (Transactions), `DATABASE_ABSTRACTION.md`.
- **Flags:** n. **Size** large, **risk** low. **Live proof:** none.

### S3.P11 — The old collection stands on the new SQL and codecs

- **What:** `SQLiteCollection` keeps its interface but builds SQL and rows through `table-sql.ts` and `table-codec.ts`, so there is one implementation while callers convert. `insertMany` runs in a unit of work. It keeps its lenient decode. A repository gets the strict one when it converts to `Table` (P19 to P22). A NULL in the 13 columns whose schema refuses `undefined` is read as `null`, which S3.P10 left to this phase (§9).
- **Needs:** S3.P7, S3.P10.
- **Closes:** none.
- **Tests:** the existing real-SQLite suites pass unedited, but for two. In `table-codecs.integration.test.ts`, the four cases that expected a NULL of the 13 columns to vanish expect `null`. `query-translator.test.ts` compares SQL text, and is put in the new terms. New: `collection-on-table-layer-real-sqlite.test.ts`, and `unattributed-wears-round-trip.integration.test.ts`, in which a backup keeps the wears that have no wearer or no chat, seen to fail first.
- **Flags:** B (planned as n; §9). **Size** medium, **risk** medium. **Live proof:** none.

### S3.P12 — Raw transactions on the main database use the unit of work

- **What:** the 16 calls of `runAtomicallyOnMainDb`, the 2 in `wardrobe-wear.repository.ts`, and the main-database `.transaction(` calls in `lib/startup/`, `lib/files/retarget-references.ts`, `lib/embedding/reapply-profile.ts` and `chat-message-fts.ts`. `runAtomicallyOnMainDb` is deleted. The numbers are HEAD's: calls that earlier phases have added by then (S7.P11's replay, S11's deletes) move with them, and the gate names any that is missed. The chat delete's body, S11.P2's, moves unchanged.
- **Needs:** S3.P10.
- **Closes:** none.
- **Tests:** existing suites; `main-db.test.ts` keeps the `requireMainDb` cases, and its transaction cases move to the unit-of-work suite.
- **Gate:** `transaction-door.test.ts` loses those lines.
- **Flags:** none. **Size** medium, **risk** low. **Live proof:** none.

### S3.P13 — The same for the mount-index and LLM-logs repositories

- **What:** the `.transaction(` calls in the `doc-mount-*`, `owner-doc-mount-links` and `group-character-members` repositories, in `lib/files/link-meta-backfill.ts`, and the LLM-logs half of `migrateUserId`. `owner-doc-mount-links` `link` uses `upsertByKey`. The calls in `lib/mount-index/` stay in the baseline for S9.P10 to S9.P12, which rewrite those writers.
- **Needs:** S3.P10. S9.P10's index writer is built on it.
- **Closes:** none.
- **Tests:** existing suites, unedited.
- **Gate:** `transaction-door.test.ts` shrinks.
- **Flags:** n. **Size** medium, **risk** medium. **Live proof:** none.

### S3.P14 — Base repository writes can join

- **What:** `createSync`, `updateSync` and `deleteSync` on `AbstractBaseRepository`, with the async methods as wrappers; `deleteRowSync` on the store-backed base; `upsertByKey` in one unit; `NotJoinableError`; the `parentOnly` kind in `method-classification.ts`, the child proxy and the dry scope (§5.5). Classes that override nothing are converted by this phase.
- **Needs:** S3.P7, S3.P10; S1.P11 (`readForUpdate`, and an update that says why it could not be made); S1.P13 (no write has a fallback); S2.P4 (the base update writes only the named columns). `updateSync` keeps S1.P11's rule that a patch which repairs a damaged row lands.
- **Closes:** none.
- **Tests:** two repositories' writes in one unit roll back together; an unconverted class throws rather than skip its guard; a `Sync` call in the child and in a dry scope throws; two upserts of one key make one row; a patch that replaces a column that would not decode lands, and one that does not is refused. `method-classification-guard.test.ts` gains the new kind.
- **Gate:** `sync-writers.test.ts`.
- **Docs:** `rules/data-and-jobs.md`, `BACKGROUND_JOBS_CHILD.md`.
- **Flags:** none. **Size** large, **risk** medium. **Live proof:** none.

### S3.P15 — Small multi-statement writes land whole, and their classes join

- **What:** `ChatInformsRepository.createBatch`, `markConsumed` and both pending deletes; `ChatDocumentsRepository.update` with its twin; `ConnectionProfilesRepository.delete` with the fallback references; `HelpDocChunksRepository.replaceForDoc`; the overrides in `tags`, `text-replacement-rules`, `tfidf-vocabulary`, `embedding-status` (its `upsertStatus` on `upsertByKey`), `prompt-templates`, `roleplay-templates`, `terminal-sessions` and `users`. `DefaultableProfileRepository` announces through `afterCommit` and gains `makeDefaultSync`, so that S5.P27 can save a profile and its default flag together. The `ConnectionProfilesRepository` clearing stands until S11.P16 replaces it.
- **For the jobs:** three classes that S4.P23 needs in one unit. `MemoriesRepository`: `createSync`, and `Sync` forms of `updateForCharacter`, the reinforcement and link writers, and `bulkDeleteUnsafe`; `deleteSync` goes on refusing, as `delete` does. `MemoryExtractionCursorsRepository`: `createSync`, `setCursorSync`. `BackgroundJobsRepository`: `createSync`, `createBatchSync`. For S4.P16's sweep: `HistorySweepCursorsRepository` (`createSync`, `setCursorSync`) and `HistoriesRepository.markSweptSync`.
- **Needs:** S3.P14.
- **Closes:** none.
- **Tests:** for each multi-statement write, a trigger fails the last statement and the table is as it was; each seen to fail first. A memory, its cursor and a job written in one unit roll back together. The test that allows only `retireMemories` to call `bulkDeleteUnsafe` covers the `Sync` name too.
- **Gate:** `sync-writers.test.ts` shrinks. What is left after P16 is the `doc-mount-*` classes: S9.P10 to S9.P12 convert the methods their writer needs, and S3.P22 the rest.
- **Flags:** B. **Size** large, **risk** medium. **Live proof:** none.

### S3.P16 — Chat rows, messages and outfits join

- **What:** `ChatsRepository.createSync`, `updateSync` and `deleteSync`, which is the body S11.P2 wrote, taken in unchanged (row, messages, annotations, open-document rows and waiting jobs in one unit; shells, attachments and the vault summaries follow it); `addMessageSync`, `updateMessageSync` and `deleteMessagesByIdsSync` with the counters (S13.P3's SQL), the cycle bookkeeping and the version bump in the same unit; `conversation-chunks` `upsert` on `upsertByKey`; `commitEquippedOutfitSync`, which reads the prior slots inside, so a credit cannot disagree with the slots it was worked out from. `handleInform` posts its batch and record in one unit, and P2's `clearRecordMessage` is deleted.
- **Needs:** S3.P15; S11.P2 (the chat delete's body); S13.P3 (the counts in SQL). This phase owns the synchronous cores. S7.P13 shapes `commitLineChange`, `annotateLine` and `withdrawStaffLines` on them, and adds the refusal of a line for a chat that is gone. S2.P11 then replaces `nextSlots` in `commitEquippedOutfit` with its `OutfitChange`.
- **Closes:** none.
- **Tests:** a failure on the count or the chat-row write after a message insert leaves no message (S13.P3's test, which until then saves the line and keeps the old counts, is changed here, and the commit says so); a failed annotation delete leaves the whole chat, and S11.P2's suite passes unedited; two equips of one character credit what the final slots say. The Inform test from P2 now expects neither record nor batch when either fails.
- **Docs:** `rules/salon-turn.md` where it describes `addMessage`.
- **Flags:** B. **Size** large, **risk** medium. **Live proof:** none.

### S3.P17 — The overwriting import is one unit of work

- **What:** S11.P6 has made `remove` and `atomically` one member of `insertUnderPolicy`'s `overwrite` option, both async. This phase changes that type: `remove` takes the unit of work and is synchronous, and so is the body `atomically` runs. `chats.insertTranscript` gains `insertTranscriptSync(tx, …)`, S7.P11's insert without its batches. The chat import prepares everything that needs waiting first (id remapping, validation, attached rows), then removes, creates and replays inside one `unitOfWork`. `withTransaction`, `beginTransaction`, `DatabaseTransaction` and `SQLiteTransaction` are deleted.
- **Needs:** S3.P16; S7.P11 (the transcript replay door: rows checked first, counts in SQL, dates kept); S11.P6 (the `overwrite` member).
- **Closes:** none.
- **Tests:** `chat-overwrite-refused.integration.test.ts` unedited; a failure injected at each stage (remove, create, replay, attached rows) leaves the old chat byte for byte, its annotations, informs, open documents and timelines included; the job queue's writes during a large import are kept when the import fails.
- **Gate:** `transaction-door.test.ts` shrinks.
- **Docs:** `rules/data-and-jobs.md` (Import and restore).
- **Flags:** !. A mistake loses a transcript. **Size** medium, **risk** high. **Live proof:** deferrable: an overwriting import of a long chat.

### S3.P18 — The job applier is one unit of work

- **What:** §5.6 step 3: `replayable-writes.ts`; the apply as one `unitOfWork` on the main database, with S4.P10's completion as its first statement and the mount-index and LLM-log writes as units inside it; and the refusal in the child of a method with no entry. No file is touched inside it (S4.P8 deleted the staged rename), and no store-backed write has an entry (S4.P18). Deleted: `connection-turn.ts`, `async-transaction.ts`, `watchForEventLoopYield`, `runWhenIdle`, and the async-transaction branch of S6.P13's `on-commit.ts`. The claim, completion and failure writes no longer take a turn, and `reapplyTable` writes each page in a unit of work: with no transaction open across a wait, nothing is left to wait for. `applyChain` stays, because a batch still spans databases and its follow-up work must run in order.
- **Needs:** S3.P13, S3.P16, S3.P17; S4.P8 (no staged files), S4.P10 (completion first, main outermost), S4.P13 (jobs decided at commit), S4.P18 (no document or store-backed write from the child), S4.P20 (the overlays gone), S4.P25 (no memory write from the child); S2.P10, S2.P11 and S7.P17, which settle the plain-data changes a job may still send.
- **Closes:** none. It removes the cause of L054.
- **Tests:** P1's integration test unedited; a test that every method the proxy can buffer has an entry, and the reverse; a failure at each position of a batch, the inner units included, leaves no main write and the job not completed.
- **Gate:** `transaction-door.test.ts`: the baseline holds only what S9.P10 to S9.P12 own.
- **Docs:** `BACKGROUND_JOBS_CHILD.md`, `rules/data-and-jobs.md`.
- **Flags:** !. Every job's writes go through it. **Size** large, **risk** high. **Live proof:** deferrable: P1's pass again.

### S3.P19 — Small main repositories use tables

- **What:** filters become `Table` calls in `tags`, `users`, `histories`, `history-filings`, `history-sweep-cursors`, `chat-informs`, `chat-scene-closes`, `storyteller-rounds`, `terminal-sessions`, `text-replacement-rules`, `conversation-annotations`, `character-plugin-data`, `plugin-config`, `provider-models`, `help-docs`, `help-doc-chunks`, `prompt-templates`, `roleplay-templates`, `tfidf-vocabulary` and `memory-extraction-cursors`. The base finders take a `Where`. This is the first of the five phases (S3.P19 to S3.P23) that change where a repository gets its connection, so it also changes the one function in `__tests__/helpers/fake-repositories.ts` that hands `failReads` its failing connection (S17 §5.5). The other four check that it still serves them.
- **Keep:** the codec of `character_plugin_data.data` (S3.P25), with its `null` and its old plain strings, and the one of `narrationDelimiters`.
- **Needs:** S3.P14.
- **Closes:** none.
- **Tests:** existing suites, and a list with one row whose JSON does not parse: the row is left out with one warning, as an invalid row is before the change.
- **Gate:** `table-filters.test.ts`, with the files not yet converted as its baseline.
- **Flags:** n. **Size** large, **risk** low. **Live proof:** none.

### S3.P20 — Chats, characters and memories use tables

- **What:** the `chats*` files, `chat-documents`, `conversation-chunks`, `memories`, `characters`, and `store-backed` with `projects` and `groups`. The `$like` searches of the outfit and inventory columns become `whereSql`. A message, chunk or memory whose compressed or JSON column cannot be decoded is now an unreadable row and not a row with raw bytes for its text, so no later save can store those bytes.
- **Needs:** S3.P16, S3.P19.
- **Closes:** none.
- **Test first:** a corrupt compressed `content` in one message: the transcript leaves that line out with a warning, reading that line alone throws, and an edit of another field is refused and leaves its bytes as they were. This is the unverified candidate of §4; an issue is filed only if the test fails on the code before this phase.
- **Tests:** existing suites, and a case each for `$hasAny` and `$hasMatch` against the shapes these files used.
- **Gate:** `table-filters.test.ts` shrinks.
- **Flags:** B. **Size** large, **risk** medium. **Live proof:** none.

### S3.P21 — Jobs, embedding status and profiles use tables

- **What:** `background-jobs` (each `findOneAndUpdate` becomes a select and a guarded update in one unit; `$expr` and `payload.*` become `whereSql`), `embedding-status`, `defaultable-profile`, `connection-profiles`, `embedding-profiles`, `image-profiles`.
- **Needs:** S3.P19; S4.P13 (enqueue dedupe decided at commit), so that it is not converted twice.
- **Closes:** none.
- **Tests:** the real-SQLite job suites unedited.
- **Gate:** `table-filters.test.ts` shrinks.
- **Flags:** n. **Size** medium, **risk** medium. **Live proof:** none.

### S3.P22 — The dedicated-database repositories use tables

- **What:** the `doc-mount-*` files, `owner-doc-mount-links` and its two subclasses, `group-character-members`, `llm-logs`, `log-entries`. The `doc-mount-*` classes that still override a write only in its async form get the `Sync` form, so the baseline of `sync-writers.test.ts` is empty. A log whose compressed request or response cannot be decoded is an unreadable row, as in P20.
- **Needs:** S3.P13, S3.P19; S9.P13, S9.P15 and S9.P19, the last phases that change these tables' columns, so that they are not converted twice.
- **Closes:** none.
- **Tests:** existing suites, and P20's corrupt-column case for a log.
- **Gate:** `table-filters.test.ts`: its baseline is empty.
- **Flags:** B. **Size** medium, **risk** medium. **Live proof:** none.

### S3.P23 — The old filter layer is deleted

- **What:** `DatabaseCollection`, `SQLiteCollection`, the filter and update types, `query-translator.ts`, `getCollection` on the manager and backend, and the capability types with one implementation. `lib/database/index.ts` exports what is left. The global mocks in `jest.setup.ts` lose the same names.
- **Needs:** S3.P17, S3.P18, S3.P20, S3.P21, S3.P22.
- **Closes:** none.
- **Tests:** `query-translator.test.ts` goes; its cases that still apply were written against `Table` in P10.
- **Gate:** `table-filters.test.ts` becomes a plain ban with no baseline.
- **Docs:** `DATABASE_ABSTRACTION.md` rewritten around the registry, tables and the unit of work.
- **Flags:** none. **Size** medium, **risk** low. **Live proof:** none.

### S3.P24 Cases left by S3.P1

Flags: none. Needs S3.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S3.P1. Run the integration suites that import lib/background-jobs/host/job-dispatcher.ts, one at a time, with jest.integration.config.ts and --detectOpenHandles, and name the timer, handle or unfinished work that outlives each. Start with blob-write-over-pending-change.integration.test.ts, which calls applyWritesUnsafe and so starts tracked post-commit hooks. Fix it where it starts: await settlePostCommitWork() and stop the dispatcher in the suite's teardown or in stop() of __tests__/helpers/real-instance.ts, or unref or clear the timer in the module that owns it. Do not use forceExit. Done when those suites run together without Jest's warning about a worker that failed to exit; if the warning cannot be reproduced, record that and close it.

2. From S3.P1. In bareQueueWrites (__tests__/unit/lib/database/connection-turn.test.ts), match the queue methods by name whatever the receiver, since no other class has these names. Exempt only lib/database/repositories/background-jobs.repository.ts, where the class calls its own markFailed. Drop the early return for a file that does not contain the text 'backgroundJobs'. Catch a destructured method, and calls of normalizeJobPriorities and reconcileFailedAutonomousTurn outside inQueueTurn (their declarations are not calls). First add samples to the detector's own test and see each fail: `const jobs = repos.backgroundJobs; jobs.markFailed(id)`, `const { markFailed } = repos.backgroundJobs; markFailed(id)`, and a bare call of each of the two functions.

3. From S3.P1. In docs/developer/BACKGROUND_JOBS_CHILD.md ('The turn on the connection') and docs/developer/rules/data-and-jobs.md (the inQueueTurn paragraph), limit the claim to the dispatcher's changes to the job queue and the pause of a room whose turn failed. Add to both: the follow-up writes applyWritesUnsafe makes after the partitions commit (open documents followed or closed, renamed records, the refusal and classifier checks, rechunking, the refused and dropped reports) take no turn; they are kept out of another job's transaction because they run before the apply chain is released, so they must stay inside it or take a turn. Make the same correction in the comment on inQueueTurn in lib/background-jobs/host/job-dispatcher.ts, which calls it the one door for what the dispatcher itself writes to the main database. Words only; no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S3.P25 Cases left by S3.P5, S3.P6

Flags: B. Closes L360. Needs S3.P5, S3.P6.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L360** (a fault; its test fails first, and it gets an issue). From S3.P5. character_plugin_data.data is z.unknown(), so no codec decodes it: documentToRow stores an object or list as JSON text because of its value, and hydrateRow returns the text. findByCharacterId, findByCharacterAndPlugin and getPluginDataMap therefore give a string to the plugin-data GET routes, to exports (lib/export/ndjson-writer.ts) and to backups, although the plugin SDK promises the JSON value. By reading, true and false are stored as 1 and 0, a number comes back as text, and null breaks the column's NOT NULL although the routes accept any JSON value. Fix it in CharacterPluginDataRepository (or by a codec of its own, if S3.P7 has landed by then), in the way roleplay-template-narration-codec.ts does for narrationDelimiters: encode every value with JSON.stringify on every write (create, update, upsert), and decode on every read, base finders included. Stored text that does not parse is an old plain string and is returned as it is; do not use the plain `json` codec, which turns such a row into undefined. Also decide and test what a restore (lib/backup/restore/restore.ts) and an import (lib/import/quilltap-import/import-characters.ts) do with an older archive that holds an object as JSON text: encoding that text again would keep the fault. Tests that must fail first, on a real SQLite instance: after upsert(id, 'harbor', { berths: 3 }), findByCharacterAndPlugin and getPluginDataMap answer the object and not a string; a string, a number, true, null and a list each come back equal; a raw old row holding the plain text high tide still reads as that string; a backup and restore, and an export and import, keep the object an object. Correct the note in S3 section 9 when it lands. If S3.P19 has not landed, it must keep this decoding when it converts the repository.

2. From S3.P6. The 19 entries for refactor-5-1*.md in .claude/commands/update-documentation.md still say 'nothing has landed', although rows of many specs have landed, and phase counts they give (23 for S3, for example) are out of date since the follow-up rows were added. The Status line of the index, docs/developer/features/refactor-5-1.md, also still says 'Nothing has landed'. In all 19 entries, replace the landed state and the phase counts with words that do not go stale: 'in progress; see the Status line of the spec and the runbook', and refresh the Last updated dates. Change the index's Status line to say that the work is in progress and that the runbook is the record of what has landed. In the Records section of .claude/commands/refactor-5-1.md, say that an entry changes when its spec's first row and last row land, as the spec's own Status line does. Words only; no test. Done when a search, ignoring case, for 'nothing has landed' finds no refactor-5-1 entry in update-documentation.md and no Status line in docs/developer/features/refactor-5-1*.md.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S3.P26 Cases left by S3.P5, S3.P3, S3.P6

Flags: B. Closes L388. Needs S3.P5, S3.P3, S3.P6.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L388** (a fault; its test fails first, and it gets an issue). From S3.P5. Needs S3.P7, because until it lands nothing reads the registry's codecs. File the issue, and put its number and this row in the S3.P5 outcome in section 9 of refactor-5-1-database-layer.md, where the fault is only "reported to be filed". Declare json: ['data'] on characterPluginData in lib/database/tables/characters.ts. That alone is not enough, in either direction. Writing: toJson (lib/database/backends/sqlite/json-columns.ts) turns null into SQL NULL, and the column is TEXT NOT NULL, so null must be stored for this column as the JSON text `null`, on both insert and update. Reading: the general JSON branch of hydrateRow (lib/database/backends/sqlite/backend.ts) turns text that is not valid JSON, and a stored JSON null, into undefined; for this column it must return the raw string for the first and null for the second. Make both something the definition states for this column, not a change for every JSON column. Record that an old plain string which happens to be valid JSON cannot be told apart from encoded JSON, and that an old boolean was stored as 1 or 0 and reads back as a number. Also check arrivals: .qtap exports and backups made before the fix carry the object as a JSON string, so lib/import/quilltap-import/import-characters.ts (upsert) and lib/backup/restore/restore.ts (create) would encode it a second time and keep it as text. Decide there how an old archive's text is decoded. Tests that must fail first, on real SQLite: an object, an array, a string, a number, a boolean and null each round-trip through upsert, on both create and update, and are read back from the database by getPluginDataMap and findByCharacterAndPlugin (the row upsert returns is not proof, since it can hold the caller's own value); an object survives an export and import; an object from an old archive arrives as an object. A guard test: an old row holding a plain, non-JSON string still reads as that string. Add a CHANGELOG line.

2. From S3.P3. In §9, S3.P3 of docs/developer/features/refactor-5-1-database-layer.md, change the first sentence to: "Every row of the table in §5.7 landed as written, each with a test on real SQLite that failed on HEAD, except `upsert: true`: that option is removed from the types, so the type check holds it." Words only; no code and no test.

3. From S3.P6. In docs/developer/DDL.md, Database Overview (line 7), change "three things together" to four by adding the table's definition in lib/database/tables/ (for a new column, the row's schema, or `extraColumns` when it is kept out on purpose), and name __tests__/unit/lib/database/table-registry.test.ts beside the drift test as what fails when it is missed. In migrations/README.md, "Creating a migration" step 3, add a clause saying the same, with a link to ../docs/developer/rules/data-and-jobs.md. Words only; the gate already exists.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S3.P27 Cases left by S3.P6

Flags: B. Closes L390. Needs S3.P6.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L390** (a fault; its test fails first, and it gets an issue). From S3.P6. Two faults. (1) The wear-stats row schema refuses a row the table allows: make wearerCharacterId accept null (stored NULL reads as null), check the code that reads it for a missing wearer, and check the export, the import and the restore carry such a row. (2) The class: a column the table lets be NULL whose row schema refuses null loses the row on every soft read. Extend the registry-against-snapshot test that S3.P6 added so that, for every table in the registry, a column the snapshot allows to be NULL is accepted as null by the row schema, or is listed with a reason; fix or list what it finds. S14.P? and S1.P26 make a backup and a strict read report a row that does not validate; say in section 9 which of them this depends on, and do not wait for them. Tests that must fail first, on real SQLite: a wear row with no wearer is returned by findAll and is in the backup's wardrobe-wear list; the new registry check fails on wardrobe_wear_stats before the schema is mended.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S3.P28 Cases left by S3.P24

Flags: none. Needs S3.P24.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S3.P24. In finishJobWork (__tests__/helpers/real-instance.ts), after stopDispatcher(), await globalThis.__quilltapJobDispatcher.laneNormalization before settlePostCommitWork(). startDispatcher (lib/background-jobs/host/job-dispatcher.ts) leaves the orphan reset, the import of queue-service and the re-ranking there, and today stop() can close the databases while that chain runs; the chain logs its own failure, so nothing reports it. Test first, in __tests__/integration/helpers/real-instance.integration.test.ts: hold the chain back (a gate on laneNormalization, or on normalizeJobPriorities), call stop(), and expect the databases to be still open until the gate is released; on HEAD they are closed first. Do it together with S3.P28 item 2, which changes the same function's caller.

2. From S3.P24. In disconnect() of connect() (__tests__/helpers/real-instance.ts), finishJobWork() runs first with no try/finally. If it throws, the databases stay open, and the environment, the lifecycle listeners and the temporary directory are not restored, so the next suite in the worker inherits them. It can throw when a suite loads the real processor host and then mocks it without stopProcessor (several suites mock the module with only sendToChild and notifyChild). Put the rest of the teardown in a finally, and the directory removal in stop() too, and let the error still reach the suite. Test first, in __tests__/integration/helpers/real-instance.integration.test.ts: make stopProcessor (or settlePostCommitWork) reject, call stop(), and expect it to reject with that error while the raw handles are closed, QUILLTAP_DATA_DIR is as before and baseDir is gone; on HEAD the last three fail.

3. From S3.P24. In queueWriteAt (__tests__/unit/lib/database/connection-turn.test.ts), normalizeJobPriorities and reconcileFailedAutonomousTurn are caught as bare identifiers only when they are called. Catch the bare identifier used as a value too (run(normalizeJobPriorities), const f = normalizeJobPriorities), exempting its declaration, import and export specifiers and the binding element that takes it from a dynamic import, and catch a renamed import or a renamed binding of either (import { normalizeJobPriorities as rank }, const { normalizeJobPriorities: rank } = await import(...)), which section 9 of refactor-5-1-database-layer.md names as a gap. First add those samples to 'catches' and see each fail; every 'passes' sample must still pass, the un-renamed binding above all. Correct the sentence in section 9 (S3.P24, a case that was dropped). No bypass is in the tree now. Do it before S3.P18, which deletes connection-turn.ts and with it the need for the gate; if S3.P18 has landed, close this.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S3.P29 Cases left by S3.P24

Flags: none. Needs S3.P24.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S3.P24. Words only, no code and no test. In the comment on inQueueTurn (lib/background-jobs/host/job-dispatcher.ts), change the last paragraph to speak of what applyWritesUnsafe awaits after its partitions have committed: that takes no turn and is kept out of another job's transaction by the apply chain. Add one sentence: work it only starts, through trackPostCommit (the digest mirror), is not held by the chain and takes no turn; it begins in an event-loop turn of its own. Make the same distinction in the paragraph on follow-up writes in docs/developer/BACKGROUND_JOBS_CHILD.md ('The turn on the connection') and in the inQueueTurn paragraph of docs/developer/rules/data-and-jobs.md. Both list only awaited writes today and do not name the digest mirror as the exception. If S3.P18 has landed first and removed inQueueTurn, record the case as settled by it.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

- A test that reads, decides and writes uses real SQLite: `startRealInstance` for anything that crosses repositories, an in-memory database built from the snapshot for the table layer.
- A failure partway is made with a trigger that raises, not a mocked method, so the real rollback is what is tested.
- A traced item's test is run on HEAD first. If it passes there, the item is struck and §9 says so.
- The gates are in §5.8. A baseline is a list in the test file; a line in it that no longer applies fails.
- By hand on the scratch instance V4test: after P1 and P18, several jobs at once with one made to fail; after P8 and P9, a start from the previous release's database, with `/api/health` clean; after P17, an overwriting import of a long chat. Each may be deferred (§6).

## 8. Decisions

**Owner decisions that bind this spec (2026-12-28):**

- D1: each finished phase is committed on `main`; the run stops at P8 (migration) and at P17 and P18 (high risk).
- D2: schema and migrations are in scope. P8 is the only one here.
- D3: L054 and L055 each get an issue once their test proves them, closed with `Fixes #N`.
- D4: change the defaults. So the filter layer refuses by default, and the transaction door has no soft form.
- D5: autonomous-room turns leave the job child (S4.P17). That is what makes P18 possible.
- D6: failed reads throw, and writes never swallow their own failure. `unitOfWork` and `Table` always throw.
- D12: the runbook runs in order, without waiting between stages.

**Settled in this spec:**

1. **The filter layer is replaced behind the repositories, and hardened first** (overrule before P3). Extending it would grow a second dialect that most of the code already avoids.
2. **Run-time DDL on the main database is removed** (overrule before P8). The generated tables differ from the real ones in 36 of 44 cases, and lack every unique index and foreign key.
3. **A missing main table is reported at start-up, not re-made and not fatal** (overrule before P9). A re-made table hides the loss and accepts rows the real one refuses. Stopping the start would keep the person from restoring a backup.
4. **The 35 `createdAt` indexes are kept by a migration, not dropped** (overrule before P8). Every used instance has them, so creating the missing ones is the change nobody can notice. Dropping unused ones is a separate question.
5. **L054 is fixed first with a turn on the connection, and later by synchronous bodies** (overrule before P1). The lasting fix needs S4.P25. A double run should not wait for it. There is one such turn: S4.P10 uses it and adds no queue of its own.
6. **A foreign write into an open async transaction is reported, not made to wait** (overrule before P4). Waiting at the collection could deadlock with a keyed lock.
7. **A `Sync` method takes the unit of work as its first argument** (overrule before P14). An implicit "current transaction" would be shorter, but nothing at the call would show whether a write is joined.
8. **An unconverted override throws `NotJoinableError`** (overrule before P14). Falling back to the base core would skip the guard the override exists for.
9. **`undefined` in a filter throws for reads as well as writes** (overrule before P3). The type check found no site that passes one, so the cost is low, and a delete by a missing id is the worst case.
10. **The object-literal filter form is kept, with fewer operators** (overrule before P10). A new syntax would rewrite 223 call sites for no gain in safety.
11. **An Inform's rows are stored before its record** (overrule before P2). The rows are what the characters receive. A record without them says something that did not happen.
12. **Real I/O is refused by refusing `await`, with no exception** (overrule before P10). Synchronous disk calls cannot be detected cheaply, so the rule against them is written down. The one that existed, the staged-file rename, has no writer and goes with S4.P8.
13. **The LLM-logs tables keep first-use DDL** (overrule before P9). That file may be absent or remade while the main ledger is complete.
14. **The registry lists tables without a schema too** (overrule before P5). Only a complete list can be compared with the snapshot in both directions.
15. **The job applier nests the other databases' units inside the main one** (overrule before P18). A job's completion must be the first thing written and the last thing committed. The price is today's: a sibling's writes can stand after the main ones fail, and the retry makes them again.
16. **A row with a column that cannot be decoded is an unreadable row** (overrule before P19). A list leaves it out with a warning and a read of that row alone throws, as S1 rules for a row that does not validate.
17. **A project's, group's or character's row can be deleted in a unit of work, but not created or changed in one** (overrule before P14). A delete of the row writes no vault file; the other two do.

The audit's other recommendations are placed elsewhere: patch-only update in S2.P4, strict reads and strict writes in S1, merging concurrent state edits by key in S2.P8.

## 9. Outcome

### S3.P1 — 2026-12-28

L054 was reproduced for the claim, on real SQLite: with 1, 6 and 25 writes before the failure, the third job was sent to the child twice. It is fixed.

Struck: the completion half. No completion was lost, and none began inside another job's transaction, in any case tried: a job that wrote something, one that wrote nothing, and one whose writes failed. The recording of a failure was not lost either. Both take a turn all the same, as planned, and the tests stay.

Found with the same test and fixed with it: when a room's turn fails, the dispatcher pauses the room, and that pause was undone with another job's failed writes. The room stayed `running` with no turn in flight. The pause now takes a turn too.

Landed as planned: `lib/database/connection-turn.ts`; a turn from `BEGIN` to `COMMIT` in `applyPartition`; a turn for every claim, outcome and sweep; the completion inside the apply chain; the order of nesting; `trackPostCommit` and `dispatchHostRpc` in event-loop turns of their own.

Departures:

- The dispatcher's writes go through one function, `inQueueTurn`, which never joins a turn its caller holds. A replayed write can queue work, and that wakes the claim loop from inside the open partition. Under the plain re-entry rule such a claim would have run inside the transaction, or been refused by the nesting order when the partition was the mount index's. `outsideConnectionTurn` is the new export behind it.
- The hand-back of a code-change restart (`returnToQueue`) and the re-ranking at start-up take a turn as well. They are the dispatcher's own queue writes too.
- The claim asks `state.running` again once it has its turn, because the wait is new. S4.P10 lists that check; it need not add it for this wait.
- The stuck sweep reads the jobs in flight inside its turn. Read before the wait, the list could lack a job claimed during it.
- There is a gate, which this phase did not ask for: `connection-turn.test.ts` fails on a claim, outcome, hand-back or sweep outside `inQueueTurn`.
- `applyPartition` is split: what must happen before `BEGIN` stays there, and the transaction is `replayInTransaction`.

What the turn does to other work: a claim or outcome waits for the partition being applied, normally for milliseconds. Nothing is dropped. A partition that never ended would hold up claims as well as applies; it is logged after ten seconds.

Left as they are: the transaction of an overwriting import takes no turn until S3.P4, so a claim can still land in it. Writes by requests and schedulers take none; S3.P4 reports them and S3.P18 ends the cause.

### S3.P3 — 2026-12-28

Every row of the table in §5.7 landed as written, with a test on real SQLite that failed on HEAD for each. `isUniqueConstraintError` answers for the two codes and for the message `UNIQUE constraint failed`, which is all a wrapped error keeps. `isConstraintError` is new, and the import's two callers use it. The comment on `translateSort` is corrected.

Read by hand: the filters with a spread, those built in a variable, and every `updateOne`. None can hold `undefined`, an empty list or a field that is not a column, and every `updateOne` names an id. No caller had to change.

Departures, all in the same class and in the same functions:

- The column check covers every update operator, not only `$set`, and `$expr`. An operator the filter does not know at its top level is refused as an operator, where it was read as a field.
- An update that mixes operators with plain fields, or names an operator that is not there, is refused. Those keys were left out of the statement and the update reported as done.
- `undefined` or `null` as the whole filter is refused. It meant every row, on a delete as well. `countDocuments()` with no argument still counts every row.
- Nothing is refused for a table that is not there, so its error stays `no such table`. A sort on such a table was refused as "not a column" before.
- A failure raised by a trigger is a constraint failure too, and not a unique one.
- An operand SQLite cannot bind is refused in every operator: a list, an object or a `Date` where one value belongs. The driver's own error was one a fallback hides. `Date` is gone from the types of the range operators, which never worked with one.
- Shapes that matched every row are refused too: `$nin` without a list, `$nin` on a JSON column, `$regex: []`, and an empty `$expr`. So are the ones that failed in SQL or matched no row: `$in` without a list, `$like` without text, a list against a column that holds no list or against a nested field of a JSON column, and a list whose items are not text. A second comparison in one `$expr` was left out of the statement; it is refused.
- A boolean inside a JSON column (`participants.isActive`, `$in: [true]`) is bound as 1 or 0. It failed in the driver before.

The import's tests pass on HEAD as well: they hold the behavior that narrowing the first predicate alone would have changed.

What the refusals do to other work: `updateOne` that finds two rows now throws where it wrote both. A caller that means both uses `updateMany`.

Three suites changed with it. Two had made a table by hand or from the Zod schema without a column that production has (`chats.transcriptVersion`, `chat_messages.systemSender` and `customAnnouncer`), and a fallback had hidden the failed statement from them. The third called `llmLogs.findPage` with no scope, which read every log.

### S3.P5 — 2026-12-28

`lib/database/tables/` declares the 57 tables of §1; no earlier phase had added one. `defineTable`, `defineRawTable` and their types are in `define-table.ts`, one file per area holds the definitions, and `index.ts` has `ALL_TABLES`. `ChatMessageRowSchema` is in `lib/schemas/chat-message-row.types.ts`. Nothing reads the registry yet.

The codecs are compared with today's on a real instance (`table-registry-codecs.integration.test.ts`): every repository's own collection, `chat_messages` and `api_keys` included, with its registered BLOB and compressed columns and the name guess applied to the columns on disk. They are equal for the 46 tables read that way. The four a repository reads with raw SQL (`held_mail` and the three timelines) are compared with a list in the test, taken from that SQL. The six columns of `chats` outside the schema are `transcriptVersion`, `moderationRefusalCount`, `lastModerationRefusalAt`, `openingState`, `openingPhase` and `openingPlan`. Nothing was struck: the phase closes no item.

Departures:

- `defineTable` also takes `json`. `chat_disguise_timeline.knownTo` is a word or a list, always stored as JSON, and its schema type hides that as a union hides a boolean. It is the one column that needs it; its repository encodes it by hand today.
- A definition also has `columns`: the schema's and the extra ones for a table with a schema, so that S3.P6 compares both kinds of table in one way.
- For `projects` and `groups` the comparison leaves out the vault fields, which have a codec today and no column.

Two columns hold JSON and have no codec, today or in the registry, because their schema types hide it:

- `roleplay_templates.narrationDelimiters` is encoded and decoded by its repository. A codec means taking that step out in the same change.
- `character_plugin_data.data` is not decoded at all: an object saved for a character comes back as its JSON text. This was reproduced on a real instance. It was an existing fault outside this phase, which changes no behavior: L360, fixed in S3.P25. A `json` codec is not enough by itself: a plain string was stored as it was, not as JSON, so the repository has a codec that still reads such rows.

S3.P7 deletes the other side of the comparison test, so that test goes with it.

### S3.P6 — 2026-12-28

`__tests__/unit/lib/database/table-registry.test.ts` creates the three databases from the snapshot and compares them with `ALL_TABLES`, both ways. The registry of S3.P5 matched at the first run: 57 tables, and no column on one side only. Nothing was struck: the phase closes no item.

The gate asks a little more than §5.8 lists:

- A table is compared within its own database, so one registered under the wrong database fails.
- An `extraColumns` entry that the schema has since taken is stale too, not only one whose column has gone.
- The tables with no row schema are compared by their column lists.
- Names must match in case. SQLite ignores case, but a row that is read does not.

Each failure has a planted case, and every registered table is left out of each side in turn.

`rules/data-and-jobs.md` has the rule for a new column and the five answers for a new table. Two of the answers have no check yet: the realtime declaration (S6.P8) and the arrival in an import and a restore (S14.P20). The rule says so, and those rows change that sentence when their gates land.

### S3.P24 — 2026-12-28

All three cases stood as written; no later row had settled one. The phase closes no ledger item, and nothing was struck.

1. **The worker that failed to exit.** `--detectOpenHandles` found nothing in any of the seven suites run one at a time. Run together with four or seven workers, they gave the warning in each of six runs; with two workers, in none of three. A look at what was still active in each worker when Jest told it to end named one cause, and it was not the dispatcher. `open-documents-behind-links` left the two-second timers of `scheduleDatabaseStoreFollowUp` (`lib/mount-index/watcher.ts`), one for each database-backed store written to. Jest waits half a second. The other suites left nothing that holds a process. The timer is now `unref`ed. The server is held open by its listener and the job child by its channel, so there the timer fires as before.
   Unfinished work did outlive two suites, without holding their workers: `cursor-follows-its-message` and `scene-close-cursor` closed the databases with post-commit hooks still pending. `stop()` in `__tests__/helpers/real-instance.ts` now stops the dispatcher and awaits `settlePostCommitWork()` first, when the suite used the dispatcher. `blob-write-over-pending-change`, the first suspect, left neither. After the fix the warning did not come back in five runs of the same suites, nor in one run of every integration suite.
   One suite outside the seven held its worker too, and the fault there was another one. `wipe-everything.integration.test.ts` calls the real `restore()`, which runs in `withJobsSuspended`. A job queued by the restore makes `resumeProcessor` start the processor as it lets go, and that forked a real job child, which outlived the suite. Run alone, Jest did not exit until it was ended by hand minutes later. `built-in-stores-after-wipe` forks nothing; run beside it, it only shared the warning. The suite now stands in for the start (`ensureProcessorRunning`), as the other restore suites do, because the child would also have run jobs on its rows. And `stop()` now stops the processor and waits for its child in any suite that started one. Both suites then ended cleanly, alone and together, in five runs. Of the 63 real-instance suites that do not stand in for the start, this was the only one that forked a child.
2. **The gate on queue writes** matches by name, as asked, and found no bypass in the tree. It goes a little further than asked: a method read by a string key, or passed on without being called, is caught too. A renamed import of one of the two functions is not.
3. **The words** in `BACKGROUND_JOBS_CHILD.md`, `rules/data-and-jobs.md` and the comment on `inQueueTurn` are corrected.

### S3.P25 — 2026-12-28

Both cases stood as written. Nothing was struck.

1. **L360** was reproduced on a real instance, for an object, a list, a number, `true`, `false` and `null`, and through a backup and an export. `CharacterPluginDataRepository` now stores every value as JSON text and decodes it in every finder of the base class, the strict ones included (`character-plugin-data-codec.ts`). An update that does not name `data` leaves the stored text alone (`patchOnlyFields`).
   - **Old rows.** Text that is not JSON is the old plain string. An old string that is itself JSON (`42`) cannot be told from an encoded value and reads as that value. An old `true` or `false` was stored as a number, so it reads as 1 or 0.
   - **Archives.** The decision the phase asked for: a new backup or export says in its manifest that its values are the values themselves (`characterPluginDataDecoded`), and an archive without that mark is read as an old row is. The mark and not the version decides, because a development build cannot tell from `5.1.0-dev.N` on which side of this change an archive was made. Without either, a string such as `{"berths":3}` that a plugin saved on purpose would come back as an object. An older build ignores the mark. Every type of export carries it, whether or not it holds characters, so each envelope in the snapshot of `single-user-equivalence.integration.test.ts` gained that one line.
   - **The class.** A column whose type hides that it can hold a list or an object is stored as JSON and never decoded. `table-registry.test.ts` now fails on one that has no codec. It finds two in the registry, this one and `narrationDelimiters`, and each has a codec in its repository. This gate is an addition to the phase. **For S3.P7:** the gate also accepts a column declared in the definition's `json`, but nothing reads the registry's codecs until S3.P7 lands, so today such a declaration decodes nothing. `rules/data-and-jobs.md` and the comment in `table-registry.test.ts` say so; S3.P7 removes both caveats (it has).
   - S3.P7 had not landed, so the codec is the repository's. S3.P19 keeps it (§6). The first item of S3.P26 (L388) is the same fault. Its cases have tests here, except that the column is not declared `json` in the registry, since that codec would lose a `null` and an old plain string.
2. **The words.** The 19 entries in `update-documentation.md` no longer give a landed state or a count of phases that goes stale, the index's Status line names the runbook as the record, and the Records section of the `/refactor-5-1` command says when an entry changes.

### S3.P7 — 2026-12-28

Every collection takes its codecs from the registry. A repository passes its table's definition to `super(...)`; the backend, its transactions and the dedicated-database base make each collection through one function, `collectionOf`, and find a table by name with `rowTable` (`lib/database/tables/index.ts`). Everything §5.3 lists as deleted is gone, and so is the third guess of the same kind, which took bytes in a JSON column for an embedding. The phase closes no item, and nothing was struck.

The proof is `table-codecs.integration.test.ts`, on a real instance: 10 of its 13 cases failed on HEAD. A backend made anew answered the lists of `chat_messages` and `memories` as text. A repository that had outlived its backend read an empty transcript, because none of the lines validated. A transaction's collection found nothing by a list. The three that passed hold the writes and the two raw tables with plain columns.

The candidate in §4 about the messages collection was real. With the index on its lines missing and the database refusing writes, every transcript read as empty. No instance is in that state: the first migration makes the table and the index.

Departures:

- `ChatsRepository` no longer calls `ensureCollection` for `chat_messages` at all. It had nothing to make, and a failure there would still have cost the transcript, since `getMessages` answers a failed read with an empty list. S3.P9 finds that call gone; `api_keys` keeps its own until then, because no migration makes its `createdAt` index.
- A table that is refused throws `QueryTranslationError`, which `safeQuery` never answers with a fallback. A table that has no row schema, or that is in another database, is refused as well.
- `dbTarget` is the table's `database`, and is no longer an option of the dedicated-database repositories.
- `AbstractBaseRepository` takes the wider schema as a second argument. Only `ProjectsRepository` and `GroupsRepository` pass one.
- Two gates that the phase did not ask for. `table-registry.test.ts` fails on a column whose schema takes a boolean and that is not decoded as one, now that a name decides nothing. A fence in `define-table.test.ts` fails on a collection made without a definition.
- The comparison of S3.P5 went with the lists it compared (`table-registry-codecs.integration.test.ts`). The four tables that only raw SQL uses were read again: `slots`, `snapshot` and `knownTo` are JSON, `isCurrent` is a boolean, and `held_mail` and `chat_avatar_timeline` have no codec. A row that each repository wrote is now decoded with the registry's codecs and compared with what the repository reads back.

Left as it is: `documentToRow` still stores a list or an object as JSON because of its value, whatever the definition says. Both gates on undecoded columns hold what that can hide. S3.P11 replaces it with the table layer's codecs.

### S3.P10 — 2026-12-28

`unit-of-work.ts`, `table.ts`, `table-sql.ts` and `table-codec.ts` are in `lib/database/`, as §5.1 and §5.2 describe them. Nothing calls them yet. The phase closes no item, and nothing was struck. It landed before S3.P4 and after S3.P7.

Added to the design, or settled where it left a choice:

- **`UnitOfWork` and `unitOfWork` carry the database in their type.** Without that, a table of another database would compile. The bare `UnitOfWork` of §5.5 stands for any of the three, so the check is made at run time as well.
- **`UnreadableColumnError` extends `InvalidRowError`**, which is an `UnreadableError`. Its code is `INVALID_ROW`, and `isInvalidRowError` goes by the code and promises the row's fields. It has no `cause`, because the message of a JSON parser quotes the text.
- **Reads outside a unit go through `readTable(definition, db)`**, which has no writes. `openTable`, which has them, is for `unit-of-work.ts`: a write beside a unit would pass the refusal in the job child and in a dry scope.
- **`whereSql` goes under the key `$sql`**, alone or in a list.
- **A filter that looks inside a damaged JSON list** does not fail a select, which would lose the whole list for one row. The row is a candidate and is then reported like any unreadable row. In a count or a write by filter SQLite's "malformed JSON" fails the statement.
- **When SQLite ends the transaction itself** (a full disk), every open handle on it is dead, and a new unit inside it is refused. A body that caught the first error could otherwise go on writing, each write saved on its own.
- **`holdAfterCommit(target, who)`** holds the callbacks of the units inside a transaction that is opened by hand. S3.P4's `withAsyncTransaction` calls it after `BEGIN`. Without it, the callbacks run when the unit ends, with a warning: nobody can say when such a transaction commits.
- **NULL reads as null in a column whose schema refuses `undefined`** (13 columns, such as `held_mail.inReplyTo`), and as `undefined` elsewhere, as the collection reads it. The collection's `undefined` does not fit those 13.
- **A select reads the schema's columns, not `extraColumns`.** Those can be named in a filter, and read through `tx.db`.
- **A key that is `undefined` in an insert leaves the column to its default.** The collection stores NULL.

Refused beyond the list in §5.2:

- By the coordinator's notes from S3.P3: a value, `$ne`, `$in` and `$nin` against a JSON column; `null` in `$hasAny` and `$hasMatch`; `null` with a range operator; a limit or offset that is not a whole number of zero or more. A limit of 0 is no row, and an offset needs no limit. `$ne: null` against a JSON column is allowed: it is the null test turned round.
- A comparison with a compressed or vector column, whose stored form is not its value.
- A write whose filter every row meets though it is not empty: `$nin` of an empty list, or an empty branch of `$or`.
- An id that is not text, since an object there would be read as a test and match other rows.
- A value that the column could not give back: a list or an object in a column with no codec, `NaN`, text in a boolean column.
- `undefined` as the amount of an increment.

The raw form of a vector holds four bytes for each number. The embedding codec drops what is left over without an error, so the table layer checks the length itself. The codec also reads a current-format vector that was cut off, or has bytes after its end, as raw floats, and a wrong length that divides by four passed that check. The table layer therefore refuses bytes that start with the current format's header (`hasQuantizedEmbeddingHeader`, beside the codec) and are not as long as the header says. Real raw floats start with those three bytes about once in eight million vectors, and `EMBEDDING_DIM_SQL` already goes by them. The collection still reads such bytes as floats, and keeps its lenient decode in S3.P11. A repository stops when it converts to `Table` (S3.P19 to S3.P22).

For the rows that follow: S3.P4 calls `holdAfterCommit`. S3.P11 needs a lenient decode beside `decodeRow`, and has the insert's `undefined` and the NULL of the 13 columns to settle.

### S3.P11 — 2026-12-29

`SQLiteCollection` builds its SQL with `table-sql.ts` and stores its rows with `table-codec.ts`. `query-translator.ts` is now the step between: it says a `QueryFilter`, a sort and an `UpdateSpec` in the table layer's terms, and what the table layer has no word for (`$expr`, a dotted path, a `LIKE` pattern, the logical operators) as a condition in SQL. The phase closes no ledger item, and nothing was struck.

Old and new were compared on real SQLite before the old one was deleted. Of 8,487 filters (every operator against every kind of column, and combinations), none that both answered gave different rows; the new refusals are listed below. 8,000 messages were stored byte for byte alike and read back equal, and neither the insert nor the read was slower.

The two questions S3.P10 left:

- **NULL in the 13 columns whose schema refuses `undefined`** is read as `null`, as in a `Table`. That was a fault with an effect, and not in the ledger. The backup reads the wear ledger with `findAll`, through the collection, so every row with no wearer or no chat failed its schema and was left out. Those rows hold the wears of deleted characters. Reproduced through a backup and a restore (`unattributed-wears-round-trip.integration.test.ts`). The other tables with such columns are read with raw SQL only.
- **A key that holds `undefined` in an insert** still stores NULL. Leaving it to the column's default would change what is stored in about a hundred nullable columns that have one. A repository meets the other rule when it converts to `Table` (S3.P19 to S3.P22), and must name `null` where it means it.

What the collection now refuses, each with a `QueryTranslationError`:

- a list or an object for a column without a JSON codec, and any other value the column could not give back;
- a comparison with a compressed or vector column, whose stored bytes are not its value, a search in one, and any path into a compressed column;
- a sort on a JSON, list, compressed or vector column, which would order the rows by the stored form (no repository has one);
- `null` with a range operator, and in a `$in` on a JSON column: both matched no row;
- a path of more than one field in an object list, which no caller uses;
- a column that one update both sets and adds to. This check moved from `table.ts` into `updateStatement`, so both have it.

What it answers better: an offset without a limit was a syntax error, and a filter inside a list, or by a path into an object, failed on a row that holds an empty text there. A damaged list still fails such a filter. The table layer's select offers that row as a candidate, and under a lenient decode it would be a false match.

The lenient decode is `decodeRowLeniently`: the strict one, and for what that refuses the reading the collection always gave. All damage is warned of, not only JSON, once for each column of a read.

Departures:

- The phase was planned as `n` and is `B`: how the 13 columns are read changes what a backup holds, which a user can notice. §6 now says so and names the edited suites.
- `insertMany` uses `unitOfWorkOn`, a second export of `unit-of-work.ts` that takes the connection. A collection is made on one, and `unitOfWork` would look up its own. A fence keeps `unitOfWorkOn`, `decodeRowLeniently` and `selectAllStatement` to the collection. As a unit of work, `insertMany` is refused in the job child and in a dry scope. Repositories never get that far there: the proxies take the write first.
- The operators nobody uses still work, because S3.P4 had not landed. `updateStatement` takes assignments that are already SQL, for `$push`, `$pull` and `$addToSet`; that argument goes with them.
- Two suites were edited. `query-translator.test.ts` compares SQL text and called three functions that are gone; its cases are kept in the new terms. In `table-codecs.integration.test.ts`, four cases expected a NULL of the 13 columns to vanish. Every other suite passed unedited.
- `documentToRow` stays in `json-columns.ts` for the one repository that writes its own INSERT, `text-replacement-rules`, whose rows are flat, and for four suites that seed with it. S3.P19 converts that repository and can delete it.

### S3.P12 — 2026-12-29

`runAtomicallyOnMainDb` and `WardrobeWearRepository.runAtomically` are gone, and their callers use `unitOfWork('main', …)`: every call there was, those of S11.P2's chat delete and S7.P11's transcript insert included. So do the main-database transactions of `lib/startup/`, `lib/files/retarget-references.ts`, `lib/embedding/reapply-profile.ts` and `chat-message-fts.ts`. The bodies are unchanged. The phase closes no item, and nothing was struck.

What the unit of work changes for these callers: the write lock is taken at once and not at the first write, and in the job child or a dry scope the call is refused before it begins.

Added to the plan:

- **Two walkers take their transaction as an argument.** `rebuildChatMessageFtsIndex` and `rewriteMainDbReferences` also run in migrations, on the migration's own connection, which a unit of work cannot reach. `RunAtomically` and `stepsInUnitsOn(target, who)`, in `unit-of-work.ts`, are for them. A holder with nothing to change opens no transaction, so `collectReferencedIds`, which only reads, hands over one that throws.
- **`runWipe`** (S11.P12) was not in the count of the plan. Its three nested transactions are units now, in the same order.
- **`reapplyTable` writes `doc_mount_chunks` through a unit too**, since one function serves both databases. A unit refuses a mount index that failed its integrity check, so `parentMountIndexDatabase` answers null for one, as its comment already said: the pass leaves it alone and finishes.
- **`restoreInstanceSettingRows` stops when SQLite has ended the transaction itself.** It catches the failure of one row and goes on, and the rows after it were then each saved on their own (tested with a trigger that rolls back: it failed before). `insertBatches` catches only a refused constraint, which leaves the transaction open.

Departures:

- `transaction-door.test.ts` does not exist here: S3.P4 makes it, and S3.P4 had not landed. Its baseline must not hold these lines.
- The three helpers in `client.ts` that nobody calls are left to S3.P4, whose entry deletes them.
- Two S3.P4 changes meet this phase. `migrateUserId` is to go to `unitOfWork`, since `runAtomicallyOnMainDb` is gone, and the page transaction it gives `reapplyTable` is to be a unit.

### S3.P4 — 2026-12-29

`withAsyncTransaction(target, who, work)` is in `lib/database/async-transaction.ts`, as §5.6 step 2 describes it. The job applier opens a batch's main transaction with it, and inside that one each of the other two partitions; `withTransaction` is a thin call of it. The phase closes no ledger item, and nothing was struck.

Five faults were shown by a test that failed before its fix, on real SQLite, and are fixed:

1. **A claim landed in an overwriting import's transaction.** (#1381) When the import then failed, the job was sent to the child twice. The claim now waits. (Left by S3.P1.)
2. **A second transaction was refused by SQLite while an import's was open** (#1381): two overwriting imports at once, or a job's results that arrived meanwhile. One of the two failed. They now run one after the other.
3. **A vector embedded again was overwritten by the old one, shortened** (#1379) (§4, further candidates). `reapplyTable` had read its page and then waited for another transaction to end.
4. **A re-apply went on after another profile was made the default** (#1380), and cut the longer vectors that were left. It now asks in the turn of each backup and each page. When the answer is no it stops and its report says `stopped`, with what was rewritten. A failed read of the default fails the job. (Left by S4.P30.) The same happened when the default profile itself was edited: its id was still the default's, while its vectors had another length or came from another model. So the question is about the settings, too.
5. **A job's follow-up writes landed in an overwriting import's transaction.** (#1381) They take no turn, and an import that waited behind the job's main partition began as soon as that had committed. When the import failed, they were undone, and the job was marked completed. Each replaced chat now runs in the apply chain (`inApplyChain`, exported for it) and then takes the turn, the order the applier uses.

Added to the plan, or settled where it left a choice:

- **`UsersRepository.migrateUserId` uses `unitOfWork`, not `runAtomicallyOnMainDb`.** S3.P10 had landed, and S3.P12, which deleted the older way. Each page of a re-apply is a unit of work too.
- **`beginTransaction`, `DatabaseTransaction` and `SQLiteTransaction` are deleted here**, not in S3.P17. With `withTransaction` behind the door nothing called them.
- **A write from outside the holder is reported by more than the collection**: `rawQuery` and `unitOfWork` report as well, since their writes are undone in the same way. Each is one line per transaction, so a loop does not flood the log. Raw SQL on the connection is not seen. The function is `reportForeignWrite`, in `connection-turn.ts`, because `unit-of-work.ts` needs it and `async-transaction.ts` stands on `unit-of-work.ts`.
- **The watch on the event loop has two marks**, an immediate and a timer. The immediate alone misses a short timer when the transaction begins in the same phase as immediates run in. A body that waited is reported when it fails, too, and not only when it commits.
- **One inside another on the same database throws.** Neither caller nests on one database.
- **The deleted operators leave nothing behind them.** S3.P11 had moved the collection onto the table layer, so what goes with them is `updateStatement`'s argument for assignments that are already SQL, and `jsonArrayContainsLike`, which only `$regex` and `$startsWith` still used.
- **The degraded state counts.** The door takes its connection as `unitOfWork` does, so a partition for a mount index or an LLM-logs database that is degraded is refused before `BEGIN`. The repositories in it refused already. A re-apply leaves such a mount index alone and does the main database, as it did for one that is not open: a page is a unit of work now, which would be refused after the backup was made.
- **`transaction-door.test.ts` has a second fence**, on callers of `withAsyncTransaction` and `withTransaction`.
- **The rule behind items 3 and 4 has a door and a gate.** The rule: stored vectors are shortened in place only while the default profile is the one the work began with, at the settings that decide its vectors, asked in the turn that writes. A search of `lib/` and `server/` for a statement that sets `embedding` to a value found two places. One is the page of a re-apply. The other is `lib/startup/repair-text-embeddings.ts`, which changes a vector's format and not its length, before the job queue starts, and is allowed with that reason. In the pass the rule has three places, the two backups and the page, and all go through `whileStandard`. `reapply-standard.test.ts` fails on a step outside it and on a third such statement. It does not see a vector shortened and then saved through a repository.
- **A change of `normalizeL2` alone does not stop a re-apply.** Saving it queues nothing, so a pass that stopped there would leave the rest of the vectors too long until somebody pressed the button again. Each page takes the value of that moment. The other settings (`provider`, `modelName`, `dimensions`, `truncateToDimensions`) are those for which `reembedAfterUpdate` queues a re-embedding or a new re-apply when a change is saved through the profile routes. That job then waits for the pass and does the rest; the gate holds the two lists equal.
- **The caches of vectors are dropped when a re-apply stops or fails partway**, in the server and in the job child. They were dropped only at the end.

What the turn does to other work: a claim, an outcome or a job's results that arrive while an import replaces a chat wait until that chat is done, and nothing is dropped. The wait in a re-apply has no limit any more; it was 60 seconds, after which the job failed. A holder of more than ten seconds is logged.

With the import in the apply chain, a write that travels at once and the whole of a batch, its writes to the other two databases included, wait for the chat being replaced, and that chat waits for a batch's follow-up writes. S3.P18 keeps `applyChain`, and S3.P17 can take the import out of it once its body is synchronous.

Settled here: S3.P29 item 1. The comment on `inQueueTurn`, `BACKGROUND_JOBS_CHILD.md` and `rules/data-and-jobs.md` now speak of what is awaited in the chain, and name the digest mirror as the exception.

Not covered: a write by a request, a scheduler or a post-commit hook takes no turn. One that lands in an open transaction is logged, and S3.P17 and S3.P18 end the cause.

Not covered either: a new vector that was being made when the default was changed. It is saved at the old length after its provider answers (`embedding-generate`, and the memories embedded as they are saved). It is not shortened in place, so it is not this phase's rule. The re-embedding for the change makes it again if it reads the row afterwards, and the dimension check at start-up finds one of the wrong length. One of the right length from the old model is found by neither. Reported for a row of its own.

Nor an import with **Overwrite existing entities** that carries the default profile. `importProfilesOfKind` (`lib/profiles/transfer.ts`) writes the bundle's provider, model, dimensions and truncation over it and queues nothing, as before. A re-apply that is running then stops, as it must, because vectors made from then on are the new settings'. No job does the rest. The start-up check finds the vectors of a wrong length, and **Re-embed Everything** replaces them all. That a change of the default's output is followed by a job, whoever makes it, is a wider rule than this phase's. S6.P2 makes the door for a full re-embed and does not name this caller. Reported for S14.P23, which moves the import of profiles.

The baseline of `transaction-door.test.ts` holds none of the files S3.P12 moved. That phase landed first.

A test of other code was mended: `held-markdown-policy-restore.integration.test.ts` failed once in the gate and passed alone. It had the mount index answer "cannot be read" to whoever asked first, and on a busy machine that was the document store watcher's follow-up, which runs two seconds after a write, and not the restore. With the follow-up timed to fall there, the test failed in the same way without this phase. The answer is now given to the restore's own question only.

### S3.P8 — 2026-12-29

`add-created-at-indexes-v1` creates the missing ones of the 35 `idx_<table>_createdAt` indexes, from a frozen list of tables. A table that does not exist, or has no `createdAt`, is passed over. No row changes. The phase closes no item, and nothing was struck.

The proof is `bootstrap-matches-chain.integration.test.ts`: an instance built by the chain now lacks nothing right after the migrations. On HEAD it lacked 30 indexes. That is three more than the 27 of §1, because `normalize-upgraded-schema-v1` makes the ones on `memories`, `conversation_chunks` and `terminal_sessions` only where it rebuilds the table. `add-created-at-indexes.test.ts` holds the rest, on databases made from the snapshot: 8 of the 35 gain the other 27, a second run changes nothing, and a missing table is passed over. The snapshot has the same objects as before, in another order.

Added to the plan:

- **The migration is `resumable`.** A table works without its index, so an index that cannot be made (a full disk) is logged and tried again at the next start. It does not stop the start. Each index is a statement of its own, and those already made stay.
- **A gate for what comes later.** The case that allowed missing `createdAt` indexes was the only one that let the main database gain something from first use. Now a migration that creates a main table with a `createdAt` and leaves out its index fails that test. `rules/data-and-jobs.md` says so.

`upgrade-from-last-release.integration.test.ts` says little about this migration: it starts from the released snapshot, which has every index, so there is nothing to do. The start from a real earlier database is taken with S3.P9's.

### S3.P13 — 2026-12-29

Every transaction in the `doc-mount-*`, `owner-doc-mount-links` and `group-character-members` repositories is a `unitOfWork` on the mount index, and the LLM-logs half of `migrateUserId` is one on the LLM logs. `link` is `upsertByKey`. The phase closes no item, and nothing was struck. It landed after S3.P4 and S3.P12, and the baseline of `transaction-door.test.ts` lost its nine lines for these files.

Departures:

- **The batch writer in `lib/files/link-meta-backfill.ts` moved into its migration, and is not a unit of work.** Its one caller, `copy-file-metadata-beside-links-v1`, opens the mount index itself, and `unitOfWork` has only the server's connection (§5.9, question 4). `writeLinkMetaRows` is now a private function of that migration, with the same statements; the migration's id and its `run` are as they were. The restore uses only the planner, which stays.
- **Two allowances of `chunk-count-chokepoint.test.ts` have new names.** The transactions of `linkBlobContent` and `linkDocumentContent` are the local functions `writeBlob` and `writeDocument`, and the fence names a statement by the innermost named function. Each allowance covers the same statements as before.
- **Two suites were edited.** The one that stubs the base finders (`shared-repository-bases.test.ts`) and the race in `owner-doc-mount-links-unique.test.ts` stubbed the lenient finder, and `upsertByKey` reads with the strict one. In the second, the race would have passed without being run.
- **The LLM logs are left alone when they are degraded**, with the warning that was there for logs that are not open. It no longer says that the rows move at the next start: `rehome-retired-user-rows-v1` does not run again once it is recorded. The door refuses a degraded database, and by then the user has moved, so a throw would report a failure after its effect.

What changes for a caller: a write is refused in a dry scope, where only the repository container refused it before, and a transaction begins `IMMEDIATE`. `link` fails when the pair cannot be read. Two calls for one pair wait for each other, and calls for other pairs do not.

A unique index that is missing is made on a table's first access, in a unit of work, which a dry scope refuses. The start-up check (`verifyStructuralTables`) makes that access for every table before any dry run. If it failed there, a read in a dry scope fails or answers empty until the next access outside one.

Left as it is: the cached chunks of a store are dropped after the unit returns, and not in `afterCommit`. While this was written, a callback inside a job's transaction would have run at the same moment, with a warning. Since S3.P4 holds such callbacks until the commit, the drops can move there.

### S3.P2 — 2027-01-01

L055 was reproduced on a real instance: with the second row refused by a trigger, the transcript kept the record, and the first character's row was stored without the others. It is fixed as §6 describes it: one `insertMany` for the batch, the record after it under an id the rows already carry, and `clearRecordMessage` when the record cannot be posted. Nothing was struck.

The case of a record that cannot be posted passed before the change, as expected: the informs delivered then, too, and named no record. It is kept as a guard on the new order.

Departures:

- **Posting an Inform and withdrawing one run one at a time per chat** (`createKeyedLock('chats.informs')`). With the rows first there is a moment when another window can list the batch and withdraw it before its record exists. The withdrawal then found no record to delete, and the record was posted for an Inform that was gone. A test shows it without the lock. A request that waits is not dropped, and the wait is that of the two writes before it.
- **When the record cannot be posted, the route publishes the `chats` hint itself.** The record's message was the only thing that did, so the chip of another window did not learn of the batch.
- **A failure to clear the id is logged and not thrown.** An error would have the operator send the same Inform again. A withdrawal of such a batch works, but a `.qtap` import leaves its rows out, as it does for any row whose record is missing.
- **`rules/salon-turn.md` states the order**, which §6 did not ask for.
- **Two unit suites changed.** The route's suite uses `fakeRepositories`. The case for the `permanent` flag stubbed `create`, which `createBatch` no longer calls; it is now in the integration test.

Left:

- A server that stops between the two steps leaves rows that name a record that was never posted. The informs deliver and can be withdrawn; an import leaves them out, as above. S3.P16 (`addMessageSync`) makes one unit of both possible.
- A record whose line is stored and whose chat counters then fail is reported as not posted, as before. It stays in the transcript with no row naming it, so a withdrawal does not remove it. S3.P16 puts the line and the counters in one unit.
- `markConsumed`, `deletePendingByBatch` and `deletePendingForParticipant` still write row by row: S3.P15.
- The same order of steps, a line in the transcript before the act it reports, was looked for where a route, a job or a service posts a Staff line for a write of its own. Two places have it, both for a turn that is passed: `skipUserTurn` in `server/routes/v1/chats/[id]/actions/turn.ts` and `closePass` in `lib/services/chat-message/turn-outcome.service.ts` post the Host's line before the cycle is written. They are not changed here. A disguise (`lib/disguises/wear.ts`) posts first too, and takes its line back when the row is refused.
