---
url: /salon/:id
---

# Scene State Tracker

> **[Open this page in Quilltap](/salon)**

The Scene State Tracker keeps short notes about the current scene of each chat: where it is, what each character is doing, what they look like, and what they are wearing. It runs by itself in the background after the chat finishes a turn. There is nothing to turn on, and it has no screen of its own.

The notes serve two purposes. Characters read them, so they stay consistent about where they are and what they are wearing. The Lantern uses them to paint story backgrounds without having to work out the scene again.

## What is recorded

After each turn, a background job reads the recent messages and updates a snapshot containing:

- **Location**: where the scene is taking place.
- **For each character present**: what they are doing, how they look, and what they are wearing.

The snapshot is updated, not rebuilt. Details that have not changed carry forward, so a character does not lose their clothes between turns unless the story says so. If a character has an outfit equipped in the wardrobe, the clothing line is rebuilt only when the equipped outfit changes. If a character has no wardrobe at all, nothing is worn and the character has nothing it could wear, the clothing line is left unspecified and the model takes it from the story. It is not described as naked. A character who does have a wardrobe and is undressed is described as undressed.

Only characters who are present are tracked. A character who has left the scene, or been removed from the chat, is not.

## What it is based on: the story text, not facts

The tracker reads only the chat's text. It cannot tell whether something described in a message actually happened. When a character says she has put the candle in a drawer, the notes record "says she has put the candle away in the drawer", not "the candle is in the drawer".

Characters see these notes in their instructions under **Action (as told)**, with a reminder that what anyone carries or wears is recorded by the Inventory and the Wardrobe, not by the notes. So a character who only narrated putting something down is not misled into thinking it is done. To really put an item down, the character has to use the tool for it.

## When it runs

- It runs after every turn. In a multi-character chat it runs once after the whole chain of replies finishes, not after each character.
- It runs as a background job, so it never delays your conversation.
- If a tracking job for the chat is already waiting, a new request joins it instead of creating a second one.
- If a pass cannot complete (for example, the model times out), the job is retried later and the previous notes stay in place.

## Where the notes are used

- **Story backgrounds.** If the notes are fresh (updated within the last 5 messages), the Lantern uses them directly. This saves a model call and keeps backgrounds consistent with the story. See [Story Backgrounds](story-backgrounds.md).
- **Image generation.** Working out what each character looks like can be skipped when the notes already say.
- **Characters' instructions.** Each character receives the current scene as part of their context on their turn.
- **LLM logs.** Each tracking pass is logged and shows in the chat's LLM Inspector with the type **Scene**, so you can see what was derived and how many tokens it used. See [LLM Logs](system-llm-logs.md).

## What you need

- A **Cheap LLM** set up. This is a small, inexpensive model that Quilltap uses for background tasks such as titles and summaries. Without it, no tracking job is queued. Open **Settings**, choose the **Connections** group, and open the **Cheap LLM Settings** card. See [Chat Settings: AI Services](chat-settings-ai-services.md).
- At least one character in the chat.

Each tracking pass is one call to the Cheap LLM, so it uses tokens (the units a model reads and is billed in) on every turn. A cheap model keeps this small.

## Unmoderated chats

In an **Unmoderated** chat with the Concierge on duty, the tracker uses the uncensored text profile named on the Concierge's desk, or failing that any connection profile marked **Uncensored-compatible**, so that frank scene descriptions are not refused by the model's content filters. If the answer still looks like a refusal (the location comes back as "Unknown"), the tracker tries once more on the desk's image-prompt crafter profile, when one is set and failover is allowed (not in a **Locked** chat). In a **Moderated** chat whose pre-screen is on, a pass can be routed to that crafter profile when the recent messages are flagged. See [The Concierge](the-concierge.md).

## If something goes wrong

**Characters do not seem to know the scene.**
Check that a Cheap LLM is configured and working. Look for failed **Scene State Tracking** jobs in the Tasks Queue; see [Tasks Queue](system-tasks-queue.md).

**The notes say "Unknown" for the location.**
The model could not work out the scene, or refused to. In an Unmoderated chat, check that the Concierge's desk has a text profile. Otherwise give the scene a clearer location in the next messages.

**A background shows the wrong place.**
The tracker may be a few messages behind. A background uses the notes only if they were updated within the last 5 messages. Otherwise it reads the recent messages itself. Press **Regenerate Background** in the **Chat** drawer after the next turn.

**Characters think something happened that did not.**
The notes record what the story says, not what is true. For items, see [Inventory](inventory.md). For clothing, see [Wardrobe](wardrobe.md).

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/salon/:id")`

## Related Pages

- [Story Backgrounds](story-backgrounds.md) — backgrounds painted from the scene notes
- [Chat Settings](chat-settings.md) — chat-level options
- [Image Generation Profiles](image-generation-profiles.md) — the image model for backgrounds
- [Wardrobe](wardrobe.md) — what characters wear
- [Inventory](inventory.md) — what characters carry
