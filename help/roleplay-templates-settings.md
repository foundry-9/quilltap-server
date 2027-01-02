---
url: /settings?section=roleplay-templates
---

# Roleplay Templates Settings

> **[Open this page in Quilltap](/settings?section=roleplay-templates)**

The **Roleplay Templates** card is where you choose the default template for new chats, look at the built-in templates, and create or edit your own. A roleplay template is a set of formatting rules for chat: how dialogue, actions and asides are marked, and how they are shown. For what templates are and how they work, see Roleplay Templates.

The card is in Settings, in the **Characters & Prompts** group. It has three parts: **Default Template**, **Built-in Templates** and **My Templates**.

## Setting the default template

The default is the template that new chats start with.

1. In the **Default Template** section, open the **Template for New Chats** list.
2. Choose a template, or choose **None (no formatting template)**.

The change saves as soon as you pick it. A "Saving..." note appears briefly, then a message confirms "Default template updated successfully".

What the default does and does not do:

- It applies only to chats you create afterward. Existing chats keep their own template.
- Any chat can override it. You can pick a different template on the **New Chat** form or later in the chat's sidebar.
- A project can have its own default, which wins over this one for chats created in that project.
- The default is applied when a chat is created. A chat set to **No Template** keeps no template, and changing the default does not change existing chats.

Change the default when you start a new kind of project, or when you have made a template you now prefer.

## Built-in templates

The **Built-in Templates** section shows the templates that ship with Quilltap: **Standard**, **Quilltap RP** and **Novel**. Each card has a **Built-in** badge, and **Preview** and **Copy as New** buttons. They cannot be edited or deleted.

- Click **Preview** to read the full description, the list of formatting delimiters and the LLM Prompt (the text sent to the model). The preview window has **Copy as New** and **Close**.
- Click **Copy as New** to make an editable copy. The form opens with the built-in's settings and the name followed by "(Copy)". Change what you like, then click **Create Template**. The copy appears under **My Templates**.

Copying a built-in is the easiest way to start your own. Novel is built entirely from the options in the editor, so a copy of it can be rearranged freely.

## Creating a template

1. In **My Templates**, click **Create Template**. The form opens in a window. Once you have changed something in it, clicking outside the window does nothing, and pressing Escape asks before discarding your changes. See Dialogs, Confirmations and Messages for how dialogs treat unsaved work.
2. Fill in the fields described below.
3. Click **Create Template**.

The button stays disabled until the name and the LLM Prompt are filled in, and until the narration setting is complete. If saving fails, the error appears at the bottom of the form and your work stays in place. Click **Cancel** to close without saving. A message confirms "Template created successfully" or, after an edit, "Template updated successfully".

## The template form

### Name and Description

**Name** is required and can be up to 100 characters. Use a name you will recognize in a list, such as "Dramatic" or "Script format". **Description** is optional and can be up to 500 characters. It appears under the name on the card.

### LLM Prompt

The **LLM Prompt** is required. It is the instruction sent to the model on every reply. State the rules plainly and include a short example.

- Say how each element is marked. For example: "Put actions and narration between asterisks. Put speech in double quotes."
- Show a correctly formatted sample. Models copy an example more reliably than they follow a list of rules.
- Use `{{char}}` and `{{user}}` where a name is needed. Quilltap replaces them with the responding character's name and your name.

Click **Draft formatting instructions** to append a starter paragraph, written from the delimiters you have set, to the end of the prompt. It knows about unmarked narration, curly quotes, paragraphs that run unclosed, and a template that has taken the asterisk away from Markdown. The paragraph is only a starting point. Edit it freely, because the text in the editor is exactly what is sent to the model. The button is disabled while narration is set to a marker with nothing typed in it and no delimiters have been added. It works when narration is **None — plain prose**.

### Narration Delimiters

**Narration Delimiters** is required. It tells Quilltap how narration is marked, so it can tell narration from speech. Choose one:

- **Same open & close**: one marker on both sides. For example `*` gives `*She sighed.*`.
- **Different open & close**: an opening and a closing marker. For example `[` and `]` give `[She sighed.]`.
- **None — plain prose**: narration has no marks, as in a novel. Choosing this also turns on **Style unmarked text**.

### Unmarked Text

Unmarked text is whatever no delimiter claims. In a template with plain-prose narration, that is the narration itself. To give it a style:

1. Tick **Style unmarked text**.
2. Enter a **Style (CSS class)**. Start typing, or pick a suggestion. **Plain** has no color of its own and is meant to be dressed with flourishes. **Quiet** also has no chip, but uses a softer text color so narration recedes beside dialogue. Novel uses Quiet.
3. Optionally set **Flourishes** (see below).

Unmarked styling never overrides text that a delimiter has claimed, or a line styled by a line-prefix or tag-prefix rule.

### Markdown asterisks

The box **Markdown reads asterisks as bold and italic** is ticked by default. Leave it ticked for most templates. If you untick it:

- A single `*` becomes an ordinary character that your own delimiters can use, for example as an emphasis mark.
- A doubled `**` means nothing and is dropped from the display, so a stray `**word**` from the model appears as plain "word".
- Scene breaks (`* * *`), list bullets and code are not affected.
- The composer's **Bold** button is removed for chats that use the template.

