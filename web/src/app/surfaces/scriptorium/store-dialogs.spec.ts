import type { CreateDocumentStoreData, DocumentStore, UpdateDocumentStoreData } from '@/lib/library/document-stores';

import { clearBody, pressKey } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ConvertStoreDialog } from './convert-store-dialog';
import { CreateStoreDialog } from './create-store-dialog';
import { DeconvertStoreDialog } from './deconvert-store-dialog';
import { DirectoryPicker } from './directory-picker';
import { EditStoreDialog } from './edit-store-dialog';
import { button, buttons, dialog, field, mountScriptorium, store, text, type } from './spec-harness';

const path = () => document.querySelector<HTMLInputElement>('[aria-label="Directory path"]')!;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('qt-create-store-dialog', () => {
  async function show() {
    const bed = await mountScriptorium(CreateStoreDialog);
    const sent: CreateDocumentStoreData[] = [];
    bed.fixture.componentInstance.submitted.subscribe((data) => sent.push(data));
    return { ...bed, sent };
  }

  it('sends the patterns as lists', async () => {
    const { sent } = await show();
    type(field('Name'), 'Field Notes');
    type(path(), '/papers');
    type(field('Exclude Patterns (optional)'), ' .git , , drafts ');
    button('Add Store').click();
    expect(sent).toEqual([
      {
        name: 'Field Notes',
        basePath: '/papers',
        mountType: 'filesystem',
        storeType: 'documents',
        includePatterns: ['*.md', '*.txt', '*.pdf', '*.docx'],
        excludePatterns: ['.git', 'drafts'],
      },
    ]);
  });

  it('is not sent without a name', async () => {
    const { sent } = await show();
    type(path(), '/papers');
    button('Add Store').click();
    expect(sent).toEqual([]);
  });

  it('asks before Escape discards what was typed, and not when nothing was (#853)', async () => {
    const { fixture, until } = await show();
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    pressKey('Escape', field('Name'));
    expect(closed).toBe(1);
    type(field('Name'), 'Field Notes');
    await until(() => expect(field<HTMLInputElement>('Name').value).toBe('Field Notes'));
    pressKey('Escape', field('Name'));
    await until(() => expect(button('Discard changes')).toBeTruthy());
    expect(closed).toBe(1);
    button('Discard changes').click();
    await until(() => expect(closed).toBe(2));
  });
});

describe('qt-edit-store-dialog', () => {
  async function show(fields: Partial<DocumentStore> = {}) {
    const bed = await mountScriptorium(EditStoreDialog, {
      inputs: { store: store({ name: 'Notes', mountType: 'obsidian', enabled: false, ...fields }) },
    });
    const sent: UpdateDocumentStoreData[] = [];
    bed.fixture.componentInstance.submitted.subscribe((data) => sent.push(data));
    return { ...bed, sent };
  }

  it('sends only the name of a frozen Obsidian store when that is all that changed (#169)', async () => {
    const { sent } = await show();
    expect(field<HTMLInputElement>('Obsidian Vault').checked).toBe(true);
    expect(field<HTMLInputElement>('Frozen').checked).toBe(true);
    type(field('Name'), 'Travel Notes');
    button('Save Changes').click();
    expect(sent).toEqual([{ name: 'Travel Notes' }]);
  });

  it('freezes an open store: Frozen ticked is `enabled` off', async () => {
    const { sent } = await show({ enabled: true });
    expect(field<HTMLInputElement>('Frozen').checked).toBe(false);
    field<HTMLInputElement>('Frozen').click();
    button('Save Changes').click();
    expect(sent).toEqual([{ enabled: false }]);
  });

  it('says that a frozen store is read, and not so of one whose folder no scan has finished', async () => {
    await show({ enabled: false, lastScannedAt: '2026-01-01T00:00:00.000Z' });
    expect(text(dialog())).toContain('It may still be read and searched');
    clearBody();
    await show({ enabled: false, lastScannedAt: null });
    expect(text(dialog())).not.toContain('It may still be read and searched');
    expect(text(dialog())).toContain('nothing in it can be read');
  });

  it('will not freeze one of the built-in stores, and thaws one that is found frozen', async () => {
    await show({ mountType: 'database', basePath: '', enabled: true, builtIn: true });
    expect(field<HTMLInputElement>('Frozen').disabled).toBe(true);
    expect(text(dialog())).toContain('it cannot be frozen');
    clearBody();
    const { sent } = await show({ mountType: 'database', basePath: '', enabled: false, builtIn: true });
    expect(field<HTMLInputElement>('Frozen').disabled).toBe(false);
    field<HTMLInputElement>('Frozen').click();
    button('Save Changes').click();
    expect(sent).toEqual([{ enabled: true }]);
  });

  it('points to Deconvert only for a store that may leave the database', async () => {
    await show({ mountType: 'database', basePath: '' });
    expect(text(dialog())).toContain('use Deconvert');
    clearBody();
    await show({ mountType: 'database', basePath: '', mayDeconvert: false });
    expect(text(dialog())).not.toContain('Deconvert');
    expect(text(dialog())).toContain('There they must stay');
  });

  it('sends a cleared pattern field as an empty list', async () => {
    const { sent } = await show();
    type(field('Exclude Patterns'), '');
    field<HTMLInputElement>('Frozen').click();
    field<HTMLInputElement>('Filesystem').click();
    button('Save Changes').click();
    expect(sent).toEqual([{ mountType: 'filesystem', enabled: true, excludePatterns: [] }]);
  });

  it('offers a database’s store neither path nor patterns, and says what it used to be called', async () => {
    const { sent } = await show({ mountType: 'database', basePath: '', formerNames: ['Jottings', 'Scraps'] });
    expect(path()).toBeNull();
    expect(document.querySelector('[name="includePatterns"]')).toBeNull();
    expect(text(dialog())).toContain('Formerly “Jottings”, “Scraps”. Addresses written under an old name');
    expect(text(dialog())).toContain("within Quilltap's own ledgers, and so has no path and no patterns.");
    button('Save Changes').click();
    expect(sent).toEqual([{}]);
  });

  it('asks before Escape discards an edit (#853)', async () => {
    const { fixture, until } = await show();
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    expect(text(dialog())).toContain("To gather these documents into Quilltap's own ledgers, close this dialog and use Convert.");
    type(field('Name'), 'Travel Notes');
    pressKey('Escape', field('Name'));
    await until(() => expect(button('Keep editing')).toBeTruthy());
    expect(closed).toBe(0);
    button('Keep editing').click();
    await until(() => expect(buttons('Keep editing')).toHaveLength(0));
    expect(field<HTMLInputElement>('Name').value).toBe('Travel Notes');
  });
});

