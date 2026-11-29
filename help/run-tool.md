---
url: /salon/:id
---

# Run Tool

## The Gadgeteer's Workbench

Much as a gentleman inventor might wish to test each spring and gear of a newly acquired apparatus before entrusting it to the automaton, Quilltap's **Run Tool** feature permits you — the human operator, the master of ceremonies, the one who actually pays the electricity bill — to invoke any available tool directly, without requiring the AI to do it on your behalf.

## Accessing the Run Tool

1. Open any chat in **The Salon**
2. Look to the right-hand **Chat Sidebar** (the panel of accordion drawers your eye naturally falls to when the conversation pauses for breath)
3. Open the **Chat** drawer
4. Press **Run Tool…**

Or, without lifting your hands from the keys: type `/tool` at the start of a word in the composer and press Enter to open the full list, or type `/` and a tool's own name — `/wardrobe_wear`, `/self_inventory` — to open Run Tool directly upon that tool's form. A tool that asks for nothing at all runs the moment you choose it, no form required. See [Slash Commands](chat-settings-composer.md) for the full menu.

## How It Works

The Run Tool modal operates in two phases, rather like a dance card at a particularly well-organized ball:

### Phase 1: Selecting Your Instrument

Upon opening, you are presented with every tool currently available in this chat, organized by category. Each tool displays its name and a brief description of its capabilities.

- **Available tools** can be clicked to proceed
- **Unavailable tools** appear dimmed, with a note explaining why they cannot be used (for instance, image generation requires an image profile to be configured)
- Use the **search bar** to filter tools by name or description

### Phase 2: Filling in the Parameters

Once you have selected a tool, a form appears with the tool's parameters:

- **Run as character** comes first, and for good reason: a tool acts *for* someone. Whichever character you choose, the lists further down are theirs — their own objects, their wardrobe, their letters, the shelves within their reach. Choose another character and the lists are fetched afresh for them.
- **Required parameters** are marked with an asterisk and must be filled in before the tool can run
- **Optional parameters** simply wait to be filled in. Leave one empty and it is not sent at all; there is nothing to tick first. Where a tool has a great many of them, they are folded away beneath an **Optional** heading so that the necessary ones are not lost in the crowd. An optional yes-or-no offers three answers — *Yes*, *No*, and *not set*, the last meaning "leave it to the tool"
- Each parameter includes a description explaining what it expects. The descriptions were written for the cast rather than for you, and some run long; the longer ones are trimmed, with **more** to unfold them
- A parameter with a terse name wears a plainer one (*Object* rather than `ref`), with its true name set quietly beside it for those who wish to match it against a tool's documentation
- A collapsible **arguments preview** at the bottom shows the exact JSON that will be sent
- A **Private (whisper)** checkbox lets you mark the run as confidential — see "Private Runs" below

### Choosing Rather Than Typing

Wherever the house already knows what a parameter may be, it does not ask you to spell it. It shows you the candidates and lets you point. To hand over an object with `inventory_give`, for instance, you pick the object from a list of what the character actually owns and the recipient from a list of who is actually in the room — no titles to remember, no names to mistype.

A short list appears as an ordinary dropdown. A longer one appears as a box to type in, with the candidates beneath it: type a few letters to thin the list, then choose. Where several may be chosen at once (the objects to take up, say), each has a tickbox. Where a value of your own is also welcome — a file that does not exist yet, a page address, an identifier copied from elsewhere — type it in the box and choose **Use "…"**.

What you will find a list for:

