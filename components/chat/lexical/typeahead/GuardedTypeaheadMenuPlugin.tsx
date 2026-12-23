'use client'

/**
 * `LexicalTypeaheadMenuPlugin`, guarded against a menu orphaned by a deferred open.
 *
 * The plugin opens its menu inside `startTransition`, so the open commits after
 * the editor update that asked for it. When a second update removes the trigger
 * before that commit (an undo that brings `@Ri` back, then Cmd+A / Delete at
 * once), the second update runs the listener whose `closeTypeahead` still sees
 * `resolution === null` and — in Lexical 0.52 — returns without closing. The
 * deferred open then commits a resolution whose trigger is gone, and the menu
 * sits at the window's top-left until the next keystroke (bug 250).
 *
 * The guard re-checks after every open commits: it runs the consumer's own
 * `triggerFn` against the text before the caret, exactly as the plugin would on
 * its next update, and when nothing matches it remounts the plugin, which drops
 * the stale resolution. A menu whose trigger still holds is left alone.
 *
 * Every composer typeahead (mentions, emoji/Unicode, slash commands) renders
 * through this wrapper rather than the plugin directly, so it is also where the
 * keyboard additions every menu shares live (the plugin's own handling covers
 * ↑ / ↓, Enter, Tab and Escape):
 *
 * - **Ctrl+N / Ctrl+P** move the highlight down / up, as the emacs line keys
 *   do in a macOS text field.
 * - **Space** picks the highlighted row, but only once the writer has moved
 *   the highlight. Before that a space means what it always has (cancel the
 *   query, or Unicode's exact-alias commit), so nobody's prose is eaten.
 * - **Escape** dismisses the menu AND keeps it dismissed for that trigger: the
 *   typed text stays exactly as written, further typing does not re-open it,
 *   and a consumer's menu-free commit (Unicode's trailing space) asks
 *   `dismissal.isDismissed` and stands down. Moving off the trigger — deleting
 *   the opener, a space, a caret elsewhere — clears it.
 *
 * The same deferral leaves the plugin's own pick behind a quick typist: its
 * Enter and Tab work from the last trigger that finished rendering, or are not
 * there yet at all, so `/tool` + Enter could take `/to` out of the text and
 * leave the rest, or send the line. Enter, Tab and every other pick are
 * therefore answered here, from the text in the editor at that moment.
 *
 * @module components/chat/lexical/typeahead/GuardedTypeaheadMenuPlugin
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext'
import { LexicalTypeaheadMenuPlugin } from '@lexical/react/LexicalTypeaheadMenuPlugin'
import type {
  MenuOption,
  MenuRenderFn,
  MenuResolution,
  MenuTextMatch,
  TypeaheadMenuPluginProps,
} from '@lexical/react/LexicalTypeaheadMenuPlugin'
import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_BEFORE_CRITICAL,
  COMMAND_PRIORITY_CRITICAL,
  KEY_ARROW_DOWN_COMMAND,
  KEY_ARROW_UP_COMMAND,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_TAB_COMMAND,
  mergeRegister,
  type LexicalEditor,
} from 'lexical'

import { $splitNodeContainingQuery } from '@/lib/editor/lexical/typeahead-shell'

type TriggerFn = TypeaheadMenuPluginProps<MenuOption>['triggerFn']

/**
 * The anchor text node's key and the text before the caret, the way the plugin
 * reads them. Null wherever the plugin would not look. Read context only.
 */
function $caretText(): { nodeKey: string; text: string } | null {
  const selection = $getSelection()
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return null
  const anchor = selection.anchor
  if (anchor.type !== 'text') return null
  const node = anchor.getNode()
  if (!$isTextNode(node) || !node.isSimpleText()) return null
  return { nodeKey: node.getKey(), text: node.getTextContent().slice(0, anchor.offset) }
}

/** Whether the trigger still matches the latest editor state, read the way the plugin reads it. */
function triggerStillHolds(editor: LexicalEditor, triggerFn: TriggerFn): boolean {
  return editor.read('latest', () => {
    const caret = $caretText()
    return caret !== null && triggerFn(caret.text, editor) !== null
  })
}

/**
 * One trigger the writer pressed Escape on, identified by its text node and the
 * opener's offset in it. Shared with the consumer so a menu-free commit path can
 * honour the same dismissal the menu does.
 */
export interface TypeaheadDismissal {
  /** Whether the trigger opening at `leadOffset` in node `nodeKey` was dismissed. */
  isDismissed(nodeKey: string, leadOffset: number): boolean
  dismiss(nodeKey: string, leadOffset: number): void
  clear(): void
}

