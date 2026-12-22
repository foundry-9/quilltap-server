import { ChangeDetectionStrategy, Component } from '@angular/core';

import { clearBody, mount, settle } from '../testing/dom';
import { copyToClipboard } from './copy-to-clipboard';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" (click)="clipboard.copy('chat-1234')">{{ clipboard.copied() ? 'Copied' : 'Copy' }}</button>
  `,
})
class CopyButton {
  protected readonly clipboard = copyToClipboard();
}

describe('copyToClipboard', () => {
  let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;

  beforeEach(() => {
    vi.useFakeTimers();
    writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { userAgent: 'spec', clipboard: { writeText } });
  });

  afterEach(() => {
    delete (document as { execCommand?: unknown }).execCommand;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    clearBody();
  });

  it('starts not copied', () => {
    expect(copyToClipboard().copied()).toBe(false);
  });

  it('writes the text to the clipboard and answers true', async () => {
    const clipboard = copyToClipboard();
    expect(await clipboard.copy('Ottoline Vance')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('Ottoline Vance');
    expect(clipboard.copied()).toBe(true);
  });

  it('reverts after two seconds by default', async () => {
    const clipboard = copyToClipboard();
    await clipboard.copy('text');
    vi.advanceTimersByTime(1999);
    expect(clipboard.copied()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(clipboard.copied()).toBe(false);
  });

  it('reverts after the time the caller names', async () => {
    const clipboard = copyToClipboard(500);
    await clipboard.copy('text');
    vi.advanceTimersByTime(499);
    expect(clipboard.copied()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(clipboard.copied()).toBe(false);
  });

  it('falls back to a hidden textarea where the Clipboard API refuses', async () => {
    writeText.mockRejectedValue(new Error('not allowed'));
    const execCommand = vi.fn(() => true);
    (document as { execCommand?: unknown }).execCommand = execCommand;
    const clipboard = copyToClipboard();
    expect(await clipboard.copy('text')).toBe(true);
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(clipboard.copied()).toBe(true);
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('answers false, and stays not copied, when nothing could copy', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    writeText.mockRejectedValue(new Error('not allowed'));
    (document as { execCommand?: unknown }).execCommand = vi.fn(() => false);
    const clipboard = copyToClipboard();
    expect(await clipboard.copy('text')).toBe(false);
    expect(clipboard.copied()).toBe(false);
  });

  it('swaps a button\'s label for a moment', async () => {
    const { fixture, element } = mount(CopyButton);
    const button = element.querySelector('button')!;
    expect(button.textContent?.trim()).toBe('Copy');

    button.click();
    await vi.advanceTimersByTimeAsync(0);
    fixture.detectChanges();
    expect(writeText).toHaveBeenCalledWith('chat-1234');
    expect(button.textContent?.trim()).toBe('Copied');

    await vi.advanceTimersByTimeAsync(2000);
    fixture.detectChanges();
    expect(button.textContent?.trim()).toBe('Copy');
    await settle(fixture);
  });
});
