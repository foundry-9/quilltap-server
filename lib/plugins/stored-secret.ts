/**
 * What the API answers in place of a plugin setting that holds a secret and
 * has a stored value. A stored secret is never sent back; sending the
 * placeholder back unchanged means "keep what is stored".
 *
 * It is never a real value: `set-config` does not store it in a secret field.
 *
 * Pure and import-free, so the settings form reads the same constant the
 * route writes (`lib/plugins/config-secrets.ts` does the masking).
 *
 * @module plugins/stored-secret
 */

export const STORED_SECRET_PLACEHOLDER = '__stored_secret__';

/** True when a config value is the placeholder for a stored secret. */
export function isStoredSecretPlaceholder(value: unknown): boolean {
  return value === STORED_SECRET_PLACEHOLDER;
}
