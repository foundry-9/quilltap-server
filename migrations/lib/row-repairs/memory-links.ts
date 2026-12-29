/**
 * A link between two of a holder's memories is named by both.
 *
 * @module migrations/lib/row-repairs/memory-links
 */

import { replaceRow, type RowRepair } from './types';

/**
 * For each row, the ids it must gain so every same-holder link it is named in
 * is two-way. Pure. Order of the additions follows the order the naming rows
 * were given.
 */
export function missingReverseLinks(rows: ReadonlyArray<{ id: string; characterId: string; links: readonly string[] }>): Map<string, string[]> {
  const byId = new Map(rows.map((r) => [r.id, { characterId: r.characterId, links: new Set(r.links) }]));
  const additions = new Map<string, string[]>();
  for (const row of rows) {
    for (const target of row.links) {
      if (target === row.id) continue;
      const other = byId.get(target);
      if (!other || other.characterId !== row.characterId || other.links.has(row.id)) continue;
      const list = additions.get(target) ?? [];
      if (!list.includes(row.id)) list.push(row.id);
      additions.set(target, list);
    }
  }
  return additions;
}

const idsIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];

export const symmetrizeMemoryLinks: RowRepair = {
  id: 'symmetrize-memory-links-v1',
  since: '4.13.0',
  what: 'make the links between memories two-way',
  onFile({ memories = [] }) {
    const additions = missingReverseLinks(memories.flatMap((memory) =>
      typeof memory?.id === 'string' && typeof memory.characterId === 'string'
        ? [{ id: memory.id, characterId: memory.characterId, links: idsIn(memory.relatedMemoryIds) }]
        : []));
    let changed = 0;
    if (additions.size > 0) {
      memories.forEach((memory, index) => {
        const added = typeof memory?.id === 'string' ? additions.get(memory.id) : undefined;
        if (!added) return;
        replaceRow(memories, index, { relatedMemoryIds: [...idsIn(memory.relatedMemoryIds), ...added] });
        changed += 1;
      });
    }
    return { changed, skipped: 0 };
  },
};
