---
url: /salon/:id
---

# Using Templates in Chats

> **[Open this page in Quilltap](/salon)**

Every chat in the Salon (Quilltap's chat screen) can have its own roleplay template. A template is a set of formatting rules that tells the AI how to mark dialogue, actions and asides, and tells Quilltap how to display them. This page shows how to pick a template when you start a chat, how to change it later, and what changes when you do. For what the built-in templates look like, see Roleplay Templates.

## What a template does in a chat

When a template is active in a chat:

- Its formatting instructions are added to what the model is told on every reply, so the model writes in that format.
- The text of each message is styled by the template's rules, and the message composer gets the template's formatting buttons.
- The same template applies to every character in the chat. You cannot give two characters in one chat different templates.
- Each chat is independent. Changing one chat's template does not affect any other.

If a chat has no template, the model writes in its own natural style and Quilltap uses its fallback display rules, which style text in double quotation marks as dialogue.

## Choosing a template when you create a chat

The **New Chat** form has a **Roleplay Template** list, under **More options**.

1. Open the form to start a new chat.
2. Press **More options**, then open the **Roleplay Template** list.
3. Pick a template, or **No Template**.

The list starts on the template the chat would get anyway. The project's default is used if the chat is in a project that has one. Otherwise your global default is used, and **No Template** if you have none. That choice is marked **(default)**. Built-in templates are marked **(Built-in)**.

Good to know:

- Once you pick a template by hand, adding characters or switching projects no longer changes your pick.
- If no templates exist at all, the list is not shown.
- You can change the template later, so the choice here is not final.

## Changing the template in an open chat

1. Open the chat.
2. Open the **Chat Sidebar** on the right. If it is collapsed, use the expand control at its edge.
3. Open the **Chat** section.
4. In the **Roleplay Template** list, choose another template, or **No Template**.

There is no Save button. The change is saved as soon as you choose, the list is disabled for a moment while it saves, and a message confirms "Roleplay template updated". If saving fails, a message says so and the list returns to the previous template. Try again.

**No Template** stays in force until you pick a template again. A project or global default is applied only when a chat is created, so it does not replace your choice later.

The same section also holds the other per-chat settings, such as the project, the image provider, the story's clock and the **Tools…** and **Run Tool…** buttons.

## What changes when you switch

- **New replies** use the new template's instructions from the next message on. For a character who answers through [The Courier](the-courier.md), click **Use full context** on their next turn to send them.
- **Existing messages** are not rewritten. They keep the text they were written with, so a chat can show mixed formatting after a switch.
- **Your own messages** are not rewritten either. The composer's formatting buttons change to match the new template.

For example:

```
[Message 1 - written under the old template]
[Message 2 - written under the old template]
>> you switch templates <<
[Message 3 - written under the new template]
```

You can switch as often as you like. Switching mid-story is useful when the story changes tone, or when a template is not working.

## Which template should I use?

- For a chat that looks like a novel, use **Novel**. Narration is plain prose and dialogue is in quotes.
- For classic chat roleplay with actions in asterisks, use **Standard**.
- For a style with separate marks for narration, spoken words and thoughts, use **Quilltap RP**.
- For a format of your own, such as scripts or ranks at the start of a line, create a template. See Roleplay Templates Settings.
- If you do not want formatting rules, choose **No Template**.

Test a new template in a short chat before you rely on it. Models differ in how well they follow formatting rules, so a template that works with one model may need an example added to its prompt for another.

## Defaults and inheritance

A chat gets its starting template from, in order: the choice you make on the **New Chat** form, the project's default, then your global default. See Roleplay Templates Settings for the global default and Project Settings for the project default.

To go back to the default in an existing chat, pick the same template in the **Roleplay Template** list. The default is not marked in this list. Look it up in Settings, under **Roleplay Templates**.

## If something goes wrong

**The responses do not follow the template.** Check the **Roleplay Template** list shows the template you expect. Then check the character's own system prompt for formatting rules that conflict with it. Try a more capable model, or add an example to the template's prompt.

**Nothing changed after I switched.** Only new replies change. Send a message and read the next reply. If the character answers through [The Courier](the-courier.md), click **Use full context** on that turn, because the shorter bundle leaves the template out.

**The list is greyed out.** It is disabled while a change is saving. Wait a moment. If it stays disabled, reload the page.

**My template is not in the list.** Reload the page. Check it was saved under **My Templates** in Settings, in the **Characters & Prompts** group.

**An older chat has no template although a default is set.** Defaults are applied when a chat is created, not afterward. Choose a template in the **Roleplay Template** list.

**The template disappeared after I deleted it.** A deleted template cannot be applied. Pick another in the **Roleplay Template** list.

**There is no Roleplay Template list in the sidebar.** Open the **Chat** section. The list is not in the Participants section.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Roleplay Templates](roleplay-templates.md) — what templates are and how the built-in ones work
- [Roleplay Templates Settings](roleplay-templates-settings.md) — create and edit templates, and set the default
- [Chat Sidebar](chat-participants.md) — a tour of the Chat Sidebar sections
- [The Composer and Your Typing](chat-settings-composer.md) — the formatting buttons a template adds
- [Project Settings](project-settings.md) — a project's default template
