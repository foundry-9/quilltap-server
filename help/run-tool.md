---
url: /salon/:id
---

# Run Tool

> **[Open this page in Quilltap](/salon)**

Run Tool lets you run one of a chat's tools yourself, without asking the AI to do it. A tool is something a model can call to do a job, such as searching memories, rolling dice or opening a document (see [Tools](tools.md)). Running one by hand is useful when you want to give the characters an exact result (a dice roll, a search, a file's contents), try a tool to see what it does, or run a quick check without waiting for a model to decide to use it.

The result appears in the chat as a row announced by Prospero (Quilltap's name for its tool system). The row names you as the person who ran it, for example "Charles ran `rng`".

## Open Run Tool

From the sidebar:

1. Open a chat in the Salon (Quilltap's chat screen).
2. In the right-hand chat sidebar, open the **Chat** section. Expand the sidebar first if it is collapsed.
3. Click **Run Tool…**.

From the keyboard, use the composer's slash commands. Type `/` at the start of a word in the message box. Type `/tool` and press Enter to open the full list. Type `/` and a tool's own name, such as `/wardrobe_wear` or `/self_inventory`, to open Run Tool directly on that tool's form. A tool that needs no input runs as soon as you choose it. See [Composer Settings](chat-settings-composer.md) for the whole slash-command menu.

## Choose a tool

The first screen lists the tools available in this chat, grouped by category (Media, Memory, Search, Project, Files, Help, Utility, Pascal's Custom Tools, Wardrobe, Inventory, Documents, Photos, Log, and a Plugin group for tools from installed plugins). Each tool shows its name and description.

- Click a tool to select it.
- Use **Search tools...** to filter by name, description or tool id.
- A tool that cannot be used right now is dimmed, with the reason (for example, image generation needs an image profile, and a tool for project files needs a project).

Run Tool does not check the chat's own tool settings. A tool you switched off for the AI in **Tools…** is still available to you here. Tools that exist only for the system are not listed, such as the final-response tool used by agent mode and the context-expansion tool.

## Fill in the parameters

After you pick a tool, a form shows its parameters (the inputs it needs).

- **Run as character** comes first. A tool acts for someone, and the lists further down are that character's: their objects, wardrobe, letters and memories. It starts on the first active character in the chat. If you change it, the lists reload for the new character and anything you picked from the old character's lists is cleared.
- Required parameters are marked and must be filled in before **Run Tool** is enabled.
- Optional parameters can be left empty, and then nothing is sent for them. If a tool has many optional parameters, they are folded under an **Optional** heading. An optional yes/no field offers **Yes**, **No** and **not set**, where not set means "let the tool decide".
- Each parameter shows a description. Long descriptions are shortened, and **more** unfolds them. These descriptions were written for the AI, so some read as instructions to a model.
- Some terse parameter names are shown with a plainer label (such as **Object** for `ref`), with the true name beside it.
- **Arguments preview** at the bottom shows the exact JSON the run will send, and whether it is valid.
- **Private (whisper)** keeps the run out of the characters' knowledge. See below.

Click **Back** to choose a different tool.

## Pick from lists instead of typing

Where Quilltap knows the possible values, it shows them instead of asking you to type. A short list is an ordinary dropdown. A longer one is a box you can type in to narrow the list. Where several values can be chosen (for example, the objects to take up), each has a checkbox. If you want a value that is not in the list, such as a file that does not exist yet, type it and choose **Use "…"**. If Quilltap could not read such a list, the field is an ordinary text box. If it could read only a part, it lists that part, and a note says that not everything could be read. You can then type the value, or close the form and open it again later.

| When a tool asks for… | You choose from |
|---|---|
| Another character (whisper, gift, letter, question for Carina) | The other characters at the table. For letters and Carina, everyone who may be written to or asked. |
| An object (`inventory_*`) | What the tool will accept: your own objects to give, update or archive; objects not yet carried and archetypes within reach, to take up; objects carried, to set down. |
| A wardrobe item (`wardrobe_*`) | The wardrobe within the character's reach. Only their own items to edit or archive. Only worn items to take off. |
| An earlier outfit (`wardrobe_rollback`) | The numbered outfits worn in this chat. |
| A letter (`read_mail`, or a reply with `send_mail`) | The letters in the character's postbox. |
| A memory (`read_memory`, `edit_memory`) | The character's most recent memories. Choosing one for `edit_memory` fills in the rest of the form with the memory as it stands. |
| A document (`doc_*`) | Every file the character can reach, under **Document address**, grouped by store. Or choose a **Store** and then a path in it. |
| An open document (`doc_focus`) | The documents open beside the chat. |
| A picture (`keep_image`, `show_image`, `describe_image`) | The chat's pictures and the character's album. |
| A state path (`state`) | The paths stored in the tier you chose. |
| A custom tool (`run_custom`) | The custom tools this chat can see. |
| A conversation (`read_conversation`, `log_read`) | The character's conversations, newest first. |
| A terminal (`terminal_read`) | The chat's terminal sessions. |
| A page (`help_navigate`) | Quilltap's pages and settings cards. |

Lists of keywords and tags are entered one at a time as chips: type one and press Enter. A tool that takes a sequence of steps, such as `wardrobe_wear`, shows one row per step with **+ Add another** below. Only a parameter with no declared shape asks for raw JSON, and there are few of those.

If a list is empty, the form says why ("the postbox is empty", "this character is carrying nothing here"). For the `state` tool it also says when a tier's saved state could not be read, which is not the same as nothing being stored there. [Chat State](chat-state.md) explains how to fix a state file that cannot be read. Tools from plugins describe their own parameters and get the same form, but they have no lists.

## Run it

Click **Run Tool** when the arguments are valid. The button reads **Running...** until the tool finishes. The result then appears as a row in the chat, with the request and the response in collapsible panels you can copy. If the run fails, an error message appears and the dialog stays open.

Some tools call a paid model or service (for example image generation, web search, or any tool that asks a language model). Running one by hand costs the same as when the AI runs it.

The AI and the other characters can read a public result on their next turn, just as if a character had run the tool. Image results include the generated images.

## Private runs

Tick **Private (whisper)** before you click **Run Tool** when the result is for you alone: a die you do not want the characters to see, a look at a memory you do not want in the conversation, or a debug query.

- The row stays in your own view, marked as a whisper, whether or not the **All Whispers** toggle is on.
- No character receives it in their context. As far as the cast is concerned, it never happened.

A public run (the default) is visible to everyone and is included in later turns.

## What you can run

You can run any tool the AI could use in this chat, including:

- **Search** (Quilltap's search over character memories, past conversations and documents)
- **Random Number Generator** (dice, coins, spin the bottle; see [RNG Tool](rng-tool.md))
- **Search Web**, **Project Info**, and the document tools for reading and writing files
- **Help Search**, **Help Settings** and **Help Navigate**
- **State Manager**, for the chat's saved values
- Inventory and Wardrobe tools: hand an object to someone, take up or set down objects, dress a character or return them to an earlier outfit
- Mail tools for reading, answering or discarding letters
- The Log tools (see [The Log](the-log.md))
- Custom tools (see [Custom Tools](custom-tools.md))
- Tools provided by installed plugins (see [Plugins](plugins.md))

## If something goes wrong

**Run Tool… is not in the sidebar.** It is in the **Chat** section of the right-hand sidebar. Expand the sidebar if it is collapsed.

**A tool is dimmed.** Read the reason shown under it. Typical causes: no image profile, no project, no linked document store, a single-character chat (for Whisper), or a character who does not have wardrobe, inventory or memory-editing permission. Fix the cause and open Run Tool again, since the list is rebuilt each time it opens.

**The Run Tool button is greyed out.** A required parameter is empty or invalid. Open **Arguments preview** to see what is missing.

**A list is empty.** Check which character is chosen under **Run as character**. The lists belong to that character.

**The AI did not seem to know about the result.** If you ticked **Private (whisper)**, no character sees it. Run it again without the box ticked.

**I typed `/` and nothing appeared.** The slash must be at the start of a word. A tool that is dimmed or unavailable does not appear in the menu.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Tools](tools.md) — what tools are and which ones exist
- [Using Tools in Chat](tools-usage.md) — how the AI uses tools during a conversation
- [Configuring Chat Tools](tools-settings.md) — switching tools on and off for a chat
- [RNG Tool](rng-tool.md) — dice, coins and spin the bottle
- [Composer Settings](chat-settings-composer.md) — slash commands and the composer's buttons
- [Custom Tools](custom-tools.md) — tools you define yourself
