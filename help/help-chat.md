---
title: Help Chat
url: /
tags: [help, chat, assistant, navigation, tools]
---

# Help Chat

> **[Open this page in Quilltap](/)**

The Help dialog is where you read Quilltap's built-in documentation and ask questions about the program. It has two tabs. **Guide** is a searchable library of help pages. **Ask** lets you chat with a character that can search those pages, look at your settings, and take you to the right screen. The Help button is on every screen.

## How to Get Help the First Time

1. Click the **Help** button (the question mark on the rail).
2. To read, stay on the **Guide** tab. Type a word in **Search topics...**, or open a category and click a topic. The category for the screen you are on is already open.
3. To ask a question in your own words, click the **Ask** tab, type it in the box and send it. Lorian and Riya, the two characters that come with Quilltap, answer. They need a connection profile (a saved choice of AI provider and model) whose model can use tools. If the **Ask** tab says no help characters are available, see "Which Characters Can Help" below. If you have not set up a provider yet, start with the [AI Stack Setup Wizard](setup-wizard.md). The **Guide** works without one.

## Open Help

The **Help** button is a question mark near the bottom of the rail, the vertical strip of buttons on the left. It sits next to **Quick-hide** and **Settings**. Click it to open the **Help** dialog.

The dialog floats above the page, so you can read the help and see the screen it is about at the same time. You can drag it by its title, resize it, and it remembers its size and position in your browser. The tab you chose last is remembered until you close the browser tab or window. A question you typed in **Ask** but did not send is kept too: close the dialog and open it again, and the text is still in the box. It is kept until you reload the page.

### Help buttons on pages and cards

Many screens also have a smaller question-mark button beside their heading, for example **Characters · Aurora** or **Settings · The Foundry**, and every card on the Settings page has one at the right end of its title bar. Each opens the **Help** dialog on the **Guide** tab, already showing the help page for that screen or card. The arrow at the top of the page returns to the list of topics. If the dialog is already open, it switches to the **Guide** and shows that page. A question you were typing on the **Ask** tab stays there; click **Ask** to go back to it.

## The Guide Tab

The **Guide** tab lists every help page, grouped into categories such as Characters, Chats and Settings.

- **Context-aware.** The category for the screen you are on is already open.
- **Search.** The **Search topics...** box searches the text of every page, not only the titles. It starts searching after two characters. Matching topics are listed with the matching phrase under each. A page whose title matches ranks higher.
- **Welcome card.** If you have fewer than three chats, the top of the list shows links to starting guides: Getting Started with Quilltap, AI Stack Setup Wizard, Creating Characters and Chats Overview.
- **Reading.** Click a topic to read it in the dialog. Links to other help pages open in the dialog. A **Open this page in Quilltap** button at the top of a page takes you to the screen it describes.

## The Ask Tab

The **Ask** tab starts a conversation with a help character. It is a chat, but a simple one: you type messages and read answers. It has none of the Salon's other features, such as whispers, story backgrounds, attachments or the Chat Sidebar. You cannot attach a file or paste a screenshot here, so describe what you see in words.

### Start a Help Chat

1. Click **Ask**.
2. Under **Help Characters**, click the characters you want to answer. You can pick one or several. When you pick several, they answer in turn, and each sees what the ones before it said. The first time, Quilltap selects the first eligible character for you, and it remembers your choice in this browser.
3. Type your question in the box that says "What would you like help with?" and send it.

To start another conversation later, click the **+** button in the dialog's header while a help chat is open.

### Continue an Earlier Help Chat

Past conversations are listed under **Recent Help Chats**, with the number of messages in each. Click one to continue it. The character is told which screen you are on now. To delete one, click the trash button at the end of its row, then **Delete conversation**. **Cancel** keeps it. If the list cannot be loaded, an error with a **Retry** button takes its place.

## Which Characters Can Help

A character appears under **Help Characters** when both of these are true. Lorian and Riya normally qualify once they have a model to run on:

- **Help tools are on.** In the character's page, open **Chat Defaults**, find **Tools in a new chat** and set **Help tools** on. Quilltap's two built-in characters, Lorian and Riya, are made for this.
- **It has a tool-capable connection profile.** A connection profile is a saved choice of provider and model. The model must support tools (functions the model can call). Tool use must not be turned off for the profile. If the character has no default connection profile, any tool-capable profile you have counts.

The help character answers on its own default connection profile when that profile allows tools. Otherwise it uses your default connection profile, if that one allows tools, and failing that the first profile you have that allows tools. Lorian and Riya have no default profile of their own, so after the setup wizard they use the profile it made.

