import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { InventoryContainer } from '@/lib/inventory/container';
import { InventoryRequestError } from '@/lib/inventory/request';
import type { ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { expectDiscardQuestion } from '../../testing/discard-question';
import { byText, clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { BOW, KIT, LAMP, OWN, inventoryFetch, thing } from './inventory-fixtures';
import type { InventoryCreateMode } from './inventory-item-actions';
import { InventoryItemEditor } from './inventory-item-editor';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InventoryItemEditor],
  template: `
    <qt-inventory-item-editor
      [container]="container()"
      containerLabel="Bertram's inventory"
      [item]="item()"
      [createMode]="mode()"
      initialFolder="Tools"
      [poolItems]="pool()"
      projectId="p1"
      [mutations]="mutations"
      (closed)="calls.push('closed')"
      (saved)="calls.push('saved')"
    />
  `,
})
class Host {
  readonly container = signal<InventoryContainer>({ scope: 'character', id: 'c1' });
  readonly item = signal<ResolvedInventoryItem | null>(null);
  readonly mode = signal<InventoryCreateMode>('item');
  readonly pool = signal<ResolvedInventoryItem[]>([BOW, LAMP, KIT, thing('old', { archivedAt: '2026-01-01' })]);
  readonly mutations = {
    create: vi.fn(async (..._args: unknown[]) => LAMP),
    update: vi.fn(async (..._args: unknown[]) => LAMP),
    clearOverrides: vi.fn(async (..._args: unknown[]) => LAMP),
  };
  readonly calls: string[] = [];
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
let host: Host;

async function show(change: (host: Host) => void = () => {}, answers: Record<string, unknown> = {}) {
  vi.stubGlobal('fetch', inventoryFetch(answers).fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  change(host);
  await settle(fixture);
}

/** The control a `<label for>` names. */
const field = <T extends HTMLElement = HTMLInputElement>(label: string): T =>
  document.getElementById([...document.querySelectorAll('label')].find((l) => l.textContent!.trim() === label)!.htmlFor) as unknown as T;
const box = (label: string) =>
  [...document.querySelectorAll('label')]
    .find((l) => l.textContent!.trim().startsWith(label))!
    .querySelector<HTMLInputElement>('input')!;
const inherit = (name: string) => document.querySelector<HTMLInputElement>(`[aria-label="Inherit ${name}"]`);
const title = () => document.querySelector('.qt-dialog-title')!.textContent;

async function type(target: HTMLInputElement | HTMLTextAreaElement, value: string) {
  target.value = value;
  target.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
}
async function click(target: HTMLElement) {
  target.click();
  await settle(fixture);
}
const save = () => click(document.querySelector<HTMLElement>('.qt-dialog-footer .qt-button-primary')!);

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a new object', () => {
  it('closes at once while untouched, and asks once there are words to lose', async () => {
    await show();
    pressKey('Escape', document.querySelector('[role="dialog"]')!);
    expect(host.calls).toEqual(['closed']);
    await type(field('Name'), 'lantern');
    await expectDiscardQuestion();
    expect(host.calls).toEqual(['closed']);
  });

  it('needs a name, and is created with every field', async () => {
    await show();
    expect(title()).toBe('New object');
    expect(document.body.textContent).toContain("Will be kept in Bertram's inventory");
    await save();
    expect(toasts.error).toHaveBeenCalledWith('An object needs a name');
    expect(host.mutations.create).not.toHaveBeenCalled();

    await type(field('Name'), ' lantern ');
    await type(field<HTMLTextAreaElement>('What the characters know about it'), 'It hums.');
    await type(field<HTMLTextAreaElement>('Metadata'), '{"weight": 2}');
    await type(field('Carried at most'), '3');
    await click(box('Can be copied'));
    await save();
    expect(host.mutations.create).toHaveBeenCalledWith(
      { scope: 'character', id: 'c1' },
      {
        name: 'lantern',
        title: null,
        description: 'It hums.',
        imageDescription: null,
        showInAvatar: false,
        equippedByDefault: false,
        maxEquipped: 3,
        canCopy: true,
        emoji: null,
        svg: null,
        metadata: { weight: 2 },
        folder: 'Tools',
        kind: 'item',
        isArchetype: false,
        itemIds: [],
      },
      'p1',
    );
    expect(toasts.success).toHaveBeenCalledWith('" lantern " is laid on the table');
    expect(host.calls).toEqual(['saved']);
  });

  it('refuses metadata that is not an object', async () => {
    await show();
    await type(field('Name'), 'lantern');
    await type(field<HTMLTextAreaElement>('Metadata'), '[1]');
    await save();
    expect(toasts.error).toHaveBeenCalledWith('Metadata must be a JSON object');
    expect(host.mutations.create).not.toHaveBeenCalled();
  });

  it('becomes an archetype by its box', async () => {
    await show((h) => h.mode.set('archetype'));
    expect(title()).toBe('New archetype');
    expect(box('Archetype').checked).toBe(true);
    await click(box('Archetype'));
    expect(title()).toBe('New object');
  });

  it('stays open with the server’s words when it is refused, the SVG’s under the box', async () => {
    await show((h) => h.mutations.create.mockRejectedValue(new InventoryRequestError('That SVG has a script in it', 400, null, { field: 'svg' })));
    await type(field('Name'), 'lantern');
    await save();
    expect(toasts.error).toHaveBeenCalledWith('That SVG has a script in it');
    expect(host.calls).toEqual([]);
    expect((byText('Save') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('a kit', () => {
  it('chooses members from what can be put in one', async () => {
    await show((h) => h.mode.set('kit'));
    expect(title()).toBe('New kit');
    const members = [...document.querySelectorAll('[aria-label="Kit members"] li')];
    expect(members.map((member) => member.textContent!.trim().replace(/\s+/g, ' '))).toEqual(['magic bowArchetype', 'lantern']);
    expect(document.querySelector('#inventory-maxEquipped')).toBeNull();
    await click(members[1].querySelector('input')!);
    await click(members[0].querySelector('input')!);
    await click(members[1].querySelector('input')!);
    await type(field('Name'), 'night kit');
    await save();
    expect(host.mutations.create.mock.calls[0][1]).toMatchObject({ kind: 'kit', isArchetype: false, itemIds: ['bow'] });
  });

  it('in a project may name Quilltap General’s objects too', async () => {
    await show(
      (h) => {
        h.mode.set('kit');
        h.container.set({ scope: 'project', id: 'p1' });
        h.pool.set([]);
      },
      { 'GET /api/v1/inventory': { items: [thing('rope', { origin: { scope: 'general', id: null, name: 'General' } })] } },
    );
    await vi.waitFor(() => expect(byText('rope')).toBeTruthy());
  });
});

describe('an instance', () => {
  const instance = thing('copy', {
    name: 'magic bow',
    title: 'Heartseeker',
    description: 'Never misses.',
    parentId: 'bow',
    parentName: 'magic bow',
    overriddenFields: ['title'],
    origin: OWN,
  });

  it('shows the archetype’s value greyed; unticking makes it an override, re-ticking clears one', async () => {
    await show((h) => h.item.set(instance));
    expect(title()).toBe('Edit Heartseeker');
    expect(document.body.textContent).toContain('an instance of magic bow');
    const description = field<HTMLTextAreaElement>('What the characters know about it');
    expect(description.value).toBe('Never misses.');
    expect(description.classList).toContain('opacity-60');
    expect(inherit('description')!.checked).toBe(true);
    expect(inherit('title')!.checked).toBe(false);
    expect([...document.querySelectorAll('label')].some((l) => l.textContent!.trim().startsWith('Archetype'))).toBe(false);

    await click(inherit('description')!);
    expect(description.classList).not.toContain('opacity-60');
    await type(description, 'Mine now.');
    await click(inherit('title')!);
    expect(field('Title').value).toBe('');
    await save();

    expect(host.mutations.update).toHaveBeenCalledWith(
      { scope: 'character', id: 'c1' },
      'copy',
      { folder: '', description: 'Mine now.' },
      'p1',
    );
    expect(host.mutations.clearOverrides).toHaveBeenCalledWith({ scope: 'character', id: 'c1' }, 'copy', ['title']);
    expect(toasts.success).toHaveBeenCalledWith('Saved');
  });

  it('typing in an inherited field ends the inheritance; leaving the SVG box unchanged does not', async () => {
    await show((h) => h.item.set(instance));
    const svg = document.querySelector<HTMLTextAreaElement>('[data-testid="glyph-editor"] textarea')!;
    svg.dispatchEvent(new Event('blur'));
    await settle(fixture);
    expect(inherit('svg')!.checked).toBe(true);
    await type(svg, '<svg></svg>');
    expect(inherit('svg')!.checked).toBe(false);
    expect(inherit('emoji')!.checked).toBe(true);
  });

  it('guards a change of what it inherits alone', async () => {
    await show((h) => h.item.set(instance));
    await click(inherit('title')!);
    await expectDiscardQuestion();
    expect(host.calls).toEqual([]);
  });

  it('says when its archetype is out of view', async () => {
    await show((h) => {
      h.item.set(instance);
      h.pool.set([]);
    });
    expect(document.body.textContent).toContain('· an instance whose archetype is out of view');
  });

  it('shows the archetype’s pictures as the archetype’s', async () => {
    await show((h) => h.item.set(instance), {
      'GET /api/v1/inventory/copy/images': { current: 'f9', images: [{ fileId: 'f9', thumbnailUrl: '/t/f9', inherited: true }] },
    });
    await vi.waitFor(() =>
      expect(byText("Showing the archetype's pictures; upload or generate one to give this object its own.")).toBeTruthy(),
    );
    expect(document.querySelector('[aria-label="View picture full screen"]')).toBeTruthy();
  });
});
