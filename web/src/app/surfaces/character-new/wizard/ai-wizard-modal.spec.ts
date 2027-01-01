import { TestBed } from '@angular/core/testing';

import { VISION_IMAGE_ACCEPT, VISION_IMAGE_FORMATS } from '@/lib/files/accepted-image-types';
import type { GeneratedCharacterData, WizardCharacterData } from '@/lib/ui/character/ai-wizard';

import { clearBody } from '../../../testing/dom';
import { jsonResponse } from '../../../testing/query-harness';
import { ToastService } from '../../../ui/toast.service';
import { button, buttons, dialog, text, type } from '../../aurora/spec-harness';
import { answerConfirmations, eventStream, show, streamed, tick } from '../spec-harness';
import { AiWizardModal } from './ai-wizard-modal';
import { generatedFieldText } from './generated-preview';

const STREAM = 'POST /api/v1/characters?action=ai-wizard-stream';

const LOOKS = {
  headAndShouldersPrompt: 'grey eyes',
  shortPrompt: 'tall, grey eyes',
  mediumPrompt: 'tall with grey eyes',
  longPrompt: 'a tall woman with grey eyes',
  completePrompt: 'a tall woman with grey eyes and a scar',
  fullDescription: '## Overview\n\nTall, with **grey** eyes.',
};

async function open(routes: object = {}, currentData: WizardCharacterData = {}, inputs: object = {}) {
  const bed = await show(AiWizardModal, {
    routes: routes as never,
    inputs: { characterName: 'Maud', currentData, ...inputs },
    outputs: ['applied', 'closed'],
  });
  await bed.until(() => expect(document.querySelector('select')).not.toBeNull());
  const next = async (name = 'Next') => {
    await bed.until(() => expect(button(name).disabled).toBe(false));
    button(name).click();
    await bed.until(() => undefined);
  };
  /** To the last step, with these fields ticked. */
  const ready = async (...fields: string[]) => {
    await next();
    await next();
    for (const field of fields) tick(field).click();
    await bed.until(() => undefined);
    await next('Review & Generate');
  };
  return { ...bed, next, ready };
}

