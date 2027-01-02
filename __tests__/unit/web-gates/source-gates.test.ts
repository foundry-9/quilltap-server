/**
 * The Angular app's source gates (5.0 port, spec 2 §5.8), each run on the
 * tree and each shown failing on a planted violation:
 *
 *  - Browser-safe imports. Nothing under `web/src/` reaches, along the imports
 *    the compiler emits, a module that imports a Node built-in, the database,
 *    a repository, a plugin registry or React. The Angular build fails on the
 *    first of these too; this names the chain.
 *  - No twin. No file under `web/src/` exports the same function names as a
 *    `lib/` module (three or more in common): `lib/` is imported, not copied.
 *  - No component styles. No `styles`, `styleUrl`, `styleUrls` or
 *    `templateUrl` on a component (D13).
 *  - One reader each of `window.quilltap`, the document title and
 *    `localStorage`, and one writer of the address bar. The title and the
 *    address are looked for in `lib/` too.
 *
 * The pure parts are in `__tests__/helpers/web-source-gates.ts`.
 */

import fs from 'node:fs'
import path from 'node:path'

import { RESOLVE_EXTENSIONS } from '../../helpers/import-graph'
import { listSourceFiles, readSourceFiles, REPO_ROOT } from '../../helpers/source-tree'
import {
  browserUnsafeChains,
  componentStyleFindings,
  describeChain,
  exportedFunctionNames,
  findTwins,
  forbiddenFile,
  forbiddenPackage,
  ONE_READERS,
  oneReaderFindings,
  TWIN_THRESHOLD,
} from '../../helpers/web-source-gates'

const WEB_ROOT = 'web/src'
const webFiles = readSourceFiles({ roots: [WEB_ROOT], extensions: ['.ts'] })
const libFiles = readSourceFiles({ roots: ['lib'] })

/** Twins that are not copies, each with its reason. */
const TWIN_ALLOWLIST: Record<string, string> = {}

describe('the Angular app is walked', () => {
  it('finds its source files, specs aside', () => {
    const rels = webFiles.map((file) => file.rel)
    expect(rels).toEqual(expect.arrayContaining(['web/src/main.ts', 'web/src/app/app.ts']))
    expect(rels.filter((rel) => rel.endsWith('.spec.ts'))).toEqual([])
  })
})

