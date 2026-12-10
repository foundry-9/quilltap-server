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

Every change saves automatically, and a short message confirms it. There is no Save button. Color changes save after you stop dragging for half a second. The new look appears everywhere that tag is shown.

| Option | What it does |
|---|---|
| **Emoji** | An emoji shown before the tag name (up to 8 characters). Type or paste it. It saves when you leave the field or press Enter. |
| **Show emoji only** | Shows only the emoji, without the name, for a compact tag. Available only once the tag has an emoji. |
| **Bold**, **Italic**, **Strikethrough** | Text styling. You can combine them. Strikethrough suits an "archived" tag. |
| **Border + Font Color** | The color of the tag's text and border. |
| **Background Color** | The color behind the tag. |
| **Enable quick-hide button** | Puts this tag in the quick-hide menu. See below. |
| **Remove Style** | Returns the tag to the plain gray default. It does not delete the tag, and it does not turn off quick-hide, but the quick-hide checkbox is no longer shown until you add a style again. |

The defaults for a newly styled tag are dark gray text (`#1f2937`) on a light gray background (`#e5e7eb`).

The color controls are the standard color picker of your browser or operating system. To enter an exact color, use the hex field in that picker if it offers one.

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

Deleting a tag removes it from everything that carried it and permanently removes its style and quick-hide setting. This cannot be undone. Deleting an unused tag affects nothing else.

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
A small message confirms each save. If you did not see one, check your connection and try again. Reloading the page shows what actually saved.

**The Add Style menu is empty.**
Every tag already has a style, or there are no tags yet. Add a tag to a character or connection profile first.

**Show emoji only is greyed out.**
The tag has no emoji yet. Enter one first.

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
