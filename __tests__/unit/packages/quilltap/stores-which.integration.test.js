/**
 * @jest-environment node
 *
 * `quilltap stores which <file|sha256>` (#659): where content with this hash
 * is already stored, from the mount index, without the server. A local file
 * is hashed; a 64-hex-digit argument is taken as the hash.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const Database = require('better-sqlite3');

const { buildFixtureInstance, BIN, IDS } = require('../../../helpers/cli-fixture-instance');

const BYTES = Buffer.from('A brass lantern swings above the quay.\n');
const SHA = crypto.createHash('sha256').update(BYTES).digest('hex');

let fixture;
beforeAll(() => {
  fixture = buildFixtureInstance();
  // Give the fixture's one stored file a real hash: these bytes.
  const db = new Database(path.join(fixture.root, 'data', 'quilltap-mount-index.db'));
  db.prepare('UPDATE doc_mount_files SET sha256 = ? WHERE id = ?').run(SHA, IDS.file);
  db.close();
  fs.writeFileSync(path.join(fixture.root, 'lantern.txt'), BYTES);
});
afterAll(() => fixture.cleanup());

function which(target) {
  const r = spawnSync(process.execPath, [BIN, 'stores', 'which', target, '--json', '-d', fixture.root], {
    encoding: 'utf8',
    env: { ...process.env, HOME: fixture.root, USERPROFILE: fixture.root, APPDATA: fixture.root, NO_COLOR: '1' },
  });
  return JSON.parse(r.stdout);
}

describe('quilltap stores which', () => {
  it('lists the link that holds a local file\'s bytes', () => {
    const { data } = which(path.join(fixture.root, 'lantern.txt'));
    expect(data.sha256).toBe(SHA);
    expect(data.source).toBe('file');
    expect(data.matches).toHaveLength(1);
    expect(data.matches[0]).toMatchObject({ linkId: IDS.link, relativePath: 'today.md', filed: false });
  });

  it('takes a hash in place of a file, in either case', () => {
    const { data } = which(SHA.toUpperCase());
    expect(data.source).toBe('hash');
    expect(data.matches.map((m) => m.linkId)).toEqual([IDS.link]);
  });

  it('answers no matches for content not stored here', () => {
    const { data } = which('0'.repeat(64));
    expect(data.matches).toEqual([]);
  });
})
