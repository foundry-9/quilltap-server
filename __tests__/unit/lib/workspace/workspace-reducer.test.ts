/**
 * Unit tests for the tabbed-workspace reducer + selectors.
 *
 * Guards the core state machine: open/close/move/split/unsplit, de-dupe,
 * last-tab-reset, the parent→child close cascade, and pane collapse/promote.
 */

import {
  workspaceReducer,
  createInitialState,
  createHomeTab,
  tabIdentity,
  paneOfTab,
  isActiveInItsPane,
  isSplit,
  focusedActiveTab,
  focusedPaneId,
  isTabShown,
  type WorkspaceAction,
} from '@/lib/workspace/workspace-reducer'
import {
  DEFAULT_SPLIT_RATIO,
  MAX_SPLIT_RATIO,
  MIN_SPLIT_RATIO,
  type WorkspaceState,
} from '@/lib/workspace/types'
import { DEFAULT_TAB_META, defaultTabMeta } from '@/lib/workspace/tab-meta'

function reduce(state: WorkspaceState, ...actions: WorkspaceAction[]): WorkspaceState {
  return actions.reduce(workspaceReducer, state)
}

function open(
  id: string,
  kind: Extract<WorkspaceAction, { type: 'OPEN_TAB' }>['kind'],
  extra: Partial<Extract<WorkspaceAction, { type: 'OPEN_TAB' }>> = {}
): Extract<WorkspaceAction, { type: 'OPEN_TAB' }> {
  return { type: 'OPEN_TAB', id, kind, ...extra }
}

describe('createInitialState', () => {
  it('is a single home tab in an unsplit left pane focused left', () => {
    const s = createInitialState('home')
    expect(Object.keys(s.tabs)).toEqual(['home'])
    expect(s.tabs.home.kind).toBe('home')
    expect(s.panes.left).toEqual({ order: ['home'], activeTabId: 'home' })
    expect(s.panes.right).toBeNull()
    expect(s.focusedPane).toBe('left')
    expect(s.splitRatio).toBe(DEFAULT_SPLIT_RATIO)
  })
})

describe('createHomeTab', () => {
  it('builds a home tab with a title', () => {
    const t = createHomeTab('x')
    expect(t).toMatchObject({ id: 'x', kind: 'home' })
    expect(typeof t.title).toBe('string')
  })
})

describe('tabIdentity', () => {
  it('keys salon/terminal by chatId, document by chatId+documentId, and others by kind', () => {
    expect(tabIdentity({ kind: 'salon', payload: { chatId: 'c1' } })).toBe('salon:c1')
    expect(tabIdentity({ kind: 'terminal', payload: { chatId: 'c1' } })).toBe('terminal:c1')
    // Documents are keyed by chat AND open-document id, so one chat can host
    // several document tabs (one per open document).
    expect(tabIdentity({ kind: 'document', payload: { chatId: 'c1', chatDocumentId: 'd1' } })).toBe('document:c1:d1')
    expect(tabIdentity({ kind: 'document', payload: { chatId: 'c1', chatDocumentId: 'd2' } })).toBe('document:c1:d2')
    // Standalone documents are keyed by their client-minted docKey, which is
    // file identity for existing files and a uuid for new blanks.
    expect(tabIdentity({ kind: 'document-standalone', payload: { docKey: 'general::notes.md' } })).toBe('document-standalone:general::notes.md')
    expect(tabIdentity({ kind: 'aurora' })).toBe('aurora')
    expect(tabIdentity({ kind: 'settings', payload: { tab: 'system' } })).toBe('settings')
  })
})

