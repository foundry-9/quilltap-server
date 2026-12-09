# @quilltap/plugin-sdk

The SDK for [Quilltap](https://github.com/foundry-9/quilltap-server) plugins: the plugin contract, the runtime helpers a plugin calls, a base class for OpenAI-compatible providers, and a stand-in host for a plugin's own tests. It is the one package a Quilltap plugin builds against, and it replaces `@quilltap/plugin-types` and `@quilltap/plugin-utils`.

## Install

```sh
npm install --save-dev @quilltap/plugin-sdk zod
```

`zod` 4 is a required peer dependency. `openai` 7 is an optional peer dependency, needed only if you import `@quilltap/plugin-sdk/openai-compatible`:

```sh
npm install --save-dev openai
```

The package ships CommonJS and ESM builds of every entry, each with its type declarations.

## The contract version

This is contract 1. `CONTRACT_VERSION` is `1` and always equals this package's major version: a breaking change to anything a plugin can import is a new major and a new contract.

A plugin's build stamps its `manifest.json` with `"contract"` and `"sdkVersion"` (`stampManifest`), and its `package.json` with the same under `"quilltap"` (`stampPackageJson`). Quilltap loads a plugin only when `assessContract` passes: the same contract, and an SDK no newer than the one that Quilltap provides. A plugin without the stamps is refused.

## Entry points

| Entry | What it holds | Who imports it |
|---|---|---|
| `@quilltap/plugin-sdk` | The contract: every plugin interface (`ProviderPlugin` with its `text`, `image` and `embedding` parts, `ToolPlugin`, `SearchProviderPlugin`, `ModerationProviderPlugin`, `SystemPromptPlugin`), the provider, message and tool types, the manifest schema (`PluginManifestSchema`, `PluginManifest`, `PluginManifestInput`, `validateManifest`, `safeValidateManifest`), `CONTRACT_VERSION`, `SDK_VERSION`, `stampManifest`, `stampPackageJson`, `assessContract`, `HOST_PROVIDED_MODULES`, `CAPABILITY_EXPORTS`, `checkExportShape`, `PLUGIN_ERROR_CODES` and the host services. No React, no Node built-ins. | Quilltap and plugins |
| `@quilltap/plugin-sdk/runtime` | Logging into Quilltap's log, the application version, the reserved tool-name check (`isReservedToolName`), `hostFetch` (the host's guarded fetch for a URL the plugin did not choose: public addresses only, every redirect checked, the body capped), request budgets and transport helpers, the provider kit (`defineProvider`, `normalizeCacheUsage`, the OpenAI-style embedding client `createOpenAIStyleEmbeddingProvider`, `downloadImage`, `toModerationRejection`), `readServerSentEvents` (a `text/event-stream` body as events), tool-call parsers and converters, the system-prompt plugin builder, `rewriteLocalhostUrl`, `ModerationRejectionError` and `pluginError`. | Plugins |
| `@quilltap/plugin-sdk/openai-compatible` | `OpenAICompatibleProvider`, the base class for an OpenAI-style Chat Completions API (one stream loop and one `sendMessage`, with hooks for the request, the reasoning fields and the cache counters), and `openAIClient`, the one way to make an OpenAI SDK client (the call's budget, its retries and the Quilltap User-Agent). The only entry that imports a third-party package (`openai`). | Plugins |
| `@quilltap/plugin-sdk/testing` | `createTestHost()` (fake host services, captured log lines), `checkExportShape` and `loadManifest()` for a plugin's own tests. | Plugin tests |

## What Quilltap lends at load

Quilltap provides `HOST_PROVIDED_MODULES` to every plugin it loads: `@quilltap/plugin-sdk`, `@quilltap/plugin-sdk/runtime`, `@quilltap/plugin-sdk/openai-compatible` and `zod` (with its subpaths). A request for one of them resolves to Quilltap's own copy before normal module resolution, so the runtime a plugin calls is always the host's. Mark them external when you bundle, and do not ship your own copy. `@quilltap/plugin-sdk/testing` is never lent: it is for tests only. React is not lent (Quilltap before 4.17 lent it to plugins); a plugin bundles everything else it imports.

## A minimal tool plugin

`src/index.ts`:

```ts
import type { ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const TOOL_NAME = 'word_count';
const logger = createPluginLogger('qtap-plugin-word-count');

const definition: UniversalTool = {
  type: 'function',
  function: {
    name: TOOL_NAME,
    description: 'Count the words in a piece of text.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', description: 'The text to count' } },
      required: ['text'],
    },
  },
};

const isInput = (input: unknown): input is { text: string } =>
  typeof input === 'object' && input !== null && typeof (input as { text?: unknown }).text === 'string';

export const plugin: ToolPlugin = {
  metadata: { toolName: TOOL_NAME, displayName: 'Word Count', description: 'Counts the words in a piece of text.' },
  getToolDefinitions: async () => [definition],
  getToolEffects: () => ({ [TOOL_NAME]: 'none' }),
  validateInput: isInput,
  executeByName: async (toolName, input) => {
    if (toolName !== TOOL_NAME || !isInput(input)) return { success: false, error: 'Bad call' };
    const words = input.text.trim() ? input.text.trim().split(/\s+/).length : 0;
    logger.debug('Counted words', { words });
    return { success: true, result: { words } };
  },
  formatResults: (result) => (result.success ? JSON.stringify(result.result) : 'Error: ' + result.error),
};
```

`build.mjs` bundles it to CommonJS with the lent modules external, then stamps both files:

```js
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { HOST_PROVIDED_MODULES, stampManifest, stampPackageJson } from '@quilltap/plugin-sdk';

await build({
  entryPoints: ['src/index.ts'],
  outfile: 'index.js',
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: [...HOST_PROVIDED_MODULES, 'zod/*', ...builtinModules, ...builtinModules.map((m) => 'node:' + m)],
});

for (const [file, stamp] of [['manifest.json', stampManifest], ['package.json', stampPackageJson]]) {
  writeFileSync(file, JSON.stringify(stamp(JSON.parse(readFileSync(file, 'utf8'))), null, 2) + '\n');
}
```

The plugin also needs a `manifest.json` that `PluginManifestSchema` accepts. The `quilltap` CLI writes all of this for you, with tests.

## Starting, checking and trying a plugin

The `quilltap` CLI carries a kit for plugin authors (see `quilltap help plugins`):

```sh
npx quilltap plugins create tool ./qtap-plugin-word-count   # or provider, search, moderation, system-prompt
cd qtap-plugin-word-count
npm install
npm test                                         # builds index.js, stamps both files, runs the tests
npx quilltap plugins validate .                  # checks the plugin the way Quilltap will load it
npx quilltap plugins link . --instance <name>    # loads it from this folder in an instance
```

`create` writes a contract-1 plugin of that kind: a `build.mjs` like the one above, and a `test/plugin.test.mjs` that runs under `node --test` against the built bundle with `createTestHost` and `checkExportShape` from `/testing`.

`validate` loads the plugin with this package lent from the plugin's own `node_modules`, so it checks the plugin against the SDK it was built with. It reports the manifest against `PluginManifestSchema`, `assessContract`, a `package.json` stamp that differs from the manifest's, `checkExportShape` for each declared capability, provider parts against their capabilities, one family per plugin, and a tool plugin's tool names and effects. `link` validates, then links the folder into the instance's `plugins/dev/` folder and reloads a running server's plugins. Both run the plugin's code, so run them only on a folder you trust.

## Moving from @quilltap/plugin-types and @quilltap/plugin-utils

Quilltap 4.17 loads only contract-1 plugins: one built on the two old packages is refused with a message asking for a rebuild. To move one:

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
| A flat `TextProviderPlugin` (`createProvider`, `createImageProvider`, `createEmbeddingProvider`, `toolFormat`, …) | `ProviderPlugin` with `text`, `image` and `embedding` parts (`defineProvider` builds one) |
| `PluginError`, `ApiKeyError`, `RateLimitError`, … | `pluginError(code, message)` with `PLUGIN_ERROR_CODES` |
| Copying into `plugins/installed` or `plugins/site` | `quilltap plugins link <dir>` |
| Hand-rolled tests | `node --test` with `@quilltap/plugin-sdk/testing`, then `quilltap plugins validate` |

Publish only a built package: Quilltap's installer reads the `quilltap` stamp in each published version's `package.json` and offers only the versions it can run.

## License

MIT
