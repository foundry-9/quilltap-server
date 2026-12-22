/**
 * The theme hook catalogue against Angular markup (5.0 port, spec 2 §5.8).
 * `scripts/check-theme-hooks.ts` runs it beside the TSX half until cutover.
 *
 * A theme is written against the catalogue (`lib/themes/hooks/`): `qt-*`
 * classes, state classes and `data-*` variant attributes. An Angular template
 * must emit the same ones the React markup does, or an installed theme stops
 * matching. Two answers:
 *
 *  - {@link hooksMissingFromWeb}: catalogued hooks, state classes and variant
 *    attributes no Angular file writes yet. Reported until the parity audit
 *    (C1), when the gate is run with `--require-web-hooks` and they fail.
 *  - {@link lintAngularMarkup}: what an Angular template writes that the
 *    catalogue does not list. These fail today: a hook the catalogue removed,
 *    and a literal value of a variant attribute that is not one of its values.
 *    Every way of writing one is read: a static attribute, `[attr.data-x]`
 *    with any string literal in its expression, and a `host` object.
 *
 * A `qt-*` class that is neither catalogued nor defined by the shared CSS is
 * failed by `scripts/check-qt-classes.mjs`, which walks `web/` as it walks the
 * React markup.
 */

import { closedVariantValues, type HookLintIssue, type SourceFile } from '../../../lib/themes/hooks/lint'
import type { HookCatalogue } from '../../../lib/themes/hooks/types'
import { allElements, attributesOf, classesOf, readAngularFile } from './templates'

const QT_TOKEN = /qt-[a-z0-9-]+/g
const DATA_TOKEN = /data-[a-z0-9-]+/g

/** The static part of a composed class: everything up to and including its last `-`. */
function composedPrefix(className: string): string {
  return className.slice(0, className.lastIndexOf('-') + 1)
}

/**
 * Catalogued names no file of `files` writes: hook classes, state classes and
 * variant attributes, each once, in catalogue order. A hook the React markup
 * builds from a prefix (`composedIn`) counts as written when its prefix is.
 */
export function hooksMissingFromWeb(catalogue: HookCatalogue, files: readonly SourceFile[]): string[] {
  const qt = new Set<string>()
  const data = new Set<string>()
  const all = files.map((file) => file.content).join('\n')
  for (const token of all.match(QT_TOKEN) ?? []) qt.add(token)
  for (const token of all.match(DATA_TOKEN) ?? []) data.add(token)
  const missing: string[] = []
  const seen = new Set<string>()
  const report = (name: string) => {
    if (!seen.has(name)) {
      seen.add(name)
      missing.push(name)
    }
  }
  for (const hook of catalogue.hooks) {
    const written = (className: string) => qt.has(className) || (!!hook.composedIn && all.includes(composedPrefix(className)))
    if (!written(hook.className)) report(hook.className)
    for (const state of hook.states ?? []) {
      if (state.kind === 'class' && !written(state.className)) report(state.className)
    }
    for (const variant of hook.variants ?? []) {
      if (!data.has(variant.attribute)) report(variant.attribute)
    }
  }
  return missing
}

/** What the Angular markup of `files` writes that the catalogue does not list. */
export function lintAngularMarkup(catalogue: HookCatalogue, files: readonly SourceFile[]): HookLintIssue[] {
  const issues: HookLintIssue[] = []
  const removed = new Map<string, (typeof catalogue.removed)[number]>(catalogue.removed.map((hook) => [hook.className, hook]))
  const closed = closedVariantValues(catalogue)
  for (const file of files) {
    for (const unit of readAngularFile(file.path, file.content).units) {
      for (const problem of unit.problems) {
        issues.push({ rule: 'markup', file: file.path, line: problem.line, message: `${unit.className}: ${problem.message}` })
      }
      for (const element of allElements(unit)) {
        for (const use of classesOf(element)) {
          const gone = removed.get(use.name)
          if (!gone) continue
          issues.push({
            rule: 'markup',
            className: use.name,
            file: file.path,
            line: use.line,
            message: `\`${use.name}\` was removed from the hook catalogue in version ${gone.removedIn}${gone.replacedBy ? `; write \`${gone.replacedBy}\`` : ''}`,
          })
        }
        for (const attribute of attributesOf(element)) {
          const allowed = closed.get(attribute.name)
          if (!allowed) continue
          for (const value of attribute.values) {
            if (allowed.has(value)) continue
            issues.push({
              rule: 'variant-value',
              file: file.path,
              line: attribute.line,
              message: `\`${attribute.name}="${value}"\` is not a catalogued value (expected one of: ${[...allowed].join(', ')})`,
            })
          }
        }
      }
    }
  }
  return issues
}
