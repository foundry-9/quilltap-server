import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TestBed } from '@angular/core/testing';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { PageNavigator } from '../../startup/page-navigator';
import { ToastService } from '../../ui/toast.service';
import { RestoreDialog } from './restore-dialog';
import { FakeUpload, answers, box, button, dialog, drag, later, openDialog, pick, words, type Asked } from './spec-harness';

const PREVIEW = { characters: 3, personas: 0, chats: 2, messages: 40, tags: 5, files: 1, memories: 7, npmPluginNames: ['qtap-plugin-lantern'], warnings: ['The stores were not packed'] };
const SUMMARY = {
  characters: 3,
  chats: 2,
  messages: 40,
  files: 1,
  profiles: { connection: 4, image: 0, embedding: 1 },
  embeddingProfilesNeedingKey: ['The Reading Lamp'],
  warnings: ['One page was blank'],
};
const zip = (name = 'monday.zip') => new File(['PK'], name);
const RESTORE = 'POST /api/v1/system/restore';
const LOOK = `${RESTORE}?action=preview`;

const reload = vi.fn();
let toasts: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

function start(routes: Record<string, () => unknown> = {}) {
  const asked = answers({ [LOOK]: () => ({ preview: PREVIEW }), [RESTORE]: () => ({ summary: SUMMARY }), ...routes });
  const bed = openDialog(RestoreDialog);
  return { ...bed, asked };
}
const restores = (asked: Asked[]) => asked.filter((one) => one.url === '/api/v1/system/restore').map((one) => JSON.parse(String(one.body)) as unknown);

async function toMode(bed: ReturnType<typeof start>, uploadId = 'upload-1') {
  pick(zip());
  await bed.until(() => expect(button('Next').disabled).toBe(false));
  button('Next').click();
  FakeUpload.made.at(-1)!.answer(200, { success: true, uploadId });
  await bed.until(() => expect(words()).toContain('Step 2 of 4'));
  button('Next').click();
  await bed.until(() => expect(words()).toContain('Step 3 of 4'));
}

