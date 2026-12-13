/**
 * linkMetaForGenerated (lib/files/generated-file-row.ts): the record a stored
 * picture's link keeps — category, source, measured dimensions, the
 * generation record, the cache key, moderation, tags, and `linkedTo` as
 * subjects. Since refactor 4.17 Phase 8 part 2 it is the picture's only
 * record (no `files` row; `createGeneratedFileRow` is gone), and it carries no
 * label (bug 132): the caption is left to the bridge's caller.
 */

import * as generatedFileRow from '@/lib/files/generated-file-row'
import { linkMetaForGenerated } from '@/lib/files/generated-file-row'

describe('linkMetaForGenerated', () => {
  it('records the whole picture beside its link', () => {
    expect(linkMetaForGenerated({
      width: 832,
      height: 1216,
      linkedTo: ['chat-1', 'char-1'],
      tags: ['char-1'],
      generation: { prompt: 'the prompt', model: 'gpt-image-1', revisedPrompt: null },
      generationKey: 'key-1',
      generationModeration: 'uncensored-failover',
    })).toEqual({
      meta: {
        category: 'IMAGE',
        source: 'GENERATED',
        width: 832,
        height: 1216,
        generationPrompt: 'the prompt',
        generationModel: 'gpt-image-1',
        generationRevisedPrompt: null,
        generationKey: 'key-1',
        generationModeration: 'uncensored-failover',
        tags: ['char-1'],
      },
      subjects: ['chat-1', 'char-1'],
    })
  })

  it('takes the source it is given and nulls what it is not told', () => {
    const { meta, subjects } = linkMetaForGenerated({ linkedTo: ['item-1'], source: 'IMPORTED' })
    expect(meta).toEqual(expect.objectContaining({
      source: 'IMPORTED', width: null, height: null, generationPrompt: null, generationKey: null, generationModeration: null, tags: [],
    }))
    expect(subjects).toEqual(['item-1'])
  })

  it('no longer offers a way to write a files row', () => {
    expect(Object.keys(generatedFileRow)).toEqual(['linkMetaForGenerated'])
  })
})
