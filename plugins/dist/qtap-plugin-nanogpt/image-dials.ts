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
 * Many older models (the SDXL and Illustrious set) have `steps` and `CFGScale`
 * in the studio instead. The image API documentation names neither, so they are
 * not offered here.
 *
 * @module qtap-plugin-nanogpt/image-dials
 */

import type { ImageGenParams } from '@quilltap/plugin-sdk';

/** What NanoGPT states about one setting; a bound it does not state is absent. */
export interface ImageDial {
  min?: number;
  max?: number;
  default?: number;
}

/** A listing entry's value for a setting: its bounds, or a bare `true`. */
export type CatalogDial = ImageDial | boolean;

export interface ImageDials {
  steps?: ImageDial;
  guidance?: ImageDial;
}

/** A value brought into the model's range on its way out. */
export interface FittedDial {
  key: string;
  saved: unknown;
  sent: unknown;
}

const dial = (min: number, max: number, preset: number): ImageDial => ({ min, max, default: preset });

/**
 * The models whose settings in NanoGPT's web studio (nano-gpt.com/media) have
 * the two fields, with the studio's ranges and defaults. Read from the studio's
 * public scripts on 2026-12-26. Each id is listed whole: `hidream` has both and
 * `hidream-o1-image` has neither.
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
  'juggernaut-lightning-flux': { steps: dial(1, 10, 8), guidance: dial(0.5, 5, 1) },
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
};

/** The listing's word on a setting, else the table's; `false` in the listing is a "no". */
function settle(listed: CatalogDial | null | undefined, known: ImageDial | undefined): ImageDial | undefined {
  if (listed === false) return undefined;
  if (listed === true) return known ?? {};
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
 * profile's own option (under the wire name) outranks the host's `steps` and
 * `guidanceScale`. A value outside the range the model states, usually one saved
 * for another model, is sent as the nearest the model takes. Returns the wire
 * names written, those changed to fit, and those left out because the model has
 * no such setting.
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
    if (sent !== value && sent !== Number(value)) fitted.push({ key, saved: value, sent });
    body[key] = sent;
    keys.push(key);
  };
  put('num_inference_steps', dials.steps, params.steps);
  put('guidance_scale', dials.guidance, params.guidanceScale);
  return { keys, dropped, fitted };
}
