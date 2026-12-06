import { createServiceLogger } from '@/lib/logging/create-logger';
import { convertPdfBufferToText } from './pdf-converter';
import { convertDocxBufferToText } from './docx-converter';

const logger = createServiceLogger('MountIndex:Converters');

export type SupportedFileType = 'pdf' | 'docx' | 'markdown' | 'txt' | 'json' | 'jsonl';

/**
 * Convert a file's bytes to the text the index chunks and searches. This is
 * the one answer to "what text does a file have", for every store: the
 * folder-backed scanner and re-chunk, the database-backed blob pipeline and
 * the operator reindex all ask here, so one file chunks the same way in
 * either kind of store.
 *
 * Text formats are their own text, Markdown headings and frontmatter
 * included: the chunker reads the headings to tell each chunk which section
 * it came from, and a converter that stripped the `#` marks (as the
 * folder-backed path once did) left every chunk without one (#400). PDF and
 * DOCX have their text extracted.
 *
 * Returns an empty string if the file type has no extractable text (images,
 * arbitrary binaries). Callers should treat an empty result as "no text
 * representation available" rather than a failure.
 */
export async function convertBufferToPlainText(
  buffer: Buffer,
  fileType: SupportedFileType,
): Promise<string> {
  switch (fileType) {
    case 'pdf':
      return convertPdfBufferToText(buffer);
    case 'docx':
      return convertDocxBufferToText(buffer);
    case 'markdown':
    case 'txt':
    case 'json':
    case 'jsonl':
      // Text formats: assume UTF-8, and keep every character (headings,
      // frontmatter, Markdown syntax) — the chunker reads the headings.
      return buffer.toString('utf-8');
    default: {
      const exhaustive: never = fileType;
      logger.warn('Unsupported file type for buffer conversion', { fileType: exhaustive });
      return '';
    }
  }
}

export { convertPdfToText, convertPdfBufferToText } from './pdf-converter';
export { convertDocxToText, convertDocxBufferToText } from './docx-converter';
export { convertMarkdownToText } from './markdown-converter';
export { convertTxtToText } from './txt-converter';