describe('browser-safe imports', () => {
  const known = new Set(listSourceFiles({ roots: ['lib', 'web', 'types', 'packages/plugin-sdk/src'], extensions: RESOLVE_EXTENSIONS }))
  const read = (rel: string) => {
    try {
      return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    } catch {
      return null
    }
  }

  it('nothing under web/src/ reaches a module a browser cannot load', () => {
    const found = browserUnsafeChains(
      webFiles.map((file) => file.rel),
      known,
      read,
    )
    expect(found.map(describeChain)).toEqual([])
  })

  it('the settings schemas can be loaded in a browser', () => {
    // The settings cards parse and type their values with them.
    const found = browserUnsafeChains(['lib/schemas/settings.types.ts'], known, read)
    expect(found.map(describeChain)).toEqual([])
  })

  it('follows what the app imports from lib/', () => {
    // The workspace's footer reads the version through the shared fetcher: if that
    // edge were not followed, the gate would be looking at web/ alone.
    const reached = new Set<string>()
    browserUnsafeChains(['web/src/app/workspace/footer.ts'], known, (rel) => {
      reached.add(rel)
      return read(rel)
    })
    expect([...reached]).toEqual(expect.arrayContaining(['lib/query/fetcher.ts', 'lib/query/keys.ts']))
  })

  describe('on planted modules', () => {
    const files: Record<string, string> = {
      'web/src/app/start.ts': "import { helper } from '@/lib/planted/helper'\nimport type { Row } from '@/lib/planted/rows'\nexport const x = helper()\nexport type R = Row\n",
      'lib/planted/helper.ts': "import { deep } from './deep'\nexport const helper = () => deep()\n",
      'lib/planted/deep.ts': "import fs from 'node:fs'\nexport const deep = () => fs.existsSync('/')\n",
      'lib/planted/rows.ts': "import Database from 'better-sqlite3'\nexport interface Row { db: Database.Database }\n",
      'web/src/app/lazy.ts': "export const load = () => import('@web/panel')\n",
      'web/src/app/panel.ts': "import { useState } from 'react'\nexport const panel = useState\n",
      'web/src/app/repo.ts': "import { rows } from '@/lib/repositories/planted'\nexport const r = rows\n",
      'lib/repositories/planted.ts': 'export const rows = []\n',
      'web/src/app/widget.ts': "import { Thing } from '@/lib/profiles/routes/planted'\nexport const w = Thing\n",
      'lib/profiles/routes/planted.ts': 'export const Thing = () => null\n',
      'web/src/app/clean.ts': "import { pure } from '@/lib/planted/pure'\nexport const c = pure\n",
      'lib/planted/pure.ts': 'export const pure = 1\n',
    }
    const plantedKnown = new Set(Object.keys(files))
    const chains = (start: string) => browserUnsafeChains([start], plantedKnown, (rel) => files[rel] ?? null)

    it('names the chain to a Node built-in two modules away', () => {
      expect(chains('web/src/app/start.ts')).toEqual([
        { chain: ['web/src/app/start.ts', 'lib/planted/helper.ts', 'lib/planted/deep.ts'], reach: "'node:fs' (a Node built-in)" },
      ])
    })

    it('does not follow a type-only import: the bundler erases it', () => {
      expect(chains('web/src/app/start.ts').some((found) => found.chain.includes('lib/planted/rows.ts'))).toBe(false)
    })

    it('follows a lazy import and the @web alias, to React', () => {
      expect(chains('web/src/app/lazy.ts')).toEqual([{ chain: ['web/src/app/lazy.ts', 'web/src/app/panel.ts'], reach: "'react' (React)" }])
    })

    it('fails on a repository and on the profile routes', () => {
      expect(chains('web/src/app/repo.ts').map((found) => found.reach)).toEqual(['lib/repositories/planted.ts (a repository)'])
      expect(chains('web/src/app/widget.ts').map((found) => found.reach)).toEqual(['lib/profiles/routes/planted.ts (the profile routes, which read the plugin registries)'])
    })

    it('passes a pure module', () => {
      expect(chains('web/src/app/clean.ts')).toEqual([])
    })
  })

  it('knows what a browser cannot load', () => {
    expect(forbiddenPackage('node:path')).toBe('a Node built-in')
    expect(forbiddenPackage('fs/promises')).toBe('a Node built-in')
    expect(forbiddenPackage('better-sqlite3')).toBe('the database driver')
    expect(forbiddenPackage('@tanstack/react-query')).toBe('React')
    expect(forbiddenPackage('react-dom/client')).toBe('React')
    expect(forbiddenPackage('@tanstack/angular-query')).toBeNull()
    expect(forbiddenPackage('@tanstack/query-core')).toBeNull()
    expect(forbiddenPackage('zod')).toBeNull()
    expect(forbiddenFile('lib/database/manager.ts')).toBe('the database')
    expect(forbiddenFile('lib/plugins/provider-registry.ts')).toBe('a plugin registry')
    expect(forbiddenFile('lib/query/keys.ts')).toBeNull()
  })
})

describe('no twin of a lib/ module', () => {
  it('no file under web/src/ shares its exported function names with a lib/ module', () => {
    const twins = findTwins(webFiles, libFiles).filter((twin) => !(`${twin.web} ~ ${twin.lib}` in TWIN_ALLOWLIST))
    expect(twins.map((twin) => `${twin.web} exports ${twin.shared.join(', ')}, as ${twin.lib} does: import it from @/lib instead`)).toEqual([])
  })

  it('lists no allowlisted pair that is no longer one', () => {
    const present = new Set(findTwins(webFiles, libFiles).map((twin) => `${twin.web} ~ ${twin.lib}`))
    expect(Object.keys(TWIN_ALLOWLIST).filter((key) => !present.has(key))).toEqual([])
  })

  it('reads lib/ exports', () => {
    const fetcher = libFiles.find((file) => file.rel === 'lib/query/fetcher.ts')
    expect(fetcher && exportedFunctionNames(fetcher.text)).toEqual(expect.arrayContaining(['apiFetch', 'apiErrorMessage']))
  })

  it('catches a copied file, and lets a file that shares fewer names through', () => {
    const lib = [{ rel: 'lib/workspace/reducer.ts', text: 'export function openTab() {}\nexport function closeTab() {}\nexport const moveTab = (a: number) => a\nexport function splitPane() {}\n' }]
    const copy = { rel: 'web/src/app/workspace/reducer.ts', text: 'export function openTab() {}\nexport const closeTab = () => {}\nexport async function moveTab() {}\n' }
    const near = { rel: 'web/src/app/workspace/tabs.ts', text: 'export function openTab() {}\nexport function closeTab() {}\nexport function injectTabs() {}\n' }
    expect(TWIN_THRESHOLD).toBe(3)
    expect(findTwins([copy, near], lib)).toEqual([{ web: copy.rel, lib: 'lib/workspace/reducer.ts', shared: ['closeTab', 'moveTab', 'openTab'] }])
  })
})

