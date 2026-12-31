/** One definition, opened, changed and saved. The counterpart of `workbench-editing-fixes` (#315, #319). */

import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody } from '../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { allNamed, dialog, named, openAt, press, tool, type, words } from './testing';
import { WorkbenchEditor, type DefinitionPlace, type NewDefinition } from './workbench-editor';

let at: { source?: DefinitionPlace; create?: NewDefinition } = {};
const left = vi.fn();
const other = vi.fn();

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WorkbenchEditor],
  template: `<qt-workbench-editor [source]="at.source" [create]="at.create" (left)="left()" (otherAsked)="other($event)" />`,
})
class Host {
  protected readonly at = at;
  protected readonly left = left;
  protected readonly other = other;
}

const SOURCE = { mountPointId: 'store-1', path: 'Tools/vigour.tool.json' };
const FILE = '/api/v1/mount-points/store-1/files/Tools/vigour.tool.json';
const RENAMED = '/api/v1/mount-points/store-1/files/Tools/vitality.tool.json';
const TEXT = `${JSON.stringify(tool(), null, 2)}\n`;
const MOVED = 'The file has moved under your hand';

/** Opens the editor over a file whose text and time the spec may change. */
async function open(what: typeof at = { source: SOURCE }, routes: Record<string, RouteAnswer> = {}, file: { content: string; mtime: number } = { content: TEXT, mtime: 1 }) {
  at = what;
  const bench = openAt(Host, {
    [`GET ${FILE}`]: () => ({ ...file }),
    [`PUT ${FILE}`]: () => ({ mtime: 2 }),
    ...routes,
  });
  await bench.until(() => expect(allNamed('Save')).toHaveLength(1));
  const sent = (method: string) => bench.requests.filter((request) => request.method === method).map(({ url, body }) => ({ url, body: body as Record<string, unknown> }));
  return { ...bench, file, sent, redraw: () => bench.until(() => {}) };
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  left.mockReset();
  other.mockReset();
});

describe('opening', () => {
  it('waits for the file before anything can be typed, and names the tab for it', async () => {
    let answer = (_: unknown) => {};
    at = { source: SOURCE };
    const { until, titles } = openAt(Host, { [`GET ${FILE}`]: () => new Promise((resolve) => (answer = resolve)) });
    await vi.waitFor(() => expect(words()).toContain('Fetching the card from its store…'));
    expect(document.querySelector('input')).toBeNull();
    answer({ content: TEXT, mtime: 1 });
    await until(() => expect(named('Name').value).toBe('vigour'));
    expect(words(document.querySelector('h1')!)).toBe('Vigour');
    expect(titles.at(-1)).toBe('vigour');
  });

  it('says why it could not, with the way back', async () => {
    at = { source: SOURCE };
    const { until } = openAt(Host, { [`GET ${FILE}`]: () => jsonResponse({ error: 'File not found' }, 404) });
    await until(() => expect(words()).toContain('File not found'));
    press('Back to the library');
    expect(left).toHaveBeenCalled();
  });

  it('opens a file that will not read as text, and saves it broken only when told to', async () => {
    const { sent, until, redraw } = await open(undefined, {}, { content: '{"name": "vigour"}', mtime: 1 });
    expect(words()).toContain('Repair mode. This card would not read');
    expect(named<HTMLButtonElement>('Form').disabled).toBe(true);
    type(named('Definition JSON'), '{"name": "vig"}');
    await redraw();
    press('Save');
    await until(() => expect(words(dialog())).toContain('Save it broken?'));
    press('Cancel', dialog());
    await redraw();
    expect(sent('PUT')).toEqual([]);
    press('Save');
    await until(() => press('Save anyway', dialog()));
    await until(() => expect(sent('PUT')).toHaveLength(1));
    expect(sent('PUT')[0].body.content).toBe('{"name": "vig"}');
    // Filed, and as broken as it was.
    await redraw();
    expect(words()).toContain('Repair mode.');
  });

  it('takes the repair notice down once the file is saved mended', async () => {
    const { sent, until } = await open(undefined, {}, { content: '{"name": "vigour"}', mtime: 1 });
    type(named('Definition JSON'), TEXT);
    await until(() => expect(named<HTMLButtonElement>('Form').disabled).toBe(false));
    expect(words()).toContain('Repair mode.');
    press('Save');
    await until(() => expect(sent('PUT')).toHaveLength(1));
    await until(() => expect(words()).not.toContain('Repair mode.'));
    expect(named('Definition JSON').value).toBe(TEXT);
  });
});

