'use client'

/**
 * DocReferenceTypeaheadPlugin
 *
 * Type `#` and part of a file name, and a menu of Scriptorium documents opens
 * beneath the cursor, narrowing as you type. Enter, Tab or a click takes the
 * highlighted document; what lands is a chip (`DocumentReferenceNode`) and a
 * space. Sent in a Salon message, the chip tells the answering character which
 * document was meant (`lib/chat/context/doc-references-section.ts`); in a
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
 *
 * @module components/chat/lexical/plugins/DocReferenceTypeaheadPlugin
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import type { JSX } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import type { MenuRenderFn, MenuTextMatch } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import {
  $createTextNode,
  COMMAND_PRIORITY_CRITICAL,
  KEY_ENTER_COMMAND,
  KEY_TAB_COMMAND,
  type LexicalEditor,
  type TextNode,
} from 'lexical'

import { Icon } from '@/components/ui/icon'
import { useChatSettingsQuery } from '@/hooks/useChatSettingsQuery'
import { apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { findDocReferenceTrigger } from '@/lib/doc-references/trigger'
import { encodeDocReferenceUri } from '@/lib/chat/parse-doc-references'
import { GuardedTypeaheadMenuPlugin } from '../typeahead/GuardedTypeaheadMenuPlugin'
import { TypeaheadOption, useTypeaheadShell, toMenuTextMatch } from '../typeahead/useTypeaheadShell'
import { $textBeforeCursor, $isGluedToPreviousRun } from '../typeahead/trigger-context'
import { $createDocumentReferenceNode } from '../nodes/DocumentReferenceNode'

/** Rows asked for; the menu scrolls with the keyboard beyond what fits. */
const MENU_LIMIT = 12

/** How long typing must pause before the server is asked. */
const SEARCH_DEBOUNCE_MS = 120

/** Its own history entry, so one undo takes the chip away and gives `#query` back. */
const DOC_REFERENCE_TAG = 'doc-reference-commit'

const LISTBOX_ID = 'qt-doc-reference-typeahead-listbox'
const EMPTY_LABEL = 'No such document upon the shelves'
const LOADING_LABEL = 'Consulting the catalogue…'
const ERROR_LABEL = 'The catalogue could not be reached'

/** One document as `?action=search-files` returns it. */
export interface DocReferenceCandidate {
  mountPointId: string
  mountPointName: string
  fileId: string
  linkId: string
  fileName: string
  relativePath: string
  uri: string
}

interface SearchFilesResponse {
  results?: DocReferenceCandidate[]
}

/**
 * The query, settled: it follows `value` once typing has paused. A closed menu
 * (`null`) settles on the next tick rather than after the pause, so a menu
 * opened again never starts from the last one's query.
 */
function useDebouncedQuery(value: string | null, delayMs: number): string | null {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), value === null ? 0 : delayMs)
    return () => clearTimeout(timer)
  }, [value, delayMs])
  return value === null ? null : debounced
}

/** Whether one search term narrows or widens the other — the same query, still being typed. */
function isSameQueryInProgress(previous: unknown, current: string): boolean {
  if (typeof previous !== 'string' || previous.length === 0 || current.length === 0) return false
  const a = previous.toLowerCase()
  const b = current.toLowerCase()
  return a.startsWith(b) || b.startsWith(a)
}

/**
 * Holds Enter and Tab while the first list is still on its way, so `#scen` +
 * Enter typed before the catalogue answers does not send the draft with the
 * fragment in it. Escape closes the menu and releases both keys.
 */
function HoldCommitKeys({ editor }: { editor: LexicalEditor }): null {
  useEffect(() => {
    const hold = (event: KeyboardEvent | null) => {
      event?.preventDefault()
      return true
    }
    const releaseEnter = editor.registerCommand(KEY_ENTER_COMMAND, hold, COMMAND_PRIORITY_CRITICAL)
    const releaseTab = editor.registerCommand(KEY_TAB_COMMAND, hold, COMMAND_PRIORITY_CRITICAL)
    return () => {
      releaseEnter()
      releaseTab()
    }
  }, [editor])
  return null
}

export function DocReferenceTypeaheadPlugin(): JSX.Element | null {
  const { data: chatSettings } = useChatSettingsQuery()
  const enabled = chatSettings?.composerDocReferences ?? true
  if (!enabled) return null
  return <DocReferenceMenu />
}

