/**
 * @jest-environment node
 *
 * #645: scripts/check-modal-shell.mjs's portal rule. Inside the workspace a
 * dialog portals into the pane that opened it, through the shells' door; a
 * file that calls `createPortal(…, document.body)` itself fails unless
 * BODY_PORTAL_ALLOWLIST names it, and an entry that no longer portals to the
 * body fails as stale. The repository itself passes.
 *
 * The script is an ES module that reads import.meta.url, so it is loaded in a
 * plain Node child, the way npm runs it, rather than through Jest's transform.
 */
import { spawnSync } from 'child_process'
import { readFileSync } from 'fs'
import { join, resolve } from 'path'
import { pathToFileURL } from 'url'

const REPO_ROOT = resolve(__dirname, '../../..')
const SCRIPT = join(REPO_ROOT, 'scripts/check-modal-shell.mjs')
const SCRIPT_URL = pathToFileURL(SCRIPT).href

interface Outcome {
  violations: Array<{ file: string; line: number }>
  stale: string[]
}

/** Runs the pure rule over in-memory files, against the real allowlist or a given one. */
function check(files: Record<string, string>, allowlist?: string[]): Outcome {
  const program = `
    import { findBodyPortalViolations, BODY_PORTAL_ALLOWLIST } from ${JSON.stringify(SCRIPT_URL)}
    let input = ''
    for await (const chunk of process.stdin) input += chunk
    const { files, allowlist } = JSON.parse(input)
    const list = allowlist ? new Map(allowlist.map((f) => [f, 'test'])) : BODY_PORTAL_ALLOWLIST
    const result = findBodyPortalViolations(Object.keys(files), (f) => files[f], list)
    process.stdout.write(JSON.stringify(result))
  `
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', program], {
    cwd: REPO_ROOT,
    input: JSON.stringify({ files, allowlist }),
    encoding: 'utf8',
  })
  if (result.status !== 0) throw new Error(`child failed: ${result.stderr}`)
  return JSON.parse(result.stdout) as Outcome
}

const BODY_PORTAL = [
  "import { createPortal } from 'react-dom'",
  'export function Popup() {',
  '  return createPortal(',
  '    <div className="qt-dialog-overlay">hi</div>,',
  '    document.body',
  '  )',
  '}',
].join('\n')

const HOST_PORTAL = [
  "import { createPortal } from 'react-dom'",
  'export function Pane({ node }) {',
  '  return createPortal(<div>pane</div>, node)',
  '}',
].join('\n')

describe('check-modal-shell portal rule (#645)', () => {
  it('fails a new createPortal(…, document.body) outside the allowlist, by line', () => {
    const out = check({ 'components/chat/NewPopup.tsx': BODY_PORTAL }, [])
    expect(out.violations).toEqual([{ file: 'components/chat/NewPopup.tsx', line: 3 }])
  })

  it('also catches the one-line form and a keyed portal', () => {
    const oneLine = "const x = createPortal(<Menu />, document.body)\nconst y = createPortal(<Item />, document.body, 'k')"
    const out = check({ 'app/x/Menus.tsx': oneLine }, [])
    expect(out.violations).toEqual([
      { file: 'app/x/Menus.tsx', line: 1 },
      { file: 'app/x/Menus.tsx', line: 2 },
    ])
  })

  it('catches document.body!, parenthesised or cast', () => {
    const forms = [
      'createPortal(<A />, document.body!)',
      'createPortal(<B />, (document.body))',
      'createPortal(<C />, document.body as HTMLElement)',
    ].join('\n')
    const out = check({ 'components/x/Forms.tsx': forms }, [])
    expect(out.violations.map((v) => v.line)).toEqual([1, 2, 3])
  })

  it('reads each call on its own: a later, unrelated document.body) is not a portal', () => {
    const source = [
      'const a = createPortal(<Pane />, node)',
      'const width = measure(document.body)',
      "const b = createPortal(<p>Don't (really)</p>, host)",
      'focusInto(document.body)',
    ].join('\n')
    const out = check({ 'components/x/Mixed.tsx': source }, [])
    expect(out).toEqual({ violations: [], stale: [] })
  })

  it('lets a portal into another container through', () => {
    const out = check({ 'components/chat/Pane.tsx': HOST_PORTAL }, [])
    expect(out).toEqual({ violations: [], stale: [] })
  })

  it('lets an allowlisted file portal to the body, and fails an entry that no longer does', () => {
    const out = check(
      { 'components/ui/Viewer.tsx': BODY_PORTAL, 'components/ui/Gone.tsx': HOST_PORTAL },
      ['components/ui/Viewer.tsx', 'components/ui/Gone.tsx', 'components/ui/Missing.tsx'],
    )
    expect(out.violations).toEqual([])
    expect(out.stale.sort()).toEqual(['components/ui/Gone.tsx', 'components/ui/Missing.tsx'])
  })

  it('the shells no longer portal to the body themselves', () => {
    const read = (file: string) => readFileSync(join(REPO_ROOT, file), 'utf8')
    const out = check(
      {
        'components/ui/BaseModal.tsx': read('components/ui/BaseModal.tsx'),
        'components/ui/SlideOverPanel.tsx': read('components/ui/SlideOverPanel.tsx'),
      },
    )
    expect(out.violations).toEqual([])
  })

  it('passes on the repository as it stands', () => {
    const result = spawnSync(process.execPath, [SCRIPT], { cwd: REPO_ROOT, encoding: 'utf8' })
    expect(result.stderr).toBe('')
    expect(result.status).toBe(0)
  })
})
