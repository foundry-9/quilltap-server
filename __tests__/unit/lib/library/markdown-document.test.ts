/** A Markdown file read for display: frontmatter values, wikilinks as links, and finding the file a link names. */

import { findFileByName, formatFrontmatterValue, parseFrontmatter, processWikilinks } from '@/lib/library/markdown-document'
import type { FileInfo } from '@/lib/library/preview-file'

describe('parseFrontmatter', () => {
  it('reads strings, lists, booleans and numbers, and returns the body', () => {
    const { data, content } = parseFrontmatter(
      [
        '---',
        'title: "A: Tale"',
        "by: 'Ida'",
        "half: 'tis",
        'tags: [sea, "salt", \'sky\']',
        'draft: true',
        'done: false',
        'count: 12',
        'blank:',
        'plain: two words',
        'no colon here',
        ': orphan',
        '---',
        '',
        '# Body',
        '',
      ].join('\n'),
    )
    expect(data).toEqual({
      title: 'A: Tale',
      by: 'Ida',
      half: "'tis",
      tags: ['sea', 'salt', 'sky'],
      draft: true,
      done: false,
      count: 12,
      blank: '',
      plain: 'two words',
    })
    expect(content).toBe('# Body')
  })

  it('reads an empty list as empty, and drops a trailing comma', () => {
    expect(parseFrontmatter('---\nnone: []\nblank: [ ]\nsome: [a, b,]\n---\n').data).toEqual({ none: [], blank: [], some: ['a', 'b'] })
  })

  it.each(['# No frontmatter\n---\n', '---\nnever closed'])('leaves %j as it is', (text) => {
    expect(parseFrontmatter(text)).toEqual({ data: {}, content: text })
  })
})

describe('formatFrontmatterValue', () => {
  it.each<[unknown, string]>([
    [['a', 'b'], 'a, b'],
    [true, 'Yes'],
    [false, 'No'],
    [null, '—'],
    [undefined, '—'],
    [0, '0'],
    ['x', 'x'],
  ])('shows %j as %s', (value, shown) => {
    expect(formatFrontmatterValue(value)).toBe(shown)
  })
})

describe('processWikilinks', () => {
  it.each([
    ['[[Old Mill]]', '[Old Mill](#wikilink/Old%20Mill)'],
    ['[[Old Mill#The Wheel]]', '[Old Mill → The Wheel](#wikilink/Old%20Mill/The%20Wheel)'],
    ['[[Old Mill|the mill]]', '[the mill](#wikilink/Old%20Mill)'],
    ['[[ Old Mill # The Wheel | the wheel ]]', '[the wheel](#wikilink/Old%20Mill/The%20Wheel)'],
    ['see [[A]] and [[B]]', 'see [A](#wikilink/A) and [B](#wikilink/B)'],
    ['[[Notes/Q&A]]', '[Notes/Q&A](#wikilink/Notes%2FQ%26A)'],
    ['[plain](x.md) [not]', '[plain](x.md) [not]'],
  ])('turns %s into %s', (from, to) => {
    expect(processWikilinks(from)).toBe(to)
  })
})

describe('findFileByName', () => {
  const file = (originalFilename: string) => ({ id: originalFilename, originalFilename }) as FileInfo
  const files = [file('Harbour.md'), file('Lamp.markdown'), file('Chart.png')]

  it.each([
    ['harbour', 'Harbour.md'],
    ['HARBOUR.MD', 'Harbour.md'],
    ['lamp', 'Lamp.markdown'],
    ['chart.png', 'Chart.png'],
  ])('finds %s', (name, found) => {
    expect(findFileByName(files, name)?.originalFilename).toBe(found)
  })

  it('prefers the very name to one that needs an extension or another case', () => {
    const near = [file('notes.markdown'), file('notes.md'), file('Notes'), file('notes')]
    expect(findFileByName(near, 'notes')?.originalFilename).toBe('notes')
    expect(findFileByName(near.slice(0, 3), 'notes')?.originalFilename).toBe('Notes')
    expect(findFileByName(near.slice(0, 2), 'notes')?.originalFilename).toBe('notes.md')
    expect(findFileByName([file('MAP.md'), file('map.md')], 'map.md')?.originalFilename).toBe('map.md')
  })

  it('does not drop an extension that is not Markdown', () => {
    expect(findFileByName(files, 'chart')).toBeNull()
  })
})
