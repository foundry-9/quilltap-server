import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { jsonResponse } from '../../testing/query-harness';
import { SalonOwnDialogs } from './own-dialogs';
import { SalonDialogs } from './salon-dialogs';
import { SalonPictures } from './salon-pictures';
import { SALON_PROVIDERS } from './salon-session';
import { CHAT_ID, SalonServer, button, connectSession, message, openSalon } from './testing';

@Component({
  selector: 'qt-dialogued-salon',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SalonOwnDialogs],
  template: `<qt-salon-own-dialogs (messageWanted)="wanted.push($event)" />`,
  providers: SALON_PROVIDERS,
})
class DialoguedSalon {
  readonly session = connectSession();
  readonly pictures = inject(SalonPictures);
  readonly dialogs = inject(SalonDialogs);
  readonly wanted: string[] = [];
}

const MAP = { id: 'file-1', filename: 'map.png', filepath: 'files/map.png', mimeType: 'image/png' };
const lines = () => [message('m-1', 'USER', 'Look.', { attachments: [MAP] }), message('m-2', 'ASSISTANT', 'I see.')];
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
const says = (text: string) => () => expect(dialog()?.textContent).toContain(text);

afterEach(() => {
  clearBody();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('saving a picture', () => {
  const albums = `GET /api/v1/chats/${CHAT_ID}?action=photo-albums`;
  const save = `POST /api/v1/chats/${CHAT_ID}/messages/m-1?action=save-image`;
  const open = async (answers: Record<string, unknown>) => {
    const server = new SalonServer(lines(), {}, { [albums]: { albums: [{ mountPointId: 'p', name: 'Percival Quoin', kind: 'character' }, { mountPointId: 'a', name: 'Ada Thimble', kind: 'character', isUserCharacter: true, isDefault: true }] }, ...answers });
    const salon = await openSalon(DialoguedSalon);
    salon.host.pictures.save(salon.session.messages()[0], 'file-1');
    await salon.until(() => expect(dialog()?.querySelector('select')?.value).toBe('a'));
    return { ...salon, server };
  };

  it('leaves the album of a frozen store out', async () => {
    await open({ [albums]: { albums: [
      { mountPointId: 'f', name: 'Bertram Vole', kind: 'character', isUserCharacter: true, frozen: true },
      { mountPointId: 'a', name: 'Ada Thimble', kind: 'character', isDefault: true },
    ] } });
    expect([...dialog()!.querySelectorAll('option')].map((one) => one.value)).toEqual(['a']);
  });

  it('offers the chat’s albums, the operator’s own first chosen, and files it with its caption', async () => {
    const { server, until, toasts } = await open({ [save]: { data: { mountPoint: 'Ada Thimble', relativePath: 'photos/map.png' } } });
    expect(dialog()!.textContent).toContain('Ada Thimble (you)');
    const caption = dialog()!.querySelector<HTMLInputElement>('#save-image-caption')!;
    caption.value = ' The old road ';
    caption.dispatchEvent(new Event('input'));
    button(dialog()!, 'Save image').click();
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('POST', `/api/v1/chats/${CHAT_ID}/messages`)[0].body).toEqual({ fileId: 'file-1', mountPointId: 'a', caption: 'The old road' });
    expect(toasts.success).toHaveBeenCalledWith('Saved to Ada Thimble');
  });

  it('says that the album has it already, and stays', async () => {
    const { until } = await open({ [save]: () => jsonResponse({ code: 'ALREADY_SAVED' }, 409) });
    button(dialog()!, 'Save image').click();
    await until(says('That picture is already in this album.'));
  });

  it('says why a store refused the picture, and not that the album has it', async () => {
    const refusal = 'The folder of "Harbor Papers" cannot be reached.';
    const { until } = await open({ [save]: () => jsonResponse({ error: refusal, code: 'CONFLICT' }, 409) });
    button(dialog()!, 'Save image').click();
    await until(says(refusal));
    expect(dialog()!.textContent).not.toContain('already in this album');
  });

  it('says that a file has the path of the album, and not that the picture is there', async () => {
    const { until } = await open({ [save]: () => jsonResponse({ error: '"photos" is a file, so nothing can be put inside it.', code: 'PATH_TAKEN' }, 409) });
    button(dialog()!, 'Save image').click();
    await until(says('"photos" is a file, so nothing can be put inside it.'));
    expect(dialog()!.textContent).not.toContain('already in this album');
  });
});

describe('looking at a picture', () => {
  it('keeps it in an album, and takes it off the chat when it is deleted', async () => {
    const server = new SalonServer(lines(), {}, { 'POST /api/v1/characters/character-seat-ada/photos': {}, 'DELETE /api/v1/chat-files/file-1': { success: true } });
    const { host, until, toasts, confirm } = await openSalon(DialoguedSalon);
    host.pictures.view('/files/map.png', 'map.png', 'file-1');
    await until(() => expect(dialog()?.querySelector('img')?.getAttribute('src')).toBe('/files/map.png'));
    button(dialog()!, "Save to Ada Thimble's photo album").click();
    await until(() => expect(toasts.success).toHaveBeenCalledWith("Saved to Ada Thimble's photo album"));
    expect(server.asked('POST', '/api/v1/characters/')[0].body).toEqual({ linkId: 'file-1' });

    confirm.mockResolvedValueOnce(false);
    button(dialog()!, 'Delete image').click();
    await until(() => expect(confirm).toHaveBeenCalledTimes(1));
    expect(server.asked('DELETE', '/api/v1/chat-files')).toEqual([]);
    await until(() => expect(button(dialog()!, 'Delete image').disabled).toBe(false));
    button(dialog()!, 'Delete image').click();
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('DELETE', '/api/v1/chat-files/file-1')).toHaveLength(1);
  });

  describe('that is in use', () => {
    /** The refusal: what carries the picture, and the chats it was uploaded to or made in. */
    const refuse = (filedForChats: string[]) => () => jsonResponse({ error: 'File is linked to other items', details: {
      code: 'FILE_HAS_ASSOCIATIONS',
      associations: { characters: [], messages: [{ chatId: CHAT_ID, chatName: 'Tea', messageId: 'm-1' }] },
      filedForChats,
    } }, 400);
    const forced = 'DELETE /api/v1/chat-files/file-1?dissociate=true';
    const open = async (answers: Record<string, unknown>) => {
      const server = new SalonServer(lines(), {}, { [forced]: { success: true }, ...answers });
      const salon = await openSalon(DialoguedSalon);
      salon.host.pictures.view('/files/map.png', 'map.png', 'file-1');
      await salon.until(() => expect(dialog()?.querySelector('img')).toBeTruthy());
      return { ...salon, deletes: () => server.asked('DELETE', '/api/v1/chat-files/file-1').length };
    };

    it('goes on the one question when it is this chat’s own', async () => {
      const { until, confirm, deletes } = await open({ 'DELETE /api/v1/chat-files/file-1': refuse([CHAT_ID]) });
      button(dialog()!, 'Delete image').click();
      await until(() => expect(dialog()).toBeNull());
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(deletes()).toBe(2);
    });

    it.each([['no chat’s own', []], ['another chat’s own', ['chat-elsewhere']]])('asks again when it is %s, and says that the original goes', async (_whose, filedForChats) => {
      const { until, confirm, deletes } = await open({ 'DELETE /api/v1/chat-files/file-1': refuse(filedForChats) });
      confirm.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
      button(dialog()!, 'Delete image').click();
      await until(() => expect(confirm).toHaveBeenCalledTimes(2));
      expect(confirm.mock.calls[1][0]).toMatchObject({ body: expect.stringContaining('deletes the original') });
      await until(() => expect(button(dialog()!, 'Delete image').disabled).toBe(false));
      expect(deletes()).toBe(1);

      button(dialog()!, 'Delete image').click();
      await until(() => expect(dialog()).toBeNull());
      expect(confirm).toHaveBeenCalledTimes(4);
      expect(deletes()).toBe(3);
    });

    it('is cleared from the chat when its bytes are missing, once the person has been told', async () => {
      const { until, confirm, deletes } = await open({
        'HEAD /files/map.png': () => new Response(null, { status: 404 }),
        'DELETE /api/v1/chat-files/file-1': refuse([]),
      });
      dialog()!.querySelector('img')!.dispatchEvent(new Event('error'));
      await until(says('Image Deleted'));
      [...dialog()!.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Remove')!.click();
      await until(() => expect(dialog()).toBeNull());
      // The placeholder's own question, then the uses.
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1][0]).toMatchObject({ body: expect.stringContaining('deletes the original') });
      expect(deletes()).toBe(2);
    });
  });

  it('closes a picture that turns out to be gone already when it is removed, and reads the chat again', async () => {
    const server = new SalonServer(lines(), {}, {
      'HEAD /files/map.png': () => new Response(null, { status: 404 }),
      'DELETE /api/v1/chat-files/file-1': () => jsonResponse({ error: 'File not found' }, 404),
    });
    const { host, until, toasts } = await openSalon(DialoguedSalon);
    host.pictures.view('/files/map.png', 'map.png', 'file-1');
    await until(() => expect(dialog()?.querySelector('img')).toBeTruthy());
    dialog()!.querySelector('img')!.dispatchEvent(new Event('error'));
    await until(says('Image Deleted'));
    const reads = server.asked('GET', `/api/v1/chats/${CHAT_ID}`).length;
    [...dialog()!.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Remove')!.click();
    await until(() => expect(dialog()).toBeNull());
    expect(server.asked('DELETE', '/api/v1/chat-files/file-1')).toHaveLength(1);
    await until(() => expect(server.asked('GET', `/api/v1/chats/${CHAT_ID}`).length).toBeGreaterThan(reads));
    expect(toasts.error).not.toHaveBeenCalled();
  });

  it('says why a picture no chat claims could not be removed, and stays', async () => {
    const server = new SalonServer(lines(), {}, {
      'HEAD /files/map.png': () => new Response(null, { status: 404 }),
      'DELETE /api/v1/chat-files/file-1': () => jsonResponse({ error: 'Chat not found' }, 404),
    });
    const { host, until, toasts } = await openSalon(DialoguedSalon);
    host.pictures.view('/files/map.png', 'map.png', 'file-1');
    await until(() => expect(dialog()?.querySelector('img')).toBeTruthy());
    dialog()!.querySelector('img')!.dispatchEvent(new Event('error'));
    await until(says('Image Deleted'));
    [...dialog()!.querySelectorAll('button')].find((b) => b.textContent!.trim() === 'Remove')!.click();
    await until(() => expect(toasts.error).toHaveBeenCalledWith('Chat not found'));
    expect(server.asked('DELETE', '/api/v1/chat-files/file-1')).toHaveLength(1);
    expect(dialog()?.textContent).toContain('Image Deleted');
  });

  it('offers neither for a picture that is no file of the chat', async () => {
    new SalonServer(lines());
    const { host, until } = await openSalon(DialoguedSalon);
    host.pictures.view('/x.png', 'x.png');
    await until(() => expect(dialog()).not.toBeNull());
    expect([...dialog()!.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual(expect.arrayContaining(['Download', 'Copy to clipboard', 'Close']));
    expect(() => button(dialog()!, 'Delete image')).toThrow();
  });
});

describe('re-attributing a line', () => {
  it('offers everybody but its speaker, and brings the line back into view', async () => {
    const server = new SalonServer(lines(), {}, { 'POST /api/v1/messages/m-2?action=reattribute': { memoriesDeleted: 1 } });
    const { host, session, until, toasts } = await openSalon(DialoguedSalon);
    session.reattributing.set('m-2');
    await until(says('Any memories associated with this message will be deleted.'));
    expect(button(dialog()!, 'Re-attribute').disabled).toBe(true);
    const seats = [...dialog()!.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')];
    expect(seats.map((b) => b.querySelector('.font-semibold')?.textContent)).toEqual(['Ada Thimble']);
    seats[0].click();
    await until(() => expect(button(dialog()!, 'Re-attribute').disabled).toBe(false));
    button(dialog()!, 'Re-attribute').click();
    await until(() => expect(host.wanted).toEqual(['m-2']));
    expect(server.asked('POST', '/api/v1/messages/m-2')[0].body).toEqual({ newParticipantId: 'seat-ada' });
    expect(toasts.success).toHaveBeenCalledWith('Message re-attributed to Ada Thimble. 1 memory deleted.');
    expect(session.reattributing()).toBeNull();
  });
});

describe('attaching from the library', () => {
  it('lists the places files are kept, but no character’s vault', async () => {
    const store = (id: string, name: string, more: object = {}) => ({ id, name, mountType: 'database', storeType: 'documents', enabled: true, ...more });
    new SalonServer(lines(), {}, {
      'GET /api/v1/mount-points': { mountPoints: [store('u', 'Uploads', { isUploadsStore: true }), store('s', 'The Ledger'), store('v', 'A Vault', { storeType: 'character' }), store('off', 'The Cold Room', { enabled: false }), store('raw', 'Half made', { enabled: false, conversionStatus: 'converting' })] },
      'GET /api/v1/projects': { projects: [{ id: 'p', name: 'The Emerald Affair' }] },
      [`GET /api/v1/chats/${CHAT_ID}?action=group-stores`]: { stores: [store('g', 'The Club')] },
      [`GET /api/v1/chats/${CHAT_ID}?action=photo-albums`]: { albums: [{ name: 'Ada Thimble', kind: 'character', characterId: 'c', isUserCharacter: true, frozen: true }] },
    });
    const { session, until } = await openSalon(DialoguedSalon);
    session.libraryPickerOpen.set(true);
    const cards = () => [...(dialog()?.querySelectorAll('.qt-card .font-medium') ?? [])].map((c) => c.textContent);
    await until(() => expect(cards()).toEqual(['Quilltap Uploads', 'Ada Thimble\u0027s Photos', 'The Club', 'The Emerald Affair', 'The Ledger', 'The Cold Room']));
    [...dialog()!.querySelectorAll<HTMLButtonElement>('.qt-card')].at(-1)!.click();
    await until(says('Browse Files — The Cold Room'));
    button(dialog()!, 'Back').click();
    await until(says('Choose File Source'));
  });
});

describe('a file the server already has', () => {
  it('waits for the dialog that settles it', async () => {
    new SalonServer([], {}, { [`POST /api/v1/chats/${CHAT_ID}/files`]: { duplicate: true, conflictType: 'content', existingFile: { id: 'o' }, newFile: {} } });
    const { host, session, until } = await openSalon(DialoguedSalon);
    await session.composer.attachChosen(new File(['x'], 'map.png'));
    await until(() => expect(host.dialogs.open$().map((dialog) => dialog.id)).toEqual(['file-conflict']));
    expect(session.composer.conflict()).toMatchObject({ conflictType: 'content', existingFile: { id: 'o' } });
  });
});

describe('deleting a line with memories', () => {
  it('asks what becomes of them', async () => {
    const server = new SalonServer(lines(), {}, {
      'DELETE /api/v1/messages/m-2': { requiresConfirmation: true, memoryCount: 2, memoryCountBeyondLine: 0, savedAction: null, memorySource: 'turn', isSwipeGroup: false },
      'DELETE /api/v1/messages/m-2?memoryAction=DELETE_MEMORIES&skipConfirmation=true&warnedOf=0': { memoriesDeleted: 2 },
    });
    const { session, until, toasts } = await openSalon(DialoguedSalon);
    await session.actions.deleteMessage('m-2');
    await until(says('The Commonplace Book holds 2 memories drawn from the turn this line belongs to.'));
    button(dialog()!, 'Delete message').click();
    await until(() => expect(dialog()).toBeNull());
    expect(toasts.success).toHaveBeenCalledWith('Deleted message and 2 memories');
    expect(server.asked('DELETE', '/api/v1/messages')).toHaveLength(2);
  });

  it('shows the question again with the new numbers, the choice still selected', async () => {
    const question = (memoryCount: number, memoryCountBeyondLine: number) => ({
      requiresConfirmation: true, memoryCount, memoryCountBeyondLine, savedAction: null, memorySource: 'turn', rereadable: true, isSwipeGroup: false, messageIds: ['m-2'],
    });
    const answerOn = (warnedOf: number) => `DELETE /api/v1/messages/m-2?memoryAction=REGENERATE_MEMORIES&skipConfirmation=true&warnedOf=${warnedOf}`;
    new SalonServer(lines(), {}, {
      'DELETE /api/v1/messages/m-2': question(2, 1),
      [answerOn(1)]: question(3, 2),
      [answerOn(2)]: { success: true, memoriesDeleted: 3, memoryJobId: 'j' },
    });
    const { session, until, toasts } = await openSalon(DialoguedSalon);
    await session.actions.deleteMessage('m-2');
    await until(says('1 of these 2 belongs to another line of the turn'));
    const reread = () => dialog()!.querySelector<HTMLInputElement>('input[value="REGENERATE_MEMORIES"]')!;
    reread().click();
    button(dialog()!, 'Delete message').click();
    await until(says('2 of these 3 belong to other lines of the turn'));
    expect(reread().checked).toBe(true);
    button(dialog()!, 'Delete message').click();
    await until(() => expect(dialog()).toBeNull());
    expect(toasts.success).toHaveBeenCalledWith('Deleted message and 3 memories; fresh ones are being drawn from what is left of the turn');
  });
});
