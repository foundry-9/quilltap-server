---
url: /salon/:id
---

# Multi-Character Chats

> **[Open this page in Quilltap](/salon)**

A multi-character chat is a conversation with two or more characters in it. The characters talk to you and to each other, taking turns, so you can run a group scene, a roundtable, or a story with an ensemble cast. Each character can use a different AI model, and you can step in as one of them yourself.

This page explains how to set up a group, how turns work, and how to handle the problems that crowded scenes cause. The controls it mentions are in the Chat Sidebar, described in [Chat Sidebar](chat-participants.md). The rules for choosing who speaks are in [Turn Manager](chat-turn-manager.md).

## Starting a Group Chat

You can seat the whole group when you create the chat, or add characters later.

**At the start:**

1. Open **Conversations** and choose **New Chat…**, or start a chat from a character's page. The dialog is titled **Start Chat**, or **Start Chat with** and a name if you began from a character.
2. Click **+ Add another character** at the top right of the dialog.
3. Pick everyone who should be present. For each one you can choose a connection profile (the saved choice of provider and model that character uses), a system prompt, and subprompts.
4. Click **Start Chat**. The dialog title changes to show the count, for example **Start Chat (3 characters)**.

The order in which you picked the characters does not decide who speaks first. The opening speaker is drawn the same way as every later round, weighted by talkativeness, so a talkative character will often have the first word.

**In an existing chat:**

1. Open the Chat Sidebar. If it is collapsed, click the left-pointing arrow.
2. In the **Participants** drawer, click **Add Character**.
3. Choose a character, who controls them, and the options, then click **Add Character**.

The options in step 3 are covered on the Chat Sidebar page. In short: **Controlled By** is either you or one of your connection profiles; **Include chat history in context** is off by default (on means the newcomer can read what was said before they arrived, which keeps them consistent; off suits a surprise entrance); **How did they join?** is an optional private note from the Host to the newcomer, for example "Maya walks through the tavern door, shaking rain from her cloak", and Quilltap sends it only when **Include chat history in context** is off; and the starting outfit is described below.

## The Starting Outfit

When a character joins, whether at the start or later, you choose what they are wearing. The choices are:

- **Use defaults**: everything marked as default in the character's own wardrobe, the project wardrobe and the general Quilltap wardrobe, layered together.
- **Compose outfit**: you pick the outfit slot by slot.
- **Let character choose**: a low-cost model reads the scenario and picks clothes from all three wardrobes. This is not offered for a character you are controlling yourself. It may choose nothing if the scene calls for that. If the model gives no clear answer, or takes more than a minute, the character gets their defaults.
- **Start undressed**: every slot empty.
- **Same as last conversation**: offered when you continue from or merge in an earlier chat. The character keeps what they were wearing there.

If you do not choose, Quilltap picks a sensible one for each character:

1. A character who was dressed in a previous conversation keeps **Same as last conversation**.
2. A character marked to choose their own attire (the `canChooseOutfit` flag in `properties.json` in their vault, the document store Quilltap keeps for that character) gets **Let character choose**.
3. A character with at least one garment marked default gets **Use defaults**.
4. Anyone else gets **Compose outfit**, with the slots shown so you can see they are empty.

In a group, each character's folded panel carries a badge: **Defaults**, **Composed**, **Dress Themselves**, **Undressed** or **Same as Last**. You can see the whole cast at a glance. For wardrobes themselves, see [The Wardrobe](wardrobe.md).

## Arriving in Disguise

Under the Starting Outfit, an **Arrives as** row lets a character join the scene wearing a disguise, so the others meet a different name, look and portrait. Each character who can reach a disguise has a row, showing **As themself** until you choose otherwise. Tick **The company knows who it is** if the others should know who is under it. A character who arrives in disguise writes an opening line instead of using their scripted first message. During the chat, the mask button on a participant card puts a disguise on, changes it or takes it off. See [Disguises](disguises.md).

## How Turns Work

In **Normal** turn mode, a round works like this:

1. You send a message.
2. Each active character answers once, in the round's running order.
3. When everyone has spoken, the chat waits for you.

You can play more than one character in the same chat: tick each of them under **Chat as…** when you start it (see [Chats](chats.md)). Before you send, choose which of your characters is speaking.

