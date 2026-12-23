/**
 * SalonModePanes routing: legacy fallback (no workspace → in-chat SplitLayout)
 * and the workspace branch (each open document spawns its own child tab and the
 * pane is portaled into that tab's host). Guards the trickiest Phase 4 / multi-
 * document logic.
 */

import { useCallback, useState } from 'react'
import { act, render, screen, fireEvent, within } from '@testing-library/react'
import { SalonModePanes, documentPaneFor, type DocumentPaneDescriptor } from '@/app/salon/[id]/components/SalonModePanes'
import { WorkspaceProvider, useWorkspace } from '@/components/providers/workspace-provider'
import { createInitialState, focusedActiveTab, paneOfTab, workspaceReducer } from '@/lib/workspace/workspace-reducer'
import { serializeWorkspaceState, workspaceStorageKey } from '@/lib/workspace/workspace-persistence'
import {
  WorkspaceTabProvider,
  WorkspacePortalRegistryProvider,
  useWorkspacePortalRegistry,
  portalKey,
} from '@/components/workspace/workspace-tab-context'

/** Registers a portal host node for a document pane (stands in for a TabView). */
function DocHostProbe({ chatId, docId }: { chatId: string; docId: string }) {
  const reg = useWorkspacePortalRegistry()
  const setNode = reg?.setNode
  const ref = useCallback(
    (el: HTMLElement | null) => setNode?.(portalKey('document', chatId, docId), el),
    [setNode, chatId, docId]
  )
  return <div data-testid={`host-document-${docId}`} ref={ref} />
}

/** Surfaces how many document tabs exist in the workspace. */
function DocTabCount() {
  const { state } = useWorkspace()
  const n = Object.values(state.tabs).filter((t) => t.kind === 'document').length
  return <div data-testid="doc-tab-count">{n}</div>
}

const baseProps = {
  parentChatId: 'c1',
  chatTitle: 'My Chat',
  mode: 'normal' as const,
  dividerPosition: 50,
  onDividerPositionChange: () => {},
  rightPaneVerticalSplit: 50,
  onRightPaneVerticalSplitChange: () => {},
  terminalContent: null,
  terminalActive: false,
  onCloseTerminal: () => {},
  onSettleDocuments: async () => null,
}

describe('SalonModePanes — legacy (no workspace)', () => {
  it('renders the in-chat SplitLayout with the chat content', () => {
    render(
      <SalonModePanes
        {...baseProps}
        chatContent={<div>CHAT-BODY</div>}
        documentPanes={[]}
        focusedDocId={null}
        onCloseDocument={() => {}}
      />
    )
    expect(screen.getByText('CHAT-BODY')).toBeInTheDocument()
  })

  it('shows the focused document in the single pane', () => {
    render(
      <SalonModePanes
        {...baseProps}
        mode="split"
        chatContent={<div>CHAT-BODY</div>}
        documentPanes={[
          { docId: 'd1', displayTitle: 'One', content: <div>DOC-ONE</div> },
          { docId: 'd2', displayTitle: 'Two', content: <div>DOC-TWO</div> },
        ]}
        focusedDocId="d2"
        onCloseDocument={() => {}}
      />
    )
    expect(screen.getByText('DOC-TWO')).toBeInTheDocument()
    expect(screen.queryByText('DOC-ONE')).not.toBeInTheDocument()
  })
})

