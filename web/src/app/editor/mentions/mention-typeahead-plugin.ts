/**
 * The `@` mention typeahead: `MentionTypeaheadPlugin`
 * (`components/chat/lexical/plugins/MentionTypeaheadPlugin.tsx`) on the Lexical
 * editor Angular mounts. The trigger, the pick, the extra keys and the watch
 * on a line-start `@` are React's, line for line; the menu is drawn by
 * `../typeahead/typeahead.ts`.
 *
 * Type `@` at the start of a word and a list of characters opens beneath the
 * cursor, narrowing as you type. Enter, Tab or a click takes the highlighted
 * name (the first, unless you have arrowed elsewhere); Space does the same once
 * at least one letter follows the `@`, and keeps its space. A bare `@` followed
 * by a space is left alone — `meet me @ 5` is not a summons.
 *
 * What lands is the character's plain name. The `@` goes, with one exception:
 * at the start of a line, where `@Name: question` / `@Name? question` is a
 * Carina query. There the `@` stays provisionally and the next keystrokes
 * decide — a `:` or `?` followed by a space keeps it, anything else drops it.
 * The rule lives in `classifyLineStartMention` (`lib/mentions/`); this file is
 * the adapter.
 *
 * Menu surface and keyboard handling are the shared typeahead engine's; Enter
 * runs at COMMAND_PRIORITY_CRITICAL for the same reason as the character
 * typeahead (the keyboard plugin's HIGH-priority Enter would otherwise send
 * the draft).
 *
 * Where React reads `useCharactersList`, this reads the source the editor's
 * owner hands over (`mention-source.ts`): `data`, `isPending` and `isError`
 * are its three readers, and `enabled: query !== null` is `setActive`.
 */

import type { EnvironmentInjector } from '@angular/core'
import {
  $getNodeByKey,
  $isParagraphNode,
  $isTextNode,
  COMMAND_PRIORITY_CRITICAL,
  HISTORIC_TAG,
  HISTORY_MERGE_TAG,
  KEY_DOWN_COMMAND,
  KEY_ENTER_COMMAND,
  KEY_TAB_COMMAND,
  mergeRegister,
  type LexicalEditor,
  type TextNode,
} from 'lexical'

import {
  $dropLeadingCharacter,
  $firstNodeOfLine,
  $lineStartOf,
  type PendingLineStart,
} from '@/lib/editor/lexical/mention-line-start'
import { $isGluedToPreviousRun, $textBeforeCursor } from '@/lib/editor/lexical/trigger-context'
import { $insertTypeaheadText, toMenuTextMatch } from '@/lib/editor/lexical/typeahead-shell'
import {
  canKeepLineStartAt,
  classifyLineStartMention,
  findMentionTrigger,
  mentionCandidatesFor,
  rankMentionCandidates,
  type MentionCandidate,
} from '@/lib/mentions/mention-typeahead'

import type { EditorPlugin } from '../lexical-mount'
import { registerTypeahead, type MenuTextMatch } from '../typeahead/typeahead'
import type { MentionCharacterSource } from './mention-source'

/** Rows visible at once; the menu scrolls with the keyboard beyond this. */
const MENU_LIMIT = 10

const LISTBOX_ID = 'qt-mention-typeahead-listbox'
const EMPTY_LABEL = 'No such personage in the register'
const LOADING_LABEL = 'Consulting the register\u2026'
const ERROR_LABEL = 'The register could not be reached'

export interface MentionTypeaheadOptions {
  /**
   * Where the characters come from, read live. Null while the editor has no
   * `@` typeahead (anywhere but the Salon composer): the plugin is inert, as
   * React's is unmounted.
   */
  source: () => MentionCharacterSource | null
  /** Characters to list first, read live — normally the current chat's cast. */
  priorityCharacterIds: () => readonly string[]
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector
}

