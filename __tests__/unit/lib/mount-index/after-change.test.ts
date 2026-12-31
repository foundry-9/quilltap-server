/** A step after a change that was made (`lib/mount-index/after-change.ts`, refactor 5.1, S9.P2). */

import { afterChange } from '@/lib/mount-index/after-change'
import { FileOpError } from '@/lib/mount-index/file-op-error'

describe('afterChange', () => {
  it('answers what the step answers', async () => {
    await expect(afterChange('look', {}, async () => 'found', 'nothing')).resolves.toBe('found')
  })

  it('answers `otherwise` when the step fails, or throws before its first wait', async () => {
    await expect(afterChange('look', {}, async () => { throw new Error('disk I/O error') }, 'nothing')).resolves.toBe('nothing')
    await expect(afterChange('look', {}, () => { throw new Error('disk I/O error') }, 'nothing')).resolves.toBe('nothing')
  })

  it('passes on what a look that succeeded has found', async () => {
    const found = new FileOpError('Not visible after write', 'VERIFY_FAILED')
    await expect(afterChange('look', {}, async () => { throw found }, 'nothing')).rejects.toBe(found)
  })
})
