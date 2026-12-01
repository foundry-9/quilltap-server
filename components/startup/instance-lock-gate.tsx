'use client';

import { useHealthCheck } from '@/hooks/useHealthCheck';
import type { InstanceLockConflict } from '@/lib/startup/startup-state';

/**
 * InstanceLockGate
 *
 * Client component that displays a full-screen error when the instance lock
 * stopped start-up. Uses the shared health-check hook which fetches
 * /api/health once on mount and only polls when a problem is detected.
 *
 * Only a `held` conflict has a holder to describe. When the lock file could
 * not be read, or was caught half-written, the PID, host and time the server
 * reports are placeholders, so the screen shows the server's own account of
 * what went wrong instead.
 */
export function InstanceLockGate() {
  const { lockConflict: conflict } = useHealthCheck();

  if (!conflict) return null;

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center qt-pretheme-bg">
      <div className="qt-card mx-4 max-w-lg p-8 text-center">
        <div className="text-4xl mb-4" aria-hidden="true">&#x1F512;</div>
        {conflict.kind === 'held' ? <HeldLock conflict={conflict} /> : <NoHolder conflict={conflict} />}

        <p className="qt-text-secondary text-xs mt-6">
          Once the way is clear, restart Quilltap; this page will bow out of its own accord
          the moment the server answers.
        </p>
      </div>
    </div>
  );
}

/** Another instance holds the lock: say who, and how to get it back. */
function HeldLock({ conflict }: { conflict: InstanceLockConflict }) {
  const envLabel =
    conflict.environment === 'electron' ? 'the Electron app'
    : conflict.environment === 'docker' ? 'a Docker container'
    : 'a local server';

  const startedAt = new Date(conflict.startedAt).toLocaleString();

  return (
    <>
      <h1 className="qt-heading-lg mb-2">Database In Use</h1>
      <p className="qt-text-secondary mb-6">
        Another Quilltap instance is already using this database.
        Running two instances against the same data can cause corruption.
      </p>

      <div className="qt-bg-surface-alt rounded-lg p-4 text-left text-sm mb-6 space-y-1">
        <div><span className="qt-text-secondary">Held by:</span> {envLabel}</div>
        <div><span className="qt-text-secondary">PID:</span> {conflict.pid}</div>
        <div><span className="qt-text-secondary">Host:</span> {conflict.hostname}</div>
        <div><span className="qt-text-secondary">Since:</span> {startedAt}</div>
      </div>

      <div className="text-left text-sm space-y-3">
        <p className="font-medium">To resolve this:</p>
        <ol className="list-decimal list-inside space-y-2 qt-text-secondary">
          <li>
            Stop the other Quilltap instance, then restart this one.
          </li>
          <li>
            If the other instance has already toddled off, simply restart Quilltap. A lock
            left behind by a departed holder is claimed at start-up: at once when this
            machine can see the holder is gone, otherwise once its heartbeat has been cold
            for five minutes.
          </li>
          <li>
            To see precisely who holds the lock, and how lately it stirred:<br />
            <code className="qt-code-inline text-xs mt-1 inline-block">
              npx quilltap db --lock-status
            </code>
          </li>
          <li>
            If you need to force access (use with caution):<br />
            <code className="qt-code-inline text-xs mt-1 inline-block">
              npx quilltap db --lock-override
            </code>
          </li>
        </ol>
      </div>
    </>
  );
}

/**
 * The lock file could not be read, or is still being written: there is no
 * holder to name, so show what the server found and what to do about it.
 */
function NoHolder({ conflict }: { conflict: InstanceLockConflict }) {
  const unreadable = conflict.kind === 'unreadable';

  return (
    <>
      <h1 className="qt-heading-lg mb-2">
        {unreadable ? 'A Lock That Will Not Be Read' : 'A Lock Still Being Written'}
      </h1>
      <p className="qt-text-secondary mb-6">
        {unreadable
          ? 'Quilltap found its lock file but could not read it, and so cannot tell whether another instance is using this database. Being a cautious sort, it declines to open the database on a guess.'
          : 'Quilltap found a lock file that is only half written and was set down moments ago. Another Quilltap may be filling it in at this very instant, and barging in would be frightfully poor form.'}
      </p>

      <div className="qt-bg-surface-alt rounded-lg p-4 text-left text-sm mb-6 space-y-1">
        <div><span className="qt-text-secondary">What the server found:</span></div>
        <div>{conflict.message}</div>
      </div>

      <div className="text-left text-sm space-y-3">
        <p className="font-medium">To resolve this:</p>
        <ol className="list-decimal list-inside space-y-2 qt-text-secondary">
          {unreadable ? (
            <>
              <li>
                Make the lock file readable by the account Quilltap runs as (a permissions
                muddle is the usual culprit), then restart Quilltap.
              </li>
              <li>
                If you are quite certain no other Quilltap instance is running, you may delete
                the lock file yourself and restart. The command-line clean-up will not remove a
                file it cannot read.
              </li>
            </>
          ) : (
            <li>
              Wait a few seconds and restart Quilltap. Should the file prove to be the leftover
              of a crash rather than a work in progress, it is claimed on that next start.
            </li>
          )}
        </ol>
      </div>
    </>
  );
}
