/**
 * The editor's inline character typeahead, one implementation for two dataset
 * profiles: `CharTypeaheadPlugin`
 * (`components/chat/lexical/plugins/CharTypeaheadPlugin.tsx`) on the Lexical
 * editor Angular mounts. The trigger, the commit and the commit key are
 * React's, line for line; the menu is drawn by `../typeahead/typeahead.ts`.
 *
 * - **Emoji**: type `:` plus at least two characters and pick an emoji by
 *   name. A closing `:` on an exact shortcode (`:smile:`) commits without the
 *   menu ever mattering.
 * - **Unicode**: type `\` plus a LaTeX name (`\to`, `\phi`) or a code point
 *   (`\u2192`). A trailing space on an exact alias (`\to `) commits without
 *   the menu ever mattering, and keeps the space.
 *
 * What it inserts is the literal character: not a shortcode, not a node, not
 * an image. That is why Markdown, export, search, embeddings and what the
 * model is sent are all untouched by it.
 *
 * Every decision (which characters match, in what order, where the trigger
 * starts and ends, whether the caret is inside math) is `lib/char-insert/`'s.
 * This file asks the questions and applies the answers.
 *
 * Register it before text replacement: `:` and the space are word boundaries
 * there too, and the commit key here sits at normal priority, above text
 * replacement's low, taking the key only when it commits a character.
 */

import type { EnvironmentInjector } from '@angular/core'
import {
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  COMMAND_PRIORITY_NORMAL,
  KEY_DOWN_COMMAND,
  mergeRegister,
  type LexicalEditor,
  type TextNode,
} from 'lexical'

import { MENU_LIMIT } from '@/lib/char-insert/field'
import { isInsideMathSpan } from '@/lib/char-insert/math-span'
import { findTrigger } from '@/lib/char-insert/trigger'
import { charMenuEntries, charMenuRow, resolveExactChar } from '@/lib/char-insert/typeahead'
import type { CharEntry, CharProfile } from '@/lib/char-insert/types'
import { $isGluedToPreviousRun, $textBeforeCursor } from '@/lib/editor/lexical/trigger-context'
import { $insertWithoutTrailingSpace, toMenuTextMatch } from '@/lib/editor/lexical/typeahead-shell'

import { CharRecents } from '../../ui/char-recents'
import type { EditorPlugin } from '../lexical-mount'
import { createTypeaheadDismissal, registerTypeahead, type MenuTextMatch } from '../typeahead/typeahead'
import { CHAR_INSERT_TAG } from './insert-char'

export interface CharTypeaheadOptions {
  /** Which dataset this instance serves. Both profiles are mounted, side by side. Fixed for the plugin's life. */
  profile: CharProfile
  /**
   * The profile's chat setting (`composerEmoji`, `composerUnicode`), read
   * live. It gates the typed trigger only, never the picker.
   */
  enabled: () => boolean
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector
}

