/**
 * Reading a server-sent event reply (spec 2 §5.4).
 *
 * A stream comes back on the response of the request that starts it. The frames
 * are read by `readFramesWith` (`lib/chat/frame-stream.ts`) and parsed against
 * the frame schema by `parseFrameWith` (`lib/chat/stream-frame-schema.ts`).
 * This file binds the two for the browser and adds the request, so a refusal is
 * one kind of error everywhere.
 *
 * `lib/chat/stream-frames.ts` itself is not imported: it holds the server's
 * encoder and the server logger, which the bundle cannot take.
 */

import { readFramesWith } from '@/lib/chat/frame-stream';
import { parseFrameWith, type StreamFrame } from '@/lib/chat/stream-frame-schema';
import { ApiFetchError } from '@/lib/query/fetcher';

export { parseAgentSseLine, splitSseBuffer } from '@/lib/chat/frame-stream';
export type { AgentStreamEvent } from '@/lib/chat/frame-stream';
export { assertNever, doneLeavesNoReply } from '@/lib/chat/stream-frame-schema';
export type { FrameOf, StreamFrame, StreamFrameKind } from '@/lib/chat/stream-frame-schema';
export { applyToolCallFrame, EMPTY_AGENT_TOOL_CALL_STATE } from '@/lib/chat/tool-call-fold';
export type { AgentStreamToolCall, AgentToolCallState } from '@/lib/chat/tool-call-fold';

/**
 * The app's only parser for a frame stream's `data:` payload. Returns null for
 * blank keep-alive payloads, chunking artefacts and anything that is not a
 * known frame; an unknown or malformed kind is logged once and ignored rather
 * than crashing a stream mid-turn.
 */
export function parseFrame(raw: string): StreamFrame | null {
  return parseFrameWith(raw, (unrecognised) => {
    console.warn('[StreamFrames] Ignoring an unrecognised stream frame', unrecognised);
  });
}

/**
 * Read a frame stream to its end, handing each frame to `onFrame` in order.
 * `onFrame` returns true to stop reading (a terminal frame the surface treats
 * as the end). Resolves `'stopped'` when it did, `'ended'` when the stream
 * closed. Throws when the response has no body.
 */
export function readFrameStream(
  res: Response,
  onFrame: (frame: StreamFrame) => boolean | void,
): Promise<'ended' | 'stopped'> {
  return readFramesWith(res, onFrame, parseFrame);
}

/**
 * Send `init` to `url` and read the frame stream it answers with, as
 * {@link readFrameStream} does.
 *
 * A refusal (a non-2xx answer) rejects with an `ApiFetchError` carrying the
 * status and the parsed error body, exactly as `apiFetch` does, so it is
 * worded by `apiErrorMessage(err, fallback)` like any other failure. An
 * aborted request rejects with the fetch's `AbortError`; pass `init.signal`.
 * `onOpen` is heard once the server has taken the request.
 */
export async function requestFrameStream(
  url: string,
  init: RequestInit,
  onFrame: (frame: StreamFrame) => boolean | void,
  onOpen?: () => void,
): Promise<'ended' | 'stopped'> {
  const res = await fetch(url, init);
  if (!res.ok) {
    let info: unknown = undefined;
    try {
      info = await res.json();
    } catch {
      // The refusal's body was not JSON.
    }
    throw new ApiFetchError(`Request to ${url} failed: ${res.status} ${res.statusText}`, res.status, info);
  }
  onOpen?.();
  return readFrameStream(res, onFrame);
}
