import { expectDiscardQuestion } from '../../../testing/discard-question';
import { clearBody, settle } from '../../../testing/dom';
import { button, buttons, dialog, mountAurora, text, type } from '../../aurora/spec-harness';
import { DETAIL, blank, choose, refusal, server, writes } from '../spec-harness';
import { ProgressionsSection } from './progressions-section';

/** A span long finished, so its line reads the same on any clock. */
const CANNON = {
  name: 'Cannon recharge',
  startTime: '2020-01-01T14:00:00Z',
  endTime: '2020-01-01T14:10:00Z',
  timeIncrement: 'minute',
  percentageReport: true,
  reportFrequency: 'turn',
  onComplete: 'keep',
};
/** It ends before it begins, so it cannot be read. */
const BROKEN = { ...CANNON, name: 'Broken', endTime: '2019-01-01T00:00:00Z' };
const PATCH = `PUT ${DETAIL}?action=patch-metadata`;

async function show(metadata: unknown, archivedAt: string | null = null) {
  const bed = await mountAurora(ProgressionsSection, {
    routes: { [`GET ${DETAIL}`]: { character: blank({ metadata, archivedAt } as never) }, [PATCH]: { success: true } },
    inputs: { characterId: 'c1', characterName: 'Ada' },
  });
  await bed.until(() => expect(text(bed.element)).not.toContain('Loading'));
  return bed;
}
type Bed = Awaited<ReturnType<typeof show>>;

const press = async (bed: Bed, name: string, root?: ParentNode) => {
  button(name, root).click();
  await settle(bed.fixture);
};
const placed = <E extends HTMLElement = HTMLInputElement>(placeholder: string) => document.querySelector<E>(`[placeholder="${placeholder}"]`)!;
const wrapped = <E extends HTMLElement = HTMLInputElement>(words: string) =>
  [...dialog()!.querySelectorAll('label')].find((one) => text(one).startsWith(words))!.control as E;
const removeFirst = async (bed: Bed) => {
  document.querySelector<HTMLElement>('button[aria-label^="Delete progression "]')!.click();
  await settle(bed.fixture);
  await press(bed, 'Delete progression');
};
type Sent = { set: { progressions: Record<string, Record<string, unknown>> } };
const sent = (bed: Bed) => (writes(bed)[0].body as Sent).set.progressions;

