/**
 * Which rows of a profile's LoRA list a model will be sent, and why the rest
 * are left behind.
 *
 * The request builder (`capLoras`) and the profile editor both ask here, so
 * the editor can never promise an adapter the request then omits. Pure and
 * free of the server's world: the editor runs it in the browser.
 *
 * @module lib/image-gen/lora-standing
 */

import type { ImageLoraSpec, ImageLoraSupport } from '@quilltap/plugin-sdk';
import { extractHuggingFaceRepoId } from './huggingface-repo-id';

/**
 * - `sent`: rides the request.
 * - `wrong-source`: names its weights in a way the model does not take.
 * - `over-cap`: beyond the model's limit.
 */
export type LoraStanding = 'sent' | 'wrong-source' | 'over-cap';

/**
 * Whether an address can be the weights file itself: HTTPS, and on HuggingFace
 * a `/resolve/` address. A repository's page and the file viewer (`/blob/`) both
 * answer with a web page.
 */
function leadsToAFile(source: string): boolean {
  let url: URL;
  try {
    url = new URL(source.trim());
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (!/(^|\.)(huggingface\.co|hf\.co)$/i.test(url.hostname)) return true;
  const segments = url.pathname.split('/').filter(Boolean);
  return segments[2] === 'resolve' && segments.length > 4;
}

/**
 * Whether the model takes this kind of source. A plugin that declares no
 * kinds, or that takes identifiers of its own, is given whatever was typed:
 * the host cannot tell a wrong identifier from a right one. A model that takes
 * a URL and no repository fetches the weights from it, so a page about them is
 * the wrong kind too ({@link leadsToAFile}).
 */
export function acceptsLoraSource(source: string, support: ImageLoraSupport): boolean {
  const kinds = support.sourceKinds ?? [];
  if (kinds.length === 0 || kinds.includes('provider-id')) return true;
  if (/^https?:\/\//i.test(source.trim())) {
    if (kinds.includes('hf-repo')) return kinds.includes('url') || extractHuggingFaceRepoId(source) !== null;
    return kinds.includes('url') ? leadsToAFile(source) : extractHuggingFaceRepoId(source) !== null;
  }
  return kinds.includes('hf-repo');
}

/**
 * Each row's standing, in list order. A row of the wrong kind takes no slot,
 * so it never crowds out a later one the model could use. A row with no source
 * yet (only the editor has one) holds its slot.
 */
export function loraStandings(loras: ImageLoraSpec[], support: ImageLoraSupport): LoraStanding[] {
  const max = Math.max(0, Math.floor(support.maxLoras));
  let taken = 0;
  return loras.map(({ source }) => {
    if (source.trim() && !acceptsLoraSource(source, support)) return 'wrong-source';
    if (taken >= max) return 'over-cap';
    taken += 1;
    return 'sent';
  });
}
