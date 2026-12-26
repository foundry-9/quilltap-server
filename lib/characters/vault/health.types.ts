/**
 * The vault health report's shape, as `?action=vault-health` answers it. Types
 * only, so the browser reads it without the server code that makes it
 * (`./health.ts`, which re-exports it).
 *
 * @module characters/vault/health.types
 */

export interface VaultFileHealth {
  path: string;
  /** A populated vault always holds it. */
  keystone: boolean;
  present: boolean;
  /** Null when absent; false with `error` when present but unreadable. */
  parses: boolean | null;
  error?: string;
}

export interface CharacterVaultHealth {
  characterId: string;
  mountPointId: string | null;
  /** The row names a vault and the vault exists. */
  linked: boolean;
  /**
   * The character opens: linked, and the anchor is present and parses. (A
   * list read still shows a character whose anchor will not parse, with its
   * settings at their defaults; the single read behind its page refuses it.)
   */
  readable: boolean;
  files: VaultFileHealth[];
  /**
   * What `repair-vault` would seed: absent files it is allowed to write, and
   * `properties.json` when an upload that is not a document holds its path
   * (the repair renames the upload first).
   */
  repairable: string[];
  /** Other present files that fail to parse — the operator's to fix; never rewritten. */
  needsAttention: string[];
}