describe('saving in place', () => {
  it('writes the form’s file with the time it was read at', async () => {
    const { sent, until, toasts } = await open();
    type(named('Description'), 'Tested again.');
    await until(() => expect(document.querySelector('[title="Unsaved changes"]')).toBeTruthy());
    press('Save');
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Pascal has filed the contrivance.'));
    const [{ body }] = sent('PUT');
    expect(JSON.parse(body.content as string)).toMatchObject({ name: 'vigour', description: 'Tested again.' });
    expect(body).toMatchObject({ expected_mtime: 1, force: true });
    await until(() => expect(document.querySelector('[title="Unsaved changes"]')).toBeNull());
    type(named('Description'), 'And again.');
    await until(() => press('Save'));
    await until(() => expect(sent('PUT')).toHaveLength(2));
    expect(sent('PUT')[1].body.expected_mtime).toBe(2);
  });

  it('leaves the field being typed in open, and what is typed meanwhile is still to be saved', async () => {
    let answer = (_: unknown) => {};
    const { until } = await open(undefined, { [`PUT ${FILE}`]: () => new Promise((resolve) => (answer = resolve)) });
    const field = named<HTMLTextAreaElement>('Description');
    type(field, 'First.');
    await until(() => press('Save'));
    await vi.waitFor(() => expect(words()).toContain('Saving…'));
    expect(field.disabled).toBe(false);
    type(field, 'First. Second.');
    answer({ mtime: 2 });
    await until(() => expect(allNamed('Save')).toHaveLength(1));
    expect(field.value).toBe('First. Second.');
    expect(document.querySelector('[title="Unsaved changes"]')).toBeTruthy();
  });

  it('asks whose to keep when the file has changed', async () => {
    const { sent, toasts, until } = await open(undefined, {
      [`PUT ${FILE}`]: (request) =>
        (request.body as { expected_mtime?: number }).expected_mtime === 1 ? jsonResponse({ error: 'Changed since', code: 'CONFLICT' }, 409) : { mtime: 9 },
    });
    type(named('Description'), 'Mine.');
    await until(() => press('Save'));
    await until(() => expect(words(dialog())).toContain(MOVED));
    press('Overwrite with mine', dialog());
    await until(() => expect(toasts.success).toHaveBeenCalled());
    expect(sent('PUT')[1].body).toEqual({ content: expect.stringContaining('Mine.'), force: true });
    await until(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
  });

  it('takes theirs when told to', async () => {
    const { file, until } = await open(undefined, { [`PUT ${FILE}`]: () => jsonResponse({ error: 'Changed since', code: 'CONFLICT' }, 409) });
    type(named('Description'), 'Mine.');
    await until(() => press('Save'));
    await until(() => expect(words(dialog())).toContain(MOVED));
    file.content = TEXT.replace('Test the vigour.', 'Theirs.');
    press('Reload theirs', dialog());
    await until(() => expect(named('Description').value).toBe('Theirs.'));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.querySelector('[title="Unsaved changes"]')).toBeNull();
  });

  it('is not taken for a changed file when its store is frozen: the refusal says so itself', async () => {
    const frozen = 'Cannot write to the document store "The Annex": the store is frozen. Unfreeze it and try again.';
    const { toasts, until } = await open(undefined, { [`PUT ${FILE}`]: () => jsonResponse({ error: frozen, code: 'CONFLICT', storeShut: true }, 409) });
    type(named('Description'), 'Mine.');
    await until(() => press('Save'));
    await until(() => expect(toasts.error).toHaveBeenCalledWith(frozen));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.querySelector('[title="Unsaved changes"]')).toBeTruthy();
  });

  it('is not taken for a changed file when the server refuses for another reason', async () => {
    const { toasts, until } = await open(undefined, { [`PUT ${FILE}`]: () => jsonResponse({ error: 'This store is being converted.' }, 409) });
    type(named('Description'), 'Mine.');
    await until(() => press('Save'));
    await until(() => expect(toasts.error).toHaveBeenCalledWith('This store is being converted.'));
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  });
});

