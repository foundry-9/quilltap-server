---
url: /settings?group=composer-display
---

# Chat Settings

> **[Open this page in Quilltap](/settings?group=composer-display)**

Chat settings are the standing defaults for all your chats in Quilltap: how you type, how the conversation is displayed, how memory and long conversations are handled, and which background services run behind the scenes. You change them once, and they apply everywhere. A few things can also be overridden for a single chat, as explained below.

These settings used to sit on one long Chat tab. They are now spread across several groups on the Settings page, and this page is the map. The detailed pages are:

- [Composer Settings](chat-settings-composer.md): composition mode, spellcheck, emoji and symbol shortcuts, slash commands, auto-scroll, text replacement and smart typography.
- [Background Models and Chat Services](chat-settings-ai-services.md): the cheap model, image descriptions, memory cascade, context compression, token display, LLM logging and story backgrounds.

The rest of the chat-related settings are described on this page.

## Opening Settings

1. Click **Settings** (the gear) at the bottom of the left rail.
2. The Settings page (called the Foundry) lists ten groups down the left side. Click a group to see its cards, and click a card to open it.
3. To jump to a card by name, press `/` on the Settings page to focus the search box at the top, then type part of the name, for example "token" or "spellcheck". Press Escape in the box to clear it.

## Where Each Chat Setting Lives

| Setting | Group | Documented in |
|---|---|---|
| Composition Mode, Composer, Slash Commands, Text Replacement, Smart Typography, Auto-Scroll | Composer & Display | [Composer Settings](chat-settings-composer.md) |
| Token Display | Composer & Display | [Background Models and Chat Services](chat-settings-ai-services.md) |
| Thinking / Reasoning | Composer & Display | [Thinking Display](thinking-display.md) |
| Cheap LLM Settings | Connections | [Background Models and Chat Services](chat-settings-ai-services.md) |
| Context Compression, Memory Cascade | Context & Memory | [Background Models and Chat Services](chat-settings-ai-services.md) |
| Data Retention | Context & Memory | [Data Retention](data-retention.md) |
| The Log | Context & Memory | [The Log](the-log.md) |
| Taboo | Characters & Prompts | [Taboo](taboo.md) |
| Story Backgrounds | Images | [Story Backgrounds](story-backgrounds.md) |
| Image Description | Images | [Background Models and Chat Services](chat-settings-ai-services.md) |
| Automation | Games & Tools | This page |
| Avatar Settings | Appearance | This page |
| LLM Logging | Data & Maintenance | [Background Models and Chat Services](chat-settings-ai-services.md) |

Timestamps are not on the Settings page. They are set when you create a chat (see **Timestamps and Time Zone** below). The **Time Zone** card in this group sets a default time zone for all chats (see **Choosing the Time Zone** below).

## Defaults and Per-Chat Overrides

The settings above are defaults for the whole instance. Some choices belong to one conversation and live in the chat itself: the roleplay template, the image profile, how generated images are announced, automatic avatar generation, agent mode, the project the chat is filed under, and similar. Open a chat and look in the **Chat** section of the right-hand chat sidebar. See [Chat Sidebar](chat-participants.md) for the full tour.

## Avatar Settings

The **Avatar Settings** card in the **Appearance** group controls how avatars appear next to messages. It has two parts.

**Message Avatar Display**

- **Always Show Avatars**: every message shows an avatar. This is the default.
- **Group Chats Only**: avatars show only in chats with two or more AI characters. In a chat with one AI character they are hidden.
- **Never Show Avatars**: no avatars in any chat.

**Avatar Display Style**

- **Circular**: avatars are round.
- **Rectangular (4:5)**: avatars are upright rectangles, a little taller than they are wide.

Changes apply to all chats immediately. To choose your own avatar, see [Profile Avatar](profile-avatar.md). For avatars that Quilltap generates for characters in a particular chat, see the end of [Background Models and Chat Services](chat-settings-ai-services.md).

## Automation

