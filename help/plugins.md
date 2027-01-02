---
url: /settings?section=plugins
---

# Plugins

> **[Open this page in Quilltap](/settings?section=plugins)**

A plugin is an add-on package that gives Quilltap a new ability. Most of what Quilltap talks to is a plugin: each AI provider (OpenAI, Anthropic, Ollama and the rest), the built-in embeddings, the web search backend, the curl tool and the default system prompts are all bundled plugins. The **Plugins** card is where you see what is installed, turn plugins on and off, change their settings, upgrade them, and find new ones on npm (the public package registry for JavaScript software).

Most people never need to touch this card. Come here if a provider you expect is missing, if a Settings notice says a plugin needs attention, or if you want to add something new.

## Open the Plugins card

1. Open **Settings** and choose the **Data & Maintenance** group.
2. Open the **Plugins** card.

The top of the card shows counts: **Total Plugins**, **Enabled**, **Upgrades**, **Disabled** and **Errors**. **Upgrades** counts the newer versions you can install. **Errors** counts the plugins that are not working: those marked **Not loaded** and those marked **Failed to load** (both described below). Below the counts are three views: **Installed**, **Upgrades** and **Browse npm**.

## What plugins can add

A plugin lists what it provides as capability badges on its card. The common ones are:

- **LLM_PROVIDER**, **IMAGE_PROVIDER** and **EMBEDDING_PROVIDER**: a service that supplies chat models, images or embeddings. These are the providers you see on the **Providers** card.
- **TOOL_PROVIDER**: a tool that a model can call during a chat. The curl tool (which fetches web pages and API responses) and the MCP Server Connector (which connects to Model Context Protocol servers) are examples.
- **SEARCH_PROVIDER**: a web search backend for the search tool. Serper (Google results) and Brave Search are bundled. Each needs its own API key, and you only need one of them. If more than one has a key, choose which one web search uses in **Settings**, under **Games & Tools**, on the **Web Search Provider** card. A project or a chat can choose its own. See [Web Search Provider](web-search-provider.md).
- **MODERATION_PROVIDER**: content screening, used by the Concierge's pre-screening.
- **SYSTEM_PROMPT**: ready-made system prompts for characters. The Default System Prompts plugin is bundled.
- **API_ROUTES**: extra pages of the Quilltap API that the plugin answers itself.

Themes are not plugins. They are installed as theme bundles on the Appearance page. See [Themes](themes.md).

## The Installed view

This view lists every plugin Quilltap found, sorted by name, ignoring capitals and a leading "The". Each card shows:

- The plugin's title and package name.
- Badges for its version, its source and its state (**Enabled**, **Disabled** or **Failed to load**).
- Its capability badges.
- An on/off switch.
- A **Settings** button, if the plugin has options.
- An **Uninstall** button, if the plugin can be removed.
- A message in red, if Quilltap refused part of the plugin (see below).

A plugin that is turned on but whose code did not load has a red **Failed to load** badge in place of **Enabled**. Its card says that the plugin is switched on but did not load, followed by the reason in red. The plugin provides nothing until the problem is fixed, and it counts in the **Errors** total. Common reasons are a damaged or incomplete install and a plugin that is missing part of what it says it provides. Try upgrading it, or uninstall it and install it again.

A plugin that Quilltap found but could not load gets a card of its own, with a red **Not loaded** badge, its source badge and the reason in red. A plugin installed from npm also has an **Uninstall** button there. The most common reason is that the plugin was built for an older version of Quilltap (see the next section). A plugin that is still running, but whose files could not be read at the last reload, says so on its own card instead of getting a second card.

The source badge tells you where the plugin came from: **Bundled** (shipped with Quilltap), **Installed** or **NPM** (installed from npm), or **Development** (placed by hand in the `plugins/dev` folder described below).

A bundled plugin's version badge shows the Quilltap version it shipped with, without any `-dev` suffix (for example **4.17.0**). Bundled plugins are built and released together with Quilltap, so they do not have version numbers of their own.

