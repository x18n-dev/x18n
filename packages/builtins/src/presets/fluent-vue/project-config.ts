import type { Host } from '@x18n/core'
import type { Node, ObjectExpression, Program } from 'oxc-parser'
import { loadParser } from '../../scanners/shared/js'

/** The locales of the fluent-vue root bundles, when the static project scan can prove them. */
export interface FluentVueRootBundles {
  /** Root bundle locales, or undefined when no configuration was found or it cannot be read statically. */
  readonly locales: ReadonlySet<string> | undefined
}

const unknownRootBundles: FluentVueRootBundles = {
  locales: undefined,
}

const sourceExtensions = [
  'js',
  'mjs',
  'cjs',
  'ts',
  'mts',
  'cts',
  'jsx',
  'tsx',
]

const ignoredDirectories = [
  '**/node_modules/**',
  '**/.git/**',
  '**/dist/**',
  '**/build/**',
  '**/coverage/**',
  '**/.nuxt/**',
  '**/.output/**',
  '**/.next/**',
  '**/.svelte-kit/**',
  '**/*.d.ts',
  '**/*.min.js',
]

function unwrapNode(node: Node): Node {
  let current = node
  while (current.type === 'TSAsExpression' || current.type === 'TSSatisfiesExpression' || current.type === 'TSNonNullExpression' || current.type === 'ParenthesizedExpression') {
    if (!('expression' in current))
      break
    current = current.expression
  }
  return current
}

function propertyKey(property: Node): string | undefined {
  if (property.type !== 'Property' || property.computed)
    return undefined
  const key = property.key
  if (key.type === 'Identifier')
    return key.name
  if (key.type === 'Literal' && typeof key.value === 'string')
    return key.value
  return undefined
}

function memberPropertyName(node: Node): string | undefined {
  if (node.type !== 'MemberExpression')
    return undefined
  if (node.property.type === 'Identifier')
    return node.property.name
  return node.property.type === 'Literal' && typeof node.property.value === 'string'
    ? node.property.value
    : undefined
}

function stringLiteral(node: Node): string | undefined {
  const value = unwrapNode(node)
  if (value.type === 'Literal' && typeof value.value === 'string')
    return value.value
  if (value.type === 'TemplateLiteral' && value.expressions.length === 0 && value.quasis.length === 1)
    return value.quasis[0]?.value.cooked ?? undefined
  return undefined
}

function walkAst(value: unknown, visit: (node: Node) => void): void {
  if (Array.isArray(value)) {
    for (const item of value)
      walkAst(item, visit)
    return
  }
  if (!value || typeof value !== 'object' || typeof (value as { readonly type?: unknown }).type !== 'string')
    return
  const node = value as Node
  visit(node)
  for (const [key, child] of Object.entries(node)) {
    if (key === 'loc' || key === 'range' || key === 'start' || key === 'end' || key === 'type')
      continue
    walkAst(child, visit)
  }
}

interface ModuleFacts {
  readonly createFluentVueNames: Set<string>
  readonly fluentBundleNames: Set<string>
  readonly bindings: Map<string, Node>
  readonly ambiguous: Set<string>
}

function collectModuleFacts(program: Program): ModuleFacts {
  const createFluentVueNames = new Set<string>(['createFluentVue'])
  const fluentBundleNames = new Set<string>(['FluentBundle'])
  const bindings = new Map<string, Node>()
  const ambiguous = new Set<string>()
  for (const statement of program.body) {
    if (statement.type !== 'ImportDeclaration'
      || statement.source.type !== 'Literal'
      || typeof statement.source.value !== 'string') {
      continue
    }
    const source = statement.source.value
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier')
        continue
      const imported = specifier.imported.type === 'Identifier'
        ? specifier.imported.name
        : specifier.imported.type === 'Literal' && typeof specifier.imported.value === 'string'
          ? specifier.imported.value
          : undefined
      if (source === 'fluent-vue' && imported === 'createFluentVue')
        createFluentVueNames.add(specifier.local.name)
      if (source === '@fluent/bundle' && imported === 'FluentBundle')
        fluentBundleNames.add(specifier.local.name)
    }
  }
  walkAst(program, (node) => {
    if (node.type !== 'VariableDeclarator' || node.id.type !== 'Identifier' || !node.init)
      return
    const name = node.id.name
    if (bindings.has(name)) {
      ambiguous.add(name)
      bindings.delete(name)
      return
    }
    if (!ambiguous.has(name))
      bindings.set(name, node.init)
  })
  return {
    createFluentVueNames,
    fluentBundleNames,
    bindings,
    ambiguous,
  }
}

