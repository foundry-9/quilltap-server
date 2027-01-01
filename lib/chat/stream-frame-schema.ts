/**
 * Stream frames: the schema, the types and the pure helpers, with nothing a
 * browser bundle cannot take.
 *
 * This is the part of `lib/chat/stream-frames.ts` both ends share. That module
 * also holds the server's encoder and reports through the server logger
 * (`lib/logger.ts`, which reads files and the environment), so the Angular
 * app, whose bundler takes no Node built-in, cannot import it. The split is
 * the 5.0 port's (spec 2 §5.4 and §5.7); `stream-frames.ts` re-exports
 * everything here, so every existing import reads as it did.
 *
 * Client-safe: Zod and types only, no logger and no `process`.
 *
 * @module lib/chat/stream-frame-schema
 */

import { z } from 'zod'
import type { MessageEvent } from '@/lib/schemas/types'
import type { RouteAttempt } from '@/lib/schemas/chat.types'
import type { StorytellerBid, StorytellerRound } from '@/lib/schemas/storyteller.types'
import type { OutfitPreviewSlots } from '@/lib/chat/opening/narrator'

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** A non-null object; the nested payloads below are typed, not re-validated. */
const isObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v)

/** A full chat message the server has already persisted. */
export type PostedMessage = MessageEvent
const PostedMessageSchema = z.custom<PostedMessage>(
  (v) => isObject(v) && typeof (v as { id?: unknown }).id === 'string',
  { message: 'Expected a persisted message with an id' },
)

/** A concurrent Storyteller seat: which participant's turn wrote this frame. */
export const SeatTagSchema = z.object({
  participantId: z.string(),
  concurrent: z.literal(true),
})
export type SeatTag = z.infer<typeof SeatTagSchema>

/** The status line shown above the composer while a reply is prepared. */
export const ResponseStatusSchema = z.object({
  stage: z.string(),
  message: z.string(),
  toolName: z.string().optional(),
  characterName: z.string().optional(),
  characterId: z.string().optional(),
})
export type ResponseStatus = z.infer<typeof ResponseStatusSchema>

const UsageSchema = z.object({
  promptTokens: z.number().optional(),
  completionTokens: z.number().optional(),
  totalTokens: z.number().optional(),
})

const CacheUsageSchema = z.object({
  cacheCreationInputTokens: z.number().optional(),
  cacheReadInputTokens: z.number().optional(),
})

/** What the provider plugin managed to put on the wire (bug 94). */
const AttachmentResultsSchema = z.object({
  sent: z.array(z.string()),
  failed: z.array(z.object({ id: z.string(), error: z.string() })),
})

/** A positioned reasoning block — DISPLAY ONLY. */
const ReasoningSegmentSchema = z.object({
  anchorOffset: z.number(),
  content: z.string(),
  seq: z.number(),
})

const TurnInfoSchema = z.object({
  nextSpeakerId: z.string().nullable(),
  reason: z.string(),
  cycleComplete: z.boolean(),
  isUsersTurn: z.boolean(),
})

/** How a `done` frame closed its turn. */
export const DoneOutcomeSchema = z.enum(['finished', 'skipped', 'yielded', 'stopped', 'empty'])
export type DoneOutcome = z.infer<typeof DoneOutcomeSchema>

/** Why a chain stopped. */
export const ChainCompleteReasonSchema = z.enum([
  'user_turn', 'paused', 'max_depth', 'max_time', 'error', 'no_next_speaker',
  'cycle_complete', 'yielded', 'stopped', 'round_open', 'turn_complete',
])
export type ChainCompleteReason = z.infer<typeof ChainCompleteReasonSchema>

/** One attachment the file-fallback pipeline processed before the turn. */
const FileProcessingInfoSchema = z.object({
  filename: z.string(),
  type: z.string(),
  usedImageDescriptionLLM: z.boolean(),
  error: z.string().optional(),
})

/**
 * What the Green Room says while a chat opens (`lib/chat/opening/narrator.ts`):
 * the phase that began, the headline, an activity line, one character's
 * outfit choice starting and landing, what a character packed, and the
 * opening's end. A union of its own on `event`, dispatched by the Salon's
 * Green Room panel with its own exhaustive switch.
 */
