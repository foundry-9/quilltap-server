---
url: /salon
---

# Inform: Tell a Character Something Privately

> **[Open this page in Quilltap](/salon)**

**Inform** lets you give a character a piece of knowledge without anyone saying it aloud in the chat. Use it for things a character would notice or remember but that are not dialogue: that the clock has stopped, that they have seen this stranger before, or that they are frightened and have decided to guard the door.

An inform is private. The text goes to the character's model as a note, not as a message in the scene. Other characters do not see it, and the character does not "hear" anyone say it.

## Open the Inform panel

The **Inform the cast** button is a small **i** in the composer's left gutter, the column of small tool buttons beside the message box (the composer is the box you type in).

An [autonomous room](autonomous-rooms.md) has no composer. There, **Inform the cast** is a button in the panel that takes the composer's place, and it opens the same panel.

1. Click the **i** button. A floating panel titled **Inform the cast** opens.
2. Under **Who is told**, choose who gets the note.
3. Type the note under **What they are told**.
4. Click **Inform**, or **Cancel** to close the panel without sending.

The panel can be dragged by its title bar and resized from its corner. Quilltap remembers where you left it.

The **Inform** button stays greyed out until you have typed something. If no character in the chat is played by a model, the panel says there is nobody to take the note aside, and you cannot send anything.

## What the character receives

Each character you chose receives your words exactly as you wrote them. They are placed at the very end of the prompt (the full text Quilltap sends to the model), so it is the last thing the model reads before replying. Above your words, Quilltap adds one fixed sentence. It tells the character that what follows is now true in the story and in them, covering what has happened, what they know, how they feel or what they have resolved, and that it wins over an older memory, their records, or their usual temperament.

That sentence is there because a bare statement is easy for a model to argue with. A character who has just recalled forty memories to the contrary would otherwise trust the memories. Quilltap adds no instruction such as "do not mention this" and no commentary beyond that one sentence.

Three facts to remember:

- **It is never spoken.** It is not a message in the chat, and nobody can quote it.
- **It is word for word.** What you type is what arrives, so how you write it matters.
- **It is used once, by default.** After the character has actually replied, the note is gone from their next turn. An inform steers one moment. To make it last, see "Keep a note standing" below.

## How to write a good inform

The note is read inside the character's own prompt, so write it to the character in the second person:

> You see that Alice slipped the letter into her sleeve.

> You remember that Bob and Carol were at school together.

Avoid two styles:

- An instruction, such as "Tell Alice about the letter." The model follows it like an order and may announce it.
- A bare statement, such as "Alice slipped the letter into her sleeve." The model may treat it as narration and read it back to you.

If the news contradicts something the character firmly believes, say so outright. "You and Charlie found a way to make more Tessarium; the old 'last ingot' limit no longer holds" works better than "The hull will be re-plated in Tessarium."

An inform can carry a feeling or a decision, not only a fact. "You are badly frightened, and you will not let that man past the hall" is believed even by a character who is normally calm.

If you want something to be remembered after this chat, put it in the character's memories or personality instead. An inform lives in this chat only (a memory is a note in the Commonplace Book, a character's long-term memory).

## Choose who is told

The panel shows **Everyone** (the default) followed by one chip for each character in the chat that a model plays. Click a chip to choose just that character. Click **Everyone** to clear your choices.

- Characters you play yourself (some apps call these personas) are not offered. You already know what you know.
- Characters marked **(silent)** or **(absent)** are offered. They receive the note the next time they take a turn, however far off that is.
- A character you are impersonating is still model-controlled, so the note waits for their next real generated turn.
- If you tick every character one by one, Quilltap treats it as **Everyone**.

Everyone you choose receives exactly the same words. If a note is true from Alice's point of view but nonsense from Bob's, send two informs.

## Keep a note standing

Below the text box is a checkbox, **Keep it standing in this chat**. It is unticked each time the panel opens.

When you tick it, the note is not used up. Every character you chose receives it on every turn they take in this chat until you withdraw it. Taking a turn, passing, and regenerating one of their earlier messages all include it.

