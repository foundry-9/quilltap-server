---
url: /settings?group=data-maintenance
---

# System Tools

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

The **Data & Maintenance** group in Settings holds the tools for looking after your Quilltap instance: backing it up, moving data in and out, watching background work, reading logs, and producing a system report. This page is a map of what is there and where to find the related tools that live elsewhere.

## Open the group

1. Choose **Settings** on the rail.
2. Choose **Data & Maintenance** in the list of groups.

Each tool is a card in this group. Cards open and close; open the one you want.

## The cards in this group

### Plugins

Install, enable and remove plugins, which add providers, themes and other features. See [Plugins](plugins.md).

### Backup & Restore

Create a full backup of your data, list the backups you have, and restore from one. Backups include characters, chats, memories, files and settings. Make one before a big change, before an upgrade, or before you try something experimental. See [Backup & Restore](system-backup-restore.md).

### Import / Export

Export characters, chats, memories and templates to a file, and import them again. Use it to move data between instances, share a character, or keep a copy of part of your data. Import can also read SillyTavern files. See [Import & Export Data](system-import-export.md).

### LLM Logging

Settings for recording the requests Quilltap sends to model providers: whether logging is on, whether to keep full message text, and how many days to keep logs. Logging is on by default and keeps logs for 30 days. See [LLM Logs](system-llm-logs.md).

### LLM Logs

A viewer for those records: each call to a provider, with its token counts, estimated cost and status. Use it to find out why a model gave a strange answer, where your tokens are going, or what a provider returned when something failed. See [LLM Logs](system-llm-logs.md).

### Tasks Queue

Shows the background work (memory extraction, titles, summaries, indexing, image generation) that is running or waiting, and lets you pause or delete tasks and set how many run at once. See [Managing Tasks](system-tasks-queue.md).

### The Almanack (System Report)

Compiles a Markdown report of your whole instance: version, platform, databases, plugins, providers, settings and usage. It is the right thing to attach to a bug report. See [The Almanack](the-almanack.md).

## Related tools in other groups

Some maintenance tools are not in this group:

- **Maintenance** card, in the **Context & Memory** group. It folds duplicate memories, consolidates related ones, and keeps each character within its memory limit. Choose **Run maintenance…**, pick a character or every character, tick the steps, and use **Dry run** to see what would change before you choose **Run for real**. See [Memory Maintenance](memory-maintenance.md).
- **Data Retention** card, in the **Context & Memory** group. It sets how long a quiet chat keeps its regenerable working data. See [Data Retention](data-retention.md).
- **Delete All Data**, in the **Security** group. It permanently erases everything in the instance. See [Deleting Your Data](system-delete-data.md).
- **Data Directory**, on the **Profile** page. It shows where Quilltap keeps your files on disk. See [Data Directory](data-directory.md).
- **Encryption Passphrase** and **Auto-Lock**, in the **Security** group. See [Database Protection](database-protection.md).

## Routine care

1. **Back up regularly.** Weekly is a reasonable habit, and always before a major change. Keep a copy somewhere other than the machine Quilltap runs on. Now and then, test that a backup restores.
2. **Before a big change** (an upgrade, a large import, switching embedding providers), create a backup, check that the **Tasks Queue** shows nothing important still running, and compile an **Almanack** so you have a record of your setup.
3. **Watch for failures.** If a background task fails, a chip appears on the Settings page and takes you to the **Tasks Queue**. Failed tasks usually point to a model provider problem; the **LLM Logs** show the details.

## Common questions

**Where is Delete All Data?**
In the **Security** group, not here. It is kept apart on purpose.

**Where do I find Memory Maintenance?**
In the **Context & Memory** group, as the **Maintenance** card.

**Is there an account to delete?**
No. Quilltap has one user per instance and no login. Delete All Data erases the instance's data.

**Why is my database file not smaller after I delete things?**
Deleting frees space inside the database file but does not shrink the file. See [Data Retention](data-retention.md) for how to compact it.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Backup & Restore](system-backup-restore.md) — creating and restoring backups
- [Import & Export Data](system-import-export.md) — moving data in and out of Quilltap
- [Managing Tasks](system-tasks-queue.md) — background task management
- [The Almanack](the-almanack.md) — the full system report
- [LLM Logs](system-llm-logs.md) — AI interaction logging and troubleshooting
- [Deleting Your Data](system-delete-data.md) — erasing the instance
- [Settings](settings.md) — overview of every Settings group
