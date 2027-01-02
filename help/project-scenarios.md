---
url: /prospero/:id
---

# Project Scenarios

> **[Open this page in Quilltap](/prospero)**

A scenario is a short piece of text that sets the scene when a chat begins: where the characters are, what time it is, what has just happened. A project scenario is a scenario saved once in a project and offered for every new chat in that project, whichever character you choose. You write the opening once instead of retyping it each time.

Project scenarios belong to the project as a whole. A character can also have its own scenarios, and Quilltap has general scenarios that are offered in every chat. See General Scenarios for those.

## Where Scenarios Are Kept

Each scenario is a Markdown file in a `Scenarios/` folder inside the project's own document store (named `Project Files:` followed by the project name). Quilltap creates the folder for you when you visit the project page. Because they are ordinary files, you can also edit them in the Scriptorium.

A scenario file can start with a block of settings called frontmatter, between two lines of three dashes:

```yaml
---
name: Welcome to the Estate
description: A summer evening, everyone gathered in the conservatory.
isDefault: true
---

The conservatory glows amber as the sun lowers into the rose garden.
{{char}} has just poured a fresh cup of tea, and {{user}} is settling
into the wicker chair by the window.
```

- **`name`** is the title shown in the pickers. If it is missing, the file name (without `.md`) is used.
- **`description`** is a one-line subtitle under the name. It is optional.
- **`isDefault`** marks the project's default scenario. Only one file should have it. If several do, the one that comes first alphabetically wins, and the card shows a warning naming the files so you can fix it. The key must be spelled `isDefault`. A file marked `default: true` is not a default.
- **`archived`** set to `true` hides the scenario from the pickers without deleting it. Leave the key out to keep a scenario in use.

Everything after the closing dashes is the scenario text. It is added to the system prompt (the standing instructions a model reads) when the chat is created. `{{char}}` is replaced with the character's name and `{{user}}` with yours.

## Managing Scenarios

Open the **Scenarios** card on the project page. Its title shows how many scenarios there are. The card has these controls:

- **+ New scenario** opens an editor with a **Filename**, a **Name**, an optional **Description**, a checkbox **Use this scenario as the project default for new chats**, and the **Scenario body** in a Markdown editor.
- **Edit** opens the same editor for an existing scenario.
- **Rename** changes the file name. The text stays the same.
- **Archive** hides the scenario from every picker. **Restore** brings it back.
- **Delete** removes the file after you confirm. It cannot be undone. Chats that already started with the scenario are not changed, because the text was copied into the chat when it began.
- The radio button at the start of a row sets that scenario as the project default. Archived scenarios cannot be the default. If you archive the default, the project has none until you choose another, and restoring the scenario does not make it the default again. Choosing a default, archiving and restoring do not touch a scenario's text, so an edit you made somewhere else is kept.
- **Show archived** shows archived scenarios with an **Archived** badge.
- **Ask the Host to set the scene** has a Quilltap helper called the Host research a place and time you name and write a scene. When it is ready, **Save as scenario…** files it in this project or somewhere else. This uses a model and may cost money. See Scenario Builder.

When the card is narrow, **Edit**, **Rename**, **Archive** and **Delete** are in a **⋮** menu at the end of the row.

## Choosing a Scenario for a New Chat

In the new chat form, the **Starting Scenario (Optional)** menu lists the scenarios you can use:

- **Custom...** is for a scene you type on the spot.
- **Browse all scenarios…** opens the Scenario Browser, where you can pick a scene from any project, character or group. See Scenario Browser.
- **Project Scenarios** are this project's scenarios.
- **General Scenarios**, **Group Scenarios** and **Character Scenarios** appear when they exist. Character Scenarios appear only when you have chosen exactly one model-controlled character.

Next to the menu's label, **Ask the Host to set the scene** opens the same helper as the project card, and a **Show archived** checkbox under the menu lets you pick a scenario you have archived.

The form picks a starting choice for you. A single chosen character's own default scenario comes first, then the project default, then the general default, so the project's default wins over the general one. If the project default is showing and the character has its own, a note tells you and offers a click to switch. Once you choose by hand, changing the cast or the project no longer changes your choice.

The text box under the menu stays open after you choose a scenario. What you type there is added beneath the chosen scenario, so you can add tonight's details without changing the saved scenario. See General Scenarios for more.

## Changing the Scenario Later

Open the chat's Chat Sidebar, open the **Chat** drawer and use the **Scenario** control. It offers the same choices. Picking a new scenario rewrites the chat's scene, rebuilds each character's standing instructions, and posts a message from the Host in the chat saying the scene changed.

When the scenario came from a file, the control shows where, for example **From: Project › Scenario**. If you edit that file afterwards, **Reload from source** pulls in the new text and keeps your own notes beneath it. See Chats Overview.

## If the Folder Goes Missing

If the `Scenarios/` folder or the whole project store is deleted, Quilltap recreates it empty at the next server start or the next time you open the project. Deleted scenario files do not come back.

## Troubleshooting

### My scenario is not in the picker

- It may be archived. Tick **Show archived** in the card or next to the picker.
- Check that the file is in the project's `Scenarios/` folder and ends in `.md`.
- Character Scenarios do not appear unless exactly one model-controlled character is chosen. Project Scenarios appear only for chats in the project.

### The picker opens on Custom... instead of my default

The default scenario needs `isDefault: true` in its frontmatter. A file that says `default: true` is ignored. Archived scenarios cannot be the default. A character's own default scenario also takes priority over the project's.

### Two scenarios are marked default

The card shows a warning. Choose one with the radio button. Quilltap rewrites the others.

### A message says the front matter cannot be read

The scenario's file starts with a `---` line, but the settings below it have a mistake, such as a missing closing `---` line or a value with a colon in it that is not in quotation marks. Saving, archiving, or choosing the scenario as the default is refused, so that the settings in the file are not lost. The message says what is wrong. Open the file in the project's document store, correct it, and try again.

### A message says somebody else was saving this scenario at the same time

The file changed twice while Quilltap was saving your change, for example from another window. Nothing of yours was saved. Try again.

### I edited a scenario, but an old chat did not change

The text is copied into a chat when the chat starts. Use **Reload from source** in the chat's **Scenario** control to pull in the new text.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/prospero/:id")`

## Related Pages

- [Projects Overview](projects.md) — The project page
- [Project Files](project-files.md) — The document store where scenario files live
- [Project Chats](project-chats.md) — Conversations in projects
- [Project Settings](project-settings.md) — Other project configuration
- [General Scenarios](general-scenarios.md) — Scenarios offered in every chat
- [The Scriptorium](mount-points.md) — Browsing and editing document stores directly
- [Scenario Builder](scenario-builder.md) — Having the Host research and draft a scene
- [Scenario Browser](scenario-browser.md) — Picking a scene from any shelf
- [Chats Overview](chats.md) — The Scenario control in the Chat Sidebar
