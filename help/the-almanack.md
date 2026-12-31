---
url: /settings?section=capabilities-report
---

# The Almanack

> **[Open this page in Quilltap](/settings?section=capabilities-report)**

The Almanack is Quilltap's system report. With one button it compiles a Markdown file that describes your instance: the machine it runs on, what is installed and configured, how much data you have, and how your models have been used. It was formerly called the Capabilities Report.

Use it to attach to a bug report, to check your setup at a glance, or to compare your instance before and after a change. It contains counts, settings and names, but never the text of your chats, memories or documents.

## Compile an Almanack

1. Choose **Settings** on the rail.
2. Open the **Data & Maintenance** group.
3. Open the card titled **The Almanack (System Report)**.
4. Choose **Compile the Almanack**.
5. Watch the progress bar. It names the phase under way. A typical run takes about half a minute, and longer on a large instance.
6. When it finishes, a viewer opens with the new report, and the report is added to **Previous Editions** with its date and size.

The compilation runs in seven phases:

1. **Taking the measure of the premises**: the machine, the databases and the backups.
2. **Cataloguing the machinery**: plugins, providers, models, API keys and themes.
3. **Auditing the ledgers**: the main database's contents and settings.
4. **Touring the Scriptorium**: the document stores, where most of your data lives, and the content problems listed under "Matters wanting attention".
5. **Assembling the dramatis personae**: characters, projects and groups.
6. **Reading the wire records**: the LLM logs.
7. **Binding the volume**: formatting and saving the report.

You can close the card or leave the Settings page while it runs. Come back and the bar picks up where it is. If the report finished while the card was closed, the next time you open the card the viewer shows it.

## What is in a report

### The premises

The Quilltap version, Node version, operating system and architecture, memory, how Quilltap is running (Docker, the desktop app, or plain Node), uptime, time zone and data directory.

It also describes the Quilltap server itself:

- **Listening On**: the address and port the server answers on, and whether only this machine can reach it or other machines on your network can. Quilltap has no login, so this line tells you who can open your instance. See [Reaching Quilltap from Another Machine](network-access.md).
- **Background Job Process**: Quilltap runs background work (memory extraction, embeddings, generated pictures) in a second process. This line says whether it is running and how many jobs it has in hand. If it says the process stopped after repeated crashes, restart Quilltap.
- **Open Browser Connections**: how many browser tabs are connected for live updates right now.
- **SQLite Library**: the version of the database engine.
- **Longest Pause of the Server**: the longest time that one piece of work kept the server from doing anything else, when it was, and what was at work. The count begins when Quilltap's background services start, near the end of starting up, so earlier work, such as the data migrations after an upgrade, is not included. During such a pause every page, reply and button waits. A pause of a fraction of a second now and then is normal. If the line shows several seconds, include it when you report that Quilltap is slow. The names in it are Quilltap's own names for its work, such as `GET /api/v1/characters`, and never contain anything you wrote. Pauses of about a third of a second or more are also in the log. If the line goes on to say that Quilltap **stood still**, it was waiting and not working for that long, under a minute. A disk that was slow to answer looks like this, and so does a computer that slept or a Docker container that was paused, so it is a fault only if the computer was awake and Quilltap was running at the time. A longer wait of this kind, such as a night's sleep, is only in the log.

The section then lists the three databases and their sizes: the main database, the LLM logs database, and the mount index, which holds character content, wardrobe, photographs, mail and every document. For each it says whether the database is protected by a passphrase, the state of its physical backups, and how many data migrations the installation has applied.

### The machinery

Every installed plugin, enabled or not, and what each can do. If Quilltap found a plugin and refused it, the plugin is listed under **Refused Plugins** with the reason, for example that it was built for an older version of the plugin interface. These are the plugins the Plugins settings card shows with a **Not loaded** badge (see [Plugins](plugins.md)). A plugin that is turned on but whose code did not load (a **Failed to load** badge in Settings) appears among the enabled plugins and again under **Plugins That Failed to Load**, with the reason. Then the LLM providers and their capabilities, the models each offers, and how recently the model list was refreshed. A model list that has not changed in months can mean the provider's model lookup is silently broken. API keys are counted per provider, with never-used keys called out. Keys themselves are never printed. The section also covers your background-work settings (cheap LLM, image prompt LLM, embedding provider), image and embedding providers, the web search plugins (which are ready to use, and which one a search would run on), MCP servers by name only, and themes, including how many icon overrides each theme has and how many of those point at an icon that does not exist.

### The ledgers

A count of what is in the main database (characters, chats, memories, tags, projects, groups, profiles and templates), and a breakdown of it:

