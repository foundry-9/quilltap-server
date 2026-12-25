import { Injectable, inject } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { DataFeedback } from '../data/feedback';
import { clearBody } from '../testing/dom';
import { DEFAULT_TOAST_DURATIONS, MAX_VISIBLE_TOASTS, ToastService, toastIdFor } from './toast.service';

/** A shared writer, as the data layer writes one: it knows the door, not the toasts. */
@Injectable()
class Writer {
  private readonly feedback = inject(DataFeedback);

  saved(): void {
    this.feedback.success('Profile saved');
  }

  failed(): void {
    this.feedback.error('The profile would not save');
  }
}

describe('ToastService', () => {
  let toasts: ToastService;

  beforeEach(() => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [Writer, { provide: DataFeedback, useExisting: ToastService }],
    });
    toasts = TestBed.inject(ToastService);
  });

  afterEach(() => {
    clearBody();
    vi.useRealTimers();
  });

  const messages = () => toasts.toasts().map((toast) => toast.message);

  it('starts with nothing showing', () => {
    expect(toasts.toasts()).toEqual([]);
  });

  it('shows an information toast by default and returns its id', () => {
    const id = toasts.show('For your information');
    expect(toasts.toasts()).toHaveLength(1);
    expect(toasts.toasts()[0]).toMatchObject({ id, message: 'For your information', type: 'info', duration: 5000 });
  });

  it('has a helper for each type', () => {
    toasts.success('one');
    toasts.error('two');
    toasts.warning('three');
    expect(toasts.toasts().map((toast) => toast.type)).toEqual(['success', 'error', 'warning']);
    toasts.info('four');
    expect(toasts.toasts().at(-1)?.type).toBe('info');
  });

  it('gives each type its own lifetime', () => {
    expect(DEFAULT_TOAST_DURATIONS).toEqual({ success: 4000, info: 5000, warning: 8000, error: 'sticky' });
    toasts.success('Saved');
    toasts.info('For your information');
    toasts.warning('Mind the gap');

    vi.advanceTimersByTime(3999);
    expect(messages()).toContain('Saved');
    vi.advanceTimersByTime(1);
    expect(messages()).not.toContain('Saved');
    vi.advanceTimersByTime(1000);
    expect(messages()).not.toContain('For your information');
    vi.advanceTimersByTime(3000);
    expect(messages()).toEqual([]);
    toasts.error('It broke');
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(messages()).toEqual(['It broke']);
  });

  it('lets an explicit duration win, as a number or in options', () => {
    toasts.error('Brief error', 2000);
    toasts.success('Lingering success', { duration: 'sticky' });
    toasts.info('Long notice', { duration: 12000 });

    vi.advanceTimersByTime(2000);
    expect(messages()).toEqual(['Lingering success', 'Long notice']);
    toasts.show('Typed in options', { type: 'warning', duration: 1000 });
    vi.advanceTimersByTime(1000);
    expect(messages()).toEqual(['Lingering success', 'Long notice']);
    vi.advanceTimersByTime(10000);
    expect(messages()).toEqual(['Lingering success']);
  });

  it('holds every timer while the region is held, and resumes with the time left', () => {
    toasts.success('Hover me');
    vi.advanceTimersByTime(3000);
    toasts.setHeld({ hovered: true });
    vi.advanceTimersByTime(10000);
    expect(messages()).toContain('Hover me');
    toasts.setHeld({ hovered: false });
    vi.advanceTimersByTime(999);
    expect(messages()).toContain('Hover me');
    vi.advanceTimersByTime(1);
    expect(messages()).toEqual([]);
  });

  it('stays held while either the pointer or focus holds it', () => {
    toasts.info('Held twice');
    toasts.setHeld({ hovered: true });
    toasts.setHeld({ focused: true });
    toasts.setHeld({ hovered: false });
    vi.advanceTimersByTime(20000);
    expect(messages()).toContain('Held twice');
    toasts.setHeld({ focused: false });
    vi.advanceTimersByTime(5000);
    expect(messages()).toEqual([]);
  });

  it('merges a repeat into the toast already showing and restarts its timer', () => {
    const first = toasts.success('Copied');
    vi.advanceTimersByTime(3000);
    const second = toasts.success('Copied');
    expect(second).toBe(first);
    expect(messages()).toEqual(['Copied']);
    vi.advanceTimersByTime(3999);
    expect(messages()).toEqual(['Copied']);
    vi.advanceTimersByTime(1);
    expect(messages()).toEqual([]);
  });

  it('gives the list a new value when a repeat brings a new action', () => {
    toasts.error('The queue would not have them.');
    const before = toasts.toasts();
    const onClick = vi.fn();
    toasts.error('The queue would not have them.', { action: { label: 'Retry', onClick } });
    expect(toasts.toasts()).not.toBe(before);
    expect(toasts.toasts()[0].action?.label).toBe('Retry');
  });

  it('does not merge the same text across types', () => {
    toasts.success('Done');
    toasts.error('Done');
    expect(messages()).toEqual(['Done', 'Done']);
  });

  it('shows at most three, dropping the oldest timed toast first', () => {
    expect(MAX_VISIBLE_TOASTS).toBe(3);
    toasts.error('error one');
    toasts.success('success one');
    toasts.error('error two');
    toasts.success('success two');
    expect(messages()).toEqual(['error one', 'error two', 'success two']);
    toasts.error('error three');
    expect(messages()).toEqual(['error one', 'error two', 'error three']);
  });

  it('drops the oldest when every toast showing is sticky', () => {
    for (const n of [1, 2, 3, 4]) toasts.error(`sticky ${n}`);
    expect(messages()).toEqual(['sticky 2', 'sticky 3', 'sticky 4']);
  });

  it('gives an action\'s toast a stable id: a repeat replaces it, a success dismisses it (#651)', () => {
    const id = toastIdFor('wardrobe-preview-avatar', 'c1', null);
    expect(id).toBe('action:wardrobe-preview-avatar:c1:-');

    toasts.error('No appearance data', { id });
    toasts.error('Another action failed');
    expect(toasts.error('The provider refused', { id })).toBe(id);
    expect(messages()).toEqual(['Another action failed', 'The provider refused']);

    toasts.dismiss(id);
    expect(messages()).toEqual(['Another action failed']);
    // Dismissing an id with nothing showing is a no-op.
    toasts.dismiss(id);
    expect(messages()).toEqual(['Another action failed']);
  });

  it('replaces across types under one id, and folds a plain twin of its text into it', () => {
    const id = toastIdFor('upload', 'f1');
    toasts.warning('Upload is slow', { id });
    toasts.error('Upload failed');
    toasts.error('Upload failed', { id });
    expect(toasts.toasts()).toHaveLength(1);
    expect(toasts.toasts()[0]).toMatchObject({ id, type: 'error', message: 'Upload failed' });
  });

  describe('as the data layer\'s DataFeedback', () => {
    it('is the service itself when the app provides the door with it', () => {
      expect(TestBed.inject(DataFeedback)).toBe(toasts);
    });

    it('shows a success toast for a write that landed', () => {
      TestBed.inject(Writer).saved();
      expect(toasts.toasts()).toHaveLength(1);
      expect(toasts.toasts()[0]).toMatchObject({ type: 'success', message: 'Profile saved', duration: 4000 });
    });

    it('shows an error toast, which stays, for a write that failed', () => {
      TestBed.inject(Writer).failed();
      expect(toasts.toasts()[0]).toMatchObject({
        type: 'error',
        message: 'The profile would not save',
        duration: 'sticky',
      });
      vi.advanceTimersByTime(10 * 60 * 1000);
      expect(messages()).toEqual(['The profile would not save']);
    });
  });
});
