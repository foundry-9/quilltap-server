# Refactor 4.17 — Server layering and process state

**Status:** Complete (Phases 1–2 landed 2026-12-07, Phases 3 to 12 on 2026-12-11; Phase 6's last move landed with Phase 7). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Names six layers for the tree and holds them with a ratchet that can only shrink; breaks the 37-file repository / document-store import cycle and detaches the UI from the server code; puts process-wide state, the "am I the job child" question and the start-up sequence each behind one door. Fixes #474 and #475.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

**Two bugs come from one cause.** Next compiles a source module into more than one server bundle and evaluates each copy separately in the same Node process: in the dev build of 2026-12-07, 1,173 project modules appear in both the `app-route` and the `instrumentation` chunks. A module-level `Map` is therefore one map per copy. `lib/utils/process-singleton.ts` exists for this (bug 235), but nothing requires it.

- #474: `lib/mount-index/watcher.ts` keeps its running watchers in `const watchers = new Map()` and its database-store debounce in another plain `Map`. Start-up starts the watchers in the instrumentation copy; the Scriptorium's API routes stop and restart them through `lib/mount-index/store-admin.ts` in the route copy, whose map is empty, so `stopWatcherFor` returns at `if (!watcher) return`. Reproduced on a scratch instance: a store disabled through the API keeps indexing and enqueuing embedding jobs.
- #475: `lib/logging/transports/file.ts` decides to rotate from a private byte counter that is reset only after about a dozen awaited filesystem calls, and `lib/logger.ts` does not await `transport.write`, so lines logged during a rotation each start another. Every bundle copy also builds its own `FileTransport` with its own counter. Reproduced on a scratch instance: after one rotation `combined.0.log` held eight lines and the 2 MB just rotated was in no file.

**Nobody can tell which way an import may point.** `lib/` has 90 directories and 22 loose files and no stated layering. Measured on 2026-12-07 with a TypeScript-AST import graph of every tracked source file (tests excluded):

| Finding | Measure |
|---|---|
| Files below the UI that import UI code | 14 file edges (`lib/themes` → `components/theme-editor/model.ts`, five imports of `components/ui/icons/icon-registry.ts`, `lib/documents/open-document-in-chat.ts` → `app/salon/[id]/hooks/documentModeApi.ts`, …) |
| Files outside `app/` that import `app/` | 37 file edges; 19 of them are `components/workspace/TabView.tsx` naming every workspace view |
| Static file cycles | 7: 37 files (repositories, character vault, project / group / wardrobe overlays, `lib/mount-index` storage), 9 (`components/providers`), 4 (the logger), 3, 2, 2, 2 |
| In-function `import()` / `require` of a project file that would close a static cycle if hoisted | 47 sites, 38 file edges; 12 sites in `lib/database`, 11 in `lib/mount-index`, 15 in the two job dispatchers |

The 37-file cycle has one hub: `lib/repositories/factory.ts` statically imports `lib/database/repositories/index.ts`, which constructs every repository; seven repositories import vault and overlay modules; 21 files in the cycle import the factory back (19 store and overlay modules for `getRepositories`, `lib/auth/single-user.ts` for `getRepositoriesSafe`, and `lib/repositories/user-scoped.ts`). The lazy imports in `lib/database/repositories/*.repository.ts` (four of them reach the factory, one reaches `./index`) and the six lazy imports of `./folder-paths` in `lib/mount-index/database-store.ts` exist to dodge it.

**The logger imports itself.** `lib/logger.ts` → `lib/logging/transports/index.ts` → `console.ts` / `file.ts` → `lib/logger.ts` (for the `LogLevel` enum). It works because the enum is read only inside method bodies.

**Process role is sniffed by hand.** `process.env.QUILLTAP_JOB_CHILD` is read on 64 lines in 46 files; 11 files define their own private `isJobChild()` (`lib/agent-runs/registry.ts`, `lib/background-jobs/activity-registry.ts`, `lib/embedding/reapply-profile.ts`, `lib/memory/commonplace-mirror.ts`, `lib/memory/admission/{admit,consolidation-writes,rate-ledger,staleness-writes}.ts`, `lib/memory/maintenance/{fold-near-duplicates,run}.ts`, `lib/services/dangerous-content/refusal-ledger.ts`). Two of them also test `typeof process.send`, which appears on 7 lines in 6 files.

**Start-up is one function.** `instrumentation.ts` is 1,250 lines; `register()` is 1,205 of them, with 73 `await import(...)` calls. Order is carried by position only. The 31 `PHASE` labels do not sort: two are "-1", "-0.5b" runs after "0", "3.2" after "3.25", and five more blocks have no label.

**Smaller leftovers.** `lib/images-v2.ts` and `lib/chat-files-v2.ts` have no v1. `lib/services` (125 files) is imported from 13 domain directories (45 imports; `lib/memory` alone 18), most often for two pure readers of a chat's Concierge state.

## 2. Goal

- A layer map, `architecture/layers.json`: core → data → domain → orchestration → api → ui, every top-level entry of `lib/` plus `app/`, `components/` and `hooks/` assigned. An import may only point to its own layer or a lower one, and nothing outside `app/` imports `app/`.
- A ratchet: a Jest architecture test against `architecture/baseline.json`, which may only lose entries, and ESLint `no-restricted-imports` blocks generated from the same map.
- No static file cycle in the repository / document-store code; no UI code reachable from below the UI; `TabView` given its views.
- Module-level mutable state in server code goes through `processSingleton`, or is on a reviewed allowlist with a reason. One file transport per process.
- One runtime-role module, `lib/process/runtime.ts`.
- Start-up as an ordered phase table run by one runner, in the same order as today.
- No logger cycle; no `-v2` file names.

## 3. Non-goals

- Keyed locks, single-flight and cache helpers: [the shared-utilities spec](refactor-4-17-shared-utilities.md). This spec converts the existing locks to `processSingleton` as they are; that spec may later swap them to its helper, which must itself hold state through `processSingleton`.
- Wiring the architecture test and lint into CI and `/commit`: [the gates spec](refactor-4-17-gates-and-tooling.md) (§7 says what must run).
- API request and response types: [the API-contract spec](refactor-4-17-api-contract.md). This spec only places its registry, `lib/api/contract/`, in the data layer by path rule (§5.1), so routes, client code and the CLI generator may all import it. Data is the lowest layer that allows its `lib/schemas` imports.
- The body of the `plugin-updates` start-up phase and the plugin registries' state (`lib/startup/plugin-initialization.ts` `initializationPromise`, `initialized`): [the plugin-contract spec](refactor-4-17-plugin-contract.md).
- Tab titles and the address bar: [the workspace-navigation spec](refactor-4-17-workspace-navigation.md). The view map of §5.8 is where a per-kind title resolver would sit; this spec moves rendering only.
- No internal packages under `packages/`. No sub-order among domain directories. No `onHost` helper for the five "if child, call the host, else run here" forks in `lib/memory`; the predicates of §5.5 make it a later small change.
- Fixing the 257 layer violations that stay in the baseline. Each later spec that touches a directory removes its own entries.

## 4. Known state

**Verified** (read in the code, or measured on 2026-12-07 by rebuilding the import graph from `HEAD`):

- #474 and #475 reproduced on a scratch instance; root causes read in `watcher.ts` and `file.ts`.
- The job child already forwards log records to the parent: `child-entry.ts` calls `installChildLoggerTransport()`, which swaps in `ParentChannelTransport`, and `processor-host.ts` replays each `log` message through the parent's logger. But `lib/logger.ts` builds its transports when the module is evaluated, so the child constructs a `FileTransport` first (it runs `mkdir`, the stray-file purge and two `stat`s on the parent's log directory) and writes any record logged while `child-entry.ts`'s imports evaluate.
- Every count in §1 and in the tables below.
- `lib/database/repositories/keyed-write-chain.ts` (now `lib/utils/keyed-lock.ts`, shared-utilities Phase 3) already keeps its chains in `processSingleton`, so the per-copy repository containers are not a locking problem.
- The edge-safety test (`__tests__/unit/instrumentation-edge-safety.test.ts`) requires every dynamic import in `instrumentation.ts` to sit under the literal `process.env.NEXT_RUNTIME === 'nodejs'` test.
- A synchronous `require()` of an async module in the bundler's server graph returns an unpopulated exports object, and `migrations/lib/database-utils` became async by importing `instance-lock.ts` (bug 65, `CHANGELOG_V4.8.md`). The repository container reaches `instance-lock.ts` through the SQLite backend, so it is treated as async too; that last step is inferred, not measured.

**Traced, not reproduced** (each gets a failing test before its fix; strike it if the test passes on `HEAD`):

- Per-copy locks that are not shared: `lib/mount-index/store-file.ts` `reservedBlobPaths`, `lib/mount-index/sync/index.ts` `inFlight`, `lib/services/chat-message/compression-cache.service.ts` `persistLocks`, `lib/themes/drafts/operations.ts` `queues`, `lib/themes/drafts/service.ts` `createChain`, `lib/services/dangerous-content/refusal-ledger.ts` `switchChecks`, `lib/embedding/reapply-profile.ts` `inFlight`.
  - Phase 4 (2026-12-11): the two-copy tests for `reservedBlobPaths`, `sync` `inFlight` and `reapply-profile` `inFlight` failed on `HEAD`, so none is struck. `persistLocks`, `queues`, `createChain` and `switchChecks` were already on `createKeyedLock` (shared-utilities Phase 3) when Phase 4 began; `keyed-lock.test.ts`'s two-copy case covers them, and they got no test of their own.
- Module duplication in a production (`standalone`) build was not inspected. The conversions are correct either way.

## 5. Design

### 5.1 The layer map

`architecture/layers.json` holds the layer order, one entry per top-level name under `lib/`, the path rules and the deliberate lazy imports (§5.3). A file's layer is decided in this order: a path rule, then its `lib/` entry, then its root.

| Layer | May import | Members |
|---|---|---|
| core | core | `utils`, `error-utils.ts`, `promise-timeout.ts`, `format-time.ts`, `env.ts`, `paths.ts`, `paths/`, `logger.ts`, `logging/`, `host-rewrite.ts`, `net/`, `encryption.ts`, `process/`, `process-lifecycle.ts`, `char-insert/`, `smart-typography/`, `punctuation-lint/`, `slash-commands/`, `doc-references/`, `constants/`, `templates/`, `autosave/`, `avatar-styles.ts`, `validation/`, `stubs/`, `fetch-helpers.ts`, `icons/` (new) |
| data | core, data | `schemas/`, `database/`, `repositories/`, `instance-settings/`, `auth/`, `realtime/`, `query/`, and by path rule `lib/api/contract/**` (spec 9) |
| domain | ≤ domain | `api-keys`, `atlas`, `characters`, `chat-documents`, `concierge` (new, §5.9), `disguises`, `doc-edit`, `documents`, `dynamic-backgrounds`, `embedding`, `file-storage`, `files`, `folder-browser`, `foundry`, `groups`, `help`, `help-guide`, `help-search.ts`, `help-search.types.ts`, `image-gen`, `images.ts`, `chat-files.ts` (both `-v2` until Phase 5), `inventory`, `llm`, `log-entries`, `markdown`, `memory`, `mount-index`, `navigation`, `photos`, `plugins`, `post-office`, `progressions`, `projects`, `prompts`, `research`, `roleplay-templates`, `scenarios`, `scriptorium`, `settings`, `sillytavern`, `state`, `subprompts`, `tags`, `terminal`, `themes`, `tokens`, `wardrobe`, `workspace` |
| orchestration | ≤ orchestration | `agent-runs`, `background-jobs`, `backup`, `brahma-console`, `calliope`, `cascade-delete.ts`, `chat`, `console-engine`, `export`, `help-chat`, `import`, `pascal`, `progress`, `scenario-builder`, `search-replace`, `services`, `startup`, `storyteller`, `tools` |
| api | ≤ api | `lib/api/` (except `contract/`), `lib/system-tools/`, `app/api/`, and by path rule any `lib/**/routes/**`, `lib/**/*-route.ts`, `lib/**/*-routes.ts`, `lib/**/*-route-factory.ts` |
| ui | anything | `app/` outside `app/api/`, `components/`, `hooks/`, `lib/hooks/`, `lib/spellcheck/`, `lib/text-replacement/`, `lib/mentions/`, `alert.tsx`, `toast.tsx`, `chat-utils.ts`, `clipboard-utils.ts`, `download-utils.ts`, `share-utils.ts` |

