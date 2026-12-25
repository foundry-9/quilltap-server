import { TestBed } from '@angular/core/testing';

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
  async function render({ put, tags }: { put?: (request: RecordedRequest) => unknown; tags?: object[] } = {}) {
    const list = tags ?? [{ id: 'tag-1', name: 'Villains', quickHide: false, visualStyle: STYLE, totalUsage: 0 }, PLAIN];
    const answer = (id: string) => put ?? ((request: RecordedRequest) => ({ tag: { ...(list.find((tag) => (tag as { id: string }).id === id) ?? {}), ...(request.body as object) } }));
    const bed = await mountSettings(TagsCard, {
      routes: {
        'GET /api/v1/tags': () => ({ tags: list }),
        'PUT /api/v1/tags/tag-1': answer('tag-1'),
        'PUT /api/v1/tags/tag-2': answer('tag-2'),
        'DELETE /api/v1/tags/tag-2': { success: true },
      },
    });
    await bed.until(() => expect(bed.element.textContent).toContain('Tag Appearance'));
    const toasts = TestBed.inject(ToastService);
    const said = vi.spyOn(toasts, 'success');
    const complained = vi.spyOn(toasts, 'error');
    const puts = () => bed.requests.filter((request) => request.method === 'PUT').map((request) => request.body as { visualStyle?: Record<string, unknown> });
    return { ...bed, puts, said, complained };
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
