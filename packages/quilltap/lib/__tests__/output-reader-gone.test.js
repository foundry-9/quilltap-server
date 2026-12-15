/**
 * #644: a reader that closes stdout early can make the next write fail with
 * ENOTCONN rather than EPIPE (on macOS a child's stdio is a Unix socket).
 * Both mean the reader has gone; anything else is still thrown. The stream
 * guard keeps module state, so each case loads a fresh copy.
 */
const { EventEmitter } = require('events');

function freshOutput() {
  let mod;
  jest.isolateModules(() => {
    mod = require('../cli/output');
  });
  return mod;
}

describe('guardProcessStreams: a reader that has gone (#644)', () => {
  it.each(['EPIPE', 'ENOTCONN'])('treats %s on stdout as the pipe closing', (code) => {
    const output = freshOutput();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    output.guardProcessStreams([stdout, stderr]);

    expect(() => stdout.emit('error', Object.assign(new Error(code), { code }))).not.toThrow();
    expect(output.isPipeClosed()).toBe(true);
  });

  it.each(['EPIPE', 'ENOTCONN'])('treats %s on stderr as stderr closing, not stdout', (code) => {
    const output = freshOutput();
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    output.guardProcessStreams([stdout, stderr]);

    expect(() => stderr.emit('error', Object.assign(new Error(code), { code }))).not.toThrow();
    expect(output.isStderrClosed()).toBe(true);
    expect(output.isPipeClosed()).toBe(false);
  });

  it('keeps one listener on a stream however many times the module loads', () => {
    const stdout = new EventEmitter();
    const stderr = new EventEmitter();
    let latest;
    for (let i = 0; i < 12; i++) {
      latest = freshOutput();
      latest.guardProcessStreams([stdout, stderr]);
    }

    expect(stdout.listenerCount('error')).toBe(1);
    expect(stderr.listenerCount('error')).toBe(1);
    // The newest copy owns the listener, so its state is the one that moves.
    stdout.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' }));
    expect(latest.isPipeClosed()).toBe(true);
  });

  it('still throws any other write error', () => {
    const output = freshOutput();
    const stdout = new EventEmitter();
    output.guardProcessStreams([stdout, new EventEmitter()]);

    expect(() => stdout.emit('error', Object.assign(new Error('EIO'), { code: 'EIO' }))).toThrow('EIO');
  });
});
