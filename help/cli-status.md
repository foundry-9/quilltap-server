---
url: /settings?group=data-maintenance
---

# Checking an Instance from the Command Line

> **[Open this page in Quilltap](/settings?group=data-maintenance)**

Three `quilltap` commands tell you about an instance (one Quilltap workspace folder) without changing it. `quilltap status` says which instance a command would use, whether a server is running for it, and whether that server really is the one holding it. `quilltap doctor` runs a list of checks and says what is wrong and how to fix it. `quilltap lock` shows or clears the instance's lock, the file a running server keeps so that no second program writes to the same databases.

Use them when a command says it cannot reach the server, when Quilltap will not start, or before you point a script or an AI agent at an instance.

## How the command-line tool finds the running server

Some commands need the running Quilltap server: anything that changes a document store, the semantic searches, memory maintenance, archiving a character, and the developer tools. The tool looks for the server in this order:

1. `--server-url <url>`, the full address of the server, such as `http://localhost:3005`. If you do not give it, the `QUILLTAP_URL` environment variable is used.
2. `--port <n>` (or `-p`): a server on this computer at that port. The tool calls it at `localhost`, unless the instance's lock says its server uses that port on another address.
3. The instance's lock. A running server records its port, and the address it listens on, in the lock when it starts, so naming the instance with `--instance` or `--data-dir` is usually enough.

If none of these names a server, there is no server. The tool never guesses a port. Port 3000 is only the port `quilltap start` listens on when you do not choose one.

Before its first request, the tool asks the server which instance lock it holds and compares the answer with the instance's lock file. This catches the case where two servers are running and the port belongs to the other one. A server from before version 4.17 cannot answer the question; the tool then prints an `IDENTITY_UNCHECKED` warning and goes ahead.

## quilltap status

```text
quilltap status --instance Sandbox
quilltap status --json --instance Novel
quilltap status --port 3005 --instance Sandbox
```

`status` prints four lines:

- **Instance**: the instance's name (or "(unregistered)" for a folder you named with `--data-dir`), its folder, and how it was chosen.
- **Lock**: `ACTIVE` while a live server holds it, `STALE` when the program that wrote it has stopped, `SUSPECT` when its process number now belongs to another program, `CORRUPT` when the file cannot be read, or `none`. With a lock you also see the process number, the port, when it started and how old its heartbeat is.
- **Server**: `not running`, `no answer`, or the server's address with what its answer showed: it holds this instance, it is another instance's server, it is locked and waiting for its passphrase, or its identity was not checked. When it answers you also see its version and how long it has run.
- **CLI**: the version of the command-line tool.

`status` always ends with exit status 0, whatever it finds, so a script can read the answer instead of guessing from the status. With `--json`, `data` has `instance` (`name`, `dataDir`, `source`), `lock` (`state`, `pid`, `port`, `startedAt`, `heartbeatAgeSeconds`, `environment`), `server` (or `null` when none was found) and `cli`. In `server`, `identity` is `confirmed`, `unsupported` (an older server), `unchecked`, `wrong-instance` or `locked`, and `problem` holds the error a server command would have stopped with.

## quilltap doctor

```text
quilltap doctor --instance Sandbox
quilltap doctor --json --instance Novel
```

`doctor` runs each check below and prints `ok`, `info`, `warn`, `FAIL` or `skip` for it, with a hint when something needs doing. It opens the databases read-only and changes nothing, so it is safe to run while Quilltap is running.

| Check | What it looks at |
| --- | --- |
| `node` | The Node.js version. Older than Quilltap needs fails. |
| `instance` | The instance can be found and its `data` folder exists. |
| `native-driver` | The database driver loads on this computer. |
| `key` | The `.dbkey` file opens. If it needs a passphrase you did not give, the check is skipped; add `--passphrase-file <path>` or set `QUILLTAP_DB_PASSPHRASE`. |
| `databases` | Each of the three databases opens and answers a query. For a full check run `quilltap db integrity`. |
| `lock` | A stale or suspect lock warns; a lock file that cannot be read fails. |
| `server` | When a server runs for the instance: it answers and holds this instance. |
| `versions` | Warns when a newer Quilltap has opened the instance than this tool, or when the running server's version differs. |
| `migrations` | Notes (`info`) any database updates not recorded as done. Quilltap records an update only when it runs one, so some of these may have been checked at a start and had nothing to do. Any with work to do runs at the next start. |
| `cloud-files` | macOS only: fails when a database file has been moved to iCloud and is not on this disk. Run `quilltap file-verify`. |
| `disk` | Warns when less than 1 GiB is free on the instance's disk. |

`doctor` ends with exit status 0 when nothing failed, even with warnings, and 8 when any check failed. With `--json`, the report (`checks` and a `summary` count) is in `data`, or in `error.details` when a check failed.

## quilltap lock

```text
quilltap lock status --instance Sandbox
quilltap lock clean --instance Sandbox
quilltap lock override --dry-run --instance Sandbox
```

`lock status` shows who holds the lock and whether it is live. For a running server it also shows the address and port the server listens on. `lock clean` removes a stale or damaged lock and refuses (exit status 5) while the lock is held. `lock override --write` removes the lock whatever its state; without `--write` it shows what it would remove and changes nothing. Use it only when you are sure no copy of Quilltap is using the folder. [Database Protection](database-protection.md) explains the lock in full.

## If something goes wrong

**"No Quilltap server is running for instance …" (`SERVER_NOT_RUNNING`, exit status 6).** No flag named a server and the instance's lock does not name a live one. Start it with the command the message gives, or the desktop app. A server that is waiting for its passphrase holds no lock until you unlock it, so the tool cannot find it that way; pass `--port`.

**"… is held by a running server …, but nothing answered" (`SERVER_UNREACHABLE`).** The server may still be starting. Wait a moment and run `quilltap status`. If it never answers, look at its log with `quilltap logs`. A server older than 5.0.1 that was started with `--host` and one network address does not record that address, so give it yourself, for example `--server-url http://192.168.1.20:3000`.

**"The server at … is not the one holding instance …" (`WRONG_INSTANCE`).** The port you gave belongs to another instance's server. Run `quilltap status` for each instance to see its port, then pass the right `--port`, or leave `--port` out and let the lock choose.

**"The Quilltap server at … is locked" (`SERVER_LOCKED`).** The server is waiting for the instance's passphrase. Open Quilltap in the browser or the desktop app, unlock it, and run the command again.

**An `IDENTITY_UNCHECKED` warning.** The server could not say which instance it holds: it is older than this tool, it is still starting, or it is a server you reached with `--server-url` while no instance was named. The command went ahead. Name the instance, or update the server, to have it checked.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=data-maintenance")`

## Related Pages

- [Using the Command Line in Scripts](cli-scripting.md) — JSON output, exit statuses and the read-only mode
- [Instance Registry](cli-instances.md) — name the instances `--instance` refers to
- [Database Protection](database-protection.md) — the instance lock, backups and recovery
- [Downloading Cloud-Evicted Files with file-verify](cli-file-verify.md) — fix database files moved to iCloud
- [Reading Logs from the Command Line](cli-logs.md) — see what the server logged
