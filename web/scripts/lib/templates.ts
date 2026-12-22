/**
 * The one reader of Angular markup for the 5.0 port's gates and its census
 * (spec 2 §5.8 and §5.9).
 *
 * An Angular component here is one `.ts` file with an inline `template` (D13).
 * This finds each `@Component` and `@Directive` in a file with the TypeScript
 * parser, parses each template with the Angular compiler's own template
 * parser, and returns what the markup says in a plain shape: elements with
 * their static attributes, their bindings (`[class.x]`, `[attr.data-x]`,
 * `[ngClass]`, `[class]`, any other input) with the string literals each
 * binding's expression holds, their events, and their text. A `host` object is
 * returned as one more element.
 *
 * Pure: text in, facts out. No file is read here.
 */

import {
  Interpolation,
  LiteralMap,
  LiteralPrimitive,
  parseTemplate,
  TmplAstBoundAttribute,
  TmplAstBoundText,
  TmplAstContent,
  TmplAstElement,
  TmplAstRecursiveVisitor,
  TmplAstTemplate,
  TmplAstText,
  tmplAstVisitAll,
  type AST,
  type TmplAstNode,
} from '@angular/compiler'
import ts from 'typescript'

/** How a binding was written. */
export type BindingKind = 'property' | 'attribute' | 'class' | 'style' | 'other'

export interface MarkupBinding {
  kind: BindingKind
  /** `[class.qt-on]` → `qt-on`; `[attr.data-kind]` → `data-kind`; `[ngClass]` → `ngClass`. */
  name: string
  /** The expression as written. */
  source: string
  /** Every string literal in the expression, object-literal keys included. */
  literals: string[]
  /** The fixed pieces of an interpolated attribute (`title="Close {{ name }}"` → `['Close ', '']`), else null. */
  pieces: string[] | null
  line: number
}

export interface MarkupElement {
  /** The tag, lower-cased as written; `:host` for a `host` object. */
  tag: string
  line: number
  /** Static attributes, by name. A valueless attribute has `''`. */
  attrs: Record<string, string>
  /** The line each static attribute is on. */
  attrLines: Record<string, number>
  bindings: MarkupBinding[]
  /** Event names: `(click)` → `click`. */
  events: string[]
  /** The element's own fixed text, each run trimmed and its white space collapsed. */
  texts: { text: string; line: number }[]
  /** Whether the element holds an interpolation (`{{ … }}`) of its own. */
  hasBoundText: boolean
  children: MarkupElement[]
}

export interface AngularUnit {
  /** `Component` or `Directive`. */
  decorator: 'Component' | 'Directive'
  className: string
  selector: string | null
  /** The decorator's own property names (`template`, `styles`, `host`, …). */
  metadataKeys: string[]
  /** The line the decorator is on. */
  line: number
  /** Top-level elements of the template; empty for a directive. */
  elements: MarkupElement[]
  /** The `host` object as an element, or null. */
  host: MarkupElement | null
  /** Top-level text of the template outside any element. */
  rootTexts: { text: string; line: number }[]
  /** Template parse errors, and a template that is not a plain string. */
  problems: { message: string; line: number }[]
}

export interface AngularFile {
  path: string
  units: AngularUnit[]
}

function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim()
}

/** Every string literal in a template expression, object-literal keys included. */
function literalsOf(ast: AST): { literals: string[]; pieces: string[] | null } {
  const literals: string[] = []
  let pieces: string[] | null = null
  const seen = new Set<unknown>()
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object' || seen.has(node)) return
    seen.add(node)
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (node instanceof LiteralPrimitive && typeof node.value === 'string') literals.push(node.value)
    if (node instanceof LiteralMap) {
      for (const key of node.keys) {
        const name = (key as { key?: unknown }).key
        if (typeof name === 'string') literals.push(name)
      }
    }
    if (node instanceof Interpolation && pieces === null) pieces = [...node.strings]
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === 'span' || key === 'sourceSpan' || key === 'nameSpan' || key === 'location') continue
      walk(value)
    }
  }
  walk(ast)
  return { literals, pieces }
}

/** `BindingType` in `@angular/compiler`: Property, Attribute, Class, Style, then the animation and two-way kinds. */
const BINDING_KINDS: BindingKind[] = ['property', 'attribute', 'class', 'style']

class Collector extends TmplAstRecursiveVisitor {
  readonly roots: MarkupElement[] = []
  readonly rootTexts: { text: string; line: number }[] = []
  private readonly stack: MarkupElement[] = []

  constructor(private readonly lineOffset: number) {
    super()
  }

  private line(node: { sourceSpan: { start: { line: number } } }): number {
    return this.lineOffset + node.sourceSpan.start.line
  }

  private binding(input: TmplAstBoundAttribute): MarkupBinding {
    const value = input.value as AST & { source?: string | null; ast?: AST }
    const { literals, pieces } = literalsOf(value.ast ?? value)
    return {
      kind: BINDING_KINDS[input.type as number] ?? 'other',
      name: input.name,
      source: value.source ?? '',
      literals,
      pieces,
      line: this.line(input),
    }
  }

