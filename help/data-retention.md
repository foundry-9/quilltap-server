---
url: /settings?section=data-retention
---

# Data Retention

> **[Open this page in Quilltap](/settings?section=data-retention)**

Quilltap keeps every chat message you and your characters have written, indefinitely. As a chat runs, though, it also builds temporary working data: caches that speed up the next turn, pre-rendered pages, and the raw replies and "thinking" traces models send back. This data can be rebuilt on demand, and in old chats it just takes up space.

The **Data Retention** setting controls how long a chat can sit idle before Quilltap's nightly housekeeping clears that working data. It never touches the conversation itself.

## Change the setting

1. Choose **Settings** on the rail.
2. Open the **Context & Memory** group.
3. Open the **Data Retention** card.
4. Set **Keep inactive chats' working data for** to a number of days.

The value can be from 1 to 3650 days. The default is 30. It applies to the whole instance; there is no per-chat setting. A longer window means less tidying and a larger database. A shorter one saves space, at the cost of a little extra work when you return to an old chat, because the cleared data is rebuilt then.

## What counts as idle

A chat is idle when no one has spoken in it for the number of days you set. "Spoke" means you or one of your characters. Messages from Quilltap's own staff (for example the Host's room notes, the Lantern's image notes, or tool reports) do not count as activity, so a chat does not stay "active" just because Quilltap posted a note in it.

## What is cleared

Once a chat passes the threshold, the nightly sweep clears:

- **Regenerable caches**: the compression cache, pre-rendered message text, and the precompiled character introductions Quilltap builds for each chat. Nothing you can read is lost, and whatever a later reply needs is made again automatically.
- **Model scratch work** on old messages: the raw provider replies, the thinking or reasoning traces, and memory-extraction debug logs. The messages themselves are untouched.
- **Superseded pictures**: old story backgrounds and old portraits that Quilltap drew for the chat and that nothing shows any more.

## Which pictures are cleared

Only two kinds of picture are ever cleared from an idle chat: story backgrounds, and the portraits Quilltap draws of a character in an outfit. Even then, a picture stays when any of these is true:

- The chat shows it now.
- It is in a photo album, or somebody has filed it in another folder of a character's document store.
- A character uses it as their portrait, or as their avatar in any chat.
- It is a portrait, and older messages in any chat are drawn with it.
- It is the newest portrait of that character in that outfit. Quilltap uses it again when the character next wears the outfit.
- It is an older portrait for which Quilltap did not record the outfit.
- A message in another chat has it attached, another chat uses it as its background or as a portrait, or it was also filed for another chat.
- It is a project's background or your profile picture.
- It is less than a day old.

An old background or portrait goes even if a message in the same idle chat announced it. That message then shows a placeholder instead of the picture. To keep a picture, save it to a photo album.

When Quilltap cannot read what still uses a picture, it keeps the picture and tries again the next day. A picture also stays while Quilltap cannot tell whether an album holds it, for example because a document store's folder is on a drive that is not connected.

## What is never cleared

At any age, Quilltap keeps your messages, files you attached, pictures a character made with the image tool, memories, conversation summaries, search indexes for conversations, and anything you saved to a photo album.

## Search stays complete

Semantic search (finding a conversation by meaning rather than exact words) relies on embeddings, which are lists of numbers describing each part of a conversation. They are small, so Quilltap keeps them for every chat, however old. Searching your whole history works the same for last year's chat as for this morning's, with nothing to re-index.

If a conversation seems to be missing from search results, for example after an interrupted render or an embedding provider outage, you can rebuild its index. In the Salon's chat list, each chat card has a search index badge. Click it to re-render and re-index that chat. Its tooltip tells you whether the chat is transcribed and indexed.

## Other things Quilltap tidies automatically

These run on their own schedules, apart from the setting on this page:

- Finished background tasks are removed after 7 days, and tasks that failed every attempt after 30 days. See [Managing Tasks](system-tasks-queue.md).
- Closed terminal sessions and their transcripts are removed after 30 days.
- Once a day, leftover search-index entries are removed: conversation chunks (the searchable pieces of a chat) whose chat was deleted, and embedding records for memories, chunks and help pages that no longer exist. Conversations indexed by an older version as one oversized chunk are split again so they can be searched. See [Conversation Records and Search](scriptorium.md). `npx quilltap maintenance status` reports this backlog. `npx quilltap maintenance run --write`, run while Quilltap is stopped, removes the leftover chunks and records; the re-splitting happens only when Quilltap is running. It also removes stored file contents that no file in your document stores (the collections of files in the Scriptorium) uses any longer. If that step fails, the command finishes the others, says what went wrong and ends with an error. Running this command does not replace Quilltap's own daily clean-up, which still runs on its own schedule.
- A file you attached in the Brahma Console, or for Calliope in the theme editor, but never sent is deleted a week after you attached it. See [Brahma Console](brahma-console.md).
- LLM request logs follow their own retention setting, **Keep LLM logs for**, 30 days by default. Change it in the **LLM Logging** card in the **Data & Maintenance** group. See [LLM Logs](system-llm-logs.md).
- The Log (the shared book characters write lines in) keeps every line by default. To have old lines removed, set **Keep Log lines for** on **The Log** card in the **Context & Memory** group. See [The Log](the-log.md).

## Get the disk space back

The nightly sweep frees space inside the database file, but the file itself does not shrink until it is compacted. To return the space to your disk:

1. Stop Quilltap. The command refuses to run while the server holds the instance lock, and the lock can take up to five minutes to clear after you stop it.
2. In a terminal, run:

```
npx quilltap db optimize
```

This compacts every database and refreshes the query statistics. If your data is not in the default location, add `--data-dir` followed by the path, or `--instance` followed by an instance name. See [Data Directory](data-directory.md).

## Space saved automatically

Independently of this setting, Quilltap stores three kinds of bulky data more compactly. Nothing is discarded and nothing changes in what you can read, search or export.

- **Images added to a document store** are re-encoded to a sensible size when they are filed. The dimensions are unchanged. Images in a `.qtap` import are restored exactly as packed.
- **The record of prompts and replies** shown in the LLM log viewer is compressed. It reads back identically.
- **The rendered conversation transcripts** Quilltap keeps for searching are compressed too.

These savings are freed inside the database files, so run the compaction above to see the space come back.

## Common questions

**The database is large. What should I do first?**
Lower the retention window if your chats are old, and shorten LLM log retention. Then stop Quilltap and run `npx quilltap db optimize`. Large uploads in document stores are usually the biggest consumer of space; the [Almanack](the-almanack.md) shows what takes space.

**I opened an old chat and the first reply was slow.**
That is the cleared caches being rebuilt. Later turns are fast again.

**Will this delete my old chats?**
No. It clears rebuildable working data and the old pictures described under **Which pictures are cleared**, above.

**The setting looks right, but old chats are not tidied.**
Quilltap tidies nothing when it cannot read this setting or the saved value is damaged. It tries again the next day, and the server log says so. If the saved value is damaged, the card says so, and shows 30. Enter the number of days you want, which can be 30, and the setting is saved afresh.

**Can I turn it off?**
Set a very long window, up to 3650 days (about ten years).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this setting:

`help_navigate(url: "/settings?section=data-retention")`

## Related Pages

- [Chat Settings](chat-settings.md) — the rest of the chat-wide defaults
- [Memory Maintenance](memory-maintenance.md) — the Commonplace Book's own tidying
- [Conversation Records and Search](scriptorium.md) — semantic search over documents and conversations
- [Data Directory](data-directory.md) — where the database files live
- [The Log](the-log.md) — the characters' shared book and how long it keeps its lines
