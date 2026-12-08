# @quilltap/plugin-sdk

The Quilltap plugin SDK: the one package a Quilltap plugin builds against. It replaces `@quilltap/plugin-types` and `@quilltap/plugin-utils`.

Not yet published. The first release of this package comes with the plugin contract's clean break; until then the bundled plugins build against the old packages and Quilltap loads them through its transition path. The design is [refactor-4-17-plugin-contract.md](../../docs/developer/features/refactor-4-17-plugin-contract.md).

## Entry points

| Entry | What it holds | Who imports it |
|---|---|---|
| `@quilltap/plugin-sdk` | The contract: every plugin interface (`ProviderPlugin` with its `text`, `image` and `embedding` parts, `ToolPlugin`, `SearchProviderPlugin`, `ModerationProviderPlugin`, `SystemPromptPlugin`), the provider, message and tool types, the manifest schema (`PluginManifestSchema`, `PluginManifest`, `PluginManifestInput`, `validateManifest`, `safeValidateManifest`), `CONTRACT_VERSION`, `SDK_VERSION`, `stampManifest`, `stampPackageJson`, `assessContract`, `HOST_PROVIDED_MODULES`, `CAPABILITY_EXPORTS`, `checkExportShape`, `PLUGIN_ERROR_CODES` and the host services. No React, no Node built-ins. | Quilltap (this entry only) and plugins |
| `@quilltap/plugin-sdk/runtime` | Logging into Quilltap's log, the application version, the reserved tool-name check (`isReservedToolName`), `hostFetch` (the host's guarded fetch for a URL the plugin did not choose: public addresses only, every redirect checked, the body capped), request budgets and transport helpers, the provider kit (`defineProvider`, `normalizeCacheUsage`, the OpenAI-style embedding client `createOpenAIStyleEmbeddingProvider`, `downloadImage`, `toModerationRejection`), `readServerSentEvents` (a `text/event-stream` body as events), tool-call parsers and converters, the system-prompt plugin builder, `rewriteLocalhostUrl`, `ModerationRejectionError` and `pluginError`. | Plugins |
| `@quilltap/plugin-sdk/openai-compatible` | `OpenAICompatibleProvider`, the base class for an OpenAI-style Chat Completions API (one stream loop and one `sendMessage`, with hooks for the request, the reasoning fields and the cache counters), and `openAIClient`, the one way to make an OpenAI SDK client (the call's budget, its retries and the Quilltap User-Agent). The only entry that imports a third-party package (`openai`). | Plugins |
| `@quilltap/plugin-sdk/testing` | `createTestHost()`, `checkExportShape` and `loadManifest()` for a plugin's own tests. | Plugin tests |

## The contract version

`CONTRACT_VERSION` is `1` and always equals this package's major version. A plugin's build stamps its `manifest.json` with `"contract"` and `"sdkVersion"` (`stampManifest`), and its `package.json` with the same under `"quilltap"` (`stampPackageJson`). Quilltap loads a plugin only when `assessContract` passes: the same contract, and an SDK no newer than the one Quilltap provides.

## What Quilltap lends

`HOST_PROVIDED_MODULES` (`@quilltap/plugin-sdk`, `/runtime`, `/openai-compatible` and `zod`) are provided by Quilltap to every plugin it loads, so a plugin marks them external when it bundles instead of carrying its own copy. `/testing` is never lent.

## Starting, checking and trying a plugin

The `quilltap` CLI carries a kit for plugin authors (see `quilltap help plugins`):

```sh
quilltap plugins create tool ./qtap-plugin-word-count   # or provider, search, moderation, system-prompt
cd qtap-plugin-word-count
npm install
npm test                                     # builds index.js, stamps both files, runs the tests
quilltap plugins validate .                  # checks the plugin the way Quilltap will load it
quilltap plugins link . --instance <name>    # loads it from this folder in an instance
```

`create` writes a contract-1 plugin of that kind: a `build.mjs` that bundles `src/index.ts` with esbuild, marking `HOST_PROVIDED_MODULES` and Node's built-ins external, and then calls `stampManifest` and `stampPackageJson`; and a `test/plugin.test.mjs` that runs under `node --test` against the built bundle with `createTestHost` and `checkExportShape` from `/testing`.

`validate` loads the plugin with this package lent from the plugin's own `node_modules`, so it checks the plugin against the SDK it was built with. It reports the manifest against `PluginManifestSchema` (with the path of each problem), `assessContract`, a `package.json` stamp that differs from the manifest's, `checkExportShape` for each declared capability, provider parts against their capabilities, one family per plugin, and a tool plugin's tool names (unique, and not one of Quilltap's own) and effects (`getToolEffects`). `link` validates, then links the folder into the instance's `plugins/dev/` folder and reloads a running server's plugins.
