---
url: /salon/:id
---

# Tools

> **[Open this page in Quilltap](/salon)**

A tool is an action that an AI model can ask Quilltap to perform during a chat: searching your memories, looking something up on the web, drawing a picture, reading a file, rolling dice. Without tools, a model can only produce text from what it already knows and what is in the conversation. With tools, it can fetch information and act on your instance.

You decide which tools a chat may use, and you can also run a tool yourself. This page explains what tools exist and when each is available. The pages listed under Related Pages cover [using tools in a chat](tools-usage.md), [switching tools on and off](tools-settings.md) and [running a tool by hand](run-tool.md).

## How a tool call works

1. You send a message.
2. The model reads it, along with the list of tools it has been offered. If a tool would help, the model asks for it by name with the inputs it needs.
3. Quilltap runs the tool and gives the result back to the model.
4. The model may call more tools, one after another, and then writes its reply using what it learned.

You do not choose when a tool is used. The model does, based on your request and each tool's description. Tools you did not switch off are only offered, never forced.

In the chat, a tool call appears as a labeled panel inside the character's message, at the point where the character called it. You can unfold a panel to see the request and the reply. When you run a tool yourself, its result appears as its own row instead.

Tool use costs time and sometimes money. Each call is an extra round trip to the model, and tools such as image generation or web search may use paid services.

## Tools can be unavailable

A tool appears in the tool lists only if Quilltap has it. It is usable in a particular chat only if its requirements are met. Common requirements:

- **Generate Image** needs an image generation profile on the character or the chat.
- **Search Web** needs **Allow web search tool** on the connection profile (a connection profile is a saved choice of provider, model and options) and a search provider key in Settings, in the **Connections** group, on the **API Keys** card.
- **Project Info** needs the chat to belong to a project.
- The document tools (`doc_*`) need the chat's project to have a linked document store.
- **Whisper** needs someone to whisper past: two or more characters played by AI models, or three or more characters in all. In a chat with just you and one AI character, there is nobody to keep a whisper from, so the tool is not offered.
- Wardrobe, Inventory and memory-editing tools depend on per-character permissions. Wardrobe and Inventory are on by default. Memory editing is off until you turn it on for the character.
- The Help tools need **Help tools** turned on for the character, on the character's **Chat Defaults** page (in the **Tools in a new chat** card).
- **Self-Inventory** is offered only to a character who is set to be transparent (see [Character System Transparency](character-system-transparency.md)).

If a connection profile has **Allow tool use** unticked, no tools are offered to the model at all, whatever the chat's settings say. Providers that do not announce tool support start with it off. Some models cannot call tools natively. For those, Quilltap describes the tools in the prompt and reads the model's answer. This is the **Tool format** setting on the connection profile, and **Auto** is right for most models.

## Built-in tools by group

The **Tools…** dialog sorts built-in tools into groups. These are the tools and what they do.

**Built-in Tools** (the ungrouped ones):

| Tool | What it does |
|---|---|
| Generate Image | Creates an image with your image generation provider. |
| Search | Searches character memories, past conversations, documents and your knowledge base. |
| Search Web | Searches the internet for current information. |
| Project Info | Returns the project's overview, character roster and instructions. |
| Random Number Generator | Rolls dice, flips coins, picks a participant. See [RNG Tool](rng-tool.md). |
| State Manager | Gets, sets or deletes saved values for the chat (chat state). |
| Ask Carina | Asks a designated answerer character a quick question outside the conversation. See [Carina](carina.md). |
| Send Mail, List Mail, Read Mail | The Post Office: letters between characters. See [The Post Office](post-office.md). |
| Whisper | Sends a private message to one character in a chat with at least three people in it. |
| Self-Inventory | Reports on the character itself. The character can ask for any of these parts: the files in its own vault (the document store Quilltap keeps for it) and its groups' stores, who can read or write them, memory totals and the memories loaded into this turn, how many conversations it has had, the system prompt, the last turn's provider, model and token use, Quilltap's version and release notes, where it is right now (chat, project, groups, other characters present, attached files), and what it holds (wardrobe, Inventory, custom tools). Transparent characters only. |
| Read Conversation, Annotate Conversation | Reads this or another conversation's transcript and adds or revises the character's own margin notes. |
| List Terminals, Read Terminal | Read-only view of the chat's terminals. |

**Document Editing**: Read Document, Write Document, Find & Replace in Document, Insert Text in Document, Search Documents, List Documents, Read and Update Frontmatter, Read and Update Heading Section, Move/Rename, Copy, Delete Document, Create and Delete Folder, and Open and Focus Document for the document pane beside the chat. See [Document Editing Tools](document-editing-tools.md).

**Photo Albums**: Keep Image, List Kept Images, Show Kept Image, Describe Image. See [Keep Image Tools](keep-image-tools.md).

**Wardrobe**: List, Read, Create, Update and Archive Wardrobe Item, Wear, Take Off, Return to an Earlier Outfit, and Outfit History. See [Wardrobe](wardrobe.md).

**Inventory**: List, Read, Create, Update, Archive, Give, Equip and Unequip objects. See [The Inventory](inventory.md).

**The Commonplace Book**: Read Memory and Edit Memory, for a character allowed to edit their own memories.

