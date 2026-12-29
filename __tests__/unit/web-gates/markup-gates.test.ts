/**
 * Self-tests of the markup gates: each is
 * shown failing on a planted violation and passing on the same markup put
 * right. The rules are tried in-process on source text; then each gate's own
 * entry point is run on a temporary folder holding a violation, so what is
 * tested is the exit status and the message `npm run lint` would show.
 *
 *   theme hooks      scripts/check-theme-hooks.ts   web/scripts/lib/theme-hooks.ts
 *   qt-* classes     scripts/check-qt-classes.mjs
 *   CSS variables    scripts/check-css-vars.mjs
 *   accessible names web/scripts/check-a11y-names.ts   web/scripts/lib/a11y-names.ts
 *   the modal shell  web/scripts/check-modal-shell.ts  web/scripts/lib/modal-shell.ts
 */

import path from 'node:path'

import { HOOK_CATALOGUE } from '@/lib/themes/hooks'
import { closedVariantValues } from '@/lib/themes/hooks/lint'
import type { HookCatalogue } from '@/lib/themes/hooks/types'
import { a11yNameFindings } from '../../../web/scripts/lib/a11y-names'
import { modalShellFindings } from '../../../web/scripts/lib/modal-shell'
import { allElements, attributesOf, classesOf, readAngularFile } from '../../../web/scripts/lib/templates'
import { lintAngularMarkup } from '../../../web/scripts/lib/theme-hooks'
import { component, runGate, withPlantedFiles } from '../../helpers/web-gate'

const file = (content: string, name = 'web/src/app/planted.ts') => ({ path: name, content })

describe('the template reader', () => {
  const unit = readAngularFile(
    'x.ts',
    component(
      `<div class="qt-a b" [class.qt-on]="on()" [ngClass]="{ 'qt-y qt-z': y() }" [attr.data-kind]="k() ? 'one' : 'two'" title="Close {{ name() }}">
         Hello {{ name() }}
         @if (busy()) { <button aria-label="Stop">{{ busy() ? 'Saving…' : 'Save' }}</button> }
       </div>`,
      "host: { class: 'qt-host', '[class.qt-host-open]': 'open()', '[attr.data-side]': \"'left'\", role: 'region' },",
    ),
  ).units[0]

  it('reads static, bound and host classes', () => {
    const names = allElements(unit).flatMap((element) => classesOf(element).map((use) => `${use.how} ${use.name}`))
    expect(names).toEqual([
      'static qt-host',
      'bound qt-host-open',
      'static qt-a',
      'static b',
      'bound qt-on',
      'bound qt-y',
      'bound qt-z',
    ])
  })

  it('reads static and bound attributes with every literal value', () => {
    const [host, div, button] = allElements(unit)
    expect(attributesOf(host).find((a) => a.name === 'data-side')).toMatchObject({ values: ['left'], how: 'bound' })
    expect(attributesOf(div).find((a) => a.name === 'data-kind')).toMatchObject({ values: ['one', 'two'], how: 'bound' })
    expect(attributesOf(button).find((a) => a.name === 'aria-label')).toMatchObject({ values: ['Stop'], how: 'static' })
  })

  it('reads text, the fixed pieces of an interpolation and the literals inside one', () => {
    const [, div, button] = allElements(unit)
    expect(div.texts.map((t) => t.text)).toEqual(['Hello'])
    expect(button.texts.map((t) => t.text)).toEqual(['Saving…', 'Save'])
    expect(div.bindings.find((b) => b.name === 'title')?.pieces).toEqual(['Close ', ''])
  })

  it('gives each element its line in the file', () => {
    expect(allElements(unit).map((element) => element.line)).toEqual([5, 6, 8])
  })

  it('says so when a template is not one plain string', () => {
    const built = "@Component({ selector: 'qt-x', template: `<p>${words}</p>` })\nexport class X {}\n"
    expect(readAngularFile('x.ts', built).units[0].problems).toHaveLength(1)
  })
})

