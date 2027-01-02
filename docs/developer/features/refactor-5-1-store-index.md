# Refactor 5.1 — Document stores: the index and its schema

**Status:** In progress since 2026-12-28 (§9 lists the phases that have landed). Written against `HEAD` abc30168f (5.1.0-dev.0). Spec S9 of the [5.1 refactor set](refactor-5-1.md). Gives a document store one lease, so that no work on it goes by an old copy of its row. Gives the mount index one writer, which says what it expects to find. Records on the link why a file is closed. Gives the mount-index database real keys, a source for derived text, a home for album records and a row that no longer mixes settings, a lock and a cache. Open documents and conversions stop depending on paths and on lists kept by hand.

Line numbers drift. Sites are named by file and symbol; find each by name before editing.

## 1. The problem

A database-backed store *is* its index. A folder-backed store has its truth on disk, except for uploads whose only bytes are in the database. The mount index (`quilltap-mount-index.db`) holds both. Five things about it go wrong again and again.

**Nothing holds a store while work is done on it.** A scan, a conversion, a sync, a reindex and a folder watcher each take a `DocMountPoint` object at the start and use its kind, folder and patterns to the end. Four mechanisms keep them apart, and none knows of the others: a lock per path (`lib/mount-index/index-path-lock.ts`), a claim that is a column (`beginScan` and `beginConversion` in `doc-mount-points.repository.ts`), a guard that reads the row once before the work (`store-write-guard.ts`), and a private set (`inFlight` in `sync/index.ts`). The claim sits in a row that five other writers also write.

**Nobody owns the index rows.** 61 calls in 19 files outside the repositories change links, chunks or groups. Four files take the path lock. Only `linkDocumentContent` and `linkBlobContent` can refuse a write. `linkFilesystemFile`, `moveLink` and `deleteWithGC` act on whatever is there.

**Whose bytes an entry stands for is a value every reader has to test.** The held upload is the one kind of row whose removal destroys data, and the test for it is written out in each pass. It is missing in two.

**A link does not say why it is closed.** The three `allow*` flags say that characters may not read a file, not whether the folder, the file's own text, another name of it or a failed read closed it. Each pass works it out again from names, hard-link groups, inodes, birth times, a memory of files that recently went, and two `conversionStatus` values with a second meaning.

**The schema states almost none of its rules.** 13 tables, one foreign key.

| Finding | Measure | How it was counted |
|---|---|---|
| Calls that change index rows outside the repositories | 61 lines in 19 files | `rg` for the eleven writer methods (`linkDocumentContent`, `linkBlobContent`, `linkFilesystemFile`, `moveLink`, `addLinkAt`, `deleteWithGC`, `updatePolicyFlags`, `replaceForLink`, `bindLinkGroup`, `clearLinkGroup`, `setLinkTimestamps`) in `lib` and `server`; tests, comments and `/repositories/` out |
| Files that take the path lock | 4 | `rg -l "withIndexPathLock\("`, less its own module |
| Calls of the generic `docMountFileLinks.update` | 14 in 10 files | multi-line `rg`, tests out |
| Tests of whose bytes a row has | 49 lines in 19 files | `rg "source *(===\|!==) *'(database\|filesystem)'"`, tests out |
| `policyFor(` / `strictestPolicy(` / `updatePolicyFlags(` / `closedAs` | 29 lines in 12 files / 18 in 7 / 8 in 5 / 119 in 19 | `rg`, tests out (`migrations/` in for the first three) |
| Modules that exist mostly to work out why a file is closed | `hard-link-names.ts` (658 lines), `names-on-disk.ts` (339), `unindexed-file-policy.ts` (194), `hidden-from-characters.ts` (65) | `wc -l` |
| Foreign keys in the mount index | 1 (blobs to files) in 13 tables | read from `migrations/bootstrap/current-schema.generated.json` |
| Files that name a function or hook which re-points or closes open documents | 31 | `rg -l` for `sweepChatDocumentsAfterMove`, `sweepChatDocumentsAfterFolderMove`, `openDocumentsBeforeMove`, `watchRemoval`, `sweepOpenDocuments`, tests out |

**Issues this explains.** The lease: #424, #428, #474, #941. Held uploads: #940, #960, #1033, #1131, #1140, #1144, #1145, #1147, #1157. Why a file is closed: #1036, #1140, #1161, #1167, #1169, and the last three code commits on the 5.0 line. Conversions: #1032, #1154, #1157, #1158, #1164. Missing keys: #189, #191, #1110, #1118. Open documents: #147, #402, #414, #1115, #1153. Each was one case of one of the five.

### The five questions, for this design

1. **What can change while this runs?** The store's kind, folder and patterns; the row at a path; the bytes a slow text extraction was given. The lease answers the first, `expect` the second, a source hash the third.
2. **What if a step fails?** Every read that leads to a delete is strict. A refused index write says so and changes nothing. A conversion compares a full inventory before it releases anything.
3. **Who else writes this?** After §5.2, one module, an overwriting import's swap included. The CLI only reads these tables, but for its maintenance sweep, which S16.P13 moves to the server.
4. **Where else does it run?** Leases and index writes are the parent's. The job child asks the parent (`callParent`) until S4.P18, and from then on writes no store at all. A restore and an import write rows from older versions: each schema phase names its repair, shared by the migration and the restore.
5. **Zero, two, many, huge, slow?** A store with no files, two scans at once, a store of tens of thousands of files, a PDF that takes minutes, a network share that never answers. §5.1 sets the limits on waiting.

## 2. Goal

- One lease per store: `shared` for a write, `walk` for a scan, a reindex or a sync, `exclusive` for a conversion, a delete or a change of folder, patterns or `enabled`. The holder is handed the row as read under the lease.
- One module writes index rows, `lib/mount-index/index-writer.ts`. Each call says what it expects, and the check is in the transaction that writes.
- The database refuses to drop bytes that only it holds unless the call says that it means to.
- A link records what its file asks to close and who said so. Frontmatter closes any text file, whatever its name (decision 11). The code that remembered inodes, birth times and names is gone.
- The mount index has cascading keys, a table of hard-link groups, a source hash for derived text and a table of album records. Its tables all exist from the moment it is opened.
- An open document refers to a link id. A move changes one row.
- Both conversions read and write one `StoreSnapshot`, and name whatever did not travel.
- The store row holds settings. Counts and results are in a table of their own. The lock is in neither.

## 3. Non-goals

- Reads that throw by default, `withRawDb` and `queryJoined`, and tier reads that report a gap: S1. This spec uses the strict reads.
- The column-scoped `update` and the compare-and-set primitive in the base repository: S2.
- The transaction door, the synchronous table layer and the table registry: S3. §5.6 reads its table list from that registry.
- What happens to a buffered document write when a store is converted before the job's batch is applied: S4.P18 ends such writes in the child, and S4.P19 the replay. Until then the parent's guard stays as it is.
- Preconditions and answers over HTTP: S5. Hints to other windows, and the table of refreshers: S6.
- `StorePath`, `lookAt`, `StoreVolume`, `placeContent` behind the four link writers, the disk lock, symbolic links (decision 9), and where a folder store keeps uploads (decision 10): S8. This spec's writer calls `placeContent`, and takes S8's `Expect`, `Refused` and `StoreVersion` as they are.
- The order of gates in a document verb, one enumerator for listing and search, the tagged frontmatter parse (S10.P2), and what one character may see (S10.P11): S10. This spec answers what a file's own policy is, and S10 asks it.
- Which embedding failures are permanent: S4.P3. Which files a folder move takes: S8.P1.
- What a character's, project's or chat's delete does to stores: S11. Reads of large stores: S13.
- One arrival descriptor for restore and import: S14. This spec makes the backup, restore and import lines that its new columns and tables need, and S14.P24, which follows S9.P19, turns them into descriptors.
- The CLI's own SQL and sweeps: S16. This spec changes only the CLI reads that its schema changes would break.
- No change of storage kind for any existing file, and no new way to share a file between stores.
- No unique index on `doc_mount_files (sha256, source, fileType)`. Old instances hold duplicate rows on purpose, and nothing here needs them merged.

## 4. Known state

Everything below was read in the code at `HEAD`. No test was run and no race was reproduced. better-sqlite3 is synchronous, so two requests meet only over a real wait: a disk read, a text extraction, a transcode, a walk, a job. Each item gets a failing test first. An item whose test passes on `HEAD` is struck, and §9 says so.

What is sound today and must stay so: a scan refuses a store whose folder is missing or unreadable; a folder that could not be listed keeps its files' entries; a cloud placeholder is never read; a file that appeared behind the walk keeps its entry; a conversion reads back every file before it releases anything.

Private findings: see `.claude/plans/`.

### Items

