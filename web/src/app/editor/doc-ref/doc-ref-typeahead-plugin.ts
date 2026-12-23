/**
 * The `#` document-reference typeahead: `DocReferenceTypeaheadPlugin`
 * (`components/chat/lexical/plugins/DocReferenceTypeaheadPlugin.tsx`) on the
 * Lexical editor Angular mounts. The trigger, the debounce and the pick are
 * React's, line for line; the menu is drawn by `../typeahead/typeahead.ts`.
 *
 * Type `#` and part of a file name, and a menu of Scriptorium documents opens
 * beneath the cursor, narrowing as you type. Enter, Tab or a click takes the
 * highlighted document; what lands is a chip (`DocumentReferenceDataNode`) and
 * a space. Sent in a Salon message, the chip tells the answering character
 * which document was meant (`lib/chat/context/doc-references-section.ts`); in a
 * document it is simply a reference to another one.
 *
 * Where a trigger starts is decided in `lib/doc-references/trigger.ts` — `#`
 * must open a word and be followed by a file-name character, so a Markdown
 * heading and a bare `#` type as they always have. Matching is the server's
 * (`GET /api/v1/mount-points?action=search-files`): file names and paths only,
 * best match first. The query is debounced, and the last list stays on screen
 * while the next one loads, so the menu does not blink on every keystroke.
 *
 * Mounted in the Salon composer and Document Mode's rich editor, and only while
 * the `composerDocReferences` chat setting is on. The setting gates the typed
 * trigger alone: a reference already in the text is still a chip.
 */

import { signal, type EnvironmentInjector } from '@angular/core'
import {
  $createTextNode,
  COMMAND_PRIORITY_CRITICAL,
  KEY_ENTER_COMMAND,
  KEY_TAB_COMMAND,
  mergeRegister,
  type LexicalEditor,
  type TextNode,
} from 'lexical'

import { encodeDocReferenceUri } from '@/lib/chat/parse-doc-references'
import type { DocReferenceCandidate } from '@/lib/doc-references/search'
import { findDocReferenceTrigger } from '@/lib/doc-references/trigger'
import { $createDocumentReferenceDataNode } from '@/lib/editor/lexical/doc-reference'
import { $isGluedToPreviousRun, $textBeforeCursor } from '@/lib/editor/lexical/trigger-context'
import { toMenuTextMatch } from '@/lib/editor/lexical/typeahead-shell'

import type { EditorPlugin } from '../lexical-mount'
import { registerTypeahead, type MenuTextMatch } from '../typeahead/typeahead'

/** Rows asked for; the menu scrolls with the keyboard beyond what fits. */
const MENU_LIMIT = 12

/** How long typing must pause before the server is asked. */
const SEARCH_DEBOUNCE_MS = 120

/** Its own history entry, so one undo takes the chip away and gives `#query` back. */
export const DOC_REFERENCE_TAG = 'doc-reference-commit'

const LISTBOX_ID = 'qt-doc-reference-typeahead-listbox'
const EMPTY_LABEL = 'No such document upon the shelves'
const LOADING_LABEL = 'Consulting the catalogue…'
const ERROR_LABEL = 'The catalogue could not be reached'

export type { DocReferenceCandidate }

/**
 * Where the menu gets its documents. React's plugin runs the search query
 * itself (`queryKeys.mountPoints.fileSearch(term, limit)`, good for fifteen
 * seconds); an editor plugin is not in an injection context, so the editor's
 * owner supplies it. The four readers are read reactively (a signal, or a
 * function that reads signals).
 *
 * The source should keep the last list up while the next one loads, but only
 * a list for the same query still being typed (`isSameQueryInProgress`,
 * `lib/doc-references/search.ts`): a list left over from an earlier `#` is
 * never offered.
 */
export interface DocReferenceSource {
  /**
   * The term to search for now, once typing has paused: file names and paths
   * matching `term`, at most `limit`. An empty term asks for nothing (the
   * menu is closed).
   */
  search(term: string, limit: number): void
  /** The list for the term last asked for; `undefined` while there is none. */
  results: () => readonly DocReferenceCandidate[] | undefined
  isPending: () => boolean
  isFetching: () => boolean
  isError: () => boolean
}

export interface DocRefTypeaheadOptions {
  /**
   * Where the documents come from, read live. Null wherever the typed trigger
   * is off (the `composerDocReferences` chat setting): the plugin is inert, as
   * React's is unmounted. A reference already in the text is still a chip.
   */
  source: () => DocReferenceSource | null
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector
}

