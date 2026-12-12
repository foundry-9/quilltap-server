/**
 * What the view decides in `LibraryBrowser`: its `actions` narrow what the
 * store's capabilities allow (row menus, folder menus, the select-mode
 * buttons and Upload here), never widen them; and the layout choice is kept
 * under the view's `layoutKey`, so browsers on one key follow each other and
 * a browser on another key keeps its own. Also the store-lookup notices of a
 * view whose store must be found (a project with none, Uploads unreachable).
 */

import React from 'react'
import { act, screen, fireEvent, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { LibraryBrowser } from '@/components/library/LibraryBrowser'
import { filesView, projectFilesView, storeView, STORE_LAYOUT_KEY, type LibraryView } from '@/lib/library/views'

jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn(async () => true) }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('@/components/providers/workspace-provider', () => ({ useWorkspaceOptional: () => null }))
jest.mock('@/components/library/DocumentViewer', () => ({
  DocumentViewerModal: () => null,
  downloadDocument: jest.fn(),
  documentShareRequest: jest.fn(),
}))

const T = '2026-11-02T00:00:00.000Z'
const CAPS = { canWrite: true, canDelete: true, canCreateFolder: true, canMoveIn: true, canMoveOut: true, canConvert: true }
const STORE = {
  id: 'mp-a', name: 'Gearbox', basePath: '', mountType: 'database', storeType: 'documents', enabled: true, capabilities: CAPS,
  includePatterns: [], excludePatterns: [], lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
  conversionStatus: 'idle', conversionError: null, fileCount: 1, chunkCount: 0, totalSizeBytes: 100,
  embeddedChunkCount: 0, createdAt: T, updatedAt: T,
}
const FILE = {
  id: 'link-1', fileId: 'file-1', mountPointId: 'mp-a', relativePath: 'cogs.md', fileName: 'cogs.md', folderId: null,
  originalFileName: null, originalMimeType: null, description: '', descriptionUpdatedAt: null, conversionStatus: 'converted',
  conversionError: null, plainTextLength: null, extractedTextSha256: null, extractionStatus: 'none', extractionError: null,
  chunkCount: 0, linkGroupId: null, linkCount: 1, lastModified: T, createdAt: T, updatedAt: T, sha256: 'x',
  fileSizeBytes: 100, fileType: 'markdown', source: 'database',
}

let routes: Record<string, unknown>

beforeEach(() => {
  window.localStorage.clear()
  routes = {
    '/api/v1/mount-points': { mountPoints: [STORE] },
    '/api/v1/mount-points/mp-a': { mountPoint: STORE },
    '/api/v1/mount-points/mp-a/files': { files: [FILE], folders: ['Springs'] },
  }
  global.fetch = jest.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), 'http://localhost')
    const payload = routes[url.pathname]
    if (payload === undefined) {
      return { ok: false, status: 500, statusText: 'Error', json: async () => ({ error: 'Broken' }) } as Response
    }
    return { ok: true, status: 200, statusText: 'OK', json: async () => payload } as Response
  }) as unknown as typeof fetch
})

function menuItems(label: string): string[] {
  fireEvent.click(screen.getByRole('button', { name: label }))
  return within(screen.getByRole('menu', { name: label }))
    .getAllByRole('menuitem')
    .map((m) => m.textContent ?? '')
}

describe('LibraryBrowser and its view', () => {
  it('a view that offers fewer actions narrows every menu and button', async () => {
    const readOnly: LibraryView = { ...storeView('mp-a'), actions: ['open', 'download'] }
    renderWithQuery(<LibraryBrowser view={readOnly} />)
    await screen.findByText('cogs.md')

    expect(menuItems('Actions for cogs.md')).toEqual(['Open', 'Download'])
    expect(screen.queryByText('Upload here')).toBeNull()
    fireEvent.keyDown(screen.getByRole('menu', { name: 'Actions for cogs.md' }), { key: 'Escape' })

    // The folder ⋮ keeps what is not the view's (rename, delete) but loses Move and Copy.
    const row = screen.getAllByTestId('documents-folder-row')[0]
    fireEvent.click(within(row).getByRole('button', { name: 'Folder actions for Springs' }))
    const folderMenu = screen.getAllByRole('menuitem').map((m) => m.textContent)
    expect(folderMenu).not.toContain('Move to…')
    expect(folderMenu).not.toContain('Copy to…')
  })

  it('a store view offers what the store allows, Upload here included', async () => {
    renderWithQuery(<LibraryBrowser view={storeView('mp-a')} />)
    await screen.findByText('cogs.md')
    expect(menuItems('Actions for cogs.md')).toEqual(
      expect.arrayContaining(['Open', 'Rename', 'Move to…', 'Copy to…', 'Hard link to…', 'Download', 'Delete']),
    )
    expect(screen.getByText('Upload here')).toBeInTheDocument()
  })

  it('keeps the layout under the view’s key: one key follows itself, another keeps its own', async () => {
    const elsewhere: LibraryView = { ...storeView('mp-a'), layoutKey: 'quilltap.test.otherLayout' }
    renderWithQuery(
      <>
        <section aria-label="first">
          <LibraryBrowser view={storeView('mp-a')} />
        </section>
        <section aria-label="second">
          <LibraryBrowser view={storeView('mp-a')} />
        </section>
        <section aria-label="third">
          <LibraryBrowser view={elsewhere} />
        </section>
      </>,
    )
    await screen.findAllByText('cogs.md')
    const first = screen.getByRole('region', { name: 'first' })
    const second = screen.getByRole('region', { name: 'second' })
    const third = screen.getByRole('region', { name: 'third' })

    act(() => {
      fireEvent.click(within(first).getByRole('button', { name: 'Pictures' }))
    })
    expect(window.localStorage.getItem(STORE_LAYOUT_KEY)).toBe('grid')
    expect(within(second).getByRole('button', { name: 'Pictures' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(third).getByRole('button', { name: 'List' })).toHaveAttribute('aria-pressed', 'true')

    // Put the shared key back for the other suites in this worker.
    act(() => {
      fireEvent.click(within(first).getByRole('button', { name: 'List' }))
    })
  })

  it('says the project store could not be reached when its lookup fails', async () => {
    renderWithQuery(<LibraryBrowser view={projectFilesView('proj-gone')} />)
    expect(await screen.findByText('The project’s document store could not be reached just now.')).toBeInTheDocument()
  })

  it('says Quilltap Uploads could not be reached when the store list fails', async () => {
    delete routes['/api/v1/mount-points']
    renderWithQuery(<LibraryBrowser view={filesView()} />)
    expect(await screen.findByText('Quilltap Uploads could not be reached just now.')).toBeInTheDocument()
  })

  it('shows the lookup line while the project store is being found', () => {
    renderWithQuery(<LibraryBrowser view={projectFilesView('proj-slow')} />)
    expect(screen.getByText("Finding the project's shelves…")).toBeInTheDocument()
  })
})
