import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';

import {
  EMPTY_AGENT_TOOL_CALL_STATE,
  applyToolCallFrame,
  parseAgentSseLine,
  parseFrame,
  readFrameStream,
  requestFrameStream,
  splitSseBuffer,
  type StreamFrame,
} from './frame-stream';

const encoder = new TextEncoder();

/** A response whose body arrives in the given chunks. */
function streamResponse(chunks: string[], status = 200): Response {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
  return new Response(body, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

const line = (frame: StreamFrame) => `data: ${JSON.stringify(frame)}\n\n`;

describe('the stream reader', () => {
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('parseFrame', () => {
    it('reads a known frame and gives null for keep-alives and chunking artefacts', () => {
      expect(parseFrame('{"kind":"content","text":"Hello"}')).toEqual({ kind: 'content', text: 'Hello' });
      expect(parseFrame('')).toBeNull();
      expect(parseFrame('[DONE]')).toBeNull();
      expect(parseFrame('{}')).toBeNull();
      expect(parseFrame('{"kind":"cont')).toBeNull();
      expect(console.warn).not.toHaveBeenCalled();
    });

    it('ignores an unrecognised frame, saying so once per kind', () => {
      expect(parseFrame('{"kind":"spec-frame-from-a-newer-server"}')).toBeNull();
      expect(parseFrame('{"kind":"spec-frame-from-a-newer-server"}')).toBeNull();
      expect(console.warn).toHaveBeenCalledTimes(1);
      expect(console.warn).toHaveBeenCalledWith(
        '[StreamFrames] Ignoring an unrecognised stream frame',
        expect.objectContaining({ kind: 'spec-frame-from-a-newer-server' }),
      );
    });
  });

  describe('splitSseBuffer', () => {
    it('carries a partial line over to the next chunk', () => {
      const first = splitSseBuffer('', 'data: {"a":1}\ndata: {"b"');
      expect(first).toEqual({ lines: ['data: {"a":1}'], rest: 'data: {"b"' });
      const second = splitSseBuffer(first.rest, ':2}\n');
      expect(second).toEqual({ lines: ['data: {"b":2}'], rest: '' });
    });
  });

  describe('parseAgentSseLine', () => {
    it('reads a data line and skips comments, blanks, arrays and bad JSON', () => {
      expect(parseAgentSseLine('data: {"step":"draft"}')).toEqual({ step: 'draft' });
      expect(parseAgentSseLine(': keep-alive')).toBeNull();
      expect(parseAgentSseLine('data: ')).toBeNull();
      expect(parseAgentSseLine('data: [1,2]')).toBeNull();
      expect(parseAgentSseLine('data: {oops')).toBeNull();
    });
  });

  describe('readFrameStream', () => {
    it('hands over each frame in order, across chunk boundaries, skipping what is not a frame', async () => {
      const frames: StreamFrame[] = [];
      const whole = line({ kind: 'content', text: 'Good ' }) + ': keep-alive\n\n' + line({ kind: 'content', text: 'evening.' });
      const cut = Math.floor(whole.length / 2);

      const outcome = await readFrameStream(
        streamResponse([whole.slice(0, cut), whole.slice(cut), 'data: {"kind":"no-such-frame"}\n\n']),
        (frame) => {
          frames.push(frame);
        },
      );

      expect(outcome).toBe('ended');
      expect(frames).toEqual([
        { kind: 'content', text: 'Good ' },
        { kind: 'content', text: 'evening.' },
      ]);
    });

    it('stops when the caller says the frame is the end', async () => {
      const seen: string[] = [];
      const outcome = await readFrameStream(
        streamResponse([line({ kind: 'content', text: 'one' }) + line({ kind: 'content', text: 'two' })]),
        (frame) => {
          if (frame.kind === 'content') seen.push(frame.text);
          return true;
        },
      );
      expect(outcome).toBe('stopped');
      expect(seen).toEqual(['one']);
    });

    it('throws when the response has no body', async () => {
      await expect(readFrameStream(new Response(null), () => {})).rejects.toThrow('No response body');
    });
  });

  describe('requestFrameStream', () => {
    it('sends the request as given and reads the reply’s frames', async () => {
      const fetchMock = vi.fn<typeof fetch>(async () => streamResponse([line({ kind: 'content', text: 'Hello' })]));
      vi.stubGlobal('fetch', fetchMock);
      const controller = new AbortController();
      const frames: StreamFrame[] = [];

      const outcome = await requestFrameStream(
        '/api/v1/help-chats/h1/messages',
        { method: 'POST', body: '{"content":"Hi"}', signal: controller.signal },
        (frame) => {
          frames.push(frame);
        },
      );

      expect(outcome).toBe('ended');
      expect(frames).toEqual([{ kind: 'content', text: 'Hello' }]);
      expect(fetchMock).toHaveBeenCalledWith('/api/v1/help-chats/h1/messages', {
        method: 'POST',
        body: '{"content":"Hi"}',
        signal: controller.signal,
      });
    });

    it('rejects a refusal as an ApiFetchError that apiErrorMessage words', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn<typeof fetch>(
          async () => new Response(JSON.stringify({ error: 'No profile is set for the help chat' }), { status: 400 }),
        ),
      );
      const onFrame = vi.fn();

      const failure = await requestFrameStream('/api/v1/help-chats/h1/messages', { method: 'POST' }, onFrame).catch(
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(ApiFetchError);
      expect((failure as ApiFetchError).status).toBe(400);
      expect(apiErrorMessage(failure, 'The reply could not begin')).toBe('No profile is set for the help chat');
      expect(onFrame).not.toHaveBeenCalled();
    });

    it('falls back to the caller’s words when the refusal carries no sentence', async () => {
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('Bad gateway', { status: 502 })));
      const failure = await requestFrameStream('/api/v1/x', {}, () => {}).catch((error: unknown) => error);
      expect(apiErrorMessage(failure, 'The reply could not begin')).toBe('The reply could not begin');
    });

    it('lets an abort through as the fetch’s own error', async () => {
      const abort = new DOMException('The operation was aborted.', 'AbortError');
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Promise.reject(abort)));
      await expect(requestFrameStream('/api/v1/x', {}, () => {})).rejects.toBe(abort);
    });
  });

  describe('applyToolCallFrame', () => {
    it('folds a detection and its result by batch and index', () => {
      let state = EMPTY_AGENT_TOOL_CALL_STATE;
      state = applyToolCallFrame(state, {
        kind: 'toolsDetected',
        names: ['search_help', 'read_doc'],
        arguments: [{ query: 'themes' }, { path: 'help/themes.md' }],
      } as StreamFrame);
      expect(state.toolCalls.map((call) => call.pending)).toEqual([true, true]);

      state = applyToolCallFrame(state, {
        kind: 'toolResult',
        index: 1,
        name: 'read_doc',
        success: true,
        result: 'text',
      } as StreamFrame);
      expect(state.toolCalls[1]).toEqual(
        expect.objectContaining({ name: 'read_doc', pending: false, success: true, result: 'text' }),
      );

      const same = applyToolCallFrame(state, { kind: 'content', text: 'x' });
      expect(same).toBe(state);
    });
  });
});
