---
url: /settings?group=appearance
---

# Appearance Settings

> **[Open this page in Quilltap](/settings?group=appearance)**

The Appearance group in Settings controls how Quilltap looks. You can pick a theme (a complete set of colors, fonts and styles), choose light or dark mode, show a changing picture behind some pages, decide how character avatars appear in chats, and manage the tags you use to organize things.

## Opening Appearance Settings

1. Click **Settings** (the gear) at the bottom of the left rail.
2. Choose **Appearance** in the group list on the left.
3. The group has five cards: **Appearance**, **Dynamic Backgrounds**, **Avatar Settings**, **Calliope** and **Tags**. Click a card's title to open it.

## Color Mode

Open the **Appearance** card. Its first section, **Color Mode**, has three buttons:

- **Light** always uses light colors.
- **Dark** always uses dark colors.
- **System** follows your computer's light or dark setting. The button shows which one is in effect now, for example "System (dark)". This is the default.

Click a button and the change applies at once and is saved. Theme cards show a **Dark** badge when the theme has a dark version.

## Choosing a Theme

A theme changes the colors, fonts and look of the whole interface. Below **Color Mode**, the **Theme** section shows one card per theme. The **Default** theme is always there and is labeled **Built-in**. Other themes are bundled with Quilltap or installed by you.

Each theme card shows:

- the theme's name, a short description and a color preview
- a badge for its source, and **Light** and **Dark** badges for the modes it supports
- a check mark on the theme that is active now
- a **Preview** button

To switch themes, click a theme card. Quilltap applies it immediately and remembers your choice. To look first, click **Preview**. The preview shows how the theme looks in light and dark mode, and lets you apply it, export it as a `.qtap-theme` file, or, for themes you installed, uninstall it.

### Switching Quickly

You do not need to open Settings to change theme or color mode. Open **Studio** and choose **Theme…** on the left rail. Both places change the same setting. See [Theme Quick-Switcher](theme-quick-switcher.md).

### Installing More Themes

Themes come as `.qtap-theme` bundle files.

1. Click **Install Theme** at the top of the **Theme** section.
2. Choose a `.qtap-theme` file. A `.zip` is accepted too.
3. The new theme appears among the cards. If the install fails, the message says why.

Below the theme cards you can also browse theme registries (online lists of themes), search them, and install a theme from one. You can add or remove registry sources there. Install themes only from sources you trust.

### Designing Your Own Theme

Click **Design a theme** at the top of the **Theme** section to open Calliope's Atelier, the theme editor. You can start from a blank draft or from a copy of an existing theme, see all of Quilltap change as you edit, and install the result. The Atelier has an assistant, also named Calliope, that proposes changes for you. See [Calliope's Atelier](theme-editor.md) and [Making a Theme](making-a-theme.md).

### Themes That Cannot Be Used

Some themes are made for an earlier version of Quilltap, such as version 1 theme bundles and themes supplied by a plugin. Quilltap cannot use them. They appear below the theme cards under **Garments Left at the Door**, with an explanation and a **Read the Themes help page** button. Bundles also get an **Uninstall** button. Nothing is deleted unless you click it. If the theme you were using is one of these, Quilltap goes back to the Default theme and tells you once. See [Themes](themes.md).

## Dynamic Backgrounds

The **Dynamic Backgrounds** card turns on a changing collage of your own generated pictures behind the homepage, each project and each character page. It is off until you switch it on, and it ignores the theme. See [Dynamic Backgrounds](dynamic-backgrounds.md).

## Avatar Settings

The **Avatar Settings** card controls the pictures that appear next to messages in chats. Changes save at once.

**Message Avatar Display** chooses when avatars appear:

- **Always Show Avatars** shows an avatar on every message. This is the default.
- **Group Chats Only** is meant to show avatars only in chats with several characters. It does not work yet, and the card itself says it "will be implemented in the future". Today the Salon shows avatars only when **Always Show Avatars** is chosen, so this option behaves like **Never Show Avatars**.
- **Never Show Avatars** hides avatars everywhere.

**Avatar Display Style** chooses the shape:

- **Circular** is the default.
- **Rectangular (5:4)** shows avatars as rectangles.

## Calliope

The **Calliope** card has two settings for the theme editor's assistant:

- **Calliope's engine** is the connection profile her conversations start on. The choice **Use my default profile** uses your default. A profile you pick must allow tool use.
- **Let Calliope take up to … turns** sets how many steps she may take on one request. Quilltap also stops her if she begins repeating herself.

## Tags

The **Tags** card lets you change how each tag looks, such as its emoji, bold, italic and strikethrough styling and whether it shows only the emoji. See [Tags Customization](tags-customization.md) and [Tags](tags.md).

## Keyboard and Motion

- The first time you press **Tab** on a page, a **Skip to content** link appears so that you can jump past the rail.
- If your operating system is set to reduce motion, Quilltap's animations slow to a minimum in every theme.

## If Something Goes Wrong

### A theme I installed is missing

Look under **Garments Left at the Door** below the theme cards. A theme made for an earlier version, or supplied by a plugin, is listed there instead of among the usable themes. If you installed a bundle yourself and it is not listed at all, install it again. A failed install shows the reason.

### Light and dark mode do not change

Check which button is selected. If **System** is selected, Quilltap follows your computer's setting, so change the setting there, or click **Light** or **Dark**. Reload the page if nothing changes.

### My choice does not stay

Quilltap stores the theme choice with your settings. If a change does not stick, reload and try again. Look for an error message at the top of the Appearance card.

### I cannot find a control for the sidebar width

There is no sidebar width setting. The left rail has a fixed width. To change how wide the page content is, use the width toggle. See [Width Toggle](width-toggle.md).

## In-Chat Settings Access

Characters with help tools enabled can read your appearance settings with the `help_settings` tool and `category: "appearance"`. It returns your theme preference, avatar display mode and style, tag styles, sidebar width and dynamic backgrounds setting. Ask a help-enabled character, "What are my appearance settings?"

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=appearance")`

## Related Pages

- [Themes](themes.md) — How themes work, and which ones are supported
- [Theme Quick-Switcher](theme-quick-switcher.md) — Switch theme and color mode from the rail
- [Calliope's Atelier](theme-editor.md) — The theme editor
- [Making a Theme](making-a-theme.md) — A guided tour of making your own theme
- [Dynamic Backgrounds](dynamic-backgrounds.md) — A changing picture behind some pages
- [Width Toggle](width-toggle.md) — Narrow or wide page content
- [The Rail and Its Menus](navigation.md) — The left rail
- [Settings](settings.md) — The Settings page
