---
url: /settings?group=context-memory
---

# Memories from the Command Line

> **[Open this page in Quilltap](/settings?group=context-memory)**

`quilltap memories` lets you survey, search and check the Commonplace Book, which is each character's long-term memory. Every memory is a short note a character has kept about you, about other characters or about the story, such as "Charles prefers concrete examples". After months of use a character may hold thousands of them. This tool answers questions like "what does this character remember about me?", finds the notes that mention a word or idea, and checks that the memory system is healthy.

Most of it only reads. It never changes memories itself. The few verbs that do change something (`maintain`, `validate --repair` and `keystone`) ask the running Quilltap server to do the work.

## What you need to know first

- **Holder and subject.** The holder of a memory is the character who remembers it. The subject is who or what it is about (you, another character, or the holder).
- **Importance and reinforced importance.** Each memory has an importance score, and a reinforced importance score that also takes into account how often the memory has been reinforced. Recall ranks by the reinforced score, so it is the default sort here.
- **Hot and cold.** Active memories are "hot". Archived ones are "cold". Cold ones are still searchable here.
- **The server.** The reading verbs open the main database directly and work whether or not Quilltap is running. Verbs that need the model or the server's embedding provider (`grep --semantic`, `maintain`, `validate --repair`, `keystone --write`) need Quilltap to be running.
- **`-i` picks the instance.** As in every other `quilltap` command, `-i <name>` is the short form of `--instance <name>`. To ignore case in `grep`, use `-I` (a capital I) or `--ignore-case`.

The verbs:

```text
quilltap memories ls       [filters] [--sort <field>] [-r] [--limit N]
quilltap memories find     [filters] [--in summary|content|both] <pattern>
quilltap memories grep     [filters] [-I] [-l] [--max N] [--context N] <pattern>
quilltap memories show     <id|prefix> [--depth N] [--no-related]
quilltap memories tree     <id|prefix> [--depth N] [--max-nodes N]
quilltap memories status   [--character <name|id>]
quilltap memories validate [--character <name|id>] [--list] [--repair [--write]]
quilltap memories keystone <id|prefix> [--off] [--write]
quilltap memories maintain --character <name|id|all> [options]
```

Every verb accepts `--json` (see [Using the Command Line in Scripts](cli-scripting.md)). Run `quilltap memories --help` for the list of verbs, and `quilltap memories <verb> --help` (or `quilltap help memories <verb>`) for one verb's options and examples.

A verb's options go after the verb: `quilltap memories ls --character Lorian`, not `quilltap memories --character Lorian ls`. Each verb takes only the arguments and options its help lists. An extra word, such as `quilltap memories ls notes`, an option the verb does not take, or an option placed before the verb stops the command with an error and exit status 2, so a mistyped command does not quietly run against the wrong thing.

## Filters

These filters work with `ls`, `find`, `grep` and, where they make sense, `status`.

| Flag | Meaning |
| --- | --- |
| `--character <name\|id\|all>` | The holder. The default is `all`. |
| `--about <name\|id\|self\|none>` | The subject. `self` means memories about the holder. `none` means older memories with no subject recorded. |
| `--source AUTO\|MANUAL\|CONSOLIDATED` | Written automatically, written by hand, or a digest made by memory maintenance. |
| `--tier hot\|cold` | Active or archived only. Without it you get both. Archived rows are starred in the `src` column. |
| `--keystone` | Keystones only (see the keystone section below). A keystone's summary starts with `◆`. |
| `--chat <id\|title\|none>` | The chat the memory came from. `none` means written by hand. |
| `--project <id\|name>` | Memories from one project. |
| `--since <time>`, `--until <time>` | Limits on when the memory was created. Use an ISO date or date and time (such as `2026-03-01` or `2026-03-01T18:00`), `now`, `today`, `yesterday`, or a span back from now: a number followed by `m` (minutes), `h` (hours), `d` (days) or `w` (weeks), such as `7d`. A date alone means midnight UTC at the start of that day. Anything else stops the command with a message and exit status 2. |
| `--min-importance <n>` | Minimum raw importance. |
| `--min-reinforced <n>` | Minimum reinforced importance. |
| `--has-embedding`, `--no-embedding` | Only memories that do, or do not, have an embedding (a numeric fingerprint of the meaning, used for search by meaning). |

Names are not case-sensitive, accept a character's aliases, and match on part of a name. If a name matches more than one character, the tool lists the candidates and exits with status 4. A name that matches no character exits with status 3.

## Listing and sorting: ls

`quilltap memories ls` prints one row per memory, with these columns: holder (only when looking at all characters), importance, reinforced count, source, subject, chat, number of related links, whether an embedding exists, and the summary.