describe('OPEN_TAB', () => {
  it('opens a new tab into the focused pane and activates it', () => {
    const s = reduce(createInitialState('home'), open('a', 'aurora'))
    expect(s.panes.left.order).toEqual(['home', 'a'])
    expect(s.panes.left.activeTabId).toBe('a')
    expect(s.focusedPane).toBe('left')
    expect(s.tabs.a.kind).toBe('aurora')
  })

  it('de-dupes singletons — re-opening focuses the existing tab, no duplicate', () => {
    const s = reduce(
      createInitialState('home'),
      open('a', 'aurora'),
      open('b', 'prospero'),
      open('zzz', 'aurora') // duplicate aurora with a different id
    )
    expect(s.panes.left.order).toEqual(['home', 'a', 'b'])
    expect(s.tabs.zzz).toBeUndefined()
    expect(s.panes.left.activeTabId).toBe('a') // existing aurora focused
  })

  it('treats salon tabs with different chatIds as distinct', () => {
    const s = reduce(
      createInitialState('home'),
      open('a', 'salon', { payload: { chatId: 'c1' } }),
      open('b', 'salon', { payload: { chatId: 'c2' } })
    )
    expect(s.panes.left.order).toEqual(['home', 'a', 'b'])
    expect(isSplit(s)).toBe(false)
  })

  it('de-dupes a salon tab by chatId', () => {
    const s = reduce(
      createInitialState('home'),
      open('a', 'salon', { payload: { chatId: 'c1' } }),
      open('dup', 'salon', { payload: { chatId: 'c1' } })
    )
    expect(s.panes.left.order).toEqual(['home', 'a'])
    expect(s.tabs.dup).toBeUndefined()
  })

  it('updates payload/title when re-opening a singleton (settings deep-link)', () => {
    const s = reduce(
      createInitialState('home'),
      open('a', 'settings', { payload: { tab: 'system' }, title: 'System' }),
      open('ignored', 'settings', { payload: { tab: 'memory' }, title: 'Memory' })
    )
    expect(s.tabs.a.payload).toEqual({ tab: 'memory' })
    // The title follows where the link points; an opener's own title does not rename a tab.
    expect(s.tabs.a.title).toBe(defaultTabMeta('settings', { tab: 'memory' }).title)
    expect(s.panes.left.order).toEqual(['home', 'a'])
  })

  it('gives an open tab a second request for a new definition, though it reads the same', () => {
    const first = reduce(createInitialState('home'), open('a', 'custom-tools', { payload: { create: true } }))
    const again = { create: true }
    const second = reduce(first, open('ignored', 'custom-tools', { payload: again }))
    expect(second.panes.left.order).toEqual(['home', 'a'])
    expect(second.tabs.a.payload).toBe(again)

    // A payload that names a file is one place, however often it is asked for.
    const file = reduce(createInitialState('home'), open('f', 'custom-tools', { payload: { mountPointId: 'm', path: 'p' } }))
    expect(reduce(file, open('ignored', 'custom-tools', { payload: { mountPointId: 'm', path: 'p' } })).tabs.f).toBe(file.tabs.f)
  })

  it.each([
    ['prospero', { projectId: 'p-1' }],
    ['scriptorium', { storeId: 's-1' }],
    ['aurora', { groupId: 'g-1' }],
    ['theme-editor', { draftId: 'd-1' }],
  ] as const)('gives an open %s tab a second request for the same entry (#891, #1039)', (kind, payload) => {
    const first = reduce(createInitialState('home'), open('a', kind, { payload }))
    const second = reduce(first, open('ignored', kind, { payload: { ...payload } }))
    // A new tab object, so the view answers the link again; the same tab otherwise.
    expect(second.tabs.a).not.toBe(first.tabs.a)
    expect(second.tabs.a).toEqual(first.tabs.a)
    expect(second.panes.left.order).toEqual(['home', 'a'])

    // Naming no entry asks for nothing: the tab only comes forward.
    expect(reduce(second, open('ignored', kind)).tabs.a).toBe(second.tabs.a)
    const list = reduce(createInitialState('home'), open('b', kind, { payload: {} }))
    expect(reduce(list, open('ignored', kind, { payload: {} })).tabs.b).toBe(list.tabs.b)
  })

  it('opening explicitly into the right pane creates the split', () => {
    const s = reduce(createInitialState('home'), open('a', 'aurora', { pane: 'right' }))
    expect(s.panes.right).not.toBeNull()
    expect(s.panes.right!.order).toEqual(['a'])
    expect(s.panes.right!.activeTabId).toBe('a')
    expect(s.focusedPane).toBe('right')
    expect(isSplit(s)).toBe(true)
  })

  it('focus:false inserts without changing active/focused pane', () => {
    const s = reduce(createInitialState('home'), open('a', 'aurora', { focus: false }))
    expect(s.panes.left.order).toEqual(['home', 'a'])
    expect(s.panes.left.activeTabId).toBe('home')
    expect(s.focusedPane).toBe('left')
  })

  it('respects an explicit parentTabId', () => {
    const s = reduce(
      createInitialState('home'),
      open('s', 'salon', { payload: { chatId: 'c1' } }),
      open('t', 'terminal', { payload: { chatId: 'c1' }, parentTabId: 's' })
    )
    expect(s.tabs.t.parentTabId).toBe('s')
  })
})

