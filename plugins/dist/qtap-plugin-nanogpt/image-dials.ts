/**
 * Which NanoGPT image models take an inference step count and a guidance scale.
 *
 * NanoGPT documents `num_inference_steps` and `guidance_scale` as
 * "model-specific" (docs.nano-gpt.com, Image Generation) and answers a model
 * that has neither with an ordinary picture, so a value sent there does nothing
 * and nobody is told (#1142). Two sources say which models have them:
 *
 *   1. the model's entry in the detailed listing, which gives a range and a
 *      default, and wins wherever it speaks;
 *   2. {@link STUDIO_DIALS}, for the rest.
 *
 * A model in neither has no such setting: the form does not offer one, and a
 * value the profile keeps from an earlier model is not sent.
 *
 * Most models take the two under the documented names. The older SDXL and
 * Illustrious set, and two Flux 1 models, take `steps` and `CFGScale` in the
 * studio instead, and one takes `steps` and `cfg_scale` (#1149). The profile and
 * its form keep one pair of keys for all of them, the documented ones, and
 * {@link ImageDial.field} is the name a model's value is sent under.
 *
 * The API documentation names neither `steps` nor `CFGScale`. They rest on the
 * studio alone, like the LoRA fields: its "API Request" dialog puts a model's
 * settings, unrenamed, in the body of `POST /api/v1/images/generations`. Paid
 * pictures on 2026-12-27, two per check at one seed, showed the API reading
 * `steps` (`dreamshaper-xl`, `runware:106@1`, `SDXL-ArliMix-v1`), `CFGScale`
 * (`fluently-xl`, `runware:106@1`), `num_inference_steps` (`flux-schnell`) and
 * `guidance_scale` (`hidream`), ignoring `num_inference_steps` on
 * `flux-2-klein-4b`, and giving `dreamshaper-xl` the table's values when both
 * are left out. `cfg_scale` on `SDXL-ArliMix-v1` was not tested (the model was
 * busy), and `juggernaut-lightning-flux` varies too much at one seed to tell 4
 * steps from 8. The other entries rest on the studio. A model for which the
 * studio only sends a fixed step count (`flux-lightning`,
 * `sd3_base_medium.safetensors`, Ideogram 2) shows no such setting there and is
 * offered none here.
 *
 * @module qtap-plugin-nanogpt/image-dials
 */

import type { ImageGenParams } from '@quilltap/plugin-sdk';

/** What NanoGPT states about one setting; a bound it does not state is absent. */
export interface ImageDial {
  min?: number;
  max?: number;
  default?: number;
  /** The request field the model takes it under; absent for the documented name. */
  field?: string;
}

/** A listing entry's value for a setting: its bounds, or a bare `true`. */
export type CatalogDial = Omit<ImageDial, 'field'> | boolean;

export interface ImageDials {
  steps?: ImageDial;
  guidance?: ImageDial;
}

/** A value brought into the model's range on its way out, under the request field it went to. */
export interface FittedDial {
  key: string;
  saved: unknown;
  sent: unknown;
}

const dial = (min: number, max: number, preset: number): ImageDial => ({ min, max, default: preset });

/** A pair of settings the studio sends as `steps` and, unless named otherwise, `CFGScale`. */
const underStudioNames = (steps: ImageDial, guidance: ImageDial, guidanceField = 'CFGScale'): ImageDials => ({
  steps: { ...steps, field: 'steps' },
  guidance: { ...guidance, field: guidanceField },
});

/**
 * The models whose settings in NanoGPT's web studio (nano-gpt.com/media) have a
 * step count or a guidance scale, with the studio's ranges and the values it
 * starts at. Read from the studio's public scripts on 2026-12-26 and compared
 * with the whole public listing the same day. Each id is listed whole: `hidream`
 * has both and `hidream-o1-image` has neither. The studio has a second default on
 * the slider itself, which differs from the starting value for five models
 * (`juggernaut-lightning-flux` starts at 4 steps, not 8); the starting value is
 * the one it sends for a setting nobody touched, so it is the one here.
 */
