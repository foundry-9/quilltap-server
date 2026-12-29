/**
 * The two repairs of a memory's event date (`occurredAt`).
 *
 * @module migrations/lib/row-repairs/memory-dates
 */

import { zonedDayBoundsIso } from '@/lib/memory/time/calendar';
import { replaceRow, type FileRow, type RowRepair } from './types';

const DAY_MS = 24 * 60 * 60 * 1000;

const isUtcMidnight = (value: unknown): boolean => {
  const ms = typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(ms) && ms % DAY_MS === 0;
};

/** Local midnight of `occurredAt`'s UTC date, or null when it is not a UTC midnight. */
export function rezonedValue(occurredAt: string, timeZone: string): string | null {
  if (!isUtcMidnight(occurredAt)) return null;
  const date = new Date(Date.parse(occurredAt)).toISOString().slice(0, 10);
  const local = zonedDayBoundsIso(date, timeZone)?.from ?? null;
  return local && local !== occurredAt ? local : null;
}

/**
 * A day ("July 14") that was stamped at UTC midnight, which west of Greenwich is
 * the evening before: stamped at midnight of the same day in the instance's zone.
 */
export const rezoneMemoryDates: RowRepair = {
  id: 'rezone-legacy-memory-occurred-at-v1',
  since: '4.10.0',
  what: 'put the dates of memories in this instance\'s time zone',
  async onFile({ memories = [], timeZone }) {
    if (!memories.some((memory) => isUtcMidnight(memory?.occurredAt))) return { changed: 0, skipped: 0 };
    const zone = await timeZone();
    let changed = 0;
    memories.forEach((memory, index) => {
      if (!isUtcMidnight(memory?.occurredAt)) return;
      const occurredAt = rezonedValue(memory.occurredAt as string, zone);
      if (!occurredAt) return;
      replaceRow(memories, index, { occurredAt });
      changed += 1;
    });
    return { changed, skipped: 0 };
  },
};

/** A memory the 4.9 upgrade may have dated by the moment it was written, although it came from a line. */
const isDatedByItsWriting = (memory: FileRow | null): memory is FileRow & { sourceMessageId: string } =>
  typeof memory?.occurredAt === 'string' && memory.occurredAt === memory.createdAt && typeof memory.sourceMessageId === 'string';

/** Give each memory still dated by its writing the date of its line, where `saidAt` has one. */
function redateFrom(memories: FileRow[], saidAt: ReadonlyMap<string, string>): number {
  let changed = 0;
  memories.forEach((memory, index) => {
    if (!isDatedByItsWriting(memory)) return;
    const occurredAt = saidAt.get(memory.sourceMessageId);
    if (!occurredAt || occurredAt === memory.occurredAt) return;
    replaceRow(memories, index, { occurredAt });
    changed += 1;
  });
  return changed;
}

/**
 * A memory dated by the moment it was written takes the date of the line it came
 * from: the file's own, or else the one this instance holds under that id. When
 * neither has the line, nothing can say, and the memory is left.
 */
export const redateMemoriesFromSource: RowRepair = {
  id: 'repair-memory-occurred-at-from-source-v1',
  since: '4.20.0',
  what: 'date memories by the messages they came from',
  async onFile({ memories = [], chats = [], messageDates }) {
    const wanted = new Set(memories.filter(isDatedByItsWriting).map((memory) => memory.sourceMessageId));
    if (wanted.size === 0) return { changed: 0, skipped: 0 };
    const saidAt = new Map<string, string>();
    for (const chat of chats) {
      const messages = Array.isArray(chat?.messages) ? (chat.messages as Array<FileRow | null>) : [];
      for (const message of messages) {
        if (typeof message?.id !== 'string' || typeof message.createdAt !== 'string') continue;
        if (wanted.has(message.id)) saidAt.set(message.id, message.createdAt);
      }
    }
    // The file's first, so that they are kept when the lines here cannot be read.
    const changed = redateFrom(memories, saidAt);
    const notInFile = [...wanted].filter((id) => !saidAt.has(id));
    if (notInFile.length === 0) return { changed, skipped: 0 };
    return { changed: changed + redateFrom(memories, await messageDates(notInFile)), skipped: 0 };
  },
};
