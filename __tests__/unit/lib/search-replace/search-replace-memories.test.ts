/**
 * Search and replace over memories (bug 233): each replaced row is written
 * through updateMemory with the old row as its baseline, so the new text is
 * re-embedded in the same write. A row whose new text cannot be embedded is
 * left unchanged and reported.
 */

import { executeSearchReplace, getSearchReplacePreview, planMemoryReplacement } from '@/lib/search-replace/search-replace-service';
import { updateMemory } from '@/lib/memory/admission';
import { getRepositories } from '@/lib/repositories/factory';
import { planMemoryRewrite } from '@/lib/search-replace/memory-plan';
import { rewriteMemories } from '@/lib/search-replace/memory-rewrite';
import { PartialMessageReplaceError } from '@/lib/search-replace/message-plan';
import { replaceInChatMessages } from '@/lib/search-replace/replace-chat-messages';
import { createTextMatcher } from '@/lib/search-replace/text-matcher';
import { slowRowsInEachTest } from '../../../helpers/slow-rows';
import { useFakeRepositories } from '../../../helpers/fake-repositories';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, jest.Mock> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }));
jest.mock('@/lib/memory/admission', () => ({ updateMemory: jest.fn() }));
// The message door (which also queues the archive render) has its own tests.
jest.mock('@/lib/search-replace/replace-chat-messages', () => ({ replaceInChatMessages: jest.fn() }));

const mockEdit = updateMemory as jest.Mock;
const mockRepos = getRepositories as jest.Mock;

const laura = {
  id: 'mem-1',
  characterId: 'char-1',
  content: 'Laura keeps the key under the mat.',
  summary: 'Laura hides the key',
  keywords: ['Laura', 'key'],
};
const other = {
  id: 'mem-2',
  characterId: 'char-1',
  content: 'The tide came in at Laura Bay.',
  summary: 'Tide',
  keywords: [],
};

/** The memory repository over fixed rows; a memory is read again just before it is rewritten. */
const memoryRepo = (rows: Array<{ id: string }>) => ({
  findMemoriesWithText: jest.fn(async () => rows),
  findByIdForCharacter: jest.fn(async (_characterId: string, id: string) => rows.find((row) => row.id === id) ?? null),
});

const request = {
  scope: { type: 'character', characterId: 'char-1' },
  searchText: 'Laura',
  replaceText: 'Lauren',
  includeMessages: false,
  includeMemories: true,
} as never;

describe('planMemoryReplacement', () => {
  it('rewrites only the fields that contain the search text', () => {
    expect(planMemoryReplacement(laura, 'Laura', 'Lauren')).toEqual({
      content: 'Lauren keeps the key under the mat.',
      summary: 'Lauren hides the key',
      keywords: ['Lauren', 'key'],
    });
    expect(planMemoryReplacement(other, 'Laura', 'Lauren')).toEqual({
      content: 'The tide came in at Lauren Bay.',
    });
  });

  it('neither changes nor counts a marker of origin among the keywords (#1021)', () => {
    const plan = (row: { keywords: string[]; content?: string }) =>
      planMemoryRewrite({ content: '', summary: '', ...row }, createTextMatcher('stretch', 'span'), 3);
    expect(plan({ keywords: ['from a stretch', 'home stretch'] })).toMatchObject({
      patch: { keywords: ['from a stretch', 'home span'] },
      occurrences: 1,
      excerpts: [{ field: 'keywords' }],
    });
    expect(plan({ keywords: ['harbor', 'from a stretch'] })).toBeNull();
    expect(plan({ content: 'A stretch of road.', keywords: ['from a stretch'] })!.patch).toEqual({ content: 'A span of road.' });
  });

  it('returns null when nothing matches or the search text is empty', () => {
    expect(planMemoryReplacement(laura, 'Ophelia', 'X')).toBeNull();
    expect(planMemoryReplacement(laura, '', 'X')).toBeNull();
  });
});

