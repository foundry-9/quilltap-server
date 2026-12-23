/**
 * The `/` command menu: `SlashCommandPlugin`
 * (`components/chat/lexical/plugins/SlashCommandPlugin.tsx`) on the Lexical
 * editor Angular mounts. The trigger, the options and the pick are React's,
 * line for line; the menu is drawn by `../typeahead/typeahead.ts`.
 *
 * Type `/` at the start of a word and a menu of commands opens beneath the
 * cursor: the composer's own actions (attach, library, image, announce, mail,
 * inform, the dice), Prospero's user-invocable tools, and Pascal's custom tools
 * for this chat. Enter, Tab or a click takes the highlighted command; the
 * `/query` leaves the composer in one undoable step, and then the command runs —
 * at once when a tool has nothing to complete, otherwise in its existing dialog,
 * opened straight onto that tool's form.
 *
 * Which commands exist, where a trigger starts and how matches rank are all
 * decided in `lib/slash-commands/`, and what a picked command does in
 * `lib/editor/slash-command-host.ts`; this file asks and applies. Space is not
 * a commit key — commands take no arguments, so a space simply closes the menu
 * and leaves the text as prose.
 *
 * Mounted only in the Salon composer (never Document Mode) and only while the
 * `composerSlashCommands` chat setting is on. Both lists are fetched only while
 * the menu is open, so a composer that never sees a `/` never asks.
 */

import type { EnvironmentInjector } from '@angular/core'
import {
  COMMAND_PRIORITY_CRITICAL,
  KEY_ENTER_COMMAND,
  KEY_TAB_COMMAND,
  mergeRegister,
  type LexicalEditor,
  type TextNode,
} from 'lexical'

import { $isGluedToPreviousRun, $textBeforeCursor } from '@/lib/editor/lexical/trigger-context'
import { toMenuTextMatch } from '@/lib/editor/lexical/typeahead-shell'
import {
  dispatchSlashCommand,
  slashActionsOnOffer,
  slashCommandIcon,
  type SlashCommandContext,
} from '@/lib/editor/slash-command-host'
import {
  buildSlashCommands,
  findSlashTrigger,
  rankSlashCommands,
  type ComposerAction,
  type SlashBuiltInToolSource,
  type SlashCommand,
  type SlashCustomToolSource,
} from '@/lib/slash-commands'

import type { EditorPlugin } from '../lexical-mount'
import { registerTypeahead, type MenuTextMatch } from '../typeahead/typeahead'

/** Rows for a typed query; a bare `/` lists everything and the menu scrolls. */
const MENU_LIMIT = 12

/**
 * Update tag for the trigger removal. Deliberately NOT `HISTORY_MERGE_TAG`:
 * merging would fold the removal into the typing that produced `/query`, so an
 * undo would take the whole word away instead of bringing it back.
 */
export const SLASH_COMMAND_TAG = 'slash-command-commit'

const LISTBOX_ID = 'slash-command-listbox'
const EMPTY_LABEL = 'No such command'
const LOADING_LABEL = 'Consulting the tool room…'

/**
 * One of the two tool lists the menu draws on. Both readers are read
 * reactively (a signal, or a function that reads signals), so the menu
 * follows a list as it arrives.
 */
export interface SlashToolList<T> {
  /** The list, once one has arrived; `undefined` before. */
  tools: () => readonly T[] | undefined
  isPending: () => boolean
}

/**
 * What the composer hands the menu. React's plugin takes the
 * `SlashCommandContext` and fetches the two lists itself; an editor plugin is
 * not in an injection context, so the composer supplies them:
 * Prospero's tools for the chat (`GET /api/v1/tools?chatId=…&includeSchemas=true`,
 * good for a minute) and Pascal's roster (`GET /api/v1/chats/:id/custom-tools`,
 * asked afresh at every open, and only while `context.customToolsAvailable`).
 */
export interface SlashCommandHost {
  /** The composer's handlers. Read at the moment a command is picked. */
  context: SlashCommandContext
  builtInTools: SlashToolList<SlashBuiltInToolSource>
  customTools: SlashToolList<SlashCustomToolSource>
  /**
   * The menu opened, or closed: React's `menuOpen`, which is whether there is
   * a query at the caret. Both lists are fetched only while it is open, so a
   * composer that never sees a `/` never asks.
   */
  setMenuOpen(open: boolean): void
}

