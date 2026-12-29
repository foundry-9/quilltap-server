import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { BareSalon, CHAT_ID, HeldTurn, SalonServer, message, openSalon } from './testing';

const IMPACT = { seenByLlm: false, memoryCount: 2, canRegenerateMemories: true };
const impactOf = (id: string) => ({ [`GET /api/v1/messages/${id}?action=edit-impact`]: { impact: IMPACT } });

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('editing a line', () => {
  const lines = () => [message('m-1', 'USER', 'At nine.', { renderedHtml: '<p>At nine.</p>' }), message('m-2', 'ASSISTANT', 'Noted.')];

  it('saves the words, drops the HTML of the old ones, and says what became of the memories', async () => {
    const server = new SalonServer(lines(), {}, { ...impactOf('m-1'), 'PUT /api/v1/messages/m-1': { message: { content: 'At ten.' }, memoryJobId: 'job', memoriesRetired: 2 } });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.startEdit(session.messages()[0]);
    session.actions.editContent.set('At ten.');
    await session.actions.saveEdit('m-1');
    expect(server.asked('PUT', '/api/v1/messages/m-1')[0].body).toEqual({ content: 'At ten.', regenerateMemories: true });
    expect(session.messages()[0]).toMatchObject({ content: 'At ten.', renderedHtml: null });
    expect(session.actions.editingId()).toBeNull();
    expect(toasts.success).toHaveBeenCalledWith('Saved. 2 memories retired; fresh ones are being drawn from the new text.');
  });

  // The old React UI opened the second editor and the words in the first were
  // gone.
  it('asks before another editor takes the place of words not saved', async () => {
    new SalonServer(lines(), {}, { ...impactOf('m-1'), ...impactOf('m-2') });
    const { session, confirm } = await openSalon(BareSalon);
    await session.actions.startEdit(session.messages()[0]);
    session.actions.editContent.set('At eleven, or');
    confirm.mockResolvedValue(false);
    await session.actions.startEdit(session.messages()[1]);
    expect(confirm.mock.calls[0][0].body).toBe('Another line is open with words you have not saved. Discard them?');
    expect(session.actions.editingId()).toBe('m-1');
    expect(session.actions.editContent()).toBe('At eleven, or');
    confirm.mockResolvedValue(true);
    await session.actions.startEdit(session.messages()[1]);
    expect(session.actions.editingId()).toBe('m-2');
    expect(session.actions.editContent()).toBe('Noted.');
  });

  // The old React UI closed the editor when the save landed, and what was typed
  // meanwhile was gone.
  it('stays open on words typed while the save was on its way', async () => {
    const server = new SalonServer(lines(), {}, impactOf('m-1'));
    let land = (_: Response) => {};
    server.answers['PUT /api/v1/messages/m-1'] = () => new Promise<Response>((resolve) => (land = resolve));
    const { session } = await openSalon(BareSalon);
    await session.actions.startEdit(session.messages()[0]);
    session.actions.editContent.set('At ten.');
    const saved = session.actions.saveEdit('m-1');
    await vi.waitFor(() => expect(server.asked('PUT', '/api/v1/messages/m-1')).toHaveLength(1));
    session.actions.editContent.set('At ten, sharp.');
    land(jsonResponse({ message: { content: 'At ten.' } }));
    await saved;
    expect(session.messages()[0].content).toBe('At ten.');
    expect(session.actions.editingId()).toBe('m-1');
    expect(session.actions.editContent()).toBe('At ten, sharp.');
  });

  it.each(['before', 'after'])('keeps an edited swipe when it is swiped away and back, %s the next read', async (when) => {
    const swipes = (words: string) => [
      message('m-1', 'ASSISTANT', 'Never.', { swipeGroupId: 'g', swipeIndex: 0 }),
      message('m-2', 'ASSISTANT', words, { swipeGroupId: 'g', swipeIndex: 1 }),
    ];
    const server = new SalonServer(swipes('Always.'), {}, { ...impactOf('m-2'), 'PUT /api/v1/messages/m-2': { message: { content: 'Often.' } } });
    const { session, realtime, until } = await openSalon(BareSalon);
    await session.actions.startEdit(session.messages()[0]);
    session.actions.editContent.set('Often.');
    await session.actions.saveEdit('m-2');
    if (when === 'after') {
      server.chat = { ...server.chat, messages: swipes('Often.') };
      const reads = () => server.asked('GET', '/api/v1/messages?').length;
      const before = reads();
      realtime.hint('chats');
      await until(() => expect(reads()).toBe(before + 1));
    }
    session.data.stepSwipe('g', 'prev');
    expect(session.messages()[0].content).toBe('Never.');
    session.data.stepSwipe('g', 'next');
    expect(session.messages()[0]).toMatchObject({ id: 'm-2', content: 'Often.' });
    await session.actions.startEdit(session.messages()[0]);
    expect(session.actions.editContent()).toBe('Often.');
  });

  it('keeps the editor open on the words when the save fails', async () => {
    new SalonServer(lines(), {}, { ...impactOf('m-1'), 'PUT /api/v1/messages/m-1': () => jsonResponse({}, 500) });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.startEdit(session.messages()[0]);
    session.actions.editContent.set('At ten.');
    await session.actions.saveEdit('m-1');
    expect(toasts.error).toHaveBeenCalledWith('Failed to update message');
    expect(session.actions.editContent()).toBe('At ten.');
    expect(session.messages()[0].content).toBe('At nine.');
  });
});

