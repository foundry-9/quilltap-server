import { ChangeDetectionStrategy, Component, signal, viewChild } from '@angular/core';
import { $getRoot } from 'lexical';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { standInForTheBrowser } from '../../editor/pin/lexical-driver';
import { RichEditor } from '../../editor/rich-editor';
import { clearBody, settle } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { SALON_PROVIDERS } from './salon-session';
import { BareSalon, CHAT_ID, SalonServer, connectSession, openSalon } from './testing';

const DRAFT = `quilltap-draft-${CHAT_ID}`;
const FILES = `POST /api/v1/chats/${CHAT_ID}/files`;

/** A page whose composer goes when the operator's last seat is let go, as the Salon's does, while the chat stays. */
@Component({
  selector: 'qt-seated-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RichEditor],
  template: `
    @if (seat()) {
      <qt-rich-editor #editor ariaLabel="Message" [value]="state.seed()" (changed)="state.edited(editor, $event)" />
    }
  `,
  providers: SALON_PROVIDERS,
})
class SeatedSalon {
  readonly session = connectSession();
  readonly state = this.session.composer;
  readonly seat = signal(true);
  readonly editor = viewChild(RichEditor);
}

function write(editor: RichEditor, text: string): void {
  editor.editor()!.update(() => void $getRoot().selectEnd().insertText(text), { discrete: true });
}

beforeAll(standInForTheBrowser);
afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the words in the composer', () => {
  it('come back from the draft of this chat', async () => {
    localStorage.setItem(DRAFT, 'Half a thought');
    new SalonServer();
    const { host } = await openSalon(SeatedSalon);
    expect(host.editor()!.getMarkdown()).toBe('Half a thought');
    expect(host.state.hasContent()).toBe(true);
  });

  it('are saved a moment after a person stops writing, and forgotten once sent', async () => {
    new SalonServer();
    const { host } = await openSalon(SeatedSalon);
    write(host.editor()!, 'A thought');
    expect(localStorage.getItem(DRAFT)).toBeNull();
    await vi.waitFor(() => expect(localStorage.getItem(DRAFT)).toBe('A thought'), { timeout: 3000 });
    host.state.clear();
    expect(localStorage.getItem(DRAFT)).toBeNull();
    expect(host.editor()!.getMarkdown()).toBe('');
  });

  // Issue 671: the last seat is released in the middle of a sentence. The
  // editor goes while its host stays, so a view query of it answers undefined
  // and no destroy hook of the host runs: the timer must hold the editor itself.
  it('are saved by the waiting timer though the editor has been taken away', async () => {
    new SalonServer();
    const { host, fixture } = await openSalon(SeatedSalon);
    write(host.editor()!, 'I was in the middle of');
    host.seat.set(false);
    await settle(fixture);
    expect(host.editor()).toBeUndefined();

    await vi.waitFor(() => expect(localStorage.getItem(DRAFT)).toBe('I was in the middle of'), { timeout: 3000 });
    expect(host.state.text()).toBe('I was in the middle of');
  });

  it('are saved at once when the chat is closed', async () => {
    new SalonServer();
    const { host, fixture } = await openSalon(SeatedSalon);
    write(host.editor()!, 'Unfinished');
    fixture.destroy();
    expect(localStorage.getItem(DRAFT)).toBe('Unfinished');
  });

  // The old React composer kept no draft of the Markdown source, and a reload
  // lost it.
  it('are saved from the source view too, and carried between the two', async () => {
    new SalonServer();
    const { host } = await openSalon(SeatedSalon);
    write(host.editor()!, 'plain');
    host.state.toggleSource();
    expect(host.state.sourceText()).toBe('plain');
    host.state.sourceEdited('**bold**');
    expect(host.state.text()).toBe('**bold**');
    await vi.waitFor(() => expect(localStorage.getItem(DRAFT)).toBe('**bold**'), { timeout: 3000 });
    host.state.toggleSource();
    expect(host.editor()!.getMarkdown()).toBe('**bold**');
  });
});