### Plugins built for older versions of Quilltap

Plugins are built against a toolkit that Quilltap publishes for plugin authors. Starting with Quilltap 4.17, Quilltap loads only plugins built with the current toolkit, `@quilltap/plugin-sdk`. A plugin built with the older toolkit (the two packages that came before it) no longer loads, whether you installed it from npm or put it in `plugins/dev`. Its card says **Not loaded** and shows a message like this:

> qtap-plugin-example was built for an older Quilltap plugin contract. Rebuild it against @quilltap/plugin-sdk (contract 1).

Nothing is wrong with your data. The plugin's author needs to rebuild it and publish a new version. When they do, the new version appears in the **Upgrades** view and you can install it there. Until then, you can leave the plugin installed (it does nothing) or uninstall it.

The plugins that ship with Quilltap are already built with the current toolkit.

A plugin can also be refused because it was built for a *newer* Quilltap than yours. Its message ends with "Update Quilltap." Update Quilltap to use it.

### Turn a plugin on or off

1. Click the switch on the plugin's card.
2. A message confirms "Plugin enabled successfully" or "Plugin disabled successfully".

The change normally takes effect right away, with no restart. If Quilltap saved your choice but could not reload the plugins at that moment—or if the reload failed—the message says so instead: "Your choice is saved, but the plugins could not be reloaded just now." The plugin is then switched on or off the next time the plugins load successfully. Until then the card shows the plugin as it was. To try again, wait a moment and click the switch again, or restart Quilltap. Turning off a tool plugin such as curl removes its tool from new requests at once; turning off a provider removes it from the provider lists; turning on a plugin that was off when Quilltap started loads it. Background work (such as memory and embedding jobs) picks up the change too. A page that is already open may need a refresh to show the new lists. Turning a plugin off does not delete it. Your choice is saved and survives a restart, including on an instance protected by a passphrase. It is also included in backups and exports, and restoring a backup applies the backup's on and off choices right away, the same way the switch does. Importing a `.qtap` file never switches a plugin on, and it switches a tool plugin off when it changes that plugin's settings (see [Import & Export](system-import-export.md)).

Quilltap loads plugins only after the instance is unlocked and its database is up to date, because your on/off choices are stored in the database. On an instance protected by a passphrase, that means after you enter the passphrase and Quilltap finishes updating the database. Until then only themes are loaded, so the unlock and start-up screens look right. A plugin you turned off is never loaded at all. If Quilltap cannot read your on/off choices when it starts, it loads no plugins and the log says why. It tries again the next time the plugins are asked for, at most once every few seconds; restarting Quilltap also tries again. If it cannot read them later, when it reloads the plugins after a change, the plugins already loaded stay in use until a load succeeds.

To keep a plugin off from startup, an administrator can set the `SITE_PLUGINS_DISABLED` environment variable to a comma-separated list of plugin names (`SITE_PLUGINS_ENABLED` can list the ones to allow).

### Change a plugin's settings

1. Click **Settings** on the plugin's card. The button appears only for plugins that have options.
2. Change the fields in the window titled "<plugin name> Settings".
3. Click **Save**. A message confirms "Configuration saved successfully".

If the saved settings cannot be loaded, the window shows an error with a **Retry** button in place of the fields. **Save** stays switched off until they load, so your saved settings are not replaced. If saving fails, the error appears above the fields and what you typed stays, so you can click **Save** again.

If you press Escape after changing a field, Quilltap asks whether to discard your changes first. A click outside the window does not close it while it holds changes. **Cancel** always closes it without saving.

For a tool plugin, the new settings apply from the next chat reply or tool call, to every tool it offers, whatever those tools are called. Before you save anything, the plugin's tools run with the default values the settings window shows.

Some fields hold secrets, such as a password, or the MCP connector's server list (which can contain tokens). While you type in one, it is masked. Click **Show** or **Hide** beside the field to reveal or mask what you are typing.

