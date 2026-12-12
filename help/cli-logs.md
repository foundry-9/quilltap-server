---
url: /settings?group=data-maintenance
---

# Reading Logs from the Command Line

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

Quilltap writes a log of what it does: requests, background jobs, warnings and errors. When something does not work, the log usually says why. `quilltap logs` prints or follows an instance's log files from the terminal, so you do not have to find the log folder yourself. It works for any instance, whether or not the server is running.

## Basic use

```text
quilltap logs [--instance <name>] [--stream <name>] [--level <level>] [--since <time>] [--until <time>] [--tail N] [--follow] [--grep <pattern>]
```

With no options, it prints the last 100 lines of the combined log for your default instance.

| Flag | What it does |
| --- | --- |
| `--stream <name>` | Which log to read. The default is `combined`. See the list below. |
| `--tail N` | Print the last N lines. The default is 100. `--tail 0` prints the whole file. With `--grep`, print the last N matching lines. |
| `-f, --follow` | Keep running and print new lines as they are written. It starts from the end of the file, so it does not print earlier lines first, and `--tail` has no effect. Press Ctrl+C to stop. |
| `--grep <pattern>` | Print only lines that match a JavaScript regular expression. The whole file is searched. |
| `--level <level>` | Print only entries of this level or a more severe one: `error`, `warn`, `info`, `debug` or `trace`. `--level warn` prints warnings and errors. |
| `--since <time>` | Print only entries written at or after this time. |
| `--until <time>` | Print only entries written at or before this time. |
| `--json` | Print the entries as JSON, each line as its log object (see Using the Command Line in Scripts). |
| `-i, --instance <name>` | Use an instance from your registry (see the CLI instances page). |
| `-d, --data-dir <path>` | Use a specific instance folder (the folder that contains `data/` and `logs/`). Do not combine with `--instance`. |
| `-h, --help` | Show the help text. `quilltap help logs` prints the same. |

Any other flag, including a misspelled one, stops the command with "Unknown flag" and exit status 2. The message suggests the flag you probably meant, for example "Did you mean --grep?". `--instance`, `--data-dir` and `--passphrase-file` can go anywhere on the line, before or after `logs`; the other flags go after it.

Without `--instance` or `--data-dir`, the tool uses the `QUILLTAP_DATA_DIR` environment variable if it is set. Otherwise it uses your default registered instance, then your operating system's standard location. A hint on the screen tells you when it fell back to the standard location while you have other instances registered. If your default instance's folder no longer exists, the tool prints a warning and uses the standard location. [Managing Instances with quilltap instances](cli-instances.md) has the full rules.

The logs are in the `logs` folder of the instance, next to its `data` and `files` folders.

## Filtering by level and time

`--level`, `--since` and `--until` read each entry's `level` and `timestamp` fields. A time is a date such as `2026-03-01`, a date and time such as `2026-03-01T14:30`, the words `today`, `yesterday` or `now`, or a span back from now such as `30m`, `12h`, `7d` or `2w`. A date and time without a time zone is read in your computer's time zone.

When you use any of these three flags, the tool also reads the numbered backups of the `combined` and `error` logs (see Log rotation and size below), oldest first, so you can reach entries from before the last rotation. It skips a backup that was last written before `--since`. A line that is not a log entry, such as plain text a program printed, has no level or time, so these flags leave it out. `--tail` still applies, and keeps the newest matching entries.

## The log streams

| Stream | File | What is in it |
| --- | --- | --- |
| `combined` | `combined.log` | Everything the server logs. |
| `error` | `error.log` | Only error-level entries. |
| `stdout` | `quilltap-stdout.log` | Text the server process printed to its standard output. |
| `stderr` | `quilltap-stderr.log` | Text the server process printed to its standard error. |
| `startup` | `startup.log` | Startup records from the desktop app. |

Some of these files exist only for some ways of running Quilltap. If a file is missing, the tool prints nothing for that stream, and says "No matching log entries" if that was all you asked for.

To read several streams at once, separate them with commas, as in `--stream combined,error`. When you do, every line starts with the stream name in square brackets. A one-off print shows each stream in turn, not mixed by time. In follow mode, new lines from every stream appear as they are written.

An unknown stream name prints an error that lists the valid names and exits with status 2.

