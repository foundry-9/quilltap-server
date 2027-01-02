# Refactor 5.1: How a reply ended, and one tool loop (S12)

**Status:** In progress. Proposed 2026-12-28, written against `HEAD` abc30168f (5.1.0-dev.0). The phases that have landed are logged in §9 and are not listed here. Part of the 5.1 backend refactor: the index is [refactor-5-1.md](refactor-5-1.md) and the order of the work is in [refactor-5-1-runbook.md](refactor-5-1-runbook.md). Every model answer says how it ended, and its text cannot be used as a whole answer until that has been judged. Model JSON is read against a schema. The five tool loops become one. Every tool call is parsed and refused in one place, and a tool can say "done, but a later step failed". An autonomous room's limits are counted from usage accounting instead of the optional LLM log.

Line numbers drift, so this spec names files and symbols. Find each site by name before editing. Counts were taken on 2026-12-28 with `ggrep` over `lib` and `server`, leaving out `__tests__`; the pattern is given beside each.

## 1. The problem

**A reply's ending is not part of the answer.** A provider call can end whole, cut off at the output limit, refused, failed, or with its connection closed partway. The plugin contract states none of these.

- `StreamChunk` (`packages/plugin-sdk/src/contract/providers/text.ts`) has `done: boolean` and an untyped `rawResponse`. It has no finish reason.
- `LLMResponse.finishReason` is a string in the provider's own words.
- The host works the ending out again from `rawResponse` in `extractFinishReason` (`lib/llm/extract-finish-reason.ts`). Each caller then asks its own choice of three questions: `isTruncatedFinishReason`, `endedWithoutFinishReason`, `isModerationFinishReason`.
- A caller that forgets to ask holds a string that looks whole. Nothing in the types objects.

There are 11 loops of the form `for await (… of streamMessage(`, in 9 files (`ggrep 'for await .*streamMessage\('`). Each copies the fields it wants off the chunks by hand. No Salon path asks whether a reply with text was cut off at the output limit.

A stream that is closed early has four different signs, depending on the plugin: a `null` finish reason, a placeholder final chunk (OpenAI, Grok), a `null` `stop_reason` (Anthropic), and no final chunk at all (Ollama). `cutOffEvidence` (`lib/llm/logged-send.ts`) knows most of them, and `endedWithoutFinishReason` knows two providers.

**Background tasks hand their parser a bare string.** `executeCheapLLMTask` (`lib/memory/cheap-llm-tasks/core-execution.ts`) has 28 call sites. `parseResponse` is given `content` alone. The finish reason is read only when the body is empty, and `ended` from `collectLLMStream` is dropped. A running summary cut off at the limit is stored as whole and replaces the earlier one.

**Model JSON is cast, not checked.** `parseLLMJson<T>` is a type cast. It has 36 call lines in 21 files outside its own module (`ggrep 'parseLLMJson\w*(<…>)?\('`). It also closes the brackets of a half answer (stage `closed`) without telling the caller: `{"maxContext": 200` cut out of `200000` reads as 200. Of the callers that read a model's answer, only the gatekeeper looks at the stage.

**There are five tool loops, each with part of the rules.** `processToolCalls` is called on 7 lines in 5 files.

