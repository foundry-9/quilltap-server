/**
 * Where a menu fixed to the viewport sits beside its button. The arithmetic
 * behind React's `useFixedMenu` and the Angular app's `fixedMenu`
 * (`web/src/app/ui/fixed-menu.ts`, 5.0 port, phase A4): one copy.
 *
 * A menu positioned `absolute` inside a scrolling list is clipped by that list
 * and painted under whatever sits below it. Fixing it to the viewport lets it
 * escape both; it opens upward when the room below is short and the room above
 * is longer. An ancestor with a `transform`, `filter`, `backdrop-filter`,
 * `perspective`, paint/layout containment or a matching `will-change` captures
 * `position: fixed`: the menu is then placed against that ancestor's box, not
 * the viewport, and the placement subtracts its offset.
 *
 * @module lib/ui/fixed-menu
 */

/** The inline style of a placed menu. */
export interface FixedMenuStyle {
  position: 'fixed'
  left?: number
  right?: number
  top?: number
  bottom?: number
  maxHeight: number
  overflowY: 'auto'
}

/** Room the menu wants below its button before it opens upward instead. */
const DEFAULT_ROOM = 340
const GAP = 4

/** Which edge of its button the menu lines up with. */
export type FixedMenuAlign = 'end' | 'start'

function capturesFixed(style: CSSStyleDeclaration): boolean {
  const set = (value: string | undefined) => Boolean(value) && value !== 'none'
  const willChange = style.willChange || ''
  const contain = style.contain || ''
  return (
    set(style.transform) ||
    set(style.perspective) ||
    set(style.filter) ||
    set(style.backdropFilter) ||
    set((style as CSSStyleDeclaration & { webkitBackdropFilter?: string }).webkitBackdropFilter) ||
    /\b(transform|perspective|filter|backdrop-filter)\b/.test(willChange) ||
    /\b(paint|layout|strict|content)\b/.test(contain)
  )
}

/**
 * The nearest ancestor of `el` that captures `position: fixed`, or null when
 * the viewport is the containing block.
 */
function fixedContainingBlock(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node && node !== document.documentElement; node = node.parentElement) {
    if (capturesFixed(window.getComputedStyle(node))) return node
  }
  return null
}

/**
 * Where a fixed menu sits beside `anchor`: right-aligned to it, or (with
 * `align: 'start'`) left-aligned to it.
 */
export function fixedMenuPlacement(
  anchor: HTMLElement,
  room: number = DEFAULT_ROOM,
  align: FixedMenuAlign = 'end',
): FixedMenuStyle {
  const rect = anchor.getBoundingClientRect()
  const below = window.innerHeight - rect.bottom - GAP
  const above = rect.top - GAP
  const up = below < room && above > below
  // Offsets are measured against the containing block: the viewport, unless an
  // ancestor captures `position: fixed`, in which case its box stands in.
  const block = fixedContainingBlock(anchor)
  const box = block?.getBoundingClientRect()
  const blockTop = box?.top ?? 0
  const blockLeft = box ? box.left + block!.clientLeft : 0
  const blockRight = box ? box.left + block!.clientLeft + block!.clientWidth : window.innerWidth
  const blockBottom = box ? box.top + block!.clientTop + block!.clientHeight : window.innerHeight
  const horizontal: Pick<FixedMenuStyle, 'left' | 'right'> = align === 'start'
    ? { left: Math.max(GAP, rect.left) - blockLeft }
    : { right: Math.max(GAP, window.innerWidth - rect.right) - (window.innerWidth - blockRight) }
  return {
    position: 'fixed',
    ...horizontal,
    ...(up
      ? { bottom: blockBottom - rect.top + GAP }
      : { top: rect.bottom + GAP - blockTop - (block?.clientTop ?? 0) }),
    maxHeight: Math.max(120, up ? above : below),
    overflowY: 'auto',
  }
}
