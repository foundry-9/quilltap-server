/**
 * NanoGPT LoRA dialects and per-model image options.
 *
 * NanoGPT's image route takes **flat, model-specific body keys** alongside the
 * common OpenAI-compatible fields — the same class as the documented
 * `guidance_scale` / `num_inference_steps` (see `image-dials.ts`) / `strength` /
 * `seed` controls. LoRAs ride that channel, and three different families spell them
 * three different ways:
 *
 *   - `indexed`  — `lora_url_1`/`lora_scale_1` … up to 3 or 4 pairs
 *                  (the Flux 2 / Klein / Z-Image / Krea / Qwen Image 2.1 /
 *                  Anima / MOSS / P-H3 / MiniMax H3 set)
 *   - `weights`  — a single `lora_weights` + `lora_scale`, plus an optional
 *                  `hf_api_token` for private or gated HuggingFace weights
 *                  (the pruna p-image set)
 *   - `url`      — a single `lora_url` + `lora_strength`, plus an optional
 *                  `lora_preset` (the fal-hosted flux-lora set)
 *
 * The detailed model listing does not settle this. Most LoRA models carry only
 * a `lora` *tag*, which says a model takes adapters but never which spelling it
 * wants. The MiniMax H3 pair carry no tag but do name their fields, in
 * `supported_parameters.loras`. The FLUX.3 Klein models have neither, and
 * mention adapters only in their description. Hence a static family table
 * here, matched longest-prefix-first. A LoRA model
 * this table does not know declares **no** LoRA support, so the profile editor
 * says the adapters cannot be sent instead of offering rows that go nowhere
 * (#1128): guessing a dialect would post a body the model silently ignores,
 * which is the one failure mode nobody can see. The catalog fetch logs a
 * warning naming any model with the tag or the field that is missing here.
 *
 * **Where the fields come from.** NanoGPT publishes them in its web studio
 * (nano-gpt.com/media). Its settings table gives, for each model, the LoRA
 * fields, the strength's range and what a source may be. Its "API Request"
 * dialog shows the request the settings make: `POST /api/v1/images/generations`
 * with the model's public id and those same fields in the body. Both were read
 * from the studio's public scripts on 2026-12-26, and compared with every model
 * in the public listing that has LoRA fields there, for each family below that
 * is not `retired` (#1143, #1149). The API documentation names no
 * LoRA field. On 2026-12-27 the API was sent a link that cannot be fetched and
 * a made-up `owner/model-name` for one model of each family that is not
 * `retired`. It refused every one without a charge, so it reads the fields.
 * Qwen Image 2.1, Krea 3, Anima, MOSS Image, P-H3, FLUX.3 Klein and MiniMax H3
 * turned the name down as not an HTTPS file link, which is the links-only rule
 * below. Flux 2 Klein, Flux 2 Klein Base, Krea V2 Turbo and the `weights` and
 * `url` families failed on the name only when fetching it. A dead link comes back
 * as a 400 that speaks of "input images". Qwen Image 2.1 was also given a real
 * adapter: at one seed, strength 0 twice made the same file and strength 1 a
 * different picture. No other family has had a picture made with one. The studio gives the `weights` pair
 * no strength range, and calls the source of the `weights` and `url` families
 * only a URL; their ranges and the HuggingFace `owner/model-name` source are
 * older than this reading. The listing agrees where it says
 * anything: `supported_parameters.loras.url_fields` for MiniMax H3, and "up to
 * three" at "strengths from 0 to 4" in the descriptions of Krea 3, P-H3 and
 * FLUX.3 Klein.
 *
 * To add a model, have its fields from one of those places, from the API
 * documentation, or from a picture made with an adapter that shows. Until then
 * its profile says that the adapters cannot be sent ({@link listsLoras}).
 *
 * @module qtap-plugin-nanogpt/image-loras
 */

import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';
import type { ImageLoraSpec, ImageLoraSupport } from '@quilltap/plugin-sdk';

const logger = createPluginLogger('qtap-plugin-nanogpt');

/** How a model family spells its LoRA fields on the wire. */
export type NanoGPTLoraDialect = 'indexed' | 'weights' | 'url';

export interface NanoGPTLoraFamily {
  /** Model-id prefix; the longest matching prefix wins. */
  prefix: string;
  /** The entry is for the one model whose id is `prefix`: NanoGPT names no LoRA field for the longer ids. */
  exact?: true;
  dialect: NanoGPTLoraDialect;
  support: ImageLoraSupport;
  /**
   * NanoGPT's catalog no longer lists the family's ids. It is kept for the
   * profiles that name one, and is not offered to a new one.
   */
  retired?: true;
}

