/**
 * @jest-environment node
 *
 * scripts/sync-wiki.ts: the one-way mirror of the developer guides into the
 * GitHub wiki. Links must survive the wiki's flat namespace, code must be
 * left as written, and the sync must only ever touch pages it owns.
 */

import fs from 'fs'
import os from 'os'
import path from 'path'

import {
  HOME_PAGE,
  MIRROR_MARKER,
  REPO_URL,
  FEATURES_COMPLETE_SECTION,
  FEATURES_SECTION,
  WIKI_PAGES,
  allWikiPages,
  featurePages,
  renderPage,
  renderSidebar,
  rewriteLinks,
  specTitle,
  syncWiki,
  type WikiPage,
} from '../../../scripts/sync-wiki'

const ROOT = path.resolve(__dirname, '..', '..', '..')

const PAGES: WikiPage[] = [
  { source: 'docs/developer/A_GUIDE.md', page: 'A-Guide', title: 'A guide', section: 'Plugins' },
  { source: 'docs/developer/rules/B.md', page: 'B', title: 'B', section: 'Themes' },
]
const SRC = 'docs/developer/A_GUIDE.md'

describe('rewriteLinks', () => {
  it('points a link to a mirrored page at the wiki page, keeping its anchor', () => {
    expect(rewriteLinks('See [B](rules/B.md#setup).', SRC, PAGES)).toBe('See [B](B#setup).')
    expect(rewriteLinks('See [me](./A_GUIDE.md).', SRC, PAGES)).toBe('See [me](A-Guide).')
  })

  it('points a link to anything else in the repository at GitHub', () => {
    expect(rewriteLinks('[sdk](../../packages/plugin-sdk/README.md)', SRC, PAGES)).toBe(
      `[sdk](${REPO_URL}/blob/main/packages/plugin-sdk/README.md)`,
    )
    expect(rewriteLinks('[specs](features/)', SRC, PAGES)).toBe(`[specs](${REPO_URL}/tree/main/docs/developer/features)`)
    expect(rewriteLinks('[root](/CLAUDE.md#rules)', SRC, PAGES)).toBe(`[root](${REPO_URL}/blob/main/CLAUDE.md#rules)`)
  })

  it('serves images raw so they still display', () => {
    expect(rewriteLinks('![logo](images/a.png "Logo")', SRC, PAGES)).toBe(
      `![logo](${REPO_URL}/raw/main/docs/developer/images/a.png "Logo")`,
    )
  })

  it('leaves URLs, same-page anchors and paths outside the repository alone', () => {
    const text = '[x](https://example.com/a.md) [y](#below) [z](mailto:a@b.c) [w](../../../elsewhere.md)'
    expect(rewriteLinks(text, SRC, PAGES)).toBe(text)
  })

  it('rewrites reference definitions', () => {
    expect(rewriteLinks('[b]: rules/B.md', SRC, PAGES)).toBe('[b]: B')
  })

  it('leaves fenced code blocks and inline code exactly as written', () => {
    const text = ['```md', '[b](rules/B.md)', '```', 'Write `[b](rules/B.md)` like [b](rules/B.md).'].join('\n')
    expect(rewriteLinks(text, SRC, PAGES)).toBe(
      ['```md', '[b](rules/B.md)', '```', 'Write `[b](rules/B.md)` like [b](B).'].join('\n'),
    )
  })

  it('rewrites a link whose text is inline code', () => {
    expect(rewriteLinks('Read [`B.md`](rules/B.md) and ``[`x`](rules/B.md)``.', SRC, PAGES)).toBe(
      'Read [`B.md`](B) and ``[`x`](rules/B.md)``.',
    )
  })

  it('handles link text that contains brackets', () => {
    expect(rewriteLinks('[the [B] page](rules/B.md)', SRC, PAGES)).toBe('[the [B] page](B)')
  })
})

describe('renderPage and renderSidebar', () => {
  it('starts every mirrored page with the marker and an edit-it-there banner', () => {
    const out = renderPage('# A\n\nBody.\n\n\n', PAGES[0], PAGES)
    expect(out.startsWith(`${MIRROR_MARKER}: ${SRC} -->\n> This page is mirrored from`)).toBe(true)
    expect(out.endsWith('Body.\n')).toBe(true)
  })

  it('lists Home and then each section in order', () => {
    expect(renderSidebar(PAGES)).toBe(
      [`${MIRROR_MARKER}: sidebar -->`, '[Home](Home)', '', '**Plugins**', '', '- [A guide](A-Guide)', '', '**Themes**', '', '- [B](B)', ''].join('\n'),
    )
  })

  it('does not list a mirrored Home page under a section', () => {
    const home: WikiPage = { source: 'docs/developer/README.md', page: HOME_PAGE, title: 'Home', section: 'Home' }
    expect(renderSidebar([home, ...PAGES])).toBe(renderSidebar(PAGES))
  })
})

describe('the Home page', () => {
  it('is mirrored from docs/developer/README.md', () => {
    expect(WIKI_PAGES.find((p) => p.page === HOME_PAGE)?.source).toBe('docs/developer/README.md')
  })
})

