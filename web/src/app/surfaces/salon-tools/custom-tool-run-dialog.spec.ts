import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CustomTool } from '@/lib/ui/custom-tools/run-dialog';

import { clearBody } from '../../testing/dom';
import { CHAT_ID, button } from '../salon/testing';
import { choose, dialog, fill, labelled, openDialogs, press, words } from './testing';

const ROSTER = `GET /api/v1/chats/${CHAT_ID}/custom-tools`;
const RUN = `POST /api/v1/chats/${CHAT_ID}/custom-tools?action=run`;
const PRESETS = `${ROSTER}?action=presets&tool=unlock&asCharacterId=char-1`;
const VAULT = { tier: 'character', mountPointId: 'vault', mountName: 'Ada’s Vault' };
const NOTES = { tier: 'project', mountPointId: 'mount-1', mountName: 'Kepler Notes' };

const UNLOCK: CustomTool = {
  name: 'unlock',
  title: 'Force the Lock',
  description: 'Attempt to pick the lock.',
  parameters: {
    bonus: { type: 'number', default: 0, description: 'Skill bonus added to the roll.', min: -5, max: 5 },
    quiet: { type: 'boolean', default: false },
  },
  references: { value: true, roll: false, dice: true, llm: false, params: ['bonus'], metadata: ['hasKey'], state: ['player.health'], stateWrites: ['doors.opened'], clearsSlots: ['hands', 'feet'] },
  defaultVisibility: 'public',
  sourceTier: 'project',
  asCharacterId: 'char-1',
  vaultMountPointId: 'vault',
  definitionPath: 'Tools/unlock.tool.json',
  mountPointId: 'mount-1',
  mountName: 'Kepler Notes',
};
const WHEEL: CustomTool = {
  ...UNLOCK,
  name: 'wheel',
  title: 'Spin the Wheel',
  description: 'Let the wheel decide.',
  parameters: {},
  references: { value: false, roll: false, dice: false, llm: false, params: [], metadata: [], state: [] },
  defaultVisibility: 'whisper',
};

async function open(payload?: unknown, answers: Record<string, unknown> = {}) {
  const salon = await openDialogs({
    [ROSTER]: { tools: [UNLOCK, WHEEL], errors: [] },
    [RUN]: { messages: [] },
    [PRESETS]: { presets: [], stores: [NOTES, VAULT], unread: [] },
    ...answers,
  });
  const show = async (asked?: unknown) => {
    await salon.host.dialogs.open('custom-tool', asked);
    await salon.until(() => expect(words(dialog())).not.toContain('Consulting Pascal'));
  };
  await show(payload);
  return { ...salon, show };
}
const pick = (title: string) => [...dialog().querySelectorAll('button')].find((one) => words(one).startsWith(title))!.click();
const bonus = () => dialog().querySelector<HTMLInputElement>('input[type="number"]')!;

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Pascal’s table', () => {
  it('deals the roster, then the chosen tool’s form, and back', async () => {
    const { until } = await open();
    expect(words(dialog().querySelector('h2')!)).toBe('Pascal\'s Table');
    expect(button(dialog(), 'New contrivance…').disabled).toBe(false);
    pick('Force the Lock');
    await until(() => expect(words(dialog().querySelector('h2')!)).toBe('Run Force the Lock'));
    expect(words(dialog())).not.toContain('Spin the Wheel');
    expect(words(dialog())).toContain('Skill bonus added to the roll.');
    press('Choose another tool', dialog());
    await until(() => expect(words(dialog())).toContain('Spin the Wheel'));
  });

  it('runs it with the values as their types, and closes', async () => {
    const { until, server, toasts } = await open({ tool: { name: 'unlock', asCharacterId: 'char-1' } });
    await until(() => expect(bonus()).toBeTruthy());
    fill(bonus(), '2');
    press('Run Force the Lock', dialog());
    await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(server.asked('POST', RUN.slice(5))[0].body).toEqual({ tool: 'unlock', parameters: { bonus: 2, quiet: false }, private: false, asCharacterId: 'char-1' });
    expect(toasts.success).toHaveBeenCalledWith('Pascal has settled Force the Lock.');
  });

  it('keeps the tool, its values and its privacy when it is closed', async () => {
    const { until, show } = await open();
    pick('Force the Lock');
    await until(() => expect(bonus()).toBeTruthy());
    fill(bonus(), '3');
    labelled('Roll privately').click();
    press('Cancel', dialog());
    await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    await show();
    await until(() => expect(bonus().value).toBe('3'));
    expect(labelled('Roll privately').checked).toBe(true);
  });

  it('says it is reading while the roster is out', async () => {
    let answer = (_: unknown) => {};
    const salon = await openDialogs({ [ROSTER]: () => new Promise((resolve) => (answer = resolve)) });
    await salon.host.dialogs.open('custom-tool');
    // Not `until`, which waits for the page to be stable: it is not while a query is out.
    await vi.waitFor(() => expect(words(dialog())).toContain('Consulting Pascal’s ledger…'));
    answer({ tools: [WHEEL], errors: [] });
    await salon.until(() => expect(words(dialog())).toContain('Spin the Wheel'));
    expect(words(dialog())).not.toContain('Consulting Pascal');
  });

  it('a whispering tool starts private, and one with nothing to set says so', async () => {
    const { until } = await open();
    pick('Spin the Wheel');
    await until(() => expect(words(dialog())).toContain('There is nothing to do but spin.'));
    expect(labelled('Roll privately').checked).toBe(true);
    expect(words(dialog())).toContain('The outcome is whispered to you alone. No character sees it, and it stays out of every character’s context.');
    expect(words(dialog())).not.toContain('What this tool can quote');
    expect(words(dialog())).not.toContain('Presets');
  });

  it('says so when the tool asked for is not dealt', async () => {
    const { until, toasts } = await open({ tool: { name: 'nonesuch', asCharacterId: null } });
    await until(() => expect(toasts.error).toHaveBeenCalledWith('No tool named "nonesuch" is on Pascal\'s table in this chat'));
    expect(words(dialog())).toContain('Force the Lock');
  });

  it('keeps the form and says why when the run fails', async () => {
    const { until, toasts } = await open({ tool: { name: 'unlock', asCharacterId: null } }, { [RUN]: () => new Response('{"error":"The lock is jammed."}', { status: 400 }) });
    await until(() => expect(bonus()).toBeTruthy());
    press('Run Force the Lock', dialog());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The lock is jammed.'));
    expect(bonus()).toBeTruthy();
  });

  it('names a definition that would not read, and those left off, and opens the Workbench', async () => {
    const { tabs, until } = await open(undefined, {
      [ROSTER]: { tools: [], errors: [{ definitionPath: 'Tools/bad.tool.json', mountPointId: 'mount-1', mountName: 'Kepler Notes', tier: 'project', reason: 'No outcomes.' }], droppedForCap: ['late'] },
    });
    expect(words(dialog())).toContain('Nothing is runnable — the table was set, but the cards below would not read.');
    expect(words(dialog())).toContain('these were left off: late');
    pick('Tools/bad.tool.json');
    await until(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(tabs).toEqual([['custom-tools', { mountPointId: 'mount-1', path: 'Tools/bad.tool.json' }]]);
  });

  it('names what the tool quotes, reads and writes', async () => {
    const { until } = await open();
    pick('Force the Lock');
    await until(() => expect(words(dialog())).toContain('What this tool can quote'));
    const said = words(dialog());
    for (const part of ['Pascal substitutes these when he writes the outcome. They belong to the tool’s own messages,', '{{value}}', '{{dice}}', '{{params.bonus}} Skill bonus added to the roll.', '{{metadata.hasKey}}', '{{state.player.health}}', 'sent exactly as written, braces and all', 'a key or path that is missing simply leaves its placeholder standing', 'may also write: state.doors.opened . The record']) {
      expect(said).toContain(part);
    }
    expect(dialog().querySelector('details')!.textContent).toContain('It may clear their hands, feet slots. Only when you run it as a character');
    expect(said).not.toContain('{{roll}}');
  });
});