describe('a new name', () => {
  /** A store that renames: the file is under one path or the other, and its time changes as it goes. */
  const rename = async (routes: Record<string, RouteAnswer> = {}, file = { content: TEXT, mtime: 1 }) => {
    const store = { renamed: false };
    const missing = () => jsonResponse({ error: 'File not found' }, 404);
    const move = () => {
      Object.assign(store, { renamed: true });
      file.mtime += 2;
      return { relativePath: 'Tools/vitality.tool.json', renamed: true };
    };
    const bench = await open(
      undefined,
      {
        [`GET ${FILE}`]: () => (store.renamed ? missing() : { ...file }),
        [`GET ${RENAMED}`]: () => (store.renamed ? { ...file } : missing()),
        [`PATCH ${FILE}`]: move,
        [`PUT ${RENAMED}`]: { mtime: 5 },
        ...routes,
      },
      file,
    );
    type(named('Name'), 'vitality');
    await bench.until(() => press('Save'));
    await bench.until(() => expect(words(dialog())).toContain('The name is now "vitality". Also rename the file to Tools/vitality.tool.json?'));
    const writes = () => bench.requests.filter((request) => request.method !== 'GET').map((request) => `${request.method} ${request.url}`);
    return { ...bench, move, writes };
  };
  const unsaved = () => document.querySelector('[title="Unsaved changes"]');

  it('is given to the file too: renamed and then written over, so that a chat it is attached to keeps it', async () => {
    const { requests, sent, titles, toasts, until, redraw, writes } = await rename();
    press('OK', dialog());
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Filed under its new name.'));
    expect(writes()).toEqual([`PATCH ${FILE}`, `PUT ${RENAMED}`]);
    expect(sent('PATCH')[0].body).toEqual({ rename: 'Tools/vitality.tool.json' });
    // The time is the one the file has after its rename.
    expect(sent('PUT')[0].body).toMatchObject({ expected_mtime: 3, force: true });
    expect(JSON.parse(sent('PUT')[0].body.content as string)).toMatchObject({ name: 'vitality' });
    await redraw();
    expect(named('Name').value).toBe('vitality');
    expect(words()).toContain('Tools/vitality.tool.json');
    expect(unsaved()).toBeNull();
    expect(titles.at(-1)).toBe('vitality');
    // The file it was opened from is not asked for again: it is gone.
    expect(requests.filter((request) => request.method === 'GET' && request.url === FILE)).toHaveLength(2);
  });

  it('may leave the file its old one', async () => {
    const { sent, until } = await rename();
    press('Cancel', dialog());
    await until(() => expect(sent('PUT').map((one) => one.url)).toEqual([FILE]));
  });

  it('asks before a file that has changed is renamed (#319)', async () => {
    const file = { content: TEXT, mtime: 1 };
    const { sent, until } = await rename({}, file);
    file.mtime = 2;
    press('OK', dialog());
    await until(() => expect(words(dialog())).toContain(MOVED));
    expect([...sent('PATCH'), ...sent('PUT'), ...sent('DELETE')]).toEqual([]);
  });

  it('leaves the editor at the renamed file, still unsaved, when the write after it fails', async () => {
    let refuse = true;
    const { sent, toasts, until, redraw, writes } = await rename({
      [`PUT ${RENAMED}`]: () => (refuse ? jsonResponse({ error: 'The disk is full.' }, 500) : { mtime: 5 }),
    });
    press('OK', dialog());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('The disk is full.'));
    await redraw();
    expect(toasts.success).not.toHaveBeenCalled();
    expect(words()).toContain('Tools/vitality.tool.json');
    expect(unsaved()).toBeTruthy();
    expect(named('Name').value).toBe('vitality');
    // The next save goes to the renamed file, with the time it has now, and asks nothing.
    refuse = false;
    press('Save');
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Pascal has filed the contrivance.'));
    expect(writes()).toEqual([`PATCH ${FILE}`, `PUT ${RENAMED}`, `PUT ${RENAMED}`]);
    expect(sent('PUT')[1].body).toMatchObject({ expected_mtime: 3, force: true });
  });

  it('asks whose to keep when the file was changed as it was renamed', async () => {
    const file = { content: TEXT, mtime: 1 };
    const { sent, until, toasts, move } = await rename({
      [`PATCH ${FILE}`]: () => {
        file.content = TEXT.replace('Test the vigour.', 'Theirs.');
        return move();
      },
    }, file);
    press('OK', dialog());
    await until(() => expect(words(dialog())).toContain(MOVED));
    expect(words(dialog())).toContain('Tools/vitality.tool.json was changed by someone else');
    expect(sent('PUT')).toEqual([]);
    expect(toasts.success).not.toHaveBeenCalled();
    press('Reload theirs', dialog());
    await until(() => expect(named('Description').value).toBe('Theirs.'));
  });

  it('asks whose to keep when the file changes between the rename and the write', async () => {
    const { until } = await rename({ [`PUT ${RENAMED}`]: () => jsonResponse({ error: 'Changed since', code: 'CONFLICT' }, 409) });
    press('OK', dialog());
    await until(() => expect(words(dialog())).toContain('Tools/vitality.tool.json was changed by someone else'));
  });

  it('writes nothing when the file would not be renamed', async () => {
    const { sent, toasts, until, redraw } = await rename({ [`PATCH ${FILE}`]: () => jsonResponse({ error: 'It is held.' }, 409) });
    press('OK', dialog());
    await until(() => expect(toasts.error).toHaveBeenCalledWith('It is held.'));
    await redraw();
    expect([...sent('PUT'), ...sent('DELETE')]).toEqual([]);
    expect(words()).toContain('Tools/vigour.tool.json');
    expect(unsaved()).toBeTruthy();
  });

  it('goes on when the file was renamed and only the answer was lost', async () => {
    const { toasts, until, move, writes } = await rename({
      [`PATCH ${FILE}`]: () => {
        move();
        return jsonResponse({ error: 'Bad gateway' }, 502);
      },
    });
    press('OK', dialog());
    await until(() => expect(toasts.success).toHaveBeenCalledWith('Filed under its new name.'));
    expect(writes()).toEqual([`PATCH ${FILE}`, `PUT ${RENAMED}`]);
  });

  it('writes the definition as it stood when Save was pressed', async () => {
    let answer = (_: unknown) => {};
    let asked = 0;
    const { sent, until } = await rename({
      [`GET ${RENAMED}`]: () => (asked++ === 0 ? new Promise((resolve) => (answer = resolve)) : { content: TEXT, mtime: 3 }),
    });
    press('OK', dialog());
    await vi.waitFor(() => expect(asked).toBe(1));
    type(named('Name'), 'vim');
    answer(jsonResponse({ error: 'File not found' }, 404));
    await until(() => expect(sent('PUT')).toHaveLength(1));
    expect(JSON.parse(sent('PUT')[0].body.content as string)).toMatchObject({ name: 'vitality' });
    await until(() => expect(allNamed('Save')).toHaveLength(1));
    expect(named('Name').value).toBe('vim');
    expect(unsaved()).toBeTruthy();
  });
});