interface EvaluationContext {
  readonly facts: ModuleFacts
  readonly visiting: Set<string>
}

type Evaluator<T> = (node: Node, ctx: EvaluationContext) => T | undefined

function bindingValue(name: string, ctx: EvaluationContext): Node | undefined {
  if (ctx.facts.ambiguous.has(name) || ctx.visiting.has(name))
    return undefined
  return ctx.facts.bindings.get(name)
}

function lookupObjectProperty(object: ObjectExpression, name: string): { readonly found: boolean, readonly value?: Node | undefined, readonly ambiguous: boolean } {
  let found = false
  let value: Node | undefined
  for (const property of object.properties) {
    if (property.type !== 'Property' || property.computed)
      return { found: false, ambiguous: true }
    if (propertyKey(property) !== name)
      continue
    if (found)
      return { found: true, ambiguous: true }
    found = true
    value = property.value
  }
  return { found, ambiguous: false, value }
}

function evaluateBinding<T>(node: Node, ctx: EvaluationContext, evaluate: Evaluator<T>): T | undefined {
  const value = unwrapNode(node)
  if (value.type !== 'Identifier')
    return undefined
  const binding = bindingValue(value.name, ctx)
  if (!binding)
    return undefined
  ctx.visiting.add(value.name)
  const result = evaluate(binding, ctx)
  ctx.visiting.delete(value.name)
  return result
}

function evaluateObject(node: Node, ctx: EvaluationContext): ObjectExpression | undefined {
  const value = unwrapNode(node)
  if (value.type === 'ObjectExpression')
    return value
  return evaluateBinding(value, ctx, evaluateObject)
}

function evaluateMember<T>(node: Extract<Node, { type: 'MemberExpression' }>, ctx: EvaluationContext, evaluate: Evaluator<T>): T | undefined {
  if (node.computed)
    return undefined
  const property = memberPropertyName(node)
  if (property === undefined)
    return undefined
  const object = evaluateObject(node.object, ctx)
  if (!object)
    return undefined
  const lookup = lookupObjectProperty(object, property)
  if (lookup.ambiguous || !lookup.found || !lookup.value)
    return undefined
  return evaluate(lookup.value, ctx)
}

function evaluateString(node: Node, ctx: EvaluationContext): string | undefined {
  const value = unwrapNode(node)
  const literal = stringLiteral(value)
  if (literal !== undefined)
    return literal
  if (value.type === 'MemberExpression')
    return evaluateMember(value, ctx, evaluateString)
  if (value.type === 'BinaryExpression' && value.operator === '+') {
    const left = evaluateString(value.left, ctx)
    const right = evaluateString(value.right, ctx)
    return left === undefined || right === undefined
      ? undefined
      : `${left}${right}`
  }
  return evaluateBinding(value, ctx, evaluateString)
}

function evaluateStringsArray(elements: readonly (Node | null)[], ctx: EvaluationContext): readonly string[] | undefined {
  const out: string[] = []
  for (const element of elements) {
    if (!element)
      return undefined
    if (element.type === 'SpreadElement') {
      const spread = evaluateStringArray(element.argument, ctx)
      if (!spread)
        return undefined
      out.push(...spread)
      continue
    }
    const item = evaluateString(element, ctx)
    if (item === undefined)
      return undefined
    out.push(item)
  }
  return out
}

