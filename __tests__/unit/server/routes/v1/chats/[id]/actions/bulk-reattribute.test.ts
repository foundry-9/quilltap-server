/**
 * Tests for the bulk-reattribute action
 * (POST /api/v1/chats/[id]?action=bulk-reattribute).
 *
 * #164: the action used to clear the transcript and replay every row through
 * addMessage. These pin that it touches only the affected rows, through
 * updateMessage, and that one row's failure leaves the rest in place.
 */

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  logger.child = jest.fn(() => logger);
  return { logger };
});

jest.mock('@/lib/memory/retire', () => ({
  retireMemories: jest.fn(async (ids: string[]) => ({ retired: ids.length })),
}));

jest.mock('@/lib/chat/context-summary', () => ({
  invalidateContextSummaryIfMessageCovered: jest.fn(async () => true),
}));

jest.mock('@/lib/services/chat-message/memory-trigger.service', () => ({
  triggerConversationRender: jest.fn(async () => undefined),
}));

import { handleBulkReattribute } from '@/server/routes/v1/chats/[id]/actions/bulk';
import { retireMemories } from '@/lib/memory/retire';
import { FOLD_MEMORY_KEYWORD } from '@/lib/memory/recall/tags';
import { invalidateContextSummaryIfMessageCovered } from '@/lib/chat/context-summary';
import { triggerConversationRender } from '@/lib/services/chat-message/memory-trigger.service';
import { sqliteError } from '@/__tests__/helpers/sqlite-fault';

const CHAT_ID = '11111111-1111-4111-8111-111111111111';
const SOURCE = '22222222-2222-4222-8222-222222222222';
const TARGET = '33333333-3333-4333-8333-333333333333';

function msg(id: string, participantId: string | null, role = 'ASSISTANT') {
  return { type: 'message', id, role, participantId, content: id, createdAt: '2026-11-01T00:00:00.000Z' };
}

function makeChat() {
  return {
    id: CHAT_ID,
    participants: [{ id: SOURCE }, { id: TARGET }],
  } as never;
}

function makeReq(body: unknown) {
  return { json: async () => body } as never;
}

/** `goneIds`: lines deleted meanwhile. `failIds`: lines whose save the database refuses. */
function makeCtx(messages: unknown[], goneIds: string[] = [], failIds: string[] = []) {
  const chats = {
    getMessages: jest.fn(async () => messages),
    updateMessage: jest.fn(async (_chatId: string, id: string, updates: Record<string, unknown>) => {
      if (failIds.includes(id)) throw sqliteError('SQLITE_BUSY');
      return goneIds.includes(id) ? null : { ...(messages.find((m) => (m as { id: string }).id === id) as object), ...updates };
    }),
    update: jest.fn(async () => undefined),
    addMessage: jest.fn(),
  };
  const memories = {
    findBySourceMessageId: jest.fn(async (id: string) => (id === 'm1' ? [{ id: 'mem-1' }, ...SETTLED] : [])),
  };
  return { ctx: { user: { id: 'user-1' }, repos: { chats, memories } } as never, chats, memories };
}

/** Stamped with the line, not formed from it alone: they stay. */
const SETTLED = [
  { id: 'from-a-close', sceneCloseId: 'close-1' },
  { id: 'keystone', keystone: true },
  { id: 'fold', source: 'AUTO', keywords: [FOLD_MEMORY_KEYWORD] },
];

beforeEach(() => jest.clearAllMocks());

