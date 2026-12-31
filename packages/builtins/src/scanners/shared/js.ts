import type { ArgSource, CallSpec, HardString, MessageLayer, ParamsSource, ScanResult, TextRange, UsageCandidate } from '@x18n/core'
import type { CallExpression, Comment, JSXElement, JSXOpeningElement, Node, ObjectExpression, Program, TSSignature } from 'oxc-parser'

/** Where a callee name came from: a declared spec, or a factory binding with its namespace and prefix. */
/** A `const` holding a string or object literal; `offset` places its node in the file. */
interface Constant {
  readonly node: Node
  readonly offset: number
}

/**
 * Top-level bindings of one component, shared by the scans of its parts: a Svelte `<script>` and the template
 * expressions that use what it imports and declares.
 */
export interface ScanScope {
  readonly bindings: Map<string, Binding>
  /** String and object constants, with the offset of the scan that declared them. */
  readonly constants: Map<string, Constant>
  /** Local names of store readers (`import { get as read }`) to the names in `CallSpec.unwrap`. */
  readonly readers: Map<string, string>
}

export function createScanScope(): ScanScope {
  return {
    bindings: new Map(),
    constants: new Map(),
    readers: new Map(),
  }
}

/** A store binding as the value it holds: the translate function, no longer a store. */
function storeValue(binding: Binding): Binding {
  return {
    ...binding,
    spec: { ...binding.spec, unwrap: undefined },
  }
}

interface Binding {
  readonly spec: CallSpec
  /** Which layer the usages of this binding read: `file` for a composer that reads its own component's messages. */
  readonly layer: MessageLayer
  /** The literal value of the layer option: `null` when present but unreadable, undefined when omitted. */
  readonly layerOption?: string | null | undefined
  /** Every spec the factory declares: a member such as `t.raw` can answer on its own (`CallSpec.text`). */
  readonly specs?: readonly CallSpec[] | undefined
  readonly namespace?: string | undefined
  readonly keyPrefix?: string | undefined
  /** The factory call passes a namespace the scanner cannot read (`useTranslation(ns)`). */
  readonly unreadableNamespace?: boolean | undefined
  /** The factory call passes a key prefix the scanner cannot read (`useTranslations(namespace)`). */
  readonly unreadableKeyPrefix?: boolean | undefined
}

/** The namespace, key prefix and layer a usage carries. */
interface KeyBase {
  readonly namespace: string | undefined
  readonly keyPrefix: string | undefined
  /** `file` when the call reads the messages of its own file. */
  readonly layer: MessageLayer
  /** The literal value of the layer option: `null` when present but unreadable, undefined when omitted. */
  readonly layerOption?: string | null | undefined
  /** The description written beside the key (`CallSpec.description`). */
  readonly description?: string | undefined
  readonly unreadableNamespace?: boolean | undefined
  readonly unreadableKeyPrefix?: boolean | undefined
}

/** What a call passes besides the key: its params and a default value. */
interface CallDetails {
  readonly callArgs?: readonly TextRange[]
  readonly params?: readonly string[]
  readonly paramValues?: Readonly<Record<string, string>>
  readonly paramsRange?: TextRange
  readonly paramsOptions?: readonly string[]
  readonly defaultValue?: string
  readonly subtree?: boolean
  readonly text?: boolean
}

function paramsSources(params: CallSpec['params']): readonly ParamsSource[] {
  return params === undefined
    ? []
    : 'arg' in params
      ? [params as ParamsSource]
      : params as readonly ParamsSource[]
}

/** A value read from call arguments: an AST node, or the props of a JSX element seen as one object argument. */
type ArgValue = Node | { readonly props: ReadonlyMap<string, Node>, readonly spread?: boolean | undefined }

const textAttributeWords = new Set([
  'title',
  'subtitle',
  'label',
  'text',
  'placeholder',
  'alt',
  'content',
  'description',
  'caption',
  'message',
  'tooltip',
  'hint',
  'summary',
  'heading',
  'headline',
])

/**
 * Markup attributes whose values users read: those whose last word is a text word (`title`, `aria-label`,
 * `confirmText`, `empty-message`), plus `extract.attributes`. Every other attribute holds code: classes,
 * URLs, ids, SVG geometry, attributify utilities.
 */
export function isTextAttribute(name: string, extra: readonly string[] = []): boolean {
  const last = name.replace(/([a-z\d])([A-Z])/g, '$1-$2').toLowerCase().split(/[-_:.]/).at(-1)!
  return textAttributeWords.has(last) || extra.includes(name)
}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string' && 'start' in value
}

function isStringLiteral(node: Node | null | undefined): node is Extract<Node, { type: 'Literal', value: string }> {
  return node?.type === 'Literal' && typeof node.value === 'string'
}

/** Inner range of a quoted literal. */
function innerRange(node: Node): TextRange {
  return { start: node.start + 1, end: node.end - 1 }
}

function unwrap(node: Node): Node {
  let current = node
  while (current.type === 'TSAsExpression' || current.type === 'TSSatisfiesExpression' || current.type === 'TSNonNullExpression' || current.type === 'ParenthesizedExpression' || current.type === 'AwaitExpression' || current.type === 'ChainExpression') {
    current = current.type === 'AwaitExpression'
      ? current.argument
      : current.expression
  }
  return current
}

const skipParam = Symbol('skip-param')
type ParamObjectResult = ObjectExpression | null | undefined | typeof skipParam

/** An object literal argument, also through a JSX expression container (`values={{ n }}`). */
function objectNode(node: Node): ObjectExpression | undefined {
  const value = unwrap(node)
  if (value.type === 'JSXExpressionContainer') {
    const expression = unwrap(value.expression)
    return expression.type === 'ObjectExpression'
      ? expression
      : undefined
  }
  return value.type === 'ObjectExpression'
    ? value
    : undefined
}

/** `undefined`, `null`, `void 0` and an empty JSX expression: an argument written as no value. */
function passesNothing(node: Node): boolean {
  const value = unwrap(node)
  if (value.type === 'JSXExpressionContainer')
    return value.expression.type === 'JSXEmptyExpression' || passesNothing(value.expression)
  return (value.type === 'Identifier' && value.name === 'undefined')
    || (value.type === 'Literal' && value.value === null)
    || (value.type === 'UnaryExpression' && value.operator === 'void')
}

/** `a.b.c` for identifier and member chains, `this.` dropped; undefined for anything else. */
function calleeName(node: Node): string | undefined {
  const target = unwrap(node)
  if (target.type === 'Identifier')
    return target.name
  if (target.type === 'ThisExpression')
    return 'this'
  if (target.type === 'MemberExpression' && !target.computed && target.property.type === 'Identifier') {
    const object = calleeName(target.object)
    if (object === undefined)
      return undefined
    return object === 'this'
      ? target.property.name
      : `${object}.${target.property.name}`
  }
  return undefined
}

function jsxName(node: JSXOpeningElement['name']): string | undefined {
  if (node.type === 'JSXIdentifier')
    return node.name
  if (node.type === 'JSXMemberExpression') {
    const object = node.object.type === 'JSXIdentifier'
      ? node.object.name
      : node.object.type === 'JSXMemberExpression'
        ? jsxName(node.object)
        : undefined
    return object
      ? `${object}.${node.property.name}`
      : undefined
  }
  return undefined
}

function propertyName(node: Node): string | undefined {
  if (node.type === 'Identifier')
    return node.name
  if (isStringLiteral(node))
    return node.value
  return undefined
}

function objectProperty(object: ObjectExpression, name: string): Node | undefined {
  for (const property of object.properties) {
    if (property.type === 'Property' && !property.computed && propertyName(property.key) === name)
      return property.value
  }
  return undefined
}

let astVisitorKeys: Readonly<Record<string, readonly string[]>> | undefined

function visitNodeChild(child: unknown, key: string, cb: (node: Node, key: string) => void): void {
  if (!child || typeof child !== 'object')
    return
  if (Array.isArray(child)) {
    for (let j = 0; j < child.length; j++) {
      const item: unknown = child[j]
      if (isNode(item))
        cb(item, key)
    }
  }
  else if (isNode(child)) {
    cb(child, key)
  }
}

