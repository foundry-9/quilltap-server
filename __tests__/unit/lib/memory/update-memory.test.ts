/**
 * Bug 203: a hand edit (PUT /api/v1/memories/[id]) goes through `updateMemory`
 * (`lib/memory/admission`), which keeps the row's derived state in step —
 * re-embed, reinforcedImportance, two-sided links, frozen archive, realtime
 * hint, Commonplace mirror.
 */

jest.mock('@/lib/logger', () => {
  const child = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  return { logger: { ...child, child: jest.fn(() => child) } }
})
jest.mock('@/lib/repositories/factory', () => ({ getRepositories: jest.fn() }))
jest.mock('@/lib/memory/index-store', () => ({
  memoryIndex: {
    search: jest.fn(),
    shape: jest.fn(),
    upsert: jest.fn(),
    indexInserted: jest.fn(),
    setTier: jest.fn(),
    remove: jest.fn(),
    reload: jest.fn(),
    reloadAll: jest.fn(),
    entries: jest.fn(),
  },
  embeddingTextFor: jest.requireActual('@/lib/memory/index-store/embedding-text').embeddingTextFor,
  lexicalEmbeddingTextFor: jest.requireActual('@/lib/memory/index-store/embedding-text').lexicalEmbeddingTextFor,
}))
jest.mock('@/lib/memory/time/calendar-refresh', () => ({ refreshMemoryTimeZone: jest.fn(async () => 'UTC') }))
jest.mock('@/lib/memory/recall/archive', () => ({ invalidateFrozenArchive: jest.fn() }))
jest.mock('@/lib/realtime/bus', () => ({ publishRealtime: jest.fn() }))
jest.mock('@/lib/background-jobs/child/host-rpc-client', () => ({ callHost: jest.fn() }))
jest.mock('@/lib/file-storage/commonplace-digest-vault-bridge', () => ({
  writeCommonplaceDigestsToVault: jest.fn().mockResolvedValue({ written: 1, unchanged: 0, skipped: 0 }),
}))

