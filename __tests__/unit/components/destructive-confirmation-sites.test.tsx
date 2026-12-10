/**
 * The sites S13.P2 moved onto the one destructive confirmation (dialogs spec
 * §5.2): the project and store delete dialogs became `showConfirmation`
 * calls, the memory regeneration card's inline "Yes, regenerate" became one,
 * the gallery tile's click-twice arm became one, and `DestructiveActions`
 * learned to leave focus with a typed-word field.
 */

import React from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { ProsperoView } from '@/app/prospero/ProsperoView'
import { ScriptoriumView } from '@/app/scriptorium/ScriptoriumView'
import { MemoryRegenerateCard } from '@/components/tools/memory-regenerate-card'
import { DestructiveActions } from '@/components/ui/DestructiveActions'
import { GalleryImage } from '@/components/images/embedded-gallery/GalleryImage'
import { showConfirmation } from '@/lib/alert'
import { apiFetch } from '@/lib/query/fetcher'
import { renderWithQuery } from '../../helpers/renderWithQuery'

jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn() }))
jest.mock('@/lib/toast', () => ({ showSuccessToast: jest.fn(), showErrorToast: jest.fn() }))
jest.mock('@/lib/query/fetcher', () => ({
  ...jest.requireActual('@/lib/query/fetcher'),
  apiFetch: jest.fn(),
}))
jest.mock('next/dynamic', () => ({ __esModule: true, default: () => () => null }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('@/components/workspace/workspace-tab-context', () => ({
  useWorkspaceTabId: () => 'tab-1',
  useOnTabActivated: () => undefined,
  useWorkspaceTabVisible: () => true,
}))
jest.mock('@/components/workspace/useInTabDrilldown', () => ({
  useInTabDrilldown: () => ({ inTab: false, selectedId: null, setSelectedId: () => undefined }),
}))
jest.mock('@/components/providers/theme-provider', () => ({ useSubsystemBackgroundStyle: () => ({}) }))
jest.mock('@/app/prospero/hooks/useProjects', () => ({ useProjects: jest.fn() }))
jest.mock('@/app/scriptorium/hooks/useDocumentStores', () => ({ useDocumentStores: jest.fn() }))
jest.mock('@/components/tools/hooks/useJobFanOutStatus', () => ({ useJobFanOutStatus: () => ({ data: undefined }) }))
jest.mock('@/components/layout/queue-status-badges', () => ({ notifyQueueChange: jest.fn() }))

const mockConfirm = jest.mocked(showConfirmation)

const project = {
  id: 'p1',
  name: 'The Blandings Ledger',
  description: null,
  chatCount: 2,
  fileCount: 1,
  characterCount: 1,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
}

function store(mountType: 'filesystem' | 'database') {
  return {
    id: 's1',
    name: 'Commonplace Papers',
    basePath: mountType === 'database' ? '' : '/tmp/papers',
    mountType,
    storeType: 'documents' as const,
    includePatterns: [],
    excludePatterns: [],
    enabled: true,
    lastScannedAt: null,
    scanStatus: 'idle' as const,
    lastScanError: null,
    conversionStatus: 'idle' as const,
    conversionError: null,
    fileCount: 3,
    chunkCount: 0,
    totalSizeBytes: 0,
    embeddedChunkCount: 0,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
  }
}

let deleteProject: jest.Mock
let deleteStore: jest.Mock

beforeEach(() => {
  jest.clearAllMocks()
  deleteProject = jest.fn(async () => true)
  deleteStore = jest.fn(async () => true)
  jest.mocked(jest.requireMock('@/app/prospero/hooks/useProjects').useProjects).mockReturnValue({
    projects: [project],
    loading: false,
    error: null,
    fetchProjects: jest.fn(),
    createProject: jest.fn(),
    deleteProject,
  })
})

function useStores(mountType: 'filesystem' | 'database') {
  jest.mocked(jest.requireMock('@/app/scriptorium/hooks/useDocumentStores').useDocumentStores).mockReturnValue({
    stores: [store(mountType)],
    loading: false,
    error: null,
    fetchStores: jest.fn(),
    createStore: jest.fn(),
    updateStore: jest.fn(),
    deleteStore,
    scanStore: jest.fn(),
    convertStore: jest.fn(),
    deconvertStore: jest.fn(),
  })
}

describe('deleting a project', () => {
  it('asks with a red "Delete project" and deletes nothing when declined', async () => {
    mockConfirm.mockResolvedValue(false)
    render(<ProsperoView />)
    const trigger = screen.getByRole('button', { name: 'Delete project' })
    expect(trigger).not.toHaveClass('qt-button-destructive')
    fireEvent.click(trigger)
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1))
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Delete project', tone: 'danger', body: expect.stringMatching(/not deleted/) }),
    )
    expect(deleteProject).not.toHaveBeenCalled()
  })

  it('deletes the project once confirmed', async () => {
    mockConfirm.mockResolvedValue(true)
    render(<ProsperoView />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    await waitFor(() => expect(deleteProject).toHaveBeenCalledWith('p1'))
  })
})