The **Automation** card in the **Games & Tools** group has three checkboxes. They control what Quilltap does automatically when a message mentions dice or a custom tool.

**Auto-Detect RNG Calls** (on by default). Quilltap looks in your messages and in character replies for dice notation such as `2d6`, `d20` or `3d10`, for phrases like "flip a coin", and for "spin the bottle". It then makes the roll and posts the result in the chat as a tool message that everyone in the chat can see.

- For your messages, the roll happens before the message is sent and the result appears before it.
- For a character's reply, the roll happens after the reply and the result appears after it.

This is what makes a character who says "I roll a d20 to attack" actually roll. Turn it off if you discuss dice or probability without wanting rolls, or if you prefer to roll by hand with the dice tool in Run Tool. See [RNG Tool](rng-tool.md).

**Auto-Run Custom Tools on Trigger Phrases** (off by default). When anyone in the chat says one of a custom tool's trigger phrases, that tool runs automatically with all its default values, and Pascal (the custom-tools feature) announces the result after the message. Phrases are matched as plain text in any capitalization. Carina question lines, a character's thinking and staff announcements are never checked. At most four tools run per message. The checkbox is greyed out while **Custom Tools** is off in the same group. See [Custom Tools](custom-tools.md).

**Hold intervenable rolls for me** (on by default). A custom tool marked as intervenable pauses after the roll is made and before it is announced, so you can adjust it, force an outcome or set it aside. A held roll waits for you for as long as it takes. Turn this off to let every roll go ahead as rolled, for example when you leave a chat running on its own. It is greyed out while **Custom Tools** is off.

## Timestamps and Time Zone

Quilltap can tell the model the current date and time, so a character knows when "now" is. This is configured for each chat, in the **Date and time** card of the New Chat form (open **Conversations**, choose **New Chat…**, and press **More options**). A character can also have its own default under **Timestamps** in its Chat Defaults, which is used for new chats where that character is the only one.

**Timestamp Injection Mode**

- **Disabled** (the default): no time is given to the model.
- **Conversation Start**: the time is included only at the start of the chat.
- **Every Message**: the time is updated with every message.
- **Every X Minutes**: the Host (the system voice that posts events in the chat) announces the time only if at least that many minutes have passed since the last announcement. The default is 15. The first message always gets an announcement.

**Timestamp Format**

