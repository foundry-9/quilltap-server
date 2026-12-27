/**
 * #1142 — NanoGPT's Inference Steps and Guidance Scale were offered by a fixed
 * list of model names that did not agree with NanoGPT, and a saved value was
 * sent to every model. A model now has the two only where NanoGPT's listing or
 * its web studio gives it them, and a value kept from another model is not sent.
 */

import {
  getNanoGPTImageOptionsSchema,
  NanoGPTImageProvider,
  type NanoGPTImageModelEntry,
} from '@/plugins/dist/qtap-plugin-nanogpt/image-provider';
import { shouldRenderField } from '@/lib/ui/provider-options';

jest.mock('openai', () => ({ __esModule: true, default: jest.fn() }));

import OpenAI from 'openai';

const realFetch = global.fetch;

/** Reads a listing with these entries into the plugin's cache. */
async function listModels(entries: NanoGPTImageModelEntry[]): Promise<void> {
  global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ data: entries }) }) as never;
  await new NanoGPTImageProvider().getAvailableModels('test-key');
}

/** The body posted for these params. */
async function postedBody(params: Record<string, unknown>): Promise<Record<string, unknown>> {
  const generate = jest.fn().mockResolvedValue({ data: [{ b64_json: 'QUJD' }] });
  (OpenAI as unknown as jest.Mock).mockImplementation(() => ({ images: { generate } }));
  await new NanoGPTImageProvider().generateImage({ prompt: 'a lighthouse', ...params } as never, 'test-key');
  return generate.mock.calls[0][0];
}

/** The keys of the fields the profile form draws for a model. */
const shownKeys = (model: string) =>
  getNanoGPTImageOptionsSchema(model)
    .groups.flatMap((group) => group.fields)
    .filter((candidate) => shouldRenderField(candidate, {}, model))
    .map((candidate) => candidate.key);

const field = (model: string, key: string) =>
  getNanoGPTImageOptionsSchema(model).groups[0].fields.find((candidate) => candidate.key === key);

beforeEach(() => listModels([]));
afterEach(() => {
  global.fetch = realFetch;
});

describe('which models are offered steps and guidance', () => {
  it.each(['hidream', 'hidream-i1-fast', 'flux-lora', 'flux-lora/inpainting', 'qwen-image', 'z-image-turbo', 'stable-diffusion-v35-large', 'moss-image'])(
    'offers both for %s',
    (model) => {
      expect(shownKeys(model)).toEqual(
        expect.arrayContaining(['num_inference_steps', 'guidance_scale']),
      );
    },
  );

  it.each([
    'flux-2-klein-4b',
    'flux-2-klein-9b',
    'flux-2-dev',
    'flux-2-dev-lora',
    'z-image-turbo-lora',
    'pruna-ai/p-image/text-to-image-lora',
    'wavespeed-ai/krea-v2/turbo-lora',
    'hidream-o1-image',
    'qwen-image-2.1/text-to-image',
    'gpt-image-2',
    // The studio sends these a step count of its own and shows no setting for it.
    'flux-lightning',
    'sd3_base_medium.safetensors',
    'ideogram-ai/ideogram-v2',
  ])('offers neither for %s', (model) => {
    const keys = shownKeys(model);
    expect(keys).not.toContain('num_inference_steps');
    expect(keys).not.toContain('guidance_scale');
  });

  it('offers guidance alone where that is all the model has', () => {
    expect(field('flux-kontext', 'guidance_scale')).toBeDefined();
    expect(field('flux-kontext', 'num_inference_steps')).toBeUndefined();
  });

  it("takes the range and default from the model's listing entry, over the table", async () => {
    await listModels([
      { id: 'novelty/engraver', supported_parameters: { num_inference_steps: { min: 3, max: 33, default: 13 } } },
      { id: 'hidream', supported_parameters: { guidance_scale: { min: 2, max: 6, default: 4 } } },
    ]);
    expect(field('novelty/engraver', 'num_inference_steps')?.helpText).toContain("takes 3 to 33. Blank leaves it at the model's own 13.");
    expect(field('novelty/engraver', 'num_inference_steps')?.default).toBe(13);
    expect(field('novelty/engraver', 'guidance_scale')).toBeUndefined();
    expect(field('hidream', 'guidance_scale')?.helpText).toContain('takes 2 to 6.');
    expect(field('hidream', 'num_inference_steps')?.helpText).toContain('takes 10 to 50.');
  });
});

