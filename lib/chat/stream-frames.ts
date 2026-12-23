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
 * The schema, the types and the pure helpers live in
 * `lib/chat/stream-frame-schema.ts` and are re-exported here; this module adds
 * the encoder and the logger. It runs in the React client bundle, where Next
 * stubs the logger's Node imports; the Angular app imports the schema module.
 *
 * Design of record: docs/developer/features/complete/refactor-4-12-salon-stream-frames.md
 */

import { logger } from '@/lib/logger'
import { getErrorMessage } from '@/lib/error-utils'
import { withoutDiskPaths } from '@/lib/public-error-text'
import { StreamFrameSchema, parseFrameWith, tagFrame, type StreamFrame } from '@/lib/chat/stream-frame-schema'

export * from '@/lib/chat/stream-frame-schema'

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

/** An error frame is an answer: it says what went wrong and never where a file lies on the server's disk. */
function withoutDiskPathsInError(frame: Extract<StreamFrame, { kind: 'error' }>): StreamFrame {
  return { ...frame, message: withoutDiskPaths(frame.message), details: withoutDiskPaths(frame.details) }
}

/**
 * The only producer of `data: …\n\n` bytes on the Salon turn path and on the
 * agent surfaces that share its helpers. Validates against the schema in
 * development and test (a malformed frame is a server bug, logged and still
 * sent); production skips the check.
 */
export function encodeFrame(encoder: TextEncoder, frame: StreamFrame): Uint8Array {
  const profile = ENCODER_PROFILES.get(encoder)
  const told = frame.kind === 'error' ? withoutDiskPathsInError(frame) : frame
  const tagged = profile?.seat ? tagFrame(told, profile.seat) : told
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

/**
 * The client's only parser for a frame stream's `data:` payload. Returns null
 * for blank keep-alive payloads, chunking artefacts and anything that is not a
 * known frame — an unknown or malformed kind is logged once and ignored rather
 * than crashing a stream mid-turn.
 */
export function parseFrame(raw: string): StreamFrame | null {
  return parseFrameWith(raw, (unrecognised) => {
    logger.warn('[StreamFrames] Ignoring an unrecognised stream frame', { ...unrecognised })
  })
}