```text
quilltap memories ls --character Lorian --sort created --limit 10
```

`--sort` takes one of:

- `reinforced`: reinforced importance, highest first. This is the default, and it is the order recall uses.
- `importance`: raw importance, highest first.
- `created`: newest first.
- `accessed`: most recently recalled first, falling back to the created date.
- `reinforcement-count`: most often reinforced first.
- `links`: most related links first.

`-r` or `--reverse` flips the order. `--limit N` caps the rows (default 50). Chat titles are cut to 32 characters, unless you add `--full-titles`. The `imp` column shows the value you sorted by.

## Searching: find and grep

**find** matches your text against the memory summaries. `--in content` matches the full text instead, and `--in both` matches either. Results are ordered with summary matches first, then by reinforced importance, unless you give `--sort`.

```text
quilltap memories find "concrete examples"
quilltap memories find --in both --character Lorian "rigor"
```

**grep** searches the full text of every memory in scope and prints the matching lines. It is case-sensitive unless you add `-I` or `--ignore-case`.

```text
quilltap memories grep -I "concrete examples"
quilltap memories grep --max 3 --context 1 "rigor"
quilltap memories grep -l "five-point"
```

`--max N` limits the matches shown for each memory, `--context N` adds N lines before and after each match, and `-l` (or `--paths-only`) prints only the ids of matching memories, one per line, so you can pass them to `quilltap memories show`.

### Searching by meaning

Add `--semantic` to `grep` when you remember the idea but not the words:

```text
quilltap memories grep --semantic --character Lorian --top 5 "the argument about theology"
```

The server turns your query into an embedding and returns the closest memories. You must name one character with `--character`. `all` is refused, because the search covers one holder at a time. `--top N` is the number of results (default 20). `--threshold 0..1` is the lowest similarity to show (default 0.5). `--source` and `--min-importance` also apply. If the embedding model has changed since the memories were embedded, the server's error about mismatched sizes is shown as is. Switch back to the embedding profile the memories were made with, or re-embed them.

## Looking at one memory: show and tree

`quilltap memories show <id>` prints one memory in full: holder, subject, source, tier, whether it is a keystone, both importance scores, the dates, the source chat (or "(manual entry)"), keywords, summary, full text and its related memories. The id can be the whole id or the first eight or more characters. If a prefix matches several memories, the tool lists them and exits with status 4. An id that matches nothing exits with status 3.

- `--depth N` follows related memories N steps out (default 1, at most 4).
- `--no-related`, or `--depth 0`, leaves out the related memories.

When a memory is written, it is linked to similar existing memories. These links go both ways, so they form a web, and `quilltap memories tree <id>` draws that web from the memory you name:

```text
abc12345  (imp 0.85)  "Charles prefers concrete examples over abstractions..."
├─ abc23456  (imp 0.72)  "Charles values rigor over speed"
│  └─ def34567  (imp 0.66)  "Charles pushes back on weak arguments"
└─ abc34567  (imp 0.68)  "Charles' writing style: precise, structured"
   ↺ abc23456  (already shown)
```

A `↺` marks a memory already drawn above. A `✗` marks a link to a memory that no longer exists. `--depth N` sets how far to go (default 2, at most 4). `--max-nodes N` sets the most entries drawn (default 100, at most 1000). A footer states how many were visited.

## The tags inside a memory's keywords

Newly extracted memories have three tags added to their keywords, which you will see in `show` output and in the Commonplace Book settings:

- **A time tag:** `past` (true once, no longer), `moment` (true only at that instant in the scene), `present` (true now and expected to stay so) or `future` (an intention not yet acted on).
- **A scope tag:** `scope: narrow` (true only inside the project or story it came from) or `scope: wide` (true in any project).
- **A context tag:** one of `philosophy`, `relationships`, `history`, `banter`, `mannerisms`, `trivia` or `information`.

Recall uses these tags to decide what to bring forward. If the extractor does not give a clean value, the defaults are `present`, `scope: wide` and `information`. Memories written before these tags existed may not have them until the chat is regenerated.

You may also see `from a stretch`. Quilltap adds it to a memory of another character that it drew from a longer stretch of the chat rather than from one turn. It tells Quilltap to keep the memory when you edit, regenerate or re-attribute the message it is attached to (see [Message Actions](chat-message-actions.md)). In the same way, `automatic episode` marks an episode Quilltap wrote from a stretch of the chat (see [Memories With Dates and Places](episodic-memory.md)). You cannot remove or add these two markers: the memory editor does not show them, and changing a memory's keywords there, with a character's `edit_memory` tool or with [Search & Replace](search-and-replace.md) leaves them as they were.