describe('the text', () => {
  it('is judged as it stands when Save is pressed, not as it was (#315)', async () => {
    const { sent, redraw } = await open();
    press('JSON');
    await redraw();
    expect(allNamed('Definition JSON')).toHaveLength(1);
    expect(words()).not.toContain('Not valid JSON');
    type(named('Definition JSON'), TEXT.replace(/}\n$/, '\n'));
    press('Save');
    await redraw();
    expect(sent('PUT')).toEqual([]);
  });

  it('is written as it was typed, names what this build does not know, and goes back to the form', async () => {
    const { sent, until, redraw } = await open();
    press('JSON');
    await redraw();
    const text = JSON.stringify({ ...tool({ description: 'By hand.' }), sparkle: 1 });
    type(named('Definition JSON'), text);
    await until(() => expect(words()).toContain('Carries keys this build doesn’t know: `sparkle` — they’ll be kept as-is.'));
    press('Save');
    await until(() => expect(sent('PUT')).toHaveLength(1));
    expect(sent('PUT')[0].body.content).toBe(text);
    await until(() => press('Form'));
    await redraw();
    expect(named('Description').value).toBe('By hand.');
    expect(words()).toContain('`sparkle`');
  });

  it('keeps the bench as it was left behind it', async () => {
    const { redraw } = await open();
    type(named('Mock merged state (JSON object)'), '{"luck": 4}');
    await redraw();
    press('JSON');
    await redraw();
    expect(document.querySelector('qt-proving-bench')!.parentElement!.classList).toContain('hidden');
    press('Form');
    await redraw();
    press('Hide the proving bench');
    await redraw();
    press('Show the proving bench');
    await redraw();
    expect(document.querySelector('qt-proving-bench')!.parentElement!.classList).not.toContain('hidden');
    expect(named('Mock merged state (JSON object)').value).toBe('{"luck": 4}');
  });
});

