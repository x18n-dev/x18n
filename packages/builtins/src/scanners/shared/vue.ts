import type { AttributeNode, DirectiveNode, ElementNode, TemplateChildNode } from '@vue/compiler-core'
import type { CallSpec, HardString, ScanResult, TextRange, UsageCandidate } from '@x18n/core'
import type { ExpressionSpan, ParseSync, ScanScope } from './js'
import type { BaseParse } from './vue-compiler'
import { createScanScope, isTextAttribute, scanExpressions, scanSource } from './js'
import { parseSfc } from './vue-compiler'
import { isVuetifyKeyAttribute } from './vuetify'

// Raw template AST node types of @vue/compiler-core.
const ELEMENT = 1
const TEXT = 2
const SIMPLE_EXPRESSION = 4
const INTERPOLATION = 5
const ATTRIBUTE = 6

/** `keypath` is the vue-i18n prop for a key, on `<i18n-t>` and on the app's own wrappers of it; `path` on the legacy components. */
function isKeyAttribute(tag: string, name: string): boolean {
  return name === 'keypath' || (name === 'path' && (tag === 'i18n' || tag === 'i18n-d'))
}

/**
 * Whether a template key attribute reads the composer of the component whose template holds it, as `<i18n-t>` does
 * by default (`scope: 'parent'` from the lexical owner). `scope="global"` reads the shared composer instead, and an
 * unreadable scope stays on the shared layer conservatively.
 */
