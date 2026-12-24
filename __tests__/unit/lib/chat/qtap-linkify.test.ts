/**
 * Bare qtap:// addresses become markdown links; addresses in code, in angle
 * brackets or already the target of a link are left alone.
 */

import { linkifyBareQtapUris } from '@/lib/chat/qtap-linkify'

const URI = 'qtap://vault/notes/plan.md'
const LINK = `[${URI}](${URI})`

describe('linkifyBareQtapUris', () => {
  it('links every bare address', () => {
    expect(linkifyBareQtapUris(`See ${URI} and qtap://vault/b.md today`)).toBe(
      `See ${LINK} and [qtap://vault/b.md](qtap://vault/b.md) today`,
    )
  })

  it('ends the address at a bracket', () => {
    expect(linkifyBareQtapUris(`(${URI})`)).toBe(`(${LINK})`)
  })

  it.each([
    ['inline code', `run \`cat ${URI}\` now`],
    ['a fenced block', `\`\`\`\n${URI}\n\`\`\``],
    ['a fenced block with code marks inside', `\`\`\`\n\`x\`\n${URI}\n\`\`\``],
    ['a link target', `[the plan](${URI})`],
    ['a link labelled with an address', LINK],
    ['a link with an address among its words', `[see ${URI} here](${URI})`],
    ['a bare scheme', 'write qtap://... yourself'],
    ['an autolink', `<${URI}>`],
    ['other addresses', 'https://example.com/a'],
  ])('leaves %s alone', (_what, text) => {
    expect(linkifyBareQtapUris(text)).toBe(text)
  })

  it('gives its own output back unchanged', () => {
    const once = linkifyBareQtapUris(`See ${URI}, then [a note] at ${URI}.`)
    expect(once).toBe(`See ${LINK}, then [a note] at ${LINK}.`)
    expect(linkifyBareQtapUris(once)).toBe(once)
  })

  it.each([
    [`Read ${URI}.`, `Read ${LINK}.`],
    [`${URI}, and then?`, `${LINK}, and then?`],
    [`"${URI}"!`, `"${LINK}"!`],
    [`**${URI}**`, `**${LINK}**`],
  ])('leaves the marks after an address out of it: %s', (text, linked) => {
    expect(linkifyBareQtapUris(text)).toBe(linked)
  })

  it('still links an address outside the code beside it', () => {
    expect(linkifyBareQtapUris(`\`${URI}\` then ${URI}`)).toBe(`\`${URI}\` then ${LINK}`)
  })

  it('returns empty text as it is', () => {
    expect(linkifyBareQtapUris('')).toBe('')
  })
})