describe('executeSearchReplace — memories (bug 233)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRepos.mockReturnValue({
      memories: memoryRepo([laura, other]),
    });
  });

  it('writes each row through updateMemory with the replaced fields', async () => {
    mockEdit.mockResolvedValue({ ok: true, memory: {} });

    const result = await executeSearchReplace(request, 'u1');

    expect(mockEdit).toHaveBeenCalledTimes(2);
    expect(mockEdit).toHaveBeenCalledWith(
      'char-1',
      'mem-1',
      expect.any(Function),
      { userId: 'u1' }
    );
    // The plan is handed over as a function of the row about to be written (#1076).
    expect(mockEdit.mock.calls[0][2](laura)).toMatchObject({
      content: 'Lauren keeps the key under the mat.',
      summary: 'Lauren hides the key',
    });
    expect(result.memoriesUpdated).toBe(2);
    expect(result.errors).toEqual([]);
  });

  it('reports a row whose new text could not be embedded and does not count it', async () => {
    mockEdit
      .mockResolvedValueOnce({ ok: false, reason: 'embedding-failed', message: 'provider down' })
      .mockResolvedValueOnce({ ok: true, memory: {} });

    const result = await executeSearchReplace(request, 'u1');

    expect(result.memoriesUpdated).toBe(1);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain('mem-1');
  });
});

describe('messages that cannot be read are not messages without the text', () => {
  const overMessages = { ...(request as object), includeMessages: true, includeMemories: false } as never;

  it.each(['the chats', 'the messages'])('the counts and the replace: %s', async (what) => {
    const repos = useFakeRepositories({ chats: { findByCharacterId: async () => [{ id: 'chat-1' } as never] } });
    if (what === 'the chats') repos.failReads('chats', 'findByCharacterId');
    else repos.failReads('chats', 'countMessagesWithText');
    await expect(getSearchReplacePreview(overMessages)).rejects.toThrow('disk I/O error');
    // The message door reads strictly by itself; the list of chats is this service's.
    if (what === 'the chats') await expect(executeSearchReplace(overMessages, 'u1')).rejects.toThrow('disk I/O error');
  });
});

describe('executeSearchReplace — embedding provider down', () => {
  // The wizard shares the Library tool's loop, so it stops too: without the
  // stop, a character with thousands of matching memories waited out a
  // provider timeout for every one of them.
  it('stops after five embedding failures in a row and says how many were left', async () => {
    jest.clearAllMocks();
    const many = Array.from({ length: 12 }, (_, i) => ({ ...laura, id: `mem-${i}` }));
    mockRepos.mockReturnValue({ memories: memoryRepo(many) });
    mockEdit.mockResolvedValue({ ok: false, reason: 'embedding-failed', message: 'provider down' });

    const result = await executeSearchReplace(request, 'u1');

    expect(mockEdit).toHaveBeenCalledTimes(5);
    expect(result.memoriesUpdated).toBe(0);
    expect(result.errors).toHaveLength(6);
    expect(result.errors[5]).toContain('7 more memories were not attempted');
  });

  it('does not stop for failures a success interrupts', async () => {
    jest.clearAllMocks();
    const many = Array.from({ length: 12 }, (_, i) => ({ ...laura, id: `mem-${i}` }));
    mockRepos.mockReturnValue({ memories: memoryRepo(many) });
    let call = 0;
    mockEdit.mockImplementation(async () =>
      ++call % 3 === 0 ? { ok: true, memory: {} } : { ok: false, reason: 'embedding-failed', message: 'flaky' },
    );

    const result = await executeSearchReplace(request, 'u1');

    expect(mockEdit).toHaveBeenCalledTimes(12);
    expect(result.memoriesUpdated).toBe(4);
  });
});

describe('rewriteMemories — a stop (#441)', () => {
  it('leaves the memories after the stop as they are', async () => {
    jest.clearAllMocks();
    const many = Array.from({ length: 6 }, (_, i) => ({ ...laura, id: `mem-${i}` }));
    mockRepos.mockReturnValue({ memories: memoryRepo(many) });
    mockEdit.mockResolvedValue({ ok: true, memory: {} });
    let stop = false;

    const run = await rewriteMemories(
      many as never,
      createTextMatcher('Laura', 'Lauren'),
      'u1',
      (_event, position) => { if (position === 2) stop = true; },
      () => stop,
    );

    expect(mockEdit).toHaveBeenCalledTimes(2);
    expect(run).toEqual({ planned: 6, attempted: 2, stoppedForEmbedding: false });
  });
});

