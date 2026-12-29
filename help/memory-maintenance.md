---
url: /settings?section=memory-maintenance
---

# Memory Maintenance

> **[Open this page in Quilltap](/settings?section=memory-maintenance)**

A character's long-term memory is called the Commonplace Book. Every conversation adds notes to it. After months of use, a well-loved character can hold tens of thousands of notes, which slows things down and fills the memory with many notes that say nearly the same thing. **Memory Maintenance** tidies this automatically. For one character at a time it folds near-copies together, combines related notes into a single **digest** (a summary note), moves the least-used notes to an **archive**, and, only if you ask, deletes archived notes that a digest has replaced.

This page also covers the other memory cards that live in the same part of Settings: **Extraction Grain** (how often notes about other characters are written, with an hourly limit) and **Repair Missing Embeddings**.

Maintenance is **off by default**. Nothing it does destroys a note you wrote by hand. Notes it removes from everyday use are archived, not deleted.

Most of it costs nothing. Folding and demotion are plain arithmetic. Only **Consolidate** calls a model (one call per cluster of notes), and it is off until you turn it on. Embeddings are used to measure how alike notes are, so a default embedding profile is needed (see [Embedding Profiles](embedding-profiles.md)). For the whole picture of what Quilltap remembers and what it costs, see [Recall Relevance](memory-recall-relevance.md).

## Where to find it

1. Open **Settings** and go to the **Context & Memory** group.
2. Open the **Maintenance** card. **Extraction Grain** is a card in the same group, and **Repair Missing Embeddings** is below the **Advanced** divider.

The old Housekeeping, Consolidation and Near-Duplicate Folding cards have been merged into the one **Maintenance** card. Links to the old cards open it.

## Active and archived memories

Every memory is on one of two shelves:

- **Active** memories are the ones a character can actually recall: the standing list in every prompt, the memories shown for each turn, what one character remembers of another, and the recap at the start of a chat.
- **Archived** memories are kept but no longer shown to the model. They still stop the same fact being written twice. The character can still find them by searching its own memory, where they are marked "(archived)". You can browse them in the character's memory list.

A memory moves to the archive in one of two ways: it is over the cap and among the least protected, or a digest has replaced it. If the conversation brings up something the cap archived, the memory returns to the active shelf. If it brings up something a digest has absorbed, the digest is reinforced instead. A note the cap archived is also considered by the next consolidation, so what it said can be folded into a digest.

## What a round does

A maintenance round runs the steps below in this order. A step that is switched off is skipped.

1. **Fold near-duplicates.** Automatic notes that say the same thing about the same person on the same occasion are merged into the sturdiest one. Two notes from different messages are merged only when the note being merged away has no name, date or amount that the other lacks, so that editing one message does not lose what another one added. A difference in ordinary wording does not keep them apart: if one note adds only "with a brass spring", they are merged and those words are not kept. A different in-story time does not keep them apart either, if both notes have one. A stray detail is kept as a footnote only between notes from the same message, or between notes drawn from longer stretches of a chat. This is arithmetic only. No model is called.
2. **Consolidate.** A model combines clusters of related notes into digests (see the section on consolidation).
3. **Demote over the cap.** If the character has more automatic notes in active use than the cap allows, the least protected ones go to the archive until the count is back inside the cap.
4. **Retire old archive notes.** Archived notes that a digest replaced, and that have been archived longer than your retention window, are deleted. This only happens if you set a window.
5. **Refresh the Commonplace files.** The copies of its digests in the character's vault (the document store Quilltap keeps for that character) are rewritten for any digest the round changed.

A round can take several minutes, so it looks at each note again just before it archives or deletes it:

- **Step 3** leaves a note active if you made it a keystone, or a chat brought it up again, since the round began. The character can then stay slightly over the cap until the next round.
- **Step 4** deletes a note only if it is still archived and still replaced at that moment. Bringing up a note that a digest has absorbed strengthens the digest and does not save the note. A note that was archived because a newer memory contradicted it does return to active use when a chat states it again, and is then kept.

Because consolidation comes before the cap, the cap only counts what is left after related notes are combined. Hand-written notes, digests and keystones are never folded, demoted or deleted by any of this. Archived notes are never folded.

