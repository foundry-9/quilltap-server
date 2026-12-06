'use strict';

/**
 * Stop signals from `quilltap start` to the server it forks.
 *
 * The server is forked without `detached`, so it shares the launcher's
 * process group. When the launcher runs in the foreground of a terminal, a
 * Ctrl-C delivers SIGINT to every process in that group: the server has
 * already received it from the terminal. Forwarding it again made the server
 * see a second signal and force its exit, skipping the drains (in-flight
 * requests, the job child's writes, the watchers). So a SIGINT is forwarded
 * only when the launcher is not attached to a terminal (stdin is not a TTY),
 * where it did not come from a keyboard and the server has not seen it.
 * SIGTERM is always forwarded: it is sent to one process, not a group.
 */

/** Whether the launcher should pass `signal` on to the server it forked. */
function shouldForwardSignal(signal, { stdinIsTTY }) {
  if (signal === 'SIGINT' && stdinIsTTY) return false;
  return true;
}

/**
 * Install the forwarding handlers on `proc` (the launcher's process) for
 * `child` (the forked server). Returns the handlers, for tests.
 */
function installSignalForwarding(child, proc = process) {
  const handlers = {};
  for (const signal of ['SIGINT', 'SIGTERM']) {
    handlers[signal] = () => {
      const stdinIsTTY = Boolean(proc.stdin && proc.stdin.isTTY);
      if (!shouldForwardSignal(signal, { stdinIsTTY })) {
        // The server is in our process group and got this from the terminal.
        return;
      }
      try {
        child.kill(signal);
      } catch {
        // The child has gone already; its exit handler ends the launcher.
      }
    };
    proc.on(signal, handlers[signal]);
  }
  return handlers;
}

module.exports = { shouldForwardSignal, installSignalForwarding };
