#!/usr/bin/env node
/**
 * Repo-wide guard against CSS custom properties that resolve to nothing.
 *
 * A `var(--name)` whose property is defined nowhere, and which carries no
 * valid fallback, makes its whole declaration invalid at computed-value time.
 * The browser then quietly uses the inherited or initial value instead: the
 * rule looks right in the source, every check passes, and the colour (or the
 * focus ring, or the border) simply never appears. That is how the help dialog
 * and the Document Mode chrome spent months painting with shadcn-style names
 * (`hsl(var(--primary))`, `var(--qt-border)`) that this app has never defined.
 *
 * The rule this script enforces, for every `var()` in `web/src/**\/*.css`:
 *
 *  - the property is defined somewhere we can see — a `--name:` declaration in
 *    the app's CSS or a bundled theme's CSS, a key the theme loader maps tokens
 *    onto (`lib/themes/`, the theme style injector), a property set at runtime
 *    from TypeScript (`'--name'` as a string literal), or one of Tailwind's own
 *    built-ins; or
 *  - it is a per-theme hook, `var(--hook, <fallback>)`, whose fallback itself
 *    resolves by the same rule (recursively — a fallback of `hsl(var(--x))`
 *    with `--x` undefined is still nothing).
 *
 * The same rule holds for `var()` written in TypeScript under `web/src/`: a
 * template's `style` or `[style.x]`, and Tailwind arbitrary values such as
 * `accent-[var(--x)]`, which is how `var(--muted)` and `var(--primary)` left
 * swatches blank and checkboxes unthemed (#270). `--also <file>` (repeatable)
 * reads one more file as if it were one of those, for what it defines and for
 * what it uses, a stylesheet when its name ends in `.css`; the gate's self-test
 * plants a violation with it.
 *
 * Comments are left out, by the strippers the tests use
 * (`__tests__/helpers/source-tree.ts`): a marker inside a string, such as
 * `'image/*'`, opens no comment.
 *
 * Fallbacks are checked even when the property is defined: a fallback that
 * names nothing is a safety net with a hole in it.
 *
 * It also rejects `hsl(var(--color-*))` / `hsl(var(--theme-*))`: those tokens
 * already hold complete `hsl(...)` values, so wrapping them again is invalid.
 *
 * Escape hatch: a line containing `css-var-exception` is skipped.
 *
 * Run standalone with `npx tsx scripts/check-css-vars.mjs` (it imports a
 * TypeScript module); `npm run lint` runs it alongside the other repo-wide
 * guards.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripComments, stripCssComments } from '../__tests__/helpers/source-tree.ts'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** Tailwind v4 emits these itself; they are never declared in our sources. */
const TAILWIND_BUILTINS = new Set(['--spacing'])
const TAILWIND_PREFIXES = ['--tw-']

/** Tokens that already hold a complete colour value. */
const COMPLETE_COLOUR_TOKEN = /\bhsla?\(\s*var\(\s*--(color|theme)-/

/**
 * Files git knows about plus new files not yet added (ignored files excluded),
 * so a stylesheet or generated sheet is checked before it is staged.
 */
function tracked(args) {
  return execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', ...args], { cwd: REPO_ROOT, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)
    // A tracked file deleted in the working tree is still listed by --cached.
    .filter((f) => existsSync(path.join(REPO_ROOT, f)))
}

/** A property named as a whole string literal in code. */
const QUOTED_PROPERTY = /['"`](--[A-Za-z0-9_-]+)['"`]/g

function definedProperties(also) {
  const defined = new Set(TAILWIND_BUILTINS)

  const cssSources = tracked(['*.css']).filter(
    (f) => f.startsWith('web/src/') || f.startsWith('themes/'),
  )
  for (const file of [...cssSources, ...also.filter((f) => f.endsWith('.css'))]) {
    const css = stripCssComments(readFileSync(path.resolve(REPO_ROOT, file), 'utf8'))
    for (const m of css.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) defined.add(m[1])
  }

  // Properties named as string literals in TypeScript: the theme loader's
  // token map, the injector, and inline styles / setProperty.
  const tsSources = tracked(['*.ts']).filter(
    (f) => !/^(packages|plugins|node_modules|scripts)\//.test(f) && !f.includes('__tests__'),
  )
  for (const file of [...tsSources, ...also.filter((f) => !f.endsWith('.css'))]) {
    const src = readFileSync(path.resolve(REPO_ROOT, file), 'utf8')
    // A name quoted only in a comment is set by nothing. Few files quote one, so only those are stripped.
    if (src.search(QUOTED_PROPERTY) === -1) continue
    for (const m of stripComments(src).matchAll(QUOTED_PROPERTY)) defined.add(m[1])
    // Template-built names (`--theme-${key}`) are covered by the CSS side:
    // every such family is also declared with defaults in web/src/styles/.
  }

  return defined
}

function isDefined(name, defined) {
  return defined.has(name) || TAILWIND_PREFIXES.some((p) => name.startsWith(p))
}

/** Index of the `)` that closes the `(` at `open`, or -1. */
function closingParen(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')' && --depth === 0) return i
  }
  return -1
}

/** Index of the first comma at depth 0 in `text`, or -1. */
function topLevelComma(text) {
  let depth = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') depth--
    else if (text[i] === ',' && depth === 0) return i
  }
  return -1
}

