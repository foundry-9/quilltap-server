---
url: /settings?section=plugins
---

# Plugins from the Command Line

> **[Open this page in Quilltap](/settings?section=plugins)**

A plugin adds something to Quilltap: a chat model provider, a tool that models can call, a web search backend, a moderation service, or a set of system prompts. The `quilltap plugins` commands do two jobs.

- For everyone: `ls` lists the plugins an instance has and whether each one loaded, `check` looks for newer versions of the plugins you installed from npm (the public package registry for JavaScript software), and `upgrade` installs them. These are the command-line way to do what the **Installed** and **Upgrades** views on the **Plugins** card do.
- For plugin authors: `create` starts a new plugin from a template, `validate` checks a plugin folder the way Quilltap will when it loads it, and `link` makes one of your Quilltap instances load the plugin straight from its folder while you work on it.

To install a new published plugin, use the **Browse npm** view on the **Plugins** card (see [Plugins](plugins.md)).

## List an instance's plugins with ls

```text
quilltap plugins ls --instance Sandbox
```

`ls`, `check` and `upgrade` ask the instance's running Quilltap server, because only the server knows which plugins loaded. Start Quilltap first. If no server is running for the instance, they stop with exit status 6 (see [Checking an Instance from the Command Line](cli-status.md) for how the command finds the server).

`ls` prints one row per plugin:

- **version**: the installed version.
- **source**: `bundled` (it comes with Quilltap), `npm` (you installed it from npm) or `linked` (a development plugin in the `plugins/dev` folder).
- **state**: `loaded`; `off` (turned off on the **Plugins** card); `failed` (turned on, but its code did not load); or `not loaded` (Quilltap would not load it at all, for example because it was built for an older Quilltap). For `failed` and `not loaded`, the reason is printed under the table.
- **contract**: the plugin contract it was built for. A plugin contract is the version of the agreement between Quilltap and its plugins.
- **capabilities**: what the plugin provides, such as `LLM_PROVIDER` or `TOOL_PROVIDER`.
- **update**: for an npm plugin, a newer version that Quilltap found when it started.

`ls` only reads, so it runs under `--read-only`.

## Check for plugin updates with check

```text
quilltap plugins check --instance Sandbox
```

`check` asks npm, through the running server, whether any plugin you installed from npm has a newer version. It is the same check as the **Check for Updates** button in the **Upgrades** view. It installs nothing.

For each npm plugin it shows the version you have, the version it offers, and whether that is a major version (one that may change how the plugin behaves; read its changelog first). It offers the newest version that this Quilltap can run. A plugin you installed as a regular release is offered regular releases (and the version npm marks as current); a plugin you installed as a test version, such as `1.2.0-beta.1`, is also offered any newer version, including its finished release `1.2.0`. If an even newer version exists that this Quilltap cannot run, the last column says so and why: it needs a newer Quilltap, or it was built for an older one.

A plugin shows "no update found" when nothing newer was published. If npm could not be asked about a plugin (for example, you are offline, or npm does not list it), the plugin shows "check failed" instead, with the reason, and the command prints a warning that names it. Nothing is known about its versions until a later check succeeds, and `upgrade` skips it with the same reason. Bundled plugins are not listed; they are updated together with Quilltap.

## Upgrade plugins with upgrade

```text
quilltap plugins upgrade --instance Sandbox
quilltap plugins upgrade --write --instance Sandbox
quilltap plugins upgrade qtap-plugin-word-count --write --instance Sandbox
quilltap plugins upgrade qtap-plugin-word-count --to 1.2.0 --write --instance Sandbox
```

Without a plugin name, `upgrade` installs every update that `check` offers. With a name, it upgrades that plugin only. With `--to` and a version number, it installs exactly that version, which can also be an older one. `upgrade` never moves a plugin to an older version unless you name that version with `--to`, and the preview marks such a step "an older version". Test versions count as older than their finished release, so `--to 1.2.0` upgrades a plugin installed as `1.2.0-beta.1`.

`upgrade` first shows what it will do: each plugin with its current and new version, and a warning for a major version. On a terminal it then asks `Apply? [y/N]`. Add `--write` to go ahead without the question, or `--dry-run` to see the list and change nothing. In a script without `--write`, it changes nothing and stops with exit status 2.

