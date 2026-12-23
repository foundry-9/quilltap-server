/**
 * react-markdown's rule for raw HTML it is not told to skip, as a rehype
 * plugin: it is text. Shared by the renderers that draw Markdown as
 * react-markdown does.
 *
 * @module lib/markdown/raw-as-text
 */

interface HastNode {
  type: string
  children?: HastNode[]
}

/** Turns every raw HTML node into the text it is. */
export function rehypeRawAsText() {
  const walk = (node: HastNode): void => {
    for (const child of node.children ?? []) {
      if (child.type === 'raw') child.type = 'text'
      else walk(child)
    }
  }
  return walk
}
