/**
 * #656: a link followed from the Help chat opens a workspace tab in place.
 *
 * `HelpChatDialog` navigates through `useWorkspaceNavigate`, which opens a tab
 * only when it can see the workspace store; outside it, it falls back to
 * `router.push` — a route change that can interrupt a chat streaming in a
 * hidden tab. The app layout must therefore mount the Help chat inside
 * `WorkspaceProviders`. The dialog here is a probe that navigates as the
 * real one does; the workspace store is a stand-in context whose `openTab`
 * the test watches, and every other piece of the layout is a pass-through.
 */

import type { ReactNode } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { AppLayout } from '@/components/layout/app-layout'

jest.mock('next/navigation', () => ({
  usePathname: () => '/workspace',
  useRouter: () => ({ push: mockRouterPush }),
}))
const mockRouterPush = jest.fn()
const mockOpenTab = jest.fn()

// The workspace store: a context of its own, provided only by WorkspaceProviders.
jest.mock('@/components/providers/workspace-provider', () => {
  const { createContext: mockCreateContext, useContext: mockUseContext } = jest.requireActual('react')
  const MockWorkspaceContext = mockCreateContext(null)
  return {
    MockWorkspaceContext,
    useWorkspaceOptional: () => mockUseContext(MockWorkspaceContext),
  }
})
jest.mock('@/components/workspace/WorkspaceProviders', () => {
  const { MockWorkspaceContext } = jest.requireMock('@/components/providers/workspace-provider')
  return {
    WorkspaceProviders: ({ children }: { children: ReactNode }) => (
      <MockWorkspaceContext.Provider value={{ openTab: mockOpenTab }}>{children}</MockWorkspaceContext.Provider>
    ),
  }
})

// The Help chat: a probe that follows a link the way HelpChatDialog does.
jest.mock('@/components/help-chat/HelpChatDialog', () => {
  const { useWorkspaceNavigate } = jest.requireActual('@/components/workspace/useWorkspaceNavigate')
  return {
    HelpChatDialog: () => {
      const navigate = useWorkspaceNavigate()
      return <button onClick={() => navigate('/settings')}>help link</button>
    },
  }
})

jest.mock('@/components/providers/session-provider', () => ({
  useSession: () => ({ data: { user: { id: 'user-1' } }, status: 'authenticated' }),
}))
jest.mock('@/components/loading/StartupProgress', () => ({
  StartupProgress: () => null,
  useStartupPhase: () => ({ phase: null, settled: true, everSettling: false }),
}))
jest.mock('@/lib/spellcheck/useDictionaryFeed', () => ({ useDictionaryFeed: () => undefined }))

// Every other piece of the layout: a pass-through provider or nothing.
jest.mock('@/components/providers/page-toolbar-provider', () => ({ PageToolbarProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/providers/help-chat-provider', () => ({ HelpChatProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/keyboard/ShortcutsDialog', () => ({ ShortcutsDialogHost: () => null }))
jest.mock('@/components/providers/brahma-console-provider', () => ({ BrahmaConsoleProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/brahma-console/BrahmaConsoleDialog', () => ({ BrahmaConsoleDialog: () => null }))
jest.mock('@/components/brahma-console/BrahmaConsoleLauncher', () => ({ BrahmaConsoleLauncher: () => null }))
jest.mock('@/components/providers/qtap-link-provider', () => ({ QtapLinkProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/providers/theme/ThemeFallbackNotice', () => ({ ThemeFallbackNotice: () => null }))
jest.mock('@/components/providers/wardrobe-dialog-provider', () => ({ WardrobeDialogProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/wardrobe/wardrobe-control-dialog', () => ({ WardrobeControlDialog: () => null }))
jest.mock('@/components/providers/inventory-dialog-provider', () => ({ InventoryDialogProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/inventory/inventory-control-dialog', () => ({ InventoryControlDialog: () => null }))
jest.mock('@/components/providers/atlas-dialog-provider', () => ({ AtlasDialogProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/atlas/atlas-control-dialog', () => ({ AtlasControlDialog: () => null }))
jest.mock('@/components/providers/disguises-dialog-provider', () => ({ DisguisesDialogProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/disguises/disguises-control-dialog', () => ({ DisguisesControlDialog: () => null }))
jest.mock('@/components/layout/left-sidebar', () => ({ LeftSidebar: () => null }))
jest.mock('@/components/layout/page-toolbar', () => ({ PageToolbar: () => null }))
jest.mock('@/components/footer-wrapper', () => ({ __esModule: true, default: () => null }))
jest.mock('@/hooks/useNarrowLayout', () => ({ NarrowLayoutProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/layout/narrow-drawer', () => ({ NarrowDrawerProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))
jest.mock('@/components/workspace/pane-dialog-layer', () => ({ DialogLayerProvider: ({ children }: { children?: ReactNode }) => <>{children}</> }))

describe('AppLayout: the Help chat sees the workspace (#656)', () => {
  beforeEach(() => {
    mockRouterPush.mockClear()
    mockOpenTab.mockClear()
  })

  it('opens a link from the Help chat as a tab in place, not by routing the page', () => {
    render(<AppLayout><p>page</p></AppLayout>)

    fireEvent.click(screen.getByRole('button', { name: 'help link' }))

    expect(mockOpenTab).toHaveBeenCalledTimes(1)
    expect(mockOpenTab.mock.calls[0][0]).toBe('settings')
    expect(mockRouterPush).not.toHaveBeenCalled()
  })
})
