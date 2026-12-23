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

function collectPatternNames(node: Node, names: string[]): void {
  const value = unwrapNode(node)
  if (value.type === 'Identifier') {
    names.push(value.name)
    return
  }
  if (value.type === 'AssignmentPattern') {
    collectPatternNames(value.left, names)
    return
  }
  if (value.type === 'RestElement') {
    collectPatternNames(value.argument, names)
    return
  }
  if (value.type === 'TSParameterProperty') {
    collectPatternNames(value.parameter, names)
    return
  }
  if (value.type === 'ArrayPattern') {
    for (const element of value.elements) {
      if (element)
        collectPatternNames(element, names)
    }
    return
  }
  if (value.type === 'ObjectPattern') {
    for (const property of value.properties) {
      if (property.type === 'RestElement')
        collectPatternNames(property.argument, names)
      else
        collectPatternNames(property.value, names)
    }
  }
}

function patternNames(node: Node): string[] {
  const names: string[] = []
  collectPatternNames(node, names)
  return names
}

function rootIdentifier(node: Node): string | undefined {
  const value = unwrapNode(node)
  if (value.type === 'Identifier')
    return value.name
  if (value.type === 'MemberExpression')
    return rootIdentifier(value.object)
  if (value.type === 'ChainExpression')
    return rootIdentifier(value.expression)
}

function isObjectValuesCall(node: Node): boolean {
  const value = unwrapNode(node)
  if (value.type !== 'MemberExpression' || value.computed || memberPropertyName(value) !== 'values')
    return false
  const object = unwrapNode(value.object)
  return object.type === 'Identifier' && object.name === 'Object'
}

interface ModuleFacts {
  readonly createFluentVueNames: Set<string>
  readonly fluentBundleNames: Set<string>
  readonly bindings: Map<string, Node>
  readonly ambiguous: Set<string>
}

interface ModuleCollector {
  readonly createFluentVueNames: Set<string>
  readonly fluentBundleNames: Set<string>
  readonly bindings: Map<string, Node>
  readonly ambiguous: Set<string>
  readonly declarations: Map<string, number>
  readonly candidates: Set<string>
}

function countDeclaration(collector: ModuleCollector, name: string): void {
  collector.declarations.set(name, (collector.declarations.get(name) ?? 0) + 1)
}

function countPatternDeclarations(collector: ModuleCollector, node: Node): void {
  for (const name of patternNames(node))
    countDeclaration(collector, name)
}

function markCandidate(collector: ModuleCollector, name: string | undefined): void {
  if (name !== undefined && collector.candidates.has(name))
    collector.ambiguous.add(name)
}

function importedName(specifier: Extract<Node, { type: 'ImportSpecifier' }>): string | undefined {
  const imported = specifier.imported
  if (imported.type === 'Identifier')
    return imported.name
  if (imported.type === 'Literal' && typeof imported.value === 'string')
    return imported.value
}

function collectImportBindings(program: Program, collector: ModuleCollector): void {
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
      const imported = importedName(specifier)
      if (source === 'fluent-vue' && imported === 'createFluentVue')
        collector.createFluentVueNames.add(specifier.local.name)
      if (source === '@fluent/bundle' && imported === 'FluentBundle')
        collector.fluentBundleNames.add(specifier.local.name)
    }
  }
}

function addTopLevelDeclaration(declaration: Node, collector: ModuleCollector): void {
  if (declaration.type !== 'VariableDeclaration' || declaration.kind !== 'const')
    return
  for (const declarator of declaration.declarations) {
    if (declarator.id.type !== 'Identifier' || !declarator.init)
      continue
    const name = declarator.id.name
    if (collector.bindings.has(name))
      continue
    collector.bindings.set(name, declarator.init)
    collector.candidates.add(name)
  }
}

function collectTopLevelBindings(program: Program, collector: ModuleCollector): void {
  for (const statement of program.body) {
    if (statement.type === 'VariableDeclaration')
      addTopLevelDeclaration(statement, collector)
    else if (statement.type === 'ExportNamedDeclaration' && statement.declaration)
      addTopLevelDeclaration(statement.declaration, collector)
  }
}