describe('SET_ACTIVE / SET_FOCUSED_PANE', () => {
  it('SET_ACTIVE sets the active tab and focuses its pane', () => {
    let s = reduce(createInitialState('home'), open('a', 'aurora'))
    s = workspaceReducer(s, { type: 'SET_ACTIVE', pane: 'left', id: 'home' })
    expect(s.panes.left.activeTabId).toBe('home')
    expect(s.focusedPane).toBe('left')
  })

  it('SET_ACTIVE ignores an id not in the pane', () => {
    const s = createInitialState('home')
    expect(workspaceReducer(s, { type: 'SET_ACTIVE', pane: 'left', id: 'nope' })).toBe(s)
  })

  it('SET_FOCUSED_PANE ignores a non-existent right pane', () => {
    const s = createInitialState('home')
    expect(workspaceReducer(s, { type: 'SET_FOCUSED_PANE', pane: 'right' })).toBe(s)
  })
})

describe('MOVE_TAB', () => {
  it('reorders within the same pane', () => {
    let s = reduce(
      createInitialState('home'),
      open('a', 'aurora'),
      open('b', 'prospero')
    )
    // order: home, a, b — move b to the front
    s = workspaceReducer(s, { type: 'MOVE_TAB', id: 'b', toPane: 'left', toIndex: 0 })
    expect(s.panes.left.order).toEqual(['b', 'home', 'a'])
    expect(s.panes.left.activeTabId).toBe('b')
  })

  it('moves a tab to the right pane, creating the split', () => {
    let s = reduce(createInitialState('home'), open('a', 'aurora'))
    s = workspaceReducer(s, { type: 'MOVE_TAB', id: 'a', toPane: 'right' })
    expect(s.panes.left.order).toEqual(['home'])
    expect(s.panes.right!.order).toEqual(['a'])
    expect(s.panes.right!.activeTabId).toBe('a')
    expect(s.focusedPane).toBe('right')
  })

  it('collapses the source pane when it empties after a move', () => {
    // Split first: home in left, a in right. Then move a back to left.
    let s = reduce(createInitialState('home'), open('a', 'aurora', { pane: 'right' }))
    s = workspaceReducer(s, { type: 'MOVE_TAB', id: 'a', toPane: 'left' })
    expect(s.panes.right).toBeNull()
    expect(s.panes.left.order).toEqual(['home', 'a'])
    expect(isSplit(s)).toBe(false)
  })

  it('picks a new source active tab when the moved tab was active', () => {
    let s = reduce(
      createInitialState('home'),
      open('a', 'aurora'),
      open('b', 'prospero')
    ) // active: b
    s = workspaceReducer(s, { type: 'MOVE_TAB', id: 'b', toPane: 'right' })
    expect(s.panes.left.activeTabId).toBe('a')
    expect(s.panes.right!.activeTabId).toBe('b')
  })
})