describe('theme hooks in Angular markup', () => {
  /** A small catalogue, so the test does not depend on which hooks exist this week. */
  const catalogue = {
    version: 3,
    hooks: [
      {
        className: 'qt-tab',
        since: 1,
        states: [{ kind: 'class', className: 'qt-tab-active' }],
        variants: [{ attribute: 'data-tab-kind', values: ['salon', 'aurora'] }],
      },
      { className: 'qt-panel', since: 1 },
    ],
    removed: [{ className: 'qt-old-tab', removedIn: 2, replacedBy: 'qt-tab' }],
  } as unknown as HookCatalogue

  it('passes markup that writes only what the catalogue lists', () => {
    const good = component(`<div class="qt-tab" [class.qt-tab-active]="on()" [attr.data-tab-kind]="salon() ? 'salon' : 'aurora'"></div>`)
    expect(lintAngularMarkup(catalogue, [file(good)])).toEqual([])
  })

  it.each([
    ['a static value', `<div class="qt-tab" data-tab-kind="prospero"></div>`],
    ['a bound literal', `<div class="qt-tab" [attr.data-tab-kind]="'prospero'"></div>`],
    ['one arm of a bound choice', `<div class="qt-tab" [attr.data-tab-kind]="x() ? 'salon' : 'prospero'"></div>`],
  ])('fails on an unlisted variant value written as %s', (_how, template) => {
    const issues = lintAngularMarkup(catalogue, [file(component(template))])
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ rule: 'variant-value', file: 'web/src/app/planted.ts', line: 5 })
    expect(issues[0].message).toContain('data-tab-kind="prospero"')
  })

  it('fails on an unlisted variant value in a host object', () => {
    const planted = component('<ng-content />', "host: { class: 'qt-tab', '[attr.data-tab-kind]': \"'prospero'\" },")
    expect(lintAngularMarkup(catalogue, [file(planted)]).map((issue) => issue.rule)).toEqual(['variant-value'])
  })

  it.each([
    ['a class attribute', `<div class="qt-old-tab"></div>`],
    ['a class binding', `<div [class.qt-old-tab]="on()"></div>`],
    ['an ngClass key', `<div [ngClass]="{ 'qt-old-tab': on() }"></div>`],
  ])('fails on a removed hook written as %s', (_how, template) => {
    const issues = lintAngularMarkup(catalogue, [file(component(template))])
    expect(issues).toHaveLength(1)
    expect(issues[0].message).toContain('write `qt-tab`')
  })

  it('the real catalogue has a closed variant list to plant against', () => {
    expect(closedVariantValues(HOOK_CATALOGUE).size).toBeGreaterThan(0)
  })

  it('the gate itself fails on a planted value and names it', () => {
    const [attribute, values] = [...closedVariantValues(HOOK_CATALOGUE).entries()][0]
    const planted = component(`<div ${attribute}="no-such-value-anywhere"></div>`)
    const good = component(`<div ${attribute}="${[...values][0]}"></div>`)
    withPlantedFiles({ 'planted.ts': planted }, (root) => {
      const run = runGate('scripts/check-theme-hooks.ts', ['--web-root', root])
      expect(run.status).toBe(1)
      expect(run.output).toContain(`app/planted.ts:5: \`${attribute}="no-such-value-anywhere"\` is not a catalogued value`)
    })
    // The folder writes no other hook, so the gate still fails; it has nothing to say about this file.
    withPlantedFiles({ 'planted.ts': good }, (root) => {
      expect(runGate('scripts/check-theme-hooks.ts', ['--web-root', root]).output).not.toContain('planted.ts')
    })
  })

  it('the gate fails on a hook the markup no longer writes', () => {
    withPlantedFiles({ 'planted.ts': component('<p>nothing</p>') }, (root) => {
      const run = runGate('scripts/check-theme-hooks.ts', ['--web-root', root])
      expect(run.status).toBe(1)
      expect(run.output).toContain('is no longer in the markup')
    })
  })

  it('the gate takes a hook for written where a template writes it, and not where a comment names it', () => {
    const missing = 'catalogued hook `qt-dialog-body` is no longer in the markup'
    const run = (text: string) => withPlantedFiles({ 'planted.ts': text }, (root) => runGate('scripts/check-theme-hooks.ts', ['--web-root', root]).output)
    expect(run(component('<div class="qt-dialog-body"></div>'))).not.toContain(missing)
    expect(run(`// draws a \`qt-dialog-body\`\n/* class="qt-dialog-body" */\n${component('<p>nothing</p>')}`)).toContain(missing)
  })
})

