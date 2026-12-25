import { clearBody, mount, settle } from '../../testing/dom';
import { NewChatModal } from './new-chat-modal';
import { ODILE, WREN, defaultsFor, newChatBed, type FakeServer } from './testing';

const PROFILES = [
  { id: 'image-1', name: 'Gallery', provider: 'ACME_PAINT', modelName: 'acme-1' },
  { id: 'image-2', name: 'Cellar', provider: 'ACME_PAINT', modelName: 'acme-2' },
];

/** The New Chat form's image profile picker (lane L22 filled the slot; the form is L2's). */
describe('the New Chat form’s image profile', () => {
  beforeEach(() => localStorage.setItem('quilltap:new-chat:more-options-open', 'true'));
  afterEach(() => {
    localStorage.removeItem('quilltap:new-chat:more-options-open');
    clearBody();
    vi.unstubAllGlobals();
  });

  const picker = () => document.querySelector<HTMLSelectElement>('select[aria-label="Image profile"]');

  async function open(server: Partial<FakeServer>) {
    const bed = newChatBed({ initialCharacterId: ODILE.id }, server, { characterName: ODILE.name });
    const { fixture } = mount(NewChatModal);
    const until = (check: () => void) =>
      vi.waitFor(async () => {
        await settle(fixture);
        check();
      });
    await until(() => expect(document.querySelector('.new-chat-form')?.textContent).toContain('Image Generation Profile (Optional)'));
    return { ...bed, until };
  }

  it('says there are none, with no picker', async () => {
    await open({});
    expect(picker()).toBeNull();
    expect(document.querySelector('.new-chat-form')?.textContent).toContain('No image profiles configured.');
  });

  it('starts at the casting’s default, lists by the cast’s tags, and sends a pick', async () => {
    const { until, requests, created } = await open({
      imageProfiles: PROFILES,
      defaults: (ids) => ({ ...defaultsFor(ids), imageProfileId: 'image-1' }),
    });
    await until(() => expect(picker()?.value).toBe('image-1'));
    await until(() =>
      expect(requests.map((one) => one.url)).toContain(
        `/api/v1/image-profiles?sortByCharacter=${ODILE.id}&sortByUserCharacter=${WREN.id}`,
      ),
    );
    await until(() => expect(picker()?.options).toHaveLength(3));
    picker()!.value = 'image-2';
    picker()!.dispatchEvent(new Event('change'));
    await until(() => expect(picker()!.closest('.new-chat-form')!.textContent).toContain('acme-2'));
    [...document.querySelectorAll('button')].find((one) => one.textContent?.trim() === 'Start Chat')!.click();
    await until(() => expect(created()).toMatchObject({ imageProfileId: 'image-2' }));
  });
});
