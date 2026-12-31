---
url: /settings?section=tags
---

# Tag Customization

> **[Open this page in Quilltap](/settings?section=tags)**

The **Tags** card in Settings is where you change how each tag looks, choose which tags appear in the quick-hide menu, and delete tags you no longer need. To add tags to characters and profiles, see [Tags](tags.md).

## Open the Tags card

1. Choose **Settings** on the rail.
2. Open the **Appearance** group.
3. Open the **Tags** card.

The card has two parts: **Tag Appearance**, for styling, and **Tag Management**, a list of every tag with its usage and a Delete button. If you have no tags yet, both parts are empty. Tags are created when you add them to a character or connection profile.

## Style a tag

A tag with no style shows only its name, in gray. To give it a look:

1. In **Tag Appearance**, open the **Tag** menu and choose the tag. Only tags without a style are listed.
2. Choose **Add Style**. A card for that tag appears, with a live preview.
3. Adjust the options below.

Every change saves automatically, and a short message confirms it. There is no Save button. Color changes save after you stop dragging for half a second, or at once if you leave the Tags card, close or reload the page, or switch to another browser tab before then. The new look appears everywhere that tag is shown.

| Option | What it does |
|---|---|
| **Emoji** | An emoji shown before the tag name (up to 16 characters). Type or paste it, or type a colon and a name, such as `:fire`, and pick from the list that opens. It saves when you leave the field or press Enter. |
| **SVG** | A small picture drawn in place of the emoji. Paste SVG code into the box, or choose **Choose file…** to load a `.svg` file from your computer. It saves when you leave the box, choose a file, or choose **Clear**. See "Using an SVG icon" below. |
| **Show icon only** | Shows only the emoji or SVG, without the name, for a compact tag. Available once the tag has an emoji or an SVG. |
| **Bold**, **Italic**, **Strikethrough** | Text styling. You can combine them. Strikethrough suits an "archived" tag. |
| **Border + Font Color** | The color of the tag's text and border. |
| **Background Color** | The color behind the tag. |
| **Enable quick-hide button** | Puts this tag in the quick-hide menu. See below. |
| **Remove Style** | Returns the tag to the plain gray default. It does not delete the tag, and it does not turn off quick-hide, but the quick-hide checkbox is no longer shown until you add a style again. |

The defaults for a newly styled tag are dark gray text (`#1f2937`) on a light gray background (`#e5e7eb`).

The color controls are the standard color picker of your browser or operating system. To enter an exact color, use the hex field in that picker if it offers one.

### Typing an emoji by name

In the **Emoji** field, type a colon followed by at least two letters of an emoji's name, such as `:fi`. A list of matching emoji opens under the field. Use the up and down arrow keys to move through it and press Enter or Tab to pick one, or click it. Press Escape to close the list and keep what you typed. If you type the full name with a closing colon, such as `:fire:`, the emoji replaces it at once. These are the same names the chat composer uses, and they work here even if you have turned emoji shortcodes off for the composer.

You do not have to use an emoji: any short text up to 16 characters is kept as you typed it, such as `★` or `A`.

### Using an SVG icon

An SVG is a small drawing stored as text. When a tag has one, the tag shows the drawing instead of its emoji. The emoji is kept and is still used where only text can appear, such as a drop-down menu.

- The SVG can be at most 16 KB. The size meter under the preview shows how much you are using and turns red when you are over.
- When it saves, Quilltap removes anything that could run or load from elsewhere: scripts, styles, embedded web content, event handlers and links to outside files. What you see in the preview after saving is what is kept.
- An SVG drawn in a single color using `currentColor` (or with no color set) takes the tag's text color, so it matches the tag and the theme. The line under the preview says "Drawn in the text colour" for these. An SVG with its own colors keeps them.
- If the code is not an SVG, or is still over 16 KB after cleaning, a message under the box says so and the SVG is not saved.

### Choose colors that stay readable

