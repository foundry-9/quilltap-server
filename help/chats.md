---
url: /salon
---

# Chats Overview

> **[Open this page in Quilltap](/salon)**

A chat is a conversation between you and one or more AI characters. A character is a personality you create or import (see [Characters](characters.md)), and each one is backed by an AI model (an LLM, or large language model) that writes its replies. You use chats for roleplay, fiction and worldbuilding, for brainstorming and questions, and for working on projects with documents. Quilltap calls its chat screen the Salon.

Each chat keeps its own history, scene and settings. You can leave a chat and come back to it later, and characters can remember what happened through their Commonplace Book (a character's long-term memory).

This page covers starting and managing chats and the main parts of the chat screen. Other pages go deeper into the Chat Sidebar, message actions, tools and group chats, and are linked at the bottom.

## What you need before you start

To chat you need at least one character and at least one connection profile. A connection profile tells Quilltap which AI provider and model to use, and holds the API key (a secret password that lets Quilltap use that provider's service). If you have no connection profile, the New Chat dialog shows a warning with an **Add an AI provider** link. See [Connection Profiles](connection-profiles.md).

## Types of chat

- **One character.** You talk to one character. This is the simplest kind and works well for questions, focused roleplay and one-on-one scenes.
- **Several characters.** Two or more characters can take part, and a turn manager decides who speaks next. You can also speak as one of the characters yourself. See [Multi-Character Chats](chat-multi-character.md) and [Turn Manager](chat-turn-manager.md).
- **Project chats.** A chat can belong to a project, which gives it the project's files and instructions. See [Projects](projects.md).
- **Autonomous rooms.** A room where characters talk to each other with no human taking part. See [Autonomous Rooms](autonomous-rooms.md).

## Starting a chat

There are three ways to open the New Chat dialog.

1. **From the menu.** Open **Conversations** and choose **New Chat…**.
2. **From the chat list.** Open **Conversations**, choose **Chats**, and press **New Chat**. The same page has **New Autonomous Room** and **Import SillyTavern Chat** buttons. The list updates by itself when a chat is created, deleted, renamed or moved to another project somewhere else, such as in a second window or by an import.
3. **From a character.** Open the character and press **Start Chat**. The character is already chosen for you.

In the dialog:

1. Choose the characters. The picker is hidden when you start from a character. Press **+ Add another character** to show it and add more.
2. Under **Your Part in the Proceedings**, below the character list, tick each character you will write yourself under **Chat as…**. Or choose **Autonomous room** to let the characters talk without you. See "Choosing who you play" below.
3. Choose a **Connection Profile** for each character the AI plays. It is required.
4. Optionally choose a project to file the chat under.
5. Press **More options** if you want to change anything else (see the next section).
6. Press **Start Chat**. If it is greyed out, the reason is shown beside it.

The dialog closes at once and the chat opens. Starting a chat is free, but the opening line and every reply after it are paid calls to your provider (see [Connection Profiles](connection-profiles.md)). If the character has a **First Message**, an opening line the character sends when a chat begins, Quilltap says it word for word, with `{{user}}` and `{{char}}` replaced by names. Otherwise the character writes an opening line.

## The New Chat dialog options

The dialog always shows the character picker with the **Your Part in the Proceedings** card, the **Connection Profile** and **File this chat under a project**. Everything else is folded under **More options**. Press it to open or close the fold. Quilltap remembers whether you left it open, in this browser, for the next time you start a chat.

The always-shown options are:

- **Connection Profile.** The AI provider and model the character uses. When the picker is showing, each character's profile is chosen beside the character instead.
- **Chatting as.** When the picker is hidden, this line names the characters you play. Press **Change** to open the picker and choose differently.
- **File this chat under a project.** Choose a project or **None (General)**. When you start from a project, the dialog shows the project instead of a list.

**More options** holds, in this order:

- **System Prompt.** For a single character with more than one system prompt, choose which one to use. **Use Default** keeps the character's default. A system prompt is the standing instructions a model is given about who it is and how to behave.
- **Subprompts.** Smaller instruction fragments for the character. See [Character Subprompts](character-subprompts.md).
- **Roleplay Template.** The formatting style for prose, dialogue and asides. It starts at the project's template, or your default from Settings, or **No Template**. The option that would have been chosen is marked **(default)**. This control appears only if you have roleplay templates. See [Roleplay Templates](roleplay-templates.md).
- **Image Generation Profile (Optional).** Which image provider this chat uses. If you leave it, the chat takes the project's image profile, then the leading character's, then the profile marked as the default in Settings. Choose none to start without image generation.
- **The Concierge.** How refused replies are handled. See "Moderation posture" below.
- **Starting Scenario (Optional).** The scene the chat begins in. See "Scenes" below.
- **Starting Outfit** and **Arrives as.** How each character is dressed when the chat begins, and, for each character who can reach a disguise, whether they start the chat as themself or wearing a disguise. See [Wardrobe](wardrobe.md) and [Disguises](disguises.md).
- **Auto-generate character avatars.** Makes new portraits when outfits change. This uses your image provider, which may cost money.
- **Date and time.** The timestamp settings. These control whether, how and in what time zone the current date and time is shown to the characters, and whether the chat runs on a fictional clock. See [Chat Settings](chat-settings.md). For an autonomous room this card is replaced by the **Autonomous Room** card. While **Autonomous room** is chosen, **More options** stays open, because the room's own settings are in it. Choose **Chat as…** again and the fold goes back to how you left it.

Options in the fold count whether you open it or not: the chat starts with whatever they hold. Some may already be filled in for you, for example a project's scenario or roleplay template, or a character's chat defaults. While **More options** is closed, a line under it names every folded option that holds something, for example "Set inside: Roleplay Template, Starting Scenario". Most options can be changed later in the Chat Sidebar.

If you have typed starting-scenario notes, or typed in a date-and-time field such as a custom format, a fictional start or a time zone, pressing **Escape** asks "Discard changes?" before the dialog closes. Click **Keep editing** to go back to the form. **Cancel** at the bottom of the dialog closes it without asking. A click outside the dialog never closes it.

## Choosing who you play

Every chat is one of two kinds. Either you play one or more of the characters in it, or it is an autonomous room, where the characters talk among themselves and you play nobody (see [Autonomous Rooms](autonomous-rooms.md)). You make this choice in the **Your Part in the Proceedings** card, under the character list in the New Chat dialog.

Under **Chat as…**, the card lists the characters you have selected, each with a checkbox. A ticked character is yours to write: no model answers for it, so it needs no connection profile, and in the **Selected Characters** list it says "You play this character." An unticked character is played by the AI. You can tick any character, and you can tick more than one. When you send a message, you choose which of your characters is speaking (see [Multi-Character Chats](chat-multi-character.md)).

When you untick a character, it goes back to the AI with its usual connection profile. If you switch to **Autonomous room** and back, the characters you had ticked are ticked again.

### Who is ticked for you

If you have not chosen yet, the dialog picks for you, in this order:

1. Any selected character with **You play this character** turned on is ticked. A character like this is also ticked when you add it to the cast, even if you already play someone else. (Some apps call such a character a persona. See [Character Management](character-management.md).)
2. If the cast is a single character with a default conversation partner, the partner is added and ticked.
3. If exactly one of your characters has **You play this character** turned on, that character is added and ticked.
4. Otherwise nothing is ticked, and the dialog waits for you to choose.

When you start from a character's **Start Chat** and the dialog found someone for you to play, the picker stays hidden and the **Chatting as** line names them. If it found nobody, the picker opens so you can choose. A character you remove from the cast is not added back.

### Why Start Chat is greyed out

The reason is shown beside the button. It is one of these:

- **Add an AI provider to start a chat.** You have no connection profiles yet. See [Connection Profiles](connection-profiles.md).
- **Choose the characters for this chat.** Nobody is selected.
- **Choose at least one character to chat as.** Under **Chat as…**, nobody is ticked. Tick a character, or choose **Autonomous room**.
- **Add at least one character for the AI to play.** Every character is ticked. Untick one, or add another character.
- **An autonomous room needs at least two characters.**
- **Pray mend what cannot be read first…** A number on the **Autonomous Room** card cannot be read, for example `100k`. The fields are named. Correct them or clear them. See [Autonomous Rooms](autonomous-rooms.md).
- **Choose a connection profile for…** One of the AI's characters has no connection profile.

## Chats where you play nobody

Chats made before this rule, chats imported from SillyTavern, and chats where you removed or gave back your last character can be left with no character for you. You can still open, read, export and continue such a chat elsewhere, and you can still ask the characters to go on. You cannot write in it until you take a character.

In place of the message box, a notice offers two ways in:

- **Take over a character.** Choose one of the AI's characters from the list and press the button. You write for that character from now on, as with the **Speak as** button on its card in the **Participants** list. See [Impersonation Voice](impersonation-voice.md). If that was the chat's only AI character, your messages are saved and nobody replies until you add another character or stop speaking as this one.
- **Add a character you play.** Opens **Add Character** with **User (you will type for this character)** already chosen under **Controlled By**.

As soon as you have a character, the message box returns. Giving up your last character later is allowed; the notice comes back. Anything you had typed but not sent is kept, and it is back in the message box when you take a character again.

## Moderation posture

Some AI providers refuse certain content. The Concierge is Quilltap's way of handling that, and each chat has one of three postures:

- **Moderated.** The usual providers go first, and Quilltap falls back to an uncensored profile only if one of them refuses. This is the default, unless you changed **New chats start as** on the **When a Provider Refuses** card in Settings to Unmoderated.
- **Unmoderated.** Only the uncensored profile is used.
- **Locked.** Only the usual providers are used, and a refusal stands: the refused request is not sent to any other model.

A short note under the dropdown explains the posture you picked. If you choose anything other than Moderated, the Concierge posts a message at the top of the chat saying so, before the scene is set. The opening line is then written under that posture: an Unmoderated chat goes to the uncensored profile on the first attempt, and a Locked chat is never rerouted. If the Concierge is switched off, the control is disabled and points you to the switch. You can change the posture later with the **The Concierge** control in the Chat drawer. See [The Concierge](the-concierge.md).

Two things to know before you choose. A chat that is Unmoderated is marked in every list from the start, and the **Dangerous Chats** option in Quick-hide hides it (see [Quick-hide](quick-hide.md)). And **Continue Elsewhere** keeps the old chat's posture, so an Unmoderated conversation does not quietly become a Moderated one when you change venue. You can change it in the dialog.

## Scenes

The **Starting Scenario** box holds the scene the chat begins in. You can:

- Pick a saved scenario from the dropdown. It lists scenarios from the chat's project, general scenarios, scenarios from the characters' groups and, for a single character, that character's own.
- Press **Browse all scenarios…** to look through every scenario you own. See [The Scenario Browser](scenario-browser.md).
- Choose **Custom...** and type the scene yourself.
- Press **Ask the Host to set the scene**. Describe a place and time, say whether it is real or invented, and the Host researches it and writes a scene without the characters in it. See [The Scenario Builder](scenario-builder.md).

## The Green Room: the chat's opening

After you press **Start Chat**, some setup still has to happen. Characters load their memories, the project is briefed, the Host sets the scene, and any character set to choose its own outfit picks one and decides what to carry. Quilltap shows this in a panel called the Green Room, above the conversation. You do not have to wait: the chat is already open.

The panel shows what is happening now. As each character finishes choosing, it shows their outfit in five slots (**Top**, **Bottom**, **Footwear**, **Accessories** and **Hair**) and what they packed. A blank **Hair** slot means no hair item was chosen. A log below lists each step. When the opening is done, the panel folds into one line, **The Green Room — the curtain is up**. Click it to open the record again.

Then the opening line streams in like any other reply, written with the character's memories.

If the opening line cannot be written, for example because the provider is down or the API key is wrong, Quilltap tells you why in the Green Room's log and in an error message. The chat is still open and ready to use, but Quilltap does not try the opening line again. Fix the problem, then write the first message yourself, or ask a character to speak from the **Participants** drawer.

- **Close the panel.** The **×** closes the pinned panel and leaves a compact record card in the conversation at the point where it began. Click the card to open or fold it. The record is only for you and is never sent to a model. It is not saved, so it disappears when you leave or reload the chat.
- **Archived garments** are never offered to a character. See [Wardrobe](wardrobe.md).
- **Stop works here too.** If you press **Stop** during the opening, what has been put on and packed stays, and the chat begins with your first message.
- **You can type at any time.** Your message waits until the opening finishes.
- **You can close the tab.** The setup continues on the server. If it was interrupted, it resumes from the step it reached the next time you open the chat.
- **Continue Elsewhere** (see below) shows the old history at once. The Green Room then sets the characters' outfits. By default, characters from the old chat wear what they had on there. No opening line is written, so you speak first. Autonomous rooms do the same preparations quietly.

## The message area

- Your messages and the characters' messages appear with their avatars and names. Under each character reply is a small badge naming the provider and model that wrote it.
- Click a portrait beside a message to open it full size. Click the picture itself, not the name or title beneath it.
- Under a character's name there may be a row of small icons showing what the character is carrying. Hover over one for its name and description. See [Inventory](inventory.md).
- Messages from the system, such as memory notices, image announcements and dice rolls, appear in the transcript too. They are posted by named helpers such as the Host, the Librarian and Pascal.
- Timestamps show when messages were sent.

## The Call Board: announcements beside a wide chat

Most system messages (scene and cast changes, outfits, avatars, backgrounds, project notes, document changes and terminal notices) are short notices you rarely need to read in full. When the chat is at least 960 pixels wide, Quilltap moves them out of the conversation into a column on the right called the **Call Board**. The conversation column then holds only the messages themselves.

- **Where each notice sits.** Each notice is shown beside the message that came right after it, level with that message, and scrolls with the chat. Notices posted after the last message wait at the bottom of the column until the next message arrives.
- **Open a notice.** Each notice is a one-line bar with the poster's name, what kind of notice it is, and the time. Click it to open it in place, where it has the same buttons as any message (copy, view source, edit, delete and the rest). Only one notice is open at a time, so opening one closes the other. The chat does not jump when you open or close one.
- **Long runs of notices.** When more than five notices come before one message, the first four are shown, followed by an **and N more** line. Click it to see them all, and click **Show fewer** to shorten the list again.
- **Open larger.** An open notice from the Librarian about a document change, or any notice that shows a diff (the lines that were removed and added), has an **Open larger** button. It opens the same notice in a wide window over the chat, so long lines and diffs are easier to read.
- **Terminals.** A terminal that Ariel opened is too wide for the column. Its notice shows whether the session is running and an **Open the terminal** button, which opens the terminal in a wide window over the chat. Closing that window leaves the session running. If the terminal is already showing in the chat's terminal pane, the button reads **Go to the terminal pane** instead.
- **Fold it away.** Click the arrow button at the top of the column (**Fold the Call Board away**) to shrink it to a thin strip. The strip shows a small count beside each message that has notices. Its border is colored by the most important notice in the group. Click a count, or the arrow button (**Show the Call Board**), to bring the column back. Quilltap remembers your choice for every chat in this browser.

Some system messages always stay in the conversation at full width, because you need to read them: Carina's answers to side questions, delivered letters, Pascal's roll results and established facts.

When the chat is narrower than 960 pixels (a smaller window, an open document or terminal beside the chat, a wide sidebar, or a split workspace), the Call Board is not shown. The notices appear in the conversation as small bars, packed into rows, and you click one to expand it there.

## The composer

The composer is where you type.

An [autonomous room](autonomous-rooms.md) has no composer, because nobody types there. In its place is a panel with the room's run controls, **Inform the cast**, **Insert announcement**, **Generate image** and **Take over a character**.

- Press **Enter** to send, and **Shift+Enter** for a new line. A chat can instead start in composition mode, where **Enter** adds a new line and **Ctrl+Enter** (**Cmd+Enter** on a Mac) sends. See [Composer Settings](chat-settings-composer.md).
- Buttons beside the editor attach a file (**Attach file**, or **Attach file from library**), **Generate image**, **Insert announcement** (see [Insert Announcement](insert-announcement.md)), **Post a letter** (see [The Post Office](post-office.md)) and **Inform the cast** (see [Inform](inform.md)). Others switch between chat and composition mode, open a document, or open a terminal.
- Type `@` and the start of a name to choose a character from a list. The list shows characters in this chat first, and each letter you type narrows it (any word of a name matches, so `@ar` finds "Lady Arabella"). **Enter**, **Tab** or a click takes the highlighted name. **Space** does too, once you have typed at least one letter. **Escape** closes the list. The `@` is replaced by the plain name, so `see @ari` becomes `see Aristarchus`. An `@` followed by a space, or inside an address like `name@example.com`, is left alone. The first time, the list may say "Consulting the register…" while it loads, and **Enter** waits rather than sending your half-typed name.
- At the start of a line, `@Name:` or `@Name?` followed by a space asks that character a side question, and the `@` stays. Anything else after the name removes it. At the start of a line the list also offers **Brahma**. See [Carina](carina.md).
- LaTeX mathematics between double dollar signs is typeset as an equation. A single dollar sign is treated as plain text. See [Mathematical Notation](math-notation.md).
- A single line break stays a line break, and a blank line starts a new paragraph.
- To write a code block, start a line with three backticks and a space. Press **Shift+Enter** for each new line. When you are done, press **Shift+Enter** once more for an empty line, then **Enter**. The empty line is removed and you continue in a normal paragraph, unsent.

## Chats on a phone or in a narrow pane

When a chat is narrower than 640 pixels, its layout changes to fit. This happens on a phone, in a narrow browser window, and in a narrow pane of a split tabbed workspace (see [Tabbed Workspace](tabbed-workspace.md)).

- **Messages.** Each message's portrait, name and model badge sit in a line above the message, and the message uses the full width of the chat.
- **Composer.** The message box takes the width beside the **Send**, raise-hand and **Stop** buttons. The other composer buttons (the attach, image, announcement, letter, dice and **Inform the cast** buttons, the composition-mode, terminal and **Open document** buttons, and your "speaking as" portrait with its established-fact button) move behind one **Tools** button (a wrench icon) to the left of the message box. Tap **Tools** to open them in a panel at the bottom of the screen. Choosing one closes the panel. Tap the close button or press **Escape** to close it without choosing.
- **Return key.** On a phone or tablet keyboard, **Return** adds a new line and the **Send** button sends. You can change this. See [Composer Settings](chat-settings-composer.md).

When the whole window is narrower than 640 pixels, two more things change:

- The Chat Sidebar's strip of avatars is not shown. Tap the **Participants** button in the toolbar at the top right to open the sidebar over the chat. See [Chat Sidebar](chat-participants.md).
- The LLM Inspector opens across the full width of the screen.

## The chat header

- **Title.** It links to the chat's own address, which is handy for opening it in a new tab. By default Quilltap names the chat for you.
- **Copy ID.** A small button by the title that copies the chat's ID.
- **Project.** If the chat is in a project, its name appears. Click it to open the project.
- **Characters.** Each character's portrait and name. Click one to open that character, at its **History** section.
- **Story background.** A thumbnail of the chat's current background image. Click it to see the image full size.

The header is hidden on narrow windows. In a crowded header, names shrink to short forms and then to portraits only so the search bar and title keep their room. Hover over a shortened name for the full name.

## The Chat Sidebar

The Chat Sidebar on the right holds the controls for this one chat. Its drawers are **Participants**, **Chat**, **Visibility**, **Organize** and **Edit Content**. A sixth drawer, **Concepts Named**, appears after the chat mentions a character who is not in it, or something from the Atlas (Quilltap's collection of named places, things and ideas). The full tour is in [Chat Sidebar](chat-participants.md).

## Sending, waiting and failed sends

1. Type your message and press **Enter**.
2. If a character is LLM-controlled, it replies. A typing indicator shows while it works.
3. While a reply is coming in, **Raise your hand** and **Stop** buttons are active. See [Raising a Hand and Stopping a Reply](interrupting.md).

If you press **Enter** while a reply is still coming in, Quilltap does not send your message. It shows "One moment — the room is still speaking. Your remark waits in the composer." Your text stays where it is. The **Nudge**, **Continue** and **Skip** controls give the same answer if used too early.

Quilltap also holds your message while a file you attached is still uploading. Pressing **Enter** then shows "One moment — your attachment is still in transit. Send again once it arrives." Send again when the upload ends. To send without the file, click the **×** beside its name above the message box to cancel the upload. See [Using Files with AI](files-with-ai.md).

If a send fails before the message is saved, for example because a connection profile has no API key, a red notice appears. Your words go back into the composer, with any attachments, so you can fix the problem and send again. If the message was saved before the failure, it stays in the transcript and the composer is left empty, and a line under the message gives the reason, next to the **Resend** button. Use **Resend** on that message instead of typing it again. The line goes away when you resend, send another message or reload. Error notices stay in the corner until you close them.

## Messages and actions

Each message has actions. For your messages: **Edit**, **Delete** and **Resend**. For a character's messages: regenerate (to get another version), **Edit**, **Delete** and, in a chat with several characters, **Reattribute** (change who said it). See [Message Actions](chat-message-actions.md).

## Per-chat settings

Each chat has its own settings, held in the Chat Sidebar:

- **Participants drawer.** A connection profile, a system prompt override and subprompts for each character.
- **Chat drawer.** The Concierge posture, agent mode, Roleplay Template, **Scenario**, **Project**, **Image Provider**, the announcement settings for generated images, **The Story's Clock**, **Auto-generate character avatars**, **Tools…**, **Run Tool…**, **Close Scene…** (see [Closing a Scene](scene-closing.md)) and **Regenerate Background**. See [Agent Mode](agent-mode.md), [Using Tools](tools-usage.md) and [Run Tool](run-tool.md).
- **Visibility drawer.** **All Whispers** and **Shared Vaults** in chats with several characters, and per-chat controls such as **Turn Skipping**, **Aurora's Core Whisper**, **Thinking**, **Answer Confirmation** and **Web Search** (which search provider the Search Web tool uses in this chat). See [Answer Confirmation](answer-confirmation.md) and [Web Search Provider](web-search-provider.md).
- **Organize drawer.** Copy ID, **Rename**, **State…** (see [Chat State](chat-state.md)), **Continue Elsewhere**, **Merge In…**, **Rebuild Summary…**, **Export**, **Export Markdown** and **Gallery** (every image in the chat). In an autonomous room it also has **Edit Enclave**. Most are described below.
- **Edit Content drawer.** **Replace**, **Bulk Replace**, **Re-extract Memories** and **Delete Memories**.

To change a chat's scene after it has started, see "Changing the scene" below.

## Finding and dating chats

Open **Conversations** and choose **Chats** to see your chats as cards. Chats hidden by Quick-hide (a hidden character tag, or **Dangerous Chats**) are not shown. A card shows the title, who is in it, the date, the project and tags, a message count and a memory count. Click a card to open the chat. Other badges on a card:

- The memory badge deletes the chat's extracted memories and extracts them again when clicked.
- The document badge shows whether the chat's searchable transcript is rendered and indexed. Click it to render it again. See [Conversation Records and Search](scriptorium.md).
- A Concierge mark appears if the chat is not Moderated.
- **Autonomous** marks an autonomous room.
- A link button copies a direct link to the chat.

The page has no search box, filter or sort control. To find a chat by title, use the search bar at the top of Quilltap (**Ctrl+K** or **Cmd+K**), which also searches the contents of messages. See [Search](search.md). Autonomous rooms may be hidden by a visibility default. If so, a note on the page tells you to toggle **Show Autonomous Rooms** in the user menu.

The date on a card is the last time someone actually spoke in the chat. Messages from you, from a character or whispers count. Notices from helpers, such as the Host, the Concierge, the Librarian, the Lantern, Pascal or Aurora, do not. The same goes for tool results and system events. A chat nobody has spoken in is dated from when it was created. If you delete the newest message, the date moves back to the one before it.

## Renaming a chat

1. Open the chat. In the Chat Sidebar, expand **Organize** and press **Rename**.
2. Type a new title and press **Save**. The title cannot be empty.

Saving your own title turns off automatic naming for that chat, and the title stays as you set it.

To go back to automatic naming, reopen **Rename** and tick **Use automatic naming**. This takes effect at once: Quilltap asks a model to write a new title from the conversation (a small paid call), replaces the title and closes the dialog without waiting for **Save**. Whispers are left out of what the model reads, because everyone in the chat can see the title.

## Deleting a chat

1. On the **Chats** page, press the trash icon at the right end of the chat's card. Its name is **Delete chat**. It is a plain icon that turns red when you point at it; it only opens the confirmation and does not delete anything by itself.
2. In the confirmation, click **Delete chat**. **Cancel** is selected when it opens, so pressing Enter cancels.

Deleting a chat is permanent, and the confirmation does not ask about memories. Deleting a chat does not delete the memories already extracted from it, so they stay in the characters' Commonplace Books. Background tasks that were still waiting for the chat, such as naming it or drawing a portrait, are deleted with it. If the chat cannot be deleted completely, Quilltap reports an error and leaves the whole chat in place. To remove the memories extracted from a chat on purpose, use **Delete Memories** in the **Edit Content** drawer before you delete the chat. See [Memory Maintenance](memory-maintenance.md) for how memories are managed.

## Exporting a chat

In the Chat Sidebar, expand **Organize**. There are two export buttons:

- **Export** downloads the chat as a SillyTavern `.jsonl` file, named after the first character and the chat's creation time. SillyTavern is another chat application, and this file can be imported there. It needs at least one character in the chat, and it holds the messages only. If a reply was regenerated, every version is in the file and the newest one is marked as the chosen version. To move whole chats between Quilltap installs as a `.qtap` file, use the Export feature described in [Import & Export Data](system-import-export.md).
- **Export Markdown** downloads a readable Markdown transcript named after the chat.

The Markdown transcript contains:

- The chat's title and the scene, with any scene changes noted where they happened.
- Every message, each under a heading `## Speaker — timestamp`. If a message was regenerated into several versions, only the one shown in the chat is included.
- Dice rolls, side-question answers (Carina and Brahma), and announcements you inserted.
- Host notices that the conversation continued from or moved to another chat, or merged one in.
- Whispers, marked as such.

Timestamps use the chat's own clock: fictional time if the chat uses it, otherwise the chat's time zone, otherwise your server's clock. Memory notices, image announcements and similar helper chatter, and the prompts sent to models, are left out. Exporting the same chat twice gives the same file.

## Importing a SillyTavern chat

On the **Chats** page, press **Import SillyTavern Chat**. Choose a SillyTavern `.jsonl` file, match each speaker to a Quilltap character, and the chat is created. **Back** returns to the file step and keeps your matches unless you choose another file. Each message is credited to the character you matched its speaker to. If the message carries the model's reasoning or the model's name, those come across too. If a message has several swipes (alternative versions), all of them are imported, and the one chosen in SillyTavern is the one shown. It becomes the last version of that message in Quilltap. Two speakers matched to the same character share that character's place in the chat. Every character you matched can read the whole imported conversation. A character you add to the chat later starts from the moment they join, unless you tick **Include chat history in context** when you add them.

The chat and its messages keep the dates in the file. A number that would be a date before the year 2000 does not count as a readable date. A message with no readable date takes the date of the message before it, so the order stays the same. Messages at the start with no readable date take the date of the first message that has one. If no message has a readable date, they all take the chat's creation date from the file, or the date of the import when that cannot be read either. In your chat list, the chat is placed by the date of its last message, so an old conversation does not appear at the top. Chats you imported before Quilltap 5.1 were dated by the import; the first start of 5.1 corrects their place in the list and lets the characters read the imported messages, but their creation date stays the date of the import. Quilltap indexes the conversation for search in the background.

Before it makes anything, Quilltap checks the file, the characters you matched and the connection profiles. If one of them cannot be used, the import stops with an error and nothing has been created. If the import fails later, Quilltap removes the chat, the characters it had just made for it, and those characters' document stores, so you can press **Import Chat** again without getting them twice. Characters that you already had are kept. If a chat, a character or a document store could not be removed, the error names it. A new character is also kept and named if, in the meantime, you added it to another chat, or added or changed a file in its document store. Check what is named before you import the file again. If Quilltap itself stops during an import, for example because the computer shuts down, what was already created stays, and you can delete it by hand.

A long chat can appear in your chat list before all of its messages are in, so wait for the import to finish before you open it or write in it. If you delete the chat before then, the import stops and tells you that the chat was not imported.

If the import creates a new character for your side of the conversation, that character is set to be played by you.

If you tick **Analyze messages for memories**, a final dialog offers to read the whole conversation for the Commonplace Book, turn by turn, for every character in the chat. It uses whichever connection profile the chat would use. The dialog shows how many turns there are and how many were queued, and the work then runs in the background. Two kinds of background work are not in that count. Unless the Extraction Grain card is set to **Every turn**, Quilltap also reads the conversation for what the characters learned about each other. It also writes episodes (short, dated accounts of what happened) for the part of the conversation that its summary covers, when the chat has a summary.

If the analysis could not be queued, the chat is still imported. The last step of the import then shows a warning. Press **Analyze for Memories...** there to try again.

## Changing the scene

You can change a chat's scene at any time without starting over.

1. In the Chat Sidebar, expand the **Chat** drawer and find **Scenario**.
2. Choose a scenario from the dropdown, **Browse all scenarios…**, or **Custom...** and write your own. A box named **Notes beneath the scene** lets you add notes under a chosen scenario. You can also press **Ask the Host to set the scene**.
3. Press **Change scenario**.

Three things happen together:

- The chat's scene is rewritten, which is the `{{scenario}}` that characters read in their instructions.
- Every character's instructions are rebuilt immediately.
- The Host posts a notice that the scene changed, worded as a revision so earlier scene-setting is understood to be replaced.

Leaving the box empty and pressing the button removes the scene. Choosing the scene you already have does nothing. The old scene-setting notice stays in the transcript.

If the scene came from a saved scenario, a line above it reads **From:** followed by the owner and name. If the original has since changed, the line says so and offers **Reload from source**, which re-reads it and keeps your notes. If the original was deleted, the chat's scene stays as it is.

## Continuing a conversation elsewhere

When a chat has outgrown its setting, you can move it to a new chat with a new project, scene or cast, and keep the history.

1. In the Chat Sidebar, expand **Organize** and press **Continue Elsewhere**.
2. The New Chat dialog opens with the current project and cast filled in. Every character you play in this chat is ticked under **Chat as…**. If you play nobody but have taken over characters, those are ticked instead. Change the project, characters, who you play, scenario or image profile as you like.
3. Press **Continue**.

Quilltap then:

- Creates a new chat with your choices.
- Posts a Host notice at the top of the new chat linking back, and one in the old chat linking forward.
- Copies the Librarian's latest summary and every message after it into the new chat, so characters continue mid-thought. A character who was added to the old chat without **Include chat history in context** still does not see what was said before they joined, nor a summary that covers it. A character who is new to the cast sees everything that was copied.
- Names any character from the old chat who did not come along, at the end of the carried history, so the others know they are gone. Their own lines are left out of the carryover. Other people's lines to them are kept. See [The Host's Introductions](salon-host-introductions.md).
- Keeps the turn order, whose turn it is and whether the chat is paused.
- Gives every character you did not tick under **Chat as…** to the AI, also one you had taken over in the old chat.
- Keeps the old chat's moderation posture. You can change it in the dialog.
- Keeps each travelling character's disguise, and who was in on it. See [Disguises](disguises.md).

The old chat is not deleted. The new chat becomes the main thread.

A long conversation can appear in your chat list before all of its messages are copied, so wait for the copy to finish before you open it there or write in it. If you do open it early, Quilltap waits for the copy to finish before it adds the opening system messages and sets the characters' outfits. If you delete the new chat before the copy is done, the copy stops, you get a message that says so, and the old chat gets no notice about it.

Quilltap indexes the copied messages for search in the background, even if nobody says anything in the new chat.

To continue as an autonomous room instead, choose **Autonomous room** under **Your Part in the Proceedings** before you press **Continue**. Your characters are handed to the AI, and the room's settings appear under **More options**. An autonomous room needs at least two characters. Continuing an autonomous room opens the dialog with **Autonomous room** already chosen.

## Merging another conversation in

**Merge In…** is the reverse: it brings another chat's characters and history into this one.

1. In the Chat Sidebar, expand **Organize** and press **Merge In…**. It is not offered in autonomous rooms.
2. Choose a conversation from the list. Autonomous rooms appear alongside ordinary chats with an **Autonomous** badge, whatever their visibility setting, and you can search them by title or character name. A room that is currently running is marked **Running** and cannot be chosen until you pause or stop it; if a turn is still finishing after you pause or stop, a message asks you to try again in a moment.
3. In the dialog, untick any characters you do not want to bring over. Characters already in this chat are not listed. Choose a wardrobe option for each, which defaults to **Same as last conversation**. A character who is disguised in the other chat arrives in the same disguise by default (the **Arrives as** row); nobody here is in on it unless you tick **The company knows who it is**.
4. Press **Merge In**.

An archived character is left out even if you leave them ticked, because an archived character cannot speak. The other characters still come over. To bring that character too, restore them first from their character page.

Each newcomer joins as an LLM-controlled character. If the other chat had a character you controlled, it joins as LLM-controlled here, because you already have a voice in this chat. The Host posts a recap with a link and the other chat's summary, and a matching notice appears in the other chat. No old messages are copied over, so the conversation carries on as it was.

## Rebuilding the running summary

As a chat grows, the Librarian folds older messages into a running summary so they still fit in the model's context window. The context window is the amount of text a model can read at once. If you find the summary is wrong, for example a wrong name or a misremembered event, the error is carried forward each time the summary is updated.

To fix it, expand **Organize** in the Chat Sidebar and press **Rebuild Summary…**, then click **Rebuild summary** in the confirmation. This deletes the summary, its markers and the record of how far it had read. It also removes the Librarian's message that holds the summary in the chat, and the copy kept in the `Conversation Summaries` folder of each character's vault. The Librarian then rebuilds it from the first message in small batches. In an autonomous room, pause the room first. If a turn is still in progress, a message asks you to try again in a moment, and the summary is left as it is.

- For a while the chat has no summary. It fills back in over the next several exchanges.
- If Quilltap was already updating the summary when you pressed the button, that update is thrown away, so the old summary does not come back.
- The messages you and the characters wrote are not touched.
- An autonomous room that is running declines the request. Pause the room first.

## Memory and context

- **Memory extraction.** Quilltap can save important facts from a chat into the Commonplace Book. See [Episodic Memory](episodic-memory.md) and [Chat Settings](chat-settings-ai-services.md).
- **Memory recap.** When a chat begins, or a character joins a chat that already exists, the character may get a short first-person recap written from its memories. This is automatic. The recap model also sees the character's standing list of established memories, so it does not say something those memories have already overtaken. For example, it won't say a secret is still untold after the character has told it. If the model does not answer within about a minute, the recap is skipped and the chat carries on, and the character may be a little less well briefed.
- **Searching past chats.** For a chat to be found by meaning, Quilltap renders it as a transcript and indexes it (an embedding is a numeric fingerprint of the text's meaning). This runs in the background. At each startup Quilltap finishes any chat that was left half-done.
- **Characters not in the chat.** If someone names a character who exists but is not in the chat, the character's details are given to the model. The name appears as a chip in the chat with a hover card, and the character is listed in the **Concepts Named** drawer.
- **Long chats.** Older messages are summarized to save tokens. A token is a small chunk of text, roughly three-quarters of a word, and models charge and limit by tokens.

## Which models were tried

Under each character reply is a small label with the provider and model. Usually it is one line. If it is a list, several models were asked for that reply, in order, from first at the top to the one that answered at the bottom.

- A struck-through line marked ❌ was asked but could not answer, for example because of a timeout, a refused connection, a rate limit, a missing model or key, or an empty reply.
- A struck-through line marked 🚫 declined because of the content. That is the provider's decision. Asking again in the same words will probably get the same answer.
- The unmarked line at the bottom wrote the reply.

Hover over a line for the profile name, provider, model, why it was asked and what happened. If a reply has no list, there was nothing to record. If the Concierge sends a chat to an uncensored profile before anything is asked, the original profile gets no line.

## Chats stay up to date

An open chat updates itself. When anything is written to it, such as a reply, a whisper, a notice from a helper, or an edit, every open window on that chat refreshes. This means:

- A reply is not lost if your connection drops, or you reload the page, while it is being written. Quilltap finishes it, along with any replies due after it from other characters, and it appears when you reload or reconnect. If the reply is still being written when the page opens, the chat shows that, **Stop** works, and **Send** waits until the reply has been saved. Only one reply is written at a time: a message sent from another window meanwhile is refused, and its words stay in the composer. To end a reply early, use **Stop** (see [Raising a Hand and Stopping a Reply](interrupting.md)).
- Notices that arrive later, such as a new portrait or a new background image, show up as soon as they are written.
- A chat open in a background tab is current when you return to it.
- If you open the same chat in two windows or on two devices, a message sent in one appears in the other.

If the live connection drops, nothing is lost. When it comes back, open windows refresh. Reopening the chat always works too.

## If something goes wrong

**The character does not respond.**
- The connection profile may have no valid API key. Open **Settings**, go to the **Connections** group, and check the **Connection Profiles** and **API Keys** cards. See [API Keys](api-keys-settings.md).
- The provider may be rate-limiting you (limiting how many requests you can make). Wait a minute and try again.
- Check your internet connection and the provider's status.
- On one of the character's messages, use **View LLM request/response logs** in its action bar to see the exact error. See [Message Actions](chat-message-actions.md).

**My message vanished.** If the send failed, your text returns to the composer. If it was saved, it stays in the transcript with **Resend** available and a line under it saying why the reply failed.

**The chat is slow.**
- A very long chat gives the model a lot to read. Consider **Continue Elsewhere**.
- Some models are slower than others. Try a faster one.
- Many tools turned on add work. Turn off the ones you do not need in **Tools…**.

**I cannot find a chat.** Use the search bar at the top, and check that it is not an autonomous room hidden by your visibility default.

**A reply was refused.** See [The Concierge](the-concierge.md) for how to retry on a different profile.

**The date on a chat is old even though things happened in it.** Helper notices do not count as conversation. Only you and the characters speaking changes the date.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Multi-Character Chats](chat-multi-character.md) — Conversations with several AI characters
- [Turn Manager](chat-turn-manager.md) — How speaking turns work in group chats
- [Raising a Hand and Stopping a Reply](interrupting.md) — Cutting in while a character is writing
- [Message Actions](chat-message-actions.md) — Edit, regenerate and manage messages
- [Chat Sidebar](chat-participants.md) — Participants and per-chat settings
- [Chat Settings](chat-settings.md) — Global chat configuration
- [Chat State](chat-state.md) — Saved data for games and sessions
- [Using Tools](tools-usage.md) — Tools available during a chat
- [Mathematical Notation](math-notation.md) — Typeset LaTeX mathematics in messages
- [Characters](characters.md) — Create and manage characters
- [Projects](projects.md) — Organize chats by project
- [The Scenario Builder](scenario-builder.md) — Having the Host draft a starting scene
- [The Scenario Browser](scenario-browser.md) — Choosing a scene from any shelf
- [The Concierge](the-concierge.md) — What to do when a provider refuses a reply
- [Disguises](disguises.md) — Letting a character appear as someone else
- [Import & Export Data](system-import-export.md) — Moving chats between Quilltap installs
