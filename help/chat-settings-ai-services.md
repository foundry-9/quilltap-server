---
url: /settings?section=context-compression
---

# Background Models and Chat Services

> **[Open this page in Quilltap](/settings?section=context-compression)**

Besides the model that answers you in a chat, Quilltap uses other models and services in the background: a cheaper model for chores such as titles and memory extraction, a vision model that describes pictures for models that cannot see, and tools that shorten long conversations. This page explains the settings for those services, and the settings that show you what they cost.

The settings are spread across several groups on the Settings page. To reach it, click **Settings** (the gear) at the bottom of the left rail. Each section below says which group holds its card. You can also press `/` on the Settings page and type part of a card's name. For the other chat-wide settings, see [Chat Settings](chat-settings.md) and [Composer Settings](chat-settings-composer.md).

A few terms used here: a **model** (or LLM) is the AI that writes text. A **provider** is the company or program that runs it. A **connection profile** is a saved choice of provider, model and settings. A **token** is a small chunk of text, roughly three quarters of a word, and providers charge by the token. See [Connection Profiles](connection-profiles.md).

## Cheap LLM Settings

Some work does not need your best model: writing chat titles, extracting memories, writing summaries, and tracking the scene. Quilltap sends this work to a cheaper model to save money. The conversation itself always uses the chat's own profile.

The **Cheap LLM Settings** card is in the **Connections** group. Its **Strategy** options are:

- **User Defined**: use the profile you pick in **Select Cheap LLM Profile**. If you leave that empty, Quilltap uses a profile you have marked **Cheap** (a local Ollama or llama.cpp profile first), then falls back as described below.
- **Provider Cheapest** (the default): use the cheapest model from the same provider as the chat, for example a Haiku beside a Sonnet. A profile marked **Cheap** does not override this choice. For Anthropic, Quilltap asks Anthropic which Haiku model is newest and remembers the answer for 12 hours. A background task that runs before that answer arrives uses the chat's own model.
- **Local First**: use a local Ollama or llama.cpp profile if you have one, otherwise the cheapest model of the current provider.

Other fields on the card:

- **Global Default Cheap LLM (Optional Override)**: if you pick a profile here, it is used for all background work, whatever the strategy says. Leave it at **Not set** to let the strategy decide.
- **Green Room Wardrobe Model (Optional)**: when a character is left to choose their own opening outfit, the cheap model chooses unless you name a different profile here. Matching clothes to a scene is a matter of taste, so you may prefer a stronger model. It makes one call per character each time the character arrives in a chat. See [Wardrobe](wardrobe.md).
- **Fallback to Local** (on by default): if you have a local Ollama or llama.cpp profile and its server is running, background work uses it ahead of the provider's cheapest model, unless a profile is named above. Quilltap checks whether the server is answering every minute or two. While it is not answering, background work goes to the provider's cheapest model instead, so the first background task after Quilltap starts, or after you start the local server, may still use the hosted model. Turn this off to keep background work on the hosted provider even when a local server is running.
- **Allow a Similar-Tier Stand-In** (off by default): see the next section.

If the plugin for a local profile's provider is switched off on the **Plugins** card (see [Plugins](plugins.md)), or failed to load, Quilltap ignores that profile when it picks the cheap model, under every option above. Background work then goes where it would go if you had no local profile at all, which is usually a hosted provider. To keep background work on your own machine, switch the plugin back on.

The [Almanack](the-almanack.md) shows which profile and model background work will actually use, so you can check the result of these settings.

Image descriptions do not use the cheap model. They have their own setting, described below.

### If the Cheap Model Fails

When a background task runs through a connection profile, that profile's own **Fallback** arrangement applies. See [Connection Profiles](connection-profiles.md). Some routes have no profile behind them, such as a local model used directly or a cheapest-model route that Quilltap built on the spot. For those, tick **Allow a Similar-Tier Stand-In** and Quilltap may try one substitute from your profiles marked **Cheap**. It makes one attempt only. It is off by default because the substitute might be a paid model where the original was free.

Without a working fallback, a failed background route fails quietly: the chat carries on, but titles, memories or summaries may stop appearing. If that happens, see the common questions at the end of this page.

## Image Description Settings

Not every model can see pictures. When you attach an image to a chat whose model cannot accept images, Quilltap asks a second model that can see to describe the image in words. The description is added to your message, labelled as an AI's description of an attachment, and the chat model reads that instead.

This only happens when the connection profile answering the message has **Supports image attachments (vision input)** unticked. If it is ticked, the model receives the image itself and no description is made. Quilltap decides this from that checkbox alone, not from the provider's name.

The **Image Description** card is in the **Images** group. It has one choice, **Primary image description profile**. Only profiles with the vision checkbox ticked appear in the list. Leaving it on **Auto-select vision-capable profile** still works: Quilltap picks a vision-capable profile for you, preferring one marked **Cheap**. Naming a profile yourself gives a predictable result.

