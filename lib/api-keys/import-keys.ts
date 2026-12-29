/**
 * Import the keys of an opened export file.
 *
 * {@link planKeyImport} decides what becomes of each key, and the preview and
 * the import both ask it, so they agree on what a duplicate is. A key is a
 * duplicate when one is stored for the same provider (`isSameProvider`: a
 * legacy provider name and the name it resolves to are one) under the same
 * label, or when the file holds the same key twice.
 *
 * The keys are read with the strict reader: a failed read taken for "no keys"
 * would store every key a second time. The import holds the key store's lock
 * (`withKeyStoreLock`) from the read to the last write, so a key that the
 * setup wizard stores meanwhile waits, and then finds the imported one.
 *
 * @module api-keys/import-keys
 */

import { logger } from '@/lib/logger';
import { toError } from '@/lib/error-utils';
import { maskApiKey } from '@/lib/encryption';
import { publicErrorMessage } from '@/lib/public-error-text';
import { getRepositories } from '@/lib/repositories/factory';
import { isSameProvider } from '@/lib/plugins/provider-catalogue';
import type { ApiKey } from '@/lib/schemas/types';
import { withKeyStoreLock, writeNewKey } from './store-key';

const LOG_CONTEXT = 'api-keys.import-keys';

/** A key as the file has it. Any part may be missing in a damaged file. */
export interface KeyToImport {
  provider?: string;
  label?: string;
  apiKey?: string;
}

/** What becomes of a duplicate: left alone, written over the stored key, or stored under a new label. */
export type DuplicateKeyPolicy = 'skip' | 'replace' | 'rename';

/** What becomes of one key of the file. */
export type KeyImportStep =
  | { action: 'refuse' }
  /**
   * `existingId` is the stored key it repeats. `repeats` is the place in the
   * file of the key it repeats, when that is the one that is written.
   */
  | { action: 'skip'; existingId?: string; repeats?: number }
  | { action: 'replace'; existingId: string; value: string }
  | { action: 'create'; provider: string; label: string; value: string };

export interface KeyImportResult {
  imported: number;
  skipped: number;
  replaced: number;
  /** A sentence for each key that was not imported because something was wrong. */
  errors: string[];
  /** The keys that were stored or replaced. */
  keyIds: string[];
}

export interface KeyImportPreview {
  provider: string;
  label: string;
  keyPreview: string;
  isDuplicate: boolean;
  existingId?: string;
}

/** A key of the file with every part it needs, and its place in the file. */
interface FileKey {
  index: number;
  provider: string;
  label: string;
  value: string;
}

const isSameName = (a: Pick<FileKey, 'provider' | 'label'>, b: Pick<FileKey, 'provider' | 'label'>): boolean =>
  a.label === b.label && isSameProvider(a.provider, b.provider);

const isSameKey = (a: FileKey, b: FileKey): boolean => a.value === b.value && isSameName(a, b);

/**
 * How well a stored key of the same name fits a key of the file, best first.
 * The provider name as it is written comes before the value: profiles point at
 * a key by id, so a key saved as `GOOGLE_IMAGEN` is not the one to write over
 * for `GOOGLE` while a `GOOGLE` one is there.
 */
const FITS: { sameSpelling: boolean; sameValue: boolean }[] = [
  { sameSpelling: true, sameValue: true },
  { sameSpelling: true, sameValue: false },
  { sameSpelling: false, sameValue: true },
  { sameSpelling: false, sameValue: false },
];

function findFit(stored: readonly ApiKey[], key: FileKey, fit: (typeof FITS)[number]): ApiKey | undefined {
  return stored.find(
    (one) =>
      isSameName(one, key) &&
      (!fit.sameSpelling || one.provider === key.provider) &&
      (!fit.sameValue || one.key_value === key.value),
  );
}

/**
 * The stored key that each key of the file replaces, by place in the file. A
 * stored key is replaced once. Each fit is given out over the whole file before
 * the next, so no key takes the row that a later one fits better. A key that
 * the file repeats takes one row, or one for each spelling of its provider that
 * has a row of its own.
 */
function claimStoredKeys(keys: readonly FileKey[], stored: readonly ApiKey[]): Map<number, ApiKey> {
  const claims = new Map<number, ApiKey>();
  const free = [...stored];
  for (const fit of FITS) {
    for (const key of keys) {
      const settled = keys.some(
        (other) =>
          claims.has(other.index) &&
          (other === key || (isSameKey(other, key) && (!fit.sameSpelling || other.provider === key.provider))),
      );
      const match = settled ? undefined : findFit(free, key, fit);
      if (!match) continue;
      claims.set(key.index, match);
      free.splice(free.indexOf(match), 1);
    }
  }
  return claims;
}

/**
 * What becomes of each key of the file, in its order.
 *
 * Two keys of the file with one provider and label are told apart by value.
 * The same key twice is stored once. A different one never replaces a key that
 * this import writes, and is not dropped for it either: it takes another
 * stored key of that name, or a label of its own.
 */
