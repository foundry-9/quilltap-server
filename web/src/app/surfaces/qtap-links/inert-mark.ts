import { isQtapUri, parseQtapUri } from '@/lib/doc-edit/qtap-uri';

/**
 * Puts the inert mark in the place of a `qtap://` link in HTML already in the
 * page (as it stands before its target is found): nothing the browser does with
 * a link can happen to it, and `dressQtapLinks` brings it to life. An address
 * that cannot be read leaves only its words. Answers whether the link was one.
 */
export function markQtapLink(link: HTMLAnchorElement): boolean {
  const href = link.getAttribute('href') ?? '';
  if (!isQtapUri(href)) return false;
  try {
    parseQtapUri(href);
  } catch {
    link.replaceWith(...link.childNodes);
    return true;
  }
  const mark = link.ownerDocument.createElement('span');
  mark.className = 'qt-qtap-doc qt-qtap-doc--inert';
  mark.dataset['href'] = href;
  // One that was alive has its icon already.
  if (!link.classList.contains('qt-qtap-doc')) {
    const icon = link.ownerDocument.createElement('span');
    icon.className = 'qt-icon qt-qtap-doc-icon';
    icon.dataset['icon'] = 'file';
    icon.setAttribute('aria-hidden', 'true');
    mark.append(icon);
  }
  mark.append(...link.childNodes);
  link.replaceWith(mark);
  return true;
}