describe('UNSPLIT', () => {
  it('merges the right pane back into the left, preserving order', () => {
    let s = reduce(
      createInitialState('home'),
      open('a', 'aurora'),
      open('b', 'prospero', { pane: 'right' })
    )
    s = workspaceReducer(s, { type: 'UNSPLIT' })
    expect(s.panes.right).toBeNull()
    expect(s.panes.left.order).toEqual(['home', 'a', 'b'])
    expect(s.focusedPane).toBe('left')
  })

  it('is a no-op when not split', () => {
    const s = createInitialState('home')
    expect(workspaceReducer(s, { type: 'UNSPLIT' })).toBe(s)
  })
})

describe('SET_SPLIT_RATIO', () => {
  it('clamps to the allowed range', () => {
    const s = createInitialState('home')
    expect(workspaceReducer(s, { type: 'SET_SPLIT_RATIO', ratio: 0.42 }).splitRatio).toBe(0.42)
    expect(workspaceReducer(s, { type: 'SET_SPLIT_RATIO', ratio: 0.01 }).splitRatio).toBe(
      MIN_SPLIT_RATIO
    )
    expect(workspaceReducer(s, { type: 'SET_SPLIT_RATIO', ratio: 0.99 }).splitRatio).toBe(
      MAX_SPLIT_RATIO
    )
    expect(workspaceReducer(s, { type: 'SET_SPLIT_RATIO', ratio: NaN }).splitRatio).toBe(
      DEFAULT_SPLIT_RATIO
    )
  })
})

describe('CLOSE_TAB', () => {
  it('removes a tab and activates a neighbour', () => {
    let s = reduce(
      createInitialState('home'),
      open('a', 'aurora'),
      open('b', 'prospero')
    ) // order: home, a, b; active b
    s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 'b', homeFallbackId: 'h2' })
    expect(s.panes.left.order).toEqual(['home', 'a'])
    expect(s.panes.left.activeTabId).toBe('a')
    expect(s.tabs.b).toBeUndefined()
  })

  it('closing the last remaining tab resets to a single home tab', () => {
    let s = createInitialState('home')
    s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 'home', homeFallbackId: 'h2' })
    expect(Object.keys(s.tabs)).toEqual(['h2'])
    expect(s.panes.left).toEqual({ order: ['h2'], activeTabId: 'h2' })
    expect(s.panes.right).toBeNull()
    expect(s.focusedPane).toBe('left')
  })

  it('cascades to child terminal/document tabs when the parent salon closes', () => {
    let s = reduce(
      createInitialState('home'),
      open('s', 'salon', { payload: { chatId: 'c1' } }),
      open('t', 'terminal', { payload: { chatId: 'c1' }, parentTabId: 's' }),
      open('d', 'document', { payload: { chatId: 'c1' }, parentTabId: 's' })
    )
    s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 's', homeFallbackId: 'h2' })
    expect(s.tabs.s).toBeUndefined()
    expect(s.tabs.t).toBeUndefined()
    expect(s.tabs.d).toBeUndefined()
    expect(s.panes.left.order).toEqual(['home'])
  })

  it('collapses the right pane when its last tab closes', () => {
    let s = reduce(createInitialState('home'), open('a', 'aurora', { pane: 'right' }))
    s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 'a', homeFallbackId: 'h2' })
    expect(s.panes.right).toBeNull()
    expect(s.focusedPane).toBe('left')
    expect(s.panes.left.order).toEqual(['home'])
  })

  it('promotes the right pane into the left when the left empties', () => {
    // home in left, a in right; close home → left empty, promote right.
    let s = reduce(createInitialState('home'), open('a', 'aurora', { pane: 'right' }))
    s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 'home', homeFallbackId: 'h2' })
    expect(s.panes.right).toBeNull()
    expect(s.panes.left.order).toEqual(['a'])
    expect(s.panes.left.activeTabId).toBe('a')
    expect(s.focusedPane).toBe('left')
  })

  it('is a no-op for an unknown id', () => {
    const s = createInitialState('home')
    expect(workspaceReducer(s, { type: 'CLOSE_TAB', id: 'nope', homeFallbackId: 'h2' })).toBe(s)
  })

  describe('closing an active child tab brings its parent forward (#615)', () => {
    type OpenTab = Extract<WorkspaceAction, { type: 'OPEN_TAB' }>
    const openTab = (id: string, kind: OpenTab['kind'], extra: Partial<OpenTab> = {}): OpenTab => ({ type: 'OPEN_TAB', id, kind, ...extra })

    function chatWithChild(childKind: 'terminal' | 'document'): WorkspaceState {
      return reduce(
        createInitialState('home'),
        openTab('s', 'salon', { payload: { chatId: 'c1' } }),
        openTab('a', 'aurora'),
        openTab('b', 'prospero'),
        openTab('t', childKind, { payload: { chatId: 'c1' }, parentTabId: 's' })
      )
    }

    it('activates the parent chat when its terminal closes', () => {
      let s = chatWithChild('terminal')
      expect(s.panes.left.activeTabId).toBe('t')
      s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 't', homeFallbackId: 'h2' })
      expect(s.panes.left.activeTabId).toBe('s')
      expect(s.panes.left.order).toEqual(['home', 's', 'a', 'b'])
    })

    it('activates the parent chat when its document closes', () => {
      let s = chatWithChild('document')
      s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 't', homeFallbackId: 'h2' })
      expect(s.panes.left.activeTabId).toBe('s')
    })

    it('keeps the positional rule when the parent is in the other pane', () => {
      let s = reduce(
        createInitialState('home'),
        openTab('s', 'salon', { payload: { chatId: 'c1' }, pane: 'right' }),
        openTab('a', 'aurora', { pane: 'left' }),
        openTab('b', 'prospero', { pane: 'left' }),
        openTab('t', 'terminal', { payload: { chatId: 'c1' }, parentTabId: 's', pane: 'left' })
      )
      expect(s.panes.left.order).toEqual(['home', 'a', 'b', 't'])
      s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 't', homeFallbackId: 'h2' })
      expect(s.panes.left.activeTabId).toBe('b')
      expect(s.panes.right!.activeTabId).toBe('s')
    })

    it('leaves the active tab alone when an inactive child closes', () => {
      let s = chatWithChild('terminal')
      s = workspaceReducer(s, { type: 'SET_ACTIVE', pane: 'left', id: 'a' })
      s = workspaceReducer(s, { type: 'CLOSE_TAB', id: 't', homeFallbackId: 'h2' })
      expect(s.panes.left.activeTabId).toBe('a')
    })
  })
})

