/**
 * Reading a small event stream that is not made of stream frames: the AI
 * Wizard, the character optimizer and Summon From Lore each send events of
 * their own (`{ type: 'field_start', … }`). A frame stream is read by
 * `frame-stream.ts`; both split the lines with the same code
 * (`lib/chat/frame-stream.ts`).
 */

import { errorSentence } from '@/lib/api/contract/errors';

import { parseAgentSseLine, splitSseBuffer } from './frame-stream';

export interface EventStreamRequest {
  /** Sent as JSON. */
  body: unknown;
  signal: AbortSignal;
  /** Said when the server refuses and gives no reason. */
  failure: string;
}

/**
 * POST `body` and hand each event to `onEvent` in order, to the end of the
 * stream. A refusal throws an `Error` in the server's words, else in
 * `failure`; an aborted request rejects with the fetch's `AbortError`.
 */
export async function postEventStream<E extends object>(
  url: string,
  { body, signal, failure }: EventStreamRequest,
  onEvent: (event: E) => void,
): Promise<void> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
  if (!response.ok) throw new Error(errorSentence(await response.json().catch(() => null)) ?? failure);
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No response stream');

  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const { lines, rest } = splitSseBuffer(buffer, decoder.decode(value, { stream: true }));
    buffer = rest;
    for (const line of lines) {
      const event = parseAgentSseLine(line);
      if (event) onEvent(event as E);
    }
  }
}
