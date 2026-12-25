---
url: /calliope
---

# Calliope's Atelier: the Theme Editor

> **[Open this page in Quilltap](/calliope)**

The Atelier is Quilltap's theme editor. You build a theme of your own in it, see the whole of Quilltap change as you work, and install the finished theme when you are happy with it. It also has an assistant, Calliope, who can propose changes for you to accept or reject.

To open it, choose one of these:

- Open **Studio** on the left rail and choose **Theme Editor**. The tab and the page are titled "Theme Editor · Calliope's Atelier".
- Open **Settings**, choose **Appearance**, and click **Design a theme** in the **Theme** section.
- Ask a character that has help tools to take you there.

It opens as a tab in the workspace, like any other screen. This page is the reference: every section and control, in the order the Atelier shows them. If you have never made a theme, start with [Making a Theme](making-a-theme.md). For choosing and installing themes, see [Themes](themes.md).

## Drafts

A theme you are working on is a **draft**. Drafts are kept apart from your installed themes. Nothing you do to a draft changes the theme you are wearing until you install it.

The Atelier opens on your list of drafts. To start one:

1. Click **New theme**.
2. Enter a name.
3. Choose where to begin: **a blank canvas** (every value at Quilltap's default), or a **copy of** any theme you have, bundled themes included. A copy is independent. The original is never changed.

To work from a file instead, click **Open a theme file** and choose a `.qtap-theme` file. The file goes through the same checks as an install. A file that would not install is refused with the reasons, and a theme made for an earlier Quilltap is refused outright. The draft keeps the file's name and version. If its id is already taken (always the case when you open a theme you have installed), the draft gets the next free id, such as `rains-2`, and the Atelier tells you. Nothing you already have is replaced.

To delete a draft, click the bin icon beside it in the list and click **Delete draft** in the confirmation. A deleted draft is gone for good. A theme you already installed from it stays installed, and the draft's Calliope conversations are deleted with it.

## Where drafts are stored

Each draft is an ordinary folder in your **Quilltap General** document store (a built-in store that holds Quilltap's own files), under `Themes/<its id>/`. It holds the same files a `.qtap-theme` bundle would.

You can open those files in the Scriptorium (Quilltap's document stores) or Document Mode and edit them by hand, and a character with document tools can edit them too. The Atelier re-reads them each time. `tokens.json` and `theme.json` open in Document Mode with syntax coloring. The stylesheet is stored as a file rather than a text document, so Document Mode shows it read-only. Edit it in the **Custom CSS** section. If a hand edit leaves a file that cannot be read, the draft still appears in the list with a note saying which file needs fixing.

Drafts are included in backups, but they are not in a `.qtap` export. To move a draft elsewhere, use **Export theme** or **Export draft** (see the Exporting section below).

## Editing a draft

An open draft shows every setting a theme can change. Each setting is called a **token**: a named value such as "background color" or "card padding". There are over six hundred, grouped as Quilltap's own registry groups them.

At the top:

- **Name** and **Description** are what the theme is called on the Appearance page. Other details (author, licence, tags, dark mode) are in the **Subsystems and details** section.
- **Light** and **Dark** switch which mode you are looking at while you edit.
- **Undo** and **Redo** step through your changes.

## Finding a token

The tokens are in three tiers:

- **Essentials**: the broad choices, such as colors, fonts and radii. The rest of Quilltap takes its lead from these. The Atelier opens here, and most themes need nothing more.
- **Components**: settings for one part at a time, such as a card's padding, a chat bubble's background or a scrollbar's thumb. Use them when one surface should differ from the rest.
- **Advanced**: rarely used settings, folded away at the bottom of each component section.

A list of sections is beside the rows. Choose one to jump to it. Each shows how many of its tokens your theme has changed. In a narrow pane, such as a split beside a chat, the list becomes a **Go to a section** menu above the rows. **Open all** and **Close all** expand and collapse every section.

The search box finds a token by its label, name or description at any tier, and opens the section that holds it. Tick **Changed only** to see just the tokens and primitives this theme sets.

## Token rows

Each row is one token. It shows the token's label and name, and where its value comes from: the Quilltap default, a choice such as density, this theme, or "unset" (ten optional tokens can be left unset so each place keeps its own style). When a value **follows** a primitive or another token, the row says which and shows the resulting value.

The control depends on the kind of value:

| Kind | Control |
|---|---|
| Color | a color picker and a text field, with a swatch |
| Length, radius | a number and a unit; keywords such as `auto` where allowed. A radius can have a separate value for each corner |
| Shadow | a list of layers, each with offsets, blur, spread, color and an **Inset** box; add, remove and reorder layers, or choose **No shadow** |
| Font family | an ordered list of fonts (the draft's own fonts and a few system stacks) with a sample line |
| Font weight | a list of weights; those the theme's font includes are marked |
| Font style and other keyword tokens | a choice of the allowed words |
| Duration | a number in milliseconds or seconds |
| Transition | property, duration, easing and delay |
| Opacity | a number from 0 to 1, or a percentage, with a slider |
| Blur | an amount, or **No blur** |
| Image | **None**, or one of the images in the draft, with a thumbnail |
| Layer (z-index) | a whole number, or **Auto** |

Every control has an **edit as text** button that turns it into a plain field where you can type any CSS value the token accepts. If a value cannot be shown in the controls (a gradient, an image written into the file, a `calc()` expression), it opens as text with a note, and the Atelier leaves it exactly as written until you change it.

Each row also has:

- **Follows**: points the token at a primitive of its own kind, or back to a value of its own. Change a followed value and the token gets a value of its own. To follow again, choose it under **Follows**.
- **Dark apart**: gives the token a separate dark value. **Same as light** removes it.
- **Reset**: removes the theme's value in both modes so the Quilltap default applies again.

If a value does not suit the token's kind, the row says so, in the same words the server would use when saving.

## Contrast checks

A token that colors text, or a focus ring, is measured against the background it sits on. The row shows each pair with its ratio. Many badges are measured more than once: on the page, and again on a card, a pop-up panel or a muted fill if Quilltap draws the badge there. A badge has a tinted background that lets the color underneath show through, so the ratio can differ from one place to the next. The targets are at least 4.5 to 1 for text and 3 to 1 for a focus ring or a border. A row that falls short says so. A pair the Atelier cannot measure, such as one on a gradient or an image, is marked **Unchecked** rather than passed, so judge it by eye.

A low contrast pair is a warning only. It never stops you from saving or installing. Fix one by making either color of the pair lighter or darker, then check the other mode too, because a pair that passes in light mode can fail in dark.

## Choices

**Choices** sits at the top of the tokens and holds the theme's broad switches. At present it has one: **Density**. **Compact** is Quilltap's own style. **Comfortable** (used by every bundled theme) gives padding, avatars, controls, the sidebar and the header more room, by setting about two dozen tokens at once. The rows it controls say so.

## Primitives

Primitives are your theme's own named values, such as a palette color, a radius or a shadow. Tokens can **follow** a primitive, so changing the primitive changes every token that follows it.

The **Primitives** card is folded and sits below all the token sections, above Fonts and Images. It is not in the list of sections, so scroll down to it, or search for a primitive's name, which opens it. On it you can:

- **Add a primitive**: give it a name in lower case with hyphens (such as `brass-ink`), a kind and a starting value.
- Edit its value, and give it a separate dark value with **Dark apart**.
- Rename it. Every reference to it is rewritten.
- Change its kind.
- See what follows it.
- **Remove** it. If anything follows it, the Atelier lists every value that will take the primitive's value instead and asks you to confirm with **Remove primitive**. The theme looks the same afterwards, with one fewer name.

## Undo, redo and saving

**Undo** and **Redo**, or Ctrl+Z and Ctrl+Shift+Z (Cmd on a Mac), step back and forth through your changes since you opened the draft. They do not apply while the cursor is in a text field, which has its own undo. A run of quick changes to one value undoes as one step. Undo is saved as a new change. The history is forgotten when you leave the draft or reload the page.

Every change is saved as you go. The Atelier shows **All changes saved** when it has caught up. Under the header it counts the draft's errors and warnings from the last save, and the contrast pairs that fall short in the mode you are viewing.

If a save fails, the header says **Could not save — your changes are kept** and shows a **Retry** button. The Atelier also tries again by itself every so often, and with your next change. Until the save succeeds, **Install**, the two exports and changes to fonts, pictures and files wait, because they work from the saved draft. If you go back to the list or close the tab while a save is failing, the Atelier asks first, because leaving then loses the unsaved changes.

A draft can also be changed somewhere else while you have it open: in a second tab, or in Document Mode. If you have unsaved changes when that happens, your next save notices, loads the newer version, sets your unsaved changes aside and shows a message saying so. Nothing done elsewhere is silently overwritten. The same check is made when you add or remove a font, picture or file. If you have no unsaved changes, the Atelier simply shows the newer version. Either way, a change made elsewhere to the tokens clears the Undo history, because the earlier steps no longer lead to what is on screen.

## Fonts

The sections after the tokens are **Fonts**, **Images**, **Icons**, **Custom CSS**, **Subsystems and details** and **Files**. They change the draft's files rather than its tokens, and each change is saved at once.

To add fonts:

1. Click **Add font** and choose one or more files (WOFF2, WOFF, TrueType or OpenType). Add all weights of a family together.
2. Check the family, weight and style the Atelier read from each file. It marks anything it had to guess. Correct what is wrong.
3. Enter the **licence** the fonts are under. The Atelier offers what the font file says. If you have the licence text (`.txt` or `.md`), attach it.

Fonts are listed by family, each face with its weight, style, licence and file, and a sample line in that face (the sample needs the live preview to be on). A family that no font-family token uses yet is marked, with a button to the **Font stacks** section, where the family appears under "This theme's fonts". A font whose own data forbids embedding says so. A font marked **Proprietary** carries a note: whoever shares the theme is responsible for having the right to share the font.

**Edit** corrects a face's family, weight, style or licence. **Remove** deletes the face, and its file too unless something else uses the file. TrueType and OpenType files become WOFF2 when you install; WOFF travels as it is. The draft keeps your original file.

## Images

Click **Add images** to add PNG, JPEG, GIF, WebP, AVIF or SVG pictures. Each picture shows its size and what uses it (a background token, a subsystem, or the preview card), or **Unused**. Choose a picture for a token with that token's own image control. **Make it the preview** sets the picture the theme list shows for your theme. You cannot remove a picture while something still uses it.

## Icons

This section shows every Quilltap icon as your theme draws it, with a search by name. Icons your theme redraws are marked. Choose an icon to see it at several sizes and to **upload a replacement**.

- An **SVG** is drawn in the color of the text around it, like Quilltap's own icons, so draw it in one color on a clear background.
- A **WebP** is drawn exactly as it is.

**Remove the override** restores Quilltap's own icon.

## Custom CSS

Tokens cover most of a theme. For anything they cannot say, such as a textured panel or spaced-out headings, write your own CSS. A draft has no stylesheet until you click **Begin a stylesheet**.

The editor highlights CSS as you type. Tab indents and Shift+Tab outdents. Enter after an opening brace indents the next line. To leave the editor with the keyboard, press Escape and then Tab. Your writing is saved after a short pause, and the preview picks it up after each save.

The rules, also stated above the editor:

- Every rule is automatically limited to this theme.
- Keyframe names are made unique, so an animation never clashes with Quilltap's own.
- `@import` and `@font-face` are not allowed. Add fonts in the **Fonts** section.
- A `url()` must name one of the draft's images.

A rule that cannot be read is marked on its line and listed under the editor, where **Line N** jumps to it. While the stylesheet has an error, the preview keeps showing the last stylesheet that worked, and **Install** waits until you fix it.

## The CSS reference

Beside the editor (below it in a narrow pane) is a **Reference** of what you can write against. Choosing an entry inserts it at the cursor.

- **Hooks**: the parts of Quilltap a theme may style, grouped by where they appear, with their variants and states.
- **Tokens**: every token and the draft's primitives, with the current value, inserted as `var(--name)`.
- **Images**: the draft's pictures, inserted as `url('images/…')`.

Undo inside the editor undoes your typing there. The **Undo** button above the editor covers tokens only. **Remove the stylesheet** stops the theme using it, and deletes the file too unless you untick that option.

## Subsystems and details

- **The theme's details**: author (with an optional email and web address), licence, up to twenty tags, and whether the theme **has a dark mode**. This is a label, not a lock. If you untick it, the Appearance settings show the theme as light only. Someone who prefers dark mode still sees the theme in dark, using this theme's dark values where it has them and Quilltap's defaults where it does not. Click **Save the details**.
- **Subsystems**: each main area of Quilltap (the Salon, the Foundry, the Lantern and so on) can be renamed and given a description, a thumbnail for the Foundry and a picture for its own page. A field left empty keeps Quilltap's own. **None** means no picture at all.

## Files

This section lists every file in the draft with its size and what uses it, and the totals against a bundle's limits. A file marked **Unused** stays in the draft but is left out of the install. You can remove it here. A link opens Quilltap General in the Scriptorium, where the draft's folder is.

## The live preview

While a draft is open, the whole of Quilltap (sidebar, Salon, settings, everything) shows the draft, so you judge colors where they will be used. The Atelier's own editing panel keeps the default theme, so a bad experiment can never leave you unable to read the controls.

- **Stop preview** puts your usual theme back while you think. **Resume preview** puts the draft back.
- Going back to the list, opening another draft or closing the tab ends the preview. Anything unsaved is saved first.
- The preview applies only to the window you are working in. It does not change which theme you have chosen.

## The specimen gallery

The live preview only shows what happens to be on screen. To see a destructive button, an alert or a dialog, use **Calliope's Specimens**. Click **Open the gallery** at the top of an open draft or on the list of drafts, or open **Studio** and choose **Theme Gallery**. It opens as its own tab beside the Atelier, at `/calliope/specimens`.

The gallery shows every element a theme can style, each in every variant and state: the app shell, workspace tabs, home page, left rail, Salon messages and composer, character page, dialogs, settings, and the shared buttons, badges, alerts and headings. Each specimen shows its label and class name, which is what you write in **Custom CSS**.

- With a draft open in the Atelier, the specimens show the draft and update as you edit. With none open, they show the theme you are using.
- **As the window** follows your color mode. **Light** and **Dark** force one mode. **Side by side** shows both at once.
- A list of surfaces jumps to each part (in a narrow pane it is a **Go to a surface** menu). The search narrows the gallery by label or class name.
- Hover and focus states cannot be shown standing still. Point at a specimen, or Tab to it.
- The specimens are made-up. No real character, chat or file is read, and pressing anything in them does nothing.

## Inspecting what you see

To point at something instead of searching for it, click **Inspect** at the top of an open draft or in the gallery's toolbar. Until you click it again or press Escape, Quilltap stops responding to clicks. Hover over anything to see it outlined and named. Click it to open the inspector.

The inspector shows:

- the hook the element uses (or the nearest one above it);
- every token that sets its color, border, rounding or spacing, with the current value and what it follows;
- what changes on hover, focus and press;
- any of your own Custom CSS rules that reach it.

Its buttons: **Row** goes to a token's row in the draft. **Write CSS for this** adds an empty rule for the hook (starting a stylesheet if there is none). **Show in the gallery** finds the specimen. **Ask Calliope about this** hands the question to Calliope. The inspector sits on the side away from the draft; the arrow at its top moves it across. It shows the shape of things, never their text.

Without a mouse, every gallery specimen has **Inspect this** and **Show on this page**, and every hook in the CSS reference has **Inspect this**. It tells you if nothing on the page is using that hook right now.

## Calliope, the theme assistant

Calliope is an AI assistant built into the Atelier. Click **Calliope** (the button with her portrait) at the top of an open draft to open her panel. It opens beside the sections if the pane is wide enough, and in their place if not. Click the button again, or the panel's close button, to close it.

Tell her the look you want (a mood, a palette, a period, a picture) or one change ("make the sidebar darker", "card titles in small caps"). She reads the draft, looks up the tokens and hooks she needs, checks a few colors, and writes **proposals**. She never changes the draft herself. Each proposal waits on a card for your decision.

Her requests are sent to an AI model through one of your connection profiles, so each one uses that provider's tokens and may cost money. The **Calliope's settings** section below explains how to choose the model.

To end her reply early, click **Stop**, the button that takes the place of **Send** while she is working. What she has written, and any proposal she has already made, is kept. Closing her panel or reloading the page does not stop her: she finishes, and her reply is in the conversation when you come back. If she is still working when you come back, her panel shows it, with **Stop**, and **Send** returns when she is done.

## Calliope's proposals

Each proposal card has a title, her reason, and a plain description of what it changes: every token, primitive, choice and piece of stylesheet, with the value before and after. Each proposal is checked against your draft as soon as she makes it. One that would not apply, or would cause an error, goes back to her to fix and you never see it. A card also shows any **contrast it breaks** (with ratios before and after), any warnings it adds, and anything it fixes.

- **Try** shows the draft as it would be with the proposal kept, so you can judge it in place. The draft itself is unchanged. **Stop trying** puts the draft back. Trying another proposal, keeping or discarding one, or closing her panel does the same.
- **Keep** writes the proposal into the draft as if you had made the changes yourself. Its tokens, primitives and choices count as one step of Undo. Stylesheet changes go into your **Custom CSS** (a stylesheet is started if there is none). Anything you had typed is saved first.
- **Discard** sets the card aside and marks it.

If the draft changes so a proposal no longer fits, for example you edited the very rule it meant to replace, the card says **No longer applies**, with the reason, and offers **Ask her again**, which starts the request in her composer. A proposal that still applies to a draft that has moved on simply says so.

## What Calliope can and cannot do

She can change tokens, primitives, choices and the stylesheet, and use fonts and images the draft already has. Her stylesheet rules may only use the listed hooks, and go through the same checks and scoping as yours.

She cannot add, remove or change files, or change the theme's name, version or subsystem settings. Upload a new font in **Fonts** and a picture in **Images**, then she can use them. She will say so if you ask for something she cannot do.

She cannot see Quilltap. She knows your draft exactly but not what is on your screen. To show her a problem, take a screenshot with enough of the page around it to show where it is, attach it, and say what you want changed. If she cannot tell from the draft what you mean, she will ask for one. A model that cannot read pictures will ask you to describe the problem instead.

If her model cannot read pictures and you attach one anyway, the picture is not sent to her model. When you click **Send**, it goes to the profile chosen on the **Image Description** card, another model that can see, which writes a description of the picture, and she works from that description. The Image Description Settings section of [Background Models and Chat Services](chat-settings-ai-services.md) explains how that profile is chosen. Because it may be on a different provider, for example a cloud service while Calliope runs on a model on your own computer, her composer shows one line under the attached picture before you send anything:

- "This model will get a written description of your picture, not the picture." When the describer is on a different provider from Calliope's model, "Described by" and the describer's name follow, so you know where the picture will go.
- "No model here can read pictures. Describe what you see." None of your profiles can read pictures. If you send anyway, the message goes without the picture.
- No line: her model reads pictures, and the picture goes to it. There is also no line for an `.svg` file of up to 1 MB that is ordinary text, because she receives its code as text instead of a picture.

The line updates if you switch Calliope to another model after attaching a picture. What you typed is not changed.

Attaching a picture sends it nowhere. It is sent only when you click **Send**, and only to the profile the line named. Each **Send** makes one attempt. If the describer fails or refuses, nothing is sent, your message and the picture stay in the composer, and the line names the next profile Quilltap would try: "[Profile] couldn't describe your picture. We won't send your picture to [Next profile] unless you choose Send again. You can also remove the picture." When no profile is left to try, the line says the picture could not be described, and clicking **Send** again sends your message without it. If the profile named in the line is no longer the one Quilltap would use when you click **Send** (it was deleted, or your settings changed), nothing is sent and the line shows the new name, so you can decide again. Removing the picture and attaching it again starts over with the first describer. While a message is on its way you cannot remove the pictures it carries, and the paperclip and the message box are off. You can still drag another picture onto the composer. It waits for your next message. A picture from an earlier message is not sent to a describer again when you send later messages.

If you have no model that can read pictures, the most useful route is **Ask Calliope about this** in the inspector, described under Inspecting what you see above. Click **Inspect**, click the part of the page that looks wrong, then click **Ask Calliope about this**. It writes the hook and what styles it into her composer, so she knows exactly what you are looking at without a picture.

You can also attach a picture (a painting, a photograph, a swatch) and tell her what to take from it. Attached pictures are kept in the **Calliope** folder of Quilltap General. A picture you attach but never send is deleted from that folder about a week later, unless you moved, renamed or edited it. Pictures you put in the folder yourself are not touched.

## Calliope's conversations

Her conversations belong to the draft. The menu at the top of her panel lists this draft's conversations and opens on the most recent. **+** starts a new one. The bin deletes the current one, with its attached pictures, after asking. The confirmation's button reads **Delete conversation**. Deleting a draft deletes its conversations. What you kept stays in the draft whatever happens to the conversation. Her conversations are left out of global search.

The model she is using is shown at the top of her panel. Choose another there for this conversation only. The list holds only connection profiles with **Allow tool use** ticked, because she reads your draft and makes proposals by calling tools.

## Ask Calliope about something

Several places in the Atelier start a question to her with the request already written for you to finish. Nothing is sent until you press send:

- **Ask Calliope about this** in the inspector, naming the hook and what styles it now.
- **Ask Calliope** beside each error and warning the draft has.
- **Ask Calliope** beside a contrast pair that falls short in a token's row.

## Calliope's settings

Open **Settings**, choose **Appearance**, and find the **Calliope** card ([open it](/settings?section=calliope)). It has two settings:

- **Calliope's engine**: the connection profile (a saved model and provider setup) a new conversation starts on. The default is your default profile, shown as **Use my default profile**. She works by calling tools, so only profiles with **Allow tool use** ticked are listed, and she does not run on any other. If your default profile has tool use off, a new conversation starts on the first profile that allows it, in the order your connection profiles are listed in Settings. Pick a profile whose model supports tools. A reasoning model needs a generous **max tokens** setting on its profile. If her reply runs past the allowance she says it came back empty and asks you to ask again for less, or to raise the limit.
- **Let Calliope take up to … turns**: how many steps (reading, looking up, measuring, proposing) she may take on one request before she must stop and report. The default is 25. A whole new look takes more steps than one change. Quilltap also stops her if she asks the same question twice over, whatever this number is.

## Installing

When you are happy with the draft, click **Install**. The Atelier packs it into a bundle and installs it exactly as if you had uploaded a `.qtap-theme` file, with all the same checks, so an install that succeeds will load. Quilltap then switches to it and shows a "Worn with pride." message.

What happens on the way:

- **Pictures are converted for travel.** PNG, JPEG and GIF become WebP in the installed copy. Animated pictures and SVG are left alone. The draft keeps your originals.
- **Fonts are compressed.** TrueType and OpenType become WOFF2. WOFF and WOFF2 are used as they are. The draft keeps your originals.
- **Unused files are left out**, and named in the Atelier's report.
- **The draft's version goes up by one patch number** after each install, so the installed theme and the draft you keep working on never share a version.
- **Installing again replaces the earlier install** of the same theme. A draft may not use the id of a theme that ships with Quilltap.

If the draft has errors, **Install** waits and lists them. If the install itself is refused, the Atelier shows why.

## Exporting

Next to **Install** are two ways to save a theme as a `.qtap-theme` file. Neither installs anything, and neither changes the draft's version. Both check the file the way an install would before handing it over, and both wait while the draft has errors.

- **Export theme** packs the finished theme, exactly what **Install** would put on your shelf. Pictures are WebP, fonts are WOFF2, and unused files are left out. The file is named for the theme and version, such as `my-theme-0.3.0.qtap-theme`. Send this to someone who will use the theme. They install it with **Install Theme** in **Settings** → **Appearance**.
- **Export draft** packs the draft as it stands, with every file, originals and unused ones included, nothing converted. It is named like `my-theme-0.3.0-draft.qtap-theme`. Open it with **Open a theme file** to get the same draft back, in this Atelier or another. Use it for backups or to hand work to a collaborator.

## If something goes wrong

**Install is greyed out or says it is waiting.** The draft has an error. The list under the header says which. A stylesheet error is the most common cause.

**Install or an export does nothing but show a message about unsaved changes.** The last save failed. Click **Retry** in the header, then try again. If it keeps failing, check that the Quilltap server is running.

**The rest of Quilltap does not show my changes.** The preview may be stopped. Click **Resume preview**.

**The Atelier says the draft changed.** It was edited in another tab or in Document Mode. The Atelier loaded the newer version. Check your change is still there.

**A font does not appear.** A font does nothing until a font-family token uses it. Put the family at the front of a token such as one of the **Font stacks**.

**Calliope says the connection profile has tool use switched off.** The conversation's profile had **Allow tool use** unticked after the conversation began, or no profile allows tools. Pick another model at the top of her panel, or tick the box on that profile (see [Connection Profiles](connection-profiles.md)).

**Calliope's reply came back empty.** Her model ran out of output allowance. Ask for less, or raise **max tokens** on her profile.

**Calliope says she cannot do something.** She cannot add files or change the theme's details. Do that yourself.

**A contrast warning remains after I fixed one mode.** Check the other mode with **Light** and **Dark** at the top.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/calliope")`

## Related Pages

- [Making a Theme](making-a-theme.md) — a guided walk-through from blank draft to a theme you can share
- [Themes](themes.md) — choosing, installing, previewing and exporting themes
- [Appearance Settings](appearance-settings.md) — the other appearance controls
- [The Scriptorium](mount-points.md) — where Quilltap General and its `Themes/` folder live