const STUDIO_DIALS: Record<string, ImageDials> = {
  hidream: { steps: dial(10, 50, 50), guidance: dial(1, 15, 5) },
  'hidream-i1-fast': { steps: dial(10, 50, 16), guidance: dial(1, 15, 1) },
  'hidream-e1-1': { steps: dial(1, 50, 50), guidance: dial(0, 20, 3.5) },
  'flux-lora': { steps: dial(1, 50, 28), guidance: dial(1, 20, 7) },
  'flux-lora/inpainting': { steps: dial(1, 50, 28), guidance: dial(0, 35, 3.5) },
  'flux-realism': { steps: dial(10, 50, 28), guidance: dial(1, 20, 7.5) },
  'flux-dev-image-to-image': { steps: dial(10, 50, 40), guidance: dial(1, 12, 3.5) },
  'flux-schnell': { steps: dial(1, 10, 4), guidance: dial(0, 5, 0) },
  'flux-kontext': { guidance: dial(1, 12, 3.5) },
  'juggernaut-z': { steps: dial(1, 50, 28), guidance: dial(0, 20, 3.5) },
  'juggernaut-pro-flux': { steps: dial(10, 50, 30), guidance: dial(1, 15, 2.5) },
  'juggernaut-lightning-flux': { steps: dial(1, 10, 4), guidance: dial(0.5, 5, 1) },
  'stable-diffusion-v35-large': { steps: dial(1, 50, 28), guidance: dial(1, 20, 3.5) },
  'stable-diffusion-v35-large/turbo': { steps: dial(1, 12, 4), guidance: dial(0, 20, 0) },
  'qwen-image': { steps: dial(2, 50, 30), guidance: dial(1, 20, 2.5) },
  'z-image-turbo': { steps: dial(1, 12, 9), guidance: dial(0, 20, 0) },
  'ernie-image': { steps: dial(1, 100, 50), guidance: dial(1, 20, 5) },
  'ernie-image/turbo': { steps: dial(1, 20, 8), guidance: dial(1, 20, 1) },
  'boogu-image': { steps: dial(20, 50, 30), guidance: dial(1, 8, 4) },
  'boogu-image/edit': { steps: dial(20, 50, 30), guidance: dial(1, 8, 4) },
  'sensenova-u1-infographic': { steps: dial(10, 100, 50), guidance: dial(1, 10, 4) },
  'seedream-v3': { guidance: dial(1, 10, 2.5) },
  'speridlabs/iris-z': { steps: dial(1, 50, 50), guidance: dial(1, 20, 3.5) },
  'speridlabs/iris-z/small': { steps: dial(1, 50, 50), guidance: dial(1, 20, 4) },
  // The listing names both for this one; it is here for a cold catalog.
  'moss-image': { steps: dial(1, 100, 50), guidance: dial(0, 10, 3) },

  // ---- sent as `steps` and `CFGScale` (one as `cfg_scale`) ---------------
  'runware:106@1': underStudioNames(dial(1, 50, 28), dial(1, 10, 2.5)),
  'runware:107@1': underStudioNames(dial(1, 50, 28), dial(1, 10, 2.5)),
  'fluently-xl': underStudioNames(dial(1, 50, 20), dial(1, 50, 7.5)),
  'rev-animated': underStudioNames(dial(1, 50, 20), dial(1, 50, 7)),
  proteus: underStudioNames(dial(10, 50, 20), dial(1, 15, 7.5)),
  'dreamshaper-xl': underStudioNames(dial(1, 12, 6), dial(1, 10, 2)),
  'dreamshaper-v1': underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  boltning: underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  'stoiqo-new-reality': underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  pixelwave: underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  'atomix-xl': underStudioNames(dial(1, 12, 12), dial(1, 15, 7.5)),
  'cyberrealistic-pony-v9': underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  'cyberrealistic-xl': underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  'crystal-clear-xlightning': underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  '2dn-pony-v2': underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  'miusmius-xl': underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  'aniflatmix-anime': underStudioNames(dial(1, 12, 12), dial(1, 15, 7.5)),
  'animagine-xl-31': underStudioNames(dial(1, 50, 28), dial(1, 15, 7)),
  'aniflatmix-anime-sfwnsfw': underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  'infinite-illustrious': underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  'stable-diffusion-xl-turbo': underStudioNames(dial(1, 50, 4), dial(1, 15, 1)),
  'hassaku-hentai': underStudioNames(dial(1, 12, 12), dial(1, 15, 7.5)),
  'nsfw-gen-illustrious': underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  'artiwaifu-diffusion': underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  'wai-illustrious-sdxl': underStudioNames(dial(1, 50, 20), dial(1, 15, 7.5)),
  'crystal-clear-xl': underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  'realpony-xl': underStudioNames(dial(1, 50, 20), dial(1, 15, 7)),
  'custom-civitai': underStudioNames(dial(1, 60, 20), dial(1, 15, 7.5)),
  'persona:376130@2456367': underStudioNames(dial(1, 50, 30), dial(1, 15, 6)),
  'SDXL-ArliMix-v1': underStudioNames(dial(1, 100, 30), dial(1, 20, 7), 'cfg_scale'),
};

