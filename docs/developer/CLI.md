# Quilltap CLI — developer notes

**The full command reference lives in [`packages/quilltap/README.md`](../../packages/quilltap/README.md).** That is the file an
`npm install -g quilltap` user actually gets, and it is the single comprehensive reference: every
namespace (`db`, `lock`, `characters`, `stores` (also `docs`), `memories`, `logs`, `migrations`,
`maintenance`, `file-verify`, `dev`, `themes`, `instances`, `completion`), instance resolution, the
`qtap://` addressing scheme, locking, the `--write` guard and read-only mode, the table of old
spellings, and shell-completion installation. Add new commands and flags
there.

This file keeps only what will never belong in a published package README: repo scripts, module
maps, the parser and the catalogue, and the internals of the completion templates.

> **Reminder for anyone at a shell here:** databases are encrypted (ChaCha20-Poly1305 via SQLite3
> Multiple Ciphers), so neither the standard `sqlite3` binary nor `sqlcipher` can open them. Use `npx quilltap`, prefer the high-level subcommands over
> raw SQL, and never reach for `lock override`.

## Docker startup (`scripts/start-quilltap-docker.ts`)

`npm run start:docker` builds and runs the container. Beyond the data-directory bind it also passes through every filesystem/Obsidian document store, so their `basePath` values resolve inside the container.

| Flag | Effect |
|---|---|
| `-i, --instance NAME` | Resolve the data dir from the instance registry, and let the CLI unlock an encrypted instance when enumerating stores |
| `--recreate` | `docker rm -f` the existing container and build a new one (the only way to change binds) |
| `--no-store-mounts` | Skip store enumeration entirely |
| `--dry-run` | Print the `docker run` argv without executing |

Store enumeration shells out to `quilltap stores docker-mounts --json` and reads the envelope's `data` (`instances list --json` likewise, for `--instance`). **A failure there is non-fatal** — it warns and starts without store binds, because an unreadable store list is a poor reason to refuse to start Quilltap. The usual cause is an encrypted instance reached by `--data-dir`; pass `--instance` instead.

Because binds are fixed at container creation, a store added later is invisible to a running container. When the container already exists, the script diffs its `.Mounts` against the current plan and names the stores that are unreachable, pointing at `--recreate`.

### The bind planner

`packages/quilltap/lib/docker-mounts.js` is pure and unit-tested. Binds are path-identical
(`-v /host/vault:/host/vault`) so the `basePath` in the database resolves the same inside and out.
The planner binds every folder store that may be read (`storeMayBeRead`, so a frozen one too, and not one
that an import brought and nobody has opened), collapses stores sharing a path to one bind, drops paths nested inside another bind,
**skips** non-existent paths rather than letting Docker fabricate an empty source, warns for macOS
paths outside Docker Desktop's default shares and for Linux uid mismatch, and refuses on Windows (no
path-identical binds). `--format args` puts only flags on stdout and all advice on stderr.

## Sync: why the engine is server-side

`npx quilltap stores sync` is a **thin client**. The engine is
`POST /api/v1/mount-points/[id]?action=sync` (`lib/mount-index/sync/`); the CLI resolves the store
name against the local mount index — read-only, the one thing it opens the database for — and prints
the report. The route's Zod schema is the single source of truth for the flags; the CLI does not
re-validate them.

The engine lives in the server because the sync writes through `linkDocumentContent` /
`linkBlobContent`, `ensureFolderPath`, the hard-link fan-out, and the post-write re-chunk — all
TypeScript in `lib/`, unreachable from this plain-JS package, and a lock-gated direct-SQLite writer
could not re-chunk at all. Every `stores` write requires the server for the same reason, and with
none answering throws `SERVER_UNREACHABLE` (exit 6) from `serverUnreachable` (`docs-commands.js`).

