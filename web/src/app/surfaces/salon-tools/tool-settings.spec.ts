import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AvailableTool } from '@/lib/api/contract/responses/tools';

import { clearBody } from '../../testing/dom';
import { CHAT_ID, button, seat } from '../salon/testing';
import { ToolSettingsContent } from './tool-settings-content';
import { toolSettingsDraft } from './tool-settings-draft';
import { dialog, labelled, openDialogs, press, words } from './testing';
import { mount, settle } from '../../testing/dom';

const TOOLS = [
  { id: 'search', name: 'Search', description: 'Looks.', source: 'built-in', withheldForRoom: [{ characterName: 'Percival Quoin', modelName: 'tiny' }] },
  { id: 'generate_image', name: 'Paint', description: 'Paints.', source: 'built-in', available: false, unavailableReason: 'No image profile' },
  { id: 'mcp_direct', name: 'Direct Tool', description: 'In the plugin.', source: 'plugin', pluginName: 'mcp' },
  { id: 'mcp_fs_read', name: 'Read File', description: 'In a subgroup.', source: 'plugin', pluginName: 'mcp', subgroupId: 'filesystem', subgroupDisplayName: 'Filesystem' },
] as unknown as AvailableTool[];
const LIST = `GET /api/v1/tools?chatId=${CHAT_ID}`;
const SAVE = `/api/v1/chats/${CHAT_ID}?action=update-tool-settings`;

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(chat: object = {}, answers: Record<string, unknown> = {}) {
  const salon = await openDialogs({ [LIST]: { tools: TOOLS }, ...answers }, chat);
  await salon.host.dialogs.open('tool-settings');
  await salon.until(() => expect(words(dialog())).toContain('tools enabled'));
  return salon;
}

describe('a chat’s tool settings', () => {
  it('count what the chat can use, and say what it cannot, and what had no room', async () => {
    await open();
    expect(words(dialog())).toContain('LLM Tool Settings');
    expect(words(dialog())).toContain('3 of 3 tools enabled');
    expect(words(dialog())).toContain('Paint (unavailable) Paints. No image profile');
    expect(words(dialog())).toContain('Search (no room)');
    const search = labelled('Search', dialog());
    expect(words(document.getElementById(search.getAttribute('aria-describedby')!)!)).toBe(
      "Left out of the last turn for Percival Quoin (tiny): the model's context window had no room for it.",
    );
  });

  it('save both lists, and the chat has them at once', async () => {
    const { server, session, toasts, until } = await open();
    expect(button(dialog(), 'Save').disabled).toBe(true);
    labelled('Search', dialog()).click();
    button(dialog(), 'Toggle all Filesystem').click();
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(server.asked('POST', SAVE)[0].body).toEqual({ disabledTools: ['search'], disabledToolGroups: ['plugin:mcp:subgroup:filesystem'] });
    expect(session.chat()?.disabledTools).toEqual(['search']);
    expect(toasts.success).toHaveBeenCalledWith('Tool settings saved');
  });

  it('keep the switches when they could not be saved', async () => {
    const { toasts, until } = await open({}, { [`POST ${SAVE}`]: () => new Response('{"error":"Not now."}', { status: 500 }) });
    labelled('Search', dialog()).click();
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('Not now.'));
    expect(labelled('Search', dialog()).checked).toBe(false);
  });

  it('unsaved ones outlast a reading of the chat', async () => {
    const { session, until } = await open();
    labelled('Search', dialog()).click();
    session.data.chat.update((chat) => ({ ...chat!, disabledTools: ['mcp_direct'] }));
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    expect(labelled('Search', dialog()).checked).toBe(false);
    expect(labelled('Direct Tool', dialog()).checked).toBe(true);
  });

  it('warn when a character’s profile refuses tools altogether', async () => {
    await open({ participants: [seat('seat-percival', 'Percival Quoin', 'llm', { connectionProfile: { allowToolUse: false } })] });
    expect(words(dialog())).toContain('Tools disabled by connection profile');
    expect(words(dialog())).toContain('The current connection profile has “Allow tool use” turned off. No tools will be sent to the LLM regardless of the settings below.');
  });
});

@Component({
  selector: 'qt-tool-settings-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ToolSettingsContent],
  template: `<qt-tool-settings-content [tools]="tools()" [draft]="draft" footerNote="Note." />`,
})
class Host {
  readonly tools = signal(TOOLS);
  readonly storedTools = signal<string[]>([]);
  readonly storedGroups = signal<string[]>([]);
  readonly draft = toolSettingsDraft(this.storedTools, this.storedGroups);
}

describe('the switches', () => {
  const draw = async (tools: string[], groups: string[], offered = TOOLS) => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.tools.set(offered);
    fixture.componentInstance.storedTools.set(tools);
    fixture.componentInstance.storedGroups.set(groups);
    await settle(fixture);
    const { draft } = fixture.componentInstance;
    return { element, draft, off: () => [[...draft.disabledTools()], [...draft.disabledGroups()]], settled: () => settle(fixture) };
  };

  it('under a group that is off cannot be moved, and say why (#323)', async () => {
    const { element, off } = await draw([], ['plugin:mcp']);
    for (const name of ['Direct Tool', 'Read File']) {
      expect(labelled(name, element).disabled).toBe(true);
      labelled(name, element).click();
    }
    expect(button(element, 'Toggle all Filesystem').disabled).toBe(true);
    expect(element.querySelector('.sr-only')?.textContent).toBe('Turn on the whole group above to choose individual tools.');
    expect(off()).toEqual([[], ['plugin:mcp']]);
  });

  it('of a plugin’s group take one pattern off and everything within back on', async () => {
    const { element, off, settled } = await draw(['mcp_direct'], ['plugin:mcp:subgroup:filesystem']);
    const whole = button(element, 'Toggle all MCP Server Connector');
    expect(whole.getAttribute('aria-checked')).toBe('false');
    whole.click();
    await settled();
    expect(off()).toEqual([[], []]);
    expect(whole.getAttribute('aria-checked')).toBe('true');
    whole.click();
    expect(off()).toEqual([[], ['plugin:mcp']]);
  });

  it('of a plugin’s tool that names no plugin work tool by tool', async () => {
    const { element, off, settled } = await draw([], [], [{ id: 'orrery', name: 'Orrery', description: 'Turns.', source: 'plugin' } as AvailableTool]);
    const whole = button(element, 'Toggle all Orrery');
    whole.click();
    await settled();
    expect(off()).toEqual([['orrery'], []]);
    expect(whole.getAttribute('aria-checked')).toBe('false');
    whole.click();
    await settled();
    expect(off()).toEqual([[], []]);
    press('Disable All', element);
    expect(off()).toEqual([['orrery'], []]);
  });

  it('all go off, and all come on', async () => {
    const { element, off, settled } = await draw([], []);
    press('Disable All', element);
    expect(off()).toEqual([['generate_image', 'search'], ['plugin:mcp']]);
    await settled();
    press('Enable All', element);
    expect(off()).toEqual([[], []]);
  });

  it('read a tool’s former name as the one it has now', async () => {
    const { draft } = await draw(['attach_image'], []);
    expect([...draft.disabledTools()]).toEqual(['show_image']);
    expect(draft.dirty()).toBe(false);
  });
});