Outside the map, unchecked in both directions: `instrumentation.ts`, `server.ts`, `proxy.ts`, `migrations/`, `scripts/`, `packages/`, `plugins/`, `first-startup/`, `types/`, tests.

Rules: (1) an import of any kind (static, `export … from`, type-only, lazy `import()` or `require`) may not point to a higher layer; (2) nothing outside `app/` imports from `app/`. Domain directories may import each other; their cycles are handled by the cycle list, not by an order. A new top-level entry under `lib/` fails the test until it is assigned. The contested rulings are in §8.

### 5.2 The ratchet

`architecture/baseline.json`, one entry per line, sorted, keyed by file edge (never by line number, which drifts):

```json
{
  "$comment": "Import debts measured against architecture/layers.json. Entries may only be removed.",
  "layer":            [{ "from": "lib/memory/...", "to": "lib/services/...", "fromLayer": "domain", "toLayer": "orchestration" }],
  "appLeaf":          [{ "from": "components/workspace/TabView.tsx", "to": "app/salon/[id]/SalonView.tsx" }],
  "staticCycles":     [["lib/logger.ts", "lib/logging/transports/console.ts", "..."]],
  "lazyCycleDodges":  [{ "from": "lib/mount-index/database-store.ts", "to": "lib/mount-index/folder-paths.ts" }]
}
```

Counts on `HEAD`: `layer` 257 file edges from 167 files (187 static, 37 lazy, 33 type-only; by pair: domain → orchestration 140, data → domain 68, data → orchestration 17, domain → api 9, orchestration → api 7, domain → ui 7, orchestration → ui 6, data → api 2, api → ui 1); `appLeaf` 37; `staticCycles` 7; `lazyCycleDodges` 38 file edges (47 sites), less the dispatcher entries of §5.3. Re-measure when Phase 2 lands; these are the starting values, not targets.

**`__tests__/unit/architecture/layering.test.ts`** lists `lib/`, `app/`, `components/` and `hooks/` through the gates spec's shared walker (`__tests__/helpers/source-tree.ts`), parses imports with the TypeScript compiler API in `__tests__/helpers/import-graph.ts` (about 2.5 s for the whole tree), and fails on: a violating edge or `app/` import not in the baseline (naming file, target and both layers); a baseline entry that no longer occurs ("delete this line"); a static strongly-connected component that is not a subset of a baseline cycle; a lazy import that closes a static cycle and is neither in `lazyCycleDodges` nor in `lazyByDesign`; an unassigned `lib/` entry.

