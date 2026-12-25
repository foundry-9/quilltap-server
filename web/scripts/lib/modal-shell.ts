/**
 * One modal shell. Three rules:
 *
 *  1. A modal is `qt-modal` or `qt-wizard-modal`. No other component draws an
 *     overlay: an element that writes the class `qt-dialog-overlay`, or both
 *     `fixed` and `inset-0`, fails unless its component is one of the two
 *     shells (the component whose selector is `qt-modal` or `qt-wizard-modal`)
 *     or its file is on {@link OVERLAY_ALLOWLIST} with the reason it is not a
 *     dialog the shell should own. Each shell selector has one component.
 *  2. A dialog keeps typed work. A template that renders `<qt-modal>` or
 *     `<qt-wizard-modal>` and holds an `<input>`, `<textarea>`, `<select>` or
 *     an editor (a tag ending in `-editor`) binds `dirty` on every such modal:
 *     the draft against its opening value, or `[dirty]="false"` for a modal
 *     whose inputs hold nothing worth guarding (a picker, a search). A modal
 *     with a place for prose in it (a `<textarea>`, a `qt-markdown-field`, a
 *     tag ending in `-editor` or `-text-field`) may not say `false`, unless its
 *     file is on {@link UNGUARDED_PROSE_ALLOWLIST} with the reason.
 *  3. A dialog covers the workspace pane that opened it, so nothing reaches
 *     for the window's body itself. A file that names `document.body` fails
 *     unless it is on {@link BODY_ALLOWLIST} with the reason it belongs to the
 *     whole window. Not caught: a body held in a variable under another name.
 *
 * An allowlist entry whose file no longer needs it fails as stale.
 */

import ts from 'typescript'

import type { GateFile, GateFinding } from './files'
import { allElements, classesOf, readAngularFile, type MarkupElement } from './templates'

/** The two shells' selectors. */
export const SHELL_SELECTORS = ['qt-modal', 'qt-wizard-modal'] as const

/** Files allowed to draw a full-screen overlay without the shell, each with its reason. */
export const OVERLAY_ALLOWLIST = new Map<string, string>([
  [
    'web/src/app/startup/instance-lock-gate.ts',
    'a blocked state of the whole window, not a dialog: another Quilltap holds the database, there is nothing to dismiss and nothing behind it to return to',
  ],
  [
    'web/src/app/startup/version-guard-gate.ts',
    'a blocked state of the whole window, not a dialog: this Quilltap is older than the database, there is nothing to dismiss and nothing behind it to return to',
  ],
  [
    'web/src/app/surfaces/theme-specimens/specimens/page-specimens.ts',
    'the specimen gallery: draws the dialog hooks inside a contained stage, never opens one',
  ],
  ['web/src/app/surfaces/library/full-screen-image-viewer.ts', 'the picture viewer: window-wide by decision, a different shell'],
  ['web/src/app/surfaces/library/image-detail-modal.ts', 'the picture detail viewer: window-wide by decision, a different shell'],
])

/** Files allowed to name `document.body`, each with the reason it belongs to the whole window. */
export const BODY_ALLOWLIST = new Map<string, string>([
  [
    'web/src/app/ui/dialog-layer.ts',
    'the dialog layer itself: `windowContainer()` is the one place that hands out the window, to the shell, the dialog service and the window-level pieces (tooltip, floating dialog, menus)',
  ],
  [
    'web/src/app/testing/dom.ts',
    'spec helpers, never shipped: a fixture is mounted in the document so focus and document listeners work, and the body is cleared between specs',
  ],
])

/** Files whose dialog holds prose and says `[dirty]="false"`, each with what that costs or why it costs nothing. */
export const UNGUARDED_PROSE_ALLOWLIST = new Map<string, string>([
  ['web/src/app/surfaces/salon-staff/held-roll-dialog.ts', 'nothing dismisses it: no Escape, no backdrop, no close button'],
  ['web/src/app/surfaces/aurora/groups/create-group-dialog.ts', 'to convert: Escape closes it unasked, the backdrop does not'],
  ['web/src/app/surfaces/library/document-file-dialogs.ts', 'to convert: Escape and the backdrop close the description dialog unasked'],
  ['web/src/app/surfaces/settings-cards/templates/template-form-dialog.ts', 'to convert: Escape closes it unasked, the backdrop does not'],
  ['web/src/app/surfaces/wardrobe/import-from-image-modal.ts', 'to convert: Escape closes it unasked between runs'],
  ['web/src/app/surfaces/wardrobe/import-from-instructions-modal.ts', 'to convert: Escape closes it unasked between runs'],
])

function isShellSelector(selector: string | null): boolean {
  return selector !== null && selector.split(',').some((part) => (SHELL_SELECTORS as readonly string[]).includes(part.trim()))
}

function drawsOverlay(element: MarkupElement): boolean {
  const names = new Set(classesOf(element).map((use) => use.name))
  return names.has('qt-dialog-overlay') || (names.has('fixed') && names.has('inset-0'))
}

const DRAFT_TAGS = new Set(['input', 'textarea', 'select'])

function holdsDraft(element: MarkupElement): boolean {
  return DRAFT_TAGS.has(element.tag) || /-editor$/.test(element.tag)
}

function holdsProse(element: MarkupElement): boolean {
  return element.children.some((child) => child.tag === 'textarea' || /-(editor|markdown-field|text-field)$/.test(child.tag) || holdsProse(child))
}

