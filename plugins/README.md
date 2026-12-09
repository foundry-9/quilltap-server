# Quilltap Plugins

This folder holds the plugins that ship with Quilltap, and the build output the host needs to load plugins. Everything a plugin author needs to know is in the guides linked at the end; this file is about what is here and how it is built.

## What is in `plugins/`

```text
plugins/
├── dist/
│   ├── _sdk/                       The host's copy of @quilltap/plugin-sdk, lent to every plugin
│   │   ├── index.js                  (the contract)
│   │   ├── runtime.js
│   │   └── openai-compatible.js
│   └── qtap-plugin-<name>/         One bundled plugin (seventeen of them)
│       ├── manifest.json             The manifest, stamped by the build
│       ├── index.ts, *.ts            The source, one level deep
│       └── index.js                  The built bundle (committed)
├── tsconfig.json                   The one TypeScript configuration for every bundled plugin
├── LLM-PROVIDER-GUIDE.md           An older provider walkthrough (see the guides below)
└── README.md
```

Quilltap scans `plugins/dist/` for bundled plugins at start-up. They are one of three plugin sources; the others are plugins installed from npm and development plugins linked in with `quilltap plugins link`, both of which live in an instance's data directory, not here. [PLUGIN_INITIALIZATION.md](../docs/developer/PLUGIN_INITIALIZATION.md) describes all three.

### The bundled plugins

| Kind | Plugins |
|---|---|
| Providers (chat, image, embedding) | `qtap-plugin-anthropic`, `-openai`, `-openai-compatible`, `-google`, `-grok`, `-deepseek`, `-openrouter`, `-nanogpt`, `-z-ai`, `-ollama`, `-llamacpp`, `-builtin-embeddings` |
| Moderation | Part of `qtap-plugin-openai` and `qtap-plugin-nanogpt` (each exports `plugin` and `moderationPlugin`) |
| Tools | `qtap-plugin-curl`, `qtap-plugin-mcp` |
| Search | `qtap-plugin-search-brave`, `qtap-plugin-search-serper` |
| System prompts | `qtap-plugin-default-system-prompts` |

All of them are written against plugin contract 1: they import `@quilltap/plugin-sdk`, `@quilltap/plugin-sdk/runtime` or `@quilltap/plugin-sdk/openai-compatible`, and nothing else from the SDK is bundled into them. They are real, working examples of every kind of plugin; read the `index.ts` and the sources, not `index.js`.

- Tool with dynamic tools and `dispose()`: `qtap-plugin-mcp`
- Simple tool with settings: `qtap-plugin-curl`
- Provider with image, embedding and moderation parts: `qtap-plugin-openai`
- Local provider (`runsLocally`, no API key): `qtap-plugin-ollama`
- Search provider: `qtap-plugin-search-serper`
- System prompts: `qtap-plugin-default-system-prompts`

## How the bundled plugins are built

Bundled plugins are built in the repository, not published. The full rules are in [docs/developer/rules/workflow.md](../docs/developer/rules/workflow.md) under "Plugin changes"; the short form:

1. Change the plugin's source in `plugins/dist/qtap-plugin-<name>/`.
2. Run `npm run build:plugins`. The build (`scripts/build-plugins.ts`, using `scripts/lib/plugin-build.ts`) type-checks every plugin once with `tsc -p plugins/tsconfig.json`, then bundles them all with esbuild from the root `node_modules`, and stamps each `manifest.json`.
3. Commit the rebuilt `index.js` and any manifest the build rewrote, with the change.

Things to know:

