# Quilltap System Prompt Plugin Development Guide

A system prompt plugin supplies ready-made system prompt templates that users can import into a character as a starting point. The prompts appear alongside the built-in ones when a user edits a character's system prompts. This guide covers plugin contract 1 (Quilltap 4.17 and later). It starts from the plugin kit in the `quilltap` command line and then explains the interface.

Related guides: [Tool plugins](TOOL_PLUGIN_DEVELOPMENT.md), [Search plugins](SEARCH_PLUGIN_DEVELOPMENT.md), [Provider plugins](PROVIDER_PLUGIN_DEVELOPMENT.md), the [manifest reference](PLUGIN_MANIFEST.md), [PROMPT_ARCHITECTURE.md](PROMPT_ARCHITECTURE.md), the [SDK README](../../packages/plugin-sdk/README.md), and the user-facing [Plugins from the Command Line](../../help/cli-plugins.md) and [Character System Prompts](../../help/character-system-prompts.md).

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

System prompt plugins have no tool or provider methods, so the rows that matter are the package change, the stamp, the lent modules and the tests. As of 4.17 Quilltap loads only stamped plugins; an unstamped one shows "Not loaded" on its card in Settings > Plugins.

## Start from the kit

```sh
npx quilltap plugins create system-prompt ./qtap-plugin-my-prompts
cd qtap-plugin-my-prompts
npm install
npm test
npx quilltap plugins validate .
npx quilltap plugins link . --instance <name>
```

The plugin name must be `qtap-plugin-<words>` or `@scope/qtap-plugin-<words>`. The kit writes:

| File | What it is |
|---|---|
| `package.json` | devDependencies `@quilltap/plugin-sdk`, `zod`, `esbuild`, `typescript`; scripts `build`, `typecheck`, `test`, `validate`; keyword `quilltap-plugin`; `files` lists what gets published |
| `manifest.json` | name, version, `main: "index.js"`, `capabilities: ["SYSTEM_PROMPT"]`, `systemPromptConfig`, `permissions` |
| `src/index.ts` | the plugin, with one example prompt |
| `build.mjs` | esbuild, then the two stamps |
| `test/plugin.test.mjs` | `node --test` against the built bundle |
| `tsconfig.json`, `README.md`, `.gitignore` | as named |

### manifest.json

```json
{
  "name": "qtap-plugin-my-prompts",
  "title": "My Prompts",
  "version": "0.1.0",
  "main": "index.js",
  "capabilities": ["SYSTEM_PROMPT"],
  "category": "TEMPLATE",
  "systemPromptConfig": {
    "promptCount": 1,
    "description": "System prompt templates from My Prompts."
  },
  "permissions": { "network": [], "fileSystem": [], "environment": [], "database": false, "userData": false },
  "keywords": ["quilltap", "quilltap-plugin", "system-prompt"]
}
```

`promptCount` (at least 1) says how many prompts the plugin provides; keep it equal to the number of prompts, as the kit's test asserts. `description` and `tags` are optional. `permissions` is a declaration: it is not enforced and the app does not show it; `quilltap plugins validate` prints it, and your README should repeat it. There is no `compatibility` block; the build adds `"contract": 1` and `"sdkVersion"`.

### src/index.ts

```ts
import type { SystemPromptPlugin } from '@quilltap/plugin-sdk';

export const plugin: SystemPromptPlugin = {
  metadata: {
    pluginId: 'my-prompts',
    displayName: 'My Prompts',
    description: 'System prompt templates from My Prompts.',
  },
  prompts: [
    {
      name: 'STORYTELLER',
      modelHint: 'ANY',
      category: 'CREATIVE',
      content: [
        '# {{char}}',
        '',
        'You are {{char}}, telling a story with {{user}}.',
        'Stay in character, keep the scene moving, and leave room for {{user}} to act.',
      ].join('\n'),
    },
  ],
};
```

The module exports `plugin`. One module provides one family; a system prompt plugin is not also a tool, search or provider plugin.

