/**
 * The rail as a drawer on a narrow viewport (workspace-navigation spec §5.5):
 * the page toolbar's Menu button opens it; the scrim, Escape, a choice and a
 * widening window close it; focus goes in and comes back to Menu; a group's
 * flyout opens as a bottom sheet above it; each rail button has its label.
 */

import React from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { LeftSidebar } from '@/components/layout/left-sidebar'
import { NarrowDrawerProvider, NarrowMenuButton } from '@/components/layout/narrow-drawer'
import { renderWithQuery } from '@/__tests__/helpers/renderWithQuery'
import { usePathname } from 'next/navigation'
import { useWorkspaceOptional } from '@/components/providers/workspace-provider'
import { useBrahmaConsoleOptional } from '@/components/providers/brahma-console-provider'
import { useWardrobeDialogOptional } from '@/components/providers/wardrobe-dialog-provider'
import { useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { NAV_GROUPS, NAV_PINNED, NAV_PROFILE, NAV_TOP } from '@/lib/navigation/registry'

jest.mock('next/navigation', () => ({ usePathname: jest.fn(), useRouter: () => ({ push: jest.fn() }) }))
jest.mock('next/dynamic', () => () => () => null)
jest.mock('@/components/providers/workspace-provider', () => ({ useWorkspaceOptional: jest.fn() }))
jest.mock('@/components/providers/help-chat-provider', () => ({
  useHelpChatOptional: () => ({ isEligible: true, eligibilityLoading: false, openHelpChat: jest.fn() }),
}))
jest.mock('@/components/providers/brahma-console-provider', () => ({ useBrahmaConsoleOptional: jest.fn() }))
jest.mock('@/components/providers/wardrobe-dialog-provider', () => ({ useWardrobeDialogOptional: jest.fn() }))
jest.mock('@/components/providers/inventory-dialog-provider', () => ({ useInventoryDialogOptional: () => ({ open: jest.fn() }) }))
jest.mock('@/components/providers/atlas-dialog-provider', () => ({ useAtlasDialogOptional: () => ({ open: jest.fn() }) }))
jest.mock('@/components/providers/new-chat-provider', () => ({ useNewChatModalOptional: jest.fn() }))
jest.mock('@/components/providers/quick-hide-provider', () => ({
  useQuickHide: () => ({ hiddenTagIds: new Set(), hideDangerousChats: false, hideSalonImages: false }),
}))
jest.mock('@/components/providers/session-provider', () => ({
  useSession: () => ({ data: { user: { name: 'Specimen' } } }),
}))
jest.mock('@/components/dashboard/nav-user-menu-theme', () => ({
  NavUserMenuThemeContent: () => <button type="button">Earl Grey</button>,
}))
jest.mock('@/components/dashboard/nav-user-menu-quick-hide', () => ({
  NavUserMenuQuickHideContent: () => <p>Hide things</p>,
  QuickHideIcon: () => <span />,
}))

/** A controllable viewport media query: `set(true)` narrows the window. */
function installMatchMedia(initial: boolean) {
  let matches = initial
  const listeners = new Set<() => void>()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) =>
      ({
        get matches() {
          return matches
        },
        media: query,
        addEventListener: (_: string, fn: () => void) => listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
      }) as unknown as MediaQueryList,
  })
  return {
    set(next: boolean) {
      matches = next
      for (const fn of [...listeners]) fn()
    },
  }
}

function renderShell() {
  return renderWithQuery(
    <NarrowDrawerProvider>
      <div className="qt-page-toolbar-left">
        <NarrowMenuButton />
      </div>
      <LeftSidebar />
    </NarrowDrawerProvider>,
  )
}

const rail = () => document.querySelector('aside.qt-left-sidebar') as HTMLElement
const menuButton = () => screen.getByRole('button', { name: 'Menu' })
const scrim = () => document.querySelector('.qt-narrow-drawer-scrim')

function railButton(nav: string): HTMLElement {
  const el = Array.from(rail().querySelectorAll<HTMLElement>('[data-nav]')).find((b) => b.dataset.nav === nav)
  if (!el) throw new Error(`no rail button ${nav}`)
  return el
}

function openDrawer() {
  const menu = menuButton()
  menu.focus()
  fireEvent.click(menu)
}