To set it up:

1. Tick **Supports image attachments (vision input)** on at least one connection profile whose model really can read images.
2. Open the **Image Description** card and select that profile as the primary profile.
3. Optionally, set the **Vision profile** on **The Uncensored Desk** card in the **Moderation** group. It is used if the primary refuses to describe an image. Choose a profile yourself: the picker starts on **None**, and no fallback runs until you name one. See [The Concierge](the-concierge.md).

Small, fast, inexpensive vision models describe images well, for example `gpt-4o-mini`, a Claude Haiku or `gemini-2.0-flash`. Reasoning models are a poor fit, because they are slow and spend their effort thinking rather than describing.

### How a Description Is Made

- Pictures that Quilltap itself created (a character avatar, a story background, a generated image) are not sent to a describer. The prompt that created the picture is read back as the description, which is instant and free. An uploaded image that already has a description saved is handled the same way.
- Otherwise the primary profile is asked for a thorough description of everything visible, including colors, composition, mood and any text.
- If the primary refuses, returns nothing, or gives an answer that opens like a refusal ("I cannot…") or an error, the Vision profile from The Uncensored Desk gets a turn, if you set one. If both fail, the message says so instead of pretending the attachment was never there. This second chance is not given in a Locked chat, or in a chat the Concierge does not cover (such as a help chat or a Console chat), because it would send the picture to a provider you excluded for that chat. A description that only mentions such words, for example one that quotes an error message in a screenshot, is kept.
- A describer that takes more than a minute is abandoned, so one slow image cannot hold up the reply.
- Quilltap checks that the describer really saw the picture. Some gateways accept an image and then send it to a model that ignores it, and that model will invent a description. If the bill shows the image was not read, or the provider reports it was never sent, the answer is discarded and the next fallback is tried.
- Every attempt is recorded in the LLM logs as an **IMAGE_DESCRIPTION** call, so you can see its cost, speed and refusals.

If the saved choice of profile is damaged, Quilltap does not pick another one, because the picture could go to a provider you did not choose. Pictures then get no description, and a chat model that cannot see answers without the picture. Calliope sends nothing while a picture that her model cannot read is attached. The server log names the setting `imageDescriptionProfileId`. Open the **Image Description** card and choose the profile again. If the card already shows the choice you want, choose another one first and then change it back.

The same primary profile is used by the wardrobe's image analysis and Aurora's *Describe from image* step. Those features prefer a more capable model when left to choose, because reading a garment from a photograph is harder than summarizing a snapshot.

## Memory Cascade

A character's memories are often extracted automatically from messages. The **Memory Cascade** card, titled **Memory Cascade Behavior**, decides what happens to those auto-extracted memories when you delete or regenerate the message they came from. It is in the **Context & Memory** group.

**When deleting a message** (default **Ask every time**):

- **Ask every time**: a dialog asks what to do each time.
- **Always delete memories**: the memories drawn from the message's whole turn are deleted. A turn is your message and the replies to it; Quilltap remembers it as one piece.
- **Always keep memories**: the memories stay. Those saved under the deleted message are no longer tied to any message.
- **Delete and regenerate**: the same memories are deleted, and new ones are extracted from what is left of the turn. If nothing is left to read, no new ones are extracted. If no connection profile is available to do that, the old memories stay and a message says so.

**Always delete memories** and **Delete and regenerate** act without asking, and they cover the whole turn: each time you delete a message, the memories of the turn's other messages go too. The notice at the top of the card says so. **Always keep memories** never asks either.

Keystones, episodes, the memories of a closed scene and memories drawn from a longer stretch of the chat always stay. See "What happens to the memories" in [Message Actions](chat-message-actions.md).

**When regenerating a response (swipe)** (default **Ask every time**):

- **Ask every time**: a dialog asks what to do each time, before the new version is written.
- **Always keep memories**: the memories stay as they are, and none are extracted from the new version.
- **Delete and regenerate**: the memories drawn from the whole turn are deleted, and new ones are extracted from the turn with the new version in its place. If no connection profile is available to do that, the old memories stay and a message says so.

**Always delete memories** is not offered for a swipe, because the turn is always read again. If you had saved it in an earlier version, the menu shows **Delete and regenerate**, which does the same thing.

If a menu has the note "This was set down before it covered the whole turn", the choice was saved in version 5.0 or earlier. Quilltap asks you once more before it follows the choice. Confirm it in that question, or choose another option here and then choose yours again.

Choose **Always keep memories** if you treat deleting a message as tidying the transcript and not as taking back what a character learned. Choose **Always delete memories** if a removed message should leave no trace. Memory extraction needs a working embedding profile; see [Embedding Profiles](embedding-profiles.md).

## Context Compression

