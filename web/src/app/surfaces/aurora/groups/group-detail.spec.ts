import { By } from '@angular/platform-browser';

import type { DocumentStore, Group, GroupMember } from '@/lib/groups/group-page';
import { queryKeys } from '@/lib/query/keys';

import '../../../editor/spec-harness';
import { RichEditor } from '../../../editor/rich-editor';
import { clearBody, settle } from '../../../testing/dom';
import { jsonResponse, type RouteAnswer } from '../../../testing/query-harness';
import { WorkspaceService, type TabCloseGuard } from '../../../workspace/workspace.service';
import { button, buttons, character, dialog, field, mountAurora, text, type } from '../spec-harness';
import { GroupDetail } from './group-detail';

const STORE: DocumentStore = { id: 's1', name: 'Almanacs', mountType: 'database', fileCount: 1, totalSizeBytes: 2048, enabled: false };

function server(over: Partial<Group> = {}) {
  let group: Group = {
    id: 'g1',
    name: 'The Regatta Set',
    description: 'Idle by the river',
    instructions: 'You row together.',
    color: '',
    icon: '',
    createdAt: '',
    updatedAt: '',
    ...over,
  };
  let members: GroupMember[] = [
    { id: 'c1', name: 'Ada' },
    { id: 'c3', name: 'Cornelius', archivedAt: '2026-02-01T00:00:00.000Z' },
  ];
  let linked: DocumentStore[] = [];
  const routes: Record<string, RouteAnswer> = {
    'GET /api/v1/groups/g1': () => ({ group }),
    'PUT /api/v1/groups/g1': ({ body }) => ({ group: (group = { ...group, ...(body as Partial<Group>) }) }),
    'GET /api/v1/groups/g1?action=members': () => ({ members }),
    'POST /api/v1/groups/g1?action=addMember': ({ body }) => {
      members = [...members, { id: (body as { characterId: string }).characterId, name: 'Bertram' }];
      return { success: true };
    },
    'DELETE /api/v1/groups/g1?action=removeMember': ({ body }) => {
      members = members.filter((m) => m.id !== (body as { characterId: string }).characterId);
      return { success: true };
    },
    'GET /api/v1/characters': { characters: [character({ id: 'c1', name: 'Ada' }), character({ id: 'c2', name: 'Bertram' })] },
    'GET /api/v1/mount-points': { mountPoints: [STORE] },
    'GET /api/v1/groups/g1/mount-points': () => ({ mountPoints: linked }),
    'POST /api/v1/groups/g1/mount-points': () => ((linked = [STORE]), { success: true }),
    'DELETE /api/v1/groups/g1/mount-points?mountPointId=s1': () => ((linked = []), { success: true }),
  };
  return { routes, group: () => group, rename: (name: string) => (group = { ...group, name }) };
}

async function show(routes: Record<string, RouteAnswer>) {
  const bed = await mountAurora(GroupDetail, { routes, inputs: { groupId: 'g1' } });
  await bed.until(() => expect(text(bed.element)).not.toContain('Loading group...'));
  return bed;
}

const nameField = () => field<HTMLInputElement>('Group Name *');
const puts = (bed: Awaited<ReturnType<typeof show>>) => bed.requests.filter((r) => r.method === 'PUT').map((r) => r.body);