export function mentionTypeaheadPlugin(options: MentionTypeaheadOptions): EditorPlugin {
  return (editor: LexicalEditor) => {
    /** The query at the caret, as the engine last reported it (React's `query` state). */
    let query: string | null = null
    /** Whether the open trigger's `@` starts a line — Brahma is offered only there. */
    let atLineStart = false
    /** The cast, as of the menu's last listing. */
    let prioritySet: ReadonlySet<string> = new Set()

    /** Set by the Space binding; read and cleared by the select it triggers. */
    let committingWithSpace = false
    /** The line-start `@Name` awaiting a keep-or-strip verdict, if any. */
    let pending: PendingLineStart | null = null
    /**
     * The last line-start `@Name` to receive a verdict. An undo can put that line
     * back exactly as it stood while undecided; this is what re-arms the watch.
     */
    let lastJudged: PendingLineStart | null = null

    // Same list as the spellcheck dictionary feed, so the list is shared.
    // The endpoint already leaves archived characters out.
    const data = (): readonly MentionCandidate[] | undefined => options.source()?.characters()
    // Only a list with nothing in it yet is "loading" — a cached list shows at once.
    const loading = (): boolean => (options.source()?.isPending() ?? false) && !data()

    const triggerFn = (text: string, activeEditor: LexicalEditor): MenuTextMatch | null => {
      if (activeEditor.isComposing()) return null

      const match = findMentionTrigger(text)
      if (!match) return null

      const current = $textBeforeCursor()
      if (!current) return null
      if ($isGluedToPreviousRun(current.node, match.start)) return null

      // A just-completed line-start `@Name` is still a valid trigger; reopening
      // the menu on it would make the next Enter re-pick instead of send.
      if (pending && match.start === 0 && match.query === pending.name) return null

      atLineStart = match.start === 0 && $lineStartOf(current.node) !== null
      return toMenuTextMatch(text, match)
    }

    const onSelectOption = (
      option: MentionCandidate,
      nodeToReplace: TextNode | null,
      closeMenu: () => void,
    ): void => {
      const name = option.name
      const withSpace = committingWithSpace
      committingWithSpace = false

      editor.update(() => {
        if (!nodeToReplace) return
        const lineStart = $lineStartOf(nodeToReplace)

        // `@Name ` can never become a Carina query, so a Space commit drops the
        // `@` even at the start of a line — as does a name the Carina parser
        // cannot address (`Jean-Luc`, `Zoë`).
        if (lineStart && !withSpace && canKeepLineStartAt(name)) {
          $insertTypeaheadText(nodeToReplace, `@${name}`, { trailingSpace: false })
          pending = {
            paragraphKey: lineStart.paragraph.getKey(),
            lineIndex: lineStart.lineIndex,
            name,
          }
          lastJudged = null
        } else {
          $insertTypeaheadText(nodeToReplace, name, { trailingSpace: withSpace })
        }
      })
      closeMenu()
    }

    /**
     * The menu's extra keys, registered for as long as the menu is on screen
     * (`MenuKeyBindings`, which React renders inside the menu). That ties the
     * handlers' lifetime to the menu's, and hands them the menu's own
     * highlighted index rather than a guess at it.
     */
    let releaseSpace: (() => void) | null = null
    let releaseCommitKeys: (() => void) | null = null

    const onSpace = (): boolean => {
      const menu = typeahead.menu()
      if (!menu) return false
      // A bare `@` then Space is punctuation, not a request.
      if (menu.matchingString.length === 0) return false
      const option = menu.options[menu.selectedIndex ?? 0]
      if (!option) return false

      // Consumed by onSelectOption. Not reset here: we are inside a command
      // listener, so Lexical defers the select's update until this returns.
      committingWithSpace = true
      menu.selectOptionAndCleanUp(option)
      return true
    }

    const registerSpace = (): (() => void) =>
      editor.registerCommand(
        KEY_DOWN_COMMAND,
        (event: KeyboardEvent) => {
          if (event.key !== ' ') return false
          if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false
          if (editor.isComposing()) return false
          if (!onSpace()) return false
          event.preventDefault()
          return true
        },
        COMMAND_PRIORITY_CRITICAL,
      )

    /**
     * The list is still loading and has nothing to offer: Enter and Tab are held
     * rather than falling through, so `@ari` + Enter typed before the register
     * arrives does not send `@ari` as the message. Escape closes the menu and
     * restores both keys.
     */
    const setHoldCommitKeys = (holdCommitKeys: boolean): void => {
      if (holdCommitKeys === (releaseCommitKeys !== null)) return
      if (!holdCommitKeys) {
        releaseCommitKeys?.()
        releaseCommitKeys = null
        return
      }
      const hold = (event: KeyboardEvent | null) => {
        event?.preventDefault()
        return true
      }
      releaseCommitKeys = mergeRegister(
        editor.registerCommand(KEY_ENTER_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
        editor.registerCommand(KEY_TAB_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
      )
    }

    const typeahead = registerTypeahead<MentionCandidate>(editor, {
      injector: options.injector,
      listboxId: LISTBOX_ID,
      enabled: () => options.source() !== null,
      triggerFn,
      // The engine lists again whenever a signal read here changes, as React
      // renders again when the query hook does.
      options(matchingString) {
        prioritySet = new Set(options.priorityCharacterIds())
        const candidates = mentionCandidatesFor(data() ?? [], atLineStart)
        const listed = rankMentionCandidates(candidates, matchingString, prioritySet, MENU_LIMIT)
        // This is the menu's render, where React works `holdCommitKeys` out.
        setHoldCommitKeys(loading() && listed.length === 0)
        return listed
      },
      row: (character) => ({
        key: character.id,
        glyph: '@',
        label: character.name,
        detail: prioritySet.has(character.id) ? 'in this chat' : character.title || undefined,
      }),
      emptyLabel: () => (loading() ? LOADING_LABEL : options.source()?.isError() && !data() ? ERROR_LABEL : EMPTY_LABEL),
      onSelectOption,
      // `useCharactersList(undefined, { enabled: query !== null })`.
      onQueryChange(next) {
        const wasEnabled = query !== null
        query = next
        if ((next !== null) !== wasEnabled) options.source()?.setActive(next !== null)
      },
      onOpen() {
        releaseSpace ??= registerSpace()
      },
      onClose() {
        releaseSpace?.()
        releaseSpace = null
        setHoldCommitKeys(false)
      },
      commandPriority: COMMAND_PRIORITY_CRITICAL,
    })

    /**
     * Judge the pending line-start `@` after every change. `strip` removes it in
     * an update merged into the keystroke's own history entry, so one undo takes
     * back the keystroke and the removal together.
     *
     * An undo or redo that puts a judged line back into its undecided form
     * (`@Name`, `@Name:`) re-arms the watch, so the restored `@` is judged again
     * by the next keystroke rather than left standing unconditionally.
     */
    const unregisterWatch = editor.registerUpdateListener(({ editorState, tags }) => {
      if (tags.has(HISTORY_MERGE_TAG) || editor.isComposing()) return

      const readVerdict = (watched: PendingLineStart) =>
        editorState.read(() => {
          const paragraph = $getNodeByKey(watched.paragraphKey)
          if (!$isParagraphNode(paragraph)) return 'abandon' as const
          const line = paragraph.getTextContent().split('\n')[watched.lineIndex] ?? ''
          return classifyLineStartMention(line, watched.name)
        })

      if (!pending && lastJudged && tags.has(HISTORIC_TAG)) {
        if (readVerdict(lastJudged) === 'pending') pending = lastJudged
        return
      }

      const watched = pending
      if (!watched) return

      const verdict = readVerdict(watched)
      if (verdict === 'pending') return
      pending = null
      lastJudged = watched
      if (verdict !== 'strip') return

      editor.update(
        () => {
          const paragraph = $getNodeByKey(watched.paragraphKey)
          if (!$isParagraphNode(paragraph)) return
          const first = $firstNodeOfLine(paragraph, watched.lineIndex)
          if ($isTextNode(first) && first.getTextContent().startsWith('@')) {
            $dropLeadingCharacter(first)
          }
        },
        { tag: HISTORY_MERGE_TAG },
      )
    })

    return mergeRegister(unregisterWatch, () => {
      typeahead.destroy()
      // The unmounted hook stops asking for the list.
      if (query !== null) options.source()?.setActive(false)
      query = null
    })
  }
}