### build.mjs

It bundles `src/index.ts` to `index.js` (CommonJS, Node 20) with `HOST_PROVIDED_MODULES`, `zod/*` and Node built-ins external, then stamps `manifest.json` and `package.json` with `stampManifest` and `stampPackageJson`. Quilltap lends `@quilltap/plugin-sdk`, `/runtime`, `/openai-compatible` and `zod`; anything else you import is bundled. React is not lent.

## The interface

`SystemPromptPlugin` is defined in `packages/plugin-sdk/src/contract/plugins/system-prompt.ts`.

| Member | Required | Purpose |
|---|---|---|
| `metadata.pluginId` | yes | Lower-case letters, digits and hyphens; the prefix of every prompt's id. Conventionally the package name without `qtap-plugin-` |
| `metadata.displayName` | yes | Shown to users |
| `metadata.description`, `metadata.version` | no | Description; version (defaults to `0.0.0` in the registry, so set it) |
| `prompts` | yes | One or more `SystemPromptData` |
| `initialize()` | no | Called once when the plugin loads; a throw puts the plugin in an error state and none of its prompts load |
| `dispose()` | no | Release what the plugin holds; called when the plugin leaves the registries (switched off, uninstalled, replaced); 5-second limit |

A `SystemPromptData` is:

| Field | Meaning |
|---|---|
| `name` | Identifier, unique within the plugin. The prompt's id is `pluginId/name`, for example `my-prompts/STORYTELLER` |
| `content` | The prompt text, Markdown |
| `modelHint` | The model family it suits (`CLAUDE`, `GPT-4O`, `MISTRAL_LARGE`, `ANY`), shown and used for filtering |
| `category` | A grouping label (`COMPANION`, `CREATIVE`, `PROFESSIONAL`, and so on); any string you like |

The registry shows each prompt as "`<modelHint>` `<Category>`" (for example "ANY Creative"), so two prompts with the same hint and category look alike in a list; vary one of them. Users see your prompts as built-in templates in the character editor and import one with a click, so quality and tone matter.

### Template variables

Write `{{char}}` (the character's name) and `{{user}}` (the user's persona name, or "User") in the content; Quilltap replaces them when it builds a character's prompt. `help/character-system-prompts.md` lists the others (`{{description}}`, `{{personality}}`, `{{scenario}}`, `{{persona}}`).

### `createSystemPromptPlugin`

`createSystemPromptPlugin({ metadata, prompts, initialize?, dispose? })` from `@quilltap/plugin-sdk/runtime` builds the plugin and checks the prompts as it does: at least one prompt, and every prompt has a name, content, `modelHint` and `category`, with no duplicate names. It throws on the first problem, so a mistake shows up when the module loads (and in `quilltap plugins validate`). `validateSystemPromptPlugin(plugin)` runs the same checks on an object, and also requires `pluginId` to match `^[a-z0-9-]+$`. The helper returns `metadata`, `prompts`, and the `initialize` and `dispose` you pass it; Quilltap calls `dispose` when the plugin leaves its registries (switched off, uninstalled or replaced by an upgrade). SDK 1.0.0 dropped a `dispose` passed to it; with 1.0.0, assign it afterwards (`plugin.dispose = …`), which still works.

### Prompts kept as Markdown files

A collection reads better as one `.md` file per prompt than as strings in code. The bundled `qtap-plugin-default-system-prompts` (`plugins/dist/qtap-plugin-default-system-prompts/index.ts`) does this: it reads every file in a `prompts/` folder beside the module when the module loads, takes the name from the filename (`CLAUDE_COMPANION.md` becomes `CLAUDE_COMPANION`), and derives the hint and category from it (the last underscore-delimited part is the category, everything before it the hint; with no underscore the category is `GENERAL`). A version of that for your own plugin:

```ts
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SystemPromptData } from '@quilltap/plugin-sdk';
import { createSystemPromptPlugin } from '@quilltap/plugin-sdk/runtime';

function loadPrompts(): SystemPromptData[] {
  const dir = join(dirname(__filename), 'prompts');          // the bundle is CommonJS
  return readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((file) => {
    const name = file.replace(/\.md$/i, '');
    const parts = name.split('_');
    const category = parts.length > 1 ? parts.pop()! : 'GENERAL';
    return { name, content: readFileSync(join(dir, file), 'utf-8'), modelHint: parts.join('_'), category };
  });
}

export const plugin = createSystemPromptPlugin({
  metadata: { pluginId: 'my-prompts', displayName: 'My Prompts', version: '0.1.0' },
  prompts: loadPrompts(),
});
```

If you do this, add `"prompts"` to `files` in `package.json`, or `npm publish` leaves the folder out and the plugin fails to load. Check with `npm pack --dry-run`.

The bundled plugin reads its version from the manifest beside the module, so the two cannot drift; do the same if you set `metadata.version`.

## Writing good prompts

- Keep each prompt about one thing (a model family and a use), and say who `{{char}}` is and what the story is.
- Prefer instructions the model can follow over a list of prohibitions.
- Write for the model family in `modelHint`; test it with that model.
- Do not put personal or private data in a published collection.

## Build, test, link, publish

**Build.** `npm run build` writes `index.js` and stamps `manifest.json` and `package.json` (`"contract": 1`, `"sdkVersion"`). The `package.json` stamp matters: when Quilltap installs your published package it reads the stamp from the registry's metadata to pick the newest version it can load, so publish only after building.

**Test.** The kit's test runs with `node --test` against the built bundle, using `createTestHost()`, `checkExportShape` and `loadManifest` from `@quilltap/plugin-sdk/testing`. The generated test checks the export shape and that the prompt count matches the manifest. Add tests for your own rules:

```js
test('every prompt names the character and the user', () => {
  for (const prompt of plugin.prompts) {
    assert.match(prompt.content, /\{\{char\}\}/, prompt.name);
  }
});
```

**Validate.** `npx quilltap plugins validate [dir]` checks the manifest, the stamp (including that `package.json` carries the same one), the main file, then loads the plugin and runs `checkExportShape` for `SYSTEM_PROMPT` (`plugin` with `metadata` and an array `prompts`). Exit code 1 on an error. It runs the plugin's code, so use it only on folders you trust.

**Link.** `npx quilltap plugins link . --instance <name>` validates, symlinks the folder into that instance's `plugins/dev/` and asks a running server to reload; the plugin shows a "Development" badge. It is a write command: on a terminal it asks; in a script pass `--write` (or `--yes`). `--force` replaces a link to another folder. Rebuild and run `link` again after a change. A Docker instance needs the folder bind-mounted into `plugins/dev/`. `quilltap plugins unlink <name>` removes the link. Then open a character's system prompts in the Aurora and look for your prompts among the templates.

**Publish.** `npm run build`, `npm test`, `npx quilltap plugins validate .`, then `npm pack --dry-run` to see what ships, then `npm publish`. Name the package `qtap-plugin-<name>` or `@scope/qtap-plugin-<name>` and keep the `quilltap-plugin` keyword so Settings > Plugins > Browse finds it. Install, upgrade, uninstall and the on/off switch take effect without a restart.

## Troubleshooting

- **"Not loaded" on the card.** Read the message: no stamp means rebuild; "Update Quilltap" means the plugin needs a newer Quilltap. A prompt that fails a check names the prompt.
- **No prompts appear.** `prompts` is empty, `initialize` threw, or the plugin is off. Check the plugin card for the error.
- **Missing files at run time.** The `files` list in `package.json` left out your `prompts/` folder.
- **Variables show up as `{{char}}`.** The template is shown as written; Quilltap fills the variables in when it builds the character's prompt.
- **Two prompts overwrite each other.** Names must be unique within the plugin; `createSystemPromptPlugin` throws on a duplicate.
