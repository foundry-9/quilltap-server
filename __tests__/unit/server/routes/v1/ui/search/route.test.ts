/**
 * Tests for the global search route (GET /api/v1/ui/search).
 *
 * Covers the `documents` branch end to end — result shape, the standalone
 * deep link it hands out, counts, and the skip-when-unrequested rule — plus
 * the response contract the search UI depends on: results grouped by type in
 * a fixed order, name and title hits ranked above body hits inside a type, a
 * per-type bound, single-type paging and the 2-character floor (#472).
 *
 * What the route reads (S13.P6) is tested over the real repositories on an
 * in-memory SQLite database, at the end of the file. The tests count
 * statements and look at what they select; they never assert a time.
 */

import path from 'path';
import type { Database as DatabaseType } from 'better-sqlite3';
import type { z } from 'zod';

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

let mockDb: DatabaseType;
const mockSchemas = new Map<string, z.ZodType>();

jest.mock('@/lib/database/manager', () => {
  const { generateDDL, classifySchemaColumns } = jest.requireActual('@/lib/database/schema-translator');
  const { SQLiteCollection } = jest.requireActual('@/lib/database/backends/sqlite/backend');
  return {
    ensureCollection: jest.fn(async (name: string, schema: z.ZodType) => {
      if (mockSchemas.has(name)) return;
      mockSchemas.set(name, schema);
      for (const sql of generateDDL(name, schema)) mockDb.exec(sql);
    }),
    rawQuery: jest.fn(async (sql: string, params: unknown[] = []) => mockDb.prepare(sql).all(...params)),
    getDatabaseAsync: jest.fn(async () => ({
      getCollection: (name: string) => {
        const { jsonColumns, arrayColumns, booleanColumns } = classifySchemaColumns(name, mockSchemas.get(name));
        return new SQLiteCollection(mockDb, name, jsonColumns, arrayColumns, booleanColumns, ['embedding'], []);
      },
    })),
  };
});

jest.mock('@/lib/database/backends/sqlite/client', () => ({
  ...jest.requireActual('@/lib/database/backends/sqlite/client'),
  getRawDatabase: () => mockDb,
}));

jest.mock('@/lib/mount-index/document-text-search', () => ({
  searchDocumentText: jest.fn(),
}));

import { GET as routeGET } from '@/server/routes/v1/ui/search/route';
import { searchDocumentText } from '@/lib/mount-index/document-text-search';
import { ensureCollection } from '@/lib/database/manager';
import { MemoriesRepository } from '@/lib/database/repositories/memories.repository';
import { ChatsRepository } from '@/lib/database/repositories/chats.repository';
import { CharactersRepository } from '@/lib/database/repositories/characters.repository';
import { CharacterRowSchema, ChatMetadataBaseSchema, MemorySchema } from '@/lib/schemas/types';
import { ensureChatMessageFtsSchema } from '@/lib/database/backends/sqlite/chat-message-fts';
import { registerTextCodecFunction } from '@/lib/database/backends/sqlite/text-codec-function';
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

/** What a mocked search finds; the real repositories are tested at the end of the file. */
interface Finds {
  characters?: Array<{ id: string; name: string; description?: string; updatedAt?: string }>;
  chats?: Array<Record<string, unknown>>;
  messages?: unknown[];
  /** Every matching memory, in the order `searchSummaries` pages them. */
  memories?: unknown[];
  tags?: unknown[];
}

