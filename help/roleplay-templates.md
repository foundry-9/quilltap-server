---
url: /settings?section=roleplay-templates
---

# Roleplay Templates

> **[Open this page in Quilltap](/settings?section=roleplay-templates)**

A roleplay template is a set of formatting rules for a chat. It tells the AI how to mark dialogue, actions, thoughts and out-of-character remarks, and it tells Quilltap how to display each of those. Use one when you want every reply to look the same, for example actions in asterisks and speech in quotes, or plain prose like a novel.

Templates are chosen per chat. You can set a default for new chats, and a project can have its own default. This page explains what a template is and how it behaves. To create or edit templates, see Roleplay Templates Settings. To pick a template inside a chat, see Using Templates in Chats.

## What a template does

A template has two jobs.

1. **It instructs the model.** The template's text (its LLM Prompt) is added to the instructions sent to the model on every reply. A model is the AI that writes the replies. It reads the rules and tries to follow them.
2. **It styles the display.** The template also tells Quilltap how to recognize each kind of text in a message, so narration, dialogue and asides can be shown in different styles. The same rules drive the formatting buttons in the message composer.

The template does not change what your characters think or say. It only changes how the text is marked and shown. Formatting rules belong in a template, and personality belongs in the character's system prompt.

## The built-in templates

Quilltap ships three templates. They are read-only, but you can copy any of them and change the copy.

| Template | Narration and actions | Dialogue | Other marks |
|---|---|---|---|
| **Standard** | `*in asterisks*` | `"in quotes"` | `_emphasis_` in underscores, `((out of character))` in double parentheses |
| **Quilltap RP** | `[in square brackets]` | bare, with no marks | `{thoughts}` in braces, `*emphasis*` in single asterisks, `// ` at the start of a line for an out-of-character aside |
| **Novel** | plain prose, no marks | `"in quotes"`, straight or curly | `*emphasis*` in single asterisks, `((out of character))` in double parentheses |

### Standard

Standard is the traditional chat roleplay style. Actions and narration go between asterisks, speech goes in double quotes, and out-of-character comments go in double parentheses. Emphasis (a stressed word, a title, a foreign phrase) goes between underscores and is shown in italics.

### Quilltap RP

Quilltap RP uses brackets for narration and braces for a character's inner thoughts. Speech has no marks at all. An out-of-character remark starts with `// ` and the whole line is styled as an aside.

### Novel

Novel makes a chat read like printed fiction.

- Narration is plain prose with no marks. It is shown upright in a slightly quieter color, so the dialogue stands out.
- Dialogue goes in double quotation marks, straight or curly. Speech that runs over several paragraphs may leave every paragraph unclosed except the last, as printed fiction does.
- Emphasis is a word between single asterisks. The asterisks are hidden and the word is shown in italics.
- Double asterisks have no meaning in Novel. `**word**` is shown as plain text, never bold.
- Out-of-character talk goes in double parentheses.

While you type under Novel, the composer shows which parts are narration and which are asides. If your draft has narration but no opening quotation mark anywhere, the narrated lines get a dotted underline. It is a hint that you may have forgotten to put speech in quotes. It disappears once you type a quote. See The Composer and Your Typing for details.

## Emphasis, bold and narration are separate

The built-in templates keep three things apart.

- **Who is speaking** (narration, dialogue, a thought, an aside) is shown by color and style.
- **Emphasis** is shown by italics only. It has no color of its own, so an emphasized word inside narration still looks like narration. Inside text that is already italic, it is shown upright instead, as a printer would set it.
- **Force**, such as a shout, is shown by bold, in the templates that keep bold.

Ordinary Markdown emphasis (`*word*` or `_word_`) is styled the same way as the template's own emphasis mark.

## Placeholders

A template's text can contain `{{char}}` and `{{user}}`. Quilltap replaces them with the responding character's name and your name when it builds the message to the model. If you play more than one character in a chat, `{{user}}` is the first of them that is present, whichever one you are speaking as.

## Where a template comes from

A chat gets its template in this order, from most specific to least:

1. The template you pick for that chat, either on the **New Chat** form or later in the chat's sidebar.
2. The default template of the project the chat belongs to. Set it in the project's **Model Behavior** card under **Default Roleplay Template**. See Project Settings.
3. Your global default template. Set it in Settings under **Roleplay Templates**.
4. None, if no default is set.

Changing a default affects only chats created afterward. The default is applied once, when the chat is created (or imported from SillyTavern, which uses the global default). A chat set to **No Template** stays that way until you pick a template in its sidebar.

## Narration delimiters

