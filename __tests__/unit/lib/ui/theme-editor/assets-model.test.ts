/** What Calliope's asset sections read from a draft: sections, paths, fonts, pictures, icons and manifest details. */

import type { DraftDetail } from '@/lib/themes/drafts/types'
import type { ThemeTokensDocument } from '@/lib/themes/engine/client'
import {
  ASSET_SECTIONS,
  assetSectionViews,
  authorValue,
  becomesWoff2,
  familiesInUse,
  fileAt,
  fontEntries,
  fontFamilies,
  iconOverrides,
  imageUrl,
  isTintedIcon,
  licenceFiles,
  licenceFromHint,
  normalisePath,
  parseTags,
  pictureFiles,
  readAuthor,
  readTags,
  sampleWeight,
  subsystemFields,
} from '@/lib/ui/theme-editor/assets-model'

const file = (path: string, kind: string, users: Array<{ kind: string }> = []) =>
  ({ path, kind, users }) as unknown as DraftDetail['files'][number]

describe('the sections under a filter', () => {
  const kinds = (query: string, changedOnly = false) => assetSectionViews({ query, changedOnly }).map((s) => s.kind)

  it('are all listed unfiltered', () => {
    expect(kinds('  ')).toEqual(ASSET_SECTIONS.map((s) => s.kind))
  })

  it('are none under "changed only" alone', () => {
    expect(kinds('', true)).toEqual([])
  })

  it('answer a search by label, description or keyword, changed-only or not', () => {
    expect(kinds('CUSTOM C', true)).toEqual(['styles'])
    expect(kinds('typefaces')).toEqual(['fonts'])
    expect(kinds('keyfr')).toEqual(['styles'])
    expect(kinds('woff2 files')).toContain('fonts')
    expect(kinds('zzz')).toEqual([])
    // Words only a label, or only a description, holds.
    expect(kinds('and det')).toEqual(['details'])
    expect(kinds('totals against')).toEqual(['files'])
  })
})

describe('paths', () => {
  it('drops leading ./ and spaces', () => {
    expect(normalisePath(' ././fonts/a.woff2 ')).toBe('fonts/a.woff2')
    expect(normalisePath('a/./b')).toBe('a/./b')
  })

  it('finds a file and an image address by either spelling', () => {
    const files = [file('a.png', 'image')]
    expect(fileAt(files, './a.png')).toBe(files[0])
    expect(fileAt(files, 'b.png')).toBeNull()
    const detail = { images: [{ path: 'a.png', url: '/u/a' }] } as unknown as DraftDetail
    expect(imageUrl(detail, './a.png')).toBe('/u/a')
    expect(imageUrl(detail, 'b.png')).toBeNull()
  })
})

describe('licences and formats', () => {
  it.each<[string | null | undefined, string | null]>([
    ['Licensed under the SIL Open Font License', 'OFL-1.1'],
    ['see https://scripts.sil.org/OFL', 'OFL-1.1'],
    ['openfontlicense.org', 'OFL-1.1'],
    ['Apache License', 'Apache-2.0'],
    ['Ubuntu Font Licence 1.0', 'UFL-1.0'],
    ['CC0', 'CC0-1.0'],
    ['Released to the public domain', 'CC0-1.0'],
    ['The MIT License', 'MIT'],
    ['all rights reserved, submit licensing queries', null],
    ['', null],
    [null, null],
    [undefined, null],
  ])('reads %j as %s', (hint, licence) => {
    expect(licenceFromHint(hint)).toBe(licence)
  })

  it('says which fonts are re-encoded and which icons are tinted', () => {
    expect(becomesWoff2('a.TTF')).toBe(true)
    expect(becomesWoff2('a.otf')).toBe(true)
    expect(becomesWoff2('a.woff')).toBe(false)
    expect(isTintedIcon('a.SVG')).toBe(true)
    expect(isTintedIcon('a.webp')).toBe(false)
  })

  it('lists the licence files', () => {
    const files = [file('OFL.txt', 'licence'), file('a.png', 'image')]
    expect(licenceFiles(files)).toEqual([files[0]])
  })
})

