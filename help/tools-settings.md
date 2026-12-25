---
url: /salon/:id
---

# Configuring Chat Tools

> **[Open this page in Quilltap](/salon)**

Each chat has its own list of switched-off tools. You can use it to keep a character from searching the web, stop it from editing files, or run a chat with no tools at all. You can also set a default list for every new chat in a project. A tool here is something a model can call to act or look things up; see [Tools](tools.md) for what each one does.

Three places decide whether a tool is offered, from widest to narrowest:

1. The **connection profile** (the saved choice of provider and model). If **Allow tool use** is unticked, no tool is offered at all. This overrides everything below.
2. The **project's default tool settings**, which are copied into new chats in that project.
3. The **chat's tool settings** (this page's main subject).

A few tools also depend on settings of each character, such as wardrobe, inventory, memory editing and help tools. Those are explained in [Tools](tools.md).

## Open Tool Settings for a chat

1. Open a chat in the Salon (Quilltap's chat screen).
2. In the right-hand sidebar, open the **Chat** section.
3. Click **Tools…**.

The **LLM Tool Settings** dialog opens. If the connection profile has **Allow tool use** off, a warning at the top says so. Nothing you change will matter until you turn that setting on in the connection profile (see [Connection Profiles](connection-profiles.md)).

## Read the tool list

At the top, a line such as "12 of 40 tools enabled" counts the available tools that are on. **Enable All** clears every switch-off. **Disable All** switches everything off. Below, tools are grouped. Click a group's arrow to fold it or unfold it.

- **Built-in Tools**: the general tools (Generate Image, Search, Search Web, Project Info, Random Number Generator, State Manager, mail, whisper, conversation reading and terminals, and so on).
- **Document Editing**, **Photo Albums**, **Wardrobe**, **Inventory**, **The Commonplace Book**, **Pascal's Custom Tools**, **The Log** and **Quilltap Help**: groups of related built-in tools.
- Plugin groups, one for each plugin that adds tools. A plugin with several servers or features, such as the MCP connector, has a subgroup for each.

Each group shows how many of its tools are on, for example (3/5). Each row has a checkbox, the tool's name and its description.

- A **ticked** box means the tool is on.
- An **unticked** box means it is off.
- A **partly filled** group box means some of its tools are on.
- A tool that cannot work in this chat is greyed out, marked "(unavailable)", and shows the reason underneath. You cannot switch it on until the reason is fixed.
- A tool marked "(no room)" is switched on, but was left out of a character's last turn because the model's context window (the amount of text it can read at once) was too small for the whole list. The line underneath names the character, the model and the window. The mark reflects turns taken since Quilltap last started. See "Small models get a shorter tool list" in [Tools](tools.md).

Every tool a character can be offered is on this list, with a few exceptions: tools that belong only to the Brahma Console, Calliope or the Scenario Builder, a context-expansion safety valve, agent mode's final-response tool, and a few document tools Quilltap keeps in reserve.

## Switch tools on and off

1. Click a tool's checkbox to turn it off or on.
2. Click a group's checkbox to turn all of its tools off or on together. The same works for a subgroup.
3. Click **Save**. A message confirms it, and the dialog closes.

The changes take effect on the next message you send. The **Save** button is disabled until you change something. **Cancel** closes the dialog and discards your changes.

If you switch a plugin group or subgroup off, its tools' checkboxes are greyed out. The group's switch outranks them. Turn the group back on first, then choose among its tools.

## Make a tool available

A greyed-out tool needs one of these:

| Tool | What it needs |
|---|---|
| Generate Image | An image generation profile on the character or the chat. |
| Search Web | **Allow web search tool** on the connection profile, plus a search provider key in Settings, **Connections**, **Providers**. Which provider runs the search is set on the **Web Search Provider** card, the project and the chat; see [Web Search Provider](web-search-provider.md). |
| Project Info | The chat must belong to a project. |
| Document Editing tools | The chat's project must have a linked document store. Without a project, the tools are unavailable. |
| Whisper | More than one active character in the chat. |
| Wardrobe tools | The character's wardrobe permissions on (list, read, wear, take off, return and history need self-dressing; create, update and archive need item creation). |
| Inventory tools | The character's inventory management on. |
| Read Memory, Edit Memory | The character's memory editing on (off by default). |

The availability check uses the first active character in the chat.

## Set defaults for a project

On a project's page, open the **Model Behavior** card and find **Default Tool Settings**. Click **Configure** to open the same list. Click **Save**. The defaults apply to new chats in that project. Existing chats keep their own settings, and you can still change a chat's tools afterward.

## What a tool does to your data

Every tool declares an effect: **none** (a calculation), **read** (looks things up), **write** (changes saved data) or **destroy** (deletes for good). [Storyteller Mode](storyteller-mode.md) uses effects to decide which tools a chosen character may use, and autonomous rooms keep deleting tools behind the owner's permission. A plugin tool that declares nothing counts as a write.

The MCP connector (a plugin that connects to outside tool servers) cannot tell what its servers' tools really do. You set it per server, with an `"effect"` field in the plugin's server list: `"read"` for a server that only looks things up, `"write"` (the default) for one that may change things, `"destroy"` for one that deletes. The server's own claims are not trusted. The server list is a secret field, so Quilltap does not show the saved list: to change it, click **Replace** in the plugin's settings and enter the complete list again (see [Plugins](plugins.md)). For example:

```json
[{ "name": "wiki", "displayName": "Team Wiki", "url": "https://wiki.example/sse", "authType": "none", "enabled": true, "effect": "read" }]
```

## Suggested setups

- **Fast, text-only chat**: click **Disable All**, then tick only what you need. Fewer tools makes replies faster and cheaper.
- **No file changes**: untick the writing tools in **Document Editing** (Write Document, Find & Replace in Document, Insert Text in Document, Update Frontmatter, Update Heading Section, Move/Rename Document, Delete Document, and the folder tools), or the whole group.
- **Isolated chat**: untick **Project Info** and **Document Editing**.
- **No shared notebook**: untick **The Log** (see [The Log](the-log.md)).

## If something goes wrong

**My tools are not working.** First check **Allow tool use** on the connection profile. Then check the tool is ticked and not marked "(unavailable)". Remember that the model decides when to use a tool. Ask more directly.

**A tool is greyed out.** Read the reason beneath it. See the table above.

**A tool says "(no room)".** The model's context window is too small to hold every tool that is switched on. Untick tools you do not need so the ones you want fit, raise **Max Context** on the connection profile if the model can hold more, or use a model with a larger window.

**A checkbox will not respond.** Its group is switched off. Turn the group on first.

**I changed something but the AI still uses the tool.** Changes apply from the next message. If you did not click **Save**, nothing was changed.

**I want to undo my changes.** Before saving, click **Cancel**. After saving, open **Tools…** again and reverse them, or click **Enable All**.

**New chats in a project ignore my change.** Project defaults are copied when a chat is created. Change the setting in the existing chat too.

**One tool keeps getting in the way.** Untick just that tool. You can turn it on again at any time.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Tools](tools.md) — what each tool is and when it is available
- [Using Tools in Chat](tools-usage.md) — asking for what you want and fixing problems
- [Run Tool](run-tool.md) — run a tool yourself, whatever the chat's settings
- [Connection Profiles](connection-profiles.md) — **Allow tool use** and **Allow web search tool**
- [Projects](projects.md) — default tool settings for new chats
- [Plugins](plugins.md) — plugin tools and the MCP connector
