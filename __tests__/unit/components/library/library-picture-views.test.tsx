/**
 * The Library browser's picture views (refactor 4.17 spec 7 §5.10, Phase 9),
 * each rendered against a mocked API:
 *
 *  - My Photos' roll-up (`photosView()`): `GET /api/v1/photos` a page at a
 *    time, tiles by default, a search sent to the server, and each file's ⋮
 *    menu gated by its own store's capabilities;
 *  - one album (`photosView(album)`): that store rooted at `photos/`, its
 *    folders below it only, uploads landing under it;
 *  - a character's Photo Album (`characterAlbumView`): the vault found from
 *    the character's record, Set as avatar through the character's avatar
 *    action, and the missing-vault line;
 *  - Avatar Rolls (`avatarRollsView`): the rolls with their state, Keep in
 *    the photo album, and a delete through the roll's own door;
 *  - a delete refused for its uses (`FILE_HAS_ASSOCIATIONS`) lists them in a
 *    second confirmation and, on a yes, is sent again with `dissociate=true`;
 *  - a picker view (`pickerView`) shows pictures only, and opening one picks it;
 *  - a picture opened from My Photos shows its detail card (prompt, caption,
 *    tags, where it is linked, identity), built from the roll-up entry alone.
 */

import React from 'react'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { renderWithQuery } from '../../../helpers/renderWithQuery'
import { LibraryBrowser } from '@/components/library/LibraryBrowser'
import {
  avatarRollsView,
  characterAlbumView,
  photosView,
  pickerView,
  storeView,
} from '@/lib/library/views'
import { showConfirmation } from '@/lib/alert'

jest.mock('@/lib/toast', () => ({ showErrorToast: jest.fn(), showSuccessToast: jest.fn() }))
jest.mock('@/lib/alert', () => ({ showConfirmation: jest.fn(async () => true) }))
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }))
jest.mock('@/components/providers/workspace-provider', () => ({ useWorkspaceOptional: () => null }))
jest.mock('@/components/library/DocumentViewer', () => ({
  DocumentViewerModal: () => null,
  downloadDocument: jest.fn(),
  documentShareRequest: jest.fn(),
}))
jest.mock('@/components/images/ImageDetailModal', () => ({
  __esModule: true,
  default: ({ image }: { image: { filename: string } }) => <div role="dialog" aria-label="Picture viewer">{image.filename}</div>,
}))

const confirm = showConfirmation as jest.MockedFunction<typeof showConfirmation>

const T = '2026-11-02T00:00:00.000Z'
const CAPS = { canWrite: true, canDelete: true, canCreateFolder: true, canMoveIn: true, canMoveOut: true, canConvert: true }
const READ_ONLY = { canWrite: false, canDelete: false, canCreateFolder: false, canMoveIn: false, canMoveOut: false, canConvert: false }

function store(id: string, name: string, capabilities = CAPS, enabled = capabilities !== READ_ONLY) {
  return {
    id, name, basePath: '', mountType: 'database', storeType: 'documents', enabled, capabilities,
    includePatterns: [], excludePatterns: [], lastScannedAt: null, scanStatus: 'idle', lastScanError: null,
    conversionStatus: 'idle', conversionError: null, fileCount: 2, chunkCount: 0, totalSizeBytes: 200,
    embeddedChunkCount: 0, createdAt: T, updatedAt: T,
  }
}

function file(mountPointId: string, relativePath: string, mime: string | null = 'image/webp') {
  return {
    id: `link-${relativePath}`, fileId: `file-${relativePath}`, mountPointId, relativePath,
    fileName: relativePath.split('/').pop(), folderId: null, originalFileName: null, originalMimeType: mime,
    description: '', descriptionUpdatedAt: null, conversionStatus: 'converted', conversionError: null,
    plainTextLength: null, extractedTextSha256: null, extractionStatus: 'none', extractionError: null,
    chunkCount: 0, linkGroupId: null, linkCount: 1, lastModified: T, createdAt: T, updatedAt: T,
    sha256: 'x', fileSizeBytes: 100, fileType: mime ? 'blob' : 'markdown', source: 'database', meta: null,
  }
}

