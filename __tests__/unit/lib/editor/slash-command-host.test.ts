/**
 * The composer's side of the `/` menu: which actions are on offer, the icon a
 * command leads with, and which handler a picked command calls.
 */

import {
  dispatchSlashCommand,
  slashActionsOnOffer,
  slashCommandIcon,
  type SlashCommandContext,
} from '@/lib/editor/slash-command-host'
import type { SlashCommand } from '@/lib/slash-commands'

const command = (payload: unknown, needsDialog = false) => ({ payload, needsDialog }) as unknown as SlashCommand

const action = (name: string) => command({ kind: 'action', action: name })

function context() {
  return {
    chatId: 'chat-1',
    actions: { attach: jest.fn(), mail: jest.fn(), tool: jest.fn() },
    openRunTool: jest.fn(),
    openCustomTool: jest.fn(),
    runBuiltInNow: jest.fn().mockResolvedValue(undefined),
    runCustomNow: jest.fn().mockResolvedValue(undefined),
    customToolsAvailable: true,
  } satisfies SlashCommandContext
}

describe('slashCommandIcon', () => {
  it.each([
    ['attach', 'paperclip'],
    ['library', 'file-plus'],
    ['image', 'camera'],
    ['announce', 'megaphone'],
    ['mail', 'mail'],
    ['inform', 'info'],
    ['deus', 'deus-ex-machina'],
    ['tool', 'wrench'],
    ['pascal', 'wand'],
    ['roll', 'dice'],
  ])('%s leads with %s', (name, icon) => {
    expect(slashCommandIcon(action(name))).toBe(icon)
  })

  it('gives a built-in tool the wrench and a custom tool the wand', () => {
    expect(slashCommandIcon(command({ kind: 'builtin-tool', toolId: 'rng' }))).toBe('wrench')
    expect(slashCommandIcon(command({ kind: 'custom-tool', name: 'augury', asCharacterId: null }))).toBe('wand')
  })
})

describe('slashActionsOnOffer', () => {
  it('offers what the composer wired plus the tool dialogs', () => {
    expect([...slashActionsOnOffer(['attach', 'mail'], false)].sort()).toEqual(['attach', 'mail', 'roll', 'tool'])
  })

  it('offers Pascal only when the chat has a roster, whatever was wired', () => {
    expect(slashActionsOnOffer(['pascal'], false).has('pascal')).toBe(false)
    expect(slashActionsOnOffer([], true).has('pascal')).toBe(true)
  })
})

describe('dispatchSlashCommand', () => {
  it('opens Run Tool for the tool command, not a wired handler', () => {
    const c = context()
    dispatchSlashCommand(action('tool'), c)
    expect(c.openRunTool).toHaveBeenCalledWith()
    expect(c.actions.tool).not.toHaveBeenCalled()
  })

  it('opens Run Tool on the dice for roll', () => {
    const c = context()
    dispatchSlashCommand(action('roll'), c)
    expect(c.openRunTool).toHaveBeenCalledWith('rng')
  })

  it("opens Pascal's table for pascal", () => {
    const c = context()
    dispatchSlashCommand(action('pascal'), c)
    expect(c.openCustomTool).toHaveBeenCalledWith()
    expect(c.openRunTool).not.toHaveBeenCalled()
  })

  it("calls the composer's own handler for the rest, and nothing for one not wired", () => {
    const c = context()
    dispatchSlashCommand(action('mail'), c)
    expect(c.actions.mail).toHaveBeenCalledTimes(1)
    expect(c.actions.attach).not.toHaveBeenCalled()
    expect(() => dispatchSlashCommand(action('image'), c)).not.toThrow()
    expect(c.openRunTool).not.toHaveBeenCalled()
  })

  it("opens a built-in tool's form when it has parameters, else runs it", () => {
    const c = context()
    dispatchSlashCommand(command({ kind: 'builtin-tool', toolId: 'search' }, true), c)
    expect(c.openRunTool).toHaveBeenCalledWith('search')
    expect(c.runBuiltInNow).not.toHaveBeenCalled()

    dispatchSlashCommand(command({ kind: 'builtin-tool', toolId: 'whoami' }), c)
    expect(c.runBuiltInNow).toHaveBeenCalledWith('whoami')
    expect(c.openRunTool).toHaveBeenCalledTimes(1)
  })

  it("opens a custom tool's form when it has parameters, else runs it, as its character", () => {
    const c = context()
    const payload = { kind: 'custom-tool', name: 'augury', asCharacterId: 'char-9' }
    dispatchSlashCommand(command(payload, true), c)
    expect(c.openCustomTool).toHaveBeenCalledWith({ name: 'augury', asCharacterId: 'char-9' })
    expect(c.runCustomNow).not.toHaveBeenCalled()

    dispatchSlashCommand(command(payload), c)
    expect(c.runCustomNow).toHaveBeenCalledWith({ name: 'augury', asCharacterId: 'char-9' })
    expect(c.openCustomTool).toHaveBeenCalledTimes(1)
  })
})
