---
url: /settings?section=chat-parallel-calls
---

# Parallel Calls in Chats

> **[Open this page in Quilltap](/settings?section=chat-parallel-calls)**

During a chat, Quilltap often has several small jobs to do that do not depend on each other. A character may look up three things at once, and after a turn Quilltap takes memory notes for each character. Quilltap can do several of these at the same time, so you wait less. This setting controls how many run at once.

Characters still take turns. This setting never makes two characters reply at the same time.

## Where to find the setting

Open **Settings**, choose **Connections**, and open the **Parallel Calls in Chats** card. The field is **Run at most** … **calls at a time**.

Type a number and press Enter, or click outside the field, to save it. The setting applies to the whole Quilltap instance. It takes effect the next time one of the jobs below starts.

## What the number means

- The default is **4**.
- The lowest value is **1**. With 1, every call is made one after another, which is how these features worked before this setting existed.
- The highest value is **16**.

The number is a ceiling, not a target. If there are only two things to do, Quilltap does two.

## What runs at the same time

**Tool calls in one reply.** A tool is something a model can call, such as a web search or reading a document. A model can ask for several tools in one reply. When those calls only look something up, Quilltap runs them together. This applies in the Salon (Quilltap's chat screen), in autonomous rooms, in the Brahma Console, in Calliope's theme assistant, and in the research steps of the Atlas lore wizard, the Scenario Builder and the wardrobe designer.

A call that changes anything always runs by itself, in the order the model asked for it. That includes writing or deleting a file, changing an outfit or the Inventory, sending mail, generating an image, sending a whisper, rolling dice, asking Carina a question and running a custom tool. If a reply mixes the two kinds, the look-ups before a change finish first, then the change runs, then the look-ups after it.

**Memory notes after a turn.** After a turn, Quilltap asks a small model what each character should remember. In a chat with several characters that is several questions. They are now asked together. The memories are saved in the same order as before, so the result is the same.

**The work after a summary.** When Quilltap refreshes a chat's running summary, it also records what happened as memories and suggests a new title. These three steps now run together. An autonomous room waits for them before its next turn, so rooms move on sooner.

## Does a higher number cost more?

Almost never. The same calls are made and the same number of tokens (the units of text a provider bills for) is used. Only the waiting time changes.

There is one small exception. If you have turned on the hourly limit on the **Extraction Grain** card (see [Memory Maintenance](memory-maintenance.md)), the first memories saved after a summary can bring a character to that limit. With a setting above 1, the remaining memory questions have already been sent. Quilltap does not use their answers and asks again later. With a setting of 1 those questions are not sent until the limit allows it.

## How this differs from the other two limits

Quilltap has three separate limits, and they do different jobs:

- **Parallel Calls in Chats** (this page) limits calls inside one reply or one background job.
- **Character Generation** limits the calls made by the AI Wizard, Refine and Summon From Lore. See [Character Generation](character-generation.md).
- **Simultaneous Labours**, on the **Tasks Queue** card, limits how many background jobs run at once. See [Managing Tasks](system-tasks-queue.md).

These limits multiply. With four background jobs running and four calls allowed in each, up to sixteen calls can go to your provider at once. If you see rate-limit errors, lower one of them.

Jobs that rebuild old memories (regenerating or backfilling a chat's memories) always make their calls one at a time. Several of those jobs already run side by side in the queue.

## Local models: set this to 1

A model that runs on your own computer, for example through Ollama, LM Studio or llama.cpp, usually answers one request at a time. Extra requests wait in its queue, so nothing gets faster, and a waiting request can run out of time and fail.

If the model you use for chat or for background tasks is local, set this to **1**. Raise it only if you have set up your local server to handle several requests at once and have the hardware for it.

Quilltap does not lower the number for you, because a local server set up with several slots can use it. Instead it warns you:

- **On this card.** When your background model is an Ollama or llama.cpp profile and the number is above 1, a warning appears under the field. You can still save the number. The card checks the background model that a chat on your default connection profile would use. A chat on a different profile may use a different background model. The **Cheap LLM Settings** section of [Background Models and Chat Services](chat-settings-ai-services.md) explains how that model is chosen.
- **In the log.** When a memory job or the work after a summary sends more than one call at a time to an Ollama or llama.cpp model, Quilltap writes a warning to the log. It writes it once per model and number until Quilltap restarts.

A local server reached through an **OpenAI-compatible** profile (LM Studio, for example) gets no warning, because Quilltap cannot tell it from a hosted service. Set the number yourself.

## If something goes wrong

**Memories stop forming, or background jobs fail with rate-limit or "too many requests" errors.** Your provider limits how many requests you can send at once or per minute. Lower the number. You can also lower **Simultaneous Labours** on the **Tasks Queue** card.

**Memory jobs fail with timeouts after raising the number.** This happens with local models, where the extra requests wait in a queue. Set the number to **1**.

**Raising the number made no difference.** The model is probably local, or the reply asked for only one tool, or the chat has one character. With one thing to do there is nothing to run side by side.

**Tool calls finish in a different order than the model asked for them.** This is expected. While a reply is being written, each look-up is marked done as soon as its result arrives, so a fast one can finish before a slow one. The calls stay listed in the order the model asked for them, each result appears under its own call, and the saved chat keeps that order.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this setting:

`help_navigate(url: "/settings?section=chat-parallel-calls")`

## Related Pages

- [Character Generation: Parallel Model Calls](character-generation.md) — The separate limit for the AI Wizard, Refine and Summon From Lore
- [Managing Tasks](system-tasks-queue.md) — How many background jobs run at once
- [Tools](tools.md) — What tools are and how characters use them
- [Autonomous Rooms](autonomous-rooms.md) — Chats that run without you
- [The Brahma Console](brahma-console.md) — A direct line to a model, with tools
- [Memory Maintenance](memory-maintenance.md) — The memory cards, including the hourly limit
- [Connection Profiles](connection-profiles.md) — The provider and model each chat uses
- [Settings (The Foundry)](settings.md) — Every settings group and card