describe('qt-group-detail', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('says why a group cannot be shown, with a way back', async () => {
    const bed = await show({ 'GET /api/v1/groups/g1': jsonResponse({ error: 'Group not found' }, 404) });
    const closes = vi.fn();
    bed.fixture.componentInstance.closed.subscribe(closes);
    expect(text(bed.element)).toContain('Error: Group not found');
    button('Back to groups').click();
    await bed.until(() => expect(closes).toHaveBeenCalledTimes(1));
    expect(dialog()).toBeNull();
  });

  it('asks before going back with unsaved edits, and only then (#875)', async () => {
    const bed = await show(server().routes);
    const closes = vi.fn();
    bed.fixture.componentInstance.closed.subscribe(closes);
    button('Go back').click();
    await bed.until(() => expect(closes).toHaveBeenCalledTimes(1));
    expect(dialog()).toBeNull();

    type(nameField(), 'Typed, unsaved');
    button('Go back').click();
    await bed.until(() => button('Keep editing', dialog()!).click());
    await bed.until(() => expect(dialog()).toBeNull());
    expect(closes).toHaveBeenCalledTimes(1);
    expect(nameField().value).toBe('Typed, unsaved');

    button('Go back').click();
    await bed.until(() => button('Discard changes', dialog()!).click());
    await bed.until(() => expect(closes).toHaveBeenCalledTimes(2));
  });

  it('asks before its tab closes over unsaved edits (#875)', async () => {
    let guard!: TabCloseGuard;
    const register = vi.spyOn(WorkspaceService.prototype, 'registerCloseGuard').mockImplementation((_tabId, asked) => {
      guard = asked;
      return () => undefined;
    });
    const bed = await show(server().routes);
    expect(register).toHaveBeenCalledWith('tab-aurora', expect.any(Function));
    register.mockRestore();
    expect(await guard()).toBe(true);

    type(nameField(), 'Typed, unsaved');
    const answer = guard();
    await bed.until(() => button('Keep editing', dialog()!).click());
    expect(await answer).toBe(false);
  });

  it('has nothing unsaved after a save, though the server kept a cleaned SVG (#875)', async () => {
    const cleaned = '<svg xmlns="http://www.w3.org/2000/svg"></svg>';
    const { routes, group } = server();
    const bed = await show({ ...routes, 'PUT /api/v1/groups/g1': () => ({ group: { ...group(), name: 'The Rowing Set', iconSvg: cleaned } }) });
    const closes = vi.fn();
    bed.fixture.componentInstance.closed.subscribe(closes);
    type(nameField(), 'The Rowing Set ');
    button('Save Changes').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Group updated successfully!']));
    await bed.until(() => expect(nameField().value).toBe('The Rowing Set'));
    button('Go back').click();
    await bed.until(() => expect(closes).toHaveBeenCalledTimes(1));
    expect(dialog()).toBeNull();
  });

  it('still has what was typed while a save was on its way, as unsaved (#875)', async () => {
    let answer!: () => void;
    const { routes, group } = server();
    const held = new Promise<unknown>((resolve) => (answer = () => resolve({ group: { ...group(), name: 'Sent' } })));
    const bed = await show({ ...routes, 'PUT /api/v1/groups/g1': () => held });
    type(nameField(), 'Sent');
    button('Save Changes').click();
    await bed.until(() => expect(puts(bed)).toHaveLength(1));
    type(nameField(), 'Typed since');
    answer();
    await bed.until(() => expect(bed.toasts()).toEqual(['Group updated successfully!']));
    await settle(bed.fixture);
    expect(nameField().value).toBe('Typed since');
    button('Go back').click();
    await bed.until(() => expect(dialog()).not.toBeNull());
  });

  it('keeps the page and what is typed in it when the group cannot be refreshed', async () => {
    const { routes, group } = server();
    let down = false;
    const bed = await show({ ...routes, 'GET /api/v1/groups/g1': () => (down ? jsonResponse({ error: 'Starting' }, 503) : { group: group() }) });
    type(nameField(), 'Typed, unsaved');
    down = true;
    await bed.client.invalidateQueries({ queryKey: queryKeys.groups.detail('g1') });
    await bed.until(() => expect(bed.toasts().join()).toContain('The group could not be refreshed'));
    expect(nameField().value).toBe('Typed, unsaved');
  });

  it('keeps an edited form across a refetch (#170), and saves every field', async () => {
    const state = server();
    const bed = await show(state.routes);
    expect(nameField().value).toBe('The Regatta Set');
    expect(text(bed.element)).toContain('Group Instructions (Optional)');
    type(nameField(), 'The Rowing Set');
    type(field<HTMLTextAreaElement>('Description'), '');
    state.rename('Renamed elsewhere');
    await bed.client.invalidateQueries({ queryKey: queryKeys.groups.all });
    await settle(bed.fixture);
    expect(nameField().value).toBe('The Rowing Set');

    button('Save Changes').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Group updated successfully!']));
    expect(puts(bed)).toEqual([
      { name: 'The Rowing Set', description: null, instructions: 'You row together.', color: null, icon: null, iconSvg: null },
    ]);
  });

  it('takes an edit of the instructions into the save, even one made this instant', async () => {
    const bed = await show(server().routes);
    const editor = bed.fixture.debugElement.query(By.directive(RichEditor)).componentInstance as RichEditor;
    expect(editor.getMarkdown()).toBe('You row together.');
    editor.prependText('Keep time.');
    button('Save Changes').click();
    await bed.until(() => expect(puts(bed)).toHaveLength(1));
    expect((puts(bed)[0] as { instructions: string }).instructions).toContain('Keep time.');
    // The save's own answer does not reset the editor.
    expect(editor.getMarkdown()).toContain('Keep time.');
  });

  it('says the server’s sentence when a save is refused, and can be tried again', async () => {
    const bed = await show({
      ...server().routes,
      'PUT /api/v1/groups/g1': jsonResponse({ error: 'Validation error', message: 'That name will not do' }, 400),
    });
    button('Save Changes').click();
    await bed.until(() => expect(bed.toasts()).toEqual(['That name will not do']));
    expect(button('Save Changes').disabled).toBe(false);
  });

  it('shows the server’s refusal of an SVG beside the field', async () => {
    const refusal = { error: 'That SVG has a script in it', details: { code: 'INVALID_SVG' } };
    const bed = await show({ ...server().routes, 'PUT /api/v1/groups/g1': jsonResponse(refusal, 400) });
    expect(text(bed.element)).not.toContain(refusal.error);
    button('Save Changes').click();
    await bed.until(() => expect(text(bed.element)).toContain(refusal.error));
  });

  it('counts the members, marks the archived, adds one and removes one', async () => {
    const bed = await show(server().routes);
    const header = () => [...bed.element.querySelectorAll('.qt-collapsible-card-header')].map(text);
    await bed.until(() => expect(header()[0]).toBe('Members 2 members / 1 can speak (1 archived)'));
    (bed.element.querySelector('.qt-collapsible-card-header') as HTMLButtonElement).click();
    await settle(bed.fixture);
    expect(text(bed.element)).toContain('Cornelius Archived');

    button('Add Member').click();
    await settle(bed.fixture);
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Character to add"]')!;
    expect([...select.options].map((option) => option.textContent)).toEqual(['Select a character...', 'Bertram']);
    expect(button('Add').disabled).toBe(true);
    select.value = 'c2';
    select.dispatchEvent(new Event('change'));
    await settle(bed.fixture);
    button('Add').click();
    await bed.until(() => expect(header()[0]).toContain('3 members'));
    expect(bed.toasts()).toContain('Member added to group!');
    expect(button('Add Member').disabled).toBe(true);

    buttons('Remove member')[0].click();
    await bed.until(() => expect(header()[0]).toContain('2 members'));
    expect(bed.toasts()).toContain('Member removed from group!');
  });

  it('links a store and unlinks it', async () => {
    const bed = await show(server().routes);
    const header = () => bed.element.querySelectorAll<HTMLButtonElement>('.qt-collapsible-card-header')[1];
    expect(text(header())).toBe('The Scriptorium 0 stores linked');
    header().click();
    await settle(bed.fixture);
    button('Link Document Store').click();
    await settle(bed.fixture);
    const select = document.querySelector<HTMLSelectElement>('select[aria-label="Document store to link"]')!;
    select.value = 's1';
    select.dispatchEvent(new Event('change'));
    await settle(bed.fixture);
    button('Link').click();
    await bed.until(() => expect(text(header())).toBe('The Scriptorium 1 store linked'));
    expect(text(bed.element)).toContain('Almanacs database (disabled)');
    expect(text(bed.element)).toContain('1 file • 2.0 KB');
    button('Unlink document store').click();
    await bed.until(() => expect(text(header())).toBe('The Scriptorium 0 stores linked'));
  });
});
