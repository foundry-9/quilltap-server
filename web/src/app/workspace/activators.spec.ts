import { signal } from '@angular/core';

import { NAV_ACTION_IDS, NAV_ITEMS, findNavItem, type NavItem, type NavItemId } from '@/lib/navigation/registry';

import {
  ACTION_ACTIVATORS,
  DESTINATION_ACTIVATORS,
  activatorFor,
  navAvailability,
  openDestination,
  type NavActivatorContext,
} from './activators';

function item(id: string): NavItem<NavItemId> {
  const found = findNavItem(id);
  if (!found) throw new Error(`No navigation item "${id}"`);
  return found;
}

/** A context with every door absent and every call recorded. */
function contextFor(id: string, overrides: Partial<NavActivatorContext> = {}) {
  const calls = {
    openTab: vi.fn((..._args: unknown[]) => 'tab-1'),
    openPanel: vi.fn(),
    openDocumentPicker: vi.fn(),
    notPorted: vi.fn(),
  };
  const ctx: NavActivatorContext = {
    item: item(id),
    openTab: calls.openTab,
    helpChat: null,
    brahmaConsole: null,
    newChat: null,
    openPanel: calls.openPanel,
    openDocumentPicker: calls.openDocumentPicker,
    notPorted: calls.notPorted,
    ...overrides,
  };
  return { ctx, calls };
}

function helpChat(eligible: boolean, loading = false) {
  return { isEligible: signal(eligible), eligibilityLoading: signal(loading), openHelpChat: vi.fn() };
}

describe('activatorFor', () => {
  it('gives an action item its action’s activator', () => {
    expect(activatorFor(item('new-chat'))).toBe(ACTION_ACTIVATORS['new-chat']);
    expect(activatorFor(item('document-mode'))).toBe(ACTION_ACTIVATORS['open-document']);
    expect(activatorFor(item('help'))).toBe(ACTION_ACTIVATORS.help);
    expect(activatorFor(item('themes'))).toBe(ACTION_ACTIVATORS.themes);
    expect(activatorFor(item('quick-hide'))).toBe(ACTION_ACTIVATORS['quick-hide']);
  });

  it('gives a destination the default, unless it has an override', () => {
    expect(activatorFor(item('files'))).toBe(openDestination);
    expect(activatorFor(item('brahma'))).toBe(DESTINATION_ACTIVATORS.brahma);
    expect(Object.keys(DESTINATION_ACTIVATORS)).toEqual(['brahma']);
  });

  it('has an activator for every action and every item', () => {
    expect(Object.keys(ACTION_ACTIVATORS).sort()).toEqual([...NAV_ACTION_IDS].sort());
    for (const navItem of NAV_ITEMS) expect(typeof activatorFor(navItem)).toBe('function');
  });
});

describe('a destination', () => {
  it('opens the tab its address stands for', () => {
    const { ctx, calls } = contextFor('files');
    activatorFor(ctx.item)(ctx);
    expect(calls.openTab).toHaveBeenCalledTimes(1);
    expect(calls.openTab.mock.calls[0]?.[0]).toBe('files');
    expect(calls.openTab.mock.calls[0]?.[1]).toBeUndefined();
  });

  it('opens the declared kind where the address is a workspace link with no route to parse', () => {
    const { ctx, calls } = contextFor('wardrobe');
    activatorFor(ctx.item)(ctx);
    expect(calls.openTab.mock.calls[0]?.[0]).toBe('wardrobe');
  });

  it('opens every destination as its own tab kind and touches nothing else', () => {
    for (const navItem of NAV_ITEMS) {
      if (navItem.target.type !== 'destination') continue;
      const { ctx, calls } = contextFor(navItem.id);
      activatorFor(navItem)(ctx);
      expect(calls.openTab.mock.calls.map((call) => call[0])).toEqual([navItem.target.tabKind]);
      expect(calls.openPanel).not.toHaveBeenCalled();
      expect(calls.openDocumentPicker).not.toHaveBeenCalled();
      expect(calls.notPorted).not.toHaveBeenCalled();
    }
  });

  it('does nothing when handed an action item', () => {
    const { ctx, calls } = contextFor('help');
    openDestination(ctx);
    expect(calls.openTab).not.toHaveBeenCalled();
  });
});