function readsOwnerComposer(element: ElementNode): boolean {
  for (const prop of element.props) {
    if (prop.type === ATTRIBUTE) {
      if (prop.name === 'scope')
        return prop.value?.content.trim() === 'parent'
      continue
    }
    if (prop.name !== 'bind')
      continue
    if (!prop.arg || !('content' in prop.arg))
      return false
    if (prop.arg.content !== 'scope')
      continue
    if (!prop.exp || !('content' in prop.exp))
      return false
    const match = /^\s*(['"`])(global|parent)\1\s*$/.exec(prop.exp.content)
    return match !== null && match[2] === 'parent'
  }
  return true
}

interface Collected {
  usages: UsageCandidate[]
  keySlots: TextRange[]
  hardStrings: HardString[]
}

function merge(into: Collected, result: ScanResult): void {
  if (result.usages.length > 0)
    into.usages.push(...result.usages)
  if (result.keySlots && result.keySlots.length > 0)
    into.keySlots.push(...result.keySlots)
  if (result.hardStrings && result.hardStrings.length > 0)
    into.hardStrings.push(...result.hardStrings)
}

class TemplateScan {
  readonly out: Collected = { usages: [], keySlots: [], hardStrings: [] }
  readonly expressions: ExpressionSpan[] = []

  constructor(
    readonly parse: ParseSync,
    readonly calls: readonly CallSpec[],
    readonly textAttributes: readonly string[] | undefined,
    readonly scope: ScanScope,
    readonly hardStrings: boolean,
  ) {}

  expression(content: string, offset: number): void {
    if (content.trim())
      this.expressions.push({ content, offset })
  }

  /** `:keypath="cond ? 'a' : 'b'"`: the expression is read as the key argument of a translate call. */
  keyExpression(content: string, offset: number, templateOwner: boolean): void {
    const callee = '__x18nKey('
    try {
      const result = scanSource(this.parse, `${callee}${content})`, {
        calls: [
          { callee: '__x18nKey' },
        ],
        offset: offset - callee.length,
        filename: 'template.ts',
        hardStrings: false,
      })
      // The call is synthetic: there is no call in the file to hide.
      merge(this.out, {
        ...result,
        usages: result.usages.map(({ expression: _, ...usage }) => templateOwner
          ? { ...usage, templateOwner: true }
          : usage),
      })
    }
    catch {
      // Not a key expression; leave the node to the other template scanners.
    }
  }

  /** `v-t="'key'"` and `v-t="{ path: 'key' }"`. */
  vt(dir: DirectiveNode): void {
    const exp = dir.exp
    if (!exp || !('content' in exp))
      return
    const offset = exp.loc.start.offset
    const literal = /^\s*(['"`])(.*)\1\s*$/.exec(exp.content) ?? /path\s*:\s*(['"`])(.*?)\1/.exec(exp.content)
    if (!literal)
      return
    const start = offset + exp.content.indexOf(literal[2]!, literal.index)
    const range = { start, end: start + literal[2]!.length }
    this.out.usages.push({
      raw: literal[2]!,
      range,
      kind: 'call',
      dynamic: false,
    })
    this.out.keySlots.push(range)
  }

  attribute(element: ElementNode, prop: AttributeNode | DirectiveNode): void {
    if (prop.type === ATTRIBUTE) {
      const value = prop.value
      if (!value)
        return
      const range = { start: value.loc.start.offset + 1, end: value.loc.end.offset - 1 }
      const keyAttribute = isKeyAttribute(element.tag, prop.name)
      if (keyAttribute || isVuetifyKeyAttribute(element.tag, prop.name)) {
        this.out.usages.push({
          raw: value.content,
          range,
          kind: 'call',
          dynamic: false,
          ...keyAttribute && readsOwnerComposer(element)
            ? { templateOwner: true }
            : {},
        })
        this.out.keySlots.push(range)
      }
      else if (this.hardStrings && isTextAttribute(prop.name, this.textAttributes) && /\p{L}/u.test(value.content)) {
        this.out.hardStrings.push({
          text: value.content,
          range: { start: prop.loc.start.offset, end: prop.loc.end.offset },
          kind: 'vue-attribute',
          attribute: prop.name,
        })
      }
      return
    }
    if (prop.name === 't') {
      this.vt(prop)
      return
    }
    const exp = prop.exp
    if (exp && 'content' in exp) {
      const isKeyPath = prop.name === 'bind' && prop.arg && 'content' in prop.arg && isKeyAttribute(element.tag, prop.arg.content)
      if (isKeyPath)
        this.keyExpression(exp.content, exp.loc.start.offset, readsOwnerComposer(element))
      else
        this.expression(exp.content, exp.loc.start.offset)
    }
  }

  node(node: TemplateChildNode): void {
    if (node.type === INTERPOLATION && 'content' in node.content)
      this.expression(node.content.content, node.content.loc.start.offset)
    if (this.hardStrings && node.type === TEXT) {
      const text = node.content.trim()
      if (text && /\p{L}/u.test(text)) {
        // `content` condenses whitespace and decodes entities, so its offsets do not match the source.
        const raw = node.loc.source
        const start = node.loc.start.offset + (raw.length - raw.trimStart().length)
        this.out.hardStrings.push({
          text,
          range: { start, end: node.loc.start.offset + raw.trimEnd().length },
          kind: 'vue-template-text',
        })
      }
    }
    if (node.type === ELEMENT) {
      for (const prop of node.props)
        this.attribute(node, prop)
    }
    if ('children' in node) {
      for (const child of node.children) {
        if (typeof child === 'object' && child.type !== SIMPLE_EXPRESSION)
          this.node(child)
      }
    }
  }

  flush(): void {
    if (this.expressions.length > 0) {
      merge(this.out, scanExpressions(this.parse, this.expressions, {
        calls: this.calls,
        filename: 'template.ts',
        scope: this.scope,
      }))
    }
  }
}

export interface VueScanOptions {
  readonly calls: readonly CallSpec[]
  readonly hardStrings?: boolean | undefined
  readonly ignoreCallees?: readonly string[] | undefined
  readonly textAttributes?: readonly string[] | undefined
}

/** Scans a Vue SFC with already loaded parsers, so extraction can resolve a generated call synchronously. */
export function scanVueText(parseJs: ParseSync, baseParse: BaseParse, text: string, options: VueScanOptions): ScanResult {
  const sfc = parseSfc(baseParse, text, { consume: true })
  const hardStrings = options.hardStrings !== false
  // Scripts first, so template expressions see the composer a script declares.
  const scope = createScanScope()
  const template = new TemplateScan(parseJs, options.calls, options.textAttributes, scope, hardStrings)
  for (const script of sfc.scripts) {
    const lang = script.lang ?? 'js'
    merge(template.out, scanSource(parseJs, script.content, {
      calls: options.calls,
      hardStrings,
      ignoreCallees: options.ignoreCallees,
      textAttributes: options.textAttributes,
      offset: script.offset,
      scope,
      filename: `script.${lang === 'tsx' || lang === 'jsx'
        ? lang
        : lang === 'ts'
          ? 'ts'
          : 'js'}`,
    }))
  }
  if (sfc.templateChildren) {
    for (const child of sfc.templateChildren)
      template.node(child)
    template.flush()
  }
  return template.out
}
