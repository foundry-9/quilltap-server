/**
 * An import is a write from an untrusted file: every glyph SVG it carries is
 * cleaned, and one that will not clean is dropped with a warning rather than
 * failing the import.
 */

import { withImportedGlyph, withImportedItemFileGlyph, withImportedTagGlyph } from '../import-glyphs'
import { parseAtlasEntryFile } from '@/lib/atlas/vault-readers'
import { serializeAtlasRecord } from '@/lib/atlas/vault-writes'
import type { AtlasRecord } from '@/lib/schemas/atlas.types'

const HOSTILE = '<svg onload="alert(1)"><script>alert(2)</script><circle r="2"/></svg>'
const CLEAN = '<svg><circle r="2"/></svg>'

describe('import glyphs', () => {
  it('cleans a project or group icon SVG, and drops one that will not clean', () => {
    const warnings: string[] = []
    expect(withImportedGlyph({ iconSvg: HOSTILE }, 'iconSvg', { surface: 'group', label: 'the group "Cast"' }, warnings)).toEqual({ iconSvg: CLEAN })
    expect(warnings).toEqual([])
    expect(withImportedGlyph({ iconSvg: '<img src=x>' }, 'iconSvg', { surface: 'group', label: 'the group "Cast"' }, warnings)).toEqual({ iconSvg: null })
    expect(warnings).toEqual(['The SVG icon of the group "Cast" could not be cleaned and was left out.'])
  })

  it("cleans a tag style's SVG", () => {
    const tag = withImportedTagGlyph({ name: 'Villains', visualStyle: { emoji: '🦹', svg: HOSTILE } }, 'the tag "Villains"', [])
    expect(tag.visualStyle).toEqual({ emoji: '🦹', svg: CLEAN })
  })

  it("cleans an Inventory file's SVG and leaves a file without one byte for byte", () => {
    const plain = '{\n  "id": "x",\n  "name": "Lantern"\n}\n'
    expect(withImportedItemFileGlyph('Inventory/Lantern.json', plain, [])).toBe(plain)
    const hostile = JSON.stringify({ id: 'x', name: 'Lantern', svg: HOSTILE }, null, 2)
    expect(JSON.parse(withImportedItemFileGlyph('Inventory/Lantern.json', hostile, [])).svg).toBe(CLEAN)
  })

  it("cleans an Atlas file's SVG", () => {
    const record: AtlasRecord = {
      id: 'a1111111-1111-4111-8111-111111111111', name: 'Lighthouse', aliases: [], alwaysOn: false,
      graphicPrompt: null, knowledge: 'Tall.', imageFileId: null, emoji: '🗼', svg: HOSTILE, metadata: {},
      folder: '', archivedAt: null, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z',
    }
    const text = withImportedItemFileGlyph('Atlas/Lighthouse.md', serializeAtlasRecord(record), [])
    expect(parseAtlasEntryFile({ relativePath: 'Atlas/Lighthouse.md', content: text })).toMatchObject({ svg: CLEAN, emoji: '🗼', knowledge: 'Tall.' })
  })

  it('leaves any other document alone', () => {
    expect(withImportedItemFileGlyph('Notes/a.md', HOSTILE, [])).toBe(HOSTILE)
  })
})
