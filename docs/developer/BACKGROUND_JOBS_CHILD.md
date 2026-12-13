# Background Jobs Child Process

The background-job processor runs in a forked child process (`child_process.fork`), not on the main Next.js Node thread. This document describes the parent/child split, the IPC protocol, the per-job write batching, and the handler audit that shaped the proxy.

## Why a child process

Twenty-four background-job handlers run through `lib/background-jobs/processor.ts` (registered in `lib/background-jobs/handlers/index.ts`). Before this refactor, that processor was a `setInterval` polling loop on the same Node thread that serves Next.js HTTP. Heavy handlers — most notably `MEMORY_HOUSEKEEPING` on a character with tens of thousands of memories — pinned the event loop and blocked HTTP responses for minutes. The `Promise.race` timeout in `executeJob` could not fire because its `setTimeout` was starved on the same loop.

Moving the processor into a child process means the HTTP event loop is free regardless of what handlers are doing. Native modules (`better-sqlite3-multiple-ciphers`, `sharp`) load cleanly in a forked Node process, crash isolation is total (a SIGSEGV in `sharp` only kills the child), and `child_process.fork` has less surface area against the packaged Electron shell than `worker_threads` would.

## Architecture

```
┌─ main (HTTP + Next.js) ──────────────────────┐         ┌─ child (jobs) ───────────────────┐
│ - Encrypted RW connections (sole writer)     │         │ - Encrypted READONLY connections │
│ - instance lock holder                       │         │ - vectorStoreManager (warm)      │
│ - vectorStoreManager (warm, for chat reads)  │  ◄IPC►  │ - mount-chunk cache (warm)       │
│ - mount-chunk cache (warm, for chat reads)   │         │ - all 18 handlers                │
│ - logger (single file writer)                │         │ - parses jobs, returns writes    │
│ - claim loop + write-applier + ack           │         │ - file-system writes are staged  │
└──────────────────────────────────────────────┘         └──────────────────────────────────┘
```

The parent owns the only read-write SQLite connections (main, mount index, LLM logs), the instance lock at `<dataDir>/data/quilltap.lock`, and the only file logger. The child opens its own read-only encrypted connection to each of the three databases, using the same `ENCRYPTION_MASTER_PEPPER` from inherited environment. Connecting the backend in the child does nothing else: no integrity checks, no checkpoint timers, no startup backups or retention pass, no journal-mode pragma and no process handlers — all of that is the parent's (#404). A dedicated-database repository first reached in the child runs no DDL and neither first-access hook (`onTableEnsured`, `afterTableReady`); the parent runs them on its own first access.

### Am I the job child?

Code asks through `lib/process/runtime.ts`, never by reading the variable itself. The parent forks the child with `{ ...process.env, ...jobChildEnvironment() }` (`host/processor-host.ts`), which sets `QUILLTAP_JOB_CHILD=1`; after that:

| Question | Function |
|---|---|
| Am I the job child? | `isJobChild()` (`QUILLTAP_JOB_CHILD === '1'`) |
| Can I post to the parent? | `hasParentChannel()` (`process.send` exists) |
| Both — I am the child and can mirror state to the parent (the activity and agent-run mirrors) | `isJobChildWithParent()` |
| Which process is this? | `runtimeRole()`: `'server'`, `'job-child'` or `'browser'` |

Every answer is read at the call, so a test can set or clear the variable per case; a module that wants the answer fixed at load (the realtime bus) stores the result of a call. `runtime.ts` imports nothing, so the logger, the browser bundle and the core layer can load it. `__tests__/unit/lib/process/runtime-chokepoint.test.ts` fails on `process.env.QUILLTAP_JOB_CHILD` (dotted or bracketed), a `QUILLTAP_JOB_CHILD:` key or `typeof process.send` anywhere in `lib/`, `app/`, `components/`, `hooks/` or the root entry files outside `runtime.ts`; comments may name the variable.

### Start-up

The child runs two start-up phases (`lib/startup/phases/child.ts`, role `job-child`) through the same runner as the server's table ([platform.md, "Start-up phases"](rules/platform.md#start-up-phases)): `connect-databases`, then `load-plugins`. `initializeChildRuntime(steps)` (`child/child-startup.ts`) builds them over its two injected steps and runs them with its own logger; `child-entry.ts` passes it to `startPluginInitialization`, so every job waits for both (`whenPluginsReady`). Connecting the backend comes first because it is what opens the mount-index and LLM-logs databases. Each phase has its own error-level catch ("Failed to connect the database backend in child; jobs needing it will fail", "Failed to initialize plugin registry in child; LLM/embedding handlers will fail until restart"), so a failed connect still lets the plugin load run and `initializeChildRuntime` never rejects. The runner logs `Startup phase started` / `Startup phase finished` for each at debug, through the child's logger. The child imports only the runner (`lib/startup/phases/runner.ts`), never `lib/startup/run-phases.ts`: the child is bundled whole, and the server's table would bring every start-up module into its bundle.

## IPC protocol

Parent → child:

| Type | Payload | Purpose |
|------|---------|---------|
| `job` | `{ job }` | Dispatch a claimed job (the whole `BackgroundJob` row, `attempts` included) to the child |
| `invalidate` | `{ target: 'vectorStore' \| 'mountPoint', key }` | Tell the child to drop a cached entry after the parent applied a related write |
| `memory-index-patch` | `{ characterId, entries: { id, embedding, tier }[] }` | Patch the child's memory-index cache with rows the parent just wrote (admission over host-RPC), rather than dropping it |
| `plugins-changed` | `{}` | The plugins or their on/off switches changed (the switch, install, uninstall): reload the child's plugin registries with its own `reloadPlugins()`. Sent after every `reloadPlugins()` in the parent (`lib/plugins/loader.ts`), through the reload listener `lib/startup/plugin-initialization.ts` sets. Jobs arriving meanwhile wait behind the readiness gate (`reloadPluginsBehindGate`, `child/plugin-readiness.ts`) |
| `shutdown` | `{}` | Drain in-flight, exit cleanly (process shutdown and Stop Queue alike) |
| `host-rpc-response` | `{ requestId, ok, result?, error? }` | Reply to a child `host-rpc` request; correlated by `requestId` |

Child → parent:

