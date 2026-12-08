/**
 * @jest-environment node
 *
 * A reader that closes the CLI's stdout early (`quilltap … | head -1`) ends
 * the command quietly: no EPIPE stack trace, and the status the command
 * earned (0 for a success, the error's own status for a failure). Other
 * write errors still surface. The guard lives in lib/cli/output.js; the exit
 * in bin/quilltap.js.
 */

const path = require('path');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');

const { BIN, QUILLTAP_PKG } = require('../../../helpers/cli-fixture-instance');

/** Run the CLI, closing its stdout as soon as the first bytes arrive. */
function runAndCloseEarly(argv) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, ...argv], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NO_COLOR: '1' } });
    let stderr = '';
    child.stderr.on('data', (c) => { stderr += c; });
    child.stdout.once('data', () => child.stdout.destroy());
    child.on('close', (code, signal) => resolve({ code, signal, stderr }));
  });
}

describe('a reader that closes stdout early', () => {
  // `commands --json` is larger than a pipe's buffer, so the CLI is still
  // writing when the reader goes away.
  it('a successful command exits 0 with nothing on stderr', async () => {
    const r = await runAndCloseEarly(['commands', '--json']);
    expect(r.signal).toBeNull();
    expect(r.stderr).not.toMatch(/EPIPE|at .*\.js:\d+/);
    expect(r.code).toBe(0);
  }, 30000);

  it('text output too', async () => {
    const r = await runAndCloseEarly(['completion', 'bash']);
    expect(r.stderr).toBe('');
    expect(r.code).toBe(0);
  }, 30000);
});

describe('the stream guard', () => {
  it('EPIPE on stdout marks the pipe closed and calls the listeners once; on stderr it only stops stderr; any other error is thrown', () => {
    jest.isolateModules(() => {
      const output = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'output'));
      const stream = new EventEmitter();
      const errStream = new EventEmitter();
      output.guardProcessStreams([stream, errStream]);
      const seen = jest.fn();
      output.onPipeClosed(seen);
      expect(output.isPipeClosed()).toBe(false);

      // EPIPE on stderr stops stderr writes only; stdout and the command go on.
      errStream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      expect(output.isStderrClosed()).toBe(true);
      expect(output.isPipeClosed()).toBe(false);
      expect(seen).not.toHaveBeenCalled();

      const eio = Object.assign(new Error('write EIO'), { code: 'EIO' });
      expect(() => stream.emit('error', eio)).toThrow('write EIO');
      expect(output.isPipeClosed()).toBe(false);

      stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
      expect(output.isPipeClosed()).toBe(true);
      expect(seen).toHaveBeenCalledTimes(1);

      // Once closed, the envelope is not written to stdout again.
      const write = jest.spyOn(process.stdout, 'write').mockImplementation(() => true);
      try {
        output.writeEnvelope({ ok: true });
        expect(write).not.toHaveBeenCalled();
      } finally {
        write.mockRestore();
      }
    });
  });
});
