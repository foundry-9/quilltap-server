---
url: /calliope
---

# Making a Theme

> **[Open this page in Quilltap](/calliope)**

This page walks you through making one theme from start to finish in the Atelier, Quilltap's theme editor. You do not need a text editor or any knowledge of CSS. For details of any single control, see the reference, [Calliope's Atelier](theme-editor.md). Each step below says which part of that page to read.

You can finish a simple theme in an hour or two.

## What a theme is

A theme is a list of decisions, such as "this color for the page" and "this typeface for headings". Quilltap works out everything else from them. Each decision is called a **token**. A theme only states what it changes. Anything it leaves out keeps Quilltap's default, so a theme with twelve tokens set is a complete, valid theme.

What you are making lives in the Atelier as a **draft**. A draft does not change any theme you have installed until you install it, so you can experiment freely.

## Step 1: Start a draft

1. Open **Settings**, choose **Appearance**, and click **Design a theme**. (You can also open **Studio** and choose **Theme Editor**.)
2. Click **New theme**.
3. Enter a name and choose where to start.

Your options for the starting point:

- **A copy of** a theme you like is the easiest start. You get a working palette, fonts and named values, and you change them until it is yours. The original is not touched.
- **A blank canvas** starts from Quilltap's default with nothing decided. Choose it when you know what you want and do not want to undo someone else's choices.
- **Open a theme file** makes a draft from a `.qtap-theme` file someone sent you.

As soon as the draft opens, the whole of Quilltap shows it. This is the live preview, and it is the main point of the Atelier. Open a chat in a split next to the Atelier and judge each change where it will be used. The Atelier's own panel stays in the default theme, so a bad experiment cannot make the controls unreadable.

