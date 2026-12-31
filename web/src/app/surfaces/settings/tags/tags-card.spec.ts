import { TestBed } from '@angular/core/testing';
import { QueryObserver } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';

import { clearBody } from '../../../testing/dom';
import type { RecordedRequest } from '../../../testing/query-harness';
import { ToastService } from '../../../ui/toast.service';
import { button, field, mountSettings, type } from '../spec-harness';
import { TagsCard } from './tags-card';

const STYLE = {
  emoji: null, svg: null, emojiOnly: false, foregroundColor: '#111111', backgroundColor: '#eeeeee', bold: false, italic: false, strikethrough: false,
};
const PLAIN = { id: 'tag-2', name: 'Barometers', visualStyle: null, totalUsage: 2 };

describe('qt-tags-card', () => {
  async function render({ put, tags, owedBy = [] }: { put?: (request: RecordedRequest) => unknown; tags?: object[]; owedBy?: object[] } = {}) {
    const list = tags ?? [{ id: 'tag-1', name: 'Villains', quickHide: false, visualStyle: STYLE, totalUsage: 0 }, PLAIN];
    const answer = (id: string) => put ?? ((request: RecordedRequest) => ({ tag: { ...(list.find((tag) => (tag as { id: string }).id === id) ?? {}), ...(request.body as object) } }));
    // Read at each request, so a spec may change an answer part-way.
    const routes: { 'GET /api/v1/tags': () => unknown } = { 'GET /api/v1/tags': () => ({ tags: list }) };
    const bed = await mountSettings(TagsCard, {
      routes: {
        'GET /api/v1/tags': () => routes['GET /api/v1/tags'](),
        'PUT /api/v1/tags/tag-1': answer('tag-1'),
        'PUT /api/v1/tags/tag-2': answer('tag-2'),
        'DELETE /api/v1/tags/tag-2': { success: true, owedBy },
      },
    });
    await bed.until(() => expect(bed.element.textContent).toContain('Tag Appearance'));
    const toasts = TestBed.inject(ToastService);
    const said = vi.spyOn(toasts, 'success');
    const complained = vi.spyOn(toasts, 'error');
    const puts = () => bed.requests.filter((request) => request.method === 'PUT').map((request) => request.body as { visualStyle?: Record<string, unknown> });
    /** The style every badge reads, as the shared list holds it. */
    const styleOf = (id: string) =>
      bed.client.getQueryData<{ tags: { id: string; visualStyle: unknown }[] }>(queryKeys.tags.list())?.tags.find((tag) => tag.id === id)?.visualStyle;
    return { ...bed, routes, puts, said, complained, styleOf };
  }

  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('keeps Bold when a colour is still waiting to be saved, and sends one save (#251)', async () => {
    const { puts, until, said } = await render();
    type(field<HTMLInputElement>('Border + Font Color'), '#ff0000');
    field('Bold').click();
    await until(() => expect(said).toHaveBeenCalledWith('Tag style saved'));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(puts()).toHaveLength(1);
    expect(puts()[0]!.visualStyle).toMatchObject({ foregroundColor: '#ff0000', bold: true });
    expect(field<HTMLInputElement>('Bold').checked).toBe(true);
  });

  it('saves a colour once it has rested, over the latest style', async () => {
    const { puts, until } = await render();
    type(field<HTMLInputElement>('Background Color'), '#00ff00');
    type(field<HTMLInputElement>('Background Color'), '#0000ff');
    expect(puts()).toHaveLength(0);
    await until(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.visualStyle).toMatchObject({ backgroundColor: '#0000ff', foregroundColor: '#111111' });
  });

  describe('a style that could not be saved (#897)', () => {
    const refuse = () => new Response('{"error":"The dye vat has run dry."}', { status: 500 });

    it('goes back to the saved one, whether or not the list can be read again', async () => {
      const bed = await render({ put: refuse });
      const reads = () => bed.requests.filter((request) => request.method === 'GET' && request.url === '/api/v1/tags').length;
      const before = reads();
      bed.routes['GET /api/v1/tags'] = refuse;
      field('Bold').click();
      await bed.until(() => expect(bed.complained).toHaveBeenCalledWith('The dye vat has run dry.'));
      await bed.until(() => expect(reads()).toBe(before + 1));
      expect(bed.puts()[0]!.visualStyle).toMatchObject({ bold: true });
      expect(bed.styleOf('tag-1')).toEqual(STYLE);
      await bed.until(() => expect(field<HTMLInputElement>('Bold').checked).toBe(false));
      expect(bed.said).not.toHaveBeenCalled();
    });

    it('takes a refused colour back too', async () => {
      const bed = await render({ put: refuse });
      bed.routes['GET /api/v1/tags'] = refuse;
      type(field<HTMLInputElement>('Border + Font Color'), '#ff0000');
      expect(bed.styleOf('tag-1')).toMatchObject({ foregroundColor: '#ff0000' });
      await bed.until(() => expect(bed.complained).toHaveBeenCalled());
      expect(bed.styleOf('tag-1')).toEqual(STYLE);
      await bed.until(() => expect(field<HTMLInputElement>('Border + Font Color').value).toBe('#111111'));
    });

    it('goes back to the last style that did save, not the first one shown', async () => {
      let refusing = false;
      const bed = await render({
        put: (request) => (refusing ? refuse() : { tag: { id: 'tag-1', name: 'Villains', ...(request.body as object) } }),
      });
      field('Bold').click();
      await bed.until(() => expect(bed.said).toHaveBeenCalledTimes(1));
      bed.routes['GET /api/v1/tags'] = refuse;
      refusing = true;
      await bed.until(() => expect(field<HTMLInputElement>('Italic').disabled).toBe(false));
      field('Italic').click();
      await bed.until(() => expect(bed.complained).toHaveBeenCalled());
      expect(bed.styleOf('tag-1')).toEqual({ ...STYLE, bold: true });
    });

    it('leaves a newer change that is still being saved alone', async () => {
      const answers: ((answer: unknown) => void)[] = [];
      const bed = await render({ put: () => new Promise((resolve) => answers.push(resolve)) });
      // The emoji field is never disabled, so it can save while Bold is still out.
      field('Bold').click();
      const emoji = field<HTMLInputElement>('Emoji');
      type(emoji, 'A');
      emoji.dispatchEvent(new Event('blur'));
      // Not `until`: the page is not settled while a save is held.
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[0]!(refuse());
      await vi.waitFor(() => expect(bed.complained).toHaveBeenCalledTimes(1));
      expect(bed.styleOf('tag-1')).toEqual({ ...STYLE, bold: true, emoji: 'A' });
      answers[1]!(refuse());
      await bed.until(() => expect(bed.complained).toHaveBeenCalledTimes(2));
      expect(bed.styleOf('tag-1')).toEqual(STYLE);
    });
  });

  describe('leaving with a colour still waiting (#897)', () => {
    it('sends it at once, over the rest of the style, and only once', async () => {
      const bed = await render();
      const sent = vi.spyOn(globalThis, 'fetch');
      type(field<HTMLInputElement>('Border + Font Color'), '#ff0000');
      expect(bed.puts()).toHaveLength(0);
      TestBed.resetTestingModule();
      expect(bed.puts()).toEqual([{ visualStyle: { ...STYLE, foregroundColor: '#ff0000' } }]);
      expect(sent.mock.calls[0]![1]).toMatchObject({ method: 'PUT', keepalive: true });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(bed.puts()).toHaveLength(1);
      expect(bed.said).not.toHaveBeenCalled();
    });

    it('sends nothing when no colour is waiting', async () => {
      const bed = await render();
      TestBed.resetTestingModule();
      expect(bed.puts()).toHaveLength(0);
    });

    it('takes the colour back and says so when that save is refused', async () => {
      const bed = await render({ put: () => new Response('{"error":"The dye vat has run dry."}', { status: 500 }) });
      // Another reader of the list (a badge elsewhere) outlives the card.
      const stop = new QueryObserver(bed.client, { queryKey: queryKeys.tags.list(), enabled: false }).subscribe(() => undefined);
      type(field<HTMLInputElement>('Border + Font Color'), '#ff0000');
      TestBed.resetTestingModule();
      await vi.waitFor(() => expect(bed.complained).toHaveBeenCalledWith('The dye vat has run dry.'));
      expect(bed.styleOf('tag-1')).toEqual(STYLE);
      stop();
    });
  });

  describe('the page closing or going out of sight with a colour still waiting (#1061)', () => {
    const hide = () => {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    };

    it('sends it at once as the page closes, and only once', async () => {
      const bed = await render();
      const sent = vi.spyOn(globalThis, 'fetch');
      type(field<HTMLInputElement>('Border + Font Color'), '#ff0000');
      window.dispatchEvent(new Event('pagehide'));
      expect(bed.puts()).toEqual([{ visualStyle: { ...STYLE, foregroundColor: '#ff0000' } }]);
      expect(sent.mock.calls[0]![1]).toMatchObject({ method: 'PUT', keepalive: true });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(bed.puts()).toHaveLength(1);
    });

    it('sends it when the page is hidden, and not again as it closes', async () => {
      const bed = await render();
      type(field<HTMLInputElement>('Border + Font Color'), '#ff0000');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(bed.puts()).toHaveLength(0);
      hide();
      expect(bed.puts()).toHaveLength(1);
      window.dispatchEvent(new Event('pagehide'));
      expect(bed.puts()).toHaveLength(1);
      // The page was only hidden: the card carries on.
      await bed.until(() => expect(field<HTMLInputElement>('Bold').disabled).toBe(false));
      expect(bed.styleOf('tag-1')).toEqual({ ...STYLE, foregroundColor: '#ff0000' });
    });

    it('stops listening when the card goes', async () => {
      const removed = [vi.spyOn(window, 'removeEventListener'), vi.spyOn(document, 'removeEventListener')];
      await render();
      TestBed.resetTestingModule();
      expect(removed[0]).toHaveBeenCalledWith('pagehide', expect.any(Function));
      expect(removed[1]).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
    });
  });

  describe('two tags changed at once (#1062)', () => {
    const TAGS = [
      { id: 'tag-1', name: 'Draft', visualStyle: STYLE, totalUsage: 0 },
      { id: 'tag-2', name: 'Research', visualStyle: STYLE, totalUsage: 0 },
    ];
    const refusal = () => new Response('{"error":"The dye vat has run dry."}', { status: 500 });
    /** Both tags' cards, every save held until the spec answers it. */
    async function renderPair() {
      const held: { url: string; body: object; answer: (given: unknown) => void }[] = [];
      const bed = await render({
        tags: TAGS,
        put: ({ url, body }) => new Promise((answer) => held.push({ url, body: body as object, answer })),
      });
      const boxes = (label: string) =>
        [...bed.element.querySelectorAll('label')].filter((one) => one.textContent?.trim() === label).map((one) => one.control as HTMLInputElement);
      const reads = () => bed.requests.filter((request) => request.method === 'GET' && request.url === '/api/v1/tags').length;
      const accept = (index: number) => held[index]!.answer({ tag: { ...TAGS[1], ...held[index]!.body } });
      return { ...bed, held, boxes, reads, accept };
    }

    it('keeps the second change through the first one\'s refusal, and builds on it', async () => {
      const bed = await renderPair();
      const before = bed.reads();
      bed.boxes('Bold')[0]!.click();
      bed.boxes('Bold')[1]!.click();
      await vi.waitFor(() => expect(bed.held).toHaveLength(2));
      bed.held[0]!.answer(refusal());
      await vi.waitFor(() => expect(bed.complained).toHaveBeenCalledTimes(1));
      expect(bed.styleOf('tag-1')).toEqual(STYLE);
      expect(bed.styleOf('tag-2')).toEqual({ ...STYLE, bold: true });
      expect(bed.reads()).toBe(before);

      // Another reader asks for the list, which still has the old style.
      await bed.client.refetchQueries({ queryKey: queryKeys.tags.list() });
      expect(bed.reads()).toBe(before + 1);
      expect(bed.styleOf('tag-2')).toEqual({ ...STYLE, bold: true });

      await vi.waitFor(() => expect(bed.boxes('Italic')[1]!.disabled).toBe(false));
      bed.boxes('Italic')[1]!.click();
      await vi.waitFor(() => expect(bed.held).toHaveLength(3));
      expect(bed.held[2]!.body).toEqual({ visualStyle: { ...STYLE, bold: true, italic: true } });

      bed.accept(1);
      await vi.waitFor(() => expect(bed.said).toHaveBeenCalledTimes(1));
      expect(bed.reads()).toBe(before + 1);
      expect(bed.styleOf('tag-2')).toEqual({ ...STYLE, bold: true, italic: true });
      bed.routes['GET /api/v1/tags'] = () => ({ tags: [TAGS[0], { ...TAGS[1], visualStyle: { ...STYLE, bold: true, italic: true } }] });
      bed.accept(2);
      // The refresh the refusal asked for comes now, once.
      await bed.until(() => expect(bed.reads()).toBe(before + 2));
      expect(bed.styleOf('tag-2')).toEqual({ ...STYLE, bold: true, italic: true });
    });

    it('does not let a list read before a save bring the old style back after it', async () => {
      const bed = await renderPair();
      const lists: ((given: unknown) => void)[] = [];
      bed.routes['GET /api/v1/tags'] = () => new Promise((answer) => lists.push(answer));
      // Left unsaved throughout, so the second tag settles while another is open.
      bed.boxes('Bold')[0]!.click();
      bed.boxes('Bold')[1]!.click();
      void bed.client.invalidateQueries({ queryKey: queryKeys.tags.list() });
      await vi.waitFor(() => expect(bed.held).toHaveLength(2));
      await vi.waitFor(() => expect(lists).toHaveLength(1));
      bed.accept(1);
      await vi.waitFor(() => expect(bed.said).toHaveBeenCalledTimes(1));
      lists[0]!({ tags: TAGS });
      await vi.waitFor(() => expect(lists).toHaveLength(2));
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(bed.styleOf('tag-2')).toEqual({ ...STYLE, bold: true });
      lists[1]!({ tags: [TAGS[0], { ...TAGS[1], visualStyle: { ...STYLE, bold: true } }] });
      await vi.waitFor(() => expect(bed.client.isFetching()).toBe(0));
      expect(bed.styleOf('tag-1')).toEqual({ ...STYLE, bold: true });
      expect(bed.styleOf('tag-2')).toEqual({ ...STYLE, bold: true });
    });
  });

  it('saves a pasted SVG once, on blur, and an SVG alone allows Show icon only', async () => {
    const { puts, until } = await render();
    expect(field<HTMLInputElement>('Show icon only').disabled).toBe(true);
    const box = field<HTMLTextAreaElement>('SVG');
    const svg = '<svg><path d="M0 0" fill="currentColor"/></svg>';
    type(box, svg);
    await until(() => expect(puts()).toHaveLength(0));
    box.dispatchEvent(new Event('blur'));
    await until(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]!.visualStyle).toMatchObject({ svg, emoji: null });
    await until(() => expect(field<HTMLInputElement>('Show icon only').disabled).toBe(false));
  });

  it('gives a tag the default style, and takes a style away', async () => {
    const { puts, until, element } = await render();
    const select = field<HTMLSelectElement>('Tag');
    select.value = 'tag-2';
    select.dispatchEvent(new Event('change'));
    await until(() => expect(button('Add Style').disabled).toBe(false));
    button('Add Style').click();
    await until(() => expect([...element.querySelectorAll('button')].filter((one) => one.textContent?.trim() === 'Remove Style')).toHaveLength(2));
    expect(puts()[0]!.visualStyle).toMatchObject({ bold: false, emoji: null });
    button('Remove Style').click();
    await until(() => expect(puts()[1]).toEqual({ visualStyle: null }));
  });

  it('a quick-hide box turns only when the server has said yes', async () => {
    const { complained, until } = await render({ put: () => new Response('{"error":"The shutters are stuck."}', { status: 500 }) });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const box = field<HTMLInputElement>('Enable quick-hide button');
    box.click();
    expect(box.checked).toBe(false);
    await until(() => expect(complained).toHaveBeenCalledWith('The shutters are stuck.'));
    expect(box.checked).toBe(false);
  });

  it('lists every tag with its use, and asks before deleting one', async () => {
    const { element, requests, said, until } = await render();
    expect([...element.querySelectorAll('.whitespace-nowrap')].map((line) => line.textContent)).toEqual(['Used 2 times', 'Unused']);
    button('Delete tag Barometers').click();
    await until(() =>
      expect(element.querySelector('[role="alertdialog"]')?.getAttribute('aria-label')).toBe('Delete "Barometers"? It will be removed from 2 items.'),
    );
    expect(requests.some((request) => request.method === 'DELETE')).toBe(false);
    button('Delete tag', element.querySelector('[role="alertdialog"]')!).click();
    await until(() => expect(said).toHaveBeenCalledWith('Tag deleted'));
    expect(requests.some((request) => request.method === 'DELETE')).toBe(true);
  });

  const STORES = ['Harbour Papers', 'The Annex', 'The Loft', 'The Cellar', 'The Attic'].map((name, at) => ({ id: `s${at}`, name }));
  const GONE = 'The tag is gone from the books.';
  it.each([
    ['one frozen', [{ ...STORES[0], reason: 'frozen' }], `${GONE} "Harbour Papers" still carries it, being frozen, and will be tidied the moment it thaws.`],
    ['two frozen', STORES.slice(0, 2).map((store) => ({ ...store, reason: 'frozen' })), `${GONE} "Harbour Papers" and "The Annex" still carry it, being frozen, and will be tidied as each thaws.`],
    ['five frozen', STORES.map((store) => ({ ...store, reason: 'frozen' })), `${GONE} "Harbour Papers", "The Annex", "The Loft" and 2 more still carry it, being frozen, and will be tidied as each thaws.`],
    ['one of each reason', (['frozen', 'converting', 'unwritable'] as const).map((reason, at) => ({ ...STORES[at], reason })),
      `${GONE} "Harbour Papers" still carries it, being frozen, and will be tidied the moment it thaws. "The Annex" still carries it, being in the hands of the converters, and will be tidied when Quilltap next starts. "The Loft" still carries it, having declined the pen, and will be tidied when Quilltap next starts.`],
  ])('says which stores carry a deleted tag still, and why: %s', async (_which, owedBy, sentence) => {
    const { element, said, until } = await render({ owedBy });
    button('Delete tag Barometers').click();
    await until(() => expect(element.querySelector('[role="alertdialog"]')).not.toBeNull());
    button('Delete tag', element.querySelector('[role="alertdialog"]')!).click();
    await until(() => expect(said).toHaveBeenCalledWith(sentence));
  });

  it('does not send a waiting colour to a tag that has been deleted', async () => {
    const { element, puts, said, until } = await render({ tags: [{ ...PLAIN, visualStyle: STYLE }] });
    button('Delete tag Barometers').click();
    await until(() => expect(element.querySelector('[role="alertdialog"]')).not.toBeNull());
    type(field<HTMLInputElement>('Border + Font Color'), '#ff0000');
    button('Delete tag', element.querySelector('[role="alertdialog"]')!).click();
    await until(() => expect(said).toHaveBeenCalledWith('Tag deleted'));
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(puts()).toHaveLength(0);
  });

  it('says so where there are no tags', async () => {
    const { element } = await render({ tags: [] });
    expect(element.textContent).toContain('No tags exist yet.');
    expect(element.textContent).toContain('No custom tag styles yet.');
  });

  it('shows a load failure with a retry', async () => {
    const bed = await mountSettings(TagsCard, {
      routes: { 'GET /api/v1/tags': () => new Response('{"error":"The tag shelf is locked."}', { status: 500 }) },
    });
    await bed.until(() => expect(bed.element.textContent).toContain('The tag shelf is locked.'));
    expect(button('Retry')).toBeTruthy();
  });
});