function photo(linkId: string, mountPointId: string, relativePath: string) {
  return {
    linkId, mountPointId, relativePath, fileName: relativePath.split('/').pop(), mimeType: 'image/webp',
    sha256: 'x', fileSizeBytes: 100, keptAt: T, caption: null, tags: [], generationPromptExcerpt: '',
    linkSummary: { count: 1, linkers: [] },
  }
}

function roll(linkId: string, relativePath: string, state: { albumLinkId?: string | null; isPortrait?: boolean; usedInChatCount?: number } = {}) {
  return {
    linkId, rollLinkId: linkId, albumLinkId: state.albumLinkId ?? null, mountPointId: 'mp-vault', relativePath,
    fileName: relativePath.split('/').pop(), url: `/x/${relativePath}`, mimeType: 'image/webp', fileSizeBytes: 100,
    width: 512, height: 768, createdAt: T, generationPrompt: 'a portrait', generationModel: 'm', sha256: 'x',
    isPortrait: state.isPortrait ?? false, usedInChatCount: state.usedInChatCount ?? 0,
  }
}

type Handler = (url: URL, init: RequestInit | undefined) => { status?: number; body: unknown } | undefined
let routes: Record<string, unknown>
let handler: Handler | null
const requests: string[] = []

beforeEach(() => {
  window.localStorage.clear()
  jest.clearAllMocks()
  confirm.mockImplementation(async () => true)
  requests.length = 0
  handler = null
  routes = {
    '/api/v1/mount-points': { mountPoints: [store('mp-a', 'Gearbox'), store('mp-ro', 'Archive (disabled)', READ_ONLY), store('mp-vault', 'Mirabel Character Vault')] },
    '/api/v1/mount-points/mp-a': { mountPoint: store('mp-a', 'Gearbox') },
    '/api/v1/mount-points/mp-a/files': {
      files: [file('mp-a', 'photos/tea.webp'), file('mp-a', 'photos/Garden/rose.webp'), file('mp-a', 'Wardrobe/coat.md', null)],
      folders: ['photos', 'photos/Garden', 'Wardrobe'],
    },
    '/api/v1/mount-points/mp-vault': { mountPoint: store('mp-vault', 'Mirabel Character Vault') },
    '/api/v1/mount-points/mp-vault/files': {
      files: [file('mp-vault', 'photos/kept.webp'), file('mp-vault', 'photos/notes.md', null), file('mp-vault', 'Wardrobe/hat.md', null)],
      folders: ['photos', 'Wardrobe'],
    },
    '/api/v1/characters/c1': { character: { id: 'c1', name: 'Mirabel', characterDocumentMountPointId: 'mp-vault' } },
    '/api/v1/characters/c-novault': { character: { id: 'c-novault', name: 'Wisp', characterDocumentMountPointId: null } },
    '/api/v1/characters/c1/avatar-rolls': {
      entries: [
        roll('link-roll-1', 'images/history/one.webp', { albumLinkId: 'link-album', isPortrait: true }),
        roll('link-roll-2', 'images/history/two.webp', { usedInChatCount: 2 }),
      ],
      total: 2,
      hasMore: false,
    },
  }
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost')
    requests.push(`${init?.method ?? 'GET'} ${url.pathname}${url.search}`)
    const custom = handler?.(url, init)
    if (custom) {
      const status = custom.status ?? 200
      return { ok: status < 300, status, statusText: 'x', json: async () => custom.body } as Response
    }
    if (url.pathname === '/api/v1/photos') {
      return {
        ok: true, status: 200, statusText: 'OK',
        json: async () => ({
          entries: [
            {
              ...photo('link-p1', 'mp-a', 'photos/tea.webp'),
              caption: 'Tea on the terrace',
              tags: ['afternoon'],
              generationPromptExcerpt: 'a silver teapot on a stone terrace',
              linkSummary: {
                count: 2,
                linkers: [
                  { linkId: 'link-p1', mountPointId: 'mp-a', mountPointName: 'Gearbox', mountStoreType: 'documents', relativePath: 'photos/tea.webp', linkedBy: null },
                  { linkId: 'link-v', mountPointId: 'mp-vault', mountPointName: 'Mirabel Character Vault', mountStoreType: 'character', relativePath: 'photos/tea.webp', linkedBy: 'Mirabel' },
                ],
              },
            },
            photo('link-p2', 'mp-ro', 'photos/old.webp'),
          ],
          total: 2,
          hasMore: false,
        }),
      } as Response
    }
    const payload = routes[url.pathname]
    if (payload === undefined) {
      return { ok: false, status: 500, statusText: 'Error', json: async () => ({ error: 'Broken' }) } as Response
    }
    return { ok: true, status: 200, statusText: 'OK', json: async () => payload } as Response
  }) as unknown as typeof fetch
})