describe('no component styles', () => {
  it('no component under web/src/ has styles, styleUrl, styleUrls or templateUrl', () => {
    expect(componentStyleFindings(webFiles)).toEqual([])
  })

  it.each(['styles: [`:host { display: block }`]', "styleUrl: './planted.css'", "styleUrls: ['./planted.css']", "templateUrl: './planted.html'"])(
    'catches a planted %s',
    (property) => {
      const text = `@Component({\n  selector: 'qt-planted',\n  template: '<p>hi</p>',\n  ${property},\n})\nexport class Planted {}\n`
      expect(componentStyleFindings([{ rel: 'web/src/app/planted.ts', text }])).toEqual([
        `web/src/app/planted.ts:1 Planted has \`${property.split(':')[0]}\``,
      ])
    },
  )

  it('is not fooled by the word in a comment or an object of another kind', () => {
    const text = "// styles: none here\nconst chart = { styles: ['a'] }\n@Component({ selector: 'qt-ok', template: '<p>hi</p>' })\nexport class Ok {}\n"
    expect(componentStyleFindings([{ rel: 'web/src/app/ok.ts', text }])).toEqual([])
  })
})

describe.each(ONE_READERS)('one reader of $what', (reader) => {
  it(`nothing under web/src/${reader.readsLib ? ' or lib/' : ''} reads it but its one file`, () => {
    expect(oneReaderFindings(reader, reader.readsLib ? [...webFiles, ...libFiles] : webFiles).map((line) => `${line}\n    ${reader.instead}`)).toEqual([])
  })

  it('its one file still reads it', () => {
    const own = webFiles.filter((file) => file.rel.split('/').pop() === reader.allowedName)
    expect(own).toHaveLength(1)
    // Under another name it has no exemption, so its reads are found.
    expect(oneReaderFindings(reader, [{ rel: 'web/src/app/own.ts', text: own[0].text }])).not.toEqual([])
  })

  const planted: Record<string, string[]> = {
    'shell-bridge.service.ts': ['const bridge = window.quilltap', "if (window['quilltap']) go()", 'const b = (window as unknown as Shell).quilltap', 'globalThis.quilltap?.share(x)'],
    'document-title.service.ts': ["document.title = 'Home'", "this.document.title = name", "window.document.title = 'x'", 'this.title.setTitle(name)', "import { Title } from '@angular/platform-browser'"],
    'persistent-state.ts': ["localStorage.setItem('k', 'v')", "const v = window.localStorage.getItem('k')", "sessionStorage.removeItem('k')"],
    'workspace-address.ts': ["window.history.replaceState(null, '', '/workspace?open=home')", "history.pushState({}, '', href)"],
  }

  it.each(planted[reader.allowedName])('catches a planted read: %s', (line) => {
    const elsewhere = [{ rel: 'web/src/app/surfaces/home/view.ts', text: `export function f() {\n  ${line}\n}\n` }]
    expect(oneReaderFindings(reader, elsewhere)).toEqual([`web/src/app/surfaces/home/view.ts:2: ${line}`])
  })

  it('exempts no file of that name under lib/', () => {
    const line = planted[reader.allowedName][0]
    expect(oneReaderFindings(reader, [{ rel: `lib/ui/${reader.allowedName}`, text: `${line}\n` }])).toEqual([`lib/ui/${reader.allowedName}:1: ${line}`])
  })

  it('allows it in its own file, ignores a comment, and refuses a second file of that name', () => {
    const line = planted[reader.allowedName][0]
    const own = { rel: `web/src/app/workspace/${reader.allowedName}`, text: `${line}\n` }
    expect(oneReaderFindings(reader, [own, { rel: 'web/src/app/x.ts', text: `// ${line}\n` }])).toEqual([])
    expect(oneReaderFindings(reader, [own, { rel: `web/src/app/ui/${reader.allowedName}`, text: 'export {}\n' }])).toHaveLength(1)
  })
})
