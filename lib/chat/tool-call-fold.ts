/**
 * Folding tool-call frames into a list of tool calls — the one rule for what a
 * `toolsDetected` / `toolResult` pair means, shared by every reader of an agent
 * frame stream: the browser hooks (`components/agent-stream/`) and the server's
 * agent-run registry (`lib/agent-runs/registry.ts`).
 *
 * Pure and client-safe: types and one function.
 *
 * @module lib/chat/tool-call-fold
 */

import type { StreamFrame } from '@/lib/chat/stream-frames'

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
