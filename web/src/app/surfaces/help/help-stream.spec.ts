import { ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING } from '@/lib/ui/salon/stream-helpers';

import { helpStream } from './help-stream';
import { done, heldReply, reply, server } from './testing';

afterEach(() => vi.unstubAllGlobals());

const POST = 'POST /api/v1/help-chats/chat-1/messages';
const STOP = 'POST /api/v1/help-chats/chat-1?action=stop-turn';

describe('a help chat’s turn', () => {
  it('streams two characters, collects the pages they point to, and ends with the chain', async () => {
    const { to } = server({
      [POST]: reply(
        { kind: 'toolsDetected', names: ['help_navigate', 'help_search'], arguments: [{}, {}] },
        { kind: 'status', status: { stage: 'tool_executing', message: 'Looking…' } },
        { kind: 'toolResult', index: 0, name: 'help_navigate', success: true, result: { url: '/aurora' } },
        {
          kind: 'toolResult',
          index: 1,
          name: 'help_search',
          success: true,
          result: JSON.stringify({ results: [{ url: '/prospero', title: 'Projects' }, { url: '/aurora' }, { url: 'https://elsewhere' }, null] }),
        },
        { kind: 'toolResult', index: 0, name: 'help_navigate', success: false, error: 'no page', result: null },
        { kind: 'toolResult', index: 0, name: 'help_navigate', success: true, result: 'not JSON' },
        { kind: 'content', text: 'Right this ' },
        { kind: 'content', text: 'way.' },
        done('m-1'),
        { kind: 'turnStart', participantId: 'p-2', characterName: 'Basil', chainDepth: 1 },
        { kind: 'content', text: 'And here.' },
        done('m-2'),
        { kind: 'chainComplete', reason: 'cycle_complete', nextSpeakerId: null, chainDepth: 1 },
        { kind: 'error', message: 'never read', errorType: 'x', details: '' },
      ),
    });
    const completed = vi.fn();
    const stream = helpStream(completed, vi.fn());
    expect(await stream.send('chat-1', 'Where are the characters?')).toBe('finished');

    expect(to(POST)[0].body).toEqual({ content: 'Where are the characters?' });
    expect(completed.mock.calls).toEqual([['chat-1'], ['chat-1']]);
    expect(stream.navigationLinks()).toEqual([{ url: '/aurora', label: 'Characters' }]);
    expect(stream.suggestedLinks()).toEqual([{ url: '/prospero', label: 'Projects' }]);
    expect(stream.participantId()).toBe('p-2');
    expect(stream.isStreaming()).toBe(false);
    expect(stream.content()).toBe('');
    expect(stream.error()).toBeNull();
  });

  it.each([true, undefined])('warns that a reply may be missing its ending when its done frame says so: %s (#1107)', async (endedWithoutReason) => {
    server({ [POST]: reply({ kind: 'content', text: 'Right this' }, { ...done('m-1'), endedWithoutReason }) });
    const completed = vi.fn();
    const warned = vi.fn();
    const stream = helpStream(completed, warned);
    expect(await stream.send('chat-1', 'Where are the characters?')).toBe('finished');
    expect(warned.mock.calls).toEqual(endedWithoutReason ? [[ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING]] : []);
    expect(completed).toHaveBeenCalledWith('chat-1');
    expect(stream.error()).toBeNull();
  });

  it('shows the words as they come, and clears them when tools go to work', async () => {
    const held = heldReply();
    server({ [POST]: () => held.response });
    const stream = helpStream(() => {}, vi.fn());
    const sent = stream.send('chat-1', 'Hello?');
    held.frame({ kind: 'content', text: 'Let me ' });
    held.frame({ kind: 'content', text: 'look.' });
    await vi.waitFor(() => expect(stream.content()).toBe('Let me look.'));
    held.frame({ kind: 'status', status: { stage: 'tool_executing', message: 'Looking…' } });
    await vi.waitFor(() => expect(stream.isExecutingTools()).toBe(true));
    expect(stream.content()).toBe('');
    held.close();
    expect(await sent).toBe('finished');
  });

  it('ends on an error frame with its message, and on a refusal with the server’s', async () => {
    const { table } = server({ [POST]: reply({ kind: 'error', message: 'No help characters', errorType: 'fatal_error', details: '' }) });
    const stream = helpStream(() => {}, vi.fn());
    expect(await stream.send('chat-1', 'Hello?')).toBe('failed');
    expect(stream.error()).toBe('No help characters');
    expect(stream.isStreaming()).toBe(false);

    table[POST] = () => new Response(JSON.stringify({ error: 'Help chat not found' }), { status: 404 });
    expect(await stream.send('chat-1', 'Hello?')).toBe('failed');
    expect(stream.error()).toBe('Help chat not found');
    table[POST] = () => new Response('<html>', { status: 500 });
    await stream.send('chat-1', 'Hello?');
    expect(stream.error()).toBe('Failed to send message');
  });

  it('stopped, asks the server to end it, and reads on until it has', async () => {
    const held = heldReply();
    const { to } = server({ [POST]: () => held.response, [STOP]: { stopped: 1, settled: true } });
    const completed = vi.fn();
    const stream = helpStream(completed, vi.fn());
    const sent = stream.send('chat-1', 'Hello?');
    held.frame({ kind: 'content', text: 'Let me' });
    await vi.waitFor(() => expect(stream.content()).toBe('Let me'));
    await stream.stop();
    expect(to(STOP)).toHaveLength(1);
    expect([stream.isStreaming(), stream.isStopping(), stream.content()]).toEqual([true, true, 'Let me']);
    held.frame(done('m-1'));
    held.close();
    expect(await sent).toBe('finished');
    expect(completed).toHaveBeenCalledWith('chat-1');
    expect([stream.isStreaming(), stream.isStopping()]).toEqual([false, false]);
  });

  it('left before the server had opened its run, is stopped there once it has', async () => {
    let open!: (response: Response) => void;
    let stopped = 0;
    const { to } = server({ [POST]: () => new Promise((resolve) => (open = resolve)), [STOP]: () => ({ stopped, settled: true }) });
    const stream = helpStream(() => {}, vi.fn());
    const sent = stream.send('chat-1', 'Hello?');
    await vi.waitFor(() => expect(to(POST)).toHaveLength(1));
    stream.leave();
    await vi.waitFor(() => expect(to(STOP)).toHaveLength(1));
    stopped = 1;
    const held = heldReply();
    open(held.response);
    await vi.waitFor(() => expect(to(STOP)).toHaveLength(2));
    held.close();
    expect(await sent).toBe('left');
  });

  it('left for another conversation, takes its words, its pages and its error with it', async () => {
    const held = heldReply();
    const { to } = server({ [POST]: () => held.response, [STOP]: { stopped: 1, settled: true } });
    const completed = vi.fn();
    const stream = helpStream(completed, vi.fn());
    const sent = stream.send('chat-1', 'Hello?');
    held.frame({ kind: 'toolResult', index: 0, name: 'help_navigate', success: true, result: { url: '/aurora' } });
    await vi.waitFor(() => expect(stream.navigationLinks()).toHaveLength(1));
    stream.leave();
    expect(to(STOP)).toHaveLength(1);
    expect(stream.isStreaming()).toBe(false);
    expect(stream.navigationLinks()).toEqual([]);
    held.frame({ kind: 'content', text: 'too late' });
    held.frame(done('m-1'));
    held.close();
    expect(await sent).toBe('left');
    expect(stream.content()).toBe('');
    expect(completed).not.toHaveBeenCalled();
  });
});
