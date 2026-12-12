/**
 * What the image routes answer (API contract §5.9): the operations the CLI
 * calls or that three or more client call sites call. The handler builds its
 * body as the type named here, and each client reads it as that type.
 *
 * Data layer: types only.
 */

/** The image `POST /api/v1/images` stored: an upload or a URL import. */
export interface CreatedImage {
  /** The stored file's link id. */
  id: string;
  userId: string;
  filename: string;
  /** The URL path its bytes are served from. */
  filepath: string;
  /** The source URL of an import; null for an upload. */
  url: string | null;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  source: 'import' | 'upload';
  createdAt: string;
  updatedAt: string;
  /** The tags the request asked for, as it sent them. */
  tags: Array<{ tagType: 'CHARACTER' | 'CHAT' | 'THEME'; tagId: string }>;
}

/** `POST /api/v1/images` (201). */
export interface ImageCreatedResponse {
  data: CreatedImage;
}
