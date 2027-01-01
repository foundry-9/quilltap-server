---
url: /salon/:id
---

# Turn Manager

> **[Open this page in Quilltap](/salon)**

In a chat with more than one character, something has to decide who speaks next. That is the turn manager. It makes sure each character gets a turn, lets some characters speak more often than others, and stops to hand the floor back to you. You can steer it with a few controls in the chat sidebar: **Nudge**, **Queue**, a **Turn mode** control, and a **Talkativeness** slider for each character.

This page explains how turns work, what each control does, and what to try when a chat does not behave the way you expect. It applies to chats with several characters. In a chat with one character there is nothing to choose.

## How turns work

A chat's turns run in **cycles**. A cycle is one pass in which every character present speaks once. When everyone has had a turn, the cycle ends and a new one begins.

At the start of each cycle, Quilltap draws the whole speaking order at once and then follows it. Characters with higher talkativeness are more likely to be drawn early, but every character who is present speaks once per cycle. The character who spoke last is not put first in the next cycle, so nobody speaks twice in a row, unless they are the only character present.

A turn counts even if the character used only tools and said nothing, for example when it searched its memories or made a picture and ran out of tool steps before writing a reply. The next turn goes to the next character in the order; the same character is not asked again.

This is what you see in the chat sidebar. The numbers on the character cards are the real order that will happen, not a guess. They are saved with the chat, so reloading the page or reopening the chat does not change them.

When you send a message, the characters answer one after another in the current cycle. The chain of replies runs until one of these happens:

- The next speaker is a character you control, so the floor is yours.
- The cycle is complete, and every character has answered. The sidebar then says "All characters have spoken - your turn."
- The chat is paused or set to **Manual**, or the mode is **Turns**.
- A safety limit is reached: 20 replies in a row, or five minutes.

If you are not playing a character in the chat, the floor comes back to you as soon as every character has answered (or passed) since your last message.

## Who can speak

A character's status decides how it takes part. Change it with the status menu on its card in the **Participants** section of the chat sidebar:

- **Active.** Takes turns normally.
- **Silent.** Still gets turns, but is told to observe without speaking aloud. It may describe inner thoughts and physical reactions, but no audible dialogue.
- **Absent.** Away from the scene. Its turns are skipped entirely, and it is not part of the cycle.

Archived characters are never chosen. Characters you control, or are speaking as, also have a place in the order. When the order reaches one, the chat waits for you (see "Characters you control" below).

## Talkativeness

Each character has a talkativeness value that sets how likely it is to be drawn early in the order. On each character's card in the sidebar, drag the **Talkativeness** slider. The range is 10% to 100%, and the default is 50%. Changes apply right away to that chat, and a character's own default is set on its character page.

- Lower values mean the character tends to speak later in each cycle.
- Higher values mean it tends to speak earlier.

The value is a weight in a random draw. A character at 80% is about four times as likely as one at 20% to be drawn for any given place in the order. A chat with only one character has no order at all, and that character simply answers each time.

It changes the order, not whether a character speaks. Every active character still speaks once per cycle. If you want a character to speak less often, use **Silent**, **Absent** or the **Turns** mode, or let it pass (see [Turn Skipping](turn-skipping.md)).

Changing a slider in the middle of a cycle does not reshuffle the current order. It takes effect when the next order is drawn. A character who joins mid-cycle goes to the end of the current order.

## Nudge, Queue and Dequeue

These three controls are on each character's card in the **Participants** section.

### Nudge

**Nudge** makes a character speak right now, out of order. Use it to get a reaction from a particular character at a particular moment.

- It works even if the character has already spoken this cycle.
- It goes ahead of the queue.
- It works only on LLM-controlled characters. For a character you control, use **Queue**.
- The Host posts a note in the chat saying it invited the character to take the floor, so the invitation is part of the transcript.
- In a paused or **Manual** chat, a nudge gives exactly one turn, and the chat then goes quiet again. If you resume the chat while that reply is still being written, the next character answers after it as usual.
- A character you nudge is never offered the option to pass its turn.

If you press **Nudge** while a reply is still arriving, a message says "One moment — the room is still speaking." Wait for the reply to finish and press it again. While a reply is being written, the button reads **Queue** for other characters.

### Queue

**Queue** adds a character to the end of a speaking list. Queued characters speak in the order queued, before the normal order resumes. A numbered badge shows the position in the queue, and the sidebar header shows how many are queued ("2 in queue").

The queue is saved with the chat, so it is still there after you reload the page. It stays until it is used or cleared. Queued characters are removed from the queue when they take their turn. **Next Round** and **Skip** call on the first queued character. If you skip the turn of a character you control that is in the queue itself, it leaves the queue. A character that is **Absent** is passed over.

### Dequeue

When a character is in the queue, its button reads **Dequeue**. Click it to remove the character from the queue. Others move up.

## Turn mode: Normal, Manual, Turns, Storyteller

The **Turn mode** control in the **Participants** section sets what happens when you send a message:

- **Normal.** Characters answer by the cycle order.
- **Manual.** Your messages are saved and nobody answers until you nudge a character. This is the pause.
- **Turns.** Each cycle runs once, then the room waits. A **Next Round** button appears to start another.
- **Storyteller.** Every message you send asks each character for a bid, and you choose who speaks. See [Storyteller Mode](storyteller-mode.md).

