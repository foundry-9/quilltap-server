/**
 * Decides whether an arriving imported memory is already held by its character.
 *
 * Reads what is here once, before the import writes its first memory:
 * 1. One query for the ids of all arriving memories (`findHoldersByIds`).
 * 2. At most one batched walk without vectors (`findTextInBatches`) per
 *    character that still has arriving memories unmatched by id.
 *
 * Nothing is written here. A failed read throws so the caller never mistakes
 * "could not look" for "not here".
 *
 * @module import/quilltap-import/held-memory
 */

import { randomUUID } from 'crypto';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import { embeddedTextHash } from '@/lib/database/embedded-text-hash';
import { UUIDSchema } from '@/lib/schemas/common.types';
import { forEachRow } from '@/lib/utils/for-each-row';

/** An arriving memory, with its references as they would be written here. */
export interface ArrivingMemory {
  id: string;
  characterId: string;
  content: string;
  summary: string;
  sourceMessageId: string | null;
  occurredAt: string | null;
}

export interface HeldMemoryOptions {
  /** Memories the caller is about to retire. They do not count as already here, by id or by text. Their ids are not free. */
  retiring?: ReadonlySet<string>;
}

/** Snapshot of what the arriving memories' characters already hold before the import writes. */
export interface HeldMemories {
  /** Every arriving id that already exists in `memories`, mapped to its holder's character id. */
  holdersById: ReadonlyMap<string, string>;
  /** Text key -> id of the first non-retiring row held by that character matching that key. */
  byTextKey: ReadonlyMap<string, string>;
  /** Memories the caller is about to retire; ignored when matching, though their ids stay taken. */
  retiring?: ReadonlySet<string>;
}

/**
 * Normalize `occurredAt` as a moment when it parses as a date, so equivalent
 * spellings (`...Z` and `....000Z`) compare equal. Absent, `undefined`, and
 * `null` normalize to `null`; a non-date string compares as its own text.
 */
function normalizeMoment(value: string | null | undefined): number | string | null {
  if (value == null) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : value;
}

/**
 * One exact key for both sides of the comparison: the holder plus `content`,
 * `summary`, `sourceMessageId` (as written here) and `occurredAt` (as a moment).
 */
function memoryTextKey(
  characterId: string,
  fields: {
    content: string;
    summary: string;
    sourceMessageId?: string | null;
    occurredAt?: string | null;
  },
): string {
  return embeddedTextHash(
    JSON.stringify([
      characterId,
      fields.content,
      fields.summary,
      fields.sourceMessageId ?? null,
      normalizeMoment(fields.occurredAt),
    ]),
  );
}

/** What the characters of these memories hold, read once, before any of them is written. */
export async function readHeldMemories(
  arriving: readonly ArrivingMemory[],
  memories: Pick<RepositoryContainer['memories'], 'findHoldersByIds' | 'findTextInBatches'>,
  options?: HeldMemoryOptions,
): Promise<HeldMemories> {
  const retiring = options?.retiring;
  const uniqueIds = Array.from(new Set(arriving.map((memory) => memory.id)));
  const holdersById = await memories.findHoldersByIds(uniqueIds);

  const wantedByCharacter = new Map<string, Set<string>>();
  for (const memory of arriving) {
    if (holdersById.get(memory.id) === memory.characterId && !retiring?.has(memory.id)) {
      continue;
    }
    let wanted = wantedByCharacter.get(memory.characterId);
    if (!wanted) {
      wanted = new Set();
      wantedByCharacter.set(memory.characterId, wanted);
    }
    wanted.add(memoryTextKey(memory.characterId, memory));
  }

  const byTextKey = new Map<string, string>();
  await forEachRow(wantedByCharacter, async ([characterId, wantedKeys]) => {
    await forEachRow(memories.findTextInBatches(characterId), (row) => {
      if (retiring?.has(row.id)) return;
      const key = memoryTextKey(characterId, row);
      if (wantedKeys.has(key) && !byTextKey.has(key)) {
        byTextKey.set(key, row.id);
      }
    });
  });

  return { holdersById, byTextKey, retiring };
}

/** The id of the memory here that this one already is, or null. */
export function findHeldMemory(arriving: ArrivingMemory, held: HeldMemories): string | null {
  if (held.holdersById.get(arriving.id) === arriving.characterId && !held.retiring?.has(arriving.id)) {
    return arriving.id;
  }
  return held.byTextKey.get(memoryTextKey(arriving.characterId, arriving)) ?? null;
}

/** The id to create an arriving memory under: its own when that is free, else a new one. */
export function idForArriving(sourceId: string, held: HeldMemories): string {
  if (UUIDSchema.safeParse(sourceId).success && !held.holdersById.has(sourceId)) {
    return sourceId;
  }
  return randomUUID();
}
