/**
 * Tests for the global search route (GET /api/v1/ui/search).
 *
 * Covers the `documents` branch end to end — result shape, the standalone
 * deep link it hands out, counts, and the skip-when-unrequested rule — plus
 * the response contract the search UI depends on: results grouped by type in
 * a fixed order, name and title hits ranked above body hits inside a type, a
 * per-type bound, single-type paging and the 2-character floor (#472).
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

jest.mock('@/lib/api/middleware', () => ({
  createContextHandler:
    (handler: (req: any, ctx: any) => Promise<any>) =>
    async (req: any, ctx: any) =>
      handler(req, ctx),
}));

jest.mock('@/lib/mount-index/document-text-search', () => ({
  searchDocumentText: jest.fn(),
}));

import { GET as routeGET } from '@/server/routes/v1/ui/search/route';
import { searchDocumentText } from '@/lib/mount-index/document-text-search';
import type { SearchGroup, SearchResponse, SearchType } from '@/lib/schemas/search.types';

/** The handler as the middleware mock exposes it: `(req, ctx)`. */
const GET = routeGET as unknown as (req: unknown, ctx: unknown) => Promise<Response>;

const documentSearch = searchDocumentText as jest.MockedFunction<typeof searchDocumentText>;

function documentMatch(overrides: Record<string, unknown> = {}) {
  return {
    linkId: 'link-1',
    mountPointId: 'mp-1',
    mountPointName: 'Library',
    storeType: 'documents' as const,
    relativePath: 'Notes/manifesto.md',
    fileName: 'manifesto.md',
    matchedField: 'fileName' as const,
    matchedValue: 'manifesto.md',
    snippet: 'Notes/manifesto.md',
    matchPriority: 1 as const,
    updatedAt: '2026-08-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeCtx(overrides: Record<string, unknown> = {}) {
  const repos = {
    characters: { findAll: jest.fn(async () => [] as unknown[]) },
    chats: {
      findAll: jest.fn(async () => [] as unknown[]),
      searchMessagesGlobal: jest.fn(async () => [] as unknown[]),
    },
    memories: { searchByContent: jest.fn(async () => [] as unknown[]) },
    tags: { findAll: jest.fn(async () => [] as unknown[]) },
    ...overrides,
  };
  return { ctx: { user: { id: 'user-1' }, repos }, repos };
}

function req(params: Record<string, string>) {
  const url = new URL('http://localhost/api/v1/ui/search');
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return { url: url.href };
}

async function body(res: { json: () => Promise<unknown> }): Promise<SearchResponse> {
  return (await res.json()) as SearchResponse;
}

function group(data: SearchResponse, type: SearchType): SearchGroup {
  const found = data.groups.find((g) => g.type === type);
  if (!found) throw new Error(`no ${type} group in ${JSON.stringify(data.groups.map((g) => g.type))}`);
  return found;
}

beforeEach(() => {
  jest.clearAllMocks();
  documentSearch.mockResolvedValue({ results: [], totalCount: 0 });
});

// ============================================================================
// Request validation
// ============================================================================

describe('query validation', () => {
  it('400s without a query', async () => {
    const { ctx } = makeCtx();
    const res = await GET(req({}), ctx);
    expect(res.status).toBe(400);
  });

  it('400s on a one-character query', async () => {
    const { ctx } = makeCtx();
    const res = await GET(req({ q: 'a' }), ctx);
    expect(res.status).toBe(400);
  });

  it('400s on an offset when more than one type is searched', async () => {
    const { ctx } = makeCtx();
    const res = await GET(req({ q: 'manifesto', types: 'documents,chats', offset: '5' }), ctx);
    expect(res.status).toBe(400);
  });

  it('400s on an offset when every type is searched', async () => {
    const { ctx } = makeCtx();
    const res = await GET(req({ q: 'manifesto', offset: '0' }), ctx);
    expect(res.status).toBe(400);
  });
});

// ============================================================================
// The documents branch
// ============================================================================

describe('documents branch', () => {
  it('returns a document result with a chat-free standalone deep link', async () => {
    documentSearch.mockResolvedValue({ results: [documentMatch()], totalCount: 1 });
    const { ctx } = makeCtx();

    const res = await GET(req({ q: 'manifesto', types: 'documents' }), ctx);
    const data = await body(res);

    expect(res.status).toBe(200);
    const documents = group(data, 'documents');
    expect(documents.results).toHaveLength(1);
    expect(documents.results[0]).toMatchObject({
      id: 'link-1',
      type: 'documents',
      name: 'manifesto.md',
      matchedField: 'fileName',
      mountPointId: 'mp-1',
      mountPointName: 'Library',
      storeType: 'documents',
      relativePath: 'Notes/manifesto.md',
      matchPriority: 1,
    });
    // The link names the store by id, so a bookmark of it survives a rename.
    expect(documents.results[0].url).toBe(
      '/workspace?open=document-standalone&scope=document_store' +
        '&mountPoint=mp-1&filePath=Notes%2Fmanifesto.md'
    );
    expect(data.groups.map((g) => g.type)).toEqual(['documents']);
    expect(data.countsByType).toEqual({ documents: 1 });
  });

  it('percent-encodes a path that needs it, and never puts the store name in the link', async () => {
    documentSearch.mockResolvedValue({
      results: [
        documentMatch({ mountPointName: 'Ada & Co', relativePath: 'Notes/a b?.md' }),
      ],
      totalCount: 1,
    });
    const { ctx } = makeCtx();

    const data = await body(await GET(req({ q: 'manifesto', types: 'documents' }), ctx));

    const url = group(data, 'documents').results[0].url;
    expect(url).toContain('mountPoint=mp-1');
    expect(url).not.toContain('Ada');
    expect(url).toContain('filePath=Notes%2Fa%20b%3F.md');
  });

  it('skips the branch entirely when documents are not requested', async () => {
    const { ctx } = makeCtx();

    await GET(req({ q: 'manifesto', types: 'chats,characters' }), ctx);

    expect(documentSearch).not.toHaveBeenCalled();
  });

  it('searches documents when no types filter is given', async () => {
    const { ctx } = makeCtx();

    await GET(req({ q: 'manifesto' }), ctx);

    expect(documentSearch).toHaveBeenCalledWith('manifesto', { limit: 100 });
  });

  it('ignores unknown type names and falls back to every type', async () => {
    const { ctx } = makeCtx();

    await GET(req({ q: 'manifesto', types: 'sausages' }), ctx);

    expect(documentSearch).toHaveBeenCalled();
  });

  it('reports no group when nothing matched', async () => {
    const { ctx } = makeCtx();

    const data = await body(await GET(req({ q: 'manifesto', types: 'documents' }), ctx));

    expect(data.groups).toEqual([]);
    expect(data.totalCount).toBe(0);
    expect(data.countsByType).toEqual({});
  });

  it('500s when the document search blows up', async () => {
    documentSearch.mockRejectedValue(new Error('mount index unreadable'));
    const { ctx } = makeCtx();

    const res = await GET(req({ q: 'manifesto', types: 'documents' }), ctx);

    expect(res.status).toBe(500);
  });
});

// ============================================================================
// Groups, ranking and bounds (#472)
// ============================================================================

const RECENT = '2026-09-01T00:00:00.000Z';
const OLD = '2025-01-01T00:00:00.000Z';

function memory(i: number) {
  return {
    id: `mem-${i}`,
    characterId: 'char-1',
    summary: `A memory about the lighthouse, number ${i}`,
    importance: 0.5,
    source: 'AUTO',
    createdAt: RECENT,
    updatedAt: RECENT,
  };
}

describe('groups', () => {
  it('shows the chat whose title matches even when memories outnumber it', async () => {
    const memories = Array.from({ length: 56 }, (_, i) => memory(i));
    const { ctx } = makeCtx({
      characters: { findAll: jest.fn(async () => [{ id: 'char-1', name: 'Ada' }]) },
      chats: {
        findAll: jest.fn(async () => [
          { id: 'chat-1', title: 'Lighthouse', chatType: 'salon', participants: [], updatedAt: OLD },
        ]),
        searchMessagesGlobal: jest.fn(async () => [] as unknown[]),
      },
      memories: { searchByContent: jest.fn(async () => memories) },
    });

    const data = await body(await GET(req({ q: 'lighthouse' }), ctx));

    expect(data.groups[0].type).toBe('chats');
    expect(data.groups[0].results[0].id).toBe('chat-1');
    const mems = group(data, 'memories');
    expect(mems.results).toHaveLength(5);
    expect(mems.total).toBe(56);
    expect(mems.hasMore).toBe(true);
    expect(data.countsByType).toEqual({ chats: 1, memories: 56 });
    expect(data.totalCount).toBe(57);
    expect(data).not.toHaveProperty('results');
  });

  it('lists groups in the fixed order: chats, characters, documents, tags, messages, memories', async () => {
    documentSearch.mockResolvedValue({ results: [documentMatch({ fileName: 'lighthouse.md' })], totalCount: 1 });
    const { ctx } = makeCtx({
      characters: { findAll: jest.fn(async () => [{ id: 'char-1', name: 'Lighthouse Keeper', updatedAt: OLD }]) },
      chats: {
        findAll: jest.fn(async () => [
          { id: 'chat-1', title: 'The lighthouse', chatType: 'salon', participants: [], updatedAt: OLD },
        ]),
        searchMessagesGlobal: jest.fn(async () => [
          { messageId: 'm1', chatId: 'chat-1', role: 'USER', createdAt: RECENT, content: 'to the lighthouse' },
        ]),
      },
      memories: { searchByContent: jest.fn(async () => [memory(1)]) },
      tags: { findAll: jest.fn(async () => [{ id: 'tag-1', name: 'lighthouse', updatedAt: RECENT }]) },
    });

    const data = await body(await GET(req({ q: 'lighthouse' }), ctx));

    expect(data.groups.map((g) => g.type)).toEqual([
      'chats', 'characters', 'documents', 'tags', 'messages', 'memories',
    ]);
  });

  it('bounds each group by perType, clamped to 1–50, default 5', async () => {
    const memories = Array.from({ length: 60 }, (_, i) => memory(i));
    const ctxFor = () =>
      makeCtx({
        characters: { findAll: jest.fn(async () => [{ id: 'char-1', name: 'Ada' }]) },
        memories: { searchByContent: jest.fn(async () => memories) },
      }).ctx;

    const count = async (params: Record<string, string>) =>
      group(await body(await GET(req({ q: 'lighthouse', types: 'memories', ...params }), ctxFor())), 'memories')
        .results.length;

    expect(await count({})).toBe(5);
    expect(await count({ perType: '2' })).toBe(2);
    expect(await count({ perType: '999' })).toBe(50);
    expect(await count({ perType: '0' })).toBe(1);
    expect(await count({ perType: 'lots' })).toBe(5);
    // `limit` is gone: it bounds nothing.
    expect(await count({ limit: '40' })).toBe(5);
  });

  it('pages one type with offset, consistently', async () => {
    documentSearch.mockResolvedValue({
      results: [
        documentMatch({ linkId: 'a', updatedAt: '2026-08-03T00:00:00.000Z' }),
        documentMatch({ linkId: 'b', updatedAt: '2026-08-02T00:00:00.000Z' }),
        documentMatch({ linkId: 'c', updatedAt: '2026-08-01T00:00:00.000Z' }),
      ],
      totalCount: 3,
    });
    const { ctx } = makeCtx();

    const first = await body(
      await GET(req({ q: 'manifesto', types: 'documents', perType: '2', offset: '0' }), ctx)
    );
    expect(group(first, 'documents').results.map((r) => r.id)).toEqual(['a', 'b']);
    expect(group(first, 'documents').total).toBe(3);
    expect(group(first, 'documents').hasMore).toBe(true);
    // Counts are computed before the slice, so the chip still shows the total.
    expect(first.countsByType).toEqual({ documents: 3 });

    const second = await body(
      await GET(req({ q: 'manifesto', types: 'documents', perType: '2', offset: '2' }), ctx)
    );
    expect(group(second, 'documents').results.map((r) => r.id)).toEqual(['c']);
    expect(group(second, 'documents').hasMore).toBe(false);
  });
});

describe('ranking within a type', () => {
  it('puts a name hit above a newer description hit', async () => {
    const { ctx } = makeCtx({
      characters: {
        findAll: jest.fn(async () => [
          { id: 'desc', name: 'Bea', description: 'keeps the lighthouse', updatedAt: RECENT },
          { id: 'name', name: 'Lighthouse Annie', updatedAt: OLD },
        ]),
      },
    });

    const data = await body(await GET(req({ q: 'lighthouse', types: 'characters' }), ctx));

    const chars = group(data, 'characters');
    expect(chars.results.map((r) => r.id)).toEqual(['name', 'desc']);
    expect(chars.results.map((r) => r.matchPriority)).toEqual([1, 2]);
  });

  it('puts an exact title above a newer title containing the phrase', async () => {
    const { ctx } = makeCtx({
      chats: {
        findAll: jest.fn(async () => [
          { id: 'contains', title: 'Back to the lighthouse', chatType: 'salon', participants: [], updatedAt: RECENT },
          { id: 'exact', title: 'Lighthouse', chatType: 'salon', participants: [], updatedAt: OLD },
        ]),
        searchMessagesGlobal: jest.fn(async () => [] as unknown[]),
      },
    });

    const data = await body(await GET(req({ q: 'lighthouse', types: 'chats' }), ctx));

    expect(group(data, 'chats').results.map((r) => [r.id, r.matchPriority])).toEqual([
      ['exact', 0],
      ['contains', 1],
    ]);
  });

  it('puts a message with the phrase above a newer one matched by token only', async () => {
    // FTS folds the accent, so `café` is a hit without the literal phrase.
    const { ctx } = makeCtx({
      chats: {
        findAll: jest.fn(async () => [
          { id: 'chat-1', title: 'A Chat', chatType: 'salon', participants: [] },
        ]),
        searchMessagesGlobal: jest.fn(async () => [
          { messageId: 'token', chatId: 'chat-1', role: 'USER', createdAt: RECENT, content: 'a café in Istanbul' },
          { messageId: 'phrase', chatId: 'chat-1', role: 'USER', createdAt: OLD, content: 'the cafe by the sea' },
        ]),
      },
    });

    const data = await body(await GET(req({ q: 'cafe', types: 'messages' }), ctx));

    expect(group(data, 'messages').results.map((r) => [r.id, r.matchPriority])).toEqual([
      ['msg-phrase', 2],
      ['msg-token', 3],
    ]);
  });
});

// ============================================================================
// Message snippets under FTS semantics
// ============================================================================

describe('message snippets', () => {
  function messageCtx(content: string) {
    return makeCtx({
      chats: {
        findAll: jest.fn(async () => [
          { id: 'chat-1', title: 'A Chat', participants: [], createdAt: '2026-01-01T00:00:00.000Z' },
        ]),
        searchMessagesGlobal: jest.fn(async () => [
          {
            messageId: 'msg-1',
            chatId: 'chat-1',
            role: 'USER',
            createdAt: '2026-01-01T00:00:00.000Z',
            content,
          },
        ]),
      },
    });
  }

  const snippetOf = async (content: string, q: string) => {
    const { ctx } = messageCtx(content);
    const data = await body(await GET(req({ q, types: 'messages' }), ctx));
    return group(data, 'messages').results[0].snippet;
  };

  it('centres on the literal phrase when it is present', async () => {
    const lead = 'x'.repeat(200);
    const snippet = await snippetOf(`${lead} the estate was quiet ${lead}`, 'the estate');
    expect(snippet).toContain('the estate was quiet');
    expect(snippet.startsWith('...')).toBe(true);
  });

  it('centres on a prefix hit, which FTS can return without the literal query', async () => {
    // "walk" matches "walking" in the index; a literal indexOf would miss.
    const lead = 'y'.repeat(200);
    const snippet = await snippetOf(`${lead} she was walking home ${lead}`, 'walk');
    expect(snippet).toContain('walking home');
  });

  it('centres on a diacritic-folded hit', async () => {
    const lead = 'z'.repeat(200);
    const snippet = await snippetOf(`${lead} a café in Istanbul ${lead}`, 'cafe');
    expect(snippet).toContain('café in Istanbul');
  });

  it('still falls back to the head of the message on a genuine miss', async () => {
    const snippet = await snippetOf('nothing of the sort appears here at all', 'zebra');
    expect(snippet.startsWith('nothing of the sort')).toBe(true);
  });
});

describe("Calliope's conversations", () => {
  it('are neither chat results nor searched for messages', async () => {
    documentSearch.mockResolvedValue({ results: [], hasMore: false } as never);
    const searchMessagesGlobal = jest.fn(async () => [] as unknown[]);
    const { ctx } = makeCtx({
      chats: {
        findAll: jest.fn(async () => [
          { id: 'salon-1', title: 'Lighthouse talk', chatType: 'salon', participants: [], createdAt: '2026-01-01T00:00:00.000Z' },
          { id: 'muse-1', title: 'Lighthouse palette', chatType: 'calliope', themeDraftId: 'rains', participants: [], createdAt: '2026-01-01T00:00:00.000Z' },
        ]),
        searchMessagesGlobal,
      },
    });

    const data = await body(await GET(req({ q: 'lighthouse', types: 'chats,messages' }), ctx));

    expect(data.groups.flatMap((g) => g.results.map((r) => r.id))).toEqual(['salon-1']);
    expect(searchMessagesGlobal).toHaveBeenCalledWith(['salon-1'], 'lighthouse', 100);
  });
});

// ============================================================================
// Tag results (issue #376)
// ============================================================================

describe('tag results', () => {
  const TAG = { id: 'tag-1', name: 'Lighthouse keepers', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

  it('links to the tags settings card and counts the characters and chats carrying the tag', async () => {
    const { ctx } = makeCtx({
      characters: {
        findAll: jest.fn(async () => [
          { id: 'c1', name: 'Ada', tags: ['tag-1'] },
          { id: 'c2', name: 'Bea', tags: ['tag-2'] },
          { id: 'c3', name: 'Cy', tags: ['tag-1', 'tag-1'] },
        ]),
      },
      chats: {
        findAll: jest.fn(async () => [
          { id: 'chat-1', title: 'A', chatType: 'salon', participants: [], tags: ['tag-1'] },
          { id: 'chat-2', title: 'B', chatType: 'salon', participants: [], tags: [] },
        ]),
        searchMessagesGlobal: jest.fn(async () => [] as unknown[]),
      },
      tags: { findAll: jest.fn(async () => [TAG]) },
    });

    const data = await body(await GET(req({ q: 'lighthouse', types: 'tags' }), ctx));

    const tags = group(data, 'tags');
    expect(tags.results).toHaveLength(1);
    expect(tags.results[0]).toMatchObject({
      type: 'tags',
      id: 'tag-1',
      url: '/settings?section=tags',
      usageCount: 3,
    });
  });

  it('reports zero for a tag nothing carries', async () => {
    const { ctx } = makeCtx({ tags: { findAll: jest.fn(async () => [TAG]) } });

    const data = await body(await GET(req({ q: 'lighthouse', types: 'tags' }), ctx));

    expect(group(data, 'tags').results[0]).toMatchObject({ usageCount: 0 });
  });
});

// ============================================================================
// Who is in the chat (#917)
// ============================================================================

describe('character names on chat and message results', () => {
  const CHARACTERS = [
    { id: 'char-odile', name: 'Odile Marchbanks' },
    { id: 'char-bertram', name: 'Bertram Quill' },
  ];

  /** A seat: its own id is never its character's id. */
  function seat(id: string, characterId: string, status = 'active') {
    return { id, type: 'CHARACTER', characterId, status };
  }

  async function namesFor(participants: unknown[], type: 'chats' | 'messages') {
    const { ctx } = makeCtx({
      characters: { findAll: jest.fn(async () => CHARACTERS) },
      chats: {
        findAll: jest.fn(async () => [
          { id: 'chat-1', title: 'The lighthouse', chatType: 'salon', participants },
        ]),
        searchMessagesGlobal: jest.fn(async () => [
          {
            chatId: 'chat-1',
            messageId: 'm-1',
            role: 'USER',
            content: 'Meet me at the lighthouse.',
            createdAt: '2026-08-01T00:00:00.000Z',
          },
        ]),
      },
    });
    const data = await body(await GET(req({ q: 'lighthouse', types: type }), ctx));
    const [result] = group(data, type).results;
    return (result as { characterNames?: string[] }).characterNames;
  }

  it.each(['chats', 'messages'] as const)('names the seated characters on %s results, in seat order', async (type) => {
    expect(
      await namesFor([seat('seat-1', 'char-bertram'), seat('seat-2', 'char-odile')], type)
    ).toEqual(['Bertram Quill', 'Odile Marchbanks']);
  });

  it('keeps absent and silent characters and leaves out removed ones', async () => {
    expect(
      await namesFor([seat('seat-1', 'char-odile', 'absent'), seat('seat-2', 'char-bertram', 'removed')], 'chats')
    ).toEqual(['Odile Marchbanks']);
    expect(await namesFor([seat('seat-1', 'char-odile', 'silent')], 'chats')).toEqual(['Odile Marchbanks']);
  });

  it('names a character once when they were removed and added again, or hold two seats', async () => {
    expect(
      await namesFor([seat('seat-1', 'char-odile', 'removed'), seat('seat-2', 'char-odile')], 'chats')
    ).toEqual(['Odile Marchbanks']);
    expect(
      await namesFor([seat('seat-1', 'char-odile'), seat('seat-2', 'char-odile')], 'chats')
    ).toEqual(['Odile Marchbanks']);
  });

  it('skips a seat whose character no longer exists', async () => {
    expect(
      await namesFor([seat('seat-1', 'char-gone'), seat('seat-2', 'char-odile')], 'chats')
    ).toEqual(['Odile Marchbanks']);
  });
});
