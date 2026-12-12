---
url: /settings?section=thinking-display
---

# Thinking Display

> **[Open this page in Quilltap](/settings?section=thinking-display)**

Some AI models work out their answer in a private "thinking" step before they write the reply. This is also called reasoning or chain of thought. Quilltap can show you that thinking next to the reply, so you can see how the character reached it. Thinking is shown for your information only. It does not change the conversation.

## What you see in a chat

When a model sends its thinking, it appears in the message as a block labeled **Thinking**. While the model is still working, the label reads **Thinking…** and the text streams in live. The block is dimmed, in italics and set to the right of the reply, so it is easy to tell apart from what the character says.

Click the block's heading to open or close it. Each message with thinking has its own block, and when a character stops to use a tool, the thinking before and after the tool call appears in order around it.

Thinking is saved with the message. It is still there after you reload the page, and you can read it later by opening the block.

The same block is used in the Brahma Console, Quilltap's character-less chat with a model.

## Thinking is for your eyes only

A character's thinking is shown to you and used for nothing else:

- It is not shared with other characters in the chat.
- It is not added to the history that is sent to the model on later turns.
- It is not put into conversation summaries or the Commonplace Book (a character's long-term memory).

One technical exception exists inside a single reply. When a model pauses to use a tool, a few providers require the model's own thinking from that same reply to be handed straight back to it so it can finish. That never involves another character's thinking and never uses the saved copy as history.

## Choose whether thinking is shown

You can set this for all new chats and override it for any one chat. These settings only control whether the thinking is displayed. Thinking is always captured and saved when the model sends it, so changing your mind later costs nothing.

### Default for all chats

1. Open **Settings** and choose the **Composer & Display** group.
2. Open the **Thinking / Reasoning** card.
3. Set the two options:
   - **Show thinking by default**. On by default. New chats show a thinking model's reasoning.
   - **Start collapsed**. On by default. The block starts folded and opens with one click. Turn it off to have thinking unfolded. This option is greyed out while **Show thinking by default** is off.

### Override for one chat

1. In the chat, open the sidebar and find the **Visibility** card.
2. Set **Thinking** to one of three choices:
   - **Inherit**. Follow the default above. The choice shows what that gives, for example **Inherit (show, from Settings)**.
   - **Show**. Always show thinking in this chat.
   - **Hide**. Never show thinking in this chat.

## Which models produce thinking

Thinking appears only when the model sends it. Many models do not, and some send it only when asked. Whether it appears depends on the model and on options in the connection profile. Open the profile and look for the provider's options.

| Provider | What controls it |
|---|---|
| **Anthropic** | **Enable Extended Thinking**, with **Thinking Budget (tokens)**. Off by default. The budget is at least 1024 and defaults to 4096. |
| **OpenAI** | **Show Reasoning Summary** turns on a summary of the reasoning (GPT-5 and o-series models). **Reasoning Effort** sets how hard the model thinks. |
| **xAI Grok** | **Show Reasoning Summary**, for the reasoning models. xAI does not always return a summary. |
| **DeepSeek** | **Thinking Mode**. The V4 models think by default, so **(model default)** means on. Choose **Disabled** to turn it off. |
| **Z.AI (GLM)** | **Thinking Mode**. The newer hybrid GLM models think by default. Choose **Disabled** to stop it. |
| **Ollama** | **Enable Thinking**, for thinking-capable models such as Qwen3 and DeepSeek-R1. Off by default. **Thinking Effort** sets how long the model thinks. Any `<think>` text that leaks into a reply is moved into the thinking block. |
| **llama.cpp** | **Enable Thinking**, for thinking-capable models. Off by default. **Reasoning Effort** sets how hard the model thinks, for models that understand effort levels. **Thinking Budget (tokens)** caps the thinking on any model. |
| **Google Gemini** | Thinking models send their thinking without a setting. |
| **OpenRouter** | Reasoning that the routed model returns is shown. |
| **NanoGPT** | Models whose ids end in `:thinking` reason by default. **Reasoning Effort** asks any reasoning-capable model to think harder or not at all. |

Models that do not think, or that were not asked to share their thinking, show no block.

## If something goes wrong

**I see no thinking block.** Check that the model is a thinking model, and that the provider option in the table is turned on in the connection profile. Check that **Thinking** in the chat's **Visibility** card is not set to **Hide**, and that **Show thinking by default** is on in **Settings**. OpenAI and Grok do not always return a summary even when you ask for one.

**The block is there but closed.** That is the default. Click its heading, or turn off **Start collapsed**.

**Thinking makes replies slower or more expensive.** Thinking uses output tokens (small pieces of text that providers bill by), so it adds to the cost of every reply. Lower the thinking budget or effort, or turn thinking off in the connection profile. Hiding it in Quilltap does not save money, because the model still thinks.

**Will the other characters see what a character was thinking?** No.

**I turned thinking off but old messages still show it.** Turning **Hide** on removes it from view in that chat. Turning thinking off in a connection profile affects only new replies.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=thinking-display")`

## Related Pages

- [Connection Profiles](connection-profiles.md) — the per-provider thinking options
- [Chat Settings](chat-settings.md) — the other display settings
- [Brahma Console](brahma-console.md) — the character-less chat that also shows thinking
- [Provider Recommendations](provider-recommendations.md) — which models suit which jobs
