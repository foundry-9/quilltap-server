/**
 * The class handlers behind the Library's Search & Replace. Each rewrites
 * through its class's own door, and what is asserted here is the part a
 * handler owns: which records it hands that door, what it reports about
 * embeddings, and that one bad record never stops the rest.
 */

import { messagesHandler } from '@/lib/search-replace/global/messages';
import { chatRowsHandler } from '@/lib/search-replace/global/chat-rows';
import { memoriesHandler } from '@/lib/search-replace/global/memories';
import { ownerRecordsHandler } from '@/lib/search-replace/global/owner-records';
import { charactersHandler } from '@/lib/search-replace/global/characters';
import { PartialMessageReplaceError } from '@/lib/search-replace/message-plan';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import { replaceInChatMessages } from '@/lib/search-replace/replace-chat-messages';
import { rewriteContextSummary } from '@/lib/chat/context-summary';
import { updateMemory, type MemoryEditPlanner } from '@/lib/memory/admission';
import { getRepositories } from '@/lib/repositories/factory';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';
import { clockByHand, everyRowTakes, slowRowsInEachTest } from '../../../helpers/slow-rows';
import { failedRead } from '../../../helpers/failed-read';

jest.mock('@/lib/logger', () => {
  const make = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => make()),
  });
  return { logger: make() };
});
jest.mock('@/lib/search-replace/replace-chat-messages', () => ({ replaceInChatMessages: jest.fn() }));
jest.mock('@/lib/chat/context-summary', () => ({ rewriteContextSummary: jest.fn() }));
jest.mock('@/lib/memory/admission', () => ({ updateMemory: jest.fn() }));

const NOW = '2026-12-04T10:00:00.000Z';
const run = { matcher: createTextMatcher('Old Town', 'New Town'), userId: 'user-1', stopRequested: () => false };
const wanted = (...ids: ReplaceTargetId[]) => new Set<ReplaceTargetId>(ids);
const noReport = jest.fn();

function chat(id: string, overrides: Record<string, unknown> = {}) {
  return { id, title: `Chat ${id}`, chatType: 'salon', contextSummary: null, participants: [], ...overrides };
}
function line(id: string, content: string, overrides: Record<string, unknown> = {}) {
  return { type: 'message', id, role: 'ASSISTANT', content, createdAt: NOW, ...overrides };
}

let repos: {
  chats: Record<string, jest.Mock>;
  memories: Record<string, jest.Mock>;
  characters: Record<string, jest.Mock>;
  projects: Record<string, jest.Mock>;
  groups: Record<string, jest.Mock>;
};

beforeEach(() => {
  jest.clearAllMocks();
  repos = {
    chats: {
      findAllOrThrow: jest.fn(async () => []),
      findChatIdsWithMessageText: jest.fn(async () => []),
      getMessages: jest.fn(async () => []),
      findById: jest.fn(async () => null),
      update: jest.fn(async (id: string, patch: object) => ({ id, ...patch })),
    },
    memories: {
      findMemoriesWithText: jest.fn(async () => []),
      findAllOrThrow: jest.fn(async () => []),
      findByIdForCharacter: jest.fn(async () => null),
    },
    characters: {
      findAllRawOrThrow: jest.fn(async () => []),
      findNamesByIds: jest.fn(async () => new Map()),
      findAll: jest.fn(async () => []),
      update: jest.fn(async (id: string, patch: object) => ({ id, ...patch })),
      updateScenario: jest.fn(async () => null),
      updateSystemPrompt: jest.fn(async () => null),
    },
    projects: {
      readEvery: jest.fn(),
      readEveryRaw: jest.fn(async () => ({ rows: [], skipped: [] })),
      update: jest.fn(async (id: string, patch: object) => ({ id, ...patch })),
    },
    groups: {
      readEvery: jest.fn(),
      readEveryRaw: jest.fn(async () => ({ rows: [], skipped: [] })),
      update: jest.fn(async (id: string, patch: object) => ({ id, ...patch })),
    },
  };
  // Owner records are listed as bare rows with the hydrated ones laid over.
  for (const kind of ['projects', 'groups'] as const) {
    repos[kind].readEvery.mockImplementation(async () => repos[kind].readEveryRaw());
  }
  // A record is read again just before it is rewritten; by default it is as it was listed.
  repos.characters.findById = jest.fn(async (id: string) =>
    ((await repos.characters.findAll()) as Array<{ id: string }>).find((row) => row.id === id) ?? null);
  for (const kind of ['projects', 'groups'] as const) {
    repos[kind].findById = jest.fn(async (id: string) =>
      (await repos[kind].readEvery()).rows.find((row: { id: string }) => row.id === id) ?? null);
  }
  repos.memories.findByIdForCharacter.mockImplementation(async (_characterId: string, id: string) => {
    const listed = [...await repos.memories.findMemoriesWithText(), ...await repos.memories.findAllOrThrow()];
    return (listed as Array<{ id: string }>).find((row) => row.id === id) ?? null;
  });
  jest.mocked(getRepositories).mockReturnValue(repos as never);
});

