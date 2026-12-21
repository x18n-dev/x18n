import type { Host } from '@x18n/core'
import type { ParseError } from 'jsonc-parser'
import type { Node, ObjectExpression, Program } from 'oxc-parser'
import { parse as parseJsonc } from 'jsonc-parser'
import { loadParser } from '../../scanners/shared/js'

/** One import alias rule, from tsconfig `paths` or Vite `resolve.alias`. */
interface VueAliasRule {
  readonly kind: 'paths' | 'vite'
  readonly pattern: string
  readonly targets: readonly string[]
}

/** Static path resolution data read from tsconfig/jsconfig and Vite config files. */
export interface VueImportConfig {
  readonly aliases: readonly VueAliasRule[]
  readonly baseUrls: readonly string[]
  readonly opaque: boolean
}

export const emptyVueImportConfig: VueImportConfig = {
  aliases: [],
  baseUrls: [],
  opaque: false,
}

export interface VueProjectConfig {
  readonly legacy: boolean
  readonly rootPaths: ReadonlySet<string>
  readonly importConfig: VueImportConfig
  readonly globalComponents: ReadonlyMap<string, string>
  readonly globalRegistryComplete: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function normalizeProjectPath(path: string): string | undefined {
  const parts: string[] = []
  for (const part of path.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.')
      continue
    if (part === '..') {
      if (parts.length === 0)
        return undefined
      parts.pop()
      continue
    }
    parts.push(part)
  }
  return parts.join('/')
}

function directoryOf(path: string): string {
  const slash = path.lastIndexOf('/')
  return slash < 0
    ? ''
    : path.slice(0, slash)
}

function joinProjectPath(...parts: readonly string[]): string | undefined {
  return normalizeProjectPath(parts.join('/'))
}

function pathsPatternMoreSpecific(candidate: string, current: string): boolean {
  const candidateStar = candidate.indexOf('*')
  const currentStar = current.indexOf('*')
  if ((candidateStar < 0) !== (currentStar < 0))
    return candidateStar < 0
  let candidatePrefix = candidateStar
  let currentPrefix = currentStar
  if (candidateStar < 0)
    candidatePrefix = candidate.length
  if (currentStar < 0)
    currentPrefix = current.length
  if (candidatePrefix !== currentPrefix)
    return candidatePrefix > currentPrefix
  return candidate.length > current.length
}

function relativeConfigPath(baseDir: string, raw: string): string | undefined {
  if (raw.startsWith('/') || raw.includes('://') || /^[A-Z]:[\\/]/.test(raw))
    return undefined
  return joinProjectPath(baseDir, raw)
}

function pathsAliasTargets(rule: VueAliasRule, source: string): readonly string[] {
  const star = rule.pattern.indexOf('*')
  if (star < 0) {
    return rule.pattern === source
      ? rule.targets
      : []
  }
  const before = rule.pattern.slice(0, star)
  const after = rule.pattern.slice(star + 1)
  if (!source.startsWith(before) || !source.endsWith(after) || source.length < before.length + after.length)
    return []
  const captured = source.slice(before.length, source.length - after.length)
  return rule.targets.map(target => target.includes('*')
    ? target.replace('*', captured)
    : target)
}

function viteAliasTargets(rule: VueAliasRule, source: string): readonly string[] {
  const find = rule.pattern
  const exact = source === find
  if (!exact && !(source.startsWith(find) && (find.endsWith('/') || source.charAt(find.length) === '/')))
    return []
  const rest = source.slice(find.length)
  return rule.targets.map((target) => {
    if (!rest)
      return target
    if (find.endsWith('/'))
      return `${target}/${rest}`
    return rest.startsWith('/')
      ? `${target}${rest}`
      : `${target}/${rest}`
  })
}

function relativeImportBases(from: string, source: string): string[] {
  const joined = source.startsWith('/')
    ? normalizeProjectPath(source)
    : joinProjectPath(directoryOf(from), source)
  return joined === undefined
    ? []
    : [joined]
}

function aliasImportBases(source: string, config: VueImportConfig): { readonly bases: readonly string[], readonly matched: boolean } {
  const bases: string[] = []
  let matched = false
  let bestPaths: { readonly rule: VueAliasRule, readonly targets: readonly string[] } | undefined
  for (const rule of config.aliases) {
    const targets = rule.kind === 'paths'
      ? pathsAliasTargets(rule, source)
      : viteAliasTargets(rule, source)
    if (targets.length === 0)
      continue
    if (rule.kind === 'paths') {
      if (!bestPaths || pathsPatternMoreSpecific(rule.pattern, bestPaths.rule.pattern))
        bestPaths = { rule, targets }
      continue
    }
    matched = true
    appendAliasBases(bases, targets)
  }
  if (bestPaths) {
    matched = true
    appendAliasBases(bases, bestPaths.targets)
  }
  for (const base of config.baseUrls) {
    const joined = joinProjectPath(base, source)
    if (joined !== undefined) {
      matched = true
      bases.push(joined)
    }
  }
  return {
    bases: [
      ...new Set(bases),
    ],
    matched,
  }
}

function appendAliasBases(bases: string[], targets: readonly string[]): void {
  for (const target of targets) {
    const normalized = normalizeProjectPath(target)
    if (normalized !== undefined)
      bases.push(normalized)
  }
}

/** Candidate project-relative paths an import source can resolve from, before extension and index fallbacks. */
export function importBases(from: string, source: string, config: VueImportConfig): { readonly bases: readonly string[], readonly matched: boolean } {
  const relative = source.startsWith('.') || source.startsWith('/')
  if (config.opaque && !relative)
    return { bases: [], matched: true }
  if (relative) {
    return {
      bases: relativeImportBases(from, source),
      matched: true,
    }
  }
  return aliasImportBases(source, config)
}

interface JsonFile {
  readonly exists: boolean
  readonly value?: Record<string, unknown>
}

async function readJsonObject(host: Host, path: string): Promise<JsonFile> {
  const raw = await host.readFile(path)
  if (raw === undefined)
    return { exists: false }
  const text = raw.charCodeAt(0) === 0xFEFF
    ? raw.slice(1)
    : raw
  const errors: ParseError[] = []
  const value = parseJsonc(text, errors, { allowTrailingComma: true }) as unknown
  if (errors.length > 0 || !isRecord(value))
    return { exists: true }
  return { exists: true, value }
}

async function resolveConfigReference(host: Host, dir: string, ref: string): Promise<string | undefined> {
  const base = joinProjectPath(dir, ref)
  if (base === undefined)
    return undefined
  const candidates = base.endsWith('.json')
    ? [base]
    : [`${base}.json`, `${base}/tsconfig.json`]
  for (const candidate of candidates) {
    if (await host.readFile(candidate) !== undefined)
      return candidate
  }
  return undefined
}

interface TsEffective {
  readonly baseUrl?: string | undefined
  readonly paths: readonly { readonly pattern: string, readonly targets: readonly string[] }[]
  readonly opaque: boolean
}

interface TsPathsSpec {
  readonly paths: readonly { readonly pattern: string, readonly targets: readonly string[] }[]
  readonly opaque: boolean
}

function resolveTsPaths(raw: Record<string, unknown>, baseDir: string): TsPathsSpec {
  const collected: { readonly pattern: string, readonly targets: readonly string[] }[] = []
  for (const [pattern, values] of Object.entries(raw)) {
    if (!Array.isArray(values) || values.some(value => typeof value !== 'string'))
      return { paths: [], opaque: true }
    const first = values.find((value): value is string => typeof value === 'string')
    if (first === undefined)
      continue
    const target = joinProjectPath(baseDir, first)
    if (target === undefined)
      return { paths: [], opaque: true }
    collected.push({
      pattern,
      targets: [target],
    })
  }
  return { paths: collected, opaque: false }
}

function applyTsCompilerOptions(effective: TsEffective, compiler: Record<string, unknown>, dir: string): TsEffective {
  let baseUrl = effective.baseUrl
  let paths = effective.paths
  let opaque = effective.opaque
  if (compiler.baseUrl !== undefined) {
    if (typeof compiler.baseUrl !== 'string') {
      opaque = true
    }
    else {
      const joined = joinProjectPath(dir, compiler.baseUrl)
      if (joined === undefined)
        opaque = true
      else
        baseUrl = joined
    }
  }
  if (compiler.paths !== undefined) {
    if (!isRecord(compiler.paths)) {
      opaque = true
    }
    else {
      const resolved = resolveTsPaths(compiler.paths, baseUrl ?? dir)
      if (resolved.opaque)
        opaque = true
      else
        paths = resolved.paths
    }
  }
  return { baseUrl, paths, opaque }
}

async function loadTsEffective(host: Host, path: string, cache: Map<string, TsEffective>, visiting: Set<string>): Promise<TsEffective> {
  const normalized = normalizeProjectPath(path)
  if (!normalized)
    return { paths: [], opaque: true }
  const cached = cache.get(normalized)
  if (cached)
    return cached
  if (visiting.has(normalized))
    return { paths: [], opaque: true }
  visiting.add(normalized)
  const result = await loadTsFileEffective(host, normalized, cache, visiting)
  visiting.delete(normalized)
  cache.set(normalized, result)
  return result
}

async function loadTsFileEffective(host: Host, normalized: string, cache: Map<string, TsEffective>, visiting: Set<string>): Promise<TsEffective> {
  const file = await readJsonObject(host, normalized)
  if (!file.exists)
    return { paths: [], opaque: false }
  if (!file.value)
    return { paths: [], opaque: true }
  const dir = directoryOf(normalized)
  let effective: TsEffective = { paths: [], opaque: false }
  const extendsValue = file.value.extends
  if (extendsValue !== undefined) {
    const target = typeof extendsValue === 'string'
      ? await resolveConfigReference(host, dir, extendsValue)
      : undefined
    if (!target) {
      effective = { ...effective, opaque: true }
    }
    else {
      const base = await loadTsEffective(host, target, cache, visiting)
      effective = {
        baseUrl: base.baseUrl,
        paths: base.paths,
        opaque: base.opaque,
      }
    }
  }
  const rawCompiler = file.value.compilerOptions
  if (rawCompiler !== undefined && !isRecord(rawCompiler))
    return { ...effective, opaque: true }
  return rawCompiler
    ? applyTsCompilerOptions(effective, rawCompiler, dir)
    : effective
}

interface TsProjectState {
  readonly cache: Map<string, TsEffective>
  readonly seen: Set<string>
  readonly aliases: VueAliasRule[]
  readonly aliasTargets: Map<string, string>
  readonly baseUrls: string[]
  opaque: boolean
}

function applyTsEffective(effective: TsEffective, state: TsProjectState): void {
  if (effective.opaque)
    state.opaque = true
  if (effective.baseUrl !== undefined && !state.baseUrls.includes(effective.baseUrl)) {
    if (state.baseUrls.length > 0)
      state.opaque = true
    else
      state.baseUrls.push(effective.baseUrl)
  }
  for (const entry of effective.paths) {
    const target = entry.targets[0]!
    const existing = state.aliasTargets.get(entry.pattern)
    if (existing !== undefined) {
      if (existing !== target)
        state.opaque = true
      continue
    }
    state.aliasTargets.set(entry.pattern, target)
    state.aliases.push({
      kind: 'paths',
      pattern: entry.pattern,
      targets: [target],
    })
  }
}

async function visitTsConfig(host: Host, path: string, state: TsProjectState): Promise<void> {
  const normalized = normalizeProjectPath(path)
  if (!normalized || state.seen.has(normalized))
    return
  state.seen.add(normalized)
  const file = await readJsonObject(host, normalized)
  if (!file.value) {
    state.opaque = true
    return
  }
  const effective = await loadTsEffective(host, normalized, state.cache, new Set())
  applyTsEffective(effective, state)
  if (file.value.references === undefined)
    return
  if (!Array.isArray(file.value.references)) {
    state.opaque = true
    return
  }
  for (const reference of file.value.references) {
    if (!isRecord(reference) || typeof reference.path !== 'string') {
      state.opaque = true
      continue
    }
    const target = await resolveConfigReference(host, directoryOf(normalized), reference.path)
    if (!target) {
      state.opaque = true
      continue
    }
    await visitTsConfig(host, target, state)
  }
}

async function readTsConfigs(host: Host): Promise<Pick<VueImportConfig, 'aliases' | 'baseUrls' | 'opaque'>> {
  const root = await host.readFile('tsconfig.json') !== undefined
    ? 'tsconfig.json'
    : await host.readFile('jsconfig.json') !== undefined
      ? 'jsconfig.json'
      : undefined
  if (!root)
    return { aliases: [], baseUrls: [], opaque: false }
  const state: TsProjectState = {
    cache: new Map(),
    seen: new Set(),
    aliases: [],
    aliasTargets: new Map(),
    baseUrls: [],
    opaque: false,
  }
  await visitTsConfig(host, root, state)
  return {
    aliases: state.aliases,
    baseUrls: state.baseUrls,
    opaque: state.opaque,
  }
}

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

interface PropertyLookup {
  readonly found: boolean
  readonly ambiguous: boolean
  readonly value?: Node | undefined
}

function lookupProperty(object: ObjectExpression, name: string): PropertyLookup {
  let value: Node | undefined
  let count = 0
  for (const property of object.properties) {
    if (property.type !== 'Property' || property.computed)
      return { found: false, ambiguous: true }
    const key = propertyKey(property)
    if (key === undefined)
      return { found: false, ambiguous: true }
    if (key === name) {
      value = property.value
      count++
    }
  }
  if (count === 0)
    return { found: false, ambiguous: false }
  if (count > 1)
    return { found: true, ambiguous: true }
  return { found: true, ambiguous: false, value }
}

function stringLiteral(node: Node): string | undefined {
  const value = unwrapNode(node)
  return value.type === 'Literal' && typeof value.value === 'string'
    ? value.value
    : undefined
}

function isImportMetaUrl(node: Node): boolean {
  const value = unwrapNode(node)
  if (value.type !== 'MemberExpression' || memberPropertyName(value) !== 'url')
    return false
  const object = value.object
  if (object.type !== 'MetaProperty')
    return false
  return object.meta.type === 'Identifier'
    && object.meta.name === 'import'
    && object.property.type === 'Identifier'
    && object.property.name === 'meta'
}

function pathHelperName(callee: Node): string | undefined {
  if (callee.type === 'Identifier') {
    return callee.name === 'fileURLToPath'
      ? 'fileURLToPath'
      : undefined
  }
  if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier')
    return undefined
  const property = memberPropertyName(callee)
  if (callee.object.name === 'path' && (property === 'resolve' || property === 'join' || property === 'fileURLToPath'))
    return property
  if (callee.object.name === 'url' && property === 'fileURLToPath')
    return property
  return undefined
}

function evalFileUrlToPath(args: readonly Node[], baseDir: string): string | undefined {
  const first = args[0]
  if (!first)
    return undefined
  const value = unwrapNode(first)
  if (value.type !== 'NewExpression' || value.callee.type !== 'Identifier' || value.callee.name !== 'URL')
    return undefined
  const pathArg = value.arguments[0] as Node | undefined
  const baseArg = value.arguments[1] as Node | undefined
  const raw = pathArg
    ? stringLiteral(pathArg)
    : undefined
  if (raw === undefined || !baseArg || !isImportMetaUrl(baseArg))
    return undefined
  return relativeConfigPath(baseDir, raw)
}

function evalPathCall(call: Extract<Node, { type: 'CallExpression' }>, baseDir: string): string | undefined {
  const name = pathHelperName(call.callee)
  if (!name)
    return undefined
  const args = call.arguments as readonly Node[]
  if (name === 'fileURLToPath')
    return evalFileUrlToPath(args, baseDir)
  const segments: string[] = []
  let fromDir = false
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!
    const value = unwrapNode(arg)
    if (index === 0 && value.type === 'Identifier' && value.name === '__dirname') {
      fromDir = true
      continue
    }
    const segment = stringLiteral(value)
    if (segment === undefined || segment.startsWith('/') || /^[A-Z]:[\\/]/.test(segment))
      return undefined
    segments.push(segment)
  }
  return joinProjectPath(fromDir
    ? baseDir
    : '', ...segments)
}

