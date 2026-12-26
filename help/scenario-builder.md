---
url: /salon/new
---

# Scenario Builder

> **[Open this page in Quilltap](/salon/new)**

The Scenario Builder writes an opening scene for you. You tell the Host (Quilltap's stage manager) where and when the story begins, for example "the Gare du Nord, a March morning in 1926". The Host researches the place, then writes a scene covering the light, the weather, the sounds, and what is happening. You can edit the scene, ask for changes, use it in a chat, and save it as a reusable scenario.

The Host does the research with a model of your choice. It makes several calls to that model, and may make web searches, so a run uses tokens (the units a model reads and is billed in) on whatever provider you pick.

## Where to find it

The button **Ask the Host to set the scene** appears in five places:

- **The New Chat form**, beside the **Starting Scenario (Optional)** label. This is on the New Chat page and in the New Chat dialog in the workspace.
- **An open chat**, in the chat sidebar's **Chat** drawer, under the **Scenario** list.
- **The Scenarios page** (open **Conversations** and choose **Scenarios**), beside **+ New scenario**.
- **A project's page**, in its **Scenarios** card, beside **+ New scenario**.
- **A group's page**, in its **Scenarios** card, beside **+ New scenario**.

The first two set the scene for a particular chat. The last three are for stocking a shelf: there is no chat, so the scene can only be saved, not used.

## The dialog

The dialog is titled **The Host sets the scene**. Fill in:

- **Is the place real, or of your own world?** Choose **In-world** or **Real**. This decides where the Host looks (see below).
- **Location** is the place, such as "the Lantern Inn at Vey's Crossing" or "the bridge of the Aldebaran". Up to 500 characters. Required.
- **Time** is the moment, such as "an autumn evening, 1927", "now", or "the third day of the siege". Words like "now" and "tonight" are understood against the current date and hour. Up to 200 characters. Required.
- **Further details (optional)** is anything else: mood, weather, what just happened, how long the scene should be.
- **Model** is the connection profile used for the research. Your default profile is selected. Profiles that have tool use turned off are listed as "(no tools)" and cannot be chosen, because the Host cannot research without tools.

Press **Set the scene** to start. It stays greyed out until Location and Time are filled in and a usable model is selected.

In an open chat, the Host is also given the chat's current scene and its running summary, so a replacement scene can follow on from where the story is. The scene it writes still never names the characters.

## Where the Host looks

**In-world places** are researched only in your document stores, and only the ones this cast could see:

- the vaults of the characters in the chat (the document store Quilltap keeps for each character), including a character you play (some apps call this a persona),
- the stores of the groups those characters belong to,
- the chosen project's stores,
- Quilltap General.

Before it starts, the Host is handed the files in those stores that already mention the place. Then it searches further and reads what it finds. It never reads the web for an in-world place, and never reads memories or past conversations.

**Real places** are researched on the web (web search, and reading pages with the `curl` plugin where it is allowed) and in the same stores, in case you have already written about the place.

When you start from a shelf (the Scenarios page, a project, or a group), there is no cast yet. The Host reads the stores that belong to that shelf. From the General page that is Quilltap General alone. From a project it is the project's stores plus Quilltap General. From a group it is the group's own store, its linked stores, and Quilltap General. From a project or group the dialog assumes an in-world place unless you change it. From the General page it assumes a real one.

## If the web is out of reach

If you choose **Real** but the chosen model has no way to search the web, the dialog warns you before you start. The Host will still go: it uses what it knows and your stores, and keeps the scene general where it is unsure. To enable web research:

1. Install and set up a search provider plugin. See [Plugins](plugins.md).
2. Tick **Allow web search tool** on the connection profile you will use. See [Connection Profiles](connection-profiles.md).

Or, if the provider has its own web search, tick **Use provider native web search** on the profile instead. That needs no search plugin: the provider does the searching and may charge for each search.

## What the scene contains

The scene never names, counts, or describes the people present, and contains no `{{char}}` or `{{user}}` placeholders. It is written in the present tense: the place, the time, the weather, the sounds, and what is happening. Even if a character's vault describes the character in detail, the Host uses it only for the world.

This is deliberate. A scene that says nothing about who is in the room can be saved and used with any cast.

The Host aims for about 1,000 tokens or fewer. A paragraph or two is usual. You can ask for more or less under **Further details**.

## Watching it work

While the Host is working, the dialog lists each lookup, such as "Consulting the wider world about…", "Leafing through the stores for…", or "Opening…". Each line gets a tick or a cross when the result comes back. Models that show their reasoning display it below.

Press **Stop** to call the Host back. You return to your four inputs as you left them, or to your draft untouched if it was a revision. No further lookups are made. The dialog stays open during a run, so **Stop** is the way to end one.

## Reviewing and revising

When the Host finishes, the scene appears in an editor. You can change it by hand.

To ask for changes, type an instruction in the **Revise** box, for example "make it raining, and two hours later", and press **Revise**. The Host goes round again using your current draft and returns the whole scene revised. If a revision fails, your draft is left as it was.

If a notice says the draft may be missing its ending, the connection to the provider probably closed before the scene was finished. The draft is kept as it arrived. Read it through, and if it breaks off, finish it by hand or use **Revise**. To start afresh instead, close the dialog, open it again and enter the location and time again.

When this happens to a revision, the scene you had before is kept too, with any changes you made to it. Click **Show the previous draft** above the editor to go back to it, and **Show the revision** to return. If several revisions in a row end this way, all the earlier drafts are kept, and **Show the previous draft** goes back one at a time. The kept drafts are dropped when a revision arrives complete. The one you can see is the one that is used, saved or revised. See [Connection Profiles](connection-profiles.md).

If you close the dialog with the Escape key while a scene is not saved, Quilltap asks first. This includes a kept draft that is not on screen. **Cancel** (or **Close**) and **Use this scene** close the dialog without asking.

## Using and saving the scene

- **Use this scene** (offered on the New Chat form and in an open chat) puts the text into the custom scenario box and closes the dialog. On the New Chat form it replaces any scenario you picked, and **Start Chat** sends it as if you had typed it. In an open chat the text appears in the **Custom...** box, and you press **Change scenario** to apply it. The Host then announces the new scene to the room.
- **Save as scenario…** files the scene for later. In the window titled **File this scene as a scenario**, enter a **Name**, an optional **Description**, and choose **Where it lives**:
  - **Quilltap General** (every chat),
  - **Project: …**, when a project applies,
  - **Group: …**, for a group one of the cast belongs to,
  - **…'s scenarios**, for one character's own collection (a character's scenario keeps only a title and body, so the description is disabled for it).

Press **Save**. A name that is already taken is refused, and you can choose another. After saving, the scenario list switches to the new scenario wherever it can be offered. Saving does not close the dialog, so you can still use the scene afterward.

## Starting from a shelf

When you open the Host from the Scenarios page, or a project's or group's **Scenarios** card, the dialog has no **Use this scene**. **Save as scenario…** is the main button, and **Close** replaces **Cancel**. The save window offers every home a scenario can have: Quilltap General, every project, every group, and every character (archived characters are not offered). The shelf you started from is chosen for you. After each save the shelf refreshes and the dialog stays open, so you can revise the scene and file a variation elsewhere.

## If something goes wrong

**Set the scene is greyed out.**
Fill in both **Location** and **Time**, and choose a model that is not marked "(no tools)".

**The Host found nothing about my in-world place.**
In-world research reads only your document stores. Write a short note about the place in a vault, group store, project store, or Quilltap General, then run it again. The Host keeps the scene general where the stores say nothing.

**The scene is too long, too short, or the wrong mood.**
Add a line under **Further details**, or use **Revise**.

**The scene mentions people.**
It should not. Edit the text, or ask for a revision.

**The run costs more than I expected.**
Each run makes several model calls, more for real places. Use a smaller model, or **Stop** a run that is wandering.

**Where can I see what it did?**
Each run is recorded in the LLM logs under **Scenario Builder**. See [LLM Logs](system-llm-logs.md). No chat is created and no messages are written by a run.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/new")`

## Related Pages

- [General Scenarios](general-scenarios.md) — the shared collection of scenarios
- [Project Scenarios](project-scenarios.md) — scenarios kept with a project
- [Scenario Browser](scenario-browser.md) — choosing a scene from any shelf
- [Groups](groups.md) — groups, and the stores and scenarios they keep
- [Chats](chats.md) — starting a chat and changing its scene
- [Connection Profiles](connection-profiles.md) — the model the Host uses, and web search
- [Plugins](plugins.md) — search provider plugins