function evaluateStringArray(node: Node, ctx: EvaluationContext): readonly string[] | undefined {
  const value = unwrapNode(node)
  if (value.type === 'ArrayExpression')
    return evaluateStringsArray(value.elements, ctx)
  if (value.type === 'MemberExpression')
    return evaluateMember(value, ctx, evaluateStringArray)
  const binding = evaluateBinding(value, ctx, evaluateStringArray)
  if (binding !== undefined)
    return binding
  const item = evaluateString(value, ctx)
  return item === undefined
    ? undefined
    : [item]
}

function calleeName(node: Node): string | undefined {
  const value = unwrapNode(node)
  if (value.type === 'Identifier')
    return value.name
  if (value.type === 'MemberExpression')
    return memberPropertyName(value)
  return undefined
}

function evaluateBundle(node: Node, ctx: EvaluationContext): readonly string[] | undefined {
  const value = unwrapNode(node)
  if (value.type === 'NewExpression') {
    const name = calleeName(value.callee)
    if (name === undefined || !ctx.facts.fluentBundleNames.has(name))
      return undefined
    const first = value.arguments[0] as Node | undefined
    return first
      ? evaluateStringArray(first, ctx)
      : undefined
  }
  if (value.type === 'MemberExpression')
    return evaluateMember(value, ctx, evaluateBundle)
  return evaluateBinding(value, ctx, evaluateBundle)
}

function evaluateObjectBundleValues(object: ObjectExpression, ctx: EvaluationContext): readonly string[] | undefined {
  const out: string[] = []
  for (const property of object.properties) {
    if (property.type === 'SpreadElement') {
      const spread = evaluateBundleIterable(property.argument, ctx)
      if (!spread)
        return undefined
      out.push(...spread)
      continue
    }
    if (property.type !== 'Property' || property.computed || property.kind !== 'init' || property.method)
      return undefined
    const locales = evaluateBundle(property.value, ctx)
    if (!locales)
      return undefined
    out.push(...locales)
  }
  return out
}

function evaluateBundleArray(elements: readonly (Node | null)[], ctx: EvaluationContext): readonly string[] | undefined {
  const out: string[] = []
  for (const element of elements) {
    if (!element)
      return undefined
    if (element.type === 'SpreadElement') {
      const spread = evaluateBundleIterable(element.argument, ctx)
      if (!spread)
        return undefined
      out.push(...spread)
      continue
    }
    const locales = evaluateBundle(element, ctx)
    if (!locales)
      return undefined
    out.push(...locales)
  }
  return out
}

function evaluateObjectValuesCall(node: Extract<Node, { type: 'CallExpression' }>, ctx: EvaluationContext): readonly string[] | undefined {
  if (node.arguments.length !== 1)
    return undefined
  const callee = node.callee
  if (callee.type !== 'MemberExpression' || memberPropertyName(callee) !== 'values')
    return undefined
  const target = callee.object
  if (target.type !== 'Identifier' || target.name !== 'Object')
    return undefined
  const argument = node.arguments[0] as Node | undefined
  if (!argument)
    return undefined
  const object = evaluateObject(argument, ctx)
  return object
    ? evaluateObjectBundleValues(object, ctx)
    : undefined
}

function evaluateBundleIterable(node: Node, ctx: EvaluationContext): readonly string[] | undefined {
  const value = unwrapNode(node)
  if (value.type === 'ArrayExpression')
    return evaluateBundleArray(value.elements, ctx)
  if (value.type === 'ObjectExpression')
    return evaluateObjectBundleValues(value, ctx)
  if (value.type === 'CallExpression')
    return evaluateObjectValuesCall(value, ctx)
  if (value.type === 'MemberExpression')
    return evaluateMember(value, ctx, evaluateBundleIterable)
  return evaluateBinding(value, ctx, evaluateBundleIterable)
}

