/**
 * WorkspaceAddress: the one reader and writer of the `/workspace?open=…`
 * address. It applies an intent the address names (an old-route redirect, a
 * pasted address, a reload), writes the tab in front's address with
 * `history.replaceState`, and canonicalises a Back/Forward traversal without
 * changing a tab.
 */

import { useEffect } from 'react'
import { act, render, screen } from '@testing-library/react'
import { useSearchParams } from 'next/navigation'
import {
  WorkspaceProvider,
  useWorkspace,
  type WorkspaceContextValue,
} from '@/components/providers/workspace-provider'
import { useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { requestMessageReveal } from '@/lib/chat/message-navigation'
import { WorkspaceAddress } from '@/components/workspace/WorkspaceAddress'
import { createInitialState, focusedActiveTab, workspaceReducer } from '@/lib/workspace/workspace-reducer'
import { serializeWorkspaceState, workspaceStorageKey } from '@/lib/workspace/workspace-persistence'

jest.mock('next/navigation', () => ({
  useSearchParams: jest.fn(),
}))
jest.mock('@/components/providers/new-chat-provider', () => ({
  useNewChatModalOptional: jest.fn(),
}))
jest.mock('@/lib/chat/message-navigation', () => ({
  requestMessageReveal: jest.fn(),
}))

const mockOpenNewChat = jest.fn()
const mockWs: { current: WorkspaceContextValue | null } = { current: null }
/** The workspace as of the last commit. */
const ws = (): WorkspaceContextValue => mockWs.current!
let replaceSpy: jest.SpyInstance

function Probe() {
  const value = useWorkspace()
  useEffect(() => {
    mockWs.current = value
  })
  const { state } = value
  const entries = Object.values(state.tabs)
    .map((t) => {
      const p = (t.payload ?? {}) as Record<string, string | undefined>
      const id = p.characterId ?? p.projectId ?? p.storeId ?? p.groupId ?? p.chatId ?? p.docKey ?? ''
      return `${t.kind}:${id}:${p.section ?? p.tab ?? p.sessionId ?? ''}`
    })
    .sort()
  const front = focusedActiveTab(state)
  return (
    <div>
      <div data-testid="tabs">{entries.join('|')}</div>
      <div data-testid="front">{front ? `${front.kind}:${front.id}` : ''}</div>
    </div>
  )
}

function tree() {
  return (
    <WorkspaceProvider>
      <WorkspaceAddress />
      <Probe />
    </WorkspaceProvider>
  )
}

/** Put the browser at `url` without going through the component's writer spy. */
function setUrl(url: string) {
  replaceSpy.mockRestore()
  window.history.replaceState(null, '', url)
  replaceSpy = jest.spyOn(window.history, 'replaceState')
}

function setup(url: string) {
  setUrl(url)
  return render(tree())
}

/** A router push: a new URL, then the re-render its searchParams change causes. */
function routerPush(view: ReturnType<typeof render>, url: string) {
  act(() => {
    window.history.pushState(null, '', url)
  })
  view.rerender(tree())
}

const tabsText = () => screen.getByTestId('tabs').textContent ?? ''
const frontText = () => screen.getByTestId('front').textContent ?? ''
const here = () => window.location.pathname + window.location.search

describe('WorkspaceAddress', () => {
  beforeEach(() => {
    window.localStorage.clear()
    mockOpenNewChat.mockReset()
    jest.mocked(useSearchParams).mockImplementation(
      () => new URLSearchParams(window.location.search) as unknown as ReturnType<typeof useSearchParams>,
    )
    jest.mocked(useNewChatModalOptional).mockReturnValue({ open: mockOpenNewChat })
    jest.mocked(requestMessageReveal).mockReset()
    replaceSpy = jest.spyOn(window.history, 'replaceState')
  })

  afterEach(() => {
    replaceSpy.mockRestore()
  })

  describe('the address follows the tab in front', () => {
    it('writes a bare /workspace as the address of the tab in front', () => {
      setup('/workspace')
      expect(replaceSpy).toHaveBeenCalledWith(null, '', '/workspace?open=home')
      expect(here()).toBe('/workspace?open=home')
    })

    it('rewrites the address on a tab switch, and not again when nothing changes', () => {
      const view = setup('/workspace')
      act(() => {
        ws().openTab('aurora')
      })
      expect(here()).toBe('/workspace?open=aurora')
      act(() => {
        ws().openTab('settings', { section: 'connections' })
      })
      expect(here()).toBe('/workspace?open=settings&section=connections')

      replaceSpy.mockClear()
      view.rerender(tree())
      view.rerender(tree())
      expect(replaceSpy).not.toHaveBeenCalled()
    })

    it("follows the focused pane's active tab in a split", () => {
      setup('/workspace')
      let auroraId = ''
      act(() => {
        auroraId = ws().openTab('aurora')
      })
      act(() => {
        ws().splitTo(auroraId, 'right')
      })
      expect(here()).toBe('/workspace?open=aurora')
      act(() => {
        ws().setFocusedPane('left')
      })
      expect(here()).toBe('/workspace?open=home')
    })

    it('answers /workspace for a standalone document with no file yet', () => {
      setup('/workspace')
      act(() => {
        ws().openTab('document-standalone', { docKey: 'blank-1', scope: 'general', mountPoint: null })
      })
      expect(here()).toBe('/workspace')
    })
  })

  describe('an address names an intent', () => {
    it('applies an intent once and leaves its canonical address', () => {
      const view = setup('/workspace?open=profile')
      expect(tabsText()).toContain('profile::')
      expect(here()).toBe('/workspace?open=profile')
      view.rerender(tree())
      expect(tabsText().match(/profile::/g)).toHaveLength(1)
    })

    it('reveals a message once and drops the one-shot msg from the address', () => {
      setup('/workspace?open=salon&chatId=c1&msg=m1')
      expect(tabsText()).toContain('salon:c1:')
      expect(requestMessageReveal).toHaveBeenCalledTimes(1)
      expect(requestMessageReveal).toHaveBeenCalledWith('c1', 'm1')
      expect(here()).toBe('/workspace?open=salon&chatId=c1')
    })

    it('reloads onto the tab the address names, focusing it in the saved layout', () => {
      let saved = createInitialState('home')
      saved = workspaceReducer(saved, { type: 'OPEN_TAB', id: 'salon-tab', kind: 'salon', payload: { chatId: 'c1' } })
      saved = workspaceReducer(saved, { type: 'SET_ACTIVE', pane: 'left', id: 'home' })
      window.localStorage.setItem(workspaceStorageKey(), serializeWorkspaceState(saved))

      setup('/workspace?open=salon&chatId=c1')
      expect(frontText()).toBe('salon:salon-tab')
      expect(tabsText().match(/salon:c1/g)).toHaveLength(1)
      expect(replaceSpy).not.toHaveBeenCalled()
    })

    it('acts on a second intent while the workspace stays mounted (#467)', () => {
      const view = setup('/workspace?open=settings&section=connections')
      expect(tabsText()).toContain('settings::connections')
      act(() => {
        ws().openTab('home')
      })
      routerPush(view, '/workspace?open=settings&section=images')
      expect(tabsText()).toContain('settings::images')
      expect(frontText()).toMatch(/^settings:/)

      // The same link again, after another tab came to the front.
      act(() => {
        ws().openTab('home')
      })
      routerPush(view, '/workspace?open=settings&section=connections')
      expect(tabsText()).toContain('settings::connections')
      expect(frontText()).toMatch(/^settings:/)
    })

    it('focuses an open tab when a standalone document was in front (#353 probe)', () => {
      const view = setup('/workspace?open=settings&section=connections')
      act(() => {
        ws().openTab('document-standalone', {
          docKey: 'document_store:m1:notes/a.md',
          scope: 'document_store',
          mountPoint: 'm1',
          filePath: 'notes/a.md',
        })
      })
      expect(frontText()).toMatch(/^document-standalone:/)
      routerPush(view, '/workspace?open=settings&section=api-keys')
      expect(frontText()).toMatch(/^settings:/)
      expect(tabsText()).toContain('settings::api-keys')
    })

    it('focuses a standalone document by its file, whatever key it was minted with', () => {
      const view = setup('/workspace')
      act(() => {
        // Created blank, so its key is a uuid; the server named it later.
        ws().openTab('document-standalone', {
          docKey: 'minted-uuid',
          scope: 'document_store',
          mountPoint: 'm1',
          filePath: 'notes/a.md',
        })
      })
      act(() => {
        ws().openTab('home')
      })
      routerPush(view, '/workspace?open=document-standalone&scope=document_store&mountPoint=m1&filePath=notes%2Fa.md')
      expect(frontText()).toMatch(/^document-standalone:/)
      expect(tabsText().match(/document-standalone:/g)).toHaveLength(1)
    })

    it('opens the conversation only for a document intent whose tab is not open', () => {
      setup('/workspace?open=document&chatId=c1&chatDocumentId=d1')
      expect(tabsText()).toContain('salon:c1:')
      expect(tabsText()).not.toContain('document:')
      expect(here()).toBe('/workspace?open=salon&chatId=c1')
    })

    it('focuses an open document tab without losing its cached title', () => {
      const view = setup('/workspace')
      let salonId = ''
      act(() => {
        salonId = ws().openTab('salon', { chatId: 'c1' })
      })
      act(() => {
        ws().openTab('document', { chatId: 'c1', chatDocumentId: 'd1', displayTitle: 'Notes' }, { parentTabId: salonId })
      })
      act(() => {
        ws().openTab('home')
      })
      routerPush(view, '/workspace?open=document&chatId=c1&chatDocumentId=d1')
      expect(frontText()).toMatch(/^document:/)
      const doc = Object.values(ws().state.tabs).find((t) => t.kind === 'document')
      expect((doc?.payload as { displayTitle?: string }).displayTitle).toBe('Notes')
    })

    it('opens the character page with its characterId + section payload', () => {
      setup('/workspace?open=character&characterId=abc&section=prompts')
      expect(tabsText()).toContain('character:abc:prompts')
      expect(here()).toBe('/workspace?open=character&characterId=abc&section=prompts')
    })

    it('maps a retired character-edit intent and its ?tab= onto the character page', () => {
      setup('/workspace?open=character-edit&characterId=abc&tab=system-prompts')
      expect(tabsText()).toContain('character:abc:prompts')
    })

    it('maps a retired character-view intent and its ?tab= onto the character page', () => {
      setup('/workspace?open=character-view&characterId=abc&tab=conversations')
      expect(tabsText()).toContain('character:abc:history')
    })

    it('skips the character page when the characterId is missing', () => {
      setup('/workspace?open=character')
      expect(tabsText()).not.toContain('character:')
      expect(here()).toBe('/workspace?open=home')
    })

    it('ignores an unknown open kind and writes the tab in front', () => {
      setup('/workspace?open=bogus')
      expect(tabsText()).toBe('home::')
      expect(here()).toBe('/workspace?open=home')
    })

    it.each([
      ['open=salon-list', 'salon-list::'],
      ['open=prospero&projectId=p1', 'prospero:p1:'],
      ['open=scriptorium&storeId=s1', 'scriptorium:s1:'],
      ['open=aurora&groupId=g1', 'aurora:g1:'],
      ['open=inventory&projectId=p1', 'inventory:p1:'],
    ])('opens %s', (query, expected) => {
      setup(`/workspace?${query}`)
      expect(tabsText()).toContain(expected)
      expect(here()).toBe(`/workspace?${query}`)
    })

    it('opens the conversation plus a child terminal tab for a terminal intent', () => {
      setup('/workspace?open=terminal&chatId=c1&sessionId=s9')
      expect(tabsText()).toContain('salon:c1:')
      expect(tabsText()).toContain('terminal:c1:s9')
      expect(here()).toBe('/workspace?open=terminal&chatId=c1&sessionId=s9')
    })

    it('pops the new-chat modal (no tab) for open=new-chat, then writes the tab in front', () => {
      const view = setup('/workspace?open=new-chat&characterId=abc&autonomous=1')
      expect(mockOpenNewChat).toHaveBeenCalledWith({ projectId: undefined, characterId: 'abc', autonomous: true })
      expect(tabsText()).toBe('home::')
      expect(here()).toBe('/workspace?open=home')
      view.rerender(tree())
      expect(mockOpenNewChat).toHaveBeenCalledTimes(1)
    })

    it('pops the new-chat modal for a character page ?action=chat link, once', () => {
      setup('/workspace?open=character&characterId=abc&action=chat')
      expect(tabsText()).toContain('character:abc:')
      expect(mockOpenNewChat).toHaveBeenCalledTimes(1)
      expect(mockOpenNewChat).toHaveBeenCalledWith({ characterId: 'abc' })
      expect(here()).toBe('/workspace?open=character&characterId=abc')
    })
  })

  describe('Back and Forward', () => {
    /** A stand-in for the Navigation API (`window.navigation`), which jsdom lacks. */
    function installNavigationApi(): EventTarget {
      const navigation = new EventTarget()
      Object.defineProperty(window, 'navigation', { value: navigation, configurable: true, writable: true })
      return navigation
    }

    function traverseEvent(url: string): Event {
      const event = new Event('navigate')
      Object.assign(event, { navigationType: 'traverse', destination: { url: new URL(url, window.location.href).href } })
      return event
    }

    function mockDocumentLoad(type: string) {
      const entry = { type, name: window.location.href } as unknown as PerformanceEntry
      if (typeof performance.getEntriesByType !== 'function') {
        Object.defineProperty(performance, 'getEntriesByType', { value: () => [], configurable: true, writable: true })
      }
      return jest.spyOn(performance, 'getEntriesByType').mockImplementation((kind: string) => (kind === 'navigation' ? [entry] : []))
    }

    afterEach(() => {
      delete (window as unknown as { navigation?: unknown }).navigation
    })

    it("change no tab in Chromium's order: navigate, then the effect, then a late popstate", () => {
      const navigation = installNavigationApi()
      const view = setup('/workspace')
      act(() => {
        ws().openTab('aurora')
      })
      expect(here()).toBe('/workspace?open=aurora')

      // `navigate` (traverse) fires while the location is still the old one.
      act(() => {
        navigation.dispatchEvent(traverseEvent('/workspace?open=salon-list'))
      })
      // The router commits the traversed URL and the read effect runs.
      setUrl('/workspace?open=salon-list')
      view.rerender(tree())
      expect(tabsText()).not.toContain('salon-list')
      expect(frontText()).toMatch(/^aurora:/)
      expect(here()).toBe('/workspace?open=aurora')

      // popstate arrives late, after the address was written back.
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      })
      view.rerender(tree())
      expect(tabsText()).not.toContain('salon-list')
      expect(here()).toBe('/workspace?open=aurora')

      // No stale flag: a link to the address the traversal landed on is applied.
      routerPush(view, '/workspace?open=salon-list')
      expect(tabsText()).toContain('salon-list')
      expect(frontText()).toMatch(/^salon-list:/)
    })

    it('lets a traversal mark the router never committed lapse, so a later link to it applies', () => {
      const navigation = installNavigationApi()
      const view = setup('/workspace')
      act(() => {
        ws().openTab('aurora')
      })
      const start = Date.now()
      const clock = jest.spyOn(Date, 'now').mockReturnValue(start)
      try {
        // A traversal that is cancelled: its URL never arrives.
        act(() => {
          navigation.dispatchEvent(traverseEvent('/workspace?open=salon-list'))
        })
        clock.mockReturnValue(start + 5000)
        routerPush(view, '/workspace?open=salon-list')
        expect(frontText()).toMatch(/^salon-list:/)
      } finally {
        clock.mockRestore()
      }
    })

    it('ignores a late popstate for an address already settled, so a later link to it still applies', () => {
      const view = setup('/workspace')
      act(() => {
        ws().openTab('aurora')
      })
      // Traverse (old order): popstate first, then the router's commit.
      setUrl('/workspace?open=salon-list')
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      })
      view.rerender(tree())
      expect(here()).toBe('/workspace?open=aurora')
      // A second, stray popstate on the written address sets nothing.
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      })
      routerPush(view, '/workspace?open=salon-list')
      expect(frontText()).toMatch(/^salon-list:/)
    })

    it('does not apply the address of a document loaded by Back or Forward', () => {
      setUrl('/workspace?open=salon-list')
      const spy = mockDocumentLoad('back_forward')
      try {
        render(tree())
        expect(tabsText()).not.toContain('salon-list')
        expect(here()).toBe('/workspace?open=home')
      } finally {
        spy.mockRestore()
      }
    })

    it('applies the address of a reloaded document', () => {
      setUrl('/workspace?open=salon-list')
      const spy = mockDocumentLoad('reload')
      try {
        render(tree())
        expect(tabsText()).toContain('salon-list')
        expect(here()).toBe('/workspace?open=salon-list')
      } finally {
        spy.mockRestore()
      }
    })

    it('change no tab: a traversal is canonicalised, not applied', () => {
      const view = setup('/workspace')
      act(() => {
        ws().openTab('aurora')
      })
      expect(here()).toBe('/workspace?open=aurora')

      // The browser goes back to an older entry naming another tab.
      setUrl('/workspace?open=salon-list')
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate', { state: null }))
      })
      view.rerender(tree())

      expect(tabsText()).not.toContain('salon-list')
      expect(frontText()).toMatch(/^aurora:/)
      expect(replaceSpy).toHaveBeenLastCalledWith(null, '', '/workspace?open=aurora')
      expect(here()).toBe('/workspace?open=aurora')

      // A link after the traversal is still applied.
      routerPush(view, '/workspace?open=salon-list')
      expect(tabsText()).toContain('salon-list')
    })
  })
})
