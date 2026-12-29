/**
 * findUncensoredImages / withGenerationModeration (lib/photos/uncensored-images.ts):
 * every gallery's "was this drawn uncensored?" question, asked by content hash
 * of the link meta (refactor 4.17 Phase 8).
 */

import { fakeRepositories } from '../../../helpers/fake-repositories'
import {
  findUncensoredBadges,
  findUncensoredImages,
  withGenerationModeration,
} from '@/lib/photos/uncensored-images'

const A = 'a'.repeat(64)
const B = 'b'.repeat(64)
const C = 'c'.repeat(64)

function repos(rows: Array<{ sha256: string; generationModeration: string }>) {
  const findModerationBySha256s = jest.fn(async (shas: readonly string[], moderations: readonly string[]) =>
    rows
      .filter((r) => shas.includes(r.sha256) && moderations.includes(r.generationModeration))
      .map((r, i) => ({ ...r, linkId: `link-${i}` })),
  )
  return { docMountLinkMeta: { findModerationBySha256s } } as never as {
    docMountLinkMeta: { findModerationBySha256s: typeof findModerationBySha256s }
  }
}

describe('findUncensoredImages', () => {
  it('maps each uncensored hash to its record, deduping and skipping blanks', async () => {
    const r = repos([
      { sha256: A, generationModeration: 'uncensored-failover' },
      { sha256: A, generationModeration: 'uncensored-routed' },
    ])
    const found = await findUncensoredImages(r as never, [A, A, null, undefined, '', B])
    expect(r.docMountLinkMeta.findModerationBySha256s).toHaveBeenCalledWith(
      [A, B],
      expect.arrayContaining(['uncensored-failover', 'uncensored-routed', 'uncensored-profile']),
    )
    expect(found.get(A)).toBe('uncensored-failover')
    expect(found.has(B)).toBe(false)
  })

  it('asks nothing for an empty list', async () => {
    const r = repos([])
    expect((await findUncensoredImages(r as never, [])).size).toBe(0)
    expect(r.docMountLinkMeta.findModerationBySha256s).not.toHaveBeenCalled()
  })

  it('a failed read badges nothing, and is told to whoever decides by the record', async () => {
    const r = fakeRepositories()
    r.failReads('docMountLinkMeta', 'findModerationBySha256s')
    await expect(findUncensoredImages(r.container, [A])).rejects.toMatchObject({ code: 'READ_FAILED' })
    expect((await findUncensoredBadges(r.container, [A])).size).toBe(0)
  })
})

describe('findUncensoredImages: a moderated verdict', () => {
  it('asks only for the uncensored verdicts, so a moderated picture is not badged', async () => {
    const r = repos([{ sha256: A, generationModeration: 'moderated' }])
    expect((await findUncensoredImages(r as never, [A])).size).toBe(0)
  })
})

describe('withGenerationModeration', () => {
  it('stamps each entry by its sha256, null where there is no record', async () => {
    const r = repos([{ sha256: C, generationModeration: 'uncensored-profile' }])
    const out = await withGenerationModeration(r as never, [
      { id: 1, sha256: C },
      { id: 2, sha256: A },
      { id: 3 },
    ])
    expect(out.map((e) => [e.id, e.generationModeration])).toEqual([
      [1, 'uncensored-profile'],
      [2, null],
      [3, null],
    ])
  })
})