- **Friendly**: for example "March 15, 2024 at 2:30 PM".
- **ISO 8601**: a machine-readable format with the time zone offset.
- **Date Only** and **Time Only**.
- **Custom**: your own format string, using [date-fns format tokens](https://date-fns.org/docs/format).

**Injection Method** is **Auto-prepend to system prompt** by default. If you untick it, you place the time yourself by writing `{{timestamp}}` in the system prompt.

**Fictional time.** Tick **Use fictional time** to give characters a made-up date and time, set in **Fictional Base Timestamp**. The fictional clock starts when the chat is created and then runs at the same speed as real time. The base time is read as a clock reading in the chat's time zone. You cannot reset the clock afterward. To start a story at a different hour, create a new chat. In a chat made before Quilltap 4.8, the fictional clock did not advance: it showed the base time on every turn. When you update from a version that old, the clock in such a chat starts running from its base time at the moment of the update.

## Choosing the Time Zone

By default Quilltap uses the server's time zone, which is often UTC if you run Quilltap in Docker. Quilltap picks the time zone in this order:

1. The **Timezone** field in the chat's own timestamp settings. Type a name from the list, such as `America/New_York`, or press **Detect** to use your browser's time zone. **Clear** removes it.
2. The default time zone from the **Time Zone** card in Settings (**Composer & Display** group). Type a name from the list or press **Detect**, and it is saved when you leave the field. **Clear** removes it. It is empty by default.
3. The `QUILLTAP_TIMEZONE` environment variable.
4. The server's own time zone.

The desktop app passes your operating system's time zone to the server automatically.

For Docker, set the variable when you start the container:

```
docker run -e QUILLTAP_TIMEZONE=America/New_York ...
```

Setting the variable matters beyond timestamps. Scheduled autonomous rooms, the daily token budget that resets at midnight, and how the Commonplace Book (a character's long-term memory) understands "today" and "last night" also depend on the server's clock. In Docker, setting `QUILLTAP_TIMEZONE` sets both the timestamp time zone and the container's own clock together. See [Episodic Memory](episodic-memory.md).

## Data Retention and Taboo

**Data Retention** (in **Context & Memory**) sets how many days a chat can sit unused before Quilltap's nightly cleanup removes its regenerable working data, such as compression caches, and old story backgrounds and portraits that nothing shows any more. The conversation itself is never touched. The setting is called **Keep inactive chats' working data for**, accepts 1 to 3650 days, and defaults to 30. It applies to all chats. See [Data Retention](data-retention.md).

**Taboo** (in **Characters & Prompts**) is a list of phrases that no character should use. Every character is told to avoid each phrase, including close variants, and to say the plain thing instead. The list holds up to 500 phrases of up to 200 characters each, and applies to the whole instance. See [Taboo](taboo.md).

## How Settings Save

Most settings save the moment you change them, with no Save button. A short spinner shows while a change is being stored. If a change cannot be saved, you see an error message. Number fields such as log retention save when you leave the field or press Enter.

## Setups for Common Goals

**Keep costs down.** Set a cheap model for background work, leave **Context Compression** on, turn on the Token Display checkboxes to watch your usage, and check LLM Logs to see which calls cost the most.

**Keep as much history as possible.** Turn **Context Compression** off and raise the window size. Expect higher cost on long chats.

**Keep things private.** Turn **Enable Logging** off or set a short retention, use a local model such as Ollama so nothing leaves your machine, and review which provider each profile uses.

**Run a long story.** Leave memory working with an embedding profile set up, choose how deleted and regenerated messages affect memories in **Memory Cascade**, and put the cheap model on something reliable.

## If Something Goes Wrong

**A setting will not save.** Reload the page and try again. If an error message appears, it says what failed. Check that Quilltap is still running and that the instance is unlocked.

**I cannot find a setting I remember.** Press `/` on the Settings page and search. The old Chat tab was split up, and the table above shows where each card went.

**My timestamps show the wrong hour.** Set the **Timezone** field when creating the chat, or set `QUILLTAP_TIMEZONE` on the server. Timestamps for an existing chat follow the time zone saved in that chat.

**I cannot turn on the trigger-phrase or intervention checkbox.** They are greyed out while **Custom Tools** is off. Turn it on in the same group.

**A dice roll happened that I did not want.** Auto-Detect RNG matched something that looks like dice notation. Turn off **Auto-Detect RNG Calls**, or avoid writing text such as `2d6` in chat.

For problems with the cheap model, memory, token counts or image descriptions, see the common questions in [Background Models and Chat Services](chat-settings-ai-services.md).

## In-Chat Settings Access

Characters with help tools enabled can read your current chat settings during a conversation using the `help_settings` tool with `category: "chat"`. This returns your token display, context compression, memory cascade, default timestamp, agent mode, automation, custom tool, LLM logging, avatar and time zone settings. The Concierge's settings have a category of their own, `category: "concierge"`; see [The Concierge](the-concierge.md). Ask a help-tools-enabled character something like "What are my chat settings?" and it will look them up.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=composer-display")`

## Related Pages

- [Composer Settings](chat-settings-composer.md) — Typing, shortcuts and display behavior
- [Background Models and Chat Services](chat-settings-ai-services.md) — Cheap model, image descriptions, memory, compression and logging
- [Connection Profiles](connection-profiles.md) — Choose which model each chat uses
- [API Keys](api-keys-settings.md) — Store credentials for providers
- [Image Generation Profiles](image-generation-profiles.md) — Set up image generation
- [Embedding Profiles](embedding-profiles.md) — Needed for memory and semantic search
- [Appearance Settings](appearance-settings.md) — Themes and how the interface looks
- [Story Backgrounds](story-backgrounds.md) — Generated backgrounds for chats
