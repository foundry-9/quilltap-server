# Feature: Chat as a character, or run an autonomous room

**Status:** Designed 2026-12-14. Implemented 2026-12-14 (all five phases, 4.19-dev, #671). The hand pass under [Tests](#tests) was walked on V4test the same day and passed, after one fix it found (below). The operator's answers are the [decisions of record](#decisions-of-record).

**As built.** The SillyTavern import creates its chat without `castChat`, so the `allowSeatless` option and its grep-test were not needed and were not added. `seatlessOperatorRoundAnswered` and the seatless user-presence branches stay: asking the cast to continue in an older seatless chat reaches them. The default seat rule also never adds back a character the operator removed from the cast in that dialog. The room's conversion stops the run through `stopAutonomousRoom` and cancels pending `AUTONOMOUS_ROOM_TURN` jobs in `convertAutonomousRoomForOperator`; the repository door writes `chatType` and the reset. The client re-reads the chat after a conversion; the autonomous-rooms list follows the `autonomousRooms` realtime topic.

**Hand pass, 2026-12-14.** On V4test: a chat started as two flagged characters with one AI character took a line from each played seat under the right name, and the mode switch restored the ticks. From a character page with no default partner the picker opened expanded with the blocker reason; with one, it folded to **Chatting as** with **Change**. A room scheduled every five minutes, taken over during a run, became `salon` with its schedule and budgets cleared, left the autonomous list, and the next slot fired nothing; the grace turn that was already being written when the run stopped finished and was kept, which the help page and the confirmation now say. A SillyTavern chat imported with the user's speaker skipped showed the seatless notice, and **Take over a character** restored the composer. The pass found one fault: a default partner changed on the character page and followed at once by **Start Chat** seated the old partner (or none), because the lists were re-read before the write landed and the dialog seated from a cached roster while a re-read was in flight. Fixed in `useCharacterAutosave` (`refreshListsFor`, `defaultPartnerId` among the list fields) and `useNewChat` (the seed waits for the roster to settle). It also showed a fault older than #671, filed as #672: once the operator has taken over every character present, the model still answers as the first of them.

Every Salon chat is one of two things. Either the operator **chats as** one or more characters in it, or it is an **autonomous room** and the operator plays nobody. The third state that exists today, "chat as yourself" (an ordinary chat where the operator has no character), is retired: it cannot be created, and a chat already in that state cannot be written in until the operator takes a character.

The New Chat dialog makes this choice in one place, directly below **Select Characters**, and lets the operator play several characters from the start.

## Vocabulary

| Word | Meaning |
|---|---|
| **played seat** | A CHARACTER participant with `controlledBy === 'user'`. Durable ownership. |
| **taken-over seat** | A participant listed in `chat.impersonatingParticipantIds`. `controlledBy` stays `'llm'` (the impersonation overlay). |
| **user-driven seat** | Either of the above: what `isUserDrivenSeat` (`lib/schemas/chat.types.ts`) answers. |
| **seatless chat** | A `chatType: 'salon'` chat with no active user-driven seat. |
| **ordinary chat** | A `chatType: 'salon'` chat. |
| **mode** | In the New Chat dialog: *Chat as* or *Autonomous room*. |

## The rules

1. **A new ordinary chat has at least one played seat and at least one LLM seat.** The dialog and the server both enforce it.
2. **A new autonomous room has at least two LLM seats and no played seat.** Unchanged, but checked on the resolved seats (see [Casting](#casting-server)).
3. **The two modes are exclusive.** The dialog cannot express both.
4. **Any character can be played.** "You play this character" on a character only decides who is pre-ticked.
5. **Several characters can be played from creation.**
6. **A seatless chat is read-only for the operator's own voice.** It opens, scrolls, exports and continues elsewhere, but nothing can be posted as the operator until a character is taken over or added.
7. **Taking a character in an autonomous room turns it into an ordinary chat for good.** It is the only way `chatType` ever changes on an existing chat.
8. **Giving up the last user-driven seat in an ordinary chat is allowed.** The chat becomes seatless and rule 6 applies. It does not become an autonomous room.
9. **SillyTavern imports are exempt from rule 1.** They may still produce a seatless chat, which then falls under rule 6.

## Known state (2026-12-14)

- The dialog is `components/new-chat/` (`NewChatModal`, `NewChatDialogBody`, `NewChatForm`, `CharacterPickerPanel`, `hooks/useNewChat.ts`). Its only mount is `components/providers/new-chat-provider.tsx`.
- "Who the operator plays" has two controls that disagree. The **Play As (Optional)** dropdown in `NewChatForm.tsx` is single-choice and hands any other played seat back to the LLM. The per-seat **Play As (User)** option in `CharacterPickerPanel.tsx` (a fake connection profile, `USER_CONTROLLED_PROFILE`) allows several.
- The autonomous choice is a checkbox, **Make this an autonomous room**, first inside the **More options** fold, disabled while any seat is played.
- The server already accepts any number of played seats: `createChatSchema` has no cap, `buildSeat` (`lib/chat/opening/cast.ts`) handles each seat alone, and the Salon's speaker selector, `set-active-speaker` and the turn manager all work with several user-driven seats.
- `castChat` requires one LLM seat but not a played seat, so the API accepts a seatless ordinary chat.
- `validateAutonomousRoomRequest` reads the request's `controlledBy`. `buildSeat` then falls back to the character's own `controlledBy`. A request that omits `controlledBy` for a "You play this character" character passes the check and becomes a played seat in an autonomous room.
- Nothing ever writes `chatType` after casting. Impersonating or adding a played seat in an autonomous room is not blocked, and the room's runner (`lib/background-jobs/handlers/autonomous-room-turn.ts`) ignores the overlay and voices the seat anyway.
- Continue Elsewhere (`SalonView.tsx`, about lines 573–600) carries only the first played seat (`initialUserCharacterId`) and drops the others. From an autonomous room it opens a seatless ordinary form.
- These take only the first played seat: the outfit list in `NewChatForm.tsx` (`outfitCharacters`), the Host's opening introduction (`lib/chat/opening/staff.ts`), memory extraction (`lib/memory/extraction/context.ts`), Carina (`lib/services/carina/carina.service.ts`), photo attribution (`lib/photos/save-attribution.ts`), self-inventory (`lib/tools/handlers/self-inventory/builders.ts`), the storyteller round, `actions/turn.ts` and the `{{me}}` seat.

## Design

### The dialog

**Layout.** The picker's left column holds **Select Characters** and, directly below it, a new card for the mode. The right column, **Selected Characters**, is unchanged apart from played seats (below).

```
SELECT CHARACTERS
[ search... ]
[x] character A    [x] character B
[x] character C    [ ] character D

YOUR PART IN THIS CHAT
(o) Chat as...
    [ ] character A
    [x] character B
    [x] character C
( ) Autonomous room
    The cast carries on without you.
```

- The card is a radio group with two options. Labels are written in the house voice at build time; the working labels are **Chat as…** and **Autonomous room**.
- Under **Chat as…**, the card lists the selected cast, one checkbox each, in cast order. A ticked character is a played seat. With an empty cast the list reads as a hint to pick characters above.
- Under **Autonomous room**, the checklist is not shown.
- The mode is the existing `autonomousEnabled` state in `useNewChat`. No second flag.

**Played seats in Selected Characters.** A played seat shows the character's portrait, name and remove button, and one line saying the operator plays it. It has no Connection Profile, System Prompt or Subprompts controls. The **Play As (User)** option is removed from every profile dropdown.

**Ticking and unticking.**

- Tick: the seat becomes `controlledBy: 'user'`, `connectionProfileId: ''`, no system prompt or subprompt choices (what `seat(character, 'user', profiles)` returns).
- Untick: the seat is rebuilt with `seat(character, 'llm', profiles)`, so it gets the character's default connection profile again rather than an empty one.
- Any combination can be ticked. Ticking every character is allowed; **Start Chat** is then blocked by validation.

**Adding a character.** In *Chat as* mode, a character with "You play this character" on is added ticked, whether or not another seat is already played. Any other character is added unticked. In *Autonomous room* mode every character is added as an LLM seat.

**Switching mode.**

- To *Autonomous room*: every played seat is rebuilt as an LLM seat. The ids that were ticked are remembered for the life of the dialog.
- To *Chat as*: the remembered ids still in the cast are ticked again. If none are remembered, the default seat rule runs.

**The default seat.** Runs in *Chat as* mode when no seat is played and the operator has not unticked a seat by hand since the cast last changed (the existing "operator cleared the seat" tracking in `useNewChat` covers this). In order:

1. Cast members with "You play this character" on are ticked.
2. Otherwise, if the cast is exactly one LLM character with a `defaultPartnerId`, that partner is added to the cast, ticked. (The existing partner effect, unchanged apart from no longer being single-seat.)
3. Otherwise, if exactly one character in the instance has "You play this character" on and it is not archived, it is added to the cast, ticked.
4. Otherwise nothing is ticked, and the picker is shown expanded.

Steps 2 and 3 do not run for a continuation, which brings its own seats.

**When the picker is hidden.** Starting from a character hides the picker today. That stays, on one condition: the default seat rule produced a played seat. The form's first card then shows one line in place of the Play As dropdown, naming who the operator is chatting as, with a **Change** control that expands the picker. If no seat was produced, the picker opens expanded. `?autonomous=1` opens expanded in *Autonomous room* mode, as today.

**More options.** The **Make this an autonomous room** checkbox and its "revert it to Chat as yourself" line are removed from the fold. The fold still opens and stays open in *Autonomous room* mode, because the Autonomous Room card is inside it. Starting Outfit and Arrives-as list every played seat, not just the first.

**Validation.** One function, `newChatBlocker(selectedCharacters, autonomousEnabled, profiles)` in `components/new-chat/`, returns the reason the chat cannot start, or `null`. The **Start Chat** button (in `NewChatDialogBody`) and the submit handler (in `useNewChat`) both call it; the two hand-written copies of these rules go. The reason is shown as text beside the button, and the button is disabled while there is one. The reasons, in order:

| Mode | Condition | Reason (working wording) |
|---|---|---|
| either | no connection profiles exist | existing "Add an AI provider" notice |
| Chat as | no played seat | Choose at least one character to chat as. |
| Chat as | no LLM seat | Add at least one character for the AI to play. |
| Autonomous | fewer than two LLM seats | An autonomous room needs at least two characters. |
| either | an LLM seat has no connection profile | existing wording |

### Casting (server)

In `castChat` (`lib/chat/opening/cast.ts`), both seat rules are checked on the seats `buildSeat` returns, not on the request:

- `chatType` resolved to `'salon'` and no seat has `controlledBy === 'user'`: refuse with 400, "An ordinary chat needs at least one character you play."
- `chatType` `'autonomous'` and any resolved seat has `controlledBy === 'user'`: refuse, existing wording. This closes the gap described under Known state. `validateAutonomousRoomRequest` keeps only the checks that need no resolved seat (the cron).
- The existing "at least one LLM seat" rule is unchanged.

A continuation goes through `castChat`, so it is covered.

**The import exemption.** `castChat`'s options argument (not the request schema, so no HTTP caller can set it) gains `allowSeatless: boolean`, default false. The SillyTavern import service is the only caller that passes true. If the import creates its chat without `castChat`, it needs no change. A grep-test asserts that `allowSeatless: true` appears in exactly one non-test file.

Help chats, the Brahma Console and Calliope are other chat types and are untouched.

### Continue Elsewhere

- `initialUserCharacterId` becomes `initialUserCharacterIds: string[]` through `NewChatModalOptions`, `NewChatModal` and `useNewChat`.
- From an ordinary chat: every active played seat is carried, ticked. If the source has no played seat but has taken-over seats, those are ticked instead. Everyone else is carried as an LLM seat.
- From a seatless chat: the form opens in *Chat as* mode with nothing ticked.
- From an autonomous room: the form opens in *Autonomous room* mode.
- The operator can change the mode and the ticks before continuing, as on any new chat.

### The Host's introduction

`lib/chat/opening/staff.ts` introduces every played seat, using `findUserControlledParticipants`, in cast order.

### Seatless chats are read-only for the operator

**Server.** One predicate, `operatorHasSeat(chat)`, beside `isUserDrivenSeat` in `lib/schemas/chat.types.ts`: true when the chat has an active participant that `isUserDrivenSeat` accepts. Every path that posts a message authored by the operator into a `chatType: 'salon'` chat refuses with 409 and code `OPERATOR_SEAT_REQUIRED` when it is false: sending a message, Inform, Insert Announcement, Post a Letter, and a Carina question from the composer. Asking the cast to speak, regenerating, swiping, editing and deleting are not operator-authored posts and stay available.

Autonomous rooms are not affected: `operatorSpeaksWithoutSeat` already separates them, and Inform there is a record, not a voice.

**Client.** In a seatless chat the composer is replaced by a notice with two actions:

- **Take over a character**: lists the chat's active LLM seats; choosing one calls the existing impersonate action.
- **Add a character you play**: opens `AddCharacterDialog` with control preset to the operator.

The notice is driven by the same condition `useParticipants` already computes for user presence, restated as "no user-driven seat".

**Releasing the last seat.** Stopping an impersonation, handing a played seat to the AI, or removing it is never refused. If it leaves the chat seatless, the composer turns into the notice at once.

### Taking a character in an autonomous room

**Trigger.** Any of these on a `chatType: 'autonomous'` chat: impersonate, add a participant with `controlledBy: 'user'`, or update a participant to `controlledBy: 'user'`.

**Request.** Each of the three accepts `convertToSalon: true`. Without it, in an autonomous room, the action refuses with 409 and code `AUTONOMOUS_ROOM_CONVERSION_REQUIRED` and changes nothing. With it, the conversion and the seat change happen together.

**The door.** `convertAutonomousRoomToSalon(chatId)` in the chats repository is the only code that writes `chatType` on an existing chat. In one write it:

1. Stops a run in progress, through the same path the Stop control uses, and removes the room's pending scheduled and turn jobs.
2. Sets `chatType: 'salon'`.
3. Resets every field in the autonomous block of the chat schema (`budget*`, `schedule*`, `runState*`, run counters, `runVisibility`) to the value a new ordinary chat has.

Then the Host posts a notice in the chat that the room is now an ordinary chat and who the operator plays.

A grep-test asserts that no other non-test file assigns `chatType` in a chat update.

**Client.** In an autonomous room, the three controls first show a confirmation (`BaseModal`): the room becomes an ordinary chat permanently, its schedule and budgets are cleared, a run in progress stops, and the way back is Continue Elsewhere into a new autonomous room. On confirm the request is sent with `convertToSalon: true`. After it, the chat query and the autonomous-rooms list are invalidated.

There is no in-place conversion in the other direction.

## Clean-up

Removed:

- `NewChatForm.tsx`: the Play As dropdown, `playAsOptions`, `handlePlayAsChange`, the singular `userEntry` (replaced by a list), the `new-chat-no-player-warning` block, the autonomous checkbox and its hint.
- `CharacterPickerPanel.tsx`: the **Play As (User)** option, the user branch of `handleProfileChange`, and the "only if the chair is empty" condition in `handleSelect`.
- `types.ts`: `USER_CONTROLLED_PROFILE`; the `UserControlledCharacter` alias if nothing else uses it.
- `useNewChat.ts`: the autonomous-with-played-seat toast (unreachable), the inline validation, `initialUserCharacterId`.
- `NewChatDialogBody.tsx`: its copy of the validation rules.
- `validateAutonomousRoomRequest`: the two seat checks that move to resolved seats.
- `seatlessOperatorRoundAnswered` (`lib/chat/turn-manager/operator-round.ts`) and the seatless branch of `hasUserPresence` in `turn-orchestrator.service.ts` and `useParticipants.ts`: once the server guard lands, a new operator message cannot arrive in a seatless ordinary chat. Remove them in the same phase as the guard if their only reachable case is "ordinary chat, no user-driven seat, new operator message"; if the autonomous Inform path reaches them, they stay and the phase's commit says so.

Kept, because old messages and exempt imports still need them:

- USER rows with `participantId: null`, and every `'User'` / `'the operator'` / "an unseated user" name fallback (`message-attribution.ts`, `system-prompt-builder.ts`, `turn-trailing.ts`, `context-manager.ts`, `templates/processor.ts`, `user-narration-anchor.ts`, `courier-transport.service.ts`).
- `resolveUserIdentity`'s whole fallback chain, including the instance-wide sole persona step: regenerating in an old seatless chat still calls it.
- The memory-extraction roster line for a human with no character, the wardrobe operator-provenance reading, the avatar fallback in `useSalonAvatars`, `operatorSpeaksWithoutSeat`, and Carina's operator name.
- `defaultPartnerId` and "You play this character": both now feed the default seat rule.

## What it touches

- `components/new-chat/*`, `components/providers/new-chat-provider.tsx`
- `lib/chat/opening/cast.ts`, `lib/chat/opening/staff.ts`
- `lib/import/sillytavern-import-service.ts` (only if it casts through `castChat`)
- `app/salon/[id]/SalonView.tsx`, `app/salon/[id]/hooks/useParticipants.ts`, the composer and its notice
- `app/api/v1/chats/[id]/actions/participants.ts`, `app/api/v1/chats/[id]/helpers.ts`, and the operator-post actions listed above
- `lib/schemas/chat.types.ts`, the chats repository, the autonomous-room job handler's stop path
- `components/chat/AddCharacterDialog.tsx`, `components/chat/ParticipantCard.tsx`
- `lib/api/contract/` entries for the changed requests; `docs/developer/API.md`
- No schema change, no migration, no export or backup change.

## Phases

1. **Casting rule.** Resolved-seat checks in `castChat`, `allowSeatless`, the grep-test.
2. **The dialog.** The mode card, multi-seat ticks, default seat rule, `newChatBlocker`, outfit list, Continue Elsewhere, the Host's introduction, dialog clean-up.
3. **Seatless chats.** `operatorHasSeat`, the server guard, the composer notice, turn-manager clean-up.
4. **Autonomous conversion.** `convertAutonomousRoomToSalon`, the three actions, the confirmation, the grep-test.
5. **Help and changelog.** Help pages below; `docs/CHANGELOG.md`; rules files (`salon-turn.md` for the seat rule and the two new doors).

Each phase leaves the app working. Phase 1 before phase 2 is safe because the dialog's current default path (partner seated) already satisfies the rule, and the "no player" path fails with the server's message until phase 2 replaces it; land them together if that window is unwanted.

## Tests and verification

- `cast.test.ts`: ordinary chat with no played seat refused; refused when the only played seat comes from the request and is absent; accepted with two played seats; autonomous refused when a seat resolves to played through the character's own flag; `allowSeatless` accepted.
- `NewChatForm.test.tsx`, `useNewChat.partner-seat.test.tsx`, `useNewChat.request-body.test.tsx`, `character-picker-user-seat.test.tsx`: rewritten for the mode card. Cases: each default-seat step; several ticks reach the request body as `controlledBy: 'user'`; untick restores the default profile; mode switch round-trips the ticks; each `newChatBlocker` reason; picker hidden only when a seat was defaulted; continuation carries every played seat; continuation from an autonomous room opens in autonomous mode.
- `staff.test.ts`: two played seats, both introduced.
- New: the server guard refuses each operator-post action in a seatless ordinary chat and allows it in an autonomous room; the composer notice renders and each action restores the composer.
- `participants-impersonation.test.ts` and `AddCharacterDialog-controlled-by.test.tsx`: in an autonomous room, refused without `convertToSalon`; with it, `chatType` is `'salon'`, the autonomous fields are reset, jobs are removed, the Host notice is posted.
- By hand on V4test: start a chat as two characters and speak as each; start from a character page with and without a default partner; create an autonomous room, take a character, confirm it leaves the autonomous list and no scheduled run fires; open a SillyTavern-imported seatless chat and take over a character.

## Help pages

`help/chats.md` (Starting a chat, The New Chat dialog options, Playing as a character, Continue Elsewhere), `help/autonomous-rooms.md` (the form, and a new section on taking a character), `help/character-management.md`, `help/chat-multi-character.md`, `help/chat-turn-manager.md`, `help/chat-participants.md`, `help/chat-settings-composer.md`, `help/impersonation-voice.md`, `help/wardrobe.md`. Every "Chat as yourself", "Play As (Optional)" and "speaking as yourself" passage is rewritten or removed.

## Out of scope

Each is filed as its own issue when this is built:

- Memory extraction's single `userCharacter`.
- Carina's operator name, photo-save attribution, self-inventory, the storyteller round, `actions/turn.ts` and `{{me}}` taking the first played seat.
- Merge adding a source chat's played seat as an LLM seat.
- Converting an ordinary chat to an autonomous room in place.
- Hiding the composer in an autonomous room. The form says a room has none, but the Salon shows it there today (confirmed by the operator 2026-12-14). Filed as #670.
- Requiring SillyTavern import to map the user's speaker to a character.

## Decisions of record

All 2026-12-14, by the operator unless marked.

1. The mode choice sits directly below Select Characters.
2. "Chat as yourself" is removed. A chat is chatted-as or autonomous, never both and never neither.
3. The per-seat **Play As (User)** option is removed.
4. Several characters can be played from creation.
5. Any character can be played; "You play this character" only pre-ticks.
6. The played characters are ticked within the selected cast, not chosen from a separate list.
7. Default seat: the default partner, else the instance's sole "You play this character" character, else the operator must choose.
8. The server refuses a seatless ordinary chat. SillyTavern imports are exempt.
9. Taking a character in an autonomous room makes it an ordinary chat permanently, after a confirmation.
10. Giving up the last seat in an ordinary chat is allowed.
11. A seatless chat requires a seat before the operator can continue in it.
12. Of the first-seat-only behaviors, this fixes the creation-time ones (outfits, the Host's introduction, Continue Elsewhere); the rest are separate issues.
13. Vestigial code is removed with the feature.

Decided by the spec's author, open to change:

- "Require a seat" blocks operator-authored posts only; asking the cast to speak, regenerating and editing stay available.
- A taken-over seat counts as a seat for rules 6 and 8, the same as a played one.
- Mode switches remember the ticks for the life of the dialog.
- Continue Elsewhere from an autonomous room opens in autonomous mode.
- Validation reasons are shown beside a disabled Start Chat button, not as toasts.
- The Host posts a notice when a room is converted.
