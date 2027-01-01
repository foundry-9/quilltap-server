---
url: /prospero/:id
---

# Project Chats

> **[Open this page in Quilltap](/prospero)**

A project chat is an ordinary chat in the Salon (Quilltap's chat screen) that has been filed under a project. It works like any other chat, and it also gets the project's instructions, its files, and its shared wardrobe, inventory, scenarios and defaults. Use project chats for work you want to keep together and keep consistent.

## What a Project Chat Gets

- **Project instructions.** The text in the project's **Project Settings** card is added to every character's system prompt (the standing instructions a model reads before each reply). See Project Settings.
- **File tools.** Characters can list, read, search and edit the project's files with the Scriptorium tools, such as `doc_list_files`, `doc_read_file` and `doc_grep`. See Project Files.
- **The `project_info` tool.** A character can ask for the project's name, description, roster, counts and linked document store (`get_info`) or for the full instructions (`get_instructions`).
- **Shared objects.** The project's wardrobe, inventory and Atlas entries are available to the chat. Who may use the files, wardrobe and inventory is controlled by the project's roster. See Project Characters.
- **Defaults for new chats.** A new chat in the project starts with the project's roleplay template, image profile and tool settings, and its scenarios appear in the new chat form.
- **A place in the project's list.** The chat is listed in the project's **Chats** section.

Nothing about the chat itself is different. You still choose characters, send messages and use the Chat Sidebar as usual.

## Starting a Project Chat

### From the Project

1. Open **Library** and choose **Projects**, then click **Open** on a project.
2. Click **New Chat** in the header or in the **Chats** section.
3. Choose characters and, if you like, a starting scenario in the new chat form.
4. Start the chat. It is filed under the project.

### From the New Chat Form

If you start a chat from somewhere else (for example open **Conversations** and choose **New Chat…**), use the **File this chat under a project** menu in the form. The menu is shown when at least one project exists. Choose **— None (General) —** to keep the chat out of every project. When you continue an existing chat in a new one, the form shows a **Project** menu instead, with **— No project —** as the way to leave the project out.

## Adding an Existing Chat to a Project

1. Open the chat.
2. Open the Chat Sidebar on the right and expand the **Chat** drawer.
3. Click the **Project** button. It reads **Project: name** if the chat is already in one.
4. In the **Assign to Project** dialog, choose a project under **Select Project**.
5. Click **Save**.

A message such as "Chat moved to" the project's name confirms the change. The chat's wardrobe view refreshes so the project's garments show up.

## Taking a Chat Out of a Project

Use either of these. The chat is not deleted.

- In the chat, open the **Assign to Project** dialog as above, choose **No project** and click **Save**.
- On the project page, use the remove action on the chat's card in the **Chats** section. If the chat has since been moved to another project, or is already out of this one, it stays as it is and a message says that it is not in this project.

## Finding Project Chats

The project page lists the project's chats, with a title, participants and message count on each card. It loads more as you scroll, or when you click **Load more**.

The chats also appear in your main chat list. Open **Conversations** and choose **Chats**. A chat in a project shows its project name.

Quick-hide can hide chats. If the project page says "No visible chats (some may be hidden)", open the Quick-hide menu on the rail and check what is hidden. See Quick-Hide.

## Characters and Roster in Project Chats

Any character can join any project chat. The roster does not control who may chat. It controls who may use the project's files, wardrobe and inventory with their tools. Joining a chat does not add a character to the roster. See Project Characters.

All characters in a multi-character project chat receive the project instructions. Turn order, talkativeness and the other multi-character controls work the same as in any chat. See Multi-Character Chats and Turn Manager.

## Troubleshooting

### The characters do not follow the project

- Check that the Chat Sidebar's **Project** button shows the project's name.
- Check that the instructions were saved in the **Project Settings** card.
- Long or vague instructions work poorly. Keep them short and specific, and write them to the character ("You are…").
- A character's own prompt can pull against the project's instructions. Make sure they agree.

### A character says it cannot reach the project files, wardrobe or inventory

The project is probably set to roster only and the character is not on the roster. Add it in the **Characters** card or switch on **Allow Any Character**. Any character can still chat.

### The chat shows the wrong project

Open the **Assign to Project** dialog and choose the right project. Changing the project does not rewrite old messages.

### A character does not use the project's file tools

Check the project's **Default Tool Settings** (in the **Model Behavior** card) and the chat's own tool settings, because file tools can be switched off in either place. Also check that the project has files: the **Files** card shows the count.

### The project's default roleplay template or tool settings are missing from an old chat

The project's defaults are copied into a chat when it is created. A chat that existed before you set them keeps what it has. Change an existing chat's settings in its Chat Sidebar.

### The project's scenarios are not in the new chat form

The new chat form only shows a project's scenarios once the project is chosen in the form. Choose the project first. See Project Scenarios.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [Projects Overview](projects.md) — The project page
- [Project Files](project-files.md) — File management
- [Project Characters](project-characters.md) — The character roster
- [Project Settings](project-settings.md) — Instructions and defaults
- [Project Scenarios](project-scenarios.md) — Opening scenes for project chats
- [Chats Overview](chats.md) — General chat functionality
- [Multi-Character Chats](chat-multi-character.md) — Group conversations
- [Turn Manager](chat-turn-manager.md) — Who speaks next
- [Quick-Hide](quick-hide.md) — Hiding chats and characters by tag
