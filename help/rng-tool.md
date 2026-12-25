---
url: /salon/:id
---

# Random Number Generator (RNG) Tool

> **[Open this page in Quilltap](/salon)**

The random number generator, or RNG, rolls dice, flips coins and picks a random person from the chat ("spin the bottle"). Use it for tabletop-style checks, to settle a decision by chance, or to choose who speaks or acts next. The results are saved in the chat as tool messages, so every character can see them.

You can trigger it four ways: by writing dice notation or a phrase in a message (automatic detection), with the dice button in the composer (the message box), with slash commands, or by asking a character to roll. Each is described below.

## What it can roll

- **Dice**: a die with 2 to 1,000 sides, rolled 1 to 100 times, with an optional flat modifier from -1,000 to +1,000 added to the total.
- **Coin flips**: heads or tails, 1 to 100 flips at a time.
- **Spin the bottle**: picks a random active character in the chat, 1 to 100 times. This includes a character you play (some apps call this a persona), since you are a participant too. If only one character is in the chat, that character is picked every time. If nobody is active, the result is an error. A character wearing a [disguise](disguises.md) is named by the disguise.

The numbers come from the operating system's secure random generator, so rolls are fair and cannot be predicted.

## Automatic detection

By default, Quilltap looks for dice and coin patterns in your messages and in characters' replies, and rolls them for you. You do not have to do anything special.

- "I roll 2d6 for damage" rolls 2d6.
- "Let's flip a coin" flips a coin.
- "Spin the bottle to see who goes next" spins the bottle.
- A character who writes "I roll a d20 to see if I succeed" gets a real d20 roll.

What it recognizes:

- **Dice notation**: `d6`, `2d20`, `3d10`, and with a modifier written without spaces, `3d6+2` or `2d10-1`. Counts 1 to 100 and sides 2 to 1,000. Notation outside those limits (such as `d1` or `500d6`) is ignored. `2d6 - 1` with spaces rolls 2d6 and ignores the "- 1".
- **Coin flips**: the word "flip", then up to three characters, then "coin" ("flip a coin", "flip the coin").
- **Spin the bottle**: "spin", then up to 50 characters, then "bottle" ("spin the bottle", "spin a bottle").

Where the results appear:

- For your messages, the result rows are saved just before your message, so characters see the roll before they read your words. In the chat, the roll appears as its own row with your avatar, directly above your message.
- For a character's reply, each result is placed right after the notation that caused it.
- Regenerating (swiping to another version of) a reply does not roll again for that reply.

To turn this off, open **Settings**, choose the **Games & Tools** group, find the **Automation** card, and untick **Auto-Detect RNG Calls**. Do this if you want to write about dice without rolling them, or you prefer to roll only when you press a button. The same card holds the settings for custom tools that listen for trigger phrases (see [Custom Tools](custom-tools.md)).

## The dice button

In the composer, in the slim column of icons beside the text field, click the dice button (its tooltip says "Random number generator").

1. Choose **Roll d6** or **Roll d20**. Use the small up and down arrows next to each to roll several dice at once (1 to 100, so "Roll 3d6").
2. Or choose **Flip Coin** or **Spin the Bottle**.
3. Or open **Custom Roll**, enter the number of sides (2 to 1,000) and rolls (1 to 100), and roll.

The result does not go into the chat right away. It appears as a small chip in the composer, and it is posted along with your next message. Click the chip's close button to remove it before you send. If you enter a value outside the limits, the menu shows an error.

## Slash commands

At the start of a word in the composer, type one of these and press Enter:

- `/d6`, `/d20`, `/coin` and `/bottle` roll immediately and add the same pending result the dice button makes.
- `/roll` opens [Run Tool](run-tool.md) on the random-number tool, where you can set the number of sides and dice.

See [Composer Settings](chat-settings-composer.md) for the full slash-command menu.

## Asking a character to roll

A character with the random-number tool can roll when you ask: "Roll a d20 for me", "Flip a coin", "Spin the bottle to see who goes next", "Roll 4d6 for stats". The character uses the `rng` tool with three inputs: `type` (a number of sides, `flip_coin` or `spin_the_bottle`), `rolls` (how many, default 1) and `modifier` (a flat amount added to a dice total, default 0). The tool is on by default. You can switch it off for a chat in **Tools…**; see [Configuring Chat Tools](tools-settings.md).

## What the results look like

- One die: "Rolled a d20: **17**"
- Several dice: "Rolled 3d6: [4, 2, 6] = **12** total"
- With a modifier: "Rolled a d20+3: 14 + 3 = **17**"
- One coin: "Coin flip result: **heads**"
- Several coins: "Flipped 3 coins: [heads, tails, heads] (2 heads, 1 tails)"
- One spin: "The bottle points to: **Alice**"
- Several spins: "Spun the bottle 3 times: [Alice, Bob, Alice]"

Results stay in the chat history, appear in chat exports, and are visible to all characters in a multi-character chat.

## If something goes wrong

**I mentioned a die in passing and it rolled.** Detection reads all text, including quotes and descriptions. Turn off **Auto-Detect RNG Calls** in the **Automation** card if this happens often.

**My message did not roll anything.** Check that **Auto-Detect RNG Calls** is on. Dice need `d` followed by a number with no spaces. Numbers outside 2 to 1,000 sides or 1 to 100 dice are ignored.

**A character said it rolled but there is no roll.** A character who only describes a roll in words has not rolled anything unless the text matches the patterns above, or the character calls the tool. Ask for the roll again, or use the dice button yourself.

**The dice button is greyed out.** It is disabled while a roll is in progress or while the composer is disabled. Wait a moment and try again.

**Spin the bottle says no active participants.** The chat has no active characters. Add or re-activate someone in the chat's participants.

**I want a roll the characters cannot see.** Use [Run Tool](run-tool.md) with **Private (whisper)** ticked.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Tools](tools.md) — overview of all Quilltap tools
- [Using Tools in Chat](tools-usage.md) — how tools work during conversations
- [Run Tool](run-tool.md) — run the RNG tool yourself, including private rolls
- [Custom Tools](custom-tools.md) — your own dice tables with outcomes and consequences
- [Chat Participants](chat-participants.md) — managing characters in a chat
