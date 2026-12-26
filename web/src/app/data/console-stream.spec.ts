import { afterEach, describe, expect, it, vi } from 'vitest';

import { ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING } from '@/lib/ui/salon/stream-helpers';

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
    const stream = consoleStream({ apiBase: '/api/v1/calliope', onMessageComplete, onWarning: vi.fn() });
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

  it.each([true, undefined])('warns that a reply may be missing its ending when its done frame says so: %s (#1107)', async (endedWithoutReason) => {
    const reply = openReply();
    const onMessageComplete = vi.fn();
    const onWarning = vi.fn();
    const stream = consoleStream({ apiBase: '/x', onMessageComplete, onWarning });
    const sent = stream.send('c1', 'Hello');
    await reply.tick();
    await reply.frame({ kind: 'content', text: 'Good eve' });
    await reply.frame({ kind: 'done', outcome: 'finished', messageId: 'm1', usage: null, cacheUsage: null, attachmentResults: null, toolsExecuted: false, endedWithoutReason });
    await reply.close();
    await sent;
    expect(onWarning.mock.calls).toEqual(endedWithoutReason ? [[ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING]] : []);
    expect(onMessageComplete).toHaveBeenCalledWith('m1');
    expect(stream.error()).toBeNull();
  });

  it('says a failure that came in the stream', async () => {
    const reply = openReply();
    const stream = consoleStream({ apiBase: '/x', onWarning: vi.fn() });
    const sent = stream.send('c1', 'Hello');
    await reply.tick();
    await reply.frame({ kind: 'error', message: 'The line went dead', errorType: 'provider', details: '' });
    await sent;
    expect(stream.error()).toBe('The line went dead');
    expect(stream.isStreaming()).toBe(false);
  });

  it('says the server’s reason, unless the caller takes the refusal', async () => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'No tools here' }), { status: 422 }));
    const stream = consoleStream({ apiBase: '/x', onWarning: vi.fn() });
    await stream.send('c1', 'Hello');
    expect(stream.error()).toBe('No tools here');
    const onRefused = vi.fn(() => true);
    await stream.send('c1', 'Hello', undefined, { onRefused });
    expect(onRefused).toHaveBeenCalledWith(422, { error: 'No tools here' });
    expect(stream.error()).toBeNull();
    expect(stream.isStreaming()).toBe(false);
  });

  describe('Stop', () => {
    const STOP = '/api/v1/calliope/c1?action=stop-turn';

    /** A console whose message answers `answer()`, and whose Stop answers `stopped()`. */
    function asked(answer: () => Promise<Response>, stopped: () => Response) {
      const stops: string[] = [];
      let signal: AbortSignal | null | undefined;
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        if (url === STOP) {
          stops.push(init.method!);
          return stopped();
        }
        signal = init.signal;
        return answer();
      });
      const stream = consoleStream({ apiBase: '/api/v1/calliope', onWarning: vi.fn() });
      return { stream, stops, sent: stream.send('c1', 'Hello'), aborted: () => signal?.aborted };
    }
    const says = (count: number) => () => new Response(JSON.stringify({ stopped: count, settled: true }));
    const tick = () => new Promise((resolve) => setTimeout(resolve));

    function held() {
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const response = new Response(new ReadableStream<Uint8Array>({ start: (own) => void (controller = own) }));
      return {
        response,
        frame: (frame: object) => controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`)),
        close: () => controller.close(),
      };
    }

    it('asks the server to end the run, and reads on until it has', async () => {
      const reply = held();
      const { stream, stops, sent, aborted } = asked(async () => reply.response, says(1));
      await tick();
      reply.frame({ kind: 'content', text: 'Half a' });
      await tick();
      await stream.stop();
      expect(stops).toEqual(['POST']);
      expect(aborted()).toBe(false);
      expect(stream.isStopping()).toBe(true);
      expect(stream.content()).toBe('Half a');
      await stream.stop();
      expect(stops).toHaveLength(1);
      reply.frame({ kind: 'done', outcome: 'finished', messageId: 'm1', usage: null, cacheUsage: null, attachmentResults: null, toolsExecuted: false });
      reply.close();
      await sent;
      expect([stream.isStreaming(), stream.isStopping(), stream.content(), stream.error()]).toEqual([false, false, '', null]);
    });

    it('asks again when the run opens after the first asking', async () => {
      const reply = held();
      let open!: (response: Response) => void;
      let count = 0;
      const { stream, stops, sent } = asked(() => new Promise((resolve) => (open = resolve)), () => says(count)());
      await tick();
      await stream.stop();
      expect(stops).toHaveLength(1);
      count = 1;
      open(reply.response);
      await tick();
      expect(stops).toHaveLength(2);
      reply.close();
      await sent;
      expect(stream.isStreaming()).toBe(false);
    });

    it('says when the server could not be told, and may be pressed again', async () => {
      const reply = held();
      let up = false;
      const { stream, stops, sent } = asked(async () => reply.response, () => (up ? says(1)() : new Response('{}', { status: 503 })));
      await tick();
      await stream.stop();
      expect(stream.error()).toContain('never reached the server');
      expect(stream.isStreaming()).toBe(true);
      expect(stream.isStopping()).toBe(false);
      up = true;
      await stream.stop();
      expect(stops).toHaveLength(2);
      expect(stream.error()).toBeNull();
      reply.close();
      await sent;
    });
  });
});