export const GreenRoomEventSchema = z.discriminatedUnion('event', [
  z.object({ event: z.literal('phase'), key: z.string(), label: z.string() }),
  z.object({ event: z.literal('status'), message: z.string() }),
  z.object({ event: z.literal('log'), message: z.string(), level: z.enum(['info', 'warn', 'error']) }),
  z.object({ event: z.literal('wardrobeStart'), characterId: z.string(), characterName: z.string() }),
  z.object({
    event: z.literal('wardrobeResult'),
    characterId: z.string(),
    characterName: z.string(),
    slots: z.custom<OutfitPreviewSlots>(isObject),
  }),
  z.object({
    event: z.literal('inventory'),
    characterId: z.string(),
    characterName: z.string(),
    items: z.array(z.string()),
  }),
  /** The opening is complete (or was stopped); the panel collapses to its "Opened" row. */
  z.object({ event: z.literal('done') }),
])
export type GreenRoomEvent = z.infer<typeof GreenRoomEventSchema>

/** A one-shot agent run's own result payload; typed by its surface, not re-validated. */
export type AgentResultPayload = Record<string, unknown>
const AgentResultPayloadSchema = z.custom<AgentResultPayload>(isObject, {
  message: 'Expected an agent result object',
})

/** Every variant may carry a seat tag (concurrent Storyteller turns). */
const seat = { seat: SeatTagSchema.optional() }

// ---------------------------------------------------------------------------
// The union
// ---------------------------------------------------------------------------

