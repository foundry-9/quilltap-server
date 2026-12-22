import { sanitizeMarkdownHtml } from './sanitize-html';

/** The sanitised nodes in an element that is not in the document, to query and to serialise. */
function clean(html: string): HTMLElement {
  const holder = document.createElement('div');
  holder.replaceChildren(sanitizeMarkdownHtml(html));
  return holder;
}

describe('sanitizeMarkdownHtml: what is removed', () => {
  it('removes a script and what it holds', () => {
    const out = clean('<p>Tea at four.</p><script>window.pwned = true</script>');
    expect(out.innerHTML).toBe('<p>Tea at four.</p>');
  });

  it('removes every event handler', () => {
    const out = clean('<p onclick="steal()">Hello</p><img src="/a.png" alt="a" onerror="steal()"><a href="/x" onmouseover="steal()">x</a>');
    expect(out.innerHTML).not.toMatch(/onclick|onerror|onmouseover|steal/);
    expect(out.querySelector('img')?.getAttribute('src')).toBe('/a.png');
    expect(out.querySelector('a')?.getAttribute('href')).toBe('/x');
  });

  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' java\tscript:alert(1)',
    'vbscript:msgbox(1)',
    'file:///etc/hosts',
    'data:text/html,<script>alert(1)</script>',
  ])('removes the link address %s', (href) => {
    const link = clean(`<a href="${href.replace(/</g, '&lt;')}">a link</a>`).querySelector('a');
    expect(link?.hasAttribute('href')).toBe(false);
    expect(link?.textContent).toBe('a link');
  });

  it.each(['data:image/png;base64,AAAA', 'data:image/svg+xml,<svg onload="alert(1)"/>', ' DATA:image/png;base64,AAAA', 'javascript:alert(1)'])(
    'removes the image source %s',
    (src) => {
      const image = clean(`<img src="${src.replace(/</g, '&lt;').replace(/"/g, '&quot;')}" alt="a picture">`).querySelector('img');
      expect(image?.hasAttribute('src')).toBe(false);
      expect(image?.getAttribute('alt')).toBe('a picture');
    },
  );

  it('removes frames, embedded objects and their like', () => {
    const out = clean(
      '<p>Before</p><iframe src="https://example.com"></iframe><object data="x.swf"></object><embed src="x.swf">' +
        '<link rel="stylesheet" href="https://example.com/x.css"><meta http-equiv="refresh" content="0;url=https://example.com"><base href="https://example.com/"><p>After</p>',
    );
    expect(out.innerHTML).toBe('<p>Before</p><p>After</p>');
  });

  it('removes a style element and its rules', () => {
    const out = clean('<style>body { display: none }</style><p>Still here</p>');
    expect(out.innerHTML).toBe('<p>Still here</p>');
  });

  it('removes forms and their controls, keeping the text', () => {
    const out = clean('<form action="https://example.com"><input type="text" name="q"><button>Send</button><select><option>a</option></select><textarea>t</textarea></form>');
    expect(out.querySelector('form, input, button, select, option, textarea')).toBeNull();
    expect(out.textContent).toContain('Send');
  });

  it('removes media elements', () => {
    const out = clean('<video src="https://example.com/a.mp4" autoplay></video><audio src="https://example.com/a.mp3"></audio><p>Quiet</p>');
    expect(out.innerHTML).toBe('<p>Quiet</p>');
  });

  it('removes an element Markdown never writes and keeps its text', () => {
    const out = clean('<p><marquee>All aboard</marquee> <details open><summary>More</summary>inside</details></p>');
    expect(out.querySelector('marquee, details, summary')).toBeNull();
    expect(out.textContent).toContain('All aboard');
  });

  it('removes SVG beyond the three elements KaTeX draws with', () => {
    const out = clean(
      '<svg viewBox="0 0 10 10"><script>alert(1)</script><image href="https://example.com/a.png"></image>' +
        '<use href="#x"></use><foreignObject><p>html</p></foreignObject><a href="https://example.com"><path d="M0 0h1"></path></a>' +
        '<animate attributeName="d" values="M0 0"></animate><style>p{color:red}</style><circle r="4"></circle><path d="M1 1h2" onclick="steal()"></path></svg>',
    );
    expect(out.querySelector('script, image, use, foreignObject, a, animate, set, style, circle')).toBeNull();
    expect(out.innerHTML).not.toMatch(/steal|example\.com/);
    expect(out.querySelector('svg')).not.toBeNull();
    expect(out.querySelectorAll('path').length).toBeGreaterThan(0);
  });

  it('removes MathML that can carry markup or act', () => {
    const out = clean(
      '<math><semantics><mi>x</mi><annotation-xml encoding="text/html"><img src="x" onerror="steal()"></annotation-xml></semantics>' +
        '<maction actiontype="statusline#https://example.com"><mi>y</mi></maction></math>',
    );
    expect(out.querySelector('annotation-xml, maction, img')).toBeNull();
    expect(out.innerHTML).not.toContain('steal');
  });

  it('keeps only the style declarations KaTeX writes', () => {
    const span = clean(
      '<span style="height:1.2em;position:fixed;top:0;z-index:99999;background:url(https://example.com/a.png);background-color:yellow;' +
        'width:expression(alert(1));margin-left:calc(100% - 2em);color:rgb(1, 2, 3);font-family:\'a;b\';display:none">x</span>',
    ).querySelector('span');
    expect(span?.getAttribute('style')).toBe('height:1.2em;top:0;background-color:yellow;margin-left:calc(100% - 2em);color:rgb(1, 2, 3);');
  });

  it('refuses a value that could load a file or escape, in an allowed property', () => {
    const out = clean(
      '<span style="color:url(https://example.com/a)">a</span><span style="width:var(--x)">b</span><span style="color:r\\65 d">c</span>' +
        '<span style="background-color:red !important">d</span><span style="position:absolute">e</span><span style="position:relative">f</span>',
    );
    const styles = [...out.querySelectorAll('span')].map((span) => span.getAttribute('style'));
    expect(styles).toEqual([null, null, null, null, null, 'position:relative;']);
  });

  it('allows only a disabled checkbox as an input', () => {
    const out = clean('<ul><li><input type="checkbox" checked> done</li><li><input type="checkbox" disabled> to do</li><li><input type="password"> no</li><li><input> no</li></ul>');
    const inputs = [...out.querySelectorAll('input')];
    expect(inputs).toHaveLength(2);
    expect(inputs.every((input) => input.type === 'checkbox' && input.disabled)).toBe(true);
    expect(inputs[0].checked).toBe(true);
  });

  it('hardens a link that opens a new tab, and allows no other target', () => {
    const out = clean('<a href="https://example.com" target="_blank">a</a><a href="https://example.com" target="_top" rel="opener">b</a><a href="/salon">c</a>');
    const [blank, top, plain] = [...out.querySelectorAll('a')];
    expect(blank.getAttribute('target')).toBe('_blank');
    expect(blank.getAttribute('rel')).toBe('noopener noreferrer');
    expect(top.hasAttribute('target')).toBe(false);
    expect(plain.hasAttribute('target')).toBe(false);
  });

  it('removes attributes no Markdown element carries', () => {
    const out = clean('<img src="/a.png" srcset="https://example.com/a.png 2x" alt="a" name="cookie"><p contenteditable="true" tabindex="0" name="body">p</p>');
    expect(out.innerHTML).not.toMatch(/srcset|name=|contenteditable|tabindex/);
  });

  it('leaves the text of a template alone', () => {
    expect(clean('<p>Dear {{char}}, ${not} a <%template%></p>').textContent).toBe('Dear {{char}}, ${not} a <%template%>');
  });
});