describe('a new definition', () => {
  const BLANK = { create: { mountPointId: 'annex' } };
  const ANNEX = '/api/v1/mount-points/annex/files/Tools/coin_toss.tool.json';
  const fillIn = async (bench: Awaited<ReturnType<typeof open>>) => {
    type(named('Title'), 'Coin Toss');
    type(named('Description'), 'Toss a coin.');
    press('Delete outcome 1');
    await bench.until(() => expect(named<HTMLButtonElement>('Save').disabled).toBe(false));
  };

  it('asks where to keep it, beginning with the store a link named', async () => {
    const bench = await open(BLANK, { [`PUT ${ANNEX}`]: { mtime: 3 } });
    expect(words()).toContain('unsaved — Pascal has nowhere to keep it yet');
    expect(named<HTMLButtonElement>('Save').disabled).toBe(true);
    await fillIn(bench);
    press('Save');
    await bench.until(() => expect(named<HTMLButtonElement>('Keep it here', dialog()).disabled).toBe(false));
    press('Keep it here', dialog());
    await bench.until(() => expect(bench.toasts.success).toHaveBeenCalled());
    expect(bench.sent('PUT')).toEqual([{ url: ANNEX, body: { content: expect.stringContaining('"coin_toss"') } }]);
    await bench.redraw();
    expect(words()).toContain('Tools/coin_toss.tool.json');
  });

  it('never writes over one that is there, even one that came while it looked', async () => {
    let there = true;
    const bench = await open(BLANK, {
      [`GET ${ANNEX}`]: () => (there ? { content: TEXT, mtime: 1 } : jsonResponse({ error: 'File not found' }, 404)),
      [`PUT ${ANNEX}`]: () => jsonResponse({ error: 'A file is already there.', code: 'DEST_EXISTS' }, 409),
    });
    await fillIn(bench);
    press('Save');
    await bench.until(() => press('Keep it here', dialog()));
    await bench.until(() => expect(bench.toasts.error).toHaveBeenCalledWith('The Annex already holds Tools/coin_toss.tool.json — rename this contrivance first.'));
    there = false;
    await bench.until(() => press('Keep it here', dialog()));
    await bench.until(() => expect(bench.toasts.error).toHaveBeenCalledWith('A file is already there.'));
    expect(document.querySelector('[title="Unsaved changes"]')).toBeTruthy();
  });

  it('begun from another keeps its text and none of its place', async () => {
    const { titles } = await open({ create: { template: TEXT } });
    expect(named('Name').value).toBe('vigour');
    expect(words()).toContain('unsaved — Pascal has nowhere to keep it yet');
    expect(titles.at(-1)).toBe('Custom Tools · Pascal\'s Workbench');
  });

  it('offers the one already there, and asks before it leaves this one for it', async () => {
    const bench = await open({ create: { mountPointId: 'general', template: TEXT } });
    type(named('Description'), 'Mine.');
    await bench.until(() => press('Save'));
    await bench.until(() => expect(words(dialog())).toContain('“vigour” is already on the table in Quilltap General'));
    press('Open the existing one instead', dialog());
    await bench.until(() => expect(words(dialog())).toContain('Unsaved changes will be lost.'));
    expect(other).not.toHaveBeenCalled();
    press('Discard changes', dialog());
    await bench.until(() => expect(other).toHaveBeenCalledWith({ mountPointId: 'general', path: 'Tools/vigour.tool.json' }));
  });
});

describe('the outcome state', () => {
  it('colors the one chosen and outlines the rest, dimming none (#1042)', async () => {
    const { redraw } = await open();
    const states = () => [...document.querySelector('[role="radiogroup"][aria-label="Outcome state"]')!.querySelectorAll<HTMLElement>('[role="radio"]')];
    const looks = () => Object.fromEntries(states().map((one) => [one.getAttribute('aria-checked') === 'true' ? 'chosen' : words(one), one.className]));
    const outlined = 'qt-badge qt-badge-outline';
    states()[0].click();
    await redraw();
    expect(looks()).toEqual({ chosen: 'qt-badge qt-badge-success', partial: outlined, failure: outlined, info: outlined });
    states()[2].click();
    await redraw();
    expect(looks()).toEqual({ chosen: 'qt-badge qt-badge-destructive', success: outlined, partial: outlined, info: outlined });
  });
});

describe('leaving', () => {
  it('goes at once when nothing is unsaved', async () => {
    const { closeTab } = await open();
    press('Library');
    await vi.waitFor(() => expect(left).toHaveBeenCalled());
    expect(await closeTab()).toBe(true);
  });

  it('asks before unsaved work goes, by the button or with the tab', async () => {
    const { closeTab, redraw, until } = await open();
    type(named('Description'), 'Mine.');
    await redraw();
    press('Library');
    await until(() => press('Keep editing', dialog()));
    await redraw();
    expect(left).not.toHaveBeenCalled();
    const closing = closeTab();
    await until(() => press('Keep editing', dialog()));
    expect(await closing).toBe(false);
    press('Library');
    await until(() => press('Discard changes', dialog()));
    await until(() => expect(left).toHaveBeenCalled());
  });
});
