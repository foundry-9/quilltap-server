/**
 * @jest-environment node
 *
 * `foldLegacyFileRows` (refactor 4.17 file identity spec §5.9, Phase 10): an
 * archived `files.json` folded into link identity, purely, over what the
 * backup carries. One matching rule with the 4.17 migration
 * (`planLegacyRowAliases`); rows whose bytes the backup carries in no store
 * left to the replay; a carried row no archived link holds left as a row, not
 * replayed; meta planned from the rows only for links the backup carries none
 * for.
 *
 * Guards: lib/backup/restore/legacy-migrations.ts
 */

import { describe, expect, it } from '@jest/globals';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

import { foldLegacyFileRows, type LegacyFileRowInput } from '@/lib/backup/restore/legacy-migrations';

const UPLOADS = '10000000-0000-4000-8000-000000000001';
const PROJECT_STORE = '10000000-0000-4000-8000-000000000002';
const CHAT = '20000000-0000-4000-8000-000000000001';
const MESSAGE = '20000000-0000-4000-8000-000000000002';
const id = (n: number) => `30000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const at = (minute: number) => new Date(Date.UTC(2026, 5, 1, 12, minute)).toISOString();

function row(
  rowId: string,
  opts: Partial<LegacyFileRowInput['row']> & { blob?: string | null; store?: string; archivedId?: string } = {},
): LegacyFileRowInput {
  const { blob, store, archivedId, ...fields } = opts;
  return {
    row: {
      id: rowId,
      originalFilename: 'plate.webp',
      category: 'IMAGE',
      source: 'UPLOADED',
      tags: [],
      linkedTo: [],
      mountLinkId: null,
      createdAt: at(1),
      updatedAt: at(1),
      ...fields,
    },
    archivedId: archivedId ?? rowId,
    carriedStorageKey: blob === null ? null : `mount-blob:${store ?? UPLOADS}:${blob ?? 'blob-plate'}`,
  };
}

const link = (linkId: string, contentId: string, relativePath: string, createdAt: string, mountPointId = UPLOADS) => ({
  id: linkId,
  fileId: contentId,
  mountPointId,
  relativePath,
  fileName: relativePath.split('/').pop() as string,
  originalFileName: relativePath.split('/').pop() as string,
  createdAt,
});

describe('foldLegacyFileRows', () => {
  it('matches a recorded row, an inferred row and a row the backup aliases, and plans their aliases and meta', () => {
    const fold = foldLegacyFileRows({
      rows: [
        row(id(1), { blob: 'blob-portrait', originalFilename: 'ada.webp', mountLinkId: id(101), linkedTo: [CHAT] }),
        row(id(2), { blob: 'blob-map', originalFilename: 'map.webp', createdAt: at(2), linkedTo: [CHAT, MESSAGE] }),
        row(id(3), { blob: 'blob-notes', originalFilename: 'notes.md', category: 'DOCUMENT' }),
      ],
      links: [
        link(id(101), 'content-portrait', 'images/ada.webp', at(1)),
        link(id(102), 'content-map', 'chat/map.webp', at(2)),
        // Its kept copy in an album is passed over while another link exists.
        link(id(103), 'content-map', 'photos/map.webp', at(3)),
        link(id(104), 'content-notes', 'chat/notes.md', at(4)),
      ],
      blobs: [
        { id: 'blob-portrait', fileId: 'content-portrait' },
        { id: 'blob-map', fileId: 'content-map' },
        { id: 'blob-notes', fileId: 'content-notes' },
      ],
      aliases: [{ legacyFileId: id(3), linkId: id(104), matchedBy: 'inferred' }],
      linkIdsWithMeta: [],
    });

    expect(fold.storedFiles).toEqual(new Map([[id(3), id(104)], [id(1), id(101)], [id(2), id(102)]]));
    expect(fold.result).toMatchObject({ rows: 3, mapped: 3, viaCarriedAlias: 1, replay: 0, unmatched: 0 });
    // The carried alias comes back with the backup's table: no new alias for it.
    expect(fold.aliases).toEqual([
      { legacyFileId: id(1), linkId: id(101), matchedBy: 'recorded' },
      { legacyFileId: id(2), linkId: id(102), matchedBy: 'inferred' },
    ]);
    expect(fold.meta.map((m) => [m.linkId, m.category])).toEqual([
      [id(101), 'IMAGE'],
      [id(104), 'DOCUMENT'],
      [id(102), 'IMAGE'],
    ]);
    expect(fold.subjects.map((s) => [s.linkId, s.subjectId])).toEqual([
      [id(101), CHAT],
      [id(102), CHAT],
      [id(102), MESSAGE],
    ]);
  });

  it('gives two rows with identical bytes and name two links when two exist', () => {
    const fold = foldLegacyFileRows({
      rows: [row(id(1), { createdAt: at(1) }), row(id(2), { createdAt: at(5) })],
      links: [link(id(101), 'content-plate', 'chat/plate.webp', at(1)), link(id(102), 'content-plate', 'chat/plate (2).webp', at(5))],
      blobs: [{ id: 'blob-plate', fileId: 'content-plate' }],
      aliases: [],
      linkIdsWithMeta: [],
    });

    expect(fold.storedFiles.get(id(1))).toBe(id(101));
    expect(fold.storedFiles.get(id(2))).toBe(id(102));
  });

  it('leaves a row whose bytes are in no carried store to the replay, with no alias or meta', () => {
    const fold = foldLegacyFileRows({
      rows: [
        row(id(1), { blob: null }),
        // An archive bundle is a disk-keyed `.qtap` file: replayed as before, never a meta row.
        row(id(2), { blob: null, category: 'ARCHIVE', originalFilename: 'character-archive.qtap' }),
      ],
      links: [],
      blobs: [],
      aliases: [],
      linkIdsWithMeta: [],
    });

    expect(fold.replay).toEqual(new Set([id(1), id(2)]));
    expect(fold.storedFiles.size).toBe(0);
    expect(fold.aliases).toEqual([]);
    expect(fold.meta).toEqual([]);
  });

  it('leaves a carried row no archived link in its store holds as a row with no link, and does not replay it', () => {
    // The upload was deleted from Uploads; only a project store still holds the bytes.
    const fold = foldLegacyFileRows({
      rows: [row(id(1))],
      links: [link(id(101), 'content-plate', 'plate.webp', at(1), PROJECT_STORE)],
      blobs: [{ id: 'blob-plate', fileId: 'content-plate' }],
      aliases: [],
      linkIdsWithMeta: [],
    });

    expect(fold.unmatched).toEqual([id(1)]);
    expect(fold.replay.size).toBe(0);
    expect(fold.storedFiles.size).toBe(0);
    expect(fold.result).toMatchObject({ unmatched: 1, mapped: 0 });
  });

  it('in a new-account restore, aliases a matched row under its archived id and its id here', () => {
    const fold = foldLegacyFileRows({
      rows: [row(id(9), { archivedId: id(1) })],
      links: [link(id(101), 'content-plate', 'chat/plate.webp', at(1))],
      blobs: [{ id: 'blob-plate', fileId: 'content-plate' }],
      aliases: [],
      linkIdsWithMeta: [],
    });

    expect(fold.storedFiles).toEqual(new Map([[id(9), id(101)]]));
    expect(fold.aliases).toEqual([
      { legacyFileId: id(1), linkId: id(101), matchedBy: 'inferred' },
      { legacyFileId: id(9), linkId: id(101), matchedBy: 'inferred' },
    ]);
  });

  it("follows the backup's alias for a row's archived id, and aliases the row's new id to the same link", () => {
    const fold = foldLegacyFileRows({
      rows: [row(id(9), { archivedId: id(1) })],
      links: [link(id(101), 'content-plate', 'chat/plate.webp', at(1))],
      blobs: [{ id: 'blob-plate', fileId: 'content-plate' }],
      aliases: [{ legacyFileId: id(1), linkId: id(101), matchedBy: 'recorded' }],
      linkIdsWithMeta: [],
    });

    expect(fold.storedFiles).toEqual(new Map([[id(9), id(101)]]));
    expect(fold.aliases).toEqual([{ legacyFileId: id(9), linkId: id(101), matchedBy: 'recorded' }]);
  });

  it("ignores a backup alias whose link the backup does not carry, and matches by the rule instead", () => {
    const fold = foldLegacyFileRows({
      rows: [row(id(1))],
      links: [link(id(101), 'content-plate', 'chat/plate.webp', at(1))],
      blobs: [{ id: 'blob-plate', fileId: 'content-plate' }],
      aliases: [{ legacyFileId: id(1), linkId: id(999), matchedBy: 'inferred' }],
      linkIdsWithMeta: [],
    });

    expect(fold.storedFiles.get(id(1))).toBe(id(101));
    expect(fold.result.viaCarriedAlias).toBe(0);
  });

  it("plans no meta or subjects for a link the backup carries meta for: the backup's own stands", () => {
    const fold = foldLegacyFileRows({
      rows: [row(id(1), { linkedTo: [CHAT] }), row(id(2), { blob: 'blob-other', originalFilename: 'other.webp', linkedTo: [CHAT] })],
      links: [link(id(101), 'content-plate', 'chat/plate.webp', at(1)), link(id(102), 'content-other', 'chat/other.webp', at(1))],
      blobs: [{ id: 'blob-plate', fileId: 'content-plate' }, { id: 'blob-other', fileId: 'content-other' }],
      aliases: [],
      linkIdsWithMeta: [id(101)],
    });

    expect(fold.result.metaCarried).toBe(1);
    expect(fold.meta.map((m) => m.linkId)).toEqual([id(102)]);
    expect(fold.subjects.map((s) => s.linkId)).toEqual([id(102)]);
  });

  it('folds an empty files.json to nothing', () => {
    const fold = foldLegacyFileRows({ rows: [], links: [], blobs: [], aliases: [], linkIdsWithMeta: [] });
    expect(fold.storedFiles.size).toBe(0);
    expect(fold.aliases).toEqual([]);
    expect(fold.meta).toEqual([]);
    expect(fold.result).toMatchObject({ rows: 0, mapped: 0, replay: 0, unmatched: 0 });
  });
});
