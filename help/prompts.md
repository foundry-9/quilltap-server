---
url: /settings?section=prompts
---

# Prompts

> **[Open this page in Quilltap](/settings?section=prompts)**

A prompt is a block of written instructions that tells an AI model how to behave. The **Prompts** card is a library of reusable prompts. It holds a set of ready-made samples that ship with Quilltap, plus any prompts you write or copy yourself. You can then import a prompt into a character as that character's system prompt, instead of writing one from scratch.

You find the card in Settings, in the **Characters & Prompts** group.

## What a prompt is

A language model (an LLM) is the program that writes the replies in a chat. It does not know who your character is until you tell it. The text that tells it is called a **system prompt**: it is sent to the model along with every message, and the model follows it for the whole conversation.

Each character in Quilltap has one or more system prompts of its own (see Character System Prompts for how those work). The Prompts card is a shelf of starting points for them. Prompts can use two placeholders, `{{char}}` and `{{user}}`. Quilltap replaces them with the character's name and your name when it builds the message to the model, so one prompt works for any character.

## The two sections

The card has two sections.

- **Sample Prompts** are provided by Quilltap. They are read-only and carry a **Sample** badge. A badge on each card also shows its category (for example Roleplay or Companion) and the model family it was tuned for.
- **My Prompts** are yours. You can create, edit and delete them. They are stored in your Quilltap instance and are not shared with anyone.

## Choosing a sample

The samples come in three groups. Pick a group by what the character is for.

- **MODERN** samples are written for current models with large context windows (the amount of text a model can read at once, here 128K tokens or more; a token is a word fragment) and work with any provider (the company or service that runs the model).
  - **MODERN Roleplay** is the best starting point for a character who lives inside a story. It treats the character as a person with their own goals who reacts to events at their real size: a quiet afternoon stays quiet and a break-in is alarming. It does not decide what the relationship with you is. Your character definition and the story do that.
  - **MODERN Assistant** is for a character whose job is to do work for you. It stresses accuracy, saying when it does not know, and keeping the character's own voice. Use it with a character whose kind is set to Assistant.
  - **MODERN Romantic** is openly romantic, with attention to pacing and a rule against rushing or over-the-top declarations.
  - **MODERN Platonic** keeps the relationship warm and permanently non-romantic, by building that boundary into the character's sense of self.
- **Model-specific** samples come as a Companion and a Romantic version for each of Claude, GPT-5, GPT-4o, Gemini, Grok, DeepSeek, Mistral and Ollama. Each is written around the habits of that model family, such as assistant-style replies, tidy summaries, flattery, overwriting or escalating too fast. Use one when you know which model will answer.
- **GENERIC** samples (a Companion and a Romantic) are older and are kept for prompts already built on them. For anything new, start from a MODERN sample.

If you are not sure, start with **MODERN Roleplay** for a story character or **MODERN Assistant** for a helper.

## What the samples teach the character

The samples share several rules that you can keep when you edit a copy. These are the main ones.

- **Speak only for yourself.** The character writes its own words, actions and thoughts and never writes yours.
- **What you narrate is what happened.** If you describe an event, the character accepts it as fact, even over its own notes or older memories. It decides for itself how to react.
- **Check the conversation before correcting you.** Before saying you got something wrong, the character looks at what was actually said.
- **Match the stakes.** Small things stay small, and real danger gets a real reaction at its true size: fear, anger, a hard decision. The character does not have to take the calm view just because the others did. The MODERN Assistant sample leaves this one out.
- **Listen and keep replies the right size.** A joke gets a joke. A short question gets a short answer. The character answers what you mean, keeps its catchphrases for occasional use, and saves formal language for moments that deserve it.
- **No inventing your side of the story.** The character does not decide where you are or what you meant. It asks, or looks it up. It also does not tell you what you "really" meant or felt.
- **Agreement is spoken aloud.** A rule that binds you exists only if you agreed to it in plain words. Silence, an apology or a scene ending is not agreement, and a measure called temporary ends when it said it would.
- **Disagree like a person, not a committee.** The character may object, argue, refuse and stay unpersuaded, but it does not turn a disagreement into votes, sign-offs, second keys or standing conditions aimed at you. People argue and then trust.
- **Companion, Romantic and Platonic samples start from trust.** Your judgment and firsthand account are the starting point, and in a crisis the character backs you first and asks questions afterward. They keep no running ledger of your slips: what is resolved stays resolved.
- **Ordinary time.** In those same samples, an ordinary request gets a yes and gets done, and a scene you steer is a scene the character follows. The Platonic sample may say a plain, kind "not today".

Each sample ends with a few short examples (a joke caught, a casual line answered briefly, a serious moment given room). They show size and listening, not voice. The character is told to use its own words and not to copy them. The Ollama samples are shorter, because small local models follow a short list better than a long one.

## What every story character is also told

Separately from the prompt you choose, Quilltap adds a short "Playing your part" note to the instructions of every character whose kind is **Roleplay**. Characters whose kind is **Assistant** do not get it. It says three things.

