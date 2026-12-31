import { TestBed } from '@angular/core/testing';

import type { StillFiledUnder } from '@/lib/api/contract/responses';
import { DEFAULT_SUBSYSTEM_DEFINITIONS } from '@/lib/foundry/subsystem-defaults';
import type { ProjectSummaryRow } from '@/lib/projects/project-page';
import { queryKeys } from '@/lib/query/keys';

import '../../editor/spec-harness';
import { clearBody, settle } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { WorkspaceBackdropRegistry, provideSubsystemBackdropReporter } from '../../workspace/workspace-backdrop';
import { ProsperoView } from './prospero-view';
import { button, buttons, dialog, field, mountProspero, projectServer, stubIntersectionObserver, text, type } from './spec-harness';

const PICTURE = DEFAULT_SUBSYSTEM_DEFINITIONS.prospero.backgroundImage;

function shelf(rows: ProjectSummaryRow[], owedBy: StillFiledUnder[] = []) {
  let projects = rows;
  const routes: Record<string, RouteAnswer> = {
    'GET /api/v1/projects': () => ({ projects }),
    'POST /api/v1/projects': ({ body }) => {
      const made = { ...row('p9', 'x', 0, 0), ...(body as { name: string }) };
      projects = [...projects, made];
      return { project: made };
    },
    'DELETE /api/v1/projects/p1': () => {
      projects = projects.filter((one) => one.id !== 'p1');
      return { success: true, owedBy };
    },
  };
  return routes;
}

const row = (id: string, name: string, chats: number, files: number, fields: Partial<ProjectSummaryRow> = {}) =>
  ({ id, name, createdAt: '', updatedAt: '', _count: { chats, files, characters: 0 }, ...fields }) as ProjectSummaryRow;

