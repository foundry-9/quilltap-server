/**
 * Accessible names in Angular templates (5.0 port, spec 2 §5.8): no unnamed
 * form control, button or dialog. The check is of the markup as written, so it
 * runs with no browser; axe (A8) looks at the rendered page.
 *
 *  - A form control (`input`, `select`, `textarea`) is named by `aria-label`
 *    or `aria-labelledby` (static or bound), by a `<label>` around it, or by a
 *    `<label for>` in the same template that names its `id`. `title` and
 *    `placeholder` are not names. An `input` of type `hidden` needs none; one
 *    of type `submit`, `button` or `reset` is named by `value`, and one of
 *    type `image` by `alt`.
 *  - A button (`<button>`, or anything with `role="button"`) is named by
 *    `aria-label` / `aria-labelledby`, or by text it holds: its own, a
 *    child's, an interpolation, an `<img alt>`, projected content
 *    (`<ng-content>`), or a child component that is not one of the
 *    decorative ones below. `title` alone is not a name.
 *  - A dialog (`<dialog>`, `role="dialog"`, `role="alertdialog"`) is named by
 *    `aria-label` or `aria-labelledby`. The modal shells (`qt-modal`,
 *    `qt-wizard-modal`) are not checked here: on them `role` is an input, not
 *    an ARIA attribute, and the shell labels the dialog it draws by its title
 *    (or by the `<qt-modal-title>` of a headerless one).
 */

import type { GateFile, GateFinding } from './files'
import { SHELL_SELECTORS } from './modal-shell'
import { readAngularFile, type AngularUnit, type MarkupElement } from './templates'

/** Child components that draw a picture and say nothing: a button holding only these has no name. */
export const DECORATIVE_COMPONENTS = new Set(['qt-icon', 'qt-glyph', 'qt-spinner', 'qt-avatar', 'svg'])

const NAMING_ATTRIBUTES = ['aria-label', 'aria-labelledby']
/** The property spellings Angular accepts for the same two attributes. */
const NAMING_PROPERTIES = new Set(['aria-label', 'aria-labelledby', 'ariaLabel', 'ariaLabelledBy', 'ariaLabelledby'])

function hasNamingAttribute(element: MarkupElement): boolean {
  if (NAMING_ATTRIBUTES.some((name) => (element.attrs[name] ?? '').trim() !== '')) return true
  return element.bindings.some((binding) => NAMING_PROPERTIES.has(binding.name) && binding.source.trim() !== '')
}

/** A static value, or the source of a binding, for one of `names`; null when the element has neither. */
function valueOrSource(element: MarkupElement, names: readonly string[]): string | null {
  for (const name of names) {
    const fixed = element.attrs[name]
    if (fixed !== undefined && fixed.trim() !== '') return `=${fixed.trim()}`
  }
  for (const binding of element.bindings) {
    if (names.includes(binding.name) && binding.source.trim() !== '') return `[${binding.source.replace(/\s+/g, '')}]`
  }
  return null
}

function roleOf(element: MarkupElement): string {
  return (element.attrs.role ?? '').trim().toLowerCase()
}

function holdsText(element: MarkupElement): boolean {
  if (element.texts.length > 0 || element.hasBoundText) return true
  return element.children.some((child) => {
    if (child.tag === 'ng-content' || child.tag === 'ng-container' || child.tag === 'ng-template') {
      return child.tag === 'ng-content' || holdsText(child) || child.bindings.length > 0
    }
    if (child.tag === 'img') return (child.attrs.alt ?? '').trim() !== '' || child.bindings.some((b) => b.name === 'alt')
    if (DECORATIVE_COMPONENTS.has(child.tag)) return false
    if (hasNamingAttribute(child) && child.attrs['aria-hidden'] !== 'true') return true
    // Another component may render words; a plain element must hold some itself.
    if (child.tag.includes('-')) return true
    return holdsText(child)
  })
}

function unitFindings(file: string, unit: AngularUnit): GateFinding[] {
  const findings: GateFinding[] = []
  const labelTargets = new Set<string>()
  const collectLabels = (element: MarkupElement) => {
    if (element.tag === 'label') {
      const target = valueOrSource(element, ['for', 'htmlFor'])
      if (target !== null) labelTargets.add(target)
    }
    for (const child of element.children) collectLabels(child)
  }
  for (const element of unit.elements) collectLabels(element)

  const visit = (element: MarkupElement, insideLabel: boolean) => {
    const role = roleOf(element)
    const tag = element.tag
    const fail = (what: string, how: string) =>
      findings.push({ file, line: element.line, message: `${unit.className}: ${what} has no accessible name: ${how}` })

    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      const type = (element.attrs.type ?? 'text').trim().toLowerCase()
      const id = valueOrSource(element, ['id'])
      const named =
        hasNamingAttribute(element) ||
        insideLabel ||
        (id !== null && labelTargets.has(id)) ||
        (tag === 'input' && type === 'hidden') ||
        (tag === 'input' && ['submit', 'button', 'reset'].includes(type) && valueOrSource(element, ['value']) !== null) ||
        (tag === 'input' && type === 'image' && valueOrSource(element, ['alt']) !== null)
      if (!named) fail(`<${tag}>`, 'give it `aria-label` or `aria-labelledby`, put it inside its `<label>`, or point a `<label for>` at its `id`')
    }

    if (tag === 'button' || role === 'button') {
      if (!hasNamingAttribute(element) && !holdsText(element)) {
        fail(tag === 'button' ? '<button>' : `<${tag} role="button">`, 'give it text, or `aria-label` when it shows only an icon')
      }
    }

    const isShell = (SHELL_SELECTORS as readonly string[]).includes(tag)
    if (!isShell && (tag === 'dialog' || role === 'dialog' || role === 'alertdialog')) {
      if (!hasNamingAttribute(element)) fail(tag === 'dialog' ? '<dialog>' : `<${tag} role="${role}">`, 'give it `aria-labelledby` naming its heading, or `aria-label`')
    }

    for (const child of element.children) visit(child, insideLabel || tag === 'label')
  }
  for (const element of unit.elements) visit(element, false)

  if (unit.host) {
    const role = roleOf(unit.host)
    if ((role === 'dialog' || role === 'alertdialog') && !hasNamingAttribute(unit.host)) {
      findings.push({
        file,
        line: unit.host.line,
        message: `${unit.className}: its host has role="${role}" and no accessible name: bind \`[attr.aria-labelledby]\` or \`[attr.aria-label]\` in \`host\``,
      })
    }
  }
  return findings
}

/** Every unnamed form control, button and dialog in the templates of `files`. */
export function a11yNameFindings(files: readonly GateFile[]): GateFinding[] {
  const findings: GateFinding[] = []
  for (const file of files) {
    for (const unit of readAngularFile(file.path, file.content).units) {
      for (const problem of unit.problems) findings.push({ file: file.path, line: problem.line, message: `${unit.className}: ${problem.message}` })
      findings.push(...unitFindings(file.path, unit))
    }
  }
  return findings
}
