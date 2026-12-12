/**
 * #645: a dialog covers the workspace pane it was opened from. A dialog in a
 * tab portals into that pane's dialog host; a window-level provider's dialog
 * (New Chat) and an imperative confirmation land in the pane that asked, else
 * the focused pane; with no host a dialog portals to the body; the
 * window-wide surfaces (the floating windows, the image viewers) stay on the
 * body, and so does a dialog opened over one. Escape goes to the topmost
 * dialog of the pane holding focus, and only while focus is in a pane; a
 * press in the other pane closes nothing. A dialog with no tab is bound to its
 * pane; when its pane goes it moves to the focused one, and a confirmation in
 * a pane that goes is answered "cancel". While the tab in front has a dialog
 * over its pane, its toolbar actions are inert.
 */

import { useEffect, useState } from 'react'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { useWorkspace, WorkspaceProvider } from '@/components/providers/workspace-provider'
import { TabToolbarRegistryProvider, WorkspaceToolbarBridge } from '@/components/workspace/tab-toolbar'
import { PageToolbarProvider, usePageToolbar } from '@/components/providers/page-toolbar-provider'
import { WorkspacePortalRegistryProvider } from '@/components/workspace/workspace-tab-context'
import { WorkspaceViewsProvider, type WorkspaceViewMap } from '@/components/workspace/view-map'
import { WorkspaceHost } from '@/components/workspace/WorkspaceHost'
import { DialogLayerProvider, WorkspaceDialogLayer } from '@/components/workspace/pane-dialog-layer'
import { NewChatProvider, useNewChatModalOptional } from '@/components/providers/new-chat-provider'
import { BaseModal } from '@/components/ui/BaseModal'
import { SlideOverPanel } from '@/components/ui/SlideOverPanel'
import { FloatingDialog } from '@/components/ui/FloatingDialog'
import { FullScreenImageViewer } from '@/components/images/FullScreenImageViewer'
import { showConfirmation } from '@/lib/alert'
import { TAB_KINDS, type WorkspaceTab } from '@/lib/workspace/types'

jest.mock('@/components/new-chat/NewChatModal', () => {
  const { BaseModal: Modal } = jest.requireActual('@/components/ui/BaseModal')
  return {
    NewChatModal: ({ onClose }: { onClose: () => void }) => (
      <Modal isOpen onClose={onClose} title="Start a chat">
        <p>new chat form</p>
      </Modal>
    ),
  }
})

jest.mock('@/hooks/useShare', () => ({
  useShare: () => ({ canShareFile: () => false, share: jest.fn() }),
}))

/** A tab's view: buttons that open each kind of dialog from inside it. */
function TestView({ tab }: { tab: WorkspaceTab }) {
  const [modal, setModal] = useState(false)
  const [child, setChild] = useState(false)
  const [slide, setSlide] = useState(false)
  const [viewer, setViewer] = useState(false)
  const [overViewer, setOverViewer] = useState(false)
  const newChat = useNewChatModalOptional()
  const k = tab.kind
  const { setLeftContent } = usePageToolbar()
  useEffect(() => {
    setLeftContent(<button>tab-action-{k}</button>)
    return () => setLeftContent(null)
  }, [setLeftContent, k])
  return (
    <div data-testid={`view-${k}`}>
      <button onClick={() => setModal(true)}>open-{k}</button>
      <button onClick={() => setSlide(true)}>slide-{k}</button>
      <button onClick={() => newChat?.open()}>new-chat-{k}</button>
      <button onClick={() => void showConfirmation('Carry on?')}>confirm-{k}</button>
      <button onClick={() => setViewer(true)}>viewer-{k}</button>
      <BaseModal isOpen={modal} onClose={() => setModal(false)} title={`Dialog ${k}`}>
        <button onClick={() => setChild(true)}>child-{k}</button>
        <BaseModal isOpen={child} onClose={() => setChild(false)} title={`Child ${k}`}>
          <p>child body</p>
        </BaseModal>
      </BaseModal>
      <SlideOverPanel isOpen={slide} onClose={() => setSlide(false)} title={`Slide ${k}`}>
        <p>slide body</p>
      </SlideOverPanel>
      <FullScreenImageViewer
        isOpen={viewer}
        onClose={() => setViewer(false)}
        src="/x.webp"
        alt={`Viewer ${k}`}
        imageId="image-1"
        filename="x.webp"
        bottomRight={<button onClick={() => setOverViewer(true)}>save-{k}</button>}
      />
      <BaseModal isOpen={overViewer} onClose={() => setOverViewer(false)} title={`Over viewer ${k}`}>
        <p>save form</p>
      </BaseModal>
    </div>
  )
}

