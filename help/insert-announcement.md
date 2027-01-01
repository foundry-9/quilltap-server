---
url: /salon
---

# Insert an Announcement

> **[Open this page in Quilltap](/salon)**

An announcement is a message that you add to the chat on behalf of someone else. Use it to narrate a change of scene, let a character who is not in the chat speak from offstage, deliver a hint to one character only, or state a fact that everyone should treat as true. The characters' models read what you post as part of the conversation.

## Open the Insert Announcement panel

The button (a megaphone icon) is the first one in the composer's left gutter, the column of small tool buttons beside the message box (the composer is the box you type in). Its label is **Insert announcement**.

1. Click **Insert announcement**. A floating panel titled **Insert Announcement** opens.
2. Choose a sender (see below).
3. Choose who hears it, or leave that empty for everyone.
4. Write the message.
5. Click **Post Announcement**.

The panel is draggable by its title bar and resizable from its lower-right corner, and Quilltap remembers where you left it. It does not cover the chat, so you can scroll, select text and copy a phrase from the conversation while you write.

The message editor supports Markdown formatting such as bold and italics.

## Choose the sender

The **Sender** tabs offer four kinds of announcement.

### Staff

Pick a **Staff member** from the list: The Host, The Librarian, The Lantern, Aurora, The Concierge, Prospero, The Commonplace Book, Ariel, Suparṇā or Pascal the Croupier. These are Quilltap's built-in system voices. The message appears with that sender's name and picture. A staff sender always appears as itself, and you cannot change how it is displayed.

### Off-scene character

This tab lists the characters in your workspace who are not in this chat. Search by name and pick one. Use it for a letter read aloud, a voice through a closed door, or an introduction to someone being discussed but not present.

The message shows the character's name and picture. The character does not join the chat. Adding them as a participant is a separate step (see [Chat Sidebar](chat-participants.md)).

Two menus appear once you pick a character:

- **How should they say it?** The default for most characters is **Use as-is, do not process in-character**: your text is posted exactly as typed. Choose a connection profile instead to have a model rewrite your text in that character's own voice. A connection profile is a saved choice of provider and model (see [Connection Profiles](connection-profiles.md)). Each profile in the menu is listed with its model name, and your character's default is marked **(default)**. If the character is played by you, Quilltap posts verbatim by default so your wording is not changed.
- **System prompt** appears only if the character has more than one system prompt. It picks which one guides the rewrite. The character's default is preselected.

### Custom

Type any name into **Display name**, up to 120 characters, such as "The Narrator" or "A Distant Voice". The message shows that name beside a placeholder picture. Use it for narration that belongs to no character.

### Deus Ex Machina

This tab posts an established fact, something true for everyone with no speaker. The sender and audience options disappear, the box is labeled **Fact**, and the button reads **Establish**. See [Deus Ex Machina](deus-ex-machina.md).

## Make it public or a whisper

Under **Who hears it** is a list of everyone in the chat, with a checkbox beside each name. Characters marked **(silent)** or **(absent)** are listed too, and you are marked **(you)**.

- **Tick nobody.** The announcement is public. Every participant sees it, every character's model reads it as part of the conversation, and it is saved in the chat.
- **Tick one or more names.** The announcement becomes a whisper. Only the people you ticked receive it in their context. The panel says so under the list, the editor label changes to **Whisper**, and the button changes to **Post Whisper**. Click **Make it public** to undo this.

You always see what you wrote, whatever audience you chose. A whispered announcement shows a chip with the whisper coloring and the names of its audience, such as "to Amy", so you can tell it from a public one without opening it.

You can only whisper to current participants. Someone who has left the chat cannot receive it, and Quilltap refuses the attempt rather than saving a message no one will read.

For private notes between you and a character that are not part of the scene, see [Inform](inform.md).

## Let a character speak in their own voice

If you chose an off-scene character and a connection profile, the button reads **Preview in character** instead of **Post Announcement**. This calls the model, so it uses tokens and may cost money with a paid provider.

1. Write a short seed: what you want the character to say or announce. If the audience is private, the label reads **What you want the character to say privately**.
2. Click **Preview in character**. The character composes a line while a short animation plays.
3. Read the proposed line below your seed. You may edit it directly.
4. Click **Post Announcement** to post it, **Regenerate** for another attempt, or **Edit seed** to change what you asked for and start over.

Nothing is posted until you click the post button. The preview is private.

The model is given the character's identity and a recall from their long-term memories (the Commonplace Book) matching your seed. It also gets the list of who is in the chat as the audience. It is told that the character stands outside the conversation and may speak to the people in it. It is not told that it is making an announcement. For a whisper it is told that the line is private and who will hear it, and it sees only those names rather than the whole room. Someone in disguise is named by the disguise. If you change the audience after a proposal has appeared, you need to run the preview again.

A related setting is **Impersonated lines in the character's own words**, which rewrites lines you type while impersonating a character. See [Impersonation Voice](impersonation-voice.md).

## What the characters see

The characters' models receive the Markdown text you typed. When you post as an off-scene character or a custom name, Quilltap adds that name in square brackets before the text, for example `[Ariel] *She drifts closer…*`, so the model knows who spoke. You do not need to put the name in your text. Staff announcements already name themselves in their text, so no prefix is added.

## Announcements are part of the chat

An announcement is a normal message in the chat. You can edit or delete it like any other (see [Message Actions](chat-message-actions.md)). It is included in exports, contributes to summaries, and may produce memories, except that staff messages are not turned into memories. Write announcements with the same care you would give any other message.

## Common questions

**A character ignored the announcement.** Check whether it was a whisper to someone else. A public announcement is read by everyone present, but a character may still choose not to react.

**I want a character to know something without anyone saying it.** Use [Inform](inform.md). An announcement is something said in the scene. An inform is private knowledge that is never spoken.

**The post button is greyed out.** The message is empty, or you are on the **Custom** tab without a display name, or you are on the **Off-scene character** tab without a character chosen.

**The preview came out wrong.** Click **Regenerate**, or click **Edit seed** and give more direction. You can also edit the proposed line by hand before posting.

**The preview said the model returned no content.** The model gave an empty reply. Click **Preview in character** again, choose a different connection profile, or choose **Use as-is, do not process in-character** to post your own words.

**I do not see the character I want.** The **Off-scene character** tab lists only characters who are not already in this chat.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Inform](inform.md) — Private knowledge that is never spoken
- [Deus Ex Machina](deus-ex-machina.md) — Established facts
- [Message Actions](chat-message-actions.md) — Edit or delete an announcement
- [Impersonation Voice](impersonation-voice.md) — Rewriting lines you type as a character
