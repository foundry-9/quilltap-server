import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { queryKeys } from '@/lib/query/keys';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, routedFetch, type RouteAnswer } from '../../testing/query-harness';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { button } from '../salon/testing';
import { StateEditor, applyStateEdit } from './state-editor';
import { dialog, fill, press, words } from './testing';

const TYPE = { type: 'project' as 'project' | 'chat' };

@Component({
  selector: 'qt-state-editor-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [StateEditor],
  template: `<qt-state-editor [entityType]="type" entityId="p1" entityName="The Annals" (closed)="closed = closed + 1" />`,
})
class Host {
  readonly unused = input<string>();
  readonly client = inject(QueryClient);
  readonly type = TYPE.type;
  closed = 0;
}

async function open(type: 'project' | 'chat', routes: Record<string, RouteAnswer>, shown = 'textarea') {
  TYPE.type = type;
  const { fetchImpl, requests } = routedFetch(routes);
  vi.stubGlobal('fetch', fetchImpl);
  const toasts = { success: vi.fn(), error: vi.fn() };
  const confirm = vi.fn().mockResolvedValue(true);
  configureQueryTestBed(createTestQueryClient(), [
    { provide: ToastService, useValue: toasts },
    { provide: DialogService, useValue: { confirm } },
  ]);
  const { fixture } = mount(Host);
  const until = (check: () => void) =>
    vi.waitFor(async () => {
      await settle(fixture);
      check();
    });
  await until(() => expect(document.querySelector(shown)).not.toBeNull());
  const sent = () => requests.filter((request) => request.method !== 'GET');
  return { host: fixture.componentInstance, toasts, confirm, until, sent };
}
const text = () => document.querySelector('textarea')!;
const PROJECT = '/api/v1/projects/p1?action=';
const CHAT = '/api/v1/chats/p1?action=';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the state editor', () => {
  it('shows the state read-only until Edit, and saves what was changed', async () => {
    const { until, sent, toasts } = await open('project', { [`GET ${PROJECT}get-state`]: { state: { lamp: 'lit' } }, [`PUT ${PROJECT}set-state`]: {} });
    expect(words(dialog().querySelector('h2')!)).toBe('Project State - The Annals');
    expect([text().readOnly, text().value]).toEqual([true, '{\n  "lamp": "lit"\n}']);
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), '{"lamp": ');
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(true));
    fill(text(), '{"lamp": "out", "oil": 3}');
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(toasts.success).toHaveBeenCalledWith('State saved'));
    expect(sent()).toMatchObject([{ method: 'PUT', url: `${PROJECT}set-state`, body: { state: { lamp: 'out', oil: 3 } } }]);
    await until(() => expect(text().readOnly).toBe(true));
  });

  it('refuses a list', async () => {
    const { until, sent, toasts } = await open('project', { [`GET ${PROJECT}get-state`]: { state: {} } });
    expect(words(dialog())).toContain('No state data');
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), '[1]');
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    expect(toasts.error).toHaveBeenCalledWith('State must be a JSON object');
    expect(sent()).toEqual([]);
  });

  it('keeps what is typed when the state changes meanwhile (#279), and does not undo that change', async () => {
    let state: object = { lamp: 'lit', oil: 3 };
    const { host, until, sent } = await open('project', { [`GET ${PROJECT}get-state`]: () => ({ state }), [`PUT ${PROJECT}set-state`]: {} });
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), '{"lamp": "out", "oil": 3}');
    state = { lamp: 'lit', oil: 2, visitor: 'Inez' };
    host.client.setQueryData(queryKeys.projects.state('p1'), { state });
    await until(() => expect(text().value).toBe('{"lamp": "out", "oil": 3}'));
    press('Save', dialog());
    await until(() => expect(sent()).toHaveLength(1));
    expect(sent()[0].body).toEqual({ state: { lamp: 'out', oil: 2, visitor: 'Inez' } });
  });

  it('shows an unreadable file as it is, and will not save it unmended (#700)', async () => {
    const raw = '{\n   lanternOil: 12\n}';
    const { until, sent } = await open('project', { [`GET ${PROJECT}get-state`]: { state: {}, unreadable: { raw, error: 'Unexpected token l' } }, [`PUT ${PROJECT}set-state`]: {} });
    expect(words(dialog().querySelector('[role="alert"]')!)).toContain('This state.json cannot be read.');
    expect(text().value).toBe(raw);
    press('Edit', dialog());
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(true));
    fill(text(), '{"lanternOil": 12}');
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(sent()).toMatchObject([{ body: { state: { lanternOil: 12 } } }]));
  });

  it.each(['project', 'chat'] as const)('says why when a %s’s state cannot be loaded, and offers nothing to edit until it can', async (type) => {
    const url = type === 'chat' ? CHAT : PROJECT;
    let answer: () => object | Response = () => jsonResponse({ error: 'Failed to get state' }, 500);
    const { until, sent } = await open(type, { [`GET ${url}get-state`]: () => answer() }, '.qt-alert-error, textarea');
    expect(document.querySelector('textarea')).toBeNull();
    expect(words(dialog())).toContain('Failed to get state');
    expect(words(dialog())).not.toContain('No state data');
    expect([...dialog().querySelectorAll('button')].map((each) => words(each))).not.toEqual(expect.arrayContaining(['Edit']));
    expect(words(dialog())).not.toContain('Reset State');

    answer = () => ({ state: { lamp: 'lit' } });
    press('Retry', dialog());
    await until(() => expect(text().value).toBe('{\n  "lamp": "lit"\n}'));
    expect(button(dialog(), 'Edit').disabled).toBe(false);
    expect(sent()).toEqual([]);
  });

  it('L346: names each layer a chat inherits that could not be read, and still saves the chat’s own', async () => {
    const { until, sent } = await open('chat', {
      [`GET ${CHAT}get-state`]: { state: { lamp: 'lit' }, chatState: { lamp: 'lit' }, unreadableTiers: ['project', 'general'] },
      [`PUT ${CHAT}set-state`]: {},
    });
    expect(words(dialog())).toContain('could not be read just now: project, general.');
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), '{"lamp": "out"}');
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(sent()).toMatchObject([{ body: { state: { lamp: 'out' } } }]));
  });

  it('says nothing of unread layers when all were read', async () => {
    await open('chat', { [`GET ${CHAT}get-state`]: { state: { lamp: 'lit' }, chatState: {}, projectState: { lamp: 'lit' } } });
    expect(words(dialog())).toContain('Inherited from project: lamp');
    expect(dialog().querySelector('.qt-alert-warning')).toBeNull();
  });

  it('does not write over a file that has since become unreadable', async () => {
    let answer: object = { state: { lamp: 'lit' } };
    const { until, sent, toasts } = await open('project', { [`GET ${PROJECT}get-state`]: () => answer });
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), '{"lamp": "out"}');
    answer = { state: {}, unreadable: { raw: '{lamp', error: 'bad' } };
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('Mend the unreadable state before saving it'));
    expect(sent()).toEqual([]);
    expect(text().value).toBe('{"lamp": "out"}');
  });

  it('sweeps it clean only when told to', async () => {
    const { confirm, until, sent, toasts } = await open('project', { [`GET ${PROJECT}get-state`]: { state: { lamp: 'lit' } }, [`DELETE ${PROJECT}reset-state`]: {} });
    confirm.mockResolvedValueOnce(false);
    press('Reset State', dialog());
    await until(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ confirmLabel: 'Reset state', tone: 'danger' })));
    expect(sent()).toEqual([]);
    press('Reset State', dialog());
    await until(() => expect(toasts.success).toHaveBeenCalledWith('State reset'));
    expect(sent()).toMatchObject([{ method: 'DELETE' }]);
  });

  it('keeps the text and says why when it is not saved', async () => {
    const { until, toasts } = await open('project', { [`GET ${PROJECT}get-state`]: { state: {} }, [`PUT ${PROJECT}set-state`]: () => jsonResponse({ error: 'The store is shut.' }, 500) });
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), '{"a": 1}');
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The store is shut.'));
    expect([text().value, text().readOnly]).toEqual(['{"a": 1}', false]);
  });

  it('asks before Escape or the backdrop discards what was typed', async () => {
    const { confirm, host, until } = await open('project', { [`GET ${PROJECT}get-state`]: { state: {} } });
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), '{"a": 1}');
    confirm.mockResolvedValue(false);
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    text().focus();
    text().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await until(() => expect(confirm).toHaveBeenCalled());
    expect(host.closed).toBe(0);
  });
});

