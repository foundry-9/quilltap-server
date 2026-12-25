/**
 * A proposed change to a history's standing facts: the line diff and the word
 * count, both with the frontmatter set aside.
 */

import { standingFactsDiff, standingFactsWords } from '@/lib/ui/history/standing-diff'

const file = (title: string, body: string) => `---\ntitle: ${title}\n---\n${body}`

describe('standingFactsDiff', () => {
  it('compares the bodies alone, trailing blank lines aside', () => {
    expect(standingFactsDiff(file('Old', 'The tide is out.\nTwo lamps.\n\n'), file('New', 'The tide is out.\nThree lamps.\n\n'))).toEqual([
      { type: 'equal', line: 'The tide is out.' },
      { type: 'del', line: 'Two lamps.' },
      { type: 'ins', line: 'Three lamps.' },
    ])
  })

  it('reads a file without frontmatter, or with an unclosed one, as all body', () => {
    expect(standingFactsDiff('The first', 'The first\n---\nTwo').map((op) => op.line)).toEqual(['The first', '---', 'Two'])
    expect(standingFactsDiff('---\nOne', '---\nOne')).toEqual([
      { type: 'equal', line: '---' },
      { type: 'equal', line: 'One' },
    ])
  })
})

describe('standingFactsWords', () => {
  it('counts the words of the body only', () => {
    expect(standingFactsWords(file('A Long Title Indeed', '  The tide\n\nis   out. '))).toBe(4)
    expect(standingFactsWords(file('Empty', ''))).toBe(0)
  })
})