Each upgrade works like the **Upgrade** button: Quilltap downloads the new version, checks it beside the old one, and swaps it in only after it has loaded. If the new version fails, the old version stays installed and in use. Plugins are upgraded one at a time, and a failure does not stop the others. At the end, `upgrade` lists each result and the version the server now runs.

`upgrade` downloads plugin code from npm and runs it inside Quilltap, so upgrade only plugins you trust. `--read-only` refuses it.

## Why an upgrade was refused or failed

- **"is bundled with Quilltap"** (exit status 7): bundled plugins are upgraded when you update Quilltap.
- **"is a development plugin"** (exit status 7): a linked plugin is upgraded by rebuilding it in its own folder and running `link` again.
- **"No installed plugin is named"** (exit status 3), or **several plugins match** (exit status 4): give the plugin's full name as `ls` shows it.
- **"Kept version …"**: the new version was installed but failed to load, so Quilltap put the old one back. The plugin keeps working as before.
- **Exit status 1**: at least one upgrade failed. The message names each plugin and why. The others were upgraded.

## What you need

- Node.js 24 or later and npm, to install the plugin's packages and build it.
- The `quilltap` command-line tool, version 4.17 or later (earlier versions do not have the `plugins` commands). Install it with `npm install -g quilltap`, or run each command as `npx quilltap …`.
- A Quilltap instance to try the plugin in (see [Managing Instances with quilltap instances](cli-instances.md)).

A plugin is written in TypeScript against `@quilltap/plugin-sdk`, the package that defines what Quilltap and a plugin agree on. The template sets this up for you.

## Create a plugin

```text
quilltap plugins create tool ./qtap-plugin-word-count
```

The first word after `create` is the kind of plugin: `tool`, `provider`, `search`, `moderation` or `system-prompt`. The folder is optional; without it the plugin is written to a new folder named after the plugin.

The plugin's name comes from `--name` if you give it, otherwise from the folder's name. A plugin name must start with `qtap-plugin-`, or be a scoped name such as `@yourname/qtap-plugin-word-count`, and use lower-case words joined by hyphens. A folder named `Word Count` gives the name `qtap-plugin-word-count`.

