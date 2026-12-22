/**
 * How an end-to-end spec may find an element (5.0 port, spec 2 §5.9): by role,
 * by accessible name, or by a hook the theme catalogue names
 * (`lib/themes/hooks/`), never by markup one framework writes and the other
 * does not. The same spec runs against the React app and the Angular app, so
 * a selector that names an Angular element (`qt-modal`), a generated
 * attribute, a utility class or an id passes on one and proves nothing about
 * the other.
 *
 * What is read: every string given to a call that takes a CSS selector
 * (`locator`, `waitForSelector`, `querySelector`, …), and every use of
 * `getByTestId`. In such a selector:
 *
 *  - a class is a catalogued hook or one of its state classes (or `light` /
 *    `dark` on the root);
 *  - an attribute is `role`, an `aria-*` attribute, a state HTML itself
 *    defines (`inert`, `hidden`, `disabled`, `open`), or a data attribute the
 *    catalogue lists, with a value it lists;
 *  - there is no element name and no id;
 *  - there is no engine prefix (`xpath=`, `text=`, …): text and role have
 *    their own calls (`getByText`, `getByRole`).
 *
 * A selector built from pieces (a template with `${…}`) cannot be read and is
 * refused: write it whole.
 */

import { HOOK_CATALOGUE, ROOT_HOOKS } from '../../../lib/themes/hooks'
import { catalogueClassNames, closedVariantValues, tokenizeSelector } from '../../../lib/themes/hooks/lint'
import type { HookCatalogue } from '../../../lib/themes/hooks/types'
import type { GateFile, GateFinding } from './files'

/** Calls whose first argument is a CSS selector. */
const SELECTOR_CALLS = ['locator', 'frameLocator', 'waitForSelector', 'querySelector', 'querySelectorAll', 'closest', 'matches', '$', '$$', '$eval', '$$eval']

const SELECTOR_CALL = new RegExp(
  `\\.(${SELECTOR_CALLS.map((name) => name.replace(/\$/g, '\\$')).join('|')})\\(\\s*(?:'((?:\\\\.|[^'\\\\\\n])*)'|"((?:\\\\.|[^"\\\\\\n])*)"|\`((?:\\\\.|[^\`\\\\])*)\`)`,
  'g',
)

/** Attributes HTML defines that say what state an element is in. */
const STATE_ATTRIBUTES = new Set(['role', 'inert', 'hidden', 'disabled', 'open'])
/** Data attributes the app sets outside the catalogue's variants (as the theme gate allows). */
const APP_DATA_ATTRIBUTES = new Set<string>([...ROOT_HOOKS.attributes, 'data-qt-modal'])

function lineOf(content: string, index: number): number {
  let line = 1
  for (let i = 0; i < index; i++) if (content.charCodeAt(i) === 10) line++
  return line
}

/** What is wrong with one selector; empty when it is allowed. */
export function selectorProblems(selector: string, catalogue: HookCatalogue = HOOK_CATALOGUE): string[] {
  if (selector.includes('${')) return ['is built from pieces and cannot be checked; write the selector whole']
  const engine = /^\s*([a-z][a-z0-9:_-]*)\s*=/i.exec(selector)
  if (engine || /^\s*(\/\/|\.\.)/.test(selector)) {
    return [`uses the ${engine ? `"${engine[1]}="` : 'XPath'} engine; select by role or accessible name (getByRole, getByLabel, getByText) or by a catalogued hook`]
  }
  const known = catalogueClassNames(catalogue)
  const rootClasses = new Set<string>(ROOT_HOOKS.classes)
  const closed = closedVariantValues(catalogue)
  const variantAttributes = new Set<string>()
  for (const hook of catalogue.hooks) for (const variant of hook.variants ?? []) variantAttributes.add(variant.attribute)

  const problems: string[] = []
  const tokens = tokenizeSelector(selector)
  for (const name of tokens.classes) {
    if (!known.has(name) && !rootClasses.has(name)) problems.push(`names the class "${name}", which is not a hook in the theme catalogue`)
  }
  for (const id of tokens.ids) problems.push(`names the id "${id}"; an id is not a catalogued hook`)
  for (const element of tokens.elements) {
    problems.push(
      element.includes('-')
        ? `names the element <${element}>, which only one framework writes`
        : `names the element <${element}>; select by role (getByRole) instead`,
    )
  }
  for (const attribute of tokens.attributes) {
    const name = attribute.name
    if (STATE_ATTRIBUTES.has(name) || name.startsWith('aria-') || APP_DATA_ATTRIBUTES.has(name)) continue
    if (!variantAttributes.has(name)) {
      problems.push(`names the attribute "${name}", which the theme catalogue does not list`)
      continue
    }
    const values = closed.get(name)
    if (values && attribute.operator === '=' && attribute.value !== null && !values.has(attribute.value)) {
      problems.push(`gives "${name}" the value "${attribute.value}", which the theme catalogue does not list`)
    }
  }
  return problems
}

/** Every selector in the harness's files that is not a role, a name or a catalogued hook. */
export function e2eSelectorFindings(files: readonly GateFile[], catalogue: HookCatalogue = HOOK_CATALOGUE): GateFinding[] {
  const findings: GateFinding[] = []
  for (const file of files) {
    for (const match of file.content.matchAll(SELECTOR_CALL)) {
      const selector = match[2] ?? match[3] ?? match[4] ?? ''
      for (const problem of selectorProblems(selector, catalogue)) {
        findings.push({ file: file.path, line: lineOf(file.content, match.index), message: `${match[1]}('${selector}') ${problem}.` })
      }
    }
    for (const match of file.content.matchAll(/\.getByTestId\(/g)) {
      findings.push({ file: file.path, line: lineOf(file.content, match.index), message: 'getByTestId: a test id is not a catalogued hook, and React takes no new markup (decision D16).' })
    }
  }
  return findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line)
}
