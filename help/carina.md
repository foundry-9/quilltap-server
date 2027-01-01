---
url: /salon
---

# Carina: Quick Questions to a Reference Character

> **[Open this page in Quilltap](/salon)**

Carina lets you ask one character a quick, standalone question from inside any chat, without that character joining the conversation. You type the question on its own line, starting with `@` and the character's name. The character answers from its own personality, its own memories and the tools available in the chat. The answer appears in the chat as a compact reference card with the character's name on it. Use it for a fact, a lookup or a second opinion, such as "What were the main clauses of the Treaty of Westphalia?", when you do not want to interrupt the scene.

Carina is not a character you talk to. It is the name of the feature, which routes your question to the character you pick. That character is called the answerer.

## Asking a question with @Name

Put the question on its own line in a Salon (chat) message, starting at the beginning of the line.

1. Type `@` and the first letters of a character's name. A list of names appears. Press **Enter** or **Tab** to complete the name.
2. Type a colon (`:`) for a public answer, or a question mark (`?`) for a private one.
3. Type your question and send the message.

Public answers (`@Name:`) appear in the chat for everyone to see:

```
@Archivist: What were the main clauses of the Treaty of Westphalia?
```

Private answers (`@Name?`) are whispered to you alone, also when you play no character in the chat. Other characters in the chat do not see them:

```
@Archivist? What were the main clauses of the Treaty of Westphalia?
```

The answer card appears as soon as the answer is ready. You do not have to wait for the other characters in the chat to finish speaking.

### Watching the answerer work

An answer can take a while, especially when the answerer uses tools (things a model can call, such as a search of your document stores). While the answerer works, a progress panel appears just above the composer (the box where you type). It shows:

- who is working, for example "Archivist is looking into the matter…";
- one line for each tool the answerer uses, such as a search or a document it reads. A line shows a moving quill while the tool runs, a check mark when it finishes, and an ✕ if it failed;
- a **Thinking** block with the model's reasoning as it is written, if the answerer's model reasons before it answers. See [Thinking Display](thinking-display.md).

The panel closes when the answer card appears or the question fails. It is for you only: nothing in it is saved, no character sees it, and it is never sent to a model.

The same panel appears when a character asks with the `ask_carina` tool, and when `@Brahma` answers. If you run `ask_carina` yourself from the **Run Tool** dialog, the panel is also shown inside the dialog.

### Longer questions

If your question is more than a few words, you can put it in quotation marks. Straight and curly quotation marks both work, and matching pairs are recognized:

```
@Archivist: "What were the main clauses of the Treaty of Westphalia? And who signed it?"
@Archivist? 'What is the melting point of pure iron, and how does carbon content change it?'
```

The text between the opening and closing marks is the question. The whole question must be on one line, even in quotes.

### Rules to know

- The `@` must be the first character on its line, and the name must be followed directly by `:` or `?`.
- Only one query fires per message. If you write several `@Name` lines, only the first with a real question is used, and the rest stay as ordinary text.
- A line with a name but no question, such as `@Archivist:` alone, is ignored.
- Names can contain letters, numbers, underscores and spaces in the middle.

## What the answerer knows

The answerer builds its reply from:

- Its own personality, identity, description and manifesto, as set in Aurora (the characters screen).
- A short card about who is asking: name, title, pronouns, aliases and public identity. It does not receive the asker's private personality.
- Its own memories (from its Commonplace Book, a character's long-term memory) that relate to your question.
- Its default scenario, if one is set.
- Earlier Carina questions in this chat that were put to the same character, so a follow-up like "And what about the second treaty?" makes sense.
- The tools enabled in this chat, except `ask_carina` itself. The answerer may use up to five rounds of tool calls.

It does not receive the chat history, project context or other characters' messages. This is intentional: a Carina answer is a reference answer, not a contribution to the scene.

### Which model answers

The answerer uses its own default connection profile if it has one. Otherwise it uses your default profile. If you have no default, Quilltap uses the first profile whose provider supports web search. If none of these exist, you get an error (see "If something goes wrong").

A Carina answer uses that profile's settings, with one change: its length is capped at 8,192 tokens (a token is roughly three-quarters of a word), even if the profile allows more. A profile set lower keeps its own limit. The profile itself is not changed. Reasoning counts against this limit on some models, so a model that thinks for a long time may leave less room for the answer.

## When the answerer does not know

A roleplay character is expected to know its own business. It looks first: if its memories or a tool have the answer, you get that answer as it stands. If both are silent and nothing established says otherwise, it supplies the detail a person in its position would have (a date, a name, a figure) rather than saying "I don't know". Because it cannot see the chat, it makes no claims about what anyone in the chat has said or done. What it makes up is remembered afterward, so the same question gets the same answer next time. If an invented answer ever conflicts with your story, tell the story the true way and the character will go along with it.

A character whose kind is **Assistant** does not do this. Asked for something it does not have, it says so.

## What the answerer remembers

After it answers, the answerer forms memories of the exchange (what it was asked and what it replied), just as it would for a normal turn. This applies to private questions too. Over time, a character that is asked often builds up a sense of what it is usually asked. The asker, whether you or a character using `ask_carina`, forms no memory from the exchange.

Within the same chat, the answerer also reads its earlier questions and answers when you ask it something new. When there are too many for its model's context window (the amount of text the model can read at once), the oldest are left out. The answers posted in the chat stay there.

## The ask_carina tool

Characters with tools enabled can ask a Carina question themselves with the `ask_carina` tool, instead of writing `@Name` markup. The tool takes three inputs: `character` (the name), `question`, and `whisper` (true for a private answer, false for a public one; the default is public). The answer is posted into the chat. The asking character also gets it back as a tool result and can use it in its reply. This is mostly useful in autonomous rooms (chats where characters talk among themselves) or multi-character chats, where a character can look something up without interrupting the scene.

## Making a character an answerer

A character can be asked with `@Name` when it is marked as an answerer.

1. Open **Characters** and select the character.
2. Go to the **Abilities** section.
3. In the **Tools & talents** card, turn on **Can answer @-queries (Carina)**.

The change saves immediately, and a **Carina** badge appears in the character's header. There is also a quicker way: every character card on the Characters screen has a small console-shaped toggle (**Enable Carina answers (@-queries)**). Click it to turn the setting on or off for that character.

An answerer does not need to be a participant in the chat. It can be asked from any chat.

## Who can ask whom

A Carina line opens when either side is an answerer.

- If the one being asked is an answerer, anyone can ask them.
- If the one asking is an answerer (a character with the setting turned on), they can ask any character, even one that is not an answerer.
- If neither is an answerer, the line stays closed and your `@Name` line is treated as ordinary text, or the tool returns an error.
- **You** are an exception. When you type `@Name` yourself, the line always opens, to any character, whether or not a character you play (some apps call this a persona) or the character you address has the setting on.

If two characters share a name, an answerer is preferred. Otherwise the oldest matching character is used.

## Asking Brahma

`@Brahma` is a special answerer that is not a character. It is the Brahma Console, Quilltap's plain model chat that can read your databases and document stores. You can use `@Brahma:` or `@Brahma?` just like a character's name, and `@Brahma` appears in the name list when you type `@` at the start of a line.

```
@Brahma: How many chats reference the character "Aria"?
@Brahma? "List every document store linked to this project."
```

- **It keeps no memories.** Nothing you ask it is saved, and earlier questions do not affect later ones. Each question stands alone. It is told which conversation it was called from (but not what was said), so it can look up that conversation's current state, such as who is present and what each is carrying and wearing.
- **It is not on any roster.** It is not in Aurora and not in a participant list.
- **It has the Console's full powers**, including read-only database queries and access to your document stores.
- **Its model is your choice.** In Settings, under **Games & Tools**, open the **Brahma Console** card and set **Engine for @Brahma in the Salon**. A project can override this with the **Inline Brahma Engine** setting on its **Model Behavior** card.
- **Not everyone can ask it.** The line opens for you, for a character you play, and for characters with **system transparency**. For anyone else, it behaves as if no such answerer exists.
- **Limited turns.** In a turn restricted to looking things up (a Storyteller turn, or a capped turn in an autonomous room), asking Brahma is refused. Other answerers work under the same limit as the turn that asked.
- **Stop ends the question.** If you press **Stop** while Brahma is working, no answer is posted and no message appears.
- **Your character wins.** If you have a character named "Brahma", `@Brahma` goes to your character.

See [Brahma Console](brahma-console.md) for more.

## If something goes wrong

When a Carina question fails, a system message from Prospero (the part of Quilltap that runs tools and turns) appears in the chat. A public question gets a public message. A private question gets a private one, which only the asker and you can see.

**"Prospero regrets to inform you that no answerer by that name is currently on duty."** There is no character by that name, or the line is closed because neither you nor the character is an answerer, or (for `@Brahma`) the asker is not allowed. Check the spelling, then turn on **Can answer @-queries (Carina)** for the character. (If a character called the `ask_carina` tool, it sees the plainer text "No answerer by that name is on duty.")

**"Prospero notes that (name) lacks a connection to any LLM provider."** Neither the character nor you have a usable connection profile. Set a default profile in Settings (see [Connection Profiles](connection-profiles.md)).

**"Prospero reports that (name) was unable to respond."** The model call failed or returned nothing. The reason is shown after the message. Try again, or give that character a different default profile.

**"…it ran out of turns (10) before it wrote an answer."** `@Brahma` used all the turns it is allowed. What it found is not shown, because the characters in the chat could read it. In Settings, under **Games & Tools**, open the **Brahma Console** card and raise **Let the Console take up to N turns**, or ask a narrower question.

**"…the reply dissolved into gibberish and was set aside unposted."** The model's answer fell apart partway through into nonsense, with words that switch alphabets in the middle. This usually happens when the profile's **Temperature** is set high (above about 1.0). The bad answer is not posted and the character forms no memory of it. Lower the temperature on the answerer's connection profile, or give the character a different default profile, and ask again. The same message ending with "fell into a loop" means the answer kept repeating the same words. This check applies to character answerers, not to `@Brahma`.

**"Prospero must decline…"** The question was asked during a turn that is limited to looking things up, which cannot start a Carina query. Ask again outside that turn.

**My `@Name` line was posted as ordinary text.** The `@` was not at the start of a line, the name was not followed directly by `:` or `?`, there was no question, or an earlier line in the same message already fired.

**A notice says the reply may be missing its ending.** The answerer's provider ended the answer without saying why, which usually means the connection closed partway. The answer is posted as it arrived. If it breaks off, ask again. A character that asked with the `ask_carina` tool is told the same thing with the answer. See [Connection Profiles](connection-profiles.md).

**The answerer talks as if it had missed the conversation.** It did, by design. It cannot see the chat. Put the context you want into the question.

**The answer is long or uses tools slowly.** The answerer may use up to five tool rounds. A fast model gives quicker answers. The progress panel above the composer shows which tool it is using at the moment.

## In-Chat Navigation

`help_navigate(url: "/salon")`

## Related Pages

- [Characters](characters.md) — Creating and managing characters in Aurora
- [Character Editing](character-editing.md) — Editing character settings, including the Abilities section
- [Multi-Character Chats](chat-multi-character.md) — Working with several characters in one chat, including whispers
- [Brahma Console](brahma-console.md) — The answerer behind `@Brahma`
- [Tools](tools.md) — The tools characters can use, including `ask_carina`
