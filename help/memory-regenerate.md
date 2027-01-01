---
url: /settings?section=memory-regenerate
---

# Regenerate the Commonplace Book

> **[Open this page in Quilltap](/settings?section=memory-regenerate)**

The Commonplace Book is Quilltap's name for a character's long-term memory: short notes that Quilltap writes after each exchange and recalls in later chats. **Regenerate Memories** deletes the memories that came from your chats and writes them again from the chat history, using the extraction pipeline as it works today. Use it when you want old memories rebuilt under new rules. Be aware that it is slow, it calls a language model for every turn of every chat, and it cannot be undone.

## Where to find it

1. Open **Settings** and go to the **Context & Memory** group.
2. Scroll below the **Advanced** divider to the **Regenerate Memories** card.

To rebuild only one chat, use **Re-extract Memories** instead (see "Rebuilding just one chat" below).

## What it does

When you click **Delete and regenerate all memories** and then **Rebuild memories** in the confirmation, Quilltap does the following for every chat:

1. **Deletes the chat's extracted memories.** It also removes them from the character's search index, so they cannot come back in a search.
2. **Splits the chat into turns.** Each message from the user begins a turn, and the replies up to the next user message belong to it. The character's greeting before your first message is a turn of its own. In an autonomous room, where no user speaks, each character's contribution is a turn.
3. **Queues one extraction job per turn.** Each job runs the current extraction rules and writes new memories. The hourly rate limit on the Extraction Grain card does not apply to a rebuild.
4. **Rebuilds observations of other characters.** Under the default setting, notes about other characters are gathered from stretches of the conversation, not turn by turn. The rebuild resets that bookmark and reads the whole chat from the first message to the last, sixty messages at a time.
5. **Rebuilds the chat's episodes.** An episode is a short, dated account of an event, written when part of the chat is folded into its summary (see [Memories With Dates and Places](episodic-memory.md)). The rebuild writes them again for every part of the chat that has already been folded. Parts not yet folded are handled in the normal course of the chat.

Memories left over from chats you already deleted are removed too, because nothing remains to rebuild them from.

If Quilltap cannot read a chat, for example because its saved record is damaged, it leaves that chat's memories as they are. The same goes for a chat whose messages cannot be read at all. If only some of a chat's messages are damaged, the rebuild goes ahead with the rest: memories that came from the damaged messages are deleted and are not written again.

## What it leaves alone

These are never deleted by a regenerate:

- **Memories you wrote by hand** (source **Manual**).
- **Keystones**, which are memories you marked "always remembered".
- **Digests** that still have source notes behind them. A digest is a summary note that Memory Maintenance writes in place of a cluster of related notes (see [Memory Maintenance](memory-maintenance.md)). A digest whose source notes are all gone is removed.
- **Memories of a scene you closed.** You confirmed these yourself when you closed the scene (see [Closing a Scene](scene-closing.md)). The episodes already written for the closed part of the chat also stay, and the rebuild writes new episodes only for what came after the close.
- **Memories of a character who has no place in the chat.** The rebuild writes memories only for the characters who belong to the chat, including any you have removed from it. If you import a character as a duplicate, the copy's memories still belong to the original's chats, but the copy itself does not, so its memories stay. So do those of a character who only answered a question in the chat without joining it.
- **Archived memories.** These are older notes that maintenance has moved out of everyday recall.
- Memories that were never tied to a chat, such as project notes.
- **Damaged memories that Quilltap cannot identify.** If a memory's record is so damaged that Quilltap cannot tell whether you wrote it, or whether it is archived, it stays. A digest whose list of source notes is damaged stays too, and so does an episode that may belong to a scene you closed. Other damaged memories are deleted with the rest.

**Delete Memories**, which removes a chat's memories without rebuilding them, does not make all of these exceptions. It also deletes the memories of characters who have no place in the chat, and the episodes already written for the closed part of a chat. It keeps the others.

The rule about a place in the chat also does not apply to a chat you have deleted. A full regenerate removes the memories left over from it for every character, including the copy of a duplicated one.

To remove one of these on purpose, delete it from the character's memory list. A damaged memory may be missing from that list, and then it cannot be deleted there.

## Before you start

- **Cost.** Every turn of every chat is sent to a model again, and every new note is embedded again. On a large instance with a paid provider this can be a lot of calls. Memory extraction uses your cheap LLM (see [Chat Settings: The Staff Behind the Scenes](chat-settings-ai-services.md)), and embedding uses your default embedding profile, so check what those two cost first.
- **A connection profile is required.** If you have none, the button reports an error and nothing is deleted. The rebuild uses the profile you named as the default cheap profile. If none is named, or it no longer exists, it uses your default connection profile, or the first one if none is marked as the default.
- **Your memory settings must be readable.** If one of the cards under **Context & Memory** says that its saved value was damaged, the button reports an error and nothing is deleted, because the new memories could not be written. Click **Save as shown** on that card and try again (see [Memory Maintenance](memory-maintenance.md)). The same happens when the saved **Cheap LLM Settings** or the Concierge's settings are damaged, because they choose the model. The message then names the card. Change any one of its settings to save it again, look the others over, and try again.
- **Unmoderated chats.** A chat set to **Unmoderated** uses an uncensored profile for its extraction. Quilltap picks the profile you named as the uncensored text profile on **The Uncensored Desk** card in **Moderation**, if it is a cheap profile. Otherwise it picks any connection profile marked both cheap and uncensored-compatible. If it finds neither, it uses the standard cheap profile. See [The Concierge](the-concierge.md).
- **Hand edits to extracted memories are lost.** If you edited an automatic memory, the edit goes with it. Copy anything you want to keep into a manual memory or a keystone first.
- **Pressing it again restarts the sweep.** If you click the button while a sweep is running, Quilltap cancels the memory jobs that have not finished and starts over. This includes ordinary memory extraction, jobs that failed and are waiting for another try, and jobs you paused on the **Tasks Queue** card. The rebuild covers their part of the chats. The memories of a scene you have just closed are still written.
- **No undo.** Take a backup first if the memories matter (see [Backup & Restore](system-backup-restore.md)).

