/**
 * Agent SSE stream reading — shared by every client that watches a tool-using
 * agent stream (the help chat, the Brahma console and Calliope, the Scenario
 * Builder, Atlas lore, the wardrobe designer).
 *
 * Those streams are stream frames (`lib/chat/stream-frames.ts`). Pure
 * functions, no React: `splitSseBuffer` handles partial lines across reads,
 * `readFrameStream` reads a response body and hands each `data:` line's frame
 * (through `parseFrame`) to the caller, and `applyToolCallFrame`
 * (`lib/chat/tool-call-fold.ts`, re-exported here) folds the tool-call frames
 * (`toolsDetected` → pending entries, `toolResult` → settled by batch + index)
 * into an immutable tool-call state. Hooks keep the rest
 * (content, reasoning, done, agentResult, error) since what those mean
 * differs per surface.
 *
 * `parseAgentSseLine` is the untyped line parser for the small protocols that
 * are not frames (the character optimizer, the AI character wizard).
 */

import { parseFrame, type StreamFrame } from '@/lib/chat/stream-frames'

// The tool-call fold lives in `lib/` so the server's agent-run registry folds
// frames by the same rule; re-exported here for the hooks that read a stream.
export {
  applyToolCallFrame,
  EMPTY_AGENT_TOOL_CALL_STATE,
  type AgentStreamToolCall,
  type AgentToolCallState,
} from '@/lib/chat/tool-call-fold'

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
 * (keep-alive comments, blank lines and unrecognised payloads are skipped —
 * `parseFrame`). `onFrame` returns true to stop reading (a terminal frame the
 * surface treats as the end). Resolves `'stopped'` when it did, `'ended'` when
 * the stream closed. Throws when the response has no body; an aborted request
 * rejects with the fetch's `AbortError`.
 */
export async function readFrameStream(
  res: Response,
  onFrame: (frame: StreamFrame) => boolean | void,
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
      const frame = parseFrame(line.slice(6))
      if (frame && onFrame(frame) === true) return 'stopped'
    }
  }
}