const VIEWS = Object.fromEntries(
  TAB_KINDS.map((kind) => [kind, (tab: WorkspaceTab) => <TestView tab={tab} />]),
) as WorkspaceViewMap

/**
 * The rail: opens Aurora in the right pane (a split), and a dialog with no
 * tab (as the Shortcuts dialog is), clean or holding typed work.
 */
function Controls() {
  const { openTab, closeTab, state, splitTo, setFocusedPane } = useWorkspace()
  const aurora = Object.values(state.tabs).find((t) => t.kind === 'aurora')
  const newChat = useNewChatModalOptional()
  const [loose, setLoose] = useState(false)
  const [dirty, setDirty] = useState(false)
  return (
    <div data-testid="rail">
      <button onClick={() => openTab('aurora')}>rail-open-aurora</button>
      <button onClick={() => aurora && splitTo(aurora.id, 'right')}>rail-split</button>
      <button onClick={() => aurora && closeTab(aurora.id)}>rail-close-aurora</button>
      <button onClick={() => setFocusedPane('right')}>rail-focus-right</button>
      <button onClick={() => setFocusedPane('left')}>rail-focus-left</button>
      <button onClick={() => newChat?.open()}>rail-new-chat</button>
      <button onClick={() => setLoose(true)}>rail-loose</button>
      <button onClick={() => setDirty(true)}>rail-dirty</button>
      <input aria-label="rail field" />
      <BaseModal isOpen={loose} onClose={() => setLoose(false)} title="Loose dialog">
        <p>no tab</p>
      </BaseModal>
      <BaseModal isOpen={dirty} onClose={() => setDirty(false)} title="Dirty dialog" dirty>
        <p>typed work</p>
      </BaseModal>
    </div>
  )
}

/** The global toolbar's left slot, as the page toolbar draws it. */
function ToolbarProbe() {
  const { leftContent } = usePageToolbar()
  return <div data-testid="toolbar-left">{leftContent}</div>
}

/**
 * A dialog mounted outside the workspace store, as `app-layout.tsx` mounts
 * the Shortcuts and item-family dialogs: it reaches the layer only through
 * DialogLayerProvider. `initiallyOpen` opens it before the hosts exist.
 */
function OutsideDialog({ initiallyOpen = false }: { initiallyOpen?: boolean }) {
  const [open, setOpen] = useState(initiallyOpen)
  return (
    <>
      <button onClick={() => setOpen(true)}>outside-open</button>
      <BaseModal isOpen={open} onClose={() => setOpen(false)} title="Outside dialog">
        <p>from the app layout</p>
      </BaseModal>
    </>
  )
}

function renderWorkspace({ outsideOpen = false }: { outsideOpen?: boolean } = {}) {
  return renderWithQuery(
    <PageToolbarProvider>
      <DialogLayerProvider>
        <WorkspaceProvider>
          <TabToolbarRegistryProvider>
            <WorkspacePortalRegistryProvider>
              <WorkspaceDialogLayer>
                <NewChatProvider>
                  <WorkspaceToolbarBridge />
                  <ToolbarProbe />
                  <Controls />
                  <WorkspaceViewsProvider views={VIEWS}>
                    <WorkspaceHost />
                  </WorkspaceViewsProvider>
                </NewChatProvider>
              </WorkspaceDialogLayer>
            </WorkspacePortalRegistryProvider>
          </TabToolbarRegistryProvider>
        </WorkspaceProvider>
        <OutsideDialog initiallyOpen={outsideOpen} />
      </DialogLayerProvider>
    </PageToolbarProvider>,
  )
}