function evalPathNode(node: Node, baseDir: string): string | undefined {
  const value = unwrapNode(node)
  if (value.type === 'Literal') {
    return typeof value.value === 'string'
      ? relativeConfigPath(baseDir, value.value)
      : undefined
  }
  if (value.type === 'CallExpression')
    return evalPathCall(value, baseDir)
  return undefined
}

function configNode(node: Node): ObjectExpression | undefined {
  const value = unwrapNode(node)
  if (value.type === 'ObjectExpression')
    return value
  if (value.type === 'CallExpression') {
    const calleeName = value.callee.type === 'Identifier'
      ? value.callee.name
      : memberPropertyName(value.callee)
    if (calleeName !== 'defineConfig')
      return undefined
    const first = value.arguments[0] as Node | undefined
    return first
      ? configNode(first)
      : undefined
  }
  if (value.type === 'ArrowFunctionExpression' || value.type === 'FunctionExpression') {
    const body = value.body
      ? unwrapNode(value.body)
      : undefined
    if (body?.type === 'ObjectExpression')
      return body
    if (body?.type === 'BlockStatement') {
      const statements = body.body
      const returns = statements.filter(statement => statement.type === 'ReturnStatement' && statement.argument)
      if (returns.length === 1 && statements.slice(0, -1).every(statement => statement.type === 'VariableDeclaration')) {
        const last = statements.at(-1)
        return last?.type === 'ReturnStatement' && last.argument
          ? configNode(last.argument)
          : undefined
      }
    }
  }
  return undefined
}