The running order is drawn at the start of each round. Talkativeness (a per-character setting from 10% to 100%) makes a talkative character more likely to land early. The numbers on the participant cards show the order that will actually happen. If you queue a character, they go first. **Nudge** makes one character speak immediately. All of this is explained in [Turn Manager](chat-turn-manager.md).

Other modes change the rhythm:

- **Manual**: nothing happens until you nudge a character.
- **Turns**: one round at a time, then the room waits for you.
- **Storyteller**: each post asks each character, privately, whether they want to answer and what they plan to do, and you choose who goes ahead. Nothing happens that you have not first seen proposed.

All four are chosen with the turn mode control in the Participants drawer, and are described in [Chat Sidebar](chat-participants.md) and [Storyteller Mode](storyteller-mode.md).

### Manual mode in detail

Manual is the pause. While it is on:

| You do this | What happens |
|---|---|
| Type a message | It is saved in full, with attachments and tool results, and nobody answers. The room stays paused. |
| **Nudge** a character | That character takes exactly one turn. The room then goes quiet again. |
| **Skip** your own seat | The next character in line takes exactly one turn. |
| **Queue** a character | Their place is noted. They speak when the next nudge or resume asks for a speaker. |
| Choose **Normal**, **Turns** or **Storyteller** (or **Resume** on the collapsed strip) | The pause ends. |

Use this when you want to write several paragraphs of scene-setting and then hear from just one character. The first message you send into a paused room gets a short notice explaining that nobody will answer, so that you do not think the message was lost. Later messages get no notice.

### Turns mode in detail

