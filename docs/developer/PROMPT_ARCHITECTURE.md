# Prompt Architecture

How Quilltap turns a character, a chat, and a moment into the messages a provider actually receives.

The short version: **the system prompt is a stable, cacheable block of character identity, and everything that changes turn to turn is delivered as a message in the transcript.** That split is the whole design. It replaced an older architecture in which a dozen dynamic blocks (scenario, roster, wardrobe, project context, memories, summary, timestamp) were concatenated into one system prompt on every turn — which meant every prompt-cache prefix was invalidated by every scene change, and the user could never see what the model had been told.

---

## 1. The governing principle

Two rules explain nearly every decision in this subsystem:

1. **If it is stable for a character, it goes in the system prompt.** Identity, base prompt, manifesto, personality, aliases, pronouns, appearance, example dialogue. Each turn builds this region afresh from what is stored (`seatIdentityStack`); the same inputs give the same bytes, and providers keep it warm across turns.
2. **If it varies with the moment, a member of the Staff says it out loud in the transcript.** Scenario, who joined, who went silent, what time it is, what the character is wearing, what they remember, what the project is, what letters arrived. These are real chat messages with a `systemSender`, visible to the user in the Salon with the speaking feature's avatar, and delivered to the model as ordinary conversation history.

Rule 2 buys three things at once: prompt-cache stability (dynamic content lives *after* the cache breakpoint, not inside the prefix), user visibility (nothing is whispered to the model that the operator cannot read), and natural recency (the model treats "the Host notes it is now half past nine" as an event in the scene, not as a standing instruction).

**Do not add turn-variable content to the system prompt.** That is the one change most likely to look like an improvement and quietly cost a large fraction of the cache-hit discount.

---

## 2. What the model actually receives

For one Salon turn, in wire order:

| # | Role | Content | Varies |
|---|---|---|---|
| 1 | `system` | **Identity stack** + roleplay template + math-notation note + Taboo section + standing instructions (project/group) + tool instructions + tool reinforcement | Per character (cacheable prefix) |
| 2 | `system` | **Identity reminder** — fully static "you are {{char}} and only {{char}}" | Character name only |
| 3 | `system` | **Compressed-history block** — the rolling summary, only when budget compression fired | Every few turns |
| — | `system` | Agent-mode instructions, when agent mode is on (inserted after the system group) | Rare |
| 4 | `user`/`assistant` | **Conversation history**, attributed by `name`; Staff whispers re-roled to `user`; a cache breakpoint on the first surviving Librarian summary | Every turn |
| 5 | `user` | Host **timestamp** whisper, when `autoPrepend` mode fires | Per cadence |
| — | `system` | Tool-change notice, when the user just changed the tool slate (inserted before the last user message) | Rare |
| 6 | `user` | **New user message**, plus trailing per-turn sections (see §9) and any attachments | Every turn |
| 7 | `assistant` | Multi-character anchor `[Name]` prefill — **non-Anthropic providers only** | Multi-character |

Blocks 1–3 are emitted as separate system messages precisely so their cache lifetimes are independent: the persona prefix does not get invalidated when the rolling summary is refolded.

**Block 3 is used only while the lines it covers stand as they did.** The summary is made after a reply, for the next turn, and kept in memory and in `chats.compressionCache` with how many lines it covers and a digest of their roles, seats and texts (`coverageOf`, `lib/chat/context/compression.ts`). The next turn compares that with the conversation as it stands (`endOfCovered`). If a covered line was edited, deleted, replaced by a newer version or re-attributed to another speaker, or a line was put among them, the summary is dropped. A turn whose prompt is over the budget then makes a new one on the spot, which costs one cheap-model call while the operator waits, and new bytes in block 3, so a provider's prompt cache misses from there on. If that call fails, the turn goes out with no summary. Lines after the covered ones are the word-for-word window, so a change there keeps the summary.

The **inform block** is not a system block. It rides the trailing context sections of the turn (§9: Core whisper, recall, mail, progressions, **inform**, turn note), appended to the new user message — or, on a chained / continue / autonomous turn with no new user message, to the trailing-only user message. Trailing, it is the last thing about the world the model reads before answering, and it comes *after* recalled memories that might contradict it. (It used to sit as a bare system block between 2 and 3; on a long history a weaker model treated it as ambient and disbelieved it when its own recall disagreed.) It never touches the cacheable prefix. It is **empty-is-absent**: when there is nothing to deliver, nothing is appended, and the turn assembles byte-for-byte as it did before the feature existed. Neither `IDENTITY_STACK_BUILDER_VERSION` nor `PROMPT_CACHE_STRUCTURE_VERSION` is bumped by it.

