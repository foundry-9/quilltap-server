---
url: /custom-tools
---

# Pascal's Workbench

> **[Open this page in Quilltap](/custom-tools)**

Pascal's Workbench is a visual editor for custom tools. A custom tool is a small JSON file that defines a dice roll (or other random draw), a table of outcomes, and optional consequences such as changing a character's outfit. Characters can call the tool in a chat, a trigger phrase can run it, and you can run it yourself from the composer. You can write these files by hand (see [Custom Tools](custom-tools.md) for the file format), but the Workbench builds a valid file for you and lets you test it before any chat uses it. Its form cannot write an invalid file.

Pascal is Quilltap's name for the dice-and-games side of the program. When a custom tool runs, "Pascal" announces the result in the chat.

## Where to find it

- Open **Objects** in the main menu and choose **Custom Tools**. While it shows the list of tools, the tab and the page are titled "Custom Tools · Pascal's Workbench". With a tool open, the tab shows the tool's name.
- In **Settings**, open the **Games & Tools** group, find the **Custom Tools** card, and click **Open Pascal's Workbench**.
- In a chat, open the custom-tools dialog from the composer (the message box). Each tool in the list has an "Open on Pascal's Workbench" button, and **New contrivance…** at the bottom starts a new tool.
- In the Scriptorium (Quilltap's document stores), a `Tools/*.tool.json` file has an **Open in Pascal's Workbench** row action.

The Workbench works even when the **Custom tools** setting is off. That setting only controls whether models are offered the tools and whether the composer shows its button.

## The library

The Workbench opens on the library, a list of every custom tool in every document store, frozen ones included. Unlike the chat's tool list, it hides nothing: if two stores define the same name, or a file is broken, you see it here.

Use **Search by name, title, or description…** to filter, and tick **Group by store** to sort the cards under their store names. Click **New contrivance** to start a new tool.

Each card shows the tool's title, its name, its description and a row of badges:

- The store it lives in, plus what that store is attached to (a project, a group, a character's vault (the document store Quilltap keeps for that character), Quilltap General, or nothing).
- **disabled**, **gated**, **whisper**, **oracle**, and **✦ N phrases** (it listens for trigger phrases). A small hand icon next to the title means the tool holds each roll for you.
- The roll type (**range**, **dice** or **object dice**), the number of parameters and outcomes.
- **read** or **write**, the tool's effect. A tool that only rolls and announces is a read. A tool with any side effect (a value written, an outfit changed, an object picked up, a log line) is a write. In [Storyteller Mode](storyteller-mode.md) a character must bid Lookup to run a read tool and Act to run a write tool.
- **this name is defined in N places**, when the same name exists in several stores.

Each card also has buttons to open, duplicate (a copy opens unsaved, ready to save elsewhere) and delete the file. Delete asks you to confirm with **Delete tool** and removes the file for good. If the file is attached to a chat message, Quilltap then lists the messages and asks a second time. Click **Delete file** to delete it anyway, or **Cancel** to keep it. **reveal in Scriptorium** opens the store.

## Tools that will not load

A file that fails to read appears under **Cards that would not read**, with the loader's explanation. Click **Repair** to open it in repair mode (described below). A store can seat at most 64 tools in one chat's roster. If a store holds more, the library says so, and the extras are left out when a chat is set up.

## Which tool wins when names collide

When several stores define a tool with the same name, a chat uses the nearest one: the rolling character's own vault first, then their groups' stores, then the project's stores, then the General store. A tool in another character's vault is available only to that character. The library cannot tell you which one a given chat will use, because that depends on who is rolling. It only warns you about the collision.

## The editor

Click a card (or **New contrivance**) to open the editor. The form is on the left. The **Form** and **JSON** switch at the top changes between the form and a raw JSON editor, and the dice button hides or shows the proving bench (the test panel on the right, described below). **Library** returns to the list. A dot next to the title means unsaved changes; with unsaved changes, **Library** asks first, and **Discard changes** leaves them behind while **Keep editing** stays in the editor.

The form has these parts, from top to bottom: the tool itself, who may reach for it, parameters, the roll, the oracle, side effects, and the outcome table. Each is described below. Press **Save** to write the file. **Save As…** writes a copy to another store and leaves the original alone.

## The tool itself

- **Title** is optional. If you leave it blank, Quilltap shows the name in title case. Up to 80 characters.
- **Chip label** is optional text that names each run on its chip and in the announcement heading. It can use placeholders such as `{{value}}` and `{{params.name}}`. Up to 160 characters.
- **Name** is the tool's identity: lowercase, starting with a letter, 1 to 64 characters. Typing a title first suggests a name until you edit the name yourself. The suggestion drops apostrophes and accents, so "The Baron's Café" suggests `the_barons_cafe`.
- **Description** (up to 500 characters) says what the tool does in the story. A model reads it to decide when to use the tool, so write it for the model.
- **Disabled (tombstone)** hides this name from this store and from every farther store. Use it to switch off a tool you inherit from a wider store.
- **Reveal the odds**: when off, models see only the name, description and parameters, not the numbers behind the table.
- **Results** chooses **announced publicly** or **whispered** as the default for new runs.
- **The character announces it**: the character who rolled delivers the outcome under their own name instead of Pascal.
- **Let me take a hand in each roll**: each run started by a character or a trigger phrase is held for your approval before it is announced. See the section on intervention below.

## Trigger phrases

Trigger phrases are words that run the tool with its default parameters when anyone says them in a chat. Type a phrase and press Enter (or click **Add**). You can add up to 8, each 3 to 80 characters. Matching is plain text and ignores case.

Triggers only work in a chat where **Auto-Run Custom Tools on Trigger Phrases** is on (Settings, **Games & Tools**, **Automation** card). If an outcome message, a chip label or an oracle question quotes one of the tool's own phrases, the Workbench warns you. A character who repeats the message aloud would run the tool again.

## Who may reach for it

This section decides which characters are offered the tool at all. A character who does not pass is never told the tool exists, and the composer's dialog does not list it for them. Choose one of three modes:

- **Anyone**: every character in the chat.
- **Only show if…**: only characters whose details pass the tests.
- **Do not show if…**: hide the tool from characters who pass.

Each test (called a condition) reads the invoking character's fact sheet (the `metadata.json` in their vault, see [the character fact sheet](character-editing.md)), a timed progression (see [Progressions](character-progressions.md)), or what they carry. Click **add condition**, then choose a subject (**metadata**, **progress**, **inventory state**, **inventory count** or **inventory aggregate**), a key, a comparator and a value. Between two conditions is an **AND / OR** toggle. Conditions on one line must all hold, and any line that holds opens the door. Switching between the three modes keeps your conditions.

If the character does not have the key, the test never matches. This makes **Only show if…** the cautious choice (a character with no sheet never gets the tool) and **Do not show if…** the permissive one (they still get it). Gates cannot use parameters, because no roll exists yet.

## Parameters

Parameters are values a run can be given, such as a bonus or a difficulty. A tool can have up to 8. Click the add button in the **Parameters** card, then set:

- A **name** (lowercase, same rules as the tool name) and a **type**: number, integer, string or boolean.
- A **default**. Every parameter needs one, so a run with no input can still roll.
- A **min** and **max** for number and integer types.
- An optional description of what the parameter means in the story.

Use a parameter in a roll field, a condition or a message as `{{params.name}}`. Renaming a parameter updates every place that uses it. Deleting one does not rewrite those places, so any that remain are flagged for you to fix.

## The roll

The roll card has three forms, chosen with the **Range**, **Dice** and **From an object** switch.

- **Range** draws a random number between **Min** and **Max** (defaults 0 and 1), multiplies it by **Multiplier** (default 1), adds **Offset** (default 0), and rounds it if **Round the final value** is ticked. Each of the four fields can be a number or a reference to a numeric parameter. A sentence under the fields spells out the whole calculation. When all four fields are plain numbers, it also says where the values land. A square bracket marks an end that can be rolled and a round bracket marks one that cannot: `[0, 3)` is 0 up to but not including 3, `[0, 3]` includes 3 (a rounded roll can reach its top value), and `(-10, 0]` is above −10 up to and including 0 (a negative multiplier moves the open end to the low side).
- **Dice** takes dice notation such as `3d6+2`. The form checks the notation as you type and tells you what it understood. Dice carry their own modifier, so the range fields do not apply.
- **From an object** reads the dice from an Inventory object's metadata, for example `sword.metadata.damage`, with fallback dice (such as `1d4`) for when the rolling character has no such object or the object names no dice. See [The Inventory](inventory.md).

## The consulted oracle

The oracle lets a tool ask a language model a question after the roll. Tick **Consult an LLM** to turn it on, then fill in:

- **The question**: up to 4,000 characters, sent to your cheap utility model (the inexpensive model Quilltap uses for small background jobs). It can use `{{value}}`, `{{roll}}`, `{{dice}}`, `{{params.name}}` and `{{metadata.key}}`. Ask for an answer in a shape your table can test, such as one word or a number.
- **When the oracle is silent**: your own line, used as the answer if the model fails to reply.
- **Answer cap**: how many characters of the answer to keep. Blank means 8,000. The maximum is 100,000.

The answer becomes `{{llm}}` in messages and a subject in the outcome table, along with a **Consult succeeded** test. A run of an oracle tool makes one paid model call, unless nothing in that run would use the answer, in which case the oracle is not asked.

**Research** decides whether the oracle looks things up before it answers. It has three settings:

- **No research** (the default): one question to your cheap utility model, which knows only what the question says.
- **This chat's stores**: the oracle first searches the document stores that the character who ran the tool can already read, then answers.
- **The whole instance**: the oracle searches everything in your instance, including every character's vault and your other conversations. The Workbench shows a warning when you choose this, because whatever the oracle finds can appear in its answer, and the answer is posted into the chat.

A researched oracle also reads the recent conversation in the chat it is run from. It uses the engine chosen for `@Brahma` in the Salon instead of the cheap utility model, makes several model calls per run, and can take up to 5 minutes. [Custom Tools](custom-tools.md) explains what each setting can read.

When the oracle is on, each outcome row gets an optional **brief**: a note saying what that row means. Your question can quote it as `{{outcome.brief}}`. Use this when the table decides the result and the oracle only narrates it. The Workbench warns you if a question asks the model to compare numbers itself, or if a row that the question reads a brief from has none. A question that quotes `{{outcome.…}}` while some row tests the oracle's answer is refused, because the table cannot be chosen before the question is answered.

## Side effects

Side effects are what a run does besides announcing a result. They apply in order, after the outcome is chosen, on the server, so a model cannot fudge them. Click **Add effect** (up to 16). Each effect has a **Kind**, and each can apply **every run** or only for a chosen outcome state.

- **Write a value** sets a target such as `state.encounter.count` or `metadata.lockpick` to a number, a true/false, or an expression. Expressions can use + − × ÷, parentheses and the same `{{…}}` references as a message. A string in an expression must be quoted.
- **Change the outfit** wears, takes off, or clears a slot for the rolling character. You list up to 8 wardrobe items by title or id. A `{{params.garment}}` reference lets a parameter choose the item. **Mode** and **Slot** appear for actions that need them.
- **Change the inventory** equips, unequips or picks up up to 8 objects for the rolling character. For pick up, you can tick **equip it at once**. Only archetypes can be picked up.
- **Enter a log line** writes a line to [the Log](the-log.md), using the same placeholders as an outcome message.
- **File a document** writes a Markdown document into a document store. Choose the **Store** (**The chat's project**, **The rolling character's vault** or **Quilltap General**), type the **Folder** exactly as it should be named (no placeholders; it is created if missing), and give a **Title** and **Content**, which use the same placeholders as a log line. Put `{{llm}}` in **Content** to file the oracle's answer. Quilltap names the file from the date and the title and never overwrites an existing file. This is how a researched oracle's answers are kept so that later runs agree with them.

The **Choose…** button opens a picker over the wardrobe or Inventory, showing pictures, slots and who can reach each item. By default the picker writes an item's title. Use the **by title** / **by id** (or **by name** / **by id**) toggle on an item to pin an exact one. An item the character cannot find is skipped, and the remaining items still apply. See [Wardrobe](wardrobe.md) and [The Inventory](inventory.md).

A tool has nobody in particular until someone rolls it. So the side-effects card has a "Browsing … wardrobe" selector (or "inventory", or both) that picks the viewpoint of one character or one shared wardrobe or store. It starts on the obvious choice: the character whose vault holds the tool, or the shared store the tool lives in. This only changes what you browse while editing. It is never saved in the file.

## The outcome table

The outcome table maps the roll to what Pascal announces. Rows are checked from top to bottom, and the first row whose conditions hold wins. Click **Add outcome** (up to 32). The last row, **otherwise**, is fixed in place and cannot be moved or deleted, so the table always has an answer.

Each row has:

- **Conditions**, joined by the same **AND / OR** toggle as the gate. A condition is a subject, a comparator and a value. Subjects are **Value** (the final number), **Raw roll** (before the multiplier and offset), a parameter, **Metadata…** (a key on the character's fact sheet), **progress** (written `identifier.field`, such as `cannon.complete`), an inventory state, count or aggregate, and, when the oracle is on, the oracle's answer or **Consult succeeded**.
- A **state**: success, partial, failure or info. It colors the announcement.
- A **message**, with placeholders added from the **Insert value** menu or typed by hand. Placeholders you can use include `{{value}}`, `{{roll}}`, `{{dice}}`, `{{character}}` (the roller's name), `{{params.x}}`, `{{metadata.key}}`, `{{progress.id.field}}`, `{{inventory.sword.title}}`, and `{{llm}}` when the oracle is on. A message can be up to 1,000 characters. A mistyped placeholder gets a warning, not an error.

Comparators are >, ≥, <, ≤, =, ≠, and for text, **contains** and **doesn't contain**. A test against a missing key, or an ordering test (such as ≥) against text, skips that row without an error. For inventory aggregate conditions, the key is written `<scope>.<field>`, and the **Insert key…** menu fills in the scope and field. See [Custom Tools](custom-tools.md) for the scopes.

## Taking a hand in each roll

Tick **Let me take a hand in each roll** and every run started by a character or a trigger phrase is held for you before Pascal announces it. A small hand icon then appears beside each field the hold dialog could show (parameters, the roll, the oracle's question and answer, the outcome, the message, each effect, and so on). Click a hand to hide that field from the dialog. The hold dialog itself is described in [Custom Tools](custom-tools.md). A held roll waits for you indefinitely. To let chats run unattended, switch off **Hold intervenable rolls for me** in the **Automation** card in Settings.

## The proving bench

The proving bench is the panel beside the form, shown while you are in Form mode. It tests the tool on the server with the same code a live chat uses, and it posts nothing to any chat. It has these cards:

- **The proving bench**: set the parameters, optionally tick **Roll privately**, and click **Roll**. You see a small copy of Pascal's announcement plus a debug line with the raw draw, the final value, and which outcome row won (that row flashes in the form). The bench keeps the last 10 rolls, newest first, and labels each older one "An earlier roll".
- **The fact sheet**: tests on metadata and progress need a character's sheet. Pick a character (their real `metadata.json`) or type a JSON object by hand. With no sheet, every metadata test skips its row, exactly as it would for a roll nobody made. For a gated tool, the card also tells you whether this sheet would be offered the tool and which line of the gate passed. A hand-typed sheet is checked as you type, and a picked character's verdict arrives with your next roll. If your sheet has a `progressions` block, the card lists what each progression works out to right now.
- **Mock state**: a JSON object standing in for the chat's saved state, for tools that read `$state` values. Without it, each such reference uses its fallback.
- **Mock inventory**: pretend the rolling character carries certain objects. Each row has an object reference, a state (equipped, carried, reachable or absent), an optional count of equipped copies and optional metadata as a JSON object. Inventory conditions and gates read these rows. Metadata that is not a valid JSON object is marked in red and the bench will not roll until you fix it. The bench cannot tell whether an object really exists.
- **The oracle**, shown only when the tool consults one: **Scripted answer** (you type what the oracle says), **Silence** (the consult fails and your error line is used) or **Ask it live** (a real, paid consult per roll, single rolls only). For a researched oracle, a live consult runs the full research, but the bench has no conversation for it to read. With **This chat's stores**, the bench searches what the character chosen in the fact sheet can read, and the consult fails with your error line if no character is chosen. When a roll lands on an outcome that does not use the answer, the bench reports that the consult was not posed.
- **The audit**: **Deal ten thousand hands** runs 10,000 draws with the current settings and shows what share each outcome row won. It never asks the oracle live, so it uses your scripted answer or silence. A row that never wins is flagged, but check why before assuming a bug: a row gated on metadata is expected to show nothing under an empty sheet.
- **Side effects, dry**: under a test roll, every effect the run would have applied is listed, and none is applied. A document that would be filed is listed with its store, folder and title, and no file is written. If a character is chosen in the fact sheet, wardrobe effects tell you what they would find, such as which garment would be worn or that an item is not in that character's reach.
- **The exact bytes**: the JSON that **Save** would write, updated as you edit. It is a good way to learn the file format.

## JSON mode and repair mode

The **JSON** switch replaces the form with a plain JSON editor that validates as you type. To go back to the form, the JSON must be valid. Keys that this version of Quilltap does not recognize are kept untouched when you save.

If a file cannot be read, it opens in repair mode: JSON only, with the loader's complaint shown, and the form locked until the file validates. You can save a file that is still broken. Quilltap asks "Save it broken?" first, because the file was already broken on disk, and the tool stays off the table until it validates.

## Saving: where the tool lives

When you save a new tool (or use **Save As…**), the window "Where shall Pascal keep this contrivance?" asks for a store. The store decides who can use the tool:

- **The General Store**: every chat and every character.
- **Projects**: chats in that project.
- **Groups**: every member of the group.
- **Character vaults**: that character only, and it shadows the same name from any farther store.
- **Other stores**: stores attached to nothing. The tool does nothing until the store is linked.

If a store already holds a tool with the same name, that choice is blocked, and **Open the existing one instead** is offered. Two files with one name in one store would both be refused. The same name in a different store is only noted, because the nearest store wins.

## The file on disk

The Workbench writes tidy JSON with default values left out. New files are saved as `Tools/<name>.tool.json` in the chosen store. If you rename a tool, Quilltap asks whether to rename the file to match. The file is renamed first and your changes are then written to it, so a chat that has the file attached keeps it. If the changes cannot be written, the file keeps its new name and your changes stay unsaved in the Workbench, so you can save again. If the file changed on disk while you had it open, saving asks whether to **Reload theirs** or **Overwrite with mine**. A link of the form `/custom-tools?new=1&mount=<store id>` opens a fresh tool aimed at that store.

## If something goes wrong

**The tool I saved does not appear in a chat.** Check that **Custom tools** is on in Settings (**Games & Tools**). Then check that the tool's store is linked to the chat's project or group (or is the General store or the character's vault), that the tool is not marked **disabled**, and that a **gated** tool passes for that character. Open the library: if the file is under **Cards that would not read**, repair it.

**Save is greyed out.** The draft has errors. The Workbench shows each one beside the field. A repair-mode file can still be saved, after the confirmation.

**A trigger phrase does nothing.** Turn on **Auto-Run Custom Tools on Trigger Phrases** in Settings, **Games & Tools**, **Automation**. Phrases need exact words, but case does not matter.

**The bench says every metadata test failed.** You have not given it a fact sheet. Pick a character or type one.

**A character cannot use a write tool in Storyteller Mode.** Write tools need an Act bid. A tool with any side effect, including **File a document**, is a write tool. See [Storyteller Mode](storyteller-mode.md).

**A live researched consult on the bench returns my error line.** With **This chat's stores**, choose a character in the fact sheet first. Otherwise check that the engine for `@Brahma` has an API key and can use tools (Settings, **Games & Tools**, **Brahma Console**).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to the Workbench:

`help_navigate(url: "/custom-tools")`

## Related Pages

- [Custom Tools](custom-tools.md) — the file format, triggers, the composer's run dialog and the hold dialog
- [Editing Characters](character-editing.md) — the fact sheet that metadata conditions read
- [Progressions](character-progressions.md) — the timed spans that progress conditions read
- [The Inventory](inventory.md) — the objects that characters carry
- [Wardrobe](wardrobe.md) — the garments that outfit effects change
- [The Log](the-log.md) — where a log-line effect writes
- [The Scriptorium](mount-points.md) — the document stores that hold the `Tools/` folders
- [Storyteller Mode](storyteller-mode.md) — how read and write effects limit what characters may run
