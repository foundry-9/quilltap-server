/**
 * The engine every editor typeahead (`:` and `\`, `@`, `/`, `#`) runs on:
 * `LexicalTypeaheadMenuPlugin` and its `LexicalMenu` (`@lexical/react`), with
 * the additions of `GuardedTypeaheadMenuPlugin`
 * (`components/chat/lexical/typeahead/`), on a Lexical editor mounted without
 * React. The trigger matching and the key handling are theirs, command for
 * command and at their priorities; only the drawing differs, which is A4's
 * `qt-typeahead-menu` through `menu-host.ts`.
 *
 * What is reproduced, and from where:
 *
 * - **`LexicalTypeaheadMenuPlugin`**: an update listener reads the text of the
 *   caret's node up to the caret, asks the consumer's trigger, reports the
 *   query, and opens the menu once the browser's selection can be measured.
 *   It closes when the trigger is gone, unless a composition is under way, and
 *   when the editor stops being editable.
 * - **`LexicalMenu`**: while the menu is open, and only then, ↑ / ↓, Escape,
 *   Tab and Enter are Lexical commands at the consumer's priority. The
 *   highlight is a remembered index held to the list's length; a new query
 *   puts it back on the first row. A pick splits the query out of its text
 *   node and hands that node to the consumer inside one `editor.update`.
 * - **`GuardedTypeaheadMenuPlugin`**: at critical priority on every key,
 *   Ctrl+N / Ctrl+P become ↓ / ↑, Space after the highlight was moved becomes
 *   Tab, and Escape records its trigger as dismissed, so more typing does not
 *   open it again and a consumer's menu-free commit can ask `isDismissed`.
 *   Its remounting guard is not here: it exists for React's deferred open,
 *   and this menu opens in the update that asked for it.
 *
 * Two things are this port's own, as they were before it moved to Lexical: the
 * menu closes while the editor is not focused, and what the menu lists may
 * come from signals, so it redraws when they change.
 */

import { effect, signal, untracked, type EffectRef, type EnvironmentInjector } from '@angular/core'
import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  BLUR_COMMAND,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_LOW,
  FOCUS_COMMAND,
  getDOMSelection,
  getDOMSelectionPoints,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_ESCAPE_COMMAND,
  KEY_TAB_COMMAND,
  mergeRegister,
  type CommandListenerPriority,
  type LexicalEditor,
  type RangeSelection,
  type TextNode,
} from 'lexical'

import type { TypeaheadTextMatch as MenuTextMatch } from '@/lib/editor/lexical/typeahead-shell'

import { TypeaheadMenuHost, type TriggerBox, type TypeaheadMenuRow } from './menu-host'

export type { MenuTextMatch }

/**
 * One trigger the writer pressed Escape on, by its text node and the opener's
 * offset in it (`TypeaheadDismissal` of `GuardedTypeaheadMenuPlugin`).
 */
export interface TypeaheadDismissal {
  isDismissed(nodeKey: string, leadOffset: number): boolean
  dismiss(nodeKey: string, leadOffset: number): void
  clear(): void
}

export function createTypeaheadDismissal(): TypeaheadDismissal {
  let dismissed: { nodeKey: string; leadOffset: number } | null = null
  return {
    isDismissed: (nodeKey, leadOffset) =>
      dismissed !== null && dismissed.nodeKey === nodeKey && dismissed.leadOffset === leadOffset,
    dismiss: (nodeKey, leadOffset) => {
      dismissed = { nodeKey, leadOffset }
    },
    clear: () => {
      dismissed = null
    },
  }
}

