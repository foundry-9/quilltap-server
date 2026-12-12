/**
 * The four screens that browse one store through the Library browser, each
 * with its view (refactor 4.17 spec 7, Phase 6), rendered whole against a
 * mocked API: Files (`filesView`, Quilltap Uploads found by its flag), the
 * Scriptorium's store page (`storeView`), the project page's Files card and
 * its Browse All (`projectFilesView`, the project's own store; the card's own
 * list became the compact Library list in Phase 9) and Document Mode's picker
 * (`storeView` in pick mode). Each pins what the screen shows, so a change to
 * the browser that moves a screen shows here.
 */

import React from 'react'
import { screen, fireEvent, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { FilesView } from '@/app/files/FilesView'
import { DocumentStoreDetailView } from '@/app/scriptorium/[id]/DocumentStoreDetailView'
import { FilesCard } from '@/app/prospero/[id]/components/FilesCard'
import DocumentPickerModal from '@/components/chat/DocumentPickerModal'

jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn(async () => true) }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('@/components/providers/workspace-provider', () => ({ useWorkspaceOptional: () => null }))
jest.mock('@/components/providers/theme-provider', () => ({ useSubsystemBackgroundStyle: () => undefined }))
jest.mock('@/components/workspace/workspace-tab-context', () => ({
  ...jest.requireActual('@/components/workspace/workspace-tab-context'),
  useOnTabActivated: jest.fn(),
}))
jest.mock('@/app/files/StrayFilesNotice', () => ({ StrayFilesNotice: () => null }))
jest.mock('@/components/library/DocumentViewer', () => ({
  DocumentViewerModal: () => null,
  downloadDocument: jest.fn(),
  documentShareRequest: jest.fn(),
}))

const T = '2026-11-02T00:00:00.000Z'
const CAPS = { canWrite: true, canDelete: true, canCreateFolder: true, canMoveIn: true, canMoveOut: true, canConvert: true }

function store(id: string, name: string, fields: Record<string, unknown> = {}) {
  return {
    id, name, basePath: '', mountType: 'database', storeType: 'documents', enabled: true, capabilities: CAPS,
    includePatterns: [], excludePatterns: [], lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
    conversionStatus: 'idle', conversionError: null, fileCount: 2, chunkCount: 0, totalSizeBytes: 200,
    embeddedChunkCount: 0, createdAt: T, updatedAt: T, ...fields,
  }
}

function file(mountPointId: string, relativePath: string) {
  return {
    id: `link-${mountPointId}-${relativePath}`, fileId: `file-${relativePath}`, mountPointId, relativePath,
    fileName: relativePath.split('/').pop(), folderId: null, originalFileName: null, originalMimeType: null,
    description: '', descriptionUpdatedAt: null, conversionStatus: 'converted', conversionError: null,
    plainTextLength: null, extractedTextSha256: null, extractionStatus: 'none', extractionError: null,
    chunkCount: 0, linkGroupId: null, linkCount: 1, lastModified: T, createdAt: T, updatedAt: T,
    sha256: 'x', fileSizeBytes: 100, fileType: 'markdown', source: 'database',
  }
}

const STORES = {
  'mp-uploads': store('mp-uploads', 'Quilltap Uploads'),
  'mp-ledger': store('mp-ledger', 'Brass Ledger'),
  'mp-project': store('mp-project', 'Project Files: Clockwork Orchard'),
} as Record<string, ReturnType<typeof store>>

const LISTINGS: Record<string, { files: unknown[]; folders: string[] }> = {
  'mp-uploads': { files: [file('mp-uploads', 'pasted-receipt.md'), file('mp-uploads', 'reports/almanack.md')], folders: ['reports'] },
  'mp-ledger': { files: [file('mp-ledger', 'inventory.md')], folders: ['Letters'] },
  'mp-project': { files: [file('mp-project', 'orchard-plan.md')], folders: [] },
}

let storeList: Array<Record<string, unknown>>
let projectStores: { mountPoints: Array<Record<string, unknown>>; officialMountPointId: string | null }
const requested: string[] = []

beforeEach(() => {
  requested.length = 0
  storeList = [
    { ...STORES['mp-uploads'], isUploadsStore: true },
    STORES['mp-ledger'],
    STORES['mp-project'],
  ]
  projectStores = { mountPoints: [STORES['mp-project']], officialMountPointId: 'mp-project' }
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    const method = init?.method ?? 'GET'
    requested.push(`${method} ${url.pathname}${url.search}`)
    const path = url.pathname
    let payload: unknown = { success: true }
    if (method === 'GET' && path === '/api/v1/mount-points') payload = { mountPoints: storeList }
    const one = /^\/api\/v1\/mount-points\/([^/]+)$/.exec(path)
    if (method === 'GET' && one && STORES[one[1]]) payload = { mountPoint: STORES[one[1]] }
    const listing = /^\/api\/v1\/mount-points\/([^/]+)\/files$/.exec(path)
    if (method === 'GET' && listing) payload = LISTINGS[listing[1]] ?? { files: [], folders: [] }
    if (path === '/api/v1/projects/proj-1/mount-points') payload = projectStores
    if (path === '/api/v1/chats/chat-1') {
      if (url.searchParams.get('action') === 'accessible-stores') {
        payload = {
          stores: [{ mountPointId: 'mp-ledger', name: 'Brass Ledger', label: 'Brass Ledger', kind: 'document-store', mountType: 'database', storeType: 'documents' }],
          projectLibrary: null,
          generalLibrary: null,
        }
      } else {
        payload = { documents: [] }
      }
    }
    return { ok: true, status: 200, statusText: 'OK', json: async () => payload } as Response
  }) as unknown as typeof fetch
})