describe('messages', () => {
  beforeEach(() => {
    repos.chats.findAllOrThrow.mockResolvedValue([chat('a'), chat('b'), chat('c', { chatType: 'calliope' })]);
    repos.chats.findChatIdsWithMessageText.mockResolvedValue(['a', 'c']);
  });

  it('reads only the chats that hold the term, and never looks in a theme conversation', async () => {
    repos.chats.getMessages.mockResolvedValue([
      line('m1', 'Old Town at night. Old Town at dawn.'),
      line('m2', 'Old Town welcomes you', { systemSender: 'host' }),
      line('m3', '{"result":"Old Town"}', { role: 'TOOL' }),
    ]);

    const previews = await messagesHandler.scan(run, wanted('messages', 'staff-messages'));

    expect(repos.chats.findChatIdsWithMessageText).toHaveBeenCalledWith('Old Town', ['a', 'b']);
    expect(repos.chats.getMessages.mock.calls.map((call) => call[0])).toEqual(['a']);
    expect(previews.map((p) => [p.id, p.records, p.occurrences])).toEqual([
      ['messages', 1, 2],
      ['staff-messages', 1, 1],
    ]);
    expect(previews[0].samples[0].location).toBe('Chat: Chat a');
  });

  it('lets waiting work in between the chats of a preview', async () => {
    repos.chats.findChatIdsWithMessageText.mockResolvedValue(['a', 'b']);
    // Time passes only as a chat is read, before the walk over its lines
    // begins, so only the walk over the chats owes a turn.
    const clock = clockByHand();
    repos.chats.getMessages.mockImplementation(async () => {
      clock.pass();
      return [line('m1', 'Old Town at night.')];
    });
    let chatsReadWhenServed = -1;
    setImmediate(() => { chatsReadWhenServed = repos.chats.getMessages.mock.calls.length; });
    const [preview] = await messagesHandler.scan(run, wanted('messages'));
    clock.mockRestore();
    expect(preview.records).toBe(2);
    expect(chatsReadWhenServed).toBe(1);
  });

  it('counts only the class that was asked for', async () => {
    repos.chats.getMessages.mockResolvedValue([
      line('m1', 'Old Town'),
      line('m2', 'Old Town', { systemSender: 'host' }),
    ]);
    const previews = await messagesHandler.scan(run, wanted('staff-messages'));
    expect(previews.map((p) => [p.id, p.records])).toEqual([['staff-messages', 1]]);
  });

  it('reads every chat when the term gives a scan nothing to narrow by', async () => {
    const cyrillic = { matcher: createTextMatcher('Москва', 'x', { caseSensitive: false, wholeWord: false }), userId: 'user-1', stopRequested: () => false };
    await messagesHandler.scan(cyrillic, wanted('messages'));
    expect(repos.chats.findChatIdsWithMessageText).not.toHaveBeenCalled();
    expect(repos.chats.getMessages.mock.calls.map((call) => call[0])).toEqual(['a', 'b']);
  });

  it('rewrites through the shared door and reports one queued render per chat changed', async () => {
    jest.mocked(replaceInChatMessages).mockResolvedValue({
      counts: { spoken: { messages: 3, occurrences: 5 }, staff: { messages: 0, occurrences: 0 } },
      messagesUpdated: 3,
      renderQueued: true,
    });

    const outcomes = await messagesHandler.apply(run, wanted('messages', 'staff-messages'), noReport);

    expect(replaceInChatMessages).toHaveBeenCalledWith('a', run.matcher, ['spoken', 'staff']);
    expect(outcomes[0]).toMatchObject({ id: 'messages', recordsChanged: 3, occurrences: 5, reembedQueued: 1 });
    expect(outcomes[1]).toMatchObject({ id: 'staff-messages', recordsChanged: 0, reembedQueued: 0 });
    expect(noReport).toHaveBeenLastCalledWith('messages', 1, 1);
  });

  it('records a chat that fails and goes on to the next', async () => {
    repos.chats.findChatIdsWithMessageText.mockResolvedValue(['a', 'b']);
    jest.mocked(replaceInChatMessages)
      .mockRejectedValueOnce(new Error('row refused'))
      .mockResolvedValueOnce({
        counts: { spoken: { messages: 1, occurrences: 1 }, staff: { messages: 0, occurrences: 0 } },
        messagesUpdated: 1,
        renderQueued: false,
      });

    const [outcome] = await messagesHandler.apply(run, wanted('messages'), noReport);

    expect(outcome.errorCount).toBe(1);
    expect(outcome.errors[0]).toBe('Chat: Chat a: row refused');
    expect(outcome.recordsChanged).toBe(1);
    expect(outcome.reembedQueued).toBe(0);
  });

  it('counts the messages rewritten before a chat failed (#1078)', async () => {
    const partial = new PartialMessageReplaceError(new Error('cannot open /Users/someone/data/quilltap.db'), {
      spoken: { messages: 2, occurrences: 5 },
      staff: { messages: 1, occurrences: 1 },
    });
    partial.renderQueued = true;
    jest.mocked(replaceInChatMessages).mockRejectedValueOnce(partial);

    const [spoken, staff] = await messagesHandler.apply(run, wanted('messages', 'staff-messages'), noReport);

    expect(spoken).toMatchObject({ recordsChanged: 2, occurrences: 5, reembedQueued: 1, errorCount: 1 });
    expect(staff).toMatchObject({ recordsChanged: 1, occurrences: 1, reembedQueued: 0, errorCount: 1 });
    expect(spoken.errors[0]).toMatch(/^Chat: Chat a: cannot open .*\(3 messages in this chat had already been changed\)$/);
    expect(spoken.errors[0]).not.toContain('/Users/');
  });
});

