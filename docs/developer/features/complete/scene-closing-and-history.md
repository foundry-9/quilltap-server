# Feature: The running history, and scene closing

**Status:** Designed 2026-12-10, restructured 2026-12-14. Implemented 2026-12-14 (all five phases, 4.19-dev), and tried on a live instance the same day, where it worked as designed. The first design made the operator close every scene by hand and choose how far each item reached. On 2026-12-14 the operator turned it round: the history is kept automatically by a daily sweep, and closing a scene is the manual override. The answers from both days are the [decisions of record](#decisions-of-record) at the end; the ones the restructure replaced are marked. The code survey behind [Known state](#known-state) is partial: the points under [To verify at implementation](#to-verify-at-implementation) must be checked before the phase that relies on them.

A project or a group can **keep a history**. Once a day a **sweep** reads what is new in the chats that history draws on, asks a model what in them is significant by the history's own written **rubric**, and files the answer as one dated **entry**: an ordinary document in the history's folder. The characters in scope are given the entries afterwards. The operator reviews what was filed after the fact, and edits, deletes or corrects it like any document.

Some things are true whether or not a character knows how they came about. The sweep marks such an item as a **world change** and proposes its bare fact for the history's **standing facts**, a short file every character in scope carries for the whole of every chat. That proposal waits for the operator, because the text goes into every prompt.

The operator can also **close** a stretch of a Salon chat by hand, for the times the sweep is too blunt: exact boundaries, an item kept to the characters who witnessed it, an item sent somewhere the sweep would not send it, or a world change filed on the spot.

The idea came from a write-up of long-form roleplay run inside an agentic coding tool, where the model kept "scene cards" it could reopen. The operator did not want that matched feature for feature. The sweep follows a history the operator already keeps by hand: a standing section apart from a dated log, one entry per day headed by the date and the conversations it draws on, a written note of which projects to read and what counts as significant, and corrections made afterwards.

## Vocabulary

| Word | Meaning |
|---|---|
| **history** | A project's, a group's or Quilltap General's running record: a row in `histories` and the folder `Knowledge/History/` in that owner's store. |
| **rubric** | `Knowledge/History/instructions.md`: the operator's plain-language note on what counts as significant for that history. |
| **sources** | The chats a history's sweep reads. |
| **sweep** | The daily pass that reads what is new in a history's sources and files an entry. |
| **entry** | One dated document in a history. |
| **item** | One thing that happened, as a bold lead and a few sentences. |
| **world change** | An item whose consequence holds whether or not a character knows how it came about. |
| **standing facts** | `Knowledge/History/standing.md`: what is true now in that scope. Carried in every prompt in scope. |
| **filing** | A row in `history_filings`: one entry written, or one proposed change to the standing facts. |
| **close** | The operator's act of marking a stretch of one chat finished, and the row in `chat_scene_closes` that records it. |
| **stretch** | The messages a close covers: everything after the previous close (or the start of the chat) through the message the operator chose. |
| **record** | The full, all-seeing account of a closed stretch, kept in the close's row. Characters never receive it. |
| **witnesses** | The characters who heard the messages an item was drawn from. |
| **scope** | At a close, how far an item reaches: *witnesses only*, a *group*, the *project*, or *General*. |

Two existing names are close to these and mean something else. **Standing instructions** (`lib/chat/context/standing-instructions.ts`) are a project's or group's prompt text; standing facts are a separate section beside them. The **Scene State Tracker** keeps a snapshot of the present scene for one chat; it has no part here.

## The rules

1. **Knowledge is widened by a rubric or by the operator, never by anything else.** The automatic memory passes keep writing only for the characters who were there. The sweep files to a history what that history's rubric calls significant. A close files what the operator chose.
2. **A history is what its owner's members know in common.** The sweep reads only what the whole room heard, and what it files is for everyone in scope. It does not track who was present. Who witnessed what matters only at a close.
3. **A history is ordinary documents.** No lock, no special reader, no enforced append-only. Who may read or write a history file is whatever that store's rules already say. Nothing may infer what was swept, filed or reviewed from the files, because the operator and the characters are free to edit them. The tables are the record.
4. **An account and a fact are different things.** An item's account goes into an entry. A world change's fact goes to the standing facts with no account attached.
5. **Entries are filed first and reviewed after. Standing facts are reviewed first.** An entry reaches characters as soon as it is filed. A change to the standing facts reaches nobody until the operator accepts it.

## Known state

Surveyed 2026-12-10 and 2026-12-14.

**Episodes.** `lib/memory/extraction/passes/episode-fold.ts` writes zero to two dated `kind: 'episodic'` memories per folded stretch and links each to a character's per-turn fragments from the same stretch. It runs when the running summary folds and from the daily catch-up (`lib/background-jobs/maintenance/fold-catchup.ts`). A cursor per chat and pass (`memory_extraction_cursors`, pass `episode-fold`) records the last message read.

- The episode goes to the characters present when the pass runs (`m.present` on the cast), not to those present when the messages were spoken.
- An episode records one message, the last of its stretch (`sourceMessageId`). Nothing records the range.
- Fragment linking (`linkFragments`) is private to the pass.

**Who heard what.** `lib/memory/extraction/window.ts` has the two visibility helpers a stretch pass may use. `stretchHeardByRoom` leaves out every whisper. `stretchHeardBy(seat)` leaves out the whispers that seat neither sent nor received. Neither knows when a character arrived or left, and no table records it. The Host's arrival and departure events in the transcript are the likely source.

**Daily maintenance.** `lib/background-jobs/scheduled-maintenance.ts` runs once every 24 hours, and five minutes after boot unless a run succeeded in the last 20 hours. The fold catch-up shows the pattern a sweep follows: the tick finds chats idle for more than two hours whose cursor is behind and enqueues jobs; the model calls run in the job child; each job reads a bounded number of slices and continues itself; a chat with a job already queued or running is skipped. In the child, writes are buffered and applied by the parent, so a handler never reads its own writes ([data-and-jobs.md](../../rules/data-and-jobs.md)).

**The summary fold.** `generateContextSummary` (`lib/chat/context-summary.ts`) counts turns, not tokens. A fold fires when ten turns have gathered past the last fold, folds the next five and always leaves the latest five verbatim: it folds through turn `min(lastFoldedTurn + 5, currentTurn - 5)`.

**Reading a transcript.** `read_conversation` takes a conversation id and an optional `interchange_start` / `interchange_end`. Interchange numbers shift when earlier messages are deleted, so they are not a stable address. A character who asks for a chat other than the one they are in is refused unless they are one of that chat's participants (`lib/tools/handlers/read-conversation-handler.ts`).

**Memory doors.** An automatic memory is created only through `admitCandidate` (`lib/memory/admission/`) and deleted only through `retireMemories` (`lib/memory/retire.ts`) ([memory.md](../../rules/memory.md)).

**Knowledge folders.** A `Knowledge/` folder is searched at four tiers (character vault, the character's groups, the chat's project, Quilltap General) on every turn by `lib/chat/context/knowledge-injector.ts`. A file of up to about 500 tokens arrives whole; a longer one arrives as a pointer with a 120-character teaser and a `doc_read_file` call. Whether a file is embedded and whether characters may read or write it come from `policyFor` (`lib/doc-edit/document-policy.ts`), which reads the frontmatter flags `embed`, `character_read` and `character_write`.

**Standing instructions.** A project's and a group's `instructions` are rendered into system block 1, the cacheable prefix. Project instructions apply to chats in the project; group instructions follow the responding character's memberships into any chat. The section emits nothing when there is nothing to say. Carina's one-off queries receive the same section through a mirrored insertion in `lib/services/carina/carina.service.ts`. Nothing caches the section per chat; a new section in block 1 raises `PROMPT_CACHE_STRUCTURE_VERSION` (`lib/llm/cache-key.ts`).

**The opening recap.** `lib/memory/recall/recap.ts` builds *Relevant Past Conversations* and *Recent Conversations* from the summaries in the character's vault.

**Reach and writing.** Which store belongs to an owner, and what a cast can reach, is `lib/mount-index/reach.ts`. A document is created and written only through `lib/documents/core/` (`ensureDocument`, `writeDocument` with `expectedMtime`), behind `guardDocumentWrite` ([document-stores.md](../../rules/document-stores.md)). The core may be called from the job child; a database store's chunks are then built by the parent after the job's batch commits.

**Groups and projects are unrelated.** A group (`lib/schemas/group.types.ts`) has members, a store, instructions and state. It has no reference to any project.

**The Librarian** announces document events in a chat through `lib/services/librarian-notifications/writer.ts`.

**Established facts.** A fact the operator establishes inside one chat (`lib/chat/established-fact.ts`) is framed as true for every model in that chat. Standing facts are the counterpart across chats.

## Part one: the history, kept automatically

All of it lives in a new module, `lib/history/`.

### A history

A row in `histories`, one per owner at most.

| Column | Meaning |
|---|---|
| `id` | UUID. |
| `ownerKind`, `ownerId` | `project`, `group` or `general`. `ownerId` is null for General. |
| `sweepEnabled` | Whether the daily sweep runs for this history. |
| `sourceProjectIds` | JSON list of project ids. Used by a group's history only. Empty means no narrowing. |
| `sweepFrom` | Nothing spoken before this time is ever swept. |
| `lastSweptAt` | When the last sweep finished. |
| `createdAt`, `updatedAt` | Timestamps. |

The operator starts one with **Keep a history** on the project's or the group's page. That creates the row, the folder and a default rubric, and sets `sweepFrom` to now, so an old instance is not summarized wholesale on the first night. **Sweep from an earlier date…** moves `sweepFrom` back when the operator wants the backlog read.

General has a history only as somewhere a close can file to. It is never swept.

**Sources.**

- A **project's** history reads the chats in that project.
- A **group's** history reads the chats in which at least one member takes part, a character the operator plays included. When `sourceProjectIds` is not empty, only chats in those projects are read.
- Help chats and Console chats are never read. Autonomous rooms are.

A chat can feed several histories. Each reads it separately, by its own rubric.

**The rubric.** `Knowledge/History/instructions.md`, with `embed: false` so it is never recalled as knowledge, and `character_write: false`. It is prose: what matters to this history. The sweep's settings are in the row, not in the file, so editing the note cannot change what is read.

### The sweep

**When.** The daily maintenance tick enqueues one `HISTORY_SWEEP` job for each history that has `sweepEnabled` and at least one source chat with unread messages. **Sweep now** on the history's card enqueues the same job on demand. A history with a sweep queued or running is skipped.

**What it reads.** For each source chat, the messages after that chat's cursor for this history, or after `sweepFrom` when there is no cursor. A chat whose latest message is less than two hours old is left for the next run, so a scene in progress is not summarized in halves. **Sweep now** ignores the wait.

The cursor is a row in `history_sweep_cursors` (`historyId`, `chatId`, `lastMessageId`, `lastMessageAt`). It moves only past messages that were read. A cursor that names a message no longer in the chat falls back to `lastMessageAt`.

**Drafting.** One model call per slice of one chat's unread messages, in the job child.

- **Input.** The messages as the whole room heard them (`stretchHeardByRoom`), labelled by speaker through `resolveSpeakerNames` / `speakerLabel`, with established facts framed as they are in history; the clock from the instance's `MemoryClock`; the rubric; the standing facts; and the leads of the history's newest entries, so it does not repeat them.
- **Output.** A list of items, possibly empty. Each has a lead, the text, an optional time phrase, and either nothing or the bare fact of a world change. One parser in `lib/history/` reads the answer.
- **The rubric decides.** The drafter is told to return only what the rubric calls significant, and that returning nothing is a correct answer.
- **A long chat.** Messages over the model's input budget are read in consecutive slices, oldest first. A job reads a bounded number of slices and continues itself.
- **Which model.** The instance setting `historyProfileId` names the connection profile. Unset, each chat is drafted by its own main profile. A chat the Concierge has marked Unmoderated is routed as the Concierge's rules require.
- **Voice.** A neutral record-keeper, in the third person and past tense.
- **Logging.** Each call appears in its chat's LLM Inspector under its own type.

**Filing.** When every chat in the run has been drafted, the job writes one entry for the run, or none when there are no items.

- **Where.** `Knowledge/History/` in the owner's store, through the documents core: `ensureDocument` then `writeDocument`. A store that cannot take a write (`assertStoreWritable`) fails the job with the reason, and no cursor moves.
- **The file.** `<date>.md`, with a numeric suffix when the name is taken. The date is the real day of the newest message read. Frontmatter carries `kind: history-entry`, `origin: sweep`, `filedAt`, `from` and `to` (the real days the messages span), and the source chats by id and title. The body opens with a heading that gives the day or span of days and the titles of the conversations, then lists the items as bullets, each with a bold lead, in the order of the chats' messages.
- **Size.** If the items would exceed what Knowledge recall sends whole, the entry is split by chat into several files, so each arrives complete.
- **After.** The job moves each chat's cursor, sets `lastSweptAt`, and writes a filing row. These are buffered writes; the job computes everything it will write before writing any of it.

Because the folder is under `Knowledge/`, entries are embedded and recalled by the existing injector with no new search code.

### Filings and review

`history_filings` has one row per entry written and one per proposed change to the standing facts.

| Column | Meaning |
|---|---|
| `id` | UUID. |
| `historyId` | The history. |
| `kind` | `entry` or `standing-proposal`. |
| `origin` | `sweep` or `close`. |
| `sceneCloseId` | The close, when `origin` is `close`. |
| `mountPointId`, `path` | The document written, for an entry. |
| `sources` | JSON: per chat, the first and last message read. Never the text. |
| `itemCount` | How many items the entry held when filed. |
| `facts`, `proposedText`, `baseMtime` | For a proposal: the new facts, the proposed file, and the file's mtime when it was proposed. |
| `status` | An entry is `unreviewed` or `reviewed`. A proposal is `pending`, `accepted` or `discarded`. |
| `filedAt`, `settledAt` | Timestamps. |

A card on the project's page and on the group's page shows that history: whether the sweep is on, when it last ran, **Sweep now**, and the filings that want attention.

- **An unreviewed entry:** **Open** (the document, in the Scriptorium), **Mark reviewed**, **Delete** (the document, through the documents core).
- **A pending proposal:** the diff against the current standing facts, editable, with **Accept** and **Discard**.

An entry the operator has deleted or moved in the Scriptorium still has its row. The card shows it as gone and lets it be cleared. The card is a read through the API, kept current by a realtime topic.

An entry filed by a close is `reviewed` from the start, since the operator wrote it.

### World changes and standing facts

- **The file.** `Knowledge/History/standing.md`, with `embed: false`, because it is delivered by its own prompt section and must not also arrive through recall.
- **The proposal.** When a run's items include world changes, one more model call takes the current standing facts and the new facts and returns the file with only what the facts add or contradict changed. Headings and order are kept. What is no longer true is replaced, not left beside its contradiction.
- **It waits.** The proposal is stored as a `pending` filing. A later run that finds one still pending replaces it with a proposal built from the current file and every fact not yet accepted.
- **Accepting.** `writeDocument` with the stored `baseMtime`. A conflict means the file was edited meanwhile; the card proposes again from the new text.
- **Size.** A soft cap of 1,000 words per history, tunable. The proposal is told to stay under it, and the card warns above it.

### What a character is given

| What | Who | How |
|---|---|---|
| Standing facts | Every character in the history's scope | A section in system block 1, every turn |
| The newest entries | Every character in scope | A *Recent History* list in the opening recap |
| Older entries | Every character in scope | Knowledge recall, when relevant |

**Standing facts section.** A new module beside standing instructions, with the same scoping: a project's facts for chats in the project, a group's for each responding character who is a member, General's for everyone. It emits nothing when there are no facts, so a chat with no history builds the same prompt as before. The framing tells the model these things are true now and that it may not know how they came about. Order is project, then groups by name, then General. A total ceiling applies; when the files exceed it, the section carries what fits in that order and names the file that was cut short, and the settings card shows a warning. A Carina query receives the section by the same mirrored insertion that gives it standing instructions.

**Recent History.** `lib/memory/recall/recap.ts` gains a list of the newest entries across the histories in reach, five by default, newest first by `filedAt`. Entries that came from the same run or the same close count as one place in the list, and no lead is shown twice.

**Scope follows the existing tiers.** A group's history follows its members into any chat. A project's is seen only in that project.

### The Librarian

The Librarian keeps the histories. When a sweep files an entry, she posts one line in each chat it drew from, naming the history and how many items came from that chat, with no item text. Her line follows the staff rule: a persona body for the Salon, and neutral text for a model that is shown staff announcements.

## Part two: closing a scene by hand

A close is the operator's own filing for one stretch of one chat. It does what the sweep cannot: it knows who witnessed what, it can keep an item to its witnesses, and it can send an item to any history. It lives in `lib/scene-close/`.

### The ledger: `chat_scene_closes`

One row per close, in the main database.

| Column | Meaning |
|---|---|
| `id` | UUID. |
| `chatId` | The chat. |
| `seq` | 1-based position among the chat's closes. |
| `kind` | `filed` (the operator closed the stretch) or `dismissed` (the operator said nothing in it is to be filed anywhere). |
| `throughMessageId`, `throughAt` | The last message of the stretch and its timestamp. The timestamp is the fallback address when the message is later deleted. |
| `title` | A short title, editable. Drawn only from what the whole room heard, because the divider and the Librarian's line show it. |
| `record` | JSON: the items as the operator confirmed them, each with its text, its message range, its witnesses, its scopes and its world-change fact. |
| `createdAt`, `updatedAt` | Timestamps. |

The start of a stretch is not stored. It is the message after the previous close's `throughMessageId`, or the first message of the chat.

**The record is the all-seeing account.** It holds everything the operator confirmed, whispers and all, and it is the only place the whole of it is kept. It is not in any document store, so no character's document tools can reach it. The Console can read it through its read-only SQL. Where each item went is in `history_filings`, by `sceneCloseId`.

The ledger is written only by `lib/scene-close/`, through one function for each of: file a close, dismiss a stretch, remove the latest close. A grep-test holds other writers off the repository.

**Removing a close.** Only a chat's latest close can be removed, which keeps stretches contiguous. Removing it deletes the row and retires the memories that close wrote (`retireMemories`). Filed documents are left alone. Removal is refused (409) while the close's `scene-close` job is queued or running: the job admits memories as it goes, moves the episode cursor once it has admitted (forward only, committed at once, #1123) and commits its episode retirement at its end, so a removal in between would leave memories naming a close that no longer exists (#678). Closing retired the automatic episodes inside the stretch and moved the `episode-fold` cursor past it, so removing a `filed` close gives the stretch its automatic episodes again, exactly once (#677). When the cursor is at or before the close's last message, it moves back to the previous close's last message, or is cleared when there is none, and the daily catch-up reads the stretch again; this is the one place that cursor moves backwards. When the cursor has already read past the close, moving it back would re-read every later stretch and write their episodes twice, so it stays where it is and a one-off ranged `episode-fold` job (`episodeRange` on the payload, `runRemovedStretchEpisodes` in `lib/scene-close/pass.ts`) reads only the removed stretch, through an in-memory cursor, writing episodes only for the holders whose automatic episodes the close had retired. That job does nothing if a new close covers the stretch again, a bounding message is deleted, or the chat's cursor has since moved back over the stretch. The sweep's cursors are not moved back: what a close filed stays filed.

**Deleted and edited messages.** Editing, swiping or deleting messages inside a closed stretch is allowed and files nothing again.

### A close and the sweep

- A close of either kind moves every history's sweep cursor for that chat forward to the close's last message, when it is behind. The operator has dealt with the stretch by hand: what was not widened was meant to stay with its witnesses, and a dismissed stretch was meant to stay out of every history.
- **Dismiss** is therefore how the operator keeps a private scene out of the histories before the sweep reads it.
- When a sweep has already read part of the stretch, the dialog says so and shows the leads it filed, so the operator does not file them twice.

### Drafting a close

One model call per slice of the stretch, made from the route in the parent process, like a swipe. Most stretches are one slice.

- **It sees everything.** Unlike the sweep, it reads the whole stretch: whispers and the Host's arrivals and departures included, each line marked with who heard it. The operator is all-seeing and so is this draft.
- **Items never mix audiences.** The drafter splits an item where the audience changes, and each item says only what its audience saw. It never tells an item's witnesses what happened out of their hearing.
- **What it returns.** A title and a list of items. Each has a lead, the text, an optional time phrase, the first and last message it was drawn from, the scopes it suggests, and either nothing or the bare fact of a world change. A range the parser cannot match becomes the whole slice.
- **Witnesses are worked out by code,** from the item's range, never by the model: the characters who heard at least one message in it, by arrival, departure and whisper together. This needs a new helper beside the two in `window.ts`.
- **Suggested scopes are hints.** Every item arrives set to *witnesses only*. The drafter is never offered General as a suggestion, and never suggests widening an item drawn from a whisper.
- **Established facts.** Each fact the operator established in the stretch comes back as an item with the fact's wording filled in as a possible world change, the toggle off.
- **A long stretch.** The draft route drafts one slice per request and returns a cursor for the next. The dialog asks for the slices in order, shows items as they arrive and how many slices remain, and can be stopped. Stopping keeps what was drafted and offers to close through the last slice drafted.
- **Skipping the old part.** *Dismiss everything before here* records a `dismissed` close through the message before the chosen one.
- **Model, voice and logging** are the sweep's.

### The close dialog

A `BaseModal`, opened from the chat.

1. **Items.** The title, then each item: its lead and text (both editable), a chip per witness, a chip per scope on offer, a *world change* toggle with the fact's wording, and a delete button. The operator can add an item by hand; it has no range, and its witnesses start as everyone who heard any part of the stretch. Witness chips can be changed, for a character who overheard or one who is to be kept out.
2. **Standing facts.** Shown only when a world change was given a wider scope. For each history that receives one, the proposed standing facts as a diff, editable. Confirming the close accepts them: the operator is already looking at them.
3. **Confirm.** A summary of what will be written and where.

**Scopes on offer.** Every group a witness of the stretch belongs to; the chat's project, when it has one and `resolveProjectStore` answers `ok`; General, listed last. Ticking a scope whose owner keeps no history starts one, with the sweep off. A scope whose store cannot take a write is shown disabled with the reason.

### What a close writes

**To the witnesses: memories.** The confirmed items go to a memory-extraction job as a new pass, `scene-close`, which makes no model call.

- It admits one episodic memory per item, for each of the item's witnesses, through `admitConfirmedText`. The event time is resolved from the item's messages. (Changed in 5.1: when a witness misses out for a reason that may pass, such as the embedding provider being down, the pass fails before the steps below and its job is retried.)
- Each memory is linked to that character's per-turn fragments from the item's range, through the fragment linking moved out of the episode pass. The memories of one close are siblings: none is linked as a fragment of another. Their shared `sceneCloseId`, a new nullable column on memories, ties them together.
- After admitting, it retires the automatic episodes (the `episode-fold` pass's rows, marked by a reserved keyword; never the per-turn event memories) whose `sourceMessageId` lies inside the stretch, for each witness who received a close memory. One that straddles the boundary is left. Admission searches past those episodes, so a close memory never folds into one. (Changed during the 4.19.0 release checks: retiring first let a close memory fold into an episode the same job deleted, and took the episodes of witnesses who got nothing.)
- After admitting, it moves the `episode-fold` cursor to the close's last message if the cursor is behind it, provided at least one memory was admitted. A close that admitted nothing retires nothing and leaves the cursor.

A `dismissed` close does none of this. If no embedding profile is set, no memory can be saved; the close still records its row and its filings, and the result says plainly that no memory was written.

**To a history: an entry.** For each wider scope with at least one item, the close writes one entry as the sweep does, with `origin: close`, the close's title and id in the frontmatter, and `storyDate` (the date by the chat's Story's Clock) when the chat has one. The file is still named and sorted by the real day of filing. The entry's filing row is `reviewed`.

### Reopening the scene

`read_conversation` gains an optional `scene` parameter: a close id. It resolves through the ledger to the chat and the stretch's messages, so it stays correct when interchange numbers shift.

- Recall shows the handle beside a memory that carries a `sceneCloseId`.
- Only a character who took part in that chat may use it. An entry reaches characters who were not there, so entry bodies carry no tool pointer, and the tool refuses a caller who was not a participant.

### The Salon

- **Close scene…** in the Chat drawer closes through the latest message.
- **Close scene through here** and **Dismiss everything before here** on a message's icon row, when the message lies after the previous close.
- A divider in the transcript marks each close. Opening it shows the title, the date, the record, where items were filed, and **Remove** when it is the latest.
- The Librarian posts one line when a stretch is closed, naming the title and where things were filed, with counts and no item text.

Interface wording is written in the house voice at implementation. The labels in this document are plain placeholders.

### Compression

Closing does not change what is in the live context. When the running summary next folds, it would fold the next five turns, through turn `min(lastFoldedTurn + 5, currentTurn - 5)`. If a close ends inside that batch, the fold stops at the last whole turn that ends at or before the latest such close, as long as that folds at least one turn. Otherwise it cuts where it would have. The fold only ever stops short: it never reaches past its batch for a boundary. This is the last phase and stands apart from the rest.

## Settings

One card in the Context & Memory group, registered in `lib/settings/registry.ts`:

- **Drafting profile** (`historyProfileId`): default, each chat's own.
- **Standing facts cap**, in words per history.
- **Recent History entries** in the opening recap, 0 to 10.

Whether a history is swept, and from which projects, is set on the history's own card.

## API

All under `/api/v1/`, dispatched by `?action=`, declared in the contract.

| Route | Does |
|---|---|
| `GET` / `PUT projects/[id]?action=history`, `groups/[id]?action=history` | Reads the history with its filings that want attention; starts it or changes its sweep settings. |
| `POST …?action=history-sweep` | Enqueues a sweep now. |
| `POST …?action=history-filing` | Marks an entry reviewed, deletes it, or accepts or discards a proposal. |
| `POST chats/[id]?action=scene-close-draft` | Drafts items for one slice of the stretch through a given message. Calls the model. |
| `POST chats/[id]?action=scene-close-standing` | Proposes standing facts for the histories that receive a world change. Calls the model. |
| `POST chats/[id]?action=scene-close` | Files the close. An empty item list with `dismiss` records a dismissal. |
| `GET chats/[id]?action=scene-closes` | The chat's closes, for the dividers. |
| `DELETE chats/[id]?action=scene-close` | Removes the latest close. |

## Data: migrations, export, backup

- **Migrations.** `histories`, `history_sweep_cursors`, `history_filings`, `chat_scene_closes`, and `memories.sceneCloseId`. Each needs a pretty label in `lib/startup/prettify.ts`, and `npm run build:cli-migrations` afterwards. No table has a `userId`.
- **`DDL.md`** gains the tables and the column.
- **The job.** `HISTORY_SWEEP` is a new job type; the new repositories' methods are classified for the job child ([data-and-jobs.md](../../rules/data-and-jobs.md)).
- **Backup and restore.** All four tables are backed up. The cursors must be, or a restored instance would sweep the same messages again. `ID_FIELDS` gains every id column, and bespoke entries for the ids inside `sourceProjectIds`, `sources` and `record`.
- **Export.** A chat's `.qtap` export carries its closes. It does not carry histories, cursors or filings.
- **Deletion.** Deleting a chat deletes its closes and its sweep cursors. Deleting a project or a group deletes its history row, cursors and filings. Filed documents stay or go with their store.
- **Search and replace.** Entries are documents and are covered already. A close's `title` and `record`, and a proposal's `proposedText`, are new classes of record to consider in `REPLACE_TARGETS`.
- **Instance settings.** The three keys join the key registry, the profile id with its id field.

## Out of scope

- **A note on regenerate.** A separate, smaller feature.
- **The Atlas.** Updating a thing's Atlas entry from a world change.
- **Enforced append-only, and a Correct action.** Entries are freely editable.
- **A keeper character** who drafts in their own voice, and **characters proposing items**.
- **Holding entries for review before they are delivered.**
- **Folding on close**, and **a prompt at Continue Elsewhere**.
- **A list of unclosed stretches.** The sweep reads what nobody closed, so nothing waits on the operator.
- **A history screen.** A history is browsed in the Scriptorium like any folder.
- **Bringing in a hand-kept history.** One large file reaches characters only as a pointer; splitting it into entries is done by hand for now.

## Phases

1. **The sweep.** `histories`, cursors, filings, the rubric, sources, the job and its tick, **Sweep now**, entries, the history card with review of entries, *Recent History* in the recap, the Librarian's line, the drafting-profile setting. On its own this keeps a history.
2. **Standing facts.** World changes in the draft, the proposal and its review, `standing.md`, the block 1 section and its caps, the same section for Carina, the cache structure version.
3. **Closing, witnesses only.** The ledger and its record, the who-heard-what helper, drafting by slices, the dialog with items and witnesses, the shared fragment linking, the `scene-close` pass, `sceneCloseId`, removal, dismissal and the sweep cursors, `read_conversation`'s `scene`, the divider.
4. **Scopes at a close.** Scope chips, entries and standing facts from a close.
5. **Compression** stops a fold short at a close boundary.

Each phase ships with its help pages and tests.

## Tests

- **Chokepoints.** Only `lib/history/` writes the three history tables; only `lib/scene-close/` writes the ledger; only the standing-facts module reads `standing.md` on the prompt path.
- **Sources.** A project's chats; a group's by membership, the operator's character included; narrowing by project; help and Console chats left out; nothing before `sweepFrom`.
- **The sweep.** Whispers never read; a chat active in the last two hours left alone, and read by **Sweep now**; the cursor moved only past what was read; a deleted cursor message resolved by time; an empty draft files nothing and still moves the cursor; one sweep per history at a time; a store that cannot be written fails the job and moves nothing.
- **Entries.** Written through the documents core; named by the real day; collisions suffixed; an over-size entry split by chat; the rubric and `standing.md` never embedded.
- **Review.** An entry unreviewed until marked; a deleted document shown as gone; a proposal changes nothing until accepted; a second proposal replaces a pending one; a conflict on accept proposes again.
- **Delivery.** No history, byte-identical prompt; project, group and General scoping; the ceiling and its order; the section in a Carina query; *Recent History* ordered by `filedAt`, one place per run or close, no lead repeated.
- **Witnesses.** A character who arrived partway is not a witness of earlier items; a whisper's witnesses are its parties; a hand-added item starts with everyone who heard the stretch.
- **The close.** Stretches contiguous; removal for the latest only, refused while its job is in flight, with the removed stretch re-episoded once (the cursor moved back, or a ranged job when the cursor is past the close); one memory per item per witness; a close or dismissal moves the sweep cursors forward and never back; the title drawn from what the room heard.
- **Privacy.** A character who was not in the chat is refused `read_conversation` by `scene`; an entry body carries no tool pointer; the record is in no document store.
- **The fold.** A close inside the batch stops the fold at the last whole turn before it; the five latest turns always kept.
- **The card and the dialog**, as component tests, with scoped queries and generous waits.

## Documentation

- **Help.** New pages for histories and for closing a scene; updates to the pages on episodic memory, the Scriptorium's Knowledge folders, projects, groups, chats and tool use.
- **`docs/FEATURES.md`**, **`docs/developer/GLOSSARY.md`**, **`DDL.md`**, **`BACKGROUND_JOBS_CHILD.md`** and the generated **`API.md`**.
- **Rules.** [data-and-jobs.md](../../rules/data-and-jobs.md) for the sweep job; [memory.md](../../rules/memory.md) for the `scene-close` pass and the new visibility helper; [salon-turn.md](../../rules/salon-turn.md) for the standing-facts section; a section for `lib/history/` and `lib/scene-close/` in the file that fits best.
- **`docs/CHANGELOG.md`** per phase.

## To verify at implementation

- Which function resolves "the chat's own main profile" outside a turn, and the Concierge's routing door for a call about an Unmoderated chat ([concierge-and-images.md](../../rules/concierge-and-images.md)).
- That `ensureDocument` and `writeDocument` behave in the job child as the sweep needs, for a database store and for a folder store.
- Whether the Librarian's line, posted in an idle chat by the sweep, counts as activity: whether it reorders chat lists, wakes the fold catch-up or holds off the next sweep's two-hour wait.
- Whether the Host's arrival and departure events are complete enough to rebuild who was present for each message, before phase 3. If not, presence must be recorded from then on, and older stretches fall back to the participants of the chat.
- Whether `read_conversation`'s participant check still passes for a character who was in the stretch and has since been removed from the chat.
- That the daily catch-up writes episodes for a stretch the running summary has already folded, once the `episode-fold` cursor is moved back. (When the cursor had read past the removed close, the ranged job does it instead and later stretches are not re-read: #677.)
- Whether the project tier of Knowledge recall is gated by the project roster. A history inherits whatever the answer is.
- How the summary fold's turn arithmetic maps a close's message onto a whole turn, before phase 5.
- What import does to the chat ids written in an entry's frontmatter. Ids in a document are not remapped; the worst case is a pointer that no longer resolves.

## Decisions of record

By the operator. Rows marked *replaced* were decided on 2026-12-10 and changed by the restructure of 2026-12-14; they are kept so the change is visible.

| Question | Decision |
|---|---|
| Match the source idea feature for feature? | No. Take the concepts that fit. |
| Who owns a history? | A project or a group. General was added as a scope later. |
| How is a history kept? (2026-12-14) | Automatically, by a daily sweep that follows the history's rubric. Closing a scene is the manual override. |
| Who decides how far knowledge reaches? | *Replaced.* Was: the operator, at close. Now: the rubric, in the sweep; the operator, at a close. |
| When does the operator review? (2026-12-14) | After filing, for entries. Before anything is written, for standing facts. |
| A list of source projects on each group? | *Replaced.* Was: no. Now: yes, as the sweep's narrowing for a group. |
| Stretches never closed? | *Replaced.* Was: a review list on the project's page. Now: the sweep reads them; nothing waits. |
| What is closing? | A marker placed at any time, more than once. |
| At a close, per conversation or per item? | Per item. The default is its witnesses only. |
| Which scopes at a close? | Witnesses only, a group, the project, and Quilltap General, listed last and never suggested. |
| Is there an all-seeing account? (2026-12-14) | Yes: a close's record, kept in the ledger. Characters receive only what they witnessed of it. |
| Does the drafter know who was present? (2026-12-14) | At a close, yes: it sees arrivals, departures and whispers, and never mixes audiences in one item. The sweep reads only what the room heard. |
| World changes? | Split: the fact to the standing facts, the account to an entry. Not the Atlas, for now. |
| How are standing facts updated? | A proposed rewrite, shown as a diff: on the history's card for a sweep, in the dialog for a close. |
| Who drafts? | A connection profile the operator chooses, defaulting to the chat's main model, in a neutral voice. |
| May entries be edited? | Freely. No enforced correction trail. |
| May characters write to a history? | Whatever the store's rules allow, as for any document. |
| How does a history reach characters? | Standing facts always; the newest entries at the start of a chat; older ones by relevance. |
| Does closing change the live context? | No. A fold stops short at a close that ends inside its batch of turns, and never reaches past the batch. (Mechanism 2026-12-14.) |
| A stretch too long for one call? (2026-12-14) | Drafted slice by slice with visible progress, and *Dismiss everything before here*. |
| What does removing a close do to episodes? (2026-12-14) | It moves the episode cursor back so the automatic pass writes them again. Refined for #677: when the cursor has already read past the close, it stays, and a ranged job re-episodes only the removed stretch, for the holders whose episodes the close retired. |
| One memory per close, or one per item? (2026-12-14) | One per item. |
| How is an entry dated? (2026-12-14) | Named and sorted by the real day. A close's entry also carries the story's date. |
| Established facts? (2026-12-14) | Offered by a close's drafter as possible world changes, with the toggle off. |
| Which of the staff? | The Librarian. |

Assumed by the designer and not put to the operator:

- A group's history, with no projects listed, reads every chat a member takes part in.
- A history starts sweeping from the moment it is started, with an optional earlier date.
- A chat is left alone until it has been quiet for two hours.
- One entry per run, and a chat that feeds two histories is drafted once for each.
- The sweep's settings are in a table, not in the rubric file.
- The standing facts cap is 1,000 words per history.
- A close or a dismissal moves the sweep past its stretch, and removing a close does not move it back.
- Confirming a close accepts its standing facts without a second review.
- The Librarian posts in each chat the sweep drew from.
- An item added by hand starts with everyone who heard the stretch as its witnesses.
- The memories of one close are tied by their close id and not linked to one another.
