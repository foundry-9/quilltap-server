# Quilltap Provider Plugin Development Guide

This guide shows how to write a provider plugin for Quilltap: a plugin that connects an AI service for chat, image generation, embeddings or content moderation. It covers plugin contract 1 (Quilltap 4.17 and later), built with [`@quilltap/plugin-sdk`](../../packages/plugin-sdk/README.md) and the `quilltap plugins` kit.

Bundled providers in this repository are built differently (no `package.json`, one in-tree build). If you are changing one of those, read [plugins/LLM-PROVIDER-GUIDE.md](../../plugins/LLM-PROVIDER-GUIDE.md) as well.

## Contents

1. [How a provider plugin fits together](#how-a-provider-plugin-fits-together)
2. [Start from the kit](#start-from-the-kit)
3. [The manifest](#the-manifest)
4. [The chat provider (`text`)](#the-chat-provider-text)
5. [Errors, budgets and the network](#errors-budgets-and-the-network)
6. [OpenAI-style APIs: `OpenAICompatibleProvider`](#openai-style-apis-openaicompatibleprovider)
7. [Image generation (`image`)](#image-generation-image)
8. [Embeddings (`embedding`)](#embeddings-embedding)
9. [Moderation (`moderationPlugin`)](#moderation-moderationplugin)
10. [Optional text features](#optional-text-features)
11. [Releasing resources: `dispose`](#releasing-resources-dispose)
12. [Testing](#testing)
13. [Trying it in Quilltap](#trying-it-in-quilltap)
14. [Publishing and installing](#publishing-and-installing)
15. [Troubleshooting](#troubleshooting)
16. [Moving a plugin from plugin-types / plugin-utils to contract 1](#moving-a-plugin-from-quilltapplugin-types--plugin-utils-to-contract-1)

---

## How a provider plugin fits together

A plugin is an npm package with a `manifest.json` and a CommonJS bundle (`index.js`). A provider plugin's bundle exports one object named `plugin`, of type `ProviderPlugin`:

```ts
interface ProviderPlugin {
  metadata: ProviderMetadata;          // providerName, displayName, description, abbreviation, legacyNames?
  config: ProviderConfigRequirements;  // requiresApiKey, acceptsApiKey?, requiresBaseUrl, labels, baseUrlDefault
  icon?: PluginIconData;               // SVG data; without it the abbreviation is drawn
  validateApiKey(apiKey: string, baseUrl?: string): Promise<boolean>;
  dispose?(): Promise<void>;
  text?: TextProviderPart;             // chat           (manifest capability LLM_PROVIDER)
  image?: ImageProviderPart;           // image generation (IMAGE_PROVIDER)
  embedding?: EmbeddingProviderPart;   // embeddings     (EMBEDDING_PROVIDER)
}
```

A part is present exactly when the plugin offers that kind of model, and the manifest must declare the matching capability. Quilltap derives what a provider can do from which parts are there. A declared capability without its part is a load error; a part without its capability is ignored with a warning (and `quilltap plugins validate` reports it as an error).

The same module may also export `moderationPlugin` (capability `MODERATION_PROVIDER`), as the bundled OpenAI plugin does.

Everything a plugin imports from Quilltap comes from one package, `@quilltap/plugin-sdk`, through four entries:

| Entry | Use it for |
|---|---|
| `@quilltap/plugin-sdk` | Types (`ProviderPlugin`, `TextProvider`, `LLMParams`, …), `PLUGIN_ERROR_CODES`, the manifest schema, the build's `stampManifest` / `stampPackageJson` / `HOST_PROVIDED_MODULES` |
| `@quilltap/plugin-sdk/runtime` | `defineProvider`, `createPluginLogger`, `pluginError`, `ModerationRejectionError`, request budgets, `readServerSentEvents`, `hostFetch`, `downloadImage`, the embedding client, tool-call parsers |
| `@quilltap/plugin-sdk/openai-compatible` | `OpenAICompatibleProvider` and `openAIClient`, for OpenAI-style APIs |
| `@quilltap/plugin-sdk/testing` | `createTestHost`, `checkExportShape`, `loadManifest` for your tests (never imported by the plugin itself) |

Quilltap lends the first three entries and `zod` (with its subpaths) to every plugin it loads: an import of one of them always resolves to Quilltap's own copy. Your build marks them external and never bundles them. Everything else you import, you bundle. React is not lent and there is no React surface in contract 1. The `openai` package is not lent either; `/openai-compatible` reaches Quilltap's copy for you.

Your build stamps the plugin with the contract and SDK version it was built against. Quilltap loads a third-party plugin only when that stamp passes (`assessContract`): the same contract (1), and an SDK no newer than the one Quilltap provides. An unstamped plugin is refused.

---

## Start from the kit

The `quilltap` CLI (Node.js 24 or later) writes a complete, buildable provider plugin:

```sh
npx quilltap plugins create provider ./qtap-plugin-brass-models
cd qtap-plugin-brass-models
npm install
npm test                                        # builds index.js, stamps both files, runs the tests
npx quilltap plugins validate .                 # checks it the way Quilltap will load it
npx quilltap plugins link . --instance Sandbox  # loads it from this folder in an instance
```

The package name defaults to the folder's name; pass `--name qtap-plugin-<words>` or `--name @scope/qtap-plugin-<words>` to choose it. The kit writes:

| File | What it is |
|---|---|
| `package.json` | devDependencies `@quilltap/plugin-sdk`, `zod`, `esbuild`, `typescript`; scripts `build`, `typecheck`, `test`, `validate`; `files` lists `index.js`, `manifest.json`, `README.md` |
| `manifest.json` | `LLM_PROVIDER`, category `PROVIDER`, a `providerConfig` |
| `tsconfig.json` | Type-checking only (`noEmit`); esbuild does the build |
| `build.mjs` | Bundles `src/index.ts` to `index.js`, then stamps `manifest.json` and `package.json` |
| `src/index.ts` | A `fetch`-based chat provider for an OpenAI-style Chat Completions API, exported through `defineProvider` |
| `test/plugin.test.mjs` | `node --test` tests against the built bundle |
| `README.md`, `.gitignore` | `index.js` is a build output and is ignored |

### `build.mjs`

```js
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_PROVIDED_MODULES, stampManifest, stampPackageJson } from '@quilltap/plugin-sdk';

const root = dirname(fileURLToPath(import.meta.url));

const external = [
  ...HOST_PROVIDED_MODULES,
  'zod/*',
  ...builtinModules,
  ...builtinModules.map((name) => 'node:' + name),
];

await build({
  entryPoints: [join(root, 'src', 'index.ts')],
  outfile: join(root, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external,
  logLevel: 'warning',
});

for (const [file, stamp] of [['manifest.json', stampManifest], ['package.json', stampPackageJson]]) {
  const path = join(root, file);
  writeFileSync(path, JSON.stringify(stamp(JSON.parse(readFileSync(path, 'utf8'))), null, 2) + '\n');
}
```

`stampManifest` writes `"contract": 1` and `"sdkVersion"` into `manifest.json`; `stampPackageJson` writes the same under `"quilltap"` in `package.json`. Never write either by hand. Keep the output CommonJS: Quilltap loads plugins with `require`.

### `src/index.ts`

The scaffold's chat provider is a class that implements `TextProvider`, plus one `defineProvider` call:

```ts
import type { LLMParams, LLMResponse, StreamChunk, TextProvider, TokenUsage } from '@quilltap/plugin-sdk';
import { createPluginLogger, defineProvider, readServerSentEvents } from '@quilltap/plugin-sdk/runtime';

const PLUGIN_NAME = 'qtap-plugin-brass-models';
const DEFAULT_BASE_URL = 'https://api.example.com/v1';
const logger = createPluginLogger(PLUGIN_NAME);

class ChatProvider implements TextProvider {
  readonly supportsFileAttachments = false;
  readonly supportedMimeTypes: string[] = [];
  readonly supportsWebSearch = false;

  constructor(private readonly baseUrl: string) {}

  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> { /* POST /chat/completions */ }
  async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> { /* the same, streamed */ }
  async validateApiKey(apiKey: string): Promise<boolean> { /* list models; false on failure */ }
  async getAvailableModels(apiKey: string): Promise<string[]> { /* GET /models */ }
}

export const plugin = defineProvider({
  pluginName: PLUGIN_NAME,
  metadata: {
    providerName: 'BRASS_MODELS',
    displayName: 'Brass Models',
    description: 'Chat models from Brass Models, over an OpenAI-style Chat Completions API.',
    abbreviation: 'BM',
  },
  config: {
    requiresApiKey: true,
    requiresBaseUrl: false,
    apiKeyLabel: 'Brass Models API Key',
    baseUrlDefault: DEFAULT_BASE_URL,
  },
  provider: (baseUrl) => new ChatProvider(baseUrl || DEFAULT_BASE_URL),
  text: {
    capabilities: { webSearch: false, toolUse: false },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'No file attachments' },
    tools: { format: 'openai' },
  },
});
```

The rest of this guide explains each piece and what to change. The scaffold already does what [Errors, budgets and the network](#errors-budgets-and-the-network) asks: a refused request throws the error code its status means and an unreachable server throws `NETWORK`; a chat turn is bounded by its own budget (five minutes when Quilltap sets none, and only to the first byte when streamed); the key check and the model list take theirs from the SDK's call-budget table; and every request sends Quilltap's User-Agent. It uses `errorCodeForStatus` and `retryAfterMsFrom`, so it needs `@quilltap/plugin-sdk` 1.1.0 or later (Quilltap 4.17 lends 1.1.0).

---

## The manifest

The kit's manifest:

```json
{
  "$schema": "https://raw.githubusercontent.com/foundry-9/quilltap-server/main/public/schemas/plugin-manifest.schema.json",
  "name": "qtap-plugin-brass-models",
  "title": "Brass Models",
  "description": "Chat models from Brass Models, over an OpenAI-style Chat Completions API.",
  "version": "0.1.0",
  "author": "Your Name",
  "license": "MIT",
  "main": "index.js",
  "capabilities": ["LLM_PROVIDER"],
  "category": "PROVIDER",
  "providerConfig": {
    "providerName": "BRASS_MODELS",
    "displayName": "Brass Models",
    "description": "Chat models from Brass Models, over an OpenAI-style Chat Completions API.",
    "abbreviation": "BM",
    "requiresApiKey": true,
    "requiresBaseUrl": false,
    "apiKeyLabel": "Brass Models API Key",
    "baseUrlDefault": "https://api.example.com/v1",
    "capabilities": { "chat": true }
  },
  "permissions": {
    "network": ["api.example.com"],
    "fileSystem": [],
    "environment": [],
    "database": false,
    "userData": false
  },
  "keywords": ["quilltap", "quilltap-plugin", "provider"],
  "enabledByDefault": true,
  "status": "ALPHA"
}
```

The schema is `PluginManifestSchema` in the SDK; it is strict, so an unknown key (including the retired `compatibility` block) is an error. The full reference is [PLUGIN_MANIFEST.md](PLUGIN_MANIFEST.md). For a provider:

- **`capabilities`** must agree with the parts `plugin` has: `LLM_PROVIDER` for `text`, `IMAGE_PROVIDER` for `image`, `EMBEDDING_PROVIDER` for `embedding`, and `MODERATION_PROVIDER` for an exported `moderationPlugin`.
- **`providerConfig.providerName`** is the provider's identity everywhere in Quilltap (API keys, connection profiles). Upper case, digits and underscores; keep it equal to `metadata.providerName` in the code and never change it after release (use `metadata.legacyNames` if you must).
- **`providerConfig.abbreviation`** is two to four upper-case letters or digits.
- **`providerConfig.runsLocally`**: set `true` for a model server on the user's own machine (Ollama, llama.cpp). Omitted means `false`. The host reads it from the manifest of every installed plugin at the plugin scan, whether the plugin is switched on or not; it decides cheap-model routing, the longer local task deadline and zero pricing, and there is no host list to add your provider to.
- **`requiresApiKey` / `acceptsApiKey`**: `requiresApiKey: false` means the key is never asked for; such a provider is called with `''` as its key by every caller (chat, image, embedding and the key check). A provider that works with or without a key (a self-hosted server that may sit behind a token) declares `requiresApiKey: false, acceptsApiKey: true`.
- **`permissions`** are a declaration, not enforced and not shown in the app; `quilltap plugins validate` prints them. List the hosts you call, and repeat them in your README.
- **`contract`** and **`sdkVersion`** are written by the build. Do not add them yourself.

---

## The chat provider (`text`)

### `TextProvider`

`provider(baseUrl)` returns an object implementing `TextProvider`:

| Member | Notes |
|---|---|
| `supportsFileAttachments`, `supportedMimeTypes`, `supportsWebSearch` | Read-only facts about this provider object |
| `sendMessage(params, apiKey)` | One complete answer: `LLMResponse` with `content`, `finishReason`, `usage`, and `raw` |
| `streamMessage(params, apiKey)` | An async generator of `StreamChunk`s: `{ content, done: false }` while text arrives, then one final `{ content: '', done: true, usage, … }` |
| `validateApiKey(apiKey)` | `true` when the key works; `false` (not a throw) when it does not |
| `getAvailableModels(apiKey)` | Every chat model ID the provider offers. Quilltap saves the list as complete and removes the saved models it does not name (an empty list removes nothing), so when the fetch fails answer `[]` or throw, never a built-in list. A built-in list goes in `staticModelIds` (see [What `defineProvider` does](#what-defineprovider-does)) |
| `getModelMetadata?`, `getModelsWithMetadata?` | Optional |

`LLMParams` carries `messages`, `model`, the sampling settings, `tools`, `toolChoice`, `responseFormat`, `profileParameters` (the connection profile's provider options, see [Provider options](#provider-options)) and `requestTimeoutMs` (see [Budgets](#budgets)). Messages have roles `system`, `user`, `assistant` and `tool`; the first may be several `system` messages in a row.

The scaffold reads the stream with `readServerSentEvents` from `/runtime`, which turns a `text/event-stream` body into events and throws (code `SSE_INCOMPLETE_EVENT`) if the stream ends mid-event:

```ts
for await (const event of readServerSentEvents(response.body)) {
  if (event.data === '[DONE]') break;
  const answer = JSON.parse(event.data) as ChatAnswer;
  if (answer.usage) usage = usageOf(answer);
  const content = answer.choices?.[0]?.delta?.content;
  if (content) yield { content, done: false };
}
yield { content: '', done: true, usage };
```

Put the provider's real finish reason on the result. When the provider stops on content grounds by returning rather than throwing, Quilltap reads the finish reason from the raw response (`choices[0].finish_reason`, `candidates[0].finishReason` or `stop_reason`); a hard-coded `'stop'` hides the refusal. The same goes for a reply that reached its output limit: report `length` (or the provider's own word, such as `max_tokens`) even when the reply carries tool calls, streamed or not. Do not replace it with `tool_calls`: the tool loop reads the reason to avoid running calls from a reply that was cut off. When the provider gives no reason, report `null`, on `finishReason` and in `raw` alike, with or without tool calls. Never fill in `stop` or `tool_calls`: a missing reason can mean the stream was closed partway, and Quilltap uses it, for example, to avoid running the calls of a reply that ended in the middle of one. `OpenAICompatibleProvider` already does this.

### What `defineProvider` does

`defineProvider` (from `/runtime`) takes what is really your provider's and returns a complete `ProviderPlugin`:

| Spec field | Becomes |
|---|---|
| `pluginName` | The name on the derived log lines |
| `metadata`, `config`, `icon` | The same plugin fields |
| `provider(baseUrl)` | `text.createProvider` |
| `staticModelIds` (optional) | Added to the provider's own list; answered alone if listing fails |
| `text` | The text part, less what is derived: `capabilities` and `attachmentSupport` are required, the [optional text features](#optional-text-features) may be given |
| `text.tools.format` | `'openai'`, `'anthropic'` or `'google'`: decides the derived `formatTools` and `parseToolCalls` |
| `text.tools.textMarkers` (optional) | `'xml'` (default) or `'tool-use'`: the markup the derived `hasTextToolMarkers`, `parseTextToolCalls` and `stripTextToolMarkers` read, for tool calls a model writes out as text |
| `validateApiKey`, `dispose`, `image`, `embedding` (optional) | The same plugin fields |

It derives:

- `validateApiKey(key, baseUrl)`: asks `provider(baseUrl).validateApiKey(key)`, and answers `false` (with an error log) if that throws;
- `text.getAvailableModels(key, baseUrl)`: the provider's list plus any `staticModelIds` it lacks, or `staticModelIds` alone if listing throws. Quilltap only shows this list (in the system report) and never saves it; **Fetch Models** asks the provider object itself, so `staticModelIds` are not added there;
- the five tool hooks, from `format` and `textMarkers`.

Anything you pass instead (`validateApiKey`, `text.getAvailableModels`, any tool hook) wins over the derived one.

`defineProvider` needs a `text` part. A provider with only images or only embeddings writes its `ProviderPlugin` by hand; `plugins/dist/qtap-plugin-builtin-embeddings/index.ts` is an embedding-only example.

### Tool calls

Set `text.capabilities.toolUse: true` only if the provider takes tool definitions. Quilltap hands tools to `params.tools` in the universal (OpenAI) shape, converted by `formatTools` for your `format`. It finds the tool calls in a turn by passing the response to `parseToolCalls`: for `sendMessage` that is `LLMResponse.raw`, for a stream it is the final chunk's `rawResponse`, so a streaming provider that supports tools puts the assembled response, in its wire format, on the `done` chunk. `OpenAICompatibleProvider` does this for you.

### The icon

`icon` is plain SVG data, no React:

```ts
icon: {
  viewBox: '0 0 24 24',
  paths: [{ d: 'M12 2L3 7.5v9L12 22l9-5.5v-9L12 2z', fill: 'currentColor' }],
},
```

Or `{ svg: '<svg viewBox="0 0 24 24">…</svg>' }`. Use `currentColor` so the icon follows the theme. Without an icon, Quilltap draws the abbreviation.

---

## Errors, budgets and the network

### Error codes

Quilltap decides what to do with a failure (try the next profile in the fallback chain, hand a refusal to the Concierge) by reading `error.code`, never the error's class: a plugin is its own module graph, so `instanceof` against Quilltap's classes would always be false. Throw `pluginError(code, message, options)` from `/runtime` with one of `PLUGIN_ERROR_CODES`:

| Code | When |
|---|---|
| `AUTH` | The key was missing, wrong, revoked or lacks permission |
| `RATE_LIMIT` | The provider rate-limited the request (pass `retryAfterMs` when it said how long) |
| `MODEL_NOT_FOUND` | The model does not exist or is not available to this key |
| `NETWORK` | The provider could not be reached or the connection failed |
| `MODERATION_REJECTED` | A refusal on content grounds; throw `ModerationRejectionError` (see [Image generation](#image-generation-image)) |

An error without a code is still classified, by its message, but less reliably. Map only what you can recognise; let anything else propagate with a message a person can read.

For an HTTP refusal, `errorCodeForStatus(status)` (SDK 1.1.0) gives the code its status means: 401 and 403 `AUTH`, 404 `MODEL_NOT_FOUND`, 429 `RATE_LIMIT`, anything else none. `retryAfterMsFrom(response.headers)` reads the server's `retry-after-ms` or `retry-after` header (seconds or a date) as `retryAfterMs`. A refusal on content grounds is not told by its status; throw `ModerationRejectionError` for one whatever the status.

### Budgets

Every provider call has a time limit. A chat turn carries its own in `params.requestTimeoutMs` (it may be absent); every other call takes its budget by kind from the SDK's table (`CALL_BUDGETS_MS`): `keyCheck` and `modelList` 15 s, `embedding` 120 s, `image` 300 s, `search` 30 s, `imageDownload` 60 s, `moderation` 15 s (SDK 1.2.0).

| Call | `fetch` | An SDK client |
|---|---|---|
| Chat, not streamed | `signal: buildRequestAbortSignal(params)` (the turn's budget, or five minutes) | `buildSdkClientOptions(params)` spread into the client's options |
| Chat, streamed | `openWithFirstByteTimeout(resolveRequestTimeoutMs(params), (signal) => fetch(…, { signal }))`: bounds the wait for the first byte, not the whole answer | as above |
| Anything else | `signal: callSignal('modelList')` (or `keyCheck`, `embedding`, …) | `sdkCallOptions('modelList')` |

`callBudgetMs(kind, overrideMs)` and `callSignal(kind, outer, overrideMs)` accept a shorter budget of your own; the table's is the ceiling.

### The scaffold's `request`, with codes and budgets

```ts
import { PLUGIN_ERROR_CODES } from '@quilltap/plugin-sdk';
import {
  buildRequestAbortSignal,
  callSignal,
  errorCodeForStatus,
  getQuilltapUserAgent,
  openWithFirstByteTimeout,
  pluginError,
  resolveRequestTimeoutMs,
  retryAfterMsFrom,
} from '@quilltap/plugin-sdk/runtime';

// In ChatProvider:
private async request(path: string, apiKey: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(this.baseUrl + path, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + apiKey,
        'User-Agent': getQuilltapUserAgent(),
      },
      signal,
    });
  } catch (error) {
    throw pluginError(PLUGIN_ERROR_CODES.NETWORK, `Brass Models could not be reached: ${String(error)}`, { cause: error });
  }
  if (!response.ok) {
    const message = `Brass Models answered ${response.status}: ${(await response.text()).slice(0, 500)}`;
    const code = errorCodeForStatus(response.status);
    throw code ? pluginError(code, message, { retryAfterMs: retryAfterMsFrom(response.headers) }) : new Error(message);
  }
  return response;
}

// sendMessage:
await this.request('/chat/completions', apiKey, { method: 'POST', body }, buildRequestAbortSignal(params));

// streamMessage:
await openWithFirstByteTimeout(resolveRequestTimeoutMs(params), (signal) =>
  this.request('/chat/completions', apiKey, { method: 'POST', body }, signal));

// getAvailableModels (validateApiKey: callSignal('keyCheck')):
await this.request('/models', apiKey, { method: 'GET' }, callSignal('modelList'));
```

The scaffold's own test (`test/plugin.test.mjs`) replaces `globalThis.fetch` to check that a 401 throws `AUTH`, a 429 `RATE_LIMIT` with its wait, and a failed connection `NETWORK`.

### Logging

`createPluginLogger('<plugin name>')` writes into Quilltap's log (`logs/combined.log` in the instance) with your plugin's name on each line; outside Quilltap (your tests, `validate`) it writes to the console. Log at `debug` for normal operation, and never log an API key.

### `hostFetch`

The base URL a user configures is theirs to choose, so call it with `fetch`. For a URL your plugin did not choose (one a model or a response handed you), use `hostFetch` from `/runtime`: Quilltap's guarded fetch, which allows public addresses only, checks every redirect and caps the body. `downloadImage` uses it to fetch a generated image by URL.

---

## OpenAI-style APIs: `OpenAICompatibleProvider`

If the service speaks OpenAI's Chat Completions API (most hosted gateways and local servers do), do not write the stream loop yourself. Extend `OpenAICompatibleProvider` from `@quilltap/plugin-sdk/openai-compatible`. It implements all of `TextProvider` (streaming, tool calls, usage, key check by listing models) over the OpenAI SDK, with the right budget on every call:

```ts
import type { LLMParams } from '@quilltap/plugin-sdk';
import { OpenAICompatibleProvider } from '@quilltap/plugin-sdk/openai-compatible';
import { defineProvider } from '@quilltap/plugin-sdk/runtime';

const DEFAULT_BASE_URL = 'https://api.example.com/v1';

class BrassProvider extends OpenAICompatibleProvider {
  constructor(baseUrl?: string) {
    super({
      baseUrl: baseUrl || DEFAULT_BASE_URL,
      providerName: 'BrassModels',
      requireApiKey: true,
      attachmentErrorMessage: 'Brass Models does not accept file attachments.',
    });
  }

  /** The server streams its thinking in this field. */
  protected override readonly reasoningFields = ['reasoning_content'];

  /** Profile options forwarded onto the request body. */
  protected override readonly profileParamAllowlist = ['presence_penalty', 'frequency_penalty'];

  protected override buildRequestBody(params: LLMParams, stream: boolean): Record<string, unknown> {
    const body = super.buildRequestBody(params, stream);
    // Adjust what the server needs that OpenAI does not.
    return body;
  }
}

export const plugin = defineProvider({
  pluginName: 'qtap-plugin-brass-models',
  metadata: { providerName: 'BRASS_MODELS', displayName: 'Brass Models', description: 'Brass Models chat', abbreviation: 'BM' },
  config: { requiresApiKey: true, requiresBaseUrl: false, apiKeyLabel: 'Brass Models API Key', baseUrlDefault: DEFAULT_BASE_URL },
  provider: (baseUrl) => new BrassProvider(baseUrl),
  text: {
    capabilities: { webSearch: false, toolUse: true },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'No file attachments' },
    tools: { format: 'openai' },
  },
});
```

Hooks a subclass may override (never `sendMessage` or `streamMessage`): `buildRequestBody` or `buildRequest`, `wireMessages`, `assistantWireMessage`, `userWireContent`, `applyResponseFormat`, `profileParamAllowlist` with `normalizeProfileParam`, `reasoningFields`, `dropsReasoningEcho`, `cacheReadsFrom`, `cacheWritesFrom`, `completeFinalChunk`, and `acceptsRepeatedSystemMessages` (set `false` for a local server whose chat template allows only one leading system message). `plugins/dist/qtap-plugin-deepseek/provider.ts` is a compact real subclass; `qtap-plugin-openai-compatible`, `qtap-plugin-nanogpt` and `qtap-plugin-z-ai` are others.

A failed chat call throws the OpenAI SDK's own error with the contract's code set on it (SDK 1.1.0; a plugin built against 1.0.0 gets this too, since Quilltap lends the runtime): 401 and 403 `AUTH`, 404 `MODEL_NOT_FOUND`, 429 `RATE_LIMIT` with the server's `retry-after` as `retryAfterMs`, a connection failure or timeout `NETWORK`. Its message, status and the server's error body (`error.error`) are unchanged, so a refusal the server names there still reaches the Concierge. Other statuses carry no contract code. A `sendMessage` or `streamMessage` made with no key, on a provider built with `requireApiKey: true`, throws `AUTH` before any request (SDK 1.2.0; before, the error had no code and was judged by its message).

For any other OpenAI SDK call (images, a moderation endpoint), make the client with `openAIClient({ apiKey, baseURL, call })`, where `call` is a call kind (`'image'`, `'keyCheck'`, …) or `{ requestTimeoutMs }` for a chat turn. It applies the budget, the retries the budget allows and Quilltap's User-Agent.

Install `openai` as a devDependency (`npm install --save-dev openai`) when you use this entry: you need its types to compile, and your tests and `validate` load the entry from your `node_modules`. Import `openai` for types only (`import type OpenAI from 'openai'`). Quilltap supplies the runtime copy, so a value import of `openai` would put the whole SDK in your bundle.

---

## Image generation (`image`)

Add `IMAGE_PROVIDER` to the manifest's `capabilities` and an `image` part:

```ts
image: {
  createProvider: (baseUrl) => new BrassImageProvider(baseUrl),
  getModels: () => [ /* ImageGenerationModelInfo: id, name, supportedSizes, orientationSupport, loraSupport */ ],
  getConstraints: () => ({ maxPromptBytes: 4000, promptingGuidance: 'Describe the scene in one paragraph.' }),
  getOptionsSchema: (context) => undefined, // per-model image-profile options, if any
},
```

`createProvider` returns an `ImageProvider`: `provider` and `supportedModels` fields, `generateImage(params, apiKey)`, `validateApiKey(apiKey)` and `getAvailableModels(apiKey?)`. `generateImage` answers `{ images: [{ data, mimeType, revisedPrompt? }] }` with base64 `data`; if the service returns URLs, fetch them with `downloadImage(url, { label: 'Brass Models' })`, which goes through `hostFetch` with a size cap and the `imageDownload` budget. Use `callSignal('image')` or `openAIClient({ …, call: 'image' })` for the generation call itself. `getAvailableModels` throws when the fetch fails: Quilltap then offers `supportedModels`, while a list it answers is saved as complete, as for chat models.

Declare how each model makes portrait, landscape and square images in `orientationSupport` (`strategy: 'size' | 'aspectRatio' | 'prompt'`, then a mapping for each), per model in `getModels` or for every model in `getConstraints`. Omit an orientation the model cannot do and Quilltap falls back to a hint in the prompt. With the `size` strategy, give an `aspectRatio` beside the `size` only if your plugin can take a resolution tier (`1k`, `2k`) with a ratio: a profile whose size is a tier then keeps it, and `generateImage` gets that tier as `size` and the shape as `aspectRatio`.

### Content refusals

When the service declines on content grounds, the Concierge retries the request once on the user's uncensored profile. It must never do that for a rate limit or a bad request, so throw `ModerationRejectionError` (from `/runtime`, code `MODERATION_REJECTED`) for a refusal and nothing else:

```ts
import { ModerationRejectionError, toModerationRejection } from '@quilltap/plugin-sdk/runtime';

if (answer.blocked) {
  // (message, httpStatus?, providerReason?, pluginName?)
  throw new ModerationRejectionError('Brass Models declined this image', 400, answer.blockReason, 'qtap-plugin-brass-models');
}

// Or turn an SDK error into one when it is a refusal, and leave any other error as it was:
catch (error) {
  throw toModerationRejection(error, {
    pluginName: 'qtap-plugin-brass-models',
    providerName: 'Brass Models',
    codes: ['content_policy_violation'],
    phrases: ['content moderation'],
  });
}
```

`providerReason` (the provider's own word for it) is shown to the user. A chat provider that can tell a refusal apart throws the same error. `plugins/dist/qtap-plugin-grok/image-provider.ts` and `plugins/dist/qtap-plugin-google/image-provider.ts` are real examples.

---

## Embeddings (`embedding`)

Add `EMBEDDING_PROVIDER` to the manifest's `capabilities` and an `embedding` part:

```ts
import { createOpenAIStyleEmbeddingProvider } from '@quilltap/plugin-sdk/runtime';

embedding: {
  createProvider: (baseUrl) =>
    createOpenAIStyleEmbeddingProvider({
      providerName: 'Brass Models',
      pluginName: 'qtap-plugin-brass-models',
      baseUrl: baseUrl || DEFAULT_BASE_URL,
      listModels: { path: '/models', filter: (id) => id.includes('embed'), fallbackModelIds: [] },
    }),
  getModels: () => [{ id: 'brass-embed-1', name: 'Brass Embed 1', dimensions: 1024 }],
},
```

`createOpenAIStyleEmbeddingProvider` is the client for an OpenAI-style `/embeddings` endpoint, with the `embedding` budget and error codes (`plugins/dist/qtap-plugin-openai/embedding-provider.ts`). For any other API, implement `EmbeddingProvider` yourself: `generateEmbedding(text, model, apiKey, options?)`, and optionally `generateBatchEmbeddings`, `getAvailableModels` and `isAvailable`. Use `callSignal('embedding')` and check each vector with `assertFiniteEmbedding(vector, 'Brass Models')` before returning it. `plugins/dist/qtap-plugin-ollama/embedding-provider.ts` is a `fetch`-based example.

An embedding provider that computes vectors locally with no service at all implements `LocalEmbeddingProvider` instead (`fitCorpus`, `loadState`, `getState`, …); `plugins/dist/qtap-plugin-builtin-embeddings` is the one example.

---

## Moderation (`moderationPlugin`)

A content-moderation backend is a second export, `moderationPlugin`, of type `ModerationProviderPlugin`, with `MODERATION_PROVIDER` in the manifest's `capabilities` (and optionally a `moderationProviderConfig` block). It can live in the same module as a provider, or be a plugin of its own (`quilltap plugins create moderation`):

```ts
import type { ModerationProviderPlugin } from '@quilltap/plugin-sdk';

export const moderationPlugin: ModerationProviderPlugin = {
  metadata: { providerName: 'BRASS_MODELS', displayName: 'Brass Models Moderation', description: 'Content classification', abbreviation: 'BM' },
  config: { requiresApiKey: true, apiKeyLabel: 'Brass Models API Key', requiresBaseUrl: false },
  moderate: async (content, apiKey, baseUrl) => {
    // Call the service; answer { flagged, categories: [{ category, flagged, score }] }.
    return { flagged: false, categories: [] };
  },
  validateApiKey: async (apiKey) => true,
};
```

Quilltap awaits moderation before it goes on and sets no deadline of its own, so bound the call, and a key check that makes a moderation call, with the table's `moderation` budget (15 s, SDK 1.2.0): `signal: callSignal('moderation')`, not an `AbortSignal.timeout` of your own. Throw an `Error` that says the call timed out, so Quilltap can fall back to another moderation provider. `plugins/dist/qtap-plugin-openai/moderation-provider.ts` is the reference.

---

## Optional text features

All of these are fields of the `text` part (pass them in `defineProvider`'s `text`).

### Attachments

`attachmentSupport` is a promise Quilltap relies on. Before an image reaches your provider, Quilltap asks two questions: does the connection profile say the model reads images, and does your `text.attachmentSupport` say your plugin can put one on the wire? If either answer is no, it substitutes a written description and you never see the bytes.

- If you serialise image attachments, declare `supportsAttachments: true` with the MIME types you accept, and send them on every request path, streamed and not.
- If you do not, declare `supportsAttachments: false`. Quilltap will describe images in text for you. Never declare `true` and drop them, and do not leave `false` in place after you teach the provider to send images.
- The declaration Quilltap reads is the one in the module (`text.attachmentSupport`), not `providerConfig.attachmentSupport` in the manifest. Keep both honest.
- Report honestly in `attachmentResults`: `sent` is what went on the wire; `failed` carries an error per attachment, which the user sees.
- Keep the MIME list in one place: export it from the file that serialises and import it into the declaration.
- A router fronting many models should not keep its own list of which models have vision. An attachment reaching you means the user said the model reads images.

### Provider options

`getProviderOptionsSchema()` returns groups of fields (`boolean`, `number`, `enum`, …) that the connection-profile editor renders for your provider. The values are stored on the profile and come back on every call as `params.profileParameters`, under the same keys. `plugins/dist/qtap-plugin-ollama/index.ts` has a full schema.

### Model information

- `getModelInfo()`: static `ModelInfo[]` (context window, maximum output, `supportsImages`, `supportsTools`, `supportsThinking`, `thinksByDefault`).
- `getModelCatalog(apiKey, baseUrl)`: the live, detailed list, used by Auto-Configure. Throw on a failure rather than answer a partial list.
- `defaultContextWindow`, `charsPerToken`, `messageFormat` (whether messages may carry a `name`), `cheapModels` (models for background work, or `resolveDefaultModel` to pick one from the live list).

### Thinking

If a profile option switches reasoning on or off, declare which:

```ts
thinkingTurnRule: { optionKey: 'enable_thinking', enabledValues: [true], disabledValues: [false] },
```

Quilltap uses it to choose how to anchor a multi-character reply: some servers refuse, or lose the reasoning, when an assistant turn is prefilled on a thinking turn. The rule is declarative because the profile editor in the browser needs the same answer. When a profile does not set the option, the model's `thinksByDefault` decides.

Reasoning shown in the Salon is display-only. Put it on `reasoningContent` in the stream chunks; it is not sent back to the model on later turns.

If your API needs the turn's thinking back, exactly as it sent it, on the next request of a tool loop (Anthropic does, with thinking on: its signed `thinking` blocks and `redacted_thinking` blocks must come back unmodified and in their places in the assistant turn that carries the `tool_use` blocks), put your own record of them on the response as `thinkingBlocks` (on `LLMResponse`, and on the final `StreamChunk`; SDK 1.2.0). Quilltap treats the list as opaque: it hands it back, as it came, as `LLMMessage.thinkingBlocks` on the assistant message that carries that response's `toolCalls`, on the following requests of the same tool loop, and nowhere else. It never stores, shows, exports or logs the field, and a message from an earlier turn never carries it, so do not rely on it outside one loop. The host gives you the turn's text as one string and its calls as `toolCalls`, so record where the blocks sat relative to them if order matters; qtap-plugin-anthropic keeps markers for the text and each `tool_use` id among the blocks (`thinkingLayoutOf`) and rebuilds the turn from them (`assistantToolCallContent`), sending the blocks first with a warning when the markers do not name the turn's calls. Check the entries before you send them, and send all or none. Your raw response (`rawResponse` / `raw`) is saved with the reply as before, whatever it contains. A provider with nothing like this ignores the field.

### Model management

For a local server that downloads, loads, unloads and deletes models over its API, set `text.modelManagement` to a `ProviderModelManager` (`describe`, `load`, `unload`, `download`, `remove`). The profile editor then shows **Manage Models**. `describe` is polled while anything is downloading or loading, so keep it fast; `download` returns once the server has accepted the request; throw sentences the user can act on. `plugins/dist/qtap-plugin-llamacpp/model-management.ts` is the reference implementation.

---

## Releasing resources: `dispose`

If your plugin holds anything (a timer, an open connection, a cache on disk), give it `dispose`:

```ts
let refreshTimer: ReturnType<typeof setInterval> | undefined;

export const plugin = defineProvider({
  // …
  dispose: async () => {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = undefined;
  },
});
```

Quilltap calls it when the export leaves its registries: the plugin is switched off, uninstalled, or replaced by an upgrade or a reload. It has five seconds; after that Quilltap goes on without it. `moderationPlugin` may have its own `dispose`.

---

## Testing

The kit's `test/plugin.test.mjs` runs under `node --test` against the built `index.js`, the file Quilltap loads, with the SDK's stand-in for the host:

```js
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { checkExportShape, createTestHost, loadManifest } from '@quilltap/plugin-sdk/testing';

const root = fileURLToPath(new URL('..', import.meta.url));
const host = createTestHost();
after(() => host.withdraw());

const manifest = loadManifest(root);
const pluginModule = createRequire(import.meta.url)('../index.js');
const plugin = pluginModule.plugin;

test('the bundle has what Quilltap reads for each capability', () => {
  for (const capability of manifest.capabilities) {
    assert.deepEqual(checkExportShape(capability, pluginModule), { ok: true }, capability);
  }
});
```

`createTestHost()` puts fake host services in place: `createPluginLogger` writes into `host.log`, `getQuilltapVersion` answers `appVersion`, and `hostFetch` calls the `safeFetch` you pass. `loadManifest(dir)` reads and validates `manifest.json`.

Test your provider against a fake service by replacing `fetch`:

```js
import { mock } from 'node:test';

test('a 401 is an AUTH error', async () => {
  mock.method(globalThis, 'fetch', async () => new Response('bad key', { status: 401 }));
  const provider = plugin.text.createProvider();
  await assert.rejects(
    provider.sendMessage({ model: 'brass-1', messages: [{ role: 'user', content: 'Hello' }] }, 'wrong'),
    (error) => error.code === 'AUTH',
  );
  mock.restoreAll();
});
```

`npm test` builds first. Then run `npx quilltap plugins validate .`, which loads the plugin with the SDK from your own `node_modules` and checks: the manifest against the schema, the contract stamp (and that `package.json` carries the same one), the main file, the export each capability needs, provider parts against capabilities, one family per plugin, and whether the bundle carries its own copy of the SDK (a warning). It exits 8 when it finds an error. It runs your code, as building and testing do.

---

## Trying it in Quilltap

```sh
npx quilltap plugins link . --instance Sandbox
```

`link` validates the plugin, then symlinks the folder into the instance's `plugins/dev/` folder under the plugin's name. If that instance's server is running, it is asked to reload its plugins; otherwise the plugin loads at the next start. No restart is needed. After each rebuild, run `link` again to reload. The exception is a file Node keeps for the life of the process (an ES module and the files it imports, a native addon, or the fields of a `package.json` that say which files to load): if one changed, the plugin's card and `link` say to restart Quilltap. Rebuilding the kit's single CommonJS bundle changes none of these.

- It is a write command: on a terminal it asks first; in a script pass `--write` (or `--yes`, `-y`).
- A link already there to another folder is replaced only with `--force --write`.
- `npx quilltap plugins unlink qtap-plugin-brass-models --instance Sandbox` removes the link.
- A Docker instance cannot follow a link to a folder outside the container: bind-mount the plugin folder to `/app/quilltap/plugins/dev/<plugin name>` instead.

The plugin then appears in **Settings > Plugins** with a **Development** badge. If it did not load, its card says why (the same messages as [Troubleshooting](#troubleshooting)). Add a key under API keys if the provider needs one, make a connection profile with the provider, and chat. The instance's `logs/combined.log` has your plugin's log lines.

---

## Publishing and installing

```sh
npm run build                     # stamps manifest.json and package.json
npm test
npx quilltap plugins validate .
npm publish
```

- Name the package `qtap-plugin-<name>` or `@scope/qtap-plugin-<name>`; Quilltap installs nothing else, and **Settings > Plugins > Browse** searches npm by name (`qtap-plugin-…`). Keep the `quilltap-plugin` keyword the kit adds.
- Publish only from a fresh build. Quilltap reads the `quilltap` stamp in each published version's `package.json` (from the npm registry, before anything is downloaded) to decide which version it can install, so an unstamped `package.json` is never installed.
- Bump `version` in both `package.json` and `manifest.json` for each release.

When a user installs from Browse, Quilltap picks the newest published version whose stamp it accepts, stages it beside the working copy, swaps it in, and rolls back if it fails to load. Installed plugins live in the instance's `plugins/npm/` folder. Quilltap checks for updates at startup and notifies; it never installs one by itself. **Settings > Plugins > Upgrades** offers a version only if its stamp passes; a version built against a newer SDK than this Quilltap provides is shown as "Needs a newer Quilltap", and one built for an older contract is shown but not offered. `quilltap plugins check` and `quilltap plugins upgrade` do the same from a terminal, through the running server.

Because a Quilltap of a given version lends a given SDK version, building against a newer SDK minor or patch than your users have means they cannot load the plugin until they update. Depend on the oldest SDK that has what you use.

---

## Troubleshooting

**The card says "… was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1)."** The manifest has no `contract` stamp. Build with the kit's `build.mjs`; see the migration table below.

**"… was built for plugin contract N; this Quilltap loads contract 1."** Rebuild against `@quilltap/plugin-sdk` 1.x, or, if N is newer, update Quilltap.

**"… needs @quilltap/plugin-sdk X; this Quilltap provides Y. Update Quilltap."** You built against a newer SDK than this Quilltap lends.

**"Manifest validation failed".** Run `quilltap plugins validate .` for the field. A leftover `compatibility` block is the usual cause.

**A capability error such as "LLM_PROVIDER: `plugin.text` is missing".** The manifest declares a capability whose part or export is missing, or the export is named wrongly (`plugin`, and `moderationPlugin` for moderation).

**The provider is not offered for images or embeddings.** The part is there but the capability is not in the manifest, so Quilltap ignored it; `validate` reports `PROVIDER_PART_UNDECLARED`.

**`validate` warns that the bundle carries its own copy of `@quilltap/plugin-sdk`.** Mark `HOST_PROVIDED_MODULES`, `zod/*` and Node built-ins external, as the kit's `build.mjs` does.

**Requests hang or fail late.** Check that every call has a budget ([Budgets](#budgets)).

---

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
| A flat `TextProviderPlugin` (`createProvider`, `createImageProvider`, `createEmbeddingProvider`, `toolFormat`, …) | `ProviderPlugin` with `text`, `image` and `embedding` parts (`defineProvider` builds one) |
| `PluginError`, `ApiKeyError`, `RateLimitError`, … | `pluginError(code, message)` with `PLUGIN_ERROR_CODES` |
| Copying into `plugins/installed` or `plugins/site` | `quilltap plugins link <dir>` |
| Hand-rolled tests | `node --test` with `@quilltap/plugin-sdk/testing`, then `quilltap plugins validate` |

For a provider in particular:

- `capabilities`, `attachmentSupport`, `getAvailableModels`, `getModelInfo`, `getModelCatalog`, `messageFormat`, `charsPerToken`, `defaultContextWindow`, `cheapModels`, `thinkingTurnRule`, `getProviderOptionsSchema` and `modelManagement` move into `text`. `toolFormat`, `formatTools` and `parseToolCalls` become `text.tools` (with `defineProvider`, just `text.tools.format`).
- `createImageProvider`, `getImageGenerationModels`, `getImageProviderConstraints` and the image options schema become `image.createProvider`, `image.getModels`, `image.getConstraints` and `image.getOptionsSchema`.
- `createEmbeddingProvider` and `getEmbeddingModels` become `embedding.createProvider` and `embedding.getModels`.
- `EMBEDDING_PROVIDER` and `IMAGE_PROVIDER` now go in the manifest's `capabilities` whenever the part is there.
- `ModerationRejectionError` comes from `@quilltap/plugin-sdk/runtime`.

---

## See also

- [`@quilltap/plugin-sdk` README](../../packages/plugin-sdk/README.md): the entries, the lent modules, a minimal tool plugin
- [PLUGIN_MANIFEST.md](PLUGIN_MANIFEST.md): every manifest field
- [TOOL_PLUGIN_DEVELOPMENT.md](TOOL_PLUGIN_DEVELOPMENT.md), [SEARCH_PLUGIN_DEVELOPMENT.md](SEARCH_PLUGIN_DEVELOPMENT.md), [SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md](SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md): the other plugin kinds
- [PLUGIN_INITIALIZATION.md](PLUGIN_INITIALIZATION.md): how Quilltap finds and loads plugins
- The bundled providers in [`plugins/dist/`](../../plugins/dist/) (read the `.ts` sources, not `index.js`): `qtap-plugin-openai` (text, image, embedding and moderation), `qtap-plugin-ollama` (a local, keyless provider with embeddings), `qtap-plugin-anthropic` and `qtap-plugin-google` (their own SDK or `fetch`, with Anthropic and Google tool formats), `qtap-plugin-llamacpp` (model management), `qtap-plugin-deepseek` (an `OpenAICompatibleProvider` subclass)
