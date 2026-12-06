/**
 * @jest-environment node
 *
 * `quilltap start` forks the server without `detached`, so it shares the
 * launcher's process group. A Ctrl-C in the terminal reaches both, so
 * forwarding that SIGINT as well made the server see a second signal and
 * force its exit, skipping the drains. The
 * launcher now forwards SIGINT only when it is not on a terminal, and SIGTERM
 * always.
 */

const path = require('path');
const { EventEmitter } = require('events');

const QUILLTAP_PKG = path.join(__dirname, '..', '..', '..', '..', 'packages', 'quilltap');
const { shouldForwardSignal, installSignalForwarding } = require(path.join(QUILLTAP_PKG, 'lib', 'signal-forwarding'));

function fakeProcess(stdinIsTTY) {
  const proc = new EventEmitter();
  proc.stdin = { isTTY: stdinIsTTY };
  return proc;
}

describe('quilltap start signal forwarding', () => {
  it('does not send a terminal Ctrl-C to the server a second time', () => {
    expect(shouldForwardSignal('SIGINT', { stdinIsTTY: true })).toBe(false);
    const child = { kill: jest.fn() };
    const proc = fakeProcess(true);
    installSignalForwarding(child, proc);

    proc.emit('SIGINT');

    expect(child.kill).not.toHaveBeenCalled();
  });

  it('forwards SIGINT when the launcher is not on a terminal', () => {
    const child = { kill: jest.fn() };
    const proc = fakeProcess(undefined);
    installSignalForwarding(child, proc);

    proc.emit('SIGINT');

    expect(child.kill).toHaveBeenCalledWith('SIGINT');
  });

  it('always forwards SIGTERM', () => {
    for (const tty of [true, false]) {
      const child = { kill: jest.fn() };
      const proc = fakeProcess(tty);
      installSignalForwarding(child, proc);

      proc.emit('SIGTERM');

      expect(child.kill).toHaveBeenCalledWith('SIGTERM');
    }
  });

  it('does not throw when the child has already gone', () => {
    const child = { kill: jest.fn(() => { throw new Error('ESRCH'); }) };
    const proc = fakeProcess(false);
    installSignalForwarding(child, proc);

    expect(() => proc.emit('SIGTERM')).not.toThrow();
  });
});