describe('fonts', () => {
  const files = [file('fonts/a.woff2', 'font')]

  it('reads each declared font with its place and file, skipping malformed entries', () => {
    const manifest = {
      fonts: [
        null,
        { family: 'NoSrc' },
        { src: 'x.woff2' },
        {
          family: 'Serif',
          src: './fonts/a.woff2',
          weight: '400',
          style: 'italic',
          display: 'swap',
          license: 'MIT',
          licenseFile: './OFL.txt',
        },
        { family: 'Gone', src: 'fonts/gone.ttf', weight: ' ' },
      ],
    }
    const [serif, gone] = fontEntries(manifest, files)
    expect(serif).toEqual({
      index: 3,
      family: 'Serif',
      src: 'fonts/a.woff2',
      weight: '400',
      style: 'italic',
      display: 'swap',
      license: 'MIT',
      licenseFile: 'OFL.txt',
      file: files[0],
    })
    expect(gone).toMatchObject({ index: 4, weight: null, style: null, licenseFile: null, file: null })
  })

  it.each([null, {}, { fonts: 'x' }])('has none for %j', (manifest) => {
    expect(fontEntries(manifest, files)).toEqual([])
  })

  it('gathers faces by family in any capitals, families by name, faces by weight then style', () => {
    const face = (family: string, weight: string | null, style: string | null) =>
      ({ family, weight, style }) as ReturnType<typeof fontEntries>[number]
    const out = fontFamilies([
      face('Zed', null, null),
      face('Abel', '700', null),
      face('abel', null, 'normal'),
      face('Abel', '400', 'italic'),
      face('Abel', '100 900', null),
    ])
    expect(out.map((g) => g.family)).toEqual(['Abel', 'Zed'])
    expect(out[0].faces.map((f) => [f.weight, f.style])).toEqual([
      ['100 900', null],
      ['400', 'italic'],
      [null, 'normal'],
      ['700', null],
    ])
  })

  it.each<[string | null, number]>([
    [null, 400],
    ['700', 700],
    ['bold', 700],
    ['normal', 400],
    ['100 900', 500],
    ['300 700', 500],
    ['lighter', 400],
  ])('draws weight %j at %d', (weight, drawn) => {
    expect(sampleWeight(weight)).toBe(drawn)
  })

  it('gathers every family the tokens name, in either mode', () => {
    const doc = {
      tokens: { body: 'Alpha, serif', head: { value: '"Beta One", serif', dark: 'Gamma, serif' } },
      primitives: {
        mono: { type: 'font-family', value: 'Delta, monospace', dark: 'Epsilon, monospace' },
        ink: { type: 'color', value: 'Zeta, serif' },
      },
    } as unknown as ThemeTokensDocument
    const used = familiesInUse(doc)
    for (const f of ['alpha', 'beta one', 'gamma', 'delta', 'epsilon']) expect(used.has(f)).toBe(true)
    expect(used.has('zeta')).toBe(false)
  })
})

describe('pictures and icons', () => {
  it('lists images, leaving out icon-only ones', () => {
    const files = [
      file('bg.png', 'image'),
      file('icons/x.svg', 'image'),
      file('only-icon.svg', 'image', [{ kind: 'icon' }]),
      file('both.svg', 'image', [{ kind: 'icon' }, { kind: 'css' }]),
      file('a.woff2', 'font'),
    ]
    expect(pictureFiles(files).map((f) => f.path)).toEqual(['bg.png', 'both.svg'])
  })

  it('reads the icon overrides that name a file', () => {
    expect(iconOverrides({ icons: { a: './i/a.svg', b: ' ', c: 3 } })).toEqual({ a: 'i/a.svg' })
    for (const manifest of [null, {}, { icons: ['x'] }, { icons: 'x' }]) expect(iconOverrides(manifest)).toEqual({})
  })
})

describe('the manifest’s details', () => {
  it('reads an author as three fields', () => {
    expect(readAuthor({ author: 'Ida' })).toEqual({ name: 'Ida', email: '', url: '' })
    expect(readAuthor({ author: { name: 'Ida', email: 'i@e.example', url: 5 } })).toEqual({
      name: 'Ida',
      email: 'i@e.example',
      url: '',
    })
    expect(readAuthor(null)).toEqual({ name: '', email: '', url: '' })
  })

  it('writes an author as a string, an object, or nothing', () => {
    expect(authorValue({ name: ' Ida ', email: '', url: ' ' })).toBe('Ida')
    expect(authorValue({ name: 'Ida', email: ' i@e.example ', url: '' })).toEqual({ name: 'Ida', email: 'i@e.example' })
    expect(authorValue({ name: 'Ida', email: '', url: 'https://e.example' })).toEqual({
      name: 'Ida',
      url: 'https://e.example',
    })
    expect(authorValue({ name: ' ', email: 'i@e.example', url: '' })).toBeNull()
  })

  it('reads and parses tags', () => {
    expect(readTags({ tags: ['a', 2, 'b'] })).toEqual(['a', 'b'])
    expect(readTags({ tags: 'a' })).toEqual([])
    expect(parseTags(' Dark, warm ,, dark,Warm, sea ')).toEqual(['Dark', 'warm', 'sea'])
  })

  it('reads one subsystem’s fields, normalising only paths', () => {
    const manifest = {
      subsystems: { lantern: { name: 'Lamp', description: './not a path', thumbnail: './t.png', backgroundImage: 'none' } },
    }
    expect(subsystemFields(manifest, 'lantern')).toEqual({
      name: 'Lamp',
      description: './not a path',
      thumbnail: 't.png',
      backgroundImage: 'none',
    })
    for (const kept of ['data:image/png,x', 'https://e.example/a.png', '/abs.png']) {
      expect(subsystemFields({ subsystems: { s: { thumbnail: ` ${kept}`.trim() } } }, 's').thumbnail).toBe(kept)
    }
  })

  it.each([null, {}, { subsystems: [] }, { subsystems: { s: 'x' } }, { subsystems: { s: { name: 4 } } }])(
    'is blank for %j',
    (manifest) => {
      expect(subsystemFields(manifest, 's')).toEqual({ name: '', description: '', thumbnail: '', backgroundImage: '' })
    },
  )
})
