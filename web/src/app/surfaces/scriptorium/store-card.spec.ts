import type { DocumentStore } from '@/lib/library/document-stores';

import { clearBody, pressKey } from '../../testing/dom';
import { StoreCard } from './store-card';
import { button, mountScriptorium, store, text } from './spec-harness';

async function show(fields: Partial<DocumentStore> = {}, scanning = false) {
  const bed = await mountScriptorium(StoreCard, { inputs: { store: store(fields), scanning } });
  const badges = () => text(bed.element.querySelector('.flex-wrap'));
  return { ...bed, badges };
}

const hint = (element: Element) => element.querySelector('.qt-badge-disabled')?.getAttribute('title');

describe('qt-store-card', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('says what the store is and what it holds', async () => {
    const { element, badges } = await show();
    expect(badges()).toBe('Documents Filesystem');
    expect(text(element)).toContain('/papers/field-notes');
    expect(text(element)).toContain('3 Files 2.0 KB Total Size Scanned Never');
    expect(button('Convert')).toBeTruthy();
  });

  it('marks a frozen character vault that is part embedded', async () => {
    const { element, badges } = await show({
      storeType: 'character',
      mountType: 'database',
      basePath: '',
      enabled: false,
      chunkCount: 3,
      embeddedChunkCount: 1,
    });
    expect(badges()).toBe('Character Database 33% embedded Frozen');
    expect(text(element)).toContain('Database-backed — no path');
    expect(element.querySelector('.qt-alert-warning')).toBeNull();
    // The badge says it; the card's text is never dimmed (#981).
    expect(element.querySelector('.qt-entity-card')!.className).not.toContain('opacity');
    expect(button('Deconvert')).toBeTruthy();
  });

  it('marks the vault of an archived character, and says what that means', async () => {
    const { element, badges } = await show({ storeType: 'character', mountType: 'database', basePath: '', ownerArchived: true });
    expect(badges()).toBe('Character Database Archived');
    expect(hint(element)).toContain('nothing new is let in until they are rehydrated');
  });

  it('offers Deconvert only where the server says the store may leave the database', async () => {
    for (const mayDeconvert of [false, undefined]) {
      const { element } = await show({ mountType: 'database', basePath: '', mayDeconvert });
      expect([...element.querySelectorAll('button')].map((one) => text(one) || one.getAttribute('aria-label'))).toEqual([
        'Scan', 'Edit document store', 'Delete document store',
      ]);
      clearBody();
    }
  });

  it('says more of a frozen store that is built in, and of one whose folder no scan has finished', async () => {
    const own = await show({ mountType: 'database', basePath: '', enabled: false, builtIn: true });
    expect(text(own.element.querySelector('.qt-alert-warning'))).toContain('it will not consent to be frozen again');
    clearBody();
    const unopened = await show({ enabled: false, lastScannedAt: null });
    expect(text(unopened.element.querySelector('.qt-alert-warning'))).toContain('has not been scanned here yet');
    expect(text(unopened.element)).not.toMatch(/import/);
    expect(hint(unopened.element)).toContain('not to be read just yet');
    clearBody();
    const both = await show({ enabled: false, lastScannedAt: null, builtIn: true });
    const said = text(both.element.querySelector('.qt-alert-warning'));
    expect(said).toContain('has not been scanned here yet');
    expect(said).toContain('will not consent to be frozen again');
    clearBody();
    const opened = await show({ enabled: false, lastScannedAt: '2026-01-01T00:00:00.000Z' });
    expect(opened.badges()).toContain('Frozen');
    expect(opened.element.querySelector('.qt-alert-warning')).toBeNull();
    expect(hint(opened.element)).toContain('Read and searched as ever');
  });

  it('says why a built-in store in a folder is of no use there, and offers the way back', async () => {
    const stranded = await show({ name: 'Quilltap General', strandedInFolder: true });
    expect(text(stranded.element.querySelector('.qt-alert-warning'))).toContain('Press Convert to bring it home');
    expect(button('Convert')).toBeTruthy();
    clearBody();
    for (const strandedInFolder of [false, undefined]) {
      expect((await show({ strandedInFolder })).element.querySelector('.qt-alert-warning')).toBeNull();
      clearBody();
    }
  });

  it('says when every chunk is embedded, and what went wrong', async () => {
    const { element, badges } = await show({
      mountType: 'obsidian',
      chunkCount: 2,
      embeddedChunkCount: 2,
      scanStatus: 'error',
      lastScanError: 'No such folder',
      conversionStatus: 'error',
    });
    expect(badges()).toBe('Documents Obsidian Error Conversion error Embedded');
    expect(element.querySelector('.qt-badge-destructive')!.getAttribute('title')).toBe('No such folder');
    expect(element.querySelector('[title="Conversion error"]')).toBeTruthy();
  });

  it('holds every button while a conversion runs, and all but Edit while a scan does, and says why Delete waits', async () => {
    const converting = await show({ conversionStatus: 'converting' });
    const disabled = (root: HTMLElement) => [...root.querySelectorAll('button')].map((one) => one.disabled);
    expect(disabled(converting.element)).toEqual([true, true, true, true]);
    expect(text(converting.element)).toContain('Converting...');
    expect(button('Delete document store').getAttribute('title')).toContain('being moved');
    clearBody();
    const scanning = await show({}, true);
    expect(disabled(scanning.element)).toEqual([true, true, false, true]);
    expect(button('Delete document store').getAttribute('title')).toContain('wait for the scan to finish');
    expect(button('Scanning...')).toBeTruthy();
  });

  it('opens from anywhere on it but its buttons, and from its name by keyboard', async () => {
    const { fixture, element } = await show();
    let opened = 0;
    let edits = 0;
    fixture.componentInstance.opened.subscribe(() => opened++);
    fixture.componentInstance.editAsked.subscribe(() => edits++);
    element.querySelector<HTMLElement>('.qt-entity-card')!.click();
    expect(opened).toBe(1);
    pressKey('Enter', element.querySelector('h2 [role="button"]')!);
    expect(opened).toBe(2);
    button('Edit document store').click();
    expect([opened, edits]).toEqual([2, 1]);
  });
});