function saysNeverDirty(element: MarkupElement): boolean {
  return element.bindings.some((binding) => binding.name === 'dirty' && binding.source.trim() === 'false')
}

function bindsDirty(element: MarkupElement): boolean {
  return 'dirty' in element.attrs || element.bindings.some((binding) => binding.name === 'dirty')
}

/** The lines on which `source` names `document.body` (also `this.document.body`, `doc.body` is not read). */
export function bodyReferenceLines(path: string, source: string): number[] {
  if (!/\bbody\b/.test(source)) return []
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const lines: number[] = []
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAccessExpression(node) && node.name.text === 'body') {
      const owner = node.expression
      const named =
        (ts.isIdentifier(owner) && owner.text === 'document') ||
        (ts.isPropertyAccessExpression(owner) && owner.name.text === 'document')
      if (named) lines.push(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
  return lines
}

export interface ModalShellOptions {
  overlayAllowlist?: ReadonlyMap<string, string>
  bodyAllowlist?: ReadonlyMap<string, string>
  proseAllowlist?: ReadonlyMap<string, string>
}

/** Every breach of the three rules in `files`, and every stale allowlist entry. */
export function modalShellFindings(files: readonly GateFile[], options: ModalShellOptions = {}): GateFinding[] {
  const overlayAllowlist = options.overlayAllowlist ?? OVERLAY_ALLOWLIST
  const bodyAllowlist = options.bodyAllowlist ?? BODY_ALLOWLIST
  const proseAllowlist = options.proseAllowlist ?? UNGUARDED_PROSE_ALLOWLIST
  const findings: GateFinding[] = []
  const shells = new Map<string, string[]>()
  const overlayFiles = new Set<string>()
  const bodyFiles = new Set<string>()
  const proseFiles = new Set<string>()

  for (const file of files) {
    for (const unit of readAngularFile(file.path, file.content).units) {
      for (const problem of unit.problems) findings.push({ file: file.path, line: problem.line, message: `${unit.className}: ${problem.message}` })
      const shell = isShellSelector(unit.selector)
      if (shell) {
        for (const selector of (unit.selector ?? '').split(',').map((part) => part.trim())) {
          if ((SHELL_SELECTORS as readonly string[]).includes(selector)) shells.set(selector, [...(shells.get(selector) ?? []), file.path])
        }
      }
      const elements = allElements(unit)

      // Rule 1.
      for (const element of elements) {
        if (!drawsOverlay(element)) continue
        overlayFiles.add(file.path)
        if (shell || overlayAllowlist.has(file.path)) continue
        findings.push({
          file: file.path,
          line: element.line,
          message: `${unit.className} draws its own overlay (\`qt-dialog-overlay\` or \`fixed inset-0\`): a modal is \`<qt-modal>\` or \`<qt-wizard-modal>\``,
        })
      }

      // Rule 2.
      const modals = elements.filter((element) => (SHELL_SELECTORS as readonly string[]).includes(element.tag))
      if (modals.length > 0 && elements.some(holdsDraft)) {
        for (const modal of modals) {
          if (bindsDirty(modal)) continue
          findings.push({
            file: file.path,
            line: modal.line,
            message: `${unit.className}: this \`<${modal.tag}>\` holds inputs and binds no \`dirty\`: bind the draft against its opening value, or \`[dirty]="false"\` when nothing typed is worth guarding`,
          })
        }
      }

      for (const modal of modals) {
        if (!saysNeverDirty(modal) || !holdsProse(modal)) continue
        proseFiles.add(file.path)
        if (proseAllowlist.has(file.path)) continue
        findings.push({
          file: file.path,
          line: modal.line,
          message: `${unit.className}: this \`<${modal.tag}>\` holds a place for prose and says \`[dirty]="false"\`: bind the draft against its opening value, or closing throws the words away unasked`,
        })
      }
    }

    // Rule 3.
    const lines = bodyReferenceLines(file.path, file.content)
    if (lines.length > 0) {
      bodyFiles.add(file.path)
      if (!bodyAllowlist.has(file.path)) {
        for (const line of lines) {
          findings.push({
            file: file.path,
            line,
            message: '`document.body` is named here: a dialog goes through the shell, which places it in the pane that opened it',
          })
        }
      }
    }
  }

  for (const [selector, paths] of shells) {
    if (paths.length > 1) {
      for (const path of paths) findings.push({ file: path, line: 1, message: `\`${selector}\` is declared by ${paths.length} components (${paths.join(', ')}): the shell is one component` })
    }
  }
  for (const [path, reason] of overlayAllowlist) {
    if (!overlayFiles.has(path)) findings.push({ file: path, line: 1, message: `stale OVERLAY_ALLOWLIST entry (“${reason}”): the file draws no overlay any more; remove it` })
  }
  for (const [path, reason] of bodyAllowlist) {
    if (!bodyFiles.has(path)) findings.push({ file: path, line: 1, message: `stale BODY_ALLOWLIST entry (“${reason}”): the file no longer names document.body; remove it` })
  }
  for (const [path, reason] of proseAllowlist) {
    if (!proseFiles.has(path)) findings.push({ file: path, line: 1, message: `stale UNGUARDED_PROSE_ALLOWLIST entry (“${reason}”): the dialog guards its words now, or holds none; remove it` })
  }
  return findings
}
