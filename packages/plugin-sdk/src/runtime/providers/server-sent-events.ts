/**
 * A reader for Server-Sent Events (`text/event-stream`) over a `fetch` body.
 *
 * A provider that streams over `fetch` instead of a vendor SDK reads its
 * answer as events: `data:` lines grouped into an event by a blank line.
 * {@link readServerSentEvents} does the byte and line work once, as the HTML
 * standard's event-stream parser does it, so a provider only parses each
 * event's `data`.
 *
 * Nothing here imports a third-party package.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/server-sent-events
 */

/** One dispatched event. */
export interface ServerSentEvent {
  /** The `event:` field, or `'message'` when the event named none. */
  event: string;
  /** The `data:` lines, joined with `\n`. */
  data: string;
  /** The last `id:` seen on the stream so far, or `''`. */
  id: string;
}

/** The `code` of the error thrown when the stream ends inside an event. */
export const SSE_INCOMPLETE_EVENT = 'SSE_INCOMPLETE_EVENT';

/**
 * Read a `text/event-stream` body as events, in order.
 *
 * Lines end at CRLF, LF or CR, wherever the byte chunks split them (a
 * multi-byte character cut across two chunks is decoded whole, and a leading
 * byte-order mark is dropped). A blank line dispatches the event built so far;
 * an event with no `data` line is not dispatched. `data:` lines join with
 * `\n`; one space after a field's colon is dropped; a line starting with `:`
 * is a comment; `retry:` and unknown fields are ignored; an `id` holding NUL
 * is ignored.
 *
 * Unlike a browser's `EventSource`, which drops an event the connection cut
 * off, a body that ends inside an event (`data` gathered, or a line begun,
 * with no blank line after) is an error with `code` {@link SSE_INCOMPLETE_EVENT}:
 * to a provider a cut-off stream is a failure, not a shorter answer. Trailing
 * blank lines and whitespace-only text are not an event.
 *
 * If the consumer stops early, the body is cancelled, so the connection is
 * released. A body read error reaches the consumer as it was thrown.
 *
 * @param body - The response body (`response.body`)
 * @returns The events, as they complete
 * @throws Error `'Response body is empty'` when there is no body; an error
 *   with `code` `SSE_INCOMPLETE_EVENT` when the stream ends inside an event
 */
export async function* readServerSentEvents(
  body: ReadableStream<Uint8Array> | null | undefined
): AsyncGenerator<ServerSentEvent> {
  if (!body) {
    throw new Error('Response body is empty');
  }
  const reader = body.getReader();
  const decoder = new TextDecoder('utf-8');

  let buffer = '';
  // A CR ended the last line; an LF at the start of the next chunk belongs to it.
  let skipLeadingLF = false;
  let data: string[] = [];
  let eventType = '';
  let lastId = '';
  let finished = false;

  function* takeLines(final: boolean): Generator<string> {
    let start = 0;
    if (skipLeadingLF && buffer.startsWith('\n')) start = 1;
    skipLeadingLF = false;
    for (let i = start; i < buffer.length; i++) {
      const ch = buffer[i];
      if (ch !== '\n' && ch !== '\r') continue;
      const line = buffer.slice(start, i);
      if (ch === '\r') {
        if (i + 1 < buffer.length) {
          if (buffer[i + 1] === '\n') i++;
        } else if (!final) {
          skipLeadingLF = true;
        }
      }
      start = i + 1;
      yield line;
    }
    buffer = buffer.slice(start);
  }

  /** Apply one line; returns the event a blank line dispatches. */
  function applyLine(line: string): ServerSentEvent | undefined {
    if (line === '') {
      const event = data.length > 0 ? { event: eventType || 'message', data: data.join('\n'), id: lastId } : undefined;
      data = [];
      eventType = '';
      return event;
    }
    if (line.startsWith(':')) return undefined;
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'data':
        data.push(value);
        break;
      case 'event':
        eventType = value;
        break;
      case 'id':
        if (!value.includes('\0')) lastId = value;
        break;
      default:
        // `retry` and unknown fields.
        break;
    }
    return undefined;
  }

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        buffer += decoder.decode();
        for (const line of takeLines(true)) {
          const event = applyLine(line);
          if (event) yield event;
        }
        finished = true;
        if (data.length > 0 || buffer.trim() !== '') {
          throw Object.assign(new Error('The event stream ended inside an event'), { code: SSE_INCOMPLETE_EVENT });
        }
        return;
      }
      // The decoder drops a leading byte-order mark itself.
      buffer += decoder.decode(value, { stream: true });
      for (const line of takeLines(false)) {
        const event = applyLine(line);
        if (event) yield event;
      }
    }
  } finally {
    if (!finished) {
      // Left early (or the body failed): hang up rather than leave the
      // connection half-read.
      await reader.cancel().catch(() => undefined);
    }
    reader.releaseLock();
  }
}
