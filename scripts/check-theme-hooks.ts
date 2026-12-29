/**
 * check-theme-hooks.ts — the theme hook catalogue gate, run by `npm run lint`.
 *
 * Fails on:
 *  1. a malformed catalogue (`lib/themes/hooks/`);
 *  2. a catalogued hook, state class or variant attribute no longer in the
 *     markup (`web/src/`, and `lib/ui/`, where a shared helper chooses a class;
 *     a name in a comment of the code does not count);
 *  3. a literal variant value in that markup that the catalogue does not list,
 *     however the template writes it, and a hook the catalogue removed
 *     (`web/scripts/lib/theme-hooks.ts`);
 *  4. a stale `docs/developer/THEME_HOOKS.md`;
 *  5. a bundled theme's `styles.css` targeting anything that is not a hook.
 *
 * `--web-root <dir>` reads that folder in place of `web/src/`.
 *
 * Installed themes are only warned about, when they load. Pass `--verbose`
 * to list every bundled-theme finding.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { stripComments } from '../__tests__/helpers/source-tree'
import { HOOK_CATALOGUE } from '../lib/themes/hooks'
import { renderThemeHooksDoc, THEME_HOOKS_DOC_PATH } from '../lib/themes/hooks/doc'
import { lintCatalogue, lintMarkup, lintThemeSelectors, type SourceFile } from '../lib/themes/hooks/lint'
import { webSourceFiles } from '../web/scripts/lib/files'
import { lintAngularMarkup } from '../web/scripts/lib/theme-hooks'

const root = process.cwd()
const verbose = process.argv.includes('--verbose')

/** The class helpers under `lib/ui/` that the templates take their classes from. */
function sharedFiles(): SourceFile[] {
  const listed = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'lib/ui'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return listed
    .split('\n')
    .filter((file) => file.endsWith('.ts'))
    .filter((file) => !/(^|\/)__tests__\//.test(file) && !/\.(test|spec)\.ts$/.test(file))
    .filter((file) => existsSync(path.join(root, file)))
    .map((file) => ({ path: file, content: readFileSync(path.join(root, file), 'utf8') }))
}

const webFiles = webSourceFiles(root)
// A hook that only a comment of the code names is written by nothing. The lines stay where they were.
const written = [...webFiles, ...sharedFiles()].map((file) => ({ ...file, content: stripComments(file.content) }))
const failures = [
  ...lintCatalogue(HOOK_CATALOGUE),
  ...lintMarkup(HOOK_CATALOGUE, written),
]
// The template reader sees bindings the text rule cannot; a plain attribute is seen by both, and said once.
const said = new Set(failures.map((issue) => `${issue.file}:${issue.line} ${issue.message}`))
failures.push(...lintAngularMarkup(HOOK_CATALOGUE, webFiles).filter((issue) => !said.has(`${issue.file}:${issue.line} ${issue.message}`)))

const docPath = path.join(root, THEME_HOOKS_DOC_PATH)
const expectedDoc = renderThemeHooksDoc(HOOK_CATALOGUE)
if (!existsSync(docPath) || readFileSync(docPath, 'utf8') !== expectedDoc) {
  failures.push({
    rule: 'catalogue',
    message: `${THEME_HOOKS_DOC_PATH} is stale: run \`npm run generate:theme-hooks-doc\``,
  })
}

// ---- Bundled theme selectors ----------------------------------------------
const themesDir = path.join(root, 'themes', 'bundled')
const themeIds = existsSync(themesDir)
  ? readdirSync(themesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  : []
const totals = new Map<string, number>()
console.log('Bundled theme selectors off the hook catalogue:')
for (const id of themeIds) {
  const cssPath = path.join(themesDir, id, 'styles.css')
  if (!existsSync(cssPath)) continue
  const findings = lintThemeSelectors(readFileSync(cssPath, 'utf8'), HOOK_CATALOGUE)
  const byCode = new Map<string, number>()
  for (const finding of findings) {
    for (const reason of finding.reasons) {
      byCode.set(reason.code, (byCode.get(reason.code) ?? 0) + 1)
      totals.set(reason.code, (totals.get(reason.code) ?? 0) + 1)
    }
  }
  const summary = [...byCode.entries()].map(([code, n]) => `${code} ${n}`).join(', ') || 'clean'
  console.log(`  ${id}: ${findings.length} selectors — ${summary}`)
  for (const finding of findings) {
    failures.push({
      rule: 'theme-selector',
      file: path.join('themes', 'bundled', id, 'styles.css'),
      line: finding.line,
      message: `${finding.selector}: ${finding.reasons.map((r) => r.code).join(', ')}`,
    })
  }
  if (verbose) {
    for (const finding of findings) {
      console.log(`    styles.css:${finding.line}  ${finding.selector}`)
      for (const reason of finding.reasons) console.log(`      - ${reason.code}: ${reason.message}`)
    }
  }
}
if (totals.size > 0) {
  console.log(`  total: ${[...totals.entries()].map(([code, n]) => `${code} ${n}`).join(', ')}`)
}

if (failures.length > 0) {
  console.error(`\nTheme hook catalogue check failed (${failures.length}):`)
  for (const issue of failures) {
    const where = issue.file ? `${issue.file}${issue.line ? `:${issue.line}` : ''}: ` : ''
    console.error(`  [${issue.rule}] ${where}${issue.message}`)
  }
  process.exit(1)
}
console.log(`Theme hook catalogue: ${HOOK_CATALOGUE.hooks.length} hooks, version ${HOOK_CATALOGUE.version}, markup (${webFiles.length} files) in step.`)