describe('handleBulkReattribute', () => {
  it('updates only the affected rows and never clears or replays the transcript', async () => {
    const messages = [msg('m1', SOURCE), msg('m2', TARGET), msg('m3', SOURCE), msg('m4', SOURCE, 'USER')];
    const { ctx, chats } = makeCtx(messages);

    const res = await handleBulkReattribute(
      makeReq({ sourceParticipantId: SOURCE, targetParticipantId: TARGET, roleFilter: 'ASSISTANT' }),
      CHAT_ID,
      makeChat(),
      ctx
    );
    const body = await res.json();

    expect(body).toEqual({ success: true, messagesUpdated: 2, memoriesDeleted: 1 });
    expect(chats.addMessage).not.toHaveBeenCalled();
    expect(chats.updateMessage).toHaveBeenCalledTimes(2);
    expect(chats.updateMessage).toHaveBeenCalledWith(CHAT_ID, 'm1', { participantId: TARGET });
    expect(chats.updateMessage).toHaveBeenCalledWith(CHAT_ID, 'm3', { participantId: TARGET });
    // The chat-row write carries no turn-state or lastMessageAt bookkeeping.
    expect(chats.update).toHaveBeenCalledWith(CHAT_ID, {});
    expect(retireMemories).toHaveBeenCalledWith(['mem-1'], { reason: 'message-reattribution' });
  });

  it.each([
    ['one line has gone', ['m2'], []],
    ['one line cannot be saved', [], ['m2']],
  ])('moves every other line when %s', async (_what, gone, failing) => {
    const messages = [msg('m1', SOURCE), msg('m2', SOURCE), msg('m3', SOURCE)];
    const { ctx, chats } = makeCtx(messages, gone, failing);

    const res = await handleBulkReattribute(
      makeReq({ sourceParticipantId: SOURCE, targetParticipantId: TARGET, roleFilter: 'both' }),
      CHAT_ID,
      makeChat(),
      ctx
    );
    const body = await res.json();

    expect(chats.updateMessage).toHaveBeenCalledTimes(3);
    expect(body.messagesUpdated).toBe(2);
  });

  it('is an error when no line could be saved', async () => {
    const { ctx, chats } = makeCtx([msg('m1', SOURCE), msg('m2', SOURCE)], ['m1'], ['m2']);

    await expect(handleBulkReattribute(
      makeReq({ sourceParticipantId: SOURCE, targetParticipantId: TARGET, roleFilter: 'both' }), CHAT_ID, makeChat(), ctx,
    )).rejects.toMatchObject({ code: 'SQLITE_BUSY' });

    expect(chats.update).not.toHaveBeenCalled();
  });

  describe('the running summary (#918)', () => {
    const invalidate = invalidateContextSummaryIfMessageCovered as jest.Mock;
    const run = (ctx: never) => handleBulkReattribute(
      makeReq({ sourceParticipantId: SOURCE, targetParticipantId: TARGET, roleFilter: 'both' }),
      CHAT_ID,
      makeChat(),
      ctx
    );

    it('is checked once for every line that moved, after the rows are written', async () => {
      const { ctx, chats } = makeCtx(
        [msg('m1', SOURCE), msg('m2', TARGET), msg('m3', SOURCE), msg('m4', SOURCE)],
        ['m4']
      );

      await run(ctx);

      expect(invalidate).toHaveBeenCalledTimes(1);
      expect(invalidate).toHaveBeenCalledWith(CHAT_ID, ['m1', 'm3']);
      expect(invalidate.mock.invocationCallOrder[0]).toBeGreaterThan(
        Math.max(...chats.updateMessage.mock.invocationCallOrder)
      );
    });

    it('is left alone when no line matched', async () => {
      const { ctx } = makeCtx([msg('m2', TARGET)]);

      await run(ctx);

      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  describe('the conversation render (#954)', () => {
    const render = triggerConversationRender as jest.Mock;
    const run = (ctx: never) => handleBulkReattribute(
      makeReq({ sourceParticipantId: SOURCE, targetParticipantId: TARGET, roleFilter: 'both' }),
      CHAT_ID,
      makeChat(),
      ctx
    );

    it('is queued once, after every row is written', async () => {
      const { ctx, chats } = makeCtx([msg('m1', SOURCE), msg('m2', SOURCE)]);

      await run(ctx);

      expect(render).toHaveBeenCalledTimes(1);
      expect(render).toHaveBeenCalledWith(expect.anything(), { chatId: CHAT_ID, userId: 'user-1' });
      expect(render.mock.invocationCallOrder[0]).toBeGreaterThan(
        Math.max(...chats.updateMessage.mock.invocationCallOrder)
      );
    });

    it('is not queued when no row moved', async () => {
      await run(makeCtx([msg('m2', TARGET)]).ctx);
      await run(makeCtx([msg('m1', SOURCE)], ['m1']).ctx);

      expect(render).not.toHaveBeenCalled();
    });
  });

  describe('from "Unassigned (You)"', () => {
    const OTHER = SOURCE;
    const rows = () => [
      msg('mine', null, 'USER'),
      msg('others-line', OTHER),
      { ...msg('host-notice', null), systemSender: 'host' },
      { ...msg('host-whisper', null), systemSender: 'host', systemKind: 'join-scenario', targetParticipantIds: [OTHER] },
      { ...msg('my-private-tool-run', null, 'TOOL'), targetParticipantIds: ['user-1'] },
      { ...msg('announcement', null), customAnnouncer: { kind: 'custom', displayName: 'Town Crier' } },
      { ...msg('lantern-notice', null), systemSender: 'lantern' },
    ];

    it.each([
      ['both', ['mine']],
      ['USER', ['mine']],
      ['ASSISTANT', []],
    ])('moves only the lines the operator said (%s)', async (roleFilter, moved) => {
      const { ctx, chats } = makeCtx(rows());

      const res = await handleBulkReattribute(
        makeReq({ sourceParticipantId: null, targetParticipantId: TARGET, roleFilter }),
        CHAT_ID,
        makeChat(),
        ctx
      );

      expect(chats.updateMessage.mock.calls.map(([, id]) => id)).toEqual(moved);
      expect((await res.json()).messagesUpdated).toBe(moved.length);
    });
  });
});
