---
url: /salon/:id
---

# Message Actions

> **[Open this page in Quilltap](/salon)**

Every message in a chat has a row of small icons under it. You use them to copy, edit, delete, regenerate and re-attribute messages, and to save the images attached to them. This page explains each action, what it changes, and what happens to the memories a message may have produced.

Some background for newcomers. An AI model only "knows" what is in the conversation it is sent each turn, so editing or deleting a message changes what the model sees from then on. Quilltap also writes memories from your conversations (the Commonplace Book is the character's long-term memory), so edits and deletions can affect those too.

## The icon row

The icons sit under each message, next to the time the message was sent. If your settings show token counts, a token badge sits there too. Rest the pointer on an icon, or tab to it with the keyboard, to see its name. Press **Esc** to dismiss the name.

Which icons you see depends on the message:

| Icon | Name | Appears on |
|---|---|---|
| Copy | **Copy message** | Every message |
| Bookmark | **Save image to a photo album** | Messages with an attached image |
| Code / eye | **View source** / **View rendered** | Every message |
| Pencil | **Edit message** | Every message |
| Trash | **Delete message** | Every message |
| Refresh | **Regenerate response** | Character messages |
| Shield | **Try uncensored** | Character messages (not on a Locked chat) |
| Swap | **Re-attribute to a different participant** | Chats with another participant to move the message to |
| Book | **Close the scene through here** | Messages after the chat's latest scene close (Salon chats and autonomous rooms). See [Closing a Scene](scene-closing.md). |
| Crossed-out eye | **Dismiss everything before here** | The same messages |
| Chip | **View LLM request/response logs** | Character messages that have logs |
| Send | **Resend this message** | Your last message, when no reply has followed it |
| Arrows with a count such as 2/3 | **Previous response** / **Next response** | Character messages that have more than one version |
| Chevron up | **Collapse this message** | Messages posted by Quilltap's staff (the Host, the Librarian and others) |

**View source** shows the raw text of the message, including its Markdown, instead of the formatted version. It changes only what you see.

While a message is being regenerated, its icons are greyed out and cannot be pressed.

## Edit a message

You can edit any message in the chat: your own, a character's, and the system messages posted by the Host, the Librarian and the other staff senders.

1. Click the **pencil** icon under the message.
2. Change the text in the box that opens. Any notices described below appear above it.
3. Click **Save**, or **Cancel** to discard your changes. **Save** is unavailable while the box is empty.

When you save:

- The new text replaces the old text. No copy of the old text is kept. If you want to keep alternatives, use swipes (see below).
- The time, speaker and other details stay the same.
- Every later request to the model uses the edited text.
- If a staff message carried a separate, plainer version for the models, that version is dropped and the models read exactly what you wrote.

### The notice about models that have read the message

When the editor opens, Quilltap checks whether any model has already been sent this message. If one has, a yellow notice reading "This line has already been put before a model since it landed" says so and counts how many later model calls have read it. If request logging is off, it counts the character messages written after yours instead.

Your edit changes what future calls see. It does not change replies that were already written in answer to the old words. If a character's reply depended on a typo, edit or regenerate that reply as well.

### The notice about memories

If memories were drawn from the old text, a second notice ("The Commonplace Book holds N memories drawn from…") gives their count and offers a box labeled **Regenerate them on save** (**Regenerate it on save** when there is one memory). It is ticked by default. When ticked, Quilltap retires the old memories and draws fresh ones from the edited text in the background. A message tells you how many were retired. Untick the box to keep the old memories as they are.

Which memories are counted depends on the message:

- For an ordinary message, yours or a character's, it counts the memories of the whole turn: from your message to the last reply before your next one. Quilltap reads and remembers a turn as one piece, so regenerating re-reads the whole turn.
- For a Carina answer, it counts the answering character's memories of that exchange.
- For an established fact, it counts the memories each character was given of it.
- Other staff messages are never turned into memories, so they have none.

Some memories are not counted and always stay, because re-reading the exchange would not write them again: memories from a scene you closed (see [Closing a Scene](scene-closing.md)), episodes (see [Memories With Dates and Places](episodic-memory.md)), memories of other characters that Quilltap drew from a longer stretch of the chat rather than from one turn, keystones, and memories you wrote by hand. If one of these repeats the words you changed, edit it in the character's memory list.

A name, date or amount that Quilltap learned from another message normally has a memory of its own, so it stays too. The exception is a detail that was added to one of the counted memories before version 5.0.3: it is part of that memory, and is replaced with it.

There is one more exception. Memories drawn from a longer stretch and saved before version 5.0.1 look the same as the turn's own memories, so Quilltap counts and replaces them too.

If no connection profile is available to draw new memories with, the notice says so and the old memories stay as written.

If Quilltap says **Saved, but the memories could not be regenerated**, your edit is saved. One possible cause is a damaged memory setting: a card under **Context & Memory** in Settings then says so, and the old memories stay (see [Memory Maintenance](memory-maintenance.md)). Damaged **Cheap LLM Settings** or Concierge settings have the same effect, but their cards do not say so. See [The Concierge](the-concierge.md) for what to do.

## Delete a message

1. Click the **trash** icon under the message.
2. In the confirmation, click the red button. **Cancel** is selected when it opens.
   - For a message with one version, the button reads **Delete message**.
   - For a character message with several swipes (versions made by regenerating it), the button counts them, for example **Delete all 3 swipes**, and the confirmation says that every swipe in the group goes.
3. If memories were drawn from the message's turn, you may be asked what to do with them (see the next section).

Deletion is permanent and cannot be undone. Deleting a character message deletes every swipe in its group, because you cannot delete a single swipe on its own. Replies that followed it stay in the chat, so the conversation may read oddly around the gap. Editing is usually better than deleting when you only want to change what was said.

### What happens to the memories

Quilltap reads and remembers a turn as one piece: from your message to the last reply before your next one. A turn's memories are made from the whole exchange, not from one message at a time. So when you delete one message and its memories, the memories of the whole turn go, including those saved under its other messages. In a long turn that can be many: if a character gave 30 replies in a row, deleting one of them can remove the memories of all 30.

This is also true when you delete the message that began the turn. Its replies stay in the chat, but the memories made from that exchange go, including those saved under the replies. The memories of the turn before are not touched.

Quilltap warns you before that happens. A highlighted notice says how many of the memories belong to other messages of the turn. To keep them, choose **Keep memories**.

What you are asked depends on your **Memory Cascade** settings. With the default setting, Quilltap asks you each time the turn has memories. If you saved a choice, Quilltap follows it without asking, and a choice that deletes memories deletes those of the whole turn. See "How to stop being asked about memories" below. If more memories of other messages turn up before you answer, for example because a background job has just saved some, nothing is deleted yet: Quilltap shows the question again with the new number. The question gives the number of memories drawn from the whole turn, not only from the message you are deleting, and shows these choices:

- **Delete memories too** removes the message and all the memories that were counted. Nothing new is drawn from the rest of the turn. A memory you wrote by hand and attached to the deleted message itself is counted and goes with it; your other handwritten memories stay.
- **Keep memories** leaves the memories in place without a link to a source message.
- **Delete and regenerate** removes the same memories, then reads what is left of the turn and draws new ones from it in the background. This makes one or more calls to a model. If you delete the message that began the turn, the replies that remain become part of the turn before. Only those replies are read again. This choice is not offered when nothing would be left to read: for a Carina answer, an established fact, a character's message in an autonomous room, or a turn whose only reply you are deleting (unless your own message was said as a character you play).

For a Carina answer or an established fact, the count is of the memories drawn from that message alone. A blank reply, a silent message and a tool result produce no memories, so deleting one leaves the turn's memories alone. Quilltap asks nothing, unless an older version saved a memory under that message. A message of yours that holds only pictures still began its turn, so deleting it counts the turn's memories.

Some memories are not counted and stay whatever you choose: keystones, episodes, the memories of a closed scene, and memories drawn from a longer stretch of the chat (if saved by version 5.0.1 or later). Nothing would write them again.

Click **Delete message** to go ahead or **Cancel** to keep the message. If memories were removed, a message in the corner says how many in all.

If the message cannot be deleted, Quilltap says so and its memories are left alone. If the message was deleted but something went wrong with the memories, a message in the corner says which part failed:

- "Its memories would not go quietly": the message is gone, but some or all of its memories may still be there. Delete them in the character's memory list.
- "No fresh memories could be drawn" or "no fresh ones could be drawn": the message is gone, but the turn will not be read again. One cause is that no connection profile is available; the old memories then stay. Another is a damaged memory setting (see [Memory Maintenance](memory-maintenance.md)). If the message says that memories went with it, the old ones were removed; use **Re-extract Memories** to read the chat again.

### How to stop being asked about memories

Tick **Remember this choice** in the question to make your pick the new default. The words beside the box say what you are agreeing to. If your pick deletes memories, every later delete removes the memories of the whole turn, including those of its other messages, and Quilltap does not ask again. Deleting and regenerating have separate saved choices.

If you saved **Always delete memories** or **Delete and regenerate** in version 5.0 or earlier, the choice did not yet say that it covers the whole turn. Quilltap asks you once more when it matters. Your saved choice is already selected and the box is ticked. Click the button to confirm it, and you are not asked again. If you clear the box, only this message is affected and you are asked again next time. **Always keep memories** is not affected.

To change a saved choice, open **Settings**, go to the **Context & Memory** group and open the **Memory Cascade** card. It has two menus, **When deleting a message:** and **When regenerating a response (swipe):**. The default of both is **Ask every time**. See [Background Models and Chat Services](chat-settings-ai-services.md).

## Resend your message

**Resend** is available on your last message when no reply has followed it, or when the reply is blank because generation failed. Notices from Quilltap's helpers, such as a Commonplace Book memory note, do not count as a reply. This lets you recover from a failed turn.

When a reply fails, an error message appears in the corner, and the reason also appears as one line under your message, next to the **Resend** button. The line marks where to start again and says what went wrong, for example that the provider refused the API key. It goes away when you click **Resend** or send another message. It is not saved, so it is gone after you reload the page. If the send failed before your message was saved, your text goes back into the composer instead, and no line appears.

1. Click the **send** icon under your message.
2. Quilltap removes any blank reply and your original message, and places the text back in the composer (the box you type in).
3. Change the text if you like and send it again.

## Regenerate a character message (swipes)

A swipe is an alternative version of a character's reply. Use one when the reply does not suit the character, you want to see a different approach, or the quality was poor. Each swipe is a new call to the model, so it uses tokens and may cost money on a paid provider.

1. Click the **refresh** icon under the character's message.
2. Wait while the new version is written. It appears word by word.
3. Use the arrow icons to move between versions. A counter such as 2/3 shows your position.

Details:

- The same character writes the new version, with their full personality, memories and the scene's context. In a multi-character chat the new version is still attributed to that character.
- The new version is tidied the same way as any reply. A leading name tag such as "[Name]" is removed, and if the model starts writing another character's lines, the new version ends there.
- The original is kept, one swipe away. There is no limit on the number of swipes.
- In a chat with several characters, regenerating a message does not use up that character's turn. If they are still due to speak in the current round, they still will.
- The newest version is the one that counts. Later replies, the chat's running summary and the transcript that characters can search all use it, also while an older version is on screen. Moving back to an older version changes only what you see.
- If the turn has memories, Quilltap asks what to do with them before it writes the new version. See "What happens to the memories when you regenerate" below.
- If the provider returns nothing at all, for example because a content filter blocked it, no blank swipe is saved. The original stays as it was, and you are told the reply was empty.

### What happens to the memories when you regenerate

Quilltap asks the same question as when you delete a message, with the same count and the same notice about memories that belong to other messages of the turn. Nothing is generated, and no model is called, until you answer. The **Regenerate Reply** question has two choices:

- **Delete and regenerate** deletes the old memories of the whole turn once the new version is saved. It then reads the turn again in the background, with the new version in place, and makes new memories. This makes one or more calls to a model.
- **Keep memories** leaves the old memories as they are. No memories are made from the new version.

Click **Regenerate reply** to go ahead, or **Cancel** to keep the message as it is. If more memories of other messages turn up before you answer, Quilltap asks again with the new number.

Tick **Remember this choice** to stop being asked; it works as it does for deleting. In version 5.0 and earlier, regenerating deleted the turn's memories without asking, so Quilltap asks you at least once after you update, unless you had chosen **Always keep memories**. If the turn has no memories, Quilltap asks nothing and reads the turn with the new version in it.

Keystones, episodes, the memories of a closed scene and memories you wrote by hand are not counted and stay. Swiping back to an older version shows it, but does not bring back memories it produced.

If something goes wrong with the memories after the new version is saved, a message in the corner says so. "The old memories would not go quietly" means that some or all of them may still be there. "The turn could not be read afresh" means that no new memories are coming, for example because no connection profile is available; the old ones then stay.

### What you see during a regeneration

- The old message dims and shows a plate reading **Regenerating...**
- The new text streams in. The plate disappears as soon as there is text. Models that cannot stream deliver the whole reply at once, and the plate stays until it arrives.
- A notice above the composer shows the stage, such as gathering memories and context, sending to the model, and then regenerating the reply.
- The composer is shut and the message's icons are greyed out until the new version is saved. This prevents a message typed on top of a turn in flight, or a second regeneration of the same message.
- **Stop**, beside **Send**, ends the regeneration. The new version is thrown away and the original stays as it was. In a chat with several characters, Stop also pauses the chat, as it does for any reply. See [Raising a Hand and Stopping a Reply](interrupting.md).
- If you reload the page, the regeneration goes on. The chat shows that a reply is being written, and the new version appears when it is saved.
- If the character's model shows its thinking, that appears live too. See [Thinking Display](thinking-display.md).

If the regeneration fails, because the provider refuses or stops responding, you get a notice, the old message is restored, and the composer opens again.

You cannot regenerate a message while a reply is being written in the same chat. A notice says so. Wait for the reply to end, or stop it, and click the icon again.

### Try uncensored

The shield icon, **Try uncensored**, regenerates the message exactly as the refresh icon does, but the Concierge sends it to the chat's uncensored provider instead of the character's usual one. Use it when the provider refused or softened a reply. It asks the same question about memories. The chat's moderation setting is not changed. The icon does not appear on a **Locked** chat. See [The Concierge](the-concierge.md).

## Re-attribute a message

Re-attributing changes which character a message belongs to. Use it when the wrong character answered, or the reply suits someone else better.

1. Click the **swap** icon under the message.
2. In the **Re-attribute Message** window, pick another participant.
3. Confirm.

The avatar and name change, and later replies treat the message as that character's. The window warns that memories associated with the message will be deleted. Keystones, episodes, memories drawn from a longer stretch of the chat (if saved by version 5.0.1 or later) and the memories of a closed scene are kept. The icon appears only when the chat has another participant to choose.

If the chat's running summary (the short account of earlier messages that long chats rely on) already covered the message, the summary is discarded, because it credits the old speaker. See the **What happens to the chat's summary when a message changes** section of this page.

To move many messages at once, use **Bulk Replace** (see below).

## What happens to the chat's summary when a message changes

Long chats rely on a running summary, a short account of the earlier messages. If you edit, delete, regenerate or re-attribute a message that the summary already covers, Quilltap discards the summary, because it may still tell what the old message said.

- The copy of the summary in each character's vault (the document store Quilltap keeps for that character), in the `Conversation Summaries` folder, is removed too.
- Quilltap writes a new summary, and new copies, as the chat goes on. A chat that you do not continue, or that is now too short to need a summary, stays without one.
- Until there is a new summary, Quilltap does not offer this chat to its characters as a related past conversation.

Changing a message that the summary does not cover yet leaves the summary and its copies as they are.

Quilltap may be updating the summary at the moment you change a message. If that update has already read the old message, or builds on the discarded summary, Quilltap throws its result away. The summary is updated again as the chat goes on.

## Save an image to a photo album

When a message has an image attached, the **bookmark** icon opens a window for keeping it.

1. Pick the album. The album of the character you play (some apps call this a persona) is at the top and already chosen. Below it are the other characters in the chat, the project's album if it has one, each linked document store, and **Quilltap General** at the bottom.
2. Add a caption if you like. If you leave it blank, the original generation notes are used.
3. Click **Save**.

The image is linked into the album's `photos/` folder and indexed for search. Saving the same image to the same album twice is refused, with a note saying when it was first kept. Saving it to a different album works and does not duplicate the file on disk.

Many pictures in a chat are not attached to any message, such as story backgrounds and character portraits. Open **Gallery** in the sidebar's **Organize** drawer to reach those. See [Chat Gallery](chat-gallery.md).

## Actions that affect the whole chat

These are buttons in the chat sidebar, on the right of the Salon. Open the **Organize** drawer for **Export** and **Export Markdown**, and the **Edit Content** drawer for **Replace** and **Bulk Replace**.

### Replace (search and replace)

1. Open the **Edit Content** drawer and click **Replace**.
2. In **Select Scope**, choose **Current Chat** or **All Chats for Character**.
3. Enter the text to **Find** and the text to **Replace with**. Two checkboxes, **Include chat messages** and **Include memories**, choose what is searched.
4. Review the **Preview**, then confirm with **Replace All**.

Use it to fix a repeated misspelling or change a name across the chat. When memories are included, Quilltap re-reads each changed memory so it is recalled with the new wording. If the embedding provider is unavailable at that moment, that memory is left unchanged and named in the list of errors.

The match is exact and case-sensitive. It covers messages from you and your characters and the system messages in the chat. Records of tool calls are not changed. After messages change, Quilltap rebuilds the chat's searchable archive in the background so that searches by meaning use the new wording.

To change a term in every chat, and in memories, characters and documents too, use the Library's tool instead. See [Search & Replace](search-and-replace.md). While the Library's tool is running a replace, this one is refused with the message "The Library's Search & Replace is running." Wait for it to finish, then try again.

### Bulk Replace (bulk re-attribution)

1. Open the **Edit Content** drawer and click **Bulk Replace**. The **Bulk Character Replace** window opens.
2. Choose **Re-attribute from:** and **Re-attribute to:**.
3. Under **Which messages?**, choose **AI responses only**, **User messages only** or **All messages**. The **Re-attribute from:** menu also offers **Unassigned (You)** when the chat holds messages you wrote as yourself rather than as a character. It covers only those: Staff messages, announcements and tool results are never moved.
4. Confirm.

If some of the messages cannot be saved, the others are still moved, and the message at the end tells you how many. If none can be saved, you see an error.

Memories linked to the changed messages are deleted, except keystones, episodes, memories drawn from a longer stretch of the chat (if saved by version 5.0.1 or later) and the memories of a closed scene. A message tells you how many were deleted.

If the chat's running summary (the short account of earlier messages that long chats rely on) already covered any of the changed messages, the summary is discarded, because it credits the old speaker. See the **What happens to the chat's summary when a message changes** section of this page.

### Export

In the **Organize** drawer, **Export** downloads the chat as a SillyTavern-format `.jsonl` file named after the first character in the chat. It needs at least one character in the chat. **Export Markdown** downloads a readable transcript as a `.md` file. Neither is a full Quilltap backup. See [Chats](chats.md) for more on exporting and importing.

## If something goes wrong

**I cannot edit a message.** Its icons are greyed out while it is being regenerated, so wait for that to finish. A collapsed staff announcement must be expanded first by clicking it. On the Call Board, click the notice to open it (see [Chats](chats.md)). A pending Courier hand-off is answered by pasting, not editing (see [The Courier](the-courier.md)).

**An edit or a re-attribution could not be saved.** Quilltap shows an error, and the message stays as it was. Try again in a moment. If you were re-attributing the message, the memories drawn from it may already have been removed.

**Regenerating gives almost the same reply.** The model's temperature may be low (temperature controls how varied a model's wording is). Raise it in the connection profile (see [Connection Profiles](connection-profiles.md)), or edit your previous message to give the character more direction.