## Watching progress

The **Mem** chip in the toolbar shows how many memory jobs are waiting. The card also shows a line such as "In flight: 3 chat wipes, 120 extractions". When everything reaches zero, the rebuild is finished. Memories appear gradually as jobs complete, so a character's memory list will be smaller than before for a while. You can close the page; the work continues.

These jobs run in the lowest-priority lane, so they wait while you are chatting or other jobs are running. How many background jobs run at the same time is set by the **Simultaneous Labours** slider at the top of the **Tasks Queue** card in the **Data & Maintenance** group. The default is 4 and the range is 1 to 32. See [Managing Tasks](system-tasks-queue.md). Raise it if your provider can take more parallel calls.

## Rebuilding just one chat

Open the chat's sidebar, unfold the **Edit Content** card and choose **Re-extract Memories**. You can also click the memory count badge on the chat's card in the Salon list or in the **Conversations** section of a character's **History** tab. Its tooltip reads "Memories: click to delete and re-extract". Quilltap asks first (the button reads **Rebuild memories**), then does the same wipe and rebuild for that one chat only. It costs the same kind of model calls as the full version, for one chat. Your **Cheap LLM Settings** choose the model. When they go by the chat's own provider, that is the connection profile of the first active or silent character that Quilltap plays. If that profile was deleted, it is the next such character's, and then your default connection profile. It checks first that a connection profile is available, that the chat has messages and that no memory setting is damaged. If a check fails, it reports the problem and deletes nothing. Using it again on the same chat starts over: when the new run begins, the chat's memory jobs that have not finished are cancelled and one new job is queued for each turn, so no turn is counted twice. Jobs that failed and are waiting for another try, and jobs you paused, are cancelled too. If the first request is still being prepared, the two become one. The same **Edit Content** card has a **Delete Memories** action that removes a chat's extracted memories without rebuilding them, after a confirmation whose button reads **Delete memories**. It is greyed out when the chat has no memories.

## When to use it

Use a full regenerate when:

- The extraction rules have changed in an update and you want your old memories to follow them. For example, older memories may record an agreement that nobody actually accepted, which newer rules avoid.
- A long-running chat has produced many duplicates or low-quality notes that you would rather rebuild than remove one by one.
- You imported a large archive and want every memory to pass through today's rules.

Do not use it for routine tidying. That is the job of Memory Maintenance.

## If something goes wrong

**Nothing seems to happen.** Look at the **Mem** chip and the "In flight" line on the card. If both are empty and the character still has no memories, check that you have a connection profile and a working cheap LLM.

**The memory count is lower than before.** Rebuilding takes time, and the new rules may keep fewer notes than the old ones. The hourly rate limit does not apply to a rebuild, but Quilltap still skips near-duplicates and trivial notes.

**One chat's memories were not rebuilt.** Quilltap may not have been able to read that chat. Its old memories are still there. The job for that chat gets one attempt and is not tried again. It adds to the **dead** count on the **Tasks Queue** card but is not listed there, and the reason is in Quilltap's log. If the cause was temporary, such as a busy database, run **Re-extract Memories** for that chat again. A chat whose record was already damaged when you started a full regenerate gets no job at all. If it has memories, its ID is in Quilltap's log.

**No chat was rebuilt, and the "In flight" line went back to zero at once.** Before a full regenerate starts on any chat, it reads the list of your chats and finds which chats your memories came from. If either cannot be read, for example because the database was busy, the whole run stops there. No chat is queued and no memory is deleted. The memory jobs that were waiting when you clicked are gone, and the next full regenerate covers their part of the chats. This first job also gets one attempt and is not tried again. It adds to the **dead** count on the **Tasks Queue** card, and the reason is in Quilltap's log. Once the cause is gone, click **Delete and regenerate all memories** again.

**The button reports "No connection profiles found".** Add a provider and connection profile first (see [Connection Profiles](connection-profiles.md)).

**Memories are missing from search after a rebuild.** Embeddings are generated as part of extraction, and a note is saved only once it is embedded. If your embedding provider was down, the memory tasks are tried again after a delay. If a task used all its attempts before the provider came back, some or all of the memories from its part of the chat are missing. Run the rebuild for that chat again once the provider works.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=memory-regenerate")`

## Related Pages

- [Memory Maintenance](memory-maintenance.md) — routine tidying, digests, the cap and the archive
- [Episodic Memory](episodic-memory.md) — the dated episodes that a rebuild writes again
- [Regenerate Conversation Summaries](conversation-summary-regenerate.md) — copies chat summaries into character vaults, which is a different job
- [Embedding Profiles](embedding-profiles.md) — a rebuild writes new embeddings with the active profile
- [Chat Settings: The Staff Behind the Scenes](chat-settings-ai-services.md) — the cheap LLM that does the extraction
- [Managing Tasks](system-tasks-queue.md) — the Simultaneous Labours slider and the job queue
