/**
 * One sequence of the random differential test, run on both mounts of the
 * editor in this process: React's (`../react-driver.tsx`, the plugins
 * Document Mode mounts through `@lexical/react`) and the one `qt-rich-editor`
 * makes without React (`web/src/app/editor/lexical-mount.ts`, with the
 * formatting commands, as the component registers them). The same driver
 * performs each action on both, and the Markdown each saves is compared
 * after every action. Any difference is a difference in how the two are
 * wired.
 */

import { registerFormattingCommands } from '@/lib/editor/lexical/plugins/formatting-commands'
import { COMPOSER_TRANSFORMERS } from '@/components/chat/lexical/plugins/MarkdownBridgePlugin'
import { createMarkdownBridgeState, initializeMarkdownBridge } from '@/lib/editor/lexical/plugins/markdown-bridge'
import type { LexicalEditor } from 'lexical'

import { describeAction, type FuzzSequence, type PlacedSelection } from '../../../../web/src/app/editor/pin/fuzz-model'
import { savedMarkdown } from '../../../../web/src/app/editor/pin/lexical-driver'
import { performFuzz, shapesAndSelection } from '../../../../web/src/app/editor/pin/lexical-fuzz'
import { EDITOR_TRANSFORMERS, loadMarkdown, mountLexical } from '../../../../web/src/app/editor/lexical-mount'
import { mount, settle } from '../react-driver'

export interface StepResult {
  /** The action, described; 'open' for the untouched document. */
  action: string
  /** Why the action could not be performed on either side, if it could not. */
  leftOut: string | null
  react: string
  angular: string
  /** The carets after the step, for a report. */
  carets: string
  /** Both trees after the step, when asked for (`FUZZ_TREES`). */
  trees?: string
}

export interface SequenceResult {
  seed: number
  md: string
  steps: StepResult[]
  /** The first step at which the two differ, or -1. */
  differsAt: number
  /** Both editors threw at this step (the sequence ends there and is not a difference), or -1. */
  bothThrewAt: number
  /** One editor threw and the other did not: what was thrown, and by which. Always a difference. */
  oneThrew: string | null
}

