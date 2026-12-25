/**
 * What a HuggingFace lookup answers, as types alone: `huggingface-lookup.ts`
 * re-exports them, and the browser reads them from here without the server
 * code behind it.
 */

/** Why a lookup produced no facts. The UI owns the wording for each. */
export type HuggingFaceLookupFailure =
  | 'not-a-repo-id'
  | 'missing-or-private'
  | 'not-found'
  | 'rate-limited'
  | 'timeout'
  | 'network'
  | 'http';

/** What a repository declares about itself, as facts and nothing more. */
export interface HuggingFaceLoraFacts {
  /** The canonical `owner/name` that was actually queried. */
  repoId: string;
  /** The model card, for the user to go read. */
  url: string;
  /**
   * What the card says this was trained on — `cardData.base_model` merged
   * with any `base_model:adapter:…` tags, deduplicated, order preserved.
   */
  baseModels: string[];
  /** Whether HuggingFace tags this as an adapter rather than a checkpoint. */
  isAdapter: boolean;
  /** Whether the `lora` tag is present. */
  isLora: boolean;
  /** `text-to-image`, `image-to-image`, and so on. */
  pipelineTag: string | null;
  /**
   * `false`, or HuggingFace's gate mode (`auto` / `manual`). Anything but
   * `false` means the weights need a token — which only some provider models
   * have anywhere to put.
   */
  gated: string | false;
  /** `.safetensors` files in the repository. More than one means a choice. */
  weightFiles: string[];
  /** `cardData.instance_prompt` — the adapter's magic word, when declared. */
  triggerPhrase: string | null;
  downloads: number | null;
  likes: number | null;
  lastModified: string | null;
}

export type HuggingFaceLookupResult =
  | { ok: true; facts: HuggingFaceLoraFacts }
  | {
      ok: false;
      reason: HuggingFaceLookupFailure;
      /** The id that was attempted, when one could be made out. */
      repoId: string | null;
      /** The card URL, so "go look yourself" stays available even on failure. */
      url: string | null;
      /** Transport or status detail, for the log and for the curious. */
      detail?: string;
    };