// #966: a keywords-only change embeds nothing, so without a yield the loop runs
// in microtasks alone and nothing else in the process is served until it ends.
describe('rewriteMemories — giving the server a turn', () => {
  slowRowsInEachTest();
  const many = Array.from({ length: 4 }, (_, i) => ({ ...laura, id: `mem-${i}` }));
  const matcher = createTextMatcher('Laura', 'Lauren');

  beforeEach(() => {
    jest.clearAllMocks();
    mockRepos.mockReturnValue({ memories: memoryRepo(many) });
    mockEdit.mockReset();
    mockEdit.mockResolvedValue({ ok: true, memory: {} });
  });

  it('lets waiting work in while it looks for the memories to rewrite', async () => {
    let served = false;
    // Three turns on: the one before the first rewrite is not enough.
    setImmediate(() => setImmediate(() => setImmediate(() => { served = true; })));
    const run = await rewriteMemories(many as never, createTextMatcher('Ophelia', 'X'), 'u1', jest.fn());
    expect(run.planned).toBe(0);
    expect(served).toBe(true);
  });

  it('lets waiting work in while a preview counts the memories', async () => {
    let served = false;
    setImmediate(() => { served = true; });
    const preview = await getSearchReplacePreview(request);
    expect(preview.memoryMatches).toBe(4);
    expect(served).toBe(true);
  });

  it('hears a stop that arrives during the first write', async () => {
    let stop = false;
    mockEdit.mockImplementationOnce(async () => {
      setImmediate(() => { stop = true; });
      return { ok: true, memory: {} };
    });

    const run = await rewriteMemories(many as never, matcher, 'u1', jest.fn(), () => stop);

    expect(run).toEqual({ planned: 4, attempted: 1, stoppedForEmbedding: false });
  });

  it('rewrites a memory as it stands when written, and leaves one that no longer matches or is gone', async () => {
    const now = [
      { ...laura, id: 'mem-0', content: 'Laura moved the key to the shed.' },
      { ...laura, id: 'mem-1', content: 'Edited by hand.', summary: 'Edited', keywords: [] },
      { ...laura, id: 'mem-3' },
    ];
    mockRepos.mockReturnValue({ memories: memoryRepo(now) });
    const kinds: string[] = [];

    await rewriteMemories(many as never, matcher, 'u1', (event) => { kinds.push(event.kind); });

    expect(kinds).toEqual(['changed', 'gone', 'gone', 'changed']);
    expect(mockEdit.mock.calls.map((call) => call[1])).toEqual(['mem-0', 'mem-3']);
    expect(mockEdit.mock.calls[0][2](now[0]).content).toBe('Lauren moved the key to the shed.');
  });
});

describe('executeSearchReplace — a chat whose messages fail partway (#1078)', () => {
  it('counts the messages already changed and says so beside the error', async () => {
    jest.clearAllMocks();
    mockRepos.mockReturnValue({
      chats: { findByCharacterId: jest.fn(async () => [{ id: 'chat-1' }, { id: 'chat-2' }, { id: 'chat-3' }]) },
    });
    const written = (messages: number) => ({
      spoken: { messages, occurrences: messages },
      staff: { messages: 0, occurrences: 0 },
    });
    jest.mocked(replaceInChatMessages)
      .mockRejectedValueOnce(new PartialMessageReplaceError(new Error('disk full'), written(1)))
      .mockRejectedValueOnce(new Error('disk full'))
      .mockResolvedValueOnce({ counts: written(2), messagesUpdated: 2, renderQueued: true });

    const result = await executeSearchReplace(
      { ...(request as object), includeMessages: true, includeMemories: false } as never,
      'u1',
    );

    expect(result).toMatchObject({ messagesUpdated: 3, chatsAffected: 2 });
    expect(result.errors).toEqual([
      'Failed to update messages in chat chat-1: disk full (1 message in this chat had already been changed)',
      'Failed to update messages in chat chat-2: disk full',
    ]);
  });
});

describe('getSearchReplacePreview — memories', () => {
  beforeEach(() => jest.clearAllMocks());

  // The row read is a case-folding LIKE; the replacement is case-sensitive.
  // The preview must count what the replacement will change, not what the
  // LIKE found: "laura" against "Laura" rows changes nothing.
  it('counts only the memories the replacement will change', async () => {
    const findMemoriesWithText = jest.fn(async () => [laura, other]);
    mockRepos.mockReturnValue({
      memories: { findMemoriesWithText },
    });

    const lower = await getSearchReplacePreview({ ...(request as object), searchText: 'laura' } as never);
    expect(lower.memoryMatches).toBe(0);
    expect(lower.affectedMemories).toBe(0);

    const exact = await getSearchReplacePreview(request);
    expect(exact.memoryMatches).toBe(2);
    expect(findMemoriesWithText).toHaveBeenLastCalledWith('char-1', null, 'Laura');
  });
});