function configObjectOf(program: Program): ObjectExpression | undefined {
  let exported: Node | undefined
  for (const statement of program.body) {
    if (statement.type === 'ExportDefaultDeclaration') {
      if (exported)
        return undefined
      exported = statement.declaration
      continue
    }
    if (statement.type === 'TSExportAssignment') {
      if (exported)
        return undefined
      exported = statement.expression
      continue
    }
    if (statement.type !== 'ExpressionStatement')
      continue
    const expression = statement.expression
    if (expression.type !== 'AssignmentExpression' || expression.operator !== '=' || expression.left.type !== 'MemberExpression')
      continue
    const property = memberPropertyName(expression.left)
    const object = expression.left.object
    const isModuleExports = property === 'exports' && object.type === 'Identifier' && object.name === 'module'
    const isExportsDefault = property === 'default' && object.type === 'Identifier' && object.name === 'exports'
    if (!isModuleExports && !isExportsDefault)
      continue
    if (exported)
      return undefined
    exported = expression.right
  }
  return exported
    ? configNode(exported)
    : undefined
}

function collectViteAliasObject(alias: ObjectExpression, baseDir: string, aliases: VueAliasRule[]): boolean {
  const seen = new Set<string>()
  for (const property of alias.properties) {
    if (property.type !== 'Property' || property.computed)
      return false
    const key = propertyKey(property)
    if (key === undefined || seen.has(key))
      return false
    seen.add(key)
    const target = evalPathNode(property.value, baseDir)
    if (target === undefined)
      return false
    aliases.push({
      kind: 'vite',
      pattern: key,
      targets: [target],
    })
  }
  return true
}