If you see "No connection profile can run the help character," none of your profiles allows tools. Add a connection profile in Settings, or tick **Allow tool use** on one you have (see [Connection Profiles](connection-profiles.md)), then send your question again.

If no character qualifies, the **Ask** tab says "No eligible help characters. Enable help tools on a character with a tool-capable connection profile." and the message box is disabled. The **Guide** tab still works.

### Stopping a Reply

To end a reply early, click **Stop**, the button that takes the place of **Send** while a help character is answering. What has been written so far is kept. A tool that is already running finishes, and no other one starts. Going back to the list of help chats, or starting another one, stops the reply too. Closing the dialog, reloading the page or losing your connection does not: the reply is finished, and it is in the help chat when you come back to it. If you come back while it is still being written, the help chat shows that, with **Stop**, and **Send** returns when the reply is done.

## What a Help Character Can Do

A help character has three tools:

- **`help_search`** searches the help pages and returns the most relevant sections.
- **`help_settings`** reads your instance's settings, such as connection profiles, themes and templates. It never shows API keys or other secrets, and it cannot change anything.
- **`help_navigate`** gives you a clickable button that opens a particular screen, including a particular settings card.

A help character may use several tools in one reply, for example searching twice and then checking your settings. It then answers in its own voice. When you ask a follow-up question, it can still use what its tools found earlier in the chat. Older results are shortened after a few replies, and it can look them up again; see "Keep tool results in full for (turns)" in [Connection Profiles](connection-profiles.md). Because it is an AI model, it can be wrong. If the answer matters, compare it with the Guide page it points to.

### Page-Aware Answers

The help character knows which screen you are on. It does not need you to explain where you are. If you switch screens while the dialog is open, it is told. In the tabbed workspace, the screen is the tab in front in the pane you last used.

### Navigation Buttons

When a character tells you to visit a screen, it can add a button, before its answer or together with it. Click it and Quilltap opens that screen as a tab in the workspace, or brings that tab to the front if it is already open. Other tabs keep running, so a reply still being written in another chat is not interrupted. If the destination needs a particular item, such as one character or one project, a small **Select a character** (or project or chat) list appears first. Pick the item and Quilltap opens it.

## Cost and Privacy

Each reply is a call to the help character's model, so on a paid provider it costs tokens (the pieces of text a model is billed by). The `help_settings` tool never returns API keys or other secrets.

## Tips for Better Answers

- Be specific. "How do I change a character's connection profile?" gets a better answer than "help with characters".
- Mention what you tried and what happened.
- Copy the exact wording of an error message into your question.
- Ask follow-up questions in the same chat.
- Return to an earlier help chat when the same problem comes back.

## Troubleshooting

### The Ask tab says there are no eligible characters

Turn on **Help tools** for a character, and make sure that character has a connection profile whose model supports tools. See Connection Profiles and Character Editing.

### The help character gives wrong or outdated advice

Open the Guide page it names. The Guide is the reference. If a model keeps getting something wrong, try a stronger model for your help character.

### The help character did not answer

If the character writes nothing at all, the **Ask** tab shows a message instead of an answer. Send your question again.

If the message says the character reached its output limit, the model used up its longest allowed reply before it wrote an answer or before it finished one. Anything it had already written stays in the conversation. Open the help character's connection profile, raise **Max Tokens** (or empty the box to use the provider's own limit), and ask again. A model that thinks at length before it answers needs more room. See [Connection Profiles](connection-profiles.md).

If the message says the line went dead, the provider ended the reply without saying why, which usually means the connection closed partway. What was already written stays in the conversation. Ask again.

### A notice says a help reply may be missing its ending

The provider ended the reply without saying why, which usually means the connection closed partway. The reply is saved as it arrived. If it breaks off, ask again. See [Connection Profiles](connection-profiles.md).

### A navigation button asks me to select something

The destination is for one specific character, project or chat. Choose the one you mean. The list has a filter box.

### The Guide search finds nothing

Try a different word. The search looks for the words you type in the page text and titles. Try a shorter phrase, or ask in the **Ask** tab.

## In-Chat Navigation

To direct the user to the rail where the help button lives:

`help_navigate(url: "/")`

## Related Pages

- [The Rail and Its Menus](navigation.md) — Where the Help button lives
- [Characters](characters.md) — Creating characters, including the help tools setting
- [Setup Wizard](setup-wizard.md) — Connecting a provider so a help character has a model
- [Connection Profiles](connection-profiles.md) — Choosing a provider and model for a character
- [Chats Overview](chats.md) — The Salon chat system
- [Using Tools](tools-usage.md) — Tools characters can use
