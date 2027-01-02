---
url: /settings
---

# Settings (The Foundry)

> **[Open this page in Quilltap](/settings)**

The Settings page, whose heading reads **Settings · The Foundry** (The Foundry is the name of Quilltap's settings), is where you configure Quilltap: which AI services it uses, how chats look and behave, how memory works, how themes look, and how your data is protected and backed up. Settings are sorted into ten groups, and each group holds cards, one card per topic. Most changes save as soon as you make them.

## Opening Settings

1. Click **Settings** (the gear) at the bottom of the left rail.
2. Quilltap opens the **Connections** group, unless something needs your attention. In that case it opens the group that holds the first problem (see "The Attention Strip" below).
3. Choose a group from the list on the left. On a narrow screen, use the **Section** menu at the top. Then open the card you want by clicking its title.

## Help for a Card

Every card has a small question-mark button at the right end of its title bar, after the arrow that opens and closes the card. Click it to open the **Help** dialog on the help page that explains that card. The card stays open or closed as it was. A screen reader names the button "Help:" followed by the card's title, for example "Help: API Keys".

The heading at the top of the page has the same button. It opens this page.

You can also link straight to a place in Settings:

| Address | Where it goes |
|---|---|
| `/settings?group=security` | A group |
| `/settings?section=uncensored-desk` | A card. Its group opens, the card opens, and the page scrolls to it |
| `/settings?persona=pascal` | One part of Quilltap's settings, wherever they live (see "Viewing One Part at a Time") |
| `/settings?q=password` | The page, already searched |

Settings opens as a tab titled "Settings · The Foundry". A link to a group or a card names its group in the tab instead, for example "Settings · Connections", and a link to one part of Quilltap names that part.

## Finding a Setting

At the top of the page is a search field. Press **/** anywhere on the page to move the cursor into it, and press **Escape** to clear it.

As you type, the page narrows. The group list keeps only the groups with matches and shows a count beside each. Matching cards open on their own, and your words are highlighted in their titles. Plain words work well: try "password", "dice", "censor", "backup", "theme" or "dark mode". You can also search by the name of a part of Quilltap, such as "Pascal". Clear the search and the page returns to the group and cards you had open.

Some cards sit below a line marked **Advanced**. They work like the others, but they are rarely needed and some can do a lot at once, such as rebuilding every memory or deleting all data.

## Viewing One Part at a Time

Quilltap's features have names, and Settings uses them. Above the search field is a row of chips, one for each part of Quilltap: for example Aurora (characters and prompts), The Forge (providers and connection profiles), The Salon (the chat screen), The Commonplace Book (character memory), The Concierge (moderation), Calliope (themes), The Lantern (images), Pascal the Croupier (dice and games) and Saquel (keys and encryption).

Click a chip to see only the cards that belong to that part, from every group. A banner names what you are viewing, and **Show everything** (or clicking the chip again) restores the full page. Every card also carries a small badge showing which part it belongs to. The lens and the search work together. Some themes rename these parts, and the chips, badges and search follow the new names.

## The Attention Strip

When something needs fixing, a row of chips appears above the part chips. Each chip describes a problem, and clicking it opens the card that fixes it. The strip appears for:

- a connection, image or embedding profile whose API key is missing or whose provider is unavailable
- the Concierge being switched off
- memories that are still waiting for their embeddings
- a failed background task
- a plugin that failed to load

When nothing is wrong, the strip does not appear.

## The Ten Groups

### Connections

Connect Quilltap to AI services. Cards: **AI Stack Setup Wizard**, **Providers**, and **Cheap LLM Settings**.

- **AI Stack Setup Wizard** is a guided walk through providers, keys, models and profiles. See [AI Stack Setup Wizard](setup-wizard.md).
- **Providers** lists every provider you use, marked with its icon, with its API keys and every connection, image and embedding profile that relies on it. The **By kind** view switches to four lists: **API Keys**, **Connection Profiles**, **Image Profiles** and **Embedding Profiles**. See [API Keys Settings](api-keys-settings.md), [Connection Profiles](connection-profiles.md), [Image Generation Profiles](image-generation-profiles.md) and [Embedding Profiles](embedding-profiles.md).
- **Cheap LLM Settings** chooses the smaller model used for background tasks such as titles, summaries and memory extraction. See [Chat Settings: AI Services](chat-settings-ai-services.md).
- **Parallel Calls in Chats** sets how many tool calls and memory calls a chat makes at the same time. See [Parallel Calls in Chats](chat-parallel-calls.md).

### Composer & Display

How you write in the Salon and how conversations appear. Cards: **Composition Mode**, **Composer**, **Slash Commands**, **Text Replacement**, **Smart Typography**, **Auto-Scroll**, **Token Display** and **Thinking / Reasoning**. See [Composer Settings](chat-settings-composer.md), [Chat Settings](chat-settings.md) and [Thinking Display](thinking-display.md).

### Context & Memory

What characters remember and how much history each reply gets. Cards: **Context Compression**, **Memory Cascade**, **Data Retention**, **The Log**, **Extraction Grain**, **Recall Relevance** and **Maintenance**. Under **Advanced**: **Repair Missing Embeddings**, **Regenerate Memories** and **Regenerate Conversation Summaries**. See [Memory Maintenance](memory-maintenance.md), [Recall Relevance](memory-recall-relevance.md), [Data Retention](data-retention.md) and [The Log](the-log.md).

### Characters & Prompts

Cards: **Roleplay Templates**, **Prompts**, **Aurora's Core Whisper**, **Taboo** (phrases no character may use) and **Character Generation** (how many model calls the AI Wizard, Refine and Summon From Lore make at once). See [Roleplay Templates](roleplay-templates.md), [Prompts](prompts.md), [Core Whisper](core-whisper.md), [Taboo](taboo.md) and [Character Generation](character-generation.md).

### Images

Cards: **Story Backgrounds**, **Wardrobe Images**, **Default Aesthetics** and **Image Description**. See [Story Backgrounds](story-backgrounds.md), [Wardrobe Images](wardrobe-images.md) and [Image Aesthetics](image-aesthetics.md).

### Games & Tools

Cards: **Automation** (dice and detection), **Custom Tools**, **Agent Mode**, **Answer Confirmation**, **Brahma Console**, **Web Search Provider**, **Autonomous Rooms** and **Scheduled Autonomous Rooms**. Under **Advanced**: **General State**. See [Custom Tools](custom-tools.md), [Agent Mode](agent-mode.md), [Brahma Console](brahma-console.md), [Web Search Provider](web-search-provider.md) and [Autonomous Rooms](autonomous-rooms.md).

### Moderation

Controls what happens when a model refuses a request, which is handled by the Concierge. Cards: **On Duty**, **The Uncensored Desk**, **When a Provider Refuses** and **Display**. Under **Advanced**: **Pre-Screening (Advanced)**. See [The Concierge](the-concierge.md).

### Appearance

Cards: **Appearance** (themes and color mode), **Dynamic Backgrounds**, **Avatar Settings**, **Calliope** and **Tags**. See [Appearance Settings](appearance-settings.md) and [Tags Customization](tags-customization.md).

### Security

Cards: **Encryption Passphrase** and **Auto-Lock**. Under **Advanced**: **Delete All Data**. See [Database Protection](database-protection.md) and [Deleting Your Data](system-delete-data.md).

### Data & Maintenance

Cards: **Plugins**, **Backup & Restore**, **Import / Export**, **LLM Logging**, **LLM Logs**, **Tasks Queue** and **The Almanack (System Report)**. See [Plugins](plugins.md), [Backup & Restore](system-backup-restore.md), [Import & Export Data](system-import-export.md), [LLM Logs](system-llm-logs.md), [Managing Tasks](system-tasks-queue.md) and [The Almanack](the-almanack.md).

## First-Time Setup Order

1. **Connections.** Run the wizard, or add an API key and a connection profile from the **Providers** card.
2. **Composer & Display.** Adjust how the chat screen behaves.
3. **Images.** Once you have an image profile, choose the artist for story backgrounds.
4. **Context & Memory.** Tune what characters remember.

To add a new capability later, open **Data & Maintenance** and use **Plugins** to install it. Then open **Connections** and **Providers** to add any key or profile the new provider needs.

## How Changes Are Saved

Most settings save the moment you change them. There is usually no Save button. A brief message confirms the save for some cards.

If Quilltap is open in more than one browser window or on more than one device, some changes you make in one also appear in the others within a second or so, without a reload. These are most of the choices on the settings cards, the theme and the color mode, your text replacement rules, your API keys, and your connection, image and embedding profiles.

Other things on the Settings page may not update in another window until you reload it there. Examples are tags, roleplay templates, prompts and plugins.

If a change does not seem to apply, reload the page. For connection changes, send a new message or start a new chat.

## Old Bookmarks

Older Settings addresses ending in `?tab=chat` or `?tab=system&section=plugins` still work. Each opens the group and card where that setting now lives, so `?tab=chat&section=taboo` opens **Taboo** under **Characters & Prompts**. Old `/foundry/<name>` addresses open the matching part's view.

## If Something Goes Wrong

### I cannot find a setting

Type a plain word for it into the search field, or click the chip for the part of Quilltap you think it belongs to. Some cards only matter once something else is set up. For example, image settings need an image profile, and image profiles need an API key first.

### A change did not take effect

Reload the page. Check that the thing it depends on exists, such as an API key or a connection profile. Look at the attention strip for a missing key.

### Where did the Save button go

There is none for most settings. They save when you change them. Cards that need an explicit step, such as installing a plugin or restoring a backup, have their own buttons.

## In-Chat Settings Access

Characters with help tools enabled can read your current settings during a conversation. The `help_settings` tool takes a `category` parameter with these values:

- **`overview`**: a high-level summary of configured profiles, counts and key preferences
- **`chat`**: token display, context compression, memory cascade, timestamps and agent mode
- **`concierge`**: the Concierge's duty switch, uncensored desk, refusal rule, display and pre-screening settings
- **`connections`**: your configured providers and models (API keys are never shown)
- **`embeddings`**: embedding and memory search profiles
- **`images`**: image generation profiles and story background settings
- **`appearance`**: theme preference, avatar settings, tag styles and dynamic backgrounds
- **`templates`**: roleplay templates and the current default
- **`system`**: the plugin list and logging settings

To use it, ask a help-enabled character something like "What are my current settings?" or "Show me my connection profiles."

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings")`

## Related Pages

- [Getting Started with Quilltap](startup-wizard.md) — First-run setup
- [AI Stack Setup Wizard](setup-wizard.md) — Guided provider setup
- [Appearance Settings](appearance-settings.md) — Themes and color mode
- [The Rail and Its Menus](navigation.md) — How to reach Settings and the rest of Quilltap
- [Search Bar](search.md) — Searching chats, characters and files