describe('qt-* classes and CSS variables in Angular markup', () => {
  it('check-qt-classes fails on a class nothing defines, and passes one that exists', () => {
    withPlantedFiles(
      { 'planted.ts': component('<div class="qt-no-such-class-anywhere"></div>'), 'good.ts': component('<div class="qt-button" [class.qt-text-muted]="quiet()"></div>') },
      (root) => {
        const bad = runGate('scripts/check-qt-classes.mjs', ['--also', path.join(root, 'planted.ts')])
        expect(bad.status).toBe(1)
        expect(bad.output).toContain('qt-no-such-class-anywhere')
        expect(bad.output).toContain('planted.ts:5')
        expect(bad.output).not.toContain('qt-planted')
        expect(runGate('scripts/check-qt-classes.mjs', ['--also', path.join(root, 'good.ts')]).status).toBe(0)
      },
    )
  })

  it('check-qt-classes does not take an element id, or the attributes that repeat it, for a class', () => {
    const id = ['qt', 'planted', 'heading'].join('-')
    const template = `<section aria-labelledby="${id}"><h2 id="${id}">Heading</h2></section>`
    withPlantedFiles({ 'named.ts': component(template) }, (root) => {
      expect(runGate('scripts/check-qt-classes.mjs', ['--also', path.join(root, 'named.ts')]).status).toBe(0)
    })
  })

  it('check-qt-classes fails on a variant form nobody wrote out, bound or static', () => {
    // Joined here because the check reads every tracked file, this one included.
    const variant = ['focus-visible', 'qt-no-such-utility'].join(':')
    withPlantedFiles({ 'planted.ts': component(`<div [class.${variant}]="on()"></div>`) }, (root) => {
      const bad = runGate('scripts/check-qt-classes.mjs', ['--also', path.join(root, 'planted.ts')])
      expect(bad.status).toBe(1)
      expect(bad.output).toContain(variant)
    })
  })

  it('check-css-vars fails on a var() that names nothing, and passes one that resolves', () => {
    withPlantedFiles(
      {
        'planted.ts': component('<div [style.color]="\'var(--qt-no-such-token-anywhere)\'"></div>'),
        'good.ts': component('<div style="color: var(--color-foreground)"></div>'),
      },
      (root) => {
        const bad = runGate('scripts/check-css-vars.mjs', ['--also', path.join(root, 'planted.ts')])
        expect(bad.status).toBe(1)
        expect(bad.output).toContain('--qt-no-such-token-anywhere (undefined, no fallback)')
        expect(runGate('scripts/check-css-vars.mjs', ['--also', path.join(root, 'good.ts')]).status).toBe(0)
      },
    )
  })

  it.each([
    ['a component', 'planted.ts', `const accept = 'image/*'\nconst color = 'var(--qt-no-such-token-anywhere)'\n/* a later comment */\n`],
    ['a stylesheet', 'planted.css', '.a::after { content: "/*" }\n.b { color: var(--qt-no-such-token-anywhere) }\n/* a later comment */\n'],
  ])('check-css-vars sees past a comment marker in a string of %s', (_what, name, text) => {
    withPlantedFiles({ [name]: text }, (root) => {
      const bad = runGate('scripts/check-css-vars.mjs', ['--also', path.join(root, name)])
      expect(bad.status).toBe(1)
      expect(bad.output).toContain(`${name}:2  --qt-no-such-token-anywhere (undefined, no fallback)`)
    })
  })

  it('check-css-vars reads a stylesheet given to it as one', () => {
    withPlantedFiles(
      {
        // An address is no comment in CSS, and `//` opens none.
        'address.css': '.a { background: url(//example.test/a.png); color: var(--qt-no-such-token-anywhere) }\n',
        'wrapped.css': '.a { color: hsl(var(--color-foreground)) }\n',
        'good.css': '/* var(--qt-no-such-token-anywhere) */\n.a { color: var(--color-foreground) }\n',
      },
      (root) => {
        const run = (name: string) => runGate('scripts/check-css-vars.mjs', ['--also', path.join(root, name)])
        expect(run('address.css').output).toContain('address.css:1  --qt-no-such-token-anywhere')
        expect(run('wrapped.css').output).toContain('wrapped.css:1  hsl() wrapped around')
        expect(run('good.css').status).toBe(0)
      },
    )
  })

  it.each([
    ['code', 'names.ts', "document.body.style.setProperty('--qt-planted-name', '1px')\n", "// sets '--qt-planted-name'\n/* and `--qt-planted-name` */\n"],
    ['a stylesheet', 'names.css', '.a { --qt-planted-name: 1px }\n', '/* .a { --qt-planted-name: 1px } */\n'],
  ])('check-css-vars takes a property for defined where %s sets it, and not where a comment names it', (_what, name, sets, mentions) => {
    const uses = component('<div style="width: var(--qt-planted-name)"></div>')
    const run = (text: string) =>
      withPlantedFiles({ [name]: text, 'uses.ts': uses }, (root) =>
        runGate('scripts/check-css-vars.mjs', ['--also', path.join(root, name), '--also', path.join(root, 'uses.ts')]),
      )
    expect(run(sets).status).toBe(0)
    const bad = run(mentions)
    expect(bad.status).toBe(1)
    expect(bad.output).toContain('uses.ts:5  --qt-planted-name (undefined, no fallback)')
  })

  it('check-qt-classes takes a class for defined where a stylesheet has a rule for it, and not where a comment names it', () => {
    const uses = component('<div class="qt-planted-name"></div>')
    const run = (css: string) =>
      withPlantedFiles({ 'names.css': css, 'uses.ts': uses }, (root) =>
        runGate('scripts/check-qt-classes.mjs', ['--also', path.join(root, 'names.css'), '--also', path.join(root, 'uses.ts')]),
      )
    expect(run('.qt-planted-name { color: red }\n').status).toBe(0)
    const bad = run('/* `.qt-planted-name` has no rule of its own. */\n')
    expect(bad.status).toBe(1)
    expect(bad.output).toContain('qt-planted-name')
    expect(bad.output).toContain('uses.ts:5')
  })

  it('check-css-vars still blanks the comments of code', () => {
    withPlantedFiles({ 'quiet.ts': "// var(--qt-no-such-token-anywhere)\n/* var(--qt-no-such-token-anywhere) */\nexport const a = 'https://example.test' // var(--qt-no-such-token-anywhere)\n" }, (root) => {
      expect(runGate('scripts/check-css-vars.mjs', ['--also', path.join(root, 'quiet.ts')]).status).toBe(0)
    })
  })
})

