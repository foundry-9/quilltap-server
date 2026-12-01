---
url: /settings?section=dynamic-backgrounds
---

# Dynamic Backgrounds

> **[Open this page in Quilltap](/settings?section=dynamic-backgrounds)**

Dynamic Backgrounds turns pictures Quilltap has already made for you into a changing collage behind the home page, each project page, and each character page. The collage is rebuilt every few minutes with a new arrangement. It uses only pictures that already exist, so it makes no image-model calls and costs nothing.

The setting is off by default. It applies to the whole Quilltap instance, whichever theme you use.

## Turning it on

1. Open **Settings** and choose the **Appearance** group.
2. Open the **Dynamic Backgrounds** card.
3. Tick **Dynamic backgrounds**.

Two more settings appear once it is on:

- **Allow uncensored images** is off by default. With it off, pictures made by an uncensored image profile are left out of every collage. See "What counts as uncensored" below.
- **Minutes between changes** sets how long each collage stays up before a new one replaces it. It accepts whole numbers from 1 to 120, and the default is 3. Type a number, then press Enter or click elsewhere to save it.

Turning the main switch off removes the collages at once. Nothing about your pictures changes.

## Where collages appear

| Page | Pictures used | Layout |
|---|---|---|
| Home | Every story background in Quilltap | Rows |
| A project | Story backgrounds made for that project's chats, including chats moved into the project after their backgrounds were made | Rows |
| A character | That character's avatar pictures (the **Avatar Rolls** on the character's gallery) | Columns |

The pictures sit edge to edge with no gaps. Each keeps roughly its own shape. In a row layout every row has the same height, and in a column layout every column has the same width. If the window is a different shape from the collage, the outermost pictures are trimmed a little rather than stretched.

Only the page you are looking at is refreshed. A tab you are not looking at keeps its old collage until you return to it.

## When a collage does not appear

A collage needs at least three different pictures. With fewer, the page shows what it showed before: the project's own background setting, or your theme's background for the home page and for characters. A small set of pictures (three or more) is repeated to fill the wall, but never the same picture twice in a row.

When there is a collage to show, it takes priority over:

- a project's own **Story Backgrounds** setting (see [Story Backgrounds](story-backgrounds.md)), and
- a background that your theme paints across the whole app.

When there is no collage, those return.

A conversation with its own background still fills the whole screen when it is open beside one of these pages in the workspace.

## What counts as uncensored

Since Quilltap 4.14, every picture records which image profile made it. Pictures made by an uncensored profile carry a red **Uncensored** badge in the galleries (see [The Concierge](the-concierge.md)). While **Allow uncensored images** is off, those pictures are left out. So is any picture that shares its exact file with a picture that has the badge.

Pictures made before 4.14 have no record. Quilltap has to guess. It leaves such a picture out if a chat it belongs to is **Unmoderated** now, or was ever flagged by the Concierge's classifier. Otherwise it uses the picture. The guess can be wrong in both directions: a harmless picture from a chat that later became Unmoderated may be left out, and a mature picture from a chat that was never flagged may appear.

If you cannot accept that risk, leave Dynamic Backgrounds off, or watch the collages for a while after turning it on.

## Good to know

- Each collage is built when it is needed and is not stored. It does not appear in any gallery, export, or backup.
- The collage sits behind everything on the page. A veil over it keeps the text readable.

## If something goes wrong

**I turned it on and nothing changed.**
The page needs at least three pictures. Generate more story backgrounds (for the home page and projects) or avatar pictures (for characters). Check **Allow uncensored images** too: a library made mostly of uncensored pictures can fall under the minimum when they are filtered out.

**A project shows its old background.**
A project needs at least three story backgrounds of its own. Chats moved into the project count.

**The collage never changes.**
It changes every **Minutes between changes** while you are looking at the page. A page you have not returned to keeps its old collage.

**A picture I did not want appears.**
Turn off **Allow uncensored images**, and see the section above about pictures made before 4.14.

## In-Chat Settings Access

Characters with help tools enabled can read these settings during a conversation using the `help_settings` tool with `category: "appearance"`.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=dynamic-backgrounds")`

## Related Pages

- [Appearance Settings](appearance-settings.md) — theme, color mode, and other display options
- [Story Backgrounds](story-backgrounds.md) — where the home and project pictures come from
- [Character Gallery](character-gallery.md) — the avatar pictures a character's collage is made of
- [The Concierge](the-concierge.md) — the Uncensored badge and the three chat postures