- Keep strong contrast between text and background. Light backgrounds go with dark text, and dark backgrounds with light text.
- Check your tag in both a light and a dark theme. Colors you pick are fixed and do not change with the theme.
- Do not rely on color or emoji alone to mean something. Keep the name visible unless you are sure you will remember what the emoji means.
- A small palette of five to ten colors keeps your tags easy to scan.

## Quick-hide

Quick-hide lets you temporarily hide everything that carries a tag. When **Enable quick-hide button** is on for a tag, that tag is listed in the quick-hide menu. Choose **Quick-hide** on the rail to open it, then click a tag to hide or show it. The details are in [Quick-Hide](quick-hide.md).

- The checkbox is part of a tag's style card, so the tag must have a style first. If a tag you want in the menu is missing, add a style, then turn the checkbox on.
- Mark only broad grouping tags, such as "archived", "inactive" or a project name. Specific tags such as "dialogue" or "needs-review" would only clutter the menu.
- Which tags are currently hidden is stored in your browser.

## Delete a tag

**Tag Management** lists every tag in alphabetical order, ignoring capitals and a leading "The", with how many times it is used, or **Unused**. Usage counts characters, chats, connection profiles, image profiles, embedding profiles and files.

1. Find the tag and choose **Delete**.
2. A confirmation shows how many items the tag will be removed from.
3. Click **Delete tag** to go ahead, or **Cancel**.

Deleting a tag removes it from everything that carried it and permanently removes its style and quick-hide setting. Files in a frozen document store are cleaned up when you unfreeze the store; the tag is not shown on them until then, and the message after the delete names up to three of these stores and counts the rest. This cannot be undone. Deleting an unused tag affects nothing else.

## Rename a tag

The Tags card cannot rename a tag. To change a name, create a new tag with the name you want, add it to the same characters and profiles, then delete the old tag here. Settle on a naming convention before you create many tags.

## Example setups

### By genre

| Tag | Color | Emoji | Style | Quick-hide |
|---|---|---|---|---|
| fantasy | Purple | 🐉 | Bold | No |
| sci-fi | Blue | 🚀 | Bold | No |
| romance | Pink | 💕 | Bold | No |
| archived | Gray | 📦 | Strikethrough | Yes |

### By project status

| Tag | Color | Emoji | Style | Quick-hide |
|---|---|---|---|---|
| active | Green | ✅ | Bold | Yes |
| wip | Yellow | 🔨 | Plain | Yes |
| on-hold | Orange | ⏸️ | Italic | Yes |
| archived | Gray | 📁 | Strikethrough | Yes |

## If something goes wrong

**A change does not appear.**
A small message confirms each save. If a style change cannot be saved, a message says so and the tag goes back to its last saved look. Check your connection and make the change again. A color you pick just before leaving the card or the page is still saved, but without the confirming message.

**The Add Style menu is empty.**
Every tag already has a style, or there are no tags yet. Add a tag to a character or connection profile first.

**Show icon only is greyed out.**
The tag has no emoji or SVG yet. Enter one first.

**My SVG shows black on a dark theme, or does not match the tag.**
SVGs that set their own colors keep them. To make the drawing follow the tag's text color, set its `fill` and `stroke` to `currentColor`, or remove the colors.

**No list opens when I type a colon.**
The list opens after a colon and at least two letters, at the start of the field or after a space. It does not open for `:)` or for a time such as `10:30`.

**My tag is not in the quick-hide menu.**
Open its style card and turn on **Enable quick-hide button**. A tag with no style has no such checkbox, so choose **Add Style** first.

**Colors look different on another screen.**
Displays vary, and light and dark themes can change how a color reads. Test on the devices you use most.

**I deleted a tag by mistake.**
Deletion cannot be undone. Create the tag again with the same name, style it, and add it back to your characters and profiles. A backup made before the deletion can restore the old state; see [Backup & Restore](system-backup-restore.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=tags")`

## Related Pages

- [Tags](tags.md) — adding tags to characters and profiles
- [Quick-Hide](quick-hide.md) — hiding tagged content
- [Settings](settings.md) — overview of every Settings group
- [Themes](themes.md) — how themes change the look of Quilltap
