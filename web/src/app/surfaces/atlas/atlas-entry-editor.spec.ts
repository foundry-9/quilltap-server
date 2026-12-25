import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import type { ComponentFixture } from '@angular/core/testing';

import { AtlasRequestError } from '@/lib/atlas/request';
import type { AtlasContainer } from '@/lib/atlas/container';
import type { AtlasLoreDraft } from '@/lib/atlas/lore-draft/request-schema';
import { ATLAS_GRAPHIC_PROMPT_SOFT_LIMIT, type AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types';

import { RichEditor } from '../../editor/rich-editor';
import { expectDiscardQuestion } from '../../testing/discard-question';
import { clearBody, mount, pressKey, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { AtlasEntryEditor } from './atlas-entry-editor';
import { CONVERTIBLE, PROJECT, atlasFetch } from './atlas-fixtures';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasEntryEditor],
  template: `
    @if (open()) {
      <qt-atlas-entry-editor
        [container]="container"
        containerLabel="Quilltap General"
        [entry]="entry()"
        initialFolder="Vehicles"
        [initialDraft]="draft()"
        [mutations]="mutations"
        (closed)="calls.push('closed')"
        (saved)="calls.push('saved')"
      />
    }
  `,
})
class Host {
  readonly open = signal(false);
  readonly container: AtlasContainer = { scope: 'general', id: null };
  readonly entry = signal<AtlasEntryWithOrigin | null>(null);
  readonly draft = signal<AtlasLoreDraft | undefined>(undefined);
  readonly mutations = {
    create: vi.fn(async (..._args: unknown[]) => CONVERTIBLE),
    update: vi.fn(async (..._args: unknown[]) => CONVERTIBLE),
  };
  readonly calls: string[] = [];
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
let host: Host;

async function show(change: (host: Host) => void = () => {}, answers: Record<string, unknown> = {}) {
  vi.stubGlobal('fetch', atlasFetch(answers).fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  change(host);
  host.open.set(true);
  await settle(fixture);
}

const field = <T extends HTMLElement = HTMLInputElement>(label: string): T =>
  document.getElementById([...document.querySelectorAll('label')].find((l) => l.textContent!.trim() === label)!.htmlFor) as unknown as T;
async function type(target: HTMLInputElement | HTMLTextAreaElement, value: string) {
  target.value = value;
  target.dispatchEvent(new Event('input', { bubbles: true }));
  await settle(fixture);
}
async function save() {
  document.querySelector<HTMLElement>('.qt-dialog-footer .qt-button-primary')!.click();
  await settle(fixture);
}
const text = (selector: string) => document.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim();
const WARNING = '[data-testid="atlas-graphic-prompt-warning"]';
const NOTICES = '[data-testid="atlas-overlap-notices"]';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a new entry', () => {
  it('closes at once while untouched, and asks once there are words to lose', async () => {
    await show();
    pressKey('Escape', document.querySelector('[role="dialog"]')!);
    expect(host.calls).toEqual(['closed']);
    await type(field('Name'), 'Convertible');
    await expectDiscardQuestion();
    expect(host.calls).toEqual(['closed']);
  });

  it('guards the wizard’s draft, which is filed nowhere yet', async () => {
    await show((h) => h.draft.set({ name: 'The Convertible', aliases: [], graphicPrompt: '', knowledge: 'Won at cards.' }));
    await expectDiscardQuestion();
    expect(host.calls).toEqual([]);
  });

  it('needs a name, and is created with every field', async () => {
    await show();
    expect(text('.qt-dialog-title')).toBe('New Atlas entry');
    expect(document.body.textContent).toContain('Will be kept in Quilltap General');
    expect(document.body.textContent).not.toContain('Pictures');
    await save();
    expect(text('[role="alert"]')).toBe('Every entry needs a name to be found by.');
    expect(field('Name').getAttribute('aria-describedby')).toBe(document.querySelector('[role="alert"]')!.id);

    await type(field('Name'), ' Convertible ');
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await type(field<HTMLTextAreaElement>('Graphic prompt'), 'Cream paintwork');
    document.querySelector<HTMLInputElement>('.qt-dialog-body input[type="checkbox"]')!.click();
    await settle(fixture);
    await save();
    expect(host.mutations.create).toHaveBeenCalledWith(host.container, {
      name: 'Convertible',
      aliases: [],
      graphicPrompt: 'Cream paintwork',
      knowledge: null,
      alwaysOn: true,
      folder: 'Vehicles',
      emoji: null,
      svg: null,
    });
    expect(toasts.success).toHaveBeenCalledWith('"Convertible" is inked into the Atlas');
    expect(host.calls).toEqual(['saved']);
  });

  it('opens on the wizard’s draft, its knowledge in the editor', async () => {
    await show((h) => h.draft.set({ name: 'The Convertible', aliases: ['the roadster'], graphicPrompt: null, knowledge: 'Won at cards.' }));
    expect(field('Name').value).toBe('The Convertible');
    await vi.waitFor(() => expect(text('[role="textbox"][aria-label="Knowledge"]')).toBe('Won at cards.'));
    await save();
    expect(host.mutations.create.mock.calls[0][1]).toMatchObject({ aliases: ['the roadster'], knowledge: 'Won at cards.' });
  });

  it('a save made at once goes with the last word typed in the knowledge', async () => {
    await show();
    await type(field('Name'), 'Convertible');
    const editor = fixture.debugElement.query(By.directive(RichEditor)).componentInstance as RichEditor;
    editor.prependText('Won at cards.');
    await save();
    expect(host.mutations.create.mock.calls[0][1]).toMatchObject({ knowledge: expect.stringContaining('Won at cards.') });
  });

  it('counts the graphic prompt, and warns past the soft limit without blocking', async () => {
    await show();
    const prompt = field<HTMLTextAreaElement>('Graphic prompt');
    const count = () => text(`#${prompt.getAttribute('aria-describedby')} p`);
    expect(count()).toBe(`0 / ${ATLAS_GRAPHIC_PROMPT_SOFT_LIMIT} characters`);
    await type(prompt, 'x'.repeat(ATLAS_GRAPHIC_PROMPT_SOFT_LIMIT));
    expect(document.querySelector(WARNING)).toBeNull();
    const long = 'x'.repeat(ATLAS_GRAPHIC_PROMPT_SOFT_LIMIT + 1);
    await type(prompt, long);
    expect(text(WARNING)).toContain('Warning: past 200 characters the painters tend to skim. It will still be saved — but');
    await type(field('Name'), 'Convertible');
    await save();
    expect(host.mutations.create.mock.calls[0][1]).toMatchObject({ graphicPrompt: long });
  });

  it('shows a taken name under the name; any other refusal is a toast', async () => {
    await show();
    host.mutations.create.mockRejectedValueOnce(new AtlasRequestError('taken', 409, 'NAME_TAKEN', { name: 'Convertible' }));
    await type(field('Name'), 'Convertible');
    await save();
    expect(text('[role="alert"]')).toContain('An entry called "Convertible" is already filed in this atlas');
    expect(field('Name').getAttribute('aria-invalid')).toBe('true');
    expect(toasts.error).not.toHaveBeenCalled();
    host.mutations.create.mockRejectedValueOnce(new AtlasRequestError('The store is shut', 409, 'NO_STORE', {}));
    await save();
    expect(toasts.error).toHaveBeenCalledWith('The store is shut');
    expect(host.calls).toEqual([]);
  });
});

