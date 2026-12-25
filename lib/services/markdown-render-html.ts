/**
 * Markdown to HTML: the one pipeline behind every pre-rendered message.
 *
 * The server calls it through `lib/services/markdown-renderer.service.ts`
 * (which adds the logger and the fallback on an error); the Angular app
 * imports it directly (`web/src/app/editor/markdown/markdown-view.ts`). It is
 * browser-safe: it imports no logger and nothing of Node's, so the two cannot
 * drift by being two files. It sits here, beside markdown-postprocess.ts,
 * and not in lib/markdown/, because it imports the roleplay layer (lib/chat/)
 * and the post-processing, which the layer map puts above lib/markdown/.
 *
 * Features:
 * - Markdown to HTML conversion with GFM support
 * - Syntax highlighting for code blocks
 * - KaTeX math rendering ($$…$$ and \(...\)/\[...\] — see lib/markdown/math.ts)
 * - Roleplay pattern processing (dialogue, narration, OOC, inner monologue)
 * - Paragraph-level dialogue detection
 * - Optional render-time curly quotes (see lib/markdown/typography.ts)
 *
 * The HTML it returns is not sanitised beyond the URL allowlist of
 * lib/markdown/safe-urls.ts: raw HTML in the Markdown is dropped by remark-rehype
 * (a table cell's `<br>` aside), and a browser caller still passes the result
 * through its sanitising door.
 *
 * @module services/markdown-render-html
 */

import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkRehype, { type Options as RemarkRehypeOptions } from 'remark-rehype';
import rehypeStringify from 'rehype-stringify';
import rehypeHighlight from 'rehype-highlight';
import rehypeKatex from 'rehype-katex';
import { rehypeSafeUrls } from '@/lib/markdown/safe-urls';
import { remarkPluginsFor } from '@/lib/markdown/remark-plugins';
import { normalizeMathDelimiters } from '@/lib/markdown/math';
import { shouldCurlQuotes } from '@/lib/markdown/typography';
import type { RenderingPattern, DialogueDetection } from '@/lib/schemas/template.types';
import {
  DEFAULT_RENDERING_PATTERNS,
  DEFAULT_DIALOGUE_DETECTION,
  compileRenderingPatterns,
  escapeMarkdownInBrackets,
} from '@/lib/chat/roleplay-rendering';
import {
  applyRoleplayPatterns,
  applyDialogueDetection,
  applyLineScopedClasses,
  applyWrapBlockClasses,
  escapeHtml,
} from '@/lib/services/markdown-postprocess';
import { linkifyBareQtapUris } from '@/lib/chat/qtap-linkify';

// ============================================================================
// TYPES
// ============================================================================

export interface MarkdownRenderOptions {
  /** Patterns for styling roleplay text in message content */
  renderingPatterns?: RenderingPattern[];
  /** Optional dialogue detection for paragraph-level styling */
  dialogueDetection?: DialogueDetection | null;
  /**
   * `smartTypographySettings.displayQuotes` — curl straight quotes on the way to
   * the screen. Presentational only: `content` is never modified, so the model,
   * the embeddings and every export still see what the writer typed. A template
   * that would be broken by curling overrides this — see `shouldCurlQuotes`.
   */
  displayQuotes?: boolean;
}

// ============================================================================
// MARKDOWN PROCESSOR
// ============================================================================

type NodeHandler = NonNullable<NonNullable<RemarkRehypeOptions['handlers']>['html']>;

/**
 * Raw HTML is dropped, but for a `<br>` in a table cell: Markdown has no other
 * line break there, and it is what the editor writes for one
 * (`lib/editor/lexical/table-transformer.ts`). Dropped, it would run the words
 * on either side of it together.
 */
const tableCellBreak: NodeHandler = (_state, node: { value: string }, parent) =>
  parent?.type === 'tableCell' && /^<br\s*\/?>$/i.test(node.value)
    ? { type: 'element', tagName: 'br', properties: {}, children: [] }
    : undefined;

/**
 * Create a unified markdown processor.
 * This is cached to avoid recreating the processor for each message.
 */
function createMarkdownProcessor(curlQuotes: boolean) {
  // The remark half is the one ordered list in lib/markdown/remark-plugins.ts.
  const processor = unified()
    .use(remarkParse)
    .use(remarkPluginsFor(curlQuotes));

  return processor
    .use(remarkRehype, { handlers: { html: tableCellBreak } })
    // URL protocol allowlist + link hardening (lib/markdown/safe-urls.ts).
    .use(rehypeSafeUrls)
    .use(rehypeKatex)
    .use(rehypeHighlight, {
      // Don't auto-detect language for unlabeled code blocks - causes incorrect
      // highlighting (e.g., detecting VB.NET for plain text prompts).
      // Code blocks with explicit language tags will still be highlighted.
      ignoreMissing: true,
      detect: false,
    })
    .use(rehypeStringify);
}