describe('qt-convert-store-dialog', () => {
  it('sets the path off from the words with a space on each side (#853)', async () => {
    await mountScriptorium(ConvertStoreDialog, { inputs: { store: store({ basePath: '/papers/field-notes' }) } });
    expect(dialog()!.textContent).toContain('will be read from /papers/field-notes and stored inside');
  });
});

describe('qt-deconvert-store-dialog', () => {
  async function show() {
    const bed = await mountScriptorium(DeconvertStoreDialog, { inputs: { store: store({ mountType: 'database', basePath: '' }) } });
    const sent: string[] = [];
    bed.fixture.componentInstance.confirmed.subscribe((target) => sent.push(target));
    return { ...bed, sent };
  }

  it.each(['/x', 'C:\\Users\\me\\Export', 'c:/Export', '\\\\nas\\share\\Export'])(
    'takes the absolute path %s, trimmed (#888)',
    async (target) => {
      const { sent, until } = await show();
      expect(button('Deconvert').disabled).toBe(true);
      type(path(), ` ${target} `);
      await until(() => expect(button('Deconvert').disabled).toBe(false));
      button('Deconvert').click();
      expect(sent).toEqual([target]);
    },
  );

  it.each(['Export', './Export', 'C:Export', 'C:', 'papers/Export', 'papers\\Export'])('does not take %s (#888)', async (target) => {
    const { sent, until } = await show();
    type(path(), '/x');
    await until(() => expect(button('Deconvert').disabled).toBe(false));
    type(path(), target);
    await until(() => expect(button('Deconvert').disabled).toBe(true));
    document.querySelector('form')!.requestSubmit();
    expect(sent).toEqual([]);
  });
});

describe('qt-directory-picker', () => {
  const HOME = { path: '/home/ottoline', parent: '/home', directories: [{ name: 'papers', path: '/home/ottoline/papers' }] };
  const PAPERS = { path: '/home/ottoline/papers', parent: '/home/ottoline', directories: [] };

  const show = (value = '', routes = {}) =>
    mountScriptorium(DirectoryPicker, {
      inputs: { value },
      routes: {
        'GET /api/v1/system/directories': HOME,
        'GET /api/v1/system/directories?path=%2Fhome%2Fottoline%2Fpapers': PAPERS,
        ...routes,
      },
    });

  it('walks from home into a folder and takes it', async () => {
    const { fixture, until, element } = await show();
    button('Browse').click();
    await until(() => expect(text(element)).toContain('Select: /home/ottoline'));
    button('papers').click();
    await until(() => expect(text(element)).toContain('No subdirectories'));
    expect(button('Go to parent directory')).toBeTruthy();
    button('Select').click();
    await until(() => expect(path().value).toBe('/home/ottoline/papers'));
    expect(fixture.componentInstance.value()).toBe('/home/ottoline/papers');
    expect(buttons('Select')).toHaveLength(0);
  });

  it('starts from the folder typed, says why it cannot be read, and Cancel changes nothing', async () => {
    const { fixture, until, element } = await show('/nowhere', {
      'GET /api/v1/system/directories?path=%2Fnowhere': () => jsonResponse({ error: 'There is no such folder.' }, 404),
    });
    button('Browse').click();
    await until(() => expect(text(element.querySelector('.qt-text-destructive'))).toBe('There is no such folder.'));
    expect(text(element)).toContain('Navigate to a folder');
    button('Cancel').click();
    await until(() => expect(buttons('Cancel')).toHaveLength(0));
    expect(fixture.componentInstance.value()).toBe('/nowhere');
  });
});
