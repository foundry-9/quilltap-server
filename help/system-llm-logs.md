---
url: /settings?section=llm-logs
---

# LLM Logs

> **[Open this page in Quilltap](/settings?section=llm-logs)**

Every time Quilltap asks an AI model for something, it can keep a record of the request and the answer. These records are the LLM logs (LLM means large language model, the kind of AI behind a chat). They let you see exactly what a model was sent and what it replied, which is the best way to work out why a character said something odd, why a request failed, or why a chat is using more tokens than you expected. A token is a small piece of text, roughly three-quarters of a word, and providers charge by the token.

You can read the logs in two places: the LLM Inspector, a side panel inside a chat, and the **LLM Logs** card in Settings. The **LLM Logging** card in Settings controls whether logs are kept.

## What each log records

For each call, a log entry holds:

- When the call was made, and how long it took.
- The type of call (chat message, memory extraction, image prompt and so on).
- The provider and model.
- The messages sent to the model, with each message's role and length, plus the temperature, the maximum tokens and the number of tools offered.
- The model's reply, or the error if it failed.
- Token counts (prompt, completion and total), and cache counts when the provider reports them.

Quilltap logs the calls it makes for a chat, including ones that fail, stall, are stopped by you or are abandoned partway. A refused reply is logged next to the retry that replaced it. The logs also include background work such as memory extraction, summaries, titles and image prompts. If a background task fails and is tried again, the calls of each try are listed.

Logs do not show a price. To see estimated cost, turn on the options in the **Token Display** card in **Composer & Display** settings, or see the [Almanack](the-almanack.md), Quilltap's system report, for usage figures.

## Open the LLM Inspector in a chat

The LLM Inspector is a panel on the side of the chat that lists every logged call for that conversation, oldest first. Open it in any of these ways:

- Click the code icon (**Toggle LLM Inspector**) in the chat toolbar, at the top right.
- Press **Cmd+Shift+L** on macOS, or **Ctrl+Shift+L** on Windows and Linux.
- Click **View LLM request/response logs** in the action bar of an assistant message that has logs. The panel opens at that message's entry.

The toolbar button and the shortcut are available only while **Enable Logging** is on. If logging is off, the panel says "LLM logging is disabled."

After each reply, the panel refreshes itself. You can also click the refresh button at its top.

The panel first reads the newest 500 calls. If the chat has more, a line at the top says so, for example "Showing the newest 500 of 1,800". Click **Show older calls** next to it to read the next 500, as often as you need. The line and the button disappear when every call is shown. If the button reads **Try again**, the older calls could not be read; the ones already shown stay, and another click asks again.

If the panel cannot read the calls at all, it shows an error with a **Retry** button.

## Read an entry

Each row in the Inspector shows:

- The time of the call.
- A small badge for the type of call. Examples are Chat, Tool, Memory, Title, Summary, Compress, Scene, Image and Safety.
- The provider and model.
- Tokens as `prompt → completion`.
- The duration.
- A chat icon if the call belongs to a message, and a red alert icon if it failed.

Click a row to open it. It has three tabs:

- **Request**: provider, model, type, message count, temperature, maximum tokens, number of tools, and each message sent to the model. Long messages are cut after 500 characters; click **Show all** (the button also gives the character count) to see the rest.
- **Response**: whether the call succeeded, with the error text if it failed, and the model's reply.
- **Usage**: prompt, completion and total tokens, cache creation and cache read tokens when reported, and the duration.

### Filter the Inspector

The drop-down at the top of the panel narrows the list. It works on the calls read so far, so in a long chat click **Show older calls** to look further back.

- **All**: every entry.
- **Chat Messages**: the replies and their tool continuations.
- **Storyteller Rounds**: bids and every other call in a Storyteller round.
- **Memory**: memory extraction.
- **System Ops**: titles, summaries, context compression and scene tracking.
- **Image**: image prompts, descriptions, appearance, the images themselves, and wardrobe, inventory and atlas pictures.
- **Safety**: dangerous-content classification.
- **Other**: everything else, such as answer confirmation, Pascal's consultations, voiced lines and the character workshops.

## Read logs from Settings

1. Open **Settings** and choose the **Data & Maintenance** group.
2. Open the **LLM Logs** card.