describe('qt-progressions-section', () => {
  afterEach(() => {
    clearBody();
    vi.unstubAllGlobals();
  });

  it('lists an entry with its id, its state and the line the character reads', async () => {
    const bed = await show({ progressions: { cannon: CANNON } });
    const row = document.querySelector('h4')!.closest('.qt-card');
    expect(text(row)).toContain('Cannon recharge cannon complete');
    expect(text(row?.querySelector('.italic'))).not.toBe('');
    expect(text(bed.element)).not.toContain('could not be read');
  });

  it('invites a first one', async () => {
    const bed = await show({});
    await press(bed, 'Create First Progression');
    expect(text(dialog())).toContain('New progression');
  });

  it.each([
    [{ broken: BROKEN }, 'One entry in this character’s metadata.json could not be read and is being skipped: broken . Editing the file directly is the way to mend it.', ['broken']],
    [{ broken: BROKEN, worse: 4 }, '2 entries in this character’s metadata.json could not be read and are being skipped: broken , worse . Editing the file directly is the way to mend them.', ['broken', 'worse']],
  ])('names what the vault holds that could not be read', async (progressions, words, ids) => {
    const bed = await show({ progressions });
    const note = [...bed.element.querySelectorAll('p')].find((one) => text(one).includes('could not be read'))!;
    expect(text(note).replace(/\s+([.,])/g, '$1')).toBe(words.replace(/\s+([.,])/g, '$1'));
    expect([...note.querySelectorAll('code')].slice(1).map(text)).toEqual(ids);
  });

  it('an archived character’s are read, not changed', async () => {
    const bed = await show({ progressions: { cannon: CANNON } }, '2026-09-01T00:00:00Z');
    expect(text(bed.element)).toContain('Ada is archived, so this card is read-only.');
    for (const name of ['+ Add Progression', 'Edit progression Cannon recharge', 'Delete progression Cannon recharge']) {
      expect(button(name).disabled, name).toBe(true);
    }
  });

  describe('a write', () => {
    it('drops the reserved key when the last one goes, and never sends the rest of the sheet', async () => {
      const bed = await show({ house: 'Marl', progressions: { cannon: CANNON } });
      await removeFirst(bed);
      await bed.until(() => expect(bed.toasts()).toEqual(['Progression removed']));
      expect(writes(bed)).toEqual([{ asked: PATCH, body: { unset: ['progressions'] } }]);
    });

    it('keeps the others, those that could not be read among them (#239)', async () => {
      const bed = await show({ progressions: { cannon: CANNON, broken: BROKEN } });
      await removeFirst(bed);
      await bed.until(() => expect(writes(bed)).toHaveLength(1));
      expect(writes(bed)[0].body).toEqual({ set: { progressions: { broken: BROKEN } } });
    });

    it('an edit is stamped, so the next turn reports it, and leaves the rest as it was', async () => {
      const bed = await show({ progressions: { cannon: CANNON, broken: BROKEN } });
      await press(bed, 'Edit progression Cannon recharge');
      type(placed('Cannon recharge'), 'Main gun recharge');
      await settle(bed.fixture);
      await press(bed, 'Save changes');
      await bed.until(() => expect(bed.toasts()).toEqual(['Progression updated']));
      expect(sent(bed)['broken']).toEqual(BROKEN);
      expect(sent(bed)['cannon']).toMatchObject({ name: 'Main gun recharge', updatedAt: expect.any(String) });
      expect(dialog()).toBeNull();
    });

    describe('after something else changed the row (#872)', () => {
      const RESET = { ...CANNON, endTime: '2020-01-01T18:00:00Z' };
      const HARVEST = { ...CANNON, name: 'Harvest' };

      /** The page has read the first row; then a tool resets the cannon. */
      async function stale() {
        const held = server({ metadata: { progressions: { cannon: CANNON, harvest: HARVEST } } } as never, { [PATCH]: { success: true } });
        const bed = await mountAurora(ProgressionsSection, { routes: held.routes, inputs: { characterId: 'c1', characterName: 'Ada' } });
        await bed.until(() => expect(text(bed.element)).toContain('Harvest'));
        held.rewrite({ metadata: { progressions: { cannon: RESET, harvest: HARVEST } } } as never);
        return bed;
      }

      it('an edit sends the others as they are now', async () => {
        const bed = await stale();
        await press(bed, 'Edit progression Harvest');
        type(placed('Cannon recharge'), 'Late harvest');
        await settle(bed.fixture);
        await press(bed, 'Save changes');
        await bed.until(() => expect(bed.toasts()).toEqual(['Progression updated']));
        expect(sent(bed)['cannon']).toEqual(RESET);
        expect(sent(bed)['harvest']).toMatchObject({ name: 'Late harvest' });
      });

      it('a removal does too', async () => {
        const bed = await stale();
        document.querySelector<HTMLElement>('button[aria-label="Delete progression Harvest"]')!.click();
        await settle(bed.fixture);
        await press(bed, 'Delete progression');
        await bed.until(() => expect(bed.toasts()).toEqual(['Progression removed']));
        expect(sent(bed)).toEqual({ cannon: RESET });
      });

      it('writes nothing when the row cannot be read again, and the form stays', async () => {
        const bed = await stale();
        await press(bed, 'Edit progression Harvest');
        const answer = globalThis.fetch;
        vi.stubGlobal('fetch', (input: string, init?: RequestInit) =>
          (init?.method ?? 'GET') === 'GET' ? Promise.resolve(refusal('The vault is shut', 500)) : answer(input, init),
        );
        await press(bed, 'Save changes');
        await bed.until(() => expect(bed.toasts()).toHaveLength(1));
        expect(writes(bed)).toEqual([]);
        expect(dialog()).not.toBeNull();
      });
    });

    it('is refused over a reserved key that is no object, and the form stays', async () => {
      const bed = await show({ progressions: ['not', 'an', 'object'] });
      await press(bed, '+ Add Progression');
      type(placed('Cannon recharge'), 'Fuse');
      type(wrapped('Begins'), '2020-01-01T10:00');
      type(wrapped('Ends'), '2020-01-01T11:00');
      await settle(bed.fixture);
      await press(bed, 'Add progression');
      await bed.until(() => expect(bed.toasts()).toHaveLength(1));
      expect(writes(bed)).toEqual([]);
      expect(dialog()).not.toBeNull();
    });
  });

  describe('the editor', () => {
    it('takes the id from the name until the id is written, and refuses one in use', async () => {
      const bed = await show({ progressions: { cannon: CANNON } });
      await press(bed, '+ Add Progression');
      type(placed('Cannon recharge'), 'Cannon recharge');
      await settle(bed.fixture);
      expect(placed('cannon').value).toBe('cannon-recharge');
      type(placed('cannon'), 'cannon');
      type(placed('Cannon recharge'), 'Another');
      await settle(bed.fixture);
      expect(placed('cannon').value).toBe('cannon');
      await press(bed, 'Add progression');
      expect(text(dialog())).toContain('already carries a progression called “cannon”');
      expect(writes(bed)).toEqual([]);
    });

    it.each([
      ['Escape', undefined],
      ['its X', () => button('Close').click()],
    ])('%s asks before a half-written one is thrown away', async (_way, close) => {
      const bed = await show({});
      await press(bed, 'Create First Progression');
      type(placed('Cannon recharge'), 'Long siege');
      await settle(bed.fixture);
      await expectDiscardQuestion(close);
    });

    it('its X closes an untouched one at once', async () => {
      const bed = await show({});
      await press(bed, 'Create First Progression');
      await press(bed, 'Close');
      expect(dialog()).toBeNull();
    });

    it('fixes the id of an entry there already: a tool addresses it', async () => {
      const bed = await show({ progressions: { cannon: CANNON } });
      await press(bed, 'Edit progression Cannon recharge');
      expect(placed('cannon').disabled).toBe(true);
      expect(placed('cannon').value).toBe('cannon');
    });

    it('refuses a span that ends before it begins', async () => {
      const bed = await show({});
      await press(bed, '+ Add Progression');
      type(placed('Cannon recharge'), 'Fuse');
      type(wrapped('Begins'), '2026-09-08T14:00');
      type(wrapped('Ends'), '2026-09-08T13:00');
      await settle(bed.fixture);
      await press(bed, 'Add progression');
      expect(text(dialog())).toContain('strictly after startTime');
      expect(writes(bed)).toEqual([]);
    });

    it('shows what the character and the others would read, and says when it is private', async () => {
      const bed = await show({ progressions: { cannon: CANNON } });
      await press(bed, 'Edit progression Cannon recharge');
      expect(text(dialog())).toContain('As Ada would read it now:');
      expect(text(dialog())).not.toContain('Nothing — it is private.');
      wrapped('Public').click();
      await settle(bed.fixture);
      expect(text(dialog())).toContain('Nothing — it is private.');
      await press(bed, 'Save changes');
      await bed.until(() => expect(sent(bed)['cannon']['public']).toBe(false));
    });

    it('writes the cadence in the schema’s own grammar', async () => {
      const bed = await show({ progressions: { cannon: CANNON } });
      await press(bed, 'Edit progression Cannon recharge');
      expect(document.querySelector<HTMLInputElement>('[aria-label="Cadence count"]')!.disabled).toBe(true);
      // The radio's words hold two more controls, so its label is found by the radio.
      [...dialog()!.querySelectorAll<HTMLInputElement>('input[type="radio"]')].at(-1)!.click();
      await settle(bed.fixture);
      type(document.querySelector<HTMLInputElement>('[aria-label="Cadence count"]')!, '2');
      choose(document.querySelector<HTMLSelectElement>('[aria-label="Cadence unit"]')!, 'd');
      await settle(bed.fixture);
      await press(bed, 'Save changes');
      await bed.until(() => expect(sent(bed)['cannon']['reportFrequency']).toBe('2d'));
    });

    it('names a placeholder in the wrong brackets, and those an open end leaves blank', async () => {
      const bed = await show({ progressions: { cannon: CANNON } });
      await press(bed, 'Edit progression Cannon recharge');
      const wording = wrapped<HTMLTextAreaElement>('How it’s told');
      type(wording, 'You are ((elapsedWhole)) along.');
      await settle(bed.fixture);
      expect(text(dialog())).toContain('write {{elapsedWhole}}, or it is shown exactly as typed.');
      type(wording, '{{remaining}} to go, {{percent}} done.');
      wrapped('No end').click();
      await settle(bed.fixture);
      expect(text(dialog())).toContain('With no end, {{remaining}}, {{percent}} have nothing to say and will be left blank.');
      for (const token of ['{{elapsedWhole}}', '{{percent}}', '{{quantity}}', '{{increment}}']) {
        expect([...dialog()!.querySelectorAll('dt')].map(text)).toContain(token);
      }
      expect(buttons('+1 hour')).toEqual([]);
    });
  });
});
