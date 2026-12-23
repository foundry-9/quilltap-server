import { TestBed } from '@angular/core/testing';

import { inContext, jsonResponse } from '../testing/query-harness';
import { agentStreamRun } from './agent-stream-run';

const MESSAGES = {
  cannotBegin: (status: number) => `Could not begin (${status}).`,
  noBody: 'Nothing arrived.',
  wentQuiet: 'It went quiet.',
  failed: 'It failed.',
};
const encoder = new TextEncoder();
const line = (frame: object) => encoder.encode(`data: ${JSON.stringify(frame)}\n\n`);
const answered = (value: unknown) => ({ kind: 'agentResult', result: { value }, provider: 'a', modelName: 'm' });

/** A stream the spec writes to by hand. */
function stream(init?: RequestInit) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (given) => void (controller = given) });
  init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
  return { response: new Response(body, { status: 200 }), write: (frame: object) => controller.enqueue(line(frame)), end: () => controller.close() };
}

const create = () =>
  inContext(() =>
    agentStreamRun<{ ask: string }, string>({
      url: '/api/v1/ask',
      readDone: (frame) => (typeof frame.result['value'] === 'string' ? frame.result['value'] : null),
      messages: MESSAGES,
    }),
  );

/** Every run's stream, newest last. */
let streams: ReturnType<typeof stream>[];
const fetched = vi.fn(async (_url: string, init?: RequestInit) => {
  const opened = stream(init);
  streams.push(opened);
  return opened.response;
});

beforeEach(() => {
  streams = [];
  vi.stubGlobal('fetch', fetched);
  TestBed.configureTestingModule({});
});
afterEach(() => {
  TestBed.resetTestingModule();
  vi.unstubAllGlobals();
  fetched.mockClear();
});

describe('agentStreamRun', () => {
  it('folds the stream as it comes, and answers with its result', async () => {
    const run = create();
    expect(run.phase()).toBe('idle');
    const outcome = run.run({ ask: 'a hat' });
    expect(run.phase()).toBe('running');
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    expect(JSON.parse(String(fetched.mock.calls[0][1]!.body))).toEqual({ ask: 'a hat' });
    streams[0].write({ kind: 'toolsDetected', names: ['search'], arguments: [{ query: 'hats' }] });
    streams[0].write({ kind: 'reasoning', text: 'Hm' });
    streams[0].write({ kind: 'reasoning', text: 'Hm, a hat' });
    await vi.waitFor(() => expect(run.reasoning()).toBe('Hm, a hat'));
    expect(run.toolCalls()).toMatchObject([{ name: 'search', pending: true }]);
    streams[0].write({ kind: 'toolResult', index: 0, name: 'search', success: true, result: null });
    // A result that cannot be read is passed over.
    streams[0].write(answered(7));
    streams[0].write(answered('a bowler'));
    expect(await outcome).toBe('a bowler');
    expect(run.phase()).toBe('done');
    expect(run.result()).toBe('a bowler');
    expect(run.toolCalls()).toMatchObject([{ pending: false, success: true }]);
    run.reset();
    expect([run.phase(), run.result()]).toEqual(['idle', null]);
  });

  it('says what went wrong: the stream’s word, silence, or a refusal', async () => {
    const run = create();
    const told = run.run({ ask: '' });
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    streams[0].write({ kind: 'error', message: 'No such hat', errorType: 'x', details: '' });
    expect(await told).toBeNull();
    expect([run.phase(), run.error()]).toEqual(['error', 'No such hat']);

    const quiet = run.run({ ask: '' });
    await vi.waitFor(() => expect(streams).toHaveLength(2));
    streams[1].end();
    expect(await quiet).toBeNull();
    expect(run.error()).toBe('It went quiet.');

    fetched.mockResolvedValueOnce(jsonResponse({ error: 'Not a tool user' }, 400));
    await run.run({ ask: '' });
    expect(run.error()).toBe('Not a tool user');
    fetched.mockResolvedValueOnce(new Response('', { status: 502 }));
    await run.run({ ask: '' });
    expect(run.error()).toBe('Could not begin (502).');
    fetched.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await run.run({ ask: '' });
    expect(run.error()).toBe('Nothing arrived.');
  });

  it('stops when told to, or when what asked for it goes, and a newer run takes the older’s place', async () => {
    const run = create();
    const stopped = run.run({ ask: '' });
    await vi.waitFor(() => expect(streams).toHaveLength(1));
    run.stop();
    expect(await stopped).toBeNull();
    expect([run.phase(), run.error()]).toEqual(['idle', null]);

    const older = run.run({ ask: 'one' });
    const newer = run.run({ ask: 'two' });
    expect(await older).toBeNull();
    expect(run.phase()).toBe('running');
    await vi.waitFor(() => expect(streams.length).toBeGreaterThanOrEqual(3));
    streams.at(-1)!.write(answered('second'));
    expect(await newer).toBe('second');

    void run.run({ ask: 'three' });
    await vi.waitFor(() => expect(fetched.mock.calls.length).toBeGreaterThanOrEqual(4));
    const { signal } = fetched.mock.calls.at(-1)![1]!;
    TestBed.resetTestingModule();
    expect(signal!.aborted).toBe(true);
  });
});
