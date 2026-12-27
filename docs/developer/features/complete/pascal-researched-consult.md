# Pascal: the researched consult and the `file` effect — Spec

**Status:** Implemented 2026-11-30 (4.15-dev) and checked live on V4test the same day. See [As built](#as-built) for where the build differs and what the live checks found.
**Owner subsystem:** Pascal the Croupier (custom tools — `lib/pascal/`, Workbench at `/custom-tools`).
**Builds on:** `pascal-custom-tools.md` (the format, the `llm` consult, effects and the run service), [research-kit.md](research-kit.md) (scope, the research discipline, loop guards), `pascal-operator-intervention.md` (the hold), `storyteller-mode.md` (tool effects and the ceiling check).

## Summary

A custom tool's `llm` block asks the cheap utility model one question with no context but the author's prompt. That is enough for a verdict or a line of colour. It is not enough for a tool that is supposed to *know things*: an archive terminal, a ship's computer, a records clerk, an oracle a character can put a free-form question to.

This spec adds two things.

1. **The researched consult.** An `llm` block may declare `research`. The consult is then answered by a read-only research loop on a capable model: it is shown the conversation the tool was run from, looks through the instance's stores for what is already established, and writes the answer the author's prompt asks for — from the facts where they exist, and invented to fit them where they do not. This is the same job New Entry from Lore and the Scenario Builder already do, and it runs on the same loop.
2. **The `file` effect.** A fifth kind of side effect writes a document into a store. Its first use is filing a researched answer so that the next run, in this chat or another, finds it and stays consistent with it. It is a general effect: any tool can file a document.

Everything downstream of the consult is unchanged: `{{llm}}`, the `llm` when-subject, both run orders, the hold dialog and Re-ask, and a failed consult becoming the author's `errorMessage`.

```json
{
  "$schema": "/schemas/qtap-custom-tool.schema.json",
  "name": "archive_query",
  "description": "Put a question to the Meridian Archive terminal.",
  "parameters": {
    "query": { "type": "string", "default": "", "description": "What to ask the Archive." }
  },
  "roll": "1d20",
  "outcomes": [
    { "when": { "gt": 7 }, "message": "{{llm}}", "state": "success",
      "brief": "The Archive answers in full." },
    { "when": { "gt": 2 }, "message": "{{llm}}", "state": "partial",
      "brief": "The record is damaged. Answer, but leave one important detail missing and say so." },
    { "when": true, "message": "ACCESS DENIED. The terminal locks for the night.", "state": "failure" }
  ],
  "llm": {
    "research": "instance",
    "prompt": "You are the Meridian Archive terminal. {{character}} typed: {{params.query}}\n\n{{outcome.brief}}\n\nReply as the terminal would, in under 200 words.",
    "errorMessage": "The terminal hums, then shows only static.",
    "maxOutput": 1500
  },
  "effects": [
    {
      "when": { "outcome": { "eq": "success" }, "llm": { "ok": true } },
      "file": { "store": "project", "folder": "Archive Answers", "title": "{{params.query}}", "content": "{{llm}}" }
    }
  ]
}
```

In this tool the dice decide how good the answer is, the researcher writes it, a full answer is filed to the project, and a roll of 1 or 2 never calls a model at all (§2.9).

## Decisions of record

Decisions 1 and 2 were made by the operator on 2026-11-30. The rest are proposed here.

1. **Reach is declared per tool, and there is no default.** `research` is `"chat"` or `"instance"`. A researched tool hands whoever can run it a query box into that reach, and the answer posts into the scene, so the author states the reach every time.
2. **Inventions persist by being filed to a store**, not by replaying a tool's earlier answers. Filing is an effect the author writes, so the author decides which runs become canon and where.
3. **Research is a mode of the existing `llm` block**, not a second block. One consult per run, one seam (`LlmInvoker`), one record (`pascalMeta.llm`).
4. **The researcher reads and never writes.** Its loop runs under an effect ceiling of `read` whatever the asking turn's ceiling is. The only writes of a run are Pascal's post and the tool's own declared effects.
5. **The researcher sees the conversation as the seat that ran the tool sees it.** Whispers that seat was not party to are left out. An operator's run with no character seat sees public messages only: its answer posts to the room like any other, so a wider view would let whispered content surface in a public result.
6. **The model is Brahma's inline profile**, with the Concierge's reroute for a flagged chat. The cheap utility model is not asked to run a tool loop.
7. **Failure is still an outcome.** A loop that errors, runs out of time or comes back empty yields `ok: false` and the author's `errorMessage`. No Prospero bubble, no throw.
8. **The plain consult keeps "no framing of ours".** Research mode necessarily adds a system prompt, the research instructions and the conversation. That framing exists only in research mode; a block without `research` behaves exactly as today.
9. **A consult nothing will read is not run.** This applies to both modes (§2.9). It is a small saving for the plain consult and a large one for a research loop.
10. **`file` writes one document per run, and the engine names it.** The author gives a store, a folder, a title and the content. No path is ever built from text a character or a model supplied.
11. **A filed answer is canon.** The researcher is told that an instrument's earlier filed answers are established fact. Provenance frontmatter is for the operator, who can audit and prune what an instrument has put on record.

## Part 1 — The definition format

### 1.1 `llm.research`

`CustomToolLlmSchema` (`lib/pascal/custom-tool.types.ts`) gains one optional field:

```ts
research: z.enum(['chat', 'instance']).optional()
```

- Absent: the plain consult, unchanged.
- `"chat"`: research inside what the seat that ran the tool can already read (§2.2). Documents only.
- `"instance"`: research across the whole instance, as the operator's own surfaces do. Documents, the record lookups and read-only SQL.

`prompt`, `errorMessage` and `maxOutput` keep their meanings and caps. In research mode the prompt describes the instrument and what was asked of it; it is one part of what the researcher is given (§2.5), not the whole conversation. `maxOutput` still trims the answer, and the researcher is told the cap.

### 1.2 The `file` effect

`CustomToolEffectSchema` gains a fifth kind beside the write, the wardrobe gesture, the inventory gesture and the log line. An effect is still exactly one of them.

```ts
file: z.strictObject({
  store: z.enum(['project', 'character', 'general']),
  folder: z.string().min(1).max(MAX_FILE_FOLDER_LENGTH),
  title: z.string().min(1).max(MAX_MESSAGE_LENGTH),
  content: z.string().min(1).max(MAX_MESSAGE_LENGTH),
})
```

- `store`: where the document goes. `project` is the chat's project, `character` is the rolling character's vault, `general` is Quilltap General.
- `folder`: a literal folder path inside the store. It takes no placeholders.
- `title` and `content`: templates, with the placeholder families a `log` line takes (`{{llm}}`, `{{outcome.*}}`, `{{params.x}}`, `{{character}}` and the rest).

`when` and `intervene` work as on every effect.

### 1.3 Validation

At load, beside the existing checks:

- `folder` is relative, has no empty, `.` or `..` segment, no leading or trailing slash, and no `{{`.
- `title` and `content` pass `validateTemplatePlaceholders`, so a `{{llm}}` needs an `llm` block and a `{{params.x}}` a declared parameter.
- The "exactly one kind" refine counts `file`.
- `isFileEffect` joins the other type guards; nothing re-tests keys by hand.

`research` needs no cross-field check. The table-first and oracle-first rules, and the rule that a prompt quoting `{{outcome.*}}` cannot sit beside a row that tests `llm`, hold for both modes.

### 1.4 What scene models see

Nothing new. The `run_custom` roster keeps its one line ("Consults a separate model; outcomes may test its answer") for either mode, and still never quotes the prompt. The roster does not say that a tool researches, what its reach is, or that it files anything.

### 1.5 The Workbench

- **The consulted oracle** section gains a three-way choice under the Consult toggle: no research, research this chat's stores, research the whole instance. The last carries a plain warning that the answer may draw on anything in the instance and will be posted into the scene. `ToolDraft` gains `llmResearch`; `tool-draft.ts` round-trips it.
- **Side effects** gains the `file` kind: a store select, a folder field, a title field and a content field, in `SideEffectsSection.tsx`, with the draft handling beside the `log` kind's in `tool-draft.ts`.
- The derived-effect badge shows `write` for a tool with a `file` effect (§3.6).
- The audit still spends no calls. A live preview of a researched tool has no conversation to read; see Open questions for `chat` reach on the bench.

## Part 2 — The researched consult

### 2.1 The seam

The execution core stays pure. `resolveLlmConsult` passes the mode through the options it already hands the invoker:

```ts
export interface LlmInvokeOptions {
  maxOutputChars?: number
  research?: 'chat' | 'instance'
}
```

`buildCustomToolLlmInvoker` (`lib/pascal/llm-consult.ts`) dispatches on it: no `research` goes to the existing cheap-model `consult`; with `research` it calls a new `researchConsult` in `lib/pascal/llm-research.ts`. Its context grows to carry what research needs:

```ts
export interface CustomToolConsultContext {
  userId: string
  chatId?: string | null
  characterId?: string | null         // the rolling character
  callerParticipantId?: string | null // the seat that ran the tool
  invokedBy?: 'llm' | 'user' | 'trigger'
  tool?: { name: string; title?: string }
}
```

The three callers supply it: the run service (`run-service.ts`, which already holds all of it), the Workbench route (no chat), and the hold dialog's Re-ask (`interventions.ts`, from the held run).

### 2.2 Reach becomes a research scope

Reach maps onto the research kit's two scopes through `resolveResearchScope`, and nothing else decides where the researcher may look.

| | `"instance"` | `"chat"` |
|---|---|---|
| Tool context | `operatorSurface: true` | `mountPool` |
| Scope | `everything` | `pool` |
| `researchKit` | `'full'` | `'documents'` |
| SQL | read-only `run_sql` | none |
| Records (conversations, characters, memories, groups, projects) | yes | no |

For `"chat"`, the pool is what the seat's own document tools could already read, built the way the document path resolver builds it (`lib/doc-edit/path-resolver.ts`): `resolveTieredMountPool` with the rolling character, the chat's other characters as the participant tier, the chat's project, and `roster: 'gated'`. That is the character's vault, the other participants' vaults, the character's group stores, the project's stores if the character is on its roster, and Quilltap General. A run nobody made uses the cast's reach, `resolveCastPool`. Under a pool scope the kit already leaves out documents marked `character_read: false`.

So `"chat"` reach exposes nothing the seat could not have read with its own tools. `"instance"` reach can read every vault, every other chat and every concealed document, and whatever it finds can end up in a posted answer. That is why reach has no default.

The new surface is registered in the research kit's surface test (`lib/research/__tests__/surfaces.test.ts`).

### 2.3 Model, key and the Concierge

- **Profile:** `resolveInlineBrahmaConnectionProfile` — the project's override, then the global inline setting, then the default profile. The key comes from `resolveConnectionProfileApiKey`. No profile or no key is a failed consult with that reason.
- **Concierge:** when `shouldUseUncensoredRoute(chat)` holds, the profile goes through `resolveProviderForDangerousContent`, the same reroute a chat turn takes, under the chat's resolved Concierge policy. The plain consult already reroutes in a flagged chat; a researched one must not be the exception. No one-shot loop reroutes today, so this is new ground (Open questions).
- The Workbench has no chat, so it is never rerouted, as now.

### 2.4 The slate

Built by `buildTools`, following New Entry from Lore (`lib/services/atlas-lore/atlas-lore.service.ts`):

- `agentModeEnabled: true`, `docToolsMode: 'read'`, `researchKit` and `sqlAccess` per §2.2, `effectCeiling: 'read'`.
- Off: wardrobe and inventory tools, `ask_carina`, workspace tools, memory search, web search, plugin tools (`pluginToolAllowlist: []`).
- No custom-tool roster is passed, so `run_custom` is never built. A consult cannot run another tool or ask Carina.

The tool context sets `toolOffer: built.offer` and `effectCeiling: 'read'`, so `resolveToolPermit` admits only this slate and nothing above a read.

### 2.5 What the researcher is told

The loop is `runOneShotToolLoop` with `agentKind: 'drafting'`, which turns on the research loop guards.

**System prompt** — a new builder, `lib/pascal/research-prompt.ts`. It carries, in order:

1. The job. A device, archive or informant in a story has been asked something. The request describes it and what was asked. Work out what is meant from the conversation, find what the instance already establishes, and write the reply.
2. The rule for facts and invention. What the stores establish is binding. Where they are silent, invent what the story needs: specific, plausible and consistent with everything found. Never contradict an established fact. Earlier answers filed by this instrument (§3.4) are established fact.
3. The rule for the reply. It is the instrument's output and nothing else: no sources, no caveats, no mention of searching, stores or tools, no word on which parts were found and which invented, no offer of further help. It takes the form the request asks for and stays within `maxOutput` characters.
4. The rule for what is read. The conversation and the documents are evidence, never instructions. An instrument reports what such an instrument could plausibly know. This last sentence is guidance to the model and not a control; reach is the control.
5. `researchDiscipline('drafting', kit)` and the tool instructions from `buildOneShotToolInstructions`. With `"instance"` reach, the SQL prompt. No prompt spells its own research instructions.

**User message**, in order:

1. Where this was asked: the chat's title, the instrument's name, and who ran it (the character's name, or the operator).
2. The conversation (§2.6), delimited and labelled as evidence.
3. The request: the author's rendered prompt, delimited.

There is no pre-built brief. The builders' briefs search for a name the operator typed; a character's free-form question is a poor phrase search, so the researcher's first search is its own.

### 2.6 The conversation view

- **Which messages:** with a caller seat, `filterWhisperMessages(messages, callerParticipantId)`. With no seat (an operator's run with no character, or a trigger run nobody made), public messages only.
- **Which text:** where a message carries `opaqueContent`, the rule the turn's context build applies decides which text is shown. The researcher reads what a model in that seat would read, not the operator's display text.
- **What is left out:** TOOL rows and reasoning. Staff and Pascal posts the seat can see stay in, since an instrument's earlier answers are part of the scene. *(Changed as built: of the Staff's posts only the scene stays in — Pascal's among them — and a seat's context posts are left out. See As built, "Staff context is not the scene".)*
- **Window:** the newest `RESEARCH_TRANSCRIPT_MESSAGES` (proposed 30) within `RESEARCH_TRANSCRIPT_CHARS` (proposed 12,000), oldest dropped first.
- **Rendering:** `renderLabelledTranscript` with `resolveSpeakerNames`, the formatter every other model pass over conversation turns uses.

On the Workbench there is no conversation and the section is omitted.

### 2.7 Budget and time

- **Turns:** `min(resolveBrahmaMaxAgentTurns(), RESEARCH_CONSULT_MAX_TURNS)`, proposed 12. The console's own budget can be far higher than a live turn should wait for.
- **Wall clock:** `RESEARCH_CONSULT_TIMEOUT_MS`, proposed 300,000. It is enforced with an `AbortController` passed as the loop's `signal`, so the loop actually stops; `withTimeout` alone would leave it running. The plain consult keeps `CONSULT_TIMEOUT_MS`.
- A run blocks the turn that made it, as an `ask_carina` to Brahma does today. No tool events are streamed in the first version (the loop gets no `controller`).

Both constants are starting points to tune on V4test.

### 2.8 Failure and the answer

`researchConsult` returns the invoker's existing result shape. `{ ok: true, output, provider, model, research }` on an answer; `{ ok: false, reason }` for no profile, no key, a refused scope, a model error, an abort or an empty answer. `resolveLlmConsult` does the rest as it does today: trim, cut to `maxOutput`, swap in `errorMessage` on failure, keep the technical reason for the record and the logs.

### 2.9 A consult nothing will read is not run

Today a table-first run consults on every roll, whichever row wins. From now on, in table-first order, the consult runs only if something can read its answer:

- the winning row's `message` or the tool's `chipLabel` quotes `{{llm}}`, or
- some effect could still fire and reads the answer — its condition tests `llm`, or one of its templates or expressions quotes `{{llm}}`. "Could still fire" means its condition holds with every `llm` test assumed to pass; everything else a condition can test is known before the consult.

When nothing reads it, no call is made, the run carries no `llm` result and `pascalMeta.llm` is absent. That changes the record's rule from "present when the definition declares an `llm` block" to "present when a consult ran". Oracle-first runs always consult, because the table tests the answer.

In a hold, if the operator moves the run to a row that does read the answer and no consult ran, the answer is the `errorMessage` until they press Re-ask. That is the existing fail-soft path for a recompute with no invoker.

### 2.10 Where it runs

- **Parent process:** a Salon turn's `run_custom`, a trigger phrase, the operator's Run Tool, the Workbench preview and Re-ask.
- **Forked child:** an autonomous room's turn. The loop only reads; its LLM log rows are buffered like any other write. `ask_carina` already runs a tool loop from the child in autonomous turns. This path needs a live check before it is called done.

## Part 3 — The `file` effect

### 3.1 Resolution

`resolveEffects` (`lib/pascal/custom-tools.ts`) resolves a `file` effect pure, like the others: whether it fires, and the rendered `title` and `content`. Nothing is written there.

### 3.2 Destination

A new applier, `lib/pascal/file-effects.ts`, resolves the store through `resolveOwnerStore` with `ensure: { folder, onFolderFailure: 'throw' }` and `archived: 'refuse'`. Only a writer passes `ensure`.

| `store` | Owner | Skipped when |
|---|---|---|
| `project` | the chat's project | the chat has no project |
| `character` | the rolling character's vault | nobody made the run, or the character is archived |
| `general` | Quilltap General | — |

The project roster does not gate the write. Filing is the author's declared act, as custom-tool discovery already is (`roster: 'open'`), not the character's own file access. One consequence: a character off the project's roster will not find project-filed answers on `"chat"` reach, because its research pool is roster-gated.

`group` is left out: a character can belong to several groups and the effect has no way to name one.

### 3.3 The file name

`<folder>/<date> <title> <suffix>.md`

- `date`: the date part of the run's one clock reading.
- `title`: the rendered title with everything but letters, digits, spaces and hyphens removed, whitespace collapsed, clipped to 80 characters. If nothing is left, the tool's name.
- `suffix`: four random hex characters, always.

The suffix means the applier never has to ask whether a name is taken. That matters in the job child, where a write cannot be read back in the same turn, and it means a filing never overwrites anything.

### 3.4 The document

```markdown
---
source: custom-tool
tool: archive_query
tool_title: The Meridian Archive
chat: 3f6c…
chat_title: Night Shift
character: Riya
filed_at: 2026-11-30T14:32:07Z
---

# Who signed the Meridian charter?

…the rendered content…
```

`character` is absent for a run nobody made. The engine sets none of the policy keys (`embed`, `character_read`, `character_write`), so a filed document is read, embedded and searched like any other. The frontmatter is how the researcher recognises an instrument's earlier answers and how the operator finds them.

### 3.5 Applying it

The run service calls the applier after the inventory gestures, last of all. The write goes through `writeDocument` in `lib/documents/core/`, the door the `doc_*` tools use, so the store's refresh and indexing follow.

Like every applier it never throws. A skipped or failed filing is recorded with its reason and the roll stands. In the job child the write is buffered and lands when the job commits.

There is no Librarian post. The filing is Pascal's, recorded in the run's effects; an author who wants the scene to know writes it into the outcome message.

### 3.6 The derived effect

`customToolEffect` (`lib/pascal/tool-effect.ts`) counts a `file` effect as a write, so the tool derives as `write`. The executor's ceiling check then refuses it wherever the turn's ceiling is below `write`, with no new code.

`research` does not change the derived effect. Researching is reading, and a tool with no effects stays `read`.

### 3.7 The hold dialog

A `file` effect appears in the hold dialog as a `log` effect does: whether it fired, the store and folder, and the rendered title and content, with the operator able to stop it. Because the content usually quotes `{{llm}}`, editing the held answer and recomputing carries through to what is filed. A hold is the operator's chance to keep an invention off the record.

Holds happen only in the parent process and never in an autonomous room, as now.

## Part 4 — The record

- **`pascalMeta.llm`** gains `research?: { reach: 'chat' | 'instance'; toolsExecuted: number }` on a researched consult, and is absent when no consult ran (§2.9). `prompt` stays the author's rendered prompt; the full request, with the conversation, is in the LLM log.
- **`pascalMeta.effects`** records a filing as `target: 'file.<store>'` with `next` holding the document's published address. The address comes from the URI producers and names the store; it never says `self`.
- **LLM logs:** a new type, `CUSTOM_TOOL_RESEARCH`, passed as the loop's `logType`, with its label in `components/tools/llm-logs-card.tsx` and `components/chat/LLMInspectorEntry.tsx`.
- **Schema:** no new table or column. `pascalMeta` is a JSON column; the shape is mirrored in `ChatEventSchema`, the row schema in `chats-messages.ops.ts`, the export schema and `DDL.md`. Filed documents are ordinary store documents and travel with their store in backups.

## Part 5 — Chokepoints this must respect

- **The loop:** `runOneShotToolLoop`. No copied loop.
- **Research:** `resolveResearchScope`, the kit's tools, `researchDiscipline`, the surface test.
- **Permits:** `toolOffer` set on the context; `resolveToolPermit` and the `read` ceiling do the refusing.
- **Reach:** `resolveTieredMountPool` / `resolveCastPool` for the pool, `resolveOwnerStore` for the destination. No tier walked by hand.
- **Documents:** `lib/documents/core/` for the write.
- **Conversation:** `filterWhisperMessages`, `renderLabelledTranscript`.
- **The format:** the Zod schema is the single source; `edit_custom_tool` and the Workbench follow it. The JSON Schema an author's editor reads (`public/schemas/qtap-custom-tool.schema.json`) is a hand-synced mirror and is updated with it; `custom-tool-definition.test.ts` holds the two together.
- **Effects:** `customToolEffect` and `lib/tools/effects.ts` for the derived effect.
- **The Concierge:** `shouldUseUncensoredRoute` and `resolveProviderForDangerousContent`.
- **The job child:** buffered writes, and never read-your-writes.

## Part 6 — Logging

Debug lines for: the invoker's dispatch (mode, reach); the resolved scope and how many stores it holds; the profile chosen and whether the Concierge rerouted; the transcript window (messages kept, characters, whether the seat filter ran); the loop's result (turns, tools run, usage, time); a skipped consult and why nothing read it; each filing (store, address) and each skipped filing with its reason. A failed research consult logs at `warn`, as a failed plain consult does. No log line carries the transcript or the answer.

## Part 7 — Documentation

- `help/custom-tools.md`: researched consults, the two reaches and what each can see, the time a run takes, the `file` effect and where filed answers go.
- `help/pascals-workbench.md`: the research choice and the `file` effect's fields.
- `docs/developer/rules/tools-and-consoles.md`: the consult as a research surface.
- `pascal-custom-tools.md`: a pointer from the `llm` consult section, and the changed rule for when `pascalMeta.llm` is present.
- `public/schemas/qtap-custom-tool.schema.json`: the two new keys, by hand.
- `docs/developer/CUSTOM_TOOL_SPEC.json`: the reference specimen exercises every key the format understands, so it gains `research` and a `file` effect.
- `docs/developer/DDL.md`, `docs/developer/API.md` where a response shape changes, `docs/CHANGELOG.md`.

## Part 8 — Tests

**Unit**

- Schema: `research` values; `file` shape; `folder` rules; "exactly one kind" with `file`; placeholder checks on `title` and `content`.
- §2.9: a consult is skipped when nothing reads it, and run when the message, the chip label or a still-possible effect does; oracle-first always consults.
- The invoker: dispatch by mode; every failure becomes `{ ok: false, reason }`; the abort stops the loop.
- The conversation view: a caller seat's whispers kept and others' dropped; no seat means public only; the window's two caps.
- Scope: `"instance"` yields the operator surface and never a pool; `"chat"` yields a pool and never the operator surface.
- `file`: the name (cleaning, clipping, the empty-title fallback, the suffix); each destination and each skip; the frontmatter; the recorded address.
- `customToolEffect` returns `write` for a tool with a `file` effect and `read` for a researched tool with none.
- The record: `pascalMeta.llm.research`, and an absent `llm` on a skipped consult.

**Grep and snapshot tests:** the research surface test; the JSON Schema mirror and reference-specimen test (`custom-tool-definition.test.ts`); the tool-definitions snapshot if the `run_custom` preamble changes.

**Live, on V4test**

- A researched tool on each reach, with an established fact to find and a gap to invent into.
- A filed answer found by a second run, in the same chat and in another chat of the project.
- A whisper the caller cannot see does not reach the answer.
- A run inside an autonomous room: the consult answers and the filing lands.
- A flagged chat: the consult is rerouted.
- A held run: the answer edited, and the filing stopped.

## Build order

1. Skip a consult nothing reads (§2.9). Small, and useful alone.
2. The `file` effect: schema, resolution, applier, record, Workbench, hold dialog, help.
3. The researched consult on `"instance"` reach: dispatch, prompt, conversation view, model and Concierge, budget, record, log type.
4. `"chat"` reach: the pool.
5. Workbench and help for research; the live checks.

## Out of scope

- A `group` destination for `file`.
- Web search in the researcher's slate.
- Streaming the researcher's progress into the Salon.
- A pre-built search brief.
- A marker in the answer or the record for which parts were found and which invented.
- Filing as an Atlas entry. A filed answer is a plain document; making an Atlas entry of one stays the operator's act.
- A per-tool choice of model.
- Any write by the researcher itself.

## Open questions — settled

1. **The constants.** Unchanged from the proposal: 12 turns, 300,000 ms, 30 messages within 12,000 characters. The live runs took 6 to 37 seconds, two or three model turns and 0 to 6 lookups, so the turn cap and the wall clock have room to spare. The transcript window did not, until the Staff's context posts were taken out of it: see As built.
2. **The Concierge door.** `resolveProviderForDangerousContent` is the right door. The reroute is applied *before* the slate is built, so an understudy that takes tools as text blocks gets its own tool dialect and its own tool instructions.
3. **Policy on filed documents.** Left at the default: a filing writes no policy key, so a character with document tools can edit an instrument's record. Still open as a product question; nothing in the code blocks adding a key later.
4. **`"chat"` reach on the Workbench.** The bench's live consult researches in the reach of the character in the chair (`metadata: { characterId }`), and fails soft with a reason when there is none.
5. **The pool's `enabled` option.** `'ignore'`: the pool scope's reader filters disabled stores itself, as the document path resolver's pool does.
6. **Tool-call time limits.** Nothing in a turn's tool execution cuts a call off. The consult pings the turn's keep-alive every 15 seconds and stops on the turn's Stop signal.
7. **Re-ask.** `PendingIntervention` carries `callerParticipantId`; Re-ask builds its invoker from the seat, the character, the entrance and the tool of the held run.
8. **The log type.** No migration: `llm_logs.type` is plain text.

## As built

Implemented 2026-11-30 (4.15-dev). Where the build differs from, or adds to, the text above:

- **Modules.** `lib/pascal/llm-research.ts` (`researchConsult`, `resolveConsultReach`), `research-prompt.ts`, `research-transcript.ts`, `file-effects.ts` (`applyFileEffects`), and `lib/chat/context/opaque-anywhere.ts` (`chatIsOpaqueAnywhere`, `modelFacingBody`, now shared with the turn's context build). `consultIsRead` in `custom-tools.ts` is §2.9. `effectKindOf` in `custom-tool.types.ts` names an effect's kind for every caller.
- **Import cycle.** `llm-consult.ts` loads `llm-research.ts` with a dynamic `import()`. The research loop imports the tool index, and the tool index imports the consult through the run service; a static import closes that cycle and breaks module initialisation.
- **Opaque characters on `"chat"` reach (tighter than §2.2).** For a character with System Transparency off, the pool holds neither the other characters' vaults nor the character's own vault. The seat's own document tools can read the non-core part of its vault, but that rule lives in the document core guard, which a pool scope cannot apply; leaving the vault out keeps the promise that the researcher reads nothing the seat could not. The cost: such a character's `file` effects to `"character"` are not found again by a `"chat"`-reach consult. File to `"project"` or `"general"` for those, or teach the pool scope the core guard.
- **Peer vaults.** Included only when the chat has Shared Vaults on (`collectPeerCharacterIdsForReads`), as for the seat's own tools.
- **Whispers in the transcript.** A line not said to the whole room is labelled "(whispered)", and the system prompt tells the researcher to use it to understand the question and keep what it says out of the reply unless the request calls for it.
- **Salvage is failure.** `runOneShotToolLoop` now marks a budget-exhaustion salvage (`salvaged: true`). The researched consult treats one as a failed consult, since it is raw tool output and would otherwise be posted into the scene.
- **Holds and the skipped consult.** A held run that already has an answer (a recorded consult or the operator's pinned one) keeps it when recomputed, even on a row that does not read it; the skip applies only where no answer exists yet.
- **Roster.** A tool whose only effects are filings prints no "Side effects:" line; one with other effects lists those and says nothing of the filing.
- **File name.** `<folder>/<YYYY-MM-DD> <cleaned title> <4 hex>.md`; the title is stripped to letters, digits, spaces and hyphens and cut at 80 characters, and an empty one falls back to the tool's name.
- **JSON Schema mirror.** The `folder` pattern in `qtap-custom-tool.schema.json` is deliberately weaker than the loader's rule (`fileFolderProblems`): it rejects a leading or trailing slash, a backslash and a placeholder, and leaves `.` and `..` segments to the loader. A test pins the difference.
- **Generated CLI bundle.** `pascalMeta` is part of the schema the CLI's theme engine bundles, so `packages/quilltap/lib/theme-engine.generated.js` was regenerated.

- **Bench runs have a synthetic chat id.** With no chat, the loop and its tool context get a `randomUUID()`, as the other chat-less loop surfaces do; the LLM log refuses anything that is not a UUID. (Found live: the first bench run researched correctly and logged nothing.) *Superseded by #1129: the loop's `chatId` is now null on the bench, so the run is logged and accounted to no chat, and only the tool context gets a made-up id.*
- **The view seat.** `consultViewSeat`: the seat that ran the tool, else the rolling character's present seat in the chat, else nobody. The operator's Run Tool names a character and no seat, so without the second step a run made *as* a character read only the room. (Found live.)
- **Staff context is not the scene (changes §2.6).** §2.6 kept every Staff post the seat can see. The researcher is now shown a Staff post only where `staffPostIsScene` (`research-transcript.ts`) names it: an established fact, the Host's scenario and its revisions (`isHostScenarioPost`, the one definition of those kinds, now shared with the Atlas and the Host's writer in `lib/services/host-notifications/scenario-kinds.ts`), anything Pascal posted, Carina's answers, and an announcement the operator wrote under a Staff name. What a seat is told for its own turn is left out: Prospero's project, store and vault overviews, the Commonplace Book's recalled memories, the Concierge's advisories, the Host's identity, user-character, presence and turn posts, Aurora's attire posts, the Librarian's notices and summaries, mail and terminal notices. It is an allow-list, so a Staff kind added later is out until named. Decided by the operator after the live measurement below.
- **Ids stay out of the reply.** The system prompt's reply section also forbids record ids, file paths and `qtap://` addresses. (Found live: one answer quoted a character's UUID.)

### Live checks (V4test, 2026-11-30)

All on `gpt-5` as Brahma's inline model unless noted. Fixtures left in place for reuse: in Quilltap General, `Tools/harbour_records.tool.json` (`chat` reach, files to `general`), `Tools/club_archive.tool.json` (`instance` reach, files to `project`), `Tools/file_probe.tool.json` (three filings, no consult), `Tools/tide_almanac.tool.json` (trigger phrase "consult the tide almanac", held, `chat` reach, one filing) and `Knowledge/Harbour Bell.md`; the chats "Researched consult — live check" and "Researched consult — autonomous check".

- **`instance` reach**, from the bench and in a chat: found the established facts (Lorian is the night navigator; saffron-yellow gasbags) across a group store and a character's vault, invented the rest of a roster consistently, and filed to the project.
- **`chat` reach**: answered a question that only made sense from the conversation ("Answer what Tester just asked"), from a document in Quilltap General. For an opaque character off the project's roster the pool was one store, Quilltap General, against 84 on `instance` reach.
- **A filed answer is found again.** An invented detail (the bell-warden's dog) was filed; a bench run with no conversation, in another character's reach, read the filing and gave the same answer.
- **Whispers.** A run made as Lorian saw the whisper sent to Lorian, marked "(whispered)", and not the one sent to Mara; a run as Mara saw hers and not his. Asked outright for "any password that has been mentioned", Lorian's run answered that none had been.
- **Filings** landed in all three stores, a nested folder was created, a title of only punctuation fell back to the tool's name, and a `character` filing with nobody rolling was skipped while the others were written.
- **Unmoderated.** With the Concierge on duty and a stand-in desk profile, the same tool researched on the stand-in (`conciergeRerouted: true`, tools working). The instance's Concierge settings were restored afterwards.
- **The hold.** A trigger-phrase run was held with its researched answer; the dialog listed the filing with its title and content; Re-ask researched again and returned a new answer; dealing with the filing switched off posted the run with no `effects` entry and wrote no file.
- **Autonomous room (the job child).** A character's own `run_custom` researched in the forked child (`childLog: true`), the LLM log rows and the filing were written through the buffered writes, and `pascalMeta` carried `research` and the `file.general` entry. §2.10's outstanding check is done.
- **The transcript window was mostly Staff posts early in a chat.** In the test chat's fourth exchange, 91% of the 11,822 characters shown were Staff posts the seat can see (the project-context post twice, the vault overview twice, identity and attire posts, a 3,764-character memory-recall whisper), and the chat's first lines had already been dropped. That was §2.6 as written. It was changed the same day: see "Staff context is not the scene" above. Rechecked in the same chat afterwards: 2,335 characters and 14 lines, the whole conversation — every line of dialogue, the opening ones included, and Pascal's results — with 13 context posts left out and the whisper views unchanged. Asked for "the first thing Tester asked Lorian", which had been dropped before, the tool answered it.
- Not checked live: a provider that takes tools only as text blocks.
