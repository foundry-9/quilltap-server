---
url: /settings?section=taboo
---

# Taboo: Phrases Characters Must Not Say

> **[Open this page in Quilltap](/settings?section=taboo)**

Language models fall into habits. A stock phrase such as "that's not nothing" can turn up in every character's mouth, and soon the characters all sound alike. Taboo is a list of phrases that you do not want any character to use. Quilltap adds the list to every character's instructions, telling them to avoid each phrase.

## What a Taboo entry covers

Characters are told to avoid each entry in three ways:

- **Word for word.**
- **In every inflection**, meaning with the tense, number or word form changed.
- **In rewordings and near-variants** that reach for the same stock formula. If you ban "weight-bearing", a near-variant such as "load-bearing" is covered as well.

Characters are also told to say what they actually mean instead, in plain, specific words. A ban on its own tends to leave a gap that the model fills with the nearest similar phrase.

Finally, characters are told never to mention, quote or hint at the list itself. Without that instruction, characters tend to joke about the things they have been told not to say.

This works by instruction, not by filtering. Quilltap does not scan or edit replies. A model follows the instruction most of the time, but it is not a guarantee.

## Add and remove phrases

1. Open **Settings**, go to the **Characters & Prompts** group and open the **Taboo** card.
2. Type a phrase into **Forbidden phrase** and press **Enter**, or click **Add**.
3. To remove a phrase, click the **x** on its badge under **Forbidden phrases**.

Changes save immediately and a message confirms each one.

Limits and behavior:

- Enter one phrase at a time. A phrase can contain commas, so commas cannot be used to separate phrases.
- A list holds up to 500 phrases, and each phrase can be up to 200 characters.
- Spaces around a phrase are trimmed.
- A phrase that is already on the list, ignoring capital letters, is refused with the message "That phrase is already forbidden."
- The list stays in the order you added the phrases.

## Where it applies

There is one list for the whole instance. You cannot set a different list for one character or one chat.

The list applies to your characters' conversational replies: a normal turn in the Salon, a regenerated reply or alternative swipe, and the turns characters take among themselves in autonomous rooms (see [Autonomous Rooms](autonomous-rooms.md)). It is also part of the instructions used when a character restates a line you typed while impersonating them (see [Impersonation Voice](impersonation-voice.md)).

It is not applied to every kind of model call. It does not cover text you type, plain staff announcements, an off-scene character's announcement written in their own voice (see [Insert Announcement](insert-announcement.md)), a quick `@Name:` answer from another character (see [Carina](carina.md)), or the help chat.

If the list is empty, nothing is added to any prompt, so a character's instructions are exactly as they were before.

The list is stored with your other instance settings, so a full backup includes it and a restore brings it back.

## Cost

The list is added to the stable part of each character's instructions. Many providers keep that part cached between turns, so the list is paid for only once rather than on every message. Changing the list invalidates that cached copy, so make your edits together rather than one at a time if you are watching costs.

Keep the list short and specific. Every entry is text read by every character on every turn. Add the phrases that really bother you, not every phrase you have ever tired of.

## Common questions

**A character still used a banned phrase.** The ban is an instruction, and models sometimes slip, especially in long chats or with smaller models. Try adding a variant of the phrase, or regenerate the reply (see [Message Actions](chat-message-actions.md)).

**A character is making jokes about the forbidden list.** Characters are told not to mention it. If a particular model still does, switch to a stronger model for that character.

**I want a phrase banned for only one character.** That is not possible with Taboo. For one character, add a line to their system prompt (see [Character System Prompts](character-system-prompts.md)).

**I want to stop my own typing from using a phrase.** Taboo affects only what characters say. To fix your own typing, use text replacement (see [Chat Composer Settings](chat-settings-composer.md)).

**Nothing happens when I press Add.** The button stays disabled until you type something. If you see an error under the box, the phrase is too long, already present, or the list is full at 500.

**The card says the saved value was damaged.** Quilltap could not read the whole list, so it shows the phrases it could keep. No phrase is forbidden until the list is saved again. Click **Save as shown** to keep the phrases you see, or add or remove one, which also saves the list.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this setting:

`help_navigate(url: "/settings?section=taboo")`

## Related Pages

- [Chat Settings](chat-settings.md) — The rest of the chat-wide defaults
- [Chat Composer Settings](chat-settings-composer.md) — Text replacement for your own typing
- [Roleplay Templates](roleplay-templates.md) — Per-chat instructions on style and formatting
- [Character System Prompts](character-system-prompts.md) — Per-character instructions
