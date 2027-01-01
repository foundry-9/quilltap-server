# Bundled Provider Plugins: Working in This Repository

This guide is for changing or adding a provider plugin that ships with Quilltap, in `plugins/dist/qtap-plugin-*/`. Bundled plugins use the same contract (plugin contract 1, `@quilltap/plugin-sdk`) as third-party plugins, but they are built differently: in the tree, by one build, with no per-plugin `package.json`.

**Writing a plugin to publish on npm?** Use [docs/developer/PROVIDER_PLUGIN_DEVELOPMENT.md](../docs/developer/PROVIDER_PLUGIN_DEVELOPMENT.md) and the `quilltap plugins` kit instead. That guide is also the reference for the provider contract itself (`ProviderPlugin` and its `text` / `image` / `embedding` parts, `defineProvider`, `OpenAICompatibleProvider`, error codes, budgets, attachments, thinking, model management). This file covers only what differs in the tree.

The rules below are summarised from [docs/developer/rules/workflow.md](../docs/developer/rules/workflow.md#plugin-changes); that file wins if they disagree.

## What a bundled plugin is

```text
plugins/dist/qtap-plugin-<name>/
├── manifest.json      # stamped by the build (version, contract, sdkVersion)
├── index.ts           # exports `plugin` (and `moderationPlugin`, if any)
├── provider.ts        # and any other sources, one level deep
├── index.js           # the built bundle, committed
└── README.md
```

- **No `package.json`** and no `node_modules`. Everything resolves from the repository root's `node_modules`.
- **No version of its own.** The build writes the host's version, without its prerelease suffix (`4.17.0` all through 4.17-dev), into `manifest.json`'s `version`. Never bump it by hand.
- **Contract 1, like any plugin.** It imports `@quilltap/plugin-sdk`, `@quilltap/plugin-sdk/runtime` and `@quilltap/plugin-sdk/openai-compatible` (never `/testing`). Those and `zod` stay external, so nothing of the SDK is bundled; at load Quilltap lends its own copy from `plugins/dist/_sdk/`. The build stamps `contract` and `sdkVersion` into the manifest with the SDK's `stampManifest`.
- **Loaded as the `included` source**, alongside npm-installed (`<data>/plugins/npm/`) and linked development plugins (`<data>/plugins/dev/`).

## The build

```sh
npm run build:plugins                                    # build every bundled plugin
npx tsx scripts/build-plugins.ts --only qtap-plugin-openai qtap-plugin-ollama
npx tsx scripts/build-plugins.ts --check                 # compare with the tree; write nothing
```

`scripts/build-plugins.ts` is the command line; the work is in `scripts/lib/plugin-build.ts`, which owns every esbuild and TypeScript option for bundled plugins. One run:

1. finds every `plugins/dist/qtap-plugin-*` directory with a `manifest.json` and an `index.ts`;
2. refuses to run while any `plugins/dist/*/node_modules` exists (esbuild would resolve from it first; delete it with `rm -rf plugins/dist/*/node_modules`);
3. type-checks every plugin at once with `tsc -p plugins/tsconfig.json`. The root `npx tsc` excludes `plugins/`, so this is the only type-check of plugin code. `plugins/tsconfig.json` maps the three SDK entries to `packages/plugin-sdk/src` through `paths`, so plugins compile against the SDK source in the tree;
4. stamps each manifest with the host's `X.Y.Z`, `contract` and `sdkVersion`;
5. bundles every plugin in one esbuild call (CommonJS, Node target, from the root `node_modules`), with an import guard;
6. writes `index.js` and `manifest.json`, or with `--check` compares them with the tree.

`npm run lint` runs `--check`, so a committed bundle or manifest that differs from a fresh build fails lint and names the files. After any change to a plugin's source, run `npm run build:plugins` and commit the rebuilt `index.js` (and the manifest, if it changed) with the change.

### What a plugin may import

The build's import guard allows, from a plugin's own source:

- the contract's `HOST_PROVIDED_MODULES` (the three SDK entries and `zod`, with its subpaths);
- Node built-ins;
- relative imports that stay inside the plugin's directory;
- a third-party package listed for that plugin in `VENDOR_PACKAGES` in `scripts/lib/plugin-build.ts` (today `@anthropic-ai/sdk` for Anthropic, `@modelcontextprotocol/sdk` for MCP, `html-to-text` for curl). Such a package must be a root `devDependencies` entry, and esbuild inlines it into that plugin's bundle.

Anything else fails the build. No plugin lists `openai`: a plugin that talks to an OpenAI-style API imports `openai` for types only and makes its client with `openAIClient` (or extends `OpenAICompatibleProvider`) from the lent `/openai-compatible`, so the host's one copy of the OpenAI SDK is used.

`qtap-plugin-builtin-embeddings` is also imported by the host directly (the embedding refit job), without the lending resolver, so it may import only types from the SDK; the build fails if its bundle requires the SDK at run time (`HOST_IMPORTED_PLUGINS`).

## Changing a bundled provider

1. Edit the `.ts` sources. Never edit `index.js`.
2. `npm run build:plugins`.
3. Restart the dev server to load the new bundle: a bundled plugin's module goes through Node's require cache, so a plugin reload does not pick up a rebuilt `index.js`.
4. Run the tests that cover the plugin (below), then `npm run lint`.
5. Document any user-visible change in `help/*.md` and record it in `docs/CHANGELOG.md`.

`npx quilltap plugins validate plugins/dist/qtap-plugin-<name>` also works on a bundled plugin; inside a checkout it lends the SDK from `plugins/dist/_sdk/`.

## Adding a bundled provider

Create `plugins/dist/qtap-plugin-<name>/` with `manifest.json` and `index.ts`; the build finds it. Then:

- **Write it with `defineProvider`.** Give the identity, `provider(baseUrl)`, `text.tools.format` (and `textMarkers` if models write tool calls as text) and what is really the provider's own; let the kit derive `validateApiKey`, `text.createProvider`, `text.getAvailableModels` and the tool hooks. `__tests__/unit/plugins/provider-boilerplate-guard.test.ts` fails when a provider's `index.ts` writes one of those itself, except the overrides it lists with their reasons.
- **Take every non-chat budget from `/runtime`'s table**: `callSignal`, `sdkCallOptions`, `callBudgetMs`, or `openAIClient`'s call kind (`__tests__/unit/plugins/plugin-call-budgets-guard.test.ts`). A chat turn keeps its own budget: `buildRequestAbortSignal(params)`, `buildSdkClientOptions(params)`, `openAIClient`'s `{ requestTimeoutMs }`, or `openWithFirstByteTimeout`. Keep a plugin's own limit only where the table's is longer (pass it as `callSignal`'s shorter budget) or where the table has no kind for the call (moderation, model-management commands).
- **Make OpenAI clients only through `openAIClient`** (`__tests__/unit/plugins/openai-client-guard.test.ts`).
- **Add the plugin to `__tests__/helpers/moved-bundled-plugins.ts`.** `__tests__/unit/plugins/bundled-plugin-sdk-imports.test.ts` holds that list equal to the stamped manifests and checks each plugin's imports.
- **Manifest:** `$schema` is `../../../public/schemas/plugin-manifest.schema.json`; declare each part's capability (`LLM_PROVIDER`, `IMAGE_PROVIDER`, `EMBEDDING_PROVIDER`, plus `MODERATION_PROVIDER` for a `moderationPlugin`); set `providerConfig.runsLocally: true` for a model server on the user's machine. Leave `version`, `contract` and `sdkVersion` to the build.