function collectViteAliasArray(alias: Extract<Node, { type: 'ArrayExpression' }>, baseDir: string, aliases: VueAliasRule[]): boolean {
  for (const element of alias.elements) {
    if (!element)
      return false
    const item = unwrapNode(element)
    if (item.type !== 'ObjectExpression')
      return false
    for (const property of item.properties) {
      if (property.type !== 'Property' || property.computed)
        return false
      const key = propertyKey(property)
      if (key !== 'find' && key !== 'replacement')
        return false
    }
    const find = lookupProperty(item, 'find')
    const replacement = lookupProperty(item, 'replacement')
    if (find.ambiguous || replacement.ambiguous || !find.value || !replacement.value)
      return false
    const pattern = stringLiteral(find.value)
    const target = evalPathNode(replacement.value, baseDir)
    if (pattern === undefined || target === undefined)
      return false
    aliases.push({
      kind: 'vite',
      pattern,
      targets: [target],
    })
  }
  return true
}

function collectInputPaths(node: Node, baseDir: string, entries: string[]): boolean {
  const value = unwrapNode(node)
  if (value.type === 'ArrayExpression') {
    for (const element of value.elements) {
      if (element && !collectInputPaths(element, baseDir, entries))
        return false
    }
    return true
  }
  if (value.type === 'ObjectExpression') {
    for (const property of value.properties) {
      if (property.type !== 'Property' || property.computed || propertyKey(property) === undefined)
        return false
      if (!collectInputPaths(property.value, baseDir, entries))
        return false
    }
    return true
  }
  const path = evalPathNode(value, baseDir)
  if (path === undefined)
    return false
  entries.push(path)
  return true
}