describe('chat titles and running summaries', () => {
  it('counts titles and summaries, and passes over a summary that is only the scenario', async () => {
    repos.chats.findAllOrThrow.mockResolvedValue([
      chat('a', { title: 'A night in Old Town', contextSummary: 'They walked through Old Town.' }),
      chat('b', { contextSummary: 'Old Town', scenarioText: 'Old Town' }),
    ]);

    const previews = await chatRowsHandler.scan(run, wanted('chat-titles', 'summaries'));

    expect(previews.map((p) => [p.id, p.records])).toEqual([['chat-titles', 1], ['summaries', 1]]);
  });

  it('writes the title on the row and the summary through its one writer', async () => {
    repos.chats.findAllOrThrow.mockResolvedValue([
      chat('a', { title: 'A night in Old Town', contextSummary: 'Old Town, twice: Old Town.' }),
    ]);
    repos.chats.findById.mockResolvedValue(chat('a', { title: 'A night in Old Town' }));
    jest.mocked(rewriteContextSummary).mockImplementation(async (_id, rewrite) => {
      expect(rewrite('Old Town, twice: Old Town.')).toBe('New Town, twice: New Town.');
      return true;
    });

    const outcomes = await chatRowsHandler.apply(run, wanted('chat-titles', 'summaries'), noReport);

    expect(repos.chats.update).toHaveBeenCalledWith('a', { title: 'A night in New Town' });
    expect(outcomes[0]).toMatchObject({ id: 'chat-titles', recordsChanged: 1, occurrences: 1, reembedQueued: 0 });
    expect(outcomes[1]).toMatchObject({ id: 'summaries', recordsChanged: 1, occurrences: 2, reembedQueued: 1 });
  });

  it('does not count the title of a chat that went between the read and the write', async () => {
    repos.chats.findAllOrThrow.mockResolvedValue([chat('a', { title: 'Old Town' })]);
    repos.chats.findById.mockResolvedValue(chat('a', { title: 'Old Town' }));
    repos.chats.update.mockResolvedValue(null);
    const [outcome] = await chatRowsHandler.apply(run, wanted('chat-titles'), noReport);
    expect(outcome).toMatchObject({ id: 'chat-titles', recordsChanged: 0, occurrences: 0, errorCount: 0 });
  });

  it('leaves a title alone when only summaries were asked for', async () => {
    repos.chats.findAllOrThrow.mockResolvedValue([chat('a', { title: 'Old Town' })]);
    await chatRowsHandler.apply(run, wanted('summaries'), noReport);
    expect(repos.chats.update).not.toHaveBeenCalled();
  });
});

