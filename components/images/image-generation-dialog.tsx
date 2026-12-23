'use client';

/**
 * ImageGenerationDialog Component
 * Phase 5: UI Integration for Image Generation
 *
 * Dialog for generating images with one of the user's image profiles (the
 * shared `useImageProfilesQuery` list), starting on the default one. The
 * route (`POST /api/v1/images?action=generate`) takes that image profile's
 * id; a connection profile names a text model and is refused (#634).
 * Which per-picture choices it offers (size list, quality, style, aspect
 * ratio) is the provider plugin's answer for the profile's model, read from
 * its image options schema (`useImageOptionsSchema`); the dialog never asks a
 * provider's name what it supports.
 */

import { useState, useId, FormEvent } from 'react';
import { BaseModal } from '@/components/ui/BaseModal';
import { ProfileOption } from '@/components/ui/ProfileOption';
import { useImageOptionsSchema } from '@/lib/hooks/use-image-options-schema';
import { useImageProfilesQuery, type ImageProfileRow } from '@/lib/hooks/use-profiles';
import { pickProfileId } from '@/lib/profiles/pick';
import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import {
  INITIAL_PICTURE_OPTIONS,
  offeredPictureChoices,
  pictureRequestBody,
  previewLinkIds,
  previewsOf,
  type PictureChoiceOptions,
  type PictureContextType,
  type PictureOrientation,
  type PreviewImage,
} from '@/lib/ui/image-generation/picture-choices';

interface ImageGenerationDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** The generated pictures' link ids, once the user keeps them. */
  onSuccess?: (linkIds: string[]) => void;
  contextType?: PictureContextType;
  contextId?: string;
  /**
   * Draw in this shape instead of offering size and aspect-ratio pickers. The
   * server resolves it onto whatever the provider supports; avatars pass
   * `portrait`.
   */
  orientation?: PictureOrientation;
}

const NO_PROFILES: ImageProfileRow[] = [];

