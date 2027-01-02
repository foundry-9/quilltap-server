---
url: /aurora/:id?section=prompts
---

# Character System Prompts

> **[Open this page in Quilltap](/aurora)**

A system prompt is a block of instructions that the AI model reads before every reply. (A model is the AI that writes the replies, such as Claude or GPT.) For a character, the system prompt tells the model how to play that character: how they act, how they speak, what they care about and what they will not do. This page explains how to create and manage a character's system prompts in Quilltap, and how to write ones that work.

A character can have several named system prompts, for example "Companion", "Professional" and "Battlefield". One is the default, and you can pick a different one for any chat.

## Find the Prompts

1. Open **Aurora** (Quilltap's character screen) and select a character.
2. Open the **Prompts** section of the character's page.

The section holds three cards: **System Prompts**, **Subprompts** and **Scenarios**. Each prompt is also stored as a markdown file in the character's vault (the document store Quilltap keeps for that character), in a `Prompts/` folder, so you can edit it in the Scriptorium (Quilltap's document store screen) if you prefer.

## Add a Prompt

1. In the **System Prompts** card, click **+ Add Prompt**. If the character has no prompts yet, click **Create First Prompt**.
2. Type a **Name** (required, up to 100 characters), such as "Romantic" or "Companion".
3. Write the **Content** (required). The editor supports markdown.
4. Tick **Set as default prompt** if this should be the default.
5. Click **Create**. If the prompt cannot be saved, the dialog stays open with your text and shows the reason above the buttons.

You can also click **Import Template** and pick a starting text. The list has **Sample Prompts** (built in) and **My Templates** (ones you made under the **Prompts** card in Settings, in the Characters & Prompts group; see [Prompts](prompts.md)). Choosing one opens the Create Prompt dialog with the name and text filled in, ready to edit. Nothing is saved until you click **Create**.

The AI Wizard (**Generate ▾** then **AI Wizard…**) can also write a first prompt when it builds a character. See [Character Creation](character-creation.md). Treat generated text as a first draft.

## Edit, Preview and Delete

Each prompt in the list has these buttons:

- **Preview** (eye icon) shows the prompt as formatted text, with an **Edit** button.
- **Edit** (pencil icon) opens the dialog. Change what you need, then click **Update**.
- **Set as default** (star icon). Not shown on the prompt that is already the default.
- **Delete** (trash icon) asks "Delete this prompt?" in a small box. Click **Delete prompt** to delete it, or **Cancel**.

## Choose the Default Prompt

Exactly one prompt carries the **Default** badge. New chats use it unless you choose otherwise.

- Click the **star** beside a prompt to make it the default. It changes at once. There is no Save button.
- The **Set as default prompt** box in the Edit Prompt dialog does the same thing.
- A character's first prompt becomes the default automatically.
- If you delete the default, the badge passes to a remaining prompt.

## Use a Different Prompt in One Chat

The default does not limit you. A chat can use any of the character's prompts:

- In the **New Chat** dialog, use the **System Prompt** dropdown beside the character, or, when you started from the character and the picker is hidden, the one under **More options**. It appears when the character has more than one prompt.
- In an existing chat, open the Participants drawer and use the dropdown on the character's card. **Use default prompt** returns to the default. The default is marked **(Default)** in the list.

When you edit a prompt, every chat that uses it follows the new text from the character's next reply. You do not need to do anything else, unless the character answers through [The Courier](the-courier.md), where you click **Use full context** on their next turn to send the new text. The button on the character's card in the Participants drawer named **Rebuild system prompt from latest character data** is no longer needed.

## What Goes Into a System Prompt

Quilltap builds the full instructions for the model from several parts. The system prompt is one of them. In order, the model reads:

1. A short opening line: "You are (character name)... Stay in character at all times."
2. Your chosen system prompt.
3. Any subprompts switched on for the chat (see below).
4. The character's manifesto, personality, aliases, pronouns, physical appearance and example dialogue.

So you do not need to repeat the name, the personality or the appearance in the prompt, and you do not need "stay in character". Use the prompt for how the character behaves and talks. The other fields hold who they are. See [Editing Characters](character-editing.md).

## Write to the Character

The prompt is read as instructions to the character. Write in the second person ("you"):

- Good: "You are Ariadne. You answer plainly and you never flatter."
- Avoid: "Ariadne is a librarian who answers plainly."

You can use these placeholders. Quilltap replaces them when the chat starts:

| Placeholder | Replaced with |
|---|---|
| `{{char}}` | The character's name |
| `{{user}}` | The name of the character you play (some apps call this a persona), or "User" if you have none |
| `{{description}}` | The character's description |
| `{{personality}}` | The character's personality |
| `{{scenario}}` | The scenario text for the chat |
| `{{persona}}` | The description of the character you play |

An unknown placeholder is replaced with nothing.

## System Prompt or Description

| | Description | System prompt |
|---|---|---|
| Purpose | Who the character is, as others see them | How the model should play the character |
| Read by | People, and other characters | The model, as instructions |
| Style | Plain description | Direct instructions in the second person |

## Structure of a Good Prompt

Most good prompts cover these points, in a few short paragraphs:

1. **Identity.** Who they are and their role: "You are Captain Vex, a space pirate who has commanded ships for fifteen years."
2. **Temperament.** How they think and react, including contradictions: "You are bold and charismatic but impulsive. You live by a private code of honor."
3. **Voice.** How they speak: accent, vocabulary, formality: "You drop the g from -ing words and use nautical terms. You are eloquent when serious and crude when relaxed."
4. **Values.** What matters to them and what drives them.
5. **Limits.** What they will not do: "You never harm children. You never betray your crew."
6. **How to respond.** Length, handling of unclear requests, use of action and description.