describe('memories', () => {
  const memory = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    characterId: 'char-1',
    content: 'She grew up in Old Town.',
    summary: 'Raised in Old Town',
    keywords: ['Old Town'],
    ...overrides,
  });

  it('leaves an archived character\'s memories out', async () => {
    repos.memories.findMemoriesWithText.mockResolvedValue([memory('m1'), memory('m2', { characterId: 'gone' })]);
    repos.characters.findAllRawOrThrow.mockResolvedValue([{ id: 'gone', archivedAt: NOW }, { id: 'char-1', archivedAt: null }]);
    repos.characters.findNamesByIds.mockResolvedValue(new Map([['char-1', 'Ada']]));

    const [preview] = await memoriesHandler.scan(run, wanted('memories'));

    expect(repos.memories.findMemoriesWithText).toHaveBeenCalledWith(null, null, 'Old Town');
    expect(preview.records).toBe(1);
    expect(preview.occurrences).toBe(3);
    expect(preview.samples[0]).toMatchObject({ location: 'Memory of Ada', field: 'content' });
  });

  it('lets waiting work in while a preview goes through them', async () => {
    repos.memories.findMemoriesWithText.mockResolvedValue([memory('m1'), memory('m2'), memory('m3')]);
    const slow = everyRowTakes();
    let served = false;
    setImmediate(() => { served = true; });
    const [preview] = await memoriesHandler.scan(run, wanted('memories'));
    slow.mockRestore();
    expect(preview.records).toBe(3);
    expect(served).toBe(true);
  });

  it('writes through updateMemory and counts a re-embed only when the embedded text changed', async () => {
    repos.memories.findMemoriesWithText.mockResolvedValue([
      memory('m1'),
      memory('m2', { content: 'Elsewhere.', summary: 'Elsewhere' }),
    ]);
    jest.mocked(updateMemory).mockResolvedValue({ ok: true, memory: {} as never });

    const [outcome] = await memoriesHandler.apply(run, wanted('memories'), noReport);

    expect(updateMemory).toHaveBeenCalledWith('char-1', 'm1', expect.any(Function), { userId: 'user-1' });
    expect(updateMemory).toHaveBeenCalledWith('char-1', 'm2', expect.any(Function), { userId: 'user-1' });
    const planFor = (call: number, row: unknown) =>
      (jest.mocked(updateMemory).mock.calls[call][2] as MemoryEditPlanner)(row as never);
    expect(planFor(0, memory('m1'))).toEqual({
      content: 'She grew up in New Town.',
      summary: 'Raised in New Town',
      keywords: ['New Town'],
    });
    expect(planFor(1, memory('m2', { content: 'Elsewhere.', summary: 'Elsewhere' }))).toEqual({ keywords: ['New Town'] });
    expect(outcome).toMatchObject({ recordsChanged: 2, occurrences: 4, reembedded: 1, errorCount: 0 });
  });

  it('reports a memory that could not be embedded and leaves it counted as unchanged', async () => {
    repos.memories.findMemoriesWithText.mockResolvedValue([memory('m1'), memory('m2')]);
    jest.mocked(updateMemory)
      .mockResolvedValueOnce({ ok: false, reason: 'embedding-failed', message: 'provider timed out' })
      .mockResolvedValueOnce({ ok: true, memory: {} as never });

    const [outcome] = await memoriesHandler.apply(run, wanted('memories'), noReport);

    expect(outcome.recordsChanged).toBe(1);
    expect(outcome.errorCount).toBe(1);
    expect(outcome.errors[0]).toContain('could not be embedded');
  });

  it('stops after five memories in a row cannot be embedded', async () => {
    repos.memories.findMemoriesWithText.mockResolvedValue(
      Array.from({ length: 9 }, (_unused, i) => memory(`m${i}`)),
    );
    jest.mocked(updateMemory).mockResolvedValue({ ok: false, reason: 'embedding-failed', message: 'down' });

    const [outcome] = await memoriesHandler.apply(run, wanted('memories'), noReport);

    expect(updateMemory).toHaveBeenCalledTimes(5);
    expect(outcome.errorCount).toBe(5);
    expect(outcome.notes[0]).toContain('4 more memories were not attempted');
  });
});

