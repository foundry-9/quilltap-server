# Refactor 5.1 — Gates and tests for the new foundation (S17)

**Status:** In progress since 2026-12-28 (§9 says what has landed); written against HEAD abc30168f (5.1.0-dev.0). Spec S17 of the 5.1 backend refactor: the [index](refactor-5-1.md) lists the set, called S1 to S17 here, and the [runbook](refactor-5-1-runbook.md) gives the order. It makes the gates see what they claim to see, gives tests one honest stand-in for the repositories, clears the layering baseline, and ties each kept rule to a gate.

Line numbers drift. Sites are named by file and symbol.

## 1. The problem

The gates that name a thing hold: a file, a function, a table. The rules that name a behavior are mostly sentences: read strictly, write only your field, do not read back in the job child. Those are the rules the filed bugs broke. There are four causes.

**Some gates cannot see the code they check.** Four of them remove comments with their own regular expression. It takes a `/*` inside a string (`'Tools/*.tool.json'`) or inside a `//` comment for the start of a block, and blanks real code up to the next `*/`. The shared `stripComments` in `__tests__/helpers/source-tree.ts` does not.

**Many gates list the files that behave.** A new file that misbehaves is not on the list, so nothing looks at it.

**A repository mock may fail in ways the real one cannot.** Nothing ties a mock to the class it stands for. A suite can stub a method that no longer exists, or reject a read that really answers empty, and pass.

**Upward imports push code away from its door.** `lib/memory` may not import the right helper from `lib/services`, so it keeps a copy or a debt.

### Measures

Counted on HEAD on 2026-12-28. "Script" means a throwaway script outside the repository that uses the TypeScript parser or the tree's own test helpers.

| Finding | Count | How counted |
|---|---|---|
| Test files that read source through the shared walkers | 133 | search for imports of `source-tree`, `import-graph`, `web-gate`, `web-source-gates`, `layer-map`, `module-state` |
| Fences that run `git grep` instead, on unstripped text | 4 | `atlas/chokepoints`, `disguises/chokepoints`, `chat/name-roster-chokepoint`, `utils/client-uuid` |
| Test files with a private comment stripper | 16 | search for the block-comment expression |
| Lines of `lib/` that stripper blanks | 990 non-blank, 988 of them in 11 files | script: the private stripper against `stripComments`, line by line |
| Source-reading gates with an allowlist and no sign of a stale-entry check | 23 | pattern triage |
| Source-reading gates with no sign of a planted case | 60 of 132 | pattern triage |
| Modules the job child can load | 1,415 of 2,750 in `lib` and `server` | import graph from `child-entry.ts`, static and lazy, type-only imports left out |
| Branches on a repository write's return in those modules | 27, none in the two folders the gate scans | the gate's own detector, run over the 1,415 |
| Writes returned out of a callback, which the detector cannot follow | 13, two of them deciding a branch | script |
| Test files that replace the repository factory by hand | 489 of 2,597 | script (`jest.mock` or `jest.doMock` of the factory) |
| Calls that hand over a mock container through a cast | 618 in 257 files | script (`as` on the argument of a `getRepositories` mock) |
| Stubs of a method the repository does not have | 28 in 23 files, 15 names | script: object literals against the live container |
| Mocked reads made to reject | 45 in 28 files | script, reads as `classifyRepositoryMethod` names them |
| Layering debts | 216 upward imports to 120 targets, 4 static cycles, 16 lazy dodges | `architecture/baseline.json` |
| Imports from `migrations/` into `lib/`, outside the map | 191, of which 66 reach the domain or orchestration layer | import graph |
| Sections of the ten backend rules files that name a test, a lint rule or a `--check` | 61 of 112 | search by `##` section |

### Filed issues this explains

- #416: a tool branched on what a buffered write returned. The gate made for it covers two folders.
- #424: every listed writer had accepted a write the interface had greyed out. The gate made for it is a list, and three writers were later found off it (S8.P9 fixes those).
- #1151, #1152 and #1155: a delete that closes no open document, a move the documents did not follow, and a second delete hidden behind the first. The gate still counts instead of pairing.
- #921 and #1059: a failed read answered as empty. Tests existed, with a mock that threw where the real repository does not.

## 2. Goal

- One way to strip comments, and one helper that builds a fence. A planted case and a stale check come with it and cannot be forgotten.
- A test over the gates themselves.
- Fences that search the tree and list the exceptions, each with a reason.
- One typed `fakeRepositories`. A stub that does not exist does not compile, an unstubbed call throws, and a failed read fails as the real one does.
- A real database that is cheap to start, for code that reads, decides and writes.
- A fence for the job child drawn from what the child can load.
- `migrations/` and all of `server/` in the layer map.
- `architecture/baseline.json` empty, and the ratchet turned into a ban.
- Every section of the backend rules files says what holds it, or says that it is guidance.

## 3. Non-goals

- The gates of the new doors. Each spec writes its own. This spec gives them the helper and checks the result.
- Making reads throw, `readOr`, and the ratchet on fallbacks: S1.
- The transaction door, the table layer and run-time DDL: S3.
- Job definitions, status sets and what the child refuses to import or write: S4. The `job-status-sets.test.ts` of S4.P5 is the gate on hand-written status lists. This spec adds nothing beside it.
- Thin routes and the error map: S5.
- The guard on store writes. S8.P9 adds the three album writers and a search for callers of `linkBlobContent`. S9.P7 to S9.P9 replace the list with the store lease.
- Yielding loops over many rows: S13. Gates that read the CLI's own code: S16.
- `web/` specs, the end-to-end tests, and the theme and CSS checks.
- The move of the path fold, the path cleaner and `FileOpError`: S8.P13, to `lib/paths/`.
- The makers in `sqlite-fault.ts` for S1's own error classes: S1.P9. P11 here writes the file.
- Converting every suite that mocks a repository. §5.5 says which are converted. The rest stay under a ratchet.
- An order among domain directories. The cycle lists hold those.
- Editing what a shipped migration does. P22 changes import paths only.

## 4. Known state

**Checked on HEAD:**

- No live violation is hidden behind the four blinded gates today. The first audit reader checked this; it was not repeated.
- Three production files import `getRepositories` from `@/lib/database/repositories`: `lib/startup/seed-initial-data.ts` and the two routes under `server/routes/v1/settings/text-replacements/`. That container has no dry scope and no job-child proxy. All three run in the server process, so nothing is wrong today.
- `restore.ts` imports only an error class from the same index. `child-repositories-proxy.ts` wraps the raw container, as it must. `doc-mount-points.repository.ts` loads the index lazily.
- Pairing each delete with its own closing, call by call, finds no unpaired delete in `lib/` or `server/` beyond the test's exemptions (script). So P2 needs no production change.
- `utility-chokepoints.test.ts` already has the right shape: a table of doors with homes, allowed files, a baseline, lines it must catch and lines it must pass.
- `createRepositories()` runs under Jest's mocks. `method-classification-guard.test.ts` already walks the live objects.
- `jest.setup.ts` makes `rawQuery` answer `[]` for every suite. A suite that forgets a read sees "nothing there" and passes.
- Moving files out of the way, with no redesign, takes the baseline from 216 to 74. This was simulated on the import graph by giving 100 files a lower layer. The steps are in §5.7.
- Putting `migrations/` in the domain layer and the ten unassigned `server/*.ts` files in the api layer adds five upward edges, no static cycle and no lazy dodge (script).

### Items

All are traced, not run.

