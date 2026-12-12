/**
 * `slugify` and the nine slug sites on it (refactor 4.17 spec §5.7, Phase 9).
 *
 * Each site is checked against a verbatim copy of the code it replaced: every
 * ASCII input gives the old output. "Éloïse" folds to `eloise` at the sites
 * that make a slug once and store or offer it; the wardrobe slug never folds,
 * for any input, because it is re-derived from the title on every read. An
 * all-CJK title gets each site's fallback.
 */

import { describe, it, expect } from '@jest/globals'
import { slugify } from '@/lib/utils/slug'
import { slugFromTitle } from '@/lib/pascal/tool-draft'
import { writingOutputFilename } from '@/lib/brahma-console/writing-output'
import { slugifySenderName } from '@/lib/post-office/mailbox'
import { slugifyWardrobeTitle } from '@/lib/mount-index/character-vault'
import { slugifySubpromptTitle } from '@/lib/subprompts/subprompts'
import { buildSlugAndFilename } from '@/lib/photos/keep-image-markdown'
import { themeIdFromName } from '@/lib/themes/blank-bundle'
import { providerCardDomId } from '@/components/settings/cards/providers-by-provider'
import { idFromName } from '@/components/characters/progressions/useCharacterProgressions'

// ---------------------------------------------------------------------------
// The code each site had before the move, copied as it was.
// ---------------------------------------------------------------------------

