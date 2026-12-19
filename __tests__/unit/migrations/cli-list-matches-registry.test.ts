/**
 * The migration list `quilltap migrations` reads is the runner's registry
 * (#760).
 *
 * The CLI cannot load the TypeScript registry, so
 * packages/quilltap/lib/migrations-source.js parses migrations/scripts/index.ts
 * as text. Its `--check` in `npm run lint` only compares the generated file
 * with the same parser's output, so a migration the parser cannot read was
 * missing from both and nothing noticed: four migrations defined two to a
 * file were absent, and the CLI reported them as retired on every instance
 * that had run them.
 *
 * Guards: packages/quilltap/lib/migrations-source.js
 */

import path from 'path';
import { migrations } from '../../../migrations/scripts';

const { extractMigrationsFromSource } = require('../../../packages/quilltap/lib/migrations-source.js');
const generated: Array<{ id: string; description: string }> = require('../../../packages/quilltap/lib/migrations.generated.js');

const scriptsDir = path.join(process.cwd(), 'migrations', 'scripts');

describe('the CLI migration list', () => {
  it('holds exactly the ids of the registry, in the same order', () => {
    const parsed: Array<{ id: string }> = extractMigrationsFromSource(scriptsDir);
    expect(parsed.map((m) => m.id)).toEqual(migrations.map((m) => m.id));
  });

  it('is what the generated file ships', () => {
    expect(generated.map((m) => m.id)).toEqual(migrations.map((m) => m.id));
  });

  it('lists the four migrations that are defined two to a file', () => {
    const ids = new Set(generated.map((m) => m.id));
    for (const id of [
      'realign-file-entry-sha256-v1',
      'realign-file-entry-sha256-v2',
      'repair-files-mime-and-size-from-mount-blob-v1',
      'repair-files-mime-and-size-from-mount-blob-v2',
    ]) {
      expect(ids.has(id)).toBe(true);
    }
  });
});