- **No per-plugin version.** A bundled plugin has no `package.json`. The build stamps each manifest's `version` with the host's version (without a prerelease suffix) and writes `contract` and `sdkVersion` with the SDK's `stampManifest`. Do not bump versions by hand.
- **The SDK is lent, not bundled.** The contract's `HOST_PROVIDED_MODULES` (the three SDK entries and `zod`) stay external, and the host supplies its copy from `plugins/dist/_sdk/` when it loads the plugin. During development the SDK type-checks against `packages/plugin-sdk/src` through the `paths` in `plugins/tsconfig.json`. Refresh `_sdk/` after changing the SDK with `npm run build:plugin-sdk-host-copy`.
- **Dependencies** a bundled plugin imports are root `devDependencies`, listed for the plugin in `VENDOR_PACKAGES` in `scripts/lib/plugin-build.ts`. The build refuses any other bare import except Node built-ins and the lent modules, names `@quilltap/plugin-types` and `@quilltap/plugin-utils` as retired, and refuses a relative import that leaves the plugin's own folder. Plugins reach `openai` through the SDK's `openAIClient`, not by importing it.
- **`node_modules` inside a plugin folder is refused.** The build stops if any `plugins/dist/*/node_modules` exists, because esbuild would resolve from it first. Remove it with `rm -rf plugins/dist/*/node_modules`.
- **Providers are built with `defineProvider`** from the SDK's `/runtime` entry, which derives `validateApiKey`, `text.createProvider`, `text.getAvailableModels` and the tool hooks. A guard test fails when a provider writes those by hand without a listed reason.
- **Every plugin takes non-chat call budgets** from the SDK's table (`callSignal`, `sdkCallOptions`, `callBudgetMs`, or `openAIClient`'s call kind).
- **A new bundled plugin** is a new `plugins/dist/qtap-plugin-<name>/` folder with a `manifest.json` and an `index.ts`; the build finds it.
- **`npm run lint`** checks that every committed `index.js` and stamped manifest equals a fresh build, that `_sdk/` equals a fresh build of the SDK, and that `public/schemas/plugin-manifest.schema.json` is current.

The built-in embeddings plugin is also imported by the host directly (the embedding refit job), without the lending resolver, so it imports only types from the SDK.

## Writing a plugin of your own

A third-party plugin is not built here. It is its own package, built with the SDK and the `quilltap` command-line kit, and installed from npm or linked in for development. Start with:

1. **The kit.** `npx quilltap plugins create <tool|provider|search|moderation|system-prompt> ./qtap-plugin-<name>` writes a working project: `package.json`, `manifest.json`, a `build.mjs` that bundles with esbuild and stamps both files, `src/index.ts`, a `node --test` test, and a README.
2. **The loop.** `npm install`, `npm test`, `npx quilltap plugins validate .`, then `npx quilltap plugins link . --instance <name>` to load it into an instance without a restart. Run `link` again after a rebuild.
3. **Publishing.** `npm run build` (stamps both files), `npm test`, `quilltap plugins validate .`, `npm publish`. A published plugin must be stamped in its `package.json` too: Quilltap reads the stamp from the npm registry to pick an installable version.

The guides:

| Guide | For |
|---|---|
| [packages/plugin-sdk/README.md](../packages/plugin-sdk/README.md) | The SDK: its four entries, `defineProvider`, logging, errors, `hostFetch`, testing |
| [PROVIDER_PLUGIN_DEVELOPMENT.md](../docs/developer/PROVIDER_PLUGIN_DEVELOPMENT.md) | LLM, image and embedding providers; moderation |
| [TOOL_PLUGIN_DEVELOPMENT.md](../docs/developer/TOOL_PLUGIN_DEVELOPMENT.md) | Tools for chats |
| [SEARCH_PLUGIN_DEVELOPMENT.md](../docs/developer/SEARCH_PLUGIN_DEVELOPMENT.md) | Search backends |
| [SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md](../docs/developer/SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md) | System prompt collections |
| [PLUGIN_MANIFEST.md](../docs/developer/PLUGIN_MANIFEST.md) | Every manifest field |
| [PLUGIN_INITIALIZATION.md](../docs/developer/PLUGIN_INITIALIZATION.md) | How plugins load, what is lent, and the move from `@quilltap/plugin-types` / `plugin-utils` to contract 1 |
| [packages/quilltap/README.md](../packages/quilltap/README.md) | The `quilltap` CLI, including `plugins create`, `validate`, `link`, `unlink` |

Plugins built for the earlier contract (`@quilltap/plugin-types` and `@quilltap/plugin-utils`) do not load from npm or a development folder; they show "Not loaded" in Settings > Plugins until rebuilt. The migration table in PLUGIN_INITIALIZATION.md lists the changes.

## Support

- [GitHub Issues](https://github.com/foundry-9/quilltap-server/issues)
- [Plugin manifest schema](../public/schemas/plugin-manifest.schema.json)
