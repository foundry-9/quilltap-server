# Feature: Disguises — a face a character can wear and discard

**Status:** Designed and implemented 2026-12-02 for 4.16-dev. Every question raised while writing this was answered by the operator the same day; the answers are the [decisions of record](#decisions-of-record) at the end. The one gap left at implementation, the operator's Concepts Named row saying "present, disguised as P", was closed 2026-12-13 (4.19-dev).

The operator can put a **disguise** on one seated character in a Salon chat. While it is worn, everyone else in that chat — the other characters' prompts, the Staff's announcements, the image pipelines, the summaries, the tools, the post — meets a different person: another name, other aliases, pronouns, age, identity, description, body and portrait. Nothing of the wearer shows through, so a disguise can be a change of sex or of shape as easily as a false moustache. The character underneath is unchanged and knows who they are. The operator takes the disguise off again when they please.

A disguise is a small "virtual character" kept as a file in a `Disguises/` folder at any of the four tiers of document store (the character's vault, a group's store, a project's store, Quilltap General). Characters cannot browse the folder and have no tool to put one on or take one off. It is the operator's instrument, worked from the Salon and from the three dialogs through which a character arrives.

The work begins with a refactor that stands by itself: [one door](#phase-0-the-outward-door) for what any party is shown or told about a character. Disguises are then one input to that door, and so is anything later that changes how well one character knows another.

## Vocabulary

| Word | Meaning |
|---|---|
| **outward facts** | What can be known of a character from outside: name, aliases, pronouns, age, public progressions, identity, description, physical description, portrait. |
| **the door** | `lib/characters/outward/`: the one place that decides which outward facts a given viewer gets. |
| **disguise** | The stored file: the outward facts of a person who does not exist. |
| **wearer** | The real character under a disguise. |
| **wearing** | One stretch of one seat wearing one disguise in one chat, from put-on to take-off. |
| **in on it** | A seat that knows who the wearer is. |
| **ledger** | The chat's dated record of wearings (`chat_disguise_timeline`). |
| **held mail** | A letter addressed to a disguise that nobody is wearing, waiting for someone to put it on. |

"Persona" is avoided on purpose: the code already uses it for the operator's character (`{{persona}}`, `personaName`).

## The three rules

Everything else follows from these.

1. **A line carries the name it was spoken under.** Message rows store only `participantId`. A name is resolved at read time from the ledger: the name in force for that seat at the row's `createdAt`. This is the avatar timeline's rule (`avatarAt`) applied to names. It holds for every reader — a character's history, a cheap-LLM transcript, the Salon bubble, an export — and it does not depend on who is reading. Lines written before a disguise went on keep the old name; lines written under it keep the disguise's name after it comes off.
2. **For a seat that is not in on it, nothing may differ from a real departure and a real arrival.** No hint, no different wording, no residue of the wearer's name, aliases, pronouns, identity, description, body, vault name, letters, or memories keyed to them. A test with canary strings holds this ([Tests](#tests)).
3. **Mechanics run on the truth; appearances run through the door.** Turn order, talkativeness, the connection profile, the wearer's own prompt, memory ownership, the wardrobe, the Inventory, Pascal's conditions and the vault all keep using the real character. Only what another party is *shown or told* goes through the door.

## Known state (surveyed 2026-12-02)

Line numbers are from a read-only survey of `main` at `6c880cb32`. Re-check each before relying on it.

**There is no single door for a character's outward facts.** Twelve areas read `Character` objects directly:

- **Fields.** `name` is the only outward field on the `characters` row (`lib/schemas/character.types.ts:143`). `aliases`, `pronouns`, `birthday`, `title`, `identity`, `description`, `physicalDescription` and `metadata` are vault-managed (`:232-347`). Per-chat avatar state already exists in three places: `character.avatarOverrides` (`:216`), `chat.characterAvatars`, and `chat_avatar_timeline`.
- **The room cast.** `loadRoomCharacters` (`lib/chat/turn-manager/room-characters.ts:64`) returns `characterId → Character` for present seats; it feeds turn order (talkativeness, `archivedAt`) *and* name attribution. `loadAllParticipantData` (`lib/services/chat-message/participant-resolver.service.ts:265`) wraps it.
- **Live-turn history names.** `castHistory` (`lib/chat/context/turn-history.ts:121`) → `attributeMessagesForCharacter` → `getParticipantName` (`lib/chat/context/message-attribution.ts:218`), which reads `participantCharacters.get(characterId)?.name`. `formatMessagesForProvider` (`lib/llm/message-formatter.ts:142`) turns it into a `[Name] ` prefix or a provider `name` field. *Unverified observation:* because `loadRoomCharacters` reads present seats only, rows from removed or absent seats appear to reach the model with no name.
- **Cheap-LLM transcript names.** `resolveSpeakerNames` (`lib/chat/speaker-names.ts:46`) maps every seat, removed ones included, to the raw row's name; about 25 callers (summary fold, titles, extraction, scene state, story background, recall query, Scriptorium archive render, Pascal research, Brahma). The Courier keeps a private copy (`lib/services/chat-message/courier-transport.service.ts:235-260`).
- **Own-name anchors.** `buildIdentityStack` (`lib/chat/context/system-prompt-builder.ts:177`), `buildIdentityReinforcement` (`:567`), `applyMultiCharacterTurnAnchor` (`lib/chat/multi-character-anchor.ts:86`), `stripCharacterNamePrefix` and `truncateAtForeignSpeaker` (`lib/llm/message-formatter.ts:252`, callers in `message-finalizer.service.ts:116-137`).
- **The operator's character, four ways.** `resolveUserCharacter` (`lib/services/system-prompt-compiler/compiler.ts:103-121`) bakes its name and description into every other seat's cached identity stack as `{{user}}` and `{{persona}}`. `resolveUserCharacterName` (`host-notifications/writer.ts:72`), `findUserParticipantName` (`message-attribution.ts:297`) and `resolveUserIdentity` (`lib/services/chat-message/user-identity-resolver.service.ts:37`) each resolve it again.
- **Public identity.** `composePublicIdentity` / `publicIdentityFacts` (`lib/characters/public-identity.ts`) compose age, public progressions, pronouns and the identity text. The Host's join card bypasses the hydrated field and reads `identity.md` straight from the vault (`readVaultIdentity`, `writer.ts:129`).
- **Staff writers bake names into stored text.** Host (`writer.ts`: add `:172`, remove `:202`, status `:210`, pass `:348`, yield `:398`, nudge `:444`, user character `:518`, silent mode `:548`, join scenario `:590`, off-scene cards `:877`), Aurora outfit lines (`lib/services/aurora-notifications/writer.ts:38,65`; the scheduled job resolves `character.name` at `wardrobe-announcement.ts:29`), the portrait notice (`lib/services/lantern-notifications/writer.ts:77`), Prospero, the Librarian (`librarian-notifications/writer.ts:245`), Pascal's inventory line (`lib/inventory/equip-effects.ts:108`), the autonomous-room start banner (`autonomous-room-announce.ts:115`).
- **Scene state.** `chat.sceneState.characters[]` stores `characterId`, `characterName`, `appearance`, `clothing` (`lib/schemas/chat.types.ts:46-63`), written by `scene-state-tracking.ts:207-211`, printed by `formatCurrentSceneState` (`lib/chat/context/scene-state.ts:72`), with live clothing already overlaid at read time (`liveClothingOverrides`, `turn-scene-state.ts`).
- **Name matching.** `buildNameMatcher` (`lib/chat/name-mentions.ts`) serves the referent ledger (`referent-ledger.ts:155`), absent-mention chips (`lib/chat/absent-mentions.ts:83`, presence by `presenceOf` `:48`) and the Atlas's person exclusions (`personTerms`, `lib/atlas/match.ts:125`). Each tool resolves names its own way: the whisper tool (`whisper-handler.ts:97-147`), `resolveGiveReceiver` (`lib/inventory/give.ts:52`), `resolveRecipientFromChat` (`wardrobe-create-handler.ts:57`), the direct-address regex (`skip-signal.ts:261`). Mail, Carina, the `log` tool and research resolve workspace-wide by real name.
- **Images.** Story backgrounds (`story-background.ts:305-310, 488-525`), `generate_image` (`prompt-expansion.ts:72,272`), avatars (`lib/image-gen/avatar-prompt.ts:172`), the pronoun gender anchor (`lib/characters/pronoun-gender.ts`), per-character depiction guidelines (`lib/image-gen/aesthetic.ts:274`).
- **Memory.** `buildExtractionContext` (`lib/memory/extraction/context.ts:203`) builds the cast; observer canon lives at `Others/<name>.md` (`canon.ts:279`); recall's inter-character subjects are the present cast by character id (`lib/chat/context/turn-recall.ts:142-151`) and render as "About {name}:"; admission's name-presence check (`about-character-resolution.ts`) collapses `aboutCharacterId` to the holder when the subject's names are absent from the text.
- **Client.** `getCharacterDetail` (`lib/services/chat-enrichment.service.ts:314`) sends name, title and avatar; bubbles draw through `getMessageAvatar` (`app/salon/[id]/hooks/useSalonAvatars.ts:182`); the sidebar, streaming bubble, speaker selector and chat cards read `participant.character.name` directly. Stream frames, the turn query and Storyteller bids carry `characterName`.

**The Post Office.**

- A letter is one file, `Mail/<epoch>-from-<slug of the sender's name>.md`, in the recipient's vault, with frontmatter `{ from, fromCharacterId, sentAt, alerted, inReplyTo }` (`lib/post-office/mailbox.ts:46-57, 222`). No copy is kept by the sender.
- `composeAndDeliverLetter` (`lib/post-office/deliver.ts:58`) is the one path for the `send_mail` tool (`lib/tools/handlers/send-mail-handler.ts`) and the Salon's Compose Mail action (`app/api/v1/chats/[id]/actions/send-mail.ts`).
- A recipient is resolved workspace-wide by id, then by live name, no aliases (`resolveCharacterByNameOrId`, `lib/services/character-resolver.ts:44`).
- A reply is addressed by the sender's *name* as the letter recorded it: "Answer it: `send_mail({ character: "<from>", …, in_reply_to })`" (`lib/post-office/instructions.ts:35`).
- The sender's confirmation names the recipient's postbox by its store address (`send-mail-handler.ts:86-103`).
- A character hears of new mail in the per-turn mail check; the operator's own character through `surfaceOperatorMailForChat` (`lib/post-office/surface-operator-mail.ts`). The mail tools read through the mailbox service, not the doc tools, so they work whatever the document policy says.

**Wardrobe and avatars.**

- The chat's `?action=equip` commits a whole fitting with `set_all`, whose body (`setAll`) lives in the route file (`app/api/v1/chats/[id]/actions/outfit.ts:158`), then calls `notifyWardrobeChanged` (`lib/wardrobe/outfit-change-effects.ts:164`): queue an avatar refresh, schedule Aurora's line, settle the outfit history. There is no way to change an outfit without Aurora's line.
- `rollbackWardrobe` (`lib/wardrobe/history/rollback.ts:101`) moves the outfit history's cursor to an earlier entry.
- `refreshAvatarForAppearance` (`outfit-change-effects.ts:91`) → `triggerAvatarGenerationIfEnabled` (`lib/wardrobe/avatar-generation.ts:138`) queues one avatar job per character, held until the chat's next turn; gated on the chat's avatar setting; never for an autonomous room.
- The avatar job (`lib/background-jobs/handlers/character-avatar.ts`) builds its prompt with `buildCharacterAvatarPrompt`, derives its cache key from the provider, profile and prompt (`:222`), looks the cache up by the character's id (`:229`), and files the picture with `linkedTo: [chatId, characterId]` (`:482`).

**Precedents this design copies.**

- `chat_avatar_timeline`: append-only, one runtime writer (`ChatAvatarTimelineRepository.record`), a pure client-safe selector (`avatarAt`, `lib/chat/salon-avatar.ts`), a loader, `?action=avatar-timeline`, export/import/backup, `ID_FIELDS` rows (`lib/backup/id-fields.ts:277-279`), `cascade-delete.ts:414`, a `chats` realtime hint.
- `CharacterRow` and `Character`: two types, so the compiler refuses a field where it does not belong.
- Scenarios: a chat records which file it took as `{ mountPointId, path, bodySha256 }` and keeps its copy when the file is revised (`ScenarioSourceSchema`, `lib/schemas/chat.types.ts:929`).
- The Atlas: the simplest complete four-tier family on the item-store kernel (`lib/atlas/`, `createItemFolderStore`, `createItemImages`, `itemRoutePreamble`).
- `seatArrival` (`lib/chat/opening/arrival.ts:123`): the one door for chat start, Add Character and Merge; all three dialogs already share `OutfitSelector` and `?action=casting-defaults`.
- The Staff voicing split: every Host row carries `content` (persona) and `opaqueContent` (plain), chosen per chat by `chatIsOpaqueAnywhere`.
- `waitForEarlierTurns(chatId)` (`lib/chat/turn-control.ts:152`): how a whisper queues behind a running turn chain.
- `recompileCharacterSeats` (`lib/services/system-prompt-compiler/character-fanout.ts:44`): recompiling identity stacks when a fact they embed changes.

**Gaps this design has to close.**

- Nothing hides a folder from every character. The own-vault core guard covers opaque characters in their own vault only; group, project and General copies of `Atlas/`, `Wardrobe/` and `Inventory/` are readable by any character; the `search` tool's `documents` source applies no folder guard. The per-document policy (`policyFromContent`, `lib/doc-edit/document-policy.ts:102`) is derived from Markdown frontmatter alone, at three sites (`doc-mount-file-links.repository.ts:1716`, `scanner.ts:463`, `reindex-file.ts:120`); a family parser strips unknown frontmatter keys; and blob reads do not consult the policy at all.
- No chat-route action checks for a running turn, and there is no per-chat lock outside the Inventory.
- The Salon's chat object is React state refreshed by `fetchChat()`; the `chats` realtime hint re-reads only the transcript and the TanStack keys in `topic-map.ts`. A second open tab learns of seat changes late.
- `ItemFamilyKind`, the realtime topics, the item-image `kind` and `logType`, the client `ItemKind` and the `createItemFolderStore` binder allowlist are closed lists naming three families.

## Design

### Phase 0: the outward door

`lib/characters/outward/`. One place decides what any party is shown or told about a character. It is built first, as a refactor with **no change in behaviour**, and it is worth having whether or not a disguise is ever worn: it is where a later feature would make a stranger know less of someone than an old friend does.

**The type is the door.**

```ts
// types.ts — pure, client-safe
declare const outward: unique symbol

/** One character as one viewer may know them from outside. Only the door makes one. */
export interface OutwardCharacter {
  readonly [outward]: true
  /** The character this is known to be, to this viewer. Null for someone they cannot place. */
  knownCharacterId: string | null
  name: string
  aliases: string[]
  pronouns: Pronouns | null
  age: number | null                // already computed on the instance calendar
  publicProgressions: string[]      // already rendered, third person
  identity: string | null
  description: string | null
  physicalDescription: PhysicalDescriptionVariants | null
  portraitImageId: string | null
  controlledBy: 'llm' | 'user'
}

export type OutwardViewer =
  | { kind: 'seat'; participantId: string }  // one character's own context
  | { kind: 'room' }                         // anything the room shares: summary, title, scene, backdrop, archive
  | { kind: 'operator' }                     // the Salon UI and operator-only surfaces
```

- `OutwardCharacter` is branded. A `Character` is not assignable to it, and the brand is applied in one file, so the compiler refuses a hydrated character anywhere a reader is meant to take the outward view. It is the `CharacterRow` / `Character` split once more, and it is how the stragglers get found: narrow a reader's parameter and every caller that still passes a `Character` stops compiling.
- An `OutwardCharacter` has no vault pointer. A reader that used to follow the object into the vault (`readVaultIdentity`, the depiction guidelines, the canon files) can no longer do it by accident.
- Readers keep choosing which facts they use (the Host's card prefers identity to description; scene state takes the `scene` physical pick). The door supplies; it does not format.

**The functions.**

| Function | What it answers |
|---|---|
| `outwardOf(character, viewer)` | One character outside any chat: the off-scene card, Brahma's `lookup_character`, a mention chip. |
| `loadOutwardCast(chat, viewer, { characters? })` | The room as one viewer meets it. Returns an `OutwardCast`. |
| `cast.seat(participantId)` | That seat's `OutwardCharacter`, paired with its participant (which still carries the real `characterId` for mechanics: the equipped outfit, the Inventory). |
| `cast.present()` | Every present seat, in display order. |
| `cast.isPresent(candidate)` | Whether a named character appears to be in the room. Replaces the seated set inside `presenceOf`. |
| `cast.termsFor(participantId)` | The names and aliases that seat answers to, for this viewer. |
| `cast.userBinding()` | The name and description behind `{{user}}` and `{{persona}}`. Replaces the four resolvers of the operator's character. |
| `loadSpeakerNames(chat)` | Names for transcripts: `get(participantId, at?)`. `lib/chat/speaker-names.ts` stays where it is and becomes the names half of the door; `getParticipantName` and the Courier's private copy are retired in its favour. |
| `nameInForce(names, participantId, at?)` | The one name a Staff writer or a stream frame prints. |

`loadRoomCharacters` is untouched and keeps returning real characters: turn order, talkativeness and tombstones are mechanics (rule 3).

**What moves onto it.** Every reader in [What each reader is given](#what-each-reader-is-given). In Phase 0 the door is the identity projection: `outwardOf` copies the character's own outward fields (age and progression lines through `publicIdentityFacts`), names are the row names, `at` is ignored, and everyone in the room is known. Output is byte-identical; characterisation tests written before the move pin it, alongside the existing goldens.

**One deliberate change, if the defect is real.** If lines from removed or absent seats do reach a model without a name today, moving `getParticipantName` onto `loadSpeakerNames` fixes it. Confirm it first, file it as an issue (with the human's say-so), and land it as its own commit.

**Room to grow, not built now.** Because every reader passes a viewer, the door can later return less to one viewer than to another — identity only to a stranger, description as well to an acquaintance — without touching a reader. Nothing in this spec adds levels of knowing; today every viewer gets every outward fact.

**Tests.** A grep-test holds that the brand is applied in one file and that no module under the listed readers imports `resolveUserCharacter`, `findUserParticipantName` or a private name map.

### The disguise file and its family: `lib/disguises/`

A fourth binding of the item-store kernel, modelled on the Atlas file for file.

**Location.** `Disguises/<folder…>/<sanitizeFileName(name)>.md`, one file per disguise; pictures under `Disguises/images/<id>/`. Sub-folders work as they do for the other families (`defineItemFolderFamily`, reserved segment `images`, max depth 8).

**Format.** Frontmatter for the short fields, fixed second-level headings for the prose:

```markdown
---
id: 7b1f6a0e-…            # minted on create; the disguise's identity, never the path
name: Count Orlov
aliases: [the Count, Orlov]
pronouns: { subject: he, object: him, possessive: his }
age: 54
physicalPrompts: { headAndShoulders: …, short: …, medium: …, long: …, complete: … }
humanoid: true
outfit: [Evening dress, 3c1d…]   # optional: wardrobe items by title or id
imageFileId: null
metadata: {}
archivedAt: null
createdAt: 2026-12-02T…
updatedAt: 2026-12-02T…
---

## Identity
What the world knows of him: name, station, occupation, reputation.

## Description
How he comes across to someone speaking with him.

## Physical description
What the eye sees.

## Notes for the wearer
How to carry the part. Read by the wearer only.
```

- The schema is `DisguiseEntrySchema` in `lib/schemas/disguise.types.ts` (strict; the Zod source of truth, with a published mirror at `public/schemas/qtap-disguise.schema.json`). `name` is 1–100 characters like a character's; up to 20 aliases; the five prompt variants take `PHYSICAL_PROMPT_LIMITS`; `age` is a whole number or null.
- The parser splits the body on a line that is exactly `## ` plus one of the four headings (ASCII case folded). Text before the first recognised heading is the identity, so a file of plain prose still works. The serialiser writes the four sections in fixed order and omits empty ones.
- The three vantage-point fields mean what they mean on a character and take the same hint copy (`components/prompt-fields/field-hints.ts`, `lib/services/character-field-semantics.ts`): third person, read only by others. `Notes for the wearer` is second person.
- **A disguise replaces every outward fact.** Nothing of the wearer shows through. A field the disguise leaves empty is empty for the room: no pronouns means none are stated, no physical description means none is given to a model or an image prompt, no age means none. `humanoid: false` makes the wearer, to every image pipeline, a thing with no body to draw as one. A false name over the wearer's own face is made with **Copy from a Character** and a new name.
- Unknown frontmatter keys are dropped with a `warn`, as in the Atlas.

**Modules.**

| File | Role |
|---|---|
| `folders.ts` | `DISGUISES_FOLDER = 'Disguises'`, rules, `defineItemFolderErrors`, `defineItemFolderFamily`, `isDisguiseDocumentPath`, and **`isUnderDisguisesFolder(relativePath)`** — the one path test the access gate uses. Client-safe. |
| `vault-readers.ts` | `parseDisguiseFile`, `scanDisguiseFolder` (`chooseIdWinners`). |
| `vault-writes.ts` | The one writer: a `createItemFolderStore` binding. **No `embedAfter`**: disguises are never embedded. |
| `location.ts` | `resolveDisguiseLocation(scope, id, repos, userId, { ensure })` over `resolveOwnerStore` (`archived: 'allow'` for reads; writes refuse a tombstone through `locationWriter`). `lookupDisguiseRef({ mountPointId, path })`, modelled on `lookupScenarioRef`. |
| `item-mutations.ts` | create, update, archive, duplicate, move to folder, **copy from a character** (a one-time copy of that character's outward fields into a new disguise; no live link). Name unique per tier among live entries (`NAME_TAKEN`, a write guard, `foldItemName`). Deleting a disguise deletes its held mail; the confirmation says how many letters are waiting. |
| `pool.ts` | `loadDisguisePool(characterId, { projectId })`: the wearer's own vault → their groups' stores → the project's stores → General, through `readTiers`. Archived entries dropped. **Not shadowed**: this is a picker for the operator, not a lookup, so same-named disguises on different shelves are all listed with their shelf. `roster: 'open'`, `enabled: 'require'`. |
| `item-images.ts` | A `createItemImages` binding: portraits, picked or generated from the physical description (`logType: 'DISGUISE_IMAGE'`). |
| `transfers.ts` | Move or copy between tiers, as the Atlas does. |
| `snapshot.ts` | `snapshotDisguise(entry)` → `DisguiseSnapshot`, plus `source: { mountPointId, path, bodySha256 }`. |
| `ledger.ts` | Pure, client-safe: the ledger's types and selectors (below). |
| `ledger-loader.ts` | `loadDisguiseLedger(chatId)`: the one read of the table for a turn, a job or a request. The door calls it; nothing else on a prompt path does. |
| `wear.ts` | `putOnDisguise`, `takeOffDisguise`, `changeDisguise`, `refreshDisguise`, `setDisguiseAudience`: the only callers of the ledger's writer. |
| `prompt-section.ts` | `buildDisguiseSection(viewer)`: the trailing section. |
| `routes/` | The route factory (`itemRoutePreamble`) and responses. |

**Kernel lists to widen.** `ItemFamilyKind` (`lib/mount-index/item-tiers.ts:19`), `RealtimeTopic` and `topic-map.ts` (`'disguises'`), the job-child path pattern in `lib/realtime/job-topics.ts`, `ItemImagesConfig.kind` and its `logType` union (`item-family-images.ts:81,93`, `lib/schemas/llm-log.types.ts`), the client `ItemKind`, `KIND_SPECS` in `lib/hooks/use-item-folders.ts`, the item-dialog provider maps, the binder allowlist in `__tests__/unit/lib/atlas/chokepoints.test.ts`, and `ITEM_FILE_KINDS` in `lib/backup/restore/uuid-remap.ts` (ids and `imageFileId` live in files).

**Provisioning.** Writers pass `ensure`; reads never provision. No store gets a `Disguises/` folder up front (as with `Atlas/` and `Inventory/`).

**Archive.** `Disguises/` is not in the character archive keep-set: an archived character's disguises are pruned with the rest of the vault, like their Atlas.

### Keeping characters out of `Disguises/`

A disguise file states, in plain words, who a disguise is. If a character can read one, rule 2 is void. The closure is by path, in every store, for every character — the wearer and transparent characters included — and it has two layers because the doc tools have two kinds of reader.

1. **The resolver refuses.** `resolveDocEditPath` (`lib/doc-edit/path-resolver.ts`) — the one door every `doc_*` tool resolves through — answers `NOT_FOUND` when the caller is a character and `isUnderDisguisesFolder(canonicalPath)`. That covers reads, writes, blob reads (the portraits), folder operations and `doc_open_document`, in the character's own vault, a peer's, a group's, a project's and General. Not-found, not access-denied: a refusal would confirm the folder exists.
2. **The link policy is a function of path and content.** A new `policyFor(relativePath, fileType, content)` in `lib/doc-edit/document-policy.ts` replaces the three bare `policyFromContent` calls (and the Librarian's at `librarian-notifications/writer.ts:60`). Under `Disguises/` it returns `characterRead: false, characterWrite: false, embed: false` for every file type; elsewhere it is today's rule. The stored link flags then carry the closure to everything that already honours them: `doc_list_files` and `doc_grep` (`getCharacterBlockedReadPaths`), the `search` tool and `searchDocumentChunks`, the embedding scheduler, the knowledge injector, `#` document references and the Librarian's announcements. `moveLink` and `addLinkAt` re-derive the flags from the destination path, so a file moved into the folder closes and one moved out opens.
3. **Listings do not name the folder.** The enumerators' entry filter drops a first segment `Disguises` for a character caller.
4. `Disguises` joins `CHARACTER_VAULT_CORE_FOLDERS` (`lib/characters/vault/core-guard.ts:34`) so the peer-write and folder-descendant guards see it; the opaque-character refusal text is not changed to mention it.

A grep-test holds that `policyFromContent` has no caller outside `document-policy.ts`, and the leak test reads a disguise through every doc tool as a transparent character and expects nothing.

Operators are unaffected: the Scriptorium browses and edits the files like any others. An instance that already has a folder named `Disguises` finds its files closed to characters from their next write or scan; the changelog says so.

### The ledger: `chat_disguise_timeline`

One table, append-only, the only place a chat's disguise state exists. The current state is the latest row for a seat; the past is the rows before it.

```sql
CREATE TABLE "chat_disguise_timeline" (
  "id"                 TEXT PRIMARY KEY,
  "chatId"             TEXT NOT NULL REFERENCES "chats"("id") ON DELETE CASCADE,
  "participantId"      TEXT NOT NULL,     -- the seat
  "characterId"        TEXT NOT NULL,     -- the wearer; no FK (tombstones)
  "entryIndex"         INTEGER NOT NULL,  -- per (chat, seat), from 0
  "effectiveAt"        TEXT NOT NULL,     -- ISO time the row takes effect; a chat-start row uses 1970-01-01T00:00:00.000Z
  "kind"               TEXT NOT NULL,     -- on | off | refresh | audience
  "disguiseId"         TEXT,              -- the disguise's own id; NULL on an `off` row
  "disguiseName"       TEXT,              -- its name at that moment, for the post
  "snapshot"           TEXT,              -- JSON DisguiseSnapshot; NULL on an `off` row
  "announcement"       TEXT NOT NULL,     -- arrival | swap | reveal | none
  "knownTo"            TEXT NOT NULL,     -- JSON: "everyone", or an array of participant ids
  "outfitEntryBefore"  INTEGER,           -- the outfit history entry current before the disguise's outfit went on
  "sourceMountPointId" TEXT,              -- the file the snapshot was taken from
  "sourcePath"         TEXT,
  "hostMessageId"      TEXT,              -- the public Host row this change posted, if any
  "source"             TEXT NOT NULL,     -- operator | chat-start | participant-added | merge | continuation
  "createdAt"          TEXT NOT NULL
);
CREATE UNIQUE INDEX "idx_chat_disguise_timeline_entry" ON "chat_disguise_timeline" ("chatId", "participantId", "entryIndex");
CREATE INDEX "idx_chat_disguise_timeline_at" ON "chat_disguise_timeline" ("chatId", "participantId", "effectiveAt");
CREATE INDEX "idx_chat_disguise_timeline_disguise" ON "chat_disguise_timeline" ("disguiseId");
```

No `userId` column: one user per instance.

- **Repository** `ChatDisguiseTimelineRepository` (`repos.disguiseTimeline`, `dbTarget = 'main'`), modelled on the avatar timeline's. `record(entry)` is the only runtime writer: one transaction (`runAtomicallyOnMainDb`), it assigns `entryIndex`, publishes `chats`, and never throws. `upsertRows` is for restore, import and a continuation's copy. `deleteByCharacter`, `findByChatId`, `findByDisguiseId`, `findAll`. Every method is classified for the job child (`'disguiseTimeline.record': 'write'`).
- **A wearing** is an `on` row and every `refresh` and `audience` row after it, closed by the next `off` or the next `on`. `refresh` replaces the snapshot without an announcement; `audience` changes who is in on it.
- **`knownTo` only grows inside a wearing.** A seat is in on a wearing if any of its rows names them, or says `"everyone"`, or if the row that closed it was announced as a reveal. `"everyone"` includes a character who joins later. The wearer and the operator always know.
- **`ledger.ts`** (pure, client-safe) builds a `DisguiseLedger` from the rows once: `wearingAt(participantId, at)`, `currentWearing(participantId)`, `wearingsOf(participantId)`, `isEmpty`, and `knows(wearing, viewer)`. A missing or unparsable `at` reads as "now", as in `avatarAt`. `knows(wearing, { kind: 'room' })` is always false: a shared artefact never carries who is under a disguise, even when everyone present has been told. Those who know are told one by one (below).
- **Snapshot.** `DisguiseSnapshot` = `{ disguiseId, name, aliases, pronouns, age, identity, description, physicalDescription, wearerNotes, outfit, portraitImageId, source, takenAt }`. Everything a reader needs is in the row, so a wearing survives the file being renamed, edited, archived, moved or deleted, and a running chat does not follow edits to the file until the operator presses Refresh.

### What the door does with a wearing

In Phase 2 the door starts reading the ledger. No reader changes again.

| The viewer is… | `cast.seat(p)` for a disguised seat |
|---|---|
| the wearer's own seat | The character's own outward facts, `knownCharacterId` = theirs. |
| a seat in on it, or the operator | The disguise's facts, `knownCharacterId` = the wearer's. |
| a seat not in on it, or the room | The disguise's facts, `knownCharacterId` = null. |

- The disguise's facts are the snapshot's and nothing else: `age` is its stated age, `publicProgressions` is empty, `portraitImageId` is its portrait.
- `loadSpeakerNames` answers by time (rule 1).
- `cast.isPresent` follows appearances: the disguise is in the room; the wearer, to anyone not in on it, is not.
- `cast.termsFor` gives the disguise's name and aliases for a seat not in on it, and both sets for the wearer and for anyone who knows.
- `cast.userBinding()` follows the disguise (see [`{{user}}` and `{{persona}}`](#user-and-persona)).

### Wearing: `lib/disguises/wear.ts`

Five operations, each reached from the chat action `?action=disguise` or from `seatArrival`. The sequence for `putOnDisguise`:

1. `await waitForEarlierTurns(chatId)`, so the change lands between turns and no reply straddles it. An autonomous room whose `runState` is `running` is refused with a 409 (`RUN_IN_PROGRESS`); the operator pauses it first.
2. Serialise per chat (a keyed write chain, as `withChatInventoryLock` does).
3. Validate, refusing with a coded error the dialog can word:
   - the seat is present and its character is not archived;
   - the reference resolves (`lookupDisguiseRef`) inside the wearer's pool and the entry is not archived;
   - no other seat of the chat that is not removed (present or stepped away) is wearing the same disguise (`ALREADY_WORN`); the same disguise in two different chats is fine;
   - the disguise's folded name and aliases collide with nothing such a seat answers to, true or apparent (`NAME_IN_ROOM`).
   These room checks are `checkRoomFor` (`wear-room.ts`), which takes a chat, a seat and a ledger in hand; an arrival runs them too, against the rows its own door has recorded so far. `knownTo` participant ids are kept to the chat's own seats (`knownToInChat`).
   A name shared with a character who is *not* in the room is allowed and warned about: that is an impostor, and the room will take the wearer for that person. A seat already disguised is changed, never layered.
4. Take the snapshot.
5. `record` the `on` row with `effectiveAt = now`.
6. Bind the face and queue its redraw ([Faces and images](#faces-and-images)).
7. Put the disguise's outfit on, if it has one and the operator left "Dress the part" ticked ([Clothes](#clothes)).
8. If the seat is the operator's own (the one `cast.userBinding()` reads), recompile every other seat's identity stack ([`{{user}}`](#user-and-persona)).
9. Announce ([next section](#the-hosts-announcements)).
10. Release any mail held for the disguise into the wearer's postbox ([The post](#the-post)).

Nothing else is rewritten: scene state is overlaid at read time, and the wearer's own identity stack is not touched.

`takeOffDisguise` is the same with an `off` row. `changeDisguise` is one operation with one announcement choice: it closes one wearing and opens the next at the same instant. `refreshDisguise` re-reads the source file into a `refresh` row and announces nothing; when the name changed it is a `changeDisguise` in effect and the dialog says so. `setDisguiseAudience` appends an `audience` row and whispers to the seats newly let in.

**What the wearer's own model does is fiction.** If the wearer blurts out who they are, or another character guesses, the ledger does not change. The operator reconciles it by taking the disguise off with a reveal, or by letting particular seats in on it.

**Removal.** Removing a disguised seat closes nothing; the Host bids the *disguise* adieu, by the name in force. A seat that is added back returns as it left unless the dialog says otherwise.

### The Host's announcements

New builders and one exported writer in `lib/services/host-notifications/writer.ts`: `postHostDisguiseAnnouncement`. Every row carries both voicings. `systemKind` is `disguise-swap`, `disguise-reveal` or `disguise-note`; none sets a presence `hostEvent`, because the seat never left.

Below, **W** is the wearer's name, **P** the disguise's, and *card* is the same identity block a join carries (`identityOrDescriptionLines`, rewritten in Phase 0 to take an `OutwardCharacter`).

**"Left and joined" (`swap`).** The public row is built by calling `buildRemoveContent` / `buildRemoveOpaqueContent` and `buildAddContent` / `buildAddOpaqueContent` and joining the results. A test asserts the text is byte-identical to a real removal followed by a real join, so the wording can never drift. To the room it is a departure and an arrival; only the operator's chip calls it a disguise.

| Change | `content` (the operator's transcript) | `opaqueContent` (what a model reads in an opaque room) |
|---|---|---|
| Put on | The Host bids W adieu — they have departed the Salon. ¶ The Host welcomes P to the Salon. ¶ *P's card* | W has left the scene. ¶ P has joined the scene. ¶ *P's card* |
| Take off | The same, with P leaving and W arriving, and *W's card* | likewise |
| Change | P₁ leaves, P₂ arrives, *P₂'s card* | likewise |

After a `swap`, Aurora posts her opening-outfit line for the new arrival under its name (`postOpeningOutfitWhisper`), exactly as an arrival does.

**"Revealed" (`reveal`).** The draft copy stands; it is tuned in live evaluation.

| Change | `content` | `opaqueContent` |
|---|---|---|
| Put on | The Host begs the company's attention: W has assumed a disguise before your very eyes, and shall go about as P until further notice. ¶ *P's card, headed "As P appears:"* | W has put on a disguise in front of everyone present and now appears as P. Everyone here knows that P is W. ¶ *P's card* |
| Take off | The Host begs the company's attention: P casts off the disguise and stands revealed as W. ¶ *W's card* | P has removed a disguise and is revealed to be W. P was W all along. ¶ *W's card* |
| Change | Both sentences, in that order | likewise |

A `reveal` sets `knownTo` to `"everyone"` on the row it writes.

**"Not a word" (`none`).** No public row. Names simply change from that moment. An operator who wants their own words in the Host's mouth chooses this and uses Insert Announcement.

**Private notes (`disguise-note`), with every choice.** One whisper to the wearer, and one to each seat let in on a covert disguise. They are the true record in the transcript, they tell the wearer why the Host just said they had left, and they join `OPERATOR_FACING_WHISPER_KINDS` (`app/salon/[id]/whisper-visibility.ts`) so the operator sees them without the whisper toggle.

- To the wearer — `content`: "The Host murmurs to W alone: the disguise is on. To the room you are P now." plus one of "They believe W has gone and a stranger has come in." / "They watched you put it on, and know perfectly well who you are." / "Nothing was said to the room." `opaqueContent`: "You are now disguised as P." plus the plain equivalent.
- To a seat let in — `content`: "The Host murmurs to K alone: P is W, in disguise. The others do not know." `opaqueContent`: "P is W in disguise. The others present do not know this."
- Taking it off posts the mirror note to the wearer.

Chip labels and importance go in `app/salon/[id]/components/system-message-labels.ts` (`KIND_DISPLAY_OVERRIDES`: "Disguise", "Unmasking", "Disguise (private)"; importance high).

### What each reader is given

This is Phase 0's inventory. Each reader is moved onto the door once, with no change in output; when the door learns of the ledger in Phase 2 the right-hand column becomes true without the reader being touched again. Rows marked ★ need work of their own in a later phase.

**Names in history (`loadSpeakerNames`, no viewer).**

| Reader | Moved to | With a disguise |
|---|---|---|
| `resolveSpeakerNames` and its ~25 callers | Takes the chat's id as well as its seats; returns names that answer `get(participantId, at?)`. `speakerLabel` and `transcriptLineLabel` pass the line's `createdAt`. | Rule 1. |
| `getParticipantName` / `attributeMessagesForCharacter` (`message-attribution.ts:218,249`) | The same names object and each row's `createdAt`. | Rule 1. The wearer's own lines carry the disguise's name too: one transcript for everyone. |
| Courier `resolveSpeaker` (`courier-transport.service.ts:235`) | Deleted in favour of the shared resolver. | Rule 1. |
| Markdown transcript export, Scriptorium archive render, Pascal research, Brahma's readers | Inherit through `loadSpeakerNames`. | Rule 1. The export carries no legend of who was whom. |

**The speaking seat's own name handling (`cast.termsFor`).**

| Reader | Moved to | With a disguise |
|---|---|---|
| `buildIdentityStack`, `buildIdentityReinforcement`, `buildSystemPrompt` | Unchanged: they take the real `Character`. | Still "You are W". |
| `applyMultiCharacterTurnAnchor` | The `[Name]` prefill takes `nameInForce`. | Matches the wearer's own lines in history. The prose anchor still says who they are. |
| `stripCharacterNamePrefix` | The speaking seat's `termsFor`. | Both the true and the worn names. |
| `truncateAtForeignSpeaker` | The other seats' `termsFor`. | The names those seats go by. |
| `buildDirectAddressRegex` (`skip-signal.ts:261`) | The speaking seat's `termsFor`. | Worn and true. |

**Shared, room-view readers (`viewer: room`).**

| Reader | Moved to | With a disguise |
|---|---|---|
| Scene-state tracker (`scene-state-tracking.ts:207`) | Names and the `scene` physical pick from the cast. | The disguise's. |
| ★ `formatCurrentSceneState` via `turn-scene-state.ts` | — | A read-time overlay beside `liveClothingOverrides`: each entry's `characterName` and `appearance` are replaced from the room cast, so a change shows on the next turn without a second writer of `sceneState`. |
| Summary fold, title, recall query, extraction window | Labels from `loadSpeakerNames`. | Rule 1. No mapping is ever written into the shared summary. |
| `titleForCast` (`lib/chat/opening/defaults.ts:96`) | Names from the room cast. | A chat's title uses the names the room knows. |
| Story background (`story-background.ts`) | Appearance inputs, `describeCharacters`, the gender prefix and the name back-fill take the room cast; the equipped outfit is still looked up by the participant's real character. | Draws the disguise. ★ The wearer's depiction guidelines never apply under one. |
| Absent-mention chips (`absent-mentions.ts`), `presenceOf` | `cast.isPresent`. | The disguise's names are in the room; the wearer's own are not, and their chip shows their real public card as for any absent character. ★ The Concepts Named row adds "present, disguised as P" for the operator. |
| Atlas `personTerms` (six call sites) | People from the cast as well as the workspace. | A disguise's name and aliases count as a person: a person still wins over a thing. |

**Per-seat readers (`viewer: seat`).**

| Reader | Moved to | With a disguise |
|---|---|---|
| Referent ledger (`buildReferentSections`, `turn-trailing.ts:211`) | People, pronouns and in-room status from the responding seat's cast. | As that seat knows the room. |
| `assembleTurnRecall` (`turn-recall.ts:142-151`) | The present-name map and the inter-character subjects from the cast; a subject's id is `knownCharacterId`. | A disguise the seat is not in on brings a name and **no id**, so no "About W:" block is triggered by W's hidden presence. |
| `buildExtractionContext` (`extraction/context.ts:203`) | The cast is the holder's. | See [Memory](#memory). |
| `self_inventory` (`buildContextCharacters`, `buildOtherParticipantsInfo`) | The caller's cast. | The disguise. |
| Carina's asker card (`loadAskerIdentity`, `carina.service.ts:189`) | The room view of the asking seat. | A disguised asker is described as the disguise. |
| In-scene rehearsal (`in-scene-voiced.ts:248`) | Builds its cast as a turn for that seat does. | Likewise. |
| ★ Peer vault reads (`allowCrossCharacterVaultReads`) | — | The peer list a character is offered, and `getAccessibleMountPoints`, omit the vault of a wearer the caller is not in on. |

**Staff writers (`nameInForce` at the moment of writing).** The Host's remove, status-change, turn-pass, turn-yield, nudge, silent-mode, join-scenario and user-character builders; `postHostAddAnnouncement` (which takes an `OutwardCharacter`); the off-scene and left-behind cards (`outwardOf`); Aurora's two outfit lines and the job that schedules them; the portrait notice; Prospero's profile notice; the Librarian's document lines; Pascal's inventory and custom-tool lines; the autonomous-room start banner; stream frames' `characterName`; the turn query's `nextSpeakerName`; Storyteller bids.

★ **Staff rows that would name the wearer's vault.** A Librarian or Prospero row about a disguised seat's activity in its *own vault* publishes the store's name ("W Character Vault"). While the seat wears a disguise, such a row is targeted to the wearer and the seats in on it, never public.

**The operator's character (`cast.userBinding()`).** `resolveUserCharacter`, `resolveUserCharacterName`, `findUserParticipantName`, `resolveUserIdentity`.

**Not moved (mechanics, or the operator's own instruments).**

- Turn order, talkativeness, connection profile, tools, the wardrobe and the Inventory themselves, Pascal's conditions on `metadata`, progressions.
- Carina's answerer lookup, the `log` tool, research and Brahma's `lookup_character`: workspace-wide, by real name. A disguise's name names no answerer.
- The chat list's cards, which show the real characters: the list is the operator's index.
- Brahma, the LLM Inspector and the Almanack.
- The name resolvers of the individual tools are re-pointed at `cast.termsFor` but not unified; they disagree today about aliases, and that is not this feature's quarrel.

### `{{user}}` and `{{persona}}`

When the operator's own character wears a disguise, `{{user}}` and `{{persona}}` become the disguise's name and description in every other seat's prompt.

- `cast.userBinding()` returns the outward name and description of the operator's seat. With a wearing that is the snapshot's.
- It is the same for every other seat, in on it or not. A seat that knows is told who it is by the [Who is who](#the-wearers-prompt-and-what-a-seat-in-on-it-is-told) section; binding by viewer would mean recompiling a stack each time someone is let in.
- `wear.ts` recompiles every other seat's identity stack (`recompileCharacterSeats`) whenever the operator's seat puts a disguise on, changes it, refreshes it or takes it off. At an arrival the stacks are compiled after the disguise step and are handed the wearing in memory.
- The builder's output for a given input is unchanged, so `IDENTITY_STACK_BUILDER_VERSION` is not bumped and no golden moves.
- **The consequence, stated plainly for the help page:** whatever an author wrote about `{{user}}` now reads as being about the disguise. A character whose prompt says "{{char}} is {{user}}'s sister" will take Count Orlov for her brother. A disguise meant to fool a character who has such a prompt needs that prompt to not depend on `{{user}}`, or the operator should let the fiction stand.

### The wearer's prompt, and what a seat in on it is told

One new trailing section, `disguise`, in `TrailingSections` / `orderedSections` (`lib/chat/context/turn-trailing.ts`), after `inventory` and before `inform`. Built by `buildDisguiseSection(viewer)` from the ledger at read time. Reads only, never throws, **empty-is-absent**: a chat with no wearings is byte-identical to today's.

For the wearer (wording tuned in live evaluation and pinned by a golden):

```text
## Your disguise
You are W. In this conversation you are disguised as P. Everyone else sees and hears P, and your lines appear under that name. Nothing of your own looks or manner shows. Answer to the name and keep to the part unless you decide to give yourself away.
Nobody present knows who you are.          | K and L know who you are; nobody else does. | Everyone present knows it is you.
How P appears to them:
- Also known as: …
- Pronouns: …
- Age: …
- Known as: <identity>
- Manner: <description>
- Appearance: <physical description>
For the part: <notes for the wearer>
Earlier here you appeared as P₀.           (one line per earlier wearing in this chat, and "as yourself" between them)
```

For a seat in on someone else's disguise:

```text
## Who is who
P is W in disguise. The others present do not know.   | Everyone present knows.
P₀, who was here earlier, was W in disguise.
```

The second form is also what keeps a reveal alive after the Host's row has been folded out of history: the summary fold skips Staff rows, and the shared summary never carries the mapping.

The section may use the word "disguise". Nothing a seat *not* in on it reads may (rule 2).

### Memory

- **The wearer's own memories** are theirs, formed as ever. Their extraction context adds one line when they wore a disguise inside the window: "In this conversation W appeared to the others as P."
- **A holder who is in on it** has the cast entry "P (W in disguise)", and memories about that seat carry `aboutCharacterId` = `knownCharacterId` = W.
- **A holder who is not** has the cast entry "P", with the disguise's pronouns. A memory about P is stored the way the extractor stores one about a named person who is not a character in the instance: the name in the text, and never W's id. Their canon file, if they keep one, is naturally `Others/P.md`. No `aboutDisguiseId` is added; text recall finds these memories, and the link can come later if that proves thin.
- **Recall** follows the cast (above): memories about P surface by their text, not by W being in the room.
- **A reveal becomes a memory.** On a `reveal`, when a seat is let in privately, and when a seat arrives with "the company knows who it is" (`followUpDisguisedArrivals`, `lib/disguises/arrival.ts`, for the seats present), each seat that learns it gets one admitted memory about W — "P, met on <date>, was W in disguise" — through the parent-side path the established-fact memories use. Without it a character would know the truth for the rest of the chat and forget it by the next one. Since 5.1 a `DISGUISE_REVEAL_MEMORIES` job admits it, so that an embedding outage does not lose it.
- Nothing is relinked retroactively: earlier memories about "P" stay as they were written.

### Faces and images

- **A face at once.** The bodies of the chat's `set-avatar` and `remove-avatar` actions (`app/api/v1/chats/[id]/actions/avatars.ts:69,146`) move into `lib/chat/chat-avatar.ts` (`setChatAvatar`, `clearChatAvatar`); the actions and `wear.ts` both call them. `AvatarTimelineSourceSchema` gains `disguise` and `disguise-removed`. Put-on binds the disguise's portrait immediately; take-off binds whatever was in force immediately before the wearing. A new bubble therefore never wears the wrong face, and old ones keep the face of their moment through `avatarAt`.
- **No portrait yet.** A `disguise` row with no image is a mask placeholder, not "the character's own avatar": `SalonAvatarSegment` gains `placeholder`, and `avatarAt` answers it before falling back to an earlier face.
- **Then a redraw, queued.** Put-on, change, refresh and take-off each call `refreshAvatarForAppearance` — the door the wardrobe and the Inventory use — so one avatar job per character waits for the chat's next turn, several changes cost one picture, the chat's avatar setting gates it, and an autonomous room draws nothing. Nothing is generated at the moment of the change.
- **The job draws what the room sees.** `buildCharacterAvatarPrompt` takes the seat's room-view `OutwardCharacter` (name, head-and-shoulders pick, pronouns for the gender anchor, `humanoid`) and the outfit actually on. The cache key already derives from the prompt, so a disguise and its wearer in the same clothes cannot share a cached face; a test pins it. The picture is filed where avatars are filed today, tagged with the disguise's id (`linkedTo`), and pictures so tagged are left out of the wearer's own avatar rolls.
- **The camera button** on a disguised seat's card redraws the disguise, by the same job.
- **Story backgrounds and `generate_image`** draw the room cast. `{{Name}}` placeholders resolve against the chat's cast first and the workspace second, so `{{P}}` draws the disguise and `{{W}}` still draws W as themself.

### Clothes

A disguise may name an outfit. It is optional twice over: the field may be absent, and the operator may untick "Dress the part" when putting the disguise on.

- **The field.** `outfit` is a list of wardrobe references, by id or by title. They are resolved in the *wearer's* wearable pool at put-on (`loadWearablePool`, `resolveWearable`), so a disguise on a shared shelf dresses whoever wears it from what they can reach. A reference that does not resolve is skipped and reported to the dialog (`outfitSkipped`); a disguise never fails to go on for want of a garment.
- **Putting it on.** The resolved items are composed into one fitting from nothing and committed once, through the function behind the chat's `set_all` equip. Its body moves from the route file into `lib/wardrobe/` so the action and `wear.ts` share it. Provenance is the operator's (`operatorWardrobeProvenance`). The `on` row records `outfitEntryBefore`, the outfit history entry that was current, so that taking the disguise off can change back to the wearer's own clothes. On a change from one disguise to another the entry is carried forward from the wearing being closed, never re-read, so Change back always returns to what the wearer wore before any disguise. The entry current now is recorded only when the wearing being closed holds none (a first put-on, or a disguise that dressed nothing) and the new disguise dresses the wearer.
- **Aurora's line follows the announcement.** `notifyWardrobeChanged` gains `announce: 'change' | 'none'` (the history is settled and the avatar queued either way). With "left and joined" it is `none`, and the newcomer's opening-outfit line says what they arrived in. With "revealed" it is `change`: the room watched. With "not a word" it is `none`.
- **Taking it off.** When `outfitEntryBefore` is set, the dialog offers "Change back" (ticked): `rollbackWardrobe` moves the outfit to that entry, leaving off anything since archived or deleted, as rollback already does. Aurora's line follows the same three cases. With nothing to go back to — the seat arrived in the disguise — the clothes stay on and the operator dresses them from the wardrobe dialog.
- **At an arrival** the disguise's outfit is the seat's starting outfit unless the operator chose one in the dialog; the Starting Outfit row says "From the disguise".

### The post

A disguise can send letters and receive them. The letter a correspondent holds is shaped exactly like any other (rule 2).

**Who signs.** One function, `postalIdentityFor(chatId, sender, inReplyTo)` in `lib/post-office/address.ts`, used by `send_mail` and the Salon's Compose Mail alike:

1. A reply to a letter that was addressed to a disguise is signed by that disguise, in whichever chat it is written. An answer never gives the wearer away because they happened to write it somewhere else.
2. Otherwise, the disguise the sender's seat is wearing in the chat the letter is sent from.
3. Otherwise, the character.

A letter signed by a disguise is stamped `from: P` and `fromCharacterId: <the disguise's id>`. The field becomes the sender's *postal id* — a character's id, or the id of the disguise a letter was sent under — and a letter from a disguise has the same keys as any letter. The file name takes P's slug. The wearer's own name and id appear nowhere in it.

**Who it reaches.** `resolveMailRecipient(token, { chatId, sender, inReplyTo })`, the one resolver, in this order:

1. A reply to a letter whose postal id is a disguise's: that disguise.
2. A character by id.
3. A live character by name, as today. **A real character always wins over a disguise of the same name:** a letter to "Bob" goes to Bob, even while an impostor sits in the room.
4. A disguise the sender has met: one worn, at any time, in a chat where the sender has a seat (`findByDisguiseId` / `disguiseName` on the ledger), matched by name without aliases, as mail matches today. The sending chat first, then the most recent.
5. Otherwise the usual refusal.

**Delivery to a disguise.**

- If a present seat in the sending chat is wearing it, the letter goes straight into that wearer's `Mail/`.
- Otherwise it is **held**: a row in `held_mail`.
- Held letters are released by `releaseHeldMail(disguiseId, wearer)`, oldest first, keeping their original `sentAt`, then deleted from the queue:
  - when anyone puts the disguise on, changes into it, or arrives in it (`wear.ts`, `seatArrivals`);
  - at the mail check of any character who is wearing it — the per-turn check and `surfaceOperatorMailForChat` — which catches a letter posted while the disguise was already on in another chat.
- A letter delivered for a disguise carries three more keys in the wearer's vault: `forDisguiseId`, `forDisguiseName`, and `deliveredToCharacterId`. It also carries `character_read: false`, so no doc tool, search or shared-vault read by anyone can open it and learn whose postbox takes P's letters. The mail tools read through the mailbox service and are unaffected. Ordinary letters gain no keys and stay byte-identical.
- Suparṇā's whisper, `list_mail` and `read_mail` add "addressed to you as P" for such a letter. The "Answer it" instruction is unchanged; rule 1 above signs the answer.

**The sender's confirmation** for a disguise names no postbox — the address would be the wearer's vault — and says only that Suparṇā has the letter in hand for P.

```sql
CREATE TABLE "held_mail" (
  "id"           TEXT PRIMARY KEY,
  "disguiseId"   TEXT NOT NULL,
  "disguiseName" TEXT NOT NULL,   -- as addressed
  "fromName"     TEXT NOT NULL,
  "fromPostalId" TEXT NOT NULL,   -- a character's id or a disguise's, as it will be stamped
  "sentAt"       TEXT NOT NULL,
  "body"         TEXT NOT NULL,   -- as it will be delivered, reply preface included
  "inReplyTo"    TEXT,
  "createdAt"    TEXT NOT NULL
);
CREATE INDEX "idx_held_mail_disguise" ON "held_mail" ("disguiseId", "sentAt");
```

`HeldMailRepository` (`repos.heldMail`): `addHeld`, `findByDisguise`, `deleteByIds`, `findAll`, `upsertRows`; every method classified for the job child. A release is serialised per disguise in the parent. In the child the deliveries and the deletes are buffered together; a letter is never read back.

**The operator's views.** Compose Mail lists a disguised seat of the operator's as "P (W)" and offers the disguises worn in the chat as recipients. The mailbox view badges a letter addressed to a disguise. A disguise's editor shows the letters waiting for it, each of which can be discarded.

### Arrivals: New Chat, Add Character, Merge From, Continue Elsewhere

A disguise can be on from a seat's first moment. `seatArrival` is the one door, so the work is done once.

- **Schema.** `DisguiseSelectionSchema = { characterId, mode: 'none' | 'chosen' | 'previous_chat', disguise?: { mountPointId, path }, inOnIt?: 'nobody' | 'everyone' }`, beside `OutfitSelectionSchema`.
  - `POST /api/v1/chats`: `disguiseSelections` (`createChatSchema`).
  - `?action=add-participant`: `disguiseSelection` (`addParticipantSchema`).
  - `?action=merge`: `disguiseSelections`.
- **The default rule**, `defaultDisguiseMode(seat)` in `arrival.ts`, the only one, for every door: `previous_chat` when the source chat (a continuation's or a merge's) has that character in a disguise now, or when a returning seat left in one; otherwise `none`.
- **Casting defaults** (`resolveCastingDefaults`, `?action=casting-defaults`) gain `disguiseModes` and `previousDisguises` (name and portrait per character), so each dialog shows what the chat will get and sends only what the operator changed.
- **`seatArrivals` gains a step 0, before the outfit.** It resolves each selection, puts it to the room checks (`checkRoomFor`; a refused seat arrives as itself, the refusal answered in `refused` and told in the Green Room when one is narrating), takes the snapshot and records an `on` row with `announcement: 'arrival'`. `effectiveAt` is the baseline (`1970-01-01T00:00:00.000Z`) at `chat-start`, so everything the seat writes is covered, and "now" for a join or a merge. Every later step is handed the new wearing **in memory**: the opening can run in the job child, where the write is only buffered, so a step must never read the ledger back.
  - The disguise's outfit, if it has one, becomes the seat's outfit selection when the caller sent none.
  - Identity stacks are compiled with the wearing in hand (it changes `{{user}}` when the seat is the operator's).
  - The Host's welcome introduces the disguise. With `inOnIt: 'everyone'` it adds the reveal sentence; otherwise it is an ordinary welcome.
  - Aurora's opening-outfit line and the user-character introduction (`lib/chat/opening/staff.ts:126`) use the name in force.
  - The greeting is a turn, so the disguise section reaches it. **A disguised seat does not use its scripted `firstMessage`**: author text in the character's own voice would name them. It composes its opener.
  - Held mail for the disguise is released.
- **Merge From.** A merged character arrives `previous_chat` by default, carrying the source chat's current snapshot, so the Host's recap (which names people as the source chat knew them) and the newcomer agree. What the source chat's cast knew does not travel: nobody in the receiving chat is in on it unless the operator says so.
- **Continue Elsewhere.** `apply-chat-continuation.ts` copies the ledger rows of every travelling seat into the new chat with participant ids remapped (`upsertRows`), dropping from `knownTo` any seat left behind. Replayed lines keep their names, and travelling seats keep what they know. The left-behind card describes whoever was left as the room knew them.
- **Autonomous rooms.** Selections apply at creation like any other chat. Changes afterwards need the room paused.
- **The component.** `components/disguises/disguise-selector.tsx`, modelled on `components/wardrobe/outfit-selector.tsx`, mounted directly under the Starting Outfit block in `NewChatForm.tsx`, `AddCharacterDialog.tsx` and `MergeConversationModal.tsx`. One collapsed row per character with a badge: "As themself", "As Count Orlov", "As before: Count Orlov". Expanded: the character's reachable disguises grouped by shelf (`GET /api/v1/characters/[id]/disguises?action=reach&projectId=…`), a preview, and "The company knows who it is" (off by default). The row is hidden for a character with no reachable disguise and no previous one.

### The Salon

- **Where.** A mask button in each participant card's tool row, beside the camera, wardrobe and Inventory buttons (`components/chat/ParticipantCard.tsx:335-377`). It opens `DisguiseDialog` (a `BaseModal`) through a new `onDisguise` callback on `ChatActions` (`components/providers/chat-context.tsx`), built in SalonView's `chatActions` memo.
- **The dialog**, "A Change of Face":
  - What the seat wears now, with its portrait, and the chat's earlier wearings for that seat.
  - The reachable disguises grouped by shelf, with search and a preview (portrait, name, aliases, pronouns, age, the three texts, the outfit it comes with, letters waiting for it), a warning when the name belongs to a character elsewhere in the instance, and a refusal when it belongs to someone in the room.
  - "How shall the room hear of it?" — a `SegmentedRadioGroup`: **Slip out, stroll in** (`swap`), **Before their very eyes** (`reveal`), **Not a word** (`none`).
  - With `swap` or `none`: "Who is in on it?" — the other seats, none ticked.
  - "Dress the part" when the disguise has an outfit; "Change back" when taking one off.
  - Buttons: **Put It On**, **Change**, **Take It Off**, **Refresh from the File**, **Manage Disguises…** (opens the library on the wearer's shelf).
  - Busy while the change waits behind a running turn; disabled, with the reason, while an autonomous run is running.
- **Reading the ledger.** `GET /api/v1/chats/[id]?action=disguise-ledger` returns the wearings with portrait URLs resolved (operator view). The Salon reads it through TanStack (`useDisguiseLedger`, `queryKeys.chats.disguiseLedger(id)`), and the key joins the `chats:<id>` row of `lib/realtime/topic-map.ts`. Names in the Salon therefore follow the ledger in every open tab, without depending on `fetchChat()`.
- **Bubbles.** `getMessageAvatar` returns the name in force at the message's time, and a small mask glyph with the tooltip "W, as P".
- **Sidebar card.** Name line: the disguise's. Second line: "W, in disguise" with the mask badge. The collapsed strip shows the portrait with a mask dot. The streaming bubble, speaker selector ("P (W)"), whisper dialog, header breadcrumb, Storyteller board and raised-hand chip take the same name helper.
- **Participant enrichment is not changed.** The card still holds the real character (profiles, prompts, subprompts); the disguise is an overlay drawn from the ledger.

### The library

- **Cards.** A `DisguisesCard` beside the Wardrobe, Inventory and Atlas cards on the character page (`app/aurora/[id]/sections/AppearanceSection.tsx`) and the project page (`app/prospero/[id]/ProjectDetailView.tsx`). Group and General shelves are reached through the dialog's `ContainerSelect`, as they are for the other families, and from a "Disguises" button on the Aurora index. No left-rail entry.
- **Dialog.** `components/disguises/disguises-control-dialog.tsx` on the shared item-browser shell (`ItemControlDialogShell`, `FolderBrowserShell`, `ItemPicturesSection`), with its provider mounted in `app-layout.tsx`.
- **Editor.** Name, aliases, pronouns, age, the three texts with their hints, the five image prompts (optional; pipelines fall back through `pickPhysicalDescription`'s order to the full description), "has a body that can be drawn as one", portrait, outfit (a picker over the shelf's own wardrobe and General's, or a title typed by hand), notes for the wearer, letters waiting, archive. **Copy from a Character…** fills a new disguise from a real character's outward fields.
- **Client plumbing.** `lib/disguises/container.ts`, `request.ts`, `queryKeys.disguises`, `lib/hooks/use-disguises.ts`.

### API

| Route | Actions |
|---|---|
| `/api/v1/disguises`, `/api/v1/disguises/[disguiseId]` | General shelf. Collection: list, `folders`, create, the folder actions, `move-items`, `copy-items`, `duplicate`, `move-to-tier`, `copy-to-tier`, `copy-from-character`. Item: GET (also `?action=held-mail`), PUT, DELETE (also `?action=discard-held-mail`). |
| `/api/v1/{characters,projects,groups}/[id]/disguises(/[disguiseId])` | The same through the factory. The character collection also answers `?action=reach&projectId=&chatId=` with the pool. |
| `/api/v1/disguises/[disguiseId]/images` | Portraits, through `createItemImagesRoute`. |
| `POST /api/v1/chats/[id]?action=disguise` | `{ participantId, op: 'put-on' \| 'take-off' \| 'change' \| 'refresh' \| 'set-audience', disguise?, announce?: 'swap' \| 'reveal' \| 'none', knownTo?: 'everyone' \| participantId[], dress?: boolean, changeBack?: boolean }` |
| `GET /api/v1/chats/[id]?action=disguise-ledger` | The wearings, portraits resolved. |

All through `withActionDispatch`; bodies are strict Zod schemas; every GET on a shelf goes through `probe` and never provisions.

### Data: migrations, export, backup

- **Migrations** `add-chat-disguise-timeline-table-v1` and `add-held-mail-table-v1`, modelled on `add-chat-avatar-timeline-table-v1`: each table's DDL lives once under `lib/database/backends/sqlite/`. A `PRETTY_LABELS` entry apiece; `npm run build:cli-migrations`. No change to `chats`, `chat_messages` or `characters`.
- **`docs/developer/DDL.md`** gains both tables.
- **Export / import.** Ledger rows travel with their chat, held mail with the instance's data (`lib/export/ndjson-writer.ts`, `lib/export/types.ts`, `quilltap-import-stream.ts`, `execute.ts`, `$defs` entries and the three `systemKind` values in `public/schemas/qtap-export.schema.json`). Disguise files travel with their stores and vaults as ordinary documents. Nothing is excluded.
- **Backup / restore.** `backup-service.ts`, `restore/archive.ts`, `restore/restore.ts` (`upsertRows`).
- **`ID_FIELDS`** (`lib/backup/id-fields.ts`):
  - `disguiseTimeline`: `chatId` → chat (`drop-row`); `participantId` → participant (`drop-row`); `characterId` → character (`keep`); `knownTo[]` → participant (bespoke: the value may be the string `"everyone"`); `hostMessageId` → message (`null`); `sourceMountPointId` → mountPoint (`null`); `snapshot.portraitImageId` → any (`keep`).
  - `heldMail`: `fromPostalId` → any (`keep`).
- **Cascade.** Chat deletion by the foreign key; character deletion by `deleteByCharacter` in `lib/cascade-delete.ts`; disguise deletion deletes its held mail.
- **Realtime.** `record` publishes `chats`; family writes publish `disguises`.

## Out of scope

- Any character tool for disguises, and any character access to the folder.
- A disguise that changes how the wearer *thinks* (a different personality, manifesto or system prompt). The wearer plays the part as themself.
- Levels of knowing (a stranger learning less than a friend). The door is built to take it; nothing here builds it.
- AI-designed disguises. Copy from a Character is in; a wizard is later.
- Detecting an in-story unmasking from the dialogue.
- A disguise as a Carina answerer or a Brahma lookup.
- Unifying the tools' name resolvers.

## Phases

0. **The outward door.** `lib/characters/outward/`, every reader in the inventory moved onto it, characterisation tests first, no change in behaviour. Shippable alone.
1. **The library.** The family, the path closure, the routes, the library UI, its help page. Shippable alone: a shelf of disguises nobody can wear yet.
2. **The ledger and the core.** Table and repository, `ledger.ts`, the door reading it, `wear.ts`, the chat action, the Host's announcements, the trailing section, `{{user}}` and the stack recompile, the leak-test harness.
3. **The starred readers.** Scene-state overlay, peer vaults, vault-naming Staff rows, memory, faces and the queued redraw, clothes.
4. **The post.** Signing, addressing, held mail, release, the three operator views.
5. **The Salon.** The dialog, the card, bubbles, the ledger query.
6. **Arrivals.** The selector in three dialogs, casting defaults, `seatArrivals` step 0, merge, continuation.
7. **Data and words.** Export, import, backup, the docs below, live evaluation on V4test.

Nothing can put a disguise on before Phase 5, so Phases 2 to 4 can be committed separately without shipping a feature that leaks.

## Tests

- **Phase 0 characterisation:** for a fixture chat, the output of every reader in the inventory is captured before the move and compared after it. The identity-stack goldens pass untouched throughout.
- **The leak test**, `__tests__/unit/lib/disguises/disguise-leaks.test.ts`, modelled on `__tests__/unit/lib/pascal/intervention-leaks.test.ts`. A fixture chat of three seats; one wears a covert disguise, and in a second pass that one is the operator's own seat. The wearer's name, each alias, and marker sentences planted in their identity, description, physical description and vault name are canaries. It walks every model-facing path — the turn context and identity stack of a seat not in on it, the summary fold, title, scene state, the story-background, `generate_image` and avatar prompts, extraction, recall, the Courier's two bundles, `self_inventory`, the whisper and give resolvers, every Staff writer, a letter sent by the wearer and the sender's confirmation of a letter to the disguise, every `doc_*` tool and `search` aimed at the disguise file and at a letter held for the disguise — and asserts no canary and no "disguise". It then asserts the wearer's own context still contains their canaries, and that a seat let in on it is told exactly once per turn.
- **Announcement equality:** a `swap` row's text equals a real removal's plus a real join's.
- **Rule 1:** a line written before, during and after a wearing is labelled three ways; a removed seat's lines keep their names.
- **Byte identity:** a chat with an empty ledger builds the same context as before the feature; an ordinary letter is byte-identical to today's.
- **Ledger selectors:** wearings, `knownTo` growth, a reveal closing a covert wearing, "everyone" covering a later arrival, baseline rows.
- **File:** parse and serialise round trips, the heading rules, empty fields staying empty, unknown keys.
- **`{{user}}`:** the operator's seat putting on, changing and taking off recompiles every other stack and no other time; the builder version is unchanged.
- **Faces:** a put-on binds a face before any message can be written; one job per character survives several changes; a disguise and its wearer never share a cached face; a portrait-less disguise shows the placeholder.
- **Clothes:** unresolved references are skipped and reported; the three announcement cases; change-back lands on `outfitEntryBefore`; an arrival takes the disguise's outfit only when none was chosen.
- **Post:** who signs in each of the three cases; a real character beats a disguise of the same name; held, then released at put-on and at a wearer's mail check; a release in the job child reads nothing back; a letter for a disguise is closed to every doc tool and open to `read_mail`.
- **Chokepoints:** the brand is applied in one file; only `wear.ts` calls `disguiseTimeline.record`; only the door reads the ledger on a prompt path; only `vault-writes.ts` binds the folder store; `policyFromContent` has no outside caller; only `lib/post-office/` reads or writes `held_mail`; a location write publishes `disguises` and a read does not.
- **Arrival:** `defaultDisguiseMode`; step 0 runs before the outfit; later steps never read the ledger back (run under the child proxy).
- **Guards:** `id-fields-guard`, `method-classification-guard`, the binder allowlist.
- **Components:** the dialog and the selector, with `renderWithQuery`.

## Documentation

- **Help (plain voice):** new `help/disguises.md` and `help/project-disguises.md`; updates to `chat-participants.md` (the mask button, the card), `chat-multi-character.md`, the New Chat, Add Character and Merge pages, `salon-host-introductions.md` (apparent presence), `shared-character-vaults.md` and `character-system-transparency.md` (the closed folder, the hidden vault, the closed letters), the mail pages (signing, held mail), `wardrobe.md` (an outfit that comes with a disguise), `character-editing.md` and the project page's help (the cards). `disguises.md` states the `{{user}}` consequence in its own section.
- **Developer:** `rules/characters.md` (the outward door and `OutwardCharacter`), `rules/item-families.md` (a Disguises section), `rules/salon-turn.md` (rule 1, the ledger, the trailing section), `rules/document-stores.md` (the path policy), `rules/tools-and-consoles.md` (the post's two resolvers), `DDL.md`, `API.md`, `GLOSSARY.md`, `docs/FEATURES.md`, `ROADMAP.md`, `docs/CHANGELOG.md`, and `.claude/commands/update-documentation.md` if a doc is added to its list.

## Decisions of record

Settled with the operator on 2026-12-02. Do not reopen them. **Bold** marks the five where the operator chose differently from what was first proposed; the rest were accepted as proposed. D59 onward follow from those five and from the door.

### The idea

| | Decision |
|---|---|
| D1 | The words are "disguise", "wearer" and "in on it". The Host announces; the library belongs to no persona. |
| D2 | The operator's own character may wear one, like any seat. |
| D3 | A disguise may carry the name of a real character who is not in the room (an impostor), with a warning. It is refused only when the name or an alias belongs to someone present. |
| D4 | Two seats in one chat may not wear the same disguise. Different chats may. |
| D5 | No disguise over a disguise. Changing replaces. |

### The file

| | Decision |
|---|---|
| D6 | One Markdown file: frontmatter and four fixed headings. |
| D7 | Fields: name, aliases, pronouns, age, identity, description, physical description with its five image prompts and `humanoid`, portrait, notes for the wearer, and an optional outfit. No title, birthday, example dialogue or talkativeness. |
| **D8** | **A disguise replaces every outward fact. Nothing of the wearer shows through; it must support a change of sex or of shape. There is no "keeps".** |
| D9 | Age is a fixed number. |
| D10 | No public progressions under a disguise. |
| **D11** | **A disguise may optionally carry an outfit that goes on with it and comes off with it.** |
| D12 | Notes for the wearer exist and are optional. |
| D13 | A wearing is a snapshot taken at put-on. Refresh re-reads the file. |
| D14 | Copy from a Character now. An AI wizard later. |

### Shelves

| | Decision |
|---|---|
| D15 | A seat may be given only what its character reaches: own vault, own groups, the chat's project, General. Same-named disguises on different shelves are all listed. The project roster is not consulted. |
| D16 | `Disguises/` is not kept when a character is archived. |
| D17 | Cards on the character and project pages, a button on the Aurora index, no left-rail entry, no group-page card. |
| D18 | The folder is closed to every character, the wearer and transparent ones included. |
| D19 | An existing folder named `Disguises` becomes closed to characters, with a changelog note. |
| D20 | Nothing about disguises is excluded from exports or backups. |

### Who knows

| | Decision |
|---|---|
| D21 | The dialog offers the per-seat list of who is in on it. |
| D22 | "Everyone" includes characters who join later. |
| D23 | A slip or a guess in the dialogue changes nothing until the operator acts. |
| **D24** | **`{{user}}` and `{{persona}}` switch to the disguise when the operator's character wears one.** |
| D25 | The wearer's own lines appear to them under the disguise's name. Confirm in live evaluation. |
| D26 | Others' memories of a disguise are not linked to the wearer or to the disguise. No `aboutDisguiseId` now. |
| D27 | After a reveal, earlier memories about the disguise are left as written. |
| D28 | A reveal, and being let in privately, writes a memory for each seat that learns it (D58). |

### Announcements

| | Decision |
|---|---|
| D29 | There is a third choice: say nothing. |
| D30 | No fourth, free-text choice. Insert Announcement serves. |
| D31 | "Left and joined" reads to the room exactly as a real one. Only the operator's chip marks it. |
| D32 | The reveal copy in this spec stands as a draft, tuned in live evaluation. |
| D33 | Changing from one disguise to another is one action with one announcement. |
| D34 | Letting more seats in later is its own action, with a private word from the Host. |
| D35 | After "left and joined", Aurora describes the newcomer's outfit. |

### The Salon

| | Decision |
|---|---|
| D36 | A mask button on each participant card, beside the wardrobe and Inventory buttons. |
| D37 | The operator sees the disguise's name on a bubble, with a mask glyph and the true name in the tooltip. |
| D38 | Chat titles use the names the room knows. Chat list cards show the real characters. |
| D39 | A change waits for a running turn chain to finish. In an autonomous room it is refused until the room is paused. |
| **D40** | **While disguised, the avatar is redrawn from the disguise's description. Like a wardrobe or Inventory change it queues an avatar update; it does not draw at once.** |
| D41 | With no portrait, a mask placeholder shows until a redraw lands. |

### Arrivals

| | Decision |
|---|---|
| D42 | An "Arrives as" row per character under Starting Outfit in New Chat, Add Character and Merge From. Default "as themself"; "as before" for a continuation, a merge and a returning seat. |
| D43 | At arrival, one "the company knows who it is" switch, off by default. |
| D44 | A character arriving in disguise does not use their scripted first message. |
| D45 | A seat removed while disguised returns in the disguise unless the operator chooses otherwise. |
| D46 | In Continue Elsewhere, travelling seats keep their disguises and what they know. |
| D47 | In Merge From, what the source chat's cast knew does not travel. |

### Everything else

| | Decision |
|---|---|
| **D48** | **Mail is deliverable to a disguise and is sent as the disguise by whoever wears it. Letters for a disguise nobody is wearing wait in a queue and are routed to the wearer's own inbox when someone puts it on. The letter's frontmatter records that it was for the disguise and delivered to the character.** |
| D49 | A disguised asker is described to a Carina answerer as the disguise. |
| D50 | With shared vaults on, the wearer's vault is hidden from seats not in on it, and Staff lines that would name it go only to those who know. |
| D51 | Story backgrounds draw the disguise. With D8, the wearer's depiction guidelines never apply under one. |
| D52 | Pascal's conditions, custom tools, progressions and metadata keep reading the real character. |
| D53 | The Markdown transcript export carries no legend of who was whom. |
| D54 | The dialog shows the seat's history of disguises in the chat. |
| D55 | Name 100 characters, 20 aliases, no cap on the number of disguises. |
| D56 | No further reader was named beyond the inventory. The leak test is the standing check. |
| D57 | Targeted at 4.16-dev (assumed). |
| D58 | A reveal writes one memory per learning seat, admitted through the parent as established-fact memories are. |

### What follows from those

| | Decision | From |
|---|---|---|
| D59 | The work starts with Phase 0: one door for outward facts, built as a refactor with no change in behaviour, and shaped so that levels of knowing can be added behind it later. | The operator's suggestion |
| D60 | `OutwardCharacter` is a branded type that only the door makes. | D59 |
| D61 | The `{{user}}` binding is the same for every other seat, in on it or not; those who know are told by the Who is who section. Every other seat's identity stack is recompiled when the operator's seat changes face. | D24 |
| D62 | A false name over the wearer's own face is made with Copy from a Character, not by letting fields through. An empty field is empty for the room. | D8 |
| D63 | "Dress the part" is a tick at put-on and "Change back" a tick at take-off, both on by default. A reference that cannot be resolved is skipped, never fatal. | D11 |
| D64 | Put-on binds the disguise's portrait or the placeholder at once, so no bubble wears the wrong face, and only the redraw is queued. Pictures drawn for a disguise stay out of the wearer's avatar rolls. | D40, D41 |
| D65 | A letter sent under a disguise is shaped like any letter: `fromCharacterId` holds the disguise's id. | D48, rule 2 |
| D66 | A reply to a letter that was addressed to a disguise is signed by that disguise wherever it is written. | D48 |
| D67 | A real character always wins over a disguise of the same name when a letter is addressed. | D48, D3 |
| D68 | A character can write to a disguise they have met in a chat they sit in, by its name. | D48 |
| D69 | A letter delivered for a disguise is closed to every doc tool and search (`character_read: false`); the mail tools still read it. | D48, rule 2 |
| D70 | Held mail is also released at a wearer's mail check, not only at put-on. Deleting a disguise deletes its held mail. | D48 |
