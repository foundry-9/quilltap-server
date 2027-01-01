# Refactor 5.1 — The CLI asks the server (S16)

**Status:** In progress. Proposed 2026-12-28, written against `HEAD` abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the 5.1 refactor set. The CLI stops predicting what the server would do to a store and asks it. The maintenance sweeps become one registry that the server runs, and the CLI's own sweep engine goes. The CLI's writers get one door that checks the lock and the version, and the repository's gates start to see the CLI. Fixes nine traced faults.

The index is [refactor-5-1.md](refactor-5-1.md) and the order of work is in the [runbook](refactor-5-1-runbook.md). The other specs are named S1 to S17, and a phase of one is written `S8.P28`. Line numbers drift, so sites are named by file and symbol. `DC` is `packages/quilltap/lib/docs-commands.js`, `MC` is `maintenance-commands.js` and `DB` is `db-commands.js`, in the same folder.

## 1. The problem

The CLI is a second program over the same data. For most writes it already asks the server: every store, memory and character change goes through `lib/cli/server-client.js`. In two places it still works out the server's answer from its own SQL, and that SQL is wrong in ways the server is not.

### 1.1 Store previews are predictions

Four commands show what they would do and then ask: `stores write --force`, `stores copy --force`, `stores delete` and `stores rmdir`. The preview comes from `previewPath`, `planDestination`, `previewWrite` and `previewCopy` in `DC`, which read the mount index directly. The act is `file-ops.ts`, `store-file.ts`, `delete-stored-file.ts` and `folder-ops.ts` on the server.

The two disagree on three questions:

| Question | The CLI | The server |
|---|---|---|
| Are two paths one path? | `relativePath = ?` in `resolveLsTarget`, `readRaw` and `readRendered`; the column is plain `TEXT` | `pathEquals` (`COLLATE NOCASE`), in `doc-mount-link-projection.ts` |
| What lies in this folder? | `LIKE` with `_` and `%` left as wildcards | `isInsideStoreFolder` |
| Is this destination taken? | the index only | `destExists`: the index, the disk and uploads kept in the database |

Issues #999, #1034 and #1035 were each one wrong input to these predictions. Each fix corrected that input. The rule they broke, "two lists that must agree are one list", was left standing, and L292, L298, L299 and L300 are the same fault again.

The tests could not see it. `docs-write-preview.test.js` makes its tables by hand and declares `path` and `relativePath` as `TEXT COLLATE NOCASE`. In a real instance only the unique index is `NOCASE`. The fixture folds case where the product does not.

### 1.2 Maintenance is a second engine

`runScheduledMaintenance` (`lib/background-jobs/scheduled-maintenance.ts`) runs 16 sweeps. `quilltap maintenance run` runs five groups of its own SQL with the server stopped, then writes `lastMaintenanceSweepAt` as if all 16 had run. The server's start-up tick skips when that time is less than 20 hours old. Someone who stops the server every night, runs the CLI and starts again never gets the other sweeps, except the conversation re-render, which also runs at start-up.

The five differ from the server's in small ways too: how dead embedding records are counted, and a step that must run first and is missing. A sweep that fails is reported as zero.

### 1.3 The gates do not look

- `delete-path-chokepoint.test.ts` leaves out `packages/quilltap/` by name.
- `cli-no-hand-twins.test.ts` has 23 rows. Each names a copy that was already removed. It cannot see a new one.
- Four modules take the instance lock before writing. None checks the version. The server refuses to open an instance that a newer version has used (`version-guard.ts`). The CLI reads the same marker only for reports.

### 1.4 The counts

| What | Count | How it was counted |
|---|---|---|
| `.prepare(` calls in the CLI's hand-written modules | 197: 52 in `DC`, 33 in `DB`, 29 in `MC` | `ggrep -o "\.prepare("` over tracked `.js` under `packages/quilltap/{bin,lib}`, tests and `*.generated.js` left out |
| SQL statements the CLI itself writes that change rows | 9 `DELETE` and 1 upsert, all in `MC` | search for `DELETE FROM` and `INSERT INTO` in the same files, help text left out |
| Sweeps in the server's pass | 16 | `runSweep(summary` in `scheduled-maintenance.ts` |
| Folder matches with unescaped `LIKE` | 8 statements, 12 patterns, all in `DC` | `LIKE ?` without `ESCAPE`, read one by one |
| Modules that call `acquireWriteLock` | 4: `db-raw.js` (2 sites), `MC`, `DB`, `dbkey-restore.js` | the same search |

## 2. Goal

- A preview is the server's own answer, from the function the act itself starts with.
- One list of maintenance sweeps, run by the server, whoever asks. The preview of a pass and the pass are the same code.
- No SQL in the CLI that changes data, except the statement the person typed into `db sql` or `db repl`.
- A rule both sides need is server source in the core bundle, or a test holds the two answers equal.
- Every write the CLI makes to a database file goes through one door that checks the lock and the version.
- A gate fails on the next bypass of any of these.

## 3. Non-goals

- **The CLI's offline reads stay.** `stores ls`, `tree`, `find`, `chats`, `memories ls`, `db sql` and the rest go on reading the files with no server. Being able to look inside an instance that will not start is what they are for.
- **`stores move`, `mkdir`, `link`, `mvdir`, `scan`, `reindex` and `embed` get no preview.** They replace nothing and have none today.
- **The store interface, `StorePath`, `lookAt` and the preconditions on a write:** S8. This spec's plans are made from its `Place`, and wait for S8.P28.
- **What each sweep decides:** S1 (strict reads in them), S4.P16 (history sweeps), S9.P6 (chunks without a vector), S11.P11 and S11.P15 (portraits, unfinished deletes), S12.P8 (rows of room usage). This spec owns the list they are in, and the plan mode of each.
- **Exclusive maintenance and the safety copy before a wipe:** S11.P22 and S11.P23. The copy helper beneath it, `snapshotDatabase`, is this spec's (S16.P4). **The event-loop-delay monitor and rows read in steps:** S13.P13 and S13.P14. **`defineBody`, `serve` and 409 answers:** S5.P9 and S5.P22.
- **A document's own text before its extracted text, and a file that is not UTF-8:** S9.P4 and S10.P7. Both change a line in functions that S16.P1 edits.
- **The CLI's theme commands:** S15.P2, S15.P8, S15.P10 and S15.P18.
- **`memories validate` still scans offline.** Its repair is already the server's. A test holds the two scans equal.
- **`db optimize` stays offline.** It rewrites the files, so the server must be down.
- **`doc_*` tools and Document Mode's acts:** S10.
- Private findings: see `.claude/plans/`.

## 4. Known state

**Read in the code at `HEAD`:**

- Four guarded commands already get their preview from the server: `stores sync`, `memories maintain`, `memories validate --repair` and `maintenance relink-from-backup`. They are the model for the rest.
- An undeclared `?action=` is refused with a 400 before any handler runs (`refuseUndeclaredAction`). An unknown key in a JSON body is dropped, because the store schemas are plain `z.object`. So a new action name is safe against an older server, and a new `dryRun` field is not: the older server would do the write.
- `write-file` takes a form. It refuses a file at the path typed and a file at the path stored. The item route's `PUT`, which `stores write --base64` uses, refuses only at the path stored.
- `pruneEmbeddingStatus` already has `dryRun`, and a caller. Its counts are of distinct entities and of profiles, not of rows.
- `sweepOrphanedFiles`, `sweepOrphanedStoreChildren` and `cleanupOldJobsByStatus` answer zeros when they fail. So `runSweep` never hears of it. The server has L297's fault too.
- The server's own database copies use `VACUUM INTO` (`physical-backup.ts`).
- `compareVersions` (`lib/utils/semver.ts`) is in the core bundle and orders pre-releases. The comments in `lib/cli-core/index.ts` that say otherwise are out of date.

**Tried in scratch databases (no instance opened, no suite run):**

- With a plain column and a `NOCASE` index, `= 'notes.md'` finds no row for `Notes.md`. With `COLLATE NOCASE` it finds one.
- Under `BEGIN EXCLUSIVE` in rollback-journal mode, a second connection's read fails with `SQLITE_BUSY`. Under `BEGIN IMMEDIATE` it succeeds and only writes wait.
- Deleting a parent with three cascading children reports `changes = 1`. `total_changes()` includes the children, and also the search index's own rows: 13 in that trial.
- `VACUUM INTO` works from a read-only connection.

**Not established.** How long a copy of a large real database takes. L294 needs a copy longer than the server's five-second wait to turn a stall into failed reads.

### Items

