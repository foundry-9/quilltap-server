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
 *
 * SIGHUP is what closing the terminal window sends. The launcher answers it so
 * that it stays until the server has shut down, and always forwards it: which
 * processes the terminal tells differs between systems, and the server takes a
 * second one for the same stop. Not on Windows, where Node cannot send it and
 * the closing console has told the server itself.
 */

/** Whether the launcher should pass `signal` on to the server it forked. */
function shouldForwardSignal(signal, { stdinIsTTY, platform = process.platform }) {
  if (signal === 'SIGINT' && stdinIsTTY) return false;
  if (signal === 'SIGHUP' && platform === 'win32') return false;
  return true;
}

/**
 * Install the forwarding handlers on `proc` (the launcher's process) for
 * `child` (the forked server). Returns the handlers, for tests.
 */
function installSignalForwarding(child, proc = process) {
  const handlers = {};
  // Opened now for the same reason `stdin` is left alone below: the launcher's
  // last words, after the terminal has gone, must not hang it.
  void proc.stdout;
  void proc.stderr;
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    handlers[signal] = () => {
      // Asked for a Ctrl-C only. Node opens `stdin` at its first use, and once
      // the terminal has gone that open never returns: a SIGHUP that asked
      // would hang here and the server would never hear of it.
      const stdinIsTTY = signal === 'SIGINT' && Boolean(proc.stdin && proc.stdin.isTTY);
      if (!shouldForwardSignal(signal, { stdinIsTTY })) {
        // The server got this from the terminal or console itself.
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
