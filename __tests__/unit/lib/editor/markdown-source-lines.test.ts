/**
 * `frontmatterLineCount` (`lib/editor/markdown-source-lines`).
 */

import { frontmatterLineCount } from '@/lib/editor/markdown-source-lines'

describe('frontmatterLineCount', () => {
  it('counts the lines of a frontmatter block', () => {
    expect(frontmatterLineCount(null)).toBe(0)
    expect(frontmatterLineCount('---\ntitle: x\n---\n')).toBe(3)
    expect(frontmatterLineCount('---\ntitle: x\n---')).toBe(3)
  })
})