describe('selectors', () => {
  it('paneOfTab / isActiveInItsPane reflect placement', () => {
    const s = reduce(createInitialState('home'), open('a', 'aurora', { pane: 'right' }))
    expect(paneOfTab(s, 'home')).toBe('left')
    expect(paneOfTab(s, 'a')).toBe('right')
    expect(paneOfTab(s, 'ghost')).toBeNull()
    expect(isActiveInItsPane(s, 'a')).toBe(true)
    expect(isActiveInItsPane(s, 'home')).toBe(true)
  })
})

// Typed builders for the title/selector cases below (the `open` helper above
// infers its `kind` parameter as `never`, a baselined type error).
type OpenAction = Extract<WorkspaceAction, { type: 'OPEN_TAB' }>
function openTyped(
  id: string,
  kind: OpenAction['kind'],
  extra: Partial<Omit<OpenAction, 'type' | 'id' | 'kind'>> = {}
): OpenAction {
  return { type: 'OPEN_TAB', id, kind, ...extra }
}

describe('SET_TAB_TITLE (#470)', () => {
  it('renames a tab', () => {
    const s = reduce(
      createInitialState('home'),
      openTyped('a', 'salon', { payload: { chatId: 'c1' } }),
      { type: 'SET_TAB_TITLE', id: 'a', title: 'The Lighthouse Keeper' }
    )
    expect(s.tabs.a.title).toBe('The Lighthouse Keeper')
  })

  it('is a no-op (same state object) when the title is unchanged', () => {
    const s = reduce(createInitialState('home'), openTyped('a', 'salon', { payload: { chatId: 'c1' } }))
    const next = workspaceReducer(s, { type: 'SET_TAB_TITLE', id: 'a', title: s.tabs.a.title })
    expect(next).toBe(s)
  })

  it('is a no-op for a tab that is gone', () => {
    const s = createInitialState('home')
    expect(workspaceReducer(s, { type: 'SET_TAB_TITLE', id: 'ghost', title: 'X' })).toBe(s)
  })

  it('re-opening an existing tab with a title does not rename it', () => {
    const s = reduce(
      createInitialState('home'),
      openTyped('a', 'document-standalone', { payload: { docKey: 'k' }, title: 'notes.md' }),
      { type: 'SET_TAB_TITLE', id: 'a', title: 'Field Notes' },
      openTyped('ignored', 'document-standalone', { payload: { docKey: 'k' }, title: 'notes.md' })
    )
    expect(s.tabs.a.title).toBe('Field Notes')
  })

  it('a settings deep link re-titles its existing tab by where it points', () => {
    const s = reduce(
      createInitialState('home'),
      openTyped('a', 'settings', { payload: { tab: 'system' } }),
      openTyped('ignored', 'settings', { payload: { persona: 'brahma' } })
    )
    expect(s.tabs.a.title).toBe(defaultTabMeta('settings', { persona: 'brahma' }).title)
    expect(s.tabs.a.title).not.toBe(DEFAULT_TAB_META.settings.title)
  })
})

