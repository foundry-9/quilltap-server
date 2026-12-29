---
url: /salon/:id
---

# The Log

> **[Open this page in Quilltap](/salon)**

The Log is a shared notebook for your whole Quilltap instance. A character (or a custom tool) writes a short line into it when something is worth remembering, and any character in any chat can later search or read it. Use it for facts that should outlive a single chat: who owes whom a favor, what was decided, when something happened.

The Log is not the same as the Commonplace Book (a character's private long-term memory, see [Memory Maintenance](memory-maintenance.md)). Memories belong to one character, are rated and recalled automatically, and can be merged or forgotten over time. The Log belongs to everyone: one book, every chat, every character, plain lines in the order they were written.

There is no screen in Quilltap for browsing the Log. Characters use it through three tools, and you can run those tools yourself with [Run Tool](run-tool.md).

## What a log line is

- A message of 1 to 4,000 characters.
- Stamped with the time, the chat it was written in, and the character who wrote it. If you run the tool yourself from Run Tool, the line is credited to the character you chose under **Run as character**, which starts as the first active character. A line has no character only when the chat has no character in it at all.
- Written once and never edited. If the facts change, write another line.

## The three tools

Three tools are offered to characters in the Salon (Quilltap's chat screen). They are on by default, and they appear in the tool lists as **Write Log Entry**, **Search Log** and **Read Log**.

- **`log_create_entry`** (Write Log Entry) takes a `message` and records it.
- **`log_grep`** (Search Log) searches every line with a regular expression (a text-matching pattern, written in JavaScript syntax), newest first. It takes a `pattern` (up to 500 characters), an optional `ignore_case`, and a `limit` (50 unless told otherwise, 200 at most). If the log's database cannot be opened, it reports an error rather than an empty result.
- **`log_read`** (Read Log) reads lines by any mix of these filters:
  - `conversationId`: a chat's id, or `"current"` for this chat.
  - `character`: a character's name (any case) or id.
  - `from` and `to`: ISO-8601 dates or times, both ends included. A bare date such as `2026-10-19` means the whole of that day, counted in UTC, so giving the same date for both reads that one day.
  - `limit`: as above.

  With no filters, it returns the latest lines from everywhere.

The two reading tools answer with the lines (each with its text, chat, character id and name, and time), a count, and the limit applied.

## Who can read what

The Log covers the whole instance. A character can read lines that another character wrote in a different story, in a different project. If you do not want that, switch the Log tools off (see below).

One quirk applies to autonomous rooms (chats where characters talk among themselves). A line written during a turn is not saved until that turn's work lands, so a Read Log or Search Log later in the same turn does not see it. The next turn does.

## Switch the Log off

In a chat, open the right-hand sidebar, open the **Chat** section, and click **Tools…** to open **LLM Tool Settings**. The three tools sit together in a group called **The Log**. Untick the group, or any single tool, and click **Save**. The character is then not told those tools exist. Changes apply from the next message. A project's **Default Tool Settings** (on the project page, in the **Model Behavior** card) do the same for new chats in that project. See [Configuring Chat Tools](tools-settings.md).

The Brahma Console (the character-less model chat) does not offer the Log tools.

## Custom tools can write to it

A custom tool can have a log-line side effect: a line of text, written once the roll is done. It can use placeholders such as `{{value}}`, `{{roll}}`, `{{character}}` and `{{params.x}}`. In [Pascal's Workbench](pascals-workbench.md) this is the **Enter a log line** kind of side effect. It is a handy way to have a dice-driven event leave a note that other characters can find later. See [Custom Tools](custom-tools.md).

## How long lines are kept

By default the Log keeps every line for good. You can choose to have old lines removed instead:

1. Choose **Settings** on the rail.
2. Open the **Context & Memory** group.
3. Open **The Log** card.
4. Set **Keep Log lines for** to a number of days.

The value can be from 0 to 3650 days. The default is 0, which keeps every line. With any other number, the nightly clean-up removes lines older than that many days. If the card says that the saved value was damaged, enter the number you want, even if it is the one shown. Removed lines cannot be brought back, so if you set a limit, anything you want to keep for good should also go into a memory, a character's vault (the document store Quilltap keeps for that character) or a document.

This setting is separate from the LLM logs (the technical record of model requests). The LLM logs have their own **Keep LLM logs for** setting on the **LLM Logging** card, and how long the Log's lines are kept depends on this setting alone, whether LLM logging is on or off. There is one exception: the same nightly clean-up tidies both, so if this setting or the LLM Logging settings cannot be read or are damaged, nothing is deleted, from the LLM logs or from the Log, and Quilltap tries again the next day. See [LLM Logs](system-llm-logs.md).

Before version 4.17, Log lines were removed on the LLM logs' retention period, 30 days by default, but only while LLM logging was on. Lines removed that way are gone.

A full backup includes the Log and restores it. Exports of a single chat or character (`.qtap` files) do not include it, just as they do not include the LLM logs.

## If something goes wrong

**A character does not use the Log.** Characters only use a tool when it fits what you ask. Tell them what you want recorded ("write that down in the Log") or what to look up. Check that the group is ticked in **Tools…**, and that the connection profile has **Allow tool use** on, since that overrides the chat's settings.

**Searching finds nothing.** `log_grep` takes a regular expression, so characters such as `.`, `(` and `?` have special meanings. Searching is case sensitive unless `ignore_case` is set. Use Read Log with a character or date filter if the wording is uncertain.

**A date filter returns the wrong day.** Dates are counted in UTC, not your local time zone. Give a full timestamp with a time zone for exact ranges.

**A line is missing from a few minutes ago.** In an autonomous room, a line written in the current turn is visible from the next turn. Otherwise, check **Keep Log lines for** on **The Log** card: a line older than that many days has been removed.

**I wrote a line by mistake.** Lines cannot be edited or deleted from the chat. Write a correcting line. If **Keep Log lines for** is above 0, old lines age out after that many days.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Configuring Chat Tools](tools-settings.md) — switch the Log tools on and off
- [Run Tool](run-tool.md) — write or read Log lines yourself
- [Custom Tools](custom-tools.md) — tools that write Log lines as a side effect
- [Pascal's Workbench](pascals-workbench.md) — where the log-line effect is set up
- [Memory Maintenance](memory-maintenance.md) — how each character's private long-term memory is kept
- [LLM Logs](system-llm-logs.md) — the technical record of model requests, and its own retention