function nodeRecord(node: object): Record<string, unknown> {
  return node as Record<string, unknown>
}

function forEachChild(node: Node, cb: (child: Node, key: string) => void): void {
  const record = nodeRecord(node)
  const keys = astVisitorKeys?.[node.type]
  if (keys) {
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]!
      visitNodeChild(record[key], key, cb)
    }
    return
  }
  for (const key in record) {
    if (key === 'parent' || key === 'type' || key === 'start' || key === 'end')
      continue
    visitNodeChild(record[key], key, cb)
  }
}

function attachCallMeta(
  usage: { -readonly [K in keyof UsageCandidate]: UsageCandidate[K] },
  offset: number,
  expression: TextRange | undefined,
  details: CallDetails | undefined,
): void {
  if (expression)
    usage.callRange = { start: expression.start + offset, end: expression.end + offset }
  if (details?.callArgs !== undefined)
    usage.callArgs = details.callArgs.map(range => ({ start: range.start + offset, end: range.end + offset }))
}

function attachCallDetails(
  usage: { -readonly [K in keyof UsageCandidate]: UsageCandidate[K] },
  offset: number,
  expression: TextRange | undefined,
  details: CallDetails | undefined,
  includeExpression = true,
): UsageCandidate {
  if (expression && includeExpression)
    usage.expression = { start: expression.start + offset, end: expression.end + offset }
  attachCallMeta(usage, offset, expression, details)
  if (!details)
    return usage
  if (details.params !== undefined)
    usage.params = details.params
  if (details.paramValues !== undefined)
    usage.paramValues = details.paramValues
  if (details.paramsRange !== undefined)
    usage.paramsRange = { start: details.paramsRange.start + offset, end: details.paramsRange.end + offset }
  if (details.paramsOptions !== undefined)
    usage.paramsOptions = details.paramsOptions
  if (details.defaultValue !== undefined)
    usage.defaultValue = details.defaultValue
  if (details.subtree)
    usage.subtree = true
  if (details.text !== undefined)
    usage.text = details.text
  return usage
}

function createKeyUsage(
  raw: string,
  range: TextRange,
  dynamic: UsageCandidate['dynamic'],
  base: KeyBase,
  offset: number,
  expression: TextRange | undefined,
  details: CallDetails | undefined,
  includeExpression = true,
): UsageCandidate {
  const usage: { -readonly [K in keyof UsageCandidate]: UsageCandidate[K] } = {
    raw,
    range,
    kind: 'call',
    dynamic,
    namespace: base.namespace,
    keyPrefix: base.keyPrefix,
    layer: base.layer,
    layerOption: base.layerOption,
    unreadableNamespace: base.unreadableNamespace,
    unreadableKeyPrefix: base.unreadableKeyPrefix,
  }
  if (base.description !== undefined)
    usage.description = base.description
  return attachCallDetails(usage, offset, expression, details, includeExpression)
}

interface CompiledCalls {
  /** Several specs may share a callee, for example lingui `t('id')` and `t({ id })`. */
  readonly declared: ReadonlyMap<string, readonly CallSpec[]>
  /** Pre-wrapped bindings for `declared` specs, avoiding per-call `{ spec }` allocations. */
  readonly declaredBindings: ReadonlyMap<string, readonly Binding[]>
  readonly factories: ReadonlyMap<string, readonly CallSpec[]>
  readonly typed: ReadonlyMap<string, CallSpec>
  /** Names in `CallSpec.unwrap` that read a store callee (`get`). */
  readonly readers: ReadonlySet<string>
  /** Fast pre-filter for expression-only scans (never false negatives). */
  readonly mayMatch: (text: string) => boolean
}

const compiledCallsCache = new WeakMap<readonly CallSpec[], CompiledCalls>()
const ignoredCalleesCache = new WeakMap<readonly string[], ReadonlySet<string>>()
const emptySet: ReadonlySet<string> = new Set()
const emptyBindings: readonly Binding[] = []

