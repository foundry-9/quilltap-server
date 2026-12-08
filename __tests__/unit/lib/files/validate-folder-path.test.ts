/**
 * `validateFolderPath` (refactor 4.17 spec §5.8, Phase 10): a path is refused
 * for traversal only when one of its segments, split on `/` or `\`, is exactly
 * `..`. Dots inside a folder name are a name, not a climb.
 */

import { describe, it, expect } from '@jest/globals'
import { validateFolderPath } from '@/lib/files/folder-utils'

const TRAVERSAL = 'Path traversal (..) is not allowed'

describe('validateFolderPath', () => {
  it.each(['a/b..c', '/a/b..c/', 'Notes/Hmm..', '/Notes/Hmm../', 'v1..v2', '/releases/v1..v2/', '...', '/a/.../b/', '..hidden'])(
    'accepts %p, whose dots are part of a name',
    (path) => {
      expect(validateFolderPath(path)).toEqual({ isValid: true })
    },
  )

  it.each(['..', '/..', '../a', '/a/../b/', 'a/..', '/a/b/../', 'a\\..\\b', '..\\a', 'a/b\\..'])(
    'refuses %p, which has a `..` segment',
    (path) => {
      expect(validateFolderPath(path)).toEqual({ isValid: false, error: TRAVERSAL })
    },
  )

  it('still refuses an empty path and invalid characters', () => {
    expect(validateFolderPath('').isValid).toBe(false)
    expect(validateFolderPath('/a/b?c/').error).toBe('Path contains invalid characters')
  })
})