### Host code a new provider still touches

Chat, API keys, the provider pickers in the three profile editors, default model lists and attachment support are driven entirely by the manifest and the plugin: the host reads them through the provider catalogue (`lib/plugins/provider-catalogue.ts`), and the browser reads the same facts from `GET /api/v1/providers`. A few places in the host still name providers:

- **A local provider** needs nothing in the host: declare `providerConfig.runsLocally: true` in the manifest. The host reads it from the manifest of every installed plugin at the plugin scan, whether the plugin is switched on or not (`lib/plugins/provider-locality.ts`), and it decides cheap-model routing, the local task deadline and zero pricing.
- **A provider that sends images** declares it in its own `text.attachmentSupport`; the host keeps no copy. A bundled provider is added to the expectations in `__tests__/unit/lib/plugins/provider-catalogue.test.ts`, which holds every bundled plugin's declaration.
- **An image provider** describes its profile options with `image.getOptionsSchema` (the host keeps no per-provider panel; without a schema the editor shows no options) and its prompt limit with `maxPromptBytes` in `image.getConstraints` (prompt crafting is told that limit, or 4,000 characters without one), and belongs in `__tests__/unit/plugins/image-orientation-contract.test.ts`.
- **An embedding provider** needs nothing in the host: its picker entry, key and base URL needs come from the plugin.