| When a tool asks for… | …you choose from |
|---|---|
| Another character (a whisper, a gift, a letter, a question for Carina) | The others at the table — or, for letters and Carina, everyone who may be written to or asked |
| An object (`inventory_*`) | What the tool will actually accept: the character's own objects to give, update or archive; what is not yet carried to take up; what is carried to set down; the archetypes within reach to pick up |
| A wardrobe item (`wardrobe_*`) | The wardrobe within the character's reach; only their own items to edit or archive; only what they are wearing to take off |
| An earlier outfit (`wardrobe_rollback`) | The numbered outfits worn in this chat, each with what it comprised |
| A letter (`read_mail`, `discard_mail`, replying with `send_mail`) | The letters in the character's postbox, by sender and date |
| A memory (`read_memory`, `edit_memory`) | The character's most recent memories. Choosing one for `edit_memory` fills in the rest of the form with the memory as it stands, so you alter what you wish and leave the rest |
| A document (`doc_*`) | Every file the character can reach, under **Document address**, grouped by store; or choose a **Store** and then a path within it |
| An open document (`doc_focus`, `doc_close_document`) | The documents open beside the chat |
| A picture (`keep_image`, `attach_image`, `describe_image`) | The chat's pictures and the character's album, each shown in miniature |
| A state path (`state`) | The paths presently stored in the tier you have chosen |
| A custom tool (`run_custom`) | The custom tools this chat can see |
| A conversation (`read_conversation`, `log_read`) | The character's conversations, newest first |
| A terminal (`terminal_read`) | The chat's terminal sessions |
| A page (`help_navigate`) | The house's pages and every settings card |

Lists of things — keywords, tags — are entered one at a time as little chips (type one and press Enter), and a tool that takes a sequence of steps, such as `wardrobe_wear`, gives you one row per step with **+ Add another** beneath. Only a parameter with no declared shape at all still asks for raw JSON, and there are mercifully few of those.

If a list comes up empty the form says why — *the postbox is empty*, *this character is carrying nothing here* — which is frequently the answer you wanted in the first place. Tools supplied by plugins describe their own parameters and receive the same form, though the house keeps no lists on their behalf.

Click **Run Tool** when you are satisfied with your parameters. The tool executes, and its result appears as its own row in the chat — announced by **Prospero**, with your name in the attribution line ("Charles ran `rng`") and the request and response tucked into collapsible, copyable monospace panels. You and the AI can both see it on subsequent turns, unless the run was marked private.

## Private Runs

Tick the **Private (whisper)** box before pressing **Run Tool** when the result is for your eyes only — a die you'd rather the cast didn't witness, a peek at a memory you don't want surfacing in the conversation, a debug query.

A private run:

- **Stays in your own view.** The row remains where you left it, marked with a small "whisper" label, whether or not "All Whispers" is lit. You commissioned the run; it would be a poor sort of secret that kept itself from you.
- **Is excluded from every character's context.** No participant — single-character or multi — receives the run in their LLM context. As far as your cast is concerned, it never happened.

Public runs (the default) behave the way they always have: visible to everyone, included in subsequent turns.

## What Can You Run?

Any tool that the AI could use is available to you here, including:

- **Search Memories** — Query the Commonplace Book directly
- **Random Number Generator** — Roll dice, flip coins, or spin the bottle
- **Search Web** — Look something up on the internet
- **Project Info** — Retrieve project details and file contents
- **Manage Files** — Read or list files
- **Search Help** — Search Quilltap's own documentation
- **State Manager** — View or modify chat state variables
- **Inventory and Wardrobe** — Hand an object to someone, take things up and set them down, dress a character or return them to an earlier outfit
- **Mail** — Read, answer or discard the letters in a character's postbox
- **Plugin tools** — Any tools provided by installed plugins

The only tools excluded are internal-only mechanisms that would be of no use to a human operator (such as the context expansion valve and the agent-mode response finalizer).

## A Note on Results

Tool results created through Run Tool are marked as **user-initiated** and appear in the chat history as Prospero-authored rows. This means:

- The AI can see and reference public results on its next turn (private runs are excluded from every character's context)
- Results persist in the chat history
- Image generation results include any generated images as attachments

This is particularly useful when you wish to provide the AI with specific information — a memory search result, a file's contents, or a fresh set of dice rolls — without having to ask it to fetch the information itself.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`
