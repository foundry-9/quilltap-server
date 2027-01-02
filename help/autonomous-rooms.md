---
url: /settings?section=autonomous-rooms
---

# Autonomous Rooms

> **[Open this page in Quilltap](/settings?section=autonomous-rooms)**

An autonomous room is a chat where only characters talk to each other. You are not in it, and nobody types. The characters take turns by themselves until a limit you set is reached. You can start a room by hand, or give it a schedule so it runs on its own, for example every night at 4 AM. Afterward you read the transcript like any other chat.

Use one when you want characters to work out a scene between themselves, keep a story moving while you are away, or build up shared history that shows up later in their memories.

This page covers creating and editing a room, the limits that end a run, scheduling, the controls, and what changes in a room compared with a normal chat.

## How an autonomous room works

An autonomous room is an ordinary chat in the Salon (Quilltap's chat screen) with no human seat. It uses the same rules as a multi-character chat for choosing who speaks next, the same prompts, the same tools, and the same refusal handling (see [the Concierge](the-concierge.md)). The only difference is that the loop keeps going without waiting for you to type.

A **run** is one stretch of conversation, from a start to a stop. A room can have many runs over its life. A run ends only when it reaches a limit you set or when you pause or stop it. If you leave every limit blank and have no daily token budget, the room keeps talking, and keeps calling your AI provider, until you stop it. Every message is saved in the transcript.

Long runs stay affordable. As a run goes on, Quilltap folds older exchanges into a running summary, so characters do not re-read the whole transcript on every turn. A character can still look up an earlier passage in full with the document and chat reading tools.

## Create a room

1. Open the Salon list and click **New Autonomous Room**, next to **New Chat**. Or, on the home page, click **Start Autonomous Room** in the quick-actions row.
2. The ordinary New Chat dialog opens with **Autonomous room** already chosen in the **Your Part in the Proceedings** card, under the character list. **More options** stays open, because the room's settings are in it. You can also choose **Autonomous room** in an ordinary New Chat dialog.
3. Choose the characters. You need at least two characters controlled by an LLM (a large language model, the AI that writes a character's replies), and each one needs a connection profile (the saved link between a character and an AI provider).
4. Fill in the **Autonomous Room** card on the right (described in the next sections).
5. Submit the form.

What happens next depends on the schedule:

- **No schedule (an ad-hoc room).** The first run starts at once, unless the day's token budget is already spent (see "Daily token budget" below).
- **A schedule (cron expression).** The room sits idle until the first scheduled time.

An autonomous room has no character you play, so choosing **Autonomous room** hands every character to the AI and hides the **Chat as…** ticks. If you switch back to **Chat as…** before you start, the characters you had ticked are ticked again. The form will not submit with fewer than two characters; the reason is shown beside the button.

Every turn is a paid call to your AI provider (unless you use a free or local model), and nobody is watching it happen. Set at least one limit before you start. A room with no limits has no built-in stopping point.

## Limits that end a run

A run ends when the first of its limits is reached. These live in the **Budget caps (per run)** part of the **Autonomous Room** card. Leave a field blank for no limit on that item. Quilltap checks the limits before and after each turn, not in the middle of one, so a run can finish a little over a limit, and a single long turn can overshoot it. The token and cost counts usually include the turn that has just ended, but its last model call or so may not be counted until after the next turn.

- **Max turns.** The number of character replies in one run. A character that passes still uses up a turn (see [Turn Skipping](turn-skipping.md)).
- **Max tokens.** The total tokens used across the run. A token is a small chunk of text, roughly three-quarters of a word, and is the unit AI providers bill in. This counts the characters' own turns and any tools they use during a turn. Quilltap's background helpers (memory extraction, scene tracking, the Concierge) are counted separately and not charged to this limit.
- **Max wall-clock (min).** Minutes of actual conversation. Time spent paused does not count.
- **Spend cap (USD, optional).** The estimated cost of the run in US dollars. After each turn Quilltap prices the run's own model calls (the characters' turns and any tools they use during a turn, the same calls **Max tokens** counts) and ends the run once the estimate reaches the cap. It is an estimate from published prices, it may miss the last call or so of the turn that has just ended, and it does not include background helpers. A model Quilltap has no price for, such as a local model, counts as $0, so the cap never stops a run on it. Treat the cap as a guard, not an exact bill.

Type a whole number above zero for turns, tokens and minutes, with or without separators: `1000000` and `1,000,000` are the same. The spend cap can also have cents, such as `2.50`, with a point before the cents. Anything else, such as `100k` or `0`, is refused. A note appears under the field when you leave it, and **Create Autonomous Room** (or **Save Changes**, when you edit a room) stays greyed out until you correct the entry or clear it. The reason is shown beside the button.

**Max tokens**, the **Spend cap** and the daily token budget (described below) are counted from Quilltap's LLM logs, the record it keeps of each call to a model. They need **Enable Logging** to be on, as it is by default. If logging is off, a room with one of these limits pauses before its next turn, and no model is called. It also pauses if the logs cannot be read. A room limited only by turns or minutes runs with logging off. If Quilltap cannot read its own settings before a turn, every room pauses, because it cannot tell whether a daily budget is set. See [LLM Logs](system-llm-logs.md).

When a per-run limit is reached the room's state becomes **Out of budget**. A new run can be started later (see the section on pausing and starting below).

### Count only the dear tokens

Some providers cache the start of a prompt and charge little or nothing to read it back. The **Count only the dear tokens** checkbox controls how that is counted against **Max tokens**.

- **Ticked (default).** Cached input is left out of the count. Only fresh input and new output count.
- **Unticked.** Every token counts, cached or not. Choose this if you want the limit to follow raw volume rather than cost.

## Daily token budget

You can also set a cap on tokens for one day. Open **Settings**, go to the **Games & Tools** group, and use the **Autonomous Rooms** card to set **Daily token budget**. The day starts at midnight in the instance's local time. It is blank by default, which means no daily cap. Type a whole number, with or without separators: `1000000` and `1,000,000` are the same. Anything else, such as `100k`, is refused and the saved budget stays.

The cap covers autonomous rooms only. Quilltap adds up the model calls made inside every room's runs since local midnight and compares that total to the budget. Your ordinary chats, the Console and background work such as memory extraction are not counted. Cached tokens are left out of the count. As with a run's limits, the last call or so of a turn may not be counted until after the next turn.

When the total reaches the budget, a room pauses instead of ending, and the Host posts a notice saying so. A paused room does not wake itself after midnight. A room with a schedule starts a fresh run at its next scheduled time (if the daily total is below the budget by then). A room with no schedule stays paused until you click **Resume**.

While the day's total is at or over the budget, no run begins and no paused run goes on, in any room:

- A scheduled run is skipped, and the room waits for its next scheduled time. If the room has been opened, the Host says so in it, once that day. A room that was itself paused by the daily budget that day has had its notice and gets no second one.
- If you click **Start** or **Resume**, a message says that the day's budget is spent, and the room stays as it is. Raise or clear the budget to go on the same day.
- A new room with no schedule does not start by itself. The Host says so in the room. Click **Start** once there is budget again.

## How a token limit paces the run

If a room has **Max tokens**, Quilltap divides what is left across the turns still to come and trims each turn's history to its share. If the room also has **Max turns**, the remaining tokens are divided by the remaining turns. If it has only **Max tokens**, Quilltap aims for about six turns. A minimum of 16,000 tokens of context is always kept, so even the last turn can speak coherently. Rooms with no token limit, and ordinary chats, are not trimmed this way.

## The Host announces the midpoint and the end

So the characters can wrap up gracefully, the Host (the staff member who posts system notices in chats) adds a message at two points in each run:

- **Halfway.** When half of the binding limit is used, the Host notes the midpoint and suggests the conversation start moving toward what matters most.
- **Near the end.** When a tenth remains, the Host warns that the conversation will close soon and asks the characters to bring their threads to a rest.

The "binding" limit is whichever of turns, tokens, minutes, the spend cap or the daily budget is closest to running out. Each message is posted once per run. If the daily budget is the binding limit, the near-end message says the room will pause for now and reconvene, rather than that it is over.

If a single long turn jumps past the limit before the near-end message was ever posted, the Host grants **one last turn** so nobody is cut off mid-thought. If the near-end message was already posted, there is no extra turn.

You see the Host's messages in the transcript. In a room where any character is set to keep system messages opaque, the characters receive a plain, unsigned note with the same meaning.

## Pause, resume, start and stop

You can use these controls at any time (see the later section on where they are):

- **Pause** stops the run after the current turn. The run and its totals are kept. A turn already in progress finishes first. The room stays paused even if that turn reaches one of the run's limits; the run then ends after you click **Resume**, once the characters have had their one last turn if they are still owed it. Only a running room can be paused. If the run ended just before you clicked, a message says that there is nothing to pause, and the room stays as it is. In a room with a schedule, a scheduled time that came up during the run is used up by the pause. One that comes up later starts a new run, even if the room is still paused.
- **Resume** continues a paused run from exactly where it stopped. The turn and token counts keep climbing from where they were, and no "run begun" notice is posted. Paused minutes are not charged to the wall-clock limit, whether you paused the room or the daily token budget did. They count from the end of the turn that was in progress when you clicked **Pause**, or from the click if that turn fails. Clicking **Pause** again, for example in another window, changes nothing.
- **Start** begins a brand-new run with counts reset to zero. Use it for a room that is idle, stopped or out of budget. If a character is still writing when you click **Stop** and then **Start**, the new run's first turn begins when that line is finished.
- **Stop** ends the run. A stopped room can be started again later with **Start**, from the management list, if it is still listed there.

A turn that is in progress when you click **Pause** or **Stop** can take a while to finish. Until it has, you cannot change a character's disguise, use **Rebuild Summary…** in that room, or merge the room into another chat. A message says "The room is still finishing a turn. Try again in a moment.", and nothing is changed.

If Quilltap shuts down or crashes during a run, the room is set to **Paused** on the next startup, with its transcript and counts intact. Click **Resume** to carry on. What the run had used before still counts toward its limits. The time Quilltap was down is not charged to any limit. A scheduled room left paused still begins a fresh run at its next scheduled time.

If a turn fails, for example because the provider rejects your API key, is unreachable or answers with nothing, the room stops at once and is set to **Error**, with the reason beside its state. One failed turn is enough. Before a turn counts as failed, Quilltap has already tried again and called any fallback models you set up, so going on would only repeat the failure. Fix the cause, then click **Stop** and then **Start** to begin a new run.

If one turn cannot be saved, that turn is discarded whole and the room is set to **Paused** with the reason in its status. Click **Resume** to try again.

## Schedule a room

In the **Schedule (cron, optional)** field, enter a five-field cron expression: minute, hour, day of month, month, day of week. The time zone is the one Quilltap runs in. For example:

- `0 4 * * *` runs every day at 4:00 AM.
- `30 21 * * 1-5` runs at 9:30 PM on weekdays.

The form shows the next run time under the field, and shows an error for an expression it cannot read. Leave the field blank for a room you start only by hand.

### Catch-up freshness window

If Quilltap was off at a scheduled time, the **Catch-up freshness window (hours)** decides whether the run still happens. If Quilltap comes back within the window, the missed run starts. After that, the missed slot is skipped and the next run is calculated from the schedule. Blank means your default, which is 12 hours unless you changed it in **Settings**, **Games & Tools**, **Autonomous Rooms**, **Default freshness window**. Type a whole number of hours above zero. Anything else is refused, as with the limits above.

A manual start close to the next scheduled time (within the window) uses up that slot. Starting the room several times before the same scheduled time uses up only that one. This stops a 4 AM run from firing on top of an evening conversation you just started.

## Edit a room

You can change a room's title, schedule, limits, visibility and tool permission at any time.

1. Open **Settings**, then **Games & Tools**, then the **Scheduled Autonomous Rooms** card, and click **Edit** beside the room. Or, inside the room's chat, open the sidebar's **Organize** section and click **Edit Enclave**. (An enclave is another name for an autonomous room. This button appears only in autonomous rooms.)
2. Change what you want in the **Edit Enclave** dialog.
3. Click **Save Changes**.

Things to know:

- Changes apply immediately, even to a run in progress. If you lower a limit below what the run has already used, the run ends on its next turn.
- A title you set here is kept. The automatic titler no longer renames the room.
- Changing the schedule recalculates the next run at once. Clearing it makes the room manual-only. An expression Quilltap cannot read is refused and the old schedule stays.
- The dialog does not change who is in the room. To change characters or the model each one uses, use the **Participants** card in the same chat sidebar.

## Take a character in a room

An autonomous room plays nobody for you. If you take a character in one, it stops being an autonomous room and becomes an ordinary chat, permanently. Any of these takes a character:

- The **Speak as** button (the person icon) on a character's card in the **Participants** list.
- Changing a character's control to **User (you type)** in the **Participants** list.
- **Add Character** with **User (you will type for this character)** chosen under **Controlled By**.

You can only take a character whose status is **Active** or **Silent**. If the character is absent or was removed, bring them back first.

Before it happens, Quilltap asks you to confirm with **Make it an ordinary chat**. If you confirm:

- A run in progress stops. If a character is already writing a turn, that turn finishes and is kept, and nothing runs after it.
- The room's schedule and limits are cleared, so it never runs on its own again.
- The chat leaves the autonomous-rooms list and the toolbar badges, and shows in your ordinary chat list.
- The Host posts a message in the chat saying the room is now an ordinary chat and which character you play. If that character is in a [disguise](disguises.md), the message gives the disguise's name.

There is no way to turn it back into an autonomous room in place. To have a room that runs by itself again, open the chat sidebar's **Organize** section, press **Continue Elsewhere**, and choose **Autonomous room** in the dialog.

## Merging a room into a chat

You can bring an autonomous room's characters and running summary into an ordinary chat without starting a new chat.

1. Pause or stop the room if it is running, and wait for any turn in progress to finish.
2. Open the chat you want to bring the room into.
3. In the Chat Sidebar, expand **Organize** and press **Merge In…**.
4. Choose the room from the list. Every autonomous room appears there with an **Autonomous** badge, whatever its visibility setting, and can be searched by title or character name.
5. Untick any characters you do not want to bring over, check their outfits and disguises, and press **Merge In**.

The characters join the chat as AI-controlled participants wearing their outfits and disguises from the room, the Host posts a recap with a link and the room's summary, and a matching notice appears in the room. If the room runs again later, its characters read that notice like any other message. No messages are copied over. You cannot merge another conversation into an autonomous room. See the **Merging another conversation in** section of [Chats Overview](chats.md).

## Where you control your rooms

### In the room itself

An autonomous room has no message box. Where the composer would be in an ordinary chat, the room shows a panel with its state (**Idle**, **Running**, **Paused**, **Stopped**, **Out of budget** or **Error**), the reason the room last stopped if there is one, and these buttons:

- **Start**, **Pause** or **Resume**, and **Stop**. These work as described in "Pause, resume, start and stop" above. The first button reads **Pause** while the room runs, **Resume** when it is paused, and **Start** otherwise. It is greyed out in the **Error** state. A room with no schedule that has stopped or run out of budget can be started again here, even after it has left the toolbar and the management list.
- **Edit Enclave** opens the room's settings, the same dialog as in the sidebar.
- **Inform the cast** opens the Inform panel. In a room, what you write is a note to the characters you choose, not a line anyone speaks. See [Inform](inform.md).
- **Insert announcement** and **Generate image** work as they do from the composer in an ordinary chat.
- **Take over a character**, with a list of the room's characters beside it. This makes the room an ordinary chat for good, after you confirm. See "Take a character in a room" above.

The buttons that add something to the chat (Inform, announcement, image, take over) are greyed out while a reply is being written in the chat window. The run buttons are always available.

### Toolbar badges

When any autonomous room is idle, paused or running, a small badge for each appears in the page toolbar, to the left of the background-job indicators. Each badge shows:

- A short label: the first letters of the chat title (for example, "Chat With Amy and Friday" becomes `CWAaF`). If the room is in a project, the project's initials and a colon come first (`QP:CWAaF`).
- How much of one limit is left. Quilltap shows the tokens left if **Max tokens** is set, otherwise the turns left, otherwise the minutes left as `MM:SS`.
- A play or pause button. Clicking it starts, resumes or pauses the room, and the badge updates at once.

Green means running. Grey-blue means idle or paused. Hover over a badge for the project, title, used and total for the limit, and the status. Click anywhere else on the badge to open the transcript. Rooms that are stopped, out of budget or in error do not show in the toolbar.

### The management list

Open **Settings**, go to the **Games & Tools** group and open the **Scheduled Autonomous Rooms** card. It lists your rooms with their state, last run, next run, turns and tokens used (and estimated spend against the cap, for a room that has one), plus **Pause**, **Resume**, **Start**, **Stop** and **Edit** buttons. The first button reads **Pause** while the room runs, **Resume** when it is paused, and **Start** otherwise (a room that is out of budget gets **Start**, which begins a new run). It is greyed out for a room in the **Error** state.

Scheduled rooms always appear. Rooms with no schedule appear only while idle, running or paused. Once such a room is stopped, out of budget or in error it drops off this list and the toolbar. You can still start it again from the panel inside the room's own chat (see "In the room itself" above). If you want a room you can restart from the toolbar or this list, give it a schedule (even one that rarely fires), or leave it paused rather than stopping it.

## Rooms from an import or a backup

A room that you bring in with **Import Data**, or from a backup with **Import as New Data**, arrives **Stopped**, whatever it was doing where it came from. Nobody in it speaks until you start it. Its schedule and its limits are kept, and its counts begin at zero. A warning in the import or restore summary names each such room.

To set it going, open the room and click **Start**. This begins a run at once, and from then on the schedule applies again. To run it only at its scheduled times, click **Start** and then **Pause**: the turn in progress finishes, and the next run begins at the next scheduled time.

A room with no schedule that arrives this way is not in the toolbar or the management list, because it is stopped. If you do not see it in the Salon list either, open the user menu and choose **Show Autonomous Rooms**.

**Replace Existing Data** is different. It brings your rooms back as they were, so their schedules go on. Only a room that was running when the backup was made changes: its run has ended and the room is **Idle**, and a warning names it.

## Who can see a room

By default, autonomous rooms are hidden from the main Salon chat list so they do not clutter it. You can still open them from the toolbar badges and the management list. Options:

- **Owner only** (default). Hidden from the Salon list.
- **Household.** Visible according to the chat-sharing rules.
- **Open.** Shown in the Salon list with your ordinary chats.

Set the default in **Settings**, **Games & Tools**, **Autonomous Rooms**, **Default visibility**. Each room can override it on its **Autonomous Room** card (**Inherit your default**, or one of the three choices).

To see hidden rooms in the Salon list for now, open the user menu and choose **Show Autonomous Rooms**. The Salon list also shows a note when you have hidden rooms.

## Tools in an autonomous room

Characters can use any tool they could use in a normal chat, with one restriction. Tools that **destroy** data in a way you cannot undo inside Quilltap are blocked by default, because nobody is there to confirm. This includes deleting a document, a folder or a stored file, deleting a saved state value, sending a DELETE request with the curl tool, and any plugin tool that declares itself a deleter. A tool that deletes in only one of its uses stays available for its other uses: a character can still read and set state, and still send other requests with curl. Overwriting or emptying a document is not blocked. It counts as an ordinary change. The block is enforced when the tool is called.

Two settings control this:

- **Pre-authorize destructive tools** (checkbox on the room's **Autonomous Room** card) allows those tools in that room.
- **Destructive-tool policy** (**Settings**, **Games & Tools**, **Autonomous Rooms**) is a ceiling. **Always refuse** blocks destructive tools in every room, whatever the room's checkbox says (the checkbox is greyed out). **Opt in per room** lets each room's checkbox decide.

If a character deliberately calls the image-generation tool, it works as in any chat. What does not run in an autonomous room is the automatic image work: story backgrounds are not generated, and wardrobe changes do not regenerate avatars. Wardrobe state still changes; only the image is skipped.

## Refusals in an autonomous room

The Concierge (Quilltap's refusal handling; it retries a refused reply on another model) works as in a normal chat, and the room's mode (Moderated, Unmoderated or Locked) applies to every speaker. Because no one is present to answer, any step that would ask you to confirm is treated as a refusal.

## Memory

Characters form memories from autonomous rooms like any other chat. Every memory made there is marked as coming from an autonomous room, so you can tell later what a character took part in with you and what happened while you were away. The memory prompts also tell the characters not to form memories that name or address you, since you were not there.

## Settings in one place

**Settings**, **Games & Tools**, **Autonomous Rooms** (your defaults):

- **Daily token budget.** Blank by default (no daily cap).
- **Default freshness window.** 12 hours by default.
- **Default visibility.** Owner only by default.
- **Destructive-tool policy.** Opt in per room by default.

**Settings**, **Games & Tools**, **Scheduled Autonomous Rooms** is the management list described above.

## If something goes wrong

**The room did not start.** Check that it has at least two LLM-controlled characters and that each has a connection profile. A scheduled room waits for its first scheduled time; click **Start** to run it now.

If no room starts, by hand or on schedule, and the server log says that `autonomousRoomSettings` is damaged, your saved defaults cannot be used, and Quilltap will not run a room without knowing its limits. For the same reason you cannot allow a room destructive tools, or create one with them allowed, until this is fixed. Open the **Autonomous Rooms** card in Settings, change any setting to save the rest, and check the others.

**The room stopped by itself.** Look at the state in the management list. **Out of budget** means a limit was reached; click **Start** to begin a new run, after raising the limit with **Edit** if you want it to go further. **Paused** after a restart or failure means click **Resume**. **Error** means a turn failed (for example, a provider error, a model that answered with nothing, or no character able to speak); the message under the room's name gives the reason. Fix the cause, then click **Stop** and then **Start**: **Start** is greyed out until you do. A scheduled room tries again by itself at its next scheduled time.

**All my rooms paused at once.** The daily token budget was reached. It counts the tokens all your rooms used that day together. Raise or clear the budget in **Settings**, then click **Resume**, or wait for the next day. Scheduled rooms start a new run at their next scheduled time.

**The room says its use could not be counted.** It has a token limit or a spend cap, or you have set a daily token budget, and Quilltap cannot count what the room has used. Usually LLM logging is off. Open **Settings**, choose **Data & Maintenance**, open the **LLM Logging** card and turn on **Enable Logging**. Or remove those limits: clear **Max tokens** and **Spend cap** with **Edit**, and clear **Daily token budget** in **Settings**. Then click **Resume**. The run goes on where it stopped. Turns a room took earlier while logging was off are not counted.

If the Host says instead that the limits or the sums could not be read, Quilltap failed to read its settings or its logs. This can happen to a room with no limits too. Click **Resume** to try again, and restart Quilltap if the same notice comes back.

**A note says that a letter, an item or another change was not saved.** What characters do in a room is saved at the end of each turn. A document store that the change belongs in, such as a character's vault, took no changes by then: it was frozen or being converted, or its character had been archived. The change that the note names was not made. Open the Scriptorium to see which it is. Untick **Frozen** for the store, wait for the conversion to finish or rehydrate the character, and have the character try again. See [The Scriptorium: Document Stores](mount-points.md). A note about a letter can give another reason: another letter from the same sender arrived at the same moment under the same file name. Have the character send it again.

**A character keeps getting refused.** Check the room's mode and the character's connection profile. See [the Concierge](the-concierge.md).

**The room is missing from the Salon list.** That is the default visibility. Use **Show Autonomous Rooms** in the user menu, or the toolbar badge.

**It used more money than I expected.** A room with no limits runs until you stop it, and a limit can be overshot by a turn or so. The **Spend cap (USD, optional)** is an estimate: it does not count background helpers, and it cannot stop a run on a model Quilltap has no price for. Set **Max turns**, **Max tokens** or **Max wall-clock (min)** on every room as well, and set a **Daily token budget** as a second safety net. Pause a runaway room with the pause button on its toolbar badge, or pause or stop it from the management list.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=autonomous-rooms")`

`help_navigate(url: "/settings?section=autonomous-room-schedules")`

## Related Pages

- [Turn Skipping](turn-skipping.md) — characters may pass a turn; in a run, a pass still uses one turn of the budget
- [Chat Turn Manager](chat-turn-manager.md) — how the next speaker is chosen
- [The Concierge](the-concierge.md) — refusal handling and chat modes
- [Salon Host Introductions](salon-host-introductions.md) — the Host's other messages
- [LLM Logs](system-llm-logs.md) — the record that token and spending limits are counted from
