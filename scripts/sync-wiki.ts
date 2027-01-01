/**
 * Mirrors a chosen set of developer guides from docs/developer/ into a checkout
 * of the GitHub wiki (`quilltap-server.wiki.git`).
 *
 * The repository is the source of truth; the wiki is a one-way copy that the
 * `wiki-sync` workflow refreshes on every push to main that touches a mirrored
 * page. Each mirrored page carries MIRROR_MARKER and a banner saying where to
 * edit it, so a page edited on the wiki is overwritten by the next sync.
 *
 * What the sync owns in the wiki checkout:
 *   - every page in WIKI_PAGES, rewritten so links survive the wiki's flat
 *     namespace (see rewriteLinks);
 *   - any page carrying MIRROR_MARKER that WIKI_PAGES no longer lists, which
 *     it deletes;
 *   - `_Sidebar.md`, but only while it carries MIRROR_MARKER (or is absent) —
 *     a hand-written sidebar is left alone.
 * Every other wiki page belongs to whoever wrote it. Besides WIKI_PAGES, every
 * spec under docs/developer/features/ is mirrored (see featurePages), found
 * by walking the folder rather than listed by hand. The wiki's Home page is
 * mirrored from docs/developer/README.md (the WIKI_PAGES entry whose page is
 * HOME_PAGE); the sidebar links it first rather than under a section.
 *
 * Usage: tsx scripts/sync-wiki.ts <wiki-checkout-dir>
 * The script only writes files; the workflow commits and pushes.
 */

import fs from 'fs'
import path from 'path'

export const REPO_URL = 'https://github.com/foundry-9/quilltap-server'
export const MIRROR_MARKER = '<!-- quilltap-wiki-mirror'
/** The wiki's landing page, which the sidebar always lists first. */
export const HOME_PAGE = 'Home'

export interface WikiPage {
  /** Repository path of the source file, posix separators. */
  source: string
  /** Wiki page name: the file name without `.md`, which is also its URL. */
  page: string
  /** Title shown in the sidebar. */
  title: string
  /** Sidebar section. */
  section: string
}

/** The mirrored pages, in sidebar order. Add a guide here to publish it. */
export const WIKI_PAGES: WikiPage[] = [
  { source: 'docs/developer/README.md', page: HOME_PAGE, title: 'Home', section: 'Home' },
  { source: 'docs/developer/DEVELOPMENT.md', page: 'Development', title: 'Development', section: 'Contributing' },
  { source: 'docs/developer/TESTING_GUIDE.md', page: 'Testing-Guide', title: 'Testing guide', section: 'Contributing' },
  { source: 'docs/developer/GLOSSARY.md', page: 'Glossary', title: 'Glossary', section: 'Contributing' },
  { source: 'docs/developer/PLUGIN_MANIFEST.md', page: 'Plugin-Manifest', title: 'Plugin manifest', section: 'Plugins' },
  { source: 'docs/developer/PLUGIN_INITIALIZATION.md', page: 'Plugin-Initialization', title: 'Plugin initialization', section: 'Plugins' },
  { source: 'docs/developer/PROVIDER_PLUGIN_DEVELOPMENT.md', page: 'Provider-Plugin-Development', title: 'Provider plugins', section: 'Plugins' },
  { source: 'docs/developer/TOOL_PLUGIN_DEVELOPMENT.md', page: 'Tool-Plugin-Development', title: 'Tool plugins', section: 'Plugins' },
  { source: 'docs/developer/SEARCH_PLUGIN_DEVELOPMENT.md', page: 'Search-Plugin-Development', title: 'Search plugins', section: 'Plugins' },
  { source: 'docs/developer/SYSTEM_PROMPT_PLUGIN_DEVELOPMENT.md', page: 'System-Prompt-Plugin-Development', title: 'System prompt plugins', section: 'Plugins' },
  { source: 'docs/developer/THEME_DEVELOPMENT.md', page: 'Theme-Development', title: 'Theme development', section: 'Themes' },
  { source: 'docs/developer/THEME_TOKENS.md', page: 'Theme-Tokens', title: 'Theme tokens', section: 'Themes' },
  { source: 'docs/developer/THEME_HOOKS.md', page: 'Theme-Hooks', title: 'Theme hooks', section: 'Themes' },
  { source: 'docs/developer/API.md', page: 'API', title: 'HTTP API', section: 'Reference' },
  { source: 'docs/developer/CLI.md', page: 'CLI', title: 'CLI internals', section: 'Reference' },
  { source: 'docs/developer/ARCHIVED_FEATURES.md', page: 'Archived-Features', title: 'Archived feature index', section: 'Reference' },
]

