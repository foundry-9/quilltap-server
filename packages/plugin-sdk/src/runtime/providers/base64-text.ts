/**
 * Text that may arrive base64-encoded.
 *
 * A text-file attachment's `data` may hold the raw text or a base64 encoding
 * of it. `Buffer.from(s, 'base64')` never throws: it quietly mangles input
 * that is not base64 (`"hello"` becomes garbage, `"x=1"` becomes nothing), so
 * a bare try/catch cannot tell the two apart. {@link decodeBase64Text}
 * decodes, re-encodes and compares instead.
 *
 * @module @quilltap/plugin-sdk/runtime/providers/base64-text
 */

/**
 * The text a `data` string carries: decoded when it round-trips as base64
 * (padding and whitespace aside), else the string as given.
 *
 * Plain text that happens to be valid base64 of the right length (`"Note"`)
 * is decoded too; a caller that can tell from elsewhere (a newline, a
 * character outside the base64 alphabet) should check first.
 *
 * @param data - Raw text or base64 of it
 * @returns The text
 */
export function decodeBase64Text(data: string): string {
  const normalize = (s: string): string => s.replace(/\s+/g, '').replace(/=+$/, '');
  const decoded = Buffer.from(data, 'base64');
  if (normalize(decoded.toString('base64')) === normalize(data)) {
    return decoded.toString('utf-8');
  }
  return data;
}
