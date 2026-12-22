import { TestBed } from '@angular/core/testing';

import { clearBody } from '../testing/dom';
import { ToastService } from '../ui/toast.service';
import { NotPortedNotice, notPortedSentence } from './doors';

describe('notPortedSentence', () => {
  it('reads with what was asked for as its subject', () => {
    expect(notPortedSentence('The New Chat dialog')).toBe('The New Chat dialog has not been ported to the Angular app yet.');
    expect(notPortedSentence('The help chat')).toBe('The help chat has not been ported to the Angular app yet.');
  });
});

describe('NotPortedNotice', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    clearBody();
    vi.useRealTimers();
  });

  it('says the sentence as an information toast', () => {
    const toasts = TestBed.inject(ToastService);
    TestBed.inject(NotPortedNotice).say('The document picker');
    expect(toasts.toasts()).toHaveLength(1);
    expect(toasts.toasts()[0]).toMatchObject({
      message: 'The document picker has not been ported to the Angular app yet.',
      type: 'info',
    });
  });

  it('says each thing asked for', () => {
    const toasts = TestBed.inject(ToastService);
    const notice = TestBed.inject(NotPortedNotice);
    notice.say('The help chat');
    notice.say('The themes panel');
    expect(toasts.toasts().map((toast) => toast.message)).toEqual([
      notPortedSentence('The help chat'),
      notPortedSentence('The themes panel'),
    ]);
  });
});
