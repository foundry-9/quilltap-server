# Refactor 4.17 — One plugin SDK, one contract, one loader

**Status:** In progress (Phases 1–6 landed 2026-12-07, Phases 7 and 8 2026-12-08, Phases 9 and 10 2026-12-09; Phase 10's live pass on V4test is the owner's; follow-up Phases 11 to 15, added 2026-12-10, are open and close the spec). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Replaces `@quilltap/plugin-types` and `@quilltap/plugin-utils` with one `@quilltap/plugin-sdk` whose contract entry is the only thing the host imports, derives the manifest type from the host's Zod schema, gives every plugin an integer contract version, and puts startup load, install, upgrade and the on/off switch on one loader. Fixes #476, #477, #478, #479, #480, #481 and #482.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

A user turns a plugin off and it keeps running (#476). An upgrade that fails, including the one Quilltap runs by itself at every start, leaves the plugin uninstalled (#477). A plugin author who follows the guides gets a plugin that never appears (#478), a manifest the installer rejects although it type-checks (#480), a moderation shape the host never loads (#479), or a bundle that cannot find its own helper library once installed from npm (#482). All of these come from one cause: the contract between Quilltap and its plugins has several sources, and none of them is checked against the others.

| Fact | Where it is stated today | Disagreement |
|---|---|---|
| Manifest shape | Zod `PluginManifestSchema` (`lib/schemas/plugin-manifest.ts`, 857 lines, authoritative at load and install); generated `public/schemas/plugin-manifest.schema.json`; hand-written `PluginManifest` in `packages/plugin-types/src/plugins/manifest.ts` (289 lines) | The SDK type allows `UTILITY`, `AUTH_PROVIDER`, `category: 'UI'`, `status: 'EXPERIMENTAL'`, `fileSystem: true`, all rejected by Zod; it cannot express `EMBEDDING_PROVIDER`, `IMAGE_PROVIDER` or `API_ROUTES`, which Zod accepts. |
| Plugin interfaces | `packages/plugin-types/src/plugins/*.ts`; host copies in `lib/plugins/interfaces/` (5 files, 731 lines) | `tool-plugin.ts` and `search-provider-plugin.ts` are hand copies with their own `UniversalTool`, icon type and effect type; the host type-checks tool and search plugins against them. |
| Does a provider do images or embeddings? | Manifest flags; `capabilities.imageGeneration` / `embeddings` on the plugin object; presence of `createImageProvider` / `createEmbeddingProvider` | Nothing reads the `IMAGE_PROVIDER` flag. Ollama and the built-in embeddings plugin define a `createImageProvider` that throws. OpenRouter sets `embeddings: true` and defines `createEmbeddingProvider`, but its manifest does not declare `EMBEDDING_PROVIDER`. |
| Which Quilltap a plugin needs | `compatibility.quilltapVersion` in each manifest | All 17 bundled manifests say `>=1.7.0` to `>=2.10.0`; the curl plugin's code needs `ToolCallEffect` (4.14+). No contract version exists. |
| How a plugin module is loaded | Five require-and-extract blocks in `lib/startup/plugin-initialization.ts`; `loadPluginModule` in `lib/plugins/dynamic-loader.ts`; hot-load in `abstract-provider-registry.ts` and `moderation-provider-registry.ts` | Two copies of `loadExternalPluginModule`; "external" means `source === 'npm'` in one and "path contains `node_modules`, not `plugins/dist`" in the other. |
| Which modules the host lends to a plugin | `PEER_DEPENDENCIES` in both loader copies: `react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime` | The bundled esbuild template marks `zod` external as "provided by the main app"; the guides mark `@quilltap/plugin-utils` external. Neither is lent. |
| Reserved tool names | `BUILTIN_TOOL_NAMES` in `packages/plugin-utils/src/builtin-tools.ts` (22 names) | The host has 89 built-in tools in `BUILT_IN_TOOL_EFFECTS` (`lib/tools/effects.ts`) plus 1 entry in `FORMER_TOOL_NAMES`. The MCP plugin checks collisions against the 22. |
| Error classification | `classifyFallbackTrigger` (`lib/llm/fallback/engine.ts`) tests `APIKeyError`, `RateLimitError`, `NetworkError`, `ModelNotFoundError` from `lib/llm/errors.ts` | None of the four, nor `InvalidRequestError`, is constructed anywhere in `lib/`, `app/`, `components/` or the bundled plugins. The regexes below them do the work. Moderation refusals are already read by string code (`MODERATION_REJECTED`, `lib/services/dangerous-content/refusal.ts`). |

The published SDK also carries surface the host never loads: `ThemePlugin` (457 lines; THEME plugins are refused by `lib/themes/theme-registry.ts`), the roleplay-template types and builder (665 lines; the capability was removed in 4.2 and the builder is not even reachable from the package `exports`), the scoring types, 13 manifest capabilities that are accepted and never acted on, `renderIcon`, three legacy tool methods, eight error classes and Tailwind `colors`. With `splitting: false` in both `tsup.config.ts` files, every entry point carries its own copy of the shared code, so `PluginError` from `/common` is a different class from the root's.

The lifecycle has its own gaps. `installPluginFromNpm` (`lib/plugins/installer.ts`) runs `fs.rm` on the working install before downloading, and again on every later failure, including "requires a newer Quilltap"; `upgradePlugin` (`lib/plugins/upgrader.ts`) is that same call. `instrumentation.ts` upgrades every same-major update at each start, before plugins load. Install always takes `dist-tags.latest` and ignores the `version` its request schema accepts (`app/api/v1/plugins/route.ts`). The PUT toggle (`app/api/v1/plugins/[name]/route.ts`) only sets `plugin.enabled`; the capability registries were filled once from `getEnabledByCapability` and never look again, and `performInitialization` skips a registry's `initialize` when its list is empty, so even a forced rescan leaves a registry holding plugins that are all now off. The background-job child builds its own registries and is told about none of this.

## 2. Goal

- One package, `@quilltap/plugin-sdk`, with four entry points: `.` (the contract), `/runtime`, `/openai-compatible`, `/testing`. The host imports `.` only.
- One manifest definition: the Zod schema in the contract. `PluginManifest` is inferred from it; the JSON schema is generated from it.
- One integer, `CONTRACT_VERSION`, stamped into `manifest.json` at build with the SDK version the plugin was built against. The host refuses a plugin whose contract is missing or different, with a message that says to rebuild against `@quilltap/plugin-sdk`.
- The SDK runtime and `zod` are lent by the host to every plugin through one list, `HOST_PROVIDED_MODULES`.
- One loader, `lib/plugins/loader.ts`, with one capability table. Startup, install, upgrade, uninstall and the on/off switch all end in the same `reloadPlugins()`, and the job child is told to do the same.
- Install and upgrade never remove a working copy. Startup checks for updates and says so; the user upgrades with a click.
- One door each for reserved tool names and for error classification.
- `quilltap plugins create / validate / link`, sharing their checks with the host loader.
- Guides that match the code, and a third-party migration table.

## 3. Non-goals

- How the 17 bundled plugins are built, the in-tree build of their bundles, provider boilerplate, shared provider helpers, the network helper as a host service, per-call time limits and bundle weight: [the first-party plugins spec](refactor-4-17-first-party-plugins.md) (spec 2). This spec defines the package, the contract and the host; spec 2 moves the bundled plugins onto them. The seam is §5.11.
- The per-provider badge and default tables in `components/image-profiles/ProviderIcon.tsx` (`PROVIDER_BADGES`, `PROVIDER_DEFAULTS`) and other provider-name leaks: [the profile-kernel spec](refactor-4-17-profile-kernel.md). This spec fixes #481 only by moving the six badge sites onto the existing component.
- The generated-bundle machinery under `lib/cli-core/`, the CLI's instance resolver: [the instance-core spec](refactor-4-17-instance-core.md). The CLI's server client, `--json` envelope and command catalogue: [the CLI-surface spec](refactor-4-17-cli-surface.md).
- The `instrumentation.ts` phase table: [the layering spec](refactor-4-17-layering.md). This spec changes the body of the `plugin-updates` phase only.
- Manifest `permissions` stay what they are today: a declaration the plugin makes, shown to the user. This spec changes where they are shown, not what they do.

## 4. Known state

**Verified** (by reading on 2026-12-07 unless marked run):

- The five load blocks, the two `loadExternalPluginModule` copies, their two "external" rules and the two identical `PEER_DEPENDENCIES` sets.
- `installer.ts` removes the install directory before the download and on each failure branch; `upgrader.ts` calls it unchanged; `registry-client.ts` always takes `dist-tags.latest`; the install route never passes `version`; `checkForUpdates` reads no compatibility; the startup upgrade runs before plugin init. A failed startup upgrade shows a 7-second warning toast (`components/startup/plugin-upgrade-notifier.tsx`) that does not say the plugin was removed.
- The PUT toggle only flips the flag; the provider, tool, search, moderation and system-prompt registries hold no `enabled` check; only `findPluginRoute` (`lib/plugins/route-loader.ts`) reads the flag at use. `performInitialization` guards each registry's `initialize` with `length > 0`. `resetPluginSystem` resets neither the provider nor the moderation registry.
- `scanPlugins` scans `<cwd>/plugins/`, `<cwd>/plugins/dist/` and `<data>/plugins/npm/`, and skips any entry where `Dirent.isDirectory()` is false. Run on Node 24: a symlink to a directory reports `isDirectory() false, isSymbolicLink() true`. The guides name `plugins/installed` (`TOOL_`, `TEMPLATE_`, `SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md`) and `plugins/site/` (`PROVIDER_`, `SEARCH_PLUGIN_DEVELOPMENT.md`).
- Run (2026-12-07): `safeValidatePluginManifest` rejects each of the four SDK-legal values in #480 applied to the curl manifest. Run: Node resolution from a directory laid out like an npm install fails for `@quilltap/plugin-utils` and `zod/v4` (#482). `@quilltap/plugin-utils` is not in the host's `node_modules`.
- The host imports `@quilltap/plugin-types` in 33 non-test files and never imports plugin-utils. Jest maps both names to `packages/*/src` (`jest.config.ts`).
- The host reads `getMultipleToolDefinitions` (`lib/plugins/tool-registry.ts`, `app/api/v1/tools/route.ts`), `getToolDefinition` / `execute` (`tool-registry.ts`) and `renderIcon` (only `hasIcon` in `tool-registry.ts`'s exported state). No host code reads a plugin's `defaultBaseUrl` (the `cheap-llm.ts` hit is a local variable). `metadata.legacyNames` is read by `app/api/v1/image-profiles/route.ts` and stays.
- `qtap-plugin-mcp` has `disconnectAll()` (`connection-manager.ts`); nothing calls it when the plugin is turned off.
- There is no `quilltap plugins` command. `lib/themes/cli/index.ts` → `packages/quilltap/lib/theme-engine.generated.js` (`scripts/build-cli-theme-engine.mjs`, `--check` in `npm run lint`) is the precedent for sharing host code with the CLI.
- Install and uninstall reseed built-in prompt templates after the rescan (`reseedBuiltInPrompts`, `app/api/v1/plugins/route.ts`); the toggle does not.

**Traced, not reproduced** (each gets a failing test before its fix; strike it here if the test passes on `HEAD`):

- #477: a failed or incompatible upgrade leaves no install directory (every branch read, never run).
- #476: a toggled-off tool is still offered in a new chat; disabling both tool plugins and forcing a rescan leaves both in the tool registry.
- An upgrade's hot-load keeps the old module ("already registered, skipping" in `hotLoadProviderPluginBase`); masked today by the forced rescan that follows.
- The npm registry's full packument (`Accept: application/json`, as `registry-client.ts` sends) carries custom `package.json` fields of every version. §5.6 relies on it; check against the registry before Phase 8, and fall back to reading each candidate's tarball manifest if it does not.

## 5. Design

### 5.1 The package

`packages/plugin-sdk/`, published as `@quilltap/plugin-sdk`, version `1.0.0`. Built for publishing with tsup (CJS + ESM + `.d.ts`), as the two packages it replaces are. Peer dependencies: `zod` `^4` (required), `openai` `^7` (optional, for `/openai-compatible` only). The three non-contract entries import shared code from the contract **by the package name** (`import … from '@quilltap/plugin-sdk'`), never by a relative path, and tsup marks the name external; so there is one copy of the contract in a process, and the `splitting: false` duplication goes.

| Entry | Exports | Who imports it |
|---|---|---|
| `.` (the contract) | Every plugin interface (§5.3); the provider, LLM-message and tool types; `PluginManifestSchema`, `PluginManifest` (`z.output`), `PluginManifestInput` (`z.input`), `validateManifest`, `safeValidateManifest`; `CONTRACT_VERSION`, `SDK_VERSION`, `stampManifest`, `stampPackageJson`, `assessContract`; `HOST_PROVIDED_MODULES`; `CAPABILITY_EXPORTS` and `checkExportShape`; `PLUGIN_ERROR_CODES`; the host-services contract (`QuilltapHostServices`, `provideHostServices`, `readHostServices`, `withdrawHostServices`); `isLocalEmbeddingProvider`. No React, no Tailwind, no Node built-ins. | The host (only this entry), plugins, the kit |
| `/runtime` | `createPluginLogger`, `createConsoleLogger`, `createNoopLogger`, `getQuilltapVersion`, `getQuilltapUserAgent`, request budgets and transport helpers, tool parsers and converters, text-tool parsers, `createSystemPromptPlugin`, `validateSystemPromptPlugin`, `rewriteLocalhostUrl`, `ModerationRejectionError`, `pluginError(code, message, options)`, `isReservedToolName` (§5.8), `assertFiniteEmbedding` | Plugins |
| `/openai-compatible` | `OpenAICompatibleProvider` (the only file that may import a third-party package, as today's rule in `workflow.md` says of plugin-utils) | Plugins |
| `/testing` | `createTestHost()` (provides and withdraws fake host services, captures log lines, answers `isReservedToolName`), `checkExportShape` re-exported, `loadManifest(dir)` | Plugin tests, the kit |

`.` is the contract; there is no `./contract` alias, so it has one spelling. `SDK_VERSION` is generated from `package.json` by `scripts/generate-version.mjs` (moved from plugin-utils). A unit test holds the package major equal to `CONTRACT_VERSION`: a breaking change to anything a plugin can import is a new contract.

The host reaches the source, not a published copy: `tsconfig.json` `paths` maps `@quilltap/plugin-sdk` to `packages/plugin-sdk/src/index.ts`, and `jest.config.ts` maps the name the same way. An ESLint `no-restricted-imports` rule forbids `@quilltap/plugin-sdk/*` (any subpath) and the two old names in `lib/`, `app/`, `components/`, `proxy.ts` and `instrumentation.ts`.

### 5.2 `HOST_PROVIDED_MODULES` and the lent copy

```ts
export const HOST_PROVIDED_MODULES = [
  '@quilltap/plugin-sdk', '@quilltap/plugin-sdk/runtime', '@quilltap/plugin-sdk/openai-compatible',
  'zod',            // and every 'zod/…' subpath
] as const;
```

Lent today: `react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime`. Contract 1 has no React surface (`renderIcon` goes), so React leaves the list at the clean break (Phase 8); until then it stays lent to contract-0 plugins. `/testing` is never lent.

One rule for every plugin, bundled or installed: a request for a listed module resolves to the host's copy **before** normal resolution, not as a fallback. The host's copy of the three SDK entries is a generated CommonJS build at `plugins/dist/_sdk/{index,runtime,openai-compatible}.js`, written by `scripts/build-plugin-sdk-host-copy.mjs` (esbuild from the root, `zod` and the SDK name external, unminified) and checked by `--check` in `npm run lint`, on the theme-engine pattern. It lives under `plugins/dist/` because that directory already ships in the standalone tarball and both Docker images, and the scanner ignores names that are not `qtap-plugin-*`. `/openai-compatible` resolves `openai` from the app's `node_modules`. `zod` resolves to the app's own. The host's compiled-in contract and the lent `index.js` are two copies in one process; nothing needs their identity, because host services travel on `globalThis` and errors are classified by string code.

The create template's esbuild config marks `HOST_PROVIDED_MODULES` and Node built-ins external. `validate` warns when a bundle contains the runtime inline (the runtime entry carries a unique marker constant).

### 5.3 What contract 1 keeps and deletes

Each row was re-checked against the host loader on 2026-12-07.

| Surface (contract 0) | Host reads it? | Contract 1 |
|---|---|---|
| `TextProviderPlugin`, flat, about 30 members | Yes, through `provider-registry.ts` and five direct sites | Reshaped as `ProviderPlugin` (below) |
| `LLMProviderPlugin`, `LLMProvider`, `ImageGenProvider` aliases | Type alias only | Deleted |
| `renderIcon`, `IconProps` (provider, tool) | `hasIcon` in tool-registry state | Deleted; `hasIcon` reads `icon` |
| `defaultBaseUrl`; `colors` on provider, search and moderation metadata and in manifest `providerConfig` / `searchProviderConfig` / `moderationProviderConfig` | `colors` only by the two wizard steps of #481 | Deleted |
| `ProviderCapabilities.chat / imageGeneration / embeddings` | Served to the UI by `/api/v1/providers` | Derived by the host from sub-object presence; the API response keeps its shape. `webSearch`, `toolUse`, `samplingParameters` move into `text.capabilities` |
| `ThemePlugin` and theme types; THEME capability | Refused | Deleted |
| `RoleplayTemplatePlugin`, its types, plugin-utils builder | No | Deleted |
| `ScoringProviderPlugin`, `ScoringProvider`, scoring types | No (#479) | Deleted |
| `ModerationProviderPlugin` (marked deprecated) | Yes, export `moderationPlugin` | Kept, deprecation removed |
| `getToolDefinition`, `execute`, `getMultipleToolDefinitions` | Yes, legacy branches | Deleted with their host branches |
| `validateInput(input)` | Yes | `validateInput(input, toolName)`; a multi-tool plugin can tell which tool it is validating |
| `PluginError`, `ApiKeyError`, `ProviderApiError`, `RateLimitError`, `ConfigurationError`, `ModelNotFoundError`, `AttachmentError`, `ToolExecutionError` | No | Deleted; `PLUGIN_ERROR_CODES` (§5.9) |
| `ModerationRejectionError` | By code and name | Kept, in `/runtime` |
| `BUILTIN_TOOL_NAMES`, `getBuiltinToolNames` | No | Deleted; `isReservedToolName` (§5.8) |
| `__injectCoreLoggerFactory`, `__clearCoreLoggerFactory`, `__injectQuilltapVersion`, `__clearQuilltapVersion`, `convertOpenAIToAnthropicFormat`, `convertOpenAIToGoogleFormat` | No | Deleted |
| `PLUGIN_TYPES_VERSION`, `PLUGIN_UTILS_VERSION` | No | `SDK_VERSION` |
| 22 manifest capabilities | 8 loaded | `LLM_PROVIDER`, `EMBEDDING_PROVIDER`, `IMAGE_PROVIDER`, `TOOL_PROVIDER`, `SEARCH_PROVIDER`, `MODERATION_PROVIDER`, `SYSTEM_PROMPT`, `API_ROUTES` |
| Manifest `compatibility` (whole object), `functionality`, `frontend`, `styling`, `typescript`, `hooks`, `components`, `models`, `authProviderConfig`, `themeConfig`, `sandboxed`, `requires`, `peerDependencies`, `requiresRestart` | `compatibility`, `typescript`, `requiresRestart` and one log line | Deleted; `contract` and `sdkVersion` added (§5.4) |
| A plugin may add optional `dispose(): Promise<void>` | — | New on every capability export: called when the plugin leaves a registry (off, uninstalled, replaced) |

**`TextProviderPlugin` is reshaped now.** Every third-party plugin rebuilds at this break anyway, so splitting it later would cost a second break. The split also settles "does this provider do images" with one answer: a sub-object is present or it is not, and the manifest flag must agree.

```ts
interface ProviderPlugin {
  metadata: ProviderMetadata;          // contract-0 members minus colors
  config: ProviderConfigRequirements;
  icon?: PluginIconData;
  validateApiKey(apiKey: string, baseUrl?: string): Promise<boolean>;
  dispose?(): Promise<void>;
  text?: {                             // LLM_PROVIDER
    createProvider; capabilities; attachmentSupport; getAvailableModels;
    getModelInfo?; getModelCatalog?; messageFormat?; charsPerToken?; defaultContextWindow?;
    cheapModels?; thinkingTurnRule?; getProviderOptionsSchema?; modelManagement?;
    tools?: { format?; formatTools?; parseToolCalls?; hasTextToolMarkers?; parseTextToolCalls?; stripTextToolMarkers? };
  };
  image?: { createProvider; getModels?; getConstraints?; getOptionsSchema? };   // IMAGE_PROVIDER
  embedding?: { createProvider; getModels? };                                    // EMBEDDING_PROVIDER
}
```

Member types are unchanged from contract 0; only their place and the image and embedding names (`createImageProvider` → `image.createProvider`, `getImageGenerationModels` → `image.getModels`, `getImageProviderConstraints` → `image.getConstraints`, `getImageProviderOptionsSchema` → `image.getOptionsSchema`, `getEmbeddingModels` → `embedding.getModels`, `toolFormat` → `text.tools.format`) change. The `providerRegistry` function names and the `/api/v1/providers` and `/api/v1/image-profiles` response shapes do not change; their bodies read the new places. The direct readers that move: `lib/tools/almanack/phase2-machinery.ts`, `lib/tools/plugin-tool-builder.ts`, `lib/plugins/abstract-provider-registry.ts`, `lib/plugins/provider-validation.ts`, `lib/services/chat-message/turn-tools.service.ts`.

Two provider facts are stated in contract 1 because [the profile-kernel spec](refactor-4-17-profile-kernel.md) reads them. The manifest's `providerConfig` gains `runsLocally?: boolean` (default `false`); the Ollama and llama.cpp manifests declare `true` when spec 2 moves them, and the host's list of local provider names goes in that spec. And a provider whose `requiresApiKey` is `false` is called with `''` as its key by every host caller: text, image, embedding and key check alike.

Export names stay as they are: `plugin` for provider, tool, search and system-prompt plugins, `moderationPlugin` for moderation (so OpenAI and NanoGPT can carry both). One module provides one of the families provider, tool, search or system prompt; `validate` reports a module that declares two.

### 5.4 The contract version and the stamps

`CONTRACT_VERSION = 1` lives in `packages/plugin-sdk/src/contract/version.ts`. At build, a plugin's build script calls `stampManifest(manifest)` and `stampPackageJson(pkg)`, which write:

- `manifest.json`: `"contract": 1`, `"sdkVersion": "<SDK_VERSION it compiled against>"`.
- `package.json`: `"quilltap": { "contract": 1, "sdkVersion": "…" }`, so a registry listing can be judged without downloading a tarball (§5.6).

`assessContract(manifest, hostSdkVersion = SDK_VERSION)` answers `{ ok: true }` or one of:

| Code | When | Message (the wording may take the house voice; the package name and contract number must appear) |
|---|---|---|
| `CONTRACT_MISSING` | no `contract` | "`<name>` was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1)." |
| `CONTRACT_MISMATCH` | `contract !== CONTRACT_VERSION` | "`<name>` was built for plugin contract N; this Quilltap loads contract 1. Rebuild it against @quilltap/plugin-sdk 1.x." (or "Update Quilltap." when N is higher) |
| `SDK_TOO_NEW` | `sdkVersion` above the host's within the same major | "`<name>` needs @quilltap/plugin-sdk X; this Quilltap provides Y. Update Quilltap." |

The scan, the installer, the update check and `validate` all call it; the message is shown on the plugin's card as its load error. `compatibility.quilltapVersion`, `quilltapMaxVersion`, `isPluginCompatible` and its three callers go.

### 5.5 One loader and the capability table

`lib/plugins/loader.ts` owns every plugin `require`. Module loading with lending lives in `lib/cli-core/plugins/load-module.ts` so the CLI kit bundles the same code (§5.10). The table:

| Capability | Export | Shape check | Registry (always re-initialised, empty list included) | Hot-loadable |
|---|---|---|---|---|
| `LLM_PROVIDER` | `plugin` | `text` present | `providerRegistry` | yes |
| `EMBEDDING_PROVIDER` | `plugin` | `embedding` present | `providerRegistry` | yes |
| `IMAGE_PROVIDER` | `plugin` | `image` present | `providerRegistry` | yes |
| `TOOL_PROVIDER` | `plugin` | `getToolDefinitions`, `executeByName`, `validateInput`, `formatResults` | `toolRegistry` | yes |
| `SEARCH_PROVIDER` | `plugin` | `executeSearch`, `formatResults` | `searchProviderRegistry` | yes |
| `MODERATION_PROVIDER` | `moderationPlugin` | `moderate` | `moderationProviderRegistry` | yes |
| `SYSTEM_PROMPT` | `plugin` | `prompts` | `systemPromptRegistry`, then `reseedBuiltInPrompts` | yes |
| `API_ROUTES` | none (manifest `apiRoutes`) | handler files exist | `pluginRouteRegistry` | yes |

`CAPABILITY_EXPORTS` and `checkExportShape` (the first three columns) are contract facts and live in the SDK; the registry column is host-only. A provider sub-object present without its flag is ignored with a warning; a flag without its sub-object is a load error.

Functions:

- `loadPluginModule(plugin)`: the one require. External rule: every plugin except `source === 'included'` gets the require-cache cleared before load; every plugin gets the lending resolver. Modules are cached by `pluginPath` + version, so a toggle re-uses a loaded module and an upgrade loads the new one.
- `syncRegistries()`: for each row, collect the exports of enabled plugins that declare it, call the registry's `initialize(list)` even when empty, call `dispose()` on modules that left, and return per-plugin load errors.
- `reloadPlugins()`: recover interrupted installs (§5.6), scan, `applyStoredPluginEnablement`, `pluginRegistry.initialize`, `syncRegistries`, then tell the job child. `initializePlugins()` stays the idempotent startup entry and calls the same code; `initializePlugins(true)` callers move to `reloadPlugins()`.

Deleted: the five blocks, `lib/plugins/dynamic-loader.ts`, `hotLoadProviderPluginBase` and the three `hotLoad*` functions, the installer's hot-load calls, `pluginRequiresRestart`, the `requiresRestart` result field and the UI's "restart required" text, and `validatePluginSecurity`'s startup warnings (the declared `permissions` are shown on the plugin's card and in the install result instead).

**The on/off switch** (#476): the PUT handler saves through `persistPluginEnablement`, then calls `reloadPlugins()`. `settleDeferredPluginEnablement` ends in `syncRegistries()`. The job child gets a new parent-to-child message, `{ type: 'plugins-changed' }` (`lib/background-jobs/ipc-types.ts`), sent through the processor host after every reload; the child answers it with its own `reloadPlugins()` behind its existing readiness gate. Install, upgrade and uninstall send it too (today the child never learns of an install). The rule in `platform.md` ("Plugin on/off state") gains one sentence: a switch takes effect through `reloadPlugins()`, in both processes.

**Plugin sources** become `'included'` (`plugins/dist/`), `'npm'` (`<data>/plugins/npm/`) and `'linked'` (`<data>/plugins/dev/`, new, `getDevPluginsDir()` in `lib/paths.ts`). In the dev folder only, an entry that is a symlink to a directory counts (#478). The legacy scan of `<cwd>/plugins/` top level and the `'git'` / `'manual'` sources go; `registry.ts`'s `scope`, derived from a `plugins/site` path that no longer exists, goes with them.

### 5.6 Install, upgrade and update checks

Install and upgrade are one function, `installPlugin(packageName, { version? })` in `installer.ts`:

1. Read the packument. Pick `version` if given, else the newest version whose `package.json` `quilltap` stamp passes `assessContract`. Newer versions that fail are reported, not offered.
2. Download the tarball and extract it into `<npm>/.staging/<dir>-<random>/node_modules/<pkg>/`.
3. In staging: the package name matches, `manifest.json` parses, `safeValidateManifest` passes, `assessContract` passes, the main file exists. Any failure deletes the staging folder and returns the error. The working install is untouched.
4. Swap: rename `<npm>/<dir>` to `<npm>/.previous/<dir>` (if present), then rename staging to `<npm>/<dir>`. Both are renames in one directory.
5. `reloadPlugins()`. If the plugin has a load error, roll back: remove the new folder, rename `.previous/<dir>` back, `reloadPlugins()` again, return "Kept version X: <error>".
6. On success delete `.previous/<dir>`, update `registry.json`, return the version.

At the start of every `reloadPlugins()`, a leftover `.previous/<dir>` means a swap was interrupted: it is restored over whatever is at `<dir>`, and leftover `.staging/` folders are deleted. The scanner already ignores both (names must start `qtap-plugin-` or `@`).

`registry-client.ts`'s `installPackageFromRegistry` takes the version and a target folder; the install route passes `version` through. Until Phase 8 the stamp does not exist, so step 1 takes `version` or `latest` and step 3's check is today's `isPluginCompatible`; the safe swap and rollback apply from Phase 1.

**Notify, upgrade on click.** The `plugin-updates` startup phase stops installing. It runs `checkForUpdates()` once, after plugin init and without holding startup, and only when npm-installed plugins exist. `startupState.setPluginUpgrades` becomes `setPluginUpdateCheck({ checkedAt, available, needsNewerQuilltap })`; `GET /api/v1/system/plugins?action=upgrades` returns it; the notifier shows one toast that updates are available, linking to Settings > Plugins > Upgrades. The Upgrades view (`components/settings/plugins-tab.tsx`) already lists updates and installs on click; it gains a "needs a newer Quilltap" line for versions that fail the stamp. `PLUGIN_AUTO_UPDATE` is removed: nothing installs by itself any more, and the check is the same read the Upgrades view makes.

### 5.7 The legacy path, and only for the transition

`lib/plugins/legacy-contract.ts` holds, frozen: a copy of today's Zod schema, `isPluginCompatible`, and `adaptFlatProviderPlugin(flat): ProviderPlugin`. The scan sends a manifest with no `contract` field there. From Phase 5 to Phase 8 it accepts any source; from Phase 8 only `'included'`; Phase 9 deletes the file. Nothing else in the host may import it (grep-test).

### 5.8 Reserved tool names

`lib/tools/reserved-names.ts` exports `RESERVED_TOOL_NAMES` as a plain list and `isReservedToolName(name)`. A unit test holds the list equal to the keys of `BUILT_IN_TOOL_EFFECTS` plus the keys of `FORMER_TOOL_NAMES`; keeping it a plain list keeps the CLI kit's bundle small. The tool registry drops any plugin tool whose name is reserved, when it gathers definitions, and records it as that plugin's registry error (shown on the card). The host also provides `isReservedToolName` as a new host service (a new field and key on `QuilltapHostServices`, per the wire-format rule in `workflow.md`), which `/runtime` exposes so a plugin with dynamic tools (MCP) can rename before it collides. `tools-and-consoles.md` gets the rule.

### 5.9 Error classification by code

`PLUGIN_ERROR_CODES = { MODERATION_REJECTED, AUTH, RATE_LIMIT, MODEL_NOT_FOUND, NETWORK }` in the contract. `pluginError(code, message, { cause, retryAfterMs })` in `/runtime` makes an `Error` carrying `.code`. `classifyFallbackTrigger` reads `.code` first (after the refusal check), then the existing patterns. `APIKeyError`, `RateLimitError`, `NetworkError`, `ModelNotFoundError` and `InvalidRequestError` leave `lib/llm/errors.ts`. `refusal.ts` takes its constant from the contract. Plugins that set no code are classified as today.

### 5.10 The `quilltap plugins` kit

Shared code in `lib/cli-core/plugins/`: `load-module.ts` (lending resolver), `check.ts` (manifest, contract, export shape per capability, tool definitions and effects), `templates/`. The host loader imports it; the CLI gets it as `packages/quilltap/lib/plugin-kit.generated.js`, through spec 3's generator if that has landed, otherwise through `scripts/build-cli-plugin-kit.mjs` on the theme-engine pattern (with `--check` in lint), which spec 3 then absorbs. Commands are registered in `packages/quilltap/bin/quilltap.js` beside `themes`, in `packages/quilltap/lib/plugin-commands.js`.

| Verb | Does |
|---|---|
| `plugins create <tool\|provider\|search\|moderation\|system-prompt> [dir] [--name x]` | Writes `package.json` (devDependencies `@quilltap/plugin-sdk`, `zod`, `esbuild`, `typescript`; scripts `build`, `test`, `validate`), `manifest.json`, `tsconfig.json`, `build.mjs` (esbuild with `HOST_PROVIDED_MODULES` and Node built-ins external, then both stamps), `src/index.ts` (the minimal export of that kind; a tool declares `getToolEffects`), `test/plugin.test.mjs` (`node --test` against the built bundle with `/testing`'s `createTestHost`), `README.md`. |
| `plugins validate [dir]` | Errors: manifest against the schema (with paths); `assessContract`; `package.json` stamp equals the manifest's (skipped when the directory has no `package.json`, as a bundled plugin has none after the first-party plugins spec); main file exists; load through `load-module.ts`, lending from the plugin's own `node_modules` (inside a Quilltap checkout, from `plugins/dist/_sdk/` and the root `node_modules`); `checkExportShape` per declared capability; provider flags agree with sub-objects; one family per module; a tool plugin's `getToolDefinitions(defaultConfig)` returns definitions with unique, non-reserved names. Warnings: a tool with no declared effect (it counts as `write` and is withheld from read-only turns); the runtime bundled inline. Prints the declared permissions. Exit 1 on any error. |
| `plugins link <dir> [--force]` / `plugins unlink <name>` | Validates first, then makes `<data>/plugins/dev/<dir-name>` a symlink (a junction on Windows) to the folder, for the instance the CLI resolves. If that instance's server is running, asks it to reload (`POST /api/v1/plugins?action=reload`, a new action calling `reloadPlugins()`); otherwise it loads at the next start. A Docker instance needs the folder bind-mounted into `plugins/dev/` instead; the guides say so. |
| `plugins ls`, `plugins check`, `plugins upgrade [name] [--version v]` | Server verbs over the API (list, update check, the §5.6 install). Added in Phase 10, on spec 4's server client and catalogue. |

### 5.11 The seam with spec 2, and how the tree stays green

- Spec 2 can start once **Phase 5** has landed: the SDK source is in the tree, the lent copy exists, and the host loads a stamped contract-1 bundled plugin and an unstamped contract-0 one side by side.
- Until a bundled plugin moves, it keeps building against `@quilltap/plugin-types` 2.16.0 and `@quilltap/plugin-utils` 3.1.0 from its own `node_modules`. `packages/plugin-types` and `packages/plugin-utils` stay in the tree, frozen (no edits, no bumps, no publishes) only because Jest maps the old names to their sources for the bundled plugins' tests. If spec 2 replaces per-plugin installs before every plugin has moved, its `scripts/build-plugins.ts` aliases the old names to those frozen sources, never to the SDK, whose surface differs.
- Host-service keys do not change, so a contract-0 bundle's own copy of plugin-utils keeps finding the host logger and version.
- Spec 2 adds `EMBEDDING_PROVIDER` to OpenRouter's manifest when it moves it, and wires MCP's `disconnectAll` into `dispose`.
- **Phase 9** waits for spec 2's last plugin move.

### 5.12 Documentation, CLAUDE.md and the human's steps

- Guides rewritten for contract 1 and pointed at the kit: `PROVIDER_`, `TOOL_`, `SEARCH_`, `SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md`, `PLUGIN_MANIFEST.md` (generated tables from the schema where possible), `PLUGIN_INITIALIZATION.md` (no "Transpile" step; THEME refused), `plugins/README.md`, `plugins/LLM-PROVIDER-GUIDE.md`, `lib/plugins/README.md`, `lib/plugins/SUMMARY.md`. `TEMPLATE_PLUGIN_DEVELOPMENT.md` is deleted. The tool guide documents `getToolEffects`. `packages/plugin-sdk/README.md` carries the migration table below. `.claude/commands/update-documentation.md` follows.
- `CLAUDE.md`, Hard stops: the `packages/` bullet becomes "bump the version (the SDK by semver when what it publishes changes, a new major only with a new `CONTRACT_VERSION`; the CLI is synced by `update_version.sh`); both publish at release; never `npm publish` by hand". `workflow.md`: "`packages/` changes" says the same; "plugin-utils keeps third-party SDKs behind one entry point" becomes the SDK's `/openai-compatible` rule; "What the host gives a plugin" names the SDK paths and adds the contract rules (version, stamps, lent modules, capability table).
- `release.yml` gains a job that builds `packages/plugin-sdk` and publishes it when its version is not yet on npm.
- **Human-only:** the first `npm publish` of `@quilltap/plugin-sdk` (claiming the name), and `npm deprecate @quilltap/plugin-types` / `@quilltap/plugin-utils` with a message naming the new package.

**Moving a third-party plugin to contract 1** (for the guides):

| Was | Now |
|---|---|
| `@quilltap/plugin-types` (types) and `@quilltap/plugin-utils` (helpers) | `@quilltap/plugin-sdk` as a devDependency; import from `@quilltap/plugin-sdk` and `/runtime` |
| Bundle your own copy, or mark the packages external and hope | Mark `HOST_PROVIDED_MODULES` external; Quilltap lends them. `zod` is now lent, so hand-written input validation can use it |
| `compatibility.quilltapVersion` | Delete it; the build stamps `contract` and `sdkVersion` (`stampManifest`, `stampPackageJson`) |
| A tool's `validateInput(input)` | `validateInput(input, toolName)` |
| `renderIcon`, `colors` | `icon` (`PluginIconData`) |
| Legacy tool methods (`getToolDefinition`, `execute`, `getMultipleToolDefinitions`) | `getToolDefinitions` + `executeByName` |
| Undeclared tool effects | `getToolEffects` for every tool |
| Copying into `plugins/installed` or `plugins/site` | `quilltap plugins link <dir>` |
| Hand-rolled tests | `node --test` with `@quilltap/plugin-sdk/testing`, then `quilltap plugins validate` |

## 6. Phases

1. **Safe install and upgrade; notify instead of auto-upgrade** (#477). `installer.ts`, `registry-client.ts`, `upgrader.ts`, `version-checker.ts`, `instrumentation.ts` (`plugin-updates` body), `lib/startup/startup-state.ts`, `app/api/v1/system/plugins/handlers.ts`, `components/startup/plugin-upgrade-notifier.tsx`, `app/api/v1/plugins/route.ts` (`version`), `components/settings/plugins-tab.tsx`. §5.6 with today's compatibility check; rollback uses `initializePlugins(true)` until Phase 4. Verified by the installer tests (§7) and on V4test. Not behaviour-neutral. CHANGELOG (`PLUGIN_AUTO_UPDATE` removed), `help/plugins.md` (Upgrades, startup notice).
2. **The switch applies at once** (#476). `[name]/route.ts`, `plugin-initialization.ts` (always initialise every registry; `resetPluginSystem` also resets the provider and moderation registries), `enablement.ts`, `ipc-types.ts`, `child-entry.ts`, the processor host. Uses `initializePlugins(true)` plus the reseed and the child message; Phase 4 replaces the mechanism. `help/plugins.md:49` becomes true. Not neutral.
3. **Author-facing fixes that need no SDK** (#478, #482, #481). `manifest-loader.ts` and `lib/paths.ts` (dev folder, symlinks there); one lent-module constant in `dynamic-loader.ts` used by both loader copies, with `zod` added; the five guides' local-test step and esbuild externals (bundle `@quilltap/plugin-utils`); `getToolEffects` in the tool guide; the six badge sites (`EmbeddingProviderStep.tsx`, `ImageProviderStep.tsx`, `ProviderSelectionStep.tsx`, `ApiKeyEntryStep.tsx`, `ModelSelectionStep.tsx`, `QuickSetup.tsx`) onto `ProviderIcon` with plugin icon data and a neutral `qt-*` badge class. Not neutral.
4. **One loader** (§5.5). New `lib/plugins/loader.ts`, `lib/cli-core/plugins/load-module.ts`; delete `dynamic-loader.ts`, the five blocks, the hot-load functions; the installer, toggle, child and settle paths call `reloadPlugins()`; sources become three; the `<cwd>/plugins/` scan goes. Needs Phases 1–2. Behaviour-neutral except the legacy scan root and `dispose`; the existing plugin tests are the proof.
5. **The SDK in the tree; the host on the contract** (§5.1–§5.4, §5.7). New `packages/plugin-sdk/`, `scripts/build-plugin-sdk-host-copy.mjs`, `plugins/dist/_sdk/`; `lib/schemas/plugin-manifest.ts` and `scripts/generate-plugin-manifest-schema.ts` read the contract (the generator gains `--check` in lint); delete `lib/plugins/interfaces/`; `DeclaredToolCallEffect` becomes an alias of `ToolCallEffect`; the 33 importers move; `tsconfig.json`, `jest.config.ts`, the ESLint rule; `legacy-contract.ts`; the provider reshape in `provider-registry.ts` and the five direct readers; legacy tool branches out of `tool-registry.ts` and `app/api/v1/tools/route.ts`. Fixes #479 and #480 in source (published in Phase 8). Neutral for every plugin in the tree: all load through the legacy path. **Unblocks spec 2.**
6. **Reserved names and error codes** (§5.8, §5.9). `lib/tools/reserved-names.ts`, `tool-registry.ts`, `lib/plugins/host-services.ts`, `engine.ts`, `lib/llm/errors.ts`, `refusal.ts`. Not neutral: a colliding plugin tool is now refused. `tools-and-consoles.md`.
7. **The kit** (§5.10, first three verbs). `lib/cli-core/plugins/`, the generated bundle, `packages/quilltap/lib/plugin-commands.js`, `bin/quilltap.js`, the `reload` action, `packages/quilltap/README.md`. The CLI version is synced, not hand-published.
8. **Publish and break cleanly.** **Stop for the human:** first `npm publish` of `@quilltap/plugin-sdk` 1.0.0, then continue. `release.yml` job; the legacy path narrowed to `'included'`; React leaves the lent set; `version-checker.ts` and step 1 of §5.6 read the stamp (confirm the packument item in §4 first); a CI job runs `plugins create tool`, installs the published SDK, builds, runs the template's tests and `plugins validate`; guides, migration table, `CLAUDE.md`, `workflow.md`, `platform.md`, `help/plugins.md`. **Stop for the human** again: `npm deprecate` of the two old names. Not neutral: every third-party plugin must be rebuilt (owner decision 2); the CHANGELOG says so at the top of the release.
9. **Remove the transition** (needs spec 2 finished). Delete `legacy-contract.ts`, `packages/plugin-types/`, `packages/plugin-utils/`, the root dependency on `@quilltap/plugin-types`, the Jest mappings and any alias spec 2 added; CI runs `plugins validate` on every bundled plugin. Neutral.
10. **Server verbs** (needs spec 4's server client and catalogue). `plugins ls / check / upgrade`, write-classed in the catalogue.

**Follow-up phases (added 2026-12-10, owner): the plugin issues filed during Phases 1 to 10, fixed before 4.17.0.** Each issue's body names its symptom and fix site; the phase is those fixes and their tests, and nothing beyond them.

11. **The Plugins page says what is true.** #573 (the "restart needed" note and the plugin kinds that no longer exist), #586 (a plugin that failed to load is shown as failed, with its error, not as on), #587 (an update check that could not reach npm says so, and is not "up to date"), #577 (a distinct message when only `package.json` lacks the stamp; "Upgrades (N)" counts installable versions only).
12. **Version choice.** #576: semver prerelease precedence in `lib/utils/semver.ts` and `published-versions.ts`; an install with no version that would replace a newer installed version is refused with the reason, and an explicit version still installs.
13. **Saved settings reach the plugin.** #578 (a tool's saved configuration is looked up by its owning plugin from the tool registry); #579 (a search provider is given its base URL from the search profile, else the manifest's default).
14. **Loader leftovers.** #581 (plugin API route handlers load through `loadPluginModuleFile`; the session call goes), #582 (`validatePluginSecurity`'s startup warnings and `UpgradeResult.requiresRestart` go), #588 (`lib/plugins/upgrader.ts`, which has no production caller, is deleted), #600 (`quilltap plugins unlink` reports its reload in its own words: absent is success).
15. **Plugin SDK 1.1.0.** #574 (the runtime marker survives bundling; the kit's inline-SDK check is simplified), #580 (`createSystemPromptPlugin` keeps `dispose`; `OpenAICompatibleProvider` maps HTTP statuses to `PLUGIN_ERROR_CODES`; the kit's provider template sets codes and time limits), #575 (the README says the `quilltap plugins` kit needs Quilltap 4.17 or later). `packages/plugin-sdk` goes to 1.1.0 and `CONTRACT_VERSION` stays 1; the committed host copy and every bundled plugin are rebuilt; a plugin built against 1.0.0 still loads. The release publishes the new version; nothing is published by hand. After Phase 14.

No phase touches the database schema, exports or backups: `plugin_configs` is unchanged.

## 7. Tests and gates

- Phase 1: `__tests__/unit/lib/plugins/installer-staged.test.ts` — each failure step leaves the install directory as it was; a load failure after the swap rolls back; an interrupted swap is restored; an explicit `version` is installed. `version-checker.test.ts`: the startup check installs nothing. `upgrader.test.ts` drops its installer mock for the real staged path.
- Phase 2: `__tests__/unit/lib/plugins/plugin-toggle-live.test.ts` — the PUT handler turns curl off and the tool registry loses it; turning off both tool plugins empties the registry; a plugin off at start turned on registers; the child is sent `plugins-changed`.
- Phase 3: `manifest-loader` test with a symlinked plugin in a temp dev folder; a lent-module test that a plugin at an npm-shaped path resolves `zod`; a component test that every badge site renders with a class, not an inline style.
- Phase 4: `__tests__/unit/lib/plugins/loader.test.ts` (table rows, cache by version, `dispose`); grep-test `plugin-loader-chokepoint.test.ts`: only `load-module.ts` touches `Module._resolveFilename`, and only `loader.ts` calls `getEnabledByCapability` or a registry's `initialize`.
- Phase 5: SDK tests move from `__tests__/unit/plugins/plugin-utils-sdk-free-entries.test.ts` and `host-services-contract.test.ts` to the SDK's rules; new `sdk-surface.test.ts` (export list per entry, snapshot), `sdk-version-major.test.ts`, a grep-test that non-contract SDK entries import the contract by name only, a test that every manifest the inferred type accepts passes the schema (the #480 regression), a fixture exporting only `scoringPlugin` fails `checkExportShape` (the #479 regression), `legacy-contract.test.ts` (flat provider adapts; stamped manifest bypasses it); `generate-plugin-manifest-schema.ts --check` and `build-plugin-sdk-host-copy.mjs --check` in lint; the ESLint import rule.
- Phase 6: `reserved-names.test.ts` (list equals effects ∪ former names); tool-registry refuses a colliding name; `engine` tests classify each code.
- Phase 7: `packages/quilltap/lib/__tests__/plugin-commands.test.js` against fixtures in `__tests__/fixtures/plugins/` (one good plugin per kind, plus the #479, #480, undeclared-effect, two-family and inline-runtime cases); `plugin-kit.generated.js --check` in lint.
- Phase 8: `assessContract` cases; the CI sample-plugin job. Phase 9: a grep-test that `@quilltap/plugin-types` and `@quilltap/plugin-utils` appear nowhere outside `docs/` and the CHANGELOG.
- By hand on V4test after Phases 2, 5 and 8: turn curl off and on and watch `GET /api/v1/tools`; turn a provider off and watch `GET /api/v1/providers`; link a `plugins create` output and see it load; after Phase 8, link an unstamped build and read the refusal on its card.

## 8. Decisions

**Decided by the owner (2026-12-07):**

1. Bundled plugins are built in-tree against the SDK source and get the SDK runtime from the host at load. The SDK publishes at release, like the CLI. One sample plugin built against the published package, and `quilltap plugins validate` in CI, keep the public contract honest.
2. One `@quilltap/plugin-sdk` with `contract`, `runtime`, `testing` and `openai-compatible` entry points. `@quilltap/plugin-types` and `@quilltap/plugin-utils` are deprecated on npm at once, with no shim major; the host accepts only the new contract version, so every third-party plugin must be rebuilt.
3. Plugin updates: startup only checks; Settings > Plugins shows an update and the user installs it with a click (or `quilltap plugins upgrade`). The failed-upgrade bug is fixed regardless.

**Decided by the owner (2026-12-10), for the follow-up phases:**

- The thirteen open plugin issues are fixed before 4.17.0, as Phases 11 to 15.
- Phase 12: an install with no version that would downgrade is refused, not confirmed.
- Phase 14: the uncalled upgrader module is deleted, not wired in.
- Phase 15: the SDK becomes 1.1.0; the contract stays 1.

**Settled in this spec:**

- The contract is the package root `.`, with no `./contract` alias: one spelling for the only entry the host imports. (Before Phase 5.)
- `TextProviderPlugin` is reshaped into `text` / `image` / `embedding` now, because a later split would be a second break for every third-party provider. (Before Phase 5.)
- `CONTRACT_VERSION` equals the SDK's major version, held by a test, because the runtime is lent and any runtime break is a plugin break. (Before Phase 5.)
- The lent SDK is a committed, lint-checked build under `plugins/dist/_sdk/`, because that directory already ships everywhere and dev needs no build step. (Before Phase 5.)
- `HOST_PROVIDED_MODULES` is the SDK's three runtime entries and `zod`; React leaves at the clean break because contract 1 has no React surface. (Before Phase 8.)
- Export names stay `plugin` and `moderationPlugin`, one family per module, to avoid a rename every plugin would have to make. (Before Phase 5.)
- Every capability hot-loads and the switch runs a full `reloadPlugins()` over cached modules instead of per-plugin register and unregister, because one path is simpler and a scan of a few dozen manifests is cheap. (Before Phase 4.)
- Capability exports gain an optional `dispose()`, so turning MCP off closes its connections. (Before Phase 5.)
- `runsLocally` is a manifest fact (`providerConfig.runsLocally`), and a provider that needs no key is called with an empty string, so the host stops keeping its own list of local providers and its own idea of which image providers need a key. (Before Phase 5.)
- Local development plugins live in `<data>/plugins/dev/`, the only folder where symlinks are followed; the `<cwd>/plugins/` top-level scan is removed. (Before Phase 3.)
- `PLUGIN_AUTO_UPDATE` is removed with no replacement switch; the startup check runs only when npm plugins are installed and does not hold startup. (Before Phase 1.)
- The registry refuses a reserved tool name, and the host also lends `isReservedToolName` as a host service so dynamic-tool plugins can rename first. (Before Phase 6.)
- Error codes are `MODERATION_REJECTED`, `AUTH`, `RATE_LIMIT`, `MODEL_NOT_FOUND`, `NETWORK`; `ModerationRejectionError` stays as a runtime helper because five bundled plugins throw it. (Before Phase 6.)
- Kit code lives in `lib/cli-core/plugins/`; `validate` lends from the plugin's own `node_modules`, so it checks against the SDK the author built with. (Before Phase 7.)
- #481 is fixed here with the existing `ProviderIcon`; the per-provider badge tables are left to spec 5. (Before Phase 3.)
- During the transition, contract-0 plugins load through one frozen legacy file: any source until Phase 8, bundled only until Phase 9. (Before Phase 5.)
- The settled defaults that touch this spec stand as given: `ModerationProviderPlugin` kept and scoring deleted; the capability list shrunk to what the host loads; the dead SDK surface dropped in contract 1; the integer contract stamped at build replacing `compatibility.quilltapVersion`; the runtime host-provided for every plugin with its minimum SDK version stamped and checked; `permissions` shown as declarations; the host owns reserved tool names; errors classified by string code with the host's unused classes deleted.

## 9. Outcome

### Phase 1 (S1.P1), 2026-12-07

Landed as §5.6 describes, with today's `isPluginCompatible` as the compatibility check. `installPluginFromNpm` became `installPlugin(packageName, { version? })`; the install route passes `version`; startup only checks and notifies; `PLUGIN_AUTO_UPDATE` is gone. The #477 test failed on `HEAD` (7 of 9 cases: six failure steps left no install directory, and a package with no main file replaced the working copy), so the item is confirmed, not struck.

Departures:

- **Recovery skips an install in flight.** Step 5 reloads while `.previous/<dir>` exists, and "restore any leftover `.previous` at the start of every load" would undo the install's own swap. An in-process set of folders under install (`processSingleton`) is skipped by the recovery, with its staging folders. Installs are serialized.
- **Module load errors reach the result.** The five load blocks only logged a failed `require`, so the rollback had nothing to read; each now also pushes to `result.errors` (`recordModuleLoadError`). Phase 4's loader replaces the blocks.
- **The recovery lives at the start of `performInitialization`** (startup and every forced rescan), not in a `reloadPlugins()` that does not exist yet, and never runs in the job child.
- **The startup check calls the idempotent `initializePlugins()` to wait for the load**, so the `plugin-updates` body could change alone; Phase 2's call joins the same load. Phase 4 and spec 10's phase table should give the check a proper `needs`.
- **The notifier polls** (every 15 s, up to 8 times) while the check is pending, because the check finishes after the client's first read. The toast names the place rather than linking: `lib/toast.tsx` takes a plain string.
- **"Needs a newer Quilltap" reads each offered version's tarball manifest** (`readPublishedManifest`), §4's fallback, since there is no stamp before Phase 8. One download per offered update per check; Phase 8 replaces it with the packument stamp.
- `__tests__/unit/plugin-upgrader.test.ts` was deleted: a duplicate of `lib/plugins/upgrader.test.ts` on the installer mock this phase retires.
- Live pass on V4test: startup clean, recovery ran, the check skipped itself (no npm plugins there). Then, at the owner's word, with `@quilltap/qtap-plugin-wavespeed`: installed 1.0.3, upgraded to 1.0.4, asked for 9.9.9 (refused, 1.0.4 kept and loaded), went back to 1.0.3 and restarted: the startup check offered 1.0.4, installed nothing, and the notice fired once. The swap leaves empty `.previous/` and `.staging/` folders, which the scanner ignores.
- Left as found: `upgrader.ts` has no production caller after this phase (Phase 10's `plugins upgrade` will use it); `uninstallPlugin` is not serialized with installs.

### Phase 2 (S1.P2), 2026-12-07

#476 confirmed: `plugin-toggle-live.test.ts` failed 7 of 8 cases on `HEAD`. Fixed by rebuilding instead of flipping a flag: the PUT saves the choice and calls `reloadPluginSystem()` (`initializePlugins(true)` plus the built-in prompt reseed, moved here from the install route); every capability registry initialises on every load, empty list included; `resetPluginSystem` resets the provider and moderation registries too; a forced load in the parent sends `plugins-changed` to the job child, which reloads behind its readiness gate (`reloadPluginsBehindGate`, with a generation counter so an earlier load cannot reopen the gate under a queued reload); an unlock that switches any plugin rebuilds. Live on V4test: switching curl off rebuilt the tool registry with one tool plugin and the child reloaded; on again, two; switching DeepSeek off took it out of `GET /api/v1/providers` and on put it back.

Departures and findings:

- **The child is told from inside `initializePlugins(true)`**, not by each caller: `lib/plugins` (domain) cannot import `background-jobs` (orchestration) without a new layer edge, and this way install, its rollback and the switch all reach the child. A rolled-back install sends two notices, which is harmless. Phase 4's loader takes this over.
- The wrapper is `reloadPluginSystem()`, leaving `reloadPlugins()` for Phase 4's loader. Install still reseeds in its route after `installPlugin`.
- Two cases beyond §7: a provider switched off, and the forced-rescan claim of §4 on its own.
- Found, left as planned or as found: MCP keeps its connections open when switched off (`dispose()` arrives in Phase 5); switching off the system-prompt plugin falls back to the filesystem prompts without pruning retired built-ins, as uninstall already did; the rebuild after an unlock settle and the child's message handler have no direct test (the handler file runs at load).

### Phase 3 (S1.P3), 2026-12-07

Landed as §6 Phase 3 lists, with the owner's confirmation of the dev folder: `<data>/plugins/dev/` (`getDevPluginsDir()`, created at start) is scanned last and is the only folder where a symlink to a directory is followed (a dangling link is skipped with a warning); `HOST_LENT_MODULES` (React's four entries and `zod` with its subpaths) is the one list, read by the startup copy through `isHostLentModule`; the five guides name the dev folder, what is lent and what a plugin must bundle; the six wizard and Quick Setup badges draw through a new `ProviderTile` (`ProviderIcon` on `qt-badge-secondary`, no inline style). Every issue's test failed on `HEAD` (#478 4 of 5, #482 5 of 5, #481 6 of 6). The checkout's `plugins/` scan stays until Phase 4.

Departures and findings:

- The lent-module test loads a plugin in a plain Node child (`tsx`), because Jest replaces Node's module system and a patched `Module._resolveFilename` is invisible in-process; the startup copy is held to the shared predicate by a source check.
- Lending stays a fallback after normal resolution, not first as §5.2 says; lent-first belongs to Phase 4's loader.
- Dev-folder plugins are reported as `source: 'manual'` (no Uninstall button acting on the npm folder), and lending covers every source but `included`.
- Found, not fixed: `ProviderIcon` never falls back to the abbreviation (`if (customIcon)` tests a JSX element, always truthy), invisible today because every bundled plugin sends paths (spec 5); a dev copy of a plugin with the same name replaces the bundled or npm one, since the dev folder is scanned last.

### Phase 4 (S1.P4), 2026-12-07

Landed as §5.5 describes for the loader. `lib/plugins/loader.ts` holds `loadPluginModule`, `syncRegistries`, `reloadPlugins` and the idempotent `initializePlugins`, over one capability table (API routes, providers, tools, search, moderation, system prompts), with its state in a `processSingleton`. `lib/cli-core/plugins/load-module.ts` holds the require and the lending resolver; it imports only Node built-ins and logs through an optional callback, so it already meets the instance-core spec's purity rule. Deleted: `dynamic-loader.ts`, the five blocks, `hotLoadProviderPluginBase` and the three `hotLoad*` functions, the installer's hot-load calls, `pluginRequiresRestart`, `reloadPluginSystem` and `registry.ts`'s `scope`. The toggle, install, upgrade (through install), uninstall, the unlock settle and the job child call `reloadPlugins()`. Sources are `included`, `npm` and `linked`, and the `<cwd>/plugins/` scan is gone. Capability exports may define `dispose()`, which runs when an export leaves every registry, with a 5-second limit. The existing plugin tests pass unchanged apart from the moves listed below. New tests: `loader.test.ts` (the three sources, every table row, one require per plugin per load, the cache by path and version, a broken module beside sound ones, `reloadPlugins` and its listeners, `dispose`), `plugin-loader-chokepoint.test.ts` and `cli-core/load-module.test.ts` (a fresh load re-reads the file, run in a plain Node child because Jest ignores a cleared require cache).

Departures and findings:

- **The job child is told through a listener.** `lib/plugins` (domain) cannot import `background-jobs` (orchestration). The loader calls every listener set with `setPluginReloadListener(key, fn)` after each reload, and `lib/startup/plugin-initialization.ts` sets the job-child listener when it is evaluated. Instrumentation evaluates it at start, and the `processSingleton` makes the listener process-wide. The installer's lazy edge to `lib/startup` is gone, and so is its baseline line.
- **The built-in prompts are re-seeded by `reloadPlugins()`, in the parent only**, not inside `syncRegistries()`. Start-up and the job child do not seed, as before. The install route's own re-seed is gone.
- **The unlock settle ends in `reloadPlugins()`**, not `syncRegistries()`, so the job child is still told, as in Phase 2.
- **`initializePlugins(true)` remains as another name for `reloadPlugins()`**, because `plugin-toggle-live.test.ts` calls it. No production code calls it.
- **Lending is still a fallback after normal resolution.** Lent-first is §5.2, which is Phase 5. Every plugin now gets the resolver (the `plugins/dist` parent check is gone), which changes nothing for a bundled plugin, whose normal resolution reaches the app's `node_modules`.
- **A `linked` plugin is never kept in the module cache.** Its author rebuilds it under the same version. A kept module is dropped when its plugin is no longer scanned, so a reinstall loads it again.
- **Loads queue.** A reload that starts while a load is running now waits for it instead of overlapping it. A module that feeds two registries is required once per load: before, an npm provider with a moderation export got two module instances.
- **The table is host-side only.** Rows follow today's capabilities: `LLM_PROVIDER` and `EMBEDDING_PROVIDER` feed providers, and `IMAGE_PROVIDER` is not read. Shape checks are §5.5's `checkExportShape` in the SDK, Phase 5. A missing export is still a warning, not a load error.
- **`LoadedPlugin.source` still admits `'git'` and `'manual'`.** Nothing produces them. Three test fixtures name `'manual'` (`plugin-registry.test.ts`, `plugin-route-loader.test.ts`, `plugin-dynamic-routes.test.ts`, seven lines), and this row could not change those tests. `PluginSource` itself is the three. Changing the seven lines to `'linked'` lets the union go.
- **Development plugins show a Development badge**, not Manual. `help/plugins.md` and the five guides say so.
- Left for later phases, from §5.5's deleted list: the Plugins tab's "restart required" note, `UpgradeResult.requiresRestart` (now always false; `upgrader.test.ts` pins the field) and `validatePluginSecurity`'s warnings.
- `lib/cli-core/` did not exist yet. It is in the `core` layer in `layers.json`. The instance-core spec says that folder holds only the bundle entry and `inputs.json`, while §5.10 puts the kit's code there. S3.P4 has to settle which.
- Tests moved or edited: `lent-modules.test.ts` (imports and loads through `load-module.ts`; the `lendsHostModules` case and the startup-copy source check went with what they tested), `manifest-loader-dev-folder.test.ts` (no legacy root argument; dev source `linked`), `installer-staged.test.ts` and `upgrader.test.ts` (mock `reloadPlugins` from the loader in place of `initializePlugins` from start-up, and drop the hot-load mocks), plus two ratchets lowered: `fs-boundary-chokepoint.test.ts` (`loader.ts` replaces `plugin-initialization.ts` and `dynamic-loader.ts`) and the `error-message` baseline in `utility-chokepoints.test.ts`.

### Phase 5 (S1.P5), 2026-12-07

Landed as §6 Phase 5 lists. `packages/plugin-sdk/` (`@quilltap/plugin-sdk` 1.0.0, unpublished, no lockfile or install of its own) has the four entries of §5.1; the contract is `src/index.ts` over `src/contract/`, the runtime is plugin-utils' helpers less what §5.3 deletes, `/openai-compatible` is plugin-utils' base class importing the contract and `/runtime` by name, and `/testing` holds `createTestHost`, `checkExportShape` and `loadManifest`. `TextProviderPlugin` is reshaped into `ProviderPlugin` with `text`, `image` and `embedding` parts as §5.3 sketches. `scripts/build-plugin-sdk-host-copy.mjs` writes the committed `plugins/dist/_sdk/{index,runtime,openai-compatible}.js`; it and the manifest generator, which now reads the contract, run `--check` in `npm run lint`. `lib/plugins/interfaces/` is deleted, the host's importers of `@quilltap/plugin-types` and of the interfaces (36 files, and one colocated test) import `@quilltap/plugin-sdk`, `DeclaredToolCallEffect` aliases `ToolCallEffect`, and the ESLint rule (`SDK_DOOR_PATTERNS`, carried in every block that sets `no-restricted-imports`) holds the door. `lib/plugins/legacy-contract.ts` holds the frozen schema, `isPluginCompatible`, `adaptLegacyManifest` and `adaptFlatProviderPlugin`; every bundled plugin loads through it, and the new `legacy-contract.test.ts` checks that every bundled provider's derived capabilities equal what it declared. The legacy tool branches are gone from `tool-registry.ts` and `app/api/v1/tools/route.ts`. `LoadedPlugin.source` is the three sources and the seven `'manual'` fixture lines (plus one in `plugin-initialization.test.ts`'s mock) say `'linked'`. #479 and #480 are fixed in source.

Departures and findings:

- **More direct readers than five.** Besides §5.3's five, the reshape reached `app/api/v1/providers`, `app/api/v1/models` and `app/api/v1/image-profiles` (`route.ts` each), `lib/llm/model-management.ts`, `lib/llm/model-context-data.ts` and `lib/chat/tool-executor.ts`. Response shapes are unchanged. The capabilities the API and the Almanack report are derived (`deriveProviderCapabilities`, `provider-registry.ts`), and `ProviderCapabilities` is a host type there, not a contract one.
- **Lending is first for the SDK and `zod`** (§5.2), and React stays a fallback for contract 0. The `_sdk` path comes from `bundledPluginsDir()` in `load-module.ts`, which `manifest-loader.ts`'s `PLUGINS_DIST_DIR` now uses too (spec 2 §5.4's "same constant"), so `load-module.ts` still imports only Node built-ins. Its lent list stays its own and `sdk-entries-guard.test.ts` holds it equal to `HOST_PROVIDED_MODULES` plus React's four.
- **Two contracts at every manifest door.** The scan (`readManifestData`), the installer's staged check and installed-plugin listing, and the update check each send an unstamped manifest to the legacy path and a stamped one to the contract schema and `assessContract`. The compatibility refusal moved from the loader into the scan with the same message; for a scoped npm plugin it is now keyed by the folder name. The update check reports a contract-1 version that needs a newer contract or SDK as "needs a newer Quilltap".
- **The loader's provider row reads `IMAGE_PROVIDER` too** (§5.5's table). No bundled plugin declares it without `LLM_PROVIDER`; a contract-0 image-only plugin now reaches the provider registry. A contract-1 module that fails `checkExportShape` for a declared capability is a load error; a provider part without its capability is left out with a warning. A contract-0 module keeps the old warning-only treatment.
- **`LoadedPlugin.capabilities` keeps a contract-0 plugin's whole list** (`LoadedPluginCapability`), so `theme-registry.ts` still refuses a contract-0 `THEME` plugin; its manifest holds the contract-1 capabilities only.
- **Gone from the start-up load:** the "Plugin not built" check (`typescript` is deleted; a missing bundle fails the module load) and the "runs without sandboxing" warning (`sandboxed` is deleted; it defaulted to true, so no bundled plugin raised it).
- **Phase 6's parts stay in Phase 6.** `/runtime` has `pluginError` and the contract `PLUGIN_ERROR_CODES` (spec 2 §5.13 asks for them by Phase 5), but nothing in the host reads a code yet, and `isReservedToolName` waits for its host service. `SDK_RUNTIME_MARKER` is in `/runtime` for Phase 7's inline-runtime warning.
- `ToolPlugin` gains `icon?: PluginIconData` (the migration table's replacement for `renderIcon`). `scripts/generate-version.mjs` was copied into the SDK, not moved: plugin-utils is frozen.
- The two plugin-utils SDK tests stay as they are, since they still guard the frozen packages; their SDK rules are new files (`sdk-entries-guard.test.ts`, `sdk-host-services-contract.test.ts`).
- Production bundles: an esbuild run of `child-entry.ts` and `server.ts` with the overlay's flags compiles the SDK in from source and leaves no `require("@quilltap/…")`. Not checked here: `next build`, the tarball, Docker.
- **Fixtures moved to the contract shape, at the owner's word.** Existing tests whose fixtures described contract 0, with no assertion changed except one on a deleted field:
  - `__tests__/unit/lib/plugins/tool-registry.test.ts` › exportState: `icon: { svg: '<svg/>' }` replaces `renderIcon`, in the fixture and in the file's inline `ToolPlugin` type (`hasIcon` reads `icon`).
  - `__tests__/unit/lib/llm/model-management.test.ts`: the mocked providers carry `text: { modelManagement }`.
  - `__tests__/unit/app/api/v1/embedding-profiles/provider-availability.test.ts`: `fakePlugin` has a `text` part and, for an embedding provider, an `embedding: { createProvider }` part, in place of the flat `capabilities`.
  - `plugin-registry.test.ts`, `plugin-route-loader.test.ts`, `plugin-dynamic-routes.test.ts`: the manifests typed as `LoadedPlugin` drop `compatibility` and `sandboxed`, and their `manifest.capabilities` keep only contract-1 capabilities (`UI_COMPONENTS` and `THEME` dropped there), as the legacy path holds them; each fixture's `LoadedPlugin.capabilities` keeps its old list, so the `THEME` and `UI_COMPONENTS` indexing the tests check is unchanged.
  - `search-provider-registry.test.ts`: the assertion on `metadata.colors` is removed (the field is deleted).
  - `npm run typecheck:tests`: 1,359 errors before and after, equal to the baseline (the three registry tests' `TS2741` counts, missing `keywords`, are back at their baseline values), so the baseline file is unchanged.
- Tests edited under the row's rules: the import moves in `embedding-service.test.ts` and `builtin-lexical-text.test.ts` (their `jest.mock` of `@quilltap/plugin-types` now targets the SDK), the three `gatekeeper*.test.ts`, `canonicalize.test.ts` and `lib/image-gen/__tests__/params-builder.test.ts`; `plugin-manifest.test.ts` now imports the contract-0 schema from `legacy-contract.ts`, where it moved; the `'manual'` lines. Ratchets: `fs-boundary-chokepoint.test.ts` (`loader.ts` no longer imports `fs`; the SDK's `runtime/host-rewrite.ts` and `testing/index.ts` join plugin-utils' copy under "Plugins") and one `architecture/baseline.json` line (the deleted `interfaces/tool-plugin.ts` → `effect-types.ts` edge).
- Left as found: the provider and tool guides and `plugins/README.md` still show imports from the deleted `lib/plugins/interfaces/provider-plugin` in their examples; Phase 8 rewrites them. `platform.md` (plugin loading, the host on the contract) and `workflow.md` (host services, the SDK's one-door rule, two gate rows) were brought up to date.

### Phase 6 (S1.P6), 2026-12-07

Landed as §5.8 and §5.9 describe, with the owner's confirmation that a colliding plugin tool is refused. `RESERVED_TOOL_NAMES` and `isReservedToolName` are a plain list of 90 names (89 built-ins and `attach_image`), held equal to `BUILT_IN_TOOL_EFFECTS` ∪ `FORMER_TOOL_NAMES` by a test. The tool registry reads a plugin's definitions only through `gatherToolDefinitions`, which drops a reserved name, logs it at debug, and records `Tool 'x' was refused: the name belongs to a built-in Quilltap tool` as the plugin's registry error (warned once per new message). The offer (`getConfiguredToolDefinitions`), execution (`findPluginForTool`) and `GET /api/v1/tools`, which used to call a plugin's `getToolDefinitions` itself, all gather through it. The contract's `QuilltapHostServices` gains `isReservedToolName` under the new key `__quilltap_is_reserved_tool_name`; `lib/plugins/host-services.ts` provides it, `/runtime` exposes `isReservedToolName` (false when the host provides none), and `createTestHost` takes `reservedToolNames`. `classifyFallbackTrigger` reads `.code` right after the refusal check, before the token-limit and tool-unsupported non-triggers and the patterns, and logs the code at debug. The five classes are gone from `lib/llm/errors.ts`; `refusal.ts` takes `MODERATION_REJECTED` from `PLUGIN_ERROR_CODES`. No plugin source changed; the SDK host copy was rebuilt.

Departures and findings:

- **The list is `lib/constants/reserved-tool-names.ts`, not `lib/tools/reserved-names.ts`.** `lib/tools` is orchestration and `lib/plugins` is domain, so the registry and the host service could not import it there (the layer ratchet), and Phase 7's kit in `lib/cli-core` (core) could not either. `lib/constants` is core and the file imports nothing. A path rule placing the old path in core would satisfy the layering test but not ESLint: the generated rule forbids `@/lib/tools` and `@/lib/tools/**`, and gitignore matching cannot re-include a file under an excluded parent, so the `!` allowance for a lower path rule inside a higher directory entry (`allowedInside`, `eslint.config.mjs`) never takes effect. Found, not fixed: the same applies to the existing `lib/api/contract/**` rule, which no lower layer imports yet.
- **The card.** The Plugins card showed no per-plugin error before. The loader gains `getPluginCapabilityErrors()` (from its export-to-plugin map, so a tool plugin's `metadata.toolName` is put on the right manifest name), `GET /api/v1/plugins` gives each plugin `registryErrors`, and the card prints them in red. The refusal is recorded when definitions are gathered, so it appears after the first turn or tool-list read, not at load; a reload clears it until the next gather. It does not count in the Errors total or the attention strip, which read the plugin registry's load errors.
- **Code before the non-triggers.** A coded error is classified by its code even when its message reads as a token limit: an OpenAI-style "Rate limit reached for tokens per min" matches `/token.*limit/` and is a non-trigger without a code, `rate-limit` with `RATE_LIMIT`.
- **`retryAfterMs` is carried, not used.** The engine logs it with the code; no host code waits on it.
- **The deleted `APIKeyError` was classified only by `instanceof`.** Its default message, "Invalid or missing API key", matches none of the auth patterns. Nothing constructed it, so nothing changes.
- **MCP.** Its server tools keep their own names unless they collide with plugin-utils' 22 `BUILTIN_TOOL_NAMES`, which it still reads; an MCP tool with one of the other 68 reserved names is now refused rather than sent beside the built-in under the same name. Spec 2 Phase 7 moves MCP onto `isReservedToolName`. No bundled tool plugin (curl, MCP) declares a reserved name, and no published or installed npm plugin is a tool plugin.
- Tests added: `__tests__/unit/lib/constants/reserved-tool-names.test.ts`, `__tests__/unit/lib/plugins/tool-registry-reserved-names.test.ts`, two cases in `loader.test.ts` (the refusal reported under the manifest name, cleared by a reload), a `plugin error codes` block in `engine.test.ts` (each code over a misleading message, a bare `{ code }`, `MODERATION_REJECTED`, the token-limit wording, `retryAfterMs` and `cause`, uncoded and foreign codes as before), and reserved-name cases in `sdk-host-services-contract.test.ts`.
- Tests edited for the deleted classes: `__tests__/unit/llm-errors.test.ts` and `__tests__/unit/lib/llm/errors.test.ts` (their per-class blocks removed; the three `isRecoverableRequestError` lines use `pluginError`), `engine.test.ts` (the `isTransientStreamDecodeError` line and the typed-error case use `pluginError`), `provider-failover-chain.test.ts` (13 constructions) and `failover-substitute-call.test.ts` (one). Two surface pins changed with the new service and export: the host-provides case in `sdk-host-services-contract.test.ts` expects the third service, and the `/runtime` export snapshot in `sdk-surface.test.ts` gains `isReservedToolName`.

### Phase 7 (S1.P7), 2026-12-08

Landed as §5.10 describes for `create`, `validate`, `link` and `unlink`. The kit's code is in `lib/cli-core/plugins/`: `check.ts` (`checkPlugin`, which loads the plugin through `load-module.ts`), `templates/` (`index.ts` for the common files, `sources.ts` for each kind's `src/index.ts`, manifest part and tests, `names.ts` for the names a plugin is given) and a second bundle entry, `index.ts`, with its own `inputs.json`. `scripts/build-cli-core.mjs` builds it into `packages/quilltap/lib/plugin-kit.generated.js` beside the core, so no `build-cli-plugin-kit.mjs` was written, and `cli-core-purity.test.ts` walks both entries. The commands are `packages/quilltap/lib/plugin-commands.js` and four catalogue entries (`catalogue/plugins.js`, schemas `PluginCreated`, `PluginValidation`, `PluginLinked`, `PluginUnlinked`): `create` write, `validate` read, `link` write raised to destructive by `--force` (it replaces a link, so it needs `--write` and has a dry run), `unlink` write. `POST /api/v1/plugins?action=reload` (a `write` in the API contract) calls `reloadPlugins()` and answers the reload's stats and errors with each plugin's name, version, source, switch and registry errors. Each kind's scaffold builds against the in-tree SDK, passes its own `node --test` suite and its own `validate`.

Departures and findings:

- **`validate` lends the SDK from the plugin's own `node_modules`** through a new `loadPluginModuleFile` option, `sdkFrom: 'node-modules'` (the host keeps `host-copy`), and takes the schema, `assessContract`, `checkExportShape` and `readModuleExport` from that copy. Inside a Quilltap checkout (`findQuilltapCheckout`: `plugins/dist/_sdk/index.js` and `packages/plugin-sdk/` above the folder) it lends the checkout's host copy, as the host does. `assessContract`'s host version is the lent SDK's own `SDK_VERSION`, so `SDK_TOO_NEW` fires only when the stamp is newer than the SDK it is checked with; the kit bundles no SDK version of its own.
- **The link is named for the plugin, not the folder.** The scanner reads only `qtap-plugin-*` and `@scope--qtap-plugin-*` entries, so `link` uses the manifest's name (`@scope/x` as `@scope--x`). `[dir]` defaults to the current folder for `validate` and `link`. `unlink <name>`, in §5.10's row beside `link`, is included. `link` refuses an instance folder that does not exist (exit 3) and never replaces or removes anything that is not a link (exit 7). The reload is asked of the server the instance's lock records (or `--port` names), with no identity check until spec 4's server client; no server is a note, a failed request a `RELOAD_FAILED` warning, and the link stands either way.
- **`link` refuses a contract-0 plugin**, because it validates first and `validate` reports `CONTRACT_MISSING`. Until Phase 8 the guides build contract-0 plugins, so their local-test steps say to link those by hand.
- **The inline-SDK warning needs more than the marker.** esbuild bundles the SDK's ESM build and drops `SDK_RUNTIME_MARKER` as unused, so a plugin that inlines the runtime does not carry it (checked by building the scaffold without the externals). `checkPlugin` also looks for the logger factory's host-service key, which every inlined runtime carries through its logger. The key is read from the lent SDK's text (`inlineSdkSignature`), not written in the kit, so it keeps one source (`host-services-contract.test.ts`); `plugin-kit-check.test.ts` holds what it reads to the SDK's source. Found, not fixed: the marker as designed cannot survive a bundler; making it survive (referencing it from the logger) is a change to what the SDK publishes, for Phase 8 to decide.
- **A provider part without its capability is an error**, as §5.10 lists it; the host loader only warns and ignores it.
- **No host services during the check.** Only `lib/plugins/host-services.ts` provides them (`host-services-contract.test.ts`), so the plugin runs as it does standalone: its logger writes to the console, `isReservedToolName` answers false, and the reserved-name check is the kit's own. The console is captured into the report's `output` while the plugin is loaded and called, so `--json` stdout stays one envelope. A plugin call has 10 seconds.
- **The templates.** Each kind's example: a word-count tool (declaring `getToolEffects`), an OpenAI-style Chat Completions provider over `fetch` on `defineProvider` with `readServerSentEvents` and the call's `requestTimeoutMs` (no `openai` dependency, so the devDependencies stay §5.10's four), a search provider, a moderation provider (`moderationPlugin`) and a one-prompt system-prompt plugin. Beyond §5.10's list: a `typecheck` script (`tsc --noEmit`; `lib: ES2022, DOM`, so no `@types/node`) and a `.gitignore`. The ranges in `TEMPLATE_DEV_DEPENDENCIES` are held by `plugin-kit-templates.test.ts` (the SDK's to its package's major and minor, `zod`'s to the SDK's peer range, `esbuild` and `typescript` to the repository's). All five scaffolds type-check under `strict` against the SDK's declarations; that was checked by hand (declarations emitted with `tsc` into a scratch folder), not in a test, since it needs a declaration build.
- Tests: `packages/quilltap/lib/__tests__/plugin-commands.test.js` runs the binary against `__tests__/fixtures/plugins/kit/` (one good plugin per kind; the #479, #480, undeclared-effect, two-family, inline-SDK, stamp-mismatch, unstamped and reserved-name cases), the create → build → `node --test` → validate round trip per kind in a temp folder whose `node_modules` holds the in-tree SDK built by esbuild (`helpers/plugin-sdk-install.js`; no network), and `link`/`unlink` against a temp instance with their guards and a stand-in server named by the lock. Also `__tests__/unit/lib/cli-core/plugin-kit-templates.test.ts`, `plugin-kit-check.test.ts`, `load-module-sdk-from-node-modules.test.ts` and `__tests__/unit/app/api/v1/plugins/reload-action.test.ts`. Changed: `cli-core-purity.test.ts` (both entries), `guards.test.js` (the four entries in the inventory, `plugins link force` among the raised forms) and the three completion templates (`plugins`). `plugin-kit.generated.js --check` runs in `npm run lint` through `build-cli-core.mjs --check`.
- `help/plugins.md` ("After you install") said kinds other than chat, search and moderation providers might need a restart and named authentication and database plugins on a hosted Quilltap; rewritten to what the app does since Phase 4 (every plugin loads on install, no restart). `validate` and `link` load and run the plugin's code; the help page, the README and both commands' help say to run them only on a folder you trust.
- Found, not fixed: the Plugins card's "Note about plugin changes" (`components/settings/plugins-tab.tsx`) still says newly installed plugins need a restart, and its hosted-deployment line names authentication and database plugins.
- Coordinator's checks: the full gate. Scratch folder: `plugins create tool` → the scaffold's own `npm test` → `plugins validate` (valid, the SDK lent from the plugin's `node_modules`) → `plugins link` to a scratch instance (a symlink in `plugins/dev/`, reload state `not-running`; a second link reported `alreadyLinked`) → `plugins unlink`; a `--read-only` link exited 2; bundled curl validates cleanly (all 17 bundled plugins are contract 1 since S2.P10). V4test with its server running: `plugins link` answered `reload: reloaded`, the server listed the plugin with `source: linked`, enabled (19 plugins); `plugins unlink` reloaded it away (18). Found, not fixed, filed: #573 (the Plugins tab's restart note), #574 (the SDK's runtime marker is tree-shaken).

### Phase 8 (S1.P8), part A, 2026-12-08

`@quilltap/plugin-sdk` 1.0.0 is ready for its first `npm publish`, which the owner runs. Packaging only: nothing the SDK exports or does changed.

- **Built with the root's tools.** The other packages install their own devDependencies, but this one cannot: the host, Jest and `plugins/tsconfig.json` compile `packages/plugin-sdk/src` in the tree, and a module resolved from `src/` looks in the package's own `node_modules` first. A package-local install put a second `openai` there (the `OpenAI` classes' `#private` members then differ, and `tsc -p plugins/tsconfig.json` fails in `npm run lint`) and a second `zod` (npm 7+ installs a package's own required peers). So `tsup` became a root devDependency (the root lockfile gained `tsup` and its dependencies only), the SDK has no devDependencies, lockfile or `node_modules`, and `npm run build` there takes `tsup` and `tsc` from the root's `.bin` and `zod`, `openai` and `@types/node` from the root. `packages/plugin-sdk/.npmrc` sets `legacy-peer-deps` so an `npm install` there adds no peers, and `scripts/check-no-local-deps.mjs` (the SDK's `prebuild` and `npm run lint`) fails if the folder gets its own `zod` or `openai`.
- **`prepack`** (it replaces `prepublishOnly`, so `npm pack` and `npm publish` take the same path) cleans, builds and runs `scripts/check-package.mjs`: every file `main`, `module`, `types` and `exports` name exists, each entry's CommonJS and ESM builds load and export the same names, `SDK_VERSION` equals the package version and `CONTRACT_VERSION` its major, and `README.md` and `LICENSE` are present.
- **Package metadata.** Each entry's `exports` is `import: { types: *.d.mts, default: *.mjs }` and `require: { types: *.d.ts, default: *.js }`, plus `./package.json`; `files` adds a copy of the repository's MIT `LICENSE`; `sideEffects: false`. Kept as §5.1 has them: `zod ^4` a required peer, `openai ^7` an optional peer (only `/openai-compatible` imports it); `engines.node >=18` (the call budget has a deliberate Node 18 fallback). The README is rewritten for npm: what the SDK is, contract 1 and the stamps, the four entries, what Quilltap lends at load, a minimal tool plugin and its `build.mjs`, and the `quilltap plugins` kit.
- **Checked against the packed tarball** (27 files): the `plugins create tool` scaffold installed it with `npm install --save-dev <tgz>` and passed its `npm run build`, `npm test`, `npm run typecheck` and `quilltap plugins validate` (checked with the SDK from the plugin's `node_modules`); the other four kinds passed the same against the first pack. A consumer importing all four entries type-checks with `skipLibCheck: false` under `node16`, `nodenext` and `bundler`, and every entry loads by `require` and `import`.
- Found, not fixed: the README points at `npx quilltap plugins create|validate|link`, which reach npm only with the 4.17 CLI, so between the SDK's publish and that release the published CLI lacks them.

### Phase 8 (S1.P8), part B, 2026-12-08

The owner published `@quilltap/plugin-sdk` 1.0.0 (`latest`; 27 files; `zod` a required peer, `openai` optional). Then the clean break, as §6 entry 8 lists it:

- **The legacy path is for bundled plugins only.** `readManifestData(data, source)` sends an unstamped manifest to `legacy-contract.ts` only when the source is `'included'`; from npm or the dev folder it is refused with `assessContract`'s `CONTRACT_MISSING` message. The installer's staged check refuses an unstamped package the same way.
- **React is not lent.** `HOST_LENT_MODULES` equals `HOST_PROVIDED_MODULES` (a test holds them equal), all lent first; the fallback lending is gone. No bundled plugin needed React.
- **The stamp decides which version is offered.** The packument item in §4 was confirmed against the registry: the full packument carries custom `package.json` fields (checked on three packages, the SDK's own `sideEffects` among them), so no tarball fallback was needed. `lib/plugins/published-versions.ts` (pure) chooses the newest stable version no newer than `latest` whose `quilltap` stamp passes; the installer's step 1 and `version-checker.ts` both use it, and `readPublishedManifest` and `isPluginCompatible` leave them.
- **`release.yml`** gains `publish-plugin-sdk`: on a stable tag, publish when the version is not on npm, under `latest` when ahead of npm's `latest`, else `maintenance`. **`ci.yml`** gains Sample plugin: `plugins create tool`, `npm install` (the published SDK), `npm test`, `npm run typecheck`, `plugins validate`; the CI Summary needs it.
- Docs as §5.12: the guides rewritten for contract 1 with the migration table and `quilltap plugins link`; `TEMPLATE_PLUGIN_DEVELOPMENT.md` deleted; `CLAUDE.md`, `workflow.md`, `platform.md`, `help/plugins.md`; the CHANGELOG's rebuild note at the top of 4.17-dev. The SDK README gained the migration table without a version bump, so npm shows the published README until the next SDK version.

Departures:

- **A card for refused plugins.** A plugin the scan refused had no card, only a count, so the refusal could not be "shown on the plugin's card" (§5.4) without one: registry errors carry `source` and `packageName`, and the Installed view draws a Not loaded card (Uninstall for npm). An installed unstamped npm plugin stays in the installed listing (raw fields, with `loadError`) so the update check can offer a rebuilt version; versions built for an older contract are shown in Upgrades and not offered.
- **Version candidates** are stable versions up to the `latest` tag (`latest` itself always counts). A version whose `package.json` has no stamp counts as `CONTRACT_MISSING` even if its manifest is stamped, as §5.6 says.
- **Dev releases do not publish the SDK.** The subagent's first version published it under `dev` from a dev tag; the second review pointed out that the SDK has no prerelease versions, so a dev build would take a stable number for good and a later stable release would only move `latest` to that older build. Narrowed by the coordinator to stable tags. `workflow.md` records that the Sample plugin job is red, on purpose, while the template needs SDK surface not yet on npm.
- Coordinator's checks: the full gate (30,558 unit, 441 integration tests). The Sample plugin job's steps run locally against the published SDK (scaffold tests 4/4, typecheck clean, `validate` with the SDK from the plugin's `node_modules`). A second review by a fresh subagent: nothing serious; the dev-tag publish, the doubled punctuation in the installer's refusal, and two doc lines were fixed in the row, the rest filed. V4test: all 17 bundled plugins load; an unstamped copy of the scaffold in `plugins/dev/` and the npm-installed WaveSpeed 1.0.3 both show a red Not loaded card with the rebuild message (Uninstall on the npm one); Upgrades lists WaveSpeed 1.0.4 as built for an older contract, not offered.
- Found, not fixed, filed: #576 (prerelease ordering, plain install can downgrade), #577 (misleading message when only `package.json` lacks the stamp; Upgrades count), #578 (saved tool config looked up by a name rebuilt from the tool name), #579 (search plugins never get a base URL), #580 (SDK and kit gaps: `dispose` in `createSystemPromptPlugin`, error codes unused, provider template), #581 (plugin API routes outside the loader), #582 (§5.5 leftovers: `validatePluginSecurity` warnings, `requiresRestart`). `providerConfig.runsLocally` is still read nowhere; S5.P13 takes it.
- Still for the owner: `npm deprecate` of `@quilltap/plugin-types` and `@quilltap/plugin-utils`.
- The owner deprecated `@quilltap/plugin-types` and `@quilltap/plugin-utils` on npm, naming `@quilltap/plugin-sdk`, on 2026-12-08, which closed the phase.

### Phase 9 (S1.P9), 2026-12-09

Landed as §6 entry 9 lists it. `lib/plugins/legacy-contract.ts`, `packages/plugin-types/` and `packages/plugin-utils/` are deleted, with the root dependency on `@quilltap/plugin-types` (the lockfile lost only that entry), the Jest mappings, the `tsconfig.tests.json` paths, the ESLint rule's old names and knip's entry; spec 2 had added no alias (its plugin build refused the old names with a "retired" message, now gone too). An unstamped manifest from any folder, bundled included, is refused with `CONTRACT_MISSING`, and every module goes through `checkExportShape`. CI's Lint job runs `quilltap plugins validate` on each `plugins/dist/qtap-plugin-*`; all 17 are valid. `__tests__/unit/plugins/legacy-packages-removed.test.ts` holds the two old names to `docs/`, the SDK README's migration table and the historical release-checklist ledgers.

Departures:

- **The plugin THEME refusal went too.** A plugin could declare `THEME` only in a contract-0 manifest, so the theme registry's plugin-refusal path, the Refused Themes card's plugin branch and the theme route's "arrives with a plugin" 400 were dead; they are removed and the help pages and `API.md` follow.
- **Tests.** The row is flagged neutral, but removing the packages forces test changes: `legacy-contract.test.ts`, `builtin-tools.test.ts` (plugin-utils' `getBuiltinToolNames`, covered by the reserved-names tests) and `plugin-utils-sdk-free-entries.test.ts` (covered by `sdk-entries-guard.test.ts`) are deleted; `plugin-utils-transport.test.ts` moves to `sdk-transport.test.ts` on `/runtime`; `plugin-manifest.test.ts` is rewritten on the contract's schema (dropping `functionalityToCapabilities` and component IDs, which contract 1 deleted); type imports move to the SDK; the contract-0 cases in the loader, hook-parity and theme-refusal tests go; fixtures that relied on contract-0 leniency gain the stamp and provider parts.
- The release checklist and `npm-update-deps` lose their hand-publish and per-package steps for the deleted packages (they would otherwise have run an install inside `packages/plugin-sdk`, which must never have one).
- Coordinator's checks: the full gate (30,512 unit, 441 integration tests); the diff read for the loader, manifest loader, lockfile and configs; no build config names the old packages. Fixed in the row: two stale "plugin theme" lines (`help/themes.md`, the appearance settings header) and two dead `isPluginCompatible` mocks. V4test: all 17 bundled plugins load; the npm-installed WaveSpeed 1.0.3 (contract 0) was refused and its contract-1 2.0.0 offered; installing it through the Upgrades action loaded it (18 plugins, no errors, the `WAVESPEED` image provider registered).

### Phase 10 (S1.P10), 2026-12-09

Landed as §5.10's last row, on spec 4's server client and catalogue. `quilltap plugins ls`, `check` and `upgrade` are `packages/quilltap/lib/plugin-server-commands.js` and three entries in `catalogue/plugins.js` (schemas `PluginList`, `PluginUpdateCheck`, `PluginUpgrade`), all `needsServer: 'always'`; no route action was added.

- **`ls`** (read, a list) reads `GET /api/v1/plugins` and the start-up check, `GET /api/v1/system/plugins?action=upgrades` (no network; an older server's refusal is ignored). Each plugin: name, package name, version, source (`bundled`, `npm`, `linked`), `state` (`loaded`, `off`, `failed`, `refused`) with the reason, contract, capabilities, registry errors and the start-up update. No offline fallback: only the server knows what loaded, and the `plugins/npm` folder says nothing about that.
- **`check`** is a **read**: `GET /api/v1/plugins?action=check-upgrades` (`checkForUpdatesWithMetadata`) asks npm and returns; nothing is recorded (the start-up check's `startupState` is written only by the start-up phase). Per npm plugin: current, the version offered, major or not, and the newest version not offered with why (`needsQuilltapVersion`, `builtForOlderContract`, `newerNeedsQuilltap`).
- **`upgrade [name] [--to <version>]`** is a **write with the `--write` guard** and a dry run: it plans from the same two reads (with a name and `--to`, from the list alone), previews, asks `confirmWrite`, then posts `?action=install { packageName, version }` per plugin, one at a time with a 10-minute limit, and re-reads the list to report the version each now runs. It is the click path's own call, so §5.6's staged install and "Kept version X" rollback apply. Bundled and linked plugins are `CONFLICT` (7); a name matches exactly (manifest name, package name, `@scope--name`) or by a unique part (else 3 or 4); an npm plugin the scan refused (unstamped) can be named and upgraded. A refusal marks that plugin failed and the rest run; any failure exits 1 (`ERROR`) with every result in `error.details`; a server that stops answering stops the run (exit 6).

Departures:

- **`--to`, not `--version`.** The parser reads global flags first and `-v`/`--version` is global (it printed the CLI's version and dropped the value into the arguments), so a command flag of that name can never be reached. `--to <version>` takes the spec's meaning, an older version included.
- **The guard.** CLI spec §5.5 keeps `--write` on four writes only so that nothing guarded became unguarded; by its rules alone a server-route write is unguarded, as `themes install` and `themes update` are. `upgrade` is guarded anyway, as this row's brief asked: it downloads third-party code and runs it in the server, a run with no name can change several plugins, and the Upgrades view itself asks before a major upgrade. `guards.test.js`'s list of guarded writes gains it (edited, below); CLI.md and the README say five.
- **The list gained two fields.** `ls` must say whether a plugin loaded and why not, and which contract it was built for, and the list could tell neither: a switched-on plugin whose module failed to `require` (or lacked a capability's export) stayed in the registry as on, its failure only in the load's return value. The loader now keeps the last fill's failures (`getPluginLoadFailures()`, reset by each fill and by `resetPluginSystem`), `GET /api/v1/plugins` adds `loadErrors` per plugin, and the registry's `exportState()` adds `contract` and `sdkVersion`. Additive; no new action, so the API registry and `API.md`'s generated region are unchanged (its hand-written plugin notes describe the list).
- **`upgrader.ts` is still dead.** The Upgrades view and now `plugins upgrade` both call the install route with an explicit version, which is `installPlugin` directly; `upgradePlugin` would add nothing between them, since the per-plugin loop and its reporting must live in the CLI to report each result over HTTP. It was neither deleted nor revived: the owner's call. Its only callers are `lib/plugins/upgrader.test.ts`, and `lib/plugins/README.md` still describes it.

Tests: `packages/quilltap/lib/__tests__/plugin-server-commands.test.js` (28 cases on a stand-in server through the real dispatcher: `ls` rows, states, update and schema, text mode, no start-up check or an older server, `--read-only`, exit 6; `check` per plugin, `no-update` and `built-for-older-contract`, no npm plugins, exit 6; `upgrade` without `--write` (exit 2, plan in `error.details`, nothing installed), `--dry-run`, text preview, `--read-only` before any request, exit 6, all, one by part of its name, a refused npm plugin, `--to` an older version without the check, `--to` misuse, nothing to upgrade (named and all), bundled and linked refused (7), unknown (3), ambiguous (4), a failed upgrade with the old version still loaded, its text, a partial failure), `__tests__/unit/app/api/v1/plugins/list-plugins.test.ts` and `__tests__/unit/lib/plugins/loader-load-failures.test.ts` (a module that throws, one without its export, a fixed plugin cleared by a reload, the copy, the stamp in `exportState()`). Edited: `guards.test.js` (three inventory rows; "the four writes" became the four and `plugins upgrade`). `mcp-server.test.js` passes unedited. `output-schemas.integration.test.js` needs no line: it runs offline reads only, and its coverage test finds the three schemas.

Found, not fixed:

- The Plugins card does not show a switched-on plugin whose module failed to load: it shows the plugin as enabled with no error, and the Errors count leaves it out (the card reads the registry's scan errors and `registryErrors`, not the new `loadErrors`).
- `checkForUpdates` treats a plugin whose packument could not be read (npm unreachable, a 404) like one with nothing newer: it is left out with a warning in the log, and the Upgrades view, the start-up check and `plugins check` all report it as up to date.
- `uninstallPlugin` is still not serialized with installs (Phase 1).

### Phase 11 (S1.P11), 2026-12-10

Landed as §6 entry 11 lists it. Each issue's test was written first and failed on `HEAD` (component: 8 cases; version checker: 5; route: 2; attention strip: 1; CLI: 3; the installer's pinned missing-stamp message: 1), so none was struck as not reproduced.

- **#573.** The Plugins card's note says a plugin works from the moment it is installed and an open page may want a refresh; the hosted-deployment sentence is gone. That sentence was the card's only use of `GET /api/v1/system/deployment`, so the card stops reading it and `queryKeys.system.deployment` is removed. The note is `qt-alert-info` now (it warns of nothing).
- **#586.** From what the server already reports: a switched-on plugin with `loadErrors` shows a red **Failed to load** badge in place of **Enabled**, and its errors under its capabilities. `pluginLoadErrors()` and `pluginProblemCount()` in `lib/hooks/use-plugins.ts` (the scan's refusals plus the failed loads) are the one count, read by the card's **Errors** figure and by the settings attention strip ("N plugins need attention"), which also left such a plugin out. `stats.errors` on the route is unchanged.
- **#587.** `runUpdateCheck()` (`version-checker.ts`) returns `{ updates, failed }`: a plugin whose packument could not be read, or whose check threw, is in `failed` with the reason, and the check throws, rather than answering nothing, when the installed plugins cannot be read. `checkForUpdates()` returns its `updates` for the start-up notice; `checkForUpdatesWithMetadata()` returns `{ upgrades, failed }` (each failure with the plugin's title) and no longer swallows errors, so the route answers a 500. `GET /api/v1/plugins?action=check-upgrades` gains `failed`. The Upgrades view lists failed plugins in a warning and says "All Plugins Up to Date" only when every plugin was checked; a check with no answer at all reads "The Update Check Went Astray" instead of "up to date". `quilltap plugins check` gives a failed plugin the status `check-failed` with the reason in `why` and a `CHECK_FAILED` warning, and `plugins upgrade` skips it with "the update check failed: …".
- **#577.** `assessPublishedVersion` answers a version whose `package.json` has no `quilltap` field with its own message (`missingPackageStampMessage`): the stamp is missing, Quilltap cannot tell which contract the build is for, and the author must publish a build stamped by the SDK. Code `CONTRACT_MISSING` as before, so the version is still not offered and every caller sorts it as before; a stamp present without `contract` keeps `assessContract`'s message. The tab label and the **Upgrades** figure count only installable versions (`isInstallableUpgrade`, which the Upgrade button's greying now asks too).

Departures:

- **A new field on the check's answer.** #587 cannot be told apart from "nothing newer" without the server saying so, and the list route's `loadErrors` had no counterpart for the check. `failed` is additive; its two readers (the Upgrades view and the CLI) are both changed here, and the CLI reads an older server's answer (no `failed`) as before. `API.md`'s generated region is unchanged (the registry declares no response shapes); its hand-written plugin notes were corrected, including a stale line that described `needsQuilltapVersion` as "the range its manifest asks for".
- **The missing-stamp message is one message, not a guess.** The packument carries only `package.json`, so the check cannot tell a contract-1 build stamped only in `manifest.json` from a contract-0 build. The message names what is missing and is accurate for both. The field it travels in is still `builtForOlderContract`, and the CLI status still `built-for-older-contract`: renaming either is a change to the route and the CLI schema for no reader's gain. Found, not fixed.
- **The start-up check is unchanged in what it stores.** `setPluginUpdateCheck` still records `available` and `needsNewerQuilltap`; a plugin it could not check is logged (warning) and not recorded, so `quilltap plugins ls`'s update column stays empty for it, which claims nothing. The issue asks for the Upgrades view and `plugins check`.
- **`plugins upgrade` changed too.** It reads the same check; without the change it would have printed "null …" as the skip reason for a failed plugin.
- **`packages/quilltap` changed, without a version bump** (it is synced by `update_version.sh`): `lib/plugin-server-commands.js`, the `plugins check` catalogue help, the `check-failed` status in the shared `judged` schema, the README.
- Tests: new `__tests__/unit/app/api/v1/plugins/check-upgrades.test.ts`; cases added to `plugins-tab.test.tsx` (the note, the failed-load card and count, the failed check and the failed request, the count), `AttentionStrip.test.tsx`, `version-checker.test.ts` and `plugin-server-commands.test.js`. Edited: the missing-stamp message in `version-checker.test.ts` and `installer-staged.test.ts` (the message is what #577 changes), and two `plugins-tab.test.tsx` cases that found the tab by "Upgrades (1)" for a version that cannot be installed (the count #577 removes); the test helper gained options for a plugin's fields, a failed list, a failed request and a hosted deployment.

Found, not fixed:

- `GET /api/v1/system/deployment` has no client left in the app.
- The "Breaking Changes Available" banner in the Upgrades view still fires for a new major version that cannot be installed.
- `help/plugins.md`'s troubleshooting links a heading on its own page (`#plugins-built-for-older-versions-of-quilltap`), which `help-docs.md` says the reader cannot follow. It predates this row.

### Phase 12 (S1.P12), 2026-12-10

Landed as §6 entry 12 lists it, closing #576. Each fault's test was written first and failed on `HEAD`: `semver.test.ts` (9 of 11 cases), `published-versions.test.ts` (the packument-order case; the others because the options argument is new), `version-checker.test.ts` (a plugin at `1.2.0-beta.1` offered nothing), `installer-staged.test.ts` (the refusal, the unchanged answer and the prerelease case), `plugin-server-commands.test.js` (`--to 1.2.0` from `1.2.0-beta.1`, and the downgrade mark). None was struck as not reproduced.

- **Precedence.** `compareVersions` in `lib/utils/semver.ts` follows semver 2.0.0: a prerelease below its release, numeric identifiers as numbers (of any length) and below alphanumeric ones, the longer list higher when the shorter is its prefix, build metadata ignored; unparseable input still falls back to text order. `isPrerelease` moved there from `published-versions.ts`. A test holds it equal to the `semver` package, which the version guard uses, on every pair of a list that includes Quilltap's `-dev.N` and `-bugfix.N` versions. `parseVersion` is unchanged.
- **Callers.** `published-versions.ts` and the installer change (below). `migrations/lib/baseline.ts` is unchanged in practice: every `introducedInVersion` is a bare `X.Y.Z`, and a release against its own prerelease birth version answered "not before" both ways (0 then, 1 now). `quilltap doctor`'s version check (through the core bundle) now warns when the instance was last opened by a later prerelease of the CLI's own release, which agrees with the version guard. The CLI's `plugins upgrade` had its own release-only copy; it now calls the core's `compareVersions`. `isNonBreakingUpdate` and the theme registry's `isNewerVersion` use `parseVersion` only and are unchanged.
- **Which version is offered.** The spec already settled the stable case (§9, Phase 8 part B: stable versions up to `latest`, and `latest` itself even as a prerelease), so the coordinator's default "a stable user is offered only stable versions" gives way to it on `latest`. Added: the installed version is itself a candidate (so an install never steps down only because the installed version is above `latest`), and a plugin installed at a prerelease is offered any version above it, stable or prerelease, past `latest` too. `chooseInstallableVersion` takes `{ installed, onlyNewer }` in place of its fourth `above` argument; the update check passes `onlyNewer`.
- **No silent downgrade** (owner's decision of 2026-12-10). Without a `version`, `installPlugin` holds the choice against the installed version (`judgeAgainstInstalled`): older is refused (`code: 'WOULD_DOWNGRADE'`, the route's `409` with `details: { code, installedVersion, newestVersion }`); equal is `unchanged` (the route's `200`, nothing downloaded or reloaded). An installed version that is not a version number cannot be compared, so the install goes on. An explicit `version` installs exactly, an older one included. The Browse view's **Install** shows both answers in the house voice; the Upgrades view and `plugins upgrade` always send a version, so neither can reach them.

Departures:

- **The installed version counts as a candidate.** Not in the issue; without it a plugin installed (by version) above the `latest` tag would be refused as a downgrade by every plain install, with a message that the newest installable version was older than one that installs.
- **`quilltap doctor` changed.** It reads the core's `compareVersions`; the change is the one the version guard already made.
- **`packages/quilltap` changed, without a version bump:** `lib/plugin-server-commands.js` (the core's comparison; its export `compareVersions` became `versionOrder`, which nothing imported), the rebuilt `lib/cli-core.generated.js`, and the README's `check` and `upgrade` paragraphs.
- The install action's registry description now names the refusal, so `API.md`'s generated table changed; its hand-written install notes gained the choice and the two answers.
- Tests: new `__tests__/unit/lib/utils/semver.test.ts`, `__tests__/unit/lib/plugins/published-versions.test.ts`, `__tests__/unit/app/api/v1/plugins/install-action.test.ts`; cases added to `version-checker.test.ts`, `installer-staged.test.ts`, `plugins-tab.test.tsx` (its toast mock gained `showInfoToast`, its stub a search answer and a chosen install answer) and `plugin-server-commands.test.js`. No existing case was changed.

Found, not fixed:

- The theme registry's `isNewerVersion` (`lib/themes/registry-client.ts`) is a second comparison that ignores prereleases, so a theme at `1.2.0-beta.1` is never offered `1.2.0`. Outside this row.
- `cli-no-hand-twins.test.ts` has no row for a hand-written version comparison in the CLI; its rows are keyed to the instance-core spec's phases, so none was added here.
