/**
 * The code editor's Lexical theme: the class each node and each Prism token
 * type is drawn with. The token classes live in
 * `lib/editor/code-token-classes.ts`, where the Angular code editor shares
 * them (5.0 port).
 *
 * @module components/code-editor/theme
 */

import type { EditorThemeClasses } from 'lexical'
import { CODE_TOKEN_CLASSES } from '@/lib/editor/code-token-classes'

export { CODE_TOKEN_CLASSES }

export const codeEditorTheme: EditorThemeClasses = {
  code: 'qt-code-editor-code',
  codeHighlight: CODE_TOKEN_CLASSES as Record<string, string>,
  paragraph: 'qt-code-editor-code',
}
