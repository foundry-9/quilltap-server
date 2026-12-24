/**
 * The title door (docs/developer/features/complete/refactor-4-17-workspace-navigation.md
 * §5.1; "Tab titles" in docs/developer/rules/frontend.md).
 *
 *  - `openTab(…)` passes a `title:` option only from the three openers that
 *    name a standalone document before its view mounts. Every other tab is
 *    named by its kind's default and then by its view (`tabTitle()`), or by
 *    the Salon for its child tabs (`setTabTitle`).
 *  - The views §5.1 names push their title.
 *
 * That one file writes the browser's title is held by
 * `__tests__/unit/web-gates/source-gates.test.ts`.
 */

import { readSourceFiles, stripComments, type SourceFile } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'web/src']

const TITLED_OPENERS = [
  'web/src/app/surfaces/qtap-links/qtap-links.ts',
  'web/src/app/workspace/nav-rail.service.ts',
  'web/src/app/workspace/search/open-document-from-search.ts',
]

/** Views that name their own tab through `tabTitle(`. */
const TITLE_PUSHERS = [
  'web/src/app/surfaces/salon/view.ts',
  'web/src/app/surfaces/character/character-page.ts',
  'web/src/app/surfaces/document-standalone/standalone-document-view.ts',
  'web/src/app/surfaces/custom-tools/workbench-editor.ts',
]

/** The argument text of every `openTab(` call in `text`, by bracket matching. */
function openTabCalls(text: string): string[] {
  const calls: string[] = []
  const re = /\bopenTab\s*\(/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    let depth = 1
    let i = m.index + m[0].length
    const start = i
    for (; i < text.length && depth > 0; i++) {
      const c = text[i]
      if (c === '(' || c === '{' || c === '[') depth++
      else if (c === ')' || c === '}' || c === ']') depth--
    }
    calls.push(text.slice(start, i - 1))
  }
  return calls
}

/** A `title` key in an options object: `title: x`, or the shorthand `{ title }`. */
const TITLE_OPTION = /(^|[^\w$.])title\s*[:,}]/

function openTabWithTitle(file: SourceFile): boolean {
  return openTabCalls(stripComments(file.text)).some((args) => TITLE_OPTION.test(args))
}

let files: SourceFile[]

beforeAll(() => {
  files = readSourceFiles({ roots: ROOTS })
})

describe('the title door', () => {
  it('scans the tree', () => {
    expect(files.length).toBeGreaterThan(1000)
    expect(files.map((f) => f.rel)).toEqual(expect.arrayContaining([...TITLED_OPENERS, ...TITLE_PUSHERS]))
  })

  it('catches what it should', () => {
    const sample = (text: string) => openTabWithTitle({ rel: 'x.ts', abs: 'x.ts', text })
    expect(sample("ws.openTab('salon', { chatId }, { title: chat.title })")).toBe(true)
    expect(sample("ws.openTab(\n  'document',\n  { chatId, displayTitle: t },\n  { parentTabId },\n)")).toBe(false)
    expect(sample("openTab('settings', payload)\nconst x = { title: 'y' }")).toBe(false)
    expect(sample("workspace!.openTab('document-standalone', payload, { title })")).toBe(true)
    expect(sample("ws.openTab('document-standalone', payload, { title, focus: true })")).toBe(true)
    expect(sample("openTab('document', { displayTitle }, { parentTabId })")).toBe(false)
  })

  it('passes an openTab title only from the standalone-document openers', () => {
    const titled = files.filter(openTabWithTitle).map((f) => f.rel).sort()
    expect(titled).toEqual([...TITLED_OPENERS].sort())
  })

  it('has each entity view push its tab title', () => {
    const silent = TITLE_PUSHERS.filter((rel) => {
      const file = files.find((f) => f.rel === rel)
      return !file || !/\btabTitle\(/.test(stripComments(file.text))
    })
    expect(silent).toEqual([])
  })
})