function makeCtx({ characters = [], chats = [], messages = [], memories = [], tags = [] }: Finds = {}) {
  const names = new Map(characters.map((c) => [c.id, c.name]));
  const repos = {
    characters: {
      findAll: jest.fn(async () => characters),
      findNamesByIds: jest.fn(async (ids: string[]) =>
        new Map(ids.flatMap((id) => (names.has(id) ? [[id, names.get(id)!] as [string, string]] : [])))),
      countByTagIds: jest.fn(async () => new Map<string, number>()),
    },
    chats: {
      listForGlobalSearch: jest.fn(async () => chats),
      searchMessagesGlobal: jest.fn(async () => messages),
      countByTagIds: jest.fn(async () => new Map<string, number>()),
    },
    memories: {
      searchSummaries: jest.fn(async ({ limit, offset = 0 }: { limit: number; offset?: number }) =>
        memories.slice(offset, offset + limit)),
      countSummaryMatches: jest.fn(async () => memories.length),
    },
    tags: { findAll: jest.fn(async () => tags) },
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
      characters: [{ id: 'char-1', name: 'Ada' }],
      chats: [
        { id: 'chat-1', title: 'Lighthouse', chatType: 'salon', participants: [], updatedAt: OLD },
      ],
      memories,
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
      characters: [{ id: 'char-1', name: 'Lighthouse Keeper', updatedAt: OLD }],
      chats: [
        { id: 'chat-1', title: 'The lighthouse', chatType: 'salon', participants: [], updatedAt: OLD },
      ],
      messages: [
        { messageId: 'm1', chatId: 'chat-1', role: 'USER', createdAt: RECENT, content: 'to the lighthouse' },
      ],
      memories: [memory(1)],
      tags: [{ id: 'tag-1', name: 'lighthouse', updatedAt: RECENT }],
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
        characters: [{ id: 'char-1', name: 'Ada' }],
        memories,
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

describe('a type of which only the first matches are read (L314)', () => {
  /** What the real `searchDocumentText` answers when `found` documents match. */
  const documentsFound = (found: number) =>
    documentSearch.mockImplementation(async (_query, opts) => ({
      results: Array.from({ length: found }, (_, i) => documentMatch({ linkId: `link-${i}` })).slice(0, opts?.limit),
      totalCount: found,
    }));
  const lastPage = async () =>
    group(
      await body(await GET(req({ q: 'manifesto', types: 'documents', perType: '50', offset: '50' }), makeCtx().ctx)),
      'documents',
    );

  it('says that a cut list of documents is not the whole, on its last page too', async () => {
    documentsFound(150);
    expect(await lastPage()).toMatchObject({ total: 100, hasMore: false, capped: true });
  });

  it('gives a plain total when exactly as many documents match as are read', async () => {
    documentsFound(100);
    const documents = await lastPage();
    expect(documents).toMatchObject({ total: 100, hasMore: false });
    expect(documents.capped).toBeUndefined();
  });
});

describe('ranking within a type', () => {
  it('puts a name hit above a newer description hit', async () => {
    const { ctx } = makeCtx({
      characters: [
        { id: 'desc', name: 'Bea', description: 'keeps the lighthouse', updatedAt: RECENT },
        { id: 'name', name: 'Lighthouse Annie', updatedAt: OLD },
      ],
    });

    const data = await body(await GET(req({ q: 'lighthouse', types: 'characters' }), ctx));

    const chars = group(data, 'characters');
    expect(chars.results.map((r) => r.id)).toEqual(['name', 'desc']);
    expect(chars.results.map((r) => r.matchPriority)).toEqual([1, 2]);
  });

  it('puts an exact title above a newer title containing the phrase', async () => {
    const { ctx } = makeCtx({
      chats: [
        { id: 'contains', title: 'Back to the lighthouse', chatType: 'salon', participants: [], updatedAt: RECENT },
        { id: 'exact', title: 'Lighthouse', chatType: 'salon', participants: [], updatedAt: OLD },
      ],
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
      chats: [
        { id: 'chat-1', title: 'A Chat', chatType: 'salon', participants: [] },
      ],
      messages: [
        { messageId: 'token', chatId: 'chat-1', role: 'USER', createdAt: RECENT, content: 'a café in Istanbul' },
        { messageId: 'phrase', chatId: 'chat-1', role: 'USER', createdAt: OLD, content: 'the cafe by the sea' },
      ],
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
      chats: [
        { id: 'chat-1', title: 'A Chat', participants: [], createdAt: '2026-01-01T00:00:00.000Z' },
      ],
      messages: [
        {
          messageId: 'msg-1',
          chatId: 'chat-1',
          role: 'USER',
          createdAt: '2026-01-01T00:00:00.000Z',
          content,
        },
      ],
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

// ============================================================================
// Tag results (issue #376)
// ============================================================================

describe('tag results', () => {
  const TAG = { id: 'tag-1', name: 'Lighthouse keepers', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' };

  it('links to the tags settings card and adds the characters and chats carrying the tag', async () => {
    const { ctx, repos } = makeCtx({ tags: [TAG] });
    repos.characters.countByTagIds.mockResolvedValue(new Map([['tag-1', 2]]));
    repos.chats.countByTagIds.mockResolvedValue(new Map([['tag-1', 1]]));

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
    const { ctx } = makeCtx({ tags: [TAG] });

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
      characters: CHARACTERS,
      chats: [
        { id: 'chat-1', title: 'The lighthouse', chatType: 'salon', participants },
      ],
      messages: [
        {
          chatId: 'chat-1',
          messageId: 'm-1',
          role: 'USER',
          content: 'Meet me at the lighthouse.',
          createdAt: '2026-08-01T00:00:00.000Z',
        },
      ],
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

// ============================================================================
// What a search reads (S13.P6), over the real repositories
// ============================================================================

describe('what a search reads', () => {
  // The jest moduleNameMapper mocks bare `better-sqlite3`; the real binding by absolute path.
  const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
  const uuid = (kind: number, n: number) =>
    `0000000${kind}-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const characterId = (n: number) => uuid(1, n);
  const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

  /** Every statement prepared since the last `watch()`. */
  let statements: string[] = [];
  const on = (table: string) => statements.filter((sql) => new RegExp(`"?\\b${table}\\b"?`).test(sql));

  function watch() {
    statements = [];
    const prepare = mockDb.prepare.bind(mockDb);
    jest.spyOn(mockDb, 'prepare').mockImplementation(((sql: string) => {
      statements.push(sql);
      return prepare(sql);
    }) as never);
  }

  function insert(table: string, row: Record<string, unknown>) {
    const names = Object.keys(row);
    mockDb
      .prepare(`INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`)
      .run(...Object.values(row));
  }

  const addCharacter = (n: number, tags: string[] = []) =>
    insert('characters', {
      id: characterId(n), name: `Keeper ${n}`, tags: JSON.stringify(tags), createdAt: at(0), updatedAt: at(0),
    });

  const addMemory = (n: number, row: { holder?: number; summary: string; content?: string; minute?: number }) =>
    insert('memories', {
      id: uuid(2, n),
      characterId: characterId(row.holder ?? 1),
      summary: row.summary,
      content: row.content ?? row.summary,
      importance: 0.5,
      source: 'AUTO',
      embedding: Buffer.from(new Float32Array(8).buffer),
      createdAt: at(row.minute ?? n),
      updatedAt: at(row.minute ?? n),
    });

  const addChat = (n: number, row: Record<string, unknown> = {}) =>
    insert('chats', {
      id: uuid(3, n), title: `Chat ${n}`, chatType: 'salon', participants: '[]', tags: '[]', messageCount: n,
      createdAt: at(n), updatedAt: at(n), ...row,
    });

  const seat = (n: number, holder: number) => ({
    id: uuid(4, n), type: 'CHARACTER', characterId: characterId(holder), createdAt: at(0), updatedAt: at(0),
  });

  function realCtx(tags: unknown[] = []) {
    const characters = new CharactersRepository();
    // Hydration reads each character's vault, which this database does not hold.
    const findAll = jest.spyOn(characters, 'findAll').mockImplementation(async () =>
      (await characters.findAllRaw()) as never);
    const repos = {
      characters,
      chats: new ChatsRepository(),
      memories: new MemoriesRepository(),
      tags: { findAll: jest.fn(async () => tags) },
    };
    return { ctx: { user: { id: 'user-1' }, repos }, findAll, repos };
  }

  beforeEach(async () => {
    mockDb = new Database(':memory:');
    mockSchemas.clear();
    await ensureCollection('characters', CharacterRowSchema);
    await ensureCollection('chats', ChatMetadataBaseSchema);
    await ensureCollection('memories', MemorySchema);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    mockDb.close();
  });

  describe('memories', () => {
    /** 300 matches over 6 characters; every third holds the word in its content only. */
    function seedMany() {
      for (let c = 1; c <= 6; c++) addCharacter(c);
      const rows = Array.from({ length: 300 }, (_, i) => ({ n: i + 1, inSummary: (i + 1) % 3 !== 0 }));
      for (const { n, inSummary } of rows) {
        addMemory(n, {
          holder: (n % 6) + 1,
          summary: inSummary ? `The Lighthouse, night ${n}` : `A quiet night ${n}`,
          content: `Up at the lighthouse on night ${n}`,
        });
      }
      addMemory(999, { summary: 'Nothing to do with it' });
      // Summary hits first, then content-only hits, each newest first.
      return [...rows]
        .sort((a, b) => Number(b.inSummary) - Number(a.inSummary) || b.n - a.n)
        .map(({ n }) => uuid(2, n));
    }

    it('answers one page in at most two statements, none of which reads a vector', async () => {
      const expected = seedMany();
      const { ctx } = realCtx();
      watch();

      const data = await body(await GET(req({ q: 'lighthouse', perType: '5' }), ctx));

      const memories = group(data, 'memories');
      expect(memories.results.map((r) => r.id)).toEqual(expected.slice(0, 5));
      expect(memories.total).toBe(300);
      expect(memories.hasMore).toBe(true);
      expect(data.countsByType.memories).toBe(300);
      expect(data.totalCount).toBe(300);
      expect(on('memories').length).toBeLessThanOrEqual(2);
      expect(on('memories').filter((sql) => /embedding|SELECT\s+\*/i.test(sql))).toEqual([]);
    });

    it('pages with offset, across the line between summary hits and content hits', async () => {
      const expected = seedMany();
      const { ctx } = realCtx();
      const page = async (offset: number) =>
        group(
          await body(await GET(req({ q: 'lighthouse', types: 'memories', perType: '20', offset: String(offset) }), ctx)),
          'memories',
        );

      expect((await page(5)).results.map((r) => r.id)).toEqual(expected.slice(5, 25));
      const across = await page(190);
      expect(across.results.map((r) => r.id)).toEqual(expected.slice(190, 210));
      expect(across.results.map((r) => r.matchPriority)).toEqual([...Array(10).fill(2), ...Array(10).fill(3)]);
      const last = await page(290);
      expect(last.results.map((r) => r.id)).toEqual(expected.slice(290));
      expect(last.hasMore).toBe(false);
      const past = await page(400);
      expect(past.results).toEqual([]);
      expect(past.total).toBe(300);
      expect(past.hasMore).toBe(false);
    });

    it('labels a memory by the test that gave it its place (L371)', async () => {
      addCharacter(1);
      // SQLite folds A to Z only, so this summary holds the query for JavaScript and not for the order.
      addMemory(1, { summary: 'CAFÉ by the harbor', content: 'We met at the café' });
      addMemory(2, { summary: 'A meeting place', content: 'We met at the café' });
      addMemory(3, { summary: 'The café burned down' });
      const { ctx } = realCtx();

      const { results } = group(await body(await GET(req({ q: 'café', types: 'memories' }), ctx)), 'memories');

      expect(results.map((r) => [r.id, r.matchPriority])).toEqual([[uuid(2, 3), 2], [uuid(2, 2), 3], [uuid(2, 1), 3]]);
    });

    it('shows and counts a memory whose row does not validate, so that the pages add up', async () => {
      addCharacter(1);
      addMemory(1, { summary: 'The lighthouse' });
      addMemory(2, { summary: 'The lighthouse, overrated' });
      mockDb.prepare('UPDATE memories SET importance = 42 WHERE id = ?').run(uuid(2, 2));
      const { ctx } = realCtx();

      const memories = group(await body(await GET(req({ q: 'lighthouse', types: 'memories' }), ctx)), 'memories');

      expect(memories.results.map((r) => r.id)).toEqual([uuid(2, 2), uuid(2, 1)]);
      expect(memories).toMatchObject({ total: 2, hasMore: false });
    });

    it('matches % and _ as themselves', async () => {
      addCharacter(1);
      addMemory(1, { summary: 'She was 100% sure' });
      addMemory(2, { summary: 'She counted 1000 steps' });
      addMemory(3, { summary: 'The file is named a_b' });
      addMemory(4, { summary: 'The file is named axb' });
      const { ctx } = realCtx();
      const ids = async (q: string) =>
        group(await body(await GET(req({ q, types: 'memories' }), ctx)), 'memories').results.map((r) => r.id);

      expect(await ids('100%')).toEqual([uuid(2, 1)]);
      expect(await ids('a_b')).toEqual([uuid(2, 3)]);
    });

    it('leaves a memory whose character is gone out of the page and the total', async () => {
      addCharacter(1);
      addMemory(1, { summary: 'The lighthouse' });
      addMemory(2, { holder: 9, summary: 'The lighthouse, by someone deleted' });
      const { ctx } = realCtx();

      const memories = group(await body(await GET(req({ q: 'lighthouse', types: 'memories' }), ctx)), 'memories');

      expect(memories.results.map((r) => r.id)).toEqual([uuid(2, 1)]);
      expect(memories.total).toBe(1);
    });

    it('names the holder without opening a vault', async () => {
      addCharacter(1);
      addMemory(1, { summary: 'The lighthouse' });
      const { ctx, findAll } = realCtx();

      const [result] = group(await body(await GET(req({ q: 'lighthouse', types: 'memories' }), ctx)), 'memories').results;

      expect(result).toMatchObject({
        name: 'The lighthouse',
        characterId: characterId(1),
        characterName: 'Keeper 1',
        importance: 0.5,
        source: 'AUTO',
        createdAt: at(1),
        updatedAt: at(1),
        url: `/aurora/${characterId(1)}?tab=memories`,
      });
      expect(findAll).not.toHaveBeenCalled();
    });

    it('names a holder whose row is damaged in a field that a name does not need', async () => {
      addCharacter(1);
      addMemory(1, { summary: 'The lighthouse' });
      mockDb.prepare(`UPDATE characters SET createdAt = 'long ago' WHERE id = ?`).run(characterId(1));
      const { ctx } = realCtx();

      const [result] = group(await body(await GET(req({ q: 'lighthouse', types: 'memories' }), ctx)), 'memories').results;

      expect(result).toMatchObject({ characterName: 'Keeper 1' });
    });

    it('shows the defaults for an importance and a source that were never stored, and zero as zero', async () => {
      addCharacter(1);
      addMemory(1, { summary: 'The lighthouse, unrated' });
      addMemory(2, { summary: 'The lighthouse, unimportant' });
      mockDb.prepare('UPDATE memories SET importance = NULL, source = NULL WHERE id = ?').run(uuid(2, 1));
      mockDb.prepare('UPDATE memories SET importance = 0 WHERE id = ?').run(uuid(2, 2));
      const { ctx } = realCtx();

      const { results } = group(await body(await GET(req({ q: 'lighthouse', types: 'memories' }), ctx)), 'memories');

      expect(results).toEqual([
        expect.objectContaining({ id: uuid(2, 2), importance: 0, source: 'AUTO' }),
        expect.objectContaining({ id: uuid(2, 1), importance: 0.5, source: 'MANUAL' }),
      ]);
    });

    it('finds nothing for a query too long to be a search', async () => {
      addCharacter(1);
      addMemory(1, { summary: 'x'.repeat(1200) });
      const { ctx } = realCtx();

      const data = await body(await GET(req({ q: 'x'.repeat(1001), types: 'memories' }), ctx));

      expect(data.groups).toEqual([]);
    });

    it('fails when the memories cannot be read, and does not answer "none"', async () => {
      addCharacter(1);
      mockDb.exec('DROP TABLE memories');
      const { ctx } = realCtx();

      const res = await GET(req({ q: 'lighthouse', types: 'memories' }), ctx);

      expect(res.status).toBe(500);
    });
  });

  describe('messages (L314)', () => {
    /** `count` messages holding the word, message n said at minute n, with the index the search uses. */
    function seedMessages(count: number) {
      registerTextCodecFunction(mockDb);
      mockDb.exec(`
        CREATE TABLE "chat_messages" (
          "id" TEXT PRIMARY KEY, "chatId" TEXT NOT NULL, "type" TEXT DEFAULT 'message', "role" TEXT,
          "participantId" TEXT, "content" TEXT, "systemSender" TEXT, "customAnnouncer" TEXT, "createdAt" TEXT NOT NULL
        )`);
      ensureChatMessageFtsSchema(mockDb);
      addChat(1);
      for (let n = 1; n <= count; n++) {
        insert('chat_messages', {
          id: uuid(6, n), chatId: uuid(3, 1), role: 'USER', content: `The lighthouse, line ${n}`, createdAt: at(n),
        });
      }
    }
    const lastPage = async () =>
      body(await GET(req({ q: 'lighthouse', types: 'messages', perType: '50', offset: '50' }), realCtx().ctx));

    it('says that a cut list of messages is not the whole, on its last page too', async () => {
      seedMessages(150);
      const messages = group(await lastPage(), 'messages');
      expect(messages).toMatchObject({ total: 100, hasMore: false, capped: true });
      // The newest hundred are the ones read: the last of them is line 51.
      expect(messages.results.at(-1)).toMatchObject({ messageId: uuid(6, 51) });
    });

    it('gives a plain total when exactly as many messages match as are read', async () => {
      seedMessages(100);
      const messages = group(await lastPage(), 'messages');
      expect(messages).toMatchObject({ total: 100, hasMore: false });
      expect(messages.capped).toBeUndefined();
    });
  });

  describe('chats and tags', () => {
    it('reads no whole chat row, and names the seated characters', async () => {
      addCharacter(1);
      addCharacter(2);
      addChat(1, { title: 'The lighthouse', participants: JSON.stringify([seat(1, 2), seat(2, 1)]) });
      addChat(2, { title: 'The harbour' });
      const { ctx, findAll } = realCtx();
      watch();

      const chats = group(await body(await GET(req({ q: 'lighthouse', types: 'chats' }), ctx)), 'chats');

      expect(chats.results).toHaveLength(1);
      expect(chats.results[0]).toMatchObject({
        id: uuid(3, 1), name: 'The lighthouse', messageCount: 1, characterNames: ['Keeper 2', 'Keeper 1'],
        createdAt: at(1), updatedAt: at(1),
      });
      expect(on('chats').length).toBeGreaterThan(0);
      expect(on('chats').filter((sql) => /SELECT\s+\*|compiledIdentityStacks|sceneState|"state"/i.test(sql))).toEqual([]);
      expect(findAll).not.toHaveBeenCalled();
    });

    it("leaves Calliope's conversations out, and keeps a chat with no type", async () => {
      addChat(1, { title: 'Lighthouse talk' });
      addChat(2, { title: 'Lighthouse palette', chatType: 'calliope' });
      addChat(3, { title: 'Lighthouse of old', chatType: null });
      const { ctx, repos } = realCtx();
      const searched = jest.spyOn(repos.chats, 'searchMessagesGlobal').mockResolvedValue([]);

      const data = await body(await GET(req({ q: 'lighthouse', types: 'chats,messages' }), ctx));

      expect(group(data, 'chats').results.map((r) => r.id)).toEqual([uuid(3, 3), uuid(3, 1)]);
      expect([...searched.mock.calls[0][0]].sort()).toEqual([uuid(3, 1), uuid(3, 3)]);
    });

    it('finds a chat whose message count was never stored, by title and by message', async () => {
      addChat(1, { title: 'The lighthouse', messageCount: null });
      const { ctx, repos } = realCtx();
      const searched = jest.spyOn(repos.chats, 'searchMessagesGlobal').mockResolvedValue([]);

      const data = await body(await GET(req({ q: 'lighthouse', types: 'chats,messages' }), ctx));

      expect(searched.mock.calls[0][0]).toEqual([uuid(3, 1)]);
      expect(group(data, 'chats').results).toEqual([
        expect.objectContaining({ id: uuid(3, 1), name: 'The lighthouse', messageCount: 0 }),
      ]);
    });

    it('leaves out a chat whose row does not validate, and answers the rest', async () => {
      addChat(1, { title: 'The lighthouse' });
      addChat(2, { title: 'The lighthouse, damaged', participants: '[{}]' });
      const { ctx } = realCtx();

      const chats = group(await body(await GET(req({ q: 'lighthouse', types: 'chats' }), ctx)), 'chats');

      expect(chats.results.map((r) => r.id)).toEqual([uuid(3, 1)]);
      expect(chats.total).toBe(1);
    });

    it('counts what carries a tag without loading a chat or a vault', async () => {
      const [kept, unused] = [uuid(5, 1), uuid(5, 2)];
      addCharacter(1, [kept]);
      addCharacter(2, [kept, kept]);
      addCharacter(3);
      addChat(1, { tags: JSON.stringify([kept]) });
      addChat(2, { tags: JSON.stringify([kept]), chatType: 'calliope' });
      addChat(3, { tags: 'not json' });
      addChat(4, { tags: JSON.stringify([kept]), chatType: null });
      const { ctx, findAll } = realCtx([
        { id: kept, name: 'Lighthouse', updatedAt: at(2) },
        { id: unused, name: 'Lighthouse, unused', updatedAt: at(1) },
      ]);
      watch();

      const tags = group(await body(await GET(req({ q: 'lighthouse', types: 'tags' }), ctx)), 'tags');

      expect(tags.results.map((r) => [r.id, (r as { usageCount: number }).usageCount])).toEqual([[kept, 4], [unused, 0]]);
      expect(on('chats').filter((sql) => /SELECT\s+\*/i.test(sql))).toEqual([]);
      expect(findAll).not.toHaveBeenCalled();
    });
  });
});