function DocReferenceMenu(): JSX.Element {
  const [editor] = useLexicalComposerContext()
  const [query, setQuery] = useState<string | null>(null)
  const [rootElement, setRootElement] = useState<HTMLElement | null>(null)
  const settledQuery = useDebouncedQuery(query, SEARCH_DEBOUNCE_MS)
  const searchTerm = settledQuery?.trim() ?? ''

  useEffect(() => editor.registerRootListener((next) => setRootElement(next)), [editor])

  const { data, isPending, isFetching, isError } = useQuery({
    queryKey: queryKeys.mountPoints.fileSearch(searchTerm, MENU_LIMIT),
    queryFn: ({ signal }) =>
      apiFetch<SearchFilesResponse>(
        `/api/v1/mount-points?action=search-files&q=${encodeURIComponent(searchTerm)}&limit=${MENU_LIMIT}`,
        { signal },
      ),
    enabled: searchTerm.length > 0,
    // The shelves change while a chat is open; a list is good for a short while.
    staleTime: 15_000,
    // Keep the last list up while the next one loads, so the menu does not
    // blink on every keystroke — but only a list for the same query still being
    // typed. A list left over from an earlier `#` is never offered.
    placeholderData: (previousData, previousQuery) =>
      isSameQueryInProgress(previousQuery?.queryKey[2], searchTerm) ? previousData : undefined,
  })

  const options = useMemo(() => {
    if (query === null || searchTerm.length === 0) return []
    return (data?.results ?? []).map(
      (candidate) =>
        new TypeaheadOption<DocReferenceCandidate>(
          {
            key: candidate.linkId,
            glyph: <Icon name="file" className="w-4 h-4" />,
            label: candidate.relativePath,
            detail: candidate.mountPointName,
          },
          candidate,
        ),
    )
  }, [data, query, searchTerm])

  const triggerFn = useCallback((text: string, activeEditor: LexicalEditor): MenuTextMatch | null => {
    if (activeEditor.isComposing()) return null

    const match = findDocReferenceTrigger(text)
    if (!match) return null

    const current = $textBeforeCursor()
    if (!current) return null
    if ($isGluedToPreviousRun(current.node, match.start)) return null

    return toMenuTextMatch(text, match)
  }, [])

  const onSelectOption = useCallback(
    (
      option: TypeaheadOption<DocReferenceCandidate>,
      nodeToReplace: TextNode | null,
      closeMenu: () => void,
    ) => {
      const candidate = option.payload
      editor.update(
        () => {
          if (!nodeToReplace) return
          // The node Lexical split off holds exactly `#query`.
          const chip = $createDocumentReferenceNode({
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
    },
    [editor],
  )

  // "Loading" is only a list that has nothing to show yet: the debounce has not
  // caught up with the typing, or the first answer is still on its way.
  const waiting = query !== null && (query !== settledQuery || (searchTerm.length > 0 && (isPending || isFetching)))
  const loading = waiting && options.length === 0
  const shellRenderFn = useTypeaheadShell<DocReferenceCandidate>({
    listboxId: LISTBOX_ID,
    emptyLabel: loading ? LOADING_LABEL : isError ? ERROR_LABEL : EMPTY_LABEL,
    // Paths are long and store names longer: this menu is wider than the rest,
    // and it is the store name that gives way, not the path.
    menuClassName: 'qt-typeahead-menu-documents',
    activeDescendantTarget: rootElement,
  })

  const menuRenderFn = useCallback<MenuRenderFn<TypeaheadOption<DocReferenceCandidate>>>(
    (anchorElementRef, itemProps, matchingString) => (
      <>
        {loading && <HoldCommitKeys editor={editor} />}
        {shellRenderFn(anchorElementRef, itemProps, matchingString)}
      </>
    ),
    [editor, shellRenderFn, loading],
  )

  return (
    <GuardedTypeaheadMenuPlugin<TypeaheadOption<DocReferenceCandidate>>
      options={options}
      onQueryChange={setQuery}
      onSelectOption={onSelectOption}
      triggerFn={triggerFn}
      menuRenderFn={menuRenderFn}
      commandPriority={COMMAND_PRIORITY_CRITICAL}
    />
  )
}

export default DocReferenceTypeaheadPlugin
