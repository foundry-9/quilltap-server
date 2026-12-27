/**
 * Wardrobe picture import (wardrobe-item-images.md §7): each exported picture
 * record's meta lands on the link the imported vault carried (no `files` row
 * since refactor 4.17 Phase 8 part 2), and the item is pointed at the link
 * that holds its own copy (refactor 4.17 Phase 5: a stored reference is a
 * link id). The exported `files.id` maps to that link in `idMaps.storedFiles`.
 */

jest.mock('@/lib/logger', () => {
  const base: Record<string, unknown> = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }
  base.child = jest.fn(() => base)
  return { logger: base }
})

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}))

import { importWardrobeItemImages, mapWardrobePictureLinks } from '@/lib/import/quilltap-import/import-wardrobe-images'
import { getRepositories } from '@/lib/repositories/factory'
import type { ExportedCharacter } from '@/lib/export/types'
import type { IdMappingState } from '@/lib/import/quilltap-import/types'

const mockGetRepositories = getRepositories as jest.Mock

const SRC_CHAR = 'src-char'
const NEW_CHAR = 'new-char'
const SRC_VAULT = 'src-vault'
const NEW_VAULT = 'new-vault'
const ITEM_ID = 'item-1'
const LEAF = '20260101-120000-generated.webp'

function makeCharacter(imageFileId = 'file-1'): ExportedCharacter {
  return {
    id: SRC_CHAR,
    wardrobeItems: [
      {
        id: ITEM_ID,
        characterId: SRC_CHAR,
        title: 'Opera coat',
        types: ['top'],
        imageFileId,
        _imageFiles: [
          {
            id: 'file-1',
            originalFilename: LEAF,
            mimeType: 'image/webp',
            size: 1234,
            width: 768,
            height: 1024,
            source: 'GENERATED',
            generationPrompt: 'emerald velvet opera coat',
            generationModel: 'gpt-image-1',
            createdAt: '2026-01-01T12:00:00.000Z',
          },
        ],
      },
    ],
  } as unknown as ExportedCharacter
}

function makeIdMaps(): IdMappingState {
  return {
    characters: new Map([[SRC_CHAR, NEW_CHAR]]),
    characterVaultMounts: new Map([[NEW_CHAR, SRC_VAULT]]),
    mountPoints: new Map([[SRC_VAULT, NEW_VAULT]]),
    storedFiles: new Map(),
  } as unknown as IdMappingState
}

let repos: any

beforeEach(() => {
  jest.clearAllMocks()
  repos = {
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async () => ({ id: 'vault-link-1', fileId: 'mount-file-1', sha256: 'sha-1', fileSizeBytes: 999 })),
    },
    docMountBlobs: {
      findByFileId: jest.fn(async () => ({ id: 'blob-1', storedMimeType: 'image/webp' })),
      updateDescription: jest.fn(async () => ({ id: 'blob-1' })),
    },
    files: {
      findById: jest.fn(async () => null),
      create: jest.fn(async (data: Record<string, unknown>, opts: { id: string }) => ({ ...data, id: opts.id })),
    },
    wardrobe: { update: jest.fn(async () => null) },
    // The vault link's meta (refactor 4.17 Phase 7).
    docMountLinkMeta: { upsertLinkMeta: jest.fn(async () => undefined) },
  }
  mockGetRepositories.mockReturnValue(repos)
})

