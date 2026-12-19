/**
 * planLinkMetaForFileRows (#740): a legacy `files` row whose values the
 * current schema refuses is repaired, not left out. The table it comes from
 * is dropped afterwards, so a row left out loses its metadata for good.
 *
 * Guards: lib/files/link-meta-backfill.ts
 */

import { planLinkMetaForFileRows, knownFileCategory, type FileRowForLinkMeta } from '@/lib/files/link-meta-backfill';

jest.mock('@/lib/logger', () => {
  const logger: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  logger.child = jest.fn(() => logger);
  return { logger };
});

const LINK_ID = '11111111-1111-4111-8111-111111111111';
const CHARACTER_ID = '22222222-2222-4222-8222-222222222222';
const TAG_ID = '33333333-3333-4333-8333-333333333333';

function row(overrides: Partial<Record<keyof FileRowForLinkMeta, unknown>> = {}): FileRowForLinkMeta {
  return {
    id: 'file-1',
    category: 'IMAGE',
    source: 'UPLOADED',
    width: 640,
    height: 480,
    generationPrompt: null,
    generationModel: null,
    generationRevisedPrompt: null,
    generationKey: null,
    generationModeration: null,
    tags: [TAG_ID],
    linkedTo: [CHARACTER_ID],
    mountLinkId: LINK_ID,
    createdAt: '2026-01-02T03:04:05.000Z',
    updatedAt: '2026-01-02T03:04:05.000Z',
    ...overrides,
  } as FileRowForLinkMeta;
}

const toLink = () => ({ linkId: LINK_ID, recorded: true });

describe('knownFileCategory', () => {
  it('folds case and refuses words that are not categories', () => {
    expect(knownFileCategory('image')).toBe('IMAGE');
    expect(knownFileCategory(' Avatar ')).toBe('AVATAR');
    expect(knownFileCategory('picture')).toBeNull();
    expect(knownFileCategory(null)).toBeNull();
  });
});

describe('planLinkMetaForFileRows with legacy values', () => {
  it('plans a well-formed row unchanged and counts nothing as repaired', () => {
    const plan = planLinkMetaForFileRows([row()], toLink);

    expect(plan.result).toMatchObject({ planned: 1, malformed: 0, valuesCoerced: 0, valuesDropped: 0 });
    expect(plan.meta[0]).toMatchObject({ category: 'IMAGE', source: 'UPLOADED', createdAt: '2026-01-02T03:04:05.000Z' });
  });

  it('repairs the values the legacy JSONL import wrote, and keeps the associations', () => {
    const plan = planLinkMetaForFileRows(
      [row({ category: 'image', source: 'upload', createdAt: '2026-01-02 03:04:05', updatedAt: '2026-01-02T03:04:05+00:00' })],
      toLink,
    );

    expect(plan.result).toMatchObject({ planned: 1, malformed: 0, skippedCategory: 0, valuesCoerced: 4 });
    expect(plan.meta).toHaveLength(1);
    expect(plan.meta[0]).toMatchObject({
      linkId: LINK_ID,
      category: 'IMAGE',
      source: 'UPLOADED',
      tags: [TAG_ID],
      createdAt: '2026-01-02T03:04:05.000Z',
      updatedAt: '2026-01-02T03:04:05.000Z',
    });
    expect(plan.subjects).toEqual([{ linkId: LINK_ID, subjectId: CHARACTER_ID, createdAt: '2026-01-02T03:04:05.000Z' }]);
  });

  it('gives an unknown category and source a fallback from what the row holds', () => {
    const plan = planLinkMetaForFileRows(
      [
        row({ id: 'picture', category: 'picture', source: 'somewhere', generationPrompt: 'a lighthouse at dusk' }),
        row({ id: 'paper', category: '', source: null, width: null, height: null, mountLinkId: LINK_ID }),
      ],
      (r) => ({ linkId: r.id === 'picture' ? LINK_ID : '44444444-4444-4444-8444-444444444444', recorded: true }),
    );

    expect(plan.result).toMatchObject({ planned: 2, malformed: 0 });
    expect(plan.meta[0]).toMatchObject({ category: 'IMAGE', source: 'GENERATED' });
    expect(plan.meta[1]).toMatchObject({ category: 'DOCUMENT', source: 'UPLOADED' });
  });

  it('takes the other timestamp when one cannot be read, and empties values of the wrong type', () => {
    const plan = planLinkMetaForFileRows(
      [row({ createdAt: '', width: '640', generationModeration: 'unheard-of', tags: null })],
      toLink,
    );

    expect(plan.result).toMatchObject({ planned: 1, malformed: 0 });
    expect(plan.meta[0]).toMatchObject({
      createdAt: '2026-01-02T03:04:05.000Z',
      width: null,
      generationModeration: null,
      tags: [],
    });
  });

  it('still leaves out real archive and backup rows, in any case', () => {
    const plan = planLinkMetaForFileRows([row({ category: 'ARCHIVE' }), row({ category: 'backup' })], toLink);

    expect(plan.result).toMatchObject({ planned: 0, skippedCategory: 2 });
    expect(plan.meta).toEqual([]);
  });
});