## When maintenance runs

With **Enable automatic maintenance** ticked, a round starts:

- **Once a day**, five minutes after startup and then every 24 hours the server is running (skipped at startup if a scheduled round finished in the last 20 hours). This is a safety net for characters whose memories grew while you were not chatting with them.
- **When a character nears the cap**, which means nine-tenths of it. Quilltap checks after new notes are written, not more than once every two minutes per character, and not again for at least 15 minutes after a demotion, or for an hour after a round that barely made a dent.
- **When many new notes pile up.** Once more than the **Watermark** number of active notes have never been considered by consolidation, a consolidation round starts, no more often than every six hours. This needs the **Consolidate** switch on.

The **Consolidate** switch works on its own. If it is on and automatic maintenance is off, the daily round and the watermark still consolidate.

Rounds run as background jobs, so they never hold up a chat. Only one round runs for a character at a time. A second request for the same character joins the one already waiting.

## The switches

On the **Maintenance** card:

| Setting | What it does | Default |
|---|---|---|
| **Enable automatic maintenance** | Allows the daily round and the near-the-cap rounds. | Off |
| **Fold near-duplicates** | Step 1. Needs automatic maintenance on. | On |
| **Consolidate** | Step 2. Has its own switch because it calls a model and costs money. | Off |
| **Demote over the cap** | Step 3. Needs automatic maintenance on. | On |
| **Retire old archive notes** | Step 4. Needs automatic maintenance on, and a retention window. | On |
| **Archive retention** | Days an archived note that a digest replaced is kept before it is deleted. Blank means never. | Blank |

With a blank **Archive retention**, step 4 does nothing at all. The clock starts when a digest replaces the note. A note the cap archived is never deleted until a digest has replaced it. When an archived note is deleted, its digest's note count is corrected, but the digest itself is never deleted. It was written to outlive the notes it replaced.

