import { clearBody, pressKey } from '../../../testing/dom';
import { button, hasButton, type } from '../../settings/spec-harness';
import { blur, control, mountChatCard } from '../card-spec-harness';
import { ContextCompressionCard } from './context-compression-card';
import { DynamicBackgroundsCard } from './dynamic-backgrounds-card';
import { LlmLoggingCard } from './llm-logging-card';
import { SmartTypographyCard } from './smart-typography-card';
import { TimeZoneCard } from './time-zone-card';

const COMPRESSION = {
  enabled: true, windowSize: 5, compressionTargetTokens: 800, systemPromptTargetTokens: 1500, projectContextReinjectInterval: 5,
};
/** Move a slider one step by key, as a browser would, and let the key go. */
function slide(range: HTMLInputElement, value: string): void {
  type(range, value);
  range.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowRight', bubbles: true }));
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
});

describe('Context Compression', () => {
  it('commits the window from the keyboard, and raises the re-injection interval with it', async () => {
    const { saves, until } = await mountChatCard(ContextCompressionCard, { contextCompressionSettings: COMPRESSION });
    await until(() => expect(control('Sliding Window Size').value).toBe('5'));
    slide(control('Sliding Window Size'), '8');
    blur(control('Sliding Window Size'));
    await until(() =>
      expect(saves()).toEqual([{ contextCompressionSettings: { ...COMPRESSION, windowSize: 8, projectContextReinjectInterval: 8 } }]),
    );
  });

  it('commits the compression target, and saves nothing for a slider let go where it was', async () => {
    const { saves, until } = await mountChatCard(ContextCompressionCard, { contextCompressionSettings: COMPRESSION });
    await until(() => expect(control('History Compression Target').value).toBe('800'));
    blur(control('History Compression Target'));
    expect(saves()).toEqual([]);
    slide(control('History Compression Target'), '900');
    blur(control('History Compression Target'));
    await until(() => expect(saves()).toEqual([{ contextCompressionSettings: { ...COMPRESSION, compressionTargetTokens: 900 } }]));
  });

  it('goes back to the stored value when the save is refused', async () => {
    const { until, saves } = await mountChatCard(ContextCompressionCard, { contextCompressionSettings: COMPRESSION }, { refuse: 'No.' });
    await until(() => expect(control('Sliding Window Size').value).toBe('5'));
    slide(control('Sliding Window Size'), '9');
    blur(control('Sliding Window Size'));
    await until(() => expect(saves()).toHaveLength(1));
    await until(() => expect(control('Sliding Window Size').value).toBe('5'));
  });
});

describe('Dynamic Backgrounds', () => {
  const row = { dynamicBackgrounds: { enabled: true, allowUncensored: false, refreshMinutes: 3 } };
  const minutes = () => control('Minutes between changes');

  it('hides the rest while off, and reports the switches', async () => {
    const { saves, until } = await mountChatCard(DynamicBackgroundsCard, {});
    await until(() => expect(control('Dynamic backgrounds').checked).toBe(false));
    expect(() => minutes()).toThrow();
    control('Dynamic backgrounds').click();
    await until(() => expect(control('Allow uncensored images').checked).toBe(false));
    await until(() => expect(control('Allow uncensored images').disabled).toBe(false));
    control('Allow uncensored images').click();
    await until(() => expect(saves()).toHaveLength(2));
    expect(saves()[1]).toMatchObject({ dynamicBackgrounds: { enabled: true, allowUncensored: true } });
  });

  it.each([
    ['500', '120', 120],
    ['0', '1', 1],
    ['7', '7', 7],
  ])('keeps minutes typed as %s at %s', async (typed, shown, saved) => {
    const { saves, until } = await mountChatCard(DynamicBackgroundsCard, row);
    await until(() => expect(minutes().value).toBe('3'));
    type(minutes(), typed);
    expect(saves()).toEqual([]);
    blur(minutes());
    await until(() => expect(saves()).toMatchObject([{ dynamicBackgrounds: { refreshMinutes: saved } }]));
    expect(minutes().value).toBe(shown);
  });

  it('puts a blank back, and saves nothing that did not change', async () => {
    const { saves, until } = await mountChatCard(DynamicBackgroundsCard, row);
    await until(() => expect(minutes().value).toBe('3'));
    type(minutes(), '');
    blur(minutes());
    await until(() => expect(minutes().value).toBe('3'));
    type(minutes(), '3');
    blur(minutes());
    expect(saves()).toEqual([]);
  });
});

describe('LLM Logging', () => {
  const days = () => control('Keep LLM logs for, in days');
  const row = { llmLoggingSettings: { enabled: true, verboseMode: false, retentionDays: 30 } };

  it('saves the whole number on leaving, 0 included, and never a blank', async () => {
    const { saves, until } = await mountChatCard(LlmLoggingCard, row);
    await until(() => expect(days().value).toBe('30'));
    type(days(), '');
    blur(days());
    await until(() => expect(days().value).toBe('30'));
    expect(saves()).toEqual([]);
    type(days(), '0');
    blur(days());
    await until(() => expect(saves()).toEqual([{ llmLoggingSettings: { ...row.llmLoggingSettings, retentionDays: 0 } }]));
  });
});

describe('Time Zone', () => {
  const zone = () => control('Default time zone');

  it('saves a zone on leaving the field, refuses one nobody keeps, and clears with null', async () => {
    const { saves, until } = await mountChatCard(TimeZoneCard, { timezone: 'Europe/Paris' });
    await until(() => expect(zone().value).toBe('Europe/Paris'));
    blur(zone());
    type(zone(), 'Atlantis/Deep');
    blur(zone());
    await until(() => expect(zone().getAttribute('aria-invalid')).toBe('true'));
    expect(saves()).toEqual([]);
    type(zone(), 'Asia/Tokyo');
    blur(zone());
    await until(() => expect(saves()).toEqual([{ timezone: 'Asia/Tokyo' }]));
    await until(() => expect(button('Clear').disabled).toBe(false));
    button('Clear').click();
    await until(() => expect(saves()[1]).toEqual({ timezone: null }));
    await until(() => expect(hasButton('Clear')).toBe(false));
  });

  it('takes the zone the browser reports', async () => {
    const { saves, until } = await mountChatCard(TimeZoneCard, { timezone: 'Pacific/Kiritimati' });
    await until(() => expect(hasButton('Detect')).toBe(true));
    button('Detect').click();
    await until(() => expect(saves()).toEqual([{ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }]));
  });
});

describe('Smart Typography', () => {
  it('works in its trial box, and rests there when both are off', async () => {
    const { until } = await mountChatCard(SmartTypographyCard, { smartTypographySettings: { dashes: true, ellipsis: false } });
    const box = () => control<HTMLTextAreaElement>('Try smart typography');
    await until(() => expect(box()).toBeTruthy());
    type(box(), 'rain-');
    await until(() => expect(box().value).toBe('rain-'));
    box().setSelectionRange(5, 5);
    expect(pressKey('-', box()).defaultPrevented).toBe(true);
    await until(() => expect(box().value).toBe('rain–'));
    expect(box().selectionStart).toBe(5);
    type(box(), '..');
    await until(() => expect(box().value).toBe('..'));
    box().setSelectionRange(2, 2);
    expect(pressKey('.', box()).defaultPrevented).toBe(false);
  });
});
