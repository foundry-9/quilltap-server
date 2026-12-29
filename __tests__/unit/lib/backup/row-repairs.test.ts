/**
 * Which repairs a file from an older version gets, and what the ones on its rows
 * do (`lib/backup/row-repairs.ts`, `migrations/lib/row-repairs/`).
 *
 * The first block was the test of `backupPredatesOtherTextPass`: which backups a
 * restore reads for text files that close themselves, those made before 5.0.6,
 * whose start-up made that pass once.
 */
import { fileLacksRepair, repairFileRows } from '@/lib/backup/row-repairs';
import { closeOtherTextFiles } from '@/migrations/lib/row-repairs/closed-files';
import { resetDefaultPrefill } from '@/migrations/lib/row-repairs/default-prefill';
import { redateMemoriesFromSource } from '@/migrations/lib/row-repairs/memory-dates';
import { ROW_REPAIRS, type FileRow, type FileRows } from '@/migrations/lib/row-repairs';

describe('the repair of text files that are not Markdown', () => {
  const reads = (appVersion: unknown) => fileLacksRepair(closeOtherTextFiles, { appVersion });

  it.each(['5.0.5', '5.0.0', '4.20.3', '5.0.6-bugfix.3', '5.0.6-dev.1'])('reads a backup made by %s', (version) => {
    expect(reads(version)).toBe(true);
  });

  it.each(['5.0.6', '5.0.7-bugfix.1', '5.0.7', '5.0.12', '5.1.0', '5.1.1-bugfix.2', '5.2.0-dev.1', '6.0.0'])('leaves a backup made by %s alone', (version) => {
    expect(reads(version)).toBe(false);
  });

  // main was at 5.1.0-dev.0 before the pass was written, and its later builds carry numbers of the same line.
  it.each(['5.1.0-dev.0', '5.1.0-dev.4', '5.1.0-dev.250'])('reads a backup made by %s, a development build that may not have had the pass', (version) => {
    expect(reads(version)).toBe(true);
  });

  it.each([undefined, null, '', 'unknown', 'v-next', 5])('reads a backup that does not say what made it (%p)', (version) => {
    expect(reads(version)).toBe(true);
  });
});

describe('fileLacksRepair', () => {
  const { id } = resetDefaultPrefill;

  it('goes by the list of the file when it has one, whatever its version', () => {
    expect(fileLacksRepair(resetDefaultPrefill, { appVersion: '4.9.0', rowRepairs: [id] })).toBe(false);
    expect(fileLacksRepair(resetDefaultPrefill, { appVersion: '6.0.0', rowRepairs: [] })).toBe(true);
    expect(fileLacksRepair(closeOtherTextFiles, { appVersion: '5.1.0-dev.4', rowRepairs: [closeOtherTextFiles.id] })).toBe(false);
  });

  it('takes a list that is none for no list, and a file with no manifest for an old one', () => {
    expect(fileLacksRepair(resetDefaultPrefill, { appVersion: '4.16.0', rowRepairs: id })).toBe(false);
    expect(fileLacksRepair(resetDefaultPrefill, { appVersion: '4.15.9', rowRepairs: null })).toBe(true);
    expect(fileLacksRepair(resetDefaultPrefill, undefined)).toBe(true);
  });

  it('gives a repair that is always made to every file', () => {
    const always = ROW_REPAIRS.filter((repair) => repair.always);
    expect(always).not.toHaveLength(0);
    for (const repair of always) expect(fileLacksRepair(repair, { appVersion: '6.0.0', rowRepairs: [repair.id] })).toBe(true);
  });
});

const NEW_YORK = async () => 'America/New_York';
const NONE_HERE = async () => new Map<string, string>();
const WRITTEN = '2026-03-04T05:06:07.000Z';

/** A file with something for each repair of a file's rows. */
const oldFile = () => ({
  connectionProfiles: [
    { id: 'p1', multiCharacterPrefill: true, updatedAt: WRITTEN },
    { id: 'p2', multiCharacterPrefill: 1 },
    { id: 'p3', multiCharacterPrefill: false },
    { id: 'p4' },
  ],
  chats: [{ id: 'c1', participants: [{ id: 's1', characterId: 'h', createdAt: '2026-01-01T00:00:00.000Z' }], messages: [{ id: 'l1', createdAt: '2026-02-03T04:05:06.000Z' }] }],
  memories: [
    { id: 'm1', characterId: 'h', occurredAt: WRITTEN, createdAt: WRITTEN, sourceMessageId: 'l1', relatedMemoryIds: ['m2'], updatedAt: WRITTEN },
    { id: 'm2', characterId: 'h', occurredAt: '2026-07-14T00:00:00.000Z', createdAt: WRITTEN, sourceMessageId: 'l1', relatedMemoryIds: [] },
    { id: 'm3', characterId: 'other', occurredAt: WRITTEN, createdAt: WRITTEN, sourceMessageId: 'gone', relatedMemoryIds: ['m2', 'nowhere'] },
  ],
  conversationAnnotations: [{ id: 'n1', chatId: 'c1', messageIndex: 0, characterName: 'Tobias Wren', createdAt: WRITTEN }],
  tags: [{ id: 't1' }],
});
const repairedFile = {
  connectionProfiles: [
    { id: 'p1', multiCharacterPrefill: null, updatedAt: WRITTEN },
    { id: 'p2', multiCharacterPrefill: null },
    { id: 'p3', multiCharacterPrefill: false },
    { id: 'p4' },
  ],
  chats: oldFile().chats,
  memories: [
    { ...oldFile().memories[0], occurredAt: '2026-02-03T04:05:06.000Z' },
    { ...oldFile().memories[1], occurredAt: '2026-07-14T04:00:00.000Z', relatedMemoryIds: ['m1'] },
    oldFile().memories[2],
  ],
  conversationAnnotations: [{ ...oldFile().conversationAnnotations[0], participantId: 's1' }],
  tags: [{ id: 't1' }],
};
const repair = <T extends object>(data: T, manifest: Parameters<typeof repairFileRows>[1] = { appVersion: '4.8.0' }, warnings: string[] = []) =>
  repairFileRows(data, manifest, { timeZone: NEW_YORK, messageDates: NONE_HERE, warnings });

