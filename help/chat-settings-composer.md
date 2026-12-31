---
url: /settings?section=composer-slash-commands
---

# Composer Settings: Typing, Shortcuts and Display

> **[Open this page in Quilltap](/settings?section=composer-slash-commands)**

The composer is the box at the bottom of a chat in the Salon (Quilltap's chat screen) where you type your messages. This page covers the settings that change how that box behaves: whether Enter sends or adds a new line, spellcheck, emoji and symbol shortcuts, slash commands, document references, automatic text replacement, dashes and quotation marks, and whether the chat scrolls on its own.

All of these settings are in the **Composer & Display** group of **Settings**. Click **Settings** at the bottom of the left rail, then choose **Composer & Display** in the list of groups. Each setting applies to every chat, and changes take effect straight away with no reload. For the other chat-wide settings, see [Chat Settings](chat-settings.md) and [Background Models and Chat Services](chat-settings-ai-services.md).

## Composition Mode

Composition mode changes what the Enter key does. It suits long, multi-paragraph messages.

- **Chat mode** (the default): Enter sends the message. Shift+Enter adds a new line.
- **Composition mode**: Enter adds a new line. Ctrl+Enter (Cmd+Enter on a Mac) sends.
- In either mode, Ctrl+Shift+Enter (Cmd+Shift+Enter on a Mac) sends the line as an established fact. See [Deus Ex Machina](deus-ex-machina.md).

The keys must be exactly these: Alt+Enter (Option+Enter on a Mac), for example, does not send. While an input method editor is composing a word (as when typing Chinese or Japanese), Enter finishes the word and does not send. The composer's toolbar buttons show these keys for your computer when you point at them, and every Quilltap shortcut is listed in [Keyboard Shortcuts](keyboard-shortcuts.md).

The **Composition Mode** card has two checkboxes. The first, **Start New Chats in Composition Mode**, is off by default. It only affects chats you create after changing it. In any chat you can still switch modes with the composition-mode button in the composer's toolbar. The second is described in the next section.

## Return on a Phone or Tablet Keyboard

An on-screen keyboard on a phone or tablet has no easy way to press Shift+Enter. So on a touch screen, Quilltap treats a chat in chat mode like composition mode for the Return key:

- **Return** adds a new line.
- The **Send** button sends. A keyboard with Ctrl (or Cmd) also sends with Ctrl+Enter (Cmd+Enter on a Mac), and Ctrl+Shift+Enter still sends an established fact.

This is controlled by the **On touch screens, Return adds a new line** checkbox on the **Composition Mode** card. It is on by default. Turn it off if you want Return to send on your touch screen, as Enter does on a computer.

Some things to know:

- The setting is saved in this browser only. It is not part of your Quilltap data, so it is not in exports or backups, and another browser or device keeps its own choice.
- Quilltap decides whether you are on a touch screen when you press the key, by asking the browser whether the main pointer is a finger (a "coarse" pointer). A tablet with a keyboard and trackpad attached usually reports a fine pointer, so Return sends there, as on a computer.
- Computers with a mouse or trackpad are not affected, even if the setting is on.
- Composition mode works the same on every device: Return adds a new line, and the **Send** button or Ctrl+Enter (Cmd+Enter on a Mac) sends.

In the Salon, the formatting toolbar (bold, italic, headings, the emoji and symbol buttons and so on) appears only while a chat is in composition mode. In that mode the toolbar also has a source toggle. It shows the raw Markdown of your draft in a plain text box. Edit it there if you like. Send sends what you see in the box, and switching the toggle back hands your edits to the rich editor.

## Spellcheck

The **Composer** card starts with **Spellcheck in the composer**, which is on by default. It underlines misspelled words in the Salon composer and in the Document Mode editor. The raw Markdown and plain-text source views are never underlined, so your formatting marks are not flagged as spelling mistakes.

In the Quilltap desktop app, right-click a flagged word to see suggestions or add the word to your dictionary. A web browser decides for itself what its right-click menu offers, so Quilltap cannot add those options there.

In the desktop app, Quilltap also adds your characters' names (from Aurora, the character library) to the spellchecker's dictionary, so invented names are not flagged. New characters are picked up when the page next reloads, and deleted ones drop out.

Turn spellcheck off if the underlines distract you, or if you write in a language your browser or app does not check.

## Emoji Shortcuts

Type a colon and at least two letters, such as `:smi`, `:rock` or `:tada`, and a menu of matching emoji opens next to the cursor. Choose one with the arrow keys and Enter, or click it. The emoji is inserted as an ordinary character, so it exports, searches and reaches the model like any other text. One Ctrl+Z (Cmd+Z on a Mac) turns it back into what you typed.

If you already know the shortcode, type it with a closing colon, for example `:smile:`, and the emoji is inserted at once.

The menu stays closed in the places where a colon is just punctuation: after `http`, inside times like `10:30`, in paths like `C:\Users`, and inside code. A single letter after the colon does not open it either, so `:)` stays as typed.

The formatting toolbar also has an emoji button (a small smiley) that opens a searchable grid with a **Recently used** row of your last 24 choices. In the Salon the toolbar shows only in composition mode, so in chat mode the colon menu is the way to insert an emoji. Your recent choices are stored in this browser only. The button works even when the shortcut is off.

The **Emoji shortcuts** checkbox is on by default. Turn it off if you often type colons in scripts, ratios or timestamps and the menu gets in the way. The colon menu, the emoji button and the symbol menu below also work in the other Markdown editors in Quilltap, such as character fields, system prompts, scenarios, memories, announcements and letters to the Post Office, and in Document Mode. The `#` document menu works in the Salon composer and in Document Mode. The `/` command menu and the `@` character menu work only in the Salon composer. The emoji list is downloaded the first time you use it. If it cannot load, the menu stays closed and the picker says so.

This checkbox affects only the composer and the Markdown editors. Fields whose only purpose is an emoji, such as a tag's emoji, a Group's or project's icon, and an Inventory item's or Atlas entry's emoji, always offer the colon menu, whether or not **Emoji shortcuts** is on.

## Symbol Shortcuts

Type a backslash and a name, and the matching symbol is offered: `\to` gives →, `\phi` gives φ, `\leq` gives ≤, `\infty` gives ∞. The names are LaTeX command names, the same ones used in mathematics papers. About 3,200 symbols have names. You can also describe a symbol in words (`\right arrow`, `\em dash`) or type its Unicode number (`\u2192`, `\u+2192` or `\u{1D538}`), which reaches any Unicode character, named or not.

- Capitals matter: `\phi` is φ and `\Phi` is Φ.
- To insert without opening the menu, type the full name and press Space. `\to ` becomes `→ `. If the name is not recognized, your text is left alone.
- A backslash works even right after a word or number, so `0\degc` works.
- Nothing happens inside a formula (`$$\phi$$`, `$...`, `\(...` and `\[...` stay as typed), inside code, or after a doubled backslash (`\\`). A dollar sign followed by a number counts as money, not as the start of a formula. Markdown escapes such as `\*` are not affected, because symbol names start with a letter.
- If the menu opens when you did not want it, for example in a file path, press Escape. It will not reopen for that backslash.

The toolbar has an `Ω` button that opens a symbol grid organized by Unicode block, with its own **Recently used** row, kept separate from the emoji one. It works even when the shortcut is off. The symbol list is downloaded the first time you use it.

The **Symbol shortcuts** checkbox is on by default. Turn it off if you type many backslashes in paths or regular expressions.

## Using the Shortcut Menus from the Keyboard

The emoji menu, the symbol menu, the `@` character menu, the `/` command menu and the `#` document menu all use the same keys.

- **Up and Down arrows**, or **Ctrl+N and Ctrl+P**: move the highlight.
- **Enter** or **Tab**: insert the highlighted row.
- **Space**: also inserts the highlighted row, but only after you have moved the highlight yourself. Until then, Space keeps its normal meaning, so a menu that opened by accident never swallows your next word.
- **Escape**: close the menu and keep what you typed. It stays closed for that trigger until you start a new one.

## Impersonated Lines in the Character's Own Words

When you take over a character's seat with the **Impersonate** button, you can have that character restate your line in their own voice before it posts. This setting controls when that review window appears. Under **Impersonated lines in the character's own words** the options are:

- **Never** (the default): your line posts exactly as typed.
- **Ask each time**: a window opens showing your draft. No model is called until you choose **Restate in their voice**. **Send as written** (or Cmd/Ctrl+Enter) posts your own words.
- **Always restate**: the window opens and the character starts restating your draft immediately. You can still choose **Send as written**.

The window only appears for seats you took with **Impersonate**. It does not appear when you speak as a character you play (a seat set to *User (you type)*), when you send only attachments or tool results, or when a line begins with a Carina address such as `@Name:`. Restating calls the character's own model, so it uses tokens and can cost money. See [Impersonation Voice](impersonation-voice.md) for what the character is told and how to review the result.

## Slash Commands

Type `/` at the start of a word in the Salon composer and a menu lists what the composer can do for you. Keep typing to narrow the list: `/atta` finds **Attach file**, and `/wear` finds every command with "wear" in its words. Use the keys described above, or click, to choose.

The menu contains:

- Composer actions: `/attach` (a file from your computer), `/library` (a file already in your library), `/image` (generate an image), `/announce` (insert an announcement), `/mail` (write a letter for the Post Office), `/inform` (tell the cast something out of character), and `/deus` (post the line as established fact, if Deus Ex Machina is available in the chat).
- `/tool` opens [Run Tool](run-tool.md), and `/pascal` opens [Pascal's Workbench](custom-tools.md) tools (only listed when the chat has custom tools).
- Dice: `/roll` opens the dice tool where you set the sides and count. `/d6`, `/d20`, `/coin` and `/bottle` roll at once.
- Every tool that Run Tool lists, under its own name (for example `/wardrobe_wear`), and every custom tool in the chat. A custom tool that is set up per character appears once for each character, labelled "as" that character's name. Tools that Run Tool shows as unavailable (for example, with no image profile or project) do not appear. Run Tool itself tells you why.

A tool that needs nothing from you runs the moment you choose it, and the result appears in the chat. A tool with any parameters opens its form, with defaults filled in, so you can review them and press Run. A command from the menu is always public. To whisper a run to specific characters, open it from the Run Tool dialog and use the option there.

Choosing a command removes the `/word` you typed. Ctrl+Z brings it back. The menu only opens when the slash starts a word (after a space, at the start of a line, or after an opening bracket or quotation mark), so `and/or`, `10/15`, web addresses, file paths and code are left alone. Commands take no arguments, and Document Mode has no slash commands.

The **Slash Commands** card has one checkbox, **Slash commands**, on by default. Turn it off if your writing often starts words with a slash, such as `/me` emotes. The composer's buttons and the sidebar's Run Tool are not affected.

## Document References

A document reference points a character at a document in the Scriptorium (Quilltap's document stores), so you do not have to paste the text into your message or describe where the file is.

1. In the Salon composer, type `#` followed by part of a file name or folder name, for example `#scen` or `#scenes/01`.
2. A menu lists the matching documents, best match first, with the name of the store each one is in. Matching ignores upper and lower case. It looks at file names and paths only, not at the text inside a document. The menu shows up to 12 documents, so keep typing to narrow it.
3. Choose one with the keys described above, or click it.

The `#` and the letters you typed are replaced by a chip showing the document's path, followed by a space. The chip is one unit: Backspace removes all of it, and Ctrl+Z (Cmd+Z on a Mac) brings back what you typed. Click a chip to open its document. In the raw Markdown view, a chip is written as `#[path](qtap://Store/path)`, and that is also how it is stored in your message.

When you send the message, each character who answers it is told about the document once:

- A character who has the `doc_read_file` tool receives a short note giving the document's address. Nothing from the document is added to the message. The character opens the document when it needs it, which costs a tool call. If the character is not allowed to read that document, the tool refuses and the character can say so.
- A character who does not have that tool receives the document's text with your message, in the same way as a file you attach. This is what happens in a chat that does not belong to a project, because characters get the document tools only in a project chat (see [Document Editing Tools](document-editing-tools.md)), and when the **Document Editing** tools are switched off for the chat. A long document adds its full length to the cost of that reply. A Markdown document whose front matter says `character_read: false` is not sent this way.

A reference names a document by its store and path. If the document is deleted, moved or renamed afterwards, the chip is marked **Missing document** and the reference is skipped when you send. Your message still contains the path as text.

Renaming the store does not break a reference. A store still answers to the name it had when you made the reference, unless you later give that name to another store. See [The Scriptorium: Document Stores](mount-points.md).

The menu opens only when `#` starts a word and a letter, digit or other file-name character follows it directly. A Markdown heading (`# Title`), a `#` by itself, and a `#` inside a word such as `C#` are left alone. A space ends the search and closes the menu. Document references also work in Document Mode's editor, where a chip is a link from one document to another.

The **Document References** card has one checkbox, **Document references**, on by default. Turn it off if you often start words with `#`, such as hashtags or issue numbers. Turning it off only stops the menu: references already in your text still appear as chips and still reach the character when you send.

## Auto-Scroll

The **Auto-Scroll** card has one checkbox, **Chase each reply to its end**.

- **Off** (the default): the page stays where you are while a reply arrives, so a long reply does not carry you away from what you are reading. When you have scrolled up, or a reply has grown past the bottom of the page, a **jump to latest** button appears in the lower corner.
- **On**: when a reply finishes or a new message arrives, the chat scrolls to the newest message, but only if you were already near the bottom.

In both modes, sending a message scrolls you to the bottom, and opening a chat starts you at the bottom.

## Text Replacement

Text replacement works like autocorrect. When you type a trigger word and then press a word-ending key (Space, Tab, or one of `. , ; : ! ?` and `)`), Quilltap swaps the trigger for your replacement. For example `teh` becomes `the`, and `omw` becomes `on my way`. One Ctrl+Z (Cmd+Z on a Mac) restores the trigger.

It works in the Salon composer and the Document Mode rich editor. It does not change pasted text, mid-word edits, or the raw Markdown and plain-text source views. Enter does not count as a word-ending key, so type a space before Enter if the replacement should apply to the last word of a message.

The **Text Replacement** card contains:

- **Text replacement (autocorrect)**: the master switch, on by default. Turning it off keeps your rules but stops them firing.
- **Add a rule**: type a **Trigger** (up to 100 characters) and a **Replacement** (up to 1,000 characters), then press **Add**. Tick **Case-sensitive** if the rule should match only that exact capitalization. Without it, any capitalization matches and the replacement is inserted exactly as you wrote it.
- **Rules**: the list of your rules. Edit a trigger or replacement in place; it saves when you leave the field or press Enter. The **Case** and **On** checkboxes change how a rule matches and whether it is active, and **Delete** removes it.
- **Try it**: a scratch box for testing a rule. Nothing typed there is saved.

Triggers and replacements are plain text only. There are no patterns, multi-line snippets or cursor positioning. If a case-sensitive rule and a case-insensitive rule share a trigger, the case-sensitive one wins when its capitalization matches. Quilltap may refuse a second rule with the same trigger and case setting, and shows a message if it does.

## Smart Typography: Quotes, Dashes and Ellipsis

The **Smart Typography** card has two groups of settings that behave very differently.

### Curly quotes (display only)

**Curly quotes when displaying messages** is off by default. When on, messages show “curly quotes” instead of straight quotes, in the Salon, the help chat, thinking blocks and the Brahma console alike. Only the display changes. Exports and backups always carry the straight quotes you typed. The stored message and what is sent to the model stay exactly as typed, and turning the setting off puts everything back. Code, formulas and link addresses are never changed. If your roleplay template uses the quotation mark as a delimiter, that chat keeps straight quotes. A word that starts with an apostrophe, such as `'tis` or `'80s`, may show an opening quote mark instead. The text itself is not changed.

### Dashes and ellipsis (change your text)

These write real characters into your message as you type:

- **Dashes**: two hyphens (`--`) become an en dash (–), and three (`---`) become an em dash (—). A fourth hyphen leaves them as typed.
- **Ellipsis**: three periods (`...`) become an ellipsis (…).

Both are on by default. Press Backspace right after a replacement, or Ctrl+Z (Cmd+Z on a Mac), to get the original characters back. They apply in the Salon composer and the Document Mode rich editor, and do not apply inside code, in source views, to pasted text, or while an input method editor is composing. Turn dashes off if you often write command-line flags like `--verbose` in ordinary prose. Dashes are not a display-only option because a display rule would show `--verbose` as `–verbose` with no way to see why. Dashes and ellipsis become part of the message and stay in exports. The **Try it** box on the card lets you test both. Nothing typed there is saved.

### Warnings about suspicious punctuation

**Warn about punctuation that looks wrong** is on by default. In the Salon composer it underlines marks that are likely to confuse the formatting. Hover over a mark to see the reason. The checks include:

- a double quote opened inside dialogue that is already open (use single quotes for a quote within speech);
- a closing quote with nothing to close;
- a quote stranded between spaces, or jammed between two words (`"Hello,"she said`);
- dialogue that never closes;
- an `*`, `((` or `))` with no partner.

Nothing is corrected for you, and marks you are still in the middle of typing are not flagged. An inch mark after a number (`6"`), a lone `*` between spaces (`2 * 3`), a `* * *` scene break and anything in code are left alone. The warnings exist only on screen and are not stored or exported.

With a roleplay template that leaves narration unmarked and puts dialogue in double quotes (such as Novel), the composer also previews narration in a different color and shows asides in double parentheses in the out-of-character colors. If your draft has narration but no opening quotation mark at all, the narrated lines are underlined with dots as a reminder. A single `"` anywhere in the draft removes the reminder. These previews appear regardless of the warnings setting.

## Common Questions

**The emoji or symbol menu does not appear.** Check that **Emoji shortcuts** or **Symbol shortcuts** is on. You need at least two letters after the trigger. The menus do not open inside code, inside formulas, or in the middle of things like `10:30`. If the catalogue cannot load, the menu stays closed and the toolbar picker tells you so.

**Enter sends my message when I want a new line.** The chat is in chat mode. Press Shift+Enter, or switch the chat to composition mode from the toolbar. On a phone or tablet, check that **On touch screens, Return adds a new line** is on in the **Composition Mode** card.

**Return adds a new line on my phone, and I want it to send.** Turn off **On touch screens, Return adds a new line** in the **Composition Mode** card. The change applies to this browser only.

**The `/` menu opens when I only wanted a slash.** Press Escape, or turn off **Slash commands**.

**The `#` menu opens when I only wanted a hash sign.** Press Escape, or turn off **Document references**. Escape keeps what you typed.

**The `#` menu does not list my document.** Only file names and paths are searched, so type part of the name, not words from inside the document. A frozen store's documents are listed. A store that came from an import and points at a folder is not listed until you unfreeze it in the Scriptorium. The private stores of archived characters are not listed. If the menu says that some shelves could not be read, a store is damaged or unavailable, and the document may be in it. Quilltap's log has the reason.

**A chip says Missing document.** The document was deleted, moved or renamed after you made the reference. Remove the chip and make a new one with `#`. Renaming the document's store does not cause this, unless its old name was then given to another store.

**The character did not read the document I pointed at.** A character with tools decides for itself when to open the document. Ask it directly to read the document. If it reports that it cannot find or open the file, the document is outside what that character is allowed to read. See [The Scriptorium](mount-points.md) for which stores a character can reach.

**A replacement fired where I did not want it.** Press Ctrl+Z (Cmd+Z on a Mac) once, then switch the rule's **On** checkbox off or change its trigger.

**Curly quotes show but my exported text has straight quotes.** This is expected. Curly quotes are display only, and exports and backups contain what you typed.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=composer-slash-commands")`

## Related Pages

- [Chat Settings](chat-settings.md) — Where each chat-wide setting lives and what the rest do
- [Background Models and Chat Services](chat-settings-ai-services.md) — The cheap model, image descriptions, memory, compression and logging
- [Impersonation Voice](impersonation-voice.md) — Having a character restate your impersonated lines
- [Run Tool](run-tool.md) — The tools you can run from the composer
- [The Scriptorium](mount-points.md) — Document stores, and which documents a character can read
- [Document Editing Tools](document-editing-tools.md) — The tools a character uses to open a document
- [Taboo](taboo.md) — Phrases characters must avoid (separate from correcting your own typing)
- [Appearance Settings](appearance-settings.md) — How the Salon looks
- [Keyboard Shortcuts](keyboard-shortcuts.md) — Every shortcut in one list
