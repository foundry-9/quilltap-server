---
url: /settings?section=tasks-queue
---

# Managing Tasks

> **[Open this page in Quilltap](/settings?section=tasks-queue)**

Quilltap does a lot of its work in the background so that the chat stays responsive. Making memories from a conversation, writing a chat title, building a story background, and indexing documents for search are all background tasks. The **Tasks Queue** card shows what is waiting and what is running, and lets you pause, delete or throttle that work.

You do not need to watch the queue for Quilltap to work. Open it when something seems slow, when a title or image never arrived, or when you want to confirm that a large job has finished.

## Open the Tasks Queue

1. Choose **Settings** on the rail.
2. Open the **Data & Maintenance** group.
3. Open the **Tasks Queue** card.

You can also click one of the activity chips in the page toolbar (see "The activity chips in the toolbar" below). That opens this card with its list filtered to the chip's kind of work. The **Open Tasks Queue** button on a "queued" notice does the same for the kind of task it queued.

If any background task has failed, a chip on the Settings page says so and takes you to this card.

## What the card shows

At the top of the card are three totals and a row of counts:

- **Active Jobs**: how many tasks are running, waiting, paused, or failed and due for another try.
- **Est. Tokens**: a rough estimate of how many tokens (the units of text a model reads and writes) the listed tasks will use. Tasks that do not call a language model, such as indexing or image generation, count as zero.
- **Completed**: how many tasks have finished and are still on record.
- A line of counts: **processing**, **pending**, **failed**, and, when there are any, **paused** and **dead**.

Below that, **Queue Items** lists each active task with its name (for example Memory Extraction, Title Update or Story Background), a station badge, the character it concerns if any, how many attempts it has used out of its maximum, when it is scheduled, and a rough token estimate. A task that has an error shows the error in red. The error is cleared once a later attempt succeeds.

The list shows only tasks that are running, pending, paused, or failed with attempts left. Finished tasks are counted in the **Completed** total but are not listed. A task that has failed all its attempts, or was given up for another reason (see "Task statuses" below), is **dead**: it is counted but not listed, and it is removed from the record after 30 days. Completed tasks are removed after 7 days.

When a full re-embedding starts (for example, after you choose a different embedding profile, including in the setup wizard), embedding tasks left over from the earlier run are removed rather than marked dead. The new run queues the same items again, so nothing is lost.

The list scrolls inside the card. The card keeps itself current without a refresh; see "How the card stays current" below.

## Filter the list by kind of work

The **Kind of work** menu beside the **Queue Items** heading narrows the list to one kind of task. The choices are **All** and the five kinds the toolbar chips count: **Memory**, **Indexing**, **Summaries**, **Content checks** and **Images**. The menu always shows which kind is chosen.

- The card opens with **All** chosen when you open it from Settings. It opens with a kind chosen when you get there from a toolbar chip or a notice's **Open Tasks Queue** button.
- Choose **All** to see every task again.
- Log cleanup and autonomous room turns belong to none of the five kinds, so they appear only under **All**.
- The filter changes only the list. The totals and the line of counts above it are always for the whole queue.

If nothing of the chosen kind is waiting, the card says so and tells you how many other tasks are listed under **All**.

## Task statuses

| Status | Meaning |
|---|---|
| Processing | The task is running now. |
| Pending | The task is waiting for a free slot. |
| Failed | The task hit an error and will be tried again after a delay, until it runs out of attempts. |
| Paused | You paused it. It will not run until you resume it. |
| Dead | The task failed on every attempt, was replaced by a newer request for the same thing after it failed, or could not be read by this version of Quilltap. It is counted but no longer listed. |

Most tasks get three attempts. A few tasks that would cause duplicate work if repeated get only one.

## Set how many tasks run at once

The **Simultaneous Labours** slider at the top of the card sets how many background tasks may run at the same moment, across every kind of task.

- The range is 1 to 32. The default is 4.
- Drag the slider and release. The new limit takes effect within a moment, with no restart, and is remembered across restarts.
- Lower it to 1 if your model provider rejects parallel requests or your computer struggles. Raise it if you have a fast local model or a provider that handles many requests at once.
- A task that has already started is never pushed out to make room for a more important one. If every slot is busy when a chat needs a title, the title waits for the first slot to free up.

## The order tasks run in

