---
url: /settings?group=connections
tags: [providers, recommendations, models, setup, openai, anthropic, google, grok, openrouter]
---

# Provider Recommendations

> **[Open this page in Quilltap](/settings?group=connections)**

Quilltap does not include an AI model of its own. It sends your text to providers, companies such as Anthropic, OpenAI, Google and xAI that run language models (LLMs) and charge for their use. Quilltap uses models for several different jobs, and no single provider is best at all of them. This page suggests which providers suit which job, and the smallest setup that covers everything.

These are suggestions based on experience, not rules. Models and prices change often. If you are brand new, the [AI Stack Setup Wizard](setup-wizard.md) walks you through a first setup.

## What Quilltap uses models for

| Job | What it does | Where to set it up |
|---|---|---|
| **Chat** | Your characters' replies | [Connection Profiles](/settings?section=connection-profiles) |
| **Background tasks** | Memory extraction, summaries, chat titles, scene tracking | [Cheap LLM Settings](/settings?section=cheap-llm) card in the Connections group |
| **Image generation** | Portraits, illustrations, story backgrounds | [Image Profiles](/settings?group=images) |
| **Embeddings** | Search by meaning for the Commonplace Book (a character's long-term memory) | [Embedding Profiles](/settings?section=embedding-profiles) |
| **Moderation** | Optional screening of messages before they are sent | [Pre-Screening (Advanced)](/settings?section=pre-screening) card in the Moderation group |
| **Uncensored desk** | Takes over when an ordinary provider refuses mature content | [The Uncensored Desk](/settings?section=uncensored-desk) card in the Moderation group |

Each job uses a connection or other profile. A profile is a saved choice of provider, key and model. You need an API key (a secret code that identifies your account, see [API Keys](api-keys-settings.md)) for each cloud provider you use.

## Chat models

Chat is where quality matters most. A character's personality, consistency and emotional depth depend on the chat model.

**For tool use and agent mode** (a model that looks things up, edits documents or runs actions for you):

- **Anthropic Claude** (Sonnet or Opus). Follows instructions closely and uses tools reliably.
- **xAI Grok**. Good reasoning and tool use. The `-reasoning` variants handle hard tasks well.
- **OpenAI GPT-4o**. Solid and well tested. In our experience GPT-5 models tend to narrate too much, which reads less naturally in character chat.
- **OpenRouter**. One key that reaches all of the above and hundreds more. It is a good choice while you are still finding the model that suits your characters.

**For emotional and creative writing:**

- **Anthropic Claude**. Nuanced emotion and good consistency over long chats.
- **Google Gemini**. Wide emotional range and vivid writing.
- **xAI Grok**. A natural conversational tone.
- **OpenRouter**. Lets you try any of these from one account.

**For mature or unrestricted content:** use the Concierge (Quilltap's refusal handling, see [The Concierge](the-concierge.md)). For a hosted service, xAI Grok is the simplest choice for both text and pictures. To run something yourself, use Ollama with an uncensored model, OpenRouter with an uncensored model, or any self-hosted model without a content filter. Tick **Uncensored-compatible** on that profile and the Concierge turns to it when an ordinary provider refuses on content grounds.

## Background tasks (the Cheap LLM)

These jobs run constantly behind the scenes: extracting memories, titling chats, compressing old messages, tracking scenes. They need to be fast and cheap more than brilliant.

- **OpenAI** small models such as `gpt-5-nano` or `gpt-4.1-nano`. Fast, cheap and capable for this kind of work.
- **OpenRouter** also offers cheap models from several companies, including OpenAI's small models. It is convenient if you already use it for chat.

By default the Cheap LLM setting is **Provider Cheapest**, which picks the cheapest model of the provider your chat uses. You can instead name a profile (**User Defined**) or prefer a local Ollama model (**Local First**). See [Chat Settings — The Staff Behind the Scenes](chat-settings-ai-services.md).

If you set up the Concierge's uncensored desk, that profile also takes over a refused background task, and every background task in an Unmoderated chat goes there from the start.

## Image generation

These providers can generate images in Quilltap: **OpenAI**, **Google**, **xAI Grok**, **NanoGPT**, **OpenRouter** and **Z.AI**. Three popular choices:

- **Google Gemini**. High quality and a good range of styles.
- **OpenAI**. Reliable, and good at following character descriptions. Of its GPT Image 2.5 models, **Flare** is the faster and cheaper one and **Sunburst** is the premium one.
- **xAI Grok**. Strong results with a distinctive look.

All three are good. Try each and keep the style you like. Image profiles are covered in [Image Generation Profiles](image-generation-profiles.md).

## Embeddings

Embeddings are what let the Commonplace Book match what a character remembers to what is being discussed. They are cheap compared with chat. The options:

- **OpenAI** `text-embedding-3-small` is the usual recommendation: good quality, fast, and very low cost. `text-embedding-3-large` is more accurate and costs more.
- **Ollama** is free and private, if you can run it on your computer.
- **llama.cpp** is also free and private. It needs a second `llama-server` started with `--embeddings`.
- **NanoGPT** and **OpenRouter** can also serve embeddings, so one key can cover chat and embeddings.
- **Built-in (TF-IDF)** needs nothing at all, but matches words rather than meaning, so its results are weaker.

See [Embedding Profiles](embedding-profiles.md).

## Moderation

Pre-screening is optional and off by default. The Concierge works from providers' actual refusals without it. If you turn it on (open **Settings**, go to the **Moderation** group and open the **Pre-Screening (Advanced)** card), Quilltap classifies each message or image prompt before it is sent. If you have a connection profile for OpenAI, it uses OpenAI's moderation service, which is free to call. Without one, a NanoGPT profile is used for NanoGPT's moderation service, which bills a small amount per check. With neither, it asks your Cheap LLM (the background-task model) to do the classification instead, which costs a small amount per item.

## The simplest setup

The smallest setup that covers every job is:

1. **One chat provider.** Pick any one of Anthropic, Grok, Google, OpenAI or OpenRouter.
2. **An OpenAI key**, for embeddings and, if you want it, free moderation and images. It can also run the background tasks.

That is two keys. If you choose OpenRouter for chat, it can handle background tasks as well. You can also use NanoGPT or OpenRouter for embeddings, which makes one key enough for chat, background tasks and embeddings. Without an OpenAI key, pre-screening (if you turn it on) uses your Cheap LLM instead.

For the Concierge's uncensored desk, add a Grok key (hosted) or an Ollama, OpenRouter or self-hosted uncensored model.

## About OpenRouter

[OpenRouter](https://openrouter.ai) gives you hundreds of models from many providers through one key and one account. It suits both chat and background tasks, and it is a good place to start while you are still experimenting, because you can try Anthropic, Google, xAI and others without separate sign-ups. A model reached through OpenRouter can behave slightly differently from the same model called directly.

## Common questions

**How much will this cost?** Providers charge per token (a token is a few characters of text, roughly three-quarters of a word) for what you send and what comes back. Long chats cost more because the whole conversation is sent each turn. Small models for background tasks and embeddings are cheap. Set spending limits on your provider account, and turn on the Token Display settings to see usage in chat.

**Do I have to use the cloud?** No. Ollama and llama.cpp run models on your own computer for free, and Built-in embeddings need nothing. Quality and speed depend on your hardware.

**Which model should my first character use?** Start with one well-regarded chat model (for example Claude Sonnet) and the Provider Cheapest default for background tasks. Change models later if the voice does not suit you. The [Setup Wizard](setup-wizard.md) can set up the first profiles for you.

**A provider I want is missing.** Providers come from plugins. Check the [Plugins](plugins.md) page for the provider's plugin and make sure it is enabled.

## In-Chat Navigation

To navigate to the providers settings page from within a chat, you may use the help tool:

```
help_navigate(url: "/settings?group=connections")
```

## Related Pages

- [Connection Profiles](connection-profiles.md) — create and manage chat models
- [AI Stack Setup Wizard](setup-wizard.md) — guided first-time setup
- [API Keys](api-keys-settings.md) — store the keys these providers need
- [Chat Settings — The Staff Behind the Scenes](chat-settings-ai-services.md) — the Cheap LLM and other options
- [Image Generation Profiles](image-generation-profiles.md) — set up image generation
- [Embedding Profiles](embedding-profiles.md) — set up semantic memory search
- [The Concierge](the-concierge.md) — refusal handling and the uncensored desk
