---
url: /salon
---

# Closing a Scene

> **[Open this page in Quilltap](/salon)**

Closing a scene marks a stretch of a chat as finished and files what happened in it. You decide, item by item, who learns of each thing: only the characters who were there, or everyone in a group, a project, or all of Quilltap. You can also say that something changed the world for good.

Use it when the daily sweep of a [running history](histories.md) is too blunt: when you want exact boundaries, when a secret must stay with the characters who heard it, when an event should reach a history the sweep would not send it to, or when you want a world change filed right away.

## How to Close a Scene

You can close through any message after the last close:

- In the chat sidebar, open the **Chat** drawer and click **Close Scene…**. This closes through the latest message.
- On a message, click the book icon (**Close the scene through here**) in the row of icons under the message.

The stretch runs from just after the previous close (or the start of the chat) through the message you chose.

## The Close Dialog

The **Close the scene** dialog opens and a model reads the stretch. A long stretch is read in parts; the dialog shows how many parts remain, and **Stop** keeps what was read so far. If you stop, the close runs only through the last part read. Closing the dialog while it is still reading stops the reading; opening it again starts fresh. If a part fails to draft, the dialog shows the error and a **Try again** button, which picks up where the reading stopped. If the model sends back an empty answer, which can happen when a model that reasons before answering runs out of room, Quilltap retries that part with fewer lines before it reports a failure.

The model sees everything in the stretch, including whispers and when characters arrived and left. It splits an item wherever the audience changes, so that no item tells its readers something they did not hear.

For each item you can:

- Edit the bold lead and the text.
- Change the **Witnesses**: the characters who will remember it. Quilltap works these out from who was in the room when the item's lines were spoken, and who heard each whisper. Click a name to add or remove someone, for example a character who overheard.
- Under **Also file to**, tick a group, the chat's project, or **Quilltap General**. Every item starts at witnesses only. A scope the model thinks fits is marked **(suggested)**; it is never ticked for you, and nothing drawn from a whisper is suggested. Ticking a group or project that keeps no history yet starts one for it, with the daily sweep off.
- Tick **World change** and write, in one sentence, the fact that is now true.
- Click **Remove** to drop the item. **Add an item** adds one you write yourself; its witnesses start as everyone who heard any part of the stretch.

The **Title** is shown to everyone in the chat, so take it only from what the whole room heard.

If a daily sweep already filed part of this stretch, the dialog shows what it filed, so you do not file it twice.

Drafting calls a model, so it may cost money if the model is a paid service. The model is the **Drafting profile** in [Running Histories](histories.md) settings.

## Standing Facts at a Close

When an item is a world change and is filed to a wider scope, **Next: standing facts** shows, for each history it reaches, the proposed new standing facts and the lines that change. Edit the text if you like. Closing the scene writes them; there is no second review.

If a history cannot be read, for example because its store's folder is on a drive that is not connected, or because Quilltap's own record of the project or group is damaged, the dialog names that history and gives the reason, and proposes nothing for it. The other histories are not affected. If nothing at all was proposed, click **Back** and then **Next: standing facts** to try again. Otherwise, add the fact to that history's `standing.md` yourself once the file can be read.

## What Closing Writes

Click **Next: confirm** to see a summary, then **Close the scene**.

- Each item becomes a memory for each of its witnesses. A memory from a close names the scene, and the character can reopen the scene's transcript with the `read_conversation` tool's `scene` parameter. Only characters who took part in that chat can do this.
- Each wider scope gets one entry in its history, dated by the real day the closed stretch ended, not the day you closed it. When the chat keeps story time, the entry also notes the story's date.
- The automatic episode memories inside the stretch are replaced by the close's memories, for each witness who receives one. A character you took off every item's **Witnesses** keeps their automatic episodes. The memories a character formed turn by turn during the stretch are kept and linked to the close's memory. If no memory could be saved (for example, no embedding profile is set), the automatic episodes are left in place. Episode memories written before Quilltap 4.19 are not replaced; they stay beside the close's memories.
- A line from the Librarian appears in the chat naming the title and how many items went where, without the items themselves.
- The daily sweeps skip the stretch from now on: what you kept to the witnesses stays with them.

If no embedding profile is set, no memory can be saved; the close still files its entries and says that no memory was written. It says the same when the task that writes the memories could not be added to the queue.

If your embedding provider is down or does not answer when the memories are written, the memories that could be saved are kept. The **Memory Extraction** task in the [Tasks Queue](system-tasks-queue.md) is marked **Failed** and is tried again after a delay, up to three times in all, over about three minutes. A retry saves only the memories that are missing. The automatic episodes stay until every memory has been saved. If the last try fails too, the task becomes dead: the witnesses who missed out do not get the memory, and nobody's automatic episodes are replaced.

## If Something Could Not Be Filed

Sometimes a scene closes but one of its histories cannot take its entry, for example because its store's folder is on a drive that is not connected, or because its store is frozen. The close is kept, and everything else is filed as usual. The dialog stays open, names each history that is missing its entry, and gives the reason.

- To file what is missing, fix the cause and click **Try again**. Entries that were already filed are not filed a second time.
- To leave it as it is, click **Done**. You cannot try again after that, and the daily sweeps do not file the entry later. The items stay in the close's record: click the divider to read them, and copy them into the history yourself.

The dialog also names a history whose standing facts could not be written. **Try again** does not write standing facts. Add the change to that history's `standing.md` yourself once the cause is fixed.

If the dialog says that the daily sweeps have not been told to pass over the stretch, click **Try again**. Until they are told, a sweep may file from it.

## Dismissing a Stretch

Sometimes nothing in a stretch should be filed anywhere, for example a private scene the daily sweep must not record.

- In the close dialog, click **Dismiss the stretch**.
- On a message, click the crossed-out eye icon (**Dismiss everything before here**) to dismiss everything before that message without reading it.

A dismissed stretch writes no memories and no entries, and the daily sweeps pass over it.

## The Divider and Removing a Close

Each close leaves a divider in the chat, such as **Scene closed: The fair**. Click it to see the title, the date, each item with its witnesses, and where items were filed.

Only the latest close can be removed. Open its divider and click **Remove**. The memories it wrote are retired, and the automatic episode memories for that stretch are written again, either by the next daily maintenance or, if the chat has already moved well past the close, by a short background job right away. Only the removed stretch is reread; later parts of the chat are not.

If you remove a close right after filing it, Quilltap may ask you to wait, because the close's memories are still being written. Try again in a moment, once that work has finished. Entries it filed to a history stay; delete them from the history's card if you want them gone.

Editing or swiping messages inside a closed stretch is allowed and files nothing again. The memories the close wrote stay as they are, also when the chat's memories are regenerated. If you delete a message and choose to delete its memories, a close's memory attached to that message goes with it.

## Effect on Long Chats

Closing does not change what is in the model's context right now. When a long chat is next summarized, the summary stops at a close that falls inside the turns it is about to fold, so a scene is not summarized together with the start of the next one.

## Common Questions

- **The book icon does not appear on a message.** Closes go in order: only messages after the latest close can be closed through.
- **A character remembers something they should not.** Open the divider of the latest close, **Remove** it, and close again with that character off the item's **Witnesses**.
- **A scope chip is greyed out.** That history's document store is frozen or being converted. Hover the chip to see why.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Running Histories](histories.md) — the daily sweep, entries and standing facts
- [Memories With Dates and Places](episodic-memory.md) — how characters remember what happened
- [Message Actions](chat-message-actions.md) — the icons under each message
