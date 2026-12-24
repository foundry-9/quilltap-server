/**
 * @jest-environment jsdom
 *
 * `readScopedLayout`, `workspaceStorageKey`
 * (`lib/workspace/workspace-persistence`).
 */

import { readScopedLayout, workspaceStorageKey } from '@/lib/workspace/workspace-persistence'

const INSTANCE = 'inst-aaaa'

beforeEach(() => window.localStorage.clear())

describe('readScopedLayout', () => {
  it('reads the instance’s own layout when it has one', () => {
    window.localStorage.setItem(workspaceStorageKey(INSTANCE), 'own')
    window.localStorage.setItem(workspaceStorageKey(null), 'legacy')
    expect(readScopedLayout(window.localStorage, workspaceStorageKey(INSTANCE), INSTANCE)).toBe('own')
    expect(window.localStorage.getItem(workspaceStorageKey(null))).toBe('legacy')
  })

  it('takes over an unscoped layout once, so a second instance does not inherit it', () => {
    window.localStorage.setItem(workspaceStorageKey(null), 'legacy')
    expect(readScopedLayout(window.localStorage, workspaceStorageKey(INSTANCE), INSTANCE)).toBe('legacy')
    expect(window.localStorage.getItem(workspaceStorageKey(INSTANCE))).toBe('legacy')
    expect(window.localStorage.getItem(workspaceStorageKey(null))).toBeNull()
    expect(readScopedLayout(window.localStorage, workspaceStorageKey('inst-bbbb'), 'inst-bbbb')).toBeNull()
  })

  it('uses the unscoped key when the instance has no id', () => {
    window.localStorage.setItem(workspaceStorageKey(null), 'legacy')
    expect(readScopedLayout(window.localStorage, workspaceStorageKey(null), null)).toBe('legacy')
  })
})