export interface TypeaheadSpec<T> {
  /** The injector the menu and its reactions live in. */
  injector: EnvironmentInjector
  /** `id` of the listbox, unique among the typeaheads of one editor. */
  listboxId: string
  /** An extra class on the menu surface. */
  menuClass?: string
  /**
   * Whether the typeahead is mounted. React unmounts a plugin whose setting is
   * off; here it is asked on every update, and off, the menu does nothing.
   */
  enabled: () => boolean
  /** The trigger in the text before the caret, or null. Runs inside a read of the editor's state. */
  triggerFn: (text: string, editor: LexicalEditor) => MenuTextMatch | null
  /** What the menu lists for `query`, best first. Signals read here are followed. */
  options: (query: string) => readonly T[]
  row: (option: T) => TypeaheadMenuRow
  /** What the menu says when it lists nothing. */
  emptyLabel: (query: string) => string
  /** Apply a pick. Runs inside an `editor.update`; `node` holds exactly the trigger's text. */
  onSelectOption: (option: T, node: TextNode | null, closeMenu: () => void, matchingString: string) => void
  /** The query at the caret after every update; null where there is no trigger. */
  onQueryChange?: (query: string | null) => void
  onOpen?: () => void
  onClose?: () => void
  /** The priority of the open menu's keys. Lexical's default is low. */
  commandPriority?: CommandListenerPriority
  /** The consumer's dismissal record, when it has a commit path of its own. */
  dismissal?: TypeaheadDismissal
}

/**
 * What `LexicalMenu` hands a consumer's `menuRenderFn` while the menu is on
 * screen: its `itemProps` and the matching string. A consumer with a key of
 * its own on the open menu (the `@` typeahead's Space) reads it here.
 */
export interface TypeaheadMenuProps<T> {
  options: readonly T[]
  /** The highlighted index, held to the list; -1 after an arrow on an empty list. */
  selectedIndex: number | null
  selectOptionAndCleanUp(option: T): void
  matchingString: string
}

export interface Typeahead<T = unknown> {
  /** Unmount: the listeners go, and an open menu closes. */
  destroy(): void
  /** Whether the menu is open. */
  isOpen(): boolean
  /** The open menu as `menuRenderFn` is handed it, or null while it is shut. */
  menu(): TypeaheadMenuProps<T> | null
  /** Work the menu out again: something it depends on changed outside the editor. */
  refresh(): void
}

/** `getTextUpToAnchor` of `LexicalTypeaheadMenuPlugin`. */
function getTextUpToAnchor(selection: RangeSelection): string | null {
  const anchor = selection.anchor
  if (anchor.type !== 'text') return null
  const anchorNode = anchor.getNode()
  if (!anchorNode.isSimpleText()) return null
  return anchorNode.getTextContent().slice(0, anchor.offset)
}

/** `$caretText` of `GuardedTypeaheadMenuPlugin`. */
function $caretText(): { nodeKey: string; text: string } | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
  const anchor = selection.anchor
  if (anchor.type !== 'text') return null
  const node = anchor.getNode()
  if (!$isTextNode(node) || !node.isSimpleText()) return null
  return { nodeKey: node.getKey(), text: node.getTextContent().slice(0, anchor.offset) }
}

/** `isSelectionOnEntityBoundary` of `LexicalTypeaheadMenuPlugin`. Read context only. */
function $isSelectionOnEntityBoundary(offset: number): boolean {
  if (offset !== 0) return false
  const selection = $getSelection()
  if ($isRangeSelection(selection)) {
    const prevSibling = selection.anchor.getNode().getPreviousSibling()
    return $isTextNode(prevSibling) && prevSibling.isTextEntity()
  }
  return false
}

/** `getFullMatchOffset` of `LexicalMenu`. */
function getFullMatchOffset(documentText: string, entryText: string, offset: number): number {
  let triggerOffset = offset
  for (let i = triggerOffset; i <= entryText.length; i++) {
    if (documentText.slice(-i) === entryText.substring(0, i)) triggerOffset = i
  }
  return triggerOffset
}

/** `$splitNodeContainingQuery` of `LexicalMenu`: a text node holding only the matched text. */
function $splitNodeContainingQuery(match: MenuTextMatch): TextNode | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
  const anchor = selection.anchor
  if (anchor.type !== 'text') return null
  const anchorNode = anchor.getNode()
  if (!anchorNode.isSimpleText()) return null
  const selectionOffset = anchor.offset
  const textContent = anchorNode.getTextContent().slice(0, selectionOffset)
  const characterOffset = match.replaceableString.length
  const queryOffset = getFullMatchOffset(textContent, match.matchingString, characterOffset)
  const startOffset = selectionOffset - queryOffset
  if (startOffset < 0) return null
  let newNode
  if (startOffset === 0) {
    ;[newNode] = anchorNode.splitText(selectionOffset)
  } else {
    ;[, newNode] = anchorNode.splitText(startOffset, selectionOffset)
  }
  return newNode
}