describe('Files (filesView)', () => {
  it('browses Quilltap Uploads, found by its flag, under the page heading', async () => {
    renderWithQuery(<FilesView />)
    expect(screen.getByRole('heading', { level: 1, name: 'Files' })).toBeInTheDocument()
    expect(screen.getByText('Your uploads: files that belong to no project')).toBeInTheDocument()

    await screen.findByText('pasted-receipt.md')
    expect(screen.getAllByTestId('documents-folder-row').map((r) => r.textContent)).toEqual([expect.stringContaining('reports')])
    expect(screen.getAllByTestId('document-row')).toHaveLength(1)
    expect(screen.getByRole('searchbox', { name: 'Search this store' })).toBeInTheDocument()
    expect(screen.getByText('Upload here')).toBeInTheDocument()
    expect(screen.getByText('2 files · 200 B')).toBeInTheDocument()
    expect(screen.getByText('About Quilltap Uploads')).toBeInTheDocument()
    expect(requested).toContain('GET /api/v1/mount-points/mp-uploads/files')
  })

  it('says so when Quilltap Uploads was never built', async () => {
    storeList = [STORES['mp-ledger']]
    renderWithQuery(<FilesView />)
    expect(
      await screen.findByText('Quilltap Uploads has not been built yet. A restart of Quilltap ought to raise it.'),
    ).toBeInTheDocument()
    expect(screen.queryByTestId('document-row')).toBeNull()
  })
})

describe('The Scriptorium store page (storeView)', () => {
  it('browses the store under its Files heading, with the page controls above', async () => {
    const onOpenStore = jest.fn()
    renderWithQuery(<DocumentStoreDetailView storeId="mp-ledger" onBack={jest.fn()} onOpenStore={onOpenStore} />)
    expect(await screen.findByRole('heading', { level: 1, name: 'Brass Ledger' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Re-chunk/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Files' })).toBeInTheDocument()

    await screen.findByText('inventory.md')
    expect(screen.getAllByTestId('documents-folder-row').map((r) => r.textContent)).toEqual([expect.stringContaining('Letters')])
    expect(screen.getByText('Upload here')).toBeInTheDocument()
    // A store by id is looked up by nothing else: no project read.
    expect(requested.some((r) => r.includes('/api/v1/projects/'))).toBe(false)
  })
})

describe("The project's Files card and its Browse All (projectFilesView)", () => {
  it('lists the project’s own store in the card, and opens the same view in the Project Files dialog', async () => {
    renderWithQuery(<FilesCard expanded onToggle={jest.fn()} projectId="proj-1" />)
    // The card's own list is the compact Library list: Files' rows and ⋮ menu.
    expect(await screen.findByText('orchard-plan.md')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actions for orchard-plan.md' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Browse All Files' }))
    const dialog = await screen.findByRole('dialog', { name: 'Project Files' })
    expect(await within(dialog).findByText('orchard-plan.md')).toBeInTheDocument()
    expect(within(dialog).getByText('Upload here')).toBeInTheDocument()
    expect(requested).toContain('GET /api/v1/projects/proj-1/mount-points')
    expect(requested).toContain('GET /api/v1/mount-points/mp-project/files')
  })

  it('says so when the project has no store of its own', async () => {
    projectStores = { mountPoints: [], officialMountPointId: null }
    renderWithQuery(<FilesCard expanded onToggle={jest.fn()} projectId="proj-1" />)
    expect(await screen.findByText('No document store of its own')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Browse All Files' }))
    const dialog = await screen.findByRole('dialog', { name: 'Project Files' })
    expect(await within(dialog).findByText('This project has no document store of its own.')).toBeInTheDocument()
  })
})

describe("Document Mode's picker (storeView, pick mode)", () => {
  it('browses the chosen store, picks a file into Document Mode and offers New document here', async () => {
    const onSelectDocument = jest.fn()
    const onClose = jest.fn()
    renderWithQuery(
      <DocumentPickerModal isOpen onClose={onClose} chatId="chat-1" onSelectDocument={onSelectDocument} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Brass Ledger/ }))

    expect(await screen.findByRole('dialog', { name: 'Select File' })).toBeInTheDocument()
    await screen.findByText('inventory.md')
    expect(screen.getByRole('button', { name: 'New document here' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'inventory.md' }))
    expect(onSelectDocument).toHaveBeenCalledWith({ filePath: 'inventory.md', scope: 'document_store', mountPoint: 'mp-ledger' })
    expect(onClose).toHaveBeenCalled()
  })

  it('makes a new document in the folder being browsed', async () => {
    const onSelectDocument = jest.fn()
    renderWithQuery(
      <DocumentPickerModal isOpen onClose={jest.fn()} chatId="chat-1" onSelectDocument={onSelectDocument} />,
    )
    fireEvent.click(await screen.findByRole('button', { name: /Brass Ledger/ }))
    await screen.findByText('inventory.md')
    fireEvent.click(screen.getByRole('button', { name: 'Letters' }))
    fireEvent.click(await screen.findByRole('button', { name: 'New document here' }))
    await waitFor(() =>
      expect(onSelectDocument).toHaveBeenCalledWith({ scope: 'document_store', mountPoint: 'mp-ledger', targetFolder: 'Letters' }),
    )
  })
})
