---
url: /salon/:id
---

# Chat Sidebar

> **[Open this page in Quilltap](/salon)**

The Chat Sidebar is the panel on the right side of every conversation in the Salon (Quilltap's chat screen). It shows who is in the chat and lets you control them: which model each character uses, how often each one speaks, who goes next, and who is present. It also holds the settings that belong to this one chat, such as the roleplay template, the image profile, and the tools.

The sidebar is organized into drawers. Only one drawer is open at a time, and opening another closes the first.

| Drawer | What it holds |
|---|---|
| **Participants** | The cast, the turn controls, and **Add Character**. Open by default. |
| **Concepts Named** | Appears only after the chat mentions a character who is not in it, or an Atlas entry. |
| **Chat** | Per-chat settings: Concierge posture, agent mode, roleplay template, scenario, clock, project, images, tools. |
| **Visibility** | Whispers, shared vaults, turn skipping, and a few per-chat overrides. |
| **Organize** | Rename, state, export, merge, continue elsewhere, gallery. |
| **Edit Content** | Search and replace, re-attribute messages, and manage this chat's memories. |

This page covers the sidebar as a whole and the Participants drawer in detail. For how the turn order works, see [Turn Manager](chat-turn-manager.md). For setting up a group scene, see [Multi-Character Chats](chat-multi-character.md).

## Opening, Closing and Resizing the Sidebar

The sidebar exists in every chat, including chats with one character. A new browser starts with it collapsed into a narrow strip.

1. To open it, click the left-pointing arrow at the top of the strip (**Expand chat sidebar**), or click any avatar in the strip.
2. To close it, click the right-pointing arrow in the sidebar header (**Collapse chat sidebar**).

Quilltap remembers whether you left it open or closed, per browser.

The collapsed strip shows one small avatar per participant, sorted by turn order. The avatar of whoever is speaking has a glowing border, a number badge shows each character's place in the order, and a small icon marks anyone who is silent or absent. A pause button at the top of the strip reads **Pause auto-responses** or **Resume auto-responses**, depending on state.

### Resizing

1. Move the pointer to the inner edge of the open sidebar, where it meets the conversation. A small grip of three dots appears.
2. Drag toward the conversation to widen the sidebar, or away from it to narrow it.

The width runs from 240 to 560 pixels. On a screen wide enough for the sidebar to sit beside the conversation, Quilltap leaves at least 360 pixels for the conversation. To resize with the keyboard, Tab to the grip and press the left arrow to widen, the right arrow to narrow, **Home** for the narrowest, or **End** for the widest. The width is saved in your browser.

### In a narrow pane on a wide screen

When the chat's pane is narrower than 640 pixels but the browser window is wider than that (for example, a narrow pane in a split tabbed workspace), the sidebar stays a strip and opens on top of the conversation when you expand it. Clicking elsewhere on the page, or pressing **Escape**, folds it back. Clicking inside a dialog that the sidebar opened does not fold it.

### On a phone or other narrow screen

When the browser window itself is narrower than 640 pixels, as on most phones, there is no strip at all. Instead, a **Participants** button (an icon of two people) appears in the toolbar at the top right of the chat.

1. Tap **Participants**. The sidebar opens over the whole chat, below the toolbar.
2. To close it, tap **Participants** again, tap the right-pointing arrow in the sidebar header, tap outside the sidebar, or press **Escape**.

The sidebar on a narrow screen always uses the full width, so it cannot be resized. It does not remember being open: it starts closed each time, and it closes if you widen the window past 640 pixels.

### Which drawer is open

Which drawer is open is not saved. After you reload the page, the sidebar opens on **Participants** again.

## The Participants Drawer

The drawer header shows how many AI-controlled characters are active ("3 characters"). The count does not include a seat you type for yourself.

At the top of the drawer you see:

- **A turn status line.** It reads "Your turn to speak", "All characters have spoken - your turn", "Generating response...", "Waiting for next turn...", or "No characters available".
- **A queue count**, such as "2 in queue", when you have queued characters.
- **The turn mode control**, described in the next section.
- **A card for each participant**, sorted by their place in the turn order.
- **Add Character** at the bottom.

When the server reports why it picked the next speaker, a small **Turn Debug Info** disclosure appears at the bottom of the sidebar. You can ignore it unless you are investigating a turn-order question.

## Turn Mode: Normal, Manual, Turns, Storyteller

A four-position control in the Participants drawer sets how the conversation advances. (The collapsed strip has only a single pause button, which switches between Normal and Manual.)

- **Normal.** The characters answer in turn order and keep going among themselves until it is your turn.
- **Manual.** Nothing happens by itself. Your messages are saved, but no character replies. Use **Nudge** on a card to let one character take exactly one turn; the room then goes quiet again. This is the same as pausing.
- **Turns.** One round at a time. Each character present speaks once (or passes), and then the room waits for you. While the room is waiting, a **Next Round** button appears below the control; press it to run another round without posting.
- **Storyteller.** Each of your posts asks every character, privately, whether they want to answer and what they plan to do. You then choose who goes ahead. See [Storyteller Mode](storyteller-mode.md).

Choosing Manual keeps whichever mode you were in. A storyteller chat set to Manual saves your posts without asking for bids, and choosing **Storyteller** again resumes the bidding.

In Storyteller mode, an **Invite by talkativeness** checkbox appears under the control. Off (the default), every character is asked every round. On, each character is asked with a probability based on their talkativeness: about one in three at the lowest slider setting (10%), rising to every round at 100%. A character who is left out shows as "kept quiet" with an **Ask anyway** button.

Quilltap also pauses a chat for you in these cases:

- A turn fails outright.
- A chat with no character you play (some apps call this a persona) reaches a turn limit (see [Multi-Character Chats](chat-multi-character.md)).
- The Courier is waiting for you to paste in a reply by hand (see [The Courier](the-courier.md)).

In every case, the control shows **Manual**. Choose another position, or press **Resume** on the collapsed strip, to continue.

## Participant Cards

Each card has three parts, top to bottom: an identity area (portrait, name and a row of tool buttons), the settings (dropdowns and a slider, as wide as the card), and the buttons that act on the seat.

### Identity

The character's avatar and name, plus an optional title. A row of tool buttons sits under the name, beside the avatar, when they apply: a camera (**Regenerate avatar for** the character), a wardrobe icon (opens the character's wardrobe), an inventory icon (opens their inventory), and a mask (**A change of face for** the character, which opens the disguise dialog). A badge beside the name says what is driving the character:

