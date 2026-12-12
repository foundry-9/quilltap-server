/**
 * The narrow layout's one breakpoint.
 *
 * At or below {@link NARROW_MAX_WIDTH} CSS pixels of viewport the shell is
 * narrow: the rail is a drawer, a split workspace shows one pane at a time and
 * the rail's flyouts are bottom sheets. Code asks through `useNarrowLayout()`
 * (`hooks/useNarrowLayout.ts`); CSS writes the same number in
 * `app/styles/qt-components/_narrow.css`, and
 * `__tests__/unit/styles/narrow-breakpoint.test.ts` fails if the two differ.
 *
 * @module lib/layout/breakpoints
 */

/** The widest viewport (CSS pixels) that is still narrow; 640 and up is wide. */
export const NARROW_MAX_WIDTH = 639

/** The media query for a narrow viewport. */
export const NARROW_MEDIA_QUERY = `(max-width: ${NARROW_MAX_WIDTH}px)`
