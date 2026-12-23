import type { GenerationRequest } from '@/lib/ui/image-generation/attempts';

import { jsonResponse } from '../../testing/query-harness';
import { GenerationSession } from './generation-session';
import { PICTURES } from './testing';

const REQUEST: GenerationRequest = {
  profileId: 'prof-lens',
  profileName: 'Brass Lens',
  provider: 'OPENAI',
  model: 'img-a',
  prompt: 'A kite',
  count: 1,
  options: {},
  useScene: false,
};

/** A fetch whose stage stream and answer the spec drives. */
function driven() {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  let answer!: (response: Response) => void;
  let reader: AbortSignal | null | undefined;
  const order: string[] = [];
  vi.stubGlobal('fetch', (url: string, init?: RequestInit) => {
    if (url.includes('generate-progress')) {
      order.push('stages');
      reader = init?.signal;
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => {
          stream = controller;
        },
      });
      return Promise.resolve(new Response(body));
    }
    order.push('generate');
    return new Promise<Response>((resolve) => {
      answer = resolve;
    });
  });
  return {
    order,
    say: (text: string) => stream.enqueue(new TextEncoder().encode(text)),
    answer: (body: unknown) => answer(jsonResponse(body)),
    aborted: () => reader?.aborted,
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('GenerationSession', () => {
  it('follows the stages while the attempt runs, and stops listening when it is answered', async () => {
    const server = driven();
    const session = new GenerationSession();
    const done = session.generate(REQUEST);
    expect(server.order).toEqual(['stages', 'generate']);
    expect(session.isRunning()).toBe(true);
    expect(session.attempts()[0]).toMatchObject({ status: 'running', stageLabel: 'Checking the profile' });

    // A frame may arrive in pieces, and one that is not JSON is skipped.
    server.say('data: {"kind":"stage","stage":"pain');
    server.say('ting","label":"Waiting on the provider","ts":1}\n\ndata: {oops\n\n');
    await vi.waitFor(() =>
      expect(session.attempts()[0]).toMatchObject({ stage: 'painting', stageLabel: 'Waiting on the provider' }),
    );

    server.answer({ data: PICTURES, metadata: { durationMs: 12 } });
    await done;
    expect(session.attempts()[0]).toMatchObject({ status: 'succeeded', images: PICTURES, durationMs: 12 });
    expect(session.isRunning()).toBe(false);
    expect(server.aborted()).toBe(true);
  });

  it('stops listening when the surface goes away', () => {
    const server = driven();
    const session = new GenerationSession();
    void session.generate(REQUEST);
    expect(server.aborted()).toBe(false);
    session.close();
    expect(server.aborted()).toBe(true);
  });
});
