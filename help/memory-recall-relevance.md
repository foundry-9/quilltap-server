---
url: /settings?section=memory-recall
---

# Recall Relevance

> **[Open this page in Quilltap](/settings?section=memory-recall)**

Each character has a long-term memory called the Commonplace Book. Before a character speaks, Quilltap searches that memory and hands the model the memories that fit the moment. This is called recall. The **Recall Relevance** card in Settings controls three parts of it: whether memories tied to one project can show up in another, whether recall follows links between memories, and whether past conversations are looked up on every turn. This page also explains how recall chooses memories, so you can tell why a character remembered something, or did not.

## What "memory" means in Quilltap

An AI model does not remember anything between requests. It only sees the text Quilltap sends it. Quilltap gives each character a memory by writing short notes and sending the relevant ones along with each request.

- **What is remembered.** Notes in plain words, such as "Amy forgave Charlie for acting without asking her." Each note records who it is about, how important it is (0 to 1), when it happened, and whether it holds everywhere or only inside one project. A character forms notes about what it did and decided itself, and about what it noticed in the other characters (how often is set on the **Extraction Grain** card, described in [Memory Maintenance](memory-maintenance.md)). This is true for a character you play yourself (some apps call this a persona) too (see [Memories of a Character You Play](memory-playing-a-character.md)). You can also write notes by hand.
- **When.** After each turn finishes, in the background. When a long chat is folded into its running summary, Quilltap also writes dated accounts of what happened (see [Memories With Dates and Places](episodic-memory.md)). Tidying runs about once a day, if you turn it on.
- **Which model.** The **cheap LLM**, a small inexpensive model you choose on the **Cheap LLM Settings** card in the **Connections** group of Settings, reads the exchange and writes the notes. Your **default embedding profile** (see [Embedding Profiles](embedding-profiles.md)) turns each note into a list of numbers so Quilltap can find notes by meaning. A chat set to **Unmoderated** uses the uncensored profile for this work (see [The Concierge](the-concierge.md)).
- **What it costs.** Memory is not free. Every turn can cost one or more cheap-LLM calls for each character that forms notes, one embedding call for each candidate note, and one embedding call to look up the memories for the next reply. If those profiles are paid, you pay. A local model through Ollama or the free **Built-in (TF-IDF)** embedding option costs nothing. The optional steps cost more: **Consolidate** and **Regenerate Memories** make a model call for every cluster or every turn.
- **What you must set up.** Quilltap saves a note only once it is embedded, so a default embedding profile is required. Without one, Quilltap saves no new memories at all. If the provider is only down for a moment, the task is tried again (see "No new memories are being saved at all" below). The **Mem** chip in the toolbar shows how many memory jobs are waiting.

## Where to find it

1. Open **Settings** and go to the **Context & Memory** group.
2. Open the **Recall Relevance** card.

Each control saves as soon as you change it. The settings apply to every character and every chat.

## Keeping project memories in their own project

When Quilltap writes a memory, it notes whether the memory is true everywhere ("wide") or only inside one project or story ("narrow"). A character who appears in several projects can then keep a vow that belongs to one story out of another, where it would make no sense. A memory from a chat that is in no project, or a memory written before Quilltap added this note, is never penalized.

The **Cross-project memories** menu decides what happens when a narrow memory from one project is a candidate in a chat belonging to a different project, or in a chat that belongs to no project:

- **Down-weight (recommended).** The memory is strongly demoted, so it almost never appears, but a very close match can still get through. This is the default.
- **Exclude.** The memory is left out of that chat completely. Choose this if you want a hard wall between projects.

A memory that is true everywhere is never touched by this setting.

## Follow the threads between memories

Memories can be linked to each other. When Quilltap writes a memory that is related to an existing one, it records a link. With **Follow the threads between memories** turned on, recall collects its first set of matches, then also pulls in the memories most strongly linked to each of them, and lets those compete for a place. It follows links one step only, up to three links from any one memory and ten in total.

Turn this on if a character often fails to recall something that is clearly connected to what you are discussing, but does not share its words. For example, recalling a vow might also bring back the quarrel that caused it. It costs a little more work on each turn. It is off by default.

## Consult past conversations every turn

Every conversation a character takes part in is summarized and the summary is filed in the character's vault (the document store Quilltap keeps for that character), in a folder called `Conversation Summaries`. Quilltap uses those files to give the character a short list of related past conversations, with an ID the character can pass to the `read_conversation` tool to read the full transcript. A character who joined a chat without its history gets no copy of a summary that covers what was said before they joined, and reads only the part of the transcript from when they joined. See [Chat Sidebar](chat-participants.md).

