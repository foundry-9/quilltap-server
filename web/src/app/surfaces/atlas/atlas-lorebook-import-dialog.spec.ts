import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import type { AtlasContainer } from '@/lib/atlas/container';
import type { AtlasLorebookImportSource } from '@/lib/atlas/lorebook-words';
import type { LorebookImportResult } from '@/lib/sillytavern/lorebook';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { AtlasLorebookImportDialog } from './atlas-lorebook-import-dialog';

const RESULT: LorebookImportResult = {
  created: 2,
  archived: 1,
  alwaysOn: 1,
  folder: 'Vehicles/harbour',
  losses: { secondaryKeys: 0, regexKeys: 0, droppedKeys: 0, renamed: 0 },
  skipped: [],
} as unknown as LorebookImportResult;

const BOOK = {
  entries: {
    0: { uid: 0, key: ['yacht'], keysecondary: ['sea'], comment: 'The Yacht', content: 'It leaks.', constant: true, selective: true },
    1: { uid: 1, key: ['/pier.*/'], comment: 'The Pier', content: 'Long.', disable: true },
    2: { uid: 2, key: ['lander'], comment: 'Convertible', content: 'Fast.' },
    3: { uid: 3, key: ['fog'], comment: 'Fog', content: '' },
  },
};

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AtlasLorebookImportDialog],
  template: `
    <qt-atlas-lorebook-import-dialog
      [container]="container"
      containerLabel="Quilltap General"
      [source]="source()"
      [existingNames]="['Convertible']"
      baseFolder="Vehicles"
      [mutations]="mutations"
      (closed)="closed()"
    />
  `,
})
class Host {
  readonly container: AtlasContainer = { scope: 'general', id: null };
  readonly source = signal<AtlasLorebookImportSource>({ kind: 'file' });
  readonly mutations = {
    importLorebook: vi.fn(async (..._args: unknown[]) => RESULT),
    importCardLorebook: vi.fn(async (..._args: unknown[]) => RESULT),
  };
  readonly closed = vi.fn();
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
let host: Host;

async function show(source?: AtlasLorebookImportSource) {
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  host = fixture.componentInstance;
  if (source) host.source.set(source);
  await settle(fixture);
}
const page = () => document.querySelector('.qt-dialog-body')!.textContent!.replace(/\s+/g, ' ');
const submit = () => document.querySelector<HTMLButtonElement>('.qt-dialog-footer .qt-button-primary')!;
const folder = () => document.querySelector<HTMLInputElement>('[aria-label="Folder"]');
async function choose(name: string, content: string) {
  const input = document.querySelector<HTMLInputElement>('[aria-label="Lorebook file"]')!;
  Object.defineProperty(input, 'files', { value: [new File([content], name, { type: 'application/json' })], configurable: true });
  input.dispatchEvent(new Event('change'));
  await new Promise((resolve) => setTimeout(resolve, 10));
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.clearAllMocks();
});

describe('AtlasLorebookImportDialog', () => {
  it('previews a file, files it, and says what came of it', async () => {
    await show();
    expect(page()).toContain('No file chosen');
    expect(folder()).toBeNull();
    expect(submit().disabled).toBe(true);

    await choose('harbour.json', JSON.stringify(BOOK));
    expect(page()).toContain('"harbour.json": 4 entries in the book; 2 entries to file, 1 of them archived because they were turned off.');
    expect(page()).toContain(
      '1 entry was always-on (“constant”) in SillyTavern, and stays always on here: told to every character who can reach it, on every turn, named or not.',
    );
    expect(page()).toContain('1 entry had secondary keys.');
    expect(page()).toContain('1 regular-expression key cannot be an alias and is left behind.');
    expect(page()).toContain('Left out (2):');
    expect(page()).toContain('Convertible — is already in this atlas');
    expect(page()).toContain('Fog — had no text');
    expect(folder()!.value).toBe('Vehicles/harbour');

    submit().click();
    await settle(fixture);
    expect(host.mutations.importLorebook).toHaveBeenCalledWith(host.container, { lorebook: BOOK, name: 'harbour', folder: 'Vehicles/harbour' });
    expect(toasts.success).toHaveBeenCalledWith('2 entries charted in the atlas');
    expect(page()).toContain(
      '2 entries filed in the folder "Vehicles/harbour", 1 of them folded away (archived) because they were turned off in SillyTavern.',
    );
    expect(submit().textContent).toBe('Done');
    submit().click();
    expect(host.closed).toHaveBeenCalledOnce();
  });

  it('says why a file cannot be read', async () => {
    await show();
    await choose('notes.txt', 'not json');
    expect(page()).toContain('That file is not JSON. A SillyTavern lorebook is a .json file.');
    await choose('other.json', '{"a":1}');
    expect(page()).not.toContain('That file is not JSON');
    expect(document.querySelector('.qt-text-destructive')!.textContent).not.toBe('');
    expect(submit().disabled).toBe(true);
  });

  it('files a card’s own lorebook, and shows a refusal in place', async () => {
    await show({ kind: 'card', characterId: 'c1', summary: { name: 'Harbour Tales', entryCount: 3, toFile: 1 } as never });
    expect(document.querySelector('.qt-dialog-title')!.textContent).toBe("Bring in the card's lorebook");
    expect(page()).toContain(
      'The card this character arrived on carries a lorebook, "Harbour Tales", of 3 entries. 1 entry is not yet in this character\'s atlas. Each becomes an atlas entry: its title is the name, its keys are the aliases, and its text is what is known of it.',
    );
    expect(folder()!.value).toBe('Vehicles/Harbour Tales');
    host.mutations.importCardLorebook.mockRejectedValueOnce(new Error('The vault is shut'));
    submit().click();
    await settle(fixture);
    expect(page()).toContain('The vault is shut');
    submit().click();
    await settle(fixture);
    expect(host.mutations.importCardLorebook).toHaveBeenLastCalledWith('c1', { folder: 'Vehicles/Harbour Tales' });
    expect(host.mutations.importLorebook).not.toHaveBeenCalled();
  });
});
