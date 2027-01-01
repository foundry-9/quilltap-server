---
url: /settings?group=data-maintenance
---

# Using the Command Line in Scripts

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

The `quilltap` command-line tool can answer in JSON instead of text, and it ends every command with an exit status that says what happened. A script, or an AI agent working in a terminal, can use both to read Quilltap's data and to tell success from each kind of failure without reading the printed text. This page explains the JSON format, the exit statuses, the limits on long lists, how commands that change data ask for confirmation, the read-only mode for agents, and how to let an AI assistant app use these commands directly with `quilltap mcp`.

## Asking for JSON

Add `--json` anywhere on the line. Every command takes it except `quilltap start`, which runs the server, `quilltap db repl`, which is an interactive prompt, and `quilltap mcp`, which speaks its own protocol (see "Connecting an AI assistant with quilltap mcp" below); with those three it stops with exit status 2.

```text
quilltap chats ls --instance Sandbox --json
quilltap memories ls --character Lorian --instance Sandbox --json
```

With `--json`, the tool prints exactly one JSON object on standard output and nothing else, even when the command fails. Notes and progress messages still go to standard error; add `-q` (or `--quiet`) to turn those off as well.

A successful answer looks like this:

```json
{
  "ok": true,
  "command": "chats ls",
  "instance": { "name": "Sandbox", "source": "instance-flag" },
  "data": [
    { "id": "cf51…", "title": "Sunday Coffee", "chatType": "salon", "messageCount": 12, "lastMessageAt": "2026-12-06T05:09:12.000Z", "project": null, "participants": [{ "name": "Lorian", "controlledBy": "llm" }] }
  ],
  "page": { "limit": 50, "offset": 0, "returned": 1, "total": 1, "more": false, "next": null },
  "warnings": []
}
```

- `ok` is `true` when the command succeeded.
- `command` is the command that ran.
- `instance` names the instance the command read. `source` says how it was chosen: `instance-flag` (you used `--instance`), `data-dir-flag` (you used `--data-dir`; `name` is then empty), `environment` (the `QUILLTAP_DATA_DIR` variable), `registered-default` or `platform-default`. It is `null` for commands that do not read an instance, such as `quilltap instances list`.
- `data` is the answer. Its shape depends on the command. `quilltap commands --json` describes the shape of every command's `data`.
- `page` appears only on lists (see below).
- `warnings` lists anything you should know, each as `{ "code": …, "message": … }`. For example, `DEFAULT_INSTANCE` means you did not name an instance, so the tool used the default one.

A failure looks like this:

```json
{
  "ok": false,
  "command": "db messages",
  "instance": { "name": "Sandbox", "source": "instance-flag" },
  "error": {
    "code": "AMBIGUOUS",
    "message": "Multiple chats match. Use a UUID or a more specific name: …",
    "candidates": [
      { "id": "cf51…", "name": "Sunday Coffee" },
      { "id": "cf52…", "name": "Monday Coffee" }
    ]
  },
  "warnings": []
}
```

`error.code` names what went wrong (the table below lists the codes). `error.hint`, when present, suggests what to do. `error.candidates` lists the matches when a name was ambiguous. `error.details` holds anything else a script may need, such as the full report of a check that found problems.

For example, to print the titles of an instance's chats with the `jq` tool:

```text
quilltap chats ls --instance Sandbox --json | jq -r '.data[].title'
```

## Exit statuses

Every command ends with one of these exit statuses. In a shell script, read it from `$?`.