**I do not see swipe arrows.** The message has only one version. Regenerate it once to create a second.

**I do not see the re-attribute icon.** The chat has no other participant to move the message to, or the message is not from a character.

**I do not see Resend.** A reply has already followed your message. Resend works only on your last message while it has no reply.

**A line under my message says the reply went astray.** The reply failed. The line gives the reason. Fix the cause if you can (for example, check the connection profile's API key), then click **Resend**.

**A character still acts on something I edited out.** Replies written before your edit are unchanged. Edit or regenerate those replies, and regenerate the memories in the editor notice.

**I cannot find a keyboard shortcut, a right-click menu, a Clear Chat button or a Regenerate button by the composer.** Quilltap has none of these for messages. Use the icon row under each message. To remove a whole chat, delete it from the chat list.

**Deleting a message left the story confused.** Later messages may refer to what you deleted. Edit the surrounding messages, or use **Replace** to fix names and terms.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Chats Overview](chats.md) — Basic chat functionality
- [Multi-Character Chats](chat-multi-character.md) — Group conversations
- [Chat Sidebar](chat-participants.md) — The drawers that hold the whole-chat actions
- [Chat Settings](chat-settings.md) — Memory and other settings
- [Chat Gallery](chat-gallery.md) — Every image in a chat
- [The Concierge](the-concierge.md) — Refusals and the uncensored provider
