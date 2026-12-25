---
url: /workspace
---

# The Tabbed Workspace

> **[Open this page in Quilltap](/workspace)**

The Tabbed Workspace lets you keep several parts of Quilltap open at once as tabs, and split the screen into two side-by-side panes. For example, you can keep a chat running on the left while you read a character's page on the right. Switching tabs does not close anything: a chat that is still replying keeps replying in the background, and you keep your place.

## How it is laid out

- **Tabs** sit in a strip at the top of each pane. Each tab is one open screen: a chat, the Characters screen, a project, the Scriptorium (document stores), Settings, the Brahma Console and so on.
- **Panes.** The workspace starts as one pane that fills the window. You can split it into a **left** pane and a **right** pane, each with its own tabs and its own tab strip.
- **The Home tab** is the dashboard. When you close the last open tab, Quilltap opens a fresh Home tab so the workspace is never empty.
- **The rail** is the column of buttons at the left edge of the screen. It is how you open things. See [The Rail and Its Menus](navigation.md).

## Opening things

- **Open a screen from the rail.** Click a rail button, or open a menu and choose a row. The screen opens as a tab in the pane you used most recently. If it is already open, Quilltap brings that tab to the front instead of opening a second copy.
- **Open a conversation.** Starting or opening a chat puts it in its own tab. It keeps streaming while you look at other tabs. Your draft text and your scroll position are kept.
- **Open a character's page.** Click the character's name in a chat's header. The character's page opens in its own tab (each character has one) and your chat stays where it is.

## Tab names and the browser's title

Each tab is named after what it shows, so you can tell open chats apart at a glance:

- A chat tab shows the chat's title. A character's tab shows the character's name. A document tab shows the document's title, and a chat's terminal tab shows **Terminal:** and the chat's title.
- When you rename a chat or a character, or Quilltap gives a new chat its automatic title, the tab's name changes to match. Renaming a document changes its tab too.
- A tab opens with a general name, such as **Conversation** or **Character**, and switches to the real name as soon as the chat or character has loaded.
- Other screens are named like the menu row that opens them, with the feature's name after a dot where it has one: **Chats · The Salon**, **Projects · Prospero**, **Settings · The Foundry**, **Files**. See [The Rail and Its Menus](navigation.md).
- Long names are cut short on the tab. Point at a tab to see its full name.

Tab names are saved with your layout. After a reload, a chat's tab and its terminal tab show the chat's current title, even if you have not opened them yet. A character or document tab shows the name it had until you click it, and then it is brought up to date. Other screens, such as Settings or the Inventory, always show their current name.

The browser's own title (shown on the browser tab, in the window list and in your history) follows the tab in front: the tab's name followed by **— Quilltap**, for example "Tea at the Observatory — Quilltap". On the Home tab it is just **Quilltap**. When the workspace is split, the title follows the tab in front in the pane you used last. A chat that keeps running in a hidden tab does not change it.

## Moving, splitting and closing tabs

- **Reorder tabs** by dragging them along the strip.
- **Move a tab to the other pane** by dragging it onto that pane's tab strip.
- **Split the workspace** by dragging a tab while the workspace is a single pane. A drop area appears, labelled **Release here to split the workspace**. Drop the tab there, and it moves to a new right pane.
- **Resize the panes** by dragging the divider between them. Double-click the divider to return to an even split.
- **Rejoin the panes** by moving all the tabs back into one pane.
- **Close a tab** with the small X on its right. A document tab with unsaved changes saves them first. If the save is refused, the tab stays open with your changes still in it. This applies to the X, the **Delete** key (the **delete** key on a Mac) and the keyboard shortcut.

Your arrangement (which tabs are open, which pane they are in, their order and the split position) is remembered. It is saved in your browser for this instance, so a different browser or a different device starts with its own layout. If you run more than one instance at the same address (for example, one at a time on `localhost:3000`), each keeps its own layout. When the layout is restored, any chat tab whose chat no longer exists, because it was deleted or belongs to another instance, is closed.

## Dialogs in a split workspace

A dialog covers only the pane it was opened from, below that pane's tab strip. The other pane, both tab strips and the rail stay visible and usable, so you can read a chat in one pane while you fill in a form in the other. A chat in the other pane keeps replying.

