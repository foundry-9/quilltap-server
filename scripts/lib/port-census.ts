/**
 * The port census (Quilltap 5.0 port; spec 2 §5.9): what the React side of a
 * lane has that its Angular side lacks, in five lists.
 *
 *  1. `api`      `?action=` literals and API paths requested
 *  2. `key`      query keys read, written and invalidated
 *  3. `hook`     theme hooks emitted
 *  4. `string`   visible strings
 *  5. `shortcut` shortcut ids registered
 *
 * Each list has one extractor, which reads a React file and an Angular file
 * into the same normal form, so the two sides compare as sets. All of it is
 * pure: text in, lines out. `scripts/port-census.ts` is the command.
 *
 * WHAT A VISIBLE STRING IS. Element text; the values of `aria-label`, `title`,
 * `placeholder` and `alt`; and what is passed to a toast, a confirmation, a
 * prompt or an alert, and the fallback handed to `apiErrorMessage`. A string
 * with something computed in it is read as its fixed pieces (`Delete {name}?`
 * is `Delete` and `?`, and only a piece with a letter in it is kept), because
 * React and Angular split such a line in different places. A string handed to
 * a component through any other prop (`label="Save"`) is read where that
 * component renders it, which is as element text.
 *
 * HOW THE ANGULAR SIDE ANSWERS A STRING. The census asks one question of a
 * string: are these words anywhere in the lane's Angular folder? So a React
 * string counts as present when the Angular side's own visible strings hold
 * it, or when any string literal in its TypeScript does (a label kept in a
 * `computed`, a table of headings).
 */

import ts from 'typescript'

import { matchRoute } from '../../lib/api/contract'
import { SHORTCUTS } from '../../lib/keyboard/shortcuts'
import { HOOK_CATALOGUE } from '../../lib/themes/hooks'
import { catalogueClassNames } from '../../lib/themes/hooks/lint'
import type { HookCatalogue } from '../../lib/themes/hooks/types'
import { allElements, readAngularFile, type MarkupElement } from '../../web/scripts/lib/templates'

export const CENSUS_LISTS = ['api', 'key', 'hook', 'string', 'shortcut'] as const
export type CensusList = (typeof CENSUS_LISTS)[number]

export const CENSUS_TITLES: Record<CensusList, string> = {
  api: '?action= literals and API paths requested',
  key: 'Query keys read and invalidated',
  hook: 'Theme hooks emitted',
  string: 'Visible strings',
  shortcut: 'Shortcut ids registered',
}

export interface SourceText {
  path: string
  text: string
}

/** One list's items, each with the files it was found in. */
export type Found = Map<string, Set<string>>
export type Census = Record<CensusList, Found>

export function emptyCensus(): Census {
  return { api: new Map(), key: new Map(), hook: new Map(), string: new Map(), shortcut: new Map() }
}

function note(found: Found, item: string, file: string): void {
  const files = found.get(item) ?? new Set<string>()
  files.add(file)
  found.set(item, files)
}

function parse(file: SourceText): ts.SourceFile {
  const kind = /\.[jt]sx$/.test(file.path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  return ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true, kind)
}

/** A string literal's text with each `${…}` as `{}`; null for anything else. */
function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteralLike(node)) return node.text
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join('')
  return null
}

// ---------------------------------------------------------------------------
// 1. API paths and ?action= literals
// ---------------------------------------------------------------------------

/**
 * One request as the census writes it: the registry's route for the path
 * (`/api/v1/chats/[id]`), then `?action=<name>` when the query names one. A
 * computed action name is `?action=*`. A path the registry does not know is
 * kept as written, with `{}` for each computed part. Null when `raw` is not an
 * API path.
 */
export function normaliseApiPath(raw: string): string | null {
  if (!/^\/api\//.test(raw)) return null
  const [pathPart, ...rest] = raw.split('?')
  const query = rest.join('?')
  // A path built by `'/api/v1/chats/' + id` ends in a slash; the next segment is computed.
  let path = pathPart.replace(/\/+$/, '/{}')
  path = path.replace(/\{\}[^/]*|[^/]*\{\}/g, '{}')
  const route = matchRoute(path.replace(/\{\}/g, 'x'))
  const action = /(?:^|&)action=([A-Za-z0-9_-]*)(\{\})?/.exec(query)
  const name = action ? (action[2] !== undefined || action[1] === '' ? '*' : action[1]) : null
  return `${route ?? path}${name !== null ? `?action=${name}` : ''}`
}

/** `'/api/v1/chats/' + id + '/messages'` as one string, `{}` for each computed operand; null when an operand chain holds no literal. */
function joinedText(node: ts.Expression): string | null {
  const direct = literalText(node)
  if (direct !== null) return direct
  if (ts.isParenthesizedExpression(node)) return joinedText(node.expression)
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return `${joinedText(node.left) ?? '{}'}${joinedText(node.right) ?? '{}'}`
  }
  return null
}

