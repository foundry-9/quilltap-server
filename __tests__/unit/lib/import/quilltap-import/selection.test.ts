/**
 * applyImportSelection — the preview's ticks, applied to a bundle (#267).
 */

import { applyImportSelection } from '@/lib/import/quilltap-import/selection'
import type { AnyExportData } from '@/lib/import/quilltap-import/types'

const bundle = (): AnyExportData =>
  ({
    characters: [
      { id: 'c1', name: 'Ada', characterDocumentMountPointId: 'v1' },
      { id: 'c2', name: 'Bea', characterDocumentMountPointId: 'v2' },
    ],
    memories: [
      { id: 'm1', characterId: 'c1' },
      { id: 'm2', characterId: 'c2' },
    ],
    mountPoints: [{ id: 'v1' }, { id: 'v2' }],
    documents: [
      { mountPointId: 'v1', relativePath: 'a.md' },
      { mountPointId: 'v2', relativePath: 'b.md' },
    ],
    blobs: [{ mountPointId: 'v2', relativePath: 'p.webp' }],
    instanceSettings: [{ key: 'one' }, { key: 'two' }],
  }) as unknown as AnyExportData

describe('applyImportSelection', () => {
  it('returns the data untouched with no selection', () => {
    const data = bundle()
    expect(applyImportSelection(data, undefined)).toBe(data)
    expect(applyImportSelection(data, {})).toBe(data)
  })

  it('a left-out character takes its memories and its vault with it', () => {
    const out = applyImportSelection(bundle(), { characters: ['c1'] })
    expect(out.characters!.map((c) => c.id)).toEqual(['c1'])
    expect(out.memories!.map((m) => m.id)).toEqual(['m1'])
    expect(out.mountPoints!.map((m) => m.id)).toEqual(['v1'])
    expect(out.documents!.map((d) => d.mountPointId)).toEqual(['v1'])
    expect(out.blobs).toEqual([])
  })

  it('an empty list keeps none of that kind; an absent kind is kept whole', () => {
    const out = applyImportSelection(bundle(), { instanceSettings: [] })
    expect(out.instanceSettings).toEqual([])
    expect(out.characters).toHaveLength(2)
  })

  it('instance settings are selected by key', () => {
    const out = applyImportSelection(bundle(), { instanceSettings: ['two'] })
    expect(out.instanceSettings!.map((s) => s.key)).toEqual(['two'])
  })

  it('document stores are selected under the preview kind name', () => {
    const out = applyImportSelection(bundle(), { documentStores: ['v2'] })
    expect(out.mountPoints!.map((m) => m.id)).toEqual(['v2'])
    expect(out.documents!.map((d) => d.mountPointId)).toEqual(['v2'])
  })

  it("a left-out store takes its links' meta with it (refactor 4.17 Phase 10)", () => {
    const data = { ...bundle(), linkMeta: [{ mountPointId: 'v1', linkId: 'l1' }, { mountPointId: 'v2', linkId: 'l2' }] } as unknown as AnyExportData
    const out = applyImportSelection(data, { documentStores: ['v2'] })
    expect(out.linkMeta!.map((m) => m.linkId)).toEqual(['l2'])
  })

  it('files are selected by id across both record shapes (refactor 4.17 Phase 10)', () => {
    const data = {
      libraryFiles: [{ id: 'link-1' }, { id: 'link-2' }],
      files: [{ id: 'file-1' }, { id: 'file-2' }],
    } as unknown as AnyExportData
    const out = applyImportSelection(data, { files: ['link-2', 'file-1'] })
    expect(out.libraryFiles!.map((f) => f.id)).toEqual(['link-2'])
    expect(out.files!.map((f) => f.id)).toEqual(['file-1'])
  })
})
