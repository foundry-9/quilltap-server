# Quilltap Changelog

## Recent Changes

### 4.17-dev

#### `defineProvider`; llama.cpp and Ollama moved (S2.P8)

- `@quilltap/plugin-sdk/runtime` gains `defineProvider`, the provider kit. A provider gives its identity, a factory for its text provider, its tool format (`openai`, `anthropic` or `google`) and its text markup (`xml` or `tool-use`); the kit fills in `validateApiKey` (false when the provider throws), `text.createProvider`, `text.getAvailableModels` (the provider's list plus any static IDs, or the static IDs when listing fails) and the five tool hooks. Any of them can be given instead. `callSignal` takes an optional shorter budget, as `callBudgetMs` does.
- llama.cpp and Ollama are on contract 1 and built with `defineProvider`. Their manifests declare `providerConfig.runsLocally: true` and drop `compatibility`, `typescript`, `frontend`, `styling` and `colors`; their `types.ts` re-export files are gone. llama.cpp keeps its own key check, which reports why a server cannot be reached instead of answering "invalid".
- Call budgets: Ollama's key checks, model lists and `/api/show` lookups take the table's 15 s (the same as before), and llama.cpp's embeddings the table's 120 s (the same). llama.cpp keeps its 10 s limit on metadata lookups, passed as the shorter budget, and its 30 s limit on model-management commands, which have no kind in the table.
- Behaviour change: an Ollama embedding request now gives up after two minutes instead of five, as llama.cpp's already did. A failed embedding task is retried by the task queue.
- Tests: `provider-tool-hooks-parity.test.ts` (each provider's tool hooks against outputs recorded from the hand-written hooks before the move), `define-provider.test.ts`, `provider-boilerplate-guard.test.ts` (a moved provider writes none of the members the kit derives) and `local-provider-call-budgets.test.ts`.

#### `safeFetch` host service; curl and MCP moved (S2.P7)

- The plugin contract gains a fourth host service, `safeFetch` (key `__quilltap_safe_fetch`), with the `HostFetch`, `HostFetchOptions`, `HostFetchResponse` and `HostFetchErrorCode` types. `lib/plugins/host-services.ts` provides it as an adapter over `lib/net/safe-fetch.ts`. It never allows private addresses, always sends `Accept-Encoding: identity`, and rejects with an `Error` carrying the failure's code. `@quilltap/plugin-sdk/runtime` gains `hostFetch`, which rejects with `HOST_SERVICE_MISSING` outside a host; `createTestHost` takes a `safeFetch`.
- `safeFetch` gains four options: `redirect: 'manual'` (return a 3xx unfollowed), `allowUrl` (asked before every hop; a string refuses with the new code `REFUSED`), `overflow: 'truncate'` (return the bytes read up to `maxBytes`, with `truncated: true`) and `schemes`. It also takes a byte body, sends `Content-Length` with a body, and honors a signal that was aborted before the call.
- curl is on contract 1 and sends every request through `hostFetch`, with its allowlist as `allowUrl`. Its own address classifier, DNS lookup, pinned transport (`pinned-fetch.ts`), redirect loop and capped reader are gone. Its output and error texts are unchanged, except that a URL off the allowlist is now reported as off the allowlist even when it is also a private address (the allowlist is asked first), and curl now asks servers for an uncompressed body.
- MCP is on contract 1. A server tool named like one of Quilltap's own tools is now offered as `<server>_<tool>`, checked through the host's `isReservedToolName`, instead of being refused by the host. Before, MCP renamed only around the 22 names in plugin-utils' list. A tool whose prefixed name is reserved too is left out. The plugin's `dispose()` closes every server connection when the plugin is turned off, upgraded or uninstalled.
- Tests: `host-fetch.test.ts`, `curl-host-fetch.test.ts`, `mcp-plugin-contract.test.ts`, `plugin-address-check-guard.test.ts` (no plugin source imports `dns` or `net`; NanoGPT's and Z.AI's image downloads are allowed until Phase 9), and the new `safeFetch` options in `safe-fetch.test.ts`.

#### Lent plugin runtime; first batch of bundled plugins moved (S2.P6)

- Default System Prompts, Built-in Embeddings, Brave Web Search and Serper Web Search now build against `@quilltap/plugin-sdk` (contract 1). Their manifests carry `contract` and `sdkVersion`, they load through the contract-1 path, and the three that call the SDK at run time get it from the host's copy in `plugins/dist/_sdk/`. Built-in Embeddings imports only SDK types, because the host also imports it directly. Its export is now a contract-1 provider with an `embedding` part, and its `types.ts` re-export file is gone.
- The plugin build has a contract-1 mode. A plugin's mode is read from its imports; a plugin that imports both the SDK and the old packages fails the build. In contract-1 mode the SDK entries and `zod` stay external and the manifest is stamped with `stampManifest`. `plugins/tsconfig.json` maps the three SDK entries to their source.
- `@quilltap/plugin-sdk/runtime` gains the call-budget table (`CALL_BUDGETS_MS`, `callBudgetMs`, `callSignal`, `sdkCallOptions`): 15 s for key checks and model lists, 120 s for embeddings, 300 s for images, 30 s for searches and 60 s for image downloads, with no SDK retries. It also gains the search skeleton, `defineSearchProvider` and `formatSearchResults`. Brave and Serper are built on it.
- Behaviour change: a Brave result whose date does not parse now shows the date as written ("Published: 2 days ago"); before, the label was dropped. Serper already did this.
- Behaviour change: a web search now gives up after 30 seconds instead of five minutes, and a Brave or Serper key test after 15 seconds.
- `next.config.js` traces `openai`'s CommonJS files and `package.json` files into the standalone build, because the lent `/openai-compatible` entry requires it and no host code imports it.
- Tests: `search-provider-skeleton.test.ts`, `plugin-call-budget-table.test.ts`, `bundled-plugin-sdk-imports.test.ts`, contract-1 cases in `plugin-build.test.ts`, and a moved-plugin rule in `plugin-call-budgets-guard.test.ts`.

#### Reserved tool names and error codes (S1.P6)

- Behaviour change: a plugin tool named after one of Quilltap's own tools (any built-in tool, or a former name of a renamed one) is now refused. The tool registry drops it when it reads the plugin's tool definitions, so it is never offered or run, and the plugin's card in Settings > Plugins shows which tools were refused. The plugin's other tools are unaffected. Before, such a tool was sent beside the built-in one under the same name. No bundled or published tool plugin is affected; an MCP server tool with a reserved name that the MCP connector does not already rename is now refused.
- New `lib/constants/reserved-tool-names.ts` (`RESERVED_TOOL_NAMES`, `isReservedToolName`), held equal to the built-in tools plus the former names by a test. `GET /api/v1/tools` reads plugin tools through the same registry door, and `GET /api/v1/plugins` gives each plugin a `registryErrors` list.
- New host service `isReservedToolName` (key `__quilltap_is_reserved_tool_name`), exposed as `isReservedToolName` in `@quilltap/plugin-sdk/runtime`; `createTestHost` takes `reservedToolNames`. Under an older host the runtime check answers `false`.
- The fallback engine classifies a failure by its plugin error code (`AUTH`, `RATE_LIMIT`, `MODEL_NOT_FOUND`, `NETWORK`, set with `pluginError`) after the refusal check and before the message patterns. An error with no code is classified as before.
- Removed `APIKeyError`, `RateLimitError`, `NetworkError`, `ModelNotFoundError` and `InvalidRequestError` from `lib/llm/errors.ts`; nothing constructed them. The refusal check takes `MODERATION_REJECTED` from the contract's `PLUGIN_ERROR_CODES`.

#### The plugin SDK in the tree; the host on the contract (S1.P5)

- New package `packages/plugin-sdk/` (`@quilltap/plugin-sdk` 1.0.0, not yet published) with four entries: the contract (`.`), `/runtime`, `/openai-compatible` and `/testing`. The contract holds the plugin interfaces, the manifest schema with its inferred `PluginManifest` type, `CONTRACT_VERSION` (1), `SDK_VERSION`, `stampManifest`, `stampPackageJson`, `assessContract`, `HOST_PROVIDED_MODULES`, `CAPABILITY_EXPORTS`, `checkExportShape`, `PLUGIN_ERROR_CODES` and the host services. Contract 1 drops theme, roleplay-template and scoring plugins, the error classes, `renderIcon`, `colors`, `defaultBaseUrl`, the three legacy tool methods, 14 unused manifest capabilities and the unused manifest fields (`compatibility`, `typescript`, `sandboxed`, `requiresRestart` and the rest); it adds `contract`, `sdkVersion` and `providerConfig.runsLocally`. A tool's `validateInput` is called with the tool's name, and every capability export may define `dispose()`.
- Provider plugins are reshaped into `text`, `image` and `embedding` parts (`ProviderPlugin`). The provider registry and its readers (the providers, models and image-profile routes, provider validation, model management, the tool builder, the tool executor, turn tools and the Almanack) read the parts; a provider's `chat`, `imageGeneration` and `embeddings` capabilities are derived from which parts it has, and `GET /api/v1/providers` keeps its shape.
- The host imports the contract and nothing else of the SDK: `lib/plugins/interfaces/` is deleted, the host's importers of `@quilltap/plugin-types` and of the deleted interfaces now import `@quilltap/plugin-sdk`, `DeclaredToolCallEffect` is an alias of the contract's `ToolCallEffect`, and an ESLint rule forbids SDK subpaths and both old packages in `lib/`, `app/`, `components/`, `proxy.ts` and `instrumentation.ts`. `tsconfig.json` and both Jest configs map the SDK to its source.
- `lib/schemas/plugin-manifest.ts` re-exports the contract's schema, and `public/schemas/plugin-manifest.schema.json` is generated from it.
- Plugins without a `contract` stamp (every bundled plugin until it moves) load through `lib/plugins/legacy-contract.ts`: a frozen copy of the old schema, the `compatibility` check, and adapters to the contract-1 manifest and provider shapes. Stamped plugins are checked with `assessContract` and `checkExportShape`. Both load side by side.
- The host's copy of the SDK is a committed build at `plugins/dist/_sdk/` (`scripts/build-plugin-sdk-host-copy.mjs`, `npm run build:plugin-sdk-host-copy`; `--check` runs in `npm run lint`). The SDK's three run-time entries and `zod` are now lent to every plugin before its own resolution; React is still lent to contract-0 plugins as a fallback.
- The tool registry and `GET /api/v1/tools` no longer read `getToolDefinition`, `execute` or `getMultipleToolDefinitions`, and the tool registry's `hasIcon` reads `icon`.
- #479 and #480 are fixed in source: the manifest type is inferred from the schema, and a module exporting only `scoringPlugin` satisfies no capability. They are published with the SDK in a later phase.
- Removed from the startup load: the "Plugin not built" check (a missing bundle is reported by the module load) and the "runs without sandboxing" warning (contract 1 has no `sandboxed`).
- Tests: `sdk-surface.test.ts` (with snapshot), `sdk-version-major.test.ts`, `sdk-entries-guard.test.ts`, `sdk-host-services-contract.test.ts`, `sdk-manifest-contract.test.ts`, `sdk-import-rule.test.ts`, `legacy-contract.test.ts`, `loader-contract.test.ts` and `load-module-sdk-lending.test.ts`.

#### Default Aesthetics help: length and content guidance

- `help/image-aesthetics.md` explains the two ways an aesthetic reaches the image model: rewritten by the prompt-writing model for story backgrounds and `generate_image` pictures (about 4,000 characters used), or prepended word for word as "Art direction" for avatars, wardrobe item pictures and Atlas/Inventory item pictures (first 600 characters used, cut mid-word). The page used to give 4,000 characters as the only limit.
- New sections on how long to make an aesthetic (about 250 to 500 characters) and what to write in one (medium first, then era, palette and light; descriptive phrases, not requests; people and clothing in the character aesthetic), with an example. Troubleshooting lists both limits and covers avatars and item pictures missing part of the style.

#### One provider badge (S5.P4)

- Provider badges are drawn by one component, `components/providers/ProviderIcon.tsx` (moved from `components/image-profiles/`): `ProviderIcon` draws the plugin's icon, or the plugin's abbreviation on a neutral `qt-badge-secondary` tile when it has none; `ProviderBadge` is the pill with the icon and the plugin's display name. Both take a provider name and read the provider list (`useProviders`). The icon is an image named with the display name, or hidden when the name is written beside it.
- Visible change: the image and embedding profile lists in Settings show the provider's icon and display name on a neutral badge. Image profiles used a host table of colours and labels; embedding profiles showed the raw provider name in one of five coloured classes. The By-provider cards in Settings > Providers show the provider's icon beside the name. The image profile picker shows the plugin's icon instead of a coloured letter circle. Provider icons under chat avatars and on character cards lose their per-provider tint and take the surrounding text colour. A provider no plugin serves (a removed plugin, or the legacy `GOOGLE_IMAGEN` name) shows its raw name and its first three letters.
- Fixed: a plugin icon with nothing to draw rendered nothing; it now falls back to the abbreviation.
- `GET /api/v1/providers` no longer returns `colors`. No caller read it, and the host now reads a plugin's `colors` nowhere.
- Deleted: `PROVIDER_DEFAULTS`, `PROVIDER_BADGES`, `components/settings/embedding-profiles/ProviderBadge.tsx`, `PROVIDER_BADGE_CLASSES`, the five `.qt-badge-provider-*` rules, the `colors` field of the setup wizard's `ProviderInfo`, and `useProviders().getProviderIcon`. New classes: `qt-provider-icon`, `qt-provider-icon-tile`, `qt-provider-icon-tile-glyph`, `qt-provider-badge`, `qt-provider-badge-icon`, `qt-settings-provider-card-identity`.
- Tests: `__tests__/unit/components/providers/provider-icon.test.tsx` and the grep-test `provider-badge-chokepoint.test.ts`. `provider-tiles.test.tsx` and `quick-setup.test.tsx` render inside a query client; `provider-tiles.test.tsx`, `quick-setup.test.tsx`, `quick-setup-plan.test.ts` and `test-confirm-step.test.tsx` drop `colors` from their provider fixtures.

#### OpenRouter SDK removed (S2.P4)

- The OpenRouter plugin no longer uses `@openrouter/sdk`. Its model list, key check, image model list, embedding model list and embeddings are each one `fetch` to `https://openrouter.ai/api/v1` (`/models`, `/embeddings/models`, `/embeddings`), in the new `openrouter-api.ts`, bounded by `buildRequestAbortSignal({})`: 300 seconds, no retries. Chat, image generation and the model catalog already used `fetch`; every OpenRouter request now sends the same headers.
- Behavior change: these calls had no time limit, and the SDK retried server errors and connection failures with backoff. A provider that never answers now ends the call after five minutes: Fetch Models shows no models, a key test reports the key invalid, image Fetch Models falls back to the built-in list, the embedding model list is empty, and an embedding task fails with a timeout error and is retried by the job queue. An HTTP error is no longer retried.
- The host's OpenRouter price fetch for an OpenRouter profile (`fetchOpenRouterPricing` in `lib/llm/pricing-fetcher.ts`) uses the same `GET /api/v1/models` fetch as the public price catalog, with the profile's key and the same 3-second limit. It was unbounded. It now also records each model's output cap.
- Removed: the root devDependency and its `allowScripts` entry, the Jest mappings and `transformIgnorePatterns` entries, `__mocks__/@openrouter/sdk.ts`, the `serverExternalPackages` and `outputFileTracingIncludes` entries, the `VENDOR_PACKAGES` entry, and "OpenRouter SDK" on the About page. The lockfile only loses the package. The OpenRouter bundle goes from 2,118,692 to 70,262 bytes.
- Dead plugin code deleted: the MCP plugin's unused `sse-parser.ts` and `SSEEvent` type, its uncalled `isPrivateHost`, and the Ollama plugin's `createImageProvider`, which only threw (Ollama declares no image generation).
- Tests: `openrouter-fetch-calls.test.ts` (success, HTTP error and five-minute timeout for each call), `pricing-fetcher-openrouter.test.ts`, and the grep-test `openrouter-sdk-removed-guard.test.ts`. `openrouter-text-provider.test.ts`, `openrouter-image-provider.test.ts`, `openrouter-no-callmodel.test.ts` and `plugin-call-budgets-guard.test.ts` no longer refer to the SDK or its mock.
- #484 is done for OpenRouter.

#### Bundled plugins built in-tree (S2.P3)

- `npm run build:plugins` is rewritten (`scripts/build-plugins.ts`, with the work in the new `scripts/lib/plugin-build.ts`). It refuses to run while any `plugins/dist/*/node_modules` exists, type-checks all 17 bundled plugins once with `tsc -p plugins/tsconfig.json`, stamps each `manifest.json` with the host version without its prerelease suffix, and bundles every plugin in one esbuild call from the root `node_modules`. `--check` compares the bundles and manifests with the tree and writes nothing; `--only <dir>…` builds only the named plugins. `--install` and `--parallel` are gone.
- An import guard in the build refuses a bare import from a plugin's own source unless it is a Node built-in, a module the host lends, `@quilltap/plugin-types` / `@quilltap/plugin-utils`, or a package listed for that plugin in `VENDOR_PACKAGES`, and refuses a relative import that leaves the plugin's directory. The build also fails if the built-in embeddings bundle requires the SDK at run time.
- `@quilltap/plugin-types` and `@quilltap/plugin-utils` are compiled into the bundles from their frozen sources in `packages/` (the mapping Jest uses), not from their published builds. A bare import inside those sources resolves from the repository root, so a package's own `node_modules` cannot change a bundle.
- The plugins' SDKs are root devDependencies: `@anthropic-ai/sdk` 1.17.0, `@google/genai` 2.32.0, `@modelcontextprotocol/sdk` 1.32.2, `html-to-text` 10.0.1 and `@types/html-to-text` 9.0.4. `openai` stays in `dependencies`.
- Deleted: each plugin's `package.json`, `esbuild.config.mjs` and `tsconfig.json`; `plugins/tsconfig.base.json` (replaced by `plugins/tsconfig.json`); `scripts/lib/plugin-resolution-guard.ts` and its test; the standalone tarball's per-plugin `node_modules` prune; the `rm -rf /app/plugins/dist/*/node_modules` steps in both Dockerfiles; the `plugins/**/package-lock.json` ignore rule.
- `npm run lint` runs `tsx scripts/build-plugins.ts --check`, and `release.yml` runs it before building plugins, so the shipped bundles are the committed ones.
- Bundled plugins have no version of their own: Settings > Plugins shows 4.17.0 for each. The per-plugin version bump rule is retired (CLAUDE.md, `workflow.md`, `DEVELOPMENT.md`, `/npm-update-deps`, the release checklist's plugins and deps briefs). The Default System Prompts plugin reads its version from its manifest.
- The rebuilt bundles differ from the old ones in path comments and the names esbuild derives from them, in one shared copy of plugin-utils' logger and version helpers where the published build carried two, and in Google's bundle taking the root's `safe-buffer` 5.1.2 in place of 5.2.1 (both re-export Node's `buffer`). No other code changed.
- Fixed: under tsx (the dev server and its background-job child) the plugin loader ran each bundled plugin's `index.ts` source instead of its built `index.js`, because tsx resolves a `.js` request to a sibling `.ts`. With the per-plugin `node_modules` gone, 16 plugins failed to load in the job child. `loadPluginModuleFile` now loads the main file the manifest names. Production (`node server.js`) was not affected.
- Tests: `__tests__/unit/scripts/plugin-build.test.ts`, `__tests__/unit/lib/cli-core/load-module-tsx-child.test.ts`; `default-system-prompts-version.test.ts` reads the manifest and the root version. The tests type-check baseline lost five errors (the Anthropic SDK now resolves at the root).
- Fixes #528

#### One query stop-word list (S2.P5)

- New `lib/text/stop-words.ts` exports `QUERY_STOP_WORDS`, a copy of the built-in embeddings plugin's 126-word `STOP_WORDS`. `extractSearchTerms` (keyword fallback search) and `significantQueryWords` (Commonplace Book text recall) now use it instead of their own lists. The plugin keeps its copy; `stop-words.test.ts` fails if the two differ. `novel-details.ts` keeps its own list. `lib/text` is in the `core` layer.
- Behavior change, fallback search: "may", "might", "must", "shall", "need", "dare", "used", "yet", "both", "either", "neither", "also", "any", "because", "while", "although" and "though" now count as keywords; "about", "against", "down", "out", "off", "over", "under", "again", "further", "else", "don", "now", "having" and "doing" no longer do.
- Behavior change, text recall (used when a query has no usable embedding): the stop list grows from 76 to 126 words. Pronouns ("they", "you", "she", "them", ...), "here", "there" and quantifiers ("all", "some", "more", "each", ...) no longer pull in candidates or count toward word-match scores; "may", "might" and "shall" now count.
- The same word list decides which lines survive in `survivingLines` (`lib/memory/recall/deliver.ts`) after compression rewrites the recall section, so pronouns no longer count toward a line's word share or its three-word minimum.

#### Recall probe fixture: slot O4 recaptured (S2.P5)

- The recall probe fixture's slot O4 was recaptured: "they" no longer counts in its query, so every row's text score rises and two rows swap places. The gold-at-head total is unchanged.
- Captured from the S2.P5 code with the owner's sign-off, as the fixture's README requires; only O4's `expected` rows changed.

#### One plugin loader (S1.P4)

- New `lib/plugins/loader.ts` is the only place a plugin module is required and the only place the capability registries are filled, through one table. Start-up, install, upgrade, uninstall, the on/off switch, the unlock settle and the job child all end in `reloadPlugins()`. `initializePlugins()` stays the idempotent start-up entry. Loader state is a `processSingleton`.
- New `lib/cli-core/plugins/load-module.ts` holds the require and the lending resolver (React and `zod`), so the CLI plugin kit can bundle the same code. Every plugin gets the resolver; plugins outside `plugins/dist/` are read afresh from disk.
- Removed: `lib/plugins/dynamic-loader.ts`, the five load blocks in `lib/startup/plugin-initialization.ts`, the three `hotLoad*` functions and `hotLoadProviderPluginBase`, the installer's hot-load calls, `pluginRequiresRestart`, `reloadPluginSystem`, and the `scope` field of the plugin list.
- Plugins load from three folders only: `plugins/dist/` (`included`), `<data>/plugins/npm/` (`npm`) and `<data>/plugins/dev/` (`linked`). The scan of the checkout's top-level `plugins/` folder is gone, and with it the `git` and `manual` sources. Development plugins now show a **Development** badge instead of **Manual**.
- A plugin module is required once per load, even when it feeds several registries, and kept by plugin path and version, so a reload after a switch re-uses it and an upgrade loads the new one. Development plugins are read afresh at every reload.
- Capability exports may define `dispose()`; the loader calls it when the export leaves every registry (switched off, uninstalled or replaced), with a 5-second limit. A failure is logged and does not stop the reload.
- New tests: `loader.test.ts`, `plugin-loader-chokepoint.test.ts`, `cli-core/load-module.test.ts`.

#### Gates for the shared helpers (S11.P11)

- New `__tests__/unit/lib/utils/utility-chokepoints.test.ts` holds each shared helper to its door: title sort, keyed lock, single-flight, cache, atomic write, truncation, stored and model JSON, slugs, name folds, `sleepSync`, the network-address classifier, error text, and unique singleton names. Strict blocks allow no copy outside listed files with reasons; tolerant blocks keep a per-file baseline that must match the tree.
- The title-sort block matches any `…name…`, `…title…` or `…label…` field, so sorts on `groupName` and similar fields are covered.
- New `scripts/codemods/error-message.ts` rewrites `e instanceof Error ? e.message : String(e)`, the same with a literal fallback, and `e instanceof Error ? e : undefined` to `getErrorMessage` and `toError`, one batch of directories at a time. Not yet run; the `error-message` baseline is 1,666 sites in 669 files.
- No runtime change.

#### Small items and the error door (S11.P10)

- `getErrorMessage` (`lib/error-utils.ts`) reads the string `message` of a non-Error object, so a thrown or rejected plain object logs its message instead of `[object Object]`. New `toError(error)` beside it returns the error itself or a new `Error` with that message, for the logger's error argument.
- Seven private error-to-text helpers are removed and their callers use `getErrorMessage`: `database-protection.ts`, `safe-query.ts` (`extractErrorMessage`), `process-lifecycle.ts`, the self-inventory `helpers.ts` (`getErrorMessage`), `recursive-watcher.ts`, `provider-failover.service.ts` and `hooks/usePersistentState.ts`. The refusal classifier's `messageOf` is now `getErrorMessage(error, '')`, and the inventory tools' `errorMessageOf` keeps its refusal branch and uses `getErrorMessage` for the rest.
- Behavior, in logged and shown text only: at those sites a thrown `null` or `undefined` reads "Unknown error" instead of `null` / `undefined`, and a plain object reads its `message` (or "Unknown error") instead of `[object Object]`. The inventory tools now report a thrown string or a plain object's message instead of their generic "Failed to …" text. The refusal classifier now reads a thrown number or array as its text instead of an empty string.
- `sleepSync` (`lib/utils/sleep.ts`) waits with `Atomics.wait` instead of a busy loop, so a database open retry no longer spins a CPU core while it waits.
- `validateFolderPath` refuses a path only when a segment (split on `/` or `\`) is exactly `..`; folder names such as `Hmm..` or `v1..v2` pass it. Uploads are unchanged: the one caller runs `normalizeFolderPath` first, which already removes every `..`.

#### Slugs and name folds (S11.P9)

- New `slugify(text, options)` in `lib/utils/slug.ts` and `foldName(name)` in `lib/utils/fold-name.ts`; `foldItemName` is now a re-export of `foldName`.
- Nine slug sites use `slugify`, with the same output as before for every plain-ASCII name: custom-tool names, Brahma Console output file names, mail file names, wardrobe slugs, subprompt file names, kept-photo file names, theme ids, provider card ids and progression ids. The CLI's generated theme engine is rebuilt.
- Behavior: new names with accents get readable slugs. "Éloïse" now becomes `eloise` instead of losing its accented letters (`lo-se`) in new mail and photo file names, Brahma Console output file names, suggested custom-tool names and new progression ids. Existing files and ids are not renamed. Subprompt file names and theme ids already folded accents and are unchanged. Wardrobe slugs never fold, because they are read back from the title.
- Atlas and disguise alias lists, disguise outfit references and the client-side name checks compare names with `foldName` instead of `toLocaleLowerCase`, so the comparison no longer depends on the locale and treats two Unicode spellings of the same accented letter as one.

#### JSON parsing (S11.P8)

- New `parseJsonOr(raw, fallback, guard?)` in `lib/utils/safe-json.ts` for stored JSON with a default. `fromJsonSafe` is removed; the SQLite column reader uses `parseJsonOr`.
- `lib/llm/llm-json.ts` is layered: `parseLLMJsonDetailed` returns the value and the stage that read it (`strict`, `escaped`, `closed`, `repaired`); `parseLLMJson` is its value. The fence strip is case-insensitive, so ` ```JSON ` counts. The new last stage runs `jsonrepair` only on text that starts with `{` or `[` and has nothing after its outermost value, and keeps only an object or an array, because `jsonrepair` reads prose as a string and line-separated text as a list. Replies that parsed before parse at the same stage.
- Moved onto `parseLLMJson`: the recall keyword query, outfit and Inventory selection, scene-state tracking, appearance resolution and sanitizing, the title verdict, memory extraction, the dangerous-content classifier and the AI wizard's scenario list. The wardrobe proposal reader uses `parseLLMJsonObject`. Each logs at debug level when a stage past `strict` was needed.
- The `<tool_call>` parser reads through `parseLLMJsonDetailed` in a tool-call mode that keeps its old reading exactly (`JSON.parse`, then `jsonrepair`); `jsonrepair` now has one importer.
- Behavior: a model reply these sites dropped may now be read — a truncated reply, a raw newline or tab inside a string, unquoted keys, single quotes, trailing commas, or a ` ```JSON ` fence. The dangerous-content classifier is the exception: it reads only a complete reply (stage `strict` or `escaped`), so a truncated verdict still fails safe as not dangerous. Prose, refusals and JSON followed by a line of prose still fail to parse.
- Rules: the JSON part of "Shared helpers (`lib/utils/`)" in `docs/developer/rules/platform.md`.
- Tests: new `__tests__/unit/lib/utils/safe-json.test.ts`; stage and gate cases in `__tests__/unit/lib/llm/llm-json.test.ts`; tool-call pins in `simple-json-parser.test.ts`; prose cases in the recall query's keyword test.

#### `truncateText` for text the UI shows (S11.P7)

- Moved onto `truncateText`: the Salon, Aurora, character-wizard and AI-import previews and progress snippets, the LLM Inspector excerpts, tool-call previews, the search-result snippets and names, the connection-profile test message, the agent-run and refusal/route-trail detail text, the chat-list preview, scenario and gallery-prompt excerpts, and the operator-form snippets.
- Behavior: an emoji at a cut is no longer split into a lone surrogate. Where the old code appended `…` after the cap, the result is one character shorter; where it appended `...`, three characters shorter (the ellipsis now counts in the cap).

#### `truncateText` for text a model reads (S11.P6)

- New `truncateText(text, max, options)` in `lib/utils/truncate-text.ts`: counts UTF-16 units, counts the ellipsis toward the cap, never splits a surrogate pair, optional word boundary and trailing-whitespace trim.
- Moved onto it: the memory prompts and cheap-LLM tasks (consolidation notes, title cleanup, clothing summaries, image-prompt cap, staleness detail, extraction stretch, orienting lines, prior tellings, the fallback summary), the Commonplace token-budget cut, the recall recap gist, the tool handlers (Inventory list excerpt, photo paragraph, Brahma lookup and `run_sql` cuts), the research line clip, the elided tool-call arguments in the context builder, the image-description error message, the AI import summary, Calliope's quoted draft name, the theme-assist `clip`s, the wardrobe brief, the Atlas lore-draft parse, the Almanack wire labels and `truncateToTokenLimit`.
- Behavior: an emoji at a cut is no longer split into a lone surrogate. Where the old code appended the ellipsis after the cap, the result is one character shorter (the cap now includes the ellipsis).
- The sites that cut at the cap and then appended `...` (`search_scriptorium` excerpts, help search, the labelled transcript, the `doc_insert_text` anchor note) moved with their caps unchanged, so the ellipsis now falls inside the cap and the kept text is three characters shorter. The character wizard and AI import progress snippets are UI text and move in S11.P7.
- Rules: the `truncateText` part of "Shared helpers (`lib/utils/`)" in `docs/developer/rules/platform.md`.
- Tests: new `__tests__/unit/lib/utils/truncate-text.test.ts`; `lib/memory/extraction/__tests__/prompt-tags.test.ts` expects 1499 characters plus the ellipsis for the 1500 cap.

#### Atomic file writes (S11.P5)

- New `writeFileAtomic` and `writeFileAtomicSync` in `lib/files/atomic-write.ts`: write to a temporary file beside the target, fsync by default, rename over the target; the temporary file is removed on any failure. An optional SHA-256 check refuses the rename on a mismatch.
- Now written through it: the plugin registry, the installed-theme index, the theme registry sources and index cache, and the daily database-optimize state. Each was written in place, so a crash mid-write could leave a truncated file; the plugin installer reads a truncated registry as empty and would then drop every registered plugin at the next install.
- Also moved onto it, with no change in what they do: the sync manifest, the files a sync run writes to disk (temporary names now start with a dot and carry a random part; they still end in `.quilltap-tmp`) and a forced overwrite in a folder-backed store. A failed sync write now removes its temporary file.

#### Single-flight and cache helpers (S11.P4)

- New `createSingleFlight(name)` in `lib/utils/single-flight.ts`: callers for one key share the call in flight, which is forgotten when it settles, success or failure; `peek` sees it without starting one. New `createCache(name, options)` in `lib/utils/cache.ts`: least-recently-used eviction past `maxEntries`, a TTL fixed or per value, and a `peek` that leaves the order alone. Both keep their state in a process singleton.
- Moved onto the single-flight: the output-ceiling lookup, the cheap-model resolver, the local-server reachability check, the model-catalog read, a chat's opening and a chat's context-summary fold.
- Moved onto the cache: the frozen memory archive, the recall replay's embedding memo, the dynamic-background collages, the Concierge's classification results, the diagram render cache, the SQL `regexp()` compiled patterns and the theme editor's font facts.
- The Graphviz and Mermaid loaders use `lazyAsync`.
- Behavior: eviction order changes. The Concierge classification cache and the diagram render cache evicted the oldest entry written; the SQL `regexp()` pattern cache and the theme editor's font facts emptied themselves when full; the replay embedding memo dropped the oldest entries written. All now evict the least recently used entry. The Concierge classification cache, the diagram render cache, the replay memo, the `regexp()` cache and the font facts are also now one per process instead of one per copy of the module.
- `ensureHelpDocsSynced` stays as it is: it keeps a successful reconcile for the life of the process, which a single-flight does not.
- Rules: the single-flight and cache parts of "Shared helpers (`lib/utils/`)" in `docs/developer/rules/platform.md`.
- Tests: new `__tests__/unit/lib/utils/single-flight.test.ts` and `__tests__/unit/lib/utils/cache.test.ts`.

#### One keyed lock (S11.P3)

- New `createKeyedLock(name)` in `lib/utils/keyed-lock.ts`: one call at a time per key, parallel across keys, a failure does not block the next caller, and the map empties when nothing is pending. Its state is a process singleton (`keyed-lock.<name>`).
- `createKeyedWriteChain` moved there as `createKeyedLock`; `lib/database/repositories/keyed-write-chain.ts` is deleted. Its eight importers updated.
- Private lock copies moved onto it: the document-store overlay, memory admission (`withAdmissionLock`), theme-draft operations and creates, the refusal ledger's auto-switch check, the compression cache (`withPersistLock`), the TF-IDF refit queue, the plugin install queue and the diagram render queue.
- Behavior: the refusal-ledger, compression-cache, theme-draft (operations and creates) and diagram render-queue locks are now one per process (one per page for the render queue) instead of one per copy of the module, and the document-store overlay has one lock per entity type instead of one per factory call. Nothing else changes.
- Fix: the storyteller round lock moved onto it too. Its copy left a derived promise unhandled, so a failed round write (a bid, closing or starting a round) raised an unhandled rejection, and the process handler closed the databases and exited the server. The shared lock handles that promise.
- Ten copies in all: the plugin install queue arrived after the spec's count of nine.
- Rules: a new "Shared helpers (`lib/utils/`)" section in `docs/developer/rules/platform.md`.
- Tests: new `__tests__/unit/lib/utils/keyed-lock.test.ts`.

#### Every list of names or titles ignores a leading "The" (S11.P2)

- Lists of names a person wrote now sort with `compareTitles` (case-insensitive, a leading "The" ignored), so "The Doctor" files under D. Covered: the Aurora shelf and the Home portrait wall's tail, the character pickers and Add Character, mail and announcement recipients, tags, connection, image and embedding profiles, API keys, plugins, themes and theme images, roleplay templates, custom-tools destinations and library, document stores and destinations, photo albums, operator-form choices and tool presets. 56 lines in 37 files.
- Behavior change: in the photo album options, the first album is the default when none is marked, so a different album can become the default when a title starts with "The".
- Left alone: text a model reads, canonical and hashed order, file paths, the commands the code ships and provider names.
- Help: `characters.md`, `character-organization.md`, `homepage.md`, `tags-customization.md` and `plugins.md` say the order ignores capitals and a leading "The".
- Tests: leading-"The" cases in `photo-album-options.test.ts`, `home-data.service.test.ts` and `workbench.test.ts`; new `tags/route.test.ts` and `profile-list-order.test.tsx`.

#### Dead scripts, dependencies and v5 leftovers removed

- Deleted seven scripts nothing calls (`migrate-to-single-user.ts`, `fix-api-keys.ts`, `audit-mount-blob-sha256.mjs`, `theme-fit-report.ts`, `ecs-logs.sh`, `cleanup-old-files.ts`, `upgrade-dependencies.sh`) and the npm scripts `oneoff:cleanup-old-files-v1.6` and `update:npm`.
- Removed the dependencies `node-fetch` (its import in `lib/images-v2.ts` was unused), `ts-node` and `@types/adm-zip`, with the `ts-node` block in `tsconfig.json`. `openai` stays.
- The `AUTH_DISABLED=false` startup error no longer points to the deleted migration script.
- The Bug issue form drops the Provenance and v5 status fields; the "Filing bugs" rule in `workflow.md` matches. Comments in `eslint.config.mjs` and the emoji and Unicode index generators no longer cite the cancelled native port, and the `.qt-oracle-mirror` ignores are gone from ESLint, Jest and `.gitignore`.

#### The Log keeps its own retention

- The characters' Log has its own retention setting and keeps every line by default; it was pruned with the LLM logs. New card **The Log** under **Context & Memory** (`/settings?section=character-log`, `GET/PUT /api/v1/settings/character-log`, instance setting `characterLog.retentionDays`, 0–3650, default 0). The nightly cleanup prunes the Log on it whether or not LLM logging is on; before, it pruned the Log on the LLM logs' days and only while LLM logging was on. The LLM Logging card's retention field is now **Keep LLM logs for**. No migration; lines already pruned are gone.
- `LLM_LOG_CLEANUP` payload is `{ userId, llmRetentionDays?, logRetentionDays? }`; a job queued with the old `retentionDays` applies it to the LLM logs only.
- Help: `the-log.md`, `system-llm-logs.md`, `data-retention.md` describe the two retentions; `project-settings.md` drops the false claim that a chat with no roleplay template takes the project's default later; `system-import-export.md` lists which settings an Instance Settings export carries today; `settings.md`, `chat-settings.md` and `chat-settings-ai-services.md` name the new card and label.

#### "General shelves" retired for Quilltap Uploads (#520)

- The Files page, its help pages and the developer rules call the store Quilltap Uploads instead of "the general shelves", which was easily confused with Quilltap General. The Library table in `help/navigation.md` now says Files shows files that belong to no project. Comment and wording changes only. Fixes #520.
- Test: `character-optimizer-parallel.test.ts` spaces the mocked pass replies 25 ms apart instead of 5 ms, so a loaded runner can no longer reorder them.

#### Title order at four more places ignores a leading "The" (#515)

- The outfit pull-down, the garment groups of the wardrobe reference picker, the subprompt list (and so the order of the prompt's Additional Instructions section) and the custom-tools roster now sort with `compareTitles`, like the Wardrobe browser: case-insensitive, a leading "The" ignored. Fixes #515.
- Tests: a case in `composed-outfits.test.ts` and one in `subprompts.test.ts`; both failed on the previous commit.

#### Imported and merge-restored profiles never arrive as the default (#512)

- **An import or an Import as New Data restore no longer adds a second default profile** (fixes #512). The `.qtap` importers and the `new-account` restore wrote the bundle's `isDefault` back without clearing the instance's own default, so two connection, image or embedding profiles could both be default, and an overwrite of the current default with a non-default copy left none. `profileFields` (`import-profiles.ts`) now drops `isDefault`: a created or duplicated profile is written with `false`, and an overwrite leaves the existing row's flag alone. The `new-account` restore writes `false`; `replace` keeps the archive's flags (the destination was emptied first).
- **Migration `repair-duplicate-default-profiles-v1`.** For each profile table and user with more than one default, it keeps the row the server's `findDefault` query returns and clears the rest, so the default in use does not change. It runs that same query (no ORDER BY, no ANALYZE) instead of keeping the lowest rowid, because on `connection_profiles` the planner may use the unique name index, and then the default whose name sorts first wins.
- Help: `system-import-export.md` and `system-backup-restore.md` say imported and merge-restored profiles never become the default. DDL.md notes one default per user per kind.
- Tests: new `__tests__/unit/lib/import/profile-import-default.test.ts` (12 of 12 failed on the previous commit), a `new-account` / `replace` case in `restore-field-fidelity.test.ts` (the `new-account` case failed on the previous commit), and `__tests__/unit/migrations/repair-duplicate-default-profiles.test.ts` (real SQLite with the real index set; the survivor is the row `findDefault` returned before the run, with and without planner statistics).

#### Embedding profiles take a provider from any installed plugin (#511)

- **A third-party plugin that provides embeddings can be saved** (fixes #511). The embedding provider was a closed six-name enum (`EmbeddingProfileProviderEnum`) on the request, the stored entity, the export JSON schema, the editor's type and the first-startup seed, so the editor listed such a plugin and Save answered 400. The provider is now a trimmed, non-empty string, as for text and image providers. Create, update (when the body names a provider) and `?action=test` in `/api/v1/embedding-profiles` instead refuse a provider that no installed plugin offers embeddings for, with a 400 `Provider <name> is not available` (`embeddingProviderRefusal` in `lib/plugins/provider-validation.ts`). An update that names no provider leaves a profile for a removed plugin editable. Bundled providers behave as before. `qtap-export.schema.json` takes any non-empty provider string; no migration. The CLI's bundled theme engine is regenerated, since it carries `common.types.ts`.
- Help: `embedding-profiles.md` says a plugin's embedding provider is listed too, and what the new refusal means.
- Tests: new `__tests__/unit/lib/embedding/embedding-profile-input.test.ts` (5 of 11 failed on the previous commit) and `__tests__/unit/app/api/v1/embedding-profiles/provider-availability.test.ts` (7 of 9 failed on the previous commit).

#### CLI and key file: a passphrase change keeps `minServerVersion`; `themes` uses the registered default instance (#508, #505)

- **Rewrapping the key keeps the key file's other fields** (fixes #508). `changePassphrase`, `setupDbKey` and `storeEnvPepperInDbKey` in `lib/startup/dbkey.ts` wrote only the ten wrapper fields, so a passphrase change dropped `minServerVersion` until the next startup. They now copy every field outside the wrapping from the file on disk into the new one, the rule the CLI's `restore-key` already used (`KEY_WRAPPER_FIELDS`). The other writers, `patchDbKeyFileVersion` and both `readDbKeyFile` legacy-field strips, already kept every field.
- **`quilltap themes` picks its instance like every other subcommand** (fixes #505). It resolved `--data-dir`, `QUILLTAP_DATA_DIR`, then the platform default, and never read the registered default. It now takes its root from `resolveDataDirAndPassphrase`. `validate` and `create` resolve no instance.
- Tests: new `__tests__/unit/lib/startup/dbkey-keeps-extra-fields.test.ts` (4 of 6 failed on the previous commit) and five cases in `packages/quilltap/lib/__tests__/theme-commands.test.js` with a scratch registry (2 failed on the previous commit).
- Docs: `help/cli-instances.md`, `help/themes.md`, `help/database-protection.md`.

#### Docs: `API.md` corrected against the routes (#522)

- Removed the "Rate Limiting" section: no limiter exists, and the only 429 is the failed-passphrase throttle on `POST /api/v1/system/unlock`. The error example now shows the real shapes: `{ error: <sentence> }`, and for validation failures `{ error: "Validation error", message, details }`.
- `GET /api/v1/chats` and `GET /api/v1/characters` no longer list a `tagId` filter (neither reads it); `GET /api/v1/chats` no longer lists a `count` field. Removed `POST /api/v1/files?action=write`, which has no handler. `POST /api/v1/tags` now shows its real body (`name` only) and the 200 answer for an existing name.
- Added the character actions the file lacked: `cascade-preview`, `default-partner`, `get-tags`, `toggle-controlled-by`, `toggle-carina`, `set-default-partner`, `optimize-stream`, `generate-external-prompt` and `refresh-archive`, plus the response bodies of `favorite`, `add-tag`, `remove-tag` and `DELETE`. Docs only; no code changed.

#### Characters: the Conversations tab reads only its page; a chat attachment can be deleted when its first link is a message (#523, #524)

- **`GET /api/v1/characters/[id]?action=chats` reads the transcripts of the page's chats only** (fixes #523). It read every message of every chat the character was in before it sorted and sliced the page. Now it sorts the chat rows by stored activity, filters, slices, and reads messages for the page's rows (at most `limit`, capped at 200) to build `_count.messages` and the last three lines, as before. Page order and contents are unchanged without a search.
- **The tab's search no longer loads transcripts.** Titles match from the chat rows (full case folding, as before); message text matches through `findChatIdsWithMessageText(term, { chatIds })`, a new optional scope on the existing query in `chats-search.ops.ts`. That query matches `type = 'message'` rows spoken as USER or ASSISTANT (staff announcements included, through `content` or `opaqueContent`) and folds ASCII case only. Before, any message row matched, system notes and tool results included, and all letter case was folded.
- **`DELETE /api/v1/chat-files/[id]` and `POST …?action=tag` find the file's chat by trying each `linkedTo` entry** (fixes #524). They took the first 36-character entry as the chat id; `linkedTo` can hold message ids, so a file whose first link was a message or a deleted chat answered 401 and could not be deleted. A file with no entry that resolves to a chat now answers 404 (`Chat not found`); the 400 "not associated with a chat" and both 401s are gone.
- Tests: new `__tests__/unit/api/characters-chats-action.test.ts` and `chat-files-chat-resolution.test.ts` (all 8 failed on the previous commit); new `chats-search-chat-ids.test.ts` runs the scoped query on real SQLite.
- Docs: `help/character-editing.md` (what the Conversations search matches), `API.md`.

#### Tests: a flaky log-transport test

- `file-transport-rotation.test.ts` ("gives every copy of the module the same transport") returned before the transport finished creating its directory, so the test's cleanup could fail with `ENOTEMPTY`. It now waits for the transport to start.

#### Tools: Auto finds a model without native tool calling, and a refused call is retried with text tools (#513)

- **On Tool format Auto, the turn now reads what the plugins know about the model** (fixes #513). The native-or-text decision (`resolveNativeToolSupport`, `lib/llm/model-catalog.ts`; `checkModelSupportsTools` reads it) goes: the profile's Tool format, a refusal learned in the last hour, the provider's live catalog (with the turn's key, or for a keyless provider; 5 s cap, cached an hour), the plugin's model table, the OpenRouter cache, `FALLBACK_PRICING`, then native. Before, only the last three were read, so every Ollama and OpenAI-compatible model was sent native tools. The LLM logs are not read per turn.
- **`findModelEntry` reads `name` and `name:latest` as one model.** No other tag is dropped: `mistral:7b` is not `mistral`.
- **A refused native tool call is retried once with text tools.** When the provider rejects native tools (`isToolUnsupportedError`) on a native turn, `runPrimaryStream` records the refusal for the provider, base URL and model (`processSingleton` `llm.nativeToolRefusals`, one hour) and returns `retryWithTextTools`. The orchestrator re-resolves the slate with `nativeToolsUnavailable` (Simple JSON, or Text-block if the profile says so), rebuilds the prompt through `buildMessageContext` in a dry scope reusing the first build's transcript (no second whisper, stamp or announcement), and calls `runPrimaryStream` again. The status line reads "Retrying with text tools for <name>...". The old retry, which re-sent the same messages with `tools: []` and so dropped every tool, is gone. The next turn reads the refusal and starts in Simple JSON.
- `buildTools` takes `apiKey`; the Salon passes the turn's key. `BuildContextOptions.transcript` / `BuiltContext.transcript` let a rebuild read the chat as the first build did.
- Tests: new `pseudo-tool-support.test.ts`, `primary-stream-text-tool-retry.test.ts`, `build-tools-native-support.test.ts` (11 of 16 in the first two failed on the previous commit); `primary-stream.service.test.ts` updated for the new hand-back.
- Docs: `help/connection-profiles.md` (how Auto decides; the retry and the one-hour memory).

#### CLI: its own server cache, one folder per version (#507)

- **The CLI keeps the server it downloads in `…/Quilltap/cli-standalone/<version>/`** (fixes #507, the CLI's half). It used `…/Quilltap/standalone/`, the desktop shell's folder, with one `.version` file, and deleted the folder before extracting, so switching between the CLI and the desktop app re-downloaded every time and could delete the files of a running server. The CLI no longer reads, writes or deletes `standalone/`; the desktop shell keeps its own folder and will move to its own root under the new contract (`docs/developer/features/standalone-cache-shell-contract.md`). The first start after upgrading downloads once into the new folder.
- **Installs are atomic.** `ensureStandalone` downloads to `<root>/.download-<version>-<pid>.tar.gz`, extracts to `<root>/.extract-<version>-<pid>/`, writes `.version` last and renames the folder into place. A failed or interrupted extract leaves no version folder; a complete one another process put in place first is kept.
- **Three versions are kept, and a running one is never removed.** `bin/quilltap.js` marks the version with `.in-use/<pid>` (the launcher's, then the server's) and touches `.last-started`. After each start `pruneCache` keeps the version just started and the two most recently started others, skips any in use, and clears leftovers of dead processes. `--update` refuses while the version is running.
- Tests: new `download-manager-cache.test.js` (15 tests, all failed on the previous commit); `download-stall.test.js` checks the new layout after a failed download.
- Docs: the CLI README's cache section, `CLI.md`.

#### Search: ranked, grouped, with arrow keys and Enter (#472, #517)

- **Search results come in groups by type, in a fixed order** (fixes #472): Chats, Characters, Documents, Tags, Messages, Memories. Each type shows its own best 5, so a chat whose title matches is no longer buried under dozens of newer memories. Inside a type, an exact name or title ranks first, then a name or title containing the term, then body text containing it, then a message matched by token only; ties go to the newest. A group with more matches ends in a "Show all N" row, which opens the dialog on that type, paged 20 at a time. The dialog's filter chips show each type's count.
- **The arrow keys, Home, End and Enter work in the search bar and the dialog** (fixes #517). Both inputs are comboboxes over a listbox (`components/search/use-result-navigation.ts`). Enter opens the highlighted row; with none highlighted it opens the first row when the term's results are shown, and otherwise searches. In-chat matches and "Show all" rows are rows too. The search dialog passes `dirty={false}` and leaves the modal-shell baseline.
- **API change: `GET /api/v1/ui/search` returns `groups`.** The response is `{ query, groups: [{ type, total, results, hasMore }], totalCount, countsByType }`. `limit` and the flat `results`, `hasMore` and `types` fields are gone; `perType` (default 5, 1–50) bounds each group, and `offset` is accepted only with exactly one type (400 otherwise). `matchPriority` gains a fourth rank (`3`). The search bar and dialog were the only callers.
- Tests: `route.test.ts` (grouping, order, `perType`, the `offset` rule, ranks), new `search-keyboard.test.tsx`, `search-dialog-stale.test.tsx` updated. The #472 and #517 cases failed on the previous commit.
- Docs: `help/search.md`, `API.md`.

#### CI: the coverage run's parent gets 12 GB

- **`npm run test:coverage` runs with a 12 GB heap**, up from 8 GB. With about 2,000 test files the Jest parent ran out of memory while merging coverage at the end of the run, so the Test job on `main` failed after every test had passed.

#### Workspace: tab and browser titles from what is shown; the Mac keys (#470, #471, part of #519)

- **Chat and character tabs are named after the chat and the character** (fixes #470). A view tells its tab what it shows through `useTabTitle` (`components/workspace/useTabTitle.ts`), which dispatches the new `SET_TAB_TITLE` reducer action through `setTabTitle` on the workspace context. The Salon, the character page, a standalone document and a Workbench definition push their names; `SalonModePanes` names its terminal and document child tabs with `setTabTitle`. Every entity title is built by `entityTabTitle` in `lib/workspace/tab-meta.ts`, which now holds all tab wording. A rename follows through each view's query. Re-opening a tab no longer renames it, except a settings deep link, which is still titled by where it points. Tab buttons carry their full title as a tooltip. Titles were already saved with the layout in `localStorage`; nothing else is stored.
- **The browser's title follows the tab in front** (fixes #471). `WorkspaceDocumentTitle`, rendered once by `WorkspaceHost`, is the only writer of `document.title`: `"<tab title> — Quilltap"`, or `"Quilltap"` on the Home tab (`browserTitle` in `tab-meta.ts`). `hooks/useDocumentTitle.ts`, which let a hidden chat keep the title, is deleted. `focusedActiveTab(state)` in `workspace-reducer.ts` is now the one answer to "which tab is in front", read by the title, `WorkspaceToolbarBridge`, `HelpChatWorkspaceBridge` and `salonOwnsKeyboard`. `title-chokepoint.test.ts` holds `document.title =` to that file and an `openTab` `title` option to the three standalone-document openers.
- **Workspace shortcuts and the tab strip's delete key work on a Mac** (part of #519). `useWorkspaceShortcuts` matches `KeyboardEvent.code` (`KeyW`, `Digit1`–`Digit9`, `Backslash`, the arrows) instead of `key`, which a Mac's Option layer changes. The tab strip closes a focused tab on `Backspace` as well as `Delete`.

#### CI: two failures on `main` since the 4.17 gates landed

- **`typecheck:tests` gives the same count on every machine.** Two `NODE_ENV` assignments in `__tests__/unit/env.test.ts` were type errors only where the gitignored `next-env.d.ts` exists, so CI always reported the baseline as stale. They now type-check either way; the baseline is 1,392 errors in 259 files.
- **A confirmation's Cancel button gets focus reliably.** `useDialogFocus` moves focus to a `[data-autofocus]` control (Cancel in `DestructiveActions`) before falling back to the dialog itself, because React's one-time `autoFocus` can run before the dialog is in the document. `BaseModal-dirty.test.tsx` failed this way under CI's coverage run.

#### Plugins: fixes for plugin authors (#478, #481, #482)

- **Local development plugins go in `<data>/plugins/dev/`, and symlinks there are followed** (fixes #478). The guides told authors to link a plugin into `plugins/installed` or copy it to `plugins/site/`, folders the loader never scans, and a symlink in a scanned folder was skipped because a `Dirent` for a link reports `isDirectory()` false. `scanPlugins` now scans `getDevPluginsDir()` (`lib/paths.ts`, created with the other data folders), follows a link there when `stat` says it points to a directory, logs and skips a dangling one, and reports what it finds as `manual` (no Uninstall button). Links elsewhere are still skipped. `loadPlugin` searches the dev folder last.
- **Plugins outside the app can use the host's `zod`** (fixes #482). `HOST_LENT_MODULES` in `lib/plugins/dynamic-loader.ts` (React as before, plus `zod` with every `zod/…` subpath) is the one list both loader copies read through `isHostLentModule`. Every plugin not under `plugins/dist/` (npm, dev folder, hand-placed) now loads with the lent modules (`lendsHostModules`); before, only `source === 'npm'` did. The provider, tool, template, system-prompt and search guides now mark exactly the lent modules external and bundle `@quilltap/plugin-utils`, which is not lent, and say what Quilltap lends and why.
- **Setup wizard and Quick Setup provider tiles are drawn by `ProviderIcon`** (fixes #481). The six tiles (`ProviderSelectionStep`, `ApiKeyEntryStep`, `ModelSelectionStep`, `EmbeddingProviderStep`, `ImageProviderStep`, `QuickSetup`) used plugin `colors` (Tailwind class names) in an inline `backgroundColor`, or a `qt-badge-provider-<id>` class that exists for five providers. They now share `components/setup-wizard/ProviderTile.tsx`: the plugin's icon, or its abbreviation, on a neutral `qt-badge-secondary` tile. `ProviderInfo` carries the `icon` the providers API already returned.
- The tool guide documents `getToolEffects`, `ToolEffect` and `ToolCallEffect`.
- Tests: `manifest-loader-dev-folder`, `lent-modules` (loads in a plain Node child, since Jest replaces the module system), `provider-tiles`. All failed on the previous commit.
- Docs: the five plugin development guides, `PLUGIN_INITIALIZATION.md`, `help/plugins.md`, `help/data-directory.md`.

#### Plugins: the on/off switch applies at once (#476)

- **Turning a plugin off or on in Settings > Plugins now takes effect without a restart** (fixes #476). The switch used to save the choice and set a flag nothing read, so a disabled curl or provider plugin stayed in use, and a plugin off at startup stayed unloaded, until a restart or an unrelated install. The PUT handler now saves the choice and calls `reloadPluginSystem()`: a forced rescan, then the built-in prompt templates re-seeded (as install and uninstall already did).
- Every capability registry (provider, tool, search, moderation, system prompt) is initialised on every load, an empty list included; before, a rescan with no plugin left for a capability kept the old entries. `resetPluginSystem` now also resets the provider and moderation registries.
- Every forced rescan in the parent sends the job child a new `plugins-changed` message; the child reloads its registries behind its readiness gate, so jobs wait for the reload. Install and uninstall now reach the child too. Saved choices applied after an unlock rebuild the registries when they switch anything.
- Tests: `plugin-toggle-live` (7 of 8 cases failed before the fix), reload cases in `child-plugin-readiness`.
- Docs: `help/plugins.md`, `API.md`, `BACKGROUND_JOBS_CHILD.md`, `rules/platform.md`.

#### Time limit on non-chat provider calls (part of #484)

- **Image, embedding, search, key-check and model-list calls in the bundled plugins now give up after five minutes** (part of #484). They had no limit, or the SDK's ten minutes per attempt with two retries, so a provider that accepted the connection and never answered held the call that long or for ever. SDK clients take `buildSdkClientOptions({ requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS })` (300 s, no retries), `GoogleGenAI` takes `httpOptions.timeout`, and each `fetch` takes `signal: buildRequestAbortSignal({})`. Sites: Anthropic, Google, Grok and OpenAI key checks and model lists; OpenAI, Grok, NanoGPT, Z.AI, Google and OpenRouter image generation and image-model lists; OpenAI, NanoGPT and Ollama embeddings; the Google and OpenRouter model catalogs; Brave and Serper search and key checks. OpenRouter's SDK calls stay unbounded until the SDK is removed. No `packages/` change; the per-kind budgets come later.
- Versions: anthropic 1.0.81, google 1.1.71, grok 1.0.73, nanogpt 1.2.32, ollama 1.0.69, openai 1.0.87, openrouter 1.0.88, search-brave 1.0.3, search-serper 1.0.40, z-ai 1.1.50.
- Tests: `plugin-call-budgets-guard` (TypeScript-parser fence: every `new OpenAI(`, `new Anthropic(`, `new GoogleGenAI(` in a plugin passes a timeout and every `fetch(` a signal; OpenRouter's SDK sites held at their count), `sdk-call-timeouts`, and per-kind hanging-call cases in `metadata-fetch-timeouts`.
- Docs: `help/api-keys-settings.md`, `help/image-generation-profiles.md`, `help/embedding-profiles.md`, `help/web-search-provider.md`.

#### Plugin bug fixes (#483, #485, #486, #487)

- **Google key check lists models** (#485). `validateApiKey` used to run a generation on `gemini-2.5-flash` and report any failure (retired model, model not offered to the project, quota, network) as a bad key. It now calls `models.list()` and returns `false` only when that throws, as the Anthropic, OpenAI and Grok plugins do. Google plugin 1.1.70.
- **Serper results keep relative dates** (#486). A result dated "2 days ago" reached the model as "(Published: Invalid Date)". A date that parses prints as a locale date; anything else prints as written. Serper plugin 1.0.39.
- **OpenAI single-text embeddings send the Quilltap User-Agent** (#487), as the batch request already did. OpenAI plugin 1.0.86.
- **Z.AI declares its thinking rule** (#483). The plugin now sets `thinkingTurnRule` on its `thinking` option and `thinksByDefault` on glm-4.6, glm-4.5, glm-4.5-x, glm-4.5-air, glm-4.5-airx and glm-4.5-flash, so the profile editor shows the reasoning-model warning under the `[Name]` prefill box. GLM-5.x models have no static entry, so at "(model default)" they still get no warning. Z.AI plugin 1.1.49.
- Tests: `google-validate-key`, `openai-embedding-user-agent`, `z-ai-thinking-turn-rule`, and a relative-date case in `search-serper`.
- Docs: `help/api-keys-settings.md`, `help/web-search-provider.md`, `help/connection-profiles.md`.

#### CLI bug fixes (#488, #489, #491–#501; #490 in part)

- **`-i` now always means `--instance`, `memories` included** (#488). `memories grep foo -i Sandbox` used to search the default instance case-insensitively and exit 0. Ignore-case is now `-I` or `--ignore-case`, and a word a `memories` verb does not take exits 1 ("unexpected argument").
- **`db <verb> --help` (or `-h`) prints that verb's usage and runs nothing** (#489). `db optimize --help` used to take the lock and VACUUM every database, and `db backup --help` wrote a snapshot. The usage is printed before the instance, key or lock is touched.
- **Each `db` verb declares its flags** (#491). A boolean flag no longer swallows the next word (`db find character --json Lorian` returned every character as a table), and an unknown flag (`--limt`) or a value flag with no value exits 1.
- **`db --count <table>` works when the table is named like a verb** (#492): the verb finder skips `--count`'s value. The `db --help` example counts `chat_messages`.
- **`db integrity|optimize|backup --json` print only the JSON document** (#493).
- **`--port`/`-p` works before the `db` verb, and `docs` accepts `-p`** (#494).
- **`docs`, `sync` and `db characters archive|rehydrate|export` take the server's port from the named instance's lock**, as `memories` already did, instead of always using 3000; `sync` rejects a bad `--port` instead of falling back to 3000 (#490, port only; the server client and identity check come later and #490 stays open).
- **Colour only on a terminal** (#495). `lib/cli/colour.js` is the one place that writes ANSI escapes; output to a pipe or file is plain, and `NO_COLOR` or the new global `--no-color` turns colour off on a terminal too.
- **`logs --grep` searches the whole file, then `--tail` keeps the last N matches** (#496). It used to filter only the last 100 lines. An unknown `logs` flag exits 1 instead of being ignored.
- **`memories --since/--until` are checked** (#497) through `lib/cli/time.js`: ISO dates and date-times, `now`, `today`, `yesterday`, or `30m`/`12h`/`7d`/`2w`. Anything else exits 1 with a message; it used to match nothing and exit 0.
- **The first-run download no longer hangs on a stalled connection** (#498): 30 seconds without data fails the attempt so the retry loop runs; at most 5 redirects are followed; the progress bar is drawn only on a terminal.
- **No message tells an npm user to run `npm run dev`**, and `db schema <table>` links the schema reference by its GitHub URL (#499).
- **`docs scan` takes a store name**, resolved locally like every other `docs` verb, and sends the store's id (#500).
- **README and help corrections** (#501): which `docs` verbs honour `--json`, one lock path (`<instance>/data/quilltap.lock`), `memories` and the other port-reading commands in "Finding the server", the usage block lists `--instance` and the subcommands, and the top-level help's claim about `-i` is now true.
- Tests: `memories-instance-flag`, `db-verb-help`, `db-subargs`, `db-count-verb-table` (plus an integration suite), `db-json-purity` (integration), `logs-grep-before-tail`, `time-arg`, `download-stall`, `docs-scan-resolves-name`, `colour`, `cli-text-statements`, and `server-port-resolution` extended. Completion templates: `-i` completes instances under `memories`, `-I` is ignore-case, `--no-color` is offered.
- Docs: `packages/quilltap/README.md`, `help/cli-memories.md`, `help/cli-logs.md`, `help/cli-docs.md`, `help/cli-sync.md`, `help/cli-instances.md`, `docs/developer/CLI.md`.

#### Layer map and import ratchet

- **`architecture/layers.json` puts every file of `lib/`, `app/`, `components/` and `hooks/` in one of six layers** (core, data, domain, orchestration, api, ui), with path rules for `lib/api/contract/**` and route files. An import of any kind may only point to its own layer or a lower one, and nothing outside `app/` imports `app/`.
- **`__tests__/unit/architecture/layering.test.ts`** builds the import graph with the TypeScript compiler API (`__tests__/helpers/import-graph.ts`, about 1 s) and compares it with `architecture/baseline.json`: 258 upward file edges, 37 `app/` imports, 8 static cycles and 24 lazy cycle-closing imports. It fails on a new violation, a stale baseline line, a new cycle, an unlisted lazy cycle-closing import, and an unassigned or vanished `lib/` entry. Deliberate lazy imports (the two job dispatchers, the child-only SQLite client and repositories proxy, the code-split settings cards) are listed in `lazyByDesign` with reasons.
- **`eslint.config.mjs` generates a `no-restricted-imports` block per layer** below ui and one for `@/app/**` from the same two files, ignoring the files the baseline lists. A new top-level `lib/` entry needs a layer in the same change.
- Docs: "Layers" in `docs/developer/rules/platform.md`, the Gates table in `rules/workflow.md`, `TESTING_GUIDE.md`.

#### Generated icon CSS and manifest schema are checked

- **`npm run lint` fails when `app/styles/qt-components/_icons.css` or `public/schemas/plugin-manifest.schema.json` is stale.** Both generators take `--check`: they generate in memory, compare with the committed file, name the stale file and the refresh command (`npm run generate:icon-css`, `npm run generate:schemas`), and write nothing. Without the flag they behave as before. The pre-commit hook still regenerates the schema.

#### Type-check tests and scripts against a baseline (#525)

- **`__tests__/` and `scripts/` are type-checked** (#525). `tsconfig.json` excludes both and Jest strips types without checking them, so about 1,750 test files were checked by nothing. `tsconfig.tests.json` covers them, with the plugin SDK mapped to its source as Jest maps it, every file treated as a module, and `types/jest-dom-globals.d.ts` declaring the jest-dom matchers on `@jest/globals`.
- **`npm run typecheck:tests`** (`scripts/typecheck-tests.mjs`) counts errors in `__tests__/` and `scripts/` per file and code and compares them with `scripts/typecheck-tests.baseline.json` (1,394 errors in 260 files). A rise fails ("Fix the new error. The baseline only shrinks."); a fall also fails until `npm run typecheck:tests -- --update` lowers the baseline. `--update` refuses to raise anything. Errors outside those folders are listed and not counted.
- It runs in `/commit` step 7, as a step in CI's Lint job after `npx tsc`, and in the release checklist's verify step. It is not part of `npm run lint`.
- Deleted `scripts/build-help-index.ts` (deprecated since 2.15, no caller, did not compile). `scripts/theme-probe/run.ts` declares the part of `playwright-core` it uses, so `scripts/` has no baseline entries. `profile-modal-dirty.test.tsx` gets the `status` its `fetchJson` mock was missing, so it has none either.
- Docs: CLAUDE.md, `/commit`, the release checklist, `TESTING_GUIDE.md` (new "Type-checking tests" section; the Overview, NPM Scripts and Pre-commit Hook sections now describe what `/commit`, CI and the hook actually run), `DEVELOPMENT.md` (also adds `npm run test:integration` to "Testing Your Changes" and "Contributing"), the Gates table in `docs/developer/rules/workflow.md`, the `next.config.js` comment.

#### One file walker for the grep-tests

- **Grep-tests share one walker.** `__tests__/helpers/source-tree.ts` lists source files with `git ls-files --cached --others --exclude-standard`, so `.gitignore` is the one ignore list and an untracked new file is still scanned. It exports `listSourceFiles` and `readSourceFiles` (roots, extensions, `includeTests`, `exclude`), `stripComments` and `compareWithBaseline` (for a fence that tolerates known violations, with its baseline as a literal in the test).
- **43 grep-tests moved onto it** from their own `readdirSync` walkers, each scanning the same files as before (checked by comparing the old and new file lists per test). No assertion changed. The 43rd is `__tests__/unit/lib/mount-index/sync/disk-boundary.test.ts`, which the plan had not listed.
- **A grep-test keeps the walker single.** `__tests__/unit/helpers/source-tree.test.ts` fails if another test both walks a directory and reads source under `lib/`, `app/`, `components/`, `hooks/`, `migrations/`, `packages/` or `plugins/`, with a short allowlist of tests that walk a temporary or non-source directory.
- Docs: a "Grep-tests" section in `docs/developer/TESTING_GUIDE.md`.

#### One version stamp for the app, the CLI and the README badge (#527)

- **Release tags now carry the release version in the CLI package** (#527). The release procedure edited root `package.json` and the README badge by hand and never staged `packages/quilltap/package.json`, so tags `4.15.0` and `4.16.0` shipped a CLI (and a Docker image whose `quilltap --version` reads it) stamped with a dev version.
- **`scripts/update_version.sh --set <version>`** writes exactly that version into root `package.json`, `packages/quilltap/package.json` and the README badge (green for `X.Y.Z`, yellow for `X.Y.Z-dev.N` and `X.Y.Z-bugfix.N`), skipping the branch and commit-count logic. Any other version, or any other argument, exits 1 having written nothing. The no-argument form is unchanged. Neither touches `package-lock.json`.
- **`/tag-for-release` stamps versions only with `--set`** and stages `packages/quilltap/package.json` in every version commit.
- **`release.yml`'s "Validate tag" checks all three fields**: root `package.json`, `packages/quilltap/package.json` and the version on the README badge must each equal the tag, or the release fails naming the file and the `--set` command to run.
- Removed `scripts/build-quilltap-package.ts` and the `build:package` npm script, a second writer of the CLI version that nothing called.
- Tests: `__tests__/unit/scripts/update-version.test.ts`. Docs: the Gates table in `docs/developer/rules/workflow.md`.

#### Gates: the integration suites run; pull requests run the tests (#526, #529)

- **The integration suites run in every gate** (#526). `npm run test:integration` (29 suites, 296 tests, migrations among them) was run by nothing: not CI, `/commit` or the release checklist. `/commit` step 7, the release checklist's `tests`, `verify` and `deps` steps, and CI's Test job now run it.
- **Pull requests into `main` and `bugfix` run the tests** (#529). The Test job had been limited to pushes, so a failing test first showed after the merge. A pull request now runs `npm run test:unit` and `npm run test:integration`; a push runs `npm run test:coverage` and the integration suites. The integration step runs even when the unit step failed. A pull request whose changed files are all under `docs/` or are `.md` files outside `help/` and `plugins/` skips the suites inside the job, which still succeeds. CI Summary now requires Lint, Build and Test all to succeed.
- **CI runs `npx tsc`.** `next build` type-checks through `tsconfig.build.json`, which excludes every test, so nothing in CI checked the application's types with the colocated tests. The Lint job now does.
- **CI's triggers are `main` and `bugfix` only.** `master` and `develop` do not exist.
- **`jest.integration.config.ts` matches `*.integration.test.*` anywhere**, not only under `__tests__/unit/`, so a colocated one is no longer ignored by both configs. It skips `.claude/` worktree copies, as the unit config does. Same 29 suites today.
- Docs: a "Gates" table in `docs/developer/rules/workflow.md`; `DEVELOPMENT.md` release checklist item 14.

#### A store's watcher stops with its store; one log file transport per process (#474, #475)

- **Disabling or deleting a folder-backed store now stops its watcher** (#474). `lib/mount-index/watcher.ts` kept its running watchers, and its database-store debounce, in plain module-level maps. Start-up started the watchers in one bundle copy of the module and the Scriptorium's routes stopped and restarted them through another, whose map was empty, so the old watcher kept indexing a disabled store and a refresh could start a second one. Both maps are now `processSingleton`s (`mount-index.watcher.watchers`, `mount-index.watcher.databaseStoreDebouncers`).
- **Log rotation no longer cascades** (#475). The file transport decided to rotate from a byte counter that was reset only after the rotation's filesystem calls finished, and the logger does not await writes, so every line logged during a rotation started another one; each bundle copy also built its own transport with its own counter. Now `getFileTransport(dir, maxFileSize, maxFiles)` (`lib/logging/transports/file.ts`) returns one transport per directory per process; each file (`combined`, `error`) has one serial write queue, so lines keep their order; before rotating, the queue checks the file's real size and appends without rotating if the line fits; and a rotation request for a file with nothing written since its last rotation does nothing. Rotation itself is unchanged.
- **The job child never builds a file transport.** In the child, `initializeTransports()` returns only the parent-channel transport, so the child no longer creates or purges the log directory at import time, and records logged while its imports load go to the parent. `installChildLoggerTransport` stays.
- Tests: `__tests__/unit/lib/mount-index/watcher-process-wide.test.ts`, `__tests__/unit/lib/logging/file-transport-rotation.test.ts`.

#### Dialogs keep typed work; confirmations can name their button (#516)

- **A stray click no longer throws away a dialog's draft** (#516). `BaseModal` takes `dirty`: while it is true, a backdrop click is ignored, and Escape and the header close button ask "Discard changes" / "Keep editing" (a danger confirmation) before calling `onClose`. The dialog's own Cancel is unchanged and still discards; `busy` wins; without `dirty` a dialog closes as before. `WizardModal` forwards it.
- **Nine dialogs pass `dirty`**, computed from the draft against its opening value: the character system-prompt editor, the connection profile editor (a provider preselected on opening counts as part of the opening value), the Settings prompt-template editor, the subprompt editor, the character page's scenario editor, the wardrobe item editor, the whisper dialog, Create Ad-hoc NPC and Create Project (an `onInput` flag, its fields being uncontrolled). Each lost its draft on a backdrop click before. Create Ad-hoc NPC's hand-built header close button is now the shell's, so it asks too. `DisguiseDialog` passes `dirty={false}`.
- **`showConfirmation` has an options form**: `{ body, confirmLabel, cancelLabel?, tone? }` (`ConfirmOptions`; `ConfirmFn` and `ConfirmTone` are exported from `lib/alert.tsx`). The string form is unchanged. `AlertDialog` takes `confirmLabel`, `cancelLabel` and `tone`; `tone: 'danger'` draws the new `DestructiveActions` footer (`components/ui/DestructiveActions.tsx`): Cancel focused, the verb in `qt-button-destructive` with `aria-busy`. Existing callers move onto it in a later phase.
- **Lint: a modal with an input must declare `dirty`.** `scripts/check-modal-shell.mjs` gains `findDraftViolations`: a file under `app/` or `components/` that renders `<BaseModal` or `<WizardModal` and holds an `<input`, `<textarea`, `<select` or `…Editor` element must pass `dirty` to every such modal. The 71 files failing today are listed in `MODAL_DRAFT_BASELINE`; an entry that passes or is gone fails as stale.
- Docs: new `help/dialogs-and-messages.md` (Getting Started), `help/roleplay-templates-settings.md`, `docs/developer/rules/frontend.md`. Tests: `BaseModal-dirty.test.tsx`, one backdrop test per converted dialog, and the danger tone in `alert.test.tsx`.

#### CLI: store writes need the running server (#502, #530)

- **`quilltap docs` no longer writes to folder-backed stores while the server is down.** The offline fallback for `write`, `delete`, `mkdir`, `move` and `copy` went to `fs` directly: a copy was a hard link, `copy --force` onto the same file or a case variant deleted it (#502), and no store-state rule or atomic write applied (#530). It is removed (`requireServerForDb`, `loadMountBasePath`, `fsAbsolute`, `directFsFileOp`, every `mode: 'direct'` result). With no server answering, these verbs change nothing and exit with status 6.
- **Every `docs` verb that needs the server exits 6 the same way** when none answers: also `write --base64`, `read --base64`, `link`, `rmdir`, `mvdir`, `scan`, `reindex`, `embed` and `grep --semantic`, through one helper, `exitServerUnreachable(verb, port)`. They used to exit 1 with differing messages. With a server answering, nothing changes. Reads still work offline.
- Docs: `docs --help`, `help/cli-docs.md`, the CLI README, `docs/developer/CLI.md` and `docs/developer/rules/document-stores.md`. Test: `packages/quilltap/lib/__tests__/docs-writes-need-server.test.js`.

#### Plugins: safe install and upgrade; startup only checks for updates (#477)

- **A failed or refused plugin install or upgrade no longer removes the working copy** (#477). The installer used to delete the plugin folder before downloading and again on every failure, including "requires a newer Quilltap", so a failed upgrade, including the one startup ran by itself, left the plugin uninstalled. Install and upgrade are now one function, `installPlugin(packageName, { version? })`: it extracts into `<npm>/.staging/`, checks the package there (name, manifest, Quilltap compatibility, main file), swaps it in by rename with the old copy held in `<npm>/.previous/`, and reloads the plugin system. If the new version fails to load, the old copy is restored and the error reads "Kept version X: …". A swap left half-done by a crash is restored, and leftover staging folders are deleted, at the start of every plugin load (startup and forced rescans; not in the job child). Installs run one at a time.
- **Install takes a version.** `POST /api/v1/plugins?action=install` passes `version` through (it was accepted and ignored); without it the registry's `latest` is installed. The Upgrades view installs the version it showed.
- **Startup no longer upgrades plugins.** The `plugin-updates` phase now schedules a read-only update check that runs after plugins load, in the background, and only when npm-installed plugins exist. `GET /api/v1/system/plugins?action=upgrades` returns `{ ready, pending, notify, check: { checkedAt, available, needsNewerQuilltap } }`, and the client shows one notice that updates are waiting, pointing to Settings > Plugins > Upgrades.
- **The Upgrades view marks versions that need a newer Quilltap.** The update check reads each offered version's `manifest.json` from its tarball and applies the current compatibility check; a failing version shows "Needs a newer Quilltap" with the range it asks for, and its Upgrade button is disabled.
- **`PLUGIN_AUTO_UPDATE` is removed**, with no replacement. Nothing installs by itself any more.
- A plugin module that fails to load is now recorded in the plugin initialization result's `errors`, not only logged; the installer's rollback reads it.

#### Docs: the 4.16.0 changelog moved to `docs/changes/`

- The `### 4.16.0` section is now `docs/changes/CHANGELOG_V4.16.md`, unchanged. `docs/CHANGELOG.md` holds 4.17-dev only.

#### Docs: the Refactor 4.17 specs

- **Fourteen refactor specs and their index** are in `docs/developer/features/` (`refactor-4-17.md` and `refactor-4-17-*.md`), from a whole-tree audit on 2026-12-07. They cover one plugin SDK and loader, first-party plugins built in-tree, one instance core for the server and the CLI, the CLI's surface, the profile kernel, one instance-settings store and one inheritance rule, one identity for a stored file with a Library browser, data-model leftovers, the API's contract as data, server layering, shared utilities, workspace navigation, dialogs and wording, and gates. The index records the owner's sixteen decisions, a suggested order, and what was examined and left alone. No code changed.
- **The audit's 61 bugs are filed** as #470–#530 (1 High, 25 Medium, 35 Low).
- **A runbook and a `/refactor-4-17` command** carry the set out. `docs/developer/features/refactor-4-17-runbook.md` puts the specs' 134 phases in one queue of fourteen stages, with what each row needs, the issues it closes, the choices put to the owner before each stage, the steps only the owner can take and the release rules; it is also the ledger of what has landed. `.claude/commands/refactor-4-17.md` is the procedure: one row at a time, each handed to a subagent and checked against its spec, with a stop for the owner at each stage's checkpoint, each commit on `main`, each migration and each publish. The index's "Suggested order" is now a summary of the runbook.
- `ROADMAP.md` lists the set, and `update-documentation.md` lists the new files.
