---
url: *
---

# Dialogs, Confirmations and Messages

> **[Open this page in Quilltap](/)**

Quilltap uses three kinds of pop-up. A dialog is a window that opens over the page so you can fill in a form or make a choice. A confirmation is a small dialog that asks before Quilltap does something, such as deleting a chat. A message is a short note that appears in the corner of the screen to tell you something happened. This page explains how each one works, how to close it, and how Quilltap keeps you from losing work you have typed.

## Where a dialog opens

In the workspace, a dialog covers only the pane it was opened from. A pane is one side of the workspace when you split it in two; see [The Tabbed Workspace](tabbed-workspace.md). The dialog sits below that pane's tab strip, with the rest of the pane darkened behind it. The other pane, both tab strips and the rail stay visible, and you can keep using them. A chat in the other pane keeps replying while the dialog is open.

- A dialog you open from inside a tab, such as **New Chat** from a chat or a character's page, or an editor in the Wardrobe, opens over that tab's pane.
- A dialog you open from the rail, the search bar at the top or a keyboard shortcut opens over the pane you are working in: the pane that holds the cursor, or else the pane you used last. It stays over that pane when you switch the pane to another tab.
- A confirmation opens over the pane where you asked for it.
- When you switch the pane to a different tab, a dialog that you opened from the tab you left is hidden. Switch back to that tab and the dialog opens again, but anything you had typed into it may be gone. Finish or save your work in a dialog before you switch tabs.
- When the workspace is a single pane, a dialog covers that pane, not the whole window.
- If a pane closes while a dialog is open in it (for example, you close its last tab), a dialog that belonged to a closed tab closes with it, and any other dialog moves to the pane that is left. A confirmation that was waiting there is closed, as if you had chosen **Cancel**.
- While a dialog covers the pane in front, the buttons that belong to that pane's tab in the toolbar at the top of the window are dimmed and do nothing. They work again when the dialog closes.

