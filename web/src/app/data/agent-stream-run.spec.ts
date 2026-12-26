import { TestBed } from '@angular/core/testing';

import { ENDED_WITHOUT_REASON_DRAFT_WARNING } from '@/lib/ui/salon/stream-helpers';

import { inContext, jsonResponse } from '../testing/query-harness';
import { injectAgentStreamRun, type AgentStreamRun } from './agent-stream-run';

const WORDS = {
  cannotBegin: (status: number) => `cannot begin (${status})`,
  noBody: 'no body',
  wentQuiet: 'went quiet',
  failed: 'failed',
};

/** A stream that says `frames` and then ends, or stays open. */
function stream(frames: object[], { open = false, signal }: { open?: boolean; signal?: AbortSignal | null } = {}): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
        if (!open) controller.close();
        signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
      },
    }),
  );
}

let run: AgentStreamRun<{ subject: string }, string>;
const onWarning = vi.fn();
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock);
  run = inContext(() =>
    injectAgentStreamRun<{ subject: string }, string>({
      url: '/draft',
      readDone: ({ result }) => (typeof result['text'] === 'string' ? result['text'] : null),
      messages: WORDS,
      onWarning,
    }),
  );
});
afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  onWarning.mockReset();
});

describe('injectAgentStreamRun', () => {
  it('folds the tool calls and the reasoning, and resolves with the result', async () => {
    fetchMock.mockResolvedValue(
      stream([
        { kind: 'reasoning', text: 'Where was it' },
        { kind: 'reasoning', text: 'Where was it last seen?' },
        { kind: 'toolsDetected', names: ['search'], arguments: [{ query: 'roadster' }] },
        { kind: 'toolResult', index: 0, name: 'search', success: false },
        { kind: 'agentResult', result: { unreadable: true } },
        { kind: 'agentResult', result: { text: 'done' } },
      ]),
    );
    const going = run.run({ subject: 'car' });
    expect(run.phase()).toBe('running');
    expect(await going).toBe('done');
    expect(run.phase()).toBe('done');
    expect(run.reasoning()).toBe('Where was it last seen?');
    expect(run.toolCalls()).toMatchObject([{ name: 'search', pending: false, success: false }]);
    expect(fetchMock.mock.calls[0][0]).toBe('/draft');
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body))).toEqual({ subject: 'car' });
  });

  it('returns a result that may be missing its ending, and warns of it until the next run (#1112)', async () => {
    fetchMock.mockResolvedValueOnce(stream([{ kind: 'agentResult', result: { text: 'Rain on the' }, endedWithoutReason: true }]));
    expect(await run.run({ subject: 'car' })).toBe('Rain on the');
    expect(run.phase()).toBe('done');
    expect(run.endedWithoutReason()).toBe(true);
    expect(onWarning.mock.calls).toEqual([[ENDED_WITHOUT_REASON_DRAFT_WARNING]]);

    fetchMock.mockResolvedValueOnce(stream([{ kind: 'agentResult', result: { text: 'Rain on the cobbles.' } }]));
    expect(await run.run({ subject: 'car' })).toBe('Rain on the cobbles.');
    expect(run.endedWithoutReason()).toBe(false);
    expect(onWarning).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the server’s sentence for a refusal', () => jsonResponse({ error: 'No such profile' }, 400), 'No such profile'],
    ['the surface’s when a refusal has none', () => new Response('nope', { status: 502 }), 'cannot begin (502)'],
    ['a reply with no body', () => new Response(null), 'no body'],
    ['a stream that ends early', () => stream([{ kind: 'reasoning', text: 'hm' }]), 'went quiet'],
    ['an error frame', () => stream([{ kind: 'error', message: 'No model.', errorType: 'x', details: '' }]), 'No model.'],
  ])('says %s', async (_what, answer, message) => {
    fetchMock.mockResolvedValue(answer());
    expect(await run.run({ subject: 'car' })).toBeNull();
    expect(run.phase()).toBe('error');
    expect(run.error()).toBe(message);
  });

  it('stop aborts the request and goes back to rest', async () => {
    fetchMock.mockImplementation(async (_url, init) => stream([{ kind: 'reasoning', text: 'hm' }], { open: true, signal: init.signal }));
    const going = run.run({ subject: 'car' });
    await vi.waitFor(() => expect(run.reasoning()).toBe('hm'));
    run.stop();
    expect(await going).toBeNull();
    expect(run.phase()).toBe('idle');
    expect(run.reasoning()).toBe('');
    expect(run.error()).toBeNull();
  });

  it('a destroyed caller leaves no run going', async () => {
    let signal: AbortSignal | null | undefined;
    fetchMock.mockImplementation(async (_url, init) => {
      signal = init.signal;
      return stream([], { open: true, signal });
    });
    const going = run.run({ subject: 'car' });
    await vi.waitFor(() => expect(signal).toBeDefined());
    TestBed.resetTestingModule();
    expect(signal!.aborted).toBe(true);
    expect(await going).toBeNull();
  });
});