describe('deleting a document store', () => {
  it('says a database-backed store holds the only copy', async () => {
    useStores('database')
    mockConfirm.mockResolvedValue(true)
    render(<ScriptoriumView />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete document store' }))
    await waitFor(() => expect(deleteStore).toHaveBeenCalledWith('s1'))
    expect(mockConfirm).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmLabel: 'Delete document store',
        tone: 'danger',
        body: expect.stringMatching(/destroys the only copy/),
      }),
    )
  })

  it('tells a filesystem store that the files on disk stay, and keeps the store when declined', async () => {
    useStores('filesystem')
    mockConfirm.mockResolvedValue(false)
    render(<ScriptoriumView />)
    fireEvent.click(screen.getByRole('button', { name: 'Delete document store' }))
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1))
    expect(mockConfirm.mock.calls[0][0]).toMatchObject({ body: expect.stringMatching(/files on disk will not be affected/) })
    expect(deleteStore).not.toHaveBeenCalled()
  })
})

describe('regenerating every memory', () => {
  it('asks with "Rebuild memories" before it posts, and posts nothing when declined', async () => {
    mockConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    jest.mocked(apiFetch).mockResolvedValue({ message: 'queued' })
    renderWithQuery(<MemoryRegenerateCard />)
    const trigger = screen.getByRole('button', { name: 'Delete and regenerate all memories' })
    expect(trigger).not.toHaveClass('qt-button-destructive')

    fireEvent.click(trigger)
    await waitFor(() => expect(mockConfirm).toHaveBeenCalledTimes(1))
    expect(mockConfirm.mock.calls[0][0]).toMatchObject({ confirmLabel: 'Rebuild memories', tone: 'danger' })
    expect(apiFetch).not.toHaveBeenCalled()
    expect(screen.queryByRole('button', { name: 'Yes, regenerate' })).not.toBeInTheDocument()

    fireEvent.click(trigger)
    await waitFor(() => expect(apiFetch).toHaveBeenCalledTimes(1), { timeout: 4000 })
  })
})

describe('a gallery tile', () => {
  it('hands one click to its delete handler, with no armed second state', () => {
    const onDeleteImage = jest.fn()
    render(
      <GalleryImage
        image={{ id: 'i1', filepath: 'a.png', url: '/a.png', filename: 'a.png' } as never}
        index={0}
        isAvatar={false}
        isUpdating={false}
        isDeletingImage={false}
        isMissingImage={false}
        thumbnailSize={120}
        onImageClick={jest.fn()}
        onImageError={jest.fn()}
        onDownloadImage={jest.fn()}
        onDeleteImage={onDeleteImage}
        entityName="Bertie"
      />,
    )
    const bin = screen.getByRole('button', { name: 'Delete image' })
    expect(bin).not.toHaveClass('qt-bg-destructive')
    fireEvent.click(bin)
    expect(onDeleteImage).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Delete image' })).not.toHaveClass('qt-bg-destructive')
  })
})

describe('DestructiveActions on a typed-word step', () => {
  it('leaves focus with the field when focusCancel is off', () => {
    function TypedWord() {
      return (
        <div role="alertdialog" aria-label="Delete everything">
          <input aria-label="Type DELETE" autoFocus />
          <DestructiveActions
            confirmLabel="Delete everything"
            cancelLabel="Back"
            onConfirm={jest.fn()}
            onCancel={jest.fn()}
            confirmDisabled
            focusCancel={false}
          />
        </div>
      )
    }
    render(<TypedWord />)
    const dialog = screen.getByRole('alertdialog')
    expect(within(dialog).getByRole('textbox', { name: 'Type DELETE' })).toHaveFocus()
    expect(within(dialog).getByRole('button', { name: 'Back' })).not.toHaveAttribute('data-autofocus')
    expect(within(dialog).getByRole('button', { name: 'Delete everything' })).toBeDisabled()
  })

  it('focuses Cancel by default', () => {
    render(<DestructiveActions confirmLabel="Delete chat" onConfirm={jest.fn()} onCancel={jest.fn()} />)
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(screen.getByRole('button', { name: 'Delete chat' })).toHaveClass('qt-button-destructive')
  })
})
