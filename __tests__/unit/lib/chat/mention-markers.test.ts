/**
 * Tests for the name-chip markers and the shared name matcher.
 */

import {
  assignMentionsToRuns,
  MENTION_CLOSE,
  MENTION_MID,
  MENTION_OPEN,
  rehypeMentionMarkers,
  splitMentionMarkers,
} from '@/lib/chat/mention-markers'
import { buildNameMatcher } from '@/lib/chat/name-mentions'

type Node = { type: string; tagName?: string; value?: string; children?: Node[] }

const el = (tagName: string, ...children: Node[]): Node => ({ type: 'element', tagName, children })
const text = (value: string): Node => ({ type: 'text', value })
const mark = (i: number, t: string) => `${MENTION_OPEN}${i}${MENTION_MID}${t}${MENTION_CLOSE}`

describe('name matcher', () => {
  const m = buildNameMatcher(['Abigail', 'Abby', 'Mrs. Sebold'])!
  const finds = (s: string) => Array.from(s.matchAll(m), hit => ({ index: hit.index, text: hit[0] }))

  it('matches whole names, case-sensitively', () => {
    expect(finds('ask Abby now')).toEqual([{ index: 4, text: 'Abby' }])
    expect(finds('abby')).toEqual([])
    expect(finds('Abbyville')).toEqual([])
    expect(finds('Ask Mrs. Sebold.').map(f => f.text)).toEqual(['Mrs. Sebold'])
  })

  it('finds every match, in order', () => {
    expect(finds('Abby, then Abigail')).toEqual([
      { index: 0, text: 'Abby' },
      { index: 11, text: 'Abigail' },
    ])
  })

  it('is null with no usable names', () => {
    expect(buildNameMatcher(['', '  ', null])).toBeNull()
  })
})

describe('rehypeMentionMarkers', () => {
  it('marks the first eligible occurrence of each mention, once', () => {
    const tree = el('root', el('p', text('Vergil and Abby; Abby again.')), el('p', text('Vergil later.')))
    rehypeMentionMarkers([{ text: 'Abby' }, { text: 'Vergil' }])(tree)
    expect(tree.children![0].children![0].value).toBe(`${mark(1, 'Vergil')} and ${mark(0, 'Abby')}; Abby again.`)
    expect(tree.children![1].children![0].value).toBe('Vergil later.')
  })

  it('skips code, emphasis and other non-block parents, taking the next eligible one', () => {
    const tree = el(
      'root',
      el('p', el('code', text('Abby')), el('em', text('Abby')), text(' then Abby')),
    )
    rehypeMentionMarkers([{ text: 'Abby' }])(tree)
    const p = tree.children![0]
    expect(p.children![0].children![0].value).toBe('Abby')
    expect(p.children![1].children![0].value).toBe('Abby')
    expect(p.children![2].value).toBe(` then ${mark(0, 'Abby')}`)
  })

  it('marks inside list items and blockquotes', () => {
    const tree = el('root', el('ul', el('li', text('Greg came'))))
    rehypeMentionMarkers([{ text: 'Greg' }])(tree)
    expect(tree.children![0].children![0].children![0].value).toBe(`${mark(0, 'Greg')} came`)
  })

  it('passes over an occurrence inside a longer name the mention carries', () => {
    const tree = el('root', el('p', text('Marie Red Cloud and Grandma Marie sat down; then Marie came in.')))
    rehypeMentionMarkers([{ text: 'Marie', longer: ['Marie Red Cloud', 'Grandma Marie'] }])(tree)
    expect(tree.children![0].children![0].value).toBe(
      `Marie Red Cloud and Grandma Marie sat down; then ${mark(0, 'Marie')} came in.`,
    )
  })

  it('marks a longer name and the shorter one beside it, each in its own place', () => {
    const tree = el('root', el('p', text('Marie Red Cloud looked at Marie.')))
    rehypeMentionMarkers([{ text: 'Marie', longer: ['Marie Red Cloud'] }, { text: 'Marie Red Cloud' }])(tree)
    expect(tree.children![0].children![0].value).toBe(`${mark(1, 'Marie Red Cloud')} looked at ${mark(0, 'Marie')}.`)
  })
})

describe('splitMentionMarkers', () => {
  it('returns plain text unchanged', () => {
    expect(splitMentionMarkers('no marks')).toEqual(['no marks'])
  })

  it('splits marked runs out', () => {
    expect(splitMentionMarkers(`"When ${mark(2, 'Abby')} scolds."`)).toEqual([
      '"When ',
      { index: 2, text: 'Abby' },
      ' scolds."',
    ])
  })
})

describe('assignMentionsToRuns', () => {
  it('gives each mention to the first prose run that names it', () => {
    const out = assignMentionsToRuns(['Hello.', null, 'Abby came. Greg too.', 'Abby again.'], [
      { text: 'Abby' },
      { text: 'Greg' },
    ])
    expect(out).toEqual([undefined, undefined, [{ text: 'Abby' }, { text: 'Greg' }], undefined])
  })

  it('does not count a run that only has the name inside a longer one', () => {
    const marie = { text: 'Marie', longer: ['Marie Red Cloud'] }
    const out = assignMentionsToRuns(['Marie Red Cloud spoke.', null, 'Marie answered.'], [marie])
    expect(out).toEqual([undefined, undefined, [marie]])
  })
})
