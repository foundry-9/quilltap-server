/**
 * The per-picture choices the quick Generate Image dialog offers, from the
 * provider plugin's options for the profile's model. Pure, for both UIs.
 *
 * @module lib/ui/image-generation/picture-choices
 */

import type { ProviderOptionField, ProviderOptionsSchema } from '@quilltap/plugin-sdk';

import { findOptionField } from './options-schema';

/** What a generated picture may be tagged with. */
export type PictureContextType = 'CHARACTER' | 'CHAT' | 'THEME';

/** A fixed shape, in place of the size and aspect-ratio pickers. */
export type PictureOrientation = 'portrait' | 'landscape' | 'square';

/** What the user has picked. */
export interface PictureChoiceOptions {
  n?: number;
  size?: string;
  /** '' sends nothing, so the image profile's own setting stands. */
  quality?: string;
  style?: string;
  aspectRatio?: string;
}

/** A picture the route answered, as the dialog previews it. */
export interface PreviewImage {
  id: string;
  data: string;
  mimeType: string;
  revisedPrompt?: string;
}

/** The size list for a provider whose plugin offers no size option for the model. */
const DEFAULT_SIZES: Array<{ value: string; label: string }> = [
  { value: '1024x1024', label: '1024x1024' },
  { value: '512x512', label: '512x512' },
];
/** The size to start on, where the list has it. */
const PREFERRED_SIZE = '1024x1024';

/** An enum option's choices, or none for a field that is not an enum. */
function choicesOf(field: ProviderOptionField | undefined): Array<{ value: string; label: string }> {
  if (!field || field.type !== 'enum') return [];
  return (field.enumValues ?? []).map((option) => ({ value: option.value, label: option.label }));
}

/** The choice to show: the one picked if the list still offers it, else the fallback. */
function pickChoice(picked: string | undefined, choices: Array<{ value: string }>, fallback: string): string {
  return picked !== undefined && choices.some((choice) => choice.value === picked) ? picked : fallback;
}

/** An enum's choices with a leading "send nothing" entry, unless the plugin lists one. */
function withDefaultChoice(choices: Array<{ value: string; label: string }>): Array<{ value: string; label: string }> {
  return choices.some((choice) => choice.value === '') ? choices : [{ value: '', label: 'Default' }, ...choices];
}

/** What a dialog starts with. */
export const INITIAL_PICTURE_OPTIONS: PictureChoiceOptions = {
  n: 1,
  size: PREFERRED_SIZE,
  quality: '',
  style: '',
  aspectRatio: '',
};

/**
 * What the provider's plugin offers for the profile's model, and what each
 * picker shows. A choice is shown, and sent, only when the plugin's schema has
 * the option; a value left over from another profile that this one does not
 * list is not sent.
 */
export function offeredPictureChoices(
  optionsSchema: ProviderOptionsSchema | null,
  modelName: string | undefined,
  options: PictureChoiceOptions,
  orientation: PictureOrientation | undefined,
) {
  const schemaSizes = choicesOf(findOptionField(optionsSchema, 'size', modelName));
  const sizeChoices = schemaSizes.length > 0 ? schemaSizes : DEFAULT_SIZES;
  const sizeFallback = sizeChoices.some((choice) => choice.value === PREFERRED_SIZE) ? PREFERRED_SIZE : sizeChoices[0]?.value ?? '';
  const qualityChoices = withDefaultChoice(choicesOf(findOptionField(optionsSchema, 'quality', modelName)));
  const styleChoices = withDefaultChoice(choicesOf(findOptionField(optionsSchema, 'style', modelName)));
  const aspectChoices = withDefaultChoice(choicesOf(findOptionField(optionsSchema, 'aspectRatio', modelName)));
  return {
    sizeChoices,
    size: pickChoice(options.size, sizeChoices, sizeFallback),
    qualityChoices,
    quality: pickChoice(options.quality, qualityChoices, ''),
    styleChoices,
    style: pickChoice(options.style, styleChoices, ''),
    aspectChoices,
    aspectRatio: pickChoice(options.aspectRatio, aspectChoices, ''),
    offersQuality: qualityChoices.length > 1,
    offersStyle: styleChoices.length > 1,
    offersAspectRatio: aspectChoices.length > 1 && !orientation,
  };
}

/** The body `POST /api/v1/images?action=generate` is sent. */
export function pictureRequestBody(asked: {
  prompt: string;
  profileId: string;
  contextType?: PictureContextType;
  contextId?: string;
  orientation?: PictureOrientation;
  count?: number;
  choices: ReturnType<typeof offeredPictureChoices>;
}) {
  const { prompt, profileId, contextType, contextId, orientation, count, choices } = asked;
  const options: Record<string, string | number> = {};
  if (count && count > 1) options.n = count;
  if (orientation) options.orientation = orientation;
  else if (choices.size) options.size = choices.size;
  if (choices.offersQuality && choices.quality) options.quality = choices.quality;
  if (choices.offersStyle && choices.style) options.style = choices.style;
  if (choices.offersAspectRatio && choices.aspectRatio) options.aspectRatio = choices.aspectRatio;
  return {
    prompt: prompt.trim(),
    profileId,
    options,
    // Tagged with what it was made for, when that is given.
    ...(contextType && contextId ? { tags: [{ tagType: contextType, tagId: contextId }] } : {}),
  };
}

/** The route's pictures as previews; one with no id is numbered. */
export function previewsOf(
  pictures: Array<{ id?: string; url?: string; mimeType: string; revisedPrompt?: string }>,
): PreviewImage[] {
  return pictures.map((picture, index) => ({
    id: picture.id || `preview-${index}`,
    data: picture.url || '',
    mimeType: picture.mimeType,
    revisedPrompt: picture.revisedPrompt,
  }));
}

/** The previews' link ids (a preview with no id from the server has none). */
export function previewLinkIds(previews: PreviewImage[]): string[] {
  return previews.map((preview) => preview.id).filter((id) => !id.startsWith('preview-'));
}
