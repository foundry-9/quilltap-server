/**
 * How many rows of a table carry each of some tags, counted in SQL over the
 * `tags` column alone.
 *
 * @module database/repositories/tag-counts
 */

import { logger } from '@/lib/logger';
import { rawQuery } from '../manager';
import { sqlInList } from '../backends/sqlite/in-list';
import { safeQuery } from './safe-query';

/**
 * The rows of `table` that carry each tag, in one statement. A row that names
 * a tag twice counts once, one whose list does not parse counts for none, and
 * a tag nothing carries is absent from the map (read it as 0). `where`
 * narrows the rows, over the alias `t`.
 *
 * @throws whatever the underlying query threw: a count that could not be read
 *   is not zero
 */
export async function countRowsByTagIds(
  table: 'chats' | 'characters',
  tagIds: readonly string[],
  where?: { sql: string; params: readonly unknown[] },
): Promise<Map<string, number>> {
  if (tagIds.length === 0) return new Map();
  return safeQuery(async () => {
    const wanted = sqlInList([...new Set(tagIds)]);
    const rows = await rawQuery<Array<{ tagId: string; total: number | bigint }>>(
      `SELECT carried."tagId" AS tagId, COUNT(*) AS total
         FROM (SELECT DISTINCT t."id" AS id, tag.value AS tagId
                 FROM "${table}" AS t,
                      json_each(CASE WHEN json_valid(t."tags") THEN t."tags" ELSE '[]' END) AS tag
                WHERE tag.value IN ${wanted.sql}${where ? ` AND (${where.sql})` : ''}) AS carried
        GROUP BY carried."tagId"`,
      [...wanted.params, ...(where?.params ?? [])],
    );
    logger.debug('Counted rows by tag', { table, asked: tagIds.length, carried: rows.length });
    return new Map(rows.map((row) => [row.tagId, Number(row.total)]));
  }, 'Failed to count rows by tag', { table, tagCount: tagIds.length });
}
