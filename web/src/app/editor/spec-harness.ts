/**
 * For a spec that mounts `qt-rich-editor` under jsdom: import this file for
 * its effect.
 *
 * jsdom has no layout for a Range, and Lexical asks for one when an update
 * moves the selection into view. A real browser always answers.
 */

if (typeof Range !== 'undefined' && !Range.prototype.getClientRects) {
  Range.prototype.getClientRects = function (): DOMRectList {
    return { length: 0, item: () => null, [Symbol.iterator]: () => [][Symbol.iterator]() } as unknown as DOMRectList
  }
  Range.prototype.getBoundingClientRect = function (): DOMRect {
    return { x: 0, y: 0, width: 0, height: 0, top: 0, right: 0, bottom: 0, left: 0, toJSON: () => '' } as DOMRect
  }
}

export {}
