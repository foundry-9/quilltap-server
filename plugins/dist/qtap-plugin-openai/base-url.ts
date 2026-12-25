/**
 * Where the OpenAI plugin sends its requests: the one place that names OpenAI's
 * address or reads `OPENAI_BASE_URL`. Chat, pictures, the key checks, the model
 * lists, embeddings and moderation all ask here.
 */

const OPENAI_API_BASE = 'https://api.openai.com/v1';

/**
 * The API root, `/v1` included, with no trailing slash: the caller's own
 * address if it has one, else `OPENAI_BASE_URL` (read at each call; blank
 * counts as unset, as in OpenAI's SDK), else OpenAI's.
 */
export function openAIBaseUrl(own?: string): string {
  return (own?.trim() || process.env.OPENAI_BASE_URL?.trim() || OPENAI_API_BASE).replace(/\/+$/, '');
}