/**
 * The listing's word on a setting, else the table's; `false` in the listing is a
 * "no". The listing speaks of a setting by its documented name, so that is the
 * name it is then sent under.
 */
function settle(listed: CatalogDial | null | undefined, known: ImageDial | undefined): ImageDial | undefined {
  if (listed === false) return undefined;
  if (listed === true) return { ...known, field: undefined };
  return listed ?? known;
}

/** The settings `model` has, from its listing entry's parameters and the table. */
export function imageDials(
  model: string | undefined,
  listed: { num_inference_steps?: CatalogDial; guidance_scale?: CatalogDial } | undefined,
): ImageDials {
  if (!model) return {};
  const known = Object.hasOwn(STUDIO_DIALS, model) ? STUDIO_DIALS[model] : undefined;
  return {
    steps: settle(listed?.num_inference_steps, known?.steps),
    guidance: settle(listed?.guidance_scale, known?.guidance),
  };
}

/** A value as a number inside the dial's stated bounds; anything else as it is. */
function fitDial(value: unknown, { min, max }: ImageDial): unknown {
  const wanted = typeof value === 'string' ? Number(value) : value;
  if (typeof wanted !== 'number' || !Number.isFinite(wanted)) return value;
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, wanted));
}

/**
 * Put the steps and guidance on a request body, for a model that has them. The
 * profile's own option (under the documented name) outranks the host's `steps`
 * and `guidanceScale`, and goes out under the name the model takes. A value
 * outside the range the model states, usually one saved for another model, is
 * sent as the nearest the model takes. Returns the request fields written, those
 * changed to fit, and the options left out because the model has no such setting.
 */
export function applyImageDials(
  body: Record<string, unknown>,
  dials: ImageDials,
  params: Pick<ImageGenParams, 'steps' | 'guidanceScale' | 'profileParameters'>,
): { keys: string[]; dropped: string[]; fitted: FittedDial[] } {
  const keys: string[] = [];
  const dropped: string[] = [];
  const fitted: FittedDial[] = [];
  const put = (key: string, offered: ImageDial | undefined, hostValue: number | undefined) => {
    const saved = params.profileParameters?.[key];
    // A blank string is how the options panel spells "unset".
    const value = saved === undefined || saved === null || saved === '' ? hostValue : saved;
    if (value === undefined) return;
    if (!offered) {
      dropped.push(key);
      return;
    }
    const sent = fitDial(value, offered);
    const field = offered.field ?? key;
    if (sent !== value && sent !== Number(value)) fitted.push({ key: field, saved: value, sent });
    body[field] = sent;
    keys.push(field);
  };
  put('num_inference_steps', dials.steps, params.steps);
  put('guidance_scale', dials.guidance, params.guidanceScale);
  return { keys, dropped, fitted };
}