## What a log line looks like

In `combined.log` and `error.log`, each line is one JSON object. The usual fields are:

- `timestamp`: when the event happened.
- `level`: `error`, `warn`, `info`, `debug` or `trace`.
- `message`: a short description of what happened.
- `context`: extra details, such as ids, counts or file paths.

The tool prints the lines unchanged, so you can pipe them into other tools such as `jq`. When the output goes to a terminal, whole lines are colored by level: red for errors, yellow for warnings, blue for info and gray for debug. When the output goes to a pipe or a file, no color is added. To turn color off on a terminal too, set the `NO_COLOR` environment variable to any value, or add `--no-color`.

## Common tasks

Show the last 50 lines of the error log:

```bash
quilltap logs --stream error --tail 50
```

Watch the log live while you use Quilltap:

```bash
quilltap logs --follow
```

Watch only memory extraction messages:

```bash
quilltap logs -f --grep "MEMORY_EXTRACTION"
```

Show today's errors, from the active log and its backups:

```bash
quilltap logs --level error --since today --instance Sandbox
```

Show warnings and errors from the last two hours as JSON:

```bash
quilltap logs --level warn --since 2h --json --instance Sandbox
```

Show every error or warning in the last 500 lines:

```bash
quilltap logs --tail 500 --grep "error|warn"
```

Pick out error entries with `jq`:

```bash
quilltap logs --tail 1000 | jq 'select(.level == "error")'
```

Follow the combined and error logs together:

```bash
quilltap logs --stream combined,error --follow
```

The `--grep` pattern is a JavaScript regular expression. It is case-sensitive, and inline flags such as `(?i)` are not supported in JavaScript, so write both spellings with `|`, for example `--grep "error|Error"`. An invalid pattern prints "Invalid grep pattern" and exits with status 2.

In print mode, the tool searches the whole file for matching lines and then prints the last N of them, where N is the `--tail` value. So `--grep error` prints the last 100 lines that contain "error", however far back they are, and `--grep error --tail 0` prints all of them. Without `--level`, `--since` or `--until`, only the active file is searched, not the numbered backups.

## Log rotation and size

By default each active log file is rotated when it grows past 10 MB. The old content moves to numbered backup files named `combined.0.log` up to `combined.9.log`, where `.0` is the newest. The `error` log is rotated the same way. Quilltap keeps ten backups for each, and the oldest is dropped.

Follow mode notices a rotation and carries on with the new file. `quilltap logs` reads only the active file for a stream, unless you add `--level`, `--since` or `--until`, which read the numbered backups of `combined` and `error` too. To search an older backup with `--grep` alone, open that file in a text editor or use `grep` on it directly.

You can delete or move the numbered backups at any time to free space. Quilltap keeps writing to the active file.

## If something goes wrong

**It prints nothing.** The file for that stream may not exist yet. Check the instance with `quilltap instances show <name>`. A brand-new instance, or one that has never run, has no logs. A narrow `--grep` also produces no output.

**It shows the wrong instance's logs.** You did not name an instance, so the `QUILLTAP_DATA_DIR` variable, the registered default or the standard location was used. Add `--instance <name>`.

**The log is huge and slow to read.** Use `--grep` or a smaller `--tail`, or name only the `error` stream. With `--level` or `--until`, add `--since` so the older backups are skipped.

**`--level` or `--since` prints nothing.** Check the time: `today` starts at midnight in your computer's time zone, and log timestamps are in UTC. Lines that are not JSON log entries are never printed by these flags.

**It asks for a passphrase.** It should not. The tool reads only log files. It needs no passphrase, so leave out `--passphrase-file` and `--passphrase`. (A `--passphrase-file` that cannot be read still stops the command, as it does for every command.)

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Using the Command Line in Scripts](cli-scripting.md) — JSON output, exit statuses and long lists
- [Instance Registry](cli-instances.md) — name and manage the instances `--instance` refers to
- [LLM Logs](system-llm-logs.md) — the separate record of each model request
- [Reading Chats, Characters and Settings from the Command Line](cli-reading-data.md) — read chats, characters, settings, jobs and profiles
- [Downloading Cloud-Evicted Files with file-verify](cli-file-verify.md) — fix the "file is not a database" startup error
