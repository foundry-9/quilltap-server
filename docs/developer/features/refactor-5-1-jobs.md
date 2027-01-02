# Refactor 5.1: Jobs — where they run and how they commit

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the 5.1 backend refactor set, as S4: the [index](refactor-5-1.md) lists the set and the [runbook](refactor-5-1-runbook.md) gives the order. Autonomous-room turns, history sweeps and item pictures move to the server process, and the job child stops writing documents and memories. Every job type gets one definition. A job's completion, its writes and the jobs it queues commit together or not at all.

Line counts were measured on HEAD and will drift. Find each site by file and symbol before editing.

## 1. The problem

A job runs in a forked child that can only read the databases. Its repository writes are buffered and sent to the server process (the parent) when the handler returns. That suits a job that reads, thinks and then writes. It does not suit three other shapes that have grown up on it.

**A turn is not that shape.** An autonomous room's turn reads, decides, writes and reads again, in tool code written for the server, where a write has landed when the call returns. Each pair of tools (delete then write, move then create, open then close) needs one simulation in the child so the job sees its own writes, and a second set of rules in the parent to work out what a list of repository calls meant.

| Measure | 5.0.0 | HEAD | How counted |
|---|---|---|---|
| `lib/background-jobs/host/job-dispatcher.ts` | 1,284 lines | 2,669 | `git show 5.0.0:<file> \| wc -l`, `wc -l` |
| `lib/background-jobs/child/child-repositories-proxy.ts` | 1,643 | 2,068 | same |
| Commits touching either since 5.0.0 | | 20 | `git log --oneline --no-merges 5.0.0..HEAD -- <both>` |
| Parent rules that replay document calls | | about 1,370 lines | by symbol: `DOCUMENT_CONTENT_WRITE` to `reportRefusedDocumentWrites`, and `applySecondaryBestEffort` to `applyFolderCreateIdempotent` |
| Child overlays only a turn or a sweep needs | | about 990 lines | by symbol: `equippedOutfitKey` to `applyWholeObjectOverlay`, and `ChatDocumentOpenData` to `overlaidChatDocumentsByPath` |
| Host-RPC methods (calls the child makes to the parent at once) | | 23 | the cases of `runMethod` in `host-rpc-dispatcher.ts` |
| Lines that ask `isJobChild()` or `isJobChildWithParent()` | | 107 in 63 files | grep over `lib` and `server`, tests left out |

Issues with this one cause: #869 #967 #1005 #1007 #1045 #1072 #1090 #1100 #1101 #1106 #1108 #1110 #1111 #1114 #1115 #1116 #1117 #1119 #1120 #1121 #1123 #1136 #1159 #1163. The fixes that held stopped buffering: admission, the fold cursors, the album save and the index of folder-backed stores all moved to the parent. What still buffers still breaks. Two of the bugs in §4 lose a file, and neither has been filed.

**The commit does not ask whether the job still owns its row.** `handleChildJobResult` applies the writes first and marks the row complete afterwards, ignoring the answer. A result for a row that was deleted, handed back or restored over is applied all the same. Nothing stops jobs around a replace restore or Delete All Data, though `suspendProcessor` exists for the lock.

**Three effects are mixed up on failure.** Buffered writes are dropped, host calls and disk writes are kept. So a failed attempt loses the record of the model calls it paid for, and a mark written just before `throw` never lands.

**The queue's rules are spread out and decided in the wrong process.**

- A job type is described in about ten places: `BackgroundJobTypeEnum`, `handlers/index.ts`, `JOB_TYPE_LANE`, `JOB_TYPE_ACTIVITY`, `typeNames` in `tasks-queue.ts`, `MAIN_PRIMARY_JOB_TYPES`, `JOBS_INVALIDATING_FROZEN_ARCHIVE`, `topicsForCompletedJob`, `HOLD_REASON_BY_TYPE`, and its enqueue function.
- A duplicate is looked for in the child against a snapshot and created in the parent later. #647, #901, #1009 and #1010 are repairs of that.
- Nothing keeps two jobs of one subject apart, so the last to finish wins, not the last to be asked. Three handlers built their own guard: `turnExtractionWaitUntil`, `findOtherRunningMaintenance`, and the elder-sibling check in `autonomous-room-turn.ts`.
- Job status lists are written by hand in 27 array literals and one raw SQL string (grep over `lib` and `server`, tests and the embedding status enum left out). FAILED means "waiting for its retry", and about half the lists forget it.

**Memories commit at once; the note of what was read commits later.** A model call sits between the two (`reviewStaleness`), so a stop in that gap reads a turn twice. #956, #1113, #1119, #1122, #1123, #1125, #1127 and #1130 each moved one mark. "Could not embed" is an ordinary answer, so an embedding outage loses every memory formed while it lasts.

## 2. Goal

- `AUTONOMOUS_ROOM_TURN`, `HISTORY_SWEEP` and `WARDROBE_ITEM_IMAGE_GENERATION` run in the server process. The queue row still schedules them. A total record says where each type runs.
- The child writes no document, folder, open document, outfit, inventory or memory. A call that tries throws.
- One `JobDefinition` per type. A new type or a new payload field that is not described does not compile.
- Completion is the first statement of the apply transaction. No claim, no writes.
- Whether a request is a duplicate is decided in the parent, at commit, against live rows.
- Two jobs of one subject never run side by side.
- A model call that was made is logged and counted whatever became of the job.
- A window of chat is read, remembered and marked as read in one commit.
- A replace restore and Delete All Data run with no job running.

## 3. Non-goals

- The synchronous transaction door and moving `applyPartition` onto it (S3.P10, S3.P18), and the turn on the connection that keeps a claim out of another job's transaction (S3.P1). This spec changes what happens inside the partition and in which order.
- Strict reads: S1. This spec uses strict reads where a decision needs one.
- `updateIf`, deltas for JSON columns and the modes of a store write: S2. S2.P8, P9, P11 and P21 change the methods whose overlays S4.P20 deletes, and run after it. Run-state writes conditional on the run id, the daily-cap pause and a Pause overwritten at the end of a turn: S7, which also owns what happens to a room that is changed while a turn runs, and stopping a run before its chat is deleted.
- Fault-by-fault document rules, one act per document verb: S10. Store leases: S9.
- The exclusive maintenance scope and the safety copy around a restore: S11. It builds on §5.5 (S11.P22).
- Counting a room's limits from the accounting door, not the LLM log (S12.P8), and the abort signal inside provider SDKs: S12.
- Yielding row walkers, narrow reads and the digest scan: S13. The event-loop monitor is S13.P13's, and lands before the server runner uses it.
- Which chunks without a vector are queued again at start-up: S9.P6. It asks this spec's `embeddingFailureKind`.
- The CLI's copies of job rules: S16. The general fence on what the child may load: S17; this spec adds the narrow one of §5.9.
- Removing the child. Memory maintenance, extraction, embedding, refit, reindex, rendering, titles, scene state, danger checks, summaries, log clean-up, backdrops and avatars stay in it.
- An outbox for post-commit effects. After this spec those left are in-memory caches, realtime hints, the Commonplace mirror and the Concierge's switch; P6 gives the last one a second chance.
- A schema change. This spec has no migration and adds no table (§8, settled 4).

## 4. Known state

**Checked in the code on HEAD:**

- With the three handlers left out, the child's import graph reaches no file under `lib/tools/handlers/` and not the message orchestrator. It still reaches nine files of `lib/documents/core/` through `lib/image-gen/aesthetic.ts`, which imports the barrel to read a file. (Import graph from `child-entry.ts`, static and lazy edges, with `__tests__/helpers/import-graph.ts`: 1,416 modules today, 998 without the three.)
- `__finalizeFile` has a reader in `job-dispatcher.ts` and `write-partition.ts` and no writer anywhere.
- `suspendProcessor` has one caller, the lock. It lets jobs finish for four seconds, kills the child, hands back what is left and waits for the applies.
- `openTurnStream` runs every Salon turn under `runWithTurnControl`, so the lock, `stopActiveTurns` and `isRunOpen` will see a room's turn as soon as it runs in the server.
- An enqueue wakes the claim loop inside the caller's own async context (`enqueueJob` → `ensureProcessorRunning` → `dispatcherWake` → `pumpClaim`). A job started there would inherit that caller's stop signal, run id and dry scope. The child hid this; the server runner must not.
- `embedding_status` FAILED means "can never be embedded" to `listFailedEntityIds`, which keeps such rows out of the dimension repair. Making a passing failure land as FAILED without changing that reader would stop its repair.

### Items

All are traced by reading unless the last column says otherwise. The Bug issue for each is filed when its test fails.