### Formatting Delimiters

Click **+ Add Delimiter** to add a formatting rule. Each rule is defined once and drives both a composer toolbar button and the styling of matching text. Use **Remove** on a rule to delete it. Choose a **Kind**:

- **Wrap** styles text between an opening and a closing marker. Choose **Same** for one marker on both sides or **Pair** for two different markers, then type them. Two options apply to wraps: **Straight quotes also match curly ones** makes a `"` also match `“` and `”` (and likewise for single quotes), and **May run unclosed to the end of a paragraph** supports speech carried over several paragraphs.
- **Line prefix** styles the whole line that begins with a marker. Enter the **Line marker**, for example `// `.
- **Tag prefix** styles the whole line that begins with a bracketed token, such as `[CAPTAIN] All hands on deck!`. Enter the **Brackets** and a **Token pattern**. The token pattern is a regular expression (a text-matching pattern). The default accepts uppercase letters and scripts without case but never lowercase. Edit it to suit, for example `\d+` to match a number.

Every rule also has these fields:

- **Name** (up to 50 characters) is the label shown in the button's tooltip.
- **Button Label** (up to 10 characters) is the short text on the composer toolbar button.
- **Style (CSS class)** is the look of the text. Pick one of the built-in styles or type a class from your theme. The built-in choices are Plain, Emphasis, Quiet, Narration, Dialogue, Out of Character, Inner Monologue, Style 1 to Style 4 (high contrast), Danger, Warning, Success, Info, Muted and Code. Emphasis is italic, and appears upright inside text that is already italic.
- **Conceal the marks when rendered** hides the delimiters in the finished display and keeps the style. The marks stay in the stored text and in what the model writes.

### Flourishes

Under each rule, and under unmarked text, you can add **Flourishes** on top of the chosen style: **Bold**, **Italic**, **Reverse** (swap text and background colors), **Underline** (none, single or double), **Border** (none, solid or dashed) and **Font** (Default, Sans, Serif, Mono, Display or Script, taken from the theme). They combine freely.

### Nesting and limits

A rule's span can contain another rule's span, up to a few layers deep, so emphasis inside dialogue is styled where it stands. A style class name can contain only letters, digits, underscores, hyphens and spaces, and a name with other characters is refused when you save. A matching pattern can be up to 500 characters and cannot use nested repetition such as `(a+)+`, which can freeze the display. Patterns that break these rules are refused on save.

## Editing, copying and deleting your templates

Each card under **My Templates** has **Preview**, **Edit** and a delete control. It has no **Copy as New** button, so to duplicate one of your own templates, create a new one and copy its text across.

- **Edit** opens the same form. Click **Save Changes** when done. Changes apply to every chat that uses the template, starting with the next reply. For a character who answers through [The Courier](the-courier.md), click **Use full context** on their next turn to send the new text.
- **Delete** asks "Delete this template?" in a small box. Click **Delete template** to go ahead. Deletion is permanent. A chat that used the deleted template then has no template instructions, so choose another for it.

## Making a good template

1. Start by copying the built-in that is closest to what you want.
2. Make a test chat and select the template in the chat's sidebar. See Using Templates in Chats.
3. Send a few messages and check that replies follow the format. If not, tighten the LLM Prompt and add an example.
4. Give the template a clear name, so you can tell variants apart.

## If something goes wrong

**Create Template or Save Changes is greyed out.** Fill in **Name** and **LLM Prompt**. Unless narration is set to **None — plain prose**, the narration marker (and the closing marker for a pair) must also be filled in.

**The save fails.** Read the error shown at the bottom of the form. It often points to a style class name with a disallowed character, or to a pattern that is too long or unsafe.

**Edit is missing on a card.** Built-in templates cannot be edited. Use **Copy as New**.

**My new template is not in the chat's list.** Reload the page. Templates you create appear in the chat sidebar's **Roleplay Template** list and on the **New Chat** form.

**New chats ignore my default.** Check **Template for New Chats** is not on **None**, and check whether the project has its own default.

**The model does not follow my format.** The LLM Prompt may be vague, or the character's own prompt may contradict it. Add an example, and remove formatting rules from the character prompt.

## In-Chat Settings Access

Characters with help tools enabled can read your roleplay template configuration during a conversation using the `help_settings` tool with `category: "templates"`. This returns the list of your templates (names, descriptions, and default status) and which template is set as the default for new chats. Ask a help-tools-enabled character something like "What roleplay templates do I have?" and it will produce the inventory.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=roleplay-templates")`

## Related Pages

- [Roleplay Templates](roleplay-templates.md) — what templates are and how they behave
- [Using Templates in Chats](templates-in-chats.md) — choose a template for one chat
- [The Composer and Your Typing](chat-settings-composer.md) — the toolbar buttons your delimiters create
- [Project Settings](project-settings.md) — a project's own default template
- [Themes](themes.md) — the style classes that built-in styles use
- [Dialogs, Confirmations and Messages](dialogs-and-messages.md) — closing dialogs and keeping unsaved work
