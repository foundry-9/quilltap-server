import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { ScenarioShelf } from '@/lib/ui/scenario/save-scene';
import type { Scenario } from '@/lib/ui/scenario/scenario-file';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { injectScenarioMutator } from './scenario-mutator';
import { ScenariosManager } from './scenarios-manager';
import { button, dialogNamed, labelled, pageText, scenario, sceneFrame, sees, stubServer, type, until } from './testing';

const BASE = '/api/v1/groups/g1/scenarios';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenariosManager],
  template: `<qt-scenarios-manager [mutator]="mutator" scopeLabel="group" [shelf]="shelf()" />`,
})
class Host {
  readonly mutator = injectScenarioMutator(BASE);
  readonly shelf = signal<ScenarioShelf | undefined>({ kind: 'group', groupId: 'g1' });
}

let fixture: ComponentFixture<Host>;
let server: ReturnType<typeof stubServer>;
let hidden = signal(false);

async function show(listed: Scenario[], routes: Record<string, RouteAnswer> = {}, runs: (object[] | null)[] = [], warnings: string[] = []) {
  server = stubServer({ [`GET ${BASE}`]: { scenarios: listed, warnings }, ...routes }, runs);
  hidden = signal(false);
  configureQueryTestBed(createTestQueryClient(), [{ provide: IMAGES_HIDDEN, useValue: hidden }]);
  ({ fixture } = mount(Host));
  await until(fixture, () => expect(pageText()).not.toContain('Loading scenarios…'));
}
const last = () => server.requests.at(-1)!;
const names = () => [...document.querySelectorAll('h4')].map((h) => h.textContent);
const TAVERN = scenario();
const PIER = scenario({ path: 'Scenarios/pier.md', filename: 'pier', name: 'The Pier', description: undefined, body: 'Gulls.' });

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ScenariosManager', () => {
  it('says so when the shelf is empty, and shows its warnings', async () => {
    await show([], {}, [], ['Two scenarios claim the default.']);
    expect(pageText()).toContain("No scenarios yet. Create one and it'll be offered when starting new chats.");
    const warning = document.querySelector('.qt-alert-warning')!;
    expect(warning.getAttribute('role')).toBe('alert');
    expect(warning.textContent).toContain('Two scenarios claim the default.');
  });

  it('offers the Host only on a shelf, with his picture unless pictures are hidden', async () => {
    await show([]);
    const ask = () => button('Ask the Host to set the scene');
    expect(ask().querySelector('img')!.getAttribute('src')).toContain('host-avatar');
    hidden.set(true);
    await settle(fixture);
    expect(ask().querySelector('img')).toBeNull();
    fixture.componentInstance.shelf.set(undefined);
    await settle(fixture);
    expect(ask()).toBeUndefined();
  });

  it('edits a scenario in place, and says nothing of a filename', async () => {
    await show([TAVERN], { [`PUT ${BASE}/tavern`]: { scenarios: [scenario({ name: 'The Inn' })], warnings: [] } });
    button('Edit').click();
    await settle(fixture);
    await type(fixture, labelled('Name'), 'The Inn');
    button('Save changes').click();
    await until(fixture, () => expect(names()).toEqual(['The Inn']));
    expect(last().body).toEqual({
      name: 'The Inn',
      description: 'A cozy inn at the crossroads.',
      isDefault: false,
      body: 'Once upon a time.',
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it('adds no gap to the list while a dialog is open', async () => {
    await show([TAVERN]);
    button('+ New scenario').click();
    await settle(fixture);
    expect(dialogNamed('New scenario')).toBeDefined();
    expect(document.querySelector('ul')!.nextElementSibling).toBeNull();
  });

  it('deletes only when that is confirmed', async () => {
    await show([TAVERN, PIER], { [`DELETE ${BASE}/pier`]: { scenarios: [TAVERN], warnings: [] } });
    const before = server.requests.length;
    button('Delete', document.querySelectorAll('li')[1]).click();
    await sees(fixture, 'Delete scenario "The Pier"? This cannot be undone.');
    button('Cancel').click();
    await settle(fixture);
    expect(server.requests).toHaveLength(before);
    button('Delete', document.querySelectorAll('li')[1]).click();
    await sees(fixture, 'This cannot be undone.');
    button('Delete scenario').click();
    await until(fixture, () => expect(names()).toEqual(['The Tavern']));
  });

  it('renames the file, and not to the name it has', async () => {
    await show([TAVERN], { [`POST ${BASE}/tavern?action=rename`]: jsonResponse({ error: 'That name is taken.' }, 400) });
    const before = server.requests.length;
    const rename = async (to: string) => {
      button('Rename').click();
      await sees(fixture, 'Rename scenario "tavern" to:');
      const field = document.querySelector<HTMLInputElement>('[role="dialog"] input')!;
      expect(field.value).toBe('tavern');
      await type(fixture, field, to);
      button('OK').click();
      await until(fixture, () => expect(document.querySelector('[role="dialog"]')).toBeNull());
    };
    await rename(' tavern ');
    expect(server.requests).toHaveLength(before);
    await rename(' inn ');
    await sees(fixture, 'That name is taken.');
    expect(last().body).toEqual({ newFilename: 'inn' });
    expect(document.querySelector('.qt-alert-error')!.getAttribute('role')).toBe('alert');
  });

  it('sets the default and archives; a success takes an old refusal away', async () => {
    let refuse = true;
    await show([TAVERN], {
      [`PUT ${BASE}/tavern`]: () =>
        refuse ? jsonResponse({ error: 'The file is locked.' }, 409) : { scenarios: [scenario({ isDefault: true })], warnings: [] },
    });
    const radio = () => document.querySelector<HTMLInputElement>('input[type="radio"]')!;
    radio().click();
    await sees(fixture, 'The file is locked.');
    expect(radio().checked).toBe(false);
    refuse = false;
    radio().click();
    await until(fixture, () => expect(radio().checked).toBe(true));
    expect(last().body).toEqual({ isDefault: true });
    expect(pageText()).not.toContain('The file is locked.');
    button('Archive').click();
    await until(fixture, () => expect(last().body).toEqual({ archived: true, isDefault: false }));
  });

  it('has the Host set a scene for this shelf, and reads the shelf again when it is filed', async () => {
    await show(
      [],
      {
        'GET /api/v1/connection-profiles': { profiles: [{ id: 'p1', name: 'The Usual', isDefault: true }] },
        'GET /api/v1/scenario-builder?action=capabilities': { webSearchConfigured: true, curlConfigured: true },
        'GET /api/v1/projects': { projects: [] },
        'GET /api/v1/groups': { groups: [{ id: 'g1', name: 'Aeronauts Club' }] },
        'GET /api/v1/characters': { characters: [] },
        [`POST ${BASE}`]: { path: 'Scenarios/rain.md', scenarios: [], warnings: [] },
      },
      [[sceneFrame('Rain on the cobbles.')]],
    );
    button('Ask the Host to set the scene').click();
    await until(fixture, () => expect(labelled<HTMLSelectElement>('Model')?.value).toBe('p1'));
    await type(fixture, labelled('Location'), 'the quay');
    await type(fixture, labelled('Time'), 'dusk');
    button('Set the scene').click();
    await sees(fixture, 'Here is the scene as I found it.');
    expect(server.builds[0]).toMatchObject({ mode: 'in-world', characterIds: [], groupIds: ['g1'], projectId: null });
    button('Save as scenario…').click();
    await until(fixture, () => expect(labelled<HTMLSelectElement>('Where it lives')?.value).toBe('group:g1'));
    const reads = () => server.requests.filter((r) => r.method === 'GET' && r.url === BASE).length;
    const before = reads();
    button('Save').click();
    await until(fixture, () => expect(reads()).toBeGreaterThan(before));
    // The builder stays open; only the Save dialog goes.
    expect(dialogNamed('The Host sets the scene')).toBeDefined();
    expect(dialogNamed('File this scene as a scenario')).toBeUndefined();
  });
});
