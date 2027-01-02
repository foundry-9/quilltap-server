---
url: /aurora/:id?section=prompts
---

# Character Subprompts

> **[Open this page in Quilltap](/aurora)**

A subprompt is a short instruction you attach to a character and switch on or off for individual chats. Use one when you want a character to behave a little differently in one conversation ("Keep replies brief", "No spoilers", "We are at a funeral") without editing their system prompt. A system prompt is the character's standing instructions to the AI model, the text that tells it who to play and how. Subprompts add to it.

You write and manage subprompts on the character's **Prompts** section. You choose which ones are active when you start a chat, and you can change that at any time during the chat.

## How subprompts differ from system prompts and scenarios

- A **system prompt** is the character's main instruction set. A chat uses one system prompt at a time. See [Character System Prompts](character-system-prompts.md).
- A **subprompt** is a small addition. A chat can use any number of them, or none.
- A **scenario** describes the setting: a room, a situation, a moment in the story. A subprompt directs the character's behavior. If you are describing a place, write a scenario instead.

If a subprompt grows to several paragraphs, consider making it a system prompt of its own.

## Write a subprompt

1. Open the character in Aurora and choose the **Prompts** section.
2. Scroll to the **Subprompts** card, below the system prompts, and click **+ Add Subprompt**. If the character has none yet, the button reads **Create First Subprompt**.
3. Enter a **Title** (required, up to 100 characters). The title is what you see in the chat pickers. Examples: "Keep it brief", "Speak in verse", "No spoilers".
4. Write the **Instruction** (required) in the editor.
5. Click **Create**. When you edit an existing subprompt, the button reads **Update**.

Write the instruction to the character, in the second person: "You never reveal the ending," not "Ariadne never reveals the ending." Subprompts go to the character the same way the system prompt does, and nobody else reads them. Markdown works, and `{{char}}` and `{{user}}` are replaced with the character's name and the user's name, as they are everywhere else.

Each card on the list shows the title, the file path in the vault (the document store Quilltap keeps for that character), and the start of the instruction. Use the pencil button to edit and the bin button to delete. Deleting asks first, in a small box with a **Delete subprompt** button.

## Where subprompts are stored

Every subprompt is a Markdown file in a `Subprompts/` folder in the character's vault (the character's private document store in the Scriptorium). Quilltap creates the folder when you save the first subprompt. The subprompt's `id` and title are in the file's frontmatter, and the instruction is the body:

```markdown
---
id: be-terse
title: Be terse
---
You keep every reply under three sentences unless asked for more.
```

The `id` is how chats remember which subprompts they use. When you create a subprompt, Quilltap makes the id from the title and uses it as the file name too. Changing the title later changes neither the id nor the file name, so chats that use the subprompt keep it.

You can also open these files in [The Scriptorium](mount-points.md) and edit them there, or add a new `.md` file to the folder yourself. A file with no `title` in its frontmatter shows its file name as the title. Leave the `id` line as it is: if you change it, chats that used the subprompt lose it.

The character's **Vault** card on the **Details** section counts how many subprompts the vault holds.

The AI Wizard and the Character Optimizer never write or change subprompts. They are yours alone.

## Renaming a subprompt file

You can rename a subprompt's file in the Scriptorium, or a character can rename it with a document tool, as long as it stays directly in the `Subprompts/` folder. Chats that use the subprompt keep it, because Quilltap finds the subprompt by the `id` in its frontmatter, not by its file name.

This works only for a file that has an `id` line. Quilltap writes that line when you create a subprompt and each time you update it on the character's **Prompts** section. Two kinds of file may not have one yet:

- A subprompt created before Quilltap 4.17 that you have not updated since.
- A file you added to the folder yourself.

Until such a file is updated, its file name (without `.md`) is its identity, and renaming it unticks it in every chat that used it. To rename one of these safely, first open it with its pencil button on the character's **Prompts** section and click **Update** (you do not need to change anything), then rename it.