  private open(tag: string, node: TmplAstElement | TmplAstTemplate): MarkupElement {
    const element: MarkupElement = {
      tag,
      line: this.line(node),
      attrs: {},
      attrLines: {},
      bindings: node.inputs.map((input) => this.binding(input)),
      events: node.outputs.map((output) => output.name),
      texts: [],
      hasBoundText: false,
      children: [],
    }
    for (const attr of node.attributes) {
      element.attrs[attr.name] = attr.value
      element.attrLines[attr.name] = this.line(attr)
    }
    const parent = this.stack[this.stack.length - 1]
    if (parent) parent.children.push(element)
    else this.roots.push(element)
    return element
  }

  override visitElement(node: TmplAstElement): void {
    const element = this.open(node.name.toLowerCase(), node)
    this.stack.push(element)
    super.visitElement(node)
    this.stack.pop()
  }

  override visitTemplate(node: TmplAstTemplate): void {
    // `<ng-template>` written out is an element of its own; the wrapper a
    // structural directive (`*ngIf`) makes is not, and its bindings belong to
    // nothing a theme or a reader can see.
    if (node.tagName === 'ng-template') {
      const element = this.open('ng-template', node)
      this.stack.push(element)
      super.visitTemplate(node)
      this.stack.pop()
      return
    }
    super.visitTemplate(node)
  }

  override visitContent(node: TmplAstContent): void {
    // `<ng-content>`: what the parent projects is not in this template, but
    // the slot is, and a reader of names needs to know it is there.
    const element: MarkupElement = {
      tag: 'ng-content',
      line: this.line(node),
      attrs: {},
      attrLines: {},
      bindings: [],
      events: [],
      texts: [],
      hasBoundText: false,
      children: [],
    }
    for (const attr of node.attributes) element.attrs[attr.name] = attr.value
    const parent = this.stack[this.stack.length - 1]
    if (parent) parent.children.push(element)
    else this.roots.push(element)
    this.stack.push(element)
    super.visitContent(node)
    this.stack.pop()
  }

  override visitText(node: TmplAstText): void {
    const text = collapse(node.value)
    if (text === '') return
    const entry = { text, line: this.line(node) }
    const parent = this.stack[this.stack.length - 1]
    if (parent) parent.texts.push(entry)
    else this.rootTexts.push(entry)
  }

  override visitBoundText(node: TmplAstBoundText): void {
    const parent = this.stack[this.stack.length - 1]
    if (parent) parent.hasBoundText = true
    const { pieces, literals } = literalsOf(node.value)
    const line = this.line(node)
    const push = (raw: string) => {
      const text = collapse(raw)
      if (text === '') return
      if (parent) parent.texts.push({ text, line })
      else this.rootTexts.push({ text, line })
    }
    // The fixed pieces around each `{{ … }}`, and the string literals inside
    // one (`{{ busy() ? 'Saving…' : 'Save' }}`): both are words on the screen.
    for (const piece of pieces ?? []) push(piece)
    for (const literal of literals) push(literal)
  }
}

/** One template's markup. `lineOffset` is the line of the template's first character, less one. */
export function readTemplate(
  template: string,
  lineOffset = 0,
): { elements: MarkupElement[]; rootTexts: { text: string; line: number }[]; errors: string[] } {
  const parsed = parseTemplate(template, 'template.html', { preserveWhitespaces: false })
  const collector = new Collector(lineOffset + 1)
  tmplAstVisitAll(collector, parsed.nodes as TmplAstNode[])
  return {
    elements: collector.roots,
    rootTexts: collector.rootTexts,
    errors: (parsed.errors ?? []).map((error) => error.msg),
  }
}

function propertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text
  return null
}

function hostElement(host: ts.ObjectLiteralExpression, source: ts.SourceFile): MarkupElement {
  const line = source.getLineAndCharacterOfPosition(host.getStart(source)).line + 1
  const element: MarkupElement = {
    tag: ':host',
    line,
    attrs: {},
    attrLines: {},
    bindings: [],
    events: [],
    texts: [],
    hasBoundText: false,
    children: [],
  }
  for (const prop of host.properties) {
    if (!ts.isPropertyAssignment(prop)) continue
    const key = propertyName(prop.name)
    if (key === null) continue
    const propLine = source.getLineAndCharacterOfPosition(prop.getStart(source)).line + 1
    const value = ts.isStringLiteralLike(prop.initializer) ? prop.initializer.text : null
    const bound = /^\[(.+)\]$/.exec(key)
    const event = /^\((.+)\)$/.exec(key)
    if (event) {
      element.events.push(event[1])
    } else if (bound) {
      // A host binding is the same thing as the attribute it would be on an
      // element, so it is parsed as one: `[class.x]`, `[attr.data-x]`, `[class]`.
      const parsed = readTemplate(`<i ${key}="${(value ?? '').replace(/"/g, '&quot;')}"></i>`)
      for (const binding of parsed.elements[0]?.bindings ?? []) element.bindings.push({ ...binding, line: propLine })
    } else if (value !== null) {
      element.attrs[key] = value
      element.attrLines[key] = propLine
    }
  }
  return element
}

