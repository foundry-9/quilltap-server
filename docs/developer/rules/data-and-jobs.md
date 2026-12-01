# Data, background jobs and migrations

Read before changing a schema, writing a migration, adding or changing a background job, writing raw SQL against chat messages, publishing a realtime hint, or touching import, restore, backup or export. Part of the [rules index](README.md); the rules that apply to every task are in [CLAUDE.md](../../../CLAUDE.md).

## Background jobs

All job handlers run in a lazily-forked child process. **The parent (Next.js HTTP) is the only DB writer;** the child reads through read-only encrypted connections to all three databases, buffers write payloads in an `AsyncLocalStorage`, and ships them over IPC. The parent partitions writes by target DB (main / mount-index / llm-logs) and commits each in its own transaction, so one partition's failure can't roll back others. **In a handler, treat `getRepositories()` as a proxy: reads pass through, writes buffer — never assume read-your-writes within a single job.** Full mechanics (main-primary autonomous turns, folder-conflict id remapping, the two `AsyncLocalStorage` contexts): [BACKGROUND_JOBS_CHILD.md](../BACKGROUND_JOBS_CHILD.md).

A job that must not be queued twice is enqueued with `enqueueDeduped` (`lib/background-jobs/queue-service.ts`) and a required `absorbs` rule — `'pending'` when the handler reads state at run time (a running job has already read it), `'active'` otherwise — never a hand-rolled find-then-enqueue. The query translator fails loudly: literal text matches use `$contains` / `$startsWith`, not an escaped `$regex`; unknown operators and sort fields throw a `QueryTranslationError`, which `safeQuery` always rethrows.

**What outranks what in the queue is decided by one table**, `lib/background-jobs/job-lanes.ts`: four lanes (`foreground`, `indexing`, `conversation`, `backfill`), each a stored `background_jobs.priority`, and a default lane for every job type (a total record, so a new job type without a lane is a type error). `newJobRow` (`queue-service.ts`) is the only code that writes a priority, and every insert path — `enqueueJob` and any `createBatch` caller — builds its rows with it. Never pass or write a number. An enqueue may pass `lane` for two reasons only: to **demote** work a scheduled scan, a start-up task or a rebuild queued (`{ lane: 'backfill' }`), or to **pass along** a running job's lane to follow-on work of the same request (`{ lane: laneOfJob(job) }`). Never promote: change the table. `job-lanes-guard.test.ts` fails on a numeric priority outside those two files, a hand-built job row, or a `priority` field on `EnqueueJobOptions`. Design of record: [jobs-4-15-priority-lanes.md](../features/complete/jobs-4-15-priority-lanes.md).

**Every public repository method must classify for the child.** `classifyRepositoryMethod` (`lib/repositories/method-classification.ts`) decides read or write by name, with `METHOD_OVERRIDES` for names that mislead; a method it cannot classify throws in the child the first time a job reaches it. The guard test (`__tests__/unit/lib/repositories/method-classification-guard.test.ts`) walks every repository and fails on an unclassified public method that is not on its parent-only list, so a new repository method is either named so the classifier knows it, given an override, or listed there with the reason it never runs in a job. A handler must not read back what it just wrote: work out the next state from what is already in hand (see `handleCloseDocument`).

## Repositories

- **Instance-wide settings are `chatSettings.findForInstance()`,** never `findAll()` followed by "the first row": an instance can hold `chat_settings` rows left by retired user ids.
- **`create`, `update` and `delete` are concrete on the base repository.** Override one only to add something (a guard, a default, a derived column), never to delegate.
- **A read whose failure must not look like "no rows" is `findByFilterOrThrow` / `findOneByFilterOrThrow` / `countOrThrow`.** The ordinary finders swallow a failed read and return empty, which is right for a listing and wrong for a dedupe or an existence check.
- **A raw transaction on the main database goes through `runAtomicallyOnMainDb` / `requireMainDb`** (`lib/database/repositories/main-db.ts`). A long `IN (...)` list is `sqlInList` (`lib/database/backends/sqlite/in-list.ts`), not hand-built placeholders or a chunk loop.

## The databases and the instance lock

**The mount index and the LLM logs are two instances of one implementation.** A sibling database is a spec in `sibling-database.ts` (label, `globalThis` keys, SQL functions); `createSiblingClient` opens, retries, degrades and closes it, and `createDatabaseProtection` gives all three databases their integrity check, checkpoints and backups. **A connection is keyed, given its SQL functions and verified in one place, `prepareConnection`** (`prepare-connection.ts`): the read-only connection `run_sql` uses goes through it too, which is why a function registered for a database (`REGEXP` on the logs) exists on every connection to it. Do not key or register functions on a new connection by hand.