export interface SlashCommandOptions {
  /**
   * The composer's side, read live. Null wherever there is no `/` menu
   * (Document Mode, or the `composerSlashCommands` chat setting off): the
   * plugin is inert, as React's is unmounted.
   */
  host: () => SlashCommandHost | null
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector
}

export function slashCommandPlugin(options: SlashCommandOptions): EditorPlugin {
  const { injector } = options

  return (editor: LexicalEditor) => {
    /**
     * `menuOpen` of React's menu (`query !== null`), as the host whose lists it
     * opens was last told. React's two queries are enabled by it.
     */
    let told: SlashCommandHost | null = null
    const setMenuOpen = (open: boolean): void => {
      if (open === (told !== null)) return
      if (open) {
        told = options.host()
        told?.setMenuOpen(true)
      } else {
        ;(options.host() ?? told)?.setMenuOpen(false)
        told = null
      }
    }

    /** React unmounts the menu while the setting is off, and its query goes with it. */
    const enabled = (): boolean => {
      const mounted = options.host() !== null
      if (!mounted) setMenuOpen(false)
      return mounted
    }

    const commands = (host: SlashCommandHost): SlashCommand[] => {
      const { context } = host
      const wired = Object.keys(context.actions) as ComposerAction[]
      return buildSlashCommands({
        actions: slashActionsOnOffer(wired, context.customToolsAvailable),
        builtInTools: host.builtInTools.tools() ?? [],
        customTools: context.customToolsAvailable ? (host.customTools.tools() ?? []) : [],
      })
    }

    const triggerFn = (text: string, activeEditor: LexicalEditor): MenuTextMatch | null => {
      if (activeEditor.isComposing()) return null

      const match = findSlashTrigger(text)
      if (!match) return null

      const current = $textBeforeCursor()
      if (!current) return null
      if ($isGluedToPreviousRun(current.node, match.start)) return null

      return toMenuTextMatch(text, match)
    }

    const onSelectOption = (command: SlashCommand, nodeToReplace: TextNode | null, closeMenu: () => void): void => {
      editor.update(
        () => {
          // The node Lexical split off holds exactly `/query`. Removing it
          // leaves an emptied paragraph in place, caret and all.
          nodeToReplace?.remove()
        },
        {
          tag: SLASH_COMMAND_TAG,
          // Dispatch after the commit, so a dialog opening never races the
          // editor's own selection restore.
          onUpdate: () => {
            const host = options.host()
            if (host) dispatchSlashCommand(command, host.context)
          },
        },
      )
      closeMenu()
    }

    // Only a list with nothing in it yet is "loading" — cached tools show at once.
    const loading = (): boolean => {
      const host = options.host()
      if (!host) return false
      const pending = (list: SlashToolList<unknown>) => list.isPending() && list.tools() === undefined
      return pending(host.builtInTools) || (host.context.customToolsAvailable && pending(host.customTools))
    }

    const typeahead = registerTypeahead<SlashCommand>(editor, {
      injector,
      listboxId: LISTBOX_ID,
      enabled,
      triggerFn,
      options(query) {
        const host = options.host()
        return host ? rankSlashCommands(commands(host), query, MENU_LIMIT) : []
      },
      row: (command) => ({
        key: command.key,
        icon: slashCommandIcon(command),
        label: `/${command.command} — ${command.label}`,
        detail: command.source,
      }),
      emptyLabel: () => (loading() ? LOADING_LABEL : EMPTY_LABEL),
      onSelectOption,
      onQueryChange: (query) => setMenuOpen(query !== null),
      commandPriority: COMMAND_PRIORITY_CRITICAL,
    })

    /**
     * Holds Enter and Tab while the lists are still loading and nothing matches, so
     * `/self_inv` + Enter typed before the tools arrive does not send the draft.
     * Escape closes the menu and releases both keys.
     *
     * React mounts these two handlers from its menu's render, so they exist only
     * while the menu is on screen, loading, with no rows; here they are
     * registered once and ask the same three things of the menu at each key.
     */
    const hold = (event: KeyboardEvent | null): boolean => {
      const menu = typeahead.menu()
      if (!menu || !(loading() && menu.options.length === 0)) return false
      event?.preventDefault()
      return true
    }

    return mergeRegister(
      editor.registerCommand(KEY_ENTER_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(KEY_TAB_COMMAND, hold, COMMAND_PRIORITY_CRITICAL),
      () => {
        typeahead.destroy()
        setMenuOpen(false)
      },
    )
  }
}