describe('importWardrobeItemImages', () => {
  it('gives the imported vault link the picture\'s meta, writes no row, and points the item at the link', async () => {
    const warnings: string[] = []
    const idMaps = makeIdMaps()
    const created = await importWardrobeItemImages([makeCharacter()], idMaps, warnings)

    expect(created).toBe(1)
    expect(warnings).toEqual([])
    expect(repos.docMountFileLinks.findByMountPointAndPath).toHaveBeenCalledWith(
      NEW_VAULT,
      `Wardrobe/images/${ITEM_ID}/${LEAF}`,
    )
    expect(repos.files.create).not.toHaveBeenCalled()
    expect(repos.files.findById).not.toHaveBeenCalled()
    // A pre-4.17 bundle's item names its picture by `files.id`: the item now
    // names the link that holds the copy, and the bundle's id maps to it.
    expect(repos.wardrobe.update).toHaveBeenCalledWith(ITEM_ID, { imageFileId: 'vault-link-1' }, NEW_CHAR)
    expect(idMaps.storedFiles.get('file-1')).toBe('vault-link-1')
    // The vault link gets the picture's meta and the item as its subject
    // (refactor 4.17 Phase 7).
    expect(repos.docMountLinkMeta.upsertLinkMeta).toHaveBeenCalledWith('vault-link-1', {
      meta: expect.objectContaining({
        category: 'IMAGE',
        source: 'GENERATED',
        generationPrompt: 'emerald velvet opera coat',
        tags: [ITEM_ID],
      }),
      subjects: [ITEM_ID],
    })
  })

  it("writes the picture's caption onto its vault link when the link has none, and keeps one it has", async () => {
    const character = makeCharacter()
    ;(character.wardrobeItems![0] as unknown as { _imageFiles: Array<Record<string, unknown>> })._imageFiles[0].description =
      'An emerald opera coat on a dress form'
    await importWardrobeItemImages([character], makeIdMaps(), [])
    expect(repos.docMountBlobs.updateDescription).toHaveBeenCalledWith('blob-1', 'An emerald opera coat on a dress form', 'vault-link-1')

    repos.docMountBlobs.updateDescription.mockClear()
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({
      id: 'vault-link-1', fileId: 'mount-file-1', sha256: 'sha-1', fileSizeBytes: 999, description: 'Captioned in the vault',
    })
    await importWardrobeItemImages([character], makeIdMaps(), [])
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled()
  })

  it('carries a drawing the vault keeps as a document, caption and all, though it has no blob', async () => {
    const character = makeCharacter()
    Object.assign((character.wardrobeItems![0] as unknown as { _imageFiles: object[] })._imageFiles[0], {
      originalFilename: 'coat.svg', mimeType: 'image/svg+xml', description: 'A pattern for the coat',
    })
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue({
      id: 'vault-link-1', fileId: 'mount-file-1', relativePath: `Wardrobe/images/${ITEM_ID}/coat.svg`, fileType: 'txt', source: 'database',
    })
    repos.docMountFileLinks.update = jest.fn(async () => ({ id: 'vault-link-1' }))
    repos.docMountBlobs.findByFileId.mockResolvedValue(null)
    const warnings: string[] = []

    expect(await importWardrobeItemImages([character], makeIdMaps(), warnings)).toBe(1)

    expect(warnings).toEqual([])
    expect(repos.docMountFileLinks.update).toHaveBeenCalledWith(
      'vault-link-1', expect.objectContaining({ description: 'A pattern for the coat' }),
    )
    expect(repos.docMountBlobs.updateDescription).not.toHaveBeenCalled()
    expect(repos.wardrobe.update).toHaveBeenCalledWith(ITEM_ID, { imageFileId: 'vault-link-1' }, NEW_CHAR)
  })

  it('a 4.17 bundle that names the picture by its vault link follows the store phase\'s map', async () => {
    const idMaps = makeIdMaps()
    // The store phase kept the vault link's id: nothing to repoint.
    idMaps.storedFiles.set('vault-link-1', 'vault-link-1')
    await importWardrobeItemImages([makeCharacter('vault-link-1')], idMaps, [])
    expect(repos.wardrobe.update).not.toHaveBeenCalled()

    // The store phase gave the link a fresh id: the item follows it.
    jest.clearAllMocks()
    const reminted = makeIdMaps()
    reminted.storedFiles.set('vault-link-0', 'vault-link-1')
    await importWardrobeItemImages([makeCharacter('vault-link-0')], reminted, [])
    expect(repos.wardrobe.update).toHaveBeenCalledWith(ITEM_ID, { imageFileId: 'vault-link-1' }, NEW_CHAR)
  })

  it('a 4.18 bundle (no _imageFiles) points the item at the link the store phase wrote, and writes no row', async () => {
    const character = makeCharacter('vault-link-0')
    delete (character.wardrobeItems![0] as { _imageFiles?: unknown })._imageFiles
    const idMaps = makeIdMaps()
    idMaps.storedFiles.set('vault-link-0', 'vault-link-1')

    const created = await importWardrobeItemImages([character], idMaps, [])

    expect(created).toBe(0)
    expect(repos.files.create).not.toHaveBeenCalled()
    // The link's meta came with the store's doc_mount_link_meta record.
    expect(repos.docMountLinkMeta.upsertLinkMeta).not.toHaveBeenCalled()
    expect(repos.wardrobe.update).toHaveBeenCalledWith(ITEM_ID, { imageFileId: 'vault-link-1' }, NEW_CHAR)
  })

  it('clears the pointer and warns when the bytes did not travel', async () => {
    repos.docMountFileLinks.findByMountPointAndPath.mockResolvedValue(null)
    const warnings: string[] = []
    const created = await importWardrobeItemImages([makeCharacter()], makeIdMaps(), warnings)

    expect(created).toBe(0)
    expect(repos.files.create).not.toHaveBeenCalled()
    expect(warnings).toHaveLength(1)
    expect(repos.wardrobe.update).toHaveBeenCalledWith(ITEM_ID, { imageFileId: null }, NEW_CHAR)
  })

  it('does nothing for a character with no imported vault', async () => {
    const idMaps = makeIdMaps()
    idMaps.characterVaultMounts.clear()
    const created = await importWardrobeItemImages([makeCharacter()], idMaps, [])
    expect(created).toBe(0)
    expect(repos.files.create).not.toHaveBeenCalled()
    expect(repos.wardrobe.update).not.toHaveBeenCalled()
  })

  it('skips characters the importer did not create', async () => {
    const idMaps = makeIdMaps()
    idMaps.characters.clear()
    expect(await importWardrobeItemImages([makeCharacter()], idMaps, [])).toBe(0)
    expect(repos.docMountFileLinks.findByMountPointAndPath).not.toHaveBeenCalled()
  })

  it('keeps the picture on the item when only its caption cannot be saved', async () => {
    const character = makeCharacter()
    Object.assign((character.wardrobeItems![0] as unknown as { _imageFiles: object[] })._imageFiles[0], { description: 'An opera coat' })
    repos.docMountBlobs.updateDescription.mockResolvedValue(null)
    const warnings: string[] = []
    const idMaps = makeIdMaps()

    expect(await importWardrobeItemImages([character], idMaps, warnings)).toBe(1)

    expect(idMaps.storedFiles.get('file-1')).toBe('vault-link-1')
    expect(repos.wardrobe.update).toHaveBeenCalledWith(ITEM_ID, { imageFileId: 'vault-link-1' }, NEW_CHAR)
    expect(warnings).toEqual([expect.stringContaining(`The caption of "${LEAF}" could not be saved`)])
  })

  it('turns a meta write failure into a warning, never a throw', async () => {
    repos.docMountLinkMeta.upsertLinkMeta.mockRejectedValue(new Error('constraint'))
    const warnings: string[] = []
    await expect(importWardrobeItemImages([makeCharacter()], makeIdMaps(), warnings)).resolves.toBe(0)
    expect(warnings.some((w) => w.includes('constraint'))).toBe(true)
  })
})

describe('mapWardrobePictureLinks (refactor 4.17 Phase 5)', () => {
  it("maps each picture's exported files.id to its imported vault link, writing nothing", async () => {
    const idMaps = makeIdMaps()

    expect(await mapWardrobePictureLinks([makeCharacter()], idMaps)).toBe(1)

    expect(idMaps.storedFiles.get('file-1')).toBe('vault-link-1')
    expect(repos.docMountFileLinks.findByMountPointAndPath).toHaveBeenCalledWith(NEW_VAULT, `Wardrobe/images/${ITEM_ID}/${LEAF}`)
    expect(repos.files.create).not.toHaveBeenCalled()
  })

  it('leaves an id already mapped, and a character with no imported vault', async () => {
    const idMaps = makeIdMaps()
    idMaps.storedFiles.set('file-1', 'mapped-earlier')
    expect(await mapWardrobePictureLinks([makeCharacter()], idMaps)).toBe(0)
    expect(idMaps.storedFiles.get('file-1')).toBe('mapped-earlier')

    const noVault = makeIdMaps()
    noVault.characterVaultMounts.clear()
    expect(await mapWardrobePictureLinks([makeCharacter()], noVault)).toBe(0)
    expect(noVault.storedFiles.size).toBe(0)
  })
})
