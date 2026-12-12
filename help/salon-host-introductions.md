---
url: /salon/:id
---

# Characters Named but Not Present

> **[Open this page in Quilltap](/salon)**

In a long chat, people get mentioned who are not in the room: a rival, a relative, a character who stayed behind in an earlier scene. Quilltap keeps track of these named-but-absent characters in two ways. It marks their name for you in the transcript, so you can see who is being talked about. It also gives the character who is about to answer a short private note about who has been named, so the character does not lose track of "she" or "he".

This page covers both, plus the Host's notice when part of the cast is left behind after **Continue Elsewhere**, and how things from the Atlas (places, vehicles and other named objects) are treated.

## The name chip

When a character from your workspace is named in a chat but is not in it, their name is marked the first time it appears in the chat. The mark is a soft tint with a dotted line underneath.

Hover over the chip (or tab to it) to see the character's card:

- **Name**
- **Also known as** (their aliases)
- **Pronouns**
- **Identity** (what the world knows of them, or their description if they have no identity)

Click the chip to keep the card open, so you can scroll a long identity. Click elsewhere or press Escape to close it.

How the chips work:

- Only the first mention in the whole chat is marked. The name can appear fifty more times with no chip.
- If the first mention in a message is inside code, a link or emphasis, the chip goes on the next plain mention in that message.
- Names are matched as written, including capitals, so a character named Ember is not marked every time someone mentions embers in a fire.
- A name belongs to one character. See "When two characters share a name" below.
- Each chat marks its own first mentions. Nothing carries across chats.
- The chip disappears once the character is added to the chat.

### Concepts Named

If you lose track of the first mention, open the chat sidebar and look at the **Concepts Named** card. It lists everyone the chat has named who is not in it, in the order they were first named, each with a portrait, the name, and the word the chat used if it differs from the name. Click a row to jump to the line where they were first mentioned. The card appears only when there is something to list, and it also lists Atlas things (see below).

## When two characters share a name

Two characters can share part of a name, such as a character named Marie and another named Marie Red Cloud. An alias can also be the same as another character's name or alias. You do not have to rename anyone. Quilltap decides who each name in the chat means, using these rules in order:

1. **The longest name wins.** "Marie Red Cloud" is read as a whole and means Marie Red Cloud. It is not also a mention of Marie. "Marie" by itself means Marie. The same goes for aliases: if Marie Red Cloud has the alias "Grandma Marie", those two words together mean her.
2. **A name beats an alias.** If one character is named Doc and another has "Doc" as an alias, a plain "Doc" means the character named Doc.
3. **Someone in the room beats someone who is not.** If two characters both have the alias "Grandma" and only one of them is in the chat, "Grandma" means the one in the chat. If neither is in the chat and one of them is archived, it means the one that is not archived.
4. **Otherwise it is left undecided.** If the word could still mean either character, Quilltap does not pick one. The word gets no chip, and the character who is answering is told that it could be either person.

These rules apply to the name chips, the Concepts Named card, and the private note described next. They also apply when Quilltap decides whether a character was spoken to directly (see [Turn Skipping](turn-skipping.md)) and when it checks who a new memory is about.

If you want a short name to mean a character with a longer name, add the short name to that character as an alias. It will work as long as no other character has it as their name.

## What the characters are told

The chip is only for you. Characters never see it. Instead, on every turn, the Host (the staff member who posts system notices in a chat) adds a short private note near the end of the character's prompt. It has two parts.

### Who is being spoken of

The note lists the characters named in the last six lines of the chat, most recently named first, up to eight people. Each entry gives their pronouns, whether they are in the room, who last mentioned them, and the sentence in which it happened. The character who is answering is left out (that is "you"), and so is whoever wrote the latest line (that is "I"). For anyone who is not in the room, the note includes their card, the same one the chip shows you. If nobody has been named, there is no note.

Someone who was last named longer ago than the last six lines drops off the note until they are named again.

Two additions help when names are alike:

