/**
 * `quilltap file-verify` detects evicted files on macOS only (issue #359).
 *
 * The blocks*512 < size test also matches a sparse or compressed file on
 * Linux, and Windows reports no block count, so other platforms must never
 * flag a file. Mirrors the darwin gate in lib/startup/materialize-cloud-files.ts.
 *
 * @jest-environment node
 */

'use strict';

const { isDatalessStat, isDetectionSupported } = require('../file-verify-commands');

describe('file-verify evicted-file detection', () => {
  const sparse = { size: 10 * 1024 * 1024, blocks: 0 };
  const resident = { size: 4096, blocks: 8 };

  it('flags an under-allocated file on macOS', () => {
    expect(isDetectionSupported('darwin')).toBe(true);
    expect(isDatalessStat(sparse, 'darwin')).toBe(true);
    expect(isDatalessStat(resident, 'darwin')).toBe(false);
    expect(isDatalessStat({ size: 0, blocks: 0 }, 'darwin')).toBe(false);
  });

  it.each(['linux', 'win32'])('never flags a file on %s', (platform) => {
    expect(isDetectionSupported(platform)).toBe(false);
    expect(isDatalessStat(sparse, platform)).toBe(false);
    expect(isDatalessStat({ size: 4096, blocks: undefined }, platform)).toBe(false);
  });
});
