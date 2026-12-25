import { ErrorHandler, type EnvironmentProviders, type Provider, provideBrowserGlobalErrorListeners } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { __resetRealtimeClientForTests } from '@/lib/realtime/client';

import { appConfig } from './app.config';
import { isResizeObserverLoopNotice, provideResizeObserverNoticeFilter } from './resize-observer-notice';
import { FakeWebSocket } from './testing/fake-web-socket';
import { routedFetch } from './testing/query-harness';

const NOTICE = 'ResizeObserver loop completed with undelivered notifications.';
const OLDER_NOTICE = 'ResizeObserver loop limit exceeded';

describe('isResizeObserverLoopNotice', () => {
  it.each([NOTICE, NOTICE.slice(0, -1), OLDER_NOTICE])('knows "%s"', (message) => {
    expect(isResizeObserverLoopNotice({ message, error: null })).toBe(true);
    expect(isResizeObserverLoopNotice({ message, error: undefined })).toBe(true);
  });

  it.each(['', 'Script error.', 'ResizeObserver is not defined', `Uncaught Error: ${NOTICE}`, `${NOTICE} And more.`])(
    'does not take "%s" for it',
    (message) => {
      expect(isResizeObserverLoopNotice({ message, error: null })).toBe(false);
    },
  );

  it('does not take a thrown error for it, whatever its message', () => {
    expect(isResizeObserverLoopNotice({ message: NOTICE, error: new Error(NOTICE) })).toBe(false);
  });
});

describe('provideResizeObserverNoticeFilter', () => {
  const handleError = vi.fn();

  function start(providers: (Provider | EnvironmentProviders)[]) {
    TestBed.configureTestingModule({
      providers: [...providers, { provide: ErrorHandler, useValue: { handleError } }],
      rethrowApplicationErrors: false,
    });
    TestBed.inject(ErrorHandler);
  }

  function raise(init: ErrorEventInit): ErrorEvent {
    const event = new ErrorEvent('error', { cancelable: true, ...init });
    window.dispatchEvent(event);
    return event;
  }

  beforeEach(() => handleError.mockReset());

  afterEach(() => {
    TestBed.resetTestingModule();
    __resetRealtimeClientForTests();
    vi.unstubAllGlobals();
  });

  it('keeps the notice from the error handler and from the browser', () => {
    start([provideResizeObserverNoticeFilter(), provideBrowserGlobalErrorListeners()]);

    expect(raise({ message: NOTICE }).defaultPrevented).toBe(true);
    expect(raise({ message: OLDER_NOTICE }).defaultPrevented).toBe(true);
    expect(handleError).not.toHaveBeenCalled();
  });

  it('leaves every other uncaught error and rejection to be reported', () => {
    start([provideResizeObserverNoticeFilter(), provideBrowserGlobalErrorListeners()]);

    const thrown = new Error('The lamp went out');
    raise({ message: 'Uncaught Error: The lamp went out', error: thrown });
    expect(handleError).toHaveBeenLastCalledWith(thrown);

    raise({ message: 'Script error.' });
    expect(handleError).toHaveBeenCalledTimes(2);

    const reason = new Error('The post was late');
    window.dispatchEvent(Object.assign(new Event('unhandledrejection', { cancelable: true }), { reason }));
    expect(handleError).toHaveBeenCalledTimes(3);
    expect(handleError).toHaveBeenLastCalledWith(reason);
  });

  it('stops listening when the app is destroyed', () => {
    start([provideResizeObserverNoticeFilter()]);
    expect(raise({ message: NOTICE }).defaultPrevented).toBe(true);

    TestBed.resetTestingModule();
    expect(raise({ message: NOTICE }).defaultPrevented).toBe(false);
  });

  it('is part of the app, which still reports other errors', () => {
    vi.stubGlobal('WebSocket', FakeWebSocket);
    vi.stubGlobal('fetch', routedFetch({}));
    start(appConfig.providers);

    raise({ message: NOTICE });
    expect(handleError).not.toHaveBeenCalled();

    const thrown = new Error('The lamp went out');
    raise({ message: 'Uncaught Error: The lamp went out', error: thrown });
    expect(handleError).toHaveBeenCalledExactlyOnceWith(thrown);
  });
});
