/**
 * Agent SSE stream reading — shared by every client that watches a tool-using
 * agent stream (the help chat, the Brahma console and Calliope, the Scenario
 * Builder, Atlas lore, the wardrobe designer).
 *
 * The functions live in `lib/` so the Angular app reads a stream by the same
 * code (5.0 port, spec 2 §5.4): `splitSseBuffer`, `readFramesWith` and
 * `parseAgentSseLine` in `lib/chat/frame-stream.ts`, and the tool-call fold
 * (`applyToolCallFrame`) in `lib/chat/tool-call-fold.ts`, which the server's
 * agent-run registry uses too. This file re-exports them for the React hooks
 * and binds the reader to `parseFrame`.
 */

import { readFramesWith } from '@/lib/chat/frame-stream'
import { parseFrame, type StreamFrame } from '@/lib/chat/stream-frames'

export { parseAgentSseLine, splitSseBuffer, type AgentStreamEvent } from '@/lib/chat/frame-stream'

export {
  applyToolCallFrame,
  EMPTY_AGENT_TOOL_CALL_STATE,
  type AgentStreamToolCall,
  type AgentToolCallState,
} from '@/lib/chat/tool-call-fold'

/**
 * Read a frame stream to its end, handing each frame to `onFrame` in order
 * (keep-alive comments, blank lines and unrecognised payloads are skipped —
 * `parseFrame`). `onFrame` returns true to stop reading (a terminal frame the
 * surface treats as the end). Resolves `'stopped'` when it did, `'ended'` when
 * the stream closed. Throws when the response has no body; an aborted request
 * rejects with the fetch's `AbortError`.
 */
export function readFrameStream(
  res: Response,
  onFrame: (frame: StreamFrame) => boolean | void,
): Promise<'ended' | 'stopped'> {
  return readFramesWith(res, onFrame, parseFrame)
}