/** The roadmap and design specs, mirrored by walking the folder. */
export const FEATURES_DIR = 'docs/developer/features'
/** Where finished specs move; mirrored under their own sidebar section. */
export const FEATURES_COMPLETE_DIR = `${FEATURES_DIR}/complete`
export const FEATURES_SECTION = 'Features'
export const FEATURES_COMPLETE_SECTION = 'Completed features'

/** A spec's sidebar title: its first `# ` heading, less any `Feature:` prefix. */
export function specTitle(markdown: string, fallback: string): string {
  const heading = /^#\s+(.+?)\s*#*\s*$/m.exec(markdown)
  if (!heading) return fallback
  return heading[1].replace(/^Feature:\s*/i, '').replace(/`/g, '') || fallback
}

/**
 * One WikiPage per markdown file in docs/developer/features/ (section
 * FEATURES_SECTION, the roadmap first) and in its complete/ folder (section
 * FEATURES_COMPLETE_SECTION). A spec's wiki page is `Feature-<file name>`
 * whichever folder it is in, so its wiki URL survives the move to complete/;
 * the roadmap is `Roadmap`. Files are listed alphabetically within a section.
 */
export function featurePages(repoRoot: string): WikiPage[] {
  const pagesIn = (dir: string, section: string): WikiPage[] => {
    const full = path.join(repoRoot, dir)
    if (!fs.existsSync(full)) return []
    return fs
      .readdirSync(full, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
      .map((entry) => entry.name)
      .sort((a, b) => (a === 'ROADMAP.md' ? -1 : b === 'ROADMAP.md' ? 1 : a.localeCompare(b)))
      .map((name) => {
        const stem = name.slice(0, -'.md'.length)
        const source = `${dir}/${name}`
        const isRoadmap = name === 'ROADMAP.md'
        return {
          source,
          page: isRoadmap ? 'Roadmap' : `Feature-${stem}`,
          title: isRoadmap ? 'Roadmap' : specTitle(fs.readFileSync(path.join(full, name), 'utf8'), stem),
          section,
        }
      })
  }
  const pages = [...pagesIn(FEATURES_DIR, FEATURES_SECTION), ...pagesIn(FEATURES_COMPLETE_DIR, FEATURES_COMPLETE_SECTION)]
  debug(`found ${pages.length} feature pages`)
  return pages
}

/** Everything the sync mirrors: WIKI_PAGES, then the feature specs. */
export function allWikiPages(repoRoot: string): WikiPage[] {
  return [...WIKI_PAGES, ...featurePages(repoRoot)]
}

const debug = (message: string): void => {
  if (process.env.SYNC_WIKI_DEBUG) console.log(`[sync-wiki] ${message}`)
}

/** Splits a link target into path and `#anchor` (anchor keeps its `#`). */
function splitAnchor(target: string): [string, string] {
  const hash = target.indexOf('#')
  return hash === -1 ? [target, ''] : [target.slice(0, hash), target.slice(hash)]
}

/**
 * Where one link target should point on the wiki. Absolute URLs and same-page
 * anchors are kept; a relative path that resolves to a mirrored page becomes
 * that wiki page; anything else in the repository becomes a link to it on
 * GitHub (`raw` for images so they still display).
 */
export function rewriteTarget(target: string, sourcePath: string, pages: WikiPage[], isImage: boolean): string {
  if (target === '' || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) {
    return target
  }
  const [rawPath, anchor] = splitAnchor(target)
  const fromRoot = rawPath.startsWith('/')
  const resolved = path.posix.normalize(
    fromRoot ? rawPath.slice(1) : path.posix.join(path.posix.dirname(sourcePath), rawPath),
  )
  if (resolved.startsWith('..')) return target

  const mirrored = pages.find((p) => p.source === resolved)
  if (mirrored) return `${mirrored.page}${anchor}`

  const isDir = rawPath.endsWith('/') || resolved === '.'
  const repoPath = resolved === '.' ? '' : resolved.replace(/\/$/, '')
  const kind = isImage ? 'raw' : isDir ? 'tree' : 'blob'
  return `${REPO_URL}/${kind}/main/${repoPath}${anchor}`
}

/**
 * Rewrites the link targets in one page of markdown. Inline links and images
 * (`[t](x)`, `![a](x "title")`) and reference definitions (`[id]: x`) are
 * rewritten; fenced code blocks and inline code spans are left exactly as
 * written.
 */
export function rewriteLinks(markdown: string, sourcePath: string, pages: WikiPage[]): string {
  const lines = markdown.split('\n')
  let fence: string | null = null
  return lines
    .map((line) => {
      const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line)
      if (fence) {
        if (fenceMatch && fenceMatch[1][0] === fence[0] && fenceMatch[1].length >= fence.length) fence = null
        return line
      }
      if (fenceMatch) {
        fence = fenceMatch[1]
        return line
      }

      const definition = /^(\s{0,3}\[[^\]]+\]:\s*)(<[^>]*>|\S+)(.*)$/.exec(line)
      if (definition) {
        const bare = definition[2].replace(/^<|>$/g, '')
        return `${definition[1]}${rewriteTarget(bare, sourcePath, pages, false)}${definition[3]}`
      }

      // Inline code spans are set aside behind placeholders, so a link written
      // inside one is left alone while `[`code`](target)` is still rewritten.
      const spans: string[] = []
      const masked = line.replace(/(?<!`)(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g, (span) => `\u0000${spans.push(span) - 1}\u0000`)
      return masked
        .replace(
          /(!?)\[((?:[^\][]|\[[^\]]*\])*)\]\(\s*(<[^>]*>|[^)\s]+)(\s+"[^"]*")?\s*\)/g,
          (_m, bang: string, text: string, target: string, title: string | undefined) => {
            const bare = target.replace(/^<|>$/g, '')
            const next = rewriteTarget(bare, sourcePath, pages, bang === '!')
            return `${bang}[${text}](${next}${title ?? ''})`
          },
        )
        .replace(/\u0000(\d+)\u0000/g, (_m, i: string) => spans[Number(i)])
    })
    .join('\n')
}

/** The mirrored page as written to the wiki: marker, banner, rewritten body. */
export function renderPage(markdown: string, page: WikiPage, pages: WikiPage[]): string {
  const banner =
    `> This page is mirrored from [\`${page.source}\`](${REPO_URL}/blob/main/${page.source}) ` +
    'in the main repository. Edit it there: changes made on the wiki are overwritten by the next sync.'
  return `${MIRROR_MARKER}: ${page.source} -->\n${banner}\n\n${rewriteLinks(markdown, page.source, pages).replace(/\s*$/, '')}\n`
}

/**
 * `_Sidebar.md`: Home, then each section's pages in WIKI_PAGES order. The Home
 * page is the fixed first link, never repeated under a section.
 */
export function renderSidebar(pages: WikiPage[]): string {
  const out = [`${MIRROR_MARKER}: sidebar -->`, `[Home](${HOME_PAGE})`, '']
  const listed = pages.filter((p) => p.page !== HOME_PAGE)
  for (const section of [...new Set(listed.map((p) => p.section))]) {
    out.push(`**${section}**`, '')
    for (const p of listed.filter((q) => q.section === section)) out.push(`- [${p.title}](${p.page})`)
    out.push('')
  }
  return out.join('\n')
}

/** Writes every mirrored page into the wiki checkout and prunes stale ones. */
export function syncWiki(repoRoot: string, wikiDir: string, pages: WikiPage[] = WIKI_PAGES): void {
  const names = new Set(pages.map((p) => `${p.page}.md`))
  if (names.size !== pages.length) throw new Error('WIKI_PAGES has two entries with the same page name')

  for (const page of pages) {
    const markdown = fs.readFileSync(path.join(repoRoot, page.source), 'utf8')
    fs.writeFileSync(path.join(wikiDir, `${page.page}.md`), renderPage(markdown, page, pages))
    debug(`wrote ${page.page}.md from ${page.source}`)
  }

  for (const file of fs.readdirSync(wikiDir)) {
    if (!file.endsWith('.md') || names.has(file) || file === '_Sidebar.md') continue
    const full = path.join(wikiDir, file)
    if (fs.readFileSync(full, 'utf8').startsWith(MIRROR_MARKER)) {
      fs.unlinkSync(full)
      console.log(`[sync-wiki] removed ${file}: no longer mirrored`)
    }
  }

  const sidebar = path.join(wikiDir, '_Sidebar.md')
  if (!fs.existsSync(sidebar) || fs.readFileSync(sidebar, 'utf8').startsWith(MIRROR_MARKER)) {
    fs.writeFileSync(sidebar, renderSidebar(pages))
    debug('wrote _Sidebar.md')
  } else {
    console.log('[sync-wiki] _Sidebar.md is hand-written; left alone')
  }
  console.log(`[sync-wiki] mirrored ${pages.length} pages into ${wikiDir}`)
}

if (/sync-wiki\.ts$/.test(process.argv[1] ?? '')) {
  const wikiDir = process.argv[2]
  if (!wikiDir || !fs.existsSync(path.join(wikiDir, '.git'))) {
    console.error('usage: tsx scripts/sync-wiki.ts <wiki-checkout-dir>')
    process.exit(2)
  }
  const repoRoot = path.resolve(__dirname, '..')
  syncWiki(repoRoot, path.resolve(wikiDir), allWikiPages(repoRoot))
}
