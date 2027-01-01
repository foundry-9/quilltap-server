---
url: /salon/:id
---

# Storyteller Mode

> **[Open this page in Quilltap](/salon)**

Storyteller mode is for chats with several characters where you want to decide who speaks. Each time you post, Quilltap privately asks every character whether it wants to answer and what it would do. You read their plans, tick the ones you want, and only those characters speak. Nothing happens in the story that you have not seen proposed first.

It suits game-master style play: you describe a moment, the characters offer their reactions, and you pick which ones play out.

Bids cost money: each character that is asked makes a model call before anyone speaks, and then each chosen character makes another. Turn on **Invite by talkativeness** or use fewer characters to keep this down.

## Choose the turn mode

The chat sidebar's **Participants** section has a four-way **Turn mode** control. It decides what happens when you post a message.

| Mode | What happens when you post |
|---|---|
| **Normal** | The characters answer in their usual rotation, one after another. |
| **Manual** | Your post is saved and nobody answers until you nudge a character. |
| **Turns** | Every character present takes one turn (or passes), then the room waits for you. |
| **Storyteller** | Your post opens a round: every character bids, and you choose who speaks. |

In **Turns** mode, a **Next Round** button appears under the control. It starts another full round without you posting.

**Manual** is a pause, and it is separate from the mode. If you switch a Storyteller chat to **Manual**, your posts are saved without opening rounds, and the chat remembers it is a Storyteller chat. Click **Storyteller** again to resume. The same happens if Quilltap pauses the chat for you (for example after a failed turn, or when you press the red Stop button): the mode is kept, and unpausing returns you to it.

### Invite by talkativeness

In Storyteller mode, an **Invite by talkativeness** checkbox appears below the control. Characters you play yourself (some apps call these personas), or have taken over, are never asked for a bid.

- **Off (default).** Every other character that is present is asked in every round.
- **On.** Each character is asked with a probability that rises with its talkativeness (the slider on its card in the sidebar). A character at the top of the scale is always asked. A character at the bottom of the scale (10%) is asked about one round in three.

A character that is left out shows on the board as kept quiet, with an **Ask anyway** button.

## A round, step by step

1. **You post.** The message is saved as in any chat.
2. **The characters bid.** A board titled "The company bids" opens above the composer, with one card per character. Each card shows "Considering…" until the character's bid arrives, then shows its plan in its own words and the tier of the action (see below). Quilltap waits up to 45 seconds for bids. Any bid that arrives later still appears on its card.
3. **You choose.** Tick the checkbox on the cards you want. **Select all** ticks every bid except a Destroy bid. Then click one of:
   - **Run in order.** The chosen characters speak one after another. Each hears what the earlier speakers said.
   - **All at once.** The chosen characters speak at the same time. Each sees the scene as it was when you posted, and nobody replies to anyone else in that round. Characters whose bids are Act or Destroy then go one at a time after the others. This button needs at least two chosen cards.
   - **Let it lie.** Nobody answers, and the floor stays with you.
4. **The floor returns to you.** Storyteller mode never goes past the round. The board shrinks to one line saying who spoke ("Last round: …"), and stays that way until your next post.

If you post again while a round is still open, the open round closes without being run and a new one opens.

### Setting the speaking order

By default, chosen characters speak in the room's normal rotation. To set the order yourself, drag the cards into place (on a touch screen, press and hold first). With the keyboard, move to the dotted handle on a card, press Space to pick the card up, use the arrow keys to move it, and press Space again to put it down (Escape puts it back). After you drag, each chosen card shows a number for when that character speaks, and the board says "Chosen bids run in the order shown." Click **Reset order** to put the cards back and return the decision to the rotation.

### Characters that pass

A character may answer a bid request by passing. Its card shows "Passes" with its plan or reason, and it has no checkbox, so it cannot be chosen. A card can also read "No bid" followed by a reason if the character's model call failed. A "No bid" card and a kept-quiet card each have an **Ask anyway** button, which asks that character again.

## Bid tiers

Each bid claims a tier, which limits what the character can do if you choose it.

| Tier | The character may | Badge color |
|---|---|---|
| **Simple** | Speak or act in character. No tools at all. | Plain |
| **Lookup** | Look things up first (documents, the chat history, search, custom tools that only read), then speak. | Blue |
| **Act** | Change things: write a document, change clothes, move an object, send a letter, run a custom tool with effects. | Amber |
| **Destroy** | Delete something, which cannot be undone. | Red, with a warning |

Quilltap checks the character's claim against the tools it names. If a character claims Lookup but names a tool that writes, the card is raised to Act and says "Asked for Lookup, named an Act tool." A character you choose may use any tool at or below its tier, not only the ones it named. Using a tool above its tier is refused, and the character is told why and carries on.

Two tools delete in only one of their uses: State Manager when it deletes a saved value, and the curl tool when it sends a DELETE request. Naming one of them does not make a bid a Destroy bid. A character under an Act bid can read and set state and send other requests, and the deleting use is refused unless the bid was Destroy.

A Destroy bid must be chosen on its own. **Select all** never includes it, and ticking one clears your other ticks. The card warns: "This bid means to delete something, and cannot be undone. It goes ahead alone."

## What a chosen character is told

A chosen character is privately reminded of the plan it made, what others said since, and which tools its tier allows. It is told not to announce the plan and that it can change it. It can also pass with "nothing to add" if the moment has passed. You choose the speaker, but the character can still decline.

## What is saved and what is not

- **Bids are not part of the chat.** They do not enter the transcript, any character's context or the Commonplace Book (a character's long-term memory). The board holds them only while the round is open. Every bid call is recorded in the LLM inspector (see [System LLM Logs](system-llm-logs.md)) under the **Storyteller Rounds** filter, along with each round's speaking turns.
- **A reply remembers its bid.** If you regenerate (swipe) a reply, it is generated again under the same plan and tier.
- Memories, the running summary and the title are updated once per round, after the last speaker, also when that speaker passed or its reply failed.

## Things that skip the board

- **A whisper** to one character gets that character's single reply, as in every mode.
- **`@Name:` or `@Name?` queries** are answered directly, with no round. See [Carina](carina.md).
- **Nudge** summons one character for one turn with no tier. It is your direct request, as in a paused chat.

## Silent characters

A character whose status is **Silent** is still asked to bid. It is told it may only act or emote, not speak aloud. Its bid tier works the same way.

## If something goes wrong

**No board appears after I post.** Check the **Turn mode** control. Manual saves your post without a round. Storyteller also needs LLM-controlled characters present who are not absent.

**A card says "No bid".** That character's model call failed. Click **Ask anyway** to try again, or check its connection profile.

**A character is missing from the board.** **Invite by talkativeness** may have left it out. Click **Ask anyway** on its kept-quiet card, or turn the checkbox off.

**Run in order is greyed out.** You have not ticked any card yet, or a round is still running. Only cards that show a bid have a checkbox.

**All at once is greyed out.** It needs at least two chosen cards.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Multi-Character Chats](chat-multi-character.md) — rotation, pausing and nudging
- [Chat Turn Manager](chat-turn-manager.md) — how the next speaker is chosen in the other modes
- [Chat Sidebar](chat-participants.md) — talkativeness and the turn mode control
- [Pascal's Workbench](pascals-workbench.md) — how a custom tool's read or write effect is decided
- [Custom Tools](custom-tools.md) — trigger phrases in storyteller turns
- [Turn Skipping](turn-skipping.md) — how a character passes
