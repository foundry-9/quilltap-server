/**
 * The picture table of the item families (refactor 5.1, S14.P11). A family that
 * is missing from it keeps the ids of the instance a backup came from, and its
 * pictures are lost in Import as New Data.
 */

import { UuidRemapper } from '@/lib/backup/uuid-remapper'
import { RESTORED_ITEM_PICTURES } from '@/lib/backup/item-picture-kinds'
import { planItemImagePointerFixes } from '@/lib/backup/restore/uuid-remap'
import type { BackupData } from '@/lib/backup/types'
import { serializeAtlasRecord } from '@/lib/atlas/vault-writes'
import { serializeDisguiseRecord } from '@/lib/disguises/vault-writes'
import { serializeInventoryRecord } from '@/lib/inventory/vault-writes'
import type { ItemFamilyKind } from '@/lib/mount-index/item-tiers'
import { itemFamilies } from '@/lib/startup/settle-legacy-file-references'

const ITEM = 'a1111111-1111-4111-8111-111111111111'
const PICTURE = 'b2222222-2222-4222-8222-222222222222'
const STAMP = '2026-03-04T05:06:07.000Z'

/** One item of each family, as its own writer files it. */
const FILES: Record<ItemFamilyKind, { path: string; content: (imageFileId: string | null) => string }> = {
  wardrobe: {
    path: 'Wardrobe/Coat.md',
    content: (imageFileId) => `---\nid: ${ITEM}\ntitle: Coat\ntypes: [top]\n${imageFileId ? `imageFileId: ${imageFileId}\n` : ''}---\nA coat.\n`,
  },
  inventory: {
    path: 'Inventory/Tools/Lantern.json',
    content: (imageFileId) => serializeInventoryRecord({ id: ITEM, name: 'Lantern', imageFileId, folder: 'Tools', createdAt: STAMP, updatedAt: STAMP } as never),
  },
  atlas: {
    path: 'Atlas/The Old Mill.md',
    content: (imageFileId) => serializeAtlasRecord({ id: ITEM, name: 'The Old Mill', imageFileId, folder: '', createdAt: STAMP, updatedAt: STAMP } as never),
  },
  disguises: {
    path: 'Disguises/Mr. Bramwell Stoat.md',
    content: (imageFileId) => serializeDisguiseRecord({ id: ITEM, name: 'Mr. Bramwell Stoat', imageFileId, folder: '', createdAt: STAMP, updatedAt: STAMP } as never),
  },
}

const backup = (relativePath: string, content: string, picture: Partial<BackupData>): BackupData => ({
  docMountDocuments: [{ fileId: 'item-file', content }],
  ...picture,
  docMountFileLinks: [
    { id: 'item-link', mountPointId: 'store-old', fileId: 'item-file', relativePath },
    ...(picture.docMountFileLinks ?? []),
  ],
} as unknown as BackupData)

const asLink = { docMountFileLinks: [{ id: PICTURE, mountPointId: 'store-old', fileId: 'picture-file', relativePath: 'x/images/p.webp' }] } as unknown as Partial<BackupData>
const asFilesRow = { files: [{ id: PICTURE }] } as unknown as Partial<BackupData>

it('holds the families whose pictures the import, the wake and the older backups rewrite', async () => {
  const rewritten = (await itemFamilies()).map(({ family }) => family)
  expect(RESTORED_ITEM_PICTURES.map(({ family }) => family).sort()).toEqual([...rewritten].sort())
})

describe.each(RESTORED_ITEM_PICTURES.map((kind) => [kind.family, kind] as const))('%s', (family, kind) => {
  const { path, content } = FILES[family]

  it.each([['a link', asLink], ['a files row, as before 4.17', asFilesRow]])('plans the picture named by %s', (_name, picture) => {
    const remapper = new UuidRemapper()
    expect(planItemImagePointerFixes(backup(path, content(PICTURE), picture), remapper, kind)).toEqual([{
      mountPointId: remapper.remap('store-old'),
      sourceMountPointId: 'store-old',
      itemId: ITEM,
      relativePath: path,
        previousImageFileId: PICTURE,
      imageFileId: remapper.remap(PICTURE),
    }])
  })

  it('plans nothing for an item with no picture, for a picture the backup lacks, or for another family\'s file', () => {
    const plan = (data: BackupData) => planItemImagePointerFixes(data, new UuidRemapper(), kind)
    expect(plan(backup(path, content(null), asLink))).toEqual([])
    expect(plan(backup(path, content(PICTURE), {}))).toEqual([])
    for (const other of Object.keys(FILES) as ItemFamilyKind[]) {
      if (other !== family) expect(plan(backup(FILES[other].path, FILES[other].content(PICTURE), asLink))).toEqual([])
    }
  })
})
