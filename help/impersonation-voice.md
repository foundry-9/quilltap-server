---
url: /settings?section=composer-spellcheck
---

# Impersonated Lines in the Character's Own Words

> **[Open this page in Quilltap](/settings?section=composer-spellcheck)**

When you take over a character's seat in a chat and type their lines yourself, the lines come out in your voice, not theirs. This is called impersonating. This feature can ask the character's own model to restate your line the way the character would say it. You read the result and decide what to post. Nothing is posted until you say so.

It is a setting in **Settings**, in the **Composer & Display** group, on the **Composer** card. The setting is titled **Impersonated lines in the character's own words**.

## The three settings

| Setting | What happens when you send a line as an impersonated character |
|---|---|
| **Never** (default) | The line goes into the chat exactly as you typed it. |
| **Ask each time** | A panel opens showing your draft. No model is called unless you click **Restate in their voice**. |
| **Always restate** | The panel opens and the character's model starts restating your draft immediately. You can still choose to send your own words. |

If you choose **Always restate**, every restatement is a call to a model, so it uses tokens and may cost money with a paid provider. **Ask each time** spends nothing unless you ask for a restatement.

## When the panel appears

The panel appears only when all of these are true:

- You have taken over a model-controlled character's seat. In the chat sidebar, a participant's card has a button with a person icon labeled **Speak as** the character's name. Click it, and the composer's portrait becomes that character's. See [Chat Sidebar](chat-participants.md).
- The setting is **Ask each time** or **Always restate**.
- You send a line of text.

The panel does not appear in these cases, and the line goes into the chat unchanged:

- You are speaking as a character you play (one ticked under **Chat as…**, or set to **User (you type)**). Those seats have no model voice to consult.
- You send only attachments or tool results.
- The line is a Carina address, such as `@Evangeline:` or `@Evangeline?`. Those are requests for a quick answer from another character, and rewriting one would turn it into something else. See [Carina](carina.md).
- The line is being sent as an established fact (see [Deus Ex Machina](deus-ex-machina.md)). The exact words are what is true, so they are never rewritten.
- You are editing in Document Mode.

When the panel will appear, a small quill badge shows on the portrait in the composer, and the Send button's hover text says what it will do. These are only reminders. They do not do anything.

## Using the panel

The panel is titled with the character's name, such as **In Evangeline's own words**. It is a floating window that you can drag by its title bar and resize from its corner, and Quilltap remembers where you left it. It does not cover the chat. Your text sits at the top under **Your draft**, and you can still edit it.

### Before a restatement

Four buttons are available:

- **Send as written** posts your draft exactly as typed. It is the main button. Cmd+Enter on a Mac, or Ctrl+Enter elsewhere, in the draft box does the same.
- **Restate in their voice** sends your draft to the character's model. This is the only button that spends a request.
- **Edit original** closes the panel and returns you to the composer with your draft and cursor where they were.
- **Cancel** closes the panel and changes nothing.

### After a restatement

The character's version appears below your draft. You can edit it by hand. The buttons are then:

- **Send** posts the character's version. Cmd or Ctrl plus Enter in that box does the same.
- **Regenerate** asks for another version. Edits you made to your draft are included.
- **Send as written**, **Edit original** and **Cancel** work as before.

If the restatement fails, for example because the provider is down or refuses, the panel says so and keeps **Send as written** and **Edit original** available. A failed attempt never traps your draft. While a restatement is being written, **Cancel**, **Edit original** and the other buttons are greyed out until it finishes or fails.

### The two menus

- **How should they say it?** chooses the connection profile (a saved choice of provider and model, see [Connection Profiles](connection-profiles.md)). It starts on **Their own voice**, which is the profile the character already uses for their normal turns. That is nearly always the right choice. Other profiles are listed with their default marked.
- **System prompt** appears only if the character has more than one system prompt. It chooses which one guides the restatement.

Changing either menu discards any version on screen, because it was written with the old choice. It does not ask for a new one on its own. Click **Restate in their voice** when you are ready, so changing a menu never spends a request you did not mean to make.

## What the character is told

During a restatement, the character is treated as being in the room. The model receives:

- The character's identity and system prompt.
- The scene's roleplay template, so that asterisks and quotation marks follow the chat's conventions (see [Roleplay Templates](roleplay-templates.md)).
- The Taboo list (see [Taboo](taboo.md)) and any standing instructions from the project or their groups.
- The last dozen lines of the conversation, shown as the character would see them on a real turn: other speakers are named, and nothing whispered to others is included.
- Memories from the Commonplace Book (the character's long-term memory) that are relevant to your draft.

It is then given your draft and told it is the character's turn: keep the meaning, the people addressed, every specific fact, and any dice notation or `@Name` address exactly as written, say only this, do not continue past it, and do not speak for anyone else. It is given no tools, so it cannot roll dice or look anything up.

Nothing is posted or saved to the chat until you send. Each restatement is logged as a call labeled **Voice Rewrite**, so you can see what these calls cost. Look in the LLM inspector in the Salon, or in the Wire Records section of the Almanack (the system report).

This differs from the off-scene rehearsal in the Insert Announcement panel. There, the character is told they are outside the chat. Here they are told they are in it. See [Insert Announcement](insert-announcement.md).

## Read the result before you send

A model wrote the restated line, so read it. A model asked to preserve the meaning usually does, but not always. It may soften a refusal into a maybe, name something you left unnamed, or reword a dice roll such as `2d6+3` so that the dice tool no longer recognizes it. The instruction forbids these changes, but it is not a guarantee. If the result is wrong, choose **Regenerate**, edit it by hand, or use **Send as written**.

## Common questions

**The panel never appears.** Check the setting is not **Never**. Then check that you are speaking as a model-controlled character you took over, not one you play, and that your line is not a Carina address or attachment-only.

**I only want it sometimes.** Use **Ask each time**. The panel appears, and you click **Restate in their voice** only on the lines you want rewritten.

**The restated line changed what I meant.** Click **Regenerate**, edit the text directly, or choose **Send as written**.

**The restatement failed or came back empty.** Send your own words, or try again. If it keeps failing, try a different profile in **How should they say it?**.

**Pressing Enter did not post right away.** With **Ask each time** or **Always restate**, Enter opens the panel first when you are speaking as an impersonated character.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=composer-spellcheck")`

## Related Pages

- [Chat Composer Settings](chat-settings-composer.md) — The other settings on the Composer card
- [Chat Sidebar](chat-participants.md) — The button that takes over a character's seat
- [Insert Announcement](insert-announcement.md) — The off-scene version of this rehearsal
