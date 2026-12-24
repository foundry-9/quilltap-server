/**
 * @jest-environment jsdom
 */

/** A rendered .docx reaches the page without scripts, handlers, forms, styles or unsafe link targets. */

import { sanitizeDocxHtml, sanitizeDocxNodes } from '@/lib/library/sanitize-docx'

const hostile = [
  '<h1>Title</h1>',
  '<script>alert(1)</script>',
  '<img src="data:image/png;base64,AAAA" onerror="alert(2)">',
  '<style>body{display:none}</style>',
  '<form action="/x"><input name="a"><button>Go</button></form>',
  '<iframe src="https://e.example"></iframe><object></object><embed>',
  '<a href="javascript:alert(3)">bad</a>',
  '<a href="file:///etc/passwd">file</a>',
  '<a href="ftp://e.example/a">ftp</a>',
  '<a href="https://e.example/">web</a><a href="mailto:a@e.example">mail</a><a href="#note">note</a>',
  '<a href="data:image/png;base64,AAAA">picture</a><a href="data:text/html,x">page</a>',
].join('')

function check(root: ParentNode) {
  expect(root.querySelector('h1')!.textContent).toBe('Title')
  expect(root.querySelector('script, style, form, input, button, iframe, object, embed')).toBeNull()
  expect(root.querySelector('img')!.getAttribute('src')).toBe('data:image/png;base64,AAAA')
  expect(root.querySelector('img')!.hasAttribute('onerror')).toBe(false)
  const hrefs = [...root.querySelectorAll('a')].map((a) => a.getAttribute('href'))
  expect(hrefs).toEqual([null, null, null, 'https://e.example/', 'mailto:a@e.example', '#note', 'data:image/png;base64,AAAA', null])
}

describe('sanitizeDocxHtml', () => {
  it('keeps the document and drops what could act', () => {
    const host = document.createElement('div')
    host.innerHTML = sanitizeDocxHtml(hostile)
    check(host)
  })
})

describe('sanitizeDocxNodes', () => {
  it('gives the same as nodes to place', () => {
    const fragment = sanitizeDocxNodes(hostile)
    expect(fragment).toBeInstanceOf(DocumentFragment)
    check(fragment)
  })
})
