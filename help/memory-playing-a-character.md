---
url: /settings?group=context-memory
---

# Memories of a Character You Play

> **[Open this page in Quilltap](/settings?group=context-memory)**

In a chat, you can take over one of the characters and type their lines yourself. This is called impersonating. In the chat sidebar, the button on a character's card is titled **Speak as** the character's name (see [Chat Sidebar](chat-participants.md)). Quilltap treats the character as a full participant while you drive it: it forms memories of what the character did and said, and of the people it met, exactly as it would if an AI were playing the part. When you hand the character back, it remembers the scenes you played.

This page explains what is remembered, the rules that decide what counts as an agreement or a forgiveness, and what to do when a memory is wrong. The same rules apply to every character in the chat, not only the one you play.

## What is remembered

While you play a character, the Commonplace Book (a character's long-term memory) forms two kinds of memory for it:

- **Memories of itself.** Decisions it made, lines it would not cross, and small revelations. When you write "I told her I would not go," Quilltap understands that "I" is the character, and files the decision under the character's own name.
- **Memories of the others in the scene.** Its impressions of the other characters, formed in the same way as for an AI-played character. The duelist remembers the captain's threat. The confidante remembers who confided.

The other characters in the scene also form memories about the one you are playing, as they always have.

When the character goes back to being played by the AI, it carries what it learned while you were playing it and picks up the thread.

## What you need to do

Nothing. There is no setting to turn on. Memory forms for a character you play as long as memory extraction is working for the chat:

- Memory extraction runs on your **cheap LLM** (see [Chat Settings: The Staff Behind the Scenes](chat-settings-ai-services.md)), so a cheap LLM must be set up. It also needs a default embedding profile, because a note that cannot be embedded is not saved (see [Embedding Profiles](embedding-profiles.md)). Both can cost money if they are paid services.
- The same limits apply as for any character. If you turned on the hourly limit on the **Extraction Grain** card (**Settings**, **Context & Memory** group), a long role-play will stop adding notes once the character reaches it. The limit is off by default (see [Memory Maintenance](memory-maintenance.md)).
- Memories from an autonomous room do not claim that you were present, because you were not (see [Autonomous Rooms](autonomous-rooms.md)).

## What counts as an agreement

Quilltap records an agreement only when the person who agreed actually said so. This protects you most when you play a character, because your line always comes first in a turn. Nothing you wrote can count as agreeing to a proposal another character made after your line.

For every character in the chat:

- **Only explicit assent counts.** Words such as "yes," "fine," or "deal" in the transcript. Silence, the scene ending, an apology, self-criticism, or "I need to sit with that" do not.
- **A proposal is recorded as a proposal**, credited to the person who made it: "Amy set a condition that...", not "Charlie agreed that...".
- **Stated limits are kept.** Custody "until breakfast" is remembered as lasting until breakfast, not forever.
- **A proposal that was the last word says so.** The memory ends with something like "Charlie had not yet responded." If you accept on your next turn, that turn's memories record the acceptance.

These are instructions given to the model that writes the notes, so an occasional mistake can still get through. Fix one as described under "Fixing a memory that is wrong".

Memories written before this rule existed are not changed. If some of them claim an agreement that never happened, you can delete the memory, or rebuild the chat's memories (see [Regenerate the Commonplace Book](memory-regenerate.md)).

## What counts as a repair

A memory that records every wrong and never the mending would make a character hold grudges long after the story has moved on. Quilltap treats a repair as worth keeping:

- **Forgiveness is recorded as a resolution** that names what it resolves, for example "Jackie forgave Charlie for acting without asking her; she said it was finished." A resolution is rated at least as important as the hurt it settles.
- **Forgiveness is never invented.** An apology alone is not forgiveness. It is recorded only on the forgiving person's own words or clear action, and it is not marked "for now" unless someone said so.
- **Kept promises count.** When characters watch someone keep a promise, turn out to be right, or show up when it counted, the note is kept at a modest weight (0.40 to 0.55), so the memory holds good moments beside the slips.
- **Old hurts recede once mended.** When Memory Maintenance combines a hurt with its repair into a digest (a summary note), the digest leads with the repair, and the older note is marked resolved. The old note is still remembered, but it is ranked well below the repair when a memory is chosen for the turn. See [Memory Maintenance](memory-maintenance.md).

## Fixing a memory that is wrong

Open **Characters**, pick the character, go to the **History** tab, and find the **Memories** card.

1. Search for the memory, or filter by source.
2. To change it, edit the memory. To remove it, delete it.
3. To make a settled fact stick, add a memory in your own words and tick **Keystone — always remembered**. A keystone is a memory that is always recalled in full and never removed by maintenance. For a grudge the story has settled, a keystone such as "I forgave him, and it is finished" is the most direct fix. See [Recall Relevance](memory-recall-relevance.md).

To re-form every automatic memory from a chat under the current rules, use **Re-extract Memories** in that chat's sidebar (see [Regenerate the Commonplace Book](memory-regenerate.md)).

## If something goes wrong

**The character does not seem to remember what I played.** Memories form after a turn is finished, in the background, so give it a moment. Check that the **Mem** chip in the toolbar has gone quiet and that a cheap LLM profile is set. Open the character's **History** tab and look in the **Memories** card for recent entries.

**The memories read as if a different person did it.** Memories about someone else are labeled "About" that person when they are shown to the model, so a character does not mistake another person's story for its own. If a memory is filed under the wrong person, edit it or delete it.

**Another character remembers my character agreeing to something I never said.** Delete that memory from the other character's **Memories** card. Newer memories follow the agreement rule above.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?group=context-memory")`

## Related Pages

- [Chat Sidebar](chat-participants.md) — how to impersonate a character
- [Recall Relevance](memory-recall-relevance.md) — how memories are chosen for each turn, and keystones
- [Memory Maintenance](memory-maintenance.md) — digests, the archive and the hourly limit
- [Regenerate the Commonplace Book](memory-regenerate.md) — re-form memories from a chat already played
- [The Command Line and the Commonplace Book](cli-memories.md) — survey and search the memories themselves
