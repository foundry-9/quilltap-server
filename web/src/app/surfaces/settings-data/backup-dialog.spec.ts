import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { BackupDialog } from './backup-dialog';
import { answers, box, button, dialog, later, openDialog, words } from './spec-harness';

const MAKE = 'POST /api/v1/system/backup';
let toasts: Record<'success' | 'warning' | 'error', ReturnType<typeof vi.fn>>;
let saved: Array<{ href: string; name: string }>;

beforeEach(() => {
  saved = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ href: new URL(this.href).pathname, name: this.download });
  });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  toasts = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
  TestBed.configureTestingModule({ providers: [{ provide: ToastService, useValue: toasts }] });
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('BackupDialog', () => {
  it('makes one backup however often it is pressed, holds the dialog meanwhile, and saves it', async () => {
    const work = later<unknown>();
    const asked = answers({ [MAKE]: () => work.promise });
    const bed = openDialog(BackupDialog);
    expect(box('Compact backup').checked).toBe(false);
    const make = button('Download Backup');
    make.click();
    make.click();
    await bed.until(() => expect(button('Creating Backup...').disabled).toBe(true));
    expect(button('Cancel').disabled).toBe(true);
    expect(box('Compact backup').disabled).toBe(true);
    work.resolve({ backupId: 'b-1' });
    await bed.until(() => expect(dialog()).toBeNull());
    expect(asked.map((one) => JSON.parse(String(one.body)))).toEqual([{ compact: false }]);
    expect(saved).toEqual([{ href: '/api/v1/system/backup/b-1', name: expect.stringMatching(/^quilltap-backup-[\dTZ-]+\.zip$/) }]);
    expect(toasts.success).toHaveBeenCalledWith('Backup downloaded successfully');
  });

  it('remembers the Compact tick between openings, and forgets an error', async () => {
    const asked = answers({ [MAKE]: () => jsonResponse({ error: 'The press is jammed' }, 500) });
    const bed = openDialog(BackupDialog);
    box('Compact backup').click();
    button('Download Backup').click();
    await bed.until(() => expect(words()).toContain('The press is jammed'));
    expect(toasts.error).toHaveBeenCalledWith('The press is jammed');
    expect(JSON.parse(String(asked[0].body))).toEqual({ compact: true });
    expect(saved).toEqual([]);
    button('Cancel').click();
    await bed.until(() => expect(dialog()).toBeNull());
    bed.reopen();
    await bed.until(() => expect(dialog()).not.toBeNull());
    expect(words()).not.toContain('The press is jammed');
    expect(box('Compact backup').checked).toBe(true);
  });

  it('does not call a backup that lacks something a success, and stays to say what it lacks', async () => {
    const lacking = 'Not in this backup, because it could not be read: the text of the stored documents';
    answers({ [MAKE]: () => jsonResponse({ backupId: 'b-3', manifest: { warnings: [lacking] } }) });
    const bed = openDialog(BackupDialog);
    button('Download Backup').click();
    await bed.until(() => expect(words()).toContain(lacking));
    expect(saved).toHaveLength(1);
    expect(toasts.success).not.toHaveBeenCalled();
    expect(toasts.warning).toHaveBeenCalledTimes(1);
    button('Cancel').click();
    await bed.until(() => expect(dialog()).toBeNull());
    bed.reopen();
    await bed.until(() => expect(dialog()).not.toBeNull());
    expect(words()).not.toContain(lacking);
  });

  it('still saves the backup when its tab is closed first', async () => {
    const work = later<unknown>();
    answers({ [MAKE]: () => work.promise });
    const bed = openDialog(BackupDialog);
    button('Download Backup').click();
    bed.fixture.destroy();
    work.resolve({ backupId: 'b-2' });
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalled());
    expect(saved).toHaveLength(1);
    expect(toasts.error).not.toHaveBeenCalled();
  });
});
