/**
 * The attachment picker's Quilltap Uploads source is the Uploads store,
 * browsed with the Scriptorium's folder browser like every other source
 * (refactor 4.12 browser family, phase 5). It has its own card, is left out
 * of the Document Stores list, and a pick is pinned to the chat through
 * `attach-mount-file` — never the old link-by-file-id.
 */

import React from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import LibraryFilePickerModal from '@/components/chat/LibraryFilePickerModal'

jest.mock('@/lib/toast', () => ({
  showSuccessToast: jest.fn(),
  showErrorToast: jest.fn(),
  showWarningToast: jest.fn(),
  showInfoToast: jest.fn(),
}))

jest.mock('@/lib/hooks/use-projects', () => ({
  useProjectsQuery: () => ({ data: [], isLoading: false }),
}))

const mockStores = jest.fn()
jest.mock('@/lib/hooks/use-document-stores', () => ({
  useDocumentStoresQuery: () => ({ data: mockStores(), isLoading: false }),
}))

jest.mock('@/components/library/LibraryBrowser', () => ({
  LibraryBrowser: ({
    view,
    onPickFile,
  }: {
    view: { source: { store: { id?: string; projectId?: string } } }
    onPickFile: (entry: unknown) => void
  }) => {
    const storeId = view.source.store.id
    if (!storeId) return <div>project browser</div>
    return (
      <button
        type="button"
        onClick={() => onPickFile({ mountPointId: storeId, relativePath: 'chat/notes.md', fileName: 'notes.md' })}
      >
        store browser {storeId}
      </button>
    )
  },
}))

const UPLOADS = { id: 'mp-uploads', name: 'Quilltap Uploads', mountType: 'database', storeType: 'documents', enabled: true, isUploadsStore: true }
const LIBRARY = { id: 'mp-library', name: 'Reference Library', mountType: 'database', storeType: 'documents', enabled: true }

// jest.setup replaces global.fetch with a plain jest.fn; own it per test.
const mockFetch = jest.fn()

beforeEach(() => {
  mockStores.mockReset()
  mockStores.mockReturnValue([UPLOADS, LIBRARY])
  mockFetch.mockReset()
  mockFetch.mockImplementation(async (url: string) => {
    const body = url.includes('action=photo-albums')
      ? { albums: [] }
      : url.includes('action=group-stores')
        ? { stores: [] }
        : {}
    return { ok: true, status: 200, json: async () => body }
  })
  global.fetch = mockFetch as unknown as typeof fetch
})

function openPicker(onMountFileAttached = jest.fn()) {
  renderWithQuery(
    <LibraryFilePickerModal isOpen onClose={jest.fn()} chatId="chat-1" onMountFileAttached={onMountFileAttached} />
  )
  return screen.findByRole('dialog')
}

describe('LibraryFilePickerModal — the Uploads store is labelled Quilltap Uploads', () => {
  it('opens the Uploads store in the folder browser from the Quilltap Uploads card', async () => {
    const dialog = await openPicker()

    fireEvent.click(within(dialog).getByRole('button', { name: /Quilltap Uploads/ }))

    expect(await within(dialog).findByText('store browser mp-uploads')).toBeInTheDocument()
    expect(within(dialog).getByText('Browse Files — Quilltap Uploads')).toBeInTheDocument()
  })

  it('lists the Uploads store once: as its own card, not among the document stores', async () => {
    const dialog = await openPicker()

    expect(within(dialog).getByRole('button', { name: /Reference Library/ })).toBeInTheDocument()
    expect(within(dialog).getAllByRole('button', { name: /Quilltap Uploads/ })).toHaveLength(1)
  })

  it('offers no Quilltap Uploads card when the instance has no Uploads store', async () => {
    mockStores.mockReturnValue([LIBRARY])
    const dialog = await openPicker()

    expect(within(dialog).queryByRole('button', { name: /^📁/ })).not.toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: /Reference Library/ })).toBeInTheDocument()
  })

  it('pins a general file to the chat through attach-mount-file', async () => {
    const onMountFileAttached = jest.fn()
    const dialog = await openPicker(onMountFileAttached)

    fireEvent.click(within(dialog).getByRole('button', { name: /Quilltap Uploads/ }))
    fireEvent.click(await within(dialog).findByText('store browser mp-uploads'))

    await waitFor(() => expect(onMountFileAttached).toHaveBeenCalled())
    const attach = mockFetch.mock.calls.find(([url]) => String(url).includes('action=attach-mount-file'))
    expect(attach).toBeDefined()
    expect(JSON.parse(attach![1].body)).toEqual({ mountPointId: 'mp-uploads', relativePath: 'chat/notes.md' })
    expect(mockFetch.mock.calls.some(([url]) => String(url).includes('action=link'))).toBe(false)
  })
})