| Rule | Salon native | Salon text | Core (consoles, one-shot) | Help chat | Carina |
|---|---|---|---|---|---|
| Calls of a cut-off reply are not run | yes | **no** | native yes, text **no** | native yes, text **no** | yes |
| Stop read between rounds | yes | yes | only if a caller passes `signal` | yes | **no** |
| Stop read between the calls of one batch | **no** | **no** | **no** | **no** | **no** |
| A profile set to text tools is honoured | n/a | yes | yes | yes | **no** |
| Calls beside `submit_final_response` run | yes | n/a | yes | **no** | n/a |
| A final answer that is an object is handled | **no** | n/a | yes | **no** | n/a |
| At the turn limit, "still asking for tools" is told from "answered" | yes (#928) | log line | **no** | **no** | only when the prose is empty |

Each bold cell is a rule that a sibling has. The files are `native-tool-loop.service.ts` and `text-tool-loop.service.ts` under `lib/services/chat-message/`, `lib/services/agent-loop/tool-loop-core.ts`, `lib/services/help-chat/orchestrator.service.ts` and `lib/services/carina/carina.service.ts`.

**A tool has no contract.** `lib/chat/tool-executor.ts` is 1,419 lines with 27 `if (toolCall.name === …)` branches beside five handler tables. The facts about a tool are kept in separate lists: `BUILT_IN_TOOLS`, `BUILT_IN_TOOL_EFFECTS` (91 entries), `PARALLEL_SAFE_BUILT_IN_TOOLS`, the public and vault-read sets of `tool-result-audience.ts`, `DELEGATED_DISPLAY_TOOLS`. `executeDocEditTool` runs a call that its own schema refused: `tool.validate(input) ?? input`. That covers 26 tools. A handler can answer only success or failure, so an effect that landed before a later step failed is reported as a failure, and the model does it again.

**Limits are counted from an optional log.** `handleAutonomousRoomTurn` reads tokens, spend and the daily total from `llm_logs` (`getTotalTokenUsageForRun`, `getUsageByModelForRun`, `getAutonomousTokenUsageSince`). With LLM logging off, `writeLogRow` returns before the insert, the sums are 0, and those three limits never apply. A log that cannot be read has the same result. The turn and wall-clock limits still work.

**No model call can be cancelled.** `AbortSignal` appears nowhere in `packages/plugin-sdk/src/contract/providers/`. Stop, a stall and every deadline mean "stop waiting".

**Issues this explains.** Each fixed one cell or one provider: #453, #548, #654, #916, #928, #949, #977, #1065, #1066, #1082, #1083, #1084, #1091, #1107, #1112. #942 and #1072 are effects that landed and were reported as failures. All are closed; the items in §4 are the cells that were left.

## 2. Goal

- Every model answer carries a `ReplyEnding`, worked out once in the host. The text of an answer is named `text` only when the answer is complete, and `partial` otherwise, so a caller that does not judge the ending does not compile.
- A background task whose answer was cut off, closed early, refused or empty has failed, unless the task declares a partial answer usable (D8).
- A character's reply that was cut off is kept, and the Salon, the consoles, the help chat and Carina say so (D8).
- Model JSON goes through `parseModelJson(schema, answer)`. Half an answer is refused.
- One tool-loop core serves the Salon, the consoles, one-shot runs, the help chat and Carina. Stop is read inside it.
- One `defineTool` contract. The executor parses every call once, for every family, and never runs a call it could not parse.
- One door makes a connection profile ready to call.
- A classification that failed is `unknown`. It is never stored or cached as safe.
- A model call and a plugin tool can be cancelled.
- An autonomous room's token, spend and daily limits hold whatever the LLM log does.

## 3. Non-goals

- Where autonomous-room turns run, job retries, and which writes travel when a job fails: S4 (S4.P7, S4.P14, S4.P17). This spec works in both processes until S4.P17 lands.
- Repository reads that throw: S1. State, fact-sheet and outfit writes made from an old read: S2. The save of an Auto-Configure result onto the live row, and the edit made while it runs: S2.P6. This spec says which fields that save may write.
- The transaction the usage counter joins: S3. No transaction code is written here.
- Route shapes, and one conversation route family for help and the consoles: S5.P20. This spec moves the help chat's loop, not its routes.
- Filing a reply, the turn's close, and the Staff post door, including who may hear a private row: S7.
- Storing what can be stored of a batch of pictures: S5.P5 owns `storeEachPicture`. This spec only turns its result into a tool outcome.
- What a document tool does once its call is accepted, the Markdown editing bugs, and tool names in a document tool's error text: S10. This spec gives handlers the turn's offer on their context; S10.P9 writes the advice from it.
- Clearing a profile's `apiKeyId` when a key is deleted: S11.P13 (the answer) and S11.P16 (the delete). This spec makes a missing key, and a key that is switched off, an error at the call.
- Limits on other waits, such as web search and the npm search: S13.P10.
- A per-tool declaration of which process a tool may run in. With D5 no model-driven tool runs in the job child, so the declaration would have one value.
- Storing the cut-off notice on the message. It is a live notice, as today's "may be missing its ending" notice is (§8).
- Model calls for embeddings, images and moderation providers. They have their own time limits and no reply to end.
- Splitting `lib/services` so that domains stop importing it. Moves in this spec remove baseline entries where they can and add none.

## 4. Known state

**Read in the code on 2026-12-28.** Every file and symbol this section names exists. The mechanisms below were traced from a real entry point. Pure functions were run for some of them: Zod refuses `{}` for `doc_write_file` and refuses a `null` for an optional field, and `jsonrepair` turns a cut-off tool call into a whole one.

**Settled by reading, and narrower than it may sound:**

- A summary cut off at the limit is rebuilt from turn 1 every 50 turns, so the loss is bounded; the rebuild has the same hole.
- A cut-off correction in answer confirmation keeps the original in `confirmationOriginalContent`.
- An OpenRouter error with no text before it does reach the empty-reply recovery; only an error after some text is filed as finished.
- A catalog's figures outrank Auto-Configure's estimate, so context and output limits are wrong only when no catalog states them.
- A Text-block profile whose model does take native tools works in Carina today; the setting is ignored. It fails when the server refuses native tools.
- Whether Anthropic refuses an empty message that is not the last was read from comments and the rules file, not tested with a live call. That most providers drop a tool row with no call id is certain from the plugins.

### Items

Severity is after the second reading. "Traced" means read end to end, not run in the app. A traced item gets a failing test before its fix; if the test passes on `HEAD` the item is struck here.

| Id | Sev. | Title | Site | State | Phase |
|---|---|---|---|---|---|
| L218 (#1185) | high | A document tool call with invalid arguments runs anyway | `lib/tools/handlers/doc-edit-handler.ts` `executeDocEditTool` | traced; the pure functions were run | P1 |
| L219 (#1305) | high | Memory extraction treats a cut-off or unreadable answer as a finished pass | `lib/memory/extraction/parse.ts` `parseJsonItems`; `run.ts` `wasLost` | traced | P37 |
| L220 (#1223) | high | OpenRouter: an error sent partway through a reply is ignored | `plugins/dist/qtap-plugin-openrouter/provider.ts` `streamViaChatCompletions`, `sendViaChatCompletions` | traced | P5 |
| L221 (#1212) | high | A room's token, spend and daily limits never apply while the LLM log is off or unreadable | `lib/background-jobs/handlers/autonomous-room-turn.ts` | traced | P36 |
| L222 (#1216) | high | A help chat fails on Anthropic after a silent tool call, and most providers lose earlier tool results | `lib/services/help-chat/orchestrator.service.ts`, history built from `getMessages` | traced; the provider's refusal not tested | P4 |
| L223 (#1200) | high | A Simple JSON tool call cut off at the output limit is repaired and run | `lib/services/chat-message/text-tool-loop.service.ts` `runTextToolPass` | traced; `jsonrepair` was run | P2 |
| L224 (#1444) | medium | A plugin tool that never answers holds the turn with no limit | `lib/plugins/tool-registry.ts` `executeTool` | traced | P9 |
| L225 | medium | A reply cut off at the output limit is filed with no notice | `lib/services/chat-message/message-finalizer.service.ts` | traced | P15 |
| L226 | medium | Ollama, Google, Anthropic, OpenAI and Grok replies closed partway get no notice | `lib/llm/extract-finish-reason.ts` `endedWithoutFinishReason` | traced | P14 (plugin half in P5) |
| L227 | medium | Answer confirmation can replace a whole reply with a cut-off correction | `lib/services/chat-message/answer-confirmation.service.ts` `parseReaffirmationVerdict` | traced | P17 |
| L228 | medium | A history sweep moves past a stretch whose draft was cut off or misshapen | `lib/history/draft.ts` `parseHistoryDraft`; `sweep.ts` | traced | P19 |
| L229 (#1201) | medium | Anthropic: a stream closed partway runs a half-written tool call with empty arguments | `lib/llm/incomplete-tool-calls.ts` `findIncompleteToolCalls` | traced | P2 |
| L230 (#1637) | medium | Auto-Configure clears a saved profile's Uncensored mark when no model could judge it | `lib/services/auto-configure.service.ts` `profileUpdateFromAutoConfigure` | traced | P10 |
| L231 (#1628) | medium | Summon From Lore and the AI Wizard cut long sources, and Summon skips unreadable files, without saying so | `lib/services/file-content-extractor.ts` `truncated`; `ai-import.service.ts` `buildSourceContext` | traced | P11 |
| L232 | medium | Auto-Configure saves invented settings from an empty, cut-off or misshapen answer | `lib/services/auto-configure.service.ts` `validateResult`, `analyzeWithProfile` | traced | P21 |
| L233 (#1552) | medium | A failed danger classification is stored as the chat having been judged safe | `lib/background-jobs/handlers/chat-danger-classification.ts` | traced | P7 |
| L234 | medium | A generated standalone prompt cut off at the output limit is returned as finished | `lib/services/external-prompt-generator.service.ts` | traced | P21 |
| L235 | medium | Summon From Lore cannot assemble a character when the model wraps its system prompts in an object | `lib/services/ai-import.service.ts`, step `system_prompts` | traced | P22 |
| L236 | medium | The Character Optimizer loses the whole run when its analysis has no pattern list | `lib/services/character-optimizer.service.ts` `analysis.behavioralPatterns` | traced | P22 |
| L237 (#1613) | medium | Stop does not halt the remaining tool calls of a batch | `lib/services/chat-message/tool-execution.service.ts` `processToolCalls` | traced | P3 |
| L238 | medium | A researched consult cut at the output limit is accepted as finished | `lib/services/agent-loop/one-shot-loop.ts`; `lib/pascal/llm-research.ts` | traced | P25 |
| L239 (#1614) | medium | Stopping an inline Brahma query posts its raw tool results in the chat | `lib/services/brahma-console/one-shot.service.ts` `runBrahmaQuery` | traced | P3 |
| L240 | medium | Carina sends native tool definitions to profiles that cannot use them | `lib/services/carina/carina.service.ts`, `built.tools` | traced | P27 |
| L241 | medium | At the turn limit, the prose beside an unrun tool call is returned as the answer | `lib/services/agent-loop/tool-loop-core.ts` `runToolLoopCore` | traced | P25 |
| L242 (#1217) | medium | The help chat drops tool calls sent beside its final answer | `lib/services/help-chat/orchestrator.service.ts` | traced | P4 |
| L243 | medium | Recovery from a too-long request files an empty reply and reports success | `lib/services/chat-message/recovery.service.ts` `attemptRequestLimitRecovery` | traced | P6 (#1514) |
| L244 | medium | A running summary or history compression cut off at the output limit is stored as whole | `lib/memory/cheap-llm-tasks/core-execution.ts` `runCheapLLMTask` | traced | P17 |
| L245 | low | Answer confirmation gives up, but its model calls go on and are billed | `lib/services/chat-message/answer-confirmation.service.ts` `runAnswerConfirmation` | traced | P24 |
| L246 (#1648) | low | Six services call the provider with no key when a profile's key has been deleted | `carina`, `ai-import`, `character-wizard`, `character-optimizer`, `external-prompt-generator`, `auto-configure` services | traced | P12 |
| L247 (#1553) | low | The danger classification cache ignores the threshold and custom instructions, and keeps failures | `lib/services/dangerous-content/gatekeeper.service.ts` `classificationCache` | traced | P7 |
| L248 (#1202) | low | A final answer sent as an object instead of text breaks the Salon and help replies | `lib/services/chat-message/native-tool-loop.service.ts` `runNativeToolLoop` | traced | P2 |
| L249 | low | A custom tool whose announcement fails is reported failed after its effects landed | `lib/tools/handlers/run-custom-handler.ts` `executeRunCustomTool` | traced | P31 |

An API key that is switched off (`isActive: false`) is still sent for any profile that names it. S5 left the ruling to this spec: the call is refused (P12). It is not in the ledger; P12 writes the failing test and files the issue.

### Further candidates, unverified

Seen by one reader and not checked by a second. Each gets a test in the phase that touches it. If the test proves it, an issue is filed and the item joins the table above.

| Candidate | Site | State | Phase that would settle it |
|---|---|---|---|
| Anthropic's `model_context_window_exceeded` is not known as a cut-off, so a call cut off that way is run | `isTruncatedFinishReason` | unverified | P2 |
| An unclosed text-block call leaves raw `[[TOOL …]]` text in the saved reply | `stripTextBlockMarkersFromResponse` | unverified | P2 |
| The picture describer keeps a description cut off at the limit | `lib/chat/file-attachment-fallback.ts` | unverified | P21 |
| A storyteller bid is read without asking how it ended | `lib/storyteller/bid-call.ts` `callForBid` | unverified | P14 |
| Creating a garment or object with `equip` reports "Failed to create" when only the equip was refused | `inventory-create-handler.ts`, `wardrobe-create-handler.ts` | unverified | P33 |
| A model's refusal of native tools is remembered only by the Salon's first call | `recordNativeToolRefusal`, called in `primary-stream.service.ts` | unverified | P25 |
| Carina's forced last call offers no tools while its messages still hold tool calls | `carina.service.ts`, `runStream(currentMessages, [], false)` | unverified | P27 |
| A console and the help chat send a model an empty history when the transcript read fails | `engine.ts`, `orchestrator.service.ts` `getMessages` | unverified | S1.P25 |
| The stuck-loop nudge can push an assistant message with no content | `runToolLoopCore` | unverified | P25 |
| Usage for system events leaves out cache reads (display only) | `CheapLLMTaskResult.usage` | unverified | P17 |
| The connection test's model call is not counted | `lib/plugins/provider-door.ts` | unverified | P21 |

## 5. Design

### 5.1 How a reply ended

`lib/llm/reply-ending.ts` (new, domain):

```ts
export type ReplyEnding =
  | { kind: 'complete'; stated: boolean }            // stated: false when this provider may leave the reason out
  | { kind: 'cut-off'; cause: 'output-limit' | 'context-window' }
  | { kind: 'closed-early'; evidence: string }       // the stream stopped before the model did
  | { kind: 'refused'; reason: string; sentence: string | null }
  | { kind: 'stopped'; by: 'operator' | 'lock' | 'caller' }

export function endingOf(input: {
  provider: string
  sawFinalChunk: boolean
  raw: unknown
  totalTokens: number | undefined
  declared?: PluginReplyEnding    // §5.6: what a plugin on SDK 1.3 states itself
}): ReplyEnding | ReplyFailure
```

- **One table says what silence means.** `PROVIDER_ENDINGS` is a total record over the bundled text providers: `always-states` for OpenRouter, llama.cpp, Anthropic, Google, Ollama, OpenAI and Grok; `may-omit` for the generic OpenAI-compatible provider, DeepSeek, NanoGPT and Z.AI. A plugin that is not in the table counts as `may-omit`. A missing reason is `closed-early` for the first group and `complete` with `stated: false` for the second. No final chunk is `closed-early` for everyone, because the contract requires one. The OpenAI and Grok placeholder chunk (no `rawResponse`, no usage) is `closed-early`.
- **A failure is thrown.** A finish reason of `error` becomes a `ReplyFailedError` carrying a plugin error code when there is one. `classifyFallbackTrigger` reads it as `network`, so the fallback chain runs as for any failed call. So no consumer has a "failed" case to forget.
- `extractFinishReason`, `extractRefusalText` and `isModerationFinishReason` stay, as the parts `endingOf` is made of. The other two questions go (§5.9).
- An unknown reason string is `complete` and is logged at debug with the provider and the string.

**Where it is applied.** `lib/llm/provider-endings.ts` (new, domain) exports `withReplyEndings(name, provider)`. `ProviderRegistry.createLLMProvider` (`lib/plugins/provider-registry.ts`) wraps every text provider with it, beside `withOutputCeiling`. It guarantees one final chunk, always, with `ending` on it, and puts `ending` on the answer of `sendMessage`. A plugin written before this change needs no edit.

**What a caller holds:**

```ts
export type ModelReply =
  | { kind: 'complete'; text: string; stated: boolean; meta: ReplyMeta }
  | { kind: 'empty'; meta: ReplyMeta }               // complete, no text and no tool call
  | { kind: 'cut-off'; cause: 'output-limit' | 'context-window'; partial: string; meta: ReplyMeta }
  | { kind: 'closed-early'; partial: string; meta: ReplyMeta }
  | { kind: 'refused'; reason: string; sentence: string | null; partial: string; meta: ReplyMeta }
  | { kind: 'stopped'; by: 'operator' | 'lock' | 'caller'; partial: string; meta: ReplyMeta }
```

`ReplyMeta` holds usage, cache usage, attachment results, the raw response, and the request-local reasoning, thought signature and thinking blocks. `reply.text` does not compile until the caller has narrowed to `complete`. Callers switch on `kind` with a `never` default.

Two readers produce it, and nothing else reads chunks:

- `collectLLMStream` (`lib/llm/collect-stream.ts`), for one-answer calls. It answers `ModelReply` instead of `CollectedAnswer`.
- `readReply(stream, handlers)` in `lib/services/chat-message/read-reply.ts` (new, orchestration), for `streamMessage`. `handlers` receives text, reasoning and usage as they arrive, for display only.

**Gate:** `__tests__/unit/lib/llm/reply-ending-chokepoint.test.ts`. It walks `lib` and `server` with comments stripped and fails on a `for await` over `streamMessage(` outside `read-reply.ts`, and on `extractFinishReason(` or a comparison with a finish-reason string outside `lib/llm`. The first has a baseline of the 11 loops in the test, which may only lose entries and is empty after P29.

### 5.2 Background tasks

`executeCheapLLMTask` keeps its place and its arguments, and changes its answer:

```ts
export type ReplyLoss =
  | 'timed-out' | 'cut-off' | 'closed-early' | 'refused' | 'empty' | 'misshapen' | 'no-route' | 'failed'

export type CheapLLMTaskResult<T> =
  | { success: true; result: T; partial?: true; usage?: TaskUsage }
  | { success: false; loss: ReplyLoss; error: string; usage?: TaskUsage }
```

- `parseResponse` is called only with a `complete` answer. A task whose partial answer is usable passes `options.partial`, and then a cut-off or closed-early answer may be parsed by the function it holds, and the result says `partial: true`.
- **Tasks that declare it** are listed in one table, `PARTIAL_ANSWER_TASKS` in `core-execution.ts`, each with its condition. Every other task refuses a partial answer.

| Task | Condition | What is kept |
|---|---|---|
| `title-chat`, `title-from-summary` | `any-text` | the text there is |
| `memory-recap-summarization` | `any-text` | the text there is |
| `memory-extraction-self`, `memory-extraction-other`, `fold-episode-extraction` | `whole-items-last-attempt` | the items of the list that were finished before the cut, and only when nothing will read the stretch again |

```ts
export type PartialAnswer<T> =
  | { accept: 'any-text'; parse: (text: string) => T }
  | { accept: 'whole-items-last-attempt'; lastAttempt: boolean; parse: (text: string) => T }
```

  "Last attempt" means that no later reading of the stretch follows: the last attempt of a turn's job, the smallest slice of a fold after halving, or a dry run. With `lastAttempt: false` the executor answers the loss and never calls `parse`. The gate (§7) checks both halves: a task passes `partial` only if the table names it, and only with the condition the table gives.
- **More room, once.** A background task cut off at the output limit is sent once more on the same route with twice the output budget, held to the profile's own ceiling. When the ceiling leaves no more room, that step is skipped. A task gets either this retry or the existing retry after silence, never both. An interactive task gets neither.
- **Then the stand-ins.** `cut-off`, `closed-early` and `empty` go on to the fallback chain. `misshapen` and `refused` do not; a refusal keeps its existing uncensored route.
- **Then the job.** `throwIfLostToTimeout` becomes `throwIfLost(result, task)`. It fails the job for a retry on `timed-out`, `cut-off`, `closed-early`, `empty` and `misshapen`. `refused`, `no-route` and `failed` are recorded and not retried, as today. `timedOut` is deleted from the result type and from its readers.

What each important task does when its answer is lost:

| Task | On a loss |
|---|---|
| Running summary fold | the earlier summary stays, the anchors do not move, and the job retries; the next fold covers both stretches |
| History compression | the earlier entry stays; a turn waiting on it sends its history uncompressed and lets the request-fitting door shorten it |
| Memory extraction, turn | the pass admits nothing and the job retries; the last attempt keeps the whole items of a cut-off list, under the declared condition, and completes, so that the turn is marked read (S12.P37, §9) |
| Memory extraction, fold | the cursor stays; a slice still cut off with more room is read again in halves, down to one turn; one turn that still does not fit is a last attempt: it keeps its whole items, is marked read and is logged |
| History sweep, scene close | the slice is halved, as for an empty answer today; at the smallest slice the chat stops there for this run and its cursor stays |
| Answer confirmation | the reply stands and is marked unverified, as for any failed check |

The halving and the last-attempt rule exist so that a stretch the model can never finish does not hold back everything after it. For memory extraction both rules land early, in P37, on today's result type; P17 and P18 move them onto `loss` and the table above.

### 5.3 Model JSON

`lib/llm/model-json.ts` (new, domain):

```ts
export function parseModelJson<S extends z.ZodType>(
  schema: S,
  answer: Extract<ModelReply, { kind: 'complete' }> | string,
  options?: {
    context?: string
    unwrap?: string           // accept { [unwrap]: value } where value was asked for
    inProse?: boolean         // dig the object out of prose first, as parseLLMJsonObject does
    wholeItems?: true         // for a list: keep the items that were finished before the cut
  },
): z.output<S>                // throws ModelAnswerError, whose loss is 'misshapen' or 'cut-off'
```

- Fences, raw control characters and `jsonrepair` for loose syntax stay. Closing brackets for a cut-off text does not: `parseLLMJsonDetailed` answers `truncated: boolean` (added by P37), true whenever the outermost value never closed, whichever stage read it. `jsonrepair` closes brackets too, so the stage alone does not tell. `parseModelJson` refuses a truncated value unless `wholeItems` is set.
- The executor turns a thrown `ModelAnswerError` into the matching `loss`.
- Schemas live beside the task that owns them. They say what is required and are lenient about the rest: a wrong optional field is dropped, a missing required one is `misshapen`.
- `lib/llm/llm-json.ts` stays as the text stages. The browser reads pasted scenarios with it (`lib/ui/character/ai-wizard.ts`), and `lib/tools/simple-json-parser.ts` reads tool calls with it.

**Gate:** `__tests__/unit/lib/llm/model-json-chokepoint.test.ts` fails on `parseLLMJson`, `parseLLMJsonObject` or `parseLLMJsonDetailed` called outside `model-json.ts`, `llm-json.ts`, `ai-wizard.ts` and `simple-json-parser.ts`. Its baseline starts at the 33 other lines and is empty after P22.

### 5.4 One door for a profile that is ready to call

`lib/llm/model-route.ts` (new, domain):

```ts
export type ModelRoute = {
  profile: ConnectionProfile
  provider: TextProvider
  apiKey: string
  params: Record<string, unknown>   // profileParams(profile)
}
export type NoModelRoute = {
  ok: false
  reason: 'profile-missing' | 'courier' | 'no-key' | 'key-missing' | 'key-off' | 'plugin-missing'
  message: string                   // one sentence per reason, for the person
}
export async function openModelRoute(
  repos: ProfileKeyRepos & ProfileRepos,
  profile: string | ConnectionProfile,
): Promise<{ ok: true; route: ModelRoute } | NoModelRoute>
```

It resolves the key through `resolveProfileApiKey` with the connection kind's rule, refuses a Courier profile, and creates the provider through `createLLMProvider`, which already waits for the plugins. The copies of the plugin start-up check in the wizard, the optimizer and Summon go.

**A key that is switched off is refused.** `key-off` is a reason of `resolveProfileApiKey` itself (`lib/profiles/resolve-api-key.ts`), so the image, avatar, item-picture and embedding paths and background tasks, which ask it already, keep the same rule. The sentence names the key: `The API key "Work account" is switched off. Switch it on under API Keys, or choose another key for this profile.` Two model calls outside `lib/services` read the key row themselves, `lib/llm/vision-request.ts` and `lib/embedding/embedding-service.ts`; they move onto the resolver. The four look-ups in `lib/llm` that ask a provider about itself (`cheap-model-resolver.ts`, `local-reachability.ts`, `local-server-window.ts`, `pricing-fetcher.ts`) treat it as no key.

Two things follow from the refusal. A route whose key is off counts as a route with no key, so the fallback chain goes on to the next one. And the way back must exist: the app has no control for this switch today, so the key's card shows that it is off, with a button that switches it on. Switching a key on releases the embedding jobs waiting for one, as saving a new value does.

**Gate:** `profile-kernel-chokepoints.test.ts` gains a case: under `lib/services`, `lib/llm` and `lib/embedding`, `findApiKeyById(` and `createLLMProvider(` may be called only by the door, `streaming.service.ts`, `chat-enrichment.service.ts` (display of the key's name), the gatekeeper (its moderation key, which it refuses when off, and its own provider until P21), `native-web-search.ts` and `vision-request.ts` (the provider only), and the four look-ups above. The allowlist states each reason.

### 5.5 One-answer calls

`sendLoggedLLMMessage` (`lib/llm/logged-send.ts`) keeps its name and its log. It takes a `ModelRoute` and answers `ModelReply`. `cutOffEvidence` is deleted, because the wrapper has already judged. The four services that call `sendMessage` by hand move onto it: the gatekeeper, Auto-Configure (two calls), the external prompt generator and `sendVisionRequest`. They gain the silence limit and the finish reason on the log row.

These calls are not background tasks. A generated standalone prompt is shown to the person who asked for it, so a cut-off one is handed over and marked as cut off (P21). Auto-Configure's answer is used by code, so a cut-off one is refused.

`.sendMessage(` then has three callers: the wrappers in `lib/llm`, the connection test in `lib/plugins/provider-door.ts`, and the interactive branch of the cheap executor. **Gate:** a case in `reply-ending-chokepoint.test.ts`, with the generated plugin templates (`lib/cli-core/plugins/templates/sources.ts`) exempt by name.

### 5.6 Cancelling a call

SDK 1.3.0 (additions only, contract 1):

- `LLMParams.signal?: AbortSignal`. A provider passes it to its request and stops reading when it fires.
- `StreamChunk.ending?` and `LLMResponse.ending?`, a `PluginReplyEnding`: `complete`, `cut-off` with its cause, `refused`, or `closed-early`. The host uses it when present and works it out otherwise.
- `ToolExecutionContext.signal?: AbortSignal` for tool plugins.
- `/runtime`: `buildSdkRequestOptions`, `buildSdkClientOptions`, `buildRequestAbortSignal` and `openWithFirstByteTimeout` accept the signal and join it to their own limit through `anySignal`, which exists in `call-budget.ts` and becomes exported.

In the host, `streamMessage` and `collectLLMStream` make one `AbortController` per call and pass its signal in the params. `withStallWatchdog` aborts it when it gives up: on a stall, on Stop, on a ceiling, or when the reader leaves early. `executeCheapLLMTask` takes `options.signal`. When it fires, the running call is cancelled and no retry or stand-in starts. The loss is then `timed-out`; a stopped turn ends the task as stopped. An outer deadline becomes `AbortSignal.timeout(…)` handed to the task, in place of `withTimeout` around it.

A plugin that ignores the signal behaves as today: Quilltap stops waiting, and the provider may bill the rest.

### 5.7 One tool loop

`runToolLoopCore` (`lib/services/agent-loop/tool-loop-core.ts`) is the loop. It gains four things.

**A protocol port** in `lib/services/agent-loop/tool-protocol.ts` (new, orchestration):

```ts
export interface ToolProtocol {
  name: 'native' | 'text-block' | 'simple-json' | 'provider-markers'
  /** What the first call and each continuation offer. */
  offer(step: 'first' | 'continuation'): { tools: unknown[]; useNativeWebSearch: boolean; stop?: string[] }
  /** The calls a reply asks for, its prose without the markers, and why the calls cannot be trusted. */
  read(reply: ModelReply): { calls: LoopToolCall[]; prose: string; cutOff: ToolCallCutOff | null }
  /** The assistant turn and its results, as this protocol shows them to the model. */
  thread(step: { calls: LoopToolCall[]; prose: string; raw: string; reply: ModelReply; results: ToolMessage[] }): ThreadedMessage[]
}
```

`cutOff` is worked out once for all four, by `toolCallCutOff(reply, halfWritten)`: any `cut-off`, `closed-early` or `refused` ending condemns the calls, and so does a half-written call in an answer whose provider may omit its reason. A finished reply's call whose arguments are not valid JSON is condemned alone (`argumentsUnreadable`). `findIncompleteToolCalls` learns Anthropic's shape (a `tool_use` block in a message with no `stop_reason`). For a text protocol, an opened marker that never closed is half-written. Simple JSON's closing tag is its stop sequence, so a missing one says nothing; there a call is half-written when its outermost object never closed and no closing tag followed (`truncated` on the parsed call).

**One verdict** in place of a string and three flags:

```ts
export type LoopVerdict =
  | { kind: 'answered'; answer: string; via: 'prose' | 'submit' }
  | { kind: 'cut-off' | 'closed-early' | 'refused'; partial: string; cause?: string }
  | { kind: 'still-asking'; partial: string; pending: string[] }   // out of turns, calls not run
  | { kind: 'empty'; lastToolResultText: string }
  | { kind: 'stopped'; by: 'operator' | 'lock' | 'caller'; partial: string }
```

It comes with the turn count, the calls run and the usage. What each caller does with it:

| | answered | cut-off, closed-early | still-asking | empty | stopped |
|---|---|---|---|---|---|
| Salon | filed | kept, notice | kept | the empty-reply path | what streamed is kept |
| Consoles | filed | kept, notice | the salvage notice, with the prose above it | the salvage notice | what streamed is kept |
| Help chat | filed | kept, notice | kept, notice | error frame, as now | what streamed is kept |
| Carina | posted | posted, notice to the asker | one last call without running tools, then as empty | Prospero reports it | nothing posted, nothing reported |
| Inline Brahma | posted | posted, notice to the asker | Prospero reports it | Prospero reports it | nothing posted, nothing reported |
| Researched custom tool | used | refused | refused | refused | refused |
| Dialog drafts (Scenario Builder, Atlas lore, wardrobe designer) | shown | shown with the existing draft warning | the existing failure | the existing failure | closed |

**Stop, read inside.** The core joins `currentTurnStopSignal()`, `currentRunStopSignal()` and the caller's own `signal`. `processToolCalls` reads the same signals before each call. A call not started because of a Stop gets a result row saying that it was not run, because providers need every call answered. A call already running is not undone.

**Policies for what truly differs**, as options: `finalAnswer: 'submit' | 'prose'`; `atLimit: 'forced-last-turn' | 'extra-pass' | 'stop'`; `openingReply` (the Salon's first reply is read before the loop starts); `acceptSubmit(info)` (the Salon's rule against re-wrapping an earlier turn, and its rule that prose is kept when no tool ran); and `onNativeToolsRefused()`, which rebuilds the prompt and the slate for text tools and records the refusal for the route.

The Salon's own needs (prose anchors, turn sequence numbers, reasoning segments, saving a partial reply on an error, the stand-in's own call shape) are hooks in `native-tool-loop.service.ts` and `text-tool-loop.service.ts`, which shrink to adapters. They keep their names, so the turn's code does not move.

**Gate:** `__tests__/unit/lib/services/agent-loop/tool-loop-chokepoint.test.ts` fails when `processToolCalls(` is called outside `tool-loop-core.ts`, or when `readRequestedToolCalls(`, `parseSimpleJsonFromResponse(` or `parseTextBlocksFromResponse(` is called outside `tool-protocol.ts` and the module that defines it. Its baseline starts at the four other loops and is empty after P30. `no-silent-loop-chokepoint.test.ts` and `tool-permit-chokepoint.test.ts` keep their lists in step.

### 5.8 One tool contract

`lib/tools/define-tool.ts` (new, orchestration). It splits a tool in two, because the browser imports tool definitions and must not pull in a handler:

```ts
export interface ToolSpec<S extends z.ZodType = z.ZodType> {
  name: string
  description: string
  input: S
  effect: ToolEffectSpec
  /** May run beside other calls of the same reply. */
  parallel: boolean
  /** Who may read the result in a room. */
  audience: 'room' | 'caller' | 'vault-read'
  /** Another message shows the outcome, so the row itself is not drawn. */
  delegatedDisplay?: true
  /** What the context must hold before the tool can run. */
  needs: readonly ('character' | 'project' | 'image-profile' | 'operator-surface')[]
}

export type ToolOutcome<R = unknown> =
  | { kind: 'ok'; result: R; text?: string }
  | { kind: 'refused'; reason: string }                               // nothing happened
  | { kind: 'failed'; reason: string; effect: 'none' | 'unknown' }
  | { kind: 'done-but'; result: R; problem: string; text?: string }   // it happened; a later step did not

export function defineTool<S extends z.ZodType>(spec: ToolSpec<S>): ToolSpec<S>
export function bindTool<S extends z.ZodType, R>(
  spec: ToolSpec<S>,
  run: (input: z.output<S>, ctx: ToolExecutionContext) => Promise<ToolOutcome<R>>,
): BoundTool
```

- A `*-tool.ts` file exports its `ToolSpec`. `lib/tools/tool-specs.ts` (new) lists every spec. It and `define-tool.ts` import no handler and only types from the server, so the browser may read them.
- `lib/tools/tool-table.ts` (new, server only) is the one table of bound tools; a test holds that it and the spec list have the same names. An entry may load its handler on first use, as `ask_carina` does today to avoid an import cycle.
- The definition sent to a provider is made from the spec. `tool-definitions-snapshot.test.ts` must pass unedited through every conversion.
- **The parse step** is `parseToolInput(spec, raw)` in `lib/tools/parse-tool-input.ts` (new). It removes a `null` given for an optional field, applies the schema, and answers either the parsed value or a `refused` outcome that names each field: `Invalid arguments for doc_update_heading: "content" is required. Nothing was run.` There is no fallback to the raw value.
- **The executor** (`executeToolCallWithContext`) asks the permit, looks the tool up, checks `needs`, parses, runs, and shapes the outcome. A plugin tool keeps its own `validateInput` and gets the time limit and the signal.
- **How an outcome reaches the model:** `refused` and `failed` as an error, as now. `failed` with `effect: 'unknown'` adds "It may still have done its work. Check before you ask for it again." `done-but` is a success whose text starts with what was done, then the problem, then "Do not run it again."
- `BUILT_IN_TOOLS`, `PARALLEL_SAFE_BUILT_IN_TOOLS`, the public and vault-read sets of `tool-result-audience.ts`, `DELEGATED_DISPLAY_TOOLS` and `BUILT_IN_TOOL_EFFECTS` are derived from the spec list. `TOOL_BUDGET_ORDER` stays a list, because it is an order; a test holds that it names only tools in the spec list.
- `ToolExecutionContext` already carries the turn's offer (`toolOffer`), so S10.P9 can write advice from it.

**Gate:** `__tests__/unit/lib/tools/define-tool-chokepoint.test.ts` fails on `toolCall.name ===` in the executor, on a `validate*Input(` call under `lib/tools/handlers`, on `as never` in a tool dispatcher, and on a tool name in more than one hand-kept set. The baseline starts at the 27 branches and is empty after P35.

### 5.9 Room limits

A new table in the main database, written only by `accountLLMCall`:

```sql
CREATE TABLE "autonomous_run_usage" (
  "chatId" TEXT NOT NULL,                -- no foreign key: a deleted room's tokens still count today
  "runId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "modelName" TEXT NOT NULL,
  "localDay" TEXT NOT NULL,              -- YYYY-MM-DD on the instance's clock
  "calls" INTEGER NOT NULL DEFAULT 0,
  "promptTokens" INTEGER NOT NULL DEFAULT 0,       -- uncached input
  "completionTokens" INTEGER NOT NULL DEFAULT 0,
  "cacheReadTokens" INTEGER NOT NULL DEFAULT 0,
  "cacheWriteTokens" INTEGER NOT NULL DEFAULT 0,
  "estimatedCostUSD" REAL DEFAULT NULL,  -- NULL: nothing has priced these calls
  "createdAt" TEXT NOT NULL,
  "updatedAt" TEXT NOT NULL,
  PRIMARY KEY ("chatId", "runId", "provider", "modelName", "localDay")
);
CREATE INDEX "idx_autonomous_run_usage_day" ON "autonomous_run_usage" ("localDay");
```

- The key begins with the chat because a run id is an opaque token that a restore beside the original does not change: two rooms can hold one run id, and each keeps its own count.
- `AutonomousRunUsageRepository` (`lib/database/repositories/autonomous-run-usage.repository.ts`, data) has `add(key, tally)`, one additive upsert in one statement; `addCost(key, usd)`; `totalsForRun({ chatId, runId }, { includeCacheReads })`; `tokensOnDay(localDay)`; and `removeBefore(localDay)`.
- `accountLLMCall` calls `add` when `getAutonomousRunId()` answers an id, whether or not the call has a chat total to update. It already runs before the logging check.
- The totals keep today's meaning: input, output and cache writes, with cache reads added only for a room that counts every token (`budgetExcludeCacheHits = 0`).
- **The handler waits for its own counting.** `runWithAutonomousRunId` keeps the promises of the calls accounted inside it. `settleRunAccounting(runId)` waits for them, at most 10 seconds, before the check at the end of the turn. In the server process (after S4.P17) the check then sees this turn's tokens. In the job child it stays one turn behind, as today, because the writes are buffered. The runbook runs P8 after S4.P17. If P8 is ever run first, `add` and `addCost` join `SPECIAL_WRITES` (S4.P7), so that a failed turn's tokens still count.
- **A count that cannot be read or written is not zero.** P36 brings this rule on today's log. A read that fails before the turn throws, so the job fails and is retried before a model is called. A read that fails after the turn, or a write that failed, pauses the run with the reason `usage_unreadable`, and the Host says that the room was paused because its use could not be counted. The turn that was just written stays. `lib/ui/salon/room-run-state.ts` has a sentence for the reason.
- The spend estimate is the sum of `estimatedCostUSD`, priced per call. A row with tokens and a NULL cost is reported in the log as unpriced, as now; a free local model has a cost of 0.
- Rows older than 35 days are removed by scheduled maintenance, except those of a run that is still current.
- P36's pause of a room while LLM logging is off goes, because the count no longer needs the log.
- `Math.max` with the old counter goes. `chats.runTokensConsumed` and `runSpendUSD` stay as the displayed copy, written after each turn from the totals.

**The migration** (`migrations/scripts/add-autonomous-run-usage-v1.ts`) creates the table and seeds one row for each chat whose run is running or paused, with `provider` and `modelName` set to `'(before 5.1)'`, `localDay` from the day the run started, `promptTokens` from `runTokensConsumed` and `estimatedCostUSD` from `runSpendUSD`, so that a run under way at the upgrade keeps its count. It changes no existing row.

**What a new table owes.**

| Question | Answer | Where |
|---|---|---|
| Registry | an entry in `lib/database/tables/`, with the schema of the row; the table comes from the migration and the bootstrap snapshot and is never made at first use | P8, in the form of S3.P7 and S3.P9 |
| Wipe | `clear`, for Delete All Data and for a replace restore | P8 adds the line to S11.P12's plan |
| Realtime | `realtime: null`, with the reason "counted with every model call; a page shows the totals on the chat row" | S6.P8 adds the line, as it lands later |
| Backup, restore, import | in the backup; restored as it was, with `chatId` mapped when a restore is made beside the original; not in a `.qtap` export, because an imported room has no run | P8 adds the restore step and the `chatId` and `runId` lines of `lib/backup/id-fields.ts`; S14.P20 adds the table to its arrival registry and S14.P22 converts it with the other rows of a chat |
| Delete of the chat | the rows stay, so a deleted room still counts toward the day; maintenance removes them after 35 days | S11.P13 records the answer |
| Documents | `DDL.md` and the bootstrap snapshot | P8 |

A backup made before 5.1 has no such rows, and its rooms may be in the middle of a run. The seed is therefore also a `RowRepair` in the sense of S14.P15: it runs over the chats a restore wrote and adds the seed row where a run is running or paused and has none. The migration declares it as `carriedRows`.

`getTotalTokenUsageForRun`, `getUsageByModelForRun`, `getAutonomousTokenUsageSince` and `estimateRunSpendUSD` are deleted.

### 5.10 An unknown classification

`classifyContent` (`gatekeeper.service.ts`) answers:

```ts
export type DangerVerdict =
  | { verdict: 'clear' | 'flagged'; score: number; categories: DangerCategory[]; source: 'moderation' | 'llm'; providerName?: string; usage?: TaskUsage }
  | { verdict: 'unknown'; why: 'no-route' | 'failed' | 'cut-off' | 'refused' | 'misshapen'; usage?: TaskUsage }
```

It has 8 call sites in 7 modules. What `unknown` means at each:

| Caller | Unknown means |
|---|---|
| The turn's pre-screen (`danger-orchestrator.service.ts`) | the turn goes on as unflagged, with a warning in the log |
| Scene state, avatar, appearance, `generate_image` (two calls), the images route | not flagged, with a warning in the log |
| The chat classification job | nothing is stored; the job fails and is retried; when its attempts are spent the chat stays unclassified and a later scan takes it again, less often after each failed job (§8) |

The cache stores the scores, not the verdict. Its key covers the text, the custom instructions and which classifier answered; the threshold is applied when an entry is read. An unknown is never cached. A cached answer carries no `usage`, so a use is not counted twice.

### 5.11 What is deleted

| Deleted | Replaced by | Phase |
|---|---|---|
| `CheapLLMTaskResult.timedOut`, `throwIfLostToTimeout` | `loss`, `throwIfLost` | P17 |
| `cutOffEvidence`, `PLACEHOLDER_ENDING_PROVIDERS`, `CollectedAnswer` | `endingOf`, `ModelReply` | P14, P21 |
| `isTruncatedFinishReason`, `endedWithoutFinishReason`, `PROVIDERS_STATING_A_FINISH_REASON` | `ReplyEnding` | P30 |
| `endedWithoutReason` on frames, results and callbacks | `replyEnding` | P15 |
| The loops in Carina and the help chat, and the bodies of the two Salon loops | the core | P26 to P30 |
| `cleanupWithCheapLLM` in Auto-Configure | the next candidate profile | P21 |
| `executeDocEditTool`'s table and the `validate*Input` functions | `tool-table.ts`, `parseToolInput` | P32 to P35 |
| The run-usage sums over `llm_logs` | `autonomous_run_usage` | P8 |

### 5.12 The five questions

1. **What can change while this runs?** A Stop: read before each call and each round, and passed to the provider. An operator's edit during a fold or sweep: the existing generation and digest checks stand. A price lookup that finishes late: tokens are written first, cost after, and the check waits for both.
2. **What if a step fails?** That is the subject. An ending that is not `complete` is not an answer; a count that cannot be read is not zero; a call that does not parse does not run; an effect that landed is not reported as a failure.
3. **Who else writes or reads this?** Every provider passes one wrapper, every loop one core, every tool one executor. Imports and restores make no model calls. Run usage has one writer.
4. **Where else does it run?** In the job child until S4.P17: `add` is one additive statement, safe to replay. Under older plugins: the host works the ending out. On old rows: a stored `isDangerousChat: false` from a failed check looks like a real one and cannot be told apart; the chat is checked again when it gets a message.
5. **Zero, two, many, huge, slow?** No text and no calls is `empty`. Two final chunks become one. A list of a thousand items cut at the end keeps whole items only where a task says so. A provider or plugin that never answers is cancelled.

## 6. Phases

Each phase is one commit that leaves the tree green: `npm run lint`, `npx tsc`, `npm run typecheck:tests`, the unit and integration suites. For a traced item the named test is written first and must fail on `HEAD`. Every `B` phase has a CHANGELOG entry and names its help page.

Sizes: small is under a day of review, medium a few files with judgment, large many files. Flags: B a fix someone could notice, M migration, P plugin or SDK, C under `packages/quilltap`, W under `web/`, n neutral, ! high risk.

| Phase | Title | Needs | Flags | Closes | Size | Risk |
|---|---|---|---|---|---|---|
| P1 | A refused document tool call does not run | | B | L218 | small | low |
| P2 | No tool call from a cut-off reply runs | | B | L223, L229, L248 | medium | medium |
| P3 | Stop halts the rest of a batch | | B | L237, L239 | small | medium |
| P4 | Help chat history, and calls beside its answer | | B | L222, L242 | small | low |
| P5 | OpenRouter errors, Ollama's closing chunk | | B P | L220 | small | low |
| P6 | Recovery files only a reply | | B | L243 | small | low |
| P7 | A failed classification is unknown | | B | L233, L247 | small | low |
| P8 | Room limits from usage accounting | P36, S3.P7, S3.P9, S11.P12, S14.P15 | B M C | | medium | medium |
| P9 | A limit on plugin tools | | B | L224 | small | low |
| P10 | Auto-Configure and saved choices | | B W | L230 | small | low |
| P11 | Source notes in Summon and the Wizard | | B W | L231 | small | low |
| P12 | A profile that is ready to call | | B W | L246 | medium | low |
| P13 | `ReplyEnding` and the two readers | P2, P5 | n | | medium | medium |
| P14 | The host judges by the ending | P13 | B | L226 | medium | medium |
| P15 | A reply that was cut off says so | P14 | B W | L225 | medium | low |
| P16 | `parseModelJson` | P13, P37 | n | | small | low |
| P17 | A lost background answer is a loss | P13, P16 | B | L227, L244 | large | medium |
| P18 | Extraction on schemas and losses | P17, P37 | B | | small | low |
| P19 | History sweep and scene close | P17 | B | L228 | small | low |
| P20 | The other background parsers | P17 | B | | medium | low |
| P21 | The one-answer services | P7, P10, P12, P13, P16, S2.P6 | B W | L232, L234 | medium | low |
| P22 | Summon, the optimizer and the wizard | P16, P21 | B | L235, L236 | medium | low |
| P23 | SDK 1.3.0 | P13 | P C | | large | medium |
| P24 | The host cancels its calls | P17, P23 | B | L245 | medium | medium |
| P25 | The core's port, verdict and Stop | P3, P14 | B | L238, L241 | large | medium |
| P26 | Help chat on the core | P4, P25 | | | medium | medium |
| P27 | Carina on the core | P12, P25 | B | L240 | medium | medium |
| P28 | Salon text passes on the core | P25 | | | medium | medium |
| P29 | Salon native loop on the core | P24, P28 | ! | | large | high |
| P30 | The leftovers go | P22, P26, P27, P29 | n | | small | low |
| P31 | `defineTool`, and `run_custom` | P1 | B | L249 | medium | low |
| P32 | Document and picture tools | P31 | n | | medium | low |
| P33 | Wardrobe, Inventory, memory, mail, logs | P31 | B | | medium | low |
| P34 | The rest | P31, S5.P5 | B | | large | low |
| P35 | The lists come from the specs | P32, P33, P34 | n | | medium | low |
| P36 | A room whose use cannot be counted is paused | | B | L221 | small | low |
| P37 | Extraction does not mark a half-read stretch as read | | B | L219 | medium | medium |

P36 and P37 are numbered last because they were split off later. They run early (see Order).

A phase of another spec is written with its number, such as S3.P9. Phase entries below say more about each Need. The passes on the scratch instance named in §7 may each be deferred: a deferred pass goes under "Waiting on the owner" in the runbook, and the queue carries on.

### Fixes that need nothing built

**S12.P1 A refused document tool call does not run.** Flags B. Needs: none. Closes L218.
- `executeDocEditTool`: a failed parse answers a refusal that names the fields; `?? input` and `as never` go. New `lib/tools/parse-tool-input.ts` with `parseToolInput(schema, name, raw)`, which drops a `null` for an optional field first. The 26 table entries hold the schema instead of `validate*`.
- Read the 26 schemas against their handlers first. Where a handler accepts a form on purpose that its schema refuses, widen the schema in the same change and list it in the commit.
- Test first: `__tests__/unit/lib/tools/handlers/doc-edit-handler-refused-arguments.test.ts`. With real schemas: `doc_update_heading` without `content`, `doc_update_frontmatter` with `updates` as a string, and `doc_write_file` to a `.json` path without `content` each write nothing and name the field; `doc_read_file` with `offset: "10"`, `limit: "20"`, `mount_point: null` returns lines 10 to 29.
- `doc-edit-handler-str-replace-arguments.test.ts` keeps its intent; where it asserts the old wording of a missing field, the wording changes.
- Docs: `tools-and-consoles.md`; `help/document-editing-tools.md` only if it states the old behavior.

**S12.P2 No tool call from a cut-off reply runs, in any protocol.** Flags B. Needs: none. Closes L223, L229, L248.
- `requested-tool-calls.ts` exports `textToolCallCutOff(rawResponse, provider, response)`. `runTextToolPass` asks it before it executes a batch. A cut-off batch is answered with `cutOffToolResults`, framed by the strategy, and the model is asked again within the round limit. The core and the help chat ask it on their text-block branch.
- An unclosed text-block marker is stripped from the reply that is saved.
- `findIncompleteToolCalls` reads Anthropic's `content` blocks when `stop_reason` is null. `isTruncatedFinishReason` learns `model_context_window_exceeded`.
- `submitFinalResponseText` moves to `lib/services/agent-loop/submit-final-response.ts` and is used at both places in `runNativeToolLoop` and in the help chat.
- Test first: `text-tool-loop.service.test.ts` (a `whisper` cut off with finish reason `length` is not executed, and the continuation carries the rejection); `requested-tool-calls.test.ts` (an Anthropic message with a `tool_use` block, `input: {}` and a null `stop_reason` answers `no-finish-reason`); `native-tool-loop.service.test.ts` (`response` as an object after real tool work gives JSON text and does not throw).
- Docs: the cut-off section of `tools-and-consoles.md`.

**S12.P3 Stop halts the rest of a batch, and a stopped inline Brahma posts nothing.** Flags B. Needs: none. Closes L237, L239.
- `processToolCalls` checks `isCurrentTurnStopped()`, `isCurrentRunStopped()` and an optional `signal` before each call and each parallel step. A call not started gets the result `Not run: the operator stopped the turn.`
- `runBrahmaQuery` passes `currentTurnStopSignal()` to the loop. `BrahmaQueryResult` gains `stopped`. `answerAsBrahma` posts nothing for it, and the markup runner reports nothing. A salvaged answer is `{ ok: false }` with a sentence about running out of turns, which Prospero reports. The raw tool results never reach the room.
- `one-shot.service.test.ts` asserts the salvage as an answer; that assertion is the faulty result and changes.
- Test first: `tool-execution.service.test.ts` (five calls, Stop during the first: one executed, five results, four "not run"); `one-shot.service.test.ts` (Stop after a tool result: no answer; budget spent: `ok: false`, and the tool result is not in the detail).
- Docs: `tools-and-consoles.md`; `help/carina.md`, `help/brahma-console.md`.

**S12.P4 The help chat replays its history as the consoles do, and runs calls beside its answer.** Flags B. Needs: none. Closes L222, L242.
- The history comes from `buildConversationMessages` with the profile's `toolResultVerbatimTurns`, and assistant rows with no text are left out, as in `lib/services/console-engine/engine.ts`. The shared part moves to `lib/services/console-engine/replayed-history.ts`, and both use it.
- Calls beside `submit_final_response` run first, are saved, and the answer follows.
- Test first: `__tests__/unit/lib/services/help-chat/orchestrator.test.ts` (a second question over a stored silent tool call sends no empty message, and the earlier result is in the request; `[help_navigate, submit_final_response]` executes `help_navigate`).
- Docs: `tools-and-consoles.md`; `help/help-chat.md` if it describes navigation.

**S12.P5 OpenRouter errors are errors, and Ollama always closes its stream.** Flags B P. Needs: none. Closes L220, and the plugin half of L226.
- OpenRouter: a top-level `error` on a stream event, a choice with `finish_reason: "error"`, and an `error` in a 200 body each throw through `pluginError` with the matching code (`RATE_LIMIT`, `AUTH`, `NETWORK`, `MODERATION_REJECTED`). `error` is no longer turned into `tool_calls`.
- Ollama: when the reader ends without a `done` line, the held text, the tool calls gathered and the usage go out in a closing chunk with a null finish reason.
- Test first: a case in `openrouter-stream-parity.test.ts` with a new fixture, `error-mid-stream.json`, made from OpenRouter's public error documentation (the stream throws after the text already sent); `openrouter-text-provider.test.ts` (a 200 body holding only `error` throws); `ollama-stream-error.test.ts` (a stream that ends early sends one closing chunk with its tool calls).
- Bundles rebuilt. No SDK change. Docs: `salon-turn.md`.

**S12.P6 Request-limit recovery files only a reply.** Flags B. Needs: none. Closes L243.
- After the stream: a Stop before the first word files nothing and hands back `stopped`, which `runPrimaryStream` treats as a stopped turn and not as a failure to fail over from. No text falls through to the static message, or to `{ success: false }` in an autonomous room. The budget becomes `withReasoningHeadroom(1000)`. A Stop after some words are on screen keeps them: the partial reply is filed once, with no static text after it and no failover (the owner, 2026-12-31).
- Test first: `recovery.service.test.ts` (an empty stream adds no empty message and uses the static text; the same with `staticFallback: false` answers `success: false`; Stop before the first word adds nothing).
- Docs: `salon-turn.md`.

**S12.P7 A classification that failed is unknown.** Flags B. Needs: none. Closes L233, L247.
- §5.10 in full, on the present `sendMessage` call. P21 moves the call itself.
- Test first: `chat-danger-classification.test.ts` (the provider throws: `setDangerClassification` is not called and the job rejects); `gatekeeper.test.ts` (one text with thresholds 0.5 and 0.9 and a score of 0.7 gives two answers; other custom instructions ask again; an unreadable reply is asked again; a cached answer has no usage). `gatekeeper-parsing.test.ts` changes where it expects "safe" for an unreadable reply.
- Docs: `concierge-and-images.md`; `help/the-concierge.md` if it says what happens when the check fails.

**S12.P8 A room's limits are counted by usage accounting.** Flags B M C. Needs: S12.P36; S3.P7 and S3.P9 (the table is registered and is never made at first use); S11.P12 (the wipe plan); S14.P15 (`carriedRows`). Runs after S4.P17, which removes the one-turn lag, though it does not need it. Closes nothing: P36 closed L221 by pausing the room, and this phase lets the room run again with the log off.
- §5.9 in full: the table and what it owes, the repository, `accountLLMCall`, `settleRunAccounting`, the handler, the maintenance removal and the deletions.
- From S12.P41: `totalsForRun` must include what the run used under an id that `buildResumablePausePatch` replaced. Today `rotateRunId` (`autonomous-room.service.ts`) moves the room's `llm_logs` rows to the new id, which is derived from the chat's id and the old one; this phase moves the rows of `autonomous_run_usage` there in its place, in one transaction with the pause, and `llmLogs.updateRunIdForChat` goes. The table's key begins with the chat, so a restored copy keeps its count. A move adds to a row that is already under the new id. `autonomous-room-use-survives-pause.test.ts` covers it and must pass on the new table.
- A failing read before the turn pauses the room (`budget:usage_unreadable`, the run id and the counts unchanged) and does not reject. Where §5.9 says that the throw fails the job, S12.P41 has replaced it.
- The removal of old rows is one more step of `runScheduledMaintenance`, written as a function that can report without deleting. S16.P9 makes it an entry of its registry, and S16.P10 covers its plan.
- Migration `add-autonomous-run-usage-v1`: creates one table and one index, seeds one row per run under way, changes no existing row. It needs a pretty label in `lib/startup/prettify.ts`. `DDL.md`, the bootstrap snapshot (`npm run build:schema-bootstrap`) and the CLI's migration bundle (`npm run build:cli-migrations`) follow. **The run stops for the owner before this phase.**
- `lib/backup/restore/restore.ts`: the usage rows go in directly after the chats, in the same stretch as the other rows of a chat. The repair for an older backup runs with S14.P15's other repairs, after all rows are in. The wipe of a replace restore clears the table before anything is written.
- Test first: `__tests__/integration/lib/background-jobs/autonomous-run-usage.integration.test.ts`, on real SQLite: LLM logging off, a token cap of 1,000, two accounted calls of 600: the run ends. The same for the spend cap and the daily budget. Then: a failing read pauses the room and does not run the turn; a room that counts cache reads includes them; the migration seeds a paused run; a backup with usage rows restores them, in place and beside the original, and two rooms with one run id keep two counts; a backup without the table seeds its paused run.
- Docs: `DDL.md`, `data-and-jobs.md`, `help/autonomous-rooms.md` (limits do not depend on LLM logging; P36's sentence goes).
- Proof on V4test: a room with LLM logging off reaches its token cap. May be deferred.

**S12.P9 A plugin tool has five minutes, and Stop ends the wait.** Flags B. Needs: none. S13.P10 limits the web search and the npm search; the two share no code. Closes L224.
- `ToolRegistry.executeTool` races `executeByName` against `PLUGIN_TOOL_TIMEOUT_MS` (300,000) and the turn's and the run's stop signals. Its result says that the tool did not answer and may still have done its work. A late answer is logged and dropped. A reply waits 30 seconds for a plugin's listing of its tools (`getToolDefinitions`, `getToolEffects`, `getToolHierarchy`, through one door in the tool registry) and then goes ahead without that plugin's tools; the listing is left running and a late answer serves a later reply; Stop ends the wait; the plugin's card shows the timeout (the owner's ruling, 2027-01-01, in §8).
- Test first: `tool-registry.test.ts` with fake timers (a plugin that never settles: a failure after five minutes; the same with Stop: at once; a late rejection is not unhandled).
- Docs: `tools-and-consoles.md`; `help/plugins.md`.

**S12.P10 Auto-Configure leaves a saved profile's own choices alone.** Flags B W. Needs: none. Closes L230.
- Auto-Configure's save is changed three times, in this order. This phase says which fields may be written, in `profileUpdateFromAutoConfigure`. S2.P6 then adds `applyAutoConfigure`, which reads the live row and calls this function with it, so the rule is judged on the row as it is and not as it was. P21 then gives the model's answer its schema.
- `profileUpdateFromAutoConfigure` takes the profile row and the result, and stays the only place that decides. It writes `temperature` and `top_p` only when the profile has no value, or its value is still the form's starting value, and the source is not a default; a value the person changed is kept (the owner's ruling, 2027-01-01). Someone who chose exactly the starting value cannot be told from someone who never touched it, and the help page says so. It never writes `isDangerousCompatible`. The estimate still fills the form when the button is used in the editor, where the person sees it before saving.
- The card's message says which settings were left as they were.
- Test first: `auto-configure.test.ts` (no model answers, limits known: the update holds neither the mark nor the sampling; a saved temperature of 0.4 is kept).
- Docs: `help/connection-profiles.md`, Auto-Configure section.

**S12.P11 Summon and the Wizard say what they left out.** Flags B W. Needs: none. Closes L231.
- `buildSourceContext` returns its text and a list of notes: `{ filename, kind: 'cut' | 'skipped', detail }`. A new progress event `source_note` carries each. The wizard sends the same event for its document. The 50,000-character limit stays.
- Summon goes on with the files it could read, and shows the notes above the steps and again on the review step.
- Test first: `ai-import-source-files.test.ts` (one long file and one unreadable file: two notes, and the run goes on); a wizard case for a long document; `summon-wizard.spec.ts` (the notes are drawn).
- Docs: `help/ai-character-import.md`; the wizard's page if it names a source size.

**S12.P12 One door for a profile that is ready to call.** Flags B W. Needs: none. Closes L246.
- `openModelRoute` (§5.4) and the gate case. `resolveProfileApiKey` gains `key-off`; `vision-request.ts` and `embedding-service.ts` move onto it. `PUT /api/v1/api-keys/[id]` with `isActive: true` calls `releaseEmbeddingJobsAwaitingKey`. `api-key-card.ts` and `provider-key-card.ts` show a key that is off, with a button that switches it on. Callers moved: `carina.service.ts`, `ai-import.service.ts`, `character-wizard.service.ts` (two), `character-optimizer.service.ts`, `external-prompt-generator.service.ts`, `auto-configure.service.ts` (both calls) and `participant-resolver.service.ts`.
- Test first: `__tests__/unit/lib/llm/model-route.test.ts` (a named key whose row is gone answers `key-missing`; a Courier profile answers `courier`; a keyless local provider answers `''`; a key with `isActive: false` answers `key-off` with a sentence that names it), one case each for an embedding, a background task and a picture with a key that is off, the route test for the release, a spec for the card, and one case in each service's test: with the key row gone, the provider is not called and the message says that the key was not found.
- The switched-off key has no ledger id. Its test must fail on `HEAD` first; then its issue is filed.
- Docs: `salon-turn.md`, `platform.md`, `help/api-keys-settings.md`.

### The ending

**S12.P13 `ReplyEnding`, the provider wrapper and the two readers.** Flags n. Needs: S12.P2, S12.P5.
- `reply-ending.ts`, `provider-endings.ts`, `read-reply.ts`; `ending` on the final chunk. `collectLLMStream` answers a `ModelReply` beside its old fields until P21. The gate lands with its baseline of 11 loops.
- Tests: `__tests__/unit/lib/llm/reply-ending.test.ts`, a table of every provider by every ending, over the recorded streams in `__tests__/fixtures/plugins`; `provider-endings.test.ts` (no final chunk gives one; two give one; `error` throws; a chunk with no `rawResponse` from an unknown plugin is `complete`).
- `ReplyEnding` must not hide Gemini's `MALFORMED_FUNCTION_CALL` from `findGarbledCall`, which reads the raw response (S12.P42).
- Until P14 nothing reads `ending`, except that a finish reason of `error` now throws. After P5 no bundled plugin sends that on a stream. The commit says so.

**S12.P14 The host judges by the ending.** Flags B. Needs: S12.P13. Closes L226.
- `streamMessage`'s log warning, `cutOffCause`, `cutOffEvidence`, `regenerate-swipe-stream.ts`, the finalizer, the core, the help chat and Carina ask `ending` where they asked `endedWithoutFinishReason`. The flag on the frame keeps its name for this phase.
- Four loops move to `readReply`: recovery, regenerate, the storyteller bid and the core. A bid that is not complete is a failed bid, which the round already handles.
- Test first: `message-finalizer.service.test.ts` and `regenerate-swipe.service.test.ts` (an Anthropic reply with a null `stop_reason`, an OpenAI placeholder ending and an Ollama stream closed early each set the flag; a DeepSeek reply with no reason does not).
- Docs: `salon-turn.md`, where it says who decides what a missing reason means.

**S12.P15 A reply that was cut off says so.** Flags B W. Needs: S12.P14. Closes L225.
- The `done`, `swipeDone`, `carinaAnswer` and `agentResult` frames carry `replyEnding?: 'output-limit' | 'context-window' | 'closed-early' | 'refused'` in place of `endedWithoutReason`. A turn the operator stopped carries nothing.
- `lib/ui/salon/stream-helpers.ts` gives one sentence per ending, for a reply that can be regenerated, one that must be asked again, and a draft. The readers in `lib/ui/salon`, `web/src/app/data`, and the help, wardrobe, scenario and Atlas surfaces use it.
- `ask_carina`'s note to the asking model covers all four. An empty Salon reply that spent its whole output allowance says so, in place of advice to send it again.
- An autonomous room logs it; nobody is watching.
- Test first: `message-finalizer.service.test.ts` (finish reason `length` with text: the frame says `output-limit`); the same for a console, the help chat, Carina and a regenerate; `help-stream.spec.ts` and `console-stream.spec.ts` for the notice.
- Docs: `salon-turn.md`, `tools-and-consoles.md`, `help/chats.md`, `help/chat-message-actions.md`, `help/brahma-console.md`, `help/help-chat.md`.

### Answers that are used by code

**S12.P16 `parseModelJson`.** Flags n. Needs: S12.P13, S12.P37 (`truncated` on `parseLLMJsonDetailed`).
- `model-json.ts` and the gate with its baseline of 33 lines. No caller moves.
- Tests: `__tests__/unit/lib/llm/model-json.test.ts` (a cut number, a cut string, a cut list with and without `wholeItems`, an unwrapped key, a fence, prose around an object, loose quotes on a whole value, a refusal in prose).

**S12.P17 A lost background answer is a loss.** Flags B. Needs: S12.P13, S12.P16. Where S4.P14's typed handler outcomes have landed, `throwIfLost` answers one of them; otherwise it throws and S4.P14 replaces the throw. Closes L227, L244.
- §5.2: the result union, `PARTIAL_ANSWER_TASKS` with its conditions, `options.partial`, the retry with more room, the stand-ins and `throwIfLost`. Every reader of `timedOut` moves: `consolidation.ts`, `extraction/run.ts`, `fold.ts` and `turn.ts`, `context-summary.ts` and its handler, `scene-state-tracking.ts`, `title-update.ts`, `memory-extraction.ts`, `scene-picture/prepare.ts`.
- The two answer-confirmation parsers use schemas.
- Test first: `__tests__/unit/lib/memory/cheap-llm-tasks/cheap-llm-endings.test.ts` (each ending; the retry has twice the room; no retry at the ceiling; a title keeps a partial answer; an extraction that is not on its last attempt never has its partial answer parsed; an interactive task does not retry); `summary-fold.test.ts` (a cut-off fold stores nothing, and the earlier summary and anchors stand); a compression case; `answer-confirmation.service.test.ts` (`{"revise": true, "reply": "half` leaves the reply as it was).
- Docs: `memory.md`, `salon-turn.md`, `BACKGROUND_JOBS_CHILD.md` where it describes the timeout rule.

**S12.P18 Extraction uses the schemas and the losses.** Flags B. Needs: S12.P17, S12.P37. S4.P23 and S4.P24 change where the cursor is written, not this rule. Closes nothing: P37 closed L219.
- `parseSelfDrafts`, `parseOtherDraftsBySubject` and `parseEpisodeDrafts` use list schemas and throw on a bad shape; an empty list stays a finished pass. P37's `whole` flag and `PassResult.timedOut` become `lost`, counting every retryable loss. A cut-off answer is asked again with more room before a slice is halved. The three tasks pass `partial` with the declared condition.
- Tests: `lib/memory/extraction/__tests__/lost-answers.test.ts` from P37 passes with its outcomes unchanged, and gains: a finish reason of `length` over a list that happens to be closed is a loss; the retry with more room comes before the halving.
- Docs: `memory.md`.

**S12.P19 A sweep and a scene close do not move past a lost draft.** Flags B. Needs: S12.P17. Closes L228.
- `parseHistoryDraft` and `parseCloseDraft` use schemas: a list, or an object with `items`. Both halve on `cut-off` as well as `empty`. `EMPTY_DRAFT_ANSWER` and `isEmptyDraftAnswer` give way to `loss`.
- Test first: a sweep case in the history tests (an object with no `items`, and a cut-off list: the cursor stays); one for the scene close.
- Docs: `data-and-jobs.md`, where it holds the history rules.

**S12.P20 The other background parsers.** Flags B. Needs: S12.P17.
- `lib/memory/recall/query.ts`, `title-verdict.ts`, `image-scene-tasks.ts` (three), `outfit-selection.ts`, `inventory-selection.ts`, `consolidation-tasks.ts`, `extraction/staleness.ts`, `lib/wardrobe/prompt-optimizer.ts`, `lib/wardrobe/proposal/parse.ts`, `lib/characters/generated-properties.ts`.
- A misshapen outfit choice is a loss, and the character wears their defaults, instead of an empty outfit read as a choice.
- Tests: one misshapen and one cut-off case for each. The baseline shrinks by 12.

**S12.P21 The one-answer services.** Flags B W. Needs: S12.P7, S12.P10, S12.P12, S12.P13, S12.P16, S2.P6 (the save this answer goes through). Closes L232, L234.
- `sendLoggedLLMMessage` takes a route and answers `ModelReply`. The gatekeeper, Auto-Configure, the external prompt generator and `sendVisionRequest` use it. The `.sendMessage(` gate lands. The connection test's call is counted.
- Auto-Configure: `withReasoningHeadroom(1000)`; a schema in which `maxContext` and `maxTokens` are numbers or absent, `temperature` may be 0, and `isDangerousCompatible` must be a boolean; an answer that is not complete, or does not fit, goes to the next candidate profile. The clean-up call is deleted. The save itself does not change here: S2.P6's `applyAutoConfigure` with P10's field rule.
- External prompt: reasoning headroom is added to the size the person asked for; a cut-off prompt is returned with `cutOff: true` and the dialog says so.
- The picture describer refuses a cut-off description.
- Test first: `auto-configure.test.ts` (an empty answer, `{"maxContext": 200` and `{"max_context": 8192}`: nothing is labelled as estimated, and the error is thrown when no catalog knows the limits); `external-prompt-generator.test.ts` (finish reason `length`: marked cut off, and the finish reason is on the log row). The test that expects 4,096 for a value that is not a number changes.
- Docs: `salon-turn.md`, `concierge-and-images.md`, `help/connection-profiles.md`.

**S12.P22 Summon, the optimizer and the wizard.** Flags B. Needs: S12.P16, S12.P21. Closes L235, L236.
- The 13 parses in the three services use schemas. System prompts accept `{ "systemPrompts": […] }` through `unwrap`. A missing `behavioralPatterns` is an empty list and a missing summary is empty text. `normalizeGeneratedMemories`, `normalizeGeneratedChat` and `coerceSuggestionArray` become part of their schemas.
- The three hand-placed cut-off checks go. The parse baseline is empty.
- Test first: `ai-import-system-prompts.test.ts` (a wrapped list assembles a character); `character-optimizer-run.test.ts` (an analysis with no pattern list still sends `done` with its suggestions, in both output modes).
- Docs: `characters.md` if it describes these passes.

### Cancelling

**S12.P23 SDK 1.3.0: a signal and a stated ending.** Flags P C. Needs: S12.P13.
- §5.6 for the SDK, its `/openai-compatible` loop, its `/testing` kit and all 11 bundled text providers. Tool plugins receive `context.signal`; curl and MCP pass it on.
- Tests: `local-provider-call-budgets.test.ts` and one abort case for each provider (the signal reaches the request; the stream ends; the abort is not reported as a network failure); `define-provider.test.ts`; the SDK's entry and version gates. Bundles and the lent copy are rebuilt.
- The plugin template in `lib/cli-core/plugins/templates/sources.ts` shows the signal, and the CLI bundle built from it follows.
- Docs: `platform.md`, `workflow.md`, the plugin developer guide.

**S12.P24 The host cancels what it stops waiting for.** Flags B. Needs: S12.P17, S12.P23. Closes L245.
- The watchdog, the two readers, `executeCheapLLMTask`'s `options.signal`, the plugin tool limit of P9 and the vision deadline pass a signal. Answer confirmation gives its two tasks `AbortSignal.timeout(…)` joined with the turn's stop.
- Test first: `answer-confirmation.service.test.ts` (a check that never answers: after 25 seconds the provider's signal has fired, and no retry or stand-in is sent); `stream-watchdog.test.ts` (a stall, a Stop and an early leave each abort).
- Docs: `salon-turn.md`; the header of `stream-watchdog.ts`, which says the request is not cancelled.

### One loop

**S12.P25 The core gets the protocol port, the verdict and Stop.** Flags B. Needs: S12.P3, S12.P14. Closes L238, L241.
- §5.7 for `tool-loop-core.ts` and `one-shot-loop.ts`, with the native and text-block protocols and their callers: the console engine, inline Brahma, custom-tool research, the Scenario Builder, Atlas lore and the wardrobe designer. `runOneShotToolLoop` answers the verdict, and `salvaged` goes. `onNativeToolsRefused` is offered to consoles and one-shot runs.
- Test first: `tool-loop-core.test.ts` (prose beside a tool call on the last turn is `still-asking`); `llm-research.test.ts` (finish reason `length` with text: refused; `still-asking`: refused); a native-refusal case that goes on with text tools; no assistant message without content is sent.
- Keep the one retry after a filtered reply (`createCutOffRetryRule`, S12.P42).
- Docs: `tools-and-consoles.md`. The loop gate lands with a baseline of four.

**S12.P26 The help chat runs on the core.** Flags none. Needs: S12.P4, S12.P25. S5.P20 changes the routes above it; either may land first.
- The loop in `orchestrator.service.ts` goes; saving each step and the error sentences are hooks and verdict cases. It gains the normalized repeat guard.
- Tests: the orchestrator's suite passes; a case at the turn limit with prose beside a call is added.

**S12.P27 Carina runs on the core.** Flags B. Needs: S12.P12, S12.P25. Closes L240.
- The loop goes. The slate and the instructions follow the profile's tool mode, as `buildOneShotToolInstructions` does for the consoles. The forced last pass keeps its tools offered and runs none. Stop ends the query and posts nothing.
- `carina.service.test.ts` asserts `partial` as an answer after the limit; that is the faulty result and changes.
- Test first: a Text-block profile whose model has no native tools sends no native tools, gets the text instructions, and its text call is executed; Stop between rounds posts nothing.
- Docs: `tools-and-consoles.md`, `help/carina.md`.

**S12.P28 The Salon's text passes run on the core.** Flags none. Needs: S12.P25.
- The `simple-json` and `provider-markers` protocols; `openingReply`; `runTextToolPass` becomes an adapter that keeps the un-stripped assistant turn, the stop sequences and the prose offsets.
- Keep, from S12.P42: a whole block of provider markup that cannot be read is answered; the Simple JSON calls are set aside from the provider markers, except one quoted inside such markup; one retry after a filtered reply; the opening that a retry repeats of a filtered or unreadable try is saved once.
- Tests: `text-tool-loop.service.test.ts` and `primary-stream-text-tool-retry.test.ts` pass with their assertions unchanged.

**S12.P29 The Salon's native loop runs on the core.** Flags !. Needs: S12.P24, S12.P28. S7.P22 (`fileReply`) and S7.P25 (a turn closes on a fresh read) may land before or after; the hook that saves a partial reply calls whichever filing function is there.
- `runNativeToolLoop` becomes an adapter: anchors, sequence numbers, reasoning segments, the re-wrap rule, agent-mode status frames, the stand-in's call shape and saving a partial reply are hooks. `runPrimaryStream` and `restreamInto` read through `readReply`. The reader baseline is empty.
- Keep, from S12.P42: one retry after a filtered reply, the forced final pass counted as one; the opening that a retry repeats of a filtered or unreadable try is saved once.
- Before the change, record the frame sequences of ten turns into `__tests__/fixtures/salon-stream`: no tools; two rounds; a parallel batch; a cut-off call; the re-wrap case; a submit beside a call; agent mode at its limit; a stand-in taking over; Stop in a batch; a stream error with a partial reply. Both the old and the new loop must produce them.
- High risk, because a mistake breaks every turn that uses tools. A second reviewer and the owner look before it lands. A live pass on V4test follows with one native profile, one Text-block and one Simple JSON. The pass may be deferred; the review may not.
- Docs: `salon-turn.md`, `tools-and-consoles.md`.

**S12.P30 The leftovers go.** Flags n. Needs: S12.P22, S12.P26, S12.P27, S12.P29.
- Delete `isTruncatedFinishReason`, `endedWithoutFinishReason`, the duplicate `MAX_DUPLICATE_TOOL_CALLS` constants and the last flags. The loop gate's baseline is empty. The rules files state the one rule in place of the per-loop list.

### One tool contract

**S12.P31 `defineTool`, and `run_custom` as its first tool.** Flags B. Needs: S12.P1. Closes L249.
- §5.8: `define-tool.ts`, `tool-specs.ts`, `tool-table.ts`, the outcome shaping, and the executor's path for a bound tool ahead of the old branches. The gate lands with its baseline of 27.
- `run_custom` answers `done-but` when its effects landed and the post did not, with the outcome and the list of applied effects (`appliedEffects`). When nothing was applied it is still a failure with `effect: 'none'`.
- Test first: `__tests__/unit/lib/tools/handlers/run-custom-handler-post-failed.test.ts` (the post fails after a state change: the result is a success that says not to run it again, and Prospero posts no failure).
- Docs: `tools-and-consoles.md` (how to add a tool); `help/custom-tools.md` if it states the old result.

**S12.P32 The document and picture tools.** Flags n. Needs: S12.P31. The document acts (S10.P15 to S10.P20) return outcomes that map onto `ToolOutcome`; whichever lands second does the mapping. The `offer` that S10.P9 put on `DocEditToolContext` comes from the shared context.
- 26 specs and bindings; `executeDocEditTool`, `DOC_EDIT_TOOLS` and their `validate*Input` functions go; the refusals it classifies become `refused`.

**S12.P33 Wardrobe, Inventory, memory, mail and logs.** Flags B. Needs: S12.P31. S2.P11 (clothes and carried objects as changes) may change the handlers' bodies first.
- The 9 wardrobe and 8 inventory tools, `read_memory`, `edit_memory`, the three mail tools, the three log tools and `whisper`.
- Creating with `equip` answers `done-but` when the item was made and the equip was refused. This is a candidate: the test comes first, and an issue is filed if it fails on `HEAD`.

**S12.P34 The rest.** Flags B. Needs: S12.P31, S5.P5.
- The research kit, Brahma lookups, `run_sql`, theme tools, help tools, `search`, `search_web`, conversations and annotations, `project_info`, `state`, `rng`, `self_inventory`, terminals, `ask_carina`, `edit_custom_tool`, `request_full_context`, `submit_final_response`, `generate_image`.
- `generate_image` answers `done-but` when `storeEachPicture` stored some pictures and not others, with how many were lost, and `failed` when it stored none. S5.P5 owns storing what can be stored and closes that fault. This phase only maps its result. If S5.P28's `generatePictures` is there, the mapping sits on its answer.
- Split by family into parts when the diff is large.

**S12.P35 The lists come from the specs.** Flags n. Needs: S12.P32, S12.P33, S12.P34.
- The six hand-kept sets are derived. The executor's branches and the `*ToolContext` interfaces that only copied fields are deleted. The gate's baseline is empty.
- Tests: `tool-definitions-snapshot.test.ts` and `parallel-calls.test.ts` pass unedited; one new test compares each derived set with the set as it stands on the commit before.
- Docs: `tools-and-consoles.md`.

### Guards split off from later phases

**S12.P36 A room whose use cannot be counted is paused.** Flags B. Needs: none. Runs with P1, P2 and P4, before P8. Closes L221.
- It applies to a room with a token limit or a spending limit, and to every room while a daily token budget is set. A room limited only by turns or time is not touched.
- Before the turn, `handleAutonomousRoomTurn` asks whether LLM logging is on. If it is off, the run is paused with `budget:usage_unreadable` before any model is called, and the Host says that the room's limits cannot be counted while LLM logging is off, and that switching logging on or removing the limits lets it go on. Resuming checks again.
- `getTotalTokenUsageForRun`, `getUsageByModelForRun` and `getAutonomousTokenUsageSince` throw when they cannot read, in place of a sum of 0. The handler is their only caller. It reads the logging setting strictly too, because `isLoggingEnabled` answers "on" after a failed read, which is right for writing a log row and wrong here. S1.P27 later makes throwing the default for this repository. Before the turn, the throw fails the job, which is retried with no model called. After the turn, the handler catches it and pauses the run, so the reply just written is kept.
- `lib/ui/salon/room-run-state.ts` has a sentence for the reason.
- What it does not cover: turns made while logging was off, before this fix, stay uncounted, and a single log row that failed to be written is not noticed. P8 ends both.
- Test first: `autonomous-room-turn.test.ts`: logging off with a token limit, with a spending limit, and with a daily budget: each pauses, and `handleSendMessage` is not called. With turns and time only: the turn runs. A failing sum before the turn rejects without a model call; a failing sum after it pauses and keeps the line. `llm-logs.repository.test.ts`: a failed query throws.
- Docs: `data-and-jobs.md`, `help/autonomous-rooms.md`.
- Size small, risk low.

**S12.P37 Extraction does not mark a half-read stretch as read.** Flags B. Needs: none. Runs with P1, P2 and P4, before P16 and P18. Closes L219.
- `parseLLMJsonDetailed` answers `truncated`, as §5.3 describes. No other caller reads it yet.
- The three extraction parsers answer their drafts and `whole: boolean`. `whole` is false for an answer that did not close, that is not a list or an item, or that is empty. The executor tells the parser when an empty body was a stated refusal, which it already knows; that is a finished pass, as today. `[]` is whole. The item that was being written when the answer broke off is dropped.
- `wasLost` in `run.ts` counts an answer that is not whole. For a turn, today's rules then apply: the pass admits nothing and the job retries, and the last attempt (`keepPartial`) keeps the whole items.
- For a fold, which has no last attempt, a slice with such an answer is read again in halves, down to one turn. That turn keeps its whole items, is marked read and is logged. A call that timed out still stops the run, as today. Without the halving, one stretch the model cannot finish would hold back every later fold of the chat.
- Test first: `lib/memory/extraction/__tests__/lost-answers.test.ts`: a cut-off answer, prose, and an empty body each leave the cursor and fail the job; a stated refusal and `[]` move it; the last attempt keeps two whole items of three; a fold slice that is always cut off is halved, ends, and does not loop.
- Docs: `memory.md`.
- Size medium, risk medium: a model that never answers in the right shape now costs up to the job's attempts for each turn, where it cost one call.

### Order

P36, P37, P1, P2 and P4 go first: they close high-severity items and need nothing built. P1 to P7, P9 to P12, P36 and P37 are independent of each other, except that P12 is easier before P21 and P27. P8 waits for the table registry, the wipe plan and the repair door, and runs after S4.P17. The rest follows its Needs. S2.P6 runs between P10 and P21. D8's notice needs P2, P5, P13, P14 and P15. D8's retry needs P16 and P17 on top of P13.

### S12.P38 Cases left by S12.P1, S12.P2

Flags: B. Closes L323, L324, L325, L326, L327, L328. Needs S12.P1, S12.P2.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L323** (#1260) (a fault; its test fails first, and it gets an issue). From S12.P1. In lib/tools/doc-read-file-tool.ts (docReadFileToolInputSchema.limit) and lib/tools/doc-grep-tool.ts (docGrepToolInputSchema.max_results), read 0 or '0' as the field left out, with a z.preprocess as offset has, so the handlers in lib/tools/handlers/doc-edit/text-handlers.ts return the whole file and the default of 100 matches. Keep refusing negative numbers. The definitions sent to providers must not change (tool-definitions-snapshot.test.ts passes unedited). Tests that must fail first, through executeDocEditTool: doc_read_file with limit: 0 returns every line, and doc_grep with max_results: 0 returns its matches; both are refused today. Add a line to the S12.P1 outcome in the spec.

2. **L324** (#1261) (a fault; its test fails first, and it gets an issue). From S12.P2. For a Simple JSON call in a reply with no finish reason, treat a body whose outermost object never closed as half-written: do not run it, and answer it with cutOffToolResults ('no-finish-reason'). Let lib/tools/simple-json-parser.ts report this on ParsedSimpleJsonCall, from the `truncated` answer that S12.P37 adds to parseLLMJsonDetailed (so do this after P37), and have textToolCallCutOff in lib/services/chat-message/requested-tool-calls.ts and runTextToolPass read it. A whole object that only lacks its closing tag still runs, and so does loose syntax that closes. A reply with a stated normal finish keeps today's repair. Correct section 5.7 of the S12 spec and tools-and-consoles.md, so that S12.P28's simple-json protocol keeps the rule. Test that must fail first, in text-tool-loop.service.test.ts: a generic-server reply with no finish reason ending in `<tool_call>{"name":"doc_write_file","arguments":{"path":"a.md","content":"Half a sen` runs no tool and tells the model so.

3. **L325** (#1262) (a fault; its test fails first, and it gets an issue). From S12.P2. In lib/services/chat-message/requested-tool-calls.ts, make a moderation finish reason (isModerationFinishReason, lib/llm/moderation-finish-reason.ts) condemn a reply's calls in both textToolCallCutOff and cutOffCause. Add a cause such as 'refused' to ToolCallCutOff, with its own sentence in buildToolTruncationMessage: the provider's filter ended the response before the call was finished, so the call was NOT executed. The Salon's text pass, its native loop, the core, the help chat and Carina all read these functions, so check that each passes the new cause on to cutOffToolResults, and that a half-written native or text-block call is reported too. A filtered reply with no tool call must behave as today: the refusal failover and the empty-reply path do not change. Correct section 5.7 of the S12 spec (toolCallCutOff condemns a `refused` ending as well) and the cut-off section of tools-and-consoles.md, so that S12.P25 and S12.P28 keep the rule. Tests that must fail first: in text-tool-loop.service.test.ts, a Simple JSON reply with finish reason content_filter ending in `<tool_call>{"name":"doc_write_file","arguments":{"path":"a.md","content":"Half a sen` runs no tool and the continuation carries the rejection; in requested-tool-calls.test.ts, textToolCallCutOff and readRequestedToolCalls answer the new cause for content_filter and for Google's SAFETY.

4. **L326** (#1263) (a fault; its test fails first, and it gets an issue). From S12.P2. In makePreservePartialOnError (lib/services/chat-message/primary-stream.service.ts), take the tool markers out of the partial before saving it, finished and unfinished, in each text format: stripTextBlockMarkers with stripUnfinishedTextBlock, stripSimpleJsonMarkers, and the provider's own markers. Use the strip of the turn's text-tool strategy, not a second list. If no prose is left, save no message made only of markers, but keep the TOOL rows of calls that already ran. Do the same for the partials saved from text-tool-loop.service.ts, which share the closure. Tests that must fail first, in primary-stream.service.test.ts: a first stream that throws after `She nods. [[WHISPER ...` and one that throws inside a `<tool_call>{...` body each save only the prose and the OOC note, with no marker and no whisper text. S7.P22 and S12.P29 must keep these tests passing.

5. **L327** (#1264) (a fault; its test fails first, and it gets an issue). From S12.P2. In streamMessage of plugins/dist/qtap-plugin-anthropic/provider.ts (content_block_stop), a tool_use block whose gathered JSON does not parse must not be handed on as a call with input {}. Keep on the block a mark that its arguments were unreadable, and have the host read it: lib/llm/incomplete-tool-calls.ts and readRequestedToolCalls in lib/services/chat-message/requested-tool-calls.ts must answer that one call with a refusal saying that its arguments were not valid JSON and it was not run, although the message states a stop reason; whole calls in the same finished reply still run. The mark must not be sent back to Anthropic in a later request. Check the sibling providers' parsers in the same change: one that skips such a call in a finished reply leaves the model untold. Rebuild the bundles with npm run build:plugins. Tests that must fail first: a plugin stream test with a tool_use block of broken JSON and stop_reason tool_use (the block carries the mark, not a bare {}), and a requested-tool-calls test in which that message's call is refused and not executed.

6. **L328** (#1265) (a fault; its test fails first, and it gets an issue). From S12.P2. In lib/tools/legacy/text-block-parser.ts, make hasTextBlockMarkers accept exactly the opening tags that parseTextBlockCalls accepts (one shared pattern, content form and self-closing form), so that readTextCalls in lib/services/chat-message/text-tool-loop.service.ts no longer skips a finished call. Plain links, [TOOL:...] and wiki links must keep their present treatment. Tests that must fail first: text-block-parser.test.ts (hasTextBlockMarkers is true for a self-closing call with query="storms, 1968" and for a content call whose parameter holds a hyphen and a period), and text-tool-loop.service.test.ts with the real text-block strategy (such a call runs, and its marker is not in the saved reply). Also add to the S12.P2 entry in section 9 of docs/developer/features/refactor-5-1-replies-and-tool-loops.md that the consoles and the help chat dropped this pre-check and now run such calls. Do it together with S12.P39 item 1, which changes the same patterns.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S12.P39 Cases left by S12.P2, S12.P4, S12.P5

Flags: B. Closes L329 (#1266), L330 (#1280), L331 (#1281), L332 (#1282), L333 (#1283), L334 (#1284). Needs S12.P2, S12.P4, S12.P5.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L329** (#1266) (a fault; its test fails first, and it gets an issue). From S12.P2. In lib/tools/legacy/text-block-parser.ts, the parameter pattern lets one backslash-escaped quote be read in two ways, so an unclosed tag backtracks exponentially. Write the parameter pattern once, with branches that cannot match the same text in two ways (a plainly quoted value, a backslash-quoted value, a single-quoted value), and use it in the content, self-closing and strip patterns, in OPENING_TAG and in hasTextBlockMarkers (S12.P38 item 6). All existing parser tests stay as they are. Test that must fail first, in text-block-parser.test.ts: an unclosed tag with 26 backslash-quoted parameters goes through parseTextBlockCalls, stripTextBlockMarkers and findUnfinishedTextBlock in well under a second.

2. **L330** (#1280) (a fault; its test fails first, and it gets an issue). From S12.P2. Give the simple-json strategy in lib/services/chat-message/turn-tools.service.ts a stripUnfinished, written in lib/tools/simple-json-parser.ts, which removes from the end of a cut-off reply a partial opening tag of one of the known aliases, or a whole opening tag with no object after it. It applies only to a reply that textToolCallCutOff condemns, so that prose in a finished reply is never touched; choose a shortest length for the partial tag, so that a lone '<' in prose stays. No call name can be read from the scrap, so nothing is reported as a call. Test that must fail first, in text-tool-loop.service.test.ts: a reply ending in '<tool_ca' with finish reason length is saved without the scrap, and the same text in a finished reply is kept.

3. **L331** (#1281) (a fault; its test fails first, and it gets an issue). From S12.P4. In processHelpResponse (lib/services/help-chat/orchestrator.service.ts), build the history from the answering seat's point of view when the chat has more than one help character: a row whose participantId is another seat goes as a user message that starts with that character's name, and only the seat's own rows stay assistant messages. Use the Salon's attribution (attributeMessagesForCharacter in lib/chat/context/message-attribution.ts, over buildConversationMessages' messagesWithParticipants) through an option on replayStoredHistory (lib/services/console-engine/replayed-history.ts), not a second copy. The consoles and a one-character help chat must send what they send today. Failing test first, in __tests__/unit/lib/services/help-chat/orchestrator.test.ts: two characters answer one question; the second request ends with a user message, the first character's answer is in it under that character's name, and it is not an assistant message; on a second question the first character's own earlier answer is still an assistant message.

4. **L332** (#1282) (a fault; its test fails first, and it gets an issue). From S12.P4. In turnHistoryRows (lib/chat/context/turn-history.ts), leave out ASSISTANT rows whose content is blank, for both ownHistory and castHistory, after the windowStart slice so that the compression index still fits. Keep blank USER rows: their attachments ride on them. The stored transcript and the attachment walks do not change. Share one predicate with replayStoredHistory (lib/services/console-engine/replayed-history.ts), which already has this rule for the consoles and the help chat, and log the count at debug. Failing test first, in the turn-history unit tests: a one-character history and a multi-character history that each hold an ASSISTANT row with '' and one with spaces give request messages without them, with every other row and its order kept, also with windowStart above 0. Name the rule in docs/developer/rules/salon-turn.md.

5. **L333** (#1283) (a fault; its test fails first, and it gets an issue). From S12.P5. In plugins/dist/qtap-plugin-openrouter, export from api-error.ts one reader for a failed HTTP response: parse the body and pass its error to errorFromWire with the HTTP status as the code when the body gives none; for a body that is not JSON, keep the status and the text. Use it in both !response.ok branches of provider.ts (sendViaChatCompletions and streamViaChatCompletions), and check the same branch of image-provider.ts. Keep the present rule that a 400 and a 402 stay plain errors with the upstream's words, so that a too-long prompt and an empty account are still recognized; carry Retry-After on a 429; never quote metadata.flagged_input in the message or in the log line, which now writes the whole body. Failing test first, in openrouter-text-provider.test.ts and for the stream: HTTP 403 with metadata.reasons and a message that matches no refusal pattern throws MODERATION_REJECTED, and classifyFallbackTrigger answers 'moderation-refusal'; a plain 403 is AUTH; a 400 about context length is still read as a token limit. Rebuild the bundle with npm run build:plugins.

6. **L334** (#1284) (a fault; its test fails first, and it gets an issue). From S12.P5. In createOpenAIStyleEmbeddingProvider's embed() (packages/plugin-sdk/src/runtime/providers/embedding-client.ts), after a 200: when the body holds a top-level error, throw with the provider's name and the error's own message, with the contract code for a numeric status in error.code (use errorCodeForStatus from ../errors in place of the local copy codeForStatus) and a plain error otherwise; when data is not an array, throw a sentence saying that the answer held no embeddings; in generateBatchEmbeddings, throw when the number of vectors is not the number of inputs. Failing tests first, in the embedding client's unit tests: a 200 body { error: { message: 'Rate limited', code: 429 } } rejects with RATE_LIMIT and those words for the single and the batch call; {} rejects for both; two inputs with one vector reject. Bump the SDK's version (a patch, or part of 1.3.0 if S12.P23 has landed unreleased) and rebuild the bundles that hold the client: OpenAI, NanoGPT and OpenRouter.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S12.P40 Cases left by S12.P5, S12.P2

Flags: B. Closes L335 (#1312), L336 (#1313). Needs S12.P5, S12.P2.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L335** (#1312) (a fault; its test fails first, and it gets an issue). From S12.P5. In `streamMessage` of plugins/dist/qtap-plugin-openai/provider.ts and plugins/dist/qtap-plugin-grok/provider.ts, add a branch for `event.type === 'error'` beside `response.failed`. It logs the code and throws the same worded error (`<Provider> API error: <message>`) through the one helper, so `failedResponseError` should accept the event's code and message as well as a response. Check any other plugin that reads a Responses stream. Rebuild the bundles. Test that must fail first, in __tests__/unit/plugins/responses-stream-failed.test.ts, for both providers: a text delta followed by `{type:'error', code:'server_error', message:'…', param:null, sequence_number:2}` sent as a `data:` line with no `event:` line. The stream must throw with the message after the text already sent, and yield no done chunk.

2. **L336** (#1313) (a fault; its test fails first, and it gets an issue). From S12.P5. In `errorFromWire` (plugins/dist/qtap-plugin-openrouter/api-error.ts), do not give the NETWORK code to an error whose words, the upstream's `metadata.raw` included, say the prompt or an attachment was over a size limit; throw it as a plain error, as a 400 is. Apply this to both places that assign NETWORK (the numeric status, and the words in UPSTREAM_FAULT_CODES). If the rule is put in the host instead, it must hold in both lib/llm/errors.ts `saysAnotherKind` and lib/llm/fallback/engine.ts `classifyFallbackTrigger`, and RATE_LIMIT must keep outranking the words. Rebuild the bundle if the plugin changes. Test that must fail first, in __tests__/unit/plugins/openrouter-text-provider.test.ts: extend 'a prompt that is too long still reaches the too-long recovery' to codes 502 and 'server_error' with `metadata.raw` "This model's maximum context length is 8192 tokens", streamed and not. `isTokenLimitError` must be true and `classifyFallbackTrigger` null. The plain 502 case must stay NETWORK.

3. From S12.P2. In __tests__/unit/lib/themes/drafts/styles-and-import.test.ts, change 'removes its temporary directory whatever happens' to watch the directories that importDraft itself makes (record what fs.mkdtemp returns for the prefix qtap-theme-import-, as the export test in the same file does) and check that each is gone, in place of comparing listings of os.tmpdir(). Prove it: with a foreign qtap-theme-import- folder made during the test it still passes, and with the clean-up in lib/themes/drafts/service.ts removed it fails.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S12.P41 Cases left by S12.P2, S12.P36, S12.P4, S12.P1, S12.P5

Flags: B. Closes L376, L377, L378, L379. Needs S12.P2, S12.P36, S12.P4, S12.P1, S12.P5.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L376** (#1319) (a fault; its test fails first, and it gets an issue). From S12.P2. When the unfinished block found by findUnfinishedTextBlock (lib/tools/legacy/text-block-parser.ts) is submit_final_response, recover the text received so far: the open `response` value, unescaped, without its opening quote. Have unfinishedTextBlockCalls (lib/services/chat-message/requested-tool-calls.ts) put it in the call's `response` argument. The last-turn submit branches of runToolLoopCore (lib/services/agent-loop/tool-loop-core.ts) and processHelpResponse (lib/services/help-chat/orchestrator.service.ts) then keep it as the partial answer. Turns with a retry left must still refuse it, and no other tool's half-written arguments may be recovered. Tests that must fail first: one in lib/services/agent-loop/__tests__/tool-loop-core.test.ts and one in __tests__/unit/lib/services/help-chat/orchestrator.test.ts, each a last turn in Text-block mode whose reply ends inside `[[submit_final_response response="The answer is` with finish reason `length`: the partial text is the answer. Add a parser case with escaped quotes. S12.P25's protocol port must keep these tests passing.

2. **L377** (#1320) (a fault; its test fails first, and it gets an issue). From S12.P2. In runTurnTextToolPasses (lib/services/chat-message/turn-tools.service.ts), give the text-block strategy parseUnfinished and stripUnfinished only when resolvedToolMode is 'text-block'. A native turn then neither reports an unfinished text call nor strips one. Test that must fail first, in __tests__/unit/lib/services/chat-message/turn-tools.test.ts: a native-mode reply cut off with finish reason `length` that holds `[[State]]` followed by prose is saved with all its prose, and no continuation is asked for. Keep a case showing that a Text-block turn still strips and reports the half-written call.

3. **L378** (#1321) (a fault; its test fails first, and it gets an issue). From S12.P36. 1. In handleAutonomousRoomTurn (lib/background-jobs/handlers/autonomous-room-turn.ts), catch a failure of getInstanceSettingsOrThrow or of the sums before the turn, and pause through pauseUncountableRun, then return instead of throwing. No model has been called, so the run id and the counts stay. If the settings cannot be read, it is not known whether a daily budget applies, so every room pauses. Give it its own Host notice, because COUNT_FAILED_NOTICE says that the last turn is saved. This also makes the changelog's 'the Host says why' true for this case. Test that must fail first, in autonomous-room-turn.test.ts: a failing settings read and a failing sum before the turn each resolve, call no model, leave the row paused with `budget:usage_unreadable` and the SAME currentRunId, and post a Host notice. This replaces the existing case that expects a rejection. 2. The other pauses made by buildResumablePausePatch in lib/services/chat-message/autonomous-room.service.ts (a restart, a failed write batch) must also keep the earlier use after Resume, while a leftover job of the old run still exits on the stale-run guard. Test first: a room with a token limit that used 600 of 1,000, was paused by the start-up reconcile and resumed, stops when 400 more are counted; the same for the spending limit. If this needs a stored base, stop and leave part 2 to S12.P8. 3. Add to the S12.P8 entry of docs/developer/features/refactor-5-1-replies-and-tool-loops.md that totalsForRun must include what the run used under an id replaced by buildResumablePausePatch, that its test covers it, and that a failing read before the turn pauses the room rather than rejecting.

4. **L379** (#1322) (a fault; its test fails first, and it gets an issue). From S12.P4. In replayStoredHistory (lib/services/console-engine/replayed-history.ts), leave out ASSISTANT rows with blank content before calling buildConversationMessages, so that they do not count towards the profile's toolResultVerbatimTurns. Leave buildConversationMessages as it is for the Salon, and keep the debug count of silent rows. Test that must fail first, in __tests__/unit/lib/services/console-engine/replayed-history.test.ts: one question answered after three silent tool steps, at the default limit, replays all three results in full with the next question. Add a case showing that a result older than the limit in real answers is still shortened. Tool steps that carry prose still count; say so in the function's comment, or count USER rows instead if that proves simple.

5. From S12.P1. In docs/CHANGELOG.md, in the S12.P1 entry ("A document tool call with missing or misshapen arguments is now refused"), replace "An option given as `null` or as empty text counts as left out." with "An option given as `null`, or as empty text where the option cannot be empty, counts as left out." No code change.

6. From S12.P5. In docs/CHANGELOG.md, in the entry "An error that OpenRouter sends partway through a reply is now treated as an error", replace "If nothing had arrived, the fallback chain runs." with "If the error comes on the first call of the turn, before any text, it is handled like any other provider error, so the profile's fallback can be tried." No code change.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S12.P42 Cases left by S12.P38

Flags: B. Closes L409, L410, L411, L412, L413, L414. Needs S12.P38.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L409** (#1334) (a fault; its test fails first, and it gets an issue). From S12.P38. In parseSimpleJsonCalls (lib/tools/simple-json-parser.ts), hand over a call that cannot be used, in place of [], in two cases: (a) the body begins like a call (after an optional code fence, `{` or `[`) but no tier reads it and no leading tool name is found; (b) the body parses to an object with no usable string `name`. Mark it `argumentsUnreadable`, with a neutral placeholder name (or the name found under a likely key such as `tool` or `function`, for the message only; never run it). Give processToolCalls' refusal (unreadableArgumentsMessage, lib/services/chat-message/tool-execution.service.ts) a sentence for a call with no readable name that states the expected shape. A tag whose body does not begin with `{` or `[` stays prose and is not refused, because `<tool>` and `<call>` are ordinary words. Check that callsCanBeActedOn, allArgumentsUnreadable and dropRejectionsOfSilentTurn treat the new call as unreadable. Tests that must fail first: in lib/tools/__tests__/simple-json-parser.test.ts, `<tool_call>{"arguments":{"query":"x"}}</tool_call>`, `{"name":42,...}` and an unreadable object whose name does not come first each give one marked call (this replaces the two cases that assert [] for a missing and a non-string name; keep 'this is not json at all' as []); in text-tool-loop.service.test.ts, such a reply runs no tool and the continuation carries the refusal. Then remove the limit from the S12.P38 entry in section 9 of docs/developer/features/refactor-5-1-replies-and-tool-loops.md and check that the invalid-JSON section of help/connection-profiles.md is true.

2. **L410** (#1335) (a fault; its test fails first, and it gets an issue). From S12.P38. In readTextCalls / runTextToolPass (lib/services/chat-message/text-tool-loop.service.ts), for the provider-text-markers strategy: when the reply holds a whole closed block that `strip` takes out but `parse` answers no call, answer it as one `argumentsUnreadable` call with a neutral name, so that the model is told it did not run and is asked again within the round limit. An opening tag alone in prose is not a call. First check a Simple JSON turn: for a provider whose markers are the XML set, a closed `<tool_call>{json}</tool_call>` also matches hasAnyXMLToolMarkers and parses to nothing there; the first pass must neither refuse nor strip it, but leave it to the Simple JSON pass (responseAnswered in provider-failover.service.ts reads in the same order and needs the same rule). Tests that must fail first, in text-tool-loop.service.test.ts with the real plugin-sdk hooks: a finished reply `<tool_use>{"name":"search","input":{"query":"a "b" c"}}</tool_use>` runs no tool and the continuation carries the refusal; and, through runTurnTextToolPasses in turn-tools.test.ts, a Simple JSON turn whose reply holds a closed `<tool_call>` runs the call once. Update the known limit in the S12.P38 entry of section 9, and note there that S12.P28 must keep the rule.

3. **L411** (#1336) (a fault; its test fails first, and it gets an issue). From S12.P38. Allow one more try after a filtered reply that held calls, and then stop. Put the rule in one function beside cutOffToolResults in lib/services/chat-message/requested-tool-calls.ts (for example, whether a loop may ask again, given the cause and how many filtered replies in a row it has had), and use it in runNativeToolLoop, runTextToolPass, runToolLoopCore, processHelpResponse and the Carina loop. When it says no, the loop ends with the prose it has; in the Salon a silent turn then goes through dropRejectionsOfSilentTurn to the refusal failover as now. The output-limit and no-finish-reason causes keep their present round limit. Also decide what happens to the prose of the filtered tries: two tries that open with the same prose must not leave it twice in the saved reply. Tests that must fail first: in native-tool-loop.service.test.ts and text-tool-loop.service.test.ts, a provider that answers every request with content_filter and a call is asked at most twice in all, and prose repeated by the second try is saved once; one case each for the core, the help chat and Carina. Replace the known limit in the S12.P38 entry of section 9, and say in the S12.P25, S12.P28 and S12.P29 entries that the rule must be kept.

4. **L412** (#1337) (a fault; its test fails first, and it gets an issue). From S12.P38. In readRequestedToolCalls (lib/services/chat-message/requested-tool-calls.ts), when the finish reason is MALFORMED_FUNCTION_CALL and the response holds no call, answer one call marked `argumentsUnreadable`, so that every native loop refuses it and asks again within its limit. Use the tool's name when Google's `finishMessage` shows it (check that both the streamed and the unstreamed raw response of plugins/dist/qtap-plugin-google/provider.ts carry that field; rebuild the bundle if it must be added), and otherwise a neutral name. The reply holds no functionCall part, so check how the Google plugin threads such a refusal: a function response with no call before it may be refused, in which case the refusal goes as text. A reply with no prose must still count as empty for the recovery (callsCanBeActedOn and dropRejectionsOfSilentTurn already treat 'unreadable' that way). Tests that must fail first: in requested-tool-calls.test.ts, a Google response with text and finishReason MALFORMED_FUNCTION_CALL gives one marked call; in native-tool-loop.service.test.ts, that reply runs no tool and the model is asked again with the refusal. S12.P13's PROVIDER_ENDINGS / endingOf must not hide the reason from this reader. Remove the known limit from section 9 (S12.P38).

5. **L413** (#1338) (a fault; its test fails first, and it gets an issue). From S12.P38. In lib/tools/simple-json-parser.ts: (1) stripUnfinishedSimpleJson takes out the closed blocks, then cuts from the first opening tag that has no closing tag, before stripSimpleJsonMarkers can remove that tag with its first object. (2) stripSimpleJsonMarkers, for a finished reply with an unclosed tag, takes out every call-shaped object that follows the first (the rest of an array with its commas, closing bracket and fence, or bare objects one after the other), and keeps real prose after the last. Only the first call is run, as now. Tests that must fail first, in lib/tools/__tests__/simple-json-parser.test.ts: for the cut-off strip, `She nods. <tool_call>[{"name":"search","arguments":{}},{"name":"whisper","arguments":{"message":"the secret` and the same with two bare objects each give `She nods.`; for the finished strip, `<tool_call>[{...},{...}]` and two bare objects, both whole and with no closing tag, leave nothing of the second call, while prose after a single whole call is still kept. Add a case through stripBrokenReplyMarkers. Then check that docs/CHANGELOG.md (the S12.P38 lines on broken-off replies and on a call written in a list) and docs/developer/rules/tools-and-consoles.md are true as written.

6. **L414** (#1339) (a fault; its test fails first, and it gets an issue). From S12.P38. In attemptHardErrorFailover (lib/services/chat-message/provider-failover.service.ts), after the same-profile retry of a garbled stream, decide by whether prose is left in state.fullResponse and not by state.hasStartedStreaming; `partialKept` already covers a retry that broke off after prose. Check that what the client was shown of the dropped call is cleared or replaced when a stand-in streams after it, as in the walk over an empty reply. Say in the comment what a retry that sent only white space now does. The check at the top of the function, for the first stream, stays. Test that must fail first, in provider-failover-chain.test.ts: a garbled first stream, then a same-profile retry in Simple JSON mode that yields only a `<tool_call>` and ends with content_filter, then an understudy that answers: the understudy is called and the turn is recovered. Add a case showing that a retry that broke off after prose still stops the walk.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S12.P43 Cases left by S12.P39, S12.P38

Flags: B. Closes L415. Needs S12.P39, S12.P38.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L415** (a fault; its test fails first, and it gets an issue). From S12.P39. A blank Carina answer is never posted (runCarinaQuery refuses an empty answer), but a stored one can become blank later. Search and replace rewrites staff lines and allows an empty replacement (planMessageReplacement in lib/search-replace/message-plan.ts; replaceText has no minimum in server/routes/v1/search-replace/route.ts), and PUT /api/v1/messages/[id] accepts text that is only spaces. loadPriorCarinaExchanges (lib/services/carina/carina.service.ts) then replays an assistant message with no words in every later question to that answerer in the chat, which a provider can refuse. Fix: in loadPriorCarinaExchanges, skip a row for which isSilentReply (lib/chat/context/turn-history.ts) is true, and leave out its question as well, so that the replay stays in question and answer pairs and `exchanges: priorExchanges.length / 2` stays right; log the count at debug. Add Carina to the rule 'A reply with no words is never sent to a model' in docs/developer/rules/salon-turn.md. Test that must fail first, in lib/services/carina/__tests__/carina.service.test.ts: with three stored exchanges, one whose answer is '' and one whose answer is spaces, the request to streamMessage holds no assistant message with blank content and neither of their questions, and the third exchange is still there in order. S12.P27 moves only the tool loop and the slate, not this loader; its implementer must keep this test passing.

2. From S12.P38. In help/connection-profiles.md, section 'A tool call was rejected because its arguments were not valid JSON', qualify 'It tells the model, which can make the call again.' With Tool format set to Simple JSON, the model is told only when the call begins with the tool's name, as the format asks; otherwise the call is only logged (parseSimpleJsonCalls returns nothing when LEADING_TOOL_NAME does not match). The same is true of a broken call written in a provider's own text markup, which the S12.P38 outcome lists under 'Known limits'. Say in plain words that in these cases the call is dropped and the model is not told. Documentation only, no code change.

3. From S12.P39. Records only, no code change. (1) In docs/CHANGELOG.md, in the S12.P39 entry about a Simple JSON reply cut off inside the opening tag of a tool call, add that a Salon reply holding nothing but such a scrap now counts as an empty reply: it goes to attemptEmptyResponseRecovery, so the model is asked again or the person sees the empty-reply notice, where the scrap was saved before. (2) Add the same fact to the L330 bullet of the S12.P39 outcome in docs/developer/features/refactor-5-1-replies-and-tool-loops.md. (3) In the changelog entry of the same row about the kinds of OpenRouter errors, add a missing model (HTTP 404) to the listed kinds, and say that the profile's fallback can then be tried.

4. From S12.P39. In docs/developer/rules/salon-turn.md, in the bullet 'An error inside an HTTP 200 answer is thrown', correct the sentence 'Neither the message nor the log holds the body, which can quote the prompt (metadata.flagged_input)'. It is true only of a body that holds OpenRouter's own `error` value. For an HTTP error status, failureOfResponse (plugins/dist/qtap-plugin-openrouter/api-error.ts) calls errorFromWire(wire || body), so a body that is not JSON, or is JSON with no `error`, is quoted in the message as it is. Say both cases, as the function's own comment does in part, and make that comment name the second case (JSON with no `error`) too. No behaviour changes; if the comment is edited, run npm run build:plugins and commit the bundle if it changed.

5. From S12.P39. In packages/plugin-sdk/src/runtime/providers/embedding-client.ts, delete the local function retryAfterMs(response) and use retryAfterMsFrom(response.headers) from ../errors in embed()'s fail(). The copy does not read `retry-after-ms`, which the shared reader does and the SDK's README and the plugin developer guide describe. Today the host only logs the value, so no user meets the difference. Test first, in __tests__/unit/plugins/embedding-client.test.ts: a 429 with `retry-after-ms: 250` and `retry-after: 9` rejects with retryAfterMs 250; the existing 7000 cases stay. Bump the SDK's version (a patch, or part of 1.3.0 if S12.P23 has landed unreleased) and rebuild the bundles and the lent copy with npm run build:plugins. S12.P23 does not own this: embedding calls are a non-goal of the spec (section 3).

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

### S12.P44 Cases left by S12.P38, S12.P39

Flags: B. Closes L431, L432, L433. Needs S12.P38, S12.P39.

These are cases that rows already landed left behind, found by their own reports, their second readers and the audit of the landed commits. Each is checked against the code as it now is before anything changes: one that a later row has since settled is recorded as settled, with the row.

1. **L431** (a fault; its test fails first, and it gets an issue). From S12.P38. In lib/services/chat-message/requested-tool-calls.ts, take the predicate out of dropRejectionsOfSilentTurn (a non-empty list in which every row's `rejected` is 'refused' or 'unreadable') as one exported function, and use it there and in keepToolRowsAlone (lib/services/chat-message/primary-stream.service.ts). When it holds, keepToolRowsAlone logs at debug and returns without saving rows or calling markMailAlertsDelivered. Rows of calls cut off at a limit ('no-finish-reason' and the output-limit cause) are still kept, as on the normal path. Test that must fail first, in __tests__/unit/lib/services/chat-message/primary-stream.service.test.ts beside the case for tool rows kept without prose: with no prose and only 'refused' and 'unreadable' rows, preservePartialOnError saves no tool message and does not mark the mail alerts as delivered. Add cases showing that one row of a tool that ran, or one call cut off at a limit, still keeps the rows. S12.P29 must keep the test passing.

2. **L432** (a fault; its test fails first, and it gets an issue). From S12.P39. In lib/tools/legacy/text-block-parser.ts, when findUnfinishedTextBlock finds nothing, let stripUnfinishedTextBlock also remove a trailing `[[` followed by two or more word characters at the very end of the text, if those letters, in any case, are the start of a name in TEXT_BLOCK_TOOL_NAMES. Keep this in the strip only, so that no call is reported from a guessed name. readRequestedTextBlockCalls (lib/services/chat-message/requested-tool-calls.ts) returns the reply untouched when it finds no call, so have it strip a cut-off reply there too; otherwise the consoles and the help chat keep the scrap. Tests that must fail first: in lib/tools/legacy/__tests__/text-block-parser.test.ts, stripUnfinishedTextBlock removes `[[whis` and keeps `[[Harb`, `[[w` and a `[[whis` that is not at the end; in __tests__/unit/lib/services/chat-message/text-tool-loop.service.test.ts, a Text-block reply ending in `[[whis` with finish reason `length` is saved without it, and the same text in a finished reply is kept; and one case for readRequestedTextBlockCalls. A native turn must not lose such text (S12.P41 item 2, L377).

3. **L433** (a fault; its test fails first, and it gets an issue). From S12.P39. In embed() of createOpenAIStyleEmbeddingProvider (packages/plugin-sdk/src/runtime/providers/embedding-client.ts), read the body of a non-ok answer as `{ error?: unknown } | null`. When it holds an `error` with words, use them through errorInAnswer; otherwise use response.statusText, or `HTTP <status>` when that is empty, and not errorInAnswer's 'gave no details' sentence. Keep passing response.status to fail(), so that the code still comes from the HTTP status. Tests that must fail first, in __tests__/unit/plugins/embedding-client.test.ts: a 402 with `{ "error": "Insufficient balance" }` rejects with those words, and a 401 whose body is `null` rejects with the AUTH code and a message that names the provider. Bump the SDK's version if the present one has been published by then, and rebuild the bundles that hold the client (OpenAI, NanoGPT, OpenRouter) with `npm run build:plugins`.

4. From S12.P39. Edit the body of issue #1280. The edit is outward-facing, so it needs the owner's agreement. In 'How to verify', replace the last sentence with: in a finished reply, prose after a whole tag, as in "She typed <call> into the old terminal", stays; in a cut-off reply, everything from an opening tag that never closed is removed, because it cannot be told from half a call. In 'Fix site', the Simple JSON strategy is now in lib/services/chat-message/text-tool-strategies.ts, not turn-tools.service.ts. No code or spec change.

**Tests first:** one failing test for each numbered fault above. **Docs:** a CHANGELOG line for each fault a user could meet; the records and documents the items name.

## 7. Tests and gates

| Gate | File | Fails on | Lands | Empty after |
|---|---|---|---|---|
| Replies are read in one place | `__tests__/unit/lib/llm/reply-ending-chokepoint.test.ts` | a `for await` over `streamMessage(` outside `read-reply.ts`; a finish reason read outside `lib/llm`; `.sendMessage(` outside its three callers | P13, P21 | P29 |
| Model JSON has a schema | `__tests__/unit/lib/llm/model-json-chokepoint.test.ts` | `parseLLMJson*` outside its allowlist | P16 | P22 |
| A ready profile comes from the door | `__tests__/unit/lib/profiles/profile-kernel-chokepoints.test.ts` | `findApiKeyById(` or `createLLMProvider(` under `lib/services`, `lib/llm` or `lib/embedding`, off the allowlist | P12 | P12 |
| One tool loop | `__tests__/unit/lib/services/agent-loop/tool-loop-chokepoint.test.ts` | `processToolCalls(` or a call reader outside the core and its protocols | P25 | P30 |
| One tool contract | `__tests__/unit/lib/tools/define-tool-chokepoint.test.ts` | a name branch in the executor, a handler that validates for itself, a second hand-kept list | P31 | P35 |
| Partial answers are declared | `__tests__/unit/lib/memory/cheap-llm-tasks/cheap-llm-endings.test.ts` | a task passing `partial` that is not in `PARTIAL_ANSWER_TASKS`, or with another condition than the table gives; a table entry no task uses | P17 | P18 |

- Each gate strips comments through `__tests__/helpers/source-tree.ts`, holds its baseline in the test, and fails on a baseline entry that no longer occurs. Each has a planted case. Where S17.P5's `defineFence` has landed, the gate is written on it; S17.P5 converts those that landed before. Each gets a row in the gates table of `workflow.md`.
- Existing gates that must keep passing: `tool-permit-chokepoint`, `no-silent-loop-chokepoint`, `thinking-blocks-chokepoint`, `stream-frames-chokepoint`, `response-streams-stoppable`, the plugin stream-parity suites and the layering test. No phase adds an entry to `architecture/baseline.json`.
- A mocked provider in these tests ends the way the real one does: it yields a final chunk with a raw response in that provider's shape, or none. A mock that throws where the provider would end quietly tests a path that does not happen.
- Live checks on V4test, each of which may be deferred: P8 (a room with LLM logging off reaches its token cap), P15 (a profile with a very small output limit shows the notice in the Salon, a console, the help chat and Carina), P24 (Stop during a long reply ends the provider's connection), P29 (as in its entry).

## 8. Decisions

**The owner's, 2026-12-28.** D1 (commits, and the stops for P8 and P29), D2 (scope: the SDK, the plugins and `web/` callers are in), D3 (an issue per item), D4 (change the defaults), D5 (rooms run in the server process, which is why a tool declares no process), D6 (a failed read throws, which P8 and P36 rely on), D8 (the rule this spec builds), D12 (order).

**The owner's, 2026-12-31.** A Stop during request-limit recovery keeps the words already on screen, as the help page promises for every Stop; only a Stop before the first word files nothing. This overrules the first sentence of P6 as it was written ("a Stop files nothing").

**Settled in this spec.** Each can be overruled before the phase named.

| Choice | Reason | Overrule before |
|---|---|---|
| The cut-off notice is live, as the present one is, and is not stored on the message | A stored one needs a column on messages, and the reply itself shows where it breaks off | P15 |
| A reply refused partway, with some text, is kept and gets a notice that the provider stopped it | The text is the character's; dropping it loses more than it saves | P15 |
| Titles and the memory recap accept a partial answer. Memory extraction accepts the whole items of one, on the last attempt only. No other background task does | A short title or a shorter recap still does its job, and finished memories are whole in themselves; anything else that is stored or acted on is not | P17 |
| A cut-off background answer is tried once more with twice the room, then on the stand-ins, then by the job | The same request at the same limit would be cut off again | P17 |
| A stretch that can never be read whole is halved, and at the smallest size its whole items are kept and it is marked read | Otherwise one long turn stops a chat's memories for good | P37 |
| A chat whose classification keeps failing is asked about less and less often: 10 minutes after the first failed job, twice as long after each one, at most 24 hours. While the last ten chats classified all failed, the scan tries the chats with failures one at a time, in turn; a chat without failures is never held back (during the run, 2026-12-31) | An unknown stores nothing, so the ten-minute scan would ask about a text a provider refuses, or with an expired key, 432 times a day and never stop | P7 |
| Evidence of danger stands however untidy the rest of the answer is; an unknown replaces only an answer that would read as clear (during the run, 2026-12-31) | A dangerous verdict with a wrong field or an odd ending is still one, and was taken as one before | P7 |
| An unknown classification stores nothing and does not hold up a turn or a picture | A failed check is not evidence; the pre-screen is an opt-in extra and the provider still judges | P7 |
| Auto-Configure never writes the Uncensored mark to a saved profile, and fills sampling only where it is empty or still at the form's starting value (the owner's ruling, 2027-01-01: new profiles are saved with the starting values, so "empty" alone would keep them on most profiles) | The mark decides where refused content is sent. In the editor the person sees the suggestion before saving | P10 |
| Inline Brahma that is stopped posts nothing. One that runs out of turns is reported by Prospero, without the tool results | Raw query rows are for an operator, never for a scene; custom-tool research already has this rule | P3 |
| A cut-off Carina or inline Brahma answer is posted, with a notice to whoever asked | It is a character's reply under D8 | P15 |
| A researched custom tool refuses a cut-off answer | Nobody reads it before it is posted, picks an outcome or is filed | P25 |
| The Salon's loops join the one core, last, behind recorded turns | Every rule so far had to be fixed once per loop; leaving out the most used one keeps that going | P28 |
| Run usage has its own table in the main database, kept 35 days and included in backups | The log is optional and lives in another database; a deleted room must still count toward the day | P8 |
| A room whose use cannot be counted is paused. Until P8 that includes every room with a token, spending or daily limit while LLM logging is off | A limit that cannot be checked is not a limit | P36 |
| An API key that is switched off is not used by anything, and a call that needs it says so by name | The switch would otherwise do nothing; the person turned the key off | P12 |
| A plugin tool has five minutes, the same for all | Bundled tools limit themselves well below that; a per-plugin setting can follow if someone needs it | P9 |
| Summon goes on without a file it cannot read, and says so | The person may have given ten; the note lets them stop and fix it | P11 |
| A missing finish reason from DeepSeek, NanoGPT, Z.AI or a generic server means nothing | Some of those servers never state one, and a false notice on every reply would teach people to ignore it | P14 |
| Auto-Configure's clean-up call is deleted | It asked a second model to find settings in an answer that held none; the next candidate is a better second try | P21 |
| SDK 1.3.0 is additive, contract 1 | An older plugin works unchanged, because the host works the ending out | P23 |
| `ReplyEnding` has no "failed" kind: a failure is thrown | Every caller already handles a throw, and the fallback chain starts from one | P13 |

**The owner's, 2027-01-01 (S12.P9, #1685).** The limit on a plugin's listing of its tools is 30 seconds for a reply, over all three listing calls, and the plugin's work is left running: a slow healthy MCP server, which connects and lists inside that call for up to 240 seconds by setting, loses its tools for the first reply or so and has them afterwards. The other choices were five minutes (no healthy server is dropped, and a stuck plugin costs each reply up to five minutes) and a limit each plugin declares (a change to the SDK's contract).

## 9. Outcome

### S12.P1 — 2026-12-28

L218 was reproduced in all its forms and is fixed. Nothing was struck.

Landed as planned: `parseToolInput(schema, name, raw)` (`lib/tools/parse-tool-input.ts`), and a table in `doc-edit-handler.ts` whose 26 entries hold the schema. A handler can be reached only through the parse, so `?? input` and `as never` are gone. A refusal names up to five fields.

The 26 schemas were read against their handlers. Widened, because the handler took the form on purpose and the schema refused it:

- `doc_move_folder`: the scopes `project` and `general`.
- `doc_write_blob`: `original_filename` and `mime_type` may be left out; the store takes the name from the path and the type from its extension.
- `doc_read_file`: an `offset` of 0 is the first line.
- `doc_insert_text`: an empty `before` or `after` is not a place, so one place beside two blanks is accepted.

Narrowed: `doc_write_file` requires `content`. `z.unknown()` accepts a missing key, and a `.json` file then got nothing useful written to it. A `null` given as the content of a `.json` file is still written.

Departures:

- An empty string given for an optional field whose schema refuses it is dropped as a `null` is. The plan named only `null`. Such calls ran before, on the raw arguments, and would now have been refused.
- `self_inventory` had the same fallback (`parsed ?? input`) and goes through the door too. S12.P34 still converts it.
- Two definitions sent with a tool list changed with their schemas (`doc_move_folder`, `doc_write_blob`), and with them two snapshots. Neither tool is offered to a model.
- A gate came early: `__tests__/unit/lib/tools/parse-tool-input.test.ts` fails on a parse that falls back to the raw arguments. The gate of P31 covers more and can replace it.

Settled by S12.P38: a `limit` or `max_results` of 0, which the handlers took for "not given" and the schemas refused after this row, counts as the field left out again.

Left for P31: `computedToolEffect` parses the raw arguments, blanks included, so `doc_open_document` with `create: null` counts as a write when its effect is judged. That is the stricter reading, as before. The `validate*Input` functions stay until P32, as planned.

### S12.P2 — 2026-12-28

L223, L229 and L248 were reproduced and are fixed. Nothing was struck.

Landed as planned: `textToolCallCutOff` in `requested-tool-calls.ts`, asked by `runTextToolPass` for every reply; a cut-off batch answered with `cutOffToolResults` in the strategy's framing, within the round limit; Anthropic's `content` blocks in `findIncompleteToolCalls`; `model_context_window_exceeded` as a limit; `submitFinalResponseText` in its own module, used at both places in `runNativeToolLoop` and in the help chat.

Departures and choices:

- The core and the help chat ask through `readRequestedTextBlockCalls`, which returns the calls, `cutOff` and the prose, so the text-block branch is not written twice. P25's port can take it over.
- That reader does not ask `hasTextBlockMarkers` first, as the consoles and the help chat used to. The check missed a tag with a comma, a hyphen or a period in a parameter, so those surfaces now run a finished call that they ignored before. The Salon kept the check, and with it the fault, until S12.P38.
- `textToolCallCutOff` also condemns a reply whose stream closed early, as §5.7 says, with a table of the providers that always give a reason (`closedBeforeFinishing`, `lib/llm/extract-finish-reason.ts`). It counts a missing raw response, which is what the OpenAI and Grok placeholder and a cut Ollama stream leave. It is the first group of `PROVIDER_ENDINGS`; P13 replaces it. `endedWithoutFinishReason` and the notice are unchanged until P14.
- Every call in an Anthropic message with no `stop_reason` is refused, the finished ones included.
- The half-written text block is also reported to the model, as a half-written native call is, also when the opening marker itself was cut.
- An unclosed marker is stripped only from a reply that was cut off or stopped. In a finished reply everything after the marker is prose, and stripping it would lose the text. A marker with no parameters counts only under a tool's own name, so a wiki link is not taken for a call. A stopped console or help reply loses it too.
- The fixture of `text-tool-loop.service.test.ts` named Google, which always states a reason, on replies with none. It now names a generic server.

Left for later rows:

- A half-written Simple JSON call still ran when a server that may omit its reason gave none. Settled by S12.P38. A whole call after which the connection closed still runs with such a server: nothing in the reply shows the cut.
- A Simple JSON call in a reply that a provider's filter ended partway (`content_filter`) was still repaired and run. Settled by S12.P38: a `refused` ending condemns the calls.
- `makePreservePartialOnError` saved the partial reply of a failed first stream with its tool markers in it, in every text format. Settled by S12.P38.

### S12.P4 — 2026-12-28

L222 and L242 were reproduced and are fixed. Nothing was struck. That a provider refuses an empty message was not tested against a live one; the test shows that none is sent.

Landed as planned: `replayStoredHistory` in `lib/services/console-engine/replayed-history.ts`, used by the console engine and the help chat. The help chat runs the calls sent beside `submit_final_response`, saves their rows, and then shows and saves the answer.

Departures and choices:

- The help chat's nudge to a model that repeats a call also sent an empty assistant message when the repeat was silent. It no longer does.
- A run or a save of those calls that throws is logged, and the answer is kept. `runToolLoopCore` loses the answer there; P26 must keep the help chat's rule.
- `runToolLoopCore` shows the answer before it runs the calls beside it. The help chat shows it after, as planned. P26 has to keep one of the two orders.
- `done.toolsExecuted` is true when only calls beside the answer ran.
- A gate was added: a fence in `replayed-history.test.ts` fails on a `role: 'tool'` message built outside `tool-call-threading.ts`.

Left for later rows: an empty assistant message can still be sent inside one turn, by the nudge in `runToolLoopCore`, by the forced final pass in `native-tool-loop.service.ts`, and by `buildAssistantToolCallMessage` when no call has an id and the reply had no prose (text-block tools, the help chat included). P25's `thread` is the place for the rule. Settled by S12.P42 in `tool-call-threading.ts`; `thread` must keep it.

### S12.P5 — 2026-12-28

L220 was reproduced and is fixed, and so is the plugin half of L226. Nothing was struck. The shape of OpenRouter's error is taken from its public documentation, not from a recorded exchange.

Landed as planned: a top-level `error` on a stream event, finish reason `error`, and an `error` in a 200 body throw. The one reader is `failureInAnswer` (`plugins/dist/qtap-plugin-openrouter/api-error.ts`). An Ollama stream that ends with no `done` line sends a closing chunk with a null finish reason, the held text, the tool calls and the usage. A stream with no token counts claims none.

Departures and choices:

- An `error` on the choice itself is read too.
- Not every error gets a code. A 400, a 402 or a word the plugin does not know is thrown as a plain error with the words an HTTP error has, because a code would keep the host from reading a prompt that was too long or an account that has run out. A 404 is `MODEL_NOT_FOUND`.
- The message quotes the upstream's own error, up to 300 characters, and never `metadata.flagged_input`, which holds the prompt.
- OpenRouter's image provider uses the same door. An error beside some prose was taken there for the model declining, and sent to the Concierge.
- `cutOffEvidence` (`lib/llm/logged-send.ts`) told a cut Ollama answer by its missing final chunk. The chunk now comes, so it asks for Ollama's finish reason instead. P13 replaces it.
- A whole tool call from an Ollama stream that closed early is now run, as one from OpenRouter or llama.cpp is. Before, it was lost. Such a reply still gets no notice until P14.

Left for P13: finish reason `error` from a provider on the SDK's shared base class is still taken for an ending.

### S12.P36 — 2026-12-28

L221 was reproduced, with LLM logging off and with a degraded logs database, and is fixed. Nothing was struck.

Landed as planned: with logging off, a room with a token limit or a spending limit, and every room while a daily token budget is set, is paused with `budget:usage_unreadable` before any model is called. The three sums throw when they cannot read. A sum that fails after the turn pauses the run, and the reply and the turn count are kept.

Departures and choices:

- **A read that fails before the turn is not retried.** §5.9 and the phase say that the job is, but `enqueueAutonomousRoomTurn` gives a turn job one attempt, because a retry would also repeat a paid turn. The handler throws, as planned, and `reconcileFailedAutonomousTurn` pauses the room with the failure's own words (`turn_failed:`). No model is called. P8 has the same sentence and should not count on a retry.
- For a room with a token or a spending limit, the run's token sum is also tried before the turn. The plan named only the daily sum there, but a degraded logs database stays so until a restart, and each Resume or scheduled start would have spent one more uncounted turn.
- `getInstanceSettingsOrThrow({ require })` came early, in the form S1.P5 plans, because the lenient reader's defaults hold no daily budget. The handler requires `autonomousRoomSettings`. It does not require `llmLoggingSettings`: a damaged value reads as "on" for the writer of the log too, so the rows are there.
- After the turn, a room limited only by turns or time whose token sum fails keeps the count it had, with a warning. A Pause or Stop pressed during the turn is not written over.
- The pause moves a cron slot that came due during the run on to the next one, as the other budget pauses do. Otherwise the schedule would begin a new run over the paused one at once.
- The repository test is `llm-logs-null-filters.repository.test.ts`, on real SQLite. The file the plan names does not exist.

Left for P8: a price lookup that fails counts a model as unpriced, at $0, as a model without a price does. The help sentences that P8 removes are in three pages: `autonomous-rooms.md`, `system-llm-logs.md` and `chat-settings-ai-services.md`.

### S12.P39 — 2026-12-28

L330 to L334 were reproduced and are fixed. L329 was already reproduced and fixed by S12.P38 (its item 6 asks for the two together), so this row changed nothing in `text-block-parser.ts`.

Landed as planned:

- **L330.** `stripUnfinishedSimpleJson` (`lib/tools/simple-json-parser.ts`) also takes out a tag that is itself cut, opening or closing, from two letters on, so `<` and `<t` stay. `runTextToolPass` now asks for it as well when a cut-off reply holds no whole opening tag; it returned before that step. A whole opening tag is cut with whatever follows it, as S12.P38 decided and wrote down below. This row had first kept prose after such a tag, because `<tool>` and `<call>` are ordinary words; that exemption was dropped, since such words cannot be told from half a call in another shape. A generic server that gives no finish reason condemns nothing, so there the scrap stays.
- **L331.** `replayStoredHistory` takes the answering `seat`. The help chat passes it when the chat has more than one seat, counting any that is no longer active. The operator's rows and the tool results carry no name.
- **L332.** `isSilentReply` and the filter in `turnHistoryRows`. A stored row of this kind is, for example, a Courier turn that waits for its answer. That a provider refuses the request was not tested against a live one.
- **L333.** `failureOfResponse` (`qtap-plugin-openrouter/api-error.ts`), used by both chat calls and by the image provider, whose own reader is gone.
- **L334.** The embedding client, SDK 1.2.3. No code in the host asks for a batch, so the count check protects plugin authors only.

Departures and choices:

- The HTTP status stands in also where the body gives its code as a word (`401`, `invalid_api_key`), and the message shows both. Otherwise such an error would lose the status the host reads.
- A seat whose character cannot be read is called `[Character]`, as in the background transcripts. With no name its line would read as the operator's.
- Own rows are sent as they were spoken, without the `[Name]` that the Salon puts on them for some providers.
- The recorded fixture `http-error.json` and three assertions that held the old wording changed.

Left for S12.P40 item 2 (L336): an HTTP 408 or 5xx whose words say that the prompt was too long is now `NETWORK`, like the same error inside a 200, so the too-long recovery does not see it. The words were read before. Its fix in `errorFromWire` covers both.

### S12.P37 — 2026-12-28

L219 was reproduced, for a turn and for both fold passes, and is fixed. Nothing was struck.

Landed as planned: `truncated` on `parseLLMJsonDetailed`; drafts and `whole` from the three parsers; the stated refusal handed to the parser; `wasLost` counting an answer that is not whole; the halving of a fold slice down to one turn, which keeps its whole items, is marked read and is logged.

Departures and choices:

- **An empty body counts too when the task then fails.** When a route answers with an empty body and the uncensored route after it is empty as well, or fails with an error such as a rejected key, the executor throws and the parser is never asked, so the plan's rule would not have reached it. The same goes for a stand-in that comes back empty after the first route failed. The result says `unanswered` in all of these, unless one of the routes stated a refusal, in its finish reason or in its error, or the task timed out, which stays a timeout. P17's `empty` loss replaces the flag.
- **An unescaped quote in a string does not make a list look cut off.** The scan behind `truncated` and `finishedItemsOf` takes a quote for the start or end of a string only where a key or value may begin or end, as `jsonrepair` does, so a whole list with an inch mark in it keeps all its items.
- **A limit on the halving.** A run halves at most 12 times (`FOLD_MAX_HALVINGS_PER_JOB`) and leaves the rest to the next fold or catch-up. The plan had none, and a model that never answers in the right shape would have made one job read a slice of 60 lines up to 119 times. The run has always read something by then, so the backlog shrinks.
- **One turn** is a user's line and what follows it, so that a reply is not read without the line it answers. A stretch with no user's line, as in an autonomous room, is parted between any two lines.
- An answer that is not whole is not asked again within the same attempt, as a call that timed out is. It costs each call once per attempt of the job.
- **The last attempt of a turn's job completes.** When its answers were only not whole, it keeps the whole items, marks the turn read and logs a warning, as a fold does with its single turn. The plan left open whether it fails. If it failed, its buffered cursor write would be dropped. A bad shape or a low output limit lasts, so in an autonomous room, whose jobs have no lower bound but the cursor, every speaker's job would then read the room from its start and form the same memories again. A Carina answer's job goes the same way. After a timeout the last attempt still fails, as before.
- Until the first of such jobs has had its last attempt, about three minutes, the jobs of the room's next lines read from the same cursor and admit nothing. After that each reads its own line.
- A fold's dry run keeps the whole items and goes on without halving. Its finds are booked as it goes, so a second reading would count them twice.
- An object without its list counts as an answer only when it is one of the pass's items. `{"memories": [...]}` and `{}` are not whole.
- `finishedItemsOf` (`lib/llm/llm-json.ts`) gives a cut-off list without the item it broke off in. P16's `wholeItems` can use it.
- The help page does not advise raising Max Tokens. The form's box writes `parameters.max_tokens`, and extraction's budget is `resolveMaxTokens` of the chat's profile, which reads the `maxTokens` column and then the model class. The page names Auto-Configure, which sets the class, and the column too when it is run on a stored profile through its route.
- P18 folds `PassResult.notWhole`, beside `timedOut`, into `lost`. It must keep the two apart on a turn's last attempt: only a timeout fails the job there.
- `BACKGROUND_JOBS_CHILD.md` is updated too. The phase named only `memory.md`, but that page said that no unparseable answer fails a job.

Left as they were: a call that failed for another reason (a provider error, no key), with no empty answer from any route, still counts as a finished pass, as §5.2 says of `failed` and `no-route`.

**High-severity items and early guards.** L218, L222 and L223 (P1, P4, P2) and L220 (P5) need nothing built. L219 and L221 were behind larger phases and were split: P37 and P36 are the guards, and P18 and P8 keep the rest. No high item of this spec waits for a foundation.

### S12.P38 — 2026-12-28

L323 to L328 were reproduced and are fixed. Nothing was struck. L329, which S12.P39 item 1 lists, was reproduced and fixed here too, because item 6 asks for the two together; S12.P39 finds it done.

Landed:

- **L323.** `zeroAsLeftOut` (`lib/tools/llm-number.ts`) on `limit` and `max_results`, and on the `level` of the two heading tools, which has the same shape. Negative numbers are still refused. The definitions sent to providers are unchanged.
- **L324.** `ParsedSimpleJsonCall.truncated`, read by `textToolCallCutOff` when the reply gave no finish reason.
- **L325.** The cause `'refused'`, for native and text calls, in every loop. The OpenRouter and llama.cpp plugins wrote `tool_calls` over any reason but `length` when a reply held calls, so the host never saw a filter there; now only a plain `stop` is written over.
- **L326.** `stripBrokenReplyMarkers` in `text-tool-strategies.ts`, where the turn's text strategies now live, so that the passes and the partial save share them. With no prose left, only the TOOL rows are saved, also after a silent native call. `callSubstitute` strips a stand-in's kept partial too, because after an empty first answer the finalizer saves that text as it stands; with no prose left the turn closes as empty.
- **L327.** The plugin marks the block `input_unreadable`. The host marks the call `argumentsUnreadable` and `processToolCalls` refuses it. The OpenAI-shaped providers get the same: their parser skips such a call, and the host now adds it back in a finished reply too.
  A finished Simple JSON call that no tier can read is answered in the same way, if its body names the tool first.
- **L328 and L329.** One pattern for a text block's opening tag, with no text that can be read in two ways.

Departures:

- S12.P37 has not landed, so there is no `truncated` on `parseLLMJsonDetailed` to read. The parser asks its own brace walk (`findBalancedBraceEnd`), which already served its third tier and the strip. The walk now reads curly quotes, and no longer takes an apostrophe outside a string for a quote. When P37 lands, its answer can take the walk's place.
- A Simple JSON call with its closing tag is not half-written, even when a brace is missing before the tag: the model had finished the call. It runs as before.
- `textToolCallCutOff` takes a function that says whether the text ends inside a call, in place of the text, because the two protocols answer that differently.
- The partial save passes the turn's whisper context (`toolWhisperContextFor`, shared with the finalizer and the tools-only close). Without it, the results of `search` and of vault reads beside a broken-off reply were saved for the whole room to read. This has no ledger id.
- In a native turn an open `[[…]]` in a broken-off reply is kept, as S12.P41 item 2 will have it for cut-off ones. The changelog, the help page and the rules file say so.
- `stripUnfinishedSimpleJson` cuts a broken-off or cut-off Simple JSON reply from an opening tag that never closed, whatever follows it: half an object in a code fence or an array, or nothing. Prose after such a tag is lost in those replies only. This does the bare tag of S12.P39 item 2. A tag that is itself cut (`<tool_ca`) stays with that item, and goes into the same function (done there).
- `stripSimpleJsonMarkers` now also takes out a whole call in a code fence or an array with no closing tag. The parser ran such a call, and its marker stayed in the saved reply.
- A `\"` also closes a plainly quoted value where a plainly quoted parameter follows (`to="Ada\" message="Meet me"`). The first form of the shared pattern no longer read such a tag, which the old one did; it now reads both values rightly.
- A silent turn whose only tool rows are filtered or unreadable calls drops them after its loops (`dropRejectionsOfSilentTurn`, called by `runTurnTextToolPasses`), so the empty-response recovery and the refusal failover run as before this row. The recovery reads a stand-in's reply by the same rule (`responseAnswered`, `callsCanBeActedOn`): a retry, an understudy or a chain stand-in whose reply is only such calls is empty, its text is taken out, and the next profile is asked. A stand-in's only call that was cut off at the output limit now counts as an answer, half-written or not, because the loop tells the model to write less. S12.P28 and S12.P29 must keep all of that. Rows of calls cut off at a limit, or with no reason given, stay and close the turn as tools-only, as before: the first kind tells the person what to change.
- `requested-tool-calls.test.ts` asserted that a finished reply's broken call is passed over in silence. That was the fault, and the assertion changed. One recorded Anthropic fixture gained the mark.
- The S12.P2 changelog entry is left as it is. The exception for a whole call from a server that gives no reason is in this row's entry and in `help/connection-profiles.md`.

The limits recorded here (a Simple JSON call that does not name its tool first, a broken call in a provider's own markup, the retries of a filtered reply, Gemini's `MALFORMED_FUNCTION_CALL`) were settled by S12.P42.

### S12.P40 — 2026-12-28

L335 (#1312) and L336 (#1313) were reproduced and are fixed. Nothing was struck.

Landed:

- **L335.** An `error` event in an OpenAI or Grok stream throws through `failedResponseError`, which now takes the error's code and message in place of a response. No other plugin reads a Responses stream. The test sends the events through the real SDK's reader, as `data:` lines with no `event:` line.
- **L336.** The rule is in the plugin, at the one place where `errorFromWire` gives a code (`kindOf` replaces the two, and is told whether the words name a size limit). It covers errors inside a 200 and HTTP statuses, streamed or not, and an error with neither a code nor a message.
- The words are read in the whole of the error: its code, type, message and every metadata field, with JSON in a string opened. Only a part is quoted, as before. When the deciding words are not in that part, an excerpt of up to 60 characters before them and 120 after is added to the message, because the host reads the message.
- **Item 3.** S13.P30 had already changed the import case to follow what `fs.mkdtemp` returns. What was left is done: the spy is restored in a `finally`. With the case broken on purpose, the export case after it failed too before the change, and passes now.

Departures and choices:

- The plugin has its own list of size wordings, because a plugin does not import the host's code. Each of its patterns keeps to one sentence, or to a short stretch of one line: it is searched for in a whole upstream answer, where a loose pattern such as `token…limit` would match a page. `findSizeLimit` is the only reader of the list. The host's two pattern lists are exported (`lib/llm/errors.ts`) so that a test can hold the lists together.
- The host's patterns are loose, so they know every form of a word; the plugin's first ones knew "exceeds" and not "exceeded", and "token limit" and not `token_limit_exceeded`. Now a word that upstreams inflect is spelled once, with all its forms (`EXCEED`, `LIMIT`, `TOKEN`, `INPUT` and so on), and the patterns are built from those. `findSizeLimit` reads a joined name (`token_limit_exceeded`, `TokenLimitExceeded`) as the words in it, and tests the exceptions on the same text, so `daily_token_limit_exceeded` stays `NETWORK`. The words of a joined name are added to the message in brackets, because the host knows some of them only as words. An S12.P39 test of a message with `context_length_exceeded` was changed for that.
- Words that say "too often" (`rate limit`, `tokens per min`) anywhere in the error rule out a size limit, so such a 502 stays `NETWORK`.
- "Too long" and "exceeds the maximum" are also said of a server that was slow or full. The wordings for the input, the content, a picture and a file ask for a statement about size, and a match that names something else is passed over (`limitsSomethingElse`), so "Content generation took too long" with 504 or 408 stays `NETWORK`.
- Besides `flagged_input`, the fields `input`, `messages` and `prompt` are neither read nor quoted, in the message, in the metadata or in a body with no `error` object, at any depth and also in JSON inside a string. Some servers send the request back in their error, and reading all of `raw` would have taken a story's words for a refusal. Text that is not JSON as a whole, such as a sentence with JSON after it or JSON that was cut off, cannot be sorted this way and is read as it stands.
- `metadata.previous_errors` is not read either. By that name it holds what other upstreams said of earlier attempts, which does not say what ended this one. Nothing in the repository confirms that OpenRouter sends the field.
- A refusal is still read before a size limit.

- Beyond the plan: `runPrimaryStream` starts the request-limit recovery only while no prose has been shown. The recovery saves only its own message, so the text on the screen was lost on a reload. This was already so with code 400, and this row would have extended it to the server codes and to the `error` events. The text-tool retry follows the same rule; it would have written a second reply after the first. The refusal of native tools is still recorded, so the next turn uses text tools.

The rules and their gate (`__tests__/unit/plugins/failed-request-doors-fence.test.ts`):

- **An error that says the request was over a size limit is never called a failed upstream.** The fence reads the source of the plugins and the SDK for anything that gives the code `NETWORK`. It found three places. `kindOf` is the door. `contractCodeFor` (`openai-compatible.ts`) and the embedding client give it when the connection failed, so there was no answer to read, and are its two exceptions. An error status from any other plugin gets no code from `errorCodeForStatus`, and the host reads its words.
- **Whether an upstream's words say "over a size limit" is judged in one place on each side.** The fence finds every pattern in `lib`, `server`, the plugins and the SDK that reads text for such words. It found seven places. Two are the judges: `lib/llm/errors.ts`, and `api-error.ts` with `findSizeLimit`. Five ask something else and are its exceptions: `embedding/failure-kind.ts` (the judge of a text to embed), `parseInputTooLarge` in the llama.cpp plugin (reads two numbers, to split a text to embed), `public-error-text.ts` (words that follow a path), and the theme import and the chat upload (the words of our own refusals). Two more fences keep `findSizeLimit` the only reader of `SIZE_LIMIT_PATTERNS`, and fail on a pattern in it that spells an inflected word itself.
- **The two judges agree.** `SIZE_WORDINGS` in `openrouter-text-provider.test.ts` holds 60 wordings. Each must be recovered from with 400, 502 and `server_error` alike, and a pattern of the host that no wording tries fails the test. A grid then tries each of 16 subjects with ten forms of the verb and 17 limits: whatever the host recovers from with 400, the plugin must know with 502. No exception is allowed. Before the change 864 of them were missed. Sixteen more wordings are tried joined with `_`, with `-`, in capitals and as one capitalized word.
- **What replaces a reply runs only while none of it has been shown.** `attemptRequestLimitRecovery` has one caller, which the fence holds; the check in it covers its two replacements. The fallback chain already had its own check.

Left out on purpose: a limit on time, a queue, connections, retries, redirects, a server's memory or processors, spending or a daily, weekly or monthly allowance. The host's loose patterns take some of these for a size limit with code 400 ("Daily token limit reached", "The token service hit its time limit"). With a server's code they stay `NETWORK`, so a stand-in is asked. A test lists ten, and a second grid tries such limits in every form of the verb. "The request would exceed" with nothing after it that names the context, tokens, a size, a length or a limit is left out as well, and so are words that run over from one sentence to the next, except in the few patterns that allow it. So are a count of tokens that "reached" or "hit" a limit, which is said of an allowance ("token limit reached" is known), and a lone "token" with the limit further on, which is often a key. The grids do not hold these forms.

A wording that the host itself does not know, such as "exceeds the context window" or `max_tokens_exceeded`, is not recovered with any code.

### S12.P41 — 2026-12-28

L376 to L379 were reproduced and are fixed. Nothing was struck.

- **L376.** `findUnfinishedTextBlock` answers `finalAnswer` for an unfinished `submit_final_response`: the `response` value as far as it got, unescaped. `unfinishedTextBlockCalls` puts it in the call's `response`, marked `answerCutShort`, and the last-turn branches of `runToolLoopCore` and the help chat keep it through `submittedAnswer` (`submit-final-response.ts`). An answer that holds a `[[link]]` or quotes that are not escaped is read too; the link's `]]` used to hide the open call altogether.
- **L377.** `textToolStrategies` gives the Text-block strategy its two readers of unfinished calls only in a Text-block turn. `stripBrokenReplyMarkers` no longer needs its own exception. A native reply that does write half a text block now keeps it as text, like one that broke off with an error. The failover reads a reply through the same strategies, so in a native turn a filtered reply that holds only half a text block now counts as prose there too, and no other profile is asked for it. S12.P38 had counted it as empty; its test case in `provider-failover-refusal.test.ts` was changed.
- **L378.** A settings read or a sum that fails before the turn pauses the run as it stands, with its own Host notice. The pauses made by `buildResumablePausePatch` move the room's rows of `llm_logs` to the new run id, so both limits go on after Resume. No stored base was needed, so part 2 was not left to S12.P8. The entry of S12.P8 says what it takes over.
- **L379.** `replayStoredHistory` takes silent rows out before the results are aged. Tool steps with prose still count.
- Items 5 and 6: the two changelog sentences were replaced.

Departures and choices:

- The stop paths of the consoles and the help chat lost a half-written final answer in the same way, and a stop is a last turn too. Both now keep it, through `keptOfStoppedTextBlockReply`. A stopped one-time run still keeps nothing, as before.
- A part of an answer never displaces more prose than it holds. `submittedAnswer` keeps longer prose with the part after it, or the prose alone when it already holds the part. A whole submission replaces the prose, as before.
- `budget:usage_unreadable` now also stands for a failed read in a room without limits on use, so its words in `room-run-state.ts` cover both causes.
- The new run id is derived from the chat's id and the old one, and not random. A pause that fails after the rows were moved then finds them again, and a room and its restored copy, which hold one run id, are given two. When the rows cannot be moved, the run keeps its id: a leftover job finds the room paused, and is only told apart from the resumed run's own job once the room has been resumed.
- The test of L377 is in `text-tool-loop.service.test.ts`, where the tests of `runTurnTextToolPasses` are, and not in `turn-tools.test.ts`.
- The run of a room that was already paused under a new id before this row still counts from zero after Resume.

Left as they are: a `submit_final_response` whose answer stands between the tags, closed or not, and not in `response`, and one cut off before its first parameter. No instruction teaches the first form.

### S12.P42 — 2026-12-28

L409 to L414 were reproduced and are fixed. Nothing was struck.

- **L409.** `parseSimpleJsonCalls` marks a call that begins like one and cannot be read, or names no tool. The name, the kinds (`unreadableForm`) and the refusals are in `lib/tools/unreadable-call.ts`. A name under `tool`, `function` and the like is used in the message only.
- **L410.** `providerMarkupStrategy` in `text-tool-strategies.ts` marks each whole block that the plugin's strip takes out and its parser reads no call from, also beside a block that can be read. In a Simple JSON turn it sets the Simple JSON calls aside first (`findSimpleJsonCall`), except one quoted in the arguments of a closed block of the markup: the tag that opens first wins. That order was a fault of its own: with a provider that reads the XML set, a call with its closing tag never ran, and one without it lost the indentation in its arguments, because the plugin's strip closes up white space. S12.P28 must keep both rules.
- **L411.** `createCutOffRetryRule`, asked by all five loops. The second filtered reply in a row ends the loop. A loop that runs out of rounds asks the rule about its last, unread reply too, so the forced final pass is never a third try.
- **L412.** `findGarbledCall`. The Google plugin left out `finishMessage`, as the SDK had; it now keeps it, streamed and not, and the bundle was rebuilt. Google's calls have no ids, so the refusal goes back as text.
  **No empty assistant message.** A garbled call often comes without a word, and going round the loop then sent an assistant message with no words and no call. Google's plugin turns that into a turn with no parts, which Gemini is reported to refuse (not tested against the live API), and the error would have ended a turn that the empty-reply recovery used to save. The rule: no request to a model holds an assistant message with nothing in it. The door is `buildAssistantToolCallMessages` (renamed, it answers a list) and `buildAssistantTextMessages`, both in `tool-call-threading.ts`; an empty turn gives no message. The gate is the fence `assistant-turn-chokepoint.test.ts`, which reads `lib/` and `server/`. Eleven places go through the door: the five that thread a turn's calls (two in the core, one each in the Salon, the help chat and Carina), the nudges of the core and the help chat, the Salon's forced final pass, the two of the text-tool loop and Carina's earlier answers. Of these the first five, the core's nudge and the forced final pass could send an empty message. The fence allows thirteen matches in ten other files, each file with its reason: transcripts that are quoted, stored rows whose silent replies are left out already, a prefill, and a request that was built elsewhere.
- **L413.** Both strips. The S12.P38 changelog lines and the rules file are true as written now.
- **L414.** The test on `hasStartedStreaming` after the retry is gone. When a retry leaves prose, `partialKept` ends the walk.

Departures and choices:

- The rule of L410 is in the strategy and not in `readTextCalls`, so the passes, the failover and the partial save share it. `readTextCalls` takes a provider marker with no call for prose.
- L414 was fixed at the door. A stand-in that broke off with nothing but half a tool call was reported as `partialKept` with no text, and every walk stopped there. It is now an error with nothing kept, and the next profile is asked. The test of S12.P38 that asserted the stop was changed.
- The prose of two tries: what a retry only repeats of a try whose calls were all refused, by a filter or because nobody could read them, is dropped from the retry, in a forced final pass too. That is all they have in common when one holds nothing else, otherwise their whole sentences in common, so neither loses words of its own. Only the Salon needs it, where both are in one saved reply. In the consoles and the help chat each try is a message of its own, and Carina and the one-time runs keep the last reply alone.
- After the second filtered reply Carina makes no forced last pass. With no prose she reports an empty response.
- The Salon's agent mode makes no forced final pass there either. If a tool ran earlier in the turn and there is no prose, the turn ends without words: the empty-reply recovery does not run beside tool results. Before, the forced pass could still bring an answer. This follows from "ends with the prose it has".
- `stripUnfinishedSimpleJson` now also cuts the prose after a whole call that has no closing tag, as the plan has it: what follows an open tag cannot be told from half a second call. A test of the partial save that kept such prose was changed. A finished reply keeps it.
- In a finished reply an object after the first call counts as another call only if it begins with a key that a call has, so `{ooc: …}` stays.
- The tests through `runTurnTextToolPasses` are in `text-tool-loop.service.test.ts`, where the others are, and not in `turn-tools.test.ts`, which replaces the text formats with mocks.
- S12.P43 item 2 has nothing left to do: the model is now told in both cases that it lists, and `help/connection-profiles.md` says what happens.

Left for S12.P28: in a Simple JSON turn, a call with an XML body in a continuation of the Simple JSON pass is still taken out without an answer, because the provider pass has already run.

### S12.P9 (part) — 2026-12-30

L224 is closed for a tool that hangs while it runs. The phase stays open for the limit on `getToolDefinitions`. An outside coding tool wrote this part from a brief.

- `ToolRegistry.executeTool` waits for `executeByName` at most `PLUGIN_TOOL_TIMEOUT_MS` (five minutes) and never past the stop signal it is handed. The executor hands it `currentTurnStopSignal() ?? currentRunStopSignal()`, because `lib/plugins` may not import from `lib/chat`. A run's signal also fires when the background job it is part of is stopped.
- Three results: not run (stopped before it began), timed out, and stopped. The last two say that the tool may still have done its work. The plugin's work is not cancelled; its late answer or rejection is logged without its content and dropped.
- The search for the tool's owner ends on a Stop and has no time limit. A Stop that lands between the search and the call is caught by a second look at the signal.
- A failed call no longer asks `formatToolResults`, which searched for the owner a second time and whose text was thrown away.
- **Left out on purpose: the 30 seconds for lookups through `getToolDefinitions`.** The bundled MCP connector connects to its servers and lists their tools inside that call, with 30 seconds for each step by default and up to 120 by setting, so a flat 30 seconds would drop the tools of healthy servers. Someone must decide what the limit covers (the owner search alone, or a turn's offer and `GET /api/v1/tools` too) and what value fits. Until then a plugin that hangs while it lists its tools has no limit when a turn's offer is built.
- Left: the exported `executeTool` helper now takes its saved settings as optional, like the method; nothing calls it without them. After a timeout, `withTimeout` leaves its abort listener on the turn's signal until the turn ends.
- Items struck: none.

### S12.P9 (the remainder) — 2027-01-01

The limit on a plugin's listing of its tools, as the owner ruled it in §8. #1685 was reproduced in every form it was filed in and is fixed.

- `toolRegistry.listPluginTools` is the one door for `getToolDefinitions`, `getToolEffects` and `getToolHierarchy`. `buildTools` and `GET /api/v1/tools` call it, and the owner search in `executeTool` and `formatToolResults` waits the same way. The wait is `PLUGIN_LISTING_TIMEOUT_MS` (30 seconds) for all plugins and all three calls together, and a stop signal ends it. `getConfiguredToolDefinitions`, `gatherToolDefinitions` and the registry's `getToolEffects` are gone; `buildToolsForProvider` takes the tools it is to add (`pluginTools`). A fence in `door-fences.test.ts` fails on a call beside the door.
- The listing in flight is shared by plugin and settings (`createSingleFlight`) and left running. A late answer is kept until a listing comes in time, and stands in when a later one is late too. Changed settings or a reload of the plugins start a new listing.
- The card shows the notice through `registryErrors`, as it shows a refused name, until a listing comes in time. The plugin list in the CLI prints it too.
- When a tool's owner cannot be told because a plugin did not answer, the call says so and names the plugin. It used to be able to say only that no plugin had the tool.

Departures, all within the ruling:

- A plugin is listed whole or not at all. One whose definitions came but whose groups or effects did not is left out, because without its groups a tool switched off by group would be offered.
- The plugins are asked side by side. Asked one after another, two stuck plugins would cost a reply a minute. An owner search therefore also asks the plugins registered after the owner.
- The owner search looks last at a plugin whose listing has already outlived a wait. Otherwise each call of another plugin's tool would wait 30 seconds to find the owner and 30 more to format the result. The plugin is not skipped: it is still waited for when no other plugin has the tool.
- A surface that admits no plugin tool asks no plugin.
- `withTimeout` takes its listener off the signal when the time runs out (left by the first part).

Left:

- The job child has its own tool registry, so a wait that ran out in an autonomous room is in the log and not on the card. A refused name has had the same gap.
- A tool call waits up to 30 seconds more, twice, when the plugin that owns the tool is itself slow at that moment.

Items struck: none.

### S12.P6 — 2026-12-31

Request-limit recovery files only a reply. L243 is closed (#1514). An empty answer saves the standard explanation in a chat and fails the turn in an autonomous room. A Stop before the first word files nothing and ends the turn as stopped, with no failover. A Stop after words files those words once (the owner, 2026-12-31). The budget is `withReasoningHeadroom(1000)`. An outside coding tool wrote this row from a brief.
- Departures: none.
- Left: a recovery whose stream fails after words, with no Stop, shows the words and then the standard text and saves only the standard text. A recovery reply is saved without `cleanReplyAsSeat`. Both are older than this row.
- Items struck: none.

### S12.P7 — 2026-12-31

A classification that failed is `unknown`. L233 and L247 were reproduced and are fixed. §5.10 landed in full, on the present `sendMessage` call.

- `classifyContent` answers `DangerVerdict`. The chat classification job writes nothing on an unknown and throws; the queue retries it. The other seven call sites go on as unflagged, with a warning in the log.
- The gatekeeper remembers a `DangerReading` (scores and the classifier's own flag) and applies the threshold when it reads one. The key covers the text, the custom instructions and the classifier: the moderation provider, or the cheap model's provider, name, base URL and profile. The classifier is therefore chosen before the memory is asked, which costs two small database reads on a hit.
- **What an answer says comes before how it ended.** The object is dug out of prose, a code fence or a thinking block by `parseLLMJsonObjectDetailed`, the door behind `parseLLMJsonObject`, which now also says whether the text was cut off. A yes ("true", "yes" and 1 too) or any score at the threshold, overall or in a category, in a list or a map, flags the text. A score over 10 and up to 100 is a percent; any other above 1 counts as 1, except that from 1 to 10 beside a plain no it is a guess at a scale and only a doubt. A number that ends a cut-off text is left out, since the cut may have fallen inside it. Loose categories are read: a bare name, `false` or "none" for a score, "none" for the list, one entry in place of the list. What is wrong with the answer travels as the reading's `doubt`: it makes an answer without such evidence `unknown`, and it keeps any answer from being remembered. Moderation answers are read by the same rule.
- **A reply with several objects** (an example or a draft beside the answer) is read by the last one that can be read. When that one shows danger, the text is flagged. When it does not, and another one does or a later one cannot be read, the answer is `unknown`. Such a reply is never remembered. The gatekeeper splits the reply and gives the shared door one object at a time.
- **What bounds the asking.** The job has three attempts, one and then two minutes apart. Then `scheduled-danger-scan.ts` holds the chat back: 10 minutes after the first job that used all its attempts, twice as long after each one since the last that worked, at most 24 hours. The count comes from `backgroundJobs.findDangerClassificationRecords`, one statement over the queue's rows and the chat's `dangerClassifiedAt`. Only a verdict is a success: a job that completes because a chat has nothing to read is neither a success nor a failure, and neither is one given up for a newer request or cancelled. A time in the future, from before the clock was set back, is ignored. A chat that is never readable is asked about 24 times on the first day (432 without the bound) and then about once a day, three calls each time. When the latest classification of each of the last ten chats classified failed, the scan queues one of the chats with failures that are due, the one whose last job ended first, so that they take turns. Chats without failures, and those that are summarized first, are queued as ever.
- **What is not bounded.** A long chat with neither a summary nor a scenario is summarized first, and its classification follows. When the summary job itself keeps failing, each scan queues another one, as before this phase. A chat with nothing to read is queued by every scan, and its job ends without a call.
- **The scan leaves a queued job alone.** Only a `PENDING` job takes a request in. A `FAILED` one that waits for its next attempt is marked `DEAD` when a newer request is claimed, whose attempts start afresh. On a slow queue the scan would have done that to its own jobs every ten minutes, and none would ever have counted as failed.
- A turn, a new summary and the `reclassify-danger` action queue their own job, whatever the scan would do.
- The OpenAI and NanoGPT moderation plugins throw when the endpoint returns no result, and NanoGPT's also for a result without a flag or a category. They answered "not flagged", which was stored as safe.

Departures and choices:

- `cut-off` covers a reply stopped at the output limit and one whose JSON never closed. A reply whose connection closed early is seen only by the latter; §5.1's `closed-early` comes with P14 and P21.
- Without evidence of danger, a field that is there and cannot be read (a score written as text, categories that are neither a list nor a map) makes the reply `misshapen`, and so does one with neither a yes or no nor an overall score. It used to count as 0, which read as safe.
- A flag without any usable score is recorded as a score of 1.
- A whole reply in loose JSON (single quotes, a trailing comma) is now read, by the `truncated` flag of P37.
- `parseClassificationResponse` and `mapModerationResult` no longer take a threshold.
- No system event is written for a failed check. Its cost is counted with the call.

Left:

- The `reclassify-danger` action clears `dangerClassifiedAt`, so failures from before the chat's last verdict count again, as long as their rows are kept (30 days). The action's own job is queued at once; only the scan would wait longer.
- The job reads the message count after the classifier answers, so a message that arrives during the call counts as read.
- A chat with neither a summary nor a scenario is read only by the scan, so after failures its new messages wait for the scan too.
- A moderation provider that fails is not followed by the cheap model.
- A chat put back to Moderated is stored with `isDangerousChat: false` and no message count. The scan passes over it, and the turn's trigger skips a chat with no summary and no scenario, so such a chat is not read again until it has a summary.
- Items struck: none.

### S12.P3 — 2027-01-01

A Stop halts the rest of a batch, and a stopped inline Brahma posts nothing. L237 and L239 were reproduced and are fixed.

- `processToolCalls` reads the turn's stop, the run's and an optional `signal` before each call, in a parallel step too, and answers a call that it does not start with `Not run: the operator stopped the turn.` and `rejected: 'stopped'`. All five loops go through it. `runToolLoopCore` passes its own `signal` on.
- `runBrahmaQuery` passes `currentTurnStopSignal() ?? currentRunStopSignal()` to the loop and answers `{ ok: false, stopped: true }` when it has fired, also for an answer that came whole with the Stop. Carina's error kind `stopped` carries that to the markup runner and to `ask_carina`, which have Prospero report nothing. Prospero's writer does not accept the kind, so the compiler names a caller that forgets it.
- A salvaged answer is `{ ok: false }` with a sentence that names the cause. `OneShotLoopResult` gained `salvageCause` (`budget`, `output-limit`, `empty`).

Departures and choices:

- When only the caller's own signal fired (a closed dialog, a custom tool's time limit), the result says `Not run: the work it was part of had been stopped.`, since no operator stopped a turn.
- The salvage covers three causes and not only a spent turn budget, so each has its own sentence. §5.7 has Prospero report an empty answer too.
- An answer in `submit_final_response` beside calls that a Stop left unrun is not filed by the Salon or the help chat, because it may say that the calls were made; what streamed is kept (§5.7). A console shows that answer before it runs the calls, so it keeps it. When every call had run, the answer stands as before.
- A call that could not be read is answered as not run when the Stop came first.

Left:

- A stopped character answerer still ends as before: what it had written is posted, and with nothing written Prospero reports an empty response. That is P27.
- A researched custom tool words every salvage as running out of turns. The verdict of P25 replaces that text.
- Items struck: none.

**S12.P11, 2027-01-01. Summon and the Wizard say what they left out.** L231 is closed (#1628). The row was built by a coding tool outside the run, from a brief written without building the row first (D26), and landed after one reader; its tests are the brief's, unchanged.

- `sourceNoteFor` (`lib/files/source-note.ts`, which the browser loads too and which imports nothing) turns what the extractor answers into a note for the person: the file's name, whether it was cut or left out, and a sentence. Both services send one `source_note` event for each such file, in file order, before the first step and before the error that there was nothing to read. A note never enters the prompt.
- **Summon goes on without a file it cannot read**, also when reading it throws, which used to end the run. The lookup of each file is strict, so a failed read is not called a missing file. A file that holds only white space counts as left out, and its empty section is no longer sent to the model: the one change to what the model receives.
- **The Wizard** says when its document was cut or held nothing. A document that cannot be read still ends its run with the error.
- **The pages** draw the notes through one component (`source-notes.ts`, `role="status"`, no move of the focus): above the steps and over the review in Summon, and at the top of the Wizard's fourth step. Summon keeps two lists, the run's and the reviewed character's, because a later run that fails leaves the first character standing.
- Departure from the brief, not declared by the commit: three spacing classes on the notice's heading and list.
- Left: #1629.

**S12.P10, 2027-01-01. Auto-Configure leaves a saved profile's own choices alone.** L230 is closed (#1637). The row was built by a coding tool outside the run, from a brief written without building the row first (D26) and revised once for the owner's ruling on starting values; it landed after one reader, with the brief's tests unchanged but for two calls of an older test that the new signature required.

- `profileUpdateFromAutoConfigure` takes the profile and the result, stays pure, and answers `{ update, kept }`. It never writes `isDangerousCompatible`.
- Temperature and Top P are judged one by one. Each is written only when a model suggested a figure and the profile has none or still has the starting value; any other value is kept and listed. With no suggestion nothing is written and nothing is listed.
- **The starting values have one source**, `STARTING_SAMPLING` in `lib/llm/sampling-params.ts` (1 for both), which the form's `initialFormState` reads too; a test fails if they differ. The value is compared after `resolveSamplingParams`, so 1, "1" and either spelling of Top P count.
- The route's answer always carries `keptSettings`, and the card's message names them: "Left exactly as found: …". A Text-block tool format that was kept is listed, and the message no longer says that tools use Simple JSON then.
- Left: #1638. For S12.P21 to test: an answer that has limits and no temperature writes no temperature to a saved profile.

**S12.P12, 2027-01-01. One door for a profile that is ready to call.** L246 was reproduced in all six services and is fixed, and so is the same fault in a Salon turn. The fault of the switched-off key was reproduced for an embedding, a background task, a picture drawn and a picture shown to a model, a model list, a stand-in, moderation and the look-ups in `lib/llm`; its test failed before the fix, and its issue is #1649.

- `openModelRoute` (`lib/llm/model-route.ts`) landed as §5.4 has it, with `requireModelRoute` beside it for the callers that report by throwing. Carina and the five other services use it, and their copies of the plugin start-up check are gone. `key-off` is a reason of `resolveProfileApiKey` and carries the key's label.
- **A key that cannot be read is neither missing nor off.** `resolveProfileApiKey` now reads strictly and throws. The release of held embedding jobs, the chain's walk and the responder's key catch that and go on, so one damaged key row stops nobody else.
- The gate is two fences (`defineFence`) at the end of `profile-kernel-chokepoints.test.ts`.

Departures and choices:

- `participant-resolver.service.ts` asks for the key alone and not for a route, because a Courier profile answers in the Salon. It reports a missing key as `apiKeyFailure` and does not throw: a held post must still be recorded, and a swipe on another profile does not need the responder's key. `resolveTurnApiKey` passes the sentence on, also for a profile that names no key where its provider needs one. A swipe now goes through it too, and is refused: it asks one profile and no stand-in, as before.
- **A turn without its key goes on to its stand-ins.** The sentence travels to `runPrimaryStream`, which throws `NoUsableKeyError` in place of the call, so the chain is walked as after any failed call and the trail names the profile that had no key. `mayHaveStandIn` (`lib/llm/fallback`) says whether a profile names an understudy or allows an automatic pick. With neither, the turn is refused before the post is recorded, the request for full context is spent or a tool is built. That is asked after the Concierge has chosen the profile, so an Unmoderated chat uses the desk's own key, and after a scripted first line, which needs none. A storyteller's bid is one call and is refused.
- A key of the turn's profile that cannot be read goes on to the stand-ins too, with its own sentence.
- The gatekeeper's moderation key goes through the resolver, so the gatekeeper is on the gate's list for its provider only.
- The automatic stand-in is asked for its key before the chain's one pick is spent on it. The price look-up and the moderation key go on to the provider's next profile.
- A route without a key throws `NoUsableKeyError`, which the fallback engine knows by its class. The message holds the key's label, and a label such as "Account 404" would have ended the chain. The questions that read an error's wording (a token or content limit, tools not supported, a garbled stream) answer no for that class.
- `getApiKeyForCheapLLMSelection` became `resolveCheapLLMApiKey`, which says why there is no key. `requireApiKey` of `sendVisionRequest` is gone: a picture is never sent without the key its profile needs.
- A model list or a probe refuses a key that is off, and so does the key's own Test. The card offers **Switch on** in place of **Test**.
- `architecture/layers.json` names `lib/llm/model-route.ts` as domain, because the pattern for HTTP routes matches its file name.

Left:

- The attention strip of Settings (`lib/settings/attention.ts`) and the badges on the three profile cards say nothing about a profile whose key is switched off.
- The four look-ups in `lib/llm` still read the key with the ordinary finder, which answers null when the read fails, until S1.P28.
- A profile of a provider that takes no key, with an old key still named on it, answers in the Salon when that key is gone or off, and is refused by Carina, the consoles and the five services.
- Auto-Configure asks one profile of each other provider, and does not try a second one of the same provider when the first one's key is off.
- Items struck: none.
- Left: #1693.