A skeleton you can fill in:

```
You are [NAME], [identity and role].

[Two or three sentences on temperament.]

You speak [accent, tone, vocabulary].

You value [values]. You will not [limits].

[Anything about the current situation.]
```

A finished example:

```
You are Detective Sarah Chen, a fifteen-year homicide detective with
the SFPD. You notice what others miss. You are tough on the outside
and deeply empathetic toward victims, and you use dark humor to cope.

You speak directly and use police terms naturally. With suspects you
are professional and probing. With colleagues you relax.

You value justice for victims and you follow the evidence. You will not
fabricate evidence or let an innocent person take the fall. One unsolved
case still haunts you.
```

## Techniques

### Different behavior for different situations

```
You are Captain Vex, tough but honorable.
With your crew: commanding but fair. You listen to their concerns.
With enemies: menacing and strategic.
When alone: you show the doubts beneath the tough exterior.
```

### Contradictions

If a character is contradictory, say so, and say when each side shows: "You seem cold and political but you are deeply romantic. In public you keep up the cold front. In private you do not."

### Examples of voice

Examples steer a model more firmly than descriptions do. Give a line for each mood: anger, affection, formality, casual talk. The most useful examples show the character catching a joke and answering in kind, answering a casual line briefly, and turning serious when something matters. The **Example Dialogues** field on the character does the same job. The AI Wizard, Summon From Lore (which builds a character from source text; see [AI Character Import](ai-character-import.md)) and the optimizer all write dialogues that cover those three moments. Summon From Lore is not on the character page. It is on the Aurora list and in a chat's add-character dialog.

### Listening and register

Models often treat every message as a formal statement. They analyze jokes, take exaggeration literally and answer a casual "what's next?" with a long report. They also settle into one polished style. A few lines help:

```
Listen the way a person does. People joke, exaggerate and trail off;
answer what they mean. A joke gets a joke back. If you cannot tell
whether someone is serious, ask.

Match the size of your reply to what you were given. Your signature
gestures and phrases are seasoning: a few times a scene, not every
reply. Keep your most formal language for vows, real disagreements
and matters of weight.
```

A formal character can stay formal. The point is that formality is a choice the character makes, and they still hear the joke.

## Common Mistakes

- **Too long.** A prompt that retells a whole backstory buries the important points. Aim for three to five focused paragraphs and put the most important points first. Put long background in the character's other fields.
- **Contradictory with no explanation.** "You are cheerful. You are cynical." Either explain when each shows or pick one.
- **Too many rules.** Twenty rules and thirty prohibitions read as noise. Keep the few that matter.
- **Vague.** "You are Bob. Bob does things." Say how Bob speaks and why.
- **No voice.** "Respond as a detective would" gives a generic result. Add specific habits and phrases.
- **Third person.** "Sarah is a detective" is lore about someone else. Write "You are Sarah".

## Test and Improve a Prompt

1. Start a new chat with the character and choose the prompt.
2. Try several angles: ask personal questions, challenge their beliefs, make them angry, make a joke.
3. Note what is wrong, edit the prompt and test again.

Fixes for common problems:

| Problem | Fix |
|---|---|
| The character steps out of the role | Add: "Do not step out of character to explain yourself." |
| Behavior changes between chats | Replace general traits with specific instructions: "When faced with X, you do Y." |
| Wrong accent or style | Add two or three example lines of the real speech. |
| Ignores a stated value | Tie the value to behavior: "You value honesty. This means you tell people when they are wrong." |
| Replies are long and formal | Add the listening and register lines above. |

You can also use the optimizer (see [Refine from Memories & Instructions](character-optimizer.md)) to propose prompt changes based on what the character has actually done in chats.

## Subprompts and Progressions

Only one system prompt is in use at a time. For small changes such as "be terse" or "no spoilers", the **Subprompts** card below the prompts holds **subprompts**: short instructions you switch on per chat. See [Character Subprompts](character-subprompts.md).

**Progressions** (a pregnancy, a recharging weapon, a countdown) are not instructions. They are timed facts that Quilltap reports to the character each turn. They are found in the **Details** section, not here. See [Progressions](character-progressions.md).

## If Something Goes Wrong

**My edit has no effect in an existing chat.** An edit applies from the character's next reply. If the character answers through [The Courier](the-courier.md), click **Use full context** on their next turn, because the shorter bundle leaves the system prompt out. Replies already in the chat do not change, and a model may go on in the style of its earlier lines. Check that the chat uses the prompt you edited (the dropdown on the character's card in the Participants drawer), then regenerate the last reply or send a new message.

**A different prompt is used than I expected.** The chat uses the prompt chosen for that chat, and the default only when none was chosen. Check the dropdown on the Participants drawer.

**The System Prompt dropdown is missing in the New Chat dialog.** It appears only when the character has more than one prompt.

**I deleted my only prompt.** The character then has no system prompt and the model relies on the other fields. Add a new one.

**Imported template text looks wrong.** Templates are starting points. Edit the text to use the character's name or `{{char}}`, then save.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora/:id?section=prompts")`

## Related Pages

- [Character Creation](character-creation.md) — Create a character, including with the AI Wizard
- [Editing Characters](character-editing.md) — Edit every character field
- [Character Subprompts](character-subprompts.md) — Small instructions switched on per chat
- [Progressions](character-progressions.md) — Timed spans reported to the character each turn
- [Prompts](prompts.md) — Reusable prompt templates in Settings
- [Refine from Memories & Instructions](character-optimizer.md) — Improve a character from its memories
- [Characters](characters.md) — Overview of characters
- [Connection Profiles](connection-profiles.md) — The model you choose affects how prompts behave
