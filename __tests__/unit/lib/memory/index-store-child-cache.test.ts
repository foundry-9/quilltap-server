/**
 * #910: how parent-side memory writes tell the job child to drop its cached
 * index for a character.
 */

import { dropChildMemoryIndex, setMemoryIndexChildListener } from '@/lib/memory/index-store/child-cache'
import { readSourceFiles } from '../../../helpers/source-tree'

describe('dropChildMemoryIndex', () => {
  afterEach(() => setMemoryIndexChildListener(null))

  it('does nothing with no listener', () => {
    expect(() => dropChildMemoryIndex('char-1')).not.toThrow()
  })

  it('hands the character id to the registered listener, and to no cleared one', () => {
    const listener = jest.fn()
    setMemoryIndexChildListener(listener)
    dropChildMemoryIndex('char-1')
    setMemoryIndexChildListener(null)
    dropChildMemoryIndex('char-2')
    expect(listener.mock.calls).toEqual([['char-1']])
  })

  it('swallows a listener that throws: the write has already landed', () => {
    setMemoryIndexChildListener(() => { throw new Error('channel closed') })
    expect(() => dropChildMemoryIndex('char-1')).not.toThrow()
  })

  it('reaches a listener registered through another copy of the module', () => {
    const listener = jest.fn()
    jest.isolateModules(() => {
      const copy = require('@/lib/memory/index-store/child-cache') as typeof import('@/lib/memory/index-store/child-cache')
      copy.setMemoryIndexChildListener(listener)
    })
    dropChildMemoryIndex('char-1')
    expect(listener).toHaveBeenCalledWith('char-1')
  })

  it('is the only way lib/memory drops the job child\'s copy', () => {
    const offenders = readSourceFiles({ roots: ['lib/memory'] })
      .filter(({ text }) => /\bnotifyChild\b/.test(text))
      .map(({ rel }) => rel)
    expect(offenders).toEqual([])
  })
})
