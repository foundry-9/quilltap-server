'use client'

/**
 * Shared typeahead shell — the hook and the insertion helpers.
 *
 * Two deltas from what `composer-typeahead.md` Phase 1 originally described,
 * both introduced by the emoji layer that built this shell:
 *
 * 1. Insertion takes a `trailingSpace` option (`$insertTypeaheadText()`), and
 *    emoji uses the no-space preset, `$insertWithoutTrailingSpace()`. Chips
 *    want the space; emoji does not.
 * 2. The shell does NOT own trigger detection. A consumer hands it a
 *    precomputed match, so the "where does the trigger start and end" decision
 *    stays in framework-free logic that quilltap-v5 can copy (for emoji, that is
 *    `lib/char-insert/trigger.ts`). `LexicalTypeaheadMenuPlugin`'s `triggerFn` becomes
 *    a thin adapter that converts such a match into a `MenuTextMatch`.
 *
 * @module components/chat/lexical/typeahead/useTypeaheadShell
 */

import { useCallback } from 'react'
import { MenuOption } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import type { MenuRenderFn, MenuTextMatch } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import type { TextNode } from 'lexical'

import { MenuPortal } from './MenuPortal'
import type { TypeaheadInsertOptions, TypeaheadRow } from './types'

/** A menu option carrying both its presentation and the value it commits. */
export class TypeaheadOption<TPayload> extends MenuOption {
  readonly row: TypeaheadRow
  readonly payload: TPayload

  constructor(row: TypeaheadRow, payload: TPayload) {
    super(row.key)
    this.row = row
    this.payload = payload
  }
}

// The framework-free half moved to `lib/editor/lexical/typeahead-shell.ts`, which the Angular editor shares (5.0 port, A7).
export {
  $insertTypeaheadText,
  $insertWithoutTrailingSpace,
  toMenuTextMatch,
  type ShellTriggerMatch,
} from '@/lib/editor/lexical/typeahead-shell'
import { toMenuTextMatch } from '@/lib/editor/lexical/typeahead-shell'

interface TypeaheadShellOptions {
  /** Stable DOM id for the listbox; the plugin points `aria-activedescendant` at it. */
  listboxId: string
  /** Shown when the query matches nothing. */
  emptyLabel: string
  /** An extra class on the menu surface (see `MenuPortal`). */
  menuClassName?: string
  /**
   * The contenteditable that keeps focus while the menu is open — normally
   * `editor.getRootElement()`. Supplying it is what makes the menu announce
   * itself; omitting it renders a menu no screen reader can follow.
   */
  activeDescendantTarget?: HTMLElement | null
}

/**
 * Build the `menuRenderFn` for `LexicalTypeaheadMenuPlugin`. Consumers supply
 * options whose `row` describes how each line looks; everything about the
 * surface, the empty state, and the ARIA wiring lives here.
 */
export function useTypeaheadShell<TPayload>({
  listboxId,
  emptyLabel,
  menuClassName,
  activeDescendantTarget,
}: TypeaheadShellOptions): MenuRenderFn<TypeaheadOption<TPayload>> {
  return useCallback<MenuRenderFn<TypeaheadOption<TPayload>>>(
    (anchorElementRef, { selectedIndex, selectOptionAndCleanUp, setHighlightedIndex, options }) => (
      <MenuPortal
        anchorElementRef={anchorElementRef}
        rows={options.map((option) => option.row)}
        selectedIndex={selectedIndex}
        onSelect={(index) => {
          const option = options[index]
          if (option) selectOptionAndCleanUp(option)
        }}
        onHighlight={setHighlightedIndex}
        emptyLabel={emptyLabel}
        listboxId={listboxId}
        menuClassName={menuClassName}
        activeDescendantTarget={activeDescendantTarget}
      />
    ),
    [listboxId, emptyLabel, menuClassName, activeDescendantTarget],
  )
}