**Whether an existing instance lock is held is one pure rule, `decideLockClaim`** (`lib/database/backends/sqlite/instance-lock.ts`), and the CLI's copy is `assessLockRecord` (`packages/quilltap/lib/lock-helpers.js`); the CLI cannot import the server's module, so both run against one table of cases (`__tests__/unit/lib/database/instance-lock-verdicts.fixture.json`), on which they must agree row for row. Change the rule in both and in the table. Whether a lock's PID looks like Quilltap is asked by `pidLooksLikeNode` on the server and `verifyPidIsNode` in the CLI, and both answer "yes" when they cannot tell, so a failed probe only ever keeps a lock held. The record this process wrote (PID plus `startedAt`) is its own under any hostname. The lock file is published whole (temp file plus hard link). A file at the lock path that is not a lock record is claimed only after it has sat untouched for `CORRUPT_LOCK_SETTLE_MS`; one that cannot be read at all is never claimed or removed, because it may be a live holder's.

**An instance-lock refusal is reported in one place, `reportInstanceLockConflict`** (`lib/startup/instance-lock-conflict.ts`): start-up's own claim, the migration layer's and the backend's all go through it, so every refusal reaches the lock-conflict screen and none logs placeholder holder facts for a lock file that could not be read. Start-up claims the lock before anything touches a database file. **The database files live only in the data directory** (the `lib/paths.ts` getters); the per-file path variables are retired and refused by `assertNoRetiredDatabasePathOverrides` (`lib/database/config.ts`), and a grep-test (`__tests__/unit/lib/database/retired-path-overrides.test.ts`) fails when anything else reads them (#405).