When you build your own template you must say how narration is marked. This is the **Narration Delimiters** setting. Quilltap uses it to tell narration from speech, not only to style it. There are three choices:

- **Same open and close**: one marker on both sides, such as `*`.
- **Different open and close**: a pair, such as `[` and `]`.
- **None, plain prose**: narration has no marks, as in Novel. Everything outside the other marks is treated as narration.

Speech is whatever is not marked as narration. If your template shows speech in quotes, that is a display rule, and Quilltap still needs to know how narration is marked.

## Formatting delimiters

Beyond narration, a template can have any number of formatting rules, called formatting delimiters. Each rule creates a button in the composer toolbar and a style for matching text, in the live chat and in saved views alike. There are three kinds.

- **Wrap** marks a span of text between an opening and a closing marker, such as `*action*` or `[action]`. The markers can be the same or different. A wrap can also accept curly quotes where you typed straight ones, and it can be allowed to run to the end of a paragraph without a closing marker.
- **Line prefix** marks the start of a line and styles the whole line. Quilltap RP uses `// ` this way for out-of-character asides.
- **Tag prefix** is a bracketed token at the start of a line, such as `[CAPTAIN] All hands on deck!`. It styles the whole line when the token matches a pattern you choose. The default pattern accepts uppercase letters and scripts without case, and rejects lowercase, so `[captain]` would not match. Quilltap provides the building block and no ready-made "ranks" template.

In the composer, a line prefix button marks every line you have selected, blank lines included. If every one of those lines already has the marker, the button removes it. In the rich editor, code blocks are skipped, and so are tables unless your selection stays inside one cell. A tag prefix button puts empty brackets at the start of the line where your selection begins, ready for you to type the token. Bold text, links and other formatting on the line stay as they are.

A wrap can contain another wrap, so emphasis inside dialogue is styled where it stands, a few layers deep.

Each rule can hide its own markers when the message is shown. The markers stay in the stored text and in what the model writes, and only the display is tidied.

## Markdown inside delimiters

Normal Markdown, such as italics, still works inside a delimiter when the delimiter hides its markers and the whole paragraph is wrapped. When a delimiter shows its markers, or the wrap sits in the middle of a line, Markdown characters inside it are shown as typed, so the markers are not confused with Markdown.

A template can also take the asterisk away from Markdown completely. A single `*` is then an ordinary character that the template's own marks can use. A doubled `**` is dropped from the display. Scene breaks (`* * *`), list bullets and code are left alone. Novel works this way.

## Dialogue without a template

If a chat has no template, or a template has no display rules of its own, Quilltap falls back to built-in conventions. They recognize double quotation marks, straight (`"like so"`) or curly. This matters because most models write curly quotes and word processors paste them.

Single quotes are deliberately not treated as speech. An apostrophe looks the same as a single quotation mark, so treating them as speech would style half of ordinary English as dialogue. If your convention really uses single quotes for speech, declare it in your own template's rules.

A template that has its own display rules uses those and ignores the fallback.

## Built-in and custom templates

Built-in templates carry a **Built-in** badge, cannot be edited or deleted, and can be copied. Custom templates are the ones you make. They appear under **My Templates**, belong to your Quilltap instance and are not shared unless you export them.

## If something goes wrong

**The model does not follow the template.** The template is only instructions. A weaker model may ignore them, and a character's own system prompt may contradict them. Check that the template is selected for the chat, remove conflicting formatting rules from the character prompt, and try a more capable model.

**Old messages did not change when I switched templates.** The model writes new replies in the new format. Old messages keep the text they were written with, so a chat can show mixed formatting after a switch.

**My dialogue is not styled.** If the dialogue is in single quotes, see the section on dialogue without a template. If the chat has a custom template, check that it has a rule for speech.

**New chats do not use my default.** Defaults apply only to chats created after you set them, and a project's default wins over the global one.

**An older chat has no template although a default is set.** Defaults are applied when a chat is created, not afterward. Pick a template for the chat in its sidebar.

**I deleted a template and my chat lost its formatting.** A chat that points at a deleted template gets no template instructions. Choose another template for the chat.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=roleplay-templates")`

## Related Pages

- [Roleplay Templates Settings](roleplay-templates-settings.md) — create, edit, copy and delete templates, and set the default
- [Using Templates in Chats](templates-in-chats.md) — choose or change a template for one chat
- [The Composer and Your Typing](chat-settings-composer.md) — formatting buttons and the typing hints
- [Project Settings](project-settings.md) — a project's default template
- [Prompts](prompts.md) — reusable prompts for characters
