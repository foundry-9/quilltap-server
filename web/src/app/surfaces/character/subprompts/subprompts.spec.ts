import { clearBody, pressMouse, settle } from '../../../testing/dom';
import { button, buttons, dialog, mountAurora, text, type } from '../../aurora/spec-harness';
import { DETAIL, editor, refusal, writes } from '../spec-harness';
import { SubpromptPicker } from './subprompt-picker';
import { SubpromptsSection } from './subprompts-section';

const URL = `${DETAIL}/subprompts`;
const BRIEF = { id: 'Brief.md', title: 'Keep it brief', content: 'You say little.', path: 'Subprompts/Brief.md' };
const titleField = () => dialog()!.querySelector<HTMLInputElement>('#subprompt-title')!;

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('qt-subprompts-section', () => {
  const show = async (subprompts = [BRIEF], routes = {}) => {
    let held = subprompts;
    const bed = await mountAurora(SubpromptsSection, {
      routes: {
        [`GET ${URL}`]: () => ({ subprompts: held }),
        [`POST ${URL}`]: ({ body }) => {
          const made = { id: 'Verse.md', path: 'Subprompts/Verse.md', ...(body as { title: string; content: string }) };
          held = [...held, made];
          return { subprompt: made };
        },
        [`DELETE ${URL}/Brief.md`]: () => ((held = []), {}),
        ...routes,
      },
      inputs: { characterId: 'c1', characterName: 'Ada' },
    });
    await bed.until(() => expect(text(bed.element)).not.toContain('Loading'));
    return bed;
  };

  it('adds one, which joins the list', async () => {
    const bed = await show([]);
    button('Create First Subprompt').click();
    await settle(bed.fixture);
    expect(text(dialog())).toContain('New Subprompt for Ada');
    expect(button('Create', dialog()!).disabled).toBe(true);
    type(titleField(), ' Speak in verse ');
    editor(bed.fixture.debugElement, 'Subprompt instruction').prependText('You rhyme.');
    await bed.until(() => expect(button('Create', dialog()!).disabled).toBe(false));
    button('Create', dialog()!).click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Subprompt created']));
    expect(writes(bed)).toEqual([{ asked: `POST ${URL}`, body: { title: 'Speak in verse', content: expect.stringContaining('You rhyme.') } }]);
    await bed.until(() => expect(text(bed.element)).toContain('Subprompts/Verse.md'));
    expect(dialog()).toBeNull();
  });

  it('typed work survives a press on the backdrop (#516); an untouched dialog closes', async () => {
    const bed = await show();
    button('Edit subprompt Keep it brief').click();
    await settle(bed.fixture);
    expect(text(dialog())).toContain('Kept on file as Subprompts/Brief.md');
    pressMouse(document.querySelector('.qt-dialog-overlay')!);
    await bed.until(() => expect(dialog()).toBeNull());
    button('Edit subprompt Keep it brief').click();
    await settle(bed.fixture);
    type(titleField(), 'Keep it short');
    await settle(bed.fixture);
    pressMouse(document.querySelector('.qt-dialog-overlay')!);
    await settle(bed.fixture);
    expect(titleField().value).toBe('Keep it short');
  });

  it('keeps the dialog and its words when a save is refused', async () => {
    const bed = await show([BRIEF], { [`PUT ${URL}/Brief.md`]: refusal('That title is taken', 409) });
    button('Edit subprompt Keep it brief').click();
    await settle(bed.fixture);
    type(titleField(), 'Keep it short');
    await settle(bed.fixture);
    button('Update', dialog()!).click();
    await bed.until(() => expect(bed.toasts()).toHaveLength(1));
    expect(titleField().value).toBe('Keep it short');
  });

  it('deletes after asking', async () => {
    const bed = await show();
    button('Delete subprompt Keep it brief').click();
    await settle(bed.fixture);
    buttons('Delete subprompt')[0].click();
    await bed.until(() => expect(bed.toasts()).toEqual(['Subprompt deleted']));
    await bed.until(() => expect(text(bed.element)).toContain('No subprompts yet.'));
  });
});

describe('qt-subprompt-picker: ids match whatever their case (#589)', () => {
  const show = async (selectedIds: string[]) => {
    const bed = await mountAurora(SubpromptPicker, {
      routes: { [`GET ${URL}`]: { subprompts: [BRIEF] } },
      inputs: { characterId: 'c1', characterName: 'Ada', selectedIds, defaultOpen: true },
    });
    const changed = vi.fn();
    bed.fixture.componentInstance.changed.subscribe(changed);
    await bed.until(() => expect(document.querySelector('[aria-label="Subprompt Keep it brief"]')).not.toBeNull());
    const box = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`);
    return { bed, changed, box };
  };

  it('shows a stored id of another case as ticked, not missing', async () => {
    const { bed, box } = await show(['brief.MD']);
    expect(box('Subprompt Keep it brief')!.checked).toBe(true);
    expect(document.querySelector('[aria-label^="Missing subprompt"]')).toBeNull();
    expect(text(bed.element)).toContain('1 of 1 in play');
  });

  it('unticking removes the stored id whatever its case; ticking adds the file’s own', async () => {
    const { bed, changed, box } = await show(['brief.MD', 'other.md']);
    box('Subprompt Keep it brief')!.click();
    expect(changed).toHaveBeenLastCalledWith(['other.md']);
    bed.fixture.componentRef.setInput('selectedIds', ['other.md']);
    await settle(bed.fixture);
    box('Subprompt Keep it brief')!.click();
    expect(changed).toHaveBeenLastCalledWith(['other.md', 'Brief.md']);
  });

  it('lists an id that matches no file as missing, so it can be unticked', async () => {
    const { changed, box } = await show(['gone.md']);
    box('Missing subprompt gone.md')!.click();
    expect(changed).toHaveBeenCalledWith([]);
  });
});
