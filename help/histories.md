---
url: /settings?section=running-history
---

# Running Histories

> **[Open this page in Quilltap](/settings?section=running-history)**

A running history is a record of what happens across many conversations. A project or a group of characters can keep one. Once a day, Quilltap reads what is new in the chats that history covers, asks a model what in them matters by a note you write, and files the answer as a dated entry. The characters in that project or group then know about it, even in chats they were not part of.

Use a history when several chats tell one story: a campaign played over many sessions, a group of characters who meet in different rooms, a world where events in one conversation should be known in the next. For closing a single scene by hand, with control over who learns what, see [Closing a Scene](scene-closing.md).

## Starting a History

1. Open the project's page in Prospero (Quilltap's projects area), or the group's page under Aurora (Quilltap's characters area).
2. Find the **History** card and expand it.
3. Click **Keep a history**.

Quilltap creates a folder named `Knowledge/History` in the project's or group's document store (its folder of files in the Scriptorium, Quilltap's document system). Two files go in it:

- `instructions.md` is the **rubric**: a plain-language note on what counts as significant for this history. It starts with a short default. Rewrite it in your own words.
- `standing.md` holds the **standing facts**: what is true now in this story. It starts empty.

The history starts reading from the moment you start it, so an old project is not summarized all at once on the first night. To read older conversations too, see the next section.

## The Daily Sweep

Once a day, Quilltap's maintenance pass looks at each history whose **Sweep daily** box is ticked. For each chat the history covers, it reads the messages that are new since the last sweep and asks a model what the rubric calls significant. Everything it finds from one run becomes one entry: a file named by the date, such as `2026-12-14.md`, listing each item with a bold lead and a few sentences.

- **Which chats a project's history reads.** Every chat in the project.
- **Which chats a group's history reads.** Every chat in which at least one member of the group takes part, including a character you play yourself. Under **Read chats from**, tick projects to read only the chats in those projects.
- **What is never read.** Help chats and the Console. Whispers are never read either: an entry is shared with everyone in the project or group, so it only records what the whole room heard.
- **Chats in progress.** A chat whose last message is less than two hours old is left for the next day, so a scene is not recorded in halves.
- **Sweep now.** Click **Sweep now** to run a sweep at once. It also reads chats that are still active.
- **Reading older conversations.** Pick a date under **Sweep from** and click **Sweep from this date**. The next sweep reads everything from that date on.

Each sweep calls a model once for each part of each chat it reads (about 60 lines at a time), so a history over busy chats can cost money if your model is a paid service. The model is set in **Running Histories** settings (below). When a sweep files an entry, the Librarian (Quilltap's document assistant) posts one line in each chat the entry drew from, saying how many items came from it.

## Reviewing What Was Filed

Entries reach the characters as soon as they are filed. You review them afterwards. The **History** card lists entries you have not reviewed yet:

- **Open** opens the entry in the document editor. Edit it like any document.
- **Mark reviewed** takes it off the list.
- **Delete** deletes the entry's file. Characters no longer see it, and it leaves the Recent History list.
- If you deleted or moved an entry yourself in the Scriptorium, the card says the document is gone; click **Clear**. A cleared entry also leaves the Recent History list.

Entries are ordinary documents. You can edit, rename or delete them at any time.

## Standing Facts and World Changes

Some events leave something true in the world, whether or not a character knows how it came about: a building burned down, a title passed to someone, a law changed. The sweep marks these as world changes and proposes adding the plain fact to the standing facts.

Unlike entries, standing facts are reviewed before anything is written, because every character in scope carries them in every reply. When the sweep finds a world change, the **History** card shows **A proposed change to the standing facts**: the lines added and removed, and the whole proposed file, which you can edit. Click **Accept** to write it, or **Discard** to leave the file as it is. If the file was edited since the proposal was made, Quilltap proposes again from the new text.

You can also edit `standing.md` by hand in the Scriptorium.

## What Characters Are Given

- **Standing facts** are part of every reply for every character in scope, for the whole chat.
- **Recent History.** At the start of a chat, each character is shown the newest entries from the histories they share, by their lead lines. Each line is dated by the day the entry is about, which is the date in its file name, not the day it was filed.
- **Older entries** are recalled when they are relevant, like any file in a `Knowledge` folder.

A project's history is seen only in that project's chats. A group's history follows its members into any chat. Quilltap General can also keep a history, which everyone sees; it is filled only by closing scenes, never by a sweep.

## Running Histories Settings

Open the Settings page and find the **Running Histories** card in the Context & Memory group.

- **Drafting profile.** The model that reads conversations for each history, drafts a closed scene's items, and proposes standing facts. The default, **Each chat's own profile**, uses the model the chat's characters run on, or your default connection profile if none of theirs still exists.
- **Keep each history's standing facts under.** A soft limit on the length of each history's standing facts, in words. The default is 1,000. Proposals are asked to stay under it, and the **History** card warns when a file is over it.
- **Show up to … recent entries.** How many entries the Recent History list carries at the start of a chat. The default is 5. Entries filed together count as one. Set it to 0 to turn the list off.

## If Something Goes Wrong

- **Nothing was filed.** Most days hold nothing the rubric calls significant, and an empty answer is normal. Check that **Sweep daily** is ticked, that the chats are not newer than two hours, and that the rubric says what you want recorded. **Sweep now** runs a sweep at once.
- **The card says the store cannot take a write.** The project's or group's document store is frozen or is being converted. Unfreeze it in the Scriptorium, or wait for the conversion to finish.
- **Quilltap says the Running Histories settings are damaged.** Quilltap cannot tell which model you chose, so it drafts nothing: **Sweep now** and the draft for closing a scene are refused, and the daily sweep files nothing. What it has not read stays unread until a later sweep. Open the **Running Histories** card, which shows what could be kept of the settings. Enter one of its numbers again, even the one shown, to save them, and check the **Drafting profile**. Until then, characters are given their standing facts as usual, but no Recent History list, and the word limit shown on a **History** card is the default.
- **The rubric or the standing facts cannot be read.** If either file is there but Quilltap cannot read it, for example because the store's folder is on a drive that is not connected, a sweep files nothing, and the reason is in Quilltap's log. The messages stay unread, and the next sweep that can read the file covers them. New standing facts are not proposed from a file that cannot be read, and characters go without the standing facts of that history until it can be read again. If the file was deleted, the sweep runs without it.
- **An entry recorded something wrong.** Open it and correct it, or delete it.
- **The standing facts grew too long.** Edit `standing.md` in the Scriptorium and shorten it.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=running-history")`

## Related Pages

- [Closing a Scene](scene-closing.md) — file one stretch of a chat by hand, with control over who learns what
- [Projects Overview](projects.md) — what a project holds
- [Groups](groups.md) — sets of characters with shared instructions
- [Memories With Dates and Places](episodic-memory.md) — how characters remember what happened
