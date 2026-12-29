---
url: /settings?section=conversation-summaries-regenerate
---

# Regenerate Conversation Summaries

> **[Open this page in Quilltap](/settings?section=conversation-summaries-regenerate)**

Long chats are summarized as they grow (a cheap LLM writes a running summary that stands in for the older messages, which costs a model call each time and is part of how Quilltap keeps long chats inside the model's context window). Each summary is copied into the vault of every character in the chat who may read it (a vault is the character's own private store of files). Before a character speaks, Quilltap searches those copies for past conversations that relate to the current one, and hands the character a short list of them. The **Regenerate Conversation Summaries** button copies every existing summary into the vaults again. Use it to fill in older chats or to repair the copies.

This is a one-time repair tool, not routine upkeep. The copies stay current on their own.

## Where to find it

1. Open **Settings** and go to the **Context & Memory** group.
2. Scroll below the **Advanced** divider to the **Regenerate Conversation Summaries** card.

## What the button does

When you click **Regenerate conversation summaries**, Quilltap goes through every chat that already has a summary. For each one it writes the summary into the `Conversation Summaries/` folder of every character who took part, whether the character is played by an AI or by you. The exception is a character who joined without **Include chat history in context**: if the summary covers anything said before they joined, they get no copy, and any copy they already have is removed.

- **It does not write new summaries.** It copies the summary the chat already has. A chat that has never been summarized has nothing to copy and is skipped. So is a chat whose summary was discarded because you changed a message it covered, until the chat goes on and is summarized again.
- **It is safe to run more than once.** Each copy is filed under the chat's permanent identifier, so a second run replaces the files instead of adding duplicates. The only files it deletes without replacing are copies a character should not have, as described above.
- **It does not ask for confirmation, and it does not call a paid model.** The copies are then split up and embedded (turned into searchable numbers) with your active embedding profile, so an embedding provider that charges per request will see some usage.
- **It runs in the background.** You can leave the page or close the tab.

Chats whose characters are archived are not written to.

## When to use it

Use the button when:

- You have chats from before Quilltap kept these copies, and you want their characters to be able to recall them.
- The summary file format changed in an update and you want the old files brought up to date.
- A character added without the chat history still has a summary copy from version 5.0.1 or earlier, and you want it removed now.
- You think the copies have drifted from the chats, for example after restoring a backup or importing chats.

If none of these apply, leave it alone.

## Watching progress

While the job runs, the **Sum** chip in the toolbar lights up, and the card shows how many regenerations are in flight. When the count is gone, every summary has been copied. Embedding the new files may keep the **Emb** chip lit a little longer. You can also look at the Tasks Queue card (see [Managing Tasks](system-tasks-queue.md)). This job runs in the lowest-priority lane, so on a busy instance it waits until chats and live work are quiet.

## How the copies keep their names

A chat's title can change over time, and the file name in the vault is based on the title. Each time Quilltap starts, it checks every summary file against its chat. If the chat has been retitled, Quilltap renames the file and updates the title written inside it, so a character reminded of a past chat sees its current name. Files are matched to chats by identifier, not by name. Files that already match are not touched, and a file whose chat has been deleted is left where it is.

If another file in the folder already has the name, the first part of the chat's identifier is added to it, for example `The Regatta (3f2a9c1e).md`. If that name is taken as well, Quilltap does not write over either file: a copy that is already in the vault keeps the name it has and gets the new text, and a chat with no copy there yet gets none until one of the names is free.

## If something goes wrong

**The button did nothing visible.** The work happens in the background. Watch for the **Sum** chip, or check the Tasks Queue card.

**A message says a regeneration is already in progress.** A previous run has not finished. The existing run continues; wait for it.

**A chat's past conversations never show up for a character.** Check that the chat has a summary at all (very short chats may not), that the character was a participant in it, that they were not added without the chat history (see [Chat Sidebar](chat-participants.md)), and that an embedding profile is set up. See [Embedding Profiles](embedding-profiles.md). Then run the button once.

**Characters are not offered past conversations on every turn.** By default the list is refreshed when a chat opens, when a new summary is written, and when someone refers to the past. To refresh it every turn, turn on **Consult past conversations every turn** on the **Recall Relevance** card (see [Recall Relevance](memory-recall-relevance.md)).

**Is this the same as Regenerate Memories?** No. That button deletes and rebuilds a character's memories. This one only copies summaries. See [Regenerate the Commonplace Book](memory-regenerate.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=conversation-summaries-regenerate")`

## Related Pages

- [Regenerate the Commonplace Book](memory-regenerate.md) — rebuilds chat-derived memories, which is a different thing from these summaries
- [Recall Relevance](memory-recall-relevance.md) — how past conversations are offered to a character each turn
- [Embedding Profiles](embedding-profiles.md) — the summary files are searchable because they are embedded with the active profile
- [Managing Tasks](system-tasks-queue.md) — watching and controlling background jobs
