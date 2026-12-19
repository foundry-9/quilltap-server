/**
 * The background-job child is bundled by esbuild into CommonJS
 * (scripts/build-standalone-overlay.mjs), which empties `import.meta`. A
 * bundled ESM package that finds its own files through `import.meta.url`
 * therefore throws the moment the child loads, in every packaged build (the
 * tarball, the Electron shell and Docker), while `npm run dev` never bundles
 * and keeps working. With the child dead every job fails: summaries,
 * embeddings, memory extraction. fontkit 3 did exactly this through
 * unicode-properties' `new URL('./data.trie', import.meta.url)`.
 *
 * This test bundles the child with the script's own flags and externals, so a
 * dependency update that brings in such a package fails here rather than at
 * run time.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

const REPO_ROOT = path.join(__dirname, '..', '..', '..');
const SCRIPT = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'build-standalone-overlay.mjs'), 'utf8');

function childFlags(): string[] {
  const match = SCRIPT.match(/const ESBUILD_CHILD = '([^']+)'/);
  if (!match) throw new Error('ESBUILD_CHILD not found in build-standalone-overlay.mjs');
  return match[1].split(/\s+/);
}

function childExternals(): string[] {
  const match = SCRIPT.match(/const CHILD_NATIVE_EXTERNALS = \[([\s\S]*?)\]/);
  if (!match) throw new Error('CHILD_NATIVE_EXTERNALS not found in build-standalone-overlay.mjs');
  return [...match[1].matchAll(/'(--external:[^']+)'/g)].map((m) => m[1]);
}

describe('background-job child bundle — import.meta', () => {
  it('turns esbuild\'s empty-import-meta warning into a build error', () => {
    expect(childFlags()).toContain('--log-override:empty-import-meta=error');
  });

  it('keeps fontkit external, since unicode-properties reads data.trie through import.meta.url', () => {
    expect(childExternals()).toContain('--external:fontkit');
  });

  it('bundles the child entry with no bundled import.meta', () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-child-bundle-'));
    try {
      const esbuild = path.join(REPO_ROOT, 'node_modules', '.bin', 'esbuild');
      const run = () =>
        execFileSync(
          esbuild,
          [
            'lib/background-jobs/child/child-entry.ts',
            ...childFlags(),
            ...childExternals(),
            '--log-level=error',
            `--outfile=${path.join(outDir, 'child-entry.js')}`,
          ],
          { cwd: REPO_ROOT, stdio: 'pipe', encoding: 'utf8' }
        );
      expect(run).not.toThrow();
    } finally {
      fs.rmSync(outDir, { recursive: true, force: true });
    }
  }, 60000);
});