interface ViteConfigData {
  readonly aliases: VueAliasRule[]
  readonly entries: string[]
  readonly hasInput: boolean
  readonly entriesUnreadable: boolean
  readonly opaque: boolean
}

function emptyViteConfigData(): ViteConfigData {
  return {
    aliases: [],
    entries: [],
    hasInput: false,
    entriesUnreadable: false,
    opaque: false,
  }
}

interface ViteAliasParse {
  readonly aliases: VueAliasRule[]
  readonly opaque: boolean
}

function parseViteAliases(config: ObjectExpression, baseDir: string): ViteAliasParse {
  const resolveLookup = lookupProperty(config, 'resolve')
  if (resolveLookup.ambiguous)
    return { aliases: [], opaque: true }
  if (!resolveLookup.found || !resolveLookup.value)
    return { aliases: [], opaque: false }
  const resolve = unwrapNode(resolveLookup.value)
  if (resolve.type !== 'ObjectExpression')
    return { aliases: [], opaque: true }
  const aliasLookup = lookupProperty(resolve, 'alias')
  if (aliasLookup.ambiguous)
    return { aliases: [], opaque: true }
  if (!aliasLookup.found || !aliasLookup.value)
    return { aliases: [], opaque: false }
  const aliases: VueAliasRule[] = []
  const alias = unwrapNode(aliasLookup.value)
  const parsed = alias.type === 'ObjectExpression'
    ? collectViteAliasObject(alias, baseDir, aliases)
    : alias.type === 'ArrayExpression'
      ? collectViteAliasArray(alias, baseDir, aliases)
      : false
  return { aliases, opaque: !parsed }
}

interface ViteInputParse {
  readonly entries: string[]
  readonly hasInput: boolean
  readonly unreadable: boolean
}

function parseBuildInputs(build: ObjectExpression, baseDir: string): ViteInputParse {
  for (const name of ['lib', 'ssr', 'rolldownOptions']) {
    const lookup = lookupProperty(build, name)
    if (lookup.ambiguous || lookup.found)
      return { entries: [], hasInput: false, unreadable: true }
  }
  const rollupLookup = lookupProperty(build, 'rollupOptions')
  if (rollupLookup.ambiguous)
    return { entries: [], hasInput: false, unreadable: true }
  if (!rollupLookup.found || !rollupLookup.value)
    return { entries: [], hasInput: false, unreadable: false }
  const rollup = unwrapNode(rollupLookup.value)
  if (rollup.type !== 'ObjectExpression')
    return { entries: [], hasInput: false, unreadable: true }
  const inputLookup = lookupProperty(rollup, 'input')
  if (inputLookup.ambiguous)
    return { entries: [], hasInput: false, unreadable: true }
  if (!inputLookup.found || !inputLookup.value)
    return { entries: [], hasInput: false, unreadable: false }
  const entries: string[] = []
  const valid = collectInputPaths(inputLookup.value, baseDir, entries)
  return { entries, hasInput: true, unreadable: !valid }
}