describe('a model that takes the two under other names (#1149)', () => {
  const saved = { num_inference_steps: 9, guidance_scale: 5 };

  it.each([
    ['dreamshaper-xl', { steps: 9, CFGScale: 5 }],
    ['animagine-xl-31', { steps: 9, CFGScale: 5 }],
    ['wai-illustrious-sdxl', { steps: 9, CFGScale: 5 }],
    ['persona:376130@2456367', { steps: 9, CFGScale: 5 }],
    ['runware:106@1', { steps: 9, CFGScale: 5 }],
    ['SDXL-ArliMix-v1', { steps: 9, cfg_scale: 5 }],
  ])('offers both for %s and sends them under its own names only', async (model, sent) => {
    expect(shownKeys(model)).toEqual(expect.arrayContaining(['num_inference_steps', 'guidance_scale']));
    const body = await postedBody({ model, profileParameters: saved });
    const names = ['steps', 'CFGScale', 'cfg_scale', 'num_inference_steps', 'guidance_scale'];
    expect(Object.fromEntries(Object.entries(body).filter(([key]) => names.includes(key)))).toEqual(sent);
  });

  it('states the range and starting value of the model', () => {
    expect(field('dreamshaper-xl', 'num_inference_steps')?.helpText).toContain("takes 1 to 12. Blank leaves it at the model's own 6.");
    expect(field('dreamshaper-xl', 'guidance_scale')?.helpText).toContain("takes 1 to 10. Blank leaves it at the model's own 2.");
  });

  it('brings a value saved for another model into range', async () => {
    const body = await postedBody({ model: 'dreamshaper-xl', profileParameters: { num_inference_steps: 28, guidance_scale: '15' } });
    expect(body).toMatchObject({ steps: 12, CFGScale: 10 });
  });

  it("sends the host's own steps and guidance under those names too, and nothing when both are blank", async () => {
    expect(await postedBody({ model: 'rev-animated', steps: 12, guidanceScale: 4 })).toMatchObject({ steps: 12, CFGScale: 4 });
    const blank = await postedBody({ model: 'rev-animated', profileParameters: { num_inference_steps: '', guidance_scale: null } });
    for (const key of ['steps', 'CFGScale', 'num_inference_steps', 'guidance_scale']) expect(blank).not.toHaveProperty(key);
  });

  it('uses the documented name for a setting the listing states', async () => {
    await listModels([
      { id: 'dreamshaper-xl', supported_parameters: { num_inference_steps: { min: 2, max: 8 }, guidance_scale: true } },
    ]);
    const body = await postedBody({ model: 'dreamshaper-xl', profileParameters: { num_inference_steps: 28, guidance_scale: 15 } });
    expect(body).toMatchObject({ num_inference_steps: 8, guidance_scale: 10 });
    expect(body).not.toHaveProperty('steps');
    expect(body).not.toHaveProperty('CFGScale');
  });
});

describe('what happens to a saved value', () => {
  const saved = { num_inference_steps: 28, guidance_scale: 3.5 };

  it('sends it to a model that has the setting', async () => {
    expect(await postedBody({ model: 'hidream', profileParameters: saved })).toMatchObject(saved);
  });

  it('sends it to a model only the listing names', async () => {
    await listModels([{ id: 'novelty/engraver', supported_parameters: { num_inference_steps: { min: 3, max: 33 } } }]);
    const body = await postedBody({ model: 'novelty/engraver', profileParameters: saved });
    expect(body.num_inference_steps).toBe(28);
    expect(body).not.toHaveProperty('guidance_scale');
  });

  it.each(['flux-2-klein-4b', 'flux-2-dev-lora', 'gpt-image-2'])('does not send it to %s', async (model) => {
    const body = await postedBody({ model, profileParameters: { ...saved, steps: 9 }, steps: 12, guidanceScale: 7 });
    for (const key of ['num_inference_steps', 'guidance_scale', 'steps']) expect(body).not.toHaveProperty(key);
  });

  it.each([
    ['above the range', 'flux-schnell', { num_inference_steps: 50, guidance_scale: 15 }, { num_inference_steps: 10, guidance_scale: 5 }],
    ['below the range', 'hidream', { num_inference_steps: 4, guidance_scale: 0 }, { num_inference_steps: 10, guidance_scale: 1 }],
    ['kept as text', 'flux-schnell', { num_inference_steps: '28', guidance_scale: '3.5' }, { num_inference_steps: 10, guidance_scale: 3.5 }],
  ])('sends the nearest value the model takes for one %s', async (_case, model, profileParameters, sent) => {
    const before = { ...profileParameters };
    expect(await postedBody({ model, profileParameters })).toMatchObject(sent);
    expect(profileParameters).toEqual(before);
  });

  it("brings the host's own values into range, and leaves a side the listing does not bound alone", async () => {
    await listModels([{ id: 'novelty/engraver', supported_parameters: { num_inference_steps: { max: 33 }, guidance_scale: true } }]);
    expect(await postedBody({ model: 'novelty/engraver', steps: 90, guidanceScale: 40 })).toMatchObject({ num_inference_steps: 33, guidance_scale: 40 });
    expect(await postedBody({ model: 'novelty/engraver', steps: 1 })).toMatchObject({ num_inference_steps: 1 });
  });

  it("falls back to the host's own steps and guidance when the option is blank", async () => {
    const body = await postedBody({ model: 'hidream', steps: 12, guidanceScale: 7, profileParameters: { num_inference_steps: '', guidance_scale: 2 } });
    expect(body).toMatchObject({ num_inference_steps: 12, guidance_scale: 2 });
  });
});

describe('a model listed as taking LoRAs in a format the plugin does not know', () => {
  const notice = (model: string) => getNanoGPTImageOptionsSchema(model).groups.find((group) => group.title === 'LoRA Adapters');

  it('says that none are sent, and says nothing of the kind for a model it knows', async () => {
    await listModels([
      { id: 'novelty/engraver-lora', tags: ['lora'] },
      { id: 'krea/v3/lora', tags: ['lora'] },
      { id: 'hidream', tags: ['text-to-image'] },
    ]);
    expect(notice('novelty/engraver-lora')?.helpText).toContain('none will be sent');
    expect(notice('krea/v3/lora')).toBeUndefined();
    expect(notice('hidream')).toBeUndefined();
  });
});
