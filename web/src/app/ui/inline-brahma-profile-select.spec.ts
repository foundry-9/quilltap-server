import { clearBody } from '../testing/dom';
import { mountSettings } from '../surfaces/settings/spec-harness';
import { InlineBrahmaProfileSelect } from './inline-brahma-profile-select';

const PROFILES = [
  { id: 'prim', name: 'Prim', provider: 'OPENAI', modelName: 'm', isDefault: true },
  { id: 'mute', name: 'Mute', provider: 'OLLAMA', allowToolUse: false },
];

async function select(value: string | null) {
  const bed = await mountSettings(InlineBrahmaProfileSelect, {
    inputs: { value, inheritLabel: 'Use my default profile', selectId: 'engine' },
    routes: { 'GET /api/v1/connection-profiles': { profiles: PROFILES } },
  });
  const element = () => bed.element.querySelector('select')!;
  await bed.until(() => expect(element().disabled).toBe(false));
  return { ...bed, select: element, lines: () => [...element().options].map((one) => one.textContent?.trim()) };
}

describe('the select of engines that may use tools', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('offers what may use tools, and null for the inherited one', async () => {
    const { select: shown, lines, instance } = await select('prim');
    expect(lines()).toEqual(['Use my default profile', 'Prim (OPENAI • m) — your default']);
    expect(shown().value).toBe('prim');
    const heard: (string | null)[] = [];
    instance.chosen.subscribe((id) => heard.push(id));
    shown().value = '';
    shown().dispatchEvent(new Event('change'));
    expect(heard).toEqual([null]);
    // It shows what is saved until the save lands.
    expect(shown().value).toBe('prim');
  });

  it('names a choice that has lost its tools, or gone', async () => {
    expect((await select('mute')).lines()).toContain('Mute — tool use switched off, so passed over');
    clearBody();
    const gone = await select('gone');
    expect(gone.lines()).toContain('(a profile that has since left the building)');
    expect(gone.select().value).toBe('gone');
  });
});
