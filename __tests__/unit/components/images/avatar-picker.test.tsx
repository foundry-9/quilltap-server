/**
 * The avatar picker (refactor 4.17 spec 7 §5.10, §8 point 17): the Library in
 * pick mode over a character's Photo Album and Avatar Rolls, with an
 * "All photos" choice; with no character, All photos alone. Picking an album
 * picture hands its link id on; picking a roll promotes it through the roll's
 * own `set-avatar` action and hands on the album copy's link id.
 */

import React from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { AvatarPicker, avatarPickerChoices } from '@/components/images/AvatarPicker'

jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn(async () => true) }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('@/components/providers/workspace-provider', () => ({ useWorkspaceOptional: () => null }))
jest.mock('@/components/library/DocumentViewer', () => ({
  DocumentViewerModal: () => null,
  downloadDocument: jest.fn(),
  documentShareRequest: jest.fn(),
}))
jest.mock('@/components/images/image-upload-dialog', () => ({ ImageUploadDialog: () => null }))

const T = '2026-11-02T00:00:00.000Z'
const VAULT = {
  id: 'mp-vault', name: 'Mirabel Character Vault', basePath: '', mountType: 'database', storeType: 'character', enabled: true,
  includePatterns: [], excludePatterns: [], lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
  conversionStatus: 'idle', conversionError: null, fileCount: 1, chunkCount: 0, totalSizeBytes: 100,
  embeddedChunkCount: 0, createdAt: T, updatedAt: T,
}

function file(relativePath: string) {
  return {
    id: `link-${relativePath}`, fileId: `file-${relativePath}`, mountPointId: 'mp-vault', relativePath,
    fileName: relativePath.split('/').pop(), folderId: null, originalFileName: null, originalMimeType: 'image/webp',
    description: '', descriptionUpdatedAt: null, conversionStatus: 'converted', conversionError: null,
    plainTextLength: null, extractedTextSha256: null, extractionStatus: 'none', extractionError: null,
    chunkCount: 0, linkGroupId: null, linkCount: 1, lastModified: T, createdAt: T, updatedAt: T,
    sha256: 'x', fileSizeBytes: 100, fileType: 'blob', source: 'database', meta: null,
  }
}

const requests: string[] = []

beforeEach(() => {
  window.localStorage.clear()
  requests.length = 0
  const routes: Record<string, unknown> = {
    '/api/v1/mount-points': { mountPoints: [VAULT] },
    '/api/v1/mount-points/mp-vault': { mountPoint: VAULT },
    '/api/v1/mount-points/mp-vault/files': { files: [file('photos/kept.webp')], folders: ['photos'] },
    '/api/v1/characters/c1': { character: { id: 'c1', name: 'Mirabel', characterDocumentMountPointId: 'mp-vault' } },
    '/api/v1/characters/c1/avatar-rolls': {
      entries: [
        {
          linkId: 'link-roll', rollLinkId: 'link-roll', albumLinkId: null, mountPointId: 'mp-vault',
          relativePath: 'images/history/roll.webp', fileName: 'roll.webp', url: '/x', mimeType: 'image/webp',
          fileSizeBytes: 100, width: 512, height: 768, createdAt: T, generationPrompt: 'p', generationModel: 'm',
          sha256: 'x', isPortrait: false, usedInChatCount: 0,
        },
      ],
      total: 1,
      hasMore: false,
    },
    '/api/v1/photos': { entries: [], total: 0, hasMore: false },
  }
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)
    if (init?.method === 'POST' && url.searchParams.get('action') === 'set-avatar') {
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ linkId: 'link-album-copy' }) } as Response
    }
    const payload = routes[url.pathname]
    if (payload === undefined) return { ok: false, status: 500, statusText: 'x', json: async () => ({ error: 'x' }) } as Response
    return { ok: true, status: 200, statusText: 'OK', json: async () => payload } as Response
  }) as unknown as typeof fetch
})

describe('avatarPickerChoices', () => {
  it("offers a character's album, its rolls and All photos", () => {
    expect(avatarPickerChoices('c1').map((c) => c.label)).toEqual(['Photo Album', 'Avatar Rolls', 'All photos'])
    expect(avatarPickerChoices('c1').every((c) => c.view.imagesOnly)).toBe(true)
  })

  it('offers All photos alone without a character', () => {
    expect(avatarPickerChoices(null).map((c) => c.key)).toEqual(['all'])
  })
})

describe('AvatarPicker', () => {
  it('opens on the album; picking a picture hands on its link id', async () => {
    const onSelect = jest.fn()
    renderWithQuery(<AvatarPicker isOpen onClose={jest.fn()} onSelect={onSelect} characterId="c1" />)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('radio', { name: 'Photo Album' })).toBeChecked()

    fireEvent.click(await within(dialog).findByRole('button', { name: 'Open kept.webp' }, { timeout: 4000 }))
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('link-photos/kept.webp'))
  })

  it('promotes a roll through its own action and hands on the album copy', async () => {
    const onSelect = jest.fn()
    renderWithQuery(<AvatarPicker isOpen onClose={jest.fn()} onSelect={onSelect} characterId="c1" initialChoice="rolls" />)
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Open roll.webp' }, { timeout: 4000 }))

    await waitFor(() => expect(onSelect).toHaveBeenCalledWith('link-album-copy'), { timeout: 4000 })
    expect(requests).toContain('POST /api/v1/characters/c1/avatar-rolls/link-roll?action=set-avatar')
  })

  it('offers Clear Avatar only when there is one, and clearing sends an empty id', async () => {
    const onSelect = jest.fn()
    const { unmount } = renderWithQuery(<AvatarPicker isOpen onClose={jest.fn()} onSelect={onSelect} />)
    expect(screen.queryByRole('button', { name: 'Clear Avatar' })).toBeNull()
    expect(screen.queryByRole('radiogroup', { name: 'Show pictures from' })).toBeNull()
    unmount()

    renderWithQuery(<AvatarPicker isOpen onClose={jest.fn()} onSelect={onSelect} canClear />)
    fireEvent.click(await screen.findByRole('button', { name: 'Clear Avatar' }))
    expect(onSelect).toHaveBeenCalledWith('')
  })
})
