---
url: /prospero/:id
---

# Project Settings

> **[Open this page in Quilltap](/prospero)**

A project's settings decide what its chats start with: the instructions every character reads, which tools are available, which roleplay template and image profile new chats use, and how the project page looks. This page covers each setting and where to find it.

Settings are spread over cards on the project page. Open **Library**, choose **Projects**, and click **Open** on a project. Click a card's title to expand it.

## Project Name and Description

Click **Edit** in the project header. The name and description turn into text boxes, and an **Icon** editor opens below them.

- **Name.** Required, up to 100 characters.
- **Description.** Up to 2,000 characters. It is shown on the project page and on the project's card in the list.
- **Icon.** An **Emoji** and, if you like, an **SVG** drawing shown in its place. The icon appears on the project's card, in the page header and in the file picker's list of projects. A project with no icon shows a folder.

In the **Emoji** field you can type a colon and part of an emoji's name, such as `:mask`, and pick from the list that opens (arrow keys and Enter or Tab, or click), or type the full name with a closing colon, such as `:performing_arts:`, to insert it at once. Any short text up to 16 characters is also accepted.

An SVG is a small drawing stored as text. Paste its code into the **SVG** box, or choose **Choose file…** to load a `.svg` file from your computer; the file is read in your browser and nothing is uploaded. It can be at most 16 KB, and the meter under the preview shows how much you are using. When it saves, Quilltap removes anything that could run or load from elsewhere: scripts, styles, embedded web content, event handlers and links to outside files. An SVG drawn in one color using `currentColor` (or with no color set) takes the color of the text around it, so it suits light and dark themes; one with its own colors keeps them. **Clear** removes the SVG. The emoji is kept when you add an SVG and is still used wherever only text can appear. If the SVG cannot be used, a message appears under the box and the change is not saved.

Click **Save** to keep the change or **Cancel** to throw it away.

## Project Instructions

Project instructions are text that is added to the system prompt of every character in every chat of the project. The system prompt is the set of standing instructions a model reads before it replies. You can use instructions for world rules, tone, genre, how the characters should treat your files, or anything else that should always be true in this project.

1. Open the **Project Settings** card.
2. Type in the **Project Instructions** editor. The limit is 10,000 characters.
3. Click **Save**. The button stays greyed out until you change something.

New messages in existing chats pick up the change. You do not need to start a new chat.

### Who Receives the Instructions

- Every character in a project chat receives them, including every character in a multi-character chat.
- One-off Carina questions (`@Name:` and `@Name?` in a message) in a project chat receive them too.
- Help chats and the Brahma Console do not.

You can use `{{char}}` for the speaking character's name and `{{user}}` for your name in the instructions (if you play several characters in the chat, the first of them that is present). Quilltap fills them in for each character.

### Write to the Character, Not About It

Each character reads the instructions as part of its own prompt. Write them as if you were talking to that character. "You are helping draft sermon material. Cite chapter and verse." works well. "The characters should help with sermon material." reads to the character like facts about other people.

### An Example

```
You are in the Kingdom of Eldoria, a medieval fantasy world with magic.

- Magic is common but takes years of training.
- The kingdom is at peace, but tension is rising on the northern border.
- Technology is roughly medieval European. There is no gunpowder.

Stay in character. When something about Eldoria is in the project's files, follow it.
If you are not sure about a fact, ask me instead of inventing one.
```

The instructions are cached by the model provider between replies when the provider supports prompt caching, so a stable block of instructions is cheap to keep. Editing them changes the cached text for the next reply.

## Project State

The **Project Settings** card also has a **Project State** row with a **View/Edit** button. The state is a block of JSON (structured data) that characters and custom tools can read and write: counters, flags, a score, an inventory list, anything a game or story needs to remember. The **Project State** dialog lets you edit the JSON by hand and click **Save**. **Reset State** clears it, after you press **Reset state** in the confirmation.

## Model Behavior Card

This card holds defaults for the project's chats. Each dropdown has an inherit option. Inherit means the project says nothing, so the usual setting applies. A single chat can usually override a project default in its own Chat Sidebar. There, an **Inherit** option shows what it currently gives and where that comes from, for example **Inherit (on, from project Harbour Lights)**.

### Agent Mode

Agent mode lets a character use tools several times in one turn and check its own work. The options are **Inherit from global/character**, **Enabled by default** and **Disabled by default**. See Agent Mode.

### Answer Confirmation

When it is on, Quilltap checks answers a character looked up against what the character actually knew that turn. The options are **Inherit from global**, **Enabled by default** and **Disabled by default**. A single chat can still override the project. See Answer Confirmation.

### Default Roleplay Template

A roleplay template sets the formatting rules for a chat, such as how actions and speech are marked. Choose one from **Default Roleplay Template**, or leave it on **Inherit from global default**. New chats in the project use the project's template first, then your global default (open **Settings**, go to the **Characters & Prompts** group and find the **Roleplay Templates** card), then none. See Roleplay Templates.

### Inline Brahma Engine