/**
 * Every unresolvable `var()` in `text`, as `{ name, offset }`. A `var()` whose
 * property is undefined fails unless its fallback is non-empty and resolves.
 */
function unresolved(text, defined, base = 0) {
  const failures = []
  const re = /var\(\s*/g
  let m
  while ((m = re.exec(text))) {
    const open = m.index + 3
    const close = closingParen(text, open)
    if (close === -1) break
    const inner = text.slice(open + 1, close)
    const comma = topLevelComma(inner)
    const name = (comma === -1 ? inner : inner.slice(0, comma)).trim()
    const fallback = comma === -1 ? null : inner.slice(comma + 1)

    // A fallback is checked even when the property is defined: a fallback
    // naming nothing is dead code that looks like a safety net.
    const nested =
      fallback === null ? [] : unresolved(fallback, defined, base + open + 1 + comma + 1)
    if (!isDefined(name, defined)) {
      if (fallback === null || fallback.trim() === '') {
        failures.push({ name, offset: base + m.index })
      } else if (nested.length > 0) {
        failures.push({ name, offset: base + m.index, nested })
      }
    } else if (nested.length > 0) {
      failures.push({ name, offset: base + m.index, nested, definedName: true })
    }
    re.lastIndex = close + 1
  }
  return failures
}

function lineOf(text, offset) {
  let line = 1
  for (let i = 0; i < offset; i++) if (text[i] === '\n') line++
  return line
}

function describe(failure) {
  if (!failure.nested) return `${failure.name} (undefined, no fallback)`
  if (failure.definedName) {
    return `${failure.name} (fallback ${failure.nested.map(describe).join(', ')})`
  }
  return `${failure.name} (undefined; fallback ${failure.nested.map(describe).join(', ')})`
}

/** The problems of one file, `{ line, message }`, with the lines that carry the escape hatch left out. */
function problemsIn(file, defined) {
  const raw = readFileSync(path.resolve(REPO_ROOT, file), 'utf8')
  const isCss = file.endsWith('.css')
  if (!isCss && !raw.includes('var(')) return []
  const text = isCss ? stripCssComments(raw) : stripComments(raw)
  const problems = []
  for (const failure of unresolved(text, defined)) {
    // A template-built name (`var(--theme-${key})`) cannot be checked.
    if (!isCss && (failure.name.includes('$') || !failure.name.startsWith('--'))) continue
    problems.push({ line: lineOf(text, failure.offset), message: describe(failure) })
  }
  if (isCss) {
    text.split('\n').forEach((line, i) => {
      if (COMPLETE_COLOUR_TOKEN.test(line)) {
        problems.push({ line: i + 1, message: 'hsl() wrapped around a --color-*/--theme-* token, which is already a full colour' })
      }
    })
  }
  const rawLines = raw.split('\n')
  return problems.filter(({ line }) => !rawLines[line - 1]?.includes('css-var-exception'))
}

function main() {
  const also = []
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === '--also' && process.argv[i + 1]) also.push(path.resolve(process.argv[++i]))
  }
  const defined = definedProperties(also)

  // Inline styles and Tailwind arbitrary values in templates
  // (`[style.color]="'var(--x)'"`, `accent-[var(--x)]`) are just as invisible
  // when they name nothing (#270).
  const files = [...tracked(['web/src/*.css']), ...tracked(['web/src/*.ts']).filter((f) => !/\.spec\.ts$/.test(f)), ...also]
  const problems = files.flatMap((file) => problemsIn(file, defined).map(({ line, message }) => `${file}:${line}  ${message}`))

  if (problems.length > 0) {
    console.error(
      `\nUndefined CSS custom properties (${problems.length}). Point each at a real token ` +
        '(`--color-*`, a `--qt-*` variable from _variables.css) or give the hook a valid fallback:\n',
    )
    for (const p of problems) console.error(`  ${p}`)
    console.error('')
    process.exit(1)
  }
  console.log(`check-css-vars: every var() in the app's CSS and in the markup resolves (${defined.size} properties defined).`)
}

main()