- **AI**, with a badge for the provider and model, for a character driven by a model.
- **You** for your own seat. **Speaking as** appears on a character you are impersonating when that is the voice currently selected in the composer.
- **Silent**, **Absent** or **Archived** when those apply. An archived character cannot speak until you restore them from their character page.

When a character is wearing a disguise, the card shows the disguise's name and portrait (or a mask icon if it has no portrait yet), a small mask badge on the portrait, and a second line reading "the character's name, in disguise". See "Disguising a Character" below.

A glowing border and a dot mark the card whose turn it is, and the number badge shows the order. Badge colors are explained in [Turn Manager](chat-turn-manager.md).

### Model, prompt and subprompts

**Connection profile dropdown.** Shows which model drives this character and lets you change it immediately. A connection profile is a saved choice of provider, model and settings (see [Connection Profiles](connection-profiles.md)). The list offers **User (you type)** and each of your profiles, shown as "profile name — model". The dropdown appears on every card, including your own, so you can hand any seat to a model or take it back. When you reassign a character to a different profile, a system message from Prospero (the part of Quilltap that handles tools and projects) records the change in the chat.

**System prompt dropdown.** Appears for AI characters that have more than one named system prompt on their character page. Choose **Use default prompt** or one of the named prompts. The next turn uses your choice. A system prompt is the standing instructions a model receives about who it is playing. For a character who answers through [The Courier](the-courier.md), click **Use full context** on that turn to send it.

**Rebuild button (circular arrow).** You no longer need it. Edits you make on a character's page, such as to the personality, manifesto or prompts, apply in every chat from that character's next reply. Edits to the name or description of a character you play reach the other characters' prompts in the same way. For a character who answers through [The Courier](the-courier.md), click **Use full context** on their next turn to send the new text. Pressing the button does no harm and changes nothing in the reply.

**Subprompts dropdown.** Shows a summary such as "2 of 5 in play". Open it and tick the [subprompts](character-subprompts.md) (short, optional instructions stored with the character) that should apply in this chat. The change takes effect at once. **New subprompt...** at the bottom opens the editor and turns the new subprompt on for this chat. Each chat keeps its own selection. A character with none shows "None on file".

### Talkativeness

The slider runs from 10% to 100% in steps of 10%. A higher value makes the character more likely to land early in each round. The slider changes the value for this chat only; the character's own setting does not change. It saves a moment after you stop moving it. Your own seat has no slider. In Storyteller mode it also affects how eager a character is to bid.

