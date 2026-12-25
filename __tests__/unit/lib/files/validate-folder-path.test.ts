/**
 * `validateFolderPath` (refactor 4.17 spec §5.8, Phase 10): a path is refused
 * for traversal only when one of its segments, split on `/` or `\`, is exactly
 * `..`. Dots inside a folder name are a name, not a climb.
 */

import { describe, it, expect } from '@jest/globals'
import { normalizeFolderPath, validateFolderPath } from '@/lib/files/folder-utils'
import { normalizeAndValidateFolderPath } from '@/server/routes/v1/files/shared'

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

/**
 * #537: `normalizeFolderPath` once deleted every `..` substring, so
 * `Notes/Hmm..` was stored as `/Notes/Hmm/` and `a/b..c` as `/a/bc/`. It now
 * drops only a whole `..` segment, and the upload door validates the raw path
 * before normalizing it.
 */
describe('normalizeFolderPath keeps dots inside a name (#537)', () => {
  it.each([
    ['Notes/Hmm..', '/Notes/Hmm../'],
    ['a/b..c', '/a/b..c/'],
    ['/releases/v1..v2/', '/releases/v1..v2/'],
    ['...', '/.../'],
  ])('%p normalizes to %p', (input, expected) => {
    expect(normalizeFolderPath(input)).toBe(expected)
  })

  it.each([
    ['a/../b', '/a/b/'],
    ['../a', '/a/'],
    ['..', '/'],
    ['a/b\\..', '/a/'],
  ])('drops the whole `..` segment of %p', (input, expected) => {
    expect(normalizeFolderPath(input)).toBe(expected)
  })
})

describe('normalizeAndValidateFolderPath (#537)', () => {
  it('keeps a name with dots', () => {
    expect(normalizeAndValidateFolderPath('Notes/Hmm..')).toEqual({ success: true, folderPath: '/Notes/Hmm../' })
    expect(normalizeAndValidateFolderPath('a/b..c')).toEqual({ success: true, folderPath: '/a/b..c/' })
  })

  it('refuses a `..` segment instead of dropping it', () => {
    expect(normalizeAndValidateFolderPath('a/../b')).toEqual({ success: false, error: TRAVERSAL })
  })

  it('answers root for no path', () => {
    expect(normalizeAndValidateFolderPath(null)).toEqual({ success: true, folderPath: '/' })
  })
})
