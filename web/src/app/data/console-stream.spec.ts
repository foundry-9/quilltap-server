import { afterEach, describe, expect, it, vi } from 'vitest';

import { consoleStream } from './console-stream';

afterEach(() => vi.unstubAllGlobals());

/** A reply whose frames a spec sends one at a time. */
function openReply() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c) });
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    init.signal?.addEventListener('abort', () => controller.error(new DOMException('gone', 'AbortError')));
    return new Response(body);
  });
  vi.stubGlobal('fetch', fetcher);
  const tick = () => new Promise((resolve) => setTimeout(resolve));
  return {
    fetcher,
    frame: async (frame: unknown) => {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`));
      await tick();
    },
    close: async () => {
      controller.close();
      await tick();
    },
    tick,
  };
}

describe('a console’s turn', () => {
  it('folds the reply, the reasoning and the tools, and clears them when it settles', async () => {
    const reply = openReply();
    const onMessageComplete = vi.fn();
    const stream = consoleStream({ apiBase: '/api/v1/calliope', onMessageComplete });
    const sent = stream.send('c1', 'Hello', ['f1'], { body: { extra: 1 } });
    await reply.tick();
    expect(reply.fetcher.mock.calls[0][0]).toBe('/api/v1/calliope/c1/messages');
    expect(JSON.parse(reply.fetcher.mock.calls[0][1].body as string)).toEqual({ extra: 1, content: 'Hello', fileIds: ['f1'] });
    expect(stream.isStreaming()).toBe(true);
    await reply.frame({ kind: 'reasoning', text: 'Let me' });
    await reply.frame({ kind: 'reasoning', text: 'Let me look' });
    await reply.frame({ kind: 'content', text: 'One moment' });
    await reply.frame({ kind: 'toolsDetected', names: ['theme_read_draft'], arguments: [{}] });
    await reply.frame({ kind: 'status', status: { stage: 'tools', message: 'Working' } });
    expect(stream.reasoning()).toBe('Let me look');
    expect(stream.content()).toBe('');
    expect(stream.isExecutingTools()).toBe(true);
    expect(stream.toolCalls()).toMatchObject([{ name: 'theme_read_draft', pending: true }]);
    expect(stream.toolBatchMarks()).toEqual([{ reasoningLength: 11, toolIndex: 0 }]);
    await reply.frame({ kind: 'toolResult', index: 0, name: 'theme_read_draft', success: true });
    expect(stream.toolCalls()).toMatchObject([{ pending: false, success: true }]);
    await reply.frame({ kind: 'content', text: 'Good ' });
    await reply.frame({ kind: 'content', text: 'evening' });
    expect(stream.content()).toBe('Good evening');
    expect(stream.isExecutingTools()).toBe(false);
    await reply.frame({ kind: 'done', outcome: 'finished', messageId: 'm1', usage: null, cacheUsage: null, attachmentResults: null, toolsExecuted: false });
    expect(onMessageComplete).toHaveBeenCalledWith('m1');
    expect([stream.content(), stream.reasoning(), stream.toolCalls().length]).toEqual(['', '', 0]);
    await reply.close();
    await sent;
    expect(stream.isStreaming()).toBe(false);
    expect(stream.error()).toBeNull();
  });

  it('says a failure that came in the stream', async () => {
    const reply = openReply();
    const stream = consoleStream({ apiBase: '/x' });
    const sent = stream.send('c1', 'Hello');
    await reply.tick();
    await reply.frame({ kind: 'error', message: 'The line went dead', errorType: 'provider', details: '' });
    await sent;
    expect(stream.error()).toBe('The line went dead');
    expect(stream.isStreaming()).toBe(false);
  });

  it('says the server’s reason, unless the caller takes the refusal', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'No tools here' }), { status: 422 }));
    const stream = consoleStream({ apiBase: '/x' });
    await stream.send('c1', 'Hello');
    expect(stream.error()).toBe('No tools here');
    const onRefused = vi.fn(() => true);
    await stream.send('c1', 'Hello', undefined, { onRefused });
    expect(onRefused).toHaveBeenCalledWith(422, { error: 'No tools here' });
    expect(stream.error()).toBeNull();
    expect(stream.isStreaming()).toBe(false);
  });

  it('ends quietly when stopped', async () => {
    const reply = openReply();
    const stream = consoleStream({ apiBase: '/x' });
    const sent = stream.send('c1', 'Hello');
    await reply.tick();
    await reply.frame({ kind: 'content', text: 'Half a' });
    expect(stream.content()).toBe('Half a');
    stream.stop();
    await sent;
    expect(stream.content()).toBe('');
    expect(stream.isStreaming()).toBe(false);
    expect(stream.error()).toBeNull();
  });
});