### Buttons

- **Nudge** makes a character speak now. Nudge works even if they already spoke this round.
- **Queue** adds the character to a speaking list. While someone else is speaking, the button reads **Queue** instead of **Nudge**, because Quilltap does not interrupt a reply in progress. Queued characters show their position, and the button becomes **Dequeue**.
- On every seat you play, the buttons are **Queue** and **Skip**. That covers each of your own characters, if you have several in the chat, and any character you are impersonating. **Skip** passes that character's turn to the next one. It is greyed out when it is not their turn, and when everyone else has already passed (see [Turn Skipping](turn-skipping.md)).

These take the first line. The second line holds, left to right:

- The **status dropdown** sets **Active**, **Silent** or **Absent** (see below).
- The **speech bubble icon** (**Whisper to** the character) opens a private message dialog. It appears only when three or more participants are active.
- The **person icon** has the tooltip "Speak as" the character. It starts impersonating them. While you are impersonating, the tooltip reads "Stop speaking as" the character. Your own characters do not have it.
- The **X** button removes the character (see below). Your own characters do not have it.

## Participation Status: Active, Silent, Absent, Removed

The status dropdown on each card has three choices.

- **Active.** The character takes part normally.
- **Silent.** The character still gets turns, but their instructions tell them to observe without speaking aloud. They may show thoughts, reactions and actions. Their messages appear with a dotted border and muted colors.
- **Absent.** The character is away from the scene. Turns skip them, and their picture is dimmed. Being absent does not hide the conversation from them: when you set them back to **Active**, they can read what was said while they were away, except whispers meant for others.

Removing a character is a separate action (the X button). A removed character leaves the chat. They cannot be whispered to, and they know nothing of events after they left. Their earlier messages stay visible, and you can add them back later. See **Bringing a character back** below.

When any character's status changes, the other AI characters are told in their next turn. The Host (the part of Quilltap that narrates room events) also posts a chip in the chat.

## Adding a Character

1. Open the Participants drawer and click **Add Character**.
2. In the **Add Character to Chat** dialog, search with **Search characters...** and click a character. Characters already in the chat are not listed, and neither are archived characters. NPCs are listed under their own divider.
3. Under **Controlled By**, choose **User (you will type for this character)** or one of your connection profiles. The dialog picks the character's default profile for you.
4. Optionally tick **Include chat history in context**. It is off by default. When it is off, the new character sees only messages from when they joined, and is not given the chat's running summary if it covers anything said before that. Quilltap applies the same limit when it writes that character's memories of the chat: they form none of what was said before they joined. When it is on, they also see everything said before.
5. Optionally fill in **How did they join?**. The Host whispers this note privately to the new character alone, and nobody else sees it. For a character who has not been in the chat before, the note is used only when **Include chat history in context** is off.
6. Choose a starting outfit. See [Multi-Character Chats](chat-multi-character.md) for the five outfit choices.
7. If the character can reach any disguises, an **Arrives as** row appears under the outfit. Leave it on **As themself**, or choose a disguise for them to arrive in. See [Disguises](disguises.md).
8. Click **Add Character**.

The dialog closes, and the Green Room, a panel above the chat, narrates the arrival: the wardrobe choice, what the character packed, the Host's welcome, and a note from Aurora (the characters system) about what they are wearing. If the chat generates avatars, the character's portrait is updated to match the outfit.

The same starting point applies when you bring back a removed character (they keep what they were wearing unless you choose otherwise) and when you use **Merge In...** (merged characters arrive dressed as they were in the other conversation).

### Bringing a character back

A character you removed is listed in the **Add Character to Chat** dialog again. Add them the same way as anyone else. If you have archived the character since, restore them first from their character page. Your choices apply to the return:

- With **Include chat history in context** off, the character reads the chat from the moment they came back. They do not see what was said while they were away, or during their earlier stay. What they remember from before stays in their memory, unless you later rebuild this chat's memories (see **What a character without the history can find out later** below). They are also not given the chat's running summary if it covers anything said before they came back.
- With it on, they see everything said in the chat.
- The **How did they join?** note is whispered to them either way.

### What a character without the history can find out later

The limit also applies in these places outside the character's own replies:

