import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, type RouteAnswer } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { GenerateImageView } from './generate-image-view';
import { PICTURES, studioFetch } from './testing';

// Mirrors `__tests__/unit/app/generate-image/generate-image-placeholders.test.tsx`
// and, for the shared generator, `generate-image.test.tsx`.

const toasts = { success: vi.fn(), error: vi.fn(), info: vi.fn() };
const GENERATE = 'POST /api/v1/image-profiles/prof-lens generate';

async function show(answers: Record<string, RouteAnswer> = {}) {
  const served = studioFetch({
    'GET /api/v1/characters': { characters: [{ id: 'c2', name: 'The Admiral' }, { id: 'c3', name: 'Zenobia' }, { id: 'c1', name: 'Beatrix' }] },
    ...answers,
  });
  vi.stubGlobal('fetch', served.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  const { fixture, element } = mount(GenerateImageView);
  const until = (check: () => void) =>
    vi.waitFor(async () => {
      await settle(fixture);
      check();
    });
  await until(() => expect(element.querySelector('#pof-quality')).not.toBeNull());
  return { fixture, element, until, ...served };
}

const promptBox = (element: HTMLElement) => element.querySelector('textarea')!;
const button = (element: HTMLElement, name: string) =>
  [...element.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === name)!;

function type(box: HTMLTextAreaElement | HTMLInputElement, text: string) {
  box.value = text;
  box.dispatchEvent(new Event('input'));
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('GenerateImageView', () => {
  it('is headed by its name, with the way back', async () => {
    const { element } = await show();
    expect(element.querySelector('h1')?.textContent?.trim()).toBe('Generate Image');
    const back = element.querySelector('a')!;
    expect(back.getAttribute('href')).toBe('/');
    expect(back.textContent).toBe('← Back to Home');
    expect(element.textContent).toContain('Search on the left, or type {{name}}, to insert a character\u0027s description');
  });

  it('offers the character search but no {{me}} or cast button (#631)', async () => {
    const { element } = await show();
    expect(button(element, 'Other Characters...')).toBeDefined();
    expect(element.textContent).not.toContain('{{me}}');
    expect(element.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it('finds a character by name, inserts it at the caret, and closes the list', async () => {
    const { element, until } = await show();
    type(promptBox(element), 'a portrait of X at dusk');
    promptBox(element).setSelectionRange(14, 15);
    button(element, 'Other Characters...').click();
    const names = () => [...element.querySelectorAll('.overflow-y-auto button .qt-text')].map((name) => name.textContent);
    await until(() => expect(names()).toEqual(['The Admiral', 'Beatrix', 'Zenobia']));
    const search = element.querySelector<HTMLInputElement>('[aria-label="Search characters"]')!;
    type(search, 'ZZ');
    await until(() => expect(element.textContent).toContain('No matches found'));
    type(search, 'zen');
    await until(() => expect(names()).toEqual(['Zenobia']));
    element.querySelector<HTMLButtonElement>('.overflow-y-auto button')!.click();
    await until(() => expect(element.querySelector('[aria-label="Search characters"]')).toBeNull());
    expect(promptBox(element).value).toBe('a portrait of {{Zenobia}} at dusk');
    await vi.waitFor(() => expect(document.activeElement).toBe(promptBox(element)));
    expect(promptBox(element).selectionStart).toBe('a portrait of {{Zenobia}}'.length);
  });

  it('generates with the changed options, unfiled for any chat, and logs the pictures', async () => {
    const { element, until, asked } = await show({
      [GENERATE]: { success: true, data: PICTURES, expandedPrompt: 'a gramophone', metadata: { profileName: 'Brass Lens', durationMs: 4200 } },
    });
    expect(button(element, 'Generate Image').disabled).toBe(true);
    type(promptBox(element), '  a gramophone  ');
    const quality = element.querySelector<HTMLSelectElement>('#pof-quality')!;
    quality.value = 'hd';
    quality.dispatchEvent(new Event('change'));
    const count = element.querySelector<HTMLSelectElement>('select.w-20')!;
    count.value = '2';
    count.dispatchEvent(new Event('change'));
    await until(() => expect(button(element, 'Generate Image').disabled).toBe(false));
    button(element, 'Generate Image').click();
    await until(() => expect(element.querySelectorAll('li img')).toHaveLength(2));

    const [sent] = asked(GENERATE);
    expect(sent.body).toEqual({ prompt: 'a gramophone', count: 2, parameters: { quality: 'hd' }, progressId: expect.any(String) });
    // The stages are read under the same id, and asked for first.
    const [progress] = asked('GET /api/v1/image-profiles generate-progress');
    expect(progress.url).toContain(`id=${(sent.body as { progressId: string }).progressId}`);
    expect(element.querySelector('h3')?.textContent).toBe('Attempts (1)');
    expect(element.querySelector('li')?.textContent).toContain('4.2 s');
    expect(button(element, 'Generate Again')).toBeDefined();
  });

  it('starts a new profile from its own options', async () => {
    const other = { id: 'prof-2', name: 'Copper Canvas', provider: 'OPENAI', modelName: 'img-a', isDefault: false, parameters: { quality: 'hd' }, apiKey: { id: 'k' } };
    const { element, until } = await show({ 'GET /api/v1/image-profiles': { profiles: [
      { id: 'prof-lens', name: 'Brass Lens', provider: 'OPENAI', modelName: 'img-a', isDefault: true, parameters: { quality: 'standard' }, apiKey: { id: 'k' } },
      other,
    ] } });
    const quality = () => element.querySelector<HTMLSelectElement>('#pof-quality')!;
    quality().value = '';
    quality().dispatchEvent(new Event('change'));
    await until(() => expect(element.textContent).toContain('1 changed from the profile'));
    const picker = element.querySelector<HTMLSelectElement>('[aria-label="Image profile"]')!;
    picker.value = 'prof-2';
    picker.dispatchEvent(new Event('change'));
    await until(() => expect(quality().value).toBe('hd'));
    expect(element.textContent).not.toContain('changed from the profile');
  });

  it('says so when a picture cannot be downloaded, and shows one full screen', async () => {
    const { element, until } = await show({ [GENERATE]: { data: PICTURES } });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    type(promptBox(element), 'x');
    await until(() => expect(button(element, 'Generate Image').disabled).toBe(false));
    button(element, 'Generate Image').click();
    await until(() => expect(element.querySelector('[aria-label="Download picture"]')).not.toBeNull());
    element.querySelector<HTMLButtonElement>('[aria-label="Download picture"]')!.click();
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Failed to download image'));
    element.querySelector<HTMLButtonElement>('[aria-label="View picture"]')!.click();
    const viewer = () => document.querySelector('[data-qt-window-layer][role="dialog"]');
    await until(() => expect(viewer()?.querySelector('img')?.getAttribute('src')).toBeTruthy());
    viewer()!.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    await until(() => expect(viewer()).toBeNull());
  });
});