By default Quilltap updates that list at three moments only: when a chat opens (or a character joins), when a new summary is written, and when someone speaks about the past. When a new summary is written in a chat with more than one character, yours included, the list is whispered to the character it is for, so the other characters do not read it; turn on **All Whispers** in the **Visibility** drawer to see it yourself. If the conversation drifts to a new subject in between, the list is out of date.

Turn on **Consult past conversations every turn** to refresh the list on every turn. It uses the lookup Quilltap already makes for the memory search, so it does not make a second call to your embedding provider. The cost is a little more reading and a few more lines in each turn's memory section. The list never repeats a conversation already shown to that character on that turn. Its length follows the model's context window: three for a small window, up to ten for a large one. It is off by default and applies to all conversations.

If this list is empty for older chats, see [Regenerate Conversation Summaries](conversation-summary-regenerate.md).

## How recall chooses memories

On each turn Quilltap forms one question describing the moment and searches the character's memories with it. It then ranks the matches. The goal is to show memories that answer the current moment, not just the heaviest ones. In plain terms:

- **Relevance leads.** A memory of high importance that has no bearing on the conversation is not allowed to push in front of one that does. Importance still counts, but it does not drown out relevance.
- **Small boosts, kept small.** A memory gets a lift when it concerns someone present in the chat, when its subject matches the current topic (philosophy, banter, a confession), when it is a project memory for this project, or when it is very recent (the last day or two). A memory earns these lifts only in proportion to how well it fits the moment, and the combined lift has a ceiling.
- **Outgrown memories sink.** When Quilltap writes a note, it tags it as describing the past (true once, no longer true), a single moment, the present, or the future. Notes about the past and notes true only at one moment are demoted. A memory marked resolved (a hurt that was later mended) is ranked below the repair.
- **No filler.** If nothing fits, Quilltap shows nothing, rather than an unrelated memory.
- **No repeating itself.** A memory shown in the last few turns is demoted, not banned. If it is still the best match, it still wins. When someone asks about the past, this rule is paused.
- **Names are searched for.** When the conversation names a place or person, Quilltap also looks for that name in the memories. It prefers distinctive names (a particular piano) over the names of people in the room.
- **Importance fades.** A memory's salience is its importance, raised a little each time it is observed again, and then fading with a half-life of 30 days since it was last reinforced. There is no floor. Memories below 0.3 in reinforced importance are not offered on the ordinary paths (the turn's memory section, the standing list, answers from Carina, and the recap at the start of a chat). A character who searches its own memory on purpose sets no such floor unless it asks for one.

A memory counts as "recently consulted" only if it was actually delivered to the character, in the turn's memory section or a search the character ran. Memory Maintenance uses this record, so memories you open yourself in the Commonplace Book do not count.

## The numbers behind the ranking

If you are tuning the three settings, or trying to work out why one memory beat another, these are the figures Quilltap uses. They are fixed. Only the three controls on the card change.

1. **The base score.** Each candidate gets 75% of its score from how close its meaning is to the question, and 25% from its salience (importance, raised by 0.05 each time the note is observed again, halved every 30 days).
2. **Adjustments.** The base score is then multiplied by each of these that applies:

