import { ApplicationRef, provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody, pressKey, pressMouse } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { ImageGenerationDoor } from '../library/doors';
import { ImageUploadDialog } from '../library/image-upload-dialog';
import { ImageGenerationDialogs, type ImageGenerationRequest } from './image-generation-dialogs';
import { PROFILE, QUALITY_SCHEMA, studioFetch } from './testing';

// The dialog as its callers open it.

const GENERATE = 'POST /api/v1/images generate';
const MADE = { data: [{ id: 'img-1', url: '/api/v1/files/img-1', mimeType: 'image/png', revisedPrompt: 'A finer likeness' }, { url: '/x', mimeType: 'image/png' }] };
const ASPECT_SCHEMA = {
  groups: [
    {
      title: 'Google Image Options',
      fields: [
        { key: 'aspectRatio', label: 'Default Aspect Ratio', type: 'enum', default: '1:1', enumValues: [{ value: '1:1', label: 'Square (1:1)' }, { value: '16:9', label: 'Landscape (16:9)' }] },
      ],
    },
  ],
};
const schema = (optionsSchema: unknown) => ({ 'GET /api/v1/image-profiles options-schema': { optionsSchema } as object });

const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const button = (name: string) => [...document.querySelectorAll('button')].find((candidate) => candidate.textContent?.trim() === name)!;
const field = <T extends HTMLElement>(label: string) => {
  const named = [...document.querySelectorAll('label')].find((candidate) => candidate.textContent?.trim() === label);
  return (named ? document.getElementById(named.htmlFor) : null) as T | null;
};
const values = (label: string) => [...field<HTMLSelectElement>(label)!.options].map((option) => option.value);
const until = (check: () => void) =>
  vi.waitFor(async () => {
    TestBed.inject(ApplicationRef).tick();
    await Promise.resolve();
    check();
  });

function pick(label: string, value: string) {
  field<HTMLSelectElement>(label)!.value = value;
  field<HTMLSelectElement>(label)!.dispatchEvent(new Event('change'));
}
function type(text: string) {
  field<HTMLTextAreaElement>('Prompt')!.value = text;
  field<HTMLTextAreaElement>('Prompt')!.dispatchEvent(new Event('input'));
}

/** Open the dialog and wait for its options; `made` holds what it answers. */
async function open(request?: ImageGenerationRequest, answers: Record<string, RouteAnswer> = {}) {
  const served = studioFetch({ [GENERATE]: MADE, ...answers });
  vi.stubGlobal('fetch', served.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [provideZonelessChangeDetection()]);
  const service = TestBed.inject(ImageGenerationDialogs);
  const made: Array<string[] | null> = [];
  void service.open(request).then((ids) => made.push(ids));
  await until(() => {
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).not.toContain('Loading image profiles...');
  });
  return { ...served, service, made };
}

