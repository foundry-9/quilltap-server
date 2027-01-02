# How Plugins Load (contract 1)

This document describes how Quilltap finds, checks, loads and unloads plugins. It follows the code in `lib/plugins/`, `lib/cli-core/plugins/` and `lib/startup/`. For the manifest itself see [PLUGIN_MANIFEST.md](PLUGIN_MANIFEST.md); for the design and the decisions behind it, [refactor-4-17-plugin-contract.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-plugin-contract.md).

## The short version

- A plugin is a folder with a `manifest.json` and a built JavaScript main file. Quilltap does not compile anything.
- Plugins come from three folders: bundled with the app, installed from npm, or linked for development.
- One module, `lib/plugins/loader.ts`, loads them all, and it is the only place a plugin module is required. Start-up, install, upgrade, uninstall, the on/off switch and `quilltap plugins link` all end in the same load. No restart is needed, with one exception: a changed file that Node cannot read twice in one process ([below](#files-node-cannot-read-again)).
- The only plugins Quilltap loads from outside the app are the ones built against plugin contract 1 (`@quilltap/plugin-sdk`). A plugin without the contract stamp is refused, and its card in Settings > Plugins says why.

## The three sources

`scanPlugins()` in `lib/plugins/manifest-loader.ts` reads exactly three folders, in this order. A plugin found in a later folder replaces one of the same name found earlier.

| Source (`PluginSource`) | Folder | What it is |
|---|---|---|
| `included` | `<app>/plugins/dist/` | The plugins bundled with Quilltap. Read-only; they ship with every release. |
| `npm` | `<data>/plugins/npm/` | Plugins installed from npm (Settings > Plugins > Browse, or the API). The installer owns this folder. |
| `linked` | `<data>/plugins/dev/` | Development plugins, placed by `quilltap plugins link`. The only folder where a symbolic link to a directory is followed; a dangling link (`ENOENT`/`ENOTDIR`) or a link to a plain file is skipped, while a link whose target cannot be read (e.g. `EACCES`) is recorded as that plugin's scan error and any already-loaded copy is kept. The same holds in every folder for an entry, or a `manifest.json`, that is there and cannot be read (`unreadable` on the scan error; an npm install is matched by its install folder, so a scoped package is kept too): the kept plugin runs the module and route handlers it already had, none of its files is read again, its exports are not disposed, and its provider stays in the local-provider list. A manifest that is gone, is not JSON or is refused is not `unreadable`, and that plugin is unloaded. Shown with a "Development" badge. |

A folder is a plugin when its name starts with `qtap-plugin-` (or is a scoped name written `@scope--qtap-plugin-...`) and it holds a `manifest.json`. An npm install keeps the package at `<npm>/<dir>/node_modules/<package name>/`; the scan finds it there. The folders `.staging` and `.previous` inside the npm folder belong to the installer, and the scan ignores them. Each scanned folder has one of three outcomes (`FolderScan`): `read`, `absent` (`ENOENT`, which creates the `npm` folder on first use and logs no warning), or `unreadable` (any other error, logged at `warn`). An unreadable folder is never treated as empty: plugins already loaded from it are carried over without being disposed, and the load result's `unreadFolders` names it.

There is no `plugins/installed/`, no `plugins/site/`, no scan of the checkout's top-level `plugins/` folder, and no `git` or `manual` source. The environment variables `SITE_PLUGINS_ENABLED` and `SITE_PLUGINS_DISABLED` (`lib/plugins/site-plugins.ts`) still filter the scan by plugin name: a plugin the filter excludes is skipped before it is registered.

## Reading and judging a manifest

`readManifestData(data, source)` decides what a manifest is:

1. **A manifest with a `contract` field** (a stamped manifest) is validated by the contract's schema (`PluginManifestSchema` from `@quilltap/plugin-sdk`) and then by `assessContract`. A failure is the plugin's load error: `CONTRACT_MISMATCH` (another contract number) or `SDK_TOO_NEW` (built against a newer SDK than the one Quilltap lends). The messages are in [PLUGIN_MANIFEST.md](PLUGIN_MANIFEST.md#the-contract-stamp).
2. **A manifest without one** was built for the retired contract 0. From any source, bundled included, it is refused with `CONTRACT_MISSING`: "built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1)."

A refused plugin is recorded as a scan error with its folder name, source and package name; it is not registered and its module is never required.

A manifest's `permissions` are a declaration, not a sandbox: nothing enforces them, and the load neither checks nor warns about them (the start-up warnings went in S1.P14, #582). `quilltap plugins validate` prints them.

## The load

`lib/plugins/loader.ts` exposes the entry points. The loader's state lives in a `processSingleton`, so every bundle copy of the module shares one load.

| Function | What it does |
|---|---|
| `initializePlugins(forceRescan?)` | Idempotent start-up entry. The first call loads; a call during a load joins it; a later call returns the current state. Returns a `PluginInitializationResult` union with `kind: 'loaded'`, `'themesOnly'` or `'failed'`. Until the instance is unlocked and this process's start-up has run its migrations the load is `themesOnly` (below), and later calls until then return it; the first call after that does the full load. After a `failed` load, calls inside `PLUGIN_CHOICES_RETRY_MS` return that failed result and the first call after the interval retries once (concurrent callers share the retry). `forceRescan` is the same as `reloadPlugins`. |
| `reloadPlugins()` | Loads again after plugins or their switches changed: rescan, re-read the saved choices, refill every capability registry, dispose what left. Returns `kind: 'loaded'`, `'themesOnly'` or `'failed'`. It queues behind any load in progress. Outside the job child the full load that completes it then re-seeds the built-in prompt templates (a system prompt plugin changes the shipped set) and calls every reload listener. Until the choices can be read, or when the read fails, the reload is theme-only: it leaves the capability registries as they are, clears "initialized", and skips the re-seed and the listeners. A load that fails also clears "initialized" and skips both, but it may have stopped part way: the plugin registry, and any capability registry filled before the failure, already hold the new scan. The next `initializePlugins()` after the retry wait loads again; nothing retries on a timer. |
| `syncRegistries()` | Fills the capability registries from the enabled plugins through the capability table, and returns the plugins whose module failed to load. |
| `loadPluginModule(plugin)` | The one `require` of a plugin's main file. |
| `loadPluginRouteHandler(plugin, handlerPath)` | The `require` of one of a plugin's API route handler files (`apiRoutes[].handler`), for `/api/plugin-routes/[...path]`. Same lending and the same cache rules as the main file (below). |
| `setPluginReloadListener(key, fn)` | Be told after every reload. One listener per key. |
| `getPluginCapabilityErrors()` | What is wrong with a loaded plugin, by plugin name, for its card: an error a registry recorded (a tool whose name is reserved for a built-in, or a list of tools that did not come within 30 seconds), or `PLUGIN_RESTART_NOTICE` ([below](#files-node-cannot-read-again)). |
| `isPluginSystemInitialized()`, `getPluginSystemState()`, `resetPluginSystem()` | State access; the reset is for tests. `isPluginSystemInitialized()` is true only after a full load, never after a theme-only one, so a caller that loads when it is false gets the full load once the instance is unlocked and migrated. |

### Until the saved choices can be read

The saved on/off choices are read only from an unlocked, migrated database. `canReadStoredPluginEnablement()` in `enablement.ts` is false while the instance is locked (a passphrase-protected instance has no database key until the passphrase is given) and while this process's start-up has not run its database migrations (`startupState.areStartupMigrationsPending()`: set by start-up's `boot-progress` phase, every time `runServerStartup()` runs, and cleared by its `mark-migrations-settled` phase, just before the plugin update check and the plugin load). After an unlock, start-up runs again from the top while the server already answers requests, so the flag covers the window between the unlock and the end of the migrations. A start-up that stops before then (the version guard, an instance lock conflict, or an error thrown before the migrations finish; failed migrations stop the process) leaves it set. A process that never runs start-up (the job child, the CLI's core, tests) never sets it.

While it is false, a load (`performThemeOnlyLoad`) fills the theme registry and nothing else: no scan, no install recovery, no host services, no plugin module, no route handler, no capability registry, no file storage. The theme routes (`/api/themes/assets`, `/api/themes/fonts`, `/api/v1/themes`) and `POST /api/v1/system/plugins?action=initialize` are the callers reachable then; every other caller is behind the request middleware's readiness gate (423 while locked; otherwise it waits for start-up) or runs only after start-up. The loader records each load's kind (`full` or `themes`); a full load queued just before the choices became unreadable runs as a theme-only one. The first `initializePlugins()` once they can be read (the calls in start-up's `plugin-updates` and `initialize-plugins` phases, or a route's if it comes first) queues the full load behind the theme-only one, and concurrent callers join it. A plugin saved as off is therefore never evaluated.

A full load reads the choices with `pluginConfigs.findEnablementChoicesOrThrow()`. When that read fails, the load answers `kind: 'themesOnly'` with a `system` error in `errors`, leaves the capability registries as they were and the loader uninitialized, and the next `initializePlugins()` tries again once `PLUGIN_CHOICES_RETRY_MS` (five seconds) has passed; a call inside the interval gets the theme-only state without scanning or reading. The local-provider names read during that scan (merged with any carried-over plugins) are still recorded on the plugin registry before the choices read, so `isLocalProvider()` remains accurate even after a load that fails there. When a load throws unexpectedly (including a theme-only load whose theme registry throws), it answers `kind: 'failed'`, leaves the loader uninitialized, and retries on `initializePlugins()` under the same `PLUGIN_CHOICES_RETRY_MS` interval (concurrent callers after the interval share one new load).

Every load result is a discriminated union on `kind`: `'loaded'` (carrying `unreadFolders`), `'themesOnly'`, or `'failed'`. A reload's tail (the prompt re-seed and the reload listeners, which tell the job child) belongs to the full load that completes the reload: `reloadPlugins()` records it as owed from its own load's number, and the first full load with that number or a later one runs it, once, inside the load, whichever call brought it about. A load queued before the reload never runs it. A listener must not itself wait on a plugin reload. The switch route answers `202` `{ pending: true, message }` whenever its reload is not `loaded` (`themesOnly` or `failed`), and the installer treats any reload that is not `loaded` (or whose `unreadFolders` includes `'npm'`) as a failed check and keeps the previous version.

An instance locked after start-up (auto-lock, or the Lock button) keeps its full load: `initializePlugins()` returns it, and the unlock does not re-run start-up. First-run setup (`needs-setup`) does not stop start-up: it runs its migrations (on a new, unencrypted database), clears the flag and loads in full; a new database has no saved choices, so every plugin is on its manifest default.

One full load (`performLoad`) runs these steps:

1. **Host services.** `provideHostServicesToPlugins()` (`lib/plugins/host-services.ts`) hands plugins the logger that writes into Quilltap's log, the app version, the reserved-tool-name check, and the guarded fetch. It runs first because a plugin creates its logger when its module loads.
2. **Recover interrupted installs** (`recoverInterruptedPluginInstalls`, below).
3. **Scan** the three folders. Each folder is reported as `read`, `absent` or `unreadable` (`FolderScan`). For an unreadable folder, plugins already loaded from it (unless their own path is gone) and its scan errors are carried over without disposing their exports, a system warning is recorded, and `unreadFolders` names the folder. Scan errors become load errors.
4. **Prune the module cache** of plugins that are gone, and drop every `linked` plugin's route handlers.
5. **Apply the saved on/off choices** (`lib/plugins/enablement.ts`). A manifest's `enabledByDefault` is only the default; the switch in Settings > Plugins overrides it and is stored in `plugin_configs.enabled`.
6. **Fill the plugin registry** (`pluginRegistry.initialize`), including the scan errors.
7. **Fill the capability registries** (`syncRegistries`).
8. **The theme registry** (`initializeThemeRegistry`). The host reads themes only from `.qtap-theme` bundles; the contract has no `THEME` capability, so a manifest that declares one fails the schema.
9. **File storage** is initialized, and the load is marked done.

### The capability table

`CAPABILITY_ROWS` in `loader.ts` is the one table of registries, in load order. `API_ROUTES` has no module export: `registerPluginRoutes()` registers each enabled plugin's `apiRoutes` before the rows run.

| Registry | Capabilities | Module export |
|---|---|---|
| Provider registry (`provider-registry.ts`) | `LLM_PROVIDER`, `EMBEDDING_PROVIDER`, `IMAGE_PROVIDER` | `plugin` |
| Tool registry (`tool-registry.ts`) | `TOOL_PROVIDER` | `plugin` |
| Search provider registry (`search-provider-registry.ts`) | `SEARCH_PROVIDER` | `plugin` |
| Moderation provider registry (`moderation-provider-registry.ts`) | `MODERATION_PROVIDER` | `moderationPlugin` |
| System prompt registry (`system-prompt-registry.ts`) | `SYSTEM_PROMPT` | `plugin` |

For each row, the loader collects the enabled plugins that declare any of the row's capabilities, requires each module once, and checks the export with `checkExportShape` for every capability the plugin declares in that row. A module that fails its shape check becomes a load error for that plugin and is left out of every registry. For the provider row, `providerView` strips a part (`text`, `image`, `embedding`) whose capability the manifest does not declare, with a warning. **Every registry is initialized on every load, an empty list included**, so a plugin that was switched off or removed leaves its registry.

### Modules, the cache and `dispose`

- Modules are cached by plugin path and version (`moduleCacheKey`). A reload after an on/off switch reuses the loaded module; an upgrade, which changes the version, loads the new one. A `linked` plugin is never cached, because its author rebuilds it under the same version. An `npm` or `linked` module is read afresh from disk, with every file of the plugin's folder it requires (`pluginDir`, below; #951), except the files [Node cannot read again](#files-node-cannot-read-again); a bundled one goes through Node's own cache.
- API route handler files are required on a route's first request, through `loadPluginRouteHandler` and `loadPluginModuleFile` like the main file, and cached by plugin path, version and file. An upgrade is served its new handler; a load forgets the handlers of a plugin that is gone, and every `linked` plugin's, so after a rebuild and `quilltap plugins link` the next request reads the handler afresh (#581). A handler shares the inner modules the plugin's main module has loaded, so loading it does not drop the plugin's folder from Node's cache. The exception is the first load of any file of that plugin version (a plugin with routes and no other capability); the loader tracks this in `state.clearedFolders`, where a `linked` plugin's entry lasts only until the next load. When a main file loads after a handler of the same version, the handler is forgotten and loads again on its next request.
- `loader.ts` keeps the set of capability exports each registry now holds. After a load, every export that was held before and is not held now (switched off, uninstalled, or replaced by an upgrade) has its optional `dispose()` called, with a five-second limit. A failure or a timeout is logged and does not hold the load.

### Listeners and the background-job child

Background jobs run in a forked child process with its own copy of the registries. After every `reloadPlugins()` in the server process, the listener registered by `lib/startup/plugin-initialization.ts` sends `{ type: 'plugins-changed' }` to the child (`sendToChild`), and the child (`lib/background-jobs/child/child-entry.ts`) calls `reloadPlugins()` itself, behind a readiness gate so jobs wait for it. The child never runs install recovery; the parent owns the plugin folders. A child forked later loads the current plugins at its start, and if that load failed, subsequent LLM or embedding jobs retry through `ensurePluginsLoaded()` (`lib/plugins/ensure-loaded.ts`) once `PLUGIN_CHOICES_RETRY_MS` has elapsed.

## Lending modules to a plugin

A plugin is its own bundle (its API route handler files included). Quilltap lends it four things, and always its own copy, resolved before the plugin's own `node_modules`: `@quilltap/plugin-sdk`, `@quilltap/plugin-sdk/runtime`, `@quilltap/plugin-sdk/openai-compatible`, and `zod` (with every `zod/...` subpath). The list is `HOST_LENT_MODULES` in `lib/cli-core/plugins/load-module.ts`, and a test holds it equal to the contract's `HOST_PROVIDED_MODULES`.

`loadPluginModuleFile(modulePath, { fresh, pluginDir })` is the one place that patches Node's `Module._resolveFilename`. While the plugin's main file and everything it requires load:

- a request for one of the three SDK entries resolves to the host's copy of the SDK, `plugins/dist/_sdk/{index,runtime,openai-compatible}.js` (built by `scripts/build-plugin-sdk-host-copy.mjs`; 4.17 lends `@quilltap/plugin-sdk` 1.1.0, 4.18 lends 1.2.0, 5.0.0 lends 1.2.1, 5.0.1 lends 1.2.2, 5.1 lends 1.2.3). Every plugin gets this copy whatever SDK version it was built against, so a plugin built against 1.0.0 runs on the lent runtime: it gains the later minors' additions (an `OpenAICompatibleProvider` chat error carries its contract code, `defineSearchProvider` passes the base URL on, and from 1.2.0 `OpenAICompatibleProvider`'s missing-key error carries `AUTH` and the call-budget table has a `moderation` kind) and loses nothing, since a minor version only adds;
- a request for `zod` or `zod/...` resolves to the app's own `zod`;
- every other request resolves as Node would resolve it for the plugin, so whatever the plugin bundled or ships in its own `node_modules` is used;
- when the plugin's `main` names `index.js` and a sibling `index.ts` exists (bundled plugins keep their sources beside the bundle), the named JavaScript file is what runs, even under `tsx` in development.

The main file is required by its real path. Node remembers where a link led for the life of the process, so a development link pointed at another folder would otherwise go on loading the first one (#1074).

The original resolver is restored when the require returns or throws. `openai` is not lent; `@quilltap/plugin-sdk/openai-compatible` resolves it from the app, and a plugin that imports it directly must bundle it. The module lives under `lib/cli-core/` because the CLI's plugin kit bundles the same code, so `quilltap plugins validate` loads a plugin exactly as the host does.

With `fresh`, the main file is dropped from Node's require cache first. With `pluginDir` as well, so is every module cached from inside the plugin's folder (by its link path or its real path), along with Node's remembered lookups for those files (`Module._pathCache`). Kept are the lent modules, modules reached through a link that leads out of the folder, and native addons (`.node`), which cannot always be loaded twice.

### Files Node cannot read again

Some of a plugin's files Node keeps for the life of the process, whatever is dropped from the require cache (#1074):

- ES modules, and every file of the plugin one of them loaded by relative path: CommonJS and JSON files, and what those CommonJS files required in turn;
- native addons;
- the fields of a `package.json` that Node resolves by (`main`, `exports`, `imports`, `type`). The `main` of the plugin's own `package.json` does not count, because the main file is required by path.

After each fresh load of a main file or a route handler, `loadFresh` in `loader.ts` calls `checkHeldFiles` (`load-module.ts`), which compares a fingerprint of each such file with the first version this process loaded. When one differs, the plugin is running on the old version: the loader logs a warning with the file names and puts `PLUGIN_RESTART_NOTICE` on the plugin's card, or at the end of its load error when the load failed. The notice alone is not a load error, so an upgrade that draws it is kept. It goes after a restart, or at a later load that finds the files as they were first loaded. A plugin built as one CommonJS bundle, with no native addon, meets this only when those `package.json` fields change.

## Installing, upgrading, removing

`installPlugin(packageName, { version? })` in `lib/plugins/installer.ts` is a staged install, and an upgrade is the same call with an explicit version (the Upgrades view and `quilltap plugins upgrade` both post `?action=install` with the version; there is no separate upgrader). A working copy is never removed until its replacement has loaded.

1. **Choose a version.** Without a requested version, `chooseInstallableVersion` (`lib/plugins/published-versions.ts`) picks the newest published version whose `package.json` `quilltap` stamp passes `assessContract`. The stamps are read from the registry's packument (`getPublishedVersions` in `lib/plugins/registry-client.ts`); nothing is downloaded yet. The candidates are the stable versions up to the `latest` tag, `latest` itself (even a prerelease), and the installed version; when the installed version is a prerelease, every version above it counts too, stable or prerelease. Versions are ordered by semver precedence (`compareVersions` in `lib/utils/semver.ts`: a prerelease below its release, build metadata ignored), so the packument's order never decides. If no version passes, the newest refusal is the error ("Rebuild it..." or "Update Quilltap."). The choice is then held against the installed version (`judgeAgainstInstalled`): older is refused with `code: 'WOULD_DOWNGRADE'` (the route's `409`), equal is answered `unchanged` (the route's `200`), and neither downloads anything (#576). A requested version is installed exactly, an older one included. The update check (`judgeUpdate` in `version-checker.ts`) uses the same choice with only versions above the installed one.
2. **Download** the tarball and check it against the registry's integrity value for that version (`installPackageFromRegistry`: the bytes must match one of `dist.integrity`'s entries of its strongest algorithm, sha512 / sha384 / sha256, or, when `integrity` is absent or holds none of those, `dist.shasum` (sha1)). A mismatch, or no value that can be checked, is refused before anything is extracted, and staging is discarded. Then extract into a staging folder created by `createStagedSwap` (`lib/files/staged-swap.ts`, under `<npm>/.staging/<dir>-<random>/`).
3. **Check the staged package.** The package name matches, `manifest.json` parses, an unstamped manifest is refused with `CONTRACT_MISSING`, a stamped one must pass the schema and `assessContract`, and the main file exists. Any failure discards staging and leaves the installed copy alone.
4. **Swap.** `createStagedSwap.swapIn` moves the working copy to `<npm>/.previous/<dir>/` and renames the staged one into place.
5. **Reload** (`reloadPlugins()`, which also tells the job child). If the reload reports a load error for this plugin, loaded no plugin at all (`themesOnly`: the saved choices could not be read), failed (`kind: 'failed'`), or could not read the installed-plugins folder (`unreadFolders` includes `'npm'`), the new version was not checked, so `swap.rollBack()` puts the previous copy back (a first install is removed), the plugins reload again, and the error is "Kept version X: ...".
6. **Clean up** with `swap.commit()` (removing `.previous`), and record the install in `registry.json` through `defineJsonStore` (a damaged file is set aside and recording the install never fails an install that succeeded).

Installs and uninstalls run one at a time, through one lock (`serializeInstall`): an uninstall started during an install waits for it (#608). `createStagedSwap` marks the target folder in flight and takes an exclusive lock at `<npm>/.locks/<dir>.lock` from the moment `stage` creates the staging folder, releasing both on `commit`, `rollBack`, `discard`, or failure — so a plugin reload running during a download never deletes its staging folder, and a second process cannot step on it (`StagedSwapBusyError` ends the install with `success: false`). `recoverInterruptedPluginInstalls()` delegates to `createStagedSwap.recoverInterrupted()` at the start of every full plugin load: a leftover `.previous/<dir>` is the copy that was working before an interrupted swap, so it is restored over whatever is at `<dir>`, and leftover staging folders are deleted. Recovery takes each folder's mark and lock itself before touching it. A folder in flight in this process is left to its own swap, and one held by another live process's lock is skipped (`skippedHeld`) and retried on the next full load.

Startup checks for newer versions and notifies, and never installs by itself. `lib/plugins/version-checker.ts` judges each published version by its stamp: Settings > Plugins > Upgrades offers a version only when its stamp passes, shows newer versions that need a newer Quilltap as "Needs a newer Quilltap", and shows versions built for an older contract (or whose `package.json` has no stamp) without offering or counting them; a plugin npm could not be asked about is reported as failed (`failed` in the answer), never as up to date. `quilltap plugins check` reads the same check (`GET /api/v1/plugins?action=check-upgrades`) and `quilltap plugins upgrade` installs what it offers through the same staged install (`POST ?action=install` with the version); `quilltap plugins ls` reads the plugin list, whose `loadErrors` name a switched-on plugin the last load could not take (`getPluginLoadFailures()`).

## The plugin registry and what Settings shows

`pluginRegistry` (`lib/plugins/registry.ts`) holds the scanned plugins, the scan errors, and an index by capability. `exportState()` is what `GET /api/v1/plugins` and the system endpoint return, including `errors`: one entry per refused plugin with its name, source, package name and message. Settings > Plugins (`web/src/app/surfaces/settings-providers/plugins/plugins-card.ts`, with the cards in `installed-plugins.ts`) draws a card for each loaded plugin and, for each entry in `errors`, a separate "Not loaded" card showing the reason and, for an npm or linked plugin, an Uninstall button. A registry's refusal of a loaded plugin (a tool named like a built-in) and the restart notice appear on that plugin's own card through `getPluginCapabilityErrors()`.

## Startup order

1. Start-up (the phase table in `lib/startup/phases/server.ts`, run by `server/main.ts` through `runServerStartup()`) runs migrations first. The `plugin-updates` phase starts the background update check for npm-installed plugins (it waits for the plugin load and does not hold startup). `initialize-plugins` calls `initializePlugins()` from `lib/startup/plugin-initialization.ts`, a thin door onto `loader.ts` that also registers the job-child listener. `file-storage` and the rest follow.
2. The page's `StartupNotices` (`web/src/app/startup/startup-notices.service.ts`, over `lib/ui/startup/plugin-initializer.ts`) calls `POST /api/v1/system/plugins?action=initialize` once per session. It is idempotent and exists so the first page load never races an unfinished start-up (until the instance is unlocked and migrated, it gets the theme-only load, like the theme requests).
3. `GET /api/v1/system/plugins?action=state` reports the state without triggering a load. `POST /api/v1/plugins?action=reload` rescans and reloads everything; `quilltap plugins link` calls it.
4. `lib/llm/plugin-factory.ts` (`createLLMProvider`), `lib/embedding/embedding-service.ts` (`generateApiEmbedding`, `generateBuiltinEmbedding`), `lib/image-gen/image-attempt.ts` (`makeLoggedImageAttempt`), `lib/tools/handlers/image-generation-handler.ts`, `server/routes/v1/images/route.ts`, `lib/plugins/provider-door.ts` (`listImageModels`, `listEmbeddingModels`, `probeChatConnection`, `probeImage`), `lib/services/dangerous-content/gatekeeper.service.ts` (`selectModerationProvider`), `lib/tools/handlers/web-search-handler.ts` (`resolveSearchProvider`, `listWebSearchProviders`), `server/routes/v1/api-keys/[id]/route.ts` (`testProviderApiKey`), `lib/llm/local-reachability.ts` (`refreshLocalReachability`), `server/routes/v1/models/route.ts` (`resolveModelServer`) and `lib/profiles/routes/profile-route-factory.ts` (`runChecks`, for `servedProvider`) call `ensurePluginsLoaded()` (`lib/plugins/ensure-loaded.ts`), which checks `isPluginSystemInitialized()` and lazily calls `initializePlugins()` before using a provider, waiting at most 60 seconds for it (and logging a failed load at `warn` at most once per `PLUGIN_CHOICES_RETRY_MS`). `__tests__/unit/lib/plugins/ensure-loaded-callers.test.ts` holds every file under `lib/` and `server/` that creates a provider or calls `validateApiKey` on the provider or search-provider registries to calling `ensurePluginsLoaded()`. A few services (`character-optimizer`, `character-wizard`, `ai-import`, `external-prompt-generator`) still call `initializePlugins()` themselves.
5. The background-job child calls `initializePlugins()` at its start and `reloadPlugins()` on `plugins-changed`.

## Using the registries

Callers go through the registries, never a plugin module: `createLLMProvider`, `createImageProvider`, `getProviderMetadata`, `getConfigRequirements`, `getProvidersByCapability` and the rest from `lib/plugins/provider-registry.ts`; `toolRegistry`, `searchProviderRegistry`, `moderationProviderRegistry` and `systemPromptRegistry` for the others. A provider with `requiresApiKey: false` is called with `''` as its key.

## Errors, in the order a plugin meets them

| Where | Failure | What the user sees |
|---|---|---|
| Scan | The plugin's own folder cannot be read (for example `EACCES`) | "Not loaded" card with the reason; the rest of the folder still loads |
| Scan | Invalid JSON, a failed schema check, an unknown top-level key | "Not loaded" card with the reason |
| Scan | `CONTRACT_MISSING`, `CONTRACT_MISMATCH`, `SDK_TOO_NEW` | "Not loaded" card with the `assessContract` message |
| Module load | The require throws | The plugin's load error |
| Export read | Reading the plugin's exported object or `metadata` throws | The plugin's load error; the other plugins still load |
| Capability check | A declared capability's export or part is missing | The plugin's load error (`checkExportShape` message) |
| Registry | A tool named like a built-in tool | An error on the plugin's card |
| Fresh load | A changed file that Node cannot read again | `PLUGIN_RESTART_NOTICE` on the plugin's card, or at the end of its load error |
| Install | A scan, module load or capability check failure for the staged copy | The install fails and the installed copy is kept |

Errors are also logged under the contexts `plugin-loader`, `PluginInstaller...` and `PluginEnablement`. Logs are in the instance's `logs/combined.log`.

## Testing

- Unit tests are under `__tests__/unit/lib/plugins/` and `__tests__/unit/plugins/` (for example `lent-modules.test.ts`, `installer-staged.test.ts`, `loader-contract.test.ts`, `manifest-loader-dev-folder.test.ts`, `version-checker.test.ts`).
- A plugin author tests with `node --test` against the built bundle using `@quilltap/plugin-sdk/testing` (`createTestHost`, `checkExportShape`, `loadManifest`), then runs `quilltap plugins validate`.

## Moving a plugin from @quilltap/plugin-types / plugin-utils to contract 1

| Was | Now |
|---|---|
| `@quilltap/plugin-types` (types) and `@quilltap/plugin-utils` (helpers) | `@quilltap/plugin-sdk` as a devDependency; import from `@quilltap/plugin-sdk` and `@quilltap/plugin-sdk/runtime` |
| Bundle your own copy, or mark the packages external and hope | Mark `HOST_PROVIDED_MODULES` (and Node built-ins) external; Quilltap lends them. `zod` is lent, so input validation can use it |
| React lent by the host | Not lent. Contract 1 has no React surface; bundle anything else you import |
| `compatibility.quilltapVersion` | Delete it; the build stamps `contract` and `sdkVersion` (`stampManifest`, `stampPackageJson`) |
| A tool's `validateInput(input)` | `validateInput(input, toolName)` |
| `renderIcon`, `colors` | `icon` (`PluginIconData`) |
| Legacy tool methods (`getToolDefinition`, `execute`, `getMultipleToolDefinitions`) | `getToolDefinitions` + `executeByName` |
| Undeclared tool effects | `getToolEffects` for every tool |
| A flat `TextProviderPlugin` (`createProvider`, `createImageProvider`, `createEmbeddingProvider`, `toolFormat`, ...) | `ProviderPlugin` with `text`, `image` and `embedding` parts (`defineProvider` builds one) |
| `PluginError`, `ApiKeyError`, `RateLimitError`, ... | `pluginError(code, message)` with `PLUGIN_ERROR_CODES` |
| Copying into `plugins/installed` or `plugins/site` | `quilltap plugins link <dir>` |
| Hand-rolled tests | `node --test` with `@quilltap/plugin-sdk/testing`, then `quilltap plugins validate` |

## See also

- [PLUGIN_MANIFEST.md](PLUGIN_MANIFEST.md): the manifest reference
- [PROVIDER_PLUGIN_DEVELOPMENT.md](PROVIDER_PLUGIN_DEVELOPMENT.md), [TOOL_PLUGIN_DEVELOPMENT.md](TOOL_PLUGIN_DEVELOPMENT.md), [SEARCH_PLUGIN_DEVELOPMENT.md](SEARCH_PLUGIN_DEVELOPMENT.md), [SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md](SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md)
- [packages/plugin-sdk/README.md](../../packages/plugin-sdk/README.md)
- [lib/plugins/README.md](../../lib/plugins/README.md): the module map
- [features/complete/refactor-4-17-plugin-contract.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-plugin-contract.md)