- Chats by kind (Salon, help, autonomous, Brahma, Calliope), by Concierge mode (Moderated, Unmoderated, Locked) and by turn order (including Storyteller mode), with a histogram of cast sizes. It also counts paused chats, chats in a project, chats started from a scenario, chats in Document Mode, chats with an outfit or Inventory objects equipped, chats with tools switched off, and chats with chat state or a story clock.
- Salon records: Storyteller rounds, Informs, annotations, outfit history, how often wardrobe items have been worn, and avatar and disguise changes.
- Running histories and scene closes: how many histories you keep and how many are swept daily, when the last sweep ran, how many entries were filed and how many still wait for your review, how many standing-fact proposals wait for review, and how many scenes were filed or dismissed. Only counts are printed, never the text of an entry. See [Running Histories](histories.md) and [Closing a Scene](scene-closing.md).
- Autonomous rooms by run state, how many are scheduled and how many are overdue, and which budgets are set.
- The Commonplace Book (character memory) by kind, source and context, and how many memories have an event time, extracted entities or an embedding. It also counts memories folded into a digest (the cold tier), the digests themselves, and keystones.
- Characters: vault-linked or not (a vault is the document store Quilltap keeps for a character), archived, non-player characters, characters you play (some apps call these personas), and which characters may answer Carina questions.
- Every feature setting and its current value, including how background work picks its model, the composer options and the defaults for autonomous rooms. If the settings cannot be read, the section says so and lists none.
- Instance settings, including the stale-chat retention window and how many chats the next maintenance sweep would touch, or that they could not be counted (see [Data Retention](data-retention.md)), the memory consolidation and maintenance settings, the running history settings, how many calls a chat and the character generators make at once, the search provider chosen for the whole instance, how long the Log keeps its lines, and how many taboo phrases you have set. The phrases themselves are not printed. A setting that cannot be read, or whose saved value is damaged, is marked "could not be read".
- Background jobs by status and type, with failures and their latest errors.
- The embedding pipeline: what is indexed, what failed, and whether the stored vectors match the width the current embedding profile expects. A mismatch is flagged because recall against mismatched vectors is wrong.
- Terminal sessions (Ariel).
- Stored files: the files Quilltap has stored for you (uploads, generated pictures, imports and saved reports), with how many there are, their total size, the largest top-level folders in each store, and generated pictures by the model that drew them. Documents written in the stores are counted under The Scriptorium instead.

### The Scriptorium

The document stores: how many there are by kind, which are stuck mid-scan or mid-conversion, and the three global stores. If a database-backed store has a file and a folder with the same path, or files inside another file's path, each of those files is listed with its store. Earlier versions allowed this, and such a store cannot be moved out to a folder until the file is renamed (see [The Scriptorium: Document Stores](mount-points.md)). Then contents: documents, links, binary files by type (usually the largest consumer of disk), and search chunks with their token totals. It also covers duplicate-file savings, per-document policy counts, character vault health (a vault missing its keystone file is a hard failure for that character), wardrobe items by tier, Inventory objects, Atlas entries and disguises by tier, Pascal's Workbench tools including definitions that failed to parse, the Post Office, photo albums, and scenarios. A short list counts what else the stores hold: character system prompts and subprompts, conversation summaries, group Knowledge files and theme drafts.

### Matters wanting attention

A list of content problems that Quilltap works around quietly instead of stopping on. Each one only adds a warning to the log on every startup or rescan, so you would not otherwise see it. Each entry names the store, the file or item, what is wrong and how to fix it. The section checks for:

- **A `state.json` that is not valid JSON** in a project store, a group store or the Quilltap General store. A common cause is JSON5-style writing, such as a key without double quotes or a trailing comma. Quilltap reads that store's state as empty until you fix the file. The entry includes the parser's error message.
- **A `state.json` that is valid JSON but not an object**, such as a list. Quilltap also reads this as empty state. Put the values inside `{ }` under named keys.
- **Two wardrobe items in one store whose titles produce the same slug** (the short name other items and tools use to refer to an item, such as `blue-coat`). The later item can be reached only by its id. Rename one of the two.
- **Two files in a `Wardrobe` folder that claim the same item id**, usually a copy made in the Scriptorium. Quilltap skips the copy. Delete it, or remove the `id` line from its frontmatter so it gets an id of its own.
- **A Markdown file in a `Wardrobe` folder with no valid `types` list** in its frontmatter (the block of settings between `---` lines at the top of the file). Quilltap does not read it as a wardrobe item. If it is an item, add a `types` list; if it is a note, move it out of the `Wardrobe` folder.
- **A character whose Core packet is over its soft budget.** The Core packet is the set of `Core/` documents offered back to the character during a chat (see [Core Whisper](core-whisper.md)). Its size is measured in tokens, small pieces of text of roughly three-quarters of a word. An oversized packet is still offered in full. Trim or merge the `Core/` files, or raise the **Soft Packet Budget** setting. The entry shows the estimated size and the budget.

If nothing is found, the section says so. If one check cannot finish, the others still run, and the section lists the check that failed so you know the list may be incomplete. The check only reads your stores. It never changes or fixes a file; you make each fix yourself.

### Dramatis personae

The ten busiest characters, with their chats, memories and vault sizes. Then every project with its linked stores, chats, files and documents, and every group with its members by name, its linked stores, and whether its own store was ever created.