## Checking memory health: status and validate

`quilltap memories status` without `--character` prints one row per character: the totals, the automatic and manual counts, active and archived counts, digests, memories without embeddings, broken links and the last maintenance job. Name a character (`--character <name>`) for the full report, a block with total counts, the automatic/manual split, the active/archived/digest split, how many memories are about the holder and how many about others, how many have embeddings, statistics about the links (how many memories have links, how many are isolated, the average and largest number of links), a maintenance section and the five highest-ranked memories. With `--json`, the output matches what you asked for: one summary row per character without `--character`, or the full report for the character you named.

The maintenance section shows when each maintenance step last ran and whether the last demotion made a difference. The server keeps that record, so `status` asks it, and waits only briefly for an answer. It also shows the three most recent maintenance jobs from the database, whether or not the server answers. `--port <n>` says which server to ask. Without a running server, `status` prints a `NO_SERVER` warning and reports the rest.

`quilltap memories validate` checks whether any memory points at another that no longer exists:

- related-memory links to a memory that is gone,
- digests that list source notes that are gone,
- notes that say they were folded into a digest that is gone,
- memories with no embedding (this one is a warning only).

It exits with status 0 if no broken link remains and 8 if one does. With `--json`, the report is then in `error.details`. `--list` prints the offending memories. Broken links should not occur in normal use. If you see them, repair them as follows.

### Repairing: validate --repair

```text
quilltap memories validate --repair --dry-run  # preview only
quilltap memories validate --repair --write    # do it
```

The repair runs inside the running server. Without `--write` the server rehearses it and the tool shows what it would do, changing nothing. In a terminal it then asks `Apply? [y/N]`; type `y` to go ahead. In a script (when standard input is not a terminal, or with `--json` or `--no-input`) it does not ask: it exits with status 2 (`WRITE_REQUIRED`), the rehearsal in the error's details. With `--dry-run` it shows the rehearsal and exits with status 0. When the rehearsal finds nothing to repair, nothing is asked. With `--write` it removes the broken links and queues embedding jobs for memories that lack one, up to 2,000 per run, so a very large backlog may need a second run. It needs a default embedding profile for the embedding part. Without one, the broken links are still cleaned up and the tool says why no embedding jobs were queued.

## Keystones

A keystone is a memory marked as a standing fact. A character always recalls it in full whenever its subject is present, is the character themselves or is in the character's inner circle, and maintenance never folds, summarizes or archives it. See the Memory Recall Relevance page for details.

```text
quilltap memories keystone abc12345 --dry-run       # preview
quilltap memories keystone abc12345 --write         # mark it
quilltap memories keystone abc12345 --off --write   # unmark it
```

Without `--write` (or `-y`, `--yes`) the tool says what would change and changes nothing: in a terminal it asks `Apply? [y/N]`, and in a script it exits with status 2 (`WRITE_REQUIRED`). `--dry-run` shows the same and exits with status 0. A memory that is already in the state you asked for is left alone, and the command exits with status 0.

The server makes the change through the same path the Commonplace Book editor uses. A holder can have at most five keystones for any one subject, and an archived memory cannot be made a keystone.

## Running maintenance by hand: maintain

Memory maintenance tidies a character's memories in rounds. Each round has five steps, always in this order:

| Step | What it does |
| --- | --- |
| `fold-near-duplicates` | Merges memories that say nearly the same thing into one. |
| `consolidate` | Replaces clusters of related notes with a denser digest, and archives the originals. This calls a language model. |
| `demote` | Archives the least-protected active memories when a character has more than the cap. |
| `retire` | Removes archived, replaced memories older than the retention period, if one is set. |
| `mirror` | Updates the character's Commonplace files to match. |

`quilltap memories maintain` runs some or all of them yourself, the same as the maintenance buttons under **Settings**, **Context & Memory**, **Maintenance**. See the Memory Maintenance page for what each step does and how the settings work.

```text
quilltap memories maintain --character Lorian --dry-run
quilltap memories maintain --character Lorian --phases consolidate --max 20
quilltap memories maintain --character all --phases demote,retire --dry-run
quilltap memories maintain --character all
```

