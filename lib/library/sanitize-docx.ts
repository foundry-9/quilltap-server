/**
 * The door for a `.docx` rendered to HTML by the server: nothing of it reaches
 * the page unsanitised. One copy for both UIs.
 *
 * @module lib/library/sanitize-docx
 */

import DOMPurify from 'dompurify'

const DOCX_POLICY = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|#|data:image\/)/i,
}

/** Sanitise mammoth's HTML for display: no scripts, no handlers, only safe link targets. */
export function sanitizeDocxHtml(html: string): string {
  return DOMPurify.sanitize(html, DOCX_POLICY)
}

/** The same, as nodes to place in the page: nothing is parsed a second time. */
export function sanitizeDocxNodes(html: string): DocumentFragment {
  return DOMPurify.sanitize(html, { ...DOCX_POLICY, RETURN_DOM_FRAGMENT: true }) ?? document.createDocumentFragment()
}