describe('deleting a line', () => {
  it('does nothing when the person says no', async () => {
    const server = new SalonServer([message('m-1', 'USER', 'Oh.')]);
    const { session, confirm } = await openSalon(BareSalon);
    confirm.mockResolvedValue(false);
    await session.actions.deleteMessage('m-1');
    expect(server.asked('DELETE', '/api/v1/messages')).toEqual([]);
    expect(session.messages()).toHaveLength(1);
  });

  it('asks what becomes of its memories, and deletes only on the answer', async () => {
    const server = new SalonServer([message('m-1', 'USER', 'Oh.')], {}, {
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 3, isSwipeGroup: false },
      'DELETE /api/v1/messages/m-1?memoryAction=KEEP_MEMORIES&skipConfirmation=true': { memoriesDeleted: 0 },
    });
    const { session } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    expect(session.actions.memoryQuestion()?.memoryCount).toBe(3);
    expect(session.messages()).toHaveLength(1);
    await session.actions.answerMemoryQuestion('KEEP_MEMORIES', false);
    expect(session.messages()).toEqual([]);
    expect(session.actions.memoryQuestion()).toBeNull();
    expect(server.asked('DELETE', '/api/v1/messages')).toHaveLength(2);
  });

  it.each([
    ['the settings have loaded', { memoryCascadePreferences: { onMessageDelete: 'ASK_EVERY_TIME', onSwipeRegenerate: 'KEEP_MEMORIES' } }],
    ['the settings have not loaded', {}],
  ])('remembers the answer and nothing else, when %s', async (_when, settings) => {
    const server = new SalonServer([message('m-1', 'USER', 'Oh.')], {}, {
      settings,
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 3, isSwipeGroup: false },
    });
    const { session } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    await session.actions.answerMemoryQuestion('KEEP_MEMORIES', true);
    expect(server.asked('PUT', '/api/v1/settings/chat').map((one) => one.body)).toEqual([
      { memoryCascadePreferences: { onMessageDelete: 'KEEP_MEMORIES' } },
    ]);
  });

  it('counts the swipes that go with it', async () => {
    new SalonServer([
      message('m-1', 'ASSISTANT', 'Never.', { swipeGroupId: 'g', swipeIndex: 0 }),
      message('m-2', 'ASSISTANT', 'Always.', { swipeGroupId: 'g', swipeIndex: 1 }),
    ]);
    const { session, confirm } = await openSalon(BareSalon);
    confirm.mockResolvedValue(false);
    await session.actions.deleteMessage(session.messages()[0].id);
    expect(confirm.mock.calls[0][0].confirmLabel).toBe('Delete all 2 swipes');
  });
});

describe('resending a line', () => {
  const lost = () => [message('m-1', 'ASSISTANT', 'Yes?'), message('m-2', 'USER', 'Any news?\n[Attached: map.png]', { attachments: [{ id: 'f', filename: 'map.png', filepath: 'files/map.png', mimeType: 'image/png' }] })];

  it('takes the line and its files back into the composer', async () => {
    new SalonServer(lost(), {}, { 'DELETE /api/v1/messages/m-2': { deleted: true } });
    const { session } = await openSalon(BareSalon);
    await session.resend(session.messages()[1]);
    expect(session.composer.text()).toBe('Any news?');
    expect(session.composer.attachedFiles().map((f) => f.url)).toEqual(['/files/map.png']);
    expect(session.messages().map((m) => m.id)).toEqual(['m-1']);
    expect(session.composer.factArmed()).toBe(false);
  });

  it('takes a fact back as a fact', async () => {
    new SalonServer([message('m-1', 'USER', 'The bridge fell.', { isEstablishedFact: true })], {}, { 'DELETE /api/v1/messages/m-1': { deleted: true } });
    const { session } = await openSalon(BareSalon);
    await session.resend(session.messages()[0]);
    expect(session.composer.text()).toBe('The bridge fell.');
    expect(session.composer.factArmed()).toBe(true);
  });

  // The old React UI wrote the line over whatever was there.
  it('keeps the words already in the composer, below it', async () => {
    new SalonServer(lost(), {}, { 'DELETE /api/v1/messages/m-2': { deleted: true } });
    const { session } = await openSalon(BareSalon);
    session.composer.setText('A new thought.');
    await session.resend(session.messages()[1]);
    expect(session.composer.text()).toBe('Any news?\n\nA new thought.');
  });

  // The old React UI took the server's question for a delete: the line stayed saved, and was then sent a
  // second time.
  it('really deletes a line that memories hang on, and keeps the memories', async () => {
    const forced = '/api/v1/messages/m-2?memoryAction=KEEP_MEMORIES&skipConfirmation=true';
    const server = new SalonServer(lost(), {}, {
      'DELETE /api/v1/messages/m-2': { requiresConfirmation: true, memoryCount: 1, isSwipeGroup: false },
      [`DELETE ${forced}`]: { memoriesDeleted: 0 },
    });
    const { session } = await openSalon(BareSalon);
    await session.resend(session.messages()[1]);
    expect(server.asked('DELETE', forced)).toHaveLength(1);
  });

  it('leaves everything where it is when the line cannot be deleted', async () => {
    new SalonServer(lost(), {}, { 'DELETE /api/v1/messages/m-2': () => jsonResponse({}, 500) });
    const { session, toasts } = await openSalon(BareSalon);
    await session.resend(session.messages()[1]);
    expect(session.composer.text()).toBe('');
    expect(session.messages()).toHaveLength(2);
    expect(toasts.error).toHaveBeenCalledWith('Failed to delete original message');
  });
});

