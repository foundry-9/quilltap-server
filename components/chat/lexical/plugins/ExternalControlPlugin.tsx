'use client';

/**
 * ExternalControlPlugin
 *
 * A Lexical editor plugin that exposes imperative methods for external control
 * of the editor, including focus management, scroll behavior, and text insertion.
 */

import { useEffect, useImperativeHandle, useCallback } from 'react';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import {
  focusEditor,
  prependEditorText,
  scrollEditorIntoView,
} from '@/lib/editor/lexical/plugins/external-control';

/**
 * Handle for imperative control of the Lexical editor
 */
export interface ExternalControlHandle {
  /**
   * Focus the editor
   * @param options - Optional focus options
   */
  focus: (options?: FocusOptions) => void;

  /**
   * Scroll the editor into view
   * @param options - Optional scroll behavior options
   */
  scrollIntoView: (options?: ScrollIntoViewOptions) => void;

  /**
   * Prepend text to the beginning of the editor
   * @param text - Text to prepend
   */
  prependText: (text: string) => void;
}

/**
 * Props for ExternalControlPlugin
 */
interface ExternalControlPluginProps {
  /** Ref to expose imperative methods for external control */
  controlRef: React.RefObject<ExternalControlHandle | null>;
}

/**
 * ExternalControlPlugin
 *
 * Provides imperative control methods for a Lexical editor instance.
 * Use the controlRef to access focus(), scrollIntoView(), and prependText() methods.
 */
export function ExternalControlPlugin({
  controlRef,
}: ExternalControlPluginProps): null {
  const [editor] = useLexicalComposerContext();

  // The three operations live in `lib/editor/lexical/plugins/external-control.ts`,
  // where the Angular editor calls them too (5.0 port, A7).

  /**
   * Focus the editor root element
   */
  const focus = useCallback(
    (options?: FocusOptions) => {
      focusEditor(editor, options);
    },
    [editor]
  );

  /**
   * Scroll the editor root element into view
   */
  const scrollIntoView = useCallback(
    (options?: ScrollIntoViewOptions) => {
      scrollEditorIntoView(editor, options);
    },
    [editor]
  );

  /**
   * Prepend text to the beginning of the editor with spacing
   */
  const prependText = useCallback(
    (text: string) => {
      prependEditorText(editor, text);
    },
    [editor]
  );

  /**
   * Expose the imperative handle
   */
  useImperativeHandle(
    controlRef,
    () => ({
      focus,
      scrollIntoView,
      prependText,
    }),
    [focus, scrollIntoView, prependText]
  );

  return null;
}