Some things still cover the whole window: the full-screen picture viewers, and any dialog opened from one of them; the floating windows (Help, the Brahma Console and the chat's mail, announcement, Inform and voice windows), which float over everything and can be moved; and the screens you see before Quilltap is ready, such as first-run setup and the unlock screen.

## How to close a dialog

Most dialogs can be closed in several ways:

- Click the dialog's own **Cancel** button, or its **Close** button (an X in the top corner) when it has one.
- Press the Escape key.
- Click anywhere outside the dialog, on the darkened area around it.

**Cancel** always closes the dialog without saving. Anything you typed in it is discarded.

While some dialogs are busy, for example while they are saving or creating something, Escape, **Close** and outside clicks do nothing. Wait for the work to finish.

When one dialog opens on top of another, Escape and outside clicks only affect the one on top.

When dialogs are open in both panes, each pane has its own. Escape closes the top dialog in the pane that holds the cursor. If the cursor is not in either pane, for example in the search bar at the top or on the rail, Escape closes no dialog; click inside the dialog first. Clicking the darkened area of a pane closes that pane's top dialog. Clicking in the other pane, on a tab strip or on the rail closes nothing.

## Dialogs that keep your unsaved work

Some dialogs are where you write or edit something. Once you have changed something in one of them, it protects your changes from an accidental close:

- Clicking outside the dialog does nothing. A stray click cannot throw away what you typed.
- Pressing Escape, or clicking the **Close** button in the corner, asks first. See the next section.
- Clicking the dialog's own **Cancel** button still closes it straight away and discards your changes. Cancel is treated as a deliberate choice.

If you have not changed anything yet, these dialogs close the usual way, including on an outside click.

These dialogs work this way:

- **Create Prompt** and **Edit Prompt** for a character's system prompts (the instructions that shape how a character speaks), on the character's page.
- **Create Prompt** and **Edit Prompt** on the **Prompts** card in Settings.
- **Create Connection Profile** and **Edit Connection Profile**. A connection profile is a saved choice of AI provider and model. A provider picked for you when the dialog opens does not count as a change.
- **New Subprompt** and **Edit Subprompt**.
- The progression editor and the `metadata.json` editor, on a character's page.
- The editors for an Atlas entry, an Inventory object and a disguise.
- **New scenario** and **Edit scenario** on a project's, a group's or the general scenarios shelf.
- **The Host sets the scene** (the Scenario Builder), until the scene is used or saved as a scenario.
- **Draft an entry from the lore**, in the Atlas.
- **Add scenario** and **Edit scenario** on a character's page.
- **New Wardrobe Item** and **Edit Wardrobe Item**.
- **Whisper to** a character, in a chat.
- **Create Ad-hoc NPC**, in a chat.
- **Create Project**.
- **Create Group**, on the Characters page.
- **Describe**, which opens from **Edit description…** in a file's **⋮** menu.
- **Create Template** and **Edit Template** on the **Roleplay Templates** card in Settings.
- **Import from Image** and **Import from Instructions**, in the Wardrobe. A picture you have chosen counts as a change, and so does a design you have not imported yet.

Other dialogs close on Escape and on an outside click as described above. A few, such as **New Chat**, never close on an outside click, even when you have not changed anything.

## The Discard changes question

When you press Escape or click **Close** in a dialog that has unsaved changes, Quilltap asks whether to throw them away. The question has two buttons:

- **Keep editing** closes the question and returns you to the dialog with your changes in place. This button is selected when the question opens, so pressing Enter or Space keeps your work.
- **Discard changes** (the red button) closes the dialog and throws your changes away. They cannot be recovered.

Pressing Escape again, or clicking outside the question, is the same as **Keep editing**.

## Confirmations

Before some actions, Quilltap shows a confirmation that describes what is about to happen. Read it, then choose.

Every confirmation for something that deletes, removes, discards or replaces your data looks the same:

- The button that goes ahead is red and says what it does, such as **Delete chat**, **Delete message**, **Remove from chat**, **Discard changes** or **Replace all**. No delete confirmation has a button that just says **Confirm** or **OK**. When a delete takes more than one thing, the button counts it, such as **Delete all 3 swipes** for a message with several versions, or **Delete character and 3 chats** when you choose to delete a character's chats with them.
- **Cancel** is selected when the confirmation opens, so pressing Enter or Space cancels instead of deleting. A few confirmations name the safe button differently, such as **Keep editing** or **Back**.
- Red is used only for the button that actually deletes. The button you click to start a delete, such as a trash icon on a card or a **Delete** button on a row, is plain. It only opens the confirmation.

Some confirmations open as a small box next to the button you clicked instead of in the middle of the screen. Examples are the **Delete** buttons on profiles, API keys, templates and tags in Settings, and the trash icons on a character's prompts, subprompts, progressions and scenarios. They work the same way: a red button that names what goes, with **Cancel** selected.

Confirmations for actions that do not delete anything have a button that names the action, such as **Save anyway** or **Detach**. These buttons are not red.

Pressing Escape or clicking outside a confirmation always cancels it. Nothing happens unless you click the button that goes ahead.

## Deleting is permanent

Quilltap has no Trash and no Undo for deletions. When you confirm a delete, the item is removed for good. If you might want something later, export it or keep a backup before you delete it. See [Backup & Restore](system-backup-restore.md).

## Messages in the corner

Short messages appear in the bottom-right corner of the screen. In a chat they sit above the message box, so they never cover the **Send** button. They say that something worked ("Subprompt created"), that something needs your attention, or that something failed. Errors are shown in a different color from success messages. They do not block the page.

How long a message stays depends on its kind:

| Kind | Stays for |
|---|---|
| Success | about 4 seconds |
| Information | about 5 seconds |
| Warning | about 8 seconds |
| Error | until you close it |

A few messages stay longer than their kind's usual time because they have more to say.

Every message has a **Dismiss** button (an X) that closes it at once. While your pointer is over the messages, or while you have tabbed into one with the keyboard, none of them close on their own. They carry on counting down when you move away.

Some messages have a button that helps you recover. Clicking it does the thing it names and closes the message:

- **Retry** tries a failed action again, for example when adding a character to the turn queue or closing a document did not work.
- **Open settings** opens the **Appearance** card in Settings, on the message that says your chosen theme could not be used.
- **Open Tasks Queue** opens the **Tasks Queue** card in Settings, on messages that say work was queued, such as a new story background, an avatar or a conversation rendering.

No message offers to undo a delete. The **Deleting is permanent** section above explains why.

If the same message appears again while it is still showing, Quilltap does not show a second copy. The one already showing starts its time over. Some error messages belong to one action, such as **Preview** in the Wardrobe dialog. If you try that action again and it fails again, the new error replaces the old one. If it works, the old error closes by itself. At most three messages show at once. When a fourth arrives, the oldest one that would close on its own goes first. If every message showing is an error, the oldest error goes.

If you use a screen reader, it reads each message aloud when it appears. Error messages are read immediately; others are read when the screen reader finishes what it is saying.

When a reply in a chat fails, the reason also stays in the chat, under your message, next to the **Resend** button. See the **Resend your message** section of [Message Actions](chat-message-actions.md).

## If something goes wrong

**I clicked outside a dialog and nothing happened.** The dialog has unsaved changes and is protecting them. Click **Cancel** to throw them away, or save them.

**I pressed Escape and a question appeared.** You have unsaved changes. Choose **Keep editing** to go back to them, or **Discard changes** to close without saving.

**A dialog will not close with Escape or Close.** It is probably busy saving or creating something. Wait for it to finish. Escape also does nothing while the cursor is outside the dialog's pane, for example in the search bar or on the rail: click inside the dialog first, then press Escape.

**A dialog I opened has disappeared.** It belongs to a tab that is no longer in front. Click that tab in its pane's tab strip and the dialog comes back, though text you had typed into it may be gone. On a narrow screen it may be in the other pane: press **Other pane** at the end of the tab strip.

**The toolbar buttons at the top are dimmed.** A dialog is open over the pane in front. Close it, and the buttons work again.

**A dialog only covers half the screen.** It covers the pane it was opened from. That is on purpose, so you can keep using the other pane. Make the pane wider by dragging the divider, or move everything into one pane.

**A message disappeared before I could read it.** Success and information messages close after a few seconds; error messages stay until you close them. To keep a message on screen while you read it, move your pointer over it. If a reply in a chat failed, the reason is also under your message in the chat.

**There are too many messages in the corner.** Click the X on each to close it. Errors stay until you do. At most three show at a time.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/")`

## Related Pages

- [The Rail and Its Menus](navigation.md) — finding your way around Quilltap
- [The Tabbed Workspace](tabbed-workspace.md) — tabs, and splitting the workspace into two panes
- [Character System Prompts](character-system-prompts.md) — the Create Prompt and Edit Prompt dialogs for a character
- [Projects Overview](projects.md) — creating a project
- [Backup & Restore](system-backup-restore.md) — keeping a copy before you delete things