Quilltap does not run tasks in the order they were queued. Each task belongs to one of four stations, and a free slot always goes to the highest station that has anything waiting. Within a station, the oldest task goes first. Each task shows its station as a small badge; hover over the badge for a description. The list is sorted in the order the work will be taken up.

| Station | What waits there |
|---|---|
| **Front of House** | Titles, story backgrounds and portraits, scene tracking, summaries and Concierge checks: whatever the chat is waiting to show you. Runs first. |
| **The Card Catalogue** | Rendering conversations and indexing document stores so they can be searched. Runs second. |
| **The Parlour** | Autonomous rooms' own turns, and the memories made from a turn just played. Runs after the two above. |
| **The Cellar** | Rebuilds, tidying, the daily upkeep of the Commonplace Book (a character's long-term memory), and other long jobs. Runs only when nothing else is waiting. |

You cannot move a task to a different station. Three results follow:

- A new chat's title and backdrop are not stuck behind a long list of memory tasks.
- Cellar work waits as long as the stations above it are busy. On a busy instance, such as one running as many autonomous rooms as there are slots, a memory rebuild can wait a long time. The toolbar chips **Mem** or **Emb** stay lit during the wait. Raise **Simultaneous Labours** or try again at a quieter time.
- The first indexing of a large document store holds up the Parlour until it is done, because the Card Catalogue ranks higher.

Some tasks also wait for each other. Two tasks that would change the same thing, such as two portraits of one character in the same chat, two backdrops for one chat, or two turns of one autonomous room, run one after the other, even when slots are free. The later one stays **Pending** until the earlier one is finished, so the result you end up with is the one asked for last.

## Pause, resume and delete a task

Each row has small icon buttons.

- **Pause** (pause icon): appears on pending and failed tasks. A paused task stays in the list and does not run. You cannot pause a task that is already running.
- **Resume** (play icon): appears on paused tasks and puts them back in line.
- **View Details** (eye icon): opens the **Job Details** dialog with the status, station, attempts, schedule, last error, and the job's parameters.
- **Delete** (trash icon): removes the task. Quilltap asks first, because a deleted task cannot be restored; click **Delete task** in the confirmation. The **Delete Job** button in the **Job Details** dialog asks the same question. You cannot delete a task while it is running.

Deleting a task discards the work it would have done. For example, deleting a memory task means that batch of messages does not produce memories unless you regenerate them later. See [Memory Maintenance](memory-maintenance.md) and [Memory Regeneration](memory-regenerate.md).

Some avatar-refresh tasks are held until a chat's next turn. Those show **Waiting for the next turn** instead of a time and as their status in **Job Details**. This is normal. A held task is counted in **Active Jobs** but not in **pending**, and it has no Pause button. Delete it if you do not want the new portrait.

Deleting a chat also deletes its tasks that have not started, including held and paused ones. A task that is already running is left to end.

Embedding tasks (the ones that build search data) are held when their embedding profile's provider needs an API key and the profile has none, or its key is switched off. This happens most often after restoring a backup on another computer, because backups do not include keys. Those tasks show **Waiting for an API key**. They do not run, fail or use up their attempts. Add a key for the provider on the **API Keys** page in **Settings**, choose a key in the embedding profile, or switch the key on, and they start on their own. See [Backup & Restore](system-backup-restore.md).

## Start Queue and Stop Queue

The row of buttons under the slider has **Refresh**, **Start Queue** and **Stop Queue**, plus a status light reading **Queue Running** or **Queue Stopped**.

- **Stop Queue** shuts down the background worker. Nothing new starts. Tasks that are mid-run get a few seconds to finish. Any that do not finish are stopped and counted as a failed attempt, so they are retried once the queue is running again. Quitting or restarting Quilltap does the same: a task cut off by the shutdown is retried after the next start, as long as it has attempts left. So is a task that was running when Quilltap crashed or the computer lost power. The queue stays stopped until you click **Start Queue** or a new task is queued. It is greyed out while the queue is stopped or when there are no active tasks.
- **Start Queue** starts the worker again. It is greyed out while the queue is running or when there are no active tasks.
- Quilltap also starts the worker on its own when something new is queued, so you rarely need these buttons. Use **Start Queue** if the status light says **Queue Stopped** and tasks are piling up.

## When a task times out

Several small background jobs work by sending a short question to your cheap LLM (the inexpensive model you chose for housekeeping work) and waiting for the answer. These include memory extraction, scene tracking, chat titles, summaries and story backgrounds.

Quilltap reads the answer as it arrives and watches for silence, not for total time. A long answer is not cut off while the model is still sending it, and that includes a model that reasons before it answers. A task times out when:

- no part of the answer arrives within about 90 seconds (longer for a model running on your own computer), or
- the answer starts and then stops arriving for 60 seconds.

When that happens:

1. Quilltap opens a fresh connection and asks again right away. Usually this works and you never notice.
2. If the second try also times out, Quilltap tries the profile's fallback, if it has one. See [Connection Profiles](connection-profiles.md).
3. If nothing answers, the task is marked **Failed** with an error such as `Cheap LLM task "scene-state-tracking" timed out`. It is then retried after a delay. If it uses up all its attempts, it becomes dead.

A task that writes a turn's memories also fails when the model does answer but the answer cannot be used: it was cut off, it was empty, or it was not in the form Quilltap asked for. The error then says `got an answer that was cut off, empty or not in the form it asked for`. No memories are saved from that try, so nothing is saved twice. The last attempt is different: it keeps the memories the model did finish, if there are any, and the task then counts as completed. That turn is not read again on its own. If you see this error often, choose another cheap model. If the answers are being cut off, also run **Auto-Configure** on the connection profile the chat uses, and save it. The length Quilltap allows for these answers comes from the output limit it knows for that profile, not from the **Max Tokens** box.

An answer that is still arriving after 10 minutes is abandoned. Quilltap does not ask the same model again in that case, because the same request would take just as long. It goes straight to the fallback.

A few of these jobs run while you wait for a reply, such as the memory recap. Those keep a fixed limit of 45 to 75 seconds and are not asked twice, so a slow model cannot hold up your chat.

A refusal that the provider reports as one (it says that its content filter stopped the answer, or it returns a refusal error) is not treated this way, and neither is a provider that answers with nothing but an authentication error. Those would fail the same way on every retry, so the task finishes quietly instead of retrying. A model can also write its refusal as ordinary text, such as "I'm sorry, I can't help with that." For a task that writes a turn's memories, that is an answer that is not in the form Quilltap asked for, so the task fails and is retried as described above. If your cheap model does this often, choose a different one. For tasks other than memory tasks, the same goes for a reply Quilltap cannot read. This is only about the cheap LLM: when your embedding provider refuses its API key, the task that saves new memories is marked **Failed** and retried.

**Danger Classification** is an exception: it fails and is retried after a refusal, an authentication error, a missing API key or a reply Quilltap cannot read, because a check that failed must not count as "safe". When it runs out of attempts, the chat is checked again later, less and less often. Setting a chat back to **Moderated** removes its Danger Classification tasks from the list, including one that is running. See [The Concierge](the-concierge.md).

Memory extraction handles a turn as a single unit. If one character's pass times out, or its answer cannot be used, nothing from the turn is saved and the whole turn is run again, until the last attempt, so you do not get duplicate memories. The same happens when your embedding provider is down or does not answer: nothing from the turn is saved, and the task is marked **Failed** with an error that says the new memories could not be embedded. It is retried after a delay. On its last attempt it saves the memories that could be embedded, if there are any.

The memories of a closed scene and of an established fact need no cheap LLM, only your embedding provider. When it does not answer, the memories that could be saved are kept, the task is marked **Failed**, and each retry saves only the ones still missing. See [Closing a Scene](scene-closing.md) and [Deus Ex Machina](deus-ex-machina.md).

Several failed tasks in a row mean that one of two providers is not keeping up. The task's last error says which:

- An error that says a cheap LLM task timed out, or that it `got an answer that was cut off, empty or not in the form it asked for`, is about your cheap LLM. Check the connection profile you use for it; see [Connection Profiles](connection-profiles.md).
- An error that says new memories could not be embedded is about your embedding provider. Check your default embedding profile; see [Embedding Profiles](embedding-profiles.md).

## How the card stays current

Quilltap keeps a live connection between the server and every open window. When a task is added, started, finished or removed, the card updates at once.

**Fallback polling (5s)** is a checkbox in the card's button row. If the live connection drops, for example after a server restart, a network interruption or a closed laptop lid, this setting makes the card ask the server for fresh numbers every five seconds until the connection returns. With it off, the card simply waits for the connection. Either way, the numbers are correct once the connection is back. If a readout looks stuck, reload the page.

Relative times such as "4m ago" update together once a minute, on the minute. They do not depend on the live connection.

## The activity chips in the toolbar

A small group of chips in the page toolbar, visible on every screen, shows how much background work is in progress without opening Settings. Each chip shows a short label and a count of the work running now. Hover over a chip, or move to it with the Tab key, to see its full name, its counts and a description.

| Chip | Full name | What it counts |
|---|---|---|
| **Mem** | Memory | Memory work: extracting, regenerating, consolidating and tidying memories. |
| **Emb** | Indexing | Embedding work: indexing and refitting, and the lookups made to answer a search. An embedding is a list of numbers that lets Quilltap search by meaning. |
| **Sum** | Summaries | Summaries, titles, scene tracking and rendering conversations: the quiet work after a turn. |
| **Dgr** | Content checks | The Concierge checking content (see [The Concierge](the-concierge.md)). |
| **Img** | Images | Images from start to finish: reading an image with a vision model, deciding what a picture should show, writing the prompt, waiting for the provider, and saving the result. |

A chip counts the whole job, not only its queued part. An image a character requests lights **Img** from the moment its prompt is being worked out until the picture is saved or has failed. If the Concierge is consulted on the way, **Dgr** also ticks up and back down. Two items of one kind at once show as 2.

A chip at rest is dimmed. If work starts and finishes between two updates, the chip gives a brief double-blink so you know something went through.

Some work is not counted here: routine housekeeping Quilltap does on its own, and autonomous rooms, which have their own badges. See [Autonomous Rooms](autonomous-rooms.md).

### Click a chip to see its tasks

Each chip is a button. Click it, or press Enter or Space when it has keyboard focus, to open this card with the list filtered to that chip's kind. Your open chats stay as they are: the Settings tab opens beside them.

A screen reader reads each chip by its full name and counts, for example "Memory: 2 running, 1 failed", or "Memory: nothing running" when the chip is at rest.

### When a chip shows a failure

A chip with a thin red outline and a warning icon after its count has at least one failed task of its kind. A failed task hit an error and will be tried again after a delay (status **Failed**). The tooltip says how many have failed. Click the chip to see them in the list, then open **View Details** on a failed task to read its last error.

The warning goes away when the failed tasks succeed on a later try, when you delete them, or when they run out of attempts. A task that has run out of attempts is dead: it is no longer listed, and it does not show on a chip. The **dead** count above the list still includes it. A held task, waiting for a chat's next turn or for an API key, is neither running nor failed, so it does not show on a chip either.

## Common questions

**A task has been pending for a long time.**
Check the station badge. Tasks in The Cellar wait until the stations above them are empty. Also check **Simultaneous Labours**: if it is 1 and a long task is running, everything else waits. Finally, check that the status light reads **Queue Running**.

**A title, summary or story background never appeared.**
Look for a failed task of that kind. Open **View Details** and read the last error. A timeout or a rejected key usually points at your cheap LLM or image provider. Fix the connection profile; the task retries on its own while it has attempts left.

**A toolbar chip shows a warning icon.**
At least one task of that kind failed and is waiting to be tried again. Click the chip to see the failed tasks, and open **View Details** to read the error. The icon goes away once those tasks succeed, are deleted, or run out of attempts.

**A task is marked Failed but nothing seems to be happening.**
Failed tasks retry after a delay that grows with each attempt. The **scheduled** time on the row shows when the next try is due. A task that has used all its attempts becomes dead and leaves the list.

**I cannot find a task I know I ran.**
Finished tasks are not listed. They count toward **Completed** for seven days.

**Pause is missing on a task.**
Only pending and failed tasks can be paused. A running task cannot be paused or deleted. Wait for it to finish.

**The queue says Queue Stopped.**
Choose **Start Queue**. If it stops again right away, check the Almanack and the logs; see [The Almanack](the-almanack.md).

**Importing or regenerating is taking very long.**
Large imports and memory rebuilds are slow by nature, and they run in The Cellar, behind everything else. Leave them running unless a task shows a repeated error.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings?section=tasks-queue")`

## Related Pages

- [System Tools](system-tools.md) — overview of the Data & Maintenance group
- [Import & Export Data](system-import-export.md) — large imports run as background tasks
- [Backup & Restore](system-backup-restore.md) — backup and restore operations
- [Memory Maintenance](memory-maintenance.md) — the memory upkeep that runs in The Cellar
- [The Almanack](the-almanack.md) — a system report with background-job counts and recent errors
