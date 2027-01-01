---
url: /salon/:id
---

# Raising a Hand and Stopping a Reply

> **[Open this page in Quilltap](/salon)**

While a character is writing a reply, you can cut in. Quilltap gives you two buttons for this, next to **Send** in the message composer. **Raise your hand** politely asks the next character to give you the floor. **Stop** ends the current reply right away. Use them when a reply is going the wrong way, or when you want to speak before every character has had a turn.

Both buttons are greyed out unless someone is currently replying. You can type in the composer while a reply is coming in, so your next message is ready, but you cannot send it until the reply has finished or been stopped.

## The three buttons

| Button | Color | What it does |
|---|---|---|
| **Send** (paper airplane) | Your theme's own | Sends your message. Unavailable while a reply is in progress. |
| **Raise your hand** (a raised hand) | Amber | The polite interruption. The next character to speak is asked whether to give you the floor. |
| **Stop** (a stop sign) | Red | The firm interruption. The reply is cut off immediately and the floor is yours. |

If you press Enter to send while a reply is still coming in, Quilltap shows the message "One moment — the room is still speaking. Your remark waits in the composer." Your text stays in the composer and you can send it once the reply ends.

## Raising your hand

Use this in a chat with several characters when you want to jump in without cutting anyone off. Press **Raise your hand** while a character is replying. The button pulses while your hand is up.

The question is added to the next character's prompt, so no extra model call is made. The character who is speaking now finishes. The next character who would speak is then told you have your hand up and is asked to choose: yield the floor to you, or carry on. A status note appears just above the composer, next to any pending Informs:

| The note says | What it means |
|---|---|
| Hand raised — the next speaker will be asked to yield | Your hand is up. Nobody has been asked yet. The **×** lowers it. |
| *Name* is weighing your raised hand… | The next speaker has been asked and is deciding. |
| *Name* yields the floor — it is yours | They stepped aside. Send your message when you are ready. |
| *Name* carried on regardless; your hand is lowered | They kept the floor. Nobody else is asked, so raise your hand again if you still want in. |
| The room fell quiet before anyone was asked — the floor is yours | The speaker you interrupted was the last one in the round, so nobody was left to ask. |

The note stays until you press its **×** or send your next message.

### If a character yields

A system message from the Host announces that the character gave way, and it is your turn. A character may say a line first, such as "After you." That line is kept as its reply. A character who answers with only a gesture, such as a bow or a nod, and no spoken words also counts as yielding, and the gesture is kept as its reply. The chat is not paused. After you send your message the usual order of speakers continues.

### If a character carries on

Their reply goes ahead as if nothing happened, and your hand is lowered. You can raise it again.

### Lowering your hand

Press **Raise your hand** again, or press the **×** on the note, before anyone has been asked.

### When it is not available

**Raise your hand** is greyed out in a chat with only one character, because the floor comes back to you as soon as that character finishes. Its tooltip says so. It is also unavailable in autonomous rooms (rooms where characters talk to each other with no human), which have their own controls. See [Autonomous Rooms](autonomous-rooms.md).

## Stopping a reply

Press **Stop** to end a reply on the spot. Use it when a reply is wrong, too long, or going somewhere you do not want. Quilltap stops listening to the model right away rather than waiting for it to finish.

What happens next:

- **The words already on screen are kept** as the character's reply, even if it ends mid-sentence. Anything the model had not yet sent is lost.
- **If no words had arrived yet,** nothing is saved for that turn.
- **The character's reasoning is not kept.** Only the visible reply is saved.
- **Tools already used stay used.** If the character had already written to a file, changed an outfit or rolled dice, that happened and is recorded. No new tool call starts after you press **Stop**, even one the model had just asked for. If the character asked for several at once, the one under way finishes, and the others are marked "Not run: the operator stopped the turn."
- **Nothing tries to fix the turn.** There is no retry, no fallback model and no automatic second attempt. This holds even if Quilltap was already trying a fallback profile when you pressed **Stop**: no further profile is asked, and you see no error.
- **In a chat with several characters, the chat is paused.** This stops the other characters from picking up where the stopped one left off. A paused chat shows as **Manual** in the **Turn mode** control in the Chat Sidebar's **Participants** drawer. To continue, choose **Normal** there (or whichever mode you were using), or press **Resume** on the collapsed sidebar strip. You can also use **Nudge** to ask a single character to speak. In a chat with one character, nothing needs resuming.
- **A regeneration keeps nothing.** If you press **Stop** while a message is being regenerated, the new version is thrown away and the original stays. See [Message Actions](chat-message-actions.md).
- **You may still pay for the partial reply.** Providers count the words they had already generated, so a stopped reply is not free. See [Connection Profiles](connection-profiles.md).

## Common questions

**Both buttons are greyed out.** Nobody is replying. They only work while a reply is in progress.

**I pressed Stop and the other characters stopped too.** That is the pause. Choose **Normal** in the **Turn mode** control in the **Participants** drawer of the Chat Sidebar, or press **Resume** on the collapsed sidebar strip. See [Turn Manager](chat-turn-manager.md).

**The reply I stopped is cut off. Can I get a full one?** Use the message's regenerate action to generate a new version. See [Message Actions](chat-message-actions.md).

**A character never yields when I raise my hand.** That is their choice. The model decides whether to give way. If you want to speak right now, use **Stop** instead.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Turn Manager](chat-turn-manager.md) — Who speaks next, and why
- [Turn Skipping](turn-skipping.md) — When a character passes its turn
- [Multi-Character Chats](chat-multi-character.md) — How several characters share a scene
- [Chats](chats.md) — The Salon and its composer
- [Autonomous Rooms](autonomous-rooms.md) — Rooms where characters talk without you