describe('repairFileRows', () => {
  it('mends a copy, and a second time changes nothing', async () => {
    const file = oldFile();
    const once = await repair(file);
    expect(once).toEqual(repairedFile);
    expect(file).toEqual(oldFile());
    expect(await repair(once)).toEqual(repairedFile);
  });

  it('leaves the rows of a file from this version as they are, but for a certain writer', async () => {
    const file = oldFile();
    const current = await repair(file, { appVersion: '5.1.0', rowRepairs: ROW_REPAIRS.map(({ id }) => id) });
    expect(current).toEqual({ ...file, conversationAnnotations: repairedFile.conversationAnnotations });
  });

  it('adds no kind the file does not carry, and passes over damaged rows', async () => {
    expect(await repair({})).toEqual({});
    const damaged = {
      connectionProfiles: [null, 'x', { multiCharacterPrefill: true }],
      chats: [null, { id: 7 }, { id: 'c1', messages: 'none' }, { messages: [null, { id: 'l1' }] }],
      memories: [null, {}, { id: 'm1', characterId: 'h', relatedMemoryIds: 'm2', occurredAt: 'T00:00:00', createdAt: 'T00:00:00', sourceMessageId: 'l1' }],
      conversationAnnotations: [null, {}],
    };
    const warnings: string[] = [];
    expect(await repair(damaged, undefined, warnings)).toEqual({ ...damaged, connectionProfiles: [null, 'x', { multiCharacterPrefill: null }] });
    expect(warnings).toEqual([]);
  });

  it('a time zone that cannot be read is a warning: no date is guessed, and the other repairs are made', async () => {
    const warnings: string[] = [];
    const unreadable = async () => { throw new Error('the settings could not be read'); };
    const { connectionProfiles, memories } = await repairFileRows(oldFile(), undefined, { timeZone: unreadable, messageDates: NONE_HERE, warnings });
    expect(warnings).toEqual([expect.stringMatching(/^Failed to put the dates of memories in this instance's time zone: /)]);
    expect(connectionProfiles).toEqual(repairedFile.connectionProfiles);
    expect(memories[0].occurredAt).toBe('2026-02-03T04:05:06.000Z');
    expect(memories[1].occurredAt).toBe('2026-07-14T00:00:00.000Z');
  });

  it('asks for the time zone only when a memory is dated to a day', async () => {
    const timeZone = jest.fn(NEW_YORK);
    await repairFileRows({ memories: [oldFile().memories[0]] }, undefined, { timeZone, messageDates: NONE_HERE, warnings: [] });
    expect(timeZone).not.toHaveBeenCalled();
  });

  it('asks this instance only for the lines the file lacks, and keeps the file\'s when that fails', async () => {
    const here = jest.fn(async () => new Map([['gone', '2026-01-02T03:04:05.000Z']]));
    const { memories } = await repairFileRows(oldFile(), undefined, { timeZone: NEW_YORK, messageDates: here, warnings: [] });
    expect(here.mock.calls).toEqual([[['gone']]]);
    expect(memories.map((memory) => memory.occurredAt)).toEqual(['2026-02-03T04:05:06.000Z', '2026-07-14T04:00:00.000Z', '2026-01-02T03:04:05.000Z']);

    const warnings: string[] = [];
    const unreadable = async () => { throw new Error('the messages could not be read'); };
    const kept = await repairFileRows(oldFile(), undefined, { timeZone: NEW_YORK, messageDates: unreadable, warnings });
    expect(kept.memories.map((memory) => memory.occurredAt)).toEqual(['2026-02-03T04:05:06.000Z', '2026-07-14T04:00:00.000Z', WRITTEN]);
    expect(warnings).toEqual([expect.stringMatching(/^Failed to date memories by the messages they came from: /)]);
  });

  it('looks a hundred thousand memories up in one pass', async () => {
    const many = 100_000;
    const rows: FileRows = {
      timeZone: NEW_YORK,
      messageDates: NONE_HERE,
      memories: Array.from({ length: many }, (_, i): FileRow => ({ id: `m${i}`, occurredAt: WRITTEN, createdAt: WRITTEN, sourceMessageId: `l${i}` })),
      chats: [{ id: 'c1', messages: Array.from({ length: many }, (_, i) => ({ id: `l${i}`, createdAt: '2026-02-03T04:05:06.000Z' })) }],
    };
    expect(await redateMemoriesFromSource.onFile!(rows)).toMatchObject({ changed: many });
    expect(await redateMemoriesFromSource.onFile!(rows)).toMatchObject({ changed: 0 });
  });
});