describe('a chat’s state', () => {
  const answer = {
    state: { mood: 'grim', season: 'autumn', lamp: 'lit' },
    chatState: { mood: 'grim' },
    projectState: { season: 'autumn' },
    generalState: { lamp: 'lit' },
    groupTier: { status: 'ambiguous', candidates: [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }] },
  };

  it('says what it inherits', async () => {
    await open('chat', { [`GET ${CHAT}get-state`]: answer });
    expect(words(dialog())).toContain('Inherited from project: season');
    expect(words(dialog())).toContain('Inherited from general: lamp');
    expect(words(dialog())).toContain('2 groups apply — group state is not merged here. Edit each group’s state from its own page.');
  });

  it('offers no reset where it only inherits, and one where it holds something', async () => {
    let state: object = { ...answer, state: { season: 'autumn', lamp: 'lit' }, chatState: {} };
    const { host, until } = await open('chat', { [`GET ${CHAT}get-state`]: () => state });
    expect(text().value).toContain('autumn');
    expect(words(dialog())).not.toContain('Reset State');
    state = answer;
    await host.client.invalidateQueries();
    await until(() => expect(words(dialog())).toContain('Reset State'));
  });

  it('takes only what was changed: a key it inherits is not copied into the chat', async () => {
    const { until, sent } = await open('chat', { [`GET ${CHAT}get-state`]: answer, [`PUT ${CHAT}set-state`]: {} });
    press('Edit', dialog());
    await until(() => expect(text().readOnly).toBe(false));
    fill(text(), JSON.stringify({ ...answer.state, mood: 'gay', lamp: 'out' }));
    await until(() => expect(button(dialog(), 'Save').disabled).toBe(false));
    press('Save', dialog());
    await until(() => expect(sent()).toMatchObject([{ body: { state: { mood: 'gay', lamp: 'out' } } }]));
  });
});

describe('applyStateEdit', () => {
  it('changes, adds and takes out what the person did, and nothing else', () => {
    const own = { kept: 1, changed: 1, dropped: 1, late: 'new' };
    const shown = { kept: 1, changed: 1, dropped: 1, late: 'old', inherited: { a: 1 } };
    expect(applyStateEdit(own, shown, { kept: 1, changed: 2, late: 'old', inherited: { a: 1 }, added: null })).toEqual({ kept: 1, changed: 2, late: 'new', added: null });
  });
});