See the Drafts and The live preview sections in [Calliope's Atelier](theme-editor.md).

## Step 2: Name your palette

Before coloring things, decide what your colors are. You do this with **primitives**: named values that tokens can follow. Change a primitive once and every token that follows it changes too.

1. In the list of sections, choose **Colours** (it is first).
2. Scroll down past all the sections of tokens to the folded **Primitives** card and open it. It is not in the list of sections.
3. Click **Add a primitive** for each color the theme is built from, giving each a plain name such as `parchment`, `ink`, `brass` or `oxblood`. Five or six colors is plenty.

If you started from a copy, the primitives already exist. Change their values first. A few changes repaint much of the interface.

A primitive can have a separate dark value (**Dark apart**). Set it as you go, and switch between **Light** and **Dark** at the top of the draft to check both.

See the Primitives section in [Calliope's Atelier](theme-editor.md).

## Step 3: Set the main colors

The Atelier opens on **Essentials**. The **Colours** section holds the two dozen tokens that drive the whole interface. Set them in this order:

1. **Background** and **Foreground**: the page and the text on it. Everything else is judged against these.
2. **Card** and **Card foreground**: raised surfaces such as panels and settings cards.
3. **Primary** and **Primary foreground**: the color of the main buttons.
4. **Muted** and **Muted foreground**: quiet surfaces and secondary text.
5. **Accent**, **Border** and **Ring**: highlights, the lines between things, and the focus outline.
6. **Chat user** and **Chat user foreground**: your own message bubbles in the Salon (Quilltap's chat screen).

For each token, choose your primitive under **Follows** instead of typing a new color. Most colors come in pairs of a surface and the text that sits on it. Set both of a pair before judging either.

Then visit **Sidebar colours** and **Chat surfaces**, which are the next most visible. Leave the rest until something looks wrong.

See Finding a token and Token rows in [Calliope's Atelier](theme-editor.md).

## Step 4: Check contrast

As you set colors, some rows will show warnings. A token that colors text is measured against the surface behind it. The target is a ratio of at least 4.5 to 1 for text and 3 to 1 for a focus ring. Under the draft's header is a running count of the pairs that fall short in the mode you are viewing.

A warning never stops you from saving or installing, but it is usually right. Low contrast makes text hard to read, especially for people with weaker eyesight. To clear one, make either color of the pair lighter or darker until the ratio passes. Then check the other mode: a pair that passes in light mode can fail in dark. A pair marked **Unchecked** sits on a gradient or an image that the Atelier cannot measure. Check it by eye.

See Contrast checks in [Calliope's Atelier](theme-editor.md).

## Step 5: Choose fonts

A theme with its own typeface looks like a different application. A theme without one looks like Quilltap in a new color scheme. Both are fine.

To use your own font:

1. Open the **Fonts** section and click **Add font**.
2. Add all the weights of a family together. The Atelier fills in family, weight and style from the file. Correct anything it guessed wrong.
3. Enter the **licence** the font is under. A font is someone's work, and whoever shares a theme is responsible for having the right to share its fonts. Prefer fonts with an open licence, and attach the licence text if you have it.
4. Go to **Font stacks** in Essentials and put your family first in **Font sans**, **Font serif** or **Font brand**, with a fallback after it.

A font does nothing until a token names it. A font that nothing names is left out when you install, so uploading one you do not end up using does no harm.

The **Type scale** section next to it holds sizes, line heights and weights. Change these last and only a little.

See Fonts in [Calliope's Atelier](theme-editor.md).

## Step 6: Add pictures and icons

Many good themes have no pictures. If yours needs a paper texture behind the page, or a picture on its card in the theme list, open **Images** and click **Add images**. Then choose the picture in the image control of the token that should use it. **Make it the preview** sets the picture shown beside your theme's name.

Add your original files. The draft keeps them unchanged and the installed copy is converted for you.

To redraw Quilltap's icons, use the **Icons** section. This is a bigger job.

See Images and Icons in [Calliope's Atelier](theme-editor.md).

## Step 7: Look at everything

Your theme now looks good on whatever is on screen. The question is how it looks on everything else.

Click **Open the gallery** (or open **Studio** and choose **Theme Gallery**). **Calliope's Specimens** shows every element a theme can style, in every state: the destructive button, the alert, the whisper, the dialog you see twice a year. Choose **Side by side** to see light and dark together, and scroll through. Look for what you missed, such as a badge whose text has vanished or an input with no visible border.

When something is wrong and you cannot tell which token causes it, click **Inspect** and click the problem element. The inspector lists every token that colors, borders, rounds and spaces it. **Row** takes you to the one you need.

See The specimen gallery and Inspecting what you see in [Calliope's Atelier](theme-editor.md).

## Step 8: Fine-tune, and know when to stop

Under **Components**, each part of the interface has its own tokens: a card's padding, a bubble's corner, a scrollbar thumb. Use these when one thing should differ from the rest. If you find yourself changing the same value in six components, stop. You wanted an Essential or a primitive, and the six will follow it.

**Choices**, at the top of the tokens, holds **Density**. It gives the whole interface more or less room in one step. Try both **Compact** and **Comfortable** before adjusting any padding by hand.

Tick **Changed only** from time to time. It shows what your theme actually sets. A short list tends to age well.

See Choices in [Calliope's Atelier](theme-editor.md).

## Step 9: Add custom CSS, only if you need it

Tokens cover most of a theme. For something they cannot say, such as a line above every card title, spaced letters or an animated glow, write your own CSS. Open **Custom CSS** and click **Begin a stylesheet**.

Three things to know first:

- **Write against the hooks.** The **Reference** beside the editor lists the elements Quilltap publishes for this purpose, and the gallery shows each one's class name. A rule aimed at anything else may work today and break in a later release.
- **Do not put your theme's name in the rules.** Quilltap limits every rule to your theme when it loads it, and renames your animations so they never clash with Quilltap's own.
- **Fonts and pictures come from the draft.** `@import` and `@font-face` are not allowed, and a `url()` must name one of the draft's own images.

Use tokens inside your rules, inserted from the Reference as `var(--name)`, so your CSS follows the palette instead of repeating it.

See Custom CSS in [Calliope's Atelier](theme-editor.md).

## Step 10: Ask Calliope for help

Calliope is an AI assistant built into the Atelier. Click **Calliope** at the top of the draft and tell her what you want: a whole mood, or one change. Her requests go to a model on one of your connection profiles, so each one uses tokens and may cost money. A few things to know:

- **She proposes, you decide.** Each suggestion is a card. Nothing in your draft changes until you click **Keep**.
- **Try is free.** It shows the window as it would be with the proposal, and changes nothing until you keep it.
- **A kept proposal is one Undo step.** If you change your mind, it is one step to remove.
- **Her CSS follows the same rules as yours.** She can use only the listed hooks.
- **She cannot add files** or change the theme's details. Upload the font or picture yourself, and she can then use it.
- **She cannot see Quilltap.** To show her a problem, take a screenshot with enough of the page around it to show where it is, attach it, and say what you want changed.
- **The model matters.** Choose a model that supports tools and has a generous output limit. If a whole new look is too much for one request, ask for one thing at a time.

A theme made with her help is an ordinary theme. Nothing in it records that she was involved. See Calliope, the theme assistant in [Calliope's Atelier](theme-editor.md), including her settings.

## Step 11: Finish and install

1. Open **Subsystems and details**. Fill in the author, the theme's licence, a few tags, and whether the theme **has a dark mode**.
2. Write a **Description** at the top of the draft. It is what other people read on the Appearance page.
3. Check the counts under the header. Errors must be fixed before the theme will install. Warnings are for you to weigh.
4. Click **Install**.

The Atelier packs the draft and installs it exactly as an uploaded file would be, and Quilltap switches to it. In the installed copy, pictures become WebP, TrueType and OpenType fonts become WOFF2, and unused files are left out. The draft keeps all your originals. The draft's version number then goes up by one, so you can keep working and install again at any time. Each install replaces the last.

See Installing in [Calliope's Atelier](theme-editor.md).

## Step 12: Share it

To give your theme to someone else, click **Export theme** and save the `.qtap-theme` file. It holds the finished theme, with your source files and anything unused left out. (**Export draft** saves the draft itself, originals included, for carrying on the work somewhere else.) The other person installs it with **Install Theme** on the Appearance page, or opens it in their own Atelier to make something new from it.

Before you send it, check the licences of any fonts and pictures once more.

See Exporting in [Calliope's Atelier](theme-editor.md), and [Themes](themes.md) for installing, registries and the command line.

## Working in a text editor instead

You can start a blank theme from the command line:

```bash
npx quilltap themes create "My Theme"
```

This writes `./my-theme/` containing `theme.json` and `tokens.json`, the same pair a blank draft starts with. Check your work with:

```bash
npx quilltap themes validate ./my-theme
```

To see it, zip the folder's contents as `my-theme.qtap-theme`, then install it or open it in the Atelier with **Open a theme file**. The two ways of working mix freely. A draft's files can also be edited by hand in Quilltap General under `Themes/`, and the Atelier re-reads them. See Manage themes from the command line in [Themes](themes.md).

## If something goes wrong

**I changed a token and nothing happened.** The live preview may be stopped. Click **Resume preview** at the top of the draft. Also check that the token is not overridden by a rule in your **Custom CSS**.

**My colors look right in one mode and wrong in the other.** Switch between **Light** and **Dark** at the top of the draft. Set a separate dark value with **Dark apart** where a color needs one.

**The Install button will not work.** The draft has an error. The list under the header names it.

**My font does not show.** A token has to name it. Put the family first in a font stack such as **Font sans**.

**I cannot find the Primitives card.** It is not in the list of sections. Scroll to the bottom of the token sections, or search for the primitive's name.

**I want to undo a lot of changes.** Use **Undo** at the top of the draft or Ctrl+Z (Cmd+Z on a Mac). History is lost when you leave the draft or reload. To go back further, open an older exported draft with **Open a theme file**.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to the Atelier:

`help_navigate(url: "/calliope")`

## Related Pages

- [Calliope's Atelier](theme-editor.md) — the reference for every section and control
- [Themes](themes.md) — choosing, installing, previewing and exporting themes, and registries
- [Appearance Settings](appearance-settings.md) — choosing the theme you wear, and Calliope's settings
