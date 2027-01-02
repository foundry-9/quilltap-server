/**
 * Database Abstraction Layer - Memories Repository
 *
 * Backend-agnostic repository for Memory entities.
 * Works with SQLite through the database abstraction layer.
 *
 * Handles CRUD operations and advanced queries for Memory entities.
 * Each memory is stored as a document in the 'memories' collection/table.
 */

import { Memory, MemorySchema, MemoryTier } from '@/lib/schemas/types';
import { AbstractBaseRepository, CreateOptions } from './base.repository';
import type { EveryRow } from './every-row';
import { logger } from '@/lib/logger';
import { TypedQueryFilter, SortSpec } from '../interfaces';
import { rawQuery } from '../manager';
import { unitOfWork } from '../unit-of-work';
import { requireMainDb } from './main-db';
import { calculateReinforcedImportance } from '@/lib/memory/scoring/reinforced-importance';
import { appendCappedFootnotes } from '@/lib/memory/reinforcement-footnotes';
import { blobToFloat32 } from '@/lib/embedding/float32-conversion';
import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash';
import { sqlInList } from '../backends/sqlite/in-list';
import { escapeLikeLiteral } from './like-escape';
import { readStoredIdList } from './stored-id-list';
import { parseMerged } from './stored-row';
import { lightColumns } from '../heavy-columns';
import { whereSql, type SqlFragment, type Where } from '../table';
import { memories } from '../tables/memory';

/**
 * Input to {@link MemoriesRepository.create}. The tier fields are optional
 * here — a new row is hot with no consolidation history unless the caller
 * (the consolidation job, an import) says otherwise.
 */
export type MemoryCreateInput = Omit<Memory, 'id' | 'createdAt' | 'updatedAt' | 'tier' | 'consolidatedFrom' | 'keystone'> &
  Partial<Pick<Memory, 'tier' | 'consolidatedFrom' | 'keystone'>>;

/** One row of {@link MemoriesRepository.searchSummaries}: what a search result shows of a memory. */
export type MemorySummaryHit = Pick<
  Memory,
  'id' | 'characterId' | 'summary' | 'importance' | 'source' | 'createdAt' | 'updatedAt'
> & {
  /** Whether the summary holds the query, by the test that the page is ordered by. */
  summaryMatches: boolean;
};

/** What a row that never stored these columns reads as: the schema's defaults, as through the collection. */
const UNSTORED_IMPORTANCE = MemorySchema.shape.importance.parse(undefined);
const UNSTORED_SOURCE = MemorySchema.shape.source.parse(undefined);

/** One dangling link: row `id` (held by `characterId`) names `target`, which no longer exists. */
export interface DanglingMemoryLink {
  id: string;
  characterId: string;
  target: string;
}

/** {@link MemoriesRepository.findDanglingLinks}: dangling links by column. */
export interface DanglingMemoryLinks {
  related: DanglingMemoryLink[];
  /** `memberCount` is the digest's whole `consolidatedFrom` length, dangling members included. */
  consolidatedFrom: Array<DanglingMemoryLink & { memberCount: number }>;
  /** A member whose digest is gone; `tier` is the member's own. */
  supersededBy: Array<DanglingMemoryLink & { tier: MemoryTier }>;
}

/** A digest that names a member, as {@link MemoriesRepository.findDigestsContainingMembers} finds it. */
export interface DigestMembersRow {
  id: string;
  characterId: string;
  /** Null when the stored list does not parse: its members are not known. */
  consolidatedFrom: string[] | null;
}

/**
 * One memory of a chat as stored, not validated
 * ({@link MemoriesRepository.findStoredRowsByChatId}). A damaged row may hold
 * any value in a column.
 */
export interface StoredChatMemory extends Pick<
  Memory,
  'id' | 'characterId' | 'kind' | 'source' | 'sceneCloseId' | 'sourceMessageId'
> {
  /** Null when the stored list does not parse. */
  keywords: string[] | null;
  /** Null when the stored list does not parse. */
  relatedMemoryIds: string[] | null;
}

/**
 * One memory as stored, not validated, with what says whether it goes with the
 * line it is stamped with ({@link MemoriesRepository.findBySourceMessageIds}).
 * A damaged row may hold any value in a column.
 */
export interface StoredLineMemory extends Pick<StoredChatMemory, 'id' | 'characterId' | 'kind' | 'source' | 'sceneCloseId' | 'sourceMessageId' | 'keywords'> {
  tier: string | null;
  keystone: boolean;
}

/** A row a maintenance plan picked, and how often its memory had been counted when the plan read it. */
export interface PlannedTierRow {
  id: string;
  reinforcementCount: number;
}

/** What the tier rules ask of a row, as stored and not validated. */
export interface StoredTierRow {
  id: string;
  tier: string | null;
  source: string | null;
  supersededById: string | null;
  supersededAt: string | null;
  updatedAt: string;
  reinforcementCount: number | null;
}

/** Which of a character's memories a search by words may match. */
export interface MemoryContentScope {
  hotOnly: boolean;
  /** Ids that count as absent: they are not counted, listed or read. */
  excludeIds?: ReadonlySet<string>;
  aboutCharacterId?: string;
  source?: Memory['source'];
  /** The least reinforced importance, the value every importance filter reads. */
  minImportance?: number;
}

/** A memory read without its vector. The vector is not missing from the row, only from this copy. */
export type MemoryWithoutVector = Omit<Memory, 'embedding'>;

/** The columns of a memory that an import compares to tell whether a character already holds it. */
export type MemoryTextRow = Pick<Memory, 'id' | 'content' | 'summary' | 'sourceMessageId' | 'occurredAt'>;

/** Every column of a memory but its vector. */
const COLUMNS_WITHOUT_VECTOR = lightColumns(memories);

/**
 * SQL predicate for "this row is in the hot tier". A NULL tier (a row written
 * before `add-memory-tiers-v1`, or by a path that bypassed `create`) reads as
 * hot, never cold.
 */
const HOT_TIER_SQL = `COALESCE(tier, 'hot') = 'hot'`;

/**
 * Best first: reinforced importance (the value every importance filter
 * reads), then the most recently observed (`lastReinforcedAt`, falling back
 * to `createdAt`), then `id`, so ties resolve the same way every time rather
 * than in whatever order SQLite returns them. Raw `importance` alone left
 * most of a large corpus tied near 0.9.
 */
const BEST_FIRST_ORDER_SQL = `reinforcedImportance DESC,
                     COALESCE(lastReinforcedAt, createdAt) DESC,
                     id ASC`;

/** The fields of a row that a wake before 5.1 stripped, and the text that says whether it was edited since. */
type StrippableFields = Pick<Memory, 'content' | 'summary' | 'source' | 'createdAt' | 'updatedAt'> &
  Record<'chatId' | 'projectId' | 'aboutCharacterId', string | null>;

/** Whether `date` is later than `than`; false when either is no date. */
const isLater = (date: string, than: string | undefined): than is string => Date.parse(date) > Date.parse(than ?? '');

/** A JSON id-list column one row's delta write may change. */
type IdListColumn = 'relatedMemoryIds' | 'consolidatedFrom';

/** A JSON id-list column as stored, read leniently (malformed reads as empty). */
function parseJsonIdList(raw: string | null | undefined): string[] {
  return readStoredIdList(raw) ?? [];
}

/**
 * A stored embedding as `rawQuery` returns it — a BLOB (raw Float32 or the
 * quantized format) or, on a row older than `normalize-vector-storage-v1`, JSON
 * text — decoded to a Float32Array. Null when it is neither.
 */