Every model can only read so much at once. That limit is its context window. In a long chat, the full history may grow expensive or may no longer fit. Context compression keeps your most recent messages in full and replaces older ones with a short summary written by the cheap model.

The **Context Compression** card is in the **Context & Memory** group.

- **Enable Context Compression**: on by default.
- **Sliding Window Size**: how many recent messages stay in full. Range 3 to 10, default 5. A smaller window saves more; a larger one keeps more detail.
- **History Compression Target**: roughly how many tokens the summary of older messages should use. Range 300 to 2000, default 800.
- **Project Context Re-injection**: how often, in messages, the project's instructions are added to the prompt again. Only conversation messages count toward it, not system messages from Prospero, the Host or the other staff, and the count starts again after each refresh, so the briefing at the start of a chat is not repeated on its first turns. Range from the window size up to 20, default 5.

What compression changes and does not change:

- It applies only to the conversation history. Tool definitions are never compressed.
- Once a summary exists, it replaces the older messages. Each character is given the summary plus the recent window, not both the summary and the full transcript it summarizes.
- Each character in a group chat has its own summary, because characters can see different parts of a conversation. A character who was added without the earlier chat history does not see what was said before they joined (or, if you removed them and added them back, before they returned), and a whisper is seen only by its sender and the characters it was sent to. Setting a character to **Absent** does not change what they can read. The summary is made only from what that character can read.
- A summary is used only while the messages it replaces are as they were. If you edit, delete, regenerate or re-attribute one of them, the summary is dropped and a new one is made from the messages as they now stand. A change to one of the recent messages that are sent in full keeps the summary.
- A character can call the `request_full_context` tool to reload the full conversation when it needs details that the summary dropped.

Each summary is a call to the cheap model, so compression costs a little to save more on later turns. Compression normally happens in the quiet after a turn, so the summary is ready for your next message. If it is not ready (for example you sent two messages quickly, or you changed an older message), Quilltap compresses on the spot with a shorter time limit. If that runs out, the turn is sent uncompressed and a warning is shown. That costs more tokens but does not stop the reply.

## Token Display

Token display shows what a chat uses and what it costs. The **Token Display** card, titled **Token & Cost Display**, is in the **Composer & Display** group. It has three checkboxes, all off by default:

- **Show Token Count on Messages**: the prompt and completion tokens for each message, such as `93.5K / 1.3K tokens`. The first number is what was sent to the model and the second is what it wrote.
- **Show Cost Estimate on Messages**: an estimated cost for each message. This needs pricing data.
- **Show Chat Token Totals**: total tokens and cost at the top of the chat.

One reply can take several calls to the model. Each time a character uses a tool, the whole conversation is sent again with the tool's result. The numbers under a message add up all of those calls, including retries, a substitute model and the answer check, so the first number can be larger than the conversation itself. Input that the provider read from its cache is not in the first number.

Background calls, such as memory extraction and summarization, are not drawn in the chat. To see them, use the LLM logs (see [LLM Logs](system-llm-logs.md)).

Costs are estimates. They use pricing data from OpenRouter when it is available, and fallback prices for other providers. Your provider's bill is the authoritative figure.

### What a Chat's Total Includes

The total and the estimated cost cover every call made on behalf of the chat: each reply, each tool call made before a reply, a substitute model tried after a failure, regenerated replies, and background work for that chat such as memories, titles, summaries and the Concierge's classifier.

When a provider caches prompts, the total shows cached input separately (and cache writes, where the provider charges for them), and prices each at its own rate. If a model's price list does not give a cache price, those tokens are priced at the normal input rate, so the estimate errs on the high side.

Chats from before release 4.14.2 undercount these calls, so their totals are too low. New activity is counted in full.

## LLM Logging

LLM logging saves a record of each request sent to a provider and each reply, so you can debug problems and see where tokens go. The **LLM Logging** card (titled **LLM Request Logging**) is in the **Data & Maintenance** group.

- **Enable Logging**: on by default. While it is off, an [autonomous room](autonomous-rooms.md) with a token or spending limit, or any room while a daily token budget is set, pauses, because those limits are counted from the logs.
- **Keep LLM logs for**: how many days LLM logs are kept, from 0 to 365, default 30. Use 0 to keep them forever. The number saves when you leave the field or press Enter. If you empty the field, the previous value stays.

Logs contain your conversations. They are stored in your own database and are included in backups. If privacy matters, turn logging off or shorten the retention. To read logs, see [LLM Logs](system-llm-logs.md).

## Story Backgrounds

Story backgrounds are generated pictures that appear behind a chat to set the mood. The **Story Backgrounds** card is in the **Images** group.

- **Enable Story Backgrounds**: off by default. When on, Quilltap generates a landscape scene each time a chat's title is updated. The scene is based on the title and on your characters' physical descriptions, and is saved to your files and linked to the chat.
- **Image Generation Profile**: which image profile draws the backgrounds. **Use default profile** uses the character's image profile or your default image profile.