- The `read_conversation` and `search` tools show them this chat only from when they joined or came back. An [established fact](deus-ex-machina.md) is the exception, because every character knows it.
- When they run a [custom tool](custom-tools.md) that researches its answer, the researcher reads this chat only from the same point.
- The chat's running summary is not saved in the `Conversation Summaries` folder of their vault (the character's private store of files) if it covers anything said before they joined. A copy saved earlier is removed when the character is added back without the history, or when the summary is next updated.
- When they start a new chat, their reminder of recent conversations gives this chat's title and ID without a summary.
- New memories that Quilltap writes for them from this chat cover only what was said from that point, plus established facts. This includes the memories written when a long stretch of the chat is summarized.

The character's existing memories are not changed. In version 5.0.1 or earlier, a character could be given memories of events from before they joined. Those memories stay until you delete them, or until you use **Re-extract Memories** on this chat, which writes the chat's memories again under the current rules and calls a model for every turn.

Rebuilding has a side effect for a character who left and was added back without the history. **Re-extract Memories** first deletes the memories extracted from this chat, including those from their earlier stay. (The **What it leaves alone** section of [Regenerate the Commonplace Book](memory-regenerate.md) lists what is kept.) It then writes again only part of what they remembered from that stay:

- Memories that come from single turns are written again.
- Memories that come from longer stretches are not. These are the dated accounts of events, called episodes, and the notes about other characters that are gathered when the chat is summarized.

A **Regenerate Memories** run that includes this chat does the same.

To give them the summary, they need **Include chat history in context** on.

A copy saved by version 5.0.1 or earlier stays in the vault until the chat is next summarized. To remove it now, use [Regenerate Conversation Summaries](conversation-summary-regenerate.md).

### History access after Continue Elsewhere

If you move the chat with **Continue Elsewhere**, a character without the history keeps that limit in the new chat. They see the copied messages only from when they joined, and not the copied summary if it covers anything said before that. When the copied history starts at a summary they may not see, messages from before that summary are not copied, even ones they heard. Their memories of them stay.

A character with **Include chat history in context** on sees everything that was copied. So does a character who was not in the old chat, or who had been removed from it, when you add them in the New Chat dialog.

### Creating a one-off NPC

Click **Create New NPC** in the character grid. Fill in:

- **Name** (required) and **Description** (required). The description also serves as the character's personality.
- **Connection Profile** (required).
- Optionally a **Physical Description**, a **Scenario**, a **System Prompt** and an **Avatar**.

When you confirm, the new NPC is selected in the picker, so you can choose outfit and history settings and then click **Add Character**. 

### Summoning a character from lore

Click **Summon from Lore** to create a character from your own worldbuilding notes. Upload files or paste text, choose a connection profile for the job, and review the result. A model reads your notes to write the character, so this costs a model call. On the review page, **Export as .qtap** saves the character to a file without importing it. If one summoning produces exactly one character, that character is added to your library and selected in the picker. If it produces several or none, Quilltap tells you and leaves the picker alone; use Aurora (the characters section) to sort the results out.

## Disguising a Character

You can make a seated character appear to the others as someone else: another name, look and portrait. Click the mask button under their name to open **A Change of Face**. There you pick a disguise, choose how the room hears of it (**Slip out, stroll in**, **Before their very eyes** or **Not a word**), tick who is in on it, and click **Put It On**. The same dialog has **Change**, **Take It Off**, **Refresh from the File** and **Let Them In**. Changes are refused while an autonomous room is running. Your own character can wear a disguise too. See [Disguises](disguises.md) for the whole feature.

## Removing a Character

1. Click the **X** on the character's card.
2. Click **Remove from chat** in the confirmation.

You cannot remove a character while they are generating a reply, and the X is hidden when only one AI-controlled character is left. A chat needs at least one.

## Impersonating a Character

Impersonating means you type a character's lines yourself. Click the person icon (tooltip "Speak as") on a card. The card shows **Speaking as** or **You**, and the composer shows the character's portrait. When it is their turn, the chat waits for you.

- If you impersonate more than one character, a speaker selector above the composer lets you choose which voice your next message uses. When the turn rotation reaches one of your characters, the selector switches to that character on its own, unless you picked a different voice for the current turn.
- A character you impersonate is never written by the model. Its card's button reads **Queue**, not **Nudge**, and a message you send as that character is not followed by a model-written line for it.
- If you impersonate every character in the chat, nobody is left to answer. Your messages are saved and no reply comes; a notice says so the first time. To get replies again, stop impersonating one of the characters or add another character.
- To stop, click the icon again (tooltip "Stop speaking as"). If the character has no connection profile of its own, the **Hand Off Character to AI** dialog asks you to choose one; click **Assign & Hand Off**. The character answers for themselves from then on.

