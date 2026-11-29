---
url: /aurora
---

# Non-Quilltap Prompt Generator

> **[Open this page in Quilltap](/aurora)** — then select a character and choose **Generate ▾ → Non-Quilltap prompt…**

The Non-Quilltap Prompt Generator turns a character into a single, self-contained prompt that you can paste into another AI tool, such as Claude Desktop, ChatGPT Custom Instructions, or any app that accepts a system prompt. A system prompt is the standing text that tells an AI model who it is and how to behave. Use this feature when you want to talk to a character you built in Quilltap somewhere outside Quilltap.

The generator uses an AI model to write the prompt, so each run is a request to your chosen provider. It uses tokens (the units providers count and bill by), and it may cost money, depending on the model. The result is ordinary Markdown text. Nothing is saved in Quilltap, so copy or download it before you close the window.

## Generate a prompt

1. Open **Aurora** and click the character.
2. In the character's header, open the **Generate ▾** menu and choose **Non-Quilltap prompt…**. The **Generate External Prompt** dialog opens.
3. Choose a **LLM Connection Profile** (required). A connection profile is a saved provider and model setup. Quilltap preselects your default profile, or the first one if none is marked default.
4. Choose a **System Prompt** (required). Quilltap preselects the character's default prompt.
5. Optionally choose a **Scenario**.
6. Set **Maximum Output Size** with the slider.
7. Click **Generate Prompt**. Wait while the button shows "Generating...". A long prompt on a slow model can take a minute or more.

When it finishes, a **Generated Prompt** window shows the result rendered as Markdown.

## The options

### LLM Connection Profile

This is the model that writes the prompt. The task is creative writing as much as summarizing, so a stronger model usually gives a more characterful result. The list shows each profile as name, provider, and model. If the list is empty, create a connection profile first (see [Connection Profiles](connection-profiles.md)).

### System Prompt

A character can have several system prompts. Pick the one that fits the place the character is going. The prompt is included in full.

### Scenario

The **Scenario** drop-down appears only if the character has scenarios. Choose one if you want the generated prompt to place the character in a setting. Without a scenario, the character arrives with no situation, which can feel aimless in a tool that has no other context. Leave it on **None** for a general-purpose prompt.

### Maximum Output Size

The slider sets the target length of the generated prompt, from 1,000 to 20,000 tokens in steps of 500. As a rough guide, one token is about four characters of English, and the dialog shows the estimate. The default is 4,000 tokens, which is enough for most characters. Try 8,000 to 12,000 for a character with an elaborate voice or a lot of world detail.

The size is a target and a ceiling for the model, not a guarantee. A model may write less.

## What goes into the prompt

Quilltap sends the model these parts of the character:

- Name, title, aliases, and pronouns
- Description, Manifesto, and Personality
- The system prompt you chose
- The scenario you chose, if any
- The character's physical description (Quilltap uses the most detailed version it has, with no option to turn it off)
- First Message and Example Dialogues

Not included: the character's memories, subprompts, wardrobe, inventory, and the Identity field. If you want any of these in the external tool, add them to the result by hand.

The model is told to write in the second person ("You are Name. You always…"), to make the prompt complete without the reader knowing anything about Quilltap, and to avoid mentioning Quilltap. The character's kind (set on the **Details** section) shapes the result: a roleplay character's prompt says how they respond when the story turns serious, and an assistant's prompt says how they do their work.

The generator also builds in the same conversation guidance that Quilltap's other character generators use: answer what is meant, match the length of the reply to the moment, treat what the user narrates as what happened, and don't invent facts to win an argument. A short section about trusting the user is included only if the character is clearly the user's companion, partner, family, or crew. See [Sample Prompts](prompts.md) for the background.

## Use the result

The **Generated Prompt** window has these controls:

- **Copy** puts the whole prompt on your clipboard. Paste it into the other tool's system prompt or custom instructions field.
- **Download** saves a Markdown file named after the character, such as `Ariadne-external-prompt.md`.
- **Close** shuts the window. The prompt is not kept, so run the generator again if you need it back.

Treat the result as a first draft. You know the character better than the model does. Read it, correct anything wrong, and try it in the other tool before you rely on it.

## If something goes wrong

**The Generate Prompt button is greyed out.** You need both a connection profile and a system prompt. If the dialog says "This character has no system prompts. Add one first," open the **Prompts** section and add one (see [Character System Prompts](character-system-prompts.md)).

**An error says the character data is too large for the model.** The character's text plus the output size you asked for does not fit in the model's context window (the amount of text a model can read at once). Lower **Maximum Output Size**, choose a model with a larger context window, or shorten very long fields on the character.

**The profile list is empty.** There are no connection profiles. Open **Settings**, go to the **Connections** group, and add one on the **Connection Profiles** card, then reopen the dialog.

**The model returned an error or nothing.** The message comes from the provider. Common causes are an invalid API key, a rate limit, or an unavailable model. Check the profile on the [Connection Profiles](connection-profiles.md) page, or try a different model. If the model declines because of the character's content, try another model.

**The result is too thin or too long.** Run it again with a larger or smaller size. Each run is a fresh call and gives a different result.

**The result mentions a placeholder like {{user}}.** The prompt is meant to say "the user" in plain words. If a placeholder slips through, replace it by hand before you paste it. The other tool will not fill it in.

**I can't find the generated prompt later.** Quilltap does not store it. The model call appears in the character's LLM logs on the **History** section if you need the text again.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/aurora")`

## Related Pages

- [Character System Prompts](character-system-prompts.md) — managing several system prompts per character
- [Character Import & Export](character-import-export.md) — other ways to move characters between systems
- [Refine from Memories & Instructions](character-optimizer.md) — improve the character's data before generating an external prompt
- [Editing Characters](character-editing.md) — the character page and its fields
- [Connection Profiles](connection-profiles.md) — choosing the model that writes the prompt