export const StreamFrameSchema = z.discriminatedUnion('kind', [
  /** A delta of the reply's prose — appended. */
  z.object({ kind: z.literal('content'), text: z.string(), ...seat }),
  /** The reasoning ("thinking") so far — CUMULATIVE, replaces; DISPLAY ONLY. */
  z.object({ kind: z.literal('reasoning'), text: z.string(), ...seat }),
  /** A status line for the composer. */
  z.object({ kind: z.literal('status'), status: ResponseStatusSchema, ...seat }),
  /** Attachments the fallback pipeline described or converted. */
  z.object({ kind: z.literal('fileProcessing'), info: z.array(FileProcessingInfoSchema), ...seat }),
  /** A batch of tool calls the model just made. */
  z.object({
    kind: z.literal('toolsDetected'),
    names: z.array(z.string()),
    arguments: z.array(z.record(z.string(), z.unknown())),
    ...seat,
  }),
  /**
   * One tool call's result. On failure `error` carries the human-readable text
   * (the same string persisted as the tool row's content); `result` is usually
   * null then.
   */
  z.object({
    kind: z.literal('toolResult'),
    index: z.number().optional(),
    name: z.string(),
    success: z.boolean(),
    result: z.unknown().optional(),
    error: z.string().optional(),
    ...seat,
  }),
  /**
   * A character is about to respond. Depth 0 precedes every first turn (so the
   * bubble names the right responder); depth ≥ 1 is a chained turn.
   */
  z.object({
    kind: z.literal('turnStart'),
    participantId: z.string(),
    characterName: z.string(),
    chainDepth: z.number(),
    ...seat,
  }),
  /** A turn closed. Exactly one per turn that reached the settle step. */
  z.object({
    kind: z.literal('done'),
    outcome: DoneOutcomeSchema,
    messageId: z.string().nullable(),
    participantId: z.string().nullable().optional(),
    usage: UsageSchema.nullable(),
    cacheUsage: CacheUsageSchema.nullable(),
    attachmentResults: AttachmentResultsSchema.nullable(),
    toolsExecuted: z.boolean(),
    turn: TurnInfoSchema.optional(),
    /** `outcome: 'empty'` — why the provider returned nothing, in words. */
    emptyResponseReason: z.string().optional(),
    /**
     * The reply is saved, but its provider never said why it stopped, so it may
     * have been cut off partway (#1091). The client says so.
     */
    endedWithoutReason: z.boolean().optional(),
    /** `outcome: 'skipped' | 'yielded'` — the seat that passed or yielded. */
    skippedParticipantId: z.string().nullable().optional(),
    provider: z.string().optional(),
    modelName: z.string().optional(),
    /** Every profile tried, in order. Null (the common case) when nothing failed. */
    routeTrail: z.array(z.custom<RouteAttempt>(isObject)).nullable().optional(),
    isSilentMessage: z.boolean().optional(),
    /**
     * The Courier: this closes a parked placeholder turn, not a streamed reply.
     * The client skips its optimistic push and refetches instead.
     */
    pendingExternalTurn: z.boolean().optional(),
    /** Full reasoning text — DISPLAY ONLY, for the optimistic push. */
    reasoningContent: z.string().nullable().optional(),
    reasoningSegments: z.array(ReasoningSegmentSchema).nullable().optional(),
    /**
     * The saved message's `systemKind`, when it has one. The Brahma Console's
     * Writing Assistant settles its streamed text as an output card
     * (`'writing-output'`) or a notice (absent) from this, before the reload.
     */
    systemKind: z.string().nullable().optional(),
    ...seat,
  }),
  /** A chained turn finished (sent by the chain, after its `done`). */
  z.object({
    kind: z.literal('turnComplete'),
    participantId: z.string(),
    messageId: z.string(),
    chainDepth: z.number(),
    skipped: z.boolean().optional(),
    ...seat,
  }),
  /** The chain stopped; the stream ends after this. */
  z.object({
    kind: z.literal('chainComplete'),
    reason: ChainCompleteReasonSchema,
    nextSpeakerId: z.string().nullable(),
    chainDepth: z.number(),
    /**
     * The chat is (or was just) marked paused as part of this stop. `reason`
     * alone cannot say so (bug 123).
     */
    paused: z.boolean().optional(),
    /**
     * The stop IS the user's own message, recorded and answered by nobody: a
     * paused room held it (bug 137, with `paused`), or the operator plays
     * every character there is to answer (#672, without).
     */
    heldUserTurn: z.boolean().optional(),
    /** Whose turn failed and what the provider said, when a failed turn is why the chain stopped. */
    failure: z.object({ characterName: z.string().nullable(), reason: z.string() }).optional(),
    ...seat,
  }),
  /** The turn failed after the stream opened. */
  z.object({
    kind: z.literal('error'),
    message: z.string(),
    errorType: z.string(),
    details: z.string(),
    /** Whether the user's message row was saved before the failure (bug 241). */
    userMessagePersisted: z.boolean().optional(),
    /** Whether the staged tool results were saved as TOOL rows. */
    pendingToolResultsPersisted: z.boolean().optional(),
    ...seat,
  }),
  /** The Courier parked a placeholder for a manual / clipboard turn. */
  z.object({
    kind: z.literal('pendingExternalTurn'),
    messageId: z.string(),
    participantId: z.string(),
    characterName: z.string(),
    ...seat,
  }),
  /**
   * A message the server already saved mid-turn, surfaced at once rather than
   * at the post-turn refresh. The client inserts it deduped by `id`.
   * `endedWithoutReason` (a Carina answer only) as on `done`.
   */
  z.object({
    kind: z.literal('posted'),
    what: z.enum(['carinaAnswer', 'hostAnnouncement', 'pascalResult']),
    message: PostedMessageSchema,
    endedWithoutReason: z.boolean().optional(),
    ...seat,
  }),
  /** Storyteller: the round's board as it opened. */
  z.object({ kind: z.literal('storytellerRound'), round: z.custom<StorytellerRound>(isObject), ...seat }),
  /** Storyteller: one seat's bid landed (or failed, or passed). */
  z.object({
    kind: z.literal('storytellerBid'),
    roundId: z.string(),
    bid: z.custom<StorytellerBid>(isObject),
    ...seat,
  }),
  /** Storyteller: every bid is in; the choice is the operator's. */
  z.object({ kind: z.literal('roundOpen'), roundId: z.string(), ...seat }),
  /** The operator's raised hand was taken: this character is being asked. */
  z.object({
    kind: z.literal('handAsked'),
    participantId: z.string(),
    characterName: z.string(),
    ...seat,
  }),
  /** The asked character answered the raised hand: yielded or carried on. */
  z.object({
    kind: z.literal('handAnswered'),
    participantId: z.string(),
    characterName: z.string(),
    yielded: z.boolean(),
    ...seat,
  }),
  /**
   * The answer-confirmation check resolved for a just-streamed message.
   * `content` is present only when the re-affirmation rewrote the reply.
   */
  z.object({
    kind: z.literal('confirmationResult'),
    messageId: z.string(),
    confirmed: z.boolean().nullable(),
    revised: z.boolean(),
    notes: z.string().nullable(),
    content: z.string().optional(),
    ...seat,
  }),
  /**
   * A swipe regeneration finished; `message` is the persisted swipe.
   * `endedWithoutReason` as on `done`. `memoryTrouble` says what of the turn's
   * memories did not go as asked: they could not be removed, or the turn is not
   * read again.
   */
  z.object({
    kind: z.literal('swipeDone'),
    message: PostedMessageSchema,
    endedWithoutReason: z.boolean().optional(),
    memoryTrouble: z.enum(['not-removed', 'not-reread']).optional(),
    ...seat,
  }),
  /** The Green Room narrating a chat's opening (D7 of the opening spec). */
  z.object({ kind: z.literal('greenRoom'), greenRoom: GreenRoomEventSchema, ...seat }),
  /**
   * A one-shot agent run finished (the Scenario Builder, Atlas lore, the
   * wardrobe designer). `result` is the surface's own payload — e.g.
   * `{ scenario, webAvailable }`, `{ draft, structured }`,
   * `{ proposal, reach }` — which its client reads; `toolsExecuted` counts
   * the tool calls the run made. `endedWithoutReason` as on `done`: the draft
   * may be missing its ending (#1112). Never sent on a Salon turn.
   */
  z.object({
    kind: z.literal('agentResult'),
    result: AgentResultPayloadSchema,
    provider: z.string().optional(),
    modelName: z.string().optional(),
    usage: UsageSchema.optional(),
    toolsExecuted: z.number().optional(),
    endedWithoutReason: z.boolean().optional(),
    ...seat,
  }),
])

