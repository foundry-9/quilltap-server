# Feature: Scene closing and the running history

**Status:** Designed 2026-12-10. Not implemented and not scheduled. The operator answered every design question the same day; the answers are the [decisions of record](#decisions-of-record) at the end. The code survey behind [Known state](#known-state-surveyed-2026-12-10) is partial: the points listed under [To verify at implementation](#to-verify-at-implementation) must be checked before the phase that relies on them.

The operator can **close** a stretch of a Salon chat at any time. Closing asks a model to draft what happened as a short list of items. The operator edits them and says, item by item, how far each one reaches: only the characters who were present, one or more of their groups, the chat's project, or the whole instance. Items that reach further than the people present are filed as ordinary documents in a **history** kept by that group, project or Quilltap General, and the characters in scope are given them afterwards.

An item can also be marked as a **world change**. Then two things are filed: the account of what happened, to whoever the operator chose, and the bare fact, with no account, to a short **standing facts** file that every character in the wider scope carries for the whole of every chat. A character who was not there does not learn the story, but the bridge is still down for them.

The idea came from a write-up of long-form roleplay run inside an agentic coding tool, where the model kept "scene cards" it could reopen. The operator did not want that matched feature for feature. What is taken from it is the unit (a scene the operator declares finished) and the pointer back to the exact transcript. The scope decision, the split between account and fact, and the standing facts are this design's own, and follow a hand-kept history the operator already maintains: a standing section apart from a dated log, entries headed by date and source conversation, and a written rubric of what counts as significant.

## Vocabulary

| Word | Meaning |
|---|---|
| **close** | The operator's act of marking a stretch finished, and the ledger row that records it. |
| **stretch** | The messages a close covers: everything after the previous close (or the start of the chat) through the message the operator chose. |
| **item** | One thing that happened, as a bold lead and a few sentences. The unit the operator gives a scope to. |
| **scope** | How far an item reaches: *present only*, a *group*, the *project*, or *General*. An item may have several. |
| **history** | The folder `Knowledge/History/` in a project's store, a group's store or Quilltap General, holding entries, the standing facts and the rubric. |
| **entry** | One dated document in a history: the items one close filed to that history. |
| **world change** | An item whose consequence holds whether or not a character knows how it came about. |
| **standing facts** | `Knowledge/History/standing.md`: what is true now in that scope. Short, current, carried in every prompt in scope. |
| **rubric** | `Knowledge/History/instructions.md`: the operator's plain-language note on what counts as significant for that history. |
| **ledger** | `chat_scene_closes`: the chat's record of its closes. |
| **review list** | A project's list of chats that hold an unclosed stretch. |

Two existing names are close to these and mean something else. **Standing instructions** (`lib/chat/context/standing-instructions.ts`) are a project's or group's prompt text; standing facts are a separate section beside them. The **Scene State Tracker** keeps a snapshot of the present scene for one chat; it has no part in closing.

## The four rules

1. **Nothing wider than the people present is written without the operator.** The automatic passes (per-turn memories, the episode fold) keep writing only for the characters who were there. Only a close files anything to a group, a project or General, and only for the items the operator widened.
2. **A close covers everything since the previous close.** Stretches are contiguous and never overlap. The ledger is the only record of what has been closed.
3. **A history is ordinary documents.** No lock, no special reader, no enforced append-only. Who may read or write a history file is whatever that store's rules already say. Nothing may infer what was closed from the files, because the operator and the characters are free to edit them.
4. **An account and a fact are different things.** The account goes where the operator sends it. A world change's fact goes to the standing facts with no account attached, so it can reach characters who must not learn the story.

## Known state (surveyed 2026-12-10)

**Episodes.** `lib/memory/extraction/passes/episode-fold.ts` writes zero to two dated `kind: 'episodic'` memories per folded stretch, for every present character, and links each to that character's per-turn fragments from the same stretch. It runs when the running summary folds (`runFoldMemoryPasses`, `lib/chat/context-summary.ts`) and from the daily catch-up (`lib/background-jobs/maintenance/fold-catchup.ts`). A cursor per chat and pass (`memory_extraction_cursors`, pass `episode-fold`) records the last message read. The stretch is read through `stretchHeardByRoom`, so whispers are left out.

- The boundary of an episode is wherever the context budget folds, not where a scene ends.
- An episode records one message, the last of its stretch (`sourceMessageId`). Nothing records the range, so a character cannot go from an episode to its passage.

**Reading a transcript.** `read_conversation` takes a conversation id and an optional `interchange_start` / `interchange_end`. Interchange numbers shift when earlier messages are deleted, so they are not a stable address.

**Memory doors.** An automatic memory is created only through `admitCandidate` (`lib/memory/admission/`) and deleted only through `retireMemories` (`lib/memory/retire.ts`). A pass over a stretch reads it through one of the visibility helpers, never the raw window ([memory.md](../rules/memory.md)).

**Knowledge folders.** A `Knowledge/` folder is searched at four tiers (character vault, the character's groups, the chat's project, Quilltap General) on every turn by `lib/chat/context/knowledge-injector.ts`. A file of up to about 500 tokens arrives whole; a longer one arrives as a pointer with a 120-character teaser and a `doc_read_file` call. Whether a file is embedded and whether characters may read or write it come from `policyFor` (`lib/doc-edit/document-policy.ts`), which reads the Markdown frontmatter flags `embed`, `character_read` and `character_write`.

**Standing instructions.** A project's and a group's `instructions` are rendered into system block 1, the cacheable prefix. Project instructions apply to chats in the project; group instructions follow the responding character's memberships into any chat. The section emits nothing when there is nothing to say.

**The opening recap.** `lib/memory/recall/recap.ts` builds *Relevant Past Conversations* and *Recent Conversations* from the summaries in the character's vault.

**Reach and writing.** Which store belongs to an owner, and what a cast can reach, is `lib/mount-index/reach.ts` (`resolveOwnerStore`, `resolveProjectStore`, `groupMountsFor`, `resolveCastPool`). A document is created and written only through `lib/documents/core/` (`ensureDocument`, `writeDocument` with `expectedMtime`), behind `guardDocumentWrite` ([document-stores.md](../rules/document-stores.md)).

**Groups and projects are unrelated.** A group (`lib/schemas/group.types.ts`) has members, a store, instructions and state. It has no reference to any project.

**Nothing closes a chat.** The nearest act is Continue Elsewhere. Chat state already declines to guess a group: when a chat's characters belong to different groups, the group tier is left out of the merged view.

**Established facts.** A fact the operator establishes inside one chat (`lib/chat/established-fact.ts`) is framed as true for every model in that chat. Standing facts are the counterpart across chats. The two are not joined in this design.

## Design

### The ledger: `chat_scene_closes`

One row per close, in the main database.

| Column | Meaning |
|---|---|
| `id` | UUID. |
| `chatId` | The chat. |
| `seq` | 1-based position among the chat's closes. |
| `kind` | `filed` (the operator closed the stretch) or `dismissed` (the operator said there was nothing to file). |
| `throughMessageId`, `throughAt` | The last message of the stretch and its timestamp. The timestamp is the fallback address when the message is later deleted. |
| `title` | A short title, editable. |
| `filings` | JSON: one object per scope filed to (`scope`, `ownerId`, `mountPointId`, `path`, `items`, `standingChanged`). A record of where things went, never their text. |
| `createdAt`, `updatedAt` | Timestamps. |

The start of a stretch is not stored. It is the message after the previous close's `throughMessageId`, or the first message of the chat.

The ledger is written only by a new module, `lib/scene-close/`, through one function for each of: file a close, dismiss a stretch, remove the latest close. A grep-test holds other writers off the repository. The repository's methods are classified for the job child like any other ([data-and-jobs.md](../rules/data-and-jobs.md)).

**Removing a close.** Only a chat's latest close can be removed, which keeps stretches contiguous. Removing it deletes the row and retires the episodes that close wrote (`retireMemories`). Filed documents are left alone, since they are ordinary documents the operator may have edited. The stretch returns to the review list.

**Deleted and edited messages.** Editing, swiping or deleting messages inside a closed stretch is allowed and files nothing again. The existing memory cascade applies to the episodes as it does to any memory.

### Drafting

Drafting is one model call for a stretch, made from the route in the parent process, like a swipe. It is not a tool loop and not a background job.

- **What it reads.** The stretch as the room heard it (`stretchHeardByRoom`), labelled by speaker through `resolveSpeakerNames` / `speakerLabel`; the clock from the instance's `MemoryClock`; the rubric and the standing facts of every history on offer; and the leads of each history's newest entries, so it does not repeat them.
- **What it returns.** A title and a list of items. Each item has a lead, the text, an optional time phrase, the scopes it suggests, and either nothing or the bare fact of a world change. One parser in `lib/scene-close/` reads the answer.
- **Suggested scopes are hints.** Every item arrives set to *present only*. The suggestion is shown beside it. The drafter is never offered General as a suggestion.
- **A long stretch.** A stretch over the model's input budget is drafted in consecutive slices, and the dialog shows every slice's items. Nothing is dropped silently.
- **Which model.** The instance setting `sceneCloseProfileId` names the connection profile. Unset, it is the chat's own main profile. In a chat the Concierge has marked Unmoderated, the call is routed as the Concierge's rules require.
- **Voice.** A neutral record-keeper, in the third person and past tense. It does not write in a character's voice.
- **Logging.** The call appears in the chat's LLM Inspector under its own type.

### The close dialog

A `BaseModal`. It can be opened for the chat in front of the operator or, from the review list, for any chat.

1. **Items.** The title, then each item: its lead and text (both editable), a chip per scope on offer, a *world change* toggle with the fact's wording, and a delete button. The operator can add an item by hand. One control sets every item's scopes at once. An item with no chip ticked is *present only*.
2. **Standing facts.** Shown only when a world change was given a wider scope. For each history that receives one, the proposed new standing facts as a diff against the current file, editable.
3. **Confirm.** A summary of what will be written and where.

**Scopes on offer.**

- **Groups:** every group that a character present in the stretch belongs to, including a character the operator plays. Several may be ticked.
- **Project:** the chat's project, when it has one and `resolveProjectStore` answers `ok`.
- **General:** always, listed last.

A scope whose store cannot take a write (disabled, or mid-conversion, per `assertStoreWritable`) is shown disabled with the reason.

### Present only: the episode

Every item, whatever else is ticked, is known to the characters who were present. So a close writes the stretch's episode itself, and the automatic pass does not write a second one.

- The confirmed items go to a memory-extraction job as a new pass, `scene-close`, which makes no model call. It admits one episodic memory per present character through `admitCandidate`, with the event time resolved from the stretch as the episode pass does, and links each to that character's fragments from the stretch.
- Before admitting, it retires automatic episodes whose `sourceMessageId` lies inside the stretch (`retireMemories`). An automatic episode that straddles the boundary is left, and admission's ordinary duplicate rules apply.
- After admitting, it moves the `episode-fold` cursor to the close's last message if the cursor is behind it. The cursor never moves backwards.
- The memory carries a new nullable `sceneCloseId`.

A `dismissed` close does none of this. The automatic episodes for that stretch stand as they are.

If no embedding profile is set, no memory can be saved. The close still records its row and its filings, and the result says plainly that no episode was written.

### Filing to a history

For each wider scope with at least one item, the close writes one entry.

- **Where.** `Knowledge/History/` in the owner's store: the project's store (`resolveProjectStore`), the group's official store (`resolveOwnerStore`), or Quilltap General. The folder is created on first use, which is all it takes for a history to exist.
- **How.** Through the documents core: `ensureDocument` then `writeDocument`. Never a raw write.
- **The file.** `<date> <title>.md`, with a numeric suffix when the name is taken. Frontmatter carries `kind: history-entry`, `date`, `title`, the conversation's title, the chat id, the close id (`scene`) and the names of those present. The body is that scope's items as a bulleted list, each with a bold lead.
- **Size.** If a scope's items would exceed what Knowledge recall sends whole, the entry is split into several files, so each one arrives complete.

Because the folder is under `Knowledge/`, entries are embedded and recalled by the existing injector with no new search code, and a character's access to them follows the store's rules.

**The rubric.** `Knowledge/History/instructions.md`, created with a short default at the first filing. It carries `embed: false`, so it is never recalled as knowledge. The drafter reads it; the operator edits it in plain language. It may say what matters to this history and which projects it usually draws on, which guides the suggested scopes.

### World changes and standing facts

A world change is filed twice: its item goes into the entries like any other, and its fact goes to the standing facts of each wider scope ticked.

- **The file.** `Knowledge/History/standing.md`, with `embed: false`, because it is delivered by its own prompt section and must not also arrive through recall.
- **The proposal.** After the operator has set scopes, one model call per affected history takes the current standing facts and the new facts and returns the whole section rewritten: what is no longer true is replaced, not kept beside its contradiction. The dialog shows it as a diff.
- **The write.** `writeDocument` with the `expectedMtime` read when the proposal was made. A conflict means someone edited the file meanwhile; the dialog proposes again from the new text.
- **Size.** A soft cap of 300 words per history, tunable. The proposal is told to stay under it, and the dialog warns above it.

### What a character is given

| What | Who | How |
|---|---|---|
| The episode | Characters present | Memory recall, as today |
| Standing facts | Every character in the history's scope | A section in system block 1, every turn |
| The newest entries | Every character in scope | A *Recent History* list in the opening recap |
| Older entries | Every character in scope | Knowledge recall, when relevant |

**Standing facts section.** A new module beside standing instructions, with the same scoping: a project's facts for chats in the project, a group's for each responding character who is a member, General's for everyone. It emits nothing when there are no facts, so a chat with no history builds the same prompt as before. The framing tells the model these things are true now and that it may not know how they came about. Order is project, then groups by name, then General. A total ceiling applies; when the files exceed it, the section carries what fits in that order and names the file that was cut short, and the settings card shows a warning.

**Recent History.** `lib/memory/recall/recap.ts` gains a list of the newest entries across the histories in reach, five by default, newest first.

**Scope follows the existing tiers.** A group's history follows its members into any chat. A project's is seen only in that project. A fact that must hold across two projects therefore goes to a group whose members cover both, or to General.

### Reopening the scene

`read_conversation` gains an optional `scene` parameter: a close id. It resolves through the ledger to the chat and the stretch's messages, so it stays correct when interchange numbers shift.

- Recall shows the handle beside an episode that carries a `sceneCloseId`.
- **Only a character who took part in that chat may use it.** An entry filed to a group or a project reaches characters who were not there. If its pointer opened the transcript, the account would leak past the scope the operator chose (rule 4). So entry bodies carry no tool pointer, and the tool refuses a caller who was not a participant.

### The review list

A card on the project's page lists the project's chats that hold an unclosed stretch: a chat whose last message is later than its last close, or that has no close. Newest activity first, paged, with the count of unclosed messages.

- **Close…** opens the dialog for that chat, through its last message.
- **Dismiss** records a `dismissed` close.
- **Dismiss all before…** takes a date. On the day this ships, every existing chat is unclosed, and this is how the operator clears the backlog.

The list is a read through the API, kept current by a realtime topic, never by polling. A chat outside any project is closed from the chat itself and appears in no list. An autonomous room has nobody to choose scope, so its stretches wait here.

### Compression

Closing does not change what is in the live context. When the running summary next folds, it prefers a close boundary as the place to cut: if the latest boundary at or before the edge it would have chosen still frees the tokens it needs, it cuts there. Otherwise it cuts where it would have. This is the last phase and stands apart from the rest.

### The Librarian

The Librarian keeps the histories. She posts one line when a stretch is closed, naming the title and where things were filed, with counts and no item text. The close does not also post a line per document written. Her line follows the staff rule: a persona body for the Salon, and neutral text for a model that is shown staff announcements.

### The Salon

- **Close scene…** in the Chat drawer closes through the latest message.
- **Close scene through here** on a message's icon row closes through that message, when it lies after the previous close.
- A divider in the transcript marks each close. Opening it shows the title, the date, where items were filed, and **Remove** when it is the latest.

Interface wording is written in the house voice at implementation. The labels above are plain placeholders.

### Settings

One card in the Context & Memory group, registered in `lib/settings/registry.ts`:

- **Drafting profile** (`sceneCloseProfileId`): default, the chat's own.
- **Standing facts cap**, in words per history.
- **Recent History entries** in the opening recap, 0 to 10.

### API

All under `/api/v1/`, dispatched by `?action=`, declared in the contract.

| Route | Does |
|---|---|
| `POST chats/[id]?action=scene-close-draft` | Drafts items for the stretch through a given message. Calls the model. |
| `POST chats/[id]?action=scene-close-standing` | Proposes standing facts for the histories that receive a world change. Calls the model. |
| `POST chats/[id]?action=scene-close` | Files the close: the ledger row, the entries, the standing facts, the episode job. An empty item list with `dismiss` records a dismissal. |
| `GET chats/[id]?action=scene-closes` | The chat's closes, for the dividers. |
| `DELETE chats/[id]?action=scene-close` | Removes the latest close. |
| `GET projects/[id]?action=unclosed-stretches` | The review list. |

### Data: migrations, export, backup

- **Migrations.** One creates `chat_scene_closes`; one adds `memories.sceneCloseId`. Each needs a pretty label in `lib/startup/prettify.ts`, and `npm run build:cli-migrations` afterwards.
- **`DDL.md`** gains the table and the column.
- **Export.** A chat's `.qtap` export carries its closes; `qtap-export.schema.json` gains them.
- **Backup and restore.** Closes are backed up with their chat. `ID_FIELDS` gains `chatId`, `memories.sceneCloseId` (missing: null) and a bespoke entry for the ids inside `filings`.
- **Deletion.** Deleting a chat deletes its closes. Filed documents stay.
- **Search and replace.** Entries are documents and are covered already. A close's `title` is a new class of record to consider in `REPLACE_TARGETS`.
- **Instance settings.** The three keys join the key registry, the profile id with its id field.

History files need nothing here. They travel with their stores.

## Out of scope

Each of these was raised and set aside.

- **A note on regenerate.** Asking for a reply to be redone with a stated reason. A separate, smaller feature.
- **The Atlas.** Updating a thing's Atlas entry from a world change, and researching a place into the Atlas when a scene moves there.
- **A list of source projects on a group.** First chosen, then dropped once scope became a choice per item.
- **Enforced append-only, and a Correct action.** Entries are freely editable.
- **A keeper character** who drafts in their own voice, and **characters proposing items**.
- **Folding on close**, and **a prompt at Continue Elsewhere**.
- **A history screen.** A history is browsed in the Scriptorium like any folder.
- **Bringing in a hand-kept history.** One large file reaches characters only as a pointer; splitting it into entries is done by hand for now.

## Phases

1. **Closing, present only.** The ledger, drafting, the dialog with items and no scopes, the `scene-close` pass, `sceneCloseId`, `read_conversation`'s `scene`, the divider, the Librarian's line, the drafting-profile setting. On its own this gives scenes with exact boundaries and a way back to the transcript.
2. **Scopes and histories.** Scope chips, filing to `Knowledge/History/`, the rubric, suggested scopes, *Recent History* in the recap.
3. **World changes.** The toggle, the standing-facts proposal and diff, `standing.md`, the block 1 section and its caps.
4. **The review list.** The project card, Dismiss, Dismiss all before.
5. **Compression** prefers close boundaries.

Each phase ships with its help pages and tests.

## Tests

- **Chokepoints.** A grep-test that only `lib/scene-close/` writes the ledger, and that only the standing-facts module reads `standing.md` on the prompt path.
- **Stretches.** Start derived from the previous close; a close through an earlier message refused when it would overlap; removal allowed for the latest only; a deleted boundary message resolved by `throughAt`.
- **The pass.** Whispers left out; automatic episodes inside the stretch retired and a straddling one kept; the cursor moved forward and never back; one episode per present character; a dismissal changes nothing.
- **Scopes.** Groups offered from the characters present, the operator's character included; no project chip without a project; a disabled store's chip disabled.
- **Filing.** Written through the documents core; name collisions suffixed; an over-size entry split; `standing.md` and the rubric never embedded.
- **Privacy.** A character who was not in the chat is refused `read_conversation` by `scene`; an entry body carries no tool pointer.
- **Delivery.** No history, byte-identical prompt; project, group and General scoping; the ceiling and its order; *Recent History* ordering.
- **The dialog**, as a component test, with scoped queries and generous waits.

## Documentation

- **Help.** New pages for closing a scene and for histories; updates to the pages on episodic memory, the Scriptorium's Knowledge folders, projects, groups, chats and tool use.
- **`docs/FEATURES.md`**, **`docs/developer/GLOSSARY.md`**, **`DDL.md`** and the generated **`API.md`**.
- **Rules.** [memory.md](../rules/memory.md) for the `scene-close` pass; [salon-turn.md](../rules/salon-turn.md) for the standing-facts section; a section for `lib/scene-close/` in the file that fits best.
- **`docs/CHANGELOG.md`** per phase.

## To verify at implementation

- Which function resolves "the chat's own main profile" outside a turn, and the Concierge's routing door for a call in an Unmoderated chat ([concierge-and-images.md](../rules/concierge-and-images.md)).
- Whether the fragment-linking in the episode pass can be called from the new pass as it stands.
- Whether `read_conversation` already limits a character to chats they took part in, and where that rule lives.
- Whether the project tier of Knowledge recall is gated by the project roster. A history inherits whatever the answer is.
- Whether standing instructions are mirrored into Carina's one-off queries in a way standing facts should follow.
- Whether the block 1 section sits inside anything cached per chat that a change to standing facts must invalidate.
- How the summary fold chooses its edge, before phase 5.
- What import does to the chat id and close id written in an entry's frontmatter. Ids in a document are not remapped; the worst case is a pointer that no longer resolves.

## Decisions of record

All on 2026-12-10, by the operator.

| Question | Decision |
|---|---|
| Match the source idea feature for feature? | No. Take the concepts that fit. |
| Who owns a history? | A project or a group. General was added as a scope later. |
| What is closing? | A marker placed at any time, more than once. Ending a conversation is the same act on whatever is unclosed. |
| Who decides how far knowledge reaches? | The operator, at close. |
| Per conversation or per item? | Per item. The default is present only. |
| Which scopes? | Present only, a group, the project, and Quilltap General, listed last and never suggested. |
| A list of source projects on each group? | No. Groups are offered from the characters present. |
| World changes? | Split: the fact to the standing facts at the wider scope, the account where the operator sends it. Not the Atlas, for now. |
| How are standing facts updated? | A proposed rewrite, shown as a diff in the close dialog. |
| Stretches never closed? | A review list on the project's page. No prompt on leaving a chat. |
| Who drafts? | A connection profile the operator chooses, defaulting to the chat's main model, in a neutral voice. |
| May entries be edited? | Freely. No enforced correction trail. |
| May characters write to a history? | Whatever the store's rules allow, as for any document. |
| How does a history reach characters? | Standing facts always; the newest entries at the start of a chat; older ones by relevance. |
| Does closing change the live context? | No. Compression prefers close boundaries when it next folds. |
| Which of the staff? | The Librarian. |

Assumed by the designer and not put to the operator: an item may be filed to several scopes at once; each history has a rubric file; an entry's date follows the chat's Story's Clock setting; one entry per close and scope.
