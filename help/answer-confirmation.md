---
url: /settings?section=answer-confirmation
---

# Answer Confirmation

> **[Open this page in Quilltap](/settings?section=answer-confirmation)**

Answer Confirmation is a fact-check that runs on a character's reply before it is saved. When a character has just looked something up or recalled something from memory, Quilltap asks a second model whether the reply contradicts that material. If it does, the character gets one chance to stand by the reply or correct it. Use it when you want a character's answers about your documents, past chats or the web to stay faithful to what they actually found.

It is **off by default**, because each checked reply costs an extra model call or two.

## When a reply is checked

A reply is checked only if the character had something to check it against during that turn. That means at least one of these happened:

- The Commonplace Book (a character's long-term memory) supplied recalled memories for the turn.
- The character ran a web **search**.
- The character read an earlier conversation with the `read_conversation` tool.
- The character read a document from a document store with a `doc_read_file`, `doc_grep`, `doc_read_heading`, `doc_read_frontmatter` or `doc_open_document` call.

A reply that rests on none of these is never checked and gets no badge. Listing files or folders does not count.

The check is narrow on purpose. A character may add color, mood and opinion that the sources never mentioned, and that is never counted against them. Only a direct contradiction of the sources, or a misstatement of what a lookup returned, is flagged.

Some replies are never checked:

- Replies written by you while you are speaking as a character (impersonation). They get an **Unvetted** badge, because you may have had facts from somewhere Quilltap cannot see.
- Replies from characters whose status is silent.
- Replies in the Brahma Console, in help chats, and in Carina's inline answers. Answer Confirmation covers ordinary Salon chats only.

## What happens when a reply is checked

Quilltap first asks your cheap model (see below) whether the reply is consistent with the sources. Then one of these happens:

1. **Nothing conflicts.** The reply is kept as written and gets a **Vouched** badge.
2. **Something conflicts.** The character's own model, the same one that wrote the reply, is shown the problems and asked to decide:
   - If it stands by the reply, the reply is kept unchanged and gets a **Stood by** badge with the objections attached.
   - If it corrects the reply, the corrected version replaces the original and gets an **Amended** badge. The original text is kept in the badge's note.
3. **The check could not run.** The checking model was unavailable or too slow, or no cheap model is set up. The reply is kept as written and gets an **Unvetted** badge.

You see the first draft stream in as usual. If the reply is amended, the draft is replaced by the corrected version. While this happens the status line shows **Confirming…** and, if the character is asked to reconsider, **Requesting affirmation of questionable results…**. A correction is attempted once per reply and is not checked again, so the process cannot loop.

## Reading the badges

Every checked reply carries a small badge: **Vouched**, **Amended**, **Stood by** or **Unvetted**. The badge is information, not an alarm.

- Hover over a badge to see a note explaining what looked wrong. For an amended reply the note also shows what was originally written.
- Click a badge that has a note to keep the note open, so you can read it or select the text. Press **Esc** or click elsewhere to close it.
- Badges can be reached with the keyboard, and screen readers read the same text aloud.

## Turning it on

You can set Answer Confirmation at three levels. The most specific setting wins: a chat's own choice overrides its project, and a project's choice overrides the global default.

1. **Globally.** Open **Settings**, go to the **Games & Tools** group, and find the **Answer Confirmation** card. Turn on **Confirm looked-up answers by default**. This applies to every chat that has no more specific setting.
2. **For a project.** Open the project, expand the **Model Behavior** card, and set **Answer Confirmation** to **Inherit from global**, **Enabled by default** or **Disabled by default**. Chats in that project follow it unless the chat has its own setting.
3. **For one chat.** In the chat, open the **Chat Sidebar** on the right, expand the **Visibility** drawer, and set **Answer Confirmation** to **Inherit**, **On** or **Off**. The **Inherit** choice shows what the chat would get and where it comes from, for example **Inherit (on, from project Harbour Lights)** or **Inherit (off, from Settings)**.

## Cost and models

The consistency check uses your cheap LLM, the same inexpensive model that writes summaries and extracts memories. You choose it in the **Cheap LLM Settings** card (open **Settings** and go to the **Connections** group). If no cheap model is available, the check is skipped and replies get **Unvetted**. The correction step always uses the character's own connection profile, so it costs the same as a normal reply.

For each checked reply expect one extra cheap-model call, plus one full-model call when something conflicts. A reply you cut off with **Stop** is not checked when only the global setting turns the feature on. It is still checked if the chat's or project's own setting is explicitly on. The checking model is given about 25 seconds and the character's reconsideration about a minute. If either runs out, the reply is kept and marked **Unvetted**.

## Common questions

**I turned it on and nothing is badged.** Badges appear only on replies that used recalled memories, a search, a conversation read or a document read. Ordinary conversation is not checked. Also check whether the chat or its project has its own setting set to **Off**.

**Every reply says Unvetted.** The checking model could not run. Make sure a cheap LLM is configured and reachable, and look at the LLM logs for errors (on a character's message, use **View LLM request/response logs** in its action bar).

**A reply changed after I saw it.** That is an amendment. The character's own model decided the first draft contradicted its sources. Hover the **Amended** badge to see the original.

**Can I turn it off for one chat?** Yes. Set **Answer Confirmation** to **Off** in that chat's **Visibility** drawer.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=answer-confirmation")`

## Related Pages

- [Chats](chats.md) — The Salon and how a chat works
- [Chat Settings](chat-settings.md) — Global chat configuration
- [The Staff Behind the Scenes](chat-settings-ai-services.md) — The cheap LLM and other background models
- [Episodic Memory](episodic-memory.md) — How the Commonplace Book recalls memories into a chat
