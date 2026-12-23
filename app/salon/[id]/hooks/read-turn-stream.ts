/**
 * The Salon's turn-stream reader, bound to React's toasts and the server's
 * frame parser. The reader itself is `lib/ui/salon/read-turn-stream.ts`, which
 * the Angular Salon shares (5.0 port).
 */

import { showErrorToast, showWarningToast } from '@/lib/toast'
import { parseFrame, type GreenRoomEvent } from '@/lib/chat/stream-frames'
import {
  readGreenRoomFramesWith,
  readTurnStreamWith,
  type TurnStreamHandlers,
} from '@/lib/ui/salon/read-turn-stream'

export type { TurnStreamCallbacks, TurnStreamHandlers, TurnStreamSinks } from '@/lib/ui/salon/read-turn-stream'

export function readTurnStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  h: TurnStreamHandlers,
): Promise<string> {
  return readTurnStreamWith(reader, h, {
    parseFrame,
    showError: (message) => showErrorToast(message),
    showWarning: (message) => showWarningToast(message),
  })
}

export function readGreenRoomFrames(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onGreenRoom: (event: GreenRoomEvent) => void,
): Promise<void> {
  return readGreenRoomFramesWith(reader, onGreenRoom, { parseFrame })
}