/** Generate and answer the options that were sent. */
async function generate(asked: (key: string) => Array<{ body: unknown }>) {
  type('  A likeness ');
  await until(() => expect(button('Generate').disabled).toBe(false));
  button('Generate').click();
  await until(() => expect(button('Done')).toBeDefined());
  return asked(GENERATE)[0].body as { prompt: string; profileId: string; options: Record<string, unknown>; tags?: unknown };
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('ImageGenerationDialogs', () => {
  it('generates, shows what was made, and answers the link ids when it is kept', async () => {
    const { asked, made } = await open({ contextType: 'CHARACTER', contextId: 'char-1' }, schema(null));
    expect(dialog()!.textContent).toContain('Generated images will be automatically tagged with this character.');
    const body = await generate(asked);
    expect(body).toEqual({
      prompt: 'A likeness',
      profileId: 'prof-lens',
      options: { size: '1024x1024' },
      tags: [{ tagType: 'CHARACTER', tagId: 'char-1' }],
    });
    expect([...dialog()!.querySelectorAll('img')].map((image) => image.getAttribute('src'))).toEqual(['/api/v1/files/img-1', '/x']);
    expect(dialog()!.textContent).toContain('Revised: A finer likeness');
    button('Done').click();
    await until(() => expect(dialog()).toBeNull());
    // The second picture came with no id.
    expect(made).toEqual([['img-1']]);
  });

  it('shows the pictures that arrived and says how many were lost (L094)', async () => {
    const { made } = await open(undefined, { [GENERATE]: { ...MADE, failed: 1 } });
    type('x');
    await until(() => expect(button('Generate').disabled).toBe(false));
    button('Generate').click();
    await until(() => expect(dialog()!.querySelector('[role="status"]')?.textContent?.trim()).toBe(
      'One further picture was lost on the way from the easel: it arrived blank, or could not be put away.',
    ));
    expect(dialog()!.querySelectorAll('img')).toHaveLength(2);
    button('Done').click();
    await until(() => expect(made).toEqual([['img-1']]));
  });

  it('says nothing of lost pictures when none was', async () => {
    const { asked } = await open(undefined, { [GENERATE]: { ...MADE, failed: 0 } });
    await generate(asked);
    expect(dialog()!.querySelector('[role="status"]')).toBeNull();
  });

  it('answers null when it is cancelled, and opens afresh', async () => {
    const { service, made } = await open();
    type('half a thought');
    button('Cancel').click();
    await until(() => expect(dialog()).toBeNull());
    expect(made).toEqual([null]);
    void service.open();
    await until(() => expect(field<HTMLTextAreaElement>('Prompt')?.value).toBe(''));
  });

  it('asks before Escape throws a typed prompt away, and ignores the backdrop', async () => {
    const { made } = await open();
    type('half a thought');
    await until(() => expect(dialog()).not.toBeNull());
    pressMouse(document.querySelector<HTMLElement>('.qt-dialog-overlay')!);
    pressKey('Escape');
    await until(() => expect(button('Keep editing')).toBeDefined());
    button('Keep editing').click();
    await until(() => expect(button('Keep editing')).toBeUndefined());
    expect(field<HTMLTextAreaElement>('Prompt')!.value).toBe('half a thought');
    expect(made).toEqual([]);
    pressKey('Escape');
    await until(() => expect(button('Discard changes')).toBeDefined());
    button('Discard changes').click();
    await until(() => expect(made).toEqual([null]));
  });

  it('closes at once on Escape while nothing is typed', async () => {
    const { made } = await open();
    type('   ');
    pressKey('Escape');
    await until(() => expect(made).toEqual([null]));
  });

  it('sends a fixed shape instead of a size, and offers no size or aspect ratio', async () => {
    const { asked } = await open({ orientation: 'portrait' }, schema(ASPECT_SCHEMA));
    expect(dialog()!.textContent).toContain('Portrait — taller than wide, as befits a likeness');
    const body = await generate(asked);
    expect(body.options).toEqual({ orientation: 'portrait' });
    expect(field('Size')).toBeNull();
    expect(field('Aspect Ratio')).toBeNull();
  });

  it("offers the plugin's quality and sizes for the model, and no style it does not list", async () => {
    const { asked } = await open(undefined, schema(QUALITY_SCHEMA));
    await until(() => expect(field('Quality')).not.toBeNull());
    expect(values('Quality')).toEqual(['', 'standard', 'hd']);
    expect(values('Size')).toEqual(['', '1024x1024', '1536x1024']);
    expect(field<HTMLSelectElement>('Size')!.value).toBe('1024x1024');
    expect(field('Style')).toBeNull();
    pick('Quality', 'hd');
    pick('Number of Images', '3');
    expect((await generate(asked)).options).toEqual({ size: '1024x1024', quality: 'hd', n: 3 });
  });

  it("offers the plugin's aspect ratios, sending one only when it is chosen", async () => {
    const { asked } = await open(undefined, schema(ASPECT_SCHEMA));
    await until(() => expect(field('Aspect Ratio')).not.toBeNull());
    expect(values('Aspect Ratio')).toEqual(['', '1:1', '16:9']);
    expect(values('Size')).toEqual(['1024x1024', '512x512']);
    pick('Aspect Ratio', '16:9');
    expect((await generate(asked)).options).toEqual({ size: '1024x1024', aspectRatio: '16:9' });
  });

  it('starts on the default image profile (#634)', async () => {
    const { asked } = await open(undefined, {
      'GET /api/v1/image-profiles': { profiles: [{ ...PROFILE, id: 'p1', name: 'Brass Easel', isDefault: false }, { ...PROFILE, id: 'p2', name: 'Copper Canvas' }] },
    });
    expect([...field<HTMLSelectElement>('Image Profile')!.options].map((option) => option.textContent)).toEqual([
      'Brass Easel (img-a)',
      'Copper Canvas (img-a) [Default]',
    ]);
    expect((await generate(asked)).profileId).toBe('p2');
  });

  it('says there is no image profile, and where to make one', async () => {
    await open(undefined, { 'GET /api/v1/image-profiles': { profiles: [] } });
    expect(dialog()!.textContent?.replace(/\s+/g, ' ')).toContain(
      "The easel stands bare: no image profile has yet been engaged to paint. Commission one under Settings, in the Connections group's Providers card, and the brushes will be at your disposal.",
    );
    expect(button('Generate').disabled).toBe(true);
  });

  it('asks for a prompt, and shows why a picture was refused', async () => {
    const { asked } = await open(undefined, { [GENERATE]: () => jsonResponse({ error: 'No paint today' }, 500) });
    button('Generate').click();
    await until(() => expect(dialog()!.querySelector('.qt-alert-error')?.textContent).toBe('Please enter a prompt'));
    expect(asked(GENERATE)).toHaveLength(0);
    type('x');
    button('Generate').click();
    await until(() => expect(dialog()!.querySelector('.qt-alert-error')?.textContent).toBe('No paint today'));
    expect(button('Generate').disabled).toBe(false);
  });

  it('says so in its own words when the refusal is not JSON', async () => {
    await open(undefined, { [GENERATE]: () => new Response('<html>Bad Gateway</html>', { status: 502 }) });
    type('x');
    await until(() => expect(button('Generate').disabled).toBe(false));
    button('Generate').click();
    await until(() => expect(dialog()!.querySelector('.qt-alert-error')?.textContent).toBe('Failed to generate images'));
  });

  it('opens from the image upload dialog, which stands aside and hands over what was made', async () => {
    const served = studioFetch({ [GENERATE]: MADE });
    vi.stubGlobal('fetch', served.fetchImpl);
    configureQueryTestBed(createTestQueryClient(), [
      provideZonelessChangeDetection(),
      // As `app.config.ts` provides it.
      { provide: ImageGenerationDoor, useExisting: ImageGenerationDialogs },
    ]);
    const upload = TestBed.createComponent(ImageUploadDialog);
    for (const [name, value] of Object.entries({ open: true, contextType: 'CHARACTER', contextId: 'char-1', generateOrientation: 'portrait' })) {
      upload.componentRef.setInput(name, value);
    }
    const handed: string[][] = [];
    upload.componentInstance.succeeded.subscribe((ids) => handed.push(ids));
    const title = () => dialog()?.querySelector('h2')?.textContent;
    const settled = (check: () => void) =>
      until(() => {
        upload.detectChanges();
        check();
      });
    await settled(() => expect(title()).toBe('Import Image'));

    // Cancelled: back to the upload dialog.
    button('Generate with AI').click();
    await settled(() => expect(title()).toBe('Generate Image'));
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    button('Cancel').click();
    await settled(() => expect(title()).toBe('Import Image'));
    expect(handed).toEqual([]);

    button('Generate with AI').click();
    await settled(() => expect(field('Prompt')).not.toBeNull());
    const body = await generate(served.asked);
    expect(body).toMatchObject({ options: { orientation: 'portrait' }, tags: [{ tagType: 'CHARACTER', tagId: 'char-1' }] });
    button('Done').click();
    await settled(() => expect(handed).toEqual([['img-1']]));
  });
});