You need at least one image generation profile with a working API key. Each background is a call to an image provider and may cost money. See [Story Backgrounds](story-backgrounds.md) for the full feature, and [Image Generation Profiles](image-generation-profiles.md) for setup.

## Avatar Generation in a Chat

Quilltap can paint a portrait of each character for a particular chat, using their physical description and what they are wearing. These portraits belong to that chat. They do not replace the character's standing portrait.

- **Turn it on:** tick **Auto-generate character avatars** under **More options** in the New Chat form, or in the **Chat** section of the chat sidebar during a chat. It needs at least one image generation profile. Ticked in the New Chat form, portraits are made for every character the model plays as soon as the chat begins. Ticked during a chat, they are queued for all of those characters.
- **Regenerate one portrait:** in the **Participants** section of the chat sidebar, use the regenerate button on a character's portrait. The new picture replaces the one saved for the outfit the character is currently wearing. Turning the setting on and pressing regenerate both start immediately.
- **Outfit changes:** when a character's outfit or what they carry changes, the change is noted right away, but the new portrait waits until the conversation next moves, meaning when you send a message or a character speaks on their own. Several changes in a row produce one portrait.
- **Late arrivals:** a character who joins mid-chat gets a portrait at the next turn, dressed in what they arrived wearing.
- **Reuse:** each portrait is saved against the exact outfit. If the character wears the same outfit again, the saved picture is reused with no new image call. Changing any item makes it a new outfit.

Characters with a physical description, and with outfits recorded in the wardrobe, produce better portraits. Each new portrait is a paid image call.

## Common Questions

**The cheap model is not being used.** Check the **Strategy**. A profile marked **Cheap** is used only under **User Defined**, or when it is named as the **Global Default Cheap LLM**. Under **User Defined**, make sure **Select Cheap LLM Profile** names a profile that still exists. A **Global Default Cheap LLM** overrides every strategy, so clear it if the wrong model keeps answering. Chat replies always use the chat's own profile.

**Titles or memories stopped appearing.** The cheap route may be failing. Check the profile's API key and model, look at the LLM logs for errors, and consider ticking **Allow a Similar-Tier Stand-In**. If the server log says that `cheapLLMSettings` or `conciergeSettings` is damaged, background work stops until you save that setting again, because Quilltap will not pick a model you did not choose. Portraits, story backgrounds, and pictures you or a character ask for fail too, because this model may read or write their prompts. Replies continue with the default settings, and so does the outfit a character chooses on joining a chat. The steps inside a reply that use this model, such as shortening a long conversation, may then use a different model than the one you chose. Open the **Cheap LLM Settings** card, or the cards in the **Moderation** group, change any setting to save the rest, and check the others.

**Memories are not being created.** Memory extraction needs a working embedding profile. See [Embedding Profiles](embedding-profiles.md).

**Image descriptions are missing, refused or wrong.** Check these in order:

1. At least one connection profile has **Supports image attachments (vision input)** ticked. With none, the describer list is empty.
2. That profile's model can really read images. A ticked box on a model that cannot see produces an error or an empty answer, and Quilltap reports it by name.
3. If the description reads like a refusal, choose a **Vision profile** on **The Uncensored Desk** (in the **Moderation** group). Without one, a refusal is final.
4. If nothing appears and no error is shown, look in the LLM logs for an **IMAGE_DESCRIPTION** entry. A call that ends after about a minute with a timeout means the model is too slow.
5. Pictures that Quilltap generated are described by their original prompt, not by a describer, so they can read differently from what you see.

**Token counts look wrong.** Chats from before release 4.14.2 undercount. Messages written before release 5.1 show only the last call to the model, so a reply that used tools shows too few tokens; the chat's total is not affected. Providers also count tokens in slightly different ways, so small differences from your provider's bill are normal.

**A long chat is expensive.** Turn on **Context Compression** and lower the **Sliding Window Size**. Turn on **Show Chat Token Totals** to watch the cost, and check the LLM logs to see which calls are the biggest.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=context-compression")`

## Related Pages

- [Chat Settings](chat-settings.md) — Where each chat-wide setting lives
- [Composer Settings](chat-settings-composer.md) — Typing, shortcuts and display behavior
- [Connection Profiles](connection-profiles.md) — The profiles that background work and describers are chosen from
- [Embedding Profiles](embedding-profiles.md) — Needed for memory extraction and semantic search
- [Image Generation Profiles](image-generation-profiles.md) — Image generation, separate from image descriptions
- [Story Backgrounds](story-backgrounds.md) — Generated backgrounds for chats
- [The Concierge](the-concierge.md) — The uncensored vision profile and refusal handling
- [LLM Logs](system-llm-logs.md) — Reading the request log