Once you save a secret, Quilltap does not show it again. The saved value stays on the server and is not sent back to the browser, so the settings window cannot display it. The field shows a locked box and a **Replace** button instead:

- To keep the saved value, leave the field alone. Changing other fields and clicking **Save** does not affect it.
- To enter a new value, click **Replace** and type it. When you click **Save**, the new value replaces the whole saved value. If you save the field empty, the saved value is cleared.
- If you clicked **Replace** and change your mind, click **Keep Stored** before you save. The saved value stays as it was.

The MCP connector keeps its whole server list in one secret field. This means you cannot look at the saved list or change one server in it. To add, remove or change a server, click **Replace** and enter the complete list again, including each server's tokens. Keep your own copy of the list somewhere safe, such as a password manager.

Secret fields are also left out of exports and backups. Enter them again on a new instance.

The curl tool is an example worth knowing about. Its **Allowed URL Patterns** setting is a list, one pattern per line, such as `api.github.com` or `*.example.com`. If it is empty, the tool blocks every request. A pattern without a port allows only the default port for its scheme. Quilltap itself checks every address curl connects to, including each redirect: a private or local address (such as `localhost`, `127.0.0.1` or `192.168.x.x`) is always refused, even if a pattern allows it, and a redirect is followed only to an allowed address. See [Tools Settings](tools-settings.md).

The MCP connector (a plugin that connects to outside tool servers using the Model Context Protocol) offers each server's tools under their own names. If a server's tool has the same name as one of Quilltap's own tools, or as a tool on another of your servers, the connector puts the server's **name** from its configuration in front: a tool called `search` on a server named `notes` is offered as `notes_search`. If even that name belongs to one of Quilltap's own tools, the connector leaves the tool out. When you turn the MCP connector off, it closes its connections to your servers.

Your MCP servers do not have to be running before Quilltap. These settings of the MCP connector control how it connects:

- **Auto-Reconnect** (on by default): when a server was not running, was restarted or lost its connection, the connector tries it again as you use your chats, and its tools appear once it answers. If you turn this off, such a server can stay disconnected until you change one of the connector's settings or turn the plugin off and on.
- **Max Reconnect Attempts** (3 by default): the connector waits between 5 and 60 seconds before it tries a server again. After this many failed attempts in a row, it waits 5 minutes between attempts. It never stops trying. Enter `0` to keep the shorter wait.
- **Tool Discovery Timeout (seconds)** (30 by default): how long a connected server gets to list its tools. A reply waits at most 30 seconds for a plugin's list of tools, whatever you enter here. With a slower server, the first reply goes on without the connector's tools, and later replies have them once the server has answered.
- `"timeout"` in a server's entry in the server list (30 by default, from 5 to 120): how many seconds that server gets to connect, and to finish each tool call. Raise it for a server with slow tools.

### Uninstall a plugin

1. Click **Uninstall** on the plugin's card.
2. A confirmation asks first. Click the red **Uninstall plugin** button to go ahead, or **Cancel** to keep the plugin. The plugin's saved settings stay behind, but to use it again you have to install it again, and a version that is no longer published on npm cannot be installed again.
3. The button reads "Removing..." while it works, and a message confirms when it is done. If a plugin install or upgrade is still running, the uninstall waits for it to finish first. If Quilltap removed the plugin's files but could not reload the plugins right away, the message says so and the plugin stops running the next time the plugins load (or when you restart Quilltap).

The button appears only for plugins installed from npm (the **NPM** and **Installed** badges). Bundled plugins cannot be uninstalled, and plugins labelled **Development** have no **Uninstall** button either, because Quilltap did not put their files there. You can turn any of them off.

## The Upgrades view

Quilltap checks npm for newer versions of the plugins you installed from npm, when the card loads. The tab title shows the number of upgrades you can install. Newer versions that this Quilltap cannot install are listed in the view but not counted. Quilltap never upgrades a plugin by itself; an upgrade happens only when you click **Upgrade** or run `quilltap plugins upgrade`.