function menuItems(label: string): string[] {
  fireEvent.click(screen.getByRole('button', { name: label }))
  const items = within(screen.getByRole('menu', { name: label })).getAllByRole('menuitem').map((m) => m.textContent ?? '')
  fireEvent.keyDown(screen.getByRole('menu', { name: label }), { key: 'Escape' })
  return items
}

describe('My Photos (photosView)', () => {
  it('lists the roll-up as tiles, each menu gated by its own store', async () => {
    renderWithQuery(<LibraryBrowser view={photosView()} />)
    expect(await screen.findByText('tea.webp', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getAllByTestId('document-tile')).toHaveLength(2)
    expect(requests.some((r) => r.startsWith('GET /api/v1/photos?') && r.includes('offset=0'))).toBe(true)

    await waitFor(() => expect(menuItems('Actions for tea.webp')).toEqual(expect.arrayContaining(['Move to…', 'Delete'])), {
      timeout: 4000,
    })
    // The other picture's store is disabled: no move, no delete.
    const readOnly = menuItems('Actions for old.webp')
    expect(readOnly).not.toContain('Move to…')
    expect(readOnly).not.toContain('Delete')
    expect(readOnly).toContain('Download')
    // A roll-up has no folder to upload into.
    expect(screen.queryByText('Upload here')).toBeNull()
  })

  it('sends a search to the server', async () => {
    renderWithQuery(<LibraryBrowser view={photosView()} />)
    await screen.findByText('tea.webp', {}, { timeout: 4000 })
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'teapot' } })
    await waitFor(() => expect(requests.some((r) => r.startsWith('GET /api/v1/photos?') && r.includes('q=teapot'))).toBe(true), {
      timeout: 4000,
    })
  })

  it('with one album chosen, browses that store rooted at photos/', async () => {
    renderWithQuery(<LibraryBrowser view={photosView('mp-a')} />)
    expect(await screen.findByText('tea.webp', {}, { timeout: 4000 })).toBeInTheDocument()
    // Its folders are the album's; nothing above photos/ is shown.
    expect(screen.queryByText('coat.md')).toBeNull()
    expect(screen.queryByText('Wardrobe')).toBeNull()
    expect(screen.getByText('Garden')).toBeInTheDocument()

    const input = screen.getByLabelText('Upload files into this folder')
    fireEvent.change(input, { target: { files: [new File(['x'], 'new.webp', { type: 'image/webp' })] } })
    await waitFor(() => expect(requests).toContain('PUT /api/v1/mount-points/mp-a/files/photos/new.webp'), { timeout: 4000 })
  })
})

