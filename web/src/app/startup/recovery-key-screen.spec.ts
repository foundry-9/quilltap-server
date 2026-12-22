import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { byText, clearBody, mount } from '../testing/dom';
import { RecoveryKeyScreen } from './recovery-key-screen';

const KEY = 'c29tZS1pbnZlbnRlZC1yZWNvdmVyeS1rZXktZm9yLWEtc3BlYw==';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [RecoveryKeyScreen],
  template: `
    <qt-recovery-key-screen [recoveryKey]="key" [requiresRestart]="restart()" (continued)="continued.set(continued() + 1)" />
  `,
})
class Host {
  readonly key = KEY;
  readonly restart = signal(false);
  readonly continued = signal(0);
}

describe('qt-recovery-key-screen', () => {
  const originalCreate = URL.createObjectURL;
  const originalRevoke = URL.revokeObjectURL;

  function setClipboard(value: unknown) {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value });
  }

  beforeEach(() => {
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    clearBody();
    setClipboard(undefined);
    URL.createObjectURL = originalCreate;
    URL.revokeObjectURL = originalRevoke;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('is step 1 of 3 and shows the key once, selectable, with the warning', () => {
    const { element } = mount(Host);

    expect(element.querySelector('qt-first-run-step')?.textContent).toBe('Step 1 of 3');
    expect(element.querySelector('h1')?.textContent).toBe('Save your recovery key');
    expect(element.textContent).toContain('Save this recovery key now. It will not be shown again.');
    expect(element.textContent).toContain('It is the key you will need to recover your data.');
    const block = element.querySelector('pre');
    expect(block?.textContent).toBe(KEY);
    expect(block?.className).toContain('qt-code-block');
    expect(block?.className).toContain('select-all');
  });

  it('never puts the key in an attribute', () => {
    const { element } = mount(Host);
    expect(element.innerHTML.split(KEY)).toHaveLength(2);
  });

  it('copies the key and says “Copied!” for a moment', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    setClipboard({ writeText });
    const { fixture, element } = mount(Host);

    byText('Copy', element).click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();

    expect(writeText).toHaveBeenCalledWith(KEY);
    expect(byText('Copied!', element).tagName).toBe('BUTTON');
    expect(element.querySelector('[role="status"]')).toBeNull();

    await vi.advanceTimersByTimeAsync(2000);
    fixture.detectChanges();
    expect(byText('Copy', element).tagName).toBe('BUTTON');
  });

  it('says so when the clipboard will not take it, and takes the line back when a later copy works', async () => {
    setClipboard({ writeText: vi.fn().mockRejectedValue(new Error('denied')) });
    const { fixture, element } = mount(Host);

    byText('Copy', element).click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="status"]')?.textContent?.trim()).toBe(
        'The clipboard declined the honor. Select the key above by hand, or download it as a file.',
      );
    });

    setClipboard({ writeText: vi.fn().mockResolvedValue(undefined) });
    byText('Copy', element).click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="status"]')).toBeNull();
    });
  });

  it('downloads the key as a text file built in the browser', async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:quilltap-spec';
    });
    URL.revokeObjectURL = vi.fn();
    const clicked: { href: string; download: string }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push({ href: this.href, download: this.download });
    });
    const { fixture, element } = mount(Host);

    byText('Download as file', element).click();
    await vi.waitFor(() => expect(clicked).toHaveLength(1));
    fixture.detectChanges();

    expect(clicked[0]).toEqual({ href: 'blob:quilltap-spec', download: 'quilltap-recovery-key.txt' });
    expect(blobs[0]?.type).toBe('text/plain;charset=utf-8');
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:quilltap-spec');
    expect(element.querySelector('[role="status"]')).toBeNull();
  });

  it('says so when the file cannot be written', async () => {
    URL.createObjectURL = vi.fn(() => {
      throw new Error('no disk');
    });
    const { fixture, element } = mount(Host);

    byText('Download as file', element).click();
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(element.querySelector('[role="status"]')?.textContent?.trim()).toBe(
        'The file would not be written. Copy the key, or select it above by hand.',
      );
    });
  });

  it('keeps the details behind a disclosure', () => {
    const { fixture, element } = mount(Host);
    const toggle = element.querySelector('button[aria-controls]') as HTMLButtonElement;
    const region = element.querySelector('#setup-recovery-key-details') as HTMLElement;

    expect(toggle.textContent?.trim()).toBe('Details');
    expect(toggle.getAttribute('aria-controls')).toBe('setup-recovery-key-details');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(region.hidden).toBe(true);
    expect(toggle.querySelector('qt-icon')?.getAttribute('data-icon')).toBe('chevron-right');

    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(region.hidden).toBe(false);
    expect(toggle.querySelector('qt-icon')?.getAttribute('data-icon')).toBe('chevron-down');
    expect(region.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'If you ever need to recover your data without a passphrase, you will need this value set as the ENCRYPTION_MASTER_PEPPER environment variable.',
    );

    toggle.click();
    fixture.detectChanges();
    expect(region.hidden).toBe(true);
  });

  it('holds Continue until “I’ve saved it” is ticked', () => {
    const { fixture, element } = mount(Host);
    const proceed = byText('Continue to Quilltap', element) as HTMLButtonElement;
    const saved = element.querySelector('input[type="checkbox"]') as HTMLInputElement;

    expect(saved.closest('label')?.textContent?.trim()).toBe("I've saved it");
    expect(proceed.disabled).toBe(true);
    proceed.click();
    expect(fixture.componentInstance.continued()).toBe(0);

    saved.click();
    fixture.detectChanges();
    expect(proceed.disabled).toBe(false);
    proceed.click();
    expect(fixture.componentInstance.continued()).toBe(1);

    saved.click();
    fixture.detectChanges();
    expect(proceed.disabled).toBe(true);
  });

  it('asks for a restart, and offers Continue Anyway, when the databases did not reopen', () => {
    const { fixture, element } = mount(Host);
    expect(element.textContent).not.toContain('One last formality');

    fixture.componentInstance.restart.set(true);
    fixture.detectChanges();

    const text = element.textContent?.replace(/\s+/g, ' ') ?? '';
    expect(text).toContain('One last formality: please restart Quilltap.');
    expect(text).toContain(
      'Your key is safely stored and your data is entirely intact — the strongroom door simply refused to swing back open on the first ask. Stop Quilltap and start it again, and the establishment will be in perfect working order.',
    );
    expect(byText('Continue Anyway', element).tagName).toBe('BUTTON');
    expect(text).not.toContain('Continue to Quilltap');
  });
});
