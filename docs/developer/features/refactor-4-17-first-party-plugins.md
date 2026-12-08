# Refactor 4.17 — First-party plugins built in-tree; the provider kit

**Status:** In progress (Phases 1–7 landed; Phase 8 built 2026-12-08, its existing-test edits await the coordinator, see §9). Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Builds the 17 bundled plugins with one script from one lockfile, moves them onto the SDK runtime the host lends, and replaces the per-provider boilerplate, the four OpenAI-style stream loops, the five embedding clients, the two search plugins' shared copy and the plugins' own URL fetchers with one kit. Fixes #484, #485, #486, #487, #483 and #528.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

A user whose provider stops answering waits: an image request, an embedding job, a web search or a "Test connection" click has no time limit, or the SDK's ten minutes per attempt (#484). A valid Google key is reported invalid when one hard-coded model fails, and every check spends a generation (#485). Serper results reach the model as "(Published: Invalid Date)" (#486). A developer who changes one provider behaviour edits up to eleven copies of it, bumps a version, and waits on seventeen separate `npm install`s; the release then ships bundles rebuilt from an unlocked install that nobody compared with the committed ones (#528).

Measured on 2026-12-07:

| What | Copies | How they differ |
|---|---|---|
| Build configuration | 17 `esbuild.config.mjs` (95–116 lines), 17 `tsconfig.json` | None. One hash across all 17 configs once comments and the plugin name are stripped; the 17 `tsconfig.json` are byte-identical. The `'@'` alias in each is dead: no plugin source imports `@/`. |
| Dependencies | 17 `package.json`, 17 `npm install`s, lockfiles ignored (`.gitignore` `plugins/**/package-lock.json`) | 548 MB of `plugins/dist/*/node_modules`. `scripts/build-plugins.ts` installs wherever `node_modules` is missing, which on a CI runner is everywhere (#528). Typechecking per plugin needs `scripts/lib/plugin-resolution-guard.ts` to catch a plugin that compiled against the root's copy of a package instead of its own. |
| Provider `index.ts` boilerplate (11 plugins) | 8 members, 1,143 lines | `formatTools`: 7 variants for 3 tool formats. `parseToolCalls`: 5 variants. `hasTextToolMarkers` / `stripTextToolMarkers`: identical in 10 of 11. `validateApiKey`, `getAvailableModels`, `createProvider`: wrappers around the provider class, in groups of 4 and 3 identical copies. |
| OpenAI-style chat stream loop | 4: `packages/plugin-utils/src/openai-compatible.ts`, and the `sendMessage` / `streamMessage` overrides in `qtap-plugin-deepseek/provider.ts`, `qtap-plugin-nanogpt/provider.ts`, `qtap-plugin-z-ai/provider.ts` | The base class reads no reasoning field. It drops streamed tool calls with no name; the three copies keep them. Each copy computes cache-adjusted usage itself. Z.AI does not extend the base at all. |
| Embedding HTTP clients | 5 (`openai`, `nanogpt`, `ollama`, `llamacpp`, `openrouter`) | OpenAI and NanoGPT are 181 of 199 lines alike. The User-Agent is sent on OpenAI's batch request only (#487). Only llama.cpp has a request timeout. `assertFiniteEmbedding` is called by two of the five. |
| Search plugins | 2 (`search-brave`, `search-serper`), 141 of 251 lines alike | The date guard exists in Brave's copy only (#486). |
| Address classifier | 5: `lib/net/ip-classifier.ts`, `qtap-plugin-curl/url-validator.ts`, `qtap-plugin-nanogpt/remote-image.ts`, `qtap-plugin-z-ai/remote-image.ts` (199 of 200 lines alike), and an unused one in `qtap-plugin-mcp/security.ts` | Three fetch loops beside the host's `safeFetch` (`lib/net/safe-fetch.ts`): `curl/pinned-fetch.ts` with `curl-handler.ts`, and the two `remote-image.ts`. |
| Image helpers | `toXImageModerationError` ×3 (OpenAI, Grok, Z.AI) plus OpenRouter's and Google's lists; `decodeBase64Text` ×2 (Anthropic, Grok) | Same bodies, different names. |
| Stop-word lists | 4: the built-in embeddings plugin's `STOP_WORDS` (126 words), `lib/embedding/embedding-service.ts` `extractSearchTerms` (126), `lib/memory/recall/gather.ts` `TEXT_SEARCH_STOP_WORDS` (76), `lib/memory/admission/novel-details.ts` (134) | 69–109 words shared between any two. |
| The `openai` SDK | Bundled into 6 plugins, 986 KB each | Of 12.4 MB of committed `index.js`: `openai` 5.9 MB, `@openrouter/sdk` 2.0 MB (97% of that plugin, for six `models.list` / `embeddings` calls), `@google/genai` and its transport 1.6 MB. |

Two plugin-level bugs sit outside those families: Google's key check (#485) and Z.AI declaring no thinking rule, so the profile editor never shows its reasoning-model warning under the `[Name]` prefill box for a Z.AI profile (#483).

## 2. Goal

- One build: `npm run build:plugins` typechecks every bundled plugin once, bundles all of them in one esbuild call from the root `node_modules`, stamps their manifests, and has a `--check` mode in `npm run lint` and the release job. A rebuild from a clean `npm ci` matches the committed bundles byte for byte.
- A bundled plugin directory holds its manifest, its TypeScript sources, its built `index.js` and its README. No `package.json`, build config, `node_modules` or version bump.
- Each bundled plugin compiles against `packages/plugin-sdk` source and takes `@quilltap/plugin-sdk`, `/runtime`, `/openai-compatible` and `zod` from the host at load (spec 1's lending). No plugin bundles the SDK or `openai`.
- The kit in the SDK: `defineProvider`, one OpenAI-style client and stream loop, one embedding client, one search skeleton, image helpers, one table of call budgets. A provider `index.ts` holds data and the code that is really that provider's.
- Plugins fetch URLs they did not choose through one host service, `safeFetch`, backed by `lib/net/safe-fetch.ts`. One address classifier remains, the host's.
- `@openrouter/sdk` is gone from the tree; `@google/genai` stays or goes by a stated test.

## 3. Non-goals

- The SDK package, its entry points, the contract version, `stampManifest`, `HOST_PROVIDED_MODULES`, the lending resolver, the `plugins/dist/_sdk/` host copy and its build script, the loader and capability table, install and upgrade, the `quilltap plugins` kit and the plugin developer guides: [the plugin contract spec](refactor-4-17-plugin-contract.md) (spec 1). §5.13 lists what this spec takes from it.
- Rewriting the `openai` or `@anthropic-ai/sdk` wire protocols on `fetch`. Sharing one lent `openai` (§5.7) removes the bundle weight without re-owning the Responses event stream.
- Manifest-only chat providers (a settled default: none) and a declarative search manifest; the search skeleton is code (§5.8).
- The manifest `providerConfig` mirror, `compatibility` floors and `permissions`: spec 1's manifest. The provider badge colours: spec 1 (#481) and the [profile kernel spec](refactor-4-17-profile-kernel.md).
- Ollama image attachments (a feature) and NanoGPT's cache subtraction on Anthropic-routed models (an unconfirmed lead).
- Typechecking `__tests__/` and `scripts/`, the shared grep-test walker and the other dead root dependencies (`node-fetch`, `ts-node`): the [gates and tooling spec](refactor-4-17-gates-and-tooling.md). That spec must not remove `openai` from the root `dependencies`: the lent `/openai-compatible` needs it at run time (§5.4).

## 4. Known state

**Verified** (read in the code, or run, on 2026-12-07):

- The config hashes above (`md5` over the 17 files, comments and names stripped); the 548 MB (`du`); the bundle composition (attributing each bundle's bytes by esbuild's `// node_modules/…` markers).
- Every vendor package a plugin installs resolves to one version across plugins and, where the root has it, to the root's: `openai` 7.71.0, `@openrouter/sdk` 1.5.184, `esbuild` 0.28.2, `zod` 4.6.7; `@anthropic-ai/sdk` 1.17.0, `@google/genai` 2.32.0, `@modelcontextprotocol/sdk` 1.32.2, `html-to-text` 10.0.1 exist only in plugin `node_modules`. `packages/plugin-utils/src` and `packages/plugin-types/src` have no commits since the 3.1.0 and 2.16.0 version bumps, so their sources are what the plugins install.
- The loader reads a plugin's `package.json` only for a display version, falling back to `manifest.version` (`lib/plugins/registry.ts:223`, `lib/tools/almanack/phase2-machinery.ts`), and for the npm package name, which only the npm upgrader uses. `determinePluginSource` returns `'included'` from the path before it reads `package.json`. The Default System Prompts plugin reads its own `package.json` at run time for its version (`index.ts:61`, pinned by `__tests__/unit/plugins/default-system-prompts-version.test.ts`).
- The tarball copies `plugins/dist/` whole (`scripts/build-standalone-tarball.mjs`, then `pruneRedundantPluginModules`); `Dockerfile` and `Dockerfile.ci` copy it and then `rm -rf /app/plugins/dist/*/node_modules`. Docker's production `node_modules` is `npm ci --omit=dev`. `outputFileTracingIncludes` in `next.config.js` lists `zod` and `@openrouter/**` but not `openai`, and no host code imports `openai`.
- The host imports the built-in embeddings plugin directly, without the plugin loader: `lib/background-jobs/handlers/embedding-refit.ts` (`import('@/plugins/dist/qtap-plugin-builtin-embeddings')`). Its sources import only types from the SDK today.
- The host uses `@openrouter/sdk` itself: `fetchOpenRouterPricing` in `lib/llm/pricing-fetcher.ts` imports it dynamically, beside a `fetch`-based public price fetch in the same file. It is a root devDependency, listed in `serverExternalPackages` and traced into the standalone tree.
- `qtap-plugin-mcp/sse-parser.ts` (168 lines) is imported by nothing; `isPrivateHost` in `qtap-plugin-mcp/security.ts` has no caller; Ollama's `createImageProvider` only throws, behind `imageGeneration: false`.
- The bug sites: `qtap-plugin-google/provider.ts` `validateApiKey` calls `generateContent` on `gemini-2.5-flash` and maps every error to `false`; `qtap-plugin-search-serper/index.ts` `formatResults` formats `new Date(publishedDate)` unguarded (`new Date('2 days ago')` is an invalid date, run on Node 24); `qtap-plugin-openai/embedding-provider.ts` `generateEmbedding` sends no User-Agent; `qtap-plugin-z-ai` declares no `thinkingTurnRule` and no `thinksByDefault`, and its static model list has no GLM-5.x chat model; every SDK client constructor and `fetch` named in #484 carries no timeout or signal.
- Correction to the audit's figure: the 11 provider `index.ts` files have 4,530 lines including blank lines, 4,180 without.

**Traced, not reproduced** (each gets a failing test before its fix; strike it if the test passes on `HEAD`):

- How long a hung non-chat call waits (#484): ten minutes per SDK attempt with two retries, unbounded on a bare `fetch`.
- That OpenRouter's `/embeddings` answers in the OpenAI shape, which the shared embedding client assumes (§5.8). A recorded response settles it.
- That the Gemini wire stream can be reproduced on `fetch` (§5.10). Phase 11 decides by test.
- That dropping nameless streamed tool calls in DeepSeek, NanoGPT and Z.AI changes nothing a user sees: a call with no name cannot be executed.
- Z.AI's server-side thinking default per model is taken from the plugin's own option help and `help/connection-profiles.md`, not from Z.AI.

## 5. Design

### 5.1 One build script

`scripts/build-plugins.ts` (the CLI: `npm run build:plugins`, `--check`, `--only <dir>…`) calls `buildBundledPlugins()` in a new `scripts/lib/plugin-build.ts`, which owns every esbuild and TypeScript option for bundled plugins. Per run:

1. Discover plugins: every `plugins/dist/qtap-plugin-*` directory with `manifest.json` and `index.ts` (the manifest `typescript` flag is not read; contract 1 deletes it).
2. Refuse to build if any `plugins/dist/*/node_modules` exists, naming the command that removes them. esbuild resolves from the importing file's directory first, so a stale per-plugin tree would silently win over the root.
3. Typecheck once: `tsc -p plugins/tsconfig.json`, which replaces `plugins/tsconfig.base.json`, keeps its compiler options (`ES2022`, `useDefineForClassFields: false`, `types: ["node"]`, `moduleResolution: "bundler"`), adds `include: ["dist/*/*.ts"]` (every plugin source is one level deep), and maps SDK names to source through `paths` (below). The root `tsconfig.json` keeps excluding `plugins/`: its ES2017 target and class-field semantics differ.
4. Stamp each manifest: `version` becomes the root `package.json` version without its prerelease suffix (`4.17.0` on `main` all cycle); from Phase 6, a moved plugin's manifest also goes through spec 1's `stampManifest`.
5. Bundle: one `esbuild.build()` per SDK mode (two during the transition, one after Phase 10), each with every plugin of that mode as `entryPoints: [{ in: 'plugins/dist/<dir>/index.ts', out: '<dir>/index' }]`, `outdir: 'plugins/dist'`, `absWorkingDir` the repository root, `tsconfig: 'plugins/tsconfig.json'` (so SDK sources compile with the plugins' class-field setting), and today's options carried over exactly: `bundle`, `platform: 'node'`, `target: 'node18'`, `format: 'cjs'`, `treeShaking`, no minify, no source map. `platform: 'node'` leaves Node built-ins external, so the hand list of built-ins goes; checked with esbuild 0.28.2 that `external: ['zod']` also covers `zod/v4`.
6. Import guard (an esbuild `onResolve` plugin): a bare import from a plugin's own source must be a host-provided module, an SDK name, or listed for that plugin in `VENDOR_PACKAGES`; a relative import must stay inside the plugin's directory. Imports made by SDK or vendor code are not checked. This replaces the release checklist's grep for reach-ins and makes the resolution guard unnecessary.
7. `--check` builds into a temporary directory and compares every `index.js` and stamped `manifest.json` with the tree; any difference exits 1 and names the files.

SDK modes. **Legacy** (Phases 3–5, and unmoved plugins until Phase 10): externals as today (`react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime`, `next`, `next-auth`, `zod`); `@quilltap/plugin-types` and `@quilltap/plugin-utils` (and `/tools`, `/openai-compatible`) are bundled from their frozen in-tree sources by esbuild `alias` and tsconfig `paths`, the same mapping `jest.config.ts` uses, never to the new SDK (spec 1 §5.11). **Contract 1**: externals are `HOST_PROVIDED_MODULES`, imported from the SDK source; nothing from the SDK is bundled. A plugin's mode is read from its imports; a plugin importing both sets of names fails the build. After Phase 10 the legacy mode, its aliases and its `paths` entries go.

`builtin-embeddings` is loaded by the host without the lending resolver, so the build fails if its bundle contains `require("@quilltap/plugin-sdk`. It keeps type-only SDK imports.

### 5.2 Vendor dependencies at the root

Two options, against the five things that matter:

| | Root `devDependencies` | Per-plugin `package.json` + committed lockfiles |
|---|---|---|
| Standalone tarball, Electron | Unchanged: vendor code is inlined in `index.js`; the tarball's per-plugin prune has nothing left to do | Unchanged, plus the prune |
| Docker | Unchanged: the builder already runs a full `npm ci`; `--omit=dev` keeps devDependencies out of the image | 17 installs in the builder |
| CI time | The one cached `npm ci` the setup action already runs | 17 uncached installs per build |
| `/npm-update-deps` | One `npm update` and one lockfile | 17 updates, 17 lockfiles, 17 version bumps |
| Isolation | One version of each vendor package for every plugin and the host | Per-plugin versions; today they are identical anyway |

Choice: root `devDependencies`. The isolation per-plugin installs buy is not used (every shared package resolves to one version), and its cost is the resolution guard, 548 MB and #528. The import guard (§5.1) keeps a plugin from reaching a host package by accident. No npm workspaces.

`VENDOR_PACKAGES` in `scripts/lib/plugin-build.ts`: anthropic `@anthropic-ai/sdk`; google `@google/genai`; deepseek, grok, nanogpt, openai, openai-compatible, z-ai `openai` (until Phases 9–10, then type-only); openrouter `@openrouter/sdk` (until Phase 4); mcp `@modelcontextprotocol/sdk`; curl `html-to-text`. A test holds every listed package equal to a root `dependencies` or `devDependencies` entry.

Files that change in Phase 3:

| File | Change |
|---|---|
| `package.json` | devDependencies gain `@anthropic-ai/sdk` `^1.17.0`, `@google/genai` `^2.32.0`, `@modelcontextprotocol/sdk` `^1.32.2`, `html-to-text` `^10.0.1`, `@types/html-to-text` `^9.0.4` (the ranges the plugins declare). `openai` stays in `dependencies`. `lint` gains `tsx scripts/build-plugins.ts --check`. |
| `package-lock.json` | Regenerated by `npm install`; the resolved versions must equal §4's. |
| `scripts/build-plugins.ts`, new `scripts/lib/plugin-build.ts` | §5.1. `--install` and `--parallel` go. |
| `plugins/tsconfig.json` (new), `plugins/tsconfig.base.json` (deleted) | §5.1. |
| 17 × `plugins/dist/*/package.json`, `esbuild.config.mjs`, `tsconfig.json` | Deleted. |
| `scripts/lib/plugin-resolution-guard.ts`, `__tests__/unit/scripts/plugin-resolution-guard.test.ts` | Deleted. |
| `.gitignore` | `!plugins/tsconfig.base.json` becomes `!plugins/tsconfig.json`; `plugins/**/package-lock.json` goes; `plugins/**/node_modules/` stays. |
| `scripts/build-standalone-tarball.mjs` | `pruneRedundantPluginModules` and `packageNameOf` deleted. |
| `Dockerfile`, `Dockerfile.ci` | The `rm -rf /app/plugins/dist/*/node_modules` steps and their comments deleted. |
| `.github/workflows/release.yml` | `build-app` runs `tsx scripts/build-plugins.ts --check` before "Build plugins", so the shipped bundles are the committed ones. `ci.yml` needs nothing: its lint job runs `npm run lint`. |
| `plugins/dist/qtap-plugin-default-system-prompts/index.ts`, `default-system-prompts-version.test.ts` | Version read from `manifest.json`; the test compares with the manifest and the root version. |
| `.claude/commands/npm-update-deps.md` | The plugin discovery, bump and per-plugin update steps go; after the root update, `npm run build:plugins` and commit the bundles. |
| `.claude/release-checklist/plugins.md` | Goal, the reach-in grep (now the build's guard), "must bundle plugin-utils", and the version-match step rewritten. |
| `CLAUDE.md` (Hard stops), `docs/developer/rules/workflow.md` ("Plugin changes"), `docs/developer/DEVELOPMENT.md` ("Building Plugins") | The rule becomes: change the source, run `npm run build:plugins`, commit the bundle; no version bump; lint fails on a stale bundle. |

### 5.3 A bundled plugin directory afterwards

`manifest.json`, `index.ts` and its other `*.ts` files, `index.js` (built, committed), `README.md` where one exists, plus `prompts/*.md` (Default System Prompts) and `LICENSE` (Z.AI). The per-plugin `types.ts` re-export blocks (12 files, 23–37 lines) go as each plugin moves to the SDK; curl's and MCP's `types.ts` hold real types and stay.

`package.json` goes. Nothing in the host needs it for a bundled plugin (§4). Spec 1's `stampPackageJson` exists so a registry listing can be judged without a download, which never applies to a bundled plugin; spec 1's `plugins validate` must therefore skip the `package.json` stamp comparison when the directory has no `package.json`.

Versions: a bundled plugin ships with the host and is never update-checked (`version-checker.ts` reads npm plugins only), so it carries the host's `X.Y.Z`, stamped by the build. The per-plugin patch-bump rule is retired in Phase 3. Settings > Plugins shows `4.17.0` for every bundled plugin; `help/plugins.md` says so.

### 5.4 The lent runtime in every channel

Spec 1 writes the host copy of the three SDK entries to `plugins/dist/_sdk/{index,runtime,openai-compatible}.js` and resolves `HOST_PROVIDED_MODULES` to it before normal resolution, for every plugin. Where that copy is found:

| Channel | Bundled plugins found at | `_sdk` | `zod` | `openai` (required by `_sdk/openai-compatible.js`) |
|---|---|---|---|---|
| Dev (`tsx server.ts`) | `<cwd>/plugins/dist` | committed, beside them | root `node_modules` | root `node_modules` |
| Standalone tarball, and the Electron shell, which runs the tarball's `server.js` with the same layout | copied whole by `build-standalone-tarball.mjs` | copied with them | traced (`./node_modules/zod/**/*` is listed) | **not traced today** |
| Docker (both images) | `COPY … plugins/dist` | copied with them | production `node_modules` | production `node_modules`, because `openai` is a `dependencies` entry |

The resolver must derive the `_sdk` path from the same constant the scanner uses for bundled plugins (`PLUGINS_DIST_DIR` in `lib/plugins/manifest-loader.ts` today), so it is found wherever they are. One addition is needed in `next.config.js` `outputFileTracingIncludes['/*']`: `'./node_modules/openai/**/*.js'` and `'./node_modules/openai/**/package.json'` (3.6 MB of the package's 35 MB; the rest is type declarations and source maps; `openai` has no dependencies of its own). It lands in Phase 6, the first phase that loads a plugin through the lent copy, so the tarball check there covers all three entries. Nothing else is added.

### 5.5 Call budgets (#484)

The chat path keeps `LLMParams.requestTimeoutMs`. Every other provider call gets its budget from one table in `/runtime` (beside spec 1's request-budget helpers, which move there from `packages/plugin-utils/src/providers/request-budget.ts`):

| Kind | Budget | Why this number |
|---|---|---|
| `keyCheck` (`validateApiKey`) | 15 s | Equals `NANOGPT_CHECK_TIMEOUT_MS`, `OLLAMA_METADATA_TIMEOUT_MS` and `OPENAI_MODERATION_TIMEOUT_MS` |
| `modelList` (model lists, catalogs, image model lists) | 15 s | Same |
| `embedding` (one text or a batch) | 120 s | Equals llama.cpp's `EMBEDDING_TIMEOUT_MS`; covers local servers |
| `image` (generation) | 300 s | Equals `DEFAULT_REQUEST_TIMEOUT_MS` |
| `search` | 30 s | Equals `safeFetch`'s default |
| `imageDownload` | 60 s | Equals `remote-image.ts`'s `TIMEOUT_MS` |

```ts
type CallKind = 'keyCheck' | 'modelList' | 'embedding' | 'image' | 'search' | 'imageDownload';
callBudgetMs(kind: CallKind, overrideMs?: number): number
callSignal(kind: CallKind, outer?: AbortSignal): AbortSignal          // for fetch
sdkCallOptions(kind: CallKind): { timeout: number; maxRetries: 0 }    // for SDK clients
```

A budget is a ceiling, so SDK retries are off for budgeted calls (the existing rule in `buildSdkRequestOptions`); a failed embedding job is retried by the job queue (`maxAttempts` defaults to 3 in `queue-service.ts`). A plugin may pass a shorter override (llama.cpp's 10 s metadata limit stays). `ImageGenParams` and `EmbeddingOptions` gain no budget field: no host caller has a budget to pass.

Phase 2 fixes #484 before the SDK exists and without touching the frozen packages: every unbounded non-chat call in the plugins gets the existing published helpers with the existing default, `buildSdkClientOptions({ requestTimeoutMs: DEFAULT_REQUEST_TIMEOUT_MS })` (300 s, no retries) on SDK clients, `httpOptions.timeout` on `GoogleGenAI`, and `signal: buildRequestAbortSignal({})` on `fetch`. OpenRouter's SDK calls are bounded when the SDK goes (Phase 4). Each batch phase then moves its plugins onto `callSignal` / `sdkCallOptions`, which shortens key checks and model lists to 15 s.

### 5.6 `defineProvider` and the derived tool hooks

In `/runtime`. Takes spec 1's contract-1 `ProviderPlugin` with the boilerplate members optional and returns a complete one:

```ts
defineProvider<P extends TextProvider>(spec: {
  pluginName: string;                       // logger name, e.g. 'qtap-plugin-deepseek'
  metadata; config; icon?;
  provider: (baseUrl?: string) => P;        // becomes text.createProvider
  staticModelIds?: readonly string[];       // merged into getAvailableModels; returned when the call fails
  validateApiKey?: ProviderPlugin['validateApiKey'];   // override
  text: Omit<ProviderPlugin['text'], 'createProvider' | 'getAvailableModels' | 'tools'> & {
    getAvailableModels?: …;                 // override
    tools: { format: ToolFormatType; textMarkers?: 'xml' | 'tool-use'; /* optional overrides of each hook */ };
  };
  image?; embedding?;
}): ProviderPlugin
```

Filled in: `validateApiKey(key, baseUrl)` calls `provider(baseUrl).validateApiKey(key)`, logs and returns `false` on a throw; `text.getAvailableModels` unions the provider's list with `staticModelIds` and falls back to them; `text.tools.formatTools` and `parseToolCalls` come from `format` (`openai`: pass through definitions that have `function`; `anthropic` and `google`: `/runtime`'s converters and parsers), and the three text-marker hooks from `textMarkers` (`xml`, the default, is the 10-plugin family; `tool-use` is Google's). The derivation lives in the kit, not the host: the converters and parsers are runtime code, which the host does not import (spec 1), and a host copy would be a second one. A provider that omits the hooks without the kit still gets the host's existing fallback (OpenAI shape, with a warning).

DeepSeek, before and after: `index.ts` is 265 lines; lines 165–200 (three wrappers), 203–262 (five tool hooks) and 13 import lines go, `provider: () => new DeepSeekProvider()` and `staticModelIds: STATIC_MODEL_IDS` come in. Expected about 160 lines, and its 23-line `types.ts` goes. Across the 11 providers the eight members measured 1,143 lines; about 1,000 go.

### 5.7 One OpenAI-style client and stream loop

In `/openai-compatible`, the one SDK entry that may import a third-party package:

- `openAIClient({ apiKey, baseURL?, call, headers? })`, where `call` is a `CallKind` or `{ requestTimeoutMs }`: the only `new OpenAI(` in the tree. It sets the budget, the retries and the Quilltap User-Agent. Plugins import `openai` for types only, so the six plugins stop bundling it (§1: 986 KB each) and the host lends one copy.
- `OpenAICompatibleProvider` gains the hooks its subclasses now get by overriding `sendMessage` and `streamMessage` whole: `reasoningFields: readonly string[]` (default none; DeepSeek and Z.AI `['reasoning_content']`; NanoGPT `['reasoning', 'reasoning_content']`), `cacheReadsFrom(usage): number` (default `prompt_tokens_details.cached_tokens`; DeepSeek `prompt_cache_hit_tokens`; NanoGPT its two dialects), `assistantWireMessage(msg, wire)` (the `reasoning_content` echo on tool-call turns), and `extraRequestTools(params)` (Z.AI's web search). The existing `profileParamAllowlist`, `normalizeProfileParam`, `applyProfileParams` and `buildRequestBody` stay. One stream loop and one `sendMessage` serve all four; streamed tool calls with no name are dropped everywhere, with a debug log.
- `normalizeCacheUsage({ prompt, completion, cacheReads, cacheWrites? })` goes in `/runtime` (pure arithmetic), and the Responses-API (OpenAI, Grok) and `fetch`-based (OpenRouter, llama.cpp) providers call it too, so the subtraction exists once.
- Z.AI moves onto the base class; its own client, message conversion and usage arithmetic go.

### 5.8 Embedding, image and search helpers

All in `/runtime`, `fetch`-based, no third-party imports:

- `createOpenAIStyleEmbeddingProvider({ providerName, baseUrl, embeddingsPath = '/embeddings', listModels?: { path, filter? }, extraHeaders? }): EmbeddingProvider`. Sends `Content-Type`, `Authorization` and the Quilltap User-Agent on every request (#487 cannot recur), bounds each call with `callSignal('embedding')`, runs `assertFiniteEmbedding` on every vector, and maps 401, 429, 404 and network failures to spec 1's `pluginError` codes. OpenAI, NanoGPT and OpenRouter use it. llama.cpp (55 of 199 lines alike) and Ollama (`/api/embed`) keep their own files and take the budget and the finiteness check.
- `toModerationRejection(error, { providerName, codes?, phrases?, patterns? })` returns spec 1's `ModerationRejectionError` when the error matches, else the error unchanged; it replaces the three `toXImageModerationError` copies and OpenRouter's and Google's lists. NanoGPT keeps mapping nothing. `decodeBase64Text(data)` replaces the Anthropic and Grok copies.
- `downloadImage(url, { label, maxBytes = 25 MiB, maxRedirects = 3, timeoutMs = callBudgetMs('imageDownload') })` returns `{ data, mimeType }` through `hostFetch` (§5.9) with `schemes: ['https:']`. The two `remote-image.ts` files go.
- `defineSearchProvider({ pluginName, metadata, config, icon?, request(query, maxResults, apiKey): { url, method, headers, body? }, parse(json): SearchResult[], statusMessages: Record<number, string> })` fills `executeSearch` (with `callSignal('search')` and the shared error envelope `{ success: false, error, totalFound: 0, query }`), `validateApiKey` (a one-result search) and `formatResults` from `formatSearchResults(results)`. The date rule: a parseable date prints as `toLocaleDateString()`; any other non-empty text prints as given ("Published: 2 days ago"); none prints no label. Brave and Serper become about 60 lines each.

### 5.9 `safeFetch` as a host service

Removes the plugin copies of the address classifier and fetch loop (five classifiers, three loops; §1) in favour of the host's.

- **Contract** (spec 1's host-services module in the SDK): `QuilltapHostServices` gains `safeFetch: HostFetch` under the key `__quilltap_safe_fetch` (a new field and key, per the wire-format rule).

```ts
type HostFetch = (url: string, options: {
  maxBytes: number; method?: string; headers?: Record<string, string>; body?: string | Uint8Array;
  timeoutMs?: number; signal?: AbortSignal;
  redirect?: 'follow' | 'manual'; maxRedirects?: number;
  allowUrl?: (url: string) => string | null;   // per hop; a string refuses with that message
  overflow?: 'error' | 'truncate'; schemes?: Array<'http:' | 'https:'>;
}) => Promise<{ url: string; status: number; statusText: string; ok: boolean;
  headers: Headers; body: Uint8Array; truncated: boolean; redirected: boolean }>;
```

- **Host**: `lib/plugins/host-services.ts` provides it as an adapter over `safeFetch` in `lib/net/safe-fetch.ts`, which gains the four options curl and the image download need (`redirect: 'manual'` returns a 3xx unfollowed; `allowUrl`; `overflow: 'truncate'`; `schemes`). The adapter always sends `Accept-Encoding: identity`, as `safeFetch` does when the caller sets none, so no decoder is needed in a plugin. Failures reject with an `Error` whose `code` is the `SafeFetchErrorCode`, or `REFUSED` from `allowUrl`. `docs/developer/rules/api-and-security.md` adds that a plugin reaches `safeFetch` through this service.
- **Plugin**: `hostFetch(url, options)` in `/runtime` reads the service. The single fallback: outside a host it rejects with code `HOST_SERVICE_MISSING`. Tests pass a fake through spec 1's `createTestHost({ safeFetch })` in `/testing`. A contract-1 plugin never runs under a host without the service, because the host loads only contract 1.
- **Callers**: curl (`url-validator.ts` keeps `parseUrlPatterns` and `urlMatchesPatterns`, passed as `allowUrl`; `pinned-fetch.ts`, the classifier half of `url-validator.ts` and curl's redirect loop and capped reader go; `location: false` maps to `redirect: 'manual'`, `MAX_READ_BYTES` to `overflow: 'truncate'`); NanoGPT and Z.AI image downloads (`downloadImage`). MCP talks to operator-configured servers through its SDK transports and is not a caller; only its unused function goes.

### 5.10 `@openrouter/sdk` out; `@google/genai` evaluated

**OpenRouter** (Phase 4). The plugin's eight `new OpenRouter(` sites (`embedding-provider.ts` ×3, `image-provider.ts` ×2, `provider.ts` ×2, `pricing-fetcher.ts`) become `fetch` calls against `/api/v1/models` and `/api/v1/embeddings` with `buildRequestAbortSignal`; chat is already `fetch`. The host's `fetchOpenRouterPricing` reuses the file's existing `fetch` path with the key's `Authorization` header. Removed with it: the root devDependency, `'^@openrouter/sdk$'` in `jest.config.ts` `moduleNameMapper` and its `transformIgnorePatterns` entry, `__mocks__/@openrouter/sdk.ts`, `'@openrouter/sdk'` in `serverExternalPackages` and `'./node_modules/@openrouter/**/*'` in `outputFileTracingIncludes`. `openrouter-text-provider.test.ts`, `openrouter-image-provider.test.ts` and `openrouter-no-callmodel.test.ts` move to `fetch` mocks. The bundle loses 2.0 MB.

**Google** (Phase 11). Replace `@google/genai` (1.6 MB with its transport) with `fetch` against `streamGenerateContent?alt=sse`, `generateContent` and `models` if, and only if, recorded fixtures for five paths (streamed text, streamed thought parts, function calls, a safety block, usage) replay through the `fetch` client to the same `StreamChunk`s and `LLMResponse`s as through the SDK. The SSE reader it needs, `readServerSentEvents(body)`, goes in `/runtime`. If any path differs, the SDK stays and §9 records which path and why. The image provider is already `fetch` and is not touched.

### 5.11 One query stop-word list

`lib/text/stop-words.ts` exports `QUERY_STOP_WORDS`, the built-in embeddings plugin's 126-word list verbatim. `extractSearchTerms` (`lib/embedding/embedding-service.ts`) and `TEXT_SEARCH_STOP_WORDS` (`lib/memory/recall/gather.ts`) use it. The plugin keeps its own copy because that list decides the vocabulary of every stored built-in vector and must never change by accident; a test holds the two sets equal, so a change to either fails. `novel-details.ts` keeps its 134-word list: it filters capitalised words out of proper-noun detection, a different job. Not behaviour-neutral: keyword fallback search loses 17 stop words and gains 17; text recall's list goes from 76 words to 126, 3 of its current words dropped.

### 5.12 Dead code in plugins

`qtap-plugin-mcp/sse-parser.ts` and its `SSEEvent` type; `isPrivateHost` in `qtap-plugin-mcp/security.ts`; Ollama's throwing `createImageProvider`; the `'@'` alias (with the configs); the twelve `types.ts` re-export blocks (as plugins move).

### 5.13 What this spec needs from spec 1

| Needed | Spec 1 phase | Needed before this spec's phase |
|---|---|---|
| `packages/plugin-sdk` with `.`, `/runtime`, `/openai-compatible`, `/testing`; `HOST_PROVIDED_MODULES`; `stampManifest`; `createTestHost`; the request-budget helpers in `/runtime`; `ModerationRejectionError` and `pluginError` | 5 | 6 |
| The `_sdk` host copy, the lending resolver for every plugin, `jest.config.ts` and root `tsconfig.json` mappings for the SDK, contract-0 and contract-1 bundled plugins loading side by side | 5 | 6 |
| `packages/plugin-types` and `packages/plugin-utils` kept in the tree, frozen, until this spec's Phase 10 | 5–9 | 3–10 |
| `isReservedToolName` in `/runtime` (MCP stops using `BUILTIN_TOOL_NAMES`) | 6 | 7 |
| `plugins validate` skipping the `package.json` stamp when a directory has none (§5.3) | 7 or 9 | none (its Phase 9 runs `validate` on bundled plugins) |

This spec gives spec 1: OpenRouter's manifest gains `EMBEDDING_PROVIDER` when it moves (Phase 10), and MCP's `disconnectAll` is wired to `dispose` (Phase 7), as spec 1 §5.11 asks. Spec 1's Phase 9 (deleting the old packages, the legacy path and the aliases) can run once Phase 10 here has landed.

### 5.14 Docs, help and the CHANGELOG

Every phase records its change in `docs/CHANGELOG.md`. Help: #485, #486 and #483 in Phase 1 (`help/connection-profiles.md`, the reasoning-model warning now covers Z.AI; `help/web-search-provider.md` if it describes result dates); #484 in Phase 2 (`help/image-generation-profiles.md`, `help/embedding-profiles.md`, `help/web-search-provider.md`, `help/api-keys-settings.md`: a provider that does not answer fails after a stated time); Phase 3 (`help/plugins.md`: the bundled version badge shows the Quilltap version; its "use the bundled plugins as examples" line points at the developer documents instead); the later batches change only what is visible (Phase 6 search dates, Phase 10 the 15-second key check). No schema, migration, export or backup change in any phase. `docs/developer/rules/workflow.md` and `CLAUDE.md` change in Phase 3; `api-and-security.md` in Phase 7; `.claude/commands/update-documentation.md` needs no new entry.

## 6. Phases

Phases 1–5 need nothing from spec 1. Phases 6–10 move the plugins in five batches, smallest risk first, each releasable on its own: a moved plugin loads through the lent copy, an unmoved one keeps its bundled legacy copy, and spec 1's loader accepts both. Phases 1 and 2 follow today's plugin rule (patch bump in `package.json` and `manifest.json`, then `npm run build:plugins`); from Phase 3 every phase that touches a plugin runs `npm run build:plugins` and commits the bundles, with no version bump. Changes to `packages/plugin-sdk` (Phases 6–11) publish at release under spec 1's rule; no phase edits `packages/plugin-types` or `packages/plugin-utils`.

1. **Plugin bug fixes in place** (#485, #486, #487, #483). `qtap-plugin-google/provider.ts` `validateApiKey` lists models (`ai.models.list()`, first page) and returns `false` on a throw, as Anthropic, OpenAI and Grok do. `qtap-plugin-search-serper/index.ts` `formatResults` applies §5.8's date rule. `qtap-plugin-openai/embedding-provider.ts` `generateEmbedding` sends the User-Agent. `qtap-plugin-z-ai/index.ts` declares `thinkingTurnRule: { optionKey: 'thinking', enabledValues: ['enabled'], disabledValues: ['disabled'] }`, and `models.ts` sets `thinksByDefault: true` on the hybrid-reasoning text models its option help names (`glm-4.6`, `glm-4.5`, `glm-4.5-x`, `glm-4.5-air`, `glm-4.5-airx`, `glm-4.5-flash`); a GLM-5.x chat model has no static entry, so its "(model default)" case waits for a model metadata source (profile kernel spec). Version bumps: google, search-serper, openai, z-ai. Not neutral (four fixes). Small.
2. **Bound every non-chat call** (#484, except OpenRouter's SDK calls). §5.5's interim helpers at every site #484 names and any the grep-test finds. Version bumps for each plugin whose source changes (anthropic, google, grok, nanogpt, ollama, openai, openrouter for its `fetch` catalog, search-brave, search-serper, z-ai). Not neutral: a hung call now fails after five minutes. Small.
3. **The in-tree build** (#528). §5.1–§5.3, every file in §5.2's table. Legacy mode only. **Needs the human once:** delete the local `plugins/dist/*/node_modules` (the build refuses until they are gone). Verified by `npm run build:plugins` from a clean `npm ci`, `--check` passing in CI, the full unit suite, and V4test. Behaviour-neutral for users except the version badges; the bundles differ from today's in path comments and in plugin-utils compiled from source instead of its published build (the same source, §4). Medium.
4. **`@openrouter/sdk` out; dead plugin code** (finishes #484 for OpenRouter). §5.10 first half, §5.12 except the `types.ts` blocks. Not neutral at the edges: OpenRouter's embeddings and model lists are now bounded. Small–Medium.
5. **One query stop-word list.** §5.11. Host only. Not neutral (recall margins). Small.
6. **Lent runtime; batch A: Default System Prompts, built-in embeddings, Brave, Serper.** Contract-1 mode in the build; the four plugins import `@quilltap/plugin-sdk` and `/runtime` and are stamped; `/runtime` gains the call-budget table, `defineSearchProvider` and `formatSearchResults`; Brave and Serper move onto them; the `openai` tracing lines (§5.4). The smallest plugins prove the lending path in every channel: build the tarball and both Docker images and load all four from each. **Needs the human:** run the Electron shell on this phase's tarball. Needs spec 1 Phase 5. Neutral except Brave's date label. Medium.
7. **`safeFetch` host service; batch B: curl, MCP.** §5.9; `lib/net/safe-fetch.ts`, `lib/plugins/host-services.ts`, the contract's host services, `/runtime` `hostFetch`, `createTestHost`; curl rewritten over it; MCP moves, uses `isReservedToolName`, wires `dispose`. Needs spec 1 Phase 6. Neutral for curl's results, which the existing curl tests prove. Medium.
8. **`defineProvider`; batch C: llama.cpp, Ollama.** §5.6 lands with the two `fetch`-based local providers; `callSignal` replaces their local constants where the table's value is not shorter. Both manifests declare `providerConfig.runsLocally: true`, the fact spec 1's contract adds for the profile-kernel spec. Neutral (parity tests). Medium.
9. **One stream loop; batch D: OpenAI-compatible, DeepSeek, NanoGPT, Z.AI.** First, stream-parity fixtures recorded from today's code (§7). Then §5.7, `openAIClient`, the embedding client for NanoGPT, `toModerationRejection` and `downloadImage`; Z.AI onto the base class; the two `remote-image.ts` go. Not neutral at one edge (nameless tool calls). Large; the highest-risk phase, because the Salon depends on the exact chunk sequence.
10. **Batch E: OpenAI, Grok, OpenRouter, Anthropic, Google.** `defineProvider` for all five; `openAIClient` for OpenAI and Grok (no plugin bundles `openai` after this); the embedding client for OpenAI and OpenRouter; the image helpers; `normalizeCacheUsage` in the Responses-API and `fetch` providers; OpenRouter's manifest gains `EMBEDDING_PROVIDER`. Google, Grok and Z.AI gain `image.getOptionsSchema`, built from the fields the host's hand-written image options panel renders for them today, so [the profile-kernel spec](refactor-4-17-profile-kernel.md) can retire that panel. The legacy build mode, its aliases and `paths` go. Unblocks spec 1 Phase 9. Neutral (parity tests). Large.
11. **`@google/genai` evaluated.** §5.10 second half: fixtures first, then the decision rule. Neutral if adopted (the fixtures are the proof). Medium.

## 7. Tests and gates

- Phase 1: `__tests__/unit/plugins/google-validate-key.test.ts` (mocked SDK: `generateContent` rejects with 404, `models.list` resolves, the key is valid; `generateContent` is never called); `search-serper.test.ts` gains the relative-date case; `__tests__/unit/plugins/openai-embedding-user-agent.test.ts`; `__tests__/unit/plugins/z-ai-thinking-turn-rule.test.ts` (`evaluateThinkingTurn` with Z.AI's rule and model facts).
- Phase 2: `__tests__/unit/plugins/plugin-call-budgets.test.ts`, a grep-test over plugin sources using the TypeScript parser: every `new OpenAI(`, `new Anthropic(`, `new GoogleGenAI(` passes a timeout and every `fetch(` passes a `signal` (OpenRouter's SDK sites allowed until Phase 4; from Phase 6, moved plugins must use `callSignal` / `sdkCallOptions` / `openAIClient`). `metadata-fetch-timeouts.test.ts` grows a hanging-call case per kind: key check, model list, embedding, image, search.
- Phase 3: `__tests__/unit/scripts/plugin-build.test.ts`: the import guard refuses an undeclared package and a relative escape; `VENDOR_PACKAGES` entries are root dependencies; `plugins/tsconfig.json` `paths` equal the `jest.config.ts` mappings; no `plugins/dist/*` holds `package.json`, `esbuild.config.mjs` or `tsconfig.json`. The `--check` gate runs in `npm run lint` and in `release.yml`. `default-system-prompts-version.test.ts` reads the manifest.
- Phase 4: a grep-test that `@openrouter/sdk` appears in no `package.json`, `jest.config.ts`, `next.config.js` or source file.
- Phase 5: `__tests__/unit/lib/text/stop-words.test.ts` (equal to the plugin's set); the existing recall and fallback-search tests, updated where a word moved.
- Phase 6: `search-provider-skeleton.test.ts` (date rule, error envelope, key check); `__tests__/unit/plugins/bundled-plugin-sdk-imports.test.ts`, whose list of moved plugins grows each batch, fails if a moved plugin imports an old SDK name or bundles a host-provided module (after Phase 10 it covers all 17, which is the grep-test spec 1's Phase 9 needs); the build's built-in-embeddings guard.
- Phase 7: `host-services-contract.test.ts` pins the new key; `__tests__/unit/plugins/host-fetch.test.ts` (fake host, missing host); `safe-fetch.test.ts` covers the four new options; curl's tests move to the fake host (`curl-pinned-fetch.test.ts` deleted, `curl-url-validator.test.ts` keeps the pattern cases, the classifier cases already live in `ip-classifier.test.ts`); a grep-test that no plugin source imports `dns`, `node:dns`, `net` or `node:net`.
- Phase 8: `__tests__/unit/plugins/provider-tool-hooks-parity.test.ts`, written before the hooks are deleted: each provider's old `formatTools`, `parseToolCalls` and text-marker outputs on a fixed set of inputs, compared with `defineProvider`'s. A grep-test that a moved provider's `index.ts` defines none of the eight members (Google's `textMarkers: 'tool-use'` is data, not an override).
- Phase 9: `__tests__/unit/plugins/openai-compatible-stream-parity.test.ts` with fixtures in `__tests__/fixtures/plugins/openai-stream/<provider>-<case>.json` (plain text, reasoning, tool call, nameless tool call, usage with cache reads), recorded from today's code before the refactor and replayed after; `embedding-client.test.ts`; `remote-image-download.test.ts` becomes `download-image.test.ts`; a grep-test that `new OpenAI(` appears only in the SDK's `/openai-compatible` source.
- Phase 10: the Phase 8 and 9 parity tests extended to the batch; the `openai` grep-test now also requires type-only imports of `openai` in plugin sources.
- Phase 11: `__tests__/unit/plugins/google-stream-parity.test.ts` over the five recorded paths.
- New grep-tests use the shared file walker from the gates and tooling spec once it exists.
- By hand on V4test: Phase 1, a Google key check and the Z.AI warning; Phases 3 and 6–11, Settings > Plugins lists all 17, and a streamed chat on every provider V4test has a key for, a web search, and a curl call; Phase 9, a thinking turn with a tool call on DeepSeek, NanoGPT and Z.AI where keys exist.

Size: Large. Risk: Medium overall; High in Phase 9 (stream chunk sequence) and Medium in Phase 6 (the lending path in four channels).

## 8. Decisions

**Decided by the owner (2026-12-07):**

1. Bundled plugins are built in-tree against the SDK source and get the SDK runtime from the host at load; no publish step for first-party work. A sample plugin built against the published package and `quilltap plugins validate` in CI keep the public contract honest (spec 1).
2. One `@quilltap/plugin-sdk` with contract, runtime, testing and `openai-compatible` entries; `@quilltap/plugin-types` and `@quilltap/plugin-utils` deprecated at once; the host accepts only the new contract version.

**Settled in this spec:**

- The settled defaults stand as given: one build script owning esbuild and TypeScript configuration; committed bundles with a CI check; the network helper as one host service; `@openrouter/sdk` dropped first and `@google/genai` evaluated second; no manifest-only chat providers. (Before Phase 3.)
- Vendor packages are root `devDependencies` with one lockfile, because per-plugin isolation is unused and costs 548 MB, the resolution guard and #528. (Before Phase 3.)
- `openai` stays in root `dependencies`, because the lent `/openai-compatible` requires it at run time in Docker and the tarball. (Before Phase 6.)
- Bundled plugins lose `package.json`; their version is the host's `X.Y.Z`, stamped by the build; the per-plugin bump rule is retired, because a bundled plugin ships only with the host. (Before Phase 3.)
- One esbuild call per SDK mode for all plugins, and one `tsc` run over `plugins/tsconfig.json`; the root `tsconfig.json` keeps excluding plugins, because its target and class-field semantics differ. (Before Phase 3.)
- The bundle gate is `build-plugins --check` in `npm run lint` and in `release.yml`, on the pattern of the CLI's generated files, so it runs locally and on every PR. (Before Phase 3.)
- The build refuses to run with stale `plugins/dist/*/node_modules` instead of deleting them. (Before Phase 3.)
- The only tracing addition is `openai`'s CommonJS files and `package.json`s (3.6 MB), not the whole 35 MB package. (Before Phase 6.)
- Phase 2 bounds every call at the existing 300-second default to fix #484 without editing the frozen packages; the per-kind table (15 s key checks and model lists, 120 s embeddings, 300 s images, 30 s search, 60 s image downloads) arrives with the batches. (Before Phase 2.)
- No budget field is added to `ImageGenParams` or `EmbeddingOptions`, and budgeted SDK calls do not retry. (Before Phase 6.)
- `defineProvider` derives the tool hooks from `text.tools.format`; the host derives nothing new, because the parsers are runtime code the host does not import. (Before Phase 8.)
- Plugins reach `openai` only through `openAIClient` in the lent `/openai-compatible`, instead of a `fetch` rewrite of the OpenAI wire protocols. (Before Phase 9.)
- Streamed tool calls with no name are dropped in every OpenAI-style provider. (Before Phase 9.)
- The shared embedding client serves OpenAI, NanoGPT and OpenRouter; llama.cpp and Ollama keep their own. (Before Phase 9.)
- A search date that does not parse is shown as written, for Serper now and for both plugins once they share the formatter. (Before Phase 1.)
- Google's key check lists models and returns `false` on any throw, as the other three SDK providers do. (Before Phase 1.)
- Z.AI's `thinksByDefault` is set only on the hybrid-reasoning static models; no GLM-5.x entry is invented. (Before Phase 1.)
- `safeFetch`'s plugin service has the options its three callers need, sends `Accept-Encoding: identity`, and rejects with `HOST_SERVICE_MISSING` outside a host; tests use `createTestHost`. (Before Phase 7.)
- The search skeleton is code, not a declarative manifest. (Before Phase 6.)
- The query stop-word list lives in the host and is held equal to the built-in embeddings plugin's by a test, because that plugin's list fixes stored vectors; `novel-details.ts` keeps its own. (Before Phase 5.)
- The plugins move in five batches (A: prompts, built-in embeddings, search; B: tools; C: local providers; D: the OpenAI-compatible family; E: the rest), each releasable, with the old in-tree packages kept frozen until the last. (Before Phase 6.)
- `@google/genai` is replaced only if all five recorded Gemini paths replay identically on `fetch`. (Before Phase 11.)

## 9. Outcome

### Phase 1 (S2.P1), 2026-12-07

Landed as §6 Phase 1 lists. Google's `validateApiKey` lists models and returns `false` on any throw; Serper shows a date that does not parse as written (§5.8); OpenAI's single-text embedding request sends the Quilltap User-Agent; Z.AI declares its `thinkingTurnRule` and marks the six GLM-4.5/4.6 hybrid-reasoning models `thinksByDefault`. Each issue's test failed on `HEAD`. Versions: google 1.1.70, search-serper 1.0.39, openai 1.0.86, z-ai 1.1.49 (`manifest.json` equal to `package.json` in each); only those four bundles changed on rebuild. The host already reads `thinkingTurnRule` and `thinksByDefault` as the spec assumed.

Departures and findings:

- A GLM-5.x model at "(model default)" still gets no `[Name]` warning, as §8 accepts; the help page says so.
- The Google test takes the SDK mock through `jest.requireActual('@google/genai')`, because the package is not installed at the root and a typed import would add a test type error.
- `help/api-keys-settings.md` no longer implies a Google key test can fail for lack of credit.
- Found, not fixed: the Serper, Brave, NanoGPT and Z.AI tests import the committed `index.js` bundle, so a source change without a rebuild goes untested until S2.P3's build gate; a Z.AI profile saved in the old object form (`thinking: { type: 'enabled' }`) matches neither rule value, so the editor's warning falls back to the model default (sending is unaffected).

### Phase 2 (S2.P2), 2026-12-07

Landed as §5.5 describes, with no `packages/` change: 35 non-chat call sites in ten plugins are bounded at the existing 300-second default (SDK clients through `buildSdkClientOptions({ requestTimeoutMs })`, `GoogleGenAI` through `httpOptions.timeout`, `fetch` through `buildRequestAbortSignal`). OpenRouter's SDK calls are held at today's count by the grep-test, for S2.P4. Versions: anthropic 1.0.81, google 1.1.71, grok 1.0.73, nanogpt 1.2.32, ollama 1.0.69, openai 1.0.87, openrouter 1.0.88, search-brave 1.0.3, search-serper 1.0.40, z-ai 1.1.50. All 38 new behavioural cases failed on `HEAD` (each a never-answering call that must still be pending at 299,999 ms and settled at 300,000 ms). #484 stays open until Phase 4.

Departures and findings:

- The grep-test is `plugin-call-budgets-guard.test.ts` (TESTING_GUIDE names grep-tests `*-guard`, `*-fence` or `*-chokepoint`). The SDK cases sit in their own `sdk-call-timeouts.test.ts`, with a helper `__tests__/helpers/hanging-sdk-call.ts`.
- OpenRouter's image `fetch` is bounded too: #484 names it and the grep-test covers every `fetch`.
- `__tests__/unit/openrouter-image-provider.test.ts`'s hand mock of `@quilltap/plugin-utils` gained a never-firing `buildRequestAbortSignal`.
- Found, left for the batches: DeepSeek, NanoGPT and OpenAI-compatible key checks and model lists go through the frozen `OpenAICompatibleProvider.createClient` (300 s, two retries, so up to 15 minutes), and Z.AI's `createClient` likewise; the help text hedges with "some providers are tried again". A key check that times out reports "invalid", as every network error already does.

### Phase 3 (S2.P3), 2026-12-07

Landed as §5.1–§5.3 describe, legacy SDK mode only, with every file in §5.2's table. `scripts/lib/plugin-build.ts` holds discovery, the `node_modules` refusal, the one `tsc -p plugins/tsconfig.json`, the manifest stamp, one esbuild call, the import guard, `--check` and the built-in embeddings rule; `scripts/build-plugins.ts` is its command line. The root devDependencies resolve to §4's versions; the lockfile was regenerated with the system npm 11.21.0 and keeps every `libc` line. `npm run build:plugins` followed by `--check` passes, and so does `npm run lint`, which now runs it.

Departures and findings:

- **No `tsconfig` option for esbuild.** esbuild applies a tsconfig it is handed to every file, `node_modules` included, and `strict` there means `alwaysStrict`: with `tsconfig: 'plugins/tsconfig.json'` the Google bundle gained `"use strict"` in 40 third-party CommonJS modules written for sloppy mode (`debug`, `jws`, `json-bigint`, `retry`, …). Left to discover its own, esbuild reads `plugins/tsconfig.json` for plugin sources, each frozen package's tsconfig for the SDK sources (target ES2020, so assignment semantics for class fields, as their published builds had) and none for vendor code, which is what the per-plugin builds did. `tsc` still runs with `plugins/tsconfig.json`.
- **Manifests are stamped before esbuild reads them.** Z.AI imports its `manifest.json`, so the bundle carries the version. The build serves each plugin's manifest to esbuild already stamped (an `onLoad`), so a build after a version change and a `--check` right after it agree.
- **Bare imports from the SDK sources resolve from the repository root.** `packages/plugin-utils/node_modules` (left by the package's own development install, absent on CI) would otherwise give a local bundle a second `openai` and paths CI cannot reproduce.
- **`--check` compares in memory** (esbuild `write: false`) instead of building into a temporary directory; nothing is written either way.
- **`--only` still type-checks every plugin**: one `tsc` over the shared config costs about a second.
- **The anthropic SDK was installed as `@anthropic-ai/sdk@1.17.0`** (saved as `^1.17.0`), because the registry's newest 1.x is now 1.18.0 and §4's version was the one asked for. The other four resolved to §4's versions as ranges.
- **Bundle differences**, normalised for path comments and the identifiers esbuild names after paths (`index_exports` becomes `qtap_plugin_<name>_exports`): none in builtin-embeddings, curl, grok, llama.cpp, Ollama, OpenAI, OpenRouter, Brave and Serper beyond declaration order; Default System Prompts reads `manifest.json`; Z.AI's embedded manifest version; one shared copy of plugin-utils' logger and version helpers in DeepSeek, NanoGPT and OpenAI-compatible, where the published `index` and `openai-compatible` entries each carried one (plus the source's JSDoc comments and a renamed `RateLimitError`); MCP's `fs` reached as `node:fs`; plugin-utils' unused `require("fs")` gone from every bundle; Google takes the root's hoisted `safe-buffer` 5.1.2 in place of 5.2.1 (both export Node's own `buffer` on Node 18+).
- Also changed, as stale under the new rule: `.claude/release-checklist/deps.md`, the release checklist summary in `DEVELOPMENT.md`, the bundled-plugin note in `PROVIDER_PLUGIN_DEVELOPMENT.md`, and the build sections of the DeepSeek, NanoGPT and Z.AI READMEs (two of which said to run `npm install` in the plugin's folder). The ignored per-plugin `package-lock.json` files were deleted locally, since the ignore rule for them went. The `workflow.md` gates table gained the bundle row.
- Three existing tests outside §5.2 compare a plugin's `manifest.json` version with its deleted `package.json`: `search-brave.test.ts` and `llamacpp-provider.test.ts` ("agrees with its manifest") and `lib/plugins/config-secrets.test.ts` (the MCP case).
- **Under tsx the host loaded each bundled plugin's `index.ts`, not its `index.js`.** Found on the V4test pass: the job child failed to load 16 of 18 plugins with `Cannot find module '@quilltap/plugin-utils'`. tsx's resolver answers a `.js` request with a sibling `.ts` when the requester is not in `node_modules` and the root tsconfig sets `allowJs`, which it does; `loadPluginModuleFile` requires through `createRequire(<cwd>/)`, so both hold, in the dev server and in the job child it forks with the same `execArgv`. This was always so in development: the per-plugin `node_modules` held plugin-utils, so the sources loaded, and the committed bundles ran only in production. A bundled plugin's `package.json` played no part (the load fails the same way with one in place); §4 and §5.3 stand. Fix: `loadPluginModuleFile`'s resolver returns the main file the manifest names when the resolver offers a TypeScript file for it, and a fresh load also drops that path from the require cache. `__tests__/unit/lib/cli-core/load-module-tsx-child.test.ts` forks a child from a tsx parent with `execArgv: process.execArgv`, as the job host does, and loads a fixture with a throwing `index.ts` beside its `index.js` and all 17 bundles; both cases fail without the fix. Production runs plain `node server.js` (standalone tarball, Electron shell, both Docker images' runtime stage), which has no such resolver: all 17 bundles copied to a folder with no `package.json` or `node_modules` load under plain Node with only `zod` lent, as before.
- Not run here: `npm ci` from clean (left to CI) and the V4test pass.

### Phase 4 (S2.P4), 2026-12-07

Landed as §5.10's first half and §5.12 describe, without the `types.ts` blocks. The plugin's eight `new OpenRouter(` sites are gone: a new `openrouter-api.ts` holds `listOpenRouterModels` (`GET /models`), `listOpenRouterEmbeddingModels` (`GET /embeddings/models`), `createOpenRouterEmbeddings` (`POST /embeddings`) and `openRouterHeaders`, each `fetch` bounded by `buildRequestAbortSignal({})` (300 s, no retries; §5.5's 15 s and 120 s arrive with Phase 10). The chat and image-generation paths take the same headers helper; their bodies and URLs are unchanged. The host's `fetchOpenRouterPricing` shares one `requestOpenRouterModels(apiKey?)` with the public price fetch, so it carries the key and the file's 3-second `OPENROUTER_FETCH_TIMEOUT_MS`. Everything §5.10 lists as removed is removed, plus the `allowScripts` entry, the `jest.integration.config.ts` mapping and pattern, the `VENDOR_PACKAGES` entry and "OpenRouter SDK" on the About page; knip's config never named the package. The lockfile, regenerated with the system npm 11.21.0, loses only `node_modules/@openrouter/sdk` 1.5.184 and the root range; no other resolved version moved and no `libc` line changed. The OpenRouter bundle went from 2,118,692 to 70,262 bytes; Ollama's from 65,896 to 65,730; MCP's is unchanged (the dead files were never bundled).

Not neutral at the edges, as §6 says. A provider that never answers ends each call after five minutes: Fetch Models shows no models, a key test reports the key invalid, image Fetch Models falls back to the labelled built-in list, the embedding model list is empty, and an embedding task fails with the timeout error and is retried by the job queue. The SDK had no time limit and retried 5xx answers and connection errors with backoff for up to an hour (its default `retryConfig`); there are no retries now. The SDK's attribution header was `X-OpenRouter-Title` with the User-Agent string; every request now sends `X-Title: Quilltap`, as chat already did. The keyed price fetch now records `maxCompletionTokens`, as the public one did.

Tests: `__tests__/unit/plugins/openrouter-sdk-removed-guard.test.ts` (§7: the package name in no `package.json`, Jest or Next.js config, source, test or committed bundle); `__tests__/unit/plugins/openrouter-fetch-calls.test.ts` (chat model list, both key checks, image model list, embedding model list, single and batch embeddings, each on success, on an HTTP error and on a server that never answers, settling at 300,000 ms); `__tests__/unit/lib/llm/pricing-fetcher-openrouter.test.ts` (the keyed fetch on success, HTTP error and the 3-second timeout, and the public fetch without the key). Edited because they mocked the SDK or held its sites: `openrouter-text-provider.test.ts`, `openrouter-image-provider.test.ts` (model discovery on a `fetch` mock), `openrouter-no-callmodel.test.ts` (the deleted mock folder left its roots) and `plugin-call-budgets-guard.test.ts` (its OpenRouter allowance, which §7 Phase 2 held only until this phase, is gone).

Departures and findings:

- The embedding model list keeps the SDK's endpoint, `GET /embeddings/models`, which §5.10's two URLs do not name.
- The plugin's `pricing-fetcher.ts` was converted as §5.10 says, but nothing imports it (only the README's examples); it is not in the bundle. Left for the owner: delete it, or keep it as an example.
- Found, not fixed: OpenRouter image model discovery reads top-level `output_modalities`, `architecture.outputModality` and `supported_generation_methods`, none of which `GET /models` returns (the field is `architecture.output_modalities`; the SDK's camel-cased `architecture.outputModalities` was not read either). Discovery has therefore always found nothing and thrown, so image Fetch Models shows the built-in list and the image profile's key check (`validate-key`, which lists image models) reports "OpenRouter listed no image-output models for this API key" for every key. The fetch rewrite keeps the same three fields, so the behaviour is unchanged; the plugin's dead `pricing-fetcher.ts` has the same reads. Also, an unfiltered `GET /models` lists text-output models only, so an image-only model would not appear even with the field fixed.
- Found, not changed: a failed keyed price fetch leaves OpenRouter with no prices until the day-long cache expires, because `fetchProviderPricing` schedules the 5-minute retry only for catalog providers. With the new 3-second limit this is likelier than before.
- `help/` is unchanged: `embedding-profiles.md`, `image-generation-profiles.md` and `api-keys-settings.md` already state the five-minute limit for every provider, which is now true of OpenRouter; there is no OpenRouter-only help page.

### Phase 5 (S2.P5), 2026-12-07

Landed as §5.11 describes. `lib/text/stop-words.ts` exports `QUERY_STOP_WORDS`, the plugin's `STOP_WORDS` word for word (126); `extractSearchTerms` and `significantQueryWords` (which replaced `TEXT_SEARCH_STOP_WORDS`) read it; `__tests__/unit/lib/text/stop-words.test.ts` holds it equal to the plugin's set and checks both sites. The plugin and `novel-details.ts` are unchanged. Both sites already dropped words of two letters or fewer, so `s`, `t`, `i`, `me`, `we`, `he`, `up` and `am` change nothing.

Word-level differences:

- Keyword fallback search (126 distinct words before; "been" and "being" were listed twice). No longer stop words: may, might, must, shall, need, dare, used, yet, both, either, neither, also, any, because, while, although, though. New stop words: else, about, against, up, down, out, off, over, under, again, further, s, t, don, now, having, doing.
- Text recall (76 words before). No longer stop words: may, might, shall. New stop words (53): else, against, during, above, below, down, further, once, here, there, all, each, few, more, most, other, some, such, only, own, same, too, very, s, t, just, don, now, i, me, myself, we, ours, ourselves, you, yours, yourself, yourselves, he, him, himself, she, hers, herself, itself, they, them, theirs, themselves, am, having, doing, ought. In text recall these words neither fetch candidates through the per-word `searchByContent` lookup nor count in `scoreTextMatch`'s denominator.

Departures and findings:

- `architecture/layers.json` names `text` under `core`: the layering gate fails on an unassigned top-level `lib/` entry, and `lib/text/` imports nothing.
- A third consumer the spec did not name: `survivingLines` (`lib/memory/recall/deliver.ts`) uses `significantQueryWords` to decide whether a line survived compression (word share, three-word minimum), so pronouns no longer count there either.
- The recall probe fixture's slot O4 (`__tests__/fixtures/recall-probes/probe-set.json`) was recaptured with the owner's sign-off: its query's "they" no longer counts, so its significant words go from 6 to 5, every row's text score rises (0.07→0.08, 0.1033→0.12, 0.12→0.14), and rows …147 and …155 swap at positions 6 and 7. Salience and multiplier labels are unchanged, the other eight slots are byte-for-byte unchanged, and the gold-at-head total holds. No other existing test changed.
- `quilltap recall-replay` replays against a live instance and shows this change only on text-fallback turns and in compressed-section survival; it was not run.

### Phase 6 (S2.P6), 2026-12-07

Landed as §6 Phase 6 lists. `scripts/lib/plugin-build.ts` has the contract-1 mode: a plugin's mode is read from its sources' imports with `ts.preProcessFile` (type-only imports count), a plugin naming both the SDK and a legacy package fails the build, and a plugin naming neither stays legacy until Phase 10. In contract-1 mode the externals are the contract's `HOST_PROVIDED_MODULES` (imported from the SDK source), the import guard allows only those, Node built-ins and the plugin's `VENDOR_PACKAGES` (`/testing` is refused), and the manifest goes through `stampManifest`. `plugins/tsconfig.json` maps the three lent SDK entries to source. One esbuild call per mode; the 13 unmoved bundles are byte-for-byte unchanged.

Default System Prompts, built-in embeddings, Brave and Serper import `@quilltap/plugin-sdk` and `/runtime` and are stamped `contract: 1`, `sdkVersion: 1.0.0`. Their manifests lost the contract-0 fields (`compatibility`, `typescript`, `frontend`, `styling`, every `colors`). The built-in embeddings plugin is a contract-1 `ProviderPlugin` with only an `embedding` part (the parts `adaptFlatProviderPlugin` gave it), imports SDK types only, and lost its `types.ts`. `/runtime` gained `CALL_BUDGETS_MS`, `callBudgetMs`, `callSignal`, `sdkCallOptions`, `defineSearchProvider` and `formatSearchResults`; Brave is 153 lines and Serper 121, about half of each being API types, constants and the icon. `next.config.js` traces `openai`'s `*.js` and `package.json` files.

Proof in the channels:

- **Standalone tarball** (`npm run build:standalone`): `plugins/dist/_sdk/` ships, and `node_modules/openai` is traced at 3.6 MB as §5.4 predicted. Under plain Node 24, the host's `loadPluginModuleFile` (esbuild-bundled from `lib/cli-core/plugins/load-module.ts`) with the unpacked tarball as app root loaded all four: each manifest passed the contract schema and `assessContract`, each module `checkExportShape`; the SDK requests resolved to the tarball's `_sdk/`; a fixture requiring `/openai-compatible` loaded with `openai` from the tarball's `node_modules`. The tarball's `server.js`, started on a spare port with a throwaway data directory (and the stripped native modules copied in, as the shell supplies them), loaded all 17 plugins with no load error: 12 providers (built-in embeddings among them), 2 search providers, 22 system prompts from one plugin.
- **Docker**: deferred; the daemon was not running on the build machine. Both images need the four plugins loaded from `/app/plugins/dist` with `openai` from the production `node_modules` (runbook §9).
- **Electron shell** (the owner, 2026-12-07): the desktop shell ran this phase's tarball (`QUILLTAP_STANDALONE_DIR`, a fresh instance); every plugin loaded, the four moved ones at 4.17.0. A V4test run was not possible: the shell checks the instance's `minServerVersion` against the latest published release before it reads the override.

Departures and findings:

- **`defineSearchProvider` takes more than §5.8 sketches**, to keep Brave and Serper neutral: `apiName` (the generic error reads `"<apiName> error: <status> <statusText> - <body>"`, as both did), `parse(json, maxResults)` (Brave cuts to `maxResults`; Serper puts its knowledge-graph entry first only below it), `errorMessage(status, body)` before `statusMessages` (Brave tells an invalid key, a missing plan, a spent quota and a rate limit apart by the body's code), and the skeleton adds the Quilltap User-Agent unless the request sets one. A failure that is not an `Error` now reads "Unknown error during <apiName> search" (Brave and Serper said "… Brave web search" / "… Serper web search"); an abort reason from another realm is read by its `message`.
- **A search key check uses the `keyCheck` budget (15 s)**, not `search`, per §5.5's table; a search uses 30 s. The host's own `WEB_SEARCH_TIMEOUT_MS` in `web-search-handler.ts` was already 30 s, so in the Salon only the key test is shorter than before.
- **`callBudgetMs`'s override is a ceiling**: a longer override is ignored. `callSignal` falls back to a hand-joined signal where `AbortSignal.any` is missing (Node 18).
- **Existing-test edits that change assertions**, made by the coordinator because the design forces them (the subagent's edits were refused as outside its allowance):
  - `search-brave.test.ts` › "identifies itself as BRAVE" and `search-serper.test.ts` › "should have colors set": they assert `metadata.colors`, which contract 1 deletes (spec 1 §5.3; S1.P5 removed the same assertion from `search-provider-registry.test.ts` at the owner's word). The edit removes those expectations; it also clears the five `TS2339` errors `npm run typecheck:tests` now reports in those files.
  - `metadata-fetch-timeouts.test.ts` › the Brave and Serper key-check and search cases: they expect the 300-second interim budget; the edit gives `settlesAtBudget` a budget argument and passes `callBudgetMs('keyCheck')` and `callBudgetMs('search')`.
  - `plugin-build.test.ts` › "maps the SDK names in plugins/tsconfig.json exactly as jest.config.ts does": the three new `paths` entries make it fail; the edit reads the SDK entries from `jest.config.ts` too (less `/testing`, never lent) and expects 7 mappings instead of 4.
- Edited under the row's allowance: `search-brave.test.ts` › the date case (Brave's date label); `legacy-contract.test.ts` › "every bundled provider derives the capabilities it declared" (it loads the moved built-in embeddings bundle; a stamped plugin's parts are now compared with its manifest's `providerConfig.capabilities`, not adapted); the `/runtime` export snapshot in `sdk-surface.test.ts` (six new names).
- Corrected: the Default System Prompts manifest said `promptCount: 21`; the plugin ships 22 prompts.

### Phase 7 (S2.P7), 2026-12-07

Landed as §5.9 describes. The contract's `QuilltapHostServices` gains `safeFetch: HostFetch` under the new key `__quilltap_safe_fetch`, with `HostFetchOptions`, `HostFetchResponse` and `HostFetchErrorCode` (type exports only, so the contract's value surface is unchanged). `lib/net/safe-fetch.ts` gains the four options (`redirect: 'manual'`, `allowUrl`, `overflow: 'truncate'`, `schemes`) and the code `REFUSED`; `lib/plugins/host-services.ts` provides `hostSafeFetch`, which never passes `allowPrivate`, replaces any `Accept-Encoding` with `identity`, and rejects with an `Error` carrying the failure's code (anything uncoded is `NETWORK`). `/runtime` gains `hostFetch` (rejecting with `HOST_SERVICE_MISSING` outside a host) and `createTestHost` takes `safeFetch`. curl and MCP import `@quilltap/plugin-sdk` and `/runtime`, are stamped `contract: 1`, and lost the contract-0 manifest fields. curl sends every request through `hostFetch` with its allowlist as `allowUrl`; `pinned-fetch.ts`, the classifier half of `url-validator.ts` (which keeps `parseUrlPatterns` and `urlMatchesPatterns`, plus `allowlistRefusal`), the redirect loop and the capped reader are gone, and `location: false` is `redirect: 'manual'`, `MAX_READ_BYTES` is `overflow: 'truncate'`. MCP renames around `isReservedToolName` and its `plugin.dispose()` calls `disconnectAll`. The SDK host copy was rebuilt; only the curl and MCP bundles changed on `npm run build:plugins`.

Proof: the existing curl redirect cases (`curl-handler-redirects.test.ts`, moved to the test host over the host's real `hostSafeFetch` and `safeFetch`, with `node:dns` mocked and a scripted `node:https`) keep their names and expectations; the pinned-address case reads the addresses from the transport's recorded `lookup` instead of `pinnedFetch`'s argument. New: `__tests__/unit/plugins/host-fetch.test.ts` (the key pinned; `hostFetch` through a fake host, outside a host and under a test host without the service; the adapter's options, header and error codes), `curl-host-fetch.test.ts` (15 cases, most over the real service: the allowlist asked before DNS, private literals and names on the first hop and on a redirect, curl's old error words, headers, a JSON body through a 303, truncation, rendering; and what curl asks of the host), `mcp-plugin-contract.test.ts` (renaming through the host service, the left-out case, `dispose` closing every connection and a later use reconnecting), `plugin-address-check-guard.test.ts`, and ten `safeFetch` cases for the new options in `safe-fetch.test.ts`.

Departures and findings:

- **The grep-test allows two files.** §7's "no plugin source imports `dns`, `node:dns`, `net` or `node:net`" fails on `HEAD` for NanoGPT's and Z.AI's `remote-image.ts`, which Phase 9 moves onto `hostFetch`. `plugin-address-check-guard.test.ts` names those two as an allowance that must be emptied in Phase 9 (a further case fails when an allowed file no longer needs it).
- **`allowUrl` runs after the scheme and credential checks and before DNS**, so curl's allowlist now answers before the address check: a private literal off the allowlist is reported as off the allowlist ("URL not in allowlist…") where curl used to say "Access to private/local addresses is blocked". Both are refusals; nothing is sent either way. Every other error text is curl's old one: curl tells a redirect hop from the first request by how many URLs its `allowUrl` has seen, and prefixes "Redirect blocked:" as before.
- **curl's body is never compressed now.** It used to ask for `gzip, deflate, br` and decode; the service always asks for `identity` (§5.9), and replaces a model-supplied `Accept-Encoding`. curl's time limit (`maxTime`, at most 60 s) now also covers reading the body; before, the timer was cleared once the headers arrived.
- **`safeFetch` changes for every caller, all additive:** a body may be a `Uint8Array`; a request with a body sends `Content-Length` (it was sent chunked); a signal aborted before the call is honored (it used to surface as `NETWORK`). `SafeFetchResponse` gains `truncated`.
- **MCP's reserved list.** Before, MCP prefixed around plugin-utils' 22 `BUILTIN_TOOL_NAMES` and the host refused the rest (S1.P6). Now every reserved name is prefixed (`<server>_<tool>`, the rule MCP already used for two servers sharing a name), and a tool whose prefixed name is reserved too is left out with a warning in the plugin log, since the host would refuse it. The tool generator takes a predicate instead of a set and returns `skipped`. `disconnectAll` no longer stops at a server that fails to close, and clears `initialized`; `dispose()` also resets the plugin's own "initialized" memo, because the loader re-uses a cached module when a plugin is switched back on.
- `mcp-plugin-contract.test.ts` requires the plugin's `index.ts` by path: `@/plugins/dist/qtap-plugin-mcp/index` resolves to the committed `index.js` first under Jest, which carries its own connection manager.
- The MCP README described a `mcp_{server}_{tool}` prefix the code never used, and said private addresses were blocked (MCP allows them on purpose); both corrected with the naming section.
- Existing-test edits the design forces, written as a diff for the coordinator (none applied here): `curl-handler-redirects.test.ts` (onto the test host, as above), `curl-pinned-fetch.test.ts` (deleted, §7), `curl-url-validator.test.ts` (the classifier and resolved-validation cases removed, §7), `sdk-host-services-contract.test.ts` (the host now writes a fourth key; the one-door case counts it) and the `/runtime` export snapshot in `sdk-surface.test.ts` (`hostFetch`). Until they are applied, those five files fail and `npm run typecheck:tests` reports five new errors in the three curl files.
- Coordinator's checks: the full gate (28,118 unit and 303 integration tests). V4test: curl and MCP load at 4.17.0 in the main process and the job child; a Run Tool `curl` call to an allowlisted public URL answered 200 through the host service; an allowlisted `127.0.0.1:3005` was refused as a private address; an off-list URL was refused by the allowlist; switching MCP off and on ran `dispose()` in both processes with no error. Not run: an MCP server with a tool named `search` (the unit tests cover it), and the channel checks; Phase 6's lending path is unchanged, so the tarball and Docker loads are the same as Phase 6's.

### Phase 8 (S2.P8), 2026-12-08

Landed as §5.6 describes. `/runtime` gains `defineProvider` (`packages/plugin-sdk/src/runtime/providers/define-provider.ts`, with the types `ProviderSpec`, `ProviderTextSpec`, `ProviderToolsSpec` and `TextToolMarkers`). It takes the identity, `provider(baseUrl)`, optional `staticModelIds`, the text part less `createProvider`, `getAvailableModels` and the hooks, and `text.tools: { format, textMarkers? }`, and returns a complete contract-1 `ProviderPlugin`: `validateApiKey` asks `provider(baseUrl).validateApiKey(key)` and answers `false` with an error log on a throw; `text.getAvailableModels` answers the provider's list as it is, then the static IDs it lacks, and the static IDs alone when listing throws; `text.createProvider` is `provider`; `formatTools` and `parseToolCalls` come from `format` (`openai` passes through tools with `function`, `anthropic` normalises and converts as the Anthropic plugin does, `google` converts and reads `functionCalls` first as the Google plugin does), and the three text-marker hooks from `textMarkers` (`xml`, the default; `tool-use`, with Google's whitespace clean-up). Every derived hook keeps the old try/catch (an empty list and an error log). A hook, key check or model list given in the spec wins. llama.cpp and Ollama import only `@quilltap/plugin-sdk` and `/runtime`, are stamped `contract: 1`, export `plugin = defineProvider({…})`, and lost their `types.ts`; both manifests declare `providerConfig.runsLocally: true` and lost `compatibility`, `typescript`, `frontend`, `styling` and `colors`. `LOCAL_PROVIDERS` is untouched (S5.P13 reads the flag). `index.ts` went from 446 to 364 lines (llama.cpp) and 504 to 362 (Ollama), most of what remains being the options schemas; the bundles from 68,066 to 49,352 and 65,730 to 45,314 bytes. The SDK host copy was rebuilt; only these two bundles changed.

Call budgets, site by site (§5.5, "where the table's value is not shorter"):

- Ollama: the key check (`/api/tags`, chat and embedding providers) takes `callSignal('keyCheck')`, the model list, the catalog (`/api/tags`, `/api/show`) and the embedding provider's `/api/show` lookup `callSignal('modelList')`. All were `OLLAMA_METADATA_TIMEOUT_MS` (15 s), equal to the table's; the constant is deleted.
- llama.cpp: `llamaCppRequest` takes a `call` kind (default `modelList`) in place of `timeoutMs`, and bounds the request with `callSignal(call, undefined, shorterBudgetMs(call))`. **Kept:** `METADATA_TIMEOUT_MS` (10 s) for `keyCheck` and `modelList`, passed as the override, because the table's 15 s would be longer (§5.5 names it). The embedding request takes the table's 120 s; its `EMBEDDING_TIMEOUT_MS`, equal to it, is deleted. **Kept:** `MANAGEMENT_TIMEOUT_MS` (30 s) for load, unload, download and delete, passed as the caller's own signal, because the table has no kind for a management command. The `/models/sse` progress listen keeps its 1.2 s sampling window, which is not a budget. Chat keeps `LLMParams.requestTimeoutMs` in both plugins.
- **Not neutral:** Ollama's `/api/embed` and legacy `/api/embeddings` requests were bounded by the interim `buildRequestAbortSignal({})` (300 s, Phase 2), not by a constant of the plugin's; §5.5 moves each batch's interim sites onto the table, so they now take `callSignal('embedding')`, 120 s, as llama.cpp's always did. `help/embedding-profiles.md` says so. Keeping 300 s would need the moved-plugin rule of `plugin-call-budgets-guard.test.ts` to allow the interim helper again.

Proof: `__tests__/unit/plugins/provider-tool-hooks-parity.test.ts`, with the shared cases in `__tests__/helpers/tool-hook-cases.ts` (4 tool lists, 10 native responses, 12 texts for the three marker hooks) and the outputs of the hand-written hooks recorded from the `HEAD` bundles into `__tests__/fixtures/plugins/tool-hooks/{qtap-plugin-llamacpp,qtap-plugin-ollama}.json` before the move. On `HEAD` the host's view of each plugin (through `adaptFlatProviderPlugin`) gave the recorded outputs; after the move both the plugin and a bare `defineProvider` with only the format and markers give them. `__tests__/unit/plugins/local-provider-call-budgets.test.ts` pins every non-chat call's budget; on `HEAD` all 11 cases passed except Ollama's embedding (300,000 ms), the change above. Also new: `define-provider.test.ts` (the members, overrides, the static-list fallback, and the `anthropic`/`google`/`openai` derivations held to the hand-written hooks of today's Anthropic, Google and DeepSeek plugins on the shared cases, so Phase 10's derivations are known before those plugins move) and `provider-boilerplate-guard.test.ts` (§7's grep-test). Under plain Node with only the committed `_sdk` copy lent, both bundles load and pass `checkExportShape` for `LLM_PROVIDER` and `EMBEDDING_PROVIDER`; both manifests pass the contract schema and `assessContract`.

Departures and findings:

- **The grep-test allows one override.** §7 says a moved provider's `index.ts` defines none of the eight members, but llama.cpp's key check throws a sentence the profile editor shows ("still loading its model", "not a llama-server", "no llama-server answered at …") where the kit answers `false`, so llama.cpp gives `validateApiKey` to `defineProvider` (§5.6's override). `provider-boilerplate-guard.test.ts` lists it in `ALLOWED_OVERRIDES` with that reason, and fails if the override goes and the entry stays.
- **`callSignal` gains a third parameter**, `overrideMs`, the shorter budget `callBudgetMs` already took, so llama.cpp's 10 s limit is a `callSignal` call. The table stays the ceiling. The `/runtime` value surface changes only by `defineProvider`.
- **The text-marker and parse hooks are unchanged; `formatTools` has one edge.** llama.cpp's hand-written `formatTools` had no try/catch, so a `null` in the tool list threw; the kit's answers `[]` with an error log, as Ollama's, DeepSeek's and the others' did. The host never sends a `null` tool. Ollama's `getAvailableModels` and key-check log lines now come from the kit (`API key check failed`, `Failed to fetch models; answering the static list`) instead of the plugin's own words; the provider classes still log their own.
- **`DEFAULT_REQUEST_TIMEOUT_SECONDS`** (both plugins' options-schema default) is now `resolveProfileTimeoutMs({}) / 1000`, the number the provider applies, instead of the interim constant the moved-plugin rule forbids by name; the value is still 300.
- `getModelInfo` and the embedding models are copied per call, as the old literals were built per call.
- Existing-test edits the design forces, written as a diff for the coordinator (none applied here; `git apply --check` passes, and every patched file passed from a temporary copy): `plugin-call-budgets-guard.test.ts` (the moved-plugin rule allows a chat turn's budget and judges a signal where it is made; one sanity assertion, `fetch(url, { signal })`, goes from 1 to 0, and new sanity cases are added), `metadata-fetch-timeouts.test.ts` (Ollama's embedding at `callBudgetMs('embedding')`), `legacy-contract.test.ts` › "every bundled provider derives the capabilities it declared" (the comparison is over the four keys a manifest can state; the first moved providers with a text part add `toolUse`), the contract-1 reshape in `llamacpp-provider.test.ts`, `llamacpp-embeddings.test.ts`, `llamacpp-model-management.test.ts` and `provider-options-schema-snapshot.test.ts` (members read from `text` and `embedding`; snapshots unchanged), the deleted `types.ts` in `llamacpp-provider.test.ts`, `ollama-thinking.test.ts`, `ollama-stream-splitter.test.ts`, `leading-system-messages.test.ts` and `local-provider-params.test.ts` (`LLMParams` from the SDK), and the `/runtime` export snapshot in `sdk-surface.test.ts` (`defineProvider`). Until they are applied, eight suites fail and `npm run typecheck:tests` reports five new `TS2307` errors, all removed by the diff.
- Coordinator's checks: the full gate (28,156 unit and 303 integration tests). V4test against a local Ollama: the live model list, the connection test, a test message answered by the model, and the embedding model list all worked through the moved plugin; llama.cpp (no server running) answered its own "No llama-server answered at …" sentence from the kept `validateApiKey` override. Not run: the tarball and Docker loads; the lending path is Phase 6's, unchanged.
