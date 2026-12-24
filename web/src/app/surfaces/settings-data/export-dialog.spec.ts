import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ExportDialog } from './export-dialog';
import { answers, box, button, dialog, later, openDialog, words } from './spec-harness';

const TOOLS = '/api/v1/system/tools';
const LIST = `GET ${TOOLS}?action=export-entities&type=`;
const EXPORT = `POST ${TOOLS}?action=export`;
const CAST = { entities: [{ id: 'c-1', name: 'Osric Thimble', memoryCount: 4 }, { id: 'c-2', name: 'Lucasta Fen', memoryCount: 3 }], memoryCount: 7 };

let saved: string[];

beforeEach(() => {
  saved = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download);
  });
  URL.createObjectURL = vi.fn(() => 'blob:made');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function choose(bed: ReturnType<typeof openDialog<ExportDialog>>, kind: string) {
  box(kind).click();
  await bed.until(() => expect(button('Next').disabled).toBe(false));
  button('Next').click();
  await bed.until(() => expect(words()).toContain('Step 2 of'));
}

describe('ExportDialog', () => {
  it('counts the chosen characters’ memories, says what their vaults weigh, and sends what was chosen', async () => {
    const asked = answers({
      [`${LIST}characters`]: () => CAST,
      [`GET ${TOOLS}?action=export-preview&type=characters&scope=selected&selectedIds=c-1`]: () => ({
        vaults: { stores: 1, documents: 2, blobs: 1, estimatedBytes: 2048 },
      }),
      [EXPORT]: () => new Response('{}'),
    });
    const bed = openDialog(ExportDialog);
    expect(button('Next').disabled).toBe(true);
    expect(button('Back').disabled).toBe(true);
    await choose(bed, 'Characters');
    expect(words()).toContain('Step 2 of 5');
    box('Select Specific').click();
    await bed.until(() => expect(words()).toContain('0 of 2 selected'));
    expect(button('Next').disabled).toBe(true);
    box('Osric Thimble').click();
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    await bed.until(() => expect(words()).toContain('1 vault packed and labelled: 2 papers and 1 photograph. Expect a trunk of roughly 2.0 KB — the photographs, as ever, are the heavy luggage.'));
    expect(words()).toContain('4 memories will be included');
    box('Include associated memories').click();
    const make = button('Export');
    make.click();
    make.click();
    await bed.until(() => expect(dialog()).toBeNull());
    const exports = asked.filter((one) => one.method === 'POST');
    expect(exports.map((one) => JSON.parse(String(one.body)))).toEqual([
      { type: 'characters', scope: 'selected', selectedIds: ['c-1'], includeMemories: true },
    ]);
    expect(saved).toEqual([expect.stringMatching(/^quilltap-characters-\d{4}-\d\d-\d\d\.qtap$/)]);
  });

  it('says nothing of vaults it could not weigh, and of memories there are none', async () => {
    answers({
      [`${LIST}characters`]: () => ({ entities: [] }),
      [`GET ${TOOLS}?action=export-preview&type=characters&scope=all`]: () => jsonResponse({ error: 'no' }, 500),
    });
    const bed = openDialog(ExportDialog);
    await choose(bed, 'Characters');
    button('Next').click();
    await bed.until(() => expect(words()).toContain('Configure export options'));
    expect(words()).not.toContain('vault');
    expect(words()).not.toContain('memories will be included');
  });

  it('exports a kind without memories from the second step; a failure says why and goes back there', async () => {
    let answer: () => Response = () => new Response('<html>', { status: 502 });
    answers({ [`${LIST}tags`]: () => ({ entities: [{ id: 't', name: 'riverside' }] }), [EXPORT]: () => answer() });
    const bed = openDialog(ExportDialog);
    await choose(bed, 'Tags');
    expect(words()).toContain('Step 2 of 4');
    button('Export').click();
    await bed.until(() => expect(words()).toContain('Failed to create export'));
    expect(words()).toContain('Export Failed');
    expect(words()).toContain('Step 3 of 4');
    // Nothing to go on to (#854).
    expect(button('Next')).toBeUndefined();
    answer = () => jsonResponse({ error: 'The binder is out' }, 500);
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 2 of 4'));
    button('Export').click();
    await bed.until(() => expect(words()).toContain('The binder is out'));
    expect(saved).toEqual([]);
  });

  it('never lists one kind under another’s name, however the answers arrive', async () => {
    const slow = later<unknown>();
    answers({ [`${LIST}tags`]: () => slow.promise, [`${LIST}groups`]: () => ({ entities: [{ id: 'g', name: 'The Bellringers' }] }) });
    const bed = openDialog(ExportDialog);
    await choose(bed, 'Tags');
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 1 of 4'));
    await choose(bed, 'Groups');
    slow.resolve({ entities: [{ id: 't', name: 'riverside' }] });
    await slow.promise;
    box('Select Specific').click();
    await bed.until(() => expect(words()).toContain('The Bellringers'));
    expect(words()).not.toContain('riverside');
  });

  it('says why a list did not load, and forgets it once one does (#854)', async () => {
    answers({ [`${LIST}tags`]: () => jsonResponse({ error: 'The index is out' }, 500), [`${LIST}groups`]: () => ({ entities: [{ id: 'g', name: 'The Bellringers' }] }) });
    const bed = openDialog(ExportDialog);
    await choose(bed, 'Tags');
    await bed.until(() => expect(words()).toContain('The index is out'));
    box('Select Specific').click();
    await bed.until(() => expect(words()).toContain('0 of 0 selected'));
    expect(words()).not.toContain('No entities found');
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 1 of 4'));
    await choose(bed, 'Groups');
    expect(words()).not.toContain('The index is out');
  });

  it('starts afresh when it is opened again', async () => {
    answers({ [`${LIST}tags`]: () => ({ entities: [] }) });
    const bed = openDialog(ExportDialog);
    await choose(bed, 'Tags');
    button('Cancel').click();
    await bed.until(() => expect(dialog()).toBeNull());
    bed.reopen();
    await bed.until(() => expect(words()).toContain('Step 1 of'));
    expect(dialog().querySelector('input:checked')).toBeNull();
  });
});
