/**
 * The `/` command menu: the port of `SlashCommandPlugin`
 * (`components/chat/lexical/plugins/SlashCommandPlugin.tsx`).
 *
 * Type `/` at the start of a word and a menu of commands opens beneath the
 * caret: the composer's own actions (attach, library, image, announce, mail,
 * inform, the dice), Prospero's user-invocable tools, and Pascal's custom
 * tools for this chat. Enter, Tab or a press takes the highlighted command;
 * the `/query` leaves the composer in one undoable step, and then the command
 * runs: at once when a tool has nothing to complete, otherwise in its
 * existing dialog, opened straight onto that tool's form.
 *
 * Which commands exist, where a trigger starts and how matches rank are all
 * decided in `lib/slash-commands/`, and what a picked command does in
 * `lib/editor/slash-command-host.ts`; this file asks and applies. Space is
 * not a commit key: commands take no arguments, so a space simply closes the
 * menu and leaves the text as prose.
 */

import type { EnvironmentInjector } from '@angular/core';
import { Plugin } from 'prosemirror-state';

import {
  dispatchSlashCommand,
  slashActionsOnOffer,
  slashCommandIcon,
  type SlashCommandContext,
} from '@/lib/editor/slash-command-host';
import {
  buildSlashCommands,
  findSlashTrigger,
  rankSlashCommands,
  type ComposerAction,
  type SlashBuiltInToolSource,
  type SlashCommand,
  type SlashCustomToolSource,
} from '@/lib/slash-commands';

import { gluedToPreviousRun } from '../typeahead/caret-context';
import { createTypeahead, dispatchAsOwnHistoryEntry } from '../typeahead/typeahead';

/** Rows for a typed query; a bare `/` lists everything and the menu scrolls. */
const MENU_LIMIT = 12;

/** Marks the transaction that takes the typed `/query` away. */
export const SLASH_COMMAND_TAG = 'slash-command-commit';

const LISTBOX_ID = 'slash-command-listbox';
const EMPTY_LABEL = 'No such command';
const LOADING_LABEL = 'Consulting the tool room\u2026';

/**
 * One of the two tool lists the menu draws on. Both readers are read
 * reactively (a signal, or a function that reads signals), so the menu
 * follows a list as it arrives.
 */
export interface SlashToolList<T> {
  /** The list, once one has arrived; `undefined` before. */
  tools: () => readonly T[] | undefined;
  isPending: () => boolean;
}

/**
 * What the composer hands the menu. React's plugin takes the
 * `SlashCommandContext` and fetches the two lists itself; a ProseMirror
 * plugin is not in an injection context, so the composer supplies them:
 * Prospero's tools for the chat (`GET /api/v1/tools?chatId=…&includeSchemas=true`,
 * good for a minute) and Pascal's roster (`GET /api/v1/chats/:id/custom-tools`,
 * asked afresh at every open, and only while `context.customToolsAvailable`).
 */
export interface SlashCommandHost {
  /** The composer's handlers. Read at the moment a command is picked. */
  context: SlashCommandContext;
  builtInTools: SlashToolList<SlashBuiltInToolSource>;
  customTools: SlashToolList<SlashCustomToolSource>;
  /**
   * The menu opened, or closed. Both lists are fetched only while it is open,
   * so a composer that never sees a `/` never asks.
   */
  setMenuOpen(open: boolean): void;
}

export interface SlashCommandOptions {
  /**
   * The composer's side, read live. Null wherever there is no `/` menu
   * (Document Mode, or the `composerSlashCommands` chat setting off): the
   * plugin is inert.
   */
  host: () => SlashCommandHost | null;
  /** The injector the menu is drawn in. */
  injector: EnvironmentInjector;
}

export function slashCommandPlugin(options: SlashCommandOptions): Plugin {
  function commands(host: SlashCommandHost): SlashCommand[] {
    const { context } = host;
    const wired = Object.keys(context.actions) as ComposerAction[];
    return buildSlashCommands({
      actions: slashActionsOnOffer(wired, context.customToolsAvailable),
      builtInTools: host.builtInTools.tools() ?? [],
      customTools: context.customToolsAvailable ? (host.customTools.tools() ?? []) : [],
    });
  }

  /** Only a list with nothing in it yet is "loading": cached tools show at once. */
  function loading(host: SlashCommandHost | null): boolean {
    if (!host) return false;
    const pending = (list: SlashToolList<unknown>) => list.isPending() && list.tools() === undefined;
    return pending(host.builtInTools) || (host.context.customToolsAvailable && pending(host.customTools));
  }

  const typeahead = createTypeahead<SlashCommand>({
    injector: options.injector,
    listboxId: LISTBOX_ID,
    enabled: () => options.host() !== null,
    trigger(context) {
      const match = findSlashTrigger(context.text);
      if (!match) return null;
      return gluedToPreviousRun(context, match.start) ? null : match;
    },
    options(open) {
      const host = options.host();
      return host ? rankSlashCommands(commands(host), open.query, MENU_LIMIT) : [];
    },
    row: (command) => ({
      key: command.key,
      icon: slashCommandIcon(command),
      label: `/${command.command} \u2014 ${command.label}`,
      detail: command.source,
    }),
    emptyLabel: () => (loading(options.host()) ? LOADING_LABEL : EMPTY_LABEL),
    // Enter and Tab are held while the lists are still loading and nothing
    // matches, so `/self_inv` plus Enter typed before the tools arrive does
    // not send the draft. Escape closes the menu and releases both keys.
    holdCommitKeys: () => loading(options.host()),
    select(view, command, open) {
      // The `/query` goes, and its paragraph stays, caret and all.
      dispatchAsOwnHistoryEntry(view, view.state.tr.delete(open.from, open.to).setMeta(SLASH_COMMAND_TAG, true));
      // After the document has settled, so a dialog opening never races the
      // editor's own selection.
      const host = options.host();
      if (host) dispatchSlashCommand(command, host.context);
    },
    openChanged(open) {
      options.host()?.setMenuOpen(open);
    },
  });

  return new Plugin({
    view: (view) => typeahead.attach(view),
    props: {
      handleKeyDown: (view, event) => typeahead.handleKeyDown(view, event),
      handleDOMEvents: typeahead.domEvents,
    },
  });
}
