/**
 * Reading a server-sent event reply: the one reader for both UIs.
 *
 * Every client that watches a tool-using agent stream (the help chat, the
 * Brahma console and Calliope, the Scenario Builder, Atlas lore, the wardrobe
 * designer) reads stream frames through these functions. Pure and client-safe,
 * no React and no Angular: `splitSseBuffer` handles partial lines across
 * reads, and `readFramesWith` reads a response body and hands each `data:`
 * line's frame to the caller. Tool-call frames are folded by
 * `applyToolCallFrame` (`lib/chat/tool-call-fold.ts`). Callers keep the rest
 * (content, reasoning, done, agentResult, error), since what those mean
 * differs per surface.
 *
 * The parser is the caller's: React passes `parseFrame`
 * (`lib/chat/stream-frames.ts`, which reports through the server logger its
 * bundle stubs), the Angular app a `parseFrameWith` of its own reporter
 * (`lib/chat/stream-frame-schema.ts`). Each UI binds it once, as
 * `readFrameStream`: `components/agent-stream/parse-agent-stream.ts` and
 * `web/src/app/data/frame-stream.ts`.
 *
 * `parseAgentSseLine` is the untyped line parser for the small protocols that
 * are not frames (the character optimizer, the AI character wizard).
 *
 * Moved here from `components/agent-stream/parse-agent-stream.ts` for the 5.0
 * port (spec 2 §5.4).
 *
 * @module lib/chat/frame-stream
 */

import type { StreamFrame } from '@/lib/chat/stream-frame-schema'

/** A parsed SSE event of a non-frame protocol: whatever JSON object the server sent. */
export type AgentStreamEvent = Record<string, unknown>

/**
 * Parse one SSE line of a non-frame protocol (the character optimizer, the AI
 * character wizard). Returns null for comments, blank lines, and bad JSON.
 */
export function parseAgentSseLine(line: string): AgentStreamEvent | null {
  if (!line.startsWith('data: ')) return null
  const jsonStr = line.slice(6).trim()
  if (!jsonStr) return null
  try {
    const parsed: unknown = JSON.parse(jsonStr)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as AgentStreamEvent)
      : null
  } catch {
    return null
  }
}

/**
 * Append a decoded chunk to the carry-over buffer and split out the complete
 * lines. The trailing partial line (if any) comes back as `rest`.
 */
export function splitSseBuffer(buffer: string, chunk: string): { lines: string[]; rest: string } {
  const lines = (buffer + chunk).split('\n')
  const rest = lines.pop() ?? ''
  return { lines, rest }
}

/**
 * Read a frame stream to its end, handing each frame to `onFrame` in order
 * (keep-alive comments, blank lines and unrecognised payloads are skipped by
 * `parse`). `onFrame` returns true to stop reading (a terminal frame the
 * surface treats as the end). Resolves `'stopped'` when it did, `'ended'` when
 * the stream closed. Throws when the response has no body; an aborted request
 * rejects with the fetch's `AbortError`.
 */
export async function readFramesWith(
  res: Response,
  onFrame: (frame: StreamFrame) => boolean | void,
  parse: (raw: string) => StreamFrame | null,
): Promise<'ended' | 'stopped'> {
  const reader = res.body?.getReader()
  if (!reader) throw new Error('No response body')

  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) return 'ended'
    const split = splitSseBuffer(buffer, decoder.decode(value, { stream: true }))
    buffer = split.rest
    for (const line of split.lines) {
      if (!line.startsWith('data: ')) continue
      const frame = parse(line.slice(6))
      if (frame && onFrame(frame) === true) return 'stopped'
    }
  }
}