A standing note belongs to this chat only:

- It does not change the character's personality, system prompts or other settings.
- It does not follow the character into another chat.
- It does not carry over when you merge chats or continue a chat elsewhere.
- It does not become a memory.

If you want the same note in every chat a character appears in, add it to the character itself instead (see [Characters](characters.md)).

When a character has both standing and one-time notes waiting, the standing ones come first, and the notes are separated by a horizontal rule.

## The record in the chat

Every inform leaves a record in the chat, posted by the Host (the staff sender that announces events in the Salon). It contains exactly the words you wrote and carries a small label reading **out of character**.

- If you informed everyone, the record is public.
- If you informed only some characters, the record is a whisper to those characters, and the label names them, for example "to Alice, Bob".

The record is only for you. It is never sent to any model: not to the characters it names, not to the others, and not to the summary writer, the title writer or the Courier. It also never becomes a memory, because staff messages are skipped when memories are made.

## Take an inform back before it is used

While a note is waiting, a chip appears above the composer: **Informing Alice, Bob before their next turn**. Hover over it to see the first line of the note. Click its **x** to withdraw the whole note.

A standing note has its own chip: **Informing Alice, Bob on every turn in this chat**. It does not go away by itself. Its **x** is the only way to end a standing note, which then stops for every character it named from their next turn.

What happens to the record when you withdraw:

- If nobody has received the note yet, the record is removed too.
- If some characters already received it, the record stays, and the characters who have not yet received it are removed from the note.
- A standing note that has been delivered even once keeps its record.

If you imported a copy of the chat, the original and the copy each have their own note. Withdrawing it in one leaves the other as it is.

If you send two informs to the same character before they speak, they get both, in the order you wrote them, separated by a horizontal rule.

## Edge cases

- **A character passes.** If a character takes their turn but says nothing, the note stays waiting until they actually speak.
- **The model call fails.** If an error stops the reply from being saved, nothing counts as delivered, and the next attempt carries the same note.
- **Courier characters.** The note is in the bundle you copy, whether it is the short one or the full one. It is used up when you submit the pasted reply. If you cancel the turn, it stays waiting. See [The Courier](the-courier.md).
- **Regenerating a message.** A regenerated reply sees the same notes the original saw, so the two are judged on the same information. A new one-time inform sent afterward is not applied to it. Standing notes are applied.
- **Autonomous rooms.** These deliver informs the same way. The next turn in the room picks them up, and the chip clears when that turn's job finishes. See [Autonomous Rooms](autonomous-rooms.md).
- **Carina.** An inline `@Name:` question builds its own small request and does not include pending informs. See [Carina](carina.md).
- **Merging or continuing a chat.** Waiting informs stay behind. Send them again in the new chat if you still want them.

## Common questions

**The character announced my note out loud.** The note was probably written as an instruction or in the third person. Rewrite it in the second person, as something they know or notice.

**The character ignored the note.** Check that it describes something that is now true ("You are...", "You remember..."), and, if it contradicts a belief, say so outright. If the note is long, split it into two informs.

**The note did not arrive.** It is delivered on the character's next turn, not immediately. If the character is silent or absent, they may not take a turn for a while. A chip above the composer shows that it is still waiting.

**I cannot find the Inform button.** Look for the small **i** in the composer's left gutter. It is only in the Salon.

**Should I use Inform or an announcement?** An announcement is said, so everyone in the scene hears it (see [Insert Announcement](insert-announcement.md)). An inform is known privately. For a fact that is simply true for everyone at once, see [Deus Ex Machina](deus-ex-machina.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon")`

## Related Pages

- [Insert Announcement](insert-announcement.md) — Say something aloud in the scene
- [Deus Ex Machina](deus-ex-machina.md) — Make something true for everyone
- [Chat Settings](chat-settings.md) — The composer and its tools
- [Aurora's Core Whisper](core-whisper.md) — A different private note: a character's own core files, offered again