/**
 * The indexed families: `lora_scale_N` runs 0.0–4.0, default 1,
 * step 0.1. The Flux 2 dev LoRA pair takes four adapters; everything else in
 * the family takes three.
 */
const INDEXED_SCALE = { min: 0, max: 4, default: 1, step: 0.1 } as const;

/** Three adapters, each a HuggingFace `owner/model-name` or a link to the weights file. */
const THREE_FROM_ANYWHERE: Pick<NanoGPTLoraFamily, 'dialect' | 'support'> = {
  dialect: 'indexed',
  support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
};

/** Three adapters, each an `https://` link to the weights file and nothing else. */
const THREE_BY_URL: Pick<NanoGPTLoraFamily, 'dialect' | 'support'> = {
  dialect: 'indexed',
  support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url'] },
};

/**
 * The family table, in no particular order — {@link matchLoraFamily} sorts by
 * prefix length so the more specific entry always wins (`flux-2-dev-lora`
 * covers `flux-2-dev-lora-image-to-image` only because the latter is not
 * listed separately; when both are listed, the longer one is chosen).
 */
export const NANOGPT_LORA_FAMILIES: NanoGPTLoraFamily[] = [
  // ---- indexed: lora_url_N / lora_scale_N ---------------------------------
  {
    prefix: 'flux-2-dev-lora',
    dialect: 'indexed',
    support: { maxLoras: 4, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
  },
  {
    prefix: 'flux-2-klein-4b',
    dialect: 'indexed',
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
  },
  {
    prefix: 'flux-2-klein-9b',
    dialect: 'indexed',
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
  },
  {
    prefix: 'wavespeed-ai/flux-2-klein-base-4b',
    dialect: 'indexed',
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
    retired: true,
  },
  {
    prefix: 'wavespeed-ai/flux-2-klein-base-9b',
    dialect: 'indexed',
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
    retired: true,
  },
  {
    prefix: 'z-image-turbo-lora',
    dialect: 'indexed',
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
  },
  {
    prefix: 'wavespeed-ai/krea-v2/turbo-lora',
    dialect: 'indexed',
    support: { maxLoras: 3, scale: INDEXED_SCALE, sourceKinds: ['url', 'hf-repo'] },
    retired: true,
  },
  { prefix: 'flux-2-klein-base-4b/text-to-image-lora', ...THREE_FROM_ANYWHERE },
  { prefix: 'flux-2-klein-base-4b/edit-lora', ...THREE_FROM_ANYWHERE },
  { prefix: 'flux-2-klein-base-9b/text-to-image-lora', ...THREE_FROM_ANYWHERE },
  { prefix: 'flux-2-klein-base-9b/edit-lora', ...THREE_FROM_ANYWHERE },
  { prefix: 'krea-v2/turbo-lora', ...THREE_FROM_ANYWHERE },
  { prefix: 'minimax-h3/text-to-image', ...THREE_BY_URL },
  { prefix: 'minimax-h3/image-edit', ...THREE_BY_URL },
  { prefix: 'krea/v3/lora', ...THREE_BY_URL },
  { prefix: 'qwen-image-2.1/text-to-image-lora', ...THREE_BY_URL },
  { prefix: 'qwen-image-2.1/edit-lora', ...THREE_BY_URL },
  { prefix: 'anima/text-to-image-lora', ...THREE_BY_URL },
  { prefix: 'moss-image/text-to-image-lora', ...THREE_BY_URL },
  { prefix: 'p-h3-image', ...THREE_BY_URL },
  { prefix: 'blackforestlabs/flux-3/klein/text-to-image', ...THREE_BY_URL },
  { prefix: 'blackforestlabs/flux-3/klein/edit-image', ...THREE_BY_URL },
  { prefix: 'blackforestlabs/flux-3/klein/base/text-to-image', ...THREE_BY_URL },
  { prefix: 'blackforestlabs/flux-3/klein/base/edit-image', ...THREE_BY_URL },

  // ---- weights: lora_weights / lora_scale / hf_api_token ------------------
  {
    prefix: 'pruna-ai/p-image/text-to-image-lora',
    dialect: 'weights',
    support: {
      maxLoras: 1,
      scale: { min: 0, max: 4, default: 0.5, step: 0.05 },
      sourceKinds: ['url', 'hf-repo'],
      supportsPrivateWeightsToken: true,
    },
  },
  {
    prefix: 'pruna-ai/p-image/edit-lora',
    dialect: 'weights',
    support: {
      maxLoras: 1,
      scale: { min: 0, max: 4, default: 1, step: 0.05 },
      sourceKinds: ['url', 'hf-repo'],
      supportsPrivateWeightsToken: true,
    },
  },

  // ---- url: lora_url / lora_strength / lora_preset ------------------------
  {
    prefix: 'flux-lora',
    // `flux-lora/inpainting` has no LoRA field in NanoGPT's own studio, only a
    // description that mentions adapters.
    exact: true,
    dialect: 'url',
    support: {
      maxLoras: 1,
      // fal's lora_strength floor is 0.1, not 0 — a zero would be rejected
      // rather than read as "no adapter".
      scale: { min: 0.1, max: 4, default: 1, step: 0.05 },
      sourceKinds: ['url', 'hf-repo'],
    },
  },
];

/**
 * The family whose dialect applies to `model` — exact prefix match, longest
 * first, so `wavespeed-ai/flux-2-klein-base-4b/edit-lora` lands on its own base
 * entry rather than on some shorter neighbour. An `exact` entry takes no longer
 * id, so `flux-lora/inpainting` has none.
 */
export function matchLoraFamily(model: string | undefined): NanoGPTLoraFamily | undefined {
  if (!model) return undefined;
  return NANOGPT_LORA_FAMILIES
    .filter((family) => model === family.prefix || (!family.exact && model.startsWith(family.prefix)))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
}

/**
 * Whether NanoGPT's listing says the model takes adapters: by a tag on most
 * models and by a field on others.
 */
export function listsLoras(
  entry: { tags?: string[]; supported_parameters?: { loras?: unknown } } | undefined,
): boolean {
  return Boolean(entry?.tags?.includes('lora') || entry?.supported_parameters?.loras);
}

/**
 * The `profileParameters` keys this plugin forwards to NanoGPT, and nothing
 * else. The host hands over the profile's whole residual bag on purpose —
 * deciding what reaches the wire is the plugin's job, and an allow-list is the
 * only version of that decision that cannot leak a stray key into someone's
 * bill. `num_inference_steps` and `guidance_scale` are not here: they go only
 * to a model that has them (`applyImageDials` in `image-dials.ts`).
 */
export const NANOGPT_PASSTHROUGH_KEYS: readonly string[] = ['strength'];

/**
 * The two LoRA-adjacent keys deliberately *absent* from the list above.
 *
 * `hf_api_token` is a credential: it goes on the wire only when a `weights`
 * family model is actually loading gated weights, never broadcast to whatever
 * model the profile happens to point at. `lora_preset` means something only to
 * the fal-hosted `url` family. Both are attached inside {@link applyLoras},
 * where the dialect is known.
 */
export const NANOGPT_LORA_SCOPED_KEYS: readonly string[] = ['hf_api_token', 'lora_preset'];

/**
 * Copy the allow-listed profile parameters onto a request body, skipping
 * blanks (an empty string is how the options panel spells "unset"). Returns
 * the keys it actually attached, for the debug log.
 */
export function applyPassthroughParameters(
  body: Record<string, unknown>,
  profileParameters: Record<string, unknown> | undefined,
): string[] {
  if (!profileParameters) return [];

  const attached: string[] = [];
  for (const key of NANOGPT_PASSTHROUGH_KEYS) {
    const value = profileParameters[key];
    if (value === undefined || value === null || value === '') continue;
    body[key] = value;
    attached.push(key);
  }
  return attached;
}

export interface AppliedLoras {
  /** Wire keys written onto the body. */
  keys: string[];
  /** Sources that did not fit the model's cap, named for the log. */
  dropped: string[];
  /**
   * The family that decided the spelling, or null when none is known. A known
   * family reports its dialect even when it wrote no keys, since "nothing was
   * configured" and "nothing could be spelled" are different diagnoses.
   */
  dialect: NanoGPTLoraDialect | null;
}

/**
 * Translate the host's canonical `loras` list — and the two LoRA-scoped
 * profile parameters that travel beside it — into NanoGPT's wire dialect for
 * `model`, mutating `body`.
 *
 * The host has already capped the list against whatever `loraSupport` this
 * plugin declared for the model, and strips it entirely for a model whose
 * family this table does not know, so neither should reach here. If one does,
 * the unknown family drops the whole list loudly rather than posting a body
 * the model will ignore.
 *
 * **An empty adapter list is not an early exit.** `lora_preset` names a style
 * the host already hosts and is valid on its own, so it is applied whenever
 * the family is known — the alternative, and the original shape of bug 110,
 * was to discard a configured preset in silence because no adapter happened
 * to sit next to it. `hf_api_token` keeps the opposite rule for the opposite
 * reason: it authorises the fetch of caller-supplied weights, so with no
 * weights there is nothing for it to authorise, and a credential with no
 * errand should not go on the wire.
 */
export function applyLoras(
  body: Record<string, unknown>,
  model: string,
  loras: ImageLoraSpec[] | undefined,
  profileParameters: Record<string, unknown> | undefined,
): AppliedLoras {
  const family = matchLoraFamily(model);
  const requested = loras ?? [];

  // An unknown family has no spelling for anything — adapters or preset — so
  // it writes nothing at all. Guessing posts a body the model silently
  // ignores, which is the one failure mode nobody can see.
  if (!family) {
    if (requested.length > 0) {
      logger.warn('LoRA family unknown for this model; dropping the adapters rather than guessing a dialect', {
        context: 'NanoGPTImageProvider.applyLoras',
        model,
        dropped: requested.map((l) => l.source),
      });
      return { keys: [], dropped: requested.map((l) => l.source), dialect: null };
    }
    return { keys: [], dropped: [], dialect: null };
  }

  const max = family.support.maxLoras;
  const kept = requested.slice(0, max);
  const dropped = requested.slice(max).map((l) => l.source);
  if (dropped.length > 0) {
    logger.warn('Capping the LoRA list to this model\'s limit', {
      context: 'NanoGPTImageProvider.applyLoras',
      model,
      dialect: family.dialect,
      maxLoras: max,
      kept: kept.map((l) => l.source),
      dropped,
    });
  }

  const keys: string[] = [];

  if (family.dialect === 'indexed') {
    kept.forEach((lora, index) => {
      const urlKey = `lora_url_${index + 1}`;
      body[urlKey] = lora.source;
      keys.push(urlKey);
      if (lora.scale !== undefined) {
        const scaleKey = `lora_scale_${index + 1}`;
        body[scaleKey] = lora.scale;
        keys.push(scaleKey);
      }
    });
  } else if (family.dialect === 'weights') {
    if (kept.length > 0) {
      body.lora_weights = kept[0].source;
      keys.push('lora_weights');
      if (kept[0].scale !== undefined) {
        body.lora_scale = kept[0].scale;
        keys.push('lora_scale');
      }
      // Private / gated HuggingFace weights need a token, which rides the
      // options panel as an ordinary parameter rather than living on the LoRA
      // row — one token serves whatever weights the profile points at. It
      // stays gated on there being weights: it is a credential for *fetching
      // them*, and means nothing without a source to fetch. Unlike the preset
      // below, an unsent token is not a silent loss — there is nothing it
      // could have authorised.
      const token = profileParameters?.hf_api_token;
      if (typeof token === 'string' && token.length > 0) {
        body.hf_api_token = token;
        keys.push('hf_api_token');
      }
    }
  } else {
    if (kept.length > 0) {
      body.lora_url = kept[0].source;
      keys.push('lora_url');
      if (kept[0].scale !== undefined) {
        body.lora_strength = kept[0].scale;
        keys.push('lora_strength');
      }
    }
    // A preset is a named style the *host* offers, not an adapter the caller
    // supplies, so it stands on its own — with or without a LoRA row beside
    // it. Gating it on the adapter list is how bug 110 discarded a configured
    // preset in silence: the request succeeded, and the only evidence that
    // anything was dropped was a plain image.
    const preset = profileParameters?.lora_preset;
    if (typeof preset === 'string' && preset.length > 0) {
      body.lora_preset = preset;
      keys.push('lora_preset');
    }
  }

  return { keys, dropped, dialect: family.dialect };
}

/**
 * What to add to a failed request's message when the failure may be an adapter
 * NanoGPT could not fetch, or null when there is nothing to add.
 *
 * NanoGPT answers an unreachable adapter with the 400 or 422 it gives a bad
 * prompt or a bad input picture ("One or more input images could not be
 * processed", "Image generation failed. Please try a different prompt or
 * image"), seen on 2026-12-27 for a link that cannot be fetched and for a
 * repository that does not exist (#1149). The hint is added only when the
 * request carried an adapter and the answer does not already speak of one.
 */
export function adapterFailureHint(error: unknown, loraKeys: readonly string[]): string | null {
  const status = (error as { status?: unknown } | null)?.status;
  if (status !== 400 && status !== 422) return null;
  if (!loraKeys.some((key) => /^lora_(url|weights)/.test(key))) return null;
  const message = error instanceof Error ? error.message : String(error);
  if (/lora/i.test(message)) return null;
  return ADAPTER_FAILURE_HINT;
}

export const ADAPTER_FAILURE_HINT =
  'This request carried a LoRA adapter, and NanoGPT gives this very answer when it cannot fetch one. Pray check that each adapter is a public, direct link to its weights file (or a public repository, where the model takes one) before blaming the prompt.';