export function planKeyImport(
  keys: readonly KeyToImport[],
  stored: readonly ApiKey[],
  policy: DuplicateKeyPolicy,
): KeyImportStep[] {
  const whole = keys.flatMap(({ provider, label, apiKey: value }, index): FileKey[] =>
    provider && label && value ? [{ index, provider, label, value }] : [],
  );
  const claims = policy === 'replace' ? claimStoredKeys(whole, stored) : new Map<number, ApiKey>();

  const labelsInUse = new Set([...stored.map((key) => key.label), ...keys.map((key) => key.label)]);
  const newLabelFor = (label: string): string => {
    let candidate = `${label} (imported)`;
    for (let counter = 2; labelsInUse.has(candidate); counter++) candidate = `${label} (imported ${counter})`;
    labelsInUse.add(candidate);
    return candidate;
  };

  const steps = keys.map((): KeyImportStep => ({ action: 'refuse' }));
  for (const key of whole) {
    const { index, provider, label, value } = key;
    const claimed = claims.get(index);
    if (claimed) {
      steps[index] = { action: 'replace', existingId: claimed.id, value };
      continue;
    }

    const isStored = stored.some((one) => isSameName(one, key));
    if (policy === 'skip' && isStored) {
      const existing = FITS.map((fit) => findFit(stored, key, fit)).find((one) => one !== undefined);
      steps[index] = { action: 'skip', existingId: existing?.id };
      continue;
    }

    // Of the same key several times, the one with a stored key to replace is written, or else the first.
    const same = whole.filter((other) => isSameKey(other, key));
    const written = same.find((other) => claims.has(other.index)) ?? same[0];
    if (written !== key) {
      steps[index] = { action: 'skip', repeats: written.index };
      continue;
    }

    const nameIsTaken = isStored || whole.some((other) => other.index < index && isSameName(other, key));
    steps[index] = { action: 'create', provider, label: nameIsTaken ? newLabelFor(label) : label, value };
  }
  return steps;
}

/** The keys of the file, masked, each with whether it is a duplicate. A failed read of the stored keys throws. */
export async function previewKeyImport(keys: readonly KeyToImport[]): Promise<KeyImportPreview[]> {
  const steps = planKeyImport(keys, await getRepositories().connections.getApiKeysOrThrow(), 'skip');
  return keys.map((key, index) => {
    const step = steps[index];
    return {
      provider: key.provider ?? '',
      label: key.label ?? '',
      keyPreview: maskApiKey(key.apiKey ?? ''),
      isDuplicate: step.action === 'skip',
      existingId: step.action === 'skip' ? step.existingId : undefined,
    };
  });
}

/**
 * Store the keys of the file. A failed read of the stored keys throws before
 * anything is written; a key that cannot be written is named in `errors`, and
 * the others go on. Never logs a key.
 */
export async function importApiKeys(
  keys: readonly KeyToImport[],
  policy: DuplicateKeyPolicy,
): Promise<KeyImportResult> {
  return withKeyStoreLock(async () => {
    const connections = getRepositories().connections;
    const stored = await connections.getApiKeysOrThrow();
    const steps = planKeyImport(keys, stored, policy);
    logger.debug('[API Keys] Planned an import of keys', {
      context: LOG_CONTEXT,
      policy,
      storedKeys: stored.length,
      steps: steps.map((step) => step.action),
    });

    const result: KeyImportResult = { imported: 0, skipped: 0, replaced: 0, errors: [], keyIds: [] };
    /** Carry out one step. False when the key was to be written and was not. */
    const carryOut = async (step: KeyImportStep, { provider, label }: KeyToImport): Promise<boolean> => {
      try {
        switch (step.action) {
          case 'refuse':
            result.errors.push('Invalid key data: missing required fields');
            return true;
          case 'skip':
            result.skipped++;
            return true;
          case 'replace': {
            const replaced = await connections.updateApiKey(step.existingId, { key_value: step.value });
            if (!replaced) {
              logger.warn('[API Keys] The key to replace is gone', { context: LOG_CONTEXT, keyId: step.existingId });
              result.errors.push(`Failed to import key "${label}": the stored key it was to replace could not be found`);
              return false;
            }
            result.keyIds.push(replaced.id);
            result.replaced++;
            return true;
          }
          case 'create': {
            const created = await writeNewKey({ provider: step.provider, label: step.label, apiKey: step.value });
            result.keyIds.push(created.id);
            result.imported++;
            return true;
          }
        }
      } catch (error) {
        logger.error('[API Keys] Failed to import key', { context: LOG_CONTEXT, provider, label }, toError(error));
        result.errors.push(`Failed to import key "${label}": ${publicErrorMessage(error)}`);
        return false;
      }
    };

    // The keys that the file repeats come last: one is skipped only once the key it repeats is written.
    const isRepeat = (step: KeyImportStep) => step.action === 'skip' && step.repeats !== undefined;
    const failed = new Set<number>();
    for (const [index, step] of steps.entries()) {
      if (!isRepeat(step) && !(await carryOut(step, keys[index]))) failed.add(index);
    }
    for (const [index, step] of steps.entries()) {
      if (step.action !== 'skip' || step.repeats === undefined) continue;
      const again = failed.has(step.repeats);
      if (again) logger.debug('[API Keys] Trying a key that the file repeats', { context: LOG_CONTEXT, index });
      if ((await carryOut(again ? steps[step.repeats] : step, keys[index])) && again) failed.delete(step.repeats);
    }
    return result;
  });
}