/** List 1: every API path in a string or template literal of the file, or in literals joined with `+`. */
export function extractApi(file: SourceText, into: Found = new Map()): Found {
  if (!file.text.includes('/api/')) return into
  const visit = (node: ts.Node): void => {
    const joined = ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken
    const text = joined ? joinedText(node) : literalText(node)
    const item = text !== null ? normaliseApiPath(text) : null
    if (item !== null) {
      note(into, item, file.path)
      // The pieces of a joined path are not paths of their own.
      if (joined) return
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(file))
  return into
}

// ---------------------------------------------------------------------------
// 2. Query keys
// ---------------------------------------------------------------------------

const INVALIDATORS = new Set(['invalidateQueries', 'removeQueries', 'resetQueries', 'refetchQueries', 'cancelQueries'])
const WRITERS = new Set(['setQueryData', 'setQueriesData'])

function keyUse(node: ts.Node): 'read' | 'write' | 'invalidate' {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if (!ts.isCallExpression(parent)) continue
    const callee = parent.expression
    const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : ts.isIdentifier(callee) ? callee.text : ''
    if (INVALIDATORS.has(name)) return 'invalidate'
    if (WRITERS.has(name)) return 'write'
  }
  return 'read'
}

/** List 2: every `queryKeys.a.b` the file names, as `read a.b`, `write a.b` (`setQueryData`) or `invalidate a.b`. */
export function extractQueryKeys(file: SourceText, into: Found = new Map()): Found {
  if (!file.text.includes('queryKeys')) return into
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyAccessExpression(node) && !(ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node)) {
      const parts: string[] = []
      let at: ts.Expression = node
      while (ts.isPropertyAccessExpression(at)) {
        parts.unshift(at.name.text)
        at = at.expression
      }
      if (ts.isIdentifier(at) && at.text === 'queryKeys' && parts.length > 0) {
        note(into, `${keyUse(node)} ${parts.join('.')}`, file.path)
        return
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(parse(file))
  return into
}

// ---------------------------------------------------------------------------
// 3. Theme hooks
// ---------------------------------------------------------------------------

const hookNames = new WeakMap<HookCatalogue, { classes: Set<string>; attributes: Set<string> }>()

function namesOf(catalogue: HookCatalogue) {
  let names = hookNames.get(catalogue)
  if (!names) {
    const attributes = new Set<string>()
    for (const hook of catalogue.hooks) for (const variant of hook.variants ?? []) attributes.add(variant.attribute)
    names = { classes: catalogueClassNames(catalogue), attributes }
    hookNames.set(catalogue, names)
  }
  return names
}

/**
 * List 3: every catalogued hook class, state class and variant attribute the
 * file writes. The same reading serves both sides: a class is the same token
 * in `className="qt-x"`, `class="qt-x"`, `[class.qt-x]` and an `[ngClass]` key.
 */
export function extractHooks(file: SourceText, into: Found = new Map(), catalogue: HookCatalogue = HOOK_CATALOGUE): Found {
  const { classes, attributes } = namesOf(catalogue)
  for (const token of new Set(file.text.match(/qt-[a-z0-9-]+/g) ?? [])) if (classes.has(token)) note(into, token, file.path)
  for (const token of new Set(file.text.match(/data-[a-z0-9-]+/g) ?? [])) if (attributes.has(token)) note(into, token, file.path)
  return into
}

// ---------------------------------------------------------------------------
// 4. Visible strings
// ---------------------------------------------------------------------------

/** Attributes whose value a person reads or hears. */
export const TEXT_ATTRIBUTES = ['aria-label', 'title', 'placeholder', 'alt'] as const
const TEXT_ATTRIBUTE_NAMES = new Set<string>([...TEXT_ATTRIBUTES, 'ariaLabel'])

/** Functions whose arguments are shown to the person: the toast, confirm, prompt and alert doors, and the failure wording. */
export const TEXT_CALLS = new Set([
  'showToast',
  'showSuccessToast',
  'showErrorToast',
  'showWarningToast',
  'showInfoToast',
  'showAlert',
  'showConfirmation',
  'showPrompt',
  'confirm',
  'prompt',
  'alert',
  'apiErrorMessage',
  'getErrorMessage',
])

/** The form a string is compared in: white space collapsed and trimmed; null when it holds no letter. */
export function normaliseString(raw: string): string | null {
  const text = raw.replace(/\s+/g, ' ').trim()
  return text.length > 1 && /\p{L}/u.test(text) ? text : null
}

/** The fixed pieces of a possibly computed string, each normalised. */
function pieces(raw: string): string[] {
  return raw
    .split('{}')
    .map(normaliseString)
    .filter((piece): piece is string => piece !== null)
}

/**
 * The words an expression can put on the screen: its string literals, through
 * `a ? b : c`, the right of `a && b`, `a || b`, `a ?? b`, `a + b`, parentheses, arrays and
 * the string properties of an object literal, but not through a call (the
 * arguments of `formatCount(n, 'chat')` are not shown as they stand).
 */
function shownLiterals(node: ts.Node, out: string[] = []): string[] {
  const text = literalText(node)
  if (text !== null) out.push(...pieces(text))
  else if (ts.isConditionalExpression(node)) {
    shownLiterals(node.whenTrue, out)
    shownLiterals(node.whenFalse, out)
  } else if (ts.isBinaryExpression(node)) {
    // `a === 'draft'` shows nothing, and the left of `a && b` is only its condition.
    const operator = node.operatorToken.kind
    const either = operator === ts.SyntaxKind.PlusToken || operator === ts.SyntaxKind.BarBarToken || operator === ts.SyntaxKind.QuestionQuestionToken
    if (either) shownLiterals(node.left, out)
    if (either || operator === ts.SyntaxKind.AmpersandAmpersandToken) shownLiterals(node.right, out)
  } else if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node)) {
    shownLiterals(node.expression, out)
  } else if (ts.isArrayLiteralExpression(node)) {
    for (const element of node.elements) shownLiterals(element, out)
  } else if (ts.isObjectLiteralExpression(node)) {
    for (const prop of node.properties) if (ts.isPropertyAssignment(prop)) shownLiterals(prop.initializer, out)
  }
  return out
}

