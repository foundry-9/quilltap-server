import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { DisguiseSelection, DisguiseSelectionMode } from '@/lib/schemas/disguise.types';
import type { PreviousDisguises } from '@/lib/ui/disguises/arrives-as';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { MOUNT, ORLOV, disguisesFetch, reachable } from './disguise-fixtures';
import { DisguiseSelector } from './disguise-selector';

// Mirrors `__tests__/unit/components/disguises/disguise-selector.test.tsx`.

const ADA = { id: 'ada', name: 'Ada' };
const BERT = { id: 'bert', name: 'Bert' };
const COUNT = reachable('d1', ORLOV);
const FILE = { mountPointId: MOUNT, path: 'Disguises/Count Orlov.md' };

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguiseSelector],
  template: `
    <qt-disguise-selector
      [characters]="characters()"
      [projectId]="projectId()"
      [chatId]="chatId()"
      [defaultModes]="modes()"
      [previousDisguises]="previous()"
      [disabled]="disabled()"
      (selectionsChanged)="reports.push($event)"
    />
  `,
})
class Host {
  readonly characters = signal([ADA, BERT]);
  readonly projectId = signal<string | null>(null);
  readonly chatId = signal<string | null>(null);
  readonly modes = signal<Record<string, DisguiseSelectionMode> | null>(null);
  readonly previous = signal<PreviousDisguises | null>(null);
  readonly disabled = signal(false);
  readonly reports: DisguiseSelection[][] = [];
}

let server: ReturnType<typeof disguisesFetch>;
let fixture: ComponentFixture<Host>;
let host: Host;

async function show(pools: Record<string, unknown[]>, change: (host: Host) => void = () => {}) {
  server = disguisesFetch(
    Object.fromEntries(Object.entries(pools).map(([id, disguises]) => [`GET /api/v1/characters/${id}/disguises`, { disguises }])),
  );
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient());
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  change(host);
  await vi.waitFor(async () => {
    await settle(fixture);
    expect(server.requests.length).toBeGreaterThanOrEqual(host.characters().length);
  });
  await settle(fixture);
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-testid="disguise-selector-row-${id}"]`);
const badge = (id: string) => row(id)!.querySelector('[data-testid="disguise-selector-badge"]')!.textContent;
const click = async (target: HTMLElement) => {
  target.click();
  await settle(fixture);
};
const option = (id: string, words: string) =>
  [...row(id)!.querySelectorAll('label')].find((label) => label.textContent!.replace(/\s+/g, ' ').trim() === words)!.querySelector('input')!;
const unfold = (id: string) => click(row(id)!.querySelector('button')!);

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the "Arrives as" rows', () => {
  it('hide a character with nothing within reach, and the block when that is everyone', async () => {
    await show({ ada: [COUNT], bert: [reachable('d2', { archivedAt: '2026-12-01T00:00:00.000Z' })] });
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(row('ada')).toBeTruthy();
    });
    expect(row('bert')).toBeNull();
    expect(document.querySelector('qt-disguise-selector')!.className).toBe('block');
    host.characters.set([BERT]);
    await settle(fixture);
    expect(document.querySelector('[data-testid="disguise-selector"]')).toBeNull();
    expect(document.querySelector('qt-disguise-selector')!.className).toBe('hidden');
  });

  it('open on "As before" for a seat the server would carry over, and report nothing untouched', async () => {
    await show({}, (h) => {
      h.modes.set({ bert: 'previous_chat', ada: 'previous_chat' });
      h.previous.set({ bert: { name: 'Miss Fenwick', portraitUrl: '/face.webp' } });
    });
    expect(badge('bert')).toBe('As before: Miss Fenwick');
    expect(row('ada')).toBeNull();
    await unfold('bert');
    expect(option('bert', 'As before: Miss Fenwick').checked).toBe(true);
    expect(row('bert')!.querySelector('img')!.alt).toBe('Portrait of Miss Fenwick');
    expect(host.reports).toEqual([[]]);
  });

  it('report a disguise chosen by its file, and the company in on it', async () => {
    await show({ ada: [COUNT] });
    expect(badge('ada')).toBe('As themself');
    await unfold('ada');
    expect(row('ada')!.querySelector('[role="radiogroup"]')!.getAttribute('aria-label')).toBe('How Ada arrives');
    expect(row('ada')!.querySelector('[role="group"]')!.getAttribute('aria-label')).toBe('General');
    await click(option('ada', 'Count Orlov'));
    expect(badge('ada')).toBe('As Count Orlov');
    expect(row('ada')!.querySelector('[data-testid="disguise-preview"]')!.textContent).toContain('Also known as the Count');
    expect(host.reports.at(-1)).toEqual([{ characterId: 'ada', mode: 'chosen', disguise: FILE }]);

    await click(option('ada', 'The company knows who it is'));
    expect(host.reports.at(-1)).toEqual([{ characterId: 'ada', mode: 'chosen', disguise: FILE, inOnIt: 'everyone' }]);

    await click(option('ada', 'As themself'));
    expect(host.reports.at(-1)).toEqual([{ characterId: 'ada', mode: 'none' }]);
    expect(host.reports).toHaveLength(4);
  });

  it('drop the choice of a character who leaves the cast, and warn of one disguise for two', async () => {
    await show({ ada: [COUNT], bert: [COUNT] });
    for (const id of ['ada', 'bert']) {
      await unfold(id);
      await click(option(id, 'Count Orlov'));
    }
    expect(row('ada')!.querySelector('[role="alert"]')).toBeNull();
    expect(row('bert')!.querySelector('[role="alert"]')!.textContent).toBe('Count Orlov is already chosen for Ada.');
    host.characters.set([BERT]);
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(host.reports.at(-1)).toEqual([{ characterId: 'bert', mode: 'chosen', disguise: FILE }]);
    });
    expect(row('bert')!.querySelector('[role="alert"]')).toBeNull();
  });

  it('read the pool the project gives, or the chat’s when no project is named', async () => {
    await show({ ada: [COUNT] }, (h) => {
      h.characters.set([ADA]);
      h.chatId.set('chat1');
    });
    expect(server.requests.at(-1)!.url).toBe('/api/v1/characters/ada/disguises?action=reach&chatId=chat1');
    host.projectId.set('p1');
    await vi.waitFor(async () => {
      await settle(fixture);
      expect(server.requests.at(-1)!.url).toBe('/api/v1/characters/ada/disguises?action=reach&projectId=p1');
    });
  });

  it('can be disabled', async () => {
    await show({ ada: [COUNT] }, (h) => h.disabled.set(true));
    expect(row('ada')!.querySelector('button')!.disabled).toBe(true);
  });
});