| Condition | Multiplier |
|---|---|
| Project-specific memory, same project as this chat | 1.15 |
| Project-specific memory from another project (or this chat is in no project), **Down-weight** | 0.15 |
| The same, **Exclude** | removed |
| About a character present in the chat, including the one speaking | 1.2 |
| Its topic matches the topic of the moment | 1.1 |
| Happened in the last 24 hours (not counting this chat's own memories) | 1.3 |
| Happened between 24 and 48 hours ago | 1.15 |
| Inside a time period you asked about | 1.3 |
| Tagged as the past | 0.85 (1.15 when you ask about the past) |
| True only at one moment | 0.7 (no penalty when you ask about the past) |
| Shown in one of the last 3 turns | 0.6 (not applied when you ask about the past) |
| A hurt that a later repair settled | 0.6 |

3. **Limits on the boosts.** All the boosts together are capped at 1.4. A boost counts in full only when the memory is a close match, at least as close as 0.45 or within 0.15 of the best match, whichever is higher. It fades to nothing for a memory 0.10 further below that. Penalties always apply in full.

What this means for your three controls:

- **Down-weight** multiplies a memory from another project by 0.15. That is a heavy penalty, but a memory that matches the question far better than anything else can still come through. **Exclude** removes it. Neither touches a memory tagged as true everywhere.
- **Follow the threads between memories** adds memories linked to the top matches to the pool, then ranks everything together under the same rules. The linked memories are marked as such in the debug information.
- **Consult past conversations every turn** changes only the list of past conversations. It does not change which memories are chosen.

## How much a character is given

Each turn the character receives two lists:

- **A standing list** of the most firmly established memories. It stays the same from turn to turn, so the provider can cache it. Each conversation has its own list. When maintenance changes a character's memories, or you edit or delete one, that character's lists are rebuilt on the next turn, in autonomous rooms too.
- **A short list of memories that fit this moment.**

Both lists grow with the model's context window. A model with a small window gets about five memories for the moment and twenty-five on the standing list. A model with a large window gets up to fifteen (up to thirty when the conversation reaches back into shared history) and up to sixty. The standing list is ordered by how well established a memory is: its importance together with how often it has been observed again, with the most recently reinforced winning ties.

A memory appears in at most one list per turn. The standing list has first claim, then the moment's list, then what the character recalls about the other people present.

On a model with a small context window (about 8,000 tokens), the last message in the conversation sometimes does not fit beside everything else on a turn. The character always gets that message, because a reply to nothing is worse than a reply with less memory. To make room, Quilltap leaves recalled material out of that turn in this order until the message fits: past conversations, memories about the other people present, the moment's list, the retrospective recap, the running recap, knowledge-base excerpts, and lore. The present state of the scene is never left out. Memories that were left out are not marked as used, so they can come back on a later turn.

## What the model is shown

The memory lines carry only what a character could use: when it happened (and the story time if one is kept), whose life it is about, the memory's own words, a digest's note count, and its keywords. The moment's list says how long ago ("[yesterday]"). The standing list and "Those Closest to You" give the date instead ("[2026-12-03]"), because they stay the same from turn to turn. The date lets the model put two memories in order, so it can tell that "told Tobias about the job offer" came after "Tobias doesn't know yet." A digest that sums up a long-standing fact, rather than one event, has no date. Internal numbers, such as IDs and scores, are not put in the text, because models sometimes read them aloud. They are recorded in the debug information for each reply.

A memory about someone else is announced as such, with "About Marion:" before it, and a character's own memories carry no prefix. This keeps a character from taking another person's confidence as its own.

## Digests first, then fragments

After Memory Maintenance has run, a character's memories include digests, single notes that stand for a cluster of related notes (see [Memory Maintenance](memory-maintenance.md)). Recall prefers them. The standing list starts with the best digests about each person present (three each) and about the character itself (five), then fills the rest with the most established single memories. A digest shown to the model says where it came from, for example "(from 14 notes)".

Recall draws only on active memories. The originals a digest replaced, and anything moved to the archive, are not offered. They are not lost. When a character searches its own memory with the `search` tool, archived memories are included and marked "(archived)".

## People closest to the character

A character should not forget its sister because she stepped out of the room. Quilltap uses your Groups (see [Groups](groups.md)) to decide who is close. After the people present and the character itself, the standing list includes memories about everyone who shares a Group with the character, their **inner circle**. Members of the smallest Group come first, on the principle that a household of four is closer than a club of forty:

- Members of the character's tightest Group get three digests each.
- Members of the next Group get two.
- Members of any looser Group get one.

The inner circle can take no more than a third of the standing list, and when room is short, the loosest acquaintances give way first. These memories appear under their own heading, "Those Closest to You", in full rather than in summary. If you change a Group's membership, the next turn's list is redrawn. A character in no Group has no such section. Anyone who is present in the chat is recalled among the present company and is not counted twice.

## Keystones: facts that never change

Some facts should not be ranked, summarized or tidied away: a sister's name, someone's hair color, a child on the way. You can mark any memory as a **keystone**.

1. Open **Characters**, pick the character, and go to the **History** tab.
2. In the **Memories** card, open the memory, or add one with **Add Memory**.
3. Tick **Keystone — always remembered** and save.

From then on:

- When its subject is in the room, is the character itself, or belongs to its inner circle, the keystone goes on the standing list ahead of every digest about that person. It is recalled in full, never in summary.
- When the list runs short of room, every ordinary line gives way before any keystone.
- Memory Maintenance never folds, digests or archives it, and Regenerate Memories never deletes it. Only you can change its words, and only you can delete it.
- A keystone about someone outside all three circles has no reserved place. It competes like any other memory, though it is still shown in full when it wins one.

You may keep at most **five** keystones about any one person, and five about the character itself. Quilltap will not accept a sixth until you remove one. An archived memory cannot be a keystone. Mark the digest that replaced it instead. In the Memories card, **Keystones only** shows just these.

## How new memories are rated

The standing list can only be as good as the importance ratings it is sorted by. New memories are rated on this scale:

| Rating | What it is |
|---|---|
| 0.95 | Changes a life or a bond: a marriage or vows, a pregnancy, a birth, a death, a change of body, someone joining or leaving the family |
| 0.85 | A revelation that changes how a character sees themselves or someone else, or a personal promise about the relationship itself |
| 0.60 to 0.65 | A substantial new fact, plan or position, including a commitment to build, file, fix or decide something |
| 0.45 | A working decision or task agreement made in passing |
| 0.40 and below | Passing preferences, gestures and single notes |

Work of any kind never rates above 0.65, however firmly promised. A pregnancy is 0.95 whether it was announced, confessed or overheard. The same scale applies to new notes, to episodes (dated accounts of an event) and to digests. Memories written before this scale was adopted keep their old ratings.

## What a character told someone

A roleplay character often invents specifics: the clerk's name, the year the lighthouse was built. A detail that is not remembered may be told differently next time. So Quilltap also keeps a note of what a character **told someone as fact**. It is filed as the telling ("I told Sam the deed is in Amos Cottrell's name"), never as bare truth, because the character may be mistaken, guessing or lying. Only checkable things qualify (a name, a date, a figure, a place, what a document says). Jokes, opinions and guesses do not, and neither does anything someone else said. If the character retracts or admits it, that is filed instead.

Quilltap checks what the character has said before. The same tale told twice is filed once. A changed detail is filed as a correction. Such a note is rated 0.35, or 0.45 when others are about to act on it, and at most one is kept per turn, in a slot of its own. A character's answer at the reference desk (see [Carina](carina.md)) is kept the same way, as "asked this, I answered that". An answer of "I don't know" is not kept. Characters you play yourself and assistants on ordinary tasks do not get these notes.

If you use the hourly limit on the **Extraction Grain** card, note that its importance floor (0.7 by default) sits above every work note. When a character writes notes quickly, the limit keeps the matters of the heart and drops the shop talk first.

## If something goes wrong

**A character forgot something important.** Check, in order: that the memory exists (open the character's **History** tab and search the **Memories** card); that it is active, not archived (use the tier filter); that an embedding profile is set up and working (see [Embedding Profiles](embedding-profiles.md)), since without one Quilltap saves no new memories and recall falls back to matching words; and that the memory is not a project memory from another project, with **Cross-project memories** set to **Exclude**. If the fact must always be known, make it a keystone.

**A character recalls something from a different story.** Set **Cross-project memories** to **Exclude**. Quilltap decides whether a memory is project-specific when it writes it, so a memory written as "wide" can still appear everywhere. Edit or delete it if it is wrong.

**A character brings up something that never happened here.** Look at the memory in the Memories card. If it came from an earlier chat in the same project, that is expected. If it records an agreement nobody made, delete it or rebuild the chat's memories (see [Regenerate the Commonplace Book](memory-regenerate.md)).

**Recall seems slow.** The memory lookup runs before each reply. Turning on **Follow the threads between memories** and **Consult past conversations every turn** adds a little to it. Turn them off to test.

**Memories from a chat I just had do not appear.** Memories from a chat form in the background after a turn ends. Watch the **Mem** chip in the toolbar.

**The Recall card says the saved value was damaged.** Quilltap shows the parts of the setting it could keep. Until you save it, characters recall by the default settings, and no new memories are extracted. Click **Save as shown**, or change any control on the card.

**No new memories are being saved at all.** Look at the memory cards first: if one says that its saved value was damaged, save it. Then check that a default embedding profile exists (without one, new notes are discarded), that the cheap LLM is set up on the **Cheap LLM Settings** card, and that you have not switched on the hourly limit on the **Extraction Grain** card. The log shows "Memory not admitted: embedding failed" when the embedding step is the problem. If your embedding provider is down or does not answer, Quilltap saves none of that turn's notes yet, and the memory task is tried again after a delay. A task that uses all its attempts stops. To form those memories later, run **Re-extract Memories** for that chat once the provider works. It deletes the memories extracted from the chat and forms them all again (see [Regenerate the Commonplace Book](memory-regenerate.md)).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=memory-recall")`

## Related Pages

- [Memories With Dates and Places](episodic-memory.md) — dated memories, episodes, and questions about the past
- [Memories of a Character You Play](memory-playing-a-character.md) — how a character you play forms its own memories
- [Memory Maintenance](memory-maintenance.md) — digests, the cap and the archive
- [Groups](groups.md) — the groups that define a character's inner circle
- [Embedding Profiles](embedding-profiles.md) — the semantic match that recall ranks on
- [Chat Settings: The Staff Behind the Scenes](chat-settings-ai-services.md) — the cheap LLM that writes the notes
- [Regenerate Conversation Summaries](conversation-summary-regenerate.md) — fills in the past-conversation files for older chats
- [The Command Line and the Commonplace Book](cli-memories.md) — survey and search memories from the command line
