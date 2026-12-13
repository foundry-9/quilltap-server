# Refactor 4.17 — The CLI as a tool for agents and people

**Status:** All planned phases landed (Phase 1 2026-12-07, Phases 2, 3 and 4 2026-12-08, Phases 5, 6, 7 and 8 2026-12-09); follow-up Phase 10, a bug fix added 2026-12-11, landed 2026-12-11. Proposed 2026-12-07, written against `HEAD` = db061c67a (4.17.0-dev.0). Part of the [4.17 refactor set](refactor-4-17.md). Puts every `quilltap` subcommand behind one flag parser, one output module with one JSON envelope and one exit-code table, one server client that checks it reached the right instance, and one command catalogue that generates help, completions, `quilltap commands --json` and, last, `quilltap mcp`. Adds read verbs for chats, characters, settings, jobs and profiles, plus `start`, `status` and `doctor`. Fixes #488, #489, #490, #491, #492, #493, #494, #495, #496, #497, #498, #499, #500 and #501.

Line numbers are from the 2026-12-07 audit and will drift. Find each site by name before editing.

## 1. The problem

Someone who scripts `quilltap` gets wrong answers that look like right ones, and so does an LLM agent driving it from a shell. `quilltap memories grep foo -i Sandbox` searches the default instance, case-insensitively, and exits 0 (#488). `db optimize --help` runs VACUUM on every database (#489). `db find character --json Lorian` prints every character as a table, also with exit 0 (#491). `docs`, `sync` and `db characters` call port 3000 whatever `--instance` says (#490). None of this is one bug. Each subcommand parses its own flags, prints its own output and makes its own HTTP calls.

**Parsing.** `packages/quilltap/bin/quilltap.js` (1,331 lines) finds the first bare word (`locateSubcommand`), keeps the leading flags, and hands everything to the subcommand. The subcommand then parses the line again with its own parser:

| Parser | Unknown flag | `-i` | `-p` | Boolean followed by a word |
|---|---|---|---|---|
| `db` verbs, `db-commands.js` `parseSubArgs` | kept, never checked | stripped in bin | not stripped; `--port 3005 db schema` fails (#494) | the word becomes the flag's value (#491) |
| `db` legacy loop, bin `dbCommand` | exit 1 | stripped | rejected | n/a |
| `docs-commands.js` `parseFlags` | exit 1 | instance | rejected (#494) | correct |
| `memories-commands.js` `parseFlags` | exit 1 | **ignore-case** (#488) | port | correct |
| `sync-command.js` | exit 1 | instance | port; a bad value becomes 3000 | correct |
| `logs-commands.js` | **silently ignored** (#496) | instance | n/a | correct |
| `maintenance-commands.js` | prints "unknown flag" and **continues** | instance | n/a | correct |
| `migrations`, `file-verify`, `instances`, `themes`, the three diagnostics | exit 1 | instance (`instances`: n/a) | n/a | correct |

`--help` exists per namespace only; no `db` verb has its own, and a `db` verb given `--help` runs (#489).

**Output.** About 50 `JSON.stringify(…, null, 2)` sites and 948 direct `console.*` / `process.std*.write` calls in `lib/`, 225 `process.exit` calls (all counted on 2026-12-07). The JSON shapes differ: `db messages` gives `{chat,total,returned,messages}`, `db memories` `{holder,total,returned,memories}`, `memories ls` `{sort,count,memories}`, `db find`/`chats`/`logs` bare arrays, `docs grep` `{pattern,results}`. `db integrity|optimize|backup --json` print text before the JSON (#493). Only two verbs say whether more rows exist. Raw SQL writes an embedding BLOB as a byte array, one byte per line: 20 KB for one `memories` row. `memories status` printed 64 KB and `docs status --top 3` 51 KB on the scratch instance. Twelve files print ANSI escapes; only `logs`, `memories` and `sync` check `isTTY` throughout; no hand-written file reads `NO_COLOR` (#495). Exit codes: "not found", "locked", "server down" and SQL errors are all 1; ambiguous, destination-exists, sync conflict and an integrity open failure are all 2.

**Server calls.** 15 `fetch` calls in 8 files build `http://localhost:<port>/api/v1/…` by hand, none with a timeout. `resolveServerPort` (`lock-helpers.js`) reads the port from the instance's lock, but only `memories-server.js` and the three diagnostics use it; `docs-commands.js`, `sync-command.js` and `db-commands.js` default to 3000 (#490). Nothing checks that the server that answered holds the named instance.

**Surface.** Help text, three completion templates (`lib/completion/{bash,zsh,fish}.template`, 1,553 lines) and `packages/quilltap/README.md` are written by hand; `completion-coverage.test.js` catches some drift. Nothing reads chats, settings, jobs or profiles without raw SQL. Finding the chat in which a phrase was said needs `qt_text()`, which `db --help` never mentions. There is no way to ask whether a server is running except `db --lock-status`, in coloured prose. The help examples, the README and five `help/cli-*.md` pages use the owner's real instance names.

## 2. Goal

- **One parser.** `lib/cli/args.js` reads the whole line once against the catalogue. Global flags mean the same thing in every position and under every command. Unknown flags and unknown words exit 2 and name the nearest match. `--help` at any depth prints help and runs nothing.
- **One output module.** `lib/cli/output.js` is the only code that writes a result, an error or colour. With `--json`, stdout carries exactly one envelope. Lists are bounded and say whether more exists. One exit-code table (§5.4).
- **One server client.** `lib/cli/server-client.js` is the only code that calls the server. It finds the server from flags or the instance's lock, never guesses a port, checks the server's identity, and times out.
- **One catalogue.** `lib/cli/catalogue/` lists every command as data. Help, the completion scripts, `quilltap commands --json` and the MCP tool list are generated from it, and a test fails when a command exists outside it.
- **One classification.** Every command is `read`, `write` or `destructive`. Destructive work needs `--write`; `--read-only` (or `QUILLTAP_READONLY=1`) refuses all writes.
- **Read verbs** for chats, characters, settings, jobs and profiles; `start`, `status`, `doctor`; `logs --level/--since`.
- **`quilltap mcp`**, last, serving the catalogue's read verbs over stdio for one instance.

## 3. Non-goals

- The shared core, the instance resolver, the removal of offline document-store writes (owner decision 5), the lock and key-file cores and the standalone cache layout belong to [the instance-core spec](refactor-4-17-instance-core.md). This spec calls its resolver and its generated `lib/cli-core/` bundles; it does not design them. `themes` and the registered default instance (#505) are that spec's.
- The server's status endpoint and API schema endpoint belong to [the API-contract spec](refactor-4-17-api-contract.md). §5.6 states what the server client needs from the status endpoint.
- Writes that need new server routes (`settings set`, `jobs retry`) and `profiles test` get catalogue entries in §5.8 and nothing else.
- Sending a message or running a turn (owner decision 6) is a later spec. Nothing here prepares for it.
- The CLI version stamp at release (#527) and the shared grep-test file walker are [the gates spec](refactor-4-17-gates-and-tooling.md)'s.
- Lock semantics (`assessLockRecord`, the claim mutex) do not change; only where the lock commands live and how they print.

## 4. Known state

**Verified.**

- Run read-only on V4test (lock stale, recording port 3005): `db chats --help` prints 50 rows; `db find character --json Lorian` prints all characters; `db chats --limt 3` returns 50 rows; `db --count memories` fails with "Unknown db subcommand: --count"; `db integrity --json` starts with text; `docs list -p 3005` and `--port 3005 db schema` fail with "Unknown option"; `db --lock-status` piped carries `ESC[31m`; `memories ls --since yesterday` matches nothing and exits 0.
- `memories-commands.js` `parseFlags(["grep","foo","-i","V4test"])` returns `instance ""`, `ignoreCase true`, positional `["grep","foo","V4test"]` (run with `node -e`).
- Read: the hard-coded 3000 in `docs-commands.js` (`parseFlags` default and the semantic-search path), `sync-command.js` (default and the bad-value fallback), and `db-commands.js` (`cmdCharactersArchiveVerb`, `cmdCharactersExport`). `maintenance-commands.js` `parseFlags` warns about an unknown flag and continues.
- Read: the server knows its own lock record (`getLockOwner()` in `lib/database/backends/sqlite/instance-lock.ts`, `{ pid, hostname, startedAt }`, not exported today), and the lock file records `port` (`LockFileContent.port`).
- Read: `chat_messages_fts` is contentless and indexes only character-authored rows (`chatMessageFtsEligibilitySql`); the server's search builds its `MATCH` with `buildFtsMatchExpression` (`lib/database/repositories/fts-query.ts`) and falls back to `qt_text(content) LIKE ? ESCAPE '\'` when no token is two characters long.
- Measured on V4test: 3,508 `chat_messages` rows (1.05 MB stored, 1,137 compressed), 1,073 indexed. A `qt_text(content) LIKE '%chronometer%'` scan of all rows took about 40 ms over the 80 ms process baseline and found 8 rows; the index found 4. The other 4 are 2 Staff rows and 2 `TOOL` rows, which the index excludes by design.
- Read: `POST /api/v1/connection-profiles?action=test-connection` exists and takes `{ provider, apiKeyId, baseUrl }`. `POST /api/v1/system/jobs/[id]` has `pause` and `resume` actions and no `retry`.
- Read: callers that print CLI commands: `lib/database/backends/sqlite/instance-lock.ts` (`db --lock-status`, `db --lock-override`), `components/startup/instance-lock-gate.tsx` (the same two), `components/startup/version-guard-gate.tsx` (`db --write "UPDATE …"`). `scripts/start-quilltap-docker.ts` parses `instances list --json` and `docs docker-mounts --format json`. `lib/terminal/shell-init.ts` reads `quilltap -v` as a bare version string.
- `@modelcontextprotocol/sdk` 1.32.2 exists in the tree only under `plugins/dist/qtap-plugin-mcp/node_modules` (a client); it has 17 runtime dependencies, including `express` and `hono`. Its supported protocol versions are `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` (and `2024-10-07`).

**Traced, not reproduced** (each gets a failing test before its fix; strike the item if the test passes on `HEAD`):

- `db optimize --help` takes the lock and VACUUMs; `db backup --help` writes a snapshot (#489; read, not run).
- `optimizeOneDb` and `backupOneDb` print text before the JSON (#493; read).
- `docs`, `sync` and `db characters` reach port 3000 when the lock records another (#490; read).
- `logs --grep` filters only the last 100 lines (#496; read).
- A stalled download hangs first run (#498; read: `downloadFile` sets no timeout).
- `docs scan <name>` is answered "Mount point not found" (#500; read: `handleScan` sends the raw argument and `scanStore` uses `findById`).

## 5. Design

### 5.1 Layout

All new code is plain CommonJS under `packages/quilltap/lib/cli/`, with no new runtime dependency:

| File | Holds |
|---|---|
| `args.js` | the parser: global flags, command resolution, per-command flag specs, value types, nearest-match |
| `time.js` | `parseTimeArg(value, { now })`: ISO date or time, `today`, `yesterday`, `<n>m`, `<n>h`, `<n>d` |
| `output.js` | the envelope, the text renderers, the compact table, colour, truncation, BLOB rendering, the sink |
| `colour.js` | `useColour(stream, globals)`: TTY, `NO_COLOR`, `--no-color`, `--json` (Phase 1; `output.js` uses it) |
| `errors.js` | `CliError(code, message, { hint, candidates, details })` and the exit-code table |
| `server-client.js` | server lookup, identity check, `request()` with timeouts (replaces `lib/memories-server.js`) |
| `catalogue/index.js`, `catalogue/<namespace>.js` | the entries (§5.3) |
| `catalogue/schemas.js` | the output schemas the entries name |
| `dispatch.js` | runs one parsed command: guards, instance resolution, handler, output |
| `completion.js` | renders the three completion scripts from the catalogue |
| `mcp-server.js` | the stdio MCP server (Phase 8) |

`bin/quilltap.js` keeps the server launcher and becomes `parse → dispatch → exit`. The `db` legacy path and `handleLockCommand` leave bin for `lib/db-raw.js` and `lib/lock-commands.js`. Command modules export handlers `(input, ctx) → result` that return data or throw `CliError`; they do not print, exit or read `process.argv`.

### 5.2 The parser

**Global flags**, valid before, between or after the command words:

| Flag | Meaning |
|---|---|
| `-i, --instance <name>` | the registered instance; always this, under every command |
| `-d, --data-dir <path>` | an instance directory; exclusive with `-i` |
| `--passphrase <pass>` | unchanged |
| `-p, --port <n>` | `start`: the port to listen on. Every other command: the port of the server to call |
| `--server-url <url>` | the server to call; `QUILLTAP_URL` when the flag is absent |
| `--json` | the envelope on stdout (§5.4) |
| `--no-color` | no colour; `NO_COLOR` set to any non-empty value does the same |
| `--no-input` | never prompt; implied when stdin is not a TTY and in `mcp` |
| `--read-only` | refuse every `write` and `destructive` command; `QUILLTAP_READONLY=1` does the same |
| `-q, --quiet` | no notes or progress on stderr |
| `--full` | no text truncation |
| `--blobs base64\|hex` | print BLOB bytes |
| `-h, --help` | help for the deepest command named; runs nothing |
| `-v, --version` | prints the bare version string (the terminal's `shell-init.ts` depends on it) |

**Class flags** exist only on the commands they apply to: `--write` (aliases `--yes`, `-y`) and `--dry-run` on `write` and `destructive` entries; `--limit <n>`, `--offset <n>` and `--all` on list entries.

**Rules.** The parser walks the line once. Global flags and their values are taken wherever they are. Bare words are matched against the command tree, greedily, until a word is not a child of the current node; the rest are arguments. A command's own flags must come after its command words; one placed before them exits 2 with "`--character` belongs to `chats ls`; put it after the command". `--flag=value` and `--flag value` are equal. A boolean flag never takes the next word, and `--bool=x` exits 2. Short flags do not cluster. `--` ends flags, so a pattern or SQL string may start with `-`. A value is checked against its declared type (integer with a range, number with a range, enum, time, string); a bad value exits 2 and names the accepted forms. That check replaces #497's string comparison and `sync`'s fallback to 3000.

**Unknown input** exits 2 with code `UNKNOWN_FLAG` or `UNKNOWN_COMMAND`. The message names the nearest match (edit distance at most 2, or a unique prefix) and lists the node's children. A bare word that is no command at the top level exits 2; it no longer reaches the launcher. Bare `quilltap`, with no command words, is `start`.

**`--help` and `help`.** `quilltap help chats grep`, `quilltap chats grep --help` and `quilltap chats grep -h` print the same text and exit 0. The parser detects help before dispatch. Help never resolves an instance, reads a lock, opens a database, loads a handler module or contacts a server (#489).

**Flags whose meaning or position changes:**

| Flag | Where | Today | After |
|---|---|---|---|
| `-i` | `memories` | `--ignore-case` | `--instance`; ignore-case is `--ignore-case` or `-I` (#488) |
| `-I` | `memories grep`, `docs grep` | absent | `--ignore-case` |
| `-p` | `docs` | rejected | `--port` (#494) |
| `--port`, `-i`, `-d` before `db` | `db` | `--port` rejected, its value taken as the verb | accepted (#494) |
| `--port` default | `docs`, `sync`, `db characters` | 3000 | the server lookup (§5.6) (#490) |
| `--port <bad>` | `sync` | becomes 3000 | exit 2 |
| any flag before the subcommand | `memories` | its value became the verb | global flags work there; command flags exit 2 |
| unknown flags | `db` verbs, `logs`, `maintenance` | kept or ignored | exit 2 (#491, #496) |
| `--json` followed by a word | `db` verbs | took the word | boolean (#491) |
| `--json` | `logs`, `instances show`, `themes`, `lock status` | ignored or rejected | the envelope |
| `--format json` | `docs docker-mounts` | its own array | hidden alias of `--json` (envelope) |
| `-y`, `--yes` | `instances` | skip a confirmation | global alias of `--write` |
| `--llm-logs`, `--mount-points` | raw `db` | pick a database | hidden aliases of `--database logs`, `--database mounts` |
| `--count`, `--tables`, `--repl`, `--lock-*` | `db` | flags | verbs (§5.7); old spellings are hidden aliases (#492) |
| `--since`, `--until` | `memories` | any string | `parseTimeArg`; invalid exits 2 (#497) |
| `-o` | `start` / `themes export` | `--open` / `--output` | unchanged; `-o` is not global |

### 5.3 The catalogue

One file per namespace under `lib/cli/catalogue/`, assembled by `index.js`. An entry:

```js
{
  name: 'chats grep',                       // full command path
  group: 'data',                            // help grouping: everyday | data | maintenance | developer
  summary: 'Find messages that contain a phrase',
  args: [{ name: 'phrase', required: true, summary: 'Words to find (whole words and word prefixes)' }],
  flags: [
    { name: 'character', value: 'name|id', type: 'string', summary: 'Only chats with this character' },
    { name: 'since', value: 'time', type: 'time', summary: 'Only messages at or after this time' },
    { name: 'staff', type: 'boolean', summary: 'Also search Staff messages (scans; slower)' },
    { name: 'by-chat', type: 'boolean', summary: 'One row per chat with a hit count' },
  ],
  effect: 'read',                           // read | write | destructive
  raises: {},                               // flag → class it raises to, e.g. { out: 'write' }, { force: 'destructive' }
  needsServer: 'never',                     // never | optional | always; may be raised by a flag (e.g. { semantic: 'always' })
  list: true,                               // takes --limit/--offset/--all and fills `page`
  stream: false, interactive: false,        // either one keeps a command out of `mcp`
  output: 'ChatGrepHits',                   // a name in catalogue/schemas.js
  examples: ['quilltap chats grep "brass key" --instance Sandbox --json'],
  aliases: [],                              // [{ spelling: 'db chats', hidden: true, until: '4.19.0', inject: [...] }]
  handler: ['chats-commands', 'grep'],      // module under lib/, export name; required lazily
}
```

Generated from it:

- **Help.** `quilltap --help` groups commands as Everyday (`start`, `status`, `doctor`, `logs`, `instances`), Your data (`chats`, `characters`, `memories`, `stores`, `settings`, `jobs`, `profiles`), Maintenance (`db`, `lock`, `migrations`, `maintenance`, `file-verify`, `themes`) and Developer (`dev`, `commands`, `completion`, `mcp`). A namespace's help lists its verbs. A verb's help shows its grammar, arguments, flags, effect, whether it needs the server, and its examples. Hidden aliases are not shown.
- **Completions.** The three templates keep their shell plumbing (line scanning, live store and instance names through the hidden `--names-only` flags) and lose their hand-written tables. `completion.js` fills the verbs, flags and value-taking flags per command from the catalogue when `quilltap completion <shell>` runs.
- **`quilltap commands [--json]`.** `data` is `{ version, globalFlags, exitCodes, commands }`, with the entries minus `handler`. Text mode prints the grouped list.
- **The MCP tool list** (§5.9).

`catalogue/schemas.js` holds a small JSON Schema per output name. `commands --json` and the MCP `outputSchema` both use it.

### 5.4 Output, the envelope and exit codes

**Streams.** Text mode writes the result to stdout and everything else (errors as `Error: …` plus `Hint: …`, warnings, notes, progress) to stderr. With `--json`, stdout carries exactly one envelope and nothing else, errors included; stderr carries only progress and notes, and nothing under `--quiet`. A `stream: true` command with `--json` (`logs --follow`) writes NDJSON, one `data` item per line, without an envelope.

**Success:**

```json
{
  "ok": true,
  "command": "characters show",
  "instance": { "name": "Sandbox", "source": "instance-flag" },
  "data": { "id": "6f1e…", "name": "Lorian", "aliases": [], "pronouns": "he/him" },
  "warnings": []
}
```

**A list:**

```json
{
  "ok": true,
  "command": "chats grep",
  "instance": { "name": "Sandbox", "source": "instance-flag" },
  "data": [
    {
      "chat": { "id": "cf51…", "title": "Sunday Coffee" },
      "message": { "id": "9a0c…", "createdAt": "2026-12-06T05:09:12.000Z", "speaker": "Lorian", "role": "ASSISTANT" },
      "snippet": "…wound the brass chronometer twice before…"
    }
  ],
  "page": { "limit": 50, "offset": 0, "returned": 1, "total": 1, "more": false, "next": null },
  "warnings": []
}
```

`page.next` is `{ "offset": 50 }` when `more` is true. `total` is `null` where counting costs a second full query (raw SQL, scans).

**An error:**

```json
{
  "ok": false,
  "command": "characters show",
  "instance": { "name": "Sandbox", "source": "instance-flag" },
  "error": {
    "code": "AMBIGUOUS",
    "message": "2 characters match \"r\".",
    "hint": "Pass a full name or an id.",
    "candidates": [{ "id": "6f1e…", "name": "Lorian" }, { "id": "1b2c…", "name": "Riya" }]
  },
  "warnings": []
}
```

`instance.source` is the instance-core resolver's `source` (`data-dir-flag`, `instance-flag`, `environment`, `registered-default`, `platform-default`). When it is `registered-default` or `platform-default`, `warnings` carries `{ "code": "DEFAULT_INSTANCE", … }`, so a reader of the output can tell no instance was named. A warning is `{ code, message }`. `instance` is `null` for commands that address none (`help`, `commands`, `completion`, `instances list`).

**Exit codes** (`lib/cli/errors.js`; `error.code` names the case):

| Exit | Meaning | Codes | Example |
|---|---|---|---|
| 0 | ok, including an explicit `--dry-run` | | `quilltap chats ls --instance Sandbox` |
| 1 | unexpected error, database or server failure | `ERROR`, `SQL_ERROR`, `DB_OPEN_FAILED`, `SERVER_ERROR` | `quilltap db sql "SELEC 1"` |
| 2 | usage | `UNKNOWN_COMMAND`, `UNKNOWN_FLAG`, `BAD_VALUE`, `MISSING_ARGUMENT`, `FLAG_POSITION`, `READ_ONLY`, `WRITE_REQUIRED`, `INPUT_REQUIRED`, `BAD_REQUEST` (server 400) | `quilltap chats lss` → "did you mean `ls`?" |
| 3 | not found | `NOT_FOUND` | `quilltap characters show Nobody -i Sandbox` |
| 4 | ambiguous; candidates in the error | `AMBIGUOUS` | `quilltap characters show r -i Sandbox` |
| 5 | the instance lock is held | `LOCKED` | `quilltap db optimize --write -i Sandbox` while the server runs |
| 6 | server needed and unavailable, or the wrong one | `SERVER_NOT_RUNNING`, `SERVER_UNREACHABLE`, `WRONG_INSTANCE` | `quilltap stores scan Notes -i Sandbox` with the server stopped |
| 7 | conflict | `DEST_EXISTS`, `SYNC_CONFLICT`, `CONFLICT` (server 409) | `quilltap stores copy Notes a.md Notes b.md` when `b.md` exists |
| 8 | problems found | `PROBLEMS_FOUND` | `quilltap db integrity` finding an issue; `memories validate` finding a dangling link; `doctor` with a failed check |

A server 404 maps to 3, 423 to 5, 5xx to 1.

**Bounds.** List commands default to `--limit 50` (`chats show`: 20; `--last` stays as its alias) and always fill `page`; `--all` lifts the cap; `--limit 0` returns no rows and still fills `page.total`. In a list response, any string field longer than 2,000 characters is cut to 2,000 with `… [+N chars]` appended, and one `TRUNCATED_TEXT` warning counts the cut fields. Table cells are cut at 120 characters. `--full` lifts both. Single records and transcripts (`db message`, `db log`, `stores read`, `chats export`) are never cut. Per-file bounds stay as they are (`stores grep --max`, `stores tree --max-nodes`, `logs --tail`). `stores status` and `memories status` without `--mount` / `--character` print one summary row per store or holder; the per-file and per-memory detail needs the filter.

**BLOBs.** Compressed text is decoded first (`decodeCompressedTextInRows`, as today). Any other Buffer prints as `{ "blob": { "bytes": 5287 } }` in JSON and `<blob 5287 bytes>` in a table. With `--blobs base64|hex` the object gains a `base64` or `hex` field, which is never cut.

**Tables and colour.** The compact table has aligned columns, no `(index)` column and no quotes. Colour is on only when the target stream is a TTY, `NO_COLOR` is unset or empty, `--no-color` is absent and `--json` is off (#495). The first-run progress bar is drawn only on a TTY.

### 5.5 Effect classes and guards

| Class | Meaning | Guard |
|---|---|---|
| `read` | changes nothing in the instance and writes no file | none |
| `write` | changes data through a server route, or writes a file (`--out`, an export directory, a backup) | refused by `--read-only` |
| `destructive` | removes or overwrites stored data, rewrites a database file, or forces a lock | needs `--write`; refused by `--read-only` |

`destructive`: `db sql` with a non-read statement, `db repl --write`, `db optimize`, `maintenance run`, `lock override`, `instances restore-key`, `stores delete`, `stores rmdir`, and `stores write` / `stores copy` raised by `--force`. Four `write` commands keep the `--write` guard they have today, so nothing guarded becomes unguarded: `memories keystone`, `memories validate --repair`, `characters archive`, `characters rehydrate`.

Without `--write`, a guarded command runs its dry run. On a terminal (stdin and stdout TTYs, no `--json`, no `--no-input`) it then asks `Apply? [y/N]`, which replaces the confirmation prompts `instances restore-key` has today. Otherwise it prints the dry run and exits 2 with `WRITE_REQUIRED` ("nothing was changed; add --write to apply, or --dry-run to preview"), with the dry run's result in `error.details`. A command that was asked to change something and did not must not exit 0: a script that checks only the exit status would take it for done. With an explicit `--dry-run` the same preview is the result: exit 0 and `data.dryRun: true`. Every guarded command therefore has a dry run. Raw SQL runs the statement in a transaction, reports `changes` and rolls back; it needs the lock, as `--write` does. `db optimize` lists the targets and their file sizes. `maintenance run` prints what `maintenance status` prints. The archive verbs resolve the character and report what would happen. `--read-only` wins over `--write`. A refusal exits 2 with `READ_ONLY`. `--no-input` turns any prompt (passphrase, confirmation, `instances add` questions, the archive passphrase in `characters export`) into exit 2 with `INPUT_REQUIRED`, and `db repl` is refused under it.

### 5.6 The server client

`findServer(globals, instance)` returns `{ baseUrl, source, identity, lock }`. The lookup order:

1. `--server-url`, else `QUILLTAP_URL`.
2. `--port <n>` → `http://localhost:<n>`.
3. The resolved instance's lock, when `assessLock` calls it `active` and it records a port.
4. Otherwise there is no server. A command with `needsServer: 'always'` exits 6 with `SERVER_NOT_RUNNING`. `optional` ones carry on and warn. No port is ever guessed; 3000 remains only `start`'s default listen port.

**Identity check.** Before the first request in a process, the client calls the status endpoint and compares its `lock.pid` and `lock.startedAt` with the instance's lock record (`readLockRecord`). Equal means `identity: 'confirmed'`. Different means exit 6, `WRONG_INSTANCE`. A 404 (a server older than the endpoint) means `identity: 'unsupported'`, an `IDENTITY_UNCHECKED` warning, and the call proceeds. When no lock can be read (a remote `--server-url`) and no instance was named, the result is `identity: 'unchecked'` with a warning.

**What the status endpoint must provide** (owned by [the API-contract spec](refactor-4-17-api-contract.md)): an unauthenticated `GET` under `/api/v1/system/` answering JSON with `lock.pid` (number) and `lock.startedAt` (string), exactly as in the lock record this process wrote (`getLockOwner()`); `version` (the app version); `uptimeSeconds`; `ready` (start-up finished). It must answer as soon as the HTTP server listens, and it contains no file-system paths. The client compares values it already holds; it sends nothing.

**Messages** (exit 6):

- Not running: `No Quilltap server is running for instance "Sandbox" (its lock is stale: process 4312 has exited). Start it with "quilltap start --instance Sandbox" or the desktop app.`
- Running, unreachable: `Instance "Sandbox" is held by a running server (process 4312, port 3005), but nothing answered at http://localhost:3005 within 5 seconds. It may still be starting. Check "quilltap status --instance Sandbox".`
- Another instance answered: `The server at http://localhost:3005 is not the one holding instance "Sandbox" (it reports process 5120, started 2026-12-07T09:12:44Z; the lock records process 4312). Pass --port or --server-url for Sandbox's server, or start it.`

**Requests.** `request(method, path, { body, timeoutMs = 30000, why, action })` uses `AbortSignal.timeout`; the identity probe uses 5 seconds; `--wait` paths pass their own. One error vocabulary: the exit-code table, plus the existing "is the server older than this CLI?" note on an unknown `?action=`. Every hand-built URL goes, including the 15 `fetch` calls, `tryFetch` in `docs-commands.js`, the instance-core spec's interim `exitServerUnreachable` helper, and `memories-server.js`, which is deleted. Owner decision 5 removes the offline write fallback in the instance-core spec, so the client has no fallback to protect.

### 5.7 Command tree, aliases and removals

```
quilltap [start] [-p N] [--host H] [-o] [--update]       bare `quilltap` = start
quilltap status | doctor | commands [--json] | help [cmd…]
quilltap instances list|show|path|add|remove|default|rename|set-passphrase|restore-key
quilltap chats ls|show|grep|export
quilltap characters ls|show|status|archives|archive|rehydrate|export
quilltap memories ls|find|grep|show|tree|status|validate|keystone|maintain
quilltap stores list|show|files|ls|tree|read|export|find|grep|status|scan|reindex|embed|
               write|delete|mkdir|move|copy|link|rmdir|mvdir|sync|docker-mounts   (alias: docs)
quilltap settings get [key]
quilltap jobs ls|show
quilltap profiles ls
quilltap logs [--stream] [--level] [--since] [--until] [--grep] [--tail] [-f]
quilltap db schema|find|messages|message|logs|log|memories|sql|tables|count|repl|backup|integrity|optimize
quilltap lock status|clean|override
quilltap migrations status|pending   ·   quilltap maintenance status|run
quilltap file-verify   ·   quilltap themes …   ·   quilltap completion bash|zsh|fish
quilltap dev memory-diff|recall-replay|anchor-probe
quilltap mcp
```

`start -o` waits for the status endpoint to answer (up to 120 seconds) instead of a fixed 2-second timer. `start` still does not use the registered default instance, as its help says. `db count <table>` finds the table's database the way `db schema <table>` does after the instance-core spec retires `TABLE_DB` (main, then LLM logs, then the mount index). `db sql` takes `--database main|logs|mounts`. A `db` word that is neither a verb nor SQL exits 2 with the nearest verb. A word is SQL when it contains whitespace or is a single SQL keyword (`VACUUM`, `ANALYZE`, `REINDEX`, …). `db schema <table>` links the DDL on GitHub instead of a repository path (#499). `db memories` prints a one-line pointer to `memories ls`.

**Hidden aliases, kept through 4.18.x and removed in 4.19.0.** Each prints `"<old>" is now "<new>"` on stderr (a `DEPRECATED_ALIAS` warning under `--json`; nothing under `--quiet`):

| Old | New |
|---|---|
| `db "<SQL>"`, `db --tables`, `db --count T`, `db --repl` | `db sql`, `db tables`, `db count T`, `db repl` |
| `db --lock-status`, `--lock-clean`, `--lock-override` | `lock status`, `lock clean`, `lock override --write` |
| `db chats --character/--project` | `chats ls --character/--project` |
| `db characters status/archives/archive/rehydrate/export` | `characters …` |
| `sync <store> <dir>` | `stores sync <store> <dir>` |
| `memory-diff`, `recall-replay`, `anchor-probe` | `dev …` |
| `migrations run --dry-run` | `migrations pending` |
| `docs docker-mounts --format json` | `stores docker-mounts --json` |

The server-side strings that print these commands (`instance-lock.ts`, `instance-lock-gate.tsx`, `version-guard-gate.tsx`) move to the new spellings in Phase 4, long before the aliases go.

**Permanent aliases, never announced:** `docs` for `stores`; `docs ls`'s `dir`; the `instances` synonyms (`ls`, `where`, `create`, `rm`, `delete`, `passphrase`, `rebuild-key`).

**Removed outright:** `-i` as ignore-case in `memories`; `migrations run` without `--dry-run`, which only ever printed a refusal (it now exits 2 pointing at `pending`); silent acceptance of unknown flags; free-text dates; every default port for client commands.

### 5.8 New read verbs

All are `read`, `needsServer: 'never'`, and work while the server runs (read-only connections, as every CLI read does today).

| Command | Reads | Default bound | `data` (one item) |
|---|---|---|---|
| `chats ls [query] [--character] [--project] [--type salon\|autonomous\|brahma\|calliope] [--since]` | `chats`, participants by `json_each`, names from `characters` and `projects` | 50, `lastMessageAt DESC, id` | `{ id, title, chatType, messageCount, lastMessageAt, project: {id,name}\|null, participants: [{ name, controlledBy }] }` |
| `chats show <chat> [--staff\|--all]` | the chat card, then its messages | 20 newest, printed oldest first | `{ chat: { id, title, chatType, participants: [{ name, controlledBy, connectionProfile: {id,name}\|null }] }, messages: [{ id, createdAt, speaker, role, kind, content }] }` |
| `chats grep <phrase> [--chat] [--character] [--project] [--since] [--until] [--staff\|--all] [--by-chat]` | below | 50, `createdAt DESC` | as in §5.4; with `--by-chat`: `{ chat: {id,title}, hits, lastHitAt }` |
| `chats export <chat> [--format md\|txt\|json] [--out <file>] [--staff\|--all]` | the whole chat | none | stdout text; with `--json`, `data` is the `chats show` object for every message. `--out` raises it to `write` |
| `characters ls [query] [--archived]` | `characters`, vault aliases | 50, by name | `{ id, name, aliases, controlledBy, archived }` |
| `characters show <name\|id> [--vault]` | the row, the vault's `properties.json` (through `readVaultAliases`' reader), the vault store's name, chat and memory counts, the default connection profile's name | one | `{ id, name, aliases, pronouns, controlledBy, defaultConnectionProfile, vault: { storeId, storeName }, chats: { count, lastAt }, memories: { count } }`; `--vault` prints only the store name, for piping into `stores` |
| `settings get [key]` | `instance_settings`, and the `chat_settings` row's columns until [the settings spec](refactor-4-17-settings-and-inheritance.md) folds it in (`id`, `userId`, `createdAt`, `updatedAt` skipped; JSON columns parsed; `instance_settings` wins a clash, with a warning) | all keys | `{ key, value, source }` |
| `jobs ls [--status S[,S]\|all] [--type T] [--since]` | `background_jobs` | 50, `createdAt DESC, id`; without `--status`, everything but `COMPLETED` | `{ id, type, status, attempts, maxAttempts, lastError, createdAt, completedAt }` |
| `jobs show <id\|prefix>` | one job, `payload` parsed | one | the row |
| `profiles ls [--kind chat\|image\|embedding]` | `connection_profiles`, `image_profiles`, `embedding_profiles` | 50 per page | `{ id, kind, name, provider, modelName, isDefault, hasKey }` (`hasKey` from `apiKeyId IS NOT NULL`) |
| `logs --level L --since T --until T` | `combined.log` and the rolled `combined.N.log` files, newest first by modification time, each line's `timestamp` and `level` | `--tail 100` of the matches | one parsed log object per line, or `{ raw }` |

**Which messages count.** `chats show` and `chats grep` use one rule with three levels. The default is the search index's eligibility (character-authored rows: `type='message'`, role `USER` or `ASSISTANT`, no `systemSender`, no `customAnnouncer`). `--staff` adds Staff and announcer lines. `--all` adds every row, including `TOOL` and `SYSTEM` rows and the `type='system'` bookkeeping events (memory extraction, scene tracking, title generation). The rule is one function, `chatMessageVisibilitySql(alias, level)`. Phase 6 moves it into a pure module beside `chatMessageFtsEligibilitySql`, which becomes its `'conversation'` level, so the index triggers, the server search and the CLI read the same text. `speaker` is the participant's character name, the Staff sender for Staff rows, or `user` for a `USER` row with no participant. `kind` is `message`, `staff`, `tool` or `event`.

**`chats grep`: index first, scan on request.** At the default level, `chats grep` probes `chat_messages_fts` with the server's own `buildFtsMatchExpression` plan and joins back with the eligibility filter re-applied, exactly as `chats-search.ops.ts` does. Results then match the Salon's search: whole words and prefixes, accents folded. A query with no token of two or more characters uses the server's `LIKE` fallback. `--staff` and `--all` reach rows the index does not hold, so they scan `qt_text(content) LIKE ? ESCAPE '\'` over the rows the other filters leave. That is substring matching, and each candidate row is decompressed. On V4test a whole-table scan cost about 40 ms for 1.05 MB; the cost grows with the stored text. A scan adds a `SCAN` warning with the row count. Snippets are built in JavaScript, because the contentless index has no `snippet()`. The CLI gets `buildFtsMatchExpression` and the visibility rule from a `lib/cli-core/` entry through the instance-core spec's generator, not from a copy.

**`status`.** `data`: `{ instance: { name, dataDir }, lock: { state, pid, port, startedAt, heartbeatAgeSeconds, environment }, server: { url, reachable, identity, version, uptimeSeconds } | null, cli: { version } }`. It exits 0 whatever the state.

**`doctor`.** Each check is `{ id, status: ok|warn|fail|skip, message, hint }`; any `fail` exits 8.

| Check | What it does |
|---|---|
| `node` | Node version against `engines` (≥ 24): fail if lower |
| `instance` | resolves; the data directory exists; how it was chosen |
| `native-driver` | `ensureDatabaseNativeModule` loads the SQLite driver |
| `key` | the key file loads (`loadDbKey`, no prompt under `--no-input`) |
| `databases` | each of the three databases opens read-only and answers `SELECT count(*) FROM sqlite_master` (the hint names `db integrity` for the full check) |
| `lock` | `active`, `stale` (warn; hint `lock clean`), `suspect` (warn), `corrupt` (fail) |
| `server` | when the lock is active: reachable and identity confirmed (fail otherwise) |
| `versions` | CLI version against `instance_settings.highest_app_version` (warn when the instance is newer) and against the running server's version (warn when they differ) |
| `migrations` | pending count from this CLI's migration list (warn when more than zero) |
| `cloud-files` | macOS only: `isDatalessStat` from `file-verify-commands.js` over the database files (fail when evicted; hint `file-verify`) |
| `disk` | `fs.statfsSync` on the data directory: warn below 1 GiB free |

**Follow-ups, catalogue entries only** (each `hidden: true` until its route exists):

| Command | Class | Needs |
|---|---|---|
| `settings set <key> <value>` | write, `needsServer: always` | a `PATCH /api/v1/settings?action=set { key, value }` over the single instance-settings store the settings spec creates |
| `jobs retry <id>` | write, `needsServer: always` | `POST /api/v1/system/jobs/[id]?action=retry` (only `pause` and `resume` exist) |
| `profiles test <name>` | read (calls a provider), `needsServer: always` | no new route: `POST /api/v1/connection-profiles?action=test-connection` exists. Waits for [the profile-kernel spec](refactor-4-17-profile-kernel.md)'s probe door, which may change that body |

### 5.9 `quilltap mcp`

`quilltap mcp --instance <name> [--allow-writes]` (or `--data-dir`). It refuses to start (exit 2) without an explicit instance. It resolves the instance once with the resolver's `explicit-only` fallbacks, loads the key once, never prompts, and serves until stdin closes.

- **Transport.** stdio, newline-delimited JSON-RPC 2.0. stdout carries protocol messages only; logs go to stderr.
- **Methods.** `initialize` (answers the client's `protocolVersion` when it is one of `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, else `2025-11-25`; capabilities `{ tools: {} }`; `serverInfo { name: 'quilltap', version }`), `notifications/initialized`, `ping`, `tools/list`, `tools/call`. Anything else gets JSON-RPC error `-32601`; bad params get `-32602`.
- **Tools.** One per catalogue entry that is `read` (plus `write` under `--allow-writes`), not `destructive`, not `stream`, not `interactive`, and not in `start`, `mcp`, `help`, `commands`, `completion`, `dev` or `lock`. The name is the command path with `_` for spaces and hyphens (`chats_grep`). `inputSchema` comes from `args` and the command's own flags; class and list flags are included where they apply, global flags never. `outputSchema` is the envelope wrapping the entry's output schema. Annotations: `readOnlyHint` for `read`, `destructiveHint: false`, `openWorldHint: false`.
- **Calls** run the handler in-process through `dispatch.js` with globals pinned: the instance, `json`, `noInput`, `quiet`, and `readOnly` unless `--allow-writes`. The result is `content: [{ type: 'text', text: <envelope JSON> }]`, `structuredContent: <envelope>` and `isError: !ok`. Calls run one at a time. Server-backed tools go through the same server client and identity check.
- **No runtime dependency.** The SDK brings 17 packages, including two HTTP frameworks, for a transport this mode does not use, and the stdio subset is small. The SDK goes into the root `devDependencies` (pinned to 1.32.2, the version already in the tree) for the conformance test only.

### 5.10 Observable changes (for the CHANGELOG)

Phases 2 and 3 change exit codes and every JSON shape; owner decision 8 has them ship in one release with no legacy mode. The CHANGELOG entries, in the release each phase lands in, list:

1. Every `--json` output is the envelope (§5.4); the old shapes are gone, including `instances list --json` and `docs docker-mounts --format json`.
2. Exit codes follow §5.4. Ambiguous moves from 2 to 4; destination-exists and sync conflict from 2 to 7; integrity issues and `memories validate` problems from 1 to 8; an integrity open failure from 2 to 1; not found from 1 to 3; locked from 1 to 5; server down from 1 to 6; usage errors from 1 to 2.
3. Unknown flags and commands exit 2 everywhere; `db` verbs, `logs` and `maintenance` stop ignoring them.
4. `-i` is `--instance` in `memories`; ignore-case is `--ignore-case` or `-I`.
5. Client commands never default to port 3000; they use the lock's port and check the server's identity.
6. Lists stop at 50 by default (`docs find` was 100, `db characters status` unbounded); long text is cut at 2,000 characters; BLOBs print as sizes.
7. No colour when piped or with `NO_COLOR`.
8. `stores delete`, `stores rmdir`, `--force` overwrites, `db optimize` and `maintenance run` need `--write`. Without it, and without `--dry-run`, a guarded command off a terminal prints its dry run and exits 2 (`WRITE_REQUIRED`); `memories keystone`, `memories validate --repair` and the archive verbs exited 0 in that case before.
9. New commands and the hidden aliases of §5.7, with their removal in 4.19.0.

### 5.11 Docs and help

`packages/quilltap/README.md` stays the full reference. Its per-command sections are regenerated from the catalogue where they list flags. It gains "Output and exit codes", "Read-only mode" and "MCP" sections, and it fixes the #501 statements. `docs/developer/CLI.md` describes the parser, the catalogue, the output module, the server client and the guards. The completion-internals section changes to "templates are plumbing; data comes from the catalogue". The `help/cli-*.md` pages keep their file names (help pages are keyed by file name). `cli-docs.md` and `cli-sync.md` document `stores` with `docs` as its alias. A new `help/cli-reading-data.md` covers `chats`, `characters`, `settings`, `jobs` and `profiles`, a new `help/cli-status.md` covers `status`, `doctor` and `lock`, and a new `help/cli-scripting.md` covers `--json`, exit codes, `--read-only`, `--no-input` and `mcp`. All follow [help-docs.md](../../rules/help-docs.md). Every example uses the invented instance names `Sandbox` and `Novel`, and the help characters for character names.

## 6. Phases

Each phase is one PR, with the tree green and releasable after it, except that Phases 2 and 3 must reach `main` before the same release is cut (owner decision 8). `packages/quilltap` publishes at release, so no hard stop applies. No migration, no plugin and no other `packages/` change. The instance-core spec edits the same package: each of its phases lands between this spec's phases, never beside one (in particular its Phases 7 and 8, which edit `db-commands.js` and `lock-helpers.js`). Phase 1 here depends on nothing.

1. **Bug fixes in place.** #488: `-i` means instance in `memories`, `-I` ignore-case, a stray positional exits 1. #489: `runVerb` prints per-verb usage on `-h`/`--help` before opening anything. #491: `parseSubArgs` gets a boolean list and rejects unknown flags. #492: the verb finder skips `--count`'s value, and the help example says `chat_messages`. #493: the per-database helpers print only without `--json`. #494: `dbCommand` strips `--port`/`-p`; `docs` accepts `-p`. #490 (port only): the six 3000 sites call `resolveServerPort`, and `sync` rejects a bad port. #495: `lib/cli/colour.js` (`isTTY`, `NO_COLOR`, `--no-color`), used at every escape site. #496: filter, then tail; unknown `logs` flags exit 1. #497: `memories --since/--until` go through `lib/cli/time.js`. #498: a 30-second inactivity timeout on request and response, at most 5 redirects, and the bar only on a TTY. #499: the `npm run dev` texts and the DDL path. #500: `handleScan` resolves with `requireMount`. #501: the six statements. Exit codes stay as today. Touches `bin/quilltap.js`, `db-commands.js`, `docs-commands.js`, `memories-commands.js`, `sync-command.js`, `logs-commands.js`, `lock-helpers.js`, `download-manager.js` (only `downloadFile`; the cache layout is the instance-core spec's), the colour sites and README. Not behaviour-neutral: each change is a fix.
2. **Catalogue, parser, dispatcher.** Before: the instance-core spec's Phase 1 (store writes need the server) and Phase 6 (one instance resolver), so `dispatch.js` hands `globals` to `resolveDataDirAndPassphrase` and nothing else resolves an instance. Every existing command gets an entry; `args.js` and `dispatch.js` replace the twelve parsers and bin's dispatch; help is generated, with examples using invented names; `quilltap help` and `quilltap commands`. Command modules stop reading flags themselves. Not neutral: stricter parsing, usage exit 2.
3. **Output module and exit codes.** `output.js`, `errors.js`, the envelope, bounds, BLOBs and tables, converted for every namespace. It may be built as several commits but lands as one PR. `process.exit` and direct writes leave `lib/`. `scripts/start-quilltap-docker.ts` reads `.data`. CHANGELOG per §5.10. Not neutral.
4. **Command tree and guards.** `start`, `lock`, `db sql|tables|count|repl` (`lib/db-raw.js`, `lib/lock-commands.js`), `stores` with `stores sync`, `characters`, `dev`, the aliases and their notices, effect classes, `--write`/`--dry-run`/`--read-only`/`--no-input`, and the raw-SQL transaction dry run. The server-side strings in `instance-lock.ts` and the two startup gates move to the new spellings. Not neutral.
5. **Server client, `status`, `doctor`, `start -o` waiting.** Before: the API-contract spec's status-endpoint phase and the instance-core spec's Phase 1 (offline writes removed). `server-client.js` replaces `memories-server.js` and every hand-built URL; the identity check. Not neutral: #490 fully closed.
6. **Read verbs.** Before: the instance-core spec's Phase 4 (the `lib/cli-core` pipeline). `chats`, `characters ls|show`, `settings get`, `jobs`, `profiles ls`, `logs --level/--since/--until` with rolled files; `chatMessageVisibilitySql` moves to a pure module, and the FTS plan is exported through `lib/cli-core/`. The follow-up entries are added hidden. Additive.
7. **Generated completions.** `completion.js` and the slimmed templates; `completion-coverage.test.js` is replaced (§7). Behaviour-neutral apart from completing the new commands.
8. **`quilltap mcp`.** `mcp-server.js`; the SDK as a root devDependency. Additive.
9. **A passphrase from a file, an `https`-only download, a trimmed probe environment (added 2026-12-10, owner; stage 9b).** `--passphrase-file <path>` joins the global flags; `--passphrase <pass>` still works, with a warning on stderr, and leaves the help and the hints. The server tarball download refuses a redirect that leaves `https:` (it already downloads into the CLI's own versions folder). The process probe behind the lock check is given the environment without the passphrase and the pepper. Tests first. Additive apart from the warning. Private findings: see `.claude/plans/`.

**Follow-up phase (added 2026-12-11, owner): a bug issue fixed before 4.17.0.** The issue's body names its symptom and fix site; the phase is that fix and its tests, and nothing beyond them.

10. **`db optimize` fails when a step fails.** #564: when a database cannot be opened or a `VACUUM` or `ANALYZE` step fails, the command exits 1 (`ERROR`) with the per-database report in `error.details`, as `db backup` does; a clean run is unchanged.

## 7. Tests and gates

All files are under `packages/quilltap/lib/__tests__/` unless named otherwise. They run in the root Jest run.

- **Phase 1:** `memories-instance-flag.test.js`, `db-verb-help.test.js` (spies on `openEncryptedDb` and `acquireWriteLock`; neither is called for `optimize --help` or `backup --help`), `db-subargs.test.js`, `db-count-verb-table.test.js`, `db-json-purity.test.js` (integrity, optimize and backup on a temporary plain SQLite instance; stdout parses), extended `server-port-resolution.test.js` (docs, sync and `db characters` take the lock's port), `logs-grep-before-tail.test.js`, `time-arg.test.js`, `download-stall.test.js` (a local server that accepts and sends nothing; the download fails and retries), `docs-scan-resolves-name.test.js`, `colour.test.js`.
- **Phase 2:** `args.test.js` (every row of the §5.2 table; nearest match; `--`; flag position), `help-runs-nothing.test.js` (for every catalogue entry, `--help` loads no handler module and opens nothing), `catalogue-coverage.test.js` (every handler named exists; every handler a command module exports is named by an entry; bin has no command-name switch; no file in `lib/` reads `process.argv`), `help-example-names.test.js` (every `--instance`/`-i` value in the catalogue examples, the README and `help/cli-*.md` is `Sandbox`, `Novel` or a `<placeholder>`).
- **Phase 3:** `envelope.test.js` (shape, streams, truncation, BLOBs, `page`), `exit-codes.test.js` (one case per row of the exit table), `output-schemas.test.js` (each read command's `data` on the fixture instance matches its schema, checked by a validator of about 60 lines in the test helpers). The chokepoint grep-test `cli-chokepoints.test.js` (moved onto the shared walker when the gates spec lands it) holds the line. `process.exit` appears only in `bin/quilltap.js`, and `\x1b[` only in `lib/cli/output.js` and `colour.js` (generated bundles excepted). `console.log(JSON.stringify` and `process.stdout.write` appear only in `output.js`. The literal `3000` appears only as `start`'s default.
- **Phase 4:** `guards.test.js` (each guarded command without `--write` changes nothing and exits 2 with its dry run in the error, and exits 0 with `--dry-run`; `--read-only` and `QUILLTAP_READONLY=1` refuse every write; `--no-input` refuses prompts), `aliases.test.js` (each alias maps to its target and warns).
- **Phase 5:** `server-client.test.js`. It uses stub HTTP servers and a temporary lock for the lookup order, a confirmed identity, `WRONG_INSTANCE`, a 404 (warning), "running but unreachable", "not running" and timeouts. A grep-test asserts `fetch(` and `localhost:` appear only in `server-client.js` (`theme-commands.js`'s registry downloads and `download-manager.js` excepted).
- **Phase 6:** `chats-commands.test.js` and `acceptance-walkthroughs.test.js`. These spawn the CLI with `--data-dir` against a fixture instance built in a temporary directory with the real driver. Its FTS schema comes from `ensureChatMessageFtsSchema` in the server module, never a copy; `qt_text` is registered from `text-codec.js`. A unit test beside `fts-query.ts` asserts that the CLI bundle and the server use the same `chatMessageVisibilitySql`.
- **Phase 7:** `completion-coverage.test.js` becomes "every catalogue entry and flag appears in each generated script"; `completion-behavior.test.js` keeps driving bash.
- **Phase 8:** `mcp-server.test.js` (framing, every method, `-32601`, tool eligibility with and without `--allow-writes`) and `mcp-conformance.test.js`, which drives `quilltap mcp` with the SDK's `Client` and `StdioClientTransport` against the fixture instance.

**Acceptance walkthroughs** (from the 2026-12-07 tasks; each row is a case in `acceptance-walkthroughs.test.js`):

| Task | Today | After | Calls |
|---|---|---|---|
| Find the chat where a phrase was said; show its last 20 messages | raw SQL with `qt_text`, then `db messages` padded by bookkeeping rows | `chats grep "chronometer" --by-chat --json`; `chats show <id> --json` | 2 |
| Show a character's vault files and read one | guess the store name | `characters show Lorian --vault`; `stores ls "<store>"`; `stores read "<store>" properties.json` | 3 |
| Why did the last background job fail? | raw SQL | `jobs ls --status DEAD,FAILED --limit 1 --json` | 1 |
| What settings does this instance have? | find two tables, raw SQL | `settings get --json` | 1 |
| Which connection profile does a chat use? | `json_each` SQL | `chats show <chat> --limit 0 --json` (`data.chat.participants[].connectionProfile`) | 1 |
| Show today's errors from the log | `logs --stream error --tail 0 --grep <date>` | `logs --level error --since today --json` | 1 |
| A table's schema and its database | `db schema background_jobs` | unchanged, in the envelope | 1 |
| Is a server running for this instance? | `db --lock-status`, coloured prose | `status --json` | 1 |

`--limit 0` returns the card with no messages.

**By hand on V4test:** `doctor` and `status` with the server stopped and running on 3005; `memories ls -i V4test` against the default; `db optimize --help` leaves the files untouched; `chats grep` on a known phrase; `quilltap mcp --instance V4test` registered in a local MCP client, then `chats_grep` called.

## 8. Decisions

**Decided by the owner (2026-12-07):**

- **5. Store writes need the server.** Offline document-store writes are removed (the instance-core spec). Reads stay offline. The server client here is the only route for writes.
- **6. Chats in the CLI: read now, send later.** `chats ls/show/grep/export`, names resolved, bookkeeping rows hidden. Sending a message is a later spec.
- **7. MCP: CLI first, thin MCP last.** `quilltap mcp --instance X` is the last phase. It serves the catalogue's read verbs over stdio, pinned to one instance, and is read-only unless started with `--allow-writes`.
- **8. `--json` shapes change now.** One envelope (`ok`, `data`, `page`, `warnings`, or `error` with a code and a hint) and one exit-code table, in one release, noted in the CHANGELOG. No `--json=legacy`.

**Decided by the owner (2026-12-09):** `--allow-writes` serves what Phase 8 landed: the twelve write tools that change only the pinned instance's own data (§9, Phase 8). It is not widened to `settings set`, `jobs retry` or the rest of §5.9's "every write-class command".

**Settled in this spec:**

0. The set's CLI defaults, adopted as given: `quilltap start` is added and a bare `quilltap` still starts the server without using the registered default instance; `-i` always means `--instance`, and `memories` keeps `--ignore-case` long-only with `-I`; the server is found by `--port`/`--server-url`/`QUILLTAP_URL`, else the lock's port plus an identity check; dev diagnostics move under `quilltap dev` with hidden aliases; commands are classified read/write/destructive in one catalogue; raw SQL writes and destructive maintenance need `--write`; `--read-only`/`QUILLTAP_READONLY=1` refuses every write; `stores` is the main name with `docs` as an alias; help examples use invented names. Item 7 below goes one step further than "no guess at 3000 when an instance was named".
1. Command flags go after the command words; only global flags go anywhere. One-pass parsing cannot know a command's flags before it knows the command. (Phase 2.)
2. Usage errors exit 2 instead of 1. A script can tell a typo from a failure. (Phase 2.)
3. The envelope also carries `command` and `instance`. After #488, output that names the instance it read is worth two fields. (Phase 3.)
4. `page` is `{ limit, offset, returned, total, more, next: { offset } | null }`. An object serves MCP and shells alike, where a flag string would need parsing. (Phase 3.)
5. Text cut at 2,000 characters in list responses and 120 in table cells; single records never cut. A 50-row page with one long field per row then stays near 100 KB, and records stay whole. (Phase 3.)
6. One default limit of 50, including `docs find` (was 100); `stores status` and `memories status` summarise without a filter. One number is easier to state than four, and `page.more` says when to widen. (Phase 3.)
7. No port is ever guessed, even when no instance was named. The platform default instance has a lock too, and a guess is what #490 was. (Phase 5.)
8. Identity is `pid` plus `startedAt` from the lock record. Both sides already hold those values, and no path is sent. A 404 from an older server warns and proceeds rather than refusing, so a 4.17 CLI still works with a 4.16 desktop app. (Phase 5.)
9. `stores delete`, `stores rmdir` and `--force` overwrites are `destructive` and need `--write`. They remove data the CLI cannot restore, and owner decision 16 keeps deletes permanent. (Phase 4.)
10. A guarded command without `--write` runs its dry run and asks to apply on a terminal. Off a terminal it exits 2 with `WRITE_REQUIRED` unless `--dry-run` was given, so a command that changed nothing never reports success to a script that reads only the exit status. This changes `memories keystone`, `memories validate --repair` and the archive verbs, which exit 0 today. (Phase 4.)
11. `--read-only` also refuses file-writing commands (exports, `--out`, `db backup`). An agent harness's one switch should mean "nothing on disk changes". (Phase 4.)
12. `-y`/`--yes` become global aliases of `--write`. `instances` already uses them for the same purpose. (Phase 4.)
13. `file-verify` stays at the top level; it is not moved under `dev`. It is a user recovery tool with its own help page, and `doctor` points at it. (Phase 4.)
14. `stores sync` is the main spelling, with `sync` a hidden alias; `docs` is a permanent alias. Sync is a store operation, and `docs` appears in scripts and help across the repository. (Phase 4.)
15. Hidden aliases last through 4.18.x and go in 4.19.0. That gives one full release of notices after the server-side strings change. (Phase 4.)
16. `chats show` and `chats grep` default to character-authored rows (the index's rule), with `--staff` and `--all` widening. This matches the Salon's search and keeps 719 bookkeeping rows and 1,285 Staff rows (V4test) out of a transcript. (Phase 6.)
17. `chats grep` uses the full-text index by default and scans decoded text only for `--staff`/`--all` or untokenisable queries. The scan's cost grows with stored text, while the index answers in about the time a process takes to start. (Phase 6.)
18. `doctor` warns below 1 GiB free. A first-run download is 150–250 MB and `db backup` copies whole databases. (Phase 5.)
19. `quilltap mcp` is hand-written JSON-RPC with no runtime dependency, never serves destructive commands, and requires an explicit instance. An MCP client may call tools no person reads on a command line. (Phase 8.)
20. `profiles test` needs no new route (`test-connection` exists). It waits for the profile kernel's probe door rather than binding to today's body. (Follow-up.)

## 9. Outcome

### Phase 1 (S4.P1), 2026-12-07

Landed as §6 Phase 1 lists, issue by issue; exit codes unchanged. Every issue had a test that failed on `HEAD`, so nothing is struck. New modules `lib/cli/colour.js` (the only writer of ANSI escapes; `NO_COLOR`, `--no-color`) and `lib/cli/time.js` (`--since`/`--until`: ISO dates, `now`, `today`, `yesterday`, spans such as `7d`). `-i` means `--instance` everywhere; `memories` takes `-I`/`--ignore-case` (owner confirmed at the stage 3 checkpoint). #490 is only part-fixed (the six port-3000 sites call `resolveServerPort`; `sync` refuses a bad port) and stays open for Phase 5. Live on V4test: `db optimize --help` printed usage without running, `memories ls -i V4test` read V4test, piped output carried no escapes, `db integrity --json` printed pure JSON, a bad `--since` exited 1 with a message, `db --count memories` answered, `docs scan` by store name with no server exited 6.

Departures:

- `ensureStandalone` passes an `inactivityMs` option through to `downloadFile`, so the stall test need not wait 30 s per attempt; the cache layout is untouched. A stalled download is retried three times.
- Tests the spec does not name: `cli-text-statements.test.js` for #499 and #501; the two that spawn the binary on the real driver sit in `__tests__/unit/packages/quilltap/` as `.integration` tests. The two grep-style tests use the shared walker.
- Three existing tests changed on purpose: `memories-commands.integration.test.js` (`-i` became `-I`), `completion-behavior.test.js` (`memories -i` completes instance names), and `__tests__/unit/cli/lock-commands-output.test.ts`, which expected colour escapes in piped `--lock-status` output and now expects plain text (#495). The bash, zsh and fish completion templates follow.
- Consequences of #491 and #488, as the fixes intend: under `db` verbs any single-dash token but `-h` is an unknown option; `db find` takes its kind from the positionals; an unquoted multi-word `memories find`/`grep` pattern exits 1; `quilltap -p N logs` exits 1 instead of ignoring `-p`.
- Without `--instance` or `--data-dir`, `docs`, `sync` and `db characters` still default to port 3000, as `resolveServerPort` already did for `memories`; Phase 5 replaces this (owner decision 7 and §8).
- Found, not fixed (offered to the owner for filing): `logs` never prints the default-instance hint (`printDefaultInstanceHint()` called with no argument, though `help/cli-logs.md` says it does); `db characters archives --json` on a database from before archiving prints a text line instead of JSON.

### Phase 2 (S4.P2), 2026-12-08

Landed as §6 Phase 2 lists. `lib/cli/args.js`, `lib/cli/catalogue/` (one file per namespace; 94 entries), `lib/cli/dispatch.js`, `lib/cli/help.js` and `lib/cli/errors.js` (`CliUsageError`, exit 2) replace bin's dispatch and the twelve parsers. `bin/quilltap.js` is `run(argv)` and `process.exitCode`. Command modules export `handlers` keyed by the names their entries give and take `(input, ctx)`; most turn `input` into their old options object with an exported `options(input)`, so the code below the parser is unchanged. `ctx.instance()` is the only caller of `resolveDataDirAndPassphrase`, with the entry's `instance` fallbacks; `resolveServerPort` takes that resolved instance (`{ port, resolved }`), and `resolveServerStartInstance` became `serverStartTarget(resolved)`. `quilltap start`, `quilltap help` and `quilltap commands [--json]` are new. Every command has examples with invented names; the README and the CLI help pages use `Sandbox` and `Novel`.

Tests: `args.test.js`, `help-runs-nothing.test.js` (every entry, `--help` and `-h`, with every command module replaced by a stand-in), `catalogue-coverage.test.js`, `help-example-names.test.js`, and `catalogue-examples-parse.test.js`, which compares what each module receives for every catalogue example with `fixtures/pre-catalogue-parse.json`, recorded by running the HEAD parsers (76df4f15e) on the same argv before they were deleted. Two differences are listed in the test with their reasons (`docs dir` reaches `ls`; `themes registry keygen --output` now reaches the key generator).

Departures:

- `bin`'s server launcher moved to `lib/start-command.js`, because a handler lives under `lib/` and `start` is one entry like the rest (§5.1 kept it in bin). Raw `db` and the lock arms moved to `lib/db-raw.js` and `lib/lock-commands.js` now rather than in Phase 4, since bin may no longer hold them; they are still flags of `db`, unchanged.
- Value types are enforced where the old parsers already refused a bad value (`--port`, `--threshold`, `--cap`, `--concurrency`, `--turn`, `--memory-budget`, the diagnostics' `--limit`, `--since`/`--until`). The lenient integer flags (`--limit`, `--max`, `--top`, `--depth`, `--tail` and the like) stay strings with their modules' old coercion, so `logs --tail abc` still means 100; Phase 3 can type them.
- The parser enforces extra arguments (exit 2) but not missing ones: the modules keep their own missing-argument messages, which exit 1 until Phase 3's table.
- Only the globals that do something today are global (`-i`, `-d`, `--passphrase`, `-p`, `--no-color`, `-h`, `-v`). `--json` stays a command flag on the commands that print JSON; the other §5.2 globals arrive with their phases.
- The existing synonyms (`docs dir`, the `instances` ones) are word aliases on their entries. The Phase 4 aliases, with notices, are not built.
- `quilltap commands --json` prints `{ version, globalFlags, commands }`, with no `exitCodes` and no envelope (Phase 3).
- A "Commands:" row in a namespace's help shows the verb's grammar when it is short (`list [--json]`).
- `dbkey-restore.js` `resolveTarget` keeps the resolver as a default argument for its unit test; `instances restore-key` passes `ctx.instance`. `restore-key` also takes its name from `-i`; a name and a different `-i` is a usage error (`FLAG_CONFLICT`, exit 2), as is `instances default <name> --clear` (`instances-flag-conflicts.test.js`).
- `--host`, `-o/--open` and `--update` are `start` flags, no longer offered as global options by the completion templates.
- The three completion templates gain `start`, `help` and `commands` by hand; Phase 7 still generates them.

Existing tests changed for §8: `db-count-verb-table` (`db --json chats` now exits 2), `memories-commands.integration` (filters moved after the verb; a filter before it exits 2), `time-arg`, `logs-grep-before-tail` and `server-port-resolution` (a usage error exits 2, not 1), and `db-subargs` (an unknown flag is refused by the parser as "Unknown flag", not the verb's "Unknown option"). The rest moved their calls from the deleted parsers and entry points (`parseFlags`, `splitDbArgs`, `docsCommand`, `memoriesCommand`, `logsCommand`, `maintenanceCommand`, `themesCommand`, `syncCommand`, `runVerb(argv)`, `resolveServerStartInstance`, `extractNoColorFlag`) to the parser and the handlers through `__tests__/helpers/invoke.js`, with their assertions unchanged. `completion-coverage.test.js` reads the catalogue instead of bin's list and the per-module help functions.

Found, not fixed: the completion templates still offer some command flags before the verb, which the CLI now refuses (Phase 7 generates them from the catalogue).

- Coordinator's checks: the full gate (29,798 unit and 304 integration tests before the review fixes, rerun after them). V4test, read-only: `help`, `commands`, `-v`, `db schema`, `db --count`, `db --tables --llm-logs`, `db characters --limit 3`, `docs list`, `docs status`, `memories status`, `migrations status`, `maintenance status --json`, `themes list` and `instances list` all exited 0; `db --json schema`, `memories grep foo -i` and `docs lss` exited 2 with their messages ("put a command's flags after the command", "--instance needs a value", "Did you mean \"ls\"?"); `help db schema` printed the same text as `db schema --help`. Second review by a fresh reviewer: no dropped write guard, no newly enabled write, no runtime failure that now exits 2, help runs nothing, the instance is resolved once, and no test assertion was weakened beyond the owner's rules. Its low findings were fixed before landing: `restore-key` with a name and a different `-i`, and `instances default <name> --clear`, are now usage errors; `logs --grep` help says regex; the completion templates offer the start-only flags only under `start`; two test inputs use invented names; the `recall-replay` tuning keys and the `memory-diff` concurrency advice are back in help; the CHANGELOG names `--passphrase` on every command and `-v` anywhere.

### Phase 3 (S4.P3), 2026-12-08

Landed as §6 Phase 3 lists. `lib/cli/output.js` (the sink, the envelope, `page`, truncation, BLOBs, the compact table) and `lib/cli/errors.js` (`CliError`, `EXIT_TABLE`, `codeForHttpStatus`) are the one door for output and exit status; every namespace is converted, and no file in `lib/` calls `process.exit`, `console.*` or `process.std*.write` (signal handlers re-raise the signal). Handlers return their data, or `result(data, { page })`, and throw `CliError`; the dispatcher prints the envelope under `--json` and `Error:`/`Hint:` in text mode. `--json`, `-q/--quiet`, `--full` and `--blobs` are global. `data` is each command's old JSON unchanged, inside the envelope; commands with no JSON before got the record they print (`logs`, `instances show`, every `themes` command, `docs read`/`export`, `db characters export`, the lock flags, `completion`, `memory-diff`). The lists are the commands that took `--limit` (`db find|chats|logs|memories|characters [status]`, `docs find`, `memories ls|find|grep`), default 50. `scripts/start-quilltap-docker.ts` and `scripts/concierge-three-state-test.sh` read `.data`. New help page `help/cli-scripting.md`.

Tests: `envelope.test.js`, `cli-chokepoints.test.js`, and, on the real driver in `__tests__/unit/packages/quilltap/`, `exit-codes.integration.test.js` (one case per row) and `output-schemas.integration.test.js` (47 read lines, and the two status summaries, on a fixture instance whose tables come from `DDL.md`, `__tests__/helpers/cli-fixture-instance.js`; validator `lib/__tests__/helpers/schema-validate.js`). Per-area output tests: `docs-output`, `memories-output`, `tools-ops-output`, `dev-diagnostics-output`, and new `--json` cases in `theme-commands.test.js`.

Departures:

- Under `--json` the text form of a result is not printed at all (not sent to stderr); stderr carries notes and progress only. Prompts go to stderr (`out.prompt`). `help` and `-v` under `--json` answer with an envelope (`{ text }`, `{ version }`); bare `-v` still prints the bare version.
- A check that finds problems prints its report in text mode and fails with `PROBLEMS_FOUND`, the report as `error.details` (as §5.5 does for `WRITE_REQUIRED`), so under `--json` it is not in `data`. This covers `db integrity`, `memories validate`, `themes validate`, and `themes install`/`export` of a bundle that fails validation. `db backup`, `sync` and `file-verify` failures carry their reports in `error.details` likewise.
- One exception to the table, accepted: `quilltap start` exits with the server's own status when the server process exits with one (a `CliError('ERROR')` whose `exitCode` is set to that status). The README's and `help/cli-scripting.md`'s exit tables say so.
- The output schemas are one file per namespace under `catalogue/schemas/`, assembled by `catalogue/schemas.js`; `commands --json` carries them as `schemas`, beside `exitCodes`. Every runnable entry but `start` names one (`output`).
- The summaries (settled item 6): `docs status` without `--mount` or `--top` prints one row per store (name, text-native, extracted, pending, failed, chunks, embedded, emb-pending); its `--json` keeps each store's `files` and `chunks` with `oldestPendingExtractions`/`oldestFailedExtractions` empty, and those queries do not run. `--mount <store>` or `--top N` brings the detail back. `memories status` without `--character` answers one summary row per holder in text and JSON alike (`{ holder, total, auto, manual, hot, cold, digests, missingEmbeddings, danglingEdges, lastJob }`); `--character` gives the full report.
- `--limit 0` is a count: its page has `more: false` and `next: null`, so a script that follows `next` stops.
- A reader that closes stdout early (`| head -1`) no longer gets console's silence for free, since the envelope is written to the stream directly: `output.js` catches `EPIPE` on stdout and stderr, output stops, and bin exits with the command's own status (0 for a success) without a trace; other write errors still surface (`epipe.integration.test.js`).
- Commands that are not made lists stay unbounded: `docs list`, `docs files`, `docs ls` (`-R` too), `themes list`, `themes search`, raw SQL. `memories grep` counts candidate rows (its page's `total` is null and a page can hold fewer than `--limit` matches); `memories grep --semantic` pages by `--top`; `db logs --tail N` is its own bound.
- The literal-3000 chokepoint allows `lock-helpers.js`'s client fallback and `memories status`'s ledger fallback beside `start`'s default; Phase 5 removes both.
- Lines a confirmation prompt rests on (`instances restore-key`'s proof table and different-pepper warning) go to stderr before the prompt when `--json` or `--quiet` hid them; the `--lock-override` warning about a live or suspect holder always prints on stderr (`warn(…, { always: true })`). `docs read` copies a filesystem file through `out.streamFrom` with backpressure. An `EPIPE` on stderr only stops stderr writes. Table widths are computed by a loop (`widest`), as a spread overflowed past ~150k rows.
- Left as it is (the second review's #6): `docs find` collects every match to report an exact `page.total` (the old code stopped collecting at the limit), and `docs ls` builds its JSON records, including each file's other hard-link paths, in text mode too, so text mode does a little more work than before.
- Codes chosen where the table left room, accepted: `instances restore-key` with a pepper that does not open the databases is `ERROR` 1 (a runtime failure); `memories grep --semantic`'s embedding errors are `ERROR` 1 as `docs`'s are; `docs tree` on a file, `docs export` to a non-folder, `sync` on a store that is not database-backed and `docs write` from empty stdin are usage refusals (2); `themes update`/`registry refresh` exit 1 when any item failed (0 before); `memory-diff`'s server fatal error 1 (2 before); `docs read` of a binary file to a terminal stays 1; semantic search's embedding errors (HTTP 400) stay 1, not `BAD_REQUEST`; `migrations run` without `--dry-run` is `MISSING_ARGUMENT`; a corrupt lock in `acquireWriteLock` stays 1; raw SQL writing on a read-only connection is `SQL_ERROR`.

Found, not fixed: `db optimize` exits 0 when a VACUUM step fails or a database will not open (the failure is only in `results`); `memories find --in` defaults to `summary` while its help says both; `themes registry keygen`/`sign` resolve an instance they never use; `instances restore-key`'s pepper prompt off a terminal reports the database-passphrase message; `memory-diff` colours some stderr lines with stdout's palette.
- Coordinator's checks: the full gate, run before and after the review fixes. V4test, read-only: `commands --json` carried 9 exit codes and 82 schemas; every envelope had `ok`, `command`, `instance` (`{ name: 'V4test', source: 'instance-flag' }`), `data`, `page` and `warnings`; `db chats --limit 3` and `db find character a --limit 2 --offset 1` gave correct `page`s; `docs find` defaulted to 50; a raw SQL embedding came back as `{ blob: { bytes } }`; `--limit 0` gave `more: false, next: null`; `docs status` and `memories status` printed one row per store and per holder; `docs lss` exited 2, an unknown memory 3, bad SQL 1; `--json` stdout parsed as one document; a 200,000-row raw SQL table printed and exited 0; piping into an early-closing reader exited 0 with no trace. Second review by a fresh reviewer: `data` matched HEAD's JSON on 45 command lines apart from the sanctioned changes; exit codes, streams, paging and consumers checked; its findings (large-table crash, prompts shown without their warning under `--json`/`-q`, `docs read` without backpressure, and smaller items) were fixed before landing.

### Phase 4 (S4.P4), 2026-12-08

Landed as §6 Phase 4 lists. The catalogue gives every entry an effect class and, where it can write, the class flags `--write` (`-y`, `--yes`) and, where it can be guarded, `--dry-run`; `--read-only` and `--no-input` are global. The dispatcher (`checkGuards`) refuses `--write` with `--dry-run`, any `write`/`destructive` line under `--read-only` or `QUILLTAP_READONLY=1`, and a command that needs a terminal under `--no-input`, before the command's code loads; a guarded handler calls `ctx.confirmWrite(preview)` (true to apply; false after printing the preview for `--dry-run`; otherwise `WRITE_REQUIRED` with the preview in `error.details`, or `Apply? [y/N]` on a terminal) or `ctx.nothingToChange()`, and the dispatcher fails a guarded handler that consulted neither. Old spellings: word renames are hidden clones in the catalogue tree (`aliasOf`, `inject`), flag spellings are functions in `lib/cli/aliases.js`; both print `"quilltap <old>" is now "quilltap <new>"; the old spelling stops working in 4.19.0.` as a `DEPRECATED_ALIAS` warning. `lib/db-raw.js` is `db sql|tables|count|repl`, `lib/lock-commands.js` is `lock status|clean|override`. The server's lock message, the held-lock gate and the version-guard gate give the new spellings.

Tests: `lib/__tests__/guards.test.js` (the write inventory as a table: every runnable entry's class, guard flag and preview, plus the dispatcher's refusals), `lib/__tests__/aliases.test.js` (every old spelling, its notice and its resolution, the notice off stdout and out of `data`), and `__tests__/unit/packages/quilltap/guards.integration.test.js` (the guards end to end on a temp instance on the real driver: the rolled-back SQL preview leaves the row unchanged, `ATTACH` is not run, `--read-only` wins over `--write`, `--no-input` refuses `db repl`). Existing tests changed where the new spellings or guards forced it (listed in the report to the coordinator).

Departures:

- `--dry-run` is a class flag only on entries that can be guarded; `--write` is accepted, and does nothing, on a `write` with no guard (`stores export`, `characters export`), so a script can pass it everywhere.
- `--read-only` refuses the `--dry-run` of a write command too: the refusal comes before the command runs, and the SQL preview takes the lock.
- `instances add` gains `--no-passphrase` and records the global `--passphrase`; under `--no-input` (or a piped stdin) it needs one of the two (`INPUT_REQUIRED` otherwise). `instances restore-key --write` likewise needs `--passphrase` or `--no-passphrase` off a terminal, checked before the lock, and its `WRITE_REQUIRED` hint names both (`confirmWrite`'s `writeHint`). Its `--force` is a hidden no-op and `--yes` is the class flag's alias.
- `db repl` refuses a piped stdin (`INPUT_REQUIRED`); the old piped mode's test drives `runRepl` in process.
- `db count` locates its table as `db schema <table>` does and adds `database` to its JSON.
- `migrations run` without `--dry-run` refuses with `UNKNOWN_COMMAND` and a hint naming `migrations pending`.
- `themes uninstall` is `write`, as §5.5's list has it (Phase 2 had it `destructive`).
- `lock` entries do not load the native driver.
- Raw SQL is never run in a preview when it attaches, detaches or vacuums (`ATTACH` creates a file even inside a rolled-back transaction, and `VACUUM INTO` writes one): `EXPLAIN` of the statement (compiled, not run) is checked for the `sqlite_attach`/`sqlite_detach` functions and the `Vacuum` opcode, after a check of the first keyword past any leading `--` and `/* */` comments. A statement refused inside a transaction (matched on the driver's `transaction` error) is reported as not previewed too.
- The old `db` spellings pass `--dry-run` to the command they map to (`db "<SQL>" --dry-run`, `db --lock-override --dry-run`, which then does not add `--write`); where that command takes no `--dry-run` it is `UNKNOWN_FLAG` naming it.
- `db count` with no database file at all is `NOT_FOUND` "Database not found", as before; with some files and no such table, it is "No table …".
- Completion templates still look store names up with `docs list --names-only`, which an older installed CLI also answers.
- Not done here: `db chats` → `chats ls` and the `db memories` pointer, which wait for Phase 6's read verbs.

Found, not fixed: none beyond Phase 3's list; `help/database-protection.md`'s wrong `db integrity` exit codes were corrected in passing.
- Coordinator's checks: the full gate, before and after the review fixes. V4test, read-only and dry-run only: `lock status`, `db tables`, `db count memories`, `db sql "SELECT …"`, `stores list` and `docs list` (no notice; a permanent alias), `characters status` answered; `db --lock-status`, `db characters` and `migrations run --dry-run` answered with a one-line notice naming the new spelling; `db shcema` exited 2 with "Did you mean \"schema\"?"; the dry runs of `db optimize`, `maintenance run` and `lock override` previewed and changed nothing (the lock file and the backups folder untouched); `db optimize` off a terminal exited 2 (`WRITE_REQUIRED`); `--read-only db sql "DELETE …"` and `QUILLTAP_READONLY=1 db backup` were refused. Second review by a fresh reviewer: no write with less protection than HEAD; its findings were fixed before landing (a commented `ATTACH` escaping the preview, now classified from the compiled program; `restore-key --write` and `instances add` writing no passphrase unless `--no-passphrase` is given; `--dry-run` on old `db` spellings; the guard hint's class; `db count`'s missing-database message; two stale spellings). Owner, 2026-12-08: `stores sync` and `memories maintain` stay unguarded `write` commands, as specced (the reviewer asked whether to raise them to destructive).

### Phase 5 (S4.P5), 2026-12-09

Landed as §6 Phase 5 lists. `lib/cli/server-client.js` is the CLI's one door to a running server: `locateServer` (the §5.6 order: `--server-url`, else `QUILLTAP_URL`, else `--port`, else the port of a lock `assessLock` calls `active`; otherwise no server), `findServer` (the identity check against `GET /api/v1/system/status`, five seconds), `describeServer` (the never-throwing form `status` and `doctor` use), `waitForServer` (`start -o`), `connect` and the client's `request` / `send` with `AbortSignal.timeout`. The dispatcher's `ctx.server({ need, why })` is how a handler gets it, once per run. Every hand-built URL and `fetch` in `lib/` moved onto it: the `stores` verbs (`tryFetch`, the interim `serverUnreachable` helper, `httpFailure` and the per-verb fetch helpers are gone), `stores sync`, the `memories` server verbs, `characters archive|rehydrate|export`, the three `dev` diagnostics and the plugin reload; `memories-server.js` is deleted and `resolveServerPort` left `lock-helpers.js`. No port is guessed; 3000 is only `start`'s default listen port. New global `--server-url` and `QUILLTAP_URL`. New commands `status` and `doctor` (catalogue `core.js`, schemas `InstanceStatus` and `DoctorReport` in `catalogue/schemas/status.js`, handlers in `lib/status-commands.js`). `start -o` opens the browser when the status endpoint answers, up to 120 seconds. #490 is closed by this phase.

Tests: `server-client.test.js` (stub HTTP servers in the test process and a temporary lock; the client runs in a child process with Node's real `fetch`, `helpers/server-client-runner.js`, because the Jest setup replaces this process's: the lookup order, a confirmed identity through the lock and through `--port`, `WRONG_INSTANCE` for another lock and for a named instance with none, a remote server with no instance named, a 404, the locked pair, an unlocked `lock: null`, a non-Quilltap answer, "not running", "running but unreachable", nothing at `--port`, the probe's and a request's time limits, the HTTP mapping, `needsServer`, `describeServer`, `waitForServer`); `status-commands.test.js` (each `status` state, each `doctor` check's ok/warn/fail/skip, exit 8 with the report in `error.details`); `cli-chokepoints.test.js` gains "`fetch(` and `localhost:` only in `server-client.js`" (the theme registry's two downloads and `download-manager.js` excepted; `start`'s URL comes from the client's `localBaseUrl`, so needs no exception) and its literal-3000 test now allows only `start`'s default; `output-schemas.integration.test.js` runs `status` and `doctor`. `helpers/server-stub.js` lets command tests answer the identity check.

Departures:

- **`SERVER_LOCKED`**, a fourth exit-6 code, for `locked: true` with `lock: null` (a server that booted locked and waits for its passphrase holds no lock until unlocked; runbook §8). It is answered at once: no retry, and not `WRONG_INSTANCE`.
- **#570 (`lock: null` from a ready, unlocked server):** identity `unchecked` with an `IDENTITY_UNCHECKED` warning, and the call proceeds, as for a 404. The same answer covers a server that is still starting. #570 itself is not fixed here (`instance-lock.ts` is outside this row).
- **Identity cases the spec left open:** a lock record that exists is compared whatever its state (a stale record that differs is still another server); a named instance with no lock (or an unreadable one) and a server that answers is `WRONG_INSTANCE`, since only "no instance named" is `unchecked` in §5.6; a 200 that is not a Quilltap status body is `WRONG_INSTANCE` ("did not answer as a Quilltap server"); any other non-2xx from the status endpoint is `SERVER_ERROR` (1).
- **`SERVER_NOT_RUNNING` vs `SERVER_UNREACHABLE`:** `NOT_RUNNING` only when the lookup finds no server; an address (flag, environment or lock) where nothing answers, refused or timed out, is `UNREACHABLE`. `memories-server.js` used to call a refused connection `NOT_RUNNING`. The exit-codes integration case (nothing at `-p`) is unchanged.
- **`needsServer` is honoured where the server is first needed, not before the handler runs**, so a guard's preview, a dry run and the archived-character export run without a server (§5.5's stores text says the preview needs none). `always` throws the exit-6 error; `optional` turns any exit-6 outcome into a `NO_SERVER` warning (a new warning code) and `null`. The forms of `optional` entries that cannot run without it pass `need: 'always'` (`stores read --base64`, `stores grep --semantic`, `memories grep --semantic`, `memories validate --repair`, a live `characters export`). The plugin reload keeps S1.P7's behaviour: no server found is its "loads at the next start" line; a server found but unreachable or not the instance's is its `RELOAD_FAILED` warning.
- **`why`** (one line on why the command needs the server) goes through `ctx.server` and leads the hint of the not-running and unreachable errors, so `stores`' "only the running server writes to stores; nothing was changed" survives. Their old messages ("Cannot reach the Quilltap server at localhost:N…", "Could not reach…") are replaced by the three §5.6 messages.
- **`client.send`** beside `request`: the same exchange, returning `{ status, ok, body, text, buffer }` without throwing on an HTTP failure, for callers that word a refusal themselves (the `stores` verbs' `DEST_EXISTS`, `NOT_EMPTY`, `SOURCE_NOT_FOUND`; the embedding errors of semantic search). `request` takes `as: 'buffer'` (export) and `as: 'response'` with `stream: true` (`dev memory-diff`, whose limit covers only the wait for the headers).
- **Time limits per call:** 30 s by default; 10 minutes for `stores sync`, `scan`, `reindex`, `embed`, `characters archive|rehydrate|export`, `memories maintain`, `--repair`, `dev recall-replay` and `dev anchor-probe`; 5 minutes for store writes, moves, copies, links and `mvdir`; 2 minutes for semantic search; 5 s for `memories status`' ledger (was 1.5 s); 60 s for the plugin reload, as before. `stores embed --wait` polls with no overall limit (each poll has 30 s), as before.
- **`status` data** adds `instance.source`, `lock.reason`, and `server.source`, `ready`, `locked` and `problem` (the error a server command would have stopped with); `server.identity` also takes `wrong-instance` and `locked`. `instance.dataDir` is the instance's folder (what `--data-dir` names), not its `data/` subfolder.
- **`doctor` details:** `key` is ok with no `.dbkey` on an instance with no databases yet, warn with none beside existing databases, skip when it needs a passphrase none gave; `databases` warns when there are none yet and fails when one of the three is missing or will not open; `server` skips with no server found and fails when a live lock records no port; `versions` compares with the server's `compareVersions` (`lib/utils/semver.ts`, added to the CLI core bundle; major.minor.patch, so a pre-release tag is not compared). The entry has `nativeDriver: false` and checks the driver itself through `checkDatabaseNativeModule`, the silent half split out of `ensureDatabaseNativeModule`; `migrations-commands.js` exports `migrationState` for its count. Both entries are `needsServer: 'optional'`. A failed check's report is `error.details`, the Phase 3 pattern for checks.
- **`start -o`** polls every 500 ms; any HTTP answer counts; after 120 s it prints a line naming the URL instead of opening the browser.
- `dev recall-replay` asks for the server after its request is checked (a bad `--tuning` still calls nothing); `dev memory-diff` asks after reading the database, where it used to fetch.
- The three completion templates gain `status`, `doctor` and `--server-url` by hand (Phase 7 generates them); the per-command help's global-options line names `--server-url`.
- Existing tests edited because the design forces it: `cli-chokepoints.test.js` (the literal-3000 allowance), `server-port-resolution.test.js` (`resolveServerPort` is gone: its cases are `locateServer`'s, the no-flag default is "no server", and the #490 cases answer the identity check), `cli-text-statements.test.js` (the #499 hint case reads the not-running error), `dev-diagnostics-output.test.js`, `docs-write-base64.test.js`, `docs-scan-resolves-name.test.js`, `tools-ops-output.test.js`, `memories-output.test.js`, `plugin-commands.test.js` and `guards.integration.test.js` (their server stand-ins answer the status endpoint, and lines that named only `--port` also name a temporary instance, so no test reads the real default instance's lock), `docs-writes-need-server.test.js` and `memories-output.test.js` (the new messages), `guards.test.js` (two inventory rows), `output-schemas.integration.test.js` (two lines), and `__tests__/unit/lib/api/contract/client-action-literals.test.ts` (`memories-server.js` gone; `scan` joins the `stores` template actions).

Found, not fixed: none.

### Phase 6 (S4.P6), 2026-12-09

Landed as §6 Phase 6 lists. `chats ls|show|grep|export` (`chats-commands.js`, catalogue `chats.js`), `characters ls|show` (`characters-commands.js`), `settings get` (`settings-commands.js`), `jobs ls|show` (`jobs-commands.js`), `profiles ls` (`profiles-commands.js`), with output schemas in `catalogue/schemas/chats.js`, `characters.js` and `instance-data.js`; `logs --level/--since/--until` read the rolled `combined.N.log` / `error.N.log` files. Every verb is `read` and `needsServer: 'never'` and opens its databases read-only through `openReadContext` (`db-helpers.js`); `chats export --out` is raised to `write`. The visibility rule is `chatMessageVisibilitySql(alias, level)` in the new pure module `lib/database/backends/sqlite/chat-message-visibility.ts`; `chatMessageFtsEligibilitySql` returns its `'conversation'` level, the same text as before, so the triggers' stored SQL, the server's search and its tests are unchanged (the FTS snapshot and eligibility tests pass unedited). The core bundle gains `chatMessageVisibilitySql`, `buildFtsMatchExpression`, `escapeLikeLiteral`, `createSnippet`, `staffDisplayName`, `foldName` and `SINGLE_USER_ID` (30 inputs, 29 KB). `db chats` is a hidden alias of `chats ls`; `db memories` prints a one-line note pointing at `memories ls`. The three follow-ups are hidden entries that refuse.

Tests: `chats-commands.integration.test.js` (39 cases) and `acceptance-walkthroughs.integration.test.js` (one per row of §7's table) in `__tests__/unit/packages/quilltap/`, on `__tests__/helpers/cli-chats-fixture.js`: tables from `DDL.md`, the index from the server's `ensureChatMessageFtsSchema` with the server's `registerTextCodecFunction` on the connection (§7 names `text-codec.js`, which S3.P4 deleted), one message stored through `textToBlob`, invented names (one non-ASCII, for #561), rolled log files with their modification times set. `__tests__/unit/lib/database/repositories/fts-query-cli-parity.test.ts` holds the bundle's visibility SQL (every level and alias), query plan and snippet to the server's and the insert trigger to the `'conversation'` level. `output-schemas.integration.test.js` runs twelve more lines; `guards.test.js`, `aliases.test.js` and the completion templates gain the new commands.

Departures:

- **`--all-rows`, not `--all`, for every row.** `chats show` and `chats grep` are lists, and `--all` is already the list flag that lifts the limit (§5.2); the widest level is `--all-rows` on `show`, `grep` and `export` alike. `--staff` with `--all-rows` is `FLAG_CONFLICT`.
- **`NOT_AVAILABLE`**, a new exit-2 code, for the three follow-ups (`settings set`, `jobs retry`, `profiles test`): hidden entries with examples, whose handler (`notAvailable`) throws a usage error saying the command is not available yet, with a hint naming what it waits for and what to use meanwhile. It changes nothing and needs no server; `--read-only` refuses `settings set` and `jobs retry` first, as writes. Added to the exit tables in `errors.js`, the README and `help/cli-scripting.md`.
- **The `chat_settings` row** is read as `findForInstance()` reads it, mirrored in SQL: `WHERE userId = SINGLE_USER_ID ORDER BY updatedAt DESC LIMIT 1`. The repository also skips a row its schema refuses and repairs one in memory; the CLI has no schema and reads the newest row as stored. `SINGLE_USER_ID` moved to `lib/auth/single-user-id.ts` (re-exported from `single-user.ts`) so the bundle can carry it.
- **`settings get <key>`** answers that one `{ key, value, source }` (not a one-item list) and prints only the value in text mode; `SETTING_SHADOWED` is warned only for the key asked for, or for every shared key without one. Values are parsed as JSON where they are JSON (`instance_settings`) or a JSON object or array (`chat_settings` columns).
- **Snippets** are the server's: the global search route's `createSnippet` moved, unchanged, into `lib/database/repositories/fts-snippet.ts`, which the route and the bundle import. `chats grep` cuts them at 120 characters, as the route does for messages.
- **`speaker`** for a Staff line is the Staff member's display name (`staffDisplayName`: "The Host"), and for an announcement the announcer's character or display name; a message hit also carries `kind` beside §5.4's `{ id, createdAt, speaker, role }`.
- **`chats ls`** lists the seats still in the chat (a `removed` seat is left out), takes `--type help` as well as the four §5.8 names (the column's fifth value), and matches a query against the title. `--since` compares `lastMessageAt`.
- **`chats show`** pages from the newest message (`--offset` skips the newest N) and keeps `--last` as a hidden spelling of `--limit`; `--limit 0` gives the card and `page.total`.
- **`chats grep`**: a search index probe is counted (`page.total`); a scan fetches one row past the limit for `more` and gives `total: null`. An instance without the index tables scans with a `NO_INDEX` warning beside `SCAN` (a new warning code), rather than failing. `--character` means chats the character has a seat in (any status), as `db chats` did.
- **`chats export`** renders Markdown and text from the same `{ chat, messages }` object `chats show` gives, honouring the levels, and overwrites `--out` as `characters export` does. With `--out` and `--json`, `data` is `{ out, format, bytes, messages }` rather than the transcript. It is not the Salon's **Export Markdown** (`buildMarkdownTranscript`, `lib/export/markdown-transcript.ts`), which has its own row rule (Pascal, Carina and user announcements in, other Staff lines out, swipes collapsed) and fictional-time stamps; see below.
- **`characters ls --archived`** includes archived characters (default: left out); `characters show` adds `archived`. `--vault` prints the store's name in text mode, answers `{ storeId, storeName }` under `--json`, and is `NOT_FOUND` (3) for a character with no vault or a missing store.
- **`jobs ls --status`** takes the states in any case, comma-separated, or `all`; an unknown state is `BAD_VALUE`. `--type` is upper-cased. `jobs show` matches an id prefix literally (`substr`, as an id may hold `_`); several matches are `AMBIGUOUS`.
- **`profiles ls`** pages the three tables as one list (chat, then image, then embedding, each by name); a missing table is skipped.
- **`logs`**: `--level L` keeps L and more severe levels; with any of the three flags the rolled files are read oldest first and a line that is not a JSON log object is left out; a rolled file last written before `--since` is not read. Follow mode applies the same test to new lines. Without the new flags, nothing changes (only the active file is read).
- **#561** (ASCII-only `LOWER`): fixed for the shared lookups the new verbs use, `resolveCharacter` (exact fold, then contains, then vault aliases), `resolveChat` and `resolveProject` (contains), which now compare with the server's `foldName` in JavaScript. `db find`'s own `LIKE LOWER(?)` searches in `db-commands.js` are not changed, so #561 stays open for them.
- **`db chats`** became an alias in full, not only with `--character`/`--project`: the entry is gone and `db chats` with or without them runs `chats ls` after the notice, with `chats ls`'s data shape. `DbChatRows` is removed from the schemas.
- Existing tests edited because the design forces it: `args.test.js` (`chats` is a command now, so the top-level unknown-word case uses `chat`; `logs --since` is a flag now, so the unknown-flag case uses `--after`), `db-count-verb-table.test.js` (`db --json chats` reaches `chats ls`), `db-subargs.test.js` (the value-flag case uses `db find chat`, since `VERBS.chats` is gone), `catalogue-examples-parse.test.js` (the recorded `db chats` line lands on `chats ls`), `guards.test.js` (the inventory, and `raisedLine` gives a value to a value flag that raises the class, `chats export --out`), `output-schemas.integration.test.js` (a list's page limit is its entry's `defaultLimit`). `cli-fixture-instance.js` creates the four profile and settings tables (no rows) and exports `insert`.

Found, not fixed:

- `chats show` and `chats grep` include every swipe variant of a message (the index holds them all), where the Salon shows one per swipe group; `chats export` likewise. Collapsing swipes would be a second rule beside `chatMessageVisibilitySql`.
- Two Markdown renderings of a chat now exist: the Salon's **Export Markdown** (`buildMarkdownTranscript`, pure and bundleable) and `chats export --format md`, which follows this spec's levels instead. Whether `--format md` should be the server's transcript (and what `--staff`/`--all-rows` then mean) is the owner's call.
- `db find`'s character, chat and project searches still fold ASCII only (#561, open).

### Phase 7 (S4.P7), 2026-12-09

Landed as §6 Phase 7 lists. `lib/cli/completion.js` (`renderCompletion(shell)`, `buildModel()`) writes the bash, zsh and fish scripts from the catalogue and `GLOBAL_FLAGS` into the templates under `lib/completion/` at marker lines (`#@QUILLTAP:<name>@`) when `quilltap completion <shell>` runs; `completion-commands.js` prints the result, and its `--json` data is still `{ shell, script }`. Generation is at run time, so nothing generated is committed and no `--check` joins `npm run lint`: the handler already read its template at run time, and the catalogue is loaded in the same process. The templates keep the line scanning, the value filling and the two live lookups (`instances list --names-only`, `docs list --names-only`, unchanged, so an older installed CLI still answers the store lookup); bash and zsh share generated `case` functions for the tree (`_quilltap_child`, `_quilltap_children`), bash adds `_quilltap_opts`, `_quilltap_flag` (which tokens take a value at a command, and what the value completes to) and `_quilltap_arg`, zsh one `_quilltap_n_<path>` function per command, fish the same tree as `switch` functions, a cached line scanner and its `complete` lines. Offered: every command that is not hidden, with its permanent aliases (`docs` at the top in all three shells, where only bash offered it before; `dir`; the `instances` synonyms); each command's own visible flags, class flags included, only after its command words; the global flags everywhere; `start`'s flags only under `start`. Hidden commands, the old spellings and hidden flags (`--names-only`, `chats show --last`, the raw `db` flags) are not offered, but a line typed with one completes as its target, as before for `sync` and the old diagnostics. The bash script runs on bash 3.2 (macOS's `/bin/bash`, which the behaviour test drives on a Mac).

Tests: `completion-coverage.test.js` replaced (§7): every catalogue entry, alias and flag that is not hidden, and every global flag, appears at its own command in each generated script (bash's per-command arms, zsh's per-command function, fish's per-command `complete` lines); hidden ones do not; a command's flags are not offered above it; bash's generated `_quilltap_flag` is run for every command and every flag token (hidden ones included) and agrees with the catalogue on which take a value and what they complete to; the three scripts parse where the shell is installed; `plugins create`'s kinds, `jobs ls --status` and `logs --level` match the code that checks them. `completion-behavior.test.js` keeps driving bash, now sourcing the generated script.

Departures:

- **A `complete` hint on catalogue arguments and flags** (`'file' | 'dir' | 'store' | 'instance' | 'command'`, a word list, or `{ values, comma: true }`): §5.3 lists no field for what a value completes to, and the hand templates offered word lists for string-typed flags (`--source`, `--tier`, `--sort`, `--direction`, `--prefer`, `--phases`, `--status`, `--stream` and others) that the parser does not enumerate. Making them `enum` would have changed what the parser accepts, so the hint is completion-only; an `enum` flag needs none. `commands --json` strips it (and the parser's `key`), so that output is unchanged. `plugins.js` holds the plugin kinds as a literal list (the kit bundle is too large to load for help); the coverage test compares it with `PLUGIN_KINDS`.
- **Values per command, not shared.** The bash template's shared `case "$prev"` table gave every command the same value list for a flag name (`chats ls --type` offered `file folder`; `--character` offered `all self none` everywhere). Now each flag's list is its own: `memories --character` offers `all`, `--about` `self none`, `db memories --character` nothing.
- **Before the verb**, the scanner treats a token as valued when the command or any command below it declares it valued (as the parser looks a misplaced flag up), so `stores --limit 5 <TAB>` still offers the verbs, and a value after such a flag still completes (`docs --mount <TAB>` offers store names, as the behaviour test asserts); the flag itself is no longer offered there.
- **New value completions** where the catalogue says what a value is: `--out`/`--output`/`--tuning-file`/`--signals-from`/`themes registry sign --key` as paths, `instances add`'s path and the `plugins` folders as directories, `memories find --in`, `logs --stream`, `jobs --status` as comma lists in bash and zsh, and `help <words>` at any depth. fish now completes store names in a verb's store positions (default instance only, as before). zsh's `themes install` no longer filters to `*.qtap-theme` files (the hint has no glob); bash never did.
- **Descriptions** in zsh and fish are each summary's first sentence (cut at `. ` or `; ` outside parentheses, at most 72 characters).
- Existing tests edited: `completion-behavior.test.js`, harness only (it sources the generated script from a temporary file and reads the generated zsh script instead of the raw templates; no assertion changed, none needed to: no case asserted a flag offered before the verb); `tools-ops-output.test.js`, whose "prints the script unchanged in text mode" case compared stdout with the raw `bash.template` and now compares it with `renderCompletion('bash')`, the script the command prints (forced by generation). `__tests__/unit/packages/quilltap/completion-template.test.js` reads the raw zsh template and passes unedited (the top-level plumbing it checks is in the template).
- zsh and fish completion were not driven interactively: zsh is checked with `zsh -n` and structurally; fish is not installed on the machine this was built on, so its script is untested beyond generation (the coverage test runs `fish --no-execute` where fish exists).

Found, not fixed: none.

### Phase 8 (S4.P8), 2026-12-09

Landed as §6 Phase 8 lists. `lib/cli/mcp-server.js` is `quilltap mcp --instance <name> [--allow-writes]` (or `--data-dir`): hand-written newline-delimited JSON-RPC 2.0 on stdio, no runtime dependency. The `mcp` entry (`catalogue/core.js`) is `read`, `instance: 'explicit-only'` (exit 2 without `-i`/`-d`) and `json: false`. At start the handler refuses `--allow-writes` under `--read-only`/`QUILLTAP_READONLY`, resolves the instance once, loads its key once without asking (`noInput` set on its sink even on a terminal; a passphrase-protected instance without `--passphrase` or `QUILLTAP_DB_PASSPHRASE` exits 2, `INPUT_REQUIRED`) and keeps it with the new `pinDbKey` (`db-helpers.js`), then serves until stdin closes. Methods, version negotiation, capabilities and `serverInfo` as §5.9 lists. Read-only it serves 48 tools; `--allow-writes` adds 12, for 60. A call's arguments become a command line (the entry's words, `--flag=value`, `--`, the positionals), which `parseLine` checks as it checks a typed one; the dispatcher's new `execute(parsed, sink, { emit, instance })` runs it with the globals pinned (instance, `json`, `quiet`, `noInput`, `readOnly` unless `--allow-writes`; `--port`, `--server-url`, `--full` and `--blobs` from the `mcp` line) and hands the envelope to `emit` instead of stdout. `run` calls the same `execute`. `output.claimForProtocol` (in `output.js`, so the chokepoint test still holds) gives the protocol the only write to stdout and sends any other write there to stderr. The SDK was already a root devDependency (S2.P3 moved the vendor SDKs to the root), at 1.32.2; nothing was added and `packages/quilltap/package.json` is unchanged.

Tests: `lib/__tests__/mcp-server.test.js` (framing through `serve` with split and joined chunks and a stray write diverted, `claimForProtocol`, every method and `-32600`/`-32601`/`-32602`/`-32700`, notifications unanswered, tool eligibility with and without `--allow-writes` asserted by class over the whole catalogue plus the exact tool lists, input and output schemas, a call's result shape and an error result both valid against the output schema, a throwing handler, the pinned globals and resolved instance, serial calls, `requireStdin`, untrusted arguments (unknown keys, wrong types, ranges, values that look like flags or command words, a positional gap), the second lock on the served class, the guard under `--allow-writes`, and the binary: only protocol lines on stdout, exit 0 when stdin closes, the start-up refusals, a passphrase instance). `__tests__/unit/packages/quilltap/mcp-conformance.integration.test.js` drives the binary with the SDK's `Client` and `StdioClientTransport` on `cli-chats-fixture.js` (the SDK's CommonJS build loads under the integration config unchanged): connect, list tools, `chats_grep` (twice), `characters_show`, `chats_show`, an error result, an unknown argument, an unknown tool, and `--allow-writes` with a guarded write's `WRITE_REQUIRED` and dry run; every `structuredContent` is checked by the SDK against the tool's `outputSchema` and again by the CLI's validator. Existing test edited: `guards.test.js` (one inventory row, `mcp: ['read', {}, false]`); `docs-write-base64.test.js` gains `--content` and `qtap://` cases (no existing assertion changed). `help-runs-nothing`, `catalogue-coverage`, `completion-coverage` and `output-schemas` cover `mcp` from the catalogue unedited.

Departures:

- **The rule for what is served (during the run, 2026-12-09): narrower than §5.9's 'every write-class command'; the owner may widen it.** Over MCP, a write changes the pinned instance's own data, through its stores, memories and characters, and nothing else. A tool never takes a host file or folder path (to read from or to write to), never changes the instance registry, themes or plugins, and never fetches from the internet. Applied with a catalogue field `mcp: false`, on an entry (it is not a tool) or on an argument or flag (it is not an input, in any mode), and two more never-served namespaces:
  - not served: `instances` (all of it; `status` reports the pinned instance), `plugins` (all of it), `themes validate` (it reads a host path) and every `themes` write including `registry keygen`/`sign`, `stores sync`, `stores export`, `characters export` (it always writes a host file, `<name>.qtap` by default, and has no form that returns the archive), `db backup` (each run copies every database) and `memories maintain` (its phases change and retire memories with no `--write` guard; on the command line it stays an unguarded write, as the owner decided on 2026-12-08);
  - served without an input: `chats export` without `--out` (a plain read returning the transcript, in both modes), `stores write` without its file argument (it takes the content as the new `--content <text>` flag, added to the CLI, since the command had no way to take inline content), `stores docker-mounts` without `--format` (its `json` value is an old spelling of `--json`, a global), `file-verify` without `--stall-ms`;
  - kept, after the check: `file-verify` (reads the instance's own data files; on macOS that makes the OS fetch evicted files from iCloud, which is the instance's own storage, not a fetch by the tool), `stores docker-mounts` (reports the instance's store folders, takes no path), `themes list`, `themes search` and `themes registry list` (read the instance's themes folder and registry cache; no network), the `stores` server verbs (`scan`, `reindex`, `embed`: the running server does the work, any embedding call is the server's);
  - the class flags `--write`/`--dry-run` are inputs only when the tool can write under the server's mode (so `chats_export` has none).
  `mcp-server.test.js` fails on any served input whose `complete` hint is `file` or `dir` (every host-path input in the catalogue has one; the test's list of unhinted ones is empty), on any served `instances`, `plugins` or theme-write entry, and on a served write tool missing from its hand-written list; and it sends a probe value (a `qtap://` address, an absolute path, `~/…`, `../…`) in every positional of every served tool with the `fs` doors watched.
  - Some tools ask the running Quilltap server to do work that may call the instance's embedding or LLM provider (semantic search, `stores embed` and `stores reindex`).
- **`qtap://` addresses in `stores` verbs** (found by the review, fixed for the CLI too): `expandQtapPositionals` expanded a `qtap://` argument in any position after the parser had counted the arguments. `expandAddresses` (`docs-commands.js`) now takes one only in a store's place, refuses one in a path's place or after the paths (`BAD_VALUE`), allows at most the verb's trailing words (`UNEXPECTED_ARGUMENT`), and a trailing local file asks the new `requireHostFileAccess` (`lib/cli/input.js`), which refuses under `quilltap mcp`; `readWriteSource` asks it too before it looks at the path. `stores write qtap://Notes/a.md draft.md` still works on the command line. `move`, `copy`, `link`, `mvdir`, `read` and the other expanding verbs have no slot past their addresses that the MCP schema leaves out (`mvdir`'s trailing word is a store path; `export`, whose second word is a host folder, never expanded and is not served).
- **Bounds:** `serve` reads stdin itself and never holds more than 8 MiB of one line (a longer line is answered `-32700` with a null id and dropped); at most 64 calls wait or run, one more is `-32000` (server busy). An old spelling on a tool's parsed line is refused by the second lock (`UNKNOWN_FLAG`).
- `hasLinkGroupColumn` (`docs-commands.js`) caches per database connection (a `WeakMap`) rather than once per process, since `quilltap mcp` opens many.
- **Inputs that raise past the served class are left out of `inputSchema`**: an argument or flag whose `raises` class is `destructive` (`--force` on `stores write`, `stores copy`), or `write` without `--allow-writes` (`memories validate --repair`). A call naming one, or any input marked `mcp: false`, is `UNKNOWN_FLAG`, as for any key the tool does not take. Behind that, `runCall`'s second lock refuses a parsed line carrying a flag or positional the listed input schema does not offer (`UNKNOWN_FLAG`) or reaching a class above the one served (`READ_ONLY`).
- **The guard under `--allow-writes`:** a guarded write needs `write: true`, as `--write` on a line; without it `confirmWrite` throws `WRITE_REQUIRED` with the preview in `error.details` (the sink is `--no-input`, so nothing is asked), and `dry-run: true` returns the preview. Nothing guarded becomes unguarded.
- **Input property names are the CLI's names** (`by-chat`, `dry-run`, `all-rows`), not camelCase, so a tool's inputs read as its `--help`. Values must have the schema's JSON type (no number for a string, no string for an integer); `null` is the same as absent; a positional given without an earlier optional one is `MISSING_ARGUMENT`.
- **Argument errors are tool error results, not `-32602`.** `-32602` is for the call itself (no `name`, an unknown tool, `arguments` not an object, a `tools/list` cursor); anything wrong inside `arguments` is an envelope with the CLI's code and `isError: true`, so the client sees the same code and hint as on a command line.
- **The output schema is `{ type: 'object', anyOf: [success, failure] }`**: the SDK client validates `structuredContent` against `outputSchema` on error results too, so the failure envelope must match. `data` is the entry's schema; `page` is optional on every tool.
- **Protocol details §5.9 left open:** `tools/list` and `tools/call` before `initialize` are `-32600` (`ping` is answered); a second `initialize` is `-32600`; a batch, a non-object, a wrong `jsonrpc` or an `id` that is not a string or number is `-32600` (with `id: null` where the id is unusable); a message without `method` that carries `result` or `error` (a response) and every notification, known or not, get no answer. `tools/list` sends every tool in one page. Tools carry a `title` (`quilltap <command>`). `readOnlyHint` is false for a read tool that takes an input raising it to a write (`chats_export` under `--allow-writes`).
- **"Once per run" for the server:** each call gets a fresh context, so `ctx.server()` finds the server and checks its identity on every call that needs it; a server started, stopped or replaced between calls is seen. The instance and its key stay as loaded at start.
- **stdin is the protocol's.** The new sink option `stdinReserved` and `lib/cli/input.js`'s `requireStdin` refuse, with `INPUT_REQUIRED`, a command that would read its content from stdin (`stores write` with neither a file nor `--content`).
- `logs` is not served: its entry is `stream: true` whatever its flags. `db sql` is not served: it is `destructive` with `dynamicEffect`.
- Each call is one note on stderr (`mcp: chats_grep ok (2 ms)`), silenced by `-q`, with a start-up note naming the instance, the mode and the tool count.

Live on V4test, read-only (`quilltap mcp --instance V4test` with JSON-RPC lines piped in): `initialize`, `tools/list` (54 at the time; 48 after the narrowing), `status`, `chats_ls --limit 2`, `chats_grep --by-chat`, `characters_ls`, `stores_list` and `memories_status` answered with envelopes naming V4test; `stores_mkdir` was `-32602` (not a tool read-only); the process exited 0 when stdin closed. Not done: registering it in a local MCP client (§7's by-hand line), which this row was told not to do.

`openWorldHint` is `false` on every tool, as §5.9 says, and after the narrowing it is true of every served tool: none fetches from the internet.

Found, not fixed: none.

### Phase 9 (S4.P9), 2026-12-10

Landed as §6 Phase 9 lists, tests first. Private findings: see `.claude/plans/`.

- **`--passphrase-file <path>`** is a global flag (`GLOBAL_FLAGS`, `complete: 'file'`). The dispatcher's `run` turns the passphrase flags into the one `globals.passphrase` (`resolvePassphraseFlags`, after help and the version, before `execute`), so the instance resolver, `instances add`, `instances restore-key` and `quilltap mcp` read it unchanged and no command reads the file. The passphrase is the file's content less one trailing `\n` or `\r\n`; an unreadable file or one that is empty after that is `BAD_VALUE`, both flags `FLAG_CONFLICT` (exit 2). It takes `--passphrase`'s place in the order: the flag, then a passphrase stored in the registry, then `QUILLTAP_DB_PASSPHRASE`, then the prompt (this is the order the code had; the flag is first either way).
- **`--passphrase <pass>`** is still parsed, now `hidden: true`, and each line that uses it gets one `PASSPHRASE_ON_COMMAND_LINE` warning (stderr in text mode, `warnings` under `--json`, silent under `--quiet`) that never holds the value. Hidden global flags are left out of the top help, `commands --json`'s `globalFlags`, bash's `_quilltap_global_opts` and fish's `complete` lines; zsh writes a hidden global as `'!--passphrase:…'`, recognised and not offered. The hints that named `--passphrase` name `--passphrase-file`. Because the warning is raised in `run`, `quilltap mcp` warns once at start and its tool calls (which go through `execute` with the pinned globals) do not.
- **The download:** `downloadFile` parses each address and refuses any scheme but `https:` before requesting it (`QUILLTAP_DOWNLOAD_NOT_HTTPS`, the host and not the path or query in the message); a redirect is resolved against the current address and checked the same way; `ensureStandalone` treats the refusal as one that a retry cannot cure. The `http` module is no longer required.
- **The probe environment:** `CHILD_ENV_WITHHELD_KEYS` moved to `lib/process/withheld-env.ts` (pure) with `withoutWithheldEnv(env)`; `child-env.ts` re-exports the list and builds `childProcessEnv` with it; the core exports both. `assessLock` hands `pidLooksLikeNode` `withoutWithheldEnv(process.env)`. The CLI's other children: the browser opener (`start -o`, `exec`) and `npm rebuild` (`native-modules.js`, `execSync`) get the same trimmed environment, a one-line change each; the server fork keeps the whole environment.

Tests: `passphrase-file.test.js` (parsing; the content rule, by `doctor`'s key check on a key file with a passphrase; unreadable, folder, empty, newline-only and both-flags exits; precedence over `QUILLTAP_DB_PASSPHRASE`; the warning and that it holds no value; the help, the verb help's global line, `commands --json`, the prompt's hint, `doctor`'s hint), `download-https-only.test.js` (`https.get` stubbed, `http.get` throws: `https` → `https` and a relative redirect followed; `https` → `http` refused with the host named, the query left out and no file; `http`, `ftp` and `file` first URLs refused unrequested; `ensureStandalone` makes one request and leaves an empty cache), `child-process-env.test.js` (the core's list and `withoutWithheldEnv`; with both variables set, the probe's environment has neither and keeps `PATH`; every `child_process` call in the CLI's code passes the trimmed environment except the server fork). Existing tests edited: `download-stall.test.js` (its base address is `https://release.test`, which its `https` stand-in already routed to the local server), `completion-coverage.test.js` (hidden global flags are not offered), `guards.integration.test.js` and `output-review-fixes.integration.test.js` (the hint regexes); additions to `guards.integration.test.js` (`instances add --passphrase-file`) and `mcp-server.test.js` (`mcp` starts with `--passphrase-file`; `--passphrase` warns without the value).

Departures:

- `help/ariel.md` is not a `cli-*` page but told terminal users to pass `--passphrase`; it names `--passphrase-file` now.
- `packages/quilltap/lib/theme-engine.generated.js` is rebuilt too: the CLI's theme engine reaches `child-env.ts` through `lib/themes/bundle-archive.ts`, so it now carries `withheld-env.ts`.
- The `instances add` conflict message reads "Specify either a passphrase (--passphrase-file) or --no-passphrase, not both."
- An unreadable `--passphrase-file` is refused for every command, those that address no instance (`themes create`) and those that need no key (`logs`) included, as any other bad value on the line is; a readable one is ignored there, as `--passphrase` is.

Found, not fixed: `quilltap start` accepts both passphrase flags and does nothing with them: the server it forks does not read `QUILLTAP_DB_PASSPHRASE` or any passphrase from its launcher (it is unlocked from its own page), as before this phase. #535 (`themes` refusing the global `--passphrase` and `--port`) no longer reproduces: since Phase 2 the parser takes global flags under `themes` as under every command; `quilltap --passphrase x themes list`, `-p 4000 themes list` and `--passphrase-file <path> themes list` all exit 0 (the first with the new warning).

### Phase 10 (S4.P10), 2026-12-11

Fixes #564. `optimizeTargets` (`packages/quilltap/lib/db-commands.js`) now throws `CliError('ERROR', 'N of M databases could not be optimized', { details: { results } })` when any target failed, as `cmdBackup` does; the text-mode lines and the summary are printed first, the other targets are still optimized, and `cmdOptimize`'s `finally` releases the lock on the failure path. A failed target is one that could not be opened or whose `VACUUM`, `ANALYZE` or `PRAGMA optimize` threw. Its entry holds `ok: false`, `step` (`open` or the step's name) and `error`; a step failure also keeps `sizeBefore`, `sizeAfter` and `steps`. Clean entries gain no field, so a clean run and `--dry-run` are as before. Departure from the issue's wording: a failed open used to be reported as `skipped: true, reason`, which is now `skipped: false, ok: false, step: 'open', error`; only a database file the instance never had stays a skip.

Tests: `db-optimize-failure.integration.test.js` (an unreadable database file and a `VACUUM` blocked by a writer: exit 1 with and without `--json`, report in `error.details`, the others optimized, a missing database still a skip, no lock file left behind). They failed on `HEAD` with exit 0.
