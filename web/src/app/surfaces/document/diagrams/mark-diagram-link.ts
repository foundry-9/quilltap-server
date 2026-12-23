import { isDiagramLinkTarget, isRelativeDiagramLinkTarget } from '@/lib/markdown/diagrams';

/**
 * Puts a label in the place of an image, in HTML already in the page, whose
 * target is a diagram file (#768, #769): `drawDiagramLinks` draws it there once
 * its source is read. `relative` says the host knows its document, so a path
 * beside it counts too. Answers whether the image was one.
 */
export function markDiagramLink(image: HTMLImageElement, { relative = false } = {}): boolean {
  const src = image.getAttribute('src') ?? '';
  const beside = isRelativeDiagramLinkTarget(src);
  if (beside ? !relative : !isDiagramLinkTarget(src)) return false;
  const page = image.ownerDocument;
  let mark: HTMLElement;
  if (beside || /^qtap:/i.test(src)) {
    mark = page.createElement('span');
    mark.className = 'qt-diagram-link qt-diagram-link--unread';
    mark.title = src;
  } else {
    mark = page.createElement('a');
    mark.className = 'qt-link qt-diagram-link--unread';
    mark.setAttribute('href', src);
    mark.setAttribute('target', '_blank');
    mark.setAttribute('rel', 'noopener noreferrer');
  }
  mark.dataset['href'] = src;
  mark.textContent = image.alt || src;
  const paragraph = image.parentElement?.localName === 'p' ? image.parentElement : null;
  image.replaceWith(mark);
  // A drawing is block content, which a paragraph may not hold.
  if (paragraph) {
    const block = page.createElement('div');
    block.className = 'qt-diagram-link-block';
    block.append(...paragraph.childNodes);
    paragraph.replaceWith(block);
  }
  return true;
}