describe('sanitizeMarkdownHtml: what the renderer writes is kept', () => {
  it('keeps the elements of Markdown, with their classes', () => {
    const html =
      '<h1>Title</h1><h2>Two</h2><h3>Three</h3><h4>Four</h4><h5>Five</h5><h6>Six</h6>' +
      '<p class="qt-chat-dialogue"><span class="qt-chat-dialogue">"Good evening,"</span> <em>he</em> <strong>said</strong> <del>loudly</del><br>softly.</p>' +
      '<blockquote><p>Quoted</p></blockquote><hr><ol start="3"><li>three</li></ol><ul><li>a</li></ul>' +
      '<p><code>inline</code> <sup>1</sup> <sub>2</sub></p>';
    expect(clean(html).innerHTML).toBe(html);
  });

  it('keeps links and images', () => {
    const html =
      '<p><a href="https://example.com/page?a=1#b" rel="noopener noreferrer" target="_blank">out</a> <a href="/salon" rel="noopener noreferrer">in</a> ' +
      '<a href="qtap://doc/notes/chapter-one.md" rel="noopener noreferrer">doc</a> <a href="mailto:clerk@example.com" rel="noopener noreferrer">mail</a> ' +
      '<a href="#user-content-fn-1" rel="noopener noreferrer">note</a> <img src="images/map.webp" alt="A map" title="The harbour"> <img src="https://example.com/a.png" alt=""></p>';
    expect(clean(html).innerHTML).toBe(html);
  });

  it('keeps a table and its alignment', () => {
    const html = '<table><thead><tr><th align="center">Port</th><th>Tide</th></tr></thead><tbody><tr><td align="center">North</td><td>High</td></tr></tbody></table>';
    expect(clean(html).innerHTML).toBe(html);
  });

  it('keeps a task list and footnotes', () => {
    const html =
      '<ul class="contains-task-list"><li class="task-list-item"><input type="checkbox" checked="" disabled=""> oil the gears</li></ul>' +
      '<p>A note<sup><a href="#user-content-fn-1" id="user-content-fnref-1" data-footnote-ref="" aria-describedby="footnote-label" rel="noopener noreferrer">1</a></sup>.</p>' +
      '<section data-footnotes="" class="footnotes"><h2 class="sr-only" id="footnote-label">Footnotes</h2><ol><li id="user-content-fn-1"><p>The footnote. ' +
      '<a href="#user-content-fnref-1" data-footnote-backref="" aria-label="Back to reference 1" class="data-footnote-backref" rel="noopener noreferrer">↩</a></p></li></ol></section>';
    expect(clean(html).innerHTML).toBe(html);
  });

  it('keeps highlighted code', () => {
    const html = '<pre><code class="hljs language-js"><span class="hljs-keyword">const</span> a = <span class="hljs-number">1</span>;\n</code></pre>';
    expect(clean(html).innerHTML).toBe(html);
  });

  it('keeps KaTeX: its spans and styles, its MathML and its drawings', () => {
    const html =
      '<span class="katex"><span class="katex-mathml"><math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics><mrow><msqrt><mi>x</mi></msqrt>' +
      '<mfrac><mi>a</mi><mn>2</mn></mfrac><mo stretchy="false">(</mo><mstyle scriptlevel="0" displaystyle="false"><mtext>k</mtext></mstyle></mrow>' +
      '<annotation encoding="application/x-tex">\\sqrt{x}\\frac{a}{2}</annotation></semantics></math></span>' +
      '<span class="katex-html" aria-hidden="true"><span class="katex-base"><span class="katex-strut" style="height:1.04em;vertical-align:-0.2397em;"></span>' +
      '<span class="hide-tail" style="min-width:0.853em;height:1.08em;"><svg xmlns="http://www.w3.org/2000/svg" width="400em" height="1.08em" viewBox="0 0 400000 1080" preserveAspectRatio="xMinYMin slice">' +
      '<path d="M95,702c-2.7,0,-7.17,-2.7,-13.5,-8z"></path><line x1="0" y1="0" x2="1" y2="1" stroke-width="1"></line></svg></span>' +
      '<span class="frac-line" style="border-bottom-width:0.04em;"></span><span class="katex-stretchy colorbox" style="height:1.2944em;background-color:yellow;"></span></span></span></span>';
    const out = clean(html);
    expect(out.innerHTML).toBe(html);
    expect(out.querySelector('annotation')?.textContent).toBe('\\sqrt{x}\\frac{a}{2}');
    expect(out.querySelector('svg')?.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(out.querySelector('math')?.namespaceURI).toBe('http://www.w3.org/1998/Math/MathML');
  });

  it('returns nodes that can be placed, and nothing for nothing', () => {
    const nodes = sanitizeMarkdownHtml('<p>One</p><p>Two</p>');
    expect(nodes.nodeType).toBe(Node.DOCUMENT_FRAGMENT_NODE);
    expect(nodes.childNodes).toHaveLength(2);
    expect(sanitizeMarkdownHtml('').childNodes).toHaveLength(0);
  });
});
