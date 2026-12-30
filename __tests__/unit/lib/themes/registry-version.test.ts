/**
 * Tests for lib/themes/registry-client.ts version functions
 */

import { parseVersion, isNewerVersion } from '@/lib/themes/registry-client'
import { isThemeUpdate } from '@/lib/themes/theme-files'
import type { ThemeBundleIndexEntry } from '@/lib/themes/types'

describe('parseVersion', () => {
  describe('valid versions', () => {
    it('parses valid "1.2.3"', () => {
      expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 })
    })

    it('strips v prefix from "v1.2.3"', () => {
      expect(parseVersion('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 })
    })

    it('parses "0.0.0"', () => {
      expect(parseVersion('0.0.0')).toEqual({ major: 0, minor: 0, patch: 0 })
    })

    it('parses large numbers "10.20.30"', () => {
      expect(parseVersion('10.20.30')).toEqual({ major: 10, minor: 20, patch: 30 })
    })

    it('ignores pre-release suffix in "1.2.3-beta"', () => {
      expect(parseVersion('1.2.3-beta')).toEqual({ major: 1, minor: 2, patch: 3 })
    })

    it('only takes first 3 parts of "1.2.3.4"', () => {
      expect(parseVersion('1.2.3.4')).toEqual({ major: 1, minor: 2, patch: 3 })
    })
  })

  describe('invalid versions', () => {
    it('returns null for "abc"', () => {
      expect(parseVersion('abc')).toBeNull()
    })

    it('returns null for empty string', () => {
      expect(parseVersion('')).toBeNull()
    })

    it('returns null for "1.2" (only 2 parts)', () => {
      expect(parseVersion('1.2')).toBeNull()
    })

    it('returns null for "v" alone', () => {
      expect(parseVersion('v')).toBeNull()
    })

    it('returns null for non-numeric parts', () => {
      expect(parseVersion('a.b.c')).toBeNull()
    })
  })
})

describe('isNewerVersion', () => {
  describe('major version differences', () => {
    it('returns true for major bump "1.0.0" vs "2.0.0"', () => {
      expect(isNewerVersion('1.0.0', '2.0.0')).toBe(true)
    })

    it('returns false for major downgrade "2.0.0" vs "1.0.0"', () => {
      expect(isNewerVersion('2.0.0', '1.0.0')).toBe(false)
    })
  })

  describe('minor version differences', () => {
    it('returns true for minor bump "1.0.0" vs "1.1.0"', () => {
      expect(isNewerVersion('1.0.0', '1.1.0')).toBe(true)
    })

    it('returns false for minor downgrade "1.1.0" vs "1.0.0"', () => {
      expect(isNewerVersion('1.1.0', '1.0.0')).toBe(false)
    })
  })

  describe('patch version differences', () => {
    it('returns true for patch bump "1.0.0" vs "1.0.1"', () => {
      expect(isNewerVersion('1.0.0', '1.0.1')).toBe(true)
    })

    it('returns false for patch downgrade "1.0.1" vs "1.0.0"', () => {
      expect(isNewerVersion('1.0.1', '1.0.0')).toBe(false)
    })
  })

  describe('same versions', () => {
    it('returns false for identical versions "1.2.3"', () => {
      expect(isNewerVersion('1.2.3', '1.2.3')).toBe(false)
    })

    it('returns false for "1.0.0" vs "1.0.0"', () => {
      expect(isNewerVersion('1.0.0', '1.0.0')).toBe(false)
    })
  })

  describe('with v prefix', () => {
    it('handles v prefix in both versions', () => {
      expect(isNewerVersion('v1.0.0', 'v2.0.0')).toBe(true)
    })

    it('handles v prefix in first version', () => {
      expect(isNewerVersion('v1.0.0', '2.0.0')).toBe(true)
    })

    it('handles v prefix in second version', () => {
      expect(isNewerVersion('1.0.0', 'v2.0.0')).toBe(true)
    })
  })

  describe('invalid versions fallback', () => {
    it('returns true for invalid versionA and different versionB', () => {
      expect(isNewerVersion('abc', '1.0.0')).toBe(true)
    })

    it('returns false for invalid versionA and same versionB', () => {
      expect(isNewerVersion('abc', 'abc')).toBe(false)
    })

    it('returns true for both invalid but different strings', () => {
      expect(isNewerVersion('xyz', 'abc')).toBe(true)
    })

    it('returns true when versionA invalid and versionB valid', () => {
      expect(isNewerVersion('invalid', '1.2.3')).toBe(true)
    })
  })

  describe('complex versions', () => {
    it('handles "1.2.3-beta" vs "1.2.4"', () => {
      expect(isNewerVersion('1.2.3-beta', '1.2.4')).toBe(true)
    })

    it('handles "1.2.3" vs "1.2.3-beta"', () => {
      expect(isNewerVersion('1.2.3', '1.2.3-beta')).toBe(false)
    })

    // #601 — prereleases order by semver precedence, not by the triple alone.
    it('offers the release over its own prerelease "1.2.0-beta.1" vs "1.2.0"', () => {
      expect(isNewerVersion('1.2.0-beta.1', '1.2.0')).toBe(true)
    })

    it('offers the next prerelease "1.2.0-beta.1" vs "1.2.0-beta.2"', () => {
      expect(isNewerVersion('1.2.0-beta.1', '1.2.0-beta.2')).toBe(true)
    })

    it('does not offer an older prerelease "1.2.0-beta.2" vs "1.2.0-beta.1"', () => {
      expect(isNewerVersion('1.2.0-beta.2', '1.2.0-beta.1')).toBe(false)
    })
  })
})

describe('isThemeUpdate (#1455)', () => {
  const entry = (overrides: Partial<ThemeBundleIndexEntry>): ThemeBundleIndexEntry => ({
    id: 'moss',
    version: '1.0.0',
    installedAt: '2026-01-01T00:00:00.000Z',
    source: 'registry',
    sourceUrl: null,
    registrySource: 'Official',
    signatureVerified: false,
    ...overrides,
  })

  it('offers a newer version of a registry-installed theme', () => {
    expect(isThemeUpdate(entry({ version: '1.0.0', source: 'registry' }), '2.0.0')).toBe(true)
  })

  it('does not offer a lower or equal version of a registry-installed theme', () => {
    expect(isThemeUpdate(entry({ version: '2.0.0', source: 'registry' }), '1.0.0')).toBe(false)
    expect(isThemeUpdate(entry({ version: '2.0.0', source: 'registry' }), '2.0.0')).toBe(false)
  })

  it('does not offer an update for a theme installed from a file or url', () => {
    expect(isThemeUpdate(entry({ version: '1.0.0', source: 'file' }), '2.0.0')).toBe(false)
    expect(isThemeUpdate(entry({ version: '1.0.0', source: 'url' }), '2.0.0')).toBe(false)
  })

  it('offers a differing non-semver version for a registry-installed theme, as isNewerVersion does', () => {
    expect(isThemeUpdate(entry({ version: 'nightly-1', source: 'registry' }), 'nightly-2')).toBe(true)
    expect(isThemeUpdate(entry({ version: 'nightly-1', source: 'registry' }), 'nightly-1')).toBe(false)
  })
})