- If a name could mean either of two characters (see "When two characters share a name" above), the entry lists both and says the name alone does not settle it.
- If a listed name is close to the name of the character who is answering, of someone in the room, or of someone else on the list, a line under the list says which of them the name means. For example: "Marie and Marie Red Cloud are two different people. 'Marie' on its own means Marie, never Marie Red Cloud." A character with a similar name who has nothing to do with the scene is not mentioned.

### The line being answered

Your latest message is repeated at the very end of the prompt, after the scene and the memories, so that what the character reads last is what you actually said. If your message is longer than 1,500 characters, only its closing paragraphs are repeated.

Neither part costs an extra call to a model, and neither is kept in the chat history.

## When someone is left behind

When you use **Continue Elsewhere** (a button in the chat sidebar) to carry a conversation into a new chat, and someone from the old cast does not come along, the Host posts a notice at the end of the carried-over history, just before the new scene begins. It reads, in part: "one member of the previous company did not make the journey. This person remained behind in the earlier scene: not in this room, unable to hear what is said here, and unable to answer."

This notice stays in the chat, and the characters read it. The carried-over history keeps everything the travelling cast said to the person who stayed, but none of that person's replies. Without the notice, the cast might think a guest in the room had gone quiet.

## Things from the Atlas

Places, vehicles, houses and other things kept in [the Atlas](atlas.md) work in much the same way. The first mention of a thing gets its own chip, with a dashed line instead of a dotted one. Its card shows the thing's picture, other names, appearance, what is known about it, and the shelf it is kept on. Characters that can reach the thing are told about it by the Commonplace Book (a character's long-term memory), in the private note before their turn. Where a word could mean either a person or a thing, the person wins.

Atlas words are matched in any case, so "car" finds "the car" and "Car!", but never inside another word, so "cars" and "carpet" are skipped.

## A character in disguise

When a seated character wears a [disguise](disguises.md), presence follows appearances. The disguise's name and aliases count as someone in the room. The wearer's real name does not: if it is mentioned, its chip shows the wearer's real public card, as for any absent character. In the private note, a character who is not in on the disguise is told about the wearer as someone absent; a character who is in on it knows the wearer is present. The disguise itself never gets a chip, because it is in the room.

## What this does not do

- **It does not add the character to the chat.** To seat them, open the chat sidebar, go to the **Participants** section, and click **Add Character**. The chip goes away once they are seated.
- **It does not mark a character you play (some apps call this a persona).** In an ordinary chat, your character is the voice of your messages even if it has no seat, so it is never treated as absent. An autonomous room is different: nobody speaks as you there, so if the cast talks about your character, it is treated like any other absent character. See [Autonomous Rooms](autonomous-rooms.md).

## Older chats

Chats from before name chips existed may contain the Host's older "introduction" cards. They are kept in the record but are no longer shown in the chat, and the characters do not read them. The chip and the private note replace them.

## If something goes wrong

**A name has no chip.** The character may already be in the chat, or the name may differ in capitalization or spelling from the character's name and aliases. Add the spelling you use as an alias on the character's page. Also check that the name was not first mentioned inside code or a link.

**The chip is on an old message, not the one I'm looking at.** The chip is only on the first mention. Use the **Concepts Named** card to find it.

**A short name has no chip, but a longer one does.** The short name is part of a longer name that belongs to another character, so it was read as that character. Only the short name written by itself counts for the character who has it.

**A nickname has no chip and the character seems unsure who is meant.** Two characters have the same alias, and either both are in the chat or neither is. Remove the alias from one of them, or use a name only one of them has.

**A character answers as if it does not know who "she" is.** The person must have been named within the last six lines of the chat to appear in the private note. Name them again, or add an alias that matches how you refer to them.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Chat Sidebar](chat-participants.md) — the Participants and Concepts Named sections
- [The Atlas](atlas.md) — named things that are not characters
- [Autonomous Rooms](autonomous-rooms.md) — chats with no character you play
- [Chats Overview](chats.md) — basic chat features
- [Disguises](disguises.md) — a seated character appearing as someone else
- [Turn Skipping](turn-skipping.md) — when a character counts as spoken to directly
