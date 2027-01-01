/**
 * `lib/utils/semver.ts`: version precedence by the semver 2.0.0 rules (#576).
 * A prerelease is lower than its release; prerelease identifiers compare
 * numerically when both are numeric, numeric below alphanumeric, and a longer
 * list wins when the shorter is its prefix; build metadata is ignored. The
 * version guard compares with the `semver` package, so the two must agree on
 * Quilltap's own versions (`4.17.0-dev.105`, `4.16.1-bugfix.3`).
 */

import semver from 'semver';
import { compareVersions, isOlderThanInstance, isPrerelease, parseVersion } from '@/lib/utils/semver';

/** Each version is lower than the next (the semver 2.0.0 specification's own example, extended). */
const ASCENDING = [
  '0.9.9',
  '1.0.0-0',
  '1.0.0-alpha',
  '1.0.0-alpha.1',
  '1.0.0-alpha.beta',
  '1.0.0-beta',
  '1.0.0-beta.2',
  '1.0.0-beta.11',
  '1.0.0-rc.1',
  '1.0.0',
  '1.0.1-dev.1',
  '1.0.1',
  '1.2.0-beta.1',
  '1.2.0',
  '2.0.0-rc.1',
  '2.0.0',
  '10.0.0',
];

/** Quilltap's own versions, lowest first. */
const QUILLTAP_ASCENDING = [
  '4.16.0',
  '4.16.1-bugfix.3',
  '4.16.1-bugfix.12',
  '4.16.1',
  '4.17.0-dev.9',
  '4.17.0-dev.105',
  '4.17.0-dev.106',
  '4.17.0',
];

describe('compareVersions', () => {
  it('orders a prerelease below its release (#576)', () => {
    expect(compareVersions('1.2.0-beta.1', '1.2.0')).toBe(-1);
    expect(compareVersions('1.2.0', '1.2.0-beta.1')).toBe(1);
    expect(compareVersions('2.0.0-rc.1', '2.0.0')).toBe(-1);
  });

  it('orders every pair of the ascending list as listed', () => {
    for (const list of [ASCENDING, QUILLTAP_ASCENDING]) {
      for (let i = 0; i < list.length; i += 1) {
        for (let j = 0; j < list.length; j += 1) {
          const expected = i < j ? -1 : i > j ? 1 : 0;
          expect([list[i], list[j], compareVersions(list[i], list[j])]).toEqual([list[i], list[j], expected]);
        }
      }
    }
  });

  it('compares numeric identifiers as numbers, not text', () => {
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.11')).toBe(-1);
    expect(compareVersions('4.17.0-dev.99', '4.17.0-dev.105')).toBe(-1);
  });

  it('puts a numeric identifier below an alphanumeric one', () => {
    expect(compareVersions('1.0.0-1', '1.0.0-alpha')).toBe(-1);
    expect(compareVersions('1.0.0-alpha.1', '1.0.0-alpha.beta')).toBe(-1);
  });

  it('lets the longer identifier list win when the shorter is its prefix', () => {
    expect(compareVersions('1.0.0-alpha', '1.0.0-alpha.1')).toBe(-1);
    expect(compareVersions('1.0.0-alpha.1.0', '1.0.0-alpha.1')).toBe(1);
  });

  it('ignores build metadata', () => {
    expect(compareVersions('1.0.0+build.1', '1.0.0+build.2')).toBe(0);
    expect(compareVersions('1.0.0-beta+exp.sha.5114f85', '1.0.0-beta')).toBe(0);
    expect(compareVersions('1.0.0+20130313144700', '1.0.0-rc.1')).toBe(1);
  });

  it('accepts a leading v, as before', () => {
    expect(compareVersions('v1.2.0', '1.2.0')).toBe(0);
    expect(compareVersions('v1.2.0-beta.1', 'v1.2.0')).toBe(-1);
  });

  it('agrees with the semver package (the version guard) on every pair', () => {
    const all = [...ASCENDING, ...QUILLTAP_ASCENDING];
    for (const a of all) {
      for (const b of all) {
        expect([a, b, compareVersions(a, b)]).toEqual([a, b, semver.compare(a, b)]);
      }
    }
  });

  it('still falls back to text order when either side is not a version', () => {
    expect(compareVersions('abc', 'abd')).toBe('abc'.localeCompare('abd'));
    expect(compareVersions('unknown', '1.0.0')).toBe('unknown'.localeCompare('1.0.0'));
  });
});

describe('parseVersion', () => {
  it('still returns only the release numbers', () => {
    expect(parseVersion('1.2.3-beta.1+build')).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion('not a version')).toBeNull();
  });
});

describe('isPrerelease', () => {
  it('is true only for a version with a prerelease part', () => {
    expect(isPrerelease('1.2.0-beta.1')).toBe(true);
    expect(isPrerelease('v4.17.0-dev.105')).toBe(true);
    expect(isPrerelease('1.2.0')).toBe(false);
    expect(isPrerelease('1.2.0+build.7')).toBe(false);
    expect(isPrerelease('not-a-version')).toBe(false);
  });
});

describe('isOlderThanInstance', () => {
  const ODD = ['1.2', '1.2.3.4', '01.2.3', '1.2.3-', '1.2.3-beta..1', '1.2.3-01', '1.2.3 extra', 'unknown', 'v1.2.3', '1.2.3+build.7', '1.2.3-x-y.7', ' 1.2.3', '1.2.3\n', '1.2. 3'];

  it("is the semver package's answer, and false when either side is not a version", () => {
    const all = [...ASCENDING, ...QUILLTAP_ASCENDING, ...ODD];
    for (const mine of all) {
      for (const stored of all) {
        const expected = Boolean(semver.valid(mine) && semver.valid(stored) && semver.lt(mine, stored));
        expect([mine, stored, isOlderThanInstance(mine, stored)]).toEqual([mine, stored, expected]);
      }
    }
  });

  it('is false when either side is missing', () => {
    expect(isOlderThanInstance('5.1.0', null)).toBe(false);
    expect(isOlderThanInstance(undefined, '5.1.0')).toBe(false);
    expect(isOlderThanInstance('5.1.0', '')).toBe(false);
  });
});