// A record that cannot be read when it is read again has not gone (S1.P21).
describe('a record that cannot be read again is a failure, and not one that has gone', () => {
  const text = 'Old Town';
  const row = { id: 'x1', name: text, description: '', aliases: [], scenarios: [], systemPrompts: [], physicalDescription: null };

  it.each([
    ['a chat title', chatRowsHandler, 'chat-titles', () => {
      repos.chats.findAllOrThrow.mockResolvedValue([chat('a', { title: text })]);
      repos.chats.findById.mockImplementation(() => failedRead(null));
    }],
    ['a memory', memoriesHandler, 'memories', () => {
      repos.memories.findMemoriesWithText.mockResolvedValue([{ id: 'm1', characterId: 'char-1', content: text, summary: '', keywords: [] }]);
      repos.memories.findByIdForCharacter.mockImplementation(() => failedRead(null));
    }],
    ['a character', charactersHandler, 'characters', () => {
      repos.characters.findAll.mockResolvedValue([row]);
      repos.characters.findById.mockImplementation(() => failedRead(null));
    }],
    ['a group', ownerRecordsHandler, 'groups', () => {
      repos.groups.readEveryRaw.mockResolvedValue({ rows: [row], skipped: [] });
      repos.groups.findById.mockImplementation(() => failedRead(null));
    }],
    ['a project', ownerRecordsHandler, 'projects', () => {
      repos.projects.readEveryRaw.mockResolvedValue({ rows: [row], skipped: [] });
      repos.projects.findById.mockImplementation(() => failedRead(null));
    }],
  ] as const)('%s', async (_what, handler, id, arrange) => {
    arrange();
    const [outcome] = await (handler as { apply: typeof charactersHandler.apply }).apply(run, wanted(id) as never, noReport);
    expect(outcome).toMatchObject({ recordsChanged: 0, errorCount: 1 });
    expect(outcome.errors[0]).toContain('disk I/O error');
  });
});

// J4: the class reads are strict, so a failed read reaches the engine's
// "could not be rewritten" note instead of reporting "0 changed".
describe('a failed read is not an empty class', () => {
  it('messages: the chat list read throws', async () => {
    repos.chats.findAllOrThrow.mockRejectedValue(new Error('database is locked'));
    await expect(messagesHandler.apply(run, wanted('messages'), noReport)).rejects.toThrow('database is locked');
  });

  it('memories: the prefiltered read throws', async () => {
    repos.memories.findMemoriesWithText.mockRejectedValue(new Error('database is locked'));
    await expect(memoriesHandler.apply(run, wanted('memories'), noReport)).rejects.toThrow('database is locked');
  });

  it('memories: the unfiltered read is the strict one', async () => {
    // A case-insensitive, all-non-ASCII cased term has no prefilter.
    const short = { ...run, matcher: createTextMatcher('Ö', 'O', { caseSensitive: false, wholeWord: false }) };
    expect(short.matcher.prefilterText).toBeNull();
    repos.memories.findAllOrThrow.mockRejectedValue(new Error('database is locked'));
    await expect(memoriesHandler.apply(short, wanted('memories'), noReport)).rejects.toThrow('database is locked');
  });

  it('memories: the archived-character read throws rather than reading as none archived', async () => {
    repos.characters.findAllRawOrThrow.mockRejectedValue(new Error('database is locked'));
    await expect(memoriesHandler.scan(run, wanted('memories'))).rejects.toThrow('database is locked');
  });
});