export function charTypeaheadPlugin(options: CharTypeaheadOptions): EditorPlugin {
  const { profile, enabled, injector } = options
  const recents = injector.get(CharRecents)

  return (editor: LexicalEditor) => {
    // Escape on the menu dismisses its trigger; the menu-free commit below must
    // honour that too, or `\deg` + Escape + space would still become `° `.
    const dismissal = createTypeaheadDismissal()

    /**
     * Kick off the lazy fetch. Called only once an opener is actually in play, so
     * an instance whose writer never types one never pays for the dataset.
     */
    const ensureIndex = (): void => {
      if (profile.loader.getLoaded()) return
      void profile.loader.load().then((loaded) => {
        // The dataset arriving is not a change of the document, so nothing else
        // would open the menu on the query already typed.
        if (loaded) typeahead.refresh()
      })
    }

    /**
     * Bail conditions, in order — these MIRROR Layer 1.5's and must not drift from
     * them. 3-5 are enforced inside `$textBeforeCursor`.
     *
     *   1. feature disabled       4. inside a fenced code block
     *   2. IME composition        5. inside an inline `code` run
     *   3. no collapsed selection 6. inside a math span (Unicode only)
     *                             7. dataset not loaded yet
     */
    const triggerFn = (text: string, activeEditor: LexicalEditor): MenuTextMatch | null => {
      if (!enabled()) return null
      if (activeEditor.isComposing()) return null

      const match = findTrigger(text, profile.trigger)
      if (!match) return null
      // A closed trigger (`:smile:`) is the keydown handler's business; if it
      // reached here the alias did not resolve, and re-opening a menu on the
      // text the user just closed would be a jack-in-the-box.
      if (match.closed) return null

      // `$$\ph` is a formula being typed, not a request for φ. Checked against
      // the text through the opener but not the query: a lone opener can never
      // form a `\(` / `\[` delimiter, and a `$` glued to it (`$\ph`) must still
      // read as math rather than as a trailing currency sign.
      if (profile.bailInsideMath && isInsideMathSpan(text.slice(0, match.start + 1))) return null

      const current = $textBeforeCursor()
      if (!current) return null
      if ($isGluedToPreviousRun(current.node, match.start, profile.trigger)) return null

      if (!profile.loader.getLoaded()) {
        ensureIndex()
        return null
      }

      return toMenuTextMatch(text, match)
    }

    const commit = (nodeToReplace: TextNode | null, entry: CharEntry): void => {
      editor.update(
        () => {
          // No trailing space: an inserted character is punctuation-adjacent,
          // and writers frequently want `word😄`, `😄😄` or `x→y`. Deliberate
          // divergence from the chip path — see $insertWithoutTrailingSpace.
          $insertWithoutTrailingSpace(nodeToReplace, entry.char)
        },
        { tag: CHAR_INSERT_TAG },
      )
      recents.record(profile, entry.char)
    }

    const typeahead = registerTypeahead<CharEntry>(editor, {
      injector,
      listboxId: profile.ui.listboxId,
      enabled,
      triggerFn,
      options(query) {
        const index = profile.loader.getLoaded()
        return index ? charMenuEntries(profile, index, query, MENU_LIMIT) : []
      },
      row: (entry) => charMenuRow(profile, entry),
      emptyLabel: () => profile.ui.emptyLabel,
      onSelectOption(entry, nodeToReplace, closeMenu) {
        commit(nodeToReplace, entry)
        closeMenu()
      },
      dismissal,
      /*
       * CRITICAL, not NORMAL — and this is load-bearing. `KeyboardPlugin`
       * registers KEY_ENTER_COMMAND at COMMAND_PRIORITY_HIGH to submit the
       * message, so a lower-priority menu never sees Enter and picking a
       * character with the keyboard silently sends the draft instead.
       *
       * Safe because these handlers exist ONLY while the menu is open. With
       * the menu shut, Enter reaches KeyboardPlugin exactly as before.
       */
      commandPriority: COMMAND_PRIORITY_CRITICAL,
    })

    /**
     * The menu-free commit keystroke: emoji's closing `:` and Unicode's trailing
     * space, which are the same idea with different punctuation.
     *
     * Both `:` and ` ` are ALSO text-replacement word-boundary triggers, so this
     * handler sits at COMMAND_PRIORITY_NORMAL, above text replacement's LOW.
     * It swallows the keystroke (`return true`) ONLY when it commits a character.
     */
    const commitKey = profile.commitKey
    const unregisterCommitKey = commitKey
      ? editor.registerCommand(
          KEY_DOWN_COMMAND,
          (event: KeyboardEvent) => {
            if (event.key !== commitKey.key) return false
            if (!enabled()) return false
            if (editor.isComposing()) return false

            const charIndex = profile.loader.getLoaded()
            if (!charIndex) {
              // Only the emoji profile fetches from here — see `mayTriggerLoad`.
              if (commitKey.mayTriggerLoad) ensureIndex()
              return false
            }

            const target = editor.getEditorState().read(() => {
              const current = $textBeforeCursor()
              if (!current) return null

              // The commit key has not landed yet — preventDefault below stops it
              // ever doing so — so ask Tier B about the text as it WOULD read.
              const match = findTrigger(`${current.text}${commitKey.probeSuffix}`, profile.trigger)
              if (!match) return null
              if (commitKey.requireClosed && !match.closed) return null
              if ($isGluedToPreviousRun(current.node, match.start, profile.trigger)) return null
              if (dismissal.isDismissed(current.node.getKey(), match.start)) return null
              if (profile.bailInsideMath && isInsideMathSpan(current.text.slice(0, match.start + 1))) {
                return null
              }

              const entry = resolveExactChar(profile, charIndex, match.query)
              if (!entry) return null

              return { nodeKey: current.node.getKey(), match, entry }
            })

            if (!target) return false

            event.preventDefault()
            editor.update(
              () => {
                const selection = $getSelection()
                if (!$isRangeSelection(selection)) return

                const node = selection.anchor.getNode()
                if (!$isTextNode(node) || node.getKey() !== target.nodeKey) return

                const text = node.getTextContent()
                const { start, end } = target.match
                // Bail if the world shifted under us between read and update.
                if (end > text.length || text[start] !== profile.trigger.opener) return

                const replacement = target.entry.char + commitKey.insertSuffix
                const next = text.slice(0, start) + replacement + text.slice(end)
                node.setTextContent(next)

                const cursor = start + replacement.length
                node.select(cursor, cursor)
              },
              { tag: CHAR_INSERT_TAG },
            )
            recents.record(profile, target.entry.char)
            return true
          },
          COMMAND_PRIORITY_NORMAL,
        )
      : () => {}

    return mergeRegister(unregisterCommitKey, () => typeahead.destroy())
  }
}
