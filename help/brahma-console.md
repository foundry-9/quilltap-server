---
title: Brahma Console
url: /
tags: [help, chat, console, llm, model, tools, brahma, writing assistant, attachments]
---

# The Brahma Console

> **[Open this page in Quilltap](/)**

The Brahma Console is a plain chat with an AI model (an LLM, or large language model). It has no character, no personality and no story. You pick a model and talk to it directly. Unlike an ordinary chat in the Salon (Quilltap's chat screen), the Console can also look things up in your own data: your conversations, your document stores, your characters' memories and the program's databases. This makes it a good place to ask questions about your own world ("Which chats mention the airship?", "How much has each model cost me this month?") and to get a piece of writing drafted.

## Opening the Console

There are two ways to open it.

**The floating Console.** A round button with the Console mark (a ring of four nodes around a hub) sits at the bottom left of every page, just to the right of the rail. It is never greyed out.

1. Click the button. The Console opens as a floating window.
2. Drag the title bar to move the window. Drag its corner to resize it. Quilltap remembers its size and position.
3. Click the button again, or the window's close button, to hide it.

The floating Console sits above everything else, including dialogs and forms. If you are filling in a form and want to ask what a setting means, open the Console, ask, and go back to the form. Nothing in the form is lost. Pressing **Escape** while you are typing in the Console hides only the Console. Pressing it in the form closes only the form.

Hiding the window does not stop a reply that is still arriving. Open the window again and you are back in the same conversation. Reloading the page or losing your connection does not stop it either: Quilltap finishes the answer, and it is in the conversation when you come back to it. If it is still being written when you come back, the conversation says so, and you can ask the next question, or click **Stop**, from there.

To end an answer early, click **Stop**, the button that takes the place of **Send** while the Console is answering. What has been written so far is kept as the answer, and no further model call is made. A query or search already under way finishes first. If the Console had asked for several at once, the others are not run.

**A workspace tab.** Open **Conversations** and choose **Console**. The Console opens as a tab titled "Console · Brahma", which is more comfortable for a long session. The tab and the floating window each remember their own conversation, so they can hold two different conversations at once. See [The Tabbed Workspace](tabbed-workspace.md).

## You need a connection profile first

The Console talks to a model through a connection profile. A connection profile is a saved set of details for one model: the provider (the company or service that runs it), the model name and your API key (the secret that lets Quilltap use your account with that provider). The Console only runs on a profile with **Allow tool use** ticked. Its work is done with tools (database queries, searches and the web), so the model picker lists only those profiles. If your default profile has tool use off, a new conversation opens on the first profile that allows it, in the order your connection profiles are listed (see [Connection Profiles](connection-profiles.md)).

If you have no such profile, the Console shows a note saying it needs one. Add a profile in Settings, or tick **Allow tool use** on one you have (see [Connection Profiles](connection-profiles.md)), then come back. The **Console** row in the **Conversations** menu is greyed out until you have one (it shows "Needs a connection profile that allows tools"). The floating button is never greyed out.

## Starting, resuming and deleting conversations

A fresh Console opens on a list headed **Recent Console Conversations**, with a message box at the bottom.

- **Start a new conversation** by typing in the message box and sending.
- **Resume an old one** by clicking its title. A pencil mark beside a title means it is a Writing Assistant conversation. A paperclip with a number means it has attached files.
- **Go back to the list** from inside a conversation with the clock button in the title bar (**Past conversations**). The plus button (**New conversation**) also returns you to the list, where you can start fresh.
- **Delete a conversation** with the small close button that appears when you point at its row. Quilltap asks **Delete this conversation?** and tells you how many attached files will be deleted with it. Click **Delete conversation** to go ahead, or **Cancel**, which is selected when the question opens.
- **Copy a message.** Every message has a small copy button under it. It copies the message as Markdown and shows a check mark when done.

## Choosing the model

Each conversation uses one connection profile. The model picker in the title bar shows which one.

- On the list screen, the picker sets the model that your next conversation starts with. Until you change it, that is your default profile.
- Inside a conversation, open the picker to see every profile (provider and model are shown) and choose another.

Switching models does not start a new conversation. The transcript carries on, and only the model that answers has changed. This is a quick way to ask two models the same question.

## What the Console can do

Besides chatting, the Console has a small set of tools. A tool is something the model can ask Quilltap to do for it, such as running a search. The Console never invents facts about your world. If its tools find no answer, it says so and tells you where it looked. It does reason from what it finds, so you can ask what a character would likely do or what a project is missing.

- **Search** across your past conversations and all your document stores.
- **Documents.** It can find documents (by the words inside them, by name, or both), list documents and folders, and read files in full. In an ordinary conversation it can also write and change files. In a Writing Assistant conversation it can only read.
- **Lookup shortcuts** that answer common questions about your data in one step. See "Lookup shortcuts" below.
- **Read-only database questions.** See "Asking questions of the databases" below.
- **The web**, if the connection profile you chose allows web search. That is either **Allow web search tool** with a search plugin set up, or **Use provider native web search** on a provider that has its own search. With native search the provider may charge for a search on each step of an answer. If the `curl` plugin is installed and enabled, it can also fetch web pages by address. In a Writing Assistant conversation it can fetch a page but not send data to one.

If the model asks for a tool in the same step as it gives its finished answer, Quilltap still runs that tool, and its result appears in the transcript above the answer. The model does not see that result, because the answer is already written.

The Console has no memory of its own and does not take part in a character's memory. See "What the Console does not do".

## Lookup shortcuts

For the questions people ask most, the Console has ready-made lookups. You do not call them yourself. The Console picks the right one.

- **lookup_character** gives a character's name, aliases, pronouns, core description, vault outline (a vault is the document store Quilltap keeps for a character), groups, projects, wardrobe size, memory count and the chats they have been in.
- **lookup_memories** searches characters' memories by meaning. You can limit it to one character, to memories about one person, or to a range of dates. Each result shows who holds the memory, when it happened and which conversation it came from.
- **lookup_messages** searches the text of all conversations. It can be limited to one chat, to chats a character attended, or to a character's own lines. It can also count hits per conversation, which is the quickest way to answer "where did they talk about the airship?" It returns the newest matches first unless asked for the oldest, which answers "when did she first mention the airship?" in one search.
- **read_messages** fetches the lines around a hit so the Console can confirm what was said.
- **lookup_conversations** lists conversations by title, attendee or date, or summarizes a single one.
- **lookup_group** and **lookup_project** give descriptions, members, linked document stores and (for a project) its conversations.
- **lookup_wardrobe** lists a character's, a project's or a group's clothing items.
- **lookup_atlas** looks up named places, objects and things in [the Atlas](atlas.md).
- **lookup_pictures** finds pictures. Give it a picture's id and it tells you whose picture it is, where it is kept (a character's photo album, their Avatar Rolls, your own albums in My Photos, or a conversation's files), when it was made and when it was kept, its caption and tags, and which conversation it was made in. It can also list pictures by owner, by place, by date range or by what they show, for example "Mara's pictures from March". The ids it gives can be passed on to describe a picture or show it.
- **lookup_chat_state** shows who is in a conversation now, what each person is carrying and wearing in that conversation, and where the scene stands. Use this for "What is Riya holding right now?" The answer lives in that conversation's own state, not in the item's file.

A question like "How old is Laura?" runs as: look her up, search her memories for her age, then search conversations if the memories leave doubt. If sources disagree, the Console lists each answer and where it found it. Looking up memories is only reading. It does not mark a memory as recalled and does not change the character.

## Asking questions of the databases

Quilltap keeps its data in databases. The Console can read them directly, so you can ask in plain language ("How many conversations mention the airship?", "Which model has cost me the most this fortnight?"). It writes the query for you and answers in your terms. You never have to see the query unless you want to.

- **It can only read.** Any attempt to change, add or delete data is refused before it runs. Of the SQLite PRAGMA commands (the ones that describe a database's structure), only the inspection ones are allowed. Asking it to explore is safe.
- **Some tables are off limits.** It cannot read the tables that hold your API keys, the account record or plugin settings. It can still see what columns those tables have.
- **There are three databases**: the main database (characters, chats, messages, memories, profiles, projects), the LLM log (every model call with its tokens, cost and duration) and the document index (the document stores, plus the full text of every character's vault and every project and group store). A single query reaches one database. For a question that spans databases, the Console carries a result from one query into the next.
- **Mistakes help it correct itself.** If it names a table or column that does not exist, the database replies with the real names and, if the table lives in another database, says which one.
- **Document text.** In the document index, a view named `qt_documents` gives one row per file with its store, path and text.

### Seeing the Console's queries

Each time the Console queries a database, a **Ran SQL** card appears in the transcript at that point. It is folded shut and shows the database used, the first line of the query and the number of rows returned (or that it failed). Click it to open two panels. **Query** shows the exact query, which you can copy. **Result** shows the answer as a table. If the result was trimmed because it had too many rows or very long entries, a note says so. If the query failed, **Result** shows the database's own error message, and the Console uses it to try again.

## Attaching files to a question

The message box accepts attachments in both ordinary and Writing Assistant conversations.

1. Click the paperclip beside the message box to choose files, or paste an image or file from the clipboard, or drag and drop files onto the message box.
2. Each file appears as a small chip above the message box (a thumbnail for pictures, a name for other files). A chip shows **Uploading…** until the file is saved. The send button waits until every chip is ready.
3. To remove a file before sending, click the cross on its chip. Once you click **Send**, the cross on each file in that message is off until the message has gone. If the message could not be sent, the files stay and you can remove them again.

While a message is on its way, the paperclip and the message box are off, but you can still drag another file onto the message box. It is not part of that message. Its chip stays above the message box for the next one.

A message may be attachments only, with no text.

Files follow the same rules as in the Salon. A model that can see receives images as images. A model that cannot see receives a written description instead. If you switch to such a model partway through, earlier pictures are described from then on. A text file is read in full. An `.svg` file of up to 1 MB that is ordinary text is sent as its code, not as an image (see [Diagrams](diagrams.md)). The model is also told where each file is stored so it can reopen the original with its document tools.

**Where the files go.** Every attachment is saved in a folder called **Brahma**, at the top of **Quilltap General** (the built-in document store). Name clashes get a number (a second `notes.md` becomes `notes-2.md`). A pasted picture with no name is named by date and time, such as `pasted-20261112-143005.png`. In the transcript a picture appears as a thumbnail that opens full screen. Other files appear as a chip that opens the stored copy. A file that has since been removed appears as a struck-through chip.

**Deleting.** Deleting a conversation deletes its attachments too, after asking you. A file you moved out of the **Brahma** folder is yours and stays where you put it.

**Files you never send.** If you attach a file and then close the Console or reload the page without sending it, the file stays in the **Brahma** folder for a week. Quilltap's daily cleanup then deletes it. A file you moved, renamed or edited is kept, and so is any file you put in the folder yourself. If a chip has been waiting in the message box for more than a week, remove it and attach the file again before you send.

**Searches.** Because the folder is part of Quilltap General, its files are indexed like any other document and can turn up in a character's searches. Keep a file somewhere else if you do not want that.

## The Writing Assistant

The Writing Assistant is a mode for when you want a finished piece of writing, not a conversation: the response text for a custom tool, a line a character might say, a tidy write-up of a terminal session.

### Starting a writing conversation

1. Open the Console to the list screen (**Recent Console Conversations**).
2. Turn on the **Writing Assistant** switch in the title bar, next to the model picker. It is off each time the list appears.
3. Optionally add sources (see below), then type what you need and send.

The mode is fixed when the conversation opens. Inside it, the switch is replaced by a **Writing Assistant** badge, and it cannot be turned off. Start a new conversation for ordinary chat.

### Naming the sources

With the Writing Assistant on, a bar of sources sits under the title bar. Click **Add to context** to name what the piece should draw on. The dialog is titled **Add to the Context** and has four parts:

- **Conversations.** Search by title. Each result shows its cast and when it was last active. Naming a conversation also adds the character vaults of everyone in it, shown as smaller chips under it. An archived character is listed but brings no vault.
- **Projects.** Every document store linked to the project.
- **Document stores.** Any store in the Scriptorium (see [The Scriptorium](mount-points.md)).
- **Quilltap General.** One checkbox.

Each source is a chip with a cross to remove it. You can change the list at any time, even mid-conversation, and the change applies from the next answer. A source that has since been deleted appears struck through and can be removed. An empty list is allowed: the model then writes from its own knowledge.

The sources are a list of places to look. The Console does not read them all in advance. It searches and reads what the request needs, and may look elsewhere if they fall short. It can search, read and query the databases, but it cannot write to any store, and it cannot see your characters' memories through its search.

### What comes back

Each answer is the piece itself, in Markdown, with no greeting, no account of where it looked and no follow-up questions. If your request leaves something open, it makes a choice. Each piece appears in its own **output card**. If you ask for a change, you get the whole piece again as a new card, and the earlier cards stay. Small, muted **working notes** may appear along the way. If the model runs out of turns before finishing, you get a plain notice instead of a half-finished piece.

Each card has these controls:

- **Copy the Markdown** copies the text exactly as stored.
- **Download** saves a `.md` file named after the conversation, in lowercase letters and digits with hyphens and accents removed ("Crème Brûlée Notes" becomes `creme-brulee-notes.md`). A second piece is named with `-2`, a third with `-3`. A title with no such letters gives `console-output.md`.
- **Save to a document store** opens a dialog. Choose a store, a folder and a file name, and the piece is saved as a Markdown document. If a file of that name already exists, you can overwrite it or pick another name. If the file is changed while it is being overwritten, the change is kept and the dialog tells you, so that you can decide again.
- **Rendered** and **Source** switch between the formatted piece and the exact Markdown that will be copied and saved.

## Watching the model think

Replies appear as they are written, not all at once. If you choose a model that reasons before it answers (a "thinking" model), a dimmed **Thinking** panel appears above the answer. It is open while the model is working, so you can read its reasoning as it goes, and it folds shut when the answer is done. Click it any time to reopen it. When the model uses tools, each stretch of thinking appears just before the query it led to, so the transcript reads in the order things happened.

This reasoning is for you only. It is never sent back to the model, never saved as a memory and not counted as part of the answer. Models that do not reason show no panel. See [Thinking Display](thinking-display.md).

## Using Brahma from a Salon chat

You do not have to open the Console to use it. In any Salon conversation, type `@Brahma:` at the start of a line for a public answer, or `@Brahma?` for a private (whispered) one. A character that can use tools can also ask Brahma with the `ask_carina` tool. The answer appears in the chat as a reference card. See [Carina](carina.md) for the full rules.

While Brahma works on a question asked this way, a progress panel appears just above the composer (the box where you type). It adds a line for each lookup Brahma makes: a search, a document it reads, a record lookup, or a database query, which shows the start of its SQL. If the model reasons before it answers, its reasoning appears in a **Thinking** block as it is written. The panel closes when the answer arrives. Nothing in it is saved.

Consulted this way, Brahma keeps its database and document powers but has no continuity. Each question stands alone, with no memory of the scene or of any earlier question, and nothing is remembered afterward. It is told which conversation it was called from (the title only, not what was said), so "here" and "right now" make sense. A question like "What does Riya have equipped?" is answered from that conversation's current state.

These powers are not given to everyone. `@Brahma` works for you, for a character you play (some apps call this a persona), and for characters you have given **system transparency** (see [Character System Transparency](character-system-transparency.md)). For anyone else, Brahma does not answer at all.

## Settings for the Console

Open **Settings**, go to **Games & Tools**, and open the **Brahma Console** card. It has two settings.

**Let the Console take up to N turns.** A hard question is answered in steps: a query, a document read, another query. Each step is a turn. This setting caps the turns for one question, and when the cap is reached the Console must report what it has so far. The default is 10, the minimum is 1, and there is no maximum. For a large archive, 20 to 25 works well. Raise it if the Console keeps running out of turns in the middle of a deep search. Lower it if you prefer quick answers from what is close at hand. The same cap applies to the floating Console, the tab and `@Brahma` in the Salon. A high cap costs nothing on questions that finish quickly. If the model asks the same question twice, Quilltap stops it at once regardless of the cap.

**Engine for @Brahma in the Salon.** The Salon line has no model picker, so this setting names the connection profile that answers. **Use my default profile** (the default) uses your default profile. A project can override this for its own chats with the **Inline Brahma Engine** setting on the **Model Behavior** card (see [Project Settings](project-settings.md)). The order is: the project's choice, then this setting, then your default profile. If the chosen profile has been deleted, Quilltap moves down the list instead of failing. Only profiles with **Allow tool use** ticked are listed, and a chosen profile that later has it unticked is passed over the same way. If your default profile has tool use off, the first profile that allows it (in your Settings list order) answers; if no profile allows it, `@Brahma` does not answer. The same engine is offered first when Brahma drafts an entry for the Atlas.

## How the Console works through a question

The Console first decides what kind of question it has (a fact, a when or where, a judgment, a draft) and gives itself a budget of steps. It starts with the lookup that fits, reads the result and stops as soon as it can answer. It does not search twice for the same thing with a slightly different spelling.

Quilltap adds four reminders to keep it on track. After its sixth step, and again when it has used most of its turns, it is asked whether it can answer now and, if not, what one thing it still lacks. If it says twice that it has enough, it is told to stop searching and answer. If a search comes back empty twice for the same thing, it is told to treat the thing as absent. If a tool fails twice with the same error, it is told to try another way or answer with what it has. None of these end the turn by themselves.

Models that handle tools well find answers in a few steps. A small or "flash" model may wander through the data until its turns run out, so use a more capable model for questions about your data.

## What the Console does not do

- **It forms no memories.** Nothing said in the Console is saved to any character's Commonplace Book (a character's long-term memory). When a conversation ends, only the visible transcript remains.
- **It does not recall memories through search.** The memory stores are not among the things its general search draws on. Its **lookup_memories** shortcut and its read-only database access can read memories, but reading does not mark anything as recalled and leaves every character unchanged.
- **It does not know which page you are on.** Unlike the Help Chat, it will not offer help for your current screen.
- **It has no character.** No identity, personality, avatar or roleplay. It speaks in its own plain voice.

## If something goes wrong

**The Console says it needs a connection profile.** Add one in Settings with **Allow tool use** ticked, or tick it on a profile you have, and return. See [Connection Profiles](connection-profiles.md).

**The Console says the connection profile has tool use switched off.** The conversation's profile had **Allow tool use** unticked after the conversation began. Pick another model in the Console's model picker, or tick the box on that profile again.

**The Console stops partway with "what I gathered so far".** It reached the turn cap. Raise **Let the Console take up to N turns** in Settings, under **Games & Tools**, or ask a narrower question. When you ask `@Brahma` in the Salon, what it gathered is not shown, because the other characters could read it. A message from Prospero says that it ran out of turns.

**The Console says it found nothing.** It searched and the answer is not in your data, or the information is in a place it cannot search (such as a character's memories through general search). Try the lookup you want by name, such as asking it to look up a character's memories.

**A notice says the reply may be missing its ending.** The provider ended the reply without saying why, which usually means the connection closed partway. The reply is saved as it arrived. If it breaks off, ask again. See [Connection Profiles](connection-profiles.md).

**Answers are wrong or it wanders.** The model is probably too small for tool use. Switch to a stronger model from the model picker. The conversation carries over.

**I cannot turn off the Writing Assistant.** The mode is set when a conversation starts. Open a new conversation from the list.

**The Console cannot save a file it wrote.** In a Writing Assistant conversation it cannot write to stores. Use **Save to a document store** on the output card. In an ordinary conversation it can write, so ask it to.

**`@Brahma` in a chat says no answerer was found.** The character asking does not have system transparency, or you have a character of your own named Brahma. A character of that name always takes priority.

**An image attachment is described instead of shown.** The chosen model cannot see images. Switch to one that can.

## In-Chat Navigation

To direct the user to the home page (the floating Console button sits at the bottom left of every page, and **Conversations** then **Console** opens it as a workspace tab):

`help_navigate(url: "/")`

To take the user straight to the Console's settings (the turn cap and the engine for `@Brahma` in the Salon):

`help_navigate(url: "/settings?section=brahma-console")`

## Related Pages

- [Help Chat](help-chat.md) — The help character, by contrast
- [The Rail and Its Menus](navigation.md) — Where the Console menu entry lives
- [Connection Profiles](connection-profiles.md) — Set up the models the Console can use
- [The Scriptorium](mount-points.md) — The document stores the Console can read and write
- [Carina](carina.md) — Reaching the Console by name (`@Brahma`) from a Salon chat
- [Project Settings](project-settings.md) — A project's own engine for `@Brahma`
- [The Tabbed Workspace](tabbed-workspace.md) — Using the Console as a tab