/** No modifier held at all: Space and the arrows mean themselves only bare. */
function isBare(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
}

export function registerTypeahead<T>(editor: LexicalEditor, spec: TypeaheadSpec<T>): Typeahead<T> {
  const commandPriority = spec.commandPriority ?? COMMAND_PRIORITY_LOW
  const dismissal = spec.dismissal ?? createTypeaheadDismissal()

  /** `resolution` of the plugin: the open menu's trigger and where it is on screen. */
  let resolution: { match: MenuTextMatch; range: Range } | null = null
  let options: readonly T[] = []
  /** `rawSelectedIndex` of `LexicalMenu`. */
  let rawSelectedIndex: number | null = null
  /** Whether the writer has moved the highlight since the menu opened or the editor last changed. */
  let navigated = false
  /** The editor lost focus; the menu waits for it to come back. */
  let blurred = false
  let host: TypeaheadMenuHost | null = null
  let unregisterMenuKeys: (() => void) | null = null
  let stopFollowing: (() => void) | null = null
  let destroyed = false
  /** Bumped by every pass, so the reaction below reads what the menu now depends on. */
  const pulse = signal(0)

  /** `selectedIndex` of `LexicalMenu`: the remembered index, held to the list. */
  const selectedIndex = (): number | null =>
    rawSelectedIndex !== null ? Math.min(options.length - 1, rawSelectedIndex) : null

  function triggerBox(): TriggerBox {
    const range = resolution?.range
    // jsdom has no layout, and no `getBoundingClientRect` on a range.
    const rect = range && typeof range.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null
    return rect
      ? { left: rect.left, top: rect.top, width: rect.width, height: Math.max(rect.height, 1) }
      : { left: 0, top: 0, width: 0, height: 1 }
  }

  function follow(): void {
    if (stopFollowing) return
    const window = editor._window
    if (!window) return
    const place = () => {
      if (resolution) host?.place(triggerBox())
    }
    window.addEventListener('scroll', place, true)
    window.addEventListener('resize', place)
    stopFollowing = () => {
      window.removeEventListener('scroll', place, true)
      window.removeEventListener('resize', place)
      stopFollowing = null
    }
  }

  function draw(): void {
    if (!resolution || !host) return
    const query = resolution.match.matchingString
    options = spec.options(query)
    const index = selectedIndex()
    const model = {
      rows: options.map((option) => spec.row(option)),
      selectedIndex: index !== null && options[index] !== undefined ? index : null,
      emptyLabel: spec.emptyLabel(query),
      listboxId: spec.listboxId,
      menuClass: spec.menuClass ?? '',
    }
    const box = triggerBox()
    // Drawing is not something the reaction should follow.
    untracked(() => host?.show(model, box))
  }

  /** `selectOptionAndCleanUp` of `LexicalMenu`. */
  function selectOptionAndCleanUp(option: T): void {
    const match = resolution?.match ?? null
    editor.update(() => {
      const textNodeContainingQuery = match !== null ? $splitNodeContainingQuery(match) : null
      spec.onSelectOption(option, textNodeContainingQuery, closeTypeahead, match ? match.matchingString : '')
    })
  }

  /** `updateSelectedIndex` of `LexicalMenu`. */
  function updateSelectedIndex(index: number): void {
    if (editor.getRootElement() === null) return
    rawSelectedIndex = index
    draw()
  }

  /** The keys `LexicalMenu` registers while it is mounted. */
  function registerMenuKeys(): () => void {
    return mergeRegister(
      editor.registerCommand(
        KEY_ARROW_DOWN_COMMAND,
        (event) => {
          const current = selectedIndex()
          const next = current === null ? 0 : current !== options.length - 1 ? current + 1 : 0
          updateSelectedIndex(next)
          if (!options[next]) updateSelectedIndex(-1)
          event.preventDefault()
          event.stopImmediatePropagation()
          return true
        },
        commandPriority,
      ),
      editor.registerCommand(
        KEY_ARROW_UP_COMMAND,
        (event) => {
          const current = selectedIndex()
          const next = current === null ? options.length - 1 : current !== 0 ? current - 1 : options.length - 1
          updateSelectedIndex(next)
          if (!options[next]) updateSelectedIndex(-1)
          event.preventDefault()
          event.stopImmediatePropagation()
          return true
        },
        commandPriority,
      ),
      editor.registerCommand(
        KEY_ESCAPE_COMMAND,
        (event) => {
          event.preventDefault()
          event.stopImmediatePropagation()
          closeTypeahead()
          return true
        },
        commandPriority,
      ),
      editor.registerCommand(
        KEY_TAB_COMMAND,
        (event) => {
          const index = selectedIndex()
          const option = index === null ? undefined : options[index]
          if (option === undefined) return false
          event.preventDefault()
          event.stopImmediatePropagation()
          selectOptionAndCleanUp(option)
          return true
        },
        commandPriority,
      ),
      editor.registerCommand(
        KEY_ENTER_COMMAND,
        (event: KeyboardEvent | null) => {
          const index = selectedIndex()
          const option = index === null ? undefined : options[index]
          if (option === undefined || (event && event.shiftKey)) return false
          if (event !== null) {
            event.preventDefault()
            event.stopImmediatePropagation()
          }
          selectOptionAndCleanUp(option)
          return true
        },
        commandPriority,
      ),
    )
  }

  function closeTypeahead(): void {
    if (!resolution) return
    resolution = null
    options = []
    rawSelectedIndex = null
    navigated = false
    unregisterMenuKeys?.()
    unregisterMenuKeys = null
    stopFollowing?.()
    host?.hide()
    host = null
    spec.onClose?.()
  }

  function openTypeahead(match: MenuTextMatch, range: Range): void {
    const root = editor.getRootElement()
    if (!root) return
    const wasOpen = resolution !== null
    const queryChanged = resolution?.match.matchingString !== match.matchingString
    resolution = { match, range }
    // A new query puts the highlight back on the first row, as mounting does.
    if (queryChanged) {
      rawSelectedIndex = 0
      // The guard's `resetNavigated`, which runs when the query changes and
      // not when the options under the same query do.
      navigated = false
    }
    if (!wasOpen) {
      navigated = false
      host = new TypeaheadMenuHost({
        injector: spec.injector,
        target: root,
        selected: (index) => {
          const option = options[index]
          if (option === undefined) return
          rawSelectedIndex = index
          selectOptionAndCleanUp(option)
          editor.focus()
        },
        highlighted: (index) => {
          if (!resolution || rawSelectedIndex === index) return
          rawSelectedIndex = index
          draw()
        },
      })
      unregisterMenuKeys = registerMenuKeys()
      follow()
      spec.onOpen?.()
    }
    draw()
  }

  /** The consumer's trigger, minus one the writer dismissed (`guardedTriggerFn`). Read context only. */
  function guardedTriggerFn(text: string): MenuTextMatch | null {
    const match = spec.triggerFn(text, editor)
    if (!match) {
      dismissal.clear()
      return null
    }
    const caret = $caretText()
    if (caret && dismissal.isDismissed(caret.nodeKey, match.leadOffset)) return null
    dismissal.clear()
    return match
  }

  /** The plugin's update listener. `reacting` is the reaction's own run, which must not ask for another. */
  function sync(reacting: boolean): void {
    if (destroyed) return
    if (!spec.enabled()) {
      closeTypeahead()
      return
    }
    editor.read('latest', () => {
      if (!editor.isEditable()) {
        closeTypeahead()
        return
      }
      const closeUnlessComposing = () => {
        if (!editor.isComposing()) closeTypeahead()
      }
      const editorWindow = editor._window || window
      const range = editorWindow.document.createRange()
      const selection = $getSelection()
      const text = $isRangeSelection(selection) ? getTextUpToAnchor(selection) : null
      if (!$isRangeSelection(selection) || !selection.isCollapsed() || text === null) {
        closeUnlessComposing()
        return
      }
      const match = guardedTriggerFn(text)
      // Lexical sends no focus command while the editor cannot be edited, so
      // a focus that came back then went unseen: ask the document.
      if (blurred) {
        const root = editor.getRootElement()
        if (root !== null && root.ownerDocument.activeElement === root) blurred = false
      }
      spec.onQueryChange?.(match ? match.matchingString : null)
      if (match !== null && !$isSelectionOnEntityBoundary(match.leadOffset) && !blurred) {
        // `tryToPositionRange`.
        const domSelection = getDOMSelection(editorWindow)
        if (domSelection !== null && domSelection.isCollapsed) {
          const points = getDOMSelectionPoints(domSelection, editor.getRootElement())
          if (points.anchorNode != null && points.anchorOffset != null) {
            try {
              range.setStart(points.anchorNode, match.leadOffset)
              range.setEnd(points.anchorNode, points.anchorOffset)
              openTypeahead(match, range)
              return
            } catch {
              // The browser's selection is not where the trigger is: no menu.
            }
          }
        }
      }
      closeUnlessComposing()
    })
    if (!reacting) pulse.update((count) => count + 1)
  }

  /** The editor changed, or something outside it did: never part of whatever reaction the caller is in. */
  const syncNow = (): void => untracked(() => sync(false))

  const unregister = mergeRegister(
    editor.registerUpdateListener(syncNow),
    editor.registerEditableListener((isEditable) => {
      if (!isEditable) closeTypeahead()
    }),
    // The additions of `GuardedTypeaheadMenuPlugin`.
    editor.registerCommand(
      KEY_DOWN_COMMAND,
      (event: KeyboardEvent) => {
        if (!resolution || editor.isComposing()) return false

        if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && isBare(event)) {
          navigated = true
          return false
        }

        const lower = event.key.toLowerCase()
        if ((lower === 'n' || lower === 'p') && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
          navigated = true
          return editor.dispatchCommand(lower === 'n' ? KEY_ARROW_DOWN_COMMAND : KEY_ARROW_UP_COMMAND, event)
        }

        if (event.key === ' ' && isBare(event) && navigated) {
          // Tab is the menu's own "pick the highlighted row" key.
          return editor.dispatchCommand(KEY_TAB_COMMAND, event)
        }

        if (event.key === 'Escape') {
          const target = editor.read('latest', () => {
            const caret = $caretText()
            if (!caret) return null
            const match = spec.triggerFn(caret.text, editor)
            return match ? { nodeKey: caret.nodeKey, leadOffset: match.leadOffset } : null
          })
          if (target) dismissal.dismiss(target.nodeKey, target.leadOffset)
          // The menu's own Escape handler closes it.
          return false
        }

        return false
      },
      COMMAND_PRIORITY_CRITICAL,
    ),
    // A menu at the caret of an editor nobody is typing in would hang over
    // whatever took the focus. Never takes the event: a save on blur rides it.
    editor.registerCommand(
      BLUR_COMMAND,
      () => {
        blurred = true
        closeTypeahead()
        return false
      },
      COMMAND_PRIORITY_LOW,
    ),
    editor.registerCommand(
      FOCUS_COMMAND,
      () => {
        if (blurred) {
          blurred = false
          syncNow()
        }
        return false
      },
      COMMAND_PRIORITY_LOW,
    ),
  )

  // Whatever the consumer read to work the menu out (its switch, a query's
  // data) is followed from here: when it changes, the menu is worked out
  // again. An editor may well be built inside a reaction of its host's, where
  // an effect cannot be made.
  const watch: EffectRef = untracked(() =>
    effect(
      () => {
        pulse()
        sync(true)
      },
      { injector: spec.injector },
    ),
  )

  return {
    destroy() {
      destroyed = true
      watch.destroy()
      unregister()
      closeTypeahead()
    },
    isOpen: () => resolution !== null,
    menu: () =>
      resolution !== null
        ? {
            options,
            selectedIndex: selectedIndex(),
            selectOptionAndCleanUp,
            matchingString: resolution.match.matchingString,
          }
        : null,
    refresh: syncNow,
  }
}