**Pascal's Custom Tools**: Custom Tools (runs one of your custom tools) and Edit Custom Tool (saves or checks a custom tool definition). See [Custom Tools](custom-tools.md).

**The Log**: Write Log Entry, Search Log, Read Log. See [The Log](the-log.md).

**Quilltap Help**: Help Search (searches these help pages), Help Settings (reads your settings by category: overview, chat, concierge, connections, embeddings, images, appearance, templates or system; API keys are never shown) and Help Navigate (opens a Quilltap page for you).

Some tools are never listed because they are not yours to switch: the tools only the Brahma Console, Calliope or the Scenario Builder use, the context-expansion safety valve, and agent mode's final-response tool.

## Who sees a tool's result

In a chat with several characters, a tool's result normally goes only to the character that used the tool, and to you. The other characters are not sent it. This covers private things such as a letter, a whisper, a memory search or a character's report on itself, and also the results of tools from plugins and MCP servers.

A few results go to everyone in the chat:

- dice rolls, and pictures that were made or shown in the chat
- web searches, and pages fetched with the `curl` tool
- the chat's terminals
- [chat state](chat-state.md), except state that belongs to a group
- document reads, while [Shared Vaults](shared-character-vaults.md) is on

When a character reads a result that another character's tool produced, it is told who used the tool.

Some actions are also announced in the chat. For example, the Librarian posts a note when a character changes a document. Those notes follow their own rules.

A result you produce yourself with [Run Tool](run-tool.md) is public unless you tick **Private (whisper)**.

## Plugin tools

Installed plugins can add tools. They appear as their own group in **Tools…**, with a subgroup for each server or sub-feature where the plugin has them (the MCP connector, for example, has one subgroup per server). Their availability depends on the plugin's configuration. See [Plugins](plugins.md).

## What a tool does to your data (effects)

### Small models get a shorter tool list

Tool descriptions are sent to the model with every request, and they take up room in its context window (the amount of text the model can read at once). The full set is about 15,000 tokens, which is more than some local models can read in total. Quilltap therefore gives tools at most a quarter of the room a model has for its input.

When a character's tools need more than that, Quilltap offers a shorter list. It goes through the groups below in order, and through each group in the order written, keeping each tool that still fits. The first group that does not fit completely is the last one it takes tools from.

1. The final-answer tool in Agent Mode, then search, then **Whisper**.
2. Tools used in play: dice, chat state, wearing and taking off garments, listing garments, listing, equipping, unequipping and giving items, and custom tools.
3. Tools that reach outside the scene: images, web search, mail, project information, and reading a garment or an item.
4. Tools that read and keep records: reading documents, conversations and memories, the log, annotations, and plugin tools.
5. Tools that write or tidy up: editing documents and memories, creating or archiving garments and items, pictures in the album, help and terminals.

On a model with an 8,192-token window, a character keeps search, **Whisper** (in a chat where whispering is possible) and dice, and nothing else.

A status line in the chat says how many tools the character holds that turn. A tool that was left out cannot be called on that turn. A system message from Prospero (the tools and projects side of Quilltap) also appears in the chat, naming the tools the character kept and the ones left out. It is posted when the list changes, not on every turn, and a second message says so when the full list fits again. The **Tools…** dialog marks each tool that was left out on the character's last turn with **(no room)**. How large a window a character needs depends on how many tools it holds. The tools every character holds need a window of about 75,000 tokens. With images, web search, help and memory editing switched on, that rises to about 100,000. In a project with a linked document store, which adds the document tools, it is about 150,000. Plugin tools add to these figures. To choose the list yourself, untick tools in **Tools…** until what remains fits. See [Configuring Chat Tools](tools-settings.md).

Every tool declares an effect: **none** (a calculation), **read** (looks things up, changes nothing), **write** (changes saved data) or **destroy** (deletes something for good). Quilltap uses the effect in two places. [Storyteller Mode](storyteller-mode.md) decides from it which tools a chosen character may use. Autonomous rooms keep deleting tools behind the owner's permission. A plugin tool that does not declare an effect counts as a write.

## Common questions

**Why did the AI not use a tool I turned on?** A tool being on only means it is offered. The model decides whether to call it. Ask for what you want more directly ("search the web for…").

**How do I see what a tool did?** Unfold the tool's panel in the message. It shows the request and the reply.

**Why does my local model have fewer tools than my other models?** Its context window is small, so Quilltap offers a shorter list. See "Small models get a shorter tool list" above.

**Can I stop the AI from using tools?** Yes. Untick tools or groups in **Tools…**, or untick **Allow tool use** on the connection profile for no tools at all. See [Configuring Chat Tools](tools-settings.md).

**Can I run a tool without the AI?** Yes. See [Run Tool](run-tool.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Configuring Chat Tools](tools-settings.md) — switch tools on and off for a chat or a project
- [Using Tools in Chat](tools-usage.md) — how to ask for what you want and fix common problems
- [Run Tool](run-tool.md) — run a tool yourself
- [RNG Tool](rng-tool.md) — dice, coins and spin the bottle
- [Plugins](plugins.md) — adding plugin tools
- [Connection Profiles](connection-profiles.md) — **Allow tool use**, **Allow web search tool** and **Tool format**