describe('qt-prospero-view', () => {
  beforeEach(() => stubIntersectionObserver());
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    window.localStorage.clear();
  });

  it('shows each project with its counts, its description and its two actions', async () => {
    const bed = await mountProspero(ProsperoView, {
      routes: shelf([row('p1', 'The Harbour Almanac', 1, 2, { description: 'Tides and tempers' }), row('p2', 'Kites', 0, 1)]),
    });
    await bed.until(() => expect(bed.element.querySelectorAll('.qt-entity-card')).toHaveLength(2));
    const [first, second] = [...bed.element.querySelectorAll('.qt-entity-card')].map(text);
    expect(first).toBe('The Harbour Almanac 1 chat • 2 files Tides and tempers Open');
    expect(second).toBe('Kites 0 chats • 1 file Open');
    expect(buttons('Delete project')).toHaveLength(2);
    expect(bed.element.querySelector('h1')!.textContent!.trim()).toBe('Projects · Prospero');
  });

  it('says why the list cannot be read', async () => {
    const bed = await mountProspero(ProsperoView, { routes: { 'GET /api/v1/projects': jsonResponse({ error: 'The ledger is out' }, 500) } });
    await bed.until(() => expect(text(bed.element)).toBe('Error: The ledger is out'));
  });

  it('keeps an open project, and what is typed in it, when neither read can be refreshed', async () => {
    const server = projectServer();
    let down = false;
    const unless = (route: string) => (request: never) => (down ? jsonResponse({ error: 'Starting' }, 503) : (server.routes[route] as (r: never) => unknown)(request));
    const bed = await mountProspero(ProsperoView, {
      routes: { ...server.routes, 'GET /api/v1/projects': unless('GET /api/v1/projects'), 'GET /api/v1/projects/p1': unless('GET /api/v1/projects/p1') },
      payload: { projectId: 'p1' },
    });
    await bed.until(() => button('Edit'));
    button('Edit').click();
    await settle(bed.fixture);
    const name = document.querySelector<HTMLInputElement>('input[aria-label="Project name"]')!;
    type(name, 'Typed, unsaved');
    const refreshed = () => bed.client.invalidateQueries({ queryKey: queryKeys.projects.all });

    down = true;
    await refreshed();
    await bed.until(() => expect(bed.toasts()).toHaveLength(2));
    expect(bed.toasts().join()).toContain('The project could not be refreshed just now; what you see is the last copy in hand. (Starting)');
    const kept = document.querySelector<HTMLInputElement>('input[aria-label="Project name"]');
    expect(kept).toBe(name);
    expect(kept!.value).toBe('Typed, unsaved');

    down = false;
    await refreshed();
    await bed.until(() => expect(bed.toasts()).toEqual([]));
    expect(document.querySelector<HTMLInputElement>('input[aria-label="Project name"]')!.value).toBe('Typed, unsaved');
  });

  it('invites a first project, makes it, and closes the dialog', async () => {
    const bed = await mountProspero(ProsperoView, { routes: shelf([]) });
    await bed.until(() => expect(text(bed.element)).toContain('No projects yet'));
    button('Create your first project').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    expect(field<HTMLInputElement>('Name', dialog()!).required).toBe(true);
    type(field<HTMLInputElement>('Name', dialog()!), 'Kites');
    button('Create', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    expect(bed.requests.find((r) => r.method === 'POST')!.body).toEqual({ name: 'Kites', description: null });
    expect(bed.toasts()).toEqual(['Project created successfully!']);
    await bed.until(() => expect(text(bed.element.querySelector('.qt-entity-card'))).toContain('Kites'));
  });

  it('keeps what was typed when the server refuses, and when a click lands outside (#516)', async () => {
    const bed = await mountProspero(ProsperoView, {
      routes: { ...shelf([]), 'POST /api/v1/projects': jsonResponse({ error: 'That name is taken' }, 400) },
    });
    await bed.until(() => expect(text(bed.element)).toContain('No projects yet'));
    button('Create Project').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    const name = field<HTMLInputElement>('Name', dialog()!);
    type(name, 'Kites');
    button('Create', dialog()!).click();
    await bed.until(() => expect(bed.toasts()).toEqual(['That name is taken']));
    dialog()!.parentElement!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    await settle(bed.fixture);
    expect(field<HTMLInputElement>('Name', dialog()!)).toBe(name);
    expect(name.value).toBe('Kites');

    // The next opening is a clean one.
    button('Cancel', dialog()!).click();
    await bed.until(() => expect(dialog()).toBeNull());
    button('Create Project').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
    expect(field<HTMLInputElement>('Name', dialog()!).value).toBe('');
  });

  it('strikes a project only once it is confirmed', async () => {
    const bed = await mountProspero(ProsperoView, { routes: shelf([row('p1', 'The Harbour Almanac', 0, 0)]) });
    await bed.until(() => expect(buttons('Delete project')).toHaveLength(1));
    const ask = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
    button('Delete project').click();
    await bed.until(() => expect(text(ask())).toContain('Strike this project from the ledger?'));
    button('Cancel', ask()!).click();
    await bed.until(() => expect(ask()).toBeNull());
    expect(bed.requests.some((r) => r.method === 'DELETE')).toBe(false);

    button('Delete project').click();
    await bed.until(() => expect(ask()).not.toBeNull());
    button('Delete project', ask()!).click();
    await bed.until(() => expect(text(bed.element)).toContain('No projects yet'));
    expect(bed.toasts()).toEqual(['Project deleted successfully!']);
  });

  it('says which store carries a struck project still, and why', async () => {
    const bed = await mountProspero(ProsperoView, { routes: shelf([row('p1', 'The Harbour Almanac', 0, 0)], [{ id: 's1', name: 'Harbour Papers', reason: 'converting' }]) });
    await bed.until(() => expect(buttons('Delete project')).toHaveLength(1));
    button('Delete project').click();
    const ask = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
    await bed.until(() => expect(ask()).not.toBeNull());
    button('Delete project', ask()!).click();
    await bed.until(() => expect(bed.toasts()).toEqual([
      'The project is gone from the books. "Harbour Papers" still carries it, being in the hands of the converters, and will be tidied when Quilltap next starts.',
    ]));
  });

  it('opens a project in place and comes back, with one picture reported at a time (bug 80)', async () => {
    const server = projectServer({ backgroundDisplayMode: 'latest_chat' });
    const bed = await mountProspero(ProsperoView, {
      routes: { ...server.routes, 'GET /api/v1/projects/p1?action=get-background': { backgroundUrl: '/files/tide.webp' } },
      providers: [provideSubsystemBackdropReporter()],
    });
    const reported = () => TestBed.inject(WorkspaceBackdropRegistry).entries()['tab-prospero']?.url;
    await bed.until(() => expect(reported()).toBe(PICTURE));
    (bed.element.querySelector('.qt-entity-card') as HTMLElement).click();
    await bed.until(() => expect(bed.element.querySelector('h1')!.textContent).toBe('The Harbour Almanac'));
    await bed.until(() => expect(reported()).toBe('/files/tide.webp'));
    button('← Projects').click();
    await bed.until(() => expect(bed.element.querySelectorAll('.qt-entity-card')).toHaveLength(1));
    expect(reported()).toBe(PICTURE);
  });

  it('opens on the project the address asks for, and makes a new page for another', async () => {
    const server = projectServer();
    const bed = await mountProspero(ProsperoView, {
      routes: { ...server.routes, 'GET /api/v1/projects/p2': { project: { ...server.record(), id: 'p2', name: 'Kites' } } },
      payload: { projectId: 'p1' },
    });
    await bed.until(() => button('Edit'));
    button('Edit').click();
    await settle(bed.fixture);
    expect(document.querySelector('input[aria-label="Project name"]')).not.toBeNull();
    bed.payload.set({ projectId: 'p2' });
    await bed.until(() => expect(bed.element.querySelector('h1')?.textContent).toBe('Kites'));
    expect(document.querySelector('input[aria-label="Project name"]')).toBeNull();
  });

  it('reads the list again when its tab is come back to, without taking it away', async () => {
    const bed = await mountProspero(ProsperoView, { routes: shelf([row('p1', 'The Harbour Almanac', 0, 0)]) });
    await bed.until(() => expect(buttons('Open')).toHaveLength(1));
    const reads = () => bed.requests.filter((r) => r.url === '/api/v1/projects').length;
    const before = reads();
    bed.visible.set(false);
    await settle(bed.fixture);
    bed.visible.set(true);
    await bed.until(() => expect(reads()).toBe(before + 1));
    expect(buttons('Open')).toHaveLength(1);
  });
});
