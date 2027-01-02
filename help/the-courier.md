---
url: /settings?section=connection-profiles
---

# The Courier: Use Any LLM by Copy and Paste

> **[Open this page in Quilltap](/settings?section=connection-profiles)**

The Courier is a way to use a language model (an LLM, the AI that writes a character's replies) without giving Quilltap an API key (a secret code that lets a program use a provider's service). Instead of calling a provider, Quilltap shows you the whole request as Markdown text. You copy it into any chat app you like, then paste the reply back. Quilltap treats the pasted text as the character's reply.

This is a kind of connection profile (a saved choice of provider, model and settings for a character). It is called a transport setting on the profile: **API** means Quilltap calls the provider itself, and **The Courier** means you carry the text by hand.

## Why use The Courier

- You do not need an API key. You can use a chat app you already pay for, a free web chat, a model running on your own computer, or a friend's account.
- You can read, edit or redact each prompt before it goes anywhere, or send the same prompt to several models and keep the best reply.
- It works with any model Quilltap does not know about. Quilltap only produces text and takes text back.

The cost is effort. Every reply needs a copy and a paste, and the character cannot use any of Quilltap's tools.

## Set up a Courier profile

1. Open **Settings** and choose the **Connections** group. Open the **Providers** card.
2. Open the card of any provider you already have, or **The Courier** card at the bottom of the list if you already have a Courier profile. Click **+ Add** and choose **Connection profile**. Alternatively, switch the Providers card to **By kind**, open the **Connection Profiles** card and add a profile there.
3. Set **Transport** to **The Courier (manual / clipboard)**. The form shrinks to the fields a Courier profile needs.
4. Enter a **Name** that reminds you where you will paste, such as "Claude desktop courier" or "Local Llama".
5. Under **Which LLM will you carry to? (informational)**, type the name of the model or app. It is only a label shown on the waiting message so you remember which window to use. Quilltap does not check it or call it.
6. Choose the checkboxes you want:
   - **Set as default connection profile** (at the end of the form) makes new chats use this profile.
   - **Mark as cheap LLM (memory extraction, danger classification, etc.)** is available, but see "Housekeeping tasks" below before using it.
   - **Delta mode after first turn** is on by default. See the delta mode section below.
7. Save the profile.

You can attach the profile to a character in the character editor, or to one participant in a chat from the **Participants** drawer of the chat sidebar. You can use Courier characters and ordinary API-backed characters in the same chat.

The profile appears on **The Courier** card under **By provider**, and in the **Connection Profiles** list under **By kind**. To change its transport, label or delta mode, open the profile from either place. For other profile settings see [Connection Profiles](connection-profiles.md).

## Taking a Courier turn

When it is a Courier character's turn to speak, the Salon pauses and shows a placeholder message in their seat.

1. Click **Copy prompt** to copy the whole request. The button shows **Copied** when it works.
2. Open your chosen LLM app and paste it in.
3. If the message lists **Referenced attachments**, download any you want to bring along and upload them in that app. Quilltap cannot pass images or files itself.
4. When the LLM answers, copy its reply.
5. In Quilltap, paste it under **Paste the reply from your LLM:** and click **Submit reply**. The text becomes the character's message.

Quilltap tidies the pasted text the way it tidies any reply:

- If it starts with the character's own name as a label, such as `[Odessa]` or `Odessa:`, the label is removed.
- If it goes on with a line that starts with another character's name as a label, the reply is cut just before that line, so that one character never speaks for another. A notice tells you where it was cut and stays until you close it. The rest of the text is not kept. If you wanted it, edit the message.
- If the very first line (after the character's own label, if there is one) already belongs to another character, nothing is cut and no notice appears, because nothing would be left. The whole text becomes the character's message, so read it before you submit it.

Quilltap only recognizes a label in plain text, such as `Barnaby:` or `[Barnaby]`. A label in bold, such as `**Barnaby:**`, is left as it is.

If nothing is left once the name label is removed, Quilltap refuses the reply and the turn keeps waiting.

If Quilltap cannot save the reply, it shows an error, and the text stays in the box so you can click **Submit reply** again.

Click **Cancel turn** instead to drop the turn without any reply from the character. **Submit reply** stays disabled until you have pasted something.

While the message waits, the chat is paused. Quilltap does not start the next character's turn until you submit or cancel.

If the bundle carried a one-time [inform](inform.md) or announced a [letter](post-office.md), that is counted as delivered when you click **Submit reply**. After **Cancel turn**, both stay waiting and go out again with the character's next turn.

## What is in the bundle

The bundle is the same request Quilltap would send to a provider, written as Markdown. It contains:

- The full system message: the character's identity, personality, pronouns, descriptions, example dialogue, the chat's roleplay template, project context and other standing instructions.
- The current scene state: who is present and what each character is wearing.
- Memories recalled from the Commonplace Book (the character's long-term memory) for the responding character.
- The whole conversation so far, in order, including system messages and earlier replies.
- A closing instruction saying whose turn it is and how to answer.

It does not contain:

- **Tools.** The outside LLM cannot reach back into Quilltap, so during a Courier turn the character cannot change clothes, search the help pages, edit documents or roll dice. Any tools the outside app has of its own are separate.
- **Images and files as such.** Attachments are listed as download links only. Pasting image data back is not supported. Only the reply text is saved.
- **API keys or secrets.** A Courier profile has none. Adding or importing a key for the same provider does not link it to a Courier profile.

Token usage is not recorded for Courier turns, because Quilltap has no usage numbers to read.

## Delta mode

By default a Courier profile uses delta mode. The first time a character takes a Courier turn in a chat, you get the full bundle. From the second turn on, you get only what is new since the last bundle you answered: the new messages, any fresh scene updates or memory recall, and any [inform](inform.md) waiting for the character. The system prompt is left out, because the outside LLM already has it in its own conversation. This makes later bundles much shorter, which helps in long chats.

Messages that are added while a turn waits for your paste are in that character's next bundle. If two characters are waiting at the same time, you can paste their replies in either order, and each character is shown the other's reply in its next bundle.

A short bundle does not repeat a message that you edit or regenerate after the outside LLM has seen it. The outside LLM keeps the old words. When the change matters, click **Use full context** on the character's next turn.

A short bundle also does not carry an edit to anything in the system prompt: the character's personality, manifesto, system prompt or subprompts, the name or description of a character you play, the roleplay template, or project and group instructions. The outside LLM goes on with the old text. After such an edit, click **Use full context** on the character's next turn. Once you have pasted the full bundle, later turns can be short again. A turn that was already waiting when you made the edit does not have it in either bundle.

If the outside LLM loses the thread, for example you opened a new conversation, restarted the app or switched to another model, click **Use full context** at the top of the waiting message (it appears only on a delta bundle). It swaps the shown bundle for the full one. Copy that and paste it so the LLM is fully briefed again. A button then offers **Use delta** to switch back.

If you move between apps or conversations on every turn, open the profile and untick **Delta mode after first turn**. Every turn will then be a full bundle.

## Housekeeping tasks

Quilltap also calls a model for background jobs such as extracting memories and classifying content. If a Courier profile is chosen for these, you will be asked to paste for each one. Most people should choose an API-backed profile for these tasks. Open **Settings**, go to the **Connections** group, open the **Cheap LLM Settings** card and choose **User Defined** to pick the profile. See [Connection Profiles](connection-profiles.md).

A Courier profile also cannot be used as the uncensored fallback in The Concierge. See [The Concierge](the-concierge.md).

## Common questions

**I closed the tab with a turn waiting. Is it lost?** No. A waiting Courier turn is saved with the chat. Reload or come back later and the bundle and paste box are where you left them.

**The pasted reply contains JSON or tool calls.** Quilltap did not tell the outside LLM about any tools. The reply should be plain prose. Ask the LLM to answer again in plain text, or edit the reply before submitting.

**The reply looks wrong or the LLM acts as if it doesn't know the story.** You are probably in delta mode and the conversation in the outside app is not the one you started. Click **Use full context** and paste the full bundle.

**Several characters use the same Courier profile.** Each character's turn pauses in turn for its own paste.

**I can't find the Courier setting.** It lives on the connection profile form, as the **Transport** menu at the top. There is no separate Courier page in Settings.

**I deleted the connection profile while a turn was waiting.** You can still paste the reply. Memories are then made with the character's default profile or, if there is none, with your default profile.

**Memories are not being extracted.** Memory extraction runs after a turn using your cheap LLM profile. If that profile is a Courier profile, it will wait for a paste. Choose an API profile.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=connection-profiles")`

## Related Pages

- [Connection Profiles](connection-profiles.md) — All profile settings
- [Chat Sidebar](chat-participants.md) — Assign a profile to one participant
- [The Concierge](the-concierge.md) — Refusal handling and fallbacks