**How the process stops is one module, `lib/process-lifecycle.ts`.** It owns SIGTERM, SIGINT and the fatal handlers, and every way out runs in one order: the registered drains (in-flight HTTP requests, from `server.ts`; the job child's in-flight jobs and the parent's apply of their writes, from `processor-host.ts`), then the one teardown the SQLite backend registers (`closeAll`: the LLM logs, the mount index, main, then the instance lock; never throws), then exit. Do not add another `SIGTERM` / `SIGINT` / `uncaughtException` / `unhandledRejection` listener that closes a database or exits: work that must finish before the databases close is a drain (`registerShutdownDrain`), and `disconnect()` and the teardown share `closeAll`, so they cannot close in different orders (#411). **The job child only reads:** it opens all three databases read-only and runs none of the parent's upkeep — no integrity checks, checkpoint timers, backups or retention, and `AbstractDedicatedDbRepository` runs no DDL or first-access hook on a read-only handle (#404).

## Realtime hints

**Realtime hints are parent-process only, and never carry data.** `publishRealtime(topic, id?)` (`lib/realtime/bus.ts`) says *what changed*; the client re-reads through the REST API. Publishing from the forked job child is a no-op by design — a child's changes surface from the parent chokepoints (`dispatchInvalidations`, `topicsForCompletedJob`, the activity mirror, the agent-run mirror). **A new polling site is a bug:** publish a topic and gate the interval with `useRealtimeRefetchInterval` / `useRealtimeTopic` so the poll is only the offline fallback. A new `queryKeys` namespace means considering a row in `REALTIME_TOPICS` (`lib/schemas/realtime.types.ts`) and `lib/realtime/topic-map.ts`. Both WebSocket handlers authenticate through `lib/realtime/upgrade-auth.ts` — never hand-roll upgrade auth, and a new handler module needs its own esbuild line in `scripts/build-standalone-overlay.mjs` or it works in dev and vanishes from the tarball.

## Data and schema changes

**Data/schema changes:** check whether they must be reflected in `.qtap`/SillyTavern exports, [`qtap-export.schema.json`](../../../public/schemas/qtap-export.schema.json), backups, and/or `migrations/`. Update [DDL.md](../DDL.md) — it must stay current. Files kept only for migrations belong in `migrations/`.

## Writing migrations

Every migration in `migrations/scripts/` (listed in `index.ts`) must satisfy two rules so the startup loading screen can describe it:

1. **A pretty-label entry in [`lib/startup/prettify.ts`](../../../lib/startup/prettify.ts)** (`PRETTY_LABELS`), in the steampunk-Wodehouse voice — terse, present-continuous, about the user's data, not the implementation. Without it the screen leaks the internal migration ID.
2. **Any loop over a collection calls `reportProgress(...)`** from [`migrations/lib/progress.ts`](../../../migrations/lib/progress.ts) (throttled to ~250 ms, safe every iteration):

   ```ts
   import { reportProgress } from '../lib/progress';
   reportProgress(i + 1, items.length, 'items');                              // flat
   reportProgress([{ current: p + 1, total: projects.length, unit: 'projects' },
                   { current: f + 1, total: files.length, unit: 'files' }]);   // nested (outer first)
   ```

   For batched/streaming migrations, count totals upfront with `SELECT COUNT(*)` and pass the running `totalScanned`. Synchronous `db.transaction(...)` can't reach the UI mid-transaction — skipping there is fine.

The commit skill enforces both rules and will block a non-compliant migration.

After adding, removing or renaming a migration, run `npm run build:cli-migrations`. It regenerates the list the npm-installed CLI reads (`packages/quilltap/lib/migrations.generated.js`); `npm run lint` fails while that file is stale.

A migration whose `shouldRun` answers false is **baselined** (settled without running) on a fresh database or when it predates the database's birth release (`migrations/lib/baseline.ts`). If your `false` means "not yet — waiting on a later startup task" rather than "nothing to do", set `skipMeansNotYet: true`. See [migrations/README.md](../../../migrations/README.md#baseline-skipped-migrations-that-can-never-have-work).

## Message search and compressed text columns

**Message search is an index, and the transcript is compressed.** `chat_messages.content` / `opaqueContent` / `description` / `context` are [compressed text columns](../../../lib/database/text-compression.ts): **any raw SQL that reads inside one wraps it in `qt_text()`, and any that writes one goes through the repository or `textToBlob`.** The column type stays `TEXT` — don't "fix" the DDL. Global search is FTS5, not `LIKE`: `lib/database/backends/sqlite/chat-message-fts.ts` is the single source of truth for that DDL, nothing else may spell it, and **nothing outside it writes `chat_messages_fts` / `chat_messages_fts_map`** — three triggers own them (so no write path can bypass the index) and `rebuildChatMessageFtsIndex` is the only bulk writer. The update trigger compares *decoded text*, which is what lets a re-encode pass leave the index untouched. Query translation lives in `lib/database/repositories/fts-query.ts`; the contract (whole words and prefixes, folded diacritics, the exact-scan fallback for punctuation-only queries) is stated in `help/search.md` and must stay true. A query that returns the text must decode it **after** `ORDER BY … LIMIT` — SQLite puts output columns in the sorter, so a `qt_text()` in the outer SELECT decompresses every match (1.2 s vs 86 ms on 142k rows). A table rebuild of `chat_messages` drops the triggers silently; `reconcileChatMessageFts()` heals it at boot.

## Import and restore

**Import and restore bring rows in through one insert policy and remap ids from one table.** `insertUnderPolicy` (`lib/backup/insert-policy.ts`) owns skip / overwrite / duplicate (overwrite keeps the existing id; duplicate maps to the created row) and returns the outcome the summary counts — never an array length. Every id-bearing field is an entry in `ID_FIELDS` (`lib/backup/id-fields.ts`: target kind, `onMissing` of `keep` / `null` / `drop-row`, never a minted id), applied by `remapEntity` from restore's `remapBackupData` and import's reconcile and message remint; a field some routine rewrites itself is listed with a `bespoke` note. `id-fields-guard.test.ts` walks the exported entities' Zod schemas and fails on an unlisted UUID field — a new id field gets a table entry or an exemption with a reason. Backup and data deletion enumerate owned characters, projects, groups and LLM logs through `lib/backup/owned-rows.ts`, never a hydrated `findAll` (which drops a row whose store is unreadable) or a capped log read. Built-in roleplay templates have fixed ids (`builtInRoleplayTemplateId`).

## Export exclusions

**Excluding files from `.qtap` exports** goes through the one predicate in `lib/export/excluded-files.ts` (`EXPORT_EXCLUDED_FILE_CATEGORIES` / `EXPORT_EXCLUDED_FOLDER_PATHS` / `isFileExcludedFromExport`), used by the writer's file streamer, the export-type id resolver, and the wizard's entity picker. Never hand-roll a category check at a call site — a bundle that escapes one of the three rides inside every export, base64-inflated. Document stores have one exclusion of their own, `docStoreExportExclusion` (same file, applied by the store streamer): theme drafts, `Themes/` in Quilltap General; backups still carry them.