- `--character` is required. Give a character's name or id, or `all` for every character you own.
- `--phases a,b` picks steps by name, separated by commas. An unknown name is refused before anything runs. Asking for `consolidate` also runs `mirror`.
- `--dry-run` writes nothing. It prints, for each step, whether it would run or be skipped and why, and then the details: the near-duplicate groups it would fold, the clusters it would consolidate with the digest it would write, the demotion numbers, how many it would retire and which Commonplace files would change. A dry run over `all` prints one line per character and cannot include `consolidate`, because that would call the model for every character.
- Without `--dry-run`, the server queues one maintenance job per character and prints the job ids. Follow progress with `quilltap memories status` or `quilltap logs`. Running by hand ignores the master on/off switches in Settings, because you asked for it. A real consolidation calls your model and may cost money.

Three options adjust one run without changing your settings:

| Flag | Purpose |
| --- | --- |
| `--max N` | The most clusters to consolidate (1 to 1000). A dry run defaults to 10 and allows at most 40. |
| `--threshold 0..1` | How similar notes must be to join a cluster. Applies only to embedding profiles that use a neural model, in both dry and real runs. |
| `--cap N` | The number of active memories to keep before demotion starts (100 to 100000). |

## Which server does it talk to?

`grep --semantic`, `status`, `maintain`, `validate --repair` and `keystone --write` call the running server. The server is chosen in this order: the `--server-url` flag (or the `QUILLTAP_URL` environment variable); the `--port` flag; the port the instance's server recorded in its lock. No port is guessed, and the tool checks that the server holds the instance. See [Checking an Instance from the Command Line](cli-status.md).

## Options for every verb

These can go anywhere on the line, before or after the verb:

| Flag | Purpose |
| --- | --- |
| `-i, --instance <name>` | Use an instance from your registry. |
| `-d, --data-dir <path>` | Use a specific instance folder. |
| `--passphrase-file <path>` | A file that holds the instance passphrase, if it has one. You can set `QUILLTAP_DB_PASSPHRASE` instead. |
| `-p, --port <n>` | Port of the running server, for verbs that call it. |
| `-h, --help` | Show the help text. |

Every verb also takes `--json` (machine-readable output), after the verb. `ls`, `find` and `grep` also take `--limit N` (the most rows to show, default 50), `--offset N` (skip that many rows first, to see the next page), `--all` (no limit) and `--full-titles` (do not shorten chat titles). When more rows exist than were shown, a line on standard error says so and gives the `--offset` for the next page.

## If something goes wrong

**"No Quilltap server is running" or "nothing answered" from `maintain`, `keystone --write`, `validate --repair` or `grep --semantic`.** Start Quilltap for that instance (`quilltap start --instance <name>`, or the desktop app). Name the instance with `--instance` so the port can be read from its lock, or pass `--port`. `quilltap status --instance <name>` shows what the tool finds.

**`--write and --dry-run apply to memories validate only with --repair`.** On `validate`, `--write` and `--dry-run` need `--repair`. `--repair` is accepted only by `validate`. On the verbs that only read (`ls`, `find`, `grep`, `show`, `tree`, `status`), `--write` is an unknown option.

**"Nothing was changed; add --write to apply" and exit status 2.** You ran `keystone` or `validate --repair` without `--write`. The preview above the error shows what would happen. Run the command again with `--write` to do it.

**"... belongs to "quilltap memories ls"; put it after the command".** A verb's option was typed before the verb. Move it after the verb.

**"Unknown flag ... for quilltap memories ...".** That verb does not take the option. The message suggests the one you probably meant.

**A character name is ambiguous.** The tool lists the matches and exits with status 4. Use the id.

**Nothing is listed for a character.** Check the filters. `--tier`, `--source` and `--since` all narrow the list. Also check that you are on the right instance.

**"--since ... is not a time I can read".** The value is not one of the accepted forms. Use a date such as `2026-03-01`, a word such as `yesterday`, or a span such as `7d`.

**"unexpected argument".** The verb was given a word it does not take. If the word was an instance name, put `-i` or `--instance` in front of it.

**`validate` reports broken links.** Run `validate --list` to see them, then `validate --repair --write`.

**Semantic search returns nothing.** Lower `--threshold`, and use `status` to check that memories have embeddings (`--has-embedding`).

**A consolidation seems slow.** It calls a model for each cluster. Use `--max` to limit the work.

The older `quilltap db memories --character <name>` command still works. It sorts by newest first, and it also accepts `--tier hot|cold`.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=context-memory")`

## Related Pages

- [Using the Command Line in Scripts](cli-scripting.md) — JSON output, exit statuses and long lists
- [Memory Maintenance](memory-maintenance.md) — what each maintenance step does and its settings
- [Memory Recall Relevance](memory-recall-relevance.md) — how memories are chosen for a turn, and keystones
- [Document Stores from the Command Line](cli-docs.md) — the same kind of tool for document stores
- [Database Protection](database-protection.md) — the instance passphrase and the key file
