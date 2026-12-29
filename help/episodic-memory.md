---
url: /settings?group=context-memory
---

# Memories With Dates and Places

> **[Open this page in Quilltap](/settings?group=context-memory)**

Quilltap's memory records not only what happened but also when and where. Each memory carries the date the event took place, the places and people involved, and, if you choose, the time in the story. A character can then answer questions such as "do you remember the place we visited last week?" from dated records, and does not have to guess. This page explains how that works and what you can control.

The Commonplace Book is the name for a character's long-term memory. You do not need to turn any of this on. It works for every chat, as long as memory is working at all: a cheap LLM writes the notes after each turn and a default embedding profile is needed to save them, both of which can cost money if they are paid services (see [Recall Relevance](memory-recall-relevance.md) for what Quilltap remembers, when, and what it costs). The two things you can change here are **The Story's Clock** in the chat sidebar and the time zone Quilltap uses.

## How a memory gets a date

When a memory is written, Quilltap works out when the event happened, not when the note was written. A memory formed today about last month's outing is filed under last month.

When memories are shown to a character, each one carries its age, for example "3 days ago" or "last week". The character can then say "yes, last Tuesday" with confidence.

A memory also records the places and people it involves. This helps Quilltap find the right memory when a conversation mentions a particular lighthouse or a particular friend.

## Episodes

A real outing spans many turns, and one-line notes lose the thread. So Quilltap also writes **episodes**: short, dated accounts of what happened, where, and with whom. It writes an episode when part of a chat is folded into the chat's running summary (the summary that replaces older messages once a chat grows long). This is an extra call to your cheap LLM each time a stretch is folded. The individual notes from that stretch are linked to the episode.

- **Timeline.** The running summary also gains a dated **Timeline** of events. It is copied into the vault of each character in the chat (the document store Quilltap keeps for that character), in the `Conversation Summaries` folder (see [Regenerate Conversation Summaries](conversation-summary-regenerate.md)).
- **Episodes are written once per stretch.** Quilltap remembers how far it has gone, so a later pass writes episodes only for chapters it has not yet covered. A very long unwritten stretch is read a few dozen messages at a time.
- **Quiet chats are caught up.** If a chat goes quiet for a couple of hours, the daily maintenance round continues writing the episodes it has not yet reached, a few at a time, but never past the last part of the chat that has been folded into the summary. It leaves out chats that have not been used in the last 30 days.
- **Episodes get some protection** in Memory Maintenance (see [Memory Maintenance](memory-maintenance.md)).

## Two visits are two memories

Visiting the same harbor in spring and again in winter should give two memories, not one. Before Quilltap merges a new memory into an existing one, it compares the dates. If the dates are far apart, they are different occasions and both are kept. Quilltap checks every close match, not only the closest, so a retelling of last Tuesday's outing still finds last Tuesday's memory even when a similar spring visit sits beside it.

Quilltap also does not merge a note about one person into a note about another, or a dated episode into a general fact, however similar their wording. They are kept apart and linked.

## Asking about the past

Ordinarily recall favors fresh and current memories. When a conversation turns to the past ("remember when...?"), recall changes:

- **Past memories are favored** instead of held back.
- **The time period you named is searched directly.**
- **The usual rule against repeating a memory it just offered is paused.** If you ask again, you want the same memory found.
- **A list of dated past conversations is added.** It names the conversations that cover that period, each with its date and an ID. The character can open one with the `read_conversation` tool to reread the original scene. This includes conversations from that period that have not been summarized yet.

Quilltap understands the everyday day words without asking a model: *today, this morning, last night, yesterday, the day before yesterday, N days ago* (up to fourteen days) and *last week*. Say "how did it go this morning?" and the morning is what gets searched.

Recent events get a small boost in any conversation, with or without a past-tense phrase. A memory of something that happened within the last day or two ranks a little higher, so yesterday afternoon is not buried under older facts. Memories formed in the conversation you are in are left out of this boost, because they are already in front of the model.

## What characters can do with these tools

Characters can search their own memories with the `search` tool, and they can read a past conversation with `read_conversation`.

- **`search`** accepts a time period (`since` and `until`, as dates) and a subject (`aboutCharacter`). Each result shows the memory's event date, its source conversation and its ID, once, in plain text.
- A search for a particular period looks at that period first. A question about "yesterday at the pool" is not drowned out by a summer of earlier afternoons. When the period is two weeks or shorter, everything dated in it is eligible, however loosely it matches the words.
- A search with a date range leaves document stores out by default, because documents seldom say when anything happened.
- When a search finds nothing, it says why: either nothing matched the words, or nothing happened in that period. In the first case it lists the conversations from that time so the character can go and read them.
- **`read_conversation`** can fetch a slice of a long conversation, using `interchange_start` and `interchange_end`.
- Every character is told to say "I don't recall" when a search turns up nothing, and not to invent the details.