**Removing entries.** A phase fixes imports; the test then fails listing the stale entries verbatim; the phase deletes them and commits the shorter baseline with the change. The review sees only deletions. The baseline is a JSON file rather than a literal in the test (the gates spec's usual shape) because ESLint reads it too.

**ESLint.** `eslint.config.mjs` reads `layers.json` and `baseline.json` (`readFileSync` + `JSON.parse`) and generates one block per layer below ui: `files` = the layer's globs, `ignores` = baseline `from` files of that layer, `no-restricted-imports` `patterns` = `@/lib/<entry>` and `@/lib/<entry>/**` of every higher entry plus `@/components/**`, `@/app/**`, `@/hooks/**`; plus one block forbidding `@/app/**` in `components/`, `hooks/` and `lib/`. ESLint sees only static `import` and `export … from` at directory granularity: it is the editor's fast signal; the Jest test is the gate. The generated blocks go **before** the existing `lib/char-insert` and `lib/smart-typography` blocks, so those stricter rules keep winning for their files.

### 5.3 The cycles

**UI ↔ server (Phases 6–8).** Every edge in the two lists of §1, cut by moving code to the layer that uses it:

| Move | Edges removed |
|---|---|
| `components/ui/icons/icon-registry.ts` (no imports) → `lib/icons/registry.ts`; update its importers and `scripts/generate-icon-css.ts` | 5 |
| `components/theme-editor/model.ts` → `lib/themes/editor-model.ts`, with the `ThemePreview` type it imports; `THEME_FEATURE_ATTRIBUTES` → `lib/themes/feature-attributes.ts` | 3 |
| `ALL_SEARCH_TYPES` and its types (`components/search/types.ts`) → `lib/schemas/search.types.ts` | 1 |
| The chat PATCH zod schemas (`app/api/v1/chats/[id]/schemas.ts`) → `lib/api/contract/schemas/` if spec 9 has created it, else `lib/schemas/` | 1 (+1 app-leaf) |
| Types imported by `lib/chat/turn-manager/turn-order.ts`, `lib/services/home-data.service.ts`, `lib/search-replace/search-replace-service.ts` → beside their lib importer | 3 |
| `lib/chat/use-patch-chat.ts` → `lib/hooks/`; `lib/documents/open-document-in-chat.ts` → `lib/hooks/` | 2 |
| `lib/query/QueryProvider.tsx` → `components/providers/` | 0 (keeps `lib/query` free of React) |
| Shared files under `app/salon/[id]/{hooks,components}`, `app/aurora/[id]/{hooks,types.ts}`, `app/salon/[id]/types.ts`, `app/prospero/components` (`CreateProjectDialog`) that `components/` imports → `components/chat/…`, `components/characters/…`, `components/projects/…`; the `RunToolModal` type from `app/api/v1/tools/route.ts` → the same data-layer home | 17 app-leaf |
| `TabView` view map injected (§5.8) | 19 app-leaf |

Afterwards no file below ui imports ui and `appLeaf` is empty; the ESLint `@/app/**` block loses its `ignores`.

**Repository / document-store knot (Phase 12).** Split the factory into a locator and a composition root:

- `lib/repositories/locator.ts` (new, data): `getRepositories()` and `getRepositoriesSafe()` as they are today (dry-scope wrap, cached container, the child-proxy `require`, the migration wait), building the container with a builder registered by `provideRepositoryBuilder(fn)`. With no builder it throws `RepositoriesNotComposedError` naming the fix. It imports `@/lib/database/repositories` for types only.
- `lib/repositories/factory.ts` keeps its 552 importers unchanged: it statically imports `@/lib/database/repositories`, registers the builder when evaluated, and re-exports the locator's functions and `user-scoped`'s.
- The 19 store and overlay modules in the cycle that call `getRepositories()` (`lib/characters/vault/{hydrate,items,scaffold,write}.ts`, `lib/database/document-store-overlay.ts`, `lib/{groups/group-store,projects/project-store}/overlay.ts`, `lib/mount-index/{character-vault,database-store,ensure-official-store,ensure-owner-store,folder-paths,item-folder-ops,mount-chunk-cache,store-write-guard,vault-projection}.ts`, `lib/wardrobe/vault-{readers,sync,writes}.ts`), plus `lib/auth/single-user.ts` and `lib/repositories/user-scoped.ts`, import from the locator.
- Repository code that reaches the container: `chats.repository.ts` (two sites), `doc-mount-blobs.repository.ts`, `doc-mount-folders.repository.ts:74` and `doc-mount-points.repository.ts` (`./index`) become static imports of the locator.
- Then hoist to static imports: `database-store.ts` → `./folder-paths` (six sites), `doc-mount-folders.repository.ts` → `database-store`, `wardrobe.repository.ts` → `shared-wardrobe`, `wardrobe/vault-writes.ts` → `general-wardrobe`.
- `jest.config.ts` and `jest.integration.config.ts` map `@/lib/repositories/locator` to `__mocks__/repositories-locator.ts`, which re-exports both functions from `@/lib/repositories/factory`, so the 357 test files that mock the factory keep driving the store modules unchanged. The locator's own test imports it by relative path.

Simulated on the 2026-12-07 graph: the 37-file cycle and the factory ↔ `user-scoped` pair disappear and no new cycle forms; cycle-dodging lazy sites drop from 47 to 32. The repositories' static imports of vault and overlay modules stay as `layer` baseline entries (data → domain); this spec does not move them.

Not done, and why: an injected overlay port still needs a composition root that imports both sides, which closes the same cycle; a lazy `require` of the container hits bug 65.

**Lazy imports after the cut.** Of the 32: 15 sites in `lib/background-jobs/host/{host-rpc-dispatcher,job-dispatcher}.ts` are load-on-demand switches, and `sqlite/client.ts` → `child-client.ts`, the locator → child proxy and `components/settings/cards.tsx` → `providers-card.tsx` are deliberate; all go into `lazyByDesign` with a reason. `chats.repository.ts` → `console-engine/attachments`, `terminal/pty-manager` and `conversation-summary-vault-bridge` stay lazy with a one-line reason comment (they keep `node-pty` and host-side bridges out of everything that loads repositories). The rest stay in `lazyCycleDodges` for later work.

**Logger (Phase 5).** `lib/logging/level.ts` holds `LogLevel` and `LOG_LEVELS`; the transports and `base.ts` import it; `lib/logger.ts` re-exports `LogLevel`, so none of its 645 import lines in `lib/` change. The 4-file cycle goes.

### 5.4 Process-wide state

**Rule.** In server code (every `lib/` file outside the ui layer and without `'use client'`), module-level mutable state is held through `processSingleton(key, create)`, keyed `'<area>.<name>'`. It covers top-level `let`; top-level `Map`, `Set`, `WeakMap`, `WeakSet`, `EventEmitter` or array values that the file mutates; and top-level instances of project classes. The rule applies to all server code, not only to modules shown to be compiled twice: 1,173 are, and which ones changes with every import.

**Held by** `__tests__/unit/architecture/module-state.test.ts` and `architecture/module-state-allowlist.json` (`{ file, name, reason, note }`, reasons: `constant-after-init`, `memo-cache`, `job-child-only`, `already-process-wide`, `per-copy-by-design`, `owned-by:<spec file>`). A new item fails until it goes through `processSingleton` or is listed with a reason; a stale entry fails.

**Inventory on `HEAD`:** 71 items in 50 files.

| Disposition | Items |
|---|---|
| Phase 1 | `mount-index/watcher.ts` `watchers`, `databaseStoreDebouncers` (#474); the file transport (#475, §5.6) |
| Phase 4: locks, single-flights, debounces, watchers | `file-storage/watcher.ts` `watcher`, `pendingUnlinks`; `mount-index/store-file.ts` `reservedBlobPaths`; `mount-index/sync/index.ts` `inFlight`; `compression-cache.service.ts` `compressionCache`, `persistLocks`; `refusal-ledger.ts` `switchChecks`; `embedding/reapply-profile.ts` `inFlight`; `help/help-doc-sync.ts` `reconcilePromise`; `themes/drafts/operations.ts` `queues`; `themes/drafts/service.ts` `createChain`; `scriptorium/cold-chunk-reembed.ts` `lastScanAt` |
| `owned-by:refactor-4-17-plugin-contract.md` | `startup/plugin-initialization.ts` `initializationPromise`, `initialized` |
| Allowlisted (55) | memo and TTL caches (`llm/pricing-fetcher.ts` ×5, `memory/time/calendar.ts` ×3, `gatekeeper.service.ts` `classificationCache`, `themes/drafts/service.ts` `fontFactsCache`, `servedCache`, `memory/recall/replay.ts`, …); constants built once (`regexp-function.ts`, `validation/qtap-schema-validator.ts`, the dynamic `require` handles, warn-once sets, …); child-only (`child-repositories-proxy.ts`, `plugin-readiness.ts`, `child-client.ts`, `host-rpc-client.ts`); state already on `globalThis` (the six plugin registries, `themeRegistry`, `memoryIndex`); per-copy by design (the repository containers and caches, `fileStorageManager`, `logger`, whose file transport is shared) |

Converting a `let` wraps it: `const state = processSingleton('embedding.reapplyProfile', () => ({ inFlight: Promise.resolve() }))`.

### 5.5 The runtime-role module

`lib/process/runtime.ts` (core, no imports, safe in the browser and the child):

```ts
export type RuntimeRole = 'server' | 'job-child' | 'browser'
export function isJobChild(): boolean            // QUILLTAP_JOB_CHILD === '1', read at each call
export function hasParentChannel(): boolean      // typeof process.send === 'function'
export function isJobChildWithParent(): boolean  // both; what agent-runs and activity-registry test today
export function runtimeRole(): RuntimeRole
export function jobChildEnvironment(): Record<string, string>  // { QUILLTAP_JOB_CHILD: '1' } for the fork
```

Reads stay at call time, because tests set the variable per case. All 64 lines in 46 files move to it; the 11 private copies are deleted; `processor-host.ts` forks with `{ ...process.env, ...jobChildEnvironment() }`. `typeof process.send` in `child-entry.ts`, `host-rpc-client.ts`, `parent-channel.ts` and `logger.ts` becomes `hasParentChannel()`.

Left alone: `process.env.NEXT_RUNTIME === 'nodejs'` stays literal in `instrumentation.ts` (the bundler drops Edge code only behind that literal), and `typeof window` stays (12 lines; an SSR guard, not a process role).

`__tests__/unit/lib/process/runtime-chokepoint.test.ts` fails on `process.env.QUILLTAP_JOB_CHILD`, `process.env['QUILLTAP_JOB_CHILD']`, a `QUILLTAP_JOB_CHILD:` key or `typeof process.send` in `lib/`, `app/` and the root entry files outside `runtime.ts`. Comments may name the variable.

### 5.6 The log transport (#475)

- `getFileTransport(dir, maxFileSize, maxFiles)` in `file.ts` returns `processSingleton('logging.fileTransport:' + path.resolve(dir), …)`; `initializeTransports()` uses it. One transport per directory per process, whatever the number of bundle copies.
- Writes go through one serial queue per stem (`combined`, `error`); an error line is queued on both. The logger still does not await; order within each file is kept.
- Before rotating, the queue `stat`s the active file. If the real size plus the line fits, it resyncs the counter and appends. A rotation request for a file that has just been rotated does nothing.
- Rotation itself (shift, then rename to `.0`) is unchanged.
- In the job child, `initializeTransports()` returns only the parent-channel transport (lazily required, as `installChildLoggerTransport` does), so the child never opens or purges the log directory, and records logged while its imports evaluate also go to the parent. `installChildLoggerTransport` stays.

Two processes: only the server parent writes `combined.log` and `error.log`; the child sends records over IPC; the CLI only reads. The design does not make two writing processes safe and does not claim to; the test of §7 asserts the child builds no file transport. `docs/developer/BACKGROUND_JOBS_CHILD.md` already says the parent owns "the only file logger"; Phase 1 makes that true from the child's first line.

### 5.7 Start-up as a phase table

`lib/startup/phases/types.ts`:

```ts
export interface StartupPhase {
  id: string                                  // kebab-case, unique
  roles: readonly ('server' | 'job-child')[]  // required; no default
  needs?: readonly string[]                   // ids that must come earlier; checked, never used to sort
  onError: 'propagate' | 'fail-startup' | { level: 'warn' | 'error'; message: string }
  progress?: { rawLabel: string; prettyLabel?: string; statePhase?: StartupPhaseName }
  run(ctx: StartupContext): Promise<void | 'halt'>
}
```

- `lib/startup/phases/server.ts` exports `SERVER_STARTUP_PHASES`; the array order is the run order. `lib/startup/phases/child.ts` exports the child's two steps (`connect-databases`, `load-plugins`, `roles: ['job-child']`, `onError` error-level with today's messages); `initializeChildRuntime` keeps its signature and runs them.
- `lib/startup/run-phases.ts` holds `runServerStartup()` and re-exports `runStartupPhases(phases, role, ctx?)`, which lives in `lib/startup/phases/runner.ts` so the job child (bundled whole) imports the runner without the server's table. It runs, in order, each phase whose `roles` include `role` (a skipped phase logs at debug); sets the declared progress label and `startupState` phase first; logs `Startup phase started` / `finished` (id, duration) at debug once the logger is loaded, before that to the console; on `'halt'` stops and leaves the server up; on a throw applies `onError`. `fail-startup` is today's bottom `catch`: log "Fatal error initializing services", `setError`, phase `failed`, publish `subsystem:errored`, stop.
- `StartupContext` carries `logger`, `startupState`, `startupProgress` (set by `boot-progress`), the three settle promises (`vaultBackfillSettled`, `mountScanSettled`, `fileReferencesSettled`), `dataDirectories` (`platform` and `baseDir`, from `ensure-data-directories` for `copy-legacy-data`) and `errorLogContext` (the `context` of the runner's error lines: `'instrumentation.register'` on the server, none in the child).
- `instrumentation.ts` shrinks to `register()` → `if (process.env.NEXT_RUNTIME === 'nodejs') { const { runServerStartup } = await import('./lib/startup/run-phases'); await runServerStartup() }`. `exitAfterFailedStartup` moves to `lib/startup/`. The unlock route keeps calling `register()`.
- The table module imports types only (and `lib/error-utils.ts`, which imports nothing), and each `run` keeps its `await import()`: `provision-db-key` must finish before the logger and `env` are loaded.
- Neutrality: one of today's `try` blocks is one phase (never split, never merged), so a throw stops or continues the same work as before. Blocks inside the main `try` with no `catch` of their own split freely, because the runner's `fail-startup` stops the sequence as that `try` did. Fire-and-forget phases start their work and return without awaiting it, as today. `schedulers-and-watchers` stays one phase, because a throw in it skips the rest of that block today.

| # | id (today's label) | Does | needs (reason in today's comments) | onError | progress / state |
|---|---|---|---|---|---|
| 1 | `materialize-cloud-files` (-1) | rehydrate `data/` files | — | propagate (own catch, console) | — |
| 2 | `provision-db-key` (-0.5a) | `.dbkey`, legacy pepper | 1 | propagate | — |
| 3 | `boot-progress` | load logger and state; set the migrations-pending flag; move the pepper state | 2 | propagate | in `run`: `subsystem:booting` |
| 4 | `locked-mode-gate` | halt when locked; else log "Server starting" | 3 | propagate | in `run`: `subsystem:locked` / `locked` |
| 5 | `enforce-single-user` (-1) |  | 4 | propagate | — |
| 6 | `refuse-retired-db-paths` (-0.9) |  | 5 | fail-startup | — |
| 7 | `ensure-data-directories` (0) |  | 6 | fail-startup | — |
| 8 | `claim-instance-lock` (0) | claim, halt on conflict, `registerStartupTeardown` | 7 | fail-startup | — |
| 9 | `copy-legacy-data` (0) |  | 8 | fail-startup | — |
| 10 | `encrypt-databases` (-0.5b) |  | 8, 9 | fail-startup | — |
| 11 | `version-guard` (0.5) | halt when blocked | 10 | fail-startup | — |
| 12 | `daily-db-optimize` (0.75) |  | 11 | error | — |
| 13 | `run-migrations` (1) | migrate; exit on failure; store version | 11, 12 | fail-startup | `subsystem:migrations:start` / `migrations` |
| 14 | `repair-text-embeddings` (1.1) |  | 13 | warn | — |
| 15 | `mark-migrations-settled` | clear the migrations-pending flag | 13 | fail-startup | — |
| 16 | `plugin-updates` (1.5) | spec 1 changes the body | 13, 15 | fail-startup | `subsystem:plugin-updates:start`, "Polishing the plugin brass" / `plugin-updates` |
| 17 | `initialize-plugins` (2) |  | 16, 15 | fail-startup | in `run`: `subsystem:plugins:start` / `plugins` |
| 18 | `file-storage` (3) |  | 13 | fail-startup | in `run`: `subsystem:file-storage:start` / `file-storage` |
| 19 | `verify-structural-tables` (3.1) |  | 13 | warn | — |
| 20 | `settle-interrupted-store-work` (3.12) |  | 19 | warn | — |
| 21 | `seed-initial-data` (3.15) |  | 18, 19, 20 | warn | `subsystem:seeding` / `seeding` |
| 22 | `reconcile-filesystem` (3.25) |  | 18 | warn | — |
| 23 | `character-vault-backfill` (3.2) | fire-and-forget chain | 20 | warn | — |
| 24 | `mount-point-scan` (3.3) | fire-and-forget, two passes | 22 | warn | — |
| 25 | `reap-orphaned-store-children` (3.3b) |  | 13 | warn | — |
| 26 | `project-store-backfill` (3.4a) |  | 20 | warn | — |
| 27 | `rekey-project-roleplay-templates` |  | 26 | warn | — |
| 28 | `project-scenarios` (3.4) |  | 26 | warn | — |
| 29 | `group-store-backfill` (3.4b) |  | 20 | warn | — |
| 30 | `group-scenarios` (3.4b) |  | 29 | warn | — |
| 31 | `general-scenarios-folder` |  | 20 | warn | — |
| 32 | `general-state-file` |  | 20 | warn | — |
| 33 | `settle-legacy-file-references` (3.4c) | fire-and-forget after 23 and 24 settle | 23, 24 | fail-startup | — |
| 34 | `schedulers-and-watchers` (3.5) | schedulers, processor, both watchers, drain | 17, 18 | warn | — |
| 35 | `reconcile-conversation-rendering` (3.6) | fire-and-forget | 34 | warn | — |
| 36 | `reconcile-chat-message-fts` (3.65) |  | 13 | warn | — |
| 37 | `reconcile-help-docs` (3.66) |  | 13 | warn | — |
| 38 | `reconcile-embedding-dimensions` (3.7) | fire-and-forget | 37 | warn | — |
| 39 | `builtin-refit-check` (3.8) | fire-and-forget | 38 | warn | — |
| 40 | `mark-ready` (4) |  | 38 | fail-startup | in `run`: `subsystem:ready` / `complete` |
| 41 | `track-background-settling` (4.5) | UI gate, 5-minute cap | 23, 24, 33 | fail-startup | — |

`warn` means `{ level: 'warn', message: <today's message> }` and `error` `{ level: 'error', … }`, logged with `context: 'instrumentation.register'` as today. "in `run`" marks a label the phase sets itself, because the block loads a module first, does something between the state phase and the label, sets them conditionally, or loads the progress publisher; the runner sets a declared `progress` (state phase, then label) only for `run-migrations`, `plugin-updates` and `seed-initial-data` (S10.P11). Rows 15 and 33 were added after 2026-12-07 (S1.P16, S7.P4). Every `PHASE` comment number is dropped; `docs/developer/` and code comments that cite "Phase 3.3" and the like (for example `lib/mount-index/watcher.ts`) name the id instead.

### 5.8 `TabView` takes its views

`components/workspace/view-map.ts` declares `type WorkspaceViewMap = { [K in TabKind]: (tab: WorkspaceTab) => ReactNode }` and a `WorkspaceViewsProvider` context. `app/workspace/views.tsx` builds `WORKSPACE_VIEWS` (today's `renderView` switch, `CharacterTab` with it); `app/workspace/page.tsx` wraps `WorkspaceHost` in the provider. `TabView` renders `views[tab.kind](tab)`. The mapped type makes a missing kind a compile error, where today's `default` returns `null`. `components/` then names `app/` nowhere.

### 5.9 `lib/services` is orchestration

Stated in `docs/developer/rules/platform.md`: `lib/services` composes domains; a domain directory never imports it. The first cut: `lib/services/dangerous-content/resolver.service.ts` and `chat-override.ts` import only schemas and are what most domain code wants from it; they move to `lib/concierge/` (domain). That removes 11 `layer` entries (measured on `HEAD`'s graph). Later work moves `turn-transcript.ts`, `llm-logging.service.ts` and the host-notification kinds the same way.

### 5.10 Renames

`lib/images-v2.ts` → `lib/images.ts`; `lib/chat-files-v2.ts` → `lib/chat-files.ts`; their tests drop `-v2` from their names; the six `jest.mock` paths and the `DDL.md` mention follow. Migration scripts (`align-about-character-id-v2.ts`) keep their names: migration ids are ledgered.

### 5.11 Documentation

- `docs/developer/rules/platform.md` gains "Layers", "Process-wide state", "Runtime role" and "Start-up phases".
- The CLAUDE.md table row for `platform.md` names them.
- `BACKGROUND_JOBS_CHILD.md` gets the runtime module and the child's transport.
- `rules/themes.md`, `THEME_DEVELOPMENT.md` and `ICON_INVENTORY.md` get the icon registry's path.
- No schema, migration, export, backup or help-page change: nothing user-visible moves except the two bug fixes, which restore documented behaviour (`help/mount-points.md`: "the store is switched off").

## 6. Phases

Every phase is one PR and leaves the tree releasable. The neutral phases are proven by `npx tsc`, `npm run lint`, the full unit and integration suites, and the architecture test, where the only baseline change is deleted lines. No phase touches `packages/`, `plugins/` or `migrations/`; no hard stop applies. If [the instance-core spec](refactor-4-17-instance-core.md)'s generated CLI core includes a moved module, its `--check` (in lint) says to regenerate.

1. **#474 and #475.**
   - What: §5.4's two watcher maps through `processSingleton`, and §5.6. Files: `lib/mount-index/watcher.ts`, `lib/logging/transports/file.ts`, `lib/logger.ts`. The logger's child check reads the variable directly here; Phase 3 moves it.
   - Verify: tests in §7, then on V4test (disable a folder-backed store, change a file, expect "Mount watcher stopped" and no follow-up; run with a small `LOG_FILE_MAX_SIZE` and debug logging and check every backup is close to the limit).
   - Not neutral. CHANGELOG, citing both issues.
2. **Layer map and ratchet** (§5.1–5.2).
   - Files: `architecture/{layers,baseline}.json`, `__tests__/helpers/import-graph.ts`, `__tests__/unit/architecture/layering.test.ts`, `eslint.config.mjs`, `platform.md` "Layers".
   - Before: the gates spec's Phase 3 (the shared walker); and its Phase 1, so the test runs on pull requests.
   - Neutral: no runtime file changes.
3. **Runtime-role module** (§5.5). The 46 files, the chokepoint test, `BACKGROUND_JOBS_CHILD.md`. Neutral.
4. **Process-wide state** (§5.4). The 12 conversions, the allowlist and its test, `platform.md` "Process-wide state". Each traced lock first gets a two-copy test (§7). Neutral except where two copies used to diverge.
5. **Logger level and renames** (§5.3 logger, §5.10). `lib/logging/level.ts`, the transports, `lib/logger.ts`, the two renames and their importers. `staticCycles` loses the logger. Neutral.
6. **UI cut, part 1.** The `lib` → ui moves in §5.3's table: icons, theme-editor model, search types, chat PATCH schema, type moves, the two client helpers, `QueryProvider`. The docs that name the icon registry. Deletes the 14 `layer` entries whose target is ui, the `patch-chat` → route-schema entry, and 1 `appLeaf`. Neutral.
7. **UI cut, part 2.** The shared `app/` files → `components/`, and the `RunToolModal` type. Deletes 17 `appLeaf` entries. Neutral.
8. **`TabView` view map** (§5.8). Deletes the last 19 `appLeaf` entries; the ESLint `@/app/**` block loses its `ignores`. Neutral; check every tab kind opens on V4test.
9. **`lib/services` and the Concierge readers** (§5.9). Deletes 11 entries. Neutral.
10. **Start-up trace.** A `startupTrace('<id>')` debug line at the start of each of the 39 blocks in today's `instrumentation.ts`, nothing else. On V4test with `LOG_LEVEL=debug`, record the ordered trace ids, the progress events (`recentEvents` from `GET /api/v1/system/startup-status` once start-up is done) and every `context: 'instrumentation.register'` message. Do this for a normal start, a locked start followed by unlock, and a start with a deliberately failing optional phase. Neutral.
11. **Phase table** (§5.7). `lib/startup/phases/*`, `run-phases.ts`, `instrumentation.ts`, `child-startup.ts`, `platform.md` "Start-up phases". Proof: the three recordings from Phase 10 repeat exactly, with each trace line replaced by the runner's `Startup phase started` line for the same id; the edge-safety test passes unchanged. Neutral.
12. **The repository knot** (§5.3). `lib/repositories/{locator,factory,user-scoped}.ts`, the 19 store modules, `single-user.ts`, the five repository sites, the four hoists, `__mocks__/repositories-locator.ts`, both Jest configs. `staticCycles` loses the 37-file entry; `lazyCycleDodges` shrinks to §5.3's remainder. Neutral.
    - Risk: a bundle copy that reaches a store module without having loaded the factory would throw `RepositoriesNotComposedError`. Every caller found by reading imports the factory.
    - Extra check: on V4test with a production build (`npm run build`, then start), open a chat, edit a character, write and delete a document in a database store, run a background job.

## 7. Tests and gates

| Test | Phase | Asserts |
|---|---|---|
| `__tests__/unit/lib/mount-index/watcher-process-wide.test.ts` | 1 | two `jest.isolateModules` copies of `watcher.ts`: start in one, `detachMountPoint` / `refreshMountPoint` in the other closes the first's watcher; the database-store debounce fires once (pattern: `db-store-events-process-wide.test.ts`) |
| `__tests__/unit/lib/logging/file-transport-rotation.test.ts` | 1 | a few hundred un-awaited writes across the limit, through two module copies on one temp directory: one new backup, near the limit, every line present once; a second rotate request on a just-rotated file does nothing; in a job-child role `initializeTransports()` holds no `FileTransport` |
| `__tests__/unit/architecture/layering.test.ts` | 2 | §5.2 |
| `__tests__/unit/lib/process/runtime-chokepoint.test.ts` | 3 | §5.5; plus the predicates read the environment at call time |
| `__tests__/unit/architecture/module-state.test.ts` | 4 | §5.4 |
| one two-copy test per traced lock (`store-file`, `sync`, `compression-cache`, `themes/drafts`, `refusal-ledger`, `reapply-profile`) | 4 | both copies serialise on one lock |
| `__tests__/unit/lib/startup/phase-table.test.ts` | 11 | ids unique; order equals the frozen list of §5.7; every `needs` id is earlier; every server phase has `roles: ['server']`, every child phase `['job-child']`; with mocked bodies, `'halt'` stops, each `onError` behaves as specified, fire-and-forget phases do not block |
| `__tests__/unit/lib/repositories/locator.test.ts` | 12 | throws `RepositoriesNotComposedError` before a builder; the factory registers one on import; dry scope and child proxy paths unchanged |

Existing tests that must keep passing unchanged: `instrumentation-edge-safety.test.ts`, `method-classification-guard.test.ts`, `child-env-chokepoint.test.ts`, the `child-proxy-*` tests, `watcher-native.test.ts`, `logging-transports.test.ts`.

The gates spec must run, on pull requests and in `/commit`: the unit suite (which includes `__tests__/unit/architecture/`), the integration suites (Phase 12 changes their Jest config), and `npm run lint` (the generated ESLint blocks).

By hand on V4test: Phase 1's two checks; Phase 8's tab check; Phases 10–11's recordings; Phase 12's production-build check.

## 8. Decisions

**Decided by the owner (2026-12-07, and as dated):**

- Pull requests into `main` or `bugfix` run unit and integration tests without coverage; `/commit` and the release checklist also run the integration suites. The architecture tests ride in the unit suite.
- Plugin updates: start-up only checks, and the user upgrades on click. That changes the body of the `plugin-updates` phase (spec 1), not its place in the table.
- 2026-12-11, for Phase 11: the three tests that read `instrumentation.ts` as text for start-up order (`seed-after-structural-tables.test.ts`, `startup-migrations-gate-order.test.ts`, and the start-up case of `retired-path-overrides.test.ts`) move into `phase-table.test.ts` as checks against the table (each phase's place and the call inside its `run`), and the old ones are deleted. The moved start-up code reads errors through `getErrorMessage` / `toError` (`lib/error-utils.ts`), and `instrumentation.ts` leaves the error-message baseline in `utility-chokepoints.test.ts`; a thrown value that is not an `Error` may be described differently (`null` logs "Unknown error"). The neutrality proof stays the three recordings.

**Settled in this spec:**

1. **Layer rulings for contested directories** (overrule before Phase 2):
   - `lib/services`, `pascal`, `backup`, `import`, `export` and `search-replace` are orchestration, because each composes several domains.
   - `lib/memory` stays domain; its 50 upward edges are real debt.
   - `realtime`, `query` and `auth` are data: the bus sits under the database writers, and the fetcher and query keys are client-safe data access.
   - `workspace`, `navigation`, `settings` and `foundry` are domain: pure registries read by both sides.
   - `markdown` is domain, because it imports a schema type.
   - `templates`, `constants`, `autosave`, `validation` and `doc-references` are core.
   - `system-tools` and route-factory files under `lib/` are api, because they are route handlers.
   - `hooks`, `spellcheck`, `text-replacement`, `mentions` and the six loose client files are ui.
2. **Six layers with no order among domain directories** (overrule before Phase 2): an order would add hundreds of entries that no planned work removes.
3. **Type-only and lazy imports count** (overrule before Phase 2): both still couple the importer to the higher layer.
4. **"`app/` is a leaf" is a second rule** (overrule before Phase 2): `components` → `app` is ui → ui and the layer rule cannot see it.
5. **Map and baseline at a new root folder `architecture/`, as JSON, keyed by file edge** (overrule before Phase 2): ESLint and Jest both read JSON, line numbers drift, and the files are not runtime code. This departs from the gates spec's settled point 9 (baseline as a literal in the test) for this one ratchet, because the ESLint config needs the same list.
6. **ESLint generated from the map; the Jest test is the gate** (overrule before Phase 2): ESLint misses `import()` and `require`.
7. **Module-state rule covers all server code, with a reasoned allowlist; only locks, single-flights, debounces and watchers convert now** (overrule before Phase 4): which modules are duplicated changes with every import, and memo caches are correct per copy.
8. **One file transport per directory per process; the child never builds one; no cross-process file locking** (overrule before Phase 1): the instance lock already keeps a second server off the directory, and the child already has an IPC channel.
9. **`runtime.ts` covers the job-child variable and `process.send` only** (overrule before Phase 3): `NEXT_RUNTIME` must stay a literal for the bundler, and `typeof window` is an SSR guard.
10. **Start-up order is the array order; `needs` is checked, not sorted; `roles` is required; one `try` block is one phase; the child's two steps use the same runner** (overrule before Phase 11): explicit order is what the neutrality proof compares.
11. **Neutrality proven by a trace phase added to today's code first** (overrule before Phase 10): progress labels are not logged today, so there is nothing else to compare.
12. **Knot cut by a locator / composition split with a Jest mapper shim; not an injected overlay port, not a lazy `require`** (overrule before Phase 12): the port still closes the cycle at its composition root, the `require` hits bug 65, and the shim keeps the existing factory mocks working.
13. **`TabView` gets its views through a context provider from `app/workspace/`, typed as a mapped type over `TabKind`** (overrule before Phase 8): one small registry makes "components never import app" mechanical.
14. **`-v2` files become `lib/images.ts` and `lib/chat-files.ts` where they are** (overrule before Phase 5): a pure rename; [the file-identity spec](refactor-4-17-file-identity-and-library.md) may move them later.
15. **The Concierge readers move to a new `lib/concierge/`** (overrule before Phase 9): they import only schemas and are a domain of their own.
16. **`lib/api/contract/` is data, not core** (overrule before Phase 2): the API-contract spec asks for "the lowest layer", but the registry imports `lib/schemas`, and only data may.

## 9. Outcome

### Phase 1 (S10.P1), 2026-12-07

Landed as §5.4 (Phase 1 row) and §5.6 describe. `watchers` and `databaseStoreDebouncers` go through `processSingleton`; `getFileTransport` gives one transport per directory per process, with a serial queue per stem, a stat before rotating, and no second rotation of a just-rotated file; the job child builds only the parent-channel transport. The two new test files failed 9 of 10 cases on `HEAD`. The one that passed, the database-store debounce firing once across two copies, already held because the event-bridge subscription was a `processSingleton`; it stays as a regression guard. None of the named existing tests was edited.

Departures:

- "Just rotated" means rotated with nothing appended since (a per-stem flag), not "the active file is empty": an existing `logging-transports` test needs rotation to go ahead when `stat` fails.
- The parent-channel transport is required lazily as §5.6 asks, but `lib/logging/transports/index.ts` already re-exports it statically, so the parent loads the module anyway. Left as found.
- `lib/logging/README.md` gained four lines on the shared transport; it described the transport and was now incomplete.
- Live pass on V4test, with `LOG_FILE_MAX_SIZE=300000` and debug logging: the two backups written were 299,862 and 299,837 bytes (before the fix the same directory held backups of 1,198 and 664 bytes beside 2 MB ones). Disabling the folder-backed store logged "Mount watcher stopped", and a file written into its folder afterwards drew no follow-up.

### Phase 2 (S10.P2), 2026-12-07

Landed as §5.1–5.2 describe: `architecture/layers.json` and `architecture/baseline.json`, `__tests__/helpers/import-graph.ts`, `__tests__/unit/architecture/layering.test.ts` (on the shared walker), generated ESLint blocks, and a "Layers" section in `platform.md`. No runtime file changed. Measured baseline: `layer` 258 file edges from 168 files (the audit's 257 plus one domain → orchestration edge), `appLeaf` 37, `staticCycles` 8, lazy cycle-closing imports 39 edges / 48 sites (24 / 30 in `lazyCycleDodges` after 15 moved to `lazyByDesign`). The graph builds in about 1.1 s over 3,147 files. A deliberate upward import failed the test naming both layers and was flagged by ESLint; a removed and a fake baseline line each failed the test.

Departures:

- **Two of the new debts come from this morning's rows.** S13.P1's `BaseModal` → `lib/alert` import closes a new four-file cycle (`lib/alert.tsx` with `alert-dialog`, `prompt-dialog`, `BaseModal`); S10.P1's lazy `logger.ts` → `parent-channel.ts` require is a new lazy cycle-closer and the logger cycle grew to six files. Both are baselined.
- `icons/` and `concierge/` are not in the map yet (neither exists; Phases 6 and 9 add them with the directories); `images-v2.ts` and `chat-files-v2.ts` are listed under their current names until Phase 5.
- A third helper, `__tests__/helpers/layer-map.ts`, holds the map loader, resolver and baseline formatter.
- `lazyByDesign` holds the 12 dispatcher edges plus three §5.3 calls deliberate: `sqlite/client.ts` → `child-client.ts`, `settings/cards.tsx` → `providers-card.tsx`, `repositories/factory.ts` → `child-repositories-proxy.ts`.
- Type-only imports count for the layer rule but not for cycles; a lazy import "closes a cycle" when its target reaches the importer through static edges. A baseline cycle with members gone fails naming them, so every fix is still a deletion.
- ESLint gives a file one `no-restricted-imports` setting, from the last matching block, so the `@/app/**` block comes first and each layer block repeats `@/app/**`; `app/api/**` gets its own block; co-located tests and mocks under `lib/` are ignored, matching the walker; `ignores` paths escape glob characters (`[id]`, `(group)`).
- The CLAUDE.md row for `platform.md` names the server layers (§5.11); the other three sections it lists arrive with Phases 3, 4 and 11.

### Phase 3 (S10.P3), 2026-12-11

Landed as §5.5 describes: `lib/process/runtime.ts` (core, no imports) with `isJobChild()`, `hasParentChannel()`, `isJobChildWithParent()`, `runtimeRole()` and `jobChildEnvironment()`, each reading at the call. Re-inventoried on `HEAD`: 68 code lines in 51 files (the spec counted 64 in 46), and the same 11 private copies. By kind: 54 `=== '1'` reads became `isJobChild()` (9 of them the bodies of private copies, now deleted, whose callers import the shared function under the same name); 6 `!== '1'` became `!isJobChild()`; the 2 copies that also tested `typeof process.send` (`agent-runs/registry.ts`, `background-jobs/activity-registry.ts`) became `isJobChildWithParent()` at their 4 call sites; 5 `typeof process.send !== 'function'` (`child-entry.ts` ×2, `host-rpc-client.ts`, `parent-channel.ts`, `logger.ts`) became `!hasParentChannel()`; the fork's `QUILLTAP_JOB_CHILD: '1'` became `...jobChildEnvironment()`. Every site tested exactly `'1'`; none tested truthiness. S10.P1's logger check and S6.P2's settings writer moved with the rest. `child-env-chokepoint.test.ts` passes unchanged (`processor-host.ts` is still its one exemption), and no existing test was edited. A probe file with the four forbidden forms failed the new test once each; a comment naming the variable did not.

Departures:

- `lib/realtime/bus.ts` fixed its answer at module load (`const IS_JOB_CHILD = …`); it still does, now as `const IS_JOB_CHILD = isJobChild()`, so its behaviour is unchanged. It is the one load-time read.
- With the inline `typeof` gone, TypeScript no longer narrows `process.send`, so `child-entry.ts`'s `trySend` and `parent-channel.ts` call `process.send!(…)` after the `hasParentChannel()` guard, as `registry.ts`, `activity-registry.ts` and `host-rpc-client.ts` already did.
- `isJobChild()` and `hasParentChannel()` first check `typeof process !== 'undefined'`, for the browser; in Node both give what the old expressions gave. `runtimeRole()` says `'browser'` when `window` exists, so `runtime.ts` itself holds one `typeof window`.
- "The root entry files" are every source file at the repository root except Jest's own (`jest.*`): `instrumentation.ts`, `server.ts`, `proxy.ts` and the config files.
- Not moved, as allowed: six comments in five files that name the variable, and `child-entry.ts`'s refusal message (`… without QUILLTAP_JOB_CHILD=1 …`), a string.
- No module in the CLI's generated core is among the 51 files; no bundle changed.
- The CLAUDE.md row for `platform.md` now names the runtime role too (§5.11), and the rules index (`docs/developer/rules/README.md`) lists the section. That index does not list Phase 2's "Layers" section; left as found.

### Phase 4 (S10.P4), 2026-12-11

Landed as §5.4 describes: `architecture/module-state-allowlist.json`, `__tests__/unit/architecture/module-state.test.ts` and its detector `__tests__/helpers/module-state.ts` (the TypeScript compiler API over the shared walker; the ui layer comes from `layers.json`), and "Process-wide state" in `platform.md`. Re-inventoried on `HEAD`: 63 items in 47 files (the spec counted 71 in 50; Phase 1 and shared-utilities Phases 3–4 had converted the rest). Nine converted, 54 listed in 39 files: `memo-cache` 18, `per-copy-by-design` 11, `constant-after-init` 9, `job-child-only` 8, `already-process-wide` 8, `owned-by` none.

Conversions:

- Through `processSingleton`: `file-storage/watcher.ts` `watcher` and `pendingUnlinks` (one `file-storage.watcher` object), `mount-index/store-file.ts` `reservedBlobPaths`, `mount-index/sync/index.ts` `inFlight`, `compression-cache.service.ts` `compressionCache`, `scriptorium/cold-chunk-reembed.ts` `lastScanAt`.
- Onto `createKeyedLock('embedding.reapplyProfile')` with one constant key: `embedding/reapply-profile.ts` `inFlight`, a hand-rolled single-key queue with the helper's semantics (the next pass runs after a failed one).
- Already converted before this phase, by shared-utilities Phase 3: `persistLocks`, `queues`, `createChain`, `switchChecks`. `keyed-lock.test.ts` ("two module copies and two locks of one name share a lock") covers them.

Two-copy tests, each run on `HEAD` first: `store-file-process-wide.test.ts` (a write through a second copy took the path the first had reserved), `sync/sync-process-wide.test.ts` (a run through a second copy was not refused while one was in flight) and `reapply-profile-process-wide.test.ts` (a pass through a second copy started while one was waiting for the connection) all failed, so §4 strikes none of them.

Departures:

- **Two items beyond the Phase-4 row, converted with failing-first tests, because no allowlist reason was true of them.** `lib/plugins/route-loader.ts` `pluginRouteRegistry`: the loader registers plugin API routes in the copy that runs a load, and `/api/plugin-routes/[...path]` looks them up through its own copy, so a route bundle could find none (`route-loader-process-wide.test.ts` failed on `HEAD`). No bundled plugin declares API routes, so only a third-party plugin's would 404. `lib/plugins/loader.ts` `providerViews`: the views are compared by identity with `state.active`, a `processSingleton`; a reload through another copy made a second view of a provider whose module carries an undeclared part, counted the first as departed, and called the plugin's `dispose()` while it stayed loaded (`loader-provider-views-process-wide.test.ts` failed on `HEAD`). Settled point 7 converts only locks, single-flights, debounces and watchers; these two convert because the alternative was a false reason.
- **`help/help-doc-sync.ts` `reconcilePromise` is listed, not converted** (`per-copy-by-design`), as the coordinator decided in shared-utilities Phase 4: a once-and-keep memo that retries after a failure, whose copy per bundle costs at most one extra reconcile, and whose test takes a fresh module per case.
- `compressionCache` is not a lock but a cache the routes and maintenance invalidate; §5.4's Phase-4 row lists it, and it went through `processSingleton`, not `createCache`, so its keys, entries and size reads stay as they were.
- `startup/plugin-initialization.ts` no longer has `initializationPromise` or `initialized`: the plugin-contract spec (S1.P4) moved them into the loader's `processSingleton`. No `owned-by` entry was needed.
- The detector counts a mutated object literal (`child-entry.ts` `state`, `markdown-renderer.service.ts` `cachedProcessors`, the route table) as well as the kinds §5.4 names; mutation is judged by name within the file, so a local of the same name that is mutated would count (none does today). Not counted: typed-array scratch buffers (`float32-conversion.ts`), `AsyncLocalStorage` instances, class static fields and state inside an IIFE.
- No existing test was edited.

Findings, not acted on:

- Seven top-level `AsyncLocalStorage` instances (`activity-registry.ts`, `autonomous-run-context.ts`, `child-repositories-proxy.ts`, `job-folder-cache.ts`, `strict-failures.ts`, `dry-scope.ts`, `round-context.ts`) are one per copy. A scope entered through one copy is invisible to `getStore()` in another; this matters only where one call chain crosses copies (a callback held in a process-wide registry). Traced, not reproduced.
- `lib/tools/registry.ts` `getToolRegistry` has no caller outside its index; listed as `constant-after-init`, and a dead-code candidate.

### Phase 5 (S10.P5), 2026-12-11

Landed as §5.3's logger paragraph and §5.10 describe. `lib/logging/level.ts` holds `LogLevel` and `LOG_LEVELS` and imports nothing; `base.ts`, `console.ts` and `file.ts` import it, and `lib/logger.ts` imports it and re-exports `LogLevel`, so no importer outside `lib/logging/` changed. Every member of the logger cycle had reached `logger.ts` only through the transports' `LogLevel` import, so the whole cycle went, not just four files of it: `staticCycles` lost the six-file line (`logger.ts`, `transports/base.ts`, `console.ts`, `file.ts`, `index.ts`, `parent-channel.ts`; 8 lines → 7), and `lazyCycleDodges` lost `logger.ts` → `transports/parent-channel.ts` (24 → 23), which no longer closes a cycle. It did not move to `lazyByDesign`: that list holds lazy imports that close a cycle on purpose, and this one closes none. `lib/images-v2.ts` → `lib/images.ts` and `lib/chat-files-v2.ts` → `lib/chat-files.ts` with `git mv`; their five tests dropped `-v2` (`images.test.ts`, `images-dedup.test.ts`, `lib/chat-files-{mount-document,stored-sha256,unresolved-attachment}.test.ts`). `layers.json` lists them under the new names; no `baseline.json` line named either file.

Departures:

- Seven `jest.mock` paths followed, not six (`inventory/images-route`, `mount-index/item-images-route`, `photos/save-image-to-album`, `chat-message-context.service`, `chat-message/context-builder.service`, `doc-edit-handler-photos`, `wardrobe/item-pictures-alias-links`), plus five test imports. Path-keyed lists in two grep-tests followed too (`stored-file-ref-chokepoint.test.ts`, two entries; `utility-chokepoints.test.ts`, two), as did the typecheck baseline's key for the renamed mount-document test and three comments that name a renamed file. No other test changed; `describe('images-v2', …)` labels and comments that say "images-v2" as a word were left.
- `lib/chat-files.ts` logs under `chat-files` (context, module and message prefix), not `chat-files-v2`.
- Comments in `lib/` and `app/` that named the old modules now name the new ones. Migration scripts keep their names and comments; the other 4.17 specs, `DEAD_CODE_REPORT.md` and changelog history keep the old names as records of their day.
- No module in the CLI's generated core changed.

### Phase 6 (S10.P6), 2026-12-11

Landed as §5.3's first seven rows describe, less one move (below). `layer` lost 13 lines (251 → 238); `appLeaf` (35), `staticCycles` (7) and `lazyCycleDodges` (23) are unchanged. No move added an edge or a cycle, and nothing was re-exported from an old path.

- **Icons.** `components/ui/icons/icon-registry.ts` → `lib/icons/registry.ts` (`git mv`; no imports), `icons` added to core in `layers.json`. Importers: the five lib files of the baseline, `lib/workspace/tab-meta.ts`'s comment, four components, four icon tests, `scripts/generate-icon-css.ts` (its import and the generated header, so `_icons.css` was regenerated) and `themes/tools/check-madmans-box-icons.mjs`, which reads the registry by path.
- **Theme-editor model.** `components/theme-editor/model.ts` → `lib/themes/editor-model.ts` (`git mv`). `ThemePreview` came with it, and its two field types had to move too, since leaving them in `components/providers/theme/types.ts` would have been a new domain → ui edge: `ThemeFeatureFlags` to the new `lib/themes/feature-attributes.ts` beside `ThemeDomFeatures` and `THEME_FEATURE_ATTRIBUTES` (from `theme-utils.ts`), and `SubsystemOverride` to `lib/themes/types.ts`. The `theme-provider.tsx` compatibility barrel re-exports the two from their new homes, as it did from `./theme/types`.
- **Search types.** `components/search/types.ts` → `lib/schemas/search.types.ts` (`git mv`): the types, `ALL_SEARCH_TYPES` and the three page sizes. `TYPE_ICONS` and the two label maps are display and stay in a new, smaller `components/search/types.ts`.
- **Chat PATCH schema.** Already done by S9.P5 (the schemas are in `lib/api/contract/schemas/chats.ts`; its `layer` and `appLeaf` lines went then). Nothing to do.
- **Type moves.** `ParticipantData` → `lib/chat/turn-manager/types.ts` (14 importers); `RecentChat`, `HomepageProject`, `HomepageCharacter`, `HomepageCharacterLatestChat` → new `lib/services/home-data.types.ts` (the components' prop types stay in `components/homepage/types.ts`); `SearchReplaceScope`, `…Request`, `…Preview`, `…Result` → `lib/search-replace/types.ts` (the wizard's types stay).
- **Client helpers.** `lib/chat/use-patch-chat.ts` → `lib/hooks/use-patch-chat.ts`, its test with it (`__tests__/unit/lib/hooks/use-patch-chat.test.ts`; not in the typecheck baseline). `'use client'` kept.
- **`QueryProvider`.** `lib/query/QueryProvider.tsx` → `components/providers/query-provider.tsx` (kebab-case like its siblings), `'use client'` kept; one importer, `session-provider.tsx`.

Departures:

- **`lib/documents/open-document-in-chat.ts` was not moved.** It imports `openDocumentForChat` from `app/salon/[id]/hooks/documentModeApi.ts`. Moved to `lib/hooks/`, its `layer` line would go but its `appLeaf` line would only change its `from`, which the ratchet sees as a new debt. §5.3 counts that `appLeaf` line among Phase 7's 17, so the move fits there, after `documentModeApi.ts` leaves `app/`; or now, with the baseline line renamed by the owner's leave. Its `layer` line (domain → ui) is the one left of the 14.
- §6's "1 `appLeaf`" for this phase was the PATCH schema's, which S9.P5 already removed.
- Test edits are import and `jest.mock` paths only: 4 icon tests, 6 theme-editor tests, `theme-dom-features.test.ts`, 2 search tests, 5 `ParticipantData` tests, the homepage components test, 3 `use-patch-chat` mocks and the moved `use-patch-chat` test.
- No module in the CLI's generated core or theme engine changed.

### Phase 7 (S10.P7), 2026-12-11

Landed as §5.3's app-leaf row describes. 21 files moved with `git mv`, `'use client'` and file names kept: the 14 `app/` files that `components/` or `lib/` imported (`CreateProjectDialog` standing for the Prospero barrel), the 6 `app/` files those imported in turn (moving a file without them would have been a new `appLeaf` line), and `lib/documents/open-document-in-chat.ts`, the move S10.P6 left here. `appLeaf` lost 16 lines (35 → 19) and `layer` lost the last line whose target was ui (238 → 237); `staticCycles` (7) and `lazyCycleDodges` (23) are unchanged. No move added an edge or a cycle, and nothing was re-exported from an old path. The 19 `appLeaf` lines left are all `components/workspace/TabView.tsx`'s view imports, Phase 8's.

- **Salon** → `components/chat/`: `types.ts`; `SaveImageDialog`, `DocumentPickerModal`, `DocumentPane`, `DocumentViewerPane`, and with the pane `DocumentGutter`, `DocumentChangeTracker`, `DocumentFocusPlugin`, `markdown-source-lines.ts` and `document-editor-kind.ts`. → `components/chat/hooks/`: `useChatGallery`, `useTerminalMode` (with `terminalModeApi`), `useDocumentMode`, `documentModeApi`, `document-saver`.
- **Character page** → `components/characters/`: `types.ts`, and `hooks/useCharacter.ts`, `hooks/useCharacterAutosave.ts`.
- **Prospero** → `components/projects/CreateProjectDialog.tsx`. Only the dialog moved: `QuickActionsRow` imports it directly, and `app/prospero/components/index.ts` re-exports it for `ProsperoView` beside `ProjectCard` and `ProjectsGrid`, which stay. `app/salon/[id]/hooks/index.ts` likewise re-exports `useChatGallery` from its new home.
- **S10.P6's held move.** With `documentModeApi.ts` out of `app/`, `open-document-in-chat.ts` went to `lib/hooks/` under its own name; its `layer` and `appLeaf` lines both went, and its two importers (`qtap-link-provider.tsx`, `use-open-document-from-search.ts`) and the test's `jest.mock` followed.
- The `RunToolModal` type had already moved: S9.P8 part 6 put `AvailableTool` in `lib/api/contract/responses/tools.ts` and deleted its `appLeaf` line. `RunToolModal`'s remaining `app/` import (`Participant`) went with the Salon's `types.ts`. So §6's 17 for this phase is 16 here.

Departures:

- Test edits are import and `jest.mock` paths only, in 36 test files, plus the path-keyed lists of three grep-tests (`utility-chokepoints.test.ts`, four keys; `default-pick-chokepoint.test.ts`, one; `client-action-literals.test.ts`, one) and of `scripts/check-modal-shell.mjs` (two). `homepage-components.test.tsx` mocked the Prospero barrel, which `QuickActionsRow` no longer imports, so its mock names the dialog's new path. No test file moved: the tests of the moved files are under `__tests__/unit/app/`, not beside them, and stay there.
- Moved files that imported each other by a relative path keep doing so; `app/` files that imported a moved file by `./` or `../` now use `@/components/…`. The `@module` tags in the moved files name their new paths.
- `DDL.md`, `rules/frontend.md` and `rules/themes.md` name the new paths. `DEAD_CODE_REPORT.md`, changelog history and the other specs keep the old ones as records of their day.

### Phase 8 (S10.P8), 2026-12-11

Landed as §5.8 describes. `components/workspace/view-map.tsx` (a `.tsx`, for the provider's JSX) declares `WorkspaceViewMap = { [K in TabKind]: (tab: WorkspaceTab) => ReactNode }`, `WorkspaceViewsProvider` and `useWorkspaceViews()`. `app/workspace/views.tsx` holds `WORKSPACE_VIEWS`, the old `renderView` switch one entry per kind with its payload casts unchanged, and `CharacterTab` with it. `app/workspace/page.tsx`, the only mount of `WorkspaceHost`, wraps the host in the provider. `TabView` renders `views[tab.kind](tab)` inside the same per-tab providers, after the same `TabActivationInvalidator`, with the same latch; it imports nothing from `app/`, and no file in `components/`, `hooks/` or `lib/` does. `appLeaf` lost its last 19 lines (19 → 0); `layer` (237), `staticCycles` (7) and `lazyCycleDodges` (23) are unchanged. The ESLint `@/app/**` block is generated from the baseline at load, so with `appLeaf` empty its `ignores` are the test-file globs alone (before: those and `components/workspace/TabView.tsx`); `eslint.config.mjs` did not change. A map with one kind removed failed `npx tsc` naming the kind.

Departures:

- `WorkspaceTab.payload` is `unknown`, so the map's renderers take the plain `WorkspaceTab` and cast as the switch did; no per-kind tab type was added.
- `useWorkspaceViews()` throws outside a provider, where the switch had nothing to miss. The two tests that render `WorkspaceHost` mock `TabView`, so no existing test needed the provider, and none was edited.
- `__tests__/unit/components/workspace/workspace-view-map.test.tsx` (new, views stubbed): `WORKSPACE_VIEWS`' keys equal `TAB_KINDS`; each of the 27 kinds reaches its view through the provider with the props its payload gives; a character tab's known section becomes `initialSection`; a substituted map is used; `TabView` without a provider throws.
- `rules/frontend.md` gained "Workspace tab views" (how to add a kind), listed in the rules index.

- Coordinator's live pass on V4test (dev server on :3005, this build): each of the 27 kinds opened through `/workspace?open=<kind>` (with a chat or character id where the kind needs one) and rendered its view in the visible panel, with no error boundary, no console error and no server error: home, salon-list, salon, terminal (an empty portal host, as before: the Salon fills it when the chat has a terminal), document (from its strip tab; the address with no open document falls back to the chat, as before), aurora, character, prospero, scriptorium, settings, files, photos, scenarios, brahma, wardrobe, inventory, atlas, profile, about, generate-image, document-standalone, character-new, settings-wizard, custom-tools, theme-editor, theme-specimens, search-replace.

### Phase 9 (S10.P9), 2026-12-11

Landed as §5.9 describes. `lib/services/dangerous-content/resolver.service.ts` → `lib/concierge/resolver.ts` and `chat-override.ts` → `lib/concierge/chat-override.ts` (`git mv`; the resolver dropped `.service`, since it is a pure reader). Both still imported only `lib/schemas/` and each other, so the move added no edge. `concierge` joined the domain layer in `layers.json`. `layer` lost the 11 lines whose target was one of the two (237 → 226: memory 5, `llm/cheap-llm.ts`, `image-gen/appearance-resolution.ts`, `mount-index/item-family-images.ts`, `wardrobe/item-image-generation.ts`, `research/chat-state.ts`, `dynamic-backgrounds/eligibility.ts`); `appLeaf` (0), `staticCycles` (7) and `lazyCycleDodges` (23) are unchanged. Nothing is re-exported from the old paths. `platform.md` "Layers" already said that a domain never imports `lib/services`; it now names the ratchet as the gate and this move as the pattern.

- Importers: 76 files in `app/`, `components/`, `lib/` and `migrations/` — the `@/lib/services/dangerous-content/…` imports, and in `lib/services/dangerous-content/` the siblings' `./chat-override` and `./resolver.service`, which now import `@/lib/concierge/…`. Comments that named the old paths (`lib/schemas/{chat,settings}.types.ts`, two siblings) name the new ones.

Departures:

- **`migrations/scripts/add-chat-concierge-mode.ts` changed** (its relative import of `deriveConciergeModeFromLegacy`), though §6 says no phase touches `migrations/`: the alternative was a shim at the old path. The migration's id and body are unchanged, and `migrations.generated.js` (the CLI's migration list) is current.
- Test edits are import and `jest.mock` paths only, in 44 test files; the two tests of the moved modules moved to `__tests__/unit/lib/concierge/{resolver,chat-override}.test.ts` with their imports and header comments. `scripts/concierge-three-state-test.sh` names the moved tests' paths. Neither moved test was in the typecheck baseline.
- `rules/concierge-and-images.md` names the new paths and says the readers are a domain and the rest of the Concierge is orchestration; `DDL.md` names the resolver's path. Changelog history and the other specs keep the old paths.
- No module in the CLI's generated core changed.

### Phase 10 (S10.P10), 2026-12-11

Landed as §6 entry 10 describes. `lib/startup/startup-trace.ts` exports `startupTrace(id, logger?)`: with a logger it logs `Startup trace` at debug with `{ context: 'startup.trace', id }`; without one it prints `[startup] Startup trace: <id>` with `console.debug`, under the logger's own level rule (`LOG_LEVEL`, else info, read at the call), so it shows exactly when the logger would write a debug line. The module imports only `lib/logging/level.ts` (which imports nothing), so it is safe before `provision-db-key`. `instrumentation.ts` loads it with one `await import()` as the first statement under the `NEXT_RUNTIME === 'nodejs'` guard (the edge-safety test allows no value import) and calls it as the first statement of each block, after the block's comments; the logger is passed from `locked-mode-gate` on. `initializeChildRuntime` calls it before each of its two steps with its own child logger. No statement moved and no existing test was edited; `__tests__/unit/lib/startup/startup-trace.test.ts` covers the function.

Re-inventoried on `HEAD`: 41 blocks, §5.7's 39 in §5.7's order plus two added since 2026-12-07. The trace ids, in run order (today's `PHASE` number; `own catch` = the block catches and logs its own error and start-up goes on; `propagate` = outside the main `try`, a throw rejects `register()`; `fail-startup` = inside the main `try` with no catch of its own; `f&f` = starts work it does not await):

1. `materialize-cloud-files` (-1): own catch, `console.warn`; its body never throws.
2. `provision-db-key` (-0.5a): propagate; the legacy pepper extraction inside has a silent catch.
3. `boot-progress`: propagate. Changed since §5.7: S1.P16 added `startupState.markStartupMigrationsPending()` between loading the state and `subsystem:booting`.
4. `locked-mode-gate`: propagate; halts when locked.
5. `enforce-single-user` (-1): propagate.
6. `refuse-retired-db-paths` (-0.9): fail-startup.
7. `ensure-data-directories` (0): fail-startup.
8. `claim-instance-lock` (0): fail-startup; halts on a conflict.
9. `copy-legacy-data` (0): fail-startup; the two copies have their own catches, logged at `error`.
10. `encrypt-databases` (-0.5b): fail-startup; a failed main-database conversion exits the process, the other two warn and go on.
11. `version-guard` (0.5): fail-startup; halts when blocked.
12. `daily-db-optimize` (0.75): own catch, logged at **error** ("Daily database optimize failed — continuing startup"), not warn as §5.7's table says.
13. `run-migrations` (1): fail-startup; exits on failed migrations; stores the version and closes the runner.
14. `repair-text-embeddings` (1.1): own catch, warn.
15. `mark-migrations-settled`: **new** (S1.P16): `startupState.markStartupMigrationsSettled()`, two lines between 1.1 and 1.5 with no catch (fail-startup). Its own block rather than the tail of 14 (a one-`try` phase) or the head of 16 (whose progress and state phase the runner would set before it).
16. `plugin-updates` (1.5): fail-startup for its state and progress lines; the check itself is f&f with its own catch, warn. Changed since §5.7: S1.P1 made it check only, after the plugin load.
17. `initialize-plugins` (2): fail-startup; a load that reports failure logs at error and goes on.
18. `file-storage` (3): fail-startup.
19. `verify-structural-tables` (3.1): own catch, warn.
20. `settle-interrupted-store-work` (3.12): own catch, warn.
21. `seed-initial-data` (3.15): own catch, warn (state and progress are set outside the `try`).
22. `reconcile-filesystem` (3.25): own catch, warn.
23. `character-vault-backfill` (3.2): f&f chain; own catches, warn.
24. `mount-point-scan` (3.3): f&f, two passes; own catches, warn.
25. `reap-orphaned-store-children` (3.3b): own catch, warn.
26. `project-store-backfill` (3.4a): own catch, warn.
27. `rekey-project-roleplay-templates`: own catch, warn.
28. `project-scenarios` (3.4): own catch, warn.
29. `group-store-backfill` (3.4b): own catch, warn.
30. `group-scenarios` (3.4b): own catch, warn.
31. `general-scenarios-folder`: own catch, warn.
32. `general-state-file`: own catch, warn.
33. `settle-legacy-file-references` (3.4c): **new** (S7.P4): f&f after 23 and 24 settle; its promise's catch warns ("Error settling legacy file references; it runs again next boot"); no `try`, since nothing in it runs synchronously. `needs` 23, 24.
34. `schedulers-and-watchers` (3.5): own catch, warn; a throw skips the rest of the block.
35. `reconcile-conversation-rendering` (3.6): f&f; own catches, warn.
36. `reconcile-chat-message-fts` (3.65): own catch, warn.
37. `reconcile-help-docs` (3.66): own catch, warn.
38. `reconcile-embedding-dimensions` (3.7): f&f; own catches, warn.
39. `builtin-refit-check` (3.8): f&f; own catch (import only), warn.
40. `mark-ready` (4): fail-startup.
41. `track-background-settling` (4.5): fail-startup; f&f, 5-minute cap. Changed since §5.7: S7.P4 added the file-reference settle (33) to what it waits for, so its `needs` gain 33.

The job child: `connect-databases`, then `load-plugins`, each in its own catch logged at error.

Departures:

- Two ids beyond §5.7's 39, `mark-migrations-settled` and `settle-legacy-file-references`, for the blocks added since. Phase 11's frozen list has 41 server phases.
- The trace's one `import()` is a line §6 entry 10 does not list; the edge-safety test forbids a static import.
- A trace before the logger is loaded (`materialize-cloud-files`, `provision-db-key`, `boot-progress`) goes to the console only, so it is in `quilltap-stdout.log` / the terminal, not in `combined.log`. After an unlock, `register()` runs again from the top, so the trace repeats from `materialize-cloud-files`.

Findings, for Phase 11:

- `daily-db-optimize`'s `onError` must be `{ level: 'error', … }` to be neutral (item 12).
- `boot-progress` sets the migrations-pending flag before `subsystem:booting`; the runner cannot set that progress label before the phase has loaded `startupProgress`, so `boot-progress` keeps setting it in its body.
- The vault-backfill chain's "Chat-document store reconcile failed at boot; rows still open by name" warning carries no `context: 'instrumentation.register'`, so a recording filtered on that context misses it; the same holds after the move unless the field is added (not neutral, so not done here).
- No setting, file or permission outside the code was found that reaches an optional block's own catch in `instrumentation.ts`. The bodies read (the daily optimize, the plugin update check, the structural check, seeding, the filesystem reconcile, the scans, the project and group backfills, the re-key, the help sync, the embedding reconcile, the refit check) catch and log their own failures, or fall back to an empty read, so those `catch` blocks fire on a failed `import()` or an unexpected database error, which cannot be arranged from outside without breaking the required blocks too. The runner's `warn` path is proved by §7's phase-table test with mocked bodies; a live recording of it needs a temporary `throw` placed at the same point in both builds.

**The three recordings (coordinator, 2026-12-11, on this build).** Each with `LOG_LEVEL=debug`; trace ids from stdout (the first three) and `combined.log` (the rest), progress events from `GET /api/v1/system/startup-status` once `backgroundSettled`, and every log line with `context: 'instrumentation.register'`. The full extracts are kept outside the repository (the coordinator's `.claude/plans/s10-startup-recordings/`); what S10.P11 must repeat is below.

1. **Normal start (V4test).** Trace: the 41 server ids in the order listed above, then the child's `connect-databases`, `load-plugins` once the job child forks. Events: `subsystem:booting`/pending, `migrations:start`, `migrations:complete`, `plugin-updates:start`, `plugins:start`, `file-storage:start`, `seeding`, `reconcile:start`, `reconcile:complete`, `vault-backfill:start`, `mount-index:start`, `project-store-backfill:start`, then the fire-and-forget completions (`mount-index`, `project-store-backfill`, `group-store-backfill` start and complete), `ready`/complete, `vault-backfill:complete`. The completions of fire-and-forget work interleave by timing and are not part of the comparison; the order of the start events is. `instrumentation.register` lines (13): "Server starting - initializing services", "Quilltap data directory configuration", "Phase 0: Ensuring data directories exist", three "Phase -0.5b: pre-encryption copy sweep" (debug), "Running startup migrations", "Migrations completed successfully", "Plugin system initialized successfully", "Background-job processor started at boot" (debug), "Background schedulers and filesystem watchers started", "All services initialized successfully", "Plugin update check complete".
2. **Locked start, then unlock (a throwaway instance, set up with a passphrase on its first run and started again).** Trace: `materialize-cloud-files`, `provision-db-key`, `boot-progress`, `locked-mode-gate`, and the start halts (events `booting`/pending, `locked`/locked; "Server entering locked mode — passphrase required to proceed"). After the unlock `register()` runs again from `materialize-cloud-files`, and the trace and the `instrumentation.register` lines are recording 1's exactly (events add `unlocking`/locked and `booting`/locked before the migrations; on this instance the update check logs "No npm-installed plugins; skipping the update check" instead). S10.P11 repeats it on a fresh throwaway instance made the same way.
3. **A failing optional phase (V4test).** A temporary, uncommitted `throw new Error('deliberate optional failure')` at the top of `reconcile-chat-message-fts`'s `try`. Trace and events: recording 1's exactly. `instrumentation.register` lines: recording 1's plus one warn, "Chat message FTS reconciliation failed" (`error: 'deliberate optional failure'`), after "Background schedulers and filesystem watchers started"; start-up carried on to ready. The throw was removed and `instrumentation.ts` restored byte for byte before the commit. S10.P11 puts the same throw at the top of that phase's `run`.

### Phase 11 (S10.P11), 2026-12-11

Landed as §5.7 describes, with the departures below. `instrumentation.ts` is the guard and the two lines. `lib/startup/phases/server.ts` holds the 41 phases of §5.7's table (updated to them) in S10.P10's trace order, each block's statements moved into its `run` with comments kept and `PHASE` numbers dropped; log messages are unchanged, the "Phase 0: …" and "Phase -0.5b: …" texts included. Five phases propagate (the blocks before the old main `try`); the 14 with no catch of their own are `fail-startup`; the 22 with their own catch carry its message (`daily-db-optimize` at error, the rest at warn), and inner catches (`copy-legacy-data`'s two, `encrypt-databases`' three, `schedulers-and-watchers`' two, the fire-and-forget chains) stay in their `run`. `encrypt-databases` and `run-migrations` load `exitAfterFailedStartup` (now `lib/startup/exit-after-failed-startup.ts`) on failure. Halts: `locked-mode-gate`, `claim-instance-lock`, `version-guard`. The runner (`lib/startup/phases/runner.ts`) replaces S10.P10's trace one for one: `Startup phase started` in the trace's shapes (`[startup] Startup phase started: <id>` by `console.debug` under `LOG_LEVEL` before the logger; `logger.debug('Startup phase started', { context: 'startup.trace', id })` after), plus a `Startup phase finished` line with `durationMs`; `lib/startup/startup-trace.ts` and its test are deleted. `initializeChildRuntime` keeps its signature and runs `createChildStartupPhases(steps)` (`lib/startup/phases/child.ts`) with its logger; the child test passes unchanged.

Tests: `__tests__/unit/lib/startup/phase-table.test.ts` (33 cases): §7's checks; the owner's three order checks (§8, 2026-12-11) against the table, each a phase's place and the call in its `run`; the table modules' value imports (`server.ts` only `lib/error-utils.ts`, `child.ts` and `types.ts` none, the runner those two and `lib/logging/level.ts`, which import nothing); the runner with mocked bodies (halt, each `onError`, the bottom catch's four steps in order, a `fail-startup` before `boot-progress` rethrowing, declared progress state-then-label and a throw there failing the start-up, fire-and-forget not blocking, a skipped role at debug, the console-then-logger lines, nothing on the console at info); the child's two error lines. Deleted as decided: `seed-after-structural-tables.test.ts`, `startup-migrations-gate-order.test.ts`, the start-up case of `retired-path-overrides.test.ts`. `utility-chokepoints.test.ts` loses `'instrumentation.ts': 43` (the moved code uses `getErrorMessage`). `repository-locator.test.ts`'s three `COVERED_WITHOUT_FACTORY` reasons now name the table (the loading unit is `run-phases.ts`, through `phases/server.ts`); the entries stay, and the test passes. `instrumentation-edge-safety.test.ts` passes unchanged.

Departures:

- **The runner has its own module**, `lib/startup/phases/runner.ts`, re-exported by `run-phases.ts`. The job child is bundled whole by esbuild, and importing `run-phases.ts` would have taken the server's table and every module its `run`s load into the child's bundle; measured with the release flags, the child's bundle now holds `phases/child.ts` and `phases/runner.ts` and neither `phases/server.ts` nor `run-phases.ts`.
- **Declared `progress` only for `run-migrations`, `plugin-updates` and `seed-initial-data`**, the three blocks that opened with exactly the state phase and the label. `initialize-plugins` and `file-storage` load their module first, `mark-ready` calls `markReady()` between the two, `locked-mode-gate` sets them only when locked, and `boot-progress` loads the publisher (and sets the migrations-pending flag before `subsystem:booting`); they keep the calls in `run`, so a throw skips what it skipped. A throw while the runner sets declared progress is `fail-startup` whatever the phase's `onError`, as `seed-initial-data`'s label was set before its `try`.
- **`StartupContext` carries more than §5.7 listed**: `dataDirectories` (so `getBaseDataDirWithSource()` still runs once), the third settle promise (`fileReferencesSettled`), and `errorLogContext` (the child's error lines had no `context`, and still have none).
- **The table imports `lib/error-utils.ts`** besides types: it imports nothing, so it is as safe before `provision-db-key` as a type; the test pins the list.
- **The runner logs `Startup phase finished`** after a phase whose own catch logged, and after a halt; not after `fail-startup` or a propagated throw. A skipped phase logs `Startup phase skipped` with the role.
- Each phase is now awaited by the runner, which adds microtask turns between blocks that ran in one function before; what runs, in what order, and what a throw skips are unchanged.
- Comments and developer docs that cited start-up phase numbers name the id: `lib/mount-index/watcher.ts`, `lib/file-storage/watcher.ts`, `lib/startup/{materialize-cloud-files,move-shared-wardrobe-to-general,ensure-project-scenarios,ensure-group-scenarios,sync-conversation-summary-titles,watcher-shutdown,pepper-vault,dbkey}.ts`, `lib/help/help-doc-sync.ts`, `app/api/v1/system/unlock/route.ts`, `DATABASE_ENCRYPTION.md`, `PLUGIN_INITIALIZATION.md`, `FILE_SYSTEM_IMPLEMENTATION.md`, `DATABASE_ABSTRACTION.md`.

### Phase 12 (S10.P12), 2026-12-11

Landed as §5.3 describes, with the departures below. `lib/repositories/locator.ts` holds `getRepositories()`, `getRepositoriesSafe()`, the cached container, the dry-scope wrap, the job child's proxy `require` and the migration wait as the factory had them (the log contexts are unchanged), plus `provideRepositoryBuilder(fn)` and `RepositoriesNotComposedError`. It imports `@/lib/database/repositories` for its type only. The child check comes before the builder check, so the job child gets its proxy whether or not the factory was loaded. `lib/repositories/factory.ts` is now the composition root: it imports `getRepositories` from `@/lib/database/repositories`, calls `provideRepositoryBuilder(() => getDatabaseRepos())` when evaluated, and re-exports `getRepositories`, `getRepositoriesSafe` and `RepositoryContainer` from `./locator` (by relative path, which the Jest mapper does not catch). The builder is per copy (`per-copy-by-design` in `module-state-allowlist.json`, beside `cachedRepositories` and `migrationWaitComplete`, which moved there from the factory's entries).

- The cycle's 19 store and overlay modules (`characters/vault/{hydrate,items,scaffold,write}`, `database/document-store-overlay`, the group and project store `overlay`, `mount-index/{character-vault,database-store,ensure-official-store,ensure-owner-store,folder-paths,item-folder-ops,mount-chunk-cache,store-write-guard,vault-projection}`, `wardrobe/vault-{readers,sync,writes}`) import the locator. The list re-derived from the cycle on `HEAD` was §5.3's, less `user-scoped.ts` (deleted in S8.P8).
- Static locator imports replace the lazy factory imports in `chats.repository.ts` (two sites), `doc-mount-blobs.repository.ts` and `doc-mount-folders.repository.ts`. Hoisted, none closing a cycle: `database-store.ts` → `./folder-paths` (six sites), `doc-mount-folders.repository.ts` → `database-store`, `wardrobe.repository.ts` → `shared-wardrobe`, `wardrobe/vault-writes.ts` → `general-wardrobe`. `chats.repository.ts`'s three lazy imports carry a one-line reason each.
- Baseline: `staticCycles` 7 → 6 (the 34-file entry; it had 37 files on 2026-12-07); `lazyCycleDodges` 23 → 16 (the three factory lines and the four hoisted ones; the `doc-mount-points` line stays, below, and the 16 include `chats.repository.ts`'s three); `layer` 226 → 226 (the factory's two debts, → `child-repositories-proxy.ts` and → `startup-state.ts`, are now the locator's); `lazyByDesign` keeps 15 entries, its factory → proxy entry now the locator's. No new cycle and no new lazy cycle-closing edge.
- Entry points: every route, page, layout, migration, script and `instrumentation.ts` dynamic-import target that statically reaches a locator importer also statically reaches the factory, measured on the import graph over `lib`, `app`, `components`, `hooks`, `instrumentation.ts`, `migrations` and `scripts`. Reached only through a lazy import with no factory in its own static closure: `move-shared-wardrobe-to-general.ts`, `file-storage/reconciliation.ts` and `file-storage/watcher.ts` (loaded by `instrumentation.ts` after `migrations/index.ts`, line 525, has loaded the factory; the last two also load `single-user.ts`, which imports the factory, before their first repository call), and targets whose every loader reaches the factory. The job child's bundle reaches it from `child-entry.ts`, and needs no builder. The CLI's generated bundles contain none of these modules.
- `__tests__/unit/lib/repositories/locator.test.ts` (new): the throw before a builder (and from `getRepositoriesSafe`); the factory registers on import, re-exports the locator's functions, and the container is built once; the migration wait runs once; the dry scope wraps the container and discards writes; in the job child the proxy comes back with or without a builder and the builder is never called; and the Jest mapping hands a store module (`folder-paths.ts`) a mocked factory. No existing test was edited.

Departures:

- **The Jest mapper's pattern is wider than §5.3's.** next/jest's SWC transform rewrites every `import … from '@/…'` to a relative path before Jest resolves it (`../repositories/locator` from `lib/mount-index/`, `../../repositories/locator` from `lib/characters/vault/`), so `'^@/lib/repositories/locator$'` caught only a `require()` written in a test, and the store modules got the real locator with no builder (`child-proxy-doc-mount-links.test.ts` failed with `RepositoriesNotComposedError`). The pattern is `^(?:@/lib/|\./|(?:\.\./)+)repositories/locator$`; it misses the factory's `./locator` and the locator test's `../../../../lib/repositories/locator`. The mapping test fails with §5.3's pattern.
- **`lib/auth/single-user.ts` still imports the factory.** §5.3 moved it for the factory ↔ `user-scoped` pair, which S8.P8 removed; on `HEAD` it is in no cycle, and on the locator it would leave `app/dashboard/layout.tsx` (through `getServerSession`) reaching it with no factory in its static closure. Kept on the factory, it also registers the builder for `reconciliation.ts` and the file watcher.
- **`doc-mount-points.repository.ts`'s `./index` site stays lazy** and in `lazyCycleDodges`. As a locator import it fails `doc-mount-store-stats.test.ts`, which drives `refreshStats` by mocking `@/lib/database/repositories/index`; that test would have to change, so the site was left. To finish it: the import, the baseline line, and that test's mock (the factory's `getRepositories`, which `jest.setup.ts` mocks, instead of the index's).
- `chats.repository.ts`' three remaining lazy imports stay in `lazyCycleDodges`, per §5.3's arithmetic (the deliberate sites go to `lazyByDesign`, 15 on `HEAD` against §5.3's 18, and the rest stay); their comments say why they are lazy.

- Coordinator's checks: the full gate (lint, `tsc`, `typecheck:tests` at 1331, 33,517 unit and 561 integration tests) and `npm run build`. On V4test, started from that production build (`npm run start`): a chat answered with its 25 messages; a vault-backed character's title was edited and put back through `PUT /api/v1/characters/[id]`; a document was written, read and deleted in a database-backed project store; and the write's embedding job was claimed, dispatched to the job child, run there and completed. No server error and no `RepositoriesNotComposedError`.

Fixes before landing (owner, after review):

- **The guard test.** `__tests__/unit/architecture/repository-locator.test.ts` holds both rules, which the Jest mapper hides from every other test. It builds the import graph over `lib`, `app`, `components`, `hooks`, `instrumentation.ts`, `server.ts`, `proxy.ts`, `migrations` and `scripts` with `buildImportGraph(roots, { emitted: true })`, a new option of `__tests__/helpers/import-graph.ts` that parses each file as `ts.transpileModule` emits it, so an import used only for types loads nothing (about 8 s, most of it transpiling). (a) The locator's importers must be the 23 listed (the factory, the 19 store, vault and overlay modules, the three repositories); a stale entry fails. The Jest shim is outside the walked roots and is not listed. (b) Entry units: app pages, layouts, routes, templates and the other app special files, `'use server'` files, `instrumentation.ts`, `server.ts`, `proxy.ts`, `child-entry.ts`, `lib/terminal/ws.ts`, `lib/realtime/ws.ts`, every file under `scripts/` and `migrations/`. An entry whose static closure reaches a locator importer must have the factory in it; a module reached only through lazy imports counts when every unit that can load it does (least fixpoint; a module lazily loading itself is not its own loader). `COVERED_WITHOUT_FACTORY` lists four with reasons: `move-shared-wardrobe-to-general.ts`, `file-storage/watcher.ts`, `file-storage/reconciliation.ts` (loaded only by `instrumentation.ts` after `./migrations` has loaded the factory) and `child-repositories-proxy.ts` (the job child needs no builder); an entry that is not needed fails. Planted violations, removed afterwards: a route importing only the locator failed both rules; a route importing only `folder-paths.ts` failed (b) and a new `lib/mount-index` file importing the locator failed (a).
- `doc-mount-folders.repository.ts`'s folder backfill gets the container before `PRAGMA user_version = 1`, so a failure to get it leaves the backfill for a later start instead of marking it done.
- `chats.repository.ts`'s three lazy-import comments also say a static import would close a cycle (`lazyCycleDodges`).

- Coordinator's departure: `__tests__/unit/lib/fs-boundary-chokepoint.test.ts` lists `lib/startup/phases/server.ts` among the start-up modules allowed to import `fs`. The `provision-db-key`, `copy-legacy-data` and `encrypt-databases` bodies always imported it; in `instrumentation.ts` they sat outside the test's roots. A path list following moved code, like the two the owner allowed for this phase.
- Coordinator's replay of the three Phase 10 recordings on this build (same instances, same procedure; recording 2 on a fresh throwaway instance made the same way): each `Startup phase started` line stands where its `Startup trace` line stood, the first three on the console and the rest through the logger, so the trace order is identical in all three; the progress events are identical (recording 1's fire-and-forget completions fell in the same order this time too); the `instrumentation.register` lines are identical, the deliberate failure's warn included, and start-up carried on to ready. No error-level line in any replay. The temporary throw was removed and `lib/startup/phases/server.ts` restored byte for byte before the commit. Gate: lint, `tsc`, `typecheck:tests` at 1331, 33,544 unit and 561 integration tests.