function callName(callee: Node, names: ReadonlySet<string>): boolean {
  const value = unwrapNode(callee)
  if (value.type === 'Identifier')
    return names.has(value.name)
  if (value.type === 'MemberExpression') {
    const property = memberPropertyName(value)
    return property !== undefined && names.has(property)
  }
  return false
}

function evaluateCreateCall(node: Extract<Node, { type: 'CallExpression' }>, ctx: EvaluationContext): readonly string[] | undefined {
  const first = node.arguments[0] as Node | undefined
  if (!first)
    return undefined
  const options = evaluateObject(first, ctx)
  if (!options)
    return undefined
  const bundles = lookupObjectProperty(options, 'bundles')
  if (bundles.ambiguous || !bundles.found || !bundles.value)
    return undefined
  return evaluateBundleIterable(bundles.value, ctx)
}

function evaluateBundlesAssignment(node: Extract<Node, { type: 'AssignmentExpression' }>, ctx: EvaluationContext): readonly string[] | undefined {
  if (node.operator !== '=')
    return undefined
  const left = unwrapNode(node.left)
  if (left.type !== 'MemberExpression' || memberPropertyName(left) !== 'bundles')
    return undefined
  return evaluateBundleIterable(node.right, ctx)
}

function scanModule(program: Program): { readonly found: boolean, readonly locales: ReadonlySet<string> | undefined } {
  const facts = collectModuleFacts(program)
  const ctx: EvaluationContext = {
    facts,
    visiting: new Set(),
  }
  let found = false
  let complete = true
  const locales = new Set<string>()
  walkAst(program, (node) => {
    if (node.type === 'CallExpression' && callName(node.callee, facts.createFluentVueNames)) {
      found = true
      const result = evaluateCreateCall(node, ctx)
      if (!result) {
        complete = false
        return
      }
      for (const locale of result)
        locales.add(locale)
      return
    }
    if (node.type !== 'AssignmentExpression')
      return
    const result = evaluateBundlesAssignment(node, ctx)
    if (result === undefined) {
      if (node.left.type === 'MemberExpression' && memberPropertyName(node.left) === 'bundles') {
        found = true
        complete = false
      }
      return
    }
    found = true
    for (const locale of result)
      locales.add(locale)
  })
  return {
    found,
    locales: complete
      ? locales
      : undefined,
  }
}

/** Reads fluent-vue root bundle locales from the project's source configuration. */
export async function loadFluentVueRootBundles(host: Host): Promise<FluentVueRootBundles> {
  const paths = await host.glob(sourceExtensions.map(extension => `**/*.${extension}`), {
    ignore: ignoredDirectories,
    gitignore: true,
  })
  if (paths.length === 0)
    return unknownRootBundles
  const parse = await loadParser()
  let found = false
  let complete = true
  const locales = new Set<string>()
  for (const path of paths.sort()) {
    const text = await host.readFile(path)
    if (!text || (!text.includes('createFluentVue') && !text.includes('FluentBundle') && !text.includes('.bundles')))
      continue
    const parsed = parse(path, text, {
      sourceType: 'module',
      range: false,
    })
    if (parsed.errors.length > 0) {
      found = true
      complete = false
      continue
    }
    const result = scanModule(parsed.program)
    if (!result.found)
      continue
    found = true
    if (!result.locales) {
      complete = false
      continue
    }
    for (const locale of result.locales)
      locales.add(locale)
  }
  return found && complete
    ? { locales }
    : unknownRootBundles
}

/** True when a block's locale may merge into at least one root bundle, or the root configuration is unknown. */
export function blockMatchesRootBundles(blockLocale: string, rootBundles: FluentVueRootBundles): boolean {
  if (rootBundles.locales === undefined)
    return true
  const locales = blockLocale.split(/[\s+,]/).filter(Boolean)
  return locales.some(locale => rootBundles.locales!.has(locale))
}