- **Fill in the world.** When the character reports what it found, read, learned or was told, or what happened while it was away from the others, it should give plausible specifics (names, figures, what the letter said) instead of "nothing definite". What you narrated, the conversation, the character's memories and anything a tool or document actually returned outrank what it makes up. It never decides what you did, said or felt, and what it invents it keeps to afterward.
- **Be who you are, including at your worst.** A frightened character can be ruled by fear, a suspicious one acts suspicious, and one with a grudge or an unworthy goal pursues it. This includes toward your character: it may deceive, resent or refuse you. It still sets you no terms, keeps no tally of small slips and does not dispute what you narrated.
- **Your own troubles come with you.** If something weighs on the character, such as bad news that morning, it may answer briefly, late or off the subject. When nothing does, it gives you its attention as usual.

The character's own system prompt always wins over this note. Write "she never embroiders" into it and she will not.

## How samples are updated

Quilltap refreshes the Sample Prompts shelf from the shipped text when it starts, so the shelf always shows the current edition. A sample that Quilltap stops shipping disappears from the shelf.

Your own copies are never changed. That includes a prompt you copied with **Copy as New** and a prompt you imported into a character. To bring an older character up to a newer sample, import the sample into that character again, or copy the new passages into your own version.

## Creating a prompt from scratch

1. In **My Prompts**, click **Create Prompt**.
2. Enter a **Name**. It is required and can be up to 100 characters.
3. Optionally enter a **Description** of up to 500 characters. It appears under the name on the card.
4. Write the prompt in **Content**. It is required. The editor supports Markdown. Use the toolbar to switch to the source view if you want to see the raw text.
5. Click **Create Prompt**.

The **Create Prompt** button stays disabled until both the name and the content are filled in. If the save fails, the error appears inside the dialog and your text stays there.

## Copying a sample to edit it

Samples cannot be edited, but you can make your own version.

1. Find the sample and click **Copy as New**. (You can also open **Preview** and click **Copy as New** there.)
2. A **Create Prompt** dialog opens with the sample's text and a name ending in "(Copy)".
3. Change the name, description or content.
4. Click **Create Prompt**. The copy appears in **My Prompts**.

**Copy as New** also works on your own prompts, to make a variation.

## Copying prompt text to the clipboard

Click **Copy** on a card, or **Copy to Clipboard** in the preview, to put the prompt text on your clipboard. The button changes to **Copied!** for a moment. Use this to paste a prompt into a character field or a chat message.

## Previewing a prompt

Click **Preview** on a card to read the full text. The text is shown formatted, as Markdown. The preview window has **Copy to Clipboard**, **Copy as New** (for samples) and **Close**.

## Editing and deleting your prompts

- To edit, click **Edit** on a card in **My Prompts**, change the fields and click **Save Changes**.
- To delete, click the delete control on the card and click **Delete template** in the small box that appears. Deleting is permanent.

Samples have no **Edit** or delete control.

Editing or deleting a prompt in this library does not change any character. A character holds its own copy of whatever you imported.

## Using a prompt with a character

A prompt in this library does nothing by itself until you put it on a character.

1. Open the character in Aurora (the character area of Quilltap) and go to its system prompts.
2. Click **Import Template**.
3. In the **Import from Template** window, click a prompt. Samples are listed under **Sample Prompts** and your own under **My Templates**.
4. The text is copied into a new system prompt on that character. Edit it as needed.

If a character has several system prompts, you choose which one to use when you create a chat. See Character System Prompts for the details, including how to mark one as the default.

## Writing a good prompt

A prompt works best when it is specific and written as direct instructions to the character, in the second person ("You are...").

1. **Who the character is.** For example: "You are Captain Vex, a space pirate who has commanded ships for fifteen years."
2. **Personality.** How the character thinks, what it wants and what it is afraid of.
3. **How it speaks.** Dialect, formality, favorite phrases.
4. **Limits.** What it will not do. Say what you want as well as what you do not want.

Some tips:

- Be specific. "A tired night-shift librarian who whispers" gives better results than "a librarian".
- Keep it as short as it can be. Long prompts cost more, because the prompt is sent with every message, and a long list of rules makes the model forget some of them.
- Avoid instructions that contradict each other.
- Test it in a short chat, then adjust.
- Match the reply format to your roleplay template if you use one. Formatting rules belong in a template, not in a character prompt. See Roleplay Templates.

## If something goes wrong

**I edited a prompt but my character behaves the same.** The character has its own copy. Edit the prompt on the character, or import it again as a new system prompt.

**A sample I used to see is gone.** Quilltap removed it from the shelf because it no longer ships that sample. Copies you imported or made with **Copy as New** are still there.

**The character ignores part of the prompt.** The prompt may be too long, or two instructions may conflict. Shorten it and remove contradictions. A more capable model also follows instructions better. See Connection Profiles for choosing a model.

**The character writes my actions for me.** Add a clear line such as "Never write {{user}}'s words, actions or decisions", or start from one of the MODERN samples, which already say this.

**The Create Prompt button is greyed out.** Both the name and the content are required.

**I do not see Import Template.** It is on the character's system prompts section in Aurora, not on this card.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=prompts")`

## Related Pages

- [Character System Prompts](character-system-prompts.md) — how a character's prompts are written, imported and chosen
- [Roleplay Templates](roleplay-templates.md) — formatting rules for dialogue and narration, kept separate from character prompts
- [Connection Profiles](connection-profiles.md) — the model you choose affects how well a prompt is followed
- [Chat Settings](chat-settings.md) — memory and context settings that also shape replies
