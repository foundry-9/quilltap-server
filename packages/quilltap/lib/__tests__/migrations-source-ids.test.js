/**
 * `quilltap migrations status` compares the ledger against the ids it reads
 * out of `migrations/scripts/*.ts`. Most migrations declare their id through a
 * `MIGRATION_ID` constant rather than a string literal; when the reader only
 * understood literals, every one of those vanished from "source" and showed up
 * as "retired" on any instance that had run it.
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { extractMigrationId, extractMigrationsFromSource, loadMigrationList } = require('../migrations-source');

describe('extractMigrationId', () => {
  it('reads a string-literal id', () => {
    expect(extractMigrationId(`export const m = {\n  id: 'foo-v1',\n};`)).toBe('foo-v1');
  });

  it('resolves an id declared through MIGRATION_ID', () => {
    const src = `const MIGRATION_ID = 'bar-v1';\nexport const m = {\n  id: MIGRATION_ID,\n};`;
    expect(extractMigrationId(src)).toBe('bar-v1');
  });

  it('accepts a typed MIGRATION_ID constant', () => {
    const src = `const MIGRATION_ID: string = 'baz-v1'\nexport const m = {\n  id: MIGRATION_ID,\n};`;
    expect(extractMigrationId(src)).toBe('baz-v1');
  });

  it('returns null when no id is declared', () => {
    expect(extractMigrationId('export const nothing = 1;')).toBeNull();
  });

  // #760: a file that defines two migrations gave both the first one's id.
  it('reads each export\'s own id from a file that defines two migrations', () => {
    const src = [
      'function make(meta) { return { ...meta, run() { return { id: meta.id }; } }; }',
      "export const fooMigration = make({\n  id: 'foo-v1',\n});",
      "export const fooV2Migration = make({\n  id: 'foo-v2',\n});",
    ].join('\n\n');
    expect(extractMigrationId(src, 'fooMigration')).toBe('foo-v1');
    expect(extractMigrationId(src, 'fooV2Migration')).toBe('foo-v2');
    expect(extractMigrationId(src)).toBe('foo-v1');
  });

  it('falls back to the first id in the file when the named export holds none', () => {
    const src = `const m = {\n  id: 'qux-v1',\n};\nexport const quxMigration = m;`;
    expect(extractMigrationId(src, 'quxMigration')).toBe('qux-v1');
    expect(extractMigrationId(src, 'notThere')).toBe('qux-v1');
  });
});

describe('extractMigrationsFromSource', () => {
  const os = require('os');
  let dir;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-migrations-source-'));
    fs.writeFileSync(path.join(dir, 'one.ts'), "export const oneMigration = {\n  id: 'one-v1',\n};\n");
    fs.writeFileSync(
      path.join(dir, 'pair.ts'),
      "export const pairMigration = make({\n  id: 'pair-v1',\n});\n\nexport const pairV2Migration = make({\n  id: 'pair-v2',\n});\n"
    );
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  // #760: an import of two names over several lines was not read at all.
  it('reads a multi-line import of two migrations, each with its own description', () => {
    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      [
        "import type { Migration } from '../types';",
        '// The first one',
        "import { oneMigration } from './one';",
        '// The pair, first version',
        'import {',
        '  pairMigration,',
        '  // The pair, second version',
        '  pairV2Migration,',
        "} from './pair';",
        '',
        'export const migrations: Migration[] = [',
        '  oneMigration,',
        '  pairMigration,',
        '  pairV2Migration,',
        '];',
      ].join('\n')
    );

    expect(extractMigrationsFromSource(dir)).toEqual([
      { id: 'one-v1', description: 'The first one' },
      { id: 'pair-v1', description: 'The pair, first version' },
      { id: 'pair-v2', description: 'The pair, second version' },
    ]);
  });

  it('does not borrow a comment that is not directly above the import', () => {
    fs.writeFileSync(
      path.join(dir, 'index.ts'),
      [
        '// A comment about something else',
        "import type { Migration } from '../types';",
        "import { oneMigration } from './one';",
        'export const migrations: Migration[] = [',
        '  oneMigration,',
        '];',
      ].join('\n')
    );

    expect(extractMigrationsFromSource(dir)).toEqual([{ id: 'one-v1', description: 'one-v1' }]);
  });
});

describe('every migration script yields an id', () => {
  const scriptsDir = path.join(__dirname, '..', '..', '..', '..', 'migrations', 'scripts');
  const files = fs.existsSync(scriptsDir)
    ? fs.readdirSync(scriptsDir).filter((f) => f.endsWith('.ts') && f !== 'index.ts')
    : [];

  it('finds the migration scripts', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('extracts an id from each one', () => {
    const missing = files.filter(
      (f) => !extractMigrationId(fs.readFileSync(path.join(scriptsDir, f), 'utf8'))
    );
    expect(missing).toEqual([]);
  });
});

describe('the migration list an npm-installed CLI reads (issue #362)', () => {
  const scriptsDir = path.join(__dirname, '..', '..', '..', '..', 'migrations', 'scripts');

  it('ships a generated list that matches the source', () => {
    expect(require('../migrations.generated.js')).toEqual(extractMigrationsFromSource(scriptsDir));
  });

  it('falls back to the generated list when there is no source folder', () => {
    const list = loadMigrationList(path.join(__dirname, 'no-such-folder'));
    expect(list).toBe(require('../migrations.generated.js'));
    expect(list.length).toBeGreaterThan(100);
  });
});
