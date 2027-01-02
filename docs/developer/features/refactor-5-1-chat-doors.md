# Refactor 5.1 — Chat doors: lines, seats, turns and the chat row

**Status:** In progress. Proposed 2026-12-28, written against HEAD abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Spec S7 of the [5.1 refactor set](refactor-5-1.md); the order of work is in the [runbook](refactor-5-1-runbook.md). It gives four things one owner each: a stored line of the transcript, a seat, the record of whose turn it is, and the chat row. Fixes 44 bugs (§4).

Names, not line numbers, say where things are. Find each site by name before editing.

## 1. The problem

**The chat has two write primitives and neither knows what the write means.** `chats.update` patches any column and `chats.updateMessage` patches any field of a line. So every rule about a change is kept by the callers: which copies go stale, whether the value is still current, whose turn it was, whether this text is a reply at all. Each caller knows part of the rule.

Counted on HEAD over `lib/` and `server/`, tests left out, by walking the TypeScript syntax tree for calls on a `chats` repository:

| What | Count |
|---|---|
| `chats.update` | 100 calls in 60 files, plus 8 `ctx.update` calls inside the repository's own ops files |
| `chats.addMessage` | 53 calls in 34 files |
| `chats.updateMessage` | 14 calls in 10 files |
| `chats.deleteMessagesByIds` | 6 calls in 6 files |
| `chats.update(id, {})`, commented "Update chat's updatedAt timestamp" | 5 calls. `ChatsRepository.update` keeps the old `updatedAt` unless the patch names it, so each one rewrites the row and changes nothing |
| Participant writers (`addParticipant` 2, `updateParticipant` 6, `removeParticipant` 1, `setParticipantStatus` 3) | 12 calls in 5 files |
| Fields in `ChatMetadataBaseSchema` | 111 (counted by script over the schema block) |
| Message literals that set a Staff `systemSender` | 22 in 14 modules under `lib/`, and 2 in route actions |

Six faults follow from this.

1. **A line can change without its copies being told.** Four things are made from a line: the memories, the running summary, the search chunks and the stored pre-compression. `triggerConversationRender` has 7 callers outside its own file and `invalidateContextSummaryIfMessageCovered` has 5. Search and Replace and Rename do not touch the summary. "The memories of this line" has three definitions: the whole turn (edit, regenerate), the exact id without those that outlive the line (re-attribute), and the exact id with everything (delete).
2. **A seat has four ways in and three ways out.** The rules (last seat, take-over overlay, pending informs, the arrival) are in one route action, `handleRemoveParticipantAction`, and in `seatArrival`. The siblings hold parts of them.
3. **Turn-taking is a side effect of inserting a row.** `addMessage` works out from the row's shape whose turn it was. So an empty Courier placeholder takes a turn, a cancel never gives it back, and an import has to repair what its own replay did (`archivedRotationOf`).
4. **Replaying a transcript goes through the "somebody just spoke" primitive.** Each message row makes `addMessage` read, decode and validate the whole chat to count it. A chat of N rows costs N²/2 decodes on the server's one thread, and nothing in the loop yields.
5. **A turn ends on the chat as it was before the model spoke.** `finalizeMessageResponse`, `calculateNextSpeaker` and the recovery return hold the chat read at the start. Fields have been re-read one at a time as bugs were found. `isPaused` and `participants` have not.
6. **A change to the room does not ask whether a turn is running.** `runRoomChange` was built for this and has one caller, `lib/disguises/wear.ts`.

A seventh is the same fault in the Staff's rows. A private row is `string[] | null`, and an empty or missing list is stored as "everyone" (`host`, `librarian`, `prospero`, `aurora`, `pascal`, `commonplace`, `suparna` and `carina` writers).

**Filed issues this explains.** Copies not told: #918, #954, #1015, #1018, #1078, #1093. Seats: #246, #671, #687, #688, #689, #1024. The replay: #454, #989. A room changed under a turn: #452. A true name shown: #930. Each fixed one caller.

## 2. Goal

- One function for each change to a stored line. The copies made from the line follow by event (S6), and its memories by one rule.
- One module for seats. The repository itself refuses a second seat for one character and an empty room.
- One function that files a character's reply, whatever its source.
- Turns are recorded by name. Inserting a row records nothing unless told to.
- The columns of the chat row that code computes from the row are written only by named mutations that read and write in one step. `chats.update` refuses them.
- Everyone who changes a room says what happens if a turn is running.
- A turn closes on the chat as it is then.
- One door for a Staff row, whose audience cannot be left out.
- One resolver for the model that a by-hand chat job uses.
- A transcript of any length is replayed in linear time, in batches, with its dates.

## 3. Non-goals

- Making repository reads and writes throw by default: S1. The early phases here use `withStrictRepositoryFailures` at the one call.
- The base primitives `mutate`, `updateIf` and deltas (S2.P5); `decideProposal` (S2.P6); equipped outfit and inventory, avatar maps, tags, `state`, and the settings patch: S2. This spec uses the primitives for the columns in §5.4.
- The transaction door and typed table layer: S3. S3.P16 owns the synchronous cores that put a line and the chat's counters in one transaction; the line door is shaped on them and opens no transaction of its own. The replay door comes before S3's unit of work and uses `runAtomicallyOnMainDb` until S3.P12 replaces that function.
- Moving autonomous-room turns into the server process: S4.P17 (D5).
- The body parser, the error mapping, and saves that carry the value they were made from: S5 (D7). `editLine` takes the expected text, which S5.P25 passes; S5.P33 gives `changeScenario` the same. Checking every id of a chat `PUT` before anything is saved: S5.P2.
- Change events, the per-chat lines version, the source stamp on a stored copy, the search render and the withdrawal of the running summary after a changed line, and the stale pre-compression after an edit: S6. S6.P18 lands before the line door. §5.2 says how the two meet.
- The compiled identity stack: S6 stops reading it (S6.P5) and drops its column (S6.P23). It gets no door here.
- The rows a chat delete takes, in one transaction: S11.P2, and later `deleteEntity('chat')`, S11.P18. Sweeping message rows already stored without a chat, and the foreign key on `chat_messages.chatId`: S11.P25. What a character delete takes with it: S11.
- Whether an answer was cut off, refused or empty, and the notice for it: S12. `fileReply` takes a judged reply once S12.P13 and S12.P14 are there.
- Counting a chat's lines in SQL (S13.P3), transcript reads that load less, and an index on `memories.sourceMessageId` (S13.P27, only if S7.P14's measurement asks for it): S13.
- The dates and the search render of an imported chat (S14.P3), what a failed SillyTavern import leaves (S14.P4), what travels in a bundle, tags by name, and the arrival descriptor for each kind of row: S14.
- A sub-order among the files of `lib/chat`.
- No migration. No schema change. No plugin, SDK or CLI change.

## 4. Known state

Every item below was found by reading the code twice, by two readers. None was reproduced. Each gets a failing test before its fix. If that test passes on HEAD the item is struck here and not fixed.

Facts the design rests on, checked on HEAD:

- `better-sqlite3` is synchronous. A handler that awaits only database calls does not let another request in. The real gaps are a body read, a model call, file I/O and a person's own time.
- In the job child a write is buffered and the parent replays it. `updateMessage` and the like answer nothing useful there.
- `safeQuery` with a fallback rethrows inside `withStrictRepositoryFailures`. Without the scope, `updateMessage` answers `null` and `deleteMessagesByIds` answers `0` for a failed write.
- `chat_messages.chatId` has no foreign key.
- `transcriptVersion` is not in the chat schema and moves only by an increment. A chat created again under its old id starts from 0.
- `memories.sourceMessageId` has no index (DDL.md).
- `lib/chat` and `lib/services` are orchestration. `lib/disguises`, `lib/files`, `lib/characters`, `lib/inventory`, `lib/llm` and `lib/themes` are domain and may not import them, beyond entries already in `architecture/baseline.json`.

### Items

