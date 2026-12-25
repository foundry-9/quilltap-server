---
url: *
---

# Quick-Hide

> **[Open this page in Quilltap](/)**

Quick-hide lets you hide parts of Quilltap with one click, and bring them back with another. You can hide characters and chats by tag, hide chats that use the uncensored route, show or hide autonomous rooms, and hide every picture in the Salon (Quilltap's chat screen). Nothing is deleted. Use it to keep a long list focused, or to keep a conversation private when someone might see your screen.

## Open the Quick-Hide Menu

The Quick-hide button is the eye icon near the bottom of the rail, the vertical strip of buttons on the left. It sits between **Help** and **Settings**. Click it to open the **Quick-hide** menu.

- An open eye means nothing is hidden.
- A crossed-out eye means something is hidden. The button's tooltip says "Quick-hide (some things are hidden)".

The menu has up to two parts: **Quick Hide Tags** and **Content Filters**. The **Quick Hide Tags** part only appears when you have turned quick-hide on for at least one tag.

## Hide Characters and Chats by Tag

A tag is a label you attach to characters or chats. Quick-hide can hide everything that carries a certain tag. You pick which tags appear in the menu.

### Make a Tag Available

1. Open **Settings**.
2. Open the **Appearance** group and choose the **Tags** card.
3. Under **Tag Appearance**, choose the tag in the **Tag** menu and click **Add Style**. A tag needs a style before it can have the quick-hide option.
4. On the tag's card, tick **Enable quick-hide button**. A message says the setting was saved.

The tag now appears under **Quick Hide Tags**. See Tag Customization and Tags for how to create and apply tags.

### Hide and Show a Tag

1. Open the **Quick-hide** menu.
2. Click the tag. A crossed-out eye means it is hidden. An open eye means it is showing.
3. Click it again to show it.

You can hide several tags at once. Each one works on its own.

## What Tag Hiding Affects

- **Characters.** A character with a hidden tag is removed from the Characters list (open **Characters** on the rail), from the characters on the home page, and from the roster on a project's **Characters** card. A hidden character's card on the home page also stops offering to resume a hidden conversation.
- **Chats.** A chat disappears from the chat list, the home page's recent conversations and "where you left off" card, a project's **Chats** section and a character's conversations tab when the chat has a hidden tag, or when any character in it has a hidden tag. One hidden character in a group chat is enough to hide the whole chat. When the newest conversation is hidden, the "where you left off" card shows the newest one that is still visible.
- **Pickers for starting chats.** Hidden characters are left out of the character suggestions when you start a chat.

Quick-hide does not touch connection profile lists or image profile lists.

## Content Filters

These switches are always in the menu.

### Dangerous Chats

Turning **Dangerous Chats** on hides every chat that is set to the uncensored route, from the chat list, from projects and from the home page. A chat is on that route when its Concierge setting is **Unmoderated**, whether Quilltap moved it there after refusals or you chose it yourself. A **Moderated** chat and a **Locked** chat stay visible. See The Concierge for what these settings mean.

### Show Autonomous Rooms

Autonomous rooms are private conversations between characters that run without you. By default they do not show in the Salon chat list. Turning on **Show Autonomous Rooms** adds them to the list. This switch adds things instead of hiding them. The default for these rooms is set by opening **Settings**, going to the **Games & Tools** group and finding the **Autonomous Rooms** card (**Default visibility**). See Autonomous Rooms.

### Salon Images

Turning on **Salon Images** hides pictures in the Salon, so a conversation can go on in words only. Pictures are shown by default. When the switch is on:

- The story background behind the chat, and its small thumbnail in the header, are removed. Your theme's plain background shows.
- Avatars in messages, beside the composer, in the participant sidebar and in the Salon's dialogs show an initial or a plain disc instead.
- The **Concepts Named** list shows icons instead of pictures, and the cards for Atlas entries leave the picture out.
- Attached images and images made by tools become a grey tile with a closed eye. Click the tile to open the image in the viewer.
- Images inside a message's text are replaced by the label "Image hidden".
- The photo gallery in the library file picker shows grey tiles. File names stay visible.
- Diagrams stay visible, because they are drawn on the page rather than shown as pictures. See Diagrams.

Images are hidden only in the Salon and the dialogs opened from it. Character pages, the wardrobe, the gallery and the image viewer still show pictures. Nothing is deleted or regenerated. Story backgrounds are still painted in the background and show again when you turn the switch off.

## Where Quick-Hide Settings Are Saved

Your choices are saved in the browser you are using. They stay after you close the tab or restart Quilltap, but they are not shared with other browsers or devices. If you clear your browser's site data, quick-hide goes back to showing everything. When a hidden tag is no longer a quick-hide tag, it stops hiding anything.

## Ideas for Using It

- Tag finished or inactive characters `archived` and hide that tag to keep your character list short.
- Tag characters by project or genre, and hide the ones you are not working on.
- Keep a `work-in-progress` tag on the characters you are developing and hide the rest.
- Turn on **Salon Images** on a shared screen, then turn it off again.

Quick-hide is temporary and reversible. To remove something for good, delete it. Quick-hide hides a whole category at once. To find one item, use search.

## Troubleshooting

### A tag is missing from the Quick-hide menu

The tag needs a style and the **Enable quick-hide button** tick in **Settings**, **Appearance**, **Tags**. See above.

### A chat or character is gone

Look at the Quick-hide button. If the eye is crossed out, something is hidden. Open the menu and click the hidden items to show them again. A chat is also hidden if any character in it has a hidden tag, or if it is on the uncensored route while **Dangerous Chats** is on.

### An autonomous room is not in my chat list

Turn on **Show Autonomous Rooms**, or change **Default visibility** for autonomous rooms in **Settings**.

### I turned on Salon Images but still see a picture

Only the Salon and the dialogs opened from it are covered. Other screens, such as a character's page, still show pictures.

### My choices disappeared

They are saved in the browser, so another browser, a private window or cleared site data starts fresh.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/")`

## Related Pages

- [Tags](tags.md) — Creating and applying tags
- [Tag Customization](tags-customization.md) — Tag styles and the quick-hide option
- [The Concierge](the-concierge.md) — Moderated, Unmoderated and Locked chats
- [Autonomous Rooms](autonomous-rooms.md) — Character-to-character rooms
- [Diagrams](diagrams.md) — Why diagrams stay visible
- [Project Characters](project-characters.md) — The project roster, which quick-hide also filters