function parseViteInputs(config: ObjectExpression, baseDir: string): ViteInputParse {
  const buildLookup = lookupProperty(config, 'build')
  if (buildLookup.ambiguous)
    return { entries: [], hasInput: false, unreadable: true }
  if (buildLookup.found && buildLookup.value) {
    const build = unwrapNode(buildLookup.value)
    if (build.type !== 'ObjectExpression')
      return { entries: [], hasInput: false, unreadable: true }
    const parsed = parseBuildInputs(build, baseDir)
    if (parsed.unreadable || parsed.hasInput)
      return parsed
  }
  const inputLookup = lookupProperty(config, 'input')
  if (inputLookup.ambiguous)
    return { entries: [], hasInput: false, unreadable: true }
  if (!inputLookup.found || !inputLookup.value)
    return { entries: [], hasInput: false, unreadable: false }
  const entries: string[] = []
  const valid = collectInputPaths(inputLookup.value, baseDir, entries)
  return { entries, hasInput: true, unreadable: !valid }
}

function parseViteConfigData(config: ObjectExpression, baseDir: string): ViteConfigData {
  const rootLookup = lookupProperty(config, 'root')
  const rootUnreadable = rootLookup.ambiguous || (rootLookup.found && rootLookup.value !== undefined)
  const aliases = parseViteAliases(config, baseDir)
  const inputs = parseViteInputs(config, baseDir)
  return {
    aliases: aliases.aliases,
    entries: inputs.entries,
    hasInput: inputs.hasInput,
    entriesUnreadable: rootUnreadable || inputs.unreadable,
    opaque: aliases.opaque,
  }
}

async function readViteConfig(host: Host): Promise<ViteConfigData> {
  let config: { readonly path: string, readonly text: string } | undefined
  for (const path of [
    'vite.config.js',
    'vite.config.mjs',
    'vite.config.ts',
    'vite.config.cjs',
    'vite.config.mts',
    'vite.config.cts',
  ]) {
    const text = await host.readFile(path)
    if (text !== undefined) {
      config = { path, text }
      break
    }
  }
  if (!config)
    return emptyViteConfigData()
  const parseJs = await loadParser()
  const parsed = parseJs(config.path, config.text, {
    sourceType: 'module',
    range: false,
  })
  if (parsed.errors.length > 0) {
    return {
      ...emptyViteConfigData(),
      opaque: true,
      entriesUnreadable: true,
    }
  }
  const object = configObjectOf(parsed.program)
  if (!object) {
    return {
      ...emptyViteConfigData(),
      opaque: true,
      entriesUnreadable: true,
    }
  }
  return parseViteConfigData(object, directoryOf(config.path))
}

function htmlTagEnd(text: string, start: number): number | undefined {
  let quote: string | undefined
  for (let index = start + 1; index < text.length; index++) {
    const char = text.charAt(index)
    if (quote !== undefined) {
      if (char === quote)
        quote = undefined
    }
    else if (char === '"' || char === '\'') {
      quote = char
    }
    else if (char === '>') {
      return index
    }
  }
  return undefined
}

function htmlTagName(text: string, start: number): string | undefined {
  const match = /^<([a-z][\w-]*)/i.exec(text.slice(start))
  if (!match?.[1])
    return undefined
  return match[1].toLowerCase()
}

function closingTagStart(text: string, tag: string, index: number): number {
  const lower = text.toLowerCase()
  const needle = `</${tag}`
  let search = index
  while (search < lower.length) {
    const close = lower.indexOf(needle, search)
    if (close < 0)
      return -1
    const next = lower.charAt(close + needle.length)
    if (next === '>' || next === '/' || /\s/.test(next))
      return close
    search = close + needle.length
  }
  return -1
}

function closingTagEnd(text: string, tag: string, index: number): number {
  const close = closingTagStart(text, tag, index)
  if (close < 0)
    return text.length
  const end = text.indexOf('>', close + tag.length + 2)
  return end < 0
    ? text.length
    : end + 1
}

interface HtmlAttributeLookup {
  readonly found: boolean
  readonly value?: string | undefined
}

function skipHtmlAttributeSpaces(tag: string, index: number): number {
  let cursor = index
  while (cursor < tag.length && /\s/.test(tag.charAt(cursor)))
    cursor++
  return cursor
}

interface HtmlAttributeValueParse {
  readonly value?: string | undefined
  readonly end: number
}

function parseHtmlAttributeValue(tag: string, index: number): HtmlAttributeValueParse {
  let cursor = skipHtmlAttributeSpaces(tag, index)
  if (tag.charAt(cursor) !== '=')
    return { end: cursor }
  cursor = skipHtmlAttributeSpaces(tag, cursor + 1)
  const quote = tag.charAt(cursor)
  if (quote === '"' || quote === '\'') {
    const end = tag.indexOf(quote, cursor + 1)
    return end < 0
      ? { end: tag.length }
      : {
          value: tag.slice(cursor + 1, end),
          end: end + 1,
        }
  }
  const start = cursor
  while (cursor < tag.length && !/[\s>]/.test(tag.charAt(cursor)))
    cursor++
  return {
    value: tag.slice(start, cursor),
    end: cursor,
  }
}