**Local providers see them folded into one.** A local runtime applies the *model's own* chat template, and the Qwen family — plus several Llama- and Gemma-derived templates — raises an exception on any system message after index 0, rejecting the whole request. So the Ollama and OpenAI-Compatible request builders fold the leading `system` run into a single message at request-build time, joining the contents with a blank line (`collapseLeadingSystemMessages` in `@quilltap/plugin-sdk/runtime`; `OpenAICompatibleProvider.acceptsRepeatedSystemMessages`, which defaults to `true`). Nothing about the assembly above changes, and no hosted provider's bytes or cache breakpoints move — see [bug 82](https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs/fixed/bug-82-three-leading-system-messages.md). A new local provider must opt into the same fold; a new hosted one must not.

The Host's **"spoken of" introduction** (the card once posted the first time an absent workspace character was named) is no longer posted at all. Absent people reach the model through the referent ledger (§9), card included, on every turn they are named; the operator sees a name chip at the first mention with the same card on hover (`lib/chat/absent-mentions.ts`, `?action=absent-mentions`). In the history the card could land between a line and the reply that leaned on it, and the pronoun lost its antecedent. Cards already in old chats are record-only (`isOffSceneMentionIntroduction`, `lib/services/host-notifications/off-scene-kinds.ts`): stripped by `buildMessageContext` and `extractVisibleConversation`, and hidden from the Salon feed. The Host's **left-behind** notice (Continue Elsewhere, kind `off-scene-left-behind`; legacy rows keep `off-scene-characters` and open with `LEFT_BEHIND_INTRO_PREFIX`) is not a record and stays in the history. The Courier transport still passes both kinds: it builds its own transcript and has no ledger.

On Anthropic, step 7 is impossible (Sonnet 4.6+ rejects a trailing `assistant` message — "does not support assistant message prefill"), so the multi-character anchor is appended to block 1 as prose instead. The same constraint is why every Staff whisper reaching the model is re-roled to `user`.

---

## 3. The identity stack — `buildIdentityStack()`

`lib/chat/context/system-prompt-builder.ts`. Blocks, in order, each omitted when empty:

1. `## Character Identity` — "You are {{char}}. Everything that follows defines who you are…"
2. **Base system prompt** — the participant's `selectedSystemPromptId`, falling back to the character's `isDefault` prompt, falling back to nothing.
2a. `## Additional Instructions` — the participant's `selectedSubpromptIds`, resolved from the character vault's `Subprompts/*.md` by `seatIdentityStack` and rendered as `### <title>` blocks under the wrapper "The following also apply to you in this conversation." Omitted entirely when none are selected, so the output for an unselected seat is byte-identical and no version bump was needed.
3. `## Character Manifesto` — `character.manifesto`, under the wrapper "The following you hold as true about yourself, without question."
4. `## Character Personality` — `character.personality`, under the wrapper "The following is what you know about yourself. Others do not see it unless you show them."
5. `## Character Aliases` — "You also go by: …"
6. `## Character Pronouns` — "Your pronouns are subject/object/possessive. Use them whenever you refer to yourself in narration…"
7. `## Physical Appearance` — "This is how you look — …": the selected physical description (`shortPrompt` → `mediumPrompt` → `longPrompt` → `completePrompt` → `fullDescription`, first non-empty), with its usage-context note. The wrapper is second person; the body stays noun phrases because it is shared with the image pipelines.
8. `## Example Dialogue Style` — `character.exampleDialogues`, under the wrapper "This is how you speak."

Joined with `\n\n`. `{{char}}`, `{{user}}`, `{{scenario}}`, `{{persona}}` are resolved **here**. `{{user}}` and `{{persona}}` are the chat's first operator seat as the room is told of it (`loadUserBinding`), the same for every seat.

Every block addresses the character in the second person — same register as the preamble — and the author-carried fields (3, 4, 8) get referent-fixing wrappers rather than any policing of the author's own person. Outward-facing renderers (§8's identity cards, Host whispers) stay third person: their referent is someone other than the reader. **Any edit that changes this function's output must bump `IDENTITY_STACK_BUILDER_VERSION` (same file) and register a golden in `__tests__/unit/cache-determinism/system-prompt.test.ts`** — CI fails in both directions if you forget (see §6).

### What is deliberately *not* in the stack

- **`description`** — the acquaintance-level vantage point. It reaches the model through `{{description}}` if the base prompt uses it, through the Host's join announcement, and through other characters' identity cards — but it is not pushed as its own block.
- **`identity`** — the strangers-know vantage point. It exists for *other* characters' view of this one (see §8), not for the character's own prompt.
- **`scenario`** — the chat's scenario is announced by the Host at chat start and lives in history. It only feeds `{{scenario}}` here.
- **`title`** — the private framing; never sent.
- **`firstMessage`** — written into the transcript at chat creation, not into the prompt.

See the character-fields glossary in [CLAUDE.md](../../CLAUDE.md) before moving any of these; the four vantage points are not interchangeable.

