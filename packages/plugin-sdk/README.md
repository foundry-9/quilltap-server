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

A minor version only adds. Quilltap 4.17 provides 1.1.0, Quilltap 4.18 provides 1.2.0, Quilltap 5.0.0 provides 1.2.1, Quilltap 5.0.1 provides 1.2.2 and Quilltap 5.1 provides 1.2.3 (patches, which add nothing); a plugin built against an older version loads and runs on a newer one unchanged, and a plugin built against 1.2.0 is refused by a Quilltap that provides only 1.1.0 or 1.0.0. The whole version is compared, so a plugin built against 1.2.1 is refused by a Quilltap that provides 1.2.0. What 1.2.0 added:

- A `moderation` kind in the call-budget table (`CallKind`, `CALL_BUDGETS_MS`): 15 s, for a moderation plugin's call (`callSignal('moderation')`).
- `OpenAICompatibleProvider` throws its "requires an API key" error, for a call made with no key where one is required, with the code `AUTH`.
- `OpenAICompatibleProvider`'s final stream chunk always carries a `rawResponse` with the finish reason, so Quilltap can tell a reply cut off at the token limit; usage is reported as before.
- `HostFetchErrorCode` gains `BAD_ENCODING`: Quilltap decodes a body the server compressed anyway (gzip, deflate, br; `maxBytes` caps the decoded bytes) and refuses any other encoding with that code.
- `downloadImage` refuses bytes that are not a PNG, JPEG, GIF or WebP image, and names an undeclared type by the bytes' signature (it was always `image/png`).
- `thinkingBlocks` (optional, opaque `unknown[]`) on `LLMResponse`, the final `StreamChunk` and `LLMMessage`, for a provider that must have its thinking blocks back on the assistant turn of the next request of a tool loop (Anthropic: its signed `thinking` and `redacted_thinking` blocks). The provider puts its own record of them on its response; Quilltap hands that list back, as it came, as `LLMMessage.thinkingBlocks` on the assistant message that carries that response's `toolCalls`, on the following requests of the same tool loop only. Quilltap never stores, shows, exports or logs the field, and a later turn never carries it. The provider's raw response is separate: Quilltap saves it with the reply as before, so whatever blocks it contains are saved there. A provider that has no such blocks ignores the field.

What 1.1.0 added:

- `errorCodeForStatus(status)` and `retryAfterMsFrom(headers)` in `/runtime`, for a provider that makes its own HTTP calls (see [Errors](#errors-quilltap-reads)).
- `OpenAICompatibleProvider` sets the contract's error code on a failed chat call.
- `defineSearchProvider` passes the base URL Quilltap gives `executeSearch` and `validateApiKey` on to `request` as a fourth argument.
- `createSystemPromptPlugin` keeps a `dispose` passed to it.
- `SDK_RUNTIME_MARKER` stays in a bundle that carries the runtime inline, so `quilltap plugins validate` can warn about it.

## Entry points

| Entry | What it holds | Who imports it |
|---|---|---|
| `@quilltap/plugin-sdk` | The contract: every plugin interface (`ProviderPlugin` with its `text`, `image` and `embedding` parts, `ToolPlugin`, `SearchProviderPlugin`, `ModerationProviderPlugin`, `SystemPromptPlugin`), the provider, message and tool types, the manifest schema (`PluginManifestSchema`, `PluginManifest`, `PluginManifestInput`, `validateManifest`, `safeValidateManifest`), `CONTRACT_VERSION`, `SDK_VERSION`, `stampManifest`, `stampPackageJson`, `assessContract`, `HOST_PROVIDED_MODULES`, `CAPABILITY_EXPORTS`, `checkExportShape`, `PLUGIN_ERROR_CODES` and the host services. No React, no Node built-ins. | Quilltap and plugins |
| `@quilltap/plugin-sdk/runtime` | Logging into Quilltap's log, the application version, the reserved tool-name check (`isReservedToolName`), `hostFetch` (the host's guarded fetch for a URL the plugin did not choose: public addresses only, every redirect checked, the body capped), request budgets and transport helpers, the provider kit (`defineProvider`, `normalizeCacheUsage`, the OpenAI-style embedding client `createOpenAIStyleEmbeddingProvider`, `downloadImage`, `toModerationRejection`), `readServerSentEvents` (a `text/event-stream` body as events), the web-search skeleton (`defineSearchProvider`, `formatSearchResults`), tool-call parsers and converters, the system-prompt plugin builder, `rewriteLocalhostUrl`, `ModerationRejectionError`, `pluginError`, `errorCodeForStatus` and `retryAfterMsFrom`. | Plugins |
| `@quilltap/plugin-sdk/openai-compatible` | `OpenAICompatibleProvider`, the base class for an OpenAI-style Chat Completions API (one stream loop and one `sendMessage`, with hooks for the request, the reasoning fields and the cache counters), and `openAIClient`, the one way to make an OpenAI SDK client (the call's budget, its retries and the Quilltap User-Agent). The only entry that imports a third-party package (`openai`). | Plugins |
| `@quilltap/plugin-sdk/testing` | `createTestHost()` (fake host services, captured log lines), `checkExportShape` and `loadManifest()` for a plugin's own tests. | Plugin tests |

## What Quilltap lends at load

Quilltap provides `HOST_PROVIDED_MODULES` to every plugin it loads: `@quilltap/plugin-sdk`, `@quilltap/plugin-sdk/runtime`, `@quilltap/plugin-sdk/openai-compatible` and `zod` (with its subpaths). A request for one of them resolves to Quilltap's own copy before normal module resolution, so the runtime a plugin calls is always the host's. Mark them external when you bundle, and do not ship your own copy (`quilltap plugins validate` warns when a bundle carries the SDK inline: it finds the runtime's `SDK_RUNTIME_MARKER`, which the runtime keeps in such a bundle from 1.1.0 on). `@quilltap/plugin-sdk/testing` is never lent: it is for tests only. React is not lent (Quilltap before 4.17 lent it to plugins); a plugin bundles everything else it imports.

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

## Errors Quilltap reads

Quilltap decides what to do with a provider's failure (try the next connection profile, hand a refusal to the Concierge) by the error's `code`, one of `PLUGIN_ERROR_CODES`: `AUTH`, `RATE_LIMIT`, `MODEL_NOT_FOUND`, `NETWORK` and `MODERATION_REJECTED`. It never compares classes, since a plugin is its own module graph. An error with no code is judged by its message.

- `pluginError(code, message, { cause, retryAfterMs })` makes an error with a code. `ModerationRejectionError` carries `MODERATION_REJECTED`.
- `errorCodeForStatus(status)` is the code an HTTP refusal means: 401 and 403 `AUTH`, 404 `MODEL_NOT_FOUND`, 429 `RATE_LIMIT`, any other status none. `retryAfterMsFrom(response.headers)` reads the server's `retry-after-ms` or `retry-after` header as `retryAfterMs`.
- `OpenAICompatibleProvider` does this for you: a failed `sendMessage` or `streamMessage` throws the OpenAI SDK's error with the code set on it (a connection failure or timeout is `NETWORK`), its message, status and body unchanged. A call made with no key, when the provider requires one, throws `AUTH` before any request.

```ts
const code = errorCodeForStatus(response.status);
const message = `My API answered ${response.status}`;
throw code ? pluginError(code, message, { retryAfterMs: retryAfterMsFrom(response.headers) }) : new Error(message);
```

## Starting, checking and trying a plugin

The `quilltap` CLI carries a kit for plugin authors (see `quilltap help plugins`). **The `quilltap plugins` commands need the `quilltap` CLI 4.17 or later** (they arrive with Quilltap 4.17.0); an earlier `quilltap` does not have them. Without them, write the files above by hand: `src/index.ts`, a `manifest.json` that `PluginManifestSchema` accepts, a `package.json` with `@quilltap/plugin-sdk`, `zod` and `esbuild` as devDependencies, and `build.mjs`.


```sh
npx quilltap plugins create tool ./qtap-plugin-word-count   # or provider, search, moderation, system-prompt
cd qtap-plugin-word-count
npm install
npm test                                         # builds index.js, stamps both files, runs the tests
npx quilltap plugins validate .                  # checks the plugin the way Quilltap will load it
npx quilltap plugins link . --instance <name>    # loads it from this folder in an instance
```

`create` writes a contract-1 plugin of that kind: a `build.mjs` like the one above, and a `test/plugin.test.mjs` that runs under `node --test` against the built bundle with `createTestHost` and `checkExportShape` from `/testing`. Its `package.json` asks for `@quilltap/plugin-sdk` `^1.2.0`; the provider it writes throws coded errors (above), and the provider, search and moderation plugins it writes take their time limits from the SDK's call budgets.

`validate` loads the plugin with this package lent from the plugin's own `node_modules`, so it checks the plugin against the SDK it was built with. It reports the manifest against `PluginManifestSchema`, `assessContract`, a `package.json` stamp that differs from the manifest's, `checkExportShape` for each declared capability, provider parts against their capabilities, one family per plugin, and a tool plugin's tool names and effects, and warns when the bundle carries the SDK inline. `link` validates, then links the folder into the instance's `plugins/dev/` folder and reloads a running server's plugins. Both run the plugin's code, so run them only on a folder you trust.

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
