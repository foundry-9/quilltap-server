/**
 * The code editor's keyboard: the counterpart of `CodeBehaviourPlugin` in
 * React's `components/code-editor/CodeEditor.tsx`.
 *
 * - Tab indents and Shift+Tab outdents, by the file's own unit. Escape arms
 *   the next Tab to leave the editor instead: that Tab is not handled, so the
 *   browser moves focus.
 * - Enter keeps the line's indentation, one unit deeper after an opening `{`
 *   or `[`, with the matching closing bracket put on a line of its own.
 * - A closing `}` or `]` typed on a line of indentation steps out one unit.
 *
 * What each key does to the text is planned by `@/lib/editor/code-text`
 * (`planIndent`, `planOutdent`, `planEnter`, `planCloseBracket`), the rules
 * React's editor uses; which braces are structure is the highlighter's say
 * (`./highlight.ts`). Each key is one transaction, so one step of undo.
 */

import { Plugin, PluginKey } from 'prosemirror-state';
import type { EditorView } from 'prosemirror-view';

import { planCloseBracket, planEnter, planIndent, planOutdent, type IndentPlan } from '@/lib/editor/code-text';

import { applyTextEdits, codeText, selectOffsets, selectionOffsets } from './code-document';
import { highlightKey, tokenTypeLookup } from './highlight';

export const codeKeysKey = new PluginKey('qtCodeKeys');

function apply(view: EditorView, plan: IndentPlan): void {
  const tr = applyTextEdits(view.state.tr, plan.edits);
  view.dispatch(selectOffsets(tr, plan.anchor, plan.focus).scrollIntoView());
}

/**
 * The keys above, for an editor whose Tab indents by `indentUnit()`.
 *
 * Returning true makes ProseMirror cancel the key; returning false leaves it
 * to the browser.
 */
export function codeKeysPlugin(indentUnit: () => string): Plugin {
  // Escape arms a Tab that leaves the editor instead of indenting.
  let leaveArmed = false;

  const typeAt = (view: EditorView) => tokenTypeLookup(highlightKey.getState(view.state)?.pieces ?? []);

  return new Plugin({
    key: codeKeysKey,
    props: {
      handleKeyDown(view, event) {
        const key = event.key;
        if (key !== 'Escape' && key !== 'Tab' && key !== 'Shift') leaveArmed = false;
        const chord = event.metaKey || event.ctrlKey || event.altKey;

        if (key === 'Escape') {
          leaveArmed = true;
          return false;
        }

        if (key === 'Tab') {
          if (chord) return false;
          if (leaveArmed || !view.editable) {
            leaveArmed = false;
            return false;
          }
          const { anchor, focus } = selectionOffsets(view.state);
          const text = codeText(view.state.doc);
          apply(view, event.shiftKey ? planOutdent(text, anchor, focus, indentUnit()) : planIndent(text, anchor, focus, indentUnit()));
          return true;
        }

        if (key === 'Enter') {
          if (chord || event.isComposing || !view.editable) return false;
          const { anchor, focus } = selectionOffsets(view.state);
          // Keep the line's indentation; one unit deeper after an opening brace.
          apply(view, planEnter(codeText(view.state.doc), anchor, focus, indentUnit(), typeAt(view)));
          return true;
        }

        if (key === '}' || key === ']') {
          // A closing brace typed on a line of indentation alone steps out one unit.
          if (event.isComposing || event.metaKey || (event.ctrlKey && !event.altKey) || !view.editable) return false;
          const { anchor, focus } = selectionOffsets(view.state);
          const plan = planCloseBracket(codeText(view.state.doc), anchor, focus, indentUnit(), key, typeAt(view));
          if (!plan) return false;
          apply(view, plan);
          return true;
        }

        return false;
      },
    },
  });
}
