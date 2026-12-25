/** A help page as a person reads it: no frontmatter, none of the sections for the help characters. */

import { processContent } from '@/lib/help-guide/topic-content'

describe('processContent', () => {
  it('drops frontmatter, with either line ending, and trims', () => {
    expect(processContent('---\nurl: /x\n---\n\n# Title\n\n')).toBe('# Title')
    expect(processContent('---\r\nurl: /x\r\n---\r\n# Title')).toBe('# Title')
  })

  it('leaves a rule further down the page alone', () => {
    const page = '# Title\n\n---\nstill here\n---\nand here'
    expect(processContent(page)).toBe(page)
  })

  it.each(['## In-Chat Navigation', '## In-Chat Settings Access'])('cuts %s up to the next section', (header) => {
    expect(processContent(`# T\n\n${header}\n\nsecret\n\n### sub\n\nmore\n\n## Related\n\nlinks`)).toBe(
      '# T\n\n\n## Related\n\nlinks',
    )
  })

  it('cuts such a section to the end when it is last', () => {
    expect(processContent('# T\n\nbody\n\n## In-Chat Navigation\n\nsecret')).toBe('# T\n\nbody')
  })

  it('leaves a deeper heading, or a longer one, of the same words', () => {
    const page = '# T\n\n### In-Chat Navigation\n\nkept\n\n## In-Chat Navigation Tips\n\nkept too'
    expect(processContent(page)).toBe(page)
    expect(processContent(`${page}\n\n## In-Chat Navigation\n\nsecret`)).toBe(page)
  })

  it('cuts both sections', () => {
    expect(processContent('a\n## In-Chat Settings Access\nx\n## In-Chat Navigation\ny\n## B\nb')).toBe('a\n\n## B\nb')
  })
})
