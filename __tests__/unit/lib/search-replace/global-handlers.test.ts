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
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import { replaceInChatMessages } from '@/lib/search-replace/replace-chat-messages';
import { rewriteContextSummary } from '@/lib/chat/context-summary';
import { updateMemory } from '@/lib/memory/admission';
import { getRepositories } from '@/lib/repositories/factory';
import { getUserRepositories } from '@/lib/repositories/user-scoped';
import type { ReplaceTargetId } from '@/lib/search-replace/targets';

jest.mock('@/lib/logger', () => {
  const make = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => make()),
  });
  return { logger: make() };
});
jest.mock('@/lib/search-replace/replace-chat-messages', () => ({ replaceInChatMessages: jest.fn() }));
jest.mock('@/lib/chat/context-summary', () => ({ rewriteContextSummary: jest.fn() }));
jest.mock('@/lib/memory/admission', () => ({ updateMemory: jest.fn() }));
jest.mock('@/lib/repositories/user-scoped', () => ({ getUserRepositories: jest.fn() }));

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
      findByUserIdOrThrow: jest.fn(async () => []),
      findChatIdsWithMessageText: jest.fn(async () => []),
      getMessages: jest.fn(async () => []),
      update: jest.fn(async () => null),
    },
    memories: {
      findMemoriesWithText: jest.fn(async () => []),
      findAllOrThrow: jest.fn(async () => []),
    },
    characters: {
      findAllRawOrThrow: jest.fn(async () => []),
      findNamesByIds: jest.fn(async () => new Map()),
      findByUserId: jest.fn(async () => []),
      update: jest.fn(async () => null),
      updateScenario: jest.fn(async () => null),
      updateSystemPrompt: jest.fn(async () => null),
    },
    projects: {
      findAll: jest.fn(async () => []),
      findAllRawOrThrow: jest.fn(async () => []),
      update: jest.fn(async () => null),
    },
    groups: {
      findAll: jest.fn(async () => []),
      findAllRawOrThrow: jest.fn(async () => []),
      update: jest.fn(async () => null),
    },
  };
  // Owner records list strictly: raw rows (strict) with the hydrated ones laid over.
  for (const kind of ['projects', 'groups'] as const) {
    repos[kind].findAll.mockImplementation(async () => repos[kind].findAllRawOrThrow());
  }
  jest.mocked(getRepositories).mockReturnValue(repos as never);
  jest.mocked(getUserRepositories).mockReturnValue(repos as never);
});