describe('SalonModePanes — workspace branch', () => {
  beforeEach(() => window.localStorage.clear())

  function CloseChatTab() {
    const { requestCloseTab, state } = useWorkspace()
    const front = focusedActiveTab(state)
    return (
      <>
        <button onClick={() => { closing = requestCloseTab('salon-tab') as unknown as Promise<unknown> }}>close-chat</button>
        <div data-testid="front">{front?.kind}</div>
      </>
    )
  }
  let closing: Promise<unknown>
  let held: string | null = null

  function WorkspaceHarness() {
    const [docs, setDocs] = useState<DocumentPaneDescriptor[]>([])
    const openDoc = (docId: string) =>
      setDocs((prev) =>
        prev.some((d) => d.docId === docId)
          ? prev
          : [...prev, { docId, displayTitle: docId.toUpperCase(), content: <div>{`DOC-${docId}`}</div> }]
      )
    const closeDoc = (docId: string) => setDocs((prev) => prev.filter((d) => d.docId !== docId))
    return (
      <WorkspaceProvider>
        <WorkspacePortalRegistryProvider>
          <WorkspaceTabProvider tabId="salon-tab">
            <SalonModePanes
              {...baseProps}
              chatContent={<div>CHAT-BODY</div>}
              documentPanes={docs}
              focusedDocId={docs[docs.length - 1]?.docId ?? null}
              onCloseDocument={closeDoc}
              onSettleDocuments={async () => held}
            />
          </WorkspaceTabProvider>
          <DocHostProbe chatId="c1" docId="d1" />
          <DocHostProbe chatId="c1" docId="d2" />
          <DocTabCount />
          <CloseChatTab />
          <button onClick={() => openDoc('d1')}>open-d1</button>
          <button onClick={() => openDoc('d2')}>open-d2</button>
          <button onClick={() => closeDoc('d1')}>close-d1</button>
        </WorkspacePortalRegistryProvider>
      </WorkspaceProvider>
    )
  }

  it("a document held open holds its chat's tab, and comes forward", async () => {
    held = 'd1'
    render(<WorkspaceHarness />)
    fireEvent.click(screen.getByText('open-d1'))
    fireEvent.click(screen.getByText('close-chat'))
    await act(async () => { await closing })
    expect(screen.getByTestId('front').textContent).toBe('document')
    expect(screen.getByTestId('doc-tab-count').textContent).toBe('1')
    held = null
  })

  it('opens a document child tab per open document and portals each pane into its host', () => {
    render(<WorkspaceHarness />)

    // Chat content renders inline in the workspace branch.
    expect(screen.getByText('CHAT-BODY')).toBeInTheDocument()
    expect(screen.getByTestId('doc-tab-count').textContent).toBe('0')

    fireEvent.click(screen.getByText('open-d1'))
    expect(screen.getByTestId('doc-tab-count').textContent).toBe('1')
    expect(within(screen.getByTestId('host-document-d1')).getByText('DOC-d1')).toBeInTheDocument()

    fireEvent.click(screen.getByText('open-d2'))
    expect(screen.getByTestId('doc-tab-count').textContent).toBe('2')
    expect(within(screen.getByTestId('host-document-d2')).getByText('DOC-d2')).toBeInTheDocument()
  })

  it('closes only the affected document tab when one document closes', () => {
    render(<WorkspaceHarness />)
    fireEvent.click(screen.getByText('open-d1'))
    fireEvent.click(screen.getByText('open-d2'))
    expect(screen.getByTestId('doc-tab-count').textContent).toBe('2')

    fireEvent.click(screen.getByText('close-d1'))
    expect(screen.getByTestId('doc-tab-count').textContent).toBe('1')
    // The surviving document's pane is still portaled.
    expect(within(screen.getByTestId('host-document-d2')).getByText('DOC-d2')).toBeInTheDocument()
  })
})

describe('SalonModePanes — a restored layout', () => {
  /**
   * The saved layout has the chat, its document and terminal child tabs, and
   * Home in front. On load the Salon view mounts and re-adopts its child tabs;
   * that must not bring one of them to the front.
   */
  function saveLayout() {
    let s = createInitialState('home')
    s = workspaceReducer(s, { type: 'OPEN_TAB', id: 'salon-tab', kind: 'salon', payload: { chatId: 'c1' } })
    s = workspaceReducer(s, {
      type: 'OPEN_TAB',
      id: 'doc-tab',
      kind: 'document',
      payload: { chatId: 'c1', chatDocumentId: 'd1', displayTitle: 'D1' },
      parentTabId: 'salon-tab',
    })
    s = workspaceReducer(s, {
      type: 'OPEN_TAB',
      id: 'term-tab',
      kind: 'terminal',
      payload: { chatId: 'c1' },
      parentTabId: 'salon-tab',
    })
    s = workspaceReducer(s, { type: 'SET_ACTIVE', pane: 'left', id: 'home' })
    window.localStorage.setItem(workspaceStorageKey(), serializeWorkspaceState(s))
  }

  function Front() {
    const { state } = useWorkspace()
    const tabs = Object.values(state.tabs)
    return (
      <div>
        <div data-testid="front">{focusedActiveTab(state)?.id ?? ''}</div>
        <div data-testid="kinds">{tabs.map((t) => t.kind).sort().join(',')}</div>
      </div>
    )
  }

  /** Mounts the Salon only once the layout is restored, as TabView does. */
  function RestoredSalon({ terminalActive, docs }: { terminalActive: boolean; docs: DocumentPaneDescriptor[] }) {
    const { hydrated } = useWorkspace()
    const [extra, setExtra] = useState<DocumentPaneDescriptor[]>([])
    if (!hydrated) return null
    const panes = [...docs, ...extra]
    return (
      <WorkspaceTabProvider tabId="salon-tab">
        <SalonModePanes
          {...baseProps}
          terminalActive={terminalActive}
          chatContent={<div>CHAT-BODY</div>}
          documentPanes={panes}
          focusedDocId={panes[panes.length - 1]?.docId ?? null}
          onCloseDocument={() => {}}
        />
        <button onClick={() => setExtra([{ docId: 'd2', displayTitle: 'D2', content: <div>DOC-d2</div> }])}>
          open-d2
        </button>
      </WorkspaceTabProvider>
    )
  }

  function renderRestored(props: { terminalActive: boolean; docs: DocumentPaneDescriptor[] }) {
    return render(
      <WorkspaceProvider>
        <WorkspacePortalRegistryProvider>
          <RestoredSalon {...props} />
          <Front />
        </WorkspacePortalRegistryProvider>
      </WorkspaceProvider>
    )
  }

  beforeEach(() => {
    window.localStorage.clear()
    saveLayout()
  })

  it('re-adopts an existing document tab without bringing it to the front', () => {
    renderRestored({ terminalActive: false, docs: [{ docId: 'd1', displayTitle: 'D1', content: <div>DOC-d1</div> }] })
    expect(screen.getByTestId('front').textContent).toBe('home')
    expect(screen.getByTestId('kinds').textContent).toBe('document,home,salon,terminal')
  })

  it('re-adopts an existing terminal tab without bringing it to the front', () => {
    renderRestored({ terminalActive: true, docs: [] })
    expect(screen.getByTestId('front').textContent).toBe('home')
    expect(screen.getByTestId('kinds').textContent).toBe('document,home,salon,terminal')
  })

  it('still brings a document the user opens to the front', () => {
    renderRestored({ terminalActive: false, docs: [{ docId: 'd1', displayTitle: 'D1', content: <div>DOC-d1</div> }] })
    fireEvent.click(screen.getByText('open-d2'))
    expect(screen.getByTestId('kinds').textContent).toBe('document,document,home,salon,terminal')
    expect(screen.getByTestId('front').textContent).not.toBe('home')
  })
})