An optional setting, **Impersonated lines in the character's own words**, can restate your typed line in the character's voice before it is posted, using that character's own model, so it costs a model call per line. It is off by default. To turn it on, open **Settings**, go to the **Composer & Display** group, and open the **Composer** card. See [In their own words](impersonation-voice.md).

## Staff Announcements in the Transcript

The Host, Prospero, the Lantern, Aurora, the Librarian, the Concierge, the Commonplace Book and Ariel post short notices in the chat. Notices appear as small folded chips, packed several to a row. Click a chip to unfold it, and click again to fold it. A colored dot shows how significant the notice is.

- **Red dot**: structural changes such as a character joining, leaving or changing status, files saved or deleted, and Concierge warnings.
- **Amber dot**: things like a new backdrop, an updated portrait or outfit, a terminal opened or closed, or a character's model being changed.
- **Hollow grey dot**: routine background notes.

Characters whose **System Transparency** is off do not see these notices, though you always do. See [System Transparency](character-system-transparency.md).

## The Other Drawers

### Concepts Named

This drawer appears once the chat has mentioned a character who is not in it, or an entry from [the Atlas](atlas.md) (named things that are not characters). Its header counts them, for example "1 character not here · 2 from the Atlas". It has two lists, **Characters not here** and **From the Atlas**, each in the order they were first mentioned. Each row shows a picture, the name, and the word the chat used if it differs ("as 'Grandma'"). Hover over a row to see its card. Click a row to scroll the chat to the message that first named it. A character who is actually in the chat wearing a disguise the others haven't seen through is "not here" to everyone else, so they can be listed too; for you, their row adds "present, disguised as" and the name they are going by (see [Disguises](disguises.md)). See [Host Introductions](salon-host-introductions.md).

### Chat

Per-chat settings. Each saves when you change it.

- **The Concierge**: **Moderated**, **Unmoderated** or **Locked**. This decides what happens when a model refuses a request (for example, by retrying on a different model). It is disabled if the Concierge is switched off in Settings. See [The Concierge](the-concierge.md).
- **Agent On / Agent Off**: turns on iterative tool use. See [Agent Mode](agent-mode.md).
- **Roleplay Template**: the prose style, or **No Template**. See [Templates in Chats](templates-in-chats.md).
- **Scenario**: the scene this chat runs on. Pick one, browse, write your own, or use **Ask the Host to set the scene**. See [Scenario Builder](scenario-builder.md).
- **The Story's Clock**: **Real time** or **Story time**. This decides whether the Commonplace Book (a character's long-term memory) dates memories by the calendar or by the story's own timeline. Use **Story time** for fictional settings.
- **Project**: assigns this chat to a project, or none.
- **Image Provider**: which image profile makes pictures for this chat. **None (image generation disabled)** turns it off.
- **Announce Generated Images**: **Inherit from project**, **Announce to characters** or **Keep silent**. This controls whether characters are told when the Lantern (the image system) makes a new image. See [The Lantern](lantern.md).
- **Auto-generate character avatars**: when ticked, a character gets a new portrait when their outfit changes. Ticking it also has a portrait made at once for each AI character who is in the chat now. Characters who are absent, or whom you have removed, are left out. If they have worn the outfit before, Quilltap reuses that portrait, whichever image provider painted it. See [The Wardrobe](wardrobe.md).
- **Tools...** opens the per-chat tool list. See [Tools](tools.md).
- **Run Tool...** lets you run a tool yourself. See [Run Tool](run-tool.md).
- **Regenerate Background**: appears only when story backgrounds are turned on. See [Story Backgrounds](story-backgrounds.md).

### Visibility

- **All Whispers**: shows or hides private messages between characters, and the Staff's private notes to characters (memory recalls, Carina's answers, and similar). Private rolls, your own Run Tool results, and their failure notices are always shown to you. This switch is not saved. It turns off again when you reload.
- **Shared Vaults**: when on, characters in this chat can read each other's vaults (a vault is the set of files that define a character) with the `doc_*` tools. Off by default. Reading only; no character can change another's files, whichever way the switch is set.
- **Turn Skipping**: appears only in group scenes (more than two characters, or at least two AI characters). On by default. When on, a character with nothing to add may pass. See [Turn Skipping](turn-skipping.md).
- **Aurora's Core Whisper**: **Offering** (**Inherit**, **Always**, **Never**) and **Cadence** (**Inherit** or every 3, 6, 9, 12, 15, 20, 25, 30, 40 or 50 turns). See [Core Whisper](core-whisper.md).
- **Thinking**: **Inherit**, **Show** or **Hide** the reasoning some models produce. Display only; it is never sent back to a model. See [Thinking Display](thinking-display.md).
- **Answer Confirmation**: **Inherit**, **On** or **Off**. See [Answer Confirmation](answer-confirmation.md).

