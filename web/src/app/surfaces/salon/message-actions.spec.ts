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
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 3, memoryCountBeyondLine: 0, savedAction: null, isSwipeGroup: false },
      'DELETE /api/v1/messages/m-1?memoryAction=KEEP_MEMORIES&skipConfirmation=true&warnedOf=0': { memoriesDeleted: 0 },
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

  it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'] as const)('a saved %s goes to the server as saved, and a question it answers with is asked', async (saved) => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Oh.')], {}, {
      settings: { memoryCascadePreferences: { onMessageDelete: saved } },
      [`DELETE /api/v1/messages/m-1?memoryAction=${saved}`]: {
        requiresConfirmation: true, memoryCount: 30, memoryCountBeyondLine: 29, savedAction: saved, memorySource: 'turn', rereadable: true, isSwipeGroup: false,
      },
      [`DELETE /api/v1/messages/m-1?memoryAction=${saved}&skipConfirmation=true&warnedOf=29`]: { success: true, memoriesDeleted: 30 },
    });
    const { session, toasts, until } = await openSalon(BareSalon);
    await until(() => expect(server.asked('GET', '/api/v1/settings/chat')).not.toEqual([]));
    await session.actions.deleteMessage('m-1');
    expect(session.actions.memoryQuestion()).toMatchObject({ memoryCount: 30, memoryCountBeyondLine: 29, savedAction: saved });
    expect(session.messages()).toHaveLength(1);
    await session.actions.answerMemoryQuestion(saved, false);
    expect(session.messages()).toEqual([]);
    expect(toasts.success).toHaveBeenCalledWith('Deleted message and 30 memories');
  });

  const answerOn = (warnedOf: number) => `/api/v1/messages/m-1?memoryAction=DELETE_MEMORIES&skipConfirmation=true&warnedOf=${warnedOf}`;
  const question = (memoryCount: number, memoryCountBeyondLine: number) => ({
    requiresConfirmation: true, memoryCount, memoryCountBeyondLine, savedAction: null, memorySource: 'turn', rereadable: true, isSwipeGroup: false, messageIds: ['m-1'],
  });

  it('asked anew by the server, it shows the new numbers, deletes nothing by itself, and goes by the next click', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Oh.')], {}, {
      'DELETE /api/v1/messages/m-1': question(2, 1),
      [`DELETE ${answerOn(1)}`]: question(22, 21),
      [`DELETE ${answerOn(21)}`]: { success: true, memoriesDeleted: 22 },
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    await session.actions.answerMemoryQuestion('DELETE_MEMORIES', false);
    expect(session.actions.memoryQuestion()).toMatchObject({ messageId: 'm-1', memoryCount: 22, memoryCountBeyondLine: 21 });
    expect(session.actions.answeringMemoryQuestion()).toBe(false);
    expect(session.messages()).toHaveLength(1);
    expect(server.asked('DELETE', '/api/v1/messages')).toHaveLength(2);
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.warning).toHaveBeenCalledWith('More memories have gathered since you were asked, so the message still stands. Pray look over the new count.');

    await session.actions.answerMemoryQuestion('DELETE_MEMORIES', false);
    expect(session.messages()).toEqual([]);
    expect(session.actions.memoryQuestion()).toBeNull();
    expect(toasts.success).toHaveBeenCalledWith('Deleted message and 22 memories');
  });

  it.each([['none', null], ['another line’s', 'm-2']])('asked anew after the question was left, with %s open', async (_what, other) => {
    let land!: (answer: Response) => void;
    const server = new SalonServer([message('m-1', 'USER', 'Oh.'), message('m-2', 'USER', 'Ah.')], {}, {
      'DELETE /api/v1/messages/m-1': question(2, 1),
      'DELETE /api/v1/messages/m-2': question(1, 0),
      [`DELETE ${answerOn(1)}`]: () => new Promise<Response>((resolve) => { land = resolve; }),
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    const answered = session.actions.answerMemoryQuestion('DELETE_MEMORIES', false);
    await vi.waitFor(() => expect(server.asked('DELETE', answerOn(1))).toHaveLength(1));
    session.actions.memoryQuestion.set(null);
    if (other) await session.actions.deleteMessage(other);
    land(jsonResponse(question(3, 2)));
    await answered;
    expect(session.actions.memoryQuestion()?.messageId).toBe(other ?? 'm-1');
    expect(toasts.warning).toHaveBeenCalledTimes(1);
    expect(session.messages()).toHaveLength(2);
  });

  it('a saved choice the server follows at once asks nothing, and says what went', async () => {
    const server = new SalonServer([message('m-1', 'ASSISTANT', 'Oh.')], {}, {
      settings: { memoryCascadePreferences: { onMessageDelete: 'DELETE_MEMORIES' } },
      'DELETE /api/v1/messages/m-1?memoryAction=DELETE_MEMORIES': { success: true, memoriesDeleted: 1 },
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    expect(session.actions.memoryQuestion()).toBeNull();
    expect(session.messages()).toEqual([]);
    expect(server.asked('DELETE', '/api/v1/messages')).toHaveLength(1);
    expect(toasts.success).toHaveBeenCalledWith('Deleted message and 1 memory');
  });

  it.each([
    ['the settings have loaded', { memoryCascadePreferences: { onMessageDelete: 'ASK_EVERY_TIME', onSwipeRegenerate: 'KEEP_MEMORIES' } }],
    ['the settings have not loaded', {}],
  ])('remembers the answer and nothing else, when %s', async (_when, settings) => {
    const server = new SalonServer([message('m-1', 'USER', 'Oh.')], {}, {
      settings,
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 3, memoryCountBeyondLine: 0, savedAction: null, isSwipeGroup: false },
    });
    const { session } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    await session.actions.answerMemoryQuestion('KEEP_MEMORIES', true);
    expect(server.asked('PUT', '/api/v1/settings/chat').map((one) => one.body)).toEqual([
      { memoryCascadePreferences: { onMessageDelete: 'KEEP_MEMORIES', onMessageDeleteCoversTurn: false } },
    ]);
  });

  it('remembers a choice that removes memories as one that covers the whole turn', async () => {
    const server = new SalonServer([message('m-1', 'USER', 'Oh.')], {}, { 'DELETE /api/v1/messages/m-1': question(2, 1) });
    const { session } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    await session.actions.answerMemoryQuestion('DELETE_MEMORIES', true);
    expect(server.asked('PUT', '/api/v1/settings/chat').map((one) => one.body)).toEqual([
      { memoryCascadePreferences: { onMessageDelete: 'DELETE_MEMORIES', onMessageDeleteCoversTurn: true } },
    ]);
  });

  it.each([
    ['they went', { memoriesDeleted: 1 }, 'success', 'Deleted message and 1 memory'],
    ['a reread is coming', { memoriesDeleted: 2, memoryJobId: 'j' }, 'success', 'Deleted message and 2 memories; fresh ones are being drawn from what is left of the turn'],
    ['they could not be removed', { memoriesDeleted: 0, memoryDeleteFailed: true }, 'error', 'The message is struck from the record, but its memories would not go quietly: the Commonplace Book may still hold them.'],
    ['there is nothing to read them again with', { memoriesDeleted: 0, memoryRegenerateFailed: true }, 'error', 'The message is struck from the record, but no fresh memories could be drawn from what is left of the turn, so the old ones may still stand.'],
    ['they went and the reread did not come', { memoriesDeleted: 2, memoryRegenerateFailed: true }, 'error', 'The message is struck from the record, and 2 memories with it, but no fresh ones could be drawn from what is left of the turn.'],
  ] as const)('takes the line away and says what became of its memories: %s', async (_what, answer, kind, words) => {
    new SalonServer([message('m-1', 'USER', 'Oh.')], {}, {
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 0, savedAction: null, memorySource: 'turn', isSwipeGroup: false },
      'DELETE /api/v1/messages/m-1?memoryAction=REGENERATE_MEMORIES&skipConfirmation=true&warnedOf=0': { success: true, ...answer },
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    await session.actions.answerMemoryQuestion('REGENERATE_MEMORIES', false);
    expect(session.messages()).toEqual([]);
    expect(toasts[kind]).toHaveBeenCalledWith(words);
  });

  it('asks the server once when the answer is given twice', async () => {
    const forced = '/api/v1/messages/m-1?memoryAction=DELETE_MEMORIES&skipConfirmation=true&warnedOf=0';
    const server = new SalonServer([message('m-1', 'USER', 'Oh.')], {}, {
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 0, savedAction: null, memorySource: 'turn', rereadable: false, isSwipeGroup: false },
      [`DELETE ${forced}`]: { success: true, memoriesDeleted: 2 },
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    expect(session.actions.memoryQuestion()?.rereadable).toBe(false);
    const first = session.actions.answerMemoryQuestion('DELETE_MEMORIES', false);
    expect(session.actions.answeringMemoryQuestion()).toBe(true);
    await Promise.all([first, session.actions.answerMemoryQuestion('DELETE_MEMORIES', false)]);
    expect(server.asked('DELETE', forced)).toHaveLength(1);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(session.actions.answeringMemoryQuestion()).toBe(false);
  });

  it('can be left while the server is silent: the delete goes on, says how it ended, and leaves another question alone', async () => {
    const forced = '/api/v1/messages/m-1?memoryAction=DELETE_MEMORIES&skipConfirmation=true&warnedOf=0';
    const asks = { requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 0, savedAction: null, memorySource: 'turn', rereadable: false, isSwipeGroup: false };
    let land!: (answer: Response) => void;
    const server = new SalonServer([message('m-1', 'USER', 'Oh.'), message('m-2', 'USER', 'Ah.')], {}, {
      'DELETE /api/v1/messages/m-1': asks,
      'DELETE /api/v1/messages/m-2': asks,
      [`DELETE ${forced}`]: () => new Promise<Response>((resolve) => { land = resolve; }),
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    const answered = session.actions.answerMemoryQuestion('DELETE_MEMORIES', false);
    await vi.waitFor(() => expect(server.asked('DELETE', forced)).toHaveLength(1));
    session.actions.memoryQuestion.set(null);

    await session.actions.deleteMessage('m-2');
    expect(session.actions.answeringMemoryQuestion()).toBe(false);
    land(jsonResponse({ success: true, memoriesDeleted: 2 }));
    await answered;
    expect(toasts.success).toHaveBeenCalledWith('Deleted message and 2 memories');
    expect(session.messages().map((m) => m.id)).toEqual(['m-2']);
    expect(session.actions.memoryQuestion()?.messageId).toBe('m-2');
    expect(server.asked('DELETE', forced)).toHaveLength(1);
  });

  it('deletes nothing when it was left while the choice was being saved', async () => {
    let land!: (answer: Response) => void;
    const server = new SalonServer([message('m-1', 'USER', 'Oh.')], {}, {
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 0, savedAction: null, memorySource: 'turn', rereadable: false, isSwipeGroup: false },
      'PUT /api/v1/settings/chat': () => new Promise<Response>((resolve) => { land = resolve; }),
    });
    const { session } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    const answered = session.actions.answerMemoryQuestion('DELETE_MEMORIES', true);
    await vi.waitFor(() => expect(server.asked('PUT', '/api/v1/settings/chat')).toHaveLength(1));
    session.actions.memoryQuestion.set(null);
    land(jsonResponse({}));
    await answered;
    expect(server.asked('DELETE', '/api/v1/messages')).toHaveLength(1);
    expect(session.messages()).toHaveLength(1);
  });

  it('keeps the line on the page when the delete fails', async () => {
    new SalonServer([message('m-1', 'USER', 'Oh.')], {}, {
      'DELETE /api/v1/messages/m-1': { requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 0, savedAction: null, memorySource: 'turn', isSwipeGroup: false },
      'DELETE /api/v1/messages/m-1?memoryAction=DELETE_MEMORIES&skipConfirmation=true&warnedOf=0': () => jsonResponse({}, 500),
    });
    const { session, toasts } = await openSalon(BareSalon);
    await session.actions.deleteMessage('m-1');
    await session.actions.answerMemoryQuestion('DELETE_MEMORIES', false);
    expect(session.messages()).toHaveLength(1);
    expect(toasts.error).toHaveBeenCalledWith('Failed to delete message');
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
      'DELETE /api/v1/messages/m-2': { requiresConfirmation: true, memoryCount: 1, memoryCountBeyondLine: 0, savedAction: null, isSwipeGroup: false },
      [`DELETE ${forced}`]: { memoriesDeleted: 0 },
    });
    const { session } = await openSalon(BareSalon);
    await session.resend(session.messages()[1]);
    expect(server.asked('DELETE', forced)).toHaveLength(1);
  });

  it('removes a blank reply without a question, though its turn has memories', async () => {
    const blank = '/api/v1/messages/m-3?memoryAction=KEEP_MEMORIES&skipConfirmation=true';
    const server = new SalonServer([...lost(), message('m-3', 'ASSISTANT', '')], {}, {
      'DELETE /api/v1/messages/m-2': { success: true, memoriesDeleted: 0 },
      [`DELETE ${blank}`]: { success: true, memoriesDeleted: 0 },
    });
    const { session } = await openSalon(BareSalon);
    await session.resend(session.messages()[1]);
    expect(server.asked('DELETE', blank)).toHaveLength(1);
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

  describe('asks about the turn’s memories as a delete does', () => {
    const question = (memoryCount: number, memoryCountBeyondLine: number, savedAction: string | null = null) => ({
      requiresConfirmation: true, memoryCount, memoryCountBeyondLine, savedAction, memorySource: 'turn', rereadable: true, isSwipeGroup: false, messageIds: ['m-1'],
    });
    const answerOn = (action: string, warnedOf: number, base = url) => `${base}&memoryAction=${action}&skipConfirmation=true&warnedOf=${warnedOf}`;
    const done = (extra: object = {}) =>
      sse({ kind: 'swipeDone', message: { id: 'm-2', role: 'ASSISTANT', content: 'Always.', createdAt: '2026-11-02T09:00:00.000Z' }, ...extra });

    it('generates nothing until it is answered, and asks anew when more would go by then', async () => {
      const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, {
        [`POST ${url}`]: question(2, 1),
        [`POST ${answerOn('REGENERATE_MEMORIES', 1)}`]: question(3, 2),
        [`POST ${answerOn('REGENERATE_MEMORIES', 2)}`]: () => done(),
      });
      const { session, toasts, until } = await openSalon(BareSalon);
      await session.regeneration.regenerate('m-1');
      expect(session.actions.memoryQuestion()).toMatchObject({ act: 'regenerate', messageId: 'm-1', memoryCount: 2, memoryCountBeyondLine: 1 });
      expect(session.regeneration.running()).toBe(false);

      await session.actions.answerMemoryQuestion('REGENERATE_MEMORIES', false);
      expect(session.actions.memoryQuestion()).toMatchObject({ act: 'regenerate', memoryCountBeyondLine: 2 });
      expect(toasts.warning).toHaveBeenCalledTimes(1);

      await session.actions.answerMemoryQuestion('REGENERATE_MEMORIES', false);
      expect(session.actions.memoryQuestion()).toBeNull();
      await until(() => expect(session.regeneration.running()).toBe(false));
      expect(server.asked('POST', url)).toHaveLength(3);
      expect(toasts.error).not.toHaveBeenCalled();
    });

    it('closes the question once the re-roll is under way, not at its end', async () => {
      const roll = new HeldTurn();
      const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, { [`POST ${url}`]: question(2, 1) });
      server.answers[`POST ${answerOn('KEEP_MEMORIES', 1)}`] = roll.response;
      const { session, until } = await openSalon(BareSalon);
      await session.regeneration.regenerate('m-1');
      await session.actions.answerMemoryQuestion('KEEP_MEMORIES', true);
      expect(server.asked('PUT', '/api/v1/settings/chat').map((one) => one.body)).toEqual([
        { memoryCascadePreferences: { onSwipeRegenerate: 'KEEP_MEMORIES', onSwipeRegenerateCoversTurn: false } },
      ]);
      expect(session.actions.memoryQuestion()).toBeNull();
      expect(session.regeneration.running()).toBe(true);
      roll.end();
      await until(() => expect(session.regeneration.running()).toBe(false));
    });

    it.each(['DELETE_MEMORIES', 'REGENERATE_MEMORIES'])('sends a saved %s as saved, and asks nothing when the server does not', async (saved) => {
      const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, {
        settings: { memoryCascadePreferences: { onSwipeRegenerate: saved, onSwipeRegenerateCoversTurn: true } },
        [`POST ${url}&memoryAction=REGENERATE_MEMORIES`]: () => done(),
      });
      const { session, toasts, until } = await openSalon(BareSalon);
      await until(() => expect(session.actions.savedChoice('regenerate')).toBe('REGENERATE_MEMORIES'));
      await session.regeneration.regenerate('m-1');
      expect(server.asked('POST', url)).toHaveLength(1);
      expect(session.actions.memoryQuestion()).toBeNull();
      expect(toasts.error).not.toHaveBeenCalled();
    });

    it('goes back to the uncensored desk with the answer', async () => {
      const desk = `/api/v1/chats/${CHAT_ID}/messages/m-1?action=retry-uncensored&stream=1`;
      const server = new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, {
        [`POST ${desk}`]: question(2, 1),
        [`POST ${answerOn('REGENERATE_MEMORIES', 1, desk)}`]: () => done(),
      });
      const { session, until } = await openSalon(BareSalon);
      session.tryUncensored('m-1');
      await until(() => expect(session.actions.memoryQuestion()).not.toBeNull());
      await session.actions.answerMemoryQuestion('REGENERATE_MEMORIES', false);
      expect(server.asked('POST', answerOn('REGENERATE_MEMORIES', 1, desk))).toHaveLength(1);
      await until(() => expect(session.regeneration.running()).toBe(false));
    });

    it('lets the question go and says why when the request fails', async () => {
      new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, {
        [`POST ${url}`]: question(2, 1),
        [`POST ${answerOn('REGENERATE_MEMORIES', 1)}`]: () => jsonResponse({ error: 'A reply is still being written.', code: 'RUN_OPEN' }, 409),
      });
      const { session, toasts } = await openSalon(BareSalon);
      await session.regeneration.regenerate('m-1');
      await session.actions.answerMemoryQuestion('REGENERATE_MEMORIES', false);
      expect(session.actions.memoryQuestion()).toBeNull();
      await vi.waitFor(() => expect(toasts.error.mock.calls[0]?.[0]).toContain('A reply is still being written.'));
    });

    it.each([['not-removed', 'would not go quietly'], ['not-reread', 'could not be read afresh']])('says so when the memories are %s', async (memoryTrouble, words) => {
      new SalonServer([message('m-1', 'ASSISTANT', 'Never.')], {}, { [`POST ${url}`]: () => done({ memoryTrouble }) });
      const { session, toasts } = await openSalon(BareSalon);
      await session.regeneration.regenerate('m-1');
      expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining(words));
    });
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