describe('SalonModePanes — where a new document tab opens', () => {
  /** Saves a layout with the chat tab in `chatPane` (Home beside it when split). */
  function saveLayout(chatPane: 'left' | 'right') {
    let s = createInitialState('home')
    s = workspaceReducer(s, {
      type: 'OPEN_TAB',
      id: 'salon-tab',
      kind: 'salon',
      payload: { chatId: 'c1' },
      pane: chatPane,
    })
    window.localStorage.setItem(workspaceStorageKey(), serializeWorkspaceState(s))
  }

  function Layout() {
    const { state } = useWorkspace()
    const docPane = (docId: string) => {
      const tab = Object.values(state.tabs).find(
        (t) => t.kind === 'document' && (t.payload as { chatDocumentId?: string })?.chatDocumentId === docId
      )
      if (!tab) return 'none'
      return paneOfTab(state, tab.id) ?? 'none'
    }
    return (
      <div>
        <div data-testid="split">{state.panes.right ? 'split' : 'unsplit'}</div>
        <div data-testid="chat-pane">{paneOfTab(state, 'salon-tab') ?? 'none'}</div>
        <div data-testid="d1-pane">{docPane('d1')}</div>
        <div data-testid="d2-pane">{docPane('d2')}</div>
      </div>
    )
  }

  function Salon() {
    const { hydrated } = useWorkspace()
    const [docs, setDocs] = useState<DocumentPaneDescriptor[]>([])
    if (!hydrated) return null
    const open = (docId: string) =>
      setDocs((prev) => [...prev, { docId, displayTitle: docId, content: <div>{`DOC-${docId}`}</div> }])
    return (
      <WorkspaceTabProvider tabId="salon-tab">
        <SalonModePanes
          {...baseProps}
          chatContent={<div>CHAT-BODY</div>}
          documentPanes={docs}
          focusedDocId={docs[docs.length - 1]?.docId ?? null}
          onCloseDocument={() => {}}
        />
        <button onClick={() => open('d1')}>open-d1</button>
        <button onClick={() => open('d2')}>open-d2</button>
      </WorkspaceTabProvider>
    )
  }

  function renderSalon() {
    return render(
      <WorkspaceProvider>
        <WorkspacePortalRegistryProvider>
          <Salon />
          <Layout />
        </WorkspacePortalRegistryProvider>
      </WorkspaceProvider>
    )
  }

  beforeEach(() => window.localStorage.clear())

  it('splits an unsplit workspace and puts the document on the right, the chat on the left', () => {
    saveLayout('left')
    renderSalon()
    expect(screen.getByTestId('split').textContent).toBe('unsplit')

    fireEvent.click(screen.getByText('open-d1'))
    expect(screen.getByTestId('split').textContent).toBe('split')
    expect(screen.getByTestId('chat-pane').textContent).toBe('left')
    expect(screen.getByTestId('d1-pane').textContent).toBe('right')

    // A second document joins the first, still opposite the chat.
    fireEvent.click(screen.getByText('open-d2'))
    expect(screen.getByTestId('d2-pane').textContent).toBe('right')
  })

  it('opens the document on the left when the chat is in the right pane', () => {
    saveLayout('right')
    renderSalon()
    expect(screen.getByTestId('chat-pane').textContent).toBe('right')

    fireEvent.click(screen.getByText('open-d1'))
    expect(screen.getByTestId('chat-pane').textContent).toBe('right')
    expect(screen.getByTestId('d1-pane').textContent).toBe('left')
  })
})

describe('documentPaneFor', () => {
  it('is the pane opposite the chat tab, and right when the chat tab is in no pane', () => {
    let s = createInitialState('home')
    expect(documentPaneFor(s, 'home')).toBe('right')
    expect(documentPaneFor(s, 'missing')).toBe('right')
    s = workspaceReducer(s, { type: 'OPEN_TAB', id: 'chat', kind: 'salon', payload: { chatId: 'c1' }, pane: 'right' })
    expect(documentPaneFor(s, 'chat')).toBe('left')
  })
})
