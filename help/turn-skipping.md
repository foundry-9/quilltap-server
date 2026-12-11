---
url: /salon/:id
---

# Turn Skipping

> **[Open this page in Quilltap](/salon)**

In a chat with several characters, not every character has something to say on every turn. Turn skipping lets a character pass its turn when it has nothing worth adding. The Host (the staff member who posts system notices in a chat) records the pass in the transcript, and the conversation moves on to the next speaker. This saves you from reading filler, and saves the cost of replies that only repeat what was already said.

Turn skipping is on by default. It works in group scenes only. You also have a **Skip** button for passing your own turn when you are speaking as a character.

## When turn skipping applies

Passing is offered only in a group scene: a chat with more than two characters present, or with at least two LLM-controlled characters. In a one-on-one chat between you and a single character, nobody else could take the floor, so no pass is offered.

Even in a group, a character is not offered the pass:

- On the very first character turn of a chat, which includes a greeting.
- When you nudged that character or took it from the queue. A character you summon always speaks (see [Chat Turn Manager](chat-turn-manager.md)).
- When it has already passed since the last real remark.
- When every other character present has already passed since the last real remark (see "The stall guard" below).
- When turn skipping is turned off for the chat.

## How a pass works

On each eligible turn, Quilltap adds a private note to the character's instructions. The note says that if the character truly has nothing to add, it can reply with the single line `[NOTHING TO ADD]` and nothing else. The note also asks the character to say something if it has anything worth saying, and not to use the pass to be coy.

If the character replies with just that line, no message bubble appears for it. Instead the Host posts a short note in the transcript, such as "the Host inclines his head as Marion waves the turn graciously by," marked as a turn pass. The floor then goes to the next character.

The note also tells the character that a reply that only restates or agrees with what has already been said counts as having nothing to add, and that it should pass instead.

### A remark followed by "nothing to add"

Sometimes a character writes a real remark and then adds the pass line at the end. That is not a pass. Quilltap keeps the remark and removes the stray last line, so the transcript and the character's memories hold only what it actually said.

### When a character is addressed directly

If someone spoke to a character directly since it last spoke, its private note adds a caution to answer instead of passing. "Directly" means the character's name or alias used as address ("Marion, what do you think?", "Marion?"), or a whisper sent to it. Quilltap looks at the last 10 visible turns for this. Merely being mentioned in passing ("Marion's point was good") does not count.

When two characters in the chat have names that overlap, the name counts for the one it belongs to. "Marion Hale, what do you think?" addresses Marion Hale and not a character named Marion. If one character is named Doc and another only has "Doc" as an alias, "Doc?" addresses the character named Doc. If two characters share the same alias, it addresses both. [Characters Named but Not Present](salon-host-introductions.md) lists the full rules under "When two characters share a name".

### The stall guard

If every other active character has already passed since the last real remark, the next character is not offered the pass. It has to say something. This stops a room from going silent because everyone passed.

## The Skip button

When the composer will send your words as a character you play (some apps call this a persona), or as one you have taken over by impersonating, a banner appears above it with a **Skip** button. It shows whenever you could speak, not only when it is your turn. The banner reads one of these:

- "*Name*'s turn — type as them, or skip to let someone else respond." (It is that character's turn.)
- "Speaking as *Name* — type, or skip to let someone else take the floor." (Between turns.)
- "*Name*'s turn — switch the speaker to them to type, or skip to let someone else respond." (It is the turn of another character you control, and the composer is set to a different one.)

Pressing **Skip** records your pass as a Host note and moves the floor to the next character. It works the same as a character's pass. If the chat is paused (Manual), a skip grants exactly one turn to the next character and the room then goes quiet again. It does not lift the pause.

The **Skip** button also appears on your character's card in the **Participants** section of the chat sidebar.

In a chat that is not a group scene (see above), **Skip** still moves the floor but no Host note is posted. When every other character has already passed, the stall guard applies to you too. The **Skip** button disappears, a skip sent any other way is refused, and the banner reads "Everyone else has passed — it falls to *Name* to say something."

## Turn skipping on or off

To change it for one chat:

1. Open the chat sidebar and find the **Visibility** section.
2. Switch **Turn Skipping** on or off.

The switch appears only in chats with several characters. When it is off, no character is offered the pass, your **Skip** button always works, and the stall guard never blocks you. The setting travels with the chat in a `.qtap` export and is restored on import.

## Autonomous rooms

Passes work in autonomous rooms too. A pass still uses up one turn of the run's turn limit, and the stall guard keeps a room of quiet characters from looping forever. See [Autonomous Rooms](autonomous-rooms.md).

## Common questions

**A character passed every time and never talks.** Passing is a choice made by the model, and some models pass more than others. Nudge the character to make it speak (a nudge always gets a reply), or turn **Turn Skipping** off for the chat so that everyone must speak.

**A character with something to say passed anyway.** The model judged that its reply would repeat the others. If you want a reply, nudge it or address it by name.

**I don't see a Skip button.** It shows only when you control a character in the chat, and not when everyone else has passed. In a chat where all characters are LLM-controlled, there is nothing for you to skip.

**There is no Turn Skipping switch.** It shows only in chats with more than one character.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Chat Turn Manager](chat-turn-manager.md) — who speaks next, and why
- [Multi-Character Chats](chat-multi-character.md) — how several characters share a scene
- [Autonomous Rooms](autonomous-rooms.md) — chats that run without you
- [Chat Sidebar](chat-participants.md) — the Visibility section and its switches
