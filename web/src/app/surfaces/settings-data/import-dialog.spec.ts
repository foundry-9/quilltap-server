import { TestBed } from '@angular/core/testing';
import type { QueryClient } from '@tanstack/angular-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { queryKeys } from '@/lib/query/keys';
import { laySettingsOver } from '@/lib/settings/chat-settings-row';

import { clearBody, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { ThemeService } from '../../theme/theme.service';
import { ChatSettingsState } from '../settings/chat-settings-state';
import { choose, control, SPOKEN } from '../settings-cards/card-spec-harness';
import { AgentModeCard } from '../settings-cards/chat/agent-mode-card';
import { ImportDialog } from './import-dialog';
import { answers, box, button, dialog, drag, later, openDialog, pick, words, type Asked } from './spec-harness';

const PREVIEW = 'POST /api/v1/system/tools?action=import-preview';
const EXECUTE = 'POST /api/v1/system/tools?action=import-execute';
const HELD = {
  manifest: { format: 'quilltap-export', version: '1.0', exportType: 'characters', createdAt: '2026-05-04T10:00:00.000Z', appVersion: '5.0.0' },
  entities: {
    characters: [
      { id: 'c-1', name: 'Osric Thimble', exists: true },
      { id: 'c-2', name: 'Lucasta Fen', exists: false },
    ],
    chats: [{ id: 'k-1', title: 'Tea at the boathouse', exists: false, detail: 'Two pages were left out' }],
    documentStores: [{ id: 's-1', name: 'The attic', exists: false, basePath: '' }],
    tags: [],
    memories: { count: 2 },
  },
};
const legacy = (name: string) => new File([JSON.stringify({ manifest: { format: 'quilltap-export' }, data: {} })], name);

let client: QueryClient;
let refreshPreference: ReturnType<typeof vi.fn>;
beforeEach(() => {
  client = createTestQueryClient();
  refreshPreference = vi.fn(() => Promise.resolve());
  configureQueryTestBed(client, [ChatSettingsState, SPOKEN, { provide: ThemeService, useValue: { refreshPreference } }]);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const executed = (asked: Asked[]) =>
  asked
    .filter((one) => one.url.endsWith('import-execute'))
    .map((one) => {
      const form = one.body as FormData;
      return { file: (form.get('file') as File).name, options: JSON.parse(String(form.get('options'))) as unknown };
    });

type Bed = ReturnType<typeof openDialog<ImportDialog>>;

async function chooseAndLook(bed: Bed, name = 'monday.qtap') {
  pick(legacy(name));
  await bed.until(() => expect(words()).toContain(name));
  button('Next').click();
  await bed.until(() => expect(words()).toContain('Step 2 of 5'));
}
async function toOptions(bed: Bed) {
  await chooseAndLook(bed);
  await bed.until(() => expect(button('Next').disabled).toBe(false));
  button('Next').click();
  await bed.until(() => expect(words()).toContain('Step 3 of 5'));
}

describe('ImportDialog', () => {
  it('shows what the file holds, everything ticked, and sends what stayed ticked', async () => {
    const asked = answers({ [PREVIEW]: () => HELD, [EXECUTE]: () => ({ success: true, imported: { characters: 1, tags: 0 }, skipped: { imageProfiles: 2 }, warnings: ['A page was blank'] }) });
    const bed = openDialog(ImportDialog);
    expect(button('Next').disabled).toBe(true);
    await chooseAndLook(bed);
    await bed.until(() => expect(words()).toContain('Osric Thimble'));
    expect((asked[0].body as FormData).get('file')).toBeInstanceOf(File);
    expect([...dialog().querySelectorAll('h4')].map((one) => one.textContent)).toEqual(['Characters', 'Chats', 'Document Stores']);
    expect(words()).toContain('2 of 2');
    expect(words()).toContain('Two pages were left out');
    expect(words()).toContain('Points at a folder on this machine: (no path given). Kindly inspect it in the Scriptorium before lighting the lamps.');
    expect(words().match(/Exists/g)).toHaveLength(1);
    box('Osric Thimble').click();
    await bed.until(() => expect(words()).toContain('1 of 2'));

    button('Next').click();
    await bed.until(() => expect(words()).toContain('Existing entities will be kept unchanged.'));
    const strategy = dialog().querySelector('select')!;
    expect(strategy.value).toBe('skip');
    strategy.value = 'overwrite';
    strategy.dispatchEvent(new Event('change'));
    await bed.until(() => expect(words()).toContain('Existing entities will be overwritten with imported versions.'));
    expect(box('Import associated memories').checked).toBe(true);
    const run = button('Import');
    run.click();
    run.click();
    await bed.until(() => expect(words()).toContain('Import Complete'));
    expect(executed(asked)).toEqual([
      {
        file: 'monday.qtap',
        options: {
          selectedIds: { characters: ['c-2'], chats: ['k-1'], documentStores: ['s-1'], tags: [] },
          conflictStrategy: 'overwrite',
          importMemories: true,
        },
      },
    ]);
    expect(words()).toContain('characters+1');
    expect(words()).toContain('image Profiles (skipped)2');
    expect(words()).not.toContain('tags');
    expect(words()).toContain('• A page was blank');
    button('Close').click();
    expect(bed.closed).toHaveBeenCalledTimes(1);
  });

  it('two presses of Next before the page is redrawn do not import', async () => {
    const asked = answers({ [PREVIEW]: () => HELD });
    const bed = openDialog(ImportDialog);
    await chooseAndLook(bed);
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    const next = button('Next');
    next.click();
    next.click();
    await bed.until(() => expect(words()).toContain('Step 3 of 5'));
    expect(executed(asked)).toEqual([]);
  });

  it('holds the dialog while it imports; a refusal says why and goes back to the options', async () => {
    const work = later<unknown>();
    answers({ [PREVIEW]: () => HELD, [EXECUTE]: () => work.promise });
    const bed = openDialog(ImportDialog);
    await toOptions(bed);
    button('Import').click();
    await bed.until(() => expect(button('Importing...').disabled).toBe(true));
    expect(button('Cancel').disabled).toBe(true);
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(bed.closed).not.toHaveBeenCalled();
    work.resolve(jsonResponse({ error: 'The crate split' }, 500));
    await bed.until(() => expect(words()).toContain('The crate split'));
    expect(words()).toContain('Import Failed');
    // Nothing to go on to (#854).
    expect(button('Next')).toBeUndefined();
    button('Back').click();
    await bed.until(() => expect(button('Import').disabled).toBe(false));
  });

  it('never calls an import complete that the server refused before it began', async () => {
    answers({
      [PREVIEW]: () => HELD,
      [EXECUTE]: () => ({ success: false, imported: { characters: 0 }, skipped: {}, warnings: ['Import refused before anything was written: The shelf is taken'] }),
    });
    const bed = openDialog(ImportDialog);
    await toOptions(bed);
    button('Import').click();
    await bed.until(() => expect(words()).toContain('Import Failed'));
    expect(words()).toContain('Import refused before anything was written: The shelf is taken');
    expect(words()).not.toContain('Import Complete');
    expect(words()).not.toContain('they remain');
    expect(dialog().querySelector('.qt-text-success')).toBeNull();
    button('Back').click();
    await bed.until(() => expect(button('Import').disabled).toBe(false));
  });

  it('says why an import stopped partway, what it had brought in, and what it had warned of', async () => {
    answers({
      [PREVIEW]: () => HELD,
      [EXECUTE]: () => ({
        success: false,
        imported: { tags: 3, characters: 1, chats: 0 },
        skipped: { imageProfiles: 2 },
        warnings: ['A page was blank', 'Import failed: The ink ran out'],
      }),
    });
    const bed = openDialog(ImportDialog);
    await toOptions(bed);
    button('Import').click();
    await bed.until(() => expect(words()).toContain('Import Failed'));
    expect(words()).toContain('Import failed: The ink ran out');
    expect(words().match(/The ink ran out/g)).toHaveLength(1);
    expect(words()).toContain('At least these had been brought in before the mishap, and they remain:');
    expect(words()).toContain('tags+3');
    expect(words()).toContain('characters+1');
    expect(words()).toContain('image Profiles (skipped)2');
    expect(words()).toContain('• A page was blank');
    expect(words()).not.toContain('Import Complete');
    expect(dialog().querySelector('.qt-bg-success\\/10')).toBeNull();
  });

  it('goes no further with a file it could not show, nor with an earlier file’s contents', async () => {
    let held: () => unknown = () => HELD;
    const asked = answers({ [PREVIEW]: () => held() });
    const bed = openDialog(ImportDialog);
    await chooseAndLook(bed);
    await bed.until(() => expect(words()).toContain('Osric Thimble'));
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 1 of 5'));
    held = () => jsonResponse({ error: 'Unreadable' }, 400);
    await chooseAndLook(bed, 'tuesday.qtap');
    await bed.until(() => expect(button('Next')).toBeDefined());
    expect(words()).not.toContain('Osric Thimble');
    expect(words()).toContain('Unreadable');
    expect(button('Next').disabled).toBe(true);
    button('Next').click();
    expect(executed(asked)).toEqual([]);
  });

  it('waits for one file’s contents before another’s, and never shows the first’s for the second', async () => {
    const slow = later<unknown>();
    const held = [() => slow.promise, () => ({ ...HELD, entities: { tags: [{ id: 't-1', name: 'riverside', exists: false }] } })];
    answers({ [PREVIEW]: () => held.shift()!() });
    const bed = openDialog(ImportDialog);
    await chooseAndLook(bed);
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 1 of 5'));
    pick(legacy('tuesday.qtap'));
    await bed.until(() => expect(words()).toContain('tuesday.qtap'));
    expect(button('Loading...').disabled).toBe(true);
    slow.resolve(HELD);
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    await bed.until(() => expect(words()).toContain('riverside'));
    expect(words()).not.toContain('Osric Thimble');
  });

  it('takes a dropped file; a bad one is refused aloud and leaves the last good one', async () => {
    answers({});
    const bed = openDialog(ImportDialog);
    const zone = dialog().querySelector<HTMLElement>('[role="button"]')!;
    const drop = drag('drop', legacy('dropped.qtap'));
    zone.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    await bed.until(() => expect(words()).toContain('dropped.qtap'));
    pick(new File(['nonsense'], 'bad.qtap'));
    await bed.until(() => expect(words()).toContain('"bad.qtap" was turned away at the door. Failed to parse file.'));
    expect(words()).toContain('dropped.qtap');
    expect(button('Next').disabled).toBe(false);
    pick(legacy('better.qtap'));
    await bed.until(() => expect(words()).toContain('better.qtap'));
    expect(words()).not.toContain('bad.qtap');
  });
});

describe('what the app had read, after an import (#899)', () => {
  const SETTINGS = '/api/v1/settings/chat';
  const isStale = () => client.getQueryState(queryKeys.tags.all)?.isInvalidated;
  /** Something read before the import that nothing on screen is watching. */
  const readEarlier = () => {
    client.setQueryDefaults(queryKeys.tags.all, { gcTime: Infinity });
    client.setQueryData(queryKeys.tags.all, []);
  };

  it('is read again, so a card shows the imported values and a later change on it keeps them', async () => {
    let stored: Record<string, unknown> = { agentModeSettings: { maxTurns: 10, defaultEnabled: false } };
    const asked: Asked[] = answers({
      [PREVIEW]: () => HELD,
      [EXECUTE]: () => {
        stored = { agentModeSettings: { maxTurns: 25, defaultEnabled: true } };
        return { success: true, imported: { instanceSettings: 1 }, skipped: {}, warnings: [] };
      },
      [`GET ${SETTINGS}`]: () => stored,
      [`PUT ${SETTINGS}`]: () => (stored = laySettingsOver(stored, JSON.parse(String(asked.at(-1)!.body)) as Record<string, unknown>)),
      'GET /api/v1/connection-profiles': () => ({ profiles: [] }),
      'GET /api/v1/image-profiles': () => ({ profiles: [] }),
    });
    const card = TestBed.createComponent(AgentModeCard);
    const root = card.nativeElement as HTMLElement;
    const turns = () => control<HTMLSelectElement>('Maximum Agent Turns', root);
    const untilCard = (check: () => void) =>
      vi.waitFor(async () => {
        await settle(card);
        check();
      });
    const byDefault = () => control<HTMLInputElement>('Enable Agent Mode by Default', root).checked;
    await untilCard(() => expect(turns().value).toBe('10'));
    expect(byDefault()).toBe(false);

    const bed = openDialog(ImportDialog);
    await toOptions(bed);
    button('Import').click();
    await bed.until(() => expect(words()).toContain('Import Complete'));
    await untilCard(() => expect(turns().value).toBe('25'));
    expect(byDefault()).toBe(true);
    // The theme is not in the query cache; its service reads it again (#1063).
    expect(refreshPreference).toHaveBeenCalledTimes(1);

    choose(turns(), '5');
    const saves = () => asked.filter((one) => one.method === 'PUT').map((one) => JSON.parse(String(one.body)) as unknown);
    await untilCard(() => expect(saves()).toEqual([{ agentModeSettings: { maxTurns: 5 } }]));
    await untilCard(() => expect(turns().value).toBe('5'));
    expect(byDefault()).toBe(true);
    expect(stored).toEqual({ agentModeSettings: { maxTurns: 5, defaultEnabled: true } });
  });

  it.each<[string, () => unknown]>([
    ['stopped partway', () => ({ success: false, imported: { tags: 3 }, skipped: {}, warnings: ['Import failed: The ink ran out'] })],
    ['was answered with an error', () => jsonResponse({ error: 'The crate split' }, 500)],
    ['lost its answer', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('is out of date when the import %s', async (_how, answer) => {
    answers({ [PREVIEW]: () => HELD, [EXECUTE]: answer });
    readEarlier();
    const bed = openDialog(ImportDialog);
    await toOptions(bed);
    expect(isStale()).toBe(false);
    expect(refreshPreference).not.toHaveBeenCalled();
    button('Import').click();
    await bed.until(() => expect(words()).toContain('Import Failed'));
    expect(isStale()).toBe(true);
    expect(refreshPreference).toHaveBeenCalledTimes(1);
  });

  it('stands when the file was only looked at', async () => {
    answers({ [PREVIEW]: () => HELD });
    readEarlier();
    const bed = openDialog(ImportDialog);
    await toOptions(bed);
    button('Cancel').click();
    expect(bed.closed).toHaveBeenCalledTimes(1);
    expect(isStale()).toBe(false);
    expect(refreshPreference).not.toHaveBeenCalled();
  });
});
