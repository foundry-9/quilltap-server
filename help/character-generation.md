---
url: /settings?section=character-generation
---

# Character Generation: Parallel Model Calls

> **[Open this page in Quilltap](/settings?section=character-generation)**

Three features build or revise a character by asking a model (an AI language model, also called an LLM) many separate questions: the **AI Wizard**, **Refine from Memories & Instructions** and **Summon From Lore**. Most of those questions do not depend on each other, so Quilltap can send several at the same time and finish sooner. This setting controls how many are sent at once.

## Where to find the setting

Open **Settings**, choose **Characters & Prompts**, and open the **Character Generation** card. The field is **Send the model at most** … **calls at a time**.

Type a number and press Enter, or click outside the field, to save it. The setting applies to the whole Quilltap instance. It takes effect on the next run you start; a run already in progress keeps the value it started with.

## What the number means

- The default is **4**.
- The lowest value is **1**. With 1, calls are made one after another, which is how these features worked before this setting existed.
- The highest value is **16**.

The number is a ceiling, not a target. If a run has only three calls left to make, it makes three.

## Which calls run at the same time

**AI Wizard.** If you ticked **Name**, the name is written first, by itself, because the other fields use it. Reading an uploaded image or document also happens first. After that, the fields you ticked run side by side. **Physical Description** is six calls, one for each length of description, and each counts toward the limit separately. See [Creating Characters](character-creation.md).

**Refine from Memories & Instructions.** The analysis always runs first, by itself, because every later step uses its result. After that, the suggestion passes run side by side: the general fields, each existing scenario, each existing system prompt, the physical description, the wardrobe, aliases, and new system prompts. See [Refine from Memories & Instructions](character-optimizer.md).

**Summon From Lore.** The source analysis (for long sources) and **Character Basics** always run first, one after the other, because the later parts need the character's name. After that, the remaining parts run side by side: the first message, system prompts, physical descriptions, wardrobe, pronouns and aliases, memories, and the example chat. Putting the character together and checking it always happens last. See [AI Character Import](ai-character-import.md).

## Does a higher number cost more?

No. The same calls are made and the same number of tokens (the units of text a provider bills for) is used. Only the waiting time changes.

## Local models: a higher number usually does not help

A model that runs on your own computer, for example through Ollama, LM Studio or llama.cpp, usually answers one request at a time. Extra requests wait in its queue, so the run is no faster. On some setups the requests share the machine's memory and processor, and the run gets slower.

If you use a local model for these features, leave the setting at the default or set it to **1**. Raise it only if you have configured your local server to handle several requests at once and have the hardware for it.

## If something goes wrong

**Parts of a run fail with rate-limit or "too many requests" errors.** Your provider limits how many requests you can send at once or per minute. Lower the number and run again. In **Summon From Lore** you can regenerate only the parts that failed, and in the **AI Wizard** you can run again with only the failed fields ticked.

**Raising the number made no difference.** The model is probably local and answering one request at a time, or the run had few calls to make. A character with no scenarios and one system prompt has only a handful of passes.

**A run got slower after raising the number.** This happens with local models. Set the number back to **4** or lower.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this setting:

`help_navigate(url: "/settings?section=character-generation")`

## Related Pages

- [Creating Characters](character-creation.md) — Draft a character's fields with the AI Wizard
- [Refine from Memories & Instructions](character-optimizer.md) — Revise a character from memories and your instructions
- [AI Character Import](ai-character-import.md) — Create a character from source text with Summon From Lore
- [Parallel Calls in Chats](chat-parallel-calls.md) — The separate limit for tool calls and memory calls during a chat
- [Connection Profiles](connection-profiles.md) — The provider and model each run uses
- [Settings](settings.md) — Every settings group and card