function decodeStoredEmbedding(value: unknown): Float32Array | null {
  if (value instanceof Float32Array) return value;
  if (Buffer.isBuffer(value)) return blobToFloat32(value);
  if (value instanceof Uint8Array) return blobToFloat32(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  if (Array.isArray(value)) return Float32Array.from(value as number[]);
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? Float32Array.from(parsed as number[]) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/** Maximum allowed search query length to prevent ReDoS and excessive memory usage */
const MAX_SEARCH_QUERY_LENGTH = 1000;

/** Warn when one link scrub rewrites more rows than a cascade normally would. */
const LARGE_LINK_SCRUB = 200;

/**
 * The memories a search over every holder matches: the words in the summary or
 * the content, as a literal substring in which LIKE folds ASCII case (`%` and
 * `_` match themselves, #192), of a character that still exists. The page and
 * the total both use it, so they cannot disagree. Null when the query is too
 * long to search for.
 */
function summarySearch(query: string): Where<Memory> | null {
  if (query.length > MAX_SEARCH_QUERY_LENGTH) {
    logger.warn('Search query exceeds maximum length', {
      queryLength: query.length,
      maxLength: MAX_SEARCH_QUERY_LENGTH,
    });
    return null;
  }
  return {
    $or: [{ summary: { $contains: query } }, { content: { $contains: query } }],
    $sql: whereSql('EXISTS (SELECT 1 FROM "characters" AS c WHERE c."id" = "memories"."characterId")'),
  };
}

/** Whether a memory's summary holds the query: the rank of a search over every holder. */
const summaryHolds = (query: string): SqlFragment =>
  whereSql(`"memories"."summary" LIKE ? ESCAPE '\\'`, [`%${escapeLikeLiteral(query)}%`]);

/**
 * The memories of one character whose content or summary holds the phrase, as
 * a literal substring in which LIKE folds ASCII case (#192). The count, the ids
 * and the rows of a phrase all use it, so they cannot disagree.
 */
function contentMatch(characterId: string, phrase: string, scope: MemoryContentScope): Where<Memory> {
  const conditions: SqlFragment[] = [];
  if (scope.hotOnly) conditions.push(whereSql(HOT_TIER_SQL));
  if (scope.minImportance !== undefined) {
    // A NULL stays in: `hydrate` weighs that row by the schema's default.
    conditions.push(whereSql('reinforcedImportance IS NULL OR reinforcedImportance >= ?', [scope.minImportance]));
  }
  return {
    characterId,
    $or: [{ content: { $contains: phrase } }, { summary: { $contains: phrase } }],
    ...(scope.aboutCharacterId ? { aboutCharacterId: scope.aboutCharacterId } : {}),
    ...(scope.source ? { source: scope.source } : {}),
    ...(scope.excludeIds && scope.excludeIds.size > 0 ? { id: { $nin: [...scope.excludeIds] } } : {}),
    ...(conditions.length > 0 ? { $sql: conditions } : {}),
  };
}

/** Whether a phrase is too long to search for; says so in the log. */
function isTooLongToSearch(characterId: string, phrase: string): boolean {
  if (phrase.length <= MAX_SEARCH_QUERY_LENGTH) return false;
  logger.warn('Search query exceeds maximum length', {
    characterId,
    queryLength: phrase.length,
    maxLength: MAX_SEARCH_QUERY_LENGTH,
  });
  return true;
}

/**
 * Memories Repository
 * Implements CRUD operations for memories with character-scoping and advanced search capabilities.
 */
export class MemoriesRepository extends AbstractBaseRepository<Memory> {
  constructor() {
    super(memories);
  }

  /**
   * Find a specific memory by ID for a character
   * @param characterId The character ID
   * @param memoryId The memory ID
   * @returns Promise<Memory | null> The memory if found and belongs to character, null otherwise
   */
  async findByIdForCharacter(characterId: string, memoryId: string): Promise<Memory | null> {
    return this.safeQuery(
      async () => {
        const memory = await this.findOneByFilter({
          id: memoryId,
          characterId,
        });

        return memory;
      },
      'Error finding memory by ID for character',
      { characterId, memoryId },
      null
    );
  }

  /**
   * Find all memories for a specific character
   * @param characterId The character ID
   * @returns Promise<Memory[]> Array of memories for the character
   */
  async findByCharacterId(characterId: string): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter({ characterId });
        return memories;
      },
      'Error finding memories by character ID',
      { characterId },
      []
    );
  }

  /**
   * Stream a character's memories in fixed-size batches. Housekeeping uses
   * this so that a character with tens of thousands of memories can yield to
   * the event loop between pages instead of doing one ~19k-row Zod-validated
   * read in a single synchronous chunk.
   *
   * The rules of the walk are `readInBatches`'s: a damaged row is left out with
   * a warning and does not end it, a failed read throws and never looks like the
   * end of the corpus, and a row inserted or retired mid-walk moves no page.
   */
  async *findByCharacterIdInBatches(
    characterId: string,
    batchSize: number,
  ): AsyncGenerator<Memory[], void, unknown> {
    yield* this.readInBatches([...COLUMNS_WITHOUT_VECTOR, 'embedding'], { characterId }, { batchSize });
  }

  /**
   * Stream the columns of one character's memories that the text comparison
   * needs (`id`, `content`, `summary`, `sourceMessageId`, `occurredAt`), in
   * batches and in the order of their ids, without reading the vectors.
   *
   * A failed read throws and never looks like the end of the corpus. A row in
   * which one of the five columns is damaged is left out with a warning in the
   * log.
   */
  async *findTextInBatches(characterId: string): AsyncGenerator<MemoryTextRow[], void, unknown> {
    yield* this.readInBatches(['id', 'content', 'summary', 'sourceMessageId', 'occurredAt'], { characterId });
  }

  /**
   * Find memories by a list of IDs. Missing IDs are silently dropped.
   * @param ids Array of memory IDs
   * @returns Promise<Memory[]> Array of memories matching any of the given IDs
   */
  async findByIds(ids: string[]): Promise<Memory[]> {
    if (ids.length === 0) {
      return [];
    }
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter({
          id: { $in: ids },
        } as TypedQueryFilter<Memory>);
        return memories;
      },
      'Error finding memories by IDs',
      { count: ids.length },
      []
    );
  }

  /**
   * Find memories for a character with pagination support.
   * Returns a page of memories and the total count matching the filter.
   * With no `limit` the page is every matching row from `offset` on, under
   * the same filter and sort.
   *
   * @param characterId The character ID
   * @param options Pagination, sorting, and filtering options
   * @returns Promise with memories array and totalCount
   */
  async findByCharacterIdPaginated(
    characterId: string,
    options: {
      /** Page size; omitted returns every matching row from `offset` on. */
      limit?: number
      offset: number
      sortBy?: string
      sortOrder?: 'asc' | 'desc'
      search?: string
      source?: 'AUTO' | 'MANUAL' | 'CONSOLIDATED'
      minImportance?: number
      /** Restrict to one tier; omitted lists both. */
      tier?: MemoryTier
      /** Keystones only. */
      keystone?: boolean
    }
  ): Promise<{ memories: Memory[]; totalCount: number }> {
    return this.safeQuery(
      async () => {
        const { limit, offset, sortBy = 'createdAt', sortOrder = 'desc', search, source, minImportance, tier, keystone } = options;

        // Build filter
        const filter: TypedQueryFilter<Memory> = { characterId };
        if (source) {
          filter.source = source;
        }
        if (minImportance !== undefined) {
          filter.reinforcedImportance = { $gte: minImportance };
        }
        if (tier) {
          filter.tier = tier;
        }
        if (keystone) {
          filter.keystone = true;
        }

        // `id` breaks ties, so a page boundary falls in the same place on every request.
        const sort: SortSpec = { [sortBy]: sortOrder === 'desc' ? -1 : 1 };
        if (sortBy !== 'id') sort.id = 1;

        if (!search) {
          // No search term: SQL counts and pages, so a page reads only its own rows.
          const totalCount = await this.count(filter);
          let memories: Memory[];
          if (limit === undefined) {
            const all = await this.findByFilter(filter, { sort });
            memories = offset > 0 ? all.slice(offset) : all;
          } else {
            memories = limit > 0 ? await this.findByFilter(filter, { sort, limit, skip: offset }) : [];
          }
          logger.debug('Paged memories in SQL', { characterId, limit, offset, totalCount, returned: memories.length });
          return { memories, totalCount };
        }

        // A search term is matched in JS (Unicode case folding, keywords
        // included), so every row passing the column filters is read.
        const searchLower = search.toLowerCase();
        const allMatching = (await this.findByFilter(filter, { sort })).filter((memory) =>
          memory.content.toLowerCase().includes(searchLower) ||
          memory.summary.toLowerCase().includes(searchLower) ||
          memory.keywords.some((k) => k.toLowerCase().includes(searchLower))
        );

        const totalCount = allMatching.length;
        const memories = allMatching.slice(offset, limit === undefined ? undefined : offset + limit);

        return { memories, totalCount };
      },
      'Error finding paginated memories for character',
      { characterId, limit: options.limit, offset: options.offset },
      { memories: [], totalCount: 0 }
    );
  }

  /**
   * How many of a character's memories hold the phrase in their content or
   * summary. Recall weighs the names of a turn by it.
   *
   * @throws whatever the underlying query threw: a failed count is not zero
   */
  async countByContent(characterId: string, phrase: string, scope: MemoryContentScope): Promise<number> {
    return this.safeQuery(
      async () => {
        if (isTooLongToSearch(characterId, phrase)) return 0;
        const total = (await this.tableReads()).count(contentMatch(characterId, phrase, scope));
        logger.debug('Counted memories by content', { characterId, phraseLength: phrase.length, hotOnly: scope.hotOnly, total });
        return total;
      },
      'Error counting memories by content',
      { characterId, phraseLength: phrase.length },
    );
  }

  /**
   * The ids of the memories {@link countByContent} counts, in no set order, for
   * a caller that scores them by the index and then reads the few it takes.
   *
   * @throws whatever the underlying query threw: a failed read is not "no match"
   */
  async findIdsByContent(characterId: string, phrase: string, scope: MemoryContentScope): Promise<string[]> {
    return this.safeQuery(
      async () => {
        if (isTooLongToSearch(characterId, phrase)) return [];
        const rows = await this.selectColumns(['id'], contentMatch(characterId, phrase, scope));
        logger.debug('Found memory ids by content', { characterId, phraseLength: phrase.length, hotOnly: scope.hotOnly, found: rows.length });
        return rows.map((row) => row.id);
      },
      'Error finding memory ids by content',
      { characterId, phraseLength: phrase.length },
    );
  }

  /**
   * The memories {@link countByContent} counts, best first and at most `limit`,
   * without their vectors. For a search that has no vector to rank ids by.
   * With `periodFirst`, the matches whose event time (the rule of
   * {@link findIdsInEventWindow}) falls in the period come before the others,
   * so the limit cannot cut them in favour of a more important one outside it.
   *
   * @throws whatever the underlying query threw: a failed read is not "no match"
   */
  async findByContent(
    characterId: string,
    phrase: string,
    options: MemoryContentScope & { limit: number; periodFirst?: { from: string; to: string } | null },
  ): Promise<MemoryWithoutVector[]> {
    return this.safeQuery(
      async () => {
        if (options.limit <= 0 || isTooLongToSearch(characterId, phrase)) return [];
        const period = options.periodFirst;
        const found = await this.selectColumns(COLUMNS_WITHOUT_VECTOR, contentMatch(characterId, phrase, options), {
          orderBy: period
            ? whereSql(`COALESCE(occurredAt, createdAt) BETWEEN ? AND ? DESC, ${BEST_FIRST_ORDER_SQL}`, [period.from, period.to])
            : whereSql(BEST_FIRST_ORDER_SQL),
          limit: options.limit,
        });
        logger.debug('Read memories by content', { characterId, phraseLength: phrase.length, limit: options.limit, periodFirst: !!period, found: found.length });
        return found;
      },
      'Error reading memories by content',
      { characterId, phraseLength: phrase.length, limit: options.limit },
    );
  }

  /**
   * {@link findByIds} without the vectors, for a caller that has its scores
   * already. Ids with no row are left out, and so is a row that does not
   * validate. A caller that compares or writes the vector uses `findByIds`.
   *
   * @throws whatever the underlying query threw: a failed read is not "no such rows"
   */
  async findByIdsWithoutVectors(ids: readonly string[]): Promise<MemoryWithoutVector[]> {
    if (ids.length === 0) return [];
    return this.safeQuery(
      async () => {
        const found = await this.selectColumns(COLUMNS_WITHOUT_VECTOR, { id: { $in: ids } });
        logger.debug('Read memories by ids, without vectors', { asked: ids.length, found: found.length });
        return found;
      },
      'Error reading memories by ids',
      { count: ids.length },
    );
  }

  /**
   * One page of the memories, of every character, that hold the query: those
   * whose summary holds it first, then those where only the content does, each
   * newest first (`updatedAt`, then `id`). Global search's read. Each row says
   * which of the two it is (`summaryMatches`), because a caller that asked again
   * in JavaScript would fold more letters than SQLite's A to Z. It selects
   * neither the content nor the vector, and leaves out a memory whose
   * character is gone. {@link countSummaryMatches} is the total.
   *
   * @throws whatever the underlying query threw
   */
  async searchSummaries(options: { query: string; limit: number; offset?: number }): Promise<MemorySummaryHit[]> {
    const { query, limit, offset = 0 } = options;
    return this.safeQuery(
      async () => {
        const search = summarySearch(query);
        if (!search || limit <= 0) return [];
        // Not validated: a damaged row is counted, so leaving it out would let the pages fall short of the total.
        const rows = (await this.tableReads()).select(search, {
          columns: ['id', 'characterId', 'summary', 'importance', 'source', 'createdAt', 'updatedAt'],
          flags: { summaryMatches: summaryHolds(query) },
          orderBy: whereSql(`${summaryHolds(query).text} DESC, "updatedAt" DESC, "id" ASC`, summaryHolds(query).params),
          limit,
          offset,
        });
        logger.debug('Searched memory summaries', { queryLength: query.length, limit, offset, returned: rows.length });
        return rows.map((row) => ({
          ...row,
          importance: row.importance ?? UNSTORED_IMPORTANCE,
          source: row.source ?? UNSTORED_SOURCE,
        }));
      },
      'Error searching memory summaries',
      { queryLength: query.length, limit, offset },
    );
  }

  /**
   * How many memories {@link searchSummaries} would answer in all.
   *
   * @throws whatever the underlying query threw: a failed count is not zero
   */
  async countSummaryMatches(query: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const search = summarySearch(query);
        if (!search) return 0;
        const total = (await this.tableReads()).count(search);
        logger.debug('Counted memory summary matches', { queryLength: query.length, total });
        return total;
      },
      'Error counting memory summary matches',
      { queryLength: query.length },
    );
  }

  /**
   * Find memories whose reinforced importance is >= minImportance (the value every importance filter reads)
   * @param characterId The character ID
   * @param minImportance Minimum importance value (0-1)
   * @returns Promise<Memory[]> Array of memories meeting importance threshold
   */
  async findByImportance(characterId: string, minImportance: number): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        if (minImportance < 0 || minImportance > 1) {
          logger.warn('Invalid importance threshold', { minImportance });
          return [];
        }

        const memories = await this.findByFilter({
          characterId,
          reinforcedImportance: { $gte: minImportance },
        });
        return memories;
      },
      'Error finding memories by importance',
      { characterId, minImportance },
      []
    );
  }

  /**
   * Find the most recent memories for a character
   * @param characterId The character ID
   * @param limit Maximum number of memories to return (default: 10)
   * @returns Promise<Memory[]> Array of recent memories, sorted by creation date (newest first)
   */
  async findRecent(characterId: string, limit: number = 10): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter(
          { characterId },
          {
            sort: { createdAt: -1 },
            limit,
          }
        );
        return memories;
      },
      'Error finding recent memories',
      { characterId, limit },
      []
    );
  }

  /**
   * The character's most recent live memories that carry one exact keyword,
   * newest first. Used to find what a character has already told as fact
   * (`STATED_PARTICULARS_KEYWORD`, `lib/memory/extraction/parse.ts`). The
   * column is a JSON array, so `$in` matches one whole element exactly; rows
   * a digest supersedes are left out in SQL, before the limit, so they cannot
   * crowd out a live row.
   */
  async findRecentWithKeyword(characterId: string, keyword: string, limit: number = 40): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter(
          { characterId, keywords: { $in: [keyword] }, supersededById: null } as TypedQueryFilter<Memory>,
          { sort: { createdAt: -1, id: 1 }, limit },
        );
        logger.debug('Found recent memories by keyword', { characterId, keyword, limit, found: memories.length });
        return memories;
      },
      'Error finding recent memories by keyword',
      { characterId, keyword, limit },
      []
    );
  }

  /**
   * Find the most important memories for a character — the frozen archive's
   * candidate pool.
   *
   * Ranked {@link BEST_FIRST_ORDER_SQL}: reinforced importance, then the most
   * recently observed, then `id`.
   *
   * @param characterId The character ID
   * @param limit Maximum number of memories to return (default: 10)
   * @returns Promise<Memory[]> Array of memories, best first
   */
  async findMostImportant(characterId: string, limit: number = 10): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        if (limit <= 0) return [];
        const rows = await rawQuery<Record<string, unknown>[]>(
          `SELECT * FROM memories
            WHERE characterId = ?
              AND ${HOT_TIER_SQL}
            ORDER BY ${BEST_FIRST_ORDER_SQL}
            LIMIT ?`,
          [characterId, limit],
        );
        const memories = this.hydrateRawRows(rows, 'most-important fetch');
        logger.debug('Fetched most important memories', {
          characterId,
          limit,
          returned: memories.length,
        });
        return memories;
      },
      'Error finding most important memories',
      { characterId, limit },
      []
    );
  }

  /**
   * Validate rows read through `rawQuery`. SQLiteCollection hydrates the
   * JSON-encoded array columns for us; a raw query has to do it by hand.
   */
  private hydrateRawRows(rows: Record<string, unknown>[], context: string): Memory[] {
    const memories: Memory[] = [];
    for (const row of rows) {
      for (const col of ['keywords', 'tags', 'relatedMemoryIds', 'entities', 'consolidatedFrom']) {
        const val = row[col];
        if (typeof val === 'string') {
          try {
            row[col] = JSON.parse(val);
          } catch {
            row[col] = [];
          }
        }
      }

      // SQLite stores the boolean as 0 / 1; SQLiteCollection converts it, a raw query must.
      if (typeof row.keystone === 'number' || typeof row.keystone === 'bigint' || row.keystone === null) {
        row.keystone = Number(row.keystone ?? 0) === 1;
      }

      const validation = MemorySchema.safeParse(row);
      if (validation.success) {
        memories.push(validation.data);
      } else {
        logger.warn(`Memory failed validation in ${context}`, {
          memoryId: row.id,
          error: validation.error.message,
        });
      }
    }
    return memories;
  }

  /**
   * Find recent memories for a character across importance tiers.
   * Returns three arrays: high (≥0.7), medium (0.3–0.7), low (<0.3),
   * each sorted by createdAt descending (newest first).
   *
   * Every band is one predicate on `reinforcedImportance` — the importance
   * ranking, protection and recall read — so each hot row falls in exactly one
   * band, and SQL does the limit. Bug 215: the high and low bands used to
   * filter raw `importance` while the medium ceiling read reinforced
   * importance, so a 0.65 row reinforced past 0.7 landed in no band at all.
   *
   * @param characterId The character ID
   * @param limits Optional per-tier limits (defaults: highLimit=20, mediumLimit=10, lowLimit=5)
   * @returns Promise with high, medium, and low importance memory arrays
   */
  async findRecentByImportanceTier(
    characterId: string,
    limits: { high?: number; medium?: number; low?: number } = {}
  ): Promise<{ high: Memory[]; medium: Memory[]; low: Memory[] }> {
    const highLimit = limits.high ?? 20;
    const mediumLimit = limits.medium ?? 10;
    const lowLimit = limits.low ?? 5;
    const HIGH_FLOOR = 0.7;
    const MEDIUM_FLOOR = 0.3;

    const band = (
      name: 'high' | 'medium' | 'low',
      predicate: Record<string, number>,
      limit: number,
    ): Promise<Memory[]> =>
      this.safeQuery(
        async () => {
          if (limit <= 0) return [];
          const memories = await this.findByFilter(
            { characterId, tier: 'hot', reinforcedImportance: predicate } as TypedQueryFilter<Memory>,
            { sort: { createdAt: -1 }, limit }
          );
          logger.debug('Fetched recap importance band', {
            characterId,
            band: name,
            limit,
            returned: memories.length,
          });
          return memories;
        },
        `Error finding ${name}-importance memories`,
        { characterId, limit },
        []
      );

    const [high, medium, low] = await Promise.all([
      band('high', { $gte: HIGH_FLOOR }, highLimit),
      band('medium', { $gte: MEDIUM_FLOOR, $lt: HIGH_FLOOR }, mediumLimit),
      band('low', { $lt: MEDIUM_FLOOR }, lowLimit),
    ]);

    return { high, medium, low };
  }

  /**
   * Create a new memory
   * @param data The memory data (without id, createdAt, updatedAt)
   * @param options Optional CreateOptions to specify ID and createdAt (for sync)
   * @returns Promise<Memory> The created memory with generated id and timestamps
   */
  async create(
    data: MemoryCreateInput,
    options?: CreateOptions
  ): Promise<Memory> {
    return this._create(
      { ...data, tier: data.tier ?? 'hot', consolidatedFrom: data.consolidatedFrom ?? [], keystone: data.keystone ?? false },
      options,
    );
  }

  /**
   * Update a specific character's memory
   * @param characterId The character ID
   * @param memoryId The memory ID
   * @param data Partial memory data to update
   * @param options.expectedTextHash `embeddedMemoryHash` of the row a vector in
   *   `data` was made from. The update applies only while the row still hashes
   *   the same: if its text or anchors changed since it was read, nothing is
   *   written, because whoever changed them writes the vector of the new text.
   * @returns Promise<Memory | null> The updated memory, or null when it was not
   *   found or no longer matches `expectedTextHash`
   */
  async updateForCharacter(
    characterId: string,
    memoryId: string,
    data: Partial<Memory>,
    options: { expectedTextHash?: string } = {}
  ): Promise<Memory | null> {
    return this.safeWrite(
      async () => {
        const memory = await this.readForUpdate(memoryId);
        if (!memory) {
          logger.warn('Memory not found for update', { memoryId, characterId });
          return null;
        }

        if (memory.characterId !== characterId) {
          logger.warn('Memory does not belong to character', { characterId, memoryId });
          return null;
        }

        if (options.expectedTextHash !== undefined && embeddedMemoryHash(memory) !== options.expectedTextHash) {
          logger.debug('Skipped a stale embedding write: the memory changed since it was embedded', {
            characterId,
            memoryId,
          });
          return null;
        }

        // A vector alone is made from the text, not a change to it: a reindex,
        // or the embedding of a woken or restored memory, leaves its date. Only
        // its own column is written, so an edit saved since the read above keeps
        // its text and its date.
        if (Object.keys(data).length === 1 && 'embedding' in data) {
          const updated = parseMerged(
            this.collectionName,
            { stored: memory, patch: data, merged: { ...memory, ...data } },
            (row) => this.parseEntity(row),
          );
          const collection = await this.getCollection();
          const { matchedCount } = await collection.updateOne({ id: memoryId }, { $set: { embedding: updated.embedding } });
          logger.debug('Wrote a vector alone; updatedAt is kept', { characterId, memoryId, matchedCount });
          return matchedCount > 0 ? updated : null;
        }

        return await this.update(memoryId, data);
      },
      'Error updating memory for character',
      { characterId, memoryId }
    );
  }

  /**
   * Count one more observation of a memory: `reinforcementCount + 1`, a fresh
   * `lastReinforcedAt`, and `reinforcedImportance` recomputed from the new
   * count — all from the row as it stands at write time, in one synchronous
   * transaction, so two jobs reinforcing the same row both count (bug 182).
   *
   * Callers must not write these three fields through `updateForCharacter`:
   * an absolute count taken from an earlier read is exactly the lost update
   * this method exists to prevent. In the forked job child this is a buffered
   * write (`increment*` prefix) and returns nothing there; the parent replays
   * it against the committed row.
   *
   * `by` counts several observations at once — a dedup merge folding losers
   * applies their summed counts as one delta here rather than an absolute
   * total read earlier (bug 226). `lastReinforcedAt` only moves forward: an
   * `at` older than the stored value (a merge carrying a loser's timestamp)
   * never rewinds a reinforcement committed since.
   *
   * @returns the new count, importance and lastReinforcedAt, or null when the
   *   memory does not exist or belongs to another character
   */
  async incrementReinforcement(
    characterId: string,
    memoryId: string,
    at: string,
    by: number = 1,
  ): Promise<{ reinforcementCount: number; reinforcedImportance: number; lastReinforcedAt: string } | null> {
    // `by = 0` counts nothing but still moves `lastReinforcedAt` forward and
    // recomputes `reinforcedImportance` (a digest at its count cap that took
    // members in this consolidation).
    if (!Number.isInteger(by) || by < 0) {
      throw new Error(`Memory reinforcement: delta must be a non-negative integer (got ${by})`);
    }
    return this.safeWrite(
      async () => {
        const now = this.getCurrentTimestamp();
        const result = unitOfWork('main', 'Memory reinforcement', ({ db }) => {
          const row = db
            .prepare('SELECT "importance", "reinforcementCount", "lastReinforcedAt" FROM "memories" WHERE "id" = ? AND "characterId" = ?')
            .get(memoryId, characterId) as
            | { importance: number | null; reinforcementCount: number | null; lastReinforcedAt: string | null }
            | undefined;
          if (!row) return null;
          const reinforcementCount = (row.reinforcementCount ?? 1) + by;
          const reinforcedImportance = calculateReinforcedImportance(row.importance ?? 0.5, reinforcementCount);
          const lastReinforcedAt = row.lastReinforcedAt && row.lastReinforcedAt > at ? row.lastReinforcedAt : at;
          db.prepare(
            'UPDATE "memories" SET "reinforcementCount" = ?, "reinforcedImportance" = ?, "lastReinforcedAt" = ?, "updatedAt" = ? WHERE "id" = ?'
          ).run(reinforcementCount, reinforcedImportance, lastReinforcedAt, now, memoryId);
          return { reinforcementCount, reinforcedImportance, lastReinforcedAt };
        });

        if (!result) {
          logger.warn('Memory not found for reinforcement', { memoryId, characterId });
          return null;
        }
        logger.debug('Memory reinforcement counted', { memoryId, characterId, by, ...result });
        return result;
      },
      'Error reinforcing memory',
      { characterId, memoryId }
    );
  }

  /**
   * Add `ids` to one memory's `relatedMemoryIds`, against the row as it stands
   * at write time. A delta, not a whole-array write: two jobs that each link a
   * new memory to the same neighbour both land their link when the parent
   * replays their batches, where an absolute list built from each job's
   * snapshot let the later one drop the earlier one's (bug 231). Ids already
   * present, and the row's own id, are skipped. Returns the list as written,
   * or null when the row is missing (`undefined` in the job child, where the
   * write is buffered).
   */
  async addRelatedMemoryIds(
    characterId: string,
    memoryId: string,
    ids: readonly string[],
  ): Promise<string[] | null> {
    return this.updateRelatedMemoryIdsAtomically(characterId, memoryId, 'add', ids);
  }

  /**
   * Remove `ids` from one memory's `relatedMemoryIds`, against the row as it
   * stands at write time (the delta twin of {@link addRelatedMemoryIds}).
   */
  async removeRelatedMemoryIds(
    characterId: string,
    memoryId: string,
    ids: readonly string[],
  ): Promise<string[] | null> {
    return this.updateRelatedMemoryIdsAtomically(characterId, memoryId, 'remove', ids);
  }

  private async updateRelatedMemoryIdsAtomically(
    characterId: string,
    memoryId: string,
    op: 'add' | 'remove',
    ids: readonly string[],
  ): Promise<string[] | null> {
    return this.safeWrite(
      async () => {
        const result = this.mutateIdList('relatedMemoryIds', characterId, memoryId, op, ids, 'Memory link update');
        if (!result) {
          logger.warn('Memory not found for link update', { memoryId, characterId, op });
          return null;
        }
        logger.debug('Memory links updated', {
          memoryId,
          characterId,
          op,
          requested: result.requested,
          changed: result.changed,
          size: result.list.length,
        });
        return result.list;
      },
      'Error updating memory links',
      { characterId, memoryId, op }
    );
  }

  /**
   * Add `ids` to, or remove them from, one row's JSON id-list `column`, in one
   * synchronous transaction against the row as it stands at write time — the
   * delta write behind the related-link and digest-member methods. Adding
   * skips ids already present and the row's own id, and keeps order. Writes
   * (and moves `updatedAt`) only when the list changes. Null when the row is
   * missing or belongs to another character.
   */
  private mutateIdList(
    column: IdListColumn,
    characterId: string,
    rowId: string,
    op: 'add' | 'remove',
    ids: readonly string[],
    who: string,
  ): { list: string[]; changed: boolean; requested: number } | null {
    const delta = Array.from(new Set(ids.filter((id) => typeof id === 'string' && id.length > 0)));
    const now = this.getCurrentTimestamp();
    return unitOfWork('main', who, ({ db }) => {
      const row = db
        .prepare(`SELECT "${column}" AS list FROM "memories" WHERE "id" = ? AND "characterId" = ?`)
        .get(rowId, characterId) as { list: string | null } | undefined;
      if (!row) return null;
      const current = parseJsonIdList(row.list);
      let next: string[];
      if (op === 'add') {
        const present = new Set(current);
        next = [...current];
        for (const id of delta) {
          if (id === rowId || present.has(id)) continue;
          present.add(id);
          next.push(id);
        }
      } else {
        const removing = new Set(delta);
        next = current.filter((id) => !removing.has(id));
      }
      if (next.length === current.length && next.every((id, i) => id === current[i])) {
        return { list: current, changed: false, requested: delta.length };
      }
      db.prepare(`UPDATE "memories" SET "${column}" = ?, "updatedAt" = ? WHERE "id" = ?`)
        .run(JSON.stringify(next), now, rowId);
      return { list: next, changed: true, requested: delta.length };
    });
  }

  /**
   * Remove `ids` from the `relatedMemoryIds` of every row, whichever character
   * holds it, that names any of them — the delete chokepoints' neighbour
   * scrub. One SQL removal delta, applied against the rows as they
   * stand at write time, so two deletes in one job (or in two jobs) each
   * remove only their own id and the replay applies both (bug 234).
   * Instance-wide on purpose: the gate links only within a holder, but an
   * import, a restore or legacy data can cross characters, and an id whose row
   * is already gone still has to leave its neighbours. Returns rows changed
   * (`undefined` in the job child, where the write is buffered), so the warning
   * about a large scrub is given here, where the count is known for a job too.
   */
  async removeRelatedMemoryIdsEverywhere(ids: readonly string[]): Promise<number> {
    return this.safeQuery(
      async () => {
        const removing = Array.from(new Set(ids));
        if (removing.length === 0) return 0;
        const db = requireMainDb('Memory link scrub');
        const now = this.getCurrentTimestamp();
        const list = sqlInList(removing);
        const changed = db
          .prepare(
            `UPDATE memories
                SET relatedMemoryIds = (
                      SELECT COALESCE(json_group_array(value), '[]')
                        FROM json_each(memories.relatedMemoryIds)
                       WHERE value NOT IN ${list.sql}
                    ),
                    updatedAt = ?
              WHERE relatedMemoryIds IS NOT NULL
                AND relatedMemoryIds <> '[]'
                AND json_valid(relatedMemoryIds)
                AND EXISTS (
                      SELECT 1 FROM json_each(memories.relatedMemoryIds)
                       WHERE value IN ${list.sql}
                    )`,
          )
          .run(...list.params, now, ...list.params).changes;
        logger.debug('Scrubbed deleted ids from related links', { ids: removing.length, changed });
        if (changed >= LARGE_LINK_SCRUB) {
          logger.warn('Deleting memories rewrote an unusually large neighbour set', { ids: removing.length, changed });
        }
        return changed;
      },
      'Error scrubbing related memory links',
      { count: ids.length },
      0,
    );
  }

  /**
   * Append reinforcement footnotes to one memory's content, against the row as
   * it stands at write time: the cap and the "already there" check read the
   * live content inside the write transaction, so two jobs reinforcing one
   * memory both land their footnotes, where a whole-content write built from
   * each job's snapshot let the later one drop the earlier one's (bug 231).
   * Returns the content as written and the details appended, or null when the
   * row is missing (`undefined` in the job child, where the write is buffered).
   */
  async appendReinforcementFootnotes(
    characterId: string,
    memoryId: string,
    details: readonly string[],
  ): Promise<{ content: string; appended: string[] } | null> {
    return this.safeWrite(
      async () => {
        const now = this.getCurrentTimestamp();
        const result = unitOfWork('main', 'Memory footnotes', ({ db }) => {
          const row = db
            .prepare('SELECT "content" FROM "memories" WHERE "id" = ? AND "characterId" = ?')
            .get(memoryId, characterId) as { content: string } | undefined;
          if (!row) return null;
          const next = appendCappedFootnotes(row.content ?? '', details);
          if (next.appended.length > 0) {
            db.prepare('UPDATE "memories" SET "content" = ?, "updatedAt" = ? WHERE "id" = ?')
              .run(next.content, now, memoryId);
          }
          return next;
        });

        if (!result) {
          logger.warn('Memory not found for reinforcement footnotes', { memoryId, characterId });
          return null;
        }
        logger.debug('Reinforcement footnotes appended', {
          memoryId,
          characterId,
          offered: details.length,
          appended: result.appended.length,
        });
        return result;
      },
      'Error appending reinforcement footnotes',
      { characterId, memoryId }
    );
  }

  /**
   * Give a character's rows back what a wake before 5.1 took from them, from the
   * rows as the archive bundle held them (`repairWokenMemories`).
   *
   * Such a wake dated every row anew, so a row whose `createdAt` is not later
   * than the bundle's was not stripped, or has been put right, and is left alone:
   * a chat or a subject cleared since by hand stays cleared. Of a stripped row,
   * `chatId`, `projectId` and `aboutCharacterId` are filled in where the row holds
   * nothing and what the bundle names is still here; `createdAt` goes back; and
   * `updatedAt` goes back only while the text is the bundle's, so an edit made
   * since keeps its date. Nothing else is written, the vector included.
   *
   * All in one transaction, so a large list is the caller's to split. Answers how
   * many rows changed, and the subjects that a digest was given back, because
   * copies are made of these fields: called only by `restoreStrippedMemories`
   * (`lib/memory/restore-stripped.ts`), which sees to them. `beforeCommit` is
   * called in the transaction when a digest was given a subject back, to record
   * that its file is owed; when it throws, nothing is written. Parent process only.
   */
  async restoreStrippedFields(
    characterId: string,
    bundled: readonly Partial<Memory>[],
    beforeCommit: (digestSubjects: ReadonlySet<string>) => void,
  ): Promise<{ changed: number; digestSubjects: string[] }> {
    return this.safeWrite(
      async () => {
        const digestSubjects = new Set<string>();
        const changed = unitOfWork('main', 'Woken memories', ({ db }) => {
          const read = db.prepare(
            `SELECT "chatId", "projectId", "aboutCharacterId", "content", "summary", "source", "createdAt", "updatedAt"
               FROM "memories" WHERE "id" = ? AND "characterId" = ?`,
          );
          const here = {
            chatId: db.prepare('SELECT 1 FROM "chats" WHERE "id" = ?'),
            projectId: db.prepare('SELECT 1 FROM "projects" WHERE "id" = ?'),
            aboutCharacterId: db.prepare('SELECT 1 FROM "characters" WHERE "id" = ?'),
          };
          const write = db.prepare(
            `UPDATE "memories" SET "chatId" = ?, "projectId" = ?, "aboutCharacterId" = ?, "createdAt" = ?, "updatedAt" = ? WHERE "id" = ?`,
          );
          let written = 0;
          for (const was of bundled) {
            const row = read.get(was.id, characterId) as StrippableFields | undefined;
            if (!row || !isLater(row.createdAt, was.createdAt)) continue;
            const field = (name: keyof typeof here): string | null =>
              row[name] || (was[name] && here[name].get(was[name]) ? was[name] : row[name]);
            const subject = field('aboutCharacterId');
            const sameText = row.content === was.content && row.summary === was.summary;
            write.run(
              field('chatId'), field('projectId'), subject, was.createdAt,
              sameText && isLater(row.updatedAt, was.updatedAt) ? was.updatedAt : row.updatedAt,
              was.id,
            );
            written++;
            if (row.source === 'CONSOLIDATED' && subject && !row.aboutCharacterId) digestSubjects.add(subject);
          }
          if (digestSubjects.size > 0) beforeCommit(digestSubjects);
          return written;
        });
        logger.debug('Gave stripped memories their fields back', { characterId, bundled: bundled.length, changed, digestSubjects: digestSubjects.size });
        return { changed, digestSubjects: [...digestSubjects] };
      },
      'Error restoring the fields of stripped memories',
      { characterId, count: bundled.length },
    );
  }

  /**
   * Refused. A memory row is deleted only by `retireMemories`
   * (`lib/memory/retire.ts`), which scrubs the links that name it and evicts
   * its vector; a bare delete is how orphan vectors and dangling links were
   * made (bugs 200, 225). Present only because the base repository declares it.
   */
  async delete(id: string): Promise<boolean> {
    logger.error('Refused a bare memory delete; memories are deleted through retireMemories', { memoryId: id });
    throw new Error('MemoriesRepository.delete is refused: delete memories through retireMemories (lib/memory/retire.ts)');
  }

  /**
   * Delete a character's memory rows outright — nothing else. Named *Unsafe*
   * because it scrubs no links and touches no index: `retireMemories`
   * (`lib/memory/retire.ts`) is its only caller and does both, and a test
   * greps for any other.
   * @param characterId The character ID
   * @param memoryIds Array of memory IDs to delete
   * @returns Promise<number> Number of memories successfully deleted
   */
  async bulkDeleteUnsafe(characterId: string, memoryIds: string[]): Promise<number> {
    return this.safeWrite(
      async () => {
        if (memoryIds.length === 0) {
          return 0;
        }

        // One statement however long the list: the translator binds a long
        // `$in` as a single parameter (`sqlInList`, #205).
        const deletedCount = await this.deleteMany({
          characterId,
          id: { $in: memoryIds },
        });
        logger.debug('Bulk-deleted memory rows', { characterId, requested: memoryIds.length, deletedCount });
        return deletedCount;
      },
      'Error bulk deleting memories for character',
      { characterId, count: memoryIds.length }
    );
  }

  /**
   * Bulk-update lastAccessedAt for a set of memories.
   * Used by the semantic search return path so the recent-access signal in the
   * blended protection score reflects actual usage. Character-scoped so a
   * compromised id list can only affect that character's rows.
   * Returns the number of rows updated.
   *
   * Recall is not an edit, so `updatedAt` is left alone (see
   * {@link stampWithoutTouch}).
   */
  async updateAccessTimeBulk(characterId: string, memoryIds: string[]): Promise<number> {
    return this.safeQuery(
      async () => {
        if (memoryIds.length === 0) {
          return 0;
        }
        const changed = await this.stampWithoutTouch(characterId, memoryIds, { lastAccessedAt: this.getCurrentTimestamp() });
        logger.debug('Stamped memory access times', { characterId, requested: memoryIds.length, changed });
        return changed;
      },
      'Error bulk-updating memory access times',
      { characterId, count: memoryIds.length },
      0,
    );
  }

  /**
   * Count the number of memories for a character
   * @param characterId The character ID
   * @returns Promise<number> Number of memories for the character
   */
  async countByCharacterId(characterId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.count({ characterId });
        return count;
      },
      'Error counting memories for character',
      { characterId },
      0
    );
  }

  /**
   * How many memories each character holds, in one statement. A character
   * with none is absent from the map (read it as 0).
   *
   * @throws whatever the underlying query threw: a count that could not be
   *   read is not zero
   */
  async countByCharacterIds(characterIds: readonly string[]): Promise<Map<string, number>> {
    if (characterIds.length === 0) return new Map();
    return this.safeQuery(async () => {
      const holders = sqlInList([...new Set(characterIds)]);
      const rows = await rawQuery<Array<{ characterId: string; total: number | bigint }>>(
        `SELECT "characterId" AS characterId, COUNT(*) AS total
           FROM "memories" WHERE "characterId" IN ${holders.sql} GROUP BY "characterId"`,
        holders.params,
      );
      logger.debug('Counted memories by character', { asked: characterIds.length, holding: rows.length });
      return new Map(rows.map((row) => [row.characterId, Number(row.total)]));
    }, 'Failed to count memories by character', { characterCount: characterIds.length });
  }

  /**
   * The whole memory corpus in two counts: every row, and the rows created at
   * or after `since` (0 when `since` is null). What the TF-IDF refit policy
   * weighs (`assessBuiltinRefit`); the refit fits on these same rows.
   */
  async countCorpusSince(since: string | null): Promise<{ total: number; createdSince: number }> {
    return this.safeQuery(
      async () => {
        const total = await this.count({} as TypedQueryFilter<Memory>);
        const createdSince = since
          ? await this.count({ createdAt: { $gte: since } } as TypedQueryFilter<Memory>)
          : 0;
        return { total, createdSince };
      },
      'Error counting the memory corpus',
      { since },
      { total: 0, createdSince: 0 }
    );
  }

  // ==========================================================================
  // Tiers and consolidation (memory-consolidation-and-tiers.md, workstream B)
  // ==========================================================================

  /**
   * How a character's memories split against the housekeeping cap (bug 210,
   * locked decision 3): the cap counts **demotable** rows only — hot AUTO
   * rows. MANUAL rows and CONSOLIDATED digests are hot but never demoted by
   * policy, so they are reported as `protected` and never measured against it.
   */
  async countCapBreakdown(
    characterId: string,
  ): Promise<{ hotTotal: number; demotable: number; protected: number; cold: number }> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<
          Array<{ hot: number | bigint | null; demotable: number | bigint | null; cold: number | bigint | null }>
        >(
          `SELECT
             SUM(CASE WHEN ${HOT_TIER_SQL} THEN 1 ELSE 0 END) AS hot,
             SUM(CASE WHEN ${HOT_TIER_SQL} AND source = 'AUTO' THEN 1 ELSE 0 END) AS demotable,
             SUM(CASE WHEN ${HOT_TIER_SQL} THEN 0 ELSE 1 END) AS cold
           FROM memories WHERE characterId = ?`,
          [characterId],
        );
        const hotTotal = Number(rows[0]?.hot ?? 0);
        const demotable = Number(rows[0]?.demotable ?? 0);
        return { hotTotal, demotable, protected: hotTotal - demotable, cold: Number(rows[0]?.cold ?? 0) };
      },
      'Error counting memories against the housekeeping cap',
      { characterId },
      { hotTotal: 0, demotable: 0, protected: 0, cold: 0 },
    );
  }

  /**
   * Count a character's hot, non-digest memories the consolidator has never
   * considered (`consolidatedAt IS NULL`). Drives the watermark trigger.
   */
  async countUnconsideredHot(characterId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ n: number | bigint }>>(
          `SELECT COUNT(*) AS n FROM memories
            WHERE characterId = ?
              AND ${HOT_TIER_SQL}
              AND consolidatedAt IS NULL
              AND source != 'CONSOLIDATED'`,
          [characterId],
        );
        return Number(rows[0]?.n ?? 0);
      },
      'Error counting unconsidered hot memories',
      { characterId },
      0,
    );
  }

  /**
   * The ids of a character's memories whose event time falls inside
   * `[window.from, window.to]` (inclusive), newest event first. Event time is
   * `COALESCE(occurredAt, createdAt)` — the same rule `score.ts` applies in JS
   * (`occurredAt ?? createdAt`); keep the two in step. Timestamps are ISO-8601
   * `Z` strings, so the lexical comparison is the chronological one.
   *
   * Recall's window-first gather and the search tool's window census read
   * this, so a dated question finds its period's rows before anything is cut.
   */
  async findIdsInEventWindow(
    characterId: string,
    window: { from: string; to: string },
    opts: { hotOnly: boolean },
  ): Promise<string[]> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ id: string }>>(
          `SELECT id FROM memories
            WHERE characterId = ?
              AND COALESCE(occurredAt, createdAt) >= ?
              AND COALESCE(occurredAt, createdAt) <= ?${opts.hotOnly ? `
              AND ${HOT_TIER_SQL}` : ''}
            ORDER BY COALESCE(occurredAt, createdAt) DESC, id ASC`,
          [characterId, window.from, window.to],
        );
        const ids = rows.map(r => r.id);
        logger.debug('Found memories in event window', {
          characterId,
          from: window.from,
          to: window.to,
          hotOnly: opts.hotOnly,
          count: ids.length,
        });
        return ids;
      },
      'Error finding memories in event window',
      { characterId, from: window.from, to: window.to },
      [],
    );
  }

  /**
   * Every embedded memory of a character as the index holds it: id, vector and
   * tier, in one query. `memories.embedding` and `memories.tier` are the only
   * copy (the `vector_entries` mirror was retired in Phase B of the memory
   * refactor); the in-process store is a cache of this read. A row whose blob
   * cannot be decoded is skipped with a warning rather than costing the index.
   *
   * Throws when the read fails. An empty answer means the character has no
   * vectors, and the cache keeps it; a failed read must not look the same (#908).
   */
  async findIndexRowsByCharacterId(
    characterId: string,
  ): Promise<Array<{ id: string; embedding: Float32Array; tier: MemoryTier }>> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ id: string; embedding: unknown; tier: string | null }>>(
          `SELECT id, embedding, tier FROM memories WHERE characterId = ? AND embedding IS NOT NULL`,
          [characterId],
        );
        const out: Array<{ id: string; embedding: Float32Array; tier: MemoryTier }> = [];
        let undecodable = 0;
        for (const row of rows) {
          const embedding = decodeStoredEmbedding(row.embedding);
          if (!embedding || embedding.length === 0) {
            undecodable++;
            continue;
          }
          out.push({ id: row.id, embedding, tier: row.tier === 'cold' ? 'cold' : 'hot' });
        }
        if (undecodable > 0) {
          logger.warn('Skipped memory embeddings that could not be decoded', { characterId, undecodable });
        }
        logger.debug('Read memory index rows', { characterId, rows: out.length });
        return out;
      },
      'Error reading memory index rows',
      { characterId },
    );
  }

  /**
   * A character's hot digests (`source = 'CONSOLIDATED'`), best first by
   * `reinforcedImportance` then recency then id.
   *
   * `subject` selects the bucket: a character id → digests about that
   * character; `'self'` → digests about the holder (`aboutCharacterId =
   * characterId`); `'any'` → every hot digest. `limit <= 0` returns [].
   *
   * A failed read answers [], which recall relies on. With `strict` it throws
   * instead, as does a bucket that has rows of which none can be read: the
   * Commonplace mirror deletes the file of an empty bucket, so it has to know
   * the bucket really is empty (#969).
   */
  async findHotDigests(
    characterId: string,
    subject: string | 'self' | 'any',
    limit: number,
    opts: { strict?: boolean } = {},
  ): Promise<Memory[]> {
    const read = async (): Promise<Memory[]> => {
      if (limit <= 0) return [];
      const params: unknown[] = [characterId];
      let subjectSql = '';
      if (subject === 'self') {
        subjectSql = 'AND aboutCharacterId = ?';
        params.push(characterId);
      } else if (subject !== 'any') {
        subjectSql = 'AND aboutCharacterId = ?';
        params.push(subject);
      }
      params.push(limit);
      const rows = await rawQuery<Record<string, unknown>[]>(
        `SELECT * FROM memories
          WHERE characterId = ?
            AND source = 'CONSOLIDATED'
            AND ${HOT_TIER_SQL}
            ${subjectSql}
          ORDER BY ${BEST_FIRST_ORDER_SQL}
          LIMIT ?`,
        params,
      );
      const digests = this.hydrateRawRows(rows, 'hot digest fetch');
      if (opts.strict && rows.length > 0 && digests.length === 0) {
        throw new Error(`None of the ${rows.length} stored digests in the bucket could be read`);
      }
      logger.debug('Read hot digests', { characterId, subject, strict: !!opts.strict, digests: digests.length });
      return digests;
    };
    const context = { characterId, subject, limit };
    return opts.strict
      ? this.safeQuery(read, 'Error finding hot digests', context)
      : this.safeQuery(read, 'Error finding hot digests', context, []);
  }

  /**
   * A holder's hot keystones about one or more subjects, or about themself
   * (`'self'`: rows about the holder, or about no one). Ordered by creation,
   * then id — never by score — so the frozen archive's keystone lines keep
   * their order however the rows are reinforced (inner-circle-recall.md C3).
   */
  async findKeystones(characterId: string, subjects: readonly string[] | 'self'): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        const params: unknown[] = [characterId];
        let subjectSql: string;
        if (subjects === 'self') {
          subjectSql = '(aboutCharacterId = ? OR aboutCharacterId IS NULL)';
          params.push(characterId);
        } else {
          const ids = [...new Set(subjects.filter((id) => id && id !== characterId))];
          if (ids.length === 0) return [];
          const list = sqlInList(ids);
          subjectSql = `aboutCharacterId IN ${list.sql}`;
          params.push(...list.params);
        }
        const rows = await rawQuery<Record<string, unknown>[]>(
          `SELECT * FROM memories
            WHERE characterId = ?
              AND keystone = 1
              AND ${HOT_TIER_SQL}
              AND ${subjectSql}
            ORDER BY createdAt ASC, id ASC`,
          params,
        );
        return this.hydrateRawRows(rows, 'keystone fetch');
      },
      'Error finding keystones',
      { characterId, subjects: subjects === 'self' ? 'self' : subjects.length },
      [],
    );
  }

  /**
   * How many hot keystones a holder keeps about one subject (`null` or the
   * holder's own id: about themself), leaving `excludeId` out — the row being
   * edited. The write paths hold this under `KEYSTONES_PER_SUBJECT_MAX`, so a
   * count that cannot be made throws; 0 would let the limit be passed.
   */
  async countKeystones(characterId: string, aboutCharacterId: string | null, excludeId?: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const self = !aboutCharacterId || aboutCharacterId === characterId;
        const params: unknown[] = [characterId];
        const subjectSql = self ? '(aboutCharacterId = ? OR aboutCharacterId IS NULL)' : 'aboutCharacterId = ?';
        params.push(self ? characterId : aboutCharacterId);
        let excludeSql = '';
        if (excludeId) {
          excludeSql = 'AND id <> ?';
          params.push(excludeId);
        }
        const rows = await rawQuery<Array<{ n: number | bigint }>>(
          `SELECT COUNT(*) AS n FROM memories
            WHERE characterId = ? AND keystone = 1 AND ${HOT_TIER_SQL} AND ${subjectSql} ${excludeSql}`,
          params,
        );
        return Number(rows[0]?.n ?? 0);
      },
      'Error counting keystones',
      { characterId, aboutCharacterId },
    );
  }

  /**
   * Move a set of a character's memories to `tier`. `extra` rides along on the
   * same write — `supersededById` / `consolidatedAt` when the consolidator
   * sends members cold, `supersededById: null` when a demoted row is promoted
   * back. Scoped by `characterId` so a stray id can never touch another
   * character's store. Returns the number of rows changed (0 in the job
   * child, where the write is buffered).
   *
   * Called only by `memoryIndex.setTier` (`lib/memory/index-store/`), which
   * keeps the in-process index in step; a test greps for any other caller.
   */
  async updateTierBulk(
    characterId: string,
    memoryIds: string[],
    tier: MemoryTier,
    extra: Partial<Pick<Memory, 'supersededById' | 'consolidatedAt'>> = {},
  ): Promise<number> {
    return this.safeQuery(
      async () => {
        if (memoryIds.length === 0) return 0;
        const now = new Date().toISOString();
        // `supersededAt` moves with `supersededById` and only with it: stamped
        // when a digest supersedes the rows, cleared when that link is cut. A
        // tier move that says nothing about the digest leaves it alone. Cold
        // retention ages by it, not by `updatedAt` (bug 225).
        const supersession: Partial<Memory> = {};
        if (extra.supersededById !== undefined) {
          supersession.supersededAt = extra.supersededById ? now : null;
        }
        // One statement: the translator binds a long `$in` as a single parameter.
        const result = await this.updateMany(
          { characterId, id: { $in: memoryIds } } as TypedQueryFilter<Memory>,
          { tier, ...extra, ...supersession, updatedAt: now } as Partial<Memory>,
        );
        const changed = typeof result === 'number' ? result : 0;
        logger.debug('Moved memories between tiers', {
          characterId,
          tier,
          requested: memoryIds.length,
          changed,
          supersededById: extra.supersededById ?? undefined,
        });
        return changed;
      },
      'Error moving memories between tiers',
      { characterId, tier, count: memoryIds.length },
      0,
    );
  }

  /**
   * Send cold those of `planned` that the cap may still demote: hot, extracted
   * (AUTO), no keystone, and not counted again since the plan read them. One
   * statement checks and writes, so nothing can change a row in between. It
   * is `isDemotable` (`lib/memory/maintenance/demote.ts`) in SQL; the two
   * change together. Returns the ids that moved, and throws when it fails.
   *
   * Called only by `memoryIndex.demote`; a test greps for any other caller.
   */
  async updateTierWhereDemotable(characterId: string, planned: readonly PlannedTierRow[]): Promise<string[]> {
    return this.safeWrite(
      async () => {
        if (planned.length === 0) return [];
        const moved = unitOfWork('main', 'Memory demotion', ({ db }) => db.prepare(
          `UPDATE "memories" SET "tier" = 'cold', "updatedAt" = ?
             FROM json_each(?) AS "planned"
            WHERE "memories"."id" = json_extract("planned"."value", '$.id')
              AND "memories"."characterId" = ?
              AND "memories"."source" = 'AUTO'
              AND COALESCE("memories"."keystone", 0) = 0
              AND ${HOT_TIER_SQL}
              AND COALESCE("memories"."reinforcementCount", 1) <= json_extract("planned"."value", '$.reinforcementCount')
          RETURNING "id"`,
        ).all(this.getCurrentTimestamp(), JSON.stringify(planned), characterId) as Array<{ id: string }>);
        logger.debug('Demoted memories under the cap', { characterId, planned: planned.length, moved: moved.length });
        return moved.map((row) => row.id);
      },
      'Error demoting memories under the cap',
      { characterId, count: planned.length },
    );
  }

  /**
   * What the tier rules ask of a character's rows, read raw: for a write that
   * checks its plan against the rows as they stand. Ids with no row are left
   * out. No fallback: a failed read is not "no such rows".
   */
  async findTierRowsByIds(characterId: string, ids: readonly string[]): Promise<StoredTierRow[]> {
    return this.safeQuery(
      async () => {
        if (ids.length === 0) return [];
        const list = sqlInList(ids);
        const rows = await rawQuery<StoredTierRow[]>(
          `SELECT id, tier, source, supersededById, supersededAt, updatedAt, reinforcementCount
             FROM memories
            WHERE id IN ${list.sql} AND characterId = ?`,
          [...list.params, characterId],
        );
        logger.debug('Read the tiers of memories as stored', { characterId, asked: ids.length, found: rows.length });
        return rows;
      },
      'Error reading the tiers of memories',
      { characterId, count: ids.length },
    );
  }

  /**
   * Stamp `consolidatedAt` on rows the consolidator looked at but did not
   * fold (cluster too small), so they are not re-scanned every run. Looking
   * is not an edit, so `updatedAt` is left alone.
   */
  async markConsidered(characterId: string, memoryIds: string[], when: string): Promise<number> {
    return this.safeQuery(
      async () => {
        if (memoryIds.length === 0) return 0;
        const changed = await this.stampWithoutTouch(characterId, memoryIds, { consolidatedAt: when });
        logger.debug('Marked memories considered', { characterId, requested: memoryIds.length, changed });
        return changed;
      },
      'Error marking memories considered',
      { characterId, count: memoryIds.length },
      0,
    );
  }

  /**
   * Set bookkeeping fields on a character's rows without moving `updatedAt`:
   * the base `updateMany` stamps it, which would make "Updated Date" mean
   * "last recalled" or "last looked at by the consolidator". One statement
   * however many ids (`sqlInList` bounds the `$in`). Returns rows changed.
   */
  private async stampWithoutTouch(
    characterId: string,
    memoryIds: readonly string[],
    fields: Pick<Partial<Memory>, 'lastAccessedAt' | 'consolidatedAt'>,
  ): Promise<number> {
    const collection = await this.getCollection();
    const result = await collection.updateMany(
      { characterId, id: { $in: [...memoryIds] } } as TypedQueryFilter<Memory>,
      { $set: fields },
    );
    return result.modifiedCount;
  }

  /**
   * The given holders' digests whose `consolidatedFrom` names any of
   * `memberIds` — the delete chokepoint's digest scan. Scoped by holder (a
   * digest and its members share one), running one statement per holder
   * whatever the number of members. It gives the event loop no turn between
   * holders: `retireMemories` deletes by what this reads, and another writer in
   * that turn could give a digest a living member, or add a digest that names a
   * doomed row, after its holder was read. A row whose stored list is not valid
   * JSON is not returned; a list that is valid JSON but not an array still
   * comes back as null, which is not "no members". No fallback: a failed read
   * throws. Rows carry `id`, `characterId` and `consolidatedFrom` only.
   */
  async findDigestsContainingMembers(
    characterIds: readonly string[],
    memberIds: readonly string[],
  ): Promise<DigestMembersRow[]> {
    return this.safeQuery(
      async () => {
        const holders = Array.from(new Set(characterIds));
        const members = Array.from(new Set(memberIds));
        if (holders.length === 0 || members.length === 0) return [];
        const memberList = sqlInList(members);
        const found: DigestMembersRow[] = [];
        // No event-loop turn between holders: see the doc comment.
        for (const holder of holders) {
          const rows = await rawQuery<Array<{ id: string; characterId: string; consolidatedFrom: string | null }>>(
            `SELECT id, characterId, consolidatedFrom FROM memories
              WHERE characterId = ?
                AND consolidatedFrom IS NOT NULL
                AND consolidatedFrom <> '[]'
                AND json_valid(consolidatedFrom)
                AND EXISTS (
                      SELECT 1 FROM json_each(memories.consolidatedFrom)
                       WHERE value IN ${memberList.sql}
                    )`,
            [holder, ...memberList.params],
          );
          for (const row of rows) {
            found.push({
              id: row.id,
              characterId: row.characterId,
              consolidatedFrom: readStoredIdList(row.consolidatedFrom),
            });
          }
        }
        logger.debug('Found digests naming doomed members', {
          holders: holders.length,
          members: members.length,
          digests: found.length,
        });
        return found;
      },
      'Error finding digests containing members',
      { characters: characterIds.length, members: memberIds.length },
    );
  }

  /**
   * Links that name a memory row which no longer exists — the graph repair's
   * scan (`lib/memory/repair.ts`, `quilltap memories validate --repair`). One
   * pass per link column, each a `NOT EXISTS` against the whole table, since a
   * link may legitimately cross holders. Optionally scoped to the given
   * holders' rows. Read-only.
   */
  async findDanglingLinks(characterIds?: readonly string[]): Promise<DanglingMemoryLinks> {
    return this.safeQuery(
      async () => {
        const scoped = characterIds ? Array.from(new Set(characterIds)) : null;
        const out: DanglingMemoryLinks = { related: [], consolidatedFrom: [], supersededBy: [] };
        if (scoped && scoped.length === 0) return out;
        const holderList = scoped ? sqlInList(scoped) : null;
        const holder = holderList ? `AND m.characterId IN ${holderList.sql}` : '';
        const params = holderList?.params ?? [];
        for (const column of ['relatedMemoryIds', 'consolidatedFrom'] as const) {
          const rows = await rawQuery<Array<{ id: string; characterId: string; target: string; listLength: number }>>(
            `SELECT m.id AS id, m.characterId AS characterId, j.value AS target,
                    json_array_length(m.${column}) AS listLength
               FROM memories m, json_each(m.${column}) j
              WHERE m.${column} IS NOT NULL
                AND m.${column} <> '[]'
                AND json_valid(m.${column})
                ${holder}
                AND NOT EXISTS (SELECT 1 FROM memories t WHERE t.id = j.value)`,
            params,
          );
          if (column === 'relatedMemoryIds') {
            out.related.push(...rows.map(({ id, characterId, target }) => ({ id, characterId, target })));
          } else {
            out.consolidatedFrom.push(...rows.map(({ id, characterId, target, listLength }) => ({ id, characterId, target, memberCount: listLength })));
          }
        }
        const superseded = await rawQuery<Array<{ id: string; characterId: string; target: string; tier: string | null }>>(
          `SELECT m.id AS id, m.characterId AS characterId, m.supersededById AS target, m.tier AS tier
             FROM memories m
            WHERE m.supersededById IS NOT NULL
              ${holder}
              AND NOT EXISTS (SELECT 1 FROM memories t WHERE t.id = m.supersededById)`,
          params,
        );
        out.supersededBy.push(
          ...superseded.map((r) => ({ ...r, tier: (r.tier === 'cold' ? 'cold' : 'hot') as MemoryTier })),
        );
        logger.debug('Scanned for dangling memory links', {
          holders: scoped ? scoped.length : 'all',
          related: out.related.length,
          consolidatedFrom: out.consolidatedFrom.length,
          supersededBy: out.supersededBy.length,
        });
        return out;
      },
      // No fallback: a scan that failed must not read as a clean graph.
      'Error scanning for dangling memory links',
      { characters: characterIds?.length ?? 'all' },
    );
  }

  /**
   * Ids (with holder) of the given holders' rows whose `supersededById` names
   * one of `digestIds` — the members a deleted digest leaves behind. Backed by
   * `idx_memories_supersededById`.
   */
  async findIdsSupersededByAny(
    characterIds: readonly string[],
    digestIds: readonly string[],
  ): Promise<Array<{ id: string; characterId: string }>> {
    return this.safeQuery(
      async () => {
        const holders = Array.from(new Set(characterIds));
        if (holders.length === 0 || digestIds.length === 0) return [];
        const digests = sqlInList(Array.from(new Set(digestIds)));
        const holderList = sqlInList(holders);
        return await rawQuery<Array<{ id: string; characterId: string }>>(
          `SELECT id, characterId FROM memories
            WHERE supersededById IN ${digests.sql}
              AND characterId IN ${holderList.sql}`,
          [...digests.params, ...holderList.params],
        );
      },
      'Error finding members superseded by digests',
      { characters: characterIds.length, digests: digestIds.length },
    );
  }

  /**
   * Remove `memberIds` from one digest's `consolidatedFrom`, in SQL against
   * the row as it stands at write time. A delta, not a whole-array write: in
   * the job child two deletes from one digest each buffer only their own
   * removal, and the parent's replay applies both — a whole-array write built
   * from the child's snapshot would let the second resurrect the first's
   * member (review of bug 225). One transaction, through the same delta
   * helper as {@link addConsolidatedMembers}; nothing is written when none of
   * `memberIds` is listed. Returns 1 when the list changed, else 0 (0 in the
   * job child, where the write is buffered).
   */
  async removeConsolidatedMembers(
    characterId: string,
    digestId: string,
    memberIds: readonly string[],
  ): Promise<number> {
    return this.safeQuery(
      async () => {
        if (memberIds.length === 0) return 0;
        const result = this.mutateIdList('consolidatedFrom', characterId, digestId, 'remove', memberIds, 'Digest member removal');
        const changed = result?.changed ? 1 : 0;
        logger.debug('Removed members from digest', { characterId, digestId, members: result?.requested ?? 0, changed });
        return changed;
      },
      'Error removing members from digest',
      { characterId, digestId, count: memberIds.length },
      0,
    );
  }

  /**
   * Add `memberIds` to one digest's `consolidatedFrom`, against the row as it
   * stands at write time — the delta twin of {@link removeConsolidatedMembers}.
   * Ids already listed, and the digest's own id, are skipped; order is kept.
   * Consolidation's writer (`lib/memory/admission/consolidation-writes.ts`)
   * is the caller: a whole-array write built from the run's snapshot would put
   * back a member `retireMemories` took out since the read (A9). Returns the
   * list as written, or null when the row is missing.
   */
  async addConsolidatedMembers(
    characterId: string,
    digestId: string,
    memberIds: readonly string[],
  ): Promise<string[] | null> {
    return this.safeWrite(
      async () => {
        const result = this.mutateIdList('consolidatedFrom', characterId, digestId, 'add', memberIds, 'Digest member add');
        if (!result) {
          logger.warn('Digest not found for member add', { digestId, characterId });
          return null;
        }
        logger.debug('Added members to digest', { characterId, digestId, requested: result.requested, changed: result.changed });
        return result.list;
      },
      'Error adding members to digest',
      { characterId, digestId, count: memberIds.length },
    );
  }

  /**
   * One holder's rows whose `relatedMemoryIds` name any of `ids`, read at the
   * moment of asking — consolidation re-aims these links at the digest that
   * superseded their target, so a link admission added after the run's corpus
   * read is re-aimed too (A9). Read-only.
   */
  async findIdsLinkingTo(
    characterId: string,
    ids: readonly string[],
  ): Promise<Array<{ id: string; relatedMemoryIds: string[] }>> {
    return this.safeQuery(
      async () => {
        const targets = Array.from(new Set(ids));
        if (targets.length === 0) return [];
        const list = sqlInList(targets);
        const rows = await rawQuery<Array<{ id: string; relatedMemoryIds: string | null }>>(
          `SELECT m.id AS id, m.relatedMemoryIds AS relatedMemoryIds
             FROM memories m
            WHERE m.characterId = ?
              AND m.relatedMemoryIds IS NOT NULL
              AND m.relatedMemoryIds <> '[]'
              AND json_valid(m.relatedMemoryIds)
              AND EXISTS (
                    SELECT 1 FROM json_each(m.relatedMemoryIds)
                     WHERE value IN ${list.sql}
                  )`,
          [characterId, ...list.params],
        );
        return rows.map((row) => ({ id: row.id, relatedMemoryIds: parseJsonIdList(row.relatedMemoryIds) }));
      },
      'Error finding rows linking to memories',
      { characterId, count: ids.length },
      [],
    );
  }

  /**
   * Holder and subject of every digest (`source = 'CONSOLIDATED'`) among
   * `ids`. Read before such rows are deleted, so the Commonplace mirror of
   * their buckets can be refreshed once the delete has committed.
   */
  async findDigestSubjectsByIds(
    ids: readonly string[],
  ): Promise<Array<{ id: string; characterId: string; aboutCharacterId: string | null }>> {
    return this.safeQuery(
      async () => {
        const unique = Array.from(new Set(ids));
        if (unique.length === 0) return [];
        const list = sqlInList(unique);
        return await rawQuery<Array<{ id: string; characterId: string; aboutCharacterId: string | null }>>(
          `SELECT id, characterId, aboutCharacterId FROM memories
            WHERE source = 'CONSOLIDATED' AND id IN ${list.sql}`,
          list.params,
        );
      },
      'Error finding digest subjects',
      { count: ids.length },
      [],
    );
  }

  /**
   * Every holder and digest subject in the instance: the buckets a Commonplace
   * mirror file stands for. Cold digests count, so a bucket left with none hot
   * is still visited. Throws on a failed read — an empty answer would read as
   * "no digests".
   */
  async findDigestBuckets(): Promise<Array<{ characterId: string; aboutCharacterId: string }>> {
    return this.safeQuery(
      async () =>
        rawQuery<Array<{ characterId: string; aboutCharacterId: string }>>(
          `SELECT DISTINCT characterId, aboutCharacterId FROM memories
            WHERE source = 'CONSOLIDATED' AND aboutCharacterId IS NOT NULL`,
          [],
        ),
      'Error finding digest buckets',
    );
  }

  /**
   * Count memories created for a character at or after the given ISO timestamp.
   * Used by the extraction rate-limiter.
   * @param characterId The character ID
   * @param since ISO-8601 timestamp; memories with createdAt >= since are counted
   * @returns Promise<number> Number of matching memories
   */
  async countCreatedSince(characterId: string, since: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.count({
          characterId,
          createdAt: { $gte: since },
        } as TypedQueryFilter<Memory>);
        return count;
      },
      'Error counting memories created since timestamp',
      { characterId, since },
      0
    );
  }

  /**
   * Count memories that are missing an embedding, optionally filtered by character.
   * A memory is "missing" if its embedding column is null (the BLOB either
   * never landed because the pre-PR-2 keyword-fallback gate wrote the row
   * without one, or a subsequent re-embed failed).
   */
  async countWithoutEmbedding(characterId?: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const filter: TypedQueryFilter<Memory> = characterId
          ? { characterId, embedding: null } as TypedQueryFilter<Memory>
          : { embedding: null } as TypedQueryFilter<Memory>;
        return await this.count(filter);
      },
      'Error counting memories without embedding',
      { characterId },
      0
    );
  }

  /**
   * Find memory IDs that are missing an embedding, optionally filtered by
   * character. Returns at most `limit` IDs per call so the caller can batch
   * the backfill through the background-job queue without overwhelming it.
   */
  async findIdsWithoutEmbedding(options: { characterId?: string; limit?: number } = {}): Promise<Array<{ id: string; characterId: string }>> {
    return this.safeQuery(
      async () => {
        // Two columns only: a backfill batch is up to a few thousand rows, and
        // hydrating each whole row to read its id was most of the cost.
        const params: unknown[] = [];
        let where = 'embedding IS NULL';
        if (options.characterId) {
          where += ' AND characterId = ?';
          params.push(options.characterId);
        }
        params.push(options.limit ?? 500);
        return await rawQuery<Array<{ id: string; characterId: string }>>(
          `SELECT id, characterId FROM memories WHERE ${where} ORDER BY createdAt DESC LIMIT ?`,
          params,
        );
      },
      'Error finding memories without embedding',
      { characterId: options.characterId, limit: options.limit },
      []
    );
  }


  /**
   * Find memories that a character has about another character
   * @param characterId The character who owns the memory
   * @param aboutCharacterId The character the memory is about
   * @returns Promise<Memory[]> Array of memories about the other character
   */
  async findByCharacterAboutCharacter(
    characterId: string,
    aboutCharacterId: string
  ): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter(
          { characterId, aboutCharacterId },
          {
            // reinforcedImportance, the value every importance filter reads.
            sort: { reinforcedImportance: -1, createdAt: -1 },
          }
        );
        return memories;
      },
      'Error finding memories about character',
      { characterId, aboutCharacterId },
      []
    );
  }

  /**
   * Find memories a character has about any of the specified characters,
   * capped per about-character via a window function so SQLite ranks and
   * truncates each partition before returning rows.
   *
   * Sort key approximates salience (`lib/memory/scoring`):
   * {@link BEST_FIRST_ORDER_SQL}, so a recently-reinforced memory beats a
   * stale one of equal score and a full tie resolves by id.
   *
   * The caller (context-manager) sizes `limitPerCharacter` from the
   * inter-character whisper budget plus a buffer; any further re-ranking by
   * salience happens in JS over this much smaller set.
   */
  async findByCharacterAboutCharacters(
    characterId: string,
    aboutCharacterIds: string[],
    limitPerCharacter: number
  ): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        if (aboutCharacterIds.length === 0 || limitPerCharacter <= 0) {
          return [];
        }

        const list = sqlInList(aboutCharacterIds);
        const sql = `
          WITH ranked AS (
            SELECT *,
              ROW_NUMBER() OVER (
                PARTITION BY aboutCharacterId
                ORDER BY ${BEST_FIRST_ORDER_SQL}
              ) AS rn
            FROM memories
            WHERE characterId = ?
              AND aboutCharacterId IN ${list.sql}
              AND ${HOT_TIER_SQL}
          )
          SELECT * FROM ranked WHERE rn <= ?
        `;
        const params: unknown[] = [characterId, ...list.params, limitPerCharacter];

        const rows = await rawQuery<Record<string, unknown>[]>(sql, params);

        // rn is a synthetic column; strip it before validation
        for (const row of rows) delete row.rn;
        return this.hydrateRawRows(rows, 'partition fetch');
      },
      'Error finding memories about characters',
      { characterId, aboutCharacterCount: aboutCharacterIds.length, limitPerCharacter },
      []
    );
  }

  /**
   * Find all memories associated with a specific chat
   * @param chatId The chat ID
   * @returns Promise<Memory[]> Array of memories associated with the chat
   */
  async findByChatId(chatId: string): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter({ chatId });
        return memories;
      },
      'Error finding memories by chat ID',
      { chatId },
      []
    );
  }

  /**
   * Every memory a chat sourced, read raw: a row that does not validate is
   * there too, which {@link findByChatId} leaves out. For what retires a
   * chat's memories, or keeps some of them back. No fallback: a failed read
   * throws, since "no memories" would be acted on.
   */
  async findStoredRowsByChatId(chatId: string): Promise<StoredChatMemory[]> {
    return this.safeQuery(
      async () => {
        type Row = Omit<StoredChatMemory, 'keywords' | 'relatedMemoryIds'>
          & { keywords: string | null; relatedMemoryIds: string | null };
        const rows = await rawQuery<Row[]>(
          `SELECT id, characterId, kind, source, sceneCloseId, sourceMessageId, keywords, relatedMemoryIds
             FROM memories
            WHERE chatId = ?`,
          [chatId],
        );
        logger.debug('Read a chat\'s memories as stored', { chatId, rows: rows.length });
        return rows.map((row) => ({
          ...row,
          keywords: readStoredIdList(row.keywords),
          relatedMemoryIds: readStoredIdList(row.relatedMemoryIds),
        }));
      },
      'Error reading a chat\'s memories as stored',
      { chatId },
    );
  }

  /**
   * The id of every memory a character holds, from the columns alone: a row that
   * does not validate is there too, which {@link findByCharacterId} leaves out.
   * For the delete of the character, which leaves none behind.
   *
   * @throws when they cannot be read, since "no memories" would be acted on
   */
  async findStoredIdsByCharacterId(characterId: string): Promise<string[]> {
    return this.safeQuery(
      async () => {
        const rows = await rawQuery<Array<{ id: string }>>('SELECT id FROM memories WHERE characterId = ?', [characterId]);
        logger.debug('Read the ids of a character\'s memories as stored', { characterId, rows: rows.length });
        return rows.map(({ id }) => id);
      },
      'Error reading the ids of a character\'s memories as stored',
      { characterId },
    );
  }

  /**
   * Which character holds each of these memory ids, read raw so a damaged row
   * still counts as here and its id as taken. No fallback: a failed read
   * throws, since "not here" would let an import add a duplicate.
   */
  async findHoldersByIds(ids: readonly string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    return this.safeQuery(
      async () => {
        const list = sqlInList(ids);
        const rows = await rawQuery<Array<{ id: string; characterId: string }>>(
          `SELECT id, characterId FROM memories WHERE id IN ${list.sql}`,
          list.params,
        );
        logger.debug('Read memory holders by ids', { asked: ids.length, found: rows.length });
        return new Map(rows.map((row) => [row.id, row.characterId]));
      },
      'Error reading memory holders by ids',
      { count: ids.length },
    );
  }

  /**
   * Find all memories associated with a specific source message
   * @param sourceMessageId The source message ID
   * @returns Promise<Memory[]> Array of memories created from the message
   */
  async findBySourceMessageId(sourceMessageId: string): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter({ sourceMessageId });
        return memories;
      },
      'Error finding memories by source message ID',
      { sourceMessageId },
      []
    );
  }

  /**
   * Find a character's memories whose sourceMessageId is any of the given
   * message IDs. Used by the fold-time episode pass to link a consolidated
   * episode to the per-turn fragment memories from the same window.
   */
  async findByCharacterAndSourceMessageIds(
    characterId: string,
    sourceMessageIds: string[],
  ): Promise<Memory[]> {
    if (sourceMessageIds.length === 0) return [];
    return this.safeQuery(
      async () => {
        const memories = await this.findByFilter({
          characterId,
          sourceMessageId: { $in: sourceMessageIds },
        } as TypedQueryFilter<Memory>);
        return memories;
      },
      'Error finding memories by character and source message IDs',
      { characterId, count: sourceMessageIds.length },
      []
    );
  }

  /**
   * Every memory stamped with any of these messages, in one query and read
   * raw, as {@link findStoredRowsByChatId} reads: a row that does not validate
   * is there too. For what counts or retires the memories of a line. No
   * fallback: a failed read throws, since "no memories" would be acted on.
   */
  async findBySourceMessageIds(sourceMessageIds: readonly string[]): Promise<StoredLineMemory[]> {
    if (sourceMessageIds.length === 0) return [];
    return this.safeQuery(
      async () => {
        type Row = Omit<StoredLineMemory, 'keywords' | 'keystone'> & { keywords: string | null; keystone: number | null };
        const list = sqlInList(sourceMessageIds);
        const rows = await rawQuery<Row[]>(
          `SELECT id, characterId, kind, source, tier, sceneCloseId, sourceMessageId, keywords, keystone
             FROM memories
            WHERE sourceMessageId IN ${list.sql}`,
          list.params,
        );
        logger.debug('Read the memories stamped with messages as stored', { messages: sourceMessageIds.length, rows: rows.length });
        return rows.map((row) => ({ ...row, keywords: readStoredIdList(row.keywords), keystone: !!row.keystone }));
      },
      'Error reading the memories stamped with messages as stored',
      { count: sourceMessageIds.length },
    );
  }

  /**
   * Count memories associated with a specific chat
   * @param chatId The chat ID
   * @returns Promise<number> Number of memories for the chat
   */
  async countByChatId(chatId: string): Promise<number> {
    return this.safeQuery(
      async () => {
        const count = await this.count({ chatId });
        return count;
      },
      'Error counting memories for chat',
      { chatId },
      0
    );
  }

  /**
   * Count memories per chat in bulk for a set of chat IDs. Single GROUP BY
   * query — used by chat-list enrichment to avoid N+1 `countByChatId` calls.
   * Chats with zero memories are absent from the returned map.
   */
  async countByChatIds(chatIds: string[]): Promise<Map<string, number>> {
    return this.safeQuery(
      async () => {
        if (chatIds.length === 0) return new Map<string, number>();
        const list = sqlInList(chatIds);
        const sql = `
          SELECT chatId, COUNT(*) AS count
          FROM memories
          WHERE chatId IN ${list.sql}
          GROUP BY chatId
        `;
        const rows = await rawQuery<Array<{ chatId: string; count: number | bigint }>>(sql, list.params);
        return new Map(rows.map((r) => [r.chatId, Number(r.count)]));
      },
      'Error counting memories for chats',
      { chatIdCount: chatIds.length },
      new Map<string, number>()
    );
  }

  /**
   * Find every distinct, non-null chatId currently referenced by any memory.
   *
   * Used by the regenerate-all fan-out to spot orphan memories whose chat
   * has been deleted — much cheaper than walking each character's memories
   * individually on instances with tens of thousands of rows.
   */
  async findDistinctChatIds(): Promise<string[]> {
    return this.safeQuery(
      async () => {
        const rows = (await rawQuery<Array<{ chatId: string | null }>>(
          'SELECT DISTINCT chatId FROM memories WHERE chatId IS NOT NULL'
        )) ?? [];
        return rows
          .map((r) => r.chatId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
      },
      'Error listing distinct memory chatIds',
      {},
      []
    );
  }

  /**
   * Every memory of a character, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfCharacter(characterId: string): Promise<EveryRow<Memory>> {
    return this.readEveryWhere({ characterId } as TypedQueryFilter<Memory>);
  }

  /**
   * Every memory of a chat, whoever holds it, and the ones that had to be left out.
   *
   * @throws RepositoryReadError
   */
  async readEveryOfChat(chatId: string): Promise<EveryRow<Memory>> {
    return this.readEveryWhere({ chatId } as TypedQueryFilter<Memory>);
  }

  /**
   * Find every distinct characterId that owns at least one memory. A read that
   * fails throws: every caller walks the memories by this list, and would take
   * an empty one for an instance without any.
   *
   * Used by the reindex-all fan-out instead of the characters repository:
   * `characters.findAll` silently DROPS characters whose vault
   * is unavailable, which would leave those characters' memories permanently
   * un-re-embedded after a profile switch. Memories are the ground truth for
   * "who needs re-embedding".
   */
  async findDistinctCharacterIds(): Promise<string[]> {
    return this.safeQuery(
      async () => {
        const rows = (await rawQuery<Array<{ characterId: string | null }>>(
          'SELECT DISTINCT characterId FROM memories WHERE characterId IS NOT NULL'
        )) ?? [];
        return rows
          .map((r) => r.characterId)
          .filter((id): id is string => typeof id === 'string' && id.length > 0);
      },
      'Error listing distinct memory characterIds',
    );
  }

  // ============================================================================
  // SEARCH AND REPLACE OPERATIONS
  // ============================================================================

  /**
   * Every memory, or a throw when the read fails — never `[]` for a table that
   * could not be read. Search & Replace's read when the term has no prefilter.
   *
   * @throws whatever the underlying query threw
   */
  async findAllOrThrow(): Promise<Memory[]> {
    const memories = await this._findAllOrThrow();
    logger.debug('Read every memory (strict)', { found: memories.length });
    return memories;
  }

  /**
   * Find memories containing specific text in content, summary or a keyword —
   * search and replace's read, for both its preview and its execution. A
   * literal substring (#192) matched by LIKE, which folds ASCII case, so this
   * is a prefilter: the replacement is case-sensitive, and the caller counts
   * and rewrites only the rows `planMemoryReplacement` changes.
   *
   * Rethrows: a failed read must not look like "no memory holds the term",
   * which would end a replace having silently skipped every memory.
   * @param characterId Optional character ID filter
   * @param chatId Optional chat ID filter
   * @param searchText Text to search for
   * @returns Array of memories containing the text
   */
  async findMemoriesWithText(
    characterId: string | null,
    chatId: string | null,
    searchText: string
  ): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        if (searchText.length > MAX_SEARCH_QUERY_LENGTH) {
          logger.warn('Search text exceeds maximum length', {
            characterId,
            queryLength: searchText.length,
            maxLength: MAX_SEARCH_QUERY_LENGTH,
          });
          return [];
        }
        const filter: TypedQueryFilter<Memory> = {
          $or: [
            { content: { $contains: searchText } },
            { summary: { $contains: searchText } },
            { keywords: { $contains: searchText } },
          ],
        };

        if (characterId) filter.characterId = characterId;
        if (chatId) filter.chatId = chatId;

        // Strict: the lenient finder answers [] on a failed read.
        const memories = await this.findByFilterOrThrow(filter);
        logger.debug('Found memories containing text', { characterId, chatId, found: memories.length });
        return memories;
      },
      'Error finding memories with text',
      { characterId, chatId }
    );
  }

  /**
   * Text search in memory content and summary for memories about a specific character
   * @param characterId The character who owns the memories
   * @param aboutCharacterId The character the memories are about
   * @param query Search query string
   * @returns Promise<Memory[]> Array of memories matching the search query
   */
  async searchByContentAboutCharacter(
    characterId: string,
    aboutCharacterId: string,
    query: string
  ): Promise<Memory[]> {
    return this.safeQuery(
      async () => {
        // Literal substring, ASCII case-insensitive (#192).
        const memories = await this.findByFilter({
          characterId,
          aboutCharacterId,
          $or: [{ content: { $contains: query } }, { summary: { $contains: query } }],
        });
        return memories;
      },
      'Error searching memories about character by content',
      { characterId, aboutCharacterId, queryLength: query.length },
      []
    );
  }
}