Modules: `lib/mount-index/sync/{index,walk-store,walk-disk,manifest,planner,apply-store,apply-disk,sidecar,types}.ts`;
CLI `packages/quilltap/lib/{sync-command,sync-report}.js`. The planner is pure and table-tested;
`sync-report.js` is pure and unit-tested. Both walks list what the sync does not see (`ignored`); the
planner uses it only to turn the removal of a folder that holds such a path into a `skip` that names
it (#1075).

## Memories: maintenance and repair are server-side too

`quilltap memories` opens the main database read-only for every verb. The two that change data —
`maintain` and `validate --repair --write` — are thin clients of the running server, for the same
reason as sync: the work runs through chokepoints that live in TypeScript (`admitCandidate`,
`retireMemories`, `memoryIndex`, the maintenance job), and the server is the only database writer.

- `maintain` → `POST /api/v1/memories?action=maintain` (`{ characterId?, phases?, dryRun?,
  settings? }`). `--character all` omits `characterId`; `--phases` is sent as typed (trimmed,
  de-duplicated); `--max` → `settings.maxClustersPerRun`, `--threshold` →
  `settings.consolidation.clusterThreshold`, `--cap` → `settings.cap`. The CLI keeps no copy of the
  server's phase list or bounds (review of PR 98): an unknown phase, an out-of-range cap and a
  user-wide dry run that would consolidate are the server's 400, printed with its details. `memories
  status` prints the ledger's phases as the server reports them. The old
  `consolidate` verb is gone (no alias): it is `maintain --phases consolidate`.
- `validate` scans locally (`graph-integrity.js`: dangling `relatedMemoryIds`, dangling
  `consolidatedFrom` members, dangling `supersededById`, rows with `embedding IS NULL`; the columns
  are probed with `PRAGMA table_info` so a pre-tier instance still validates). `--repair` posts
  `?action=repair` (`lib/memory/repair.ts`) with `dryRun: true` unless `--write` is given — the
  CLI's `--write` opt-in, as for `characters archive`, with the lock held by the server.
- The server is reached through the CLI's one server client (`ctx.server()`, below in
  [The server client](#the-server-client-libcliserver-clientjs)): `?action=maintain` and
  `?action=repair` POSTs and the keystone PUT (the `updateMemory` chokepoint) are
  `client.request(…)` calls with the action named, so an unknown action gets the "is the server older
  than this CLI?" note.
- `keystone <id> [--off] [--write]` resolves the id locally and, with `--write`, PUTs
  `{ keystone }` to `/api/v1/memories/<id>`; without it, it prints what would change. `ls --keystone`
  filters `m.keystone = 1`; `selectBase` reads `0 AS keystone` on an instance that predates
  `add-memory-keystone-v1`.

Modules: `packages/quilltap/lib/{memories-commands,memories-maintain-command,graph-integrity}.js`.
Rendering, phase parsing and the body builder are unit-tested in
`__tests__/memories-maintain-command.test.js`.

## A backup beside a running server is server-side too

`quilltap db backup` (`cmdBackup`, `lib/db-commands.js`) looks at the instance lock. When it is active,
`snapshotFromServer` asks `POST /api/v1/system/backup?action=snapshot` (`{ databases }`, no path) and gets
`{ folder, copies }`: a folder's name, which it looks for in this instance's own `data/backups`, so the
copies of another instance's server are never taken for this one's. It then moves them to `--out` and runs
`quick_check`. It never falls back to copying the live files. Otherwise `snapshotOffline` holds the lock
(`withWriteSession`, purpose `'copy'`) and copies the files under `BEGIN IMMEDIATE`, or with `VACUUM INTO` for a write-ahead
log. Tests: `__tests__/integration/packages/quilltap/db-backup.integration.test.js` (a stub server),
`__tests__/integration/server/database-snapshot-route.integration.test.ts` (the action) and
`__tests__/integration/lib/database/snapshot.integration.test.ts` (the copy).

## Relinking from a backup is server-side too

`quilltap maintenance relink-from-backup <backup>` (`lib/relink-from-backup-command.js`) is a thin
client of `POST /api/v1/files?action=relink-from-backup` (`{ backup, dryRun }`; `dryRun` defaults to
true). The repair is `relinkFromBackup` (`lib/backup/relink-from-backup.ts`): it opens the named backup
read-only through `openMainDatabaseBackupReadonly` (`physical-backup.ts`, which accepts only a bare
main-database backup name), finds the `files` ids that are no row, link or alias now and that a
main-database holder still names (`collectReferencedIds`), matches each by the backup row's `sha256`
to a link (`doc_mount_blobs.sha256`; the oldest link outside `photos/`, else the oldest `photos/`
link), records the aliases (`matchedBy: 'backup'`) and rewrites through `rewriteMainDbReferences`
and `rewriteStoreHeldReferences`, the doors the retarget migration and the boot step use. The CLI
guards it like `memories validate --repair`: a rehearsal first, then `confirmWrite`; `ctx.nothingToChange()`
when nothing matches. A bad name is the server's 400 (`BACKUP_BAD_NAME`, 404 `BACKUP_NOT_FOUND`, 409
`BACKUP_UNREADABLE` for a backup the current key does not open), with the backups it has in
`details.backups`. Tests: `__tests__/unit/lib/backup/relink-from-backup.test.ts`.

## The parser, the catalogue and the dispatcher

Every command is an entry in the catalogue, `packages/quilltap/lib/cli/catalogue/` (one file per
namespace, assembled by `index.js`; the entry format is documented at the top of `index.js`). An entry
names its path (`'stores ls'`), summary, grammar, arguments, flags (each with a type: `boolean`,
`string`, `integer`, `number`, `enum` or `time`), aliases, effect (`read`, `write`, `destructive`) and
what raises it (`raises`, `writeGuard`, `dynamicEffect`; see [Effect classes and guards](#effect-classes-and-guards)),
whether it needs the server, how the instance is resolved (`instance`: `all`,
`no-registered-default`, `explicit-only` or `none`), whether the SQLite driver is checked first, its
examples (invented names only) and its handler (`[module under lib/, export name]`). An entry with no
handler only groups others; naming it alone prints its help.

- **`lib/cli/args.js`** (`parseLine`) reads the whole line once against the catalogue. The global
  flags (`GLOBAL_FLAGS`: `-i`, `-d`, `--passphrase-file`, the hidden `--passphrase`, `-p`, `--json`, `-q`/`--quiet`, `--full`,
  `--blobs`, `--no-color`, `--read-only`, `--no-input`, `-h`, `-v`) are taken anywhere. A flag may
  have long `aliases` (`--yes` for `--write`), reaching the command under its own name. Bare words are matched against the command tree greedily until one is not a child; that
  word and the rest are arguments. A command's own flags must come after its command words: one seen
  before them is a `FLAG_POSITION` error that names the command it belongs to. Unknown words and flags
  are `UNKNOWN_COMMAND` / `UNKNOWN_FLAG` with the nearest match (edit distance 2, or a unique prefix).
  A value is checked against its flag's type and reaches the command as typed (the global `--port` as
  a number). More words than an entry's `args` is `UNEXPECTED_ARGUMENT`, unless one is variadic.
  `-h`/`--help` anywhere returns the help of the deepest command named, before anything else is
  checked. Bare `quilltap` is `start`: the top of the
  tree takes `start`'s flags. Every mistake throws `CliUsageError` (`lib/cli/errors.js`), which exits
  2. The parser knows only the catalogue's commands; see [Old spellings](#old-spellings).
- **`lib/cli/dispatch.js`** (`run(argv)`) parses, prints help (`lib/cli/help.js`) or the version,
  checks the SQLite driver for entries that open a database, installs the run's output sink
  (`lib/cli/output.js`), builds the context and calls the handler as
  `handler({ args, flags, globals }, ctx)`. `ctx.instance()` is the only way a command gets its instance: it
  hands the global flags to `resolveDataDirAndPassphrase` with the entry's `instance` fallbacks, once
  per run. Before that, `run` turns the passphrase flags into the one `globals.passphrase`
  (`resolvePassphraseFlags`): `--passphrase-file <path>` is the file's content less one trailing
  `\n` or `\r\n` (an unreadable or empty file, or both flags, is exit 2), and `--passphrase <pass>`
  is used as given with a `PASSPHRASE_ON_COMMAND_LINE` warning that never holds the value; no
  command reads the file itself, and the tool calls of `quilltap mcp` reuse the result; `ctx.namedInstance()` is that instance only when `-i` or `-d` named one. `ctx.server()`
  is the only way a command reaches the running server (see
  [The server client](#the-server-client-libcliserver-clientjs)). Under `--json` it prints the handler's result as the envelope, or the
  error envelope; in text mode the handler has printed its text and an error prints as `Error:` and
  `Hint:` on stderr. It returns the exit status from the error's code (`lib/cli/errors.js`);
  `bin/quilltap.js` is `run`, then `process.exitCode`, and is the only file that may say
  `process.exit`. Before the handler it applies the
  guards (`checkGuards`; below); a `json: false` entry (`start`, `db repl`, `mcp`) then refuses `--json` with
  `FLAG_CONFLICT`. `--no-input` is set on the sink when given or when stdin is not a terminal.
- **`lib/cli/help.js`** renders the top-level help, each command's help and `quilltap commands`
  from the catalogue. It loads no command module: `help-runs-nothing.test.js` replaces every one with
  a stand-in and checks `--help` on every entry loads none and resolves, locks, opens and fetches
  nothing.
- **`lib/cli/completion.js`** writes the bash, zsh and fish completion scripts from the catalogue
  into the templates under `lib/completion/` (see "Shell-completion internals" below).
- **Command modules** export `handlers` (`module.exports = { handlers, … }`), keyed by the export
  names their entries give. A handler reads `input.flags` (keyed by long flag name), `input.args`
  and `input.globals`, never the command line; it returns its data (or `result(data, { page })` for a
  list) and throws a `CliError` to fail. It prints, in text mode only, through the sink (`ctx.out`, or
  `out()` from `lib/cli/output.js` deeper down), and never calls `process.exit` or writes to a stream
  itself; most modules turn `input` into their own options object with
  an exported `options(input)`. `bin/quilltap.js` has no command names. The server launcher is
  `lib/start-command.js`, `db sql|tables|count|repl` are `lib/db-raw.js`, and `lock status|clean|override`
  are `lib/lock-commands.js`.

Adding a command: add its entry to the namespace's catalogue file, export the handler from its module
under `handlers`, and give it at least one example. The tests that hold the line:
`catalogue-coverage.test.js` (every handler named exists and every exported handler is named; bin has
no command switch; nothing in `lib/` reads `process.argv`; only `dispatch.js` calls the resolver),
`args.test.js`, `help-runs-nothing.test.js`, `help-example-names.test.js` (example instance names are
`Sandbox`, `Novel` or a `<placeholder>`, in the catalogue, the README and `help/cli-*.md`) and
`catalogue-examples-parse.test.js`. The last parses every example and compares what reaches the module
with `fixtures/pre-catalogue-parse.json`, recorded from the parsers the catalogue replaced; a new
command's examples are covered by its first check only (that they reach the command), so a new
example needs no fixture. The recorded lines are 4.16 spellings, which no longer parse; the test
respells each (`currentArgv`) before parsing, so it still pins that a renamed command receives what
the old one did, and it checks that each recorded old spelling is now a usage error.

## Effect classes and guards

Spec §5.5. `lib/cli/effects.js` answers, from an entry and a line, the class (`effectOf`: the entry's
`effect`, raised by `raises` — `{ force: 'destructive' }`, or `'<name>'` for an argument, as
`instances default <name>`) and whether it needs `--write` (`isGuarded`: every destructive line, and
the five writes whose `writeGuard` says so — `true`, or a flag name, `'repair'` for `memories
validate`; §5.5's four and `plugins upgrade`, which installs plugin code from npm into the server). `catalogue/index.js` adds the class flags: `--write` (short `-y`, alias `--yes`) on every
entry that can write, `--dry-run` on every entry that can need `--write` (an entry's own `dry-run`,
`stores sync` and `memories maintain`, keeps its meaning).

- **`checkGuards`** (dispatcher, before the handler loads): `--write` with `--dry-run` is
  `FLAG_CONFLICT`; `--read-only` or `QUILLTAP_READONLY` refuses a write or destructive line with
  `READ_ONLY`; a `needsInput` entry (`db repl`) is `INPUT_REQUIRED` under `--no-input`.
- **`ctx.confirmWrite(preview)`**: a guarded handler prints its preview (text mode, when not
  `--write`), then asks. It answers true for `--write`, false for `--dry-run` (the handler returns
  `ctx.dryRun(preview)`: the preview with `dryRun: true`, exit 0), asks `Apply? [y/N]` on a terminal
  (stdin and stdout TTYs, no `--json`, no `--no-input`), and otherwise throws `WRITE_REQUIRED` with the
  preview as `details`. A handler that finds nothing to change says `ctx.nothingToChange()` instead.
  After a guarded line without `--write`, the dispatcher fails (exit 1) a handler that asked neither,
  so a missed guard cannot report success.
- **`dynamicEffect`** (`db sql`): the class is known only once the statement is prepared. The handler
  runs a reader on a read-only connection; anything else calls `ctx.refuseIfReadOnly('destructive')`,
  goes through the write door (below), and previews it inside `BEGIN … ROLLBACK` (`previewStatement`). A statement
  that cannot run in a transaction (`VACUUM`, a journal-mode change) and `ATTACH`/`DETACH` (which
  create files) are not run in a preview.
- **Questions** go through `lib/cli/input.js` (`requireInput`, `askLine`, `askYesNo`);
  `promptPassphrase` (`db-helpers.js`) calls `requireInput` too. Under `--no-input` a question is
  `INPUT_REQUIRED`. No question takes its default silently there: `instances add` needs the global
  `--passphrase-file` (or `--passphrase`) or its `--no-passphrase`, and `instances restore-key --write` the same, checked before
  the lock (its WRITE_REQUIRED hint names both).
- **The tests:** `guards.test.js` holds the inventory (every command's class, raises and guard) against
  the catalogue and drives every guarded and every writing line through stand-in modules;
  `guards.integration.test.js` drives the real guarded commands on a fixture instance and a stub
  server and checks that nothing changed without `--write`.

## Old spellings

Spec §5.7. 4.17 renamed some commands (`sync`, `memory-diff`, `db characters archive`, `db chats`) and
turned raw `db`'s flags into commands (`db "<SQL>"`, `db --tables`, `db --count T`, `db --repl`,
`db --lock-*`, `--llm-logs`/`--mount-points`, `migrations run --dry-run`, `stores docker-mounts
--format json`). The old spellings ran as hidden aliases, each after a `DEPRECATED_ALIAS` notice,
from 4.17 through 4.19. **4.20.0 removed them**, with `lib/cli/aliases.js`, the catalogue's
`{ spelling, inject, until }` alias objects, `catalogue.aliases`, the `legacy` entry flag and the
`notices` on a parse. An old spelling is now an ordinary usage error (`UNKNOWN_COMMAND`,
`UNKNOWN_FLAG`, `BAD_VALUE`), and the `db` entry only groups its verbs. One refusal is kept on
purpose: `migrations run` is a hidden entry whose handler exits 2 and points at `migrations pending`,
with or without `--dry-run`. An entry's `aliases` are now strings only: the permanent second names
(`docs` for `stores`, `dir`, the `instances` synonyms), which say nothing. `chats show --last` (a
hidden spelling of `--limit`) and `instances restore-key --force` were never dated and stay. `args.test.js`
pins that each removed spelling is a usage error.

## Output and exit codes: `lib/cli/output.js`, `lib/cli/errors.js`

The output module is the one door for everything a command prints (spec
[refactor-4-17-cli-surface.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17-cli-surface.md) §5.4; the user-facing account is
the README's "Output and exit codes").

- **The sink.** `createOutput({ json, quiet, full, blobs })`, installed per run by the dispatcher and
  reached as `ctx.out` or `out()`: `line`/`write`/`bytes` (the text result, stdout; nothing under
  `--json`), `table(rows, { columns })` (the compact table: aligned, no index column, cells cut at 120,
  BLOBs as `<blob N bytes>`), `note` (stderr; silenced by `--quiet`), `errorLine` (stderr, never
  silenced: a per-item failure in a command that carries on), `warn(code, message, { text, always })` (the
  envelope's `warnings[]`, and stderr in text mode; `always` prints it even under `--json`/`--quiet`, for a
  risk taken now such as overriding a live lock), `streamFrom(readable)` (a file copied to stdout with
  backpressure), `progress` (stderr, terminal only), `prompt` (a
  question: stdout, or stderr under `--json`), `streamItem` (NDJSON, for `logs -f --json`), `palette`,
  and `noInput` (read by `lib/cli/input.js`). Text
  lines go through `console.log`/`console.error`, so a test that watches the console still sees them.
- **A reader that goes away.** `output.js` listens for `EPIPE` on the process's stdout and stderr
  (`guardProcessStreams`): a reader that closes the pipe early (`quilltap … | head -1`) stops the
  output without a stack trace, the command finishes, and `bin/quilltap.js` exits with the status the
  command earned (`onPipeClosed`). Any other write error is thrown. `epipe.integration.test.js` holds
  the line.
- **The envelope.** `successEnvelope` / `errorEnvelope` / `writeEnvelope`. `data` goes through
  `prepareForJson`: Buffers become `{ blob: { bytes } }` (`--blobs` adds `base64` or `hex`), and in a
  list (a result with `page`) strings over 2,000 characters are cut, counted in one `TRUNCATED_TEXT`
  warning, unless `--full`. `instance` is `{ name, source }` from whatever `ctx.instance()` resolved;
  `ctx` records a `DEFAULT_INSTANCE` warning (envelope only) when the source was a default.
- **Lists.** An entry with `list: true` gets `--limit` (integer, default 50 or `defaultLimit`),
  `--offset` and `--all` from `catalogue/index.js`. The handler calls `listBounds(input.flags)`, applies
  them (in SQL, or `pageOf` for an in-memory list) and returns `result(rows, { page: makePage(…) })`.
  The dispatcher adds a stderr note in text mode when `page.more`.
- **Errors.** `CliError(code, message, { hint, candidates, details })`; `EXIT_TABLE` maps each code to
  its status (0 ok, 1 error, 2 usage, 3 not found, 4 ambiguous, 5 locked, 6 server, 7 conflict, 8
  problems found). `codeForHttpStatus` maps a server answer (400 → 2, 404 → 3, 409 → 7, 423 → 5, 5xx →
  1). `stores delete` words one refusal itself (`fileInUse`, `docs-commands.js`): the server's 400
  `FILE_HAS_ASSOCIATIONS` is `CONFLICT` (7), with the uses in `details.associations` (#1030). A command
  whose check finds problems prints its report in text mode, then throws `PROBLEMS_FOUND` with the report as `details`. `CliUsageError` is the parser's (always 2). A thrown
  value that is not a `CliError` is `ERROR` (1).
- **Schemas.** Each runnable entry names its `data` schema (`output`), defined once under
  `catalogue/schemas/<namespace>.js` and assembled by `catalogue/schemas.js`; `commands --json`
  carries them. `output-schemas.integration.test.js` runs every read command against a fixture
  instance built from `docs/developer/DDL.md` (`__tests__/helpers/cli-fixture-instance.js`) and checks
  `data` with the validator in `lib/__tests__/helpers/schema-validate.js`.
- **The tests that hold the line:** `cli-chokepoints.test.js` (`process.exit` only in bin; `console.*`
  and `process.std*.write` only in `output.js`; `\x1b[` only in `colour.js`; the literal
  3000 only as `start`'s default; `fetch(` and `localhost:` only in `server-client.js`), `envelope.test.js`,
  `exit-codes.integration.test.js` (one case per row of the table) and the schema test above.

## The server client (`lib/cli/server-client.js`)

Every call the CLI makes to a running Quilltap server goes through this module; `cli-chokepoints.test.js`
holds that `fetch(`, `get` and `request` of Node's `http` and `https`, and `localhost:` appear nowhere
else in `lib/` (the theme registry's two downloads and the one of `download-manager.js` are the exceptions:
they ask the internet, not a Quilltap server). A
handler asks `ctx.server({ need, why })`, which calls `connect(globals, ctx.instance(), …)` once per
run and caches the client.

- **Lookup** (`locateServer`, pure): `--server-url`, else `QUILLTAP_URL`, else `--port`, else the
  resolved instance's lock when `getLockStatus` calls it `active` and it records a port. Both go
  through `localBaseUrl(port, bindAddress)`, the one place the CLI spells a local URL: `bindAddress`
  is the lock's `host` (for `--port`, only when a live lock records that same port) or, in
  `start-command.js`, the address given to the server. Loopback, every-interface, missing and unusable
  addresses become `localhost`; anything else is called by its own address, IPv6 bracketed (#950).
  Otherwise there is no server and no port is guessed: 3000 is only `start`'s default listen port (the literal-3000 chokepoint allows
  `start-command.js`, its help text and nothing else). The lookup carries the instance's lock status
  whatever the source, for the identity check.
- **Identity** (`findServer`): `GET /api/v1/system/status` with a five-second limit, then
  `judgeIdentity`: the reported `lock.pid` and `lock.startedAt` against the lock record → `confirmed`
  or `WRONG_INSTANCE`; a 404 → `unsupported` plus an `IDENTITY_UNCHECKED` warning; `locked: true`
  with `lock: null` → `SERVER_LOCKED` at once (a server that booted locked claims the lock only after
  unlock, so retrying would only wait); an unlocked server reporting `lock: null` (still starting, or
  #570 after an HMR boundary in dev) → `unchecked` plus a warning; no lock record here and no instance
  named (a remote `--server-url`) → `unchecked` plus a warning, while a named instance with no lock is
  `WRONG_INSTANCE`; a 200 that is not a Quilltap status body → `WRONG_INSTANCE`; another HTTP status →
  `SERVER_ERROR`.
- **The three exit-6 messages**: not running (`SERVER_NOT_RUNNING`: the instance, why its lock names no
  server, and the `quilltap start …` command), running but unreachable (`SERVER_UNREACHABLE`: "held by a
  running server (process N, port P), but nothing answered … It may still be starting."; for an address
  from a flag, "Nothing answered at … (from --port)"), and another instance answered (`WRONG_INSTANCE`).
  `why` (one line from the command on why it needs the server) leads the hint.
- **`need`**: the entry's `needsServer` unless the call overrides it. `always` throws the exit-6 error;
  `optional` turns it into a `NO_SERVER` warning and `null`, and the command carries on. A form of an
  `optional` entry that cannot run without the server (`stores read --base64`, `grep --semantic`,
  `memories validate --repair`, a live `characters export`) passes `need: 'always'`. The server is asked
  where the command first needs it, so a guard's preview or a dry run that needs no server runs without
  one.
- **Requests**: `client.request(method, path, { body, headers, timeoutMs, stream, as, why, action,
  prefix })` returns the parsed body (`as: 'buffer'` the bytes, `as: 'response'` the Response) and throws
  `httpError` on a non-2xx answer (`codeForHttpStatus`, the server's own `DEST_EXISTS` → 7, the
  older-server note on an unknown `?action=` 400); `client.send` is the same exchange returning
  `{ status, ok, body, text, buffer }` for callers that word a refusal themselves (the `stores` verbs).
  Each request has `AbortSignal.timeout(timeoutMs)`, 30 s by default and `LONG_TIMEOUT_MS` (10 minutes)
  for sync, scan, reindex, embed, archive, export and the memory jobs; `stream: true` limits only the
  wait for the headers (`dev memory-diff`'s NDJSON). No answer in time is `SERVER_UNREACHABLE`.
- **`describeServer`** is the never-throwing form for `status` and `doctor`; **`waitForServer`** polls the
  status endpoint for `start -o` (up to 120 s, abandoned when the server exits).

Tests: `server-client.test.js` (stub HTTP servers in the test process, the client in a child process
with Node's real `fetch`, `helpers/server-client-runner.js`), `server-port-resolution.test.js` (the
lookup through the dispatcher's context), `status-commands.test.js`, and the `fetch` stand-ins in
`helpers/server-stub.js`, which answer the identity check for the command tests.

## Small shared modules: `lib/cli/`

- `lib/cli/colour.js` is the only file that spells an ANSI escape (`colour.test.js`
  and `cli-chokepoints.test.js` hold the line, generated bundles excepted). Colour is off under
  `--json`. A command takes `palette(process.stdout)` (or `process.stderr`) and
  writes `${C.red}…${C.reset}`; each field is the escape when that stream is a terminal, `NO_COLOR` is
  unset or empty and `--no-color` was not given, and `''` otherwise, decided at each use. `--no-color`
  is a global flag; the dispatcher calls `disableColour()` before any command runs. `sync-report.js` stays pure: it takes the raw `CODES` and a boolean.
- `lib/cli/time.js` (`parseTimeArg`) reads a time argument — ISO date or date-time, `now`, `today`,
  `yesterday`, or `<n>m|h|d|w` back from now — into an ISO UTC string, and throws a message naming
  the accepted forms otherwise. `memories --since/--until` use it.

## `db` verbs

Each `db` verb is a catalogue entry (`lib/cli/catalogue/db.js`) and a function in `VERBS`
(`db-commands.js`) that takes `(input, ctx)`, `ctx` from `makeCtx(dataDir, pepper, cli)` (`cli` is the
dispatcher's context, for the verbs that call the server and for the guard: `optimize`, `characters
archive` and `rehydrate` ask `ctx.cli.confirmWrite`). `handlers` wraps each: resolve the instance,
load the key, run. `runVerb(verb, input, ctx)` runs one against a ready context (tests use it with
stand-in databases and `contextFor(argv)` as `cli`). The `characters` verbs (catalogue
`characters.js`) are `charactersStatus`, `charactersArchives`, `charactersArchive`,
`charactersRehydrate` and `charactersExport`. `db-verb-help.test.js` runs `--help` for every `db`
entry. `db sql`, `db tables`, `db count` and `db repl` are `lib/db-raw.js`.

## Read verbs: `chats`, `characters ls|show`, `settings`, `jobs`, `profiles`

Phase 6 of the 4.17 CLI surface spec. Each namespace is a catalogue file (`catalogue/chats.js`,
`characters.js`, `settings.js`, `jobs.js`, `profiles.js`) and a handler module
(`chats-commands.js`, `characters-commands.js`, `settings-commands.js`, `jobs-commands.js`,
`profiles-commands.js`); the output schemas are `schemas/chats.js`, `schemas/characters.js` and
`schemas/instance-data.js`. Every one is `read`, `needsServer: 'never'`, and opens its databases
read-only through `openReadContext(cli)` (`db-helpers.js`: resolve the instance, the
default-instance hint, the key, an opener per database), closing them with `closeQuietly`.
`chats export --out` is raised to `write` (`raises: { out: 'write' }`).

- **Which messages count** is the server's `chatMessageVisibilitySql(alias, level)`
  (`lib/database/backends/sqlite/chat-message-visibility.ts`, pure, in the core bundle). Its
  `'conversation'` level is the search index's eligibility: `chatMessageFtsEligibilitySql` in
  `chat-message-fts.ts` returns it, so the index triggers, the server's search and the CLI read the
  same text. `'staff'` adds rows with a `systemSender` or `customAnnouncer`; `'all'` is every row.
  The flags are `--staff` and `--all-rows` (`--all` is the list flag that lifts the limit).
  Beside it, `chatMessageLiveSwipeSql(alias)` keeps one variant of each swipe group, the newest
  (highest `swipeIndex`, then later `createdAt`/`id`), the same judgement as `liveSwipeVariantIds`
  in `lib/chat/swipe-variants.ts`; every read verb adds it unless `--all-swipes` is given (#584).
  `chats-commands.js` turns a row into `{ id, createdAt, speaker, role, kind, content }`
  (`speakerOf`: the announcer, the Staff member through the server's `staffDisplayName`, the seat's
  character, `user`; `kindOf`: `event`, `staff`, `tool`, `message`).
- **`chats grep`** at the default level probes `chat_messages_fts` with the server's
  `buildFtsMatchExpression` plan, joins back through `chat_messages_fts_map` and re-applies the rule,
  as `chats-search.ops.ts` does; a fallback plan, `--staff` or `--all-rows` (or an instance with no
  index, `NO_INDEX`) scans `qt_text(content) LIKE ? ESCAPE '\'` and adds a `SCAN` warning with the
  number of rows read. A scan's page has `total: null` and finds `more` by fetching one row past the
  limit. Text is decoded only for the rows kept (`qt_text` after `ORDER BY … LIMIT`). Snippets are
  the server's `createSnippet` (`lib/database/repositories/fts-snippet.ts`, moved out of the global
  search route so both use it).
- **Names** (characters, chats, projects) match with the server's `foldName`
  (`lib/utils/fold-name.ts`, through the core): `resolveCharacter` (exact fold, then contains, then
  vault aliases), `resolveChat` and `resolveProject` (contains) load the candidates and compare in
  JavaScript, since SQLite's `LOWER()` folds ASCII only (#561; `db find`'s own `LIKE` searches still
  use `LOWER`).
- **`settings get`** reads `instance_settings` only (since the 4.17 fold; the `chat_settings`
  table was dropped in 4.18). A key never saved is not listed.
- **The follow-ups** `settings set`, `jobs retry` and `profiles test` are hidden entries whose
  handler is `notAvailable(command, hint)` (`settings-commands.js`): a `NOT_AVAILABLE` usage error
  (exit 2) that changes nothing, until the server route or probe each needs exists.
- **`db chats`** was the 4.16 name of `chats ls` (removed in 4.20.0), and
  `db memories` prints a one-line note pointing at `memories ls`.
- **`logs --level/--since/--until`** (`logs-commands.js` `linePredicate`, `streamFiles`) read a
  rolled stream's `<stem>.N.log` files oldest first by modification time, skipping one last written
  before `--since`; a line that is not a JSON log object never passes them.

Tests: `chats-commands.integration.test.js` and `acceptance-walkthroughs.integration.test.js` in
`__tests__/unit/packages/quilltap/` spawn the binary against `__tests__/helpers/cli-chats-fixture.js`,
whose index comes from the server's `ensureChatMessageFtsSchema` with the server's `qt_text`
registered; `__tests__/unit/lib/database/repositories/fts-query-cli-parity.test.ts` holds the core
bundle's `chatMessageVisibilitySql`, query plan and snippet to the server's.

## Themes: the app's engine, bundled

`quilltap themes` works both with and without a running server. When a server for the instance can be
found (from `--server-url`, `QUILLTAP_URL`, `--port`, or the instance lock), the six mutating verbs
that change an instance's themes or registries — `install`, `uninstall`, `update`, `registry add`,
`registry remove` and `registry refresh` — ask the running server to make the change through the
`/api/v1/themes` routes so it takes effect at once and no two processes write `<data>/themes/` side
by side (`needsServer: 'optional'` in the catalogue). If a server is located and cannot be reached,
is locked, belongs to another instance, or refuses the request, the command fails with the server's
reason and writes nothing locally (never falling back to writing the files). Note that setting
`QUILLTAP_URL` or passing `--server-url` sends these changes to that server. A lock that is held
(`active` or `suspect`) but records no address is still a server: the command fails with `CONFLICT`
(exit 7) and asks for `--port` or `--server-url`. When no server is running, the CLI makes the
change directly through the app's bundled theme engine. `update` through a server stops at the
first answer of 500 or more, or when the server stops answering, and its error carries the themes
already updated in `error.details.updates`. Offline, `registry refresh` checks an index against its
registry's key before it replaces the shared cache entry, and `search` and `update` skip a cached
index that does not verify (`REGISTRY_NOT_VERIFIED`): the cache stores no "verified" mark, so both
sides check on every read (`assessRegistryIndex`, carried in the bundle). `list`, `search`,
`validate`, `create`, `export`, `registry list`, `registry keygen` and `registry sign` never need a
server. `scripts/build-cli-theme-engine.mjs` bundles `lib/themes/cli/index.ts` (the archive module
`lib/themes/bundle-archive.ts`, the engine under `lib/themes/engine/`, the refusal rules and the hook
catalogue) with esbuild (through `scripts/lib/cli-bundle.mjs`) into
`packages/quilltap/lib/theme-engine.generated.js`, with `yauzl` left external (a CLI dependency) and
`@/lib/logger` replaced by a stub that is silent unless `QUILLTAP_THEME_DEBUG` is set. Validation,
extraction (one routine, realpath-aware, refusing links) and packing (`zip` run with an argument
list) are therefore the app's own, byte for byte.

The bundle also carries `lib/themes/theme-files.ts` (and `lib/files/staged-swap.ts`), the one reader
and writer of the list of theme registries (`themes/sources.json`), the shared registry cache
(`themes/.cache/`), and the installed-themes index (`themes/themes-index.json`), as well as the
staged install and uninstall routines. `registry list`, `add`, `remove` and `refresh` use it on the
instance's themes folder, and the server uses it through `registry-client.ts`. A list that cannot be
read fails the command (exit 1) with a message that names the file, and the file is not changed. An
entry that does not fit is left where it is; `registry list` names it in an `UNUSABLE_REGISTRY`
warning, and `registry refresh` reports any non-disabled unusable entry as failed. `registry add`
refuses what the list could not read back (`BAD_VALUE`, exit 2). With no list yet, the CLI starts it
as the server does: with the official registry when `QTAP_OFFICIAL_REGISTRY_PUBLIC_KEY` (or its
`QUILLTAP_` fallback) is in the CLI's own environment. `registry refresh` validates each fetched index
against `RegistryIndexSchema` before writing through `registryCache`, sweeps stale cache files
afterwards, and warns rather than dropping results if saving fetch dates fails; `search` and `update`
read whatever the app or CLI has cached without making a network request; `update` offers only a newer version of a theme installed from a registry, and takes each theme's first registry entry that this Quilltap can wear, in registry order (`isThemeUpdate` and `isOfferableRegistryTheme` in `theme-files.ts`, the app's own update check), and prints why when a named theme was installed from a file. `install`, `update` and
`uninstall` run through the engine's staged swap so a failure leaves the previous theme and index
entry intact; if another process is already installing or removing the same theme (holding its
`.locks/<id>.lock` file), `install` and `uninstall` fail with `CONFLICT` (exit 7, matching the
server's HTTP 409) without touching disk, and so does an `update` in which every theme that failed
was busy (an update with any other failure exits 1). An unreadable `themes-index.json` fails the command and is left alone, while a
malformed one is set aside as `themes-index.json.damaged-<time>` and rebuilt from the theme folders
(including on `themes list`, which is an accepted write during a read command). `install` and
`validate` take a file and refuse an http(s) address (`BAD_VALUE`, exit 2).

Never edit the generated file. After any change to what it bundles, run
`npm run build:cli-theme-engine`; `npm run lint` runs the build with `--check` and fails while the
file is stale. CLI tests: `packages/quilltap/lib/__tests__/theme-commands.test.js`.

## The core: the server's own modules, bundled

Where the CLI and the server make the same decision about an instance, the CLI runs the server's
code for it rather than a copy. `lib/cli-core/index.ts` holds only `export … from` lines naming
server modules where they already live; `scripts/build-cli-core.mjs` bundles it with esbuild into
`packages/quilltap/lib/cli-core.generated.js` (CommonJS, Node 20, minified with names kept,
`better-sqlite3` external). The CLI requires the bundle on first use, so a command that needs none
of it loads none of it. The esbuild setup and the write-or-check step are
`scripts/lib/cli-bundle.mjs`, shared with the theme-engine script.

Today the core carries the connection steps: `openEncryptedDb` (`db-helpers.js`) opens the driver
and hands the connection to the server's `prepareConnection` with `MAIN_DATABASE_CONNECTION`,
`LLM_LOGS_CONNECTION` or `MOUNT_INDEX_CONNECTION` (its `connection` option: `main`, `llm-logs`,
`mount-index`; `openMainDb`, `openLlmLogsDb` and `openMountIndexDb` pick it), and the pepper it was
given or `null`, never `ENCRYPTION_MASTER_PEPPER`. So every CLI connection has `qt_text()`, and the
LLM logs have `REGEXP`, as the server's do. Compressed text is decoded by the core's `blobToText`
(`decodeText`, `decodeCompressedTextInRows` in `db-helpers.js`).

It also carries addresses, store names and retention windows. The `qtap://` codec is the server's
(`parseQtapUri`, `isQtapUri`, and `formatDocStoreUri`, which prints a store by its id when its name
is ambiguous or is `self`, `project` or `general`); the CLI has no `qtap-uri.js` of its own. A store
argument is resolved by `findStore(db, spec)` (`db-helpers.js`), which loads `doc_mount_points`,
reports two stores whose names fold alike under `foldStoreName` as ambiguous, and otherwise returns
`matchStoreRef`'s answer (name, then id, then a former name); the `docs` verbs and `sync` call it,
and nothing in the CLI matches a store name in SQL. The previews, `stores ls`, `stores tree`,
`stores read` and `stores write` clean a typed store path through `cleanStorePath`
(`docs-commands.js`), and nothing in the CLI tidies one by hand: it runs the server's
`normaliseRelativePath` (`lib/mount-index/relative-path.ts`) and turns `INVALID_PATH` into a usage
error (exit 2) in the server's words (#1034). Whether a file that `stores read` takes from a folder is
text is the server's `isValidUtf8` (`lib/mount-index/valid-utf8.ts`), never a decode that replaces
what it cannot read without a word (L195). Path equality and folder membership in the CLI's SQL
come from `store-path-sql.ts` through the core bundle, so letter case (A to Z) does not matter and
`_` and `%` in a folder name are literal. `maintenance` takes its windows from
`retention-windows.ts`, and `status` reads the stale-chat window from the `dataRetention` setting
with `staleChatDaysFromSetting`.

And it decides which instance. `resolveInstanceRoot` (`lib/paths/instance-root.ts`) takes everything
about the process as arguments (flags, `fallbacks`, the environment, the home folder, the platform,
`inDocker`, and the registry as `lookupInstance` / `defaultInstanceName` / `folderExists`) and
answers `{ root, dataDir, source, instance, unusableDefault? }`. Order: both flags is an error;
`--data-dir`; `--instance`; with `fallbacks: 'explicit-only'` nothing else; `QUILLTAP_DATA_DIR`
outside Docker (`expandHome`d); with `fallbacks: 'all'` the registered default, unless its lookup
throws or its folder is gone; then `/app/quilltap` in Docker or `platformAppDir`. The server takes
`platformAppDir` and `expandHome` from the same file (`lib/paths.ts`) and keeps its own
`isDockerEnvironment`; the CLI's Docker test (`isDockerContainer` in `db-helpers.js`) is the same
one: `DOCKER_CONTAINER=true` or `/.dockerenv`. An `/app` folder is not a marker, because an ordinary
host may have one (#944). The CLI's one door is `resolveDataDirAndPassphrase` (`db-helpers.js`), and
only the dispatcher calls it (`ctx.instance()` in `lib/cli/dispatch.js`), with the fallbacks the
command's catalogue entry names: every subcommand, `themes` included, uses `fallbacks: 'all'`;
`start` uses `'no-registered-default'`, and `serverStartTarget` hands the child `QUILLTAP_DATA_DIR`
only when a flag named the instance; `instances restore-key` (`dbkey-restore.js` `resolveTarget`,
given `ctx.instance`) uses `'explicit-only'`. An unusable default prints one stderr warning per
process and falls through. The registry's own folder (`instances.js` `getAppDir`) is
`platformAppDir`, not Docker-aware. Nothing else in the CLI reads `QUILLTAP_DATA_DIR` or spells an
OS folder.

**The write door.** A command that writes to a database file itself does it inside
`withWriteSession({ dataDir, pepper }, { purpose }, work)` (`lib/write-door.js`), which claims the
instance lock, then checks the version, and only then gives `work` its `openForWrite('main' |
'llm-logs' | 'mount-index', { mustExist })`. When `work` ends, its connections are closed and then the
lock is released. Load the key first: it may ask for a passphrase, and that is no time to hold the lock.
The version rule is the server's, from the core: `readHighestAppVersion`
(`lib/startup/highest-app-version.ts`) and `isOlderThanInstance` (`lib/utils/semver.ts`). An older CLI
gets `VERSION_TOO_OLD` (exit 7). Purpose `'copy'` skips the check, for `db backup` alone.
`withInstanceLockOnly` skips it for `instances restore-key`, which runs when no key opens the databases.
The fences in `cli-chokepoints.test.js` fail on a lock claimed, or a database opened for writing,
anywhere else. Tests: `lib/__tests__/write-door.test.js`, and the refusals of each command in
`__tests__/integration/packages/quilltap/exit-codes.integration.test.js`.

And it carries the instance lock's shared half: `lib/database/backends/sqlite/instance-lock-core.ts`,
the server's own records, constants, verdict (`decideLockClaim`), file primitives (`readLockFile`,
`writeLockFile`, `createLockFileExclusive`, `buildLockRecord`, `addHistoryEntry`,
`detectEnvironmentType`), process probes (`isPidAlive`, `pidLooksLikeNode(pid, { env })`) and claim
mutex (`replaceLockUnderClaimMutex`, `removeLockUnderClaimMutex`, `waitForClaimMutex`).
`lock-helpers.js` keeps the CLI's lifecycle around it: `acquireWriteLock` / `releaseWriteLock`, a
heartbeat that stops beating when the lock is lost (the server's shuts the server down instead),
the exit handlers, `readLockRecord` and `getLockStatus` (whose `corrupt` covers both an unreadable
file and one that is not a JSON object). Finding the server from the lock is the server client's
(`lib/cli/server-client.js`). `assessLockRecord` is the core's
`decideLockClaim` behind the CLI's `active` / `suspect` / `stale` wording, with the reason strings
`lock status` prints; `assessLock` probes with `process.env` less the variables no child inherits.

**Child environments.** The core also carries `lib/process/withheld-env.ts`:
`CHILD_ENV_WITHHELD_KEYS` (`ENCRYPTION_MASTER_PEPPER`, `QUILLTAP_DB_PASSPHRASE`) and
`withoutWithheldEnv(env)`, the list the server's `childProcessEnv` drops. Every process the CLI
starts gets `withoutWithheldEnv(process.env)`: the lock probe's `ps` / `tasklist`, the browser
opener of `start -o`, and `npm rebuild` in `native-modules.js`. The server forked by `quilltap start`
is the one exception and gets the whole environment. `child-process-env.test.js` holds this.
`lock clean` and `lock override` remove a lock through the core's `removeLockUnderClaimMutex`.

And it carries the key file and the archive bundle. `lib/startup/dbkey-file.ts` is the server's own
`.dbkey` format: `dbKeyPathFor`, `readDbKeyFile` (null when absent, throws on a file it cannot
parse, drops the legacy `hasPassphrase` flag; the CLI's wrapper passes `readOnly`, so a CLI read never rewrites the file), `writeDbKeyFile` (mode 0600, owner kept, atomic through `lib/files/atomic-write-core.ts`, in place with a warning where no rename is possible; `writeDbKeyFileContent` is the one write, which `restore-key` also uses for its backup and to put a backup back), `wrapPepper`,
`unwrapPepper` (a 16-byte GCM tag and the `pepperHash` check; null on any failure) and
`rewrapDbKey`, which carries every field outside `KEY_WRAPPER_FIELDS` across. `dbkey.js` keeps the
CLI's `dataDir` signatures around it, so `db-helpers.loadDbKey`, `instances.verifyPassphrase` and
`restore-key` do not change; its `decryptDbKey` throws one message, "That passphrase does not open
this instance's key file, or the key file is damaged.", when `unwrapPepper` answers null. The
server's `dbkey.ts` keeps the state machine and `version-guard.ts` patches `minServerVersion`
through the same read and write. `characters export` opens an archived character's bundle with the
core's `decryptArchive` (`lib/characters/archive-format.ts`): `tryDecryptArchiveBundle`
(`db-commands.js`) answers null on `ArchivePassphraseMismatchError` and lets the core's
`ArchiveFormatError` or `ArchiveIntegrityError` stand. The server's `archive-crypto.ts` adds only
the default passphrase (`resolveArchivePassphrase`).

The core stays pure. `lib/cli-core/inputs.json` lists every file the bundle may contain; the build
fails, in both modes, when esbuild's inputs differ from it, and
`__tests__/unit/cli/cli-core-purity.test.ts` walks the imports from the entry and fails on anything
but a Node built-in, a type or another listed file, and on the logger, the repositories, instance
settings or zod. There is no logger stub: a module the core reaches that logs takes
a `log` argument. To add a module, check that it meets that rule (split the pure part out if it does
not), add an `export … from` line and its files to `inputs.json`, and rebuild.
`__tests__/unit/cli/cli-no-hand-twins.test.ts` scans the CLI's own JavaScript and fails when a
retired copy comes back (the offline store writes, a hand key pragma, a hand text codec, a hand
`qt_text` / `regexp` registration, a `'qtap://'` literal, a store name matched with SQL `LOWER`, a
hand-set `*_RETENTION_DAYS`, an `'Application Support'` literal, a read of
`process.env.QUILLTAP_DATA_DIR`, a hand-set `HEARTBEAT_FRESH_MS` or `CLAIM_MUTEX_*_MS`, a
`QUILLTAP_PROCESS_PATTERN`, a `function linkFileIntoPlace`, a `pbkdf2Sync(`, `createCipheriv(` or
`createDecipheriv(` call, the `__quilltap_no_passphrase__` sentinel).

The previews of `stores write` and `stores copy` (`previewWrite` and `previewCopy`, both over
`planDestination`, `docs-commands.js`) name the path the server will store under, offline:
`possibleStoredBlobPaths` and `mimeForExtension` (`lib/mount-index/stored-blob-path.ts`), with the
theme-draft exemption from `isUnderThemeDraftsFolder` (`lib/themes/drafts/folder.ts`) and the
`generalMountPointId` setting. `previewCopy` applies that rule only when the source is a folder store
or the copy overwrites an existing file; a new copy between two database-backed stores keeps the
typed name (#1035). The JSON of both carries `refused`, and `requestedPath` when the stored name
differs. After the real run `judgeStoredWrite` judges the checksums of `write`, `copy` and `move`: a
different checksum is a converted picture, not a mismatch, when the server's answer says
`converted: true`. The stored path alone does not tell, because a large lossless WebP is re-compressed
under its own name (#1097); it is the sign only when the answer has no `converted` (an older server).
Any other different checksum is `ERROR` (1).

Never edit the generated file. After any change to a file in `inputs.json`, run
`npm run build:cli-core`; `npm run lint` runs it with `--check` and fails while the file is stale.
The grep-tests that scan `packages/quilltap/lib` skip `*.generated.js`: a bundle's source is
scanned where it lives. CLI tests: `llm-logs-regexp.test.js`, `find-store.test.js`,
`qtap-uri.test.js`, `maintenance-status-window.test.js`, `instance-resolution.test.js` and
`platform-paths.test.js` in `packages/quilltap/lib/__tests__/`; the resolver's own table is
`__tests__/unit/lib/paths/instance-root.test.ts`. The lock's are
`__tests__/unit/packages/quilltap/lock-helpers.test.js` (with the verdict table,
`instance-lock-verdicts.fixture.json`, which the server's `instance-lock.test.ts` runs too),
`lock-commands-output.test.ts` and `lock-clean-refusal.test.ts` in `__tests__/unit/cli/`. The key
file's are `dbkey-cli-format.test.ts` and `dbkey-core-round-trip.test.ts` in
`__tests__/unit/lib/startup/` (both directions over real files, the archive bundle through
`tryDecryptArchiveBundle`) and `dbkey-restore.test.js` in `packages/quilltap/lib/__tests__/`.

## Plugins: the kit, bundled (`lib/plugin-commands.js`), and the server verbs

`quilltap plugins create|validate|link|unlink` (refactor-4-17-plugin-contract.md §5.10) run the
server's own code from `plugin-kit.generated.js`, the second bundle `scripts/build-cli-core.mjs`
writes, from `lib/cli-core/plugins/index.ts` and its own `inputs.json` (purity, the exact input list
and `--check` in lint as for the core). It holds `checkPlugin` (`check.ts`), the templates and the
names they derive (`templates/`), and `load-module.ts`, so `validate` loads a plugin exactly as the
host does. The SDK is not bundled: `checkPlugin` lends it from a Quilltap checkout's
`plugins/dist/_sdk/` when the plugin folder is inside one (`findQuilltapCheckout`), else from the
plugin's own `node_modules` (`loadPluginModuleFile`'s `sdkFrom: 'node-modules'`), and takes the
schema, `assessContract` and `checkExportShape` from that copy, so a plugin is checked against the
SDK its author built with. The check provides no host services (only `lib/plugins/host-services.ts` does), so the
plugin runs as it would standalone, and its console output, its logger's lines included, is
captured into the report (`output`), so `--json` stdout stays one envelope. The inline-SDK warning
(`findInlineSdk`) looks for the runtime's `SDK_RUNTIME_MARKER`, read from the lent SDK, which the
runtime keeps in a bundle that inlines its logger or `pluginError` from SDK 1.1.0 on (#574); for a
bundle that inlined SDK 1.0.0, whose marker a bundler dropped, it falls back to the logger
factory's host-service key, read from the lent SDK's text (`inlineSdkSignature`).

Classes: `create` is a write (it writes files), `validate` a read, `link` a write raised to
destructive by `--force` (it replaces a link already there, so it needs `--write` and has a dry
run), `unlink` a write (it removes only a link). `link` and `unlink` refuse an instance folder that
does not exist and never replace or remove anything that is not a link. After either, the server
the instance's lock records (or `--port` names) is asked `POST /api/v1/plugins?action=reload`; no
server means a note, a failed request a `RELOAD_FAILED` warning, and the link stands either way.
`reloadServer` takes the command's mode (#600): after `link` the plugin should be in the reloaded
list (absent is `NOT_LOADED`, with errors `LOAD_ERRORS`); after `unlink` it should not (absent is
success, present is `STILL_LOADED`), and the failure messages begin "Linked, but" or "Unlinked,
but" to match.
The reload goes through the server client, so the identity check applies (a wrong server is a `RELOAD_FAILED` warning).

`plugins ls`, `check` and `upgrade` (`lib/plugin-server-commands.js`; plugin contract spec Phase 10)
ask the running server for everything (`needsServer: 'always'`; no offline fallback, since only the
server knows what loaded). `ls` (read, a list) reads `GET /api/v1/plugins` (each plugin's `contract`,
`registryErrors` and `loadErrors`; the scan's refusals in `errors`) and the start-up check, `GET
/api/v1/system/plugins?action=upgrades`, which costs no network call and is skipped quietly on an
older server. A plugin's `state` is `loaded`, `off`, `failed` (switched on, `loadErrors` not empty)
or `refused` (in `errors`); sources print as `bundled`, `npm`, `linked`. `check` (read) runs `GET
/api/v1/plugins?action=check-upgrades`, the Upgrades view's own read, which asks npm and records
nothing; each npm plugin is `update`, `no-update`, `check-failed` (in the answer's `failed`: npm
could not be asked, the reason in `why`, plus a `CHECK_FAILED` warning), `needs-newer-quilltap` or
`built-for-older-contract`, with the newest version not offered and why. `upgrade` is a guarded write
(`writeGuard: true`): it plans from the same two reads (with a name and `--to`, that version, and no
check), previews, asks `confirmWrite`, then posts `?action=install { packageName, version }` once per
plugin, one at a time, with `LONG_TIMEOUT_MS`, and reads the list again to report the version each
now runs. A refusal (400, "Kept version X: …" when the new copy failed to load) marks that plugin
failed and the rest still run; any failure throws `ERROR` (1) with the per-plugin results as
details; a server that stops answering stops the run (exit 6). Bundled and linked plugins are
`CONFLICT` (7); a name is matched exactly (manifest name, package name, `@scope--name`), else by
substring, `NOT_FOUND` (3) or `AMBIGUOUS` (4). The flag is `--to`, not the spec's `--version`: the
parser reads global flags first, and `-v`/`--version` is global. The `plugins` namespace is never an
MCP tool.

Tests: `plugin-commands.test.js` (`packages/quilltap/lib/__tests__/`) runs the binary against the
fixtures in `__tests__/fixtures/plugins/kit/` and a create → build → `node --test` → validate round
trip per kind in a temp folder whose `node_modules` holds the in-tree SDK built by esbuild
(`helpers/plugin-sdk-install.js`, no network); `plugin-kit-templates.test.ts`,
`plugin-kit-check.test.ts` and `load-module-sdk-from-node-modules.test.ts` in
`__tests__/unit/lib/cli-core/`; the reload action in
`__tests__/unit/server/routes/v1/plugins/reload-action.test.ts`. The server verbs:
`plugin-server-commands.test.js` against a stand-in server (`helpers/server-stub.js`); the list's
fields in `__tests__/unit/server/routes/v1/plugins/list-plugins.test.ts` and
`__tests__/unit/lib/plugins/loader-load-failures.test.ts`.

## Migrations: a generated list for the installed CLI

`quilltap migrations` compares an instance's ledger with the migrations this version contains. In a
source checkout it reads them live from `migrations/scripts/` (`packages/quilltap/lib/migrations-source.js`).
The npm package ships only `bin/` and `lib/`, so an installed CLI reads
`packages/quilltap/lib/migrations.generated.js` instead, written by `scripts/build-cli-migrations.mjs`
with the same parser.

Never edit the generated file. After adding, removing or renaming a migration, run
`npm run build:cli-migrations`; `npm run lint` runs it with `--check` and fails while the file is
stale. CLI tests: `packages/quilltap/lib/__tests__/migrations-source-ids.test.js`.

The parser reads `migrations/scripts/index.ts` as text. A migration's description is the `//`
comment directly above its import; in an import that names several migrations, each name takes
the comment directly above it inside the braces, or else the one above the import. Its id is read
from its own `export const` in the imported file, so a file may define more than one migration
(#760). `--check` only compares the generated file with the parser's own output, so
`__tests__/unit/migrations/cli-list-matches-registry.test.ts` compares the parser's ids with the
runner's registry: a migration the parser cannot read fails there.

## The server cache (`lib/download-manager.js`)

Bare `quilltap` runs the server from the release tarball, cached per version under the CLI's own
root: `~/Library/Caches/Quilltap/cli-standalone/` on macOS, `%LOCALAPPDATA%\Quilltap\cli-standalone\`
on Windows, `$XDG_CACHE_HOME/quilltap/cli-standalone/` (else `~/.cache/…`) on Linux
(`getCacheRoot`). The sibling `standalone/` folder is the desktop shell's; the CLI never reads,
writes or deletes it (#507).

- **One folder per version**, `<root>/<version>/`, complete when it holds `server.js` and a
  `.version` equal to its name (`isVersionComplete`).
- **Atomic install** (`ensureStandalone`): download to `<root>/.download-<version>-<pid>.tar.gz`,
  extract to `<root>/.extract-<version>-<pid>/`, write `.version` last, rename into place. A complete
  folder that another process put there first wins; an incomplete one is renamed aside to
  `.stale-<version>-<pid>` and deleted.
- **In use:** bin marks the version with `.in-use/<launcher pid>` as soon as it is ready, swaps that
  for `.in-use/<server pid>` once the server is forked, and removes its markers on exit. Each mark
  touches `.last-started`. A version is in use while a marker names a live PID (`isPidAlive`, from
  `lock-helpers.js`).
- **Pruning** (`pruneCache`, after each start): keep the version just started and the two most
  recently started others, never one in use; versions are renamed to `.stale-*` before deletion.
  Leftover `.download-*`, `.extract-*` and `.stale-*` entries of dead PIDs go too.
- `--update` refuses while the version is in use; otherwise it swaps a fresh extract in.
- `linkNativeModules` runs on `<root>/<version>/` at every start, as before.
- **https only** (`downloadFile`): the first URL and every redirect hop must be `https:`. Any other
  scheme is refused before it is requested, with an error naming only the host
  (`QUILLTAP_DOWNLOAD_NOT_HTTPS`); nothing is left on disk, and `ensureStandalone` does not retry it.

The shell follows the same rules in its own root:
[standalone-cache-shell-contract.md](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/standalone-cache-shell-contract.md). Tests:
`packages/quilltap/lib/__tests__/download-manager-cache.test.js` (the cache) and
`download-stall.test.js` and `download-https-only.test.js` (the download itself).

## `quilltap mcp` (`lib/cli/mcp-server.js`)

Spec §5.9. A Model Context Protocol server on stdio for one instance, written by hand: the CLI has no
MCP runtime dependency. `@modelcontextprotocol/sdk` is a root devDependency, used only by the
conformance test. User-facing reference: the README's "MCP" section and `help/cli-scripting.md`.

- **Start.** The `mcp` entry (`catalogue/core.js`) has `instance: 'explicit-only'`, so `ctx.instance()`
  refuses to start without `-i`/`-d` (exit 2), and `json: false`. The handler sets `ctx.out.noInput`
  (stdin is the protocol, so nothing may be asked even on a terminal), refuses `--allow-writes` under
  `--read-only`/`QUILLTAP_READONLY` (`ctx.refuseIfReadOnly`), resolves the instance once, loads its key
  once with `loadDbKey` and keeps it with `pinDbKey` (`db-helpers.js`: `loadDbKey` answers a pinned
  data directory from memory for the rest of the process), then serves until stdin closes or a reader
  closes stdout.
- **stdout is the protocol's.** `output.claimForProtocol(stream, divert)` (in `lib/cli/output.js`, so
  the one-writer chokepoint still holds) returns `send(message)`, which writes one JSON line, and
  replaces `stream.write` meanwhile so that anything else written to stdout (a stray `console.log`, a
  library's notice) goes to stderr; `release()` puts it back. Each call's sink is a `--json`,
  `--quiet`, `--no-input` sink, so a handler prints nothing; the sink's `stdinReserved` makes
  `lib/cli/input.js`'s `requireStdin` refuse (`INPUT_REQUIRED`) a command that would read its content
  from stdin (`stores write` without a file). A command that reads stdin must ask `requireStdin` first,
  and one that opens a local file a caller names must ask `requireHostFileAccess` (same module, same
  sink setting) before it looks at the path.
- **`qtap://` addresses in `stores` verbs** expand through `expandAddresses(args, ADDRESS_SHAPES[verb])`
  (`docs-commands.js`): each address is a `<store> <path>` pair or one `qtap://` argument in the
  store's place; a `qtap://` argument in a path's place or after the paths is `BAD_VALUE`; at most
  `trailing` words follow the addresses (`UNEXPECTED_ARGUMENT`), and a trailing local file (`write`'s)
  asks `requireHostFileAccess`. So no expansion yields more positionals than the verb takes.
- **The rule.** Over MCP, a write changes the pinned instance's own data, through its stores,
  memories and characters, and nothing else. A tool never takes a host file or folder path (to read
  from or to write to), never changes the instance registry, themes or plugins, and never fetches from
  the internet. The catalogue carries it: `mcp: false` on an entry keeps the entry out (`themes
  validate` and every theme write, `stores sync`, `stores export`, `characters export`, `db backup`
  (each run copies every database) and `memories maintain` (its phases change memories with no
  `--write` guard)), and `mcp: false` on an argument or flag keeps that input out in every mode
  (`chats export --out`, `stores write`'s file argument, which must be the last positional,
  `stores docker-mounts --format`, `file-verify --stall-ms`). A new entry or input that takes a host
  path or acts outside the pinned instance gets `mcp: false`; `mcp-server.test.js` fails on any served
  input whose `complete` hint is `file` or `dir`, and serves a write tool only when its name is in the
  test's hand-written list. Some tools ask the running Quilltap server to do work that may call the
  instance's embedding or LLM provider (semantic search, `stores embed` and `stores reindex`).
- **Which entries are tools** (`servable`): runnable, not hidden, not an alias; `read`, or `write` under
  `--allow-writes`; never `destructive`, `stream`, `interactive`/`needsInput`, `dynamicEffect` or
  `json: false`; not in `start`, `mcp`, `help`, `commands`, `completion`, `dev`, `lock`, `instances` or
  `plugins`; and not marked `mcp: false`. The input schema (`toolInputs`) is the entry's visible
  arguments and flags not marked `mcp: false`, list flags included (`required` ones listed as required;
  a rule such as `db logs`' "one of four" goes in `details`, since some model APIs refuse a top-level
  `anyOf`), minus any argument or flag whose
  `raises` class is above what is served (`--force` always, `--repair` without `--allow-writes`);
  `--write`/`--dry-run` only when the tool can write here (a `write` entry under `--allow-writes`, or
  one whose served inputs raise it to a write); global flags never. Property names are the flag and argument names. The `complete` hint and the
  parser's `key` stay out. The output schema is `{ type: 'object', anyOf: [success, failure] }`
  around the entry's `output` schema, since an error result carries the error envelope as
  `structuredContent` and clients validate it.
- **A call** (`runCall`) never throws. `argvFor` turns the arguments into a command line (the entry's
  words, each flag as `--name=value` or `--name`, `--`, the positionals in order; a key the tool does
  not take is `UNKNOWN_FLAG`, a JSON type that does not match is `BAD_VALUE`) and `parseLine` checks
  it as it checks a typed line. The parsed globals must be empty (the line holds only the tool's own
  keys) and are replaced by the pinned ones. `effectOf` on it must not exceed the served class (`READ_ONLY` otherwise), and
  every flag and positional on it must be one the listed input schema offers (`UNKNOWN_FLAG`
  otherwise): the second lock behind `argvFor`'s key check, so an input
  a tool leaves out is refused, never run. Then `dispatch.execute(parsed, sink, { emit, instance })` runs it as `run` would: the driver
  check, `checkGuards`, a fresh `makeContext` (with the instance already resolved), the handler, the
  `--write` guard, the envelope through `emit` instead of stdout. A fresh context per call means
  `ctx.server()` finds the server and checks its identity on every call, so a server started or
  stopped between calls is seen. A guarded write needs `write: true`; without it `confirmWrite` throws
  `WRITE_REQUIRED` (never a prompt: the sink is `--no-input`).
- **The protocol** (`createServer`, without streams, for tests; `serve` adds the streams): one message
  per line; `initialize` negotiates the version from `PROTOCOL_VERSIONS`; `tools/list` returns every
  tool in one page; `tools/call` is queued so calls run one at a time while `ping` and the rest are
  answered at once. Requests other than `initialize` and `ping` before `initialize`, batches and
  malformed messages are `-32600`; unknown methods `-32601`; bad params, an unknown tool or a cursor
  `-32602`; a line that is not JSON `-32700`; notifications get no answer. `serve` reads stdin itself
  (`readLines`), never holding more than 8 MiB (`MAX_LINE_BYTES`) of one line: a longer line is
  answered `-32700` with a null id and dropped up to its newline. At most 64 calls (`MAX_PENDING_CALLS`)
  wait or run; one more is `-32000` (server busy). Each call is logged as one
  note on stderr (tool, outcome, milliseconds), silenced by `-q`.
- **Tests.** `lib/__tests__/mcp-server.test.js` (framing through `serve`, every method and error
  code, the tool list with and without `--allow-writes` checked by class over the whole catalogue,
  input and output schemas, a call's result and an error result, a handler that throws, the pinned
  globals, serial calls, arguments as untrusted input, the guard, the flag spellings of 4.16, the line and queue
  limits, a probe value in every positional of every served tool with the `fs` doors watched (no
  caller-named host path is opened), `expandAddresses` over every served `stores` tool, and the binary:
  only protocol lines
  on stdout, the start-up refusals, a passphrase instance). `__tests__/unit/packages/quilltap/
  mcp-conformance.integration.test.js` drives the binary with the SDK's `Client` and
  `StdioClientTransport` on `cli-chats-fixture.js`.

## Shell-completion internals: templates are plumbing; data comes from the catalogue

User-facing install instructions are in the package README. What follows is for whoever edits
`packages/quilltap/lib/cli/completion.js` or the templates under `packages/quilltap/lib/completion/`.

- **Nothing is written by hand per command.** `quilltap completion <shell>` runs `renderCompletion(shell)` (`lib/cli/completion.js`), which builds a model from the catalogue and `GLOBAL_FLAGS` and writes it into the shell's template at its marker lines (`#@QUILLTAP:data@`; zsh has `global-options`, `subcommands` and `nodes`). No generated script is committed, so there is no `--check` to run: a new command, flag or alias in the catalogue is in the next printed script. bash and zsh share two generated `case` functions, `_quilltap_child <node> <word>` (the child a word names, hidden ones too) and `_quilltap_children <node>` (the words offered); bash adds `_quilltap_opts`, `_quilltap_flag` and `_quilltap_arg`, zsh one `_quilltap_n_<path>` function per command, fish `__quilltap_child`, `__quilltap_children`, `__quilltap_valued` and its `complete` lines.
- **The templates keep only the plumbing:** reading the line, filling a value by its kind, and the live lookups that need the addressed instance at completion time (`quilltap instances list --names-only` and `quilltap docs list --names-only`; `docs`, the permanent alias, so an older installed CLI answers the store lookup too). bash 3.2 (macOS's `/bin/bash`, which `completion-behavior.test.js` drives on a Mac) must keep working: no associative arrays, no `mapfile`.
- **What is offered.** The words of every command that is not hidden, with its permanent aliases (`docs`, `dir`, the `instances` synonyms); hidden commands are not offered. At a command: its own flags that are not hidden (class flags included, as the catalogue adds them) plus the global flags; a command's flags are never offered before its command words, since the parser refuses them there. `start`'s flags are offered only under `start`, though bare `quilltap` takes them.
- **Values.** A flag's value or an argument completes by its `complete` hint in the catalogue: `'file'`, `'dir'`, `'store'`, `'instance'`, `'command'` (`help`'s words), a list of words, or `{ values, comma: true }` for a comma-separated list; an enum flag offers its `values` without one; anything else completes to nothing. The hint is not checked by the parser, and `commands --json` leaves it out.
- **Completions parse the line, they never count words.** A global flag may sit anywhere, so `quilltap stores --instance Sandbox <TAB>` still offers the `stores` verbs. zsh gets this from `_arguments` positional specs — `(-)` on the top-level `'(-): :->subcommand'` / `'(-)*::arg:->args'` pair, and on `'(-)1: :->cmd'` / `'(-)*::arg:->rest'` in every generated function with commands below it, stops an outer `_arguments` swallowing a flag typed after the command word. bash and fish use a scanner that asks, at the command reached so far, whether a token takes a value: global flags first (as the parser reads them), then the command's own flags and, before the command words are complete, the flags of every command below it, so `quilltap stores --limit 5 <TAB>` still offers the verbs. That per-command answer is what keeps `-o` right: `start`'s valueless `--open`, `themes export`'s valued `--output`. (`-i` is `--instance` everywhere, `memories` included; its ignore-case is `-I`.)
- **Store names complete from the addressed instance.** Wherever an argument or flag is a store (`stores ls`, `read`, both ends of `move`/`copy`/`link`, `sync`, `--mount`), bash and zsh re-use the `-i`/`-d`/`--passphrase-file`/`--passphrase` already on the line, so the lookup reads the instance being addressed rather than the default one. fish completes the same places but always reads the default instance.
- **Tests.** `lib/__tests__/completion-coverage.test.js`: every catalogue entry, alias and flag that is not hidden, and every global flag, appears in each generated script at its own command; hidden commands and hidden flags do not; bash's `_quilltap_flag` is run for every command and flag token and must agree with the catalogue on which take a value and what they complete to; the scripts parse (`bash -n`, `zsh -n`, `fish --no-execute` where installed); and a few value lists match the code that checks them. `completion-behavior.test.js` sources the generated bash script and drives whole lines (reading `COMPREPLY` back), and checks the zsh script structurally. fish is not driven by any test.

## See also

- [`packages/quilltap/README.md`](../../packages/quilltap/README.md) — the full command reference.
- [DDL.md](DDL.md) — full database schema and how to query it.
- [DATABASE_ENCRYPTION.md](DATABASE_ENCRYPTION.md) — database key handling.
- [bug 126](https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs/fixed/bug-126-hostname-flap-kills-server.md) — why lock freshness, not a PID check, is the fallback everywhere.
- [bug 144](https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs/fixed/bug-144-lock-clean-claims-dead-holder-is-alive.md) — why `lock clean` talks about heartbeat age rather than liveness.