The switches control only the rounds Quilltap starts on its own. A round you start by hand (**Run maintenance...**, the **Maintenance** button on a character's memories, or `quilltap memories maintain`) runs the steps you pick, whatever the switches say.

## The cap

The **Per-character cap** is the number of automatic notes a character may keep active before the cap starts archiving them. Hand-written notes, digests, keystones and archived notes do not count. The default is 2000. You can set any whole number from 100 to 100,000.

Under the cap, **Per-character overrides** lists each character with two numbers: how many notes are **counted** against the cap and how many are **exempt**. The counted number turns red when it is over that character's cap. Type a number next to a character to give it its own cap, or clear the box to use the global cap.

### What the cap protects

When a character is over its cap, Quilltap archives exactly as many notes as the excess, starting with the least protected. Protection is a blended score of four things:

- **Content.** The importance rating, fading with a 30-day half-life and capped, so importance alone can never make a note permanent. A fresh note rated 0.9 counts no more than a fresh note rated 0.4. To be safe, a note must also show signs of use.
- **Reinforcement.** How many times the note has been observed again. A retelling close enough to be a near-copy writes no new note but still counts, so facts a character is told consistently are well established.
- **Links.** How many related notes point to it.
- **Recent use.** Whether the note actually reached a character in the last 90 days, either shown in a turn or returned by a search the character ran. Opening it yourself in the memory list does not count.

The most each part can add to the 0 to 1 score is 0.40 for content, 0.25 for reinforcement, 0.10 for links and 0.10 for recent use. An **episode** (a dated account of an event, see [Memories With Dates and Places](episodic-memory.md)) also gets a flat 0.10, because an episode is the hardest note to write again. Reinforcement and links count for less with each addition: the first few matter more than the next ten. Age and neglect are already in the score, so there is no separate "old and unimportant" rule. The cap works from the bottom of this ranking: the lowest scores go to the archive first, and when scores tie, the older note goes first.

### Keystones

A **keystone** is a memory you mark as always remembered (see [Recall Relevance](memory-recall-relevance.md)). Maintenance never touches one. It is never folded into another note, never becomes part of a digest, is never archived for lack of room, and does not count against the cap. A new retelling can raise its reinforcement count, but it does not add text to a keystone. Only you change its words. Deleting a keystone is up to you.

## Consolidation

Consolidation is the step that costs model calls. For one character it does the following:

1. **Sorts the active notes by subject**: what the character remembers about each other person, about itself, and notes about nobody in particular. Notes the cap archived that no digest has yet replaced are brought back in for this step.
2. **Groups related notes into clusters.** Within each subject, notes whose meaning is close (measured with your embedding profile) are grouped. Notes younger than 7 days are left to settle. Notes about a dated event are grouped only with notes about events within a day of it, and become **episode** digests.
3. **Asks a model to combine each cluster**, one call per cluster. The model writes one or more digests that keep names, dates, numbers and promises, with the newer fact winning where old notes disagree. It may leave a note standalone when it is too different to fold, and it reports contradictions. A hurt and its later repair are treated as one thread: the digest leads with the forgiveness and keeps the old hurt as a clause. A digest may not invent anything. Every sentence must trace to a note the model was given, and an answer that does not account for its notes is thrown away.
4. **Files the result.** Each digest becomes an active memory, marked **Digest** in the memory list. The notes it replaced move to the archive, each pointing to its digest, and links from other memories are redirected to the digest. Where two notes contradicted each other, the older goes to the archive, as long as the newer version stays active. A hurt that has been mended is marked resolved. It stays where it is but ranks well below the repair when recalled.
5. **Copies the digests into the character's vault**, one file per subject: `Commonplace/<Name>.md`, and `Commonplace/Self.md` for the character itself. When two subjects have the same name, or names that differ only in letter case, the second one's file has the start of its id after the name, such as `Commonplace/<Name> (1a2b3c4d).md`. The top of each file says which character it is about, so do not change that line. The hand-written `Others/` folder is never touched. Memory extraction reads these files, so once something has been digested, the extractor treats it as already known. The copy is written only after the round's changes are safely saved. If you delete a digest yourself, its subject's file is rewritten without it. If you delete the last digest about someone, their file is removed.

A round handles at most a set number of clusters, biggest first, so a large backlog drains over several rounds. Chats whose Concierge setting is **Locked** or **Unmoderated** are respected: digests drawn from them are written under the same rules as the chats they came from.

## Consolidation particulars

Open **Consolidation particulars** on the card to change:

| Setting | What it does | Default |
|---|---|---|
| **Connection profile** | The model that writes digests. Blank uses your cheap LLM. | Cheap LLM |
| **Cluster threshold** | How alike two notes must be (0 to 1) to share a cluster. Higher makes smaller, tighter clusters. | 0.72 |
| **Cluster threshold (Built-in)** | The same, used when your default embedding profile is the Built-in (TF-IDF) one, which compares shared words and scores even close notes modestly. | 0.30 |
| **Smallest cluster** | The fewest notes worth a digest. It falls to 2 once the notes are older than twice the Mature-after setting. | 3 |
| **Largest cluster** | The most notes sent to the model in one call. | 30 |
| **Mature after (days)** | Notes younger than this are left alone. | 7 |
| **Clusters per run** | The most model calls one round makes. | 40 |
| **Watermark** | How many never-considered active notes bring a round. | 150 |

A more capable model writes noticeably better digests, which matters because a digest outranks the notes it replaced. Use a strong model for the first large backlog and the cheap one for the daily trickle.

## Running maintenance yourself

Click **Run maintenance...** on the card.

1. Choose a character, or **Every character**.
2. Tick the steps you want. All are ticked by default.
3. Optionally enter **Cap for this run** to try a different cap. It is used for this run only.
4. Click **Dry run** to see what would happen, or **Run for real** to queue it.

A **dry run** does all the planning, and for consolidation all the model calls, but writes nothing. It shows the groups it would fold, each proposed digest next to the notes it would replace, how far over the cap the character is, and how many notes would be archived. A dry run that includes consolidation spends one model call per cluster, so it handles at most 10 clusters and works on one character at a time. Dry runs without consolidation can cover every character at once.

**Run for real** queues the round in the background and runs the chosen steps whatever the switches say. The same dialog opens from the **Maintenance** button in a character's memory list, with that character already chosen.

### The ledger

The **ledger** at the bottom of the card shows, for each character maintenance has visited since the server last started, when each step last ran and why (**daily round**, **nearing the cap** or **by hand**), plus a line about what the last round did. It refreshes itself when a round finishes. `quilltap memories status` prints the same information.

## Before you switch it on

On an instance with a long history, rehearse first:

1. If your instance is older than version 4.3, run **Repair Missing Embeddings** first (see below).
2. Open **Run maintenance...**, choose **Every character**, untick **Consolidate** and click **Dry run**. The table shows how many near-copies each character would lose and how far each is from the cap.
3. Try a consolidation dry run on one character before you enable it for all.

## The memory list

Open **Characters** (Aurora, where characters are managed), pick the character, open the **History** tab and find the **Memories** card:

- The **Search memories** box, a sort menu (**Created Date**, **Updated Date** or **Importance**) and a source menu (**All Sources**, **Auto-generated**, **Manual** or **Consolidated (digests)**) narrow and order the list.
- The tier menu shows **All Memories**, **Active** or **Archived**. Archived memories are labeled **Archived**.
- An archived memory that something newer replaced shows **Superseded by a newer memory**. Click it to see the replacement. Usually it is the digest the memory was folded into, or, when two memories contradicted each other, the one with the newer version of the facts. It can also be a note that showed this one was out of date as soon as it was written (see "Out-of-date notes" below). If the old fact is stated again later, the archived memory returns to active use.
- Digests carry a **Digest** badge and say how many notes they were made from. Choose **Consolidated (digests)** in the source menu to show only digests.
- Keystones carry a **Keystone** badge. **Keystones only** narrows the list to them.
- **Maintenance** opens the run dialog for this character.

## Extraction Grain: notes about other characters

> Deep link: [/settings?section=memory-extraction-grain](/settings?section=memory-extraction-grain)

The **Extraction Grain** card controls how often a character writes down what it notices about other characters. A character's notes about itself are always written every turn, at most two per turn (a third only when one records a dated or placed event). Choose one for **Observations of others**:

- **Hybrid (recommended)**, the default. Observations of others are gathered each time the chat's running summary is updated (every several turns), with each thread stated once and at most three notes per person per stretch (**Fold candidates per subject**, fewer when the connection profile's reply limit is small: one note for each 8,000 tokens of reply, never fewer than one). Between folds, only weighty observations at or above the **Per-turn importance floor** (0.75 by default), such as promises and new standing facts, are written straight away.
- **At the fold only.** Only the stretch-at-a-time notes. Nothing about others is written per turn. This is the cheapest.
- **Every turn.** Notes about others after every turn. This is the most thorough and the most repetitive.