describe('presets', () => {
  const file = (id: string) => `/api/v1/mount-points/${id}/files/Tools/unlock.bold.settings.json`;
  const BOLD = { ...NOTES, name: 'bold', path: 'Tools/unlock.bold.settings.json', shadows: [] };

  it('are filed in the character’s own vault, or the store chosen, under a name that can be a file’s', async () => {
    const { until, server, toasts } = await open({ tool: { name: 'unlock', asCharacterId: null } }, { [`PUT ${file('vault')}`]: {} });
    await until(() => expect(words(dialog())).toContain('Save into'));
    expect(words(dialog())).toContain('They are kept wherever the tool itself might be: the character’s vault, their groups’ stores, the project’s, or Quilltap General — and the nearest one of a name wins.');
    expect(button(dialog(), 'Save preset').disabled).toBe(true);
    const name = dialog().querySelector<HTMLInputElement>('[aria-label="Name to save this preset under"]')!;
    fill(name, 'bo/ld');
    expect(name.value).toBe('bold');
    fill(bonus(), '4');
    await until(() => expect(button(dialog(), 'Save preset').disabled).toBe(false));
    press('Save preset', dialog());
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Preset “bold” filed in Ada’s Vault.'));
    expect(server.asked('PUT', file('vault'))[0].body).toEqual({ content: JSON.stringify({ bonus: 4, quiet: false }, null, 2), force: true });
  });

  it('are dealt back where the tool still has the parameter; the rest keep theirs', async () => {
    const { until } = await open({ tool: { name: 'unlock', asCharacterId: null } }, {
      [PRESETS]: { presets: [BOLD], stores: [NOTES], unread: [VAULT] },
      [`GET ${file('mount-1')}`]: { content: '{"bonus": 5, "gone": 1}' },
    });
    await until(() => expect(words(dialog())).toContain('Load a preset…'));
    expect(words(dialog())).toContain('Could not look in Ada’s Vault — any presets kept there are missing from this list.');
    labelled('quiet').click();
    choose(dialog().querySelector('[aria-label="Load a saved preset for Force the Lock"]'), 'bold');
    await until(() => expect(bonus().value).toBe('5'));
    expect(labelled('quiet').checked).toBe(true);
    press('Reset to defaults', dialog());
    await until(() => expect(bonus().value).toBe('0'));
  });

  it('that will not read change nothing, and say so', async () => {
    const { until, toasts } = await open({ tool: { name: 'unlock', asCharacterId: null } }, {
      [PRESETS]: { presets: [BOLD], stores: [NOTES], unread: [] },
      [`GET ${file('mount-1')}`]: { content: '{bonus' },
    });
    await until(() => expect(words(dialog())).toContain('Load a preset…'));
    fill(bonus(), '3');
    choose(dialog().querySelector('[aria-label="Load a saved preset for Force the Lock"]'), 'bold');
    await until(() => expect(toasts.error).toHaveBeenCalledWith('Preset “bold” would not read as JSON. It stays as written in Kepler Notes.'));
    expect(bonus().value).toBe('3');
  });
});
