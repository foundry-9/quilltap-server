/**
 * The glyph fields on every surface: each schema accepts and round-trips them,
 * each write cleans the SVG (a `<script>` in, none out), an over-cap SVG is
 * refused at the write and treated as absent when a file carries one, and a
 * refusal is a 400 with `INVALID_SVG`.
 */

import { TagVisualStyleSchema } from '@/lib/schemas/common.types'
import { GroupPropertiesSchema } from '@/lib/schemas/group.types'
import { ProjectPropertiesSchema } from '@/lib/schemas/project.types'
import { createAtlasEntrySchema, updateAtlasEntrySchema } from '@/lib/schemas/atlas.types'
import { GLYPH_EMOJI_MAX, GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types'
import { GlyphSvgError } from '@/lib/glyph/svg'
import { sanitizeGlyphSvgForWrite, sanitizeGlyphSvgOrDrop, withReadableGlyphSvg } from '@/lib/glyph/write'
import { glyphSvgErrorResponse } from '@/lib/api/responses'
import { TagsRepository } from '@/lib/database/repositories/tags.repository'
import { GroupsRepository } from '@/lib/database/repositories/groups.repository'
import { ProjectsRepository } from '@/lib/database/repositories/projects.repository'
import { createAtlasEntry } from '@/lib/atlas/item-mutations'
import type { AtlasLocation } from '@/lib/atlas/location'

const HOSTILE = '<svg onload="alert(1)"><script>alert(2)</script><path d="M0 0" fill="currentColor"/></svg>'
const CLEAN = '<svg><path d="M0 0" fill="currentColor"/></svg>'
const OVER_CAP = `<svg>${'<path d="M0 0"/>'.repeat(GLYPH_SVG_MAX_BYTES / 10)}</svg>`

describe('glyph schemas', () => {
  it('a tag style takes an emoji up to the shared cap and an SVG', () => {
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}‍\u{1F466}'
    expect(TagVisualStyleSchema.parse({ emoji: family, svg: CLEAN })).toMatchObject({ emoji: family, svg: CLEAN })
    expect(TagVisualStyleSchema.safeParse({ emoji: 'x'.repeat(GLYPH_EMOJI_MAX + 1) }).success).toBe(false)
  })

  it('group and project properties carry iconSvg beside icon', () => {
    expect(GroupPropertiesSchema.parse({ icon: '🎭', iconSvg: CLEAN })).toEqual({ icon: '🎭', iconSvg: CLEAN })
    expect(ProjectPropertiesSchema.parse({ icon: '📜', iconSvg: CLEAN })).toMatchObject({ icon: '📜', iconSvg: CLEAN })
    // A properties.json written before the field still parses.
    expect(GroupPropertiesSchema.parse({ icon: '🎭' }).iconSvg).toBeUndefined()
  })

  it('Atlas create and update bodies accept the glyph', () => {
    expect(createAtlasEntrySchema.parse({ name: 'Lantern', emoji: '🏮', svg: CLEAN })).toMatchObject({ emoji: '🏮', svg: CLEAN })
    expect(createAtlasEntrySchema.parse({ name: 'Lantern' })).toMatchObject({ emoji: null, svg: null })
    expect(updateAtlasEntrySchema.parse({ svg: null })).toEqual({ svg: null })
  })
})

describe('the write-side door', () => {
  it('cleans, passes undefined through, and refuses an over-cap SVG', () => {
    expect(sanitizeGlyphSvgForWrite(HOSTILE, { surface: 'test' })).toBe(CLEAN)
    expect(sanitizeGlyphSvgForWrite(undefined, { surface: 'test' })).toBeUndefined()
    expect(sanitizeGlyphSvgForWrite('', { surface: 'test' })).toBeNull()
    expect(() => sanitizeGlyphSvgForWrite(OVER_CAP, { surface: 'test' })).toThrow(GlyphSvgError)
    expect(() => sanitizeGlyphSvgForWrite('<div/>', { surface: 'test' })).toThrow(GlyphSvgError)
  })

  it('an import drops what will not clean instead of failing', () => {
    expect(sanitizeGlyphSvgOrDrop(HOSTILE, { surface: 'import' })).toBe(CLEAN)
    expect(sanitizeGlyphSvgOrDrop('<div/>', { surface: 'import' })).toBeNull()
    expect(sanitizeGlyphSvgOrDrop(42, { surface: 'import' })).toBeNull()
  })

  it('a stored over-cap SVG reads as absent', () => {
    expect(withReadableGlyphSvg({ icon: '🎭', iconSvg: OVER_CAP }, 'iconSvg', { surface: 'group' })).toEqual({ icon: '🎭', iconSvg: null })
    const fine = { icon: '🎭', iconSvg: CLEAN }
    expect(withReadableGlyphSvg(fine, 'iconSvg', { surface: 'group' })).toBe(fine)
  })

  it('a refusal answers 400 with INVALID_SVG', async () => {
    const response = glyphSvgErrorResponse(new GlyphSvgError('An SVG glyph must start with an <svg> element'))
    expect(response?.status).toBe(400)
    expect(await response?.json()).toMatchObject({ details: { code: 'INVALID_SVG' } })
    expect(glyphSvgErrorResponse(new Error('other'))).toBeNull()
  })
})

describe('each surface cleans on write', () => {
  it('a tag style', async () => {
    const fake = {
      safeQuery: (fn: () => Promise<unknown>) => fn(),
      _update: jest.fn(async (_id: string, data: { visualStyle: { svg: string | null } }) => data),
    }
    await TagsRepository.prototype.update.call(fake as never, 'tag-1', {
      visualStyle: { emoji: '🔥', svg: HOSTILE } as never,
    })
    expect(fake._update.mock.calls[0][1].visualStyle.svg).toBe(CLEAN)
    await expect(
      TagsRepository.prototype.update.call(fake as never, 'tag-1', { visualStyle: { svg: OVER_CAP } as never }),
    ).rejects.toThrow(GlyphSvgError)
  })

  it.each([
    ['group', GroupsRepository],
    ['project', ProjectsRepository],
  ] as const)('a %s icon', (_label, Repo) => {
    const clean = (Repo.prototype as unknown as { cleanWrite: (d: unknown, id: string | null) => { iconSvg?: unknown } })
      .cleanWrite
    expect(clean({ iconSvg: HOSTILE }, 'x').iconSvg).toBe(CLEAN)
    expect(clean({ name: 'n' }, 'x')).toEqual({ name: 'n' })
    expect(() => clean({ iconSvg: OVER_CAP }, null)).toThrow(GlyphSvgError)
  })

  it('an Atlas entry', async () => {
    const location = {
      scope: 'general',
      mountPointId: 'mp',
      create: jest.fn(async (record: unknown) => record),
      resolveFolder: jest.fn(async (folder: string) => folder),
    } as unknown as AtlasLocation
    const stored = await createAtlasEntry(location, {
      name: 'Lantern', aliases: [], alwaysOn: false, graphicPrompt: null, knowledge: null, metadata: {},
      emoji: ' 🏮 ', svg: HOSTILE,
    })
    expect(stored).toMatchObject({ emoji: '🏮', svg: CLEAN })
  })
})