### Organize

- **Edit Enclave**: autonomous rooms only. See [Autonomous Rooms](autonomous-rooms.md).
- **Copy ID**: copies the chat's ID, for use with the command line or in a bug report.
- **Rename**.
- **State...**: opens the chat state editor. See [Chat State](chat-state.md).
- **Continue Elsewhere**: starts a new chat from this one with a different scenario or project.
- **Merge In...**: brings another conversation's characters and summary into this one. Not available in autonomous rooms.
- **Rebuild Summary...**: discards the chat's running summary and writes a new one from the start of the conversation. A running summary is the short account of earlier messages that keeps long chats inside the model's context window (the amount of text it can read at once). Rebuilding calls a model, so on a paid provider it costs a little.
- **Export**: downloads the chat as a SillyTavern-style `.jsonl` file (one message per line), named after the chat's main character and the date. Other chat tools that read SillyTavern chats can open it. It is not a `.qtap` file.
- **Export Markdown**: downloads a readable Markdown transcript, named after the chat's title.
- **Gallery (n)**: every image in the conversation. See [The Chat Gallery](chat-gallery.md).

### Edit Content

- **Replace**: find and replace text across the conversation.
- **Bulk Replace**: re-attribute messages from one character to another.
- **Re-extract Memories**: clears the memories that were extracted from this chat and reads the whole conversation again. It uses the connection profile of the first character in the chat that a model plays and whose profile still exists. If none has one, it uses your default profile, and then the first profile you have. It reads the conversation turn by turn with a model, so a long chat on a paid provider can cost real money. Hand-written, archived and consolidated memories are not touched. If there is nothing to read, or you have no connection profile at all, Quilltap declines before changing anything.
- **Delete Memories (n)**: deletes the memories extracted from this chat. The count updates by itself as memories arrive, which happens a minute or two after the conversation. The button is greyed out at zero. It covers every character who has memories from this chat, including one who is not in it, such as a duplicate you imported. Hand-written, archived and consolidated memories are kept; delete those from the Commonplace Book itself.

## Common Questions and Problems

### The sidebar is not on screen.
It may be collapsed into the strip at the right edge. Click the arrow, or any avatar. In a narrow pane, expand it from the strip each time you need it. On a phone or other screen narrower than 640 pixels there is no strip: tap the **Participants** button in the toolbar at the top right.

### A character's talkativeness slider changes nothing.
Talkativeness only affects who lands early in each round. With one AI character, queued characters, or equal values, you may see no difference. The order is set at the start of each round, so a change takes effect from the next round. See [Turn Manager](chat-turn-manager.md).

### Nudge does nothing, or the button says Queue.
Someone is already speaking, or the character is one you play or are impersonating (the model does not write for those). Wait for the reply to finish, or use **Queue** to line the character up. A character who is silent still gets turns, but an absent one does not, so set an absent character back to **Active** first.

### I sent a message and nobody answered.
Check the **Turn mode**: **Manual** saves your messages without a reply. Otherwise, you may be playing or impersonating every character in the chat, which leaves no AI character to answer. Stop impersonating one (the person icon on its card), or add another character.

### I cannot remove a character.
The character is still generating, or they are the only AI-controlled character left. Wait for the reply, or add another character first.

### My edits to a character do not show up in the chat.
An edit applies from the character's next reply. Replies already in the chat do not change. If the character answers through [The Courier](the-courier.md), click **Use full context** on their next turn, because the shorter bundle leaves the system prompt out. Otherwise, if the next reply still follows the old text, check that the page saved your edit, and that the card's **System prompt** dropdown names the prompt you changed.

### I changed a character's connection profile and the style changed.
That is expected. Different models write differently. Change back from the same dropdown.

### The whisper icon is missing.
It appears only when three or more participants are active.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Chats Overview](chats.md) — The basics of chatting
- [Multi-Character Chats](chat-multi-character.md) — Setting up and running group scenes
- [Turn Manager](chat-turn-manager.md) — How the next speaker is chosen
- [Message Actions](chat-message-actions.md) — Working with individual messages
- [Characters](characters.md) — Creating the characters you chat with
- [Disguises](disguises.md) — Letting a character appear as someone else
