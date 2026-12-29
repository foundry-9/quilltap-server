import type { DocumentStore } from '@/lib/library/document-stores';

import { clearBody, pressKey } from '../../testing/dom';
import { StoreCard } from './store-card';
import { button, mountScriptorium, store, text } from './spec-harness';

async function show(fields: Partial<DocumentStore> = {}, scanning = false) {
  const bed = await mountScriptorium(StoreCard, { inputs: { store: store(fields), scanning } });
  const badges = () => text(bed.element.querySelector('.flex-wrap'));
  return { ...bed, badges };
}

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

  it('marks a disabled character vault that is part embedded', async () => {
    const { element, badges } = await show({
      storeType: 'character',
      mountType: 'database',
      basePath: '',
      enabled: false,
      chunkCount: 3,
      embeddedChunkCount: 1,
    });
    expect(badges()).toBe('Character Database 33% embedded Disabled');
    expect(text(element)).toContain('Database-backed — no path');
    // The badge says it; the card's text is never dimmed (#981).
    expect(element.querySelector('.qt-entity-card')!.className).not.toContain('opacity');
    expect(button('Deconvert')).toBeTruthy();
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

  it('holds every button while a conversion runs, and all but two while a scan does', async () => {
    const converting = await show({ conversionStatus: 'converting' });
    const disabled = (root: HTMLElement) => [...root.querySelectorAll('button')].map((one) => one.disabled);
    expect(disabled(converting.element)).toEqual([true, true, true, true]);
    expect(text(converting.element)).toContain('Converting...');
    clearBody();
    const scanning = await show({}, true);
    expect(disabled(scanning.element)).toEqual([true, true, false, false]);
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
