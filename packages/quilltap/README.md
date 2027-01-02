# Quilltap

**Self-hosted AI workspace for writers, worldbuilders, roleplayers, and anyone who wants an AI assistant that actually knows what they're working on.**

Run Quilltap as a local Node.js server with zero configuration.

## Quick Start

```bash
npm install -g quilltap
quilltap
```

Then open [http://localhost:3000](http://localhost:3000).

On first run, the CLI downloads the application files (about 60 MB compressed) and caches them locally. Subsequent launches start instantly.

## Installation

### Install globally (recommended)

```bash
npm install -g quilltap
quilltap
```

### Run directly (no install)

```bash
npx quilltap
```

## Usage

```
quilltap [command] [arguments] [options]
quilltap                      start the server (the same as "quilltap start")

Everyday:
  start          Start the Quilltap server
  status         Which instance, its lock, and whether its server is running
  doctor         Check the CLI, the instance and its server
  instances      Register and inspect named instances
  logs           Print or follow an instance's log files

Your data:
  chats          List, read, search and export chats
  characters     Characters, their vaults and the archive shelf
  stores         Inspect, read, change, sync and export document stores (also: docs)
  memories       Search, browse and check memories
  settings       The instance's settings
  jobs           The background job queue
  profiles       Connection, image and embedding profiles

Maintenance:
  migrations     Which migrations have run and which are pending
  maintenance    Retention and cleanup sweeps
  file-verify    Download an instance's cloud-evicted data files
  db             Query the encrypted databases
  lock           Show or clear an instance's lock
  themes         Install, check and manage theme bundles

Developer:
  help           Help for a command
  commands       List every command, or describe them all as JSON
  completion     Print a shell completion script
  dev            Developer diagnostics: memory-diff, recall-replay, anchor-probe
  plugins        List, check and upgrade plugins; write and try out your own
  mcp            Serve one instance's commands to an MCP client (an AI assistant) over stdio

Global options (anywhere on the line, under every command):
  -i, --instance <name>    Use a registered instance (see "quilltap instances")
  -d, --data-dir <path>    Use the instance at this directory
      --passphrase-file <path>
                           Read the passphrase for the instance's .dbkey from
                           this file (also: QUILLTAP_DB_PASSPHRASE)
  -p, --port <n>           start: the port to listen on (default 3000).
                           Other commands: the port of the running server
                           (default: the port in the instance's lock)
      --server-url <url>   The running server to call (also: QUILLTAP_URL);
                           wins over --port and the lock
      --json               Print one JSON envelope on stdout (see below)
  -q, --quiet              No notes or progress on stderr
      --full               Cut no text (lists cut strings at 2,000 characters,
                           table cells at 120)
      --blobs base64|hex   Print BLOB bytes instead of their size
      --no-color           Print no colour (also: set NO_COLOR)
      --read-only          Refuse every command that writes, files included
                           (also: QUILLTAP_READONLY=1)
      --no-input           Never ask a question (on whenever stdin is not a
                           terminal)
  -h, --help               Help for the command named; runs nothing
  -v, --version            Print the version number

On every command that writes:
  -y, --write, --yes       Apply the change; a destructive command needs it
      --dry-run            Preview the change and change nothing (exit 0)

start options:
      --host <address>     Address to bind (default 127.0.0.1)
  -o, --open               Open the browser once the server starts
      --update             Download the application files again
```

**Where flags go.** The global options above may sit anywhere on the line. A command's own flags go **after** its command words: `quilltap stores list --names-only`, not `quilltap stores --names-only list`, and `quilltap stores find Manifesto --mount Notes`, not `quilltap stores --mount Notes find Manifesto`. A flag placed before its command is refused with a message that names the command it belongs to. `-i` always means `--instance`. `--flag value` and `--flag=value` are the same; a flag that takes no value (`--json`, `--write`) never takes the word after it; short flags do not combine (`-l -I`, not `-lI`); `--` ends the flags, so an argument may start with a dash.

**Usage errors exit 2.** An unknown command or flag, a flag before its command, a missing or bad value (`--port abc`), or a word the command does not take exits with status 2 and an `Error:` line on stderr that names the nearest command or flag. Every other status is in the [exit-code table](#output-and-exit-codes).

**Help.** `quilltap help <command>`, `quilltap <command> --help` and `quilltap <command> -h` print the same text: the command's usage, arguments, flags, whether it reads or writes, whether it needs the running server, and examples. Help never opens a database, reads a lock or contacts a server. A command that only groups others (`quilltap stores`, `quilltap memories`, `quilltap themes registry`) prints its help when named alone. `quilltap commands` lists every command; `quilltap commands --json` prints, as its `data`, `{ version, globalFlags, exitCodes, commands, schemas }`: every command with its arguments, flags, examples and the name of its output schema, the exit-code table, and the schemas themselves, for scripts and tools.

### Output and exit codes

In text mode a command prints its result on stdout and everything else (errors as `Error: …` and `Hint: …`, warnings, notes, progress) on stderr. `-q`/`--quiet` silences the notes and progress.

With `--json`, which every command but `start`, `db repl` and `mcp` takes, stdout carries exactly one JSON document, the envelope, and nothing else, errors included:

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

- `data` is what the command answers: the same content the command printed as JSON before 4.17, now inside the envelope.
- `instance` names the instance the command read (`name` is null for `--data-dir`); `source` says how it was chosen: `data-dir-flag`, `instance-flag`, `environment`, `registered-default` or `platform-default`. It is `null` for a command that addresses no instance (`instances`, `commands`, `completion`, `themes validate`). When no instance was named, `warnings` carries `DEFAULT_INSTANCE`.
- `warnings` is a list of `{ code, message }`.
- `page` is present on lists only (below).

A failure:

```json
{
  "ok": false,
  "command": "db messages",
  "instance": { "name": "Sandbox", "source": "instance-flag" },
  "error": {
    "code": "AMBIGUOUS",
    "message": "Multiple chats match. Use a UUID or a more specific name: …",
    "candidates": [{ "id": "cf51…", "name": "Sunday Coffee" }, { "id": "cf52…", "name": "Monday Coffee" }]
  },
  "warnings": []
}
```

`error` has `code` and `message`, and may have `hint`, `candidates` (for `AMBIGUOUS`) and `details` (what a script needs to act on: an integrity report, a sync report, a server's answer). A command line that does not parse still answers with an envelope (`command` is then null).

**Exit codes.** `error.code` names the case; the status follows from it:

| Exit | Meaning | Codes |
|---|---|---|
| 0 | ok | |
| 1 | unexpected error, database or server failure | `ERROR`, `SQL_ERROR`, `DB_OPEN_FAILED`, `SERVER_ERROR` |
| 2 | usage: the command line is wrong | `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, `BAD_VALUE`, `MISSING_ARGUMENT`, `MISSING_VALUE`, `UNEXPECTED_ARGUMENT`, `FLAG_POSITION`, `FLAG_CONFLICT`, `INPUT_REQUIRED`, `WRITE_REQUIRED`, `READ_ONLY`, `BAD_REQUEST`, `NOT_AVAILABLE` (server 400) |
| 3 | not found | `NOT_FOUND` (also a server 404) |
| 4 | ambiguous; the candidates are in the error | `AMBIGUOUS` |
| 5 | the instance lock is held | `LOCKED` (also a server 423) |
| 6 | the server is needed and unavailable, or the wrong one answered | `SERVER_NOT_RUNNING`, `SERVER_UNREACHABLE`, `WRONG_INSTANCE`, `SERVER_LOCKED` (see [Finding the server](#finding-the-server)) |
| 7 | conflict | `DEST_EXISTS`, `SYNC_CONFLICT`, `CONFLICT` (server 409, or `stores delete` on a file in use), `VERSION_TOO_OLD` (the instance has been opened by a newer Quilltap; see [Locking](#locking)) |
| 8 | problems found | `PROBLEMS_FOUND`: `db integrity`, `memories validate`, `themes validate`/`install`/`export`, a failed `doctor` check; the report is `error.details` |

A server 5xx is `SERVER_ERROR` (1). One exception: `quilltap start` exits with the server's own status when the server process exits with one.

What a few commands return when they fail: `db integrity`, `memories validate` and `themes validate` exit 8 with their report in `error.details`, and so do `themes install`/`export` when the bundle fails validation; `stores sync` (1 or 7), `db backup` (1) and `file-verify` (1) also carry their report in `error.details`. `themes update` and `themes registry refresh` exit 1 when any theme or registry failed. `dev memory-diff` exits 1 when the server's extraction stops with a fatal error. `migrations run`, with or without `--dry-run`, exits 2 (`UNKNOWN_COMMAND`, pointing at `migrations pending`). Semantic search's embedding errors, a binary `stores read` to a terminal and a corrupt lock file exit 1. A guarded command without `--write` exits 2 (`WRITE_REQUIRED`), and any write under `--read-only` exits 2 (`READ_ONLY`); see [Effect classes and the `--write` guard](#effect-classes-and-the---write-guard).

**Lists.** `chats ls`, `db find`, `db logs`, `db memories`, `characters status`, `stores find`, `memories ls`, `memories find`, `memories grep` and `plugins ls` are lists. They take `--limit <n>` (default 50), `--offset <n>` and `--all`, and their envelope carries `page`: `{ limit, offset, returned, total, more, next }`. `next` is `{ "offset": N }` when `more` is true, else null; `total` is null where counting would cost a second full query (`memories grep`). `--limit 0` returns no rows and still counts them; its page has `more: false` and `next: null`, so a script that follows `next` stops. In text mode a list with more rows adds one line on stderr saying how to get the next page. Other commands keep their own bounds (`stores grep --max`, `stores tree --max-nodes`, `logs --tail`, `memories grep --semantic --top`).

**Long text and BLOBs.** In a list's JSON, a string over 2,000 characters is cut to 2,000 with `… [+N chars]` appended, and one `TRUNCATED_TEXT` warning counts the cut fields. Table cells are cut at 120 characters. `--full` lifts both. A single record (`db message`, `db log`, `memories show`, `stores read`) is never cut. A BLOB (an embedding, an image) prints as `{ "blob": { "bytes": 5287 } }` in JSON and `<blob 5287 bytes>` in a table; `--blobs base64` or `--blobs hex` adds the bytes, uncut. Compressed text columns are decoded first, as before.

**Tables.** Tabular text output is aligned columns with no index column and no quotes.

`logs -f --json` is the one stream: it writes one JSON object per line (NDJSON) with no envelope.

Example: `quilltap chats ls --instance Sandbox --json | jq -r '.data[].title'`.

### Effect classes and the `--write` guard

Every command is one of three classes; its help (`quilltap help <command>`) says which, what raises it, and whether it needs `--write`.

| Class | Means | Guard |
|---|---|---|
| `read` | changes nothing in the instance and writes no file | none |
| `write` | changes data through a server route, or writes a file (`--out`, an export directory, a backup) | refused by `--read-only` |
| `destructive` | removes or overwrites stored data, rewrites a database file, or forces a lock | needs `--write`; refused by `--read-only` |

The destructive commands: `db sql` with a statement that changes data, `db repl --write`, `db optimize`, `maintenance run`, `lock override`, `instances restore-key`, `stores delete`, `stores rmdir`, and `stores write` / `stores copy` / `plugins link` with `--force`. Four writes keep the `--write` guard they always had: `memories keystone`, `memories validate --repair`, `characters archive` and `characters rehydrate`. `plugins upgrade` needs it too, because it installs plugin code from npm into the running server, and so does `maintenance relink-from-backup`, which rewrites stored references.

`--write` has two short forms, `-y` and `--yes`, and is accepted by every command that writes (an unguarded one ignores it). Without `--write`, a guarded command first works out what it would do and prints that preview, then:

- **on a terminal** (stdin and stdout are terminals, no `--json`, no `--no-input`) it asks `Apply? [y/N]`; `y` applies it, anything else changes nothing and exits 2;
- **anywhere else** it changes nothing and exits 2 with `WRITE_REQUIRED` ("Nothing was changed; add --write to apply, or --dry-run to preview."), the preview in `error.details`. A command that was asked to change something and did not never exits 0;
- **with `--dry-run`** the preview is the result: exit 0, `data.dryRun: true`.

The previews: `db sql` runs the statement inside a transaction, reports `changes` and what else would change with them (`otherRows`, `otherRowsMayChangeIn`), and rolls back (it takes the instance lock, as `--write` does; a statement that cannot run in a transaction, such as `VACUUM`, and `ATTACH`/`DETACH`, are not run, and the preview says so). `db optimize` lists the databases and their sizes. `maintenance run` prints what `maintenance status` prints. `lock override` shows the lock it would remove. `instances restore-key` proves the pepper and says what it would write. `characters archive`/`rehydrate` find the character and say what would happen. `memories keystone` says what would change. `memories validate --repair` and `maintenance relink-from-backup` ask the server for a rehearsal. `stores delete`, `rmdir`, `write --force` and `copy --force` look the path up in the store, offline. `stores delete`'s preview does not check whether the file is in use; the server does that on the real run. `write`'s preview names the file as the store will keep it: in a database-backed store `photo.png` is previewed as `photo.webp`, with the path you typed in `requestedPath`. Its `refused` field is `true` when a file is already there and the line has no `--force`, so the real run would exit 7; `--dry-run` itself still exits 0. `copy`'s preview has the same two fields. It gives the `.webp` name when a picture is copied from a folder into a database-backed store, or with `--force` over an existing file in one; a new copy between two database-backed stores, or a copy into a folder, keeps the name you typed. These store previews, `stores ls`, `stores tree` and `stores read` read a typed path as the server does (`./`, `//` and backslashes tidied, inner `..` resolved); letter case (A to Z) does not matter, the stored spelling is shown (`read --base64` shows the path as you typed it, tidied), and a path that leaves the store exits 2. `plugins link --force` names the link it would replace. `plugins upgrade` lists each plugin with its current and new version, from the server's update check. A command that finds nothing to change (the memory is already a keystone, there is no lock to override, the repair rehearsal finds nothing) says so and exits 0. `--write` with `--dry-run` exits 2.

### Read-only mode

`--read-only` anywhere on the line, or `QUILLTAP_READONLY=1` in the environment, refuses every `write` and `destructive` line before it starts: exit 2, `READ_ONLY`, nothing changed. It wins over `--write`, and it covers commands that only write a file (`db backup`, `stores export`, `characters export`, `dev memory-diff`, the theme commands, `plugins create`, `link` and `unlink`, `--out`) and those with a `--dry-run` of their own (`stores sync`, `memories maintain`). Reads run as usual; `db sql` runs a statement that reads and refuses one that writes. This is the one switch to give an agent harness that should change nothing on disk.

### Questions and `--no-input`

`--no-input`, which is on by itself whenever stdin is not a terminal, turns any question into exit 2 with `INPUT_REQUIRED` and a hint saying what to pass instead: a passphrase prompt (pass `--passphrase-file <path>` or set `QUILLTAP_DB_PASSPHRASE`), the pepper prompt of `restore-key` (set `ENCRYPTION_MASTER_PEPPER`), `Apply? [y/N]` (pass `--write` or `--dry-run`), the archive passphrase of `characters export`, and the questions of `instances add` and `instances set-passphrase`. `instances add <name> <path>` then needs `--passphrase-file <path>` (the passphrase in that file is recorded) or `--no-passphrase` (none recorded), and `instances restore-key --write` needs one of the same two; neither ever falls back to no passphrase. `db repl` is refused under it.

### Old spellings

4.17 renamed some commands. Each old spelling ran its new command through 4.19, after a one-line notice (`DEPRECATED_ALIAS` under `--json`). **4.20.0 removed them**: an old spelling is now a usage error (exit 2: `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, or `BAD_VALUE` for `--format json`) and runs nothing. Use the new spelling:

| Old | New |
|---|---|
| `db "<SQL>"`, `db --write "<SQL>"` | `db sql "<SQL>"`, `db sql "<SQL>" --write` |
| `db --tables` | `db tables` |
| `db --count <table>` | `db count <table>` |
| `db --repl [--write]` | `db repl [--write]` |
| `--llm-logs`, `--mount-points` | `--database logs`, `--database mounts` |
| `db --lock-status` | `lock status` |
| `db --lock-clean` | `lock clean` |
| `db --lock-override` | `lock override --write` |
| `db characters [status]`, `db characters archives\|archive\|rehydrate\|export` | `characters status`, `characters archives\|archive\|rehydrate\|export` |
| `db chats [--character <name>] [--project <name>]` | `chats ls [--character <name>] [--project <name>]` |
| `sync <store> <dir>` | `stores sync <store> <dir>` |
| `memory-diff`, `recall-replay`, `anchor-probe` | `dev memory-diff`, `dev recall-replay`, `dev anchor-probe` |
| `migrations run --dry-run` | `migrations pending` |
| `docs docker-mounts --format json` | `stores docker-mounts --json` |

`--passphrase <pass>` still works but is no longer shown in help or offered by completion, and it has no end date. Each use prints one line on stderr — `Warning: A passphrase given with --passphrase can be seen by other users of this computer and is kept in your shell history. Use --passphrase-file <path> or set QUILLTAP_DB_PASSPHRASE instead.` — which never contains the passphrase; under `--json` it is a `PASSPHRASE_ON_COMMAND_LINE` warning in the envelope, and `--quiet` silences it. `--passphrase-file <path>` reads the passphrase from a file: its content, with one trailing newline (`\n` or `\r\n`) removed and nothing else trimmed. A file that cannot be read, an empty one, or both flags on one line exits 2. Either flag wins over `QUILLTAP_DB_PASSPHRASE` and a passphrase stored in the instance registry.

`docs` is a permanent second name for `stores`, as `docs ls`'s `dir` and the `instances` synonyms (`ls`, `where`, `create`, `rm`, `delete`, `passphrase`, `rebuild-key`) are; they print nothing. A word after `db` that is not one of its commands exits 2 (`UNKNOWN_COMMAND`) and, when one is close, names the nearest command; SQL always goes after `db sql`. `migrations run`, with or without `--dry-run`, exits 2 and points at `migrations pending`.

### Colour

Output is coloured only when it goes to a terminal. Piped or redirected output is plain text. To turn colour off on a terminal too, set the `NO_COLOR` environment variable to any non-empty value, or pass `--no-color` anywhere on the line.

### Examples

```bash
# Start on default port 3000
quilltap

# Start on a custom port ("quilltap start" is the same as bare "quilltap")
quilltap start --port 8080

# Use a custom data directory
quilltap --data-dir /mnt/data/quilltap

# Listen on every interface (Quilltap has no login: trusted networks only;
# reach it by IP address, or list host names in QUILLTAP_ALLOWED_HOSTS)
quilltap --host 0.0.0.0

# Start and open the browser once the server answers (up to 2 minutes)
quilltap --open

# Force re-download after a manual update
quilltap --update
```

The first-run download gives up on a connection that sends nothing for 30 seconds and tries again, three attempts in all; the progress bar is drawn only on a terminal.

## How It Works

The `quilltap` npm package is a lightweight CLI launcher. On first run, it downloads the pre-built application from [GitHub Releases](https://github.com/foundry-9/quilltap-server/releases) and caches it in a platform-specific directory. The SQLCipher database driver (`better-sqlite3`) and `sharp` ship as prebuilt binaries for your platform — the driver is never compiled or rebuilt. `node-pty` (terminals) uses its prebuilds where they exist and compiles on Linux; if a Node.js upgrade leaves `sharp` or `node-pty` built for the old version, the next run rebuilds them automatically. On Linux, the SQLCipher driver needs glibc 2.35 or newer (Ubuntu 22.04, Debian 12, RHEL 9 or newer); older hosts should run the Docker image.

### Cache Locations

| Platform | Cache Directory |
| --- | --- |
| macOS | `~/Library/Caches/Quilltap/cli-standalone/` |
| Linux | `$XDG_CACHE_HOME/quilltap/cli-standalone/` (default `~/.cache/quilltap/cli-standalone/`) |
| Windows | `%LOCALAPPDATA%\Quilltap\cli-standalone\` |

Each version gets its own folder inside, such as `cli-standalone/4.17.0/`. When you upgrade (`npm update -g quilltap`), the next run downloads the new version into a new folder and leaves the old one alone. After each start the CLI keeps the version it just started and the two most recently started others, and deletes older ones. It never deletes a version that a running Quilltap server was started from. A download is unpacked beside the cache and moved into place only when it is complete, so an interrupted download never leaves a broken version behind.

Each start links the native modules of the CLI you ran into those files, and replaces a link left by an install that is gone. `--update` downloads the current version again and swaps the fresh copy in. It refuses while a server started from that version is running: stop it first.

The folder named `standalone/` beside `cli-standalone/` belongs to the Quilltap desktop app, and the CLI never reads, writes or deletes it. Older versions of the CLI shared it with the desktop app. If you do not use the desktop app, you may delete it.

## Data Directory

Quilltap stores its database, files, and logs in a platform-specific directory:

| Platform | Default Location |
| --- | --- |
| macOS | `~/Library/Application Support/Quilltap` |
| Linux | `~/.quilltap` |
| Windows | `%APPDATA%\Quilltap` |

Override with `--data-dir` or the `QUILLTAP_DATA_DIR` environment variable (the variable is ignored inside the Docker image). See **Resolution precedence** under Named Instances.

## Named Instances

Register a data directory once and point the CLI at it by name, instead of repeating `--data-dir`:

```bash
quilltap instances add Sandbox ~/Quilltap/Sandbox       # Register (prompts for the passphrase if encrypted)
quilltap instances list                                  # Registered instances (* marks the default)
quilltap instances show Sandbox                          # One instance (passphrase status only, never the value)
quilltap instances path                                  # Print the path to instances.json
quilltap instances set-passphrase Sandbox                # Change or clear the stored passphrase (prompts hidden)
quilltap instances default Sandbox                       # Make it the fall-through for flag-free runs
quilltap instances rename Sandbox Scratch                # Rename, preserving the stored passphrase
quilltap instances remove Novel                          # Unregister (aliases: rm, delete); clears the default if it was Novel
quilltap instances restore-key Sandbox                   # Rebuild a lost or passphrase-locked .dbkey
quilltap instances default --clear                       # Revert to the OS platform default
quilltap instances list --json                           # The registry as JSON, for scripts
```

`instances set-passphrase` changes only the passphrase the *registry* remembers for an instance, not the one its `.dbkey` is wrapped with. It first offers to clear the stored passphrase; otherwise it prompts twice, hidden, and checks the new one against the instance's `.dbkey` before saving — a passphrase that does not unlock it, or a `.dbkey` that needs none, is refused. With no `.dbkey` on disk yet, it saves without the check. To change the passphrase the database itself is locked with, use the server's Change Passphrase card.

If an instance's `quilltap.dbkey` goes missing — or its passphrase does — `instances restore-key` rebuilds it. The file only *wraps* the pepper; the pepper itself is the database key, so an operator who kept the one printed at first-run setup can get back in. The pepper is read from `ENCRYPTION_MASTER_PEPPER` or prompted for hidden, never passed as a flag, and it is proved against the encrypted databases on disk before anything is written. Run it with the server down — the command refuses while the instance lock is held. Name the instance as an argument or with `-i`, or give `-d, --data-dir <path>`. Rewriting the key file is destructive: without `--write` (`-y`, `--yes`) the command proves the pepper, prints what it would write and changes nothing — on a terminal it then asks `Apply? [y/N]` and, on `y`, for the new passphrase; elsewhere it exits 2 (`WRITE_REQUIRED`), or 0 with `--dry-run`. With `--write` it writes without the `Apply?` question; the new passphrase is the one in `--passphrase-file <path>`, or none with `--no-passphrase`, and with neither it asks on a terminal and exits 2 (`INPUT_REQUIRED`, before taking the lock) elsewhere. The `WRITE_REQUIRED` hint names both. This replaces 4.16's confirmation questions; `--force` (write with nothing to prove the pepper against) is still accepted and changes nothing, since the preview says so and the guard decides. A different pepper in the existing key file is a warning on stderr in every mode. An existing key file is backed up to `quilltap.dbkey.bak-<timestamp>` first, and a registered instance's stored passphrase is updated to match. A key file that cannot be parsed (cut short by a crash, say) is backed up byte for byte the same way and replaced; the preview says so, `--dry-run` writes nothing (no backup either), and `--json` reports `existing: "damaged"`. A backup that cannot be taken stops the command before anything is written. A key file that cannot be read at all (no permission) is not "damaged": the command stops with `ERROR` (exit 1), naming the path and the system error, and changes nothing. The key file and its backup are written atomically (a temporary file beside it, exactly mode 0600, the old owner kept, flushed, renamed over it, the folder flushed; a symlinked key file is written through to its target). A key file the command may not write (read-only) is refused, as before: the command stops with `ERROR` (exit 1), naming the path, the system error and the backup that holds the previous key file. Where a rename is impossible (a key file bind-mounted on its own, a folder that cannot be written), the key file is written in place, which is not crash-safe, and a warning says so (`KEY_FILE_WRITE` in the `--json` envelope's `warnings`). If the rebuilt file does not read back (or cannot be parsed), the previous file is put back from its backup the same way; if that fails, the error names the backup that holds it; with no previous file, the error says so and leaves the unverified file at its path. No CLI read rewrites the key file: a legacy `hasPassphrase` flag is dropped from what is read and left on disk.

**It does not re-encrypt character archive bundles.** Those are keyed on the *passphrase*, not the pepper; only the server's Change Passphrase card rewrites them. Bundles made under a passphrase you have just replaced still want the old one.

Every subcommand then accepts `--instance <name>` in place of `--data-dir`. The registry lives at `<app-support>/Quilltap/instances.json` (mode 0600; e.g. `~/Library/Application Support/Quilltap/instances.json` on macOS). **Resolution precedence:** `--data-dir` > `--instance` > `QUILLTAP_DATA_DIR` > registered default > the OS platform default (`/app/quilltap` inside the Docker image), for every subcommand, `themes` included. A leading `~` in `--data-dir` or `QUILLTAP_DATA_DIR` is your home folder, even when the shell did not expand it (a quoted value, an env file, a service unit). Inside the Docker image `QUILLTAP_DATA_DIR` is ignored, as the server ignores it. A registered default that cannot be used (its folder is gone, or the registry names a default it does not hold) prints one warning line to stderr — `Warning: the registered default instance "<name>" could not be used (<reason>); using <folder> instead.` — and the command goes on with the platform default. Starting the server (`quilltap start`, or bare `quilltap`) never uses the registered default; `instances restore-key` uses no fallback at all and needs a name or `--data-dir`. The server and the CLI share this resolver (`lib/paths/instance-root.ts`, bundled into `lib/cli-core.generated.js`). Pass the **instance root** (e.g. `~/Quilltap/Sandbox`), not its `data/` subdirectory — the CLI appends `data/quilltap.db` itself. `instances list --json` emits the registry as the envelope's `data`: an array of `{ name, path, expandedPath, hasPassphrase, isDefault }`, for scripting.

## Database Tool

The encrypted SQLite databases (main, LLM logs, mount index) can be queried directly via `quilltap db`. They are encrypted with ChaCha20-Poly1305 (SQLite3 Multiple Ciphers), so neither the stock `sqlite3` binary nor `sqlcipher` can open them — this is the way in. There are two modes: high-level subcommands that auto-pick the right database and resolve characters/chats/projects by name, and a low-level path for arbitrary SQL.

### Subcommands

```bash
quilltap db schema                          # Tables in each database
quilltap db schema chat_messages            # Columns, indexes, link to the schema reference
quilltap db schema --grep memory            # Find tables/columns by substring

quilltap db find character Lorian           # Resolve a name to a UUID (fuzzy)
quilltap db find chat "Sunday Coffee"
quilltap db find project "Lighthouse"

quilltap db messages --chat <id|title> --last 50 --full
quilltap db messages --chat <id|title> --from <participantId> --type <type>  # One participant, one message type
quilltap db logs --chat <id|title>          # LLM logs for a chat
quilltap db logs --message <id>             # LLM logs for a single message
quilltap db logs --character Lorian         # LLM logs by character
quilltap db logs --tail 20                  # Recent LLM logs

quilltap db message <id> [--rendered]       # Full content of one message (--rendered adds the rendered HTML)
quilltap db log <id> [--field request|response|both]
quilltap db memories --character Lorian [--about Riya] [--source AUTO] [--tier hot|cold]
quilltap characters status               # Per-character vault readiness (--id, --diverged, --blocked)
```

For chats, characters, settings, jobs and profiles, the [read verbs](#chats-characters-settings-jobs-and-profiles) are easier: `chats ls` lists chats (`db chats` was its name before 4.17), and `db memories` prints a one-line pointer to `quilltap memories ls`, which has more filters.

SQLite columns are **camelCase**, mirroring the Zod/TypeScript types — `createdAt`, `updatedAt`, `chatType`, `messageCount`, `projectId`, *not* `created_at`. When in doubt, run `quilltap db schema <table>`.

### Character Archive

Archiving prunes a character down to a tombstone and packs everything else into an encrypted bundle at `files/<archiveFileId>/character-archive.qtap`, described by a `bundle.json` record beside it; rehydrating puts it all back at its original ids.

```bash
quilltap characters archives                     # Archived characters + the bundles on the shelf
quilltap characters archive Lorian --dry-run     # What would happen; changes nothing
quilltap characters archive Lorian --write       # Archive him (server must be running)
quilltap characters rehydrate Lorian --write     # Wake him again
quilltap characters export Lorian --out /tmp     # Plaintext .qtap, archived or live
```

`archives` is read-only and reads each bundle's `bundle.json` record. It flags **loose** bundles — survivors of a "keep archived bundles" wipe, which are importable but not rehydratable — and archived characters whose bundle has no readable record (`missingBundles` under `--json`).

`archive` and `rehydrate` run **through the running server's API** (found and checked as in [Finding the server](#finding-the-server)), because the export pipeline and the unlocked passphrase live only in the server process; the server, not the CLI, holds the instance lock for the duration. Both need `--write`: without it the command finds the character offline, says what would happen and changes nothing (exit 2 off a terminal, `Apply?` on one, 0 with `--dry-run`). A rehydrate restores the pruned material at its original ids (skip-if-present), clears the tombstone, and queues re-embedding; the bundle stays on disk afterwards as a spare copy. On failure — wrong-era passphrase, missing bundle, import refusal — the character stays archived and re-running is safe.

`export` writes a **plaintext** `.qtap` and needs no `--write` (it is a `write`: `--read-only` refuses it). For an **archived** character it decrypts the bundle straight off the disk, offline, found through its `bundle.json` record (a bundle with no record is refused with a message naming the missing file) (it tries the internal no-passphrase key, then `QUILLTAP_DB_PASSPHRASE`, then prompts) — the only way to reach packed-away mail, photographs, and summaries without rehydrating. For a **live** character it runs the server's export pipeline, so the server must be up (found as for `archive`).

**Pre-emptive, not recovery:** exporting an archive needs an instance that can still decrypt it. It is no help to someone holding only a restored backup and a forgotten passphrase — which is also why changing an instance's passphrase rewrites every archive bundle. A bundle reported left behind by a partial rewrite still wants the old one.

### Maintenance and Snapshots

```bash
quilltap db optimize --dry-run              # what it would rewrite, with file sizes
quilltap db optimize --write                # VACUUM + ANALYZE + PRAGMA optimize (all DBs)
quilltap db optimize main --write           # one DB; refuses while server is running

quilltap db backup                          # snapshot of all three DBs, server running or not
quilltap db backup main --out /tmp/snap     # one DB to a chosen directory
quilltap db backup --json                   # parseable per-target sizes + durations

quilltap db backups                         # every backup in data/backups and the version that opened it

quilltap db integrity                       # integrity_check (decrypts + verifies every page it reads)
quilltap db integrity llm-logs              # one DB; exit 0 ok, 8 issues, 1 open failure
```

`backup` makes the snapshot in one of two ways, and the instance lock decides which:

- **The instance is running.** Its server makes the copies (`POST /api/v1/system/backup?action=snapshot`), always into a new `<instance>/data/backups/<timestamp>/`; with `--out`, the command then moves them to the folder you named, so the data disk needs room for a full copy. The command does not open the live databases. The server answers nothing else while it copies one database (roughly three to four seconds per gigabyte on a fast SSD, longer on a slow or synced disk), and it answers waiting requests between databases. What is asked meanwhile waits and is answered after the copy; now and then a request sent in that moment fails instead, and should be sent again. Each database is copied as it stood at one moment, but the three moments differ, so something saved during the command can be in one copy and not in another. For copies of one moment, stop Quilltap first.
- **No server is running.** The command takes the [instance lock](#locking), so a server that starts meanwhile is refused, and copies the files itself. With a write-ahead log (`SQLITE_WAL_MODE=true`) it copies through `VACUUM INTO`, so commits still in the log are included. While another `quilltap` command holds the lock, `backup` exits 5 and names its process.

If a server holds the lock and does not answer (within five seconds for the first check, five minutes for the copies), `backup` exits 6 and does not copy the files from outside: that would stop the server's reads and saves. Stop the server and run the command again. After the five-minute limit the server may still finish its copies, in `data/backups/`. The server is found as for any command that calls it, so for a container whose port is published under another number pass `--port`. A server older than this CLI does not know the request, and the command exits 2 and says so.

A copy has the ending `.partial` until it is whole; a file ending in `.partial` or `.partial-journal` is left only by a process that was killed, and can be deleted. Snapshot folders are never pruned: delete the ones you no longer need. Each snapshot is reopened with the same key and checked with `PRAGMA quick_check`.

`backups` reads every backup in `<instance>/data/backups/`, oldest first: the server's daily start-up backups (named in the server's local time) and the `db backup` snapshot folders (named in UTC). For a main-database backup it reports the version stamp (`instance_settings.highest_app_version`, written at every start since 3.3.0: the version that made the backup, or the one that started just before it), the newest `migrations_state` row (the last version that ran a migration, a lower bound, which is all a backup from before 3.3.0 has), the version that created the database, and `pending`, the migrations this CLI's list holds that the backup has not recorded. An LLM-logs or mount-index backup has none of these and takes the verdict of the main backup from the same start (`set`): the latest main backup taken before it within 24 hours, unless another backup of its own database falls between them (the daily optimize tidies each database before backing up the next, so the three files of one start can be minutes apart). `newerThanCli` marks a backup opened by a newer Quilltap than this CLI. A backup still in the cloud is listed and not downloaded (`inCloud`); one that does not open with the instance's key is listed with `readable: false` and its `reason`. It is read-only.

`backup` and `integrity` can be run while the server is up (`backup` writes files, so `--read-only` refuses it); `optimize` rewrites the files, so it needs `--write`, and refuses while a live lock is held (see [Locking](#locking)). Backups default to `<instance>/data/backups/<timestamp>/` and inherit the source's encryption key transparently. With `--json`, `optimize`, `backup` and `integrity` print one envelope and nothing else. `integrity` exits 8 when a database reports issues and 1 when one cannot be opened (the report is then `error.details`); `backup` exits 1 when any snapshot failed or was skipped (its database file is not there), 5 while another command holds the lock or the running instance is locked, and 6 when the running server does not answer; `optimize` exits 1 when a database could not be opened or a step (`VACUUM`, `ANALYZE`, `PRAGMA optimize`) failed, with the per-database report in `error.details` (the other databases are still optimized, but when the main database cannot be opened nothing is), 5 while the lock is held, and 7 when a newer Quilltap has opened the instance.

Every verb takes the global `--json` (the [envelope](#output-and-exit-codes)); `find`, `logs` and `memories` are lists, with `--limit N` (default 50), `--offset N` and `--all`. Each verb accepts only its own flags, after the verb: a misspelt one (`--limt`) is refused with "Unknown flag", a verb flag before the verb (`db --last 5 messages`) is refused too, both with exit status 2, and a flag that takes no value (`--json`, `--full`, `--rendered`, `--write`) never swallows the word after it. The global flags (`--port`/`-p`, `--instance`/`-i`, `--data-dir`/`-d`, `--passphrase-file`, `--json`, `--quiet`, `--full`, `--blobs`) may sit anywhere on a `db` line. Raw SQL's `--json` rows are the envelope's `data`; a BLOB column prints as `{ "blob": { "bytes": N } }` unless `--blobs base64|hex` asks for the bytes. A SQL error exits 1 (`SQL_ERROR`); a missing database file 3. `quilltap db` alone prints its help. Names are case-insensitive; aliases are searched alongside character names. A name that matches nothing exits 3; an ambiguous one prints all candidates and exits 4.

### Raw SQL, tables, counts and the REPL

```bash
quilltap db tables                                      # List tables of the main DB
quilltap db tables --database logs                      # ... of the LLM logs DB (or mounts: the mount index)
quilltap db count chat_messages                         # Row count; finds the table's database itself
quilltap db sql "SELECT id FROM characters LIMIT 5"     # A statement that reads
quilltap db sql "UPDATE characters SET title = 'rival' WHERE id = '...'"            # Preview: rolled back
quilltap db sql "UPDATE characters SET title = 'rival' WHERE id = '...'" --write    # Apply
quilltap db repl                                        # Interactive prompt (read-only)
quilltap db repl --write                                # Interactive, read-write
```

A statement that reads runs on a **read-only** connection. One that changes anything is **destructive**: it **claims the instance lock** (`<instance>/data/quilltap.lock`) for the duration, releases it on exit, and **refuses — with no override — if a running server or another instance holds the lock**, so stop the server first. Without `--write` it runs inside a transaction that is rolled back and prints `Dry run (rolled back): this statement would change N rows …`; the [guard](#effect-classes-and-the---write-guard) then asks on a terminal, or exits 2 (`WRITE_REQUIRED`, with `{ statement, database, previewed, changes, reason, otherRows, otherRowsMayChangeIn }` in `error.details`), or 0 with `--dry-run`. `ATTACH`, `DETACH` and `VACUUM` (`VACUUM INTO` too) are never run in a preview, whatever comments come before them: the driver's `EXPLAIN` of the statement decides. With `--write` it runs for real (`{ changes, lastInsertRowid, otherRowsChanged }`, or the rows of an `… RETURNING`). `--read-only` refuses it. `db count` without `--database` looks in the main database, then the LLM logs, then the mount index, as `db schema <table>` does; its `--json` data is `{ table, database, count }`. `db repl` is read-only unless given `--write`, needs a terminal (`--no-input`, and a piped stdin, refuse it) and has no JSON form. What "held" means, and how to tell a live lock from a stale one, is [below](#locking).

`changes` is the number of rows the statement itself names. Rows that the database changes with them, because of a foreign key (`ON DELETE CASCADE`, `ON DELETE SET NULL`) or a trigger, are reported beside it:

- **`otherRows`** in the preview is the net change in the row count of each other table, as `{ "conversation_chunks": -2 }` for a deleted chat; the text says `It would also remove 2 rows from conversation_chunks.` Rows of the statement's own table that a cascade or a trigger removes or adds are listed under that table, without the rows already in `changes`. `{}` means no count would change.
- **`otherRowsMayChangeIn`** names the tables that may change in a way the counts do not show, such as a reference set to null. It can name a table that would not change. It also names the statement's own table when an upsert, or an `INSERT OR REPLACE` with a cascade within that table, leaves no way to tell its own rows from the others.
- Both are `null` when the statement was not previewed, or when they could not be measured, as with a version of SQLite whose `EXPLAIN` this CLI cannot read. In the second case the preview stands and `warnings` has `OTHER_ROWS_UNKNOWN`.
- **`otherRowsChanged`** after a `--write` run is `true` when rows the statement does not name changed with it, or could have: it can be `true` for a statement whose cascade found nothing to remove (`null` when that could not be told). `warnings` then has `OTHER_ROWS_CHANGED`, which is also how a `… RETURNING` statement says so, and text mode prints a line on stderr. `db repl --write` prints the same line.

**This is what the database does, not what Quilltap does.** Most of Quilltap's tables have no foreign keys, and the app removes what belongs to a thing in its own code. `DELETE FROM chats` leaves the chat's messages in `chat_messages`, and the preview rightly does not list them. Delete a chat in the app.

The search index's own tables are never listed. A row that `INSERT OR REPLACE` or `UPDATE OR REPLACE` removes from the statement's own table to make room, when nothing else changes with it, is not reported either, because SQLite does not count it. A statement that picks rows at random (`random()`) can count different rows in the preview than a real run would change.

Compressed text columns (`chat_messages.content`, `llm_logs.request` / `response` and friends) are stored as BLOBs. A raw query's output decodes them for display, so `SELECT content …` prints text. Inside SQL — `WHERE`, `LIKE`, `substr`, `json_extract` — wrap the column in `qt_text()` to work on the text: `SELECT json_extract(qt_text(response), '$.error') …`.

On the LLM logs database (`--database logs`), `REGEXP` works as it does for the server's own queries, with JavaScript regular expressions: `SELECT count(*) FROM log_entries WHERE message REGEXP 'lock(pick|smith)'`, or `regexp(pattern, value, 'i')` for flags (`i`, `m`, `s`, `u`).

In the REPL, `.cols <table>` and `.find <text>` mirror the subcommand helpers.

## Locking

Everything that writes to an instance claims `<instance>/data/quilltap.lock` (`<instance>` being the instance root: the directory `--data-dir` names, or a registered instance's path) — the same lockfile the server itself uses — for the duration, and releases it on exit. That is `db sql` with a statement that changes data (its rolled-back preview too), `db repl --write`, `db optimize --write`, `maintenance run --write`, `instances restore-key`, and `db backup` when no server is running. All but `db backup`, which then asks the server, **refuse while the lock is held**: stop the server first. Read-only work — `db sql` reads, `db tables`, `db count`, the `stores` read verbs, `memories`, `logs`, `migrations`, `maintenance status`, `db integrity` — never touches the lock and is safe alongside a running instance.

**An older CLI does not write to an instance that a newer Quilltap has opened.** A writer claims the lock and then compares its own version with the newest one the instance records (`instance_settings.highest_app_version`), as the server does before it starts. When the CLI is older, `db sql` with a statement that changes data (its preview too), `db repl --write`, `db optimize --write` and `maintenance run --write` exit 7 (`VERSION_TOO_OLD`, with `{ cliVersion, instanceVersion }` in `error.details`) and change nothing. There is no flag to go on anyway: run the command with that version, `npx quilltap@<version>` (a development version may not be on npm; then use the CLI in its own checkout). Reads work, and so do `db backup` and `instances restore-key`. An instance that records no version is allowed. A main database that is there and cannot be read is not: the command exits 1 (`DB_OPEN_FAILED`), also when it was to write to one of the other two.

### When a lock counts as held

The server and the CLI's writers decide the same way, case for case; one table of cases is tested against both.

- **The recorded PID is alive on this machine and looks like Node or Quilltap.** The lock is held, under any hostname and however old its heartbeat. On a Mac whose reported hostname has changed, that process is the running server, and a heartbeat can be old while it is asleep or busy.
- **The lock was written on this machine, under the hostname it reports now, and its process is gone.** The lock is stale at once, and the next writer (a server starting, `db sql … --write`, `db optimize --write`, `maintenance run --write`, `restore-key`) claims it.
- **The lock was written under this hostname, and its PID is alive but is not Node or Quilltap** — typically a crash, after which the PID went to some other program. The lock is held only until its heartbeat is **five minutes** stale, then claimed like any other stale lock. `lock status` calls it SUSPECT until then.
- **The lock was written under another hostname** (a Docker container, another machine sharing the folder, or a Mac whose reported hostname has changed) and its PID cannot be confirmed here. The heartbeat decides: the lock is held until its heartbeat is **five minutes** stale.

The server writes the heartbeat every minute. If it cannot (permissions, a full disk, a synced or network volume refusing the rename), its log says so with a warning at the first failure and an error from the third in a row, because a heartbeat that stops lets the lock go stale under a live server.

`lock status` and `lock clean` are more cautious than a writer. They treat any lock with a fresh heartbeat as active, even when its process is gone, and `lock clean` will not remove it until the heartbeat is five minutes stale. Cleaning a *live* instance's lock is much the worse failure.

```bash
quilltap lock status                 # Who holds it, and how old the heartbeat is
quilltap lock clean                  # Remove a lock whose heartbeat has gone stale
quilltap lock override --dry-run     # What override would remove
quilltap lock override --write       # Remove it whatever its verdict
```

`lock status` shows the heartbeat age, which is the tell. `lock clean` says so explicitly rather than muttering about liveness, because that arm is only reached once the PID check has come back dead:

```
Lock heartbeat is still fresh (82s ago). Cannot clean.
A lock counts as held until its heartbeat is 5 minutes stale, even if its process has gone.
Wait it out, or force it with `quilltap lock override --write`.
```

When a live process really does hold the lock, it refuses with "Lock is held by a live Quilltap process" instead.

**`lock override` exists and is almost never the right answer** — it defeats the protection the lock provides. Reach for `lock status` first. It is destructive, so it needs `--write`: without it, it shows the lock and what it would remove and changes nothing. With it, it removes the lock whatever the verdict, and says which it overrode: a stale lock plainly, a held one (`active` or `suspect`) with a warning that its holder may still be writing.

Claiming a stale lock is exclusive. A writer (or a server starting) first creates a short-lived claim file beside the lock, `quilltap.lock.claim`, then checks that the lock is still the stale record it saw, replaces it, and removes the claim file. If two processes go for the same stale lock at once, one gets it and the other is refused. A process that finds a claim file in place waits a moment and looks again; a claim file left behind by a crash is removed once it has sat untouched for five seconds. A server that is locked (waiting for its passphrase after an auto-lock) still holds the lock, and `lock status` reports it as held.

`lock clean` and `lock override` remove the lock under the same claim mutex (`quilltap.lock.claim`) the server takes when it claims one, re-reading the lock inside it. If another process holds the mutex, or the lock changed since it was judged, they leave it alone and exit 5; run `lock status` and try again. A refusal because the lock is held is exit 5 too, and `lock status --json` gives the lock's state, holder, address (`host`, null when the lock records none), port and heartbeat as `data`.

When the server itself refuses to start over a held lock, its message names the remedies that work on that lock — wait for the heartbeat to go stale, stop the holder, or `lock override` — and not `lock clean`, which refuses every lock the server does.

### A damaged lock file

A crash or power loss while the lock is being created can leave `quilltap.lock` empty or half-written. The server claims such a file at start-up, with a warning in its log, once the file has sat untouched for five seconds. The CLI's writers refuse it and say it is corrupt; `quilltap lock clean` removes it (also only after those five seconds, in case another process is still writing it). A lock file that exists but cannot be read at all, for example because of its permissions, is never claimed or removed: fix the permissions, or delete the file yourself once nothing is using the instance.

## Document Stores (Scriptorium)

`quilltap stores` exposes the document-store machinery from the command line. Read-only verbs open the mount-index DB directly and work without the server; write and pipeline verbs talk to the running server via `/api/v1/mount-points/[id]`, for every kind of store. When the server is down they change nothing and exit with status 6 (`SERVER_UNREACHABLE`), asking you to start Quilltap first.

```bash
# Read
quilltap stores list                              # All mounts (the frozen column: read, never written; `enabled: false` in the JSON)
quilltap stores show <mount>                      # One mount, with counts
quilltap stores files <mount> [--folder <path>]   # Flat file list for a mount
quilltap stores ls <mount> [path] [--links]       # POSIX-flavoured listing (alias: dir)
quilltap stores ls <mount> [path] -R --sort time -r  # Recursive, grouped by folder, sorted by time and reversed
quilltap stores tree <mount> [path]               # ASCII tree of a folder hierarchy (--depth, --max-nodes, --long)
quilltap stores read [--rendered] <mount> <path>  # File contents → stdout
quilltap stores export <mount> <outputDir>        # Mount → directory
quilltap stores find <pattern>                    # Substring match on file names (--mount, --ext, --type, --limit)
quilltap stores which <file|sha256>              # Where these exact bytes are already stored (every store; --uri)
quilltap stores grep <pattern>                    # Substring match on each file's text (--mount, --ignore-case, -l, --max, --context)
quilltap stores status                            # One row per store: extraction + embedding counts (--mount or --top for the oldest pending/failed files)
quilltap stores docker-mounts                     # Bind mounts filesystem stores need under Docker (--format args, or --json)

# Server-required
quilltap stores scan <mount>                                    # Trigger a rescan
quilltap stores reindex <mount> [path] [--force]                # Re-extract + re-chunk
quilltap stores embed <mount> [path] [--force] [--wait]         # Enqueue embedding jobs
quilltap stores grep --semantic [--top N] [--threshold 0..1] <query>  # Embedding search over indexed chunks
quilltap stores write [--force --write] [--base64] <mount> <path> [file | --content <text>]  # File, text or stdin → mount
quilltap stores read [--rendered] [--base64] <mount> <path>       # File contents → stdout
quilltap stores delete <mount> <path> [--dissociate] --write    # Idempotent delete (destructive); a file in use is refused
quilltap stores mkdir <mount> <path>                            # Idempotent folder create
quilltap stores move <srcMount> <srcPath> <dstMount> <dstPath>  # Move (hard-link when possible)
quilltap stores copy [--force --write] <srcMount> <srcPath> <dstMount> <dstPath>
quilltap stores link <srcMount> <srcPath> <dstMount> <dstPath>  # Hard-link (server-required; no byte copy)
quilltap stores rmdir <mount> <path> --write                    # Delete an empty folder (server-required)
quilltap stores mvdir <mount> <fromPath> <toPath>               # Rename/move a folder (server-required)
```

`ls` flags: `--recursive` / `-R` lists every file below the path, grouped by folder; `--sort name|time|size|links` (default `name`) with `--reverse` / `-r` to flip it; `--links` lists the other mount/path entries under each file that has more than one hard link. `tree` takes `--depth N` (default 20), `--max-nodes N` (default 1000) and `--long`, which is accepted but reserved — it does not yet add columns.

A frozen folder store whose folder no scan has finished (it came from an import or a restored backup, or was frozen before its first scan ended) is not read: `read` and `export` exit 7 (`CONFLICT`) for a file in its folder, and `grep` passes it over. `stores show` says so. Unfreeze it in the Scriptorium and let the scan finish.

Mount arguments accept the mount name or a UUID. Names match as they do in the app: case-insensitive for every letter, accented ones included, with surrounding spaces ignored. Ambiguous names (two stores whose names match that way) print candidates and exit 4; an unknown store exits 3. A renamed store still answers to a name it used to carry (the `formerNames` column), with a note on stderr saying which store was found, until another store takes that name; the UUID is the reference that never changes; `scan` takes a name too. `--json` gives the envelope from every verb. For `read`, `data` is `{ store, path, fileType, source, rendered, encoding, content }` (a binary file's `content` is a BLOB, so add `--blobs base64` for its bytes). A text file on disk that is not valid UTF-8 (one saved as Latin-1, say) is given as binary too, `encoding: "binary"`, so no character is lost. With `--rendered` it is given as text, with U+FFFD for each character that could not be read, and then `data` has `notUtf8: true` and there is a `NOT_UTF8` warning (on stderr in text mode). For `export`, `data` is a summary of the files written and skipped. `find` is a list (`--limit`, default 50, was 100; `--offset`, `--all`). `reindex`, `embed`, `link`, `rmdir`, and `mvdir` refuse to run without a reachable server. `delete` and `rmdir` are destructive, and so are `write` and `copy` with `--force` (they replace a file): each needs `--write`, and without it says what it would remove or replace and changes nothing (exit 2 off a terminal, `Apply?` on one, 0 with `--dry-run`). A `write` or `copy` without `--force` never replaces anything and needs no `--write`. `docs` is a permanent second name for `stores`. The server verbs find the server as in [Finding the server](#finding-the-server): `--server-url`/`QUILLTAP_URL`, `-p`/`--port`, else the port in the instance's lock; no port is guessed. `grep --semantic` goes through `POST /api/v1/mount-points?action=semantic-search`, because the embedding provider lives in the server; it defaults to `--top 20`, `--threshold 0.5`.

### Addressing documents with `qtap://` URIs

Anywhere a verb takes a positional `<mount> <relativePath>` pair — `read`, `write`, `delete`, `mkdir`, `ls`/`dir`, `tree`, `files`, `move`, `copy`, `link`, `rmdir`, `mvdir` — you may pass a single `qtap://…` URI in its place:

```bash
quilltap stores read qtap://notes/today.md
quilltap stores move qtap://drafts/foo.md qtap://notes/2026/foo.md
quilltap stores grep --mount qtap://notes/ "TODO"
quilltap stores find --uri Manifesto
```

The URI authority is matched name-first, then UUID, then a former name — the same rule as a bare `<mount>` (`qtap://<store name>/…` or `qtap://<uuid>/…`). The addresses the CLI prints (`--uri`, and the `uri` field in `--json`) use the store's name unless that name is ambiguous or is `self`, `project` or `general` in any case; such a store is printed by its UUID, because the server reads `qtap://Project/…` as the project scope. Two-target verbs (`move` / `copy` / `link` / `mvdir`) take either two `qtap://` URIs or the four legacy positionals; `find` and `grep` take one via `--mount`.

**CLI limitation:** the CLI addresses document stores only. `qtap://self/…` needs a character context, and there is none at a shell prompt, so it is rejected with guidance; `qtap://project/…` and `qtap://general/…` are likewise not CLI-addressable — pass a store name or UUID instead.

**Emitting URIs:** `--json` output for `find`, `grep`, `ls`, `files`, and `tree` carries a `uri` field on every row or node. `--uri` switches the text output of `find`, `grep`, and `files` to show the canonical `qtap://` URI as the locator (name form, UUID when the store name is ambiguous).

### `--base64` flag

`write --base64`: reads the source bytes and sends them to the server via `PUT /api/v1/mount-points/{mountId}/files/{path}` with `{content: <base64>, encoding: "base64", force}`. This is the portable path the file browser uses and handles arbitrary binary files cleanly. Like the default write, it refuses to replace an existing file (`DEST_EXISTS`, exit code 7) unless `--force` is given. A database-backed store converts bitmap images to WebP, so the file lands at a `.webp` path with the WebP's checksum; the CLI reports the stored path and does not treat the different checksum as an error, and the existing-file check applies to that stored path. A lossless WebP of 512 KB or more is re-compressed under the name it already has, so the path alone does not show a conversion: the CLI goes by the `converted` field in the server's answer, and only when an older server leaves it out does a different stored path count as one. A different checksum without a conversion is an error (`ERROR`, exit code 1). The default write, `copy` and `move` judge the checksum in the same way. With `--json`, `write` reports a conversion as `transcoded`, and `copy` and `move` as `converted`. Server-required; the direct filesystem fallback is not available with this flag.

`read --base64`: fetches raw bytes via `GET /api/v1/mount-points/{mountId}/files/{path}?encoding=base64` and emits the decoded bytes to stdout, suitable for binary round-trips. Server-required.

### `delete`

`delete` calls `POST /api/v1/mount-points/{mountId}?action=delete-file` with `{path}`. A file that a character uses as a portrait or chat avatar, that is attached to a message, or that is your profile picture, is refused: nothing is deleted, the error names the uses, and the exit code is 7 (`CONFLICT`). `error.details` then has `code: "FILE_HAS_ASSOCIATIONS"` and the uses in `associations`: `{ characters: [{ id, name, usage }], messages: [{ chatId, chatName, messageId }] }`, with `profile: true` when it is your profile picture. `--dissociate` clears those uses and deletes the file.

### `link`, `rmdir`, `mvdir`

**`link` vs `copy`:** `stores link` makes two addresses into one document — it shares the content row *and* enrols both link rows in a `linkGroupId`, so a later write through either path repoints both and re-chunks the sibling. `stores copy` produces an independent document that merely shares a deduplicated content row until the first write. The `links` column in `ls` counts group members, not rows that happen to share identical bytes.

`link` calls `POST /api/v1/mount-points/{srcMountId}?action=link-file` with `{sourcePath, destMountPointId, destPath}`. Creates a true hard link with no byte copy; the server reports back a `strategy` field. Errors: `DEST_EXISTS` (exit 7), `UNSUPPORTED` (cross-storage or cross-device; exit 2), `SOURCE_NOT_FOUND` (exit 3).

`rmdir` calls `POST /api/v1/mount-points/{mountId}?action=delete-folder` with `{path}`. Fails with a clear message if the folder is not empty (`NOT_EMPTY` / `CONFLICT`).

`mvdir` calls `POST /api/v1/mount-points/{mountId}?action=move-folder` with `{fromPath, toPath}`. Fails with exit 7 if the destination already exists (`DEST_EXISTS`). `rmdir` on a folder that is not empty exits 7 (`CONFLICT`).

### Docker binds

`quilltap stores docker-mounts` reports the bind mounts an instance's filesystem and Obsidian stores need in order to be reachable inside a container. Binds are **path-identical** (`-v /host/vault:/host/vault`), so the `basePath` recorded in the database resolves the same inside and out. A frozen store is bound too, because it is still read; one that came from an import and was never opened is not. Stores sharing a path collapse to a single bind, paths nested inside another bind are dropped, and a path that does not exist is **skipped** rather than handed to Docker to fabricate as an empty directory. It warns about macOS paths outside Docker Desktop's default shares and about a Linux uid mismatch, and refuses on Windows, where path-identical binds are not possible. `--format args` puts only the flags on stdout and all advice on stderr, which is what makes it pipeable into a `docker run`.

## Sync a Store to a Directory

`quilltap stores sync <store|qtap://store/> <path>` mirrors a **database-backed** document store and a directory on disk in both directions. Edit a file in your own editor and the next run carries it into the store; edit it in the Scriptorium and the next run carries it out.

```bash
quilltap stores sync Lore ~/Documents/lore --dry-run   # plan only
quilltap stores sync Lore ~/Documents/lore             # apply
quilltap stores sync Lore ~/Documents/lore --prefer disk
```

```text
--dry-run             Plan and print; change nothing on either side
--direction <which>   both (default), to-disk, or to-store
--prefer <which>      Which side wins when contents differ: newer (default;
                      a conflict stays one), store or disk (also settle
                      conflicts)
--no-delete           Never propagate a deletion
--no-manifest         Ignore .quilltap-sync.json (first-run rules every time)
--json                The plan and results as the envelope's data
-p, --port <n>        Server port (global; default: the instance lock's; never guessed)
--server-url <url>    The server's address (global; also QUILLTAP_URL)
-i, -d, --passphrase-file
                      The global instance flags (they resolve <store>, and find
                      the server's port in the instance's lock)
```

Compares by SHA-256 first and modification time second, so equal bytes with unequal clocks are re-stamped rather than re-copied. The side that changed wins; when both changed since the last run, or one edited what the other deleted, it is a `conflict` and nothing happens. The manifest keeps the last agreed state of a conflicted path, so every run reports it until it is settled: by making the two sides the same, or with `--prefer` (which copies a deleted file back from the side that has it, and never deletes an edited one). After a content action both sides carry the winner's `lastModified` and the **older** of the two `createdAt`s. Deletions propagate only when `.quilltap-sync.json` — a manifest the verb keeps in the directory — proves the entry was there at the last run; on a first run an entry present on one side is created on the other, never deleted.

Files and folders whose names begin with a dot are **invisible in both directions**, the manifest being the one exception. A binary's description travels as `<file>.description.md` beside it. Bytes are preserved verbatim: a `.png` pushed from disk stays a `.png`, unlike a Scriptorium upload. Chunks and embedding vectors are never touched by the sync — the store's own post-write hooks re-index.

A path that is on disk but could not be read (no permission, or a text file or description that is not valid UTF-8) is never taken for a deletion: it and everything beneath it stay as they are on both sides, and it is reported as a failed `skip`. Symbolic links and excluded files are left alone too, and two names that differ only by case are a `conflict`. A deleted folder whose copy on the other side still holds something the sync ignores or leaves alone (a `.DS_Store`, say) is not removed: its other files are deleted, and the folder is a `skip` that names what is in the way, which is not a failure. If the target directory, or the store's own list, cannot be read whole, the run is refused and nothing changes.

Exit codes: `0` clean, `1` error, failed action or unreadable path, `7` unresolved conflict (`SYNC_CONFLICT`) or a store the server refuses right now (`CONFLICT`: frozen when the run would change it, being converted or scanned, a sync already running, or a folder that holds another store's manifest), `2` a mistake in the command line or a store that is not database-backed, `3` an unknown store, `4` an ambiguous one, `6` no server; `--dry-run` uses the same codes. Under `--json` a failed or conflicted run's report is `error.details`. Report lines go to stdout, warnings and the summary to stderr.

Server-required (as `docs write` already is for database stores), and the path is resolved **on the server** — under Docker it must sit inside a bind mount (`quilltap stores docker-mounts`). Refused for a filesystem or Obsidian store (one pointed at its own `basePath`), an archived character's vault, a store that is mid-conversion or mid-scan, a frozen store unless the run only reads it (`--direction to-disk`, or `--dry-run`), a second concurrent run, and a manifest belonging to another store. A sync that has begun to change files finishes, also when the store is frozen meanwhile.

A character vault's **keystone files** — `properties.json`, the five required `.md` files, and `Wardrobe/instructions.md` — are never deleted from the store by a sync. The planner reports a `conflict` instead.

## Memories

`quilltap memories` exposes the same Commonplace Book that each character carries — searchable, sortable, graphable. All verbs open the main encrypted DB read-only; the three that change anything (`maintain`, `validate --repair --write`, `keystone --write`) ask the running server to do the work.

```bash
quilltap memories ls                                                   # All holders, default sort: reinforcedImportance DESC
quilltap memories ls --character Lorian --sort created --limit 10      # One holder, newest first
quilltap memories find "concrete examples"                             # Substring match on summary (--in content|both)
quilltap memories grep -I --max 3 --context 1 "concrete examples"      # Pattern search inside content, with snippets (-I/--ignore-case)
quilltap memories grep -l "concrete examples"                          # Matching memory IDs only, one per line (--paths-only)
quilltap memories show <id|prefix> [--depth N] [--no-related]          # Full record + related-memory neighbourhood
quilltap memories tree <id|prefix> [--depth N] [--max-nodes N]         # ASCII walk of the bidirectional related-memory graph
quilltap memories status [--character <name|id>]                       # Per-holder rollup, maintenance ledger + dangling-edge check
quilltap memories validate [--character <name|id>] [--list]            # Graph health check; exit 8 if any dangling link remains
quilltap memories validate --repair [--write]                          # Rehearse (or, with --write, apply) the server's graph repair
quilltap memories keystone <id|prefix> [--off] [--write]               # Rehearse (or, with --write, apply) marking a keystone — a standing fact
quilltap memories grep "the argument" --semantic --character Lorian    # Embedding search (server required, one holder)
quilltap memories maintain --character Lorian --dry-run                # Rehearse every maintenance phase (server required)
quilltap memories maintain --character Lorian --phases consolidate     # Queue a consolidation-only maintenance job
quilltap memories maintain --character all [--phases demote,retire]    # Queue maintenance for every character
```

Shared filter flags apply to `ls`, `find` and `grep` (`status` and `validate` take `--character` only): `--character`, `--about` (with `self` / `none` shortcuts), `--source` (AUTO / MANUAL / CONSOLIDATED), `--tier` (hot / cold; both by default, cold rows are starred in the `src` column), `--keystone` (keystones only; a keystone's summary is prefixed `◆` in tables, and `show` prints a `Keystone:` line), `--chat` (with `none` for manual entries), `--project`, `--since` / `--until` (an ISO date or date-time, `now`, `today`, `yesterday`, or a span back from now such as `30m`, `12h`, `7d`, `2w`; anything else exits 2 with a message), `--min-importance`, `--min-reinforced`, `--has-embedding` / `--no-embedding`. Sort flags (`--sort reinforced|importance|created|accessed|reinforcement-count|links`, plus `-r` / `--reverse` to flip it, `--limit N` (default 50) and `--full-titles` to stop chat titles being truncated to 32 characters) apply to `ls`, `find`, and `grep`. `grep -I` / `--ignore-case` matches case-insensitively; `-i` is `--instance` here as everywhere. `grep -l` / `--paths-only` prints only the IDs of matching memories, one per line. A word a verb does not take (`memories ls extra`), or a flag it does not take, exits 2. Names accept fuzzy substrings; an unknown name exits 3 and an ambiguous one prints candidates and exits 4. `--json` is supported by every verb; `ls`, `find` and `grep` are lists (`--offset`, `--all`, and `page` in the envelope). Without `--character`, `status` prints one summary row per holder, in text and in `--json` alike (`{ holder, total, auto, manual, hot, cold, digests, missingEmbeddings, danglingEdges, lastJob }`); name a character for the full report. `validate` is `status`'s terse twin — read-only; it counts dangling `relatedMemoryIds` edges, dangling `consolidatedFrom` members (digests naming notes that are gone), dangling `supersededById` pointers, and rows with no embedding. It exits 8 if any dangling link remains (a missing embedding only warns; under `--json` the report is then `error.details`), and `--list` prints the offending IDs. `grep --semantic` defaults to `--top 20`, `--threshold 0.5`, and scopes to **one holder at a time**: `--character all` is rejected. The legacy `quilltap db memories --character <name>` verb remains, now with `--tier hot|cold` (rows with no tier count as hot).

Verbs that call the server (`grep --semantic`, `status`'s ledger, `maintain`, `validate --repair`, `keystone --write`) find it as in [Finding the server](#finding-the-server): `--server-url`, `--port`, else the port in the instance's lock; no port is guessed. `status --character` without a server warns (`NO_SERVER`) and reports the rest.

`maintain` runs the memory maintenance job by hand: `fold-near-duplicates`, `consolidate`, `demote`, `retire`, `mirror`, always in that order. `--character <name|id|all>` is required (`all` is every character you own); `--phases a,b,…` picks a subset (checked by the server, which answers an unknown name with a 400; naming `consolidate` brings `mirror` along, since the Commonplace mirror follows consolidation). The CLI resolves the character locally and asks the running server — the model, the embeddings and the only database writer live there. With `--dry-run` the server rehearses the run and writes nothing: the CLI prints each phase's status (ran / skipped, and why), then the fold groups, the consolidation clusters (member notes, proposed digests, standalones, contradictions, run stats), the demotion arithmetic (cap, hot total, demotable, protected, excess, demoted), the retire count and the mirror subjects. A dry run over `all` gives one table row per character and may not include `consolidate` (each would call the model). Without `--dry-run` the server queues one `MEMORY_MAINTENANCE` job per character and the CLI prints the job ids; manual runs ignore the master `enabled` switches. `--max N` caps clusters consolidated (`maxClustersPerRun`, 1–1000; a dry run defaults to 10, at most 40), `--threshold 0..1` overrides the cluster similarity (neural embedding profiles), `--cap N` overrides the hot-row cap for demotion (100–100000). `--json` puts the API payload in `data`. There is no `consolidate` verb any more: use `maintain --phases consolidate`.

`validate --repair` asks the running server to repair what `validate` finds. Without `--write` it is a dry run that prints what would be repaired and changes nothing; with `--write` the server scrubs dangling `relatedMemoryIds`, `consolidatedFrom` and `supersededById` links and queues embedding jobs for rows with none (up to 2000 per run; it needs a default embedding profile). As with `characters archive`, the write runs inside the server, which holds the instance lock, so the server must be up. `status` also shows the character's maintenance ledger — when each phase last ran and whether the last demotion was effective — when it can reach the running server, and the last three maintenance job rows either way.

## Memory Extraction Dry-Run

`quilltap dev memory-diff <chatId>` is a diagnostic that dumps a chat's existing memories and dry-runs re-extraction against it **without writing anything** — useful for seeing how an extractor change would land on a real conversation.

```bash
quilltap dev memory-diff <chatId> --instance Sandbox         # Report to the current directory
quilltap dev memory-diff <chatId> --out /tmp/diff --concurrency 8
```

Needs a running server to reach the extraction pipeline, found as in [Finding the server](#finding-the-server): name its instance with `--instance`/`--data-dir` and the port is read from its lock, or pass `--port`/`--server-url`. The answer streams; only the wait for it to start has a time limit. `--out <dir>` sets the report destination (default: cwd); `--concurrency N` bounds parallel turns (default 4, max 32).

The dry run is the live pipeline with nothing written: every turn, then both fold passes (`other-fold`, `episode-fold`) over the history a regenerate would rebuild, autonomous rooms included. Each re-extracted candidate records `extractionPass` and `decision` — what admission would do with it (`insert`, `reinforce`, `absorb`, …). Admission embeds each candidate to decide, so a dry run makes embedding calls.

## Recall Replay

`quilltap dev recall-replay <chatId>` replays a turn's memory recall against the running server and prints the candidate table twice — the pre-overhaul ranking vs. the episodic (retrospective / time-window / entity-anchored) ranking — with cosine, blend, every multiplier fired, and head selection per row. Read-only; used to tune the recall constants against real "the character forgot" turns.

```bash
quilltap dev recall-replay <chatId>                 # Replay the last turn
quilltap dev recall-replay <chatId> --turn 42       # Replay at interchange 42 (its own clock)
quilltap dev recall-replay <chatId> --json          # Raw JSON for scripting
quilltap dev recall-replay <chatId> --memory-budget 4000  # Budget-sized dynamic head
quilltap dev recall-replay <chatId> --turn 42 --json > t42.json
quilltap dev recall-replay <chatId> --turn 42 --signals-from t42.json --as-of \
  --tuning '{"boostGateAbs":0.45,"boostGateMargin":0.15,"boostGateRamp":0.1}'
```

Flags: `--turn <n>` (default: last), `--char <characterId>` (default: first LLM-controlled participant), `--limit <n>` (default: the larger of 25 and the new path's head size + 10), `--memory-budget <tokens>` (positive integer; the new path's selected rows then follow the budget-sized dynamic head, which scales with the model's memory budget, while the old path keeps the historical fixed 5-entry head; each path header prints its head size), `--instance <name>` / `--data-dir <path>` (find the server's port, see [Finding the server](#finding-the-server)), `--port <n>` (default: from the instance lock), `--json`.

Tuning and comparable runs:

- `--tuning '<json>'` / `--tuning-file <path>` — retuning constants for the new path only (the old path stays the reference): `boostGateAbs`, `boostGateMargin`, `boostGateRamp` (relevance gate on boosts), `boostCap`, `freshBypassesGate`, `windowBypassesGate`, `multipliers` (`{ "freshEvent24h": 1.3, … }`), `specificAnchors`, `anchorMinHits`, `anchorOrder`, `backgroundReserve`, `innerCircleShare` (share of the frozen archive the group inner circle may take, default `0.333…`), `innerCircleAllowance` (digests per circle member by tier, tightest group first, default `[3, 2, 1]`). Unknown keys are rejected. The header's `Tuning` line shows what is active.
- `--signals-from <replay.json>` — reuse the signals saved in an earlier `--json` replay of the same chat and turn (the envelope, or a replay saved before 4.17). The distillation is a cheap-LLM call and words the same turn differently each time, so runs you mean to compare should share it.
- `--as-of` — search only memories created before the turn's opening message, with weights decayed to the turn's own clock: the corpus as it stood then. The header's `Harness` line shows the cutoff and how many later memories were left out.

The server memoises the replay's embeddings by text until it restarts, so repeat runs embed identical vectors.

After the two tables the replay prints:

- **TEXT FALLBACK** — what the new path returns with no usable vector (the text strategy over the same question).
- **STAGE TRACE** — one line per recall stage: `query` (distilled or pinned, embedding calls), `gather` / `hydrate` / `score` / `select` for the head search (pool size, floor, window mode, expansion, the cut), and `assemble` per pool (what the archive held and its budget cut, how many pool rows the archive removed from the head, what the inter-character section took and skipped as already delivered).
- **Ring** — the anti-repetition ring the replay ranked under: the one in force at that turn, rebuilt from the `[Recall:ring]` lines each reply's `debugMemoryLogs` carries, or the chat's current ring for a chat older than those records.

`--json` adds `fallbackPath`, `trace`, `pools`, `ring` and `ringSource` to the result.

## Anchor Probe

`quilltap dev anchor-probe <characterId>` measures whether the episodic anchor line embedded with each memory suppresses reinforcement at admission. It re-embeds the character's most recent memories with and without the anchor line, compares each against older rows, asks admission's own decider (the same subject, kind, source and date-guard rules a new memory meets) what it would do each way, and reports how many rows would fold into an older one and how many would be absorbed as near-duplicates, plus a per-row table (rows that would fold only without anchors are highlighted). Read-only, but it costs embedding calls (roughly up to 7 per sampled row).

```bash
quilltap dev anchor-probe <characterId>             # Sample the 50 most recent memories
quilltap dev anchor-probe <characterId> --limit 20  # Smaller, cheaper sample
quilltap dev anchor-probe <characterId> --json      # Raw JSON for scripting
```

Flags: `--limit <n>` (1–200, default 50), `--instance <name>` / `--data-dir <path>` (find the server's port, see [Finding the server](#finding-the-server)), `--port <n>` (default: from the instance lock), `--json`.

### Finding the server

`dev memory-diff`, `dev recall-replay`, `dev anchor-probe`, the `memories` verbs that call the server, the `stores` verbs that need it, `stores sync`, `characters archive` / `rehydrate` / `export` (a live character), `plugins link` / `unlink` (the reload), `plugins ls` / `check` / `upgrade`, `status` and `doctor` call a running server over HTTP, all through one client (`lib/cli/server-client.js`). It looks in this order:

1. `--server-url <url>` (a global flag), else the `QUILLTAP_URL` environment variable.
2. `--port <n>` / `-p` (global): `http://localhost:<n>`, or the address in the instance's lock when that lock is live and records the same port.
3. The resolved instance's lock (`<instance>/data/quilltap.lock`, fields `host` and `port`; both shown by `quilltap lock status`), when a live server holds it and it records a port. `host` is the address the server listens on: one started with `--host 192.168.1.20` is called at that address, and one on `127.0.0.1` or on every address at `localhost`. A lock without a `host` (a server older than 5.0.1) means `localhost`; use `--server-url` if that does not reach it.

Otherwise there is no server, and **no port is guessed**, even when no instance was named: 3000 is only `quilltap start`'s default listen port. A command that needs the server exits 6 (`SERVER_NOT_RUNNING`), naming the instance, why its lock names no server, and the command that starts it. A command for which the server is optional (`memories status`, the plugin reload) carries on with a `NO_SERVER` warning.

Before its first request in a run the client asks `GET /api/v1/system/status` (five seconds) and compares the `pid` and `startedAt` it reports with the instance's lock record:

| Outcome | Result |
|---|---|
| they match | identity `confirmed` |
| they differ, or a named instance has no lock | exit 6, `WRONG_INSTANCE` |
| 404 (a server older than the endpoint) | identity `unsupported`, an `IDENTITY_UNCHECKED` warning, the call proceeds |
| the server reports no lock while unlocked (still starting, or a development server after a hot reload) | identity `unchecked`, an `IDENTITY_UNCHECKED` warning, the call proceeds |
| no lock can be read here and no instance was named (a remote `--server-url`) | identity `unchecked`, a warning, the call proceeds |
| `locked: true` with no lock (waiting for its passphrase) | exit 6, `SERVER_LOCKED`: unlock it first |
| something that is not Quilltap answers | exit 6, `WRONG_INSTANCE` |
| nothing answers | exit 6, `SERVER_UNREACHABLE` (for a lock-found server: "held by a running server … but nothing answered") |

Each request has a time limit (30 seconds by default; longer for work that takes minutes, such as `stores sync`, `reindex`, `embed`, `scan`, an archive or an export, and `memories maintain`; `dev memory-diff`'s stream is limited only until it starts). A request that gets no answer in time exits 6. HTTP failures map as the [exit-code table](#output-and-exit-codes) says. Giving both `--instance` and `--data-dir` is an error. `--passphrase-file` (and the older `--passphrase`) is a global flag, so every command takes it; `dev recall-replay` and `dev anchor-probe` ignore it. Locks written before the `port` field existed carry no port, so restart the server once to record it.

### Status and doctor

```bash
quilltap status --instance Sandbox                 # instance, lock, server, CLI version
quilltap status --json --instance Novel
quilltap doctor --instance Sandbox                 # every check, ok / warn / FAIL / skip
quilltap doctor --json --instance Novel
```

`status` reports the instance (`name`, `dataDir`, how it was chosen), its lock (`state`, `pid`, `port`, `startedAt`, `heartbeatAgeSeconds`, `environment`), the server the lookup above finds (`url`, `source`, `reachable`, `identity`: `confirmed` / `unsupported` / `unchecked` / `wrong-instance` / `locked`, `version`, `uptimeSeconds`, `ready`, `locked`, and `problem`, the error a server command would have stopped with), or `server: null`, and the CLI's version. It exits 0 whatever it finds.

`doctor` runs these checks, each `{ id, status: ok|info|warn|fail|skip, message, hint }`, and changes nothing (databases are opened read-only; nothing is prompted for under `--no-input`):

| Check | ok / info / warn / fail |
|---|---|
| `node` | fail below `engines` (Node 24) |
| `instance` | fail when it does not resolve or its data directory is missing |
| `native-driver` | fail when the SQLite driver does not load |
| `key` | fail when `.dbkey` does not open; skip when it needs a passphrase none gave; warn when there is none beside existing databases |
| `databases` | each of the three opens read-only and answers `SELECT count(*) FROM sqlite_master`; fail otherwise (the hint names `db integrity`); warn when there are none yet |
| `lock` | `stale` and `suspect` warn (hint `lock clean`), an unreadable lock fails |
| `server` | when a server is found: fail unless it answers and is confirmed; warn when its identity cannot be checked; skip with none |
| `versions` | warn when `instance_settings.highest_app_version` is newer than the CLI, or the running server's version differs |
| `migrations` | info when this CLI's migration list has any not recorded as applied: the server records only the migrations it runs, so some may have been checked at a start and had nothing to do |
| `cloud-files` | macOS: fail when a database file is evicted (hint `file-verify`) |
| `disk` | warn below 1 GiB free on the instance's disk |

Any `fail` exits 8 (`PROBLEMS_FOUND`) with the report (`{ checks, summary }`, the summary counting `ok`, `info`, `warn`, `fail` and `skip`) as `error.details`; otherwise the report is `data`.

## Chats, characters, settings, jobs and profiles

Read verbs for what an instance holds. Each reads the databases on read-only connections, so it works with the server running or stopped, and changes nothing (`chats export --out` writes the file you name, so `--read-only` refuses it). Names match with the server's fold, so case does not matter outside ASCII either (`émile` finds Émile). Lists take `--limit`, `--offset` and `--all`; the default is 50 (`chats show`: 20).

```bash
quilltap chats ls [query] [--character <name>] [--project <name>] [--type salon|help|autonomous|brahma|calliope] [--since <time>]
quilltap chats show <chat> [--staff | --all-rows] [--all-swipes]          # 20 newest, printed oldest first; --limit 0: the card alone
quilltap chats grep <phrase> [--chat <chat>] [--character <name>] [--project <name>] [--since <time>] [--until <time>] [--staff | --all-rows] [--all-swipes] [--by-chat]
quilltap chats export <chat> [--format md|txt|json] [--out <file>] [--staff | --all-rows] [--all-swipes]

quilltap characters ls [query] [--archived]
quilltap characters show <name|id> [--vault]               # --vault: only the vault store's name, for "stores"
quilltap settings get [key]
quilltap jobs ls [--status S[,S]|all] [--type <type>] [--since <time>]   # default: everything but COMPLETED
quilltap jobs show <id|prefix>
quilltap profiles ls [--kind chat|image|embedding]
```

**Which messages count.** `chats show`, `grep` and `export` read what the characters and the user said by default: the rows the message search index holds (`type = 'message'`, role USER or ASSISTANT, no Staff sender, no announcer). `--staff` adds the Staff's lines and announcements; `--all-rows` adds every row (tool results, SYSTEM lines, the `type = 'system'` bookkeeping events). The rule is the server's `chatMessageVisibilitySql`, from the CLI's core bundle. A regenerated reply counts once, as the variant the Salon shows (the highest `swipeIndex` of its swipe group, the server's `chatMessageLiveSwipeSql`); `--all-swipes` reads every stored variant. Each message is `{ id, createdAt, speaker, role, kind, content }`: `speaker` is the character's name, the Staff member's or announcer's display name, or `user` for a USER row with no seat; `kind` is `message`, `staff`, `tool` or `event`.

**`chats grep`.** At the default level it asks the full-text index with the server's own query plan (`buildFtsMatchExpression`) and re-applies the visibility rule to the joined row, as the Salon's search does: whole words and word prefixes, accents and case folded, several words as one phrase. A phrase with no token of two or more characters, and `--staff` / `--all-rows` (which reach rows the index does not hold), scan the decoded text with `LIKE` instead: substring matching, slower, with a `SCAN` warning that gives the row count and `page.total` null. Each hit is `{ chat: { id, title }, message: { id, createdAt, speaker, role, kind }, snippet }`; with `--by-chat`, `{ chat, hits, lastHitAt }`. Snippets come from the server's `createSnippet`.

**Data shapes.** `chats ls`: `{ id, title, chatType, messageCount, lastMessageAt, project, participants: [{ name, controlledBy }] }` (removed seats left out). `chats show`: `{ chat: { id, title, chatType, participants: [{ name, controlledBy, connectionProfile }] }, messages }`. `chats export --json`: the same object with every message; with `--out`, `{ out, format, bytes, messages }`. `chats export --format md` is a plain dump of the chosen rows with their stored `createdAt`; it is deliberately not the Salon's Export Markdown (`buildMarkdownTranscript`), which picks its own rows, collapses swipes and stamps story time, so the two files differ for the same chat. `characters ls`: `{ id, name, aliases, controlledBy, archived }` (archived characters only with `--archived`). `characters show`: `{ id, name, aliases, pronouns, controlledBy, archived, defaultConnectionProfile, vault: { storeId, storeName }, chats: { count, lastAt }, memories: { count } }`; aliases and pronouns come from the vault's `properties.json`. `settings get`: `{ key, value, source }` rows from `instance_settings` (JSON parsed; `source` is always `instance_settings`; a key never saved is not listed, the server reads its default; the frozen `chat_settings` table, folded into keys in 4.17, is not read); with a key, that one row, and its value alone in text mode. `jobs ls`: `{ id, type, status, attempts, maxAttempts, lastError, createdAt, completedAt }`; `jobs show`: the row with `payload` parsed. `profiles ls`: `{ id, kind, name, provider, modelName, isDefault, hasKey }` (`hasKey` is `apiKeyId IS NOT NULL`; no key is read).

**Not available yet.** `settings set`, `jobs retry` and `profiles test` are in the catalogue but hidden: each needs a server route or probe that does not exist yet, and each exits 2 with `NOT_AVAILABLE`, changing nothing.

## Maintenance & Cleanup

`quilltap maintenance` is the manual trigger for the retention sweeps that otherwise run on the server's daily maintenance tick. It reaps data with no bearing on characters, stories, or memories.

```bash
quilltap maintenance status                  # Read-only: last sweep time + dry-run counts of what would be reaped
quilltap maintenance status --instance Sandbox --json
quilltap maintenance run --instance Sandbox --dry-run   # What a run would sweep (the status report)
quilltap maintenance run --instance Sandbox --write     # Run the sweeps once (lock-gated; refuses while the server is up)
quilltap maintenance relink-from-backup quilltap-2026-04-01T120000.db --dry-run --instance Sandbox
quilltap maintenance relink-from-backup quilltap-2026-04-01T120000.db --write --instance Sandbox
```

`maintenance run` is destructive, so it needs `--write`; without it, it prints the status report and changes nothing. It is a DB writer: it claims `<instance>/data/quilltap.lock` and **refuses while a running Quilltap server holds it** — stop the server first. Because it can only run with the server down, it performs the sweeps expressible as direct SQL/filesystem work: reaping finished background jobs (COMPLETED after 7 days, DEAD after 30, keyed off `completedAt`), closed terminal sessions older than 30 days plus their transcript files, orphaned mount-index files (each with its stored document or blob content), conversation chunks whose chat is gone, and embedding status rows whose memory, conversation chunk, help page, document chunk or embedding profile is gone (a type whose table cannot be read is left alone). The **conversation re-render** — splitting chunks indexed as one oversized piece, or too dense for the embedding model, and dropping chunks made only of whispers — needs the job queue, so it runs at server start-up and on the daily tick; `status` reports how many chunks are waiting for it (`conversationChunksToRerender` in `--json`: `oversize`, `whisperOnly`, `tokenDense`), along with `orphanedConversationChunks` and `deadEmbeddingStatusRows` per type. The **stale-chat asset collapse** (superseded story-backgrounds and wardrobe avatars) needs the server's file-storage machinery and runs only on the server's daily tick — `status` reports a stale-chat count so you can see the backlog, counted against the instance's own stale-chat window (Settings → Chat → Data Retention; 30 days when unset), and `status --json` gives that window as `staleChatDays`. The retention windows come from the server's source (`lib/background-jobs/maintenance/retention-windows.ts`, through the CLI's core bundle), so they cannot drift from it. A run does not count as the server's daily pass, so it leaves the last sweep time alone and the server's full daily pass still runs on its own schedule. If the orphaned mount-index files cannot be swept because the mount index cannot be read or changed, the other sweeps still finish and the command exits 1, with the summary in `error.details` (`orphanedFiles` is `null`) under `--json`. `status` warns when it cannot read the mount index, and says there is no such database only when the file is missing.

`maintenance relink-from-backup <backup>` repairs references (story backgrounds, avatars, attachments, project backgrounds, item pictures) that name a `files` row the instance no longer has while the bytes still sit in a document store. `<backup>` is a main-database backup's file name in `data/backups/`. The running server reads that backup's `files` rows and their `sha256`, keeps the ids that are no row, link or alias now and that a reference still names, finds the links whose blob has that hash (the oldest outside `photos/`, else the oldest `photos/` link), records each as an alias (`matchedBy: 'backup'`) and rewrites the references through the same code as the 4.17 retarget migration. It is a thin client of `POST /api/v1/files?action=relink-from-backup`, a guarded write: without `--write` the server rehearses it, and `--list` prints each match and each id with no stored copy. A second run finds nothing to repair; run it once per backup to reach rows deleted at different times.

## Logs

`quilltap logs` tails or prints an instance's log files without hunting down the logs directory. Prefer it over `tail -f` — it follows across log rotation and can merge streams.

```bash
quilltap logs                                 # Last 100 lines of combined.log
quilltap logs --tail 0 --stream error         # Whole error log
quilltap logs -f --grep "MEMORY_EXTRACTION"   # Follow, filtered by regex
quilltap logs --stream combined,error         # Merge streams with [stream] prefixes
quilltap logs --level error --since today --json --instance Sandbox   # Today's errors, rolled files included
```

Flags: `--stream combined|error|stdout|stderr|startup` (comma-separated for multiple), `--tail N` (default 100; `0` = full file), `--follow` / `-f`, `--grep <pattern>` (JS regex; the whole file is searched, then `--tail` keeps the last N matches), `--level error|warn|info|debug|trace` (that level and more severe), `--since <time>`, `--until <time>` (each entry's `timestamp`). With any of the last three, the rolled `<stream>.N.log` files of `combined` and `error` are read too, oldest first by modification time (one last written before `--since` is skipped), and a line that is not a JSON log entry is left out; `--tail` then keeps the newest matches. An unknown flag, an unknown stream or a bad `--grep` pattern exits 2. With `--json`, `data` is the printed lines, each the parsed log object (or `{ raw }` for a line that is not JSON, with a `stream` field when several streams are read); `-f --json` writes one such object per line (NDJSON) instead of an envelope. Resolves the logs directory via the same `--instance` / `--data-dir` plumbing as the rest of the CLI.

## Migrations

`quilltap migrations` inspects migration state read-only. The actual runner stays at server startup (where the loading screen reports progress), so the CLI deliberately won't apply anything.

```bash
quilltap migrations status        # Counts: in-source vs recorded-applied vs not-yet-recorded
quilltap migrations pending       # Just the not-recorded list
```

`--json` works on both. `migrations run` exits 2 and points at `migrations pending` (before 4.20.0, `migrations run --dry-run` ran it). Run from a source checkout, the CLI reads the migration list live from `migrations/scripts/`; an npm-installed CLI uses the list bundled with its release, so it reports the migrations that version of Quilltap contains. "Not yet recorded" may include migrations that were checked at a server start and had nothing to do: the server records a migration only when it runs it, so those stay on the list after every start. The CLI can't run those checks, so it can't tell "had nothing to do" from "will run at the next start"; `pending` says so above its list.

## File Verification

`quilltap file-verify` force-downloads an instance's cloud-evicted (dataless) top-level data files so the databases are fully local before anything opens them. It reads each placeholder, which faults it in through the cloud provider (iCloud Drive, etc.). Safe to run repeatedly — a no-op when nothing is evicted. Evicted-file detection is macOS only for now: on other platforms no file is reported as evicted (a sparse or compressed Linux file would otherwise look evicted), the command says so, and `--all` still reads every top-level file.

```bash
quilltap file-verify --instance Sandbox       # Fault in only the dataless top-level files
quilltap file-verify --instance Novel --all   # Read every top-level file, not just dataless ones
quilltap file-verify --instance Sandbox --json # Machine-readable report
```

Only the **top-level** files of the data directory are considered; the `backups/` subdirectory is left alone. Flags: `--all` (read every top-level file, not just dataless ones), `--stall-ms <ms>` (treat a download as stalled after this many ms with no bytes per chunk; default 30000), `--json` (the report, as `data`, includes `detectionSupported`, `false` off macOS). It exits 1 when a file did not finish downloading, with the report as `error.details`. Resolves the instance via the usual `--instance` / `--data-dir` plumbing.

## Theme Management

The CLI includes theme management commands:

```bash
quilltap themes list                    # List all installed themes
quilltap themes install my.qtap-theme   # Install a .qtap-theme bundle
quilltap themes validate my.qtap-theme  # Validate a bundle (or a bundle directory)
quilltap themes uninstall my-theme      # Uninstall a bundle theme
quilltap themes export earl-grey        # Export any theme as a bundle
quilltap themes create sunset           # Write a blank theme bundle to ./sunset/
quilltap themes search "dark"           # Search registries
quilltap themes update                  # Update registry-installed themes when a newer version is cached
quilltap themes registry list           # List configured registries
quilltap themes registry add <url>      # Add a registry source (--key <pubkey>, --name <name>)
quilltap themes registry remove <name>  # Remove a registry source
quilltap themes registry refresh        # Refresh all registry indexes

# For registry operators
quilltap themes registry keygen [--output <dir>]     # Generate an Ed25519 keypair
quilltap themes registry sign <dir> --key <private>  # Sign a registry directory
```

The themes verbs that change files (`install`, `uninstall`, `export`, `create`, `update`, `registry add` / `remove` / `keygen` / `sign`) need no `--write`; they accept it for scripts, and `--read-only` refuses them. When Quilltap is running for the instance, `install`, `uninstall`, `update`, and `registry add` / `remove` / `refresh` ask the running server to make the change so it takes effect at once without two processes writing `themes/` side by side; if the running server cannot be reached or refuses, the command fails without changing local files, and so it does (exit 7) when the instance's lock is held but records no address: give it with `--port` or `--server-url`. When no server is running, they update the instance's `themes/` folder directly. A registry with a key must sign its index: `registry refresh` reports an index that does not verify as failed and keeps the earlier cached copy, and `search` and `update` do not use one. Every themes command takes `--json`. `validate` exits 8 when the bundle has problems (the report is then `error.details`), and so do `install` and `export` when the bundle fails validation; an unknown theme exits 3; `create` over an existing directory exits 7, as does `registry add` with a name already taken. `update` and `registry refresh` exit 1 when any theme or registry failed. `registry add` exits 2 when the address is not a URL. The registry commands and the app share one list, `themes/sources.json`, and one registry cache under `themes/.cache/`. When `sources.json` is damaged the commands exit 1 and leave it as it is; an entry with a mistake in it is named in a warning by `registry list` and reported as failed by `registry refresh` (unless disabled). `search` and `update` read the shared cache — including indexes fetched by the app — without making a network request.

Bundles are checked by the same theme engine the app uses, so `validate` reports exactly what an install would: schema errors in `theme.json` and `tokens.json`, and warnings from the hook lint with the file and line. Only version 2 bundles are accepted — `validate`, `install`, `update` and `export` all refuse one made for an earlier Quilltap. Archives containing symbolic links or paths that leave the bundle are refused. When an `install` or `update` fails, the version already installed stays and keeps working.

`create <name>` writes a blank version 2 bundle — `theme.json` and an empty `tokens.json`, both naming their published schema — to `./<id>/`, the id derived from the name as the Atelier derives one (`"Brass Parlour"` → `brass-parlour`). It is the same pair of files a new draft in the Atelier starts from, and it refuses a directory that already exists. From there, pack the folder as a `.qtap-theme` and open it in the Atelier with **Open a theme file**; the Atelier is where a theme is made.

## Plugins

### Installed plugins and their updates

`ls`, `check` and `upgrade` ask the instance's running server (exit 6 when none is running): it knows what loaded, it holds the update check, and it does the install.

```bash
quilltap plugins ls --instance Sandbox                        # Every plugin: version, source, state, contract, update
quilltap plugins check --instance Sandbox                     # Ask npm (through the server) for newer versions
quilltap plugins upgrade --dry-run --instance Sandbox         # What an upgrade would install
quilltap plugins upgrade --write --instance Sandbox           # Install every update offered
quilltap plugins upgrade qtap-plugin-word-count --to 1.2.0 --write --instance Novel   # One plugin, one version
```

**`ls`** is a read and a list. Each plugin has its `version`, `source` (`bundled`, `npm` or `linked` for a development plugin), `state` (`loaded`; `off`; `failed`, switched on but its code did not load, with the `reason`; `refused`, not registered when the plugins were scanned, such as an npm plugin built for an older plugin contract, with the `reason`), the `contract` it was built for, its `capabilities`, `registryErrors` (a tool refused for a reserved name, or a tool plugin that did not list its tools within 30 seconds) and, for an npm plugin, the `update` the start-up check found. That check costs nothing; `check` asks npm again.

**`check`** is a read. It runs the update check the Upgrades view in Settings > Plugins runs and records nothing. For each plugin installed from npm, `data.plugins` has `current`, `latest` (the newest version this Quilltap can run, by the contract stamp each published version carries, or `null`; a plugin installed at a prerelease is also offered any version above it, its release included, while one installed at a stable version is offered stable versions and npm's `latest` tag), `breaking` (a new major version), `status` (`update`, `no-update`, `check-failed`, `needs-newer-quilltap` or `built-for-older-contract`) and `newest` with `why` (the newest version that is not offered, and why). `available` counts the updates. A plugin npm could not be asked about (the registry was unreachable, or does not list it) is `check-failed`, with the reason in `why` and a `CHECK_FAILED` warning; nothing is known of its versions, so it is not `no-update`, and `upgrade` skips it with that reason. A version whose `package.json` carries no contract stamp is `built-for-older-contract`, and `why` says the stamp is missing. Bundled plugins are updated with Quilltap.

**`upgrade [name] [--to <version>]`** is a write that needs `--write` (or a `y` at the terminal). Without a name it installs every update `check` offers; with a name (exact, or a unique part of one) that plugin's; with `--to`, that version, an older one included. The preview lists each plugin with `from`, `to`, `breaking` and `downgrade` (versions ordered by semver, a prerelease below its release), and `skipped` names those with nothing installable and why. Each install is the server's safe install, the one behind the Upgrade button: the new version is downloaded and checked beside the old one and replaces it only once it has loaded, so a failed upgrade leaves the old version loaded ("Kept version X: …"). Plugins are installed one at a time and a failure does not stop the rest; each result has `state`, `installed`, `error` and the `loadedVersion` the server runs afterwards. Any failure exits 1 with the results in `error.details`. A bundled or development plugin exits 7, an unknown name 3, a name that matches several 4. The flag is `--to` because `--version` prints the CLI's version anywhere on the line. `upgrade` downloads plugin code from npm and runs it in the server.

### Plugin development

For plugin authors: write a plugin against `@quilltap/plugin-sdk`, check it the way Quilltap will load it, and try it in an instance without publishing it.

```bash
quilltap plugins create tool ./qtap-plugin-word-count       # A new plugin: tool | provider | search | moderation | system-prompt
quilltap plugins create provider --name qtap-plugin-brass-models
quilltap plugins validate ./qtap-plugin-word-count          # Check a built plugin folder (default: the current folder)
quilltap plugins link ./qtap-plugin-word-count --instance Sandbox   # Load it from its folder in an instance
quilltap plugins unlink qtap-plugin-word-count --instance Sandbox   # Remove the link
```

**`create <kind> [dir] [--name <name>]`** writes a working example of that kind: `package.json` (devDependencies `@quilltap/plugin-sdk` `^1.2.0`, `zod`, `esbuild`, `typescript`; scripts `build`, `typecheck`, `test`, `validate`), `manifest.json`, `tsconfig.json`, `build.mjs`, `src/index.ts`, `test/plugin.test.mjs` and a `README.md`. The name is `--name`, else made from the folder's name (`Word Count` → `qtap-plugin-word-count`), else `qtap-plugin-my-<kind>`; it must be `qtap-plugin-<words>` or `@scope/qtap-plugin-<words>`. The folder defaults to the name without its scope. A folder that exists and is not empty exits 7. In the folder, `npm install` and then `npm test`, which builds (`build.mjs` bundles `src/index.ts` into `index.js` with the SDK, `zod` and Node's built-ins external, then stamps `manifest.json` and `package.json` with the plugin contract and SDK version) and runs the tests against the bundle with the SDK's test host. The provider example gives a refused request the plugin error code its HTTP status means (401 and 403 `AUTH`, 404 `MODEL_NOT_FOUND`, 429 `RATE_LIMIT`) and an unreachable server `NETWORK`, bounds a chat turn by its own time budget (five minutes when Quilltap sets none) and every other call by the SDK's call-budget table, and its tests check the codes.

**`validate [dir]`** is a read. It reports, as errors: the manifest against the schema, each problem with its path (`capabilities[0]`, `toolConfig.toolName`); the contract stamp (`assessContract`); a `package.json` `quilltap` stamp that differs from the manifest's (skipped when there is no `package.json`); a missing main file, or one that fails to load; for each declared capability, the export Quilltap reads and its members; a provider part (`text`, `image`, `embedding`) without its capability; two families (provider, tool, search, system prompt) in one plugin; for a tool plugin, `getToolDefinitions(defaultConfig)` failing or giving a duplicate, missing or reserved tool name. As warnings: a tool with no declared effect (it counts as `write`), and a bundle that carries the SDK inline (found by the SDK runtime's marker, which a bundle built against SDK 1.1.0 or later keeps, or, for one built against 1.0.0, by the SDK's host-service key). A plugin built against an older 1.x SDK than the one it is checked with is valid. It prints the declared permissions and each tool with its effect. The plugin is loaded with the SDK and `zod` lent from the plugin's own `node_modules` (inside a Quilltap checkout, from the checkout's `plugins/dist/_sdk/` and `node_modules`), so build and `npm install` first. Like building or testing the plugin, `validate` (and so `link`) runs the plugin's code: run it only on a folder you trust. Exit 0 when valid, 8 when there is an error (under `--json` the report is then `error.details`), 3 when nothing is at the path. Anything the plugin prints while it is checked goes into the report's `output`, never onto stdout.

**`link [dir] [--force]`** is a write. It validates first (exit 8, nothing linked), then makes `<instance>/plugins/dev/<name>` (a scoped name becomes `@scope--name`) a link to the folder (a junction on Windows). `plugins/dev` is the only plugin folder where Quilltap follows links. A link already there to the same folder is kept; one to another folder exits 7 unless `--force`, which makes the command destructive, so it needs `--write`. `--dry-run`, with or without `--force`, shows the link (or says it is already there) and neither makes it nor asks the server to reload. Anything there that is not a link is never touched (exit 7). The instance folder must exist (exit 3 otherwise). Then, if the instance's server is running (its lock records the port, or `--port` names one), it asks that server to reload its plugins (`POST /api/v1/plugins?action=reload`) and reports whether the plugin loaded and is on; with no server, the plugin loads at the next start. A failed reload is a `RELOAD_FAILED` warning, not a failure: the link is made. Run `link` again after a rebuild to reload. A Docker instance cannot follow a link to a folder outside the container: bind-mount the plugin folder into the container's `/app/quilltap/plugins/dev/<name>` instead.

**`unlink <name>`** is a write. It removes the link for the plugin of that name and asks a running server to reload, and reports the plugin gone from what the server loads as success; a plugin of that name still loaded (another copy, from npm) is a `STILL_LOADED` warning, and a failed reload a `RELOAD_FAILED` warning that begins "Unlinked, but". It removes only a link (a folder there exits 7) and exits 3 when nothing is linked under that name. The plugin's own folder is untouched.

## MCP

`quilltap mcp` serves one instance's commands to an MCP (Model Context Protocol) client, such as an AI assistant app, over stdio: newline-delimited JSON-RPC 2.0 on stdin and stdout, with notes on stderr. The client starts it and stops it by closing stdin.

```
quilltap mcp --instance <name> [--allow-writes]
quilltap mcp --data-dir <path> [--allow-writes]
```

- **An explicit instance.** `--instance` or `--data-dir` is required; without one it exits 2 (`MISSING_ARGUMENT`) before serving anything. `QUILLTAP_DATA_DIR`, the registered default and the platform default are never used. The instance is resolved and its key loaded once, at start.
- **No questions.** It never prompts. An instance whose `.dbkey` has a passphrase needs `--passphrase-file <path>` or `QUILLTAP_DB_PASSPHRASE`; without it, it exits 2 (`INPUT_REQUIRED`) at start. No command it runs may read stdin, which carries the protocol.
- **Protocol.** `initialize` (answers the client's protocol version when it is `2025-11-25`, `2025-06-18`, `2025-03-26` or `2024-11-05`, else `2025-11-25`; capabilities `{ tools: {} }`; `serverInfo { name: "quilltap", version }`), `notifications/initialized`, `ping`, `tools/list` and `tools/call`. Any other request is `-32601`, bad params `-32602`, a line that is not JSON `-32700`, a message that is not a request `-32600` (as are `tools/list` and `tools/call` before `initialize`, and batches). Notifications are never answered.
- **Tools.** One per command that reads, named by its path with `_` for spaces and hyphens: `chats_grep`, `characters_show`, `stores_docker_mounts`. Its input schema is the command's arguments and its own flags, by name without the dashes (`phrase`, `by-chat`, `limit`, `offset`, `all`); global flags are never inputs. Its output schema is the `--json` envelope, success or failure, around the command's own output schema (the one `quilltap commands --json` lists). Annotations: `readOnlyHint` (false when an input can raise the command to a write), `destructiveHint: false`, `openWorldHint: false`. Calls run one at a time; at most 64 may wait (one more is `-32000`, server busy). A line longer than 8 MiB is answered `-32700` and dropped.
- **Results.** `content` is one text item holding the envelope as JSON; `structuredContent` is the envelope; `isError` is `!ok`. A command that fails, or throws, is an error result, and the server keeps serving.
- **Arguments.** A call's arguments go through the same parser and checks as a command line: an argument the tool does not take is `UNKNOWN_FLAG`, a wrong type or a value out of range `BAD_VALUE`. Positional arguments are passed after `--`, so a value that starts with a dash stays a value. The globals are fixed: the instance, `--json`, `--quiet`, `--no-input`, and `--read-only` unless `--allow-writes`; `--port`, `--server-url`, `--full` and `--blobs` given to `quilltap mcp` apply to every call. A command that needs the running server finds it, and checks its identity, on every call.
- **What a tool may do.** Over MCP, a write changes the pinned instance's own data, through its stores, memories and characters, and nothing else. A tool never takes a host file or folder path (to read from or to write to), never changes the instance registry, themes or plugins, and never fetches from the internet. So `instances` and `plugins` are not served at all, nor `themes validate` or any theme write, `stores sync`, `stores export`, `characters export`, `db backup` or `memories maintain`; `chats export` is served without `--out` (the transcript is the result), `stores docker-mounts` without `--format`, `file-verify` without `--stall-ms`, and `stores write` without its file argument (the content comes as `content`, the `--content` flag; a `qtap://` address only in the store's place). Some tools ask the running Quilltap server to do work that may call the instance's embedding or LLM provider (semantic search, `stores embed` and `stores reindex`).
- **`--allow-writes`** adds the `write` commands that fit that rule: `characters_archive`, `characters_rehydrate`, `stores_scan`, `stores_reindex`, `stores_embed`, `stores_write`, `stores_mkdir`, `stores_move`, `stores_copy`, `stores_link`, `stores_mvdir` and `memories_keystone`. A command that needs `--write` on the command line needs `write: true` as an input: without it the call fails with `WRITE_REQUIRED` and the preview in `error.details`, and with `dry-run: true` the preview is the result. `--allow-writes` with `--read-only` or `QUILLTAP_READONLY` exits 2.
- **Never served**, with or without `--allow-writes`: every `destructive` command, and any input that would raise a command to `destructive` (`--force` on `stores write` and `stores copy` is not an input); `db sql` (its class depends on the statement); `logs` (it streams); `db repl`; `start`, `mcp`, `help`, `commands`, `completion`, `dev`, `lock`, `instances` and `plugins`; the commands named above; and the hidden commands not yet available. Without `--allow-writes`, an input that would raise a read to a write (`memories validate --repair`) is not offered either. An input a tool leaves out is refused if a client sends it anyway (`UNKNOWN_FLAG`), never ignored.

A client configuration (the shape most MCP clients take; the server name is only a label):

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

Without a global install, use `"command": "npx"` and `"args": ["-y", "quilltap", "mcp", "--instance", "Sandbox"]`. For an instance with a passphrase, add `"--passphrase-file", "<path>"` to `args` (a file that holds the passphrase, readable only by you), or `"env": { "QUILLTAP_DB_PASSPHRASE": "<passphrase>" }`, which keeps the passphrase in the client's settings file.

## Shell Completion

Tab-completion for bash, zsh, and fish. Pick the block that matches your shell.

### Bash

Append the generated script to `~/.bashrc`:

```bash
quilltap completion bash >> ~/.bashrc
```

Or drop it into a system completion directory:

```bash
quilltap completion bash > /usr/local/etc/bash_completion.d/quilltap
# Linux with admin rights: /etc/bash_completion.d/quilltap
```

Restart the shell, or `source ~/.bashrc`.

### Zsh

Two reasonable ways to wire this up; pick one.

**Option A — one line in `.zshrc`** (simpler; adds noticeable shell-startup latency because `quilltap` runs every time you open a new shell):

```zsh
# In ~/.zshrc:
source <(quilltap completion zsh)
```

**Option B — canonical `fpath` setup** (faster; what zsh expects):

```zsh
# In ~/.zshrc, before compinit runs:
fpath=(~/.zsh/completions $fpath)
autoload -Uz compinit
compinit
```

Then once, from any shell:

```zsh
mkdir -p ~/.zsh/completions
quilltap completion zsh > ~/.zsh/completions/_quilltap
```

The leading underscore on `_quilltap` is the zsh convention — it tells `compinit` this is a completion definition file rather than a regular autoloaded function.

**oh-my-zsh users:** the framework runs `compinit` for you, so either set the `fpath` line *before* the framework loads, or delete the cache (`rm -f ~/.zcompdump*`) after dropping the file in and start a new shell. The more idiomatic location under oh-my-zsh is:

```zsh
mkdir -p ~/.oh-my-zsh/custom/plugins/quilltap
quilltap completion zsh > ~/.oh-my-zsh/custom/plugins/quilltap/_quilltap
# then add `quilltap` to the plugins=(...) line in ~/.zshrc
```

### Fish

```fish
quilltap completion fish > ~/.config/fish/completions/quilltap.fish
```

Fish picks new completion files up automatically — no shell restart needed.

### What gets completed

- **Subcommands**: `quilltap d<TAB>` → `db dev docs` (and `start`, `help`, `commands`, `lock`, `characters`, `stores`)
- **Sub-verbs per namespace**: `quilltap db s<TAB>` → `sql schema`
- **Flags per verb**: `quilltap stores docker-mounts --<TAB>` → the flags that verb accepts
- **Instance names**: `quilltap --instance <TAB>` → registered instances
- **Mount names**: both `--mount` and the positional a verb takes — `quilltap stores ls Qu<TAB>`, and either end of `stores move`/`copy`/`link`

Completions **parse the line rather than counting words**, so a global flag typed anywhere does not derail them: `quilltap stores --instance Sandbox <TAB>` still offers the `stores` verbs. bash and zsh also reuse the `-i` / `-d` / `--passphrase-file` (or `--passphrase`) already on the line when looking store names up, so the names offered come from the instance you are addressing rather than the default one. fish completes store names in both places too, but always reads the default instance.

The commands, flags and value lists in the scripts are generated from the CLI's command catalogue when `quilltap completion <shell>` runs, so a script printed by one version matches that version's commands. Dynamic completions shell out to `quilltap`'s own subcommands — `quilltap instances list --names-only` and `quilltap docs list --names-only` (`docs` being the permanent second name of `stores`, so an older CLI answers too), which print one name per line and are handy in scripts too. If the active instance is encrypted and no passphrase is reachable, the completion silently returns nothing rather than prompting in the middle of a tab.

## Requirements

- Node.js 24 or later

## Other Ways to Run Quilltap

- **Electron desktop app** (macOS, Windows) - [Download](https://github.com/foundry-9/quilltap-server/releases)
- **Docker** - `docker run -d -p 3000:3000 -v /path/to/data:/app/quilltap foundry9/quilltap`

## Links

- **Website:** [quilltap.ai](https://quilltap.ai)
- **GitHub:** [github.com/foundry-9/quilltap-server](https://github.com/foundry-9/quilltap-server)
- **Issues:** [github.com/foundry-9/quilltap-server/issues](https://github.com/foundry-9/quilltap-server/issues)

## License

MIT