1. Open the **Upgrades** view. Click **Check for Updates** to check again. The time of the last check is shown.
2. Each upgrade shows the current and new version, a short description, and links to the **Repository**, the **Changelog** and **npm**.
3. A badge says **Update** for a routine upgrade, or **Breaking** for a new major version that may change how the plugin behaves.
4. Click **Upgrade**. A routine upgrade starts immediately. A breaking upgrade first shows a warning window with a link to the changelog, and you click **Upgrade Anyway** to continue.

Quilltap offers only versions it can run, and installs the exact version the list showed you. If you installed a regular release, Quilltap offers regular releases, plus whatever version the plugin's author has marked as the current one on npm. If you installed a test version (a prerelease, such as `1.2.0-beta.1`), Quilltap also offers any newer version, test or regular, so a beta is offered its finished release (`1.2.0`) when it appears. Each published version of a plugin records which toolkit it was built with, and Quilltap reads that before it downloads anything:

- If the newest version needs a newer Quilltap than the one you are running, and no other newer version will run, the card says "Needs a newer Quilltap" with what it asks for, and its **Upgrade** button is greyed out. Update Quilltap first, then upgrade the plugin.
- If a newer version will run but an even newer one needs a newer Quilltap, the card offers the one that runs and adds a line such as "Version 2.1.0 needs a newer Quilltap".
- If the newest version was built for an older version of Quilltap, the card shows the rebuild message instead, and its **Upgrade** button is greyed out. Only the plugin's author can fix that.
- If the newest version has no Quilltap contract stamp in its `package.json` file (the record a plugin's build tool writes to say which Quilltap it works with), the card says exactly that, and its **Upgrade** button is greyed out. The plugin may have been built for an older Quilltap, or its author may have stamped only its `manifest.json`. Quilltap cannot tell which, so it does not offer the version. Only the plugin's author can fix that, by publishing a build stamped with `@quilltap/plugin-sdk`.

### When the update check cannot reach npm

If Quilltap could not ask npm about a plugin (for example, you are offline, or npm does not list that plugin), a warning titled **Some Plugins Could Not Be Checked** appears at the top of the view. It names each plugin and the reason. Such a plugin is not reported as up to date, because Quilltap does not know whether a newer version exists. If the whole check fails, the view shows **The Update Check Went Astray** instead of a list. In both cases, click **Check for Updates** to try again.

You can also check and upgrade from a terminal with `quilltap plugins check` and `quilltap plugins upgrade` (see [Plugins from the Command Line](cli-plugins.md)).

A **Breaking Changes Available** notice at the top of the view means at least one breaking upgrade can be installed. A breaking upgrade that needs a newer Quilltap, or that Quilltap cannot install for another reason, does not bring up the notice.

When every plugin was checked and none has a newer version, the view reads "All Plugins Up to Date". Bundled plugins are upgraded together with Quilltap itself, so they do not appear here. Read the changelog before a breaking upgrade, and take a backup first if the plugin matters to you. See [Backup & Restore](system-backup-restore.md).

## What happens when an upgrade fails

An install or upgrade never removes the version that was working. Quilltap downloads the new version into a separate folder and checks it there first. It is put in place only if it passes, and the old version is set aside until the new one has loaded.

Before it unpacks a download, Quilltap compares the file with the integrity value npm publishes for that version (a fingerprint of the exact file). If they differ, the error says the download "does not match the registry's integrity value". If npm gives no integrity value Quilltap can check, the error says so. In both cases nothing is unpacked.

- If the download fails or does not match, or the new version is not a valid plugin or needs a newer Quilltap, you see an error and the old version stays installed and in use.
- If the new version is put in place but fails to load, Quilltap puts the old version back and the error starts with "Kept version" and the old version number.
- If Quilltap stops in the middle of an upgrade (for example, the computer loses power), it puts the old version back the next time it starts.

## The plugin update notice at startup

When Quilltap starts, and you have plugins installed from npm, it checks npm for newer versions after the plugins have loaded. The check runs in the background, so it does not slow down startup, and it installs nothing.

If updates are available, a short notice appears once in the corner of the screen, saying how many there are and pointing to **Settings**, **Plugins**, **Upgrades**. Open the **Upgrades** view on the **Plugins** card to see them and upgrade the ones you want. The notice does not appear again until Quilltap restarts. Versions that need a newer Quilltap, or that were built for an older one, do not trigger the notice.

## The Browse npm view

1. Open **Browse npm**.
2. Type a word such as `theme` or `openai` and click **Search**. Leaving the box empty and clicking **Search** lists the Quilltap plugins on npm. If npm cannot be reached or does not answer within 15 seconds, you see an error message instead of results. Try again later.
3. Each result shows its name, description, version, author, update date and keywords.
4. Click **Install**. Quilltap installs the newest version of the plugin that this Quilltap can run, and switches to the **Installed** view. If no version can run, you see why (for example, the plugin was built for an older version of Quilltap) and nothing is installed.

**Install** never replaces a plugin with an older version. If the plugin is already installed and the newest version this Quilltap can run is older than yours, Quilltap refuses and says so, and nothing changes. If you already have the newest version, Quilltap says so and nothing changes. To install an older version on purpose, use `quilltap plugins upgrade` with `--to` and the version number (see [Plugins from the Command Line](cli-plugins.md)).

All Quilltap plugins have names that start with `qtap-plugin-`. Results already installed show **Installed** instead of the button.

There is no confirmation window before an install, so read the description and check the author first. A plugin is code that runs inside Quilltap, so install only plugins from sources you trust.

### After you install

A plugin is loaded as soon as it is installed, whatever it provides. You do not need to restart Quilltap. Background work, such as memory and embedding jobs, picks up the new plugin too. A page that is already open may need a refresh to show it in its lists.

After installing:

1. Check the **Installed** view and turn the plugin on if it is off. Some plugins start off.
2. Open its **Settings** if it has options.
3. Use the new feature where it belongs. For example, for a new provider plugin, create a profile on the **Providers** card.

If the plugin's card in the **Installed** view shows **Failed to load** or **Not loaded** instead, it did not load. The card says why.

## Where plugin files live

Plugins installed from npm are stored in the `plugins/npm` folder inside your Quilltap data directory (see [Data Directory](data-directory.md)), so they survive upgrades of Quilltap. Bundled plugins ship inside the application.

A plugin you are writing yourself, or one you have as a folder rather than on npm, goes in the `plugins/dev` folder inside the data directory. The quickest way to put it there is `quilltap plugins link`, which checks the plugin, links its folder into `plugins/dev` and, if Quilltap is running, reloads the plugins so it appears at once (see [Plugins from the Command Line](cli-plugins.md)). To do it by hand:

1. Put the plugin's folder (the one that holds its `manifest.json`) in `plugins/dev`, or put a symbolic link to it there. The name must start with `qtap-plugin-`. `plugins/dev` is the only plugin folder where Quilltap follows symbolic links.
2. Restart Quilltap.
3. Open the **Installed** view. The plugin is listed with the **Development** badge. Turn it on if it is off.

Quilltap never upgrades or removes a plugin in `plugins/dev`, and it has no **Uninstall** button. To remove it, run `quilltap plugins unlink` with the plugin's name, or delete its folder or link and restart. If you run Quilltap in Docker, a link to a folder outside the container does not work there; copy or mount the folder into `plugins/dev` instead.

To write your own plugin, start with `quilltap plugins create`, which writes a working example of each kind of plugin (see [Plugins from the Command Line](cli-plugins.md)). The plugin development guides in the Quilltap repository (`docs/developer`, starting with `PROVIDER_PLUGIN_DEVELOPMENT.md`, `TOOL_PLUGIN_DEVELOPMENT.md`, `SEARCH_PLUGIN_DEVELOPMENT.md` and `SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md`) go into more detail. The bundled plugins are built differently, as part of Quilltap itself.

## If something goes wrong

**A provider I expect is missing from the Providers card or the key form.** Its plugin may be off or missing. Open the **Installed** view and check that the provider's plugin is on. If a plugin was turned off earlier, the choice is saved and stays in force after a restart.

**Settings shows "N plugins need attention", or the Errors count is above 0.** A plugin is not working. In the **Installed** view, its card has a **Failed to load** badge (it is turned on, but its code did not load) or a **Not loaded** badge (Quilltap refused it when it looked for plugins), and the card says why. For **Failed to load**, try upgrading the plugin, or uninstall it and install it again; turning it off also clears the error. For **Not loaded**, most often it was built for an older version of Quilltap (see **Plugins built for older versions of Quilltap** above): check the **Upgrades** view for a rebuilt version, or uninstall it. Otherwise it may be a bad file or a missing dependency; try upgrading it, or uninstall it and reinstall, and check the Quilltap logs for the error.

**A plugin I put in `plugins/dev` does not appear.** Check that its folder or link name starts with `qtap-plugin-`, that the folder holds a `manifest.json`, and that a link points to a folder that still exists. Then restart Quilltap. `quilltap plugins validate` on the plugin's folder reports most of the reasons a plugin fails to load. If the plugin is listed but shows an error, the Quilltap logs say why it failed to load.

**A plugin's card says "Some of this plugin's files changed but cannot be reloaded while Quilltap is running."** You upgraded or rebuilt the plugin, and it has files of a kind that Quilltap can read only once each time it runs. The plugin still uses the old version of those files. Restart Quilltap to use the new version; the message then goes away. The same message can appear at the end of a load error. In that case the old files may be the cause, so restart Quilltap and try the upgrade again.

**I installed a plugin but nothing changed.** Restart Quilltap. Then check that the plugin is on and that you finished its setup, such as adding a key or opening its **Settings**.

**Install fails.** Check your internet connection and that the name starts with `qtap-plugin-`. The error message says what went wrong. If it says the plugin was built for an older Quilltap plugin contract, no published version works with this Quilltap yet; ask the plugin's author for a rebuilt version. Try again, or restart and retry. A failed install or upgrade leaves the version you had installed and in use.

**An install or upgrade says the download "does not match the registry's integrity value".** The file Quilltap received is not the one npm lists for that version. It may have been damaged on the way, or a proxy or mirror between you and npm served a different file. Nothing was installed, and any version you had stays in use. Try again later. If it keeps happening on the same network, check any proxy or package mirror you use.

**An install or upgrade says the registry gave no integrity value.** npm, or the package mirror you use, did not list a fingerprint for that version that Quilltap can check, so Quilltap refused it. Ask the plugin's author to publish the version again, or install a different version.

**A tool plugin I had switched on is off after an import.** The `.qtap` import changed that plugin's settings, so Quilltap switched it off for you to check them. Open its **Settings**, review them, and switch it on. See [Import & Export](system-import-export.md).

**An install or upgrade says the plugins could not be loaded to check the new version.** Quilltap could not read your on/off choices at that moment, or it could not read the folder of installed plugins, so it could not load the new version to check it. It put the previous version back (for a first install, it removed the new plugin). Wait a moment and try again; if it keeps happening, restart Quilltap and check the log.

**An upgrade says "Kept version" and an error.** The new version was downloaded but failed to load, so Quilltap put the previous version back. The plugin keeps working as before. Check the plugin's changelog or repository for a fix, or try again after a later release.

**I expected Quilltap to upgrade my plugins at startup.** It no longer does. Startup only checks for updates and shows a notice. Install them from the **Upgrades** view.

**A tool plugin is on but the model does not use it.** Tools are also controlled per chat and per project. See [Tools Usage](tools-usage.md).

**A plugin card says a tool was refused because the name belongs to a built-in Quilltap tool.** A tool plugin offered a tool with the same name as one of Quilltap's own tools (for example `search` or `rng`). Quilltap's tool always wins, so the plugin's tool is left out of every chat and can never be called. The plugin's other tools still work. The message appears once Quilltap has read the plugin's tools, for example when a chat sends a message or a chat's tool settings open. The MCP connector renames such tools itself (see above), so this message does not come from it. For any other plugin, ask its author for a version that uses a different name.

**The curl tool refuses a DELETE request.** A DELETE removes something on another service, which Quilltap cannot undo, so it counts as a destructive use. It is refused in an autonomous room that does not allow destructive tools, and in Storyteller mode unless the character's bid was Destroy. Other requests are not affected. See [Autonomous Rooms](autonomous-rooms.md).

**The curl tool blocks every request.** **Allowed URL Patterns** is empty. Add the sites you want to allow in the plugin's **Settings**.

**The curl tool says "Access to private/local addresses is blocked".** The address, or the address a site name points to, is private or local, such as a service on your own computer or home network. curl only reaches public addresses, whatever the patterns say. Use a public address for the service, or reach a local tool server through the MCP connector instead.

**An MCP server's tools do not appear.** Check that the server is running and that its address in the server list is correct. If you started the server after Quilltap, send another message: with **Auto-Reconnect** on, its tools appear after the next attempt, which can take up to 5 minutes if several attempts have already failed. To try at once, turn the MCP connector off and on again. A slow server's tools can also be missing from the first reply; see the next item.

**A plugin card says the plugin did not present its list of tools within 30 seconds.** Before each reply, Quilltap asks your tool plugins which tools they offer, and waits at most 30 seconds for all of them together. A plugin that has not answered by then is left out of that reply, and your other tools work as usual. The same limit applies when a chat's tool settings open and when a tool from a plugin is called. Pressing **Stop** ends the wait at once. The plugin keeps working on its list, and a list that arrives late is used for later replies, so a slow MCP server usually has its tools from the second or third reply on. The message goes away the next time the plugin answers in time. If it stays, every reply can take up to 30 seconds longer: check that the service behind the plugin is running, or turn the plugin off and on again. For an autonomous room this is written to the log and not shown on the card.

**A tool call says Quilltap could not tell which plugin the tool belongs to.** A plugin did not list its tools within 30 seconds, and the message names it. The tool was not run, so you can safely ask for it again.

**A tool call says the connection to an MCP server was lost.** The connection broke while the tool was running. The tool may or may not have finished, so Quilltap did not run it again. Check the result on the server's side before you ask the model to repeat it. The connector reconnects the next time it is used.

**A tool call says the tool did not answer within 5 minutes.** Quilltap waits up to five minutes for a tool from a plugin, then goes on without it. Pressing Stop ends the wait at once. In both cases the tool may still have finished its work, so check the result before you ask the model to run it again.

**An MCP server's tool has a different name in Quilltap.** The tool's name matched one of Quilltap's own tools or a tool on another of your servers, so the connector put the server's name in front of it. The model sees and calls the new name; the server still receives its own name.

**A new provider shows no models.** Add its API key first (see [API Keys](api-keys-settings.md)), then create a connection profile.

## In-Chat Settings Access

Characters with help tools enabled can read your system-level settings with the `help_settings` tool and `category: "system"`, which includes LLM logging and timezone settings. The `help_settings` tool with `category: "overview"` gives a broader summary. Ask something like "What are my system settings?"

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=plugins")`

## Related Pages

- [API Keys](api-keys-settings.md) — keys for providers and search plugins
- [Connection Profiles](connection-profiles.md) — profiles for provider plugins
- [Themes](themes.md) — themes are installed separately from plugins
- [Data Directory](data-directory.md) — where the `plugins/npm` and `plugins/dev` folders are
- [Plugins from the Command Line](cli-plugins.md) — list, check and upgrade plugins from a terminal; create, check and link a plugin of your own
- [Tools Usage](tools-usage.md) — turn tools on or off per chat
- [Tools Settings](tools-settings.md) — tool options, including web search and curl
- [Web Search Provider](web-search-provider.md) — choosing which search plugin web search uses
- [System Tools](system-tools.md) — the rest of the Data & Maintenance group
