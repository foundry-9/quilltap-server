---
url: /
---

# Homepage

> **[Open this page in Quilltap](/)**

The homepage is the first screen you see when Quilltap opens. It greets you, offers buttons for starting new things, and shows the conversations, characters and projects you are most likely to want next. Use it to jump back into a chat, begin a new one with a favorite character, or open a project. To return to it at any time, click **Home** at the top of the left rail.

The page is a stack of bands, one under another. Each band is as tall as its contents. If the page is longer than your window, it scrolls.

## The Greeting and Quick Actions

The top line greets you by name: "Welcome back, *name*!" It reads "Welcome to Quilltap, *name*!" while you have no recent conversations. The name is the one you entered during setup. You can change it from your profile: open the **Profile** menu (your picture at the bottom of the rail) and choose **Profile**.

Four buttons sit next to the greeting. On a narrow window they use shorter labels.

- **Start a Chat** opens the new-chat screen, where you choose characters and a connection profile.
- **Start Autonomous Room** opens the same screen set up for an autonomous room: a conversation between characters that runs on its own, on a schedule or on demand. See [Autonomous Rooms](autonomous-rooms.md).
- **New Project** asks for a name and description and creates a project, which keeps related chats and files together. See [Projects](projects.md).
- **Generate Image** opens the image generator, which makes pictures outside any chat. See [Generate Image](generate-image.md).

## Where You Left Off

The first card is the conversation you used most recently. It shows:

- a picture: the chat's story background if it has one, and otherwise the portraits of the characters in it
- the title, in full
- who is in the chat, and the project it belongs to, if any
- one or two lines on where things stand, taken from the chat's running summary. This line appears once the chat has been going long enough to have a summary.
- when it was last active
- a **Resume** button that takes you back into the chat
- the number of messages, and a small asterisk if the chat is not in the default moderation state (see "The Asterisk" below)

If you use Quick-hide to keep certain chats out of sight, this card follows the rule. It shows the most recent chat that is not hidden. See [Quick-Hide](quick-hide.md).

## Recent Conversations

Next to the resume card is a list of the six conversations before it. Each row shows a picture, the full title (up to two lines), the characters, the project, when the chat was last active, and the number of messages. Click a row to open that chat. Click **View all** to see every chat in the Salon (Quilltap's chat screen).

If you have only one conversation, you see the resume card alone. If you have none, the band shows a **Start your first chat** button.

## The Asterisk on a Conversation

A small asterisk after the message count means the chat has left the default moderation state. Moderation here is about what happens when a model refuses a request. This is the job of the Concierge, the feature that can retry a refused reply on a different, less restrictive model. A chat in the usual state, **Moderated**, shows no asterisk.

- A **red** asterisk means the chat is **Unmoderated**. It goes straight to the uncensored model. Either the Concierge moved it there after repeated refusals, or you switched it yourself.
- A **grey** asterisk means the chat is **Locked**. It only ever uses the usual models, and a refusal stands.

Rest the pointer on the asterisk to read the reason and where to change it. See [The Concierge](the-concierge.md).

## The Company

This band is a wall of character portraits, two rows deep (three rows when the window is narrow). Favorites come first, each with a small star. Then come the characters you have chatted with most, and the rest in alphabetical order, ignoring capitals and a leading "The". Characters that you play yourself and characters marked as NPCs are not shown.

- **Click a portrait** to start a new chat with that character.
- **Rest the pointer on a portrait**, or reach it with the **Tab** key, to open a small card. It shows:
  - the character's title
  - the full name of the connection profile (the saved model settings) they use. Rest the pointer on it to see the provider and model.
  - a badge for each group the character belongs to. Rest the pointer on a badge to read the group's description, or click it to open the group. If there are more than six, a **+** badge lists the rest and opens the character's page.
  - **Under way**: the character's progressions (spans of time such as a recharge or a journey) that have started and not yet ended. Each has a bar and how far along it is out of its whole length, such as "18/39 weeks". One with no end has no bar and shows only the time since it began, such as "3 years". Rest the pointer on one to see its start and end dates (for one with no end, only the date it began). Private progressions are listed too, marked with a lock, because only you see the home page. If more than three are under way, **and N more under way** opens the progressions on the character's page.
  - two links: **Resume** (followed by the title of the latest chat with them, if there is one) and **Open** (followed by the character's name and "page"), which opens the character's page in Aurora (the characters area).

  Press **Escape** to close the card. Near the edge of the window, the card moves so that all of it stays on screen.
- The last tile on the wall leads to your full roster. It is labeled with the total, such as "All 12", or "Everyone" when some characters are hidden from the wall. **View all** at the top of the band goes to the same place.

If you have no characters yet, the band says so and links to the Aurora page, where you can create one. The wall holds up to 48 characters.

## Projects

At the bottom is a shelf of projects, most recently active first, up to 12. Each tile shows the project name, how many chats it holds, and when it last had activity. Click a tile to open the project. Click the small chat button at the end of a tile to start a new chat inside that project. Rest the pointer on a tile to read the project's description. **View all** opens the full list.

If you have no projects, the shelf does not appear. Click **New Project** to create one.

## Background Picture

If you turn on **Dynamic Backgrounds** in **Settings** under **Appearance**, the homepage shows a changing collage of your own generated pictures behind the bands. It is off by default. See [Dynamic Backgrounds](dynamic-backgrounds.md).

## Layout Tips

- The **width toggle** at the top right of the page switches between a narrower and a wider layout. A wider page fits more portraits in each row. See [Width Toggle](width-toggle.md).
- When the workspace is split into panes, each band adjusts to the width of its own pane. In a narrow pane the resume card stacks above the recent conversations. See [The Tabbed Workspace](tabbed-workspace.md).
- Use the search bar at the top to find a chat, character or file from anywhere. See [Search Bar](search.md).

## If Something Goes Wrong

### The homepage shows no recent chats, but I have some

Quick-hide may be hiding them. Open the eye button at the foot of the left rail and check which tags are hidden. If the page says "The home parlour could not be readied just now," reload it.

### A character is missing from The Company

The wall skips NPCs and characters you control yourself. If you have more characters than fit, the last tile leads to the full list.

### The greeting shows the wrong name

Open the **Profile** menu at the bottom of the rail, choose **Profile**, and set your name there. See [Profile](profile.md). A brand-new instance may greet you by a placeholder name until you do.

### New to Quilltap and not sure where to begin

Follow [Getting Started with Quilltap](startup-wizard.md). After setup, click a character's portrait to start your first chat.

## In-Chat Navigation

Characters with help tools enabled can take you to the homepage:

`help_navigate(url: "/")`

## Related Pages

- [Getting Started with Quilltap](startup-wizard.md) — First-run setup and your first chat
- [The Rail and Its Menus](navigation.md) — The left rail and its menus
- [Chats Overview](chats.md) — Working in a conversation
- [Characters Overview](characters.md) — Creating and managing characters
- [Projects](projects.md) — Keeping related work together
- [Width Toggle](width-toggle.md) — Changing the page width
