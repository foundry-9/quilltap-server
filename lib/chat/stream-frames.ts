/**
 * Salon stream frames — the one definition of what a Salon turn's SSE stream
 * (and every agent surface's that shares its helpers) carries.
 *
 * A Salon turn (send, continue, nudge, Storyteller run, swipe regeneration)
 * streams to the browser as Server-Sent Events. Each `data:` line is one
 * **frame**: a member of the tagged union below, discriminated on `kind`. The
 * server produces bytes only through `encodeFrame`; the client reads them only
 * through `parseFrame`, and dispatches with an exhaustive `switch (frame.kind)`,
 * so a new kind is a compile error until every consumer handles or ignores it,
 * and no ordering of tests decides what a frame means.
 *
 * Two consolidations over the old untagged bag:
 *
 * - `done.outcome` is one value — `finished`, `skipped` (a "nothing to add"
 *   pass), `yielded` (a bare yield to the raised hand), `stopped` (the operator
 *   hard-stopped the turn before any prose) or `empty` (the provider returned
 *   nothing) — instead of five boolean side flags.
 * - `posted` is the one frame for "here is a full message the server has
 *   already saved" (a Carina answer, a Host announcement, a Pascal outcome),
 *   which the client inserts identically; `what` says which.
 *
 * Storyteller "all at once" turns share one stream; each of their frames
 * carries a `seat` (`tagFrame`). The tag is put on the frame before it is
 * encoded — by an encoder made with `seatedFrameEncoder` — never by re-reading
 * bytes.
 *
 * The agent surfaces outside the Salon speak frames too: the help chat, the
 * console engine (the Brahma console and the Calliope assistant), and the
 * one-shot tool loop with the runs built on it (the Scenario Builder, Atlas
 * lore, the wardrobe designer). A one-shot run ends with an `agentResult`
 * frame carrying the surface's own payload, or with an `error` frame.
 *
 * Client-safe: Zod and types only.
 *
 * Design of record: docs/developer/features/complete/refactor-4-12-salon-stream-frames.md
 */

import { z } from 'zod'
import { logger } from '@/lib/logger'
import type { MessageEvent } from '@/lib/schemas/types'
import type { RouteAttempt } from '@/lib/schemas/chat.types'
import type { StorytellerBid, StorytellerRound } from '@/lib/schemas/storyteller.types'
import type { OutfitPreviewSlots } from '@/lib/chat/opening/narrator'
import { getErrorMessage } from '@/lib/error-utils'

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
   */
  z.object({
    kind: z.literal('posted'),
    what: z.enum(['carinaAnswer', 'hostAnnouncement', 'pascalResult']),
    message: PostedMessageSchema,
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
  /** A swipe regeneration finished; `message` is the persisted swipe. */
  z.object({ kind: z.literal('swipeDone'), message: PostedMessageSchema, ...seat }),
  /** The Green Room narrating a chat's opening (D7 of the opening spec). */
  z.object({ kind: z.literal('greenRoom'), greenRoom: GreenRoomEventSchema, ...seat }),
  /**
   * A one-shot agent run finished (the Scenario Builder, Atlas lore, the
   * wardrobe designer). `result` is the surface's own payload — e.g.
   * `{ scenario, webAvailable }`, `{ draft, structured }`,
   * `{ proposal, reach }` — which its client reads; `toolsExecuted` counts
   * the tool calls the run made. Never sent on a Salon turn.
   */
  z.object({
    kind: z.literal('agentResult'),
    result: AgentResultPayloadSchema,
    provider: z.string().optional(),
    modelName: z.string().optional(),
    usage: UsageSchema.optional(),
    toolsExecuted: z.number().optional(),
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
// Encoding
// ---------------------------------------------------------------------------

/** Which seat (if any) an encoder tags its frames with, and who else is handed them. */
interface EncoderProfile {
  seat?: string
  /** Handed every frame this encoder writes, as a frame, before it is encoded. */
  observe?: (frame: StreamFrame) => void
}

const ENCODER_PROFILES = new WeakMap<TextEncoder, EncoderProfile>()

/**
 * An encoder whose frames are also handed, as frames, to `observe`. A tool
 * loop with no stream of its own (a Carina answerer, a custom tool's
 * researched consult) writes through one so its work can be logged
 * (`lib/agent-runs/registry.ts`): the observer sees each frame before it is
 * encoded, so nothing re-reads bytes. An observer that throws is logged and
 * ignored — a log never sinks the run it describes.
 */
export function observedFrameEncoder(observe: (frame: StreamFrame) => void): TextEncoder {
  const encoder = new TextEncoder()
  ENCODER_PROFILES.set(encoder, { observe })
  return encoder
}

/**
 * An encoder whose frames are tagged with a concurrent Storyteller seat. Every
 * frame one "all at once" turn writes goes through it, so the client can keep
 * one streaming bubble per participant.
 */
export function seatedFrameEncoder(participantId: string): TextEncoder {
  const encoder = new TextEncoder()
  ENCODER_PROFILES.set(encoder, { seat: participantId })
  return encoder
}

const validateFrames = process.env.NODE_ENV !== 'production'

/**
 * The only producer of `data: …\n\n` bytes on the Salon turn path and on the
 * agent surfaces that share its helpers. Validates against the schema in
 * development and test (a malformed frame is a server bug, logged and still
 * sent); production skips the check.
 */
export function encodeFrame(encoder: TextEncoder, frame: StreamFrame): Uint8Array {
  const profile = ENCODER_PROFILES.get(encoder)
  const tagged = profile?.seat ? tagFrame(frame, profile.seat) : frame
  if (validateFrames) {
    const checked = StreamFrameSchema.safeParse(tagged)
    if (!checked.success) {
      logger.error('[StreamFrames] Malformed frame emitted', {
        kind: (tagged as { kind?: unknown }).kind,
        issues: checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
      })
    }
  }
  if (profile?.observe) {
    try {
      profile.observe(tagged)
    } catch (error) {
      logger.warn('[StreamFrames] A frame observer threw; the frame is still sent', {
        kind: tagged.kind,
        error: getErrorMessage(error),
      })
    }
  }
  return encoder.encode(`data: ${JSON.stringify(tagged)}\n\n`)
}

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

const reportedKinds = new Set<string>()

/**
 * The client's only parser for a frame stream's `data:` payload. Returns null
 * for blank keep-alive payloads, chunking artefacts and anything that is not a
 * known frame — an unknown or malformed kind is logged once and ignored rather
 * than crashing a stream mid-turn.
 */
export function parseFrame(raw: string): StreamFrame | null {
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
    logger.warn('[StreamFrames] Ignoring an unrecognised stream frame', {
      kind,
      issues: parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.')}: ${i.message}`),
    })
  }
  return null
}