| Id | Severity | Title | Site | Phase |
|---|---|---|---|---|
| L301 (#1190) | medium | Four of the tests that guard shared rules cannot see about 1,000 lines of the code they check | `delete-path-chokepoint.test.ts`, `containment-chokepoint.test.ts`, `store-ref-chokepoint.test.ts`: `code`; `deletes-close-open-documents.test.ts`: `codeOf` | S17.P1 |
| L302 (#1356) | low | The test that deletes close open documents compares counts, not pairs | `deletes-close-open-documents.test.ts`: `closesEach`, `watchesEach`, `followsEach` | S17.P2 |
| L303 (#1230) | low | The test on using a job write's return value misses wrapped writes and all code outside two folders | `job-write-return-chokepoint.test.ts`: `ROOTS`, `writeCallName` | S17.P3 |
| L304 (#1430) | low | Nothing refuses direct use of the raw repository container outside the factory | `repository-locator.test.ts` | S17.P4 |
| L313 (#1248) | low | A theme value with a comment marker inside a quoted string is shown with that part missing | `lib/themes/snapshot/var-substitute.ts`: `normaliseValue` | S17.P36 |

### Further candidates, unverified

| Candidate | Site | Where it is settled |
|---|---|---|
| Two periodic tasks keep their own timer instead of `createIntervalScheduler` | `lib/background-jobs/host/job-dispatcher.ts`, `lib/backup/temporary-storage.ts` | P9 judges each |
| About 35 tests assert a recovery from a throw the repository swallows. Six were read | `help-doc-sync`, `chat-informs-roundtrip`, `provider-routing`, `understudy` and others | S1.P24 to S1.P27, then P13 to P19 |
| Five of the 27 branches on a write's return were never read | see §5.4 | P3 reads all 27 |
| About 18 tool and handler tests make an update or delete answer a value the child never gets | suites under `lib/tools`, `lib/background-jobs/handlers` | P13, P18 |
| A shipped migration that imports live domain code changes meaning when that code changes | 30 files in `migrations/scripts/` | P22 fences it |

## 5. Design

### 5.1 One stripper, one fence

`__tests__/helpers/source-tree.ts` gains `stripCssComments(text)`, for the three style tests that read CSS. It respects quoted strings and keeps line breaks. Every other private stripper becomes `stripComments`.

`__tests__/helpers/fence.ts` (new) takes over the block type and runner of `utility-chokepoints.test.ts`:

```ts
export interface FenceFile { rel: string; text: string; code: string; ast(): ts.SourceFile }  // `code` has no comments
export interface Hit { line: number; text: string; within?: string }                            // the enclosing function

export interface Fence {
  name: string
  /** What to write instead, for the failure message. */
  door: string
  roots: readonly string[]
  exclude?: readonly (string | RegExp)[]
  /** Files that must be in the scan, so that a wrong root cannot pass. */
  sees: readonly string[]
  find: RegExp | readonly RegExp[] | ((file: FenceFile) => Hit[])
  /** `file` or `file#function` to the reason it may match. Each must still match. */
  allowed?: Readonly<Record<string, string>>
  /** Known debts per file. Only shrinks. */
  baseline?: Readonly<Record<string, number>>
  /** Source the fence must catch, and source it must let through. */
  catches: readonly [string, ...string[]]
  passes: readonly [string, ...string[]]
}
export function defineFence(fence: Fence): void
```

- `defineFence` registers the Jest cases: the scan sees its files, nothing is added or grown, no baseline line or allowed entry is stale, every reason has at least three words, each `catches` is caught and each `passes` passes.
- `catches` and `passes` are not optional and not empty. A fence with no planted case does not compile.
- Each `catches` sample is also run with a line holding `'Tools/*.tool.json'` before it and the same sample inside a comment. The first must be caught and the second must not.
- A baseline read by one test stays in the test. One that a second reader needs goes in `architecture/`. A graph test (`layering`, `repository-locator`) keeps its own form.

### 5.2 The gate over the gates

`__tests__/unit/architecture/gate-hygiene.test.ts` reads every `*.test.ts` and `*.test.js` outside `web/` and fails on:

1. a comment stripper of its own (P1);
2. a source-reading test that is not a `defineFence`, unless it is on one of two lists: `OTHER_FORM`, each with its reason (graph tests, tests over live objects, registry tests), or `architecture/gate-hygiene.json`, the debts, which only shrink (P5);
3. `git grep` in a test (P5);
4. a stale entry on either list.

"Source-reading" means it imports one of the shared walkers, or reads a file whose path starts with `lib/`, `server/`, `migrations/` or `packages/`, as far as the test spells that path: in a template, a sum or a `join`, through a constant, or from `__dirname` (P38). The file is itself tested with planted test sources.

A gate from another spec that lands before P5 is converted by P5. One that lands later uses the helper.

A live violation that a sharper gate finds is a bug, with an issue of its own (D3). One that touches security gets no issue and no detail in a tracked file: private findings: see `.claude/plans/`.

### 5.3 Fences turned around

| Fence | Today | After |
|---|---|---|
| Path containment | ten listed files must not hand-roll the check | the four patterns, and `startsWith('..')`, over `lib`, `server`, `scripts` and `migrations`. Ten files match today, some of them for reasons that have nothing to do with containment. Each gets a reason, or is moved onto `resolveInside`. The list of importers goes |
| Stored bytes | seven listed routes must use the helper | a hand-written `Content-Type` or `Content-Disposition` header in the route layer. 13 files under `server/routes` match today. Streams, zips and JSON exports built by the server are allowed by function, with a reason. The thumbnail route is already gone from the matches (S5.P6) |
| Store references | ten listed files must use the matcher | the search for hand-rolled matchers stays, over the whole tree and with `scripts` added. The positive list goes. A fence on `docMountPoints.findByName*` outside `lib/mount-index/` joins it. It has no call to catch on HEAD, so it waits for nothing |
| Deletes and moves | per file, counts | per call (P2) |
| Atlas, disguises, name roster, client ids | `git grep` | `defineFence` with the same patterns, comments removed |

A positive list may stay where it states something else: that a named function does a named thing. That is a behavior test, and it goes in the suite of that function.

**Pairing, for deletes and moves (P2).** The test reads the syntax tree. For each call that deletes a stored file, one of these must be true: the call's own arguments carry `watchRemoval`; the call is inside a callback of `deleteClosingDocuments(`; or `beforeDocumentDelete(` or a call of `watchRemoval` in the same function comes before it and is not already taken by another delete. For each move there is a sweep after it in the same function, and one sweep serves one move. Exemptions are by `file#function`. When the acts become the only callers (S10.P15, S10.P16), and the sweeps go by link id (S9.P21), those phases take their names into this test and the lists shrink.

### 5.4 The job child

`__tests__/helpers/child-modules.ts` exports `childModules(): Set<string>`: every file that `child-entry.ts` reaches, static and lazy, as emitted. S4.P18's `job-child-imports.test.ts` uses the same function.

**The write-return fence** (`job-write-return-chokepoint.test.ts`) scans that set. Two changes to its detector:

- A write that is the value of a callback passed to a call makes that call the write. So `const wrote = await withChatInventoryLock(chatId, () => repos.chats.removeEquippedInventoryId(…))` is followed to `if (wrote)`.
- The same through a `return` in that callback, and through one more wrapper around it.

It does not follow a named function in another file. The rules file says so.

The 27 branches found today, and the two in `lib/inventory/equip.ts`, are read one by one. A branch that runs only in the server process goes on the allowed list as `file#function` with the proof: a throw on `isJobChild()`, a host call, or a caller that the child does not load. A branch that can run in the child is changed to decide from a read. `dropCarriedEverywhere` and `dropCarriedByEveryone` count from the read they already make.

After S4.P16 to S4.P26 the child loads about 1,000 modules (997 when its three moved handlers are left out of today's graph; 25 of the 27 branches are still in them). P33 then goes over the list again and adds a second rule: the proxy's read-after-write warning fails a test instead of logging. S4.P20 and S4.P25 remove the overlays behind the known false alarms, so from then on a warning is a fault.

### 5.5 One fake for the repositories

`__tests__/helpers/fake-repositories.ts`:

```ts
type PublicMethods<R> = { [K in keyof R as R[K] extends (...args: never[]) => unknown ? K : never]: R[K] }

export type Stubs = { [K in keyof RepositoryContainer]?: Partial<PublicMethods<RepositoryContainer[K]>> }

export interface FakeRepositories {
  /** What `getRepositories()` answers. Typed as the real container. */
  readonly container: RepositoryContainer
  /** The mocks, typed: `repos.mocks.chats.findById.mockResolvedValue(chat)`. */
  readonly mocks: { [K in keyof RepositoryContainer]: jest.MockedObject<PublicMethods<RepositoryContainer[K]>> }
  /** Make reads fail as the real ones do when the database fails. No method: every read of that repository. */
  failReads<K extends keyof RepositoryContainer>(key: K, ...methods: (keyof PublicMethods<RepositoryContainer[K]>)[]): void
  /** Make one write fail with the driver's error. */
  failWrite<K extends keyof RepositoryContainer>(key: K, method: keyof PublicMethods<RepositoryContainer[K]>, code?: SqliteErrorCode): void
  /** Run `work` with this container behind the real job-child proxy. Answers the buffered writes. */
  inJobChild<T>(work: () => Promise<T>): Promise<{ result: T; writes: ChildWritePayload[] }>
}

export function fakeRepositories(stubs?: Stubs): FakeRepositories
/** Also makes the mocked factory answer it, for `getRepositories` and `getRepositoriesSafe`. */
export function useFakeRepositories(stubs?: Stubs): FakeRepositories
```

- **Typed.** A misspelled or retired method does not compile. The one cast is inside the helper.
- **Loud.** Calling a method that has no stub throws `NotStubbedError('chats.findById')`. It never answers empty.
- **Built from the live container.** Method names come from `createRepositories()`, so a new repository needs no edit here.
- **`failReads` runs the real method.** It takes the real repository object, gives it a connection on which every statement fails with a driver error from `sqlite-fault.ts`, and puts the real collection over that connection. What comes out is whatever the real code gives: `RepositoryReadError` once S1.P24 to S1.P27 have converted that repository, the old fallback before. So the fake needs no second copy of the contract and follows S1 by itself. The failure sits at the connection because S3.P19 to S3.P22 move the repositories from collections onto tables, and S3.P23 deletes the collections. The connection is handed over in one function of the helper. The phase that changes where a repository gets its connection changes that function, and the test that walks every read shows whether it did. It refuses a method that `classifyRepositoryMethod` does not call a read.
- **`sqlite-fault.ts` is written by P11**, as S1 §7 describes it: `sqliteError(code, message?)` and the type `SqliteErrorCode`. S1.P9 then adds makers for its own error classes. `failWrite` uses the same maker.
- **`inJobChild`** needs one small change in `child-repositories-proxy.ts`: the wrapping moves into an exported `wrapForJobChild(real)`, and `getChildRepositoriesProxy()` calls it. Production behavior does not change.

**What must use it.** `architecture/repository-mocks.json` holds four counts per test file, and `__tests__/unit/architecture/repository-mocks.test.ts` fails on a rise, on a fall not recorded, and on a new file with any:

| Key | Counts | Start |
|---|---|---|
| `byHand` | a mock factory for the repository factory, or for `@/lib/database/repositories` | 489 files for the first, 31 for the second |
| `cast` | a container handed over through `as any`, `as never` or `as unknown as` | 618 in 257 files |
| `ghost` | a stub of a method the container does not have | 28, zero at P12 |
| `rejectedRead` | `mockRejectedValue` on a repository read, outside the helper | 45 in 28 files |

Seven phases convert 400 of the 489 files by directory. An eighth converts whatever still uses the two old helpers. The other files stay on the ratchet and are converted when somebody edits them.

### 5.6 Real SQLite, cheap enough to be the default

Code that reads, decides and writes is tested on a real database. A mock cannot show a lost update, a unique index or a rollback.

- **`startRealInstance(prefix, { template: true })`.** The first call in a Jest worker builds one instance at the current schema (`migrations/bootstrap`) and closes it. Every later call copies its files into a new temporary folder and connects. The rows a new instance has are there. `synchronous` is off for these files.
- **Files, not `:memory:`.** The server opens a second, read-only connection to the same database, and so does the job child. Two connections cannot share a plain `:memory:` database, and `readonly-query-client.ts` refuses one. A test of the table layer alone (S3.P10) may stay in memory, since it opens one handle.
- **`__tests__/helpers/real-instance-mocks.ts`.** The block that 56 suites now copy: the real driver, the real manager and factory, the stubbed timers and lock. A suite imports it first. `jest.setup.ts` shows that a mock set from another module holds for the whole test file. If that turns out not to hold for a module already loaded, the import order is checked by the helper, which throws and says so.
- **`breakTable(name)` and `closeDatabase(name)`** on the instance make a read fail in the real way.
- **`job-replay.ts`** is written by S2.P2 on this template. If it is there before P10, P10 moves it. This spec owns it afterwards. It runs a handler in a job scope, lets the test act as the person, and applies the batch with the real applier.

**Which one to use** goes in the testing guide:

| The code | Test it with |
|---|---|
| reads, decides, writes; or deletes; or replaces; or opens a unit of work | a real instance |
| runs in the job child and writes | `job-replay.ts`, or `inJobChild` for one call |
| calls a model or a provider and reads one or two rows | `fakeRepositories` |
| pure | neither |

### 5.7 Clearing the baseline

**A file that leaves its directory alone gets a path rule. Files that belong together move to a directory of their own.** `layers.json` already has path rules for single files. A rule costs no import edit, which matters for a file like `lib/tools/effect-types.ts` with 99 importers. Two checks in `layering.test.ts` keep this honest: a path rule for one file carries a reason, and it fails when that file imports anything above the layer it names.

`lib/store-rules/` does not take `store-path-fold`, `relative-path` or `file-op-error`: S8.P13 moves those three to `lib/paths/`.

The counts below are from the simulation on HEAD. Specs that land first will have removed some edges. Each phase starts by measuring again. The table is in the order of the simulation, not of the phases.

| Step | What | Edges after |
|---|---|---|
| Start | | 216 |
| Store rules (S8.P13, P23) | S8.P13's three files in `lib/paths/`, which take two of these edges. Then `lib/store-rules/` (data): `item-folders`, `sanitize-file-name`, `store-names`, `unique-mount-point-name`, `path-utils`, `text-file-types`, `stored-blob-path`, the two store-naming modules, `mount-chunk-cache`, `orphan-store-reaper`, `reconcile-store-names`, the `folders.ts` of disguises, atlas, inventory and wardrobe, `markdown/diagrams`, `doc-edit/document-policy` and `doc-edit/markdown-parser` | 197 |
| Constants and codecs (P23) | data, by path rule or beside the schemas: `float32-conversion`, `physical-description-limits`, `birthday`, `kind`, `pronoun-presets`, `archive-guard`, `effect-types`, `reinforcement-footnotes`, `reinforced-importance`, `outfit-hash`, `wardrobe-container`, `sampling-params`, `built-in-ids`, `text-matcher`, `message-plan`, `profile-usage`, `profiles/pick`; and from `lib/chat`: `annotations`, `delimiter-affixes`, `roleplay-rendering`, `novel-template`, `chat-activity`; and `job-lanes`, `activity-kinds` | 161 |
| Transcript (P24) | `lib/transcript/` (domain): `speaker-names`, `speaker-name-book`, `established-fact`, `absent-mentions`, `name-mentions`, `name-roster`, `chat-avatar`, `message-attribution`, `core-whisper-trigger`, `turn-transcript`, and the turn-manager's `utils` and `types`. `turn-control.ts` gets a path rule. The green room's `narrator`, `inventory` and `model` go to `lib/inventory/` and `lib/wardrobe/`, which are their only domain readers | 118 |
| Child plumbing (P25) | `host-rpc-client` and `ipc-types` to `lib/process/` (core); `activity-registry`, `interval-scheduler` and the agent-run types to the domain layer | 98 |
| Service leaves (P27) | `scenario-kinds`, `off-scene-kinds`, `refusal`, `api-key.service`, `character-resolver`, `character-field-semantics`, `provider-routing`, `understudy`, the Ariel, Suparṇā and Pascal writers, `llm-logging`, `usage-accounting`, `cost-estimation`, and the two run contexts the last three read | 81 |
| Pascal, transfer readers, key file (P28) | the pure half of `lib/pascal` that the Inventory reads; `ndjson-reader`, the import stream, `dbkey` and its three neighbors | 75 |
| Start-up state (P22), API helpers (P29) | `startup-state`, `startup-stops.types`, `progress`, `prettify` and `instance-lock-conflict` by path rule; `request-origin`, `enrichWithDefaultImage` | about 69 |

The rest needs a small design each.

**The queue (P26).** Eleven domain files import the queue service to ask for a job. `lib/database/job-queue-port.ts` (data):

```ts
export type AskForJob = <T extends BackgroundJobType>(type: T, payload: JobPayloads[T], options?: AskForJobOptions) => Promise<string | null>
export function provideJobQueue(ask: AskForJob): void
export const askForJob: AskForJob   // throws JobQueueNotComposedError before a queue is provided
```

S4's `enqueue` is what is provided, when `queue-service.ts` loads. `AskForJobOptions` is declared in the port. The port has a name of its own because S4.P13 uses `requestJob` for the intent that the child buffers. The start-up phases and `child-entry.ts` load it. S4.P9 writes the payload schemas and the `JobPayloads` type in `lib/schemas/job-payloads.ts`, which is data, and its definitions import them. So the port, which sits below orchestration, can name them. A domain's own `enqueueX` moves to the domain and calls `askForJob`.

**The store hydrators (P30).** Characters, projects, groups and wardrobe items keep part of themselves in store files, so their repositories import `lib/characters`, `lib/projects`, `lib/groups` and `lib/wardrobe`. The cure is the one the locator already uses.

- `lib/database/store-hydrators.ts` (data) declares one interface per kind (`CharacterStore`, `OwnerStore<Project>`, `OwnerStore<Group>`, `WardrobeStore`), each with only the calls its repository makes, and `provideStoreHydrators(all)`.
- `lib/repositories/factory.ts` imports the implementations and provides them where it registers the container's builder today. It becomes a domain file by path rule.
- `lib/auth/single-user.ts` is the one data file that imports the factory as a value. It becomes a domain file in the same way. `reconcile-store-names` uses the locator, and `dry-scope` takes its type from the container's own module.
- Two small rules the repositories ask for go through the same object: whether a provider takes a key, and the built-in prompts.
- `repository-locator.test.ts` already proves that every entry point loads the factory. It covers the hydrators with no change.
- Before they are provided, a call throws `RepositoriesNotComposedError`, as for the container.

**Effects (P31).** Some domain functions post a Staff line or recompile a prompt: the disguise writers, the mail writer, `item-family-images`. The recompiles go with S6.P23, which deletes the stored prompt they refresh. For a Staff line, the function returns what happened, and the caller that already sits in orchestration posts it through S7.P29's and S7.P30's door. Refreshes hang on S6.P13's change events. So most of these edges are gone before P31 starts.

**The ends (P32).** Four static cycles and what is left of the 16 lazy dodges. The model catalog, the pricing fetcher, the output ceiling and the provider registry share one leaf with the catalog's data. `plugin-tool-builder` takes the tool list as an argument. When the baseline is empty the file, `readBaseline` and the ESLint `ignores` go.

**Migrations (P22).** `migrations/**` joins the map in the domain layer, and `server/*.ts` in the api layer. The five orchestration imports go: `legacy-concierge-settings.ts` and `impersonation-voice-legacy.ts` move to `migrations/lib/`, beside S14.P15's `row-repairs/`, since only a migration and the restore read them (a file that S14.P15 or S14.P16 has already moved there stays where it is); `annotations.ts`, `progress.ts` and `instance-lock-conflict.ts` become data by path rule in this phase, with what they stand on: `delimiter-affixes.ts`, `startup-state.ts`, `startup-stops.types.ts` and `prettify.ts`. The two types that `startup-state.ts` takes from the plugin checker and `dbkey.ts` move into `startup-stops.types.ts`. A second gate, `__tests__/unit/architecture/migration-imports.test.ts`, holds a sorted list of today's imports from `migrations/scripts/` into the domain layer (52 imports in 30 files on HEAD, three of which go in this phase; the list is taken again when the phase starts, since other specs add migrations before it). A new migration may import core, data and `migrations/lib/`. It keeps its own copy of any domain rule it needs, because a shipped migration must not change when that rule does.

### 5.8 Doors that have no fence

Two rules in `data-and-jobs.md` have nothing behind them. P9 adds a `defineFence` for each, in `__tests__/unit/architecture/door-fences.test.ts`:

| Rule | Fails on | Start |
|---|---|---|
| A periodic task in the server is a `createIntervalScheduler` | `setInterval(` in `lib` and `server`, `lib/ui` left out | 11 files. Each is allowed with a reason (a heartbeat inside one request, a lock's own beat) or converted |
| Only `process-lifecycle.ts` listens for a stop signal | `process.on` or `once` of `SIGTERM`, `SIGINT` or `SIGHUP` in `lib` and `server` | `dev-supervisor.ts` is allowed: it is another process |

A third fence belongs with them: a find followed by a create in one repository method, where `upsertByKey` should be. On HEAD four methods do it by hand: `conversation-chunks` `upsert`, `embedding-status` `upsertStatus`, `owner-doc-mount-links` `link` and `tags` `findOrCreateByName`. The fence starts with those four. S1.P27 takes `tags` off, S3.P13 `owner-doc-mount-links`, S3.P15 `embedding-status`, and S3.P16 `conversation-chunks`, and then it is a ban.

### 5.9 Rules that say what holds them

Each `##` section of the ten backend rules files (`api-and-security`, `characters`, `concierge-and-images`, `data-and-jobs`, `document-stores`, `item-families`, `memory`, `platform`, `salon-turn`, `tools-and-consoles`) ends with one or both of these lines:

```md
**Held by:** `__tests__/unit/lib/mount-index/index-writer-chokepoint.test.ts`; the type of `RowPatch`.
**Guidance:** say in the log which path was refused. Nothing checks this.
```

`__tests__/unit/architecture/rules-held.test.ts` fails on a section with neither, on a named test file that does not exist, on a named lint rule that `eslint.config.mjs` does not have, and on a `Guidance` line with no text. It starts with a baseline of the sections not yet done, which only shrinks. It cannot tell whether the gate really holds the rule. The reviewer of the phase does that.

### 5.10 What is deleted

- The 16 private strippers.
- `plain-repository-mocks.ts`, which translates a per-user container that was retired in 4.17.
- `__tests__/unit/lib/fixtures/mock-repositories.ts`, which still offers `chatSettings`, `syncInstances` and `deleteByUserId`. Its test data builders are already in `test-factories.ts`.
- The mock blocks copied into suites that use a real instance.
- The lists of compliant files of §5.3.
- `architecture/baseline.json` and its readers.

### 5.11 The five questions

1. **What can change while this runs?** Gates read a still tree. `readSourceFiles` already skips a file that goes between the listing and the read. The ports are set once, at load.
2. **What if a step fails?** A fence that scans nothing fails, through `sees`. A port that was not provided throws and names the fix. `failReads` runs the real code, so a failure in a test is the failure in the server.
3. **Who else writes or reads this?** Every spec adds gates. The helper and the hygiene test are the door they share. ESLint reads the layer map and baseline too, so P32 changes both.
4. **Where else does this run?** The child's fence covers code that also runs in the server. That is why a reason is asked for each function, not each file. The CLI bundles some moved modules. `npm run lint` fails until its generated core is rebuilt.
5. **Zero, two, many, huge, slow?** An empty baseline is a ban and not an empty test. About 137 gates read the tree: `defineFence` keeps one listing per test file, as now. The template keeps a real instance from costing a migration run per suite.

## 6. Phases

A phase that moves files edits tests only in their import and `jest.mock` paths, and in the path lists of gates. Flag `n` here allows that and nothing more. P1 to P12 need nothing from other specs, except that P6 needs S5.P6. P5, P10 and P11 land before S1.P9 and S2.P5, because those specs write many tests. P13 to P19 run once the code they test has stopped moving.

Each phase names its size and risk beside its flags. A Need names the exact phase. Where a phase says "if it has landed", that is not a Need.

### Fixes that need nothing built

**S17.P1 — One comment stripper.** Flags: C (one test file under `packages/quilltap`; nothing published changes). Closes L301. Size small, risk low.
- What: `stripCssComments` in `source-tree.ts`. The 13 private strippers that read code use `stripComments`, and the three that read CSS use the new one. `gate-hygiene.test.ts` with rule 1.
- Needs: nothing.
- Test first: `gate-hygiene.test.ts` fails on HEAD with 16 files. In `delete-path-chokepoint.test.ts`, a sample with `'Tools/*.tool.json'`, then `DELETE FROM doc_mount_chunks`, then a later block comment: the gate misses it on HEAD.
- If a gate then finds a live violation, it is a bug of its own: file it, fix it here if it is small. The rule of §5.2 on private findings applies.
- Docs: `TESTING_GUIDE.md` "Grep-tests"; the gates table in `rules/workflow.md`; CHANGELOG.

**S17.P2 — Each delete closes its own document.** Flags: none. Closes L302. Size small, risk low.
- What: the pairing of §5.3, in `deletes-close-open-documents.test.ts`. Exemptions become `file#function`.
- Needs: P1. S9.P21, S10.P15 and S10.P16 come later and edit the lists.
- Test first, as cases in that file: one delete closed by two calls beside a delete closed by none, in the bare form, through `watchRemoval`, and for a move. All three pass the gate on HEAD.
- Gate: tightened. Docs: `rules/document-stores.md`, CHANGELOG.

**S17.P3 — The write-return gate covers what the child loads.** Flags: none. Closes L303. Size medium, risk low.
- What: `child-modules.ts`, the two detector changes, the allowed list, and the branches that turn out to run in the child. `dropCarriedEverywhere` and `dropCarriedByEveryone` in `lib/inventory/equip.ts` count from their read.
- Needs: nothing. S4.P16 and S4.P17 come later and shorten the list; P33 goes over it again.
- Test first: a planted write returned through a lock's arrow function, and one through a `return` inside it. The detector finds neither on HEAD. The scan over the child's modules lists 27 branches on HEAD.
- For `equip.ts`: a test through the job scope shows `changed: 0` for a chat that is changed. Nothing uses the number today, so this is a check of the gate and not a user-visible fix.
- Docs: `BACKGROUND_JOBS_CHILD.md`, `rules/data-and-jobs.md`, CHANGELOG.

**S17.P4 — One way to the container.** Flags: none. Closes L304. Size small, risk low.
- What: the two text-replacement routes and `seed-initial-data.ts` import the factory. `restore.ts` imports the error class from its own file: an import line only, and no step of the restore moves. The suites that mock the index for those three mock the factory.
- Needs: nothing.
- Test first: a case in `repository-locator.test.ts`: the only value imports of `lib/database/repositories/index.ts` are the factory, the child proxy, and the lazy one in `doc-mount-points.repository.ts`. On HEAD it names four files.
- Gate: that case, with a stale check. Docs: `rules/data-and-jobs.md` "Repositories", CHANGELOG.

### The gates

**S17.P5 — One helper for a fence, and the gate over the gates.** Flags: none. Closes nothing. Size medium, risk low.
- What: `fence.ts`; `utility-chokepoints.test.ts` runs on it with its table unchanged; the four `git grep` fences move onto it; `gate-hygiene.test.ts` rules 2 to 4 and `architecture/gate-hygiene.json`. Gates that other 5.1 rows have landed by then are converted.
- Needs: P1.
- Tests: `__tests__/unit/helpers/fence.test.ts`: a fence with a wrong root, a stale allowance, a grown count, a comment-only match and a sample it cannot catch each fail with a clear message.
- Docs: `TESTING_GUIDE.md` "Grep-tests" is rewritten around the helper; `rules/workflow.md`.

**S17.P6 — Lists of compliant files become searches.** Flags: none. Closes nothing. Size medium, risk low.
- What: §5.3: containment, stored bytes, store references. A site found that way that breaks the rule is fixed, or filed, by the rule of §5.2.
- Needs: P5, S5.P6 (the thumbnail route goes through `serveStoredBytes`).
- Gate: the three, inverted. Docs: `rules/api-and-security.md`, `rules/document-stores.md`.

**S17.P7 — Stale allowances, first half.** Flags: none. Closes nothing. Size medium, risk low.
- What: gates with an allowlist and no stale check, moved onto `defineFence`: those under `__tests__/unit/lib/` in `api`, `atlas`, `characters`, `chat`, `disguises`, `history` and `wardrobe`. Entries that no longer match are deleted.
- Needs: P5. Gate: `gate-hygiene.json` shrinks by these.

**S17.P8 — Stale allowances, second half.** Flags: C (test files). Closes nothing. Size medium, risk low.
- What: the same for `database`, `mount-index`, `plugins`, `process`, `server/`, `web-gates/` and `packages/quilltap/lib/__tests__/cli-chokepoints.test.js`.
- Needs: P5. S16.P5 gives the CLI its own gates and lands earlier; they are converted here if they are not on the helper. Gate: as P7.

**S17.P40 — The gates still outside the helper: plugins and the CLI.** Flags: C (test files). Closes nothing. Size medium, risk low.
- What: every entry of `architecture/gate-hygiene.json` that is left under `__tests__/unit/plugins`, `__tests__/unit/lib/plugins`, `__tests__/unit/lib/cli-core`, `__tests__/unit/cli`, `__tests__/integration/lib/plugins` and `packages/quilltap/lib/__tests__` (25 entries on 2026-12-28, some of which P8 takes). Each is one of three things. A search for a forbidden form moves onto `defineFence`, with its `catches` and `passes` samples. A test that is no fence goes to `OTHER_FORM` in `gate-hygiene.test.ts` with its reason. A test that only checks one file's text becomes a behavior test, or goes. Each leaves the list.
- Also: `fence.ts` exports `lineAt`, and the private `lineOf` copies in tests use it. On 2026-12-28 they are in `error-body-chokepoint`, `web-standard-handlers`, `destructive-confirmation-chokepoint`, `runtime-chokepoint`, `thinking-blocks-chokepoint`, `utility-chokepoints` and `vite-only-syntax-guard`; one whose test has moved onto the helper by then is gone already.
- Needs: P7, P8. A live violation that a converted fence finds is a bug of its own, by the rule of §5.2.
- Gate: no entry of these folders is left. Docs: none beyond the records.

**S17.P41 — The gates still outside the helper: server, build and pages.** Flags: none. Closes nothing. Size medium, risk low.
- What: the same for what is left under `__tests__/unit/` in `architecture`, `background-jobs`, `config`, `migrations`, `scripts`, `server`, `styles` and `web-gates`, and under `__tests__/unit/lib/` in `background-jobs`, `database`, `instance-settings`, `process`, `repositories` and `schemas` (37 entries on 2026-12-28, some of which P2 and P8 take).
- Needs: P2, P8, P40 (`lineAt`). Gate: as P40.

**S17.P42 — The gates still outside the helper: the rest of `lib`.** Flags: none. Closes nothing. Size medium, risk low.
- What: the same for every entry then left: the other folders of `__tests__/unit/lib/`, the three tests at its top, and `lib/research/__tests__` (69 entries on 2026-12-28, about 30 of them in folders that P6, P7 and P8 visit). S17.P38 can add entries, because it makes rule 2 see more.
- Needs: P6, P7, P8, P38, P41. If the diff is too large to review, it is split by folder.
- Gate: `gate-hygiene.json` is empty, or says in its comment why each entry left stays. If it is empty, the file goes, and rule 2 is a ban. Docs: `TESTING_GUIDE.md` "Grep-tests" and the row in `rules/workflow.md`, which name the list.

**S17.P9 — Fences for the doors that have none.** Flags: none. Closes nothing. Size small, risk low.
- What: §5.8. The timers in `job-dispatcher.ts` and `temporary-storage.ts` are judged: converted, or allowed with the reason.
- Needs: P5. The third fence starts with a baseline of four (§5.8 says who takes each off).
- Test: if a timer is converted, its stop at shutdown is tested. Docs: `rules/data-and-jobs.md`.

### Fakes and real databases

**S17.P10 — A real instance from a template.** Flags: none. Closes nothing. Size medium, risk low.
- What: §5.6: the `template` option, `real-instance-mocks.ts`, `breakTable`, `closeDatabase`. The suites that copy the mock block import it, except those that need a different set.
- Needs: nothing. S2.P2 then writes `job-replay.ts` on it.
- Tests: a copy has the same schema as a fresh instance, table by table; two instances in one worker do not see each other's rows; a broken table fails a read through the repository.
- Docs: `TESTING_GUIDE.md`.

**S17.P11 — `fakeRepositories`.** Flags: none. Closes nothing. Size medium, risk low.
- What: §5.5: `__tests__/helpers/sqlite-fault.ts` as S1 §7 describes it, the helper, `useFakeRepositories`, and `wrapForJobChild` in `child-repositories-proxy.ts`. This phase owns `sqlite-fault.ts`; S1.P9 needs this phase and extends the file.
- Needs: nothing.
- Tests: `__tests__/unit/helpers/fake-repositories.test.ts`: over every read of every repository, `failReads` gives what the same method gives on a real instance with that table broken; an unstubbed call throws its name; an update in `inJobChild` answers `undefined` and is in the buffer; a stub of a missing method is a type error (`@ts-expect-error`, which a test may use only where its point is that a line does not compile).
- Docs: `TESTING_GUIDE.md`: the table of §5.6, and the old helpers marked as retired.

**S17.P12 — The ratchet on repository mocks.** Flags: none. Closes nothing. Size medium, risk low.
- What: `repository-mocks.test.ts`, `architecture/repository-mocks.json`, and the 23 files with stubs of missing methods. A test that passed only because of such a stub is rewritten or deleted, with the reason in the commit.
- Needs: P11.
- Gate: new. Docs: `rules/workflow.md`, `TESTING_GUIDE.md`.

**S17.P13 to S17.P19 — The suites move, by directory.** Flags: none. They close nothing. Size large, risk low, each.
- What, in each: a suite of the first three rows of §5.6's table goes to a real instance or the job scope when its subject reads, decides and writes. The others go to `fakeRepositories`. A mocked read that rejects becomes `failReads`. A test that then fails shows either a test of something that cannot happen, which is deleted, or a fault, which is filed. The commit lists both.
- Needs: P10, P11, P12, S1.P28 (every read throws, and the strict names are gone).
- Gate: `repository-mocks.json` loses the directory.

| Phase | Suites of | Files |
|---|---|---|
| S17.P13 | tools, document editing, research | 59 |
| S17.P14 | memory, embedding, history | 61 |
| S17.P15 | services, chat, disguises, storyteller | 72 |
| S17.P16 | document stores and files | 40 |
| S17.P17 | import, export, backup | 58 |
| S17.P18 | background jobs | 46 |
| S17.P19 | Pascal, inventory, wardrobe, atlas, characters, projects, image generation | 64 |

Files are those that mock the factory by hand on HEAD. P15 may be split in two if the diff is too long to review.

**S17.P20 — The old helpers go, and silence is no longer the default.** Flags: none. Closes nothing. Size medium, risk low.
- What: the last users of `plain-repository-mocks.ts` and `mock-repositories.ts` convert, and both are deleted. In `jest.setup.ts`, `rawQuery` throws "not stubbed" instead of answering `[]`, and `getRepositories` answers a container that throws by name.
- Needs: P13, P14, P15, P16, P17, P18, P19, S3.P23 (it takes the retired names out of the same global mocks).
- Tests: a suite that breaks relied on an empty answer. Each is given the answer it meant.
- Gate: `gate-hygiene.test.ts` refuses the two file names. Docs: `TESTING_GUIDE.md` loses the old sections.

### The layers

**S17.P21 — A path rule must be earned.** Flags: none. Closes nothing. Size small, risk low.
- What: the check on single-file path rules in `layering.test.ts` (§5.7). It lands before the moves that use such rules.
- Needs: nothing. Tests: a planted map whose rule names a file that imports upward fails. Docs: `rules/platform.md`.

**S17.P22 — Migrations and the whole server in the map.** Flags: n. Closes nothing. (No migration changes what it does, and there is no schema change.) Size medium, risk medium.
- What: §5.7 "Migrations". `MAPPED_ROOTS` gains `migrations`. The five imports are resolved. In `restore.ts` only import lines change, and no step moves. `server/dev.mts` is read too.
- Needs: P21.
- Tests: the restore's tests for archived settings, and the migrations' own tests, unchanged but for paths. `npm run build:cli-migrations` leaves the generated list as it was.
- Gate: `layering.test.ts` over four roots with no new baseline line, and about five fewer (the start-up state's); `migration-imports.test.ts`. Docs: `rules/platform.md` "Layers", `rules/data-and-jobs.md` "Writing migrations".

**S17.P23 — The rules the data layer reads.** Flags: n W. Closes nothing. Size large, risk medium.
- What: the first two moves of §5.7: `lib/store-rules/`, without the three files that S8.P13 owns, then the constants. Two commits if the first is long.
- Needs: P21, P22, S8.P13 (`lib/paths/`, which some of these files import), S9.P12 (the index writer, which takes over part of the list), S9.P13 (it rewrites `document-policy`), S10.P22 (it finishes the front matter reader in `markdown-parser`).
- Gate: about 53 baseline lines go; the two for `store-path-fold` went with S8.P13. `web/` follows where it imports a moved file. The CLI core is rebuilt if a moved module is in it. Docs: `rules/platform.md`, and every rules file that names a moved path.

**S17.P24 — The transcript is a domain.** Flags: n W. Closes nothing. Size large, risk medium.
- What: `lib/transcript/`, the path rule for `turn-control.ts`, the green room files.
- Needs: P21, S7.P31 (the line door, the seats module and the turn columns, which change these files, are finished).
- Gate: about 43 lines go. `web/` follows where it imports a moved file. Docs: `rules/salon-turn.md`, `rules/memory.md`.

**S17.P25 — The child's plumbing.** Flags: n. Closes nothing. Size small, risk medium.
- What: `host-rpc-client.ts` and the IPC types to `lib/process/`; the activity registry and the interval scheduler. What the client needs from the agent-run types moves with it, so that it can be core.
- Needs: P21, S4.P20 (the overlays, six host calls and `parent-call.ts` are deleted), S4.P25 (the last host calls are added).
- Gate: up to 20 lines go. Docs: `BACKGROUND_JOBS_CHILD.md`; the bullet on `callParent` in `rules/platform.md`.

**S17.P26 — Asking for a job from below.** Flags: none. Closes nothing. Size medium, risk medium.
- What: `job-queue-port.ts`, and the domain's own `enqueueX` functions.
- Needs: P25, S4.P9 (the definitions, with the payload schemas and `JobPayloads` in `lib/schemas/job-payloads.ts`), S4.P13 (`enqueue` decides duplicates at commit), S4.P26 (the last change to `queue-service.ts`).
- Tests: `job-queue-port.test.ts`: it throws before a queue is provided; the server's start-up and the child's entry both provide one, checked on the import graph as the locator is.
- Gate: 11 lines go; S4.P13's `job-enqueue-chokepoint.test.ts` allows the port. Docs: `rules/data-and-jobs.md`.

**S17.P27 — Leaves of `lib/services` that domains use.** Flags: n. Closes nothing. Size medium, risk low.
- What: the "Service leaves" row of §5.7. `refusal`, `provider-routing` and `understudy` join `lib/concierge/`. The logging and accounting modules go to `lib/llm/`.
- Needs: P21, S12.P8 (a room's use counted by usage accounting), S12.P14 (the host judges by the ending), S12.P30 (the last of the reply and loop work), S7.P30 (the Staff post door has every writer).
- Gate: about 17 lines go. Docs: `rules/concierge-and-images.md`, `rules/platform.md`.

**S17.P28 — Pascal, the key file and the transfer readers.** Flags: n. Closes nothing. Size small, risk low.
- What: the pure half of Pascal; `dbkey` and its neighbors; the archive readers that the character archive uses.
- Needs: P21, S15.P12 (the state for an unreadable key file), S14.P14 (exports that are whole or fail), S14.P25 (the arrival descriptors are finished).
- Gate: about 6 lines go. Docs: `rules/platform.md`.

**S17.P29 — What domains took from the API layer.** Flags: none. Closes nothing. Size medium, risk low.
- What: 12 of the 13 edges. S10.P24 owns the thirteenth: it empties `operator-doc-http.ts` of its answers. `request-origin` gets a path rule. `enrichWithDefaultImage` moves to `lib/files/`. Three files that use the type `RequestContext` for its `repos` take a `RepositoryContainer`. The four that build a `Response` (`save-image-response`, the theme drafts' errors and `serve`, the wardrobe instructions handlers) return data or a domain error, or move into `lib/api/`. `item-family-images.ts` stops importing the item pictures' route.
- Needs: S5.P8 (`lib/domain-error.ts` and the one mapping), S5.P29 (the sweeps over these routes are finished), S10.P24 (`operator-doc-http.ts`). An edge the sweeps have already removed is not looked for.
- Tests: the routes' own tests answer the same status and body.
- Gate: no domain, data or orchestration line points to api. Docs: `rules/api-and-security.md`.

**S17.P30 — The store hydrators.** Flags: n !. Closes nothing. Size large, risk high.
- What: `store-hydrators.ts`, the four implementations, and the factory as the place that provides them.
- Needs: P23, S1.P26 (these repositories throw on a failed read), S2.P18 (the last change to how vaults and owner stores are written), S3.P20 (they stand on tables).
- Tests: `store-hydrators.test.ts` (a call before they are provided throws). The repositories' own suites and the locator suite, unchanged. On V4test, from a production build: open a character, edit one field, edit a project and a wardrobe item, run a background job, restart. The pass may be deferred; the tests are what lets the phase land.
- Risk: every read of a character passes through this. A second reviewer and the owner look first.
- Gate: about 20 lines go. Docs: `rules/data-and-jobs.md` "Repositories", `rules/characters.md`.

**S17.P31 — Effects go back to the caller.** Flags: none. Closes nothing. Size medium, risk medium.
- What: §5.7 "Effects", and the other domain edges into orchestration: the image failover, the gatekeeper's one domain caller, the research readers (all but `documents.ts`, whose edge S10.P10 removes), `tool-gate-keys`, `replay.ts`, `auto-describe-attachment.ts`, `archive-service.ts`.
- Needs: P24, P25, P26, P27, P28, P29, P30, S6.P13 (the change channel), S6.P23 (the stored prompt is gone), S7.P30 (the Staff post door), S10.P24 (the document acts), S12.P35 (the tool contract, for `tool-gate-keys`).
- Tests: each moved post still happens once, for each caller: the route, the tool and the room.
- Gate: no `layer` line is left. Docs: `rules/item-families.md` "Disguises", `rules/platform.md`.

**S17.P32 — No cycles, no baseline.** Flags: none. Closes nothing. Size medium, risk medium.
- What: §5.7 "The ends". `baseline.json`, `readBaseline`, `formatBaseline` and the generated `ignores` are deleted.
- Needs: P23, P24, P25, P26, P27, P28, P29, P30, P31, S4.P20 (the dispatcher and the proxy have lost what they lose; what is left of the dispatcher's cycle is broken here), S11.P18 (it takes the three lazy imports out of `chats.repository.ts`), S12.P35 (the tool lists, which `plugin-tool-builder` reads).
- Tests: `layering.test.ts` with a planted upward edge, cycle and lazy dodge, each refused.
- Gate: the ratchet is a ban. `lazyByDesign` stays, with its reasons and its stale check. Docs: `rules/platform.md`, `rules/workflow.md`.

### Closing

**S17.P33 — The child's fence, after the child has shrunk.** Flags: none. Closes nothing. Size small, risk low.
- What: the allowed list of P3 against the smaller graph; the read-after-write warning fails a test; S4.P18's import gate and this one share `childModules()`.
- Needs: P3, P11, S4.P20 and S4.P25 (the overlays are gone), S4.P26 (S4's last phase).
- Tests: a planted read after a write in a job scope fails. Docs: `BACKGROUND_JOBS_CHILD.md`.

**S17.P34 — What holds each rule: data, stores, platform.** Flags: none. Closes nothing. Size medium, risk low.
- What: `rules-held.test.ts`; the lines of §5.9 in `data-and-jobs`, `document-stores`, `platform` and `api-and-security` (44 sections, 31 of which already name a gate).
- Needs: P5, and the last phase of each spec that rewrites these four files, so that the lines describe the finished rules: S1.P28, S2.P21, S3.P23, S4.P26, S5.P34, S6.P25, S8.P32, S9.P23, S10.P24, S11.P20, S13.P28, S14.P25, S15.P17, S16.P20.
- Gate: new, with a baseline of the other six files. Docs: those four files; `rules/README.md` says how to write the lines.

**S17.P35 — What holds each rule: the rest.** Flags: none. Closes nothing. Size medium, risk low.
- What: the same for `characters`, `concierge-and-images`, `item-families`, `memory`, `salon-turn` and `tools-and-consoles` (68 sections, 30 naming a gate). A rule that turns out to have no gate and matters gets a fence here or an issue. The sentence in `fault-classes.md` on mocked failures names the helper.
- Needs: P34, S7.P31, S12.P35.
- Gate: the baseline of `rules-held.test.ts` is empty and removed.

**S17.P36 — Cases left by S17.P1, S17.P11.** Flags: B. Closes L313. Needs S17.P1, S17.P11.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L313** (a fault; its test fails first, and it gets an issue). From S17.P1. normaliseValue in lib/themes/snapshot/var-substitute.ts removes /* ... */ and collapses white space without regard to quoted strings, so "a /* b */ c" becomes "a c". Through substituteVars and resolveLiteral it feeds the theme editor's literal values, the picker's preview (the heading font) and the theme assistant's reading of a token; the theme's emitted CSS is not affected. Make it copy quoted strings unchanged, with escapes, as findVarCall in the same file already does, and strip and collapse only outside them. Tests that fail first, in __tests__/unit/lib/themes/snapshot/var-substitute.test.ts: normaliseValue('"a /* b */ c" /* d */ x') gives '"a /* b */ c" x', a string with two spaces keeps both, and substituteVars keeps such a string that came through a var(). The function is bundled into packages/quilltap/lib/theme-engine.generated.js, so rebuild that file with its generator (flag C). Found by reading, not reproduced: if the first test passes on HEAD, strike it.

2. From S17.P11. In docs/developer/TESTING_GUIDE.md, the bullet that begins "Every test file must type-check cleanly" allows @ts-expect-error in fake-repositories.test.ts alone. Four other suites use it for the same purpose: __tests__/unit/plugins/sdk-manifest-contract.test.ts, __tests__/unit/lib/database/query-translator.test.ts, __tests__/unit/lib/api/middleware/actions.test.ts and __tests__/unit/lib/database/define-table.test.ts. Later rows plan more (S5's serve.test.ts, S13's findAll case). Reword the rule by purpose: @ts-expect-error is allowed only where the test's point is that a line does not compile, with the reason on the same line, and never to silence a type error. Correct the matching words "allowed in this one file" in the S17.P11 entry of refactor-5-1-gates-and-tests.md.

3. From S17.P11. In everyRead() in __tests__/unit/helpers/fake-repositories.test.ts, `if (!method?.isPublic || ...) continue` treats a method missing from the parsed classes the same as a private one. A read from a mixin, a class expression or a class outside lib/database/repositories would leave the walk unseen. So would a method written as a property (`findX = async () => ...`), for another reason: it is an own property of the instance, and the walk looks at prototypes only. No repository has any of these today. Separate the cases: collect each prototype method that has no parsed declaration, and each own property of the repository object that holds a function, where classifyRepositoryMethod calls the name a read; expect that list to be empty, naming repository, class and method. If an own property is there for a good reason (an injected function, for example), list it with the reason. Move the lookup into a function that takes the parsed classes and the repository objects, and prove it first with two planted classes: one whose read is not in the map and one whose read is an arrow-function property. Today both are skipped; afterwards both are named.

4. From S17.P1. In locationUses in __tests__/unit/config/child-bundle-import-meta.test.ts, the line that ends a multi-line block comment is skipped whole, and so is every line that begins with `*` (which can be code, such as a multiplication continued from the line above). An import.meta.url or __dirname there is not seen. Read the region comments from the raw lines and search the same lines of stripComments(text) from __tests__/helpers/source-tree.ts, which keeps line numbers. Take the scan of one file's text into a function and add planted cases that fail first: `*/ const a = import.meta.url` after a multi-line comment, and a code line that begins with `*` and holds __dirname. If the file then no longer matches rule 1 of gate-hygiene.test.ts, remove its STRIPPER_ALLOWED entry; keep the check of the build's running time, since the bundle is large.

5. From S17.P1. In stripCommentsUncached in __tests__/helpers/source-tree.ts, a `/` after `)` is always a division, so in `if (x) /https?:\/\//.test(y)` the last two slashes of the expression open a comment and blank live code from every gate. Nothing in the tree loses anything today, but nothing would say so if it did. Remember, for each open parenthesis, whether `if`, `while`, `for` or `with` stood before it, and treat a `/` after its closing parenthesis as the start of an expression. Add cases to the helper's own test. These fail first: `if (x) /https?:\/\//.test(y); code()` keeps code() (checked by running: HEAD blanks it), and one with `/*` in a character class, `if (x) /[/*]/.test(y); code()`. An expression such as /a\/\/b/ is no proof: it has no two slashes side by side and passes on HEAD. These must stay as they are: `(a + b) / c // note` loses only the note, and so does `f(x) / 2 // note`. Keep the function's speed, since about a hundred tests run it over the tree.

6. From S17.P1. stripComments in scripts/check-css-vars.mjs takes a /* inside a quoted string for a comment, and stripTsComments runs it over web/src/**/*.ts as well. The 'image/*' at line 178 of web/src/app/surfaces/library/library-listing.ts blanks that file down to the next */, 58 lines later, so an undefined var() there passes npm run lint; none stands there today. Give the script a stripper for CSS that respects quoted strings and one for TypeScript that respects strings and template literals and still blanks comments. The script is plain .mjs and cannot import the test helper as it is, so either move the two functions of __tests__/helpers/source-tree.ts to a shared .mjs that both load, or hold the script's copy to the helper's answers in a test. Test that fails first, beside the check-css-vars case in __tests__/unit/web-gates/markup-gates.test.ts: a planted component with [attr.accept]="'image/*'", then a var(--qt-no-such-token-anywhere), then a later block comment must exit 1. Add the same for a stylesheet: content: "/*", then the undefined var(), then a later comment. --also reads every file as TypeScript today and stylesheets come only from the git listing, so first make --also treat a file that ends in .css as a stylesheet (the CSS stripper and the hsl() rule), or that case would prove only the TypeScript stripper. definedProperties() uses the same CSS stripper and must use the new one too. Fix any undefined property that then shows up.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S17.P37 — Cases left by S17.P1, S17.P5, S17.P10.** Flags: none. Needs S17.P1, S17.P5, S17.P10.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S17.P1. In PRIVATE_STRIPPER (rule 1), the pattern for how a line begins needs a parenthesised group straight after ^\s*. Add a pattern for a line-start expression with no group (^\s* followed directly by \/\/, \/\* or \/?\*) and one for split('//') with any quote. First add the three samples to the 'catches' table, where they must fail on HEAD: !/^\s*\/\//.test(l), !/^\s*\/?\*/.test(l) and line.split('//')[0]. Keep every 'passes' sample passing, 'an address' above all. If the wider rule finds a test in the tree, move it to stripComments.

2. **Settled by S17.P36 (2026-12-28).** From S17.P1. stripComments and stripTsComments in scripts/check-css-vars.mjs take a '/*' inside a string (a glob such as 'Tools/*.tool.json') for the start of a comment and blank the code up to the next real end of one, so an undefined var() there is not reported. Use the shared strippers of __tests__/helpers/source-tree.ts (stripComments for TypeScript, stripCssComments for stylesheets), or move those two functions to a module that both the tests and the scripts import. The lint then runs under tsx, as check-qt-classes.mjs does, so change its command in package.json and check how runGate starts it. Test first, in the check-css-vars case of __tests__/unit/web-gates/markup-gates.test.ts: a planted file with a glob string, then a var() that names nothing, then a later block comment must fail the lint; on HEAD it passes.

3. From S17.P5. The list has 131 entries now. S17.P7 and S17.P8 take only the gates with an allowlist and no stale check, in the folders they name, and S17.P6 takes a few by name. About 78 entries lie outside the P7 and P8 folders, among them __tests__/unit/plugins (13), lib/memory, lib/services, lib/files, lib/tools, lib/net, lib/profiles, lib/workspace, config, background-jobs, styles, migrations and five CLI tests under packages/quilltap/lib/__tests__. Add a row after S17.P8 that goes through every entry then left: a search for a forbidden form moves onto defineFence with its catches and passes samples; a test that is no fence goes to OTHER_FORM in gate-hygiene.test.ts with its reason; a test that only checks one file's text becomes a behavior test or goes. Take each off the list, and split the row by folder if it is too large to review. In the same row, export lineAt from __tests__/helpers/fence.ts and use it in place of the private lineOf copies, utility-chokepoints.test.ts included (a case that was dropped). The gate is gate-hygiene.test.ts with an empty or explained list. A live violation that a converted fence finds is a bug of its own.

4. From S17.P10. In __tests__/integration/lib/mount-index/folder-store-paths.integration.test.ts, stand in for enqueueEmbeddingJobsForMountPoint before the real-instance-mocks import, as folder-twins and hard-link-closure.integration.test.ts do: jest.mock('@/lib/mount-index/embedding-scheduler', () => ({ ...jest.requireActual('@/lib/mount-index/embedding-scheduler'), enqueueEmbeddingJobsForMountPoint: jest.fn(async () => 0) })). The suite asserts nothing about embeddings. Today a pass that a store write starts and does not wait for (for example the detached follow-up in lib/mount-index/store-file.ts) can outlive the suite, and runEmbeddingPass then prints 'You are trying to require a file after the Jest environment has been torn down'. Before: run the suite several times and save output that shows the message. After: the same runs print it no more and every case still passes. Check the other real-instance suites that write to stores without this stand-in for the same message.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S17.P38 — Cases left by S17.P11, S17.P5, S17.P10, S17.P3.** Flags: none. Needs S17.P11, S17.P5, S17.P10, S17.P3.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S17.P11. In docs/developer/TESTING_GUIDE.md (Testing with Repositories, the paragraph on `failReads`), change "a bare `new Error('database is locked')` has none of them" to say that it has only the message, not the class name or the code. That matches the header of __tests__/helpers/sqlite-fault.ts, which is already right. Docs only, no test.

2. From S17.P5. In __tests__/unit/architecture/gate-hygiene.test.ts, widen `sourcePathOf` and `isRead`. (1) Read the literal parts of a template after a span (`${ROOT}/lib/x.ts`) and the right side of a `+` (ROOT + '/lib/x.ts'), accepting a leading '/' only there, so that a plain '/app' path stays excluded. (2) Count a source folder as read when its join or resolve result is held in a constant that a later join, resolve, template or read uses (const LIB = path.join(ROOT, 'lib'); readFileSync(path.join(LIB, name))). Test first: add each form to the 'sees' cases; they fail today. Convert any existing test this reveals to `defineFence`, or put it in OTHER_FORM with its reason or in architecture/gate-hygiene.json as a debt that was missed. Do it together with S17.P38 item 3, which changes the same function.

3. From S17.P5. In __tests__/unit/architecture/gate-hygiene.test.ts, pass the test's `rel` to `sourcePathOf`, and resolve a join or resolve whose first argument is `__dirname` and whose other parts are literal against the test's own folder. Use the result when it falls under lib, server, migrations or packages. Test first: add path.join(__dirname, '..', 'child-entry.ts') in a test planted under lib/background-jobs/child/__tests__/ to the 'sees' cases; it is not seen today. Then move the source check in lib/background-jobs/child/__tests__/job-result-message.test.ts onto `defineFence` (no `type: 'job-result'` built by hand, with the builder's own file allowed if it matches), and keep the positive check that child-entry.ts calls `buildJobResultMessage`. Convert or list any other test this reveals, and correct the counts (161 and 132) in section 9 of docs/developer/features/refactor-5-1-gates-and-tests.md. Do it together with S17.P38 item 2.

4. From S17.P10. In `breakTable` in __tests__/helpers/real-instance.ts, create a persistent no-op trigger on the table before its root pages are moved (CREATE TRIGGER "<unique name>" BEFORE DELETE ON "<name>" BEGIN SELECT 1; END), and drop it in the returned mend function after the pages are put back. It must be a schema trigger and not a TEMP one, so that every connection sees it; it turns off SQLite's whole-table clear. Test first: in __tests__/integration/helpers/real-instance.integration.test.ts, 'can break every ordinary table', run DELETE FROM "name" on each broken table and expect SQLITE_CORRUPT, then after mending expect integrity_check to be 'ok' for each database.

5. From S17.P3. In __tests__/unit/lib/repositories/job-write-return-chokepoint.test.ts, when `returnedWrite` meets a return whose expression, after the transparent wrappers, is an identifier, resolve it to a variable declared in the same callback body and use `writeCallName` of its initializer. Test first: add to `catches` a lock callback with const wrote = await repos.chats.update(chatId, {}); return wrote, followed outside by an if on the lock's answer; the gate misses it today. Also look through .then, .catch and .finally on a write, or name that form among the blind spots in docs/developer/BACKGROUND_JOBS_CHILD.md ("What a buffered write returns") and in the S17.P3 entry of section 9 of the S17 spec. Reword the header's "a lock around the write hides nothing" to say what is followed. A live branch this finds is fixed to decide from its read, or allowed with its reason.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S17.P39 — Cases left by S17.P36.** Flags: none. Needs S17.P36.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S17.P36. In definedProperties() of scripts/check-css-vars.mjs, run stripComments (already imported from __tests__/helpers/source-tree.ts) over each TypeScript source before collecting the quoted '--name' literals, as the CSS side already does with stripCssComments. Today a name quoted only in a comment counts as defined. A read-only comparison found one such CSS name that no stylesheet declares: --color-red-500, from the doc comment on Tailwind defaults in lib/themes/snapshot/themes.ts (--spacing is there too, but it is in TAILWIND_BUILTINS). The other names that drop out are command-line flags, and nothing in web/src or themes uses --color-red-500, so no live violation is expected. Test first, in the check-css-vars cases of __tests__/unit/web-gates/markup-gates.test.ts: a file planted with --also that uses var(--color-red-500) with no fallback must fail the lint; on HEAD it passes. Better, let the collecting step take text, so that the test plants the comment itself and does not rest on that one in lib. S17.P37 item 2 is about this script but is already settled, so no remaining row holds this.

2. From S17.P36. In the Gate hygiene row of the gates table in docs/developer/rules/workflow.md (line 116), split the clause so that it says what the gate checks: no test, and no script under scripts/ or web/scripts/, removes comments by itself (...); no test runs `git grep`. Rule 3 of __tests__/unit/architecture/gate-hygiene.test.ts reads only FILES (tests and shared helpers), while scripts/check-conflict-markers.mjs and scripts/check-migration-labels.mjs both run git grep, and rightly: one looks for conflict markers in any text, the other searches a release tag. Docs only, no test.

3. From S17.P36. renderAlike in lib/themes/color/index.ts collapses white space everywhere, quoted strings included, and splitColors does it again to its text parts (also around commas). Its only production caller is compareSnapshots in lib/themes/snapshot/themes.ts, used by scripts/theme-snapshot.ts and theme-snapshot.test.ts, so the snapshot guard passes a change such as "Harbor Sans" to "Harbor Sans", the very kind of change S17.P36 fixed in normaliseValue. Make the comparison keep quoted strings whole: use normaliseValue from lib/themes/snapshot/var-substitute.ts (it imports nothing) for the outer normalising, and have splitColors copy a quoted string as text without collapsing it or reading colour names in it. Check the other callers of splitColors. Test first, in __tests__/unit/lib/themes/color.test.ts: renderAlike of two font lists that differ only in the spaces inside a quoted name must be false; on HEAD it is true. The recorded theme snapshots must still compare as unchanged. Nothing a person sees or saves is affected.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| File | Phase | Fails on |
|---|---|---|
| `__tests__/unit/architecture/gate-hygiene.test.ts`, with `architecture/gate-hygiene.json` | P1, P5 | a private comment stripper; a source-reading gate without the helper; `git grep`; a stale entry |
| `__tests__/unit/helpers/fence.test.ts` | P5 | the helper letting a bad fence pass |
| `deletes-close-open-documents.test.ts` | P2 | a delete with no closing of its own; a move with no sweep |
| `job-write-return-chokepoint.test.ts` | P3, P33 | a branch on a buffered write's return anywhere the child can load |
| `repository-locator.test.ts` | P4 | the raw container imported outside the factory and the proxy |
| `containment-chokepoint.test.ts`, `store-ref-chokepoint.test.ts` | P6 | a hand-rolled check anywhere in the tree |
| `__tests__/unit/architecture/door-fences.test.ts` | P9 | a timer, a stop-signal listener or a find-then-create outside its door |
| `__tests__/unit/helpers/fake-repositories.test.ts` | P11 | a fake failure that differs from the real one |
| `__tests__/unit/architecture/repository-mocks.test.ts`, with `architecture/repository-mocks.json` | P12 | a new hand-made container, cast, missing method or rejected read, and a failure that looks like a read and cannot be traced |
| `layering.test.ts` | P21, P22, P32 | an unearned path rule; an upward import; from P32, any debt |
| `__tests__/unit/architecture/migration-imports.test.ts` | P22 | a migration importing live domain code that is not on the list |
| `job-queue-port.test.ts`, `store-hydrators.test.ts` | P26, P30 | a port used before it is provided; an entry point that does not provide it |
| `__tests__/unit/architecture/rules-held.test.ts` | P34, P35 | a rules section that does not say what holds it |

Each new gate gets its row in the gates table of `rules/workflow.md` in its own phase.

The time of `npm run test:unit` and `npm run test:integration` is written down before P10 and after P20. If the two together have grown by more than a quarter, the slowest suites are looked at before the next row.

By hand on V4test: P30's list, which may be deferred. No other phase needs it.

## 8. Decisions

### Owner decisions that bind this spec

D1 (commits; the run stops before P30), D2 (scope; the CLI and SDK tests included), D3 (an issue for each of the four items once its test has failed; findings of the new gates too, except private ones), D4 (change the defaults: a mock that throws by default), D5 (the child loads less, P33), D6 (what `failReads` gives), D12 (order and reports), D15 (P30 is flagged `!`, so it never runs in an unattended stretch).

### Settled in this spec

Each may be overruled before the phase named.

1. **The fence helper asks for a planted case in its type.** A written rule did not get one into 60 gates. Before P5.
2. **Old gates are not all rewritten.** Those with an allowlist and no stale check are, and those this refactor leans on. The rest are listed and may only become fewer. Before P5.
3. **The child's fence allows by function, with a proof, and not by file.** The same file often holds both halves. Before P3.
4. **A buffered write is not given the type `Promise<void>`.** The same functions run in the server, where the answer is real. The fence does this work. Before P3.
5. **`failReads` runs the real method over a failing handle.** A list of what each method does on failure would be a second copy of S1's contract. Before P11.
6. **An unstubbed method throws.** Empty is the fault class itself. Before P11.
7. **Real databases in tests are files in a temporary folder, copied from a template.** Two connections cannot share a plain `:memory:` database, and the child reads through a second one. Before P10.
8. **400 of the 489 hand-made mocks are converted, by directory, and the other 89 only if they use an old helper.** The first are the suites of code that decides and writes. Before P13.
9. **A single file gets a path rule; files that belong together move.** Moving a file with 99 importers for the sake of its folder is churn. Before P21.
10. **Migrations are in the domain layer, and today's imports of live code stay on a list.** Rewriting shipped migrations to hold copies risks more than it saves. New ones may not add to the list. Before P22.
11. **`lib/transcript/` is a new domain directory.** 18 debts point at `speaker-names.ts` alone. Memory, research, atlas and inventory all read a chat's text. Before P24.
12. **The store hydrators are provided by the factory, which becomes a domain file.** The locator already splits the container this way, and its test proves that every entry point loads the factory. Before P30.
13. **Domain code asks for a job through a port, and the queue service stays where it is.** The payload types are data (`lib/schemas/job-payloads.ts`, S4.P9), so the port can name them. Before P26.
14. **The baseline is cleared to nothing and removed.** A short list would grow a habit of exceptions. A lazy import that is lazy on purpose keeps its own list with reasons. Before P32.
15. **A rules section names what holds it, by section and not by sentence.** The rules files hold over a thousand sentences with "never", "always" or "only", and a mark on each would not be kept up. Before P34.
16. **The layer moves come late, after the specs that rewrite the same files.** Moving first would make every later diff harder to read. Before P23.

## 9. Outcome

**S17.P12 — The ratchet on repository mocks (2026-12-28).** Landed: `__tests__/helpers/repository-mocks.ts`, which finds the mocks; `__tests__/unit/architecture/repository-mocks.test.ts`, the gate; and `architecture/repository-mocks.json`, the counts. The stubs of missing methods and repositories are gone, except five that are the point of their tests. The phase closes no item, so none is struck.

| Key | At the start |
|---|---|
| `byHand` | 476 in 454 files |
| `cast` | 1,126 in 499 files |
| `ghost` | 196 in 88 files before; 5 allowed, 191 removed, and no list |
| `rejectedRead` | 146 in 105 files |

The tests that were rewritten or lost an assertion, and why:

- **Most of the stubs were never reached.** Deleting them changed no result: no test passed because of what such a stub answered.
- **About 30 suites asserted that such a stub was not called**, mostly `files.create`, `files.findById` and `chats.clearMessages`. Nothing can call a method that is not there, so the assertion could not fail. It is deleted, and the test keeps what it says about the link, its meta or the single-row write. `files-table-retired.test.ts` holds the rule that nothing reads the old table. No whole test was deleted.
- **One of those hid a missing check.** `system-tools/bodies.test.ts` proved that a bad `capabilities-report-delete` deletes nothing by looking at `files.delete`. It looks at `deleteStoredFile` now, which is what the action calls.
- **`child-repositories-proxy.test.ts`** called `connections.findApiKeyByIdAndUserId`, which is gone. It calls `findApiKeyById`.

Departures from the plan:

- **A stub of a repository that is gone counts as a `ghost` too.** The plan counted only methods of a live one, 28 in 23 files. Following names, spreads and functions finds 52 of those in 31 files, and 144 stubs of a repository that does not exist, mostly `files` and `chatSettings`, in 66. It is the same fault, so all were cleared here.
- **What the tests share is read as well:** the helpers and the fixtures. `mock-repositories.ts` gave its ghosts to 45 suites. It has lost them, and P20 still deletes the file. Two of them (`connections.getAllApiKeys`, `llmLogs.countByUserId`) were what `plainRepositoryMocks` renamed to live methods, so the fixture has the live names now and the helper's renaming is gone. `jest.setup.ts` is not read: S3.P23 and P20 change its mocks.
- **`cast` includes a cast of the mock.** `(getRepositories as jest.Mock).mockReturnValue(repos)` takes any container, with no mock factory and no cast of the container, so a new suite could have used it to pass.
- **`cast` follows the container to where it was made.** A cast at the declaration, in a later assignment, in a builder's `return`, in a spread or in the argument of a function that hands the container over counts once, at the hand-over. So does a name or a parameter of type `any`, `never` or `unknown`, a plain cast to a named type (`{ chats: {} } as RepositoryContainer` compiles and hides every repository left out), and a hand-over whose error is silenced by `@ts-expect-error`, `@ts-ignore` or `@ts-nocheck`. The tree had no plain cast and no silenced one. `fake-repositories.ts` is exempt: it makes its container from the names of the live one, and has to cast it.
- **`rejectedRead` includes a function that always throws or rejects**, written there or under a name, and a rejected promise given as the answer. Otherwise the ban on `mockRejectedValue` would only change the spelling.
- **`rejectedRead` has one door and a gate behind it.** The rule: a read made to fail by hand is counted however the test reaches the mock. The door is `methodsOf` in the helper. It goes from a mock to the repository methods it stands for: through a name or a part of an object, a stub that passes its call on (`(...a) => mockFind(...a)`), a repository or a read taken off the container, a function that wraps or makes the stub, a builder's options, a loop, a table of cases, and a method picked by a value. That found 11 failing reads in 9 files that the first list had missed. As a check, each of the 185 mocks that the tree gives to a stub of a read was made to fail in turn: 122 were seen before. Now 182 are counted and the other three are refused as untraced.
- **What the door cannot follow is refused.** `untraced` is a failure on something that looks like a read (the name of a live read, a mock used inside a stub of one, a loop or a parameter with no known values, a method picked by an unknown value, the getter itself) and that leads to no repository. The gate found 15 places in 11 files. None is a read of the container, and `UNTRACED_ALLOWED` gives the reason for each: nine in five suites that fail a query inside a repository's own class, five where `getRepositories` throws, and one option of `insertUnderPolicy`.
- **`byHand` includes the locator,** which the testing guide already said never to mock.
- **`ghost` has no key in the list.** It is a ban, with five allowed stubs in the test and a check that each is still there: `memories.weirdMethod`, and four in the suite of `fakeRepositories` (`chats.findByOwner`, `syncInstances.findAll`, and the two invented repositories `lamps` and `buoys`).
- **`ghost` does not depend on `getRepositories`.** Many tests hand their repositories straight to a route or a service, as `ctx.repos`. A container is known by its hand-over, by its name, by its type, or by two live repositories in it, so one that holds nothing but a repository that is gone is seen too. `files/shared-link-meta.test.ts` was such a suite. In a container, a missing repository whose value is made in another file is refused by its name. Outside one, an object that finds things is refused, and so is one that goes by a name in `RETIRED_REPOSITORIES`, which a phase that retires a repository adds to.
- **A stub put on later counts like one written in the container:** on `repos.chats`, on a name for it, or with `Object.assign(repos.chats, { … })`, which five suites use. A class of the file that stands for a repository is read as an object is. That found one more stub, `llmLogs.addMessage` in `dry-scope.test.ts`, whose one fake class stood for two repositories; it is two classes now.
- **The search reads one file at a time.** A stub in a shared container is seen in the file that makes it. A cast inside a builder imported from another file is not seen: that file hands nothing over, and the suite shows no cast. Other forms known to pass: a failing mock of another file under a name that says nothing, or of a read whose name is one word (`count`, `list`), where the file does not show what it is; a failing function imported from another file; a stub of a missing method on a repository, or under a name, picked by a value, or set with `Object.defineProperty`; a `Proxy` that answers every name; and a stub that only writes, of a repository that never existed, in an object with no name or type of a container. The testing guide has the same list, and neither claims to be complete. The search for ghosts and rejected reads also ignores scope, so a name given two values in one file stands for both. The search for casts goes by scope.

**S17.P11 — `fakeRepositories` (2026-12-28).** Landed: `__tests__/helpers/fake-repositories.ts` with `fakeRepositories` and `useFakeRepositories`, `__tests__/helpers/sqlite-fault.ts` with `sqliteError` and `SqliteErrorCode`, and `wrapForJobChild` in `child-repositories-proxy.ts`, which `getChildRepositoriesProxy()` now calls. The suite compares 583 public reads of the live container with a real instance, and all agree. The testing guide has the table of §5.6 and marks the two old helpers as retired. The phase closes no item, so none is struck.

Departures from the plan:

- **The real instance's tables are damaged, not dropped.** A root page that points at the wrong kind of page gives a real `SQLITE_CORRUPT` on that table and leaves the schema whole. A dropped table is a different fault: a sorted read then fails on the missing column with `QueryTranslationError`, which never falls back, and a repository that ensures a table later (`api_keys` on each read of the keys, `chat_messages` at its first use) makes it again and finds it empty. `breakTable` (P10) should damage the table too, or say which of the two it does.
- **All the tables of the repository's database are damaged, not one.** Many reads join or use a second table, and `failReads` fails every statement.
- **The failing connection says it is read-only,** so a repository skips its DDL on first access and the statement that fails is the read's own.
- **The one function that hands over the connection is `handOverConnection`.** Besides the slots on `globalThis` where the manager and the clients keep their handles, it steers past a suite's mocks of those modules and of the factory, for the length of the read and for that read alone. The suite names a read that never reached the failing connection.
- **`inJobChild` does not change what `isJobChild()` answers.** It is the proxy and the job scope. A suite whose subject asks sets the variable itself.
- **`failWrite` accepts the parent-only methods** (`makeDefault`, `claimNextJob`), which the classifier leaves unknown, and refuses only reads.
- **`jest.resetAllMocks()` strips the fake's mocks,** after which a method answers `undefined`. The helper and the guide say to make the fake in `beforeEach`.

**S17.P1 — One comment stripper (2026-12-28).** Landed: `stripCssComments` in `__tests__/helpers/source-tree.ts`; the 13 private strippers of code on `stripComments` and the three of CSS on the new one; `__tests__/unit/architecture/gate-hygiene.test.ts` with rule 1, over every test outside `web/` and the shared helpers. The four gates of L301 each have a planted case that a glob in a string used to hide. All of them failed on HEAD, so nothing is struck. With the code in sight, no gate found a live violation.

Departures from the plan:

- **Four more tests are converted.** `reach-chokepoint`, `opening-chokepoints`, `job-lanes-guard` and `build-command` dropped lines by how they begin, which loses code that follows a comment on its line. The rule refuses that form too, so HEAD fails with 20 files and not 16. `build-command` also reads YAML, Dockerfiles and shell scripts; for those it keeps a filter of `#` lines, which is not a stripper of code and which the rule does not match.
- **The rule has a list of allowed tests, with reasons and a stale check:** the gate itself (its samples) and `child-bundle-import-meta` (the comments of the built bundle name its modules).
- **`stripComments` had a blind spot of its own.** It took the slash after `return` and other keywords for a division, so `return /^https?:\/\//.test(s) && …` lost the rest of its line. It now knows the keywords. Compared with the TypeScript parser's comments over `lib`, `server`, `migrations`, `scripts`, `packages`, `plugins` and `__tests__` (built bundles left out), it differed in one line before, in a test, and in none now. A regular expression straight after `)`, as in `if (x) /re/.test(y)`, is still read as a division. No file in the tree loses anything to it today.

**S17.P5 — One helper for a fence, and the gate over the gates (2026-12-28).** Landed: `__tests__/helpers/fence.ts` with `defineFence`; `utility-chokepoints.test.ts` on it; the four `git grep` tests on it, as 25 fences; rules 2 to 4 of `gate-hygiene.test.ts`, with `architecture/gate-hygiene.json`. Of the 166 tests outside `web/` that read source by themselves, 32 have another form, each with its reason, and 134 are debts. (The gate saw 161 of them, 29 and 132, until S17.P38 taught it more ways to spell a path.) The gates that other 5.1 rows had landed are converted too, in five suites: `connection-turn`, `failure-kind`, `embedding-outage`, `built-in-stores` and `parse-tool-input`. No fence found a live violation. The phase closes no item, so none is struck.

Departures from the plan:

- **`Fence` has one field more, `extensions`,** which S17.P8 and S16.P5 need for the CLI's `.js` files, and `sees` may not be empty. Each root must also hold a file of the scan.
- **`fence.ts` exports three functions beside `defineFence`:** `fenceCases`, which the helper's own test runs one by one, and `hitAt` and `enclosingFunction` for a `find` that is a function. The runner names the enclosing function itself when `find` is a pattern. A `find` that is a function sets `within`.
- **The table of `utility-chokepoints` changed in two small ways.** A door's own file is now an allowance, so it must still match. Four blocks named homes that did not match (`title-sort`, `single-flight`, `atomic-write`, `slug`), and those entries are gone. Sixteen reasons of one or two words, such as "model", are now a phrase, by the three-word rule. The patterns, the other allowances, the counts and the samples are as they were.
- **A test with a fence and a search of its own is still listed.** Rule 2 looks at what the test does beside its fences, so one fence does not excuse a second, hand-made gate. `utility-chokepoints` (two files with one singleton name) and `name-roster-chokepoint` (five named scans each ask the roster) are on `OTHER_FORM` for that part.
- **"Reads a file" means a code file that exists, or a folder with something after it.** A `package.json`, a file the test made and a module it loads by its path are not source. The import of `REPO_ROOT` alone is not a walk.
- **The four converted tests no longer search tests under `lib/`,** which `git grep` did. Tests are left out of every fence.

**S17.P21 — A path rule must be earned (2026-12-28).** Landed: `unearnedPathRules` in `__tests__/helpers/layer-map.ts` and its cases in `layering.test.ts`. A path rule for one file, which means a glob without `*`, gives a reason of at least three words, and its file imports nothing above the layer the rule names, by any kind of import. The baseline is not read, so such a file cannot carry a debt. The eight rules for one file on HEAD had no reason and have one now; none of the eight files imports upward. The phase closes no item, so none is struck.

Departures from the plan:

- **A rule whose file is gone fails too.** Without that, a rule left behind by a move would pass, since a file that is not there imports nothing. A phase that moves a file with a rule corrects the rule in the same change.
- **A glob that holds a `*` is not checked,** even if it matches one file today, because the four rules for route names are patterns. A phase that lifts one file writes its whole path.

**S17.P10 — A real instance from a template (2026-12-28).** Landed: `startRealInstance(prefix, { template: true })`, `breakTable` and `closeDatabase` on the instance, and `__tests__/helpers/real-instance-mocks.ts`, which 71 suites now import. The four that need another factory or manager keep a copy: `cursor-follows-its-message`, `fold-cursor-commits`, `scene-close-cursor` and `fake-repositories`. With the modules loaded, a copy starts in about 80 ms, against about 250 ms for an instance the migrations build. The phase closes no item, so none is struck.

Before it, on a machine busy with other work, `npm run test:unit` took 102 s (2,605 suites, 396 s of processor time) and `npm run test:integration` 88 s (119 suites, 141 s of processor time). Compare the processor times after P20, since the others depend on the load.

Departures from the plan:

- **The template is a folder of the run, not of the process.** Each test file has its own modules and globals, so nothing in memory can hold it. `jest.global-setup.js` makes the folder, each worker builds its template there by a rename, and the new `jest.global-teardown.js` removes it, so a watch run does not start from a stale one.
- **A mock set from another module holds, but not for a module already loaded.** So `real-instance-mocks.ts` throws when a source module was loaded before it. One more case came up: Jest runs a suite's own `jest.mock` before its imports, so the shared mock would replace the suite's without a word. Rule 5 of `gate-hygiene.test.ts` refuses that, and refuses a new copy of the block.
- **`breakTable` damages the table and does not drop it,** as P11 advised, and its indexes with it, since an index can answer a read alone. Other connections see the damage. It returns a function that mends the table, and it refuses a virtual table.
- **`closeDatabase` leaves the shut handle in place,** so that statements fail. If the client let go of it, the backend would open the main database again at the next read.
- **The suites still build their own instance.** Only the mock block moved. P13 to P19 turn the option on as they convert.
- **`stop()` now takes off the SIGHUP listener too.** It was left on the worker for each instance started.
- **`job-replay.ts` was not there yet,** so nothing moved. S2.P2 writes it on the template; the three memory suites with their own factory are its first candidates.

**S17.P3 — The write-return gate covers what the child loads (2026-12-28).** Landed: `__tests__/helpers/child-modules.ts`; `job-write-return-chokepoint.test.ts` over the 1,422 modules the child can load, with a write followed out of a callback, its `return` and any number of wrappers; `dropCarriedEverywhere` and `dropCarriedByEveryone` count and announce from their read. The planted cases and the test of the two functions in the job scope failed on HEAD, so L303 is not struck. Two branches that run in the child did decide wrongly there. `retireMemories` could not give its warning about a large neighbour set, because its count is 0 in a job; that is fixed here. `replaceWaitingPayload` cannot see that the waiting job was claimed before the commit, so the newer request is lost; that is L074, which S4.P13 closes.

Departures from the plan:

- **The gate is a `defineFence`,** and its line is gone from `architecture/gate-hygiene.json`.
- **30 branches were found with the old detector, and 36 in 29 functions with the new one,** the two of `equip.ts` included. The other four new ones are in `job-dispatcher.ts` and `round.service.ts`, each inside a lock or a queue turn. 22 functions run only in the server, and the reason names what keeps each one out of the child.
- **Five functions run in the child and stay as they are:** `replaceWaitingPayload`, `raiseWaitingLane`, `writeDatabaseDocument`, `deleteDatabaseDocument` and `retireMemories`. The first four take `undefined` for done, and the question they ask is one only the parent can answer when it applies the write. A read before it would answer another question. `retireMemories` only reports its counts. They are allowed under a heading of their own.
- **The detector also looks through a type assertion** (`as`, `!`, `satisfies`).
- **`dropCarriedEverywhere` no longer counts a chat of `alsoChatIds` that its read did not find.** Such a chat still gets the write. In the server the read finds it when it carries the object.
- **What the detector does not follow** is wider than a named function: a destructured result, a result assigned to an existing variable, a result chosen by `?:`, a callback that answers with a variable declared outside it, and a repository held in a variable of its own. (A variable of the callback that it returns, and a `.then`, `.catch` or `.finally` behind the write, were missing from this list, and S17.P38 made the detector follow them.) All such places in today's set were read; none decides wrongly in the child. P33 may teach it these forms.
- **The warning about a large neighbour set moved** from `retireMemories` to `MemoriesRepository.removeRelatedMemoryIdsEverywhere`, which the parent runs for a job as well. It names the ids asked for and the rows changed; the reason for the retirement is on the debug line of `retireMemories`. The new case in `child-proxy-memory-housekeeping.test.ts` failed before the move.

**S17.P36 — Cases left by S17.P1, S17.P11 (2026-12-28).** Landed: all six items. The tests of L313 failed on HEAD, so it is not struck. `normaliseValue` copies a quoted string as it stands. `check-css-vars.mjs` now imports `stripComments` and `stripCssComments` from `__tests__/helpers/source-tree.ts` and runs under `tsx`; its `--also` reads a `.css` file as a stylesheet. No undefined property showed up. `stripComments` knows the condition of `if`, `while`, `for` and `with`, so a `/` after it starts an expression. `child-bundle-import-meta` searches the bundle's lines without their comments, and `readsOf` in `fake-repositories.test.ts` names a read that has no declaration in the source; there is none. Item 2 of S17.P37 is the same case as item 6 here and is settled.

Departures from the plan, and corrections to it:

- **L313 did reach what a theme saves.** `detachToLiteral` in `lib/themes/editor-model.ts` writes the resolved literal into the draft when a token stops following a reference, so the changed name was saved and then emitted. A test in `editor-model.test.ts` covers it. The CSS emitted for a value nobody detached was never affected.
- **An address with no quotes and an escaped character are copied too,** by the rule `stripCssComments` has: `url(img/*.png)` lost its end. A quote that is never closed is a plain character, as before.
- **Rule 1 of `gate-hygiene.test.ts` also reads `scripts/` and `web/scripts/`.** It failed on `check-css-vars.mjs` before the change. Two files there match and strip nothing, `scripts/sync-wiki.ts` and `web/scripts/lib/e2e-selectors.ts`, and are allowed with a reason. `child-bundle-import-meta` no longer matches and is off the list.
- **The blind spot that S17.P1 left in `stripComments` is closed.** Over every tracked code file and a fresh server bundle, the new function gives the same text as the old one and agrees with the TypeScript parser's comments, in the same time.
- **`child-bundle-import-meta` no longer takes a name in a comment at the end of a line for a use.**

**S17.P37 — Cases left by S17.P1, S17.P5, S17.P10 (2026-12-28).** Landed: items 1, 3 and 4. Item 2 was settled by S17.P36, and `check-css-vars.mjs` does use the shared strippers. The row closes no ledger item, so none is struck.

- **Item 1.** Rule 1 of `gate-hygiene.test.ts` has two more patterns: a line-start expression with no group, and `split('//')` in any quotes. The three samples of the item and two more failed before the change. The wider rule matches no test and no script in the tree, so nothing moved. Two more samples must pass: `split('://')`, and a line that begins with a path.
- **Item 3.** The row to add is three, S17.P40 to S17.P42 in §6, split by folder, because 131 entries are too many for one review. S17.P40 also takes `lineAt`. No entry of `architecture/gate-hygiene.json` is converted here.
- **Item 4.** `folder-store-paths.integration.test.ts` stands in for `enqueueEmbeddingJobsForMountPoint`. Run alone, it printed the message in four runs of four before the change and in none of four after it, and its 34 cases pass. The other real-instance suites without the stand-in were run twice one by one and twice together with three workers, with `--forceExit`: none printed the message, so none is changed. `TESTING_GUIDE.md`, "A real instance", says what to do when one does.

**S17.P38 — Cases left by S17.P11, S17.P5, S17.P10, S17.P3 (2026-12-28).** Landed: all five items. Each planted case that is meant to prove a change failed before it. The phase closes no ledger item, so none is struck. The sharper gates found no live violation.

- **Item 1:** the testing guide says that a bare `Error` has only the message.
- **Items 2 and 3:** `gate-hygiene.test.ts` follows a path through a template, a sum, a constant and `__dirname`. It found five tests it had not seen, all of them there when S17.P5 landed, so that entry's counts are corrected. `job-result-message.test.ts` and `version-guard.test.ts` are now fences, and three tests that run the CLI are in `OTHER_FORM`. The list of debts did not grow.
- **Item 4:** a table that `breakTable` has damaged carries a trigger that does nothing until it is mended. Without it, `DELETE FROM` with no `WHERE` succeeded and cleared the pages of another table's index, which `integrity_check` then named.
- **Item 5:** the write-return gate follows a variable that the callback returns, and `.then`, `.catch` and `.finally`, the parameter of a `then` callback included. No branch in the child's modules turned up.

Departures from the plan:

- **A constant is put in place of its name, by scope,** and not only noted as used. So a package's folder held in a constant does not make its `package.json` count as source, and two tests of one file may use one name for different folders.
- **A path from `__dirname` may end in a part that is not literal,** as a path from the root may. A path that leads into a `__tests__` folder is no source. One that starts from `__dirname` is now exact: `join(__dirname, 'lib', 'x.ts')` is no longer taken for `lib/x.ts`.
- **The check that the child calls the builder is the allowance of a second fence.** `buildJobResultMessage` may be called in `sendJobResult` of `child-entry.ts` alone, and an allowance that matches nothing fails. Both fences search `lib` and `server`.
- **The version guard's check became a fence of its own,** `__tests__/unit/lib/startup/migrations-by-dynamic-import.test.ts`, since that suite replaces `fs`. It covers every `require()` of a migration module in `lib` and `server`, not one file. The check that `version-guard.ts` holds the words `await import` is gone.

**S17.P39 — Cases left by S17.P36 (2026-12-28).** Landed: all three items. The row closes no ledger item, so none is struck. `definedProperties` in `check-css-vars.mjs` strips the comments of a TypeScript file before it collects quoted names; 13 names dropped out (898 to 885), none of them used in a `var()` without a fallback. `renderAlike` normalises with `normaliseValue`, and `splitColors` copies a quoted string, an escaped character and an address with no quotes as text, by one pattern both share (`CSS_LITERAL` in `var-substitute.ts`). `renderAlike` is the only caller of `splitColors`. The recorded snapshots still compare as unchanged. The Gate hygiene row of `workflow.md` now says that no test runs `git grep`, and says nothing of scripts there. The CLI's theme engine bundle (`packages/quilltap/lib/theme-engine.generated.js`) holds `var-substitute.ts`, so it was rebuilt; what the CLI does is unchanged.

Departures from the plan:

- **The planted case brings its own comment.** `--also` now counts a file's definitions as well as its uses, so the test does not rest on the comment about `--color-red-500` in `lib/`. That name was checked once by hand on HEAD: the check passed a file that used it.
- **`check-qt-classes.mjs` had the same fault, and is fixed here.** It collected classes from stylesheets with their comments. `qt-dialog-body` and `qt-dialog-footer` were defined only that way; both are catalogued theme hooks, so nothing in the app was undefined. Its `--also` reads a `.css` file as a stylesheet, as `check-css-vars` does.
- **`check-theme-hooks.ts` had it too, and is fixed here.** A catalogued hook that only a TypeScript comment named counted as in the markup. `lintMarkup` is now given the files without their comments. The gate had nothing to report before or after.
- **Colour names in a string or an unquoted address are no longer read as colours,** so `"red"` and `"#ff0000"` differ, as do `url(red.png)` and `url(#f00.png)`.

Left: a property quoted only in a spec file under `web/` still counts as defined in `check-css-vars.mjs`. Leaving specs out needs the check to know the bound form `[style.--name]` first, because `--qt-glyph-mask` and `--qt-code-editor-marker-line` are seen only through their specs. An HTML comment inside a template still counts as markup in `check-theme-hooks.ts`, because neither stripper knows that form; with those taken out as well, the gate finds nothing today.

**S17.P2 — Each delete closes its own document (2026-12-28).** Landed: `deletes-close-open-documents.test.ts` reads the syntax tree and pairs, call by call, as two fences (`defineFence`): each delete with a closing of its own, each move with a sweep of its own. Its line in `architecture/gate-hygiene.json` is gone. The exceptions are by `file#function`, 28 for deletes and 4 for moves, each with the number of calls it covers. The three planted cases of L302 (the bare form, through `watchRemoval`, and for a move) passed the gate on HEAD, so nothing is struck. As §4 said, no live delete or move lacks its partner, and no production code changed.

Departures from the plan:

- **A partner must also run with the call it serves.** One in another branch does not count, nor one outside a loop for the calls inside it, nor a sweep behind a `return`. `folder-ops.ts` shows why: it moves, sweeps and returns for a database-backed store, and sweeps again further down for a folder, so without the first sweep the second would have been taken for it.
- **What `beforeDocumentDelete` or `watchRemoval` answered must be called after the delete.** Asking closes nothing by itself.
- **Only a function that takes `watchRemoval` can carry it.** In the arguments of `deleteDocument` it would be ignored, so it does not count there, and neither does `watchRemoval: undefined`.
- **Two names are added,** `deleteDocumentResponse` and `renameDocumentResponse`. They are exceptions because the Document Mode routes that call them close and sweep around them. Nothing checked those routes before.
- **A function is found by any name the file gives it,** and when it is handed on without being called (`ids.map(deleteStoredFile)`). A function of the file's own that calls a sweep and moves nothing counts as a sweep (`sweepOpenDocuments` in `folder-ops.ts`).
- **The separate test for `syncMountPoint` is part of the delete fence.**

What the test cannot see: whether a closing or a sweep is given the path that the call deletes or moves, and whether an early `return` between the two is one on which nothing was deleted or moved.

**S17.P4 — One way to the container (2026-12-29).** Landed: rule 3 in `repository-locator.test.ts`, with a stale check. The run-time imports of `lib/database/repositories/index.ts` are the factory's, the child proxy's and the lazy one in `doc-mount-points.repository.ts`. On the old code the case names the four files of §6 and no other, so L304 is not struck. The two text-replacement routes and `seed-initial-data.ts` import the factory, and `restore.ts` imports the error class from its own file. The suites of the routes and of the seeding no longer mock the index, and `architecture/repository-mocks.json` counts two mocks fewer.

Nothing departs from the plan.

What the test cannot see: a computed `import()`, `createRequire`, a specifier that ends in `.js`, and `first-startup/`, which is not among its roots and imports no repository today.

**S17.P9 — Fences for the doors that have none (2026-12-29).** Landed: `__tests__/unit/architecture/door-fences.test.ts` with three fences (`defineFence`): periodic timers, stop signals, and a find followed by a create in a repository method. Each allowance states the number of matches it covers. The third fence starts with the four methods of §5.8 as its baseline. No production code changed. The phase closes no item, so none is struck.

Both timers of §4 are judged and stay. Those in `job-dispatcher.ts` live and die with the job child, and `stopDispatcher` clears them. The one in `temporary-storage.ts` runs only while an archive waits on disk, and touches no database.

Departures from the plan:

- **The timer fence allows 14 functions, with 15 matches,** by `file#function`.
- **The job child's entry is allowed beside `dev-supervisor.ts`.** It is another process too, and it ignores the three signals.
- **A listener whose signal is not a literal counts as one for a stop signal,** because two present listeners name theirs through a constant or a loop variable.
- **`doc-mount-points` `create` is allowed.** It reads every store to refuse a name that is taken, and never answers an existing row.

What the fences cannot see: a `setTimeout` that arms itself again, or `setInterval` under another name; a listener on `process` under another name, or chained after another; and a find or a create that is moved into a helper method or made on the raw collection, as the built-in template seeders do.

**S17.P7 — Stale allowances, first half (2026-12-30).** Landed: ten tests in `api`, `characters`, `chat`, `history` and `wardrobe` are written with `defineFence`, and their lines in `architecture/gate-hygiene.json` are gone. `atlas` and `disguises` had no entry left. The fences found no live violation, and no production code changed. Each stale allowance was shown failing before it was deleted.

Stale allowances removed, eight:

- `content-disposition-chokepoint.test.ts`: `lib/api/content-disposition.ts`.
- `error-body-chokepoint.test.ts`: `lib/api/responses.ts`.
- `default-system-prompt-chokepoint.test.ts`: `lib/schemas/default-system-prompt.ts`.
- `kind-chokepoint.test.ts`: `lib/characters/kind.ts`.
- `vault-chokepoint.test.ts`: `lib/schemas/character.types.ts`, for the list of managed fields.
- `tool-permit-chokepoint.test.ts`: `lib/chat/tool-executor.ts` and `lib/services/chat-message/orchestrator.service.ts`, for a tool loop without an offer.
- `outfit-history-fence.test.ts`: `lib/database/repositories/chat-wardrobe-history.repository.ts`, for rows written by hand.

`chat-type-writer-chokepoint`, `no-context-summary-rows` and `history-chokepoints` had none.

Departures from the plan:

- **Folders that were excused whole are now files with counts:** restore and import in the history and outfit fences, and the project and group stores in the vault fence. The folders that own a table or the vault stay out of the scan, by `exclude`.
- **Checks on one file's text became allowances or behavior cases.** The checks that the executor asks the permit and that the Salon turn takes its offer from the slate are allowances that must match, so `resolveToolPermit` may now be called in `runToolCall` alone. `settle` is asked of `classifyRepositoryMethod`, and the retired row type of `isRetiredChatEventType`. The checks that the repository door writes `chatType` and that both readers call `errorSentence` are gone: `autonomous-room-convert.test.ts`, `api-error-message.test.ts` and `fetch-helpers.test.ts` test what those do. `autonomous-room-convert.test.ts` now asserts every field the door writes, where it asserted half of them.

Left, with their lines on the list:

- **For S2.P11:** `equip-chokepoint-fence.test.ts`, which that phase rewrites.
- **The helper cannot hold the whole test:** `opening-chokepoints.test.ts` has fences with allowances and no stale check, but it also counts the mocks in the route tests, and `defineFence` never scans tests. `web-standard-handlers.test.ts` scans the tests too, and excuses only itself. The row that takes `opening-chokepoints` has to split it or give its case (f) another home.
- **No allowlist without a stale check:** `raw-error-text.test.ts` has its own stale check. `client-action-literals.test.ts` compares URLs with the route registry, and its table is checked both ways. `stream-frames-chokepoint.test.ts` and the last block of `labelled-transcript.test.ts` search for forbidden forms and excuse no file. `vault-paths-client-safe.test.ts` walks an import graph. `readiness-gate.test.ts` and `slot-guidance.test.ts` test behavior and the text of a few named files.

**S17.P8 — Stale allowances, second half (2027-01-01).** Landed in two parts. The first (2026-12-31) moved six tests onto `defineFence`: `journal-mode-chokepoint`, `retired-path-overrides`, `sync/disk-boundary`, `plugin-loader-chokepoint`, `runtime-chokepoint` and the CLI's `cli-chokepoints`; five stale allowances went. The second moves six more: `delete-path-chokepoint`, `mount-chunk-text-chokepoint`, `child-env-chokepoint`, `api-route-versioning`, `one-library-browser` and `provider-badge-door`. Their lines in `architecture/gate-hygiene.json` are gone (112 to 106). The fences found no live violation, and no production code changed. Each stale allowance was shown failing in its fence before it was deleted. The phase closes no item, so none is struck.

Stale allowances removed in the second part, five:

- `delete-path-chokepoint.test.ts`: the links repository, for a link moved by `docMountFileLinks.update`.
- `mount-chunk-text-chokepoint.test.ts`: `migrations/scripts/`, for the text of a chunk.
- `child-env-chokepoint.test.ts`: `server/dev-angular.ts`, which counts as any other caller now that either function of the door is an answer.
- `provider-badge-door.test.ts`: `lib/schemas/plugin-manifest.ts`, which has no `colors` any more.
- `one-library-browser.test.ts`: `server/routes/`, which its scan never read.

**An allowance that matches nothing can mean that the pattern is behind the code.** In `tool-config-owner` the allowances of `lib/plugins/enablement.ts`, `lib/export/ndjson-writer.ts` and `lib/backup/backup-service.ts` matched nothing, and the three files still read every row: they had moved to `readEvery()` and `findEnablementChoicesOrThrow()`, which the pattern, `findAll` and `findAllOrThrow` only, did not know. The pattern now takes every `find…` and `read…` of `pluginConfigs` but the two that read one row, so a finder that is added later is seen too, and the three allowances stay, with their counts. The other stale allowances of both parts were checked for the same, and one more was: the CLI's `download-manager.js`, whose allowance for `fetch(` went in the first part, makes its request with Node's `https`. That fence now sees `get` and `request` of `http` and `https` too, and the allowance is back. Each of the others is for a file that no longer does what its fence forbids, or that was never in the scan.

Departures from the plan:

- **An `exclude` can be stale too, and the helper does not check it.** Every `exclude` of the fences in these folders was measured: how many files it leaves out, and how many matches they hold. Those of hand-written source with no match are gone: `lib/cli-core/` and the repositories in `store-holders-chokepoint`, the repositories in `steps-after-a-change`, `upload-questions-strict` and the fence on a stored file's record, three files in `store-bytes-door`, and `lib/ui` in `malformed-body`. So are those that left out no file at all (`dist/`, `*.spec.ts`, `completion/`, the subfolders of the sync). What stays: the generated CLI bundles, whose source is scanned where it lives; the repositories and the storage backends where they do match; and the list of folders in `runtime-chokepoint`, which is how that fence states its roots.
- **Migrations are named one by one** in `delete-path-chokepoint`, where the folder was excused whole: two shipped ones delete rows of the index. `plugins/dist` is scanned.
- **Three tests keep their form and got the check they lacked.** `reach-chokepoint` had one list of four without it. `source-gates` (on `OTHER_FORM`) now asks that each one reader still reads. In `tool-config-owner` one search is a fence and the other, on plugin names, checks its list by hand.
- **Checks on one file's text.** That the instance lock's probe hands on the environment it was given, and that its callers take theirs from the door, are two fences. That the links repository removes a link's aliases, meta and subjects with it was asserted on its text, and is tested in `doc-mount-remove-link.test.ts`. That a replaced chunk gets a new id is a behavior test on the real repository (`doc-mount-chunks-embedding-roundtrip.test.ts`). That the badge reads the catalogue is tested by `provider-icon.spec.ts`.

Left on the list, with no allowlist that lacks a stale check, for S17.P40 to S17.P42: in `mount-index`, `blob-facade-chokepoint`, `reach-chokepoint`, `store-write-guard-chokepoint`, `text-file-types-door` and `tier-item-folders`; in `plugins`, `provider-door-chokepoint` and `tool-config-owner`; `doc-mount-link-projection` in `database`; in `server`, `pages`, `load-env`, `main-request-path`, `startup-callers` and `vite-only-syntax-guard`; and the other five of `web-gates`. Nothing makes a stale `exclude` fail in a fence written later. Proposed for S17.P42, which finishes the list: `defineFence` refuses an `exclude` that leaves out no match.
- Left: #1689.
