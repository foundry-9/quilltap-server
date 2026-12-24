/**
 * The narrow layout's one breakpoint.
 *
 * At or below {@link NARROW_MAX_WIDTH} CSS pixels of viewport the shell is
 * narrow: the rail is a drawer, a split workspace shows one pane at a time and
 * the rail's flyouts are bottom sheets. Code asks through `useNarrowLayout()`
 * (`hooks/useNarrowLayout.ts`); CSS writes the same number in
 * `web/src/styles/qt-components/_narrow.css`, and
 * `__tests__/unit/styles/narrow-breakpoint.test.ts` fails if the two differ.
 *
 * @module lib/layout/breakpoints
 */

/** The widest viewport (CSS pixels) that is still narrow; 640 and up is wide. */
export const NARROW_MAX_WIDTH = 639

/** The media query for a narrow viewport. */
export const NARROW_MEDIA_QUERY = `(max-width: ${NARROW_MAX_WIDTH}px)`

/**
 * The narrowest messages viewport (CSS pixels) that has room for the Call
 * Board, the column of Staff announcements beside the chat. Asked of the
 * Salon's `.qt-chat-messages-viewport`, never the window, by
 * `useCallBoardRoom` (`app/salon/[id]/hooks/useCallBoardRoom.ts`). It assumes
 * the default `--qt-call-board-width` (18rem), which leaves the message track
 * about 630 pixels. A narrow chat (639 or less) can never reach it, so the
 * Call Board and the narrow layout never meet.
 */
export const CALL_BOARD_MIN_WIDTH = 960