describe('AiWizardModal', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts on the default profile and says what it is', async () => {
    await open();
    expect(document.querySelector('select')!.value).toBe('p2');
    expect(text(dialog())).toContain('Provider: OPENAI Model: fine-2 Type: Cost-efficient');
    expect(button('Back').disabled).toBe(true);
  });

  it('offers only what is empty, and what there can be more of', async () => {
    const bed = await open({}, {
      identity: 'The ferry keeper.',
      scenarios: [{ id: 's1', title: 'The quay', content: 'Fog.' }],
      pronouns: { subject: 'she', object: 'her', possessive: 'her' },
    });
    await bed.next();
    await bed.next();
    for (const taken of ['Name', 'Identity', 'Properties']) expect(tick(taken).disabled).toBe(true);
    for (const free of ['Title', 'Personality', 'Scenarios', 'Physical Description', 'Wardrobe']) expect(tick(free).disabled).toBe(false);
    expect(text(dialog())).toContain('Scenarios (1 existing — will add more)');
    expect(text(dialog())).toContain('Identity (has content)');
    expect(button('Review & Generate').disabled).toBe(true);
    button('Select all').click();
    await bed.until(() => expect(text(dialog())).toContain('Will generate 10 fields:'));
    expect(tick('Identity').checked).toBe(false);
  });

  it('takes the physical description off the list when it is skipped', async () => {
    const bed = await open();
    await bed.next();
    await bed.next();
    tick('Physical Description').click();
    tick('Title').click();
    await bed.next('Back');
    tick('Skip physical description').click();
    await bed.next();
    expect(tick('Physical Description').checked).toBe(false);
    expect(text(dialog())).toContain('(skipped in previous step)');
    expect(text(dialog())).toContain('Will generate 1 field:');
  });

  it('wants a picture, and a model that can look at one, before it goes on', async () => {
    const bed = await open({
      'GET /api/v1/providers': { providers: [{ name: 'OPENAI', attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [] } }] },
      'POST /api/v1/images': { data: { id: 'pic1', url: '/api/v1/files/pic1' } },
    });
    await bed.next();
    tick('Upload a new image').click();
    await bed.until(() => expect(text(dialog())).toContain('Click to upload image'));
    expect(button('Next').disabled).toBe(true);
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    // Every picture the upload takes but SVG, which no vision model can be sent (#1089).
    expect(input.accept).toBe(VISION_IMAGE_ACCEPT);
    expect(input.accept.split(',')).toContain('image/avif');
    expect(input.accept).not.toContain('svg');
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'face.png', { type: 'image/png' })] });
    input.dispatchEvent(new Event('change'));
    await bed.until(() => expect(document.querySelector('img[alt=Uploaded]')?.getAttribute('src')).toBe('/api/v1/files/pic1'));
    expect(text(dialog())).toContain('Vision Profile Required');
    expect(text(dialog())).toContain('No vision-capable profiles available.');
    expect(button('Next').disabled).toBe(true);
    button('Remove image').click();
    await bed.until(() => expect(text(dialog())).toContain(VISION_IMAGE_FORMATS));
  });

  it('refuses a gallery picture no vision model can be sent, and takes one it can (#1104)', async () => {
    const kept = (linkId: string, fileName: string, mimeType: string) => ({
      linkId, fileName, mimeType, mountPointId: 'mp-1', relativePath: `photos/${fileName}`, sha256: linkId, fileSizeBytes: 1,
      keptAt: '2026-11-02T12:00:00.000Z', caption: null,
    });
    const bed = await open({
      'GET /api/v1/mount-points': { mountPoints: [] },
      'GET /api/v1/photos?limit=60&offset=0': {
        // The second was handed over as a TIFF and is stored as WebP: the stored type is what counts.
        entries: [kept('link-svg', 'crest.svg', 'image/svg+xml'), kept('link-webp', 'face.webp', 'image/tiff')],
        total: 2,
        hasMore: false,
      },
    });
    await bed.next();
    tick('Select from gallery').click();
    await bed.until(() => expect(text(dialog())).toContain('Browse Gallery'));
    button('Browse Gallery').click();
    const picture = (name: string) => document.querySelector<HTMLButtonElement>(`button[aria-label="Open ${name}"]`);
    await bed.until(() => expect(picture('crest.svg')).not.toBeNull());
    picture('crest.svg')!.click();
    await bed.until(() => expect(TestBed.inject(ToastService).toasts()[0]?.message).toContain('No vision model can be shown'));
    expect(document.querySelector('img[alt=Selected]')).toBeNull();
    // The picker is still open for another choice.
    picture('face.webp')!.click();
    await bed.until(() => expect(document.querySelector('img[alt=Selected]')?.getAttribute('src')).toContain('face.webp'));
    expect(picture('face.webp')).toBeNull();
  });

  it('lists only the vision profiles whose provider sends pictures (#1104)', async () => {
    const profile = (id: string, provider: string, supportsImageUpload: boolean, isDefault = false) => ({
      id, name: `Model ${id}`, provider, modelName: id, supportsImageUpload, isDefault,
    });
    const bed = await open({
      'GET /api/v1/connection-profiles': {
        profiles: [profile('local', 'OLLAMA', true, true), profile('blind', 'OPENAI', false), profile('eyes', 'OPENAI', true)],
      },
      'GET /api/v1/providers': {
        providers: [
          { name: 'OLLAMA', attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [] } },
          { name: 'OPENAI', attachmentSupport: { supportsAttachments: true, supportedMimeTypes: ['image/jpeg', 'image/webp'] } },
        ],
      },
    });
    await bed.next();
    tick('Upload a new image').click();
    // The model in force is Ollama with its vision box ticked, and still a second one is wanted.
    await bed.until(() => expect(text(dialog())).toContain('Vision Profile Required'));
    const offered = [...document.querySelectorAll<HTMLOptionElement>('select[id$="-vision"] option')].map((one) => one.value);
    expect(offered).toEqual(['', 'eyes']);
  });

  it('says why a picture could not be taken in', async () => {
    const bed = await open({ 'POST /api/v1/images': () => jsonResponse({ error: 'That is no picture.' }, 400) });
    await bed.next();
    tick('Upload a new image').click();
    await bed.until(() => expect(document.querySelector('input[type=file]')).not.toBeNull());
    const input = document.querySelector<HTMLInputElement>('input[type=file]')!;
    Object.defineProperty(input, 'files', { value: [new File(['x'], 'face.png')] });
    input.dispatchEvent(new Event('change'));
    await bed.until(() => expect(text(dialog())).toContain('That is no picture.'));
  });

  it('writes the fields, shows each as it comes, and hands over what was made', async () => {
    const stream = eventStream();
    const bed = await open({ [STREAM]: stream.answer }, { scenarios: [{ id: 's1', title: 'The quay', content: 'Fog.' }] });
    await bed.next();
    await bed.next();
    type(document.querySelector('textarea')!, 'A harbour town in winter.');
    tick('Title').click();
    tick('Scenarios').click();
    await bed.next('Review & Generate');
    expect(text(dialog())).toContain('Ready to Generate');
    button('Generate Character Content').click();
    stream.send({ type: 'field_start', field: 'title' }, { type: 'field_start', field: 'scenarios' });
    await bed.until(() => expect(text(dialog())).toContain('Generating Title, Scenarios...'));
    expect(button('Close').disabled).toBe(true);
    stream.send({ type: 'field_complete', field: 'title', snippet: 'The Ferry Keeper' }, { type: 'field_error', field: 'scenarios', error: 'The model balked' });
    await bed.until(() => expect(text(dialog())).toContain('Title The Ferry Keeper Scenarios The model balked'));
    const made: GeneratedCharacterData = { title: 'The Ferry Keeper', scenarios: [{ title: 'Low tide', content: 'Mud and gulls.' }] };
    stream.finish({ type: 'done', fullContent: made, errors: {} });
    await bed.until(() => expect(text(dialog())).toContain('Generation Complete'));

    expect(bed.asked(STREAM)[0].body).toMatchObject({
      primaryProfileId: 'p2',
      sourceType: 'existing',
      characterName: 'Maud',
      background: 'A harbour town in winter.',
      fieldsToGenerate: ['title', 'scenarios'],
    });
    buttons('Scenarios')[0].click();
    await bed.until(() => expect(text(dialog())).toContain('Low tide Mud and gulls.'));
    expect(bed.heard).toEqual([]);
    button('Apply to Character').click();
    // The character's own scenario is not among them: it is there already.
    expect(bed.heard).toEqual([['applied', made], ['closed', undefined]]);
  });

  it('says what was cut from its document, during the run and over the review', async () => {
    const note = { filename: 'lore.md', kind: 'cut', detail: 'Only the first 50,000 characters were read; the rest never left the valise.' };
    const said = `Not every page of the source material reached the model: lore.md: ${note.detail}`;
    const notices = () => [...dialog()!.querySelectorAll('[role="status"]')].map((one) => text(one)).filter((one) => one.includes('lore.md'));
    const stream = eventStream();
    const bed = await open({ [STREAM]: stream.answer });
    await bed.ready('Title');
    button('Generate Character Content').click();
    stream.send({ type: 'start' }, { type: 'source_note', note }, { type: 'field_start', field: 'title' });
    await bed.until(() => expect(text(dialog())).toContain('Generating Title...'));
    expect(notices()).toEqual([said]);
    expect(text(dialog()).indexOf(said)).toBeLessThan(text(dialog()).indexOf('Generating Content...'));
    stream.finish({ type: 'done', fullContent: { title: 'The Ferry Keeper' } });
    await bed.until(() => expect(text(dialog())).toContain('Generation Complete'));
    expect(notices()).toEqual([said]);
  });

  it('shows every length of the physical description, the last as Markdown', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'done', fullContent: { physicalDescription: LOOKS } }) });
    await bed.ready('Physical Description');
    button('Generate Character Content').click();
    await bed.until(() => expect(text(dialog())).toContain('Generation Complete'));
    button('Physical Description').click();
    await bed.until(() => expect(dialog()!.querySelector('strong + qt-markdown-view h2')?.textContent).toBe('Overview'));
    const said = text(dialog());
    expect(said).toContain('Short prompt: tall, grey eyes...');
    for (const line of ['Short (15 chars): tall, grey eyes', 'Medium (19 chars):', 'Long (27 chars):', 'Complete (38 chars):', 'Full Description:']) {
      expect(said).toContain(line);
    }
  });

  it('keeps the choices when the run is refused, and says why', async () => {
    const bed = await open({ [STREAM]: () => jsonResponse({ error: 'No such profile.' }, 404) });
    await bed.ready('Title');
    button('Generate Character Content').click();
    await bed.until(() => expect(text(dialog())).toContain('No such profile.'));
    expect(text(dialog())).toContain('Ready to Generate');
    expect(button('Generate Character Content')).toBeDefined();
  });

  it('says that the run broke off when the stream ends without its last word (#811)', async () => {
    const bed = await open({ [STREAM]: streamed({ type: 'field_complete', field: 'title', snippet: 'The Ferry Keeper' }) });
    await bed.ready('Title');
    button('Generate Character Content').click();
    await bed.until(() => expect(text(dialog())).toContain('The generation ended before it finished — do try again.'));
    expect(button('Generate Character Content')).toBeDefined();
  });

  it('asks before it closes on something typed, and not on nothing', async () => {
    const bed = await open();
    const asked = answerConfirmations(false);
    await bed.next();
    await bed.next();
    type(document.querySelector('textarea')!, 'A harbour town.');
    await bed.until(() => undefined);
    button('Close').click();
    await bed.until(() => expect(asked).toHaveBeenCalledTimes(1));
    expect(bed.heard).toEqual([]);
    type(document.querySelector('textarea')!, '');
    await bed.until(() => undefined);
    button('Close').click();
    expect(bed.heard).toEqual([['closed', undefined]]);
  });

  it('stops the run when it goes', async () => {
    const stream = eventStream();
    const bed = await open({ [STREAM]: stream.answer });
    await bed.ready('Title');
    button('Generate Character Content').click();
    await bed.until(() => expect(bed.asked(STREAM)).toHaveLength(1));
    bed.fixture.destroy();
    expect(bed.asked(STREAM)[0].signal?.aborted).toBe(true);
  });

  it('reads as written, entities and all', async () => {
    const bed = await open();
    expect(text(dialog())).toContain("Choose the connection profile that will generate your character's details.");
    await bed.next();
    await bed.next();
    expect(text(dialog())).toContain(
      "Provide context about the character's world, scenario, backstory, or any details that should inform the generation.",
    );
  });
});

