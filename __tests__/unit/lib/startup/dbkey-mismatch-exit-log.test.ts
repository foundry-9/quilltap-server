/**
 * The reason a wrong ENCRYPTION_MASTER_PEPPER stops the server reaches the log
 * files (#1073). `provisionDbKey` calls `process.exit(1)` in the same turn as
 * its log call, so this runs it in a real process and reads the files after it
 * has gone.
 */

import { spawnSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';

import { hashPepper } from '@/lib/startup/pepper-crypto';

const REPO_ROOT = path.resolve(__dirname, '../../../..');
const FATAL = 'FATAL: ENCRYPTION_MASTER_PEPPER does not match stored pepper hash in .dbkey file';

describe('a key mismatch at start-up', () => {
  let root: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qt-dbkey-mismatch-'));
    fs.mkdirSync(path.join(root, 'data'));
    // Only the hash is read before the mismatch is found.
    fs.writeFileSync(
      path.join(root, 'data', 'quilltap.dbkey'),
      JSON.stringify({ pepperHash: hashPepper('the-pepper-that-was-stored') }),
    );
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('exits with status 1 and leaves the reason in combined.log and error.log', () => {
    const script = path.join(root, 'provision.cts');
    fs.writeFileSync(
      script,
      `require(${JSON.stringify(path.join(REPO_ROOT, 'lib/startup/dbkey.ts'))}).provisionDbKey()
        .then(() => process.exit(7), () => process.exit(8));\n`,
    );
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      QUILLTAP_DATA_DIR: root,
      ENCRYPTION_MASTER_PEPPER: 'a-different-pepper',
      LOG_OUTPUT: 'file',
      LOG_LEVEL: 'info',
    };
    for (const key of ['LOG_FILE_PATH', 'NODE_OPTIONS', 'QUILLTAP_JOB_CHILD']) delete env[key];

    const result = spawnSync(
      process.execPath,
      ['--import', 'tsx', script],
      { cwd: REPO_ROOT, env: { ...env, TSX_TSCONFIG_PATH: path.join(REPO_ROOT, 'tsconfig.json') }, encoding: 'utf8' },
    );

    expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 1, stderr: '' });
    for (const name of ['combined.log', 'error.log']) {
      const messages = fs.readFileSync(path.join(root, 'logs', name), 'utf8')
        .split('\n').filter(Boolean).map((l) => (JSON.parse(l) as { message: string }).message);
      expect(messages.filter((m) => m.startsWith(FATAL))).toHaveLength(1);
    }
    expect(result.stdout).not.toContain('FATAL');
  }, 60_000);
});