describe("My Photos' detail card", () => {
  it('shows the prompt, caption, tags, the places it is linked and its identity, and deletes through the Library', async () => {
    renderWithQuery(<LibraryBrowser view={photosView()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open tea.webp' }, { timeout: 4000 }))

    const card = await screen.findByRole('dialog', {}, { timeout: 4000 })
    expect(within(card).getByRole('heading', { name: 'Tea on the terrace' })).toBeInTheDocument()
    expect(within(card).getByText('a silver teapot on a stone terrace')).toBeInTheDocument()
    expect(within(card).getByText('afternoon')).toBeInTheDocument()
    expect(within(card).getByText('Linked in 2 places')).toBeInTheDocument()
    expect(within(card).getByText('Mirabel')).toBeInTheDocument()
    expect(within(card).getByText('Vault')).toBeInTheDocument()
    expect(within(card).getByText('linkId: link-p1')).toBeInTheDocument()
    expect(within(card).getByRole('button', { name: 'Next photo' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: 'Picture viewer' })).toBeNull()
    // The card reads nothing of its own: no image or file row lookup.
    expect(requests.some((r) => r.includes('/api/v1/images/') || r.includes('/api/v1/files/'))).toBe(false)

    handler = (_url, init) => (init?.method === 'DELETE' ? { body: { deleted: true } } : undefined)
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Delete' })).toBeInTheDocument(), { timeout: 4000 })
    fireEvent.click(within(card).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(requests).toContain('DELETE /api/v1/mount-points/mp-a/files/photos/tea.webp'), { timeout: 4000 })
    expect(confirm.mock.calls[0][0]).toMatchObject({ confirmLabel: 'Delete file', tone: 'danger' })
  })

  it("closes from the header's icon button", async () => {
    renderWithQuery(<LibraryBrowser view={photosView()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Open tea.webp' }, { timeout: 4000 }))
    const card = await screen.findByRole('dialog', {}, { timeout: 4000 })

    // The header's Close is an icon (not a "×" glyph); the footer has a second, worded Close.
    const header = card.querySelector('header')!
    const close = within(header).getByRole('button', { name: 'Close' })
    expect(close.textContent).not.toContain('×')
    expect(close.querySelector('svg, [data-icon], span')).not.toBeNull()

    fireEvent.click(close)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 4000 })
  })

  it('offers no delete for a picture in a disabled store', async () => {
    renderWithQuery(<LibraryBrowser view={photosView()} />)
    await screen.findByText('old.webp', {}, { timeout: 4000 })
    // Wait for the catalogue, so the gate is the store's and not the fallback.
    await waitFor(() => expect(menuItems('Actions for old.webp')).not.toContain('Move to…'), { timeout: 4000 })
    fireEvent.click(screen.getByRole('button', { name: 'Open old.webp' }))
    const card = await screen.findByRole('dialog', {}, { timeout: 4000 })
    expect(within(card).getByText('Linked in 1 place')).toBeInTheDocument()
    expect(within(card).queryByRole('button', { name: 'Delete' })).toBeNull()
  })
})

describe("A character's Photo Album (characterAlbumView)", () => {
  it('finds the vault from the character and sets a picture as the avatar', async () => {
    const onAvatarChange = jest.fn()
    handler = (url, init) =>
      init?.method === 'POST' && url.pathname === '/api/v1/characters/c1' ? { body: { character: {} } } : undefined
    renderWithQuery(<LibraryBrowser view={characterAlbumView('c1')} onAvatarChange={onAvatarChange} />)
    expect(await screen.findByText('kept.webp', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.queryByText('hat.md')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Actions for kept.webp' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for kept.webp' })).getByRole('menuitem', { name: 'Set as avatar' }))

    await waitFor(() => expect(onAvatarChange).toHaveBeenCalled(), { timeout: 4000 })
    const post = (global.fetch as jest.Mock).mock.calls.find(([u, i]) => String(u).includes('/api/v1/characters/c1?action=avatar') && i?.method === 'POST')
    expect(JSON.parse(post![1].body)).toEqual({ imageId: 'link-photos/kept.webp' })
  })

  it('says so when the character has no vault', async () => {
    renderWithQuery(<LibraryBrowser view={characterAlbumView('c-novault')} />)
    expect(await screen.findByText(/This character has no vault yet/, {}, { timeout: 4000 })).toBeInTheDocument()
  })
})

