---
url: /settings?section=plugins
---

# Writing Plugins with the Command Line

> **[Open this page in Quilltap](/settings?section=plugins)**

A plugin adds something to Quilltap: a chat model provider, a tool that models can call, a web search backend, a moderation service, or a set of system prompts. The `quilltap plugins` commands help you write one. `create` starts a new plugin from a template, `validate` checks a plugin folder the way Quilltap will when it loads it, and `link` makes one of your Quilltap instances load the plugin straight from its folder while you work on it.

These commands are for plugin authors. To install a published plugin, use the **Browse npm** view on the **Plugins** card instead (see [Plugins](plugins.md)).

## What you need

- Node.js 24 or later and npm, to install the plugin's packages and build it.
- The `quilltap` command-line tool. Install it with `npm install -g quilltap`, or run each command as `npx quilltap …`.
- A Quilltap instance to try the plugin in (see [Managing Instances with quilltap instances](cli-instances.md)).

A plugin is written in TypeScript against `@quilltap/plugin-sdk`, the package that defines what Quilltap and a plugin agree on. The template sets this up for you.

## Create a plugin

```text
quilltap plugins create tool ./qtap-plugin-word-count
```

The first word after `create` is the kind of plugin: `tool`, `provider`, `search`, `moderation` or `system-prompt`. The folder is optional; without it the plugin is written to a new folder named after the plugin.

The plugin's name comes from `--name` if you give it, otherwise from the folder's name. A plugin name must start with `qtap-plugin-`, or be a scoped name such as `@yourname/qtap-plugin-word-count`, and use lower-case words joined by hyphens. A folder named `Word Count` gives the name `qtap-plugin-word-count`.

The new folder holds a working example of that kind: a tool that counts words, a provider for an OpenAI-style chat API, and so on. It contains `package.json`, `manifest.json` (the plugin's description for Quilltap), `src/index.ts` (the code), `build.mjs`, `test/plugin.test.mjs`, `tsconfig.json` and a `README.md`.

`create` stops with exit status 7 if the folder already exists and is not empty. It writes nothing in that case.

## Build and test the plugin

In the plugin's folder:

```text
npm install
npm test
```

`npm test` builds the plugin first and then runs its tests against the built file. The build (`npm run build`) bundles `src/index.ts` into `index.js` and writes two stamps: the plugin contract and SDK version it was built for, into both `manifest.json` and `package.json`. Quilltap refuses a plugin without these stamps, so always build with `npm run build` rather than by hand.

The build leaves out the SDK and `zod`. Quilltap lends its own copies of these to every plugin it loads, so a plugin must not carry its own.

## Check a plugin with validate

```text
quilltap plugins validate ./qtap-plugin-word-count
```

Without a folder, `validate` checks the current folder. Build the plugin first: `validate` loads the built `index.js`.

`validate` loads the plugin and runs its code, the same as building it or running its tests does. Only run it, or `link`, on a plugin folder you trust.

It checks that:

- `manifest.json` is valid. Each problem is reported with its place in the file, such as `capabilities[0]` or `toolConfig.toolName`.
- The plugin was built for the plugin contract this SDK defines, and `package.json` carries the same stamp as `manifest.json`.
- The main file exists and loads.
- For each capability the manifest declares, the plugin exports what Quilltap reads (for example a moderation plugin's `moderationPlugin`).
- A provider declares each part it provides (chat, images, embeddings), and a plugin provides only one kind of thing.
- A tool plugin's tools have names that are unique and that are not the names of Quilltap's own tools.

It also warns, without failing, about a tool that does not say what it does (such a tool is treated as one that changes data and is held back from turns that may not change anything), and about a plugin that carries its own copy of the SDK. It prints the permissions the plugin declares; Quilltap shows these to users but does not enforce them.

`validate` exits with status 0 when the plugin is valid, 8 when it finds an error, and 3 when the folder does not exist. It checks the plugin against the SDK installed in the plugin's own `node_modules`, so run `npm install` first.

## Try a plugin in an instance with link

```text
quilltap plugins link ./qtap-plugin-word-count --instance Sandbox
```

`link` validates the plugin first, which runs its code (see the section on `validate` above), and links nothing if it is not valid. Linking also means Quilltap runs the plugin's code from then on, so link only a folder you trust. Then it puts a link to your folder in the instance's `plugins/dev` folder, under the plugin's name. `plugins/dev` is the one plugin folder where Quilltap follows links.

If that instance's Quilltap server is running, `link` asks it to reload its plugins, and the plugin is ready at once. It then says whether the plugin loaded and whether it is on. To turn it on, open **Settings** and choose the **Data & Maintenance** group, then open the **Plugins** card; the plugin is listed with the **Development** badge. If the server is not running, the plugin loads the next time you start it.

After you change the plugin, run `npm run build` and then `link` again: the link is already there, so only the reload happens.

If the instance's `plugins/dev` folder already has a link with that name pointing somewhere else, `link` stops with exit status 7. Add `--force --write` to point it at your folder instead. `link` never replaces a real folder there.

If you run Quilltap in Docker, a link to a folder outside the container does not work. Mount your plugin folder into the container's `plugins/dev` folder instead, under the plugin's name.

## Remove a link with unlink

```text
quilltap plugins unlink qtap-plugin-word-count --instance Sandbox
```

`unlink` takes the plugin's name and removes its link from the instance's `plugins/dev` folder, then asks a running server to reload. Your plugin folder is not touched. It removes only a link, never a folder: if the entry is a real folder it stops with exit status 7, and if nothing is there it stops with exit status 3.

## Using these commands in scripts

Every `plugins` command takes `--json` (see [Using the Command Line in Scripts](cli-scripting.md)). For `validate`, the answer's `data` is the full report: `errors` and `warnings`, each with a `code`, a `path` and a `message`, plus the plugin's name, capabilities, tools and declared permissions. When the plugin is not valid, the same report is in `error.details`.

`validate` only reads, so it runs under `--read-only`. `create`, `link` and `unlink` write files, so `--read-only` refuses them.

## If something goes wrong

**validate says "@quilltap/plugin-sdk is not installed".** Run `npm install` in the plugin's folder.

**validate says the main file does not exist.** Run `npm run build` first.

**validate says the plugin was built for an older Quilltap plugin contract.** The plugin was built against the old `@quilltap/plugin-types` and `@quilltap/plugin-utils` packages. Rebuild it against `@quilltap/plugin-sdk`.

**validate says package.json and manifest.json disagree about the stamp.** One of the two files was edited or copied after the build. Run `npm run build` again.

**link says the server did not answer the reload.** The link was made. Restart Quilltap to load the plugin.

**The plugin is linked but does not appear in Quilltap.** Check that the server you are looking at uses the same instance you linked into. If the plugin shows an error on its card, the message says why it failed to load.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=plugins")`

## Related Pages

- [Plugins](plugins.md) — install, turn on and off, and upgrade plugins
- [Using the Command Line in Scripts](cli-scripting.md) — JSON output and exit statuses
- [Managing Instances with quilltap instances](cli-instances.md) — naming the instance a command works on
- [Data Directory](data-directory.md) — where the `plugins/dev` folder is