import { updateMemory, requestMemoryEdit } from '@/lib/memory/admission'
import { setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache'
import { callHost } from '@/lib/background-jobs/child/host-rpc-client'
import { getRepositories } from '@/lib/repositories/factory'
import { memoryIndex } from '@/lib/memory/index-store'
import { generateEmbeddingForUser } from '@/lib/embedding/embedding-service'
import { invalidateFrozenArchive } from '@/lib/memory/recall/archive'
import { publishRealtime } from '@/lib/realtime/bus'
import { writeCommonplaceDigestsToVault } from '@/lib/file-storage/commonplace-digest-vault-bridge'
import { outlivesItsLine } from '@/lib/memory/origin-keywords'
import { calculateReinforcedImportance } from '@/lib/memory/scoring/reinforced-importance'
import { embeddedMemoryHash } from '@/lib/database/embedded-text-hash'
import { rewriteMemories, type MemoryRewriteEvent } from '@/lib/search-replace/memory-rewrite'
import { createTextMatcher } from '@/lib/search-replace/text-matcher'

type Row = Record<string, any>

const NEW_VECTOR = new Float32Array([0.5, 0.5])

function setup(rows: Row[]) {
  const byId = new Map(rows.map((r) => [r.id, { ...r }]))
  const memories = {
    findByIdForCharacter: jest.fn(async (characterId: string, id: string) => {
      const row = byId.get(id)
      return row && row.characterId === characterId ? { ...row } : null
    }),
    updateForCharacter: jest.fn(async (_c: string, id: string, patch: Row) => {
      const row = byId.get(id)
      if (!row) return null
      Object.assign(row, patch)
      return { ...row }
    }),
    // The link deltas (bug 231): applied to the row as it stands.
    addRelatedMemoryIds: jest.fn(async (_c: string, id: string, ids: string[]) => {
      const row = byId.get(id)
      if (!row) return null
      const list = [...(row.relatedMemoryIds ?? [])]
      for (const add of ids) if (add !== id && !list.includes(add)) list.push(add)
      row.relatedMemoryIds = list
      return list
    }),
    removeRelatedMemoryIds: jest.fn(async (_c: string, id: string, ids: string[]) => {
      const row = byId.get(id)
      if (!row) return null
      row.relatedMemoryIds = (row.relatedMemoryIds ?? []).filter((l: string) => !ids.includes(l))
      return row.relatedMemoryIds
    }),
    // Hot keystones about one subject (null or the holder: about themself), less one row.
    countKeystones: jest.fn(async (characterId: string, about: string | null, excludeId?: string) =>
      Array.from(byId.values()).filter((r) => {
        const self = !about || about === characterId
        const rowSelf = !r.aboutCharacterId || r.aboutCharacterId === characterId
        return r.characterId === characterId && r.keystone && (r.tier ?? 'hot') === 'hot' &&
          r.id !== excludeId && (self ? rowSelf : r.aboutCharacterId === about)
      }).length
    ),
    findByCharacterId: jest.fn(async (characterId: string) =>
      Array.from(byId.values()).filter((r) => r.characterId === characterId)
    ),
    // Stands in for the repository's hot-digest query (source CONSOLIDATED,
    // hot tier, the subject's bucket) — the set consolidation mirrors.
    findHotDigests: jest.fn(async (characterId: string, subject: string) =>
      Array.from(byId.values()).filter(
        (r) =>
          r.characterId === characterId &&
          r.source === 'CONSOLIDATED' &&
          (r.tier ?? 'hot') === 'hot' &&
          r.aboutCharacterId === (subject === 'self' ? characterId : subject)
      )
    ),
  }
  const name = (id: string) => ({ id, name: id === 'holder' ? 'Holly' : id === 'otto' ? 'Otto' : 'Pip' })
  const characters = {
    findById: jest.fn(async (id: string) => name(id)),
    findByIdRaw: jest.fn(async (id: string) => name(id)),
  }
  jest.mocked(getRepositories).mockReturnValue({ memories, characters } as never)
  // The index writes the text and its vector in one row update, and only while
  // the row still holds the text the caller read (`expectedTextHash`).
  jest.mocked(memoryIndex.upsert).mockImplementation(async (characterId, entries) => {
    const rows = []
    for (const e of entries) {
      const row = byId.get(e.id)
      if (row && e.expectedTextHash !== undefined && embeddedMemoryHash(row as never) !== e.expectedTextHash) {
        rows.push(null)
        continue
      }
      rows.push(await memories.updateForCharacter(characterId, e.id, { ...(e.alongside ?? {}), embedding: e.embedding }))
    }
    return rows as never
  })
  jest.mocked(generateEmbeddingForUser).mockResolvedValue({ embedding: NEW_VECTOR } as never)
  return { memories, byId }
}

const base = {
  characterId: 'holder',
  content: 'old text',
  summary: 'old',
  importance: 0.3,
  reinforcementCount: 4,
  reinforcedImportance: 0.4,
  relatedMemoryIds: [] as string[],
  source: 'AUTO',
  tier: 'hot',
  aboutCharacterId: null,
}

describe('updateMemory (bug 203)', () => {
  beforeEach(() => jest.clearAllMocks())

  it('embeds the edited text and writes text and vector in one index upsert, invalidates the archive and publishes', async () => {
    const { byId } = setup([{ ...base, id: 'm1' }])
    const result = await updateMemory('holder', 'm1', { content: 'new text' }, { userId: 'u1' })

    expect(result.ok).toBe(true)
    // The edited text (not the stored one) is what gets embedded.
    expect(generateEmbeddingForUser).toHaveBeenCalledWith('old\n\nnew text', undefined, { lexicalText: 'old\n\nnew text' })
    expect(memoryIndex.upsert).toHaveBeenCalledWith('holder', [
      {
        id: 'm1',
        embedding: NEW_VECTOR,
        alongside: { content: 'new text' },
        expectedTextHash: embeddedMemoryHash({ summary: 'old', content: 'old text' }),
      },
    ])
    expect(byId.get('m1')!.content).toBe('new text')
    expect(byId.get('m1')!.embedding).toBe(NEW_VECTOR)
    expect(invalidateFrozenArchive).toHaveBeenCalledWith('holder')
    expect(publishRealtime).toHaveBeenCalledWith('memories')
    expect(writeCommonplaceDigestsToVault).not.toHaveBeenCalled()
  })

  describe('the job child\'s copy of the index (#910)', () => {
    const tellChild = jest.fn()
    beforeEach(() => {
      tellChild.mockReset()
      setMemoryIndexChildListener(tellChild)
    })
    afterEach(() => setMemoryIndexChildListener(null))

    it('is dropped once, after the write, when an edit changes the vector', async () => {
      setup([{ ...base, id: 'm1' }])
      await updateMemory('holder', 'm1', { content: 'new text' }, { userId: 'u1' })
      expect(tellChild.mock.calls).toEqual([['holder']])
      expect(tellChild.mock.invocationCallOrder[0]).toBeGreaterThan(
        jest.mocked(memoryIndex.upsert).mock.invocationCallOrder[0],
      )
    })

    it('is left alone when the vector does not change', async () => {
      setup([{ ...base, id: 'm1' }])
      await updateMemory('holder', 'm1', { importance: 0.9 }, { userId: 'u1' })
      expect(tellChild).not.toHaveBeenCalled()
    })

    it('is left alone when the edited text cannot be embedded', async () => {
      setup([{ ...base, id: 'm1' }])
      jest.mocked(generateEmbeddingForUser).mockRejectedValue(new Error('provider down'))
      const result = await updateMemory('holder', 'm1', { content: 'new text' }, { userId: 'u1' })
      expect(result).toMatchObject({ ok: false, reason: 'embedding-failed' })
      expect(tellChild).not.toHaveBeenCalled()
    })

    it('does not fail the edit when the child cannot be told', async () => {
      const { byId } = setup([{ ...base, id: 'm1' }])
      tellChild.mockImplementation(() => { throw new Error('channel closed') })
      const result = await updateMemory('holder', 'm1', { content: 'new text' }, { userId: 'u1' })
      expect(result.ok).toBe(true)
      expect(byId.get('m1')!.content).toBe('new text')
    })
  })

  it('recomputes reinforcedImportance from the reinforcement count when importance changes', async () => {
    const { byId, memories } = setup([{ ...base, id: 'm1' }])
    await updateMemory('holder', 'm1', { importance: 0.9 }, { userId: 'u1' })
    expect(byId.get('m1')!.reinforcedImportance).toBe(calculateReinforcedImportance(0.9, 4))
    // The embedded text did not change: a plain row update, no re-embed.
    expect(generateEmbeddingForUser).not.toHaveBeenCalled()
    expect(memoryIndex.upsert).not.toHaveBeenCalled()
    expect(memories.updateForCharacter).toHaveBeenCalledTimes(1)
  })

  it('leaves reinforcedImportance alone when importance is unchanged', async () => {
    const { byId } = setup([{ ...base, id: 'm1' }])
    await updateMemory('holder', 'm1', { importance: 0.3, summary: 'new' }, { userId: 'u1' })
    expect(byId.get('m1')!.reinforcedImportance).toBe(0.4)
  })

  it('refuses related ids that are missing or belong to another character', async () => {
    setup([
      { ...base, id: 'm1' },
      { ...base, id: 'foreign', characterId: 'someone-else' },
    ])
    const result = await updateMemory('holder', 'm1', { relatedMemoryIds: ['foreign', 'ghost'] }, { userId: 'u1' })
    expect(result).toEqual({ ok: false, reason: 'invalid-related', invalidIds: ['foreign', 'ghost'] })
    expect(memoryIndex.upsert).not.toHaveBeenCalled()
    expect(getRepositories().memories.updateForCharacter).not.toHaveBeenCalled()
  })

  it('writes links on both sides: added neighbours gain the id, dropped ones lose it', async () => {
    const { byId } = setup([
      { ...base, id: 'm1', relatedMemoryIds: ['old-n'] },
      { ...base, id: 'old-n', relatedMemoryIds: ['m1'] },
      { ...base, id: 'new-n', relatedMemoryIds: [] },
    ])
    const result = await updateMemory('holder', 'm1', { relatedMemoryIds: ['new-n', 'm1'] }, { userId: 'u1' })
    expect(result.ok).toBe(true)
    expect(byId.get('m1')!.relatedMemoryIds).toEqual(['new-n'])
    expect(byId.get('new-n')!.relatedMemoryIds).toEqual(['m1'])
    expect(byId.get('old-n')!.relatedMemoryIds).toEqual([])
  })

  it('rewrites the Commonplace mirror for a hot digest, from every hot digest in its bucket', async () => {
    const embedding = new Float32Array([1, 0])
    setup([
      { ...base, id: 'd1', source: 'CONSOLIDATED', aboutCharacterId: 'otto', embedding },
      { ...base, id: 'd2', source: 'CONSOLIDATED', aboutCharacterId: 'otto', embedding, content: 'other digest' },
      { ...base, id: 'd3', source: 'CONSOLIDATED', aboutCharacterId: 'otto', embedding, tier: 'cold' },
    ])
    await updateMemory('holder', 'd1', { content: 'revised digest' }, { userId: 'u1' })

    expect(writeCommonplaceDigestsToVault).toHaveBeenCalledTimes(1)
    const input = jest.mocked(writeCommonplaceDigestsToVault).mock.calls[0][0]
    expect(input.holderCharacterId).toBe('holder')
    expect(input.files).toHaveLength(1)
    expect(input.files[0]).toMatchObject({ subjectCharacterId: 'otto', subjectName: 'Otto', isSelf: false })
    expect(input.files[0].digests.map((d) => d.content).sort()).toEqual(['other digest', 'revised digest'])
  })

  it('mirrors through the consolidation writer: same digest set, both buckets when the subject moves', async () => {
    setup([
      // An unembedded hot digest is still a hot digest: consolidation mirrors it.
      { ...base, id: 'd1', source: 'CONSOLIDATED', aboutCharacterId: 'otto', content: 'otto digest' },
      { ...base, id: 'd2', source: 'CONSOLIDATED', aboutCharacterId: 'pip', content: 'pip digest' },
    ])
    await updateMemory('holder', 'd1', { aboutCharacterId: 'pip' }, { userId: 'u1' })

    expect(writeCommonplaceDigestsToVault).toHaveBeenCalledTimes(1)
    const input = jest.mocked(writeCommonplaceDigestsToVault).mock.calls[0][0]
    const bySubject = Object.fromEntries(input.files.map((f) => [f.subjectCharacterId, f.digests.map((d) => d.content).sort()]))
    expect(bySubject).toEqual({ otto: [], pip: ['otto digest', 'pip digest'] })
    const src = require('fs').readFileSync(require('path').join(process.cwd(), 'lib/memory/admission/update-memory.ts'), 'utf8')
    expect(src).not.toMatch(/function refreshCommonplaceMirror/)
  })

  it('reports a failed re-embed instead of saving text over a stale vector', async () => {
    const { byId, memories } = setup([{ ...base, id: 'm1', relatedMemoryIds: [] }, { ...base, id: 'n1' }])
    jest.mocked(generateEmbeddingForUser).mockRejectedValue(new Error('provider down'))

    const result = await updateMemory('holder', 'm1', { content: 'new text', relatedMemoryIds: ['n1'] }, { userId: 'u1' })

    expect(result).toEqual({
      ok: false,
      reason: 'embedding-failed',
      message: 'Could not embed the edited memory: provider down',
    })
    expect(byId.get('m1')!.content).toBe('old text')
    expect(memoryIndex.upsert).not.toHaveBeenCalled()
    expect(memories.updateForCharacter).not.toHaveBeenCalled()
    expect(memories.addRelatedMemoryIds).not.toHaveBeenCalled()
    expect(byId.get('n1')!.relatedMemoryIds).toEqual([])
    expect(invalidateFrozenArchive).not.toHaveBeenCalled()
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  describe('the markers of origin among the keywords (#1021)', () => {
    const FOLD = 'from a stretch'
    const EPISODE = 'automatic episode'
    const edit = async (keywords: string[], sent: string[], more: Row = {}) => {
      const { byId } = setup([{ ...base, id: 'm1', keywords, sourceMessageId: 'a1', ...more }])
      expect((await updateMemory('holder', 'm1', { keywords: sent }, { userId: 'u1' })).ok).toBe(true)
      return byId.get('m1')!
    }

    it('keeps a fold memory\'s marker, so it still outlives its line', async () => {
      const row = await edit(['harbor', 'lantern', FOLD], ['harbor', 'lamp'])
      expect(row.keywords).toEqual(['harbor', 'lamp', FOLD])
      expect(outlivesItsLine(row as never)).toBe(true)
    })

    it('keeps an automatic episode\'s marker', async () => {
      const row = await edit(['harbor', EPISODE], [], { kind: 'episodic' })
      expect(row.keywords).toEqual([EPISODE])
      expect(outlivesItsLine(row as never)).toBe(true)
    })

    it('does not let an edit mark a turn\'s own memory', async () => {
      const row = await edit(['harbor'], ['harbor', FOLD, ' Automatic Episode '])
      expect(row.keywords).toEqual(['harbor'])
      expect(outlivesItsLine(row as never)).toBe(false)
    })

    it('keeps it when the text is edited too, and leaves the list alone when no keywords are sent', async () => {
      const { byId } = setup([{ ...base, id: 'm1', keywords: ['harbor', FOLD] }])
      await updateMemory('holder', 'm1', { content: 'new text' }, { userId: 'u1' })
      expect(byId.get('m1')!.keywords).toEqual(['harbor', FOLD])
      await updateMemory('holder', 'm1', { content: 'newer text', keywords: ['pier'] }, { userId: 'u1' })
      expect(byId.get('m1')).toMatchObject({ content: 'newer text', keywords: ['pier', FOLD] })
    })
  })

  it('returns not-found for a memory of another character', async () => {
    setup([{ ...base, id: 'm1' }])
    expect(await updateMemory('someone-else', 'm1', { content: 'x' }, { userId: 'u1' })).toEqual({
      ok: false,
      reason: 'not-found',
    })
  })

  describe('keystones (inner-circle-recall.md C5)', () => {
    const keystones = (about: string | null, n: number) =>
      Array.from({ length: n }, (_, i) => ({ ...base, id: `k${i}`, aboutCharacterId: about, keystone: true }))

    it('marks a row a keystone and invalidates the archive', async () => {
      const { byId } = setup([{ ...base, id: 'm1' }])
      const result = await updateMemory('holder', 'm1', { keystone: true }, { userId: 'u1' })
      expect(result.ok).toBe(true)
      expect(byId.get('m1')!.keystone).toBe(true)
      expect(invalidateFrozenArchive).toHaveBeenCalledWith('holder')
    })

    it('refuses a sixth keystone about one subject, and writes nothing', async () => {
      const { byId, memories } = setup([...keystones('otto', 5), { ...base, id: 'm1', aboutCharacterId: 'otto' }])
      const result = await updateMemory('holder', 'm1', { keystone: true }, { userId: 'u1' })
      expect(result).toEqual({ ok: false, reason: 'keystone-refused', message: expect.stringContaining('at most 5') })
      expect(byId.get('m1')!.keystone).toBeUndefined()
      expect(memories.updateForCharacter).not.toHaveBeenCalled()
    })

    it('counts self keystones together, whether about the holder or about no one', async () => {
      setup([...keystones(null, 3), ...keystones('holder', 2).map((r, i) => ({ ...r, id: `s${i}` })), { ...base, id: 'm1' }])
      const result = await updateMemory('holder', 'm1', { keystone: true }, { userId: 'u1' })
      expect(result.ok).toBe(false)
    })

    it('refuses moving a keystone onto a full subject, but lets an ordinary edit of one through', async () => {
      setup([...keystones('otto', 5), { ...base, id: 'k-pip', aboutCharacterId: 'pip', keystone: true }])
      expect((await updateMemory('holder', 'k-pip', { aboutCharacterId: 'otto' }, { userId: 'u1' })).ok).toBe(false)
      expect((await updateMemory('holder', 'k0', { importance: 0.9 }, { userId: 'u1' })).ok).toBe(true)
    })

    it('refuses to mark an archived (cold) row', async () => {
      setup([{ ...base, id: 'm1', tier: 'cold' }])
      const result = await updateMemory('holder', 'm1', { keystone: true }, { userId: 'u1' })
      expect(result).toEqual({ ok: false, reason: 'keystone-refused', message: expect.stringContaining('archived') })
    })

    it('always lets a keystone be unmarked', async () => {
      const { byId } = setup(keystones('otto', 5))
      expect((await updateMemory('holder', 'k0', { keystone: false }, { userId: 'u1' })).ok).toBe(true)
      expect(byId.get('k0')!.keystone).toBe(false)
    })
  })
})

// #1076: the provider can take a while, and the row may be edited meanwhile.
describe('a memory that changes while its edit is being embedded', () => {
  beforeEach(() => jest.clearAllMocks())

  /** Run `change` during each embedding call; the vector answered names the text it was made from. */
  const whileEmbedding = (...changes: Array<() => void>) => {
    const vectors = new Map<unknown, string>()
    jest.mocked(generateEmbeddingForUser).mockImplementation((async (text: string) => {
      const embedding = new Float32Array([1])
      vectors.set(embedding, text)
      await new Promise((resolve) => setImmediate(resolve))
      changes.shift()?.()
      return { embedding }
    }) as never)
    return vectors
  }
  const marlow = { ...base, id: 'm1', content: 'Marlow keeps the key.', summary: 'The key', keywords: ['key'] }
  const replaceMarlow = async (row: Row) => {
    const events: MemoryRewriteEvent[] = []
    await rewriteMemories([row] as never, createTextMatcher('Marlow', 'Harlow'), 'u1', (event) => { events.push(event) })
    return events
  }

  it('replaces the term in the text as it was corrected meanwhile, and counts what it wrote', async () => {
    const { byId } = setup([marlow])
    const vectors = whileEmbedding(() => {
      byId.get('m1')!.content = 'Marlow lost the key. Poor Marlow.'
    })

    const events = await replaceMarlow(marlow)

    const row = byId.get('m1')!
    expect(row.content).toBe('Harlow lost the key. Poor Harlow.')
    expect(vectors.get(row.embedding)).toBe('The key\n\nHarlow lost the key. Poor Harlow.')
    expect(events).toMatchObject([{ kind: 'changed', plan: { occurrences: 2 }, reembedded: true }])
  })

  it('keeps a keywords-only edit, with the term replaced in the new list and nothing embedded twice', async () => {
    const row = { ...marlow, keywords: ['Marlow'] }
    const { byId } = setup([row])
    whileEmbedding(() => { byId.get('m1')!.keywords = ['Marlow', 'lighthouse'] })

    await replaceMarlow(row)

    expect(byId.get('m1')).toMatchObject({ content: 'Harlow keeps the key.', keywords: ['Harlow', 'lighthouse'] })
    expect(generateEmbeddingForUser).toHaveBeenCalledTimes(1)
  })

  it('leaves a memory whose term was edited away meanwhile', async () => {
    const { byId } = setup([marlow])
    whileEmbedding(() => { byId.get('m1')!.content = 'Someone keeps the key.' })
    expect(await replaceMarlow(marlow)).toMatchObject([{ kind: 'gone' }])
    expect(byId.get('m1')!.content).toBe('Someone keeps the key.')
  })

  it('reports a memory that never settles as an error', async () => {
    const { byId } = setup([marlow])
    let n = 0
    const change = () => { byId.get('m1')!.content = `Marlow, take ${++n}` }
    whileEmbedding(change, change, change, change)
    expect(await replaceMarlow(marlow)).toMatchObject([{ kind: 'error', message: expect.stringContaining('kept changing') }])
    expect(byId.get('m1')!.content).toBe('Marlow, take 3')
  })

  it('keeps both edits when they change different fields, and embeds the final text', async () => {
    const { byId } = setup([{ ...base, id: 'm1' }])
    const vectors = whileEmbedding(() => { byId.get('m1')!.content = 'corrected text' })

    // The content is sent too, unchanged: that is not an edit of it.
    const result = await updateMemory('holder', 'm1', { summary: 'new', content: 'old text' }, { userId: 'u1' })

    expect(result.ok).toBe(true)
    const row = byId.get('m1')!
    expect(row).toMatchObject({ summary: 'new', content: 'corrected text' })
    expect(vectors.get(row.embedding)).toBe('new\n\ncorrected text')
  })

  // An API caller may send every field: one left as it was is not an edit of it.
  it.each<[string, Row, Row]>([
    ['importance', { importance: 0.5 }, { importance: 0.9, reinforcedImportance: 0.95 }],
    ['a keystone mark set', { keystone: false }, { keystone: true }],
    ['a keystone mark cleared', { keystone: true }, { keystone: false }],
    ['the subject', { aboutCharacterId: null }, { aboutCharacterId: 'subject-2' }],
    ['the chat', { chatId: null }, { chatId: 'chat-2' }],
    ['tags', { tags: ['t1'] }, { tags: ['t1', 't2'] }],
    ['links', { relatedMemoryIds: ['m2'] }, { relatedMemoryIds: ['m2', 'm3'] }],
  ])('keeps a change made meanwhile to a field the edit sent back as it was: %s', async (_field, sent, changed) => {
    const { byId } = setup([{ ...base, id: 'm1', ...sent }, { ...base, id: 'm2' }, { ...base, id: 'm3' }])
    whileEmbedding(() => { Object.assign(byId.get('m1')!, changed) })

    const result = await updateMemory('holder', 'm1', { content: 'new', ...sent }, { userId: 'u1' })

    expect(result.ok).toBe(true)
    expect(byId.get('m1')).toMatchObject({ content: 'new', ...changed })
  })

  it('still wins on a field it did change', async () => {
    const { byId } = setup([{ ...base, id: 'm1', importance: 0.5 }])
    whileEmbedding(() => { byId.get('m1')!.importance = 0.9 })
    await updateMemory('holder', 'm1', { content: 'new', importance: 0.7 }, { userId: 'u1' })
    expect(byId.get('m1')).toMatchObject({ content: 'new', importance: 0.7 })
  })

  it('does not take a write refused for changed text as a memory that is gone', async () => {
    const { byId } = setup([{ ...base, id: 'm1' }])
    const honest = jest.mocked(memoryIndex.upsert).getMockImplementation()!
    // Changed between the read before the write and the write itself.
    jest.mocked(memoryIndex.upsert).mockImplementationOnce(async (...args) => {
      byId.get('m1')!.content = 'corrected text'
      return honest(...args)
    })
    const result = await updateMemory('holder', 'm1', { summary: 'new' }, { userId: 'u1' })
    expect(result.ok).toBe(true)
    expect(byId.get('m1')).toMatchObject({ summary: 'new', content: 'corrected text' })
    expect(generateEmbeddingForUser).toHaveBeenLastCalledWith('new\n\ncorrected text', undefined, expect.anything())
  })

  it('answers not-found when the memory is deleted meanwhile', async () => {
    const { byId } = setup([{ ...base, id: 'm1' }])
    whileEmbedding(() => { byId.delete('m1') })
    expect(await updateMemory('holder', 'm1', { summary: 'new' }, { userId: 'u1' })).toEqual({ ok: false, reason: 'not-found' })
    expect(memoryIndex.upsert).not.toHaveBeenCalled()
  })

  it('gives up after three embeddings and writes nothing', async () => {
    const { byId, memories } = setup([{ ...base, id: 'm1' }])
    let n = 0
    const change = () => { byId.get('m1')!.content = `text ${++n}` }
    whileEmbedding(change, change, change, change)

    const result = await updateMemory('holder', 'm1', { summary: 'new' }, { userId: 'u1' })

    expect(result).toMatchObject({ ok: false, reason: 'changed-meanwhile' })
    expect(generateEmbeddingForUser).toHaveBeenCalledTimes(3)
    expect(memories.updateForCharacter).not.toHaveBeenCalled()
    expect(byId.get('m1')).toMatchObject({ summary: 'old', content: 'text 3' })
    expect(publishRealtime).not.toHaveBeenCalled()
  })
})

// #1095: the row was changed while the editor stood open, before the edit arrived.
describe('an edit that says what its editor had loaded', () => {
  beforeEach(() => jest.clearAllMocks())

  const edit = (patch: Row, loaded: Row) => updateMemory('holder', 'm1', patch, { userId: 'u1', loaded })

  it.each<[string, Row, Row, Row]>([
    ['summary', { summary: 'theirs' }, { summary: 'mine' }, { summary: 'old' }],
    ['content', { content: 'theirs' }, { content: 'mine' }, { content: 'old text' }],
    ['keywords', { keywords: ['theirs'] }, { keywords: ['mine'] }, { keywords: ['tea'] }],
    ['importance', { importance: 0.9 }, { importance: 0.3 }, { importance: 0.5 }],
  ])('refuses to write over someone else’s change of the %s', async (field, theirs, mine, loaded) => {
    const { byId, memories } = setup([{ ...base, id: 'm1', ...theirs }])
    expect(await edit(mine, loaded)).toMatchObject({ ok: false, reason: 'edited-elsewhere', fields: [field] })
    expect(byId.get('m1')).toMatchObject(theirs)
    expect(memories.updateForCharacter).not.toHaveBeenCalled()
    expect(generateEmbeddingForUser).not.toHaveBeenCalled()
    expect(publishRealtime).not.toHaveBeenCalled()
  })

  it('writes one field beside someone else’s change of another', async () => {
    const { byId } = setup([{ ...base, id: 'm1', content: 'theirs', importance: 0.5 }])
    expect((await edit({ importance: 0.9 }, { importance: 0.5 })).ok).toBe(true)
    expect(byId.get('m1')).toMatchObject({ content: 'theirs', importance: 0.9 })
  })

  it('refuses a field changed by someone else while the edit was being embedded', async () => {
    const { byId } = setup([{ ...base, id: 'm1' }])
    jest.mocked(generateEmbeddingForUser).mockImplementationOnce((async () => {
      byId.get('m1')!.content = 'theirs'
      return { embedding: NEW_VECTOR }
    }) as never)
    expect(await edit({ content: 'mine' }, { content: 'old text' })).toMatchObject({ ok: false, reason: 'edited-elsewhere' })
    expect(byId.get('m1')!.content).toBe('theirs')
  })

  it('takes no offence at a field that already says what the edit says', async () => {
    const { byId } = setup([{ ...base, id: 'm1', summary: 'same', keystone: true }])
    expect((await edit({ summary: 'same', keystone: true }, { summary: 'old', keystone: false })).ok).toBe(true)
    expect(byId.get('m1')).toMatchObject({ summary: 'same', keystone: true })
  })

  it('does not count a marker of origin as a change of the keywords', async () => {
    const { byId } = setup([{ ...base, id: 'm1', keywords: ['tea', 'automatic episode'] }])
    expect((await edit({ keywords: ['cake'] }, { keywords: ['tea'] })).ok).toBe(true)
    expect(byId.get('m1')!.keywords).toEqual(['cake', 'automatic episode'])
  })
})

// edit_memory from an autonomous room runs in the job child; the chokepoint
// publishes and invalidates parent-side, so the child asks the parent.
describe('requestMemoryEdit', () => {
  const request = { characterId: 'holder', memoryId: 'm1', patch: { content: 'new text' }, userId: 'u1' }

  beforeEach(() => {
    jest.mocked(callHost).mockClear()
  })

  afterEach(() => {
    delete process.env.QUILLTAP_JOB_CHILD
  })

  it('asks the parent over host-RPC from the job child, and writes nothing itself', async () => {
    const { memories } = setup([{ ...base, id: 'm1' }])
    process.env.QUILLTAP_JOB_CHILD = '1'
    jest.mocked(callHost).mockResolvedValue({ ok: true, memory: { id: 'm1' } })
    await requestMemoryEdit(request)
    expect(callHost).toHaveBeenCalledWith('editMemory', request)
    expect(memories.updateForCharacter).not.toHaveBeenCalled()
  })

  it('edits in the parent through updateMemory and returns the row without its vector', async () => {
    const { byId } = setup([{ ...base, id: 'm1' }])
    const result = await requestMemoryEdit(request)
    expect(callHost).not.toHaveBeenCalled()
    expect(byId.get('m1')!.content).toBe('new text')
    expect(byId.get('m1')!.embedding).toBe(NEW_VECTOR)
    expect(result.ok).toBe(true)
    expect(result.ok && 'embedding' in result.memory).toBe(false)
  })
})
