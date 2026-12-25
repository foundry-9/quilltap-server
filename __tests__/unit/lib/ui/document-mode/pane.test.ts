/** The document pane's word count, frontmatter table, qtap:// address and share name. */

import {
  countWords,
  documentPaneUri,
  documentShareName,
  extractFrontmatter,
  frontmatterValueToText,
  toChipValues,
} from '@/lib/ui/document-mode/pane'

describe('countWords', () => {
  it.each([
    ['', 0],
    ['  \n ', 0],
    ['one', 1],
    ['  two  words\n\nhere ', 3],
    ['one\ttwo\nthree', 3],
  ])('counts %j as %d', (text, n) => {
    expect(countWords(text)).toBe(n)
  })
})

describe('extractFrontmatter', () => {
  it('cuts the block off as written and reads it as YAML', () => {
    const out = extractFrontmatter('---\ntitle: Tide\ntags:\n  - sea\n---\n# Body\n')
    expect(out.rawBlock).toBe('---\ntitle: Tide\ntags:\n  - sea\n---\n')
    expect(out.body).toBe('# Body\n')
    expect(out.data).toEqual({ title: 'Tide', tags: ['sea'] })
    expect(out.rawBlock! + out.body).toBe('---\ntitle: Tide\ntags:\n  - sea\n---\n# Body\n')
  })

  it('cuts a block with CRLF line endings, kept as written', () => {
    const out = extractFrontmatter('---\r\ntitle: Tide\r\ntags: [sea]\r\n---\r\n# Body\r\n')
    expect(out).toEqual({
      rawBlock: '---\r\ntitle: Tide\r\ntags: [sea]\r\n---\r\n',
      body: '# Body\r\n',
      data: { title: 'Tide', tags: ['sea'] },
    })
  })

  it('takes a block that ends the file', () => {
    expect(extractFrontmatter('---\na: 1\n---')).toEqual({ rawBlock: '---\na: 1\n---', body: '', data: { a: 1 } })
  })

  it.each(['# Body', 'x\n---\na: 1\n---\n', '---\nnever closed'])('finds none in %j', (text) => {
    expect(extractFrontmatter(text)).toEqual({ rawBlock: null, body: text, data: {} })
  })

  it('shows a block YAML cannot read line by line', () => {
    const out = extractFrontmatter('---\n# note: skipped\n\ntitle: a: b: c\nempty:\nbare\n: nokey\n---\nB')
    expect(out.data).toEqual({ title: 'a: b: c', empty: '—' })
    expect(out.body).toBe('B')
  })

  it('shows a block that is a list line by line', () => {
    expect(extractFrontmatter('---\n- a: 1\n---\n').data).toEqual({ '- a': '1' })
  })
})

describe('frontmatter values', () => {
  it.each<[unknown, string]>([
    [null, '—'],
    [undefined, '—'],
    ['s', 's'],
    [3, '3'],
    [false, 'false'],
    [{ a: 1 }, '{"a":1}'],
  ])('writes %j as %s', (value, text) => {
    expect(frontmatterValueToText(value)).toBe(text)
  })

  it('falls back to plain text for what JSON cannot write', () => {
    const loop: Record<string, unknown> = {}
    loop.self = loop
    expect(frontmatterValueToText(loop)).toBe('[object Object]')
  })

  it('lists a YAML list, dropping blanks', () => {
    expect(toChipValues(['a', ' ', 2, null])).toEqual(['a', '2', '—'])
  })

  it('lists an inline list', () => {
    expect(toChipValues(` [a, "b", 'c', ] `)).toEqual(['a', 'b', 'c'])
  })

  it.each([5, 'plain', '[unclosed', 'unopened]', '[]'])('sees no list in %j', (value) => {
    expect(toChipValues(value)).toBeNull()
  })
})

describe('documentPaneUri', () => {
  const doc = { filePath: 'notes/tide.md', mountPoint: 'id-77', mountPointName: 'Harbour' }

  it.each(['project', 'general'] as const)('addresses a %s document by scope', (scope) => {
    expect(documentPaneUri({ ...doc, scope })).toBe(`qtap://${scope}/notes/tide.md`)
  })

  it('names the store, else its id, else self', () => {
    expect(documentPaneUri({ ...doc, scope: 'document_store' })).toBe('qtap://Harbour/notes/tide.md')
    expect(documentPaneUri({ ...doc, scope: 'document_store', mountPointName: undefined })).toBe(
      'qtap://id-77/notes/tide.md',
    )
    expect(documentPaneUri({ ...doc, scope: 'document_store', mountPointName: ' ' })).toBe('qtap://self/notes/tide.md')
  })
})

describe('documentShareName', () => {
  it('shares under the file name and its type', () => {
    expect(documentShareName({ filePath: 'a/b/tide.md', displayTitle: 'T' })).toEqual({
      filename: 'tide.md',
      mimeType: 'text/markdown',
    })
  })

  it('calls an unknown extension plain text', () => {
    expect(documentShareName({ filePath: 'x.zzz', displayTitle: 'T' }).mimeType).toBe('text/plain')
  })

  it('uses the title when the path ends in no name', () => {
    expect(documentShareName({ filePath: 'a/', displayTitle: 'Tide' }).filename).toBe('Tide')
  })
})
