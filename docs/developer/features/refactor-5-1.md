# Refactor 5.1: the backend, from the base up

**Status:** In progress; [the runbook](refactor-5-1-runbook.md) is the record of what has landed. Proposed 2026-12-28, written against `HEAD` = abc30168f (5.1.0-dev.0). This page is the inventory, the decisions, the order, the bug list, and what was examined and left alone. The queue and the ledger of what has landed are in [the runbook](refactor-5-1-runbook.md). It follows the shape of the [4.17 set](https://github.com/foundry-9/quilltap-server/blob/5a6663288c57574b22462272bf5c11d7f1ca2a5b/docs/developer/features/complete/refactor-4-17.md).

The brief: a second, deeper refactor of the API and repository layers, and of the whole backend. Many bugs have been found and fixed since 5.0.0, most of them one site at a time. This refactor is to get at the basis of those bugs, change it, and leave a foundation that the next large set of features can stand on.

## How it was done

1. **33 read-only audit lanes** on 2026-12-28, each over one area of the backend: repositories, jobs, the API, chats, document stores, tools, transfer, start-up, the CLI, tests and more.
2. **A second reader for every lane**, told to refute its bug candidates. Of 433 candidates returned, 406 were confirmed, 16 were refuted and 11 could not be proven.
3. **One ledger.** Reports of the same defect were merged. The ledger holds 304 distinct bugs: 36 high, 155 medium and 113 low.
4. **Twenty-five decisions from the owner**, listed [below](#decisions). Every other choice is in the spec that makes it, in its §8, with the phase it must be overruled before.
5. **A cross-check of the seventeen specs** against each other. Overlaps, missing needs and contradictions were settled, and the specs were edited to match.

**All of the bugs were found by reading.** So each one gets a failing test before its fix. If that test passes on `HEAD`, the item is struck and the spec says so. When the test proves the bug, an issue is filed, and the row that fixes it closes it. An item marked private is never filed. Until then a bug is known by its ledger id, `L001` to `L304`.

## What the review found

Most of the 304 bugs come from ten properties of the base. The counts are from §1 of the spec named, which says how each was made.

- **A read answers "empty" when it fails.** About 248 of 317 repository reads do it, and 2,176 calls from outside the layer reach one. Callers then delete, reset or report success on that answer. A row that no longer fits its schema is taken for a deleted one, with no fault at all. (S1)
- **An update writes every column, and has no conditional or atomic form.** The base `_update` reads the row, lays the patch over it and writes it all back; the same body exists four times. A value inside a JSON column, or a record on a shelf, can only be replaced whole. Whatever another writer did in between is undone. (S2)
- **Ordinary repository code cannot join a transaction.** The driver is synchronous and the repositories are `async`, so two places hold a transaction open by hand across `await`s, and another job's writes can land inside. Most other work of several statements has no transaction. 36 of the 44 generated table definitions differ from the real tables. (S3)
- **Tool code runs in the job child against buffered writes.** A room's turn reads, writes and reads again, in code written for the server. Each pair of tools needs one simulation in the child and one set of rules in the parent. The dispatcher has grown from 1,284 to 2,669 lines since 5.0.0, and 24 filed issues have this one cause. (S4)
- **Rules are kept in route handlers and at callers, not at a door.** 157 repository writes are made directly in 62 files under `server/routes`, and 279 places read a request body for themselves. Nothing parses with the contract that describes those bodies. A tool, a job or an import that does the same act gets the part its author remembered. (S5, S7, S10)
- **Derived copies are refreshed by whoever remembers.** Quilltap keeps more than twenty kinds of copy. Seven places queue a render after a line changes, five withdraw the running summary, and none withdraws the stored compression. No stored copy says which version of its source it was made from. (S6)
- **There are two kinds of store, and a path is a plain string.** The kind is compared on 118 lines in 60 files, and "what is at this path" is asked fourteen ways. 625 parameters or fields hold a path as `string`, whatever form it is in. The index states almost none of its rules: 13 tables, one foreign key. (S8, S9)
- **Deletes and replaces are written by hand.** Nothing says what hangs off a character, a project or a tag, so each delete is a list, and each list is short of something. 42 functions make several writes and delete or clear among them. Several replaces remove the old thing before the new one exists. (S11, S14)
- **How a model's answer ended is not part of its type.** A cut-off, refused or broken answer is a string that looks whole. Eleven stream loops copy the fields they want by hand, and 36 lines cast model JSON to a type without checking it. Five tool loops each hold part of the rules. (S12)
- **Whole rows are read on one thread.** A read blocks the server, and awaiting it does not help. 98 calls load a whole transcript, and about 42 of them need less. 38 calls load every chat. (S13)

The same habits show at the edges. Start-up knows that a step failed and forgets it (S15). The CLI predicts what the server would do and is sometimes wrong (S16). Some gates cannot see the code they check, and 489 test files replace the repositories by hand with mocks that can fail in ways the real ones cannot (S17).

## How to run a spec

To run the set, use [`/refactor-5-1`](../../../.claude/commands/refactor-5-1.md), which follows [the runbook](refactor-5-1-runbook.md): one queue of all 463 phases. Five things hold for every spec:

1. **Line numbers drift.** Find each site by file and symbol.
2. **A traced item gets a failing test first.** If the test passes on `HEAD`, the item is struck.
3. **No spec has an open question.** §8 lists the decisions that bind it and the choices it made itself. Read §8 before starting.
4. **Each phase is one reviewable change** that leaves the tree green and releasable. Its entry in §6 says when it stops for the owner.
5. **What landed goes in the spec's §9**, with each departure from the plan and each item struck.

## The specs

"Bugs" is the number of ledger items the spec's own phases close.

| # | Spec | What it removes or settles | Phases | Risk | Bugs |
|---|---|---|---|---|---|
| S1 | [Reads and writes that report failure](refactor-5-1-strict-reads.md) | A repository or settings read that fails throws. A listing opts out at the call and says why. A damaged row is its own error, and a write never hides its own failure. The `…OrThrow` twins and the default fallback go. | 28 | Medium; high in P11, P13 and P25, which every edit, job and turn passes through | 32 |
| S2 | [Writes that change only what they mean to](refactor-5-1-atomic-writes.md) | An update writes the columns it was given. Adds `mutate`, `updateIf` and changes by key for lists and maps. State, fact sheets, clothes, rosters and settings each get one door. Saving one item writes one file. | 23 | Medium; high in P4 (every save) and P15 (which files on a shelf are written) | 20 |
| S3 | [The database layer: one transaction door](refactor-5-1-database-layer.md) | One unit of work that ordinary repository writes can join. One registry of tables in place of two definitions, no tables made at run time, and a filter language that refuses what it cannot answer, then goes. | 23 | Medium; high in P17 and P18, the import and the job applier as one unit | 2 |
| S4 | [Jobs: where they run and how they commit](refactor-5-1-jobs.md) | Room turns, history sweeps and item pictures run in the server. The job child stops writing documents and memories, and its overlays and replay rules go. Each job type has one definition. A job's completion, its writes and the jobs it queues commit together. | 27 | Medium; high in P10, P17 and P23: the commit, room turns and memories | 27 |
| S5 | [The API layer: thin routes over shared operations](refactor-5-1-api-layer.md) | The wrapper parses every body from the contract, and one place turns errors into answers. A save says what it was made from. A create can be repeated safely. Rules leave the route handlers. | 35 | Low to medium; high in P23, the character editor | 13 |
| S6 | [Derived copies follow every writer](refactor-5-1-change-events.md) | Every repository names its realtime topic. A change is one typed event, sent after the commit, and every derived copy hangs on it. Stored copies carry a stamp that says what they were made from. | 25 | Medium; high in P18, where folds, edits and withdrawals share a lock | 18 |
| S7 | [Chat doors: lines, seats, turns and the chat row](refactor-5-1-chat-doors.md) | One owner each for a stored line, a seat, whose turn it is, and the chat row. One replay door for transcripts and one post door for the Staff. | 32 | Medium; high in P11 (every restore and import) and P24 (turn order) | 44 |
| S8 | [Document stores: one interface, one path type](refactor-5-1-store-volume.md) | A store path has a type. "What is at this path" is asked in one place. Database and folder stores stand behind one interface with required preconditions. The store-kind `if` leaves the rest of the code. | 32 | Medium; high in P12, P20, P24 and P26, which write people's files | 15 |
| S9 | [Document stores: the index and its schema](refactor-5-1-store-index.md) | One lease on a store for all work done on it, and one writer for the index. A link records why it is closed. The mount-index database gets real keys, and open documents know their file by id. | 23 | Medium to high: six migrations; high in P13, P14 and P17 | 13 |
| S10 | [Document acts shared by tools and routes](refactor-5-1-document-acts.md) | One function for each document verb, used by the `doc_*` tools and by Document Mode. One enumerator for listing and searching. "Missing" is a statement that was checked. | 25 | Medium; high in P11 (what a character may see) and P17 (write and edit) | 12 |
| S11 | [Ownership, cascades and replaces](refactor-5-1-ownership-and-deletes.md) | Every reference says what happens when its target is deleted, and one function deletes an owner. A replace builds the new thing first. A failed replace restore puts the old data back. | 25 | Medium to high: eight high-risk phases, because the subject is deleting | 21 |
| S12 | [How a reply ended, and one tool loop](refactor-5-1-replies-and-tool-loops.md) | Every model answer says how it ended, and model JSON is read against a schema. Five tool loops become one, and every tool has one contract. Model calls can be cancelled. Room limits no longer depend on the optional log. | 37 | Low to medium; high in P29, the Salon's native tool loop | 32 |
| S13 | [Reads at scale on one thread](refactor-5-1-reads-at-scale.md) | Reads name the columns they need. The transcript and the chat list get narrow readers. Long loops give the event loop a turn, and the log says when something held it. | 28 | Low to medium | 14 |
| S14 | [Data that travels: backup, restore, import, export](refactor-5-1-transfer.md) | A backup or export that could not read something says so or fails. What a row must satisfy on arrival is written once for each kind, for import and restore alike. | 27 | Medium; high in P22, chats on arrival | 18 |
| S15 | [Start-up, instance state and plugins](refactor-5-1-startup-and-state.md) | Start-up keeps and shows what did not work. A restore and a wipe run the same repairs as start-up. A key file or plugin folder that cannot be read is not taken for an empty one. The theme files get one reader and one writer. | 18 | Low to medium; high in P12, the key file | 10 |
| S16 | [The CLI asks the server](refactor-5-1-cli.md) | The CLI stops predicting the server. Previews and maintenance are the server's own answers, and the CLI's writers get one door that checks the lock and the version. | 20 | Low to medium | 9 |
| S17 | [Gates and tests for the new foundation](refactor-5-1-gates-and-tests.md) | The gates see what they claim to see. Tests get one honest stand-in for the repositories. The layering baseline goes to nothing, and each rule names the gate that holds it. | 35 | Low to medium; high in P30, how characters are loaded | 4 |

Private findings: see `.claude/plans/`.

## Decisions

Asked of the owner on 2026-12-28. They bind every spec.

| # | Date | Question | Decision | Specs |
|---|---|---|---|---|
| D1 | 2026-12-28 | Who commits, and where? | On `main`, with a standing go-ahead: each finished row is committed when it passes its gate. The run stops for migrations, high-risk diffs and anything outward-facing. | all |
| D2 | 2026-12-28 | What is in scope? | `lib/` and `server/`, the schema and migrations (each migration stops for a go-ahead), API behaviour with its callers in `web/`, the CLI package, and the plugins and SDK. | all |
| D3 | 2026-12-28 | How are bugs recorded? | An issue for each, filed without asking each time, and closed with `Fixes #N`. Security findings stay private. | all |
| D4 | 2026-12-28 | How deep does it go? | Change the defaults, not only the sites. | all |
| D5 | 2026-12-28 | Where does an autonomous room's turn run? | In the server process. A queue row still schedules it. Room turns have a limit of their own, two at once to start. The event-loop delay is measured on the scratch instance before the job child's overlays are deleted. | S4, S7, S11, S12, S17 |
| D6 | 2026-12-28 | What does a failed read do? | It throws, everywhere. A listing may opt out at the call, with a reason, behind a gate. A damaged row is its own error. A write never swallows its own failure. | S1, and every spec that reads |
| D7 | 2026-12-28 | What happens to a stale save? | Free text and whole JSON values carry the value they were made from, and get a 409 with the current value if it has changed. Keyed records send the keys that changed, and merge. The Angular editors are updated. | S2, S5 |
| D8 | 2026-12-28 | What happens to a cut-off answer? | A background task fails and retries, unless it declares that a partial answer is usable. A character's reply is kept, and the chat shows a notice. | S12 |
| D9 | 2026-12-28 | Symbolic links in folder stores? | Everything allowed today stays allowed. It is implemented once, in the store interface, which knows the entry and its target. | S8 |
| D10 | 2026-12-28 | Uploads that a folder store keeps in the database? | They stay, private to the folder store's implementation. No data moves. | S8, S9 |
| D11 | 2026-12-28 | Which files can close themselves to characters? | Any text file, by the policy keys in its front matter. The link records why it is closed. | S9, S10 |
| D12 | 2026-12-28 | How is the runbook run? | All of it, stopping only where a row needs the owner. Each stage begins with a short report and no waiting. | all |
| D13 | 2026-12-28 | Which addresses does a server bound to loopback answer to? | Loopback, and what `BASE_URL` or `QUILLTAP_ALLOWED_HOSTS` names. Any other IP address in `Host` gets a 403, with a sentence that names `QUILLTAP_ALLOWED_HOSTS`. A proxy reached by name, or one that rewrites `Host` to loopback, is unaffected. | S5 |
| D14 | 2026-12-28 | What does front matter that does not parse mean? | The file is closed when a line in the block reads as a closing policy key, with a visible warning. A block that is opened and never ended is closed. Tools refuse to rewrite a block they cannot parse. | S2, S9, S10, S14 |
| D15 | 2026-12-28 | Who commits the rows of an unattended stretch? | A committer agent, after a second reader and a green gate, one row at a time. The coordinator audits each stage and runs the gate again. A row flagged `M` or `!` never runs that way: it comes through the coordinator and stops for the owner. | all |
| D16 | 2026-12-28 | May rows be built in parallel? | Yes, wherever they can be. Rows are built side by side in lanes (separate clones of the repository, not worktrees) and land on `main` one at a time, with the whole gate on `main` for every batch of six. | all |
| D17 | 2026-12-28 | How is a high-risk row (`!`) cleared? | It lands after two separate readers, one of whom asks only what the change can break, and the full gate. The owner reviews afterwards from a list; nothing is pushed, so any row can be reverted first. This replaces the wait in D15. | all |
| D18 | 2026-12-28 | When does a migration (`M`) need the owner? | Not before it is built or landed. Each is run first on the scratch instance and on a copy of a large instance, with row counts before and after, and then lands. The owner gets the table of results before next starting one of their own instances on this code. This replaces the waits in D2 and D15. | all |
| D19 | 2026-12-28 | May a store that every instance must have be deconverted? | No. The built-in stores (Quilltap General, Quilltap Uploads and Lantern Backgrounds) cannot be turned into a folder-backed store. Their files can be copied out with the CLI, but nothing converts such a store and removes the original. | S9 |
| D20 | 2026-12-28 | What may the daily clean-up delete from a quiet chat? | Only superseded story backdrops and outfit avatars. A picture a character made with the image tool is never deleted, and an old backdrop or avatar that a message in another chat still shows stays. If the chat's messages cannot be read, nothing of that chat is deleted that night. | S11, S6 |
| D21 | 2026-12-29 | In what order does the rest of the work run? | The foundations first. After 116 rows, 7 of the 299 rows of stages 7 to 26 had landed, against 67 of the 164 of stages 1 to 6. The next run takes stages 7 to 10 (the repository base, the database layer, strict reads and the job model) with the rows they need, 59 in all, and stops for a report. The other API and repository stages follow, then the document-store, tool and transfer stages. Rows that no foundation needs go last. | all |
| D22 | 2026-12-29 | What becomes of a case that a landed row leaves? | It is filed as a GitHub issue and is not added to the queue as a row. The exception is a defect of medium severity or higher in what the row itself changed, which a follow-up row fixes in this run. Each landed row had left about 0.7 new rows, so the queue was 36 rows shorter after 116 landings. | all |
| D23 | 2026-12-29 | May a row go to a coding tool outside the run? | Yes, when it is basic, fully specified and clear of the files the rows in flight will change. The owner gives the tool a brief that stands alone. The tool pushes one commit on a branch named `handoff/<row>` and merges nothing. The coordinator fetches the branch, has it read and gated like any row, lands it on `main` and writes its records. The lanes skip a row that is out with the tool. | all |
| D24 | 2026-12-30 | How fast does the run go? | One row at a time for the rest of the week, with no lane runs. The coordinator may still use agents: one that writes, and readers beside it. Each row is tested where it calls for it (on the scratch instance or on a copy of a large one), committed and pushed before the next starts, and the push's CI is looked at while the next row is built and mended before anything else lands. This sets D16 aside until the owner says otherwise. | all |
| D25 | 2026-12-31 | May two rows be in hand at once? | Yes, for a while: two rows at a time, each built by its own writing agent in its own bench clone, with readers beside them. They land on `main` one at a time, each after the whole gate, and the second is brought up to date with the first before its gate. Two rows that change the same files are not taken together. Still no lane runs. This changes D24's "one row at a time" and nothing else of it. | all |
| D26 | 2027-01-01 | How many readers does a row get, and is a hand-off brief built first? | One reader for a row that is flagged neither `!` nor `M`: the reader does both readings, the diff against the phase and what the change breaks. A row flagged `!` or `M` keeps its two separate readers. A brief for a coding tool outside the run (D23) is written from a reading of the code and the failing tests alone; the row is not carried out first to prove the brief. Both save work: the run was spending more than it needed to. | all |

### Choices the specs made that the owner is most likely to want a say in

Each is in its spec's §8 with its reason. Each stands unless it is overruled before the phase named. [The runbook](refactor-5-1-runbook.md) says in which stage that phase runs; the ones in stage 1 come due first.

**S1, Reads and writes that report failure**

- If Quilltap cannot read who is in disguise, the reply fails and can be sent again, instead of going ahead and perhaps showing a character's real name. *(before S1.P8)*
- If a picture's style notes or a character's depiction guidelines cannot be read, the picture fails with a message instead of being made without them. *(before S1.P16)*
- Only eight small records (usage counts, last-used times, and the outfit and portrait timelines) may fail to save without anyone being told; any other failed save makes the whole background task fail and run again, which can repeat its paid model calls. *(before S1.P13)*
- When one saved record is damaged, lists leave it out and note it in the log, while opening that record directly shows an error saying it is damaged. *(before S1.P9)*

**S2, Writes that change only what they mean to**

- When you and a character change the same item, state or fact sheet at the same moment, both changes are kept if they touch different fields, and the later one wins if they touch the same field. *(before S2.P8)*
- Two Atlas entries or two Disguises in one place can never share a title: the second is refused, not saved under a slightly different file name. *(before S2.P23)*
- If you edit a connection profile while Auto-Configure is running, your edits win, and if you changed the model, its result is thrown away. *(before S2.P6)*
- If an outfit names a garment that cannot be found or read, the name stays in the outfit's file until you remove it, instead of being dropped for good. *(before S2.P16)*

**S3, The database layer: one transaction door**

- If a table in the main database goes missing, Quilltap still starts and the health check names the table, instead of quietly making a new empty one that hides the loss. *(before S3.P9)*
- The upgrade creates 27 sorting indexes that well-used instances already have, so old and new instances match; on a large instance that lacks them, the first start takes a moment longer. *(before S3.P8)*
- When you send an Inform, what the characters receive is saved first and the note in the transcript second, so the transcript never shows an Inform that nobody will get. *(before S3.P2)*
- A message or memory whose stored text is damaged is left out of lists with a warning in the log, and opening it alone gives an error, instead of showing scrambled text that a later save could make permanent. *(before S3.P19)*

**S4, Jobs: where they run and how they commit**

- Pressing Stop on an autonomous room ends the line being written at once and keeps what was already said, while Pause and taking over a character let the turn finish. *(before S4.P17)*
- When the embedding service is down, memories from a turn wait and are tried again for up to 24 hours, instead of being dropped or saved without being searchable. *(before S4.P3)*
- Restoring a backup in replace mode, or deleting all data, throws away every background task that was still waiting. *(before S4.P2)*
- Until room turns move to the server, a character in an autonomous room who deletes or moves an uploaded file and then saves another at the same place in one turn is told to pick another place or wait, so that no file is lost. *(before S4.P27)*

**S5, The API layer: thin routes over shared operations**

- A request with a misspelled or unknown field is refused at once, instead of the field being silently ignored, so a private script that sends extra fields would start to fail. *(before S5.P9)*
- A few addresses that nothing in the app or the command line uses are removed: the memory embedding actions, tagging a picture by its old address, and the separate list and upload address for a store's binary files. *(before S5.P12)*
- Memory maintenance, repair and re-embedding no longer run over every character when no character is named; the request must say "all". *(before S5.P21)*
- Every save of longer text must say which text it was made from; if someone else changed it meanwhile, nothing is saved, both versions are shown, and you choose which to keep. *(before S5.P22)*

**S6, Derived copies follow every writer**

- Editing a character changes how it behaves in chats already under way, from its next reply, at the cost of one uncached (dearer) prompt for each running chat. *(before S6.P5)*
- The Rebuild System Prompt button goes, because the prompt is now built fresh on every turn and the button would do nothing. *(before S6.P23)*
- Renaming a character re-indexes every chat it took part in, slowly in the background, so that search shows the new name; this costs an embedding call for each stretch of text that names the character. *(before S6.P20)*
- When Search & Replace changes messages but you did not tick "Running summaries", the old words stay in those summaries and the result tells you how many were left. *(before S6.P22)*

**S7, Chat doors: lines, seats, turns and the chat row**

- When you delete a message and choose to delete its memories too, the memories formed from that whole turn go, not only those from that one line; keystone and scene memories stay. *(before S7.P1)*
- A reply pasted in through the Courier is cleaned like any other: if it runs on into another character's lines it is cut there, and you are told that it was cut. *(before S7.P2)*
- You cannot remove a character, or hand its seat over, while that character is in the middle of speaking; any other character can be removed at once. *(before S7.P26)*
- Cancelling a waiting Courier turn gives the character its turn back, but deleting an ordinary line does not change whose turn it is. *(before S7.P24)*

**S8, Document stores: one interface, one path type**

- When you upload a file and choose Replace, every older message and chat that used the old file will show the new one, and the old picture's caption and details are dropped. *(before S8.P4)*
- Saving a file in a folder store swaps in a complete new copy so a crash cannot leave half a file, at the cost of losing Finder tags on that file. *(before S8.P12)*
- A file and a folder can no longer share one path in a store; pairs that already exist are listed in the Almanack and are not renamed. *(before S8.P7)*
- If a file is edited while it is being moved between a folder store and a database store, the move is refused and the newer text stays where it was. *(before S8.P2)*

**S9, Document stores: the index and its schema**

- A text file whose opening settings block (the part between the --- lines) is never ended, or does not end within its first 64 KiB, is hidden from characters and flagged with a warning, so a text or YAML file that merely starts with --- is hidden too until its first line is changed. *(before S9.P13)*
- A character's vault, and a project's or group's own store, can no longer be converted into a folder on disk, and nor can a store that every instance must have (D19): Quilltap General since S9.P25, Quilltap Uploads and Lantern Backgrounds with S9.P24. *(before S9.P3)*
- When another program puts a file where an uploaded file already is, Quilltap keeps both and tells you to rename one, instead of letting the new file replace the upload. *(before S9.P2)*
- Index entries whose file or store no longer exists are moved to a holding table inside the encrypted database, which is not included in backups and is emptied only by Delete All Data or a full replace restore. *(before S9.P17)*

**S10, Document acts shared by tools and routes**

- A character's delete tool is refused when the file is someone's portrait or is attached to a message, except that a character may still delete a picture from its own album, which also clears every place that used it. *(before S10.P15)*
- Deleting a document in Document Mode that is still in use now shows where it is used and asks a second time before removing it. *(before S10.P15)*
- An archived character's files are locked against anything new (saves, new folders, files moved in), but files can still be deleted or moved out. *(before S10.P8)*
- If the properties block at the top of a document has a mistake in it or is never ended, Quilltap refuses to change the properties until that is repaired, even when asked to replace all of them, and a line in that block that closes the file to characters still counts. *(before S10.P2)*

**S11, Ownership, cascades and replaces**

- When you delete a character and tick the option to delete its images, only pictures made in the deleted chats or uploaded straight into them, and the character's own portraits, are deleted; anything attached from the Library, an album or any document store, and any uploaded PDF, stays. *(before S11.P1)*
- Messages left behind in the database by chats that were deleted long ago are removed for good at an upgrade, not kept aside. *(before S11.P25)*
- The daily clean-up of quiet chats starts deleting old generated portraits, but keeps every portrait an old message still shows and the newest one for each outfit. *(before S11.P11)*
- Before a Replace restore or Delete All Data, Quilltap makes a safety copy of the databases; it is kept for seven days after a restore and removed at once after a full delete. *(before S11.P23)*

**S12, How a reply ended, and one tool loop**

- A private room with a token, spending or daily limit pauses while LLM logging is off, because its limits cannot be counted; a later phase (S12.P8) counts them without the log and lets it run again. *(before S12.P36)*
- When a character's reply is cut off, the notice shows only while you watch it arrive; it is not saved with the message. *(before S12.P15)*
- Auto-Configure never changes the Uncensored mark on a saved profile, and it fills in temperature and similar settings only where they are empty or still at the form's starting values (the owner's ruling, 2027-01-01). *(before S12.P10)*
- An API key that is switched off is no longer used by anything; a call that needs it says so by name, and the key's card gets a button to switch it back on. *(before S12.P12)*

**S13, Reads at scale on one thread**

- Searching a character's conversations will match whole words (the last one by its beginning) as the search bar does, and will no longer look inside words or in posts by Quilltap's staff. A search in a script written without spaces, such as Japanese or Thai, still finds any part of the text (the owner's ruling, 2027-01-01). *(before S13.P9)*
- When a character's name appears in a very large number of memories, at most the best 500 of them are considered for recall on a turn. *(before S13.P7)*
- The tool a character uses to list files stops at 1,000 entries, says how many more there are, and says how to narrow the list. *(before S13.P26)*
- The server log always warns when something holds the whole server for a quarter of a second or more, and names what was running, in everyday use as well as in development. *(before S13.P13)*

**S14, Data that travels: backup, restore, import, export**

- A backup that cannot read something is still made and lists what is missing, and restoring it over everything asks you first; an export that cannot read something fails instead. *(before S14.P13)*
- Importing the same characters again adds only the memories that are not already there, and a memory you have edited stays as you edited it, unless you choose Duplicate. *(before S14.P8)*
- An imported or duplicated autonomous room arrives with its schedule switched off, so it spends no money until you start it. *(before S14.P5)*
- Imported chats keep the dates in their file, so an old conversation appears far down the list and not at the top. *(before S14.P3)*

**S15, Start-up, instance state and plugins**

- Quilltap will refuse to replace your data with a backup made by a newer version of Quilltap, and will only warn if you import that backup as new data. *(before S15.P3)*
- If the file holding the encryption key is damaged or missing beside an encrypted database, Quilltap stops at a page that explains this, instead of offering to set up a new key. *(before S15.P12)*
- Importing a backup as new data asks the AI model once for each arriving character that lacks a head-and-shoulders description, which costs one model call per character. *(before S15.P3)*
- When a start-up step fails, a notice appears only if you lose something by it; the health check and the Almanack list every failure. *(before S15.P15)*

**S16, The CLI asks the server**

- The command-line maintenance commands will need Quilltap to be running, so an instance that will not start can no longer be cleaned up from the command line. *(before S16.P13)*
- Previews of store writes, copies and deletes on the command line will need Quilltap to be running, because the preview becomes the server's own answer. *(before S16.P17)*
- The command line will refuse to change an instance that a newer version of Quilltap has opened, with no override; only restoring a key is exempt. *(before S16.P6)*
- A backup taken while Quilltap is running is made by Quilltap itself, which stops answering while it copies each database. *(before S16.P4)*

**S17, Gates and tests for the new foundation**

- About 400 of the 489 test files that fake the database by hand are rewritten on one honest stand-in; the rest are only stopped from growing, and are rewritten when somebody next edits them. *(before S17.P13)*
- The list of tolerated wrong-way dependencies between parts of the code (216 today) is worked down to nothing and then deleted, so that any new one fails the checks. *(before S17.P32)*
- Shipped database upgrades keep their present links to live code, on a fixed list, instead of being rewritten to stand alone; only new upgrades are held to the stricter rule. *(before S17.P22)*
- The way characters, projects, groups and wardrobe items load the parts they keep in files is rewired so the storage code no longer reaches upward; it is high risk because every read of a character passes through it. *(before S17.P30)*

## The order, in short

[The runbook](refactor-5-1-runbook.md) has the order in full: each row with what it needs, what it closes and where it stops. In short:

| Stage | What | Rows | Bugs closed |
|---|---|---|---|
| 1 | **Urgent fixes.** Fix high-severity faults that need nothing built. | 25 | 40 |
| 2 | **Gates and test foundations.** Make the gates see, and give tests an honest base. | 13 | 4 |
| 3 | **High-severity fixes that carry a flag, and the rows they lean on.** The other high faults that can be fixed early. | 15 | 21 |
| 4a | **Fixes in place: document stores and their index.** Store and index faults, in place. | 16 | 18 |
| 4b | **Fixes in place: document tools and the CLI.** Document tool and CLI faults, in place. | 16 | 27 |
| 5a | **Fixes in place: lines, seats, rooms and the Courier.** Chat, seat and Courier faults, in place. | 16 | 37 |
| 5b | **Fixes in place: replies, the copies a turn reads, and recall.** Reply, copy and recall faults, in place. | 18 | 22 |
| 6a | **Fixes in place: settings, the API, jobs and deletes.** Settings, API, job and delete faults, in place. | 23 | 33 |
| 6b | **Fixes in place: transfer, reads and start-up.** Transfer, read and start-up faults, in place. | 22 | 18 |
| 7 | **The repository base: failure and the plain update.** One vocabulary for failure; the plain update. | 13 | 13 |
| 8 | **The database layer.** One registry, one table layer, one unit of work. | 19 | 1 |
| 9 | **Reads throw everywhere.** The default changes: a failed read throws. | 11 | 0 |
| 10 | **The job model.** Room turns in the server; one commit for a job. | 19 | 16 |
| 11 | **How an answer ended, and model JSON.** Every model answer says how it ended. | 11 | 13 |
| 12 | **Keyed doors and one record per file.** Changes by key; one record, one file. | 17 | 9 |
| 13 | **Change events and derived copies.** Copies follow every writer. | 18 | 9 |
| 14 | **Chat doors.** One owner each for lines, seats and turns. | 21 | 14 |
| 15 | **One tool loop and one tool contract.** One loop, one tool contract, real cancelling. | 13 | 5 |
| 16 | **Reads at scale.** Narrow reads, and the main repositories on tables. | 13 | 0 |
| 17 | **The API parses from the contract.** Strict bodies, and saves that say what they came from. | 19 | 0 |
| 18 | **Document stores: one interface.** Two kinds of store behind one interface. | 21 | 0 |
| 19 | **The store index and its schema.** A lease, one index writer, a real schema. | 19 | 1 |
| 20 | **Document acts.** One function for each document verb. | 17 | 1 |
| 21 | **Start-up, repairs and ownership.** One door for deletes; a restore that can go back. | 16 | 0 |
| 22 | **Transfer.** One rule of arrival for each kind of row. | 12 | 0 |
| 23 | **The CLI asks the server.** Previews and maintenance from the server. | 12 | 2 |
| 24 | **The end of the API sweeps.** The library routes, and the old wrappers go. | 6 | 0 |
| 25 | **Tests on the honest helpers.** Suites move to the honest helpers. | 9 | 0 |
| 26 | **Layers and rules.** No layering debts; every rule has a gate. | 13 | 0 |

26 of the 36 high bugs close in stage 1, and six more in stage 3. Two wait for stage 7 (L264, L265) and two for stage 12 (L033, L035), because their fixes stand on rows built just before them.

## Bugs

The ledger, by severity and by the spec whose phase closes the bug. The full list is the Items table in §4 of each spec, where the issue number is added when the bug is filed.

| Spec | High | Medium | Low | All |
|---|---|---|---|---|
| [S1](refactor-5-1-strict-reads.md) | 2 | 19 | 11 | 32 |
| [S2](refactor-5-1-atomic-writes.md) | 4 | 9 | 7 | 20 |
| [S3](refactor-5-1-database-layer.md) | 1 |  | 1 | 2 |
| [S4](refactor-5-1-jobs.md) | 4 | 9 | 14 | 27 |
| [S5](refactor-5-1-api-layer.md) |  | 4 | 9 | 13 |
| [S6](refactor-5-1-change-events.md) |  | 8 | 10 | 18 |
| [S7](refactor-5-1-chat-doors.md) | 1 | 25 | 18 | 44 |
| [S8](refactor-5-1-store-volume.md) | 2 | 9 | 4 | 15 |
| [S9](refactor-5-1-store-index.md) | 3 | 6 | 4 | 13 |
| [S10](refactor-5-1-document-acts.md) | 2 | 6 | 4 | 12 |
| [S11](refactor-5-1-ownership-and-deletes.md) | 2 | 9 | 10 | 21 |
| [S12](refactor-5-1-replies-and-tool-loops.md) | 6 | 21 | 5 | 32 |
| [S13](refactor-5-1-reads-at-scale.md) | 3 | 8 | 3 | 14 |
| [S14](refactor-5-1-transfer.md) | 4 | 12 | 2 | 18 |
| [S15](refactor-5-1-startup-and-state.md) | 2 | 6 | 2 | 10 |
| [S16](refactor-5-1-cli.md) |  | 3 | 6 | 9 |
| [S17](refactor-5-1-gates-and-tests.md) |  | 1 | 3 | 4 |
| **All** | **36** | **155** | **113** | **304** |

300 of the 304 were confirmed by the second reader. Four could not be proven by reading and are kept as traced items for a test to settle: L041, L050, L073 and L291.

### The high ones

| Id | Bug | Closed by | Stage |
|---|---|---|---|
| L001 | Regenerating memories wipes those of a chat whose row could not be read or no longer validates | S1.P3 | 1 |
| L002 | The strict read of stored files answers 'no such file' when the query fails, so a forced delete can strip the uses of a file that stays | S1.P1 | 1 |
| L033 | An autonomous turn that creates or edits one item undoes the person's edits to the others | S2.P15 | 12 |
| L034 | A custom tool's fact-sheet effect erases a fact sheet that has a typo in it | S2.P22 | 1 |
| L035 | An autonomous turn's state or fact-sheet write undoes edits made while the turn ran | S2.P9 | 12 |
| L036 | The state tool wipes a project, group or general state it could not read | S2.P22 | 1 |
| L054 | A job whose writes fail can undo another job's completion or claim, so that job runs twice | S3.P1 | 1 |
| L056 | In an autonomous room, deleting an uploaded file and writing a new one at its path loses the new one | S4.P27 | 1 |
| L057 | In an autonomous room, moving an uploaded file away and writing another at its old path destroys the original | S4.P27 | 1 |
| L058 | A job running during a replace restore or Delete All Data writes its results into the new data | S4.P2 | 1 |
| L059 | A passing embedding outage permanently loses every memory formed while it lasts | S4.P3 | 1 |
| L114 | Restoring or importing a long chat takes quadratic time and freezes the server | S7.P12 | 3 |
| L158 | Moving a file between a folder and a database store deletes an edit saved during the move | S8.P2 | 1 |
| L159 | Replacing a file by upload deletes the original before the new one is stored, so a failed write loses it | S8.P4 | 1 |
| L173 | Changing a store's settings during Convert leaves a folder watcher that later drops documents from the database | S9.P1 | 1 |
| L174 | A scan can delete an upload that was made while the scan was running | S9.P2 | 1 |
| L175 | Deconvert accepts a live character vault or a project's or group's own store, whose readers read only the database | S9.P3 | 1 |
| L186 | Updating a section with a document tool joins the next heading onto the end of the new text | S10.P1 | 1 |
| L187 | Updating a document's properties deletes all the existing ones when the YAML has one error | S10.P2 | 1 |
| L198 | Deleting a character with its exclusive images can delete pictures others use, after a failed read of their uses | S11.P1 | 3 |
| L199 | Deleting a character with its exclusive chats and images deletes original Library files attached to those chats | S11.P1 | 3 |
| L218 | A document tool call with invalid arguments runs anyway, writing 'undefined' or one property per character, or reading the wrong lines | S12.P1 | 1 |
| L219 | Memory extraction treats a cut-off or unreadable answer as a finished pass | S12.P37 | 1 |
| L220 | OpenRouter: an error sent partway through a reply is ignored, so a broken reply is filed as finished | S12.P5 | 3 |
| L221 | An autonomous room's token, spend and daily caps never bind while LLM logging is off or the log cannot be read | S12.P36 | 1 |
| L222 | A help chat fails on Anthropic after a silent tool call, and most providers lose earlier tool results | S12.P4 | 1 |
| L223 | A Simple JSON tool call cut off at the output limit is repaired and run | S12.P2 | 1 |
| L250 | The character list scans and loads chats once per character to show a count | S13.P1 | 1 |
| L251 | Global search loads every matching memory of every character, vectors included | S13.P6 | 1 |
| L252 | Deleting one filed picture decodes every message of every chat | S13.P4 | 3 |
| L264 | A .qtap store export finishes with documents, uploads or folders missing after a failed read | S14.P14 | 7 |
| L265 | A backup that could not read some chats, transcripts or memories says it is whole, and a replace restore then loses them | S14.P13 | 7 |
| L266 | Waking an archived character strips its memories' chat, project and dates | S14.P1 | 1 |
| L267 | Characters in an imported SillyTavern chat cannot read the imported conversation | S14.P2 | 1 |
| L282 | A theme registry added with the CLI makes the server ignore every registry, and the next in-app add erases them | S15.P2 | 3 |
| L283 | Delete All Data permanently removes Quilltap General, Quilltap Uploads and Lantern Backgrounds | S15.P1 | 1 |

## Examined and left alone

Each spec's §3 has its own list. The ones that matter most:

- **SQLite, one thread, one server process.** No worker threads, no second writer, no transaction across two databases. The waste is removed first. (S3, S13)
- **The job child stays.** Memory maintenance, extraction, embedding, rendering, titles, summaries and pictures of scenes still run in it. Only writes to documents and memories, and whole turns, leave it. (S4)
- **Raw SQL stays where it is the clearer tool**: joins, sums, full-text search. It joins the unit of work and gets no query builder. (S3)
- **The API's shape.** No new version of the API, no typed answer for every operation, and no parsing of query strings from the contract. (S5)
- **No event bus for plugins.** Change events are internal. (S6)
- **Deletes stay permanent.** No undo and no recycle bin. The safety copy around a replace restore covers the three databases only. (S11)
- **No file changes its kind of storage**, and there is no new way to share a file between stores. (S9)
- **Writers outside Quilltap.** Another program can still save a file between a check and the next system call. Node has no call that closes that gap. (S8)
- **What travels in a backup or export is unchanged.** API keys, jobs and terminal sessions still stay behind. (S14)
- **The CLI's offline reads stay.** Looking inside an instance that will not start is what they are for. (S16)
- **Shipped migrations keep what they do.** (S15, S17)
- **Not every suite with a hand-made mock is converted.** The rest stay under a ratchet. (S17)
- **The desktop shell** is another repository. S15 says what it will see.