If two files carry the same `id` (for example, after you copy a file in the Scriptorium), the file whose name matches the id keeps it. If neither name matches, the file that comes first in alphabetical order keeps it. The other file is treated as a separate subprompt, identified by its own file name, and gets that as its `id` the next time you update it.

## Choose subprompts for a chat

Each character in a chat has its own list of active subprompts. The same character can be terse in one chat and talkative in another. Subprompts are offered for characters the AI plays. A character you play yourself (some apps call this a persona) does not get the picker.

### When you start a chat

In the New Chat dialog, each AI-controlled character has a **Subprompts** dropdown under their system prompt selector. When you start from the character and the picker is hidden, it is under **More options**. The closed dropdown shows how many are active, for example "2 of 5 in play". Open it and tick the subprompts this chat should use.

At the bottom of the list, **New subprompt…** opens the editor without leaving the dialog. The new subprompt is ticked automatically.

If you let the character choose their own opening outfit, the active subprompts are shown to them while they choose. A subprompt that says "you are in mourning" affects the outfit as well as the conversation.

### During a chat

Open the [Chat Sidebar](chat-participants.md) and find the character's card in the **Participants** drawer. The **Subprompts** dropdown there works the same way, including **New subprompt…**.

A change takes effect right away. Quilltap rebuilds the character's prompt, and the next time the character speaks they follow the new set. For a character who answers through [The Courier](the-courier.md), click **Use full context** on that turn to send it. A toast message confirms the change.

Editing or deleting a subprompt on the character's page also reaches every chat that uses it. A deleted subprompt is simply dropped from those chats. You do not need to do anything else.

## What the character receives

When a chat has active subprompts, the character's prompt gets an **Additional Instructions** section directly after the system prompt. Each subprompt appears under its own title, in alphabetical order by title (not the order you ticked them). The order ignores capitals and a leading "The", so "The Weather" comes after "Usage Notes":

```
## Additional Instructions
The following also apply to you in this conversation.
### Be terse
You keep every reply under three sentences unless asked for more.

### No spoilers
You never reveal the ending.
```

If no subprompts are active, nothing is added, not even the heading.

## If something goes wrong

**The Subprompts dropdown says "None on file."** The character has no subprompts yet. Choose **New subprompt…** or add one on the **Prompts** section.

**I don't see a Subprompts dropdown for a character.** You are playing that character yourself, or the character is not an AI-controlled participant in this chat. Subprompts only apply to characters the AI plays.

**A subprompt seems to be ignored.** Confirm it is ticked for this chat in the Participants drawer. Then check that it is written to the character ("You…") and does not conflict with the system prompt. When two instructions conflict, models often follow the more specific or more recent one, but this is not guaranteed. Models also follow short, concrete rules better than vague ones.

**A subprompt I made by hand in the vault doesn't appear.** The file must be a `.md` file directly in the `Subprompts/` folder. Reload the character page after adding it.

**A struck-through entry appears in a picker.** A chat still refers to a subprompt that Quilltap can no longer find in the vault, so the picker shows its old id with a line through it. This happens when the file was deleted, when its `id` line was changed by hand, or when a file without an `id` line was renamed (see "Renaming a subprompt file" above). Quilltap skips it when building the prompt, so nothing breaks. Untick it to clear the entry, then tick the subprompt under its current name. Ids are matched without regard to capital letters, so a change of case alone (`terse` to `Terse`) does not cause this.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora/:id?section=prompts")`

## Related Pages

- [Character System Prompts](character-system-prompts.md) — the main prompts that subprompts sit beneath
- [Chat Sidebar](chat-participants.md) — changing a character's subprompts during a conversation
- [Chats](chats.md) — starting a chat and choosing what each character carries into it
- [Wardrobe](wardrobe.md) — how a self-dressing character chooses an opening outfit
- [The Scriptorium](mount-points.md) — browsing and editing the vault files directly
