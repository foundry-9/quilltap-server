/**
 * Server-side Markdown Renderer Service
 *
 * Pre-renders markdown content to HTML on the server for simple messages.
 * Mirrors the client-side MessageContent.tsx logic to ensure visual consistency.
 *
 * Features:
 * - Markdown to HTML conversion with GFM support
 * - Syntax highlighting for code blocks
 * - KaTeX math rendering ($$…$$ and \(...\)/\[...\] — see lib/markdown/math.ts)
 * - Roleplay pattern processing (dialogue, narration, OOC, inner monologue)
 * - Paragraph-level dialogue detection
 * - Optional render-time curly quotes (see lib/markdown/typography.ts)
 *
 * @module services/markdown-renderer.service
 */

import { escapeMarkdownInBrackets } from '@/lib/chat/roleplay-rendering';
import {
  renderMarkdownHtml,
  markdownFallbackHtml,
  type MarkdownRenderOptions,
} from '@/lib/services/markdown-render-html';
import { logger } from '@/lib/logger';
import { toError } from '@/lib/error-utils';

// Re-export the shared helpers so existing importers keep working. The HTML
// post-processing functions live in markdown-postprocess.ts (import-safe under
// Jest — this module's unified/remark imports are ESM-only and are not).
export { escapeMarkdownInBrackets };
export {
  applyRoleplayPatterns,
  applyDialogueDetection,
  applyLineScopedClasses,
  applyWrapBlockClasses,
} from '@/lib/services/markdown-postprocess';

// The pipeline itself — the processor, its cache and every step — lives in
// lib/services/markdown-render-html.ts, which is browser-safe (no logger), so the
// Angular app runs the same code. This module adds what only the server has:
// the logger.
export type { MarkdownRenderOptions };

// ============================================================================
// MAIN RENDER FUNCTION
// ============================================================================

/**
 * Render markdown content to HTML with roleplay pattern support.
 * This mirrors the client-side MessageContent.tsx behavior.
 *
 * @param content - Raw markdown content
 * @param options - Rendering options including patterns and dialogue detection
 * @returns HTML string ready for dangerouslySetInnerHTML
 */
export async function renderMarkdownToHtml(
  content: string,
  options: MarkdownRenderOptions = {}
): Promise<string> {
  try {
    return await renderMarkdownHtml(content, options);
  } catch (error) {
    logger.error('[MarkdownRenderer] Failed to render markdown', { contentLength: content.length }, toError(error));
    // Fall back to returning escaped content as plain text
    return markdownFallbackHtml(content);
  }
}

/**
 * Check if a message is suitable for server-side pre-rendering.
 * Simple messages without tools or attachments can be pre-rendered.
 *
 * @param role - Message role (USER, ASSISTANT, TOOL)
 * @param hasAttachments - Whether the message has file attachments
 * @param hasEmbeddedTool - Whether the message has embedded tool calls
 * @returns true if the message can be pre-rendered
 */
export function canPreRenderMessage(
  role: string,
  hasAttachments: boolean,
  hasEmbeddedTool: boolean = false
): boolean {
  // Only USER and ASSISTANT messages can be pre-rendered
  if (role !== 'USER' && role !== 'ASSISTANT') {
    return false;
  }

  // Messages with attachments need client-side handling for image display
  if (hasAttachments) {
    return false;
  }

  // Messages with embedded tools need client-side interactivity
  if (hasEmbeddedTool) {
    return false;
  }

  return true;
}
