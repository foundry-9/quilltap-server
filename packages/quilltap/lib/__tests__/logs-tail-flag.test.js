/**
 * `quilltap logs --tail 0` means the whole file (issue #361).
 *
 * The flag was parsed as `parseInt(value, 10) || 100`, and 0 is falsy, so the
 * documented "0 = full file" became the default of 100 lines.
 *
 * @jest-environment node
 */

'use strict';

const { options } = require('../logs-commands');
const { parse } = require('./helpers/invoke');

/** The options `quilltap logs <argv>` hands the command. */
const parseFlags = (argv) => options(parse(['logs', ...argv]));

describe('logs --tail', () => {
  it('defaults to 100 lines', () => {
    expect(parseFlags([]).tail).toBe(100);
  });

  it('keeps 0, which means the whole file', () => {
    expect(parseFlags(['--tail', '0']).tail).toBe(0);
  });

  it('takes a positive count', () => {
    expect(parseFlags(['--tail', '250']).tail).toBe(250);
  });

  it.each(['abc', '-5', ''])('falls back to 100 for %p', (value) => {
    expect(parseFlags(['--tail', value]).tail).toBe(100);
  });
});
