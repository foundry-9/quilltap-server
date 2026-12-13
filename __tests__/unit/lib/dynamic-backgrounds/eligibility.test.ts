/**
 * @jest-environment node
 *
 * filterForCollage (lib/dynamic-backgrounds/eligibility.ts): the one judge of
 * whether a picture may hang in a collage (spec §5).
 */

import { filterForCollage } from '@/lib/dynamic-backgrounds/eligibility'
import type { GenerationModeration } from '@/lib/schemas/mount-index.types'

const sha = (c: string) => c.repeat(64)

/**
 * A picture as the pools hand it to the judge: its link, its bytes' hash,
 * its meta's verdict. `subjects` are the chats it is filed for (its link's
 * subjects, what `files.linkedTo` held); the repos fake answers them.
 */
function file(id: string, over: { generationModeration?: GenerationModeration | null; subjects?: string[] } = {}) {
  return {
    linkId: id,
    sha256: sha(id[0]),
    meta: { generationModeration: over.generationModeration ?? null },
    subjects: over.subjects ?? [],
  }
}

function repos(opts: {
  uncensoredShas?: string[]
  chats?: Array<Record<string, unknown>>
  pictures?: Array<ReturnType<typeof file>>
} = {}) {
  const findModerationBySha256s = jest.fn(async (shas: readonly string[]) =>
    (opts.uncensoredShas ?? [])
      .filter((s) => shas.includes(s))
      .map((s) => ({ sha256: s, linkId: `link-${s.slice(0, 4)}`, generationModeration: 'uncensored-profile' })),
  )
  const findSubjectsByLinkIds = jest.fn(async (linkIds: readonly string[]) =>
    new Map(
      (opts.pictures ?? [])
        .filter((p) => linkIds.includes(p.linkId) && p.subjects.length > 0)
        .map((p) => [p.linkId, p.subjects]),
    ),
  )
  const findByIds = jest.fn(async (ids: string[]) =>
    (opts.chats ?? []).filter((c) => ids.includes(c.id as string)),
  )
  return { docMountLinkMeta: { findModerationBySha256s, findSubjectsByLinkIds }, chats: { findByIds } } as never as {
    docMountLinkMeta: { findModerationBySha256s: jest.Mock; findSubjectsByLinkIds: jest.Mock }
    chats: { findByIds: jest.Mock }
  }
}

/** Judge these pictures, the repos fake knowing their subjects. */
async function judge(
  pictures: Array<ReturnType<typeof file>>,
  allowUncensored: boolean,
  opts: { uncensoredShas?: string[]; chats?: Array<Record<string, unknown>> } = {},
) {
  const r = repos({ ...opts, pictures })
  const out = await filterForCollage(pictures, { allowUncensored }, r as never)
  return { out, r }
}

const ids = (files: Array<{ linkId: string }>) => files.map((f) => f.linkId)

describe('filterForCollage', () => {
  it('returns everything, asking nothing, when uncensored pictures are allowed', async () => {
    const { out, r } = await judge([file('a1', { generationModeration: 'uncensored-routed' }), file('b1')], true, { uncensoredShas: [sha('a')] })
    expect(ids(out)).toEqual(['a1', 'b1'])
    expect(r.docMountLinkMeta.findModerationBySha256s).not.toHaveBeenCalled()
  })

  it('leaves out a picture whose own meta is uncensored', async () => {
    const { out } = await judge([file('a1', { generationModeration: 'uncensored-failover' }), file('b1', { generationModeration: 'moderated' })], false, { uncensoredShas: [sha('a')] })
    expect(ids(out)).toEqual(['b1'])
  })

  it('leaves out a moderated-looking picture whose bytes carry an uncensored record elsewhere', async () => {
    const { out } = await judge([file('a1', { generationModeration: null })], false, { uncensoredShas: [sha('a')] })
    expect(out).toEqual([])
  })

  it('keeps a moderated picture even when its chat is Unmoderated now', async () => {
    const { out } = await judge([file('m1', { generationModeration: 'moderated', subjects: ['chat-1'] })], false, { chats: [{ id: 'chat-1', conciergeMode: 'unmoderated' }] })
    expect(ids(out)).toEqual(['m1'])
  })

  describe('an unknown (null) picture', () => {
    it('is out when a chat it is filed for is Unmoderated', async () => {
      const { out } = await judge([file('n1', { subjects: ['chat-1', 'char-1'] })], false, { chats: [{ id: 'chat-1', conciergeMode: 'unmoderated' }] })
      expect(out).toEqual([])
    })

    it('is out when a chat it is filed for was flagged by the classifier', async () => {
      const { out } = await judge([file('n1', { subjects: ['chat-1'] })], false, { chats: [{ id: 'chat-1', conciergeMode: 'moderated', isDangerousChat: true }] })
      expect(out).toEqual([])
    })

    it('is in when its chats are clean (a Locked chat counts as clean)', async () => {
      const { out } = await judge([file('n1', { subjects: ['chat-1', 'chat-2'] })], false, { chats: [{ id: 'chat-1', conciergeMode: 'locked', isDangerousChat: false }, { id: 'chat-2' }] })
      expect(ids(out)).toEqual(['n1'])
    })

    it('is in when it is filed for no surviving chat', async () => {
      const { out } = await judge([file('n1', { subjects: ['gone'] }), file('o1')], false, { chats: [] })
      expect(ids(out)).toEqual(['n1', 'o1'])
    })

    it('reads the subjects and the chats in one batch each for the whole pool', async () => {
      const { r } = await judge([file('n1', { subjects: ['c1'] }), file('o1', { subjects: ['c1', 'c2'] })], false, { chats: [] })
      expect(r.docMountLinkMeta.findSubjectsByLinkIds).toHaveBeenCalledTimes(1)
      expect([...r.docMountLinkMeta.findSubjectsByLinkIds.mock.calls[0][0]].sort()).toEqual(['n1', 'o1'])
      expect(r.chats.findByIds).toHaveBeenCalledTimes(1)
      expect(r.chats.findByIds.mock.calls[0][0].sort()).toEqual(['c1', 'c2'])
    })

    it('reads no subjects for a pool with a recorded verdict on every picture', async () => {
      const { r } = await judge([file('m1', { generationModeration: 'moderated' })], false)
      expect(r.docMountLinkMeta.findSubjectsByLinkIds).not.toHaveBeenCalled()
    })
  })
})