The card lists the 20 most recent calls across all chats and background work, newest first. Each row shows the type, the provider and model, the time, the token total and the duration. Click a row to open its full detail. **Refresh** reloads the list. The card has no search or filter, so for older entries or a specific chat use the Inspector.

A character's own page also has an **LLM Logs** section in its history area that shows the 10 most recent calls for that character.

## Turn logging on or off, and keep fewer logs

Open **Settings**, choose **Data & Maintenance**, and open the **LLM Logging** card. The heading inside the card reads **LLM Request Logging**.

- **Enable Logging**. On by default. When it is off, nothing new is recorded and the Inspector button disappears. An [autonomous room](autonomous-rooms.md) with a token or spending limit, and every autonomous room while a daily token budget is set, pauses until logging is on again, because those limits are counted from the logs.
- **Keep LLM logs for**. 30 days by default, and greyed out while logging is off. LLM logs older than this are deleted automatically. Enter 0 to keep them forever, or any number up to 365 (higher numbers are set to 365). The value is saved when you leave the field or press Enter. An empty or non-numeric entry is ignored and the old value returns.

The automatic cleanup of LLM logs runs only while logging is on and **Keep LLM logs for** is above 0. It uses the number that is saved when it runs. If your logging settings, or the setting for how long the Log keeps its lines, cannot be read or are damaged, nothing is deleted, from the LLM logs or from the Log, and Quilltap tries again the next day.

This setting does not apply to [the Log](the-log.md), the characters' shared book, even though it is kept in the same database file. The Log has its own setting, **Keep Log lines for** on **The Log** card in the **Context & Memory** group, and keeps every line by default.

Logs are stored on your own computer in a separate database file, `quilltap-llm-logs.db`, so heavy logging cannot damage your main data. They are included in backups.

## Use logs to troubleshoot

### A reply looks wrong

1. Open the Inspector and find the call, using the time and the **Chat** badge. The **View LLM request/response logs** button on the message takes you straight to it.
2. On **Request**, read the messages that were sent. Check the system prompt, the history, and what the character was told.
3. On **Response**, see exactly what came back.

Common causes are a missing instruction, an old message still in the history, or a reply cut off by the maximum token limit.

### A call failed

Entries with a red icon failed. Open **Response** to read the provider's error. Frequent ones:

- **Rate limit**: too many requests too quickly. Wait and try again.
- **Invalid API key or authentication error**: test the key. See [API Keys](api-keys-settings.md).
- **Model not found or not available**: the profile names a model your account cannot use.
- **Context too long**: the chat plus the reply exceed the model's limit. Start a new chat or let Quilltap compress older messages.
- **Network error**: Quilltap could not reach the provider.

### Costs are higher than expected

1. Look at the **Usage** tab of the biggest calls. A long prompt on every turn is the usual cause, because the whole conversation history is sent each time.
2. Look at the **Memory**, **Summary** and **Image** entries. Background tasks add up. A cheaper model for them helps. See [Chat Settings — The Staff Behind the Scenes](chat-settings-ai-services.md).
3. Compare with your provider's billing page, which is the authoritative record of what you were charged.

Cache read tokens are normally billed at a lower rate than ordinary prompt tokens, so a high cache count is good news.

## Common questions

**The Inspector button is missing.** Logging is off. Turn on **Enable Logging** in the **LLM Logging** card. Only calls made after that are recorded.

**A message has no "View LLM request/response logs" button.** No log is attached to it, or its log has not been read yet. In a chat with more than 500 calls, open the Inspector and click **Show older calls**; the button appears once the message's call has been read. Otherwise the log may be older than your retention period, or logging was off at the time.

**Older logs are gone.** The retention period deleted them. Raise **Keep LLM logs for** or set it to 0.

**Do logs contain my private conversations?** Yes. They hold your prompts and the model's replies. They stay on your computer and in your backups. Before sharing a log or a backup with anyone, check what is in it.

**Can I delete logs?** Lower the retention period and the next cleanup removes them.

**Token counts look different from my provider's.** Quilltap records the counts the provider reports. Some providers do not report them for every call, so an entry may show no usage.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=llm-logs")`

## Related Pages

- [System Tools](system-tools.md) — overview of the Data & Maintenance group
- [Connection Profiles](connection-profiles.md) — the models these logs describe
- [The Almanack](the-almanack.md) — the system report
- [The Log](the-log.md) — the characters' shared book, pruned by the same cleanup
- [Chat Settings](chat-settings.md) — token display options
