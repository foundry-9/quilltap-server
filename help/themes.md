---
url: /settings?section=appearance
---

# Themes

> **[Open this page in Quilltap](/settings?section=appearance)**

A theme sets how Quilltap looks: its colors, fonts, spacing, and in some themes its icons and page backgrounds. You can switch between the built-in Default theme, the themes that ship with Quilltap, themes you install from a file or a registry, and themes you make yourself. Separately, you choose a color mode: light, dark, or follow your computer.

This page covers choosing, previewing, installing, exporting and removing themes, and what a theme file contains. To build a theme of your own, see [Calliope's Atelier](theme-editor.md) and [Making a Theme](making-a-theme.md). For the quick switcher on the rail, see [Theme Quick-Switcher](theme-quick-switcher.md).

## Where to manage themes

Open **Settings** and go to the **Appearance** group. The page has these parts:

- **Color Mode** has three buttons: **Light**, **Dark** and **System**.
- **Theme** shows a card for each theme, plus the **Design a theme** and **Install Theme** buttons.
- **Garments Left at the Door** appears only when a theme was found that cannot be used (see below).
- **Browse Themes** is a collapsed section for finding themes in registries.

Settings → Appearance also holds other cards, such as Calliope and Avatar Settings. They are covered in [Appearance Settings](appearance-settings.md).

## Choose a theme

1. Open **Settings** and go to the **Appearance** group.
2. In the **Theme** section, click a theme card.

The change applies at once. The active card shows an **Active** badge. Each card shows the theme's name, a short description, a source badge (**Built-in** for Default, **Bundle** for every other theme, including the ones that ship with Quilltap), a **Light** badge, and a **Dark** badge if the theme has a dark mode.

A faster way is **Studio** on the rail, then **Theme…**. See [Theme Quick-Switcher](theme-quick-switcher.md).

Your choice is saved by Quilltap, so it is still in force the next time you open it.

## Choose a color mode

Color mode decides whether the theme's light or dark colors are used.

- **Light**: bright background, dark text. Suits a well-lit room.
- **Dark**: dark background, light text. Suits low light, and many people prefer it all the time.
- **System**: follows your computer's setting and switches when your computer does. The button shows the mode currently in effect, for example "System (dark)". This is the usual choice.

The same three choices are at the bottom of the Theme picker on the rail.

A theme can say it has no dark mode. Then the card shows only a **Light** badge, and the preview window offers only light. Even so, if your color mode resolves to dark, Quilltap shows the theme's dark values where it has them and the Default's dark values where it does not, so the interface stays readable.

## Preview a theme

Every theme card has a **Preview** button. It opens a full-page window so you can judge a theme before you apply it. The window shows:

- a banner in the theme's own background color, with lettering that adjusts for contrast;
- a **Light** / **Dark** switch (only **Light** for a theme with no dark mode);
- a sampler of headings, buttons, inputs, badges and a card in the theme's colors and fonts;
- a gallery of the theme's images, including any page backgrounds, or a note that it has none;
- a sheet of the theme's custom icons, each shown four ways (normal, muted, hovered, and on a colored button), or a note that it replaces none.

At the top you can choose **Apply**, **Export** (not shown for the built-in Default theme), or, for a theme you installed that is not in use, **Uninstall**. Close the window with the **×**, the Escape key, or a click outside it. Nothing changes until you press **Apply**.

## Install a theme from a file

Themes are shared as `.qtap-theme` files. A `.qtap-theme` file is a zip archive of plain data: no program code is run. It holds:

- `theme.json`, the name, version, author and list of files;
- `tokens.json`, the design values (colors, fonts, spacing) for light and dark;
- optional style rules, fonts, images and icons.

To install one:

1. Open **Settings** and go to the **Appearance** group.
2. In the **Theme** section, click **Install Theme**.
3. Choose the `.qtap-theme` file.

A message tells you whether it installed. The new theme appears in the list at once.

Quilltap checks every bundle before it installs anything. A bundle is refused, with the reason shown, if it is too large (50 MB in total, 10 MB for any one file, 200 files), contains files outside its own folder or symbolic links, or is not in the current format. When an install or update fails, the version already installed stays and keeps working.

## Install a theme from a registry

A registry is a web-hosted list of themes you can browse and install.

1. Open **Settings** and go to the **Appearance** group.
2. Expand **Browse Themes** and wait for the list to load. **Refresh** asks every enabled registry right away, and names any it could not reach while still offering that registry's earlier cached list.
3. Search by name, description, tag or author.
4. Click **Install** on a theme. Themes you already have show **Installed**.

A **Verified** badge means the theme's signature matched the registry's public key. A bundle whose signature fails the check is refused.

To add another registry, use **Add Source**: give it a name and a web address, and optionally a public key for signature checking. Each source in the list has a remove button. You can also manage registries from the command line (see below).

## Uninstall a theme

1. Click **Preview** on the theme's card.
2. Click **Uninstall**.
3. Quilltap asks first. Click the red **Uninstall theme** button to delete the theme's files, or **Cancel** to keep it.

The theme leaves the list in every window that has Quilltap open. A theme you install appears in all of them the same way, and so does the theme or color mode you choose.

You cannot uninstall the theme that is currently active or the built-in Default. Switch to another theme first.

## Export a theme

To share a theme or keep a copy:

1. Click **Preview** on the theme's card.
2. Click **Export**.
3. Save the `.qtap-theme` file.

This works for any theme installed from a bundle, and gives you the bundle as installed. The built-in Default has no bundle, so there is nothing to export for it and its preview has no **Export** button. To export a theme you are building, use **Export theme** or **Export draft** in the Atelier instead (see [Calliope's Atelier](theme-editor.md)).

## Themes made for an earlier Quilltap

Quilltap accepts only the current theme format (`"formatVersion": 2` in `theme.json`). A bundle in the old version 1 format is no longer accepted. Plugins cannot supply themes.

Version 1 bundles are not deleted. They are listed under **Garments Left at the Door** on the Appearance page, with the theme's name, its version, a short explanation and an **Uninstall** button. **Uninstall** asks first; click the red **Uninstall theme** button to delete the theme's files, or **Cancel** to keep them.

If the theme you were wearing was one of these, Quilltap switches to Default and shows a notice once. Your color mode is not affected. To use such a theme again, it has to be remade in the current format, ideally by its author. You can also start a fresh draft in the Atelier, copying any theme you have.

## What a theme sets

A theme only needs to state what it changes. Anything it leaves out keeps the Default value. Themes can set:

- **Colors** for light and dark: background, text, primary and secondary colors, accent, muted tones, the destructive (danger) color, and success, warning and info colors.
- **Fonts** for headings, body text and code. A theme's fonts load automatically when you select it; until they load, a fallback font is used.
- **Code colors**: the background, text and syntax colors of code. Diagram source shown in chats and documents, and code files previewed in the Library, follow the theme and the color mode, as the code editor does.
- **Shape and spacing**: corner radii, shadows, padding, and a Density setting (compact or comfortable).
- **Component styles** for buttons, cards, chat bubbles and so on, plus optional style rules of the author's own.
- **Icons** and **page backgrounds** (below).

The bundled themes are held to the WCAG 2.2 AA legibility standard in each mode: ordinary text has at least a 4.5 to 1 contrast ratio against its background. Focus outlines, the borders of text boxes, and the borders of cards, panels and dividers reach at least 3 to 1 on every surface they appear on, including shaded panels, dialogs, pop-up menus, the sidebar and highlighted menu items or tabs. Themes you make are only checked as a warning; see [Calliope's Atelier](theme-editor.md).

## Custom icons

A theme can replace any of Quilltap's icons with its own artwork. To see the full list of icon names, open the **Icons** section in the Atelier. The bundled Madman's Box theme replaces every icon and is a good example.

In `theme.json`, an `icons` record maps an icon name to a file inside the bundle:

```json
{
  "icons": {
    "brand":    "icons/brand.webp",
    "settings": "icons/settings.svg",
    "help":     "icons/help.svg"
  }
}
```

Icons not listed keep the Quilltap default. The file type decides how the icon is drawn:

- **`.svg`** is drawn in the color of the surrounding text, so it follows hover, muted and disabled colors like a normal icon. Draw it in one color.
- **`.webp`** is shown exactly as made, in its own colors.

Only `.svg` and `.webp` are accepted, an unknown icon name is an error, and paths must stay inside the bundle. The `brand` icon follows the same rule: an SVG logo takes the surrounding color, a WebP logo keeps its own.

## Page backgrounds

Each main area of Quilltap (a subsystem) can show a faint background picture. A theme can replace these or turn them off. In `theme.json`, add a `subsystems` record. Each key is a subsystem id: `foundry`, `aurora`, `forge`, `salon`, `commonplace-book` (note the hyphen), `prospero`, `concierge`, `calliope`, `lantern`, `pascal`, `saquel`, `brahma` or `scriptorium`. Each value points at an image inside the bundle:

```json
{
  "subsystems": {
    "aurora": { "backgroundImage": "textures/aurora-bg.webp" },
    "salon":  { "backgroundImage": "none" }
  }
}
```

The value `"none"` removes the background for that area completely. A subsystem you do not mention keeps the default. The path must be inside the bundle: a path starting with `/` or an `http(s)://` address is refused. The image is drawn at low opacity behind the page, so a soft, quiet image works best. In the Atelier, the **Subsystems and details** section sets these without editing files.

## Make your own theme

Use the Atelier: open **Studio** and choose **Theme Editor**, or click **Design a theme** on the Appearance page. See [Making a Theme](making-a-theme.md) for a guided walk-through.

If you prefer a text editor, this command writes a blank theme folder:

```bash
npx quilltap themes create "My Theme"
```

It creates `./my-theme/` containing `theme.json` and `tokens.json`, the same pair a new Atelier draft starts with. Both name a published schema, so most editors will complete and check the fields. An optional `styles.css` can hold rules no token covers; name it as `stylesPath` in `theme.json`. Write your rules against the documented hooks, without naming your theme: Quilltap confines each rule to your theme when it loads it.

To check your work, run `npx quilltap themes validate ./my-theme`. Then zip the folder's contents as `my-theme.qtap-theme` and either install it or open it in the Atelier with **Open a theme file**. The developer documentation files `THEME_DEVELOPMENT.md`, `THEME_TOKENS.md` and `THEME_HOOKS.md` list every token and hook.

## Manage themes from the command line

```bash
npx quilltap themes list                         # installed themes
npx quilltap themes validate my-theme.qtap-theme # or a folder; installs nothing
npx quilltap themes install my-theme.qtap-theme  # a file on this computer
npx quilltap themes uninstall my-theme
npx quilltap themes export earl-grey --output ./my-export.qtap-theme
npx quilltap themes create sunset                # writes ./sunset/
```

`list`, `install`, `uninstall`, `export` and the registry commands work in one instance's `themes/` folder. Choose the instance with `--instance <name>` or `--data-dir <path>`. Without either, they use the same instance as every other `quilltap` command: `QUILLTAP_DATA_DIR` if it is set, then your registered default instance, then the standard location. See [Managing Instances with quilltap instances](cli-instances.md). When Quilltap is running for that instance, `install`, `uninstall`, `update`, and `registry add`, `remove` and `refresh` ask the running server to make the change, so a theme you install or remove from the command line takes effect at once without a restart; if Quilltap is running and cannot be reached, the command fails and changes nothing. A command that finds another one (or Quilltap starting up) already at work on the same theme stops without changing anything and can be run again in a moment. `validate` and `create` work on the paths you give them and do not use an instance.

`validate` runs the same checks the app runs on install and reports each problem with its file and line. A bundle in the old format is refused here too. `install` and `validate` do not take a web address. If the theme is on a website, download the `.qtap-theme` file first, then give its path.

### Registries from the command line

```bash
npx quilltap themes registry list
npx quilltap themes registry add https://example.com/registry.json --name "My Registry"
npx quilltap themes registry add https://example.com/registry.json --key ed25519:BASE64KEY
npx quilltap themes registry remove "My Registry"
npx quilltap themes registry refresh
npx quilltap themes search "dark modern"
npx quilltap themes update                       # update registry-installed themes when a newer version is cached; add a name for one theme
```

The command line and the app use the same list of registries and the same cache, so a registry you add or refresh in one appears in the other. While Quilltap is running, `registry add`, `remove` and `refresh` go through the running server (and fail without changing files if it cannot be reached); a registry you add or remove appears in an open list by itself, and after a refresh, reload the page if the app already has its list open.

People who host a registry can sign it:

```bash
npx quilltap themes registry keygen --output ./keys
npx quilltap themes registry sign ./my-registry --key ed25519:PRIVATE_KEY
```

These two commands work only on the folders and keys you name. They don't need a Quilltap instance on the computer, and they ignore `--instance` and `--data-dir`.

A registry index is a JSON file listing themes with download addresses, SHA-256 hashes and optional signatures.

## If something goes wrong

**A theme is not in the list.** Look under **Garments Left at the Door**: themes in the old format are listed there. If you just installed a file, read the message under the **Theme** heading; a failed install gives the reason.

**My theme went back to Default.** The theme can no longer be loaded: it was uninstalled, or it is in the old format. Quilltap tells you once and keeps using Default until you choose another.

**Installing failed.** The message gives the reason. The usual ones are a file over the size limits, a bundle in the old format, or a bundle with a bad manifest. Run `npx quilltap themes validate` on it for the exact line. When an install or update fails, the version already installed stays and keeps working.

**A message says the list of theme registries cannot be used.** Quilltap keeps your registries in `sources.json`, in the instance's `themes/` folder. If that file is damaged, Quilltap leaves it alone and shows this message. Repair the file in a text editor, or move it somewhere else and add your registries again. If only one registry in the file has a mistake, the others keep working. The app shows unusable registries in the Sources list, where a named one can be removed (a nameless entry has to be corrected in the file); `npx quilltap themes registry list` also names the one with the mistake so you can remove it with `registry remove` and add it again.

**The colors look wrong.** Check the color mode: in **System** mode the result depends on your computer's setting. Then check that the theme you meant is the **Active** one.

**The fonts look different.** A theme's fonts take a moment to load. If they fail to load, a fallback font is used. Reload the page.

**My choice does not stick.** Quilltap shows an error message if it could not save your preference. Check that Quilltap is still running and try again.

**Uninstall is missing.** It appears only for installed themes that are not active. Switch to a different theme first.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=appearance")`

## Related Pages

- [Calliope's Atelier](theme-editor.md) — the theme editor, section by section
- [Making a Theme](making-a-theme.md) — a guided walk-through from blank draft to installed theme
- [Theme Quick-Switcher](theme-quick-switcher.md) — change themes from the rail
- [Appearance Settings](appearance-settings.md) — the other appearance controls