## 4. The per-turn wrapper — `buildSystemPrompt()`

Same file. Takes the identity stack (built by `seatIdentityStack`; here, for a caller that has no seat) and appends, in order, with `{{user}}` naming the operator without the voice they have chosen for the turn (`operatorOfThePrompt` in `turn-system-prompt.ts`), so that switching who they speak as leaves block 1 byte-identical:

1. **Roleplay template** — the chat's `roleplayTemplateId`, inherited from project default → user default on first use and then persisted onto the chat (`getRoleplayTemplate` in `lib/services/chat-message/participant-resolver.service.ts`). Template-processed.
2. **Math-notation note** — universal, template-free. The Salon renders KaTeX only for `$$…$$`; single-`$` is deliberately disabled so prose like "$50 … $20" is not eaten as math. Without this note models reach for `$x$` or `\(x\)` and their formulas render as literal text.
3. **Taboo section** — the instance-wide forbidden-phrase list (`instance_settings['taboo']`, Settings → Chat → Taboo). Read asynchronously by the caller and handed down, because this builder is synchronous by design. An empty list emits nothing at all, byte-for-byte. Phrases are emitted verbatim and never template-processed — a user phrase may legitimately contain `{{…}}`. The preamble's wording is load-bearing; read the comment on `TABOO_SECTION_PREAMBLE` before editing it.
4. **Standing instructions** — the chat's project `instructions` plus the `instructions` of every group the *responding character* belongs to (`lib/chat/context/standing-instructions.ts`), resolved async by the caller like Taboo and rendered `[STANDING INSTRUCTIONS]` → one headed block per source, groups sorted by name for cache determinism. Stable per character per chat — it changes only when a project/group is edited or a membership changes — which is why it may live in the cacheable prefix even though project *context* (description, store roster) was deliberately moved out to Prospero whispers in Phase E: the whisper content is turn-variable, instructions are not. Empty emits nothing, byte-for-byte. Unlike Taboo the section IS template-processed (`{{char}}`/`{{user}}`), matching the roleplay-template precedent. Help and Brahma chats never see it (separate builders); Carina one-off queries mirror it (see §13).
5. **Tool instructions** — native tool rules, simple-JSON instructions, or text-block instructions, selected per turn by the orchestrator from the resolved tool mode.
6. **Tool reinforcement** — one line, only when tools are present, second person like everything above it: "*When you use workspace tools, you CALL them — you do not merely describe calling them.*"

The `{{timestamp}}` template variable is populated here **only** when `timestampConfig.autoPrepend` is false; the auto-prepend path is a Host whisper instead.

## 5. Identity reinforcement — block 2

`buildIdentityReinforcement(characterName)` emits a fully static "you control only {{char}}, never write another participant's turn, do not prefix your reply with your own name" block.

It deliberately **does not name the other participants**. An inline roster is exactly the turn-variable content that bisects a cache prefix; the model already knows who is present from Host roster announcements in history and from per-message `name` attribution. Keep it static.

## 6. Building the stack

**A turn builds its seat's stack; it does not read a stored one.** `seatIdentityStack(chat, seat, { character, characters })` (`lib/chat/context/seat-identity-stack.ts`) gathers the seat's prompt and subprompt choices, the scene and the operator's character (`loadUserBinding(chat)`), and calls `buildIdentityStack`. Its callers are `buildTurnSystemPrompt` and the in-scene rehearsal (`in-scene-voiced.ts`, which puts the prompt picked in its dialog in place of the seat's own). So an edit of a character, of the operator's own character, of a subprompt or of the scene is in the next turn of every chat, an autonomous room's included. (A Courier turn in delta mode is the exception: its short bundle, `renderCourierDeltaAsMarkdown`, carries no system prompt. The edit is in the full bundle beside it, and the help pages that promise the next reply say so, which `character-edits-reach-chats.test.ts` holds.) An edit changes the prefix, so each running chat that has the character misses the provider's prompt cache once.

- **The binding is the chat's, not the turn's.** `{{user}}` is the first operator seat, whoever the operator is speaking as. Never pass the turn's `userCharacter` to the stack.
- **A failed read of the room fails the turn** (`loadUserBinding` throws): a prompt must not name the wrong person. Subprompts that cannot be read are left out, with a warning.
- **The bytes are held** by the goldens of `__tests__/unit/cache-determinism/system-prompt.test.ts`, and `seat-identity-stack.test.ts` holds that the prompt equals the one built from a stored stack while nothing has changed.

