import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { SaveScenarioTargetKey } from '@/lib/ui/scenario/save-scene';
import { SCENARIO_BUILDER_MESSAGES } from '@/lib/ui/scenario/scenario-builder';

import { expectDiscardQuestion } from '../../testing/discard-question';
import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { ScenarioBuilderDialog } from './scenario-builder-dialog';
import { button, choose, dialogNamed, labelled, sceneFrame, sees, stubServer, type, until } from './testing';

// `describeHostActivity` is tested in `lib/`.

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenarioBuilderDialog],
  template: `
    <qt-scenario-builder-dialog
      [cast]="cast()"
      [groupIds]="groupIds()"
      projectId="p9"
      projectName="Ashfall"
      chatId="chat-1"
      [usable]="usable()"
      [saveTargets]="saveTargets()"
      [defaultSaveTarget]="home()"
      (used)="used($event)"
      (saved)="saved($event)"
      (closed)="closed()"
    />
  `,
})
class Host {
  readonly cast = signal([{ id: 'char-1', name: 'Alice' }]);
  readonly groupIds = signal<string[]>([]);
  readonly usable = signal(true);
  readonly saveTargets = signal<'cast' | 'everywhere'>('cast');
  readonly home = signal<SaveScenarioTargetKey | undefined>(undefined);
  readonly used = vi.fn();
  readonly saved = vi.fn();
  readonly closed = vi.fn();
}

const USUAL = { id: 'p-usual', name: 'The Usual', isDefault: true, allowWebSearch: true };
const CHEAP = { id: 'p-cheap', name: 'Cheap Model', allowToolUse: false, allowWebSearch: true };
const HOMEBODY = { id: 'p-home', name: 'Homebody', allowWebSearch: false };
const RAIN = 'Rain on the cobbles.';

let fixture: ComponentFixture<Host>;
let host: Host;
let server: ReturnType<typeof stubServer>;
let success: ReturnType<typeof vi.fn>;
let warning: ReturnType<typeof vi.fn>;

async function show(
  runs: (object[] | null)[] = [],
  { profiles = [USUAL] as object[], routes = {} as Record<string, RouteAnswer>, configure = (_: Host) => {}, search = true } = {},
) {
  server = stubServer(
    {
      'GET /api/v1/connection-profiles': { profiles },
      'GET /api/v1/scenario-builder?action=capabilities': { webSearchConfigured: search, curlConfigured: true },
      'GET /api/v1/groups?characterIds=char-1': { groups: [{ id: 'grp-1', name: 'Aeronauts Club' }] },
      'GET /api/v1/groups': { groups: [{ id: 'grp-1', name: 'Aeronauts Club' }] },
      'GET /api/v1/projects': { projects: [{ id: 'proj-1', name: 'The Estate' }] },
      'GET /api/v1/characters': { characters: [{ id: 'char-9', name: 'Riya' }] },
      ...routes,
    },
    runs,
  );
  success = vi.fn();
  warning = vi.fn();
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: { success, warning } }]);
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  configure(host);
  await until(fixture, () => expect(model().options.length).toBe(profiles.length));
}
const model = () => labelled<HTMLSelectElement>('Model');
const home = () => labelled<HTMLSelectElement>('Where it lives');
const scene = () => document.querySelector<HTMLElement>('[role="textbox"][aria-label="The scene"]');
const alert = () => document.querySelector('[role="alert"]')?.textContent?.trim();
const post = () => server.requests.find((r) => r.method === 'POST');

