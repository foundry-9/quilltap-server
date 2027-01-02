/**
 * How `invalidateFrozenArchive` tells the job child to drop its own archives
 * (L099). The whole path is in frozen-archive-reaches-child.integration.test.ts.
 */

import { invalidateAllFrozenArchives, invalidateFrozenArchive } from '@/lib/memory/recall/archive'
import { setFrozenArchiveChildListener } from '@/lib/memory/recall/child-archive'
import { defineFence } from '../../../helpers/fence'

describe('the job child\'s frozen archives', () => {
  afterEach(() => setFrozenArchiveChildListener(null))

  it('are dropped although this process holds none for the character', () => {
    const listener = jest.fn()
    setFrozenArchiveChildListener(listener)
    invalidateFrozenArchive('char-1')
    setFrozenArchiveChildListener(null)
    invalidateFrozenArchive('char-2')
    expect(listener.mock.calls).toEqual([['char-1']])
  })

  it('cannot fail the change that has landed', () => {
    setFrozenArchiveChildListener(() => { throw new Error('channel closed') })
    expect(() => invalidateFrozenArchive('char-1')).not.toThrow()
  })

  it('are not asked about by the wipe, which has stopped the child', () => {
    const listener = jest.fn()
    setFrozenArchiveChildListener(listener)
    invalidateAllFrozenArchives()
    expect(listener).not.toHaveBeenCalled()
  })

  it('hear of a drop through a listener registered by another copy of the module', () => {
    const listener = jest.fn()
    jest.isolateModules(() => {
      const copy = require('@/lib/memory/recall/child-archive') as typeof import('@/lib/memory/recall/child-archive')
      copy.setFrozenArchiveChildListener(listener)
    })
    invalidateFrozenArchive('char-1')
    expect(listener).toHaveBeenCalledWith('char-1')
  })
})

defineFence({
  name: 'the job child is told to drop an archive only by invalidateFrozenArchive',
  door: 'call invalidateFrozenArchive (lib/memory/recall/archive.ts), which drops the copy of both processes',
  roots: ['lib', 'server'],
  exclude: ['lib/memory/recall/child-archive.ts'],
  sees: ['lib/memory/recall/archive.ts', 'lib/background-jobs/host/job-dispatcher.ts'],
  find: [/\bdropChildFrozenArchive\(/, /\bnotifyChild\(\s*'frozenArchive'/],
  allowed: {
    'lib/memory/recall/archive.ts#invalidateFrozenArchive': { reason: 'the door itself', matches: 1 },
    'lib/background-jobs/host/job-dispatcher.ts#startDispatcher': { reason: 'registers the listener that sends the message', matches: 1 },
  },
  catches: ['dropChildFrozenArchive(characterId)', "notifyChild('frozenArchive', characterId)"],
  passes: ['invalidateFrozenArchive(characterId)', "notifyChild('vectorStore', characterId)"],
})
