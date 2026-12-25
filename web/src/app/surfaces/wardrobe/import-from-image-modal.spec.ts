import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, pressKey, pressMouse, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, type RecordedRequest } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { ImportFromImageModal } from './import-from-image-modal';
import { button, buttons, field, person, wardrobeFetch } from './wardrobe-fixtures';


@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImportFromImageModal],
  template: `<qt-import-from-image-modal characterId="c1" (closed)="closed()" (imported)="imported()" />`,
})
class Host {
  readonly closed = vi.fn();
  readonly imported = vi.fn();
}

const piece = (title: string, types: string[]) => ({ title, description: '', imagePrompt: '', types, appropriateness: 'formal' });
const ANALYSIS = {
  proposedItems: [piece('Black Gown', ['top', 'bottom']), piece('Silver Shoes', ['footwear'])],
  proposedOutfit: { title: 'Midnight Gala', description: 'All of it.', appropriateness: 'formal' },
  provider: 'openai',
  model: 'seer',
};
const VISION = {
  profiles: [
    { id: 'v1', name: 'Hawkeye', provider: 'OPENAI', modelName: 'seer' },
    { id: 'v2', name: 'Lorgnette', provider: 'GOOGLE', modelName: 'glass' },
  ],
  defaultProfileId: 'v1',
};
const toasts = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
let server: ReturnType<typeof wardrobeFetch>;
let fixture: ComponentFixture<Host>;
const { click, choose, type } = person(() => fixture);
const creates = () => server.writes().filter(({ url }) => url === '/api/v1/characters/c1/wardrobe');
const pictures = () => server.writes().filter(({ url }) => url.includes('/images?'));
const outfitOffer = () => field('Also create an outfit from these pieces');

