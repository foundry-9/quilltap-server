/** The markers of origin among a memory's keywords, and what they decide (#1021, #1022). */

import {
  AUTOMATIC_EPISODE_KEYWORD as EPISODE,
  FOLD_MEMORY_KEYWORD as FOLD,
  isLineBound,
  isOriginKeyword,
  keepOriginKeywords,
  withoutOriginKeywords,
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

it('isLineBound is a turn\'s own memory and nothing that outlives its line', () => {
  const turn = { source: 'AUTO' as const, kind: 'semantic' as const, sourceMessageId: 'msg-1', keywords: ['harbor'] }
  expect(isLineBound(turn)).toBe(true)
  expect(isLineBound({ ...turn, keywords: [FOLD] })).toBe(false)
  expect(isLineBound({ ...turn, kind: 'episodic', keywords: [EPISODE] })).toBe(false)
  expect(isLineBound({ ...turn, keystone: true })).toBe(false)
  expect(isLineBound({ ...turn, sceneCloseId: 'close-1' })).toBe(false)
  expect(isLineBound({ ...turn, source: 'MANUAL' })).toBe(false)
  expect(isLineBound({ ...turn, sourceMessageId: null })).toBe(false)
})