/** Home on the left, Aurora on the right. */
function renderSplit() {
  const utils = renderWorkspace()
  fireEvent.click(screen.getByText('rail-open-aurora'))
  fireEvent.click(screen.getByText('rail-split'))
  return utils
}

function host(pane: 'left' | 'right'): HTMLElement {
  const el = document.querySelector<HTMLElement>(`[data-qt-dialog-host][data-qt-workspace-pane="${pane}"]`)
  if (!el) throw new Error(`no ${pane} dialog host`)
  return el
}

function overlayOf(dialog: HTMLElement): HTMLElement {
  return dialog.closest('.qt-dialog-overlay') as HTMLElement
}

describe('pane dialog layer (#645)', () => {
  beforeAll(() => {
    global.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  })

  beforeEach(() => {
    window.localStorage.clear()
    document.body.innerHTML = ''
  })

  it('draws one dialog host per pane, over the content row, under the tab strip', () => {
    renderSplit()
    expect(host('left').style.gridRow).toBe('2')
    expect(host('right').style.gridRow).toBe('2')
    expect(host('right').style.gridColumn).toBe('3')
    expect(host('right')).toHaveClass('qt-pane-dialog-host')
  })

  it('a dialog opened in a tab portals into that pane\'s host, not the body', () => {
    renderSplit()
    fireEvent.click(screen.getByText('open-home'))
    const left = screen.getByRole('dialog', { name: 'Dialog home' })
    expect(host('left').contains(left)).toBe(true)
    expect(overlayOf(left).parentElement).toBe(host('left'))

    fireEvent.click(screen.getByText('open-aurora'))
    const right = screen.getByRole('dialog', { name: 'Dialog aurora' })
    expect(host('right').contains(right)).toBe(true)
    expect(host('left').contains(right)).toBe(false)
  })

  it('a nested dialog stays in its parent\'s pane, above it', () => {
    renderSplit()
    fireEvent.click(screen.getByText('open-aurora'))
    fireEvent.click(screen.getByText('child-aurora'))
    const child = screen.getByRole('dialog', { name: 'Child aurora' })
    const parent = screen.getByRole('dialog', { name: 'Dialog aurora' })
    expect(host('right').contains(child)).toBe(true)
    expect(overlayOf(parent).compareDocumentPosition(overlayOf(child)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('a slide-over opened in a tab sits in that pane\'s host', () => {
    renderSplit()
    fireEvent.click(screen.getByText('slide-aurora'))
    const panel = screen.getByRole('dialog', { name: 'Slide aurora' })
    expect(host('right').contains(panel)).toBe(true)
    expect(panel).toHaveAttribute('data-open', 'true')
  })

  it('Escape goes to the topmost dialog of the pane holding focus', async () => {
    renderSplit()
    fireEvent.click(screen.getByText('open-home'))
    fireEvent.click(screen.getByText('open-aurora'))
    const left = screen.getByRole('dialog', { name: 'Dialog home' })
    const right = screen.getByRole('dialog', { name: 'Dialog aurora' })

    // Focus in the left pane's dialog: only it closes, though the right
    // pane's dialog was opened later.
    act(() => left.focus())
    fireEvent.keyDown(left, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Dialog home' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Dialog aurora' })).toBe(right)

    act(() => right.focus())
    fireEvent.keyDown(right, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Dialog aurora' })).toBeNull()
  })

  it('Escape with focus outside every pane closes no pane\'s dialog', () => {
    renderSplit()
    fireEvent.click(screen.getByText('open-home'))
    fireEvent.click(screen.getByText('open-aurora'))
    fireEvent.click(screen.getByText('rail-focus-left'))

    act(() => (document.activeElement as HTMLElement | null)?.blur())
    fireEvent.keyDown(document.body, { key: 'Escape' })
    const field = screen.getByRole('textbox', { name: 'rail field' })
    act(() => field.focus())
    fireEvent.keyDown(field, { key: 'Escape' })

    expect(screen.getByRole('dialog', { name: 'Dialog home' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Dialog aurora' })).toBeInTheDocument()
  })

  it('the tab in front has its toolbar actions disabled while a dialog covers its pane', async () => {
    renderSplit()
    fireEvent.click(screen.getByText('rail-focus-left'))
    const slot = () => within(screen.getByTestId('toolbar-left')).getByText('tab-action-home').parentElement as HTMLElement
    expect(slot()).toHaveClass('qt-page-toolbar-slot')
    expect(slot()).not.toHaveAttribute('inert')

    // A dialog over the other pane leaves the tab in front alone.
    fireEvent.click(screen.getByText('open-aurora'))
    fireEvent.click(screen.getByText('rail-focus-left'))
    await waitFor(() => expect(host('right').querySelector('[data-qt-modal]')).not.toBeNull())
    expect(slot()).not.toHaveAttribute('inert')

    fireEvent.click(screen.getByText('open-home'))
    await waitFor(() => expect(slot()).toHaveAttribute('inert'), { timeout: 4000 })

    const dialog = screen.getByRole('dialog', { name: 'Dialog home' })
    act(() => dialog.focus())
    fireEvent.keyDown(dialog, { key: 'Escape' })
    await waitFor(() => expect(slot()).not.toHaveAttribute('inert'), { timeout: 4000 })
  })

  it('a press in the other pane, a tab strip or the rail closes nothing; its own backdrop does', () => {
    renderSplit()
    fireEvent.click(screen.getByText('open-home'))
    const left = screen.getByRole('dialog', { name: 'Dialog home' })

    fireEvent.mouseDown(screen.getByTestId('view-aurora'))
    fireEvent.mouseDown(screen.getAllByRole('tablist')[1])
    fireEvent.mouseDown(screen.getByTestId('rail'))
    expect(screen.getByRole('dialog', { name: 'Dialog home' })).toBe(left)

    fireEvent.mouseDown(overlayOf(left))
    expect(screen.queryByRole('dialog', { name: 'Dialog home' })).toBeNull()
  })

  it('a press on one pane\'s backdrop leaves the other pane\'s dialog open', () => {
    renderSplit()
    fireEvent.click(screen.getByText('open-home'))
    fireEvent.click(screen.getByText('open-aurora'))
    const right = screen.getByRole('dialog', { name: 'Dialog aurora' })
    fireEvent.mouseDown(overlayOf(right))
    expect(screen.queryByRole('dialog', { name: 'Dialog aurora' })).toBeNull()
    expect(screen.getByRole('dialog', { name: 'Dialog home' })).toBeInTheDocument()
  })

  it('a dialog stands down while its tab is hidden and comes back with it', () => {
    renderWorkspace()
    fireEvent.click(screen.getByText('open-home'))
    expect(screen.getByRole('dialog', { name: 'Dialog home' })).toBeInTheDocument()
    fireEvent.click(screen.getByText('rail-open-aurora'))
    expect(screen.queryByRole('dialog', { name: 'Dialog home' })).toBeNull()
    fireEvent.click(within(screen.getByRole('tablist')).getByText('Home'))
    expect(screen.getByRole('dialog', { name: 'Dialog home' })).toBeInTheDocument()
  })

  describe('window-level providers', () => {
    it('New Chat opened from a tab covers that tab\'s pane', () => {
      renderSplit()
      fireEvent.click(screen.getByText('rail-focus-left'))
      fireEvent.click(screen.getByText('new-chat-aurora'))
      const dialog = screen.getByRole('dialog', { name: 'Start a chat' })
      expect(host('right').contains(dialog)).toBe(true)
    })

    it('New Chat opened outside every tab covers the focused pane', () => {
      renderSplit()
      fireEvent.click(screen.getByText('rail-focus-right'))
      act(() => (document.activeElement as HTMLElement | null)?.blur())
      fireEvent.click(screen.getByText('rail-new-chat'))
      expect(host('right').contains(screen.getByRole('dialog', { name: 'Start a chat' }))).toBe(true)
    })

    it('New Chat opened outside every tab with focus in a pane covers that pane', () => {
      renderSplit()
      fireEvent.click(screen.getByText('rail-focus-right'))
      act(() => screen.getByText('open-home').focus())
      fireEvent.click(screen.getByText('rail-new-chat'))
      expect(host('left').contains(screen.getByRole('dialog', { name: 'Start a chat' }))).toBe(true)
    })

    it('a confirmation lands in the pane that asked, else the focused pane', async () => {
      renderSplit()
      const button = screen.getByText('confirm-aurora')
      act(() => button.focus())
      await act(async () => {
        fireEvent.click(button)
      })
      const asked = await screen.findByRole('alertdialog', undefined, { timeout: 4000 })
      expect(host('right').contains(asked)).toBe(true)
      fireEvent.click(within(asked).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })

      fireEvent.click(screen.getByText('rail-focus-left'))
      act(() => (document.activeElement as HTMLElement | null)?.blur())
      await act(async () => {
        void showConfirmation('From nowhere?')
      })
      const fallback = await screen.findByRole('alertdialog', undefined, { timeout: 4000 })
      expect(host('left').contains(fallback)).toBe(true)
      fireEvent.click(within(fallback).getByRole('button', { name: 'Cancel' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
    })
  })

  describe('dialogs with no tab', () => {
    it('a dialog mounted outside the workspace store lands in a pane host, not the body', async () => {
      renderSplit()
      act(() => screen.getByText('open-aurora').focus())
      fireEvent.click(screen.getByText('outside-open'))
      const dialog = await screen.findByRole('dialog', { name: 'Outside dialog' }, { timeout: 4000 })
      expect(host('right').contains(dialog)).toBe(true)
      expect(overlayOf(dialog).parentElement).not.toBe(document.body)
    })

    it('a dialog opened before the hosts register is placed in the focused pane once they do', async () => {
      renderWorkspace({ outsideOpen: true })
      await waitFor(
        () => expect(host('left').contains(screen.getByRole('dialog', { name: 'Outside dialog' }))).toBe(true),
        { timeout: 4000 },
      )
    })

    it('is bound to its pane: switching the pane\'s tab leaves it showing', () => {
      renderWorkspace()
      act(() => screen.getByText('open-home').focus())
      fireEvent.click(screen.getByText('rail-loose'))
      expect(host('left').contains(screen.getByRole('dialog', { name: 'Loose dialog' }))).toBe(true)

      fireEvent.click(screen.getByText('rail-open-aurora'))
      expect(screen.getByRole('dialog', { name: 'Loose dialog' })).toBeInTheDocument()

      // Closed and opened again from the other tab, it shows again.
      const dialog = screen.getByRole('dialog', { name: 'Loose dialog' })
      act(() => dialog.focus())
      fireEvent.keyDown(dialog, { key: 'Escape' })
      expect(screen.queryByRole('dialog', { name: 'Loose dialog' })).toBeNull()
      act(() => screen.getByText('open-aurora').focus())
      fireEvent.click(screen.getByText('rail-loose'))
      expect(host('left').contains(screen.getByRole('dialog', { name: 'Loose dialog' }))).toBe(true)
    })

    it('moves to the focused pane, still showing, when its pane closes', () => {
      renderSplit()
      act(() => screen.getByText('open-aurora').focus())
      fireEvent.click(screen.getByText('rail-loose'))
      expect(host('right').contains(screen.getByRole('dialog', { name: 'Loose dialog' }))).toBe(true)

      fireEvent.click(screen.getByText('rail-close-aurora'))
      expect(document.querySelector('[data-qt-workspace-pane="right"][data-qt-dialog-host]')).toBeNull()
      expect(host('left').contains(screen.getByRole('dialog', { name: 'Loose dialog' }))).toBe(true)
    })

    it('a confirmation in a pane that closes is answered "cancel", and the discard question recovers', async () => {
      renderSplit()
      act(() => screen.getByText('open-aurora').focus())
      fireEvent.click(screen.getByText('rail-dirty'))
      const dirty = screen.getByRole('dialog', { name: 'Dirty dialog' })
      expect(host('right').contains(dirty)).toBe(true)

      act(() => dirty.focus())
      await act(async () => {
        fireEvent.keyDown(dirty, { key: 'Escape' })
      })
      const asked = await screen.findByRole('alertdialog', undefined, { timeout: 4000 })
      expect(host('right').contains(asked)).toBe(true)

      fireEvent.click(screen.getByText('rail-close-aurora'))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
      const moved = screen.getByRole('dialog', { name: 'Dirty dialog' })
      expect(host('left').contains(moved)).toBe(true)

      // The guard is free to ask again.
      act(() => moved.focus())
      await act(async () => {
        fireEvent.keyDown(moved, { key: 'Escape' })
      })
      const again = await screen.findByRole('alertdialog', undefined, { timeout: 4000 })
      expect(host('left').contains(again)).toBe(true)
      fireEvent.click(within(again).getByRole('button', { name: 'Keep editing' }))
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
    })

    it('a plain confirmation answers false when its pane closes', async () => {
      renderSplit()
      act(() => screen.getByText('open-aurora').focus())
      let answer: Promise<boolean> | null = null
      await act(async () => {
        answer = showConfirmation('Carry on?')
      })
      expect(host('right').contains(await screen.findByRole('alertdialog', undefined, { timeout: 4000 }))).toBe(true)
      fireEvent.click(screen.getByText('rail-close-aurora'))
      await expect(answer).resolves.toBe(false)
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull(), { timeout: 4000 })
    })
  })

  describe('the window', () => {
    it('with no workspace host a dialog portals to the body', () => {
      const { container } = renderWithQuery(
        <WorkspaceDialogLayer>
          <BaseModal isOpen onClose={jest.fn()} title="Setup dialog">
            <p>body</p>
          </BaseModal>
        </WorkspaceDialogLayer>,
      )
      const dialog = screen.getByRole('dialog', { name: 'Setup dialog' })
      expect(container.contains(dialog)).toBe(false)
      expect(overlayOf(dialog).parentElement).toBe(document.body)
      expect(document.querySelector('[data-qt-dialog-host]')).toBeNull()
    })

    it('an image viewer opened in a tab stays on the body, and a dialog opened over it does too', () => {
      renderSplit()
      fireEvent.click(screen.getByText('viewer-aurora'))
      const viewer = screen.getByRole('dialog', { name: 'Viewer aurora' })
      expect(viewer.parentElement).toBe(document.body)
      expect(viewer).toHaveAttribute('data-qt-window-layer')

      fireEvent.click(screen.getByText('save-aurora'))
      const over = screen.getByRole('dialog', { name: 'Over viewer aurora' })
      expect(overlayOf(over).parentElement).toBe(document.body)
      expect(host('right').contains(over)).toBe(false)
    })

    it('a floating window stays on the body, and a dialog inside it opens on the body', () => {
      function Floating() {
        return (
          <FloatingDialog isOpen onClose={jest.fn()} title="Console" storageKey="test:floating">
            <BaseModal isOpen onClose={jest.fn()} title="Console dialog">
              <p>from the console</p>
            </BaseModal>
          </FloatingDialog>
        )
      }
      const views = { ...VIEWS, home: () => <Floating /> } as WorkspaceViewMap
      renderWithQuery(
        <WorkspaceProvider>
          <TabToolbarRegistryProvider>
            <WorkspacePortalRegistryProvider>
              <WorkspaceDialogLayer>
                <WorkspaceViewsProvider views={views}>
                  <WorkspaceHost />
                </WorkspaceViewsProvider>
              </WorkspaceDialogLayer>
            </WorkspacePortalRegistryProvider>
          </TabToolbarRegistryProvider>
        </WorkspaceProvider>,
      )
      const floating = screen.getByRole('dialog', { name: 'Console' })
      expect(floating.parentElement).toBe(document.body)
      const inner = screen.getByRole('dialog', { name: 'Console dialog' })
      expect(overlayOf(inner).parentElement).toBe(document.body)
      expect(host('left').contains(inner)).toBe(false)
    })
  })
})