- A dialog opened from a tab covers that tab's pane. If you switch that pane to another tab, the dialog is hidden; switch back and it opens again, though text you had typed into it may be gone.
- A dialog opened from the rail, the search bar or a keyboard shortcut covers the pane you are working in, and stays there when you switch that pane's tab.
- Each pane has its own dialogs. Escape closes the top dialog in the pane that holds the cursor; with the cursor on the rail or in the toolbar it closes none. Clicking in the other pane does not close anything.
- While a dialog covers the pane in front, that tab's buttons in the toolbar at the top are dimmed and do nothing until it closes.
- When a pane closes with a dialog open in it, a dialog that belonged to a closed tab closes with it, and any other dialog moves to the pane that is left. A waiting confirmation there is cancelled.
- On a narrow screen, where one pane shows at a time, a dialog in the hidden pane is hidden with it. Press **Other pane** to see it.
- The full-screen picture viewers and the floating windows (Help, the Brahma Console, and the chat's mail, announcement, Inform and voice windows) still cover or float over the whole window.

See the **Where a dialog opens** section of [Dialogs, Confirmations and Messages](dialogs-and-messages.md).

## Keyboard shortcuts

Shortcuts use **Ctrl+Alt** on Windows and Linux, and **Cmd+Option** on a Mac (Option is the key some Mac keyboards also label Alt). They do not work while you are typing in a text field, so they never interfere with the message box, and they wait while a dialog is open.

The letter, number, bracket and backslash shortcuts go by the key's position, not the character it types. That is why they work on a Mac, where holding Option changes the character a key types, and with keyboard layouts other than US English: press the key in the place where W, 1 to 9, [, ] or \\ sits on a US keyboard.

| Keys | What it does |
|---|---|
| Ctrl + Alt (Cmd + Option on a Mac) + ] or [ | Go to the next or previous tab in the pane you last used. It wraps around at the ends. |
| Ctrl + Alt (Cmd + Option) + 1 to 9 | Go to the first through ninth tab in that pane. |
| Ctrl + Alt (Cmd + Option) + W | Close the current tab (with the same save-first safety as the X). |
| Ctrl + Alt (Cmd + Option) + \\ | Split the workspace by moving the current tab to a new right pane, or rejoin the panes if already split. Splitting needs at least two tabs in the pane, so one is left behind. |

Earlier versions used the Right and Left arrows instead of ] and [ to step through tabs. The arrows still work in the Quilltap desktop app, but in a web browser Cmd + Option + arrows (Mac) switch the browser's own tabs, and on many Linux desktops Ctrl + Alt + arrows switch workspaces. The full list of shortcuts, including the older ones, is in [Keyboard Shortcuts](keyboard-shortcuts.md). Press **?** outside a text field to see it inside Quilltap.

The tab strip also works from the keyboard. Press **Tab** to focus the strip, which puts the focus on the current tab. Then use **Left** and **Right** arrows to move along the tabs (they wrap around), **Home** and **End** to jump to the first and last tab, and **Delete** or **Backspace** to close the focused tab. On a Mac, the key labelled **delete** closes the tab. The X button is for mouse use only. If many tabs fill a strip, it scrolls to keep the current tab visible.

## Tabs refresh when you return to them

When you bring a tab back to the front, many screens quietly reload their data so they are not out of date. The Home tab recounts your chats, projects and characters. The Characters screen picks up renamed characters. Project pages, the Scriptorium, Files, Photos and similar screens do the same. The refresh happens behind the page, so nothing flickers or disappears.

These are left alone, so a refresh never interrupts live work: chats, terminals, documents you are editing, the Brahma Console, the character creation form and the setup wizard. A form you are partway through keeps everything you have typed. A chat tab keeps itself current the whole time it is open, so a reply that arrived while you were elsewhere is already there. See [Chats](chats.md).

## Chats and their companion tabs

A chat can have companion tabs that are linked to it:

- **The terminal** (see [Ariel](ariel.md)). A live command line for the chat.
- **Documents** (Document Mode). A full editor for a working document. You can have several documents open at once, each in its own tab. The **Open Document** button in the chat's message toolbar is always available, so you can open another whenever you need to. Each document keeps its own place and unsaved changes, and saves independently. Closing a document's tab closes only that document.

A new document tab opens in the pane opposite its chat, so the chat stays in view beside it. If the workspace is not split, opening a document splits it, with the chat on the left and the document on the right. If the chat is already in the right pane, the document opens on the left. This applies whether you open the document or a character opens it with `doc_open_document`. You can drag the tab to the other pane afterwards; the terminal tab still opens where you are working. Drag a companion tab to the other pane to put it beside its chat. Closing the chat's tab also closes its companions. When you close a companion tab that is in front, its chat comes to the front if it is in the same pane; otherwise the tab next to it does. When you reopen a chat, every document you had open returns to its own tab, except any whose file has since been deleted.

When a character uses `doc_focus` to point out a passage, it knows which of your open documents to use. If it names a line number, that is the line in the file as written, counted from 1 and including any frontmatter (the block of settings at the top of a Markdown file). The pane goes to the same place whether the document is open as formatted Markdown, or as JSON or CSS in the code editor. If the character names both a passage and a line number, the passage wins and the line number is only a fallback.

## Opening a document without a chat

You can edit a document with no chat attached.

1. Open **Library** and choose **Open Document…**. The same **Open Document** dialog as in the chat toolbar appears. With no chat to limit it, it searches everywhere: every character vault (the document store Quilltap keeps for each character), every document store, Quilltap General, and your recent documents from all chats.
2. Choose a document, or start a new blank one.
3. It opens as a standalone document tab.

The editor is the same as in a chat: formatted or source Markdown, autosave, renaming by clicking the title, and a delete button in the document's toolbar that deletes the file. The difference is that no chat is attached, so the Librarian posts no announcements and no character is told when you open, edit, rename or delete the document. Saving is just as safe. Text typed while a save is under way is saved right after it. If a save is refused, the tab will not close or rename until your changes are saved.

If you pick a file that is already open, its existing tab comes to the front rather than opening a copy. Standalone document tabs are remembered between visits and reopen their files. Each document you open this way is added to the recent documents list used by the dialog.

## One pane at a time on a narrow screen

When the window is narrower than 640 pixels (most phones, or a desktop window made very narrow), there is no room for two panes side by side. If the workspace is split, Quilltap shows one pane at a time: the pane you used last, with its tab strip.

- The end of the tab strip has a button that reads **Other pane** and how many tabs that pane holds, for example **Other pane · 3 tabs**. Press it to show the other pane instead. The browser's title and address follow the pane you switch to.
- The hidden pane is not closed. Its tabs stay open, and a chat that is replying there keeps replying.
- Your split is not changed. Widen the window past 640 pixels and both panes come back side by side, as they were.
- You cannot drag a tab to the other pane while only one pane shows. Widen the window to move tabs between panes.

On a narrow screen the rail is folded into a drawer behind the **Menu** button. See [The Rail and Its Menus](navigation.md).

## Chat sidebar in a narrow pane

When a chat is squeezed into a narrow pane (under about 640 pixels wide), its sidebar shrinks to a thin strip of avatars. Open it and the sidebar floats over the chat as an overlay. Click anywhere outside it, or press **Escape**, to return it to a strip. Give the pane more room and the sidebar goes back to its normal fixed place.

A narrow pane also gets the chat's narrow layout: each message's portrait and name sit above the message, and the composer's tool buttons move behind one **Tools** button. When the whole window is narrower than 640 pixels, as on a phone, the strip is replaced by a **Participants** button in the toolbar. See [Chats Overview](chats.md) and [Chat Sidebar](chat-participants.md).

## The address bar

The browser's address bar shows a link to the tab in front. It changes as you switch tabs, without reloading anything, so a chat that is replying keeps replying. For example:

- a chat: `/workspace?open=salon&chatId=…`
- a Settings card: `/workspace?open=settings&section=…`
- a character's page, open at one section: `/workspace?open=character&characterId=…&section=…`
- a document opened without a chat: `/workspace?open=document-standalone&scope=…&filePath=…`
- the Home tab: `/workspace?open=home`

When the workspace is split, the address follows the tab in front in the pane you used last.

The address names the tab and the place it was opened at. Moving around inside the tab does not change it: if you open a character's page at one section and then click another section, or open Settings at one card and then go to another card, the address still names the section or card you opened it at.

What you can do with it:

- **Reload.** Your tabs come back as they were, and the tab the address names is brought to the front.
- **Copy the address** into a bookmark, another browser window or another browser. Opening it brings up that tab. In another browser, the tab opens beside that browser's own saved tabs.
- **Back and Forward** do not switch tabs. Switching tabs adds no step to the browser's history. If Back lands on an earlier step inside the workspace, or brings you back to Quilltap from another site, the tab in front stays where it is and the address goes back to naming it.

A new blank document that has not been saved yet has no address of its own, so the address bar shows just `/workspace` while it is in front.

## Old links and bookmarks

Every address from before the workspace still works, and each now opens in the workspace. A bookmark to a chat, project, document store, character page or the chat list (`/salon`) opens the right tab, already showing the item you bookmarked. The address for starting a new chat (`/salon/new`) opens the **New Chat** dialog over the workspace. An old full-page terminal address opens the chat and its terminal side by side as tabs.

## Help and the Wardrobe

Help stays a floating window so it can follow you from tab to tab and take you to the right page. The Wardrobe opens as a full tab when you open it from the rail, for browsing and editing. When you open it from inside a chat, it keeps its dialog form so it can change what that character is wearing now; the dialog covers the chat's pane.

## Themes

The workspace follows your theme. Tabs, dividers and drop areas use the active theme's colors.

## If something goes wrong

**A tab I opened is not visible.** It may be in the other pane. Look at both tab strips. Opening a screen from the rail uses the pane you used last.

**The workspace is all one pane and I want two.** Drag a tab to start a split, or press Ctrl + Alt + \\ (Cmd + Option + \\ on a Mac) with at least two tabs open.

**The other pane is empty.** Drag a tab across, or open something from the rail. Moving all tabs out of a pane rejoins the panes.

**On a phone I only see one pane.** The window is narrower than 640 pixels, so only one pane of a split shows. Press **Other pane** at the end of the tab strip to switch, or widen the window to see both.

**My tabs are different on another computer or browser.** The layout is stored per browser, not in your instance.

**A dialog covers only half the screen.** It covers the pane it was opened from, so the other pane stays usable. Drag the divider to give the pane more room.

**A dialog I opened has gone.** Its tab is no longer in front of its pane. Click that tab to bring the dialog back. Text you had typed into it may be gone.

**A message says the front desk is not answering.** The Quilltap server returned an error, for example because it is restarting behind a proxy. Your tabs and anything you have typed stay on the screen. Quilltap tries again every five seconds, and the message goes away when the server answers. Until then, saving and sending may fail.

**A message says something "could not be refreshed just now".** Quilltap could not read the latest version of a list or page from the server, so you are looking at the last copy it read. What you have typed is kept. The message closes after a few seconds, or as soon as the next read works.

**A tab will not close.** It is a document with changes that could not be saved. Fix the problem (such as a file you no longer have access to) and close it again. Your text stays in the tab until it is saved.

**A keyboard shortcut does nothing.** Shortcuts are turned off while the cursor is in a text field or a dialog is open. Click outside the field first. Also check that you are holding Ctrl and Alt together (Cmd and Option on a Mac). To step through tabs, use ] and [, not the arrow keys, in a web browser. See [Keyboard Shortcuts](keyboard-shortcuts.md).

**Every chat tab says "Conversation".** The tabs take their chats' titles when the workspace loads, whether or not you have opened them. If the titles cannot be read from the server, a tab keeps its saved name until you click it. If a chat has no title yet, its tab stays **Conversation** until Quilltap or you give it one.

**The browser's title or address names the wrong page.** Both follow the tab in front of the pane you used last. Click in the other pane to make it the one in front.

**A chat tab seems stuck behind another.** Each tab stays running while hidden. Switch back to it to see its latest state. Chat tabs update continuously.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/workspace")`

## Related Pages

- [The Rail and Its Menus](navigation.md) — The rail, and what each menu opens
- [Ariel](ariel.md) — Terminals in a chat, including Terminal Mode
- [Brahma Console](brahma-console.md) — The Console as a tab or a floating window
- [Chats](chats.md) — How a chat keeps itself current in a background tab
- [Keyboard Shortcuts](keyboard-shortcuts.md) — Every shortcut in one list
- [Dialogs, Confirmations and Messages](dialogs-and-messages.md) — How dialogs open and close