describe('an existing entry', () => {
  it('is updated under its own tier, and has pictures', async () => {
    await show((h) => h.entry.set(CONVERTIBLE));
    expect(text('.qt-dialog-title')).toBe('Edit Convertible');
    expect(document.body.textContent).toContain('Kept in Quilltap General');
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        'No pictures yet. A picture is for you — it shows in the browser and in the chip’s card, and is never shown to a painter. Generate draws from the graphic prompt (or the name, when there is none).',
      ),
    );
    await type(field('Aliases'), 'dinghy');
    field('Aliases').dispatchEvent(new Event('blur'));
    await save();
    expect(host.mutations.update).toHaveBeenCalledWith(
      host.container,
      'car',
      expect.objectContaining({ name: 'Convertible', aliases: ['lander', 'dinghy'], folder: '' }),
    );
    expect(toasts.success).toHaveBeenCalledWith('Saved');
  });

  it('shows its own overlap notices of both kinds, while the term is on the page', async () => {
    await show((h) => h.entry.set(CONVERTIBLE), {
      'GET /api/v1/atlas?action=overlaps': {
        overlaps: [
          { term: 'lander', entryId: 'car', kind: 'entry', otherName: 'Moon Lander', otherOrigin: PROJECT },
          { term: 'Convertible', entryId: 'car', kind: 'character', otherName: 'Percival Dunmore' },
          { term: 'Convertible', entryId: 'other', kind: 'entry', otherName: 'Elsewhere' },
        ],
      },
    });
    await vi.waitFor(() => expect(document.querySelectorAll(`${NOTICES} li`)).toHaveLength(2));
    const read = () => [...document.querySelectorAll(`${NOTICES} li`)].map((li) => li.textContent!.replace(/\s+/g, ' ').trim());
    expect(read()).toEqual([
      'Note: another reachable entry, “Moon Lander” (Project: The Quest), also answers to “lander”. Only one of them will be told of when it is spoken.',
      'Note: “Convertible” is Percival Dunmore’s name or alias, and a person’s name always wins — this term will never match the entry.',
    ]);
    document.querySelector<HTMLElement>('[aria-label="Remove alias lander"]')!.click();
    await settle(fixture);
    expect(read()).toHaveLength(1);
  });
});