| Type | Payload | Purpose |
|------|---------|---------|
| `job-result` | `{ jobId, attempts, ok, writes, result?, error? }` | Job finished; `attempts` echoes the attempt the job was dispatched with, so the parent can tell a stale attempt's result (one that outlived a requeue) from the live one's and the repository can compare-and-set on it (#412) — every result is built by `buildJobResultMessage` (`child/job-result-message.ts`); `writes` is the batched list of repository write calls accumulated during the handler run (`{ method, args }[]`); `result` is whatever the handler handed back with `setJobResult` (the maintenance job's summary), read by the commit hooks only after the batch lands |
| `log` | `{ record }` | Forwards a log record to the parent's file transport (single writer; no rotation races) |
| `activity` | `{ kind, delta }` | Fire-and-forget mirror of an in-flight activity span (`lib/background-jobs/activity-registry.ts`) so the toolbar chips cover inline work done *inside* a job handler — a Concierge classification during scene tracking, an embedding minted mid-handler. `delta` is `1`/`-1` for the live count or `'blip'` for a completed span. The parent keeps this mirror separate from its own counts and zeroes it whenever the child exits, so an unpaired delta from a crash self-heals. A handler is attributed to its *own* kind without a count (the job row already is the count), so same-kind work inside collapses rather than double-counting. |
| `agent-run` | `{ event: 'update', run }` or `{ event: 'end', id }` | Fire-and-forget mirror of a tool loop running *inside* a job handler — an autonomous room's Carina answerer, inline Brahma, or a custom tool's researched consult (`lib/agent-runs/registry.ts`). `update` carries the whole run as it stands (who is at work, its tool calls so far, the tail of its reasoning), sent when the run opens and at most every 300 ms after; `end` drops it. The parent keeps mirrored runs apart from its own, publishes the `agentRuns` realtime topic for the run's scope, and drops every mirrored run when the child exits, so a crash cannot leave a log showing. Never a buffered write: a log is not data. |
| `shutdown-ack` | `{}` | Child's acknowledgement that it has drained in-flight jobs and is exiting. Logged by the parent; the shutdown drain waits for the child process itself to close (see [Process shutdown](#process-shutdown)). |
| `host-rpc` | `{ requestId, method, args }` | Synchronous request for an RW operation the child cannot perform on its readonly connection. The parent runs it immediately (outside the per-job buffered-writes transaction) and replies with `host-rpc-response`. Methods (see the `switch` in `host/host-rpc-dispatcher.ts`): `uploadFile`, `writeCharacterAvatarToVault`, `writeLanternBackgroundToMountStore`, `writeWardrobeItemImage`, `writeDocToolBlob`, `writeConversationSummaryToVaults`, `removeConversationSummariesFromVaults`, `startScheduledAutonomousRun`, and the memory writers that must read and write the real rows at once — `admitMemory`, `countRecentAdmissions`, `foldNearDuplicates`, `applyConsolidation`, `editMemory` and `supersedeStaleMemories` (the extraction staleness review's tier moves) — and `reapplyEmbeddingProfile`, the embedding re-apply job's whole rewrite (backup, truncation and vacuum on the parent's own main and mount-index connections; a profile id goes over, counts come back) — and `releaseHeldMail`, a disguise's held letters delivered and struck in the parent so the child and the parent cannot both deliver them (#451). The file-storage and vault writes at the head of the list are file-storage / vault writes whose server-computed return values (`storageKey`/`blobId`/`linkId`) the buffered-write proxy cannot model; `startScheduledAutonomousRun` is an *ordering* bridge (see its note in the handler audit) — it must commit `currentRunId` on the parent's RW connection *before* the turn job it enqueues becomes claimable. Side-effects committed here are **not** rolled back if the job's later buffered writes fail; a stored file written that way stays, with its meta, as any other link does (the orphan sweeps collect only content no link holds). See `host/host-rpc-dispatcher.ts` and `child/host-rpc-client.ts`. |

## Job lifecycle

1. Parent's claim loop calls `repos.backgroundJobs.claimNextJob()` against its RW connection.
2. Parent posts `{ type: 'job', ... }` to the child.
3. Child runs the handler. The handler imports `getRepositories()`, which returns a proxy in the child runtime: read methods hit the readonly DB directly; write methods append `{ method, args }` to a per-job buffer in `AsyncLocalStorage` and return a synthetic result synchronously.
4. Child posts `{ type: 'job-result', jobId, attempts, ok, writes }` when the handler resolves.
5. Parent applies the batch, **partitioned by target database** (see [Per-database partitioned apply](#per-database-partitioned-apply) below), then marks the job COMPLETED. If a partition the job depends on throws, the parent marks FAILED with the error and lets the existing retry policy in `lib/database/repositories/background-jobs.repository.ts` handle requeueing.

## Concurrency

A single global cap on in-flight jobs of any type, enforced in the dispatcher (`host/job-dispatcher.ts`). This replaced the old per-type caps. The cap is read live from the `maxConcurrentJobs` instance setting (via `getMaxConcurrentJobs()`); `DEFAULT_MAX_IN_FLIGHT = 4` is only the fallback when the setting is unreadable. (The earlier `chatSettings.memoryExtractionConcurrency` per-type slider is gone; a single instance-wide knob took its place.)

### Priority lanes

Which queued job starts next is decided by its **lane**, stored in `background_jobs.priority`. `claimNextJob` takes the highest priority first and the oldest job within it. `lib/background-jobs/job-lanes.ts` is the one table that ranks every job type (it is a total `Record<BackgroundJobType, …>`, so an unranked type is a type error):

| Lane | `priority` | What runs there |
|---|---|---|
| `foreground` | 400 | Titles, scene state, context summaries, danger checks, story backgrounds, avatars, wardrobe pictures and announcements, the autonomous-room schedule tick. |
| `indexing` | 300 | Conversation rendering; chunk, mount and help-doc embeddings; refit, the reindex wrapper, reapply-profile. No chat-model calls. |
| `conversation` | 200 | Autonomous-room turns, live memory extraction, Carina and established-fact memories. |
| `backfill` | 100 | Memory regenerates and maintenance, backfill and fold-catch-up extraction, memory embeddings, the reindex fan-out, summary regeneration, head-and-shoulders backfill, log cleanup. |

`newJobRow` in `queue-service.ts` is the only code that writes a priority; every insert path uses it. An enqueue takes its type's default lane unless it passes `EnqueueJobOptions.lane`, which is for two things only: demoting work a scheduled scan, start-up task or rebuild queued (`{ lane: 'backfill' }`), and passing a running job's own lane to its follow-on work (`{ lane: laneOfJob(job) }`). Nothing promotes; to rank a type higher, change the table. `job-lanes-guard.test.ts` fails on a numeric priority anywhere else.

What the lanes do not do, by decision:

- **No reserved slot.** Priority chooses among queued jobs; it never pre-empts a running one. If every slot is busy when a title is enqueued, the title starts when the first slot frees: seconds behind extraction or image jobs, up to about seven minutes behind a full slate of maintenance runs. Raising the cap shortens it.
- **No ageing.** A lower lane runs only when no higher-lane job is claimable. On an instance whose higher lanes never empty (as many running rooms as slots, say), backfill waits indefinitely; it shows as a Mem or Emb chip that does not fall.
- **Indexing outranks room turns and live memory**, so a first scan of a large store delays both until its embeddings drain.

A FAILED job keeps its priority and returns to its lane when its backoff expires. When the dispatcher starts, `normalizeJobPriorities()` re-ranks any queued row (PENDING, FAILED, PAUSED, HELD) whose priority is not a lane value, such as rows an older build stamped 10, 0, −1 or −2, to its type's default lane; the claim loop waits for that pass. Design of record: [features/complete/jobs-4-15-priority-lanes.md](features/complete/jobs-4-15-priority-lanes.md).

**Trade-off of the flat cap**: the cap counts jobs of every lane together, so slots already in use are not freed for higher-lane work. A full slate of running maintenance jobs holds every slot until one finishes, whatever is queued behind them. This is accepted: maintenance is rarely concurrent in normal operation, and the chat path does not depend on any background job to assemble its prompt.

### Held jobs

A held job has the status `HELD`. Two kinds of job are held, each for one reason that follows from its type (`holdReasonOf`, `lib/schemas/job.types.ts`): an automatic avatar refresh waits for its chat's next turn (#598), and an embedding job waits for an API key (#648, below). The avatar refresh: `triggerAvatarGenerationIfEnabled` enqueues `CHARACTER_AVATAR_GENERATION` with `awaitingTurn: true`, and `enqueueCharacterAvatarGeneration` writes it `HELD` (`EnqueueJobOptions.held`, through `newJobRow`) with an ordinary `scheduledAt` (its creation time), deduplicated with the `'held'` absorption rule, so a later refresh for the same chat and character collapses into the held job and into nothing else. The claimer takes only PENDING and FAILED, so a held job never starts and needs no date filter. Nothing that sweeps the queue touches one: it is not counted by `getActiveCountsByKind` / `getActiveCountsByType` (the toolbar chips), not reset at start-up or as stuck (those take PROCESSING only), not reaped (COMPLETED and DEAD only), not armed by `findNextScheduledAt`, and not pausable. It survives a restart as it is.

- **Release** (`releaseHeldAvatarRefreshes`, at the start of a turn in `processMessage` and of a swipe regeneration) reads the chat's HELD avatar jobs and moves each to PENDING, scheduled now, through `backgroundJobs.markReleasedFromHold` (a compare-and-set on HELD, so a job cancelled since the read stays DEAD). It runs in the parent for a Salon turn and in the child when an autonomous room's turn job reaches `processMessage`; there the write is buffered and returns `undefined`, so the function reports the count from its read. An autonomous room never holds a refresh, so in practice the child's release finds nothing.
- **Enqueue** runs where the wardrobe or Inventory change runs: in the parent for a Salon turn or a route, and in the child for an autonomous turn's tools, where `triggerAvatarGenerationIfEnabled` returns before enqueuing (autonomous rooms do not refresh avatars). In the child the dedup read cannot see a held job the same job just buffered.
- **Cancel** (`cancelHeldAvatarRefreshes`, from the chat DELETE handler and `executeCascadeDelete`) runs in the parent only; `backgroundJobs.cancel` takes PENDING, FAILED and HELD.
- A refresh held when the chat's avatar generation is switched off stays HELD until the next turn releases it, and the handler then finishes it without drawing (`payload.awaitingTurn` with the setting off, or an autonomous chat). Deleting the chat cancels it.

**Embedding jobs held for an API key (#648).** An `EMBEDDING_GENERATE` job whose embedding profile needs a key and has none (`embeddingProfileLacksKey`, `lib/embedding/profile-key.ts`: `resolveProfileApiKey` with the embedding kind's rule fails, `no-key` or `key-missing`) can only fail, so it is held instead of run and retried to DEAD. A backup leaves keys out, so a restore into another instance is the usual way in.

- **Enqueue**: `enqueueEmbeddingGenerate` and `enqueueEmbeddingGenerateMany` ask `embeddingProfilesAwaitingKey` (`lib/background-jobs/embedding-key-hold.ts`) once per profile and write such a job `HELD` with one info line (one per batch); a held request is absorbed only by a job already held for the same entity (`'held'`). The reindex fan-out (`handleEmbeddingReindexAll`) asks once and writes its whole batch held, with one info line; its full scope also deletes the `HELD` embedding jobs it supersedes.
- **Run**: a job that was queued while the profile had its key and finds it gone (`handleEmbeddingGenerate`, after the Built-in readiness check) calls `enqueueEmbeddingGenerate(payload, { held: true, lane: laneOfJob(job) })` and returns, so the dispatcher marks it COMPLETED and a held copy waits. The create is buffered; the child's queued-job overlay lets a later enqueue in the same job see it. No new IPC message or dispatcher state is involved.
- **Release**: `releaseEmbeddingJobsAwaitingKey` runs in the parent after anything that can give a profile its key: `POST /api/v1/api-keys` (create, `import`, `auto-associate`), a `PUT /api/v1/api-keys/[id]` that changes the key, and an embedding profile saved with a different `apiKeyId` (the descriptor's `afterWrite`). For each embedding profile that now resolves a key it moves that profile's held jobs to PENDING in one statement (`backgroundJobs.markHeldReleasedForPayload`, a compare-and-set on HELD). It never throws. The Settings key association sweep runs it too, so a job held in the moment between a release and its own commit is picked up the next time Settings opens the key lists.
- The Tasks Queue lists such a job as **Waiting for an API key** (`awaitingKey`); like any held job it is not on the toolbar chips and has no Pause.

## Batched writes and read-your-writes

Writes are batched at job end. The proxy resolves write calls immediately with **client-generated IDs** (string UUIDs via `crypto.randomUUID()`, matching the existing schema convention — every Quilltap table uses string UUIDs). Subsequent reads inside the same handler cannot see those uncommitted rows. If a handler genuinely needs read-your-writes within a single job, the handler must be restructured to compute everything from in-memory state before flushing.

**What a buffered write returns.** `syntheticWriteResult` (`lib/repositories/method-classification.ts`) answers a `create*` with an echo of its data and the id the proxy minted into its options (the second argument), an `upsert*` with an echo, and every other write with `undefined`. A `create*` whose second argument is not an options object (`createBoundToStore`'s mount point id) is left alone and gets no minted id, rather than having that argument overwritten (#416). So a handler reachable from a job never decides anything on a write's return: it reads first and reports from the read (#416; the `delete_annotation` tool that first hit this was removed in 4.16). `__tests__/unit/lib/repositories/job-write-return-chokepoint.test.ts` parses `lib/tools/handlers/` and `lib/background-jobs/handlers/` and fails when the return of a repository write other than a `create*` / `upsert*` feeds a condition, directly or through a variable.

One table gets genuine read-your-writes: a character's equipped outfit. Each buffered `wardrobeWear.commitEquippedOutfit` records its `nextSlots` in a per-job overlay keyed `chatId:characterId`, and `chats.getEquippedOutfitForCharacter` answers from that overlay before the snapshot. Without it, two outfit changes in one autonomous turn computed from the same stale baseline and the parent's whole-slot replay kept only the last (bug 179). The overlay dies with the job scope; the parent still replays every commit against the true prior state, so the wear ledger is unaffected. The outfit history follows the same rule: `wardrobeHistory.settle` is a write override, buffered whole and replayed in the parent *after* the turn's `commitEquippedOutfit`, so its read of the live slots sees the turn's final state; `findEntries` in the child answers from the snapshot.

A character's carried Inventory gets it the same way: a buffered `chats.setEquippedInventory` records the ids it leaves for one `chatId:characterId`, and a buffered `chats.removeEquippedInventoryId` (an `inventory_give` or `inventory_archive`) records an id struck from that character in one chat, each with a sequence number so a removal only strikes sets written before it. `chats.findById` and `chats.getEquippedInventory` answer through the overlay, so a custom tool's two `inventory` effects in one run see each other.

Database-backed documents get a narrower overlay: a buffered `docMountFileLinks.linkDocumentContent` records the content it writes and a buffered `deleteWithGC` the link it removes, and `docMountDocuments.findManyByMountPointsInFolder` answers through them (rewritten files carry their new content; created files are added when they fall in the folder, depth and extension asked for; deleted links drop out). That is what lets an Inventory pool loaded later in a job see an instance the job just picked up or created. Other document reads (`findByMountPointAndPath`, search) still read the snapshot.

Document Mode's open documents get it too (#417). Every buffered `chatDocuments` write — `openDocument`, `create`, `closeDocumentById`, `closeDocument`, `update`, `delete`, `deleteByChatId`, `renameFilePath` — is recorded for its chat, and `findOpenForChat`, `findActiveForChat` and `findByChatId` answer for a chat the job has touched from the snapshot's rows with those writes replayed over them in order, an open matching a row the way `openDocument` does (path, scope, store). Two opens of one document in a turn show one open document, and a close after an open in the same turn leaves nothing open, so `doc_close_document` puts the chat back in normal mode. A fresh open has no row id the parent will share (the parent mints its own when it replays the open), so the overlay gives it one of its own; a close, a delete or an `isActive: false` update naming that id withdraws the buffered opens behind it and the close itself, rather than buffering a write that could not find its row. A document opened and closed within one turn therefore leaves no history row; a row already in the table is closed by its real id and kept. Other chats' reads go to the snapshot.

Memory rows get it too (bug 209). The gate decides each candidate from the rows it reads, so a second candidate in one extraction job must see the first's work. Every buffered `memories` write — `create`, `update`/`updateForCharacter` patches, `incrementReinforcement` deltas, `updateTierBulk`, and the deletes — is recorded in a per-job overlay keyed by memory id. `findById`, `findByIdForCharacter`, `findByIds` and `findByCharacterAndSourceMessageIds` answer through it in full (including rows this job created, so they do not warn); every other `memories` read has the rows it returns patched but cannot gain a buffered create, so it still warns. Without it, two near-identical candidates inserted two rows, and two band links or two reinforcements built absolute `relatedMemoryIds` / `content` patches from one snapshot, so the replay kept only the last. The replay itself is unchanged.

Links and footnotes are no longer written as absolute values at all (bugs 231, 234). `addRelatedMemoryIds` / `removeRelatedMemoryIds` (one row), `removeRelatedMemoryIdsEverywhere` (every row, whichever holder, naming a deleted id — the delete chokepoints' scrub) and `appendReinforcementFootnotes` are deltas the parent applies against the live row inside one SQLite transaction, so two *jobs* touching one memory both land, which the per-job overlay alone could not give. The overlay records them as deltas too: one row's added/removed link ids and pending footnotes, and one job-wide set of scrubbed ids that is filtered out of every memories row a later read returns. An absolute `relatedMemoryIds` or `content` patch clears the deltas buffered before it, as it does for `consolidatedFrom`. `appendReinforcementFootnotes` is a write override (its name has no write prefix).

Queued jobs get it too (#647). Each buffered `backgroundJobs.create` records its row, under the id the parent will insert it with, and `backgroundJobs.findAbsorbers` adds the recorded rows that match its type, statuses and payload scope to the stored ones. A deduped enqueue (`enqueueDeduped`, and every other `findAbsorbers` caller) therefore sees a job this job already enqueued: a second enqueue of the same key in one job returns the first's id instead of queueing a duplicate. Other buffered job writes (`createBatch`, `cancel`, `update` and the rest) are not answered, so they still warn.

The proxy logs a runtime warning ("Read after buffered write on same table") when a read hits a table already written this job, deduped per `(jobId, readMethod)`; the log carries the job's type. This is a cheap diagnostic for read-your-writes regressions: it compares method names, not row identity, so it flags suspicion rather than proof. Two things are left out of the match, so the warning keeps meaning "possible bug":

- **Bookkeeping writes no handler reads back** (`SIDE_EFFECT_COUNTER_WRITES`: `connections.incrementUsage`, `chats.addCallUsage`, `chats.addEstimatedCost`, `llmLogs.create`), so a model call made mid-handler does not raise it (#461).
- **Writes an overlay answers for the read** (`OVERLAY_ANSWERED_WRITES`): `backgroundJobs.findAbsorbers` after `backgroundJobs.create` (#647). The memories overlay's in-full reads are skipped the same way (above).

There is no per-read exemption list. A handler whose read does not need its own write reads first instead: `CONVERSATION_RENDER` reads every chunk (`conversationChunks.findByInterchangeIndex`) before it upserts any, and `TITLE_UPDATE` records its token/cost system event (`chats.addMessage`) only after `applyAutoTitle`'s `chats.findById` re-read. Both reads still warn if they ever follow a write of their own. A read that needs the job's own write gets an overlay. `__tests__/unit/lib/background-jobs/child-proxy-read-after-write.test.ts` pins all three, and `handlers/title-update.test.ts` pins the title handler's order.

Whether a method is a read or a write is decided by name: the read/write prefixes and the `METHOD_OVERRIDES` table live in `lib/repositories/method-classification.ts`, shared with the parent's **dry scope** (`lib/repositories/dry-scope.ts`, which discards every write but the LLM log for a storyteller bid). A method with a non-conforming name gets its override there, once, for both.

The grouping key is the *table* a method implies, not the repository object — a repository fronting several tables would otherwise warn on pairs that cannot stale each other. `TABLE_GROUP_RESOLVERS` in `child-repositories-proxy.ts` holds the per-repository resolvers (today: `connections` splits `api_keys` from `connection_profiles`); a repository with no resolver is treated as a single table. **When you add a repository that fronts more than one table, add a resolver entry** — otherwise its every read/write pairing warns.

## Per-database partitioned apply

A single batch can contain writes to three *separate* SQLite databases: the main DB (`quilltap.db`), the dedicated mount-index/doc-store DB, and the llm-logs DB (repo keys `llmLogs` and `logEntries`, listed in `LLM_LOGS_REPO_KEYS`). An autonomous-room turn, for example, buffers its assistant message + run-state (main DB) alongside any `doc_*` tool side-effects (mount-index DB) in one batch. Each database is a distinct `better-sqlite3` connection (`getRawDatabase()`, `getRawMountIndexDatabase()`, `getRawLLMLogsDatabase()`).

The applier (`lib/background-jobs/host/job-dispatcher.ts`, with pure partition logic in `write-partition.ts`) splits the batch by target database — keyed off the repo prefix of each `repoKey.method`; `__finalizeFile` rides with the main partition — and commits **each partition in its own hand-driven `BEGIN IMMEDIATE … COMMIT` on its own connection**. A failure in one database can therefore neither roll back nor leak into another. (Before this, the whole batch ran inside one transaction on the *main* connection while mount-index/llm-logs writes auto-committed statement-by-statement inside that loop, so a doc-store failure rolled back unrelated chat state *and* leaked partial doc-store rows.)

Ordering and failure policy depend on whether the job's main-DB writes are **primary** (`MAIN_PRIMARY_JOB_TYPES` — currently just `AUTONOMOUS_ROOM_TURN`):

- **Idempotent handlers** (everything else): secondary partitions (mount-index, llm-logs) apply *before* main, so a secondary failure prevents the main commit — e.g. an `embeddingStatus.markAsEmbedded` (main) is never committed if the `docMountChunks.updateEmbedding` (mount-index) it pairs with failed. Any partition failure throws → job FAILED → the existing retry path re-runs the (idempotent) handler.
- **Main-primary handlers** (autonomous turns are not idempotent — retrying duplicates the chat turn): the main partition commits *first and authoritatively*. A main failure aborts before any secondary write runs (no leak) and surfaces to the caller (job FAILED → the room reconciles to `paused`). Once main commits, secondary partitions are applied **best-effort**: a genuine doc-store failure is rolled back, logged, and dropped, leaving the committed chat turn intact. (Decision recorded 2026-06-05.)

The whole multi-partition apply is serialized across jobs (an `applyChain` promise), which is also what makes the folder reconcile below race-free.

### Cross-job concurrent folder reconcile

`docMountFolders` rows carry a `(mountPointId, COALESCE(parentId,''), name)` unique index. Two jobs running concurrently in the child both read the readonly DB, neither sees the other's buffered create, and both buffer a `docMountFolders.create` for the same path. The per-job folder memo (`job-folder-cache.ts`) only de-duplicates *within* one job; the second job's create still collides at apply time.

The mount-index partition handles this: a `docMountFolders.create` that hits the unique index is caught (`isUniqueConstraintError`), resolved to the already-committed row via `findByMountPointAndPath`, and the discarded buffered folder id is recorded in a per-partition remap. Subsequent writes in the same batch (child folders' `parentId`, file links' `folderId`) are rewritten through that remap so they point at the surviving row. Because applies are serialized, the conflicting row is fully committed and visible on the connection before this job's transaction begins, and SQLite's default ABORT conflict resolution rolls back only the offending statement (the transaction stays usable).

### The refusal-ledger commit hook

The chat-level danger classifier works the same way. Its handler records telemetry only, with `chats.setDangerClassification(chatId, telemetry, verdict)`; the verdict rides as an unstored third argument. After the refusal-ledger checks, `applyWritesUnsafe` calls `runClassifierSwitchChecks(writes)`: `chatsWithDangerVerdicts` picks each chat the batch classified dangerous, and the parent calls `maybeSwitchAfterClassification(chatId, verdict)` (`lib/services/dangerous-content/classifier-switch.ts`), which re-reads the chat and moves it to Unmoderated only if it is still Moderated. Same guarantees: inside the apply chain, best-effort, skipped when a partition failed. `applyConciergeFlip` refuses any Concierge-initiated move in the child, since its compare-and-set (`chats.setConciergeMode`) would be a buffered write that cannot report whether it landed.

`chats.incrementModerationRefusalCount` is an ordinary buffered write (the `increment` prefix), but the rule it feeds — switch a Monitored chat to Flagged after N stated moderation refusals — must not run in the child: the child cannot read its own buffered increment, and two jobs for the same chat can race. So after every partition commits, `applyWritesUnsafe` calls `runRefusalLedgerChecks(writes)`: `chatsWithRecordedRefusals` picks out each chat the batch incremented (once, with the last refusing provider taken from the increment's optional third argument), and the parent calls `maybeAutoSwitchAfterRefusal(chatId, lastRefusal)` from `lib/services/dangerous-content/refusal-ledger.ts` for each. It runs inside the apply chain, so the flip's own writes cannot land inside another job's open transaction; it is best-effort (the batch is already committed, so a failure is logged and never fails the job); and it does not run when a partition failed. In the child, `recordModerationRefusal` only buffers the increment and returns `{ count: null, switched: false }`; `maybeAutoSwitchAfterRefusal` refuses to run there at all.

Log entries (`logEntries.create`, written by `log_create_entry` and the Pascal `log` effect) are llm-logs-partition writes like any other. Inside a job (an autonomous turn), a `log_create_entry` followed by `log_grep` or `log_read` in the same turn will not see the entry: it lands when the job commits.

## Deferred-file-write pattern

Two handlers (`story-background` and `character-avatar`) write image files to `<dataDir>/files/` *before* the DB write. In a streaming model this would mean: child writes the file, child sends writes batch, parent's transaction fails, file is now an orphan with no DB row referencing it.

The fix is the **deferred-file-write pattern**: the child stages files in `<dataDir>/files/.staging/<jobId>/` and includes a `{ method: '__finalizeFile', args: { stagingPath, finalPath } }` entry in the writes batch. The parent applies it inside the transaction body via `fs.renameSync` (atomic on the same volume). If the transaction throws, the parent cleans up `.staging/<jobId>/`. This narrows the orphan window to "child wrote file, then died before sending job-result" — the same as the pre-refactor worst case, not wider.

## Handler audit

### A cheap-LLM pass lost to a timeout fails the job

Several handlers exist to do one thing: put a short question to the cheap LLM
and record the answer. When that question times out, the answer never arrives,
nothing re-queues it, and the handler used to log a warning and return — which
the dispatcher reads as a clean finish and marks COMPLETED. That is a hole in
the data reported as work done, and it was invisible from every counter the
operator has (bug 107).

Six handlers now call `throwIfLostToTimeout(result, taskType)` from
`lib/memory/cheap-llm-tasks` instead: **scene-state-tracking**,
**title-update**, **context-summary**, **story-background**,
**memory-extraction** and **carina-memory-extraction**. The helper throws a
`CheapLLMTaskLostError` only when `CheapLLMTaskResult.timedOut` is set — a
refusal, an unparseable answer or a rejected key would fail identically on every
retry, so those keep the old log-and-return behaviour.

Throwing is the right lever *because of* the write model above: a handler that
throws in the child has its buffered writes discarded rather than applied
(`handleChildJobResult` only calls `applyWritesAtomically` when `msg.ok`), so
the backed-off retry re-runs the handler from the state this attempt started in.
Three consequences worth knowing before adding a seventh:

- **The retry is atomic, not incremental.** The multi-pass extractors are the
  case that matters: a turn that lost one character's pass and completed the
  others discards the others too. That keeps the re-run duplicate-free, at the
  cost of redoing successful work. It is the right trade when the retry
  succeeds and worse data with better information when it does not.
- **Anything the handler wanted to persist about the failure is lost with it.**
  The extraction debug logs describing the timeout never reach the message,
  because they are child writes. What survives is the server log and the job's
  own `lastError`, which the *parent* writes on `markFailed`.
- **Order matters where a handler writes a cursor on failure.** `title-update`
  advances `lastRenameCheckInterchange` when the cheap call fails, so a
  persistently-broken provider does not re-fire the job every turn. That is
  right for a quota error and wrong for a pass that never ran, which is why the
  throw sits *before* the cursor write.

| Handler | Read-your-writes? | Idempotent under retry? | External side effects | Expected RPC writes |
|---------|-------------------|-------------------------|-----------------------|---------------------|
| memory-extraction (`pass: 'turn'`) | No | Yes (admission is keyed per job attempt, so a retried job never counts twice) | One extraction context per job (`buildExtractionContext`); cheap-LLM calls of the `self-turn` and `other-turn` passes (before-batch) | Admission over host-RPC (`admitMemory`, writes land in the parent at once), `countRecentAdmissions` host-RPC (rate limit), `chats.updateMessage` (debug lines), `createMemoryExtractionEvent` |
| carina-memory-extraction | No | Yes (admission keyed per job attempt; SELF-only from the answer's one-slice transcript, provenance `carina`) | Cheap-LLM `self-turn` call (before-batch) | Admission over host-RPC (`admitMemory`), `chats.updateMessage`, `createMemoryExtractionEvent` |
| context-summary | No | Yes (deterministic summary) | LLM call (before-batch); the `episode-fold` and `other-fold` passes on one extraction context, each read past its own cursor in slices of at most 60 eligible messages | `chats.update` (summary), `memoryExtractionCursors.setCursor` (advanced per slice read), admission over host-RPC, `createContextSummaryEvent`, enqueue danger classification |
| memory-regenerate-chat | No | Yes (idempotent re-run) | Memory retirement before-batch (`retireChatMemories`) | `memoryExtractionCursors.clearForChat`, enqueue one turn job per `listExtractionTurns` entry plus `other-fold` / `episode-fold` catch-ups |
| memory-regenerate-all | No | Yes (dedup snapshot prevents duplicates) | None | `enqueueMemoryRegenerateChat` |
| embedding-generate | No | Yes (hash-keyed) | LLM embedding call (before-batch) | `memories.updateForCharacter`, `embeddingStatus.markAsEmbedded`, `embeddingStatus.markAsFailed`, `vectorRepo.addEntry`, `vectorRepo.updateEntryEmbedding`, `vectorRepo.saveMeta` |
| embedding-refit | No | Yes (deterministic refit) | TF-IDF corpus fitting | `tfidfVocabularies.upsertByProfileId`, enqueue reindex-all |
| embedding-reindex | No | Yes (idempotent) | Help-doc sync | `backgroundJobs.deleteByTypesAndStatuses`, `embeddingStatus.markAllPendingByProfileId`, `backgroundJobs.createBatch`, `helpDocs.clearAllEmbeddings`, `vectorStoreManager.deleteStore` |
| embedding-reapply-profile | No | Yes (pure rewrite; a vector already at the target is left alone) | None in the child. The parent takes a `VACUUM INTO` backup of each database, rewrites the vectors a page per transaction and vacuums | None buffered: the handler reads the profile and asks the parent over host-RPC (`reapplyEmbeddingProfile` → `runEmbeddingProfileReapply`, `lib/embedding/reapply-profile.ts`). The parent drops its memory-index and mount-chunk caches; the child drops its own when the call returns (#430) |
| title-update | No | Yes (deterministic) | LLM call (before-batch) | `chats.update`, enqueue story-background |
| llm-log-cleanup | No | Yes (delete-by-date) | None | `llmLogs.cleanupOldLogs`, `logEntries.cleanupOldEntries` |
| **story-background** | No | **Requires deferred-file-write** | LLM appearance + prompt + image generation; file upload (before-batch) | `files.create`, `chats.update`, `projects.update`, `__finalizeFile` |
| chat-danger-classification | No | Yes (sticky classification) | LLM call (before-batch) | `createSystemEvent`, `chats.update`, enqueue concierge announcement |
| scene-state-tracking | No | Yes (deterministic derivation) | LLM call (before-batch) | `createSystemEvent`, `chats.update` |
| **character-avatar** | No | **Requires deferred-file-write** | Danger classification LLM, image generation, file upload (before-batch) | `files.create`, `chats.update`, `characters.update`, `__finalizeFile` |
| character-headshoulders-backfill | No | Yes (idempotent overwrite; skips if already set) | Cheap-LLM `generateField` (before-batch) | `characters.update` (→ `linkDocumentContent` ×2 via `writeDatabaseDocument` — text docs only, no deferred file) |
| conversation-render | No | Yes (deterministic upsert) | None | `chats.update`, `conversationChunks.upsert`, enqueue embedding-generate |
| wardrobe-announcement | No | Yes (deterministic) | None | `postOutfitChangeWhisper` (notify) |
| **autonomous-room-turn** | No | **No — main-primary** (each turn is a distinct chat turn; retry would duplicate it). The sole `MAIN_PRIMARY_JOB_TYPES` member; commits main first/authoritatively, secondaries best-effort. | LLM turn via the ordinary Salon path (`handleSendMessage`, `continueMode`); enqueues memory extraction; stale-run guard (`payload.runId !== chat.currentRunId` → clean exit) | assistant message + run-state writes (`chats.update*`), context-summary side-effects, self-re-enqueue of the next `AUTONOMOUS_ROOM_TURN`; `doc_*` tool writes (mount-index partition) when a character uses document tools mid-turn |
| autonomous-run-start | No | Yes (run-start contract is single-sourced; rolls the row back on enqueue failure) | Posts the "run begun" banner | Flips `currentRunId`/run-state to `running` and enqueues the first turn. **Scheduled path routes the whole run-start through host-RPC** (`startScheduledAutonomousRun`) so `currentRunId` commits on the parent's RW connection *before* the turn job is claimable — otherwise the turn handler's stale-run guard reads the previous run id and self-aborts, wedging the room. Manual/API path runs synchronously on the parent and is race-free by construction. |
| autonomous-room-schedule-tick | No | Yes (advances `scheduleNextRunAt`; freshness-window + 60s wedge-grace self-heal) | None | For each due room: `startScheduledAutonomousRun` (via the bridge above) + `chats.update` to advance the cron anchor; skips stale slots |
| autonomous-room-announce | No | Yes (deterministic banners; shared run-start patch helper) | None | `runStartPatch` spread into callers' `chats.update`; lifecycle system-event writes (start/end/paused/halfway/nearing-end/grace) |
| regenerate-conversation-summaries | No | Yes (bridge replaces each conversation's prior file by frontmatter UUID; best-effort per chat) | None | `writeConversationSummaryToVaults` per summarized chat — short-circuits to the parent via host-RPC inside the forked child (like the other vault bridges) |
| memory-maintenance | No (the run reads the corpus once and keeps an in-memory view in step with each phase's plan) | Yes (one job per character; every phase re-plans from committed state; a lost consolidation cluster is retried next run; members go cold only in the same batch as their digest) | Consolidation LLM call per cluster + digest embeddings (before-batch); 7-minute time budget. The near-duplicate fold commits in the parent over host-RPC (`foldNearDuplicates`, under admission's per-character lock), and so do consolidation's writes (`applyConsolidation`, one cluster per lock: the parent re-reads the cluster's rows and writes counts, members and links as deltas, skipping a cluster whose rows changed since the read — refactor 4.13, A9) | Buffered: `memories.updateTierBulk` (cap demotions → cold), the retention sweep's `retireMemories` writes (vectors and tiers through `memoryIndex`). Hands its summary back with `setJobResult`; the dispatcher records it in the parent's maintenance ledger after commit. The `Commonplace/<Subject>.md` vault mirror is **not** written from the child: the commit hook (`mirrorCommonplaceAfterCommit`, `lib/memory/commonplace-mirror.ts`) writes it from the committed digests once the batch lands, so a failed batch leaves the vault untouched (bug 208) |
| memory-extraction (`pass: 'other-fold'` / `'episode-fold'`) | No | Yes (window is the chat's messages past that pass's cursor — `episode-fold` only through the last `summaryAnchorMessageIds` entry; read in slices of 60 eligible messages, at most 4 per job, the cursor advanced per slice; a timed-out slice fails the job for retry; a job with slices left enqueues its successor with `cursor: <advanced-to>`) | Cheap-LLM call per observer (`other-fold`) or per slice (`episode-fold`) (before-batch) | Admission over host-RPC, fragment links (`linkBothWays`, episode), `memoryExtractionCursors.setCursor` |

## Method-name overrides

`classifyRepositoryMethod` (`lib/repositories/method-classification.ts`) decides by the `METHOD_OVERRIDES` table first, then by prefix. A method whose name starts with a read prefix (`READ_PREFIXES`: `find`, `get`, `list`, `count`, `search`, `has`, `exists`, `is`, `fetch`, `query`, `load`, `read`) is a read; one that starts with a write prefix (`WRITE_PREFIXES`: `create`, `update`, `delete`, `upsert`, `bulk`, `set`, `mark`, `reset`, `cleanup`, `clear`, `increment`, `decrement`, `add`, `remove`, `cancel`, `touch`, `save`) is a write. The prefix must be the whole name or be followed by a capital letter. Anything else classifies as unknown, and an unknown method throws in the child ("is not classified for child execution"). `METHOD_OVERRIDES` names, as `<repoKey>.<method>`:

**Read overrides**: `projects.canCharacterParticipate` (the project roster gate, which doc tools and `search_scriptorium` ask inside an autonomous room that belongs to a project), `docMountFileLinks.scanForResearch` (the research kit's document scan, reached by `find_documents` / `list_documents` from a tool loop inside a job).

**Write overrides**:
- Document Mode's open-document rows: `chatDocuments.openDocument`, `closeDocumentById`, `closeDocument`, `renameFilePath`. Each reads the chat's rows and then writes one, so it is buffered whole and replayed by the parent. `doc_open_document` discards the return; a later `findOpenForChat` / `findByChatId` in the same job answers through the open-document overlay (see [Batched writes and read-your-writes](#batched-writes-and-read-your-writes), #417).
- `storytellerRounds.recordBid`, `connections.recordApiKeyUsage`: parent-only in practice, classified so neither can be taken for a read.
- `memories.appendReinforcementFootnotes` (a footnote delta applied against the live row at commit, bug 231).
- `chats.announceTranscriptChange` (the transcript counter's bump and its realtime hint).
- `wardrobeWear.commitEquippedOutfit` (the equip chokepoint, buffered whole so the parent diffs the new slots against the *true* prior state and credits wears there; a child-side diff would read a stale snapshot and double-count; callers discard the return) and `wardrobeWear.foldWearerIntoUnattributed` (character-delete cleanup).
- `wardrobeHistory.settle` (the one runtime writer of `chat_wardrobe_history`; buffered whole so the parent reads the live slots after the turn's commits; callers discard the return).
- `avatarTimeline.record` (the one runtime writer of `chat_avatar_timeline`; buffered whole so its "first row for this pair?" check reads the real table).
- `chats.setCharacterAvatar` (the avatar job's binding of one character's `characterAvatars` entry; buffered whole so the parent merges that one key into the live map, and two avatar jobs for one chat cannot drop each other's entry the way a whole-map `update` from each job's snapshot did).
- `helpDocChunks.replaceForDoc` (its return, a row count, is the synthetic `undefined`).
- `docMountPoints.refreshStats`, `docMountPoints.renameStores` (the one rename door; not reached from a job today).
- `docMountFileLinks.linkDocumentContent` / `linkBlobContent` (the database-store content writers reached by `doc_write_file` / `doc_copy_file` during an autonomous turn; their in-child callers discard the return, so the buffered write applies cleanly on the parent. Nothing chunks a document in the child; once the batch has committed the parent's `rechunkDocumentsAfterCommit` builds the chunks of every document a `linkDocumentContent` write named, queues their embeddings and refreshes the store's stats) and `docMountFileLinks.moveLink` (the one way a link changes location, reached by `doc_move_file` through `file-ops`' `updateLinkLocation`; the parent runs the link and chunk updates in one transaction; the caller discards the return).

An override never restates the prefix rule: the guard test below fails on one that does, and on a stale entry.

**The classification guard.** `__tests__/unit/lib/repositories/method-classification-guard.test.ts` walks every repository the container hands out, own and inherited methods alike, and fails on any public method that classifies as unknown unless it is listed in the test's `PARENT_ONLY_METHODS` (or `PARENT_ONLY_ON_EVERY_REPOSITORY`) with a one-line reason. It also fails on a stale entry in either list or in `METHOD_OVERRIDES`, and checks that a buffered `create*` takes its options second (bar a listed few), the shape `syntheticWriteResult` relies on. A new repository method with a verb outside the prefixes (`can…`, `open…`, `record…`) needs an override or a parent-only entry before the suite passes.

**Child-unsupported (tailored throw, NOT a buffered write)**: `linkFilesystemFile` (doc-mount file links). It find-or-creates a file + link row and returns ids that its in-child callers (`scanner.processMountFile`, `reindexSingleFile`'s filesystem branch — reached only via `doc_copy`/`doc_move` to a *filesystem* mount and the fire-and-forget post-edit reindex) immediately consume to insert chunk rows. A buffered write can't supply the parent-generated link id, so the chunks would dangle and the link's `chunkCount` would lie. It is listed in `CHILD_UNSUPPORTED_METHODS` so the proxy throws a tailored message instead of inviting a naive `'write'` override; the throw is always caught by those best-effort callers (file written, left unindexed). Making the filesystem-mount reindex work in the child would require host-RPC (run the link + chunk inserts on the parent so the real id is returned), the same pattern `FileStorageManager.uploadFile` already uses — this remains a follow-up.

The analogous image-bridge writers `writeCharacterAvatarToVault` / `writeLanternBackgroundToMountStore` consumed `linkBlobContent`'s `blobId`/`linkId` on their project-less vault paths and had the same root cause. **These are now fixed via host-RPC** (4.7-dev): each bridge short-circuits to `callHost('writeCharacterAvatarToVault' | 'writeLanternBackgroundToMountStore', input)` in the job child (`isJobChild()`), so the whole write (including the sha-deduped blob/link inserts and the server-computed `storageKey`) runs on the parent's RW connection and the real ids come back synchronously. Because the short-circuit lives **inside the bridge** rather than at the call sites, every in-child caller is covered — not just the `character-avatar`/`story-background` handlers but also the `generate_image` tool handler when a character invokes it during an autonomous turn. Parent-side callers (startup seed, HTTP routes) skip the short-circuit because `QUILLTAP_JOB_CHILD` is unset there, so there is no re-dispatch loop. See `host/host-rpc-dispatcher.ts`. From refactor 4.17 Phase 7 these bridges (and `uploadFile`, `writeWardrobeItemImage`) also take the link's `meta` and `subjects` (`LinkMetaWrite`): they cross with the host-RPC call as plain JSON and the parent writes them beside the new link right after `storeMountFile` returns (`writeLinkMeta`, `lib/file-storage/link-meta-write.ts`), so a picture's provenance is never a buffered write and never rides an autonomous turn's best-effort mount-index partition. `writeLinkMeta` throws in the child. Later additions (`docMountLinkMeta.addSubject` for the message a picture is posted in, `addTag`) are ordinary buffered writes.

`doc_write_blob` takes the same road (#427). Its handler runs every gate in whichever process the tool was called in, then hands the bytes to `writeDocToolBlob` (`lib/file-storage/doc-tool-blob-bridge.ts`), which short-circuits to `callHost('writeDocToolBlob', input)` in the child. The reason here is the ingest pipeline rather than an id: `storeMountFile` transcodes, extracts a PDF's or DOCX's text, chunks it and fires the store's event, all on real rows, and the tool reports the path, size and sha256 of what was stored. The write commits at once and is not undone if the turn's batch later fails; a document write buffered earlier in the same turn lands after it, at commit. The dispatcher turns the structured-cloned bytes back into a `Buffer` before calling the bridge.

**Service-level methods** (called directly on child, not routed through the repository proxy): `requestEmbeddingProfileReapply` (asks the parent over host-RPC; `reapplyEmbeddingProfile` itself throws in the child), `enqueue*`, `post*Notification`, `post*Whisper`, `createSystemEvent`, `createContextSummaryEvent`, `createMemoryExtractionEvent`. Enqueue helpers append a `backgroundJobs.create` write to the batch; system-event helpers append the corresponding events table write.

**Built-in RPC methods** (provided by the parent applier, not by any repository): `__finalizeFile` (deferred-file-write rename + cleanup-on-rollback).

## Process shutdown

The child is one of the drains the process lifecycle (`lib/process-lifecycle.ts`) waits for before the databases close. On SIGTERM or SIGINT the parent's `drainJobChildForShutdown` (`host/processor-host.ts`) stops the claim loop, sends `shutdown`, and waits for the child's `close` event (process exited and IPC channel closed, so every `job-result` it sent has been read), killing it with SIGTERM after `CHILD_DRAIN_TIMEOUT_MS` (4 s). It then waits for the parent-side work those messages started (applying each job's writes, answering host-RPCs, abandoning jobs) and for the post-commit hooks those applies started (`settlePostCommitWork`: the Commonplace mirror, the maintenance ledger and watermark) before it resolves. Only then — or when the lifecycle's 5-second drain window runs out — does the teardown close the three databases and release the instance lock (#411). The child ignores SIGINT, which a terminal's Ctrl-C sends to the whole process group, so its jobs are drained through the parent rather than cut off; it still exits on SIGTERM and when the IPC channel closes.

Stop Queue (`stopProcessor`, `POST /api/v1/system/tools?action=tasks-queue-stop`) drains the child the same way — `shutdown`, wait for `close`, SIGTERM after `CHILD_DRAIN_TIMEOUT_MS` — and then hands back what did not finish through `abandonInFlightJobs`. A stop lasts until the processor is started again (`ensureProcessorRunning`, which Start Queue and every enqueue call; a start asked for mid-drain happens once the drain ends): its exit neither respawns the child nor counts against the crash budget. A child that outlives the SIGTERM is killed with SIGKILL after a further second, so a stop that has resolved means the child has gone.

Locking the instance (`POST /api/v1/system/unlock?action=lock`) calls `suspendProcessor` before it suspends the databases. The child has its own handles on all three databases and its own copy of the key, so it must be gone before the instance counts as locked. `suspendProcessor` is a stop that also waits for the parent-side work (`settleParentWork`: applying results, post-commit hooks), which needs the databases open, and that holds: while suspended, `ensureProcessorRunning` forks nothing, whoever calls it. `resumeProcessor`, called by the unlock once the databases are open again, ends the hold and starts the processor; it does nothing when the processor was never suspended.

## Crash and restart policy

Any child exit that is neither a process shutdown nor a requested stop is a crash. The parent stops the claim loop and, once the child's IPC channel has closed (so a result it sent just before dying is applied, not lost), hands every job the dead child was running to `abandonInFlightJobs` (`host/job-dispatcher.ts`): each is failed through `backgroundJobs.markFailed` on its claimed attempt — the same path as a failed `job-result`, so attempts and backoff count alike — and its claim slot is freed. On a non-zero exit (or a signal) the parent backs off 5 seconds and respawns, restarting the dispatcher. The cap is 5 restarts in 60 seconds; past that, the parent leaves the child dead and surfaces the failure via `getProcessorStatus().childCrashed = true`. Operators see this in `/api/v1/system/jobs`. `resetOrphanedJobs` (every PROCESSING row → DEAD) runs only on the dispatcher's first start in a process, for rows a previous process left behind.

The child itself exits only on an error the server would not survive either: its `uncaughtException` / `unhandledRejection` handlers (`child/crash-containment.ts`) log and carry on for what `isRecoverableUncaughtException` / `isRecoverableUnhandledRejection` (`lib/process-lifecycle.ts`) call recoverable — undici socket errors, `TypeError: terminated`, client aborts, `JSON.parse` of a truncated chunk — and exit 1 for anything else.

## Dev hot-reload

The Next.js dev server reloads the module graph; if the host module re-evaluates, it could try to spawn a second child. The host caches its `ChildProcess` reference on `globalThis` (the same trick used by the dev-only repository singleton) so a single child survives module reloads.

## Cache invalidation flow

Both parent and child build their own per-character memory-index caches (`memoryIndex`, `lib/memory/index-store/`, loading `id, embedding, tier` from `memories`) and mount-chunk caches lazily. In the child, `memoryIndex` writes buffer like any repository write and update the child's own cache in place, so a job sees its own vectors. After the parent applies a batch whose writes change a character's vectors, tiers or rows (`VECTOR_STORE_WRITE_SHAPES`, `lib/background-jobs/host/vector-store-invalidation.ts`), it calls `memoryIndex.reload(X)` locally and posts `{ type: 'invalidate', target: 'vectorStore', key: characterId }` to the child, whose handler drops its copy. Stale reads on the child are bounded to the IPC round-trip (~ms).

The mount-chunk cache (`lib/mount-index/mount-chunk-cache.ts`) has one door, `invalidateMountPoint(mountPointId)` (and `invalidateAll()` for every store). The repository methods that change a store's chunks call it themselves, in whichever process they run; it drops the entry locally and then tells the one registered listener. In the parent that listener is `forwardMountInvalidationToChild`, which `startDispatcher` (`lib/background-jobs/host/job-dispatcher.ts`) registers with `setMountChunkInvalidationListener`; it posts `{ type: 'invalidate', target: 'mountPoint', key }` to the child, where `key` is a mount point id or `'*'` (`ALL_MOUNT_POINTS`) for every store. The child's `handleInvalidate` (`lib/background-jobs/child/child-entry.ts`) calls `invalidateMountPoint` or `invalidateAll` there; no listener is registered in the child, so the drop stops. `dispatchInvalidations` does not handle the mount-chunk cache. While a write partition's `BEGIN IMMEDIATE … COMMIT` is open, forwards are held (`holdMountInvalidations`) and sent once the transaction has committed or rolled back: told earlier, the child would reload through its own connection and cache the rows it was asked to forget. The cache state is a `processSingleton`, so an invalidation made through one bundle's copy of the module reaches the cache every bundle reads.

### Realtime hints ride the same moment

`dispatchInvalidations` also publishes realtime invalidation hints to every connected browser tab —
`topicsForWriteBatch(writes)` maps each buffered write's repository namespace to a topic (+ id) and
calls `publishRealtime`. Separate concern from the caches above (that one is about *this process's*
in-memory state, this one about every tab's query cache), same moment: the writes have committed and
are readable.

The child never publishes. `publishRealtime` is a no-op in the job child (`isJobChild()`), so shared modules
that run on both sides — `queue-service`, `activity-registry` — need no guard of their own. A handler's
changes reach the socket through the parent: the write batch here, `topicsForCompletedJob(job.type,
job.payload)` on `markCompleted`, and `applyChildActivityDelta` for the mirrored activity spans.
