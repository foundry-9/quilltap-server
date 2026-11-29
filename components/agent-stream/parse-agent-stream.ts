/**
 * Agent SSE stream reading — shared by every client that watches a tool-using
 * agent stream (the help chat, the Brahma console and Calliope, the Scenario
 * Builder, Atlas lore, the wardrobe designer).
 *
 * Those streams are stream frames (`lib/chat/stream-frames.ts`). Pure
 * functions, no React: `splitSseBuffer` handles partial lines across reads,
 * `readFrameStream` reads a response body and hands each `data:` line's frame
 * (through `parseFrame`) to the caller, and `applyToolCallFrame` folds the
 * tool-call frames (`toolsDetected` → pending entries, `toolResult` → settled
 * by batch + index) into an immutable tool-call state. Hooks keep the rest
 * (content, reasoning, done, agentResult, error) since what those mean
 * differs per surface.
 *
 * `parseAgentSseLine` is the untyped line parser for the small protocols that
 * are not frames (the character optimizer, the AI character wizard).
 */

import { parseFrame, type StreamFrame } from '@/lib/chat/stream-frames'

/**
 * A tool call observed live on the stream. Built from a `toolsDetected` frame
 * (name + arguments) and completed by the matching `toolResult` frame.
 */
export interface AgentStreamToolCall {
  name: string
  arguments: Record<string, unknown>
  /** Result payload once it arrives (often null on failure). */
  result?: unknown
  success?: boolean
  /** Human-readable error text on failure. */
  error?: string
  /** True until the matching toolResult frame fills this in. */
  pending: boolean
}

/**
 * Tool calls accumulated across a whole agent run, plus the base offset of the
 * current detection batch — a `toolResult` is indexed within its batch, so the
 * base maps it back to the right entry across several agent turns.
 */
export interface AgentToolCallState {
  toolCalls: AgentStreamToolCall[]
  batchBase: number
}

export const EMPTY_AGENT_TOOL_CALL_STATE: AgentToolCallState = { toolCalls: [], batchBase: 0 }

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
 * Fold one frame into the tool-call state. Returns the SAME object for a frame
 * that is not `toolsDetected` or `toolResult`, so callers can skip a re-render.
 */
export function applyToolCallFrame(state: AgentToolCallState, frame: StreamFrame): AgentToolCallState {
  switch (frame.kind) {
    case 'toolsDetected': {
      const added: AgentStreamToolCall[] = frame.names.map((name, i) => ({
        name,
        arguments: frame.arguments[i] ?? {},
        pending: true,
      }))
      return { toolCalls: [...state.toolCalls, ...added], batchBase: state.toolCalls.length }
    }
    case 'toolResult': {
      const gi = state.batchBase + (frame.index ?? 0)
      const entry = state.toolCalls[gi]
      if (!entry) return state
      const toolCalls = [...state.toolCalls]
      toolCalls[gi] = {
        ...entry,
        result: frame.result,
        success: frame.success,
        error: frame.error,
        pending: false,
      }
      return { ...state, toolCalls }
    }
    default:
      return state
  }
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