| Status | Meaning | Error codes |
|---|---|---|
| 0 | The command succeeded. | |
| 1 | Something failed unexpectedly: a database or server error. | `ERROR`, `SQL_ERROR`, `DB_OPEN_FAILED`, `SERVER_ERROR` |
| 2 | Nothing was changed, because the command line has a mistake (an unknown command or flag, a missing or bad value), an answer was needed and no question could be asked (`INPUT_REQUIRED`), a command that removes or overwrites data was run without `--write` (`WRITE_REQUIRED`), the run is read-only (`READ_ONLY`), the command is listed but not available yet (`NOT_AVAILABLE`), or the server refused the request as invalid. | `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, `BAD_VALUE`, `MISSING_ARGUMENT`, `MISSING_VALUE`, `UNEXPECTED_ARGUMENT`, `FLAG_POSITION`, `FLAG_CONFLICT`, `INPUT_REQUIRED`, `WRITE_REQUIRED`, `READ_ONLY`, `BAD_REQUEST`, `NOT_AVAILABLE` |
| 3 | What you named was not found. | `NOT_FOUND` |
| 4 | A name matched more than one thing. The matches are listed. | `AMBIGUOUS` |
| 5 | The instance is in use: a running server holds its lock. | `LOCKED` |
| 6 | The command needs the running Quilltap server and none was found, it did not answer, another instance's server answered, or the server is locked and waiting for its passphrase. | `SERVER_NOT_RUNNING`, `SERVER_UNREACHABLE`, `WRONG_INSTANCE`, `SERVER_LOCKED` |
| 7 | A conflict: the destination already exists, a sync left a conflict unresolved, or a newer version of Quilltap has opened the instance, so this older tool does not write to it. | `DEST_EXISTS`, `SYNC_CONFLICT`, `CONFLICT`, `VERSION_TOO_OLD` |
| 8 | A check found problems: `db integrity`, `memories validate`, `themes validate`, or a failed `doctor` check. The report is printed, and in JSON it is in `error.details`. | `PROBLEMS_FOUND` |

When you run `quilltap start` (or plain `quilltap`) and the server stops with an error status of its own, `quilltap` ends with the server's own status.

## Long lists

These commands are lists: `chats ls`, `db find`, `db logs`, `db memories`, `characters status`, `stores find`, `memories ls`, `memories find` and `memories grep`. Each shows at most 50 rows unless you say otherwise:

| Option | What it does |
|---|---|
| `--limit N` | Show at most N rows. `--limit 0` shows none but still counts them (`more` is then `false`). |
| `--offset N` | Skip the first N rows. Use it to get the next page. |
| `--all` | Show every row. |

In JSON, `page` tells you where you are: `limit`, `offset`, `returned` (rows in this answer), `total` (all matching rows, or `null` when counting them would take a second full search), `more` (`true` when more rows exist) and `next`, which gives the `offset` for the next page. In text output, a line on standard error says when more rows exist.

## Long text and binary data

In the JSON of a list, any text longer than 2,000 characters is cut to 2,000 and ends with a note such as `… [+512 chars]`. A `TRUNCATED_TEXT` warning says how many were cut. In text tables, each cell is cut at 120 characters. Add `--full` to see everything. A single record, such as `db message` or `memories show`, is never cut.

Binary data, such as a memory's embedding (the list of numbers used for meaning-based search) or an image, appears as its size: `{ "blob": { "bytes": 5287 } }` in JSON and `<blob 5287 bytes>` in a table. Add `--blobs base64` or `--blobs hex` to get the bytes themselves.

## Commands that change data: --write, --dry-run and Apply?

Every command is one of three kinds, and its help (`quilltap help <command>`) says which:

- **read** commands change nothing and write no file.
- **write** commands change data through the running server, or write a file (an export, a backup, a `.qtap` file).
- **destructive** commands remove or overwrite stored data, rewrite a database file, or force the instance lock open. These are `db sql` with a statement that changes data, `db repl --write`, `db optimize`, `maintenance run`, `lock override`, `instances restore-key`, `stores delete`, `stores rmdir`, and `stores write` or `stores copy` with `--force`.

A destructive command needs `--write` (or its short forms `-y` and `--yes`). So do `memories keystone`, `memories validate --repair`, `characters archive`, `characters rehydrate` and `maintenance relink-from-backup`. Without `--write`, such a command first works out what it would do and prints that preview. Then:

- In a terminal (standard input and output are both a terminal, and you did not add `--json` or `--no-input`), it asks `Apply? [y/N]`. Type `y` to go ahead. Any other answer changes nothing and exits with status 2.
- Anywhere else, such as a script or an agent, it does not ask. It changes nothing and exits with status 2 and the code `WRITE_REQUIRED`. With `--json`, the preview is in `error.details`. A command that was asked to change something and did not never exits 0, so a script that checks only the status cannot mistake it for success.
- With `--dry-run`, it prints the same preview and exits with status 0. Nothing is changed. With `--json`, the preview is `data`, with `"dryRun": true`.

`db sql` previews a statement that changes data by running it inside a transaction that is then undone, and reports how many rows it would change. It also reports the rows that would be added to or removed from other tables as a result. With `--json`, these are in `otherRows`, a list of tables with a number for each (negative for rows removed), and `otherRowsMayChangeIn` names tables whose rows might change in a way that is not counted, such as an edit. Both cover only what the database itself does. Things that Quilltap cleans up in its own code, such as the messages of a deleted chat, are not removed by SQL and not listed. A statement that uses `random()` can count different rows in the preview than it changes for real. A statement that cannot run inside a transaction, such as `VACUUM`, is not tried; the preview says so. One case is not counted: a row that `INSERT OR REPLACE` or `UPDATE OR REPLACE` pushes out of the same table.

`--write` together with `--dry-run` is a mistake and exits with status 2.

### When a newer Quilltap has opened the instance

A newer version of Quilltap may have changed how the instance stores its data. An older command-line tool does not know about those changes, so it does not write to the database files: `db sql` with a statement that changes data (and its preview), `db repl --write`, `db optimize --write` and `maintenance run --write` stop with status 7 and the code `VERSION_TOO_OLD`. Nothing is changed. The message names both versions.

Run the command again with the version it names, for example `npx quilltap@5.1.0 db optimize --write`. A development version (one with `-dev` in its number) may not be on npm; use the command in its own checkout then. There is no way to skip the check. Commands that only read still work, and so do `db backup` and `instances restore-key`.

The tool finds the newest version in the main database. If that file is there but cannot be read, these commands stop with status 1 and the code `DB_OPEN_FAILED`.

## Read-only mode

Add `--read-only` anywhere on the line, or set the environment variable `QUILLTAP_READONLY=1`, to make sure nothing on disk changes. Every write and destructive command is then refused before it starts, with exit status 2 and the code `READ_ONLY`, even with `--write`. That includes commands that only write a file: `db backup`, `stores export`, `characters export` and the theme commands. Read commands run as usual, and `db sql` still runs a statement that only reads. This is the setting to give an AI agent that should look but not touch.

## Scripts and questions: --no-input

Some commands ask questions: a passphrase, `Apply? [y/N]`, or the questions of `quilltap instances add`. With `--no-input`, and always when standard input is not a terminal (for example when the command runs in a script or is piped into), the tool asks nothing. A question that needs an answer stops the command with exit status 2 and the code `INPUT_REQUIRED`, and the message says what to pass instead (for a passphrase: `--passphrase-file <path>` or the `QUILLTAP_DB_PASSPHRASE` variable). `quilltap instances add` and `quilltap instances restore-key --write` in a script need `--passphrase-file <path>` or `--no-passphrase`; neither ever assumes no passphrase. `quilltap db repl`, the interactive SQL prompt, is refused in that case; use `quilltap db sql "<SQL>"` for one statement.

## Giving a passphrase

If an instance's database has a passphrase, give it to a script in one of two ways:

- `--passphrase-file <path>`: the tool reads the passphrase from that file. Everything in the file is the passphrase, except one line break at the end, which is dropped. Spaces are kept. Make the file readable only by you (for example `chmod 600 <path>`). If the file cannot be read, or holds nothing, the command stops with exit status 2.
- The `QUILLTAP_DB_PASSPHRASE` environment variable.

If you give neither, the tool uses the passphrase saved for a registered instance, and otherwise asks for it (or stops with `INPUT_REQUIRED` in a script).

`--passphrase <pass>`, which takes the passphrase itself on the command line, still works, but it is no longer listed in the help. Other people using the same computer can see a command line while it runs, and your shell keeps it in its history file. Each time you use it, the tool prints a warning on standard error (with `--json`, a `PASSPHRASE_ON_COMMAND_LINE` warning instead; with `--quiet`, nothing). The warning never shows the passphrase. Giving both `--passphrase` and `--passphrase-file` stops the command with exit status 2.

## Old command names

Version 4.17 renamed some commands. The old names kept working through version 4.19, each with a one-line note naming the new command. Since version 4.20.0 they no longer work: an old name stops with exit status 2 and an "Unknown command", "Unknown flag" or "Invalid value" message, and nothing is run. Change your scripts to the new names:

| Old | New |
|---|---|
| `db "<SQL>"`, `db --write "<SQL>"` | `db sql "<SQL>"`, `db sql "<SQL>" --write` |
| `db --tables`, `db --count <table>`, `db --repl` | `db tables`, `db count <table>`, `db repl` |
| `--llm-logs`, `--mount-points` | `--database logs`, `--database mounts` |
| `db --lock-status`, `db --lock-clean`, `db --lock-override` | `lock status`, `lock clean`, `lock override --write` |
| `db characters …` | `characters …` |
| `sync <store> <folder>` | `stores sync <store> <folder>` |
| `memory-diff`, `recall-replay`, `anchor-probe` | `dev memory-diff`, `dev recall-replay`, `dev anchor-probe` |
| `migrations run --dry-run` | `migrations pending` |
| `docs docker-mounts --format json` | `stores docker-mounts --json` |

`docs` is another name for `stores` and keeps working. A word after `db` that is not one of its commands stops with exit status 2 and, when one is close, suggests the nearest command. A SQL statement always goes after `db sql`. `quilltap migrations run`, with or without `--dry-run`, stops with exit status 2 and points you at `migrations pending`.

## Colour

The tool uses colour only when it writes to a terminal. Output that is piped, redirected or in JSON has no colour. Set the `NO_COLOR` environment variable, or add `--no-color`, to turn colour off on a terminal too.

## If something goes wrong

**The JSON will not parse.** Make sure you read only standard output. Notes and progress go to standard error; redirect it (`2>/dev/null`) or add `--quiet`.

**A script stopped at status 2.** Nothing was changed. Look at `error.code`: `WRITE_REQUIRED` means the command needs `--write` (its preview is in `error.details`); `READ_ONLY` means `--read-only` or `QUILLTAP_READONLY` is on; `INPUT_REQUIRED` means it needed an answer it could not ask for. Otherwise the command line has a mistake. Run the same command without `--json` to read the message, or look at `error.message` and `error.hint`.

**A script that worked before 4.20.0 now stops with "Unknown command" or "Unknown flag".** It uses a command name from before version 4.17. See the table in the **Old command names** section above and change the script to the new name.

**`DEFAULT_INSTANCE` appears in the warnings.** You did not name an instance, so the tool used the default. Add `--instance <name>` to be sure which one it reads.

**`IDENTITY_UNCHECKED` or `NO_SERVER` appears in the warnings.** `IDENTITY_UNCHECKED` means the server answered but could not say which instance it holds, so the command went ahead without that check. `NO_SERVER` means a command that can do without the server (such as `memories status`) found none and reported what it could. [Checking an Instance from the Command Line](cli-status.md) explains both.

**`logs -f --json` does not print one object.** Following a log never ends, so it prints one JSON object per line instead, one for each log line.

## Connecting an AI assistant with quilltap mcp

`quilltap mcp` lets an AI assistant app read one Quilltap instance by itself. MCP (Model Context Protocol) is a standard way for an assistant app, such as a desktop chat app or a coding assistant, to call tools on your computer. A tool here is one `quilltap` command the assistant can run, such as searching your chats or showing a character. You do not run `quilltap mcp` in a terminal yourself: you add it to the assistant app's MCP settings, and the app starts it when it needs it and stops it when it is done.

You must name the instance with `--instance <name>` or `--data-dir <path>`. Without one, `quilltap mcp` does not start (exit status 2); it never uses the default instance, so the assistant can only ever reach the instance you chose.

Most assistant apps take a JSON block like this one. The name `quilltap-sandbox` is only the label the app shows:

```json
{
  "mcpServers": {
    "quilltap-sandbox": {
      "command": "quilltap",
      "args": ["mcp", "--instance", "Sandbox"]
    }
  }
}
```

If `quilltap` is not installed globally, use `"command": "npx"` and `"args": ["-y", "quilltap", "mcp", "--instance", "Sandbox"]`. Check your assistant app's own documentation for where this block goes.

`quilltap mcp` never asks a question. If the instance has a passphrase, add `"--passphrase-file", "<path>"` to `args`, naming a file that holds the passphrase and that only you can read. You can instead set `QUILLTAP_DB_PASSPHRASE` in the block's `"env"`, but then the passphrase is stored in the app's settings file as plain text. Without it, `quilltap mcp` stops at once with exit status 2 and the code `INPUT_REQUIRED`.

## What the assistant can do over MCP

By default the assistant can only read. Each read command becomes a tool named after the command, with an underscore for each space or hyphen: `quilltap chats grep` is the tool `chats_grep`, `quilltap characters show` is `characters_show`, and `quilltap stores docker-mounts` is `stores_docker_mounts`. The tool's options are the command's own arguments and options, named as on the command line without the dashes (`phrase`, `by-chat`, `limit`). An option that takes a number, such as `limit` or `top`, must be sent as a number, not as text. The instance, `--json` and the other options that apply to every command are set by `quilltap mcp` and cannot be changed by the assistant.

Every tool answers with the same JSON object that `--json` prints, described under "Asking for JSON" above, so the assistant sees `ok`, `data`, `page` and `warnings`, or `ok: false` and an `error` with its code. Lists stop at 50 rows unless the assistant passes `limit`, `offset` or `all`.

The tools work only on the instance you named. A tool never takes a file or folder path on your computer (to read from or to write to), never changes the instance registry, themes or plugins, and never fetches anything from the internet. So some commands are never offered, even with `--allow-writes`:

- every destructive command (`stores delete`, `stores rmdir`, `db optimize`, `maintenance run`, `lock override`, `instances restore-key`, and any `--force` that overwrites);
- every `instances` and `plugins` command, `themes validate` and every command that changes themes, `stores sync`, `stores export`, `characters export`, `db backup` and `memories maintain`;
- `db sql` and `db repl`, `logs` (it can follow a log forever), and `start`, `mcp`, `help`, `commands`, `completion`, and the `dev` and `lock` commands.

`chats_export` is offered without `out`: the transcript comes back in the answer instead of going to a file. `status` reports the instance the assistant is working on. Some tools, such as a meaning-based search, ask the running Quilltap server to do work that may call the instance's embedding or LLM provider (semantic search, `stores embed` and `stores reindex`).

A command that needs the running Quilltap server, such as a meaning-based search, finds the server each time it is called, the same way the command line does. If the server stops, those tools answer with the error code `SERVER_NOT_RUNNING` until it starts again; the tools that do not need it keep working.

## Letting the assistant change data: --allow-writes

Add `"--allow-writes"` to `args` to also offer the commands that change the instance's own data, through its stores, memories and characters, and nothing else. These are `characters_archive`, `characters_rehydrate`, `stores_scan`, `stores_reindex`, `stores_embed`, `stores_write`, `stores_mkdir`, `stores_move`, `stores_copy`, `stores_link`, `stores_mvdir` and `memories_keystone`. `stores_embed` and `stores_reindex` ask the running Quilltap server to create embeddings, which calls the instance's embedding provider and may cost money. `stores_write` takes the file's text as `content`, not a file on your computer. Destructive commands are still never offered, and an option that would make a command destructive, such as `force` on `stores_write`, is not offered either.

Commands that need `--write` on the command line need `write: true` from the assistant. Without it the tool changes nothing and fails with `WRITE_REQUIRED`, with the preview in `error.details`; with `dry-run: true` the preview is the answer. These are `memories_keystone`, `memories_validate` with `repair`, `characters_archive` and `characters_rehydrate`.

Only use `--allow-writes` with an assistant you trust to make changes. `--allow-writes` together with `--read-only` or `QUILLTAP_READONLY=1` does not start.

## If the MCP connection does not work

**The assistant app says the server failed to start.** Run the same command in a terminal, for example `quilltap mcp --instance Sandbox`, and read the message on standard error. The usual causes are a missing `--instance`, an instance name that is not registered (see [Instance Registry](cli-instances.md)), or a missing passphrase. Press Ctrl-D to stop it.

**The app cannot find `quilltap`.** Assistant apps often start programs without your shell's `PATH`. Give the full path to `quilltap` as `"command"`, or use `npx` as shown above.

**A tool answers `UNKNOWN_FLAG`.** The assistant passed an option the tool does not take. Options that name a file or folder on your computer, such as `out` on `chats_export`, are never offered, and without `--allow-writes` options that would change data, such as `repair` on `memories_validate`, are not offered either.

**A tool answers `SERVER_NOT_RUNNING`.** That command needs the running Quilltap server for this instance. Start it, then ask again.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Checking an Instance from the Command Line](cli-status.md) — `status`, `doctor`, `lock`, and how the server is found
- [Instance Registry](cli-instances.md) — name the instances `--instance` refers to
- [Memories from the Command Line](cli-memories.md) — read and check memories
- [Document Stores from the Command Line](cli-docs.md) — read and change document stores
- [Reading Logs from the Command Line](cli-logs.md) — print or follow the log files
- [Reading Chats, Characters and Settings from the Command Line](cli-reading-data.md) — chats, characters, settings, jobs and profiles