export function docRefTypeaheadPlugin(options: DocRefTypeaheadOptions): EditorPlugin {
  const { injector } = options

  return (editor: LexicalEditor) => {
    /** `query` of React's menu: what `onQueryChange` last reported. */
    let query: string | null = null

    /**
     * The query, settled: it follows `query` once typing has paused. A closed menu
     * (`null`) settles on the next tick rather than after the pause, so a menu
     * opened again never starts from the last one's query.
     */
    const debounced = signal<string | null>(null)
    let timer: ReturnType<typeof setTimeout> | undefined
    const settledQuery = (): string | null => {
      const settled = debounced()
      return query === null ? null : settled
    }
    const searchTerm = (): string => settledQuery()?.trim() ?? ''

    const setQuery = (value: string | null): void => {
      // The pause is counted from the last change of the query, not from the
      // last update of the editor.
      if (value === query) return
      query = value
      clearTimeout(timer)
      timer = setTimeout(
        () => {
          debounced.set(value)
          // React's search is keyed by the settled term; the source is told it.
          options.source()?.search(value?.trim() ?? '', MENU_LIMIT)
        },
        value === null ? 0 : SEARCH_DEBOUNCE_MS,
      )
    }

    /** React unmounts the menu while the setting is off, and its state goes with it. */
    const enabled = (): boolean => {
      const mounted = options.source() !== null
      if (!mounted && (query !== null || debounced() !== null)) {
        query = null
        clearTimeout(timer)
        debounced.set(null)
      }
      return mounted
    }

    const listed = (): readonly DocReferenceCandidate[] => {
      if (query === null || searchTerm().length === 0) return []
      return options.source()?.results() ?? []
    }

    const triggerFn = (text: string, activeEditor: LexicalEditor): MenuTextMatch | null => {
      if (activeEditor.isComposing()) return null

      const match = findDocReferenceTrigger(text)
      if (!match) return null

      const current = $textBeforeCursor()
      if (!current) return null
      if ($isGluedToPreviousRun(current.node, match.start)) return null

      return toMenuTextMatch(text, match)
    }

    const onSelectOption = (
      candidate: DocReferenceCandidate,
      nodeToReplace: TextNode | null,
      closeMenu: () => void,
    ): void => {
      editor.update(
        () => {
          if (!nodeToReplace) return
          // The node Lexical split off holds exactly `#query`.
          const chip = $createDocumentReferenceDataNode({
            mountPointId: candidate.mountPointId,
            path: candidate.relativePath,
            // Parentheses in a path would end the Markdown link early.
            uri: encodeDocReferenceUri(candidate.uri),
            displayName: candidate.relativePath,
          })
          // A chip is a word: it takes its trailing space with it.
          const space = $createTextNode(' ')
          nodeToReplace.replace(chip)
          chip.insertAfter(space)
          space.select(1, 1)
        },
        { tag: DOC_REFERENCE_TAG },
      )
      closeMenu()
    }

    // "Loading" is only a list that has nothing to show yet: the debounce has not
    // caught up with the typing, or the first answer is still on its way.
    const loading = (): boolean => {
      const source = options.source()
      if (!source) return false
      const waiting =
        query !== null &&
        (query !== settledQuery() || (searchTerm().length > 0 && (source.isPending() || source.isFetching())))
      return waiting && listed().length === 0
    }

    const typeahead = registerTypeahead<DocReferenceCandidate>(editor, {
      injector,
      listboxId: LISTBOX_ID,
      // Paths are long and store names longer: this menu is wider than the rest,
      // and it is the store name that gives way, not the path.
      menuClass: 'qt-typeahead-menu-documents',
      enabled,
      triggerFn,
      options: () => listed(),
      row: (candidate) => ({
        key: candidate.linkId,
        icon: 'file',
        label: candidate.relativePath,
        detail: candidate.mountPointName,
      }),
      emptyLabel: () => (loading() ? LOADING_LABEL : options.source()?.isError() ? ERROR_LABEL : EMPTY_LABEL),
      onSelectOption,
      onQueryChange: setQuery,
      commandPriority: COMMAND_PRIORITY_CRITICAL,
    })

    /**
     * Holds Enter and Tab while the first list is still on its way, so `#scen` +
     * Enter typed before the catalogue answers does not send the draft with the
     * fragment in it. Escape closes the menu and releases both keys.
     *
     * React mounts these two handlers from its menu's render, so they exist only
     * while the menu is on screen and loading; here they are registered once and
     * ask the same two things at each key.
     */
    const hold = (event: KeyboardEvent | null): boolean => {
      if (!typeahead.isOpen() || !loading()) return false
      event?.preventDefault()
      return true
    }

    return mergeRegister(
      editor.registerCommand(KEY_ENTER_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_TAB_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
      () => {
        clearTimeout(timer)
        typeahead.destroy()
      },
    )
  }
}