describe('accessible names in Angular templates', () => {
  const findings = (template: string, extra = '') => a11yNameFindings([file(component(template, extra))]).map((f) => f.message)

  it.each([
    ['an input', '<input type="text" />'],
    ['an input named only by a placeholder', '<input placeholder="Search" />'],
    ['a select', '<select><option>One</option></select>'],
    ['a textarea whose label points elsewhere', '<label for="other">Notes</label><textarea id="notes"></textarea>'],
    ['an icon-only button', '<button type="button"><qt-icon name="close" /></button>'],
    ['a button named only by a title', '<button title="Close"><qt-icon name="close" /></button>'],
    ['a div with the button role', '<div role="button" tabindex="0"><qt-icon name="add" /></div>'],
    ['a dialog', '<div role="dialog"><h2>Rename</h2></div>'],
    ['a dialog element', '<dialog><h2>Rename</h2></dialog>'],
  ])('fails on %s with no name', (_what, template) => {
    expect(findings(template)).toHaveLength(1)
  })

  it.each([
    ['an aria-label', '<input aria-label="Search" />'],
    ['a bound aria-label', '<input [attr.aria-label]="label()" />'],
    ['a label around it', '<label>Name <input /></label>'],
    ['a label that points at it', '<label for="notes">Notes</label><textarea id="notes"></textarea>'],
    ['a label bound to the same id', '<label [for]="id()">Notes</label><textarea [id]="id()"></textarea>'],
    ['a hidden input', '<input type="hidden" />'],
    ['a button with text', '<button type="button">Save</button>'],
    ['a button with an interpolation', '<button type="button">{{ label() }}</button>'],
    ['a button with text in a block', '<button>@if (busy()) { <span>Saving…</span> } @else { <span>Save</span> }</button>'],
    ['an icon-only button with a label', '<button aria-label="Close"><qt-icon name="close" /></button>'],
    ['a button with projected content', '<button><ng-content /></button>'],
    ['a labelled dialog', '<div role="dialog" aria-labelledby="t"><h2 id="t">Rename</h2></div>'],
  ])('passes %s', (_what, template) => {
    expect(findings(template)).toEqual([])
  })

  it('reads a host object: a dialog host needs a name', () => {
    expect(findings('<ng-content />', "host: { role: 'dialog' },")).toHaveLength(1)
    expect(findings('<ng-content />', "host: { role: 'dialog', '[attr.aria-labelledby]': 'titleId' },")).toEqual([])
  })

  it('the gate itself fails on a planted unnamed button and names the file and line', () => {
    withPlantedFiles({ 'ui/planted.ts': component('<button type="button"><qt-icon name="close" /></button>') }, (root) => {
      const run = runGate('web/scripts/check-a11y-names.ts', ['--web-root', root])
      expect(run.status).toBe(1)
      expect(run.output).toContain('app/ui/planted.ts:5  Planted: <button> has no accessible name')
    })
    withPlantedFiles({ 'ui/planted.ts': component('<button type="button" aria-label="Close"><qt-icon name="close" /></button>') }, (root) => {
      expect(runGate('web/scripts/check-a11y-names.ts', ['--web-root', root]).status).toBe(0)
    })
  })
})