describe('focusedActiveTab', () => {
  it('is the active tab of the focused pane, in a split', () => {
    let s = reduce(
      createInitialState('home'),
      openTyped('a', 'aurora'),
      openTyped('b', 'prospero', { pane: 'right' })
    )
    expect(focusedActiveTab(s)?.id).toBe('b')
    s = workspaceReducer(s, { type: 'SET_FOCUSED_PANE', pane: 'left' })
    expect(focusedActiveTab(s)?.id).toBe('a')
  })

  it('is the home tab of a fresh workspace', () => {
    expect(focusedActiveTab(createInitialState('home'))?.kind).toBe('home')
  })

  it('is null when the focused pane has no active tab', () => {
    const s = createInitialState('home')
    expect(focusedActiveTab({ ...s, panes: { ...s.panes, left: { order: [], activeTabId: null } } })).toBeNull()
  })
})

describe('isTabShown (the narrow layout)', () => {
  function splitState(): WorkspaceState {
    return reduce(
      createInitialState('home'),
      openTyped('a', 'aurora'),
      openTyped('b', 'prospero', { pane: 'right' })
    )
  }

  it('is its pane\'s active tab when wide, for both panes of a split', () => {
    const s = splitState()
    expect(isTabShown(s, 'a', false)).toBe(true)
    expect(isTabShown(s, 'b', false)).toBe(true)
    expect(isTabShown(s, 'home', false)).toBe(false)
  })

  it('is only the focused pane\'s active tab when narrow and split', () => {
    let s = splitState()
    expect(s.focusedPane).toBe('right')
    expect(isTabShown(s, 'b', true)).toBe(true)
    expect(isTabShown(s, 'a', true)).toBe(false)
    s = workspaceReducer(s, { type: 'SET_FOCUSED_PANE', pane: 'left' })
    expect(isTabShown(s, 'a', true)).toBe(true)
    expect(isTabShown(s, 'b', true)).toBe(false)
  })

  it('is the active tab when narrow and unsplit', () => {
    const s = reduce(createInitialState('home'), openTyped('a', 'aurora'))
    expect(isTabShown(s, 'a', true)).toBe(true)
    expect(isTabShown(s, 'home', true)).toBe(false)
  })

  it('treats a focused right pane that is gone as the left', () => {
    const s = { ...createInitialState('home'), focusedPane: 'right' as const }
    expect(focusedPaneId(s)).toBe('left')
    expect(isTabShown(s, 'home', true)).toBe(true)
  })
})
