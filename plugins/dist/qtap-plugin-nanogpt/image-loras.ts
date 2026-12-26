/**
 * NanoGPT LoRA dialects and per-model image options.
 *
 * NanoGPT's image route takes **flat, model-specific body keys** alongside the
 * common OpenAI-compatible fields — the same passthrough class as the
 * documented `guidance_scale` / `num_inference_steps` / `strength` / `seed`
 * controls. LoRAs ride that channel, and three different families spell them
 * three different ways:
 *
 *   - `indexed`  — `lora_url_1`/`lora_scale_1` … up to 3 or 4 pairs
 *                  (the Flux 2 / Klein / Z-Image / Krea / MiniMax H3 set,
 *                  most of it wavespeed-hosted)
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
 * The models of {@link UNCONFIRMED_LORA_MODELS} take adapters by NanoGPT's own
 * account, and their spelling is only inferred: NanoGPT's web studio posts the
 * `indexed` fields for them (or for the ids they were renamed from), and neither
 * the documentation nor the listing names any. They are sent no LoRA field, and
 * the profile says why ({@link loraFormatUnconfirmed}).
 *
 * To add a model, or to move one from that list to the table, have its fields
 * from its `supported_parameters.loras`, from the API documentation, or from a
 * picture made with an adapter that shows.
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
  dialect: NanoGPTLoraDialect;
  support: ImageLoraSupport;
  /** NanoGPT names the family's source fields and not the one for the strength, so none is sent. */
  strengthFieldUnnamed?: true;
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

/**
 * The MiniMax H3 pair, as their `supported_parameters.loras` has it: three HTTPS
 * URLs. It says that an adapter has a strength and not what its field is called.
 */
const MINIMAX_H3: Pick<NanoGPTLoraFamily, 'dialect' | 'support' | 'strengthFieldUnnamed'> = {
  dialect: 'indexed',
  support: { maxLoras: 3, scale: { min: 1, max: 1, default: 1 }, sourceKinds: ['url'] },
  strengthFieldUnnamed: true,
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
  { prefix: 'minimax-h3/text-to-image', ...MINIMAX_H3 },
  { prefix: 'minimax-h3/image-edit', ...MINIMAX_H3 },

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
    dialect: 'url',
    support: {
      maxLoras: 1,
      // fal's lora_strength floor is 0.1, not 0 — a zero would be rejected
      // rather than read as "no adapter".
      scale: { min: 0.1, max: 4, default: 1, step: 0.1 },
      sourceKinds: ['url', 'hf-repo'],
    },
  },
];

/**
 * The family whose dialect applies to `model` — exact prefix match, longest
 * first, so `flux-lora/inpainting` lands on `flux-lora` and
 * `wavespeed-ai/flux-2-klein-base-4b/edit-lora` lands on its own base entry
 * rather than on some shorter neighbour.
 */
export function matchLoraFamily(model: string | undefined): NanoGPTLoraFamily | undefined {
  if (!model) return undefined;
  return NANOGPT_LORA_FAMILIES
    .filter((family) => model === family.prefix || model.startsWith(family.prefix))
    .sort((a, b) => b.prefix.length - a.prefix.length)[0];
}

/**
 * Models NanoGPT says take adapters, whose request format is not confirmed. Each
 * id is listed whole: the plain `qwen-image-2.1/text-to-image` and
 * `anima/text-to-image` beside them take none. The Flux 2 Klein Base and Krea V2
 * ids are the `wavespeed-ai/` ones of the table under the names they have now.
 */
export const UNCONFIRMED_LORA_MODELS: readonly string[] = [
  'flux-2-klein-base-4b/text-to-image-lora',
  'flux-2-klein-base-4b/edit-lora',
  'flux-2-klein-base-9b/text-to-image-lora',
  'flux-2-klein-base-9b/edit-lora',
  'krea-v2/turbo-lora',
  'qwen-image-2.1/text-to-image-lora',
  'qwen-image-2.1/edit-lora',
  'anima/text-to-image-lora',
  'krea/v3/lora',
  'p-h3-image',
  'blackforestlabs/flux-3/klein/text-to-image',
  'blackforestlabs/flux-3/klein/edit-image',
  'blackforestlabs/flux-3/klein/base/text-to-image',
  'blackforestlabs/flux-3/klein/base/edit-image',
];

/** Whether NanoGPT says the model takes adapters and nothing confirms how they are sent. */
export function loraFormatUnconfirmed(model: string | undefined): boolean {
  return model !== undefined && UNCONFIRMED_LORA_MODELS.includes(model);
}

/**
 * The `profileParameters` keys this plugin forwards to NanoGPT, and nothing
 * else. The host hands over the profile's whole residual bag on purpose —
 * deciding what reaches the wire is the plugin's job, and an allow-list is the
 * only version of that decision that cannot leak a stray key into someone's
 * bill.
 */
export const NANOGPT_PASSTHROUGH_KEYS: readonly string[] = [
  'num_inference_steps',
  'guidance_scale',
  'steps',
  'strength',
];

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
      if (lora.scale !== undefined && !family.strengthFieldUnnamed) {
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
