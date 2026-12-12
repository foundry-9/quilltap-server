'use client';

import { useState } from 'react';
import { Icon } from '@/components/ui/icon';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';
import { triggerDownload } from '@/lib/download-utils';
import { FirstRunStep } from './FirstRunStep';
import { RECOVERY_KEY_FILE_NAME, recoveryKeyFileText } from './recovery-key-file';

/** The region the **Details** disclosure opens. Not a theme class: no `qt-` prefix. */
const DETAILS_REGION_ID = 'setup-recovery-key-details';

interface RecoveryKeyScreenProps {
  /** The key the setup call returned. Held in the page's state only. */
  recoveryKey: string;
  /** The databases did not reopen after setup: ask for a restart, offer Continue Anyway. */
  requiresRestart: boolean;
  onContinue: () => void;
}

/**
 * Step 1 of first run, after the key is generated: **Save your recovery key**.
 *
 * The key is shown once, in a selectable block, with **Copy** and
 * **Download as file** (a text file built here, in the browser). Continue
 * waits for **I've saved it** — a speed bump, not a lock.
 *
 * The key is never logged, stored, put in an attribute or sent anywhere by
 * this screen; the log lines below name the action only.
 */
export function RecoveryKeyScreen({ recoveryKey, requiresRestart, onContinue }: RecoveryKeyScreenProps) {
  const { copied, copy } = useCopyToClipboard();
  const [copyFailed, setCopyFailed] = useState(false);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [saved, setSaved] = useState(false);

  const handleCopy = async () => {
    console.debug('[Setup] Recovery key copy requested');
    const ok = await copy(recoveryKey);
    setCopyFailed(!ok);
    if (!ok) console.debug('[Setup] Recovery key copy failed; the clipboard is unavailable');
  };

  const handleDownload = async () => {
    console.debug('[Setup] Recovery key download requested');
    setDownloadFailed(false);
    try {
      const blob = new Blob([recoveryKeyFileText(recoveryKey, new Date())], { type: 'text/plain;charset=utf-8' });
      await triggerDownload(blob, RECOVERY_KEY_FILE_NAME);
    } catch (err) {
      setDownloadFailed(true);
      console.debug('[Setup] Recovery key download failed', {
        error: err instanceof Error ? err.name : 'unknown',
      });
    }
  };

  return (
    <div className="qt-auth-page flex items-center justify-center min-h-screen p-4">
      <div className="qt-card max-w-lg w-full p-6 space-y-4">
        <div>
          <FirstRunStep step={1} />
          <h1 className="qt-heading-2">Save your recovery key</h1>
        </div>

        <div className="qt-alert qt-alert-warning">
          <p className="qt-text-small font-semibold">Save this recovery key now. It will not be shown again.</p>
          <p className="qt-text-xs qt-text-muted mt-1">It is the key you will need to recover your data.</p>
        </div>

        <pre className="qt-code-block p-3 text-sm break-all whitespace-pre-wrap select-all">{recoveryKey}</pre>

        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={handleCopy} className="qt-button qt-button-secondary flex-1 py-2">
            {copied ? 'Copied!' : 'Copy'}
          </button>
          <button type="button" onClick={handleDownload} className="qt-button qt-button-secondary flex-1 py-2">
            Download as file
          </button>
        </div>
        {copyFailed && (
          <p role="status" className="qt-alert qt-alert-error text-sm">
            The clipboard declined the honor. Select the key above by hand, or download it as a file.
          </p>
        )}
        {downloadFailed && (
          <p role="status" className="qt-alert qt-alert-error text-sm">
            The file would not be written. Copy the key, or select it above by hand.
          </p>
        )}

        <div>
          <button
            type="button"
            onClick={() => setDetailsOpen((open) => !open)}
            aria-expanded={detailsOpen}
            aria-controls={DETAILS_REGION_ID}
            className="qt-button qt-button-ghost qt-button-sm inline-flex items-center gap-1.5"
          >
            <Icon name={detailsOpen ? 'chevron-down' : 'chevron-right'} className="w-4 h-4" />
            Details
          </button>
          <div id={DETAILS_REGION_ID} hidden={!detailsOpen}>
            <p className="qt-text-xs qt-text-muted mt-1">
              If you ever need to recover your data without a passphrase, you will need this value
              set as the <code className="qt-code-inline">ENCRYPTION_MASTER_PEPPER</code> environment variable.
            </p>
          </div>
        </div>

        {requiresRestart && (
          <div className="qt-alert qt-alert-warning">
            <p className="qt-text-small font-semibold">One last formality: please restart Quilltap.</p>
            <p className="qt-text-xs qt-text-muted mt-1">
              Your key is safely stored and your data is entirely intact — the strongroom door
              simply refused to swing back open on the first ask. Stop Quilltap and start it
              again, and the establishment will be in perfect working order.
            </p>
          </div>
        )}

        <label className="flex items-center gap-2 qt-text-label qt-text">
          <input
            type="checkbox"
            checked={saved}
            onChange={(e) => setSaved(e.target.checked)}
            className="qt-checkbox"
          />
          <span>I&apos;ve saved it</span>
        </label>

        <button
          type="button"
          onClick={onContinue}
          disabled={!saved}
          className="qt-button qt-button-primary w-full py-2"
        >
          {requiresRestart ? 'Continue Anyway' : 'Continue to Quilltap'}
        </button>
      </div>
    </div>
  );
}
