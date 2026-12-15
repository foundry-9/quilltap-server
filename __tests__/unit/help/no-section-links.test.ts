/**
 * No help link names a section (`help-docs.md`, Links): the help viewer
 * cannot follow `[x](#heading)` or `[x](page.md#heading)`, so such a link is
 * dead to the reader. Name the section in the sentence instead. Links to
 * outside sites may carry a fragment; code spans and fenced blocks are not
 * links and are not checked.
 */

import fs from 'fs'
import path from 'path'

const HELP_DIR = path.join(process.cwd(), 'help')
const docs = fs.readdirSync(HELP_DIR).filter((f) => f.endsWith('.md'))

/** The text a reader sees as prose: fenced blocks and inline code removed. */
function prose(text: string): string {
  return text.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '')
}

/** Every link target in the prose that carries a `#` and is not an outside URL. */
export function sectionLinks(text: string): string[] {
  const found: string[] = []
  for (const m of prose(text).matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
    const target = m[1]
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) continue
    if (target.includes('#')) found.push(target)
  }
  return found
}

describe('help links name no section', () => {
  it('catches the shapes it is meant to catch', () => {
    expect(sectionLinks('See [A](#a), [B](other.md#b) and [C](https://example.com/x#c).')).toEqual(['#a', 'other.md#b'])
    expect(sectionLinks('Code: `[A](#a)`\n\n```\n[B](#b)\n```\n')).toEqual([])
  })

  it.each(docs)('%s', (doc) => {
    expect(sectionLinks(fs.readFileSync(path.join(HELP_DIR, doc), 'utf8'))).toEqual([])
  })
})
