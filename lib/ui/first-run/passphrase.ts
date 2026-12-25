/**
 * The passphrase rule both forms of the first-run key screen enforce: optional,
 * but confirmed and 8+ characters when given.
 *
 * @module lib/ui/first-run/passphrase
 */

export function passphraseError(passphrase: string, confirmPassphrase: string): string | null {
  if (passphrase && passphrase !== confirmPassphrase) return 'Passphrases do not match';
  if (passphrase && passphrase.length < 8) return 'Passphrase must be at least 8 characters';
  return null;
}