const legacy = {
  tool(title: string): string {
    return title
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^[^a-z]+/, '')
      .replace(/_+$/g, '')
      .slice(0, 64)
  },
  writing(title: string | null | undefined, ordinal: number): string {
    const slug = (title ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80)
      .replace(/-+$/g, '') || 'console-output'
    return ordinal > 1 ? `${slug}-${ordinal}.md` : `${slug}.md`
  },
  mail(name: string): string {
    const slug = name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
    return slug || 'someone'
  },
  wardrobe(title: string): string {
    return title
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
  },
  subprompt(title: string): string {
    const slug = title
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/, '')
    return slug.length > 0 ? slug : 'subprompt'
  },
  photo(text: string): string {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60)
      .replace(/-+$/g, '') || 'kept'
  },
  theme(name: string): string {
    let slug = name
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
    if (!slug) slug = 'theme'
    if (!/^[a-z]/.test(slug)) slug = `theme-${slug}`
    return slug.slice(0, 56).replace(/-+$/, '')
  },
  provider(provider: string): string {
    return `provider-${provider.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
  },
  progression(name: string): string {
    const slug = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64)
    if (slug === '') return 'progression'
    return /^[a-z]/.test(slug) ? slug : `p-${slug}`.slice(0, 64)
  },
}

const photoSlug = (caption: string): string =>
  buildSlugAndFilename({ caption, generationPrompt: null, mimeType: 'image/png', keptAt: '2026-12-07T00:00:00.000Z' })
    .slug

/** Each site as it is now, beside its old code, keyed by one name. */
const SITES: Array<{ name: string; now: (s: string) => string; old: (s: string) => string }> = [
  { name: 'custom-tool slug', now: slugFromTitle, old: legacy.tool },
  { name: 'Brahma output file name', now: (s) => writingOutputFilename(s, 1), old: (s) => legacy.writing(s, 1) },
  { name: 'Brahma output file name, second piece', now: (s) => writingOutputFilename(s, 2), old: (s) => legacy.writing(s, 2) },
  { name: 'mail sender slug', now: slugifySenderName, old: legacy.mail },
  { name: 'wardrobe slug', now: slugifyWardrobeTitle, old: legacy.wardrobe },
  { name: 'subprompt file name', now: slugifySubpromptTitle, old: legacy.subprompt },
  { name: 'photo file slug', now: photoSlug, old: legacy.photo },
  { name: 'theme id', now: themeIdFromName, old: legacy.theme },
  { name: 'provider card DOM id', now: providerCardDomId, old: legacy.provider },
  { name: 'progression id', now: idFromName, old: legacy.progression },
]

// ---------------------------------------------------------------------------
// ASCII corpus: hand-picked edges plus a fixed pseudo-random sweep.
// ---------------------------------------------------------------------------

const HAND_PICKED = [
  '',
  '   ',
  '!!!',
  '-',
  '_',
  'Force the Lock',
  "The Baron's Gambit",
  '  3 Wishes!  ',
  '9 lives',
  '1920s',
  '42',
  '_leading_underscore_',
  '--dashes--',
  'Already-a-slug',
  'snake_case_title',
  'Mixed   CASE\tand\nlines',
  'trailing punctuation...',
  'OPENAI_COMPATIBLE',
  ' Open AI ',
  'a'.repeat(200),
  `${'a'.repeat(55)} b c d e f g h`,
  `${'a'.repeat(59)} bcd`,
  `${'a'.repeat(63)} bcd`,
  `${'a'.repeat(79)} bcd`,
  `${'ab '.repeat(40)}`,
  `12 ${'x'.repeat(100)}`,
]

function asciiSweep(count: number): string[] {
  let seed = 0x5eed
  const next = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff
    return seed
  }
  const out: string[] = []
  for (let i = 0; i < count; i += 1) {
    const length = next() % 140
    let text = ''
    for (let j = 0; j < length; j += 1) {
      // Weight toward letters, digits, spaces, hyphens, underscores and quotes.
      const pick = next() % 10
      if (pick < 5) text += String.fromCharCode(97 + (next() % 26) - (next() % 2 ? 32 : 0))
      else if (pick < 6) text += String.fromCharCode(48 + (next() % 10))
      else if (pick < 7) text += ' '
      else if (pick < 8) text += next() % 2 ? '-' : '_'
      else if (pick < 9) text += next() % 2 ? "'" : '.'
      else text += String.fromCharCode(32 + (next() % 95))
    }
    out.push(text)
  }
  return out
}

const ASCII_CORPUS = [...HAND_PICKED, ...asciiSweep(3000)]

describe('slug sites keep their ASCII output', () => {
  it.each(SITES.map((site) => [site.name, site] as const))('%s', (_name, site) => {
    for (const input of ASCII_CORPUS) {
      expect([input, site.now(input)]).toEqual([input, site.old(input)])
    }
  })
})

describe('slug sites fold accents on new names', () => {
  it.each([
    ['custom-tool slug', slugFromTitle('Éloïse'), 'eloise'],
    ['Brahma output file name', writingOutputFilename('Éloïse', 1), 'eloise.md'],
    ['mail sender slug', slugifySenderName('Éloïse'), 'eloise'],
    ['subprompt file name', slugifySubpromptTitle('Éloïse'), 'eloise'],
    ['photo file slug', photoSlug('Éloïse'), 'eloise'],
    ['theme id', themeIdFromName('Éloïse'), 'eloise'],
    ['provider card DOM id', providerCardDomId('Éloïse'), 'provider-eloise'],
    ['progression id', idFromName('Éloïse'), 'eloise'],
  ])('%s', (_name, actual, expected) => {
    expect(actual).toBe(expected)
  })

  it('the wardrobe slug never folds: it keeps its old output for every input', () => {
    expect(slugifyWardrobeTitle('Éloïse')).toBe('lo-se')
    for (const input of ['Éloïse', 'Café Noir', 'Crème brûlée gown', 'İstanbul scarf', '東京 coat', 'Ｔｏｋｙｏ', 'ﬁne lace']) {
      expect(slugifyWardrobeTitle(input)).toBe(legacy.wardrobe(input))
    }
  })
})

describe('slug sites give an all-CJK title the fallback', () => {
  const CJK = '東京物語'
  it.each([
    ['custom-tool slug (no fallback: the name stays empty)', slugFromTitle(CJK), ''],
    ['Brahma output file name', writingOutputFilename(CJK, 1), 'console-output.md'],
    ['mail sender slug', slugifySenderName(CJK), 'someone'],
    ['wardrobe slug', slugifyWardrobeTitle(CJK), ''],
    ['subprompt file name', slugifySubpromptTitle(CJK), 'subprompt'],
    ['photo file slug', photoSlug(CJK), 'kept'],
    ['theme id', themeIdFromName(CJK), 'theme'],
    ['provider card DOM id (no fallback; its ends are never trimmed)', providerCardDomId(CJK), 'provider--'],
    ['progression id', idFromName(CJK), 'progression'],
  ])('%s', (_name, actual, expected) => {
    expect(actual).toBe(expected)
  })
})

describe('slugify', () => {
  it('lower-cases and collapses runs to one separator, trimmed at the ends', () => {
    expect(slugify('  Hello,   World!  ')).toBe('hello-world')
    expect(slugify('Hello World', { separator: '_' })).toBe('hello_world')
  })

  it('folds accents and compatibility forms by default', () => {
    expect(slugify('Éloïse')).toBe('eloise')
    expect(slugify('Crème Brûlée')).toBe('creme-brulee')
    expect(slugify('Ｔｏｋｙｏ')).toBe('tokyo')
    expect(slugify('ﬁne')).toBe('fine')
  })

  it('keeps accented letters out when foldAccents is false', () => {
    expect(slugify('Éloïse', { foldAccents: false })).toBe('lo-se')
  })

  it('returns the fallback for an empty result', () => {
    expect(slugify('東京物語', { fallback: 'untitled' })).toBe('untitled')
    expect(slugify('!!!')).toBe('')
  })

  it('prefixes a non-letter start, before the cut', () => {
    expect(slugify('9 lives', { leadingLetter: 'p-' })).toBe('p-9-lives')
    expect(slugify('lives', { leadingLetter: 'p-' })).toBe('lives')
    expect(slugify('1234567', { leadingLetter: 'x-', maxLength: 5 })).toBe('x-123')
  })

  it('drops a non-letter start when asked', () => {
    expect(slugify('3 Wishes', { separator: '_', dropLeadingNonLetters: true })).toBe('wishes')
    expect(slugify('123', { dropLeadingNonLetters: true, fallback: 'none' })).toBe('none')
  })

  it('cuts to maxLength and trims what the cut leaves, unless told not to', () => {
    expect(slugify('abcd efgh', { maxLength: 5 })).toBe('abcd')
    expect(slugify('abcd efgh', { maxLength: 5, trimAfterCut: false })).toBe('abcd-')
    expect(slugify('abcd_efgh', { maxLength: 5, separator: '_' })).toBe('abcd')
  })

  it('keeps edge separators when trimSeparators is false', () => {
    expect(slugify(' Open AI ', { trimSeparators: false })).toBe('-open-ai-')
  })
})
