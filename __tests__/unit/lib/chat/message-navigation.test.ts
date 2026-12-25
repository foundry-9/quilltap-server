/**
 * Unit tests for Message Navigation Utilities
 * Tests the reveal requests behind `?msg=` links.
 *
 * @jest-environment jsdom
 */

import { describe, it, expect, beforeEach, jest, afterEach } from '@jest/globals'


describe('Message Navigation Utilities', () => {
  // Import functions after mocks are set up
  let requestMessageReveal: typeof import('@/lib/chat/message-navigation').requestMessageReveal
  let takePendingMessageReveal: typeof import('@/lib/chat/message-navigation').takePendingMessageReveal
  let revealRequestFromSalonHref: typeof import('@/lib/chat/message-navigation').revealRequestFromSalonHref
  let MESSAGE_REVEAL_EVENT: string

  beforeEach(() => {
    jest.clearAllMocks()
    jest.useFakeTimers()

    // Clear sessionStorage
    sessionStorage.clear()

    // Fresh import for each test
    jest.isolateModules(() => {
      const navModule = require('@/lib/chat/message-navigation')
      requestMessageReveal = navModule.requestMessageReveal
      takePendingMessageReveal = navModule.takePendingMessageReveal
      revealRequestFromSalonHref = navModule.revealRequestFromSalonHref
      MESSAGE_REVEAL_EVENT = navModule.MESSAGE_REVEAL_EVENT
    })
  })

  afterEach(() => {
    jest.useRealTimers()
    jest.restoreAllMocks()
  })

  // ============================================================================
  // Reveal requests (`?msg=` links)
  // ============================================================================
  describe('requestMessageReveal / takePendingMessageReveal', () => {
    it('is taken once, by the chat it names', () => {
      requestMessageReveal('chat-a', 'msg-1')

      expect(takePendingMessageReveal('chat-b')).toBeNull()
      expect(takePendingMessageReveal('chat-a')).toBe('msg-1')
      expect(takePendingMessageReveal('chat-a')).toBeNull()
    })

    it('announces the request to an open Salon', () => {
      const listener = jest.fn()
      window.addEventListener(MESSAGE_REVEAL_EVENT, listener)
      requestMessageReveal('chat-a', 'msg-1')
      window.removeEventListener(MESSAGE_REVEAL_EVENT, listener)

      expect(listener).toHaveBeenCalledTimes(1)
      expect((listener.mock.calls[0][0] as CustomEvent).detail).toEqual({ chatId: 'chat-a', messageId: 'msg-1' })
    })

    it('replaces an earlier request', () => {
      requestMessageReveal('chat-a', 'msg-1')
      requestMessageReveal('chat-a', 'msg-2')

      expect(takePendingMessageReveal('chat-a')).toBe('msg-2')
    })

    it('discards a malformed stored request', () => {
      sessionStorage.setItem('pendingMessageReveal', '{not json')

      expect(takePendingMessageReveal('chat-a')).toBeNull()
      expect(sessionStorage.getItem('pendingMessageReveal')).toBeNull()
    })
  })

  describe('revealRequestFromSalonHref', () => {
    it('reads the chat and message from a Message search result link', () => {
      expect(revealRequestFromSalonHref('/salon/chat-a?msg=msg-1')).toEqual({ chatId: 'chat-a', messageId: 'msg-1' })
      expect(revealRequestFromSalonHref('/salon/chat-a/?x=1&msg=msg-1')).toEqual({ chatId: 'chat-a', messageId: 'msg-1' })
    })

    it('returns null for links without a message', () => {
      expect(revealRequestFromSalonHref('/salon/chat-a')).toBeNull()
      expect(revealRequestFromSalonHref('/salon/chat-a?tab=x')).toBeNull()
      expect(revealRequestFromSalonHref('/salon/new?msg=m')).toBeNull()
      expect(revealRequestFromSalonHref('/aurora/x?msg=m')).toBeNull()
    })
  })
})