describe('messages', () => {
  beforeEach(() => {
    repos.chats.findByUserIdOrThrow.mockResolvedValue([chat('a'), chat('b'), chat('c', { chatType: 'calliope' })]);
    repos.chats.findChatIdsWithMessageText.mockResolvedValue(['a', 'c']);
  });

  it('reads only the chats the index says hold the term, and never a theme conversation', async () => {
    repos.chats.getMessages.mockResolvedValue([
      line('m1', 'Old Town at night. Old Town at dawn.'),
      line('m2', 'Old Town welcomes you', { systemSender: 'host' }),
      line('m3', '{"result":"Old Town"}', { role: 'TOOL' }),
    ]);

    const previews = await messagesHandler.scan(run, wanted('messages', 'staff-messages'));

    expect(repos.chats.findChatIdsWithMessageText).toHaveBeenCalledWith('Old Town');
    expect(repos.chats.getMessages.mock.calls.map((call) => call[0])).toEqual(['a']);
    expect(previews.map((p) => [p.id, p.records, p.occurrences])).toEqual([
      ['messages', 1, 2],
      ['staff-messages', 1, 1],
    ]);
    expect(previews[0].samples[0].location).toBe('Chat: Chat a');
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

    expect(replaceInChatMessages).toHaveBeenCalledWith('a', run.matcher, 'user-1', ['spoken', 'staff']);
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
});

describe('chat titles and running summaries', () => {
  it('counts titles and summaries, and passes over a summary that is only the scenario', async () => {
    repos.chats.findByUserIdOrThrow.mockResolvedValue([
      chat('a', { title: 'A night in Old Town', contextSummary: 'They walked through Old Town.' }),
      chat('b', { contextSummary: 'Old Town', scenarioText: 'Old Town' }),
    ]);

    const previews = await chatRowsHandler.scan(run, wanted('chat-titles', 'summaries'));

    expect(previews.map((p) => [p.id, p.records])).toEqual([['chat-titles', 1], ['summaries', 1]]);
  });

  it('writes the title on the row and the summary through its one writer', async () => {
    repos.chats.findByUserIdOrThrow.mockResolvedValue([
      chat('a', { title: 'A night in Old Town', contextSummary: 'Old Town, twice: Old Town.' }),
    ]);
    jest.mocked(rewriteContextSummary).mockImplementation(async (_id, rewrite) => {
      expect(rewrite('Old Town, twice: Old Town.')).toBe('New Town, twice: New Town.');
      return true;
    });

    const outcomes = await chatRowsHandler.apply(run, wanted('chat-titles', 'summaries'), noReport);

    expect(repos.chats.update).toHaveBeenCalledWith('a', { title: 'A night in New Town' });
    expect(outcomes[0]).toMatchObject({ id: 'chat-titles', recordsChanged: 1, occurrences: 1, reembedQueued: 0 });
    expect(outcomes[1]).toMatchObject({ id: 'summaries', recordsChanged: 1, occurrences: 2, reembedQueued: 1 });
  });

  it('leaves a title alone when only summaries were asked for', async () => {
    repos.chats.findByUserIdOrThrow.mockResolvedValue([chat('a', { title: 'Old Town' })]);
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

  it('writes through updateMemory and counts a re-embed only when the embedded text changed', async () => {
    repos.memories.findMemoriesWithText.mockResolvedValue([
      memory('m1'),
      memory('m2', { content: 'Elsewhere.', summary: 'Elsewhere' }),
    ]);
    jest.mocked(updateMemory).mockResolvedValue({ ok: true, memory: {} as never });

    const [outcome] = await memoriesHandler.apply(run, wanted('memories'), noReport);

    expect(updateMemory).toHaveBeenCalledWith(
      'char-1',
      'm1',
      { content: 'She grew up in New Town.', summary: 'Raised in New Town', keywords: ['New Town'] },
      { userId: 'user-1' },
    );
    expect(updateMemory).toHaveBeenCalledWith('char-1', 'm2', { keywords: ['New Town'] }, { userId: 'user-1' });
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

// J4: the class reads are strict, so a failed read reaches the engine's
// "could not be rewritten" note instead of reporting "0 changed".
describe('a failed read is not an empty class', () => {
  it('messages: the chat list read throws', async () => {
    repos.chats.findByUserIdOrThrow.mockRejectedValue(new Error('database is locked'));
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
    repos.projects.findAllRawOrThrow.mockResolvedValue([
      { id: 'p1', name: 'Old Town Chronicle', description: null, instructions: 'Set every scene in Old Town.' },
      { id: 'p2', name: 'Elsewhere', description: 'No mention', instructions: null },
    ]);

    const outcomes = await ownerRecordsHandler.apply(run, wanted('projects'), noReport);

    expect(repos.groups.findAllRawOrThrow).not.toHaveBeenCalled();
    expect(repos.projects.update).toHaveBeenCalledTimes(1);
    expect(repos.projects.update).toHaveBeenCalledWith('p1', {
      name: 'New Town Chronicle',
      instructions: 'Set every scene in New Town.',
    });
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ id: 'projects', recordsChanged: 1, occurrences: 2, reembedQueued: 1 });
  });

  it('reports a record its repository refuses', async () => {
    repos.groups.findAllRawOrThrow.mockResolvedValue([{ id: 'g1', name: 'Old Town Guild' }]);
    repos.groups.update.mockRejectedValue(new Error('name too long'));

    const [outcome] = await ownerRecordsHandler.apply(run, wanted('groups'), noReport);

    expect(outcome).toMatchObject({ id: 'groups', recordsChanged: 0, errorCount: 1 });
    expect(outcome.errors[0]).toBe('Group "Old Town Guild": name too long');
  });

  // J4: a failed read must not read as "nothing to rewrite".
  it('throws when the table cannot be read, so the engine notes the class', async () => {
    repos.projects.findAllRawOrThrow.mockRejectedValue(new Error('database is locked'));

    await expect(ownerRecordsHandler.apply(run, wanted('projects'), noReport)).rejects.toThrow('database is locked');
    await expect(ownerRecordsHandler.scan(run, wanted('projects'))).rejects.toThrow('database is locked');
  });

  it('reports a record whose store cannot be read and leaves it alone', async () => {
    repos.groups.findAllRawOrThrow.mockResolvedValue([
      { id: 'g1', name: 'Old Town Guild' },
      { id: 'g2', name: 'Old Town Watch' },
    ]);
    // g2's store cannot be read: the hydrated read drops it.
    repos.groups.findAll.mockResolvedValue([{ id: 'g1', name: 'Old Town Guild' }]);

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

  it('never rewrites an archived character', async () => {
    repos.characters.findByUserId.mockResolvedValue([{ ...ada, archivedAt: NOW }]);
    const [outcome] = await charactersHandler.apply(run, wanted('characters'), noReport);
    expect(repos.characters.update).not.toHaveBeenCalled();
    expect(outcome.recordsChanged).toBe(0);
  });

  it('writes fields, scenarios and prompts each through its own method', async () => {
    repos.characters.findByUserId.mockResolvedValue([ada]);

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
});