## One calendar for filing and finding

Quilltap uses a single calendar for writing memories and for searching them, so "last night" means the same evening on both sides. Windows do not overlap: yesterday ends exactly where today begins, and no memory is counted in both. *Last week* means the previous Monday through Sunday.

**Which time zone is used.** In order:

1. The `QUILLTAP_TIMEZONE` environment variable the server was started with.
2. The time zone of the machine running Quilltap.

No screen in Quilltap sets a default time zone for the memory calendar. The **Timezone** field in a chat's timestamp settings (see [Chat Settings](chat-settings.md)) changes only how times are displayed in that chat, and it does not move the memory calendar. To change the calendar, change the environment variable or the machine's time zone, and restart Quilltap.

If you run Quilltap in Docker, the machine time zone is often UTC. Set `QUILLTAP_TIMEZONE` to your own time zone, for example `America/New_York`, so that "last night" matches your night.

Changing the time zone later does not re-file existing memories. Older memories that were filed at midnight UTC were moved once to midnight of the same day in your time zone, and memories with an actual time of day were left alone.

## Stories on their own calendar

If your chat is fiction that runs on its own clock (the third night at sea, the eve of the coronation), you can tell Quilltap to keep that calendar too.

1. Open the chat and open the sidebar.
2. Unfold the **Chat** card.
3. Find **The Story's Clock** and choose **Story time**. The other choice, **Real time**, is the default.

With **Story time**, in-story time phrases are kept with each memory and shown with it, alongside the real date. The setting applies per chat, takes effect on the next turn, and does not change memories already filed.

## Agreements, repairs and honest records

Memories do not record an agreement unless the agreeing person's own words of assent appear in the transcript. A proposal is recorded as a proposal, and a time limit ("until breakfast") stays in the text. See [Memories of a Character You Play](memory-playing-a-character.md) for the full rules. Older memories that claim an agreement nobody made can be rebuilt with the Regenerate Memories card (see [Regenerate the Commonplace Book](memory-regenerate.md)).

## If something goes wrong

**A character says it does not remember something recent.** Memories form after a turn finishes, in the background. Wait a moment, and check that the **Mem** chip in the toolbar is quiet. Also check that a cheap LLM and a default embedding profile are configured, because a note is saved only once it is embedded (if the embedding provider is briefly down, the task is tried again), and without an embedding Quilltap cannot match memories to the question (see [Embedding Profiles](embedding-profiles.md)).

**"Last night" or "yesterday" finds the wrong day.** Check the time zone, as described above. A server in UTC draws day boundaries at UTC midnight unless you set `QUILLTAP_TIMEZONE`.

**A character mixes up two visits to the same place.** Older memories filed before dated records may have merged. Rebuild the chat's memories with **Re-extract Memories** in the chat sidebar (see [Regenerate the Commonplace Book](memory-regenerate.md)).

**A story's memories show real dates.** Switch that chat to **Story time** in the sidebar. New memories will then use the story's clock. Existing ones keep their dates.

## For developers and tinkerers

With Quilltap running, `quilltap dev recall-replay <chatId>` replays a turn's memory recall against the running server and prints the ranking table with every multiplier that fired, so you can see why a memory surfaced or sank. It changes nothing. Add `--turn <n>` to replay an earlier turn, or `--json` for raw output. See [The Command Line and the Commonplace Book](cli-memories.md) for options.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=context-memory")`

## Episodes From a Closed Scene

When you close a scene by hand, each item you confirm becomes an episode memory for the characters who witnessed it, and those memories replace the automatic episodes for that stretch. A memory from a closed scene names the scene, so the character can reopen it. See [Closing a Scene](scene-closing.md).

## Related Pages

- [Closing a Scene](scene-closing.md) — filing a stretch of a chat by hand
- [Recall Relevance](memory-recall-relevance.md) — how Quilltap chooses which memories to show each turn
- [Memory Maintenance](memory-maintenance.md) — tidying memories, with some protection for episodes
- [Regenerate Conversation Summaries](conversation-summary-regenerate.md) — the summaries that carry the Timeline
- [Regenerate the Commonplace Book](memory-regenerate.md) — rebuild memories and episodes from the chat history
- [Memories of a Character You Play](memory-playing-a-character.md) — the rules for agreements and repairs
- [The Command Line and the Commonplace Book](cli-memories.md) — the `recall-replay` tool and its siblings
