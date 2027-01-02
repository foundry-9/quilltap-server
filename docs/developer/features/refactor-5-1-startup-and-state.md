# Refactor 5.1 — Start-up, instance state and plugins (S15)

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the 5.1 backend refactor. It makes start-up remember and show what did not work, says whose fact each piece of instance state is, runs the same repairs after a restore and a wipe that start-up runs, stops the plugin loader from treating a failure as an answer, and gives the theme files one reader and one writer.

The index of the refactor is [refactor-5-1.md](refactor-5-1.md) and the order of work is in the [runbook](refactor-5-1-runbook.md). The other specs are named S1 to S17, and one of their phases as `S9.P1`; `P1` alone is a phase of this spec.

Counts are from the tree on 2026-12-28, tests excluded unless said. Line numbers drift, so sites are named by file and symbol.

## 1. The problem

**Start-up knows a step failed, then forgets it.** `SERVER_STARTUP_PHASES` (`lib/startup/phases/server.ts`) has 42 phases: 5 `propagate`, 13 `fail-startup`, 23 `warn`, 1 `error` (a script over the `onError:` lines). For the last 24, `logPhaseError` in `runner.ts` writes one log line and nothing else is kept. `startupState` has one field for damage, `structuralProblems`.

- Twelve repair functions return a count of what failed, and the phase that calls them drops it. Eight call it `errors`: `backfillCharacterVaults`, `migrateVaultPhysicalFiles`, `refreshVaultWardrobe`, `syncConversationSummaryTitles`, `backfillProjectStores`, `rekeyProjectRoleplayTemplatePointers`, `backfillGroupStores`, `settleLegacyFileReferences`. Four call it `failed`: `backfillUploadBlobText`, `ensureProjectScenariosForAllProjects`, `ensureGroupScenariosForAllGroups`, `reconcileConversationRendering`. (Counted by reading each result type and each call in `server.ts`.)
- `schedulers-and-watchers` does ten things in one phase. A throw in the first leaves the job processor and the folder watchers unstarted until the next restart, with one warning.
- `initialize-plugins` logs a failed load and goes on. The last line of start-up is "All services initialized successfully" whatever happened.

**A restore and a wipe replace the data and leave the facts about it.** `instance_settings` holds 14 registered state keys (`STATE_KEYS`, `lib/instance-settings/keys.ts`). They share one class, `state`, though some describe this database, some the data in it.

- A replace restore writes every archived key, the version guard's own marker included (`restoreInstanceSettingRows`).
- Delete All Data removes the three built-in stores and leaves their pointers. The migrations that make them are in the ledger, so nothing ever makes them again.
- Of the repairs start-up runs, a restore repeats four: store names, open-document stores, embedding dimensions and the Commonplace files. A wipe repeats none.
- One marker, `commonplace_mirrors_rewritten_v2`, has a hand-made "clear it and run again". The rule is a sentence in `data-and-jobs.md`, not a door.

**"Could not load" is kept as the answer.** A plugin folder that cannot be read counts as an empty one: its plugins leave their registries and are disposed, and the load reports success (`scanPlugins`, `lib/plugins/manifest-loader.ts`). A full load that throws is handed to every later caller until a reload or a restart (`performLoad`, `initializePlugins`, `lib/plugins/loader.ts`).

**A key file that cannot be read looks like a first run.** `readDbKeyFile` in `lib/startup/dbkey.ts` turns every error into null, and six functions use it. `provisionDbKey` then answers `needs-setup`, whose next step writes a new key over the file. Today the migrations fail first on an encrypted database and the process exits, so nobody reaches the setup page. That is the order of the steps, not a check.