**The stored copy.** `lib/services/system-prompt-compiler/compiler.ts` still keeps `chats.compiledIdentityStacks` (see [DDL.md](DDL.md)), a stamped envelope `{ version, stacks: { participantId → stack } }`, and its writers still run when a chat opens, a seat or its choices change, the scene changes, a subprompt is edited or the operator's seat changes face. No turn reads it: it is there for a version from before this change, after a downgrade, and its `version` (`IDENTITY_STACK_BUILDER_VERSION`) is what such a version checks. A grep-test in `seat-identity-stack.test.ts` fails on a new reader.

## 7. Provider prompt caching

Two independent mechanisms:

- **Cache key** (`lib/llm/cache-key.ts`) — `quilltap:char:<characterId>:v<N>`, keyed per **character**, not per chat, because the persona block is what forms the prefix. Providers apply it differently: `prompt_cache_key` (OpenAI, Grok), `user_id` (DeepSeek's real KV isolation), `user` (OpenAI-compatible, Z.AI, OpenRouter), ignored (Anthropic, Ollama, Curl). Bump `PROMPT_CACHE_STRUCTURE_VERSION` when the *structure* changes — tool-schema shape, system-prompt layout, persona-block format — not for wording edits.
- **Content breakpoints** (Anthropic) — `ContextMessage.cacheControl` marks the first surviving Librarian summary whisper in the selected history, so system + tools stay hot across summary folds and only the summary-and-after re-prefills.
- **Conversation breakpoints** (Anthropic plugin, `applyHistoryBreakpoints`) — with the `system_and_long_context` strategy the tail breakpoint goes on the message *before* the final one, never on the final message: block 6 carries that turn's trailing sections, which the next turn's copy of the same message no longer has, so a breakpoint there writes an entry no request can read. In a tool loop the same rule caches each step for the next. Arrays of 20+ messages also get a stepped mid-history breakpoint, placed only if the four-breakpoint limit allows after tools, system and the summary head.
- **Explicit breakpoints** (OpenAI plugin, `cache-breakpoints.ts`, gpt-5.6+) — these models reuse a prefix only at a cache boundary, and the implicit one lands after block 6, so history was never read back. OpenAI looks a prefix up only at boundaries marked in the current request and writes only the latest four, so the plugin sends `prompt_cache_options: { mode: 'explicit' }` and marks every stable boundary: the end of the leading developer block and every later user/developer message and `function_call_output` (latest 48). Block 6 is marked only inside a tool loop. Older models keep implicit caching and `prompt_cache_retention: '24h'`.

## 8. Where the dynamic content went

Everything the old architecture concatenated into the system prompt now has a speaker. All of these are real messages with `systemSender` set (see the enum in `lib/schemas/chat.types.ts` — that is the authoritative list).

| Was a prompt block | Now says it | `systemKind` / trigger |
|---|---|---|
| Scenario | **The Host** | `postHostScenarioAnnouncement` at chat start |
| "You are talking to X" | **The Host** | `postHostUserCharacterAnnouncement` at chat start |
| Multi-character roster, joins, departures, status | **The Host** | `add` / `remove` / `status-change`; join announcements carry the character's vault `identity.md`, falling back to `description` |
| Silent-mode rule | **The Host** | `postHostSilentModeAnnouncement` |
| Timestamp | **The Host** | `timestamp`, on the `autoPrepend` cadence |
| Off-scene character cards | **The Host** | First time a non-participant workspace character is name-dropped in real dialogue; idempotent via `hostEvent.introducedCharacterIds` |
| Project context, Quilltap General | **Prospero** | Chat start, then every `projectContextReinjectInterval` messages. Carries description + store roster only — `project.instructions` moved into the standing-instructions block of system block 1 (§4) and is deliberately absent from the whisper |
| Group stores / personal vault | **Prospero** | Targeted whisper to the responding character, same cadence |
| Current outfit, wardrobe, outfit changes | **Aurora** | Opening-outfit whisper; outfit-change whispers from the wardrobe job |
| Conversation summary | **The Librarian** | Rolling-summary fold |
| Memory recall, recap, inter-character memories, knowledge, scene state | **The Commonplace Book** | One consolidated whisper per turn, plus `relevant-conversations` and `retrospective-recall` |
| — (new) | **Aurora Core** | Core packet on a first / periodic / silence / context-transition cadence (`lib/chat/context/core-whisper-trigger.ts`) |
| — (new) | **Suparṇā** | New letters in the character's vault `Mail/` folder |

### Transcript body vs. LLM body

Staff writers populate **two** bodies in lockstep: `content` (persona-voiced, what the operator reads) and `opaqueContent` (persona-free). When any non-user character in the chat has `systemTransparency !== true`, the whole chat goes opaque-anywhere and every character's LLM context reads `opaqueContent ?? content`, so no character hears the Staff by name when a companion cannot. The user character does not count toward the test. The Salon UI always shows the full persona voicing. Swap point: `normalizeWhisperRoles` in `lib/services/chat-message/context-builder.service.ts`.

The same pass re-roles Staff messages from `ASSISTANT` to `USER` — they are inputs *to* the character, not utterances *from* it, and an assistant-role tail 400s on Anthropic. Whispers carrying attachments stay `ASSISTANT` so the Lantern image walker can still find them structurally.

### Whisper visibility

`targetParticipantIds` scopes a message: null/empty is public, otherwise only the sender and the targets see it — enforced in single-character context too, so a private aside cannot leak there. Consolidated Commonplace Book whispers are **stripped from LLM context entirely** (recall is recomputed each turn and inlined fresh; stale copies would just bloat the window). The `relevant-conversations` kind is exempt — it is posted on fold and intentionally persists.

## 9. Trailing per-turn sections

Recall reaches the model as plain second-person prose appended to the new user message, not as the persona-voiced whisper. `buildCommonplacePersonaWhisper` writes the transcript body ("*The Commonplace Book turns to the entries that bear on this moment…*"); `buildCommonplaceLLMContext` writes the model's ("*You remember the following entries that bear on this moment…*"). Same for the Core whisper and Suparṇā's mail.

Sections are appended to the new user message in this order, separated by `---`:

1. Aurora Core packet
2. Commonplace Book recall (scene state → recap → relevant memories → inter-character memories → knowledge → relevant past conversations → retrospective recall). The relevant-past-conversations section is present only when the instance-wide `memoryRecall.perTurnConversationSummaries` setting is on (off by default); otherwise that list reaches the character through the recap, the fold-posted `relevant-conversations` whisper, or the retrospective mini-recap.
3. Suparṇā mail
4. Character progressions
5. Inventory
6. Inform block (`INFORM_BLOCK_HEADER` + the operator's passages, standing first) — after recall on purpose, so an inform outranks a recalled memory that contradicts it. Since 4.13 the header vouches for feelings and resolve as well as facts and outranks the character's usual temperament
6a. Established-fact reminder (`buildEstablishedFactReminder`, `lib/chat/context/established-fact-reminder.ts`) — every established fact (both kinds) posted since this seat last spoke (`findLastOwnTurnMs`), in posting order under `ESTABLISHED_FACT_REMINDER_HEADER`, seat lines name-prefixed, capped at 8,000 characters (oldest dropped). Right after the inform block, so the operator's vouched words travel together. Reads only; a swipe measures "last spoke" on the history the original saw. Empty-is-absent.
7. Referent ledger, "Who is being spoken of" (`buildReferentLedger`, `lib/chat/context/referent-ledger.ts`) — everyone named in the last 6 spoken lines, most recent first, with pronouns, in the room or not, who last named them and the sentence; then the card of each listed person not in the room. Leaves out the responder and the latest line's author. Names are read through the name roster (`lib/chat/name-roster.ts`): the longest name at each place, one person per name, a name over an alias, the room over elsewhere. A name two people are tied for is listed as "either A or B". Where a listed name is close to that of someone in reach (the responder, anyone in the room, anyone else listed), a "Names here that are close to one another" block under the list says which of them the name means. Empty-is-absent.
8. Closing echo, "The line you are answering" (`buildClosingEcho`) — the new user message repeated (its closing paragraphs past 1,500 characters), so the last thing the model reads about the conversation is what it is answering. New-user-message turns only.
9. "Nothing to add" turn-skip note, then the raised-hand yield note
10. The storyteller section (a bid's instructions or a speaking turn's plan), when there is one

On continue / nudge / chained autonomous turns (and swipes) there is no new user message, so these sections (all but the echo), in the same order, are pushed as their own trailing `user` message, led by the chained-turn scene note when it applies. The order and both deliveries live in one function, `composeTrailingMessage` (`lib/chat/context/turn-trailing.ts`).

**The sections are measured before history is packed.** `buildContext` builds every Staff whisper and trailing section first, then gives history what `safeInputLimit` leaves after system blocks 1–3, the timestamp line, the whole trailing message and the caller's `reservedOutgoingTokens`. A section added here is counted automatically; one built after history is chosen would not be ([bug 263](https://github.com/foundry-9/quilltap-server/blob/dd200c695d4472ad4a268602b5a57e16dd09ca0d/docs/developer/bugs/fixed/bug-263-budget-blind-to-trailing-sections.md)).

**Established facts** ("Deus Ex Machina" in the UI — a name no model ever reads) are framed in history, not stored framed. `buildMessageContext` runs `frameEstablishedFacts` between the whisper filter and `normalizeWhisperRoles`, while `systemSender` / `systemKind` / `isEstablishedFact` are still on the rows: a seat line (USER row, `isEstablishedFact`) gets the seat frame; a machine fact (Host row, `systemKind: 'established-fact'`) gets the Host frame on a transparent roster and the plain frame when `isOpaqueAnywhere`, written into both `content` and `opaqueContent` so the Staff swap reads the right one. Fact rows are exempt from the history-access cut and the presence-window filter. Cheap-LLM transcripts (`extractVisibleConversation`), the summary fold, the extraction transcripts and the Courier delta frame them in the plain voice. Every frame, predicate and header lives in `lib/chat/established-fact.ts`.

**Character progressions** (§9a) are the newest of these and the only one derived from the wall clock.

### 9a. Character progressions

A **progression** is a named span of time on a character — a gestation, a recharging weapon, a fuse — stored under the reserved `progressions` key in the vault's `metadata.json`. Every prompted turn, the engine derives elapsed / remaining / percent from `Date.now()`, decides from the entry's own cadence whether *this* turn mentions it, and renders a second-person line. User documentation: `help/character-progressions.md`.

Three properties matter to this document:

- **It is never in block 1.** A per-turn clock inside the cached prefix would bisect the cache on every single turn. `IDENTITY_STACK_BUILDER_VERSION` and `PROMPT_CACHE_STRUCTURE_VERSION` are **not** bumped by the feature, and the cache-determinism suite asserts the negative directly: a character carrying progressions hashes identically to one carrying none.
- **It is ephemeral.** Recomputed every turn, never persisted as a message, and carrying no Staff persona. A transcript whisper per turn for a `turn`-cadence weapon would be noise.
- **Empty is byte-for-byte nothing**, and costs nothing: the chokepoint takes the event list as a *thunk*, so a character with no progressions triggers no history read at all.

Cadence is derived from message history rather than stored — `findLastOwnTurnMs` in `core-whisper-trigger.ts`, beside the Core whisper's own cadence, which set that precedent. Zero writes on the prompt path, no participant-JSON race, and safe in the forked job child (no read-your-writes). The accepted approximation: a character prompted who does not speak leaves no new turn, so a period-cadence entry can be mentioned once more inside the same period.

The section is built on every turn, `isContinueMode` included. Continue mode is not a model finishing its own sentence: it is every turn without a new user message — the Salon's Continue, a nudge, every chained speaker, every autonomous-room turn — so skipping it there (as the section once did, bug 254) withholds the report from most of a multi-character scene. On those turns the section rides the trailing-only user message. The Core whisper alone skips continue mode, by its own design.

**Ordering constraint:** the Core whisper is computed and placed before the Commonplace Book whisper, on purpose. Identity grounds the speaker; memory then situates them. Reversed, recall floods identity and the character starts performing the person who had those experiences rather than being the person who grew from them. Do not reorder without reading the Core whisper design first.

## 10. Templates

`lib/templates/processor.ts`. SillyTavern-compatible `{{var}}` substitution; unknown variables resolve to empty string.

| Variable | Value |
|---|---|
| `{{char}}` | Character name |
| `{{user}}` | User character name, or `User` |
| `{{description}}` | Character description |
| `{{manifesto}}` | Character manifesto |
| `{{personality}}` | Character personality |
| `{{scenario}}` | Chat `scenarioText`, falling back to the character's first scenario |
| `{{persona}}` | User character's description |
| `{{system}}` | Resolved base system prompt |
| `{{mesExamples}}` / `{{mesExamplesRaw}}` | Example dialogues |
| `{{timestamp}}` | Formatted time — only on the non-`autoPrepend` path |
| `{{trim}}…{{/trim}}` | Strips surrounding newlines |
| `wiBefore` / `wiAfter` / `loreBefore` / `loreAfter` / `anchorBefore` / `anchorAfter` | Declared, always empty — imported SillyTavern lorebooks become Atlas entries, which reach the model through the Commonplace whisper, not these slots |

Where substitution happens matters: identity-stack fields are resolved **at compile time** (so the cached stack is already substituted), while the roleplay template and tool instructions are resolved **per turn** in `buildSystemPrompt`. Taboo phrases are never processed.

`processCharacterTemplates` is the batch form, used for the first message at chat creation.

## 11. Character system prompts

```typescript
interface CharacterSystemPrompt {
  id: string
  name: string
  content: string
  isDefault: boolean
}
```

Selection order per participant: participant `selectedSystemPromptId` → the prompt flagged `isDefault` → none. Prompts are synced into the character's vault (`managed-fields.ts` → `buildSystemPromptFile`), edited on the character's page (`web/src/app/surfaces/character/prompts/`), and served by `/api/v1/characters/[id]/prompts`.

Starter prompts come from `SYSTEM_PROMPT` plugins, loaded by `lib/plugins/system-prompt-registry.ts` and addressed as `pluginShortName/promptName`. The bundled set ships in `plugins/dist/qtap-plugin-default-system-prompts/prompts/` as `MODEL_CATEGORY.md` (`CLAUDE_COMPANION.md`, `GPT5_ROMANTIC.md`, `GENERIC_COMPANION.md`, …). Every bundled prompt carries a shared "Whose story it is" block (narration as fact, explicit consent, no committee); all but `MODERN_GENERAL.md` add a trust disposition, and the Ollama pair carry a compact version. `__tests__/unit/plugins/default-system-prompts-content.test.ts` reads the shipped `.md` files and asserts that content, so an edit to a bundled prompt must keep it passing. Third-party collections: [System Prompt Plugin Development Guide](./SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md).

## 12. The public identity card

`buildPublicIdentityCard(character, userName)` renders the **surface** view one character has of another: name, title, pronouns, aliases, and the `identity` field — falling back to `description`, then to an explicit "no public identity on record" line so a bare name is never handed over with no context.

It deliberately omits `personality` and `manifesto`, the private vantage points, so surfacing a card to a third party cannot leak what others are not meant to see. Used by Carina (telling the answerer who is consulting them) and by off-scene introductions.

`buildOtherParticipantsInfo` still exists and is still exported, but no longer feeds the system prompt — it serves the mentioned-characters scan and identity-reinforcement naming.

## 13. Other prompt paths

| Path | Builder | Shape |
|---|---|---|
| **Help chats** | `lib/help-chat/system-prompt-builder.ts` | Same identity preamble and identity reminder, plus a help-assistant role, page documentation context, and other help characters. No roleplay template, scene state, timestamps, Concierge, or project context. |
| **Brahma Console** | `lib/brahma-console/system-prompt-builder.ts` | Character-less neutral brief. No identity, no personality, no page context, no memories. Optional SQL-access section when `run_sql` is enabled. |
| **Carina** | `lib/services/carina/carina.service.ts` | `buildIdentityStack` + an explicit scenario section + the standing-instructions section (project + the answerer's groups, mirrored insertion) + a "Reference Query / Who Is Asking" section built from the asker's public identity card + the answerer's own memory recall. No conversation history — the isolation is the point. A **forced** progressions report rides on the `role: 'user'` question, never on the single system message: that block carries the Anthropic breakpoint at index 0, and a per-turn clock inside it would bisect the cache on every query. |
| **`self_inventory`** | `lib/tools/handlers/self-inventory/builders.ts` | Reconstructs the prompt for introspection, including standing instructions. Known fidelity gaps: it omits the Taboo section a live turn carries, and now also the character-progressions section (§9a). |
| **Greeting** | `lib/chat/opening/run.ts` → `processMessage` | Not a path of its own: the opening's last phase runs one ordinary turn with `purpose: 'opening'`, so the opener gets the full turn context plus an ephemeral trailing opening note (`buildOpeningInstruction`). A character with a scripted first message says it, templated, with no model call (`finalizeScriptedOpener`), unless it arrives in disguise. |
| **Scenario Builder** | `lib/scenario-builder/system-prompt.ts` | Character-less brief for the Host drafting a starting scene: produce only the scene via `submit_final_response`; never name, count or describe the people present; no `{{char}}`/`{{user}}`; present tense; aim ≤1,000 tokens; mode-specific research instructions (web + stores for a real place, stores only for an in-world one, a "web unavailable" clause when it is); the server's current date-time; then the one-shot tool instructions. The user message carries mode/location/time/details, plus the chat's current scene and context summary in-chat, plus the draft and revision on Revise. **It never enters a chat's system prompt**: the scene it produces enters a chat exactly as hand-typed custom scenario text does. Not user-editable. |
| **Character-voiced announcer** | `lib/services/announcer/character-voiced.ts` | `buildSystemPrompt` with no Taboo phrases and no standing instructions. |

## 14. Traps

- **Never read a stored identity stack** (§6). It may hold a character as they were; a grep-test holds it.
- **Nothing turn-variable belongs in system blocks 1–2** (§1, §5).
- **The inform block is a trailing context section, and it is empty-is-absent** (§2). It is never inside the system prefix; it is the operator's words verbatim under one fixed vouching header (`INFORM_BLOCK_HEADER`), and when there is nothing pending the builder appends *nothing* rather than an empty string — that conditional is what keeps a turn without informs byte-identical and the cache-determinism golden intact. It is also the only reader of `chat_informs` on the prompt path (`buildInformBlock`), and it never writes: consumption happens in the finalizer, against a persisted assistant message. A **standing** inform (`permanent`) is never retired by consumption — the finalizer only stamps its first delivery — so it rides every turn (swipes included) until withdrawn; standing passages lead the block so its front stays stable turn to turn.
- **The `inform` record never reaches a model.** It is a Host transcript row documenting a delivery, and it wears `role: 'ASSISTANT'`, so a role filter alone lets it through. Three places strip it: `buildMessageContext` (every character, transparent or opaque, single- or multi-character, swipes included), `extractVisibleConversation` (every cheap-LLM task — titles, summaries, story backgrounds, and the async pre-compression whose output comes back as system block 3), and the Courier transport, which builds its own transcript from raw events. A new transcript-from-raw-events path must strip it too.
- **Do not reorder Core before/after Commonplace** (§9).
- **Never derive progression state at a call site** (§9a). Elapsed / remaining / percent come from `lib/progressions/` and nowhere else.
- **Cache-structure bumps are structural, not cosmetic** (§7).
- **Whisper role must end `user`.** Anthropic 4.6+ rejects an `assistant` tail; any new trailing injection has to follow the same pattern as the timestamp push.

## 15. Key files

| File | Role |
|---|---|
| `lib/chat/context/system-prompt-builder.ts` | `buildIdentityStack`, `buildSystemPrompt`, `buildIdentityReinforcement`, `buildPublicIdentityCard`, `renderTabooSection` |
| `lib/chat/context/standing-instructions.ts` | Resolve + render project/group `instructions` for the standing-instructions section |
| `lib/chat/context/seat-identity-stack.ts` | `seatIdentityStack` — a seat's identity stack from what is stored now |
| `lib/services/system-prompt-compiler/compiler.ts` | Keeps `chats.compiledIdentityStacks`, which no turn reads |
| `lib/chat/context-manager.ts` | `buildContext` — the turn's phases in order (module header has the map); `calculateContextBudget`; the option and result types |
| `lib/chat/context/turn-system-prompt.ts` | System block 1: the seat's identity stack, Taboo, standing instructions, truncation |
| `lib/chat/context/turn-compression.ts` | Budget-driven history compression (system block 3, the verbatim window) and memory compression |
| `lib/chat/context/turn-scene-state.ts` | The `## Current State` section and its per-recipient emission cache |
| `lib/chat/context/turn-recall.ts` | Recall assembly, knowledge retrieval, the recent-window query |
| `lib/chat/context/turn-whispers.ts` | The Staff whispers a turn posts: Host time, Aurora's Core, the Commonplace Book, Suparṇā's mail |
| `lib/chat/context/turn-trailing.ts` | `composeTrailingMessage` — the trailing sections' one order and delivery; turn notes; referent ledger |
| `lib/chat/context/turn-history.ts` | History selection (both chat shapes, compression window, summary anchors) and system blocks 1–3 |
| `lib/chat/context/turn-transcript.ts` | The build's one read of the chat's events |
| `lib/chat/whisper-sweep.ts` | `sweepPriorWhispers` — removes a recipient's stale snapshot whispers after a fresh one posts |
| `lib/chat/snapshot-whispers.ts` | Which Staff lines are snapshots that a fresher copy replaces |
| `lib/services/chat-message/context-builder.service.ts` | `readSeat` (what one seat reads, and in what words): history filtering, whisper role normalization, opaque body swap, multi-character anchoring |
| `lib/services/chat-message/orchestrator.service.ts` | Tool mode + tool instructions, Prospero cadence, agent-mode and tool-change injections |
| `lib/chat/context/message-attribution.ts` | `name` attribution, history-access and presence-window filtering, whisper visibility |
| `lib/chat/context/compression.ts`, `lib/chat/context-summary.ts` | Budget compression and the Librarian rolling summary |
| `lib/chat/context/inform-block.ts` | `buildInformBlock` — the one reader of `chat_informs` on the prompt path; selects, never consumes |
| `lib/chat/established-fact.ts` | Established facts: the predicate (`isEstablishedFact`), the frames, the reminder header and the transcript rule — the only place that knows the wording |
| `lib/chat/context/established-fact-reminder.ts` | `buildEstablishedFactReminder` — the trailing "since you last spoke" section; reads only |
| `lib/chat/context/core-whisper-trigger.ts` | Aurora Core cadence; `findLastOwnTurnMs`, shared with progressions |
| `lib/progressions/schema.ts`, `engine.ts` | Progression shape (Zod source of truth) and the pure, client-safe derivation |
| `lib/progressions/prompt-section.ts` | `buildProgressionsSection` — the one prompt-side reader of progression state |
| `lib/templates/processor.ts` | `processTemplate`, `buildTemplateContext`, `processCharacterTemplates` |
| `lib/llm/cache-key.ts` | Per-character provider cache key + structure version |
| `lib/plugins/system-prompt-registry.ts` | `SYSTEM_PROMPT` plugin registry |
| `lib/services/{host,prospero,aurora,librarian,commonplace,suparna,lantern,concierge}-notifications/` | Staff writers — persona body + opaque body per announcement |

## 16. See also

- [SYSTEM_FLOWCHARTS.md](SYSTEM_FLOWCHARTS.md) — turn-level flow diagrams
- [SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md](./SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md)
