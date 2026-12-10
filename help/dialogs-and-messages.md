---
url: *
---

# Dialogs, Confirmations and Messages

> **[Open this page in Quilltap](/)**

Quilltap uses three kinds of pop-up. A dialog is a window that opens over the page so you can fill in a form or make a choice. A confirmation is a small dialog that asks before Quilltap does something, such as deleting a chat. A message is a short note that appears in the corner of the screen to tell you something happened. This page explains how each one works, how to close it, and how Quilltap keeps you from losing work you have typed.

## How to close a dialog

Most dialogs can be closed in several ways:

- Click the dialog's own **Cancel** button, or its **Close** button (an X in the top corner) when it has one.
- Press the Escape key.
- Click anywhere outside the dialog, on the darkened area around it.

**Cancel** always closes the dialog without saving. Anything you typed in it is discarded.

While some dialogs are busy, for example while they are saving or creating something, Escape, **Close** and outside clicks do nothing. Wait for the work to finish.

When one dialog opens on top of another, Escape and outside clicks only affect the one on top.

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
- **Add scenario** and **Edit scenario** on a character's page.
- **New Wardrobe Item** and **Edit Wardrobe Item**.
- **Whisper to** a character, in a chat.
- **Create Ad-hoc NPC**, in a chat.
- **Create Project**.

Other dialogs close on Escape and on an outside click as described above. A few, such as the roleplay template form in Settings, ignore outside clicks but close on Escape without asking.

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

Short messages appear in the bottom-right corner of the screen. They say that something worked ("Subprompt created"), that something needs your attention, or that something failed. Errors are shown in a different color from success messages.

Most messages disappear on their own after about three seconds. A few stay longer. They do not need a click, and they do not block the page.

If you use a screen reader, it reads each message aloud when it appears. Error messages are read immediately; others are read when the screen reader finishes what it is saying.

## If something goes wrong

**I clicked outside a dialog and nothing happened.** The dialog has unsaved changes and is protecting them. Click **Cancel** to throw them away, or save them.

**I pressed Escape and a question appeared.** You have unsaved changes. Choose **Keep editing** to go back to them, or **Discard changes** to close without saving.

**A dialog will not close with Escape or Close.** It is probably busy saving or creating something. Wait for it to finish.

**A message disappeared before I could read it.** Most messages show for about three seconds. If the action failed, the dialog or page usually still shows the problem, or you can try the action again.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/")`

## Related Pages

- [The Rail and Its Menus](navigation.md) — finding your way around Quilltap
- [Character System Prompts](character-system-prompts.md) — the Create Prompt and Edit Prompt dialogs for a character
- [Projects Overview](projects.md) — creating a project
- [Backup & Restore](system-backup-restore.md) — keeping a copy before you delete things