describe('the Brahma console', () => {
  it('opens when no lane has provided its eligibility', () => {
    const { ctx, calls } = contextFor('brahma');
    activatorFor(ctx.item)(ctx);
    expect(calls.openTab.mock.calls.map((call) => call[0])).toEqual(['brahma']);
  });

  it('opens when a profile that allows tools exists', () => {
    const { ctx, calls } = contextFor('brahma', { brahmaConsole: { isEligible: signal(true) } });
    activatorFor(ctx.item)(ctx);
    expect(calls.openTab.mock.calls.map((call) => call[0])).toEqual(['brahma']);
  });

  it('stays shut, silently, when none does', () => {
    const { ctx, calls } = contextFor('brahma', { brahmaConsole: { isEligible: signal(false) } });
    activatorFor(ctx.item)(ctx);
    expect(calls.openTab).not.toHaveBeenCalled();
    expect(calls.notPorted).not.toHaveBeenCalled();
  });
});

describe('Help', () => {
  it('says the help chat is not ported while its door is absent', () => {
    const { ctx, calls } = contextFor('help');
    ACTION_ACTIVATORS.help(ctx);
    expect(calls.notPorted).toHaveBeenCalledWith('The help chat');
  });

  it('opens the help chat when it is eligible', () => {
    const door = helpChat(true);
    const { ctx, calls } = contextFor('help', { helpChat: door });
    ACTION_ACTIVATORS.help(ctx);
    expect(door.openHelpChat).toHaveBeenCalledTimes(1);
    expect(calls.notPorted).not.toHaveBeenCalled();
  });

  it('does nothing when it is not', () => {
    const door = helpChat(false);
    const { ctx, calls } = contextFor('help', { helpChat: door });
    ACTION_ACTIVATORS.help(ctx);
    expect(door.openHelpChat).not.toHaveBeenCalled();
    expect(calls.notPorted).not.toHaveBeenCalled();
  });
});

describe('New Chat', () => {
  it('opens the dialog with no options', () => {
    const open = vi.fn();
    const { ctx, calls } = contextFor('new-chat', { newChat: { open } });
    ACTION_ACTIVATORS['new-chat'](ctx);
    expect(open).toHaveBeenCalledWith();
    expect(calls.notPorted).not.toHaveBeenCalled();
  });

  it('says the dialog is not ported while its door is absent', () => {
    const { ctx, calls } = contextFor('new-chat');
    ACTION_ACTIVATORS['new-chat'](ctx);
    expect(calls.notPorted).toHaveBeenCalledWith('The New Chat dialog');
  });
});

describe('the other actions', () => {
  it('Open Document asks for the document picker', () => {
    const { ctx, calls } = contextFor('document-mode');
    ACTION_ACTIVATORS['open-document'](ctx);
    expect(calls.openDocumentPicker).toHaveBeenCalledTimes(1);
    expect(calls.openTab).not.toHaveBeenCalled();
  });

  it('Theme opens the themes panel', () => {
    const { ctx, calls } = contextFor('themes');
    ACTION_ACTIVATORS.themes(ctx);
    expect(calls.openPanel).toHaveBeenCalledWith('themes');
  });

  it('Quick-hide opens the quick-hide panel', () => {
    const { ctx, calls } = contextFor('quick-hide');
    ACTION_ACTIVATORS['quick-hide'](ctx);
    expect(calls.openPanel).toHaveBeenCalledWith('quick-hide');
  });
});

describe('navAvailability', () => {
  const absent = { helpChat: null, brahmaConsole: null };

  it('lets everything be chosen while no door is provided', () => {
    for (const navItem of NAV_ITEMS) expect(navAvailability(navItem.id, absent)).toEqual({ disabled: false });
  });

  it('refuses Help, with the reason, when no help character can answer', () => {
    expect(navAvailability('help', { helpChat: helpChat(false), brahmaConsole: null })).toEqual({
      disabled: true,
      reason: 'Needs a help-enabled character with a tool-capable connection',
    });
  });

  it('does not refuse Help while its eligibility is still being worked out', () => {
    expect(navAvailability('help', { helpChat: helpChat(false, true), brahmaConsole: null })).toEqual({ disabled: false });
  });

  it('allows Help when it is eligible', () => {
    expect(navAvailability('help', { helpChat: helpChat(true), brahmaConsole: null })).toEqual({ disabled: false });
  });

  it('refuses Brahma, with the reason, when no profile allows tools', () => {
    expect(navAvailability('brahma', { helpChat: null, brahmaConsole: { isEligible: signal(false) } })).toEqual({
      disabled: true,
      reason: 'Needs a connection profile that allows tools',
    });
    expect(navAvailability('brahma', { helpChat: null, brahmaConsole: { isEligible: signal(true) } })).toEqual({
      disabled: false,
    });
  });

  it('never refuses another item, whatever the two doors say', () => {
    const shut = { helpChat: helpChat(false), brahmaConsole: { isEligible: signal(false) } };
    for (const navItem of NAV_ITEMS) {
      if (navItem.id === 'help' || navItem.id === 'brahma') continue;
      expect(navAvailability(navItem.id, shut)).toEqual({ disabled: false });
    }
  });
});