## Tests

Bundled plugins are tested by Jest from the root suite (`npm run test:unit`), importing their TypeScript sources; `jest.config.ts` maps the SDK entries to `packages/plugin-sdk/src` the same way `plugins/tsconfig.json` does. Plugin tests live in `__tests__/unit/plugins/`, one file per behaviour (for example `ollama-thinking.test.ts`, `openai-moderation.test.ts`, `deepseek-thinking-params.test.ts`). Besides the guards above:

- `provider-tool-hooks-parity.test.ts` holds each provider's derived tool hooks to outputs recorded before the move to `defineProvider`;
- `define-provider.test.ts`, `openai-compatible-kit.test.ts` and `embedding-client.test.ts` cover the SDK kit the providers are built on.

See [TESTING_GUIDE.md](../docs/developer/TESTING_GUIDE.md) for the suite's conventions.

## Reference implementations

| Plugin | What to look at |
|---|---|
| `qtap-plugin-openai` | Text, image, embedding (`createOpenAIStyleEmbeddingProvider`) and a `moderationPlugin` in one module |
| `qtap-plugin-ollama` | A keyless local provider over `fetch`, with embeddings, a provider-options schema and `thinkingTurnRule` |
| `qtap-plugin-llamacpp` | A local provider with embeddings and `modelManagement` |
| `qtap-plugin-deepseek`, `qtap-plugin-openai-compatible`, `qtap-plugin-z-ai`, `qtap-plugin-nanogpt` | `OpenAICompatibleProvider` subclasses |
| `qtap-plugin-anthropic` | A vendor SDK (`@anthropic-ai/sdk`, bundled through `VENDOR_PACKAGES`) and the `anthropic` tool format |
| `qtap-plugin-google` | `fetch` with the `google` tool format, `textMarkers: 'tool-use'`, and an image part that throws `ModerationRejectionError` |
| `qtap-plugin-grok` | An image part through `openAIClient`, `downloadImage` and `toModerationRejection` |
| `qtap-plugin-builtin-embeddings` | An embedding-only `ProviderPlugin` written without `defineProvider`, with a `LocalEmbeddingProvider` |

## See also

- [PROVIDER_PLUGIN_DEVELOPMENT.md](../docs/developer/PROVIDER_PLUGIN_DEVELOPMENT.md): the provider contract and the third-party workflow
- [`@quilltap/plugin-sdk` README](../packages/plugin-sdk/README.md)
- [PLUGIN_MANIFEST.md](../docs/developer/PLUGIN_MANIFEST.md): every manifest field
- [PLUGIN_INITIALIZATION.md](../docs/developer/PLUGIN_INITIALIZATION.md): how plugins are found and loaded
- [refactor-4-17-first-party-plugins.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-first-party-plugins.md): how the bundled plugins moved to contract 1
