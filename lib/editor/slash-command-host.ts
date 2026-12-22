/**
 * What the composer hands the `/` command menu, and what a picked command
 * does with it, apart from any editor. Shared by React's `SlashCommandPlugin`
 * (`components/chat/lexical/plugins/SlashCommandPlugin.tsx`, whose
 * `slash-commands/context.ts` re-exports the types) and the Angular editor's
 * `slashCommandPlugin`.
 *
 * The decisions (which commands exist, how they rank) live in
 * `lib/slash-commands/`; this is the composer's side of the contract — the
 * gutter's own handlers, the two shared tool dialogs, and the immediate-run
 * path for tools with nothing to complete.
 *
 * @module lib/editor/slash-command-host
 */

import type { IconName } from '@/lib/icons/registry'
import type { ComposerAction, SlashCommand } from '@/lib/slash-commands'

/** A custom tool as the slash menu names it to the dialog or the run route. */
export interface SlashCustomToolRef {
  name: string
  asCharacterId: string | null
}

export interface SlashCommandContext {
  chatId: string
  /**
   * What the composer wired. `tool`, `pascal` and `roll` are derived from the
   * dialog openers below and need not appear here.
   */
  actions: Partial<Record<ComposerAction, () => void>>
  /** Open Run Tool — on a tool's form when given an id. */
  openRunTool: (toolId?: string) => void
  /** Open Pascal's table — on a tool's form when given one. */
  openCustomTool: (initial?: SlashCustomToolRef) => void
  /** Run a built-in tool that declares no parameters, at once. */
  runBuiltInNow: (toolId: string) => Promise<void>
  /** Run a custom tool that declares no parameters, at once. */
  runCustomNow: (tool: SlashCustomToolRef) => Promise<void>
  /** Whether the chat resolves a Pascal roster (`/pascal` is listed only then). */
  customToolsAvailable: boolean
}

/** Actions derived from the dialog openers rather than the composer's handler map. */
const DIALOG_ACTIONS: ReadonlySet<ComposerAction> = new Set(['tool', 'roll', 'pascal'])

const ACTION_ICONS: Partial<Record<ComposerAction, IconName>> = {
  attach: 'paperclip',
  library: 'file-plus',
  image: 'camera',
  announce: 'megaphone',
  mail: 'mail',
  inform: 'info',
  deus: 'deus-ex-machina',
  tool: 'wrench',
  pascal: 'wand',
}

/** The icon a command's row leads with. */
export function slashCommandIcon(command: SlashCommand): IconName {
  let name: IconName = 'dice'
  if (command.payload.kind === 'builtin-tool') name = 'wrench'
  else if (command.payload.kind === 'custom-tool') name = 'wand'
  else name = ACTION_ICONS[command.payload.action] ?? 'dice'
  return name
}

/**
 * The composer actions on offer: the ones the composer wired, plus the two
 * tool dialogs (and Pascal's, when the chat has a roster).
 */
export function slashActionsOnOffer(
  wired: readonly ComposerAction[],
  customToolsAvailable: boolean,
): Set<ComposerAction> {
  const actions = new Set<ComposerAction>(wired.filter((action) => !DIALOG_ACTIONS.has(action)))
  actions.add('tool')
  actions.add('roll')
  if (customToolsAvailable) actions.add('pascal')
  return actions
}

/** Run a picked command against the composer's handlers. */
export function dispatchSlashCommand(command: SlashCommand, context: SlashCommandContext): void {
  const { payload } = command
  switch (payload.kind) {
    case 'action':
      if (payload.action === 'tool') context.openRunTool()
      else if (payload.action === 'roll') context.openRunTool('rng')
      else if (payload.action === 'pascal') context.openCustomTool()
      else context.actions[payload.action]?.()
      return
    case 'builtin-tool':
      if (command.needsDialog) context.openRunTool(payload.toolId)
      else void context.runBuiltInNow(payload.toolId)
      return
    case 'custom-tool': {
      const tool = { name: payload.name, asCharacterId: payload.asCharacterId }
      if (command.needsDialog) context.openCustomTool(tool)
      else void context.runCustomNow(tool)
      return
    }
  }
}
