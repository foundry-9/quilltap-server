---
url: /salon/new
---

# Scenario Browser

> **[Open this page in Quilltap](/salon/new)**

The Scenario Browser lets you search and preview every scenario in Quilltap and pick one for a chat. The **Starting Scenario** list normally shows only the scenarios that belong to this chat's own setup: its project, its groups, the single character's own collection, and Quilltap General. A scene written for another project or character may be exactly what you want tonight, and the browser is how you reach it.

## Opening it

In the scenario list, choose **Browse all scenarios…**, just below **Custom...**. You will find the list on the New Chat form and in the **Scenario** control in the **Chat** drawer of an open chat's sidebar.

Choosing **Browse all scenarios…** does not select anything. It opens a window titled **Every scene on every shelf**. (A "shelf" is one owner's scenarios folder.)

## Finding a scene

- **Owners on the left.** Owners are grouped into **General**, **Projects**, **Groups**, and **Characters**, each with a count. An owner with no scenarios is shown in quieter text with a count of 0. Click it and the list says "Nothing filed here yet." Owners the chat already offers carry an **in this chat** tag. Click a group name to collapse or expand it.
- **One owner or all.** Click an owner to see only its scenarios. Click **Every shelf** to see all of them again.
- **Search.** Type in **Search every shelf…**. It matches scenario names, descriptions, the opening text of each scenario, and owner names, across every owner at once, whichever owner is selected. If nothing matches, the window says "Nothing on that shelf answers to the name."
- **Sorting.** Each owner's scenarios are sorted by title, then file name, ignoring a leading "The".
- **Show archived** includes archived scenarios, marked **archived**. A scenario that is its owner's default is marked **default**.
- **Preview.** Click a scenario, or move with the up and down arrow keys, and its text appears below the list.

To choose a scenario, press **Use this scenario**, press Enter, or double-click it. **Cancel** closes the window without choosing.

## What happens after you choose

A scenario from one of this chat's own shelves appears in the list under its usual heading, as if you had chosen it there. A scenario from anywhere else appears under **Elsewhere**, labeled "Owner › Name", for example "Blackwood › The Reading Room".

Either way, Quilltap reads the scenario text when the chat starts (or when you change the scene). Notes you add below the scenario are layered after it, as for any ready-made scenario.

The browser covers four kinds of owner: characters' vaults (the document store Quilltap keeps for each character), each project's own store, each group's own store, and Quilltap General. Scenarios in other document stores are not included.

## Where a scene came from

A chat remembers which file its scene came from. In an open chat, the **Scenario** control in the sidebar shows **From: Owner › Name** and watches the original file:

- **"— the shelf copy has been revised"** means the file was edited after the scene was picked. Press **Reload from source** to read the new version. Your notes stay beneath it, and the Host announces the change to the room. Until you press it, the chat keeps the scene it already has. Editing your notes and pressing **Change scenario** does not bring in the new version.
- **"— the shelf copy is gone"** means the file was deleted or renamed. The chat's scene is not affected. There is just nothing to reload.

Chats begun before this tracking existed, and scenes you typed by hand, show no such line.

## If something goes wrong

**The scenario I want is not there.**
It may be in another kind of document store, which the browser does not cover. It may also be archived (tick **Show archived**), or its owner may be an archived character, which the browser skips.

**An owner shows a count of 0.**
It has no scenarios yet. Add one on that owner's page.

**"The shelves could not be reached."**
The list could not be loaded. Close the window and open it again.

**I chose a scenario but the chat still shows the old text.**
In an open chat, choosing in the browser only selects it. Press **Change scenario** to apply it. On the New Chat form the choice is used when the chat starts.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/new")`

## Related Pages

- [General Scenarios](general-scenarios.md) — the shared collection in Quilltap General
- [Project Scenarios](project-scenarios.md) — a project's own scenarios
- [Groups](groups.md) — group scenarios
- [Chats](chats.md) — starting a chat and changing its scene later
- [Scenario Builder](scenario-builder.md) — having the Host write a scene