The new folder holds a working example of that kind: a tool that counts words, a provider for an OpenAI-style chat API, and so on. It contains `package.json`, `manifest.json` (the plugin's description for Quilltap), `src/index.ts` (the code), `build.mjs`, `test/plugin.test.mjs`, `tsconfig.json` and a `README.md`.

The provider example is set up the way Quilltap expects a provider to behave. When the service turns a request down, the error says why in a form Quilltap reads: a refused API key, a rate limit, or a model that does not exist. Quilltap uses that to decide whether to try another connection profile (a saved provider, model and key). A service that cannot be reached is reported the same way. A chat request has a time limit (the one Quilltap gives it, or five minutes), and every other request uses the SDK's standard time limit for its kind. Its tests check these errors without calling the real service. The search and moderation examples also use the SDK's standard time limits for their kind of request.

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

It also warns, without failing, about a tool that does not say what it does (such a tool is treated as one that changes data and is held back from turns that may not change anything), and about a plugin that carries its own copy of the SDK. It prints the permissions the plugin declares. This is the only place Quilltap shows them: the app does not list them on the plugin's card or when you install it, and it does not enforce them. A plugin's own documentation is where its author tells users what it uses.

`validate` exits with status 0 when the plugin is valid, 8 when it finds an error, and 3 when the folder does not exist. It checks the plugin against the SDK installed in the plugin's own `node_modules`, so run `npm install` first. A plugin built with an earlier 1.x version of the SDK (for example 1.0.0) is still valid, and Quilltap still loads it.

## Try a plugin in an instance with link

```text
quilltap plugins link ./qtap-plugin-word-count --instance Sandbox
```

`link` validates the plugin first, which runs its code (see the section on `validate` above), and links nothing if it is not valid. Linking also means Quilltap runs the plugin's code from then on, so link only a folder you trust. Then it puts a link to your folder in the instance's `plugins/dev` folder, under the plugin's name. `plugins/dev` is the one plugin folder where Quilltap follows links.

If that instance's Quilltap server is running, `link` asks it to reload its plugins, and the plugin is ready at once. It then says whether the plugin loaded and whether it is on. To turn it on, open **Settings** and choose the **Data & Maintenance** group, then open the **Plugins** card; the plugin is listed with the **Development** badge. If the server is not running, the plugin loads the next time you start it.

After you change the plugin, run `npm run build` and then `link` again: the link is already there, so only the reload happens.

To see what `link` would do first, add `--dry-run`. It checks the plugin and shows the link it would make, or says the link is already there, and then stops: it changes nothing and does not ask the server to reload.

If the instance's `plugins/dev` folder already has a link with that name pointing somewhere else, `link` stops with exit status 7. Add `--force --write` to point it at your folder instead; a running server then loads the plugin from the new folder. `link` never replaces a real folder there.

If you run Quilltap in Docker, a link to a folder outside the container does not work. Mount your plugin folder into the container's `plugins/dev` folder instead, under the plugin's name.

## Remove a link with unlink

```text
quilltap plugins unlink qtap-plugin-word-count --instance Sandbox
```

`unlink` takes the plugin's name and removes its link from the instance's `plugins/dev` folder, then asks a running server to reload. When the reload is done, it says the server no longer loads the plugin. If the server still loads a plugin with that name (for example, another copy installed from npm), you get a `STILL_LOADED` warning. If the server could not reload, you get a `RELOAD_FAILED` warning that starts "Unlinked, but"; the link is still gone, and restarting Quilltap unloads the plugin. With no server running, the plugin is not loaded at the next start. Your plugin folder is not touched. It removes only a link, never a folder: if the entry is a real folder it stops with exit status 7, and if nothing is there it stops with exit status 3.

## Using these commands in scripts

Every `plugins` command takes `--json` (see [Using the Command Line in Scripts](cli-scripting.md)). For `validate`, the answer's `data` is the full report: `errors` and `warnings`, each with a `code`, a `path` and a `message`, plus the plugin's name, capabilities, tools and declared permissions. When the plugin is not valid, the same report is in `error.details`.

For `ls`, `data` is a list of plugins, each with `name`, `version`, `source`, `state`, `reason`, `contract`, `capabilities` and `update`. For `check`, `data.plugins` has each npm plugin's `current`, `latest` (the version offered, or `null`), `breaking`, `status` (`update`, `no-update`, `needs-newer-quilltap` or `built-for-older-contract`), and `newest` and `why` for a newer version that is not offered. For `upgrade`, `data.plugins` has each plugin's `from`, `to`, `state` (`upgraded` or `failed`), `error` and `loadedVersion`; when any failed, the same object is in `error.details`.

`validate`, `ls` and `check` only read, so they run under `--read-only`. `create`, `link`, `unlink` and `upgrade` change files, so `--read-only` refuses them.

## If something goes wrong

**validate says "@quilltap/plugin-sdk is not installed".** Run `npm install` in the plugin's folder.

**validate says the main file does not exist.** Run `npm run build` first.

**validate says the plugin was built for an older Quilltap plugin contract.** The plugin was built against the older plugin packages that came before `@quilltap/plugin-sdk`. Rebuild it against `@quilltap/plugin-sdk`.

**validate warns that the plugin carries its own copy of the SDK.** The build put `@quilltap/plugin-sdk` inside `index.js` instead of leaving it to Quilltap. Check that `build.mjs` still lists `...HOST_PROVIDED_MODULES` in `external`, then run `npm run build` again.

**validate says package.json and manifest.json disagree about the stamp.** One of the two files was edited or copied after the build. Run `npm run build` again.

**link says the server did not answer the reload.** The link was made. Restart Quilltap to load the plugin.

**The plugin is linked but does not appear in Quilltap.** Check that the server you are looking at uses the same instance you linked into. If the plugin shows an error on its card, the message says why it failed to load.

**link warns that some of the plugin's files "cannot be reloaded while Quilltap is running".** Quilltap keeps some kinds of file until it restarts: ES module files (`.mjs` files, and `.js` files when `package.json` says `"type": "module"`) and the files they import, native addons (`.node` files), and the settings in a `package.json` that say which files to load. One of these changed, so the server still uses the old version of it. Restart Quilltap to use the new one. A plugin that builds to a single CommonJS file, as the ones `create` writes do, does not have this problem.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=plugins")`

## Related Pages

- [Plugins](plugins.md) — install, turn on and off, and upgrade plugins in the app
- [Checking an Instance from the Command Line](cli-status.md) — how the command-line tool finds the running server
- [Using the Command Line in Scripts](cli-scripting.md) — JSON output and exit statuses
- [Managing Instances with quilltap instances](cli-instances.md) — naming the instance a command works on
- [Data Directory](data-directory.md) — where the `plugins/dev` folder is