// Cached processor instances — one per typographer state, because the plugin
// list is fixed at construction time. Two booleans, two processors; reset to
// null when the pipeline changes.
const cachedProcessors: {
  plain: ReturnType<typeof createMarkdownProcessor> | null;
  curled: ReturnType<typeof createMarkdownProcessor> | null;
} = { plain: null, curled: null };

function getProcessor(curlQuotes: boolean) {
  const slot = curlQuotes ? 'curled' : 'plain';
  if (!cachedProcessors[slot]) {
    cachedProcessors[slot] = createMarkdownProcessor(curlQuotes);
  }
  return cachedProcessors[slot];
}

// ============================================================================
// MAIN RENDER FUNCTION
// ============================================================================

/**
 * Render markdown content to HTML with roleplay pattern support.
 *
 * It rejects when the pipeline throws; the caller decides how to say so and
 * shows {@link markdownFallbackHtml} instead.
 *
 * @param content - Raw markdown content
 * @param options - Rendering options including patterns and dialogue detection
 * @returns HTML string, without the outer container
 */
export async function renderMarkdownHtml(
  content: string,
  options: MarkdownRenderOptions = {}
): Promise<string> {
  const {
    renderingPatterns = DEFAULT_RENDERING_PATTERNS,
    dialogueDetection = DEFAULT_DIALOGUE_DETECTION,
    displayQuotes = false,
  } = options;

  // Step 1: Compile patterns. `dialogueConfig` is resolved here rather than at
  // step 8 because the typographer's suppression check needs the SAME config
  // the dialogue pass will eventually use — an explicit `null` means the
  // fallback, not "no dialogue detection".
  const patterns = renderingPatterns.length > 0 ? renderingPatterns : DEFAULT_RENDERING_PATTERNS;
  const compiledRules = compileRenderingPatterns(patterns);
  const dialogueConfig = dialogueDetection || DEFAULT_DIALOGUE_DETECTION;

  // Step 2: Trim leading/trailing whitespace — a leading tab triggers markdown's
  // indented code block rule, rendering the whole message as preformatted text
  const trimmedContent = content.trim();

  // Step 2.5: Normalize `\(...\)`/`\[...\]` math delimiters to `$$` form. Must
  // run before bracket escaping (which would otherwise claim `\[...\]`).
  const mathNormalizedContent = normalizeMathDelimiters(trimmedContent);

  // Step 3: Escape markdown inside roleplay brackets
  const escapedContent = escapeMarkdownInBrackets(mathNormalizedContent, patterns);

  // Step 3.5: Upgrade any surfaced bare qtap:// URI to markdown-link form.
  // So Librarian/Lantern/Aurora announcement bodies stay clickable.
  const linkifiedContent = linkifyBareQtapUris(escapedContent);

  // Step 4: Convert markdown to HTML. The typographer, when on, runs inside
  // this step and therefore BEFORE the roleplay layer below — which is why a
  // template whose patterns match a literal straight quote must suppress it.
  const curlQuotes = shouldCurlQuotes({
    displayQuotes,
    renderingPatterns: patterns,
    dialogueDetection: dialogueConfig,
  });
  const processor = getProcessor(curlQuotes);
  const file = await processor.process(linkifiedContent);
  let html = String(file);

  // Step 5: Wrap whole-block hidden-delimiter wraps in a styled span. Runs
  // before inline patterns so the stripped delimiters can't be re-matched, and
  // so the wrap's inner markdown (already real HTML) is preserved.
  html = applyWrapBlockClasses(html, compiledRules);

  // Step 6: Apply inline roleplay patterns
  html = applyRoleplayPatterns(html, compiledRules);

  // Step 7: Apply whole-line (line-scoped) classes to block elements
  html = applyLineScopedClasses(html, compiledRules);

  // Step 8: Apply dialogue detection
  html = applyDialogueDetection(html, dialogueConfig);

  // Step 9: Wrap in container div with appropriate classes
  // Note: We don't add the outer container class here - the client handles that
  return html;
}

/**
 * What a caller shows when {@link renderMarkdownHtml} rejects: the content as
 * plain text, escaped, in one paragraph.
 */
export function markdownFallbackHtml(content: string): string {
  return `<p>${escapeHtml(content)}</p>`;
}