function calleeName(call: ts.CallExpression): string {
  const callee = call.expression
  return ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : ''
}

/** Strings handed to the toast, confirm, prompt and alert doors, on either side. */
function extractCallStrings(source: ts.SourceFile, file: string, into: Found): void {
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && TEXT_CALLS.has(calleeName(node))) {
      for (const argument of node.arguments) for (const text of shownLiterals(argument)) note(into, text, file)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

function extractReactStrings(file: SourceText, into: Found): void {
  const source = parse(file)
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      const text = normaliseString(node.text)
      if (text !== null) note(into, text, file.path)
    } else if (ts.isJsxExpression(node) && node.expression && !ts.isJsxAttribute(node.parent)) {
      for (const text of shownLiterals(node.expression)) note(into, text, file.path)
    } else if (ts.isJsxAttribute(node) && TEXT_ATTRIBUTE_NAMES.has(node.name.getText(source))) {
      const value = node.initializer
      if (value && ts.isStringLiteral(value)) for (const text of pieces(value.text)) note(into, text, file.path)
      else if (value && ts.isJsxExpression(value) && value.expression) for (const text of shownLiterals(value.expression)) note(into, text, file.path)
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  extractCallStrings(source, file.path, into)
}

function elementStrings(element: MarkupElement, file: string, into: Found): void {
  for (const { text } of element.texts) for (const piece of pieces(text)) note(into, piece, file)
  for (const [name, value] of Object.entries(element.attrs)) {
    if (TEXT_ATTRIBUTE_NAMES.has(name)) for (const piece of pieces(value)) note(into, piece, file)
  }
  for (const binding of element.bindings) {
    if (!TEXT_ATTRIBUTE_NAMES.has(binding.name)) continue
    for (const literal of [...binding.literals, ...(binding.pieces ?? [])]) for (const piece of pieces(literal)) note(into, piece, file)
  }
}

function extractAngularStrings(file: SourceText, into: Found): void {
  for (const unit of readAngularFile(file.path, file.text).units) {
    for (const { text } of unit.rootTexts) for (const piece of pieces(text)) note(into, piece, file.path)
    for (const element of allElements(unit)) elementStrings(element, file.path, into)
  }
  extractCallStrings(parse(file), file.path, into)
}

/** List 4: the visible strings of a file. A file with an Angular decorator is read as Angular, any other as React. */
export function extractStrings(file: SourceText, into: Found = new Map()): Found {
  if (isAngularSource(file)) extractAngularStrings(file, into)
  else extractReactStrings(file, into)
  return into
}

export function isAngularSource(file: SourceText): boolean {
  return /@(Component|Directive)\s*\(/.test(file.text)
}

/** Every string literal of a file, normalised: what {@link compareCensus} accepts as "the words are there". */
export function allStringLiterals(file: SourceText, into: Set<string> = new Set()): Set<string> {
  const visit = (node: ts.Node): void => {
    // The template is read as markup, not as one long string.
    if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name) && node.name.text === 'template') return
    const text = literalText(node)
    if (text !== null) for (const piece of pieces(text)) into.add(piece)
    ts.forEachChild(node, visit)
  }
  visit(parse(file))
  return into
}

// ---------------------------------------------------------------------------
// 5. Shortcut ids
// ---------------------------------------------------------------------------

