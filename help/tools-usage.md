---
url: /salon/:id
---

# Using Tools in Chat

> **[Open this page in Quilltap](/salon)**

This page shows how to get a character to use tools well, what you will see when it does, and what to do when a tool does not work. For what each tool is, see [Tools](tools.md). The Salon is Quilltap's chat screen.

## You ask, the model decides

You do not call tools yourself in normal chat. You write a message, and the model decides whether a tool would help. If it would, the model calls the tool, gets the result, and then writes its reply using it.

- "Generate an image of a fantasy warrior" leads the model to use **Generate Image**.
- "What did we talk about last week?" leads to **Search**, which looks through memories and past conversations.
- "What is in the news about solar power today?" leads to **Search Web**.
- "What is in the requirements document?" leads to the document tools or **Project Info**.

While the character works, you may see a labeled panel for each tool call inside its message, at the point where it called the tool. Click a panel to see the request and the reply. Generated images appear in the message. A model may call several tools one after another, such as searching memories first and then using what it found to search the web.

If you would rather skip the model's judgment and run a tool yourself, use [Run Tool](run-tool.md).

## Before you start: check the tools you need

Open **Tools…** (in the Salon's right sidebar, in the **Chat** section) to see which tools are on for this chat. A tool shown as "(unavailable)" has an unmet requirement, with the reason listed under it. See [Configuring Chat Tools](tools-settings.md) for the dialog and [Tools](tools.md) for each tool's requirements.

Fewer tools means faster, cheaper turns, because the model has fewer chances to call a tool and there is less to describe in every request. Turn off groups you do not need.

## Image generation

Needs: **Generate Image** on, and an image generation profile set on the character or the chat.

Describe what you want in concrete terms: subject, style, composition and mood. A request such as "a cozy library at night with warm lamplight, oil painting, wide shot" works better than "make a library picture". Image generation uses your image provider and may cost money per image.

## Searching memories and past chats

Needs: **Search** on. The tool searches character memories, rendered transcripts of past conversations, documents and the knowledge base.

Mention what you are after and, if it matters, when: "What did I tell you about my character's backstory?", "Remind me what we decided about the map in our first conversation". Time phrases like "last week" help, because the tool can limit its search to a period.

## Searching the web

Needs, all three: **Search Web** switched on in **Tools…**, **Allow web search tool** ticked on the character's connection profile, and a search provider key saved in Settings, in the **Connections** group, on the **API Keys** card. If any is missing, the tool is shown as unavailable with the reason.

Ask for current facts: "What is the latest stable release of Node?", "Search the web for recent reviews of this novel". Models can be wrong about recent events, so ask for sources when it matters.

## Project files and documents

Needs: a chat that belongs to a project. **Project Info** returns the project's overview, character roster and instructions. To read or change files, the document tools (**Document Editing** group) need the project to have a linked document store (Scriptorium). Without a linked store, those tools show as unavailable.

Ask about specific files: "Read `notes/outline.md` and summarize it", "Search the documents for every mention of the harbor". To keep a chat from changing files, untick the **Document Editing** group, or only the writing tools in it (Write Document, Find & Replace in Document, Insert Text in Document, Update Frontmatter, Update Heading Section, Move/Rename Document, Delete Document and the folder tools).

## Help and settings questions

Needs: **Help tools** turned on for the character, on the character's **Chat Defaults** page in the **Tools in a new chat** card. A character with it on can search these help pages, read your settings (never your API keys) and open the right Quilltap page for you.

Try: "What connection profiles do I have?", "Show me my chat settings", "Give me an overview of my settings", "How do I add a project?".

## Getting good results

- Be specific. Say which tool you want it to use when it matters ("search the web for…").
- If a result is not helpful, rephrase, add context, or ask the character to try another approach.
- Models can misread tool results or stop after one tool. Ask for another try.

## If something goes wrong

**The character never uses a tool.** Check that the tool is on in **Tools…** and not marked "(unavailable)". Check that the connection profile has **Allow tool use** ticked, because when it is off no tool is offered at all. Some models are poor at calling tools. Under **Tool format** on the connection profile, **Auto** is the right setting for most models, and a stronger model usually helps.

**A tool is dimmed in Tools….** Read the reason under it. Typical fixes: add an image profile, put the chat in a project, link a document store to the project, or turn on web search.

**The character says it cannot do something.** It may not have been offered the tool. Check the dialog. Remember that **Tools…** applies to the whole chat, but some tools also depend on each character's own settings (wardrobe, inventory, memory editing, help tools).

**Replies are slow.** Each tool call is an extra round trip to the model. Turn off the groups you do not need, or use a faster model.

**A tool call failed.** Unfold its panel and read the error. Then run the same tool from [Run Tool](run-tool.md) to see the problem on its own, such as a bad file path or a missing key.

**A picture in a tool panel says "Image Not Loaded" or "Image Deleted".** "Image Not Loaded" means the picture could not be fetched this time, and nothing has been deleted. Click **Try again**. "Image Deleted" means the picture's file is gone. Click **Remove** to clear the leftover reference to it.

**I want the character to stop using a tool for the rest of the chat.** Untick the tool in **Tools…** and click **Save**. It takes effect on the next message.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Tools](tools.md) — what each tool is and what it needs
- [Configuring Chat Tools](tools-settings.md) — switch tools on and off
- [Run Tool](run-tool.md) — run a tool yourself
- [Connection Profiles](connection-profiles.md) — **Allow tool use**, **Allow web search tool** and **Tool format**
- [Chat Settings](chat-settings.md) — other chat options