In **Turns** mode, when you post (or press **Next Round**), every character present speaks once or passes. A seat you control counts as having spoken because of the message you just sent. After the round, the room waits and the Commonplace Book (the characters' long-term memory) records what the round was about. If the rotation reaches one of your own seats partway through a round, it waits for you there.

## Keeping Each Character to Their Own Turn

A model in a crowded scene may try to write everyone's lines: yours, the other characters', and a scene change at the end. Quilltap guards against this in two ways. Both are chosen per model, by a checkbox on the speaking character's connection profile: **Announce the speaker in multi-character scenes ([Name] prefill)**.

- **Unticked (the default).** The instruction is given in plain words, and the model starts its own turn. Current models follow it well.
- **Ticked.** The model receives a reply that already begins with the character's name in brackets, so it can only continue that character's line. The bracket never reaches the transcript.

New connection profiles start unticked; profiles you already have keep their setting. Tick it only for a model that keeps writing other characters' lines. Do not tick it for models that reject a half-started reply. Recent Anthropic models (including through OpenRouter) return an error on every reply if it is ticked. Models that reason before answering also handle it badly: some providers refuse the request, and others silently drop the reasoning. Some open models served through a gateway answer with garbage. The profile form shows a warning when it detects a Claude or reasoning model. See [Connection Profiles](connection-profiles.md).

Either way, if a reply wanders into another character's turn, Quilltap cuts it off at the first speaker tag for someone else.

## Keeping the Group from Sounding Alike

Models in a group scene often fall into the same pattern: each speaker summarizes what the others said, agrees with all of it, adds one small point, and reuses a phrase another speaker just coined. Quilltap adds standing instructions for every speaker in a group scene, a chat with two or more characters played by AI models, to prevent this. A chat with just one AI character does not get them, since there is no other AI speaker to echo. A character is told:

- Not to open by summarizing the other characters.
- Not to agree and then add a small extra point.
- Not to reuse another character's metaphors or coined phrases.
- Not to restate the plan or the group's conclusions.
- To speak in order to change something: new information, an action, a joke, a question, an objection or a refusal.
- That the cast does not have to agree. If everyone before them took the measured view, a character may be afraid, angry or decide to act.
- To keep most turns to one to three sentences.

A plain "yes" to you, or doing what you asked, still counts as a complete turn. These instructions work best together with [Turn Skipping](turn-skipping.md), which lets a character with nothing new to say pass. Stronger models follow the instructions more reliably. If a scene still sounds like a committee, look at the connection profiles of the characters involved.

## Your Latest Narration Takes Precedence

By the time the third character speaks in a round, your message is no longer the newest thing in the conversation. Sometimes an earlier reply contradicts what you narrated. On every turn after the first in a round (and on **Continue** and **Nudge**), each character gets a short note: your latest message is the current state of the scene, and where another speaker's line conflicts with it, your account is what happened. What the character does about that is up to them. The note is added to the prompt only; it is not saved in the chat.

## Attachments in a Group

Files and images you attach to a message reach every character, in full. The first speaker receives them directly, and each later speaker gets them from the saved conversation before answering. A very long document is not cut down for later speakers. Each character sees a given attachment once, and after answering it is part of what they remember. A character who joins later without chat history does not see attachments from before they arrived. If a document is too large for a model's context window (the amount of text it can take in at once), the usual trimming applies.

## Control Modes and Participation Status

Each character is either AI-controlled (the default) or a character you play (some apps call this a persona), whose lines you type. To take over a character, click the person icon on their card; the steps are in [Chat Sidebar](chat-participants.md).

Each character also has a status of **Active**, **Silent** or **Absent**, set from the dropdown on their card. A silent character gets turns but only observes. An absent character is skipped. Removing a character takes them out of the chat; they can be added back later as a fresh participant. When a character's status changes, the other AI characters are told in their next turn, so they can react. The details are in [Chat Sidebar](chat-participants.md).

## Several Seats at Once

You can control more than one character. Each seat keeps its own place in the rotation, so the floor passes evenly among all characters rather than the AI taking every second turn. When the rotation reaches one of your seats, the chat waits for you to write; Quilltap never writes for a seat you control.

A portrait of the character you are typing as stands inside the composer. It is bright when it is your turn to write and dims while another character speaks. A speaker selector above the composer shows which character your next message is sent as. It follows the rotation on its own, so on a character's turn it switches to that character, unless you chose a different voice for the current turn. The message is saved under the selected character, with their name and avatar, and the other characters see it as coming from them.

When you start impersonating a character, the floor passes to that seat right away, so your next line is treated as theirs. If that character is in the middle of a reply, the reply finishes first.

## Chats with No Human Character

A chat where every character is AI-controlled can run on its own. To stop it from running forever, Quilltap pauses it after several turns without a message from you: at 3 turns, then 6, 12, 24, 48 and so on. A dialog titled **All Characters Controlled by AI** offers three choices:

- **Continue** (shown with the number of turns until the next pause) lifts the pause and carries on.
- **Stop** leaves the chat paused.
- **Play as** a character takes over that seat.

For rooms that run on a schedule and have a turn budget, see [Autonomous Rooms](autonomous-rooms.md).

## Per-Character Settings

You can set these for each character from their card in the Participants drawer:

- **Connection profile.** Different characters can use different models. Use a stronger model for characters who matter most and a cheaper one for minor roles.
- **System prompt.** If the character has several named prompts, pick one for this chat.
- **Subprompts.** Switch optional instructions on or off for this chat.
- **Talkativeness.** Set a per-chat speaking frequency.

These affect only this chat. The character's own record does not change.

## Whispers

A whisper is a private message that only its sender and its recipient can see.

**You whisper to a character.** When three or more participants are active, a speech-bubble icon (**Whisper to** the character) appears on each card. Click it, type your message in the dialog, and click **Whisper**. It is visible only to you and that character.

**Characters whisper to each other.** Characters whose model supports tool calling have a `whisper` tool. They use it to send a private note to another character by name. If two others in the chat go by that name, the whisper is refused. A character who shares a name with one other character whispers to the other one.

**Who answers.** The character you whispered to answers once, and then the floor returns to you. The other characters do not treat a whisper as their cue to speak. If you whisper while a round is in progress, the whisper waits until the round ends.

**Answering privately.** A character who receives a whisper is told that the note reached only them, who else is in the room, and that their ordinary reply is heard by everyone. To reply privately, they use the `whisper` tool, and their spoken reply stays on what the others could see. Earlier whispers, both those they received and those they sent, are marked private in their view of the history, so a secret from earlier does not come back sounding like table talk.

**What you see.** Whispers between AI characters are hidden by default. To show them, open the **Visibility** drawer and turn on **All Whispers**. Whispers you send, and whispers addressed to a character you control, are always visible to you. If you take over an AI character with **Speak as**, you also see that character's whispers to and from other characters for as long as you speak as them. After you stop, the whispers you typed stay visible, and the rest are hidden again unless **All Whispers** is on. The switch is not saved and is off again after a reload.

**Privacy for the other characters.** Whispers meant for another character are left out of a character's context entirely, so a secret plan between two characters cannot leak into a third's replies. Memories taken from a whispered message are recorded only for the characters involved, and the episode summaries every character shares leave whispers out. So does the chat's running summary, which every character reads except one who has no access to the earlier history the summary covers. A summary written by a version before 5.0 may still hold a whisper. To clear it, use **Rebuild Summary…** (see [Chats Overview](chats.md)).

## Memory Recap at the Start

The first time a character speaks in a chat, whether at the start or after joining, Quilltap gives them a short first-person summary titled "What You Remember," drawn from their Commonplace Book. A low-cost model writes it from memories of different importance. It comes after the character's personality notes, so they arrive already aware of their history with the others. It also lists some of their recent conversations, each with the opening of that chat's summary. For a chat they joined without its history, the list shows only the title and ID if the summary covers what was said before they joined.

## Tips for Running a Good Scene

- Describe the setting in your first message.
- Use **Nudge** when a particular character should react to something.
- Use **Manual** when you want to write at length before anyone answers.
- Set characters who have left the scene to **Absent** instead of keeping everyone active.
- Raise talkativeness for the leads and lower it for supporting characters.
- Every active character answers each round, so more characters mean more model calls. That costs more money on paid providers and slows each round.
- A large cast also uses more of the context window. Long scenes may need the conversation summary; see [Chats Overview](chats.md).

## Troubleshooting

### A character is not speaking when I expect.

They may have already spoken this round, be **Absent**, have a very low talkativeness, or have passed because [Turn Skipping](turn-skipping.md) is on. Check their status on the card. Use **Nudge** to make them speak. If nothing happens, check that their connection profile is valid (the card's dropdown should show a model, not **Select a provider...**).

### The wrong character speaks next.

The order is drawn at random with talkativeness as the weight, so a quiet character can occasionally go first. Use **Queue** to set the exact order, **Nudge** to pick one now, or switch to **Manual** or **Storyteller** to choose each turn yourself. If a message is attributed to the wrong character, use **Bulk Replace** in the **Edit Content** drawer, or see [Message Actions](chat-message-actions.md).

### Characters seem to talk over each other.

Check that only one reply is being generated at a time. If the screen looks stale, reload the page. Clear the queue by pressing **Dequeue** on queued cards.

### A character keeps writing for everyone.

The character is writing the other characters' lines, perhaps with `[Name]` tags. Quilltap tells each character to speak only for itself and trims any reply that wanders into another character's voice. If it keeps happening, the usual cause is a weak model, or a very long and crowded scene. Give that character a stronger model from the dropdown on their card. You can also tick the connection profile's **Announce the speaker in multi-character scenes ([Name] prefill)** checkbox, as described above.

### Every reply fails with an error, or comes back as garbage.

The **[Name] prefill** checkbox on the connection profile is probably ticked, and the model does not accept it. This happens with recent Anthropic models and with some open models served through a gateway; garbage looks like `<｜begin▁of▁sentence｜>` followed by unrelated text. Open the profile in Settings, untick it, and save.

### An all-AI chat will not stop.

Click **Pause auto-responses** on the collapsed strip, or choose **Manual** in the turn mode control. If you take over a character, the chat will wait for you on that character's turns.

### I cannot type as the character I am impersonating.

It may not be that character's turn, in which case the composer waits. If you control more than one character, check the speaker selector above the composer to see which one your message will go out as. If you cannot find the impersonate button, it is the person icon on the card. See [Chat Sidebar](chat-participants.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Chats Overview](chats.md) — The basics of chatting
- [Chat Sidebar](chat-participants.md) — Every control in the sidebar
- [Turn Manager](chat-turn-manager.md) — How the next speaker is chosen
- [Turn Skipping](turn-skipping.md) — Letting a character pass a turn
- [Storyteller Mode](storyteller-mode.md) — Choosing who answers each post
- [Message Actions](chat-message-actions.md) — Editing and managing messages
- [Characters](characters.md) — Creating and managing characters
- [Disguises](disguises.md) — A character appearing to the others as someone else
