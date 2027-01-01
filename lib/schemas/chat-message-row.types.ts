/**
 * The stored row of `chat_messages`: every kind of transcript line, flattened,
 * with its `chatId`.
 *
 * @module schemas/chat-message-row.types
 */

import { z } from 'zod';
import { DangerFlagSchema } from './chat.types';
import { JsonSchema, RoleEnum, TimestampSchema, UUIDSchema } from './common.types';
import { StorytellerBidRecordSchema } from './storyteller.types';

/**
 * Schema for individual chat message rows in SQLite
 * This schema represents the flattened message format with chatId added
 * for the normalized SQLite storage pattern
 */
export const ChatMessageRowSchema = z.object({
  id: UUIDSchema,
  chatId: UUIDSchema,
  type: z.string(),  // 'message' or 'system'
  role: RoleEnum.nullable().optional(),  // Only for type='message'
  content: z.string().nullable().optional(),  // For type='message'
  rawResponse: JsonSchema.nullable().optional(),  // JSON object
  tokenCount: z.number().nullable().optional(),
  promptTokens: z.number().nullable().optional(),
  completionTokens: z.number().nullable().optional(),
  swipeGroupId: z.string().nullable().optional(),
  swipeIndex: z.number().nullable().optional(),
  attachments: z.array(UUIDSchema).nullable().default([]),  // JSON array
  debugMemoryLogs: z.array(z.string()).nullable().optional(),  // JSON array
  thoughtSignature: z.string().nullable().optional(),
  // Reasoning / chain-of-thought from thinking models. DISPLAY ONLY — never re-fed to any model.
  reasoningContent: z.string().nullable().optional(),
  // Positioned reasoning blocks (JSON array) for splicing thinking into the prose. DISPLAY ONLY.
  reasoningSegments: z.array(z.object({
    anchorOffset: z.number(),
    content: z.string(),
    seq: z.number(),
  })).nullable().optional(),
  participantId: UUIDSchema.nullable().optional(),
  recoveryType: z.enum(['token_limit', 'token_limit_static', 'content_limit', 'content_limit_static']).nullable().optional(),
  // Server-side pre-rendered HTML for simple messages
  renderedHtml: z.string().nullable().optional(),
  // Danger content flags from gatekeeper classification
  dangerFlags: z.array(DangerFlagSchema).nullable().optional(),  // JSON array
  // Answer-confirmation results. Plain booleans so the schema translator
  // classifies them as boolean columns (INTEGER 0/1 in SQLite, hydrated back to
  // true/false on read — they don't start with 'is' so the naming fallback
  // wouldn't catch them).
  confirmed: z.boolean().nullable().optional(),
  confirmationChecked: z.boolean().nullable().optional(),
  confirmationRevised: z.boolean().nullable().optional(),
  confirmationNotes: z.string().nullable().optional(),
  confirmationOriginalContent: z.string().nullable().optional(),
  targetParticipantIds: z.array(UUIDSchema).nullable().optional(),  // JSON array — whisper targets
  isSilentMessage: z.union([z.boolean(), z.number().transform(v => v === 1)]).nullable().optional(),  // Whether message was generated while character was in silent mode (SQLite stores as 0/1)
  isEstablishedFact: z.union([z.boolean(), z.number().transform(v => v === 1)]).nullable().optional(),  // Operator line posted as established fact (Deus Ex Machina; SQLite stores as 0/1). Frame applied at read time, never stored.
  drewOnClosedFile: z.union([z.boolean(), z.number().transform(v => v === 1)]).nullable().optional(),  // Written after text of a file closed to embedding was read in the same turn (SQLite stores as 0/1)
  systemSender: z.enum(['lantern', 'aurora', 'librarian', 'concierge', 'prospero', 'host', 'commonplaceBook', 'ariel', 'carina', 'suparna', 'pascal']).nullable().optional(),  // Personified feature that authored this message in lieu of a participant
  systemKind: z.string().nullable().optional(),  // Sub-classification of a Staff-authored message (e.g. 'timestamp', 'project-context', 'memory-recap'). Always paired with systemSender.
  // Neutral, persona-free rewrite of `content` for Staff-authored messages.
  // Swapped into every character's LLM context when the chat has any non-user-
  // character participant with systemTransparency !== true. NULL on
  // participant-authored messages and on legacy Staff messages from before
  // the dual-body migration.
  opaqueContent: z.string().nullable().optional(),
  // Structured payload on Host announcements. Two shapes share this field:
  // (a) presence transitions — { participantId, toStatus } — for add/remove/
  // status-change. (b) off-scene character introductions — { introducedCharacterIds }
  // — stamped by the off-scene Host announcer so the context builder can
  // detect already-introduced characters. All fields optional; NULL on
  // announcements with no structured payload and on every non-Host message.
  hostEvent: z.object({
    participantId: UUIDSchema.optional(),
    toStatus: z.enum(['active', 'silent', 'absent', 'removed']).optional(),
    introducedCharacterIds: z.array(UUIDSchema).optional(),
  }).nullable().optional(),
  // Ad-hoc announcer metadata for user-authored announcement bubbles
  // (Insert Announcement composer button). Mutually exclusive with
  // systemSender. Shape: { kind: 'character', characterId } or
  // { kind: 'custom', displayName }.
  customAnnouncer: z.object({
    kind: z.enum(['character', 'custom']),
    characterId: UUIDSchema.nullable().optional(),
    displayName: z.string().nullable().optional(),
  }).nullable().optional(),
  // Carina (inline LLM queries) provenance, set on systemSender='carina'
  // messages. answererId = workspace character id of the answerer (drives
  // avatar resolution + prior-exchange continuity); question = the verbatim
  // text asked. NULL on every non-Carina message.
  carinaMeta: z.object({
    answererId: UUIDSchema,
    question: z.string(),
  }).nullable().optional(),
  // Storyteller mode: the bid a speaking turn carried out (round, tier, plan,
  // tools named). Re-applied on swipe/regenerate; never model-facing. NULL on
  // every message that was not a storyteller speaking turn.
  storytellerBid: StorytellerBidRecordSchema.nullable().optional(),
  // Pascal the Croupier (custom pseudo-tools) roll record, set on
  // systemSender='pascal' messages. The server rolled and the server picked the
  // outcome, so none of this is the model's account of its own luck.
  // This row schema describes what is STORED; the gate on the way in is
  // ChatEventSchema (lib/schemas/chat.types.ts), which addMessage parses
  // against — a field declared there but not here still persists, since this
  // shape only tells the backend that pascalMeta is a JSON column. Kept in
  // lockstep anyway: it is the account of the column a reader will consult.
  // toolTitle = display title at roll time (absent on older rows; readers fall
  // back to `tool`);
  // definitionTier/definitionMountId = the store the definition resolved from
  // (tiers shadow, so a name can differ per room); rollForm = 'range' or 'dice'
  // ('dice' carries notation + diceRolls); raw = untransformed roll, value =
  // what the outcome table tested; outcomeIndex/state = the winning entry and
  // its verdict; invokedBy = model reach vs. user Run-Tool vs. trigger phrase
  // (triggerPhrase = the phrase as written in the definition). NULL on every
  // non-Pascal message.
  pascalMeta: z.object({
    tool: z.string(),
    toolTitle: z.string().optional(),
    // chipLabel = the definition's chipLabel template rendered at roll time —
    // the per-run label the Salon chip and the bubble heading share. Absent on
    // older rows; readers fall back to toolTitle, then tool.
    chipLabel: z.string().optional(),
    definitionTier: z.enum(['character', 'participant', 'group', 'project', 'global']),
    definitionMountId: z.string(),
    params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
    rollForm: z.enum(['range', 'dice']),
    notation: z.string().optional(),
    raw: z.number(),
    diceRolls: z.array(z.number()).optional(),
    value: z.number(),
    state: z.enum(['success', 'partial', 'failure', 'info']),
    outcomeIndex: z.number(),
    // The metadata keys the winning row tested, and what they held at roll time.
    metadataTested: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
    // The LLM consult, when one ran: the rendered prompt, whether it was
    // answered, and the output the table tested (the model's answer, or the
    // author's errorMessage on failure — `reason` records the technical cause
    // for the operator). `research` marks a researched answer: its reach and
    // how many tool calls it made. Absent when the tool consults nothing, or
    // the run posed no consult because nothing would have read the answer.
    llm: z.object({
      ok: z.boolean(),
      output: z.string(),
      prompt: z.string(),
      reason: z.string().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      research: z.object({
        reach: z.enum(['chat', 'instance']),
        toolsExecuted: z.number(),
      }).optional(),
    }).optional(),
    // The side effects this run applied (the audit of the definition's
    // `effects` array): raw target, prior value (absent when none), what was
    // written, and — state targets only — the tier the write landed in. A
    // wardrobe change is targeted 'wardrobe.wear' / 'wardrobe.take_off' /
    // 'wardrobe.clear_slot', with the slots before and a WardrobeEffectRecord.
    // A filing is targeted 'file.project' / 'file.character' / 'file.general',
    // with `next` the filed document's published address.
    effects: z.array(z.object({
      target: z.string(),
      previous: z.unknown().optional(),
      next: z.unknown(),
      tier: z.enum(['chat', 'project', 'group', 'general']).optional(),
    })).optional(),
    invokedBy: z.enum(['llm', 'user', 'trigger']),
    triggerPhrase: z.string().optional(),
    callerParticipantId: UUIDSchema.optional(),
  }).nullable().optional(),
  // The route trail: every connection profile tried for this turn, in order,
  // with why each one stepped aside. NULL unless the turn had at least one
  // failure — a one-entry trail says nothing provider/modelName don't.
  // This row schema describes what is STORED; the gate on the way in is
  // ChatEventSchema (lib/schemas/chat.types.ts), which addMessage parses
  // against — a field declared there but not here still persists, since this
  // shape only tells the backend that routeTrail is a JSON column. Kept in
  // lockstep anyway: it is the account of the column a reader will consult.
  // via = how the profile came to be asked; outcome = 'answered' | 'failed'
  // (fell over on its own) | 'refused' (declined on content grounds);
  // trigger = the engine's failure class; evidence = how a refusal was
  // established ('typed-error' / 'provider-code' / 'finish-reason' /
  // 'message-pattern' stated by the provider, 'inferred' from an empty body on
  // a Concierge-flagged turn); profileKind = 'connection' (absent) or 'image'
  // for an image profile; detail = a short reason, capped at 200 chars, never
  // the full error body. On ASSISTANT rows the last entry always agrees with
  // this row's provider/modelName. Image-bearing rows (the TOOL row of a
  // generate_image call, a Lantern/Aurora bubble) carry an image trail.
  routeTrail: z.array(z.object({
    profileId: UUIDSchema,
    profileName: z.string(),
    provider: z.string(),
    modelName: z.string(),
    via: z.enum(['primary', 'retry', 'concierge', 'understudy', 'tier-pick']),
    outcome: z.enum(['answered', 'failed', 'refused']),
    trigger: z.enum(['auth', 'rate-limit', 'network', 'model-missing', 'provider-error', 'empty-response', 'moderation-refusal']).optional(),
    evidence: z.enum(['typed-error', 'provider-code', 'finish-reason', 'message-pattern', 'inferred']).optional(),
    profileKind: z.enum(['connection', 'image']).optional(),
    detail: z.string().max(200).optional(),
  })).nullable().optional(),
  // The Courier: when non-null, this row is a placeholder for a manual /
  // clipboard turn awaiting a pasted reply. Cleared on resolve.
  pendingExternalPrompt: z.string().nullable().optional(),
  // Full-context fallback alongside `pendingExternalPrompt` when delta mode
  // rendered a delta. Lets the bubble toggle to the full version.
  pendingExternalPromptFull: z.string().nullable().optional(),
  pendingExternalAttachments: z.array(z.object({
    fileId: UUIDSchema,
    filename: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number(),
    downloadUrl: z.string(),
  })).nullable().optional(),
  // What the parked bundle carried and has yet to be marked delivered (informs,
  // mail alerts). Spent when the pasted reply is saved; dies with a cancel.
  pendingExternalDelivery: z.object({
    informRowIds: z.array(UUIDSchema),
    mailAlertsOwed: z.object({
      vaultId: UUIDSchema,
      paths: z.array(z.string()),
    }).nullable(),
    // Rows of other seats that waited for a paste when this bundle was made.
    stillParked: z.array(UUIDSchema).optional(),
  }).nullable().optional(),
  // Phase 3c: anchor tying a Staff-authored whisper to the compaction
  // generation under which it was produced. Set on per-character Librarian
  // summary whispers; null on every other message.
  summaryAnchor: z.object({
    compactionGeneration: z.number(),
  }).nullable().optional(),
  // For type='system'
  systemEventType: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  totalTokens: z.number().nullable().optional(),
  provider: z.string().nullable().optional(),
  modelName: z.string().nullable().optional(),
  estimatedCostUSD: z.number().nullable().optional(),
  createdAt: TimestampSchema,
});