describe('projects and groups', () => {
  it('rewrites the name, description and instructions through the repository', async () => {
    repos.projects.readEveryRaw.mockResolvedValue({ skipped: [], rows: [
      { id: 'p1', name: 'Old Town Chronicle', description: null, instructions: 'Set every scene in Old Town.' },
      { id: 'p2', name: 'Elsewhere', description: 'No mention', instructions: null },
    ] });

    const outcomes = await ownerRecordsHandler.apply(run, wanted('projects'), noReport);

    expect(repos.groups.readEveryRaw).not.toHaveBeenCalled();
    expect(repos.projects.update).toHaveBeenCalledTimes(1);
    expect(repos.projects.update).toHaveBeenCalledWith('p1', {
      name: 'New Town Chronicle',
      instructions: 'Set every scene in New Town.',
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ id: 'projects', recordsChanged: 1, occurrences: 2, reembedQueued: 1 });
  });

  it('reports a record its repository refuses', async () => {
    repos.groups.readEveryRaw.mockResolvedValue({ rows: [{ id: 'g1', name: 'Old Town Guild' }], skipped: [] });
    repos.groups.update.mockRejectedValue(new Error('name too long'));

    const [outcome] = await ownerRecordsHandler.apply(run, wanted('groups'), noReport);

    expect(outcome).toMatchObject({ id: 'groups', recordsChanged: 0, errorCount: 1 });
    expect(outcome.errors[0]).toBe('Group "Old Town Guild": name too long');
  });

  it('does not count a record that went between the read and the write', async () => {
    repos.groups.readEveryRaw.mockResolvedValue({ rows: [{ id: 'g1', name: 'Old Town Guild' }], skipped: [] });
    repos.groups.update.mockResolvedValue(null);

    const [outcome] = await ownerRecordsHandler.apply(run, wanted('groups'), noReport);

    expect(outcome).toMatchObject({ id: 'groups', recordsChanged: 0, occurrences: 0, errorCount: 0 });
  });

  // J4: a failed read must not read as "nothing to rewrite".
  it('throws when the table cannot be read, so the engine notes the class', async () => {
    repos.projects.readEveryRaw.mockRejectedValue(new Error('database is locked'));

    await expect(ownerRecordsHandler.apply(run, wanted('projects'), noReport)).rejects.toThrow('database is locked');
    await expect(ownerRecordsHandler.scan(run, wanted('projects'))).rejects.toThrow('database is locked');
  });

  it('reports a record whose store cannot be read and leaves it alone', async () => {
    repos.groups.readEveryRaw.mockResolvedValue({ skipped: [], rows: [
      { id: 'g1', name: 'Old Town Guild' },
      { id: 'g2', name: 'Old Town Watch' },
    ] });
    // g2's store cannot be read: the hydrated read drops it.
    repos.groups.readEvery.mockResolvedValue({
      rows: [{ id: 'g1', name: 'Old Town Guild' }], skipped: [{ id: 'g2', reason: 'store-unreadable', issues: ['GROUP_STORE_UNAVAILABLE'] }],
    });

    const [preview] = await ownerRecordsHandler.scan(run, wanted('groups'));
    expect(preview).toMatchObject({ records: 1 });
    expect(preview.notes[0]).toContain('1 group could not be read');

    const [outcome] = await ownerRecordsHandler.apply(run, wanted('groups'), noReport);
    expect(repos.groups.update).toHaveBeenCalledTimes(1);
    expect(repos.groups.update).toHaveBeenCalledWith('g1', { name: 'New Town Guild' });
    expect(outcome).toMatchObject({ recordsChanged: 1, errorCount: 1 });
    expect(outcome.errors[0]).toContain('Group "Old Town Watch": its store could not be read');
  });
});

describe('characters', () => {
  const ada = {
    id: 'char-1',
    name: 'Ada of Old Town',
    description: 'Speaks of Old Town often.',
    aliases: ['The Old Town Fox'],
    scenarios: [{ id: 's1', title: 'Market day', content: 'Old Town market.' }],
    systemPrompts: [{ id: 'p1', name: 'Default', content: 'You live in Old Town.' }],
    physicalDescription: null,
  };

  it('fails when the characters cannot be read, and does not count none', async () => {
    repos.characters.findAll.mockImplementation(() => failedRead([]));
    await expect(charactersHandler.scan(run, wanted('characters'))).rejects.toThrow('disk I/O error');
    await expect(charactersHandler.apply(run, wanted('characters'), noReport)).rejects.toThrow('disk I/O error');
  });

  it('never rewrites an archived character', async () => {
    repos.characters.findAll.mockResolvedValue([{ ...ada, archivedAt: NOW }]);
    const [outcome] = await charactersHandler.apply(run, wanted('characters'), noReport);
    expect(repos.characters.update).not.toHaveBeenCalled();
    expect(outcome.recordsChanged).toBe(0);
  });

  it('writes fields, scenarios and prompts each through its own method', async () => {
    repos.characters.findAll.mockResolvedValue([ada]);

    const [outcome] = await charactersHandler.apply(run, wanted('characters'), noReport);

    expect(repos.characters.update).toHaveBeenCalledWith('char-1', {
      name: 'Ada of New Town',
      description: 'Speaks of New Town often.',
      aliases: ['The New Town Fox'],
    });
    expect(repos.characters.updateScenario).toHaveBeenCalledWith('char-1', 's1', {
      title: 'Market day',
      content: 'New Town market.',
    });
    expect(repos.characters.updateSystemPrompt).toHaveBeenCalledWith('char-1', 'p1', {
      name: 'Default',
      content: 'You live in New Town.',
    });
    expect(outcome).toMatchObject({ recordsChanged: 1, occurrences: 5, reembedQueued: 1 });
  });

  it('does not count a character who went between the read and the write', async () => {
    repos.characters.findAll.mockResolvedValue([ada]);
    repos.characters.update.mockResolvedValue(null);
    const [outcome] = await charactersHandler.apply(run, wanted('characters'), noReport);
    expect(outcome).toMatchObject({ recordsChanged: 0, occurrences: 0, errorCount: 0 });
    expect(repos.characters.updateScenario).not.toHaveBeenCalled();
  });
});