Short chats that never reach a summary are caught up by the daily round once they have been quiet for two hours, as long as they were used in the last 30 days.

### Hourly limits

The same card has **Rate limits**, which slow new notes at the point they are written. Maintenance tidies afterward, and the limit prevents the pile from forming. They are off by default.

Tick **Limit how quickly a character takes notes** and set:

- **Notes per hour**: the most new notes one character may take in an hour (default 20). At the limit, the character writes no more notes from that exchange.
- **Begin choosing at**: the share of the limit (default 0.7) past which only important notes are kept.
- **Importance floor**: the least importance a note must have after that point (default 0.7).

The count is kept in memory, so a server restart starts the hour fresh. Rebuilding history (Regenerate Memories, **Re-extract Memories**, an imported chat) is never held to the limit and never counts toward it. If you keep pressing **Run maintenance...**, turn the limits on as well.

### Out-of-date notes

Some notes describe how things stand at the moment, such as "Tobias doesn't know about the job offer yet." Once the character tells him, that note is out of date. Consolidation would retire it eventually, but it leaves notes alone for their first 7 days. Until then, the old note could make the character act as if the news were still a secret.

So whenever a new note is written, Quilltap checks it against the most similar notes the character already has. This applies to notes of importance 0.5 or more that have a close neighbor. A model is asked whether either note makes the other out of date: a secret that has been told, a plan that has been carried out, or a question that has been answered. The out-of-date note moves to the archive, marked as superseded by the note that replaced it.

The rules are deliberately cautious:

- People don't un-learn news. Once any note says someone was told something, a note saying they don't know it is out of date, even if it was written later.
- Events stay true. A note that something happened is never retired because something else happened afterward.
- Different feelings or opinions, and facts that simply disagree, are left alone.
- Hand-written notes, digests and keystones are never retired this way.