const SHORTCUT_IDS: ReadonlySet<string> = new Set(SHORTCUTS.map((shortcut) => shortcut.id))

/**
 * List 5: every registered shortcut id (`lib/keyboard/shortcuts.ts`) the file
 * names, as a string literal in its code (`useShortcut('salon.toggle-focus', …)`)
 * or as an attribute value or binding literal in an Angular template
 * (`qtShortcut="salon.toggle-focus"`).
 */
export function extractShortcuts(file: SourceText, into: Found = new Map(), ids: ReadonlySet<string> = SHORTCUT_IDS): Found {
  if (![...ids].some((id) => file.text.includes(id))) return into
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node) && ids.has(node.text)) note(into, node.text, file.path)
    ts.forEachChild(node, visit)
  }
  visit(parse(file))
  for (const unit of readAngularFile(file.path, file.text).units) {
    for (const element of allElements(unit)) {
      for (const value of Object.values(element.attrs)) if (ids.has(value)) note(into, value, file.path)
      for (const binding of element.bindings) for (const literal of binding.literals) if (ids.has(literal)) note(into, literal, file.path)
    }
  }
  return into
}

// ---------------------------------------------------------------------------
// The census of a set of files, and the comparison
// ---------------------------------------------------------------------------

const isCode = (file: SourceText) => /\.[cm]?[jt]sx?$/.test(file.path) && !file.path.endsWith('.d.ts')

/** All five lists for a set of files. Files that are not code (a stylesheet, a README) hold nothing. */
export function takeCensus(files: readonly SourceText[]): Census {
  const census = emptyCensus()
  for (const file of files.filter(isCode)) {
    extractApi(file, census.api)
    extractQueryKeys(file, census.key)
    extractHooks(file, census.hook)
    extractStrings(file, census.string)
    extractShortcuts(file, census.shortcut)
  }
  return census
}

export interface CensusLine {
  list: CensusList
  item: string
  /** The React files that have it. */
  files: string[]
}

/** `string: Save changes`: the form a line takes in the output and in `divergences.md`. */
export function lineKey(line: { list: CensusList; item: string }): string {
  return `${line.list}: ${line.item}`
}

/** What `react` has that `angular` lacks, list by list, sorted. */
export function compareCensus(react: Census, angular: Census, angularLiterals: ReadonlySet<string> = new Set()): CensusLine[] {
  const lines: CensusLine[] = []
  for (const list of CENSUS_LISTS) {
    const items = [...react[list].keys()].sort()
    for (const item of items) {
      if (angular[list].has(item)) continue
      if (list === 'string' && angularLiterals.has(item)) continue
      lines.push({ list, item, files: [...(react[list].get(item) ?? [])].sort() })
    }
  }
  return lines
}

// ---------------------------------------------------------------------------
// divergences.md
// ---------------------------------------------------------------------------

export interface Divergence {
  key: string
  reason: string
  line: number
}

/**
 * The recorded differences of a lane. One per line of its `divergences.md`:
 *
 *     - `string: Save changes` — the React line is dead code (no caller of SaveBar since #512)
 *
 * The census line in backticks, a dash, and the reason. Other lines (headings,
 * prose) are ignored. A listed line with no reason is returned with `reason: ''`.
 */
export function parseDivergences(markdown: string): Divergence[] {
  const out: Divergence[] = []
  markdown.split('\n').forEach((text, i) => {
    const match = /^\s*[-*]\s+`(.+)`\s*(?:[—–-]+\s*(.*))?$/.exec(text)
    if (!match) return
    const key = match[1]
    if (!CENSUS_LISTS.some((list) => key.startsWith(`${list}: `))) return
    out.push({ key, reason: (match[2] ?? '').trim(), line: i + 1 })
  })
  return out
}

export interface CheckResult {
  /** Census lines the lane has not recorded. */
  unrecorded: CensusLine[]
  /** Recorded lines with no reason. */
  unreasoned: Divergence[]
  /** Recorded lines the census no longer reports. */
  stale: Divergence[]
}

/** A lane is done when its census is empty, or every remaining line is recorded with a reason, and nothing recorded is stale. */
export function checkCensus(lines: readonly CensusLine[], divergences: readonly Divergence[]): CheckResult {
  const recorded = new Map(divergences.map((entry) => [entry.key, entry]))
  const present = new Set(lines.map(lineKey))
  return {
    unrecorded: lines.filter((line) => !recorded.has(lineKey(line))),
    unreasoned: divergences.filter((entry) => entry.reason === '' && present.has(entry.key)),
    stale: divergences.filter((entry) => !present.has(entry.key)),
  }
}

export function checkPasses(result: CheckResult): boolean {
  return result.unrecorded.length === 0 && result.unreasoned.length === 0 && result.stale.length === 0
}