/** Every `@Component` and `@Directive` of one source file. */
export function readAngularFile(path: string, text: string): AngularFile {
  const units: AngularUnit[] = []
  if (!/@(Component|Directive)\s*\(/.test(text)) return { path, units }
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)

  const visit = (node: ts.Node): void => {
    if (ts.isClassDeclaration(node)) {
      for (const decorator of ts.getDecorators(node) ?? []) {
        const call = decorator.expression
        if (!ts.isCallExpression(call) || !ts.isIdentifier(call.expression)) continue
        const name = call.expression.text
        if (name !== 'Component' && name !== 'Directive') continue
        const meta = call.arguments[0]
        const unit: AngularUnit = {
          decorator: name,
          className: node.name?.text ?? '(anonymous)',
          selector: null,
          metadataKeys: [],
          line: source.getLineAndCharacterOfPosition(decorator.getStart(source)).line + 1,
          elements: [],
          host: null,
          rootTexts: [],
          problems: [],
        }
        units.push(unit)
        if (!meta || !ts.isObjectLiteralExpression(meta)) continue
        for (const prop of meta.properties) {
          const key = prop.name ? propertyName(prop.name) : null
          if (key === null) continue
          unit.metadataKeys.push(key)
          if (!ts.isPropertyAssignment(prop)) continue
          const propLine = source.getLineAndCharacterOfPosition(prop.getStart(source)).line + 1
          if (key === 'selector' && ts.isStringLiteralLike(prop.initializer)) unit.selector = prop.initializer.text
          if (key === 'host' && ts.isObjectLiteralExpression(prop.initializer)) unit.host = hostElement(prop.initializer, source)
          if (key === 'template') {
            if (!ts.isStringLiteralLike(prop.initializer)) {
              unit.problems.push({
                line: propLine,
                message: 'the template is not one plain string (a `${…}` or a variable): the gates cannot read it',
              })
              continue
            }
            const start = source.getLineAndCharacterOfPosition(prop.initializer.getStart(source)).line
            const read = readTemplate(prop.initializer.text, start)
            unit.elements = read.elements
            unit.rootTexts = read.rootTexts
            for (const message of read.errors) unit.problems.push({ line: propLine, message: `template does not parse: ${message}` })
          }
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return { path, units }
}

/** Every element of a unit, the host included, depth first. */
export function allElements(unit: AngularUnit): MarkupElement[] {
  const out: MarkupElement[] = []
  const walk = (element: MarkupElement) => {
    out.push(element)
    for (const child of element.children) walk(child)
  }
  if (unit.host) out.push(unit.host)
  for (const element of unit.elements) walk(element)
  return out
}

export interface ClassUse {
  name: string
  line: number
  /** `static` for a `class` attribute; `bound` for `[class.x]`, `[ngClass]`, `[class]` and their host forms. */
  how: 'static' | 'bound'
}

/** A class token: no white space, and not an expression fragment. */
const CLASS_TOKEN = /^[A-Za-z0-9_:[\]\-./%!()#,&>~+*=']+$/

/** Every class name an element writes. A bound list's literals are split on white space. */
export function classesOf(element: MarkupElement): ClassUse[] {
  const out: ClassUse[] = []
  for (const name of (element.attrs.class ?? '').split(/\s+/).filter(Boolean)) {
    out.push({ name, line: element.attrLines.class ?? element.line, how: 'static' })
  }
  for (const binding of element.bindings) {
    if (binding.kind === 'class') {
      out.push({ name: binding.name, line: binding.line, how: 'bound' })
    } else if (binding.kind === 'property' && (binding.name === 'ngClass' || binding.name === 'class' || binding.name === 'className')) {
      for (const literal of [...binding.literals, ...(binding.pieces ?? [])]) {
        for (const name of literal.split(/\s+/).filter((token) => token && CLASS_TOKEN.test(token))) {
          out.push({ name, line: binding.line, how: 'bound' })
        }
      }
    }
  }
  return out
}

export interface AttributeUse {
  name: string
  /** Each literal value the markup can give it; empty when the value is computed. */
  values: string[]
  line: number
  how: 'static' | 'bound'
}

/** Every attribute an element writes: static, `[attr.x]`, and a host object's. */
export function attributesOf(element: MarkupElement): AttributeUse[] {
  const out: AttributeUse[] = []
  for (const [name, value] of Object.entries(element.attrs)) {
    out.push({ name, values: [value], line: element.attrLines[name] ?? element.line, how: 'static' })
  }
  for (const binding of element.bindings) {
    // An interpolated attribute (`title="Close {{ name }}"`) has no whole literal value.
    if (binding.kind === 'attribute') out.push({ name: binding.name, values: binding.pieces ? [] : binding.literals, line: binding.line, how: 'bound' })
  }
  return out
}
