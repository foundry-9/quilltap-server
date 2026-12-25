import { clearBody, settle } from '../../testing/dom';
import { button, buttons, dialog, field, mountAurora, text, type } from '../aurora/spec-harness';
import { RenameReplace } from './rename-replace';
import { DETAIL, refusal, writes } from './spec-harness';

const RENAME = `POST ${DETAIL}?action=rename`;
const SUMMARY = { characterFields: 1, physicalDescriptions: 0, memories: 1, chatTitles: 0, chatMessages: 0, total: 2 };
const FOUND = {
  replacements: [{ type: 'character', field: 'description', location: 'Character', oldText: 'Ada', newText: 'Adela', context: 'Ada rows.' }],
  summary: SUMMARY,
};

async function show(answer: object | ((request: { body: unknown }) => unknown) = FOUND) {
  const bed = await mountAurora(RenameReplace, { routes: { [RENAME]: answer as never }, inputs: { characterId: 'c1', characterName: 'Ada' } });
  const renamed = vi.fn();
  bed.fixture.componentInstance.renamed.subscribe(renamed);
  return { bed, renamed };
}
const preview = async (bed: Awaited<ReturnType<typeof show>>['bed']) => {
  type(field('New Name'), 'Adela');
  await settle(bed.fixture);
  button('Preview Changes').click();
  await bed.until(() => expect(text(bed.element)).toContain('Preview Results'));
};
const execute = async (bed: Awaited<ReturnType<typeof show>>['bed']) => {
  button('Execute 2 Replacements').click();
  await bed.until(() => button('Execute', dialog()!).click());
};

describe('qt-rename-replace', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('shows what would change before anything does', async () => {
    const { bed } = await show();
    expect(button('Preview Changes').disabled).toBe(true);
    await preview(bed);
    expect(writes(bed)).toEqual([
      { asked: RENAME, body: { dryRun: true, additionalReplacements: [], primaryRename: { oldValue: 'Ada', newValue: 'Adela', caseSensitive: false } } },
    ]);
    expect(text(bed.element.querySelector('tbody tr'))).toContain('Ada → Adela');
  });

  it('hides the preview once a field has changed since (#240)', async () => {
    const { bed } = await show();
    await preview(bed);
    type(field('New Name'), 'Adeline');
    await settle(bed.fixture);
    expect(text(bed.element)).not.toContain('Preview Results');
    expect(buttons('Execute 2 Replacements')).toEqual([]);
  });

  it('asks before it executes, then says what was done and clears the fields', async () => {
    const { bed, renamed } = await show();
    await preview(bed);
    await execute(bed);
    await bed.until(() => expect(bed.toasts()).toEqual(['Successfully updated 2 occurrences!']));
    expect((writes(bed)[1].body as { dryRun: boolean }).dryRun).toBe(false);
    expect(renamed).toHaveBeenCalledTimes(1);
    expect(field<HTMLInputElement>('New Name').value).toBe('');
  });

  it('tells the errors of a rename that only partly worked, not a success', async () => {
    const { bed, renamed } = await show(({ body }) => ((body as { dryRun: boolean }).dryRun ? FOUND : { ...FOUND, errors: ['One memory would not budge.'] }));
    await preview(bed);
    await execute(bed);
    await bed.until(() => expect(bed.toasts()).toEqual(['Some replacements could not be made: One memory would not budge.']));
    expect(renamed).toHaveBeenCalledTimes(1);
  });

  it('shows why a preview failed', async () => {
    const { bed } = await show(refusal('The register is closed', 500));
    type(field('New Name'), 'Adela');
    await settle(bed.fixture);
    button('Preview Changes').click();
    await bed.until(() => expect(text(bed.element.querySelector('.qt-alert-error'))).toBe('The register is closed'));
  });

  it('sends only the extra pairs that are filled in', async () => {
    const { bed } = await show();
    button('Add').click();
    await settle(bed.fixture);
    button('Add').click();
    await settle(bed.fixture);
    expect(button('Preview Changes').disabled).toBe(true);
    type(document.querySelector<HTMLInputElement>('input[placeholder="e.g., Snips"]')!, 'Addie');
    type(document.querySelector<HTMLInputElement>('input[placeholder="e.g., Ace"]')!, 'Dell');
    await settle(bed.fixture);
    button('Preview Changes').click();
    await bed.until(() => expect(writes(bed)).toHaveLength(1));
    expect(writes(bed)[0].body).toEqual({ dryRun: true, additionalReplacements: [{ oldValue: 'Addie', newValue: 'Dell', caseSensitive: false }] });
  });
});