| Id | Severity | Title | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L173 (#1197) | high | Changing a store's settings during Convert leaves a folder watcher that later drops documents from the database | `lib/mount-index/store-admin.ts` `updateStore`, `convertStoreToDatabase` | traced | S9.P1 |
| L174 (#1323) | high | A scan can delete an upload that was made while the scan was running | `lib/mount-index/scanner.ts` `scanMountPoint` (stale sweep), `removeMountFile` | traced | S9.P2 |
| L175 (#1213) | high | Deconvert accepts a live character vault or a project's or group's own store, whose readers read only the database | `lib/mount-index/store-admin.ts` `deconvertStoreToFilesystem` | traced | S9.P3 |
| L176 (#1492) | medium | A document chunk left without a vector is not embedded again until its store is written to | `lib/mount-index/scan-runner.ts` `scanAllMountPoints`; `lib/startup/reconcile-embedding-dimensions.ts` | traced | S9.P6 |
| L177 (#1198) | medium | Two quick changes to a folder store leave a second watcher that nothing can stop | `lib/mount-index/watcher.ts` `refreshMountPoint`, `startWatcherFor` | traced | S9.P1 |
| L178 | medium | A forced reindex that overlaps Convert undoes the conversion file by file | `lib/mount-index/reindex.ts` `reindexLinks`, `isReadFromDatabase` | traced | S9.P7 |
| L179 (#1324) | medium | A readable file another program puts at an upload's path destroys the upload's only bytes | `lib/mount-index/scanner.ts` `indexFileOnDisk`; `linkFilesystemFile` in the links repository | traced | S9.P2 |
| L180 (#1199) | medium | An outside edit during a scan releases the scan's claim on the store | `doc-mount-points.repository.ts` `updateLastScanned`, reached from `watcher.ts` through `updateMountPointTotals` | traced | S9.P1 |
| L181 (#1491) | medium | A caption edited in the Library does not reach the albums or the characters | `lib/mount-index/link-caption.ts` `writeCaption` | traced | S9.P5, final form in S9.P16 |
| L182 (#1214) | low | Deconvert drops empty folders without saying so | `lib/mount-index/conversion.ts` `writeStoreToDirectory` | traced | S9.P3 |
| L183 (#1490) | low | Moving a file into another hard-link group can leave its former group with a single member | `doc-mount-file-links.repository.ts` `bindLinkGroup` | traced | S9.P4 |
| L184 (#1490) | low | Editing one name of a hard-linked text upload leaves the old extracted text on the others | `doc-mount-file-links.repository.ts` `fanOutGroupFileId` | traced | S9.P4 |
| L185 (struck in S9.P4: S8.P4 had fixed it) | low | A slow text extraction can put an older version's text on a newer upload | `lib/mount-index/store-file.ts` `extractBlobText`; `updateExtractedText` in `doc-mount-blobs.repository.ts` | traced | S9.P4, final form in S9.P15 |

### Further candidates, not verified

| Candidate | Site | Evidence | Where it goes |
|---|---|---|---|
| Stopping a watcher does not wait for a handler that is running, so a long folder walk can still write after the store changed | `watcher.ts` `detachMountPoint`; `lib/files/recursive-watcher.ts` `close` | unverified | S9.P1 |
| Convert leaves out files that have no entry (a picture, an empty text file) and gives no count | `conversion.ts` `convertMountPointToDatabase` | unverified | S9.P23 |
| A folder move matches rows with `toLowerCase()` and not `foldStorePath`, so moving `Élan/` can take the rows of `élan/` on a case-sensitive disk | `folder-store-index.ts` `moveFolderRows` | taken over | Struck here: S8.P1 owns it (L160) |
| A conversation chunk made only of whispers never gets a vector, so the same jobs are queued again when the chat is opened | `lib/scriptorium/cold-chunk-reembed.ts` | unverified | S6.P19 |
| A blob write answers the clock and not the link's own date | `store-file.ts` `storeMountFile` | confirmed and fixed | S8.P3 |
| `moveLink` and `addLinkAt` keep the folder casing as typed | links repository | unverified | S8.P21 |

## 5. Design

Everything new under `lib/mount-index/` is in the domain layer, and everything under `lib/database/` in the data layer, as `architecture/layers.json` already assigns them. No new top-level entry is needed.

### 5.1 The store lease

`lib/mount-index/store-lease.ts`:

```ts
export type LeaseMode = 'shared' | 'walk' | 'exclusive'

declare const leaseBrand: unique symbol
/** A store row as read under a lease. Only this module makes one. */
export type LeasedStore = Readonly<DocMountPoint> & { readonly [leaseBrand]: LeaseMode }

export interface LeaseRequest {
  door: string                        // for the log and the refusal: 'store-admin.scan'
  work: StoreWork                     // 'write' | 'scan' | 'reindex' | 'sync' | 'convert' | 'deconvert' | 'settings' | 'swap' | 'delete'
  verb?: StoreWriteVerb               // a shared lease asks assertStoreWritable with it
  allowDisabled?: boolean             // as today: the door chooses, never a request
  allowArchived?: boolean             // S10.P8's: only the doors beneath the vault writers pass it
  stopWalk?: boolean                  // 'settings' only: ask a running scan to end
}

export function withStoreLease<T>(storeId: string, mode: LeaseMode, req: LeaseRequest,
  fn: (store: LeasedStore, lease: { stopAsked(): boolean; reread(): Promise<LeasedStore> }) => Promise<T>): Promise<T>

export function storeWorkNow(storeId: string): StoreWork | null   // for display only
export class StoreLeaseRefused extends FileOpError {}             // code 'CONFLICT'; names the store and the work in the way
```

| Held | `shared` asked | `walk` asked | `exclusive` asked |
|---|---|---|---|
| nothing | granted | granted | granted |
| `shared` | granted | granted | waits for the writes to end, at most 30 seconds, then refused |
| `walk` | granted | refused | refused; with `stopWalk`, the walk is asked to end and the request waits as above |
| `exclusive`, or one waiting | refused | refused | refused |

- **A `shared` request never waits.** It is granted or refused at once, with today's sentences. So two writers that each hold one store and ask for another cannot block each other, and no order between stores is needed.
- **The callback gets the row read under the lease.** A store that does not exist is `MOUNT_NOT_FOUND`. The read is strict.
- **An archived character's vault takes nothing new.** S10.P8 makes the guard ask this, and the lease takes the question over with the same answers. For a store of type `character`, a `shared` request reads the owner strictly. If the owner is archived, `write`, `createFolder` and `moveIn` are refused with S10.P8's sentence, and `delete` and `moveOut` are granted. An owner that could not be read refuses. `allowArchived` lets a write through, and the list of files that may pass it moves from the guard's test to the lease's. A nested request asks again, since its verb may be another one.
- **A nested request joins.** The leases a call chain holds are kept in an `AsyncLocalStorage` inside `processSingleton`. A request for a store the chain already holds, in the same mode or a weaker one, is part of it. Asking for more than is held throws `LeaseUpgradeError`: that is a programming error. Work started and not awaited does not inherit: a released lease counts as not held.
- **Beside S8's disk lock.** The lease says who may work on a store, and refuses. The disk lock puts changes to files and folders in order, and waits: a folder move waits for the saves under way in it. So its store level stays. Waiting for writes to end uses `createSharedLock` (`lib/utils/shared-lock.ts`), which S8.P24 builds.
- **Order:** lease, then disk lock, then path lock, then database transaction. Never ask for a lease from inside `withIndexPathLock` or a transaction. There is one exception: the parent applies a job's store-backed `projects.update` or `characters.update` inside the job's transaction, and that write takes a `shared` lease there. It is safe because a `shared` request never waits. A refusal fails the job, which is tried again.
- **A lease is held for one write, never for a turn** and never across a model call. `storeMountFile` holds it from its check to its write, transcoding included.
- **Parent only.** Some doors also run in the job child until S4.P18. There `withStoreLease` reads the row and asks `assertStoreWritable`, as the guard does now, and holds nothing. After S4.P18, S9.P9 makes it throw. A folder-store change made in the child already goes to the parent (`changeFolderStoreIndex`), which takes the lease.
- **State** is a `Map` in `processSingleton('mount-index.storeLease')`. A lease dies with the process, so nothing has to be cleared at boot but the display.

**The lease owns the watcher.** `watcher.ts` registers two hooks with the lease module, so the lease module imports nothing of the watcher. When an exclusive lease is granted the store's watcher is closed, and its running handlers (each holds a `shared` lease) are waited for. When it is released, the watcher is started from the row as it is then, or not at all. `settleWatcher`, `attachMountPoint`, `refreshMountPoint` and `detachMountPoint` go. A `MountWatcher` holds the store's id and the `basePath` it watches, and no row. S15.P4's `reconcileMountWatchers` calls three of those, so S9.P7 moves it to the same hooks: for each store it asks the lease module to settle the watcher, which happens at once, or at the release when an exclusive lease is held. `stopMountWatchers` stays.

**What each operation takes.**

| Operation | Mode |
|---|---|
| One write, move, copy, delete, caption or folder change; a watcher event; one index change sent by the job child | `shared` |
| Scan (boot and by hand), reindex, sync | `walk` |
| Convert, deconvert, delete of a store; the swap at the end of an overwriting import (S11.P8), on the store it replaces | `exclusive` |
| `updateStore` when the patch names `basePath`, `includePatterns`, `excludePatterns`, `enabled` or `mountType` | `exclusive`, with `stopWalk` |
| `updateStore` for a name or a store type | `shared` |

A walk that is asked to stop ends between two files, skips its stale sweep, answers `stopped: true`, and is run again after the change if the store is still enabled. Without that, a person could not switch off a store whose folder takes an hour to scan. Sync takes `walk` and not `exclusive`, because its applier already leaves out whatever changed after its plan was made, and a person must be able to save during a long mirror.

**The two status columns become a display.** `scanStatus` and `conversionStatus` in the API answer come from `storeWorkNow` first and the stored result second. The conversion still writes `converting` or `deconverting` before it starts, as a note for the next boot (`settleInterruptedStoreWork`). Nothing decides by it.

**Deleted by the end of S9.P9:** `beginScan`, `beginConversion`, `claimForConversion`, `settleWatcher`, `refuseWhileBusy`, `StoreBusyError`, `inFlight` in `sync/index.ts`, `guardStoreWrite` and `guardStoreWriteById`. The rule `assertStoreWritable` stays, asked by the lease, with the answer about an archived owner as one of its arguments. `deriveMountCapabilities` goes on giving the client the same answer.

**Gate:** `__tests__/unit/lib/mount-index/store-lease-chokepoint.test.ts` fails on (1) an exported function in `lib/mount-index` that takes a plain `DocMountPoint` and writes, from a list that only shrinks; (2) a read of `scanStatus` or `conversionStatus` outside `store-lease.ts`, `capabilities.ts`, the points repository, the schemas, the DTO and the Almanack; (3) `createRecursiveWatcher` called for a store outside `watcher.ts`; (4) `allowArchived: true` outside the files S10.P8 lists. The type does most of the work: `processMountFile`, the index writer and the conversions take a `LeasedStore`.

### 5.2 One index writer

`lib/mount-index/index-writer.ts`. No other module outside the repositories changes a link, a chunk or a group.

```ts
import type { Expect, Outcome, StoreVersion } from './volume/types'     // S8's, unchanged

/** What the caller decided about. Checked inside the transaction that writes. */
type OfEntry = Exclude<Expect, 'absent'>
export type IndexOutcome = Outcome<{ linkId: string }>                  // or S8's Refused: taken, changed, gone
// versionOfRow(row) makes a StoreVersion from an entry. It is S8's too (S8.P17), in doc-mount-expect.ts.

recordDiskFile(store: LeasedStore, file: DiskFileFacts, chunks: ChunkInput[], expect: Expect, opts?: { replacesUpload: true })
dropGoneDiskFile(store: LeasedStore, relativePath: string, expect: OfEntry, stillGone: () => Promise<boolean>)
removeEntry(store: LeasedStore, expect: OfEntry, origin?: RemovedFileOrigin)
moveEntry(from: LeasedStore, to: LeasedStore, toPath: string, expect: OfEntry)
copyEntry(from: LeasedStore, to: LeasedStore, toPath: string, expect: OfEntry, opts?: { sameFile: true })
putInDatabase(store: LeasedStore, place: PlaceInput)            // hands on to S8's placeContent
moveFolderEntries(from: LeasedStore, to: LeasedStore, folder: StorePath, toFolder: StorePath)
swapStoreContents(existing: LeasedStore, builtId: string, settings: StoreSettings)   // S11.P8's, moved here
setPolicyFacts(linkId, facts, expect) ; setDerivedText(linkId, text, fromSha256) ; replaceChunks(linkId, chunks, fromSha256)
markUnreadable(linkId, reason, expect) ; setCaption(linkId, caption) ; setTimes(linkId, times)
joinGroup(linkId, otherLinkId) ; leaveGroup(linkId)
```

- **The precondition is S8's.** There is no second type for it. A `StoreVersion` is opaque. The writer compares the row and never the disk, so the version it takes is the one that `versionOfRow` makes: link id, content id and dates, for a folder store too. S8.P22's checks in the repository compare the same thing. Whether the bytes are only in the database is not part of the precondition. It is a rule of the repository, below.
- **The path lock moves inside.** Work that reads the disk and then writes passes a function, which runs behind the lock: `indexAtPath(store, relativePath, (entry) => Promise<IndexIntent>)`. `withIndexPathLock` is no longer exported.
- **Chunks and the row change in one transaction.** `recordIndexedFile` in the scanner orders two transactions so that a failure between them heals later. With S3's unit of work there is one, and the ordering trick goes.
- **Transactions in `lib/mount-index` go through S3's door.** The phases that convert a file here take its `.transaction(` calls out of S3's baseline.
- **The writer is the one sender of `store.file`.** S6.P14 defines the event and sends it from today's writers. As each caller moves here, its own `emitDocumentWritten`, `emitDocumentDeleted`, `emitDocumentMoved` or `publishMountChange` goes, and the writer sends the event through `db-store-events.ts`, after the commit. `recordDiskFile`, `putInDatabase` and `copyEntry` send `written` when the bytes changed; `dropGoneDiskFile` and `removeEntry` send `deleted`; `moveEntry` sends `moved` with the link id and the old address. A folder move sends one event with the folder's two paths and no link id, as S6 has it. A setter that changes no bytes only announces its store. A refused write sends nothing.
- **An overwriting import's swap is index writing too.** `swapStoreContents` (`lib/mount-index/swap-store.ts`, from S11.P8) removes the old store's links and folders and moves the built ones over, in one transaction, and link ids stay as they are. S9.P12 moves it into the writer and changes nothing it does.
- **Named setters replace the generic update.** The 14 calls of `docMountFileLinks.update` become the setters above. `update` leaves the links repository's public type.
- **A refused write is an outcome and not an error.** It is S8's `Refused`: `taken`, `changed` or `gone`. A scan that finds the row changed leaves it for the next scan. The log says so at debug level.

**Bytes that only the database holds.** The repository, not the caller, keeps this rule. `linkFilesystemFile` over a held upload, and `dropGoneDiskFile` of one, throw `HeldUploadError` unless the call passes `replacesUpload: true`. Two callers pass it: a write by Quilltap itself over the path (`overUpload`), and the deconversion's `adoptDiskAsSource`, whose bytes have just been written out and read back. A forgotten test is then a line in the log and not a lost file.

A row is a *held upload* when its store is folder-backed, its content row says `database`, and it is in no hard-link group. One more case says `database` today: the hard link of a file in another store that was converted. `fanOutGroupFileId` stops re-pointing a member whose store is folder-backed, since a file on disk cannot share its bytes with a database row. For rows an earlier version left so: a file on disk with the same bytes as the row takes the entry over, since nothing is lost, and one with other bytes is treated as beside an upload.

**A file beside an upload.** When another program puts a file at the path of a held upload, both stay. The upload keeps its entry, its id and its bytes. The file on disk is not indexed. A read by path gives the file on disk, as it does now. The scan names the path in its result, in one sentence that says what to do: rename one of the two.

**Gate:** `__tests__/unit/lib/mount-index/index-writer-chokepoint.test.ts` searches `lib`, `server`, `scripts` and `plugins` for the eleven writer methods and for `docMountFileLinks.update(`, with an allowlist of files and call counts that starts at today's 19 files and only shrinks. `delete-path-chokepoint.test.ts` stays and points at the writer.

### 5.3 Why a file is closed

Two new columns on `doc_mount_file_links`:

| Column | Holds |
|---|---|
| `policyCloses` TEXT NOT NULL DEFAULT `''` | what the file asks to close, apart from its path: a list out of `embed`, `read`, `write` |
| `policyClosedBy` TEXT NULL | who said so: `text` (its own frontmatter), `broken` (its frontmatter cannot be parsed, or has no end within the limit, and is read as closing), `carried` (an entry, a copy or a bundle that was closed, whose text does not say so), `unread` (it could not be read, so everything is closed until it can be) |

A path that closes a file (`Disguises/`, a diagram's source for `embed`) is not stored: it is a function of `relativePath`, and storing it would make a second copy to keep. The three `allow*` columns stay. Search reads them in SQL. They are the result, written by one function.

`lib/doc-edit/document-policy.ts` becomes:

```ts
export const POLICY_HEAD_BYTES = 64 * 1024
export type PolicyKey = 'embed' | 'read' | 'write'
export interface PolicyFacts { closes: readonly PolicyKey[]; closedBy: 'text' | 'broken' | 'carried' | 'unread' | null }

/** What a file's first bytes ask for, whatever the file is called. A head shorter than the limit is the whole file. */
export function policyFactsOf(head: Uint8Array | string): PolicyFacts
/** The flags of a file at this path with these facts. The only place flags are made. */
export function effectivePolicy(relativePath: string, facts: PolicyFacts): DocumentPolicy
/** The facts of new bytes: the text's own answer; `carried` ends when the bytes change. */
export function factsAfterWrite(before: PolicyFacts, head: Uint8Array | string): PolicyFacts
```

**The rule (decision 11):** a frontmatter block at the top of a file closes that file when it says `character_read`, `character_write` or `embed` is false, whatever the file's name. "Text file" is decided by the bytes: the file starts with a `---` line. The first 64 KiB are read and no more. No picture, PDF or archive starts that way, so no list of extensions is needed, and `notes.md.bak` is covered with `notes.txt`. The indexer, the gates, a copy, a conversion, a sync, an import and the migration read the same 64 KiB and so agree.

**When the block cannot be read.** `policyFactsOf` asks S10.P2's `readFrontmatter`, so the two agree on what a block is.

| What is there | Answer |
|---|---|
| A block that parses | what its keys say; `text` |
| A block that does not parse, with a line that reads as a closing policy key: one of the three names, and a value that is not plainly true | the file is closed for each key named so; `broken` |
| A block that does not parse and has no such line | closes nothing |
| A block that is opened and never ended, or not ended within the 64 KiB, whatever the length of the file | the file is closed, for all three keys; `broken` |

A `broken` file is closed with a warning on it. The scan or rescan of its store names it and says what to mend, and from S9.P19 the store's page shows that. The updater refuses to rewrite a block that it cannot parse (S10.P2), and the readers of S10.P21 follow the same table. The other side of the fourth row: a text that starts with a rule, or a YAML file that starts with `---`, is closed too, short or long, until its first line goes. The warning says that.

**What follows:**

- A hard link, a copy, a rename by another program and a file left out by the patterns each answer from their own bytes. Nothing has to be remembered.
- A move out of `Disguises/`, or into it, recomputes the flags from the stored facts and reads no file.
- A scan reads and hashes every file, so it checks the facts of unchanged bytes too. On unchanged bytes it may close and never opens.
- An entry that exists only to close a file the patterns leave out is no longer needed. The gates read the head of a file that has no entry. Such entries go at the next scan.
- `conversionStatus` means conversion again. `CLOSURE_ONLY_STATUS`, `CLOSED_UNREAD_STATUS`, `isClosureOnly` and `isClosedUnread` go. An `unread` file is read at the next pass that can.
- `carried` is for rows only: a bundle from an older version, or an entry closed today whose text does not say why. A copy carries it. The next write of the file's text ends it.

**One reader of a file's policy:** `lib/mount-index/file-policy.ts`, `policyAt(store, place): Promise<DocumentPolicy>`: the entry when it is up to date with the file (same modification time), else the file's own head, held to the stricter of the two. A failed read of either is closed. It takes over `policyOfUnindexedFile`, `policyOfFileChangedSince`, `policyOfMovedText` and the lookups in `documentHiddenFromCharacters`, `characterReadRuleFor`, `policyLinkFor` and the filter of `searchDocumentChunks`. Those four keep their names until S10.P11, which follows S9.P14 and folds them into `characterViewOf`. That one decides what a character may see. It asks `policyAt`, and does not read the row or the disk itself.

**Deleted in S9.P14:** all of `names-on-disk.ts`; from `hard-link-names.ts` everything but the two questions a conversion asks of the disk (`leaveOtherFiles` and `hardLinkDiffersOnDisk`, which move to `link-groups.ts`); `closeBeforeArrival`, `beforeNameLeaves`, and the index changes `file-arriving`, `arrival-undone` and `name-leaving` with the `freed` field; `keepUnindexedFileClosed`, `keepRenamedFilesClosed` and `staysClosedUnindexed` in the scanner; `memberPolicy`, `closeGroupMembersByText`, `textHasFrontmatter`, `groupHasMarkdown` and `isClosedBeyondPath`; and the `closedAs` parameter in 19 files. What is left of it is one optional `facts` on `placeContent` and `recordDiskFile`, for a source whose facts are `carried` or `unread`. S8.P20 carries `closedAs` and the strictest-wins rule into `placeContent` as they are, so they are taken out there.

**Gate:** `document-policy-door.test.ts` (new) fails when anything but `effectivePolicy` makes a `DocumentPolicy` from a literal or from a comparison of a name with a Markdown extension, and when `updatePolicyFlags` or an `allow*` column is written outside the index writer, the links repository and `migrations/`.

### 5.4 Derived text and its source

One new column, `derivedFromSha256` TEXT NULL on the link: the hash of the bytes that `extractedText`, `plainTextLength` and the chunks were made from.

- `setDerivedText` and `replaceChunks` take the hash of the bytes they read and write only while the link still has them: `… WHERE id = ? AND (SELECT sha256 FROM doc_mount_files WHERE id = fileId) = ?`. Otherwise nothing is written and the answer is `changed`. A late extraction cannot land on newer bytes, however it was started.
- "Does this entry need work?" is one comparison: `derivedFromSha256` is not the content's hash. The rescan of a database store, the boot text pass (`backfillUploadBlobText`), the operator reindex and the scanner ask that and no longer guess from `chunkCount`.
- `plainTextLength`, `chunkCount` and `extractionStatus` keep their meaning.
- `retireDerivedBlobState` and the special case in `fanOutGroupFileId` go: a write that changes the bytes leaves the old hash behind, and that is what marks the text as stale. Search leaves out chunks whose link says that its derived text is of other bytes.

### 5.5 Album records

What an album keeps about a picture is Markdown in `extractedText`, told apart from extracted text by the file's extension (`findPictureRecordLink`). The caption is in it as a sentence, and again in the link's `description`. It moves to a table:

```sql
CREATE TABLE "doc_mount_album_records" (
  "linkId" TEXT PRIMARY KEY REFERENCES "doc_mount_file_links" ("id") ON DELETE CASCADE,
  "keptAt" TEXT NOT NULL, "keptByName" TEXT, "keptById" TEXT, "keptByRole" TEXT NOT NULL DEFAULT 'character',
  "tags" TEXT NOT NULL DEFAULT '[]', "generationModel" TEXT,
  "body" TEXT NOT NULL DEFAULT '',          -- the prompt and scene sections, as Markdown
  "createdAt" TEXT NOT NULL, "updatedAt" TEXT NOT NULL
)
```

- **The caption is the link's `description` and nothing else.** `writeCaption` writes one place.
- `lib/photos/album-record.ts` holds `readAlbumRecord(linkId)`, `writeAlbumRecord` and `renderAlbumRecord(record, caption)`. The rendered Markdown is what is chunked and embedded, and what the attach announcement and the photo tools quote. It is made when needed and not stored.
- **A picture's searchable text** is its rendered record, or its caption when it has no record. An automatic description is a caption. `writeCaption` rebuilds the picture's chunks and queues their embedding.
- `listLinksWithText`, which S13.P22 keeps for the four readers of album text, has no reader left and goes.
- An `.svg` with a record stays a blob, as now (#1008). The question becomes "has it an album record", asked of the table.
- `parseKeptImageFrontmatter` and its caption expression stay in `migrations/lib/album-records.ts`, for old rows, backups and bundles only.

### 5.6 Keys, groups and tables at open

| Child column | Refers to | On delete |
|---|---|---|
| `doc_mount_folders.mountPointId`, `doc_mount_file_links.mountPointId`, `project_doc_mount_links.mountPointId`, `group_doc_mount_links.mountPointId` | `doc_mount_points` | cascade |
| `doc_mount_folders.parentId`, `doc_mount_file_links.folderId` | `doc_mount_folders` | refused (`DEFERRABLE INITIALLY DEFERRED`) |
| `doc_mount_file_links.fileId` | `doc_mount_files` | refused (deferred) |
| `doc_mount_documents.fileId`, `doc_mount_blobs.fileId` (has it) | `doc_mount_files` | cascade |
| `doc_mount_chunks.linkId`, `doc_mount_link_meta.linkId`, `doc_mount_link_subjects.linkId`, `doc_mount_link_aliases.linkId`, `doc_mount_album_records.linkId` | `doc_mount_file_links` | cascade |
| `doc_mount_file_links.linkGroupId` | `doc_mount_link_groups` | set null |

- `folderId` and `parentId` refuse and do not clear: a folder row that still holds files is not deleted by a pass that failed to see them. The deferral lets a store's delete and a folder move settle by the end of the transaction.
- `doc_mount_chunks.mountPointId` is a copy of the link's and gets no key. `moveEntry` keeps the two alike, and the boot check counts any that differ.
- Two new indexes serve the keys: `(folderId)` on links and `(parentId)` on folders. The unique index on a folder's `(mountPointId, path)` becomes `COLLATE NOCASE`, as the one on links is. `ensureFolderNocaseUniqueIndex` merges rows that differ only by case first, as it does today.
- **Hard-link groups** get a table, `doc_mount_link_groups (id, createdAt)`. `joinGroup` and `leaveGroup` are the only writers. Both end with one step: a group with fewer than two members is deleted, which clears the last member's column. No trigger does this, because `migrations/lib/table-rebuild.ts` refuses a table that a trigger names, and later migrations need it.
- **All tables exist at open.** `lib/database/backends/sqlite/mount-index-schema.ts` has `ensureMountIndexSchema(db)`, run once when the parent opens the database. It creates any table or index that S3's registry lists and the file lacks, and then runs the repairs that each repository runs on first use today (`ensureLinkNocaseUniqueIndex`, `ensureFolderNocaseUniqueIndex`, `ensureFolderPathUniqueIndex`, `ensureLinkGroupColumn`). The one-time folder backfill in `DocMountFoldersRepository.afterTableReady` becomes a start-up phase. The child and the CLI open read-only and create nothing, as now.
- `generateDDL` (S3.P9) has no caller left for the mount index.
- **Links that no key can hold** move to `doc_mount_quarantine (id, reason, row, createdAt)`. It is no store's data. It does not travel in a backup or an export, nothing but the migration writes it, and the Almanack says how many rows it has. Nothing clears it by itself, because it is the only trace of those entries. Delete All Data and a replace restore clear it.
- **Deleted in S9.P18:** the "no such table" handlers and `tableExists` guards for `doc_mount_*` tables in the links repository, the reaper, the cascade and the reconciles; `dropChunksForLinks`, `dropAliasesForLinks` and `dropMetaForLinks`; most of `deleteStoreCascade` (one `DELETE` of the store and one sweep of content rows that nothing links any more); and the children's half of `reapOrphanedStoreChildren`. The collection of content rows stays code: "the last link is gone" is not something a key can say.

### 5.7 Open documents refer to a link

`chat_documents` (main database) gets `linkId` TEXT NULL. There is no foreign key across databases.

- A row with a `linkId` is that file, wherever it is. `filePath`, `scope` and `mountPoint` are its last known address. `lib/chat-documents/place.ts` has `placeOfOpenDocument(row)`, which answers `{ status: 'open', store, relativePath }`, `{ status: 'gone' }` or `{ status: 'unreachable' }`, and reads strictly.
- **The address follows by one refresher.** `openDocumentAddresses` is a new copy in S6.P13's table, refreshed inline on a `store.file` event that says `moved`. With a link id it runs `rememberAddress(linkId, address)`. A folder's event has no link id, so there it takes the open documents whose last known address is inside the old folder, reads each one's entry by link id, and writes the address found. Its size goes with the open documents and not with the folder. A refresh that is lost costs nothing but the hint, since the row is found by its link.
- **When the link is gone, the address is tried once.** Many editors save by writing a new file and renaming it over the old one, and the index may then make a new entry with a new id. If a file is at the last known address, the row takes its link. Otherwise the document has gone.
- **Files with no link** keep the path as their identity: a file in a project's old directory on disk, and a file that the store's patterns leave out. When such a file gets an entry, the next open records the link.
- **A document opened through a symbolic link** is recorded by the link id of the file it leads to (S8.P17's `lookAt` gives it). The tab shows the file's own path. Until then S10.P4 records the path that was opened; `recordedPathOf` changes here, and stays the one place that decides it.
- **Uniqueness:** a new unique index on `(chatId, linkId)` where `linkId` is not null. The present index on the address gets the condition `linkId IS NULL`, because two files can have had one address at different times.
- A delete closes panes by link id. The Librarian's note is unchanged.
- **Deleted:** in `lib/documents/core/move.ts`, everything from `sameStoreMatcher` down that finds rows by path in a store. What is left serves files with no link. `sweepChatDocumentsAfterMove`, `sweepChatDocumentsAfterFolderMove` and `sweepChatDocumentsAfterConversion` go, and so do `ChatDocumentsRepository.followMove` and the twin handling in its `update`.

### 5.8 One inventory for both conversions

`lib/mount-index/store-snapshot.ts`:

```ts
export interface SnapshotFile {
  linkId: string | null            // null: on disk, with no entry
  relativePath: string; sha256: string; sizeBytes: number
  lastModified: string; createdAt: string
  caption: string; policy: PolicyFacts; groupId: string | null
  hasAlbumRecord: boolean; hasMeta: boolean; chunks: number; embedded: number
  holder: 'disk' | 'database'
}
export interface StoreSnapshot {
  store: { id: string; storeType: string; owner: MountOwnerInfo | null }
  folders: string[]                // empty ones included
  files: SnapshotFile[]
  openDocuments: Array<{ rowId: string; linkId: string | null; relativePath: string }>
}
export interface NotCarried { relativePath: string; what: 'file' | 'folder' | 'caption' | 'date' | 'group' | 'index' | 'policy'; reason: string }

export function readStoreSnapshot(store: LeasedStore): Promise<StoreSnapshot>
export function compareSnapshots(before: StoreSnapshot, after: StoreSnapshot): NotCarried[]
```

The snapshot holds no bytes, so its size goes with the number of files. Reads are strict; one that fails ends the conversion before anything has changed. Each conversion reads it first, works from it, reads it again, and compares. A file or a caption that did not travel fails the conversion as it does now. Anything else that did not travel is in the result as `notCarried` and is shown to the person.

| | Folder to database | Database to folder |
|---|---|---|
| Dates | the file's own date is kept | the file on disk gets the entry's date |
| Empty folders | kept | made on disk |
| Files with no entry | named and counted; brought in when the store belongs to a character, a project or a group, or is Quilltap General | cannot happen |
| Hard-link groups | made as the disk has them | dissolved, and named: a folder's files are separate |
| A text file the patterns leave out | cannot happen | written to disk; its entry goes, and it is named |
| Open documents | follow their link | follow their link |

**Who may be deconverted.** A character's vault, a project's own store and a group's own store are refused, archived characters included, by `classifyMountOrThrow`. So is every store in `BUILT_IN_STORES`, by its pointer (General in S9.P25, all three in S9.P24): their readers read only the database, or their writers find no store in a folder. A store that an earlier version already moved out to a folder can be converted back. For an owned store Convert therefore brings in every file in the folder that the exclude patterns allow, whatever the include patterns say, because `properties.json` is not among a vault's include patterns.

The sync's `walkStore` reads the same file list from `readStoreSnapshot`, and its own loop goes. An export keeps its own reader (S14.P14): it may leave out a damaged row and say so, and a conversion may not.

### 5.9 The store row

`doc_mount_points` keeps its settings: name, former names, kind, store type, folder, patterns, `enabled`. A new table holds the rest:

```sql
CREATE TABLE "doc_mount_store_status" (
  "mountPointId" TEXT PRIMARY KEY REFERENCES "doc_mount_points" ("id") ON DELETE CASCADE,
  "fileCount" INTEGER NOT NULL DEFAULT 0, "chunkCount" INTEGER NOT NULL DEFAULT 0, "totalSizeBytes" INTEGER NOT NULL DEFAULT 0,
  "lastScannedAt" TEXT, "lastScanError" TEXT, "lastScanWarnings" TEXT NOT NULL DEFAULT '[]',
  "conversionError" TEXT, "interrupted" TEXT,     -- the work a crash would have cut short
  "updatedAt" TEXT NOT NULL
)
```

`DocMountStoreStatusRepository` has one method per fact: `setCounts`, `setScanResult`, `setConversionResult`, `noteStarted`, `clearStarted`. None of them writes another's column. `GET /api/v1/mount-points` answers the same fields as today, joined, with one more: `lastScanWarnings`. The store card and the store's page show the warnings, which is where a file beside an upload is reported. The eight moved columns (`scanStatus`, `lastScannedAt`, `lastScanError`, `conversionStatus`, `conversionError` and the three counts) are dropped from `doc_mount_points`. The table is rebuilt at start from the index. It does not travel in a backup: a restore leaves the eight old columns out of an archived store row and counts again at its end.

## 6. Phases

Every phase leaves the tree green: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, the unit and integration suites. Every phase adds debug logging on the paths it touches and an entry in `docs/CHANGELOG.md`. "Rules" below is `docs/developer/rules/document-stores.md`. A phase flagged `M` stops for the owner. It also adds a label to `lib/startup/prettify.ts`, regenerates the schema snapshot and the CLI's migration list, updates `DDL.md`, and gives the restore the same repair. That repair is a `RowRepair` in `migrations/lib/row-repairs/`, declared as the migration's `carriedRows` (S14.P15), beside the repairs already there and in place of none of them.

A phase that adds a table gives its five answers in its entry: the registry (S3.P5), the wipe (S11.P12), realtime (S6.P8), arrival by import and restore (S14.P20), and `DDL.md` with the bootstrap snapshot. A phase that adds an id column answers S11.P13's `onDelete` as well.

**The restore's order.** Six phases add a step to `lib/backup/restore/restore.ts`. None is before the wipe. Among the rows: stores without the old status columns (S9.P19); folders from the top down, content rows, hard-link groups, links, then what hangs on a link (S9.P17). After the files, which means after the last step that writes a store file: the older closed-file passes, then S9.P13's repair, S9.P15's, S9.P16's. After the open documents' rows are in, S9.P20's repair, which has to follow S9.P17's links. At the end: the counts (S9.P19).

**Passes on the scratch instance.** An entry says whether its pass may be deferred. A deferred one goes under "Waiting on the owner" in the [runbook](refactor-5-1-runbook.md), and the queue goes on. S9.P14's may not be deferred.

S9.P1 to S9.P6 fix bugs with what the tree has, but for the one function S9.P6 takes from S4.P3. S9.P7 to S9.P12 build the lease and the writer and move every caller. S9.P13 to S9.P22 change the schema and delete what it replaces. S9.P23 finishes the conversions.

### S9.P1 — Watchers and claims that hold

- **Changes.** `updateStore` refuses a patch that names `basePath`, patterns, `enabled` or `mountType` while a conversion holds the store (`CONFLICT`); a rename is still accepted, and no longer restarts the watcher. `watcher.ts`: attach, refresh and detach run one at a time per store (`createKeyedLock('mount-index.watcher')`), take a store id, and read the row inside the lock. A handler reads the row again and does nothing when its kind or folder is no longer the one watched. Detach waits for running handlers. `convertStoreToDatabase` detaches once more after the switch. `updateMountPointTotals` writes counts only; the scan writes its own end.
- **Needs.** Nothing.
- **Closes.** L173, L177, L180.
- **Failing tests first.** `__tests__/integration/lib/mount-index/convert-and-settings.integration.test.ts`: with the conversion held at its first file read, a change of patterns is refused; when the conversion ends no watcher is running, and an edit of the old file leaves the document in the database. `watcher-process-wide.test.ts` (new cases): two overlapping refreshes with `fs.access` held leave one open watcher, and a detach during the wait leaves none. `scanner-safety.test.ts` (new case): with a scan held between two files, an outside edit's recount leaves `beginScan` answering false.
- **Gate.** None yet; S9.P7 adds it.
- **Docs.** Rules; `help/mount-points.md` (what is refused during a conversion).
- **Flags.** B. **Size** medium. **Risk** medium.

### S9.P2 — The database's only copy is not dropped from the disk side

- **Changes.** `HeldUploadError` and `replacesUpload` in `linkFilesystemFile`. `removeMountFile` takes the entry its caller decided about and removes only that one, and never a held upload; the scan's sweep, `dropGoneFiles` and `file-removed` pass it. `indexFileOnDisk` leaves a held upload beside a file with other bytes, answers `beside-upload`, and the scan names it. `fanOutGroupFileId` skips members in folder-backed stores. The two callers that mean to replace an upload say so.
- **Needs.** Nothing.
- **Closes.** L174, L179.
- **Failing tests first.** `__tests__/integration/lib/mount-index/held-uploads-survive.integration.test.ts`: (1) a file is indexed and then deleted while nothing watches; a scan is held after it has listed the index; an upload is stored at that path; the scan ends; the upload's link and bytes are there. (2) An upload `map.pdf` is stored, another program writes other bytes to `map.pdf`, a scan runs: the bytes by link id are the upload's, and the scan's result names the path. (3) The same with equal bytes: the entry becomes the file's. (4) An edit in one store's converted hard link does not re-point the other store's file on disk.
- **Gate.** The repository's own refusal, with a unit test for each of the two methods.
- **Docs.** Rules, "What a scan may delete"; `help/mount-points.md`.
- **Flags.** B. **Size** medium. **Risk** medium.

### S9.P3 — What may be deconverted, and empty folders

- **Changes.** `deconvertStoreToFilesystem` refuses a store whose owner, read by `classifyMountOrThrow`, is a character, a project or a group, before it looks at the target. The refusal names the owner, in the words `updateStore` uses. `GET /api/v1/mount-points` answers `mayDeconvert`, and the store card leaves the button out. `writeStoreToDirectory` makes a directory for every folder row, and the result counts them.
- **Needs.** Nothing.
- **Closes.** L175, L182.
- **Failing tests first.** `store-admin.test.ts`: a vault, a project's own store and a group's own store are refused with `CONFLICT` and nothing is written; a failed owner read refuses too; General passed until S9.P25, which refuses it. `deconvert-keeps-index.test.ts`: a store with an empty folder `Drafts` has the directory and the folder row afterwards.
- **Docs.** `help/mount-points.md`; API reference through `npm run generate:api-reference`; Rules.
- **Flags.** B W. **Size** small. **Risk** low.

### S9.P4 — Three small rules of the links repository

- **Changes.** `bindLinkGroup` reads the group each of the two links is in and dissolves one left with a single member. The text branch of `fanOutGroupFileId` clears `extractedText`, its hash, `extractionStatus` and `extractionError` on the siblings, as the writer does on its own link. `updateExtractedText` and the update beside it become one statement, conditional on the content hash that `extractBlobText` was given, for all four callers of `extractBlobText`; a refused write is logged, and the newer version's own pass stands. In the CLI, `readRendered` and `resolveTextForLink` (`packages/quilltap/lib/docs-commands.js`) take a document's own text before `extractedText`, as the server does, which also covers rows already stale. That is a one-line change in each: S16.P1 owns the path rules in the same functions, and S10.P7 adds the answer for a file that is not UTF-8. Whichever comes later keeps the others' lines.
- **Needs.** Nothing.
- **Closes.** L183, L184, L185.
- **Failing tests first.** `doc-mount-link-groups.integration.test.ts`: moving a member to another group leaves no group of one, in either order of asking; editing one of two grouped text uploads leaves the other with no old extracted text. `__tests__/unit/lib/mount-index/extraction-source.test.ts`: the first version's extraction is held, its bytes are also stored elsewhere, a second version is stored and extracted, the first ends: the link has the second version's text and chunks. A CLI test reads the sibling's new text.
- **Docs.** `DDL.md` (the group invariant), Rules.
- **Flags.** B C. **Size** small. **Risk** low.

### S9.P5 — A caption reaches the album

- **Changes.** `writeCaption` also rewrites the caption sentence in the link's album record when it has one (`withCaption` in `keep-image-markdown.ts`, the inverse of the parser), chunks the record again and queues its embedding. It announces the store. `updateDescription` and the record change in one transaction. An empty caption takes the sentence's ending away.
- **Needs.** Nothing. S9.P16 replaces the rewriting with a single stored caption.
- **Closes.** L181.
- **Failing tests first.** `__tests__/integration/lib/photos/caption-everywhere.integration.test.ts`: a picture is saved to an album with a caption; the caption is changed through both `PATCH` routes; the user's gallery, the character's gallery, the photo tool's listing and the picture's chunks have the new one; clearing it clears all four. A sync and an import that carry a caption do the same.
- **Docs.** `help/photo-gallery.md`, `help/character-gallery.md`; Rules.
- **Flags.** B. **Size** small. **Risk** low.

### S9.P6 — Chunks without a vector are tried again

- **Changes.** `lib/startup/requeue-unembedded-chunks.ts`, a start-up phase after `reconcile-embedding-dimensions` that waits for the folder scans. For each enabled store it queues every chunk that has no vector, whose link allows embedding, and whose status row is absent or failed for a passing reason. Which reasons are permanent is S4.P3's `embeddingFailureKind` (`lib/embedding/failure-kind.ts`), asked of the stored error; empty input and oversize are permanent there. With no embedding set up it queues nothing. It counts in SQL, queues in batches and yields between them. The boot scan stops deciding by `chunksCreated`. Scheduled maintenance runs the same pass once a day. The pass is one function that selects and then, only when told to act, queues, so that S16.P9 can take it as a registry entry and S16.P10 can plan it. S15.P16 takes the start-up phase into its table: `behind` after a restore, skipped after a wipe.
- **Needs.** S4.P3.
- **Closes.** L176.
- **Failing tests first.** `__tests__/integration/lib/startup/requeue-unembedded-chunks.integration.test.ts`: a chunk with no vector and a failed row for a timeout, in a store nothing writes to, gets a job at start; one that failed as oversize gets none; one in a closed file gets none; a second start queues no second job.
- **Docs.** Rules; `docs/developer/rules/platform.md` (phase list).
- **Flags.** B. **Size** small. **Risk** low.

### S9.P7 — The lease, for long work

- **Changes.** `store-lease.ts` (§5.1) with the watcher hooks. `scanStore`, `scanAllMountPoints`, `reindexLinks`, `syncMountPoint`, both conversions, `deleteStore` and `updateStore` run under it. `scanMountPoint`, the conversions and `processMountFile` take a `LeasedStore`. `reconcileMountWatchers` settles watchers through the lease's hooks. The claims stay for one more phase as a second lock, so that a door not yet converted still meets them.
- **Needs.** S9.P1; S1.P24 (strict reads of a store row); S8.P24 (`createSharedLock`, and the disk lock the lease sits beside); S15.P4 (the reconcile that this phase moves).
- **Closes.** L178.
- **Failing tests first.** `reindex-and-convert.integration.test.ts`: a forced reindex is held at the first of two files and a conversion is asked for: it is refused, and once the reindex has ended it runs and every file reads from the database; in the opposite order the reindex is refused. New `store-lease.test.ts`: the table of §5.1 cell by cell, the 30-second limit, joining, the upgrade error, a released lease not inherited, a walk asked to stop, and two copies of the module sharing one state. S15.P4's `watchers-follow-the-data.integration.test.ts` keeps its cases, and gains one: a reconcile during a conversion starts no watcher until it ends.
- **Gate.** `store-lease-chokepoint.test.ts`, part 3, and part 1 with its starting list.
- **Docs.** Rules ("Administering a store", "Whether a store may be written to"); `help/mount-points.md` (a change of settings ends a running scan).
- **Live pass.** The one in §7. May be deferred.
- **Flags.** B. **Size** large. **Risk** medium.

### S9.P8 — The lease, for writers in the store code and the document core

- **Changes.** `file-ops.ts`, `folder-ops.ts`, `store-file.ts`, `database-store.ts`, `link-groups.ts`, `link-caption.ts`, `folder-store-index.ts` and `lib/documents/core/*` take a `shared` lease where they ask the guard today. `openVolume` takes a `LeasedStore`, and so do their inner functions. `LeaseRequest` gains `allowArchived` and the question about an archived owner (§5.1).
- **Needs.** S9.P7; S8.P27, S8.P28 and S8.P29 (the volumes these files stand on by then); S10.P8 (the archived vault's rule, which the lease takes over).
- **Closes.** Nothing.
- **Tests.** `store-write-guard-entry-points.test.ts` and S10.P8's `archived-vault-writes.integration.test.ts` keep their refusals and their words. New: a write whose transcode is held makes a conversion wait and then run on the new bytes.
- **Gate.** Part 1's list shrinks by these files. Part 4 starts with S10.P8's list.
- **Docs.** Rules.
- **Flags.** n. **Size** medium. **Risk** medium.

### S9.P9 — The lease, for everyone else, and the claims go

- **Changes.** The remaining writers: `lib/photos`, `lib/file-storage`, `lib/import`, `lib/characters/archive-service.ts`, `lib/startup`, the host-RPC dispatcher, the three mount-point routes that ask the guard, and the three album writers that S10.P8 made ask it. `swapStoreContents` takes an `exclusive` lease on the store it replaces, in place of its look at the claims. Then the deletions listed in §5.1. The API's two status fields come from `storeWorkNow`.
- **Needs.** S9.P8; S4.P18 (the child refuses document and folder writes), since the child's guard reads the column that is no longer kept; S10.P8; S11.P8.
- **Closes.** Nothing.
- **Tests.** The two `store-write-guard-*` gates are rewritten to ask for the lease. This is the one place where a phase that changes no behaviour edits existing tests, so it is not marked neutral. The suites of S10.P8 and S11.P8 pass unedited: an archived vault still refuses, and a store being converted is not swapped.
- **Gate.** Parts 1 and 2 with an empty list; part 4.
- **Docs.** Rules; `docs/developer/BACKGROUND_JOBS_CHILD.md`.
- **Flags.** none. **Size** medium. **Risk** medium.

### S9.P10 — The index writer, for the scanner, the watcher and the reindex

- **Changes.** `index-writer.ts` (§5.2) with `recordDiskFile`, `dropGoneDiskFile`, `replaceChunks`, `markUnreadable` and `indexAtPath`. `scanner.ts`, `watcher.ts`, `reindex.ts` and `lib/doc-edit/reindex-file.ts` use it. A row and its chunks change in one transaction. The writer sends `store.file` for them, and their own sends go. `recordIndexedFile` goes.
- **Needs.** S9.P2, S9.P7; S2.P5 (`updateIf`); S3.P13 (the unit of work on the mount index); S6.P14 (the event); S8.P22 (`Expect`, `Refused` and `StoreVersion` in the repository).
- **Closes.** Nothing.
- **Tests.** `index-writer.test.ts` on a real in-memory database: each intent with the expected row, another row, and none; a failure between chunks and row leaves both as they were; one event after the commit, and none for a refusal or a rollback.
- **Gate.** `index-writer-chokepoint.test.ts` with 19 files, less these.
- **Docs.** Rules, "Indexing a file".
- **Flags.** n. **Size** medium. **Risk** medium.

### S9.P11 — The index writer, for disk changes, conversions and groups

- **Changes.** `folder-store-index.ts`, `conversion.ts`, `hard-link-names.ts`, `link-groups.ts`, `file-ops.ts` and `sync/apply-store.ts` use `moveEntry`, `moveFolderEntries`, `removeEntry`, `copyEntry`, `joinGroup`, `leaveGroup` and `setTimes`, and stop sending their own events. Which rows a folder move takes is S8.P1's (L160), and it is carried over as it is.
- **Needs.** S9.P10; S6.P14; S8.P21 (`placeContent` for files on disk, second links and moves).
- **Closes.** Nothing.
- **Tests.** The existing move, copy and link suites unchanged, S8.P1's `folder-twins` and S6.P14's `store-file-topics` among them. New: a folder move sends one event.
- **Gate.** The list shrinks.
- **Docs.** Rules, the paragraphs on `changeFolderStoreIndex`.
- **Flags.** n. **Size** medium. **Risk** medium.

### S9.P12 — The index writer, for the rest, and named setters

- **Changes.** `database-store.ts`, `store-file.ts`, `svg-blob-conversion.ts`, `lib/photos/*`, `lib/file-storage/*`, `lib/import/quilltap-import/import-document-stores.ts` and `lib/characters/archive-service.ts`. `swapStoreContents` moves into the writer and `swap-store.ts` goes. The writer sends the events of all of these. The entries marked `owned-by: S9` in `architecture/unannounced-writes.json` (S6.P12) are announced by the writer, and leave that file. The 14 generic updates become named setters, the ones in `lib/backup/restore/stored-file-map.ts` and `lib/startup/settle-legacy-file-references.ts` included. `update`, `updateDescription` and `updateExtractedText` leave the repositories' public types.
- **Needs.** S9.P11; S6.P14; S11.P8 (`swapStoreContents`).
- **Closes.** Nothing.
- **Tests.** The existing suites unchanged, S11.P8's `store-overwrite-failed` among them.
- **Gate.** The list is empty but for the writer, the repositories and the store cascade.
- **Docs.** Rules.
- **Flags.** n. **Size** medium. **Risk** low.

### S9.P13 — Why a file is closed is recorded, and any text file can close itself

- **Changes.** The two columns, `policyFactsOf`, `effectivePolicy` and `factsAfterWrite` (§5.3). Every writer stores facts and derives flags. The rule covers every name and all three keys, and a block that cannot be read is answered by the table in §5.3. A scan names each `broken` file in its result.
- **Migration** `record-link-policy-facts-v1` (mount index). Adds the columns and fills them for every link. The text of a file held in the database is read from its document, or from the first 64 KiB of its blob. A row closed by its text is `text`; one closed beyond its path and text is `carried`; one with today's "could not be read" mark is `unread`; one that §5.3's table closes is `broken`. Flags are only lowered. It counts the files it closed and the person is told, as `close-other-text-by-frontmatter-v1` does. It reads no folder: the next scan, which reads every file, records the rest. It reports progress for each batch. The pass is a `RowRepair`, `migrations/lib/row-repairs/link-policy-facts.ts`, with `onDatabase`. It does not replace the older closed-file repairs that S14.P15 moved there: for an older backup those run first, as their own entries, and this one records the reasons.
- **Restore.** After the files: after the last write of a store file and the older closed-file repairs, before the end.
- **Needs.** S9.P12; S10.P2 (the tagged frontmatter parse); S14.P15 (`carriedRows` and the row repairs).
- **Closes.** Nothing.
- **Tests.** `policy-facts.test.ts`: every key, every spelling of false, CRLF, a byte order mark, a block that ends after 64 KiB (closed, `broken`), a short file whose block never ends (closed, `broken`, and named in the scan's warning), broken YAML with a closing line, with a line that is plainly true and with neither, a `.yaml`, `.txt`, `.json` and `.bak` name, a picture. `link-policy-facts.integration.test.ts`: the migration on rows of each kind, twice, and through a restore. Where `other-text-policy.integration.test.ts` says that `embed: false` alone closes nothing in a text file, it is changed, and the commit says so.
- **Gate.** `document-policy-door.test.ts`.
- **Docs.** `DDL.md`; Rules, "A document's link policy" rewritten; `help/mount-points.md`, `help/document-editing-tools.md` (what happens to frontmatter that cannot be read, and to a text that starts with `---`).
- **Live pass.** The migration on a backup of the scratch instance, then closed files of every name. May be deferred, but S9.P14 does not start without it.
- **Flags.** B M !. **Size** large. **Risk** high: a mistake shows a closed file to characters.

### S9.P14 — The memory of closed files goes

- **Changes.** `file-policy.ts`, and the deletions listed in §5.3. The gates in `lib/tools/handlers/doc-edit/shared.ts`, `hidden-from-characters.ts`, `document-search.ts`, `sync/index.ts`, `lib/documents/core` and `lib/export/closed-flags.ts` ask `policyAt` or carry facts. This phase owns the file's policy. S10.P11 comes after it and builds the character's view on `policyAt`. Entries kept only to close a file go at the next scan.
- **Needs.** S9.P13, landed and run once on the scratch instance.
- **Closes.** Nothing.
- **Tests.** The behaviour the present suites protect is kept: `hard-link-closure`, `closed-file-failures`, `other-text-policy`, `closed-file-memory` and `closed-file-number-reused` (2,541 lines together). Each of their cases is kept against the new code, or listed in the commit with the reason it can no longer happen. A case about inodes, birth times or the hour of memory becomes "answers from its own bytes". New: a closed file renamed, copied and hard-linked by another program is closed to every document tool before any scan, and after a restart.
- **Gate.** `document-policy-door.test.ts` also fails on the deleted names coming back.
- **Docs.** Rules; the long paragraph in `help/mount-points.md` on what Quilltap can and cannot recognize becomes a few sentences.
- **Live pass.** Closed files of every name, before and after a restart, through a character's document tools. It may not be deferred: with no scratch instance to run it on, the phase waits.
- **Flags.** B !. **Size** large. **Risk** high.

### S9.P15 — Derived text names its source

- **Changes.** `derivedFromSha256` and everything in §5.4.
- **Migration** `add-link-derived-source-v1` (mount index). Adds the column. It is filled with the content's hash where the link has text or chunks and nothing says they are stale, and left null where the content is a document and an old `extractedText` lingers; that text is cleared. The document's own text is untouched. The same pass is its `RowRepair`.
- **Restore.** After the files, directly after S9.P13's repair.
- **Needs.** S9.P12; S9.P13, so that the two repairs run in one order; S14.P15.
- **Closes.** Nothing further; it is the final form of L185.
- **Tests.** The tests of S9.P4 unchanged. New: a link whose bytes changed and whose chunks did not is found by the rescan, the boot pass and the reindex alike, and search leaves its old chunks out.
- **Gate.** `index-writer-chokepoint.test.ts` also covers writes of the five derived columns.
- **Docs.** `DDL.md`; Rules.
- **Live pass.** The migration on a backup of the scratch instance, with row counts. May be deferred.
- **Flags.** B M. **Size** medium. **Risk** medium.

### S9.P16 — Album records get a table, and a caption one home

- **Changes.** §5.5. The writers in `save-image-to-album.ts`, `user-gallery-service.ts`, `character-gallery-service.ts` and `auto-describe-attachment.ts`. The 12 lines that call `parseKeptImageFrontmatter`. The chat files route, the research reader and `findPictureRecordLink`. The CLI's reads of `extractedText` for a picture. `listLinksWithText` goes. Exports carry `albumRecord` and go on writing the rendered text as `extractedText`, so that an older build still reads them. Imports take the record, or parse the text of an older bundle.
- **Migration** `move-album-records-v1` (mount index). For every link whose path the pipeline extracts nothing from and that has text: text with the album frontmatter becomes a record, and its caption becomes the description unless a later one was typed in the Library (`descriptionUpdatedAt` after the record's date, an emptied one included). Text without that frontmatter is an automatic description: it becomes the caption when there is none. Text that is neither is kept whole as a record's `body`. Nothing is dropped. The counts are logged. The same pass is its `RowRepair`.
- **New table** `doc_mount_album_records`. Registry: `defineTable` in `lib/database/tables/mount-index.ts`. Wipe: `clear`. Realtime: `null`, "written with its link, whose write announces the store". Arrival: it travels in a backup, and as `albumRecord` in an export; the backup and restore lines are made here, and S14.P24 gives it its answer in the registry, inside the store. `DDL.md` and the snapshot. Id columns: `linkId` goes with its link; `keptById` is kept, as a record of who did it.
- **Restore.** Its rows go in with the rows that hang on a link, after the links. For an older backup the repair runs after the files, after S9.P15's.
- **Needs.** S9.P5, S9.P15; S13.P22 (`listLinksWithText`); S14.P15. The arrival descriptor comes later, in S14.P24.
- **Closes.** Nothing further; it is the final form of L181.
- **Tests.** The tests of S9.P5 unchanged. New: the migration on a record, an automatic description, a caption edited later, an emptied caption and text of neither kind; an export and import in both directions of age; a backup and restore of an older archive.
- **Gate.** `album-record-door.test.ts` fails on `parseKeptImageFrontmatter` outside `migrations/lib`, the restore and the import.
- **Docs.** `DDL.md`; Rules; `help/photo-gallery.md` (a caption alone makes a picture searchable).
- **Live pass.** The migration on a backup of the scratch instance: albums, captions and search before and after. May be deferred.
- **Flags.** B M C. **Size** large. **Risk** medium.

### S9.P17 — Keys, groups and tables at open

- **Changes.** §5.6 except its deletions: the frozen statements, `ensureMountIndexSchema`, the folder backfill phase, `joinGroup` and `leaveGroup` on the new table, and the insert order of restore and import (stores, folders from the top down, content, groups, links, the rest). This phase makes that order itself, and S14.P24 carries it over. The Almanack counts the quarantined rows.
- **Migration** `mount-index-foreign-keys-v1`. First repairs: `repairMissingFolderRefs`, the orphan sweep, and a count of what is left. Chunks, meta, subjects and aliases of links that are gone are deleted. A link whose content row or store is gone cannot be opened by anything today: such rows are moved whole, as JSON, to a new table `doc_mount_quarantine` in the same encrypted database, counted and named in the log. No file is written: a snapshot on disk would be in clear text. Then it makes a row in `doc_mount_link_groups` for every group of two or more, and rebuilds the tables of §5.6 through `table-rebuild.ts`, one transaction each. The blob table already has its key and is not copied. `PRAGMA foreign_key_check` must be empty at the end. If the disk has no room, or a table's rows do not fit, the migration fails and says so; it does not go on without keys. It may be run again. Its `carriedRows` says `noRepair`: a restore inserts in order, repairs folder references itself and makes the group rows.
- **New tables.**
  - `doc_mount_link_groups`. Registry: `defineTable`. Wipe: `clear`. Realtime: `null`, "changes only with a link, whose write announces the store". Arrival: it does not travel. A restore and an import make its rows from the groups that the arriving links name, two members or more. S14.P24 gives it that answer.
  - `doc_mount_quarantine`. Registry: `defineRawTable`. Wipe: `clear`, by Delete All Data and by a replace restore. Realtime: none to declare, since no repository writes it. Arrival: it does not travel in a backup or an export, and S14.P24 records that with the reason: its rows name things that are gone.
  - `DDL.md` and the snapshot for both, and the snapshot for every key.
- **Start-up.** The folder backfill is a new start-up phase. S15.P16 takes it into its table: `await` after a restore, skipped after a wipe.
- **Restore.** Among the rows, in the order above; the repair of missing folder references stays directly after the links. A row whose parent is not in the archive is reported and left out.
- **Needs.** S9.P12, S9.P16; S14.P15 (`carriedRows`); S3.P6 (the table registry, checked against the snapshot); S4.P19 (no folder delete or document write replayed from a job, which could now be refused and take the whole batch with it).
- **Closes.** Nothing.
- **Tests.** `bootstrap-matches-chain`, `rerun-leaves-schema` and `upgrade-from-last-release` as they are. New `mount-index-keys.integration.test.ts`: the migration on a database with each kind of orphan; counts before and after; deleting a link, a store and a content row in use; deleting a folder row that holds a file is refused; a restore of an archive with orphans reports them and does not fail.
- **Live pass.** On a backup of the scratch instance, with row counts of every table before and after. May be deferred.
- **Docs.** `DDL.md` (the paragraph "Nothing may rely on a cascade" is replaced); Rules; `docs/developer/rules/data-and-jobs.md`.
- **Flags.** M !. **Size** large. **Risk** high: it copies every table that holds a store's index.

### S9.P18 — What the keys replaced goes

- **Changes.** The deletions listed in §5.6.
- **Needs.** S9.P17.
- **Closes.** Nothing.
- **Tests.** `doc-mount-remove-link.test.ts`, `delete-store-cascade.test.ts` and `orphan-store-reaper.test.ts` move to the real schema, where their mocks stood in for missing tables. Their assertions on what is left behind stay as they are.
- **Gate.** `mount-index-tables-exist.test.ts` fails on a "no such table" handler or a `tableExists` for a `doc_mount_*` name in `lib`, outside the backup reader.
- **Docs.** Rules, "Removing a file from a store".
- **Flags.** none. **Size** small. **Risk** medium.

### S9.P19 — Settings, results and counts apart

- **Changes.** §5.9: the table, its repository, the joined DTO, `lastScanWarnings` on the store card and the store's page. `updateLastScanned`, `updateScanStatus` and `updateConversionStatus` go. The Almanack, `project_info` and `self_inventory` read the new table. The CLI's store listing and `status` read it, and read the old columns when the table is not there (an instance not yet upgraded).
- **Migration** `split-store-status-v1` (mount index). Creates the table, copies the eight columns (the two statuses become the presence of an error), then rebuilds `doc_mount_points` without them. `alignDocMountPointsSchema` and the two migrations that add those columns ask `columnRetiredBy`. No `RowRepair` is needed: the figures are counted again.
- **New table** `doc_mount_store_status`. Registry: `defineTable`. Wipe: `clear`. Realtime: `mountPoints`, by store id. Arrival: it does not travel, and S14.P24, which follows this phase, records that with the reason "counted again". `DDL.md` and the snapshot.
- **Restore.** Among the rows, an archived store loses the eight old columns before it is written. At the end, the restored stores are counted.
- **Needs.** S9.P9, S9.P17.
- **Closes.** Nothing.
- **Tests.** `store-status.test.ts`: each setter leaves the other columns alone; an interrupted conversion shows after a restart; a backup without the table restores and recounts. Component tests for the warning.
- **Gate.** A schema test holds the settings row to its list of columns.
- **Docs.** `DDL.md`; API reference; `help/mount-points.md` (the warning); Rules.
- **Live pass.** The migration on a backup of the scratch instance, and the store cards before and after. May be deferred.
- **Flags.** M C W. **Size** medium. **Risk** medium.

### S9.P20 — An open document knows its file

- **Changes.** `chat_documents.linkId` and its indexes; `placeOfOpenDocument`; `openDocument` records the link; `recordedPathOf` (S10.P4) answers the file's own path for one opened through a link; the refresher `openDocumentAddresses`. The entry in `lib/backup/id-fields.ts` (target `docMountFileLink`, a missing one becomes null) and the field in the `.qtap` record. The sweeps still run, and a debug line says when the two would differ.
- **Migration** `add-chat-document-link-id-v1` (main database, reading the mount index). Adds the column and fills it where the address names exactly one entry. An address that names none stays as it is. Two rows of one chat that turn out to be one file become one, by the rule `collapse-duplicate-chat-documents-v1` used: the open one, else the one touched last. The same pass is its `RowRepair`.
- **Id column.** S11.P13's answer for `linkId` is `by-door`: a file's delete closes its panes.
- **Restore.** After the open documents' rows are in, which is after the links.
- **Needs.** S9.P12 (the writer sends every move); S4.P18 (the child refuses open-document writes); S6.P14 (the event, sent after the commit); S8.P17 (`lookAt`); S10.P4 (`recordedPathOf`); S11.P13; S14.P15.
- **Closes.** Nothing.
- **Tests.** `open-documents-by-link.integration.test.ts`, which also fails when the sweeps and the link differ: open, then rename, move the file, move its folder, convert its store, move it to another store, each from the interface, a tool, the CLI's route and outside Quilltap; replace the file the way an editor does; restore and import with ids changed.
- **Docs.** `DDL.md`; Rules; `docs/developer/rules/frontend.md` if the DTO's words change.
- **Live pass.** Open documents renamed and moved, with the log read for differences. May be deferred.
- **Flags.** B M. **Size** medium. **Risk** medium.

### S9.P21 — The document core stops sweeping by path

- **Changes.** `lib/documents/core/{move,delete-closing,index}.ts`, `lib/documents/operator-doc-*`, `server/routes/v1/documents/route.ts` and `server/routes/v1/chats/[id]/actions/documents.ts` find rows by link. The path sweeps are kept only for files with no link, in `lib/documents/core/unlinked-sweep.ts`.
- **Needs.** S9.P20, with its comparison clean in the integration suite. If its pass on the scratch instance was deferred, that pass covers this phase too. S10.P16, the move act, follows this phase, so that it wraps the calls by link and is written once.
- **Closes.** Nothing.
- **Tests.** `open-documents-follow-renames` and `open-documents-behind-links` keep their cases; the one change is that a document opened through a link shows its own path.
- **Docs.** Rules; `help/mount-points.md` (documents opened through a link).
- **Flags.** B. **Size** medium. **Risk** medium.

### S9.P22 — The other sweepers

- **Changes.** The rest of the 31 files: `lib/mount-index` (`file-ops`, `folder-ops`, `vault-projection`, `store-admin`, `sync`), `lib/photos`, `lib/files`, `lib/characters/vault/items.ts`, `lib/scenarios/location.ts`, `lib/startup/sync-conversation-summary-titles.ts`, the photo, image, file and mount-point routes, and the document tools. `watchRemoval` is left with one duty, the Librarian's note, and is given link ids. `followMove` and the twin handling go.
- **Needs.** S9.P21.
- **Closes.** Nothing.
- **Gate.** `open-document-sweeps.test.ts` fails on `renameFilePath`, `findByFilePath` or `findUnderFolder` outside `unlinked-sweep.ts`.
- **Docs.** Rules.
- **Flags.** n. **Size** medium. **Risk** low.

### S9.P23 — One inventory for both conversions

- **Changes.** `store-snapshot.ts` (§5.8), both conversions and the sync's `walkStore` on it, dates in both directions, `notCarried` in the result and in the interface's message after a conversion, and every file of an owned store on Convert. `countStoreLinks` and the hand-kept checks in `conversion.ts` go.
- **Needs.** S9.P13, S9.P16, S9.P20; S1.P24 (strict enumerators); S3.P6 (the column list the gate reads).
- **Closes.** Nothing.
- **Tests.** `store-round-trip.integration.test.ts`: a store with one of everything (a document, a picture with a record and a caption, a PDF with text, a held upload, an SVG, a closed `.txt`, a linked pair, an empty folder, a file outside the patterns, old dates, an open document) goes to a folder and back, and the two snapshots differ only in what the result named. A vault that an earlier version moved out to a folder, converted back, opens with its character.
- **Gate.** The round trip runs over the columns of `doc_mount_file_links` as S3's registry lists them: a new column that a conversion neither carries nor names fails it.
- **Docs.** Rules, "Administering a store"; `help/mount-points.md`, "Converting between filesystem and database storage"; API reference.
- **Flags.** B W. **Size** large. **Risk** medium.

### S9.P24 Cases left by S9.P3

Flags: B. Closes L342, L343, L344. Needs S9.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L342 (#1250)** (a fault; its test fails first, and it gets an issue). From S9.P3. Refuse to deconvert the stores that the Uploads and Lantern Backgrounds pointers name. Their writers go through resolveInstanceStore (lib/file-storage/store-blob.ts), which answers null for a store that is not in the database, so writeUserUpload and the Lantern bridge throw 'has not been provisioned'. ensureBuiltInStores does not help, because it keeps any store its pointer names. In lib/mount-index/deconvert-rule.ts add both pointers, read strictly, to databaseOnlyReason and to storesThatMayDeconvert, from one shared list so the two cannot differ. S9.P25 made that list, with Quilltap General as its first entry; General stays refused (decision 19). For a store an earlier version already moved out, make the two bridges' error say that the store is in a folder and that Convert on its card brings it back. Record it beside decision 2 of the S9 spec and update help/mount-points.md, which lists the stores that must stay, and docs/developer/rules/document-stores.md. The case in library-linked-album.integration.test.ts that deconverts Uploads must reach a folder-backed Uploads store another way, for example by setting the row's mountType and basePath as an earlier version left them. Failing test first: in __tests__/integration/lib/mount-index/deconvert-owned-stores.integration.test.ts add both stores with may: false; today they are written out. Also test that an upload outside a project still works after the refusal.

2. **L343 (#1251)** (a fault; its test fails first, and it gets an issue). From S9.P3. In findAdoptableVault (lib/mount-index/character-vault.ts) consider only stores whose mountType is 'database', as findAdoptableLinkedStore in ensure-official-store.ts already does for projects and groups. Today a same-name store of type 'character' in a folder is adopted when its index lists every required file, which happens when its include patterns let properties.json in, and a vault is read only from the database. Log the skipped store at debug level. Failing test first: a folder-backed store named as the character's vault, with links for every required file and no owner, is not adopted, and the character gets a fresh database vault that opens. Keep a case where a populated database vault is still adopted.

3. **L344 (#1252)** (a fault; its test fails first, and it gets an issue). From S9.P3. In deconvertStoreToFilesystem (lib/mount-index/store-admin.ts), when the second assertMayLeaveDatabase refuses after writeStoreToDirectory has written the files, add to the message that nothing in the store was changed and that the target folder holds a copy of its files, which can be deleted. DeconvertIncompleteError already says as much for its own failure. The first refusal, before anything is written, keeps its words. The thrown StoreAdminError may name targetPath: the route passes it to storeAdminFailure as a path the person typed, so the answer keeps it. The stored conversionError goes through publicErrorMessage, which takes disk paths out, and that must stay so; word the sentence so that it still reads well there, for example 'the folder you chose holds a copy'. Add the case to help/mount-points.md beside the paragraph on a Deconvert that stops. Failing test first, in __tests__/unit/lib/mount-index/store-admin.test.ts: a store that gains an owner while its files are being written is refused with CONFLICT, and both the error and the stored conversionError say that a copy was left in the folder; the stored one holds no path.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S9.P25 Cases left by S9.P3

Flags: B. Closes L383. Needs S9.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L383 (#1238)** (a fault; its test fails first, and it gets an issue). From S9.P3. Best done as one more item of S9.P24, together with L342, which edits the same two functions; first correct L342's sentence 'Quilltap General stays allowed'. In lib/mount-index/deconvert-rule.ts, make databaseOnlyReason answer a reason for scope 'general' (a sentence start that fits the refusal, such as 'Quilltap General is shared by every chat'), and in storesThatMayDeconvert drop the `s.id === general ||` exemption and count General's id as owned, from the one shared list L342 asks for. Correct the module comment. A General that is already in a folder can still be converted back. Tests that must fail first: in deconvert-owned-stores.integration.test.ts set stores.general.may to false, drop the readdir assertion on the 'general' target, write a general state and a General scenario before the loop, and assert afterwards that readGeneralState and the General scenario list still return them; in store-admin.test.ts change the case 'lets Quilltap General go to a folder' to a CONFLICT refusal with nothing written. In the same change correct every text that says General may go or leaves it out of the stores that must stay: help/mount-points.md ('Converting between filesystem and database storage'), docs/CHANGELOG.md, docs/FEATURES.md, docs/developer/API.md (mayDeconvert, the CONFLICT row, the deconvert paragraph), docs/developer/rules/document-stores.md (it says 'and not Quilltap General'), and refactor-5-1-store-index.md (§5.8 'Who may be deconverted', decision 2 with why its premise was wrong, the S9.P3 tests line and outcome, and S9.P24 item 1). This covers a case that was dropped and a case that was dropped. Tell the owner that decision 2 is reversed.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S9.P26 Cases left by S9.P25

Flags: B. Closes L391. Needs S9.P25.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L391** (a fault; its test fails first, and it gets an issue). From S9.P25. S9.P24 (L342) plans a message only for the Uploads and Lantern bridges, and no other row covers General. While the store named by generalMountPointId is a folder, readGeneralStateTier answers { state: {}, readable: true } (S9.P25's integration test shows the empty read), readGeneralStateForEditor opens empty, and writeGeneralState does not check the store's kind, so a save can put a new state.json in the database that Convert then keeps over the older one in the folder. Add one strict check of the General store's mountType, beside the pointer read, with one message: Quilltap General is in a folder, and Convert on its card in the Scriptorium brings it back. Use it in lib/mount-index/general-state.ts: the tier read answers readable: false and logs a warning, the editor read throws the message, the write refuses with it, and ensureGeneralStateFile seeds nothing. Use it for the general scope in lib/mount-index/scenario-item-route-factory.ts (list and write). Follow the other readers and writers of General (wardrobe, Atlas, Inventory, image aesthetics) and give them the same answer at the door they share, or file each one left. Take the wording S9.P24 uses for the other two stores if that row has landed. Failing tests first, in __tests__/integration/lib/mount-index/deconvert-owned-stores.integration.test.ts, in the case that takes General back from a folder: before Convert, readGeneralStateTier must be readable: false, the editor read and writeGeneralState must refuse with the message, and the scenario list must not answer an empty success; after Convert everything reads as before. That case now asserts {} and [] while the store is in the folder, so change those two lines. Add a CHANGELOG line and a sentence in help/mount-points.md.

2. From S9.P25. S3.P24 item 1 looks for the same kind of leftover handle, but only in suites that import job-dispatcher.ts, and this suite does not import it directly. Run __tests__/integration/lib/mount-index/deconvert-owned-stores.integration.test.ts alone with jest.integration.config.ts and --detectOpenHandles, and name the timer, watcher or unfinished work that outlives it. Check first the store watchers that a deconversion starts: afterAll calls stopMountWatchers, which is synchronous and waits for nothing. convert-and-settings.integration.test.ts is the only other suite that calls stopMountWatchers, and it replaces lib/files/recursive-watcher with a stand-in, so if it exits cleanly and this one does not, that points to the real watcher. folder-store-paths and library-linked-album.integration.test.ts use detachMountPoint instead; compare with them too. Fix it where it starts: wait for the close in the teardown or in stop() of __tests__/helpers/real-instance.ts, or unref or clear the timer in the module that owns it. Do not use forceExit. If S3.P24 has landed, check first whether its fix covers this. Done when the suite runs without 'Jest did not exit one second after the test run has completed'; if the message cannot be reproduced, record that and close it.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S9.P27 Cases left by S9.P24

Flags: B. Closes L416, L417. Needs S9.P24.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L416** (a fault; its test fails first, and it gets an issue). From S9.P24. Since S15.P19 there is a way out: deleteStore (lib/mount-index/store-admin.ts) calls replaceDeletedBuiltInStore, which makes a new empty store at once. Nothing tells the person. The store card's strandedInFolder notice, requireInstanceStore's message and help/mount-points.md ('If Quilltap General, Quilltap Uploads or Lantern Backgrounds is in a folder') all say only to click Convert, and convertMountPointToDatabase then refuses with 'The store's folder does not exist.' Do not make ensureBuiltInStores replace the store by itself: a missing folder may be an unplugged drive. When Convert refuses because the base path is not available and the store is one of BUILT_IN_STORES by its pointer, add to the refusal in store-admin.ts or conversion.ts that the folder should be made reachable again and, if it is gone for good, that deleting the store makes a new, empty one at once and loses what the old one still lists. Say the same in that help section and add a CHANGELOG line. The message must hold no disk path. Failing test first, in __tests__/integration/lib/mount-index/deconvert-owned-stores.integration.test.ts: set Quilltap Uploads to a folder that does not exist; Convert is refused with a message that names both steps, and the store is unchanged. Then deleteStore on it leaves a new database store under the pointer, and an upload outside a project works.

2. **L417** (a fault; its test fails first, and it gets an issue). From S9.P24. Two functions in lib/startup/settle-legacy-file-references.ts take null from getUserUploadsStore() for an answer, though it also means a store in a folder and a failed read. (1) filingTargetFor throws 'Quilltap Uploads has not been provisioned'. Use requireUserUploadsStore() and drop the null check, so the logged reason is the bridge's own. (2) projectOfFiledLink compares the null with the link's store and so answers row.projectId for a link that is in Uploads; moveRowFactsOntoLink then adds the project as a subject and marks the row's facts as moved, so no later start corrects it. Compare with the id from getBuiltInStoreIdOrThrow('userUploadsMountPointId') (lib/instance-settings), which needs no database-backed store, and let a failed read count the row as failed so that the next start retries it. Failing tests first, in __tests__/unit/lib/startup/settle-legacy-file-references.test.ts: a row with a live alias to a link in Uploads, whose project exists, gets no project subject while getUserUploadsStore answers null; and a row to be filed into an Uploads store in a folder is counted as failed with the bridge's message. The bridge mocks in retarget-then-settle.test.ts and settle-sweep-archive-pass.test.ts need requireUserUploadsStore too.

3. From S9.P24. In docs/developer/rules/document-stores.md, 'The built-in stores', the sentences on requireInstanceStore and resolveInstanceStore stand between the text on ensureBuiltInStores and its closing 'Parent only.' Move 'Parent only.' and the sentence that names built-in-stores.test.ts to directly after the text on ensureBuiltInStores, and put the sentences on writers and readers after them, as a paragraph of their own. Documentation only; no test.

4. From S9.P24. In lib/library/document-stores.ts, the comment on mayDeconvert lists 'a character's vault, a project's own store, Quilltap General' as the stores that have to stay in the database. The rule (lib/mount-index/deconvert-rule.ts) also covers a group's own store, Quilltap Uploads and Lantern Backgrounds. Write 'a character's vault, a project's or group's own store, a store every instance has'. Comment only; no test.

5. From S9.P24. docs/developer/rules/document-stores.md says that a writer into Uploads or Lantern Backgrounds goes through its bridge and does not look for the store first, and no test holds it. After the fix to settle-legacy-file-references.ts (S9.P27 item 2), add a source gate on the calls of getUserUploadsStore, getLanternBackgroundsStore and resolveInstanceStore, dynamic imports included, using the repo's shared helpers for source-reading tests. First settle the one other check before a write: restoreWardrobeItem in lib/backup/restore/restore.ts calls resolveInstanceStore(getGeneralMountPointId, 'Quilltap General') before wardrobe.create and throws 'Quilltap General is not there' also when General is in a folder or could not be read. Use requireInstanceStore('generalMountPointId', 'Quilltap General') there, so that the restore's warning gives the real reason, unless S9.P26 has already put that check in the door wardrobe.create goes through; test a shared wardrobe item restored while General is in a folder. The gate then holds an exact list of the readers that can do without the store, each with its reason: today lib/chat-files.ts, lib/files/overwrite-utils.ts, lib/system-tools/almanack-reports.ts, lib/import/quilltap-import/import-files.ts, lib/dynamic-backgrounds/pools.ts and handleAddFile in server/routes/v1/projects/[id]/actions/files.ts, beside the two bridges. Search again before writing the list. A new caller fails with a message that points to requireInstanceStore, and so does a list entry with no call left. Prove it with a planted caller, and name the gate in the rule.

6. From S9.P24. The unit tests of requireInstanceStore (lib/file-storage/store-blob.ts) cover a pointer that cannot be read but not a store row that cannot be read, so they would pass without its withStrictRepositoryFailures. A mock that rejects proves nothing about that wrapper, so use a real instance and __tests__/helpers/sqlite-fault.ts: make the read of doc_mount_points fail while the pointer reads well, and check that requireUserUploadsStore rejects with the read's failure and not with 'has not been provisioned'. Put it beside the built-in store cases in __tests__/integration/lib/mount-index/deconvert-owned-stores.integration.test.ts. Show that it fails when the wrapper is taken away, or, if S1.P24 has landed and the wrapper is gone, when the finder is made to answer null.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S9.P28 Cases left by S9.P24

Flags: B. Closes L434. Needs S9.P24.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L434** (a fault; its test fails first, and it gets an issue). From S9.P24. In requireInstanceStore (lib/file-storage/store-blob.ts), in the branch for a store that is not in the database, call assertStoreWritable(store, 'write', { allowDisabled: true }) from lib/mount-index/capabilities.ts before the Convert advice. A store with conversionStatus 'converting' is then refused with CONFLICT and the usual sentence: it is being converted, try again once the conversion has finished. A disabled store in a folder, or one whose last conversion failed, must still get the Convert advice. If S9.P26 has landed, give its check of a folder-backed Quilltap General the same answer, preferably from one shared function. If S9.P9 has landed, take the state from storeWorkNow and not from the status column. Failing test first, in __tests__/unit/lib/file-storage/store-blob.test.ts under 'requireInstanceStore': a filesystem store with conversionStatus 'converting' is refused with CONFLICT, the message says it is being converted, and it does not say to click Convert. Add cases for a disabled folder store and for one with conversionStatus 'error', which keep the Convert advice. Add a CHANGELOG line.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S9.P29 Cases left by S9.P2

Flags: B. Closes #1472. Needs S9.P2.

This is a case that a landed row left behind, found by its second reader. It is checked against the code as it now is before anything changes.

1. **#1472** (a fault; its test fails first; the issue is filed). From S9.P2. After an interrupted Convert, `settleConvertedEntries` (`lib/mount-index/converted-entries.ts`) keeps a text file whose file has gone from the folder as a copy in the database, with a text file type. `readBlobOf` (`lib/mount-index/read-file.ts`) looks only in the blobs, so the copy cannot be opened, and `uploadedFileAt` (`lib/documents/core/read.ts`) counts only pdf, docx and blob, so a new file at the path is named beside an upload at every scan and a delete there gives no note of the kept copy. Choose one rule and hold it in all three places: either the kept text copy is an upload kept in the database for every reader (it opens, it is deleted by a second delete, and the delete answer names it), or the settle step lets a new file at the path take the entry over. Failing test first: interrupt a Convert after one Markdown file was moved, delete that file from the folder, settle; then read the path, delete it, and put a new file there.

**Tests first:** one failing test for the fault above. **Docs:** a CHANGELOG line; `help/mount-points.md` if what a person sees changes.

### S9.P30 A private fix

Flags: B C. Needs S9.P6.

This row carries a private fix: private findings: see .claude/plans/. It is never filed as an issue.

### S9.P31 A sync into a switched-off store is refused

Flags: B C. Closes #1499. Needs nothing.

The owner ruled on 2026-12-31 that a store that is switched off is off for a reason. `assertSyncable` (`lib/mount-index/sync/index.ts`) never looks at `enabled`, so a sync writes into such a store. It is checked against the code as it now is before anything changes.

1. **#1499** (a fault; its test fails first; the issue is filed). The sync refuses a store that is not enabled, in both directions and in its preview, by the guard the other writers of a store share (`store-write-guard`), so that the two lists of refusals are one.

**Tests first:** a sync of a switched-off store, each direction, writes nothing on either side. **Docs:** a CHANGELOG line; the sync section of `help/mount-points.md`; the CLI's README if its output changes.

### S9.P32 A switched-off store takes no write of any kind

Flags: B !. Closes #1507. Needs S9.P31.

The owner ruled on 2026-12-31 that a store that is switched off takes no write, of Quilltap's own records either. The issue lists the writers that still reach one, checked by a reader of S9.P31: a person's edits through the `database-store.ts` doors, the hard-link fan-out between database stores (`fanOutGroupFileId`), the writers a character's tool or an autonomous room can reach, Quilltap's own copies and start-up passes, and Scan and Re-chunk. It is checked against the code as it now is before anything changes.

1. **#1507** (a fault; a failing test first for each writer; the issue is filed). The shared doors ask `store-write-guard`: the `database-store.ts` writers, and `fanOutGroupFileId` when the bytes change. Each caller that passes `allowDisabled` is judged again; a restore, an import into a store being built and a conversion keep their own rule. For each refusal the row says what a person or a character sees, and how a write replayed in the parent reports back to an autonomous room.
2. The three writers that skip the check for a running conversion (the wardrobe picture delete, the archive prune, the main portrait write) ask it.

**Tests first:** one failing test for each writer. **Docs:** a CHANGELOG line; `help/mount-points.md` (what switching a store off means); the help pages of each feature whose write is now refused; the rules file and the chokepoint test's list.

### S9.P33 Switching a store off freezes it

Flags: B W C !. Closes #1512. Needs S9.P32.

The owner settled on 2026-12-31 what switching a store off means; the issue holds it in full. It freezes the store: the contents stay exactly as they are until it is switched on, and nothing that would have gone into it is silently lost. S9.P32 is the half that stops every write. This row does the rest, and reverses two things that landed before the meaning was settled (S9.P31 refuses a dry run and a sync towards the disk; S9.P32 lets an overwriting import replace such a store).

1. **Still readable.** Quilltap, characters and search read a frozen store. The readers that ask the reach functions (`lib/mount-index/reach.ts`) for `enabled: 'require'` are judged one by one. A scan and the embedding of a frozen store stay off: the index is frozen with it.
2. **Read-only operations pass:** a dry run of a sync, a sync towards the disk, an export.
3. **An overwriting import is refused** on a frozen store. A restore and the delete of the store go through.
4. **Removals wait** and are settled at switch-on: the list S9.P32 makes for summary copies also takes a deleted tag's and a deleted project's id.
5. **No silent loss.** A custom tool's side effect that was not applied is said in the text the model reads. A letter or a garment dropped when a room's writes are replayed is reported, and the chat is not left wearing an item that does not exist.
6. **Built-in stores refuse to be switched off** (Quilltap General, Quilltap Uploads, Lantern Backgrounds), by the route, the CLI and an import. One found already off, or frozen in a backup, is left as found and said so (§8).
7. **The switch is named Frozen** in the app, the help and the CLI's output. The column and the API field keep `enabled`.

**Tests first:** one failing test for each numbered point, as the issue lists them. **Live:** freeze a character's vault on the scratch instance, chat with it, edit its folder by hand, switch it on. **Docs:** CHANGELOG; `help/mount-points.md` (what Frozen means), `help/cli-sync.md`, the import and restore pages; `rules/document-stores.md`; API.md.

## 7. Tests and gates

| Test | Phase | Fails on |
|---|---|---|
| `convert-and-settings`, `held-uploads-survive`, `caption-everywhere`, `requeue-unembedded-chunks`, `reindex-and-convert` (integration) | P1, P2, P5, P6, P7 | the items they are named for |
| `store-lease.test.ts` | P7 | any cell of the table in §5.1 |
| `store-lease-chokepoint.test.ts` | P7 to P9 | a store writer that takes a plain row; a decision by a status column; a store watcher made elsewhere; a new file that writes into an archived vault |
| `index-writer.test.ts`, `index-writer-chokepoint.test.ts` | P10 to P12, P15 | an intent that ignores `expect`; an event for a write that did not happen; an index write outside the writer |
| `policy-facts.test.ts`, `document-policy-door.test.ts` | P13, P14 | flags made anywhere else; the old memory coming back |
| `album-record-door.test.ts` | P16 | a second reader of the old record text |
| `mount-index-keys.integration.test.ts`, `mount-index-tables-exist.test.ts` | P17, P18 | an orphan the schema allows; code that tolerates a missing table |
| `open-documents-by-link.integration.test.ts`, `open-document-sweeps.test.ts` | P20 to P22 | a move that loses a pane; a new sweep by path |
| `store-round-trip.integration.test.ts` | P23 | something a conversion drops without naming it |

How tests are written here: a race is made with a held promise, never a timer. Code that reads, decides and writes is tested on a real in-memory database. A failed read is made the way the real one fails, by a closed handle or a broken table, not by a mock that throws where the repository would answer empty (S17 owns the shared helpers). Every new gate has a planted case that it must catch.

By hand on the scratch instance, each deferrable but S9.P14's: S9.P7 (a folder store: scan, change its patterns during the scan, convert, deconvert, with an outside edit at each step); S9.P13 and S9.P14 (closed files of every name, before and after a restart, through a character's document tools); S9.P20 (open documents, with the log read); each migration, with a backup first and row counts before and after.

## 8. Decisions

**Owner decisions that bind this spec:** D1 (each row is committed as it passes; migrations and high-risk diffs stop), D2 (scope), D3 (an issue for each bug; security findings stay private), D4 (change the defaults), D5 (autonomous turns in the server process, so their document writes take leases like any other), D6 (failed reads throw), D9 (symbolic links stay as they are, in S8), D10 (held uploads stay in the database), D11 (frontmatter closes any text file, and the link records why), D12 (the order of the runbook), D14 (a block that does not parse and shows a closing policy line closes the file, and so does a block that never ends; both with a warning).

**The owner's, 2026-12-31, on a store that is switched off.** It is frozen: its contents stay exactly as they are until it is switched on, and nothing that would have gone into it is silently lost. No write reaches it: not a sync, not a save through a hard link, not Quilltap's own records (S9.P31, S9.P32). It stays readable by Quilltap, characters and search; read-only operations pass; an overwriting import is refused; removals wait for switch-on; the three built-in stores refuse to be switched off; the switch is named Frozen (S9.P33, #1512). Hiding a store from some characters is not this switch's job (#1509).

**The owner's, 2026-12-31, on a restore.** A restore, in either mode, brings back a folder store that is switched off out of sight until a person unfreezes it, because the path in the backup may be a different folder on this computer. A built-in store that the backup had frozen comes back frozen as well, with a warning, and can be unfrozen but not frozen again, because a restore gives back what was there.

**Settled in this spec:**

| # | Choice | Reason | Overrule before |
|---|---|---|---|
| 1 | When another program puts a file at an upload's path, both are kept and the person is told | The upload is the only copy. Pictures already work this way | S9.P2 |
| 2 | A character's vault, a project's or group's own store, and the built-in stores (General, Uploads, Lantern Backgrounds) cannot be deconverted. S9.P25 reversed this for General, and the owner ruled on all three on 2026-12-28 (decision 19) | Their readers read only the database, or their writers find no store in a folder. The first version of this choice let General go, on the premise that the code provides for a folder-backed General; only the document core does, and its state and items are read from the database alone | S9.P3; reversed in S9.P25 and S9.P24 |
| 3 | A person may save into a store during a scan, a reindex or a sync | A long scan must not stop work. The path lock and `expect` keep the two apart | S9.P7 |
| 4 | A change of folder, patterns or `enabled` ends a running scan and starts a new one | Otherwise a store being scanned for an hour could not be switched off | S9.P7 |
| 5 | A sync takes `walk` and not `exclusive` | Its applier already leaves out what changed since its plan | S9.P7 |
| 6 | A write never waits for a lease; a conversion waits at most 30 seconds for writes | No deadlock, and a clear answer | S9.P7 |
| 7 | S8's disk lock keeps its store level beside the lease. The order is lease, disk lock, path lock, transaction | A lease refuses, and a folder move has to wait for saves | S9.P7 |
| 8 | "Text file" is decided by the first bytes and not by a list of extensions. 64 KiB are read, and a block that is opened and not ended within them, or never ended, closes the file whatever its length, with a warning (D14) | One rule for every reader, and it covers `notes.md.bak`. Decision 11 has no limit, so a file whose answer lies past it must not count as open | S9.P13 |
| 9 | `embed: false` counts in every text file, as in Markdown | Decision 11 names all three keys. The pass in 5.0.6 left it out only because it ran unasked | S9.P13 |
| 10 | Frontmatter that does not parse, but has a line that reads as a closing policy key, closes the file for that key, with a warning. The updater refuses to rewrite it | The person meant something by the line, and closing is the reading that can be undone. S10.P2 and S10.P21 say the same | S10.P2 |
| 11 | The path's part of a file's policy is not stored | It follows from the path, and a stored copy would need keeping | S9.P13 |
| 12 | A file closed today for no reason its text gives stays closed (`carried`) until its text is saved | A migration must never open a file | S9.P13 |
| 13 | The caption is the link's description. A caption typed in the Library after the picture was kept wins over the one in the record | It is the later word of the same person | S9.P16 |
| 14 | A caption alone makes a picture searchable from then on; pictures captioned earlier are not rebuilt | One rule for a picture's text, with no large job on upgrade | S9.P16 |
| 15 | A folder row that holds files refuses its delete, and does not let go of the files | A pass that failed to see them must not succeed | S9.P17 |
| 16 | Links whose content or store is gone move to a quarantine table in the same database | They cannot be opened today, and a key cannot hold them. A file on disk would not be encrypted | S9.P17 |
| 17 | The key migration fails when it cannot rebuild a table, and does not leave it alone | Later code relies on the keys. The data is unchanged, and it can be run again | S9.P17 |
| 18 | Groups are settled in code and not by a trigger | `table-rebuild.ts` refuses tables that a trigger names | S9.P17 |
| 19 | A document opened through a symbolic link is shown by its own path | One file, one pane. The link's name says nothing the person needs | S9.P20 |
| 20 | When a document's entry is gone, its last address is tried once | Many editors save by replacing the file | S9.P20 |
| 21 | Convert brings in every file of an owned store, whatever its include patterns | A vault's own patterns leave out the file it cannot open without | S9.P23 |
| 22 | A conversion keeps files' dates in both directions | Every file becoming "now" reorders lists and confuses a sync | S9.P23 |
| 23 | The quarantine table does not travel in a backup, and only Delete All Data or a replace restore clears it | Its rows name things that are gone, and they are the only trace of them. The table does not grow | S9.P17 |
| 24 | The writer uses S8's precondition types | One shape for "what I read" across stores | S9.P10 |

## 9. Outcome

### S9.P1, 2026-12-28

Landed as planned: settings a conversion goes by are refused while one runs, a rename is accepted and leaves the watcher alone; attach, refresh and detach take a store id, run one at a time per store and read the row in their turn; a handler reads the store again and does nothing when it is gone, switched off, in the database or in another folder; detach waits for running handlers; Convert detaches again after the switch; a recount writes counts only, and the scan writes its own end. L173, L177 and L180 each had a failing test first; none is struck. The candidate in §4 about a running handler is fixed with them.

Departures, all additions:

- **The refusal is a conditional `UPDATE`** (`updateSettingsUnlessConverting`) and not only a check. It is one transaction with the name and the store type, so a name that was taken meanwhile leaves the settings as they were, and the watcher is settled as soon as it is written. The other half of the same race is closed too: a conversion and a scan use the row as read under their claim, and a conversion gives its claim back if the store changed kind or was switched off before it. A deconversion looks at its target folder between its check and its claim, which can take long enough for that.
- **A store that is being converted gets no watcher**, whoever asks. The second detach is then a precaution.
- **The wait for a handler ends after 30 seconds**, as §5.1 has it for the lease. Convert is then refused; a delete goes on, as it did. The look at the store's folder when a watcher starts has the same limit, because a detach now waits behind it.
- **A detach also ends what a closed watcher has not started yet.** The watcher core asks the disk what an event was before it calls a handler, and neither closing it nor waiting for handlers covers that. All of a store's watchers since its last detach share one mark, which a detach and `stopMountWatchers` set.
- **A restart does not cut off a folder that is being indexed.** Only a detach does. Otherwise a change of patterns would leave part of a folder that had just arrived out of the index until the next scan.
- **`stopMountWatchers` also stops a watcher that is still starting.** It stays synchronous and waits for nothing.
- **Every column of the store row is patch-only.** The generic `_update` wrote back the whole row it had read, so a change of store type could undo a claim made between its read and its write. S2's column-scoped `update` replaces this.
- **A scan that cannot count its files at the end still releases its claim.**
- **A deconversion that fails settles the watcher**, since it can fail after the store has become a folder.

### S9.P3, 2026-12-28

Landed: a character's vault (an archived character's too), a project's own store and a group's own store are refused a deconversion with `CONFLICT`, before the target is looked at; General still went, until S9.P25. The store routes answer `mayDeconvert`, and the store card leaves the button out unless it is true. A directory is made for every folder row, and `foldersWritten` counts them in the result and in the message after a deconversion. The rule is `lib/mount-index/deconvert-rule.ts`. L175 and L182 each had a failing test first; neither is struck.

Departures, all additions:

- **The owner is asked for again just before the store switches.** Writing the files can take minutes, and a store can be given an owner in that time. The store then stays in the database, and the copy written is left in the target.
- **`updateStore` no longer sends the owner of a project's or group's store to Deconvert**, which would refuse it, and the Edit dialog no longer suggests it there.
- **The list reads the owners' pointers in one query for each kind** (`findStorePointersOrThrow`), not once per store. When they cannot be read the list still answers, without `mayDeconvert`, and nothing is offered. `GET /api/v1/mount-points/[id]` answers the field too, for the Edit dialog on a store's own page.
- **A folder that cannot be made fails the deconversion**, as a file does, and so does a folder list shorter than the strict count. S9.P23 may name it as not carried instead.
- **An edit in the Scriptorium merges the server's answer into the cached row.** It replaced the row, and the computed fields were gone until the list had been read again.

Left: Quilltap Uploads and Lantern Backgrounds could still be deconverted; S9.P24 refuses them. An empty folder on disk still does not come into the database on Convert (S9.P23).

### S9.P25, 2026-12-28

Landed: Quilltap General is refused a deconversion with `CONFLICT`, before the target is looked at and again before the switch, and the store routes answer `mayDeconvert: false` for it, so the card and the Edit dialog offer nothing. `updateStore` no longer sends its owner to Deconvert. Decision 2 is reversed on this point; the table gives the reason. `databaseOnlyReason` and `storesThatMayDeconvert` read one list, `BUILT_IN_STORES_THAT_STAY` in `lib/mount-index/deconvert-rule.ts`, to which S9.P24 adds the other two built-in stores. L383 had failing tests first; it is not struck.

A General that an earlier version moved out converts back with its state and scenarios (`deconvert-owned-stores.integration.test.ts`). While it is in the folder its state reads as empty and its scenario list has nothing in it, which is what the fault did.

Departures:

- **Done apart from S9.P24.** The two rows stand side by side in the queue, so this one made the shared list that L342 asks for.
- **The CHANGELOG's earlier line on Deconvert is left as it was**, since a row adds lines there and changes none. The new line says that it replaces what that one says about General.
- **The theme-draft case in `folder-store-paths.integration.test.ts`** deconverted a store while the General pointer named it. It now sets the pointer afterwards, which is the state an earlier version left.
- **§5.8's table** counts General among the stores whose files without an entry are brought in on Convert, for S9.P23.

### S9.P24, 2026-12-28

Landed. L342, L343 and L344 each had a failing test first; none is struck.

- **L342.** The stores in `BUILT_IN_STORES` are refused a deconversion, by their pointers (`getBuiltInStoreIdOrThrow`), in `databaseOnlyReason` and in `storesThatMayDeconvert`, from one function. `deconvert-owned-stores.integration.test.ts` goes over the list, so a fourth built-in store is asked about too. It also checks that General's state and scenarios are read, and that an upload outside a project and a generated background are stored, after the refusal. S9.P25 landed first with General alone in a list of its own, `BUILT_IN_STORES_THAT_STAY`; that list is gone, and the rule goes over `BUILT_IN_STORES`, so there is one list of built-in stores and not two. The refusal of General now says that it is a store every instance must have.
- **L343.** `findAdoptableVault` passes over a store that is not in the database, and logs it. The new vault is empty: the character opens with nothing in it, and its old text stays in the old store's folder. Converting the old store afterwards does not give it back, because the character then points to the new vault.
- **L344.** A deconversion refused after its files were written says that nothing in the store was changed and that the folder holds a copy. A failed read of the owner at that point says the same.

Other ways to change a store's kind: `updateStore` refuses every change between the database and a folder, for any store, and gives the rule's reason for these. A `basePath` sent for a database store moves nothing. An overwriting import keeps the existing store's kind and folder. The CLI and the tools never write `mountType`.

**A built-in store that is already in a folder.** `ensureBuiltInStores` keeps it, since its pointer names it. The readers of General's state and items find nothing, because they read `doc_mount_documents`; the document tools and theme drafts do read the folder. `resolveInstanceStore` answers null for Uploads and Lantern Backgrounds, so writes to them were refused as "not provisioned", and saved Almanacks are not listed. Convert was always offered and brings everything back while the folder can be read, which a test now holds. Additions:

- **`strandedInFolder`** in both store answers, and a notice on the store card. The row was flagged B only; the ruling asks for the card.
- **`requireInstanceStore`** for writers: a store in a folder is a `409` that names the store and Convert, a failed read is an error, and neither is "not provisioned". The two bridges use it, and saving to the user's gallery does. The three places that looked for Lantern Backgrounds before writing to it no longer do, because their own message hid this one. `POST /api/v1/images` (upload, import from a URL and `generate`), `POST /api/v1/photos`, the Almanack and a project's `remove-file` answer the `409`; the `generate_image` tool gives the reason in its message.

Left:

- A built-in store whose folder is gone cannot be converted, and nothing makes a new one in its place while its row exists.
- A vault, or a project's or group's own store, that an earlier version moved out gets no notice. Convert does not bring back a `properties.json` that the include patterns leave out until S9.P23, so the advice would not yet be true.

### S9.P2 — 2026-12-28

L174 and L179 were reproduced and are fixed. L174: for an upload stored after the scan had listed the index, and for one stored after the scan had looked at the disk for the last time. L179: for a PDF and for Markdown. Nothing was struck.

Landed as planned: `HeldUploadError` and `replacesUpload`; `removeMountFile` with the entry; `beside-upload`, which the scan names in `errors` and the log; `fanOutGroupFileId` without the members in folder-backed stores. `HeldUploadError` is in `lib/database/repositories/held-upload-error.ts`, in the data layer, where the repository throws it. The second of the repository's two refusals is an option of `deleteWithGC`, `forGoneFile`, which S9.P10 can take into `dropGoneDiskFile`. The `file-removed` index change carries the entry's id, for the job child too.

Departures and additions:

- **The same bytes need no `replacesUpload`.** The repository compares the hashes itself, since nothing is lost. The entry keeps its id, caption, flags and chunks. An upload that had no chunks is indexed.
- **An edit through the document core replaces only the upload it was made of.** With another file on disk beside the upload, a read by path gives that file, so an edit is of that file and the upload stays. The core did not pass `overUpload` before, because the indexer took the entry over without it. After a sixth reading it asks `uploadUnderWrite`, as every forced write does. It had a rule of its own, by which any file on disk spared the upload, also one with the same bytes, for which the entry stands. An edit of such a file, which a deconversion leaves, split it in two, and a delete or a rename then brought the older text back. An index that cannot be read now refuses the edit. For a path that the store's patterns leave out, the indexer did nothing with `overUpload`; the entry now becomes the file's, without the old chunks (`giveReplacedUploadsEntry`), and the next scan drops it.
- **A Convert that did not finish leaves no entry that looks like an upload**, added after the same reading. The entries it had moved said `database` while their files were in the folder, so every later edit of them counted as another program's file, and the next Convert stored the old text. The conversion now marks each entry in the write that moves it, and `settleConvertedEntries` gives the marked ones back without reading the files. It runs when a conversion ends, at start-up, and at the start of a scan, a Convert and a Deconvert. The mark is a fixed sentence in the link's `conversionError`, since a column of its own would need a migration; S9.P11 or S9.P23 can replace it. An entry whose file has gone from the folder keeps its copy in the database. Whether the file has gone is asked by `isGoneFromDisk`, which moved from the scanner to `indexed-place.ts` so that both use one, and so that `converted-entries.ts` does not reach for `fs` itself (`fs-boundary-chokepoint.test.ts`). An unfinished Convert of an earlier version left no marks: its entries go back at the next scan while the bytes agree, and an edited one counts as beside an upload.
- **A create-only write no longer counts as over an upload.** `writeFsFileBytes` passed `overUpload` for every write, so a new file, copy or move destroyed an upload that arrived after the caller had found the path free. Both are kept now.
- **A forced write replaces what the path shows**, added after a third reading of the row. `writeFsFileBytes` still passed `overUpload` for every forced write, so one over a file on disk (`PUT …/files/…` and the store's write action with `force`, a forced copy) destroyed an upload beside that file, which nobody had been told of. It now asks `uploadUnderWrite` before the write, which answers `none`, `kept` or `replaced`, and passes `overUpload` only for `replaced`: an upload was there, and the path showed it or a file with the same bytes. After `none`, an upload that takes the path while the new file is indexed is kept, as it is for a create-only write. The question is asked of the place the file will be indexed at. That covers a path through a linked folder and an accented name in another spelling. A failed read of the index refuses the write. A test in `uploaded-file-moves.integration.test.ts` had held the old behaviour for a picture and now holds this one. `storeMountFile` then answers with no `linkId` or `fileId`, because the entry at the path is the upload's. A forced copy of a closed file over such a pair closes the entry at the path, as before: nothing else says that the file there is closed.
- **Pictures are named too.** A picture beside an upload was kept already and nobody was told. With the same bytes nothing is said and the upload keeps its entry: a deconversion leaves such copies on purpose.
- **An upload that arrives while a file's text is being read** is met by the same refusal. The chunks have a guard of their own: `replaceForLink` with `forDiskFile` checks the content row in the transaction that writes them. The link of a new file whose chunks fail is taken out with `forGoneFile`, because an upload can have taken it over; before, that clean-up deleted the upload.
- **A path that a file on disk and an upload share means the file** (`findUploadBesideFile`), added after a second reading of the row. Both now stay side by side, so the operations by path had to be told of it. A delete by path removes the file on disk and keeps the upload, and says so (`uploadKept`). A move, a rename, a copy or a hard link goes on without the upload's entry, and the moved file gets one of its own. A caller that names a file by its link (`deleteStoredFile`, the clean-up of old chat pictures, a console attachment) or through the blob route removes the upload and leaves the file on disk. A recursive delete of a folder with such a pair, and a move of it to another store, are refused as for any file that the store does not index.
- **A failed read of the index is not "no upload here"**, added after a fourth reading of the row. The repository answers a failed read with nothing found, so a delete by path could remove the upload with the file, or the upload in place of the file, and a move could take the upload's entry along. `findUploadBesideFile` and `findUploadApartFromDisk` now read strictly, whoever calls them, and so do the reads beside them that choose what goes: in `deleteAtDest`, `deleteStoreFileAtPath`, `sourceExistsOrThrow` and `renameDocument`. These reads stand before the change, so the operation fails before anything is removed, and trying it again is safe. A look after the change is another matter (see "A step after the change is not the change" below). The test fails each read in turn.
- **The rule behind that has a gate**, added after a seventh reading, which found the store's own row still read loosely in the document core's write and in `PATCH`. The rule: whether a path holds an upload decides what a write, a move or a delete does to the only copy, so a failed read of the store or the index is not an answer. The option is `withStrictRepositoryFailures`. **Gate:** `upload-questions-strict.test.ts` looks at every file in `lib/` and `server/` that imports `indexed-place.ts`, `disk-entry.ts` or `held-upload-error.ts` (30 files, and `indexed-place.ts` itself), and fails on a read of a store's row or of an index entry outside that option. It found 122 loose reads. 99 are strict now. The other 23, in 19 functions, are on its list with the reason: listings and searches, names in messages, and looks after the change is already made. The helper that fails each read in turn had stopped at the first refusal; it goes on to the last read now and fails reads of the store's row too. That showed the reported fault, and one more: a new document was put below the path of an upload, and hid it. `doc_delete_file` leaves out its note about the upload when it cannot tell, since the file has gone by then.
- **A step after the change is not the change**, added after an eighth reading. It found that the look after a delete, strict since the readings before, reported a finished delete as failed: open documents stayed open, and portraits and messages went on naming the file. The rule: once a file has been deleted, moved, written or linked, a step that fails after that must not report the change as failed. **The door:** `afterChange` (`lib/mount-index/after-change.ts`) logs the failure and answers what the caller gives it. It throws only `VERIFY_FAILED` on, which a look that succeeded has found. **Gate:** `steps-after-a-change.test.ts` reads `lib/` and `server/`, and fails on a call that can throw for the index's sake, further on in a function than a call that changes a file. It found 19 places in 5 files. 17 go through the door: the look after a delete (2) and the entries dropped by it (2), the entry of a file moved by the store browser or renamed by the document core (2), what a moved file says of itself (3), a new hard link (2), the new place of an upload (1), the rows of a deleted folder or link to one (2), the entries of a moved folder (1), the emptied folder of a move between stores (1), and a description set together with a rename (1); one of these, the move of a folder with no directory, is on both sides, because there the rows are the change. The list allows three: that one, the delete of an upload with the bytes of the file on disk that has just gone (the path still shows it, and a second delete ends it), and the folder that a recursive delete could not remove after its files. The gate does not follow a call from one file into another, except for the 20 functions it names. A test fails every read in turn, before and after the change, for deletes, moves, copies, hard links and writes, and compares the answer with the disk. Four more things came of it:
  - `deleteAtDest` answers `entry-left` when the file has gone and its index entry could not be dropped, and the look afterwards then asks only the disk. The next scan drops the entry.
  - `deleteDatabaseDocument`, `dropDiskEntry` and the delete of an upload no longer take a delete that the database refused for one that was made. With the look no longer strict, nothing else would have told.
  - A moved file whose text could not be asked whether it is closed to characters (out of `Disguises/`, or to or from a Markdown name) is closed until the indexer has read it. No scan reads a file again that has not changed.
  - The move answers with what was read before it when the moved file cannot be read back.
- **Every delete of an entry for the disk's sake goes through one door**, added after a fifth reading of the row. Each reading had found one more place that read an entry, waited, and deleted it by its id. `dropDiskEntry` (`lib/mount-index/disk-entry.ts`) passes `forGoneFile` and answers false for an entry that is an upload's by then. `removeMountFile`, the clean-up after failed chunks, `keepUnindexedFileClosed`, `undoArrival`, `settleWrittenPlace`, `moveFileLink` and the conversion of a file that has gone use it. **Gate:** `disk-entry-deletes.test.ts` fails on any other use of `deleteWithGC` in `lib/` and `server/`, with a list of the seven functions or files that may, the door included, and why. S9.P10's `dropGoneDiskFile` can take the door's place.
- **Three smaller cases of a pair at one path**, from the same reading. `PATCH` with `rename` and `description` is refused before the rename when the two files differ; when they have the same bytes the caption follows the link (`captionTargetAfterMove`). `copyFolder` no longer names as left out a file that it copied. A conversion names the files it leaves in the folder (`leftBesideUploads`, and the message in the Scriptorium).
- **`dropGoneFiles` reads the store again before each entry** (left by S9.P1), so a store whose folder or patterns change while a departed folder is dropped is not judged by the old row.
- **A deconversion takes the uploads it keeps in the database out of their hard-link groups**, as it does the files it writes. Otherwise the fan-out would pass them over while they still said that they were linked. §5.2 already defines a held upload as one in no group.
- **A name that is beside an upload cannot be closed by an entry**, so `closeNamesOnDisk` counts it as failed. Removing the last Markdown name of a closed file is then refused, as for any name that could not be closed.
- A file beside an upload that cannot be read no longer marks the upload as failed.
- **Brought up to date with `main` on 2026-12-30**, after S1.P9 to S1.P19, S3.P13, S5.P8, S8.P8 and S17.P2 had landed. What changed in the port:
  - `returnToDisk` opens its transaction with `unitOfWork`, and the guards in `deleteWithGC` and `replaceForLink` stand inside theirs. A delete that fails throws by itself since S1.P12, so `dropDiskEntry`, `deleteDatabaseDocument` and `removeUpload` have no strict scope around it.
  - `HeldUploadError` is a `DomainError` (S5.P8), a 409.
  - The scan's sweep and `dropGoneFiles` go on with the next entry when one cannot be dropped (S1.P12), and each still passes the entry it decided about.
  - `isThereToDelete`, which S8.P8 added, asks the index before a delete, so it reads strictly. The test that fails each read in turn found it, once its reads failed with the driver's error: an ordinary `Error` passes through the repository's fallback, so it had proved nothing of a loose read.
  - The names of stores in a file's list of places go through `readOr`, as S1.P18 has it. With that one the list of `upload-questions-strict.test.ts` has 23 reads in 20 functions.
  - The fence of S17.P2 counts `dropDiskEntry` among the deletes, so each caller of it still says why no document is closed.

Left as it is: a hard link's row that an earlier version moved to the database goes back to its file at the next scan while the bytes agree. When the file was edited before that scan, it counts as beside an upload, as §5.2 says, and is named until the file is renamed or moved.

Also left:

- After a conversion, a file of the store stays in a hard-link group with its other name in a store that is still a folder. The store browser shows **Hard-linked** on both and says that an edit reaches every twin, which is no longer so. The group cannot simply be parted: when the other store is converted too, it is what makes the two one file again (`uploads-closed-to-characters.integration.test.ts` holds that). S9.P11, which takes over the groups, can tell the two states apart, or the browser can.
- When an edit or a forced write over an upload is on disk and indexing it then fails, the entry stays the upload's with the older text, and the next scan names the file as beside an upload. S9.P10 can record what the write replaced.
- When the index entry of a moved file cannot be moved, the file gets a new entry at its new path, and the next scan drops the old one with its description, its id and what refers to that. For a moved folder that is so for each file whose entry did not move, and an upload kept in the database under the folder stays listed at its old path. S9.P11, which takes over `file-moved` and `folder-moved`, can make the entry's move one that is tried again.
- An upload that replaces a file on disk while that file is being moved keeps the file's entry id, and `file-moved` then moves the upload's entry with the file. So does `settleWrittenPlace` for one stored under a path through a symbolic link. No bytes are lost. S9.P11 gives the change an expectation.
- When Quilltap itself writes over an upload (`replacesUpload`), another upload to the same path during the indexing is replaced too. S9.P10 gives that write an expectation.
- A read by link id (`readStoredFileBytes`) goes by the path, so for an upload with a file beside it, it gives the file's bytes.
- The Library's message after a delete, and the text output of `quilltap stores delete`, do not say that an upload was kept. The API's answer does, and `--json` shows it.
- `replaceStoredFile` for a file on disk writes its subjects and clears its caption by the old link id. If an upload takes the path during that write, those go onto the upload's entry. No bytes are lost. S9.P12 (the index writer for the rest) can give it an expectation.
- (#1472, a row of its own: S9.P29) A text document that `settleConvertedEntries` keeps as a copy in the database after an interrupted Convert, because its file has gone, cannot be opened (`readBlobOf` looks only in the blobs), blocks a new file at its path, and is deleted without the note that an upload was kept.
- (#1473) `keepUnindexedFileClosed` answers `unsupported` for an entry whose bytes are in the database, so in a store with include patterns a closed hard-linked name is deleted where empty patterns refuse it. Earlier versions did the same.
- (#1474) When an upload arrives during a delete, `deleteAtDest` answers `path-cleared`, and the look afterwards reports `VERIFY_FAILED` though the file has gone.
- (#1475) `uploadKept` is ignored by the store browser (`web/src/app/surfaces/library/stored-file-delete.ts`), the CLI's text output (`packages/quilltap/lib/docs-commands.js`) and Document Mode's delete (`deleteDocumentResponse`).
- (#1475) The refusals of a folder's delete and of its move to another store say "the store does not index" of a file that the store browser lists.

The scan's result is not shown on the store's card or page. S9.P19 adds that.

### S9.P4, 2026-12-31

L183, L184 and the CLI's two readers each had a failing test first. **L185 is struck**: its test passes on `main`.

- **L183.** `bindLinkGroupTx` reads the group of both links and dissolves the one the destination leaves with a single member, in the unit of the bind. The source stays in its own group, so only the destination can leave one. A link bound to itself makes no group and changes nothing; the importer could ask for that with two paths that differ only in letter case. S8.P10 had put the bind in one unit and had not changed this.
- **L184.** The text branch of `fanOutGroupFileId` clears `extractedText`, its hash, `extractionStatus` and `extractionError` in one statement for all the members it moves. Chunks need nothing more: that branch already drops them for each member whose bytes changed and sets `chunkCount` to 0, and `reindexLinkGroupSiblings` (in the parent, or after a job's batch) makes and queues the new ones. A member whose bytes are the same keeps its chunks, as the writer's own link does.
- **L185, struck.** S8.P4 had made `updateExtractedText` one statement, conditional on the link still holding the blob that was read, and all four callers of `extractBlobText` go through it. The condition is on the blob's id and not on the content hash. It refuses whatever the hash would, because a blob's bytes never change, and also a link that has become a document with the same bytes, which needs no extracted text. In a job the parent evaluates it when it applies the write, and a refusal is an answer of `false`, which does not touch the other writes. `extraction-source.test.ts` holds both as a guard. The refusal is logged at debug with the blob and link ids, without the hashes.
- **The CLI.** `readRendered` and `resolveTextForLink` ask for the extracted text after the document's own text and the file on disk, and before the chunks.

Departure: the clearing leaves out members at a path nothing is extracted from (`isExtractableBlobPath`). The text there is the album record of a kept picture (an `.svg`), which is kept nowhere else.

Left:

- `bindLinkGroup` does not say that it dissolved a group, so open browsers of the store of the file left behind show **Hard-linked** on it until they load the list again. `unlinkFileFromGroup` tells them. S9.P11, which takes over the groups, can answer it.
- Extracted text that earlier versions left on a document stays in its row until the next write. The server never reads it before the document's own text, and now the CLI does not either. S9.P15's migration clears it.
- Groups of one that earlier versions left behind stay until a later row repairs them, and a restore brings them back.
- `lib/photos/auto-describe-attachment.ts` writes a picture's description into `extractedText` with an unconditional update by link id, after a model call. It reads the links again first, so the window is small.

### S9.P5, 2026-12-31

L181 had a failing test first for both `PATCH` routes, on the user's gallery, the character's gallery, `list_images`, the chunks and the announcement, and for a sync and a Files import. A caption for a drawing that was replaced since it was found (left by S8.P4) also failed first. That a caption is refused while the store is disabled or being converted held on `main` and is kept as a guard.

- `writeLinkCaption` writes the description and the album record in one unit of work, `WHERE id = ? AND fileId = ?`. `docMountBlobs.updateDescription` and the new `docMountFileLinks.updateDescription` both use it, and take the rewriting as a function from `writeCaption`, because the repositories may not import `lib/photos`. `CaptionTarget` carries the `fileId`.
- `withCaption` is the inverse of the parser, for every record `buildKeptImageMarkdown` has written since 4.4. **The parser had to change for that**: it read a caption's first line only, so the rest of a longer one would have stayed in the record. The caption is now everything after the sentence, which has always been the last thing written, and the sentence is the first one that begins a line with the saver's name.
- Text without the sentence is left as it is and the caption is saved on the link. Text put below a caption by hand is replaced with the caption.
- Follow-ups go through `afterChange`: chunks, then the embedding queue. The store is announced for every caption, also one without a record.
- `writeCaption` refuses in the job child. No job calls it.
- `caption-chokepoint.test.ts` is the gate.

Left:

- A record whose prompt has a line that is the sentence itself, with the same saver's name, is read from that line.
- An automatic description is stored as `description` and as plain `extractedText`. A caption typed over it changes the first only, so search keeps the automatic text. S9.P16 makes the caption the searchable text.
- The user's gallery and `list_images` show no caption for a picture without a record; the character's gallery shows the description. S9.P16.
- Records that already differ from their description are not corrected until the caption is next written. S9.P16's migration compares the two.
- `lib/photos/auto-describe-attachment.ts` writes by link id without asking what the link holds, and does not ask the writers' guard. Neither does the attach route in `chats/[id]/files`, which saves a generated description through `writeCaption`.
- The restore (`applyCarriedRowFacts`) and the start-up pass over retired rows (`moveRowFactsOntoLink`) give a link without a caption the one of its old row, and do not touch its record.
- `POST …/blobs` with a `description` over a kept picture (`linkBlobContent`'s update branch) sets the description, and the album record keeps the old caption. This is older than the row, and the fence does not look for it.
- `caption-chokepoint.test.ts` cannot see `docMountFileLinks.update(id, patch)` with the description inside a variable, nor a call on an aliased repository.

### S9.P6, 2026-12-31

L176 had a failing test first, on a real instance and through the start-up phases. So did a file in a database store that the scan mended: without the listener in `watcher.ts` its chunks got no job. That a folder's new file is queued at a start held on `main` and is kept as a guard.

- `requeueUnembeddedChunks({ act })` counts the missing vectors store by store and has the embedding scheduler queue them. It has three callers: the phase `requeue-unembedded-chunks`, the scans after a restore, and step 16 of the daily maintenance, which runs in the server. The phase is behind the start and waits for both scans, the upload-text pass and the dimension reconcile. With `act: false` it only plans.
- **Which chunks get a job is decided in one place**, `settleChunks` in `embedding-scheduler.ts`, for this pass and for a write to a store alike. So a write no longer queues a chunk again that failed for good.
- **"Already queued" is a row in `background_jobs`** in any unfinished status, one that waits for its retry or is paused included. The status row does not say it: it stays PENDING when its job is lost, and such a chunk is queued.
- **Repeats are limited while the provider accepts nothing.** A pass queues every chunk that has no failure on its status row, and of the chunks that failed for a passing reason it tries 25 again (`RETRIES_PER_PASS`), over all stores together and less the ones that still have a job in hand. The oldest failures go first; one that fails again is then the newest, so none is starved. Once the profile has embedded anything, of any kind, after a chunk failed, that chunk is queued with the rest. A write to the store and **Scan** ask for all of the store's chunks, as before.
- **Worst case, 10,000 failing chunks.** While the provider accepts nothing: 30,000 calls when the chunks are first tried, then 75 for each start and 75 a day (25 chunks, three attempts). The limit holds only for as long: one accepted text of any kind after the failures frees them all, so on an instance that works otherwise, chunks refused in words that `embeddingFailureKind` does not know are all tried again at each start and each day, 30,000 calls each time.
- **A failed read queues nothing.** The files' policies, the failures, the chunks and the profile are read strictly. The pass names the store in `unread`; a write's pass rejects. Queueing follows a change that is made already, so none of its callers reports the change as failed: **Scan** answers with a `warning`, and closing the other names of a file that is deleted or moved, reading a moved file, a deconversion and the documents a job wrote go on (`vectors-not-queued.integration.test.ts`).
- **A write raises a waiting job to its lane** (#1010), in the batch door (`enqueueEmbeddingGenerateMany`) as in the single one.
- `embeddingFailureKind` knows more words for a text that is too long (`TOO_LONG`), unless the message speaks of a rate, a quota or a 429. The render reconcile takes its candidates for a re-render from the same judge, so it still splits such a chunk.
- The server queues in batches of 500, and `findAbsorbers` takes a list of values, so that a batch reads only its own jobs.
- `scanAllMountPoints` queues nothing any more.

Departures:

- The `mismatched-dim` reindex, which the dimension reconcile and **Re-embed Mismatched** ask for, leaves out a document chunk that has no vector. It queued them all, so each start in an outage went round the limit. The full reindex still takes everything.
- A lock or a shutdown ends the pass at the store it is at.
- With the API key missing the jobs are written as held, as for every other embedding job, and saving the key releases them. Only with no default profile, or a Built-in one that is not fitted, is nothing queued.

With 50,000 chunks in 5 stores, 10,000 of them without a vector: 0.5 s for the pass, 20 batches, the event loop held for 66 ms at most. A pass with nothing to do took 0.2 s. One count is one statement, so its time grows with the largest store.

Left:

- The vectors of folder stores wait at a start until every folder has been scanned. A folder that never answers holds the phase, and the daily pass takes over.
- **One success frees every chunk that was tried before.** With 60 chunks that are refused each time and one memory embedded between two passes, each of five passes made 180 calls. A bound needs a count of attempts for each chunk, which is a migration. (#1493)
- A chunk whose job ended DEAD and left no failed status row counts as never tried, and is queued by every pass. (#1493)
- The count of chunks without a vector visits every chunk row of the store (121 ms for 200,000 rows). No index covers a missing vector; a partial one is a migration. (#1497)
- `quilltap maintenance run` counts the conversation chunks that a re-render would split by its own two wordings, so it misses the new ones. The number is for information only. (#1494)
- A pass that an instance lock cuts short is not taken up at the unlock; its remaining stores wait for the next pass (#1495).
- **Re-embed Mismatched** pressed twice queues two jobs for one wrong-width vector, as before this row (#1496).
- Five more wordings of a text that is too long are still judged as passing (#1494). `help/mount-points.md` says **Re-chunk** re-embeds every document (#1498).
- Added at the landing by the coordinator, after the third reading: the pattern for "input … is too long" takes a few words between the two again (three real wordings had been lost), the recount and the queueing in the upload-text pass each have their own catch, and the phase's comment says what the reindex now does.

### S9.P30, 2026-12-31

Landed 2026-12-31. Private findings: see .claude/plans/.

### S9.P31, 2026-12-31

#1499 had a failing test first, through the route on a real instance: a sync in each direction, a preview in each direction, a sync into a folder that is not there, and a store switched off, converted or deleted while the sync is planned. A preview wrote nothing before this row either; it answered with a plan, and is now refused.

- `assertSyncable` asks `guardStoreWrite` with the new verb `sync` (flag `canWrite`), so that the refusals of the sync and of the other writers are one list. It keeps what the guard does not say: the store is database-backed, no scan is running, and the vault is not an archived character's.
- The error is still a `SyncRefusedError`, with the guard's sentence. A switched-off store has the code `STORE_DISABLED` and answers 409; a conversion keeps `CONVERSION_IN_PROGRESS`, with the guard's words in place of the sync's own.
- The route is the only caller of the engine, and `quilltap stores sync` posts to it. No job, schedule, start-up phase or watcher syncs.
- **The store is asked twice**: when the sync starts, and with its row read again when the plan is made, just before the first change. A store that was deleted by then is a 404.
- **A sync that has already begun finishes.** A first version of this row asked before each change and stopped the run. The stop could fall between the two halves of one change, and the next run then lost text: a new file's older description, or the edit of one name of a linked file. `switched-off-store.integration.test.ts` runs both cases with the store switched off after each change.
- `store-write-guard-chokepoint.test.ts` holds both calls, that no change is applied outside `applyPlan`, and that the guard is not asked inside it.

Departures:

- A refusal is 409, as the sync's other refusals and the guard's own are, and not the 423 of `lib/domain-error.ts`: the CLI reads a 423 as a held instance lock.
- `docs/developer/API.md` said 409 for a store that is not database-backed and for an archived vault. The route has always answered 400, and the page now says so.

- The folder a sync is given is made before the plan, as before. When it was missing and the store is switched off while the plan is made, an empty folder is left.

Left in the sync:

- **Two holes in the planner**, older than this row. A crash or a failed action in the middle of a run can still reach them. (1) A file on disk with an older description is new to the store: the file is stored and its description is not. The next run has no record, so it compares clocks; the store's empty description, which nobody set, has the time of the file, wins, and removes the description on disk (`planDescription`). (2) Two names in the store are one linked file, and one of the two files on disk was edited: the store takes the edit, and the file under the other name is not written. If that one has the newer time and there is no record, the next run takes its old text for the newer, and all four copies get the old text. (#1508)
- **A store that is switched off, converted or deleted during a run is not noticed by that run**, because stopping between the halves of one change loses text. The lease (S9.P7 to S9.P9) is what can make a conversion wait.

Left, writers that change a store while it is switched off. None is touched by this row. The owner ruled on 2026-12-31 that a switched-off store takes none of these either, Quilltap's own records included; a later row does it.

- **A hard link into a switched-off store** (`fanOutGroupFileId` and its callers `linkDocumentContent` and `linkBlobContent`, `doc-mount-file-links.repository.ts`): a new text for a file in one database store is also given to its other names in stores that are switched off. Seen with a sync; every other writer of a database store goes through the same two functions. Folder stores refuse this since S8.P12 (`guardOtherNames`).
- The operator's own **Scan** (`scanStore`, `store-admin.ts`) and **Re-chunk** (`reindexLinks`, `reindex.ts`) do not ask about `enabled`. They write the index of the store, not its files. The scan at a start skips such a store.
- The doors of `database-store.ts` let a switched-off store through on purpose, for Quilltap's own records. Through them, edits that a person or a character makes get in as well: scenarios (`lib/scenarios/location.ts`), image styles and depiction guidelines (`writeStoreFile`, `lib/image-gen/aesthetic.ts`), subprompts, wardrobe and inventory items and their folders (`lib/characters/vault/items.ts`, `item-folder-ops.ts`), the fields of characters, projects and groups, mail (`lib/post-office/mailbox.ts`), General's `state.json` (`general-state.ts`: the settings page, the state tool, the side effects of custom tools), `Wardrobe/instructions.md` (`wardrobe-instructions.ts`), and the optimizer's file in `Suggestions/` (`character-optimizer.service.ts`).
- Records copied into vaults through the same doors: chat summaries (`conversation-summary-vault-bridge.ts`) and Commonplace digests (`commonplace-digest-vault-bridge.ts`), and the Commonplace files a restore readdresses (`restore.ts`).
- Writers that pass `allowDisabled` and that a character's tool or an autonomous room can reach: the Lantern store (`generate_image`, the story-background job), avatar history, pictures of wardrobe items, and the writers of a vault's folders. The others that pass it are listed in `MAY_WRITE_WHEN_DISABLED` in the gate.
- Tags and subjects of a file (`docMountLinkMeta.addTag`, `addSubjects`), and `refileOnly` in `replace-stored-file.ts`.
- The start-up passes `sync-conversation-summary-titles.ts`, `move-shared-wardrobe-to-general.ts` and `settle-legacy-file-references.ts`.
- `writeCaption` leaves the guard to its caller, and these do not ask: the attach route (`chats/[id]/files`), and `importCaption`. `auto-describe-attachment.ts`, which a character's `describe_image` reaches too, writes the description on every link without one to the same bytes, in any store.
- `deleteWardrobeItemImageLink` (`wardrobe-image-bridge.ts`) and the archive's prune (`archive-service.ts`) delete links without asking, during a conversion too. `writeCharacterAvatarToVault` replaces the main portrait the same way.

Added at the landing by the coordinator (2026-12-31): the writers that do not ask the guard are #1507, which row S9.P32 closes; the fence also refuses a helper of the sync's own inside `applyPlan`; the short sentence in the help, the CHANGELOG and the CLI's README reads "a sync that has begun to change files finishes", since one switched off while its plan is made is refused. Not decided: whether a dry run of a store that is switched off, and a sync towards the disk that only reads it, should be allowed; both are refused.

### S9.P32, 2026-12-31

#1507 had a failing test first for each writer, on a real instance: `switched-off-store-writers.integration.test.ts` (28 writers above the doors, each with its store switched off, being converted, and on), `switched-off-store-own-work.integration.test.ts` (the job child and its replay, background work, a start-up pass, imports) and `switched-off-store-routes.integration.test.ts` (what a person is told), and `switched-off-store-all-or-nothing.integration.test.ts` (saves of several files, and what is owed). On the code before this row 64 of the 86 cases of the first three failed. Of the rest most are the `converting` cases of writers that already refused a conversion; the others hold what must go on: reads, a save of the same bytes, an import that makes its own store.

What landed:

- **One strength.** `allowDisabled` and `allowDisabledStore` are gone. A store that is switched off refuses every writer that asks the guard, and the doors of `database-store.ts`, `ensureFolderPath` and `writeCaption` now ask it themselves. The refusal is a `StoreShutError` (a `FileOpError('CONFLICT')`), whose `forCharacter` names no store.
- **Four reasons for a write all the same**, each entered once around the work with `writingThrough` (`lib/mount-index/write-through.ts`), and never into a store that is being converted: a restore, an import into a store that it makes, a migration, and a sync that has begun (S9.P31). A conversion and the delete of a store write beneath the doors, as before.
- **The hard-link fan-out** (`fanOutGroupFileId`) refuses a write that would change the bytes of another name in a database-backed store that takes no write, inside the write and before anything changes. A name there that holds the bytes already is left as it is, its dates and its search text too.
- **Nothing half written.** The first write of a save is the one to the store, or is asked about ahead: `writableMountPointId(rewriting)` of the four item locations asks (an item and its picture, a move between tiers, a delete that first detaches others), a store-backed record writes its store before its row, an archive asks before its bundle is made, and the keep action of the picture dialog asks for all its pictures before the first.
- **No picture is paid for that could not be kept**: `generate_image`, the Generate Image dialog, story backgrounds, portraits and their preview, and item pictures ask before a provider is called.
- **The job child** asks when the tool runs, `characters.update`, `projects.update` and `groups.update` included, which the child only hands over. The parent asks again in the replay (`host/shut-stores.ts`). A write that is refused only there is left out, the rest of the batch stands, and the Librarian tells the room when a document's change had been announced (reason `shut`).
- **Every file of a save is asked about before the first is written** (`guardDocumentWrites`, `database-store.ts`), because any of them can be a hard link into another store that takes no write. The fields of a character, a project and a group, the items of a folder, a prompt or a scenario that takes the default from another, an item and its picture, and an archetype deleted with its instances go through it. The delete of an item, and its move to another tier, write the outfits and kits that name it, so `assertDeletable` of the four item locations asks for those before a chat's references are cleared or a copy is carried. The job child asks the same with `assertUpdatable`, and the replay asks once more, so a save that is refused there is refused whole too.
- **The copy of a chat's summary that was to go from a vault that is off is owed** (`summary_removals_owed_v1`, `lib/file-storage/summary-removals-owed.ts`), by its file, so that a summary written since stays, and removed when a store is switched on or at the next start (phase `settle-summary-removals`). Only the list is a reason to remove one: a summary of a chat that was never here stays.
- **A description is not paid for when no copy of the picture could keep it**: `describe_image` says that the picture is in a place that cannot be changed.
- **A built-in store that is off is adopted as it is** when its pointer was lost: the pointer is written, and its missing folders are left.
- **An import warns of each store it brings in switched off**, new or in the place of one here.
- `pathTakenErrorResponse` is now `storeWriteErrorResponse`, and answers a store that takes no write too.

Every writer now. "Person" is a 409 with the guard's sentence (Document Mode 423); "character" is a refusal the model can read, without the store's name.

| Writer | Asked at | Off or converting |
|---|---|---|
| Files, folders, document core, `doc_*`, blobs, unlink | the doors, as before | refused |
| Fields, prompts, scenarios and subprompts of a character | `writeDatabaseDocument` and its siblings | person refused; the row is not written either |
| Fields and state of a project or a group | the same | person and character refused |
| General's state, scenarios, image style, depiction guidelines, dressing instructions, `Suggestions/` | the same | person and character refused |
| Items of the wardrobe, the Inventory, the Atlas, disguises, and their folders | the same, and `writableMountPointId()` first | person and character refused |
| Item pictures, their delete, and the transfer of an item | `writableMountPointId()`, `storeMountFile`, `deleteWardrobeItemImageLink` | person refused; the tool's queued picture is skipped |
| Custom tools' changes to state and fact sheets | the same doors | dropped with a warning in the log; not listed among the changes made |
| Mail | `writeDatabaseDocument`, `send_mail` | the sender is told it was not delivered; nothing is written |
| The mark that a letter was announced; letters held for a disguise | `storeTakesWrites` | not announced, or held, until the store is on |
| Uploads, Console attachments, My Photos, a character's album, `keep_image` | `storeMountFile`, `runAlbumSave` | refused |
| Main portrait, avatar history | `writeCharacterAvatarToVault`, `guardCharacterVault` | person refused; the job draws nothing |
| Generated pictures, story backgrounds | `guardLanternStore`, `guardBackdropStore` | person and character refused; the job draws nothing. A backdrop of a chat in a project never goes to the Lantern: the store asked is the one the project's uploads go to, and a project with none is refused before a painter is paid |
| Captions: the caption routes, the attach route, an import | `writeCaption` | person refused; the attach route answers with the description and does not keep it; the import warns |
| `auto-describe-attachment.ts` | `storeTakesWrites` for each link, before the model is asked and again after | that link is passed over, the others are written; with none left, nobody is asked |
| Tags, subjects, `refileOnly` | `guardLinkStore`, `linkStoreTakesWrites` | person refused; a message's own filing of a picture is skipped |
| Chat summary copies in vaults | `storeTakesWrites` | a new copy is skipped; a removal is owed |
| Commonplace files | `storeTakesWrites` | skipped, and owed |
| Start-up passes that write into stores | `storeTakesWrites` | that store is passed over; the pass stays due |
| Archive and wake of a character, the archive's prune | `guardVault` | person refused; a prune cut off this way is run again |
| Scan, Re-chunk | `scanStore`, `reindexLinks` (verb `index`) | person refused; Re-chunk stops at the file where the store goes |
| An import into a store that was here | `storeTakesWrites` for each store | nothing goes in, with a warning |
| An overwriting import | builds beside the store and swaps (`store-builds`) | off: goes ahead, reason kept; converting: refused |
| Restore, migrations, a begun sync | `writingThrough` | off: go ahead, reason kept; converting: refused |
| Conversion, deconversion, delete of a store | beneath the doors | their own claim |

A record that was skipped, once the store is on: the Commonplace files are written at the next start; summary titles, the shared wardrobe and the other start-up passes are finished at the next start; letters are announced at the next turn; a summary is copied when the chat is next summarized. A portrait, a story background, a caption by `auto-describe` and the filing of a picture under its message are **not** made up.

Read-modify-writes that now fail: General's `state.json` (the settings page opens and its Save is a 409; the state tool still fetches), a project's or a group's `properties.json` and `state.json`, a character's `properties.json`, physical description and fact sheet, a wardrobe or Inventory folder, a letter's `alerted` mark, an album record. Reading is untouched, so a chat turn, start-up and the settings pages go on. No writer had to be left as it was for that.

The five questions:

1. *What changes while it runs?* A store switched off between a first look and the write is refused by the door's own question, which is asked with the row read then. In the job child it is the parent's. Between the door's question and its write there is still the length of one write.
2. *What does a failed step leave?* See "Nothing half written". A folder made on the way to a file that is then refused can stay, empty, when the store goes in between.
3. *Who else writes?* Every caller of the doors, in the table. `quilltap stores` goes through the server.
4. *Where else does it run?* The job child, start-up, a restore, an import and a migration each have a test or the scope above. `quilltap db --write` is raw SQL and asks nothing.
5. *Many?* The guard reads one row: 5,000 questions take about 40 ms. An import of 5,000 files took 2.4 s, 2.3 s before; 60 new wardrobe items 2.6 s, 2.5 s before. The question for every file of a folder of 300 wardrobe items takes about 60 ms, and an edit of one of them, which asks it, as long as before (about 0.5 s). The row is not cached.

Departures:

- The bypass is a scope and not a flag, so that no door has an argument for it.
- Asking for every file first leaves a gap: a store switched off between two writes of one save still stops it at the second. The door's own question answers then, and `saveEach` has the message say what was saved (`PartlySavedError`). A move to another tier takes back what had landed when its source will not let the item go. The store lease rows close the gap.
- The repository asks `capabilities.ts` in the fan-out, so three modules have a layer of their own in `architecture/layers.json`.
- What closes a file to characters does not ask, where it can reach a store that is off: `closeOtherNames` (another name of a file on disk) and `closeGroupMembersByText` (another member of a hard-link group) only ever close. `updatePolicyFlags` itself can open a file as well. Its other callers follow a change that a door has asked for (`folder-store-index.ts`, and `reindex-file.ts`, which sets what the new text says, open or closed), or run in a scan, which a store that is off does not have and which only closes. The replay of a job's batch does not ask for it either, because the file on disk has changed by then.

Left:

- A file saved into a folder store just as Convert begins has no content in the converted store (older than this row; the store lease rows).
- The list of owed summary removals does not come with a restore as new data, whose stores have new ids. A copy that such a backup holds in a vault that was off stays.
- A vault that a conversion held when a summary was to go is settled at the next start, or when any store is switched on, not when the conversion ends.
- What the fences do not see: a repository passed on as an argument or a field under another name, a method or a table named by a computed string, an `import()` of a computed path, and whether the guard was asked for the right store and before the write. SQL inside `lib/database/` and the migrations is not looked at.
- Where the store goes off in the middle of work that is not one save, the message speaks of the last step alone: a picture deleted before its item could be saved, a chat's references cleared before a garment's delete. The sweep of a renamed or deleted item's old file is best-effort, as before: refused there, the file stays, with a warning in the log.
- A give made in a background job is one change (`asOneChange`), left out whole when either vault takes no write. Its picture is not part of it: the copy is made at once by the parent, so a give that is left out leaves a copy of the picture with the receiver, and a give that is made leaves the giver's copy behind.
- Moving the last item out of a store that goes off in the middle of the move answers success with the item in both places: nothing else needs writing, so only the sweep is refused, and it only logs.
- Deleting a garment asks for every file the delete will rewrite, which costs one more folder scan and a hard-link lookup for each file left: about a sixth more time on a wardrobe of 400.
- `quilltap db --write` asks nothing.

### S9.P33 (part 1), 2026-12-31

The row is taken in two parts. This one is points 1, 2, 3, 6 and 7. Each had failing tests first, on a real instance: `frozen-store-readers.integration.test.ts` (one case for each reader, frozen and out of sight), `frozen-store-files-and-built-ins.integration.test.ts` (imports, a restore, the built-in stores) and the turned-round `sync/switched-off-store.integration.test.ts`.

What landed:

- **Two doors.** A reader asks `storeMayBeRead` (`capabilities.ts`) or lists with `docMountPoints.findReadable()`; a writer asks the guard of S9.P32. `findEnabled()` is left to the scan, the watcher, the embedding queue and lists of places to save to. `store-read-door.test.ts` fails on the next reader that looks at `enabled`.
- **`resolveProjectStore` takes `for: 'read' | 'write' | 'row'`** in place of `requireEnabled`, and `resolveTieredMountPool` takes `outOfSight: 'drop' | 'keep'` in place of `enabled`.
- **Two kinds of store are switched off and are not frozen**, and stay out of sight of every reader: one that an import is still building, and a folder store that no scan has ever finished. The path of the second may come from an import or a backup, so its folder is read once a person has unfrozen the store and a scan has finished. Both are told by columns that are there (`conversionStatus`, `lastScannedAt`).
- **Every reader of a store's bytes asks the read door.** `resolveFsAbsolute`, `readMountFileBytes`, the source of a copy, a folder's tree, the listing of `Tools/` and the store browser's folder listing refuse a store that is out of sight, and so do the CLI's `read`, `export` and `grep`. An upload that the database holds for a folder store is served to a person's own view (`ownView`), and to no character, model, chat or copy. `store-bytes-door.test.ts` fails on a new place that makes a path from `basePath` or reads a stored blob.
- **A store that is out of sight is not looked at on disk.** Whether a file is closed to characters, where a path leads, which files are gone and where an album is are asked of the store's door first, inside the helpers (`unindexed-file-policy.ts`, `indexed-place.ts`, `album-places.ts`), so no answer differs by what the folder holds. `__tests__/helpers/disk-looks.ts` records every `fs` call under a folder; `stores-out-of-sight` and `frozen-store-readers` run it over the readers, a start of the server and the parts of a chat turn that read files.
- **The one look that stays** is for a change to a file that has other names on disk: a write in place, and the delete or rename of a closed file's Markdown name. The names are looked for in every folder store, those out of sight last and only while names are missing, on the same device. Folders are listed and files compared, nothing is opened, and the refusal names the store and no path. The walk goes through the whole folder; what it found is kept for up to an hour, until the file or a folder changes. There is no cap on the folder's size. A read, a scan and a start do not look there: a closed text whose names were not all found counts as closed.
- **A store that is frozen during its first scan** gets no `lastScannedAt` when the scan ends, and waits like the others.
- **Making a folder store, and unfreezing one, start a scan**, which leaves the mark (`lastScannedAt`) that the folder was looked at.
- **A restore puts a folder store that arrives switched off out of sight** (`lastScannedAt` null) with a warning that names it and its path (§8). A `.qtap` import did so already; `relink-from-backup` writes no store row. A built-in store that is in a folder, as an old version could leave it, waits for a person like the others.
- **A sync that only reads** (`--dry-run`, `--direction to-disk`) passes on a frozen store, and throws if its plan would change the store. The others are refused with the same exit codes.
- **An overwriting import leaves a frozen store alone**, asked at the start and again in the swap's transaction. A file whose copy was frozen does not freeze a store that is here.
- **The built-in stores** refuse to be frozen in `updateStore`, by pointer. An import brings them in unfrozen with a warning; so did a restore until part 2. One found off is left, logged at warn at each start, and marked in the Scriptorium.
- **Frozen** is the word in the app, the help, the refusals, the Almanack and the CLI's tables. The column, the API field and the CLI's JSON keep `enabled`.
- **A frozen store's album can be looked into** from the Photos page and a chat's file picker. Its option carries `frozen`, which the save dialog leaves out.
- Every window reads its lists of stores, albums, tools, places to save to and searches again when the switch changes, through the topic map (`mountPoints`).

Departures:

- A document tool that is refused by a store being converted now gives the character the sentence without the store's name too, as it does for a frozen one.
- A folder store that a person made switched off, or froze before its first scan ended, is also out of sight until it is unfrozen and scanned. It cannot be told from an imported one without a new column, so the words for it do not say where it came from.
- `quilltap stores docker-mounts` binds the folders of frozen stores, since they are read.
- The code `STORE_DISABLED` of a refused sync keeps its name.
- A lost vault is not adopted from a frozen store, because adopting writes to it.

Left:

- Vectors made by an earlier embedding profile stay in a frozen store. Those of another width are left out of a search, as before. Those of the same width are compared although they come from another model, and score wrongly until the store is unfrozen and embedded again.
- A built-in store is known by its pointer, so an imported store that was a built-in one on another instance arrives as an ordinary store.
- `quilltap db --write` asks nothing.

### S9.P33 (part 2), 2026-12-31

Points 4 and 5, and the owner's ruling on a restore (§8). Tests on real stores, failing first: `frozen-store-removals-owed`, `frozen-store-replay-told` and `frozen-store-effects` (integration), and the restore cases of `frozen-store-files-and-built-ins`.

What landed:

- **One list of owed removals, with a kind** (`removals-owed.ts`): a chat's summary copy, a tag's id, a project's id. The key keeps its name, `summary_removals_owed_v1`, and an entry without a kind is a summary, so that an instance and a backup of the first builds are read as they are. `takeIdOffFiles` (`deleted-ids.ts`) is the one door that takes a deleted id off files; `settleOwedRemovals` (`settle-removals.ts`, phase `settle-owed-removals`) is the one settler, at a start and at an unfreeze. It does not wait for the scan that an unfreeze starts: the ids are in the index, and no scan reads them.
- **Only what is still gone is removed** (#1527). A summary's entry says whether its chat was deleted (`gone`) or only its summary withdrawn, because a withdrawn copy has to go although the chat is there.
- **No reader hands out the id of a thing that is gone**: the image routes, the list of library files with its tag filter, the export, the chat gallery and the research pictures leave owed ids out (`withoutGone`). The others look up what an id names, or ask only for ids that are there: tag counts, a project's file list and counts, backgrounds, a chat's files, the clean-up of Console uploads.
- **One door for what a replay leaves out**: `UndoneWork` (`host/undone-work.ts`). It goes by a mark that every write of a tool carries (`asToolCall`, `lib/process/tool-call.ts`), so it covers every tool. An item that was never written leaves the carried and worn lists (#1529), and the chat gets one note for each kind of thing and audience, in the transaction of the batch. `tool-call-door.test.ts` fails on a handler called past the mark, and `frozen-store-replay-told` on a store write that is left out untold.
- **A custom tool's refused effect** is named in the text the model reads, in Pascal's line and in the trace. The other effects and the roll stand.
- **A picture that a job could not keep** is told to the operator alone, once a day for each picture.
- **A `409` for a store that takes no write carries `storeShut`**, and the Workbench and the theme editor's drafts show its sentence in place of "changed elsewhere".
- **A restore brings a built-in store back frozen** when the backup had it so.

What the chat reads when a write of a tool is left out at the replay:

| Tools | Note by | Says | To |
|---|---|---|---|
| `send_mail`, a disguise's letters too | Suparṇā | the letter to the addressee was not delivered | whoever had sent it |
| `wardrobe_*` | Aurora | the garment was not made, or its change not saved; no other garment that the save wrote again is named | the caller; the room when it was made and put on |
| `inventory_*` | Pascal | the object was not made, or its change not saved | the caller; the room when it was carried |
| `inventory_give` | Pascal | the object is still with its giver | the room |
| `state` | Prospero | the change to the saved state was not made | the caller |
| `run_custom` | Pascal | a change the tool was to make was not made; an object that the room had read was taken up is named | whoever had read the roll; the room for that object |
| `doc_*`, `edit_custom_tool` | the Librarian | her note for each document, or one for what has none | the room |
| Any other | Prospero | something that was to be stored was not | the caller |

`keep_image` is in no batch: the parent saves the picture while the tool runs, or refuses it to the tool. A document that is closed to characters gets no note in the room: the operator alone reads which file it was, and the caller that its change was not saved.

Scenarios, disguises and Atlas entries have no tool that changes them; a character does so with the document tools, or through the app, which refuses at once.

What the other work under a freeze comes to: a letter already in a frozen vault is announced after the unfreeze (made up). Commonplace files are owed. A summary's copy is made with the chat's next summary. A picture drawn by a job is refused and the operator told; it is not drawn later (#1512 leaves that out). A picture that is not filed under its message is lost to nobody: the message names it.

Departures:

- The brief named one surface of the web app, the Workbench. The theme drafts made the same mistake and are changed with it. (The Console's **Save output** card did not: its route answers a 423.)
- A tag's or project's delete no longer fails when one store's files cannot be changed: that store owes the removal. The answer names the stores that do, each with why (`owedBy`), and the two pages say so.
- `takeIdOffFiles` runs before the delete and again after it (`deleteWithItsId`), so that a settle in between cannot lose the debt.
- Whether an item exists is asked first of the stores that the left-out writes were for, and for garments by the wardrobe's own reader; then every store is searched for a file that says the id. Only a garment can have an id that its file does not say. An object, an Atlas entry and a disguise without a UUID in the file are no items; scenarios and system prompts have ids of the same kind as garments, and no carried or worn list names them.

Left:

- The owed list does not come with a restore as new data, whose stores have new ids. The mark of a deleted tag or project can stay there on the files of a store that was frozen.
- A store that a conversion held is settled at the next start or unfreeze, not when the conversion ends.
- The Librarian's own note is posted just after the batch commits, as before; a crash between the two loses it.
- A custom tool's effect that fails for another reason than a store that takes no write is only logged.
- An item that could not be looked for, because a store could not be read, stays carried or worn though it may never have been made. Nothing looks again; the note says only that something was not saved.
- `quilltap db --write` asks nothing.

2027-01-02 — S9.P34: A private fix landed (private findings: see .claude/plans/).