describe('generatedFieldText', () => {
  it('words each kind of answer', () => {
    const data: GeneratedCharacterData = {
      title: 'The Ferry Keeper',
      scenarios: 'not json at all',
      wardrobeItems: [
        { title: 'Oilskin', description: '', types: ['top'] },
        { title: 'Storm rig', description: '', types: ['top', 'footwear'], components: ['Oilskin'], isDefault: true },
      ],
      properties: { pronouns: { subject: 'she', object: 'her', possessive: 'her' }, aliases: ['Mags', 'Keeper'] },
    };
    expect(generatedFieldText(data, 'title')).toBe('The Ferry Keeper');
    expect(generatedFieldText(data, 'identity')).toBeNull();
    expect(generatedFieldText(data, 'scenarios')).toBe('**Generated**\nnot json at all');
    expect(generatedFieldText(data, 'wardrobeItems')).toBe('Oilskin — top\nStorm rig (outfit) [default] — top, footwear');
    expect(generatedFieldText(data, 'properties')).toBe('Pronouns: she/her/her\nAliases: Mags, Keeper');
    expect(generatedFieldText({ properties: { pronouns: null, aliases: [] } }, 'properties')).toBe('No pronouns or aliases derivable');
    expect(generatedFieldText({ wardrobeItems: [] }, 'wardrobeItems')).toBeNull();
    expect(generatedFieldText(null, 'title')).toBeNull();
  });
});