function lookupHtmlAttribute(tag: string, name: string): HtmlAttributeLookup {
  let index = 1
  while (index < tag.length && !/[\s/>]/.test(tag.charAt(index)))
    index++
  while (index < tag.length) {
    index = skipHtmlAttributeSpaces(tag, index)
    const char = tag.charAt(index)
    if (!char || char === '>' || char === '/')
      break
    const nameStart = index
    while (index < tag.length && !/[\s=/>]/.test(tag.charAt(index)))
      index++
    const attrName = tag.slice(nameStart, index).toLowerCase()
    const parsed = parseHtmlAttributeValue(tag, index)
    index = parsed.end
    if (attrName === name.toLowerCase())
      return { found: true, value: parsed.value }
  }
  return { found: false }
}

function htmlAttrValue(tag: string, name: string): string | undefined {
  return lookupHtmlAttribute(tag, name).value
}

function htmlHasAttribute(tag: string, name: string): boolean {
  return lookupHtmlAttribute(tag, name).found
}

const htmlTextTags = new Set([
  'style',
  'textarea',
  'title',
  'template',
  'noscript',
  'iframe',
  'xmp',
  'noembed',
  'noframes',
  'plaintext',
])

interface HtmlScriptTag {
  readonly entry?: string
  readonly inline: boolean
}

async function readHtmlScriptTag(text: string, tag: string, end: number, htmlPath: string, host: Host): Promise<HtmlScriptTag> {
  if (htmlHasAttribute(tag, 'vite-ignore') || htmlAttrValue(tag, 'type')?.toLowerCase() !== 'module')
    return { inline: false }
  const src = htmlAttrValue(tag, 'src')
  if (src !== undefined) {
    if (!src.trim())
      return { inline: false }
    const path = src.startsWith('/')
      ? normalizeProjectPath(src)
      : joinProjectPath(directoryOf(htmlPath), src)
    if (!path || !/\.(?:ts|tsx|js|jsx|mts|mjs|cts|cjs)$/i.test(path) || await host.readFile(path) === undefined)
      return { inline: false }
    return { entry: path, inline: false }
  }
  const closeStart = closingTagStart(text, 'script', end + 1)
  const inline = closeStart >= 0 && text.slice(end + 1, closeStart).trim().length > 0
  return { inline }
}

interface HtmlStep {
  readonly cursor: number
  readonly entry?: string | undefined
  readonly inline?: boolean
}

async function scanHtmlStep(host: Host, text: string, htmlPath: string, cursor: number): Promise<HtmlStep> {
  const start = text.indexOf('<', cursor)
  if (start < 0)
    return { cursor: text.length }
  if (text.startsWith('<!--', start)) {
    const close = text.indexOf('-->', start + 4)
    return {
      cursor: close < 0
        ? text.length
        : close + 3,
    }
  }
  const end = htmlTagEnd(text, start)
  if (end === undefined)
    return { cursor: start + 1 }
  const tagName = htmlTagName(text, start)
  if (!tagName)
    return { cursor: start + 1 }
  if (tagName === 'script') {
    const result = await readHtmlScriptTag(text, text.slice(start, end + 1), end, htmlPath, host)
    return {
      cursor: closingTagEnd(text, 'script', end + 1),
      entry: result.entry,
      inline: result.inline,
    }
  }
  return {
    cursor: htmlTextTags.has(tagName)
      ? closingTagEnd(text, tagName, end + 1)
      : end + 1,
  }
}

async function readHtmlEntries(host: Host, htmlPaths: readonly string[]): Promise<{ readonly entries: string[], readonly hasInline: boolean }> {
  const entries: string[] = []
  let hasInline = false
  for (const htmlPath of htmlPaths) {
    const normalized = normalizeProjectPath(htmlPath)
    if (!normalized)
      continue
    const text = await host.readFile(normalized)
    if (text === undefined)
      continue
    let cursor = 0
    while (cursor < text.length) {
      const step = await scanHtmlStep(host, text, normalized, cursor)
      cursor = step.cursor
      if (step.entry)
        entries.push(step.entry)
      if (step.inline)
        hasInline = true
    }
  }
  return { entries, hasInline }
}

const entryBases = [
  'src/main',
  'src/i18n',
  'src/app',
  'src/plugins/i18n',
  'main',
  'i18n',
  'src/index',
  'index',
]
const entryExtensions = [
  'ts',
  'js',
  'mts',
  'mjs',
  'cts',
  'cjs',
  'tsx',
  'jsx',
]

function defaultEntryFiles(): string[] {
  return entryBases.flatMap(base => entryExtensions.map(ext => `${base}.${ext}`))
}