| Id | Severity | Title | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L056 (#1176) | high | In a room, deleting an uploaded file and writing a new one at its path loses the new one | `lib/file-storage/doc-tool-blob-bridge.ts` `writeDocToolBlob` | traced | P27 |
| L057 (#1177) | high | In a room, moving an uploaded file away and writing another at its old path destroys the original | `lib/tools/handlers/doc-edit/blob-handlers.ts` `blobPathOccupant` | traced | P27 |
| L058 (#1178) | high | A job running during a replace restore or Delete All Data writes its results into the new data | `lib/backup/restore/restore.ts` `restore` | traced | P2 |
| L059 (#1179) | high | A passing embedding outage loses every memory formed while it lasts | `lib/memory/admission/admit.ts` `admitRow`; `extraction/run.ts` `admitDraft` | traced | P3 |
| L060 | medium | In a room, listings and document search miss files the character made or rewrote earlier in the turn | `child-repositories-proxy.ts` `overlayWholeStoreRead` | traced | P17 |
| L061 | medium | A document written in a room's turn is lost when its store is deconverted meanwhile | `job-dispatcher.ts` `applyDocumentWrite` | traced | P17 |
| L062 (#1316) | medium | Model calls made by a failed attempt never reach the LLM log or the usage totals | `child-entry.ts` `runJob` | traced | P7 |
| L063 (#1382) | medium | An older portrait or backdrop job that finishes late replaces the newer picture | `handlers/character-avatar.ts` `bindAvatarToChat`; `handlers/story-background.ts` | traced | P11 |
| L064 (#1377) | medium | Re-extracting a chat's memories twice extracts every turn twice | `handlers/memory-regenerate-chat.ts` | traced | P12 |
| L065 (#1358) | medium | A scene close's memory or an established fact is never retried after an embedding failure | `handlers/established-fact-memories.ts`; `lib/scene-close/pass.ts` `runSceneClosePass` | traced | P4 |
| L066 | medium | A turn is read and counted twice when the app stops during the staleness review | `lib/memory/extraction/run.ts` `admitPass` | traced | P23 |
| L067 (#1383) | medium | Stop then Start during a turn leaves the new run with no turn queued | `handlers/autonomous-room-turn.ts`, the elder-sibling guard | traced | P11 |
| L068 (#1218) | medium | A maintenance request merged into a waiting job is lost, or resets the job, if that job was just started | `queue-service.ts` `enqueueMaintenanceAgainst` | run on a scratch instance: the old payload ran in 7 of 7 tries, and in one the job ran twice | P1 |
| L069 | low | In a room, a fact-sheet edit made with a document tool is not seen by a custom tool run after it | `lib/pascal/side-effects.ts` | traced | P17 |
| L070 | low | A failed read while writes are applied makes a file look deleted, and its move is dropped | `job-dispatcher.ts` `applyPartition`, `refuseLostMove` | traced | P18 |
| L071 (#1219) | low | A character's archive refresh becomes a plain render when one is already waiting | `queue-service.ts` `enqueueConversationRender` | traced | P1 |
| L072 (#1317) | low | A passing embedding failure is never recorded as failed | `handlers/embedding-generate.ts`, four `markAsFailed` then `throw` | traced | P7 |
| L073 (#1365) | low | A late result of a job already handed back is still applied | `job-dispatcher.ts` `handleChildJobResult` | traced; the missing check is certain, the timing unproven | P10 |
| L074 | low | Work requested by a job can be lost when the waiting job it was merged into runs first | `queue-service.ts` `enqueueDeduped` | traced | P13 |
| L075 (#1384) | low | An older scene-state job that finishes late puts the scene back | `handlers/scene-state-tracking.ts` | traced | P11 |
| L076 (#1232) | low | Regenerate all memories leaves jobs that wait for a retry | `server/routes/v1/memories/route.ts` `handleRegenerateAll` | traced | P5 |
| L077 | low | A chat judged dangerous whose switch to Unmoderated fails is never switched | `job-dispatcher.ts` `runClassifierSwitchChecks`; `classifier-switch.ts` | traced | P6 (#1663) |
| L078 (#1378) | low | An extraction running when Regenerate all is pressed can leave memories beside the rebuilt ones | `server/routes/v1/memories/route.ts`; `host-rpc-dispatcher.ts` | traced | P12 |
| L079 (#1385) | low | Maintenance can send a new keystone or a freshly reinforced memory cold | `lib/memory/maintenance/run.ts`, the demote phase | traced | P21 |
| L080 (#1386) | low | Retention can delete a memory promoted back to hot during the run | `lib/memory/maintenance/run.ts`, the retire phase | traced | P21 |
| L081 (#1392) | low | A failed job leaves the child's memory index holding changes that were never saved | `lib/memory/index-store/memory-index.ts` | traced | P22 |
| L082 | low | In one job, a document can be read back as another whose name differs only in an accented letter's case | `child-repositories-proxy.ts` `documentKey` | traced | P17 |

### Further candidates, unverified

| Title | Site | Handled by |
|---|---|---|
| A finishing extraction writes its whole payload over the note that its turn joined another | `queue-service.ts` `recordTurnReadThrough`, `recordTurnPutOff` | P23, which writes one key |
| A job of a type or shape this build does not know is claimed, then cannot be read, so the queue answers as empty and the job is tried until it is dead (handed over by S1 and S3) | `background-jobs.repository.ts` `claimNextJob` | P11 |
| The claim loop does not look again at whether it was stopped after its first wait; with no child it can spend an attempt of every waiting job | `job-dispatcher.ts` `pumpClaim`, `dispatchJob` | P10, landed |
| Pressing Queue memories twice queues every turn twice | `queue-service.ts` `enqueueMemoryExtractionBatch` | P13 |
| A backdrop request with another image profile or cast is absorbed and dropped | `queue-service.ts` `enqueueStoryBackgroundGeneration` | P1 |
| A memory whose vector was refused is still marked embedded | `handlers/embedding-generate.ts` | P22, landed |
| A fold whose re-embed fails keeps the old vector under new text and queues nothing | `lib/memory/admission/apply.ts` `reembedRow` | P23 |

One confirmed fault is close by and belongs to S3 (L054): while an async transaction is open on the shared main connection, another writer can join it and be rolled back with it. S3.P1 takes the dispatcher's own claims and status changes out of its reach with a turn on the connection. S3.P18 ends the cause.

## 5. Design

Layers are those of `architecture/layers.json`. `lib/background-jobs` is orchestration, `lib/memory` is domain, `lib/schemas` and `lib/database` are data.

### 5.1 One definition per type

`lib/background-jobs/definitions/` (orchestration): `types.ts`, one file per family (`chat.ts`, `images.ts`, `memory.ts`, `embedding.ts`, `rooms.ts`, `housekeeping.ts`) and `index.ts`. The payload schemas and the `JobPayloads` type are data, so they go to `lib/schemas/job-payloads.ts`, and the definitions import them. S17.P26's port, which sits below orchestration, can then name them.

```ts
export interface JobDefinition<P extends object> {
  /** Which process runs the handler. */
  runsIn: 'server' | 'child'
  payload: z.ZodType<P>
  lane: LaneRule
  maxAttempts: number
  /** What a waiting job does with a second request; 'neverMerged' says why. */
  merge: MergeRule<P> | { neverMerged: string }
  /** Jobs with the same key never run at once. Null: any number may. */
  serialKey: ((payload: P) => string) | null
  /** How a merge treats each payload field. Total over the payload's keys; only for a type that merges. */
  fields: { [F in keyof Required<P>]: 'key' | 'replaced' | 'note' | { kept: string } }
  /** Its main-database writes stand when a sibling database refuses its own. Until P19. */
  mainPrimary?: true
  hooks?: { afterCommit?: readonly AfterCommitHookName[]; onTerminalFailure?: readonly TerminalFailureHookName[] }
}

export interface MergeRule<P> {
  key(payload: P): string
  scope?: 'chatId' | 'entityId' | 'characterId'
  /** Which jobs may take the request in: one still waiting, or a running one too. */
  absorbs: 'pending' | 'active' | ((payload: P) => 'pending' | 'active')
  /** What the waiting job is to run instead of its own payload; null leaves it as it is. */
  combine?(incoming: P, waiting: P): P | null
  /** The same for a request made from a job's own, older payload (`keepWaitingPayload`). Absent, nothing is taken. */
  combineOlder?(incoming: P, waiting: P): P | null
  /** A newer waiting job of the key covers a failed one, which is then not retried. For every type with a serial key and more than one attempt. */
  coversFailed?: boolean
}

export const JOB_DEFINITIONS: { readonly [T in BackgroundJobType]: JobDefinition<JobPayloads[T]> }
```

- `JobPayloads` is inferred from the schemas. The payload interfaces in `queue-service.ts` go, as the operator jobs' did.
- `lane` is read from `JOB_TYPE_LANE`, which stays in `job-lanes.ts` because that file is client-safe and a browser bundle imports it. So does `JOB_TYPE_ACTIVITY`. Both are already total records.
- `fields` is what would have caught #901 and L071: a field the handler reads from the payload and no rule replaces is visible in the table. `coversFailed` and `combine` replace the `replaces` / `replacement` pair.
- The hooks are names, not functions, looked up in `lib/background-jobs/host/job-dispatcher.ts`, so the table does not import the services they call. `MAIN_PRIMARY_JOB_TYPES`, `JOBS_INVALIDATING_FROZEN_ARCHIVE` and the type test in `reconcileFailedAutonomousTurnIfNeeded` become entries.
- `enqueue(type, payload, options)` in `queue-service.ts` is the one way in. The named `enqueueX` functions stay as thin callers, so no call site changes.
- A payload that does not parse when the job is claimed, or a row of a type this build does not know, is given up with the reason. It is not retried, and the claim goes on to the next row (P11).

**Gate:** the mapped types (a missing type or field does not compile), and `__tests__/unit/background-jobs/job-definitions.test.ts`: `fields` says `key` for exactly the fields that change `merge.key`; every `replaced` field changes `combine`'s answer; every handler is registered for the process its definition names.

### 5.2 Status sets with names

`lib/schemas/job-status-sets.ts` (data, imports types only):

| Name | Statuses | Meaning |
|---|---|---|
| `CLAIMABLE` | PENDING, FAILED | the claimer may take it when it is due |
| `WAITING` | PENDING, FAILED | has not read its inputs, or will read them again |
| `RUNNING` | PROCESSING | |
| `QUEUED_OR_RUNNING` | PENDING, FAILED, PROCESSING | |
| `UNFINISHED` | those three, PAUSED, HELD | |
| `FINISHED` | COMPLETED, DEAD | |

FAILED always has attempts left: `markFailed` and `resetStuckJobs` write DEAD at the last one. So FAILED counts as waiting everywhere.

**Gate:** `__tests__/unit/architecture/job-status-sets.test.ts` fails on an array literal or SQL list holding a job status in `lib/` or `server/` outside this file and the enum. The baseline is the sites P5 leaves for later phases, and it only shrinks.

### 5.3 Claiming, and one subject at a time

`backgroundJobs.claimNextJob(filter: ClaimFilter)`, where `ClaimFilter` has `types`, `busyKeys`, `serialKeyOf(job)`, `payloadFaults(job)` and `coverRuleOf(job)`, made by `claimRules` (`lib/background-jobs/claim-rules.ts`). The dispatcher passes the types whose process has a free slot and the serial keys of the jobs in flight or waiting to be applied. The repository walks the due rows in claim order, a page at a time, takes the first whose key is free, and claims it with one conditional UPDATE. All of it runs under the queue's turn on the connection; it becomes synchronous with S3.P15's forms.

| Type | Serial key |
|---|---|
| `AUTONOMOUS_ROOM_TURN` | the chat |
| `CHARACTER_AVATAR_GENERATION` | the chat and the character |
| `STORY_BACKGROUND_GENERATION`, `SCENE_STATE_TRACKING`, `CHAT_DANGER_CLASSIFICATION`, `CONVERSATION_RENDER`, `TITLE_UPDATE`, `CONTEXT_SUMMARY` | the type and the chat |
| `MEMORY_MAINTENANCE` | the character |
| `HISTORY_SWEEP` | the history |
| `WARDROBE_ITEM_IMAGE_GENERATION` | the item (added by P11) |
| `WARDROBE_OUTFIT_ANNOUNCEMENT` | the chat and the character (added by P11) |
| `MEMORY_EXTRACTION`, a live turn or a reread | the chat and the turn's current opener (P26) |
| the rest | none |

With one job of a subject at a time, the last to be asked is the last to finish. One gap is left: an older job that failed and is retried after a newer one has run. `coversFailed` closes it. Before a job is claimed, the failed jobs of its merge key that are older than the newest waiting one go to DEAD with "A newer request took its place", and the newest takes over what they were to run (`combine`).

The price is that a new portrait waits for the one being drawn. The older one shows for a moment, then the newer.

### 5.4 The commit

```
apply(result):                          one at a time, on the apply queue
  main: take the connection turn (S3.P1), BEGIN IMMEDIATE
    complete the row: id, PROCESSING, this attempt    ← first statement
      no row changed: ROLLBACK, log, apply nothing
    mount index: BEGIN, writes, COMMIT
    LLM logs:    BEGIN, writes, COMMIT
    main writes, then the jobs asked for (§5.7)
  main: COMMIT
```

The main transaction is the outermost, so a failed mount-index write still stops the main commit, as today. If the main writes fail after a sibling has committed, the retry does the sibling's writes again; that is also as today, and every such job can be repeated.

`ClaimLostError` ends an apply with no failure recorded: the row belongs to somebody else. An untracked result needs no special case, because its row cannot be completed.

Every change the dispatcher makes to the queue (claim, fail, hand back, defer) takes S3.P1's turn on the main connection, so a claim cannot fall inside another job's transaction. This spec adds no second queue for that. The claim loop asks `state.running` again after each wait, and does not claim for a process that is not there.

No file is renamed or written in an apply: the staged-file path has no writer and P8 deletes it. The document writes that did real I/O in a replay go with P18 to P20, and the store-backed updates with P18.

The bodies stay async, in S3.P4's door, until S3.P18 makes them synchronous. It keeps this shape: the main unit is outermost, and the mount-index and LLM-logs units run inside it.

**A unit of work begun outside an apply** (by a host call, or by a job in the server) could still nest inside an apply that is waiting on another chain, and be rolled back with it. Until S3.P18 lands, the ones this spec adds (`commitWindow`, the tier writes, `rebuildChatMemories`, the sweep's filing) take the connection turn first. It is the last thing they wait for, after any cursor or admission lock, and no replayed write asks for those locks, so the two cannot wait for each other.

### 5.5 Jobs stopped around a wipe

`lib/background-jobs/suspension.ts`:

```ts
export function withJobsSuspended<T>(reason: 'restore' | 'delete-data', fn: () => Promise<T>): Promise<T>
```

It suspends the processor and the interval schedulers, runs `fn` and resumes both in a `finally`. `suspendProcessor` and `resumeProcessor` take the reason and keep a set of holders, so a lock and a restore cannot release each other. S11.P22's quiesce step is one more holder of the same set, not a second mechanism. A replace restore and Delete All Data run inside it. A restore that adds a second copy (`new-account`) does not need it.

`deleteUserData` also deletes every `background_jobs` row before it deletes anything else. When S11.P12 makes the wipe a table, `background_jobs` is `clear` in it from the start. Waiting jobs name rows that are about to go, and a restore under the same ids would let them run against the restored data. What the restore itself queues afterwards (the reindex) is kept and runs on resume.

### 5.6 What always travels, and the sealed buffer

**Writes that always travel.** One table, `SPECIAL_WRITES` in `lib/repositories/method-classification.ts`, holds two facts for each method in it: `travelsAtOnce` and `mayFailQuietly`. P7 creates the table with the first fact; S1.P13 adds the second, which it needs for the writes that are still in a batch.

| Method | Travels at once (P7) | May fail quietly (S1.P13) |
|---|---|---|
| `llmLogs.create` | yes | no |
| `connections.incrementUsage`, `connections.recordApiKeyUsage` | yes | yes |
| `chats.addCallUsage`, `chats.addEstimatedCost`, `chats.incrementModerationRefusalCount` | yes | yes |
| `embeddingStatus.markAsFailed` | yes | no |
| `memories.updateAccessTimeBulk`, `wardrobeHistory.settle`, `avatarTimeline.record` | no | yes |

The proxy does not buffer a write that travels at once. It sends each to the parent as it is made (`{ type: 'always-write', jobId, write }`), and the parent applies it on the apply queue, under the connection turn. It is outside every batch, so one that fails is logged as an error and undoes nothing. So they survive a throw, a rolled-back batch and a killed child, and they no longer depend on whether the call was awaited. The refusal ledger's check (`maybeAutoSwitchAfterRefusal`) runs where the increment lands, and `runRefusalLedgerChecks` goes.

`embeddingStatus.markAsFailed` is then made in two cases: a failure that will never pass, and the last attempt of one that might. `listFailedEntityIds` becomes `listUnembeddableEntityIds` and answers only rows whose stored `error` is permanent by `embeddingFailureKind` (§5.10). The Settings figure counts both.

**Gate:** `__tests__/unit/background-jobs/always-writes.test.ts` runs a handler that logs, counts, marks and throws, and expects all of it applied. It also fails if a repository method named `mark…Failed` that a handler calls is missing from the table's first column.

**The seal.** `flushPendingWrites` closes the scope. A later `appendWrite` logs an error naming the method and job, and throws when `NODE_ENV` is `test`. Today it is dropped without a word.

### 5.7 Asking for a job

In the parent, `enqueue` decides at once. In the child it buffers one intent, `backgroundJobs.requestJob({ id, type, payload, options })`, and the parent decides as the batch commits: read the live rows, apply the definition's merge rule, then insert, combine or leave. The whole step is one unit of work inside the job's own transaction, on the synchronous forms that S3.P15 gives `backgroundJobs`, so nothing can be claimed or created between the look and the write. The child gets back the id the row will have if one is made. No caller in a handler needs more than that; they log it.

This removes `recordBufferedJobCreate` and `applyCreatedJobsOverlay`, the rule "a buffered compare-and-set counts as done", and `skipDedupCheck`. The five callers that pass it want something the definition can say: a rebuild is `neverMerged` within its own batch, and a reread that follows another is a combine.

**Gate:** `__tests__/unit/architecture/job-enqueue-chokepoint.test.ts`: `backgroundJobs.create`, `createBatch` and `requestJob` are called only from `queue-service.ts`, and `findAbsorbers` only from it and the readers listed.

### 5.8 Running a job in the server

`lib/background-jobs/host/server-runner.ts`:

```ts
export function startServerJob(job: BackgroundJob, queue: ServerJobQueue): void
export function drainServerJobs(purpose: 'shutdown' | 'stop' | 'suspend'): Promise<boolean>
```

`queue` is what the dispatcher does for the runner: it records an end, hands jobs back and is woken for a free slot. The answer of a drain is whether every handler has ended.

- **The same queue.** `dispatchJob` branches on `runsIn`. The jobs in the server are kept in the runner's own state, and the in-flight map holds the child's jobs only. So a child crash (`abandonInFlightJobs`), a code restart (`getInFlightJobIds`) and the child's drain look only at child jobs. The stuck sweep skips both kinds.
- **Its own caps.** `SERVER_JOB_CAPS = { room: 2, other: 1 }`, beside the child's `maxConcurrentJobs`. Room turns have two places to themselves (D5). History sweeps and item pictures share one place. A pool that is full leaves its types out of `ClaimFilter.types`, so neither pool holds up the other, and a server job never takes a child slot.
- **A clean context.** `startServerJob` runs the handler through `runInCleanContext` (`lib/process/clean-context.ts`), an `AsyncLocalStorage.snapshot()` taken as `server/main.ts` loads, so it never inherits the stop signal, run id, dry scope or held hints of whoever happened to enqueue it.
- **Stoppable.** The handler runs under `runStoppable('job:<type>')`. A lock aborts it. A drain waits `CHILD_DRAIN_TIMEOUT_MS`, aborts, waits briefly and hands back what is left through the ordinary failure path, as for the child. A room is left Paused and can be resumed. A handler that runs on keeps its slot and its subject until it ends, and no wipe begins.
- **Effects stand.** There is no batch. What a handler wrote before it failed is written, as in the Salon and as already in a folder-backed store. Completion is a compare-and-set of its own.
- **Measured.** Each server run logs the event-loop delay while it ran (p50, p99, longest) at debug, with `watchEventLoopDelay` from S13.P13's `lib/process/event-loop-delay.ts` (core). The handler runs under `runOperation` with its type as the label, so a held loop names it.

The handler registry splits: `handlers/child-handlers.ts` and `handlers/server-handlers.ts`, each typed as a total record over the types its process runs, so a handler in the wrong one does not compile. `child-entry.ts` imports only the first. The second is given to the runner by `server/main.ts` (`provideServerHandlers`), since the queue's modules are in the child's graph too.

**What changes for a room.**

- The turn reads what it wrote. `chat`'s local copy of the counters, the pinned clock and the comments that explain them go. Token and spend counts include the turn just run, so a run ends on the turn that crosses its limit and not on the one after. S12.P8 then changes where the counts come from.
- A document that somebody changed since the tool read it is an ordinary conflict the character sees and can answer in the same turn. The Librarian's two notes about changes refused or lost after a turn go.
- **Stop** ends the turn at once through `stopActiveTurns` and keeps what was said, as the Salon's Stop does. **Pause**, and taking a character in the room, still let the turn finish, as the help page says.
- `isRunOpen` is true for a room in mid-turn, so the page shows a reply being written and refuses what it refuses in the Salon.

**A sweep in the server.** `runHistorySweep` creates its entry documents, then writes the filing rows, the cursors and `markSwept` in one unit of work on the main database. If that throws, it deletes the documents it made, so a retry does not file the day twice. The standing-facts proposal, which calls a model, stays after it.

### 5.9 What the child refuses

`CHILD_REFUSED_WRITES` in the proxy: every write of `docMountFileLinks`, `docMountDocuments`, `docMountBlobs`, `docMountFolders`, `chatDocuments`, `wardrobeWear` and `wardrobeHistory`, plus `chats.setEquippedInventory` and `chats.removeEquippedInventoryId`; from P25, every write of `memories` and `memoryExtractionCursors`. The call throws `ChildWriteRefusedError`, which names the method and says to give the type `runsIn: 'server'` or to use a host call. `docMountChunks.updateEmbedding` stays allowed: an embedding job writes one vector, conditional on the text.

**Store-backed rows are refused too:** `create`, `update` and `delete` of `characters`, `projects` and `groups`. Such an update writes files, so it can never join a unit of work, and S3.P18 has no entry for one. `characters.setChatAvatarOverride` writes only a column and stays allowed. Two handlers in the child make such an update today. Each becomes a host call:

| Handler | Host call |
|---|---|
| `character-headshoulders-backfill.ts` | `saveHeadAndShouldersPrompt`: makes the update the handler makes now, in the parent. S2.P10, which closes L043, makes it a conditional patch |
| `story-background.ts`, the project's background | `setProjectBackground`: reads the project again and sets the picture only if it still shows the latest chat's |

Both name their job (§5.12), so a job that was cancelled is refused. If the job's own commit fails after the call, its retry makes the call again.

**Gate:** `__tests__/unit/architecture/job-child-imports.test.ts`: the graph from `child-entry.ts`, static and lazy, reaches nothing under `lib/tools/handlers/`, not the message orchestrator, and of `lib/documents/core/` only the read side. The readers that import the barrel (`lib/image-gen/aesthetic.ts` first) import the read module by path.

### 5.10 Memory: one commit for a window

`lib/memory/admission/commit-window.ts` (domain), run in the parent, reached from the child as the host call `commitWindow`:

```ts
export interface WindowCommit {
  chatId: string
  /** The job whose row must still be claimed; null for a fold that runs in the server. */
  claim: { jobId: string; attempts: number } | null
  /** Names the window on the job's own row, so a retry finds it done. */
  windowKey: string
  /** Already embedded, in admission order. */
  candidates: PreparedCandidate[]
  mark: ReadMark | null
  retire?: RetireRule[]
}
export type WindowAnswer =
  | { kind: 'committed'; outcomes: AdmissionOutcome[]; cursorStandsAt: string | null }
  | { kind: 'already-committed' }
  | { kind: 'claim-lost' }
```

Under the chat's cursor lock and each holder's admission lock, in one unit of work on the main database (S3.P10), under the connection turn (§5.4): check the claim; admit each candidate as `admitPrepared` does; retire what the rule names; move the cursor; and add `windowKey` and the messages read to the job's own payload with `json_set`. The rate limit is asked there, per candidate, by the same pure `rateLimitDecision`. An episode's fragment links are written with it. The staleness review runs after it and is lost harmlessly.

- **Everything slow is done first.** `prepareCandidate` embeds. A fold that changes a row's text no longer calls the provider inside the lock: it queues an `EMBEDDING_GENERATE` job in the same transaction, which writes the vector only if the text is still the one it embedded.
- **The index cache** is patched after the commit. On a rollback the holders' caches are dropped.
- **No new table.** The job row is in the same database, so it can carry the durable note. This replaces the in-memory `admissionLedger`, `nextAdmissionKey`, `recordTurnReadThrough`, `advanceFoldCursor` and the placement rules for `advance`.

**Embedding failures have a kind.** `embeddingFailureKind(error): 'permanent' | 'not-set-up' | 'passing'` in `lib/embedding/failure-kind.ts` (domain) takes over `isPermanentEmbeddingError` and is the only judge of it. It takes an error or the message stored in `embedding_status.error`, and counts empty and oversize input as permanent. The jobs here and S9.P6's requeue both ask it. A permanent failure drops the one candidate with a warning, as now. With nothing set up (no profile, no key, a built-in vocabulary not yet fitted), extraction does as it does now. A passing one withholds the whole window, as a lost model call does.

**Demote and retire take a rule, not a verdict.** `demoteUnderCap({ characterId, ids, plannedAt })` and `retireExpired({ characterId, ids, retentionDays, plannedAt })` in `lib/memory/maintenance/apply-tiers.ts` run in the parent under the admission lock, read the rows again and skip any that is no longer demotable or expired, or was reinforced after `plannedAt`. The SQL repeats the condition (`source = 'AUTO' AND keystone = 0 AND tier = 'hot'`).

**Everything else that wrote memories from the child:**

| Writer | Becomes |
|---|---|
| embedding jobs, `memoryIndex.upsert` | host call `storeMemoryVector`; the status row is marked embedded only when the vector landed |
| a reread's `retireTurnMemoriesBeforeReread` | host call; the job retires and reads on, with no follow-up job |
| the scene close's episodes | `retire` in its window |
| `handleMemoryRegenerateChat` | one host call, `rebuildChatMemories`: earlier jobs, wipe, cursors and new jobs in one transaction |

`memoryIndex`'s writers then throw in the child, as its own header promises, and the cache there is read-only.

### 5.11 How a handler ends

```ts
export type JobOutcome =
  | { kind: 'done'; result?: unknown }
  | { kind: 'try-later'; reason: string; notBefore: Date; spendsAttempt: boolean }
  | { kind: 'give-up'; reason: string; keepWrites: boolean }
  | { kind: 'subject-gone'; what: string }
```

- A handler returns an outcome. A throw is a failed attempt, as now.
- `try-later` puts the row back to PENDING, due at `notBefore`; without `spendsAttempt` the claim's attempt is taken back.
- `subject-gone` completes the job with a line in the log. Title, summary, backdrop and avatar jobs of a deleted chat end this way and stop filling the Tasks Queue with failures. The subject is read with the plain finders, which throw since S1.P24 to S1.P27, so a failed read is a failed attempt and never "gone".
- **An embedding outage** is `try-later` without spending an attempt: 5 minutes, doubling to an hour, until the job is 24 hours old. A retry asks the embedding provider first and calls no chat model until it answers.
- **Terminal failure** is one function, `endClaim`, called on all five ways a claim can end badly: a failed attempt, a failed apply, no child, a hand-back, the stuck sweep. It runs `onTerminalFailure`. Today the room's reconcile runs on three of the five.

### 5.12 A host call names its job

`callHost` sends `{ jobId, attempts }` with each request. `dispatchHostRpc` asks for that row, still PROCESSING on that attempt, and answers `JobNoLongerClaimedError` when it is not there. Deleting a running job's row is then a real cancel: nothing it does afterwards lands, by host call or by batch.

### 5.13 What is deleted

- `job-dispatcher.ts`: the document replay rules, best-effort secondaries, the staged-file path, `watchForEventLoopYield` (by S3.P18), the deleted-digest, watermark and memory-owner hooks.
- `child-repositories-proxy.ts`: the outfit, inventory, whole-object, document, folder, open-document, job and memory overlays, with their `JobScope` fields and `wrapRepo` branches. The read-after-write warning stays, and from then on it has no known false alarm.
- `child/job-folder-cache.ts`, `album-save-bridge.ts`, `buffered-link-id.ts`, `lib/process/parent-call.ts`.
- Host calls: `writeDocToolBlob` (with P27's guard), `saveImageToAlbum`, `editMemory`, `releaseHeldMail`, `changeFolderStoreIndex`, `isClosedFileRenamed`, `writeWardrobeItemImage`, `admitMemory`, `advanceFoldCursor`, `linkFragments`.
- In the document-link repository and the documents core, what only a replay read: the line merge of `mergeBase`, `neverReplace`, `announced`, `quiet`, `MovedFileOrigin`, `RemovedFileOrigin`, `renames`, `followMove`. One rule carried by `mergeBase` is not a replay rule and stays: a write made from a text that was read is refused when the file has gone (`pathGone`), and a deleted document is not made again. S2's mode `{ ifMtime, base }` states it, and it becomes the `'gone'` answer of S8's store interface. After S4.P20, S2.P14 leaves `neverReplace` and `announced` out of its mode type.
- Nine test files, 4,895 lines (`wc -l`), that test only the simulation: `buffered-document-edit-conflict`, `folder-store-changes-in-a-job`, `album-save-after-buffered-delete`, `folder-delete-after-buffered-move`, and `child-proxy-` `chat-documents`, `doc-mount-links`, `document-overlay`, `equipped-inventory` and `state-overlay`. Before each goes, any case that states a rule of the documents core and not of the replay is moved to that core's tests.

### 5.14 The five questions

1. **What changes meanwhile?** The claim is checked in the transaction that writes. A window's marks and memories land together. Demotion and retention re-read. A merge is decided on live rows.
2. **What if a step fails?** Nothing is applied without the claim. A call that was paid for is recorded. An outage withholds, and does not skip. A sweep takes back what it filed.
3. **Who else writes?** The queue has one way in and one way out. Restore and delete stop the writers first. Documents and memories have one writing process.
4. **Where else does it run?** `runsIn` answers it per type. A server job starts in a clean context. Rows queued by an older build still parse: every schema accepts today's payloads, and `putOff`, `readThroughMessageId` and `joinedTurn` are still read.
5. **Zero, many, slow?** The claim walks due rows a page at a time. Two rooms and one other server job at once at most. Loop delay is measured before anything is deleted.

## 6. Phases

Each phase is one commit that leaves lint, `npx tsc`, `npm run typecheck:tests` and the unit and integration suites green. Every phase that fixes a bug adds a CHANGELOG line. "Test first" is written and run on HEAD before the fix; if it passes, the item is struck here and in §4. A live pass on the scratch instance may be deferred unless the entry says it may not; a deferred one goes under "Waiting on the owner" in the runbook, and the queue carries on.

### Fixes that need nothing built

**S4.P1 — A merged request keeps what it asked for.** Flags B. Closes L068, L071. Size medium, risk low.
- What: `enqueueMemoryMaintenance` and `enqueueMemoryMaintenanceMany` go through `enqueueDeduped`, with `widenPayload` as the replacement; each character's waiting job is read just before it is widened, and a job claimed meanwhile gets a fresh one. `enqueueConversationRender` replaces a plain render's payload with a full one, and never the reverse. The same rule for its siblings: a backdrop's image profile, cast and scene, and a scene tracker's cast.
- Needs: nothing.
- Test first: `__tests__/unit/background-jobs/maintenance-merge-real-sqlite.test.ts` (on `startRealInstance`): with a free slot and other characters ahead, the child is sent the widened payload or a second job, and never the same job twice. `queue-service.test.ts`: a full refresh beside a waiting plain render leaves `fullReembed: true` on one row; the reverse keeps the full one.
- Gate: none new; P9's `fields` holds it.
- Docs: `rules/data-and-jobs.md`, BACKGROUND_JOBS_CHILD.md.

**S4.P27 — A tool does not write over a file the turn is still moving or deleting.** Flags B. Closes L056, L057. Size small, risk low.
- What: the child's branch of `writeDocToolBlob` sends the ids of the links this job has deleted, or moved to another path, as `saveImageToAlbumInParent` does (`pendingLinkDeletes`, `pendingLinkMoves`). If the link at the path the bytes would take is one of them, or a move of this job is bound for that path, the parent writes nothing. The tool answers that the file at that path is still being moved or deleted in this turn, and asks for another path or a later turn. The path compared is the stored one, `.webp` included. The delete or the move then lands as it was asked for. Nothing else is refused: a path the job has not touched is written as today, and so is every write in the Salon. The ledger items are the two lost files, and they are closed here. That both steps work in one turn comes with P17, and P20 deletes the guard with the host call.
- Needs: nothing. It runs early, beside P2 and P3, long before P17.
- Test first: `__tests__/integration/lib/background-jobs/blob-write-over-pending-change.integration.test.ts`, through the child scope and the applier: delete an upload then write one at its path (refused, and the answer names the path; the old file is gone after the commit and no write was reported as done); move an upload then write at its old path (refused, and the original is at its new path with its bytes); the same with a PNG whose stored name ends in `.webp`; a file moved to a path and bytes written there after it (refused, and the moved file arrives); another path is written.
- Docs: `rules/document-stores.md`, BACKGROUND_JOBS_CHILD.md.

**S4.P2 — No job runs through a wipe.** Flags B. Closes L058. Size medium, risk medium.
- What: §5.5. `suspension.ts`; holders in `processor-host.ts`; the restore route and `lib/system-tools/delete-data.ts` wrap their work; `deleteUserData` clears `background_jobs`.
- Needs: nothing. S11.P12 keeps `background_jobs` as `clear` in its wipe plan. S11.P22 holds the processor through the same set of holders.
- Place in the restore: `withJobsSuspended` goes round the whole of a replace restore. It begins after the archive has been read and checked and before the wipe, and ends after the last step. Clearing `background_jobs` is the first step of the wipe. Jobs the restore queues itself wait until it ends.
- Live: a replace restore on V4test with jobs waiting. May be deferred.
- Test first: `__tests__/integration/lib/backup/restore-with-a-job-running.integration.test.ts`: with a job in flight whose result adds a message, a replace restore ends with no such message and no job row from before; Delete All Data the same. A second case: a lock's hold is not released by a restore's end.
- Docs: `rules/data-and-jobs.md` (Import and restore), `help/system-backup-restore.md` (background tasks stop during a replace, and waiting ones are dropped).

**S4.P3 — An extraction embeds before it admits.** Flags B. Closes L059. Size medium, risk medium.
- What: `failure-kind.ts` (§5.10), the one owner of the question; S9.P6 uses it and makes no file of its own. `admitRow` splits into `prepareCandidate` and `admitPrepared`; `admitPass` prepares every kept draft first. A passing failure withholds the pass (`withholdPass`), the cursor stays, and the job fails for a retry. The last attempt of a turn keeps what was embedded, and fails if nothing was.
- Needs: nothing.
- Test first: `__tests__/unit/lib/memory/extraction/embedding-outage.test.ts`: an embedder that times out leaves the turn cursor and the fold cursor where they were, admits nothing and fails the job; an oversize candidate costs itself only; with no profile the job completes as today.
- Docs: `rules/memory.md`.

**S4.P4 — Confirmed text is tried again.** Flags B. Closes L065. Size small, risk low.
- What: `handleEstablishedFactMemories` and `runSceneClosePass` finish the other holders, then throw when any holder missed out for a passing reason. The close throws before it retires episodes or moves the cursor.
- Needs: S4.P3 (`embeddingFailureKind`).
- Test first: `established-fact-memories-handler.test.ts` gains a case: one seat's embedding times out, the others are admitted, the job fails; the retry admits the one and counts nobody twice. `scene-close-cursor.integration.test.ts` gains the same for a close, with the automatic episodes still there after the first attempt.
- Docs: `rules/memory.md`.

**S4.P5 — Status sets with names.** Flags B. Closes L076. Size medium, risk low.
- What: §5.2. The Regenerate all purge clears `UNFINISHED`, in S5.P2's `startRegenerateAll` and not in the route. S7.P10 changes which profile the same function uses. Every other literal is replaced by the set that means the same today; the ones that leave out FAILED on purpose or by accident are listed in the gate's baseline with the phase that decides them (P13).
- Needs: S5.P2 (`startRegenerateAll`, which refuses before it clears).
- Test first: `__tests__/unit/server/memories-regenerate-all-clears-retries.test.ts`: a FAILED and a PAUSED extraction are gone after the press; a scene close's job is not.
- Gate: `job-status-sets.test.ts`.
- Docs: `rules/data-and-jobs.md`.

**S4.P6 — A verdict whose switch failed is applied later.** Flags B. Closes L077. Size small, risk low.
- What: `awaitsClassifierSwitch(chat)` in `lib/concierge/chat-override.ts`: judged dangerous, still Moderated, and not Moderated by the operator. The scheduled danger scan calls `maybeSwitchAfterClassification` for such a chat, with the verdict rebuilt from the stored score and categories. An operator who sets a chat back to Moderated clears the verdict already (`applyConciergeFlip`), so nothing is undone.
- Needs: nothing.
- Test first: `scheduled-danger-scan.test.ts`: a dangerous, still Moderated chat is switched on the next scan and not classified again; one the operator set to Moderated or Locked is left.
- Docs: `rules/concierge-and-images.md`.

**S4.P7 — What was paid for is recorded, and the buffer is sealed.** Flags B. Closes L062, L072. Size medium, risk medium.
- What: §5.6. `SPECIAL_WRITES` with its first fact, the `always-write` message, its apply, the seal, the last-attempt mark in the four handlers, `listUnembeddableEntityIds`.
- Needs: S4.P3 (`embeddingFailureKind`). S1.P13 runs later and adds the second fact to the same table.
- Test first: `always-writes.test.ts` as in §5.6. `embedding-generate-extended.test.ts`: the last failed attempt of a timeout leaves a FAILED row that the dimension repair still picks up. A case for the seal: a write after the flush throws under test.
- Docs: BACKGROUND_JOBS_CHILD.md, `rules/data-and-jobs.md`.

**S4.P8 — The staged-file path goes.** Flags none. Closes nothing. Size small, risk low.
- What: `__finalizeFile`, `cleanupStagingDirs`, `findStagingRoot`, the rename and its undo, and the "Deferred-file-write pattern" section. `job-dispatcher-apply.test.ts` and `write-partition.test.ts` lose their cases for it, so this is not marked n. S3.P18 then has no staged file to keep an undo for.
- Needs: nothing.

### The queue

**S4.P9 — One definition per type.** Flags n. Closes nothing. Size large, risk low.
- What: §5.1, with `lib/schemas/job-payloads.ts`. Every type is `runsIn: 'child'`. The enqueue functions read their rule from the table. Handlers and hooks are unchanged. The refusal of a payload that does not parse waits for P11.
- Needs: S4.P1, S4.P5.
- Gate: the mapped types and `job-definitions.test.ts`.
- Docs: `rules/data-and-jobs.md` ("Adding a job type" becomes one step), BACKGROUND_JOBS_CHILD.md.

**S4.P10 — No claim, no writes.** Flags B !. Closes L073. Size medium, risk high.
- What: §5.4. Completion becomes the first statement of the apply transaction, and `ClaimLostError` ends an apply with no claim. `pumpClaim` looks again after each wait. The turn that keeps claims and status changes out of an open transaction is S3.P1's, and is used as it stands.
- Needs: S4.P8, S3.P1. It changes the async body that S3.P4 has put behind its door; S3.P18 makes that body synchronous and keeps this phase's tests.
- Test first: `__tests__/integration/lib/background-jobs/commit-needs-the-claim.integration.test.ts` on real SQLite: after `abandonInFlightJobs`, a late result applies nothing; a result whose row was deleted applies nothing; a failing mount-index write leaves the row FAILED and the main writes undone; a stop during the claim loop's wait claims nothing. S3.P1's `apply-does-not-undo-other-jobs.integration.test.ts` passes unedited.
- Docs: BACKGROUND_JOBS_CHILD.md (partitioned apply).
- Risk: every job commits through this.

**S4.P11 — One job of a subject at a time.** Flags B. Closes L063, L067, L075. Size medium, risk medium.
- What: §5.3, with `coversFailed`. A row whose type or payload this build cannot read is given up with the reason, and the claim goes on. The elder-sibling guard and `findOtherRunningMaintenance` go. Extraction keeps its own wait until P26.
- Needs: S4.P9, S4.P10.
- Test first: `__tests__/unit/background-jobs/serial-keys-real-sqlite.test.ts`: with outfit A's portrait in flight, outfit B's is not claimed until it ends, and B is bound last; the same for two backdrops and two scene trackers; a failed older job with a newer one waiting is not retried; Stop then Start in mid-turn leaves the new run's job waiting, and it runs when the old one ends; a different chat's job is claimed past a blocked one; a row of an unknown type, and one with a payload that does not parse, end DEAD with a reason after one look, and the job behind them runs.
- Docs: `rules/data-and-jobs.md`.

**S4.P12 — A host call names its job, and a rebuild replaces the last one.** Flags B. Closes L064, L078. Size medium, risk medium.
- What: §5.12. `handleMemoryRegenerateChat` first buffers `backgroundJobs.deleteChatExtractions(chatId, { exceptPass: 'scene-close' })`, which removes every unfinished extraction of the chat in the same transaction that queues the new ones, its own job left out.
- Needs: S4.P5, S4.P10.
- Test first: `memory-regenerate-chat.integration.test.ts` (new, beside the memory integration tests): two presses leave one job per turn; a running extraction whose row was removed is refused its next admission and its cursor is not applied; a line said after the second press still gets its own job.
- Docs: `rules/memory.md`, `help/memory-regenerate.md` (pressing it again starts over).

**S4.P13 — Duplicates are decided at commit.** Flags B. Closes L074. Size large, risk medium.
- What: §5.7. FAILED counts as waiting in every merge. `enqueueMemoryExtractionBatch` and the reindex's `createBatch` go through it.
- Needs: S4.P9, S4.P10, S4.P11, S3.P15 (the synchronous forms of `backgroundJobs`).
- Test first: `__tests__/unit/background-jobs/request-decided-at-commit.test.ts`: a job asks for a render while one is waiting; that one is claimed before the job commits; after the commit a second render waits. Pressing Queue memories twice leaves one job per turn.
- Gate: `job-enqueue-chokepoint.test.ts`; P5's baseline is empty. S17.P26 adds its port to the callers allowed.
- Docs: BACKGROUND_JOBS_CHILD.md, `rules/data-and-jobs.md`.

**S4.P14 — A handler says how it ended.** Flags B. Closes nothing in the ledger; it finishes L059 for a long outage. Size large, risk medium.
- What: §5.11. Handlers convert in this phase: there are 25 types and most return `done`.
- Needs: S4.P9, S4.P10, S1.P24, S1.P25, S1.P26, S1.P27 (the finders of every subject throw on a failed read). It adds no use of `withStrictRepositoryFailures`, which S1.P28 deletes.
- Test first: `job-outcomes.test.ts`: an outage puts the job back with its attempt and calls no chat model until the probe answers; at 24 hours it is DEAD; a deleted chat's title job completes; a failed read of the chat does not; the room's reconcile runs on each of the five ways a claim ends badly.
- Docs: BACKGROUND_JOBS_CHILD.md, `rules/data-and-jobs.md`, `help/system-tasks-queue.md` (a task can wait for the embedding provider).

### Jobs in the server

**S4.P15 — The server runner.** Flags n. Closes nothing. Size medium, risk medium.
- What: §5.8 without moving a type: `server-runner.ts`, the split registry, the two caps, the drains, the clean context, the loop-delay line. Test-only definitions, one in each pool, prove it.
- Needs: S4.P9, S4.P10, S4.P11, S13.P13 (the event-loop monitor).
- Tests: `server-runner.test.ts`: started from inside a stopped Salon stream, a dry scope and a run id, the job sees none of them; a child crash hands back child jobs only; a lock aborts it; shutdown hands it back; two rooms run and a third waits; one other job runs and a second waits; with either pool full the other still starts its jobs, and child jobs are not held up.
- Gate: `job-definitions.test.ts` covers the split. The module-state allowlist is unchanged (the state sits in the dispatcher's).
- Docs: `rules/platform.md`, `rules/data-and-jobs.md`.

**S4.P16 — Item pictures and history sweeps move.** Flags B. Closes nothing. Size medium, risk medium.
- What: two entries become `server`; the sweep's one transaction and its take-back; `writeWardrobeItemImage`'s host call goes.
- Needs: S4.P15, S3.P14 (repository writes that can join), S3.P15 (the synchronous forms the sweep needs: `create` of the sweep cursors, and `markSwept`).
- Tests: `history-sweep-in-the-server.integration.test.ts`: a throw after the entry is made leaves no document and no moved cursor, and the retry files once; two entries for one day get two names; `wardrobe-item-image.test.ts` runs unchanged but for its environment.
- Live: a sweep and an item picture on V4test. May be deferred.
- Docs: BACKGROUND_JOBS_CHILD.md.

**S4.P17 — Room turns move.** Flags B !. Closes L060, L061, L069, L082. Size large, risk high.
- What: §5.8, "What changes for a room". `runsIn: 'server'`; the handler's snapshot bookkeeping goes; `stopAutonomousRoom` calls `stopActiveTurns`. Overlays and replay rules stay, unused by a room, so one word moves the turn back. S2.P8, S2.P9, S2.P11 and S2.P21 would break that, so they wait for P18's measurement and run after P20.
- Needs: S4.P11, S4.P15, S4.P16. S7.P4 and S7.P5 may land before; S7.P19, S7.P26 and S7.P28 build on this phase, and S7.P26 deletes S7.P5's question to the queue.
- It does not close L033, L035 or L042 of S2. A turn in the server still holds an old read across a model call. S2's tests for them, which buffer a job and apply it, are restated as a turn in the server with an edit made during the model call.
- Test first: `__tests__/integration/lib/background-jobs/room-turn-tools.integration.test.ts`, a scripted turn on a database-backed store, with these pairs: delete an upload then write one at its path (the new one is there); move an upload then write at its old path (both are there); write a file then list, grep and list pictures (it is found, with its new text); edit `metadata.json` with a document tool then run a custom tool (it sees the edit and does not undo it); write `CAFÉ.md` then read `Café.md` (each is itself); deconvert the store between two writes (the text is in the folder or the tool says why not). Each fails before this phase through the child scope; the first two fail because P27 refuses the second step.
- Also: `autonomous-room-turn.test.ts` changes where it states the buffered reads; the run ends on the turn that crosses its token limit; Stop keeps the partial line and marks no error; Pause lets the turn finish; shutdown leaves the room Paused.
- Live on V4test: a room that writes, moves and deletes files; Stop, Pause, take a character and lock in mid-turn; the room's page while a turn runs. May be deferred, but not past P18.
- Docs: `help/autonomous-rooms.md` (Stop ends the turn being written; the token count no longer trails), `rules/tools-and-consoles.md`, `rules/salon-turn.md` (one run at a time now covers rooms), `rules/fault-classes.md` question 4, CLAUDE.md's line on job handlers.
- Risk: every room turn, and the server's one thread.

**S4.P18 — Measure, then the child refuses documents and store-backed rows.** Flags B. Closes L070. Size medium, risk medium.
- What: first the measurement (D5): on V4test, two rooms at once with large vaults and long transcripts, and a history sweep, which is the most the caps allow, beside a Salon chat. **The measurement may not be deferred.** If the scratch server cannot start, the job model stops here and the owner is asked. Record p99 and longest delay for the rooms alone, the Salon turn alone, and both, in §9. Go on if no single block is longer than 250 ms beyond the longest one a Salon turn makes on the same data. If one is, name the step, stop, and take it to the owner with a remedy (a yielding walker from S13.P14, or the S13 phase that owns the step). Then §5.9 for documents and for the rows of characters, projects and groups, with the host calls `saveHeadAndShouldersPrompt` and `setProjectBackground`.
- Needs: S4.P12, S4.P17. A remedy, if one is needed, runs before the rest of this phase.
- Test first: `child-refuses-document-writes.test.ts`: each listed write throws in a job scope and names the method. For L070, `job-dispatcher-apply.test.ts` shows on HEAD that a link read which fails drops the move; afterwards no move can reach the apply. `character-headshoulders-backfill.test.ts` and `story-background.test.ts`: each handler writes through its host call, and a project that no longer shows the latest chat's picture keeps its own.
- Gate: `job-child-imports.test.ts`.
- Followed by: S3.P18, S2.P8, S2.P9, S2.P11 and S2.P21, which need the measurement recorded and run after P20.
- Docs: BACKGROUND_JOBS_CHILD.md, `rules/document-stores.md`.

**S4.P19 — The parent's document replay goes.** Flags none. Closes nothing. Size large, risk medium.
- What: §5.13, the dispatcher's part, with `write-partition.ts`'s folder remap and `mainPrimary` (`isMainPrimaryJobType` and the definitions' field), and the Librarian's two notes. The notes already in old chats still render.
- Needs: S4.P18, with its measurement recorded in §9.
- Gate: P18's. `architecture/baseline.json` loses the dispatcher's edges that go.
- Docs: `rules/document-stores.md`, BACKGROUND_JOBS_CHILD.md.

**S4.P20 — The child's document overlays go.** Flags none. Closes nothing. Size large, risk medium.
- What: §5.13, the proxy's document, folder, open-document, outfit, inventory and whole-object overlays; six host calls; `job-folder-cache.ts`, `album-save-bridge.ts`, `buffered-link-id.ts`, `parent-call.ts`; the `isJobChild()` branches in `lib/documents/core`, `lib/tools`, `lib/pascal`, `lib/chat-documents`, `lib/photos`, `lib/post-office`, and those of `lib/mount-index` that only chose a route. The throws that keep an index writer out of the child stay. The replay-only options go from the repository, and the refusal of a write to a file that has gone stays (§5.13). The nine test files go as §5.13 says.
- Owns the deletion of every overlay, S2's included. S2.P8, P9, P11 and P21 run after it, so they add no `PATCH_DOORS`, `jsonOps` or `PatchRefusedError` and edit no overlay.
- Needs: S4.P19. Split by directory if the diff passes about 3,000 lines: `child/` first, then `lib/mount-index` with the core, then the rest.
- Gate: `job-child-branches.test.ts`: `isJobChild()` in `lib/` outside a listed set of files fails; the list only shrinks.
- Docs: BACKGROUND_JOBS_CHILD.md is rewritten around what is left.

### Memory writes leave the child

**S4.P21 — Demotion and retention by rule.** Flags B. Closes L079, L080. Size medium, risk medium.
- What: §5.10, `apply-tiers.ts`, host calls `demoteUnderCap` and `retireExpired`.
- Needs: S4.P12.
- Test first: `run-maintenance.test.ts` gains: a row made a keystone after the corpus was read stays hot; one reinforced since stays hot; a cold row promoted since is not deleted, and one that is still expired is.
- Docs: `rules/memory.md`.

**S4.P22 — The parent writes the vectors.** Flags B. Closes L081. Size medium, risk medium.
- What: host call `storeMemoryVector`; `markAsEmbedded` only for a vector that landed; `memoryIndex`'s writers throw in the child, and S6.P25 finds that done.
- Needs: S4.P12, S4.P21.
- Test first: `memory-index-and-retire.test.ts`: in the child's environment, a maintenance job that fails leaves the cache as the rows are; a refused vector leaves the status row unmarked.
- Docs: `rules/memory.md`.

**S4.P23 — A turn's memories and its mark commit together.** Flags B !. Closes L066. Size large, risk high.
- What: `commitWindow` for the `turn` pass, live, backfill, reread and Carina answers. A fold's re-embed becomes a job. The payload notes are written key by key.
- Needs: S4.P3, S4.P12, S4.P13, S3.P10 (the unit of work), S3.P14, S3.P15 (the synchronous forms of `memories`, `memoryExtractionCursors` and `backgroundJobs`).
- Test first: `__tests__/integration/lib/memory/turn-window-commits-once.integration.test.ts`: the process ends during the staleness review; the job runs again with other words from the model; each memory has one count and there is no twin. Then: a throw at the third of five candidates leaves no memory, no cursor and no cached vector; a `joinedTurn` note written meanwhile is still on the row; an edit made while a fold's embedding waits keeps the edit's own vector.
- Also: a window that commits while another job's apply is open is not undone when that apply rolls back.
- Live: stop the server on V4test during a staleness review, start it and look at the counts. May be deferred.
- Docs: `rules/memory.md`; DDL.md's text on the notes in `background_jobs.payload`.
- Risk: every memory a chat forms goes through it.

**S4.P24 — Folds, closes and facts use the window too.** Flags B. Closes nothing. Size large, risk medium.
- What: the two fold passes, the ranged episode job, the scene close with its `retire` rule, and established facts. `admissionLedger`, `nextAdmissionKey`, `advanceFoldCursor`, `linkFragments` and the `admitMemory` host call go. A person's own memory and `edit_memory` still use `admitCandidate` and `updateMemory`.
- Needs: S4.P4, S4.P23.
- Tests: `fold-cursor-commits`, `scene-close-cursor` and `cursor-follows-its-message` keep passing. New: a failed cursor write leaves no memory of the slice.
- Gate: `memory-window-chokepoint.test.ts`: `setCursor` is called only from `commit-window.ts`, the regenerate, import and restore.
- Docs: `rules/memory.md`.

**S4.P25 — The child writes no memory.** Flags B. Closes nothing. Size medium, risk medium.
- What: the reread's retirement and `rebuildChatMemories` as host calls; `requeueRereadAfterRetiring` goes; `memories` and `memoryExtractionCursors` join the refused writes; the memory overlay, `vector-store-invalidation.ts`, `lookupMemoryOwners`, the digest hooks and `maybeEnqueueMaintenanceAfterCommit` go.
- Needs: S4.P20, S4.P22, S4.P24.
- Test first: a reread job retires and reads in one run; a rebuild that fails halfway leaves the old memories and jobs as they were.
- Gate: P18's refused list; `retireMemories` throws in the child.
- Docs: `rules/memory.md`, BACKGROUND_JOBS_CHILD.md.

**S4.P26 — Extraction waits by serial key.** Flags B. Closes nothing. Size medium, risk medium.
- What: `turnExtractionWaitUntil`, `runOneAtATime`, `recordTurnPutOff` and the put-off follow-up go; the serial key of §5.3 takes their place, read from the stored payload so that a joined turn is seen. `turnReadThrough` and `joinedTurnOf` move from `queue-service.ts` to `lib/memory/extraction/`, and go on reading `putOff` and the older notes.
- Needs: S4.P11, S4.P23, S4.P25.
- Tests: `memory-extraction-handler.test.ts`'s cases for #956, #1009 and #1130, restated against the claim: two jobs of one turn never run together, two speakers of a room neither, and a backfill's turns still run side by side.
- Docs: `rules/memory.md`, `rules/data-and-jobs.md`.

### S4.P28 Cases left by S4.P3, S4.P27, S4.P2

Flags: B. Closes L308. Needs S4.P3, S4.P27, S4.P2.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L308** (#1249) (a fault; its test fails first, and it gets an issue). From S4.P3. admitRevealMemories (lib/disguises/reveal-memories.ts, called from lib/disguises/wear-effects.ts and lib/disguises/arrival.ts) calls admitCandidate once per learning seat in the server. A passing embedding failure comes back as a rejected outcome with no memory, which is only logged at debug, and nothing tries again, so that seat never remembers the unmasking. Give the reveal memory a queued job: the wear operation and the arrival queue it and still succeed, the handler admits each learner, finishes the others, then throws when any missed out for a 'passing' reason (ask embeddingFailureKind), and a retry does not admit or count a holder that is already done. A permanent or not-set-up failure drops that one memory with a warning. S4.P4 builds the same finish-then-throw rule for established facts and scene closes, so follow it or land after it. Test that must fail first: a handler test beside established-fact-memories-handler.test.ts, with two learners and an embedder that times out for one: the other is admitted, the job fails, and the retry admits the missing one and counts nobody twice; and in __tests__/unit/lib/disguises/wear.test.ts, the wear itself succeeds during the outage. Name the new owner in section 9 of docs/developer/features/refactor-5-1-jobs.md, which now says it is in no phase.

2. From S4.P27. The suite passes but was reported to log 'require a file after the Jest environment has been torn down'. `storeMountFile` (lib/mount-index/store-file.ts) starts its follow-up without waiting (the native-text `Promise.all` with `enqueueEmbeddingJobsForMountPoint`, and `runDetached('document-reindex')`), and the pass loads modules lazily (for example `themeDraftPathTester` in lib/themes/drafts/location.ts). First run the suite alone and confirm the message and which pass causes it. Then make the suite wait for that work before `instance.stop()` in `afterAll`: pass `enqueueEmbedding: false` where the pass is not under test, or wait for the passes in one shared helper beside __tests__/helpers/real-instance.ts so that other real-instance suites can use it. Do not silence the message. Done when the suite runs repeatedly without the message, and removing the wait brings it back.

3. From S4.P2. Today deleteUserData deletes messages only through their chats, so rows of chat_messages whose chat is already gone outlive a wipe and reappear when a replace restore brings the same chat id back. Make chat_messages, chat_documents and every other table that hangs off a chat 'clear' in wipe-plan.ts, by table and not through the chats. Add two cases to wipe-everything.integration.test.ts: a message row stored for a chat id that has no chat is gone after a wipe, from the search index too; and a replace restore that brings that chat id back shows only the archived lines. The sweep of such rows on an instance that is never wiped, and the foreign key, stay with S11.P25, whose entry already covers them. (It was given to S11.P12, which has landed or is not in the queue: check whether that row took it, and do it here if not.)

4. From S4.P2. Nothing fails when a new caller runs deleteUserData or deleteAllUserData outside withJobsSuspended; the rule is only a doc comment and a sentence in rules/data-and-jobs.md. When you rebuild the wipe on wipe-plan.ts, make it refuse to begin unless something holds the processor (ask the holder set in interval-scheduler.ts), or add a grep gate that allows only restore.ts and lib/system-tools/delete-data.ts as callers. Test that a wipe called with no hold throws and deletes nothing. Word it so that S11.P22's scope, which uses the same holders, still passes. (It was given to S11.P12, which has landed or is not in the queue: check whether that row took it, and do it here if not.)

5. From S4.P3. In help/system-tasks-queue.md, section 'When a task times out': change 'Several failed tasks of this kind in a row mean your cheap LLM provider is not keeping up' to say that the cause may be the cheap LLM or the embedding provider, that the task's last error says which (a time-out names the cheap LLM task; the other says the new memories could not be embedded), and where to check each profile. In the paragraph about refusals and authentication errors, say that it is about the cheap LLM, and that a key refused by the embedding provider is retried. S4.P14 later adds to this page that a task can wait for the embedding provider; this corrects what it says today. No test.

6. From S4.P3. In lib/background-jobs/handlers/memory-extraction.ts, add embeddingsLost: result.embeddingsLost beside timedOut in the two debug lines 'Fold catch-up continues in a follow-up job' and 'Removed close's stretch continues in a follow-up job'. A successor queued only because of an embedding outage is now logged with slicesDeferred 0 and timedOut 0, which gives no reason for it. No test needed.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S4.P29 Cases left by S4.P3

Flags: none. Needs S4.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S4.P3. Leave the behaviour of embeddingFailureKind as it is. 'No embedding returned from <provider>' (assertFiniteEmbedding in packages/plugin-sdk/src/runtime/providers/transport.ts) is also what a 200 answer without any data gives, for example an error body from a gateway, so it must stay 'passing': as 'permanent' it would drop a turn's memories during an outage. Correct the descriptions: in the type comment of lib/embedding/failure-kind.ts, 'a model that answers it with no usable vector' becomes 'a model that answers it with NaN or infinite numbers', and the 'passing' line names an answer that holds no embedding; in docs/developer/rules/memory.md, in the paragraph 'A window is embedded whole before any of it is admitted', '`permanent` (too long, empty, no usable vector)' becomes '(too long, empty, a non-finite vector)', with the same note on passing. Add 'No embedding returned from Ollama' to the passing cases of __tests__/unit/lib/embedding/failure-kind.test.ts, with a comment that says why. Do not change the SDK.

2. From S4.P3. In docs/developer/rules/memory.md, in the paragraph that begins 'A pass's model calls go out together', change 'The rate limit, the floors, `admitCandidate` and `afterBatch` run in `admitPass`' to name `admitPreparedCandidate`. The paragraph 'A window is embedded whole before any of it is admitted' says that extraction never calls `admitCandidate`, and lib/memory/extraction/run.ts agrees with it. No test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S4.P30 Cases left by S4.P1, S4.P5

Flags: B. Closes L361, L362, L363, L364. Needs S4.P1, S4.P5.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L361** (#1285) (a fault; its test fails first, and it gets an issue). From S4.P1. In lib/background-jobs/queue-service.ts, enqueueMemoryRegenerateChat, enqueueTitleUpdate, enqueueCarinaMemoryExtraction and enqueueMemoryExtraction (every request that is not a reread, live turns included) merge into a waiting job but keep its connectionProfileId. Their handlers read that field from the payload, so the newer request's profile is lost, and if the old profile was deleted the job fails with 'Connection profile not found'. TITLE_UPDATE loses a newer currentInterchange in the same way. Give each a `replaces` rule for a job that is still PENDING: the latest profile wins, and for a title the higher currentInterchange is kept. For a waiting reread merged with an ordinary turn, take only the profile and keep the `reread` note. These rules also absorb into a PROCESSING job, and replaceWaitingPayload answers false for one, which would queue a second job: enqueueDeduped must leave a running absorber alone and still count the request as absorbed. MEMORY_REGENERATE_ALL needs no change while startRegenerateAll deletes the unfinished sweep before it enqueues; say so in its comment. HISTORY_SWEEP can lose ignoreWait only when a sweep is queued between isHistorySweepInFlight and the enqueue in sweepHistoryNow; let a request with ignoreWait replace a waiting one without it. Land before S4.P9, which changes no behaviour and must state a rule for each of these fields. Test that must fail first: on real SQLite beside maintenance-merge.integration.test.ts, a waiting MEMORY_REGENERATE_CHAT for profile A and a second request for profile B leave one job that names B; the same for a title and a Carina extraction; and with the first job PROCESSING, the second request adds no job and changes no payload.

2. **L362** (#1286) (a fault; its test fails first, and it gets an issue). From S4.P1. In the 'refresh-archive' action of server/routes/v1/characters/[id]/handlers/post.ts, the catch around enqueueConversationRender is empty and its comment says it skips chats with a waiting render. A merge does not throw, it answers isNew false, so the only thing swallowed is a real failure to queue. If every enqueue fails, the route answers 200 and the page shows a success toast, 'Queued re-render for 0 of N conversations'. Log each failure at warn with the character id, the chat id and the error, go on with the other chats, and answer a server error when none could be queued. Return the number that failed, and have refreshArchive in web/src/app/surfaces/character/conversations-tab.ts say so when some did. Correct the comment. Test that must fail first: a route test under __tests__/unit/server/routes/v1/characters/[id]/handlers/ where enqueueConversationRender rejects for one of two chats (a warning is logged and the failure is reported) and for both (the answer is an error).

3. **L363** (#1287) (a fault; its test fails first, and it gets an issue). From S4.P1. handlers/story-background.ts excludes a forced job's own imageProfileId as well as excludeImageProfileIds. excludedPainters in lib/background-jobs/queue-service.ts joins only the two lists, so when the chat's image profile changes from A to B between two waiting 'Try uncensored' presses, the merged job names B and A is no longer excluded, and A can be picked as the understudy. For forced jobs, add waiting.imageProfileId to the union when it differs from incoming.imageProfileId. Leave ordinary jobs alone: they exclude only their own profile. Check that backdropRequestReplaces, which compares the same union with the waiting list, still writes nothing for an identical second press. Test that must fail first: beside S4.P1's backdrop merge cases, a waiting forced job for profile A and a forced request for profile B leave one job with imageProfileId B and A in excludeImageProfileIds; two identical presses change nothing.

4. **L364** (#1288) (a fault; its test fails first, and it gets an issue). From S4.P5. handleEmbeddingRefit queues EMBEDDING_REINDEX_ALL for its own profile when it ends, without asking whether that profile is still the default. If the default changes while the refit runs and the refit ends before the new profile's reindex commits, the queued reindex is newer than that one, survives its olderThan purge, and re-embeds the whole corpus for the replaced profile. handleEmbeddingReindexAll makes no such check either. Before queuing in lib/background-jobs/handlers/embedding-refit.ts, read the default profile again (embeddingProfiles.findDefault; a failed read must fail the job, not count as 'no default') and, when it is another profile, keep the fitted vocabulary, queue nothing and log why. At the start of lib/background-jobs/handlers/embedding-reindex.ts, before anything is deleted or marked, end a job in either scope whose profile is no longer the default, with an info line. The refit and reindex actions in lib/profiles/routes/descriptors.ts accept any profile id, so decide there what a press on a profile that is not the default does, and refuse a reindex of it with a clear message rather than queue a job that ends silently. S6.P2 builds the door for queuing a full re-embed from routes and restore but leaves both handlers as they are; follow its door if it has landed. Tests that must fail first, on real SQLite beside starting-over-clears-unfinished-jobs.integration.test.ts: a refit whose profile stops being the default before it ends queues no reindex; and a reindex claimed for a profile that is no longer the default deletes no jobs, clears no vectors and queues nothing.

5. From S4.P1. The button in web/src/app/surfaces/character/conversations-tab.ts appears in no help page. In help/character-editing.md, section 'History', add to the Conversations entry that Refresh Conversation Archive queues a fresh transcript and search index for every chat the character is in, that the work runs in the background and shows in the Tasks Queue, and that it is rarely needed because Quilltap checks every conversation at start-up and once a day. In help/scriptorium.md, section 'The search index badge', add one sentence after the one on clicking a badge that points to this button for all of a character's chats. Plain voice, following docs/developer/rules/help-docs.md. No test beyond the existing help checks.

6. From S4.P5. Leave the behaviour as it is and correct the two descriptions. In handleEmbeddingReindexAll (lib/background-jobs/handlers/embedding-reindex.ts), the comment above the whole-corpus purge says that what it removes 'would redo the whole corpus'; add that an EMBEDDING_REFIT of another profile with triggerReindex: false, which only POST /api/v1/system/jobs can queue, goes too although it would only rebuild that profile's vocabulary, and that making that profile the default queues a refit again. In section 9 of docs/developer/features/refactor-5-1-jobs.md, S4.P5, change '`EMBEDDING_REFIT` of another profile, which queues a reindex when it ends' to say that it does so unless it was queued with triggerReindex: false, with the same reason for clearing it anyway. No test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S4.P31 Cases left by S4.P5

Flags: none. Needs S4.P5.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S4.P5. In section 9 of docs/developer/features/refactor-5-1-jobs.md, S4.P5, paragraph 'The gate's baseline has 20 lists in seven files', change 'Five ask for something no set names' to 'Eight ask for something no set names', and put the three lists of HELD alone into the list itself in place of the sentence 'So do the lists of HELD alone'. All three are in lib/background-jobs/queue-service.ts: the `held` entry of the absorbs rules (ABSORBING_STATUSES), the held jobs the embedding batch adds to its list, and a chat's held portraits (findHeldAvatarRefreshes). The other 12 leave FAILED out. Check the numbers against the baseline in __tests__/unit/architecture/job-status-sets.test.ts first, in case a row has shrunk it. No test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S4.P32 Cases left by S4.P1

Flags: none. Needs S4.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S4.P1. In lib/memory/maintenance/scheduler.ts, runScheduledMemoryMaintenance, change the comment 'Live characters holding memories, by owner: each owner's in-flight jobs are read once.' to 'Live characters holding memories, by owner.' No test and no change of behaviour.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S4.P33 Cases left by S4.P2

Flags: none. Needs S4.P2.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S4.P2. Find out whether a result the job child has already sent can be lost when the child is stopped for a hold (withJobsSuspended, drainChild and the stop of the child in lib/background-jobs/host/). Write an integration test with the real child or its stand-in: the child sends a result and is told to stop in the same tick; the job must end completed with its writes applied, or the comment on drainChild is wrong and must say what is dropped and why that is safe (the job is retried, and its writes were never applied). If a result can be lost while its writes are applied in part, that is a fault: give it a failing test and mend it here.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S4.P34 Cases left by S4.P28

Flags: B. Closes L401. Needs S4.P28.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L401** (a fault; its test fails first, and it gets an issue). From S4.P28. In lib/system-tools/tasks-queue.ts, getJobTypeName keeps a Record<string, string> that falls back to the raw type, so the Tasks Queue card shows codes for every type it leaves out: EMBEDDING_REAPPLY_PROFILE, WARDROBE_ITEM_IMAGE_GENERATION, WARDROBE_OUTFIT_ANNOUNCEMENT, MEMORY_MAINTENANCE, MEMORY_REGENERATE_CHAT, MEMORY_REGENERATE_ALL, AUTONOMOUS_ROOM_TURN, AUTONOMOUS_ROOM_SCHEDULE_TICK, CARINA_MEMORY_EXTRACTION, ESTABLISHED_FACT_MEMORIES, CHARACTER_HEADSHOULDERS_BACKFILL and REGENERATE_CONVERSATION_SUMMARIES. Make it a total Record<BackgroundJobType, string>, as job-lanes.ts and activity-kinds.ts are, so that a type without a name is a type error, and give each a readable name. In the same file estimateTokensForJob falls to a default of 500 tokens for unlisted types; list the ones that call no chat model (for example ESTABLISHED_FACT_MEMORIES and EMBEDDING_REAPPLY_PROFILE) with the zero cases. Test that must fail first, beside __tests__/unit/lib/system-tools/tasks-queue-claim-order.test.ts: for every value of BackgroundJobTypeEnum the listed job's typeName is not the raw type.

2. From S4.P28. In help/system-tasks-queue.md, section 'When a task times out', widen the second bullet of the closing list so that it also covers the unmasking job, whose error reads 'The memory of an unmasking was not saved for N of M characters: ...' (lib/background-jobs/handlers/disguise-reveal-memories.ts): for example, 'An error that says new memories could not be embedded, or that the memory of an unmasking was not saved because embedding failed, is about your embedding provider.' Keep the reason in the sentence, because that job also reports a failed read or admission with the same opening words. Plain voice, following docs/developer/rules/help-docs.md. If S4.P14 has landed, check first what the page and the error now say. No test beyond the help checks.

3. From S4.P28. In docs/developer/BACKGROUND_JOBS_CHILD.md, 'Priority lanes', change the end of the `conversation` row from 'Carina and established-fact memories' to 'Carina, established-fact and unmasking memories': DISGUISE_REVEAL_MEMORIES is in that lane (lib/background-jobs/job-lanes.ts). If S4.P9 has already rewritten the table, check that the type is named there. No test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S4.P35 Cases left by S4.P30

Flags: B. Closes L408. Needs S4.P30.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L408** (a fault; its test fails first, and it gets an issue). From S4.P30. refitInHand (lib/embedding/builtin-refit-policy.ts) and enqueueMismatchedReindex (lib/startup/reconcile-embedding-dimensions.ts) take any pending or running EMBEDDING_REFIT or EMBEDDING_REINDEX_ALL as covering the work, whatever its payload.profileId. Since S4.P30 a reindex for a profile that is not the default ends without effect, and a refit of one rebuilds only its own vocabulary, so the default's due refit or mismatched-vector repair is skipped until a later check or the next start; a forced refit after an import is dropped in the same way by a pending refit of another profile. Give refitInHand the profile id and count only jobs whose payload names it, and compare payload.profileId with the default in enqueueMismatchedReindex. Look at every unfinished job there and not only the last 10 of the type. Tests that must fail first, in builtin-refit-policy.test.ts and reconcile-embedding-dimensions.test.ts: with a pending job for another profile, the default's refit (due, and forced) and its mismatched-dim reindex are enqueued; with one for the default they are not. S6.P2 names the dimension reconcile only as an allowed caller of its door and changes neither check.

2. From S4.P30. In handleMemoryRegenerateAll (lib/background-jobs/handlers/memory-regenerate-all.ts) both calls of enqueueMemoryRegenerateChat pass { keepWaitingPayload: true }, and no test fails if either loses it. In memory-regenerate-unreadable-chat.test.ts, which runs the handler with that enqueue mocked but reads only the first argument, add a case with one chat that reads and one orphaned chat id that still has memories, and expect every call's second argument to be { keepWaitingPayload: true }. Check that it fails when the flag is removed from either call.

3. From S4.P30. Since S4.P30 the only success case of the full-scope reindex action expects invalidatedCount: 0, with no status row present, so it would pass if the invalidateAllEmbeddings call in the reindex action (lib/profiles/routes/descriptors.ts) were removed. In the 'asked for by hand' cases, create one embedding status row for the default profile that is not PENDING, press reindex at full scope, and expect invalidatedCount: 1 and the row PENDING; with scope mismatched-dim the row must stay as it was. Check that the first case fails without the call.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Gate | Phase | Fails on |
|---|---|---|
| the mapped types and `job-definitions.test.ts` | P9 | a type or payload field with no rule; a handler in the wrong process |
| `blob-write-over-pending-change.integration.test.ts` | P27, until P20 | a tool's bytes written over a file that is still to be moved or deleted |
| `job-status-sets.test.ts` | P5, empty by P13 | a status list written by hand |
| `always-writes.test.ts` | P7 | a failure mark or usage write that a throw loses |
| the sealed buffer | P7 | a write made after the flush, under test |
| `commit-needs-the-claim.integration.test.ts` | P10 | any write applied for a row that is not claimed |
| `job-enqueue-chokepoint.test.ts` | P13 | a second way into the queue |
| `job-child-imports.test.ts` | P18 | the child loading tool handlers, the orchestrator or the core's write side |
| `child-refuses-document-writes.test.ts` | P18, P25 | a document, store-backed or memory write from the child |
| `job-child-branches.test.ts` | P20 | a new `isJobChild()` in domain code |
| `memory-window-chokepoint.test.ts` | P24 | a cursor moved outside its window |

Queue and commit tests use real SQLite (`startRealInstance` in `__tests__/helpers/real-instance.ts`), because what they check is what the database holds after a failure. Mocked repositories stay for the handlers' own decisions.

Live passes on V4test: P2 (a replace restore with jobs waiting), P16, P17 and P23 (stop the server during a staleness review) may be deferred. P18's measurement may not.


### S4.P36 A chat returned to Moderated ends its unfinished danger checks

**Flags B. Needs S4.P6. Closes #1665 (item 1). Size small, risk low.** The owner's ruling, 2027-01-01.

- What: when a person returns a chat to Moderated (`applyConciergeFlip`), that chat's waiting and running `CHAT_DANGER_CLASSIFICATION` jobs are ended in the same act, before the state is written. A check that is already running and ends later applies nothing: its verdict is not stored for that chat, and the chat is not moved. The next scheduled danger scan classifies the chat afresh if it is due.
- This also closes the smaller window S4.P6 opened: a late verdict that commits between the clearing of the old one and the write of Moderated.
- Test first: with a real instance, a check is running for a chat; the chat is returned to Moderated; the check then ends with a dangerous verdict: the chat stays Moderated and carries no verdict. The same with the check still waiting in the queue. A check for another chat is untouched. A flip to Unmoderated or Locked ends nothing.
- Every way in keeps the rule: it lives in `applyConciergeFlip`, the door the sidebar, the API and any tool share.
- Docs: `rules/concierge-and-images.md`, `BACKGROUND_JOBS_CHILD.md`, `help/the-concierge.md`, CHANGELOG.

## 8. Decisions

**The owner's, 2026-12-28:** D1 (commits on main; P10, P17 and P23 stop for a second reader and the owner), D2, D3 (an issue per item once its test fails), D4, D5 (rooms in the server, a cap of 2 to themselves, loop delay measured before any overlay is deleted), D6 (a failed read is never "gone"), D8 (a cut-off background answer fails and is retried), D12.

**Settled in this spec:**

1. **Three types move and no more** (overrule before P16). They are the ones that write documents through tools. The rest read, think and write once.
2. **Rooms have a cap of 2 to themselves, and the other server-run types share a cap of 1** (before P15). Two sweeps can then not stop every room, nor two rooms every sweep. Neither is a setting yet.
3. **Suspend the processor around a wipe; no data epoch** (before P2). With the child gone and its messages read, there is nothing left to stamp.
4. **No migration.** No `dedupeKey` or `serialKey` column and no unique index (before P11). The parent is one thread and decides in one synchronous transaction, so nothing can slip in. A unique index would also refuse a legal state: a job being retried beside a newer one waiting.
5. **A replace restore and Delete All Data drop every waiting job** (before P2). They were asked for by the data being removed.
6. **Always-writes go at once, one message each**, not in a second buffer sent with the result (before P7). A buffer would still be lost when the child is killed. The stamp of an API key's use is one of them, like the usage counts.
7. **The main transaction is the outermost; the siblings commit inside it** (before P10). Completion must come first, and a sibling's failure must still stop the main commit.
8. **FAILED counts as waiting** (before P13).
9. **A new request waits for the running one of its subject** (before P11). The alternative, letting both run and refusing the older result, pays for a picture nobody sees and needs a stamp on every binding.
10. **An embedding outage withholds the window and the job waits up to 24 hours without spending attempts** (before P3; the 24 hours before P14). Keeping the text in a waiting table was the alternative. It is a second home for memories that every reader would have to know of.
11. **With no embedding set up, extraction does as it does today** (before P3). Withholding for ever would call the model again and again.
12. **A passing failure is marked on the last attempt only, and the repair goes by the kind of error** (before P7).
13. **Stop ends a room's turn at once and keeps what was said; Pause and taking a character let it finish** (before P17). Stop then means the same everywhere, and the help page promises only the other two.
14. **A turn that fails keeps the tools' effects** (before P17). It follows from D5, and is already so in the Salon and in folder-backed stores.
15. **The two file-loss bugs are closed early by a refusal, and the tools work together only once the turn has moved** (before P27). Until P17 a character is told to use another path or wait for its next turn. If a 5.0.x release is wanted first, P27 can go on `bugfix` as it stands.
16. **250 ms is the line for the measurement** (before P18).
17. **The child's document and store-backed writes throw; they are not logged and dropped** (before P18).
18. **The window's durable note is on the job row, not in a new table** (before P23). It is in the same database and lives as long as a retry can come.
19. **All memory writes leave the child now**, whatever becomes of S7 and S12 (before P21).
20. **A fold's new vector comes from a job** (before P23). Until it runs, the row keeps the vector of its older text.
21. **Hooks are names in the table** (before P9), so the table can be imported from both processes without their services.
22. **The two store-backed updates left in the child become host calls; their handlers stay there** (before P18). Each makes one write after a long model call, which is the shape the child is for.

**The owner's, 2027-01-01.** A chat that is returned to Moderated ends its own unfinished danger checks, though that drops queued work (S4.P36). Before, a check still running stored its verdict afterwards and moved the chat back to Unmoderated.

## 9. Outcome

### S4.P36 — 2027-01-01

Item 1 of #1665 was reproduced, with the check running while the chat was returned to Moderated, on a real database and through the real dispatcher, and is fixed. Nothing was struck. It has no ledger item.

Landed as `BackgroundJobsRepository.deleteUnfinishedOfChat` and `startAfresh` in `manual-flip.ts`. Every unfinished status counts, paused and held jobs included. The tests are in `return-to-moderated-ends-danger-checks.integration.test.ts` and `manual-flip.test.ts`.

**What makes a late result apply nothing** is that the job's row is gone. Its completion is the first statement of the transaction its writes land in; it changes no row, and the whole batch is dropped: the verdict, the system event, and the commit hook that would move the chat. What the call cost is recorded all the same. Nothing new is stored on the chat.

Departures:

- **The jobs are deleted and not marked as cancelled.** `cancel` refuses a running job. A running job marked DEAD on its last attempt would also count as a failed check of the chat (`findDangerClassificationRecords`), and hold back the scan.
- **The whole return takes one turn on the main connection.** Ending the jobs is not enough for a check whose batch is being applied: its row says COMPLETED, its verdict is not written yet, and the return's own writes would land in that transaction before it. The other transitions take no turn of their own, as before.
- **Jobs that cannot be deleted stop the return.** The request fails and the chat stays as it was.

**When the scan takes the chat again.** Not by itself. The return stores "not dangerous" with no message count, and the scan chooses a chat that has no verdict, or a safe one with a count that the chat has passed since. So a returned chat is due only after another check has judged it. That check comes from a reply, if the chat has a summary or a scenario, from a new summary, or from `reclassify-danger`. It reads the chat afresh, and it may move the chat.

The ways in: of the callers of `applyConciergeFlip`, only `PUT /api/v1/chats/[id]` (the sidebar and the API) asks for Moderated. A new chat skips the call for Moderated, the refusal ledger and the classifier's switch ask for Unmoderated, and no tool calls it.

Of the rest of #1665:

- **Item 2 is left.** `setConciergeMode` still answers false on a failed statement as on a miss. When it fails on a return, the chat stays Unmoderated or Locked with its checks ended and its verdict cleared, and the request answers as if nothing were wrong.
- **Item 4 is left.** A request for Moderated on a chat that is Moderated already is still a no-op: it clears no waiting verdict and ends no check.

Left, and not part of #1665:

- **A summary job that is queued or running at the return chains a check of its own** when it ends. That check did not exist at the return, so it is not ended, and it may move the chat with no new message in it.
- **A returned chat with neither a summary nor a scenario is not read again until it has a summary**, since a reply queues no check for such a chat and the scan passes it over.

### S4.P6 — 2027-01-01

L077 was reproduced, with the statement that moves the chat made to fail on a real database, and is fixed. Nothing was struck.

Landed as `awaitsClassifierSwitch` (`lib/concierge/chat-override.ts`), `storedVerdict` (`classifier-switch.ts`) and a step at the start of the scheduled danger scan, before it chooses the chats to classify. A chat whose server stopped between the commit and the move is covered too. The tests are in `scheduled-danger-scan.test.ts` and `danger-verdict-applied-later.integration.test.ts`.

Departures:

- **"Not Moderated by the operator" is not a condition of its own.** A Moderated chat has no provenance, so the row cannot say it. What says it is the cleared verdict.
- **`applyConciergeFlip` clears the verdict and the refusal ledger before it writes Moderated.** It cleared them after. A failure between the two would have left a Moderated chat with its old verdict, and the new step would have undone the operator's choice. If the verdict cannot be cleared now, the operator's request fails and the chat stays as it was.
- **`maybeSwitchAfterClassification` asks `awaitsClassifierSwitch` of the chat it reads again**, and no longer only whether it is Moderated. So a verdict that the operator cleared after the scan, or the commit hook, had it in hand moves nothing.
- **The announcement from a stored verdict names the categories and the overall score alone.** The row does not keep the categories' own scores, the threshold or the classifier. `threshold` and a category's `score` are optional in `ConciergeDangerDetails` for this.
- **Each move takes a turn on the main connection.** The commit hook is kept out of other transactions by the apply chain, and the scan is not in it.

What it does in each case: a check that failed stores no verdict, so a retried job applies one verdict once. The commit hook and the scan can both hold a verdict for a chat; the move is a compare-and-set, so one of them moves it and announces it. A move that fails is tried at every scan, at the cost of a few statements and no model call. With the summary classifier off, a waiting verdict stays where it is. Locked, Unmoderated by hand and a return to Moderated are left alone.

Left:

- **A check that is running when the operator returns the chat to Moderated.** Its verdict is stored when it ends, on a chat that is Moderated again, and moves it, as before this phase. Nothing on the row tells that verdict from one asked for afterwards. Ending the chat's unfinished `CHAT_DANGER_CLASSIFICATION` jobs at that flip would close it, since a job without its row applies nothing.
- **`resetModerationRefusalLedger` logs a failure and goes on**, so a return to Moderated can still keep its old count, and the next refusal then moves the chat.

### S4.P22 — 2026-12-29

L081 was reproduced and is fixed, and so is the candidate "a memory whose vector was refused is still marked embedded". Nothing was struck.

Landed as `storeMemoryVector` (`lib/memory/index-store/store-vector.ts`), with the host call of that name. It writes the vector on condition of the text, tells the child to drop its copy of the index, and answers whether the vector landed; the embedding job marks the memory only on a yes. `upsert`, `indexInserted`, `setTier`, `demote` and `remove` of `memoryIndex` throw in the child. S6.P25 finds that done.

Departures:

- **The maintenance job of the test could no longer show the fault**, since P21 took its last buffered write away. The tests use what was left: a retirement in the child (a reread, a chat's rebuild, a scene close) and the embedding job. The cases of the job are in `memory-vector-stored-by-the-parent.integration.test.ts`, and those of the index in `memory-index-and-retire.test.ts`.
- **`retireMemories` still runs in the child until P25.** There it buffers its row writes as before and leaves the cache alone, which the dispatcher drops after the batch. Its tier move goes through `bufferTierMove`, beside the index; P25 removes both branches and that function. A test holds it to the one caller.
- **The parent's patch has a method of its own**, `memoryIndex.takeParentPatch`, because `indexInserted` throws in the child.
- **The write takes a turn on the main connection.** The vector used to land in its own job's transaction. Written at once and without a turn, it could join another job's batch and be undone with it, after the job was told that it had landed.
- **The tier in the cache is the row's**, and no longer the one the job had read before it called the provider.
- **The inline backfill uses the same function.** It had never told the child of the vectors it wrote.
- **A job that has lost its claim does not mark its text as failed**, not even on its last attempt.

What the check does to other requests: a refused vector is not tried again. The status row stays as it was, so a memory edited during a re-embed counts as pending until the next full one, although the edit normally wrote a vector of its own. A vector that landed stays when its job fails afterwards, and the retry writes it again.

Left:

- **A conversation chunk or a document chunk is still marked embedded when its vector was refused.** Their writes are conditional too, but buffered, so the handler cannot know. The new text of such a chunk has a job of its own, which marks it rightly when it ends.
- **A fold that changes a memory's text and then cannot embed it** leaves the old vector under the new text, and queues nothing. An embedding job refused because of such a fold leaves it so too. P23 makes the fold's re-embed a job.

### S4.P15 — 2026-12-29

Landed as §5.8, without moving a type: `server-runner.ts`, the two registries, the two caps, the three drains, the clean context and the loop-delay line. It closes no ledger item, and nothing was struck. The tests are in `server-runner.integration.test.ts`, where a room's turn and a history's sweep are borrowed as test-only server types, one for each pool.

To move a type (P16, P17): write `MergedJobDefinition<…, 'server'>` and `runsIn: 'server'` in its definition and move its line from `child-handlers.ts` to `server-handlers.ts`. Until all three are done it does not compile. Moving a turn back is the same three edits and not one word.

Departures, with §5.8 corrected where it said otherwise:

- **The jobs in the server are in the runner's own state** (`processSingleton`), and the in-flight map keeps holding the child's jobs only. Nothing that is done for a lost or restarted child had to learn the difference. The module-state allowlist is unchanged.
- **The clean context is taken when `server/main.ts` loads**, not when the dispatcher starts. The dispatcher is started by whatever asks first, which can be a reply, the unlock request or a job's enqueue, so its snapshot would hold that caller's scopes. A test starts it inside a run id.
- **A handler that does not stop keeps its slot and its subject**, and `suspendProcessor` answers false for it, so a wipe is refused. The spec only handed its job back. In the child it would have been killed; here its writes would have gone on beside the retry, or into the new data. This is why `job-definitions.test.ts` requires a `serialKey` of every type in the server.
- **Nothing is claimed for the server while the instance is locking.** The claim would spend an attempt on a job that may not begin, and a turn has only one. A lock that comes between the claim and the start puts the job back as it was.
- **A drain waits for a claim that is being made**, and a start that is asked for in mid-drain waits for the drain, so its jobs are not told to stop with the old ones.
- **A handler that caught a stop and returned has failed**, when a call of its run was cut short (`wasCurrentRunInterrupted`).
- **`runStoppable` has a new option, `stopOn`**, which a drain fires. A run begun inside such a run is stopped with it. So a room's turn, which is a run of its own inside the job, hears a drain.
- **The runner does not import the dispatcher**, which would have been a new import cycle: it is given a `ServerJobQueue`. The limits and reasons of a stop are in `stop-limits.ts`, for both processes.
- **The server's handlers are provided and not imported** (`handlers/registry.ts`). The child's graph reaches the dispatcher through the queue service, and a lazy import would have put them back in it, which P18's gate forbids.
- **`handlers/index.ts` is gone**, so six existing tests changed: five name the new path, and `job-definitions.test.ts` has the split's cases. No other expectation changed.
- **The notices of calls skipped for size** are posted after a job here as in the child. One that fails is logged and does not fail the job.

From the coordinator's notes: the delay is measured with `watchEventLoopDelay`; the handler is marked open once, under its bare type (`operation: false` on the run); no read was made strict, so no count changed.

Left, for the rows that move a type:

- **P17:** a stop is noted on the innermost run. A turn's stream is a run of its own, so the job's run does not learn that the stream was cut short, and a turn that returns normally after a lock or a drain is recorded as completed. P17 has to leave its room Paused.
- **P16 and P17:** deleting the row of a job that runs in the server does not stop it. Its end is then recorded nowhere, and what it wrote stands.
- **While there is no job child, nothing is claimed for the server either**: for the five seconds before a crashed child is started again, and for good once it has crashed too often. That is as it was for a room, whose turns ran in the child.

### S4.P21 — 2026-12-29

L079 and L080 were reproduced, for a run in the job child and for one in the server, and are fixed. Nothing was struck.

Landed as §5.10 in `lib/memory/maintenance/apply-tiers.ts`, with the host calls `demoteUnderCap` and `retireExpired`. A maintenance job buffers no write any more. The job child reaches them through `callParent`, so the layer baseline does not grow.

Departures:

- **The plan sends each row's count, and the demotion no `plannedAt`.** "Reinforced after `plannedAt`" cannot be read from the row: admission sets `lastReinforcedAt` to the date of the line the observation came from, which for a live turn too may lie before the run. The count only grows, and the run's own folds are in the copy it plans from. `retireExpired` keeps `plannedAt`, as the moment its window is measured from.
- **The demotion is one statement** (`updateTierWhereDemotable`, through the new `memoryIndex.demote`) and not a read followed by a write. A hand edit does not take the admission lock, so a keystone could have been marked between the two. The retirement reads again and then calls `retireMemories`.
- **The cases on changed rows are in an integration test**, `maintenance-tiers.integration.test.ts`: the rule is in SQL, which `run-maintenance.test.ts` mocks. That file has the report's numbers.
- A demotion whose write failed was reported as done, because `updateTierBulk` answers 0 for it. It now fails the run.
- The fence on owed Commonplace files sees the two new methods.

What the check does to other requests: a row it leaves alone stays hot, so the character can be over the cap by that many until the next run, which plans afresh. The report counts what moved. A job that fails keeps the work its phases did. It is not retried (`maxAttempts` is 1, since a rerun pays for the consolidation calls again), so the next run plans from there. A demotion that fails also ends the run before its retire phase.

Left:

- **A keystone marked in the moment of the demotion.** `updateMemory` reads the tier, counts the subject's keystones and then writes. A demotion between the read and the write leaves a cold keystone. The gap is a few milliseconds.
- **A memory whose importance is raised by hand during a run** can still be archived: the check asks for the kind of row and its count, not for the score again.
- **`scrubDigestLinks` sends the members of a deleted digest cold from a list read earlier**, and in the job child that write waits for the end of the job. One promoted in between goes cold again. P25 takes these writes out of the child.

### S4.P11 — 2026-12-29

L063, L067 and L075 were reproduced and are fixed. Nothing was struck. The candidate about a job that this build cannot read was reproduced as well: an unknown type and damaged JSON made the queue answer as empty, and a payload without its fields went to the child.

Landed as §5.3: the claimer passes over a job whose serial key is busy, gives up an unreadable row at the first look, and goes on. The rules are `claimRules` (`lib/background-jobs/claim-rules.ts`), since the repository does not know the definitions. The elder-sibling guard, `findOtherRunningMaintenance` and `MAINTENANCE_DEFER_MS` are gone. The tests are in `one-job-of-a-subject.integration.test.ts`.

Departures:

- **The test is an integration file** and not `serial-keys-real-sqlite.test.ts` among the unit tests. It runs the real dispatcher on a real instance, like P10's.
- **A subject stays busy while a finished job waits to be applied**, not only while it is in flight. Otherwise the next job would read the state from before it. The claim loop is woken after that, no longer inside it.
- **A failed job is covered when a job of its key is about to be claimed**, not when it fails and not when a request arrives. A job also fails by the start-up reset and the stuck sweep, and in the job child a merge into a failed job would be a buffered write that can miss unseen. So a request beside a failed job still gets a job of its own, which is due at once with fresh attempts and takes the failed one's place as it is claimed. Until then the failed one is listed.
- **The newer job takes over what the failed one was asked for**, through `combine`: a reroll, or a render that embeds everything, would otherwise be lost with the row.
- **`coversFailed` is set for every merging type with a serial key and more than one attempt.** A test in `job-definitions.test.ts` holds the rule.
- **A room's turn now merges into a waiting turn of the same run** (it was `neverMerged`). Without the guard, Pause and Resume in mid-turn would have left two turns waiting, the one from Resume and the one the ending turn queues, and each would have gone on queueing its own next one.
- **Two more types have a serial key**: the picture of a wardrobe item, which binds the last one to finish just as a portrait does, and the notice of a change of clothes.
- **The claim is not synchronous yet**, because the queue's synchronous forms are S3.P15's. It holds the queue's turn on the connection, and every step is a compare-and-set, so a change made in between leaves the row for the next look.
- `claimNextJob` can be called without rules, which only tests do.
- Fixtures of five older suites changed, and no expectation: they queued payloads their type cannot run, several jobs of one chat that were to run or wait independently, or two turns of one run.
- Two tests of the removed maintenance guard in `ledger-and-triggers.test.ts` are now one: the handler runs what it is given, and two runs of one character have one serial key.

What the wait does to other requests: a job of another subject is claimed past a blocked one, whatever their number. A request for the same subject waits at most until the running job ends, fails or is handed back. A handler that never ends keeps its subject until the child is stopped, as it keeps its slot today.

Left:

- **A failed job of the same subject and another merge key** is still retried after a newer one: an ordinary backdrop after a "Try uncensored" one, an automatic portrait after a manual one. A fold must not cover a failed whole summary, so the serial key cannot decide it. P13, which settles what a failed job does with a request, should say it for each type.
- **A portrait chosen by hand while one is being drawn** is replaced by the drawn one when that is done. The same goes for a disguise put on meanwhile, which binds its face through the same door (`setChatAvatar`). Neither asks for a job, so no key can order the two. The binding would have to check that the face is still the one the job began with. To be filed.

### S4.P12 — 2026-12-29

L064 and L078 were reproduced and are fixed. Nothing was struck.

**A host call names its job (L078).** Landed as §5.12. `callHost` sends `claim: { jobId, attempts }`, and `dispatchHostRpc` asks `backgroundJobs.isClaimed` before it does anything. The refusal reaches the handler as `JobNoLongerClaimedError`. The gate is `host-call-needs-the-claim.integration.test.ts`, which runs the real child entry, client, host and dispatcher.

- The claim is in a scope of its own (`runWithJobClaim`, `lib/background-jobs/job-claim.ts`), which `child-entry.ts` opens, and not in the proxy's `JobScope`. Domain code loads `callHost` from the server's graph too, and the proxy stays out of that.
- The question is asked under a turn on the main connection, so a delete that another job's batch may yet undo is not believed. A read that fails refuses the call as a failure and not as a lost claim.
- A call made outside a job is not sent.
- `dispatchHostRpcUnsafe` answers without a claim, for the tests of the methods themselves. A fence beside the one for `applyWritesUnsafe` keeps it out of the server's code. The 17 test files that call it changed by that name, and one of them by a type.

What the refusal does to other requests: a job handed back is run again and makes its calls under its new attempt. A handler that treats a failed host call as passing (held letters, the rate limit's count) goes on as it does for any other failure, and its batch is refused at the end.

**A rebuild replaces the last one (L064).** `backgroundJobs.deleteChatExtractions` is buffered before the wipe and lands in the transaction that queues the new jobs. The test is `memory-regenerate-chat.integration.test.ts`. Departures from the phase's text:

- **It takes the lines the job read, and no `exceptPass`.** The delete lands some time after the transcript was read. "Every unfinished extraction" would also have removed the job of a turn begun in that time, which none of the new jobs covers. So a turn's job goes when its opener, or the line that closes it, is among those lines. No date is compared.
- **A ranged episode job stays when the rebuild does not read its stretch**, which is when a later close stands and the episode pass resumes after it. Nothing would write those episodes again.
- **"Its own job left out" needs no rule**: the job is a `MEMORY_REGENERATE_CHAT` and the delete takes extractions only.
- A chat that is gone loses its extractions as well, all but a scene close's.

What it does to other requests: a second press while the first regeneration still waits or runs is taken in by it, as before. A live turn's job that goes was counted against the hourly limit, and the rebuild's job in its place is not.

Left:

- **A memory admitted while a single chat's rebuild is being worked out.** The job lists what to wipe in the child, and its deletes land when it commits. An extraction of the chat that runs meanwhile still holds its row until then, so a memory it saves between the two is in no list and stays beside the rebuilt ones. P25 ends this: `rebuildChatMemories` removes the jobs, wipes and queues in one transaction. Regenerate all does not have the gap, since the rows go before any chat's job starts.
- **A host call that had passed the check when the row went** is finished. For memories P23 asks again inside the transaction that writes.

### S4.P4 — 2026-12-29

L065 was reproduced, for an established fact and for a scene close, and is fixed. Nothing was struck.

Landed as planned: both give every holder its try and then throw when one missed out for a passing reason. A close throws before it retires an episode or moves the cursor.

Departures:

- The rule is one function and not two copies: `admitConfirmedText` (`lib/memory/admission/confirmed-text.ts`). P28 had written it for the unmasking first, in its handler, so that handler calls the function too. A fence in `admission-confirmed-text.test.ts` refuses `admitCandidate` and its halves in the job handlers, `lib/scene-close/` and `lib/disguises/`.
- A read or an admission that fails is a passing miss, as in P28. The fact's chat and transcript and the close, its chat and its transcript are read in the strict scope. A failed read of any of them ended the job as done, which is the same loss.
- A holder whose row is damaged is dropped, not tried again: it would have kept a close from ever finishing. This holds for the unmasking as well, which tried it three times.
- "Counts nobody twice" also holds after a restart of the server, which empties the parent's record. The holder's own rows are asked first, by the line and the close they are stamped with. That is asked on the first attempt too: a fact edited while its job waits for a retry gets a second job, and the two would have counted the new text twice.
- The case on real tables for the fact is a file of its own, `established-fact-memories.integration.test.ts`.
- The read of the chat's memories, which finds the episodes a close replaces, fails the job as well, before anything is admitted. It was a warning, and the replaced episodes then stayed beside the close's memories for good.
- A retry leaves the memories an earlier attempt wrote for the same close out of the fragment linking. They are found by their `sceneCloseId`. A first attempt never met them, because it had not written them yet.

What the change does to other requests: the same fact posted twice is still two observations. If the first try of one was counted on an older memory in other words and the server restarts before the retry, it is counted once more. A close's last attempt throws like the others, so a witness who was admitted keeps the automatic episodes beside the close's memory, the cursor stays, and the daily catch-up writes episodes of the stretch. That is more than before for the admitted, and it leaves the others with something. Three attempts take about three minutes; an outage that lasts longer still loses the memory, until P14 makes the job wait.

Left: a close can be removed while its job waits for a retry, since `isSceneCloseJobInFlight` asks for pending and running jobs only. The retry then finds no close and ends. Only a retry that starts in the moment of the removal could write memories for a close that is gone. P13 decides which statuses that question counts.

Also left, for P24, which changes the same pass: a failure to retire the replaced episodes, or to move the cursor after them, is still a warning, and the job completes. The episodes then stay beside the close's memories, or are written again for the stretch. A retry would now be safe, but its last attempt needs an answer: failing there drops the retirement that did succeed.

### S4.P10 — 2026-12-29

L073 was reproduced and is fixed: after Stop Queue, a crash's hand-back and a development restart, for a deleted row, and with a message that names no attempt. Nothing was struck.

Landed as §5.4: `applyUnderClaim` (`job-dispatcher.ts`) opens the main transaction, completes the row as its first statement, and commits the mount index and the LLM logs inside it. `ClaimLostError` ends an apply without a claim: nothing is written in any database, no commit hook runs and no failure is recorded. A job that wrote nothing gets the same check. The turns of the databases a batch writes to are all taken before `BEGIN`, since a wait inside would let another write join the transaction.

**What had been left for this row**, all in `commit-needs-the-claim.integration.test.ts`:

- **A completion that raises** (from S3.P1) leaves nothing in the main database. Its test failed first.
- **A result that waits behind another apply** (from S3.P1). Its job is kept in `settling`, and the stuck sweep leaves out both sets. Its tests failed first: with attempts left the job was failed and then claimed again, and on its last attempt it ended DEAD.
- **Two full re-embeddings at once** (from S4.P5 and S4.P30). For the same profile the test failed first: the older one, ending last, deleted the newer one's jobs and queued its own. With the default changed in between, the test passed before, because `requireStillDefault` (S14.P30) already refuses the older one's batch, so it is a regression test. The claim check now ends both before that is asked.
- **The claim loop** asks again after each wait. It claims nothing while there is no child, which `startDispatcher` is now told how to ask, and arms no wake-up after a stop. The tests for the last two failed first. In practice the dispatcher is stopped as soon as the child's exit is seen, so a user is unlikely to have met either.

Departures:

- **A room's turn makes its main writes first**, then the stores' best-effort, all inside the main transaction. In the order of §5.4 a failed main write would have left the stores' changes standing, and a turn has no retry. One gap is new: if the main `COMMIT` itself fails, the document changes of a turn stand without it.
- **`apply-does-not-undo-other-jobs.integration.test.ts` was edited**, though §6 says that it passes unedited. Its watcher failed on every completion inside a transaction, which this row requires. It now passes one that is the first statement since `BEGIN`, and still fails on any other. No case or expectation changed.
- **A hand-back of several jobs takes one turn for all of them.** With one each, a late result could still complete a job whose turn had not come, and the room of that turn was then paused as failed. Its tests failed first.
- **A result that names no attempt, of a job nobody tracks, is dropped.** The row may be running another attempt by then. The child always names one.
- **The Commonplace files that a batch's deletes owe** are noted inside the main transaction, after the claim, so that a refused batch leaves no note.
- **What follows the commit can no longer fail the job.** It is logged.
- `applyWritesUnsafe` is left as the tests' way to run an apply with no row. A fence in `connection-turn.test.ts` keeps it out of the server's code.
- S3.P4 has not landed, so the body is not behind its door yet. That row now has one main transaction to move (`inMainTransaction`) and one for each sibling (`replayInTransaction`).

What the check does to other requests: a job handed back is run again and brings its own writes. A result on time is applied as before.

**What the check does not cover.** Only the batch sent at the end needs the claim. A host call (`admitMemory`, `applyConsolidation`, `writeCharacterAvatarToVault`, `storeFoldedSummary` and the others in `host-rpc-dispatcher.ts`) and a write that travels at once are still carried out for a job that has lost its row. So an extraction that runs on after Regenerate all still saves each memory it forms, and the fresh sweep wipes it. That is S4.P12's.

### S4.P9 — 2026-12-28

Landed as §5.1: `lib/schemas/job-payloads.ts` with a schema for each of the 26 types and `JobPayloads`; `lib/background-jobs/definitions/` with a definition for each; `enqueue` as the one way in, which the named functions call; and the gate `job-definitions.test.ts`, which changes every payload field of every merging type and compares what the merge does with what `fields` says. It also fails on a call of `enqueueJob` or `enqueueDeduped` outside `queue-service.ts`. It closes no ledger item, and nothing was struck.

**What had been left for this row:**

- **`scope`** takes `characterId`, and §5.1 says so.
- **`EMBEDDING_GENERATE`'s `profileId`** is `{ kept: '<reason>' }`, a value of `fields` that carries its reason. It replaces `'looked-up-when-run'`, which no field needed.
- **`DISGUISE_REVEAL_MEMORIES`** has its definition, and its payload type moved. `RevealMemoryRequest` is now another name for it.
- **A fold's flags.** This is a fault, and its test failed first. A regenerate's continuation that met a waiting continuation of the daily sweep at the same cursor was absorbed by it and lost `ignoreIdle` and `backfill`. A waiting fold catch-up now gains either flag from any request for the same stretch, one made with `keepWaitingPayload` too, and never loses one. A waiting turn keeps its own `backfill`. `keepWaitingPayload` still holds back the profile. `combineOlder` is how the rule says so. The test is `fold-continuation-keeps-its-flags.integration.test.ts`.
- **The same fault in the other request made by hand**, `enqueueWholeChatCatchups` (the SillyTavern import and `queue-memories`). It asked for a waiting catch-up again with that job's own payload and a new profile only, or not at all when the profile was the same, so the merge rule never saw the flags. It now asks with both flags, and leaves the waiting job alone only when the rule says it would gain nothing. Its tests failed first. They are in `sillytavern-observations.integration.test.ts`, where one expectation also changed: it held the old behaviour, a waiting job that took the profile and not `ignoreIdle`. That is why a row flagged n edits that test.
- **`MEMORY_REGENERATE_CHAT`** gives the whole reason for the fan-out's `keepWaitingPayload`.

What the flags do to other requests: a sweep's own catch-up that has gained them reads on although the chat is in use, as the person asked. A request without the flags is absorbed as before.

Departures from §5.1, which is corrected where it gave another shape:

- **`absorbs`** keeps the names `'pending'` and `'active'`, which the code, the rules and the tests use, and can depend on the payload, as it does for an extraction and an embedding. `'held'` is not in the table: a request written `HELD` is taken in only by a held job, whatever its type, and `enqueueDeduped` decides that.
- **`fields`** is asked only of a type that merges. For one that never does, `neverMerged` covers the whole payload.
- **`coversFailed`** waits for P11. `serialKey` is there with the values of §5.3 and is not read yet; an extraction's stays null until P26.
- **The hook functions stay in `job-dispatcher.ts`** and there is no `job-hooks.ts`. The pause of a failed turn's room goes through `inQueueTurn`, which a fence keeps inside the dispatcher. The two tables there are total over the hooks' names.
- **`mainPrimary`** is a field of its own, since it is not a hook.
- **The payload types are still exported from `queue-service.ts`** as well, so no importer changed. The interfaces are gone.
- **The attempts** come from the table in `enqueue`. `newJobRow` still has 3 when it is given no number, which a recorded snapshot holds; only the batches of embeddings and extractions reach it without one, and a test holds them to their definitions.
- **Five keys now name the chat** that `scope` already narrowed the read to (a portrait, an item's picture, an outfit's announcement, the Carina memories and the established-fact memories), so that the key says all of what makes two jobs the same. Nothing merges differently.
- `enqueueJob` is no longer exported from `lib/background-jobs/index.ts`; nothing imported it there.
- The schemas have no reader outside the gate until P11.

Left: a continuation with the flags that meets a **running** catch-up at the same cursor still loses them, because a running job is never given a payload. P12 ends the case for a regenerate: it removes the chat's unfinished extractions first, and a job whose row is gone is refused. For a whole chat read by hand the case stays: a catch-up of the sweep's that is **running**, or has failed and **waits for its retry**, keeps its own payload. P13 takes it, since it settles there what a failed job does with a request.

### S4.P8 — 2026-12-28

Landed as written. The row closes no ledger item, so there was no failing test to write. A search of the tree found no writer of `__finalizeFile`.

- **Gone:** `__finalizeFile` in the applier and in `classifyWriteTarget`, `cleanupStagingDirs` and its four calls, `findStagingRoot`, `ensureDirSync`, the rename and its undo after a rollback, and the test cases for them. A write of that name would now fail its job, like any other name that is no repository method.
- **The gate:** the dispatcher no longer imports `fs`, so its entry left the list in `fs-boundary-chokepoint.test.ts`, which fails if the import comes back. The hand-made mocks counted for `job-dispatcher-apply.test.ts` go from 5 to 4.
- **BACKGROUND_JOBS_CHILD.md** loses the section, and its diagram no longer says that the child stages files: pictures go over host-RPC. Its handler audit still said that `story-background` and `character-avatar` need deferred file writes. The two lines now say what the handlers do: the picture goes to its store over host-RPC, commits at once, and stays if the job later fails.

### S4.P7 — 2026-12-28

L062 and L072 were reproduced and are fixed. Nothing was struck.

**L062, what was paid for.** `SPECIAL_WRITES` has the seven writes of §5.6 with its first fact, as `Record<'<repoKey>.<methodName>', SpecialWrite>`; S1.P13 adds a field to `SpecialWrite` and its three rows. `child-entry.ts` gives `runWithJobScope` the way to send (`SendAtOnce`), so a scope that was given none throws rather than lose the write. The parent's half is `applyAlwaysWrite`, in the apply chain and under a turn on the write's own database. It takes its place in the chain as the message is read, so a job's records land before its batch. It refuses a method that is not in the table. The refusal check runs once for each refusal, where it lands, and not once for each batch.

**L072, the marks.** `markIfFinal` in `embedding-generate.ts` is the one place of the four that decides. `listUnembeddableEntityIds` reads the stored error.

**The seal** is as written. After a handler that threw, a late write is a debug line and no error, since none of that job's buffered writes are kept.

Departures:

- **The start-up repairs do not use `listFailedEntityIds`.** `reconcile-embedding-dimensions.ts` and `reconcile-conversation-rendering.ts` leave FAILED rows out in SQL of their own. With the marks landing, neither would have repaired a passing failure again. They now ask `listUnembeddableIds` (`lib/embedding/unembeddable.ts`), and a fence fails on the next query that goes by the status. `failure-kind.ts` is a core file in the layer map, because the repository reads it.
- **The test with real databases is an integration suite**, `always-writes.integration.test.ts`. It runs the real child entry, processor host and dispatcher in one process. The gate on names is `__tests__/unit/background-jobs/always-writes.test.ts`, and takes usage, cost and refusal methods as well as `mark…Failed`.
- The Almanack's **Failed rows** line said that each was permanent for the current profile. It now says that a failed row cannot be embedded, or had every attempt fail.
- `SIDE_EFFECT_COUNTER_WRITES` is gone: what it left out of the read-after-write warning is no longer buffered.
- An autonomous room's sums usually include the turn that has just ended, because its log rows no longer wait for the job. Nothing waits for them, so the last call can still be missing until the next turn.

What the seal does to other writes: a write that travels at once is not held back by it.

Left:

- A document-store chunk whose embedding failed on every attempt is marked, but no start-up repair queues it again: the dimension repair counts only chunks with a vector, and the boot scan queues a store only when it made new chunks. It waits for the store's next embedding pass. This was so before this row. Counting such chunks in `countNonconformingMountChunks` would not do as it stands: the reindex it asks for queues chunks of `embed: false` documents too. A repair should run `enqueueEmbeddingJobsForMountPoint` for the stores that hold one, which leaves those out.
- An embedding job that ends DEAD without its handler reaching the mark leaves its status row as it was: the child died in the last attempt, the batch of a last attempt could not be applied, or a read before the embedding failed. It is for P14, whose `endClaim` runs on every way a claim can end badly: give `EMBEDDING_GENERATE` an `onTerminalFailure` that marks the row.

### S4.P30 — 2026-12-28

L361, L362, L363 and L364 were reproduced and are fixed. Nothing was struck.

**1, the latest profile (L361).** A chat's regeneration, a title check, a Carina extraction and every other extraction give a waiting job the newer request's connection profile. A title keeps the higher interchange. An extraction changes the profile alone, so a waiting job keeps its `reread`, `backfill` and `joinedTurn` whether the request is a live turn's or not. A sweep takes `ignoreWait`, which matters only when a scheduled sweep is queued between the in-flight check and the enqueue in `sweepHistoryNow`: with a sweep already waiting, **Sweep now** is still refused with a reason, as before. `enqueueDeduped` never gives a running absorber a payload.

- A job claimed between the read and the write is asked for again: under `'active'` it still stands for the request, and one that was cancelled does not. If the write itself fails, the waiting job also stands, with the profile it had, and a warning is logged.
- When a job runs and another of the same key waits, the waiting one is chosen. The oldest was chosen before, which is the running one, and the newer profile would have been lost.
- `EnqueueJobOptions.keepWaitingPayload` is how a job says that its request is made from its own, older payload. It is passed by a turn job that puts itself off, by one that hands its lines on, by both fold continuations in `memory-extraction.ts`, and by the regenerate-all fan-out, whose profiles were chosen when it was pressed. A reread's follow-up needs nothing: it skips the merge.

What it does to other requests: one with the same profile writes nothing, as before. The latest request wins, whoever made it.

**2, the archive refresh (L362).** Landed as written. The read of the character's chats is strict too: a failed one answered an empty list, and the route said that there was nothing to queue. An empty answer now carries `total` and `failed`.

**3, the replaced painter (L363).** Landed as written.

**4, the replaced default (L364).** `isDefaultEmbeddingProfile` (`lib/embedding/default-profile.ts`) reads the default in the strict scope. The refit asks it before it queues its reindex, and the reindex before it changes anything, in either scope. A press on `reindex` for a profile that is not the default is a `400`; `refit` is queued and says that only the vocabulary is rebuilt.

- The re-apply broke the same rule: a job for a replaced profile cut the new default's vectors to the old one's size. The handler and the `reapply` action ask as well.
- `POST /api/v1/system/jobs` is a second way in to both, and refuses them too.
- With no default at all, nothing is re-embedded or re-applied.
- S6.P2 has not landed. The checks are in the handlers and need nothing from it.
- Four recorded answers in `head-route-responses.json` changed on purpose; the test's header names them.

**5 and 6** landed as written.

Regression tests, which passed before the fix: a running job is left alone, one claimed meanwhile gets no second job, a request from an older payload leaves the waiting job as it is, and an ordinary backdrop excludes nobody.

Left:

- A reindex that is already past its check when the default changes. P10 closes this.
- A re-apply that is already past its check when the default changes. The handler asks once, in the child; `reapplyOnParentConnections` (`lib/embedding/reapply-profile.ts`) then takes its backups and rewrites each table page by page without asking again, so the new default's longer vectors can still be cut to the old profile's size. P10 does not cover it, because the rewrite is a host call and not part of the job's result. It is for S3.P4, which already changes `reapplyTable`: ask `isDefaultEmbeddingProfile` in the parent before each page, and stop when the answer is no.
- A fold's continuation that meets a waiting catch-up at the same cursor does not give it `ignoreIdle` or `backfill`; P9 has to state a rule for both fields.

### S4.P29 — 2026-12-28

Both items landed as written. They correct descriptions; no behaviour changed, so there was no fault to reproduce, nothing was struck and no issue was filed.

**1, an answer that holds no embedding.** The comment of `EmbeddingFailureKind` and `rules/memory.md` now say that `permanent` covers NaN or infinite numbers, and that an answer without an embedding is `passing`. `failure-kind.test.ts` has the case. It passed before the change, as it should: it is a regression test that keeps the message from being made permanent. The SDK is untouched. Its OpenAI-style client, Ollama and llama.cpp all give this message for a 200 answer without data.

**2, what runs in `admitPass`.** `rules/memory.md` now names `admitPreparedCandidate`. Every other place in the docs and the code that names `admitCandidate` was read. One more described extraction by it, and is corrected here though the item did not name it: the memory extraction chart in `SYSTEM_FLOWCHARTS.md` (section 3). Its admission box now names `prepareCandidate` for the whole window and then `admitPreparedCandidate`, and its embedding step says what each kind of failure costs. `instance-bridge.md`, the spec of a feature not yet built, also says that extraction "enters through `admitCandidate`". It uses the name for the door as a whole, of which the two functions are the halves, so it is left. The remaining mentions are of the door itself or of callers that do use it: a scene close, an established fact and a memory written by hand.

### S4.P28 — 2026-12-28

L308 was reproduced, for a take-off before everyone and for an arrival, and is fixed. Nothing was struck.

**1, the memory of an unmasking.** It belongs to a new job type, `DISGUISE_REVEAL_MEMORIES` (handler `handlers/disguise-reveal-memories.ts`, child, the conversation lane). `admitRevealMemories` is gone. The wear operations and the arrival call `queueRevealMemories`, which never throws. The handler gives each learner its try, then throws when any missed out.

- `queueRevealMemories` is in `lib/services/host-notifications/disguise-announcements.ts`, beside the Host's private notes, and not in `lib/disguises/`. That directory is a domain and the queue is orchestration, so it would have been a new entry in the layering baseline; both callers already import the notes. S17.P26's port can take it down a layer.
- The handler's tests are an integration file on `startRealInstance` (`disguise-reveal-memories.integration.test.ts`) and not a unit file beside the established facts': "counts nobody twice" is a question about the table. `wear.test.ts` holds what a wear hands over, and the integration file that the wear succeeds in an outage and when the job cannot be queued.
- A read or an admission that fails counts as a passing miss too. The chat and the character are read in the strict scope, so one that could not be read is not taken for one that is gone.
- The parent's record of a job's admissions is lost in a restart. A retry therefore looks for the memory itself: a hand-written memory of those words, about the wearer, written or counted since the job was queued.
- A character with two seats now forms one memory of it and not two.

What the change does to other requests: jobs of this type are never merged, since each is a change of face of its own. A second unmasking is a second observation, as before. The one exception is two unmaskings with the same words queued within one outage: a retry of the first can take the second's memory for its own, and the character then has one where it would have had two. The memory now forms a moment after the disguise comes off, so a reply that starts at once may not recall it yet; until then it goes by what the Host posted. If the chat is deleted before the job runs, no memory is formed. Three attempts take about three minutes. An outage that lasts longer still loses the memory, until P14 makes the job wait.

**2, the message after the tests.** Settled by P27 itself. `blob-write-over-pending-change.integration.test.ts` has stood in for `enqueueEmbeddingJobsForMountPoint` since it landed, so the pass the message named does not run there. The message could not be brought back: the suite ran 31 times with the stand-in, 24 of them eight at a time, and 46 times without it, and printed it in none. No helper was built, since nothing shows that it would do anything. S17's list has the same stand-in for `folder-store-paths.integration.test.ts`.

**3, messages without a chat.** Settled by S11.P12, whose plan clears `chat_messages`, `chat_documents` and every other table of a chat by table. The two cases were added to `wipe-everything.integration.test.ts` and pass without a change.

**4, a wipe with no hold.** S11.P12 had not taken it. `deleteUserData` and `deleteAllUserData` now ask `assertJobsSuspended` (`suspension.ts`) first, and throw with nothing deleted. It asks the schedulers' holders, because the schedulers are held only once the job child is known to be gone. The lock's hold alone is not enough: the lock goes on when the child could not be stopped, and an unlock can end it during the wipe. Any other holder passes, so S11.P22's scope will. Three suites that called a wipe directly now do it through `__tests__/helpers/jobs-held.ts`.

**5 and 6** landed as written.

### S4.P5 — 2026-12-28

L076 was reproduced, for a FAILED and for a PAUSED job of each of the three types, and is fixed. Nothing was struck.

Landed as planned: `lib/schemas/job-status-sets.ts` with the six sets, `startRegenerateAll` clearing `UNFINISHED`, and the gate `job-status-sets.test.ts`. The claimer, the next-retry lookup, pausing, the start-up re-ranking, the Tasks Queue's order and the log's "a re-embed is in progress" check read the sets and answer as before.

Departures:

- The test is `__tests__/integration/lib/background-jobs/starting-over-clears-unfinished-jobs.integration.test.ts` and not a unit file, because it runs on `startRealInstance`, as P1's does. It presses the button through the route.
- The full re-embedding broke the same rule. Its purge left PAUSED jobs, and one resumed later embedded its text for the profile that had been replaced. It clears `UNFINISHED` too.
- It also clears the unfinished whole-corpus jobs that are older than itself: `EMBEDDING_REINDEX_ALL`, `EMBEDDING_REAPPLY_PROFILE`, and `EMBEDDING_REFIT` of another profile, which queues a reindex when it ends unless it was queued with `triggerReindex: false`. One of those, which only `POST /api/v1/system/jobs` can queue, goes too although it would only rebuild that profile's vocabulary: making that profile the default queues a refit again. One for the profile before it, retried or resumed later, would have re-embedded everything for that profile. `deleteByTypesAndStatuses` takes `olderThan` and `exceptProfileId` for this. The job itself, a newer request and a refit of its own profile stay. Reproduced in the same test file.
- `hasUnfinishedTurnExtraction` keeps its check of a failed job's attempts beside the set. Older builds could leave a row FAILED at its last attempt, and such a row would hold the chat's cursor for ever.
- The button's message says "unfinished jobs" and not "in-flight jobs".

What the guard does to other requests: an ordinary extraction that waits for its retry, or that the operator paused, goes when the button is pressed. The sweep covers its turn. A scene close's job stays, in any status. A full re-embedding that waits when a newer one runs goes, whatever its profile: the newest request is the one that counts. A partial one (`mismatched-dim`) clears nothing, as before.

Left: an older whole-corpus job that is already running when the newer one starts. Its row goes, but its result is still applied if it ends last, so it clears the newer one's jobs and queues its own. P10 closes this for the reindex, since a result whose row was deleted applies nothing there. A refit that ends before the newer reindex commits had by then queued a reindex that is newer than that one and stayed. P30 closed that: the refit queues nothing for a profile that is no longer the default, and a reindex for one ends without effect.

The gate's baseline has 20 lists in seven files, all for P13. Most leave FAILED out. Five ask for something no set names, and P13 has to name it or allow it with a reason: `cancel` (all but PAUSED of what has not started), the wait for a turn's other jobs (running or failed), a turn's completed jobs, and the Almanack's two figures of failed and dead jobs. So do the lists of HELD alone. The toolbar's active counts leave FAILED out because it counts failed jobs beside them; adding it there would count a job twice. The "In flight" lines of the memory and summary cards leave it out with nothing beside them, so a card can say that nothing is left while a job waits for its retry.

The gate reads arrays and SQL lists, as §5.2 has it. A chain of comparisons is not seen. One leaves FAILED out: `enqueueMismatchedReindex` (`lib/startup/reconcile-embedding-dimensions.ts`) queues a second reindex at start-up beside one that waits for its retry. P13 should take it in.

### S4.P1 — 2026-12-28

L068 and L071 were reproduced and are fixed. Nothing was struck.

Landed as planned: both maintenance enqueues go through `enqueueDeduped`, with `widenPayload` as the replacement. Each character's waiting job is read just before it is widened, and a job claimed meanwhile is left as it is while the request gets its own. A full render replaces a plain one's payload, never the reverse. A waiting backdrop takes the newer image profile, cast, scene and project; a waiting scene tracker takes the newer cast and connection profile.

Departures:

- The maintenance test is `__tests__/integration/lib/background-jobs/maintenance-merge.integration.test.ts` and not a unit file, because it runs on `startRealInstance` as the other queue tests on real SQLite do.
- A maintenance job that defers itself behind a running one passes `skipDedupCheck`. It runs in the job child, where a merge into a job claimed meanwhile is a miss nobody sees (#1009). P11 removes the deferral.
- A danger check and a context summary take the newer connection profile too. Their handlers read it from the payload, so they broke the same rule.
- Two "Try uncensored" presses for one backdrop add up the painters they exclude, so a painter that refused is not tried again.
- `findAbsorbers` can be narrowed by `characterId`. A batch now reads the queue once for each character, and lets the event loop turn every 50 characters.

What the guard does to other requests: the latest request wins, whoever made it. An automatic backdrop queued after one asked for by hand gives the waiting job its own profile and scene, and one picture is made. A request that differs in nothing writes nothing, except in maintenance, where the merged payload is always written. A maintenance request that arrives after its character's job was claimed makes a second job, which waits for the first.

Left for later phases: a merge made in the job child can still miss unseen (P13), which concerns the renders, scene trackers and backdrops that a job queues. The types that absorb into a running job as well (title updates, regenerations, history sweeps, Carina and other extraction), and a live turn's extraction, still kept a waiting job's payload when the newer request named another connection profile, or `ignoreWait` for a sweep. P30 gave each its rule, which `fields` (P9) has to state.

### S4.P3 — 2026-12-28

L059 was reproduced, for a turn, both fold passes and a Carina answer, and is fixed. Nothing was struck.

Landed as planned: `embeddingFailureKind` (`lib/embedding/failure-kind.ts`) replaces the embedding job's own check. Every kept draft of a window is embedded before the first is admitted. A passing failure withholds the window, the cursor stays and the job fails for a retry. A turn's last attempt keeps what was embedded and completes, or fails if nothing was.

Departures:

- The preparation is not inside `admitPass`. `admitOrWithhold` (`lib/memory/extraction/run.ts`) prepares every pass that stands or falls together and then admits them. A turn has two passes: had SELF been admitted before OTHER was embedded, an outage in OTHER would have made the retry form SELF's memories twice (#1113).
- `admitPrepared` was already the name of the parent's half. The second half that a caller asks for is `admitPreparedCandidate`, which goes to `admitPrepared` directly or over the host call.
- The profile, its key and the vocabulary are read in the strict scope while a candidate is embedded. Those reads answer null when they fail, and "no profile" would then have been believed: the job would have finished and the memories been lost, which is the same bug. S1.P28 removes the scope once the reads throw by themselves.
- A Carina answer's job is told that it is on its last attempt as well, so it keeps what was embedded like a turn's.
- Preparation stops at the first passing failure when the window will be withheld anyway. A dead provider is then waited for once per attempt and not once per candidate.
- `embeddingFailureKind` also counts llama-server's "too large to process" and "exceeds the context size" as permanent. Taken as passing, such a text would now hold back its whole window.

What the guard does to an ordinary request: while the provider is down, every attempt asks the cheap model for the window again and pays for it. A key that is refused counts as passing, so it does the same until the key is fixed. P14 ends that by asking the embedder first. A turn whose job used up its attempts is not read again by itself until then. A fold is, by the next fold or catch-up.

The time between a memory's embedding and its admission grew from one call to the whole window. A vocabulary refit or a change of profile in that time leaves a vector of the old kind, as it already could.

Left as they are: a scene close and an established fact (L065, P4), and the memory a character forms when a disguise is seen through (`admitRevealMemories`), which ran in the server with no job to retry it. P28 gave that one a job.

### S4.P2 — 2026-12-28

L058 was reproduced, for a replace restore and for Delete All Data, and is fixed. Nothing was struck.

Landed as planned: `withJobsSuspended` (`lib/background-jobs/suspension.ts`), named holders of the processor and the interval schedulers, and `background_jobs` emptied (`backgroundJobs.deleteAll`) as the first step of `deleteUserData`. If the queue cannot be emptied, nothing has been deleted.

Departures:

- The restore is wrapped in `restore()` and not in the route. The hold begins after the archive is read and checked, which happens inside `restore()`. Everything after the check moved to `restoreArchive` in the same file, one level less indented; read that diff with `-w`.
- Each hold has a name of its own (`restore:<id>`), not only its reason. Two wipes that overlap would otherwise share one entry in the set, and the first to end would release the other.
- When the last holder lets go, the processor starts only if it was running when it was stopped (or a crashed child was due to be respawned), or if a start was asked for meanwhile. It used to start always. So a queue stopped with Stop Queue also stays stopped through a lock, as a scheduler stopped on purpose already did. Stop Queue pressed during a hold cancels the start at the release; a start or an enqueue after it asks again.
- A wipe is refused when the job child is still there after SIGKILL. `suspendProcessor` answers whether every child has closed, and `withJobsSuspended` throws `JobsStillRunningError` when one has not. Both routes answer 409 `JOBS_STILL_RUNNING`, and nothing is deleted. §5.5 did not say what happens then; decision 3 rests on the child being gone, since a result read late is applied. A lock goes on, as before.
- `system-delete-data.md` has a line about the queue as well.

Found on the way and closed here: a child that has crashed is gone from the host's state before its last messages have been read. A hold that began in that moment did not wait for them. The hand-back is now tracked from the exit. And a child that outlived its stop kept the queue from starting even after it had gone, until the next enqueue; the processor now starts when it exits, if a start was asked for meanwhile.

What the hold does to other requests: a job queued while it lasts is kept and runs afterwards. A running job gets four seconds. A wipe can wait up to 15 seconds more for a scheduler's run, as a lock does; a run that is still going then is logged, and the wipe goes on beside it. Closing that last gap belongs to the exclusive scope (S11.P22), with the requests that write during a restore.

### S4.P27 — 2026-12-28

L056 and L057 were reproduced and are fixed. Nothing was struck.

Landed as planned: a turn's `doc_write_blob` carries the links the turn has deleted or moved, and where the moved ones are going. The parent writes nothing at a path that one of those links still holds or that a moved file is bound for, and the tool asks for another path or a later turn. The path compared is the stored one, checked in `storeMountFile` after the transcode and immediately before the link is written.

Departures:

- The list is made in the tool layer (`linkChangesPendingInTurn`, `lib/tools/handlers/doc-edit/shared.ts`) and not in the child's branch of `writeDocToolBlob`. The bridge is a domain module, and importing the child's proxy there would have added an entry to the layering baseline. `pendingInTurn` is a required field of the bridge's input instead, so a caller that leaves it out does not compile.
- `pendingLinkMoves` gives each path as it was asked for and no longer in lower case. In lower case, two names that differ in an accented letter's case could not be told apart (the fault of L082, which stays open for the document overlays).
- The parent reads the leaving links with `findByIdsWithContentOrThrow`. If that read fails, nothing is written.

Found while testing: `doc_delete_blob` buffers its delete in a folder-backed store as well, so L056 held there too, for an upload such a store keeps in the database. The same guard covers it. `doc_delete_file` and `doc_move_file` land at once there, and a write after them goes through.

`doc_write_blob`, `doc_delete_blob` and `doc_move_folder` are executable but no surface offers them to a character today (`tool-picker.ts`). A model has to call `doc_write_blob` without having been offered it for either fault to happen, so both are rarer than their severity suggests.

What the guard does to an ordinary request: a character that deletes or moves a file and means to put another at that path has to use another name or wait for its next turn. That holds until P17.

The other writes a turn sends to the parent were looked at and left. `keep_image` and the picture uploads always take a free name, so they replace nothing.

**High items, and whether each could be split.** L058 and L059 close early as they are (P2, P3). L056 and L057 were split: P27 is the early refusal, and P17 the lasting change.
- Left: #1665.
- Left: #1694, and items 2 to 4 of #1665.