### The wire records

Drawn from the LLM logs: requests by type with token totals and measured latency, per-profile usage over its lifetime and within the log retention window, and prompt-cache hit and miss figures by provider and profile. It also counts the lines in the Log, which is kept in the same database.

This section is only as rich as your logging settings. If the numbers look thin, the log retention window is probably short or logging is off. Open the **LLM Logging** card in the same Settings group, turn logging on and lengthen the retention window. The report prints your current setting at the top of the section, or says that it could not be read. See [LLM Logs](system-llm-logs.md).

The report also notes two caveats beside the figures. Average latency always shows how many requests it averages, because many older log rows carry no timing. If your database predates per-row profile tracking, usage is grouped by provider and model, which cannot tell apart two profiles that share a pair.

If the LLM logs database is damaged and cannot be read, the section says so and gives none of these figures, because zeros would look as if nothing had been logged. The lifetime usage of each connection profile is still shown, because it is kept in the main database.

Sometimes the database opens but one of its queries fails, for example because a single stored row is damaged. The report then says "could not be read" in place of the figures or the table that needed that query, and still gives the rest. A figure marked that way is unknown, not zero. The logs in your data directory's `logs` folder give the reason, which is worth including if you report the problem.

## View, download and delete reports

The **Previous Editions** list shows each report's file name (`almanack-` and the time it was compiled, ending in `.md`), the date and the size. The list scrolls.

- **View Report** (eye icon) opens the report in a formatted viewer.
- **Download Report** (download icon) saves the Markdown file to your computer.
- **Delete Report** (trash icon) removes it after you confirm.

Each report is a snapshot. Delete old ones freely, because a new one takes about half a minute.

## Use it for troubleshooting

When something goes wrong, compile a fresh edition right away, so it captures the state at the time of the problem, and attach it to your report. It gives a developer your version, platform, settings, database health and recent job failures without a long exchange of questions.

To see what a change did, compile one before and one after, and compare the two files.

## Privacy: what is and is not included

The Almanack is built to be safe to share, but read it first. It includes counts and names, never contents.

**Not included:**

- API keys and authentication tokens
- MCP server URLs and credentials
- Your database passphrase
- Your email address
- Message, document, memory and letter contents
- The text of history entries, standing facts and scene-close records (only how many there are)
- Photograph file names, captions and titles
- Taboo phrases (only how many there are)
- The names and contents of Inventory objects, Atlas entries and disguises (only how many there are)
- Connection profile base URLs

**Included:**

- Version, platform and configuration
- The address and port the server listens on
- The names of refused plugins and the reason each was refused, which can include a folder path on your computer
- The names of plugins that failed to load and the reason, with folder paths taken out
- Database sizes, backup status and migration state
- Provider settings and capabilities
- Every feature setting and its value
- Usage totals, sizes and latencies
- Theme information
- **Names you have written:** character names (in the busiest-characters table and in group membership), project names, group names, document store names, top-level folder names in your stores, connection and image profile names, and MCP server display names
- **In "Matters wanting attention" only:** the path of each problem file, the titles and ids of wardrobe items with a problem, the names of characters whose Core packet is over budget, and the parser's error message for a broken `state.json` (which can quote a few characters of the file)

If a character, project or profile has a name you would not want public, check the report before you post it.

## If something goes wrong

**Compilation failed.**
Check that you have free disk space, wait a moment and try again. If it keeps failing, look in the logs (the `logs` folder in your data directory; see [Data Directory](data-directory.md)).

**A section is thin or says it is unavailable.**
Sections for features you have not set up are naturally short. The wire records are limited by your LLM logging settings, as described above. If the Scriptorium section says it could not be reached, the mount index database could not be opened. That is a real problem worth reporting, since most of your data lives there. If the wire records section says the LLM logs database could not be read, that file is damaged or would not open. Your chats, characters and memories are in other files and are not affected. See [Database Protection](database-protection.md) for how to restore the logs file from a backup or let Quilltap make a new one.

**Compile the Almanack is greyed out.**
A report is already being compiled. Wait for the bar to finish.

**Listening On says "reachable from the network" and you did not expect it.**
Quilltap was started with `QUILLTAP_HOST` (or `HOSTNAME`) set to an address other than this machine's own. The line names which setting chose the address. Anyone who can reach that address can use your instance. See [Reaching Quilltap from Another Machine](network-access.md) to change it.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=capabilities-report")`

## Related Pages

- [System Tools](system-tools.md) — overview of the Data & Maintenance group
- [LLM Logs](system-llm-logs.md) — the logs the wire records section reads
- [Connection Profiles](connection-profiles.md) — configuring providers
- [Plugins](plugins.md) — installing and managing plugins
- [Reaching Quilltap from Another Machine](network-access.md) — the address the server listens on
- [Running Histories](histories.md) — the histories the ledgers count
- [Capabilities Report](system-capabilities-report.md) — the old name for this page
