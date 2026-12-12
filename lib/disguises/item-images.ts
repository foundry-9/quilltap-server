/**
 * Disguise portraits — a binding of the item-store kernel's pictures
 * (`createItemImages`, `lib/mount-index/item-family-images.ts`) over
 * `Disguises/images/`.
 *
 * Each portrait's bytes are a blob link under `Disguises/images/<disguiseId>/`
 * in the disguise's own shelf mount, filed for the disguise (its subject)
 * with its meta, plus a `files` row (`linkedTo: [disguiseId]`) still written
 * beside it; the portraits are read from the links. The disguise file
 * carries only the current pick, `imageFileId`. Every file under `Disguises/` is closed to characters by the
 * link policy (`policyFor`), the portraits included.
 *
 * A generated portrait draws the disguise from its own physical description
 * (the head-and-shoulders prompt first), with the pronoun gender anchor from
 * `lib/characters/pronoun-gender.ts`; `humanoid: false` draws a thing, not a
 * person. Log rows are `DISGUISE_IMAGE`, counted as image spend.
 *
 * Server-only.
 *
 * @module lib/disguises/item-images
 */

import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DisguiseRecord } from '@/lib/schemas/disguise.types';
import type { ItemPictureRepos, PendingImageMove } from '@/lib/wardrobe/item-images';
import { figureGenderPrefix } from '@/lib/characters/pronoun-gender';
import { resolveDisguiseLocation, type DisguiseLocation } from '@/lib/disguises/location';
import { DISGUISES_IMAGES_FOLDER } from '@/lib/disguises/folders';
import {
  createItemImages,
  ForeignItemImageError,
  type ItemImageGenerationResult,
  type ItemImageHome,
  type ItemImageSummary,
} from '@/lib/mount-index/item-family-images';

export { DISGUISES_IMAGES_FOLDER, ForeignItemImageError as ForeignDisguiseImageError };
export type DisguiseImageSummary = ItemImageSummary;

/** A disguise located on its shelf; `item` is the same record, as the shared images route reads it. */
export type DisguiseHome = ItemImageHome<DisguiseRecord, DisguiseRecord, DisguiseLocation>;
export type DisguiseImageGenerationResult = ItemImageGenerationResult;

type PortraitSource = Pick<DisguiseRecord, 'name' | 'physicalPrompts' | 'physicalDescription' | 'pronouns' | 'humanoid'>;

/**
 * What the portrait shows: the head-and-shoulders prompt, else the shorter
 * prompts, else the full physical description, else the name. Pure.
 */
export function disguisePortraitSubject(disguise: PortraitSource): string {
  const prompts = disguise.physicalPrompts ?? {};
  const pick = [prompts.headAndShoulders, prompts.short, prompts.medium, prompts.long, prompts.complete, disguise.physicalDescription]
    .map((text) => text?.trim())
    .find((text): text is string => !!text);
  return (pick ?? disguise.name.trim()).replace(/[.!?]+$/, '');
}

/** The portrait prompt: a head-and-shoulders likeness, or for a body that is not one, the thing whole. Pure. */
export function buildDisguisePortraitPrompt(disguise: PortraitSource): string {
  const subject = disguisePortraitSubject(disguise);
  if (disguise.humanoid === false) {
    return `A clear, faithful depiction of ${subject}. It is not humanoid: show it whole, as it is, with no human figure.`;
  }
  const anchor = figureGenderPrefix({ pronouns: disguise.pronouns, physicalDescription: { humanoid: true } });
  return `${anchor}A head-and-shoulders portrait of a single person: ${subject}. Face and expression clearly visible.`;
}

export const disguiseImages = createItemImages<DisguiseRecord, DisguiseRecord, DisguiseLocation>({
  kind: 'disguises',
  imagesFolder: DISGUISES_IMAGES_FOLDER,
  tags: { images: '[DisguiseImages]', generation: '[DisguisePortrait]' },
  noun: 'disguise',
  idKey: 'disguiseId',
  describe: (disguise) => `Portrait of the disguise “${disguise.name}”`,
  logType: 'DISGUISE_IMAGE',
  buildPrompt: buildDisguisePortraitPrompt,
  noProfileMessage: 'No image profile is configured. Set one in Settings → Images before drawing portraits of disguises.',
  errorNames: { noProfile: 'NoDisguiseImageProfileError', generation: 'DisguiseImageGenerationError' },
  resolveLocation: (scope, containerId, repos) => resolveDisguiseLocation(scope, containerId, repos),
  find: (location, disguiseId) => location.findDisguise(disguiseId),
  resolveItem: async (_repos, _location, record) => record,
});

/** No usable profile (a 400). */
export const NoDisguiseImageProfileError = disguiseImages.NoProfileError;
/** The provider refused or failed; carries the trail. */
export const DisguiseImageGenerationError = disguiseImages.GenerationError;

/** The disguise's portraits, as the gallery shows them. */
export function listDisguiseImageSummaries(repos: ItemPictureRepos, disguiseId: string): Promise<DisguiseImageSummary[]> {
  return disguiseImages.listShown(repos, { id: disguiseId } as DisguiseRecord);
}

/** Refuse an `imageFileId` that is not one of the disguise's own portraits. */
export const assertDisguiseImageChoice = disguiseImages.assertChoice;
/** Store a new portrait for the disguise and make it current. */
export const addDisguiseImage = disguiseImages.add;
/** Make one of the disguise's portraits current. */
export const setCurrentDisguiseImage = disguiseImages.setCurrent;
/** Delete one of the disguise's portraits; the next-newest becomes current. */
export const deleteDisguiseImage = disguiseImages.remove;
/** Drop every portrait of a deleted disguise. Logs, never throws. */
export const cleanupDisguiseImages = disguiseImages.cleanup;
/** Carry a disguise's portraits to another mount for a transfer. */
export const carryDisguiseImages = disguiseImages.carry;
/** Finish a move's portraits once the disguise has landed. */
export const commitMovedDisguiseImages: (
  repos: Pick<RepositoryContainer, 'files'>,
  disguiseId: string,
  pending: PendingImageMove,
) => Promise<void> = disguiseImages.commitMoved;
/** Drop a move's carried portrait links when the move does not finish. */
export const discardMovedDisguiseImages: (disguiseId: string, pending: PendingImageMove) => Promise<void> =
  disguiseImages.discardMoved;
/** Find `disguiseId` on the named shelf, or null. A read: nothing is provisioned. */
export const resolveDisguiseHome = disguiseImages.resolveHome;
/** Generate, store and make current a portrait of `home.record`. */
export const generateDisguiseImage = disguiseImages.generate;