| Id | Severity | Title | Site | Basis | Phase |
|---|---|---|---|---|---|
| L114 (#1315) | high | Restoring or importing a long chat takes quadratic time and freezes the server | `lib/database/repositories/chats-messages.ops.ts` `addMessage` | traced | S7.P12 |
| L115 (what was left: #1609) | medium | A pasted Courier reply can be lost and still be reported as filed | `server/routes/v1/chats/[id]/messages/[messageId]/route.ts` `handleResolveExternalTurn` | struck as read: S1.P12 made the write throw; see §9 | S7.P2 |
| L116 (#1228) | medium | An overwrite import of a chat open in a tab leaves the tab on the old transcript | `lib/import/quilltap-import/import-entities.ts` `importChats` | traced | S7.P11 |
| L117 (#1622) | medium | Character-voiced announcements name disguised characters by their real names | `lib/services/announcer/audience.ts` `resolveAnnouncementAudience`; `character-voiced.ts` `buildRoster` | traced | S7.P7 |
| L118 (#1632) | medium | A storyteller round whose last speaker passed or failed gets no memories, summary or scene tracking | `lib/services/chat-message/orchestrator.service.ts` (round run); `lib/storyteller/round.service.ts` `runStorytellerRound` | traced | S7.P9 |
| L119 (#1577) | medium | Pausing a room mid-turn lets a disguise change land under a turn still being written | `lib/disguises/wear.ts` `loadRoom` | traced | S7.P5 |
| L120 | medium | Taking a character in a running room leaves the old turn to post into the new ordinary chat | `lib/services/chat-message/autonomous-room.service.ts` `convertAutonomousRoomForOperator` | traced | S7.P28 |
| L121 | medium | A daily-cap pause after a turn is counted against the room's time budget | `lib/background-jobs/handlers/autonomous-room-turn.ts` (end-of-run check) | traced | S7.P4 (#1567) |
| L122 (#1580) | medium | Deleting a message reports success when the delete failed, after its memories were removed | `server/routes/v1/messages/[id]/route.ts` `DELETE` | traced | S7.P1 |
| L123 | medium | A restarted autonomous run can inherit the old run's counters | `lib/background-jobs/handlers/autonomous-room-turn.ts` (bookkeeping) | traced | S7.P19 |
| L124 | medium | Bulk Replace blocks the server on a long chat | `server/routes/v1/chats/[id]/actions/bulk.ts` `handleBulkReattribute` | traced | S7.P14 |
| L125 (#1641) | medium | Automatic naming by hand ignores the uncensored route | `server/routes/v1/chats/[id]/actions/title.ts` `handleRegenerateTitle` | traced | S7.P10 |
| L126 (#1642) | medium | Re-extract Memories answers "queued" when the character's profile no longer exists | `server/routes/v1/chats/[id]/actions/memories.ts` `prepareExtraction`; `lib/memory/extraction/context.ts` `pickExtractionConnectionProfileId` | traced | S7.P10 |
| L127 (#1342) | medium | Turning on character avatars draws and pays for characters who have left | `server/routes/v1/chats/[id]/actions/toggle-avatar-generation.ts` `handleToggleAvatarGeneration` | traced | S7.P6 |
| L128 | medium | A newcomer can take a turn before being dressed, prepared and welcomed | `server/routes/v1/chats/[id]/actions/participants.ts` `handleAddParticipantAction` | traced | S7.P21 |
| L129 (#1606) | medium | A pasted Courier reply keeps its name tag and lines written for other characters | `messages/[messageId]/route.ts` `handleResolveExternalTurn` | traced | S7.P2 |
| L130 (#1581) | medium | Deleting an earlier line of a turn never mentions the memories it fed | `messages/[id]/route.ts` `DELETE` | traced | S7.P1 |
| L131 (#1623) | medium | Recalled conversations are posted to the whole room when one model character is present | `lib/services/commonplace-notifications/relevant-conversations-refresh.ts` `refreshRelevantConversationsOnFold` | traced | S7.P7 |
| L132 (#1624) | medium | A whispered Carina question is answered in public when the asker has no seat | `lib/services/carina/writer.ts` `postCarinaResponse`; `prospero-notifications/writer.ts` `postProsperoCarinaError` | traced | S7.P7 |
| L133 (#1343) | medium | The notice that a room became an ordinary chat gives a disguised character's real name | `actions/participants.ts` `announceRoomConverted` | traced | S7.P6 |
| L134 | medium | Courier delta mode never shows lines added while a turn was parked | `lib/services/chat-message/courier-transport.service.ts` `buildCourierDeltaEvents` | traced | S7.P3 (#1538) |
| L135 | medium | Regenerating brings back a line deleted meanwhile, or restores its old speaker | `lib/services/chat-message/regenerate-swipe.service.ts` `regenerateMessageAsSwipe` | traced | S7.P23 |
| L136 (#1582) | medium | Deleting a message with its memories also deletes keystones, scene memories and whole-stretch episodes stamped with it | `messages/[id]/route.ts` `DELETE` | traced; the wanted behavior is settled in §8 | S7.P1 |
| L137 | medium | Replacing text in a chat, or renaming a character, leaves the running summary with the old words | `lib/search-replace/replace-chat-messages.ts` `replaceInChatMessages` | traced | S7.P15 |
| L138 | medium | Deleting a conversation while a reply is being written leaves the reply stored with no chat | `server/routes/v1/chats/[id]/handlers/delete.ts` `handleDeleteChat` and three siblings | traced | S7.P27 |
| L139 (#1583) | medium | "Delete and regenerate" on a message deletes the memories and regenerates none | `messages/[id]/route.ts` `DELETE` | traced | S7.P1 |
| L140 | low | The same character can be seated twice, by adding or by merging | `lib/database/repositories/chats-participants.ops.ts` `addParticipant`; `lib/chat/apply-chat-merge.ts` | traced | S7.P20 |
| L141 (#1619) | low | Giving an object to a name two characters share silently picks the first | `lib/inventory/give.ts` (receiver resolution); the same loop in `lib/tools/handlers/wardrobe-create-handler.ts` | traced | S7.P8 |
| L142 | low | A pause pressed during the turn that spends the budget is overwritten | `autonomous-room-turn.ts` (end-of-run check) | traced | S7.P4 (#1568) |
| L143 | low | Skipping a turn writes back the turn order read at the start of the request | `actions/turn.ts` `handleTurnAction` | traced | S7.P16 |
| L144 | low | A chat renamed by hand during a room's summary fold gets the automatic title back | `lib/chat/auto-title.ts` `applyAutoTitle` | traced | S7.P18 |
| L145 (#1620) | low | Removing a chat from project A also takes it out of project B | `server/routes/v1/projects/[id]/actions/chats.ts` `handleRemoveChat` | traced | S7.P8 |
| L146 (#1344) | low | Merging a conversation seats an archived character as active | `lib/chat/apply-chat-merge.ts` `applyChatMerge` | traced | S7.P6 |
| L147 (#1345) | low | A returning character's connection profile is not checked | `actions/participants.ts` `handleAddParticipantAction` | traced | S7.P6 |
| L148 (#1607) | low | A Courier turn that fails after the reply is saved stays paused, and the retry is refused | `messages/[messageId]/route.ts` `handleResolveExternalTurn` | traced | S7.P2 |
| L149 | low | A pause that arrives as a run ends reopens the finished run | `autonomous-room.service.ts` `pauseAutonomousRoom` | traced | S7.P4 (#1569) |
| L150 (#1643) | low | Regenerate all memories uses the first connection profile it reads, not the default one | `server/routes/v1/memories/route.ts` `handleRegenerateAll` | traced | S7.P10 |
| L151 | low | Characters answering at once in a storyteller round overwrite each other's recall record and scene cache | `lib/memory/recall/deliver.ts` `deliverRecall`; `lib/chat/context/turn-scene-state.ts` | traced | S7.P17 |
| L152 | low | Re-attribution retires a line's memories even when the line was not moved | `actions/bulk.ts`; `messages/[id]/route.ts` `handleReattributeAction` | traced | S7.P14 |
| L153 | low | Pausing a paused room charges the earlier pause to its time budget | `autonomous-room.service.ts` `pauseAutonomousRoom` | traced | S7.P4 (#1570) |
| L154 (#1633) | low | Resume pressed during a reply in a paused room is ignored | `message-finalizer.service.ts` `finalizeMessageResponse` | traced | S7.P9 |
| L155 | low | Cancelling a parked Courier turn leaves the character's turn spent | `messages/[messageId]/route.ts` `handleCancelExternalTurn` | traced | S7.P24 |
| L156 | low | Two other ways of removing a character skip the rules and clean-up of removal, and one way back skips the arrival | `server/routes/v1/chats/[id]/helpers.ts` `handleParticipantUpdate`, `processChatUpdates` | traced | S7.P20 |
| L157 (#1608) | low | A pasted Courier reply forms no memories when the seat's profile has been deleted | `messages/[messageId]/route.ts` `handleResolveExternalTurn` | traced | S7.P2 |
| L353 (#1272) | low | A chat opened while Continue Elsewhere is still copying its messages gets its opening in the middle of them | `lib/chat/opening/cast.ts` `castChat`; `lib/chat/opening/run.ts` `runOpening` | reproduced | S7.P33 |
| L354 (#1273) | low | A chat deleted while an import is filling it is still reported as imported, and the import goes on writing for it | `lib/import/quilltap-import/import-entities.ts` `importChats`; `lib/backup/restore/restore.ts` | reproduced | S7.P33 |
| L355 (#1274) | low | A tab still open on a deleted chat stays on the old messages after a restore brings that chat back | `web/src/app/surfaces/salon/chat-data.ts` `SalonChatData` | reproduced | S7.P33 |
| L356 (#1275) | low | A chat left open in a tab stops updating after the chat is deleted and a later Replace restore brings it back | `lib/database/repositories/chats-transcript.ops.ts` `settleChatRow` | reproduced | S7.P33 |
| L437 (#1330) | low | A chat deleted during a restore, after its own messages are in, still leaves its open documents behind and a warning for each attached row | `lib/backup/restore/restore.ts` `restoreArchive` | reproduced | S7.P37 |

### Further candidates, not verified

These came up in the same reading. No second reader checked them. The phase named looks at each: it is proved by a test and fixed, or struck.

| Candidate | Site | Looked at in | Basis |
|---|---|---|---|
| A failed transcript read inside `addMessage` stores `messageCount: 0` | `chats-messages.ops.ts` `addMessage`, `deleteMessagesByIds` | S13.P3 (it closes L259) | unverified |
| The one-turn flags `requestFullContextOnNextMessage` and `forceToolsOnNextMessage` are cleared before the model call, so a failed turn uses them up | `turn-preparation.service.ts`, `turn-tools.service.ts` | S7.P25 | unverified |
| The avatar switch flips the stored value, so a repeated request undoes it | `toggle-avatar-generation.ts` | S7.P6 (the wanted value is taken); S5.P17 (it is required and the page sends it) | shown by S7.P6's test; the page still sends no value |
| "Use automatic naming" overrules a rename typed while the model was answering | `title.ts` | S7.P18 | unverified |
| Handing a seat back with a new profile posts no notice of the change of model | `actions/participants.ts` `handleStopImpersonate` | S7.P20 | unverified |
| The chat `PUT` saves the template and the image profile before it finds that the project is missing | `helpers.ts` `processChatUpdates` | S5.P2 (it closes L089) | unverified |
| Cancel Inform decides that nobody has read it before it deletes | `actions/inform.ts` `handleCancelInform` | S7.P13 | unverified |
| Deleting a stored file writes a note into messages and queues no render | `lib/files/dissociate-stored-file.ts` | S7.P13 (writer); S6.P18 (refresh) | unverified |
| `setTurnMode` moves `updatedAt`, against the repository's own rule | `chats.repository.ts` `setTurnMode` | S7.P18 | unverified |
| A compiled identity stack made while every chat is being recompiled is lost, because the map is written whole | `lib/services/system-prompt-compiler/` | nowhere: it falls away when S6.P5 stops reading the map | unverified |
| A public Carina answer from a seated character counts as that seat's turn | `turn-manager/state.ts` `turnTakenBy` | S7.P24 | unverified |

## 5. Design

### 5.1 The files

| File | Layer | Holds |
|---|---|---|
| `lib/chat/lines/*.ts` (new) | orchestration | the line door (§5.2), `fileReply` (§5.3), `replayTranscript` (§5.5) |
| `lib/chat/seats/*.ts` (new) | orchestration | the seats module (§5.6) |
| `lib/chat/turn-control.ts` | orchestration | `changeRoom` in place of `runRoomChange` (§5.7) |
| `lib/chat/chat-now.ts` (new) | orchestration | `ChatNow` (§5.8) |
| `lib/chat/delete-conversation.ts` (new) | orchestration | `withRunStopped`, and `deleteConversation` until S11.P18 (§5.9) |
| `lib/calliope/delete-theme-draft.ts` (new) | orchestration | deleting a theme draft with its conversations (§5.9) |
| `lib/schemas/turn-cycle.ts` (new) | data | the pure turn arithmetic, moved out of `lib/chat/turn-manager/state.ts` |
| `lib/database/repositories/chats-row.ops.ts` (new) | data | the named mutations (§5.4) |
| `lib/database/repositories/chat-columns.ts` (begun by S6.P11) | data | gains the owning group of each column (§5.4) |
| `lib/database/repositories/chats-messages.ops.ts` | data | the row writers under the line door |
| `lib/services/staff-post/post-staff-row.ts` (new) | orchestration | the Staff post door (§5.10) |
| `lib/characters/outward/` | domain | the branded `OutwardName` (§5.10) |
| `lib/llm/chat-background-model.ts` (new) | domain | `resolveChatBackgroundModel` (§5.11) |

No new top-level entry under `lib/`, so `architecture/layers.json` does not change. Moving the turn arithmetic to `lib/schemas` removes the baseline edge `chats-messages.ops.ts` → `lib/chat/turn-manager.ts`; the turn manager re-exports the functions, so its importers do not change.

### 5.2 One line door

One file per act under `lib/chat/lines/`, one index:

```ts
editLine(chatId, messageId, { content, expected? }): Promise<LineResult>
deleteLines(chatId, messageIds, { memories: MemoryChoice }): Promise<LineResult>
reattributeLines(chatId, messageIds, toParticipantId): Promise<LineResult>
rewriteLines(chatId, matcher, classes, { summary: boolean }): Promise<RewriteResult>
fileVariant(chatId, targetId, reply): Promise<LineResult>          // a regenerated version
settleCourierTurn(chatId, messageId, text): Promise<LineResult>
cancelCourierTurn(chatId, messageId): Promise<LineResult>

type LineResult =
  | { outcome: 'done'; changedIds: string[]; memories: MemoryReport }
  | { outcome: 'gone' }                                   // the chat or the line is not there
  | { outcome: 'changed'; current: MessageEvent }          // `expected` no longer holds
  | { outcome: 'refused'; code: LineRefusalCode; message: string }
```

A failed write throws. No outcome means "it did not work".

**Order inside each act.** Plan with strict reads (which lines, which memories). Commit the rows and the chat's counters in one synchronous transaction, made of S3.P16's cores, that checks its assumptions again: the line exists, its speaker is still the one planned for. Then the memories, whose steps are independent and each reported.

**What happens to the memories** is one function, `afterLineChange(chatId, ids, kind)`, over a total record, so a new kind does not compile without an answer:

```ts
const LINE_MEMORIES: Record<LineChangeKind, 'ask' | 'retire-own' | 'reread-turn' | 'extract' | 'none'> = {
  edited: 'ask',
  deleted: 'ask',
  reattributed: 'retire-own',
  rewritten: 'none',
  variant: 'reread-turn',
  settled: 'extract',
  cancelled: 'none',
}
```

This stays here, because it depends on what the person chose.

**The other copies are S6's.** `commitLineChange` raises the `chat.lines` event with the ids it changed, and S6.P18's refreshers render the archive and withdraw a covering summary. S6.P13, S6.P16 and S6.P18 land before the line door, so nothing in `lib/chat/lines/` queues a render, withdraws a summary or calls `invalidateCompressionCache`. A rewrite is raised with `by: 'search-replace'`, which leaves the summary in place; `rewriteLines` then rewrites its words itself, when asked, inside `writeAsCopy('runningSummary', …)`. The phases that land before S6.P18 (S7.P1, S7.P2) keep the direct calls they find, and S6.P18 removes them.

**One answer to "the memories of these lines".** `lib/chat/lines/memories-of-lines.ts`: `memoriesOfLines(chat, messages, ids)` returns the turn-level set that `locateMemorySource` finds today, without the rows `outlivesItsLine` names, plus rows stamped with exactly these ids. It reads memories in one query for all ids (`memories.findBySourceMessageIds`, new, strict). It serves the edit notice, the delete question, the delete, both re-attributions and the regenerate. `reattribute` keeps its narrower rule: the line's own rows, not the turn's.

**Writers that are not a change of a line's words.** These become narrow repository methods, so that domain code can call them without reaching up a layer:

- `chats.annotateLine(chatId, id, patch: LineAnnotation)`, where `LineAnnotation` is a closed `Pick`: `dangerFlags`, `debugMemoryLogs`, `storytellerBid`, `pendingExternalDelivery`, `pendingExternalAttachments`, `attachments`. No copy is made from any of them: each is an `aside` in S6.P16's `MESSAGE_FIELD_ROLE`, and a test holds the two lists to that.
- `chats.withdrawStaffLines(chatId, ids)`, which refuses the whole call if any row has no `systemSender`. Callers: the whisper sweep, the summary sweep, the disguise take-back, the inform record.
- `chats.decideProposal(chatId, id, decision)` for Calliope, which S2.P6 builds.
- `chats.appendAttachmentNote(chatId, id, note, attachments)` for `dissociate-stored-file.ts`.

`updateMessage`, `deleteMessagesByIds` and `replaceInMessages` leave the public repository. What is left is `chats.commitLineChange(chatId, plan)`, called only from `lib/chat/lines/`. It and the narrow methods call `addMessageSync`, `updateMessageSync` and `deleteMessagesByIdsSync` (S3.P16) inside one unit of work. The counter, the turn bookkeeping and the version bump are in those cores already.

**Inserting a line for a chat that is gone.** The check goes into S3.P16's `addMessageSync`: it looks for the chat row in the insert's own transaction and throws `ChatGoneError`. The turn pipeline treats that error as the end of the turn: one info line, no recovery text, no stand-in.

### 5.3 One function that files a reply

`lib/chat/lines/file-reply.ts`:

```ts
type ReplySource = 'streamed' | 'partial' | 'recovery' | 'scripted' | 'courier' | 'variant'

fileReply(input: {
  chatId: string; seatId: string; source: ReplySource
  text: string; meta: ReplyMeta        // usage, provider, reasoning, route trail, attachments
}): Promise<FiledReply>
```

It cleans the text as the seat (`cleanReplyAsSeat`), refuses an empty one, inserts the row and records the turn in one transaction, and links pictures. A total record `REPLY_STEPS: Record<ReplySource, {...}>` says for each source whether the text is cleaned, whether it takes the seat's turn, and which after-turn work it asks for. A scripted opener is not cleaned. A variant takes no turn. For a paste, a cut at another character's name is returned as `cutAt` and shown to the person, because a person may have edited the text.

It is the only code that builds an ASSISTANT row with a `participantId` and no `systemSender`.

### 5.4 The chat row: named mutations

`lib/database/repositories/chats-row.ops.ts`. Each reads the row and writes only its own columns in one synchronous step, through `mutate` and `updateIf` (S2.P5). Each announces by the audience S6.P11's table gives its columns, and `renameChat` raises `chat.title` (S6.P21), as `update` does for the same columns.

| Group | Columns | Mutations |
|---|---|---|
| Turns | `turnQueue`, `spokenThisCycleParticipantIds`, `cycleOrderParticipantIds`, `lastTurnParticipantId` | `recordTurnTaken(chatId, seatId, how)`, `changeQueue(chatId, fn)`, `storeDrawnCycle(chatId, order, drawnFrom)`, `noteNextSpeaker(chatId, seatId)`, `setRotation(chatId, rotation)` (replay and Continue Elsewhere only) |
| Pause | `isPaused` | `setPaused(chatId, on, why)` |
| Seats | `participants`, `impersonatingParticipantIds`, `activeTypingParticipantId` | `changeSeats(chatId, fn)`, called by the participant and take-over ops |
| Run | `runState`, `currentRunId`, `runStateMessage`, `runStartedAt`, `runEndedAt`, `runPausedAt`, `runPausedAccumMs`, `runTurnsConsumed`, `runTokensConsumed`, `runSpendUSD`, `runMilestonesAnnounced`, `scheduleNextRunAt`, `scheduleLastRunAt` | `transitionRun(chatId, { runId, from }, patch)`, `beginRun(chatId, patch)` |
| Keyed maps | `commonplaceSceneCache`, `commonplaceRecallHistory`, `courierCheckpoints`, `compressionCache` | `patchChatMap(chatId, column, key, fn)` |
| Summary | `contextSummary`, `compactionGeneration`, `lastSummaryTurn`, `summaryAnchorMessageIds`, `lastFullRebuildTurn` | `setRunningSummary(chatId, patch)`, called only by `lib/chat/context-summary.ts` under its lock (these are patch-only today) |
| Name and place | `title`, `isManuallyRenamed`, `lastRenameCheckInterchange`, `projectId` | `renameChat(chatId, title, { by, unlessRenamedByHand })`, `noteTitleCheck(chatId, interchange)`, `moveChat(chatId, to, { onlyFrom? })` |
| Counters | `messageCount`, `lastMessageAt`, `updatedAt` | written by the line writers in the line's own transaction; by `insertTranscript` for a replay |

- `recordTurnTaken` answers `{ closedCycle, isPaused }`, judged on the row before the write. It replaces `spendTurnInCycle`'s own read and write, `readTurnClosesCycle`, and the three `compute…AfterMessage` functions.
- `transitionRun` lands only when the row's `currentRunId` is `runId` and its `runState` is in `from`. It answers the row that was there when it does not.
- `renameChat({ by: 'model', unlessRenamedByHand: true })` is evaluated where the write happens, so a title made in a job cannot overrule a rename made meanwhile.
- `storeDrawnCycle` writes only if the stored rotation is still the one the draw started from. A lost race costs nothing: the next selection draws again.

**Closing `chats.update`.** There is one table over the chat's columns, `CHAT_COLUMNS`, begun by S6.P11 in the data layer: for each column its audience, its owning group (or none) and whether `update` may write it. S7.P16 to S7.P19 and S7.P31 fill in the group and the last answer, one group at a time, and S2.P21's gate reads the same table. `OwnedChatColumn` is derived from it. `ChatPatch = Omit<Partial<ChatMetadata>, OwnedChatColumn>` is the type `update` takes, and `update` throws `OwnedChatColumnError` when a patch names one, because several callers cast. An empty patch throws too. A group's columns are marked as owned in the phase that converts its last caller, so the owned set only grows and nothing breaks half-way. `compiledIdentityStacks` is never marked: S6.P23 drops the column.

What stays on `update`, because each has a value computed whole by one writer or picked by the operator: settings the operator picks (template, image profile, tools, agent mode, scenario fields, console and help fields, document layout), the danger classifier's telemetry, `sceneState`, `storyBackgroundImageId` and the budget caps.

### 5.5 The replay door

In the repository, `chats.insertTranscript(chatId, rows, options)`; above it, `replayTranscript` in `lib/chat/lines/replay-transcript.ts`, which also queues one render in the backfill lane, unless the caller reconciles all chats at its end, as a restore does. Which dates a chat arrives with and when it is rendered are S14.P3's rules and S14.P3's tests; this door takes over the code. S6.P16 has the door call `stampArrivedCopies`, and S6.P18 has it raise one `chat.lines` event with `replayed`.

```ts
interface ReplayOptions {
  dates: { kind: 'archive'; updatedAt?: string | null } | { kind: 'now' }
  rotation: Rotation | null                 // as archived; null leaves the columns empty
  versionFloor?: number                     // the replaced chat's transcriptVersion
}
interface ReplayReport { landed: string[]; refused: Array<{ id: string; reason: 'invalid' | 'duplicate-id' | 'constraint'; detail: string }> }
```

- All rows are validated and encoded first, outside any transaction, with a yield every `MESSAGES_PER_TURN` rows. Then they are inserted, 500 to a transaction, with a yield between batches. Inside a caller's own transaction (an overwrite) it inserts in one go and never yields.
- A row with an id already in use, or one that another constraint refuses (`isConstraintError`, S3.P3), is refused alone and the rest land. Any other write failure throws, with the report of what had landed.
- **Outside a caller's transaction, batches that landed stay.** The whole replay is not one transaction, because the server could then do nothing else until it ended. The caller settles it: a SillyTavern import removes the chat and the characters it made through the delete door (S14.P4), a restore and a `.qtap` import name the chat in a warning, and Continue Elsewhere answers how many lines it carried, as today. An overwrite's caller holds a transaction, and it rolls back.
- `messageCount` is one `COUNT` with `VISIBLE_MESSAGE_FILTER`, the SQL twin of `countsAsVisibleMessage`, which S13.P3 puts in `lib/chat/chat-activity.ts` with the test that holds the two equal.
- `lastMessageAt` is the newest character-authored row's own date for an archive, and now for Continue Elsewhere.
- No turn arithmetic runs. The archived rotation is written as given, with ids that name no seat dropped (`archivedRotationOf` keeps that part). It goes in with the first batch, so a turn taken while a long replay is still going is not undone at its end.
- `transcriptVersion` is set to `MAX(own, versionFloor, now in milliseconds) + 1`, and the change is announced once, after the commit. The clock stands in for the version of a chat that was deleted before it came back, which nothing here knows any more.
- A chat deleted meanwhile stops the door with a `TranscriptInsertError` whose `chatGone` is true. The caller then takes the chat for one that did not come in.

`addMessage` counts with the same SQL from S13.P3 on, so an ordinary turn no longer reads the whole transcript for each row. S7.P32 then lets the present replay loops yield, which ends the freeze before this door is built. What is left for the door is the count, the chat row and the announcement repeated for every row.

S3.P17 gives the insert a synchronous form, `insertTranscriptSync(tx, …)`, without batches, for the overwriting import's one unit of work.

### 5.6 Seats

`lib/chat/seats/`:

```ts
seatCharacter(chatId, request): Promise<SeatResult>     // new, or a return when a removed seat exists
returnSeat(chatId, seatId, request): Promise<SeatResult>
removeSeat(chatId, seatId): Promise<SeatResult>
setSeatStatus(chatId, seatId, 'active' | 'silent' | 'absent'): Promise<SeatResult>
handSeatTo(chatId, seatId, 'user' | 'llm', { connectionProfileId? }): Promise<SeatResult>

type SeatRefusal = 'ALREADY_SEATED' | 'LAST_SEAT' | 'NOT_SEATED' | 'CHARACTER_NOT_FOUND'
  | 'CHARACTER_ARCHIVED' | 'PROFILE_NOT_FOUND' | 'NO_PROFILE' | 'SEAT_IS_SPEAKING'
  | 'AUTONOMOUS_ROOM_CONVERSION_REQUIRED'
```

**In the repository**, inside `changeSeats`, so that no caller can miss them: one seat per character whatever its status; at least one present seat after a removal; a removed or handed-back seat leaves `impersonatingParticipantIds`, and `activeTypingParticipantId` moves on; `isActive` and `removedAt` follow `status`.

**In the module**: the archived check; the profile check with the fallback every new seat already gets, also for a returning one; `imageProfileId` and `displayOrder` by one rule; the summary copies a returning seat may not read; dropping pending informs; the Host's line by the name in force; the conversion gate for a room.

**`status` leaves the seat's settings.** `updateParticipant`'s data type loses `status`, `isActive`, `removedAt` and `controlledBy`. It keeps the profile, prompts, subprompts, talkativeness, history access, join note and order.

**The API.** `update-participant` routes `status` to `setSeatStatus` and `controlledBy` to `handSeatTo`. It no longer accepts `status: 'removed'`; `remove-participant` does that. Setting a status on a removed seat is a 409 that names `add-participant`. `removeParticipantId` leaves the `PUT` body, which is strict, so it answers 400. No client sends either (searched `web/src`, `packages/`, `lib/ui`).

**A newcomer is `absent` until it has arrived.** `seatCharacter` and `returnSeat` write the seat as `absent`, run `seatArrival` with the status it will have, and then set it `active` if it is still `absent`. Every reader of presence already passes over an absent seat, so the newcomer cannot be drawn early, and nothing waits. The last step runs in a `finally`, because a failed outfit has never kept a character out. If the server stops in between, the seat stays absent and the operator can set it present.

**Who may call the repository's seat writers**: `lib/chat/seats/`, casting (which creates the row whole), and `lib/characters/archive-service.ts`, which parks and unparks seats in many chats and announces nothing on purpose.

### 5.7 Changing a room while a turn runs

`changeRoom` replaces `runRoomChange` in `lib/chat/turn-control.ts`. The policy has no default:

```ts
changeRoom(chatId, { label, whileTurnRuns: 'wait' | 'stop' | 'refuse' | 'refuse-if-speaking' | 'beside', seatId?, reason? }, fn)
```

| Change | Policy | Why |
|---|---|---|
| A disguise put on, taken off, changed | wait | today's rule (#452) |
| Turning a room into an ordinary chat | stop | the operator speaks next |
| Deleting a conversation, or replacing it by an import | stop | nothing may be written to it afterwards |
| Rebuilding a summary in a running room | refuse | today's rule |
| Removing a seat, handing a seat over | refuse-if-speaking | the client already refuses it, for its own window only |
| Adding, returning, merging | beside | the seat is absent until it has arrived |
| Status, take-over, scenario, outfit, inventory | beside, with a reason in the call | the next turn reads it, and a close reads fresh (§5.8) |

`wait` keeps the registration order that makes `runRoomChange` free of deadlock. `stop` is `stopActiveTurns` and then the change; a turn that does not end within the time limit makes the change refuse, except a delete, which goes on. An overwriting import is refused too: the replaced chat keeps its id, so nothing would keep the late reply out of it. The registry gains the seat now speaking, set by `processMessage`, for `refuse-if-speaking`.

Until S4.P17 lands, a room's turn runs in the job child and is not in the registry. S7.P5 asks the job queue instead and refuses. After S4.P17 the turn registers here like any stream, and the queue question is deleted.

### 5.8 A turn closes on a fresh read

`lib/chat/chat-now.ts` exports `loadChatNow(chatId): Promise<ChatNow | null>`. `ChatNow` is a branded chat. `finalizeMessageResponse`, `closePersistedReply`, `calculateNextSpeaker`, `settleTurn` and the recovery and silent returns stop accepting the turn's own chat for anything decided at the end: pause, seats, take-overs, queue, rotation and turn mode. They load `ChatNow` after the reply is saved. The chat read at the start keeps its place for what the prompt was built from.

### 5.9 Deleting a conversation

Two owners. S7 owns stopping what runs in the conversation. S11 owns the rows: S11.P2 makes `chats.delete` one transaction that also takes the chat's waiting jobs and held avatar refreshes, and S11.P18 makes `deleteEntity('chat')` the function that routes call.

- **`withRunStopped(chatId, work)`** is S7's stop: `changeRoom(…, 'stop')`, and the end of an autonomous run with its queued turns, then `work` while no new turn can start. S11.P18 deletes the rows inside it. An import's overwrite runs its transaction inside it, so the stop comes first and is not part of the transaction. The caller says what a turn that will not end means: a delete goes on, an overwrite is refused with a warning that names the chat, and the old chat stays as it was.
- **`deleteConversation(chatId)`** is `withRunStopped` around `chats.delete`. S7.P27 gives it to the Salon, help, Brahma and Calliope routes, the character cascade and a theme draft's conversations. S11.P18 replaces it at those callers with `deleteEntity`, and it goes.
- **`lib/calliope/delete-theme-draft.ts`** holds the draft's part. `lib/themes/drafts/service.ts` may not import `lib/chat`, so the deletion of a draft with its conversations moves out of it and the route calls the new module. S11.P18 changes only what the module calls.

Nothing here cancels held avatar refreshes; S11.P2 does. If a reply still comes after a delete, `ChatGoneError` keeps it out.

### 5.10 One Staff post door

```ts
type StaffAudience =
  | { to: 'room' }
  | { to: 'seats'; ids: readonly [string, ...string[]] }
  | { to: 'operator' }

postStaffRow(row: {
  chatId: string; from: StaffSender; kind: string; audience: StaffAudience
  voices: { persona: string; plain: string | null }
  namesVaults: boolean                  // run the disguised-vault narrowing
  extra?: StaffRowExtra                 // attachments, hostEvent, carinaMeta, summaryAnchor
}): Promise<{ outcome: 'posted'; message: MessageEvent } | { outcome: 'no-chat' } | { outcome: 'failed'; error: unknown }>
```

- `seatsOrOperator(ids)` turns a list that may be empty into `seats` or `operator`, never into `room`. `operator` is stored as the operator's user id, the convention `run-tool.ts` and `trigger-runner.ts` use: no seat matches it, so no character reads it.
- `isOperatorPartyToWhisper` (`lib/ui/salon/whisper-visibility.ts`) counts a row addressed to that id as the operator's own, so it shows without All Whispers.
- A name that goes into a public row is an `OutwardName`, a branded string made only by the outward door (`lib/characters/outward/`). A raw `character.name` does not type-check. S7.P30 makes the type, and S10.P23 extends its use to tool results and adds the gate. There is no second type for this.
- The writers keep their text and lose their literals, their `try` blocks and their audience arithmetic.

### 5.11 One resolver for a by-hand job's model

`lib/llm/chat-background-model.ts`:

```ts
resolveChatBackgroundModel(chat, purpose: ChatJobPurpose): Promise<
  | { ok: true; anchor: ConnectionProfile; selection: CheapLLMSelection; uncensored: boolean }
  | { ok: false; code: 'NO_PROFILE' | 'NO_CHEAP_MODEL'; message: string }>
```

As built it has a third argument and no `NO_CHEAP_MODEL`: see S7.P10 in §9.

The anchor is the first present model seat, in seat order, whose profile exists; then the default profile; then the first. The cheap choice is `buildCheapLLMConfig`'s. The uncensored route follows a total record by purpose: titles, summaries, extraction and recall replay take it in an Unmoderated chat, the danger classifier never does. `presentCharacterSeats(chat)` replaces the hand-written `participants.find(type === 'CHARACTER')`. `pickExtractionConnectionProfileId` keeps its signature and learns to skip a removed seat; its callers that need a live profile move to the resolver.

### 5.12 What is deleted

- `updateMessage`, `deleteMessagesByIds`, `replaceInMessages` and `announceTranscriptChange` as public methods of `ChatsRepository`.
- The five `chats.update(id, {})` calls.
- `computeSpokenThisCycleAfterMessage`, `computeCycleOrderAfterMessage`, `computeTurnQueueAfterMessage`, `turnTakenBy`, `spendTurnInCycle`, `readTurnClosesCycle`.
- `handleParticipantUpdate`, `handleAddParticipant` and `handleRemoveParticipant` in `helpers.ts`, `removeParticipantId` in the `PUT`, and `status: 'removed'` in `update-participant`.
- `runRoomChange`, and the queue question of S7.P5.
- The replay repairs in `restore.ts`, `import-entities.ts` and `sillytavern-import-service.ts`.
- `deleteConversation`, by S11.P18.
- The line-change sequences in `messages/[id]/route.ts`, `messages/[messageId]/route.ts` and `bulk.ts`.

### 5.13 The five questions

1. **What can change while this runs?** Each door commits in one synchronous step that checks what it planned on. §5.7 answers it for a whole turn, §5.8 for its end. A long replay yields between batches, so it writes the rotation first and takes the counters from the rows.
2. **What if a step fails?** Plan strictly, commit once, then independent after-steps that are reported. Memories go only after the line has gone.
3. **Who else writes this?** Every way in is listed in §4 and §5.6. The rules that protect data sit in the repository's own step; the gates in §7 refuse the next bypass.
4. **Where else does this run?** The run, title and recall mutations are evaluated in the parent when a job buffers them. The seat, line and delete doors are for the server process; the child has no caller.
5. **Zero, two, many, huge?** An empty audience is the operator, not the room. Two seats and two namesakes are refused. A long chat is replayed in batches and re-attributed in one statement.

## 6. Phases

Each phase is one reviewable change that leaves lint, `npx tsc`, `npm run typecheck:tests` and the unit and integration suites green. Every phase adds a CHANGELOG entry and debug logs on what it touches. A test named below is written first and must fail on HEAD for a traced item. Flags: **B** a fix a user could notice, **W** a change under `web/`, **n** neutral (no existing test edited), **!** high risk: the run stops for the owner with its diff (D1).

Under Needs, a phase of another spec is named by its id and must have landed. "May land before or after" is not a need. Size, risk and the live pass on the scratch instance:

| Phase | Size | Risk | Live pass |
|---|---|---|---|
| P1, P2, P3 | medium | medium | – |
| P4, P5, P8, P9 | small | low | – |
| P6 | medium | low | – |
| P7, P10 | medium | medium | – |
| P32 | small | low | – |
| P11 | medium | high | a restore and an overwrite; may be deferred |
| P12 | medium | medium | – |
| P13 | large | medium | – |
| P14 | medium | medium | one measurement; may be deferred |
| P15 | small | medium | – |
| P16 | large | medium | – |
| P17, P18, P19 | medium | medium | – |
| P20 | large | medium | – |
| P21 | small | medium | a newcomer in a running room; may be deferred |
| P22, P23, P25 | medium | medium | – |
| P24 | large | high | a round with a parked Courier turn; may be deferred |
| P26 | large | medium | – |
| P27 | medium | medium | a delete during a reply; may be deferred |
| P28 | small | medium | – |
| P29, P30 | medium | low | – |
| P31 | medium | medium | – |

A deferred pass goes under "Waiting on the owner" in the runbook and the queue carries on.

### Fixes that need nothing built

**S7.P1. Deleting a message.** Flags: B W. Closes L122, L130, L136, L139.
- What: `DELETE` in `server/routes/v1/messages/[id]/route.ts`; `memoriesOfLines` as an export of `lib/services/chat-message/message-edit-impact.ts` (it moves in S7.P14); `memories.findBySourceMessageIds`. The question counts the memories of the whole turn, as the edit notice does, without those that outlive the line. The rows are deleted first, inside `withStrictRepositoryFailures`; nothing removed answers 404; the memories go after. `DELETE_MEMORIES` retires them. `REGENERATE_MEMORIES` retires them and reads the turn again from a line that is left. With no line left there is nothing to read; with no profile the old memories stay and the answer says so (`memoryRegenerateFailed`). The dialog's text says the count is the turn's.
- Needs: nothing. S1.P28 takes the strict scope away once a failed write throws by itself, and must have this use on its list.
- Tests first, in `__tests__/unit/server/routes/v1/messages/[id]/route.test.ts`: a delete whose write throws answers an error and retires nothing (L122); the first line of a two-character turn asks about the turn's memories (L130); a keystone, a scene memory and an episode stamped with the line are kept and not counted (L136); `REGENERATE_MEMORIES` enqueues one reread of the turn (L139).
- Docs: `help/chat-message-actions.md`, `help/chat-settings-ai-services.md`, `rules/memory.md`; API.md through `npm run generate:api-reference`.

**S7.P2. The Courier's paste.** Flags: B W. Closes L115, L129, L148, L157.
- What: `handleResolveExternalTurn`. The text goes through `cleanReplyAsSeat` with the seat's name terms (`loadSeatNameTerms`). The order becomes: unpause (strict), the reply (strict), then checkpoint, delivery, render and after-turn work, each failing alone. Before the reply is saved, a failure is an error and the bubble keeps the text; after it, the answer is success. The profile for the after-turn work is the seat's, else the character's default, else the default profile. The bubble (`courier-bubble.ts`) says so when the reply was cut at another character's name.
- Needs: nothing.
- Tests first, in `external-turn-delivery.test.ts`: a write that throws leaves the informs unspent and answers an error (L115); a reply opening with the seat's tag and going on with another's line is stored as the seat's words (L129); a checkpoint write that throws leaves the chat unpaused and the answer a success (L148); a seat whose profile is gone still queues extraction (L157).
- Docs: `help/the-courier.md`, `rules/salon-turn.md`.

**S7.P3. The Courier's delta.** Flags: B. Closes L134.
- What: `dispatchCourierTransport` and `buildCourierDeltaEvents`. The placeholder's `pendingExternalDelivery` records which rows were still parked when the bundle was made. The checkpoint becomes `{ lastResolvedMessageId, renderedAt, stillParked: string[] }`: `renderedAt` is the placeholder's own date. The next delta takes every row dated after `renderedAt`, and every row in `stillParked` that has its text now. A checkpoint with only `resolvedAt` reads as before. `message-id-remap.ts` and `uuid-remap.ts` remap the new ids. A line regenerated or edited after a bundle keeps its old words in the outside app; the help page says to use the full context then.
- Needs: nothing.
- Tests first, in `courier-delta-delivery.test.ts`: a post made while a turn is parked is in that seat's next delta; two seats parked together and pasted out of order each see the other's line once.
- Docs: `help/the-courier.md`; DDL.md (the shape of the JSON).

**S7.P4. Pausing a room.** Flags: B. Closes L121, L142, L149, L153.
- What: `pauseAutonomousRoom` acts on a running room only. A paused room answers success and keeps its stamp. Any other state is refused with a message (400 until S5.P8 gives refusals their codes). The post-turn end stamps `runPausedAt` when it ends in `paused`; one helper builds that patch for both ends. The end-of-run check leaves a paused or stopped room alone, as the failure branch does.
- Needs: nothing. The short gap between the check and the commit in a job is closed by S7.P19.
- Tests first: in `autonomous-room.service.test.ts`, pausing a finished room changes nothing (L149) and pausing twice keeps the first stamp (L153); in `autonomous-room-turn.test.ts`, a daily cap reached after a turn stamps `runPausedAt` (L121) and a room paused during its last turn stays paused with no end notice (L142).
- Docs: `help/autonomous-rooms.md`, API.md.

**S7.P5. A room's turn that is still working counts.** Flags: B. Closes L119.
- What: `backgroundJobs.findWorkingForChat(chatId, type)`, strict. `loadRoom` in `lib/disguises/wear.ts` and `handleRebuildSummary` refuse while a room's turn is `PROCESSING`, whatever the run state: "The room is still finishing a turn. Try again in a moment." (409).
- Needs: nothing. S7.P26 replaces it.
- Tests first: in the wear service's test, a paused room with a working turn refuses a change of face; the same in `rebuild-summary.test.ts`.
- Docs: `rules/salon-turn.md`, `help/autonomous-rooms.md`.

**S7.P6. Seats, small fixes.** Flags: B. Closes L127, L133, L146, L147.
- What: `handleToggleAvatarGeneration` draws present seats only, and takes an optional explicit `enabled` value, which S5.P17 later requires and the page then sends. The room-converted notice is posted after the arrival and uses `resolveSeatNameInForce`, in all four callers. `applyChatMerge` leaves out archived characters and reports them (`skippedArchivedCharacterIds`); `handleAddParticipant` refuses one. A returning seat's profile goes through the fallback a new seat gets.
- Needs: nothing.
- Tests first: a new `actions/toggle-avatar-generation.test.ts`, no job for a removed or absent seat (L127); `participants-impersonation.test.ts`, a disguised character is named by the disguise, also when the disguise comes with the arrival (L133); `apply-chat-merge.test.ts`, an archived character is not seated (L146); `participants-arrival.test.ts`, a return with a deleted profile gets the default one (L147).
- Docs: `help/chat-participants.md`, `help/chats.md`, API.md.

**S7.P7. Who a Staff line is for.** Flags: B W. Closes L117, L131, L132.
- What: `resolveAnnouncementAudience` and `buildRoster` name seats through `loadOutwardCast`, seen by the announcing character's seat, or by the room when it has none. `refreshRelevantConversationsOnFold` addresses the seat by the rule the turn uses (`resolveCast`: more than one seat in the chat), and its sweep also takes an earlier untargeted row of the kind. A private Carina answer and its error row go to the asker's seat, or to the operator's user id. `isOperatorPartyToWhisper` counts that id.
- Needs: nothing. This is the owner of the announcer's names: S10.P23 finds it done.
- Tests first: `announcer-audience.test.ts`, a disguised seat is named by the disguise (L117); a new `relevant-conversations-refresh.test.ts`, one model seat beside the operator's gets a targeted row (L131); a new `carina/writer.test.ts`, a private answer with no asking seat is never stored without targets (L132); `whisper-visibility`'s test, the operator sees it.
- Docs: `help/carina.md`, `rules/characters.md`, `rules/salon-turn.md`.

**S7.P8. Two people with one name, two projects.** Flags: B. Closes L141, L145.
- What: `lib/inventory/give.ts` collects every seat that goes by the name, leaves out the giver when another matches, and refuses when more than one is left, listing nothing the giver should not know. `wardrobe-create-handler.ts` does the same through one shared `matchSeatsByOutwardName` in `lib/characters/outward/`. `handleRemoveChat` answers 409 when the chat is not in this project.
- Needs: nothing.
- Tests first: `give.test.ts`, two seats with one name refuse, and a giver who shares the name can give to the other; `wardrobe-handlers.test.ts`, the same; a new `projects/[id]/remove-chat.test.ts`, a chat in another project keeps it.
- Docs: `help/inventory.md`, `help/project-chats.md`, API.md.

**S7.P9. After a round, after a reply.** Flags: B. Closes L118, L154.
- What: `runStorytellerRound` answers `housekeeping`, the context of the last turn that saved a line, by the rule `recordTurn` has for a chain. The orchestrator uses it in place of `lastOutcome`. The finalizer, the recovery return and `silentResult` read the pause state again before they answer.
- Needs: nothing.
- Tests first: `lib/storyteller/__tests__/run-round-failure.test.ts`, a round whose last seat fails still answers the earlier seat's context, also with seats answering at once (L118); `turn-orchestrator.test.ts`, a chat unpaused during the reply goes on to the next speaker (L154).
- Docs: `rules/salon-turn.md`.

**S7.P10. The model a by-hand job uses.** Flags: B. Closes L125, L126, L150.
- What: `lib/llm/chat-background-model.ts` (§5.11). Converted: `title.ts`, `rebuild-summary.ts`, `recall-replay.ts`, `danger-classification.ts` (which picks before it clears), `memories.ts` through `resolveChatExtractionProfileId`, `startRegenerateAll` (the function S5.P2 makes of `handleRegenerateAll`, in `lib/background-jobs/regenerate-all-sweep.ts`; this phase changes its choice of profile and not the route), `title-update.ts` and `scheduled-danger-scan.ts`.
- Needs: S5.P2. S4.P5 changes the same function, before or after.
- Tests first: `title.test.ts`, an Unmoderated chat is titled on the uncensored desk (L125); `reextract-memories.test.ts`, a dead profile on the first seat falls to the next, and with none the answer is 400 (L126); the test of `startRegenerateAll`, the default profile is used and not the first (L150).
- Gate: `__tests__/unit/lib/llm/chat-background-model-chokepoint.test.ts` fails on `getCheapLLMProvider(` under `server/routes/` outside its allowlist, and on a new `participants.find(` by type in a chat action.
- Docs: `rules/concierge-and-images.md`, `help/the-concierge.md`.

### The replay

**S7.P32. The replay loops let the server breathe.** Flags: B. Closes nothing; it takes the freeze out of L114, which S7.P12 closes. Runs after S13.P3 and before S7.P11.
- What: the loops that replay a transcript through `addMessage` yield to the event loop every `MESSAGES_PER_TURN` rows: `restore.ts`, `addImportedMessages`, the three in `sillytavern-import-service.ts` and the one in `apply-chat-continuation.ts`. `addImportedMessages` does not yield when it replaces a chat, because it is then inside a transaction. With S13.P3 no row reads the transcript any more, so what is left of L114 is a slow import and not a frozen server. A yield opens a gap: a chat can now be opened before all its lines are in. A line posted meanwhile stands, and the counters stay right, because each is taken from the rows.
- Needs: S13.P3.
- Restore: this changes the existing loop in the step that writes the chats and adds no step.
- Test first: `__tests__/integration/lib/import/replay-yields.integration.test.ts`: while 500 rows are replayed through each of the four callers, a timer set beforehand fires before the replay ends, and no statement selects message `content`; an overwrite does not yield.
- Docs: `rules/data-and-jobs.md`.

**S7.P11. The replay door, for restore and `.qtap` import.** Flags: B !. Closes L116.
- What: `chats.insertTranscript` and `replayTranscript` (§5.5). `restore.ts` and `addImportedMessages` use it. An overwrite reads the old chat's `transcriptVersion` strictly before it removes it and passes it as the floor. The dates, `lastMessageAt` and the queued render that S14.P3 put into the two callers move into the door unchanged.
- Needs: S7.P32, S13.P3 (the filter and the count), S14.P3 (the dates, the render and their tests). S3.P17 later adds the synchronous form for its unit of work.
- Restore: the step stays where the chats are written, after the wipe and the characters and before the memories. The chat row is created first, then its transcript with its rotation and its counters, in that one step. No render is queued there, because the restore's end reconciles them all (S14.P3).
- Tests first: `__tests__/integration/lib/import/chat-overwrite-version.integration.test.ts`, after an overwrite the version is above the old one and the transcript route does not answer "unchanged" (L116). With it, `__tests__/integration/lib/backup/transcript-replay.integration.test.ts`: the same archive restored through the old and the new code gives equal rows, counters, dates and rotation; one bad row is reported and the rest land; a batch that fails leaves the earlier ones and the warning names the chat. S14.P3's `imported-chat-dates.integration.test.ts` passes unedited.
- Risk: every restore and import goes through it. The comparison test runs on chats with system events, swipes, whispers, Staff rows and an emptied queue.
- Docs: `rules/data-and-jobs.md`, `help/character-import-export.md`, `help/system-import-export.md`.

**S7.P12. The replay door, for SillyTavern and Continue Elsewhere.** Flags: B. Closes L114.
- What: the three loops in `sillytavern-import-service.ts` and the one in `apply-chat-continuation.ts` use `replayTranscript`, with the dates S14.P3 gives a SillyTavern chat. A continuation passes rows it has dated itself, so its sleep goes. The rows go in batches of 500 with a yield between them, not in one transaction. S14.P4 runs after this phase and removes the chat and the new characters when a batch fails.
- Needs: S7.P11, S14.P3.
- Tests first: `transcript-replay.integration.test.ts` gains a count of statements: replaying 2,000 rows through each of the four callers (`.qtap`, restore, SillyTavern, Continue Elsewhere) counts the lines, writes the chat row and announces the change a fixed number of times, and the event loop gets a turn at least every 500 rows, except in an overwrite, whose transaction may not yield (L114). Counting statements is the assertion; time is only logged.
- Gate: `__tests__/unit/lib/chat/lines/replay-door-chokepoint.test.ts` fails on `chats.addMessage(` anywhere in `lib/import`, `lib/backup` or `apply-chat-continuation.ts`.
- Docs: `rules/salon-turn.md` (Continue Elsewhere).

### Lines

**S7.P13. Row writers under the line door.** Flags: B. Closes nothing.
- What: `commitLineChange`, `annotateLine`, `withdrawStaffLines` and `appendAttachmentNote` (§5.2), each one unit of work over S3.P16's `addMessageSync`, `updateMessageSync` and `deleteMessagesByIdsSync`. This phase writes no transaction of its own. `ChatGoneError` goes into `addMessageSync`. Nine `updateMessage` calls move: `memory-extraction.ts`, `operator-post.service.ts`, the finalizer's two, the danger override, `proposals.ts` (which S2.P6 has moved to `decideProposal`; checked here), `dissociate-stored-file.ts` and `reconcile.ts`'s two. So do the four deletes of Staff rows: `whisper-sweep.ts`, `context-summary.ts`, `wear.ts` and `inform.ts`. The five empty updates are deleted; nothing takes their place, because a changed line does not move a chat in the list. `commitLineChange` raises `chat.lines`, as the raw writers do since S6.P18.
- Needs: S3.P16, S2.P6, S1.P12, S13.P3, S6.P13, S6.P16, S6.P18, S11.P2.
- Tests: a row inserted for a missing chat is refused and nothing is stored; a failed counter update rolls the line back; `withdrawStaffLines` refuses a character's line; every field of `LineAnnotation` is an `aside`; a line change raises one event with its ids, and an annotation raises none.
- Gate: `__tests__/unit/lib/chat/lines/line-door-chokepoint.test.ts`, a tree-wide search for the four raw writers with an allowlist that only shrinks.
- Docs: `rules/salon-turn.md`, `rules/data-and-jobs.md`.

**S7.P14. Edit, delete and re-attribute through the door.** Flags: B. Closes L124, L152.
- What: `lib/chat/lines/{edit,delete,reattribute,memories-of-lines,aftermath}.ts`. The two routes and `bulk.ts` parse, call and answer. The aftermath is the memories alone: the render and the summary withdrawal come from the event (S6.P18), and an answer that says whether the summary was cleared compares it before and after, as S6.P18 made it. Re-attribution moves the rows in one statement, then retires the memories of the rows that moved, found in one query.
- Needs: S7.P1, S7.P13, S6.P18.
- Tests first: `bulk-reattribute.test.ts`, 1,000 lines make one memory query and one row write (L124), and a line that did not move keeps its memories (L152); the same for the single action.
- Measured: the memory query on the scratch instance's largest character. Over 100 ms, S13.P27 adds the index; at or under it, S13.P27 is struck. The result goes in §9. The measurement may be deferred, and then only S13.P27 waits for it.
- Docs: `rules/salon-turn.md`, `rules/memory.md`.

**S7.P15. Replaced words through the door.** Flags: B. Closes L137.
- What: `rewriteLines` takes over `replaceInChatMessages`. The scoped Search and Replace and Rename rewrite the running summary with the same matcher through `rewriteContextSummary`, inside `writeAsCopy('runningSummary', …)`, and the Librarian's summary whisper with it. The rewritten rows raise `chat.lines` with `by: 'search-replace'`, so S6.P18 renders and leaves the summary in place. The global tool passes `summary: false`, because it has its own tick box for summaries, and S6.P22 tells the person which ones it left.
- Needs: S7.P13, S6.P18.
- Tests first: a new `__tests__/unit/lib/search-replace/replace-chat-summary.test.ts`: a renamed character is gone from the summary, its whisper and the vault copies, and the fold generation has not moved; the global tool with the box unticked leaves it.
- Docs: `help/search-and-replace.md`, `help/character-editing.md`.

### The chat row

**S7.P16. Turn columns.** Flags: B. Closes L143.
- What: `lib/schemas/turn-cycle.ts`, `chats-row.ops.ts` with the turn group, and the closed type. S6.P11's column table gains the owning group of each column and whether `update` may write it; no second table is made. Converted: `handleTurnAction`, `spendTurnInCycle`, `resolveCycleOrder`'s store, `shouldChainNext`, `turn-holds.service.ts`, `patch.ts`, `replicateTurnState`. `addMessage` calls `recordTurnTaken` itself until S7.P24.
- Needs: S7.P13 (the five empty updates are gone, so an empty patch can be refused), S2.P5 (`mutate`, `updateIf`), S6.P11 (the column table), S3.P16 (the core that calls `recordTurnTaken`), S4.P17 (room turns in the server process, because `recordTurnTaken` answers).
- Test first: `actions-turn-queue.test.ts`, a reply saved while a Skip is being worked out stays in the rotation it left (L143).
- Gate: `__tests__/unit/lib/database/repositories/chat-row-columns.test.ts`: every column the table marks as owned is refused by `update`, and the table is total over the schema, so a new column needs an answer. S2.P21's gate reads the same table.
- Docs: `rules/salon-turn.md`, `rules/data-and-jobs.md`.

**S7.P17. Keyed maps and the summary.** Flags: B. Closes L151.
- What: `patchChatMap` for the four columns (scene cache, recall history, Courier checkpoints, compression), and `setRunningSummary` for `context-summary.ts`'s three writes. `deliverRecall`, `turn-scene-state.ts`, the Courier checkpoint and `compression-cache.service.ts` pass a key and a function of the stored entry. `compiledIdentityStacks` is left out: nothing reads it since S6.P5, and S6.P23 drops it.
- Needs: S7.P16, S6.P5.
- Test first: `__tests__/integration/lib/repositories/chat-map-patches.integration.test.ts`, two seats that read the chat together and write one after the other both keep their entry, for each column (L151).
- Gate: the four maps and the five summary columns are marked as owned.
- Docs: `rules/data-and-jobs.md`.

**S7.P18. Name, project and pause.** Flags: B. Closes L144.
- What: `renameChat`, `noteTitleCheck`, `moveChat`, `setPaused`. Converted: `auto-title.ts`, `title-update.ts` (which stops moving `updatedAt`), the four rename routes, `chat-rows.ts`, `character-rename.service.ts`, the project actions, and the writers of `isPaused`. `setTurnMode` stops moving `updatedAt` if that candidate is proved. `processChatUpdates` already checks every id before it writes (S5.P2).
- Needs: S7.P16, S5.P2, S6.P21 (so that `renameChat` raises `chat.title`).
- Test first: `auto-title.test.ts`, a rename made after the title was read and before the write lands is kept, with the write replayed by the parent (L144).
- Gate: the name, project and pause columns are marked as owned.
- Docs: `rules/salon-turn.md` (the title rule names `renameChat`).

**S7.P19. The run block.** Flags: B. Closes L123.
- What: `transitionRun` and `beginRun`. Converted: the turn handler's four writes, `autonomous-run-start.ts`, `autonomous-room-schedule-tick.ts`, `autonomous-room.service.ts`. Counters are written as soon as the turn is over and before the summary fold, and only for the run that earned them.
- Needs: S7.P4, S7.P16, S4.P17.
- Test first: `autonomous-room-turn.test.ts`, a room stopped and started again while the old turn folds keeps the new run's zeros and its milestones (L123); and a pause that lands between the check and the write stands.
- Gate: the run block is marked as owned.
- Docs: `BACKGROUND_JOBS_CHILD.md`, `rules/data-and-jobs.md`.

### Seats

**S7.P20. The seats module.** Flags: B. Closes L140, L156.
- What: §5.6 without the absent-until-arrived step. `lib/chat/seats/*`; `changeSeats` with the rules in the repository; the participant actions, `handleImpersonate`, `handleStopImpersonate`, `handleSetActiveSpeaker`, the merge and `processChatUpdates` call it; the three helpers go. A refused seat has a code.
- Needs: S7.P6, S7.P16, S5.P8 (a refusal is a `DomainError` with its code).
- Tests first: `__tests__/integration/lib/repositories/chat-seats.integration.test.ts`, a second seat for a character is refused at the write, also when both requests read the chat first (L140); `helpers.participant-update.test.ts`, moved to the module: `status: 'removed'` is a 400, a status on a removed seat is a 409, a removal by any path clears the take-over and drops pending informs (L156). `chat-update-schema-strict.test.ts` gains `removeParticipantId`.
- Gate: `__tests__/unit/lib/chat/seats/seat-door-chokepoint.test.ts`.
- Docs: `rules/salon-turn.md`, API.md, `help/chat-participants.md`.

**S7.P21. Arrive, then speak.** Flags: B. Closes L128.
- What: the absent-until-arrived step. `seatArrivals` takes the status the seat will have, so the welcome and the Host's row say what they say today. The answer to an un-narrated add is read after the arrival.
- Needs: S7.P20.
- Test first: `participants-arrival.test.ts`, while the arrival is held, `shouldChainNext` does not draw the newcomer; after it, it does; an arrival that throws still leaves the seat present; a seat removed during the arrival stays removed (L128).
- Docs: `rules/salon-turn.md`, `help/chat-participants.md`.

### Replies and turns

**S7.P22. `fileReply` for the turn's own replies.** Flags: n. Closes nothing.
- What: §5.3 for `streamed`, `partial`, `recovery` and `scripted`. `saveAssistantMessage`'s callers in the finalizer and `primary-stream.service.ts`, `recovery.service.ts`'s two inserts and `finalizeScriptedOpener` use it.
- Needs: S7.P13. S12.P14 (the judged reply) may land before or after; whichever is second passes the ending through `fileReply`. The emptiness of a recovery text is S12.P6's.
- Gate: `__tests__/unit/lib/chat/lines/file-reply-chokepoint.test.ts` fails on an ASSISTANT row with a `participantId` built elsewhere, with the Courier and the regenerate allowed until S7.P23.
- Docs: `rules/salon-turn.md`.

**S7.P23. Regenerated versions and the Courier through `fileReply`.** Flags: B. Closes L135.
- What: `fileVariant`, `settleCourierTurn`, `cancelCourierTurn`. A regenerate reads its target again in the step that files it. A target that is gone, or that belongs to another seat now, files nothing: "The line was deleted (or given to another character) while the new version was being written." The Courier route's five writes become one transaction and the shared after-turn work.
- Needs: S7.P2, S7.P14, S7.P22.
- Test first: `regenerate-swipe.service.test.ts`, a target deleted during the stream files nothing, and a target moved to another seat files nothing (L135).
- Gate: the allowlist of S7.P22 empties.
- Docs: `help/chat-message-actions.md`, `rules/salon-turn.md`.

**S7.P24. Turns recorded by name.** Flags: B !. Closes L155.
- What: `addMessage` takes a required `takesTurnOf: string | null`, and works nothing out from the row. The parameter is on S3.P16's `addMessageSync` too. `fileReply` and `recordOperatorPost` pass the seat; the whisper tool, Staff rows and consoles pass null; a pass or a turn of tools calls `recordTurnTaken`. A parked Courier row passes null; settling it records the turn. `calculateTurnStateFromHistory` puts `parkedSeatIds` on the state and the selection passes over them, so a parked seat is not drawn a second time. The three `…AfterMessage` functions and `turnTakenBy` go; `selection.ts`'s projection uses the shared arithmetic.
- Needs: S7.P16, S7.P23.
- Test first: `external-turn-delivery.test.ts`, after a cancel the seat is still owed its turn and is drawn in this round, also when it was the round's last (L155).
- Proof that nothing else moved: `__tests__/unit/lib/chat/turn-manager/turn-taking-table.test.ts` lists every writer of a USER or ASSISTANT row and the seat whose turn it takes. It is written on HEAD first and must read the same afterwards, but for the Courier's line. It also settles the Carina candidate of §4.
- Risk: a mistake here breaks the order of every group chat.
- Docs: `rules/salon-turn.md` (the turn queue), `help/the-courier.md`, `help/chat-turn-manager.md`.

**S7.P25. A turn closes on a fresh read.** Flags: B. Closes nothing.
- What: §5.8. The close functions lose their `chat` parameter for what is decided at the end. The one-turn flags are cleared when a reply is saved, if the candidate in §4 is proved.
- Needs: S7.P9, S7.P22.
- Test: a seat removed, a seat added and a take-over made during a reply are each in the answer to "who is next".
- Gate: `__tests__/unit/lib/chat/chat-now-chokepoint.test.ts` fails when a close function takes a plain chat or reads `isPaused`, `participants` or the turn columns from one.
- Docs: `rules/salon-turn.md`.

### Rooms and deletes

**S7.P26. `changeRoom`.** Flags: B W. Closes nothing.
- What: §5.7. `runRoomChange` goes, and so does S7.P5's queue question. Every seat function, `changeScenario`, the merge, the disguises and the summary rebuild name their policy. The client's own check for a speaking character stays, and the server's 409 has its message.
- Needs: S7.P5, S7.P20, S4.P17 (a room's turn runs through `runWithTurnControl` in the server process).
- Tests: `turn-control.test.ts`, each policy with an open stream, with an opening, and with a change already waiting; removing the seat that is speaking is a 409 from another window; another seat is removed at once.
- Gate: the policy is a required field; `__tests__/unit/lib/chat/room-change-policy.test.ts` lists the callers and fails on `beside` with no reason.
- Docs: `rules/salon-turn.md`, `help/chat-participants.md`.

**S7.P27. Stopping a conversation before it is deleted.** Flags: B. Closes L138.
- What: §5.9: `withRunStopped`, `deleteConversation` over S11.P2's `chats.delete`, and `lib/calliope/delete-theme-draft.ts`. Callers: the four delete routes, `cascade-delete.ts`, the theme draft's route, and the overwriting import, which takes `withRunStopped` alone, around its transaction. The rows, the waiting jobs and the held avatar refreshes are S11.P2's.
- Needs: S7.P13, S7.P26, S11.P2. S11.P18 comes after this phase: it owns the rows, becomes the function routes call, and calls `withRunStopped`.
- Tests first: `handlers/delete.test.ts`, a chat deleted during a reply stops the run and leaves no message row; the same through the help, Brahma and Calliope routes and the character cascade; a run that will not end does not hold the delete, and its late reply is refused (L138); a run that will not end does stop an overwriting import, and the old chat is untouched.
- Gate: `__tests__/unit/lib/chat/delete-conversation-chokepoint.test.ts` fails on `chats.delete(` outside the door, the wipe and the import. When S11.P18 lands, the door it names is `deleteEntity`, and the test also holds that the chat entry calls `withRunStopped`.
- Docs: `rules/salon-turn.md`, `help/chats.md`.

**S7.P28. Taking a character stops the room's turn.** Flags: B. Closes L120.
- What: `convertAutonomousRoomForOperator` runs under `changeRoom(…, 'stop')`. The turn keeps what had streamed, as any stopped turn does, and that line is in the chat before the operator takes the seat. A turn that will not end leaves the room as it was, with a 409.
- Needs: S7.P19, S7.P26, S4.P17.
- Test first: `autonomous-room-convert.test.ts`, a turn under way when the room is converted posts nothing after the conversion has answered (L120).
- Docs: `help/autonomous-rooms.md`.

### Staff rows

**S7.P29. The Staff post door: the notification writers.** Flags: B. Closes nothing.
- What: `postStaffRow` (§5.10); the writers under `lib/services/*-notifications/`. The disguised-vault narrowing runs for every sender that names a vault, not for the Librarian alone.
- Needs: S7.P7, S7.P13.
- Tests: an empty list of seats never makes a public row, for each writer; a Prospero row that names a disguised character's vault goes to those who know.
- Gate: `__tests__/unit/lib/services/staff-post-chokepoint.test.ts`, a tree-wide search for a `systemSender:` in a message literal, with the rest allowed until S7.P30.
- Docs: `rules/characters.md`, `rules/salon-turn.md`.

**S7.P30. The Staff post door: the rest.** Flags: n. Closes nothing.
- What: `lib/services/announcer`, `pascal`, `carina`, `autonomous-room-announce.ts`, and the `run-tool.ts` and `tools.ts` actions. This phase makes the branded `OutwardName` in `lib/characters/outward/`, and every name in a public Staff row takes it, in S7.P29's writers as well. S10.P23 follows: it extends the type to tool results and owns the gate on `character.name`.
- Needs: S7.P29.
- Gate: the allowlist keeps the door, the replay and Continue Elsewhere.

### Closing

**S7.P31. Close the row.** Flags: n. Closes nothing.
- What: `participants` and the take-over columns are marked as owned (Continue Elsewhere's `carryHistoryCuts` moves to `changeSeats`), and `messageCount`, `lastMessageAt` and `updatedAt` with them. What is left of §5.12 is deleted. Allowlists that are empty are removed from their tests.
- Needs: S7.P12, S7.P14, S7.P15, S7.P17, S7.P18, S7.P19, S7.P21, S7.P23, S7.P24, S7.P25, S7.P27, S7.P28, S7.P30, and through them every phase above.
- Docs: `rules/salon-turn.md` gains one section for each door (lines, replies, seats, turns, room changes) in place of the sentences they replace; `rules/data-and-jobs.md` gets the column table; the rules index and [SYSTEM_FLOWCHARTS.md](../SYSTEM_FLOWCHARTS.md) §8 follow.

**S7.P33 — Cases left by S7.P32, S7.P11.** Flags: B. Closes L353, L354, L355, L356. Needs S7.P32, S7.P11.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L353** (a fault; its test fails first, and it gets an issue). From S7.P32. In lib/chat/opening, make an opening wait for its chat's casting. Register the casting under the chat's id in process-wide state (createSingleFlight, beside `openings` in run.ts) from before the opening state is set to 'pending' until castDisguises has ended, also when it throws, and have runOpening wait for it before walkPhases reads the state. That one place covers the Salon, openBeforeSend, ?action=open and an autonomous run start. Casting itself must never call runOpening. Test that must fail first: an integration test that continues a chat of several hundred messages, calls runOpening for the new chat from a timer that fires during the copy, and expects the Prospero, Host and arrival rows after the last carried line and with the chosen disguises in force. A second case: an ad-hoc autonomous continuation does not start its run before the copy is done.

2. **L354** (a fault; its test fails first, and it gets an issue). From S7.P11. When the chat is deleted during the replay, insertTranscript stops with ChatGone, but replayWhatLands (lib/chat/lines/replay-transcript.ts) turns it into an ordinary warning, and the create step of importChats (lib/import/quilltap-import/import-entities.ts) goes on: it writes the attached rows and the extraction cursors, counts the chat as created and maps its id for the memories that follow. The tables with a foreign key refuse each row with a warning of its own; chat_documents has no key yet, so its rows are stored for no chat (S11.P25 adds that key, but does not change the rest). Export the chat-gone case from chats-transcript.ops.ts as a cause that callers can recognise, have replayWhatLands report it (for example `gone: true`), and have importChats then skip the attached rows and cursors, not count the chat as created and not map its id, with the one warning that names it. Apply the same rule to the chat step of lib/backup/restore/restore.ts, whose tally and later attached rows have the same fault. Test that must fail first: an integration test on a real instance that imports a new chat of more than 500 rows with an open document, an annotation and a cursor, deletes the chat at the first yield, and expects no chat_documents row for it, exactly one warning, and a chat count of 0; then the same for a restore.

3. **L355** (a fault; its test fails first, and it gets an issue). From S7.P11. A chat that was deleted and then comes back under its old id through a replace restore starts from a low transcript version, because the wipe has no old row to read a floor from. A Salon tab that was open on it in another window keeps its higher `version`, so SalonChatData (web/src/app/surfaces/salon/chat-data.ts, isStale) drops every later read until the page is reloaded. An ordinary .qtap import is not affected: it gives the chat a new id. Fix it in the client: when a transcript read or fetchChat answers 404, the chat is gone, so set `version` to null and let the next successful read be applied whole. readTranscript in web/src/app/data/salon-turn.ts now answers null for every failed response, so it must tell a 404 from the rest; any other failure must keep the version. Test that must fail first, in a new web/src/app/surfaces/salon/chat-data.spec.ts (or the existing spec that covers SalonChatData): a chat read at version 40, then a hinted read answered 404, then a read at version 2 with new lines, which must be shown; and the same with a 500 in the middle, where an older version is still dropped.

4. **L356** (a fault; its test fails first, and it gets an issue). From S7.P11. A Replace restore passes a versionFloor only for chats that are there when its own wipe begins. A chat removed earlier (Delete All Data, or that one chat deleted) and then brought back under its old id by a Replace restore has no floor, so its transcriptVersion starts again at 1. A tab still open on it holds a higher version: isStale in web/src/app/surfaces/salon/chat-data.ts drops every transcript it is sent, and the messages route answers 'unchanged' if the numbers happen to meet. The ordinary .qtap import is not a route to this: without preserveIds, insertUnderPolicy (lib/backup/insert-policy.ts) gives a chat that is no longer there a new id. Fix it at the replay door, in settleChatRow of lib/database/repositories/chats-transcript.ops.ts: always take the current time in milliseconds as a floor as well, that is MAX(own, versionFloor, Date.now()) + 1. Use milliseconds and not whole seconds, because a chat removed and brought back twice within a second, or with a few lines posted in between, would otherwise get an equal or lower version. The value is a safe integer in JavaScript and in SQLite. Take the clock also when a versionFloor is given: after a restore that was cut short, a line posted to an unsettled chat gives a small floor of its own. This needs no record of deleted chats, and it also covers a restore whose noteTranscriptVersions read failed. Check that nothing relies on a small first version, and correct the versionFloor comment, the warning text in noteTranscriptVersions (lib/backup/restore/delete-service.ts), the DDL.md note and section 5.5 of refactor-5-1-chat-doors.md, which says it becomes 1. Test that must fail first, beside the Replace restore cases in __tests__/integration/lib/import/chat-overwrite-version.integration.test.ts: back up, raise the chat's version with several lines, delete the chat, run a Replace restore, and expect a version above the old one and a transcript route that does not answer 'unchanged' to the old one; the same with Delete All Data in place of the single delete. A second delete and restore must rise again. In the case where the versions cannot be read, also expect a version above the old one.

5. From S7.P32. In __tests__/unit/plugins/mcp-plugin-reconnect.test.ts, give startServer an option (for example onList) that lets the ListToolsRequestSchema handler hold its answer. In 'gives tool discovery its own limit', use a server whose tools/list does not answer until the test releases it, with a small but realistic discoveryTimeoutMs such as 50, and release it in cleanup. The test then depends on the limit and not on the machine's speed. Prove it by removing the `timeout` from the listTools call in plugins/dist/qtap-plugin-mcp/mcp-client.ts and seeing the test fail.

6. From S7.P32. Add one plain sentence to step 7 of 'Restore from a backup' in help/system-backup-restore.md and one to 'Continuing a conversation elsewhere' in help/chats.md: a long chat can appear in the chat list before all of its messages are in, so wait until the restore or the copy finishes before you open it or write in it. Match the wording of step 8 in help/system-import-export.md.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S7.P34 — Cases left by S7.P11.** Flags: none. Needs S7.P11.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S7.P11. In lib/terminal/__tests__/pty-transcript-error.test.ts, `tick` is a fixed 50 ms sleep that stands for real file work (opening the write stream, its error event, the flush to disk), so a loaded machine can assert too early. Replace each sleep before an assertion with a bounded wait for the fact itself: the warning was logged, the transcript file holds 'kept\r\n', the exit code is set. Where the test asserts that nothing more happens, wait for the stream's close or error event first. No change to pty-manager.ts. Check by running the suite repeatedly beside a parallel unit run.

2. From S7.P11. In help/system-backup-restore.md ('Characters or chats are missing after a restore') and in the S7.P11 line of docs/CHANGELOG.md ('Restoring a backup and importing a .qtap file put a chat's messages in by batches...'), say that the one warning with the count is for messages that could not be written, and that a damaged message, or one whose id is already in use, is left out with a warning of its own and no count. This is what refusedRowWarnings and replayWhatLands in lib/chat/lines/replay-transcript.ts do. No test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S7.P35 — Cases left by S7.P11.** Flags: none. Needs S7.P11.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S7.P11. Words only. docs/CHANGELOG.md, the S7.P11 entry about messages put in by batches: say that when writing a chat's messages fails partway, one warning names the chat and says how many are in, and that a message that is itself damaged or refused is left out with a warning of its own. help/system-backup-restore.md, 'Characters or chats are missing after a restore': say that a warning names the chat, either one for each message that was left out, or one that says how many messages are in when the rest could not be saved. help/system-import-export.md, the troubleshooting item 'If the messages of a new chat cannot all be saved': make the same distinction, and give the advice to delete the chat and import again only for a save that failed partway, since a message damaged in the file will be left out again. Check all three against refusedRowWarnings and replayWhatLands. No test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S7.P36 — Cases left by S7.P33.** Flags: none. Needs S7.P33.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. From S7.P33. Words only. In help/chats.md, 'Continuing a conversation elsewhere', change 'Quilltap waits for the copy before it dresses the cast and sets the scene' to plain words, for example 'Quilltap waits for the copy to finish before it sets the characters' outfits and adds the opening messages'. In the same page, the Continue Elsewhere bullet that says 'The Green Room then dresses the cast, by default as they were' should also say plainly that the characters' outfits are set. The rule is in docs/developer/rules/help-docs.md (plain English, no house voice). No test.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

**S7.P37 — Cases left by S7.P33.** Flags: B. Closes L437. Needs S7.P33.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L437** (a fault; its test fails first, and it gets an issue). From S7.P33. In lib/backup/restore/restore.ts, after the chats' step, drop the `chatTally.failed > 0` condition and always call withoutRowsOfAbsentChats(data, repos.chats). It is one id read, and it returns the data unchanged when no chat is absent or the read fails. Correct its comment there. In docs/developer/rules/data-and-jobs.md keep the sentence about the rows left out, and add that a chat deleted after that check is not covered: its rows are still tried, and the foreign key of S11.P25 is what refuses the open-document row. Failing test first, an integration test of the restore on real SQLite beside the S7.P33 restore cases: a backup with two chats, the first with an open document and an annotation; delete the first chat after its messages have landed and while the second's are going in, so that no chat fails. Expect no chat_documents row for the deleted chat and no warning for its attached rows. Today the row is stored and the annotation gives a warning.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Gate (test file) | Phase | Fails on |
|---|---|---|
| `lib/llm/chat-background-model-chokepoint.test.ts` | P10 | a route that picks a cheap model or a seat's profile by hand |
| `lib/chat/lines/replay-door-chokepoint.test.ts` | P12 | `chats.addMessage(` in an import, a restore or Continue Elsewhere |
| `lib/chat/lines/line-door-chokepoint.test.ts` | P13 | a raw line writer outside `lib/chat/lines/` |
| `lib/database/repositories/chat-row-columns.test.ts` | P16 | a chat column with no answer in the one column table; an owned column that `update` accepts |
| `lib/chat/seats/seat-door-chokepoint.test.ts` | P20 | a seat writer called outside the module, casting and the archive service |
| `lib/chat/lines/file-reply-chokepoint.test.ts` | P22 | a character's reply built anywhere else |
| `lib/chat/turn-manager/turn-taking-table.test.ts` | P24 | a writer whose effect on the rotation changed |
| `lib/chat/chat-now-chokepoint.test.ts` | P25 | a close that reads the chat from before the turn |
| `lib/chat/room-change-policy.test.ts` | P26 | a room change with no policy, or `beside` with no reason |
| `lib/chat/delete-conversation-chokepoint.test.ts` | P27 | a conversation deleted without stopping its run (the door it names becomes `deleteEntity` with S11.P18) |
| `lib/services/staff-post-chokepoint.test.ts` | P29 | a Staff row built outside the door |

All are under `__tests__/unit/`. Each searches the whole tree with an allowlist, strips comments, carries one planted violation it must catch, and fails on an allowlist entry that is no longer needed. They use the shared walker in `__tests__/helpers/source-tree.ts`. S17.P5's test over the gates covers them once it has landed.

Code that reads, decides and writes is tested on a real in-memory SQLite database: the replay, the row mutations and the seat rules. A mocked failure fails as the real one does.

Live checks on the scratch instance: P11 (restore a backup with a long chat while another tab chats; import over a chat that is open), P21 (add a character to a running room), P24 (a full round with a parked Courier turn, cancelled and pasted), P27 (delete each kind of conversation during a reply). Each may be deferred, and so may P14's measurement; none holds up a later phase of this spec.

### S7.P38 — In Turns mode a round is everyone, every round

- **Why.** #1233, found in use on 2026-12-28 and worked out in the issue, which has a script that plays rounds through the real turn functions. In Turns mode every round after the first leaves out the character who spoke last: two AI characters give one reply for each press of **Next Round**, where the button and `help/chat-participants.md` promise that everyone speaks once.
- **Changes.** The four steps of the issue's fix plan, in one change. (1) In Turns mode, when an AI character's line or pass closes the cycle, the list of who has spoken is stored empty, not with that speaker in it: inside `advanceSpokenThisCycle`, with the mode passed in by `addMessage` and `spendTurnInCycle`. Other modes, and a cycle that the operator's own post or Skip closes, keep `[speaker]`. (2) In Turns mode `shouldChainNext` skips the rule for an operator without a seat and the pause for a room nobody has posted in; the closed cycle bounds the chain. (3) A present seat whose character is archived is left out of the close check, so a round with such a seat ends and never runs to the depth cap. (4) A switch to Turns from another mode clears `spokenThisCycleParticipantIds` and `cycleOrderParticipantIds`.
- **Needs.** Nothing. It lands before P24 and P25, which rewrite these functions and keep this rule.
- **Closes.** #1233.
- **Tests first.** Several rounds in a row, for every row of the issue's table, through `shouldChainNext` itself and not a copy of its rules; a character who passes, a turn of tools only, a queued character, a nudge, a seat that goes Absent or comes back between rounds; an archived character's seat; a switch from Normal to Turns partway through a cycle; no character twice running across two rounds; Normal mode, Storyteller and autonomous rooms unchanged.
- **Docs.** `rules/salon-turn.md`, CHANGELOG. The help pages already say what is right.
- **Flags.** B. Size small, risk medium: the order of turns in every chat in Turns mode.

## 8. Decisions

**Owner decisions that bind this spec:** D1 (the run stops for the owner at S7.P11 and S7.P24), D2, D3, D4, D5 (room turns in the server process, S4.P17: S7.P16, P19, P26 and P28 rely on it), D6 (a failed write throws), D7 (`editLine` takes the expected text, for S5.P25; S5.P33 adds it to `changeScenario`), D8 (a reply is kept; `fileReply` carries S12.P14's ending), D12.

**Settled in this spec:**

1. **"Delete memories too" takes the memories of the whole turn, and nothing reads the turn again. "Delete and regenerate" takes the same ones and reads what is left of the turn.** A memory is stamped with its holder's own last line of the turn, and a listener's with the turn's latest contributing line. (This decision first said "with the turn's last line", which is wrong: in a long turn most memories are stamped with other lines than the one deleted.) The question counts them.
   **Owner's ruling, 2027-01-01:** "Have it delete all the turn's memories, but have it warn the user." Built: the set is the whole turn's, as above. The question also says how many of the memories belong to other lines (`memoryCountBeyondLine`), and the dialog warns when that is above zero. A saved "Always delete memories" or "Delete and regenerate" still asks then, with the saved choice selected; when it is zero the saved choice acts at once, and "Always keep memories" never asks. That a saved choice still asks is the coordinator's reading of the ruling.
   **Coordinator's decision, 2027-01-01: a regenerated line does not ask, and neither does "Try uncensored".** The ruling is about deleting a message. A regenerate under its default setting retires the turn's memories and reads the turn again, as it did before S7.P1, so nothing is lost for good and nothing new is taken. To ask before most regenerates in any chat with two characters or a continued turn, and to hold the generation until the person answers, is a change nobody asked for. The warning belongs to the delete. (Overruled the same day, below.)
   **Owner's second rulings, 2027-01-01:** (1) a saved choice does not ask again, "as long as people were warned that the whole turn's memories are being deleted the first time"; (2) when the line that opened a turn is deleted, the memories of the replies it leaves go too; (3) a regenerate asks as a delete does. They replace the coordinator's reading and decision above. What was built is at the end of the S7.P1 entry in §9.
2. **Keystones, scene memories, episodes and fold memories stay when a message is deleted**, as they do for an edit. Nothing would write them again, and with "Always delete" saved, no question is asked. Overrule before S7.P1.
3. **With no profile to read with, "Delete and regenerate" keeps the old memories and says so**, as an edit does. Overrule before S7.P1.
4. **A pasted reply is cleaned like any other, and a cut is shown**, because the paste may hold a person's own edits. Overrule before S7.P2.
5. **The Courier's checkpoint is the time the bundle was made plus the rows still parked then**, not a list of every row it carried, which would grow with the chat. Overrule before S7.P3.
6. **Pause acts only on a running room.** Pausing a stopped, idle or finished room is refused. Overrule before S7.P4.
7. **An archived character is left out of a merge and refused by Add Character**, and the answer says so. Overrule before S7.P6.
8. **A private Staff row with no seat to receive it goes to the operator alone.** It is neither public nor dropped. Overrule before S7.P7.
9. **Two seats with one name: refuse, and say that more than one goes by it.** Guessing gives the object to the wrong one. Overrule before S7.P8.
10. **A by-hand job anchors on a present seat with a live profile, then the default profile, then the first.** Overrule before S7.P10.
11. **Imported chats keep the archive's activity date and are queued for search at once, in the backfill lane.** A restore already keeps its dates. S14.P3 builds this and S7.P11 only moves it. Overrule before S14.P3.
12. **No index on `memories.sourceMessageId`.** One query for all the lines replaces one per line. S13.P27 adds it if the measurement in S7.P14 asks for it. Overrule before S7.P14.
13. **Rename and the scoped Search and Replace rewrite the running summary.** They do not withdraw it: the summary still covers the same turns, and withdrawing costs a new fold. Overrule before S7.P15.
14. **`chats.update` is closed one column group at a time, with the gate first, on the one column table S6.P11 begins.** Overrule before S7.P16.
15. **The unused ways of removing a seat go from the API.** Overrule before S7.P20.
16. **A newcomer is `absent` until it has arrived**, not marked with a new field: every reader already respects `absent`, and a crash leaves a state the operator can mend. Overrule before S7.P21.
17. **A regenerate whose line was deleted or moved files nothing.** The text was written as the old speaker. Overrule before S7.P23.
18. **A cancelled Courier turn gives the turn back; deleting an ordinary line does not.** A delete changes the record, not the order of play. Overrule before S7.P24.
19. **The policies in §5.7's table.** Removing the character who is speaking is refused; any other may be removed at once. Overrule before S7.P26.
20. **Deleting a conversation stops its run and then deletes.** It is not refused, and a run that will not stop does not hold it. The stop is this spec's; the rows are S11's. Overrule before S7.P27.
21. **Taking a character in a running room keeps what the interrupted turn had said.** That is what Stop does everywhere else. Overrule before S7.P28.
22. **The line and seat doors are in `lib/chat`, and their data rules are in the repository.** Domain code that writes a line gets a narrow repository method, not a new upward import. Overrule before S7.P13.
23. **Only the memories of a changed line are handled here. The search render and the withdrawal of the summary are S6's events, which land first.** Overrule before S7.P13.
24. **A long transcript goes in by batches, outside one transaction, also for SillyTavern.** One transaction would hold the server until it ended. A failure is cleaned up by the caller. Overrule before S7.P11.
25. **The freeze of L114 is taken out early (S7.P32), and the item closes with the door (S7.P12).** The early part is a yield in the loops that exist. Overrule before S7.P32.

## 9. Outcome

**S7.P32, 2026-12-28. The replay loops let the server breathe.** On the old code a timer set before 500 rows were replayed fired only after the last one, for every caller. Each loop now yields every `MESSAGES_PER_TURN` (50) rows: `restore.ts`, `addImportedMessages`, both loops in `sillytavern-import-service.ts` and the one in `apply-chat-continuation.ts`. An import that replaces a chat does not yield, and the test holds that too. L114 stays open for S7.P12.

- **Departure: two loops in `sillytavern-import-service.ts`, not three.** S14.P2 made one of the wizard's two. S7.P12 has two to convert there.
- **Added: a sentence in `help/system-import-export.md`**, because a chat can now be seen before all its lines are in.
- The test also posts a line to the chat on the first turn the loop gives, for each caller: the line stands, every old line is in, and `messageCount` is the count of the rows. While the rows go in, the only reads of `chat_messages` are counts.
- A row still costs one `COUNT` over the chat's rows, so in a very long chat 50 rows are 50 counts between two turns. S7.P11 and S7.P12 end that.
- Left for the door (S7.P11, S7.P12): the turn order is still written after the last line (`settleReplayedChat`, `replicateTurnState`), so a turn taken while the lines go in is undone in the rotation. §5.5 has the door write it with the first batch.
- Left for S11.P25: a chat deleted while its lines go in leaves the later lines without a chat, because `chat_messages` has no foreign key and `addMessage` does not look. With the key those lines are refused. The door (S7.P11) should then stop at the first such refusal and say so once, not once for each line.
- Items struck: none; the row closes none.

**S7.P11, 2026-12-28. The replay door, for restore and `.qtap` import.** `chats.insertTranscript` (`lib/database/repositories/chats-transcript.ops.ts`) puts a whole transcript in, 500 rows to a transaction, and writes the chat's row once. `replayTranscript` and `replayWhatLands` (`lib/chat/lines/replay-transcript.ts`) stand above it; the second is for a chat that stays, and turns what did not land into warnings that name it. `restore.ts` and `addImportedMessages` use them. L116's tests failed before the fix: after an overwrite the version was equal to the old one (the route answered "unchanged") or lower (the tab dropped the answer). A mixed chat restored and imported through the door has the same rows, count, dates and rotation as through the old loop.

- **Added: the replace restore.** It makes a chat again under its old id just as an overwrite does, and only the window that ran it reloads. The wipe now reads every chat's version (`readTranscriptVersions`, handed back through `deleteUserData`'s `transcriptVersions`) and the restore passes each as the floor. The read is synchronous and comes straight before the tables are emptied, after the archive bundles are listed and the shells ended: the server answers other requests during those waits, and one line posted then would bring the restored chat to the very number the tab holds. If the versions cannot be read the restore goes on and logs it, because a damaged instance must stay restorable.
- **Departure: the version is `MAX(own, versionFloor) + 1`**, not `versionFloor + 1`. A line posted while a long transcript goes in has raised the row's own version already, and setting it back would freeze the tab that read it.
- **Departure: the turn order goes in before the first wait**, not with the first batch. Validating and encoding yields too, so a turn could be taken before the first batch and be undone by it.
- **Departure: the door queues no render.** The render names the speakers, and an import points the seats at the characters that are here only after its chats are in. So the import queues its own at the end, as the restore does; §5.5 allows that. `queueImportedChatRenders` is still where it was. S7.P12 can queue from the door, because a SillyTavern chat's seats are final when it is made.
- **A constraint of any kind refuses the row alone**, not only a taken id: S3.P3 set that rule for the overwriting import, and the door keeps it for all its callers.
- **Departure: the report also counts the messages that landed**, because system events land beside them.
- **Departure: no rotation is worked out for an archive that carries none.** The old replay left a guess at who had spoken this cycle. The chat now has none, and the next selection draws one.
- **Departure: `help/character-import-export.md` is unchanged.** A character file holds no chats.
- The count and the last date are read by the repository's own waiting reads, and the chat's row is written after them. If this process wrote anything in between (`total_changes()`), they are read again, up to five times. S3.P17's synchronous form can read both inside its unit of work and drop that.
- A failed read of the count or the last date fails an overwrite, whose transaction puts the old chat back. For a chat that is new it is a warning, as before.
- A chat deleted while its lines go in stops the door at the next batch, with one warning and no line left behind. S7.P32 had left that for S11.P25; its foreign key is still wanted for the other writers.
- `DatabaseCollection.encodeInsert` is new: the statement `insertOne` runs, not run, for a caller with a synchronous transaction of its own. S3.P17's `insertTranscriptSync` can use it. `MESSAGES_PER_TURN` moved to `lib/utils/sleep.ts`, so that the repository can read it without a new upward import; `message-plan.ts` hands it on.
- `replay-yields.integration.test.ts` now watches the table, because two of its five callers no longer call `addMessage`.
- `settleReplayedChat` is left for the SillyTavern paths until S7.P12, which also adds the gate.
- Items struck: none.

**S7.P33, 2026-12-28. Cases left by S7.P32 and S7.P11.** All four items failed before the fix and are closed.

- **L353.** `castChat` does everything after the row's creation inside `whileCasting` (`lib/chat/opening/castings.ts`), and `runOpening` waits for that to end before it reads the opening state. Before, the staff rows landed from the 51st row on, and an ad-hoc room was `running` with part of its history in.
- **Departure: the registration is in a file of its own**, not beside `openings` in `run.ts`. `cast.ts` had only a type from `run.ts`, and would otherwise load the whole opening. `opening-chokepoints.test.ts` (g) holds that casting never runs or awaits an opening.
- **Added: `waitForOpening` waits for the casting too.** A send asks it before it reads the opening state, and that state still says `done` in the moment between the row's creation and `'pending'`.
- **L354.** `TranscriptInsertError.chatGone` says that the chat was deleted. It is set at both stages, and also when a batch had failed for another reason before the deletion was noticed.
- **Departure: `replayWhatLands` throws in that case**; the plan had it report `gone: true`. Both callers create the chat under `insertUnderPolicy`, which turns the throw into exactly what is wanted: one warning that names the chat, no count and no mapped id. A flag could be overlooked by the next caller.
- **In a restore, the later rows are left out by asking which chats are here** (`withoutRowsOfAbsentChats`, `lib/backup/restore/absent-chats.ts`), once, when a chat of the backup did not come in. So a chat that was refused for another reason no longer leaves its open documents behind either, nor a warning for each of its rows. The kinds of row are held equal to `ID_FIELDS` by a test.
- An import points the memories of such a chat at no chat, or at the chat of the same id that is here. A restore keeps the id on the memory, as `ID_FIELDS` has it.
- **L355.** A 404 to either read makes `SalonChatData` forget its version, and any other failure keeps it. `readTranscript` answers `'gone'` for it, and `readSalonChat` throws an `ApiFetchError`, which carries the status.
- **L356.** The version is never below the clock. No reader relies on a small first version; two tests did, and now compare. L355 is still needed: the clock is the server's, and it can be set back.
- **Point 5.** The MCP discovery test holds the answer to `tools/list` until it ends. With the `timeout` taken out of the `listTools` call it fails, as it should.
- **Point 6.** `help/system-backup-restore.md` and `help/chats.md` say that a long chat can be in the list before all of its messages are.
- Left for S11.P25: a chat deleted after its own lines are in, while the import or restore goes on with other things, is still counted, and its attached rows are still tried. The key that phase adds to `chat_documents` refuses the last kind that can be stored.
- Left for S7.P12: Continue Elsewhere copies by `addMessage` and does not notice that its new chat was deleted. With the door it can stop at `chatGone`.
- Items struck: none.

**S7.P34, 2026-12-28. Cases left by S7.P11.** `lib/terminal/__tests__/pty-transcript-error.test.ts` waits for facts and no longer sleeps: the warning, the first line in the file, the closed stream, and the session's own `closed` after its exit. With every file thread kept busy at the start of each test, both old tests failed and both new ones pass. The help page on backups tells the warning with a count (messages that could not be written) from the warning for each message that is left out. `pty-manager.ts` is unchanged.

- **Departure: the S7.P11 line of the CHANGELOG is unchanged, and a new line says the same.** Lanes add lines to that file and do not edit those that are there. S7.P35 item 1 names the same line and has the same choice.
- S7.P35 item 1 also covers the help sentence written here. Its case in `help/system-import-export.md` is still open.
- The test reads the stream's `closed` flag and does not use `events.once`, which listens for `error` too and would hide a manager that does not. It also counts how often a transcript is opened, because a second one after the failure would write too late for the last check to see.
- Items struck: none; the row closes none.

**S7.P12, 2026-12-28. The replay door, for SillyTavern and Continue Elsewhere.** L114 is closed. Both loops in `sillytavern-import-service.ts` and the one in `apply-chat-continuation.ts` use the door. On the old code 2,000 lines cost 2,000 counts, 2,000 announcements and 4,000 writes of the chat's row; now each caller has the same number for 2,000 lines as for 20. `lib/backup/replayed-chat.ts` is deleted, and `replay-door-chokepoint.test.ts` refuses the name `addMessage` in the three places.

- **The batch is 200 rows, not 500.** With replies of about 1,500 characters a batch of 500 held the event loop for 40 to 110 ms, and with replies of 5,000 characters for 110 to 460 ms, on a machine under heavy load. At 200 rows the figures are 30 to 75 ms and 60 to 210 ms. The lines are encoded 50 at a time and are not the longest hold.
- **Departure: the wait at the end of a continuation stays.** The copies must be a millisecond apart, because a seat's history may begin between any two (#1025), and later than the link and the new seats, so they cannot be dated back. They therefore run ahead of the clock, by at most a millisecond a row, and what is posted next must sort below them. The old loop took at least as long. 2,000 lines take about 2 seconds, where they took 7 and more.
- **Turn state goes in first.** `remapTurnState` works all of it out before anything waits. The door writes the rotation; `isPaused`, `lastTurnParticipantId`, `activeTypingParticipantId` and `allLLMPauseTurnCount` are written just before. The new chat is read again after the rows, and again before the link is posted in the source chat. A read that fails there is not a deletion: the row read before stands, with a warning. The first read of the new chat is strict too: when it fails nothing is copied, and casting goes on with the chosen disguises, as before.
- **A chat deleted meanwhile.** `applyChatContinuation` answers `newChatGone`, and casting then records no disguise, does not retitle and queues nothing. **Added:** `castChat` answers with a 404 refusal; it would otherwise report a chat that is not there. A SillyTavern import fails and queues no render, title or memory job. The characters it made are S14.P4's.
- **Added: a rename made during the copy stands over the title for a disguised cast.** Casting retitles a chat whose seats wear a disguise, and it compared with the title read before the copy. `retitleForDisguises` reads the chat again, strictly, and leaves a title that has changed or was given by hand.
- **`updatedAt` keeps a later date** written while the rows went in, for every caller of the door.
- **Departure: a refused line fails a SillyTavern import**, as the old loop did, because the answer has no place for a warning. The other lines are in; S14.P4 removes them. A continuation logs what it left out, as before.
- **Departure: a SillyTavern chat is created with its count and its last date**, so that they are right although they cannot be read back.
- **Departure: the render of a continued chat is queued by casting**, after the chosen disguises, not by `applyChatContinuation`, because the render names the speakers. It uses `queueImportedChatRenders`.
- `replay-yields.integration.test.ts` now allows one batch between two turns for every caller; the two it held to 50 rows no longer add line by line.
- Items struck: none.

**S7.P35, 2026-12-28. Cases left by S7.P11.** Words only. `help/system-import-export.md` tells a save that failed partway (one warning with the count; delete the chat and import again) from a message that is damaged in the file (left out again by a second import). There, and in the paragraph on **Overwrite existing entities**, it says that records with nothing in them share one warning with a count (`withoutEmptyRows`) and that any other message left out gets its own. The sentences S7.P34 wrote in `help/system-backup-restore.md` agree with `refusedRowWarnings` and `replayWhatLands`, and are unchanged.

- **Departure: a taken ID is named only where it can happen.** A new chat from a `.qtap` file gets fresh message IDs (`remintChatMessageIds`), so the item on a new chat speaks of damaged messages only. An import that replaces a chat keeps the file's IDs, as a restore does, so the paragraph on overwriting names both.
- **Departure: the S7.P11 line of the CHANGELOG is not edited in the lane.** Lanes only add lines to that file. The corrected text of that line and of S7.P34's line is in the row's report, to be applied on `main` when the row lands.
- Items struck: none; the row closes none.

**S7.P36, 2026-12-28. Cases left by S7.P33.** Words only. `help/chats.md` now says in plain words what Continue Elsewhere does once the copy is in, in the section on continuing a chat and in the Green Room's bullet.

- **Departure: the opening messages are named before the outfits**, the other way round from the plan's example, because `OPENING_PHASES` runs in that order. They are called system messages, because a continued chat gets no opening line.
- **Departure: the bullet no longer says that nobody is arriving for the first time.** A continued chat can have new characters. You speak first because the greeting phase is for a fresh Salon chat only.
- Items struck: none; the row closes none.

**S7.P37, 2026-12-28. Cases left by S7.P33.** L437 failed before the fix and is closed. `restore` asks which chats are here every time (`withoutRowsOfAbsentChats`), and no longer only when a chat of the backup did not come in. The test is beside the restore case of S7.P33: two chats of 300 lines, and the first is deleted while the second is filling.

- The deleted chat is still counted in the summary, because it did come in. It gets no warning: the person who deleted it knows.
- Two unit tests of the restore now give their stand-in chats a `findExistingIds`, because it is asked in every restore. The words in `absent-chats.ts` and its log line say "not here" where they said "did not come back".
- Left for S11.P25, as before: a chat deleted after the check. Its rows are still tried. A foreign key refuses most kinds, with a warning each, and the key that phase adds to `chat_documents` refuses the open document. The rules file says so. A `.qtap` import has the same gap, for a chat deleted between its lines and its attached rows.
- Items struck: none.

**S7.P6, 2026-12-28. Seats, small fixes.** All four items failed before the fix and are closed.

- **L127.** The avatar switch draws present seats only. It takes an optional `enabled`: a request for what the switch already is writes nothing and queues nothing. The body is strict, so a misspelled `enabled` is a 400 and does not turn the switch over.
- **L133.** `announceRoomConverted` takes the seat and works out the name in force itself, so no caller can hand it a raw name. For a new or a returning seat it runs after the arrival, in a `finally`, because the conversion has happened whether or not the arrival works. `loadDisguiseLedger` still reads a ledger it cannot load as "no disguises", here as for every other notice.
- **L146.** A merge leaves out an archived character and lists it in `skippedArchivedCharacterIds`. The 400 for a merge that brings nobody says whether they were present or archived. Add Character answers 409 `CHARACTER_ARCHIVED`.
- **L147.** A returning seat's profile goes through the same rule as a new one's.
- **Departure: the character and the profile are checked in one new file, `lib/chat/seats/joining.ts`**, the first of the module S7.P20 makes. The new seat, the return and the merge each had a copy of a check, or none.
- **Departure: a return is refused before it is written, and before the room gate**, for an archived or an unknown character and when no profile is left. An unknown character used to get a seat that nobody could play.
- **Departure: a returning seat that held no profile gets its character's own default**, which is what its turns used already, and not the instance's.
- **Departure: a returning seat the operator plays does not keep a deleted profile**, as a new one does not.
- The old test of the switch, `__tests__/unit/api/toggle-avatar-generation.test.ts`, is replaced by the new one, which holds its cases too and goes through the route's dispatch.
- Left: the merge dialog lists archived characters, because `GET /api/v1/chats` does not say who is archived. It needs a field in that answer and a change to the page.
- Left for S7.P20: `update-participant` can set an archived character's parked seat active, and `castChat` seats an archived character that a request names.
- Items struck: none.

### S7.P3 — 2026-12-31

The Courier's delta. L134 is closed (#1538). A checkpoint is the moment a bundle was made, not the moment its paste arrived, and it never goes back (`lib/llm/courier/checkpoint.ts`); a row still waiting for its paste is not counted as said. The new field lives in JSON the chat and its messages already hold, so no column changed; it travels in exports, backups and both kinds of import, and a checkpoint an older version wrote is read as before. An outside coding tool wrote this row from a brief.
- Departures: none.
- Left: a tool result staged in the composer carries the browser's date, so a delta can delay it (a browser clock ahead of the server; new with the upper bound) or never carry it (staged before a bundle and sent after; older). A line that lands while a FULL bundle is being built is in no bundle and in no later delta (older). Two pastes at the same moment can lose one seat's checkpoint, which costs a repeated line or a full bundle; the `patchChatMap` row covers that column.
- Items struck: none.

### S7.P4 — 2026-12-31

Pausing a room. L121, L142, L149 and L153 failed before the fix and are closed, and so is the case left by S12.P36: the count that fails after a turn is handled below the second read of the room, by what that read says. Both budget ends go through `endRunForBudget`, and the entry check, the failed turn and the end-of-run check ask one question, `isRunAtRest`. The page needed no change: it rolls the badge back, shows the server's words in a toast and reads the list again.

The first version of the row let three sequences play more paid turns than before. They are fixed in the same commit, with the older faults in the same lines. `autonomous-room-sequences.test.ts` counts the turns, with the real handler, service, run-start core and schedule tick.

- **A Pause in the turn that crosses 90%** lost the near-end notice, and the run then got a last turn it was not owed: 11 turns for a limit of 10. The pacing now runs for a paused room, short of the limit. Only the fold and the next turn are left out. A stopped room gets no notice.
- **A Pause after a slot came due during the run** was followed by a new scheduled run within a minute. `slotAfterRun` (`autonomous-room-cron.ts`) moves such a slot on, for a pause by hand, both budget ends and a pause for use that cannot be counted. A slot still to come stands.
- **Paused time could be left out twice**, when the first turn after a Resume could not be saved or Quilltap restarted during it: about 200 turns where 12 were due. A failed turn now stamps the present time. The start-up reconcile takes the last sign of life: the latest of the last message, the run's start, or the time its turn job was queued or claimed. A job that is DEAD counts too, because the dispatcher's first start gives up a broken-off turn and can come before the reconcile (`autonomous-room-restart.integration.test.ts`, both orders).
- **The start-up reconcile pauses every room it can.** It reads the turn jobs once for all rooms. A job whose payload cannot be read is passed over with a warning that names it. When no job can be read, a room is paused by its own stamps. A room that cannot be paused does not hold back the others.
- **Bit 3 of `runMilestonesAnnounced`: the one last turn was taken.** It is decided in one place, with the turn's counts, so a pause by hand, for the day or for use that cannot be counted does not earn another. No column changed.
- **The pause counts from the end of the turn it was pressed in**, because the run worked until then. `runPausedAt` is moved there with the turn's counts.
- **A manual start uses up the coming slot**, as the help page says. It asked for the next time after now, which was that same slot; and a run that ended before the slot set it back, which `slotAfterRun` does not.
- **Several manual starts before one slot use up that one.** A stored slot further on than the schedule's next time shows that an earlier start has used that time up.
- **A daily pause written by an older version** has no `runPausedAt`. Resume takes `runEndedAt`, written at the same moment, if it is not from before the run began.
- **No run begins or goes on while the daily budget is spent** (`autonomous-room-daily-budget.ts`). Each slot, Start and Resume used to give the room one last turn. A scheduled start now moves its slot on and tells the room once a day. Start and Resume are refused with the reason. So "the room pauses again at once" in the help page became: it stays as it is, and a message says why. When the day cannot be counted, the check before the turn pauses the room, as before. That holds for Resume also when the settings cannot be read; a start is then refused.

Departures and what is left:

- **Departure: the turn's counts are written after the second read, not before it.** A run that began, or a stop that came, while the use was being counted no longer gets the old run's counts. It narrows L123, which stays with S7.P19. When the room cannot be read, the counts are still written, as before.
- **Departure: a run that is over or in error is also left alone by the two checks after a turn**, not only a paused or stopped one.
- Left for S7.P19: the gap between the check and the write. In a job it lasts until the batch is applied; in the server, between the read and the update of Pause, Resume, Stop and Start. A Resume in that gap can find a `runPausedAt` written back on the running room. The card's time readout would take it for the end of a run that is over, so Stop, both error transitions and the end of a run for its own limit clear it. The checks before a turn go by the room as it was read when the job began.
- Left: a restart does not move a slot that came due during the run: the first tick begins a new run over the paused room with its counts at 0. Older.
- Left: a last turn that cannot be saved is given again on Resume (5 paid calls for a limit of 3). Older.
- Left: `beginAutonomousRun` does not look at the run state, so a tick with an old read can replace a run that was started by hand meanwhile. Older.
- Left: a run that ends in error, and one paused because its turn could not be saved, do not move a slot that came due during the run, so the next tick begins a new run. Older.
- Left: paused time is left out twice when Resume finds a turn that still waits from before the pause and Quilltap goes down before that job is claimed. Nothing stored then tells when the Resume was.
- Left: the notice of a pause for the day says "The room will resume when the budget rolls over", also in a room with no schedule, which stays paused until somebody clicks Resume (both places in `autonomous-room-turn.ts`). Older.
- Items struck: none.

### S7.P5 — 2026-12-31

A room's turn that is still working. L119 failed before the fix (a disguise went on in a room paused while its turn job was `PROCESSING`) and is closed. `whatKeepsRoomBusy` (`lib/chat/room-busy.ts`) is the one question, and `loadRoom` and `handleRebuildSummary` ask it in place of their own look at the run state. It counts after a Stop too, and after the operator took a seat and the room became an ordinary chat. `room-still-finishing-a-turn.integration.test.ts` has real job rows.

- **Only `PROCESSING` counts.** A waiting turn has read nothing, and finds the room paused when it runs. A row left by a server that died is given up when the dispatcher first starts, and one that nobody has at work by the stuck-job sweep (every five minutes, for a job claimed more than ten minutes ago). A turn that a handler still has counts for as long as it runs.
- **Added: a hand-back that could not be written is made again.** When `markFailed` failed for a job whose child had gone, its row could stay `PROCESSING` for a long time, or until Quilltap was restarted, and the room was refused as long: the sweep stops with the queue, and after five crashes it does not run again. `handBackAgain` (`job-dispatcher.ts`) makes that write at the next start of the queue, and when a start is asked for after five crashes: one pass for all who ask, ended at the first sign of a locked database, and after a failed one not again for a minute. It is not a reset at every start: jobs can be in flight, settling or running in the server when the dispatcher starts again.
- **Departure: the question is asked in a turn on the connection.** A finished turn is marked completed first and its writes are replayed after that in the same transaction. Asked in between, on the same connection, the queue said "no turn" with half of it landed.
- **Departure: a code of its own, `TURN_IN_PROGRESS`.** The dialog turns `RUN_IN_PROGRESS` into "Pause it", which is no help in a room that is paused. The rebuild's 409 has the sentence and no code, as its other one.
- **Departure: `findWorkingForChat` answers ids**, not rows, in one query, and passes over a row whose payload is broken.
- **Departure: also `help/disguises.md`, `help/chats.md` and the text of API.md**, which named the refusals.
- **Added: `lib/chat/room-busy.ts` is in the domain layer** by a path rule, because the disguises ask it.
- No tool changes a disguise, so no turn can be refused by itself. A fence lets only the operator's route call the operations.
- Left for S7.P26: a run started, resumed or begun by its schedule between the answer and the change. The turn then overlaps the change, as it could before.
- Left for S7.P26 and S4.P17: the wait has no upper limit while a live handler runs. A model call of ten minutes means ten minutes of refusals, and Stop does not clear it.
- Left: after Stop Queue, a row whose hand-back failed keeps the room refused until the queue is started again, which every new job does too.
- Left: while the queue runs, a failed result whose `markFailed` is refused is remembered, but nothing makes the write again until the sweep (10 to 15 minutes) or the next start. The room is refused that long.
- Left: after five crashes, a start asked for while the instance is locked is not remembered, so the unlock hands nothing back. The next ask does.
- Left: when a failed result's `markFailed` throws, the hook that pauses the room does not run. The schedule tick looks for such rooms. Older.
- Left: the fences do not see `chat['runState']` or a comparison through a cast.
- Left: other jobs can still carry the old face, as a picture begun before the change does. Older.
- Left for S7.P26: what does not ask at all, in a running room or a paused one: seats, take-over, scenario, merge, outfit, inventory (`beside` in §5.7), and deleting the chat.
- Left: editing, deleting, re-attributing or regenerating a line withdraws the summary through `invalidateContextSummaryIfMessageCovered` without asking, also while a turn is being written. Older; §5.7 has no row for it.
- Left: a room that became an ordinary chat while its turn was being written takes a send beside that turn, because `refuseSecondRun` knows only the streams of this process. S4.P17 ends it.
- Items struck: none.

### S7.P1 — 2026-12-31

Deleting a message. L122, L130, L136 and L139 failed before the fix and are closed. The line goes first, and `settleMemoriesOfDeletedLines` deals with the memories after it. `memoriesOfLines` is the one answer for the question and the delete: the AUTO rows of the whole turn, and every line-bound row stamped with the deleted lines themselves, a hand-written one included (§5.2). It is the only place that decides which memories go. `message-delete-memories.integration.test.ts` has a real database that refuses the one delete or the other.

- **For S1.P28: the strict scope in `DELETE` (`server/routes/v1/messages/[id]/route.ts`; since 2027-01-01 `judgeStrictly` in `lib/api/line-memory-choice.ts`) must be on its list.** The write under it already throws by itself since S1.P12. What the scope still does is make `findChatIdForMessage` and `getMessages` throw, which else answer "no such message" to a failed read.
- **`memories.findBySourceMessageIds` reads raw and throws**, as `findStoredRowsByChatId` does, so a memory that does not validate is counted and goes with its line. A row whose source, kind, tier or keywords cannot be read is kept. The edit notice, the edit's regenerate, the reread job's first step and the fallback of `regenerate-swipe.service.ts` use it too. `countBySourceMessageIds` had no caller left and is gone.
- **The memories are looked up again after the delete.** One stamped with the deleted line since the count goes too; of other lines' only those that were counted. The answer says what went.
- **A reread also retires what was stamped with the deleted line meanwhile.** `reread.messageIds` holds the deleted ids beside the line that is left, and `retireTurnMemoriesBeforeReread` takes the rows of ids that are no longer in the chat. `TurnRereadPayload` has a third reason, `message-cascade`.
- **Deleting the line that opened a turn** leaves its replies to the turn before. Decided during the run, 2026-12-31: the memories of the turn before STAY, and only the lines that joined it are read. The reread carries `fromLinesOn`: it retires and reads from the first of those lines on, waits for a running job of the turn, and takes the new version of one that was regenerated since. It never joins a waiting live job, and no live job or backfill joins it (`mayJoin`, new in `MergeRule`): a clear-up reads nothing, so a new reply whose job joined it would never have been read. A waiting reread whose own opener goes is handed on the same way (#1130), which would otherwise have retired them, and one that already had `fromLinesOn` goes on with its own lines only; a backfill is still handed on whole.
- **A line that fed extraction nothing** (blank, silent, a tool row) takes none of its turn's memories with it, asks nothing and queues nothing, unless a memory is stamped with that very line; then it is asked about, for that memory alone. A listener's memory could be stamped with a blank reply. It now carries the last line that says something (`latestContributionMessageId`). `isReadByExtraction` and `isCharacterContribution` stand beside `buildTurnTranscript`, which goes by them too. A turn whose only reply is blank therefore makes no model call.
- **Staff rows are not among a turn's sources** (`locateMemorySource`): a Carina answer in the turn keeps its memory. That corrects the edit, the swipe re-roll and the reread job as well.
- **Nothing left to read, no job and no promise.** The question carries `rereadable`, from the function the delete uses (`restOfTurn`); the dialog then leaves out the third choice and says why. The line of a user who plays no character forms nothing by itself.
- **A job of the turn that runs while a line is deleted** is followed by a reread, or, when none is asked for or nothing is left, by a job that retires what it stamped with the deleted line and reads nothing.
- **The premise of §8 decision 1 is not what the code does.** A memory is stamped with its holder's own last line of the turn (`self-turn.ts`, `other-turn.ts`), and only a listener's with the turn's last. Whether "Delete memories too" should take the whole of a long turn is with the owner; the answer changes `memoriesOfLines` alone.
- **With no memories and no running job there is no reread**, also under a saved "Delete and regenerate": there is nothing to replace, and a turn not read yet has its own job.
- Departure: two more fields in the answer, `memoryJobId` and `memoryDeleteFailed`. A line that is gone while its memories are not is a 200 that says which half failed, as the edit's answer is, because the page must take the line away.
- Departure: the question carries `memorySource`, so that the dialog can say "this answer" for a Carina answer, whose count is not a turn's. It uses the words of the edit notice (`memorySubject`).
- Departure: **Resend** removes a blank reply with `KEEP_MEMORIES`. Asked plainly, the server would now answer with a question when the turn has memories, and the blank line would stay.
- Departure: the empty `chats.update` after a delete is gone. It changed nothing, and its failure would have called a finished delete failed. A summary that cannot be checked afterwards is logged as an error, and the delete stands.
- Left for S7.P14: both re-attributions read with `findBySourceMessageId`, which drops a damaged row and takes a failed read for none, and they retire before they move the line.
- Left: a job of the turn that is running during **Delete memories too** has read the deleted line. What it stamps with that line goes; what it stamps with other lines of the turn, and may have drawn from the deleted one, stays, since nothing reads the turn again. The same holds under "Delete and regenerate" when nothing is left to read. The job of a Carina answer or of a fact is not looked for.
- Left: a speaker whose lines are more than eight back counts as new to the turn (`priorSpeakerIds` in `other-turn.ts` comes from `priorSlices`, cut at `PRIOR_CONTEXT_MAX_MESSAGES`), so kept lines can be read as new for it, and it gains a second memory of them. Deleting the opener after a long turn with a reread does it, and so does a plain nudge. Older.
- Left: two deletes sent in the same instant can queue two rereads of a turn, because `enqueue` looks and then writes. They run one after the other and the later retires what the earlier wrote, so it costs model calls and no memory. A reread that waits is joined.
- Left: a retry of a reread is a paid job over the whole turn, as for an edit.
- Left: a holder who had no line in the turn before the joined lines may be shown that turn's earlier lines as new (bug 245's rule for late observers), and form a memory of them.
- Left: a hand edit of an established fact retires its rows without asking `outlivesItsLine`, so a keystone among them goes; a delete keeps it. Older.
- Left: when a regenerated reply cannot be read again for want of a profile, the old line's memories are removed, where a delete and an edit keep them. Older.
- **The owner's ruling, 2027-01-01** (§8 decision 1): all of the turn's memories go, and the person is warned. It settles the premise noted above. `memoriesOfLines` takes the same set and now also counts `beyondLine`, from the same rows. `mustAskFirst`, beside it, is the one rule for when to ask, and the server applies it: `memoryAction` alone is a saved choice, and with `skipConfirmation=true` it is the answer of a person who was asked. The page no longer skips the question by itself.
- **A saved "Delete and regenerate" that cannot read the turn again does not ask.** With no profile, or a damaged memory setting, the memories stay, so there is nothing to warn of. The question and the delete go by the same plan (`planRestOfTurn`).
- **A regenerate does not ask (coordinator's decision, 2027-01-01, §8 decision 1).** For one commit it did, and "Try uncensored" with it. That is taken out: both answer, retire and queue as before the ruling, and the integration file pins it. The ruling is about deleting; a regenerate reads the turn again, so nothing is lost for good.
- **An answer covers what the person was warned of.** The page sends back the number it showed (`warnedOf`), and the server asks again, with nothing deleted, when more memories of other lines would go by now: a job wrote some, or another window deleted the turn's opener and the line joined the turn before. `skipConfirmation=true` without `warnedOf` acts as before. The count is the last thing awaited before the delete, and it names the memories of other lines that may go (`othersToTake`). One written for another line after it, before the line is gone, stays.
- Left: under "Delete and regenerate" the reread's own job first retires what the turn has by then, and draws all of it afresh. A memory of another line written after the count is replaced so, without a question.
- **The owner's second rulings (2027-01-01), built the same day.** `askAboutLine` in `message-edit-impact.ts` is now the one door for a delete, a regenerate and "Try uncensored"; `mustAskFirst` holds the rule, and `settleMemoriesOfLines` (was `settleMemoriesOfDeletedLines`) settles both acts. The requests are read by `lib/api/line-memory-choice.ts`, which holds the strict scope that was in `DELETE`: that file is the one for S1.P28's list.
  - **(1) A saved choice carries a mark**, `onMessageDeleteCoversTurn` / `onSwipeRegenerateCoversTurn` in `memoryCascadePreferences`, default false. With it the server acts at once. An older saved choice has none, and is asked about once more with the choice selected and the tick box ticked; confirming it writes the mark. No migration and no change on restore: a missing mark reads as false, which is the truth about it. The dialog's tick box and the settings card say what a saved choice covers.
  - **(2) `memoriesOfLines` already took the replies' memories** when the opener said something. What it left out was an opener with no words (pictures alone), which counted as a line that fed nothing. An opener now always brings its turn's. The memories of the turn the replies join stay, as before.
  - **(3) A regenerate asks before anything is generated.** The question is a 200 with JSON where the stream would be. `onSwipeRegenerate` defaults to `ASK_EVERY_TIME`; a stored `DELETE_MEMORIES` with no mark may be the old default, so it is asked about whenever there are memories. "Delete" and "delete and regenerate" do the same for a regenerate, as before, so the dialog and the card offer one of them.
  - Departure: with no profile to read the turn again, a regenerate keeps the memories and says so, as a delete and an edit do. Before, it removed the old line's. That closes the "Left" above about it.
  - Departure: a caller that regenerates with nobody to ask must say `memories: 'keep'`; there is no default and no such caller.
  - Left: a job of the turn that is running, or waiting, when the opener is deleted with "Delete memories too" can still write memories stamped with the replies. It is the same gap as for any other line of the turn, noted above.
- Items struck: none.

### S7.P2 — 2027-01-01

The Courier's paste. L129, L148 and L157 are closed. The order is now: read, clean, ask again whether the turn still waits, unpause, save the reply, and then the checkpoint, the delivery, the render and the after-turn work, each failing alone.
- What the row leaves is #1610.
- **Items struck: L115, as it was read.** A write that fails has thrown since S1.P12, so the route already answered an error and spent nothing; the phase's own test passes on the old code. What was left of it is fixed here: when the row had gone by the time the reply was written (the turn cancelled in another window), the route dropped the null, spent the informs and letters and answered success. It is a 404 now.
- Added: a chat unpaused for a reply that then cannot be written is paused again, because its turn still waits. The phase's order would have left it running.
- Added: the waiting row is read again just before the writes, since cleaning the text reads the cast. A second paste handed in during those reads no longer overwrites the first. The checkpoints are read again before they are written.
- Added: a paste with no words of the seat's own (blank, or a name tag alone) is refused with a 400. It would have been filed as a silent line.
- Added: `cancel-external-turn` had the fault of L148 in its own order (it deleted, then unpaused), so it unpauses first now.
- Departure: the profile is found before the reply is saved, not after. A failed read is then an error that can be tried again, and not a reply without memories. A damaged profile gives way to the next one, and no longer refuses the reply.
- **For S1.P28: the two strict scopes in `messages/[messageId]/route.ts` (`unlessDamaged` and `readCourierChat`) must be on its list.** The finders of chats, characters and profiles still answer null for a read that failed. Without the scopes the reply was filed and its after-turn work ran on another profile or not at all, and a chat that could not be read was answered as a 404, for a paste and a cancel alike. `failed-reads-in-routes.integration.test.ts` proves both on a real database.
- Departure: the notice of a cut is a toast that the bubble raises, and it stays until it is closed. The bubble itself goes when the reply is filed. `cleanReplyAsSeat` answers `cutAt`, the name at which it cut.
- Left for S7.P22: `preservePartialOnError` (`primary-stream.service.ts`) strips the seat's own tag and does not cut at another character's line.
- Left: a seat whose character has gone or whose vault cannot be read has no name terms, so its paste is filed uncleaned. A seat removed from the chat while the turn waited is not in the cast that is read at the paste, so a line for it is not cut.
- Left: a paste whose first line, after the seat's own tag, is another character's is filed whole with no notice: `cleanReplyAsSeat` never empties a reply, for every reply alike. It also does not know a label in Markdown bold. The help page says both.
- Left: between the second look at the waiting row and the save there is still the write that unpauses the chat. Of two requests that arrive at almost the same moment, both can be taken: the second paste then overwrites the first, and a cancel beside a paste can delete the reply just filed. `updateMessage` has no condition on what it replaces.
- Left: when the delete of a cancel fails, the chat stays unpaused with the turn still waiting; only a paste pauses it again. The same state is left when that repeat pause fails too. The turn can still be settled from its bubble.
- Left: the other actions of this route (the danger flags, saving a picture, "Try uncensored") still answer 404 for a chat that could not be read. They change nothing then. S1.P24 to S1.P28 make the finder throw.

### S7.P8 — 2027-01-01

Two people with one name, two projects. L141 and L145 failed before the fix and are closed. `findReceivingSeat` (`lib/characters/outward/receiving-seat.ts`) answers who a hand-over by name means, for `inventory_give`, its route and `wardrobe_create`; `matchSeatsByOutwardName` is its pure half. `remove-chat` answers 409 for a chat that is not in the project.

- **Departure: both callers share the whole question, not only the matching.** They had one copy each of the read of the room, the viewer and the cast. `wardrobe_create` read the characters with their vaults, so a namesake whose vault could not be read was left out, and the gift went to the other one in silence. The rows alone are read now. A failed read throws; before, `inventory_give` took it for a seat that is not there.
- **Departure: an archived character is left out when another goes by the name**, as the giver is. It cannot receive anything, so nobody else can be meant.
- **Added: one character on two seats (L140, open) is not two people.**
- **Added: `wardrobe_create` takes a character id as `recipient`, as `inventory_give` does, and Run Tool sends one when two share a name.** With the refusal alone, the operator could not have given a garment to either of them from that form. The tool's description to the model is unchanged.
- **Added: `whisper`** refused already when two share a name, but counted the whisperer as one of them. A whisperer who shares a name with one other reaches that one.
- **Added: `remove-chat` reads the chat in the strict scope**, so a failed read is an error and not "no such chat". For S1.P28: that scope is a second one in `projects/[id]/actions/chats.ts`.
- A second press of the remove button answers 409 too, because the chat is then in no project.
- Left for S7.P18: `moveChat` with `onlyFrom` puts the check of `remove-chat` into the write. Until then a move that lands between the two is undone. `handleDeleteProject` has the same gap between its list of chats and each write.
- Left: a character whose row is damaged has no name to compare, so a namesake in that state is not counted.
- Left, the same rule in other places, where a name picks the first match or the oldest: `{{name}}` in an image prompt (`lib/image-gen/prompt-expansion.ts`, the room and then the workspace), `aboutCharacter` in `search` (`search-scriptorium-handler.ts`), and `lib/services/character-resolver.ts` (`send_mail`, the log filter, Carina), where the oldest wins by its own documented rule.
- Left: Run Tool's `whisper` form offers two namesakes by one name, which the tool refuses, because `whisper` takes no id. The **Give to…** menu sends an id, but shows two namesakes with the same label.
- Items struck: none.

### S7.P7 — 2027-01-01

Who a Staff line is for. L117, L131 and L132 are closed; each test failed on the old code. Items struck: none.
- The audience and the roster of an announcement composed in character are named through `loadAnnouncerCast` (`lib/services/announcer/audience.ts`): `loadOutwardCast`, seen by the announcing character's seat, or by the room when it has none. A read of the disguises that fails fails the preview, and no model is asked.
- Two small functions in `lib/schemas/chat.types.ts` hold the two rules. `seatsOrOperator` is the one §5.10 names: S7.P29 takes it into the post door. `whisperScopeOf` is the turn's rule for its own whispers; `resolveCast` and the refresh after a fold both ask it.
- Departure: `resolveAnnouncementAudience` takes the announcing character's id and names nobody without one. Posting an announcement and sending an Inform only check the ids, so they no longer read names that they do not use, and a failed read of the disguises does not refuse them.
- Departure: `isOperatorPartyToWhisper` compares with the fixed id of the one user (`lib/auth/single-user-id.ts`), as the Lantern's and the Librarian's notes to the operator already do. So nothing in `web/` had to change but a test.
- Departure: the sweep of an untargeted row is in `sweepPriorWhispers` itself, so the turn's own recall whispers, left untargeted from when the chat had one seat, go too.
- Added: a custom tool's error and the outcome of a private run fell to the whole room in the same way when nobody rolled from a seat. They use `seatsOrOperator` too.
- Seen by the operator: the recalled conversations of a chat with one model seat are now a whisper, so they show only with All Whispers, as they already did in a chat with two.
- Left: an untargeted list of recalled conversations stays until the next one is posted for a seat. A fold that finds no related conversation posts none, so it sweeps none. A seat that joins a chat that had one seat can read that seat's list until then.
- Left: a private question asked from a seat taken over with **Speak as** is answered to that seat, and Staff whispers to such a seat stay behind All Whispers (#881), so the operator does not see the answer at once.
- Left for S7.P29 and S7.P30: the other writers that take a list of seats still store an empty one as public.

### S7.P9 — 2027-01-01

After a round, after a reply. L118 and L154 are closed; each test failed on the old code. Items struck: none.

- `runStorytellerRound` answers `{ ended, spoke, housekeeping }`; `lastOutcome` is gone. `housekeeping` is the context of the last turn that saved a line. The item names a last speaker who passed or failed; one who yielded, was stopped before a word, or only used tools lost the round's work in the same way, and is covered too.
- `readPauseNow` (`lib/services/chat-message/pause-now.ts`) is the one reader of the pause at a turn's end: for the finalizer (a scripted opener too), the recovery return and `silentResult`. A read that fails, or a chat that has gone, answers the pause the turn began with, so a saved reply never fails for it. `spendTurnInCycle` no longer answers a pause of its own.
- Added: the scene and the render follow a round in which anybody spoke, as they follow a chain. Before, a round whose only line had no context (a reply saved by the request-limit recovery, or a turn of tools) was not rendered, so the line was not searchable.
- Added: a round that was played but cannot be closed logs the error and goes on to the after-round work. Before, the failed write threw and the lines lost their memories. The round stays `running` on the board until the next post, which closes every round left unclosed.
- Departure: the test of L154 is a new file, `resumed-during-the-reply.test.ts`, and not in `turn-orchestrator.test.ts`, which mocks the parts that the fault lies between. `storyteller-round-housekeeping.test.ts` is new too: it runs the round through its stream.
- Left for S7.P22: a reply saved by the request-limit recovery carries no context for the after-turn work and no `closedCycle`. A turn or a round whose only line it is gets no memories, and Turns mode does not stop after it when it was the round's last. The same holds for the part of a reply that is saved when its turn then fails.
- Left for S7.P25: the other fields that a close reads from the chat as it was (`participants`, take-overs).
- Left, seen and not changed: `closePass` (`turn-outcome.service.ts`) and `skipUserTurn` (`server/routes/v1/chats/[id]/actions/turn.ts`) post the Host's turn-pass line before the cycle is written. In `closePass` a cycle write that fails is logged and the line stays.
- Left: a Resume that arrives after the turn has read the pause and before the chain looks at the answer is still missed. Nothing waits on a model there.

### S7.P10 — 2027-01-01

The model a by-hand job uses. L125, L126 and L150 are closed; each test failed on the old code. Items struck: none.

- `lib/llm/chat-background-model.ts` holds `resolveChatBackgroundModel`, and the two pure parts it is made of: `liveSeatProfileOf` and `anchorProfileFor`, for a caller that goes through many chats and reads the profiles once (the danger scan, the fold catch-ups). `presentCharacterSeats` is in `lib/schemas/participant-seats.ts`. Profiles are read with the strict finder and both model settings are required, so nothing is cleared on a failed read or a damaged setting: `reclassify-danger` and `rebuild-summary` cleared first, or took a failed read for "no profiles".
- **Departure: there is no `NO_CHEAP_MODEL`.** The ladder (`getCheapLLMProvider`) always answers a model for an anchor, so the code could never be given. The routes' answers for it went.
- **Departure: a third argument, `preferredProfileId`.** A `TITLE_UPDATE` job names the profile of the turn that asked, and keeps it while it exists. Before, a job whose profile was gone failed on every attempt; now it goes to the seats'.
- **Departure: the answer carries the settings it was made by**, which `applyAutoTitle` needs, so they are not read twice.
- `startRegenerateAll` has no chat, so it asks `pickProfileId`: the default cheap profile, the default, the first. S4.P5's and S5.P2's parts of it are unchanged, and a damaged stored value of either setting is tested with the real reader.
- Converted with them, by §5.11's "callers that need a live profile": the fold catch-ups, the episode job after a scene close is removed, and the profile a history is drafted on (which still ends at the default profile, not the first). A chat none of whose seats names a profile is now caught up on the default one, where it was skipped.
- Converted too: what `CHAT_DANGER_CLASSIFICATION` and `SCENE_STATE_TRACKING` fall to when the profile they were queued with is gone. It was the first profile.
- Seen by the operator: a by-hand extraction no longer runs on the profile of a seat the operator plays, nor straight on the default cheap profile; the model called is still the one the Cheap LLM settings choose. It is refused only when there is no profile at all.
- Seen by the operator: an edit, a delete or a regenerate that reads a turn again does so on the default profile when no seat has a live one. "No connection profile is available" now means that there is none.
- Left: `CONTEXT_SUMMARY`, `MEMORY_EXTRACTION` and `MEMORY_REGENERATE_CHAT` fail when the profile they were queued with is deleted before they run.
- Left: `CHAT_DANGER_CLASSIFICATION`, `SCENE_STATE_TRACKING` and `CONTEXT_SUMMARY` read the profile with `findById`, which answers null for a failed read until S1.P24 to S1.P28.
- Left: three places outside a by-hand job build the same selection themselves: the fold (`lib/chat/context-summary.ts`), the scene tracker and the turn (`turn-preparation.service.ts`, `pre-compute.service.ts`). They have a profile already and take the desk where they should.
- Left: `lib/pascal/llm-consult.ts` falls to the first profile, and not the default one, when the ladder needs an anchor.
- Seen by an API caller: `reclassify-danger` with no connection profile answers 400 and keeps the last verdict. It cleared the verdict and answered 200. Nothing in the app calls it.
- Seen by the operator: a damaged Concierge setting now refuses a title by hand, a recall replay and a summary's rebuild too, because it chooses the desk.
- `API.md` states the rule in one section, The profile by-hand work runs on; `chat-background-model-documented.test.ts` fails when a chat action that asks the resolver is missing from it.
- The fence on a seat picked by hand also sees `participants.filter(...)` of which one is taken on the spot. A list kept in a variable and indexed later is not seen.
- `resolveHistoryRoute` reads the profiles once, strictly; it read them twice.
- Left: a SillyTavern import (`queueMemoryExtractionJobs`) queues its extraction on the first character seat that names a profile, unchecked. The seats were made in the same request.
