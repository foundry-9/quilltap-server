import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';

import '../../../editor/spec-harness';
import { clearBody } from '../../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../../testing/query-harness';
import { button, hasButton, mountSettings } from '../../settings/spec-harness';
import { sent } from '../card-spec-harness';
import { AestheticEditorField, type AestheticAutosave } from './aesthetic-editor-field';
import { DefaultAestheticsCard } from './default-aesthetics-card';

const URL = '/api/v1/made-up/aesthetic';
const field = (inputs: Record<string, unknown> = {}, routes: Record<string, RouteAnswer> = {}) =>
  mountSettings(AestheticEditorField, {
    inputs: { label: 'House style', url: URL, ...inputs },
    routes: { [`GET ${URL}`]: { content: 'Etched copper.' }, [`PUT ${URL}`]: {}, ...routes },
  });
/** Change the words as the editor would report them. */
const edit = (instance: AestheticEditorField, markdown: string) => (instance as unknown as { edit: (text: string) => void }).edit(markdown);
const press = (instance: AestheticEditorField) => (instance as unknown as { save: () => Promise<void> }).save();
const writes = (requests: { method: string }[]) => requests.filter((one) => one.method === 'PUT');

const OTHER = '/api/v1/made-up/other-aesthetic';
/** A page that can turn to another file, or close. */
@Component({
  selector: 'qt-aesthetic-spec-page',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AestheticEditorField],
  template: `<output>{{ status() }}</output>
    @if (open()) {<qt-aesthetic-editor-field label="House style" [url]="url()" [autosave]="autosave()" />}`,
})
class SpecPage {
  readonly open = signal(true);
  readonly url = signal(URL);
  /** What the page's own runner says, as a save chip would. */
  readonly status = signal('');
  readonly autosave = signal<AestheticAutosave | undefined>(undefined);
  readonly field = viewChild(AestheticEditorField);
}
const resting: AestheticAutosave = { run: (write) => write(), idleMs: 60_000 };

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the aesthetic field', () => {
  it('loads what is kept, saves a change, and says so', async () => {
    const { element, instance, requests, until } = await field();
    await until(() => expect(element.querySelector('[contenteditable]')?.textContent).toBe('Etched copper.'));
    expect(button('Save').disabled).toBe(true);
    edit(instance, 'Watercolour.');
    await until(() => expect(button('Save').disabled).toBe(false));
    button('Save').click();
    await until(() => expect(element.textContent).toContain('Saved'));
    expect(sent(requests, 'PUT', URL)).toEqual([{ content: 'Watercolour.' }]);
  });

  it('shows the server’s sentence, and stays unsaved', async () => {
    const { element, instance, until } = await field({}, { [`PUT ${URL}`]: () => jsonResponse({ error: 'Out of ink.' }, 500) });
    await until(() => expect(element.querySelector('[contenteditable]')).not.toBeNull());
    edit(instance, 'Oils.');
    await until(() => expect(button('Save').disabled).toBe(false));
    button('Save').click();
    await until(() => expect(element.textContent).toContain('Out of ink.'));
    expect(button('Save').disabled).toBe(false);
  });

  it('loads nothing where it does not apply', async () => {
    const { element, requests } = await field({ disabledHint: 'No store to keep it in.' });
    expect(element.textContent).toContain('No store to keep it in.');
    expect(requests.some((one) => one.url === URL)).toBe(false);
  });

  it('saves by itself once the pen rests, through the runner it is given', async () => {
    const run = vi.fn(async (put: () => Promise<unknown>) => {
      await put();
      return true;
    });
    const { element, instance, requests, until } = await field({ autosave: { run, idleMs: 10 } });
    await until(() => expect(element.querySelector('[contenteditable]')).not.toBeNull());
    edit(instance, 'Charcoal.');
    await until(() => expect(sent(requests, 'PUT', URL)).toEqual([{ content: 'Charcoal.' }]));
    expect(run).toHaveBeenCalledTimes(1);
    expect([...element.querySelectorAll('button')].filter((one) => one.textContent!.trim() === 'Save')).toEqual([]);
  });

  it.each([
    ['with a Save button', undefined],
    ['with autosave', { ...resting, idleMs: 0 }],
  ])('offers Retry, and no way to write, over text it could not read (%s)', async (_name, autosave) => {
    let broken = true;
    const { element, instance, requests, until } = await mountSettings(SpecPage, {
      routes: {
        [`GET ${URL}`]: () => (broken ? jsonResponse({ error: 'Out of ink.' }, 500) : { content: 'Etched copper.' }),
        [`PUT ${URL}`]: {},
      },
    });
    instance.autosave.set(autosave);
    await until(() => expect(element.textContent).toContain('Failed to load (500)'));
    expect(element.querySelector('[contenteditable], textarea')).toBeNull();
    expect(hasButton('Save')).toBe(false);

    edit(instance.field()!, 'Watercolour.');
    await press(instance.field()!);
    await new Promise((done) => setTimeout(done, 20));
    expect(writes(requests)).toEqual([]);

    broken = false;
    button('Retry').click();
    await until(() => expect(element.querySelector('[contenteditable]')?.textContent).toBe('Etched copper.'));
    expect(element.textContent).not.toContain('Failed to load');
    edit(instance.field()!, 'Oils.');
    await press(instance.field()!);
    expect(sent(requests, 'PUT', URL)).toEqual([{ content: 'Oils.' }]);
  });

  it('sends nothing when it closes on a failed read', async () => {
    const { element, instance, requests, until } = await mountSettings(SpecPage, {
      routes: { [`GET ${URL}`]: () => jsonResponse({}, 500), [`PUT ${URL}`]: {} },
    });
    instance.autosave.set(resting);
    await until(() => expect(element.textContent).toContain('Failed to load (500)'));
    edit(instance.field()!, 'Watercolour.');
    instance.open.set(false);
    await until(() => expect(element.querySelector('qt-aesthetic-editor-field')).toBeNull());
    expect(writes(requests)).toEqual([]);
  });

  it('opens an empty file for writing: that is not a failure', async () => {
    const { element, until } = await field({}, { [`GET ${URL}`]: { content: '' } });
    await until(() => expect(element.querySelector('[contenteditable]')).not.toBeNull());
    expect(hasButton('Retry')).toBe(false);
  });

  it('sends a waiting edit to the file it was made in when the page turns to another', async () => {
    let answer: (response: Response) => void = () => undefined;
    const { element, instance, requests, until } = await mountSettings(SpecPage, {
      routes: {
        [`GET ${URL}`]: { content: 'Etched copper.' },
        [`PUT ${URL}`]: {},
        [`GET ${OTHER}`]: () => new Promise<Response>((resolve) => (answer = resolve)),
        [`PUT ${OTHER}`]: {},
      },
    });
    instance.autosave.set(resting);
    await until(() => expect(element.querySelector('[contenteditable]')).not.toBeNull());
    edit(instance.field()!, 'Charcoal.');
    instance.url.set(OTHER);
    await until(() => expect(sent(requests, 'PUT', URL)).toEqual([{ content: 'Charcoal.' }]));
    // The first file's words are not left editable while the second is read.
    await until(() => expect(element.querySelector('[contenteditable]')).toBeNull());
    await press(instance.field()!);
    answer(jsonResponse({ content: 'Gouache.' }));
    await until(() => expect(element.querySelector('[contenteditable]')?.textContent).toBe('Gouache.'));
    instance.open.set(false);
    await until(() => expect(element.querySelector('qt-aesthetic-editor-field')).toBeNull());
    expect(sent(requests, 'PUT', OTHER)).toEqual([]);
  });

  describe('an edit still waiting when the field goes (#1060)', () => {
    const refuse = () => jsonResponse({ error: 'Out of ink.' }, 500);
    const open = async (put: RouteAnswer = {}, autosaved = true) => {
      const page = await mountSettings(SpecPage, {
        routes: {
          [`GET ${URL}`]: { content: 'Etched copper.' },
          [`PUT ${URL}`]: put,
          [`GET ${OTHER}`]: { content: 'Gouache.' },
        },
      });
      const { instance, element, until } = page;
      const reported: string[] = [];
      // As the character page's runner does: count the write, report a failure, swallow it.
      const run = vi.fn(async (write: () => Promise<unknown>) => {
        instance.status.set('Saving…');
        try {
          return await write();
        } catch (error) {
          reported.push((error as Error).message);
          return undefined;
        } finally {
          instance.status.set('Settled');
        }
      });
      if (autosaved) instance.autosave.set({ run: run as AestheticAutosave['run'], idleMs: 60_000 });
      await until(() => expect(element.querySelector('[contenteditable]')?.textContent).toBe('Etched copper.'));
      const fetched = vi.spyOn(globalThis, 'fetch');
      const keptAlive = () => fetched.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => init?.keepalive ?? false);
      return { ...page, run, reported, keptAlive };
    };
    const hide = () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    };
    const closePage = () => window.dispatchEvent(new Event('pagehide'));
    const leave = (element: Element) => element.querySelector('qt-markdown-field')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));

    afterEach(() => vi.restoreAllMocks());

    it.each([
      ['closes', (page: SpecPage) => page.open.set(false)],
      ['turns to another file', (page: SpecPage) => page.url.set(OTHER)],
    ])('reports a refusal through the runner when the field %s', async (_name, go) => {
      const { element, instance, requests, until, run, reported } = await open(refuse);
      edit(instance.field()!, 'Charcoal.');
      go(instance);
      await until(() => expect(reported).toEqual(['Out of ink.']));
      expect(run).toHaveBeenCalledTimes(1);
      expect(sent(requests, 'PUT', URL)).toEqual([{ content: 'Charcoal.' }]);
      await until(() => expect(element.querySelector('output')?.textContent).toBe('Settled'));
      expect(element.textContent).not.toContain('Out of ink.');
    });

    it('closes quietly when the runner throws', async () => {
      const { instance, requests, until } = await open(refuse);
      instance.autosave.set(resting);
      await until(() => expect(instance.field()!.autosave()).toBe(resting));
      edit(instance.field()!, 'Charcoal.');
      instance.open.set(false);
      await until(() => expect(writes(requests)).toHaveLength(1));
      await new Promise((done) => setTimeout(done, 0));
    });

    it('does not send twice what focus leaving has already sent', async () => {
      let answer: (response: Response) => void = () => undefined;
      const { element, instance, requests, until, run, reported } = await open(() => new Promise<Response>((resolve) => (answer = resolve)));
      edit(instance.field()!, 'Charcoal.');
      leave(element);
      expect(writes(requests)).toHaveLength(1);
      instance.open.set(false);
      await until(() => expect(element.querySelector('qt-aesthetic-editor-field')).toBeNull());
      answer(refuse());
      await until(() => expect(reported).toEqual(['Out of ink.']));
      expect(run).toHaveBeenCalledTimes(1);
      expect(writes(requests)).toHaveLength(1);
    });

    it('sends it with keepalive as the browser page closes', async () => {
      const { instance, requests, run, keptAlive } = await open();
      edit(instance.field()!, 'Charcoal.');
      closePage();
      expect(sent(requests, 'PUT', URL)).toEqual([{ content: 'Charcoal.' }]);
      expect(keptAlive()).toEqual([true]);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it('sends it when the page is hidden, and not again as it closes', async () => {
      const { instance, until, keptAlive } = await open();
      edit(instance.field()!, 'Charcoal.');
      hide();
      closePage();
      expect(keptAlive()).toEqual([true]);
      await until(() => expect(instance.status()).toBe('Settled'));
      await new Promise((done) => setTimeout(done, 0));
      closePage();
      expect(keptAlive()).toEqual([true]);
    });

    it('sends again, with keepalive, what an ordinary save has on its way', async () => {
      const { element, instance, keptAlive } = await open(() => new Promise(() => undefined));
      edit(instance.field()!, 'Charcoal.');
      leave(element);
      closePage();
      expect(keptAlive()).toEqual([false, true]);
    });

    it('sends an edit too large for keepalive as an ordinary request', async () => {
      const { instance, keptAlive } = await open();
      edit(instance.field()!, 'x'.repeat(70_000));
      closePage();
      expect(keptAlive()).toEqual([false]);
    });

    it('sends nothing without an edit, nor after the field has gone', async () => {
      const { element, instance, requests, until } = await open();
      closePage();
      edit(instance.field()!, 'Charcoal.');
      instance.open.set(false);
      await until(() => expect(element.querySelector('qt-aesthetic-editor-field')).toBeNull());
      hide();
      closePage();
      expect(writes(requests)).toHaveLength(1);
    });

    it('leaves an unsaved edit alone where there is a Save button', async () => {
      const { element, instance, requests, until } = await open({}, false);
      edit(instance.field()!, 'Charcoal.');
      hide();
      closePage();
      instance.open.set(false);
      await until(() => expect(element.querySelector('qt-aesthetic-editor-field')).toBeNull());
      expect(writes(requests)).toEqual([]);
    });
  });

  it('stands twice on the Default Aesthetics card, for the scene and the figures', async () => {
    const { element, requests, until } = await mountSettings(DefaultAestheticsCard, {
      routes: {
        'GET /api/v1/system/image-aesthetics?kind=lantern': { content: '' },
        'GET /api/v1/system/image-aesthetics?kind=aurora': { content: '' },
      },
    });
    await until(() => expect(element.querySelectorAll('[contenteditable]')).toHaveLength(2));
    expect(requests.filter((one) => one.url.includes('image-aesthetics')).map((one) => one.url.split('kind=')[1])).toEqual(['lantern', 'aurora']);
  });
});