describe('the modal shell in the Angular app', () => {
  const none = { overlayAllowlist: new Map<string, string>(), bodyAllowlist: new Map<string, string>(), proseAllowlist: new Map<string, string>() }
  const messages = (files: { path: string; content: string }[], options = none) => modalShellFindings(files, options).map((f) => f.message)

  it('fails on a hand-built overlay, by either mark', () => {
    expect(messages([file(component('<div class="qt-dialog-overlay"><div class="qt-dialog">Hi</div></div>'))])).toHaveLength(1)
    expect(messages([file(component('<div class="fixed inset-0 z-50">Hi</div>'))])).toHaveLength(1)
    expect(messages([file(component('<div class="fixed" [class.inset-0]="open()">Hi</div>'))])).toHaveLength(1)
  })

  it('lets the shell draw the overlay, and one component own each shell selector', () => {
    const shell = "import { Component } from '@angular/core'\n@Component({ selector: 'qt-modal', template: `<div class=\"qt-dialog-overlay\"><ng-content /></div>` })\nexport class Modal {}\n"
    expect(messages([file(shell, 'web/src/app/ui/modal.ts')])).toEqual([])
    expect(messages([file(shell, 'web/src/app/ui/modal.ts'), file(shell, 'web/src/app/ui/modal-two.ts')])).toHaveLength(2)
  })

  it('honours an allowlisted overlay and fails a stale entry', () => {
    const lightbox = file(component('<div class="fixed inset-0">picture</div>'), 'web/src/app/ui/lightbox.ts')
    const allow = { ...none, overlayAllowlist: new Map([['web/src/app/ui/lightbox.ts', 'lightbox, a different shell']]) }
    expect(messages([lightbox], allow)).toEqual([])
    expect(messages([file(component('<p>plain</p>'), 'web/src/app/ui/lightbox.ts')], allow)).toEqual([expect.stringContaining('stale OVERLAY_ALLOWLIST entry')])
  })

  it('fails a modal with inputs that binds no dirty, and passes one that does', () => {
    expect(messages([file(component('<qt-modal title="Rename"><input aria-label="Name" /></qt-modal>'))])).toEqual([expect.stringContaining('binds no `dirty`')])
    expect(messages([file(component('<qt-wizard-modal><qt-markdown-editor /></qt-wizard-modal>'))])).toHaveLength(1)
    expect(messages([file(component('<qt-modal title="Rename" [dirty]="draft.dirty()"><input aria-label="Name" /></qt-modal>'))])).toEqual([])
    expect(messages([file(component('<qt-modal title="Pick" [dirty]="false"><input aria-label="Search" /></qt-modal>'))])).toEqual([])
    expect(messages([file(component('<qt-modal title="Sure?"><p>Really?</p></qt-modal>'))])).toEqual([])
  })

  it('fails a modal round a place for prose that says it is never dirty, unless it is allowlisted', () => {
    const prose = (inside: string) => file(component(`<qt-modal title="Lore" [dirty]="false"><div>${inside}</div></qt-modal>`))
    for (const inside of ['<textarea aria-label="Lore"></textarea>', '<qt-markdown-field />', '<qt-glyph-editor />', '<qt-disguise-text-field />']) {
      expect(messages([prose(inside)])).toEqual([expect.stringContaining('says `[dirty]="false"`')])
    }
    expect(messages([file(component('<textarea aria-label="Beside"></textarea><qt-modal title="Pick" [dirty]="false"><input aria-label="Search" /></qt-modal>'))])).toEqual([])
    const allow = { ...none, proseAllowlist: new Map([['web/src/app/planted.ts', 'nothing dismisses it']]) }
    expect(messages([prose('<qt-markdown-field />')], allow)).toEqual([])
    expect(messages([file(component('<p>plain</p>'))], allow)).toEqual([expect.stringContaining('stale UNGUARDED_PROSE_ALLOWLIST entry')])
  })

  it('fails a file that names document.body, unless it is allowlisted', () => {
    const portal = file("export function mount(el: HTMLElement) {\n  document.body.appendChild(el)\n}\n", 'web/src/app/ui/tooltip.ts')
    expect(messages([portal])).toEqual([expect.stringContaining('`document.body` is named here')])
    expect(messages([file('export class X { private doc = inject(DOCUMENT); go() { this.document.body.append(this.el) } }', 'web/src/app/ui/x.ts')])).toHaveLength(1)
    const allow = { ...none, bodyAllowlist: new Map([['web/src/app/ui/tooltip.ts', 'a tooltip bubble above every layer']]) }
    expect(messages([portal], allow)).toEqual([])
    expect(messages([file('export const x = 1\n', 'web/src/app/ui/tooltip.ts')], allow)).toEqual([expect.stringContaining('stale BODY_ALLOWLIST entry')])
  })

  it('the gate itself fails on a planted overlay and names the file and line', () => {
    withPlantedFiles({ 'surfaces/home/planted.ts': component('<div class="qt-dialog-overlay">Hi</div>') }, (root) => {
      const run = runGate('web/scripts/check-modal-shell.ts', ['--web-root', root])
      expect(run.status).toBe(1)
      expect(run.output).toContain('app/surfaces/home/planted.ts:5  Planted draws its own overlay')
    })
    withPlantedFiles({ 'surfaces/home/planted.ts': component('<qt-modal title="Hi"><p>Hi</p></qt-modal>') }, (root) => {
      expect(runGate('web/scripts/check-modal-shell.ts', ['--web-root', root]).status).toBe(0)
    })
  })
})