describe('the narrow drawer', () => {
  const originalMatchMedia = window.matchMedia
  let openTab: jest.Mock

  beforeEach(() => {
    openTab = jest.fn()
    jest.mocked(usePathname).mockReturnValue('/workspace')
    jest.mocked(useWorkspaceOptional).mockReturnValue({
      openTab,
      state: {
        tabs: { a: { id: 'a', kind: 'home', title: 'Home' } },
        panes: { left: { order: ['a'], activeTabId: 'a' }, right: null },
        focusedPane: 'left',
        splitRatio: 0.5,
      },
    } as unknown as ReturnType<typeof useWorkspaceOptional>)
    jest.mocked(useBrahmaConsoleOptional).mockReturnValue({ isEligible: true, openConsole: jest.fn() } as unknown as ReturnType<typeof useBrahmaConsoleOptional>)
    jest.mocked(useWardrobeDialogOptional).mockReturnValue({ open: jest.fn() } as unknown as ReturnType<typeof useWardrobeDialogOptional>)
    jest.mocked(useNewChatModalOptional).mockReturnValue({ open: jest.fn() } as unknown as ReturnType<typeof useNewChatModalOptional>)
  })

  afterEach(() => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: originalMatchMedia })
  })

  it('leaves the rail in place when wide', () => {
    installMatchMedia(false)
    renderShell()
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
    expect(rail()).not.toHaveAttribute('inert')
    expect(rail()).not.toHaveAttribute('tabindex')
    expect(menuButton()).toHaveAttribute('aria-controls', rail().id)
    fireEvent.click(menuButton())
    // Wide, the drawer never opens.
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
    expect(scrim()).toBeNull()
  })

  it('gives every rail button its label, from the registry', () => {
    installMatchMedia(false)
    renderShell()
    const labels = Array.from(rail().querySelectorAll('.qt-collapsed-nav-label')).map((el) => el.textContent)
    expect(labels).toEqual([
      ...NAV_TOP.map((item) => item.label),
      ...NAV_GROUPS.map((group) => group.label),
      ...NAV_PINNED.map((item) => item.label),
      NAV_PROFILE.label,
    ])
  })

  it('is closed and inert until Menu opens it; Escape closes it and focus returns to Menu', async () => {
    installMatchMedia(true)
    renderShell()
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
    expect(rail()).toHaveAttribute('inert')
    expect(menuButton()).toHaveAttribute('aria-expanded', 'false')

    openDrawer()
    expect(rail()).toHaveAttribute('data-drawer', 'open')
    expect(rail()).not.toHaveAttribute('inert')
    expect(menuButton()).toHaveAttribute('aria-expanded', 'true')
    expect(scrim()).not.toBeNull()
    await waitFor(() => expect(rail().contains(document.activeElement)).toBe(true), { timeout: 4000 })

    fireEvent.keyDown(rail(), { key: 'Escape' })
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
    expect(scrim()).toBeNull()
    await waitFor(() => expect(document.activeElement).toBe(menuButton()), { timeout: 4000 })
  })

  it('closes on a click on the scrim', () => {
    installMatchMedia(true)
    renderShell()
    openDrawer()
    fireEvent.click(scrim()!)
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
  })

  it('closes on a choice, which still opens its tab', async () => {
    installMatchMedia(true)
    renderShell()
    openDrawer()
    fireEvent.click(railButton('characters'))
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
    await waitFor(() => expect(openTab).toHaveBeenCalled(), { timeout: 4000 })
  })

  it('opens a group as a bottom sheet above the open drawer, and a row closes both', async () => {
    installMatchMedia(true)
    renderShell()
    openDrawer()
    fireEvent.click(railButton('library'))
    const sheet = document.querySelector('[data-nav-menu="library"]') as HTMLElement
    expect(sheet).toHaveClass('qt-left-sidebar-popout-sheet')
    // The sheet is portalled after the drawer, so it stacks above it.
    expect(rail().compareDocumentPosition(sheet) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(rail()).toHaveAttribute('data-drawer', 'open')

    fireEvent.click(within(sheet).getAllByRole('menuitem')[0])
    expect(document.querySelector('[data-nav-menu="library"]')).toBeNull()
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
  })

  it('keeps Tab inside the open drawer', async () => {
    installMatchMedia(true)
    renderShell()
    openDrawer()
    await waitFor(() => expect(rail().contains(document.activeElement)).toBe(true), { timeout: 4000 })
    const focusable = rail().querySelectorAll<HTMLElement>('button:not([disabled]), [href]')
    const last = focusable[focusable.length - 1]
    last.focus()
    fireEvent.keyDown(last, { key: 'Tab' })
    expect(document.activeElement).toBe(focusable[0])
  })

  it('closes when the window widens', () => {
    const media = installMatchMedia(true)
    renderShell()
    openDrawer()
    expect(rail()).toHaveAttribute('data-drawer', 'open')
    act(() => media.set(false))
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
    act(() => media.set(true))
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
  })

  it('outside the shell there is no drawer and no Menu button', () => {
    installMatchMedia(true)
    renderWithQuery(<LeftSidebar />)
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull()
    expect(rail()).toHaveAttribute('data-drawer', 'closed')
    expect(rail()).not.toHaveAttribute('inert')
  })
})
