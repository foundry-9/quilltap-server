/**
 * Image paste, framework-free: detects image paste events and delegates to a
 * callback. Handles clipboard data extraction, file renaming, and async
 * processing without blocking the paste command handler. The editor registers
 * through {@link registerImagePaste}.
 *
 * @module lib/editor/lexical/plugins/image-paste
 */

import { COMMAND_PRIORITY_HIGH, PASTE_COMMAND, type LexicalEditor } from 'lexical';

export interface ImagePasteOptions {
  /** Callback when an image is pasted */
  onImagePaste: (file: File) => Promise<void>;
}

/**
 * Registers a PASTE_COMMAND handler that:
 * - Extracts image files from clipboard data
 * - Renames pasted images with timestamp and extension
 * - Delegates to onImagePaste callback (fire-and-forget)
 * - Allows normal text paste behavior if no image is found
 *
 * Returns the unregister. `onImagePaste` is read as passed: register again
 * when it changes.
 */
export function registerImagePaste(editor: LexicalEditor, { onImagePaste }: ImagePasteOptions): () => void {
  const unregister = editor.registerCommand(
    PASTE_COMMAND,
    (event) => {
      const items = 'clipboardData' in event ? event.clipboardData?.items : undefined;
      if (!items) {
        return false;
      }

      // Find first image item in clipboard
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type.startsWith('image/')) {
          // Prevent default paste behavior
          event.preventDefault();

          // Extract file and rename it
          const file = item.getAsFile();
          if (file) {
            // `image/svg+xml` is an .svg: the part after a plus is not the format.
            const extension = file.type.split('/')[1]?.split('+')[0] || 'png';
            const renamedFile = new File(
              [file],
              `pasted-image-${Date.now()}.${extension}`,
              { type: file.type }
            );

            // Fire and forget - don't await in command handler
            onImagePaste(renamedFile);
          }

          // Stop propagation - image was handled
          return true;
        }
      }

      // No image found - let Lexical handle normal paste
      return false;
    },
    COMMAND_PRIORITY_HIGH
  );

  return unregister;
}
