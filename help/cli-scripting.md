---
url: /settings?group=data-maintenance
---

# Using the Command Line in Scripts

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

The `quilltap` command-line tool can answer in JSON instead of text, and it ends every command with an exit status that says what happened. A script, or an AI agent working in a terminal, can use both to read Quilltap's data and to tell success from each kind of failure without reading the printed text. This page explains the JSON format, the exit statuses and the limits on long lists.

## Asking for JSON

Add `--json` anywhere on the line. Every command takes it except `quilltap start`, which runs the server, and `quilltap db --repl`, which is an interactive prompt; with those two it stops with exit status 2.

```text
quilltap db chats --instance Sandbox --json
quilltap memories ls --character Lorian --instance Sandbox --json
```

With `--json`, the tool prints exactly one JSON object on standard output and nothing else, even when the command fails. Notes and progress messages still go to standard error; add `-q` (or `--quiet`) to turn those off as well.

A successful answer looks like this:

```json
{
  "ok": true,
  "command": "db chats",
  "instance": { "name": "Sandbox", "source": "instance-flag" },
  "data": [
    { "id": "cf51…", "title": "Sunday Coffee", "chatType": "salon", "messageCount": 12, "lastMessageAt": "2026-12-06T05:09:12.000Z", "projectId": null }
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
quilltap db chats --instance Sandbox --json | jq -r '.data[].title'
```

## Exit statuses

Every command ends with one of these exit statuses. In a shell script, read it from `$?`.

| Status | Meaning | Error codes |
|---|---|---|
| 0 | The command succeeded. | |
| 1 | Something failed unexpectedly: a database or server error. | `ERROR`, `SQL_ERROR`, `DB_OPEN_FAILED`, `SERVER_ERROR` |
| 2 | The command line has a mistake: an unknown command or flag, a missing or bad value, a missing passphrase, or a request the server refused as invalid. Nothing was changed. | `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, `BAD_VALUE`, `MISSING_ARGUMENT`, `MISSING_VALUE`, `UNEXPECTED_ARGUMENT`, `FLAG_POSITION`, `FLAG_CONFLICT`, `INPUT_REQUIRED`, `WRITE_REQUIRED`, `BAD_REQUEST` |
| 3 | What you named was not found. | `NOT_FOUND` |
| 4 | A name matched more than one thing. The matches are listed. | `AMBIGUOUS` |
| 5 | The instance is in use: a running server holds its lock. | `LOCKED` |
| 6 | The command needs the running Quilltap server and could not reach it. | `SERVER_NOT_RUNNING`, `SERVER_UNREACHABLE` |
| 7 | A conflict: the destination already exists, or a sync left a conflict unresolved. | `DEST_EXISTS`, `SYNC_CONFLICT`, `CONFLICT` |
| 8 | A check found problems: `db integrity`, `memories validate`, `themes validate`. The report is printed, and in JSON it is in `error.details`. | `PROBLEMS_FOUND` |

When you run `quilltap start` (or plain `quilltap`) and the server stops with an error status of its own, `quilltap` ends with the server's own status.

## Long lists

These commands are lists: `db find`, `db chats`, `db logs`, `db memories`, `db characters`, `docs find`, `memories ls`, `memories find` and `memories grep`. Each shows at most 50 rows unless you say otherwise:

| Option | What it does |
|---|---|
| `--limit N` | Show at most N rows. `--limit 0` shows none but still counts them (`more` is then `false`). |
| `--offset N` | Skip the first N rows. Use it to get the next page. |
| `--all` | Show every row. |

In JSON, `page` tells you where you are: `limit`, `offset`, `returned` (rows in this answer), `total` (all matching rows, or `null` when counting them would take a second full search), `more` (`true` when more rows exist) and `next`, which gives the `offset` for the next page. In text output, a line on standard error says when more rows exist.

## Long text and binary data

In the JSON of a list, any text longer than 2,000 characters is cut to 2,000 and ends with a note such as `… [+512 chars]`. A `TRUNCATED_TEXT` warning says how many were cut. In text tables, each cell is cut at 120 characters. Add `--full` to see everything. A single record, such as `db message` or `memories show`, is never cut.

Binary data, such as a memory's embedding (the list of numbers used for meaning-based search) or an image, appears as its size: `{ "blob": { "bytes": 5287 } }` in JSON and `<blob 5287 bytes>` in a table. Add `--blobs base64` or `--blobs hex` to get the bytes themselves.

## Colour

The tool uses colour only when it writes to a terminal. Output that is piped, redirected or in JSON has no colour. Set the `NO_COLOR` environment variable, or add `--no-color`, to turn colour off on a terminal too.

## If something goes wrong

**The JSON will not parse.** Make sure you read only standard output. Notes and progress go to standard error; redirect it (`2>/dev/null`) or add `--quiet`.

**A script stopped at status 2.** The command line has a mistake. Run the same command without `--json` to read the message, or look at `error.message` and `error.hint`.

**`DEFAULT_INSTANCE` appears in the warnings.** You did not name an instance, so the tool used the default. Add `--instance <name>` to be sure which one it reads.

**`logs -f --json` does not print one object.** Following a log never ends, so it prints one JSON object per line instead, one for each log line.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Instance Registry](cli-instances.md) — name the instances `--instance` refers to
- [Memories from the Command Line](cli-memories.md) — read and check memories
- [Document Stores from the Command Line](cli-docs.md) — read and change document stores
- [Reading Logs from the Command Line](cli-logs.md) — print or follow the log files
