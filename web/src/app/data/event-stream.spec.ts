import { afterEach, describe, expect, it, vi } from 'vitest';

import { postEventStream } from './event-stream';

const encoder = new TextEncoder();

function answer(chunks: string[], status = 200): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status },
  );
}

const ask = (onEvent: (event: { type: string }) => void) =>
  postEventStream<{ type: string }>('/x', { body: { a: 1 }, signal: new AbortController().signal, failure: 'It would not begin' }, onEvent);

describe('postEventStream', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('hands over each event in order, whole however the bytes were cut', async () => {
    const fetchImpl = vi.fn(async () => answer(['data: {"type":"one"}\n\nda', 'ta: {"type":"two"}\n', ': keep-alive\n\ndata: {bad\n', 'data: {"type":"three"}\n\n']));
    vi.stubGlobal('fetch', fetchImpl);
    const heard: string[] = [];
    await ask((event) => heard.push(event.type));
    expect(heard).toEqual(['one', 'two', 'three']);
    expect(fetchImpl).toHaveBeenCalledWith('/x', expect.objectContaining({ method: 'POST', body: '{"a":1}' }));
  });

  it('throws the server’s reason, else the caller’s words', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'No such profile' }), { status: 404 }));
    await expect(ask(() => undefined)).rejects.toThrow('No such profile');
    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 502 }));
    await expect(ask(() => undefined)).rejects.toThrow('It would not begin');
  });
});
