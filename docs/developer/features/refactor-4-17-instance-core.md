# Refactor 4.17 — One instance core for the server and the CLI

**Status:** In progress (Phases 1, 2 and 3 landed 2026-12-07; Phases 4, 5, 6, 7, 8 and 9 2026-12-08; no planned phase remains, and Phase 3's hand check with two CLI versions waits for a release; follow-up Phase 11, a high-risk bug fix added 2026-12-11, landed 2026-12-11 after a second review, one rework round and the owner's look at the diff). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). The npm CLI stops re-implementing the server's instance decisions by hand: it takes them from one generated bundle of the server's own source, decides "which instance" in one place, and no longer writes to document stores while the server is down. Fixes #502, #505, #507 and #508, and six smaller drifts between the two copies: #503, #504, #506, #530, #509 and #510.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

The CLI (`packages/quilltap`) is plain CommonJS with no build step. It is 17,791 lines in `bin/` and `lib/`, 1,249 of them generated. It shares exactly two files with the server, both generated and checked in `npm run lint`: the theme engine (`lib/themes/cli/index.ts` → `theme-engine.generated.js`, by `scripts/build-cli-theme-engine.mjs`) and the migration list (`migrations.generated.js`, by `scripts/build-cli-migrations.mjs`). Everything else the CLI decides about an instance it decides with its own copy of the rule. Two copies are pinned to the server by cross-tests (the lock verdict and the `.dbkey` format) and agree. The unpinned copies have drifted, and the drift is what users meet:

| Decision | CLI copy | Server copy | Where they disagree |
|---|---|---|---|
| Copy, move, write, delete, mkdir in a folder-backed store with the server down | `directFsFileOp`, the direct branches of `handleWrite` / `handleDelete` / `handleMkdir` (`docs-commands.js:1690-2252`, about 225 lines) | `lib/mount-index/file-ops.ts` | A copy is a hard link; `copy --force` onto the same file or a case variant deletes it (#502). No store-state rule (disabled, mid-conversion), and a forced write rewrites the file in place rather than writing a temporary file and renaming it. |
| Which instance | `resolveDataDirAndPassphrase` (`db-helpers.js:43-81`), the server-start block (`bin/quilltap.js:377-392`), `resolveBaseDir` (`theme-commands.js:51-61`) | `getBaseDataDirWithSource` (`lib/paths.ts:218-265`) | `themes` ignores the registered default (#505). A `~` in `QUILLTAP_DATA_DIR` is expanded by the server and not by the CLI. |
| OS default folder | `platform-paths.js`, `instances.js:22-31` | `getPlatformDefaultBaseDir` (`lib/paths.ts:174-197`) | Same paths today; three spellings. |
| Opening a database | `openEncryptedDb` (`db-helpers.js:177-215`) | `prepareConnection` (`prepare-connection.ts`) | The CLI never registers `REGEXP`, which the server promises on the LLM-logs database. |
| `qt_text` decoding | `text-codec.js` (90 lines) | `lib/database/text-compression.ts` | None today. |
| `qtap://` addresses | `qtap-uri.js` (171 lines), `rowQtapUri` (`docs-commands.js:454`) | `lib/doc-edit/qtap-uri.ts` | The CLI prints a store's name for a store called "General", "Project" or "Self"; the server prints its id, because those names are reserved scopes. |
| Which store a name means | `requireMount` (`docs-commands.js:393`), `sync-command.js:179` (SQL `LOWER(name) = LOWER(?)`) | `matchStoreRef` (`lib/mount-index/store-ref.ts`) | SQLite's `LOWER` folds ASCII only and nothing trims, so "émile notes" does not find "Émile Notes". |
| Stale-chat window | `STALE_CHAT_RETENTION_DAYS = 30` (`maintenance-commands.js:42`) | `resolveStaleChatDays` (`retention-constants.ts`) | `maintenance status` ignores the instance's `dataRetention.staleChatDays`. |
| Which database holds a table | `DB_DOMAINS` / `TABLE_DB` (`db-commands.js:24-54`) | `sqlite_master` of each file | Lists `wardrobe_items`, misses `group_doc_mount_links` and `group_character_members`; `openDbForTable` (`:168-173`) has no caller. |
| Instance lock | `lock-helpers.js` (878 lines) | `instance-lock.ts` (1,667 lines) | Verdict pinned by `instance-lock-verdicts.fixture.json`; no drift found. |
| `.dbkey` | `dbkey.js` (188 lines) | `lib/startup/dbkey.ts` (660 lines) | Format pinned by `dbkey-cli-format.test.ts`. The CLI keeps fields it does not own across a rewrap; the server's `changePassphrase` drops them, losing `minServerVersion` (#508). |
| Archived character bundle | `tryDecryptArchiveBundle` (`db-commands.js:1219`) | `decryptArchive` (`lib/characters/archive-crypto.ts`) | None found; a third hand copy of the PBKDF2 and AES-GCM steps. |
| Server download cache | `download-manager.js` | the desktop shell's own downloader | One directory and one `.version` for both programs, each deleting it before extracting its own version (#507). |

## 2. Goal

- One generated bundle, `packages/quilltap/lib/cli-core.generated.js`, built from `lib/cli-core/index.ts`, which re-exports pure server modules where they already live. Its inputs are a fixed list, and two grep-tests keep it pure and keep hand copies from coming back.
- One "which instance" resolver, `resolveInstanceRoot`, in the core. Every CLI command, `themes` and the server start included, goes through the CLI's one wrapper of it.
- The CLI writes to document stores only through the running server. Reads stay offline.
- The lock and `.dbkey` rules are one source each: a pure core module beside each server module, bundled into the CLI. The fixture and round-trip tests stay and keep passing unchanged.
- The CLI's server cache is `<root>/<version>/`, extracted atomically and pruned, in a root the desktop shell does not use. A contract document tells the shell how to do the same in its own root.

## 3. Non-goals

- Flag parsing, `--json` envelopes, exit-code tables, the server client (port lookup and identity check, #490), the command catalogue, new verbs and help-text wording are [the CLI-surface spec](refactor-4-17-cli-surface.md). This spec removes duplicated logic under the commands; that spec reshapes the commands. The first-run download's time limit (#498) is also that spec's, though it lives in the file Phase 3 edits.
- Stamping the CLI version at release (#527) is [the gates spec](refactor-4-17-gates-and-tooling.md).
- One instance registry shared with the desktop shell, and the shell's own copies of the OS default folder, are not proposed. The shell is a separate repository.
- The shell's Docker mode binds only the data directory, so folder-backed stores are not visible in the container. That is a bug in the shell's repository and is to be filed there. Its fix is to run the CLI's existing `quilltap docs docker-mounts` planner, as `scripts/start-quilltap-docker.ts` does. Nothing in this repository changes for it.
- No schema change, migration, export, import or backup change.

## 4. Known state

**Verified** (2026-12-07, by reading unless marked "run"):

- #502, run: a throwaway script that called `docsCommand` against a scratch instance and folder store, with `--port 59871` so nothing answered. The plain copy reported `fs-link`, the two files had the same inode with link count 2, and an append to the copy showed in the original. `copy --force a.md a.md` and `copy --force a.md A.md` exited 1 with `ENOENT` and left the folder empty. `move a.md A.md` exited 2, "Destination already exists".
- Store-state rules and atomic writes (#530): none of the direct branches calls `assertStoreWritable` (`lib/mount-index/capabilities.ts`); they read `basePath` and go to `fs`. A forced direct write is `fs.writeFileSync` over the file (`docs-commands.js:1898`).
- #505: `resolveBaseDir` and the `--instance` block in `themesCommand` (`theme-commands.js:1085-1100`) never consult the registry's default. A bare `quilltap` (start the server) also ignores it, but `help/cli-instances.md:119` documents that, and it stays.
- Tilde in `QUILLTAP_DATA_DIR` (#506), run: with `QUILLTAP_DATA_DIR='~/qt-b5-example'`, the CLI's resolver returned `~/qt-b5-example/data` (relative to the working directory), and the server's `getBaseDataDir()` returned `$HOME/qt-b5-example`.
- `REGEXP` on CLI connections (#503), run: a scratch database opened with `openEncryptedDb` answered "no such function: REGEXP" to a `REGEXP` query; `qt_text` worked.
- Reserved store names in printed addresses (#504), run: the CLI's `formatDocStoreUri` produced `qtap://General/folder/a.md` and `qtap://project/folder/a.md`; the server's `parseQtapUri` read them as the general and project scopes. The server's producer returned the store id for all three reserved names.
- Non-ASCII store names (#510), run on a throwaway mount-index database with a store named "Émile Notes": `docs show "Émile Notes"` found it; `docs show "émile notes"` and `docs show " Émile Notes "` printed "No mount point found".
- Stale-chat window (#509): the four CLI literals at `maintenance-commands.js:40-43`; `STALE_CHAT_RETENTION_DAYS` is used at `:168` and `:224`; the server reads `dataRetention.staleChatDays` (default 30, bounds 1–3650 in `DataRetentionSettingsSchema`).
- #507: CLI `getCacheDir` and the shell's cache constant (read in the shell's repository) name the same directory on macOS, Windows and Linux; CLI `ensureStandalone` calls `rmSync(cacheDir)` after the download and accepts only an exact `.version` match; both download to `os.tmpdir()/quilltap-standalone-<version>.tar.gz`. The CLI symlinks its own `better-sqlite3`, `sharp` and (where needed) `node-pty` into the tree's `node_modules`.
- #508: `changePassphrase` (`lib/startup/dbkey.ts:513-568`) writes the object `encryptPepper` returns, which has only the ten wrapper fields; `minServerVersion` is added by `patchDbKeyFileVersion` (`version-guard.ts:235-250`) only at startup.
- Table list: `openDbForTable` has no caller; `schemaForTable` tries all three databases anyway. On V4test (run, read-only `db schema --json`) the main database has 50 tables, the logs 4, the mount index 12; no table name except `sqlite_stat1` / `sqlite_stat4` is in two files; `wardrobe_items` is still present in main (its drop migration waits on two startup flags). `docs/developer/DDL.md` puts `### log_entries` (`:2113`) under the main-database heading, though the table is in the LLM-logs database (`log-entries.repository.ts:39`, `dbTarget: 'llmLogs'`).
- Purity, run: a throwaway esbuild bundle of the candidate modules (text compression, `qt_text`, the key pragma, `prepareConnection`, `REGEXP` with `safe-regex`, `qtap-uri`, `store-ref`, `store-names`, `pepper-crypto`) came to 9,296 bytes minified, and its inputs were those files and `unique-mount-point-name.ts` only.

**Traced, not reproduced:**

- A re-extract deleting the tree a running server is using breaks that server once it loads a chunk it had not loaded yet. Not run. Phase 3's test covers the mechanism instead: a version directory in use is never deleted.

## 5. Design

### 5.1 The core bundle

`lib/cli-core/index.ts` holds only `export … from` lines. The modules stay where they are, so no server import moves. `lib/cli-core/inputs.json` lists every file the bundle may contain, as repository-relative paths. `scripts/build-cli-core.mjs` bundles the entry with esbuild (CommonJS, `platform: 'node'`, `target: 'node20'`, minified with `keepNames`, `better-sqlite3` external, `@/` resolved to the root as the theme script does). It writes `packages/quilltap/lib/cli-core.generated.js` with the same "GENERATED FILE — DO NOT EDIT BY HAND" header. With `--check` it fails when the file is stale, and in both modes it fails when esbuild's metafile inputs differ from `inputs.json`. `package.json` gains `build:cli-core`, and `npm run lint` gains `node scripts/build-cli-core.mjs --check` after the two existing checks. The esbuild plugin and the write-or-check tail of the theme script move to `scripts/lib/cli-bundle.mjs`, used by both scripts. There is no logger stub: nothing in the core imports a logger. A module that logs takes a `log` argument, and when it is left out nothing is logged.

| Module (in `inputs.json`) | Today | Seam needed first | Phase |
|---|---|---|---|
| `lib/database/text-compression.ts` | pure (`zlib`) | none | 4 |
| `lib/database/backends/sqlite/text-codec-function.ts` | pure | none | 4 |
| `lib/database/backends/sqlite/sqlcipher-key.ts` | reads `process.env.ENCRYPTION_MASTER_PEPPER` | `applySqlcipherKey(db, pepper = process.env.ENCRYPTION_MASTER_PEPPER ?? null)`; the CLI always passes a string or `null` | 4 |
| `lib/database/backends/sqlite/prepare-connection.ts` | pure | `prepareConnection(db, spec, pepper?)` passes the pepper through; gains `MOUNT_INDEX_CONNECTION` and `LLM_LOGS_CONNECTION` (`sqlFunctions: [registerRegexpFunction]`), which `sibling-database.ts` then spreads into its two specs | 4 |
| `lib/database/backends/sqlite/regexp-function.ts`, `lib/utils/safe-regex.ts` | pure | none | 4 |
| `lib/doc-edit/qtap-uri.ts` | pure (type-only import of `./path-resolver`) | none | 5 |
| `lib/mount-index/store-ref.ts`, `store-names.ts`, `unique-mount-point-name.ts` | pure | none | 5 |
| `lib/background-jobs/maintenance/retention-windows.ts` (new) | — | split from `retention-constants.ts`, which imports `@/lib/instance-settings`. The new file holds the constants, `DAY_MS`, `retentionCutoff` and `staleChatDaysFromSetting(raw: string \| null): number` (parses the `dataRetention` row; an integer 1–3650 or the 30-day default). `retention-constants.ts` re-exports it and keeps `resolveStaleChatDays` | 5 |
| `lib/paths/instance-root.ts` (new) | — | see 5.3; `lib/paths.ts` imports `platformAppDir` and `expandHome` from it | 6 |
| `lib/database/backends/sqlite/instance-lock-core.ts` (new) | — | split from `instance-lock.ts`; cut `@/lib/logger`, `@/lib/process/child-env` and every `globalThis` slot (5.6) | 8 |
| `lib/startup/pepper-crypto.ts` | pure (`crypto`) | none | 9 |
| `lib/startup/dbkey-file.ts` (new) | — | split from `dbkey.ts`; cut `migrations/lib/logger`, `@/lib/paths`, `./passphrase-cache` and the module state (5.7) | 9 |
| `lib/characters/archive-format.ts` (new) | — | split from `archive-crypto.ts`; cut `@/lib/startup/dbkey` (state) and `@/lib/startup/passphrase-cache` (5.7) | 9 |

The write-side store modules (`file-ops.ts`, `capabilities.ts`, `store-write-guard.ts`, `store-path-fold.ts`) are not in the core, because nothing in the CLI writes to a store any more (5.4).

The CLI requires the bundle lazily, as it requires everything else, so commands that need none of it load none of it.

### 5.2 Gates for the core

- **Purity:** `__tests__/unit/cli/cli-core-purity.test.ts` walks the static imports from `lib/cli-core/index.ts`, resolving `@/` and relative paths. It fails when a reached file imports anything other than a Node built-in, a type, or another reached file, or names one of `@/lib/logger`, `@/lib/repositories`, `@/lib/instance-settings`, `next`, `react` or `zod`. It also fails when the reached set differs from `inputs.json`. The build script's metafile check catches the same drift at lint time.
- **No hand twins:** `__tests__/unit/cli/cli-no-hand-twins.test.ts` scans `packages/quilltap/bin` and `packages/quilltap/lib` (`*.js`, excluding `*.generated.js` and `__tests__/`), with comments stripped, and fails on any of these. Each row is added in the phase that removes its last match:

| Phase | Pattern | Last seen in |
|---|---|---|
| 1 | `function directFsFileOp`, `function requireServerForDb`, `function fsAbsolute` | `docs-commands.js` |
| 4 | a `pragma(` call that sets `key`; `brotliDecompress`; a `.function(` call registering `qt_text` or `regexp` | `db-helpers.js`, `text-codec.js` |
| 5 | `'qtap://'` as a string literal, `/LOWER\(\s*name\s*\)\s*=\s*LOWER/`, `/_RETENTION_DAYS\s*=/` | `qtap-uri.js`, `docs-commands.js`, `sync-command.js`, `maintenance-commands.js` |
| 6 | `'Application Support'`, a read of `process.env.QUILLTAP_DATA_DIR` | `platform-paths.js`, `instances.js`, `db-helpers.js`, `theme-commands.js` |
| 7 | `TABLE_DB`, `DB_DOMAINS` | `db-commands.js` |
| 8 | `/HEARTBEAT_FRESH_MS\s*=/`, `/CLAIM_MUTEX_(WAIT\|POLL)_MS\s*=/`, `/QUILLTAP_PROCESS_PATTERN\s*=/`, `function linkFileIntoPlace` | `lock-helpers.js` |
| 9 | `pbkdf2Sync(`, `createCipheriv(`, `createDecipheriv(`, `__quilltap_no_passphrase__` | `dbkey.js`, `db-commands.js` |

- **Existing scans:** `journal-mode-chokepoint.test.ts`, `scoring-chokepoint.test.ts` and `blob-facade-chokepoint.test.ts` scan `packages/quilltap/lib`. They skip `*.generated.js` from Phase 4 on. A generated file's source is scanned where it lives.

### 5.3 One instance resolver

`lib/paths/instance-root.ts` (pure):

```ts
export type InstanceRootSource =
  'data-dir-flag' | 'instance-flag' | 'environment' | 'registered-default' | 'platform-default';
export type InstanceFallbacks = 'all' | 'no-registered-default' | 'explicit-only';
export interface RegisteredInstance { name: string; path: string; passphrase?: string }
export interface InstanceRoot {
  root: string;                 // absolute; holds data/, files/, logs/, themes/
  dataDir: string;              // root + '/data'
  source: InstanceRootSource;
  instance: RegisteredInstance | null;
  unusableDefault?: { name: string; reason: string };
}
export function resolveInstanceRoot(req: {
  dataDir?: string; instance?: string; fallbacks: InstanceFallbacks;
  env: Readonly<Record<string, string | undefined>>; homedir: string;
  platform: NodeJS.Platform; inDocker: boolean;
  lookupInstance(name: string): RegisteredInstance;   // throws for an unknown name
  defaultInstanceName(): string | null;
}): InstanceRoot;
export function platformAppDir(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, homedir: string): string;
export function expandHome(p: string, homedir: string): string;  // a leading '~' → homedir, as lib/paths.ts does today
export class InstanceRootError extends Error {}
```

Order, first match wins, matching `help/cli-instances.md`:

1. Both `dataDir` and `instance`: throw `InstanceRootError('Specify either --instance or --data-dir, not both.')`.
2. `--data-dir`: `path.resolve(expandHome(dataDir))`.
3. `--instance`: `lookupInstance(name)`, its path expanded and resolved.
4. With `fallbacks: 'explicit-only'` and neither flag: throw a usage error.
5. `QUILLTAP_DATA_DIR`, non-empty and not `inDocker`: expanded and resolved. The server ignores the variable inside Docker (`lib/paths.ts:228-235`), so the CLI ignores it there too.
6. With `fallbacks: 'all'`: the registered default. If its lookup throws, fall through and set `unusableDefault`.
7. The platform default: `/app/quilltap` when `inDocker`, else `platformAppDir(...)`: macOS `~/Library/Application Support/Quilltap`, Windows `%APPDATA%\Quilltap` (else `~/AppData/Roaming/Quilltap`), anything else `~/.quilltap`.

The CLI's one door is `resolveDataDirAndPassphrase` in `db-helpers.js`. It keeps its name, so the eleven callers that already use it do not change. It becomes a wrapper that supplies the registry (`instances.js`), `process.env`, `os.homedir()`, `process.platform` and the CLI's Docker test (`DOCKER_CONTAINER === 'true'` or `/.dockerenv`). It returns `{ root, dataDir, passphrase, instanceName, source, usedPlatformDefault }`. On `unusableDefault` it prints one line to stderr: the registered default could not be used, the reason, and the folder used instead. Today it falls through silently.

| Call site | Today | After |
|---|---|---|
| `docs`, `memories`, `sync`, `maintenance`, `migrations`, `file-verify`, `logs`, `memory-diff`, `db` (both pre-flights in `bin/quilltap.js`), `resolveServerPort` | `resolveDataDirAndPassphrase` | the same name, `fallbacks: 'all'` |
| `themes` (`resolveBaseDir`, `getThemesDir`, the `--instance` block at `theme-commands.js:1085-1100`) | its own chain without the default | `fallbacks: 'all'`, using `root` (#505) |
| Server start (`bin/quilltap.js:377-392`) | flags only | `fallbacks: 'no-registered-default'`; `QUILLTAP_DATA_DIR` is still set for the child only when the source is a flag, so the server's own Docker rule keeps deciding otherwise |
| `instances restore-key` (`dbkey-restore.js` `resolveTarget`) | name or `--data-dir`, required | `fallbacks: 'explicit-only'`; still accepts a path ending in `data/` |
| Registry location (`instances.js` `getAppDir`) | its own OS switch | `platformAppDir(...)`, which is not Docker-aware, as today |

`platform-paths.js` and `resolveDataDir` (`db-helpers.js:11-23`) are deleted. On the server, `getPlatformDefaultBaseDir` takes its three non-Docker branches from `platformAppDir`, and `getBaseDataDirWithSource` expands the variable with `expandHome`. The server keeps its own `isDockerEnvironment`, which also treats an existing `/app` directory as Docker. The CLI's comment on why it does not (`platform-paths.js:12-14`) moves to the wrapper.

Help: in `help/cli-instances.md`, "Which instance a command uses" names `themes` among the commands. It keeps the note that starting the server skips the registered default, and adds that `~` works in `QUILLTAP_DATA_DIR`, that the variable is ignored inside the Docker image, and the new warning line. The README's "Resolution precedence" line gets the same changes.

### 5.4 Store writes need the server

The owner decided that the CLI's offline ("direct mode") writes go. With no server answering, `docs write`, `delete`, `mkdir`, `move` and `copy` change nothing on disk and stop:

```
Cannot reach the Quilltap server at localhost:<port>. 'docs <verb>' changes a document store, and only the running server writes to stores.
Start Quilltap first (quilltap, or quilltap --instance <name>), then run the command again. Pass --port if it runs on another port.
```

The exit status is **6**, "server needed but unreachable" in the CLI-surface spec's exit-code table. Every `docs` path that needs the server and finds none goes through one helper in `docs-commands.js`, `exitServerUnreachable(verb, port)`. That covers the five verbs above, `write --base64`, `read --base64`, `link`, `rmdir`, `mvdir`, `scan`, `reindex`, `embed` and semantic `grep`, so all of `docs` answers 6 for this one case. The CLI-surface spec's server client replaces the helper when it lands. With a server answering, nothing changes.

Deleted from `docs-commands.js`: `requireServerForDb`, `loadMountBasePath`, `fsAbsolute`, `directFsFileOp`, the direct branches after the HTTP attempt in `handleWrite`, `handleDelete`, `handleMkdir` and `handleFileOp`, and every `mode: 'direct'` result. `tryFetch` and `isConnectionRefused` stay.

Documentation, same phase:

- `docs --help` (`docs-commands.js:150-154`): reads open the mount index directly; anything that changes a store, or uses the search index, needs the running server and exits 6 without it. The "Write subcommands (server required for database-backed mounts)" heading loses its qualifier.
- `help/cli-docs.md`, "When the server is needed": delete the paragraph about writing folder stores directly (`:20`); the second bullet names `write`, `delete`, `mkdir`, `move` and `copy` among the server verbs; add exit status 6 where the page lists exit statuses.
- `packages/quilltap/README.md` (`:256`): add that the server verbs exit 6 when it is down.
- `docs/developer/CLI.md` (`:52`): "`docs write` on a database store already requires the server" becomes "every `docs` write requires the server".
- `docs/developer/rules/document-stores.md`: one sentence: the CLI writes to stores only through `file-ops.ts`, over HTTP.

### 5.5 What else the CLI takes from the core

- **Connections (Phase 4):** `openEncryptedDb` calls `prepareConnection(db, spec, pepper)` with `MAIN_DATABASE_CONNECTION`, `LLM_LOGS_CONNECTION` or `MOUNT_INDEX_CONNECTION`, picked by `openMainDb` / `openLlmLogsDb` / `openMountIndexDb`. It wraps the thrown error in today's friendly message. `text-codec.js` is deleted. `decodeCompressedTextInRows` moves into `db-helpers.js` over the core's `blobToText`. The try/catch around the `qt_text` registration goes (the CLI depends on `better-sqlite3-multiple-ciphers` `^13.2.0`, which has `db.function`). `data-and-jobs.md`'s `prepareConnection` paragraph adds the CLI to the openers.
- **Stores and addresses (Phase 5):** one `findStore(db, spec)` in `db-helpers.js` loads `doc_mount_points` and returns the match from `matchStoreRef` (name, then id, then former name). It first reports an ambiguous name, as today, when two rows fold equal under `foldStoreName`. `requireMount` and `sync-command.js` call it; `findMountByFormerName` is deleted. `rowQtapUri` calls the core's `formatDocStoreUri({ mountPointName, mountPointId, path, nameIsAmbiguous })`. `qtap-uri.js` is deleted and `sync-command.js` imports the parser from the core. `document-stores.md`'s `matchStoreRef` bullet drops "the CLI cannot import it and mirrors the last step in SQL", and the CLI clause of `store-ref-chokepoint.test.ts` asserts `matchStoreRef` instead of `findMountByFormerName`.
- **Retention (Phase 5):** `maintenance-commands.js` imports the windows and computes the stale cutoff from `staleChatDaysFromSetting` over the `instance_settings` row `dataRetention`. It reads that table already (`:122`). The README line "Retention windows mirror …" says they come from the server's source.

### 5.6 The lock core

`lib/database/backends/sqlite/instance-lock-core.ts` holds what both sides need and nothing with process lifetime:

- types `LockFileContent`, `LockHistoryEntry`, `LockEvent`, `EnvironmentType`, `LockFileRead`, `LockClaimFacts`, `LockClaimDecision`;
- constants `HEARTBEAT_INTERVAL_MS`, `HEARTBEAT_FRESH_MS`, `CORRUPT_LOCK_SETTLE_MS`, `CLAIM_MUTEX_WAIT_MS`, `CLAIM_MUTEX_POLL_MS`, `MAX_HISTORY_ENTRIES`, `MAX_ACQUIRE_ATTEMPTS`;
- `decideLockClaim`, `readLockFile`, `writeLockFile`, `linkFileIntoPlace`, `createLockFileExclusive`, `createLockFileWithoutHardLinks`, `addHistoryEntry`, `detectEnvironmentType`, `isPidAlive`, `pidLooksLikeNode(pid, { env, log })`;
- `buildLockRecord({ pid, hostname, environment, processTitle, processArgv0, port, now })`;
- the claim mutex: `claimMutexPathFor`, `createFileExclusive`, `claimMutexIsOurs`, `breakAbandonedClaimMutex`, `waitForClaimMutex`, `replaceLockUnderClaimMutex`, and `removeLockUnderClaimMutex`, which moves in from the CLI (the server has no copy).

Every function that logs takes an optional `log` (`{ debug, info, warn, error }`). The process probe's environment is an argument: the server passes `childProcessEnv()` and the CLI passes what it passes today, so the move changes nothing.

Server lifecycle stays in `instance-lock.ts`: the `globalThis` slots (active path, owner, heartbeat interval and failure count, shutdown handler), `startLockHeartbeat` with its shutdown on lock loss, `registerInstanceLockShutdownHandler`, `acquireInstanceLock` / `releaseInstanceLock` / `releaseActiveInstanceLock`, the listening-port rules, and the `describe*` messages. `instance-lock.ts` re-exports the core's public names, so its importers do not change.

CLI lifecycle stays in `lock-helpers.js`: `acquireWriteLock` / `releaseWriteLock`, its unref'd heartbeat that stops beating on loss, exit handlers, `getLockStatus`, `--lock-clean` / `--lock-override`, and `resolveServerPort` (the CLI-surface spec's to change). `assessLockRecord` becomes an adapter over `decideLockClaim`. It maps `held` with `heldBy: 'unrecognised-process'` to `suspect`, any other `held` to `active`, `stale` to `stale`, and a `reentrant` answer for the asker's own PID number to `stale` ("whoever wrote the lock is gone"), keeping today's reason strings. `verifyPidIsNode` becomes the core's `pidLooksLikeNode`.

The gate is unchanged: `instance-lock-verdicts.fixture.json` runs against `decideLockClaim` (`instance-lock.test.ts`) and against `assessLockRecord` (`__tests__/unit/packages/quilltap/lock-helpers.test.js`), together with `instance-lock-file-states.test.ts`, `suspend-keeps-instance-lock.test.ts`, `lock-commands-output.test.ts` and `lock-clean-refusal.test.ts`. Not one of those files is edited in Phase 8. The fixture's `about` text and the `data-and-jobs.md` lock paragraph are rewritten afterwards, in the same PR, to say the CLI's verdict is the server's function behind a vocabulary adapter.

### 5.7 The key-file core

`lib/startup/dbkey-file.ts`: `DBKEY_FILENAME`, `INTERNAL_PASSPHRASE`, the write parameters (AES-256-GCM, 32/16/32 bytes, PBKDF2 600,000 × SHA-256), `DbKeyFileData` (the ten wrapper fields plus `[field: string]: unknown`), `KEY_WRAPPER_FIELDS`, `dbKeyPathFor(dataDir)`, `readDbKeyFile(path, log?)` (with today's legacy-field rewrite), `writeDbKeyFile(path, data)` (mode 0600, creates the folder), `wrapPepper(pepper, passphrase)`, `unwrapPepper(data, passphrase): string | null` (reads the parameters from the file and checks `pepperHash`), and `rewrapDbKey(existing, pepper, passphrase)`. The last returns a fresh wrapping with every field outside `KEY_WRAPPER_FIELDS` copied across from `existing`.

`lib/startup/dbkey.ts` keeps the state machine, `process.env`, the passphrase cache and `getDataDir()`, and calls the core for every read, write, wrap and unwrap. `setupDbKey`, `changePassphrase` and `storeEnvPepperInDbKey` all write through `rewrapDbKey`. `patchDbKeyFileVersion` (`version-guard.ts`) reads and writes through the core. `packages/quilltap/lib/dbkey.js` keeps its `dataDir`-based signatures as a thin wrapper, so `instances.js`, `dbkey-restore.js` and `db-helpers.loadDbKey` do not change. `dbkey-cli-format.test.ts` is the gate and is not edited.

`lib/characters/archive-format.ts` takes the archive bundle's magic, header parsing, key derivation, `encryptArchive(plaintext, passphrase)` and `decryptArchive(data, passphrase)` with the passphrase required, and the four error classes. `archive-crypto.ts` keeps `resolveArchivePassphrase` and its two wrappers with the optional passphrase, and re-exports the rest, so its callers do not change. The CLI's `tryDecryptArchiveBundle` becomes a call to the core's `decryptArchive` that turns `ArchivePassphraseMismatchError` into `null`.

### 5.8 The standalone cache

The CLI's cache root moves to a directory the desktop shell never touches:

| OS | Root |
|---|---|
| macOS | `~/Library/Caches/Quilltap/cli-standalone/` |
| Windows | `%LOCALAPPDATA%\Quilltap\cli-standalone\` (else `~/AppData/Local/…`) |
| Linux | `$XDG_CACHE_HOME/quilltap/cli-standalone/` (else `~/.cache/…`) |

The CLI never reads, writes or deletes the old shared `…/standalone/` folder again. It is the shell's. A user without the desktop app may delete it by hand; the README says so.

`download-manager.js`:

- `getCacheRoot()` returns the root; `versionDir(root, version)` is `<root>/<version>/`. A version directory is complete when it holds `server.js` and a `.version` file whose content equals its name.
- `ensureStandalone(version, root, { force })` downloads to `<root>/.download-<version>-<pid>.tar.gz`, not to a shared temporary name. It extracts to `<root>/.extract-<version>-<pid>/`, writes `.version` last, and renames the folder to `<root>/<version>/`. If the rename finds a complete directory (another process won), it deletes its own extract and uses that one. If it finds an incomplete one, it renames that aside to `.stale-<version>-<pid>`, renames its own in, and deletes the aside copy.
- **In use:** after spawning the server, `bin/quilltap.js` writes `<root>/<version>/.in-use/<childPid>` and touches `<root>/<version>/.last-started`. It removes the marker when the child exits. A version is in use while any marker names a live PID (`isPidAlive`).
- **Pruning,** after a successful start: keep the version just started and the two most recently started others (by `.last-started` mtime), and delete the rest that are not in use. Also delete any `.download-*`, `.extract-*` or `.stale-*` entry whose PID is not alive.
- `--update` builds a fresh extract and swaps it in by the same rename. If the version is in use it refuses: "Quilltap <version> is running from this cache (PID n); stop it before --update."
- Native-module injection (`linkNativeModules`) is unchanged. It runs on the final `<root>/<version>/` at each start, and because the root is the CLI's alone, its links never meet the shell's copies.

The contract goes in `docs/developer/features/standalone-cache-shell-contract.md`, beside the existing share contract, and is listed in `.claude/commands/update-documentation.md`. Its wording:

> **Standalone cache contract.** The npm CLI and the desktop shell each run the Quilltap server from the release asset `quilltap-standalone-<version>.tar.gz`. Each keeps its own cache root and follows these rules.
> 1. **One root per program.** A program reads, writes and deletes only inside its own root. The CLI's is `<OS cache>/Quilltap/cli-standalone` (`quilltap/cli-standalone` on Linux). The shell chooses its own; it must not be the CLI's.
> 2. **One directory per version.** `<root>/<version>/` holds the extracted tree. It is complete when it holds `server.js` and `.version`, and `.version` equals the directory name. Nothing else counts as a cached version.
> 3. **Atomic install.** Download to `<root>/.download-<version>-<pid>.tar.gz`. Extract to `<root>/.extract-<version>-<pid>/`. Write `.version` last, then rename the extract to `<root>/<version>/`. If a complete directory is already there, keep it and delete your extract. If an incomplete one is there, rename it to `.stale-<version>-<pid>`, rename yours in, then delete the stale copy.
> 4. **Never remove what is running.** Before starting a server from `<root>/<version>/`, create `<root>/<version>/.in-use/<server pid>` and touch `.last-started`; remove the marker when that server exits. Never delete or replace a version directory while one of its markers names a live process.
> 5. **Prune after a successful start.** Keep the version just started and the two most recently started others. Delete other versions that are not in use, and any `.download-*`, `.extract-*` or `.stale-*` entry whose PID is not alive.
> 6. **Native modules are yours.** A program may replace modules under `<root>/<version>/node_modules/` with builds for its own runtime. Roots are not shared, so these replacements never reach the other program.
> 7. **Forced re-download** builds a fresh extract and swaps it in by rule 3, and refuses while the version is in use.

The shell's work, in its own repository: move from `…/standalone/` to a root of its own under these rules, then delete the old `…/standalone/` folder once.

### 5.9 The hand table list

`DB_DOMAINS`, `TABLE_DB` and `openDbForTable` are deleted from `db-commands.js`. `db schema` with no table lists each database's tables from `sqlite_master`, sorted, with `sqlite_*` left out. `--json` gives `{ databases }` without `domains`. `db schema <table>` looks in main, then the LLM logs, then the mount index, and reports the first that holds the table, with its `DDL.md` anchor as today. `DDL.md` moves the `log_entries` section under "LLM Logs Database Schema". The README's "Tables grouped by domain" comment becomes "Tables in each database".

### 5.10 Publishing and versions

`packages/quilltap` publishes `bin/`, `lib/` and `README.md` (`files`), automatically at release (`release.yml`). No human publish step applies to any phase. Every phase that changes `packages/quilltap/bin` or `lib` changes what the package publishes: Phases 1, 2 (the `themes` half), 3 and 4–9. Each gets its version bump from `scripts/update_version.sh` when committed on `main` or `bugfix`, and none on a feature branch. Every new generated file is under `lib/`, so it ships. No phase changes the CLI's `dependencies`, `engines` or `files`. No plugin is touched.

## 6. Phases

Each phase is one PR, leaves `npm run lint`, `npx tsc` and the unit suite green, and records itself in `docs/CHANGELOG.md` under 4.17-dev.

1. **Store writes need the server** (#502, #530). 5.4 in full: `docs-commands.js`, `help/cli-docs.md`, the README, `CLI.md`, `document-stores.md`. Test: `packages/quilltap/lib/__tests__/docs-writes-need-server.test.js` (5.2's Phase 1 patterns go in with Phase 4's test file; until then this test asserts them). Not behaviour-neutral: offline writes stop.
2. **Two twin fixes.** #508: `changePassphrase`, `setupDbKey` and `storeEnvPepperInDbKey` copy every field outside the ten wrapper fields from the file on disk into the new one (inline, the CLI's `preserveExtraFields` rule). Test: `__tests__/unit/lib/startup/dbkey-keeps-extra-fields.test.ts`. #505: `theme-commands.js` takes its root from today's `resolveDataDirAndPassphrase` (`path.dirname(dataDir)`). Test: a case in `packages/quilltap/lib/__tests__/theme-commands.test.js` with a scratch registry whose default is set. Help: `help/cli-instances.md` names `themes`.
3. **Per-version standalone cache** (#507). 5.8: `download-manager.js`, `bin/quilltap.js`, the contract document, `update-documentation.md`, the README's cache table and `--update` text. Test: `packages/quilltap/lib/__tests__/download-manager-cache.test.js`, with `HOME` and `XDG_CACHE_HOME` pointed at a temporary folder and the downloader and extractor stubbed. Version A survives installing B. A failed extract leaves no `<root>/<version>/`. Two installs racing on one version end with one complete directory. Pruning keeps three and never an in-use one. `--update` refuses on an in-use version. `…/standalone/` is never touched.
4. **The core pipeline, with connections.** 5.1 (the build script, `scripts/lib/cli-bundle.mjs`, the entry and `inputs.json` with Phase 4's rows, the lint step), 5.2's two tests, the generated-file skip in the three scans, and 5.5's connection change. Fixes #503. Tests: `prepare-connection.test.ts` gains the explicit-pepper cases; `packages/quilltap/lib/__tests__/llm-logs-regexp.test.js` opens a plaintext temporary database through `openLlmLogsDb` with the real driver and runs a `REGEXP` query.
5. **Addresses, store names, retention.** The Phase 5 rows of 5.1 and 5.5. Fixes #504, #510 and #509. Tests: `find-store.test.js` replaces `find-mount-by-former-name.test.js` and adds the non-ASCII, padded and ambiguous cases; `qtap-uri.test.js` imports from the core and adds "a store named Project prints its id"; `__tests__/unit/lib/background-jobs/maintenance/retention-windows.test.ts` pins `staleChatDaysFromSetting` to `DataRetentionSettingsSchema` over a table of rows; `maintenance-status-window.test.js` uses a 90-day setting.
6. **One instance resolver.** 5.3. Fixes #506. Tests: `__tests__/unit/lib/paths/instance-root.test.ts`, a table over the seven steps, the three fallback modes, Docker and the three platforms; `packages/quilltap/lib/__tests__/instance-resolution.test.js` drives the wrapper, the server-start path and `restore-key`; `platform-paths.test.js` retargets to `platformAppDir`. The existing `lib/paths` tests pass unchanged (server behaviour is unchanged). Help and README per 5.3.
7. **Retire the hand table list.** 5.9: `db-commands.js`, `DDL.md`, the README. Test: `packages/quilltap/lib/__tests__/db-schema-locate.test.js` with three temporary databases. Not neutral: `db schema` loses its domain groups.
8. **The lock core.** 5.6. Behaviour-neutral; the gate is the existing lock tests, unedited. The highest-risk phase: review the diff of `instance-lock.ts` for any change to the order of claim steps, and keep each function's body as it is today.
9. **The key-file and archive-bundle core.** 5.7. Behaviour-neutral apart from Phase 2's merge, which now runs through `rewrapDbKey`. Gate: `dbkey-cli-format.test.ts`, `archive-crypto.test.ts` and `dbkey-restore.test.js`, unedited, plus Phase 2's test.
10. **The bind address, the job-start route, and a stopped start-up (added 2026-12-10, owner; stage 9b).** `server.ts` takes its bind address from `QUILLTAP_HOST`; `HOSTNAME` counts only when it holds an IP address or `localhost` (what a launcher or a container sets), never a machine's name, and a bind that is not loopback is logged as a warning. The Dockerfile sets `QUILLTAP_HOST` beside `HOSTNAME`. `POST /api/v1/system/jobs` starts only the job types on an explicit list, each with a schema for its payload; any other type is a 400 that names the list. A start-up that has stopped for good (the version guard, an instance lock conflict, the `failed` phase) refuses API requests at once with a 503 that says why, where the readiness gate let them through after 30 seconds (#610). Tests first. Not behaviour-neutral. Private findings: see `.claude/plans/`.

Order with the CLI-surface spec, which edits the same package: that spec needs Phases 1 and 6 before its global-flag and catalogue phases. Phases 7 and 8 edit `db-commands.js` and `lock-helpers.js`, which that spec also edits. Each lands between that spec's phases, never in parallel with one. Within this spec, Phases 1–3 stand alone and Phases 5–9 need Phase 4.

No phase is a migration. CLAUDE.md's `packages/` hard stop does not apply (the CLI publishes at release). The plugin hard stop does not apply.

**Follow-up phase (added 2026-12-11, owner): two bug issues fixed before 4.17.0.** High-risk by the owner's decision: a second independent review, a live check on a throwaway instance only, and the owner's look at the diff before it lands.

11. **The key file is written atomically; `restore-key` copes with a corrupt one.** #562: `writeDbKeyFile` and the legacy-field rewrite in `readDbKeyFile` write a temporary file in the same folder (mode 0600), flush it, and rename it over the key file, as the lock core's `writeLockFile` does; the `atomic-write` gate's pattern is widened so a write of a variable is counted. #563: `quilltap restore-key`, finding a key file it cannot parse, says so, keeps the file as a timestamped backup byte for byte, and writes the restored key; its read-back check stays strict.

## 7. Tests and gates

- New: the tests named in each phase; `cli-core-purity.test.ts` and `cli-no-hand-twins.test.ts` (5.2); `scripts/build-cli-core.mjs --check` in `npm run lint`. If the gates spec's shared grep-test file walker has landed, the two new tests use it.
- Kept as gates and not edited: `instance-lock-verdicts.fixture.json` with both suites, `dbkey-cli-format.test.ts`, `archive-crypto.test.ts`, and the CLI suites under `__tests__/unit/packages/quilltap/` and `packages/quilltap/lib/__tests__/`.
- By hand on V4test, with `node packages/quilltap/bin/quilltap.js`:
  - After Phase 1: `docs write --instance V4test --port 59871 <store> probe.md` exits 6 with the message, and the store's folder is unchanged. With the V4test server up on its port, the same write succeeds.
  - After Phase 4: `db --instance V4test --llm-logs "SELECT count(*) FROM log_entries WHERE message REGEXP 'e'"` answers.
  - After Phase 6: with `HOME` pointed at a scratch folder holding a registry whose default is V4test's path, `themes list` and `db schema` address the same instance. `QUILLTAP_DATA_DIR='~/…'` resolves under `$HOME`.
  - After Phase 3: start `quilltap --instance V4test --port 3005` from two CLI versions one after the other. Both version directories remain under `cli-standalone/`, and the shell's `standalone/` folder is untouched.

## 8. Decisions

**Decided by the owner (2026-12-07):**

- Decision 5, store writes need the server: offline writes to document stores are removed, reads stay offline, and `docs write/delete/copy/move/mkdir` with the server down stop with a clear "start Quilltap first" message.
- Decision 8, `--json` shapes and exit codes: one envelope and one exit-code table in one release, owned by the CLI-surface spec. This spec uses its code 6 for "server needed but unreachable".
- (2026-12-08, at S3.P9) The CLI's key-file unwrap takes the server's: a 16-byte GCM tag and the pepper-hash check; a wrong passphrase or damaged key file gives one CLI message.

**Decided by the owner (2026-12-11, Phase 11):**

- Where the key file cannot be replaced by a rename (a key file bind-mounted on its own, a folder the process cannot write, an owner that cannot be kept), it is written in place with a warning, as it was before 4.17, and not refused. A full disk, an I/O error or any other failure never takes that path. The coordinator ruled this in the rework round; the owner confirmed it when the diff was looked at.
- Phase 11 is high-risk: a second independent review, live only on throwaway folders, and the owner's look at the diff before it landed.

**Settled in this spec:**

- One bundle, `cli-core.generated.js`, rather than one per area, because it is about 9 KB and is loaded lazily. Overrule before Phase 4.
- `lib/cli-core/` holds the core bundle's entry and `inputs.json`, and the modules stay at their server paths, so no server import moves. The plugin kit's shared code under `lib/cli-core/plugins/` (the plugin-contract spec, §5.10; `load-module.ts` since S1.P4) also lives there and is not part of this bundle. Overrule before Phase 4. (Amended during the run, 2026-12-08, at S3.P4, to agree with the plugin-contract spec.)
- Purity is an exact input list checked by the build script and by a Jest test, with no logger stub; modules that log take a `log` argument. A stub would let a module that imports the logger in, and the logger is the usual way a module reaches process state. Overrule before Phase 4.
- The three chokepoint scans that include the CLI skip `*.generated.js`, because the generated code is scanned at its source path. Overrule before Phase 4.
- Every `docs` verb that needs the server exits 6 through one helper, not only the five that lost their offline path, so `docs` has one answer for one condition. Overrule before Phase 1.
- `resolveDataDirAndPassphrase` keeps its name as the CLI's one door, to spare eleven call sites the CLI-surface spec will touch again. Overrule before Phase 6.
- A registered default that cannot be used now prints one warning line before falling through. Today the fallback is silent, and a deleted instance folder then opens the platform default with no word. Overrule before Phase 6.
- The CLI ignores `QUILLTAP_DATA_DIR` inside the Docker image, as the server does, so the two never disagree there. Overrule before Phase 6.
- `restore-key` still needs an explicit target (`fallbacks: 'explicit-only'`), because it rebuilds a key file. Overrule before Phase 6.
- The server keeps its `/app` heuristic in `isDockerEnvironment`, and the core shares only the OS default folders. Changing the server's Docker test reaches `host-rewrite.ts`, `persistent-target.ts` and the Almanack, which is outside this spec. Overrule before Phase 6.
- Bare `quilltap` does not use the registered default, as `help/cli-instances.md` documents today, and `themes` follows the subcommand rule. Both are defaults of the 4.17 set.
- `db schema` drops its hand-made domain groups rather than generating them from `DDL.md`. The per-table `DDL.md` anchor already points at the documentation. Overrule before Phase 7.
- Lock and key-file orchestration stays separate on each side. Only the records, the verdict, the file primitives and the claim mutex are shared, because the server's heartbeat shuts the server down on lock loss and the CLI's does not, by design. The CLI keeps its active / suspect / stale wording as an adapter. Overrule before Phase 8.
- The archived-bundle decryption joins the key-file core. It is a third hand copy of the same PBKDF2 and AES-GCM steps. Overrule before Phase 9.
- The CLI's cache moves to its own root, `cli-standalone`, and keeps three versions. A version is in use while a marker names the live server PID. Moving the root fixes #507 on the CLI side without waiting for the shell, and the shared single directory could not hold both programs' native modules anyway. Overrule before Phase 3.
- The stale-chat bounds are pinned to `DataRetentionSettingsSchema` by a test, not by an import, so `lib/schemas` does not import from `lib/background-jobs`. Overrule before Phase 5.
- Defaults of the 4.17 set applied here: generated bundles from `lib/cli-core/` with `--check` in lint; no npm workspaces and no new published package; the cache is `<cache>/<version>/` with an atomic extract.

## 9. Outcome

### Phase 1 (S3.P1), 2026-12-07

Landed as §5.4 describes. The direct branches, `requireServerForDb`, `loadMountBasePath`, `fsAbsolute`, `directFsFileOp` and every `mode: 'direct'` result are gone; `exitServerUnreachable(verb, port)` answers exit 6 for every `docs` verb that needs the server. `docs-writes-need-server.test.js` (22 tests) failed 21 of 22 against `HEAD`'s `docs-commands.js`, and carries the Phase 1 no-hand-twins patterns until Phase 4's test file. No existing test used direct mode.

Departures:

- **Two wordings of the first line.** §5.4's "changes a document store, and only the running server writes to stores" is used for the eight verbs that change a store (`write`, `delete`, `mkdir`, `move`, `copy`, `link`, `rmdir`, `mvdir`); `read --base64`, `scan`, `reindex`, `embed` and `grep --semantic` say "needs the running server" instead, since they change nothing. Same second line, same exit 6.
- **Only a refused connection is "unreachable".** `scan`, `grep --semantic`, `reindex` and `embed` now go through `tryFetch` like the write verbs; any other fetch error is an ordinary error (exit 1), where before any fetch error was reported as an unreachable server.
- `help/cli-docs.md` has no exit-status list, so status 6 went into its troubleshooting entry, which merges the two old "cannot reach" entries.
- Live pass on V4test: with `--port 59871`, `docs write` exited 6 with the message and the folder store was unchanged; with the server up, the same write and a delete succeeded. `docs scan` by name answered 404 there, which is #500 (S4.P1), not this row.

### Phase 2 (S3.P2), 2026-12-07

Landed as §6 Phase 2 describes. #508: `rewrapPepper(existing, pepper, passphrase)` in `lib/startup/dbkey.ts`, with a private `KEY_WRAPPER_FIELDS`, is the one wrap all three writers use; `DbKeyFileData` gained the `[field: string]: unknown` index signature §5.7 gives it. `dbkey-keeps-extra-fields.test.ts` (6 tests, real temp files) failed 4 of 6 against `HEAD`'s `dbkey.ts`; the two that passed are controls (a failed change leaves the file byte-for-byte; the wrapping itself is never copied). #505: `themesCommand` takes its root from `resolveDataDirAndPassphrase` (`path.dirname(dataDir)`); `resolveBaseDir` and the hand `--instance` block are gone. Five cases in `theme-commands.test.js`, with `os.homedir()` spied to a scratch folder holding the registry, failed 2 of 5 against `HEAD` (the three precedence controls passed).

Key-file writers found: on the server, `setupDbKey`, `changePassphrase`, `storeEnvPepperInDbKey` (all three dropped extra fields), `patchDbKeyFileVersion` (`version-guard.ts`, read-modify-write, kept them) and `readDbKeyFile`'s legacy `hasPassphrase` strip (kept them); in the CLI, `instances restore-key` (`preserveExtraFields`, kept them; its backup restore copies the old file back whole) and `dbkey.js`'s own legacy strip (kept them).

Departures:

- `validate` and `create` resolve no instance, so a bad registry cannot stop them; before, `--instance` was resolved for every verb.

### Phase 3 (S3.P3), 2026-12-07

Landed as §5.8 describes, with the contract in `standalone-cache-shell-contract.md`. `download-manager-cache.test.js` (15 tests) failed 15 of 15 against `HEAD`'s `download-manager.js`; the race is simulated in one process (the other process's complete copy appears during this one's extract), since two installs of one version in one process would share a PID.

Departures:

- **The launcher holds the version too.** `bin/quilltap.js` writes `.in-use/<launcher pid>` as soon as `ensureStandalone` returns and swaps it for the server's PID after the fork, so a pruning launcher of another version cannot remove the folder in the moment before the server's marker exists. Both markers are cleared on the launcher's `exit`.
- **Pruning renames before it deletes.** A version being pruned is renamed to `.stale-<version>-<pid>` first, so no process sees it half deleted.
- **`getCacheRoot` reads `$HOME` itself** on macOS and Linux before falling back to `os.homedir()`. In a real process the two agree; under Jest `os.homedir()` reads the real environment, not the test's copy, so without this the tests would reach the real cache.
- `isPidAlive` is now exported from `lock-helpers.js` for the in-use check rather than copied.
- `download-stall.test.js`'s last assertion now checks that the root holds nothing after a failed download, instead of that the root does not exist (it is created for the `.download-*` file).
- No help page describes the CLI's download cache, so none changed; the CLI README is that documentation.

- During the work a test run wrote fake versions into the real `~/Library/Caches/Quilltap/cli-standalone/` (under Jest, `os.homedir()` ignores a test's `HOME`); the folder was new and was deleted, and the desktop app's `standalone/` was untouched. `getCacheRoot` now reads `$HOME` first on macOS and Linux, and the test refuses to run unless the cache root is inside its temp folder.
- `help/cli-instances.md` gained "Where the command-line tool keeps the server".
- The hand check with two CLI versions waits for a release: version B must be a published tag that contains this change (runbook §9).

### Phase 4 (S3.P4), 2026-12-08

Landed as §5.1, §5.2 and §5.5's connection item describe. `lib/cli-core/index.ts` re-exports `prepareConnection`, the three connection specs, `blobToText` and `isCompressedTextBlob`; `cli-core.generated.js` is 4,519 bytes. `scripts/lib/cli-bundle.mjs` holds the `@/` resolver (with the theme engine's logger redirect as an option), the shared esbuild options with a metafile, the header and the write-or-check tail; the theme engine's generated file is byte-for-byte unchanged. `openEncryptedDb` takes a `connection` option (`main`, `llm-logs`, `mount-index`) and passes `pepper || null`. `llm-logs-regexp.test.js` (7 tests, the real driver on temporary databases) failed 3 of 7 against `HEAD`, each with "no such function: REGEXP"; the four that passed are controls (`qt_text`, the friendly wrong-key message, the environment's pepper ignored, `openMainDb`). `prepare-connection.test.ts` gained four explicit-pepper cases and two on the specs.

Departures:

- **`inputs.json` has nine files, not seven.** `regexp-function.ts` has used `createCache` since S11.P4, so `lib/utils/cache.ts` and `lib/utils/process-singleton.ts` are inputs; both are pure. The entry itself is listed, so the list equals esbuild's inputs exactly.
- **The entry is in the orchestration layer**, by a path rule in `architecture/layers.json`: it re-exports from data now and from domain and orchestration in Phases 5 and 9, while the rest of `lib/cli-core/` stays core.
- **A third opener.** `memory-diff-command.js` keyed its own connection; it now uses `openMainDb`. The raw `db` path in `bin/quilltap.js` and `db backup`'s snapshot check pass the target's connection.
- The Phase 1 patterns moved from `docs-writes-need-server.test.js` into `cli-no-hand-twins.test.ts`. The purity test counts lazy imports as imports (esbuild bundles them).
- `lib/cli-core/plugins/load-module.ts` (S1.P4) stays where it is and is not in this bundle; §5.1's "only the entry and `inputs.json`" does not hold for that folder while it is there.
- No help page described raw SQL on the LLM logs; `help/database-protection.md`'s "Look inside a database" and the CLI README now give a `REGEXP` example.
- Coordinator's checks: the full gate. V4test, read-only through the CLI: `db --instance V4test --llm-logs "SELECT count(*) FROM log_entries WHERE message REGEXP 'e'"` answered 4, and the `regexp('^the', message, 'i')` call form answered (0); before this row both failed with "no such function: REGEXP". The main database still opened (`SELECT count(*) FROM characters` answered 76). The open question about `lib/cli-core/plugins/load-module.ts` was settled by amending §8: the folder holds the core bundle's entry and the plugin kit's shared code, which the plugin-contract spec puts there.

### Phase 5 (S3.P5), 2026-12-08

Landed as §5.1's Phase 5 rows and §5.5's "Stores and addresses" and "Retention" items describe. The core entry re-exports the `qtap://` codec (`isQtapUri`, `parseQtapUri`, `formatQtapUri`, `formatDocStoreUri`, `QtapUriError`), `matchStoreRef`, `foldStoreName` and the retention windows with `retentionCutoff` and `staleChatDaysFromSetting`; `cli-core.generated.js` is 8,862 bytes, from fifteen inputs. `findStore(db, spec)` returns `{ store, via }`, `{ ambiguous: rows }` or null, and each `requireMount` keeps its own wording. `qtap-uri.js`, `findMountByFormerName` and `find-mount-by-former-name.test.js` are deleted. `maintenance status --json` gains `staleChatDays`.

Each issue's test failed against `HEAD` before the change: `qtap-uri.test.js`'s `docs files --json Project` printed `qtap://Project/plan.md` (#504); `find-store.test.js`'s `docs show "émile notes"` and `" Émile Notes "` exited 1 with "No mount point found", and the ambiguous pair ("Émile Notes", "émile Notes", which SQLite's NOCASE index lets both exist) showed one store (#510); `maintenance-status-window.test.js` printed "2 (no activity for 30d)" under a 90-day setting (#509). The `findStore` unit cases failed because the function did not exist.

Departures:

- **`inputs.json` has fifteen files, not fourteen.** `utility-chokepoints.test.ts` refuses a new `JSON.parse` with a fallback outside `parseJsonOr`, so `staleChatDaysFromSetting` uses it and `lib/utils/safe-json.ts` (pure) is an input.
- **The `LOWER` row of the no-hand-twins test is scoped to `doc_mount_points` and tested over the whole file.** §5.2's `/LOWER\(\s*name\s*\)\s*=\s*LOWER/` also matches the character resolver in `db-helpers.js` (`resolveCharacter`), which is not a store lookup, and the store queries span lines. The test gained an optional `wholeFile` flag for it. The three Phase 5 patterns were checked against `HEAD`'s CLI files and match `qtap-uri.js`, `docs-commands.js`, `sync-command.js` and `maintenance-commands.js`.
- `retention-windows.ts` holds every constant `retention-constants.ts` had, `ORPHAN_TERMINAL_TRANSCRIPT_GRACE_MS` included; `retention-constants.ts` is `export *` plus `resolveStaleChatDays`, unchanged.
- `docs-commands.js` and `sync-command.js` call the core's parser through `cliCore()` (exported from `db-helpers.js`), so the bundle still loads on first use.
- Existing tests edited: `docs-scan-resolves-name.test.js`, `docs-writes-need-server.test.js` and `docs-write-base64.test.js` mock `db-helpers`; their mocks now take the real `findStore` and `cliCore` and answer the store-row query, in place of `findMountByFormerName: () => null`. `store-ref-chokepoint.test.ts`'s CLI clause asserts `matchStoreRef(spec, targets)` in `db-helpers.js` and `findStore(db, spec)` in both callers.
- `data-and-jobs.md` gained the retention-window rule; `help/cli-docs.md` and `help/cli-sync.md` say how names match, and `cli-docs.md` when a printed address uses the id. No help page covers `maintenance`; the README does.
- Finding, not fixed: the CLI's character and project resolvers (`resolveCharacter`, `resolveProject` in `db-helpers.js`, and `db-commands.js`) still fold with SQLite's `LOWER`, so a non-ASCII character name typed in another case is not found. Outside this row.

- Coordinator's checks: the full gate. V4test, read-only through the CLI: `docs show "  agnes character vault  "` (padded, lowercased) found the store, where it used to print "No mount point found"; `docs files … --uri` still prints ordinary store names in its addresses; `maintenance status` printed "no activity for 30d" and `--json` gave `"staleChatDays": 30`, matching V4test, which has no `dataRetention` row. V4test has no store named Project, General or Self and no non-ASCII store name, so #504 and the non-ASCII half of #510 rest on the unit tests.

### Phase 6 (S3.P6), 2026-12-08

Landed as §5.3 describes. `lib/paths/instance-root.ts` holds `resolveInstanceRoot`, `platformAppDir`, `expandHome`, `InstanceRootError` and `DOCKER_INSTANCE_ROOT`; the core entry re-exports them, and `cli-core.generated.js` is 11,140 bytes from seventeen inputs. `lib/paths.ts` takes its three non-Docker default folders from `platformAppDir` and expands `QUILLTAP_DATA_DIR` with `expandHome`; the existing `lib/paths` tests pass unedited. `resolveDataDirAndPassphrase` wraps the core and returns `{ root, dataDir, passphrase, instanceName, source, usedPlatformDefault, unusableDefault }`; `resolveServerStartInstance` (`db-helpers.js`) is the server start's call, and `restore-key`'s `resolveTarget` (now exported) uses `'explicit-only'`. `platform-paths.js` and `resolveDataDir` are deleted; `isDockerContainer` moved into `db-helpers.js` with its comment, and `lock-helpers.js` takes it from there. `instances.js` takes `getAppDir` from `platformAppDir` and `expandPath` from `expandHome`. The Phase 6 rows of `cli-no-hand-twins.test.ts` match `platform-paths.js`, `instances.js` and `db-helpers.js` on `HEAD`.

`instance-resolution.test.js`'s #506 case failed against `HEAD`: with `QUILLTAP_DATA_DIR='~/Quilltap/Sandbox'` the wrapper returned `~/Quilltap/Sandbox/data`. `instance-root.test.ts` is the table over the seven steps, the three fallback modes, Docker and the three platforms (plus `freebsd` as "anything else").

Departures:

- **A registered default whose folder is gone is unusable.** §8 says a deleted instance folder used to open the platform default silently; on `HEAD` it did not: `resolveInstance` never checks the folder, so the default's missing path was used (and `db` reported the database missing). Only a default the lookup threw on (an unknown name, an unreadable entry) fell through silently. To give the owner's warning its intended case, the request gained `folderExists(p)`, asked of the registered default only; a flag naming a missing folder is still taken (starting the server creates it). The reason reads "its folder <path> does not exist".
- **`InstanceRootError` has a `code`** (`both-flags`, `no-target`), so `restore-key` keeps its own usage line and "not both" wording.
- **`lib/error-utils.ts` is an input.** `utility-chokepoints.test.ts` refuses a hand `err instanceof Error ? err.message : …`, so the default's lookup error goes through `getErrorMessage`, which imports nothing.
- **Paths take the answer's platform.** `platformAppDir` and `resolveInstanceRoot` use `path.win32` for `win32` and `path.posix` otherwise, so the Windows rows run on any host; on a real host this is the host's `path`. `expandHome` keeps the host's `path.join`, as `lib/paths.ts` did.
- The warning prints once per process per default name (a command may resolve several times) and suppresses the "Registered: …" hint, which would say the same thing. A registry that cannot be read at all still stops the command, as before.
- `instances --help`'s "Default Instance" paragraph names the `~`, Docker and warning rules. `help/cli-logs.md`, `cli-file-verify.md` and `cli-migrations.md` gained one sentence on the warning and a link; `platform.md` gained the resolver rule.
- Existing tests edited: `platform-paths.test.js` (retargeted to `platformAppDir`; its "QUILLTAP_DATA_DIR still wins inside the image" case is now "ignored inside the image", the owner's Docker decision; spied home), `theme-commands.test.js` (its refuse-to-run guard reads `platformAppDir` instead of `getDefaultBaseDir`), `cli-no-hand-twins.test.ts` (the Phase 6 rows).

- Coordinator's checks: the full gate. Live, read-only, with `HOME` pointed at a scratch folder holding a copy of V4test's registry entry: with V4test as the registered default, `themes list` gave byte-identical output to `themes list -d <V4test>`, and `db` reached V4test (76 characters); `QUILLTAP_DATA_DIR='~/V4link'` (a link to V4test) resolved under the scratch `$HOME`, and no folder named `~` appeared; a registered default `Gone` pointing at a missing folder printed one warning line per command and fell back to the platform default. A registry entry stored as `~/…` resolves against the current `$HOME`, which is the documented rule. Departure 1 (a default whose folder is gone counts as unusable) is what the owner's stage 6 answer described ("e.g. its folder was deleted"), so it stands.

### Phase 7 (S3.P7), 2026-12-08

Landed as §5.9 describes. `DB_DOMAINS`, `TABLE_DB` and `openDbForTable` are deleted from `db-commands.js` (nothing else in the repo used them; the two spec files only mention them). `listTables(ctx)` returns `{ main, logs, mount }` from `sqlite_master`, sorted, `sqlite_*` left out, skipping a database that will not open; `schemaOverview` prints it (`── <db> database (N tables) ──` and the names) and `--json` is `{ databases }`. `schemaForTable` tries main, logs, mount in that order (the old routing preference for a table named in the hand list is gone) and still throws "Table '<t>' not found in any database." `--grep` is untouched, so it still lists `sqlite_*` tables if the text matches one. `listTables`, `schemaForTable` and `schemaOverview` are exported for the test. `DDL.md`'s `log_entries` section moved under "LLM Logs Database Schema"; the README and `DDL.md` comment now reads "Tables in each database"; `db schema --help` no longer says "grouped by domain".

New test: `db-schema-locate.test.js` (plaintext temporary databases, real `better-sqlite3`): a table only in main, only in the logs, only in the mount index, in none, an absent database skipped, and the sorted listing without `sqlite_sequence`. No existing test edited; `CLI.md` and `help/cli-*.md` did not describe `db schema` output, so they are unchanged.

- Coordinator's checks: the full gate. V4test, read-only: `db schema` listed the main (48), logs (2) and mount (10) databases' tables; `db schema log_entries` reported `database: logs` and `db schema doc_mount_points` reported `database: mount`; `--json` held only `databases`; an unknown table answered "Table 'nosuchtable' not found in any database." The runbook's note that S6.P7 should find no `chat_settings` group to edit now holds.

### Phase 8 (S3.P8), 2026-12-08

Landed as §5.6 describes. `lib/database/backends/sqlite/instance-lock-core.ts` holds the seven types, the seven constants, `decideLockClaim`, the file primitives, `buildLockRecord`, the process probes and the claim mutex, moved from `instance-lock.ts` with their bodies unchanged except that `moduleLogger.x(` became `log?.x(` and the probe takes `env`. `removeLockUnderClaimMutex` moved in from the CLI. `instance-lock.ts` keeps the server's lifecycle and re-exports the core; `lock-helpers.js` keeps the CLI's and takes the core through `cliCore`'s bundle, so its constants, `verifyPidIsNode`, `QUILLTAP_PROCESS_PATTERN`, `detectEnvironmentType`, the record builders, the file primitives and the claim mutex are deleted. `assessLockRecord` is `decideLockClaim` behind §5.6's mapping with today's reason strings. `cli-core.generated.js` is 20,102 bytes from eighteen inputs. The gate passed unedited: the verdict table against both suites, `instance-lock-file-states.test.ts`, `suspend-keeps-instance-lock.test.ts`, `lock-commands-output.test.ts` and `lock-clean-refusal.test.ts`; afterwards the table's `about` text and `data-and-jobs.md`'s lock paragraph were rewritten. The Phase 8 rows of `cli-no-hand-twins.test.ts` match `lock-helpers.js` on `HEAD`.

Where the two copies differed:

- **`addHistoryEntry`.** The CLI's appended to `content.history || []`, the server's to `content.history`. The core takes the CLI's form. On the server `history` is always an array (`readLockFile` checks it, every record is built with one), so neither side's behaviour moves.
- **`createLockFileWithoutHardLinks`'s read-back.** The server's reads the lock with `readLockFile` (a lock record: numeric `pid`, string `hostname`, array `history`), the CLI's with `readLockRecord` (any JSON object). The core keeps the server's. They differ only if, on a filesystem without hard links, another writer replaces the file the CLI just created with an object carrying its PID and `startedAt` but no valid `hostname` or `history`.
- **The claim mutex.** The CLI ran both its replace and its remove through one `underClaimMutex`; the server's `replaceLockUnderClaimMutex` was written out. The core keeps the CLI's shape with the server's steps and log lines, so the server's sequence of file operations is unchanged.
- Cosmetic: `isPidAlive`, `verifyPidIsNode` / `pidLooksLikeNode` (the CLI passed no `env`, which Node reads as `process.env`; it now passes `process.env`), `writeAndSync`, `linkFileIntoPlace`, `createLockFileExclusive`, `breakAbandonedClaimMutex`, `waitForClaimMutex` and the constants differed only in logging and layout. The CLI's `detectEnvironmentType` (through `isDockerContainer`) made the same tests as the server's.

Departures:

- **The server wraps two names instead of re-exporting them.** `instance-lock.ts` exports `readLockFile(lockPath)` and `pidLooksLikeNode(pid)` as before, binding its logger and `childProcessEnv()`; `instance-lock.test.ts` calls `pidLooksLikeNode(4242)` with one argument, and both logged before. The server now builds `childProcessEnv()` for the Linux probe too, which does not use it.
- **`readLockRecord` stays in the CLI.** §5.6 does not move it, and it differs from `readLockFile` (an unreadable file is `corrupt`, `ENOTDIR` is `absent`, any object is a record); `getLockStatus`, `--lock-status` and the heartbeat keep it.
- **More of the core is exported than §5.6 lists:** `fileMtimeMs` (the server's corrupt-lock claim uses it), `ClaimAttempt` and `LockLog`. `tempPathFor`, `writeAndSync`, `claimMutexContent`, `readProcessCommand`, `sleepSync` and `underClaimMutex` stay private to it. The bundle's entry exports the sixteen names the CLI uses.
- **`sleepSync` moved with `waitForClaimMutex`** into the core, still private; the `sleep` gate's allowance names the core file. `lib/utils/sleep.ts` imports nothing, so S11.P10's follow-up could take it.
- **Other gates name the core:** `child-env-chokepoint.test.ts` gained an injected-environment list (the core, whose server caller must call `childProcessEnv(`, and whose every process start passes `{ ...options, env }`); `fs-boundary-chokepoint.test.ts` lists the core; `utility-chokepoints.test.ts` moves the `atomic-write` baseline and the `atomic-write-temp` and `sleep` allowances to the core, and splits the `error-message` baseline (11 in `instance-lock.ts`) into 4 there and 7 in the core.
- `lock-helpers.js` exports `HEARTBEAT_FRESH_MS` and `CORRUPT_LOCK_SETTLE_MS` as getters over the core, and keeps `isPidAlive`, `claimMutexPathFor`, `removeLockUnderClaimMutex` and `writeLockFileAtomic` as one-line wrappers, so `bin/quilltap.js`, `db-commands.js` and `download-manager.js` do not change.
- No help page describes the lock's internals; `CLI.md`, `data-and-jobs.md` and `platform.md` changed.

- Coordinator's checks: the full gate (28,895 unit and 303 integration tests; `typecheck:tests` at its baseline). Second review by a fresh reviewer given the phase and the diff: no behaviour-changing defect. Every moved server body matches `HEAD` token for token apart from `moduleLogger.x(` → `log?.x(`; claim-step order, timings, constants, retries, what is caught or thrown, and log levels are unchanged; the old and new `assessLockRecord` gave identical answers on 72,000 generated inputs, including the same-host own-PID path the fixture lacks; the six gate files are unedited and pass; a CLI claim, release and re-acquire in a temp dir wrote history and key order as before. Its low findings, all left as they are: on Linux the server builds `childProcessEnv()` once more per probe (a possible extra debug line); the CLI's read-back on a filesystem without hard links is the server's stricter one (diff B above); `bin/quilltap.js` now loads the core bundle at start-up, through the two lock constants; and `instance-lock.ts` re-exports every public core name, as §5.6 says, including writers that used to be private to the module.

### Phase 9 (S3.P9), 2026-12-08

Landed as §5.7 describes, with the owner's decision on the unwrap (§8). `lib/startup/dbkey-file.ts` holds `DBKEY_FILENAME`, `INTERNAL_PASSPHRASE`, the write parameters, `DbKeyFileData`, `DbKeyLog`, `KEY_WRAPPER_FIELDS`, `dbKeyPathFor`, `readDbKeyFile(path, log?)`, `writeDbKeyFile`, `wrapPepper`, `decryptPepperFromFile`, `unwrapPepper` and `rewrapDbKey(existing, pepper, passphrase, log?)`, moved from `dbkey.ts` with their bodies unchanged except that `log.x(` became `log?.x(`. `dbkey.ts` keeps the state machine and calls the core for every read, write, wrap and unwrap. Its private `readDbKeyFile` is the core's call inside the old try/catch and "Failed to read .dbkey file" line, and `INTERNAL_PASSPHRASE` is re-exported. `setupDbKey`, `changePassphrase` and `storeEnvPepperInDbKey` write through `rewrapDbKey`, and `patchDbKeyFileVersion` through the core's read and write. `lib/characters/archive-format.ts` holds the archive format, `encryptArchive` / `decryptArchive` with the passphrase required, and the four error classes. `archive-crypto.ts` keeps `resolveArchivePassphrase` and the two wrappers and re-exports the rest. `packages/quilltap/lib/dbkey.js` is a wrapper over the core with its old signatures (its constants are getters, so the bundle still loads on first use). `tryDecryptArchiveBundle` (`db-commands.js`, now exported) calls the core's `decryptArchive` and maps `ArchivePassphraseMismatchError` to null, and the magic check is the core's `isEncryptedArchive`. `cli-core.generated.js` is 25,793 bytes from 21 inputs (`dbkey-file.ts`, `pepper-crypto.ts` and `archive-format.ts` joined). The gate passed unedited: `dbkey-cli-format.test.ts`, `archive-crypto.test.ts`, `dbkey-restore.test.js` and Phase 2's `dbkey-keeps-extra-fields.test.ts`. The Phase 9 rows of `cli-no-hand-twins.test.ts` match `dbkey.js` and `db-commands.js` on `HEAD`.

New test: `__tests__/unit/lib/startup/dbkey-core-round-trip.test.ts` (11 tests, real files in a temp folder):
- A key file written by the server core is read and unwrapped by the CLI, and the reverse, with extra fields kept. The server's state machine unlocks a CLI-written file, and the CLI unwraps one the server set up.
- The CLI's one message, for a wrong passphrase and for a hash mismatch.
- A damaged file throws on the CLI and reads as absent on the server.
- The legacy strip on both sides.
- A key file with a shortened tag is refused by both sides; the CLI half failed against `HEAD`'s `dbkey.js`, which unwrapped it.
- An archive encrypted by the core opens through `tryDecryptArchiveBundle`: null for a wrong passphrase, the core's `ArchiveIntegrityError` and `ArchiveFormatError` for damage.

Where the copies differed:

- **Reading a damaged key file.** The server's read returned null on any failure; the CLI's threw. The core keeps the CLI's contract (null only when the file is absent), and the server's null-and-log stays in `dbkey.ts`, so neither side's behaviour moves.
- **The unwrap (owner's decision, §8).** The server's decrypt passes `authTagLength: 16`, refuses a tag of any other length and returns null on any failure; the CLI's did neither and threw Node's error or "Pepper hash mismatch". The core keeps the server's decrypt as `decryptPepperFromFile`, and `unwrapPepper` adds the hash check. The server's call sites are unchanged, so `unlockDbKey`'s and `changePassphrase`'s separate wrong-passphrase and hash-mismatch answers stand. The CLI's `tryDecryptDbKey` is `unwrapPepper`, and `decryptDbKey` throws "That passphrase does not open this instance's key file, or the key file is damaged." CLI-visible: a key file whose tag is shorter than 16 bytes is refused, and `loadDbKey`'s error on a wrong passphrase is that sentence.
- **`patchDbKeyFileVersion`** read raw JSON; through the core, a legacy `hasPassphrase` flag is stripped first. This is neutral in practice, because start-up's `provisionDbKey` reads (and strips) the file before `storeCurrentVersion` runs. Its write now creates a missing data folder, which only arises in a mocked file system.
- **The archive bundle on the CLI.** These are CLI-visible changes, seen only on damaged or foreign bundles:
  - A file under 12 bytes that carries the magic gives `ArchiveFormatError` ("truncated before the header length") instead of a `RangeError`.
  - A truncated bundle says "Not a readable encrypted archive: truncated header or missing auth tag".
  - A header that is not JSON gives `ArchiveFormatError` instead of a `SyntaxError`.
  - A header with another version, another `kdf` or a field of the wrong type is refused instead of tried. A header without `keyHash` used to prompt for a passphrase and then fail.
  - An authentication failure after the key hash matched gives `ArchiveIntegrityError` instead of Node's bare message.
- Cosmetic: the wrap (`encryptDbKey` against `encryptPepper` plus `encryptPepperWithParams`: the same steps, field order and parameters), the write (the folder created is the same one), the rewrap (the same rule; the server logs it), `getDbKeyPath`, `hashPepper`, the constants, the legacy strip (the server logs it), the archive key derivation and key hash, and the decipher (the tag is always the last 16 bytes; chunked or whole gives the same bytes).

Departures:

- **`decryptPepperFromFile` is exported** beside `unwrapPepper`, for the server's call sites that report the two failures separately (owner's decision). `rewrapDbKey` and `readDbKeyFile` take an optional `log`, so the server keeps its debug and info lines.
- **`archive-format.ts` keeps its own copies of the six parameter constants.** It is in the domain layer and may not import `lib/startup/` (orchestration); the values equal `dbkey-file.ts`'s.
- **`preserveExtraFields` stays in `dbkey.js`** as a loop over the core's `KEY_WRAPPER_FIELDS`, because `dbkey-restore.js` and its test call it and §5.7 leaves the callers unchanged.
- Existing tests edited:
  - `version-guard.test.ts`: its `fs` mock gains `mkdirSync`, because the core's writer checks the folder. The test's case with the folder reported missing exercised it.
  - `fs-boundary-chokepoint.test.ts`: the allowlist names `dbkey-file.ts` in place of `dbkey.ts`, which no longer imports `fs`.
  - `utility-chokepoints.test.ts`: the `error-message` baseline moves from `archive-crypto.ts` to `archive-format.ts`. The `atomic-write` baseline drops `version-guard.ts`, whose in-place key-file write is now the core's `writeDbKeyFile`. That write was already in place, and it is unchanged.
- `DATABASE_ENCRYPTION.md`, `CLI.md`, `data-and-jobs.md` and `characters.md` changed. No help page describes the key file's internals or `characters export`'s error text.
- Found, not fixed: `instances restore-key` stops with a raw JSON error when the key file on disk is corrupt, which is the case the command exists to repair. This is unchanged by this row.
- Coordinator's checks: the full gate. V4test, read-only through the CLI: the main database (76 characters), the LLM logs and the mount index all opened through the shared key-file core. V4test's key file uses the internal passphrase, so a wrong `--passphrase` does not apply there; the wrong-passphrase and shortened-tag cases rest on the round-trip tests. The four gate test files are unedited (`git diff --stat` empty). The owner's K2 decision is recorded in §8; private findings: see .claude/plans/.

### Phase 10 (S3.P10), 2026-12-10

Landed as §6 item 10 describes, in three parts.

- **The bind address.** `resolveBindAddress({ quilltapHost, hostname })` in `lib/net/bind-address.ts` (new, pure) returns `{ address, source, loopback, ignoredHostname? }`; `server.ts` is its only caller and reads `QUILLTAP_HOST` and `HOSTNAME` nowhere else. `QUILLTAP_HOST` wins when set and not empty (after trimming); `HOSTNAME` is used when `net.isIP` accepts it (brackets removed) or it is `localhost`; otherwise `127.0.0.1`, with one info line naming `QUILLTAP_HOST`. A bind that is not loopback is a warning at start-up. The loopback test is `isLoopbackAddress`, added to `lib/net/ip-classifier.ts` so it uses that file's parsers. `server.ts` is bundled whole by esbuild (`--packages=external` keeps only packages external), so the new module needs no build or tracing entry. Both Dockerfiles set `QUILLTAP_HOST=0.0.0.0` beside `HOSTNAME`. The CLI's `start` already sets both variables to its `--host` value and warns on a wider bind; it is unchanged.
- **The job-start route.** `POST /api/v1/system/jobs` starts only the six types in `OPERATOR_JOB_PAYLOAD_SCHEMAS` (`lib/schemas/job.types.ts`, beside `BackgroundJobTypeEnum`): `LLM_LOG_CLEANUP` (empty payload; prunes by the saved settings), `EMBEDDING_REFIT`, `EMBEDDING_REINDEX_ALL`, `EMBEDDING_REAPPLY_PROFILE`, `CONVERSATION_RENDER` and `REGENERATE_CONVERSATION_SUMMARIES`. Each has a strict schema of ids and flags, and each handler looks the id up again. The payload types of the four with a payload are inferred from the schemas. The route queues through `enqueueOperatorJob` (`queue-service.ts`), a record over the listed types that calls each type's own enqueue function. Any other type is a 400 naming the list. The other job types stay off the list because they are queued by the code that owns them, carry text, numbers or settings beyond ids and flags, call a model per chat or character, or already run on a timer.
- **A stopped start-up (#610).** `startupState.getStartupStop()` (new) answers `{ reason, errorMessage, instanceLockConflict?, versionGuardBlock? }` while the server is not ready and an instance-lock conflict, a version-guard block or the `failed` phase is recorded. `ensureServerReady()` asks it before the 30-second wait and again when the wait ends without readiness, so a request waiting when start-up fails is refused too. `checkServerReadiness()` turns it into a 503 `{ error: 'Start-up stopped', reason, errorMessage, statusUrl }` plus the conflict or block. The locked 423 and the setup 503 come first, as before. The routes that never pass the gate, and so keep answering, are the context-free ones (`/api/health`, `/api/v1/system/status`, `/api/v1/system/startup-status`, `/api/v1/system/unlock`, `/api/v1/system/{api-schema,deployment,migration-warnings,navigation,pepper-vault,plugins}`, `/api/v1/themes`, `/api/v1/themes/[themeId]`) and `/api/themes/assets` and `/api/themes/fonts`. The start-up screen keeps its explanation: the session request now gets the 503, which keeps the session provider in its loading state, so the layout keeps `StartupProgress` up with `errorMessage` from the start-up status route. Before, the session request ran after 30 seconds and the layout let the app through.

Tests: `bind-address.test.ts` (the decision table, the loopback table, and `server.ts` holding to the door), `operator-jobs.test.ts` (the real middleware and queue service with the repositories mocked) and `stopped-startup-gate.test.ts` (the real start-up state). Against `HEAD`'s code: `bind-address.test.ts` fails at import (the module does not exist); `operator-jobs.test.ts` failed 7 of 10 (the three that passed are a valid payload for a type the route already took); `stopped-startup-gate.test.ts` failed 6 of 9: the stopped start-ups waited out the test's timeout or ran the handler, and `getStartupStop` did not exist (the three that passed are the controls: the 423 first, and a start-up still running).

Departures:

- `Dockerfile.ci` also gained `QUILLTAP_HOST`, as `Dockerfile` did.
- The 503 carries `statusUrl` (`/api/v1/system/startup-status`), as the 423 and setup 503 carry a URL.
- The start-up state mocks in `jest.setup.ts`, `context.test.ts`, `readiness-gate.test.ts` and `unknown-action.test.ts` gained `getStartupStop`.

Private findings: see `.claude/plans/`.

### Phase 11 (S3.P11), 2026-12-11

Fixes #562 and #563. High-risk by the owner's decision: a second reviewer and the owner read the diff before it lands.

**Rulings.** The row stopped before writing anything: the atomic-write door imported the server logger, which the CLI core may not reach (`cli-core-purity.test.ts`), so `dbkey-file.ts` could not use it. The coordinator decided the following on 2026-12-11, during the row, for the owner to look at:

1. **The door's body moves into a logger-free core.** `lib/files/atomic-write-core.ts` (`writeFileAtomicCore`, `writeFileAtomicSyncCore`, `AtomicWriteChecksumError`) imports Node built-ins, `lib/utils/sha256.ts` and `lib/error-utils.ts` only, and logs through an optional `log`. `lib/files/atomic-write.ts` keeps every export and signature and passes the server logger in, so its eight callers log the same messages, fields and level (`atomic-write-logging.test.ts` passes against the old and the new door). The core and `sha256.ts` joined `lib/cli-core/inputs.json`. Both gates name the core as the only home, so `atomic-write.ts` holds no copy. Options B (callers pass a logger) and C (a second temp-and-rename) were not taken.
2. **The folder is flushed after the rename**, through an option, `syncDirectory`, off by default so no other caller changes. It opens the folder, flushes it and closes it, and swallows any error because the rename has already happened. The key file turns it on.
3. **A symlinked key file is written through.** `keyFileWriteTarget` in `dbkey-file.ts` follows the link chain (at most 40 hops; a relative link is read against the real path of its folder since rework 1 below) and the temporary file goes beside the real target, so the link stays. A link that points at nothing yet gives its target, which is created, as `writeFileSync` did.
4. **Mode and owner.** After a write the key file is always 0600, which is tighter than before (an existing 0644 file kept 0644). Accepted, and in the changelog. (Owned by the writer was overturned by rework 3: the owner is kept.)
5. **The third writer is in scope.** `restore-key`'s rollback, which copied the backup over the key file in place when the read-back check failed, now puts the backup's bytes back through the same write (`putBackDbKeyFile` in `dbkey.js`, over the core's new `writeDbKeyFileContent`). If that fails, the error names the backup that holds the old key, and the command exits 1. The backup is never removed. `backupDbKey`'s `copyFileSync` writes a new backup file, not the key file, and was left unchanged here (overturned by rework 7: the backup goes through the same write).
6. **The legacy-flag rewrite inside `readDbKeyFile`.** A pin test, run against `HEAD` first, showed that a legacy file in a folder that cannot be written to read without error (the in-place write needed only the file to be writable). The atomic rewrite cannot create its temporary file there, so a failed rewrite is now caught and logged at warn, and the read answers with what it parsed. The file is left as it was. This keeps that read working. It also turns an old failure into a success: a full disk (before, the read threw and the file could be cut short). (A read-only key file stays refused: rework 2. A legacy file in a folder that cannot be written to is now written in place by rework 5's fallback, as before #562.)

**What landed.**

- `writeDbKeyFileContent(filePath, content, log?)` in `dbkey-file.ts` is the one way the key file is written. `writeDbKeyFile`, the legacy rewrite and the CLI's put-back all call it. It resolves the target through any symlink, then calls the core with mode 0600, `fsync` and `syncDirectory` (rework adds the steps below). `writeDbKeyFile` still makes a missing data folder and writes exactly `JSON.stringify(data, null, 2)`.
- Every writer of the key file goes through it: the server's `setupDbKey`, `storeEnvPepperInDbKey` and `changePassphrase` (`dbkey.ts`, all through `writeDbKeyFile`); the start-up version stamp (`version-guard.ts`, through `writeDbKeyFile`); the legacy rewrite in `readDbKeyFile`; and the CLI's `restore-key` write, backup (rework 7) and put-back. The CLI's `instances set-passphrase` writes only the registry, and archive re-encryption writes only archive bundles.
- `restore-key` (#563): an fs error while reading the existing file (it has a `code`) stops with `Could not read the existing .dbkey at <path>: <system error>` and changes nothing. Anything else (a parse error, or JSON that is not an object) counts as damaged. The preview line is `The existing .dbkey cannot be parsed; it will be kept as a backup and replaced.`, `record.existing` is `'damaged'` (added to the `RestoreKey` output schema), the backup is taken before the write (a failed backup stops with `Could not keep the existing .dbkey as a backup (…); nothing was written.`), and after the write the line is `The existing .dbkey could not be parsed and has been kept as <path>.` The parse error's message is never printed, because it quotes the file's text. The read-back check is unchanged (rework 6 makes a read-back that throws a failed check, and corrects the message when there is no previous file).
- The `atomic-write` gate became a `find`: the inline `writeFile(…, JSON.stringify` form, plus a write whose data is a name the same file gave a `JSON.stringify(…)` body. It newly sees three sites: the two key-file writes in `dbkey-file.ts`, now gone through the door, and `lib/cli-core/plugins/templates/index.ts` (1), which is the text of a scaffolded plugin's build script inside a template string, not a write Quilltap makes. That one is listed in the baseline with this reason.

**Departures and other edits.**

- The `error-message` baseline entry moved from `atomic-write.ts` to `atomic-write-core.ts`, with the failure log line's expression unchanged so the log stays identical. The new folder-flush log line uses `getErrorMessage`.
- `fs-boundary-chokepoint.test.ts` names `atomic-write-core.ts` in place of `atomic-write.ts`, which no longer imports `fs`.
- Existing tests edited, because they pinned the in-place write: `dbkey.test.ts` (its in-memory `fs` mock gained `lstatSync`, `openSync`, descriptor writes, `fsyncSync`, `closeSync`, `renameSync` and `rmSync`) and `version-guard.test.ts` (the same calls, and two cases now check the rename onto the key file and the 0600 open of the temporary file instead of a `writeFileSync` to the key path; its `beforeEach` resets the write mock instead of clearing it, because the "write fails" case left a throwing implementation that the next case then hit).

**Rework, 2026-12-11.** An independent reviewer read the diff and tried it in a temporary folder. It found no torn-write hole, but it found regressions against the old in-place write. The coordinator ruled the following, built as written. The principle: every set-up whose key-file writes worked on 4.16 keeps working, and every set-up where they were refused on purpose is still refused.

1. **A relative link is resolved as the kernel resolves it.** `keyFileWriteTarget` reads a relative link against `realpath` of the folder that holds it, or the folder as written if it does not exist yet. The reviewer's layout (`inst -> real/data`, `real/data/quilltap.dbkey -> ../keys/k`) wrote to the wrong file before; a write to `inst/quilltap.dbkey` now lands in `real/keys/k`.
2. **A key file this process may not write is refused.** When the target exists, `accessSync(target, W_OK)` runs first and its error is thrown. A rename needs no write permission on the file, so without this a 0400 key file was replaced by a 0600 one.
3. **The owner is kept.** The core gained an `owner` option (off by default). When the existing target's uid or gid differ from the process's effective ids (POSIX), the temporary file is `fchown`ed to them before the rename. A failed `fchown` is an `AtomicWriteOwnerError`; nothing is renamed and the key file is written in place instead (5).
4. **Exactly 0600.** The core gained an `exactMode` option (off by default, so no other caller's mode changes): `fchmod` to `mode` on the temporary file, whatever the umask.
5. **In-place fallback, key file only.** In `writeDbKeyFileContent`, not in the core's write functions: when the target already exists and the safe write failed with `EBUSY`, `EXDEV`, `EACCES`, `EPERM` or `EROFS`, or with `AtomicWriteOwnerError`, the bytes are written in place and flushed by `writeFileInPlaceSync` (one named function in `atomic-write-core.ts`, commented as existing only for this fallback), owner and mode unchanged, and one warning (the path and the code) says the write was not crash-safe. Never on any other failure (`ENOSPC`, `EIO`, `EMFILE`, `ENOENT`, a checksum mismatch), and never with no existing target. If the in-place write fails, its error is thrown. The earlier tests that proved "rename fails, old file whole" with `EPERM` now use `EIO`.
6. **`restore-key`'s read-back.** A read-back that throws is a failed round trip and takes the put-back path; its message is never printed. With no previous file, the error says there was no previous key file to put back and that the unverified file is left at its path (exit 1); before, it claimed the previous file was restored.
7. **The backup goes through the same safe write.** `backupDbKey` writes the old file's bytes with `writeDbKeyFileContent` (through `writeDbKeyBackup` in `dbkey.js`) instead of `copyFileSync`: exactly 0600, flushed, and no partial `.bak-` file when the write fails part-way.
8. **The gate's blind spot.** The `atomic-write` gate's first-argument pattern now takes one level of parentheses, so `fs.writeFileSync(path.join(dir, 'x.json'), body)` (with `body` a `JSON.stringify` name) and the inline form with `path.join` are caught; both are `catches` cases. The wider pattern added no site to the baseline.
9. **The server's key-file writes are logged.** `writeDbKeyFile(filePath, data, log?)`; the three calls in `dbkey.ts` and the one in `version-guard.ts` pass their logger, so the core's debug line (the path and the byte count) and any warning reach the log.
10. **No CLI read writes the key file.** `readDbKeyFile(filePath, log?, { readOnly })` skips the legacy rewrite (the flag is still dropped from what it returns). The CLI's wrapper in `dbkey.js` always passes it; the server's start-up read keeps the rewrite. Before, `restore-key --dry-run` rewrote a legacy file, and the backup of a later run was not byte for byte.

Also changed in the rework: `restore-key`'s `Wrote <path> (mode …)` line reads the mode back, since a key file written in place keeps its own. Tests edited: `dbkey.test.ts` and `version-guard.test.ts` (`fs` mocks gained `accessSync`, `constants` and `fchmodSync`, and `lstatSync` reports this process as owner); `dbkey-core-round-trip.test.ts` (a CLI read now leaves the legacy flag on disk; the server's read strips it); `restore-key-rollback.test.js` (the backup-failure case fails the backup's write instead of `copyFileSync`, and the put-back failure uses `EIO`).

Added by the coordinator after the rework (2026-12-11), both in the CLI and both with a test in `restore-key-rollback.test.js`: (a) the CLI's key-file writes pass a log whose `warn` goes to `out().warn('KEY_FILE_WRITE', …)`, so a write that had to be made in place is told to the person running the command, not only to a server log the CLI does not have; (b) `restore-key` wraps the rebuilt file's write, so a refused write (a read-only key file) answers `Could not write the .dbkey at <path> (<system error>). The previous key file is kept at <backup>.` where it printed the bare system error and left the backup unmentioned.

Left, as the rework ruled: a start-up sweep of leftover `.qtwrite` files; the read-then-write race in the server's legacy-flag rewrite; anything on Windows beyond what the mocks cover.
