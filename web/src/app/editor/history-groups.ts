/**
 * What one undo takes back.
 */

import { closeHistory } from 'prosemirror-history'
import { Plugin, PluginKey, type Transaction } from 'prosemirror-state'
import { ReplaceStep } from 'prosemirror-transform'

/** On a transaction: it is one character typed (or the end of a composition). */
export const TYPED = 'qtTyped'

/**
 * On a transaction a plugin appends: it is part of the step it follows (a
 * list joined to its neighbour, a pair of format marks made a format), and
 * one undo takes both. An appended transaction that is a step of its own
 * closes the history itself. The value `'shortcut'` says that what is typed
 * next begins a new step.
 */
export const FOLLOWS = 'qtFollows'

type EditKind = 'typed' | 'deleted' | 'other'

function editKind(tr: Transaction): EditKind {
  // A composition (an input method, a phone's keyboard) is typing too.
  if (tr.getMeta(TYPED) || tr.getMeta('composition') !== undefined) return 'typed'
  const [step] = tr.steps
  if (tr.steps.length === 1 && step instanceof ReplaceStep && step.slice.size === 0 && step.to - step.from === 1) {
    return 'deleted'
  }
  return 'other'
}

const groupsKey = new PluginKey<EditKind | null>('qtHistoryGroups')

/**
 * What one undo takes back, as in Lexical's history: a run of typing is one
 * step and a run of single deletions is one step, and anything else (Enter, a
 * key that restructures, a button, a paste) is a step of its own, never joined
 * to the typing before or after it. ProseMirror's history would join whatever
 * happens in the same place within half a second.
 */
export function historyGroups(): Plugin {
  return new Plugin<EditKind | null>({
    key: groupsKey,
    state: {
      init: () => null,
      apply: (tr, last) => {
        if (!tr.docChanged || tr.getMeta('addToHistory') === false) return last
        // Typing after a shortcut is a new step, whichever step the shortcut is in.
        if (tr.getMeta(FOLLOWS)) return tr.getMeta(FOLLOWS) === 'shortcut' ? 'other' : last
        return editKind(tr)
      },
    },
    // Before the history plugin sees the transaction, which is the only place
    // a plugin can say where a history step ends.
    filterTransaction(tr, state) {
      if (tr.docChanged && tr.getMeta('addToHistory') !== false && !tr.getMeta(FOLLOWS)) {
        const kind = editKind(tr)
        if (kind === 'other' || kind !== groupsKey.getState(state)) closeHistory(tr)
      }
      return true
    },
  })
}

