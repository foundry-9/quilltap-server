/**
 * Document Mode's reading view (#704). A Markdown file shows one of three
 * surfaces: the rich editor, Source, or Read. Read and Source are exclusive;
 * entering Read flushes pending edits first; the view renders the document's
 * current content, so a change from outside shows up in place; formatting is
 * disabled while it shows; and a doc_focus request waits for the editor, as
 * it does in Source.
 */

import React from 'react'
import { fireEvent, render as rtlRender, screen } from '@testing-library/react'
import { createQueryWrapper } from '../../../helpers/renderWithQuery'
import DocumentPane from '@/components/chat/DocumentPane'
import type { ActiveDocument, FocusRequest } from '@/components/chat/hooks/useDocumentMode'

jest.mock('@/hooks/useChatSettingsQuery', () => ({ useChatSettingsQuery: () => ({ data: false }) }))
jest.mock('@/components/workspace/workspace-tab-context', () => ({ useWorkspaceTabId: () => 'tab-1' }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn() }))
jest.mock('@/lib/toast', () => ({ showSuccessToast: jest.fn() }))
jest.mock('@/lib/hooks/use-profiles', () => ({
  useRoleplayTemplatesQuery: () => ({ data: null, isLoading: false }),
}))
// The real view renders through ESM-only react-markdown (its own tests cover it).
jest.mock('@/components/files/FilePreview/MarkdownDocumentView', () => ({
  __esModule: true,
  default: ({ content }: { content: string }) => <div data-testid="reading-view">{content}</div>,
}))

const TEXT = '# Plan\n\nA flow:\n\n```mermaid\nflowchart TD\n  A --> B\n```\n'

function doc(content: string): ActiveDocument {
  return { id: 'doc-1', filePath: 'notes/Plan.md', scope: 'general', displayTitle: 'Plan', content }
}

type Props = React.ComponentProps<typeof DocumentPane>

// The editor's @-reference menu reads the document list through TanStack Query.
const render = (ui: React.ReactElement) => rtlRender(ui, { wrapper: createQueryWrapper().wrapper })

let onFlushSave: jest.Mock
let onFocusProcessed: jest.Mock

function props(document: ActiveDocument, extra: Partial<Props> = {}): Props {
  return {
    document,
    mode: 'split',
    isDirty: false,
    isSaving: false,
    contentVersion: 1,
    baselineContent: document.content,
    getScrollPosition: () => 0,
    setScrollPosition: jest.fn(),
    onContentChange: jest.fn(),
    onBlur: jest.fn(),
    onFlushSave,
    onToggleFocusMode: jest.fn(),
    onCloseDocument: jest.fn(),
    onDeleteDocument: jest.fn(),
    focusRequest: null,
    onFocusResolved: jest.fn(),
    onFocusProcessed,
    ...extra,
  }
}

const readButton = () => screen.getByRole('button', { name: 'Read' })
const sourceButton = () => screen.getByRole('button', { name: /markdown source|rich text editor/ })
const sourceTextarea = () => screen.queryByRole('textbox', { name: 'Document source' })

beforeAll(() => {
  const rect = () => ({ x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) }) as DOMRect
  if (!Range.prototype.getBoundingClientRect) Range.prototype.getBoundingClientRect = rect
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => Object.assign([], { item: () => null }) as unknown as DOMRectList
  }
})

beforeEach(() => {
  onFlushSave = jest.fn()
  onFocusProcessed = jest.fn()
})

describe('Document Mode reading view', () => {
  it('opens in the rich editor with Read off', async () => {
    render(<DocumentPane {...props(doc(TEXT))} />)
    expect(readButton()).toHaveAttribute('aria-pressed', 'false')
    expect(screen.queryByTestId('reading-view')).toBeNull()
  })

  it('shows the document read-only, flushing pending edits first, and goes back to the editor', async () => {
    render(<DocumentPane {...props(doc(TEXT))} />)
    fireEvent.click(readButton())
    expect(onFlushSave).toHaveBeenCalledTimes(1)
    expect(readButton()).toHaveAttribute('aria-pressed', 'true')
    expect((await screen.findByTestId('reading-view')).textContent).toBe(TEXT)
    expect(document.querySelector('.qt-doc-gutter')).toBeNull()

    fireEvent.click(readButton())
    expect(screen.queryByTestId('reading-view')).toBeNull()
    expect(document.querySelector('.qt-doc-gutter')).not.toBeNull()
  })

  it('keeps Read and Source exclusive', async () => {
    render(<DocumentPane {...props(doc(TEXT))} />)
    fireEvent.click(sourceButton())
    expect(sourceTextarea()).not.toBeNull()

    fireEvent.click(readButton())
    expect(sourceTextarea()).toBeNull()
    expect(await screen.findByTestId('reading-view')).toBeInTheDocument()
    expect(sourceButton()).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(sourceButton())
    expect(screen.queryByTestId('reading-view')).toBeNull()
    expect(sourceTextarea()).not.toBeNull()
    expect(readButton()).toHaveAttribute('aria-pressed', 'false')
  })

  it('disables the formatting buttons but not the view toggles', async () => {
    render(<DocumentPane {...props(doc(TEXT))} />)
    fireEvent.click(readButton())
    expect(screen.getByRole('button', { name: 'Code block' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Insert emoji' })).toBeDisabled()
    expect(readButton()).toBeEnabled()
    expect(sourceButton()).toBeEnabled()
  })

  it('re-renders in place when the content changes from outside', async () => {
    const { rerender } = render(<DocumentPane {...props(doc(TEXT))} />)
    fireEvent.click(readButton())
    const changed = TEXT.replace('A --> B', 'A --> C')
    rerender(<DocumentPane {...props(doc(changed), { contentVersion: 2 })} />)
    expect((await screen.findByTestId('reading-view')).textContent).toBe(changed)
  })

  it('leaves a doc_focus request for the editor, as Source does', async () => {
    const { rerender } = render(<DocumentPane {...props(doc(TEXT))} />)
    fireEvent.click(readButton())
    const request: FocusRequest = { anchor: 'A flow' }
    rerender(<DocumentPane {...props(doc(TEXT), { focusRequest: request })} />)
    expect(onFocusProcessed).not.toHaveBeenCalled()
    expect(await screen.findByTestId('reading-view')).toBeInTheDocument()
  })
})