function getIgnoredCallees(list: readonly string[] | undefined): ReadonlySet<string> {
  if (!list || list.length === 0)
    return emptySet
  let cached = ignoredCalleesCache.get(list)
  if (!cached) {
    cached = new Set(list)
    ignoredCalleesCache.set(list, cached)
  }
  return cached
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** The layer a call reads when it passes no layer option: the spec's own default. */
function defaultLayer(layer: CallSpec['layer']): MessageLayer {
  return layer?.default ?? 'global'
}

const identifierToken = /^[\w$]+$/
const moduleSpecifierLine = /^[ \t]*(?:import|export)[ \t]+(?:type[ \t]+)?(?:\*(?:[ \t]+as[ \t]+[\w$]+)?|\{[^}'"`\r\n]*\}|[\w$]+(?:[ \t]*,[ \t]*(?:\*[ \t]+as[ \t]+[\w$]+|\{[^}'"`\r\n]*\}))?)[ \t]+from[ \t]+['"][^'"\r\n]*['"][ \t]*(?:;[ \t]*)?(?:\/\/.*)?\r?$/
const bareImportLine = /^[ \t]*import[ \t]+['"][^'"\r\n]*['"][ \t]*(?:;[ \t]*)?(?:\/\/.*)?\r?$/

/**
 * Sound pre-filter for hard strings: returns `false` only when `text` provably cannot yield any
 * `js-string`, `js-template`, `jsx-text`, or `jsx-attribute` hard string.
 */
function mayContainHardString(text: string, filename: string): boolean {
  const isJsx = filename.endsWith('.tsx') || filename.endsWith('.jsx')
  if (isJsx && text.includes('<'))
    return true
  if (text.includes('`'))
    return true
  if (!text.includes('\'') && !text.includes('"'))
    return false
  if (text.includes('/*'))
    return true
  let lineStart = 0
  const len = text.length
  while (lineStart < len) {
    let lineEnd = text.indexOf('\n', lineStart)
    if (lineEnd === -1)
      lineEnd = len
    const line = text.slice(lineStart, lineEnd)
    if ((line.includes('\'') || line.includes('"')) && !moduleSpecifierLine.test(line) && !bareImportLine.test(line))
      return true
    lineStart = lineEnd + 1
  }
  return false
}

function mayMatchInScope(compiled: CompiledCalls, text: string, scope: ScanScope | undefined): boolean {
  if (compiled.mayMatch(text))
    return true
  if (!scope || (scope.bindings.size === 0 && scope.readers.size === 0))
    return false
  for (const name of scope.bindings.keys()) {
    if (text.includes(name))
      return true
  }
  for (const name of scope.readers.keys()) {
    if (text.includes(name))
      return true
  }
  return false
}

function compileCalls(calls: readonly CallSpec[]): CompiledCalls {
  let cached = compiledCallsCache.get(calls)
  if (cached)
    return cached
  const declared = new Map<string, CallSpec[]>()
  const declaredBindings = new Map<string, Binding[]>()
  const factories = new Map<string, CallSpec[]>()
  const typed = new Map<string, CallSpec>()
  const readers = new Set<string>()
  const rawNeedles = new Set<string>(['@x18n-key'])
  const identNeedles = new Set<string>()
  const addNeedle = (name: string): void => {
    const dot = name.lastIndexOf('.')
    const part = dot !== -1
      ? name.slice(dot + 1)
      : name
    if (identifierToken.test(part))
      identNeedles.add(part)
    else
      rawNeedles.add(part)
  }
  const addDeclared = (name: string, spec: CallSpec): void => {
    let list = declared.get(name)
    let bindings = declaredBindings.get(name)
    if (!list || !bindings) {
      list = []
      bindings = []
      declared.set(name, list)
      declaredBindings.set(name, bindings)
    }
    list.push(spec)
    bindings.push({
      spec,
      layer: defaultLayer(spec.layer),
    })
    addNeedle(name)
  }
  for (const spec of calls) {
    for (const reader of spec.unwrap ?? []) {
      readers.add(reader)
      addNeedle(reader)
      // `$name` reads a store bound to `name`, whatever the store is called.
      rawNeedles.add('$')
    }
    const names = Array.isArray(spec.callee)
      ? spec.callee
      : [spec.callee]
    for (const name of names) {
      if (spec.factory) {
        let list = factories.get(name)
        if (!list) {
          list = []
          factories.set(name, list)
        }
        list.push(spec)
        addNeedle(name)
      }
      else if (spec.types?.length) {
        for (const type of spec.types) {
          typed.set(type, spec)
          addNeedle(type)
        }
        addDeclared(name, spec)
      }
      else {
        addDeclared(name, spec)
      }
    }
  }
  const parts: string[] = [...rawNeedles].map(escapeRegExp)
  if (identNeedles.size > 0)
    parts.push(`(?<![\\w$])(?:${[...identNeedles].map(escapeRegExp).join('|')})(?![\\w$])`)
  const pattern = new RegExp(parts.join('|'))
  cached = {
    declared,
    declaredBindings,
    factories,
    typed,
    readers,
    mayMatch: text => pattern.test(text),
  }
  compiledCallsCache.set(calls, cached)
  return cached
}

const skipHardStringSubtree = new Set([
  'ImportDeclaration',
  'ExportAllDeclaration',
  'TSInterfaceDeclaration',
  'TSTypeAliasDeclaration',
  'TSTypeAnnotation',
  'TSTypeParameterDeclaration',
  'TSTypeParameterInstantiation',
  'TSLiteralType',
  'TSDeclareFunction',
])

class FileScan {
  readonly usages: UsageCandidate[] = []
  readonly keySlots: TextRange[] = []
  readonly hardStrings: HardString[] = []
  decorators = 0
  readonly frames: (Map<string, Binding> | undefined)[]
  hasBindings = false

  readonly constants: Map<string, Constant>
  readonly readers: Map<string, string>
  readonly declared: ReadonlyMap<string, readonly CallSpec[]>
  readonly declaredBindings: ReadonlyMap<string, readonly Binding[]>
  readonly factories: ReadonlyMap<string, readonly CallSpec[]>
  readonly typed: ReadonlyMap<string, CallSpec>
  /** Members of the file's top-level interfaces and object type aliases, for typed props (`({ t }: Props)`). */
  readonly typeMembers = new Map<string, readonly TSSignature[]>()
  readonly consumed = new Set<number>()
  /** Render-prop functions of factory components (`<Translation>{t => ...}</Translation>`), by start offset. */
  readonly renderProps = new Map<number, Binding>()

  constructor(readonly text: string, public offset: number, compiled: CompiledCalls, readonly collectHardStrings: boolean, readonly ignoredCallees: ReadonlySet<string> = emptySet, readonly textAttributes: readonly string[] = [], scope: ScanScope = createScanScope()) {
    this.declared = compiled.declared
    this.declaredBindings = compiled.declaredBindings
    this.factories = compiled.factories
    this.typed = compiled.typed
    this.frames = [
      scope.bindings,
    ]
    this.hasBindings = scope.bindings.size > 0
    this.constants = scope.constants
    this.readers = scope.readers
    for (const reader of compiled.readers) {
      if (!this.readers.has(reader))
        this.readers.set(reader, reader)
    }
  }

  range(range: TextRange): TextRange {
    return { start: range.start + this.offset, end: range.end + this.offset }
  }

  lookup(name: string): Binding | undefined {
    return this.lookupAll(name)[0]
  }

  lookupAll(name: string): readonly Binding[] {
    if (this.hasBindings) {
      for (let i = this.frames.length - 1; i >= 0; i--) {
        const binding = this.frames[i]?.get(name)
        if (binding)
          return [binding]
      }
    }
    const bindings = this.declaredBindings.get(name)
    if (bindings)
      return bindings
    // `$i18n` reads the store bound to `i18n`, for example `import { _ as i18n }`.
    if (name.length > 1 && name.startsWith('$')) {
      const stores = this.lookupAll(name.slice(1)).filter(binding => binding.spec.unwrap?.length)
      if (stores.length)
        return stores.map(storeValue)
    }
    // `t.rich` from a factory that returns `t.rich`, bound as `t`.
    const dot = name.indexOf('.')
    if (dot > 0) {
      const member = name.slice(dot)
      const root = this.lookup(name.slice(0, dot))
      const returns = root?.specs?.flatMap(spec => spec.returns ?? ['t']) ?? root?.spec.returns ?? []
      if (root && returns.some(ret => ret.endsWith(member))) {
        // The member can answer instead of rendering, even when the function it hangs off renders (`t.raw`).
        const named = root.specs?.find(spec => spec.text === false && (spec.returns ?? []).some(ret => ret.endsWith(member)))
        return [
          named
            ? {
                ...root,
                spec: {
                  ...root.spec,
                  text: false,
                  ...'params' in named
                    ? { params: named.params }
                    : {},
                },
              }
            : root,
        ]
      }
    }
    return emptyBindings
  }

  bind(name: string, binding: Binding): void {
    const idx = this.frames.length - 1
    let frame = this.frames[idx]
    if (!frame) {
      frame = new Map()
      this.frames[idx] = frame
    }
    frame.set(name, binding)
    this.hasBindings = true
  }

  /** ---- Reading arguments ---- */
  stringArg(value: ArgValue | undefined): string | undefined {
    if (!value)
      return undefined
    if ('props' in value)
      return undefined
    const node = unwrap(value)
    if (isStringLiteral(node))
      return node.value
    if (node.type === 'ArrayExpression' && node.elements[0] && isStringLiteral(node.elements[0]))
      return node.elements[0].value
    if (node.type === 'JSXExpressionContainer' && node.expression.type !== 'JSXEmptyExpression')
      return this.stringArg(node.expression)
    if (node.type === 'Identifier') {
      const constant = this.constants.get(node.name)?.node
      return constant && isStringLiteral(constant)
        ? constant.value
        : undefined
    }
    return undefined
  }

  /** A fixed namespace, or the one an argument holds. */
  namespaceArg(args: readonly ArgValue[], source: CallSpec['namespace'], fallback: number): string | undefined {
    if (typeof source === 'string')
      return source
    return source
      ? this.stringArg(this.argValues(args, source, fallback)[0])
      : undefined
  }

  /** The value of the layer option when the call writes it as a string literal or constant, `null` when it cannot be read. */
  layerOptionArg(args: readonly ArgValue[], source: CallSpec['layer']): string | null | undefined {
    if (source?.option === undefined)
      return undefined
    const raw = args[0]
    if (!raw)
      return undefined
    if ('props' in raw)
      return null
    const node = unwrap(raw)
    if (node.type !== 'ObjectExpression')
      return null
    const value = this.argValues(args, { arg: 0, property: source.option }, 0)[0]
    if (value)
      return this.stringArg(value) ?? null
    const dynamic = node.properties.some(property => property.type === 'SpreadElement' || (property.type === 'Property' && property.computed))
    return dynamic ? null : undefined
  }

  /**
   * `file` when the call passes the layer option with one of the values that read the usage's own file, or when it passes no
   * option and the library's layer defaults to its own file. A value that cannot be read stays `global`.
   */
  layerArg(args: readonly ArgValue[], source: CallSpec['layer']): MessageLayer {
    if (source === undefined)
      return 'global'
    const fallback = source.default ?? 'global'
    if (source.option === undefined)
      return fallback
    const layerOption = this.layerOptionArg(args, source)
    if (layerOption === undefined)
      return fallback
    return layerOption !== null && source.file?.includes(layerOption) === true
      ? 'file'
      : 'global'
  }

  /** True when the call passes the source as a value `stringArg` cannot read (`useTranslations(namespace)`). */
  unreadableArg(args: readonly ArgValue[], source: CallSpec['namespace']): boolean {
    if (typeof source !== 'object')
      return false
    const value = this.argValues(args, source, 0)[0]
    // An options object at a positional source is another form of the call (`getTranslations({ locale })`).
    if (value === undefined || 'props' in value || (source.property === undefined && unwrap(value).type === 'ObjectExpression'))
      return false
    return !passesNothing(value) && this.stringArg(value) === undefined
  }

  argValues(args: readonly ArgValue[], source: ArgSource | number | undefined, fallback: number): ArgValue[] {
    const index = typeof source === 'number'
      ? source
      : source?.arg ?? fallback
    const arg = args[index]
    const property = typeof source === 'object'
      ? source.property
      : undefined
    if (!arg || property === undefined) {
      return arg
        ? [arg]
        : []
    }
    return property.split('.').reduce<ArgValue[]>((values, segment) => values.flatMap((value) => {
      if ('props' in value) {
        const prop = value.props.get(segment)
        return prop
          ? [prop]
          : []
      }
      const node = unwrap(value)
      if (node.type === 'JSXExpressionContainer' && node.expression.type === 'ObjectExpression') {
        return segment === '*'
          ? this.allValues(node.expression)
          : [
              objectProperty(node.expression, segment),
            ].filter(isNode)
      }
      if (node.type !== 'ObjectExpression')
        return []
      return segment === '*'
        ? this.allValues(node)
        : [
            objectProperty(node, segment),
          ].filter(isNode)
    }), [arg])
  }

  /** For a key read from a property: the description beside each key value, by the key's node. */
  descriptions(args: readonly ArgValue[], key: CallSpec['key'], name: string): Map<ArgValue, string> {
    const found = new Map<ArgValue, string>()
    if (typeof key !== 'object' || key.property === undefined)
      return found
    const segments = key.property.split('.')
    const last = segments.pop()!
    const holders = segments.length > 0
      ? this.argValues(args, {
          arg: key.arg,
          property: segments.join('.'),
        }, 0)
      : this.argValues(args, key.arg, 0)
    for (const holder of holders) {
      const value = this.argValues([holder], { arg: 0, property: last }, 0)[0]
      const description = this.stringArg(this.argValues([holder], { arg: 0, property: name }, 0)[0])
      if (value && description)
        found.set(value, description)
    }
    return found
  }

  /** The params object at the first params position that holds one; `null` when the call passes none, undefined when it cannot be read. */
  paramObject(args: readonly ArgValue[], source: ParamsSource): ObjectExpression | null | undefined {
    const indices = source.arg
    const count = Array.isArray(indices)
      ? indices.length
      : 1
    for (let i = 0; i < count; i++) {
      const index = Array.isArray(indices)
        ? indices[i]!
        : indices as number
      const value = args[index]
      if (!value)
        continue
      const found = 'props' in value
        ? this.paramObjectFromProps(value, args, index, source)
        : this.paramObjectFromValue(value, args, index, source)
      if (found !== skipParam)
        return found
    }
    return null
  }

  paramObjectFromProps(value: { readonly props: ReadonlyMap<string, Node>, readonly spread?: boolean | undefined }, args: readonly ArgValue[], index: number, source: ParamsSource): ParamObjectResult {
    if (source.property === undefined)
      return undefined
    const holder = this.argValues(args, { arg: index, property: source.property }, index)[0]
    if (!holder) {
      return value.spread === true
        ? undefined
        : null
    }
    if ('props' in holder)
      return undefined
    return objectNode(holder)
  }

  paramObjectFromValue(value: Node, args: readonly ArgValue[], index: number, source: ParamsSource): ParamObjectResult {
    const node = unwrap(value)
    if (node.type === 'Literal' || node.type === 'TemplateLiteral')
      return skipParam
    if (node.type !== 'ObjectExpression')
      return undefined
    if (source.property === undefined)
      return node
    const holder = this.argValues(args, { arg: index, property: source.property }, index)[0]
    // A spread or a computed key can carry the property, so an object this cannot read completely says nothing. A
    // property written out beside them is still the property.
    if (!holder) {
      return this.staticKeys(node) === undefined
        ? undefined
        : skipParam
    }
    if ('props' in holder)
      return undefined
    return objectNode(holder)
  }

  /** The keys of the params object; `[]` when there is none, undefined when unknown. */
  paramNames(args: readonly ArgValue[], source: ParamsSource): string[] | undefined {
    const object = this.paramObject(args, source)
    if (object === undefined)
      return undefined
    return object === null
      ? []
      : this.staticKeys(object)
  }

  /** The static string values of the params object, by name. */
  paramValues(args: readonly ArgValue[], source: ParamsSource): Readonly<Record<string, string>> | undefined {
    const object = this.paramObject(args, source)
    if (object === undefined)
      return undefined
    return object === null
      ? {}
      : this.objectValues(object)
  }

  /**
   * A param's value when the call writes a string literal, or names a same-file
   * string constant. Arrays, JSX and template literals are not param values.
   */
  paramValue(value: ArgValue | undefined): string | undefined {
    if (!value || 'props' in value)
      return undefined
    const node = unwrap(value)
    if (isStringLiteral(node))
      return node.value
    if (node.type === 'Identifier') {
      const constant = this.constants.get(node.name)?.node
      return constant && isStringLiteral(constant)
        ? constant.value
        : undefined
    }
    return undefined
  }

  /** The string-valued properties of an object literal, skipping computed keys and unresolved values. */
  objectValues(object: ObjectExpression): Record<string, string> {
    const out: Record<string, string> = {}
    for (const property of object.properties) {
      if (property.type !== 'Property' || property.computed)
        continue
      const name = propertyName(property.key)
      const text = name === undefined
        ? undefined
        : this.paramValue(property.value)
      if (name !== undefined && text !== undefined)
        out[name] = text
    }
    return out
  }

  /** Property names of an object literal, or undefined with a spread or a computed key. */
  staticKeys(object: ObjectExpression): string[] | undefined {
    const names: string[] = []
    for (const property of object.properties) {
      const name = property.type === 'Property' && !property.computed
        ? propertyName(property.key)
        : undefined
      if (name === undefined)
        return undefined
      names.push(name)
    }
    return names
  }

  /**
   * True when the options object of the call names the option, unless its value is plainly false. A value the scanner cannot
   * read (a variable, an expression) may be true: a key that is kept is safer than one that is deleted.
   */
  optionMayBeTrue(args: readonly ArgValue[], source: ParamsSource, name: string): boolean {
    const indices = source.arg
    const count = Array.isArray(indices)
      ? indices.length
      : 1
    for (let i = 0; i < count; i++) {
      const index = Array.isArray(indices)
        ? indices[i]!
        : indices as number
      const value = args[index]
      const node = value && !('props' in value)
        ? unwrap(value)
        : undefined
      if (node?.type === 'ObjectExpression' && node.properties.some(property => property.type === 'Property'
        && !property.computed
        && propertyName(property.key) === name
        && !(property.value.type === 'Literal'
          ? !property.value.value
          : property.value.type === 'Identifier' && property.value.name === 'undefined'))) {
        return true
      }
    }
    return false
  }

  /** The call takes the subtree under its key: always, or when the option the spec names may be `true`. */
  takesSubtree(args: readonly ArgValue[], spec: CallSpec): boolean {
    const { subtree } = spec
    return typeof subtree === 'object'
      ? paramsSources(spec.params).some(source => this.optionMayBeTrue(args, source, subtree.option))
      : subtree === true
  }

  paramsFromSources(args: readonly ArgValue[], sources: readonly ParamsSource[]): { readonly obj: ObjectExpression | null | undefined, readonly options: readonly string[] } {
    const options = Array.from(new Set(sources.flatMap(source => source.options ?? [])))
    let obj: ObjectExpression | null | undefined
    let unknown = false
    for (const source of sources) {
      const found = this.paramObject(args, source)
      if (found) {
        obj = found
        break
      }
      if (found === undefined)
        unknown = true
    }
    if (!obj)
      obj = unknown ? undefined : null
    return { obj, options }
  }

  callDetails(args: readonly ArgValue[], spec: CallSpec, callArgs?: readonly TextRange[]): CallDetails {
    const out: { -readonly [K in keyof CallDetails]: CallDetails[K] } = {}
    if (callArgs !== undefined)
      out.callArgs = callArgs
    const sources = paramsSources(spec.params)
    if (sources.length > 0) {
      const { obj, options } = this.paramsFromSources(args, sources)
      if (options.length)
        out.paramsOptions = options
      if (obj === null) {
        out.params = []
        out.paramValues = {}
      }
      else if (obj !== undefined) {
        out.paramsRange = { start: obj.start, end: obj.end }
        const names = this.staticKeys(obj)
        if (names)
          out.params = names
        out.paramValues = this.objectValues(obj)
      }
    }
    if (spec.text === false)
      out.text = false
    if (spec.defaultValue) {
      for (const source of spec.defaultValue) {
        const value = this.stringArg(this.argValues(args, source, 0)[0])
        if (value !== undefined) {
          out.defaultValue = value
          break
        }
      }
    }
    if (this.takesSubtree(args, spec))
      out.subtree = true
    return out
  }

  allValues(object: ObjectExpression): Node[] {
    return object.properties.flatMap(p => p.type === 'Property'
      ? [p.value]
      : [])
  }

  /** ---- Usages ---- */
  /** `expression` is the call holding `value`, kept only when the key is the call's own literal. */
  addKey(value: ArgValue, base: KeyBase, expression?: TextRange, details?: CallDetails, includeExpression = true): void {
    if ('props' in value)
      return
    const node = unwrap(value)
    if (isStringLiteral(node)) {
      this.consumed.add(node.start)
      const range: TextRange = { start: node.start + 1 + this.offset, end: node.end - 1 + this.offset }
      this.keySlots.push(range)
      this.usages.push(createKeyUsage(node.value, range, false, base, this.offset, expression, details, includeExpression))
      return
    }
    if (node.type === 'JSXExpressionContainer') {
      if (node.expression.type !== 'JSXEmptyExpression')
        this.addKey(node.expression, base, expression, details, includeExpression)
      return
    }
    if (node.type === 'TemplateLiteral') {
      const first = node.quasis[0]!
      const raw = first.value.cooked ?? first.value.raw
      this.consumed.add(node.start)
      const range: TextRange = { start: node.start + 1 + this.offset, end: node.start + 1 + raw.length + this.offset }
      const dynamic: UsageCandidate['dynamic'] = node.expressions.length === 0
        ? false
        : raw ? 'prefix' : 'unknown'
      this.usages.push(createKeyUsage(raw, range, dynamic, base, this.offset, expression, details, includeExpression))
      return
    }
    if (node.type === 'ConditionalExpression') {
      this.addKey(node.consequent, base, expression, details, false)
      this.addKey(node.alternate, base, expression, details, false)
      return
    }
    if (node.type === 'ArrowFunctionExpression' && node.params[0]?.type === 'Identifier')
      return this.addSelector(node.params[0].name, node.body, base)
    this.addConstantOrUnknown(node, base, expression, details)
  }

  addConstantOrUnknown(node: Node, base: KeyBase, expression?: TextRange, details?: CallDetails): void {
    const constant = this.stringConstant(node)
    if (constant) {
      const range = innerRange(constant.node)
      const usage: { -readonly [K in keyof UsageCandidate]: UsageCandidate[K] } = {
        ...base,
        raw: constant.value,
        range: { start: range.start + constant.offset, end: range.end + constant.offset },
        kind: 'constant',
        dynamic: false,
      }
      attachCallDetails(usage, this.offset, expression, details, false)
      this.usages.push(usage)
      return
    }
    this.addUnknown(node, base, expression, details)
  }

  /**
   * The string literal a constant `name` or `name.prop` holds, with the offset of the scan that declared it: a Svelte
   * template reads constants of the `<script>`.
   */
  stringConstant(node: Node): (Constant & { readonly value: string }) | undefined {
    const root = node.type === 'Identifier'
      ? node
      : node.type === 'MemberExpression' && node.object.type === 'Identifier'
        ? node.object
        : undefined
    const entry = root && this.constants.get(root.name)
    const literal = node.type === 'MemberExpression'
      ? this.memberConstant(node)
      : entry?.node
    return entry && isStringLiteral(literal)
      ? { node: literal, offset: entry.offset, value: literal.value }
      : undefined
  }

  addUnknown(node: Node, base: KeyBase, expression?: TextRange, details?: CallDetails): void {
    if (isStringLiteral(node))
      this.consumed.add(node.start)
    const usage: { -readonly [K in keyof UsageCandidate]: UsageCandidate[K] } = {
      ...base,
      raw: this.text.slice(node.start, node.end),
      range: this.range({ start: node.start, end: node.end }),
      kind: 'call',
      dynamic: 'unknown',
    }
    attachCallMeta(usage, this.offset, expression, details)
    this.usages.push(usage)
  }

  /** i18next `t($ => $.a.b)`. */
  addSelector(param: string, body: Node, base: KeyBase): void {
    const segments: string[] = []
    let node = unwrap(body)
    let end = node.end
    while (node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier') {
      segments.unshift(node.property.name)
      node = unwrap(node.object)
    }
    if (node.type !== 'Identifier' || node.name !== param || segments.length === 0)
      return
    const start = node.end + 1
    end = Math.max(end, start)
    this.usages.push({
      ...base,
      raw: segments.join('.'),
      range: this.range({ start, end }),
      kind: 'selector',
      dynamic: false,
    })
  }

  memberConstant(node: Extract<Node, { type: 'MemberExpression' }>): Node | undefined {
    if (node.computed || node.property.type !== 'Identifier' || node.object.type !== 'Identifier')
      return undefined
    const object = this.constants.get(node.object.name)?.node
    return object && object.type === 'ObjectExpression'
      ? objectProperty(object, node.property.name)
      : undefined
  }

  applyBinding(binding: Binding, args: readonly ArgValue[], expression: TextRange | undefined, multiple: boolean, callArgs?: readonly TextRange[]): void {
    const namespace = this.namespaceArg(args, binding.spec.namespace, 1)
    const keyPrefix = binding.spec.keyPrefix
      ? this.stringArg(this.argValues(args, binding.spec.keyPrefix, 1)[0])
      : undefined
    const base: KeyBase = {
      namespace: namespace ?? binding.namespace,
      layer: binding.layer,
      layerOption: binding.layerOption,
      keyPrefix: keyPrefix ?? binding.keyPrefix,
      unreadableNamespace: binding.unreadableNamespace,
      unreadableKeyPrefix: binding.unreadableKeyPrefix,
    }
    const descriptions = binding.spec.description === undefined
      ? undefined
      : this.descriptions(args, binding.spec.key, binding.spec.description)
    const keyValues = this.argValues(args, binding.spec.key, 0)
    const details = keyValues.length > 0
      ? this.callDetails(args, binding.spec, callArgs)
      : undefined
    for (const value of keyValues) {
      if ('props' in value)
        continue
      // With several specs per callee, only the one whose key position holds a key counts.
      if (multiple && unwrap(value).type === 'ObjectExpression')
        continue
      // Without its prefix argument (`t(getPrefix(), 'title')`) the key would read as another key.
      if (binding.spec.keyPrefix && keyPrefix === undefined) {
        this.addUnknown(unwrap(value), base, expression, details)
      }
      else {
        const description = descriptions?.get(value)
        this.addKey(value, description === undefined
          ? base
          : { ...base, description }, expression, details)
      }
    }
  }

  /** The binding of `get(store)` when `get` reads that store, as the translate function it holds. */
  storeRead(node: Node): Binding | undefined {
    const value = unwrap(node)
    if (value.type !== 'CallExpression' || value.arguments.length !== 1)
      return undefined
    const reader = calleeName(value.callee)
    const read = reader === undefined
      ? undefined
      : this.readers.get(reader)
    const store = calleeName(value.arguments[0]!)
    if (read === undefined || store === undefined)
      return undefined
    const binding = this.lookupAll(store).find(b => !b.spec.factory && b.spec.unwrap?.includes(read))
    return binding && storeValue(binding)
  }

  handleCall(name: string, args: readonly ArgValue[], expression?: TextRange, callArgs?: readonly TextRange[]): boolean {
    const allBindings = this.lookupAll(name)
    if (allBindings.length === 0)
      return false
    let nonFactoryCount = 0
    for (let i = 0; i < allBindings.length; i++) {
      if (!allBindings[i]!.spec.factory)
        nonFactoryCount++
    }
    if (nonFactoryCount === 0)
      return false
    const multiple = nonFactoryCount > 1
    for (let i = 0; i < allBindings.length; i++) {
      const binding = allBindings[i]!
      if (!binding.spec.factory)
        this.applyBinding(binding, args, expression, multiple, callArgs)
    }
    return true
  }

  call(node: CallExpression): void {
    const name = calleeName(node.callee)
    const range = { start: node.start, end: node.end }
    const callArgs = node.arguments.map(argument => ({ start: argument.start, end: argument.end }))
    if (name !== undefined) {
      this.handleCall(name, node.arguments, range, callArgs)
      return
    }
    // `get(_)('key')`
    const store = this.storeRead(node.callee)
    if (store)
      this.applyBinding(store, node.arguments, range, false, callArgs)
  }

  jsxProps(node: JSXOpeningElement): ArgValue {
    const props = new Map<string, Node>()
    let spread = false
    for (const attribute of node.attributes) {
      if (attribute.type === 'JSXSpreadAttribute') {
        spread = true
      }
      else if (attribute.type === 'JSXAttribute' && attribute.value && attribute.name.type === 'JSXIdentifier') {
        props.set(attribute.name.name, attribute.value)
        if (isStringLiteral(attribute.value))
          this.consumed.add(attribute.value.start)
      }
    }
    return {
      props,
      ...spread
        ? { spread: true }
        : {},
    }
  }

  jsx(node: JSXOpeningElement): void {
    const name = jsxName(node.name)
    if (name && this.lookup(name)) {
      this.handleCall(name, [
        this.jsxProps(node),
      ])
    }
  }

  jsxElement(node: JSXElement): void {
    const name = jsxName(node.openingElement.name)
    const specs = name
      ? this.factories.get(name)
      : undefined
    if (!specs)
      return
    const binding = this.pickFactory([
      this.jsxProps(node.openingElement),
    ], specs)
    for (const child of node.children) {
      if (child.type === 'JSXExpressionContainer' && (child.expression.type === 'ArrowFunctionExpression' || child.expression.type === 'FunctionExpression'))
        this.renderProps.set(child.expression.start, binding)
    }
  }

  /** ---- Bindings ---- */
  declarator(id: Node, init: Node | null): void {
    if (!init)
      return
    const value = unwrap(init)
    if (id.type === 'Identifier' && (isStringLiteral(value) || value.type === 'ObjectExpression'))
      this.constants.set(id.name, { node: value, offset: this.offset })
    if (value.type === 'CallExpression') {
      const factory = calleeName(value.callee)
      const specs = factory
        ? this.factories.get(factory)
        : undefined
      if (specs) {
        this.bindFactory(id, value.arguments, specs)
        return
      }
      // `const translate = get(_)`
      const store = this.storeRead(value)
      if (store && id.type === 'Identifier')
        this.bind(id.name, store)
      return
    }
    // `const tt = t`
    if (id.type === 'Identifier' && (value.type === 'Identifier' || value.type === 'MemberExpression')) {
      const name = calleeName(value)
      const binding = name
        ? this.lookup(name)
        : undefined
      if (binding)
        this.bind(id.name, binding)
    }
  }

  /** The first factory spec whose namespace and prefix sources all read, else one passed a source that cannot be read, else the first spec. */
  pickFactory(args: readonly ArgValue[], specs: readonly CallSpec[]): Binding {
    const resolved = specs.map((spec) => {
      const namespace = this.namespaceArg(args, spec.namespace, 0)
      const layer = this.layerArg(args, spec.layer)
      const layerOption = this.layerOptionArg(args, spec.layer)
      const keyPrefix = spec.keyPrefix
        ? this.stringArg(this.argValues(args, spec.keyPrefix, 0)[0])
        : undefined
      const complete = (!spec.namespace || namespace !== undefined) && (!spec.keyPrefix || keyPrefix !== undefined)
      const unreadableNamespace = this.unreadableArg(args, spec.namespace)
      const unreadableKeyPrefix = this.unreadableArg(args, spec.keyPrefix)
      return {
        binding: {
          spec: {
            callee: spec.callee,
            returns: spec.returns,
            params: spec.params,
            defaultValue: spec.defaultValue,
            description: spec.description,
            subtree: spec.subtree,
            text: spec.text,
          },
          specs,
          namespace,
          keyPrefix,
          layer,
          layerOption,
          unreadableNamespace,
          unreadableKeyPrefix,
        },
        complete,
      }
    })
    return (resolved.find(r => r.complete) ?? resolved.find(r => r.binding.unreadableNamespace || r.binding.unreadableKeyPrefix) ?? resolved[0]!).binding
  }

  bindFactory(id: Node, args: readonly ArgValue[], specs: readonly CallSpec[]): void {
    const binding = this.pickFactory(args, specs)
    const returns = [
      ...new Set(specs.flatMap(spec => spec.returns ?? ['t'])),
    ].filter(name => !name.includes('.'))
    if (id.type === 'Identifier') {
      this.bind(id.name, binding)
      return
    }
    if (id.type !== 'ObjectPattern')
      return
    for (const property of id.properties) {
      if (property.type !== 'Property')
        continue
      const key = propertyName(property.key)
      const local = unwrap(property.value)
      // The factory can return functions that answer a question about the key instead of rendering it (`te`, `tm`).
      // A returned name can answer instead of rendering (`te`, `tm`) or count a subtree, so it takes its own spec's
      // answer and keeps the namespace and prefix of the call.
      const named = specs.find(spec => (spec.returns ?? ['t']).includes(key ?? ''))
      const bound = named === undefined
        ? binding
        : {
            ...binding,
            spec: {
              ...binding.spec,
              ...named.text === undefined
                ? {}
                : { text: named.text },
              ...named.subtree === undefined
                ? {}
                : { subtree: named.subtree },
              ...'params' in named
                ? { params: named.params }
                : {},
            },
          }
      if (key && returns.includes(key) && local.type === 'Identifier')
        this.bind(local.name, bound)
      // `const { i18n } = useTranslation()` gives `i18n.t`.
      if (key && local.type === 'Identifier' && this.declared.has(`${key}.t`))
        this.bind(`${local.name}.t`, bound)
    }
  }

  /** Parameters typed as a translate function (`t: TFunction<'ns'>`), also as destructured props. */
  params(params: readonly Node[]): void {
    for (const param of params) {
      const target = param.type === 'TSParameterProperty'
        ? param.parameter
        : param
      const annotation = target.type === 'Identifier' || target.type === 'ObjectPattern'
        ? target.typeAnnotation?.typeAnnotation
        : undefined
      if (!annotation)
        continue
      if (target.type === 'Identifier')
        this.bindTyped(target.name, annotation)
      else if (target.type === 'ObjectPattern')
        this.props(target, annotation)
    }
  }

  /** `({ t }: { t: TFunction<'ns'> })`, or with an interface or type of the file. */
  props(pattern: Extract<Node, { type: 'ObjectPattern' }>, annotation: Node): void {
    const members = annotation.type === 'TSTypeLiteral'
      ? annotation.members
      : annotation.type === 'TSTypeReference' && annotation.typeName.type === 'Identifier'
        ? this.typeMembers.get(annotation.typeName.name) ?? []
        : []
    for (const property of pattern.properties) {
      if (property.type !== 'Property')
        continue
      const local = unwrap(property.value)
      const name = propertyName(property.key)
      const member = members.find(m => m.type === 'TSPropertySignature' && !m.computed && propertyName(m.key) === name)
      const type = member?.type === 'TSPropertySignature'
        ? member.typeAnnotation?.typeAnnotation
        : undefined
      if (local.type === 'Identifier' && type)
        this.bindTyped(local.name, type)
    }
  }

  /** The namespace is the first type argument: `TFunction<'shared'>` or `TFunction<['shared', 'common']>`. */
  bindTyped(name: string, annotation: Node): void {
    if (annotation.type !== 'TSTypeReference' || annotation.typeName.type !== 'Identifier')
      return
    const spec = this.typed.get(annotation.typeName.name)
    if (!spec)
      return
    const arg = annotation.typeArguments?.params[0]
    const first = arg?.type === 'TSTupleType'
      ? arg.elementTypes[0]
      : arg
    const namespace = first?.type === 'TSLiteralType' && isStringLiteral(first.literal)
      ? first.literal.value
      : undefined
    this.bind(name, {
      spec: { ...spec, types: undefined },
      namespace,
      layer: defaultLayer(spec.layer),
    })
  }

  types(program: Program): void {
    for (const statement of program.body) {
      const node = statement.type === 'ExportNamedDeclaration' && statement.declaration
        ? statement.declaration
        : statement
      if (node.type === 'TSInterfaceDeclaration')
        this.typeMembers.set(node.id.name, node.body.body)
      else if (node.type === 'TSTypeAliasDeclaration' && node.typeAnnotation.type === 'TSTypeLiteral')
        this.typeMembers.set(node.id.name, node.typeAnnotation.members)
    }
  }

  importSpecifier(node: Extract<Node, { type: 'ImportSpecifier' }>): void {
    const imported = node.imported.type === 'Identifier'
      ? node.imported.name
      : node.imported.value
    if (imported === node.local.name)
      return
    const spec = this.declared.get(imported)?.[0]
    if (spec) {
      this.bind(node.local.name, {
        spec,
        layer: defaultLayer(spec.layer),
      })
    }
    // `import { get as read } from 'svelte/store'`
    const reader = this.readers.get(imported)
    if (reader !== undefined && imported === reader)
      this.readers.set(node.local.name, reader)
  }

  /** ---- Hard strings ---- */
  hard(text: string, range: TextRange, kind: string, attribute?: string): void {
    if (!this.collectHardStrings || !/\p{L}/u.test(text))
      return
    this.hardStrings.push({
      text,
      range: this.range(range),
      kind,
      ...attribute
        ? { attribute }
        : {},
    })
  }

  ignoredCall(name: string | undefined): boolean {
    return name !== undefined && (name.startsWith('console.') || name === 'require' || this.ignoredCallees.has(name))
  }

  /** ---- Walk ---- */
  walk(node: Node, parent: Node | undefined, parentKey: string): void {
    const type = node.type
    if (type === 'Decorator')
      this.decorators++
    const scoped = type === 'FunctionDeclaration' || type === 'FunctionExpression' || type === 'ArrowFunctionExpression' || type === 'BlockStatement'
    if (scoped)
      this.frames.push(undefined)
    this.visit(node, parent, parentKey)
    this.walkChildren(node, false)
    if (scoped)
      this.frames.pop()
    if (type === 'Decorator')
      this.decorators--
  }

  /** Fast walk for files with no matching i18n calls/markers: collects hard strings only and skips pure-type/import subtrees. */
  walkHardStrings(node: Node, parent: Node | undefined, parentKey: string): void {
    const type = node.type
    if (skipHardStringSubtree.has(type))
      return
    if (type === 'Decorator') {
      this.decorators++
      this.walkChildren(node, true)
      this.decorators--
      return
    }
    if (type === 'JSXText') {
      const text = node.value.trim()
      if (text)
        this.hard(text, { start: node.start + node.value.indexOf(text), end: node.start + node.value.indexOf(text) + text.length }, 'jsx-text')
      return
    }
    if (type === 'Literal') {
      this.literal(node, parent, parentKey)
      return
    }
    if (type === 'TemplateLiteral') {
      this.literal(node, parent, parentKey)
      this.walkChildren(node, true)
      return
    }
    this.walkChildren(node, true)
  }

  walkChildValue(parent: Node, key: string, child: unknown, hardOnly: boolean): void {
    if (!child || typeof child !== 'object')
      return
    if (Array.isArray(child)) {
      for (let j = 0; j < child.length; j++) {
        const item: unknown = child[j]
        if (isNode(item)) {
          if (hardOnly)
            this.walkHardStrings(item, parent, key)
          else
            this.walk(item, parent, key)
        }
      }
    }
    else if (isNode(child)) {
      if (hardOnly)
        this.walkHardStrings(child, parent, key)
      else
        this.walk(child, parent, key)
    }
  }

  walkChildren(node: Node, hardOnly: boolean): void {
    const record = nodeRecord(node)
    const keys = astVisitorKeys?.[node.type]
    if (keys) {
      for (let i = 0; i < keys.length; i++) {
        const key = keys[i]!
        this.walkChildValue(node, key, record[key], hardOnly)
      }
      return
    }
    for (const key in record) {
      if (key === 'parent' || key === 'type' || key === 'start' || key === 'end')
        continue
      this.walkChildValue(node, key, record[key], hardOnly)
    }
  }

  visit(node: Node, parent: Node | undefined, parentKey: string): void {
    switch (node.type) {
      case 'CallExpression':
        this.call(node)
        break
      case 'JSXElement':
        this.jsxElement(node)
        break
      case 'JSXOpeningElement':
        this.jsx(node)
        break
      case 'VariableDeclarator':
        this.declarator(node.id, node.init)
        break
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression': {
        this.params(node.params)
        const binding = this.renderProps.get(node.start)
        if (binding && node.params[0]?.type === 'Identifier')
          this.bind(node.params[0].name, binding)
        break
      }
      case 'ImportSpecifier':
        this.importSpecifier(node)
        break
      case 'JSXText': {
        const text = node.value.trim()
        if (text)
          this.hard(text, { start: node.start + node.value.indexOf(text), end: node.start + node.value.indexOf(text) + text.length }, 'jsx-text')
        break
      }
      case 'Literal':
      case 'TemplateLiteral':
        this.literal(node, parent, parentKey)
        break
    }
  }

  literal(node: Node, parent: Node | undefined, parentKey: string): void {
    if (this.consumed.has(node.start) || !parent)
      return
    if (parent.type === 'JSXAttribute') {
      const name = parent.name.type === 'JSXIdentifier'
        ? parent.name.name
        : ''
      // The range covers the whole attribute, which templates such as `{attr}={t('{key}')}` replace.
      if (isStringLiteral(node) && isTextAttribute(name, this.textAttributes))
        this.hard(node.value, { start: parent.start, end: parent.end }, 'jsx-attribute', name)
      return
    }
    // A tag such as `$localize`, `gql` or `css` already says what the template is.
    const ignoredParent = parent.type === 'TaggedTemplateExpression' || parent.type === 'ImportDeclaration' || parent.type === 'ExportNamedDeclaration' || parent.type === 'ExportAllDeclaration'
      || parent.type === 'TSLiteralType' || parent.type === 'ImportExpression' || parent.type === 'TSExternalModuleReference' || parent.type === 'TSModuleDeclaration'
      || (parent.type === 'Property' && parentKey === 'key') || (parent.type === 'MemberExpression' && parentKey === 'property')
      || parent.type === 'ExpressionStatement' || parent.type === 'BinaryExpression' || parent.type === 'SwitchCase'
      || (parent.type === 'CallExpression' && this.ignoredCall(calleeName(parent.callee)))
      // `template: '<p>Hi</p>'` in a component, or any `template` of a decorator, is markup and not a message.
      || (parent.type === 'Property' && parent.key.type === 'Identifier' && parent.key.name === 'template' && (this.decorators > 0 || this.text.slice(node.start, node.end).includes('<')))
    if (ignoredParent)
      return
    if (isStringLiteral(node))
      this.hard(node.value, { start: node.start, end: node.end }, 'js-string')
    else if (node.type === 'TemplateLiteral')
      this.template(node)
  }

  /** `Hello ${user.name}` becomes `Hello {0}` with the argument `name: user.name`. */
  template(node: Extract<Node, { type: 'TemplateLiteral' }>): void {
    if (!this.collectHardStrings)
      return
    const args = node.expressions.map((expression, i) => {
      const source = this.text.slice(expression.start, expression.end)
      const name = expression.type === 'Identifier'
        ? expression.name
        : expression.type === 'MemberExpression' && expression.property.type === 'Identifier'
          ? expression.property.name
          : `arg${i}`
      return { name, expression: source }
    })
    const text = node.quasis.map((q, i) => `${q.value.cooked ?? q.value.raw}${i < args.length
      ? `{${i}}`
      : ''}`).join('')
    if (/\p{L}/u.test(text)) {
      this.hardStrings.push({
        text,
        range: this.range({ start: node.start, end: node.end }),
        kind: 'js-template',
        args,
      })
    }
  }

  markers(program: Program, comments: readonly Comment[]): void {
    if (comments.length === 0)
      return
    for (const comment of comments) {
      const marker = /@x18n-keys?\b/.exec(comment.value)?.[0]
      if (!marker)
        continue
      const next = this.firstAfter(program, comment.end)
      if (!next)
        continue
      const literals = marker === '@x18n-keys'
        ? this.literalsIn(next)
        : isStringLiteral(next)
          ? [next]
          : []
      for (const literal of literals) {
        if (isStringLiteral(literal)) {
          this.usages.push({
            raw: literal.value,
            range: this.range(innerRange(literal)),
            kind: 'marker',
            dynamic: false,
          })
        }
      }
    }
  }

  firstAfter(root: Node, offset: number): Node | undefined {
    let best: Node | undefined
    const visit = (node: Node): void => {
      if (node.end <= offset || (best && node.start > best.start))
        return
      if (node.start >= offset && (node.type === 'Literal' || node.type === 'ArrayExpression' || node.type === 'ObjectExpression')) {
        if (!best || node.start < best.start)
          best = node
        return
      }
      forEachChild(node, child => visit(child))
    }
    visit(root)
    return best
  }

  literalsIn(node: Node): Node[] {
    if (isStringLiteral(node))
      return [node]
    if (node.type === 'ArrayExpression') {
      return node.elements.flatMap(element => element
        ? this.literalsIn(element)
        : [])
    }
    if (node.type === 'ObjectExpression')
      return this.allValues(node).flatMap(value => this.literalsIn(value))
    return []
  }

  result(): ScanResult {
    return { usages: this.usages, keySlots: this.keySlots, hardStrings: this.hardStrings }
  }
}

export type ParseSync = typeof import('oxc-parser').parseSync
let parser: Promise<ParseSync> | undefined
let cachedParser: ParseSync | undefined
const emptyScanResult: ScanResult = { usages: [], keySlots: [], hardStrings: [] }

/** Loads oxc lazily: native in Node, WASM through the package's browser export. */
export function loadParser(): Promise<ParseSync> {
  parser ??= import('oxc-parser').then((mod) => {
    astVisitorKeys = mod.visitorKeys
    cachedParser = mod.parseSync
    return mod.parseSync
  })
  return parser
}

/** Returns oxc synchronously once `loadParser()` has resolved, without eagerly importing `oxc-parser`. */
export function loadedParser(): ParseSync | undefined {
  return cachedParser
}

export interface ScanSourceOptions {
  readonly calls: readonly CallSpec[]
  /** Offset of `text` in the file, for embedded code such as Vue `<script>`. */
  readonly offset?: number
  readonly hardStrings?: boolean
  /** File name for the parser; picks JS, TS or JSX. */
  readonly filename: string
  /** Parse `text` as one expression (template interpolations). */
  readonly expression?: boolean
  /** Callees whose string arguments are never hard strings (`extract.ignoreCallees`). */
  readonly ignoreCallees?: readonly string[] | undefined
  /** Attributes whose values are text, on top of the built-in ones (`extract.attributes`). */
  readonly textAttributes?: readonly string[] | undefined
  /** Receives the parse, for callers that need more of it than the scan result. */
  readonly onParse?: ((program: Program, comments: readonly Comment[]) => void) | undefined
  /** Bindings shared with other scans of the same file; top-level bindings of this scan are added to it. */
  readonly scope?: ScanScope | undefined
}

export function scanSource(parse: ParseSync, text: string, options: ScanSourceOptions): ScanResult {
  const compiled = compileCalls(options.calls)
  const collectHardStrings = options.hardStrings !== false
  const collectsScope = options.scope !== undefined && !options.expression
  const hasCalls = mayMatchInScope(compiled, text, options.scope)
  if (!hasCalls && !collectsScope && (!collectHardStrings || !mayContainHardString(text, options.filename)))
    return emptyScanResult
  const source = options.expression
    ? `(${text})`
    : text
  const shift = options.expression
    ? -1
    : 0
  const result = parse(options.filename, source, { sourceType: 'module', range: false })
  const scan = new FileScan(source, (options.offset ?? 0) + shift, compiled, collectHardStrings, getIgnoredCallees(options.ignoreCallees), options.textAttributes, options.scope)
  if (!hasCalls && !collectsScope) {
    scan.walkHardStrings(result.program, undefined, '')
  }
  else {
    if (compiled.typed.size > 0)
      scan.types(result.program)
    scan.walk(result.program, undefined, '')
    if (result.comments.length > 0 && source.includes('@x18n-key'))
      scan.markers(result.program, result.comments)
  }
  options.onParse?.(result.program, result.comments)
  return scan.result()
}

export interface ExpressionSpan {
  readonly content: string
  readonly offset: number
}

/**
 * Scans several template expressions (`hardStrings: false`) in a single `oxc-parser` call when possible,
 * falling back to per-expression parsing if any expression is not valid JS (such as `v-for` / `v-slot`).
 */
export function scanExpressions(
  parse: ParseSync,
  expressions: readonly ExpressionSpan[],
  options: {
    readonly calls: readonly CallSpec[]
    readonly filename: string
    /** Bindings the parts of one component share, so a template call sees what its script declares. */
    readonly scope?: ScanScope | undefined
  },
): ScanResult {
  if (expressions.length === 0)
    return emptyScanResult
  const compiled = compileCalls(options.calls)
  const candidates: ExpressionSpan[] = []
  for (const expr of expressions) {
    if (expr.content.trim() && mayMatchInScope(compiled, expr.content, options.scope))
      candidates.push(expr)
  }
  if (candidates.length === 0)
    return emptyScanResult
  if (candidates.length === 1) {
    const only = candidates[0]!
    try {
      return scanSource(parse, only.content, {
        calls: options.calls,
        offset: only.offset,
        filename: options.filename,
        expression: true,
        hardStrings: false,
        scope: options.scope,
      })
    }
    catch {
      return emptyScanResult
    }
  }
  const parts: string[] = []
  const deltas: number[] = []
  let pos = 0
  for (let i = 0; i < candidates.length; i++) {
    const expr = candidates[i]!
    const wrapped = i === 0
      ? `(${expr.content})`
      : `;(${expr.content})`
    const exprStart = i === 0
      ? pos + 1
      : pos + 2
    deltas.push(expr.offset - exprStart)
    parts.push(wrapped)
    pos += wrapped.length
  }
  const batch = parts.join('')
  const parsed = parse(options.filename, batch, { sourceType: 'module', range: false })
  if (parsed.errors.length === 0 && parsed.program.body.length === candidates.length && parsed.comments.length === 0) {
    const scan = new FileScan(batch, 0, compiled, false, undefined, undefined, options.scope)
    for (let i = 0; i < candidates.length; i++) {
      scan.offset = deltas[i]!
      scan.walk(parsed.program.body[i]!, parsed.program, 'body')
    }
    return scan.result()
  }
  const usages: UsageCandidate[] = []
  const keySlots: TextRange[] = []
  for (const expr of candidates) {
    try {
      const res = scanSource(parse, expr.content, {
        calls: options.calls,
        offset: expr.offset,
        filename: options.filename,
        expression: true,
        hardStrings: false,
        scope: options.scope,
      })
      usages.push(...res.usages)
      if (res.keySlots)
        keySlots.push(...res.keySlots)
    }
    catch {
      // A template expression that does not parse gives no usages; the rest of the file still does.
    }
  }
  return { usages, keySlots, hardStrings: [] }
}