describe('syncWiki', () => {
  let repo: string
  let wiki: string

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-wiki-repo-'))
    wiki = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-wiki-wiki-'))
    fs.mkdirSync(path.join(repo, 'docs/developer/rules'), { recursive: true })
    fs.writeFileSync(path.join(repo, SRC), '# A\n\n[B](rules/B.md)\n')
    fs.writeFileSync(path.join(repo, 'docs/developer/rules/B.md'), '# B\n')
  })

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true })
    fs.rmSync(wiki, { recursive: true, force: true })
  })

  it('writes the pages and a sidebar, and leaves hand-written pages alone', () => {
    fs.writeFileSync(path.join(wiki, 'Home.md'), 'Welcome!\n')
    syncWiki(repo, wiki, PAGES)
    expect(fs.readFileSync(path.join(wiki, 'A-Guide.md'), 'utf8')).toContain('[B](B)')
    expect(fs.existsSync(path.join(wiki, 'B.md'))).toBe(true)
    expect(fs.readFileSync(path.join(wiki, '_Sidebar.md'), 'utf8')).toBe(renderSidebar(PAGES))
    expect(fs.readFileSync(path.join(wiki, 'Home.md'), 'utf8')).toBe('Welcome!\n')
  })

  it('removes a mirrored page that is no longer listed, but no other page', () => {
    fs.writeFileSync(path.join(wiki, 'Old.md'), `${MIRROR_MARKER}: docs/developer/OLD.md -->\nOld.\n`)
    fs.writeFileSync(path.join(wiki, 'Notes.md'), 'Mine.\n')
    syncWiki(repo, wiki, PAGES)
    expect(fs.existsSync(path.join(wiki, 'Old.md'))).toBe(false)
    expect(fs.existsSync(path.join(wiki, 'Notes.md'))).toBe(true)
  })

  it('leaves a hand-written sidebar alone', () => {
    fs.writeFileSync(path.join(wiki, '_Sidebar.md'), 'My sidebar\n')
    syncWiki(repo, wiki, PAGES)
    expect(fs.readFileSync(path.join(wiki, '_Sidebar.md'), 'utf8')).toBe('My sidebar\n')
  })

  it('refuses two entries with the same page name', () => {
    expect(() => syncWiki(repo, wiki, [PAGES[0], { ...PAGES[1], page: 'A-Guide' }])).toThrow(/same page name/)
  })
})

describe('WIKI_PAGES', () => {
  it('names only files that exist, each under its own page name', () => {
    for (const page of WIKI_PAGES) expect(fs.existsSync(path.join(ROOT, page.source))).toBe(true)
    expect(new Set(WIKI_PAGES.map((p) => p.page)).size).toBe(WIKI_PAGES.length)
  })
})

describe('featurePages', () => {
  let repo: string

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-wiki-features-'))
    fs.mkdirSync(path.join(repo, 'docs/developer/features/complete'), { recursive: true })
    const write = (rel: string, body: string) => fs.writeFileSync(path.join(repo, 'docs/developer/features', rel), body)
    write('ROADMAP.md', '# Quilltap Roadmap\n')
    write('zebra.md', '# Feature: Zebra crossings\n')
    write('apple.md', 'No heading here.\n')
    write('notes.txt', 'Not markdown.\n')
    write('complete/done.md', '# Feature: The `done` thing\n\n[open](../apple.md)\n')
  })

  afterEach(() => fs.rmSync(repo, { recursive: true, force: true }))

  it('lists the roadmap first, then open specs, then finished ones, by file name', () => {
    expect(featurePages(repo)).toEqual([
      { source: 'docs/developer/features/ROADMAP.md', page: 'Roadmap', title: 'Roadmap', section: FEATURES_SECTION },
      { source: 'docs/developer/features/apple.md', page: 'Feature-apple', title: 'apple', section: FEATURES_SECTION },
      { source: 'docs/developer/features/zebra.md', page: 'Feature-zebra', title: 'Zebra crossings', section: FEATURES_SECTION },
      {
        source: 'docs/developer/features/complete/done.md',
        page: 'Feature-done',
        title: 'The done thing',
        section: FEATURES_COMPLETE_SECTION,
      },
    ])
  })

  it('links one spec to another as wiki pages', () => {
    const pages = featurePages(repo)
    const done = pages.find((p) => p.page === 'Feature-done')!
    expect(renderPage('[open](../apple.md)', done, pages)).toContain('[open](Feature-apple)')
  })

  it('finds nothing when the folder is missing', () => {
    expect(featurePages(os.tmpdir() + '/no-such-repo-' + Date.now())).toEqual([])
  })
})

describe('specTitle', () => {
  it('takes the first heading, without a Feature: prefix', () => {
    expect(specTitle('Intro\n# Feature: Disguises\n## Later\n', 'x')).toBe('Disguises')
    expect(specTitle('## Only a subheading\n', 'fallback')).toBe('fallback')
  })
})

describe('allWikiPages', () => {
  it('adds every spec in this repository, each under its own page name', () => {
    const pages = allWikiPages(ROOT)
    expect(pages.length).toBeGreaterThan(WIKI_PAGES.length)
    expect(pages.some((p) => p.source === 'docs/developer/features/ROADMAP.md')).toBe(true)
    expect(new Set(pages.map((p) => p.page)).size).toBe(pages.length)
  })
})
