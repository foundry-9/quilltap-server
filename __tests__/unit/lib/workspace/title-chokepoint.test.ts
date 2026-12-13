/**
 * @jest-environment node
 *
 * The title door (docs/developer/features/complete/refactor-4-17-workspace-navigation.md
 * §5.1; "Tab titles" in docs/developer/rules/frontend.md).
 *
 *  - `document.title` is written only by `WorkspaceDocumentTitle`, from the tab
 *    in front. A view that wrote it would keep the browser's title while hidden
 *    (every workspace tab stays mounted, #471).
 *  - `openTab(…)` passes a `title:` option only from the three openers that
 *    name a standalone document before its view mounts. Every other tab is
 *    named by its kind's default and then by its view (`useTabTitle`), or by
 *    the Salon for its child tabs (`setTabTitle`).
 *  - The views §5.1 names push their title.
 */

import { readSourceFiles, stripComments, type SourceFile } from '../../../helpers/source-tree'

const ROOTS = ['lib', 'app', 'components', 'hooks']

const TITLE_WRITER = 'components/workspace/WorkspaceDocumentTitle.tsx'

const TITLED_OPENERS = [
  'components/layout/left-sidebar/sidebar-footer.tsx',
  'components/providers/qtap-link-provider.tsx',
  'lib/hooks/use-open-document-from-search.ts',
]

/** Views that name their own tab through `useTabTitle(`. */
const TITLE_PUSHERS = [
  'app/salon/[id]/SalonView.tsx',
  'app/aurora/[id]/CharacterPage.tsx',
  'components/workspace/StandaloneDocumentView.tsx',
  'components/custom-tools/WorkbenchEditor.tsx',
]

const DOCUMENT_TITLE_WRITE = /\bdocument\.title\s*=(?!=)/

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
    expect(files.length).toBeGreaterThan(2000)
    expect(files.map((f) => f.rel)).toEqual(expect.arrayContaining([TITLE_WRITER, ...TITLED_OPENERS, ...TITLE_PUSHERS]))
  })

  it('catches what it should', () => {
    expect(DOCUMENT_TITLE_WRITE.test("document.title = 'x'")).toBe(true)
    expect(DOCUMENT_TITLE_WRITE.test('if (document.title === x) {}')).toBe(false)
    const sample = (text: string) => openTabWithTitle({ rel: 'x.ts', abs: 'x.ts', text })
    expect(sample("ws.openTab('salon', { chatId }, { title: chat.title })")).toBe(true)
    expect(sample("ws.openTab(\n  'document',\n  { chatId, displayTitle: t },\n  { parentTabId },\n)")).toBe(false)
    expect(sample("openTab('settings', payload)\nconst x = { title: 'y' }")).toBe(false)
    expect(sample("workspace!.openTab('document-standalone', payload, { title })")).toBe(true)
    expect(sample("ws.openTab('document-standalone', payload, { title, focus: true })")).toBe(true)
    expect(sample("openTab('document', { displayTitle }, { parentTabId })")).toBe(false)
  })

  it('writes document.title only in WorkspaceDocumentTitle', () => {
    const writers = files.filter((f) => DOCUMENT_TITLE_WRITE.test(stripComments(f.text))).map((f) => f.rel)
    expect(writers).toEqual([TITLE_WRITER])
  })

  it('passes an openTab title only from the standalone-document openers', () => {
    const titled = files.filter(openTabWithTitle).map((f) => f.rel).sort()
    expect(titled).toEqual([...TITLED_OPENERS].sort())
  })

  it('has each entity view push its tab title', () => {
    const silent = TITLE_PUSHERS.filter((rel) => {
      const file = files.find((f) => f.rel === rel)
      return !file || !/\buseTabTitle\(/.test(stripComments(file.text))
    })
    expect(silent).toEqual([])
  })
})