async function setTheScene() {
  await type(fixture, labelled('Location'), ' the Lantern Inn ');
  await type(fixture, labelled('Time'), 'a rainy evening');
  button('Set the scene').click();
}
async function toReview() {
  await setTheScene();
  await until(fixture, () => expect(scene()?.textContent).toBe(RAIN));
}
async function toSave() {
  await toReview();
  button('Save as scenario…').click();
  await until(fixture, () => expect(dialogNamed('File this scene as a scenario')).toBeDefined());
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ScenarioBuilderDialog: the inputs', () => {
  it('preselects the default profile; one without tools is listed and cannot be chosen', async () => {
    await show([], { profiles: [CHEAP, HOMEBODY, USUAL] });
    expect(model().value).toBe('p-usual');
    expect([...model().options].map((o) => [o.textContent, o.disabled])).toEqual([
      ['Cheap Model (no tools)', true],
      ['Homebody', false],
      ['The Usual (Default)', false],
    ]);
    await sees(fixture, 'Profiles with tool use switched off are listed but cannot be chosen: I cannot make enquiries without tools.');
  });

  it('closes at once while untouched, and asks once there are words to lose', async () => {
    await show();
    pressKey('Escape', dialogNamed('The Host sets the scene')!);
    expect(host.closed).toHaveBeenCalledTimes(1);
    await type(fixture, labelled('Location'), 'the Lantern Inn');
    await expectDiscardQuestion();
    expect(host.closed).toHaveBeenCalledTimes(1);
  });

  it('wants a place and a time', async () => {
    await show();
    expect(button('Set the scene').disabled).toBe(true);
    await type(fixture, labelled('Location'), 'the quay');
    expect(button('Set the scene').disabled).toBe(true);
    await type(fixture, labelled('Time'), ' ');
    expect(button('Set the scene').disabled).toBe(true);
    await type(fixture, labelled('Time'), 'now');
    expect(button('Set the scene').disabled).toBe(false);
  });

  it('says when the wider world is out of reach, for a real place only', async () => {
    await show([], { profiles: [HOMEBODY, USUAL], search: false });
    await choose(fixture, model(), 'p-home');
    expect(labelled('In-world').checked).toBe(true);
    expect(document.querySelector('[role="status"]')).toBeNull();
    labelled('Real').click();
    const REST = '. I shall make do with what I know and your stores, and keep the particulars general where I am unsure.';
    const regret = 'I regret that the wider world is out of reach on this occasion';
    await sees(fixture, `${regret} — this profile does not permit web search${REST}`);
    await choose(fixture, model(), 'p-usual');
    await sees(fixture, `${regret} — no search provider has been engaged${REST}`);
  });
});

