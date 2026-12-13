'use client';

/**
 * ImageUploadDialog Component
 * Phase 5: Enhanced with Image Generation
 * Dialog for uploading images, importing from URL, or generating with AI
 */

import { useState, useRef, useId, FormEvent } from 'react';
import { BaseModal } from '@/components/ui/BaseModal';
import { ImageGenerationDialog } from './image-generation-dialog';
import { errorSentence } from '@/lib/api/contract/errors';
import type { ImageCreatedResponse } from '@/lib/api/contract/responses/images';
import { getErrorMessage } from '@/lib/error-utils';

interface ImageUploadDialogProps {
  isOpen: boolean;
  onClose: () => void;
  /** The stored pictures' link ids (one for an upload or import; one per picture generated). */
  onSuccess?: (linkIds: string[]) => void;
  contextType?: 'CHARACTER' | 'CHAT' | 'THEME';
  contextId?: string;
  /** Shape for the Generate tab; the avatar picker passes `portrait`. */
  generateOrientation?: 'portrait' | 'landscape' | 'square';
}

export function ImageUploadDialog({ isOpen, onClose, onSuccess, contextType, contextId, generateOrientation }: ImageUploadDialogProps) {
  const id = useId()
  const [uploadMode, setUploadMode] = useState<'file' | 'url'>('file');
  const [showGeneration, setShowGeneration] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [imageUrl, setImageUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!isOpen) return null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setUploading(true);

    try {
      let created: ImageCreatedResponse;
      if (uploadMode === 'file') {
        if (!selectedFile) {
          throw new Error('Please select a file');
        }

        const formData = new FormData();
        formData.append('file', selectedFile);

        // Add tags if context is provided
        if (contextType && contextId) {
          formData.append('tags', JSON.stringify([{ tagType: contextType, tagId: contextId }]));
        }

        const response = await fetch('/api/v1/images', {
          method: 'POST',
          body: formData,
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(errorSentence(data) ?? 'Failed to upload image');
        }
        created = data as ImageCreatedResponse;
      } else {
        // URL import
        if (!imageUrl) {
          throw new Error('Please enter a URL');
        }

        const tags = contextType && contextId ? [{ tagType: contextType, tagId: contextId }] : undefined;

        const response = await fetch('/api/v1/images', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ url: imageUrl, tags }),
        });

        const data = await response.json();

        if (!response.ok) {
          throw new Error(errorSentence(data) ?? 'Failed to import image');
        }
        created = data as ImageCreatedResponse;
      }

      // Success
      handleClose();
      onSuccess?.(created.data?.id ? [created.data.id] : []);
    } catch (err) {
      setError(getErrorMessage(err, 'Failed to upload/import image'));
    } finally {
      setUploading(false);
    }
  }

  function handleClose() {
    setSelectedFile(null);
    setImageUrl('');
    setError(null);
    setUploadMode('file');
    onClose();
  }

  function handleGenerationClose() {
    setShowGeneration(false);
  }

  function handleGenerationSuccess(linkIds: string[] = []) {
    handleClose();
    onSuccess?.(linkIds);
  }

  return (
    <>
      {/* Generation Dialog - shown when generate tab is selected */}
      {showGeneration && (
        <ImageGenerationDialog
          isOpen={true}
          onClose={handleGenerationClose}
          onSuccess={handleGenerationSuccess}
          contextType={contextType as any}
          contextId={contextId}
          orientation={generateOrientation}
        />
      )}

      {/* Upload/Import Dialog */}
      <BaseModal
        isOpen={!showGeneration}
        onClose={handleClose}
        title="Import Image"
        maxWidth="md"
        className="mx-4"
        busy={uploading}
        bodyClassName="flex-1 overflow-y-auto"
      >
        <form onSubmit={handleSubmit}>
          <div className="px-6 py-4 space-y-4">
            {/* Upload Mode Toggle */}
            <div className="flex space-x-2 border-b qt-border-default">
              <button
                type="button"
                onClick={() => setUploadMode('file')}
                className={`px-4 py-2 font-medium transition-colors ${
                  uploadMode === 'file'
                    ? 'qt-text-brand border-b-2 qt-border-primary'
                    : 'qt-text-secondary hover:qt-text'
                }`}
              >
                Upload File
              </button>
              <button
                type="button"
                onClick={() => setUploadMode('url')}
                className={`px-4 py-2 font-medium transition-colors ${
                  uploadMode === 'url'
                    ? 'qt-text-brand border-b-2 qt-border-primary'
                    : 'qt-text-secondary hover:qt-text'
                }`}
              >
                Import from URL
              </button>
              <button
                type="button"
                onClick={() => setShowGeneration(true)}
                className={`px-4 py-2 font-medium transition-colors ${
                  showGeneration
                    ? 'qt-text-brand border-b-2 qt-border-primary'
                    : 'qt-text-secondary hover:qt-text'
                }`}
              >
                Generate with AI
              </button>
            </div>

            {/* File Upload */}
            {uploadMode === 'file' && (
              <div>
                <label htmlFor={`${id}-file`} className="qt-label mb-2">
                  Select Image File
                </label>
                <input
                  id={`${id}-file`}
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
                  className="block w-full text-sm qt-text border qt-border-input rounded-lg cursor-pointer qt-bg-muted focus:outline-none"
                />
                {selectedFile && (
                  <p className="mt-2 qt-text-small">
                    Selected: {selectedFile.name} ({Math.round(selectedFile.size / 1024)} KB)
                  </p>
                )}
              </div>
            )}

            {/* URL Import */}
            {uploadMode === 'url' && (
              <div>
                <label htmlFor={`${id}-url`} className="qt-label mb-2">Image URL</label>
                <input
                  id={`${id}-url`}
                  type="url"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  placeholder="https://example.com/image.jpg"
                  className="qt-input"
                />
              </div>
            )}

            {/* Context Info */}
            {contextType && contextId && (
              <div className="qt-bg-muted border qt-border-default rounded-md p-3">
                <p className="text-sm qt-text-brand">
                  This image will be automatically tagged with this {contextType.toLowerCase()}.
                </p>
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
          <div className="qt-dialog-footer qt-dialog-footer-default">
            <button
              type="button"
              onClick={handleClose}
              disabled={uploading}
              className="qt-button qt-button-secondary"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={uploading || (uploadMode === 'file' && !selectedFile) || (uploadMode === 'url' && !imageUrl)}
              className="qt-button qt-button-primary"
            >
              {uploading ? 'Uploading...' : uploadMode === 'file' ? 'Upload' : 'Import'}
            </button>
          </div>
        </form>
      </BaseModal>
    </>
  );
}