beforeEach(() => {
  reload.mockReset();
  FakeUpload.made = [];
  vi.stubGlobal('XMLHttpRequest', FakeUpload);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  toasts = { success: vi.fn(), error: vi.fn() };
  TestBed.configureTestingModule({ providers: [{ provide: ToastService, useValue: toasts }, { provide: PageNavigator, useValue: { reload } }] });
});
afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('choosing the file', () => {
  it('takes a .zip from the picker or a drop, and refuses anything else', async () => {
    const bed = start();
    const zone = dialog().querySelector<HTMLElement>('[role="button"]')!;
    expect(zone.getAttribute('aria-label')).toBe('Choose a backup file: drop one here or press to browse');
    expect(dialog().querySelector('input[type="file"]')!.getAttribute('accept')).toBe('.zip,application/zip');
    expect(button('Next').disabled).toBe(true);

    const over = drag('dragover');
    zone.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    await bed.until(() => expect(zone.classList.contains('qt-border-primary')).toBe(true));
    zone.dispatchEvent(drag('drop', zip('dropped.ZIP')));
    await bed.until(() => expect(words()).toContain('Selected: dropped.ZIP'));
    expect(zone.classList.contains('qt-border-primary')).toBe(false);
    expect(zone.getAttribute('aria-label')).toBe('Backup file chosen: dropped.ZIP. Press to choose another');

    pick(new File([''], 'notes.txt'));
    await bed.until(() => expect(words()).toContain('"notes.txt" is not a .zip backup file'));
    expect(words()).not.toContain('Selected:');
    expect(button('Next').disabled).toBe(true);
  });

  it('sends the file as it is, says how far it has got, and holds the dialog meanwhile', async () => {
    const look = later<unknown>();
    const bed = start({ [LOOK]: () => look.promise });
    const file = zip();
    pick(file);
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    button('Next').click();
    expect(FakeUpload.made).toHaveLength(1);
    const [upload] = FakeUpload.made;
    expect(upload.address).toBe('POST /api/v1/system/restore?action=upload');
    expect(upload.headers).toEqual({ 'Content-Type': 'application/octet-stream' });
    expect(upload.sent).toBe(file);
    upload.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 3 });
    await bed.until(() => expect(button('Uploading... 33%').disabled).toBe(true));
    expect(button('Cancel').disabled).toBe(true);
    dialog().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(bed.closed).not.toHaveBeenCalled();

    // Another file chosen now would put one backup's name on another's contents.
    pick(zip('other.zip'));
    await bed.until(() => expect(words()).toContain('Selected: monday.zip'));

    upload.answer(200, { success: true, uploadId: 'upload-1' });
    await bed.until(() => expect(button('Analyzing...').disabled).toBe(true));
    expect(JSON.parse(String(bed.asked[0].body))).toEqual({ uploadId: 'upload-1' });
    look.resolve({ preview: PREVIEW });
    await bed.until(() => expect(words()).toContain('Step 2 of 4'));
    expect(words()).toContain('3Characters2Chats40Messages5Tags7Memories');
    expect(words()).toContain('Plugins left at the door');
    expect(words()).toContain('The stores were not packed');
    expect(words()).toContain('qtap-plugin-lantern');
  });

  it.each([
    ['the server’s reason', (one: FakeUpload) => one.answer(500, { error: 'Failed to upload backup file' }), 'Failed to upload backup file'],
    ['the status, when there is no reason', (one: FakeUpload) => one.answer(502, '<html>'), 'Upload failed (502)'],
    ['an answer that is not one', (one: FakeUpload) => one.answer(200, '<html>'), 'Invalid response from server'],
    ['no upload in the answer', (one: FakeUpload) => one.answer(200, { success: false }), 'Upload failed'],
    ['a lost connection', (one: FakeUpload) => one.onerror!(), 'Network error during upload'],
    ['an upload cut short', (one: FakeUpload) => one.onabort!(), 'Upload cancelled'],
  ])('says %s, and may be tried again', async (_what, fail, message) => {
    const bed = start();
    pick(zip());
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    fail(FakeUpload.made[0]);
    await bed.until(() => expect(words()).toContain(message));
    expect(toasts.error).toHaveBeenCalledWith(message);
    expect(button('Next').disabled).toBe(false);
    expect(bed.asked).toEqual([]);
  });

  it('says why a backup could not be read, on the first step', async () => {
    const bed = start({ [LOOK]: () => jsonResponse({ error: 'Not a Quilltap backup' }, 500) });
    pick(zip());
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    FakeUpload.made[0].answer(200, { success: true, uploadId: 'upload-1' });
    await bed.until(() => expect(words()).toContain('Not a Quilltap backup'));
    expect(words()).toContain('Step 1 of 4');
  });

  it('forgets a dialog closed while its backup was being read', async () => {
    const look = later<unknown>();
    const bed = start({ [LOOK]: () => look.promise });
    pick(zip());
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    FakeUpload.made[0].answer(200, { success: true, uploadId: 'upload-1' });
    await bed.until(() => expect(button('Cancel').disabled).toBe(false));
    button('Cancel').click();
    await bed.until(() => expect(dialog()).toBeNull());
    look.resolve({ preview: PREVIEW });
    await look.promise;
    bed.reopen();
    await bed.until(() => expect(words()).toContain('Step 1 of 4'));
    expect(words()).not.toContain('Selected:');
  });

  it('says nothing of a backup that could not be read once its dialog is closed', async () => {
    const look = later<unknown>();
    const bed = start({ [LOOK]: () => look.promise });
    pick(zip());
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    FakeUpload.made[0].answer(200, { success: true, uploadId: 'upload-1' });
    await bed.until(() => expect(button('Cancel').disabled).toBe(false));
    button('Cancel').click();
    look.resolve(jsonResponse({ error: 'Not a Quilltap backup' }, 500));
    await new Promise((done) => setTimeout(done, 20));
    expect(toasts.error).not.toHaveBeenCalled();
  });
});