Typing `@Brahma:` or `@Brahma?` in a chat asks the Brahma Console, a plain model chat with no character, for a one-off answer. **Inline Brahma Engine** picks the connection profile (a saved model and provider choice) that answers. The order is the project's engine, then the global engine (open **Settings**, go to the **Games & Tools** group and find the **Brahma Console** card), then your default connection profile. A deleted profile is skipped, and so is one with **Allow tool use** unticked, because Brahma does not work without tools. See Brahma Console.

### Web Search Provider

When a character uses the **Search Web** tool, a search provider plugin such as Serper or Brave runs the search. **Web Search Provider** picks which one the project's chats use. The list shows only providers that have an active API key, or need none. The order is the chat's own choice, then the project's, then the global choice (open **Settings**, go to the **Games & Tools** group and find the **Web Search Provider** card), then any other provider that can run. If the chosen provider has no key or its search fails, the next one is tried. A connection profile's native web search does not use this setting. See [Web Search Provider](web-search-provider.md).

### Default Tool Settings

The row shows a summary such as "All tools enabled" or "2 tools disabled". Click **Configure** to open **Default Tool Settings**, switch off individual tools or whole groups, and click **Save**.

These defaults apply to new chats in the project. People turn tools off to keep a project private (for example by disabling web search), to keep it text-only (by disabling image tools), or to stop accidental tool use.

## Image Generation Card

This card holds image defaults for the project. See Lantern for background on image generation.

- **Avatar Generation.** Whether character avatars are regenerated when an outfit changes in new chats. The options are **Not set (off)**, **Enabled by default** and **Disabled by default**. There is no global setting for this, so **Not set** means off.
- **Default Image Profile.** The image profile new chats use. The order is the project's profile, then the character's own default, then your global default. It also paints the story backgrounds of any chat in the project that has no image profile of its own, ahead of the profile chosen on the Story Backgrounds card in Settings; existing chats follow a change at once. Choose **Inherit from global default** to leave it unset. The option names include the provider and model so you can tell profiles apart.
- **Announce Lantern Images to Characters.** When on, each generated background or picture is announced in the chat so the characters can see it on their next turn. The options are **Not set (off)**, **Announce to characters** and **Keep silent**. There is no global setting for this, so **Not set** means off. A chat's own choice in its sidebar overrides the project.
- **Story Backgrounds.** Choose **Use theme background (no image)** or **Latest chat background**. The second shows the most recent background from any chat in the project. See Story Backgrounds.
- **Default Aesthetics.** Two Markdown editors, **Default Image Aesthetic** for the look of scenes and backgrounds and **Default Character Aesthetic** for how people and outfits are drawn. Leave a field empty to use your global style. Each editor has its own **Save** button. See Image Aesthetics.

If Dynamic Backgrounds is on in **Appearance** settings and the project has at least three story backgrounds, the project page shows a changing collage instead of the setting above. See Dynamic Backgrounds.

## Who May Use the Project's Files

The **Characters** card holds the **Allow Any Character** switch, which is on by default. When it is on, every character in a project chat may use the project's files, shared wardrobe and shared inventory with their tools. Turn it off to limit that to the characters you add to the roster. Whether a character may chat in the project is never restricted. See [Project Characters](project-characters.md).

## Changes Save Automatically, Except Where There Is a Button

Dropdowns and switches save the moment you change them. Instructions, the project name and description, and the two aesthetic editors each have their own **Save** button.

## Troubleshooting

### Instructions will not save

The **Save** button is greyed out when the text matches what is already saved. If the text is over 10,000 characters, shorten it. If you see an error, check that Quilltap is still running and try again.

### A tool setting does not seem to apply

- Tool defaults are copied into a chat when it is created. A chat that already exists keeps its own tool settings. Change those in the chat itself.

### The default roleplay template or image profile did not apply

These defaults are copied into a chat when it is created. Existing chats keep what they have. Change an existing chat's settings in its Chat Sidebar. The one exception is story backgrounds: a chat with no image profile of its own paints them with the project's default image profile, and follows a change to it at once.

### The Inline Brahma Engine dropdown is empty

The list is made of your connection profiles that have **Allow tool use** ticked. Create one, or tick the box on one you have. See Connection Profiles.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [Projects Overview](projects.md) — The project page and what a project is
- [Project Files](project-files.md) — Files and document stores
- [Project Chats](project-chats.md) — Conversations in projects
- [Project Characters](project-characters.md) — The character roster
- [Tools Settings](tools-settings.md) — Global tool configuration
- [Roleplay Templates](roleplay-templates.md) — Prose formatting templates and the global default
- [Agent Mode](agent-mode.md) — Letting a model use tools several times per turn
- [Answer Confirmation](answer-confirmation.md) — Checking looked-up answers
- [Brahma Console](brahma-console.md) — The character-less model chat
- [Web Search Provider](web-search-provider.md) — Which search plugin the Search Web tool uses
- [Groups](groups.md) — Standing instructions for groups of characters
