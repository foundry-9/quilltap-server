// Smoke test for the production Docker image, run inside it by the image-scan
// step of the release checklist (image-scan.md):
//
//   docker run --rm -v "$PWD/.claude/release-checklist/image-smoke.js:/app/smoke.js:ro" \
//     --entrypoint node <image> /app/smoke.js
//
// It loads every native module the image ships and does one real thing with
// each, then checks the parts of Node a change of base image or of Node itself
// could break: time zones and locales (ICU), and HTTPS with Node's own
// certificate store. It prints one JSON object and exits 0, or says what failed
// and exits 1. It lives in /app so that require() finds /app/node_modules.
const fs = require('fs');
const os = require('os');
const path = require('path');

const out = {
  node: `${process.version} openssl ${process.versions.openssl} icu ${process.versions.icu}`,
  arch: process.arch,
};

function cipherRoundTrip(Database) {
  const file = path.join(os.tmpdir(), `image-smoke-${process.pid}.db`);
  const open = () => {
    const db = new Database(file);
    db.pragma("cipher='chacha20'");
    db.pragma("key='image smoke'");
    return db;
  };
  try {
    const written = open();
    written.exec('create table t(x); insert into t values (42)');
    written.close();
    const read = open();
    const value = read.prepare('select x from t').get().x;
    read.close();
    let plainRefused = false;
    try {
      new Database(file).prepare('select x from t').get();
    } catch {
      plainRefused = true;
    }
    return { value, plainRefused };
  } finally {
    fs.rmSync(file, { force: true });
  }
}

function runInPty(pty) {
  return new Promise((resolve) => {
    const term = pty.spawn('/bin/bash', ['-c', 'echo pty-$((6*7))'], { cols: 80, rows: 24 });
    let text = '';
    term.onData((data) => {
      text += data;
    });
    term.onExit(({ exitCode }) => resolve(`${text.trim()} exit ${exitCode}`));
  });
}

async function main() {
  const Database = require('better-sqlite3');
  out.sqlite = new Database(':memory:').prepare('select sqlite_version() v').get().v;
  const cipher = cipherRoundTrip(Database);
  out.cipherRoundTrip = cipher.value;
  out.encryptedOnDisk = cipher.plainRefused;

  const { createCanvas } = require('@napi-rs/canvas');
  const canvas = createCanvas(64, 64);
  const context = canvas.getContext('2d');
  context.fillStyle = '#c33';
  context.fillRect(0, 0, 64, 64);
  const png = canvas.toBuffer('image/png');
  out.canvasPngBytes = png.length;

  const sharp = require('sharp');
  out.sharpWebpBytes = (await sharp(png).resize(32).webp().toBuffer()).length;

  out.pty = await runInPty(require('node-pty'));

  out.timeZone = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    timeZoneName: 'long',
  }).format(new Date(Date.UTC(2026, 6, 1)));
  out.locale = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' }).format(1234.5);

  try {
    out.httpsStatus = (await fetch('https://registry.npmjs.org/-/ping')).status;
  } catch (error) {
    // No network is not the image's fault; a certificate error is.
    out.httpsStatus = `failed: ${error.cause?.code ?? error.message}`;
  }

  const failures = [];
  if (out.cipherRoundTrip !== 42) failures.push('the encrypted database did not read back');
  if (!out.encryptedOnDisk) failures.push('the database file opened without its key');
  if (!out.canvasPngBytes) failures.push('@napi-rs/canvas drew nothing');
  if (!out.sharpWebpBytes) failures.push('sharp produced nothing');
  if (out.pty !== 'pty-42 exit 0') failures.push(`node-pty: ${out.pty}`);
  if (!out.timeZone.includes('Central Daylight Time')) failures.push(`time zone data: ${out.timeZone}`);
  if (!out.locale.startsWith('1.234,50')) failures.push(`locale data: ${out.locale}`);
  if (typeof out.httpsStatus === 'string' && /CERT|SSL|TLS/i.test(out.httpsStatus)) {
    failures.push(`HTTPS: ${out.httpsStatus}`);
  }

  console.log(JSON.stringify(out, null, 2));
  if (failures.length > 0) {
    console.error(`IMAGE SMOKE FAILED:\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
  console.log('image smoke passed');
}

main().catch((error) => {
  console.error('IMAGE SMOKE FAILED:', error);
  process.exit(1);
});