function collectDeclarations(node: Node, collector: ModuleCollector): void {
  switch (node.type) {
    case 'VariableDeclarator':
      countPatternDeclarations(collector, node.id)
      if (node.init) {
        const init = unwrapNode(node.init)
        if (init.type === 'Identifier')
          markCandidate(collector, init.name)
      }
      break
    case 'ImportDeclaration':
      for (const specifier of node.specifiers) {
        const local = specifier.local
        if (local && local.type === 'Identifier')
          countDeclaration(collector, local.name)
      }
      break
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      if ('id' in node && node.id)
        countDeclaration(collector, node.id.name)
      for (const param of node.params)
        countPatternDeclarations(collector, param)
      break
    case 'ClassDeclaration':
    case 'ClassExpression':
      if (node.id)
        countDeclaration(collector, node.id.name)
      break
    case 'CatchClause':
      if (node.param)
        countPatternDeclarations(collector, node.param)
      break
  }
}

function collectBindingMutations(node: Node, collector: ModuleCollector): void {
  if (node.type === 'AssignmentExpression') {
    for (const name of patternNames(node.left))
      markCandidate(collector, name)
    markCandidate(collector, rootIdentifier(node.left))
    const right = unwrapNode(node.right)
    if (right.type === 'Identifier')
      markCandidate(collector, right.name)
    return
  }
  if (node.type === 'UpdateExpression' || (node.type === 'UnaryExpression' && node.operator === 'delete')) {
    markCandidate(collector, rootIdentifier(node.argument))
    return
  }
  if (node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
    if (node.left.type === 'VariableDeclaration')
      return
    for (const name of patternNames(node.left))
      markCandidate(collector, name)
    markCandidate(collector, rootIdentifier(node.left))
    return
  }
  if (node.type === 'TaggedTemplateExpression')
    markCandidate(collector, rootIdentifier(node.tag))
}

function markArgumentCandidates(
  node: Extract<Node, { type: 'CallExpression' | 'NewExpression' }>,
  collector: ModuleCollector,
): void {
  for (const argument of node.arguments)
    markCandidate(collector, rootIdentifier(argument))
}

function collectCallMutations(node: Node, collector: ModuleCollector): void {
  if (node.type === 'CallExpression') {
    const callee = unwrapNode(node.callee)
    if (callee.type === 'Identifier')
      markCandidate(collector, callee.name)
    if (callee.type === 'MemberExpression')
      markCandidate(collector, rootIdentifier(callee.object))
    if (!callName(node.callee, collector.createFluentVueNames) && !isObjectValuesCall(node.callee))
      markArgumentCandidates(node, collector)
    return
  }
  if (node.type === 'NewExpression') {
    const callee = unwrapNode(node.callee)
    if (callee.type === 'Identifier')
      markCandidate(collector, callee.name)
    if (!callName(node.callee, collector.fluentBundleNames))
      markArgumentCandidates(node, collector)
  }
}

function collectModuleFacts(program: Program): ModuleFacts {
  const collector: ModuleCollector = {
    createFluentVueNames: new Set(['createFluentVue']),
    fluentBundleNames: new Set(['FluentBundle']),
    bindings: new Map(),
    ambiguous: new Set(),
    declarations: new Map(),
    candidates: new Set(),
  }
  collectImportBindings(program, collector)
  collectTopLevelBindings(program, collector)
  walkAst(program, (node) => {
    collectDeclarations(node, collector)
    collectBindingMutations(node, collector)
    collectCallMutations(node, collector)
  })
  for (const name of collector.candidates) {
    if ((collector.declarations.get(name) ?? 0) !== 1)
      collector.ambiguous.add(name)
  }
  return {
    createFluentVueNames: collector.createFluentVueNames,
    fluentBundleNames: collector.fluentBundleNames,
    bindings: collector.bindings,
    ambiguous: collector.ambiguous,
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
export async function loadFluentVueRootBundles(
  host: Host,
  options: {
    readonly exclude?: readonly string[] | undefined
    readonly gitignore?: boolean | undefined
  } = {},
): Promise<FluentVueRootBundles> {
  const paths = await host.glob(sourceExtensions.map(extension => `**/*.${extension}`), {
    ignore: [
      ...ignoredDirectories,
      ...(options.exclude ?? []),
    ],
    gitignore: options.gitignore ?? true,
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
