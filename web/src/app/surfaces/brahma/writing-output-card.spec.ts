import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import { settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { API, buttonNamed, configure, mountPiece, seen, server, tidy, type, words, type Answer, type Asked } from './testing';
import { WritingOutputCard } from './writing-output-card';

tidy();

const store = (id: string, name: string) => ({ id, name, enabled: true, storeType: 'documents', mountType: 'database' });
const FILED = { saved: true, storeName: 'Harbour Papers', path: 'lamp.md', address: '' };
const SAVE = `POST ${API}/c1?action=save-output`;

async function card(routes: Record<string, Answer> = {}, inputs: Record<string, unknown> = {}) {
  const served = server({
    'GET /api/v1/mount-points': { mountPoints: [store('s1', 'Harbour Papers'), store('s2', 'Night Papers')] },
    'GET /api/v1/mount-points/s1/files': { files: [], folders: ['drafts'] },
    'GET /api/v1/mount-points/s2/files': { files: [], folders: [] },
    ...routes,
  });
  configure();
  const toasts = TestBed.inject(ToastService);
  const { fixture, element } = await mountPiece(WritingOutputCard, { content: '# The Lamp\n\n*low*', filename: 'the-lamp.md', chatId: 'c1', messageId: 'm1', ...inputs });
  return { ...served, element, fixture, toasts };
}
const fileName = () => document.querySelector<HTMLInputElement>('[role="dialog"] input[type="text"]')!;

describe('a finished piece', () => {
  it('is copied as it is stored, and shown as its source', async () => {
    const writeText = vi.fn(async () => {});
    Object.assign(navigator, { clipboard: { writeText } });
    const { element, fixture } = await card();
    buttonNamed('Copy the Markdown').click();
    await seen(() => expect(writeText).toHaveBeenCalledWith('# The Lamp\n\n*low*'));
    await settle(fixture);
    expect(buttonNamed('Copied').title).toBe('Copied!');
    await seen(() => expect(words(element.querySelector('h1'))).toBe('The Lamp'));
    buttonNamed('Source').click();
    await settle(fixture);
    expect(buttonNamed('Source').getAttribute('aria-pressed')).toBe('true');
    expect(element.querySelector('pre')?.textContent).toBe('# The Lamp\n\n*low*');
  });

  it('has no controls while it is being written', async () => {
    const { element } = await card({}, { draft: true, messageId: null });
    expect(element.querySelector('[role="toolbar"]')).toBeNull();
    expect(words(element)).toContain('Draft — still being set in type…');
  });

  it('is filed, and says where', async () => {
    const { to, fixture, toasts } = await card({ [SAVE]: FILED });
    const success = vi.spyOn(toasts, 'success');
    buttonNamed('Save to a document store').click();
    await seen(() => expect(fileName().value).toBe('the-lamp.md'));
    type(fileName(), 'lamp');
    await seen(() => expect(buttonNamed('Save').disabled).toBe(false));
    buttonNamed('Save').click();
    await seen(() => expect(success).toHaveBeenCalledWith('Filed in Harbour Papers: lamp.md'));
    await settle(fixture);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(to(SAVE).map((asked) => asked.body)).toEqual([{ messageId: 'm1', mountPointId: 's1', folderPath: '', filename: 'lamp', onConflict: 'fail' }]);
  });

  it('offers to write over a file only in the place where it is', async () => {
    const { to, fixture } = await card({
      [SAVE]: ({ body }: Asked) => ((body as { onConflict: string }).onConflict === 'fail' ? jsonResponse({ error: 'A file already exists' }, 409) : FILED),
    });
    const offered = () => [...document.querySelectorAll('button')].some((button) => words(button) === 'Overwrite it');
    const saveHere = async () => {
      await seen(() => expect(buttonNamed('Save').disabled).toBe(false));
      buttonNamed('Save').click();
      await seen(() => expect(offered()).toBe(true));
    };
    buttonNamed('Save to a document store').click();
    await saveHere();
    expect(buttonNamed('Save').disabled).toBe(true);

    // Another folder: what was said of the last one is not said of this.
    // The folders come by their own request, which a slow run answers after the save's.
    const drafts = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((option) => words(option) === 'drafts');
    await seen(() => expect(drafts()).toBeDefined());
    drafts()!.click();
    await settle(fixture);
    expect(offered()).toBe(false);
    await saveHere();

    // Another store.
    const stores = document.querySelector('select')!;
    stores.value = 's2';
    stores.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
    expect(offered()).toBe(false);
    await saveHere();
    buttonNamed('Overwrite it').click();
    await seen(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(to(SAVE).at(-1)?.body).toMatchObject({ mountPointId: 's2', folderPath: '', onConflict: 'overwrite' });
    expect(to(SAVE).filter(({ body }) => (body as { onConflict: string }).onConflict === 'overwrite')).toHaveLength(1);
  });

  it('says that the file was changed while it was being written over, and still offers to write over it', async () => {
    const changed = 'Somebody changed the file at lamp.md while it was being overwritten.';
    let overwrites = 0;
    const { to } = await card({
      [SAVE]: ({ body }: Asked) => {
        if ((body as { onConflict: string }).onConflict === 'fail') return jsonResponse({ error: 'A file already exists at lamp.md' }, 409);
        return ++overwrites === 1 ? jsonResponse({ error: changed, code: 'CHANGED_ELSEWHERE' }, 409) : FILED;
      },
    });
    const alert = () => words(document.querySelector('[role="dialog"] [role="alert"]'));
    const save = async () => {
      await seen(() => expect(buttonNamed('Save').disabled).toBe(false));
      buttonNamed('Save').click();
      await seen(() => expect(alert()).toContain('A file of that name already sits there.'));
    };
    buttonNamed('Save to a document store').click();
    await save();
    buttonNamed('Overwrite it').click();
    await seen(() => expect(alert()).toContain(changed));
    expect(alert()).not.toContain('already sits there');

    // Another name: what was said of the last file is not said of this one.
    type(fileName(), 'other.md');
    await save();
    expect(alert()).not.toContain(changed);

    await seen(() => expect(buttonNamed('Overwrite it').disabled).toBe(false));
    buttonNamed('Overwrite it').click();
    await seen(() => expect(document.querySelector('[role="dialog"]')).toBeNull());
    expect(to(SAVE).map(({ body }) => (body as { onConflict: string }).onConflict)).toEqual(['fail', 'overwrite', 'fail', 'overwrite']);
  });

  it('keeps the dialog and the name when it cannot be filed', async () => {
    const { toasts } = await card({ [SAVE]: () => jsonResponse({ error: 'The store is being converted.' }, 423) });
    const failed = vi.spyOn(toasts, 'error');
    buttonNamed('Save to a document store').click();
    await seen(() => expect(buttonNamed('Save').disabled).toBe(false));
    type(fileName(), 'mine.md');
    buttonNamed('Save').click();
    await seen(() => expect(failed).toHaveBeenCalledWith('The store is being converted.'));
    expect(fileName().value).toBe('mine.md');
  });
});
