---
url: /scenarios
---

# General Scenarios

> **[Open this page in Quilltap](/scenarios)**

A scenario is the starting situation for a chat: a short passage that sets the scene, such as where the characters are and what has just happened. Quilltap gives it to every character in the chat as part of their instructions.

General scenarios are the ones you keep for every chat, whatever project it belongs to, or whether it belongs to a project at all. Use them for scenes you reuse often, so you do not have to write them again each time.

Open **Conversations** and choose **Scenarios** to manage them.

## The four places a scenario can live

Quilltap keeps scenarios in four places:

- **General scenarios** (this page) are available to every chat except help chats.
- **Project scenarios** belong to one project. See [Project Scenarios](project-scenarios.md).
- **Group scenarios** belong to a group of characters. See [Groups](groups.md).
- **Character scenarios** belong to one character, and are offered only when exactly one AI character is in the chat.

When you start a chat, the **Starting Scenario (Optional)** list shows all that apply, grouped under **Project Scenarios**, **General Scenarios**, **Group Scenarios: (group name)**, and **Character Scenarios**. A default scenario is tagged "(project default)", "(general default)", "(group default)" or "(character default)". At the top are **Custom...** (write your own) and **Browse all scenarios…** (search every scenario in Quilltap; see [Scenario Browser](scenario-browser.md)).

## Which scenario is chosen for you

If a scenario is marked as a default, the list starts on it. Quilltap picks the first default it finds, in this order:

1. the single character's own default scenario,
2. the project's default,
3. the general default.

If none of these exists, the list starts on **Custom...**. Group scenarios are never chosen automatically.

When the project's default is selected and the character also has a default of its own, a note under the list offers a one-click switch to the character's default.

## The scenario files

General scenarios are Markdown files in the `Scenarios/` folder of a document store called **Quilltap General**. This store exists in every Quilltap instance and is shared by all chats. Quilltap creates it at startup. If you delete the store, Quilltap makes it again at once, empty, with a new `Scenarios/` folder. If you delete only the `Scenarios/` folder, Quilltap makes it again at the next start. Files you deleted do not come back.

A scenario file looks like this:

```yaml
---
name: A Quiet Evening
description: For when the cast simply wants to talk.
isDefault: true
---

The day is over. {{char}} and {{user}} settle into the parlour and talk
about nothing in particular.
```

- `name` is the title in the lists. If it is missing, the file name is used.
- `description` is an optional one-line subtitle.
- `isDefault` marks the general default. Only one file should have it. If several do, the one whose file name comes first alphabetically wins, and the page shows a warning.
- `archived` set to `true` hides the scenario from the lists. Leave the key out for a normal scenario.

The text after the closing `---` is what the characters receive when the chat is created. `{{char}}` becomes the character's name and `{{user}}` becomes your name. Use the exact key `isDefault`. A file marked `default: true` is just an ordinary scenario, and no default is chosen.

## Creating and editing

On the **Scenarios** page you can:

- **+ New scenario** opens a form with **Filename**, **Name**, **Description**, a checkbox to use the scenario as the general default, and the **Scenario body** editor. Press **Create scenario** to save. The file name is limited to 100 characters, the name to 200, and the description to 500.
- **Edit** changes an existing scenario. Press **Save changes** when done.
- **Rename** changes the file name only.
- **Delete** removes the file after you confirm. Chats that already used the scenario are not affected, because its text was copied into the chat when it began.
- The radio button at the start of a row makes that scenario the general default. The old default is demoted. Only that setting changes, so an edit you made to the text somewhere else is kept.
- **Ask the Host to set the scene** asks the Host to research and write a scene. See [Scenario Builder](scenario-builder.md).

On a wide window the **Edit**, **Rename**, **Archive**, and **Delete** buttons are shown in each row. On a narrow window they move into a **⋮** menu at the end of the row.

## Archiving a scenario

Archiving hides a scenario you no longer want in the lists but do not want to delete, such as a seasonal scene. Press **Archive** on a row. The scenario disappears from the New Chat list, the in-chat picker, and this page. The file stays, with `archived: true` added to its header. Its text is not touched.

To see archived scenarios, tick **Show archived** on this page. They return with an **Archived** badge and a **Restore** button. The same checkbox sits under the scenario list on the New Chat form and in the chat sidebar, where archived scenarios can be picked.

- A chat that already uses a scenario you archive carries on unchanged.
- An archived scenario cannot be the default. If you archive the current default, there is no general default until you choose one. Restoring the scenario does not make it the default again.
- Unticking **Show archived** hides them again.

## Picking a scenario for a new chat

Choose from the **Starting Scenario (Optional)** list, or choose **Custom...** to write one.

- Within each group, scenarios are sorted by title (then file name), ignoring a leading "The". This order is the same everywhere in Quilltap.
- If you pick a ready-made scenario, a notes box stays open below it. What you type there is added beneath the chosen scenario rather than replacing it. Use it for details such as "and a storm has cut the power". Your notes stay in place if you change the selection.
- If you choose **Custom...**, what you write is the whole scenario.
- A scenario from another shelf (chosen through **Browse all scenarios…**) appears under **Elsewhere**.

## Changing a chat's scenario later

A chat's scenario can be changed while you are talking. In the chat sidebar, open the **Chat** drawer, choose a scenario under **Scenario**, and press **Change scenario**. Quilltap rewrites the characters' instructions and the Host posts a message announcing the change. See [Chats](chats.md).

## Everything else in Quilltap General

Quilltap General is also a shared document store for any file you want every chat to reach. Every character in every chat except help chats can use the document tools on it, naming it as `mount_point: "Quilltap General"`. See [The Scriptorium](mount-points.md).

A `Knowledge/` folder in Quilltap General is searched for passages relevant to the conversation. A matching file can then be shown to the character during a turn. Put a style guide or a world glossary there if every chat should know it. Character vaults (the document store Quilltap keeps for each character) and project stores can have their own `Knowledge/` folders, and when a phrase matches in several places the character's own folder ranks first, then the project's, then Quilltap General.

## If something goes wrong

**My scenario is not in the list.**
Check that it is not archived (tick **Show archived**), that it is in the `Scenarios/` folder, and that you are not looking at a help chat. A character's scenarios appear only when exactly one AI character is chosen.

**The list opens on Custom... instead of my default.**
Check the file uses `isDefault: true`, not `default: true`, and that the scenario is not archived. A character or project default, when it exists, is chosen first.

**Two scenarios claim to be the default.**
The page shows a warning. Edit one file, or use the radio button on the one you want.

**A message says the front matter cannot be read.**
The file's header has a mistake, such as a missing closing `---` line or a value with a colon in it that is not in quotation marks. Saving, archiving, or choosing the scenario as the default is refused, so that the header is not lost. The message says what is wrong. Open the file in Quilltap General, correct it, and try again.

**A message says somebody else was saving this scenario at the same time.**
The file changed twice while Quilltap was saving your change, for example from another window. Nothing of yours was saved. Try again.

**I changed a scenario but my existing chat did not change.**
A chat gets a copy of the text when it starts. Use **Change scenario** in the chat's sidebar to apply a different one.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/scenarios")`

## Related Pages

- [Project Scenarios](project-scenarios.md) — scenarios kept with a project
- [Scenario Builder](scenario-builder.md) — having the Host research and write a scene
- [Scenario Browser](scenario-browser.md) — choosing a scene from any shelf
- [Groups](groups.md) — group scenarios
- [The Scriptorium](mount-points.md) — browsing and editing document stores directly
- [Chats](chats.md) — starting a chat and changing its scene