/** A stable dismissal record for one typeahead. */
export function useTypeaheadDismissal(): TypeaheadDismissal {
  const ref = useRef<TypeaheadDismissal | null>(null)
  if (ref.current === null) {
    let dismissed: { nodeKey: string; leadOffset: number } | null = null
    ref.current = {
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
  // eslint-disable-next-line react-hooks/refs -- lazily initialised once and never reassigned; the object is the stable identity
  return ref.current
}

/** No modifier held at all — Space and the arrows mean themselves only bare. */
function isBare(event: KeyboardEvent): boolean {
  return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey
}

/** The highlight as the menu on screen has it, and the query it was drawn for. */
interface DrawnMenu {
  matchingString: string
  selectedIndex: number | null
}

/** Tells the wrapper what the menu shows; rendered beside the menu, so it goes when the menu does. */
function DrawnMenuReport({
  matchingString,
  selectedIndex,
  onDrawn,
}: DrawnMenu & { onDrawn: (drawn: DrawnMenu | null) => void }): null {
  useLayoutEffect(() => {
    onDrawn({ matchingString, selectedIndex })
    return () => onDrawn(null)
  }, [matchingString, selectedIndex, onDrawn])
  return null
}

export interface GuardedTypeaheadMenuPluginProps<TOption extends MenuOption>
  extends Omit<TypeaheadMenuPluginProps<TOption>, 'menuRenderFn'> {
  menuRenderFn: MenuRenderFn<TOption>
  /**
   * The list is still loading: with nothing to pick, Enter and Tab are held
   * rather than falling through, so a trigger typed before its list arrives
   * does not send the draft. Escape closes the menu and releases both keys.
   */
  holdCommitKeys?: boolean
  /**
   * The consumer's dismissal record, when it has a commit path of its own that
   * must stand down after Escape (see `CharTypeaheadPlugin`). Omitted, the
   * wrapper keeps a private one.
   */
  dismissal?: TypeaheadDismissal
}

export function GuardedTypeaheadMenuPlugin<TOption extends MenuOption>({
  dismissal: dismissalProp,
  holdCommitKeys = false,
  ...props
}: GuardedTypeaheadMenuPluginProps<TOption>) {
  const [editor] = useLexicalComposerContext()
  const { triggerFn, onOpen, onClose, onQueryChange, onSelectOption, menuRenderFn, options } = props
  // Bumped by every open; set inside the plugin's transition, so it commits with the menu.
  const [openCount, setOpenCount] = useState(0)
  // The plugin's key: bumping it remounts the plugin and discards a stale resolution.
  const [generation, setGeneration] = useState(0)

  const ownDismissal = useTypeaheadDismissal()
  const dismissal = dismissalProp ?? ownDismissal

  // Read by the key handler, which is registered once.
  const openRef = useRef(false)
  /** Whether the writer has moved the highlight since the menu opened or the query changed. */
  const navigatedRef = useRef(false)

  /**
   * The consumer's trigger, minus a trigger the writer dismissed. Runs where the
   * plugin runs it — inside a read of the editor state — so the caret is there
   * to be asked.
   */
  const guardedTriggerFn = useCallback<TriggerFn>(
    (text, activeEditor): MenuTextMatch | null => {
      const match = triggerFn(text, activeEditor)
      if (!match) {
        dismissal.clear()
        return null
      }
      const caret = $caretText()
      if (caret && dismissal.isDismissed(caret.nodeKey, match.leadOffset)) return null
      dismissal.clear()
      return match
    },
    [triggerFn, dismissal],
  )

  const handleOpen = useCallback(
    (resolution: MenuResolution) => {
      openRef.current = true
      navigatedRef.current = false
      setOpenCount((n) => n + 1)
      onOpen?.(resolution)
    },
    [onOpen],
  )

  const handleClose = useCallback(() => {
    openRef.current = false
    navigatedRef.current = false
    return onClose?.()
  }, [onClose])

  const handleQueryChange = useCallback(
    (query: string | null) => {
      navigatedRef.current = false
      onQueryChange(query)
    },
    [onQueryChange],
  )

  useEffect(() => {
    if (openCount === 0 || editor.isComposing()) return
    if (triggerStillHolds(editor, guardedTriggerFn)) return
    void handleClose()
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the check must read the editor after the open commits; remounting is the only close the plugin's stale callback cannot skip
    setGeneration((g) => g + 1)
  }, [openCount, editor, guardedTriggerFn, handleClose])

  /**
   * Take the trigger that is in the text now, hand it to the consumer, and
   * close. The menu may not have rendered yet, or may be about to, so it is
   * closed by remounting the plugin: that drops an open still under way too.
   * At once, so that the next key is the new plugin's.
   */
  const pick = useCallback(
    (option: TOption) => {
      const closeMenu = () => {
        void handleClose()
        flushSync(() => {
          handleQueryChange(null)
          setGeneration((g) => g + 1)
        })
      }
      editor.update(() => {
        const caret = $caretText()
        const match = caret && triggerFn(caret.text, editor)
        onSelectOption(
          option,
          match ? $splitNodeContainingQuery(match) : null,
          closeMenu,
          match ? match.matchingString : '',
        )
      })
    },
    [editor, triggerFn, onSelectOption, handleClose, handleQueryChange],
  )

  const drawnRef = useRef<DrawnMenu | null>(null)
  const handleDrawn = useCallback((drawn: DrawnMenu | null) => {
    drawnRef.current = drawn
  }, [])

  // What the pick keys read, as of the last render: they are registered once,
  // and render whatever is pending before they look.
  const latestRef = useRef({ options, holdCommitKeys, pick, guardedTriggerFn, handleQueryChange })
  useLayoutEffect(() => {
    latestRef.current = { options, holdCommitKeys, pick, guardedTriggerFn, handleQueryChange }
  })

  /** Enter and Tab, ahead of the plugin's own handlers for them. */
  useEffect(() => {
    const onPickKey = (event: KeyboardEvent | null): boolean => {
      // Set as soon as the plugin asks for the menu, before it renders.
      if (!openRef.current || editor.isComposing()) return false
      const match = editor.read('latest', () => {
        const caret = $caretText()
        return caret && latestRef.current.guardedTriggerFn(caret.text, editor)
      })
      if (!match) return false

      const navigated = navigatedRef.current
      flushSync(() => latestRef.current.handleQueryChange(match.matchingString))
      navigatedRef.current = navigated

      const { options: listed, holdCommitKeys: hold, pick: pickNow } = latestRef.current
      const drawn = drawnRef.current
      // A menu drawn for an earlier query is about to put its highlight back on the first row.
      const index = drawn?.matchingString === match.matchingString ? (drawn.selectedIndex ?? 0) : 0
      const option = listed[index]
      if (!option && !hold) return false

      event?.preventDefault()
      event?.stopImmediatePropagation()
      if (option) pickNow(option)
      return true
    }
    return mergeRegister(
      // Shift+Enter is a line break, menu or no menu.
      editor.registerCommand(
        KEY_ENTER_COMMAND,
        (event) => !event?.shiftKey && onPickKey(event),
        COMMAND_PRIORITY_BEFORE_CRITICAL,
      ),
      editor.registerCommand(KEY_TAB_COMMAND, onPickKey, COMMAND_PRIORITY_BEFORE_CRITICAL),
    )
  }, [editor])

  /** The consumer's menu, with a pick by any other means (a click, a Space) going through `pick` too. */
  const renderMenu = useCallback<MenuRenderFn<TOption>>(
    (anchorElementRef, itemProps, matchingString) => (
      <>
        <DrawnMenuReport
          matchingString={matchingString}
          selectedIndex={itemProps.selectedIndex}
          onDrawn={handleDrawn}
        />
        {menuRenderFn(anchorElementRef, { ...itemProps, selectOptionAndCleanUp: pick }, matchingString)}
      </>
    ),
    [menuRenderFn, pick, handleDrawn],
  )

  /**
   * The shared keyboard additions. KEY_DOWN_COMMAND is dispatched before Lexical
   * turns a keydown into its arrow / Escape / Tab commands, so this sees the key
   * first and either observes it (returns false) or translates it into the
   * command the menu already answers.
   */
  useEffect(
    () =>
      editor.registerCommand(
        KEY_DOWN_COMMAND,
        (event: KeyboardEvent) => {
          if (!openRef.current || editor.isComposing()) return false

          if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && isBare(event)) {
            navigatedRef.current = true
            return false
          }

          const lower = event.key.toLowerCase()
          if (
            (lower === 'n' || lower === 'p') &&
            event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !event.shiftKey
          ) {
            navigatedRef.current = true
            return editor.dispatchCommand(
              lower === 'n' ? KEY_ARROW_DOWN_COMMAND : KEY_ARROW_UP_COMMAND,
              event,
            )
          }

          if (event.key === ' ' && isBare(event) && navigatedRef.current) {
            // Tab is the menu's own "pick the highlighted row" key.
            return editor.dispatchCommand(KEY_TAB_COMMAND, event)
          }

          if (event.key === 'Escape') {
            const target = editor.read('latest', () => {
              const caret = $caretText()
              if (!caret) return null
              const match = triggerFn(caret.text, editor)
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
    [editor, triggerFn, dismissal],
  )

  return (
    <LexicalTypeaheadMenuPlugin<TOption>
      key={generation}
      {...props}
      triggerFn={guardedTriggerFn}
      onQueryChange={handleQueryChange}
      onOpen={handleOpen}
      onClose={handleClose}
      menuRenderFn={renderMenu}
    />
  )
}

export default GuardedTypeaheadMenuPlugin
