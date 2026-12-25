---
url: /salon/:id
---

# Agent Mode

> **[Open this page in Quilltap](/salon)**

A tool is something the model can call, such as searching its memories, reading a document or looking something up. Agent Mode is for turns where a character needs several tool calls in a row, because a task takes more than one step or because you want the character to check something before it speaks.

Agent Mode does not add new tools. Even with it off, a character can use tools, but a turn stops after 5 rounds of tool use and the character is given no special instructions about working in steps. With Agent Mode on, the character is told how to work step by step, is allowed up to your **Maximum Agent Turns** rounds (10 by default), and is always pushed to a final answer at the limit. It costs more because each round is another call to your AI provider.

## What Agent Mode does for each kind of character

Characters come in two kinds. You choose the kind in the **Kind of character** picker on the character's page, in the **Details** section (**Roleplay character** or **Assistant**; the default is **Roleplay character**). Agent Mode behaves differently for each.

### Roleplay characters: tools as actions in the scene

A roleplay character uses tools as things it does in the story: checking a record, moving an object, sending a letter. It may take several steps in a turn. When it is done, it writes its turn in character, as prose. It does not summarize what it did or report results as a list.

If the character runs out of steps, Quilltap tells it to stop calling tools and write its turn from what it has found. Roleplay characters are never offered the `submit_final_response` tool.

### Assistants: research and report

An assistant works through a task step by step, checks its results and fixes mistakes. When it is ready, it calls the `submit_final_response` tool with its finished answer. That tool takes:

- `response` (required): the complete answer shown to you.
- `summary` (optional): a short description of what was done.
- `confidence` (optional): a number from 0 to 1.

If the character is an assistant but your message is casual or a simple follow-up, it should answer in plain prose rather than calling `submit_final_response`. Quilltap enforces this in one case. If a model calls `submit_final_response` on its very first step, with no other tool use and no text, Quilltap rejects the call and tells the model to answer your current message directly. This stops a model from re-wrapping work it finished on an earlier turn.

### Several characters in one chat

In a chat with several characters, each character gets the behavior that suits its own kind.

## The step limit

Each round of tool use counts toward a limit, set by **Maximum Agent Turns** (see below). A round can contain several tool calls. The counter starts at zero with each message you send. If the character has written its reply by the time it reaches the limit, that reply is the end of the turn. If it is still asking for tools, or has written nothing, Quilltap makes one more call that tells it to finish now: an assistant is told to call `submit_final_response` with its best answer, and a roleplay character is told to write its turn. This prevents runaway loops and guarantees you get a reply. (With Agent Mode off, the 5-round limit just ends the tool use, with no extra call.)

## Turn Agent Mode on or off

Whether Agent Mode is on for a chat is decided by the first of these that has a setting, from most specific to least:

1. **The chat.** A switch in the chat sidebar.
2. **The project.** The project's **Agent Mode** setting.
3. **The character.** The character's **Agent mode** setting.
4. **The global default.** Off unless you change it.

Each of the character, project and chat levels can be "inherit," which passes the decision to the next level down.

### For one chat

1. Open the chat sidebar in the Salon.
2. In the **Chat** section, click the **Agent On** / **Agent Off** badge. It shows the current state, green when on.

Until you click the badge, the chat has no setting of its own and inherits one. A note under the badge says what it inherits and from where, for example **Inherited (on, from project Harbour Lights)**, **Inherited (off, from character Ada)** or **Inherited (off, from Settings)**. **From Settings** means the global default on the **Agent Mode** card in Settings. Once you click the badge the chat keeps its own setting and the note goes away.

### For a character

1. Open the character's page and go to the **Chat Defaults** section.
2. In the **Tools in a new chat** card, set **Agent mode** to **Inherit**, **Enabled** or **Disabled**. It saves as soon as you choose. The **Inherit** option shows what it currently resolves to.

### For a project

1. Open the project and expand the **Model Behavior** card.
2. Set **Agent Mode** to **Inherit from global/character**, **Enabled by default** or **Disabled by default**.

### For every chat

1. Open **Settings**, then **Games & Tools**, then the **Agent Mode** card.
2. Tick **Enable Agent Mode by Default** to turn it on for new chats that no other level overrides.
3. Choose **Maximum Agent Turns**: 5, 10 (the default), 15, 20, 25, 30, 40 or 50 (the maximum).

How many turns to allow:

- **5.** Quick tasks, or if you want to keep costs down.
- **10.** A good balance for most uses.
- **15 to 25.** Research or multi-step work.
- **30 to 50.** Long investigations.

The global **Maximum Agent Turns** applies to every chat. You cannot set a different limit for one chat, character or project.

## What you see while it works

While a character works, the chat shows short status lines such as "Turn 2: Used search_memories" or "Requesting final response..." (the limit was reached). When an assistant finishes by calling `submit_final_response`, you see "Agent completed task."

## When to use it

Turn Agent Mode on for research, for multi-step tasks (for example, reading several documents and then editing one), and when accuracy matters. Leave it off for casual conversation and simple lookups. Each step is a separate call to your AI provider, so a long run uses many more tokens (the small chunks of text models are billed in) than a plain reply.

## If something goes wrong

**The character keeps using tools and never answers.** Lower **Maximum Agent Turns** so the forced final answer comes sooner. Check what the tools are returning in the chat; a tool that keeps failing can make a character retry.

**It uses far more tokens than normal.** That is expected, because each step is another call. Lower the turn limit, turn Agent Mode off for the chat, or use a cheaper model for the character.

**The character answers right away and does not use tools.** Agent Mode only allows several steps; the model decides how many it needs. Check that the chat has tools available (see [Tools](tools.md)) and that Agent Mode is on at the level that wins (the badge in the chat sidebar shows the result).

**I changed the setting on the character but this chat still has it off.** An existing chat keeps its own setting once you have clicked its badge. The chat badge overrides the character and project.

## In-Chat Settings Access

Characters with help tools enabled can read your current agent mode configuration (whether it is on by default, and the maximum turns) with the `help_settings` tool with `category: "chat"`. Ask a help-enabled character, "What are my agent mode settings?"

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Tools](tools.md) — the tools a character can use
- [Chat Settings](chat-settings.md) — global chat behavior
- [Projects](projects.md) — project-level defaults
- [Character Editing](character-editing.md) — the character page and its sections