**The theme files have two writers with two formats.** `sources.json`, `themes-index.json` and `.cache/` under `<data>/themes` are written by the server (`registry-client.ts`, `bundle-loader.ts`) and by `packages/quilltap/lib/theme-commands.js`. Neither locks. The server reads an invalid source list as an empty one and saves over it. An install deletes the installed theme before it unpacks the new one, in both. The plugin installer solved the same problem with a staged swap (#477) and a lock (#608); the themes never got either.

**Filed issues this explains.** #609 (a restore did not reload plugins; themes were left out of the fix), #477 and #608 (install swap and lock, for plugins only), #663 and #724 (state keys that belong to one database), #921 and #1001 (a health check and a restore that said all was well), #1059 and #1080 (a failed read taken for nothing there). Each was fixed where it was reported.

## 2. Goal

- Every start-up phase returns `ok`, `degraded` or `halt`. The type makes a dropped result an error. Each outcome is kept, and a person who loses something is told.
- Every state key says whose fact it is. A restore and a wipe act on that and on nothing else.
- One table of repairs. Start-up, a restore and a wipe all run it. A gate fails when a start-up phase is neither in it nor excused.
- After Delete All Data, Quilltap works as a new instance does, without a restart.
- A plugin folder that cannot be read keeps its plugins. A failed load is tried again.
- A key file that is there and cannot be used is named as that, and nothing writes over it.
- One reader and writer for the theme files, used by the server and the CLI. A failed theme install leaves the old theme in place.

## 3. Non-goals

- **Settings reads that throw, and `getInstanceSettings`:** S1.P5, S1.P14 and S1.P15. **A settings patch door:** S2.P1. This spec changes what a state key means, not how a setting is read.
- **Realtime topics, the "everything changed" hint after a restore, and announcing a theme uninstall:** S6.P7.
- **The wipe's table of tables, the exclusive scope around a restore and a wipe, and the safety copy:** S11.P12, S11.P22 and S11.P23. The last two call `afterDataReplaced` from this spec. The retired `wardrobe_items` table is emptied by S11.P12.
- **Suspending the job processor during a restore:** S4.P2.
- **How one folder watcher starts, stops and locks:** S9.P1, and the store lease of S9.P7. This spec decides when the set of watchers is brought into line.
- **What a backup carries, how rows arrive, and the one-time migrations a restored row still needs:** S14 (S14.P13, S14.P15, S14.P20 to S14.P25). A `.qtap` import calls `afterDataReplaced('merge')` when it has written everything; the call is S14.P27's.
- **The CLI's store previews, maintenance sweeps and lock and version checks:** S16. The theme commands are here; S16 leaves them out.
- **The body and error handling of the theme routes and the unlock route:** S5.P19.
- **Whether the daily maintenance keeps outcomes too.** It is not start-up. S16.P9's registry of sweeps keeps a result for each step.
- **Changing shipped migrations.** The three provisioning migrations stay as they are.
- **The desktop shell**, which is another repository. §5.4 says what it will see.
- **Moving the hand-made `global.__quilltap…` values to `processSingleton`.** They are process-wide already; there is no fault to fix.

## 4. Known state

What is right and is kept:

- The phase table, its runner, its frozen order and `phase-table.test.ts`. The rule that nothing loads the logger before `provision-db-key`.
- `lib/startup/dbkey-file.ts`. Its reader is strict: null means absent, anything else throws.
- The plugin installer's stage, swap, verify and roll back (`lib/plugins/installer.ts`).
- The loader's handling of on/off choices it cannot read: registries stay as they are and the next call tries again. §5.5 does the same for folders.
- `validateThemeBundle` runs before anything is deleted. So a corrupt or refused bundle never costs a theme; a full disk or a stopped process does.
- `INSTANCE_SETTING_KEYS` is total over the key names, so a new field on a state key is asked of every key by the compiler.
- `assertReplaceKeepsNothingUnread` (`lib/backup/unread-parts.ts`): a check before the wipe, with its own code. §5.3 adds one beside it.
- `getDatabaseEncryptionState` (`lib/startup/db-encryption-state.ts`) reads only a file header and tells `unknown` from `plaintext`.

Private findings: see `.claude/plans/`.

### Items

None was run. "Traced" means read in the code and confirmed by a second reading.

| Id | Severity | Item | Site | Evidence | Phase |
|---|---|---|---|---|---|
| L282 (#1207) | high | A theme registry added with the CLI makes the server ignore every registry, and the next in-app add erases them | `loadSources`, `addSource`, `lib/themes/registry-client.ts`; `registryAdd`, `packages/quilltap/lib/theme-commands.js` writes `publicKey: null` and no `addedAt` | traced | S15.P2 |
| L283 (#1188) | high | Delete All Data removes Quilltap General, Quilltap Uploads and Lantern Backgrounds for good | `clearFormat3Entities`, `lib/backup/restore/delete-service.ts`; `MigrationRunner.runMigrations`, `migrations/index.ts` skips recorded ids | traced | S15.P1 |
| L284 (#1447) | medium | A theme install or update that fails deletes the theme already installed | `installThemeBundle`, `lib/themes/bundle-loader.ts`; `installBundleFile`, `theme-commands.js` | traced | S15.P10 |
| L285 (#1448) | medium | Refresh in the theme browser fetches nothing for an hour | `refreshAllRegistries`, `fetchRegistryIndex`, `lib/themes/registry-client.ts` | traced | S15.P8 |
| L286 | medium | Restore and Delete All Data neither start nor stop folder watchers | `restore`, `lib/backup/restore/restore.ts`; `clearFormat3Entities`. Only `lib/mount-index/store-admin.ts` attaches and detaches | traced | S15.P4 (#1682) |
| L287 (#1450) | medium | A plugin folder that cannot be read unloads its plugins, and the load reports success | `scanDirectory` in `scanPlugins`, `lib/plugins/manifest-loader.ts`; `performLoad`, `loader.ts` | traced | S15.P6 |
| L288 (#1708) | medium | A replace restore overwrites the version guard's marker with the backup's | `restoreInstanceSettingRows`, `lib/instance-settings/restore-rows.ts` | traced | S15.P3 |
| L289 (#1452) | medium | Themes restored from a backup do not exist for the server until a restart | `restore`: plugins and themes reload at step 15a, the theme folders are copied at step 24 | traced | S15.P5 |
| L290 (#1449) | low | The CLI and the server cannot read each other's registry cache | `readCachedThemes`, `registryRefresh`, `theme-commands.js`; `fetchRegistryIndex` | traced | S15.P8 |
| L291 (#1451) | low | A failed first plugin load is returned to every later caller | `performLoad`, `initializePlugins`, `lib/plugins/loader.ts` | reproduced: `pluginRegistry.initialize` rejecting reaches it | S15.P7 |

### Further candidates

Not verified by a second reader. Each gets a failing test in the phase named, or is struck. The last one is S11.P12's.

| Candidate | Site | Status | Phase |
|---|---|---|---|
| A replace restore copies the archive's workspace scope id, so two instances on one origin share a tab layout again | `restoreInstanceSettingRows` | reproduced and fixed | S15.P3 |
| The head-and-shoulders backfill sets its marker though some characters could not be queued | `enqueueHeadShouldersBackfill`, `lib/startup/enqueue-headshoulders-backfill.ts` | unverified | S15.P14 |
| Two theme installs at once lose one index entry; an index that cannot be read is replaced by one entry | `readIndex`, `addToIndex`, `lib/themes/bundle-loader.ts` | unverified | S15.P10 |
| Two registries whose names differ only in punctuation share one cache file | `getCachePath`, `registry-client.ts` | unverified | S15.P8 |
| Import as New Data replaces the whole theme index, so themes only this instance has lose their source | `restore`, step 24 | unverified | S15.P5 |
| An unreadable `plugins/npm/registry.json` is replaced by one entry | `updateRegistry`, `lib/plugins/installer.ts` | unverified | S15.P11 |
| A wipe leaves rows of the retired `wardrobe_items` table where its drop still waits | `clearFormat3Entities` | settled by S11.P12, which reproduced and fixed it (`RETIRED_MAIN_TABLES` in `lib/backup/restore/wipe-plan.ts`) | S11.P12; S15.P3 tests what depends on it |

## 5. Design

### 5.1 The built-in stores

`lib/mount-index/built-in-stores.ts` (domain) is the one place that makes them outside a migration.

```ts
export const BUILT_IN_STORES = [
  { pointer: 'generalMountPointId', name: 'Quilltap General', folders: ['Scenarios'] },
  { pointer: 'userUploadsMountPointId', name: 'Quilltap Uploads',
    folders: ['chat', 'images', 'shell', 'diagnostics', 'restored', 'uploads'] },
  { pointer: 'lanternBackgroundsMountPointId', name: 'Lantern Backgrounds', folders: ['generated', 'tool'] },
] as const;

export interface BuiltInStoreResult { pointer: string; storeId: string; how: 'kept' | 'adopted' | 'created' }
export function ensureBuiltInStores(): Promise<BuiltInStoreResult[]>;
```

For each store, under one keyed lock:

1. Read the pointer. A failed read throws. It is never "no pointer".
2. If the pointer names a row, keep it.
3. Otherwise adopt a store with that exact name that is database-backed and of type `documents`. This covers a process that stopped between making the store and writing the pointer.
4. Otherwise create it with its folders. If a person's own store holds the name, `nextUniqueMountPointName` picks a free one. The pointer, not the name, is what the rest of Quilltap reads.
5. Write the pointer with `setBuiltInStorePointer`, a new parent-only setter in `lib/instance-settings/index.ts`.

With the mount index degraded it creates nothing and throws. Folders go through `folders.ensureByPath`, as everywhere.

It runs at every start, in a new phase `ensure-built-in-stores` after `settle-interrupted-store-work` and before the seeding, so an instance that already lost its stores gets them back. It runs at the end of Delete All Data and of both kinds of restore. It does not run between the wipe and the rows of a replace restore: a new "Quilltap General" would take the name the archive's own store needs.

### 5.2 Watchers

`lib/mount-index/watcher.ts` gains `reconcileMountWatchers()`. It reads the stores strictly, then stops each watcher whose store is gone, disabled, database-backed, or has another folder or other patterns, and starts each one that is missing. `startMountWatchers` becomes a call of it. A failed read throws and leaves the watchers as they are.

A wipe, and the wipe inside a replace restore, first calls `stopMountWatchers()`, so no watcher writes rows for a store that is being removed. The reconcile runs afterwards in a `finally`, whether or not the work succeeded.

S9.P1 comes first. It puts attach, refresh and detach behind one lock per store and has them take a store id. The reconcile calls those functions and makes no lock of its own. S9.P7 later deletes them and moves the reconcile to the hooks of the store lease, in the same change.

### 5.3 Whose fact a state key is

`state()` in `lib/instance-settings/keys.ts` takes a third argument:

```ts
export type StateFact =
  | { owner: 'database'; why: string }
  | { owner: 'data'; merge: 'follow' | 'keep' | 'reopen'; why: string };
```

- **`database`**: true of this database file. Never written from an archive, in either mode. A wipe keeps it.
- **`data`**: true of the content. A replace restore writes the archive's value, and deletes the key when the archive has none. A wipe deletes it.
- **`merge`** says what Import as New Data does. `follow`: the pointer moves to the restored store, when its remapped id is among the stores that were really written; otherwise the instance's own stays. `keep`: the instance's own value stays. `reopen`: the key is deleted unless the archive carries it as done, so the pass runs again over what arrived.

| Key | Owner | Merge | Why |
|---|---|---|---|
| `highest_app_version` | database | | The schema on disk does not change in a restore |
| `workspaceScopeId` | database | | It tells two instances apart |
| `lastMaintenanceSweepAt` | database | | When this server last swept |
| `shared_wardrobe_moved_to_general_v1`, `wardrobe_folder_migrated_v1`, `wardrobe_folder_projected_characters_v1` | database | | They describe rows of the retired `wardrobe_items` table in this database, which no archive replaces |
| `generalMountPointId`, `userUploadsMountPointId`, `lanternBackgroundsMountPointId` | data | follow | They name stores that arrive |
| `builtInRoleplayTemplateRekeys` | data | keep | Work owed to this data |
| `fileReferenceRetarget`, `fileReferenceSweepArchive` | data | keep | Reopening beside the instance's own rows would bring back a file the person deleted |
| `consoleUploads` | data | keep | It is keyed by link id |
| `commonplace_files_owed_v1`, `summary_removals_owed_v1`, `store_builds_v1` | data | keep | They name rows by id, and the archive's ids are not used beside what is here |
| `woken_memories_repaired_v1` | data | keep | The rows get ids that no archive bundle knows |
| `restore_unfinished_v1` | database | | A restore under way, or cut short, here |
| `headshoulders_backfill_enqueued_v1` | data | keep | The characters that arrive are owed the pass by name; once the data is gone it says done |
| `headshoulders_owed_v1` | data | keep | It names the characters that a restore brought |
| `commonplace_mirrors_rewritten_v2` | data | reopen | The pass must see the vaults that arrive |

`wardrobe_folder_projected_characters_v1` was not in the registry; P3 added it, which makes 21 with the keys that other rows added first and `headshoulders_owed_v1`. A key the registry does not name counts as `database`.

The three wardrobe markers are safe to leave alone only if the rows they speak of go with the characters. Otherwise the next start could project another character set's rows over restored vaults. S11.P12's wipe plan clears `wardrobe_items` in a replace restore and in Delete All Data, so P3 follows it and adds no delete of its own.

`restore-rows.ts` loses `STORE_POINTER_KEYS` and its mode checks for state keys. One function, `applyStateFacts(change, archivedRows)`, reads the registry. The restore calls it where it writes the settings today, and `deleteAllUserData` calls it with no rows, after S11.P12's wipe, whose plan keeps the `instance_settings` table. A `.qtap` import carries no state keys. It does not call `applyStateFacts`, so the markers of one-time passes stand: every import, and every waking of an archived character, would otherwise start those passes again over the whole instance. It also raises one process-wide count of data changes. A one-time pass notes the count when it begins and records itself as done only if the count is the same at the end, so a pass that read the old data never marks the new. `requireCommonplaceMirrorRewrite` is deleted in P17, when its marker is handled like the rest.

Keys of class `setting` do not change. A replace restore writes those the archive has; a wipe keeps them all, as the help page says.

**A backup from a newer Quilltap.** `assertBackupNotNewer(manifest, mode)` sits beside `assertReplaceKeepsNothingUnread` and runs before the wipe, and so before S11.P22's scope opens and S11.P23's safety copy is taken. A replace is refused with 409 `BACKUP_FROM_NEWER_VERSION`, naming the version needed. Import as New Data goes on with a warning. A manifest with no readable version counts as older. The preview says it too, so nobody types a confirmation first.

### 5.4 A key file that cannot be used

`DbKeyState` gains `'key-unavailable'`. The private wrapper `readDbKeyFile` in `dbkey.ts` goes. Its callers use one function:

```ts
type KeyFileReading =
  | { kind: 'read'; file: DbKeyFileData }
  | { kind: 'absent' }
  | { kind: 'unreadable'; reason: 'permission' | 'not-json' | 'other' };
```

The reason never quotes the file.

| Key in the environment | Key file | Main database | State |
|---|---|---|---|
| no | unreadable | any | `key-unavailable`, cause `unreadable` |
| no | absent | encrypted, or its header cannot be read | `key-unavailable`, cause `missing` |
| no | absent | absent or plaintext | `needs-setup`, as today |
| yes | unreadable | any | `resolved`; the phase is degraded and says why |
| yes | absent | any | `needs-vault-storage`, as today |

With a key in the environment the instance works today, and it keeps working. But nothing may store that key over a file that might hold another. `setupDbKey`, `storeEnvPepperInDbKey` and `changePassphrase` refuse on an unreadable file, and `setupDbKey` also refuses while the main database is encrypted. `unlockDbKey` tells an unreadable file from a wrong passphrase, so it does not count as a wrong attempt.

A new phase, `key-file-gate`, runs after `boot-progress`. On `key-unavailable` it records a start-up stop and halts with the server up, as the version guard does. `StartupStopReason` gains `'key-unavailable'`. `/api/health` answers 409 with `keyProblem: { cause }`. The Angular start-up gate shows a page that names the file and what to do: put back `quilltap.dbkey` from a copy, or make it readable, and start again. `checkServerReadiness` reports the stop before it asks about the key, so no route says "Setup required". `UnlockStateResponse.state` gains the value, and `key-gate.ts` sends nobody to `/setup` for it.

The desktop shell already reads 409 from this address for two other stops. The owner should check how it shows a third before P12 is released.

### 5.5 Plugins

**A folder scan has an outcome.**

```ts
interface FolderScan { source: PluginSource; status: 'read' | 'absent' | 'unreadable'; error?: string }
export interface PluginScanResult { /* as now */ folders: FolderScan[] }
```

`scanPlugins` reads each folder without asking first whether it exists. `ENOENT` is `absent`; any other error is `unreadable`. An error on one entry becomes that plugin's error, and the rest of the folder is still read.

`performLoad` carries over the plugins it had from an unreadable folder: same objects, same modules, choices read again. They stay in the registries and are not disposed. On a first load there is nothing to carry over; the other folders load. The result names each unreadable folder. An install whose verifying reload could not read the npm folder is rolled back, as it is for a theme-only reload.

**A load result is a union.**

```ts
type PluginInitializationResult = LoadBase & (
  | { kind: 'loaded'; unreadFolders: PluginSource[] }
  | { kind: 'themesOnly' }
  | { kind: 'failed' });
```

`success` and `themesOnly` go; the readers of either are changed. `initializePlugins` keeps only `loaded`. After `failed` it tries again once `PLUGIN_CHOICES_RETRY_MS` has passed since the failure, the wait that already exists for unreadable choices. `state.loadingKind` is set when a load ends, from what it was, not from what was asked.

### 5.6 The JSON store

`lib/files/json-store.ts` (domain, beside `atomic-write.ts`):

```ts
export class JsonStoreError extends Error { code: 'UNREADABLE' | 'INVALID' | 'CONTENDED'; path: string }

export function defineJsonStore<T>(name: string, options: {
  path: () => string;
  schema: z.ZodType<T>;
  initial: () => T;
  /** What to do with a file that parses to something else. No default. */
  whenInvalid: 'throw' | 'discard' | { setAside: (raw: string) => Promise<T> };
}): {
  read(): Promise<T>;
  update<R>(change: (current: T) => { next: T | null; result: R }): Promise<R>;
};
```

- Absent is `initial()`. Any other read error throws `UNREADABLE`.
- `update` runs under a keyed lock per path. `change` is synchronous. `next: null` writes nothing.
- The CLI is another process, so the lock is not enough. Just before the rename, `update` reads the file again. If the bytes changed, it starts over, five times at most, then throws `CONTENDED`. The gap that is left is one read and one rename.
- `setAside` renames the bad file to `<name>.damaged-<time>` and writes what the function returns. Nothing is overwritten.

`lib/themes/theme-files.ts` (domain) defines the three files, each as a function of the themes folder: `themeSourcesStore(dir)`, `themeIndexStore(dir)`, `registryCache(dir)`. It imports no settings and no environment. `lib/themes/cli/index.ts` exports it, so `theme-engine.generated.js` carries it to the CLI with the silent logger that build already swaps in.

- **Sources** (`throw`). `publicKey` accepts null and reads it as absent. A row with no `addedAt` gets the time of the next write. Rows are checked one at a time. A row that does not fit is kept as it stands, listed in `unusable`, and written back unchanged. A file that is not JSON is an error with a sentence that names it, and nothing is saved over it.
- **Index** (`setAside`, rebuilt from the theme folders as today).
- **Cache** (`discard`: a bad file is a miss). The entry is `{ name, url, fetchedAt, index }`. The file name is the cleaned registry name plus eight characters of the address's SHA-256. The server verifies the signature on every read, as now, and no `verified` flag is stored. A refresh deletes cache files that no source owns, the old format's among them.

`registry.json` of the npm plugins becomes a store too, with `setAside`. The folders are the truth there; the file adds only the install date.

**Through the server.** A CLI command that changes themes or registries looks for the instance's running server with `cli/server-client.js` and uses the routes that exist: `install`, `add-source`, `remove-source`, `refresh`, `install-registry`, and `DELETE` for an uninstall. A theme installed this way can be worn at once; today it waits for a restart. With no server the command uses the shared module. It never writes the files itself while a server that can answer is running. `list`, `search`, `validate`, `create`, `export`, `keygen` and `sign` stay as they are.

**Refresh.** `fetchRegistryIndex(source, { maxAgeMs })`: an hour for browsing, zero for Refresh. `refreshAllRegistries` answers `{ registries: Array<{ name, ok, themeCount, error }>, themes }`. If a fetch fails, the older cache stays and is still offered. The route returns the list, and the theme browser says which registry failed instead of "refreshed successfully". Browsing names the registries it could not reach, so an empty list is explained.

### 5.7 A staged swap

`lib/files/staged-swap.ts` (domain) is the plugin installer's code with the plugin parts taken out:

```ts
export function createStagedSwap(name: string, root: () => string): {
  stage(dirName: string): Promise<string>;                       // <root>/.staging/<dirName>-<random>
  swapIn(dirName: string, staged: string): Promise<Swap>;        // old → .previous, staged → place
  recoverInterrupted(): Promise<{ restored: string[]; stagingRemoved: string[] }>;
};
interface Swap { commit(): Promise<void>; rollBack(): Promise<void> }
```

The installer keeps its own check, reload and verdict, and uses this for the folders. Its tests do not change.

`installThemeBundle` becomes: validate, unpack into staging, swap in, write the index entry, commit. Any failure rolls back, and the old theme and its index entry stand. It takes the source as an argument (`file`, `url`, `registry` with the registry's name and the signature result), so one index write replaces today's second read and write in two callers. Installs and uninstalls run one at a time. An uninstall renames the folder out of the way, updates the index, then deletes.

The CLI's `installBundleFile` is deleted; it calls the same function from the engine bundle.

`recoverInterrupted` runs once per process, in the server, at the first theme load. It must not run at every reload: a CLI install could be between its two renames. After a restore of an old copy it sets the index entry's version from the theme's own `theme.json`.

`.staging` and `.previous` start with a dot, and the loader skips those. The backup's copy loop, its count and the restore's copy loop skip only `.cache` today; they are changed to skip every dot folder. A restored theme folder goes in through the swap, and its index entry is merged by id.

### 5.8 What a phase returns

`lib/startup/phases/types.ts`:

```ts
export type PhaseReport =
  | { outcome: 'ok' }
  | { outcome: 'degraded'; problems: readonly string[] }
  | { outcome: 'halt' };

run(ctx): Promise<PhaseReport>;      // no void
whenDegraded: { tell: string } | { silent: string };   // required unless onError is 'propagate' or 'fail-startup'
```

- `ok()`, `degraded(problems)` and `halt()` are the makers. `countsReport(result, { of: 'project stores' })` turns an `errors` or `failed` count into a report. With `run` no longer `void`, a phase that forgets its result does not compile.
- A throw caught by a phase's `onError` is a report too: `failed`, with the public text of the error.
- `problems` never holds a disk path, a name or a chat's title. The log has those.
- `whenDegraded.tell` is the notice the person sees, in Quilltap's own voice. `silent` is the reason nobody is told, for example "search heals itself at the next start".

**Background work.** `ctx.background(id, promise)` replaces the three settle promises on the context. The work's report is stored when it ends; until then the phase reads `running`. `track-background-settling` waits for the ids it names. The re-queue of chunks without a vector (S9.P6), which waits for the folder scans, waits for their id.

**The ledger.** `startupState` gains `recordPhase(id, record)`, `getPhaseRecords()` and `getStartupProblems()`. A record is `{ status: 'ok' | 'degraded' | 'failed' | 'running', problems, durationMs, finishedAt }`. Records made before `boot-progress` wait on the context and are handed over there. A second run, after an unlock, starts the ledger again. `setStructuralProblems` goes: `verify-structural-tables` returns its findings as its report, and health reads them from the ledger. S3.P9 makes that check cover the main tables too; its findings go the same way.

**One step, one phase.** `schedulers-and-watchers` becomes `schedule-maintenance` (the four interval schedulers, each caught and named), `settle-interrupted-runs` (autonomous runs, then openings), `schedule-autonomous-rooms`, `start-job-processor` and `start-mount-watchers` (the shutdown drain registered first). Only `schedule-autonomous-rooms` needs the one before it, so a failure stops nothing else. S4.P17 has moved room turns to the server process by then; it changed the bodies, not the steps. S6.P13 has put `register-derived-refreshers` before `schedulers-and-watchers`; it now stands before `schedule-maintenance`.

**Where it shows.**

| Reader | What |
|---|---|
| Start-up notices | One toast for each degraded or failed phase with a `tell`, through the existing route and notifier. Work that ends after the page has asked is told at the next page load, so "shown" is kept per notice, not once for all |
| `/api/health` | `services.startup` with the list of ids, statuses and problems |
| The Almanack | A "Start-up" section: how long it took, and each phase that was not `ok` |
| The log | `mark-ready` says how many phases were not `ok`, instead of "All services initialized successfully" |

`services.startup` does not change the overall status or the HTTP code. A server that came up with a wardrobe step undone is up. A damaged table still answers 503, as now.

### 5.9 One table of repairs

`lib/startup/self-heals/table.ts` (orchestration), with its types and runner beside it. Like the phase table it holds data and loads each body with `await import()`.

```ts
export type DataChange = 'replace' | 'merge' | 'wipe';
export type When = 'await' | 'behind' | { skip: string };

export interface SelfHeal<R = unknown> {
  id: string;
  phase: string | { skip: string };        // the start-up phase that runs it
  after: Record<DataChange, When>;         // total: no default
  needs?: readonly string[];
  run(ctx: SelfHealContext): Promise<{ report: PhaseReport; result?: R }>;
}

export async function afterDataReplaced(change: DataChange): Promise<{
  problems: string[];                       // for the restore's warnings
  resultOf<R>(id: string): R | undefined;
  startBehind(): void;                      // the 'behind' steps, through runDetached
}>;
```

`afterDataReplaced` runs the `await` steps in table order. It does not touch the state keys: `applyStateFacts` has done that. So S11.P23 can call it with `replace` after it has put a safety copy back, and the keys in that copy stand. A step that fails is named, and only steps that need it are skipped. The caller calls `startBehind()` when its own work is done, so S11.P22's exclusive scope can end first. It throws in the job child. One call runs at a time; a second waits.

The report of each step, a `behind` one too, replaces that step's record in the start-up ledger, so health and the Almanack show the latest run and a failure after the answer is not lost.

| Steps | Replace, merge | Wipe |
|---|---|---|
| `built-in-stores`, `general-scenarios-folder`, `general-state-file`, `mount-watchers`, `orphaned-store-children` | await | await |
| `store-folder-rows` (S9.P17: folder rows for paths that have none) | await | skip: nothing is left to repair |
| `installed-themes` (not at start-up: `initialize-plugins` loads them) | await | skip: a wipe keeps themes |
| `character-vaults`, `store-names`, `chat-document-stores`, `project-stores`, `project-template-rekeys`, `project-scenarios`, `group-stores`, `group-scenarios`, `chat-message-index`, `conversation-rendering`, `embedding-dimensions` | await | skip: nothing is left to repair |
| `vault-physical-files`, `summary-titles`, `database-store-scan`, `upload-text`, `unembedded-chunks` (S9.P6), `embedding-status`, `builtin-refit`, `commonplace-files`, `headshoulders` | behind | skip: the same |
| `file-references` | replace: behind. Merge: skip, since the restore re-addresses what it wrote | skip |
| `legacy-wardrobe-rows`, `shared-wardrobe` | skip: they convert rows of this database, which the wipe removes | skip |

That is 30 steps: 28 that start-up runs today or P1 to P5 add, and one each from S9.P6 and S9.P17. `store-folder-rows` stands in the table where its phase stands at start-up. At start-up it runs once, by the database's own `user_version`; after a restore or an import it runs whatever that says. `conversation-rendering` is awaited because it only queues, and S14.P3 already has the restore run it before the answer. A step with a one-time marker in the state keys asks it wherever it runs, so after a `.qtap` import `headshoulders` and `commonplace-files` do nothing. At start-up the same steps run from the phases that run them today, in today's order. The chain in `character-vault-backfill` becomes a list of step ids. Today a throw early in it skips the rest; with `needs`, only what depends on it is skipped.

Phases that repair no data are excused in the gate, each with a reason: the key, the lock, the version guard, the migrations, the daily optimize, `repair-text-embeddings` (a restore writes vectors as blobs), `verify-structural-tables`, `settle-interrupted-store-work` (its marks speak for work in this process, and clearing them during a merge could free a running conversion), the seeding, `reconcile-help-docs` (help pages belong to the app), plugins, file storage, `register-derived-refreshers` (S6.P13), the schedulers, and the two that mark start-up as done. So is `finish-pending-operations` (S11.P15): a restore and a wipe leave no record to finish. S11.P23 adds `put-back-interrupted-maintenance` when it lands: it runs before the databases are opened.

The restore keeps what belongs to the archive itself: the file fold, the text pass, the row repairs of S14.P15, and the full re-embed of a compact backup, which S6.P2 queues. It drops its own calls for store names (step 23a), open documents (23b), embedding dimensions (25) and the Commonplace files (22o-bis and 27), S14.P3's call of `reconcileConversationRendering`, and the calls P1, P4 and P5 of this spec put in. One call stays outside the table: when a wipe or a restore throws, `reconcileMountWatchers` still runs, because `afterDataReplaced` was never reached. Its summary reads the embedding result through `resultOf`.

### 5.10 What is deleted

- `structuralProblems` and its two accessors; the three settle promises; `'halt'` as a bare return.
- `requireCommonplaceMirrorRewrite`, `rewriteCommonplaceMirrorsAfterRestore` and their own restore counter, which §5.3's count replaces.
- `STORE_POINTER_KEYS`, and the mode checks in `restore-rows.ts`.
- The null-answering `readDbKeyFile` in `dbkey.ts`.
- `success` and `themesOnly` on the plugin load result.
- `loadSources`, `saveSources`, `readIndex`, `writeIndex`, `addToIndex`, `removeFromIndex`, `updateRegistry`'s own read and write, and the staging code in the installer.
- In the CLI: `readIndex`, `writeIndex`, `readSources`, `writeSources`, `readCachedThemes` and `installBundleFile`.

### 5.11 The five questions

1. **What can change while this runs?** A CLI command may write a theme file: `update` compares before it renames. A store may be deleted while its watcher starts: the row is read again inside S9.P1's lock. Two restores cannot repair at once: `afterDataReplaced` runs one at a time, and S11.P22's scope later refuses the second restore. A pass that began before a restore must not record itself as done: §5.3's count of data changes stops it.
2. **What if a step fails?** Every failure is a report that is kept. An unreadable folder, file or pointer is never "nothing there". New files are complete before old ones move.
3. **Who else writes this?** The CLI writes theme files, through the same module. Migrations write state keys and pointers; they run before anything here. `ensureBuiltInStores` is the only maker of the three stores after them.
4. **Where else does this run, and on what data?** The job child runs two phases with the same runner, and keeps its own ledger in its log. Theme recovery, plugin recovery and `afterDataReplaced` are parent-only. Archives of every format reach §5.3, and a `.qtap` import reaches §5.9; a key that is unknown or retired is dropped.
5. **Zero, two, many, huge, slow?** No stores, no themes and no archive settings are ordinary cases, each with a test. Two built-in stores of one name are resolved by the pointer. Long steps run behind the answer and yield as they do at start-up. A registry that never answers is cut off by `safeFetch`, as now.

## 6. Phases

P1 to P7 fix bugs; P2 brings the one small helper it needs. P8 to P11 finish the theme files. P12 is the key file. P13 to P15 make start-up answer. P16 and P17 build the table of repairs and delete what it replaces. P18 sends the CLI's theme changes to a running server. No phase adds a table or a migration.

The passes by hand in P12, P15 and P17 may be deferred: a deferred one goes under "Waiting on the owner" in the runbook, and the queue carries on. P12 still stops for the owner because of its flag.

**Where this spec's steps sit in `lib/backup/restore/restore.ts`**, in the restore's order:

| Step | Place | Phase |
|---|---|---|
| Refuse a backup from a newer Quilltap | Before the wipe, beside `assertReplaceKeepsNothingUnread` | P3 |
| Stop the folder watchers | Just before the wipe of a replace, inside S4.P2's `withJobsSuspended` | P4 |
| `applyStateFacts` | After the rows, at step 22o, where the settings are written | P3 |
| `ensureBuiltInStores` | After the rows, directly after step 22o; in the table from P17 | P1, P17 |
| Theme folders through the staged swap | After the rows and files, at step 24 | P10 |
| Load the theme registry again | Directly after step 24; in the table from P17 | P5, P17 |
| `afterDataReplaced` | At the end: after step 26, and so after S6.P2's re-embed at 24a, and before the summary is built | P17 |
| `reconcileMountWatchers` | At the end, in a `finally`; in the table from P17, and in the `finally` only when the work threw | P4, P17 |
| `startBehind()` | The last step of `restore`; S11.P22 moves it to after its scope | P17 |

S6.P7's topic `all` is sent after everything here but the steps left running behind.

### S15.P1 — The built-in stores are made again

- **Changes.** `lib/mount-index/built-in-stores.ts`, `setBuiltInStorePointer`, the phase `ensure-built-in-stores`, a call at the end of `deleteAllUserData` and in `restore` directly after its settings are written, step 22o (§5.1). A failure there is a warning in the summary, and the next start tries again.
- **Needs.** Nothing. The pointer is read with `readInstanceSettingTextSync`, which throws on a failed read. It answers null when the database is not open, so `requireMainDb` is asked first.
- **Closes.** L283.
- **Failing test first.** `__tests__/integration/lib/backup/built-in-stores-after-wipe.integration.test.ts`, on a real instance. After `deleteAllUserData`, each pointer names a store that exists, and `writeUserUploadToMountStore` stores a file. More cases: an instance already without the stores gets them at start-up; a second run changes nothing; a store without a pointer is adopted; a failed pointer read creates nothing.
- **Gate.** `phase-table.test.ts` gains the phase, before `seed-initial-data` and `general-scenarios-folder`.
- **Docs.** `rules/platform.md` (the phase table), `rules/document-stores.md`, `DDL.md` (who writes the pointers), `help/system-delete-data.md` (the three built-in stores come back empty), CHANGELOG.
- **Flags.** B. Size medium, risk low.

### S15.P2 — One source list for the server and the CLI

- **Changes.** `lib/files/json-store.ts`, `lib/themes/theme-files.ts` with the source list (§5.6), exported to the CLI. `registry-client.ts` and the CLI's registry commands use it. The CLI bundle is rebuilt.
- **Needs.** Nothing.
- **Closes.** L282.
- **Failing test first.** `__tests__/unit/lib/themes/theme-files-shared-with-cli.test.ts` runs the CLI's `registryAdd` on a themes folder and then the server's `getSources`: the CLI's registry must be listed. The server then adds one, and all must still be there. More cases: a row that does not fit survives an add; a list that is not JSON makes the add fail and is unchanged. `__tests__/unit/lib/files/json-store.test.ts` covers absent, unreadable, invalid, two updates at once, and another process writing between read and rename.
- **Gate.** `fs-boundary-chokepoint.test.ts` gains the new files. `cli-no-hand-twins.test.ts` refuses `sources.json` as text in the CLI's own files.
- **Docs.** `rules/themes.md`, `rules/platform.md` (shared helpers), `CLI.md`, CHANGELOG.
- **Flags.** B C. Size medium, risk low.

### S15.P3 — State keys say whose fact they are

- **Changes.** §5.3: `StateFact` on all 15 keys, `applyStateFacts`, `assertBackupNotNewer` with the preview's field and the dialog's sentence. The Commonplace marker keeps its own handling until P17.
- **Needs.** P1, since a wipe now deletes the store pointers. S11.P12, whose wipe plan clears `wardrobe_items` and keeps `instance_settings`.
- **In the restore.** The refusal before the wipe; `applyStateFacts` after the rows, at step 22o.
- **Closes.** L288.
- **Failing test first.** `__tests__/unit/lib/backup/restore-folded-settings.test.ts`: a replace restore whose archive holds another `highest_app_version`, `workspaceScopeId` and `lastMaintenanceSweepAt` leaves the instance's own. The existing case "replace mode writes the archived state keys over the instance's own" pins the fault for the sweep time and is changed. New cases: a data marker the archive lacks is gone after a replace; an unknown key is not written. A new `backup-from-newer-version.test.ts`: a replace is refused with nothing deleted, and a merge goes on with a warning. An integration case with legacy `wardrobe_items` rows: after a replace and a start-up pass, a restored character's garments are still there.
- **Gate.** The type is total. `key-registry.test.ts` fails on a state key whose `why` is empty, and on an `instance_settings` key named in `lib/` or `migrations/lib/` that the registry lacks.
- **Docs.** `DDL.md` (the class table), `rules/data-and-jobs.md`, `API.md` through its generator, `help/system-backup-restore.md`, CHANGELOG.
- **Flags.** B W. Size medium, risk medium.

### S15.P4 — Watchers follow a restore and a wipe

- **Changes.** §5.2: `reconcileMountWatchers`, the stop before a wipe, the reconcile after a wipe and after both kinds of restore.
- **Needs.** S9.P1 (the per-store watcher lock, and functions that take a store id). S9.P7 moves the reconcile to the lease's hooks and keeps this phase's tests.
- **In the restore.** The stop just before the wipe; the reconcile at the end, in a `finally`.
- **Closes.** L286.
- **Failing test first.** `__tests__/integration/lib/backup/watchers-follow-the-data.integration.test.ts`, with `createRecursiveWatcher` replaced by a recorder. After a restore that brings a folder store, a watcher is open on its folder. After Delete All Data none is open, and an event sent to the old one writes no row. A wipe that throws half way still ends with the watchers its rows ask for.
- **Gate.** `watcher-process-wide.test.ts` gains the reconcile. P16's table gate holds the callers.
- **Docs.** `rules/document-stores.md`, CHANGELOG.
- **Flags.** B. Size small, risk low.

### S15.P5 — Restored themes are there at once

- **Changes.** After step 24 the restore loads the theme registry again. Index entries are merged by id through the index's current functions. The copy loops skip dot folders.
- **Needs.** Nothing.
- **In the restore.** After the rows and files, directly after step 24.
- **Closes.** L289.
- **Failing test first.** `__tests__/integration/lib/backup/restored-themes-are-loaded.integration.test.ts`: restore an archive with an installed theme named `moss`; `themeRegistry.get('moss')` answers it, and the profile route accepts it as the preference. A second case, as new data: a theme only this instance has keeps its index entry.
- **Gate.** None of its own; P16's.
- **Docs.** `rules/themes.md`, CHANGELOG.
- **Flags.** B. Size small, risk low.

### S15.P6 — A plugin folder that cannot be read keeps its plugins

- **Changes.** §5.5, first half: `FolderScan`, plugins carried over, the installer's verdict.
- **Needs.** Nothing.
- **Closes.** L287.
- **Failing test first.** `__tests__/unit/lib/plugins/unreadable-plugin-folder.test.ts`: load with a plugin in the npm folder, make that folder's read fail with `EACCES`, reload. The plugin is still in its registry, its `dispose` was not called, and the result names the folder. More cases: a missing folder is ordinary; one bad entry does not hide the entries after it; an install during such a failure keeps the previous version.
- **Gate.** The same suite: a scan result without `folders` does not compile.
- **Docs.** `rules/platform.md` (plugins), `PLUGIN_INITIALIZATION.md`, CHANGELOG.
- **Flags.** B. Size small, risk low.

### S15.P7 — A failed load is not the answer

- **Changes.** §5.5, second half: the union, the retry, `loadingKind` set when a load ends. About eight callers outside the loader read the result.
- **Needs.** P6.
- **Closes.** L291.
- **Failing test first.** `__tests__/unit/lib/plugins/failed-load-is-retried.test.ts`: load a plugin whose exported `metadata` is a getter that throws, repair it, wait out the retry time, call `initializePlugins` again. The second call must load. The first reading found no throw that reaches the catch. If this passes on HEAD, or the first load does not fail, L291 is struck here and the union goes in as hardening, tested by making `pluginRegistry.initialize` throw.
- **Gate.** `initializePlugins` returns the union, so a caller that treats a failure as a load does not compile.
- **Docs.** `PLUGIN_INITIALIZATION.md`, `rules/platform.md`, CHANGELOG if the item stands.
- **Flags.** B. Size small, risk low.

### S15.P8 — Refresh fetches, and there is one cache

- **Changes.** §5.6: `registryCache`, `maxAgeMs`, the per-registry answer in the refresh and browse routes, the theme browser's messages. The CLI's refresh, search and update read and write the shared cache; a refresh checks each index against the schema first.
- **Needs.** P2.
- **Closes.** L285, L290.
- **Failing tests first.** `__tests__/unit/lib/themes/registry-refresh.test.ts`: refresh twice within an hour; the registry is asked twice, and a theme added between shows up. A registry that fails is named, and its older list is still offered. `packages/quilltap/lib/__tests__/theme-commands.test.js`: `search` finds a theme from a cache file the server's code wrote, and the server's code answers from one the CLI wrote, without a request. Two registries named `My Registry` and `My_Registry` keep apart.
- **Gate.** `cli-no-hand-twins.test.ts` refuses `.cache` and `themes-index.json` as text in the CLI's files; the index entry is a baseline of one until P10.
- **Docs.** `rules/themes.md`, `API.md` through its generator, `CLI.md`, `help/themes.md` (Refresh says which registry failed), CHANGELOG.
- **Flags.** B C W. Size medium, risk low.

### S15.P9 — The staged swap is a shared helper

- **Changes.** `lib/files/staged-swap.ts` from the installer's stage, swap, roll back and recover (§5.7). The installer uses it.
- **Needs.** Nothing.
- **Closes.** Nothing.
- **Tests.** `installer-staged.test.ts` passes unedited. `__tests__/unit/lib/files/staged-swap.test.ts` stops the swap at each step and checks what is left.
- **Gate.** `utility-chokepoints.test.ts` gains a family: `.staging` or `.previous` as text outside the helper.
- **Docs.** `rules/platform.md` (shared helpers).
- **Flags.** n. Size small, risk medium.

### S15.P10 — A failed theme install leaves the old theme

- **Changes.** §5.7: install, uninstall, recovery and the restore's copy through the swap; the index as a store; the source as an argument. The CLI installs with the same function.
- **Needs.** P2, P5, P9.
- **In the restore.** Step 24 keeps its place; only how it copies changes.
- **Closes.** L284.
- **Failing tests first.** `__tests__/unit/lib/themes/bundle-loader.test.ts`: install version 1, make the unpacking of version 2 fail after its first file; version 1 is on disk, in the index and in the registry. The same when the index write fails. `theme-commands.test.js`: the same through the CLI. Further cases: two installs at once leave two index entries; a swap cut off by a stop is put right at the next start, with the index at the version that is there.
- **Gate.** `cli-no-hand-twins.test.ts` reaches zero for the theme files. `utility-chokepoints.test.ts` fails on `fs.rm` of a theme's folder outside `theme-files.ts`.
- **Docs.** `rules/themes.md`, `help/themes.md` (a failed install keeps the installed version), CHANGELOG.
- **Flags.** B C. Size medium, risk medium.

### S15.P11 — Every JSON state file goes through the store

- **Changes.** The npm plugins' `registry.json` becomes a store. An install that cannot record its date logs a warning; it does not fail. The optimize gate in `daily-db-optimize.ts` and the archive sidecars are read and either moved or listed with a reason.
- **Needs.** P2, P9.
- **Closes.** Nothing in the ledger; the `registry.json` candidate.
- **Failing test first.** `installer-staged.test.ts`, new case: `registry.json` with two entries cannot be parsed, a plugin is installed, and the old file is still there under its set-aside name.
- **Gate.** `utility-chokepoints.test.ts` gains `json-store`: a `writeFileAtomic` of a `JSON.stringify` body outside `json-store.ts` fails. Baseline: the key file, the sync manifest, and what this phase lists.
- **Docs.** `rules/platform.md`, CHANGELOG.
- **Flags.** B. Size small, risk low.

### S15.P12 — A key file that cannot be used is its own state

- **Changes.** §5.4: the state, the six callers in `dbkey.ts`, the phase `key-file-gate`, the start-up stop, health, readiness, the unlock contract, the Angular page. `encrypt-databases` is untouched.
- **Needs.** Nothing.
- **Closes.** Nothing in the ledger; the structural finding of §1.
- **Failing tests first.** `__tests__/unit/lib/startup/dbkey.test.ts`: a key file that is not JSON answers `key-unavailable`, `setupDbKey` refuses, and the file's bytes are unchanged; so does a file that cannot be opened; no key file beside an encrypted database answers `key-unavailable`; a new instance still answers `needs-setup`; a key in the environment beside an unreadable file still starts. `unlockDbKey` on an unreadable file does not count as a wrong passphrase. `phase-table.test.ts`: the gate comes before `locked-mode-gate`. A Vitest spec: the page shows, and `/setup` is not opened.
- **By hand.** May be deferred. On a scratch instance: a damaged key file, a key file without read permission, no key file, and the same three with the key in the environment.
- **Gate.** `dbkey.test.ts` runs every state against every writer of the file. A grep case fails on a `catch` in `dbkey.ts` that answers null.
- **Docs.** `DATABASE_ENCRYPTION.md`, `rules/data-and-jobs.md`, `rules/platform.md`, `API.md` through its generator, `help/database-protection.md`, CHANGELOG.
- **Flags.** B W !. A mistake here locks every instance out at start-up, or writes over a key. Size medium, risk high.

### S15.P13 — A phase returns an outcome

- **Changes.** §5.8: `PhaseReport`, the runner, the ledger, `ctx.background`, `whenDegraded` on every phase, `structuralProblems` folded in. The phases keep their bodies, those that S6.P13, S9.P6, S9.P17 and S11.P15 add among them. A phase that knows a count says `ok` for now and is on a list in the test. The job child's two phases return reports; its log names them.
- **Needs.** P1 and P12, only to avoid touching the table twice.
- **Closes.** Nothing.
- **Failing test first.** `phase-table.test.ts`: a phase that throws under a `warn` rule is in the ledger as `failed`; background work reads `running`, then its result; a second run starts a new ledger. `__tests__/unit/startup/verify-structural-tables.test.ts` and `__tests__/unit/server/routes/health/route.test.ts` read the ledger.
- **Gate.** The type. `phase-table.test.ts` holds the list of phases that drop a count, the 12 functions of §1 and any added since, and it may only shrink. It also fails on a `silent` with no reason.
- **Docs.** `rules/platform.md` ("Start-up phases"), `BACKGROUND_JOBS_CHILD.md`.
- **Flags.** None. Size medium, risk medium.

### S15.P14 — No phase drops what it knows

- **Changes.** The counts on P13's list become reports. `reconcileEmbeddingDimensions` answering `db-unavailable`, `initializePlugins` answering anything but a whole load, and a `moveSharedWardrobeToGeneral` that had to skip are `degraded`. `schedulers-and-watchers` becomes five phases. The head-and-shoulders backfill leaves its marker unset when a character could not be read or queued.
- **Needs.** P7, P13, S1.P10 (`readEvery`, which names the characters it had to skip).
- **Closes.** Nothing in the ledger; the head-and-shoulders candidate.
- **Failing test first.** `__tests__/unit/lib/startup/start-up-reports.test.ts`: with one project store failing, the ledger says so. With `scheduleCleanup` throwing, the job processor and the watchers still start. `__tests__/unit/lib/startup/enqueue-headshoulders-backfill.test.ts` (new): one failed enqueue leaves the marker unset.
- **Gate.** P13's list is empty and is removed.
- **Docs.** `rules/platform.md`, CHANGELOG.
- **Flags.** B. Size medium, risk medium.

### S15.P15 — What start-up could not do is shown

- **Changes.** §5.8, "Where it shows": notices per item, `services.startup`, the Almanack section, the last log line. The `tell` texts, in house voice.
- **Needs.** P14.
- **Closes.** Nothing.
- **Tests.** The health route: a degraded phase is listed and the answer is still 200; a damaged table is still 503. `startup-notices.service.spec.ts`: a notice that arrives after the first was marked is shown at the next load, once. The Almanack renderer. No `problems` text holds a disk path.
- **By hand.** May be deferred. On a scratch instance, with a project store made unreadable.
- **Docs.** `API.md` through its generator, `help/the-almanack.md`, `rules/platform.md`, CHANGELOG.
- **Flags.** B W. Size small, risk low.

### S15.P16 — One table of repairs, used by start-up

- **Changes.** `lib/startup/self-heals/` (§5.9). The phases run their steps from it, the 28 of this spec and the two of S9. `character-vault-backfill` becomes a list of ids. `needs` decides what a failure skips.
- **Needs.** P1, P4, P5, P14, S9.P6 and S9.P17 (their start-up phases are steps of the table), S11.P15 (its start-up phase is on the excused list). S11.P23 comes later and puts its own there.
- **Closes.** Nothing.
- **Failing test first.** `__tests__/unit/lib/startup/self-heals.test.ts`: a failure in `store-names` no longer stops `summary-titles`; a step whose need failed is `degraded` with that reason. The order of steps at start-up equals today's, frozen in the test.
- **Gate.** The same file: ids are unique; every `needs` comes earlier; every phase of `SERVER_STARTUP_PHASES` runs table steps or is in the excused list with a reason; the table loads nothing at import, as `phase-table.test.ts` checks for its own.
- **Docs.** `rules/platform.md` (adding a repair), CHANGELOG.
- **Flags.** B. Size medium, risk medium.

### S15.P17 — A restore and a wipe run the table

- **Changes.** `afterDataReplaced`, called by `restore` and `deleteAllUserData` in place of the calls §5.9 names, S14.P3's call of `reconcileConversationRendering` among them. The Commonplace marker follows the registry. §5.10's leftovers go.
- **Needs.** P3, P16, S4.P2 (`withJobsSuspended`: what the steps queue waits until it ends), S14.P3 (the call this phase takes over). S11.P22 and S11.P23 come later: the first moves `startBehind` to after its scope, the second calls `afterDataReplaced('replace')` once a safety copy is back. S14.P27 adds the call after a `.qtap` import.
- **In the restore.** At the end, after step 26 and before the summary; `startBehind()` is the last step.
- **Closes.** Nothing in the ledger.
- **Failing tests first.** `__tests__/integration/lib/backup/after-data-replaced.integration.test.ts`: after a replace whose archive has a project with no scenario folder and a character with no vault files, both are there without a restart. A step that fails is a warning in the summary, and the rest run. After a wipe, General has its `Scenarios` folder and its `state.json`. A Commonplace pass that was running when the restore landed does not mark itself done. `restore-embedding-reconcile.test.ts` and `turn-rotation-and-mirror-marker.integration.test.ts` keep their assertions. So does S14.P3's case in `compact-backup.test.ts`: a compact restore queues a render for each chat with lines. A wipe that throws still ends with P4's watchers. A `behind` step that fails is in the ledger.
- **By hand.** May be deferred. On a scratch instance: time a replace restore before and after, and check that no step blocks the server for longer than it does at start-up. Time a call of `afterDataReplaced('merge')` with nothing to repair: that is what every small `.qtap` import will wait for.
- **Gate.** `self-heals.test.ts` fails on a call of a table step from `lib/backup/` other than through `afterDataReplaced`, but for the watcher reconcile after a throw.
- **Docs.** `rules/data-and-jobs.md` (the marker rule becomes this door), `rules/platform.md`, `help/system-backup-restore.md` (what still happens after the answer), CHANGELOG.
- **Flags.** B. Size medium, risk medium.

### S15.P18 — The CLI's theme commands ask a running server

- **Changes.** §5.6, "Through the server", in `theme-commands.js`: install, uninstall, update, and the registry's add, remove and refresh. Output and exit codes stay the same.
- **Needs.** P8, P10.
- **Closes.** Nothing in the ledger.
- **Failing test first.** `packages/quilltap/lib/__tests__/theme-commands.test.js`: with a server that answers, each command calls its route and writes no file. With none, it changes the files as before. With one that is there but refuses, the command fails with the server's sentence and writes nothing.
- **Gate.** The same suite runs every command that changes something against a read-only themes folder and a stub server.
- **Docs.** `CLI.md`, `packages/quilltap/README.md`, `help/themes.md`, `rules/themes.md`, CHANGELOG.
- **Flags.** B C. Size small, risk low.

### S15.P19 Cases left by S15.P1, S15.P2

Flags: B. Closes L320, L321, L322. Needs S15.P1, S15.P2.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L320** (#1253) (a fault; its test fails first, and it gets an issue). From S15.P1. Close it at the doors. (1) lib/mount-index/store-admin.ts deleteStore: after deleting a store that a built-in pointer names (generalMountPointId, userUploadsMountPointId, lanternBackgroundsMountPointId), run ensureBuiltInStoresOrWarning, so the store comes back empty at once as it does after Delete All Data. Refusing the delete would be a new rule; do not choose it without the owner. (2) guardDatabaseStoreWrite in lib/mount-index/database-store.ts: when guardStoreWriteById answers null for a write, createFolder or moveIn, throw a not-found error instead of going on. A failed read of the store row must throw as a failed read, not as not found. Check the other callers of guardStoreWriteById (link-groups.ts, lib/documents/core/store-guard.ts, blob-handlers.ts, the two mount-point routes) for the same gap, and check that no restore or import step writes documents before their store row. Look also at ensureFolderPath, which makes folders without asking the guard. (3) resolveVaultFolderMount(null) in lib/mount-index/item-folder-ops.ts: answer null when the store the pointer names is not there; a failed read throws. Failing tests first, on a real instance: delete General through deleteStore, then create a shared wardrobe item, and the item is in a store that exists. With the pointer naming a missing store, a shared wardrobe item, a shared Inventory item, general state.json, an image-aesthetics file (writeAestheticForMount) and a console attachment each fail with a clear error and leave no link or folder row. Add a CHANGELOG line and a sentence in help/mount-points.md under 'Delete a store'. S9.P8 keeps this refusal when the lease replaces the guard (MOUNT_NOT_FOUND).

2. **L321** (#1254) (a fault; its test fails first, and it gets an issue). From S15.P2. Confirmed by reading. help/themes.md ("Manage themes from the command line") says of `themes install`: "or an https:// address". The catalogue (packages/quilltap/lib/cli/catalogue/themes.js) and the CLI README offer only a .qtap-theme file, and installTheme in packages/quilltap/lib/theme-commands.js runs path.resolve on the argument, so an address ends in "No theme bundle at <cwd>/https:/...". Take the address out of the help line and say to download the file first. In installTheme, refuse an http(s) address with a CliUsageError that says the command takes a file. Failing test first, in packages/quilltap/lib/__tests__/theme-commands.test.js: `themes install https://example.com/a.qtap-theme` fails with that sentence and does not report a missing path under the current folder. S15.P18 changes the same function to use a running server, but its phase does not mention addresses.

3. **L322** (#1255) (a fault; its test fails first, and it gets an issue). From S15.P2. Confirmed by reading. It affects only an instance whose server has QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY (or its QUILLTAP_ fallback) set. withSources in packages/quilltap/lib/theme-commands.js calls themeSourcesStore with no starting list, so `registry add` on an instance with no sources.json writes a list without the official registry. readSources in lib/themes/registry-client.ts adds that row only while there is no file, so it never comes. docs/DEPLOYMENT.md says a fresh install adds it. S15.P18 does not settle this: with no server running, the CLI still changes the file itself. Change: move the making of the official row (officialSource in registry-client.ts) into one function shared with the CLI through lib/themes/cli/index.ts, taking the key as an argument so that theme-files.ts still reads no environment. The CLI reads the two variables and passes the row as `starting` in withSources; rebuild theme-engine.generated.js. When the key is set only for the server, the CLI cannot know it, so qualify the sentence in docs/DEPLOYMENT.md: the row is added when the list is first made by a process that has the key. Failing test first, in __tests__/unit/lib/themes/theme-files-shared-with-cli.test.ts: with the key set and no sources.json, run the CLI's registryAdd and then the server's getSources; both the added registry and Quilltap Official must be listed. Add a case that an official registry the person removed does not come back.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S15.P20 Cases left by S15.P2, S15.P1

Flags: B. Closes L375. Needs S15.P2, S15.P1.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L375** (a fault; its test fails first, and it gets an issue). From S15.P2. The official row is offered only as the initial value of a sources.json that does not exist (sourcesStore and readSources in lib/themes/registry-client.ts), while withSources in packages/quilltap/lib/theme-commands.js opens the store with no starting row. A `themes registry add` before the server first reads its list therefore makes a file without the official registry, for good, although docs/DEPLOYMENT.md says a fresh install with the key set gets it. Record in sources.json (lib/themes/theme-files.ts) that the official registry has been offered. The server adds the row once to a list that lacks both the marker and the row, and a removal keeps the marker. Choose and write down a rule for lists made before the marker, so that an earlier removal is not undone. Rebuild the CLI's theme engine bundle. Failing test first, in __tests__/unit/lib/themes/registry-sources-official.test.ts: a list first made through themeSourcesStore(dir) with one other registry, then the server's getSources with the key set, lists both. Further cases: a removed official registry stays removed after another read, and a list without the marker follows the chosen rule.

2. From S15.P1. In docs/developer/API.md, in the hand-written `delete-data` entry under /api/v1/system/tools, add that `summary` has an optional `warnings` list of sentences about what went wrong after the deletion (today: built-in document stores that could not be made), that it is absent when nothing did, and that `delete-data-preview` never has it. Check the wording against DeleteSummary in lib/backup/delete-summary.ts and deleteAllUserData in lib/backup/restore/delete-service.ts. Documentation only; no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S15.P21 Cases left by S15.P19

Flags: B. Closes L418. Needs S15.P19.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L418** (a fault; its test fails first, and it gets an issue). From S15.P19. replaceDeletedBuiltInStore runs ensureBuiltInStores, whose ensureOne adopts any database-backed `documents` store with the built-in's exact name. If a person renamed Quilltap General (updateStore allows it) and then made their own store called "Quilltap General", deleting the renamed one makes the person's store the instance's General, so its contents become the store every chat shares. Quilltap Uploads and Lantern Backgrounds behave the same way. help/mount-points.md says the store comes back empty. Adoption is meant for a store left without a pointer by a process that stopped half way (S15.P1, section 5.1). Change: when a person has just deleted a built-in store, make a new one for that pointer and adopt nothing; nextUniqueMountPointName already picks a free name. Keep adoption at start-up and after a restore or a wipe. Correct the help sentence: the store comes back under its original name, or under a numbered one if another store holds that name. Decide and write down what the next start does if making the store failed, since it would adopt then. Failing test first, in __tests__/integration/lib/mount-index/store-that-is-gone.integration.test.ts: rename General, create a database store named "Quilltap General" with a file in it, delete the renamed one; the pointer must name a new, empty store, and the person's store must be unchanged and not named by the pointer. The existing adoption case in built-in-stores-after-wipe.integration.test.ts must still pass.

2. From S15.P19. In docs/developer/rules/document-stores.md, in the paragraph "A store that is not there takes nothing in", add to the sentence about ensureFolder that store-write-guard-chokepoint.test.ts fails when ensureFolder (lib/mount-index/folder-paths.ts) loses its call to loadStoreForWrite. The next paragraph names that suite only for the listed writers. Documentation only; no test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Gate | Fails on | Phase |
|---|---|---|
| `phase-table.test.ts` | An order change, a phase that drops a count, a `silent` without a reason, the key gate after the locked gate | P1, P12, P13, P14 |
| `key-registry.test.ts` | A state key with no reason, or a key the code names and the registry lacks | P3 |
| `cli-no-hand-twins.test.ts` | The CLI naming a theme file itself | P2, P8, P10 |
| `utility-chokepoints.test.ts` | A second staged swap, a JSON state file written outside the store | P9, P10, P11 |
| `fs-boundary-chokepoint.test.ts` | `fs` outside the new modules | P2, P9 |
| `dbkey.test.ts` | A state from which a writer can overwrite an unreadable key file | P12 |
| `self-heals.test.ts` | A start-up repair that is not in the table, or one called around it | P16, P17 |

A gate that reads source uses `defineFence` (S17.P5), with a line it must catch and a line it must pass. One that lands before S17.P5 is converted there.

Each phase leaves lint, `npx tsc`, `npm run typecheck:tests` and the unit and integration suites green. P2, P8 and P10 rebuild `theme-engine.generated.js`; lint fails on a stale one. Phases with W run the Angular suite. No phase changes the schema, so no migration runs and `DDL.md` changes only in its account of the keys.

### S15.P22 — A missing mount index stops the start

- **Why.** #1690, found on the scratch instance on 2027-01-01: with the mount index database moved aside, the start opens it with a call that makes a missing file, goes on, makes new built-in stores, points the instance settings at them, and every character is dropped from the lists with no word on the screen. Put back before anything is written, the file brings everything back.
- **Changes.** Nothing creates the mount index by opening it. Before anything would create it, the start asks the main database whether this instance should have one (characters with a vault id, the built-in store ids in the instance settings). If it should and the file is missing, or is there and empty, the start stops in a state of its own, and the page names the file and its folder and says to put it back or restore a backup.
- **A missing file that is right.** A new instance has none. An instance from a version older than the mount index has none either, and its migrations create and fill it: such an upgrade must still start.
- **Everybody who opens it.** The migrations, the daily optimize, the job child, the CLI with the server down, a restore. None of them may create the file by opening it.
- **The page.** S15.P12 (a key file that cannot be used is its own state; not built yet) makes a stop of the same kind. This phase builds the shape both share, and P12 uses it.
- **The LLM logs database.** A new file there loses only logs: a warning at most.
- **Needs.** Nothing.
- **Closes.** #1690.
- **Failing test first.** On a real instance: the file moved aside and the server started; the start stops, nothing is created, no setting is rewritten, and a second start with the file put back shows every character. The same with an empty file in its place. A new instance starts. An instance whose main database says it never had a mount index starts and gets one from its migrations. Worth a test before the design is fixed: what becomes of work saved in the empty state when the old file comes back.
- **Live.** May not be deferred: a start with the file moved aside, then put back, looked at in a browser before landing.
- **Docs.** `rules/platform.md` (start-up phases), `rules/document-stores.md`, `DDL.md` if it names how the file is made, `help/` (the page a person sees, and the backup and restore page), CHANGELOG.
- **Flags.** B W !. Size medium, risk high: a mistake here keeps a sound instance from starting.

### S15.P23 — A deliberate way to start without the mount index

- **Why.** Since S15.P22 an instance whose mount index is missing, and whose main database names stores, does not start. A person who has neither the file nor a backup of it has no way in. Before, deleting the file was the documented last resort. The owner ruled on 2027-01-02 that the way in is a deliberate act and a row of its own.
- **Changes.** One act that a person takes on purpose, with the server stopped: for example a CLI command that says what is lost (every character's profile and wardrobe, the documents kept inside Quilltap, the uploads), asks for the word, and then makes a new mount index through `openOrCreateMountIndexFile` and marks the instance so that the check lets the next start go on. Nothing makes the file without that act. What becomes of the characters whose vaults are gone is settled in this row: they are listed and named as without a profile, not dropped (#1700, item 1).
- **Needs.** S15.P22.
- **Closes.** Nothing filed.
- **Failing test first.** On a real instance with the file gone: the start stops; the act is refused while a server holds the lock; after the act the start goes on, the characters are listed, and a second act is refused.
- **Docs.** `help/database-protection.md` ("I see 'The Archive Has Gone Missing'"), the CLI's README, `rules/platform.md`, CHANGELOG.
- **Flags.** B C. Size small, risk medium.

## 8. Decisions

**Owner decisions that bind this spec** (2026-12-28): D1 (P12 stops for the owner), D2 (the CLI is in scope), D3 (an issue for each item), D4 (change the defaults), D6 (a failed read is not an answer), D12 (phases run in order, and only a row that needs the owner stops).

**Settled in this spec.** The first four adopt what the audit recommended.

1. **The built-in stores come back at once after a wipe, and the instance's settings are kept.** The help page says settings are kept, and a wipe that needs a restart looks broken. Overrule before P1.
2. **A replace restore of a backup from a newer Quilltap is refused; Import as New Data warns.** Today it goes through and the next start is blocked. The version marker is never written from an archive. Overrule before P3.
3. **A person is told about a start-up step that failed only when they lose something by it.** Health and the Almanack list every one. Overrule before P15.
4. **The CLI and the server share one module for the theme files, and the CLI's theme changes go through the server when one runs.** Two hand-kept writers have already drifted apart. The module (P2) comes first, because it is also what the CLI uses with no server. Overrule before P2, or before P18 for the second half.
5. **Two owners for state keys, not three.** The audit named a third, the process, for the last sweep time. It behaves as the database's in every case. Overrule before P3.
6. **The wardrobe markers belong to the database, and a wipe empties the retired table** (S11.P12 does that). Clearing the markers instead could write old rows over restored vaults. Overrule before P3.
7. **Import as New Data queues the head-and-shoulders pass again** for characters that arrive without the text. It costs one model call for each. A restored character is otherwise never given one. A `.qtap` import does not queue it, as today. Overrule before P3.
8. **A failed start-up step does not change the health code.** A container or the desktop shell would take 503 for "not running". Overrule before P15.
9. **With the key in the environment, an unreadable key file does not stop start-up.** Such an instance works today. It only loses the right to store the key. Overrule before P12.
10. **An encrypted database with no key file stops at its own page, not at setup.** A new key could not open it. Overrule before P12.
11. **No timed retry of an unreadable plugin folder.** The next plugin change or restart reads it again, and the person is told. A timer would add a second load path. Overrule before P6.
12. **A source row that does not fit is kept in the file and shown as unusable.** Dropping it is the bug; refusing the whole list hides the good rows. Overrule before P2.
13. **The old cache files are not read.** They last an hour. Overrule before P8.
14. **Interrupted theme swaps are recovered once per process, by the server only.** Recovery at every reload could undo a CLI install half way. Overrule before P10.
15. **`restore` keeps the steps that need the archive.** The table holds only what can be run from the data alone, so that start-up can run it too. Overrule before P16.

## 9. Outcome

### S15.P1 — 2026-12-28

L283 was reproduced and is fixed. Nothing was struck.

Landed as planned: `ensureBuiltInStores` (`lib/mount-index/built-in-stores.ts`), `setBuiltInStorePointer`, the phase `ensure-built-in-stores`, and the calls at the end of `deleteAllUserData` and after step 22o of `restore`.

Departures:

- Each store is seen to on its own. One that cannot be read or made is named in the error at the end, and the others are still made. With one throw for all, a damaged row for Quilltap General would have kept Quilltap Uploads away at every start.
- Folders go through `ensureFolderPath` (`lib/mount-index/folder-paths.ts`). `folders.ensureByPath`, which §5.1 names, belongs to the other folder table.
- The folders are made before the pointer is written, and an adopted store is given the ones it lacks. A pointer then never names a store that is half made.
- The reads run in `withStrictRepositoryFailures`, because `docMountPoints.create` and `ensureFolderPath` read softly inside. S1's rows remove the need.
- `DeleteSummary` had no place for a warning. It has an optional `warnings` list, and the Delete All Data dialog shows it. That is a change to the Angular app, which the row's flags did not name.
- `restore` puts an old backup's loose files (`files.json` rows whose bytes are in no store) into Quilltap Uploads after the built-in stores are sure (step 22o-ii), not at 22a-bis. At 22a-bis the pointer still named the store from before the restore, so on an instance with another Uploads store every such file failed. That was so already for a backup from another instance. With new stores after a wipe it would have been so for an instance's own backup too. Files that go into a project's store stay where they were.
- `restore` does the same for the shared wardrobe items an old backup carries as rows (`wardrobe-items.json`, from before 4.7). They go into Quilltap General at step 22o-iii, not at 22f-bis. At 22f-bis General's pointer named the store from before the restore, and `resolveVaultFolderMount` does not ask whether that store is there, so the item was written under the id of a store that was gone, with no warning. A restore beside existing data (new-account mode) put it in the instance's former General. A character's own items stay at 22f-bis. When General could not be made, each shared item is named in the summary and none is written.
- `general-scenarios-folder` and `general-state-file` name the new phase in their `needs`.

### S15.P2 — 2026-12-28

L282 was reproduced and is fixed. Nothing was struck.

Landed as planned: `defineJsonStore` (`lib/files/json-store.ts`), the list of registries in `lib/themes/theme-files.ts`, exported to the CLI by `lib/themes/cli/index.ts`, and `registry-client.ts` and the CLI's registry commands on it. `loadSources`, `saveSources`, `readSources` and `writeSources` are gone.

The class was wider than the report. The app could make an unreadable list by itself: a registry name over 100 characters went in unchecked, and the whole file then failed its schema. The CLI could too, with an address that is not a URL. An add is now checked against the row's schema in the shared module, so both sides refuse. The CLI's refresh wrote back the list it had read before its requests, so an add in the app meanwhile was lost; it now records only the dates.

Departures:

- `defineJsonStore` has one option more, `serialize`. `unusable` is not a field of the file, so the list's value and its stored form differ.
- `writeFileAtomic` has a new option, `beforeRename`, for the last look at the file. Without it the gap would have been a whole write and flush, not one read and one rename. Only the awaiting write takes it.
- `setAside` copies the bad file and then replaces it, where §5.6 renames it first. If the new file could not be written after a rename, the next read would find nothing and start empty. The copy is removed when the replacement fails. No file uses `setAside` or `discard` yet; P8, P10 and P11 do.
- The store reads back what it is about to write, and refuses a value its schema would not accept.
- A field of a row that this version does not know is kept. The CLI and the server are often of different versions.
- An unusable row keeps its name taken, and can be removed by name from either side.
- The theme routes answer a list that cannot be read with the store's own sentence (`themeFailure`, `server/routes/v1/themes/route.ts`). S5.P19 may move that when it takes the routes over.
- A date that cannot be recorded after a fetch is logged; the fetched index is still used.

For P8: the theme browser does not name unusable rows yet (§8, 12), and it says "No sources configured" when the list cannot be read, beside the error above it. The server knows both.

### S15.P19 — 2026-12-28

L320, L321 and L322 were reproduced and are fixed. Nothing was struck.

**L320.** `deleteStore` puts a deleted built-in store back at once (`replaceDeletedBuiltInStore`). A write, a new folder or a file moved in is refused with `MOUNT_NOT_FOUND` when the store has no row, and with the read's own error when the row cannot be read. `resolveVaultFolderMount(null)` answers null when General's pointer names no store. A shared wardrobe item, a shared Inventory item, the general state, an aesthetic and a console attachment each fail and leave no link and no folder. The Inventory item and the console attachment were half closed already: the Inventory's title check and `storeMountFile` refused, but the folder had been made.

Departures:

- The refusal is in `guardStoreWriteById` (through a new `loadStoreForWrite`) and not in `guardDatabaseStoreWrite`. The callers the item asked to check had the same gap. The document core wrote a file to disk for a folder store that was gone. The two caption routes and `unlinkFileFromGroup` answered 404 already and still do. `handleWriteBlob` turns the refusal into a tool error.
- `ensureFolder` asks the same question before it makes a folder. It does not ask about a conversion, because its callers do.
- `storeMountFile` reads the store strictly, and gives the same sentence. `loadMount` in `file-ops.ts` and in `folder-ops.ts`, and the folders route, read it strictly too: a failed read there was answered as a store that is not found (404).
- In the job child, a store that the job made itself has no row to read. The proxy notes its id (`lib/mount-index/stores-made-in-job.ts`), and the check lets it through. Otherwise a letter to a character with no vault, sent from an autonomous room, would have been refused.
- The delete's answer has a `warning` when the store could not be made, and the Scriptorium shows it in place of the success message, as it does for a new store. That is a small change to the Angular app, which the row's flags did not name.
- Every step of a restore and an import makes a store's row before its folders and documents; nothing had to move. `restore` still asks about General before a shared wardrobe item, since a General kept in a folder is not refused by the wardrobe's writer.

**L321.** The help line is corrected. `themes install` refuses an http(s) address, and so does `themes validate`, which had the same fault.

**L322.** `startingThemeSources(publicKey)` in `theme-files.ts` makes the official row for both sides, and the registry's address moved there from `crypto.ts`.

Left open:

- `loadStore` in `store-admin.ts` (a store's settings, scan, conversion and delete), the blobs `POST` and the `sync`, `reindex` and `embed` actions still read the row softly, so a failed read is answered "Mount point not found". Nothing is changed then. S1.P24, which makes the plain finders throw, takes it.
- The check comes before the write and is not part of its transaction, so a store deleted between the two, or before a job's buffered writes land, can still collect a file. S9.P7 to S9.P9 close that with the lease.
- The wardrobe and Inventory routes answer these refusals, like the `CONFLICT` of a store being converted, with a plain 500 and not with the sentence.
- For P20 (L375): the CLI now passes a starting row, so what is left of that item is a list first made by a process without the key.

### S15.P5 to S15.P11 and S15.P18 — 2026-12-30

Eight phases landed as one chain. An outside coding tool wrote them from briefs, one commit a phase on one branch. The coordinator reviewed the nine commits against the briefs with four readers, fixed what the review found in five commits on top, and landed all fourteen. L284, L285, L287, L289, L290 and L291 were each reproduced by a test that failed first, and are fixed. L291, which §4 called unproven, is real: `pluginRegistry.initialize` rejecting reaches the catch. Nothing was struck.

**S15.P6 (L287, #1450).** `scanPlugins` answers `folders`, one `{ source, status, error? }` for each of the three, and only ENOENT is `absent`. `performLoad` carries the plugins of an unreadable folder over as shallow copies with their saved choice applied again, re-evaluates a development link, drops one whose own path is gone, and answers `unreadFolders`. The installer rolls an install back when the reload could not read the npm folder. A plugin whose own folder cannot be read is that plugin's error and is not carried.

**S15.P7 (L291, #1451).** The result is `kind: 'loaded' | 'themesOnly' | 'failed'`; `success` and `themesOnly` are gone from it, and the JSON answers keep `success` beside `kind`. A load that ended as `failed` is run again by the first `initializePlugins()` once `PLUGIN_CHOICES_RETRY_MS` has passed; callers that arrive together share it. There is no timer. A second bug was in the row from the brief on: one plugin whose export threw when read failed the whole load, which with a retry would have rescanned for ever. `syncRegistries` now records it as that plugin's error. The installer, the on/off switch, restore step 15a and the configuration import read a failed reload.

**S15.P9.** `createStagedSwap(name, root)` in `lib/files/staged-swap.ts`, as §5.7, with two additions the theme work needed: `discard` and, in P10, `moveOut`. The installer's tests passed unedited.

**S15.P11.** `registry.json` is `installedPluginsStore` on `defineJsonStore` with `setAside`. None of its three users can fail its caller. The `json-store` fence is the `atomic-write` finder with a parameter. Two state files stay off the store, each with its reason in the fence: the database-optimize note (written synchronously in a path that cannot await) and the sync manifest.

**S15.P5 (L289, #1452).** Step 24 skips dot folders, places each theme folder, merges the index by theme id and the registries by name, and reloads the theme registry. Decision 12 of §8 is kept. One ruling beyond the spec: Import as New Data keeps an installed theme of the same folder name, as the help page already said; a replace restore takes the backup's.

**S15.P8 (L285, #1448; L290, #1449).** `registryCache(themesDir)` in `theme-files.ts`; `fetchRegistryIndex(source, { maxAgeMs })`; `refreshAllRegistries()` and `searchThemes()` answer a `registries` list of `{ name, url, ok, themeCount, error }`. The theme browser shows it, and the unusable rows of `sources.json` that P2 left for this phase.

**S15.P10 (L284, #1447).** Install, uninstall and the restore's placing are one implementation in `theme-files.ts` over the staged swap, under `createKeyedLock('themes.install')`, used by the server and the CLI. `themes-index.json` is `themeIndexStore` with `setAside`, rebuilt from the folders. Recovery of an interrupted swap runs once a process, in the first full plugin load, never in the job child or the CLI.

**S15.P18 (#1453).** The six verbs that change theme files send the change to a located server with `need: 'always'` and never fall back. For the exit codes to stay as they were, two routes changed status: a taken registry name is 409 and an unknown one 404 (both were 400).

Found by the review and fixed before landing:

- A swap's `commit` deleted `.previous/<name>` in place. When that delete failed part way, the theme callers rolled back: the complete new copy was deleted and a partial old one put in its place. The same partial copy was what recovery restored after a stop during the delete, which is older than the helper. `commit` now renames the old copy into `.staging` and deletes it there, and never throws; a swap settles once, so a roll back after it does nothing. `moveOut` checks its folder first, and a name must be one path segment.
- Two reloads that overlap, the first loading and the second failing, left the loader marked initialized, so the failed one was never tried again. A load that does not end as `loaded` now clears the mark. A theme-only load that failed no longer delays the full load after unlock. The system-prompt registry and `disposeDeparted` could still let one bad plugin fail the load.
- A registry that answered was reported as failed when its cache could not be written. The reason in a registry's row was the raw error text and could carry a disk path onto the page. The sweep could delete another writer's temporary file.
- The offline `registry refresh` did not check a keyed registry's signature and now wrote the cache the app reads. It, `search` and `update` now run `assessRegistryIndex`.
- A sound bundle the server could not install was answered 400, which the CLI reports as a usage error; it is 500 now. `themes update` lost its record when the server failed part way. A held lock with no address was read as "no server". The DELETE route matched a folder name without regard to letter case.
- A restored theme that did not load gave no warning when the same theme had been loaded before, because the reload drops nothing; the restore now takes the restored themes out of the live registry first. The check came from the brief.

Departures the commits declared: the `theme-folder-removal` fence has no `homes`, since neither home matches its pattern; `registry-client.ts` stays on the fs allowlist for its temporary bundle files.

Left open at that landing, and closed by the follow-up of 2026-12-30 (below): #1446 and #1454 to #1463.

#### The follow-up fixes — 2026-12-30

Eleven issues, handed out as three briefs (the swap lock; plugins; themes and the CLI), reviewed and landed the same day.

- **#1457, #1454.** `createStagedSwap` takes a lock file per folder, `<root>/.locks/<dirName>.lock`, with the in-memory mark, from `stage` / `moveOut` to `commit`, `rollBack` or `discard`. Another holder is `StagedSwapBusyError`: a theme result's `busy`, HTTP 409, CLI exit 7. Recovery returns `skippedHeld` and `failed`; theme recovery runs again from the next install, uninstall or plugin load while anything was skipped. The lock core stays in `lib/database/backends/sqlite/instance-lock-core.ts`, and a holder's process start time is not compared (both rulings of the brief).
- **#1456.** The state-file fences read call arguments with a bracket-counting scanner.
- **#1458.** A development link, an entry or a manifest that cannot be read is an `unreadable` scan error, and the loaded copy is kept.
- **#1459.** A plugin uninstall whose reload did not end `loaded` answers 202 with `pending`.
- **#1462.** `ensurePluginsLoaded()` in front of `createLLMProvider` and the embedding functions; one stale layer baseline entry removed.
- **#1446.** `searchThemes` answers `installed` and `installedVersion`; the page's type is derived from the server's; `compatible` is gone (nothing evaluates a theme's version range).
- **#1455.** `isThemeUpdate` and `isOfferableRegistryTheme` in `theme-files.ts`, used by `checkForUpdates` and the CLI.
- **#1460.** Install and uninstall read the index inside the install lock before the swap; the rebuild treats only a missing folder as empty.
- **#1461.** `cacheFileName` hashes the name with the address. Old cache files are misses and are swept at the next refresh.
- **#1463.** The six thin tests.

Found by the review and fixed before landing:

- Recovery looked at a lock without taking one, and acted on what it saw before a wait of up to two seconds. A folder whose swap finished during that wait had its new copy deleted, and two theme recoveries could run at once with the same result. Recovery now takes the folder's mark and lock and looks again under them; theme recovery is single-flight; one folder that fails no longer stops the rest, or the installs after it.
- A lock could be removed by a process that did not hold it: `discard` after a failed `swapIn`, and two processes that both judged a lock stale. A lock carries a token and is released only by its writer; a stale one is removed under the lock core's claim mutex.
- `swapIn` with nothing installed left an interrupted swap's `.previous` copy in place, and the next recovery put it back over the new install (older than the lock).
- The kept development plugin of #1458 was still unloaded: its module was read again through the link. A kept plugin now runs the module and handlers it had. A scoped npm plugin was not matched, an unreadable manifest was not counted, and a kept local provider dropped out of the local list.
- `searchThemes` failed whole when a damaged index could not be rebuilt; the rebuild dropped a theme whose `theme.json` could not be read; `themes update` chose its candidate differently from the app; an uninstall did not tell open tabs.
- Three tests passed with their fix removed (the development-link reload, the same-id install lock, the dot folders on restore).

Left open at that landing, and closed by the second follow-up of 2026-12-30 (below): #1464 to #1469.

#### The second follow-up — 2026-12-30

Six issues, handed out as two briefs (the swap helper and the installer; plugins), reviewed and landed the same day. Every new test was checked by removing its fix.

- **#1467.** `pathExists` in `staged-swap.ts` uses `lstat`; only a missing path is absent.
- **#1466.** Recovery's sweep of `.locks` removes settled temp files. A `.claim` file is left to the lock core.
- **#1468.** The installer's `catch` decides from the error's type. Found by the review: real download failures are turned into text one layer down, in `registry-client.ts`, which still matched on words; `registryFailureKind` there is now the one reading, used by both.
- **#1464.** `ensurePluginsLoaded()` in front of the image, moderation and web-search calls, a failed load logged at `warn` once per retry window, and the `ensure-loaded-callers` gate.
- **#1465.** The Plugins tab shows a kept plugin's scan error on its own card (`partitionPluginLoadFailures` in `lib/ui/plugins.ts`); the server's answer is unchanged.
- **#1469.** A kept local provider, the shared load with the real loader, the built-in embedding path, the retry window.

**#1470, the same day.** `ensurePluginsLoaded()` in front of the readers that use a provider without making one: the key test, the chat connection probe (`probeChatConnection`; not `testProviderConnection`, where the import closed a cycle through the connection-profiles repository), the reachability check, the model-management route, the web-search provider list and the profile save's provider check. The gate also holds `validateApiKey(`. `detectToolCalls` is not a case: the provider that produced its response was already made through the door.

**#1471, the same day.** Found while #1470 was done: after a first plugin load that failed, the list of local providers was empty, so no provider counted as local until another load succeeded. The fix is at the root and changes no reader: `performLoad` hands the scan's local names to the plugin registry (`noteLocalProviders`) before the saved on/off choices are read. After a reload that fails at the choices, the list now holds what that reload's scan read, with the names of kept plugins, not the list of the last load that succeeded.

Nothing from this chain is left open.

### S15.P4 — 2027-01-01

L286 was reproduced and is fixed. Nothing was struck.

Landed as planned: `reconcileMountWatchers` in `lib/mount-index/watcher.ts`, `startMountWatchers` as a call of it, the stop before a wipe, and the reconcile in the `finally` of `deleteAllUserData` and of `restore` in both modes. The fault S9.P1 left is closed with it: a failed read of the stores at start-up was taken for "no stores"; it now throws, and the start-up phase logs it as an error.

**The order of the two last acts.** The watchers are brought into line first, and then S6.P7's `all` is published. A window that reads a store on `all` is then told of the next change in its folder. `all` is still the last act, and S6.P7's tests pass unedited.

**The job child** holds no watcher: only the server's start-up phases start them, and a restore and a wipe run in the server. `reconcileMountWatchers` throws in the child.

Departures:

- The list is `findEnabledWithUnread` in a strict scope, not `findAllOrThrow` with a filter. A failed read throws either way. With `findAllOrThrow`, one damaged row would have left every folder unwatched at start-up; now the watcher of that store stays as it is, and the others are seen to.
- The wipe calls `stopMountWatchersForWipe`, which is `stopMountWatchers` and then a wait of up to thirty seconds for the files being indexed. `stopMountWatchers` alone does not wait, so a file under way would have written its entry after the wipe, into a store that a restore may bring back under the same id. A file that does not finish does not hold up the wipe, as it does not hold up the delete of a store.
- The stop is in `wipe` (`delete-service.ts`), which both kinds of wipe share, and not in `restore`.
- A watcher whose store is gone is settled through the function behind `refreshMountPoint`, not `detachMountPoint`. That one reads the row again in its turn, so a store switched on meanwhile keeps its watcher.
- `reconcileMountWatchersOrWarning` puts a warning in the summary of the restore or the wipe. It speaks when the stores, or one of them, could not be read, when the folder of a store that was to get a watcher is missing, may not be read or does not answer, and when a damaged row has no watcher. After a wipe no watcher is left, so the person has to know. A folder that is there and may not be read is watched all the same, as before, since it may be opened to Quilltap later. A path that is a file is now passed over.
- The real-instance test helper stops the folder watchers when an instance stops. A restore now opens real ones, which kept Jest from exiting.

The class. An import needs no reconcile: a folder store it makes arrives frozen, and one whose patterns it changes is refreshed by the importer. A relink from a backup writes no store row. Every other change of a store goes through `store-admin.ts`, or is to a store kept in the database.

Left open:

- Nothing fails on a new whole-instance writer that forgets the reconcile. P16's table gate is to hold the callers.
- The stores are taken one after another, and a folder on a stalled share takes up to thirty seconds. At the end of a restore that wait holds up its answer, and in a replace and a wipe it keeps the background jobs held as well. Together, a few such folders could occupy all the threads Node has for files.
- A folder that is not there when the watchers start is still not watched until the next start or a change of the store's settings, as before. At start-up only the log says so. A watcher that is already running is not asked whether its folder is still there.
- A restore that is still running at shutdown can start the watchers again after the shutdown has stopped them, since the reconcile counts the stops from its own start. The process is ending by then.
- The stop before a wipe does not cancel the embedding work that waits for its timer, as a detach does. For a store that is gone it finds nothing to do, and a wipe that fails keeps its stores, which still need it.
- Left: #1684.

### S15.P22 — 2027-01-02

#1690 was reproduced on a real instance and is fixed. Nothing was struck.

Landed as planned:

- **The door.** `openOrCreateMountIndexFile` (`lib/database/backends/sqlite/mount-index-file.ts`) is the one place that makes the file. It makes a missing one only when the main database names no store (`mountIndexClaims`), and otherwise throws `MountIndexMissingError`. The server's connection, the bootstrap and the five migrations that could make the file go through it. The thirteen other migrations that open it, and the CLI, pass `fileMustExist`. The job child, the read-only query connection and the snapshot could not make it before either.
- **The question at start-up.** The phase `mount-index-gate`, between the version guard and the daily optimize, which would have backed up an empty file.
- **The stop.** `StartupFileProblem` (`file`, `cause`, `fileName`, `folder`), the reason `file-unavailable`, a 409 from `/api/health` with `fileProblem`, and one page, `qt-file-problem-gate`, with an entry of words for each file.
- **The LLM logs.** A missing file is made again, with a warning in the log.
- **The gate.** `__tests__/unit/architecture/mount-index-file.test.ts`.

**What becomes of work saved in the empty state.** Tested: a character made there has its row in the main database and its vault in the new file. With the old file back, every earlier character is there and the new one is dropped from the lists; its row stays. The pointers of the built-in stores and of the project go back to the old stores by themselves. By reading, not tested: what was written into General, a project's store or a group's in between stays behind in the other file. The design depends on it in two ways: the page says to keep the file that is set aside, and a file that holds the vault of even one character is never called empty.

**What the readers found, and is fixed (the rework, the same day):**

- **A restore that was cut short locked the instance at the second start.** The first start made the built-in stores, and the second took them for what an earlier start had left. `restore_unfinished_v1` marks a restore from the wipe to its end. Import as New Data needed it too: an instance without characters was locked in the same way. So did a restore that ended without one vault; the mark stays after such a one.
- **One character whose vault was lost stopped an instance that was in use.** A store that no start makes by itself now means that the file was in use.
- **A failed read of the characters was taken for a sound file.** The main database is read before the file is looked into, and a failure there fails the start.
- **The desktop shell did not know the stop**, waited two minutes and gave no reason. Every 409 of `/api/health` now has `startupPhase: 'failed'` and an `errorMessage`; for this stop it names the file, the folder and the way out.
- **After an unlock the page might not appear until a reload.** The health check stopped asking at the first 503. It now asks on while the server is starting. The version guard's page had the same fault, in the same lines.
- **The way back said nothing of the files beside a database**, on the page and in the help: `-journal` in the default journal mode, which the reader of the rework showed to damage a backup copied in beside it, and `-wal` and `-shm` with `SQLITE_WAL_MODE=true`.
- **The gate could be passed** with the driver under another name, without `new`, or with options that only sometimes say `readonly`.

Departures:

- **The shape is `fileProblem`, not §5.4's `keyProblem`, and the reason is `file-unavailable`, not `key-unavailable`.** P12 adds `'key'` to `file`, `'unreadable'` to `cause`, and its words to the page.
- **"Should have one" also counts projects and groups with a store.** An instance without characters can have those.
- **"There and empty" is three cases.** No bytes or no table: always a stop when the main database names a store. Stores that a start makes by itself and no other, while characters who are not archived name vaults: a stop, since that is what an earlier start left, unless a restore has not ended. Tables and no store at all: start-up goes on.
- **Only characters count in the second case**, and not before the 4.6 cutover. A wipe leaves the built-in pointers naming stores that are gone, and until 4.6 a character could do without its vault.
- **A file that is there and cannot be opened does not stop start-up.** It is not an empty one, and what opens it next fails as before.

Left open:

- A restore that an older version cut short has no mark. The first start after it goes on and makes the built-in stores; the next one stops, and the files have to be put back by hand.
- A character whose only vault is lost, on an instance whose other stores are all built-in or official ones, is told that the file is empty.
- A person who has neither the file nor a backup of it cannot start the instance at all. Before, deleting the file was the documented last resort.
- An instance whose main database names no store, although it had some (an early 4.x with folder stores only), is still given a new file when its own is missing.
- A way to start without the file for a person who has no backup of it is row S15.P23.

The look in a browser was made by the coordinator before landing, on a copy of the scratch instance served from the row's code:

- With the file moved aside, the start stopped with 409, the page named the file and its folder, and no file was made. With the file put back and the server started again, the page left by itself and all 77 characters were listed.
- With a zero-byte file in its place, the start stopped with the cause `empty`. **The look found a fault here:** the step that encrypts a plain database (`convertDatabaseToEncrypted`) ran before the check, wrote a header into the empty file and kept a copy beside it. It now leaves a file with nothing in it as it is (`pre-encryption-backup-sweep.test.ts` holds it), and the second look found the file untouched.
- Not looked at: the page after a passphrase unlock, and the desktop shell.
- Left: #1698, #1699, #1700.

### S15.P3 — 2027-01-02

L288 was reproduced and is fixed, and so is the candidate about the workspace scope id. One part was struck: the integration case with legacy `wardrobe_items` rows passes without this row, because S11.P12's wipe clears the table. The case is kept as a regression test.

Landed as planned: `StateFact` on all 21 state keys, `applyStateFacts` (`lib/instance-settings/state-facts.ts`), the count of data changes (`data-changes.ts`), `assertBackupNotNewer` (`lib/backup/newer-version.ts`), the preview's `newerVersion`, the notice in the restore dialog, and the gate in `key-registry.test.ts`.

**The five keys §5.3 did not have.** They came with other rows, and are in its table now. `restore_unfinished_v1` is the database's, so an archive cannot write or clear it; the wipe and the restore still set and clear it themselves. The other four are the data's, with `keep`.

**The head-and-shoulders pass is owed by name (the rework, the same day).** §5.3 had its marker reopened, and the pass then looked at every character: one who was here, and was left without the text on purpose, would have cost a model call and been given one. So would a character made after Delete All Data. Decision 7 says "for characters that arrive without the text". The marker now stays done once the first pass has run, and a restore writes the ids of the characters it brings to `headshoulders_owed_v1` (`lib/characters/headshoulders-owed.ts`) before it writes the first of them, so a restart or a restore that is cut short loses none. A backup that says its own pass had run owes nobody but those still owed there, as §5.3 had it: who is without the text in such a backup was looked at already. The next start queues those on the list and takes them off. `whenNone` in the registry keeps the marker from being missing after a wipe. An instance that never ran the pass looks at everybody once, as before. A marker that cannot be read is no longer taken for one that is missing.

Departures:

- `applyStateFacts` is called by `restoreInstanceSettingRows`, in its transaction, and not beside it. It runs also when the archive holds no settings, where that function used to return at once.
- In Delete All Data it is called by `runWipe`, inside the main database's transaction, and not after the wipe. Nothing is written after a wipe that could fail with everything already gone, and a key that cannot be deleted undoes the whole of it.
- `change` is an object: for Import as New Data it carries the ids of the stores that were written, and the remap. A pointer whose store the archive does not carry, or whose row failed, stays as the instance had it. Before, a renamed Quilltap General lost its pointer and an empty store was made.
- The count is asked by the three passes whose record is the data's and that had no count of their own: the head-and-shoulders pass, the settling of file references and the re-key of roleplay templates, which deletes its map. The Commonplace pass and the repair of woken memories keep theirs, `requireCommonplaceMirrorRewrite` and `requireWokenMemoryRepair`, until P17. The wardrobe passes do not ask: their markers are the database's.
- The dialog closes the choice **Replace Existing Data** for a backup from a newer version, and says why on the preview and on the choice. The refusal comes before the one for missing parts, since accepting a loss would not help.
- The values are written as archived, as before. Each reader judges its own.

**The gate** first missed a statement held in a variable; the rework follows a local `const`. It does not see a statement that is passed in, kept on an object, or whose SQL is imported.

Three existing tests said what this row changes, where the phase named one. `restore-folded-settings.test.ts` also held that a pointer follows a store that did not arrive. `restore-rows-whole.test.ts` used keys that the registry does not name as its examples. `wipe-everything.integration.test.ts` held that Delete All Data keeps the store pointers.

Left open:

- After Delete All Data, or a replace with a backup from before 4.17, the marker of the settled file references is gone until the next start, which settles them again. Until then the Files page does not offer to clear stray files, which the help says of Delete All Data. §5.9's table runs that step after a replace; for a wipe it says `skip`, so P17 has to say `run` there or record the marker.
- The version is compared whole, as the version guard does, so a backup from a later development build is refused by an earlier one of the same release.
- Import as New Data leaves out what this version does not know and cannot say what that was.
- The CLI reads and writes raw rows of `instance_settings` with `db --write`, and nothing there asks whose fact a key is.

- Left: #1709.
