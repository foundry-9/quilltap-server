import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, nextFrame, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { ScenarioBrowserDialog } from './scenario-browser-dialog';
import { browserScenario, browserSource, button, labelled, pageText, sees, stubServer, type, until } from './testing';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ScenarioBrowserDialog],
  template: `<qt-scenario-browser-dialog [hierarchy]="hierarchy" (picked)="picked($event)" (closed)="closed()" />`,
})
class Host {
  readonly hierarchy = { projectId: 'proj-1', groupIds: [], characterId: null };
  readonly picked = vi.fn();
  readonly closed = vi.fn();
}

const SOURCES = [
  browserSource({
    scope: 'general',
    id: null,
    name: 'Quilltap General',
    mountPointId: 'mp-general',
    scenarios: [browserScenario({ path: 'Scenarios/moor.md', name: 'The Moor', isDefault: true, description: 'Fog, mostly.' })],
  }),
  browserSource(),
  browserSource({ id: 'proj-2', name: 'Farhouse', mountPointId: 'mp-9', scenarios: [browserScenario()] }),
];
const EVERYWHERE = '/api/v1/scenarios?action=everywhere';
const READ = 'GET /api/v1/scenarios?action=read&mountPointId=mp-9&path=Scenarios%2Fthe-attic.md';

let fixture: ComponentFixture<Host>;
let host: Host;

async function show(routes: Record<string, RouteAnswer> = {}) {
  // jsdom has neither.
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('CSS', { ...globalThis.CSS, escape: (value: string) => value });
  stubServer({ [`GET ${EVERYWHERE}`]: { sources: SOURCES }, [READ]: { scenario: { body: 'A **round** window.\n\n"Hush," <b>said</b> nobody.' } }, ...routes });
  configureQueryTestBed(createTestQueryClient());
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  await until(fixture, () => expect(pageText()).not.toContain('Dusting the shelves…'));
}
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')];
const titles = () => rows().map((row) => row.querySelector('.font-medium')!.textContent);
const search = () => document.querySelector<HTMLInputElement>('input[type="search"]')!;
const preview = () => document.querySelector('.prose');

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ScenarioBrowserDialog', () => {
  it('lists every shelf, and marks the chat’s own', async () => {
    await show();
    await nextFrame();
    expect(document.activeElement).toBe(search());
    expect(titles()).toEqual(['The Moor', 'The Attic']);
    expect(rows()[0].textContent).toContain('default');
    expect(rows()[0].textContent).toContain('Fog, mostly.');
    expect(rows()[1].textContent).toContain('Farhouse');
    const nav = document.querySelector('nav')!;
    expect([...nav.querySelectorAll('[aria-expanded]')].map((b) => b.textContent!.trim())).toEqual(['▾ General', '▾ Projects']);
    const marked = [...nav.querySelectorAll('li')].filter((li) => li.textContent!.includes('in this chat'));
    expect(marked.map((li) => li.querySelector('.truncate')!.textContent)).toEqual(['Quilltap General', 'Glasshouse']);
    expect(button('Use this scenario').disabled).toBe(true);
  });

  it('looks at one shelf, and folds a section', async () => {
    await show();
    const shelf = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('nav li button')].find((b) => b.textContent!.includes(name))!;
    expect(shelf('Glasshouse').title).toBe('Nothing filed here yet.');
    shelf('Glasshouse').click();
    await sees(fixture, 'Nothing filed here yet.');
    expect(rows()).toHaveLength(0);
    shelf('Farhouse').click();
    await settle(fixture);
    expect(titles()).toEqual(['The Attic']);
    // One shelf's rows need no owner.
    expect(rows()[0].textContent).not.toContain('Farhouse');
    // A search goes across them all again.
    await type(fixture, search(), 'fog');
    expect(titles()).toEqual(['The Moor']);
    await type(fixture, search(), 'zeppelin');
    expect(pageText()).toContain('Nothing on that shelf answers to the name.');
    document.querySelectorAll<HTMLButtonElement>('nav [aria-expanded]')[1].click();
    await settle(fixture);
    expect(shelf('Farhouse')).toBeUndefined();
    expect(document.querySelectorAll('nav [aria-expanded]')[1].textContent!.trim()).toBe('▸ Projects');
  });

  it('previews the highlighted scene as plain Markdown, and gives it back by ref', async () => {
    await show();
    rows()[1].click();
    await until(fixture, () => expect(preview()?.querySelector('strong')?.textContent).toBe('round'));
    // As a bare <ReactMarkdown> draws it: raw HTML is text, and speech is not coloured.
    expect(preview()!.textContent).toContain('"Hush," <b>said</b> nobody.');
    expect(preview()!.querySelector('span, b')).toBeNull();
    expect(rows()[1].getAttribute('aria-selected')).toBe('true');
    button('Use this scenario').click();
    expect(host.picked).toHaveBeenCalledExactlyOnceWith({
      kind: 'store',
      mountPointId: 'mp-9',
      path: 'Scenarios/the-attic.md',
      label: 'Farhouse › The Attic',
    });
    expect(host.closed).toHaveBeenCalledOnce();
  });

  it('shows the excerpt when the body cannot be read', async () => {
    await show({ [READ]: jsonResponse({ error: 'gone' }, 404) });
    rows()[1].click();
    await until(fixture, () => expect(preview()?.textContent).toContain('Dust, trunks and a single round window.'));
  });

  it('moves with the arrows and picks with Enter, or a double click', async () => {
    await show();
    pressKey('Enter', search());
    expect(host.picked).not.toHaveBeenCalled();
    pressKey('ArrowDown', search());
    pressKey('ArrowDown', search());
    pressKey('ArrowDown', search());
    await settle(fixture);
    expect(rows().map((row) => row.getAttribute('aria-selected'))).toEqual(['false', 'true']);
    pressKey('ArrowUp', search());
    pressKey('Enter', search());
    expect(host.picked).toHaveBeenLastCalledWith({ kind: 'general', path: 'Scenarios/moor.md' });
    rows()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(host.picked).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'store' }));
  });

  it('forgets a highlight the search has filtered away', async () => {
    await show();
    rows()[1].click();
    await settle(fixture);
    expect(button('Use this scenario').disabled).toBe(false);
    await type(fixture, search(), 'moor');
    expect(button('Use this scenario').disabled).toBe(true);
    expect(preview()).toBeNull();
  });

  it('asks for the archived as another list', async () => {
    const old = browserScenario({ path: 'Scenarios/old.md', name: 'Old Pier', archived: true });
    await show({ [`GET ${EVERYWHERE}&includeArchived=true`]: { sources: [browserSource({ scenarios: [old] })] } });
    labelled('Show archived').click();
    await until(fixture, () => expect(titles()).toEqual(['Old Pier']));
    expect(rows()[0].querySelector('.qt-badge-warning')!.textContent).toBe('archived');
  });

  it('says when the shelves cannot be reached', async () => {
    await show({ [`GET ${EVERYWHERE}`]: jsonResponse({ error: 'no' }, 500) });
    expect(pageText()).toContain('The shelves could not be reached:');
  });
});