The check costs one extra call to your cheap model, made only when a new note has a close neighbor. It is skipped when history is rebuilt (Regenerate Memories, **Re-extract Memories**, an imported chat) and during a dry run. A retired note is archived, not deleted. You can still find it in the memory list, marked as superseded, and if the character states the same thing again later, the archived note returns to active use.

## Repair Missing Embeddings

An embedding is the set of numbers Quilltap uses to find memories by meaning. Older Quilltap versions sometimes wrote memories with none, for example when the embedding provider was briefly unavailable. Such memories cannot be found by meaning and are invisible to folding and consolidation.

The **Repair Missing Embeddings** card (below the **Advanced** divider) shows how many memories lack one. Click **Backfill up to 500 memories** to queue them, and repeat for large backlogs. The jobs run in the background. If nothing is missing, the button reads **Nothing to backfill**. `quilltap memories validate --repair --write` queues them too, and also removes links that point at notes that no longer exist. Without `--write` it only reports what it would do.

## If something goes wrong

**Nothing seems to happen.** Automatic maintenance is off by default. Check **Enable automatic maintenance**. If a character is under the cap, nothing is demoted. Look at the ledger to see what the last round did.

**Consolidation did nothing.** Check that **Consolidate** is on, that notes are older than **Mature after (days)**, that at least **Smallest cluster** related notes exist, and that embeddings exist (see **Repair Missing Embeddings**).

**The report says a digest is too long to revise.** A digest longer than 12,000 characters is left as it is, and so are the notes grouped with it, because a rewrite could lose part of it. Edit the digest to shorten it, or split it into several memories. The next round takes the notes up again.

**A character is over the cap but nothing is archived.** The cap counts only automatic notes in active use. Open **Run maintenance...** and look at the dry run. After a demotion that barely helped, automatic demotion rests for an hour.

**A memory card shows an error and no controls.** Quilltap could not read the saved setting, so it does not show you the default in its place. Close the page and open it again. If the error stays, restart Quilltap.

**A memory card says the saved value was damaged.** The card shows the parts of the setting that Quilltap could keep. Until you save it, Quilltap extracts no new memories and does no maintenance, for any character, because it will not archive or delete by a setting it cannot read. Click **Save as shown** beside the message to keep what you see. The Extraction Grain and Maintenance cards each hold two settings that are saved separately, so changing another control on the card may not repair the damaged one. Quilltap also refuses to regenerate memories until the setting is saved, and removes none. To form the memories that were missed in the meantime, run **Re-extract Memories** for those chats (see [Regenerate the Commonplace Book](memory-regenerate.md)).

**The report says that the Cheap LLM or Concierge settings are damaged.** Those settings choose the model that writes digests, so no digests were made. The rest of the maintenance ran as usual, and the notes are considered again in the next run. In Settings, open **Cheap LLM Settings** under **Connections** and the cards under **Moderation**, change any one setting on each to save the rest, and check the others.

**I lost a memory.** Archived memories are still in the character's list under **Archived**. Only **Retire old archive notes**, with a retention window set, deletes anything automatically, and only notes a digest already replaced.

**Digests are poor.** Choose a more capable model under **Consolidation particulars**. If you delete a poor digest, the notes it replaced become candidates for consolidation again on the next round. Regenerate Memories does not remove a digest that still has source notes behind it (see [Regenerate the Commonplace Book](memory-regenerate.md)).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=memory-maintenance")`

## Related Pages

- [Recall Relevance](memory-recall-relevance.md) — how recall prefers digests and leaves the archive alone
- [Embedding Profiles](embedding-profiles.md) — folding and consolidation measure likeness with these
- [Regenerate the Commonplace Book](memory-regenerate.md) — rebuild a chat's memories from scratch
- [Memories of a Character You Play](memory-playing-a-character.md) — how repairs and agreements are recorded
- [The Command Line and the Commonplace Book](cli-memories.md) — `quilltap memories maintain`, `status` and `validate --repair`
- [Chat Settings: The Staff Behind the Scenes](chat-settings-ai-services.md) — the cheap LLM, and memory cascade preferences for deleting messages