async function show(answers: Record<string, unknown> = {}) {
  let made = 0;
  const answered = {
    'GET /api/v1/wardrobe?action=analyze-image': VISION,
    'POST /api/v1/wardrobe?action=analyze-image': ANALYSIS,
    'POST /api/v1/characters/c1/wardrobe': ({ body }: RecordedRequest) => ({ wardrobeItem: { ...(body as object), id: `item-${++made}` } }),
    ...Object.fromEntries(
      [1, 2, 3].map((n) => [`POST /api/v1/wardrobe/item-${n}/images`, { image: { fileId: 'file-1' }, current: 'file-1' }]),
    ),
    ...answers,
  };
  server = wardrobeFetch(answered);
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  await settle(fixture);
  await settle(fixture);
}
async function give(file: File) {
  const chooser = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(chooser, 'files', { configurable: true, value: [file] });
  chooser.dispatchEvent(new Event('change', { bubbles: true }));
  await settle(fixture);
}
async function analyze() {
  await give(new File(['png-bytes'], 'look.png', { type: 'image/png' }));
  await vi.waitFor(() => expect(document.querySelector('img[alt="Selected reference image"]')).toBeTruthy());
  await click(button('Analyze Image'));
  await vi.waitFor(() => expect(document.body.textContent).toContain('2 items identified'));
  await settle(fixture);
}
const modals = () => document.querySelectorAll<HTMLElement>('[data-qt-modal]');
/** A press outside does nothing, and Escape asks; the answer is to keep editing. */
async function expectGuarded() {
  pressMouse(modals()[0].parentElement!);
  await settle(fixture);
  expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
  pressKey('Escape', modals()[0]);
  await vi.waitFor(() => expect(buttons('Discard changes')).toHaveLength(1));
  await click(button('Keep editing'));
  await vi.waitFor(() => expect(modals()).toHaveLength(1));
  expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('Import from Image', () => {
  it('takes a picture and only a picture, not too large', async () => {
    await show();
    expect(button('Analyze Image').disabled).toBe(true);
    await give(new File(['x'], 'notes.txt', { type: 'text/plain' }));
    expect(toasts.error).toHaveBeenLastCalledWith('Unsupported file type. Use JPEG, PNG, WebP, or GIF.');
    const huge = new File(['x'], 'huge.png', { type: 'image/png' });
    Object.defineProperty(huge, 'size', { value: 11 * 1024 * 1024 });
    await give(huge);
    expect(toasts.error).toHaveBeenLastCalledWith('Image is too large. Maximum file size is 10 MB.');
    expect(button('Analyze Image').disabled).toBe(true);
    // The placeholder's quotation marks are plain ones.
    expect(document.querySelector<HTMLTextAreaElement>('#wardrobe-image-guidance')!.placeholder).toBe(
      'Anything specific to focus on or avoid? e.g., "the woman on the left", "ignore the background", "this is a medieval setting"',
    );
  });

  it('has the usual model read it, or another', async () => {
    await show();
    const select = field<HTMLSelectElement>('Reading the photograph');
    expect(select.value).toBe('v1');
    expect(select.selectedOptions[0].textContent).toBe('Hawkeye (OPENAI • seer) — the usual choice');
    await choose(select, 'v2');
    await type(field('Hints for the AI (optional)'), '  the hat  ');
    await analyze();
    expect(server.writes()[0].body).toMatchObject({ profileId: 'v2', guidance: 'the hat', mimeType: 'image/png' });
    expect(document.body.textContent).toContain('Read by Lorgnette (GOOGLE • glass)');
    expect(document.body.textContent).toContain("Edit any field below before importing. Deselect items you don't want.");
    await click(button('Re-analyze'));
    expect(buttons('Analyze Image')).toHaveLength(1);
  });

  it('makes the pieces, then the outfit the model named, with one photograph between them', async () => {
    await show();
    await analyze();
    expect(field('The photograph will be kept').checked).toBe(true);
    expect(document.body.textContent).toContain("The photograph will be kept as each piece's first picture");
    expect(document.body.textContent).toContain("Pressed into every garment's album, and the outfit's too.");
    await click(button('Import 2 Items + Outfit'));
    await vi.waitFor(() => expect(fixture.componentInstance.imported).toHaveBeenCalled());
    expect(creates().map(({ body }) => (body as { title: string }).title)).toEqual(['Black Gown', 'Silver Shoes', 'Midnight Gala']);
    expect(creates()[2].body).toMatchObject({ componentItemIds: ['item-1', 'item-2'] });
    expect(pictures().map(({ url }) => [url.split('/')[4], url.split('action=')[1]])).toEqual([
      ['item-1', 'upload'],
      ['item-2', 'link-image'],
      ['item-3', 'link-image'],
    ]);
    const upload = pictures()[0].body as FormData;
    expect(upload.get('kind')).toBe('imported');
    expect((upload.get('file') as File).name).toBe('look.png');
    expect(pictures()[1].body).toEqual({ linkId: 'file-1' });
    expect(toasts.success.mock.calls.flat()).toEqual([
      '2 wardrobe items imported from image',
      'Outfit "Midnight Gala" assembled from 2 pieces',
    ]);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });

  it('makes only what is left ticked, and leaves the albums blank when told to', async () => {
    await show();
    await analyze();
    await click(field('The photograph will be kept'));
    await click(field('Import Silver Shoes'));
    expect(outfitOffer().disabled).toBe(true);
    expect(outfitOffer().checked).toBe(false);
    expect(document.body.textContent).toContain('Select at least two items to bundle them into an outfit.');
    await click(button('Import 1 Item'));
    await vi.waitFor(() => expect(fixture.componentInstance.imported).toHaveBeenCalled());
    expect(creates()).toHaveLength(1);
    expect(pictures()).toEqual([]);
  });

  it('keeps at least one slot on a piece, and takes what is typed over it', async () => {
    await show();
    await analyze();
    const card = document.querySelectorAll<HTMLElement>('qt-proposal-review .border')[1];
    const footwear = field('footwear', card);
    await click(footwear);
    expect(footwear.checked).toBe(true);
    await click(field('accessories', card));
    await type(field('Item title', card), 'Silver Slippers');
    await click(outfitOffer());
    await click(button('Import 2 Items'));
    await vi.waitFor(() => expect(creates()).toHaveLength(2));
    expect(creates()[1].body).toMatchObject({ title: 'Silver Slippers' });
    expect(new Set((creates()[1].body as { types: string[] }).types)).toEqual(new Set(['footwear', 'accessories']));
  });

  it('asks for a title when the model named no outfit', async () => {
    await show({ 'POST /api/v1/wardrobe?action=analyze-image': { ...ANALYSIS, proposedOutfit: null } });
    await analyze();
    expect(outfitOffer().checked).toBe(false);
    await click(outfitOffer());
    expect(button('Import 2 Items + Outfit').disabled).toBe(true);
    await type(field('Outfit title'), 'Gala');
    expect(button('Import 2 Items + Outfit').disabled).toBe(false);
  });

  it('carries on when a photograph will not attach, and says so softly', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failed = () => jsonResponse({ error: 'no' }, 500);
    await show(Object.fromEntries([1, 2, 3].map((n) => [`POST /api/v1/wardrobe/item-${n}/images`, failed])));
    await analyze();
    await click(button('Import 2 Items + Outfit'));
    await vi.waitFor(() => expect(fixture.componentInstance.imported).toHaveBeenCalled());
    expect(creates()).toHaveLength(3);
    // Each piece tries the upload again, since none has the picture to link.
    expect(pictures().every(({ url }) => url.includes('action=upload'))).toBe(true);
    expect(toasts.warning).toHaveBeenCalledTimes(1);
    expect(toasts.error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalled();
  });

  it('goes back to the picture when nothing was found, or the reading failed', async () => {
    await show({ 'POST /api/v1/wardrobe?action=analyze-image': { ...ANALYSIS, proposedItems: [] } });
    await give(new File(['x'], 'look.png', { type: 'image/png' }));
    await click(button('Analyze Image'));
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toContain('No clothing items were identified'));
    clearBody();
    await show({ 'POST /api/v1/wardrobe?action=analyze-image': () => jsonResponse({ error: 'The model is blind' }, 502) });
    await give(new File(['x'], 'look.png', { type: 'image/png' }));
    await click(button('Analyze Image'));
    await vi.waitFor(() => expect(document.querySelector('[role="alert"]')?.textContent).toBe('The model is blind'));
    await settle(fixture);
    expect(button('Analyze Image').disabled).toBe(false);
  });

  it('closes on Escape while untouched, and asks once there is a hint, a picture or a review to lose (#970)', async () => {
    await show();
    pressKey('Escape', modals()[0]);
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
    fixture.componentInstance.closed.mockClear();

    await type(field('Hints for the AI (optional)'), 'the hat');
    await expectGuarded();
    expect(field('Hints for the AI (optional)').value).toBe('the hat');

    await type(field('Hints for the AI (optional)'), '');
    await give(new File(['png-bytes'], 'look.png', { type: 'image/png' }));
    await expectGuarded();
    expect(button('Analyze Image').disabled).toBe(false);

    await analyze();
    await expectGuarded();
    expect(document.body.textContent).toContain('2 items identified');
    pressKey('Escape', modals()[0]);
    await vi.waitFor(() => expect(buttons('Discard changes')).toHaveLength(1));
    await click(button('Discard changes'));
    await vi.waitFor(() => expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1));
  });

  it('stays put on Escape while the pieces are being made', async () => {
    await show({ 'POST /api/v1/characters/c1/wardrobe': () => new Promise(() => {}) });
    await analyze();
    await click(button('Import 2 Items + Outfit'));
    await vi.waitFor(() => expect(creates()).toHaveLength(1));
    await settle(fixture);
    expect(modals()[0].getAttribute('aria-busy')).toBe('true');
    pressKey('Escape', modals()[0]);
    // The question is reached by a lazy import, so give it time to be asked.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await settle(fixture);
    expect(modals()).toHaveLength(1);
    expect(fixture.componentInstance.closed).not.toHaveBeenCalled();
  });
});