| Id | Severity | Fault | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L292 (#1436) | medium | A CLI store preview misses an existing file typed in another letter case, and `--force` then replaces it | `DC` `resolveLsTarget`, `previewPath`, `planDestination` | traced; the comparison was run in a scratch database | S16.P1 |
| L293 (#1428) | medium | `maintenance run` stamps the sweep as done after 5 of 16 sweeps, so the server skips its own | `MC` `handleRun` | traced | S16.P2 |
| L294 (#1544) | medium | `db backup` beside a live server locks out its reads for the whole file copy | `DB` `backupOneDb` | traced; the lock was run in a scratch database | S16.P4 |
| L295 (#1510) | low | `db sql --dry-run` leaves cascaded deletes out of its row count | `packages/quilltap/lib/db-raw.js` `previewStatement`, `execute` | traced; the count was run in a scratch database | S16.P3 |
| L296 | low | The CLI maintenance preview's counts are not what the run removes | `MC` `judgeDeadStatusRows`, `handleStatus` | traced | S16.P13 |
| L297 (#1429) | low | `maintenance run` reports zero orphaned files when that sweep failed | `MC` `handleRun`, `countOrphanedFiles` | traced | S16.P2 |
| L298 (#1437) | low | `stores read` does not clean its path or fold its case, so an existing file is "not found" | `DC` `handleRead`, `readRaw`, `readRendered` | traced | S16.P1 |
| L299 | low | A CLI store preview shows a path as free when a file on disk there is not yet indexed | `DC` `previewPath`; server `file-ops.ts` `isAtPath` | traced | S16.P17 |
| L300 (#1438) | low | The CLI's store listings treat `_` and `%` in a folder name as wildcards | `DC` `handleFiles`, `resolveLsTarget`, `fetchLsRows`, `handleLs`, `buildFolderTree` | traced; the match was run in a scratch database | S16.P1 |

### Further candidates, unverified

The phase named writes the test first. If it passes, nothing is done.

| Candidate | Site | Basis | Where |
|---|---|---|---|
| The server's daily pass reports zeros for a sweep that failed | `sweepOrphanedFiles`, `cleanupOldJobsByStatus` | unverified; read while writing this spec | S16.P9, after S1.P12 and S1.P13, which make those deletes throw |
| The embedding prune counts entities and profiles where its result says rows | `lib/embedding/prune-embedding-status.ts` | unverified; read while writing this spec | S16.P10 |
| `restore-key` stops at a busy file where the server tries again | `dbkey-restore.js` `databaseState` against `lib/startup/db-encryption-state.ts` | unverified | S16.P8 |
| The CLI's list of managed vault files may not match the server's | `DB` `REQUIRED_VAULT_SINGLE_FILES` and its two siblings against `lib/characters/vault/layout.ts` | unverified; the comment names a folder that is gone | S16.P7 |
| A chunk failed under both an old and the default embedding profile is counted as waiting for a re-render, and is not taken up | `MC` `countChunksToRerender` | unverified | goes with S16.P13 |

Two findings of the first reading were refuted on the second, and are not in this spec: that the stale-chat count reads the wrong date, and that the re-render count is wrong after a change of profile. The comment on `isStale` that led to the first is out of date and is corrected in S16.P9.

## 5. Design

### 5.1 Path rules from the core

**`lib/database/repositories/store-path-sql.ts`** (data, pure, imports only `like-escape.ts`):

```ts
export function pathEquals(column: string): string            // `${column} = ? COLLATE NOCASE`
export function pathInside(column: string): string            // `${column} LIKE ? ESCAPE '\'`
export function pathInsideArg(folder: string): string         // escaped folder, then '/%'
export function pathDirectlyIn(column: string): string        // inside, and not inside a folder below it
export function pathDirectlyInArgs(folder: string): [string, string]
```

`pathEquals` moves here from `doc-mount-link-projection.ts`, which re-exports it. `lib/cli-core/index.ts` exports the five functions, and `inputs.json` gains the file.

In `DC`, the 8 `LIKE` statements and the 4 path equalities use them. `handleRead` cleans its path with `cleanStorePath`, and from then on uses the path of the row it found. So a file in a folder store opens under its real name on a disk that tells case apart, and `--json` reports that name.

When `lib/paths/store-path.ts` lands (S8.P13), `cleanStorePath` calls `parseStorePath`. S8.P13 makes that export and that change.

Two other phases change a line each in the same functions of `DC`. S9.P4 makes `readRendered` and `resolveTextForLink` take a document's own text before `extractedText`. S10.P7 adds the answer for a file that is not UTF-8 to `readRaw`. This spec owns the path rules only. The three may land in any order, and each keeps the others' lines.

**Gate:** two rows in `cli-no-hand-twins.test.ts`: a `relativePath` or folder `path` compared with a bare `= ?`, and a `LIKE ?` on either without `ESCAPE`. Each has a planted sample. S16.P1 also moves `docs-write-preview.test.js` onto tables built from `DDL.md` (`__tests__/helpers/cli-fixture-instance.js`), and a new case in `cli-chokepoints.test.js` fails on a CLI test that creates a `doc_mount_*` table by hand.

### 5.2 Store plans

**`lib/mount-index/file-plans.ts`** (domain):

```ts
export interface PlannedPlace {
  store: string; storeId: string
  path: string                                   // as the store spells it when something is there
  kind: 'file' | 'folder' | 'link' | 'none'
  leadsTo?: 'file' | 'folder' | 'nowhere' | 'outside'    // a symbolic link: where it goes
  sizeBytes?: number; sha256?: string | null     // null: on disk and not indexed
  heldIn?: 'disk' | 'database'; indexed?: boolean
  files?: number; folders?: number; unindexed?: number   // a folder's contents
  version: StoreVersion | null                   // S8's; null when nothing is there
}
export interface PlacementPlan {
  target: PlannedPlace
  requestedPath: string | null                   // when the store would use another name
  nameIsCertain: boolean                         // false: a picture whose conversion could still fail
  outcome: 'create' | 'replace' | 'refused'
  inTheWay: PlannedPlace | null
}
export interface DeletePlan { target: PlannedPlace; outcome: 'delete' | 'nothing' | 'refused'; associations: FileAssociation | null }
export interface FolderDeletePlan { target: PlannedPlace; outcome: 'delete' | 'not-empty' | 'nothing' | 'not-a-folder' }

export function planWrite(input: { mountPointId: string; relativePath: string; force?: boolean }): Promise<PlacementPlan>
export function planCopy(input: CopyOpts): Promise<PlacementPlan & { source: PlannedPlace }>
export function planDelete(input: { mountPointId: string; relativePath: string; dissociate?: boolean }): Promise<DeletePlan>
export function planDeleteFolder(input: { mountPointId: string; relativePath: string }): Promise<FolderDeletePlan>
```

- **A plan is made from a `Place`.** It looks with S8's `lookAt`, and judges with `isFree`, `entryOf` and `occupant` (S8.P17). `plannedPlace(place)` is the one function that turns a `Place` into what a client is shown. This file asks no question of its own about the index or the disk, so there is no second copy to drift. The old questions (`destExists`, `isAtPath`, `findFileEntry`) are gone by then (S8.P19).
- **The act starts with the plan.** `writeFileUnpublished`, `copyFileUnpublished`, `deleteStoreFileAtPath` and `deleteEmptyFolder` call the plan function, refuse what it refuses, and then act through the volume. If S8 or S9 has renamed one of them by then, the plan goes into the function that holds the guard and the uses. The shared part is what makes the preview true.
- **No import cycle.** `file-ops.ts` calls the plans, so the plans may not import it. They import `lib/mount-index/volume/` and the uses of a file. The layering test's cycle check holds this.
- **The act still checks again.** Between the plan and the write another writer may arrive. The volume checks its `Expect` with the write, and that stays. A plan is information, never a permission.
- **A plan asks everything the act asks first:** whether the store may be written to, the path rules, whether the store's folder can be reached, and what is there. It takes the same `shared` lease as the act (S9.P8), so a closed store, an archived character's vault or a conversion under way gives the act's own sentence. A `shared` request never waits, and the act's own request joins it. A bad path or a missing source throws the same `FileOpError` as the act.
- **It reads strictly.** "Could not read" throws. It never becomes "free".
- **A name that depends on conversion stays honest.** The plan does not have the bytes. For a picture going to a database store, it looks at both names `possibleStoredBlobPaths` gives. `inTheWay` names whichever would refuse the write.
- **The two write routes share one plan.** `write-file` and the item `PUT` differ today in which names they check (§4). From S8.P28 both shape one `put`. The plan's tests run each case through both routes. A case where they still differ is a bug with its own issue.
- **A symbolic link is named as one,** with where it leads (D9). A write goes to the file it leads to and a delete takes the link, as S8 has it.

**The actions.** Four on `POST /api/v1/mount-points/[id]`: `plan-write`, `plan-copy`, `plan-delete` and `plan-delete-folder`. The registry declares them as reads. They use `serve` and `defineBody` (S5.P9), so their bodies are strict. They save nothing, so S5's gate on saves lists them as "not a save". Each logs at debug level with the store, the action and the outcome, and publishes nothing.

**The CLI.** `packages/quilltap/lib/store-plans.js` has `askPlan(flags, mount, action, body)` and the lines printed for each outcome.

- With `--write` no plan is asked for: the act answers for itself.
- Without `--write`, the preview needs the running server, and so does `--dry-run`. The act needed it already. With no server the command exits 6, as the act would.
- An older server answers 400 "Unknown action". The client already words that as a server older than the CLI.
- `stores delete --dry-run` now names the uses that would refuse the delete, before it is tried.

Then `previewPath`, `possibleStoredPaths`, `isGeneralStore`, `planDestination`, `previewWrite` and `previewCopy` go. So do the core's exports of `mimeForExtension`, `possibleStoredBlobPaths` and `isUnderThemeDraftsFolder`.

**What was shown is what is replaced.** A person reads the preview, thinks, and answers `y`. In that time the file may have changed. A plan carries `target.version`, S8's `StoreVersion`, as plain JSON. The act's request takes `expected`: the version shown, or `absent`. The route passes it to the `expect` argument that S8.P28 gives the acts.

If something else is there, the act writes nothing and answers S5.P22's 409: code `CHANGED_ELSEWHERE`, with `details.current.target` holding the `PlannedPlace` as it is now. That is one answer for all three of the volume's refusals. For a file that has gone, `target.kind` is `none`. The CLI shows it and asks again on a terminal. With no terminal it fails with that answer. A line with `--write` sends no `expected`. A server older than 5.1 ignores the field and behaves as today.

**Gate:** `__tests__/unit/lib/mount-index/plan-before-act.test.ts` fails when one of the four acts does not call its plan function, and when `DC` calls `confirmPreview` for a store verb without a plan from the server.

### 5.3 The maintenance registry

**`lib/background-jobs/maintenance/registry.ts`** (orchestration):

```ts
export interface MaintenancePass {
  readonly mode: 'plan' | 'act'
  readonly now: number
  /** Ids an earlier step of this pass would remove. Filled in `plan` mode only. */
  readonly gone: { conversationChunks: Set<string> }
}
export interface SweepResult {
  due: number                         // rows or files removed, work queued or finished (would be, in `plan`)
  parts?: Record<string, number>
  atLeast?: true                      // an earlier step may free more
}
export interface MaintenanceSweep {
  readonly key: string                // today's failure keys
  readonly label: string              // plain words, for the CLI
  readonly kind: 'removes' | 'queues' | 'finishes'
  sweep(pass: MaintenancePass): Promise<SweepResult>
}
export const MAINTENANCE_SWEEPS: readonly MaintenanceSweep[]
```

- **One function for both modes.** A sweep selects what is due and then, only in `act` mode, changes it. `pruneEmbeddingStatus` works this way today. A separate count function would be a second copy of the rule.
- **The order is the order of the array.** It is today's 16, with the three that other specs have added by then. The 19 are: **pending-operations**, jobs, **autonomous-run-usage**, assets, caches, orphan-store-children, orphans, terminals, orphan-transcripts, orphan-thumbnails, fold-other-catchup, fold-episode-catchup, builtin-refit, history-sweeps, orphan-conversation-chunks, embedding-status-prune, **unembedded-chunks**, conversation-render-reconcile, unsent-console-uploads.

  | New step | From | Kind | Why it stands there |
  |---|---|---|---|
  | `pending-operations`: finish deletes and letters that were cut off | S11.P15 | finishes | First, so that files it lets go of are swept in the same pass |
  | `autonomous-run-usage`: usage rows older than 35 days, but not those of a current run | S12.P8 | removes | Beside the other step that goes by age alone |
  | `unembedded-chunks`: queue store chunks that have no vector | S9.P6 | queues | After the prune, because it reads the status rows |
- **A preview allows for the steps before it.** The orphaned-chunk step adds its ids to `gone`, and the embedding prune treats them as gone. A record whose entity and profile are both gone is counted once. The orphaned-file step says `atLeast`, because an unfinished delete or an old picture may free more. A link whose store has vanished needs no allowance: the keys of S9.P17 do not let one exist.
- **A failure is a result.** By S1.P28 every read throws, and by S1.P13 every write does, so a step needs no scope around it. `withStrictRepositoryFailures` is gone and is not used here. Each step ends as `{ key, status: 'done', ...result }` or `{ key, status: 'failed', message }`. Nothing turns a failure into zero. One failure does not stop the rest.
- **The time is stamped by the pass and by nothing else,** after every step of the registry has had its turn. A step that failed does not hold the stamp back, or an instance with one lasting fault would sweep at every start.

`runMaintenancePass(mode)` in `scheduled-maintenance.ts` replaces the 16 hand-written calls. `runScheduledMaintenance` is `runMaintenancePass('act')`. The log line keeps its text and carries the list of results. The pass stays under the name S13.P13 gives it in the log of held loops, and a plan runs under a name of its own.

A sweep added later is an entry in the array, with both modes. The gate fails on one without.

**One pass at a time.** `createIntervalScheduler` gains `runNow()`, which answers `{ joined, result }`. It joins a full pass already under way and starts one otherwise. If the start-up tick is running and decides to skip, `runNow` starts a pass after it. A pass started by hand is therefore held by the same drain, lock and shutdown rules as the daily one, and by the exclusive scope (S11.P22), which stops the schedulers. While the schedulers are suspended `runNow` refuses with a 409. A request that arrives during a restore gets that scope's 503 before it reaches the route.

**The route.** `server/routes/v1/system/maintenance/route.ts`:

| Request | Answer |
|---|---|
| `GET` | `{ lastMaintenanceSweepAt, running }` |
| `GET ?action=plan` | `{ lastMaintenanceSweepAt, sweeps: [...] }`, nothing changed |
| `POST ?action=run` | `{ joined, sweeps: [...] }` when the pass has ended |

The pass is not tied to the request. A CLI that gives up waiting leaves it running.

**The CLI.** `maintenance status` prints the plan. `maintenance run` shows the plan, asks, and then runs. Both need the server (`needsServer: 'always'`). A run with a failed step prints it as failed and exits 1, with the results in `error.details`. The JSON shapes `MaintenanceStatus` and `MaintenanceRun` change to the list. They go into the changelog and the README as a change for scripts.

`MC` is left with two thin handlers and no SQL. Everything else in it goes, with its two SQL tests and `maintenance-status-window.test.js`, whose cases move to the server's tests. The core drops `CHUNK_CHAR_BUDGET`, `exceedsChunkBudget`, `retentionCutoff`, `staleChatDaysFromSetting` and the four retention windows, once a search shows no other reader in the CLI.

**Gate:** `maintenance-registry.test.ts` holds the order, unique keys, and that `setLastMaintenanceSweepAt` has one caller. `maintenance-registry.integration.test.ts` runs every entry on real SQLite with something due for each: `plan` changes nothing, and `act` then reports the same numbers. A new entry with nothing due in the fixture fails.

### 5.4 A backup beside a running server

`BEGIN EXCLUSIVE` for the length of a copy stops the server's reads. A weaker lock lets reads in, but the server's saves then wait on its one thread and fail after five seconds. Two processes cannot copy a busy rollback-journal database without one of them losing. So when a server is running, the server makes the copy.

- **`lib/database/backends/sqlite/snapshot.ts`** (data): this is the one function that copies an open database to a file.

  ```ts
  export function snapshotDatabase(
    which: 'main' | 'llm-logs' | 'mount-index', destPath: string,
  ): { sizeBytes: number; durationMs: number }
  ```

  It opens a read-only connection of its own, prepared as the server's others are, runs `VACUUM INTO`, and closes it. It is synchronous. It refuses a `destPath` that exists. A partial file is removed on failure, and the failure is thrown. `physical-backup.ts` and the `snapshot` action call it, and so does the safety copy of S11.P23. That phase adds what a safety copy needs beside it: the marker, the check for free space, and the plain copy of a database that will not open.
- **`POST /api/v1/system/backup?action=snapshot`** takes `{ databases: ['main' | 'llm-logs' | 'mount-index', …] }` and answers `{ folder, copies: [{ database, file, sizeBytes, durationMs } | { database, error }] }`. It always writes under `data/backups/<time>/`. The request names no path, so no client can choose where the server writes. It runs under `runStoppable('backup', …, { mustFinish })` and yields between databases. An older server refuses the action before it reaches the default backup.
- **The CLI:** when the lock is active, it asks the server, then reopens each copy and runs `quick_check` as today. With `--out` it moves the files to that folder. When there is no live lock, it claims the instance lock, takes `BEGIN IMMEDIATE` and copies the file itself, with `COPYFILE_FICLONE` so that a disk that can clone does.
- If the lock is active and the server does not answer, the command fails (exit 6) and says to stop the server. It does not fall back to locking the files.

The server does nothing else while it copies one database. Nothing fails, but on a very large database it stops answering for that time. The log records how long. The help says so, in place of "takes milliseconds".

### 5.5 What a statement really changes

`changes` stays: the rows the statement names. A second figure says what went with them.

`previewStatement` reads `total_changes()` before and after. When it moved by more than `changes`, something else changed too. Then the row count of every ordinary table is compared, before and after, inside the transaction that is rolled back. Virtual tables, their shadow tables and views are left out (`PRAGMA table_list`). The preview gains `otherRows: { chat_messages: -3, … }`, and the text says "and would also remove 3 rows of chat_messages". Rows changed and not added or removed, such as a reference set to null, are not counted. The text says "other rows may change" when the totals differ and no count did.

Counting before needs the counts first, so the preview runs the statement once to learn whether to count, rolls back, and runs it again only if needed. A real run (`--write`) prints its own `changes`, and when the totals differ adds "Other rows changed with them; `--dry-run` lists them." The envelope gets `otherRowsChanged: true`.

### 5.6 One door for writes

**`packages/quilltap/lib/write-door.js`:**

```js
/** Claim the lock, check the version, load the key; release whatever happens. */
async function withWriteSession(ctx, { purpose }, work)   // purpose: 'change' | 'copy'
// work({ dataDir, pepper, openForWrite })
//   openForWrite('main' | 'llm-logs' | 'mount-index', { mustExist = true })
async function withInstanceLockOnly(dataDir, reason, work) // restore-key alone
```

As built, both signatures differ a little; §9 says how.

- **The order is the lock, then the version, then the open.** The version is read under the lock, so a newer server cannot start in between.
- **The rule is the server's:** refuse when this CLI's version is lower than `highest_app_version` by `compareVersions`. `isOlderThanInstance(appVersion, storedVersion)` goes in `lib/utils/semver.ts`, and `version-guard.ts` uses it too. No stored version, or one that is no version, is allowed, as the server allows it. A main database that is missing is allowed. One that is there and cannot be read is an error, not "no version".
- **The refusal** is a new code, `VERSION_TOO_OLD` (exit 7). The hint is `npx quilltap@<version>`. There is no override flag.
- **`copy`** skips the version check. An offline backup changes nothing, and an older CLI must still be able to make one.
- **`restore-key`** is the one exemption. It runs before any key opens the database, so it cannot read the version.
- The rolled-back preview of `db sql` goes through the door as well. It holds the lock today, and what it previews would be refused.

**Gate:** in `cli-chokepoints.test.js`: `acquireWriteLock` and `readonly: false` appear only in `write-door.js`, and `withInstanceLockOnly` has one caller.

### 5.7 Rules held by a comment

Each copy the CLI keeps "in step" by comment is imported, or a test compares the two.

| Copy in the CLI | Becomes |
|---|---|
| `TEXT_FILE_TYPES` and four `IN` lists, `DC` | `EDITABLE_TEXT_FILE_TYPES`, moved to the leaf `lib/schemas/text-document-types.ts` and re-exported; in the core |
| `JOB_STATUSES`, `jobs-commands.js`; `JOB_END_STATUSES`, `DC` | `lib/schemas/job-status-sets.ts` (S4.P5), in the core. `JOB_END_STATUSES` is `FINISHED`; `JOB_STATUSES` is `UNFINISHED` and `FINISHED` together, and a test holds that equal to `BackgroundJobStatusEnum` |
| `isDatalessStat`, `file-verify-commands.js` | `isNotFullyMaterialized`, `lib/files/cloud-placeholder.ts`, already pure; the macOS test stays the command's own |
| Bundle and sidecar names and the id test, `DB` | the leaf `lib/characters/archive-bundle-names.ts`, which `archive-bundles.ts` re-exports; in the core |
| The three vault file lists, `DB` | a pure table in `lib/characters/vault/paths.ts` that `layout.ts` is checked against; in the core |
| Optimize steps, `DB` | `OPTIMIZE_STEPS` in the leaf `lib/database/backends/sqlite/optimize-steps.ts`, used by `daily-db-optimize.ts`; in the core |
| `databaseState`, `dbkey-restore.js` | `getDatabaseEncryptionState`, with its logger passed in; in the core (S16.P8) |
| `LINK_SOURCE_SQL`, `DC`; the scan in `graph-integrity.js` | stay; a parity test compares them with the server's answers on one fixture |

`getDatabaseEncryptionState` retries a busy file and can answer `unknown`. `restore-key` treats `unknown` as "not proved" and writes no key.

### 5.8 Gates that see the CLI

**`__tests__/unit/cli/cli-sql.test.ts`** with the baseline `architecture/cli-sql.json`:

| Holds | Fails on |
|---|---|
| Statements per module: `.prepare(`, `.exec(` and `.pragma(` calls in hand-written CLI code | a module over its number, a module not listed, and a number higher than the tree |
| Changing SQL: a string that starts with or holds `INSERT INTO`, `UPDATE … SET`, `DELETE FROM`, `REPLACE INTO`, `DROP`, `ALTER` or `CREATE TABLE` | any, outside a list that starts with `MC` and is empty after S16.P13. Help text in the catalogue is left out by folder |
| A copy held by comment: "mirrors", "in step with", "keep the two" in a comment that names a file under `lib/` | any that is not in the parity list of §5.7 |

It parses with the shared `stripComments` and the syntax tree, and has a planted case for each row.

`delete-path-chokepoint.test.ts` scans `packages/quilltap/lib` from S16.P5, with `MC` as an allowed file. S16.P13 removes that entry, and the paragraph that explains the exemption. `cli-no-hand-twins.test.ts` stays: it names copies that must not come back.

### 5.9 The five questions

1. **What changes while this runs?** A store between the preview and the answer: S16.P19. A pass under way when another is asked for: it is joined. The version between the check and the open: both are under the lock.
2. **What if a step fails?** A plan that cannot read throws. A sweep that fails says so and the rest run. A copy that fails leaves no partial file. No server means exit 6, never an offline guess.
3. **Who else?** Plans are the first half of the acts, so the Library, the tools and the CLI meet one rule. The daily tick, the start-up tick and the CLI run one registry. The stamp has one writer.
4. **Where else, and on what data?** Beside an older server: new action names are refused, not half understood. In Docker: the server names no host path. On an instance a newer version has opened: writes are refused.
5. **Zero, two, many, huge, slow?** An empty instance gives a list of zeros and not errors. Two CLIs join one pass. A plan over thousands of chats yields through S13.P14's walker. A large database stalls the server for its copy, and the help says so.

### 5.10 What is deleted

- `DC`: `previewPath`, `possibleStoredPaths`, `isGeneralStore`, `planDestination`, `previewWrite`, `previewCopy`, `TEXT_FILE_TYPES`, `JOB_END_STATUSES`.
- `MC`: `sweepOrphanedMountFiles`, `judgeDeadStatusRows`, `countOrphanedConversationChunks`, `countChunksToRerender`, `countOrphanedFiles`, `readLastSweep`, `readStaleChatDays` and every statement.
- `scheduled-maintenance.ts`: the 16 hand-written calls, `runSweep` and `MaintenanceSweepSummary`.
- `DB`: the exclusive copy beside a live server. `dbkey-restore.js`: `databaseState`.
- The core exports that only these used.
- The CLI's exemption in `delete-path-chokepoint.test.ts`.

## 6. Phases

Every phase leaves the tree green: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, the unit and integration suites. Every phase adds to `docs/CHANGELOG.md`, and debug logging on each server path it touches. A phase that changes what the core reaches runs `npm run build:cli-core` and updates `inputs.json`. No CLI phase bumps a version by hand: `update_version.sh` keeps the package in step. No phase has a migration, adds a table, changes a plugin, touches `web/` or edits `lib/backup/restore/restore.ts`. None is high risk, so none stops for the owner.

Flags: **B** a bug fix a user could notice; **C** a change under `packages/quilltap`; **n** neutral, edits no existing test. "Rules" means a file under `docs/developer/rules/`. Sizes: small is under a day of review, medium a few files with judgment. "By hand" marks a pass on the scratch instance. Each may be deferred: it then goes under "Waiting on the owner" in the runbook, and the queue carries on.

### Fixes that need nothing built

**S16.P1. Store lookups use the server's path rules.** Flags: B C. Medium, low risk. Closes L292, L298, L300.

- What: §5.1. `store-path-sql.ts`, the core exports, `DC` `handleFiles`, `resolveLsTarget`, `fetchLsRows`, `handleLs`, `buildFolderTree`, `handleRead`, `readRaw`, `readRendered`, and `previewPath`, which keeps its own escaped counts until it goes. `docs-write-preview.test.js` moves to tables built from `DDL.md`.
- Needs: nothing. S8.P13's `parseStorePath` replaces the cleaner's inside later. S9.P4 and S10.P7 change one line each in `readRendered`, `resolveTextForLink` and `readRaw`. This phase owns the path rules and leaves those lines as it finds them, in any order.
- Tests first, in a new `__tests__/integration/packages/quilltap/stores-path-rules.integration.test.js` on the fixture instance. With `Notes.md` stored: `write --force --dry-run` of `notes.md` names `Notes.md` as the file it would replace, plain `--dry-run` says it would be refused, and `delete --dry-run` finds it. `read ./notes.md` prints the file, plain and rendered. With `Act_1/` and `ActX1/`: `ls -R`, `tree` and `files --folder` list only the first, and `rmdir --dry-run` of a missing `Act_1` says there is no such folder.
- Gate: the two rows and the fixture rule of §5.1.
- Docs: `document-stores.md` (the path rule names the new file), `packages/quilltap/README.md`.

**S16.P2. `maintenance run` leaves the server's sweep time alone, and says when a sweep failed.** Flags: B C. Small, low risk. Closes L293, L297.

- What: `handleRun` stops writing `lastMaintenanceSweepAt`. Only a mount-index file that is not there (`NOT_FOUND`) counts as "none". Any other failure leaves `orphanedFiles: null`, adds a warning, lets the other sweeps finish, and exits 1 with the summary in `error.details`. `countOrphanedFiles` tells the same two cases apart.
- Needs: nothing.
- Tests first, in `__tests__/integration/packages/quilltap/maintenance-run.integration.test.js`: after a run the stored time is what it was. With an unreadable mount index the run exits 1 and does not print zero, and `status` does not say there is no such database.
- Docs: README, `help/data-retention.md`.

**S16.P3. `db sql` says what else would change.** Flags: B C. Small, low risk. Closes L295.

- What: §5.5 in `previewStatement`, `execute` and `printResult`, and the output schema.
- Needs: nothing.
- Test first, in `db-raw-sql-qt-text.integration.test.js`: a dry-run delete of a chat reports the rows the database itself ties to it (its conversation chunks; corrected 2026-12-31: `chat_messages` has no foreign key, so a chat's messages are not removed by SQL and are not listed). A delete with nothing below it reports no other rows and counts nothing. The search index's own tables are never listed. A `RETURNING` statement and one that sets a reference to null are covered.
- Docs: README, `help/database-protection.md`.

**S16.P4. A backup beside a running server is made by the server.** Flags: B C. Medium, medium risk. Closes L294.

- What: §5.4. `snapshot.ts`, `physical-backup.ts`, the `snapshot` action, `cmdBackup` and `backupOneDb`.
- Needs: nothing. This phase owns `snapshotDatabase`; S11.P23 builds the safety copy on it.
- Tests first: in `db-backup.integration.test.js`, with a live lock and a stub server, the command asks for a snapshot and opens no database for writing. In a new `__tests__/integration/lib/database/snapshot.integration.test.ts`: the copy opens with the instance's key and passes `quick_check`; it works while another connection has a transaction open; a failure leaves no file and throws. A write-ahead-log database is covered. A live lock with no answer is exit 6, and no file is locked.
- By hand: the time the server stops answering, for a large file. May be deferred.
- Docs: README, `help/database-protection.md`, API.md through its generator, `data-and-jobs.md`.

### The gates and the write door

**S16.P5. The gates see the CLI.** Flags: none. Small, low risk.

- What: §5.8. Tests and `architecture/cli-sql.json` only.
- Needs: S17.P1 (`delete-path-chokepoint.test.ts` uses the shared `stripComments`, so it sees all of a CLI file), S17.P5 (the fence helper, which the new test and its planted cases use).
- Docs: `platform.md`, "The CLI's generated bundles".

**S16.P6. One door for writes, with the version checked.** Flags: B C. Medium, medium risk.

- What: §5.6. `write-door.js`; `db-raw.js` `sql` and `repl`, `DB` `optimize` and `backup`, `MC` `handleRun`, `dbkey-restore.js`; `isOlderThanInstance` in the server's guard and the core; the new exit code; the stale comments in `lib/cli-core/index.ts`.
- Needs: S16.P4.
- Test first, in `exit-codes.integration.test.js`: on an instance stamped with a higher version, `db sql --write`, its dry run, `db repl --write` and `db optimize --write` are refused and change nothing. A read, an offline `db backup` and `instances restore-key` work. A missing stamp is allowed. A main database that cannot be read is an error. The lock is released after each refusal.
- Gate: the chokepoint rows of §5.6.
- Docs: README (Locking, exit codes), `help/cli-scripting.md`, `CLI.md`, `data-and-jobs.md`.

**S16.P7. Rules held by a comment are imported.** Flags: C n. Medium, low risk.

- What: the table of §5.7, but for the header check. The leaves, their re-exports and the core exports.
- Needs: S16.P5, S4.P5 (the status sets).
- Tests: `cli-store-reads-parity.test.ts` runs `stores ls` and the `memories validate` scan beside the server's repositories on one fixture. The vault file lists are compared with the layout before they move. If they differ, that is a bug with its own issue and a changelog entry, and the phase gains a B.
- Gate: the parity list of §5.8 shrinks to the two that stay.
- Docs: `platform.md`.

**S16.P8. `restore-key` judges a database file as the server does.** Flags: B C. Small, medium risk.

- What: `getDatabaseEncryptionState` takes its logger as an argument, joins the core and replaces `databaseState`. `unknown` proves nothing and stops the restore.
- Needs: S16.P7.
- Test first, in `dbkey-restore.test.js`: a header read that fails once with `EAGAIN` is tried again. One that always fails stops the command with no key written. If the first case passes on `HEAD` the phase is only the shared code.
- Docs: README.

### Maintenance

**S16.P9. The pass is a registry.** Flags: B. Medium, medium risk.

- What: `registry.ts` with the 19 entries of §5.3 in `act` mode, `runMaintenancePass`, the per-step result, one writer of the stamp, `runNow` on the scheduler, and the comment on `isStale`. The three newer steps are functions already; this phase moves their calls into the array.
- Needs: S1.P13 (a write that fails throws), S1.P28 (a read that fails throws, with no scope), S9.P6, S11.P15, S12.P8 (the three added steps). Without the first two a failed sweep still answers zero.
- Tests first: `maintenance-registry.test.ts` (order, keys, one stamp). A sweep whose delete fails is reported failed, and the others run. `interval-scheduler.test.ts`: a second `runNow` joins the first; one that meets a start-up tick that skips still runs a pass; a suspended scheduler refuses. `scheduled-maintenance-699.test.ts` keeps its cases over the new result.
- Docs: `data-and-jobs.md` (a new sweep is an entry).

**S16.P10. The database sweeps can be planned.** Flags: B. Medium, low risk.

- What: `plan` mode for pending-operations, jobs, autonomous-run-usage, orphan-store-children, orphans, terminals, orphan-conversation-chunks, embedding-status-prune, unembedded-chunks and conversation-render-reconcile, with `gone`. `pruneEmbeddingStatus` counts rows, once each. The plan of pending-operations counts the records and runs no step. The plan of unembedded-chunks counts what would be queued and queues nothing.
- Needs: S16.P9, S9.P18 (the store-children sweep loses the half that the keys replaced, so no plan is written for it).
- Test first, in `maintenance-registry.integration.test.ts` on real SQLite: for each entry, `plan` changes nothing and reports what `act` then removes. One record whose memory and profile are both gone counts once. The records of an orphaned chunk are in the plan. A usage row of a current run, a chunk that failed for good and a chunk in a closed file are not. With no embedding set up, unembedded-chunks plans zero.
- Gate: an entry with no `plan` case is named in a list that S16.P11 empties.

**S16.P11. The file and chat sweeps can be planned.** Flags: n. Medium, medium risk.

- What: `plan` mode for assets, caches, orphan-transcripts, orphan-thumbnails, the two fold catch-ups, builtin-refit, history-sweeps and unsent-console-uploads.
- Needs: S16.P10, S13.P14 (the row walker, `forEachRow`), S13.P24 (the chat sweeps already walk their rows with it).
- Tests: the same integration suite. The list of entries with no plan is empty.

**S16.P12. The maintenance route.** Flags: none. Small, low risk.

- What: §5.3's route, written with `serve`, its contract entry and the generated route table. No caller yet but tests.
- Needs: S16.P11, S5.P9 (`serve` and strict bodies). S11.P22's exclusive scope refuses it like any request.
- Tests: `__tests__/unit/server/system-maintenance-route.test.ts`: a plan changes nothing and stamps nothing; a run stamps; two runs at once are one pass; a failed step is in the answer.
- Docs: API.md through its generator.

**S16.P13. The CLI's maintenance commands ask the server, and the SQL engine goes.** Flags: B C. Medium, medium risk. Closes L296.

- What: `MC` becomes two thin handlers. The catalogue entries, the output schemas, and the core exports nothing uses any more.
- Needs: S16.P5, S16.P12.
- Test first, in the CLI's maintenance suite against a stub server: the preview prints the server's plan and no database is opened. `run --write` prints the results, a failed step exits 1, no server exits 6, an older server says so. The counts themselves are held by S16.P10's suite, whose double-count case fails on `HEAD`'s rule.
- By hand: `maintenance run` on an instance with something due for each step. May be deferred.
- Gate: the list of modules with changing SQL is empty, `MC` leaves the delete gate, and the count for `MC` is zero.
- Docs: README, `CLI.md`, `help/data-retention.md`, `help/cli-scripting.md`, `data-and-jobs.md`.

### Store plans

**S16.P14. Writes and copies start with a plan.** Flags: n. Medium, medium risk.

- What: `file-plans.ts` with `plannedPlace`, `planWrite` and `planCopy`, made from S8's `Place`. `writeFileUnpublished` and `copyFileUnpublished` call them. No file of the old questions is written: S8.P19 has deleted them. What each act sends the volume as its `Expect` does not change here.
- Needs: S8.P26 (one copy), S8.P28 (uploads and writes go through `put`), S9.P8 (the `shared` lease a plan takes).
- Tests: `__tests__/integration/lib/mount-index/file-plans.integration.test.ts` runs each case of a matrix twice, planning and then acting, and compares: store kind, free, taken, taken in another letter case, on disk and not indexed, an upload kept in the database, a picture whose stored name is taken, a theme draft, a closed store, a store being converted, a folder that is away, a symbolic link to a file, to a folder and to nothing. Writes run through both write routes. The existing `file-ops` suites pass as they are.
- Gate: `plan-before-act.test.ts`, first two acts.

**S16.P15. Deletes start with a plan.** Flags: n. Small, medium risk.

- What: `planDelete` and `planDeleteFolder`, called by `deleteStoreFileAtPath` and `deleteEmptyFolder`.
- Needs: S16.P14, S8.P27 (folders in the volumes, with a listing that throws when it fails), S1.P2 (a failed read of a file's uses throws).
- Tests: the same suite: a file in use, one in use with `dissociate`, a file not indexed, nothing there, a folder with an unindexed file in it, a linked folder, a broken link. The uses in the plan are those in the refusal. A failed read of the uses throws.
- Gate: all four acts.

**S16.P16. The four plan actions.** Flags: none. Small, low risk.

- What: the actions, their strict schemas, the contract entries, the generated route table.
- Needs: S16.P15, S5.P9 (`serve` and `defineBody`).
- Tests: a route suite: each action answers its plan, changes no row and no file, and publishes nothing. An unknown key is a 400. A closed store answers as the act does.
- Docs: API.md through its generator, `document-stores.md`.

**S16.P17. `stores write` and `stores copy` ask for their preview.** Flags: B C. Medium, low risk. Closes L299.

- What: `store-plans.js`, `handleWrite`, `handleFileOp`. `planDestination`, `previewWrite`, `previewCopy`, `possibleStoredPaths`, `isGeneralStore` and three core exports go.
- Needs: S16.P16.
- Test first, in `file-plans.integration.test.ts`: a file on disk that no scan has indexed is `replace` with force and `refused` without. In the CLI's suite: the command prints that plan and opens the mount index only to resolve the store's name. `docs-write-preview.test.js` keeps its cases as assertions on what is asked and printed. Its rule that a preview needs no server is reversed, and the commit says so.
- Docs: README, `CLI.md`, `help/cli-scripting.md`.

**S16.P18. `stores delete` and `stores rmdir` ask for their preview.** Flags: B C. Small, low risk.

- What: `handleDelete`, `handleRmdir`. `previewPath` goes. The catalogue line that says the preview does not check a file's uses goes.
- Needs: S16.P17.
- Tests: the preview names the uses. `guards.integration.test.js` has a case called "looks the file up in the store, offline", which changes to the server's answer.
- Gate: `plan-before-act.test.ts` covers the CLI, and the count for `DC` drops.
- By hand: each of the four previews in a real terminal, answering `n` and then `y`. May be deferred.
- Docs: README, `help/mount-points.md`.

**S16.P19. The act keeps to what the preview showed.** Flags: B C. Medium, medium risk.

- What: §5.2, last part: `expected` on the requests of `write-file`, `copy-file`, `delete-file` and the item `PUT`, passed to the `expect` argument of `writeFile`, `copyFile`, `deleteStoreFileAtPath` and `storeMountFile`. A refusal becomes the 409. The CLI shows the new state and asks again. `stores rmdir` sends nothing: a folder that is no longer empty is refused by the act itself.
- Needs: S16.P18, S8.P28 (the acts take `expect`), S5.P22 (`ChangedElsewhereError` and its body).
- Tests first: a file replaced between the preview and the `y` is not overwritten, and the new preview names the new file. A file that appears at a path shown as free is not replaced. A file that is gone is a 409 whose target is `none`, and nothing is made. Each case runs on both kinds of store. `--write` alone overwrites as before.
- Docs: API.md through its generator, README, `help/cli-scripting.md`.

**S16.P20. The rules files and the last leftovers.** Flags: C n. Small, low risk.

- What: a search for exports of the core and of `DC` that nothing uses; `CLI.md`'s account of why previews and maintenance are server-side, in one section with sync and memories; the glossary if a name changed. `architecture/cli-sql.json` is set to the final counts.
- Needs: S16.P13, S16.P18.

## 7. Tests and gates

| Gate | File | Fails on | Phase |
|---|---|---|---|
| Path rules | `__tests__/unit/cli/cli-no-hand-twins.test.ts` | a bare path equality or an unescaped folder `LIKE` in the CLI | P1 |
| Honest fixtures, one write door | `packages/quilltap/lib/__tests__/cli-chokepoints.test.js` | a hand-made `doc_mount_*` table in a CLI test; a lock claim or writable open outside `write-door.js` | P1, P6 |
| The CLI's SQL | `__tests__/unit/cli/cli-sql.test.ts`, `architecture/cli-sql.json` | more statements than the baseline; SQL that changes data; a copy held by a comment | P5 to P20 |
| Mount-index deletes | `__tests__/unit/lib/mount-index/delete-path-chokepoint.test.ts` | a delete from `doc_mount_*` in the CLI | P5, P13 |
| Copies that stay | `__tests__/unit/cli/cli-store-reads-parity.test.ts` | the CLI's answer differs from the server's on one fixture | P7 |
| The registry | `__tests__/unit/background-jobs/maintenance/maintenance-registry.test.ts` | order, a key used twice, a second writer of the sweep time | P9 |
| Plan equals act, sweeps | `__tests__/integration/lib/background-jobs/maintenance-registry.integration.test.ts` | a plan that changes something or differs from the run; an entry with nothing due in the fixture | P10, P11 |
| Plan equals act, stores | `__tests__/integration/lib/mount-index/file-plans.integration.test.ts` | a plan that differs from the act in any cell | P14, P15 |
| The act begins with its plan | `__tests__/unit/lib/mount-index/plan-before-act.test.ts` | an act that skips it; a store preview not from the server | P14 to P18 |

The CLI's own suites use a stub server (`helpers/server-stub.js`). A stub repeats what its author believes. So each stubbed answer for a plan or a pass is checked against the route's response schema.

By hand on the scratch instance: S16.P4's stall, S16.P13's pass and S16.P18's four previews, as their entries say. All three may be deferred.

## 8. Decisions

**The owner's, 2026-12-28:** D1 (commits; no phase here stops for the owner), D2 (the CLI package is in scope), D3 (an issue for each bug, closed with `Fixes #N`), D4 (change the defaults: the preview is the server's), D6 (a plan or a sweep that cannot read says so), D7 (S16.P19 follows it for files), D9 (a plan names a symbolic link as one and treats it as S8 does), D10 (a plan counts an upload kept in the database as there), D12 (the runbook runs in order).

**Settled in this spec.** Items 1 to 3 are the three rulings the audit asked for, with its recommendations adopted.

1. **`maintenance run` needs the running server; the offline engine goes** (before S16.P13). Eleven of today's sixteen sweeps cannot be done in SQL, and the other five were wrong in small ways. The cost is that an instance that will not start cannot be swept. Nothing in a sweep helps such an instance start.
2. **Store previews and `--dry-run` need the running server** (before S16.P17). The act needs it already.
3. **An offline CLI write to an instance a newer version has opened is refused; `restore-key` is exempt** (before S16.P6). The server refuses to open it, and an older CLI knows no more about the newer tables. The way through is `npx quilltap@<version>`, not a flag.
4. **`maintenance status` needs the server too, and its JSON shape changes** (before S16.P13). An offline count is a second copy of the sweep's rule, which is what was wrong.
5. **A running server makes the backup itself, and stops answering while it copies each database** (before S16.P4). A pause loses nothing. A lock held by another process makes reads and saves fail.
6. **If a server holds the lock and does not answer, `db backup` fails** (before S16.P4). A fallback would take the lock that causes the fault, on the server least able to bear it.
7. **An offline backup claims the instance lock** (before S16.P4). A server that starts during it is refused, as it is during `db optimize`.
8. **An offline backup skips the version check** (before S16.P6). It changes nothing.
9. **The sweep time is stamped when every step has had its turn, failed ones included** (before S16.P9). Otherwise one lasting fault sweeps at every start. The failure is in the log and in the CLI's answer.
10. **A pass asked for while one runs joins it** (before S16.P9). Two passes would do the same work twice.
11. **Plan and run are one function with a mode, not a count beside a run** (before S16.P9). Two functions drift, and S16 exists because two did.
12. **Four new action names, and no `dryRun` field** (before S16.P16). An older server refuses a name it does not know and ignores a field it does not know.
13. **With `--write`, no plan is asked for** (before S16.P17). Nobody reads it, and the act answers for itself.
14. **`db sql` reports other tables' net row counts, not every change** (before S16.P3). `total_changes()` counts the search index's own rows, which would frighten more than inform.
15. **A new exit-7 code, `VERSION_TOO_OLD`** (before S16.P6). It is a conflict between two versions, and a script can tell it from a held lock.
16. **The CLI's reading SQL stays, under a ratchet** (before S16.P5). Reading an instance with no server is worth the copies. The count may only fall.
17. **The offline scan of `memories validate` stays, held by a parity test** (before S16.P7).
18. **S16.P2 repairs an engine S16.P13 deletes** (before S16.P2). It is a few lines, and the engine may be in use until the registry lands.
19. **The store plans wait for S8's volume** (before S16.P14). Made on the old questions they would be written twice, and S8 deletes those questions. The wait leaves L299 open longer; it is low, and the act itself already refuses.
20. **A stale preview answers with S5's `CHANGED_ELSEWHERE`, for a file that has gone too** (before S16.P19). S8.P28 answers an `expected_mtime` for a file that has gone with a 409 too, and one code for every stale preview is easier on a script.

## 9. Outcome

**S16.P5. The gates see the CLI (2026-12-28).** Landed: `__tests__/unit/cli/cli-sql.test.ts` with its three rules, `architecture/cli-sql.json`, and `delete-path-chokepoint.test.ts` over `packages/quilltap/{bin,lib}` with `MC` allowed. The baseline holds 211 statements in 17 modules (197 `.prepare(`, 8 `.exec(`, 6 `.pragma(`) and the 10 changing statements of `MC`. With a delete from `doc_mount_chunks` planted in a CLI file, the delete gate passed as it was and fails now, and so do all three rules. The scan found no changing SQL outside `MC`. The phase closes no item, so none is struck.

Departures from the plan:

- **The list of changing SQL holds a count and not only a file name.** `MC` has 10 today, so it cannot gain an eleventh while it waits for S16.P13.
- **A regular expression's `.exec(` is not a statement.** The test leaves out a call on a literal, or on a name the file gives to one.
- **Changing SQL in capitals is found anywhere in a string, and in small letters only where the string starts.** Otherwise a message such as "nothing to delete from this store" would match. Strings joined with `+` are read as one.
- **The rule on comments is not a fence.** `defineFence` blanks comments and requires that a sample inside one is not caught. The rule stands in the same file with its own planted cases, and the file is in `OTHER_FORM` of `gate-hygiene.test.ts` for it.
- **The comment rule also reads "in step" and "in sync" without "with",** and a named folder counts as a file does, or it would miss the lists of vault files in `DB`. "In step with each other" is left out: `sync-command.js` says it of a store and a folder.
- **The delete gate has one more case:** every file allowed to delete still does. S16.P13 must therefore take `MC` off that list, as planned.

For later rows:

- **S16.P7:** the two copies that stay, `LINK_SOURCE_SQL` and the scan in `graph-integrity.js`, are not on the list, because their comments name no file of the server. The list then ends empty and not with two entries, unless S16.P7 names the files in those comments when it adds the parity test. The gate sees only a comment that both says it copies and names a server file. `TEXT_FILE_TYPES`, `JOB_STATUSES`, `JOB_END_STATUSES` and the optimize steps are in §5.7's table and have no such comment. Two more copies have none either and are not in that table: the ambiguous-name check in `DC` (`loadAmbiguousMountNames`), which mirrors the server's `countByName`, and the logger's levels in `logs-commands.js` (`LEVELS`).
- **Every row that removes SQL from the CLI** lowers its module's number in `architecture/cli-sql.json` in the same commit.

**S16.P2, 2026-12-29. A run leaves the sweep time alone, and a failed sweep says so.** L293 and L297 are closed. `handleRun` no longer writes `lastMaintenanceSweepAt`, so only `runScheduledMaintenance` does. In `MC` only a mount-index file that is not there (`NOT_FOUND`) counts as "none" (`isMissingDatabase`). Any other failure to open or sweep it leaves `orphanedFiles: null` and adds the warning `MOUNT_INDEX_UNREADABLE`; the other sweeps finish, and the command exits 1 with the summary in `error.details`. `countOrphanedFiles` answers a count and an error, so `status`, which is also the preview of a run, warns and prints `(could not be read)`. `maintenance-run.integration.test.js` holds both. `MC` now has 28 statements in `architecture/cli-sql.json`, 9 of them changing.

- **After a failed sweep, the status rows of document chunks are left alone**, because the mount index that would judge them has just failed.
- **A mount index without its tables holds no orphans.** `status` now answers 0 for it, as a run does.
- The server's own pass still reports zeros for a sweep that failed (§4). S16.P9 has it.

**S16.P1. Store lookups use the server's path rules (2026-12-29).** Landed: `lib/database/repositories/store-path-sql.ts` with its five functions, exported to the CLI through the core bundle; `doc-mount-link-projection.ts` re-exports `pathEquals`. `DC`'s lookups and listings use them, `stores read` cleans its path, and a file that is found goes by its stored path. The two rows in `cli-no-hand-twins.test.ts` and the fixture rule in `cli-chokepoints.test.js` stand, and `docs-write-preview.test.js` builds its tables from `DDL.md`. `DC` still holds 52 statements. Closes L292, L298 and L300.

Departures from the plan:

- **When a file and a folder have names that differ only in letter case, what the command looks for decides** (`resolveLsTarget`'s `prefer`). A database-backed store can hold the file `Clash` beside the folder `clash`, and a file lookup that ignores letter case would otherwise hide the folder.
  - `write`, `delete` and both ends of `copy` take the file, in any letter case, as the server does; a write or copy that finds only a folder at the path keeps the typed name.
  - `ls`, `tree`, and `rmdir` in a folder-backed store take the one spelled exactly as typed, and the file when neither is. A folder with no row of its own counts as spelled so when a stored path inside it begins with what was typed.
  - `rmdir` in a database-backed store takes a folder that has a row, in any letter case, even when a file is spelled exactly as typed: the server's `deleteDatabaseFolder` looks only for a folder row. When there is no such row, the rule for `ls` holds.
- **Of two folder rows that differ only in letter case, the lookup takes the one spelled as typed**, as the server's does.
- **`planDestination` calls a file renamed when the store would change its name** (`photo.png` to `photo.webp`), and no longer when only the letter case differs.
- **Two spellings are still the typed one, tidied:** `read --base64` reports the path it asked the server for, and a folder with no row of its own has no stored spelling to show.
- **Six CLI suites still create `doc_mount_*` tables by hand.** They are named in the fixture rule's list, which only gets shorter.

**S16.P3. `db sql` says what else would change (2026-12-31).** Landed: `lib/database/backends/sqlite/statement-effects.ts` (`watchStatement`, `statementChanges`), exported to the CLI through the core bundle and called from `previewStatement` and `execute` in `db-raw.js`. The preview gains `otherRows` and `otherRowsMayChangeIn`; a real run gains `otherRowsChanged` and the warning `OTHER_ROWS_CHANGED`. `db repl --write` prints that warning too. No field was renamed or removed. `db-raw.js` has 11 statements in `architecture/cli-sql.json`, one fewer. `db-raw-sql-qt-text.integration.test.js` holds it, on an encrypted database made from the schema snapshot. Closes L295.

Departures from the plan:

- **The example table does not cascade.** `chat_messages` has no foreign key, so SQL that deletes a chat leaves its messages, and the preview does not list them. What goes with a chat is what eleven other tables tie to it, such as `conversation_chunks`. The test asserts that, and the help and the README say to delete a chat in the app.
- **Only the tables the statement can reach are counted, not every ordinary table.** SQLite's `EXPLAIN` lists the program of each foreign-key action and trigger after the statement's own, and each names the tables it opens for writing. When there are none, nothing is counted, so an edit of a message, which moves only the search index, is not said to change other rows.
- **A plan that cannot be read is "unknown", never "nothing else".** SQLite promises no format for `EXPLAIN`. The reader refuses a row without its columns, a page that belongs to no known table, a table opened for writing and not seen written, and totals that moved more than the plan explains. Before each statement it also reads three plans whose answer it knows, on an in-memory database of the same driver, which takes a fraction of a millisecond.
- **A table that may change without its count showing it is named** (`otherRowsMayChangeIn`), and beside the counts as well as without them. It can name a table that would not change when an index was written too.
- **The statement's own table is reported** when a cascade or a trigger changes it, less the rows in `changes`. An upsert or a replace leaves no way to tell those apart, and then the table is named and not counted.
- **`chat_messages_fts_map` is an ordinary table and not a shadow table.** It is on a list of its own (`INDEX_COMPANION_TABLES`), and a test fails when the schema gains another table named after a virtual one.
- **The note after a real run goes to stderr and `warnings[]`,** so `Changes: N` on stdout stays as it was, and a `RETURNING` statement, whose data is its rows, can carry it.

The five questions:

1. **What can change while this runs?** The two counts and the run between them are in one transaction that is rolled back. The first run, which only says whether to count, is in a transaction of its own. The command also holds the instance lock, so no server writes beside it. A statement that uses `random()` can pick other rows each time it runs, and the help says so.
2. **What if a step fails?** A statement that fails reports its own error and nothing else. A measurement that fails leaves both fields `null`, with the warning `OTHER_ROWS_UNKNOWN`, and the statement's own result stands. That holds after a real run too: a change that was made is never reported as failed because it could not be measured.
3. **Who else reads this?** Scripts that read `--json`: the change only adds fields. The output schema names them.
4. **Where else does it run?** The main, LLM logs and mount-index databases, encrypted or plain, in either journal mode, and `db repl`, where a statement that only reads is not measured. A newer SQLite, which the published CLI's version range allows: see above.
5. **Zero, many, huge?** On an encrypted scratch file of 1.5 GB made from the schema snapshot, with 200,000 conversation chunks and 1,000,000 annotations (an invented load), the preview of a chat with 200 chunks and 1,000 annotations took 0.07 s, of which one run of the statement was 0.02 s. A statement that changes nothing else took under 1 ms once the process was warm; the first preview of a fresh process, which is what one `db sql` command pays, took about 2 ms.

Left:

- **A row that `INSERT OR REPLACE` or `UPDATE OR REPLACE` removes from the statement's own table is not reported** when nothing else changes with it. SQLite counts it nowhere. What cascades from it is reported.
- **`maintenance run`'s preview leaves out what goes with the rows it counts:** the payload rows of an orphaned file and the transcript files of closed terminals. S16.P13 replaces that preview.

Added at the landing by the coordinator (2026-12-31), from the last reading: what is left is filed as #1511. A table that a trigger edits in place can go unnamed when another table's replace uses up the total; a replace that overwrites in place with no other index is counted one too high; `EXPLAIN <statement>` typed in `db repl --write` prints a false "unknown"; the preview and a real run can disagree for a table with an empty cascade child. None is reachable in today's schema.

**S16.P4, 2026-12-31. A backup beside a running server is made by the server.** Landed: `lib/database/backends/sqlite/snapshot.ts` (`snapshotDatabase`), used by the daily backups and by `snapshotToNewFolder` (both `physical-backup.ts`); `POST /api/v1/system/backup?action=snapshot`; and `cmdBackup`, which asks the server when the instance lock is active and otherwise takes the lock itself. Two fences hold it: a `VACUUM INTO` outside `snapshotDatabase` (`door-fences.test.ts`), and a database opened for writing in a new place of the CLI (`cli-chokepoints.test.js`). Closes L294.

What §5.4 left open, or changed:

- **A copy is written under `<name>.partial` and renamed.** §5.4 removes a partial file on failure, which a killed process cannot do. The daily retention pass deletes what such a process left of a daily backup.
- **The answer's `folder` is a name and not a path,** and the CLI looks for it only in its own instance's `data/backups`. Together with the check of the lock's PID and start time (`server-client.js`), that is how it knows the copies are this instance's.
- **The three copies are not one moment.** The server answers requests between two databases, so something saved in between is in the later copies only. The README and the help say so, and say to stop Quilltap for copies of one moment.
- **The server may take five minutes over all the copies,** because Node's `fetch` waits no longer for an answer.
- **The start-up backups take no connection any more:** `createPhysicalBackup()` and its two siblings copy through a connection of their own. The two cutover migrations and the daily optimize call them so.
- **A lock that is held by a process that does not look like Quilltap** (`suspect`) refuses the command with exit 5, as it refuses every other writer. So does one held by another `quilltap` command, which is told from a server by the claim it wrote in the lock's history (`heldByCliCommand`, `lock-helpers.js`).
- **After a crash the database is first opened once for writing.** The separate connection is read-only and cannot roll back the journal a killed process left, so a cutover migration, which will not go on without its backup, would have stopped at every start. `snapshotDatabase` does it only when the read-only connection says that it is needed.

**The pause, measured** on encrypted scratch files on an internal SSD, the whole of `VACUUM INTO`: 300 MB took 1.2 s, 600 MB 2.1 s and 1.5 GB 4.8 s. Requests wait and are answered after it. One sent in that moment on a connection that had long been idle can be reset, and is then not saved.

For S11.P23: `snapshotDatabase(which, destPath)` answers `{ sizeBytes, durationMs }` or throws, and leaves no file when it throws. It is synchronous, makes no folder, refuses a destination that exists, and does not look for free space or check the copy.

The five questions:

1. **What can change while this runs?** Nothing in this process during one copy. Between two, anything: each copy is whole in itself. Two requests at once get a folder each. A lock of the instance waits for the run (`mustFinish`).
2. **What if a step fails?** A database that cannot be copied is reported and the others are still copied; the command exits 1. No answer is exit 6 with nothing locked. A copy that cannot be moved to `--out` stays where it is, and the message says where.
3. **Who else copies the databases?** The daily backups, which now share the door. `vacuumIntoBackup` in `lib/embedding/reapply-profile.ts` does not yet; the fence lists it. The migration `apply-embedding-profile-truncation` has a copy of its own and stays, as a migration does. Backup & Restore exports rows and copies no file.
4. **Where else does it run?** In the server only: the job child is refused. In Docker the answer names no path of the container.
5. **Zero, huge, slow?** A database that is not there is skipped, as before. A full disk fails that copy and leaves no file. On a slow or synced disk the pause is as long as the copy.

Left:

- The pause on a real, large instance was not measured (deferrable by hand).
- If another process, or a transaction so large that it is already writing to the file, holds the database for more than five seconds, that copy fails and is reported.

**S16.P6, 2027-01-01. One door for writes, with the version checked.** Landed: `packages/quilltap/lib/write-door.js` (`withWriteSession`, `withInstanceLockOnly`), used by `db sql`, `db repl --write`, `db optimize`, an offline `db backup`, `maintenance run` and `instances restore-key`; `isOlderThanInstance` in `lib/utils/semver.ts`, which the server's version guard now uses too; the code `VERSION_TOO_OLD` (exit 7). Four fences in `cli-chokepoints.test.js` hold it: a writable open, a claim of the lock, `withInstanceLockOnly`, and a session that skips the version each have their one place. The phase closes no item, so none is struck.

Departures from the plan:

- **The version is read by a shared leaf, `lib/startup/highest-app-version.ts`** (`readHighestAppVersion`), which the guard, the door, `doctor` and `db backups` all call. Three copies of the query are gone, a row in `cli-no-hand-twins.test.ts` keeps them out, and `architecture/cli-sql.json` is lower by one for each of `backups-report-command.js` and `status-commands.js`. The gate that keeps SQL on `instance_settings` inside `lib/instance-settings/` allows this file beside `version-guard.ts`, because the CLI's core may not reach that folder.
- **The key is loaded before the lock and handed to the door** (`{ dataDir, pepper }`), and not by the door. Loading it may ask for a passphrase, and `db sql` needs it earlier for its read-only look.
- **`withInstanceLockOnly` takes no reason.** Nothing would have read it; the fence names the one caller and why.
- **The door closes the connections it opened** before it releases the lock, also when the work throws.
- **After a crash the version is read on a writable connection.** A read-only one cannot roll back what a killed process left half-written, and `db optimize` and `maintenance run` worked in that state before. It is opened so only when the read-only one says that it is needed.
- **`isOlderThanInstance` wants a whole version on both sides,** as the `semver` package does, and a test holds the two equal. `doctor` uses it, so its warning and the door agree.

- **The version-guard page offers no command.** The page an older server shows (`web/src/app/startup/version-guard-gate.ts`) gave, as a last resort, a `db sql` command that lowers the stamp. The door refuses it to an older CLI, and the row's rework made it name the newer version's tool. The owner's ruling, 2027-01-01: remove it. The page's ways back are the newer version and a backup from before the upgrade, and decision 3 (no override) has no exception on a page.
- **The fence on writable opens also finds `{ readonly }`.** Two places had it: the opener in `db-helpers.js`, which is allowed, and a helper in `maintenance-commands.js`, which now always opens read-only.

What a user may notice beside the refusal: when the main database is there and cannot be read, `db optimize` and a write to another database stop with `DB_OPEN_FAILED`. `db optimize` used to report the main database as failed and go on with the others.

The five questions:

1. **What can change while this runs?** The version is read under the lock, so no server can start and raise it before the write.
2. **What if a step fails?** An unreadable main database is an error and not "no version". A refusal leaves the files as they were and releases the lock; the one exception is after a crash, when the version is read on a writable connection, which rolls back what the killed process left half-written before anything is refused.
3. **Who else writes?** The running server, which does not hand its writes to this door. The fences fail on a new writer in the CLI.
4. **Where else does it run?** On an instance from before the guard, or without a stamp, writes are allowed, as the server allows them. In the job child, never.
5. **Zero, two, huge, slow?** No main database is allowed. Two writers: the second gets exit 5. The check is one more open of the main database and two small reads.

Left:

- **The previews of `db optimize` and `maintenance run` do not check the version,** because they open nothing for writing. They show what would happen and the real run is then refused.
- **`npx quilltap@<version>` may not work for a development version,** which is not always on npm. The hint, the page, the help and the README say to use the CLI in its own checkout then.