describe('regenerating a line', () => {
  const url = '/api/v1/messages/m-1?action=swipe&stream=1';
  const sse = (...frames: object[]) =>
    new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join(''), { headers: { 'Content-Type': 'text/event-stream' } });

  it('shows the new answer when it lands, with the old one a step back', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')]);
    const { session } = await openSalon(BareSalon);
    server.answers[`POST ${url}`] = () => {
      server.chat = { ...server.chat, messages: [
        message('m-1', 'ASSISTANT', 'Never.', { swipeGroupId: 'g', swipeIndex: 0 }),
        message('m-2', 'ASSISTANT', 'Always.', { swipeGroupId: 'g', swipeIndex: 1 }),
      ] };
      return sse({ kind: 'content', text: 'Always.' }, { kind: 'swipeDone', message: { id: 'm-2', role: 'ASSISTANT', content: 'Always.', createdAt: '2026-11-02T09:00:00.000Z' } });
    };
    await session.regeneration.regenerate('m-1');
    expect(session.messages().map((m) => m.content)).toEqual(['Always.']);
    expect(session.data.swipeStates()['g']).toMatchObject({ current: 1, total: 2 });
    session.data.stepSwipe('g', 'prev');
    expect(session.messages().map((m) => m.content)).toEqual(['Never.']);
    session.data.stepSwipe('g', 'prev');
    expect(session.data.swipeStates()['g'].current).toBe(0);
  });

  it('warns when the provider never said why the new answer stopped (#1091)', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')]);
    const { session, toasts } = await openSalon(BareSalon);
    server.answers[`POST ${url}`] = () =>
      sse({ kind: 'swipeDone', endedWithoutReason: true, message: { id: 'm-2', role: 'ASSISTANT', content: 'Alw', createdAt: '2026-11-02T09:00:00.000Z' } });
    await session.regeneration.regenerate('m-1');
    expect(toasts.warning).toHaveBeenCalledWith(expect.stringContaining('may be missing its ending'));
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it('is stopped through the server, keeps the old answer, and is not taken for another’s run', async () => {
    const stop = `POST /api/v1/chats/${CHAT_ID}?action=stop-turn`;
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, { [stop]: { stopped: 1 } });
    const { session, toasts, until } = await openSalon(BareSalon);
    const roll = new HeldTurn();
    server.answers[`POST ${url}`] = roll.response;
    const rolled = session.regeneration.regenerate('m-1');
    roll.frame({ kind: 'content', text: 'Alw' });
    await until(() => expect(session.regeneration.state()?.content).toBe('Alw'));
    server.chat = { ...server.chat, runOpen: true };
    await session.data.fetchChat();
    expect(session.streams.responding()).toBe(false);
    expect(session.streams.stoppable()).toBe(true);

    await session.streams.stop();
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}?action=stop-turn`)).toHaveLength(1);
    server.chat = { ...server.chat, runOpen: false };
    roll.frame({ kind: 'error', message: 'Stopped', errorType: 'stopped', details: 'The original line is kept.' });
    roll.end();
    await rolled;
    expect(session.streams.stoppable()).toBe(false);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(session.messages().map((m) => m.content)).toEqual(['Never.']);
  });

  it('says why when the server refuses it beside an open run, and shows that run', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, {
      [`POST ${url}`]: () => jsonResponse({ error: 'A reply is still being written.', code: 'RUN_OPEN' }, 409),
    });
    const { session, toasts, until } = await openSalon(BareSalon);
    server.answers[`GET /api/v1/messages?chatId=${CHAT_ID}&action=transcript`] = () => ({ messages: server.chat.messages, runOpen: true });
    await session.regeneration.regenerate('m-1');
    expect(toasts.error.mock.calls[0][0]).toContain('A reply is still being written.');
    await until(() => expect(session.streams.responding()).toBe(true));
  });

  it('keeps the old answer, and says why, when there is no new one', async () => {
    new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, {
      [`POST ${url}`]: () => sse({ kind: 'error', message: 'The desk is shut', errorType: 'provider', details: 'try later' }),
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.regeneration.regenerate('m-1');
    expect(toasts.error).toHaveBeenCalledWith('The desk is shut: try later');
    expect(session.messages().map((m) => m.content)).toEqual(['Never.']);
    expect(session.regeneration.running()).toBe(false);
  });
});