async function resolveEntryImport(host: Host, from: string, source: string, config: VueImportConfig): Promise<string | undefined> {
  if (/\.[^./]+$/.test(source) && !source.endsWith('.vue'))
    return undefined
  const { bases } = importBases(from, source, config)
  for (const base of bases) {
    if (!base.endsWith('.vue')) {
      for (const extension of entryExtensions) {
        if (await host.readFile(`${base}.${extension}`) !== undefined
          || await host.readFile(`${base}/index.${extension}`) !== undefined) {
          return undefined
        }
      }
    }
    const candidates = base.endsWith('.vue')
      ? [base]
      : [`${base}.vue`, `${base}/index.vue`]
    for (const candidate of candidates) {
      if (await host.readFile(candidate) !== undefined)
        return candidate
    }
  }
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

interface GlobalComponentScan {
  readonly components: Map<string, string>
  complete: boolean
}

function scanGlobalComponentCalls(program: Program, imports: ReadonlyMap<string, string>, scan: GlobalComponentScan): void {
  walkAst(program, (node) => {
    if (node.type !== 'CallExpression' || node.callee.type !== 'MemberExpression' || memberPropertyName(node.callee) !== 'component')
      return
    const args = node.arguments as readonly Node[]
    const name = args[0]
      ? stringLiteral(args[0])
      : undefined
    const component = args[1]
      ? unwrapNode(args[1])
      : undefined
    const target = component?.type === 'Identifier'
      ? imports.get(component.name)
      : undefined
    if (name === undefined || target === undefined) {
      scan.complete = false
      return
    }
    const existing = scan.components.get(name)
    if (existing !== undefined && existing !== target) {
      scan.complete = false
      return
    }
    scan.components.set(name, target)
  })
}

async function readEntryGlobalComponents(path: string, text: string, imports: ReadonlyMap<string, string>, scan: GlobalComponentScan): Promise<void> {
  if (!text.includes('.component'))
    return
  const parseJs = await loadParser()
  const parsed = parseJs(path, text, {
    sourceType: 'module',
    range: false,
  })
  if (parsed.errors.length > 0) {
    scan.complete = false
    return
  }
  scanGlobalComponentCalls(parsed.program, imports, scan)
}

async function readLegacyInfo(host: Host, entries: readonly string[], importConfig: VueImportConfig): Promise<{ readonly legacy: boolean, readonly rootPaths: ReadonlySet<string>, readonly globalComponents: ReadonlyMap<string, string>, readonly globalRegistryComplete: boolean }> {
  let legacy = false
  let foundInstance = false
  const rootPaths = new Set<string>()
  const globalScan: GlobalComponentScan = {
    components: new Map(),
    complete: true,
  }
  const seen = new Set<string>()
  for (const path of entries) {
    const normalized = normalizeProjectPath(path)
    if (!normalized || seen.has(normalized))
      continue
    seen.add(normalized)
    const text = await host.readFile(normalized)
    if (text === undefined)
      continue
    if (!foundInstance && text.includes('createI18n')) {
      foundInstance = true
      legacy = !/legacy\s*:\s*false/.test(text)
    }
    const imports = new Map<string, string>()
    for (const match of text.matchAll(/import\s+([A-Za-z_$][\w$]*)(?:\s*,\s*\{[^}]*\})?\s+from\s+['"]([^'"]+)['"]/g)) {
      const resolved = await resolveEntryImport(host, normalized, match[2]!, importConfig)
      if (resolved !== undefined)
        imports.set(match[1]!, resolved)
    }
    for (const match of text.matchAll(/(?:createApp|createSSRApp)\s*\(\s*(?:h\s*\(\s*)?([A-Za-z_$][\w$]*)/g)) {
      const target = imports.get(match[1]!)
      if (target !== undefined)
        rootPaths.add(target)
    }
    await readEntryGlobalComponents(normalized, text, imports, globalScan)
  }
  return {
    legacy,
    rootPaths,
    globalComponents: globalScan.components,
    globalRegistryComplete: globalScan.complete,
  }
}

/** Reads legacy entry/root info and static path aliases from the project's config files. */
export async function loadVueProjectConfig(host: Host): Promise<VueProjectConfig> {
  const [ts, vite] = await Promise.all([
    readTsConfigs(host),
    readViteConfig(host),
  ])
  const importConfig: VueImportConfig = {
    aliases: [
      ...vite.aliases,
      ...ts.aliases,
    ],
    baseUrls: ts.baseUrls,
    opaque: vite.opaque || ts.opaque,
  }
  if (vite.entriesUnreadable) {
    return {
      legacy: false,
      rootPaths: new Set(),
      importConfig,
      globalComponents: new Map(),
      globalRegistryComplete: false,
    }
  }
  const htmlInputs = vite.entries.filter(path => /\.html?$/i.test(path))
  const scriptInputs = vite.entries.filter(path => !/\.html?$/i.test(path))
  const html = await readHtmlEntries(host, vite.hasInput
    ? htmlInputs
    : ['index.html'])
  if (html.hasInline) {
    return {
      legacy: false,
      rootPaths: new Set(),
      importConfig,
      globalComponents: new Map(),
      globalRegistryComplete: false,
    }
  }
  const entries = vite.hasInput
    ? [
        ...scriptInputs,
        ...html.entries,
      ]
    : html.entries.length > 0
      ? html.entries
      : defaultEntryFiles()
  const legacy = await readLegacyInfo(host, entries, importConfig)
  return {
    ...legacy,
    importConfig,
  }
}