export function ImageGenerationDialog({
  isOpen,
  onClose,
  onSuccess,
  contextType,
  contextId,
  orientation,
}: ImageGenerationDialogProps) {
  const id = useId();
  const [prompt, setPrompt] = useState('');
  // Null until the user picks one: the default image profile, else the first.
  const [pickedProfileId, setPickedProfileId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewImages, setPreviewImages] = useState<PreviewImage[]>([]);

  // Generation options
  const [options, setOptions] = useState<PictureChoiceOptions>(INITIAL_PICTURE_OPTIONS);

  // The user's image profiles, read only while the dialog is open.
  const profilesQuery = useImageProfilesQuery<ImageProfileRow>({ enabled: isOpen });
  const profiles = profilesQuery.data ?? NO_PROFILES;
  const loadingProfiles = profilesQuery.isLoading;
  const profilesError = profilesQuery.error
    ? profilesQuery.error.message || 'Failed to load image profiles'
    : null;
  const selectedProfileId = pickedProfileId ?? pickProfileId(profiles, { lastResort: 'first' }) ?? '';

  const selectedProfile = profiles.find(p => p.id === selectedProfileId);

  // What the provider's plugin offers for this profile's model. A choice is
  // shown, and sent, only when the plugin's schema has the option; a value
  // left over from another profile that this one does not list is not sent.
  const optionsSchemaQuery = useImageOptionsSchema(selectedProfile?.provider, selectedProfile?.modelName);
  const optionsSchema = optionsSchemaQuery.data?.optionsSchema ?? null;
  const choices = offeredPictureChoices(optionsSchema, selectedProfile?.modelName, options, orientation);
  const {
    sizeChoices, size, qualityChoices, quality, styleChoices, style, aspectChoices, aspectRatio,
    offersQuality, offersStyle, offersAspectRatio,
  } = choices;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setGenerating(true);
    setPreviewImages([]);

    try {
      if (!prompt.trim()) {
        throw new Error('Please enter a prompt');
      }

      if (!selectedProfileId) {
        throw new Error('Please select an image profile');
      }

      const requestBody = pictureRequestBody({
        prompt,
        profileId: selectedProfileId,
        contextType,
        contextId,
        orientation,
        count: options.n,
        choices,
      });

      const response = await fetch('/api/v1/images?action=generate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(requestBody),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(errorSentence(data) ?? 'Failed to generate images');
      }

      // Show preview of generated images
      setPreviewImages(previewsOf(data.data));
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to generate images'));
    } finally {
      setGenerating(false);
    }
  }

  function handleConfirm() {
    const linkIds = previewLinkIds(previewImages);
    handleClose();
    onSuccess?.(linkIds);
  }

  function handleClose() {
    setPrompt('');
    setPickedProfileId(null);
    setError(null);
    setPreviewImages([]);
    setOptions(INITIAL_PICTURE_OPTIONS);
    onClose();
  }

  return (
    <BaseModal
      isOpen={isOpen}
      onClose={handleClose}
      title="Generate Image"
      maxWidth="2xl"
      className="mx-4"
      busy={generating}
      bodyClassName="flex-1 overflow-y-auto"
    >
      <form onSubmit={handleSubmit}>
        <div className="px-6 py-4 space-y-6">
          {/* Image Profile Selection */}
          <div>
            <label htmlFor={`${id}-profile`} className="qt-label mb-2">
              Image Profile
            </label>
            {loadingProfiles ? (
              <div className="qt-text-small">Loading image profiles...</div>
            ) : profilesError ? (
              <div className="qt-alert-error">
                <p className="qt-text-small">{profilesError}</p>
              </div>
            ) : profiles.length === 0 ? (
              <div className="qt-alert-warning">
                <p className="text-sm">
                  The easel stands bare: no image profile has yet been engaged to paint. Commission one
                  under Settings, in the Connections group&apos;s Providers card, and the brushes will be
                  at your disposal.
                </p>
              </div>
            ) : (
              <select
                id={`${id}-profile`}
                value={selectedProfileId}
                onChange={(e) => setPickedProfileId(e.target.value)}
                className="qt-select"
              >
                {profiles.map((profile) => (
                  <ProfileOption
                    key={profile.id}
                    profile={profile}
                    label={`${profile.name} (${profile.modelName})${profile.isDefault ? ' [Default]' : ''}`}
                  />
                ))}
              </select>
            )}
          </div>

          {/* Prompt Input */}
          <div>
            <label htmlFor={`${id}-prompt`} className="qt-label mb-2">
              Prompt
            </label>
            <textarea
              id={`${id}-prompt`}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe the image you want to generate..."
              rows={4}
              maxLength={4000}
              className="qt-textarea resize-none"
            />
            <p className="mt-1 qt-text-xs">
              {prompt.length}/4000 characters
            </p>
          </div>

          {/* Generation Options */}
          {selectedProfile && (
            <div className="qt-panel space-y-4">
              <h3 className="text-sm font-semibold qt-text-primary">Generation Options</h3>

              {/* Number of Images */}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label htmlFor={`${id}-n`} className="block qt-text-xs qt-text-primary mb-1">
                    Number of Images
                  </label>
                  <select
                    id={`${id}-n`}
                    value={options.n || 1}
                    onChange={(e) => setOptions({ ...options, n: Number.parseInt(e.target.value) })}
                    className="qt-select"
                  >
                    {[1, 2, 3, 4, 5].map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </div>

                {/* Image Size — a fixed shape replaces the picker */}
                {orientation ? (
                  <div>
                    <span className="block qt-text-xs qt-text-primary mb-1">
                      Shape
                    </span>
                    <p className="qt-text-small">
                      {orientation === 'portrait'
                        ? 'Portrait — taller than wide, as befits a likeness'
                        : orientation === 'landscape'
                          ? 'Landscape — wider than tall'
                          : 'Square'}
                    </p>
                  </div>
                ) : (
                  <div>
                    <label htmlFor={`${id}-size`} className="block qt-text-xs qt-text-primary mb-1">
                      Size
                    </label>
                    <select
                      id={`${id}-size`}
                      value={size}
                      onChange={(e) => setOptions({ ...options, size: e.target.value })}
                      className="qt-select"
                    >
                      {sizeChoices.map((choice) => (
                        <option key={choice.value} value={choice.value}>
                          {choice.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* The plugin's quality and style choices for this model */}
              {(offersQuality || offersStyle) && (
                <div className="grid grid-cols-2 gap-4">
                  {offersQuality && (
                    <div>
                      <label htmlFor={`${id}-quality`} className="block qt-text-xs qt-text-primary mb-1">
                        Quality
                      </label>
                      <select
                        id={`${id}-quality`}
                        value={quality}
                        onChange={(e) => setOptions({ ...options, quality: e.target.value })}
                        className="qt-select"
                      >
                        {qualityChoices.map((choice) => (
                          <option key={choice.value} value={choice.value}>
                            {choice.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {offersStyle && (
                    <div>
                      <label htmlFor={`${id}-style`} className="block qt-text-xs qt-text-primary mb-1">
                        Style
                      </label>
                      <select
                        id={`${id}-style`}
                        value={style}
                        onChange={(e) => setOptions({ ...options, style: e.target.value })}
                        className="qt-select"
                      >
                        {styleChoices.map((choice) => (
                          <option key={choice.value} value={choice.value}>
                            {choice.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}

              {/* The plugin's aspect ratios, when it takes one and no shape is fixed */}
              {offersAspectRatio && (
                <div>
                  <label htmlFor={`${id}-aspect`} className="block qt-text-xs qt-text-primary mb-1">
                    Aspect Ratio
                  </label>
                  <select
                    id={`${id}-aspect`}
                    value={aspectRatio}
                    onChange={(e) => setOptions({ ...options, aspectRatio: e.target.value })}
                    className="qt-select"
                  >
                    {aspectChoices.map((choice) => (
                      <option key={choice.value} value={choice.value}>
                        {choice.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Context Info */}
          {contextType && contextId && (
            <div className="qt-alert-info">
              <p className="text-sm">
                Generated images will be automatically tagged with this {contextType.toLowerCase()}.
              </p>
            </div>
          )}

          {/* Preview Images */}
          {previewImages.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold qt-text-primary mb-3">Generated Images</h3>
              <div className="grid grid-cols-2 gap-3">
                {previewImages.map((img) => (
                  <div key={img.id} className="qt-card">
                    { }
                    <img
                      src={img.data}
                      alt="Generated"
                      className="w-full h-48 object-cover qt-bg-muted rounded"
                    />
                    {img.revisedPrompt && (
                      <div className="px-3 py-2 border-t qt-border-default mt-2">
                        <p className="qt-text-xs">
                          <span className="font-semibold">Revised:</span> {img.revisedPrompt}
                        </p>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Error */}
          {error && (
            <div className="qt-alert-error">
              <p className="qt-text-small">{error}</p>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="qt-dialog-footer qt-dialog-footer-default sticky bottom-0">
          <button
            type="button"
            onClick={handleClose}
            disabled={generating}
            className="qt-button qt-button-secondary"
          >
            Cancel
          </button>
          {previewImages.length > 0 ? (
            <button
              type="button"
              onClick={handleConfirm}
              className="qt-button qt-button-primary"
            >
              Done
            </button>
          ) : (
            <button
              type="submit"
              disabled={generating || !selectedProfileId || profiles.length === 0}
              className="qt-button qt-button-primary"
            >
              {generating ? 'Generating...' : 'Generate'}
            </button>
          )}
        </div>
      </form>
    </BaseModal>
  );
}