/** An editor's tree, written on one line. */
function tree(editor: LexicalEditor): string {
  interface Json { type: string; text?: string; format?: number | string; children?: Json[]; url?: string }
  const write = (node: Json): string => {
    if (node.type === 'text') return `${node.format ? `f${node.format}(` : ''}${JSON.stringify(node.text)}${node.format ? ')' : ''}`
    const inner = (node.children ?? []).map(write).join(', ')
    return `${node.type}${node.url !== undefined ? `<${node.url}>` : ''}${node.children ? `(${inner})` : ''}`
  }
  return write((editor.getEditorState().toJSON() as unknown as { root: Json }).root)
}

const show = (selection: PlacedSelection | null): string =>
  selection ? `${selection.anchor.block}:${selection.anchor.offset}-${selection.focus.block}:${selection.focus.offset}` : 'none'

/** What `work` threw, or null. */
async function thrownBy(work: () => Promise<unknown>): Promise<{ value: unknown; error: string | null }> {
  try {
    return { value: await work(), error: null }
  } catch (error) {
    return { value: undefined, error: error instanceof Error ? error.message : String(error) }
  }
}

export async function runSequence(sequence: FuzzSequence): Promise<SequenceResult> {
  const result: SequenceResult = { seed: sequence.seed, md: sequence.md, steps: [], differsAt: -1, bothThrewAt: -1, oneThrew: null }
  const { editor: react, unmount } = mount()
  const element = document.createElement('div')
  element.contentEditable = 'true'
  document.body.appendChild(element)
  const angularMount = mountLexical(element, {
    namespace: 'differential',
    editable: true,
    tables: true,
    onError: (error) => {
      throw error
    },
    plugins: [registerFormattingCommands],
  })
  const angular = angularMount.editor
  try {
    // Each side loads the document as its host does: React's document editors
    // through `MarkdownBridgePlugin`'s first load, Angular's through
    // `qt-rich-editor`'s own (`loadMarkdown`). An empty document is one of the
    // documents.
    await settle(() =>
      initializeMarkdownBridge(react, createMarkdownBridgeState(sequence.md), {
        transformers: COMPOSER_TRANSFORMERS,
        initialMarkdown: sequence.md,
        input: sequence.md,
      }),
    )
    await settle(() => loadMarkdown(angular, sequence.md, 'document', true))
    await settle(() => {
      react.update(() => {}, { discrete: true })
      angular.update(() => {}, { discrete: true })
    })
    const note = (action: string, leftOut: string | null): boolean => {
      const reactSaved = savedMarkdown(react, COMPOSER_TRANSFORMERS)
      const angularSaved = savedMarkdown(angular, EDITOR_TRANSFORMERS)
      const reactCaret = show(shapesAndSelection(react).selection)
      const angularCaret = show(shapesAndSelection(angular).selection)
      const reactTree = tree(react)
      const angularTree = tree(angular)
      result.steps.push({
        action,
        leftOut,
        react: reactSaved,
        angular: angularSaved,
        carets: `react ${reactCaret} angular ${angularCaret}`,
        trees: process.env.FUZZ_TREES ? `    R ${reactTree}\n    A ${angularTree}` : undefined,
      })
      // The saved Markdown is the proof; the tree and the caret are held too,
      // since a difference there is a difference a later key would show.
      const same = reactSaved === angularSaved && reactTree === angularTree && reactCaret === angularCaret
      if (!same && result.differsAt === -1) result.differsAt = result.steps.length - 1
      return same
    }
    if (!note('open', null)) return result
    for (const action of sequence.actions) {
      const onReact = await thrownBy(() => performFuzz(react, action, settle))
      const onAngular = await thrownBy(() => performFuzz(angular, action, settle))
      if (onReact.error !== null || onAngular.error !== null) {
        if (onReact.error !== null && onAngular.error !== null) {
          result.bothThrewAt = result.steps.length
          return result
        }
        result.oneThrew = `${describeAction(action)}: ${onReact.error !== null ? `React threw: ${onReact.error}` : `Angular threw: ${onAngular.error}`}`
        result.differsAt = result.steps.length
        return result
      }
      if (onReact.value !== onAngular.value) {
        result.steps.push({
          action: describeAction(action),
          leftOut: String(onReact.value),
          react: savedMarkdown(react, COMPOSER_TRANSFORMERS),
          angular: savedMarkdown(angular, EDITOR_TRANSFORMERS),
          carets: `left out: react ${onReact.value} angular ${onAngular.value}`,
        })
        result.differsAt = result.steps.length - 1
        return result
      }
      if (!note(describeAction(action), onReact.value as string | null)) return result
    }
    return result
  } finally {
    angularMount.dispose()
    element.remove()
    unmount()
  }
}

/** A difference, written out for a person. */
export function report(result: SequenceResult): string {
  const lines = [`seed ${result.seed}`, `  document ${JSON.stringify(result.md)}`]
  result.steps.forEach((entry, index) => {
    const mark = index === result.differsAt ? '✗' : ' '
    lines.push(`${mark} ${entry.action}${entry.leftOut ? ` (left out: ${entry.leftOut})` : ''}   [${entry.carets}]`)
    if (entry.trees) lines.push(entry.trees)
    if (index === result.differsAt) {
      lines.push(`    React   ${JSON.stringify(entry.react)}`, `    Angular ${JSON.stringify(entry.angular)}`)
    } else if (index >= result.differsAt - 1 && result.differsAt !== -1) {
      lines.push(`    both    ${JSON.stringify(entry.react)}`)
    }
  })
  if (result.oneThrew) lines.push(`  ${result.oneThrew}`)
  return lines.join('\n')
}
