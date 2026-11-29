# Background jobs: priority lanes

Status: **implemented and checked live 2026-11-29** (4.15-dev).

Live check (§12, V4test on :3005): with a 75-job backfill extraction backlog queued, a turn at title checkpoints 2 and 3 had its `TITLE_UPDATE`, `SCENE_STATE_TRACKING`, `CONVERSATION_RENDER`, chunk embeddings and live `MEMORY_EXTRACTION` claimed in that order ahead of the remaining backlog, at four slots and at one slot (each within one slot's wait, about 2.5 s). The schedule tick also jumped the backlog. The Tasks Queue listing showed the same order with lane names, and the card showed the lane badge. Seven paused rows inserted with priorities 0, −1, −2 and 10 were re-ranked at the next start (`Re-ranked queued jobs into lanes`: 3 foreground, 1 indexing, 1 conversation, 2 backfill); a row already at 100 was untouched. Not observed: `STORY_BACKGROUND_GENERATION`, because story backgrounds are switched off in V4test, so the title job queued none; its rank is covered by the real-SQLite claim-order test.

Implementation notes, where the code differs from or settles something in this spec:

- `refresh-archive` in `app/api/v1/characters/[id]/handlers/post.ts` (§5.4, "decide on reading the handler") re-renders every chat a character is in, so it queues in backfill.
- The claim-order and `normalizeJobPriorities` real-SQLite tests are in a new file beside the one §9 names, `job-lanes-real-sqlite.test.ts`, because they need the repository factory mocked.
- The single-job endpoint (`GET /api/v1/system/jobs/[id]`) returns the raw row, so the card derives the lane from `priority` with `laneDisplayForPriority`; the queue listing still carries `lane`.
- The dispatcher's claim loop waits for the start-up re-ranking pass to settle, which is how "before the first claim" (§6) is kept.
- `SillyTavern` import and "queue memories" passed `{ priority: 0 }` to `enqueueMemoryExtractionBatch`; both now pass nothing.

## 1. Problem

After a Salon turn, the chat's title and story background can wait behind every memory job in the queue. With ten extraction jobs queued, all ten run before the title is checked and before the background is painted.

The queue is not plain FIFO. `background_jobs.priority` exists and `claimNextJob` already orders by `priority DESC, createdAt ASC` (`lib/database/repositories/background-jobs.repository.ts`). The fault is in the values, which each enqueue helper picks for itself:

| Today's priority | Job |
|---|---|
| 10 | `EMBEDDING_GENERATE` for a memory or a conversation chunk |
| 0 | `MEMORY_EXTRACTION` (live and backfill), `TITLE_UPDATE`, `CONTEXT_SUMMARY`, `CHARACTER_AVATAR_GENERATION`, `WARDROBE_ITEM_IMAGE_GENERATION`, `AUTONOMOUS_ROOM_TURN`, `MEMORY_MAINTENANCE`, the regenerate jobs, `EMBEDDING_GENERATE` for mount chunks and help docs, the reindex fan-out |
| −1 | `STORY_BACKGROUND_GENERATION`, `SCENE_STATE_TRACKING`, `CHAT_DANGER_CLASSIFICATION`, `CONVERSATION_RENDER`, `WARDROBE_OUTFIT_ANNOUNCEMENT`, `AUTONOMOUS_ROOM_SCHEDULE_TICK`, refit / reindex-all / reapply, head-and-shoulders backfill |
| −2 | Danger classification and context summary queued by the scheduled scan; danger classification chained from a summary job |

Three things follow from that table:

1. The finalizer (`message-finalizer.service.ts`) enqueues memory extraction first and the title check second, both at 0, so the title is behind the turn's extraction and behind every older extraction job.
2. The story background is enqueued by the title job at −1, so it is behind every memory job of any age.
3. A 100-turn memory regenerate queues 100 extraction jobs at 0, level with live work, and a title created after them waits for all of them.

There is no single place that says what outranks what. The numbers are literals spread across `queue-service.ts`, two handlers and the danger scan.

## 2. Goals and non-goals

**Goals**

- Memory work defers to everything the operator sees change in a chat: titles, scene state, summaries, danger checks, images.
- Bulk rebuilds (regenerate, maintenance, reindex) defer to live work.
- One table decides every job's rank. Adding a job type without ranking it is a type error.
- The Tasks Queue card shows each job's lane by name and lists jobs in the order they will be claimed.

**Non-goals** (each was considered and declined; see §3)

- Reserved slots or per-lane concurrency caps.
- Ageing or any other starvation guard.
- Pre-empting a running job.
- New settings, or a "run next" control.
- A new index on `background_jobs`. The claim query is unchanged; its cost on a very large pending backlog is the same as today and is a separate matter.

## 3. Decisions

Settled with the operator on 2026-11-29 before writing this spec.

| # | Question | Decision |
|---|---|---|
| D1 | Hold a slot back so a title starts at once even when every slot is mid-job? | **No reserve.** Priority decides which queued job starts next, nothing more. |
| D2 | Should a memory job that has waited too long jump the line? | **Never.** Lower lanes run only when no higher-lane job is claimable. |
| D3 | Where do autonomous-room turns rank? | **Level with live memory extraction**, first come first served, below titles and images. |
| D4 | What does the Tasks Queue card show? | **The lane by name, no new knobs.** |

Decisions made in this spec, open to objection before implementation:

| # | Decision | Why |
|---|---|---|
| D5 | Live memory extraction outranks the backfill lane (memory rebuilds, maintenance, bulk re-embeds, housekeeping). | "Memory is lowest" is read as lowest of the *live* work. Without this, a regenerate-all would sit level with, and ahead of, the turn the operator just played. Nothing in the backfill lane is waited on. |
| D6 | Embedding and rendering (the indexing lane) outrank live memory and room turns. | These jobs make no chat-model call and finish in milliseconds to a few seconds. The cost: a large mount scan delays room turns and live memory until it drains (it does today as well, by FIFO). |
| D7 | The reindex-all fan-out and memory-vector backfills go to the backfill lane, not indexing. | They are rebuilds of tens of thousands of rows. In the indexing lane they would stall every room turn for the length of the rebuild. |
| D8 | `AUTONOMOUS_ROOM_SCHEDULE_TICK` moves from near the bottom (−1) to the foreground lane. | It is a once-a-minute scan with no model call, and a late tick skips a room's slot once the freshness window passes. Behind a memory backlog it would start scheduled rooms late or not at all. |
| D9 | No migration. Rows queued by an older build are re-ranked when the dispatcher starts (§6). | A migration would have to restate the lane table in SQL. The start-up pass uses the table itself. |

### Consequences accepted with D1 and D2

- **A title can still wait for a slot.** If every slot is running a job when the title is enqueued, the title starts when the first of them finishes. That is seconds behind extraction or image jobs and up to about seven minutes behind a full slate of maintenance runs. Raising Simultaneous Labours shortens it.
- **The backfill lane can be held off indefinitely.** While higher lanes always have claimable work (as many running rooms as slots, say), regenerates and the daily maintenance wait. They resume when a slot has nothing better to do.
- **Titles can wait behind indexing only by FIFO within their own lane, never behind a lower lane.**

## 4. The lanes

Four lanes. A lane is a stored `priority` value; within a lane, jobs run oldest first.

| Lane | `priority` | What it is for |
|---|---|---|
| `foreground` | 400 | What the operator sees change in a chat, and small time-critical coordination. |
| `indexing` | 300 | Rendering and embedding that keeps search and recall current. No chat-model calls. |
| `conversation` | 200 | Autonomous-room turns and the live memory work that follows a turn. |
| `backfill` | 100 | Rebuilds, maintenance, scheduled scans, housekeeping. Nothing here is waited on. |

Values start at 100 so that every value an older build wrote (10, 0, −1, −2) is recognisably not a lane (§6).

### Default lane per job type

| Job type | Default lane | Was | Rule |
|---|---|---|---|
| `TITLE_UPDATE` | foreground | 0 | |
| `SCENE_STATE_TRACKING` | foreground | −1 | |
| `CONTEXT_SUMMARY` | foreground | 0 | The scheduled danger scan overrides to backfill. |
| `CHAT_DANGER_CLASSIFICATION` | foreground | −1 | The scheduled danger scan overrides to backfill. Chained from a summary job, it takes that job's lane. |
| `STORY_BACKGROUND_GENERATION` | foreground | −1 | |
| `CHARACTER_AVATAR_GENERATION` | foreground | 0 | Held refreshes (`awaitingTurn`) are unaffected: they are not claimable until released. |
| `WARDROBE_ITEM_IMAGE_GENERATION` | foreground | 0 | |
| `WARDROBE_OUTFIT_ANNOUNCEMENT` | foreground | −1 | |
| `AUTONOMOUS_ROOM_SCHEDULE_TICK` | foreground | −1 | D8. |
| `CONVERSATION_RENDER` | indexing | −1 | Start-up reconcile, character rename and character import override to backfill. |
| `EMBEDDING_GENERATE`, `entityType` `CONVERSATION_CHUNK` | indexing | 10 | Queued by a render job, it takes that job's lane. |
| `EMBEDDING_GENERATE`, `entityType` `MOUNT_CHUNK` or `HELP_DOC` | indexing | 0 | |
| `EMBEDDING_GENERATE`, `entityType` `MEMORY` | backfill | 10 | Live admission embeds inline; only backfill, repair, import and reindex queue this. |
| `EMBEDDING_REFIT` | indexing | −1 | |
| `EMBEDDING_REINDEX_ALL` | indexing | −1 | The wrapper only. Every job it fans out is backfill (D7). |
| `EMBEDDING_REAPPLY_PROFILE` | indexing | −1 | |
| `AUTONOMOUS_ROOM_TURN` | conversation | 0 | D3. |
| `MEMORY_EXTRACTION`, live turn pass | conversation | 0 | `pass` is `'turn'` (or absent) and `backfill` is not set. |
| `MEMORY_EXTRACTION`, backfill or catch-up | backfill | 0 | `backfill: true`, or `memoryExtractionPassOf(payload)` is `'other-fold'` / `'episode-fold'`. |
| `CARINA_MEMORY_EXTRACTION` | conversation | 0 | |
| `ESTABLISHED_FACT_MEMORIES` | conversation | 0 | |
| `MEMORY_REGENERATE_CHAT` | backfill | 0 | |
| `MEMORY_REGENERATE_ALL` | backfill | 0 | |
| `MEMORY_MAINTENANCE` | backfill | 0 | Manual and scheduled runs alike. |
| `REGENERATE_CONVERSATION_SUMMARIES` | backfill | 0 | |
| `CHARACTER_HEADSHOULDERS_BACKFILL` | backfill | −1 | |
| `LLM_LOG_CLEANUP` | backfill | 0 | |

### What a Salon turn looks like afterwards

A turn's fallout, in claim order when slots are short: title check, danger check, scene state, any avatar or wardrobe pictures, then the story background the title job queues (all foreground); then the Scriptorium render and its chunk embeddings (indexing); then the turn's memory extraction (conversation); then whatever backfill is waiting.

With ten extraction jobs queued and all slots busy, a new title is claimed as soon as one slot frees, ahead of all ten.

## 5. Design

### 5.1 One door: `lib/background-jobs/job-lanes.ts`

A new client-safe module (it imports types only, like `activity-kinds.ts`, so the Tasks Queue card can use it).

```ts
export const JOB_LANES = ['foreground', 'indexing', 'conversation', 'backfill'] as const;
export type JobLane = (typeof JOB_LANES)[number];

/** The stored `priority` for each lane. Higher is claimed first. */
export const LANE_PRIORITY: Record<JobLane, number> = {
  foreground: 400, indexing: 300, conversation: 200, backfill: 100,
};

type LaneRule = JobLane | ((payload: Record<string, unknown>) => JobLane);

/** Total on purpose: a new job type without a lane is a type error. */
export const JOB_TYPE_LANE: Record<BackgroundJobType, LaneRule> = { /* §4 */ };

/** The default lane for a job, from its type and payload. Pure. */
export function laneForJob(type: BackgroundJobType, payload: Record<string, unknown>): JobLane;

export function priorityForLane(lane: JobLane): number;

/** The lane a stored priority names, or null for a value no lane uses. */
export function laneForPriority(priority: number): JobLane | null;

/** Display metadata for the Tasks Queue card, in claim order. */
export const LANE_DISPLAY: readonly { lane: JobLane; label: string; title: string }[];
```

Only two types need a function rule: `MEMORY_EXTRACTION` and `EMBEDDING_GENERATE`. The extraction rule calls `memoryExtractionPassOf`, which today lives in `queue-service.ts`; move it (and `MemoryExtractionPass`) into `job-lanes.ts` or a small payload module both import, so `job-lanes.ts` stays free of server imports. `queue-service.ts` re-exports it for existing callers.

`laneForJob` must tolerate a payload that lacks the fields it reads (a row from an older build): a missing `entityType` or `pass` falls to the type's safest reading, which is `backfill` for `EMBEDDING_GENERATE` and `conversation` for `MEMORY_EXTRACTION`.

### 5.2 Enqueue options

`EnqueueJobOptions.priority?: number` is removed. In its place:

```ts
/** Run in this lane instead of the job's default. See job-lanes.ts. */
lane?: JobLane;
```

`enqueueJob` stamps `priority: priorityForLane(options?.lane ?? laneForJob(type, payload))`.

The rule for passing `lane`, to be stated in the module header and in the rules doc:

- **Demote** work that a scheduled scan, a start-up task or a rebuild queued (`lane: 'backfill'`).
- **Pass along** a job's own lane to follow-on work that belongs to the same request, with `laneOfJob(job)`.
- Never promote. If a job type needs to rank higher, change the table.

```ts
/** The lane a running job was queued in, for its follow-on jobs. Undefined for an unknown priority. */
export function laneOfJob(job: Pick<BackgroundJob, 'priority'>): JobLane | undefined;
```

This is safe in the forked child: `enqueueJob` there buffers a `backgroundJobs.create` write carrying the stamped priority, and `job-lanes.ts` is pure.

### 5.3 One row builder

Three places build job rows by hand for `createBatch` and so bypass `enqueueJob`: `enqueueEmbeddingGenerateMany` and `enqueueMemoryExtractionBatch` in `queue-service.ts`, and `buildJobRecord` in `handlers/embedding-reindex.ts`. Add one exported builder in `queue-service.ts` and use it in all four paths (including `enqueueJob`):

```ts
export function newJobRow(
  userId: string,
  type: BackgroundJobType,
  payload: Record<string, unknown>,
  options?: EnqueueJobOptions,
): Omit<BackgroundJob, 'id' | 'createdAt' | 'updatedAt'>;
```

It owns `status`, `priority`, `attempts`, `maxAttempts`, `scheduledAt` and the null fields. No other code writes a `priority` into a job row.

### 5.4 Call-site changes

Every site that passes a number today:

| Site | Today | Becomes |
|---|---|---|
| `enqueueChatDangerClassification`, `enqueueSceneStateTracking`, `enqueueConversationRender`, `enqueueStoryBackgroundGeneration` | `priority ?? -1` | Drop the default; the table decides. |
| `enqueueCharacterHeadShouldersBackfill`, `enqueueAutonomousRoomScheduleTick`, `enqueueEmbeddingRefit`, `enqueueEmbeddingReindexAll`, `enqueueEmbeddingReapplyProfile` | `priority ?? -1` | Drop the default. |
| `enqueueEmbeddingGenerate`, `enqueueEmbeddingGenerateMany` | `EMBEDDING_ENTITY_PRIORITIES` | Delete the constant; the table decides by `entityType`. |
| `enqueueWardrobeOutfitAnnouncement` | `priority: -1` | Drop it. |
| `enqueueMemoryExtractionBatch` | `priority ?? 0` | `newJobRow`; the payload's `backfill: true` puts it in backfill. |
| `handlers/context-summary.ts` (chained danger classification) | `{ priority: -2 }` | `{ lane: laneOfJob(job) }`. A manual summary rebuild now classifies in the foreground; a scan's summary classifies in backfill. |
| `scheduled-danger-scan.ts` (three enqueues) | `{ priority: -2 }` | `{ lane: 'backfill' }`. |
| `handlers/embedding-reindex.ts` `buildJobRecord` | `priority: 0` | `newJobRow(..., { lane: 'backfill' })` (D7). |
| `app/api/v1/system/jobs/route.ts` POST | `priority?: integer` | `lane?: JobLane` in the strict schema. No UI calls this endpoint. |

Sites that pass nothing today and need a lane:

| Site | Add |
|---|---|
| `handlers/conversation-render.ts`, chunk embeddings | `{ lane: laneOfJob(job) }` |
| `lib/startup/reconcile-conversation-rendering.ts` | `{ lane: 'backfill' }` |
| `lib/services/character-rename.service.ts` (re-render after rename) | `{ lane: 'backfill' }` |
| `app/api/v1/characters/[id]/handlers/post.ts` (render enqueue) | `{ lane: 'backfill' }` if it is the import / bulk path; leave as default if it answers a single operator action. Decide on reading the handler. |
| `lib/scriptorium/cold-chunk-reembed.ts` | `{ lane: 'backfill' }` |
| `lib/import/quilltap-import/execute.ts` (imported chunk and memory embeddings) | `{ lane: 'backfill' }` |

Everything else keeps calling its enqueue helper unchanged and gets its lane from the table: the finalizer triggers, `lib/chat/auto-title.ts`, `lib/wardrobe/*`, the mount-index scheduler, the maintenance scheduler and triggers, the regenerate handlers, the extraction successor in `handlers/memory-extraction.ts` (its `pass` puts it in backfill), `fold-catchup.ts`, and `message-edit-impact.ts` (a re-extraction after an edit is live work).

The order of the finalizer's triggers no longer matters and is left alone.

### 5.5 The claim path

No change to `claimNextJob`, `pumpClaim`, the concurrency cap or the retry path. A FAILED job keeps its priority and returns to its lane when its backoff expires.

`handlers/embedding-generate.ts` passes `{ priority: 'background' }` to the embedding service. That is the embedding service's own option and has nothing to do with job lanes; leave it.

## 6. Rows from older builds

At upgrade, the queue may hold rows stamped 10, 0, −1 or −2. All of them sort below every lane, and among themselves in the old order, so they would drain last. Worse, a legacy room turn would sit below new backfill work.

`startDispatcher()` already resets orphaned PROCESSING jobs. Add a second start-up pass beside it, `normalizeJobPriorities()` in `queue-service.ts`:

1. Read rows with `status IN ('PENDING', 'FAILED', 'PAUSED')` and `priority NOT IN (400, 300, 200, 100)` (the query translator supports `$nin`). Normally this returns nothing.
2. For each, compute `priorityForLane(laneForJob(type, payload))`.
3. Group ids by target priority and write each group in one update.
4. Log the count per lane at `info` when anything changed, `debug` otherwise.

It touches only rows whose priority is not a lane value, so a `lane` override on a row queued by the new build is never undone. A legacy row cannot carry an override the new code would recognise, so every legacy row takes its type's default; a scan-queued classification that was −2 becomes foreground until it drains. That is a one-time, bounded effect and is accepted.

The pass runs in the parent, on the read-write connection, before the first claim. A failure is logged and does not stop the dispatcher. It also covers any later release that retires or renumbers a lane.

A row whose `type` is no longer in `BackgroundJobTypeEnum` fails validation on read today and is not this pass's concern; skip it without error.

## 7. Tasks Queue card

`lib/system-tools/tasks-queue.ts`:

- Each job in the response gains `lane: JobLane | null` (`laneForPriority(job.priority)`). `priority` stays in the response.
- Sort the active list in claim order: PROCESSING first; then claimable jobs by `priority DESC, createdAt ASC` (today's sort uses `scheduledAt`, which is not what the claimer uses); then jobs not yet claimable (backoff or held) by `scheduledAt ASC`.

`components/tools/tasks-queue/`:

- `TaskItem.tsx`: replace the `P{priority}` badge (shown only when `priority > 0`, which would now be every job) with the lane's label from `LANE_DISPLAY`. Style with existing `qt-*` badge classes; no new Tailwind.
- `TaskDetails.tsx`: the "Priority" row becomes "Lane" and shows the label.
- `types.ts`: add `lane`.

Proposed labels (user-facing, house voice) and hover text:

| Lane | Label | Hover text |
|---|---|---|
| foreground | Front of House | Titles, scenery and portraits: whatever the room is waiting to see. Attended to first. |
| indexing | The Card Catalogue | Rendering and indexing, that the stacks may be searched. Brisk work, done second. |
| conversation | The Parlour | The rooms' own turns, and the memories made of them. They wait upon the above. |
| backfill | The Cellar | Rebuilds, tidying and other long labours, taken up when nothing else is asking. |

A job with `lane: null` (possible only between upgrade and the first dispatcher start) shows no badge.

The toolbar chips (`activity-kinds.ts`) are unchanged: they report kinds of work, not rank.

## 8. Logging

- `enqueueJob` and `newJobRow` callers: the existing `Background job enqueued` line gains `lane`.
- `claimNextJob`: the existing `Claimed job` line gains `priority` and the lane name.
- `normalizeJobPriorities`: as in §6.
- A `lane` override logs at `debug` with the default it replaced.

## 9. Tests

New:

- **`job-lanes` unit test.** Every `BackgroundJobType` resolves to a lane; each payload rule in §4 (extraction: live, `backfill: true`, each fold pass, the pre-Phase-D flags; embedding: each `entityType`, and a missing one); `laneForPriority` round-trips every lane and returns null for 10, 0, −1, −2; lane priorities are distinct and descending in `JOB_LANES` order.
- **Enqueue stamping, table-driven.** Each enqueue helper in `queue-service.ts` writes the priority §4 gives; a `lane` override wins; `newJobRow` is what the three batch paths produce.
- **Claim order against real SQLite** (extend `queue-and-translator-real-sqlite.test.ts`, which loads the real binding by absolute path): queue ten live extractions, then a title, then a story background, then a regenerate; claims come back title, background, the ten extractions oldest first, then the regenerate. A second case: a room turn and a live extraction interleave by `createdAt`.
- **`normalizeJobPriorities`.** Legacy PENDING, FAILED and PAUSED rows are re-ranked; rows already on a lane value are untouched, including one carrying an override; PROCESSING, COMPLETED and DEAD rows are untouched; an empty result does no write.
- **Guard test** (grep-style, as the other chokepoints have). Fails when a file under `lib/` or `app/` other than `job-lanes.ts` and `queue-service.ts` writes a numeric `priority` into a job row or an enqueue option, and when `EnqueueJobOptions` regains a `priority` field.
- **Follow-on lanes.** A context-summary job in backfill chains its classification in backfill; a render job in backfill queues its chunk embeddings in backfill; the reindex fan-out is all backfill.

Update:

- `__tests__/unit/background-jobs/queue-service.test.ts` (asserts `priority: 0` and an explicit `priority: 5`).
- `context-summary-chaining.test.ts`, `chat-danger-classification.test.ts`, `scheduled-danger-scan.test.ts`, `llm-log-cleanup.test.ts` (assert −1 / −2 or default values).
- `lib/background-jobs/handlers/__tests__/embedding-reindex.test.ts` (row shape).
- `__tests__/unit/components/tools/tasks-queue-card.test.tsx` (the badge).
- The two dispatcher tests that build job fixtures with a `priority` need no change unless they assert on it.

Follow the conventions in `TESTING_GUIDE.md`: global `jest`, subject imports first, bare `jest.mock` factories.

## 10. Documentation

- `docs/developer/BACKGROUND_JOBS_CHILD.md`: rewrite the **Concurrency** section. The "flat global cap means a burst of one job type starves others" paragraph and its "deferred follow-up: per-category caps" note are replaced by the lanes, D1 and D2, and the accepted consequences. Fix the stale handler counts in passing only if touched.
- `docs/developer/rules/data-and-jobs.md`: a new paragraph under **Background jobs** naming the door (`job-lanes.ts`), the override rule (§5.2), `newJobRow`, and the guard test.
- `docs/developer/DDL.md`: note beside `background_jobs.priority` that the value is a lane from `job-lanes.ts`.
- `docs/developer/API.md`: `POST /api/v1/system/jobs` takes `lane`, not `priority`; `GET /api/v1/system/tools?action=tasks-queue` returns `lane` on each job.
- `help/system-tasks-queue.md`: a new section on the order of service (the four lanes by their labels, in house voice), and replace the closing sentence of "Setting How Many Tasks Run at Once" ("a single ravenous task type ... may monopolise the works"), which the lanes make untrue for everything but slots already in use.
- `docs/CHANGELOG.md`: plain voice. Background jobs now run in four priority lanes; titles, scene state and images run before memory work; rebuilds and maintenance run last; the Tasks Queue card shows each task's lane.
- `docs/developer/features/ROADMAP.md`: tick the entry and move this file to `complete/` when done.

No export, backup, import or `.qtap` schema change: the column, its type and its meaning to those paths are the same.

## 11. Implementation order

1. `job-lanes.ts` with its unit test.
2. `newJobRow`, the `lane` option, and the `queue-service.ts` call sites; the stamping tests.
3. The handler, scan, start-up and import call sites (§5.4); the follow-on tests.
4. `normalizeJobPriorities` and its test; wire into `startDispatcher`.
5. The real-SQLite claim-order test.
6. The system jobs route and the Tasks Queue tool and card.
7. The guard test.
8. Documentation and changelog.

Steps 1 to 5 change no schema and no claim logic, so they can land and be observed in `logs/combined.log` (`Claimed job` with its lane) before the UI work.

## 12. Verification in a running instance

Use V4test (dev on :3005), not Friday.

1. Queue a memory regenerate for a long chat, so the Mem chip shows a backlog.
2. Play a turn in another chat at a title checkpoint.
3. In `logs/combined.log`, the `Claimed job` lines after the turn show `TITLE_UPDATE`, then `STORY_BACKGROUND_GENERATION`, claimed ahead of the remaining `MEMORY_EXTRACTION` backfill jobs, each within one slot's wait.
4. The Tasks Queue card lists the title and background above the extraction backlog, each with its lane label.
5. Restart with legacy-priority rows present (insert through `POST /api/v1/system/jobs` on the old build, or leave a backlog across the upgrade) and confirm the normalisation log line and the re-ranked rows.

## 13. Risks

- **Extraction rate limit.** The limiter counts admissions in a rolling window by admission time. Live extraction that waits and then runs in a burst admits its memories closer together than the turns were played. The wait behind foreground and indexing work is normally seconds, against an hourly window, so no change is proposed; if the limiter is seen deferring live turns after this lands, look here first.
- **Room turns behind a mount scan** (D6). A first scan of a large store delays running rooms until its embeddings drain. If that proves unwelcome, the remedy is to move `MOUNT_CHUNK` embeddings queued by a scan to backfill, which needs the scan runner to pass `lane`.
- **Backfill never runs on a saturated instance** (D2). Visible as a Mem or Emb chip that does not fall while rooms run. The remedy is more slots, or revisiting D2.
