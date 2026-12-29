import { clearBody } from '../../../testing/dom';
import { type } from '../../settings/spec-harness';
import { blur, choose, control, mountChatCard } from '../card-spec-harness';
import { DisplayCard } from './display-card';
import { OnDutyCard } from './on-duty-card';
import { PreScreeningCard } from './pre-screening-card';
import { RefusalsCard } from './refusals-card';
import { UncensoredDeskCard } from './uncensored-desk-card';

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('the Concierge’s cards', () => {
  it('send only the switch that changed, and keep showing the rest', async () => {
    const { saves, until } = await mountChatCard(DisplayCard, {
      conciergeSettings: { enabled: true, display: { mode: 'BLUR' }, preScreen: { enabled: true, threshold: 0.4 }, autoSwitchAfterRefusals: 7 },
    });
    await until(() => expect(control('Show warning badges')).toBeTruthy());
    control('Show warning badges').click();
    await until(() => expect(saves()).toHaveLength(1));
    expect(saves()[0]).toEqual({ conciergeSettings: { display: { showWarningBadges: false } } });
    await until(() => expect(control('Show warning badges').checked).toBe(false));
    expect(document.querySelector('select')!.value).toBe('BLUR');
  });

  it('send him off duty', async () => {
    const { saves, until } = await mountChatCard(OnDutyCard, {});
    await until(() => expect(control('The Concierge is on duty').checked).toBe(true));
    control('The Concierge is on duty').click();
    await until(() => expect(saves()).toEqual([{ conciergeSettings: { enabled: false } }]));
  });

  it('take a typed count of refusals whole, once, and put a blank back', async () => {
    const { saves, until, element } = await mountChatCard(RefusalsCard, { conciergeSettings: { enabled: true, autoSwitchAfterRefusals: 3 } });
    const count = () => element.querySelector<HTMLInputElement>('#concierge-auto-switch-after-refusals')!;
    await until(() => expect(count().value).toBe('3'));
    type(count(), '');
    blur(count());
    await until(() => expect(count().value).toBe('3'));
    type(count(), '1');
    type(count(), '10');
    expect(saves()).toEqual([]);
    blur(count());
    await until(() => expect(saves()).toMatchObject([{ conciergeSettings: { autoSwitchAfterRefusals: 10 } }]));
    expect(count().disabled).toBe(false);
  });

  it('save a prompt once, when it is left, and null when it is emptied', async () => {
    const { saves, until } = await mountChatCard(PreScreeningCard, {});
    const prompt = () => control<HTMLTextAreaElement>('Custom classification prompt (optional)');
    await until(() => expect(prompt()).toBeTruthy());
    type(prompt(), 'Duels ');
    type(prompt(), 'Duels at dawn are ordinary.');
    expect(saves()).toEqual([]);
    blur(prompt());
    await until(() => expect(saves()).toMatchObject([{ conciergeSettings: { preScreen: { customClassificationPrompt: 'Duels at dawn are ordinary.' } } }]));
    type(prompt(), '');
    blur(prompt());
    await until(() => expect(saves()[1]).toMatchObject({ conciergeSettings: { preScreen: { customClassificationPrompt: null } } }));
  });

  it('save the threshold once, when the pointer is lifted', async () => {
    const { saves, until, element } = await mountChatCard(PreScreeningCard, { conciergeSettings: { preScreen: { threshold: 0.7 } } });
    const range = () => element.querySelector<HTMLInputElement>('#concierge-threshold')!;
    await until(() => expect(range().value).toBe('0.7'));
    type(range(), '0.6');
    type(range(), '0.5');
    await until(() => expect(element.textContent).toContain('Detection threshold (0.5)'));
    expect(saves()).toEqual([]);
    range().dispatchEvent(new Event('pointerup', { bubbles: true }));
    await until(() => expect(saves()).toHaveLength(1));
    blur(range());
    expect(saves()).toMatchObject([{ conciergeSettings: { preScreen: { threshold: 0.5 } } }]);
  });

  it('offer the marked profiles, keep an unmarked choice in view, and clear with null', async () => {
    const { saves, until, element } = await mountChatCard(UncensoredDeskCard, { conciergeSettings: { uncensoredTextProfileId: 'prim' } });
    const first = () => element.querySelectorAll('select')[0]!;
    await until(() => expect(first().value).toBe('prim'));
    const lines = [...first().options].map((one) => one.textContent ?? '');
    expect(lines.some((line) => line.includes('Prim') && line.includes('not marked uncensored-compatible'))).toBe(true);
    expect(lines.some((line) => line.includes('Spare') && !line.includes('not marked'))).toBe(true);
    choose(first(), '');
    await until(() => expect(saves()).toMatchObject([{ conciergeSettings: { uncensoredTextProfileId: null } }]));
  });
});
