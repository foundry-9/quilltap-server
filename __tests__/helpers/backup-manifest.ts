/**
 * Rewrites the manifest inside a real backup, so that a suite can restore one
 * that says an older version made it.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

export type ManifestFields = Record<string, unknown>;

/** The text of one file of a backup, found by the end of its path. */
export function readBackupEntry(zipPath: string, ending: string): { entry: string; text: string } {
  const entry = execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n').find((name) => name.endsWith(ending));
  if (!entry) throw new Error(`The backup holds no ${ending}`);
  return { entry, text: execFileSync('unzip', ['-p', zipPath, entry], { encoding: 'utf8' }) };
}

export function rewriteBackupManifest(zipPath: string, change: (manifest: ManifestFields) => void): void {
  const { entry, text } = readBackupEntry(zipPath, '/manifest.json');
  const manifest = JSON.parse(text) as ManifestFields;
  change(manifest);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-manifest-'));
  try {
    fs.mkdirSync(path.join(dir, path.dirname(entry)), { recursive: true });
    fs.writeFileSync(path.join(dir, entry), JSON.stringify(manifest));
    execFileSync('zip', ['-q', zipPath, entry], { cwd: dir });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The manifest of a version that wrote no list of repairs. */
export const madeBy = (appVersion: unknown) => (manifest: ManifestFields): void => {
  delete manifest.rowRepairs;
  manifest.appVersion = appVersion;
};