describe('Avatar Rolls (avatarRollsView)', () => {
  it('lists the rolls with their state and offers keeping only what the album lacks', async () => {
    renderWithQuery(<LibraryBrowser view={avatarRollsView('c1')} />)
    expect(await screen.findByText('Portrait · In the album', {}, { timeout: 4000 })).toBeInTheDocument()
    expect(screen.getByText('Shown in 2 chats')).toBeInTheDocument()

    await waitFor(() => expect(menuItems('Actions for one.webp')).not.toContain('Keep in the photo album'), { timeout: 4000 })
    expect(menuItems('Actions for two.webp')).toEqual(expect.arrayContaining(['Set as avatar', 'Keep in the photo album', 'Delete']))
  })

  it('deletes through the roll door, listing the uses and sending dissociate=true on a yes', async () => {
    let calls = 0
    handler = (url, init) => {
      if (init?.method !== 'DELETE') return undefined
      calls++
      if (!url.search.includes('dissociate=true')) {
        return {
          status: 400,
          body: {
            error: 'File is linked to other items',
            details: {
              code: 'FILE_HAS_ASSOCIATIONS',
              associations: { characters: [{ id: 'c1', name: 'Mirabel', usage: 'override' }], messages: [] },
            },
          },
        }
      }
      return { body: { deleted: true } }
    }
    renderWithQuery(<LibraryBrowser view={avatarRollsView('c1')} />)
    await screen.findByText('two.webp', {}, { timeout: 4000 })
    await waitFor(() => expect(menuItems('Actions for two.webp')).toContain('Delete'), { timeout: 4000 })

    fireEvent.click(screen.getByRole('button', { name: 'Actions for two.webp' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for two.webp' })).getByRole('menuitem', { name: 'Delete' }))

    await waitFor(() => expect(calls).toBe(2), { timeout: 4000 })
    expect(requests).toContain('DELETE /api/v1/characters/c1/avatar-rolls/link-roll-2')
    expect(requests).toContain('DELETE /api/v1/characters/c1/avatar-rolls/link-roll-2?dissociate=true')
    // The first question says what the roll is shown in; the second lists its uses.
    expect(confirm.mock.calls[0][0]).toMatchObject({ body: expect.stringContaining('shown in 2 conversations') })
    expect(confirm.mock.calls[1][0]).toMatchObject({
      body: expect.stringContaining('Mirabel’s avatar in a chat'),
      confirmLabel: 'Delete file',
      tone: 'danger',
    })
  })
})

describe('A store view’s delete (the store browser’s, through deleteStoredFile)', () => {
  it('keeps the file when the second question, about its uses, is answered no', async () => {
    handler = (_url, init) =>
      init?.method === 'DELETE'
        ? {
            status: 400,
            body: {
              error: 'File is linked to other items',
              details: {
                code: 'FILE_HAS_ASSOCIATIONS',
                associations: { characters: [], messages: [{ chatId: 'ch', chatName: 'The Long Night', messageId: 'm1' }] },
              },
            },
          }
        : undefined
    confirm.mockImplementationOnce(async () => true).mockImplementationOnce(async () => false)
    renderWithQuery(<LibraryBrowser view={storeView('mp-a')} />)
    await screen.findByText('photos', {}, { timeout: 4000 })
    fireEvent.click(screen.getByText('photos'))
    await screen.findByText('tea.webp', {}, { timeout: 4000 })

    fireEvent.click(screen.getByRole('button', { name: 'Actions for tea.webp' }))
    fireEvent.click(within(screen.getByRole('menu', { name: 'Actions for tea.webp' })).getByRole('menuitem', { name: 'Delete' }))

    await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2), { timeout: 4000 })
    expect(confirm.mock.calls[1][0]).toMatchObject({ body: expect.stringContaining('attached to a message in “The Long Night”') })
    expect(requests.filter((r) => r.startsWith('DELETE'))).toEqual(['DELETE /api/v1/mount-points/mp-a/files/photos/tea.webp'])
  })
})

describe('A picker view (pickerView, pick mode)', () => {
  it('shows pictures only, and opening one picks it', async () => {
    const onPick = jest.fn()
    renderWithQuery(<LibraryBrowser view={pickerView(characterAlbumView('c1'))} onPickFile={onPick} />)
    const tile = await screen.findByRole('button', { name: 'Open kept.webp' }, { timeout: 4000 })
    expect(screen.queryByText('notes.md')).toBeNull()

    fireEvent.click(tile)
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'link-photos/kept.webp', mountPointId: 'mp-vault' }))
  })
})
