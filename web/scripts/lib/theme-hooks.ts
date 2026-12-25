/**
 * The theme hook catalogue against Angular markup, for `scripts/check-theme-hooks.ts`.
 *
 * A theme is written against the catalogue (`lib/themes/hooks/`): `qt-*`
 * classes, state classes and `data-*` variant attributes. {@link lintAngularMarkup}
 * fails what a template writes that the catalogue does not list: a hook the
 * catalogue removed, and a literal value of a variant attribute that is not one
 * of its values. Every way of writing one is read: a static attribute,
 * `[attr.data-x]` with any string literal in its expression, and a `host`
 * object. That every catalogued name is written somewhere is `lintMarkup`'s rule.
 *
 * A `qt-*` class that is neither catalogued nor defined by the shared CSS is
 * failed by `scripts/check-qt-classes.mjs`.
 */

import { closedVariantValues, type HookLintIssue, type SourceFile } from '../../../lib/themes/hooks/lint'
import type { HookCatalogue } from '../../../lib/themes/hooks/types'
import { allElements, attributesOf, classesOf, readAngularFile } from './templates'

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