describe('ScenarioBuilderDialog: a run', () => {
  it('sends the inputs, the cast and the chat, and shows the scene', async () => {
    await show([
      [
        { kind: 'toolsDetected', names: ['search'], arguments: [{ query: 'inn' }] },
        { kind: 'toolResult', index: 0, name: 'search', success: true },
        sceneFrame(RAIN),
      ],
    ]);
    await toReview();
    expect(server.builds).toEqual([
      {
        mode: 'in-world',
        location: 'the Lantern Inn',
        time: 'a rainy evening',
        details: '',
        connectionProfileId: 'p-usual',
        projectId: 'p9',
        characterIds: ['char-1'],
        groupIds: [],
        chatId: 'chat-1',
      },
    ]);
    button('Use this scene').click();
    expect(host.used).toHaveBeenCalledExactlyOnceWith(RAIN);
    expect(host.closed).toHaveBeenCalledOnce();
  });

  it('stays open while the Host is out, and stops back to the inputs as they were', async () => {
    await show([null]);
    await setTheScene();
    await sees(fixture, 'The Host is out making enquiries…');
    pressKey('Escape', dialogNamed('The Host sets the scene')!);
    expect(host.closed).not.toHaveBeenCalled();
    button('Stop').click();
    await sees(fixture, 'Tell me where and when');
    expect(labelled('Location').value).toBe(' the Lantern Inn ');
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it('tells of a failure beside the inputs', async () => {
    await show([[{ kind: 'error', message: 'No model would answer.', errorType: 'x', details: '' }]]);
    await setTheScene();
    await until(fixture, () => expect(alert()).toBe('No model would answer.'));
    expect(labelled('Time').value).toBe('a rainy evening');
  });

  it('revises the draft, by the button or Enter; a failure leaves it', async () => {
    const LATER = 'Rain on the cobbles, two hours later.';
    await show([[sceneFrame(RAIN)], [sceneFrame(LATER)], [{ kind: 'error', message: 'boom', errorType: 'x', details: '' }]]);
    await toReview();
    expect(button('Revise').disabled).toBe(true);
    await type(fixture, labelled('Revise'), ' two hours later ');
    button('Revise').click();
    await until(fixture, () => expect(scene()?.textContent).toBe(LATER));
    expect(server.builds[1]).toMatchObject({ priorDraft: RAIN, revision: 'two hours later' });
    expect(labelled('Revise').value).toBe('');
    await type(fixture, labelled('Revise'), 'try again');
    pressKey('Enter', labelled('Revise'));
    await until(fixture, () => expect(alert()).toBe('boom Your draft is untouched.'));
    expect(scene()!.textContent).toBe(LATER);
    expect(button('Use this scene').disabled).toBe(false);
  });

  it('warns of a scene that may be cut short, and keeps the draft a cut-off revision replaced (#1112)', async () => {
    const CUT = 'Rain on the cob';
    await show([[sceneFrame(RAIN)], [{ ...sceneFrame(CUT), endedWithoutReason: true }]]);
    await toReview();
    expect(warning).not.toHaveBeenCalled();
    expect(button('Show the previous draft')).toBeUndefined();
    await type(fixture, labelled('Revise'), 'two hours later');
    button('Revise').click();
    await until(fixture, () => expect(scene()?.textContent).toBe(CUT));
    expect(warning).toHaveBeenCalledExactlyOnceWith(SCENARIO_BUILDER_MESSAGES.mayBeCutShort);
    button('Show the previous draft').click();
    await until(fixture, () => expect(scene()?.textContent).toBe(RAIN));
    expect(button('Show the revision')).toBeDefined();
    button('Use this scene').click();
    expect(host.used).toHaveBeenCalledExactlyOnceWith(RAIN);
  });
});

describe('ScenarioBuilderDialog: filing the scene', () => {
  it('beside a chat, offers what that chat could use, and files it in General', async () => {
    await show([[sceneFrame(RAIN)]], { routes: { 'POST /api/v1/scenarios': { path: 'Scenarios/rain.md' } } });
    await toSave();
    await until(fixture, () =>
      expect([...home().options].map((o) => o.textContent)).toEqual([
        'Quilltap General',
        'Project: Ashfall',
        'Group: Aeronauts Club',
        'Alice’s scenarios',
      ]),
    );
    expect(labelled('Name').value).toBe('the Lantern Inn — a rainy evening');
    await type(fixture, labelled('Name'), ' Rain ');
    await type(fixture, labelled('Description (optional)'), 'Wet');
    button('Save').click();
    await until(fixture, () => expect(host.saved).toHaveBeenCalledExactlyOnceWith({ kind: 'general', path: 'Scenarios/rain.md' }));
    expect(post()?.body).toEqual({ filename: 'Rain', name: 'Rain', description: 'Wet', body: RAIN });
    expect(success).toHaveBeenCalledWith('“Rain” has been filed among the scenarios.');
    await settle(fixture);
    expect(dialogNamed('File this scene as a scenario')).toBeUndefined();
    expect(host.closed).not.toHaveBeenCalled();
  });

  it('a scene not filed is asked about; a filed one is not', async () => {
    await show([[sceneFrame(RAIN)]], {
      routes: { 'POST /api/v1/scenarios': { path: 'Scenarios/inn.md' } },
    });
    await toReview();
    await expectDiscardQuestion();
    button('Keep editing').click();
    await until(fixture, () => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    button('Save as scenario…').click();
    await until(fixture, () => expect(dialogNamed('File this scene as a scenario')).toBeDefined());
    button('Save', dialogNamed('File this scene as a scenario')!).click();
    await until(fixture, () => expect(host.saved).toHaveBeenCalledTimes(1));
    await until(fixture, () => expect(dialogNamed('File this scene as a scenario')).toBeUndefined());
    pressKey('Escape', dialogNamed('The Host sets the scene')!);
    expect(host.closed).toHaveBeenCalledTimes(1);
  });

  it('asks while a kept draft is not filed, whichever is on show, and not once both are (#1112)', async () => {
    const CUT = 'Rain on the cob';
    let made = 0;
    await show([[sceneFrame(RAIN)], [{ ...sceneFrame(CUT), endedWithoutReason: true }]], {
      routes: { 'POST /api/v1/scenarios': () => ({ path: `Scenarios/inn-${++made}.md` }) },
    });
    const file = async (times: number) => {
      button('Save as scenario…').click();
      await until(fixture, () => expect(dialogNamed('File this scene as a scenario')).toBeDefined());
      button('Save', dialogNamed('File this scene as a scenario')!).click();
      await until(fixture, () => expect(host.saved).toHaveBeenCalledTimes(times));
      await until(fixture, () => expect(dialogNamed('File this scene as a scenario')).toBeUndefined());
    };
    await toReview();
    await file(1);
    await type(fixture, labelled('Revise'), 'two hours later');
    button('Revise').click();
    await until(fixture, () => expect(scene()?.textContent).toBe(CUT));
    button('Show the previous draft').click();
    await until(fixture, () => expect(scene()?.textContent).toBe(RAIN));
    await expectDiscardQuestion();
    button('Keep editing').click();
    await until(fixture, () => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
    expect(host.closed).not.toHaveBeenCalled();
    button('Show the revision').click();
    await until(fixture, () => expect(scene()?.textContent).toBe(CUT));
    await file(2);
    pressKey('Escape', dialogNamed('The Host sets the scene')!);
    expect(host.closed).toHaveBeenCalledTimes(1);
  });

  it('files it among a character’s own, with a title and a body only', async () => {
    await show([[sceneFrame(RAIN)]], { routes: { 'POST /api/v1/characters/char-1/scenarios': { scenario: { id: 'scn-1' } } } });
    await toSave();
    await choose(fixture, home(), 'character:char-1');
    await sees(fixture, 'A character’s own scenarios keep a title and a body only.');
    expect(labelled('Description (optional)').disabled).toBe(true);
    await type(fixture, labelled('Name'), 'Rain');
    button('Save').click();
    await until(fixture, () =>
      expect(host.saved).toHaveBeenCalledWith({
        kind: 'character',
        characterId: 'char-1',
        scenarioId: 'scn-1',
        title: 'Rain',
        content: RAIN,
      }),
    );
    expect(post()?.body).toEqual({ title: 'Rain', content: RAIN });
  });

  it('wants a name, and stays open on a refusal', async () => {
    await show([[sceneFrame(RAIN)]], { routes: { 'POST /api/v1/scenarios': jsonResponse({ error: 'That name is already in use.' }, 400) } });
    await toSave();
    await type(fixture, labelled('Name'), ' ');
    button('Save').click();
    await until(fixture, () => expect(alert()).toBe('A scenario wants a name before it can be filed.'));
    await type(fixture, labelled('Name'), 'Rain');
    button('Save').click();
    await until(fixture, () => expect(alert()).toBe('That name is already in use.'));
    expect(button('Save').disabled).toBe(false);
    expect(host.saved).not.toHaveBeenCalled();
  });

  it('from a shelf, offers every home with the shelf’s own preselected, and no box to use the scene in', async () => {
    await show([[sceneFrame(RAIN)]], {
      routes: { 'POST /api/v1/projects/proj-1/scenarios': { path: 'Scenarios/rain.md' } },
      configure: (h) => {
        h.usable.set(false);
        h.cast.set([]);
        h.groupIds.set(['grp-1']);
        h.saveTargets.set('everywhere');
        h.home.set('group:grp-1');
      },
    });
    await toReview();
    expect(server.builds[0]).toMatchObject({ characterIds: [], groupIds: ['grp-1'] });
    expect(button('Use this scene')).toBeUndefined();
    expect(button('Close')).toBeDefined();
    button('Save as scenario…').click();
    await until(fixture, () =>
      expect([...(home()?.options ?? [])].map((o) => o.textContent)).toEqual([
        'Quilltap General',
        'Project: The Estate',
        'Group: Aeronauts Club',
        'Riya’s scenarios',
      ]),
    );
    expect(home().value).toBe('group:grp-1');
    await choose(fixture, home(), 'project:proj-1');
    button('Save').click();
    await until(fixture, () =>
      expect(host.saved).toHaveBeenCalledWith({ kind: 'project', projectId: 'proj-1', path: 'Scenarios/rain.md' }),
    );
  });
});
