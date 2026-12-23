/**
 * @module ImagePastePlugin
 * Lexical editor plugin that detects image paste events and delegates to a callback.
 * Handles clipboard data extraction, file renaming, and async processing without blocking
 * the paste command handler.
 */

'use client';

import { registerImagePaste } from '@/lib/editor/lexical/plugins/image-paste';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { useEffect } from 'react';

interface ImagePastePluginProps {
  /** Callback when an image is pasted */
  onImagePaste: (file: File) => Promise<void>;
}

/**
 * ImagePastePlugin - Headless Lexical plugin for handling image paste events
 *
 * Registers a PASTE_COMMAND handler that:
 * - Extracts image files from clipboard data
 * - Renames pasted images with timestamp and extension
 * - Delegates to onImagePaste callback (fire-and-forget)
 * - Allows normal text paste behavior if no image is found
 *
 * @param props - Plugin configuration
 * @returns null (headless plugin)
 */
export function ImagePastePlugin({ onImagePaste }: ImagePastePluginProps) {
  const [editor] = useLexicalComposerContext();

  // The handler lives in `lib/editor/lexical/plugins/image-paste.ts`, where the
  // Angular editor registers it too (5.0 port, A7).
  useEffect(() => registerImagePaste(editor, { onImagePaste }), [editor, onImagePaste]);

  // Headless plugin
  return null;
}
