/**
 * @jest-environment node
 *
 * The two builders of a link's meta (refactor 4.17 file identity spec §5.5,
 * Phase 7): `linkMetaFromFileRow` for a writer holding a `files` row's fields,
 * `linkMetaForGenerated` for the generated-picture writers. Each records the
 * same fields the `files` row does, and the row's `linkedTo` as subjects.
 */

import { linkMetaFromFileRow } from '@/lib/files/link-meta-from-row';
import { linkMetaForGenerated } from '@/lib/files/generated-file-row';
import { LinkMetaInputSchema } from '@/lib/schemas/mount-index.types';

const CHAT = '11111111-1111-4111-8111-111111111111';
const CHARACTER = '22222222-2222-4222-8222-222222222222';

describe('linkMetaFromFileRow', () => {
  it('maps a row\'s descriptive fields to meta and its linkedTo to subjects', () => {
    const result = linkMetaFromFileRow({
      category: 'ATTACHMENT',
      source: 'UPLOADED',
      width: 640,
      height: 480,
      generationModeration: null,
      tags: [CHARACTER],
      linkedTo: [CHAT],
    });
    expect(result).toEqual({
      meta: {
        category: 'ATTACHMENT', source: 'UPLOADED', width: 640, height: 480,
        generationPrompt: null, generationModel: null, generationRevisedPrompt: null,
        generationKey: null, generationModeration: null, tags: [CHARACTER],
      },
      subjects: [CHAT],
    });
    expect(LinkMetaInputSchema.safeParse(result!.meta).success).toBe(true);
  });

  it('gives an archive bundle or a backup archive no meta', () => {
    expect(linkMetaFromFileRow({ category: 'ARCHIVE', source: 'SYSTEM' })).toBeNull();
    expect(linkMetaFromFileRow({ category: 'BACKUP', source: 'SYSTEM' })).toBeNull();
  });

  it('copies its arrays, so a later edit to the row does not reach the meta', () => {
    const tags = [CHARACTER];
    const result = linkMetaFromFileRow({ category: 'IMAGE', source: 'UPLOADED', tags, linkedTo: [] });
    tags.push(CHAT);
    expect(result!.meta.tags).toEqual([CHARACTER]);
  });
});

describe('linkMetaForGenerated', () => {
  it('records an IMAGE with the generation record, the cache key, the moderation and the tags', () => {
    expect(linkMetaForGenerated({
      width: 832,
      height: 1216,
      linkedTo: [CHAT, CHARACTER],
      tags: [CHARACTER],
      generation: { prompt: 'a portrait', model: 'painter', revisedPrompt: 'a portrait, revised' },
      generationKey: 'roll-key',
      generationModeration: 'uncensored-failover',
    })).toEqual({
      meta: {
        category: 'IMAGE', source: 'GENERATED', width: 832, height: 1216,
        generationPrompt: 'a portrait', generationModel: 'painter', generationRevisedPrompt: 'a portrait, revised',
        generationKey: 'roll-key', generationModeration: 'uncensored-failover', tags: [CHARACTER],
      },
      subjects: [CHAT, CHARACTER],
    });
  });

  it('takes the caller\'s source and leaves what it was not given null', () => {
    const { meta, subjects } = linkMetaForGenerated({ linkedTo: [], source: 'UPLOADED' });
    expect(meta).toMatchObject({ source: 'UPLOADED', width: null, generationKey: null, generationModeration: null, tags: [] });
    expect(subjects).toEqual([]);
  });
});
