/**
 * External control
 *
 * The imperative operations a page performs on a Lexical editor from outside:
 * focus management, scroll behavior, and text insertion. Framework-free:
 * React's `ExternalControlPlugin` exposes them through a ref, and the Angular
 * editor calls them directly (5.0 port, A7).
 *
 * @module lib/editor/lexical/plugins/external-control
 */

import {
  $getRoot,
  $createParagraphNode,
  $createTextNode,
  type LexicalEditor,
} from 'lexical';

/**
 * Focus the editor root element
 */
export function focusEditor(editor: LexicalEditor, options?: FocusOptions): void {
  const rootElement = editor.getRootElement();
  if (rootElement) {
    rootElement.focus(options);
  }
}

/**
 * Scroll the editor root element into view
 */
export function scrollEditorIntoView(editor: LexicalEditor, options?: ScrollIntoViewOptions): void {
  const rootElement = editor.getRootElement();
  if (rootElement) {
    rootElement.scrollIntoView(options);
  }
}

/**
 * Prepend text to the beginning of the editor with spacing
 */
export function prependEditorText(editor: LexicalEditor, text: string): void {
  editor.update(() => {
    const root = $getRoot();
    const firstChild = root.getFirstChild();

    // Create paragraph node with the text
    const textParagraph = $createParagraphNode().append(
      $createTextNode(text)
    );

    // Create empty paragraph for spacing
    const emptyParagraph = $createParagraphNode();

    if (firstChild) {
      // Insert before existing first child: textParagraph, emptyParagraph, firstChild, ...
      firstChild.insertBefore(emptyParagraph);
      emptyParagraph.insertBefore(textParagraph);
    } else {
      // No existing content, append both
      root.append(textParagraph);
      root.append(emptyParagraph);
    }

    // Focus the editor after insertion
    focusEditor(editor);
  });
}
