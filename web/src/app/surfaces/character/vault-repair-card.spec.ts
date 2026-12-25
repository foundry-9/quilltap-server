import { clearBody } from '../../testing/dom';
import { button, buttons, mountAurora, text } from '../aurora/spec-harness';
import { CharacterPage } from './character-page';
import { DETAIL, refusal, server, writes } from './spec-harness';

const FILES = [
  { path: 'properties.json', keystone: true, present: true, parses: false, error: 'talkativeness: Too small' },
  { path: 'metadata.json', keystone: true, present: false, parses: null, error: null },
  { path: 'identity.md', keystone: false, present: false, parses: null, error: null },
  { path: 'description.md', keystone: false, present: true, parses: true, error: null },
];
const report = (over: object = {}) => ({ health: { linked: true, files: FILES, repairable: ['metadata.json'], needsAttention: ['properties.json'], ...over } });

describe('qt-vault-repair-card', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('takes the page’s place on a 503, with what the vault holds and what is wrong', async () => {
    const bed = await mountAurora(CharacterPage, {
      routes: { [`GET ${DETAIL}`]: refusal('Vault unreadable', 503), [`GET ${DETAIL}?action=vault-health`]: report() },
      inputs: { characterId: 'c1' },
    });
    await bed.until(() => expect(document.querySelectorAll('ul[aria-label="Vault files"] li')).toHaveLength(4));
    expect(text(document.querySelector('h1'))).toBe('This character’s vault is in disarray');
    expect([...document.querySelectorAll('ul[aria-label="Vault files"] li')].map(text)).toEqual([
      'properties.json — unreadable (talkativeness: Too small)',
      'metadata.json — missing',
      'identity.md — absent',
      'description.md — in order',
    ]);
    expect(text(bed.element)).toContain(
      'properties.json is present but will not parse. Repair leaves such files strictly alone — they hold this character’s only copy of what they say. Mend it by hand in the Scriptorium, then return here.',
    );
    // Only what is absent is offered.
    expect(buttons('Restore metadata.json')).toHaveLength(1);
  });

  it('repairs, and the page opens by itself once the vault reads', async () => {
    const state = server();
    let broken = true;
    const bed = await mountAurora(CharacterPage, {
      routes: {
        ...state.routes,
        [`GET ${DETAIL}`]: () => (broken ? refusal('Vault unreadable', 503) : { character: state.character() }),
        [`GET ${DETAIL}?action=vault-health`]: () => (broken ? report({ needsAttention: [] }) : report({ needsAttention: [], repairable: [] })),
        [`POST ${DETAIL}?action=repair-vault`]: () => ((broken = false), { seeded: ['metadata.json'] }),
      },
      inputs: { characterId: 'c1' },
    });
    await bed.until(() => button('Restore metadata.json').click());
    await bed.until(() => expect(text(document.querySelector('h1'))).toBe('Ada'));
    expect(writes(bed).map(({ asked }) => asked)).toEqual([`POST ${DETAIL}?action=repair-vault`]);
    expect(bed.toasts()).toEqual(['Restored metadata.json to their factory settings.']);
  });

  it('says why a repair failed, and can be asked again', async () => {
    const bed = await mountAurora(CharacterPage, {
      routes: {
        [`GET ${DETAIL}`]: refusal('Vault unreadable', 503),
        [`GET ${DETAIL}?action=vault-health`]: report({ linked: false, files: [], repairable: [], needsAttention: [] }),
        [`POST ${DETAIL}?action=repair-vault`]: refusal('The shelf is locked', 500),
      },
      inputs: { characterId: 'c1' },
    });
    await bed.until(() => button('Restore the vault').click());
    await bed.until(() => expect(bed.toasts()).toEqual(['The shelf is locked']));
    expect(button('Restore the vault').disabled).toBe(false);
  });
});
