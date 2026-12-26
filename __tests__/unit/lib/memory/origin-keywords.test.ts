/** The markers of origin among a memory's keywords, and what they decide (#1021, #1022). */

import {
  AUTOMATIC_EPISODE_KEYWORD as EPISODE,
  FOLD_MEMORY_KEYWORD as FOLD,
  foldRelation,
  isLineBound,
  isOriginKeyword,
  keepOriginKeywords,
  withoutOriginKeywords,
  type FoldRelation,
  type LineFields,
} from '@/lib/memory/origin-keywords'

describe('keepOriginKeywords', () => {
  it.each<[string, string[] | null, string[], string[]]>([
    ['adds back a marker left out', ['harbor', FOLD], ['pier'], ['pier', FOLD]],
    ['keeps one sent back in its place', ['harbor', FOLD, 'present'], ['pier', FOLD, 'present'], ['pier', FOLD, 'present']],
    ['stores a respelled marker as it was, once', [FOLD], [' From a Stretch ', 'pier', FOLD], [FOLD, 'pier']],
    ['drops a marker the row lacks', [FOLD], ['pier', EPISODE], ['pier', FOLD]],
    ['drops one sent to a row with no keywords', null, ['pier', FOLD], ['pier']],
    ['leaves ordinary words alone, `resolved` included', ['resolved', 'home stretch'], ['stretch', 'stretch'], ['stretch', 'stretch']],
  ])('%s', (_label, existing, next, stored) => {
    expect(keepOriginKeywords(existing, next)).toEqual(stored)
  })
})

it('withoutOriginKeywords leaves out the markers and nothing else', () => {
  expect(withoutOriginKeywords(['harbor', FOLD, 'home stretch', EPISODE, 'resolved'])).toEqual(['harbor', 'home stretch', 'resolved'])
  expect(withoutOriginKeywords(undefined)).toEqual([])
  expect(isOriginKeyword('stretch')).toBe(false)
})

it('isLineBound is a memory that goes when its line is rewritten, and nothing that outlives it', () => {
  const turn = { source: 'AUTO' as const, kind: 'semantic' as const, sourceMessageId: 'msg-1', keywords: ['harbor'] }
  expect(isLineBound(turn)).toBe(true)
  expect(isLineBound({ ...turn, keywords: [FOLD] })).toBe(false)
  expect(isLineBound({ ...turn, kind: 'episodic', keywords: [EPISODE] })).toBe(false)
  expect(isLineBound({ ...turn, keystone: true })).toBe(false)
  expect(isLineBound({ ...turn, sceneCloseId: 'close-1' })).toBe(false)
  expect(isLineBound({ ...turn, source: 'MANUAL' })).toBe(true)
  expect(isLineBound({ ...turn, source: 'CONSOLIDATED' })).toBe(false)
  expect(isLineBound({ ...turn, sourceMessageId: null })).toBe(false)
})

describe('foldRelation: what a row may take in, by what an edited line retires (#1022)', () => {
  const line: LineFields = { source: 'AUTO', kind: 'semantic', sourceMessageId: 'msg-1', keywords: ['harbor'] }
  const sameLine: LineFields = { ...line, keywords: ['pier'] }
  const otherLine: LineFields = { ...line, sourceMessageId: 'msg-2' }
  const fact: LineFields = { ...line, source: 'MANUAL', sourceMessageId: 'fact-1' }
  const stretch: LineFields = { ...line, keywords: ['harbor', FOLD] }
  const episode: LineFields = { ...line, kind: 'episodic', keywords: [EPISODE] }
  const close: LineFields = { ...line, kind: 'episodic', sceneCloseId: 'close-1' }
  const keystone: LineFields = { ...line, keystone: true }
  const noLine: LineFields = { ...line, sourceMessageId: null }
  const manual: LineFields = { source: 'MANUAL', sourceMessageId: null }
  const digest: LineFields = { source: 'CONSOLIDATED', sourceMessageId: null }

  it.each<[string, LineFields, LineFields, FoldRelation]>([
    ['a keystone, another line', keystone, otherLine, 'free'],
    ['a keystone, a stretch', keystone, stretch, 'free'],
    ['a line, the same line', line, sameLine, 'free'],
    ['a line, another line', line, otherLine, 'count-only'],
    ['a line, an established fact', line, fact, 'count-only'],
    ['an established fact, a turn', fact, line, 'count-only'],
    ['an established fact, a stretch', fact, stretch, 'never'],
    ['a line, a stretch', line, stretch, 'never'],
    ['a line, an episode', line, episode, 'never'],
    ['a line, a closed scene', line, close, 'never'],
    ['a line, no line', line, noLine, 'never'],
    ['a stretch, a line', stretch, line, 'never'],
    ['a stretch, a stretch', stretch, { ...stretch, sourceMessageId: 'msg-2' }, 'free'],
    ['an episode, a line', episode, line, 'count-only'],
    ['a closed scene, a line', close, line, 'count-only'],
    ['a closed scene, an episode', close, episode, 'free'],
    ['a hand-written row with no line, a line', manual, line, 'free'],
    ['a digest, a line', digest, line, 'free'],
    ['an extracted row with no line, a line', noLine, line, 'free'],
  ])('%s', (_label, taker, giver, relation) => {
    expect(foldRelation(taker, giver)).toBe(relation)
  })
})
