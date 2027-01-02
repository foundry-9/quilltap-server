---
url: /prospero
---

# Projects Overview

> **[Open this page in Quilltap](/prospero)**

A project groups the chats, files, characters and settings for one piece of work, such as a novel, a roleplay campaign or a world you are building. Everything you put in a project is available to the characters in that project's chats, so you do not have to paste the same background into every conversation.

Projects are part of Prospero, the area of Quilltap that deals with tools and projects. Projects are optional. You can use Quilltap for as long as you like without making one.

## What a Project Gives You

When a chat belongs to a project:

- **Instructions.** Text you write once is added to the system prompt (the standing instructions a model reads before every reply) for every character in every chat of the project.
- **Files.** The project has its own document store in the Scriptorium (Quilltap's file and document system). Characters can list, read and search it with their file tools.
- **Defaults.** The project can set a default roleplay template, image profile, agent mode and tool restrictions for new chats.
- **Shared objects.** A project can hold its own wardrobe (garments), inventory (objects), Atlas entries (named places and things) and scenarios (opening scenes) that every chat in the project can use.
- **One place to look.** The project page lists all of its chats.

## Is a Project Right for This?

Use a project when you will come back to the same material again and again: a story series, a campaign, a worldbuilding bible, a research topic. Skip it for a quick one-off chat or when you are just trying out a new character.

## Creating a Project

1. Open **Library** and choose **Projects**.
2. Click **Create Project**.
3. Type a **Name**. It is required and can be up to 100 characters.
4. Optionally type a **Description**, up to 2,000 characters.
5. Click **Create**.

The new project appears as a card on the Projects page. Each card shows the name, the number of chats and files, and the description. Click **Open** to go into the project.

## The Project Page

The page opens with a header. It has a **← Projects** link back to the list, the project name and description, a **New Chat** button and an **Edit** button. **Edit** turns the name and description into text boxes and opens an **Icon** editor for the project's emoji or SVG icon (see Project Settings). Click **Save** to keep your changes or **Cancel** to discard them.

Below the header is a grid of cards. Click a card's title to open or close it. The first time you visit a project every card is open. On later visits every card starts closed, so click a title to open the one you need.

| Card | What it is for |
|---|---|
| **Files** | The project's files in a compact file browser, with **Upload here** and **Browse All Files**. See Project Files. |
| **The Scriptorium** | Other document stores linked to the project. |
| **Scenarios** | Reusable opening scenes for new chats. See Project Scenarios. |
| **Wardrobe** | Garments every character in the project can wear. See Project Wardrobe. |
| **Inventory** | Objects every character in the project can carry. See Project Inventory. |
| **The Atlas** | Named places, vehicles and other things in the project's world. See Project Atlas. |
| **Disguises** | False faces any character in the project's chats may be given to wear. See Project Disguises. |
| **Characters** | Who may use the project's files, wardrobe and inventory. See Project Characters. |
| **Model Behavior** | Default agent mode, answer confirmation, roleplay template, `@Brahma` engine and tool defaults. |
| **Project Settings** | The project instructions and the project state. |
| **Image Generation** | Avatar, image profile, story background and image style defaults. |

The **Chats** section sits under the cards. It lists the project's chats and loads more as you scroll or when you click **Load more**. Click **New Chat** there to start another. The small remove action on a chat's card takes it out of the project without deleting it.

## Starting a Chat in a Project

There are three ways to put a chat in a project.

1. **From the project.** Click **New Chat** on the project page. The new chat form opens with this project already chosen.
2. **From the new chat form.** In the form, use the **File this chat under a project** menu. The menu only appears when you have at least one project.
3. **From an existing chat.** Open the chat's Chat Sidebar, open the **Chat** drawer, and click the **Project** button. In the **Assign to Project** dialog, pick a project and click **Save**. Choose **No project** to take the chat out of its project.

See Project Chats for what a chat gains from its project.

## Project Instructions

Instructions are text you write that every character in a project chat receives. Use them for world rules, tone, genre, or how you want the characters to treat your files. You edit them in the **Project Settings** card. See Project Settings for how to write them.

## Project Files and the Tools That Use Them

Characters read and write project files with the Scriptorium tools: `doc_list_files`, `doc_read_file` and `doc_grep` for looking, and `doc_write_file` and others for changing files. They also have a tool called `project_info`. Its `get_info` action returns the project's name, description, character roster, counts and linked document store. Its `get_instructions` action returns the full instructions text.

A character does not need you to tell it to use these tools. If you ask "what does my world bible say about the Eldoria guilds?", a character that can reach the project's files will usually search them first. See Using Files with AI for the full list of tools.

## Deleting a Project

On the Projects page, click the trash icon on a project's card, then click **Delete project** in the confirmation. The confirmation says that the project's chats and files are set loose, not deleted. The chats stay in your Salon list with no project, and your files are not erased. The project itself cannot be brought back.

The project's own document store is kept, and so is every other store it was linked to; only the links are removed. If the project kept a [running history](histories.md), no more entries are written, and the entries already written stay in the project's store.

If Quilltap says that the project could not be deleted, nothing has changed: its chats are still in it. You can try again.

## Troubleshooting

### A character ignores the project instructions

- Check that the chat is in the project. The Chat Sidebar's **Chat** drawer shows **Project: name** on its button when it is.
- Check that you clicked **Save** in the **Project Settings** card. The button is greyed out when there is nothing new to save.
- Help chats and the Brahma Console do not receive project instructions. Ordinary Salon chats and one-off Carina questions (`@Name:` and `@Name?`) do.
- If the instructions are long, keep the important rules near the top and make them specific.

### A character cannot reach the project files, wardrobe or inventory

The project may be set to roster only. Open the **Characters** card and either switch **Allow Any Character** on or add the character to the roster. See Project Characters.

### A chat is missing from the project page

- Quick-hide may be hiding it. The **Chats** section shows "No visible chats (some may be hidden)" when every chat is hidden. See Quick-Hide.
- Scroll down and click **Load more** if the list is long.

### I cannot find my project

Open **Library** and choose **Projects**. Every project is listed there. The list updates by itself when a project is created, renamed or deleted somewhere else, such as in a second window or by an import. If the page says "No projects yet", click **Create your first project**.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero")`

## Keeping a History

A project can keep a running history: once a day Quilltap records what its chats' rubric calls significant, and every character in the project's chats knows about it. Start one on the project page's **History** card. See [Running Histories](histories.md).

## Related Pages

- [Running Histories](histories.md) — a daily record of what happens in the project's chats
- [Project Chats](project-chats.md) — What a chat gains from belonging to a project
- [Project Files](project-files.md) — Adding, browsing and organizing project files
- [Project Characters](project-characters.md) — The character roster and file access
- [Project Scenarios](project-scenarios.md) — Reusable opening scenes for the project's chats
- [Project Wardrobe](project-wardrobe.md) — Shared garments every character in the project can wear
- [Project Inventory](project-inventory.md) — Shared items every character in the project can carry
- [Project Atlas](project-atlas.md) — Named places and things in the project's world
- [Project Disguises](project-disguises.md) — Disguises any character in the project's chats can wear
- [Project Settings](project-settings.md) — Instructions, defaults and image settings
- [Chats Overview](chats.md) — General chat functionality
- [Files Management](files.md) — Quilltap Uploads, your files that belong to no project
- [Characters](characters.md) — Character creation and management