// #966: these passes await only synchronous SQLite calls, so without a yield
// nothing else in the process runs (a Stop request included) until they end.
describe('the character and owner-record passes give the server a turn', () => {
  slowRowsInEachTest();
  const cast = ['c1', 'c2', 'c3'].map((id) => ({
    id, name: `${id} of Old Town`, aliases: [], scenarios: [], systemPrompts: [], physicalDescription: null,
  }));
  const owned = ['r1', 'r2', 'r3'].map((id) => ({ id, name: `${id} of Old Town` }));

  const passes = [
    { id: 'characters', handler: charactersHandler },
    { id: 'projects', handler: ownerRecordsHandler },
    { id: 'groups', handler: ownerRecordsHandler },
  ] as const;

  beforeEach(() => {
    repos.characters.findAll.mockResolvedValue(cast);
    repos.projects.readEveryRaw.mockResolvedValue({ rows: owned, skipped: [] });
    repos.groups.readEveryRaw.mockResolvedValue({ rows: owned, skipped: [] });
  });

  it.each(passes)('$id: a scan lets waiting work run before it ends', async ({ id, handler }) => {
    let served = false;
    setImmediate(() => { served = true; });
    const [preview] = await handler.scan(run, wanted(id));
    expect(served).toBe(true);
    expect(preview.records).toBe(3);
  });

  it.each(passes)('$id: a stop asked for during the first write halts the pass there', async ({ id, handler }) => {
    let stop = false;
    repos[id].update.mockImplementationOnce(async (recordId: string) => {
      setImmediate(() => { stop = true; });
      return { id: recordId };
    });

    const [outcome] = await handler.apply({ ...run, stopRequested: () => stop }, wanted(id), noReport);

    expect(repos[id].update).toHaveBeenCalledTimes(1);
    expect(outcome.recordsChanged).toBe(1);
  });

  it.each(passes)('$id: rewrites a record as it stands when written', async ({ id, handler }) => {
    repos[id].findById.mockImplementation(async (recordId: string) => {
      if (recordId === 'c1' || recordId === 'r1') return { ...cast[0], id: recordId, name: 'Old Town, edited' };
      if (recordId === 'c2' || recordId === 'r2') return { ...cast[1], id: recordId, name: 'Renamed by hand' };
      return null;
    });

    const [outcome] = await handler.apply(run, wanted(id), noReport);

    expect(repos[id].update.mock.calls.map((call) => call[1])).toEqual([{ name: 'New Town, edited' }]);
    expect(outcome).toMatchObject({ recordsChanged: 1, errorCount: 0 });
    expect(noReport).toHaveBeenLastCalledWith(id, 3, 3);
  });

  it.each(passes)('$id: reports a record that cannot be read again and goes on', async ({ id, handler }) => {
    repos[id].findById.mockRejectedValueOnce(new Error('store unavailable'));

    const [outcome] = await handler.apply(run, wanted(id), noReport);

    expect(outcome).toMatchObject({ recordsChanged: 2, errorCount: 1 });
    expect(outcome.errors[0]).toContain('store unavailable');
  });

  it('leaves a character archived since the list was read', async () => {
    repos.characters.findById.mockImplementation(async (id: string) => ({ ...cast[0], id, archivedAt: NOW }));
    const [outcome] = await charactersHandler.apply(run, wanted('characters'), noReport);
    expect(repos.characters.update).not.toHaveBeenCalled();
    expect(outcome.recordsChanged).toBe(0);
  });
});