The same pause is available as a Pause/Resume button in the collapsed chat sidebar strip.

### What Manual does in detail

- The turn in progress finishes.
- Your messages are saved, and no character answers.
- **Nudge** or **Skip** grants one turn, and the chat then pauses again. Neither lifts the pause.
- **Queue** records a character's place for the next turn you call for.
- Choose **Normal**, **Turns** or **Storyteller** to leave Manual.

### When a turn fails

If a character's turn fails completely (its connection profile errors, and every fallback in its chain fails too), Quilltap pauses the chat instead of trying the same failing connection again and again. A notice names the character and gives the reason the provider sent, such as a usage limit that has been reached. Fix the connection profile (or pick another on the character's card), then choose **Normal** to continue, or nudge someone for a single turn.

## Characters you control

If you speak as a character (your own or one you took over), that character holds a place in the order like any other. When the order reaches it, the chat waits for you, and a banner above the composer says so ("*Name*'s turn — type as them, or skip to let someone else respond."). Between turns it reads "Speaking as *Name* — type, or skip to let someone else take the floor."

- Type your reply and send it as normal.
- Or click **Skip** to count that character's turn as taken, with no message, and let the next character respond. See [Turn Skipping](turn-skipping.md).
- If you control two characters, a message from one of them gives the floor straight to the other, without calling a model. The banner names whose turn it is.
- If you control every character in the chat, no model is called at all. Each message you send is saved, and the floor stays with you. Stop speaking as one of the characters, or add another, when you want replies again.
- When the order reaches a character you control, the composer switches the "speaking as" voice to that character for you. A voice you pick by hand stays for that turn.
- A paused chat grants a **Skip** one turn and then stays paused, unless you resume it while that turn is being written.
- Taking over a character gives it the floor at once.

## Chats with only AI characters

A new chat always has a character you play, but an older chat may have none (see the **Chats where you play nobody** section of [Chats](chats.md)). When no character is controlled by you and you have not posted yet, the characters talk to each other. To keep this from running up costs, Quilltap pauses the chat after 3 turns, then 6, 12, 24, 48 and so on, doubling each time. A dialog titled "All Characters Controlled by AI" appears with these choices:

- **Continue (N more turns).** Carries on until the next pause.
- **Stop.** Leaves the chat paused.
- **Play as** a character. You take over that character, and the pauses stop.

For a chat that runs on its own without you, use an autonomous room (see [Autonomous Rooms](autonomous-rooms.md)).

## Turn indicators

Each character's card shows a position badge:

- **Green, pulsing.** Generating a reply now.
- **Green.** Next to speak.
- **Blue.** Queued.
- **Neutral.** Still to speak this cycle, in the order it will happen.
- **Amber.** A character you control, whose turn it is.
- **Dimmed.** Already spoken this cycle.

Silent characters have a "Silent" overlay and muted styling, and their messages have a dotted border. Absent characters have a dimmed picture and no badge. The sidebar sorts characters by turn position.

The sidebar header says what is happening: "Your turn to speak", "All characters have spoken - your turn", "Generating response...", "Waiting for next turn...", or "No characters available".

## Stopping and interrupting

While a character is writing, two buttons appear beside **Send**: a raised hand, which asks the next speaker to yield the floor to you, and a red **Stop** button, which cuts the current reply off, keeps what has appeared so far, and pauses the chat. See [Interrupting](interrupting.md).

## If something goes wrong

**A character never speaks.** Check its status (**Absent** skips it), that it is not archived, and that its connection profile works. Remember that each character speaks once per cycle. Use **Nudge** to make it speak now.

**The same character always speaks first.** It probably has a much higher talkativeness than the others. Lower its slider or raise the others'. Over a few cycles the order varies, but a high-talkativeness character usually comes early.

**Nobody answers my message.** The chat may be on **Manual** or paused after a failed turn. Check the **Turn mode** control. If the chat is in **Turns** mode, click **Next Round** after the round ends. In **Storyteller**, look for the bidding board above the composer.

**A queued character does not speak.** It may be absent or have a broken connection profile. Remove it with **Dequeue** and queue it again, or refresh the page.

**The sidebar shows the wrong turn.** Refresh the page. If it still seems stuck after a reply failed, send a new message or nudge a character.

**An AI-only chat stopped.** That is the automatic pause. Click **Continue** in the dialog, or take over a character.

**It costs too much.** Every reply is a call to your AI provider. Use fewer active characters, set some to **Silent** or **Absent**, use **Turns** or **Manual** mode, or lower the agent mode turn limit (see [Agent Mode](agent-mode.md)).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Chats Overview](chats.md) — basic chat features
- [Multi-Character Chats](chat-multi-character.md) — setting up group conversations
- [Turn Skipping](turn-skipping.md) — letting a character pass a turn
- [Storyteller Mode](storyteller-mode.md) — choosing who answers each message
- [Interrupting](interrupting.md) — the raised hand and Stop buttons
- [Chat Sidebar](chat-participants.md) — managing participants and per-chat settings
- [Message Actions](chat-message-actions.md) — editing and managing messages