describe('restoring', () => {
  it('another backup needs its own confirmation: nothing agreed to for the first carries over', async () => {
    const bed = start();
    await toMode(bed);
    box('Replace Existing Data').click();
    await bed.until(() => expect(words()).toContain('Warning'));
    box('I understand this action cannot be undone').click();
    box('Leave any archived-character bundles on the shelf').click();
    await bed.until(() => expect(button('Start Restore').disabled).toBe(false));
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 2 of 4'));
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 1 of 4'));
    await toMode(bed, 'upload-2');
    expect(box('Import as New Data').checked).toBe(true);
    box('Replace Existing Data').click();
    await bed.until(() => expect(words()).toContain('Warning'));
    expect(box('I understand this action cannot be undone').checked).toBe(false);
    expect(box('Leave any archived-character bundles on the shelf').checked).toBe(true);
    expect(button('Start Restore').disabled).toBe(true);
  });

  it('loads the page again when its tab is closed during the restore, once it has succeeded', async () => {
    const work = later<unknown>();
    const bed = start({ [RESTORE]: () => work.promise });
    await toMode(bed);
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Restoring your backup...'));
    bed.fixture.destroy();
    expect(reload).not.toHaveBeenCalled();
    work.resolve({ summary: SUMMARY });
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  });

  it('and when its tab is closed on the summary, but not after a restore that failed', async () => {
    const bed = start();
    await toMode(bed);
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    expect(reload).not.toHaveBeenCalled();
    bed.fixture.destroy();
    expect(reload).toHaveBeenCalledTimes(1);

    reload.mockReset();
    const work = later<unknown>();
    const failing = start({ [RESTORE]: () => work.promise });
    await toMode(failing);
    button('Start Restore').click();
    failing.fixture.destroy();
    work.resolve(jsonResponse({ error: 'The vault door stuck' }, 500));
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The vault door stuck'));
    expect(reload).not.toHaveBeenCalled();
  });

  it('brings the backup in beside what is here unless told otherwise', async () => {
    const bed = start();
    await toMode(bed);
    expect(box('Import as New Data').checked).toBe(true);
    expect(words()).not.toContain('Warning');
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    expect(restores(bed.asked)).toEqual([{ uploadId: 'upload-1', mode: 'new-account', keepArchivedCharacterBundles: true }]);
  });

  it('replaces only once the box is ticked, and unticks it when the mode is chosen again', async () => {
    const bed = start();
    await toMode(bed);
    box('Replace Existing Data').click();
    await bed.until(() => expect(words()).toContain('Warning: This will DELETE all your current data!'));
    expect(button('Start Restore').disabled).toBe(true);
    button('Start Restore').click();
    box('I understand this action cannot be undone').click();
    await bed.until(() => expect(button('Start Restore').disabled).toBe(false));
    box('Import as New Data').click();
    await bed.until(() => expect(words()).not.toContain('Warning'));
    box('Replace Existing Data').click();
    await bed.until(() => expect(button('Start Restore').disabled).toBe(true));
    expect(restores(bed.asked)).toEqual([]);

    box('I understand this action cannot be undone').click();
    box('Leave any archived-character bundles on the shelf').click();
    await bed.until(() => expect(button('Start Restore').disabled).toBe(false));
    const start_ = button('Start Restore');
    start_.click();
    start_.click();
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    expect(restores(bed.asked)).toEqual([{ uploadId: 'upload-1', mode: 'replace', keepArchivedCharacterBundles: false }]);
  });

  it('a backup from a newer version says so at once, cannot replace, and comes in beside what is here (S15.P3)', async () => {
    const bed = start({ [LOOK]: () => ({ preview: { ...PREVIEW, newerVersion: '9.1.0' } }) });
    pick(zip());
    await bed.until(() => expect(button('Next').disabled).toBe(false));
    button('Next').click();
    FakeUpload.made.at(-1)!.answer(200, { success: true, uploadId: 'upload-1' });
    await bed.until(() => expect(words()).toContain('Step 2 of 4'));
    expect(words()).toContain('Quilltap 9.1.0 made this backup');

    button('Next').click();
    await bed.until(() => expect(words()).toContain('Step 3 of 4'));
    expect(words()).toContain('update Quilltap to 9.1.0 or later first');
    expect(box('Replace Existing Data').disabled).toBe(true);
    const card = box('Replace Existing Data').closest('label')!;
    expect(card.classList.contains('cursor-not-allowed')).toBe(true);
    expect(card.classList.contains('cursor-pointer')).toBe(false);
    box('Replace Existing Data').click();
    expect(box('Import as New Data').checked).toBe(true);
    expect(words()).not.toContain('I understand this action cannot be undone');

    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    expect(words()).not.toContain('9.1.0');
    expect(restores(bed.asked)).toEqual([{ uploadId: 'upload-1', mode: 'new-account', keepArchivedCharacterBundles: true }]);
  });

  it('a backup of this version or an older one closes no choice', async () => {
    const bed = start();
    await toMode(bed);
    expect(box('Replace Existing Data').disabled).toBe(false);
    expect(box('Replace Existing Data').closest('label')!.classList.contains('cursor-pointer')).toBe(true);
    expect(words()).not.toContain('later edition');
  });

  it('a backup missing parts replaces only once their loss is accepted too, for that backup and that choice (#1001)', async () => {
    const LOSS = 'I accept that these will be deleted and that this backup cannot bring them back';
    const unread = [{ kind: 'table', name: 'doc_mount_documents', contents: 'the text of the stored documents' }];
    const bed = start({ [LOOK]: () => ({ preview: { ...PREVIEW, unread } }) });
    await toMode(bed);
    expect(words()).not.toContain('the text of the stored documents');
    const replace = async () => {
      box('Replace Existing Data').click();
      await bed.until(() => expect(words()).toContain('the text of the stored documents'));
      expect(box(LOSS).checked).toBe(false);
      box('I understand this action cannot be undone').click();
      await bed.until(() => expect(box('I understand this action cannot be undone').checked).toBe(true));
      expect(button('Start Restore').disabled).toBe(true);
    };
    await replace();
    box(LOSS).click();
    await bed.until(() => expect(button('Start Restore').disabled).toBe(false));

    // Another choice, then another file: each asks again.
    box('Import as New Data').click();
    await bed.until(() => expect(words()).not.toContain('Warning'));
    expect(button('Start Restore').disabled).toBe(false);
    await replace();
    box(LOSS).click();
    await bed.until(() => expect(button('Start Restore').disabled).toBe(false));
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 2 of 4'));
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 1 of 4'));
    await toMode(bed, 'upload-2');
    await replace();
    button('Start Restore').click();
    expect(restores(bed.asked)).toEqual([]);

    box(LOSS).click();
    await bed.until(() => expect(button('Start Restore').disabled).toBe(false));
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    expect(restores(bed.asked)).toEqual([
      { uploadId: 'upload-2', mode: 'replace', keepArchivedCharacterBundles: true, acceptMissingData: true },
    ]);
  });

  it('two presses of Next before the page is redrawn do not restore', async () => {
    const bed = start();
    await toMode(bed);
    button('Back').click();
    await bed.until(() => expect(words()).toContain('Step 2 of 4'));
    const next = button('Next');
    next.click();
    next.click();
    next.click();
    await bed.until(() => expect(words()).toContain('Step 3 of 4'));
    expect(restores(bed.asked)).toEqual([]);
  });

  it('holds the dialog while it works, then says what came back; every way out says so once', async () => {
    const work = later<unknown>();
    const bed = start({ [RESTORE]: () => work.promise });
    await toMode(bed);
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Restoring your backup...'));
    expect(words()).toContain('Step 4 of 4');
    expect(button('Close').disabled).toBe(true);
    expect(button('Back').disabled).toBe(true);
    expect(dialog().querySelectorAll('button')).toHaveLength(2);

    work.resolve({ summary: SUMMARY });
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    expect(toasts.success).toHaveBeenCalledWith('Backup restored successfully');
    expect(words()).toContain('4Connection Profiles1Files');
    expect(words()).toContain('Embedding profiles awaiting their keys');
    expect(words()).toContain('The Reading Lamp');
    expect(words()).toContain('Warnings (1):');
    expect(words()).toContain('One page was blank');

    // The header's cross, not the footer's Close: both load the page again (#333).
    dialog().querySelector<HTMLButtonElement>('.qt-dialog-close')!.click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(bed.closed).toHaveBeenCalledTimes(1);
  });

  it('the footer’s Close ends it the same way', async () => {
    const bed = start();
    await toMode(bed);
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    button('Close').click();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(bed.closed).toHaveBeenCalledTimes(1);
  });

  it('keeps focus while it works, so Escape closes the summary; a failed one may be tried again (#854)', async () => {
    let answer: () => unknown = () => jsonResponse({ error: 'The vault door stuck' }, 500);
    const bed = start({ [RESTORE]: () => answer() });
    await toMode(bed);
    button('Start Restore').focus();
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('The vault door stuck'));
    expect(document.activeElement).toBe(dialog());
    answer = () => ({ summary: SUMMARY });
    button('Start Restore').focus();
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Backup restored successfully!'));
    // The same upload, not sent again.
    expect(restores(bed.asked).map((one) => (one as { uploadId: string }).uploadId)).toEqual(['upload-1', 'upload-1']);
    expect(FakeUpload.made).toHaveLength(1);
    expect(document.activeElement).toBe(dialog());
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(bed.closed).toHaveBeenCalledTimes(1);
  });

  it('a restore refused comes back to the choice with the reason, and closing then loads nothing again', async () => {
    const bed = start({ [RESTORE]: () => jsonResponse({ error: 'Upload not found or expired' }, 400) });
    await toMode(bed);
    button('Start Restore').click();
    await bed.until(() => expect(words()).toContain('Upload not found or expired'));
    expect(words()).toContain('Step 3 of 4');
    expect(toasts.error).toHaveBeenCalledWith('Upload not found or expired');
    expect(button('Start Restore').disabled).toBe(false);
    button('Cancel').click();
    expect(bed.closed).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });
});