export type StreamFrame = z.infer<typeof StreamFrameSchema>
export type StreamFrameKind = StreamFrame['kind']
/** The frame of one kind. */
export type FrameOf<K extends StreamFrameKind> = Extract<StreamFrame, { kind: K }>
export type DoneFrame = FrameOf<'done'>
export type ChainCompleteFrame = FrameOf<'chainComplete'>
export type ErrorFrame = FrameOf<'error'>
export type ConfirmationResultFrame = FrameOf<'confirmationResult'>
export type PostedFrame = FrameOf<'posted'>
export type ToolsDetectedFrame = FrameOf<'toolsDetected'>
export type ToolResultFrame = FrameOf<'toolResult'>
export type GreenRoomFrame = FrameOf<'greenRoom'>
export type AgentResultFrame = FrameOf<'agentResult'>

/** Exhaustiveness guard for `switch (frame.kind)` / `switch (outcome)`. */
export function assertNever(value: never): never {
  throw new Error(`Unhandled stream frame variant: ${JSON.stringify(value)}`)
}

/**
 * A `done` that leaves no bubble behind: a pass, a bare yield or a hard stop.
 * The client resets its buffer without appending a reply or toasting (the Host
 * note, where there is one, is the visible record).
 */
export function doneLeavesNoReply(outcome: DoneOutcome): boolean {
  switch (outcome) {
    case 'skipped':
    case 'yielded':
    case 'stopped':
      return true
    case 'finished':
    case 'empty':
      return false
    default:
      return assertNever(outcome)
  }
}

// ---------------------------------------------------------------------------
// Seats
// ---------------------------------------------------------------------------

/** Tag a frame as written by one concurrent Storyteller seat. */
export function tagFrame<F extends StreamFrame>(frame: F, participantId: string): F {
  return { ...frame, seat: { participantId, concurrent: true } }
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** What `parseFrameWith` hands its reporter for a payload that is not a known frame. */
export interface UnrecognisedFrame {
  kind: string
  issues: string[]
}

const reportedKinds = new Set<string>()

/**
 * Parse a frame stream's `data:` payload. Returns null for blank keep-alive
 * payloads, chunking artefacts and anything that is not a known frame. An
 * unknown or malformed kind is handed to `report` once per kind and ignored,
 * rather than crashing a stream mid-turn.
 *
 * `parseFrame` (`lib/chat/stream-frames.ts`) is this with the server logger as
 * the reporter; a bundle that cannot take that logger passes its own.
 */
export function parseFrameWith(raw: string, report: (unrecognised: UnrecognisedFrame) => void): StreamFrame | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '[DONE]' || trimmed === '{}') return null
  let json: unknown
  try {
    json = JSON.parse(trimmed)
  } catch {
    return null
  }
  const parsed = StreamFrameSchema.safeParse(json)
  if (parsed.success) return parsed.data
  const kind = isObject(json) ? String((json as { kind?: unknown }).kind) : typeof json
  if (!reportedKinds.has(kind)) {
    reportedKinds.add(kind)
    report({
      kind,
      issues: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  return null
}
