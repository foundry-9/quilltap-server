import '../../../editor/spec-harness';
import { clearBody } from '../../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../../testing/query-harness';
import { button, mountSettings } from '../../settings/spec-harness';
import { sent } from '../card-spec-harness';
import { AestheticEditorField } from './aesthetic-editor-field';
import { DefaultAestheticsCard } from './default-aesthetics-card';

const URL = '/api/v1/made-up/aesthetic';
const field = (inputs: Record<string, unknown> = {}, routes: Record<string, RouteAnswer> = {}) =>
  mountSettings(AestheticEditorField, {
    inputs: { label: 'House style', url: URL, ...inputs },
    routes: { [`GET ${URL}`]: { content: 'Etched copper.' }, [`PUT ${URL}`]: {}, ...routes },
  });
/** Change the words as the editor would report them. */
const edit = (instance: AestheticEditorField, markdown: string) => (instance as unknown as { edit: (text: string) => void }).edit(markdown);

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