describe('a file', () => {
  const file = new File(['x'], 'map.png', { type: 'image/png' });
  const stored = { id: 'f-1', filename: 'map.png', filepath: 'files/map.png', mimeType: 'image/png', url: '/files/map.png' };

  it('is uploaded and attached once', async () => {
    new SalonServer([], {}, { [FILES]: { file: stored } });
    const { session, toasts } = await openSalon(BareSalon);
    await session.composer.attachChosen(file);
    await session.composer.attachChosen(file);
    expect(session.composer.attachedFiles()).toEqual([stored]);
    expect(toasts.success).toHaveBeenCalledWith('File attached');
  });

  it('says why it was refused', async () => {
    new SalonServer([], {}, { [FILES]: () => jsonResponse({ error: 'Too large by half.' }, 413) });
    const { session, toasts } = await openSalon(BareSalon);
    await session.composer.attachChosen(file);
    expect(toasts.error).toHaveBeenCalledWith('Too large by half.');
    expect(session.composer.uploading()).toBe(false);
    expect(session.composer.attachedFiles()).toEqual([]);
  });

  // Issue 880: Send waits for this, and a paste never set it.
  it('counts as on its way until the last upload ends, pasted or chosen', async () => {
    const held: Array<(answer: Response) => void> = [];
    new SalonServer([], {}, { [FILES]: () => new Promise<Response>((answer) => held.push(answer)) });
    const { session } = await openSalon(BareSalon);
    const state = session.composer;
    const pasted = state.attachPasted(file);
    expect(state.uploading()).toBe(true);
    const chosen = state.attachChosen(file);
    await vi.waitFor(() => expect(held).toHaveLength(2));
    held[0](jsonResponse({ file: stored }));
    await pasted;
    expect(state.uploading()).toBe(true);
    held[1](jsonResponse({ file: { ...stored, id: 'f-2' } }));
    await chosen;
    expect(state.uploading()).toBe(false);
    expect(state.attachedFiles().map((f) => f.id)).toEqual(['f-1', 'f-2']);
  });

  it('is no longer on its way when a paste is refused', async () => {
    new SalonServer([], {}, { [FILES]: () => jsonResponse({ error: 'Too large by half.' }, 413) });
    const { session, toasts } = await openSalon(BareSalon);
    await session.composer.attachPasted(file);
    expect(toasts.error).toHaveBeenCalledWith('Too large by half.');
    expect(session.composer.uploading()).toBe(false);
  });

  it('asks about one the server already has, and sends the answer with it', async () => {
    const server = new SalonServer([], {}, {
      [FILES]: { duplicate: true, conflictType: 'filename', existingFile: { id: 'old', filename: 'map.png', size: 1, createdAt: '', sha256: '' }, newFile: { filename: 'map.png', size: 1, sha256: '' } },
    });
    const { session } = await openSalon(BareSalon);
    await session.composer.attachChosen(file);
    expect(session.composer.conflict()?.existingFile.id).toBe('old');
    server.answers[FILES] = { file: stored };
    await session.composer.resolveConflict('keepBoth');
    const form = server.asked('POST', `/api/v1/chats/${CHAT_ID}/files`)[1].body as FormData;
    expect([form.get('resolution'), form.get('conflictingFileId')]).toEqual(['keepBoth', 'old']);
    expect(session.composer.conflict()).toBeNull();
    expect(session.composer.attachedFiles()).toHaveLength(1);
  });

  describe('cancelled on its way up (#1026)', () => {
    const existing = { id: 'old', filename: 'map.png', size: 1, createdAt: '', sha256: '' };
    const duplicate = { duplicate: true, conflictType: 'filename', existingFile: existing, newFile: { filename: 'map.png', size: 1, sha256: '' } };

    /** A server that holds every upload. It pays no heed to an abort, so an answer can come after the cancel. */
    async function holding() {
      const held: Array<(answer: Response) => void> = [];
      const server = new SalonServer([], {}, { [FILES]: () => new Promise<Response>((answer) => held.push(answer)) });
      const { session, toasts } = await openSalon(BareSalon);
      const quiet = () => {
        expect(toasts.error).not.toHaveBeenCalled();
        expect(toasts.success).not.toHaveBeenCalled();
      };
      return { server, held, state: session.composer, quiet };
    }

    it('stops counting at once, without a complaint, though the request never ends', async () => {
      const { state, quiet } = await holding();
      const sent = state.attachChosen(file);
      const [upload] = state.pendingUploads();
      expect(upload.filename).toBe('map.png');
      state.cancelUpload(upload.key);
      expect(state.uploading()).toBe(false);
      await sent;
      expect(state.attachedFiles()).toEqual([]);
      quiet();
    });

    it('ends the request itself', async () => {
      let signal: AbortSignal | null | undefined;
      const { state, quiet } = await holding();
      vi.stubGlobal('fetch', (_: string, init: RequestInit) => {
        signal = init.signal;
        return new Promise((_answer, refuse) => signal!.addEventListener('abort', () => refuse(signal!.reason)));
      });
      const sent = state.attachPasted(file);
      state.cancelUpload(state.pendingUploads()[0].key);
      await sent;
      expect(signal?.aborted).toBe(true);
      quiet();
    });

    it.each([
      ['a stored file', { file: stored }],
      ['a question', duplicate],
    ])('takes nothing from %s that arrives after the cancel', async (_, answer) => {
      const { state, held, quiet } = await holding();
      const sent = state.attachChosen(file);
      await vi.waitFor(() => expect(held).toHaveLength(1));
      state.cancelUpload(state.pendingUploads()[0].key);
      held[0](jsonResponse(answer));
      await sent;
      await new Promise((done) => setTimeout(done, 20));
      expect(state.attachedFiles()).toEqual([]);
      expect(state.conflict()).toBeNull();
      quiet();
    });

    it('leaves another upload on its way', async () => {
      const { state, held } = await holding();
      const wrong = state.attachPasted(file);
      const right = state.attachPasted(new File(['y'], '', { type: 'image/png' }));
      await vi.waitFor(() => expect(held).toHaveLength(2));
      state.cancelUpload(state.pendingUploads()[0].key);
      await wrong;
      expect(state.pendingUploads().map((upload) => upload.filename)).toEqual(['pasted image']);
      held[1](jsonResponse({ file: { ...stored, id: 'f-2' } }));
      await right;
      expect(state.uploading()).toBe(false);
      expect(state.attachedFiles().map((f) => f.id)).toEqual(['f-2']);
    });

    it.each(['chip', 'dialog'])('gives up the answer to a question, from the %s', async (from) => {
      const { state, held, quiet } = await holding();
      const first = state.attachChosen(file);
      await vi.waitFor(() => expect(held).toHaveLength(1));
      held[0](jsonResponse(duplicate));
      await first;
      const answered = state.resolveConflict('replace');
      expect(state.resolvingConflict()).toBe(true);
      if (from === 'chip') state.cancelUpload(state.pendingUploads()[0].key);
      else state.cancelConflict();
      expect(state.uploading()).toBe(false);
      await answered;
      expect(state.conflict()).toBeNull();
      expect(state.resolvingConflict()).toBe(false);
      held[1]?.(jsonResponse({ file: stored }));
      await new Promise((done) => setTimeout(done, 20));
      expect(state.attachedFiles()).toEqual([]);
      quiet();
    });
  });
});
