import type { X18nError } from '../errors'
import type { Setup } from '../resolve'
import type { FileLayer } from '../resource-hosts'
import type { KeySeparator } from '../types/config'
import type { FileEvent, Host } from '../types/host'
import type { CallBinding, Diagnostic, EditOp, KeyString, LocaleCode, LocaleInfo, Message, MessageLayer, MessageLeaf, MessageNode, MessageTree, NodeRange, Resource, ResourceId, TextRange, Usage } from '../types/model'
import type { FinderCache, FinderContext, HardString, HistoryContext, KeyFile, ParseResult, ResolutionQuery, ResolutionStep, ScanResult, Scope, SourceFile, TypegenResult, TypegenTarget, UsageBinder, UsageBindingContext, UsageCandidate } from '../types/plugin'
import type { Analysis, KeyCompletion, KeyInfo, KeyTarget, Project, ProjectChange, ProjectExplanation, ResourceNode, SearchMatch, SearchOptions, SourceKeyBinding, UsageMatch } from '../types/project'
import type { MachineRecord, ReviewData, ReviewFilter, ReviewThread } from '../types/review'
import type { ResourceState } from './analysis'
import type { ReviewSource } from './planner'
import type { Translation } from './translate'
import type { UsageResolver } from './usages'
import { version } from '../../package.json' with { type: 'json' }
import { errors, isX18nError, toErrorInfo } from '../errors'
import { fuzzyScore } from '../fuzzy'
import { isKeyUnder, joinKey, keyJoiner, keyMatcher, keySeparatorOf, pathMatcher, replaceKeyPrefix, splitKeyPath, splitNamespace } from '../keys'
import { parseLocaleInfo, resolveFallbacks } from '../locale'
import { cloneTree, isMessageLeaf, isMessageTree, pathId, walkLeaves } from '../message-tree'
import { extensionOf } from '../plugins'
import { createResolution } from '../resolution'
import { resourceHosts } from '../resource-hosts'
import { displayResourcePath, resourceIdOf } from '../resource-id'
import { createTemplateScorer, resolveStaticText } from '../static-text'
import { hashText, rangeContains } from '../text'
import { createAnalyzer } from './analysis'
import { planApprovals } from './approvals'
import { planFixes } from './fixes'
import { createHistory } from './history'
import { paramsOf } from './params'
import { createPlanner } from './planner'
import { buildPrompt } from './prompt'
import { listThreads, machineOf, noReviews, sourceHash } from './reviews'
import { createTranslation } from './translate'
import { buildTypegenData } from './typegen'
import { planUnusedDeletion } from './unused'
import { categoriesOf, createUsageResolver, derivedKeys, prefixMatches, suppressedRanges } from './usages'

export interface CreateProjectOptions {
  readonly host: Host
  readonly setup: Setup
}

interface FileState {
  readonly hash: string
  readonly text: string
  readonly result: ScanResult
  readonly error: X18nError | undefined
}

interface Candidate {
  readonly path: string
  readonly locale: LocaleCode
  readonly namespace: string | undefined
  readonly layer: MessageLayer
  readonly file: string | undefined
  readonly hosts: readonly string[] | undefined
  readonly format: string | undefined
  readonly block: Resource['block']
  readonly readonly: boolean
  /** Run through `Host.executeModule` instead of parsing. */
  readonly execute: boolean
  readonly finder: string
  /** Set only when it differs from the config's `keySeparator`. */
  readonly keySeparator?: KeySeparator | undefined
}

// Caps file reads and scans in flight, so large projects stay under the open file limit.
const ioConcurrency = 64

async function forEachLimit<T>(items: readonly T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length)
      await fn(items[next++]!)
  }
  await Promise.all(Array.from({
    length: Math.min(limit, items.length),
  }, worker))
}

/** The messages of the file tables by path, built once per index: an analyze reuses it, a structural change rebuilds it. */
function fileMessagesOf(index: ResourceIndex): ReadonlyMap<string, ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>>> {
  return index.fileMessages ??= new Map([
    ...index.files,
  ].map(([path, table]) => [path, table.messages]))
}

/** The same messages by key and locale, built once per index, for a lookup that does not name a file. */
function fileByKeyOf(index: ResourceIndex): ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>> {
  return index.fileByKey ??= mergeFileMessages(index.files)
}

function mergeMessageTable(target: MessageTable, source: MessageTable): void {
  for (const [key, byLocale] of source.messages) {
    let targetLocales = target.messages.get(key)
    if (!targetLocales) {
      targetLocales = new Map()
      target.messages.set(key, targetLocales)
    }
    for (const [locale, list] of byLocale) {
      const existing = targetLocales.get(locale)
      if (existing)
        existing.push(...list)
      else
        targetLocales.set(locale, [...list])
    }
  }
  for (const [key, path] of source.keyPaths) {
    if (!target.keyPaths.has(key))
      target.keyPaths.set(key, path)
  }
  for (const key of source.parents)
    target.parents.add(key)
  for (const key of source.arrays)
    target.arrays.add(key)
  target.hasSourceKeys ||= source.hasSourceKeys
  target.needsExtraParents ||= source.needsExtraParents
}

function isGitignorePath(path: string): boolean {
  return path === '.gitignore' || path.endsWith('/.gitignore')
}

function finishMessageTable(table: MessageTable, keySeparator: KeySeparator, hasDerived: boolean, basesOf: (key: KeyString) => readonly KeyString[]): void {
  if (table.needsExtraParents) {
    for (const { namespace, path } of table.keyPaths.values()) {
      for (let i = 1; i < path.length; i++)
        table.parents.add(joinKey(namespace, path.slice(0, i), keySeparator))
    }
  }
  if (hasDerived) {
    for (const key of table.messages.keys()) {
      for (const base of basesOf(key)) {
        const list = table.derived.get(base)
        if (list)
          list.push(key)
        else
          table.derived.set(base, [key])
      }
    }
  }
}

/** Every file layer message by key and locale, for lookups that do not name a file. Built once per index. */
function mergeFileMessages(files: ReadonlyMap<string, MessageTable>): ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>> {
  const merged = new Map<KeyString, Map<LocaleCode, Message[]>>()
  for (const table of files.values()) {
    for (const [key, byLocale] of table.messages) {
      let target = merged.get(key)
      if (!target) {
        target = new Map()
        merged.set(key, target)
      }
      for (const [locale, list] of byLocale) {
        const existing = target.get(locale)
        if (existing) {
          for (const message of list) {
            if (!existing.some(item => item.resource === message.resource))
              existing.push(message)
          }
        }
        else {
          target.set(locale, [...list])
        }
      }
    }
  }
  return merged
}

/** One layer's tables: the global layer, or the messages one source file owns. */
interface MessageTable {
  readonly messages: Map<KeyString, Map<LocaleCode, Message[]>>
  readonly keyPaths: Map<KeyString, { namespace: string | undefined, path: string[] }>
  readonly parents: Set<KeyString>
  /** The keys of the nodes that are arrays, a subset of `parents`. */
  readonly arrays: Set<KeyString>
  readonly derived: Map<KeyString, KeyString[]>
  hasSourceKeys: boolean
  needsExtraParents: boolean
}

interface HostBindingInfo {
  readonly hosts: readonly string[]
  readonly sourceResource: Resource | undefined
}

interface ResourceIndex {
  readonly global: MessageTable
  /** Messages owned by one source file, by that file's path. */
  readonly files: Map<string, MessageTable>
  readonly nodes: Map<string, ResourceNode[]>
  /** Built on first use: the messages of `files` by path, without the tables around them. */
  fileMessages?: ReadonlyMap<string, ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>>> | undefined
  /** Built on first use: the same messages by key and locale, for a lookup that does not name a file. */
  fileByKey?: ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>> | undefined
  /** Built on first use: per-host file-layer ownership info for `callBindingOf`. */
  hostBindings?: ReadonlyMap<string, HostBindingInfo> | undefined
  /** For each key, the file-layer resources that hold it, one entry per resource. */
  readonly fileLayersByKey: ReadonlyMap<KeyString, readonly FileLayer[]>
  /** Nodes grouped by key, so `locations(key)` does not flatten every resource node. */
  readonly nodesByKey: ReadonlyMap<KeyString, readonly ResourceNode[]>
}

function indexNodesByKey(nodes: ReadonlyMap<string, readonly ResourceNode[]>): Map<KeyString, ResourceNode[]> {
  const byKey = new Map<KeyString, ResourceNode[]>()
  for (const list of nodes.values()) {
    for (const node of list) {
      const existing = byKey.get(node.key)
      if (existing)
        existing.push(node)
      else
        byKey.set(node.key, [node])
    }
  }
  return byKey
}

function sameResourceNode(a: ResourceNode, b: ResourceNode): boolean {
  return a.key === b.key
    && a.leaf === b.leaf
    && a.locale === b.locale
    && a.path === b.path
    && a.range.key.start === b.range.key.start
    && a.range.key.end === b.range.key.end
    && a.range.value.start === b.range.value.start
    && a.range.value.end === b.range.value.end
}

function sameNodeList(a: readonly ResourceNode[] | undefined, b: readonly ResourceNode[] | undefined): boolean {
  if (a === b)
    return true
  if (!a || !b || a.length !== b.length)
    return false
  return a.every((node, i) => sameResourceNode(node, b[i]!))
}

function nodesByKeyForPath(nodes: readonly ResourceNode[] | undefined): Map<KeyString, ResourceNode[]> {
  const byKey = new Map<KeyString, ResourceNode[]>()
  for (const node of nodes ?? []) {
    const list = byKey.get(node.key)
    if (list)
      list.push(node)
    else
      byKey.set(node.key, [node])
  }
  return byKey
}

function replacePathNodes(
  existing: readonly ResourceNode[],
  path: string,
  replacement: readonly ResourceNode[],
): readonly ResourceNode[] | undefined {
  const indexes: number[] = []
  for (const [i, node] of existing.entries()) {
    if (node.path === path)
      indexes.push(i)
  }
  if (indexes.length === replacement.length) {
    if (replacement.length === 0)
      return existing
    const list = [...existing]
    for (const [i, node] of replacement.entries())
      list[indexes[i]!] = node
    return list
  }
  const list = existing.filter(node => node.path !== path)
  list.push(...replacement)
  return list.length > 0
    ? list
    : undefined
}

function patchNodesForPath(
  byKey: Map<KeyString, readonly ResourceNode[]>,
  path: string,
  before: readonly ResourceNode[] | undefined,
  after: readonly ResourceNode[] | undefined,
): void {
  const beforeByKey = nodesByKeyForPath(before)
  const afterByKey = nodesByKeyForPath(after)
  for (const key of new Set([
    ...beforeByKey.keys(),
    ...afterByKey.keys(),
  ])) {
    if (sameNodeList(beforeByKey.get(key), afterByKey.get(key)))
      continue
    const next = replacePathNodes(byKey.get(key) ?? [], path, afterByKey.get(key) ?? [])
    if (next)
      byKey.set(key, next)
    else
      byKey.delete(key)
  }
}

/** Updates the key index for changed resource paths without walking every resource node. */
function patchNodesByKey(
  previousByKey: ReadonlyMap<KeyString, readonly ResourceNode[]>,
  previousNodes: ReadonlyMap<string, readonly ResourceNode[]>,
  nextNodes: ReadonlyMap<string, readonly ResourceNode[]>,
  changedPaths: Iterable<string>,
): ReadonlyMap<KeyString, readonly ResourceNode[]> {
  let patched: Map<KeyString, readonly ResourceNode[]> | undefined
  for (const path of changedPaths) {
    const before = previousNodes.get(path)
    const after = nextNodes.get(path)
    if (sameNodeList(before, after))
      continue
    const target = patched ??= new Map(previousByKey)
    patchNodesForPath(target, path, before, after)
  }
  return patched ?? previousByKey
}

interface UsageIndex {
  readonly usagesByFile: Map<string, Usage[]>
  readonly usagesByKey: Map<KeyString, Usage[]>
  readonly prefixByFile: Map<string, Usage[]>
  readonly prefixKeyCount: Map<KeyString, number>
  readonly unknownByFile: Map<string, Usage[]>
  readonly subtreeCount: Map<KeyString, number>
  readonly undefinedByFile: Map<string, Usage[]>
  readonly dirtyUsageKeys: Set<KeyString>
  structuralUsageChange: boolean
  prefixVersion: number
  unknownVersion: number
  subtreeVersion: number
  undefinedVersion: number
  cachedAllUsages: Usage[] | undefined
  cachedPrefixUsages: Usage[] | undefined
  cachedUnknownUsages: Usage[] | undefined
  cachedUndefinedUsages: Usage[] | undefined
}

function shiftNodeRange(raw: { readonly key: TextRange, readonly value: TextRange } | undefined, offset: number): { readonly key: TextRange, readonly value: TextRange } | undefined {
  if (!raw || offset === 0)
    return raw
  return {
    key: { start: raw.key.start + offset, end: raw.key.end + offset },
    value: { start: raw.value.start + offset, end: raw.value.end + offset },
  }
}

function buildLeafMessage(
  state: ResourceState,
  key: KeyString,
  child: MessageLeaf,
  storedPath: string[],
  id: string,
  range: { readonly key: TextRange, readonly value: TextRange } | undefined,
): Message {
  const description = state.descriptions.get(id)
  const translation = state.states.get(id)
  const label = state.labels.get(id)
  const msg: { -readonly [K in keyof Message]: Message[K] } = {
    key,
    locale: state.resource.locale,
    value: child,
    resource: state.resource.id,
    storedPath,
    range,
  }
  if (description !== undefined)
    msg.description = description
  if (translation !== undefined)
    msg.state = translation
  if (label !== undefined)
    msg.label = label
  return msg
}

function decrementCount(map: Map<KeyString, number>, key: KeyString): boolean {
  const count = (map.get(key) ?? 1) - 1
  if (count <= 0) {
    map.delete(key)
    return true
  }
  map.set(key, count)
  return false
}

function incrementCount(map: Map<KeyString, number>, key: KeyString): boolean {
  const prev = map.get(key) ?? 0
  map.set(key, prev + 1)
  return prev === 0
}

function addUsageKeys(target: Set<KeyString>, list: readonly Usage[] | undefined): void {
  if (!list)
    return
  for (const u of list) {
    if (u.key !== undefined)
      target.add(u.key)
  }
}

function comparePath(a: string, b: string): number {
  return a < b
    ? -1
    : a > b
      ? 1
      : 0
}

function parseJson<T>(text: string): T | undefined {
  try {
    return JSON.parse(text) as T
  }
  catch {
    return undefined
  }
}

/** Sorted unique members of a file-layer resource: empty for the global layer. */
function ownerList(layer: MessageLayer, file: string | undefined, hosts: readonly string[] | undefined): readonly string[] {
  if (layer !== 'file')
    return []
  return [
    ...new Set(hosts ?? (file === undefined
      ? []
      : [file])),
  ].sort(comparePath)
}

function insertSortedUsage(list: Usage[], usage: Usage): void {
  const path = usage.path
  const start = usage.range.start
  // Fast path: appended at the end (common during initial build or last path).
  const last = list.at(-1)
  if (!last || last.path < path || (last.path === path && last.range.start <= start)) {
    list.push(usage)
    return
  }
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const item = list[mid]!
    if (item.path < path || (item.path === path && item.range.start <= start))
      lo = mid + 1
    else
      hi = mid
  }
  list.splice(lo, 0, usage)
}

interface BoundUsageCandidate {
  readonly bound: UsageCandidate
  readonly host: string | undefined
  readonly projectDependent: boolean
}

function addUsageDependencies(targets: Set<string>, dependencies: readonly string[] | undefined, path: string): void {
  if (dependencies === undefined)
    return
  for (const dependency of dependencies) {
    if (dependency !== path)
      targets.add(dependency)
  }
}

function bindUsageCandidate(
  candidate: UsageCandidate,
  path: string,
  binders: readonly UsageBinder[],
  context: UsageBindingContext | undefined,
  fileTargets: Set<string>,
): BoundUsageCandidate {
  let bound = candidate
  let host: string | undefined
  let projectDependent = false
  if (context === undefined)
    return { bound, host, projectDependent }
  for (const binder of binders) {
    const binding = binder(bound, context)
    if (binding === undefined)
      continue
    const { file, dependencies, ...rest } = binding
    bound = {
      ...bound,
      ...rest,
    }
    if (binding.layer === 'global')
      host = undefined
    else if ('file' in binding)
      host = file
    projectDependent = true
    if (binding.layer === 'file' && file !== undefined && file !== path)
      fileTargets.add(file)
    addUsageDependencies(fileTargets, dependencies, path)
  }
  return { bound, host, projectDependent }
}

async function hasTypeScriptProject(host: Host): Promise<boolean> {
  if ((await host.glob(['tsconfig*.json', '**/tsconfig*.json'], {
    ignore: ['**/node_modules/**'],
    gitignore: true,
  })).length > 0) {
    return true
  }
  const manifest = await host.readFile('package.json')
  if (!manifest)
    return false
  try {
    const data = JSON.parse(manifest) as { dependencies?: Record<string, string>, devDependencies?: Record<string, string>, peerDependencies?: Record<string, string> }
    return [data.dependencies, data.devDependencies, data.peerDependencies].some(deps => deps?.typescript !== undefined)
  }
  catch {
    return false
  }
}

export function createProject(options: CreateProjectOptions): Project {
  const { host, setup } = options
  const { config, registry } = setup
  const listeners = new Set<(change: ProjectChange) => void>()
  const fileTexts = new Map<string, string>()
  const resourceStates = new Map<string, ResourceState>()
  const resourcePathsSet = new Set<string>()
  const blockPathsSet = new Set<string>()
  const files = new Map<string, FileState>()
  const scanErrorPaths = new Set<string>()
  const hardStringPaths = new Set<string>()
  let sortedFilePaths: string[] | undefined
  const discoveryErrors: { error: X18nError, path: string }[] = []
  let duplicates: { path: string, finder: string, keptFrom: string }[] = []
  let finderResults: { id: string, resources: string[] }[] = []
  let revision = 0
  let resourceRevision = 0
  let resourceKeySetRevision = 0
  let reviewRevision = 0
  let historyRevision = 0
  let usageRevision = 0
  let hardStringsRevision = 0
  let scanErrorRevision = 0
  let textRevision = 0
  let namespaced = false
  let locales: LocaleCode[] = []
  let fallbacks: Readonly<Record<LocaleCode, LocaleCode>> = {}
  let sourceLocale: LocaleCode = config.sourceLocale
  let resolver: UsageResolver
  let watcher: { dispose: () => void } | undefined
  let usageEligible: (path: string) => boolean = () => false
  /** Fallback membership set for hosts that cannot answer `isIgnored`. Rebuilt after ignore rules change. */
  let openUsagePaths: Set<string> | undefined
  // Rebuilt only when resources change, so a source edit re-indexes just its usages.
  let resourceIndex: ResourceIndex | undefined
  let usageIndex: UsageIndex | undefined
  /** Which source paths need a fresh reachability scan in the analyzer; `all` rebuilds everything. */
  let reachInvalidation: 'all' | Set<string> | undefined = 'all'
  /** Keys whose messages a resource change touched, for per-message incremental checks. */
  let dirtyResourceKeys: 'all' | Set<KeyString> | undefined = 'all'
  /** Source paths whose usages changed, for per-file incremental usage checks. */
  let dirtyUsageFiles: 'all' | Set<string> | undefined = 'all'
  /** Resource paths whose message ranges may have shifted, for refreshing auto-located diagnostics. */
  let changedResourcePaths: 'all' | Set<string> | undefined = 'all'
  interface ResolvedFile {
    readonly usages: Usage[]
    readonly candidates: readonly { readonly bound: UsageCandidate, readonly host: string | undefined }[]
  }
  let resolved = new WeakMap<FileState, ResolvedFile>()
  const usageKeyDependents = new WeakSet<FileState>()
  /** Source files whose bindings depend on project data from a usage binder, so a project revision change re-resolves them. */
  const projectDependents = new Set<string>()
  /** Source files whose bindings depend on another file-layer target, keyed by that target. */
  const targetDependents = new Map<string, Set<string>>()
  /** Targets each project-dependent source file is bound to. */
  const dependentTargets = new Map<string, Set<string>>()
  let usageRevisionReady = false
  let lastUsageRevision: readonly (string | number | undefined)[] = []
  const reviewFile = config.review.file
  let reviewText: string | undefined
  let reviewData: ReviewData = noReviews
  let reviewError: X18nError | undefined
  const typegenConfig = config.typegen
  const typegenTargets = registry.plugins.flatMap(plugin => typeof plugin.typegen === 'object'
    ? [plugin.typegen]
    : [])
  const typegenNames = registry.plugins.flatMap(plugin => typeof plugin.typegen === 'string'
    ? [plugin.typegen]
    : [])
  const typegenTarget: TypegenTarget | undefined = typegenTargets.find(target => typegenNames.includes(target.id)) ?? typegenTargets[0]
  const typegenPath = typegenConfig.output
  /** Config enabled typegen and the project is TypeScript. A missing target still leaves this true. */
  let typegenEnabled = false
  let typegenText: string | undefined
  let cachedTypegen: { readonly revision: number, readonly result: TypegenResult } | undefined
  // Short-lived read cache populated during `discover()` and consumed during `scanPaths()`/`scanAll()`
  // so files read by finders and `loadResources()` (such as SFC blocks) are not read from disk twice.
  let discoverReadCache: Map<string, string | undefined> | undefined
  let cachingDiscoverReads = false
  const readHostFile = async (path: string, consume = false): Promise<string | undefined> => {
    if (discoverReadCache) {
      if (discoverReadCache.has(path)) {
        const cached = discoverReadCache.get(path)
        if (!cachingDiscoverReads && consume)
          discoverReadCache.delete(path)
        return cached
      }
      if (cachingDiscoverReads) {
        const text = await host.readFile(path)
        discoverReadCache.set(path, text)
        return text
      }
    }
    return host.readFile(path)
  }
  const activeCalls = config.usage.calls.filter(spec => ![spec.callee].flat().some(name => config.usage.ignoreCallees.includes(name)))
  const usageBinders = registry.usageBinders
  const usageRevisions = registry.usageRevisions
  const hasUnversionedUsageBinder = registry.plugins.some(plugin => plugin.bindUsage !== undefined && plugin.usageRevision === undefined)
  /** The finders that read blocks out of a file, so a change can ask whether a file gained its first one. */
  const blockFinders = registry.finders.filter(finder => finder.holdsBlock !== undefined)

  const normalizers = registry.plugins.flatMap(plugin => plugin.normalizeKey
    ? [plugin.normalizeKey]
    : [])
  const transforms = registry.plugins.flatMap(plugin => plugin.transformResource
    ? [plugin.transformResource]
    : [])
  const localeInfoHooks = registry.plugins.flatMap(plugin => plugin.localeInfo
    ? [plugin.localeInfo]
    : [])
  const { basesOf, formOf } = derivedKeys(config.usage.derivedKeys)
  const resolveMessage = createResolution({
    config,
    resolvers: registry.messageResolvers,
    state: () => ({
      sourceLocale,
      locales,
      fallbacks,
      namespaced,
    }),
  })
  const scanSignature = hashText(JSON.stringify({
    usage: config.usage,
    extract: config.extract,
    namespace: config.namespace,
    scanners: registry.scanners.map(s => s.id),
    version,
    v: 3,
  }))
  const localeFilter = (code: LocaleCode): boolean =>
    (!config.locales || config.locales.includes(code)) && !config.ignoreLocales.includes(code)

  const infoCache = new Map<LocaleCode, LocaleInfo>()
  function localeInfo(code: LocaleCode): LocaleInfo {
    let info = infoCache.get(code)
    if (!info) {
      info = parseLocaleInfo(code)
      for (const hook of localeInfoHooks) {
        const result = hook(code)
        if (result) {
          info = {
            ...info,
            ...result,
            code,
          }
          break
        }
      }
      infoCache.set(code, info)
    }
    return info
  }

  /** Whether `locale` needs `key`: not a plural form of a category its language lacks or may leave out. */
  function needs(key: KeyString, locale: LocaleCode): boolean {
    const form = formOf(key)
    return !form || categoriesOf(localeInfo(locale), form.type, true).includes(form.category)
  }

  // ---- Reviews ----

  // A plugin's store replaces the built-in one, which comes first.
  const reviewStore = config.review.enabled
    ? registry.reviewStores.at(-1)
    : undefined

  async function loadReviews(): Promise<void> {
    if (!reviewStore)
      return
    reviewText = await readHostFile(reviewFile)
    reviewError = undefined
    reviewData = noReviews
    reviewRevision++
    if (reviewText === undefined)
      return
    try {
      reviewData = reviewStore.parse(reviewText)
    }
    catch (error) {
      reviewError = errors.X18N5001({
        path: reviewFile,
        reason: error instanceof Error
          ? error.message
          : String(error),
        cause: error,
      })
    }
  }

  /** Reviews the planner may change: none while the file cannot be read, so a write never drops what is in it. */
  function reviewSource(): ReviewSource | undefined {
    return reviewStore && !reviewError
      ? {
          store: reviewStore,
          file: reviewFile,
          text: reviewText,
          data: reviewData,
        }
      : undefined
  }

  function reviewProblem(): string {
    return reviewError?.message ?? (config.review.enabled
      ? 'no review store is registered'
      : '`review.enabled` is false')
  }

  function reviews(filter: ReviewFilter = {}): ReviewThread[] {
    return listThreads(reviewData, filter, locales, (key, locale) => message(key, locale, filter.file)?.value)
  }

  function freshRecord(key: KeyString, locale: LocaleCode, file?: string): boolean {
    const recorded = file === undefined
      ? reviewData.sources[key]?.[locale]
      : reviewData.files?.[file]?.sources[key]?.[locale]
    const source = message(key, sourceLocale, file)?.value
    return recorded !== undefined && source !== undefined && recorded === sourceHash(source)
  }

  /** A target recorded as written against the current source value of its layer. */
  function fresh(key: KeyString, locale: LocaleCode, file?: string): boolean {
    if (file === undefined)
      return freshRecord(key, locale)
    if (freshRecord(key, locale, file))
      return true
    // A shared `src` layer is one message set: a fresh record on any of its hosts applies to the layer.
    for (const layer of resIdx().fileLayersByKey.get(key) ?? []) {
      if (layer.hosts.length > 1 && layer.hosts.includes(file) && layer.hosts.some(host => freshRecord(key, locale, host)))
        return true
    }
    return false
  }

  // ---- Discovery and parse ----

  /** State a finder keeps between discoveries, reset with the project: a finder instance is shared by a workspace. */
  const finderCache = new Map<string, unknown>()
  const finderCacheApi: FinderCache = {
    get<T>(key: string, create: () => T): T {
      let value = finderCache.get(key)
      if (value === undefined) {
        value = create()
        finderCache.set(key, value)
      }
      // One entry per key, each of the type its own finder asked for: the key is what makes this cast sound.
      return value as T
    },
  }

  function finderContext(changed?: readonly string[]): FinderContext {
    return {
      host: discoverReadCache
        ? { ...host, readFile: readHostFile }
        : host,
      config,
      extensions: [
        ...new Set(registry.formats.flatMap(format => format.extensions)),
      ],
      cache: finderCacheApi,
      ...changed === undefined
        ? {}
        : { changed },
    }
  }

  async function discover(changed?: readonly string[]): Promise<Candidate[]> {
    const ctx = finderContext(changed)
    const seen = new Map<string, string>()
    const out: Candidate[] = []
    duplicates = []
    finderResults = []
    for (const finder of registry.finders) {
      const found = await finder.find(ctx)
      const kept: string[] = []
      for (const candidate of found) {
        const id = resourceIdOf(candidate)
        const previous = seen.get(id)
        const displayPath = displayResourcePath(candidate)
        if (previous) {
          duplicates.push({ path: displayPath, finder: finder.id, keptFrom: previous })
          continue
        }
        seen.set(id, finder.id)
        if (!localeFilter(candidate.locale))
          continue
        kept.push(displayPath)
        out.push({
          path: candidate.path,
          locale: candidate.locale,
          namespace: candidate.namespace,
          layer: candidate.layer ?? 'global',
          file: candidate.file,
          hosts: candidate.hosts,
          format: candidate.format,
          block: candidate.block,
          readonly: candidate.readonly === true || candidate.execute === true,
          execute: candidate.execute === true,
          finder: finder.id,
          keySeparator: candidate.keySeparator === config.keySeparator
            ? undefined
            : candidate.keySeparator,
        })
      }
      finderResults.push({ id: finder.id, resources: kept })
    }
    return out
  }

  /** Namespace and key path of a stored path: each stored segment is split by the resource's key separator. */
  function keyIdFor(resource: Pick<Resource, 'namespace' | 'keySeparator'>, stored: readonly string[]): { namespace: string | undefined, path: string[] } {
    const separator = keySeparatorOf(resource, config.keySeparator)
    const logical = stored.flatMap(segment => splitKeyPath(segment, separator))
    if (namespaced)
      return { namespace: resource.namespace ?? config.namespace.default, path: logical }
    return {
      namespace: undefined,
      path: [
        ...resource.namespace
          ? resource.namespace.split('.')
          : [],
        ...logical,
      ],
    }
  }

  function keyFor(resource: Resource, stored: readonly string[]): KeyString {
    const { namespace, path } = keyIdFor(resource, stored)
    return joinKey(namespace, path, config.keySeparator)
  }

  /** Key path to stored path through the transforms that apply to a resource, last first. */
  function storedPathOf(ctx: { path: string, locale: LocaleCode, namespace: string | undefined }): (path: readonly string[]) => string[] {
    const active = transforms.filter(transform => transform.applies?.(ctx) !== false)
    if (active.length === 0)
      return path => [...path]
    return path => active.reduceRight<string[]>((current, transform) => transform.toStored(current, ctx), [...path])
  }

  /** What running an executed resource gave: its messages, or what it threw. */
  type Executed = { readonly value: unknown } | { readonly error: unknown }

  /** Runs an executed resource. A default export that is a function is a loader, called with the locale. */
  async function executeResource(candidate: Candidate, run: (path: string) => Promise<unknown>): Promise<Executed> {
    try {
      let value = await run(candidate.path)
      if (typeof value === 'function')
        value = await (value as (locale: LocaleCode) => unknown)(candidate.locale)
      return { value }
    }
    catch (error) {
      return { error }
    }
  }

  function parseResource(candidate: Candidate, text: string, executed?: Executed): ResourceState {
    const format = registry.formatFor(candidate.path, candidate.format)
    const id = resourceIdOf(candidate)
    const layer = candidate.layer ?? 'global'
    const owners = ownerList(layer, candidate.file, candidate.hosts)
    const resource: Resource = {
      id,
      path: candidate.path,
      locale: candidate.locale,
      namespace: candidate.namespace,
      layer,
      file: owners.length === 1
        ? owners[0]
        : undefined,
      hosts: owners.length > 1
        ? owners
        : undefined,
      format: format?.id ?? 'unknown',
      block: candidate.block,
      readonly: candidate.readonly || !format || (!format.edit && !format.serialize),
      finder: candidate.finder,
      ...candidate.keySeparator === undefined
        ? {}
        : { keySeparator: candidate.keySeparator },
    }
    const content = candidate.block
      ? text.slice(candidate.block.range.start, candidate.block.range.end)
      : text
    const offset = candidate.block?.range.start ?? 0
    const ctx = {
      path: candidate.path,
      locale: candidate.locale,
      namespace: candidate.namespace,
      indent: config.write.indent,
    }
    const base = {
      resource,
      execute: candidate.execute,
      hash: hashText(content),
      content,
      offset,
      toStored: storedPathOf(ctx),
    }
    if (!format && !executed) {
      return {
        ...base,
        tree: {},
        rawTree: {},
        ranges: new Map(),
        descriptions: new Map(),
        states: new Map(),
        labels: new Map(),
        error: errors.X18N2001({ path: candidate.path }),
      }
    }
    try {
      const parsed = executed
        ? fromExecuted(candidate, executed)
        : format!.parse(content, ctx)
      let tree: MessageTree = parsed.tree
      const descriptions = new Map(parsed.descriptions)
      for (const transform of transforms) {
        if (transform.applies?.(ctx) === false)
          continue
        tree = transform.read(tree, ctx)
        for (const [id, description] of transform.describe?.(parsed.tree, ctx) ?? [])
          descriptions.set(id, description)
      }
      if (!isMessageTree(tree))
        throw errors.X18N2003({ path: candidate.path })
      return {
        ...base,
        tree,
        rawTree: parsed.tree,
        ranges: parsed.ranges ?? new Map(),
        descriptions,
        states: parsed.states ?? new Map(),
        labels: parsed.labels ?? new Map(),
        error: undefined,
      }
    }
    catch (error) {
      const coded = isX18nError(error)
        ? error
        : errors.X18N2002({
            path: candidate.path,
            reason: error instanceof Error
              ? error.message
              : String(error),
            cause: error,
          })
      return {
        ...base,
        tree: {},
        rawTree: {},
        ranges: new Map(),
        descriptions: new Map(),
        states: new Map(),
        labels: new Map(),
        error: coded,
      }
    }
  }

  function fromExecuted(candidate: Candidate, executed: Executed): ParseResult {
    if ('error' in executed) {
      throw errors.X18N2005({
        path: candidate.path,
        reason: executed.error instanceof Error
          ? executed.error.message
          : String(executed.error),
        cause: executed.error,
      })
    }
    if (!isMessageTree(executed.value))
      throw errors.X18N2003({ path: candidate.path, reason: 'the executed module did not give an object of messages' })
    // A plain copy, so a module namespace or a frozen object does not leak into the project.
    return {
      tree: cloneTree(executed.value),
    }
  }

  function messagesIn(resource: Resource, text: string): ReadonlyMap<KeyString, MessageLeaf> | undefined {
    if (resource.block)
      return undefined
    const format = resource.format === 'unknown'
      ? undefined
      : resource.format
    // Old text cannot be run, so history reads every version statically.
    const state = parseResource({
      ...resource,
      format,
      block: undefined,
      execute: false,
    }, text)
    if (state.error)
      return undefined
    return new Map([
      ...walkLeaves(state.tree),
    ].map(leaf => [
      keyFor(state.resource, leaf.path),
      leaf.value,
    ]))
  }

  /** A path for a new resource, from the locale finders. */
  function newResourcePath(locale: LocaleCode, namespace: string | undefined, model: Resource | undefined): string | undefined {
    const ctx = finderContext()
    for (const finder of registry.finders) {
      const path = finder.resolveNew?.({ locale, namespace, model }, ctx)
      if (path)
        return path
    }
    return undefined
  }

  /** The file of one key, from the locale finders. */
  function keyFile(key: KeyString, locale: LocaleCode): KeyFile | undefined {
    const finders = registry.finders.filter(finder => finder.resolveKey)
    if (finders.length === 0)
      return undefined
    const ctx = finderContext()
    for (const finder of finders) {
      const file = finder.resolveKey?.({ key, locale }, ctx)
      if (file)
        return file
    }
    return undefined
  }

  function keysOfResource(state: ResourceState, joiner: string, hasTransforms: boolean): KeyString[] {
    const keys = new Set<KeyString>()
    indexResourceState(state, createMessageTable(), new Map(), hasTransforms, joiner, keys)
    return [...keys]
  }

  function rebuildHostFileTable(host: string, next: ReadonlyMap<string, ResourceState>, joiner: string, hasTransforms: boolean): MessageTable | undefined {
    const table = createMessageTable()
    let used = false
    for (const state of next.values()) {
      if (state.resource.layer !== 'file')
        continue
      const owners = resourceHosts(state.resource)
      if (!owners.includes(host))
        continue
      used = true
      if (owners.length === 1) {
        indexResourceState(state, table, new Map(), hasTransforms, joiner)
      }
      else {
        const own = createMessageTable()
        indexResourceState(state, own, new Map(), hasTransforms, joiner)
        mergeMessageTable(table, own)
      }
    }
    if (!used)
      return undefined
    finishMessageTable(table, config.keySeparator, config.usage.derivedKeys.length > 0, basesOf)
    return table
  }

  function rebuildHostNodes(host: string, next: ReadonlyMap<string, ResourceState>, joiner: string, hasTransforms: boolean): ResourceNode[] {
    const hostNodes: ResourceNode[] = []
    const nodeMap = new Map<string, ResourceNode[]>([
      [host, hostNodes],
    ])
    const scratch = createMessageTable()
    for (const state of next.values()) {
      if (state.resource.path === host)
        indexResourceState(state, scratch, nodeMap, hasTransforms, joiner)
    }
    return hostNodes
  }

  function addBlockLayer(list: FileLayer[], state: ResourceState): boolean {
    const owners = resourceHosts(state.resource)
    if (list.some(layer => layer.path === state.resource.path && layer.hosts.join('\u0000') === owners.join('\u0000')))
      return false
    list.push({ hosts: owners, path: state.resource.path, resource: state.resource.id })
    return true
  }

  function rebuildLayersForKey(next: ReadonlyMap<string, ResourceState>, key: KeyString, keysOf: (state: ResourceState) => KeyString[]): FileLayer[] {
    const rebuilt: FileLayer[] = []
    for (const state of next.values()) {
      if (state.resource.layer === 'file' && keysOf(state).includes(key))
        addBlockLayer(rebuilt, state)
    }
    return rebuilt
  }

  function patchLayerFor(key: KeyString, previous: readonly FileLayer[], changedIds: ReadonlySet<ResourceId>, newStates: readonly ResourceState[], newKeys: ReadonlyMap<ResourceId, KeyString[]>, rebuild: () => FileLayer[]): FileLayer[] {
    const kept = previous.filter(layer => !changedIds.has(layer.resource))
    const removed = kept.length !== previous.length
    let added = false
    for (const state of newStates) {
      if (state.resource.layer !== 'file' || !(newKeys.get(state.resource.id) ?? []).includes(key))
        continue
      if (addBlockLayer(kept, state))
        added = true
    }
    if (removed && !added)
      return rebuild()
    return kept
  }

  function patchBlockLayers(previous: ReadonlyMap<KeyString, readonly FileLayer[]>, touchedKeys: ReadonlySet<KeyString>, newKeys: ReadonlyMap<ResourceId, KeyString[]>, newStates: readonly ResourceState[], changedIds: ReadonlySet<ResourceId>, next: ReadonlyMap<string, ResourceState>, keysOf: (state: ResourceState) => KeyString[]): Map<KeyString, FileLayer[]> {
    const fileLayersByKey = new Map<KeyString, FileLayer[]>()
    for (const [key, layers] of previous)
      fileLayersByKey.set(key, [...layers])
    for (const key of touchedKeys) {
      const layers = patchLayerFor(key, fileLayersByKey.get(key) ?? [], changedIds, newStates, newKeys, () => rebuildLayersForKey(next, key, keysOf))
      if (layers.length > 0)
        fileLayersByKey.set(key, layers)
      else
        fileLayersByKey.delete(key)
    }
    return fileLayersByKey
  }

  function sameMessageContent(a: Message, b: Message): boolean {
    return Object.is(a.value, b.value)
      && a.description === b.description
      && a.state === b.state
      && a.label === b.label
  }

  function sameSet<T>(a: ReadonlySet<T>, b: ReadonlySet<T>): boolean {
    if (a.size !== b.size)
      return false
    for (const item of b) {
      if (!a.has(item))
        return false
    }
    return true
  }

  function sameKeyPaths(
    a: ReadonlyMap<KeyString, { namespace: string | undefined, path: string[] }>,
    b: ReadonlyMap<KeyString, { namespace: string | undefined, path: string[] }>,
  ): boolean {
    if (a.size !== b.size)
      return false
    for (const [key, bp] of b) {
      const ap = a.get(key)
      if (!ap || ap.namespace !== bp.namespace || ap.path.length !== bp.path.length)
        return false
      for (let i = 0; i < bp.path.length; i++) {
        if (ap.path[i] !== bp.path[i])
          return false
      }
    }
    return true
  }

  function diffResourcePair(
    before: ResourceState,
    after: ResourceState,
    joiner: string,
    hasTransforms: boolean,
  ): { readonly afterTable: MessageTable, readonly afterNodes: Map<string, ResourceNode[]>, readonly dirtyKeys: Set<KeyString> } | undefined {
    const beforeTable = createMessageTable()
    indexResourceState(before, beforeTable, undefined, hasTransforms, joiner)
    const afterTable = createMessageTable()
    const afterNodes = new Map<string, ResourceNode[]>()
    indexResourceState(after, afterTable, afterNodes, hasTransforms, joiner)
    if (beforeTable.messages.size !== afterTable.messages.size
      || beforeTable.hasSourceKeys !== afterTable.hasSourceKeys
      || !sameSet(beforeTable.parents, afterTable.parents)
      || !sameSet(beforeTable.arrays, afterTable.arrays)
      || (hasTransforms && !sameKeyPaths(beforeTable.keyPaths, afterTable.keyPaths))) {
      return undefined
    }
    const locale = after.resource.locale
    const dirtyKeys = new Set<KeyString>()
    for (const [key, afterByLocale] of afterTable.messages) {
      const beforeList = beforeTable.messages.get(key)?.get(locale)
      const afterList = afterByLocale.get(locale)
      if (!beforeList || !afterList || beforeList.length !== afterList.length)
        return undefined
      for (let i = 0; i < afterList.length; i++) {
        if (!sameMessageContent(beforeList[i]!, afterList[i]!)) {
          dirtyKeys.add(key)
          break
        }
      }
    }
    return { afterTable, afterNodes, dirtyKeys }
  }

  function patchGlobalNodes(
    previousNodes: ReadonlyMap<string, ResourceNode[]>,
    changedPaths: ReadonlySet<string>,
    diffs: readonly { readonly after: ResourceState, readonly afterNodes: Map<string, ResourceNode[]> }[],
    next: ReadonlyMap<string, ResourceState>,
    joiner: string,
    hasTransforms: boolean,
  ): Map<string, ResourceNode[]> {
    const nodes = new Map(previousNodes)
    for (const path of changedPaths) {
      let count = 0
      for (const state of next.values()) {
        if (state.resource.path === path)
          count++
      }
      const hostNodes = count === 1
        ? (diffs.find(d => d.after.resource.path === path)?.afterNodes.get(path) ?? [])
        : rebuildHostNodes(path, next, joiner, hasTransforms)
      if (hostNodes.length > 0)
        nodes.set(path, hostNodes)
      else
        nodes.delete(path)
    }
    return nodes
  }

  /** Patches global messages and nodes in place when a global resource edit kept its key/parent/array structure intact. */
  function patchGlobalResourceIndex(
    previous: ResourceIndex,
    oldStates: readonly ResourceState[],
    next: ReadonlyMap<string, ResourceState>,
  ): { readonly index: ResourceIndex, readonly dirtyKeys: ReadonlySet<KeyString>, readonly changedPaths: ReadonlySet<string> } | undefined {
    const joiner = keyJoiner(config.keySeparator)
    const hasTransforms = transforms.length > 0
    const diffs: { readonly after: ResourceState, readonly afterTable: MessageTable, readonly afterNodes: Map<string, ResourceNode[]> }[] = []
    const dirtyKeys = new Set<KeyString>()
    const changedPaths = new Set<string>()
    for (const before of oldStates) {
      const after = next.get(before.resource.id)
      if (!after)
        return undefined
      const diff = diffResourcePair(before, after, joiner, hasTransforms)
      if (!diff)
        return undefined
      diffs.push({ after, afterTable: diff.afterTable, afterNodes: diff.afterNodes })
      for (const key of diff.dirtyKeys)
        dirtyKeys.add(key)
      changedPaths.add(after.resource.path)
    }
    for (const { after, afterTable } of diffs) {
      const locale = after.resource.locale
      const id = after.resource.id
      for (const [key, afterByLocale] of afterTable.messages) {
        const afterMsg = afterByLocale.get(locale)![0]!
        const targetByLocale = previous.global.messages.get(key)
        const existing = targetByLocale?.get(locale)
        if (!targetByLocale || !existing)
          return undefined
        targetByLocale.set(locale, existing.length === 1
          ? [afterMsg]
          : existing.map(item => item.resource === id
              ? afterMsg
              : item))
      }
    }
    const nodes = patchGlobalNodes(previous.nodes, changedPaths, diffs, next, joiner, hasTransforms)
    return {
      index: {
        ...previous,
        nodes,
        nodesByKey: patchNodesByKey(previous.nodesByKey, previous.nodes, nodes, changedPaths),
      },
      dirtyKeys,
      changedPaths,
    }
  }

  /** Rebuilds only the file tables, nodes and layer entries a local block change touched, keeping the rest of the index. */
  function patchBlockResourceIndex(previous: ResourceIndex, oldStates: readonly ResourceState[], newStates: readonly ResourceState[], next: ReadonlyMap<string, ResourceState>, hosts: ReadonlySet<string>): { readonly index: ResourceIndex, readonly dirtyKeys: ReadonlySet<KeyString>, readonly keySetUnchanged: boolean } {
    const joiner = keyJoiner(config.keySeparator)
    const hasTransforms = transforms.length > 0
    let keySetUnchanged = oldStates.length === newStates.length
    let dirtyKeys: Set<KeyString> | undefined
    if (keySetUnchanged) {
      const valueDirty = new Set<KeyString>()
      for (const before of oldStates) {
        const after = next.get(before.resource.id)
        if (!after || before.error || after.error || before.resource.locale !== after.resource.locale || before.resource.namespace !== after.resource.namespace || before.resource.keySeparator !== after.resource.keySeparator) {
          keySetUnchanged = false
          break
        }
        const diff = diffResourcePair(before, after, joiner, hasTransforms)
        if (!diff) {
          keySetUnchanged = false
          break
        }
        for (const key of diff.dirtyKeys)
          valueDirty.add(key)
      }
      if (keySetUnchanged)
        dirtyKeys = valueDirty
    }
    const files = new Map(previous.files)
    const nodes = new Map(previous.nodes)
    for (const host of hosts) {
      const table = rebuildHostFileTable(host, next, joiner, hasTransforms)
      if (table)
        files.set(host, table)
      else
        files.delete(host)
      const hostNodes = rebuildHostNodes(host, next, joiner, hasTransforms)
      if (hostNodes.length > 0)
        nodes.set(host, hostNodes)
      else
        nodes.delete(host)
    }
    const nodesByKey = patchNodesByKey(previous.nodesByKey, previous.nodes, nodes, hosts)
    if (keySetUnchanged && dirtyKeys) {
      return {
        index: {
          global: previous.global,
          files,
          nodes,
          fileLayersByKey: previous.fileLayersByKey,
          nodesByKey,
        },
        dirtyKeys,
        keySetUnchanged: true,
      }
    }
    const oldKeys = new Map<ResourceId, KeyString[]>(oldStates.map(state => [
      state.resource.id,
      keysOfResource(state, joiner, hasTransforms),
    ]))
    const newKeys = new Map<ResourceId, KeyString[]>(newStates.map(state => [
      state.resource.id,
      keysOfResource(state, joiner, hasTransforms),
    ]))
    const changedIds = new Set([
      ...oldKeys.keys(),
      ...newKeys.keys(),
    ])
    const allTouchedKeys = new Set([
      ...[
        ...oldKeys.values(),
      ].flat(),
      ...[
        ...newKeys.values(),
      ].flat(),
    ])
    return {
      index: {
        global: previous.global,
        files,
        nodes,
        fileLayersByKey: patchBlockLayers(previous.fileLayersByKey, allTouchedKeys, newKeys, newStates, changedIds, next, state => keysOfResource(state, joiner, hasTransforms)),
        nodesByKey,
      },
      dirtyKeys: allTouchedKeys,
      keySetUnchanged: false,
    }
  }

  type ResourceChangeKind = 'none' | 'block' | 'global' | 'global-keys' | 'full'

  /** Classifies a resource update so local block edits and value-only global locale edits can patch incrementally. */
  function classifyResourceChange(next: ReadonlyMap<string, ResourceState>, reread: ReadonlySet<string> | 'all'): { readonly kind: ResourceChangeKind, readonly changedOld: ResourceState[], readonly changedNew: ResourceState[] } {
    const changedOld: ResourceState[] = []
    const changedNew: ResourceState[] = []
    if (resourceIndex === undefined || reread === 'all')
      return { kind: 'full', changedOld, changedNew }
    const ids = new Set([
      ...resourceStates.keys(),
      ...next.keys(),
    ])
    for (const id of ids) {
      const before = resourceStates.get(id)
      const after = next.get(id)
      if (before === after)
        continue
      if (before !== undefined)
        changedOld.push(before)
      if (after !== undefined)
        changedNew.push(after)
    }
    if (changedOld.length === 0 && changedNew.length === 0)
      return { kind: 'none', changedOld, changedNew }
    const changed = [
      ...changedOld,
      ...changedNew,
    ]
    const localFile = (resource: Resource): boolean => resource.layer === 'file' && resource.hosts === undefined && resource.file !== undefined && resource.file === resource.path && reread.has(resource.path)
    if (changed.every(state => localFile(state.resource)))
      return { kind: 'block', changedOld, changedNew }
    if (changedOld.length === changedNew.length && changedOld.every((before) => {
      const after = next.get(before.resource.id)
      return after !== undefined
        && !before.error
        && !after.error
        && before.resource.layer === 'global'
        && after.resource.layer === 'global'
        && before.resource.path === after.resource.path
        && reread.has(after.resource.path)
        && before.resource.locale === after.resource.locale
        && before.resource.namespace === after.resource.namespace
        && before.resource.keySeparator === after.resource.keySeparator
    })) {
      return { kind: 'global', changedOld, changedNew }
    }
    return { kind: 'full', changedOld, changedNew }
  }

  /** Recomputes the locales and fallbacks from the current resources. */
  function resolveResourceLocales(): void {
    const found = [
      ...new Set([
        ...resourceStates.values(),
      ].map(state => state.resource.locale)),
    ]
    sourceLocale = config.sourceLocale
    if (!found.includes(sourceLocale) && config.origins.sourceLocale === undefined && found.length > 0)
      sourceLocale = found.find(code => code.toLowerCase().startsWith('en')) ?? [...found].sort()[0]!
    locales = [
      sourceLocale,
      ...found.filter(code => code !== sourceLocale).sort(),
    ]
    if (!found.includes(sourceLocale) && found.length === 0)
      locales = [sourceLocale]
    fallbacks = resolveFallbacks(config.localeFallbacks, locales, sourceLocale)
  }

  function sameLocaleSetup(
    previousNamespaced: boolean,
    previousLocale: LocaleCode,
    previousLocales: readonly LocaleCode[],
    previousFallbacks: Readonly<Record<LocaleCode, LocaleCode>>,
  ): boolean {
    return previousNamespaced === namespaced
      && previousLocale === sourceLocale
      && previousLocales.length === locales.length
      && previousLocales.every((locale, i) => locale === locales[i])
      && Object.keys(previousFallbacks).length === Object.keys(fallbacks).length
      && Object.entries(previousFallbacks).every(([locale, fallback]) => fallbacks[locale] === fallback)
  }

  function partitionCandidates(candidates: readonly Candidate[], reread: ReadonlySet<string> | 'all'): {
    readonly order: { id: string, previous: ResourceState | undefined }[]
    readonly pending: { candidate: Candidate, id: string, text: string }[]
  } {
    // Kept in candidate order, which callers see; a pending entry is parsed once executed files have run.
    const order: { id: string, previous: ResourceState | undefined }[] = []
    const pending: { candidate: Candidate, id: string, text: string }[] = []
    for (const candidate of candidates) {
      const text = fileTexts.get(candidate.path)
      if (text === undefined)
        continue
      const id = resourceIdOf(candidate)
      const previous = resourceStates.get(id)
      // An executed file also re-runs when it is reread, since what it imports may have changed.
      const isReread = reread === 'all' || reread.has(candidate.path)
      const rerun = candidate.execute && isReread
      const hosts = ownerList(candidate.layer ?? 'global', candidate.file, candidate.hosts)
      const sameHosts = previous === undefined || resourceHosts(previous.resource).join('\u0000') === hosts.join('\u0000')
      const sameMeta = previous !== undefined
        && !rerun
        && sameHosts
        && previous.execute === candidate.execute
        && previous.resource.locale === candidate.locale
        && previous.resource.namespace === candidate.namespace
        && previous.resource.keySeparator === candidate.keySeparator
        && previous.offset === (candidate.block?.range.start ?? 0)
      if (sameMeta && !isReread && previous.resource.block?.range.end === candidate.block?.range.end) {
        order.push({ id, previous })
        continue
      }
      const content = candidate.block
        ? text.slice(candidate.block.range.start, candidate.block.range.end)
        : text
      if (sameMeta && previous.hash === hashText(content)) {
        order.push({ id, previous })
      }
      else {
        order.push({ id, previous: undefined })
        pending.push({ candidate, id, text })
      }
    }
    return { order, pending }
  }

  function preserveUsageCacheOnGlobalResourceChange(): void {
    for (const state of files.values()) {
      if (usageKeyDependents.has(state))
        resolved.delete(state)
    }
    resolver = createUsageResolver(config, namespaced, normalizers)
    resourceIndex = undefined
    usageIndex = undefined
    invalidateReach('all')
    markDirtyResourceKeys('all')
    markDirtyUsageFiles('all')
    markChangedResourcePaths('all')
  }

  /** True when every changed resource is an existing global file that still parsed, so the usage index can stay. */
  function canKeepUsageOnGlobalKeySetChange(
    changedOld: readonly ResourceState[],
    next: ReadonlyMap<string, ResourceState>,
  ): boolean {
    if (changedOld.length === 0)
      return false
    for (const before of changedOld) {
      const after = next.get(before.resource.id)
      if (!after || before.error || after.error)
        return false
      if (before.resource.layer !== 'global' || after.resource.layer !== 'global')
        return false
      if (before.resource.path !== after.resource.path)
        return false
    }
    return true
  }

  function collectResourceKeys(states: readonly ResourceState[], into: Set<KeyString>): void {
    const joiner = keyJoiner(config.keySeparator)
    const hasTransforms = transforms.length > 0
    for (const state of states) {
      for (const key of keysOfResource(state, joiner, hasTransforms))
        into.add(key)
    }
  }

  function refreshUndefinedAndSubtree(ui: UsageIndex): void {
    const r = resIdx()
    ui.undefinedByFile.clear()
    ui.subtreeCount.clear()
    for (const [path, list] of ui.usagesByFile) {
      let fileUndefined: Usage[] | undefined
      for (const usage of list) {
        if (usage.dynamic === 'unknown' || usage.key === undefined)
          continue
        if (usage.dynamic === 'prefix')
          continue
        if (usage.subtree || r.global.arrays.has(usage.key))
          incrementCount(ui.subtreeCount, usage.key)
        if (!isKeyDefined(r, usage)) {
          fileUndefined ??= []
          fileUndefined.push(usage)
        }
      }
      if (fileUndefined)
        ui.undefinedByFile.set(path, fileUndefined)
    }
    ui.undefinedVersion++
    ui.subtreeVersion++
    ui.structuralUsageChange = true
    ui.cachedUndefinedUsages = undefined
  }

  /**
   * Rebuilds the resource index after a global key-set or structure change, and keeps the usage index.
   * Key-dependent files are re-resolved; undefined and subtree maps are refreshed from the kept usages.
   */
  function refreshUsageAfterGlobalKeySetChange(
    changedOld: readonly ResourceState[],
    changedNew: readonly ResourceState[],
  ): Set<KeyString> {
    const dirtyKeys = new Set<KeyString>()
    collectResourceKeys(changedOld, dirtyKeys)
    collectResourceKeys(changedNew, dirtyKeys)
    resourceIndex = buildResourceIndex()
    const ui = usageIndex
    const reResolved: string[] = []
    for (const [path, state] of files) {
      if (!usageKeyDependents.has(state))
        continue
      resolved.delete(state)
      reResolved.push(path)
      if (!ui)
        continue
      addUsageKeys(dirtyKeys, removeFileFromUsageIndex(ui, path))
      addUsageKeys(dirtyKeys, addFileToUsageIndex(ui, path, state, true))
    }
    if (reResolved.length > 0)
      invalidateReach(reResolved)
    if (ui) {
      refreshUndefinedAndSubtree(ui)
      for (const key of dirtyKeys)
        ui.dirtyUsageKeys.add(key)
    }
    markDirtyResourceKeys(dirtyKeys)
    markChangedResourcePaths([
      ...new Set([
        ...changedOld.map(state => state.resource.path),
        ...changedNew.map(state => state.resource.path),
      ]),
    ])
    if (reResolved.length > 0)
      markDirtyUsageFiles(reResolved)
    usageRevision++
    return dirtyKeys
  }

  function resetUsageAfterFullResourceChange(): void {
    resolver = createUsageResolver(config, namespaced, normalizers)
    resolved = new WeakMap()
    resourceIndex = undefined
    usageIndex = undefined
    invalidateReach('all')
    markDirtyResourceKeys('all')
    markDirtyUsageFiles('all')
    markChangedResourcePaths('all')
  }

  function applyResourcePatch(
    initialKind: ResourceChangeKind,
    priorIndex: ResourceIndex | undefined,
    changedOld: readonly ResourceState[],
    changedNew: readonly ResourceState[],
    next: ReadonlyMap<string, ResourceState>,
    globalOnly: boolean,
  ): { readonly kind: ResourceChangeKind, readonly keySetChanged: boolean } {
    if (initialKind === 'global' && priorIndex !== undefined) {
      const patched = patchGlobalResourceIndex(priorIndex, changedOld, next)
      if (patched) {
        resourceIndex = patched.index
        markDirtyResourceKeys(patched.dirtyKeys)
        markChangedResourcePaths(patched.changedPaths)
        return { kind: 'global', keySetChanged: false }
      }
      if (canKeepUsageOnGlobalKeySetChange(changedOld, next) && changedOld.length === changedNew.length) {
        refreshUsageAfterGlobalKeySetChange(changedOld, changedNew)
        return { kind: 'global-keys', keySetChanged: true }
      }
    }
    if (initialKind === 'block' && priorIndex !== undefined) {
      const hosts = new Set([
        ...changedOld.map(state => state.resource.path),
        ...changedNew.map(state => state.resource.path),
      ])
      const patched = patchBlockResourceIndex(priorIndex, changedOld, changedNew, next, hosts)
      resourceIndex = patched.index
      for (const host of hosts) {
        const fileState = files.get(host)
        if (fileState)
          resolved.delete(fileState)
      }
      invalidateReach(hosts)
      markDirtyResourceKeys(patched.dirtyKeys)
      markChangedResourcePaths(hosts)
      return { kind: 'block', keySetChanged: !patched.keySetUnchanged }
    }
    if (globalOnly) {
      preserveUsageCacheOnGlobalResourceChange()
      return { kind: 'full', keySetChanged: true }
    }
    resetUsageAfterFullResourceChange()
    return { kind: 'full', keySetChanged: true }
  }

  async function loadResources(candidates: readonly Candidate[], reread: ReadonlySet<string> | 'all'): Promise<ResourceChangeKind> {
    const next = new Map<string, ResourceState>()
    const paths = [
      ...new Set(candidates.map(c => c.path)),
    ]
    await forEachLimit(paths, ioConcurrency, async (path) => {
      if (reread === 'all' || reread.has(path) || !fileTexts.has(path)) {
        const text = await readHostFile(path)
        if (text === undefined)
          fileTexts.delete(path)
        else
          fileTexts.set(path, text)
      }
    })
    const previousNamespaced = namespaced
    namespaced = config.namespace.separator !== '.' && candidates.some(c => c.namespace !== undefined)
    const formatsToLoad = reread === 'all'
      ? candidates
      : candidates.filter(candidate => reread.has(candidate.path) || !resourceStates.has(resourceIdOf(candidate)))
    if (formatsToLoad.length > 0)
      await Promise.all(formatsToLoad.map(candidate => registry.loadFormatFor(candidate.path, candidate.format)))
    const { order, pending } = partitionCandidates(candidates, reread)
    const run = host.executeModule
    const executed = new Map<string, Executed>()
    if (run) {
      await forEachLimit(pending.filter(item => item.candidate.execute && !item.candidate.block), ioConcurrency, async (item) => {
        executed.set(item.id, await executeResource(item.candidate, run))
      })
    }
    const parsed = new Map(pending.map(({ candidate, id, text }) => [
      id,
      parseResource(candidate, text, executed.get(id)),
    ]))
    for (const { id, previous } of order)
      next.set(id, previous ?? parsed.get(id)!)
    const change = classifyResourceChange(next, reread)
    const priorIndex = resourceIndex
    resourceStates.clear()
    resourcePathsSet.clear()
    blockPathsSet.clear()
    for (const [id, state] of next) {
      resourceStates.set(id, state)
      resourcePathsSet.add(state.resource.path)
      if (state.resource.block)
        blockPathsSet.add(state.resource.path)
    }
    if (change.kind === 'none' && previousNamespaced === namespaced) {
      textRevision++
      return 'none'
    }

    const previousLocale = sourceLocale
    const previousLocales = [...locales]
    const previousFallbacks = fallbacks
    resolveResourceLocales()
    const initialKind: ResourceChangeKind = sameLocaleSetup(previousNamespaced, previousLocale, previousLocales, previousFallbacks)
      ? change.kind
      : 'full'
    const globalOnly = previousNamespaced === namespaced
      && previousLocale === sourceLocale
      && (change.changedOld.length > 0 || change.changedNew.length > 0)
      && change.changedOld.every(state => state.resource.layer === 'global')
      && change.changedNew.every(state => state.resource.layer === 'global')
    const { kind, keySetChanged } = applyResourcePatch(initialKind, priorIndex, change.changedOld, change.changedNew, next, globalOnly)
    if (keySetChanged)
      resourceKeySetRevision++
    resourceRevision++
    textRevision++
    if (kind === 'full' || keySetChanged) {
      // The planner is synchronous: a new file's format has to be loaded before it asks for it.
      const namespaces = new Set([
        undefined,
        ...[
          ...resourceStates.values(),
        ].map(state => state.resource.namespace),
      ])
      await Promise.all([...namespaces].map((namespace) => {
        const path = newResourcePath(sourceLocale, namespace, undefined)
        return path
          ? registry.loadFormatFor(path)
          : undefined
      }))
    }
    return kind
  }

  // ---- Scanning ----

  function setFileState(path: string, state: FileState): void {
    const previous = files.get(path)
    const existed = previous !== undefined
    files.set(path, state)
    if (!existed)
      sortedFilePaths = undefined
    textRevision++
    const hadError = scanErrorPaths.has(path)
    const hasError = state.error !== undefined
    if (hasError !== hadError || (hasError && (previous?.error?.code !== state.error?.code || previous?.error?.message !== state.error?.message))) {
      if (hasError)
        scanErrorPaths.add(path)
      else
        scanErrorPaths.delete(path)
      scanErrorRevision++
    }
    const hadHard = hardStringPaths.has(path)
    const hasHard = (state.result.hardStrings?.length ?? 0) > 0
    if (hasHard)
      hardStringPaths.add(path)
    else if (hadHard)
      hardStringPaths.delete(path)
    if (hasHard || hadHard)
      hardStringsRevision++
  }

  function clearUsageDependencies(path: string): void {
    const targets = dependentTargets.get(path)
    if (targets) {
      for (const target of targets) {
        const dependents = targetDependents.get(target)
        if (!dependents)
          continue
        dependents.delete(path)
        if (dependents.size === 0)
          targetDependents.delete(target)
      }
      dependentTargets.delete(path)
    }
    projectDependents.delete(path)
  }

  function setUsageDependencies(path: string, targets: ReadonlySet<string>, projectDependent: boolean): void {
    clearUsageDependencies(path)
    if (targets.size > 0) {
      dependentTargets.set(path, new Set(targets))
      for (const target of targets) {
        let dependents = targetDependents.get(target)
        if (!dependents) {
          dependents = new Set()
          targetDependents.set(target, dependents)
        }
        dependents.add(path)
      }
    }
    if (projectDependent)
      projectDependents.add(path)
  }

  function refreshUsageRevision(): boolean {
    if (usageRevisions.length === 0)
      return false
    const context = {
      config,
      host,
      cache: finderCacheApi,
      revision: textRevision,
      text: (file: string) => files.get(file)?.text,
      sourcePaths: () => getSortedFilePaths(),
    }
    const next = usageRevisions.map(revision => revision(context))
    const changed = !usageRevisionReady
      || next.length !== lastUsageRevision.length
      || next.some((value, index) => !Object.is(value, lastUsageRevision[index]))
    usageRevisionReady = true
    lastUsageRevision = next
    return changed
  }

  function deleteFileState(path: string): boolean {
    if (!files.delete(path))
      return false
    clearUsageDependencies(path)
    sortedFilePaths = undefined
    textRevision++
    if (scanErrorPaths.delete(path))
      scanErrorRevision++
    if (hardStringPaths.delete(path))
      hardStringsRevision++
    return true
  }

  async function scanOne(file: SourceFile): Promise<ScanResult> {
    const scanners = await registry.loadScannersFor(file.path)
    let usages: ScanResult['usages'][number][]
    let scopes: NonNullable<ScanResult['scopes']>[number][]
    let keySlots: TextRange[]
    let hardStrings: HardString[]
    if (scanners.length === 1) {
      const result = await scanners[0]!.scan(file, { config, calls: activeCalls })
      usages = [...result.usages]
      scopes = result.scopes
        ? [...result.scopes]
        : []
      keySlots = result.keySlots
        ? [...result.keySlots]
        : []
      hardStrings = result.hardStrings
        ? [...result.hardStrings]
        : []
    }
    else {
      usages = []
      scopes = []
      keySlots = []
      hardStrings = []
      for (const scanner of scanners) {
        const result = await scanner.scan(file, { config, calls: activeCalls })
        usages.push(...result.usages)
        if (result.scopes)
          scopes.push(...result.scopes)
        if (result.keySlots)
          keySlots.push(...result.keySlots)
        if (result.hardStrings)
          hardStrings.push(...result.hardStrings)
      }
    }
    const suppressed = suppressedRanges(file.text)
    const hasSuppressed = suppressed.length > 0
    let kept: ScanResult['usages'][number][]
    if (usages.length <= 1 && !hasSuppressed) {
      kept = usages
    }
    else {
      const seen = new Set<string>()
      kept = usages.filter((usage) => {
        const id = `${usage.range.start}:${usage.range.end}`
        if (seen.has(id))
          return false
        seen.add(id)
        return !hasSuppressed || !suppressed.some(range => usage.range.start >= range.start && usage.range.end <= range.end)
      })
      if (kept.length > 1)
        kept.sort((a, b) => a.range.start - b.range.start)
    }
    return {
      usages: kept,
      scopes,
      keySlots,
      hardStrings,
    }
  }

  async function rescanAfterIgnoreChange(paths: ReadonlySet<string>, deletedPaths: string[], scannedPaths: string[]): Promise<void> {
    if (![...paths].some(isGitignorePath))
      return
    // Re-list once, then only drop files the new rules hide and scan files the new rules reveal.
    const eligible = new Set((await host.glob(config.usage.include, { ignore: config.usage.exclude, gitignore: config.usage.gitignore }))
      .filter(path => registry.scannersFor(path).length > 0))
    for (const path of [
      ...files.keys(),
    ]) {
      if (!eligible.has(path) && deleteFileState(path))
        deletedPaths.push(path)
    }
    scannedPaths.push(...await scanPaths([...eligible].filter(path => !files.has(path))))
  }

  async function usagePathOpen(path: string): Promise<boolean> {
    if (!config.usage.gitignore)
      return true
    // `path` is a literal file name. Passing it to `glob` would treat `[id]` as a character class.
    if (host.isIgnored)
      return !(await host.isIgnored(path))
    openUsagePaths ??= new Set(await host.glob(config.usage.include, { ignore: config.usage.exclude, gitignore: true }))
    return openUsagePaths.has(path)
  }

  function ignoreRulesChanged(events: readonly FileEvent[]): boolean {
    return events.some(event => event.type !== 'change' || isGitignorePath(event.path))
  }

  /** Directory listings and ignore rules stay cached until a create, delete, or `.gitignore` edit can change them. */
  function refreshHostCaches(events: readonly FileEvent[]): void {
    if (!ignoreRulesChanged(events))
      return
    host.invalidateTree?.()
    openUsagePaths = undefined
  }

  /** Source files the current ignore rules still allow, dropping ones that `.gitignore` now hides. */
  async function collectScanTargets(paths: ReadonlySet<string>, ignoredLoaded: string[], ignoreRulesStable: boolean): Promise<string[]> {
    const scanTargets: string[] = []
    for (const path of paths) {
      if (usageEligible(path)) {
        if (!config.usage.gitignore || (ignoreRulesStable && files.has(path))) {
          scanTargets.push(path)
          continue
        }
        if (await usagePathOpen(path))
          scanTargets.push(path)
        else if (files.has(path))
          ignoredLoaded.push(path)
        continue
      }
      if (files.has(path))
        scanTargets.push(path)
    }
    return scanTargets
  }

  async function scanPaths(paths: readonly string[]): Promise<string[]> {
    const pending: { readonly file: SourceFile, readonly hash: string }[] = []
    const cacheKeys = new Map<string, string>()
    const changed: string[] = []
    await forEachLimit(paths, ioConcurrency, async (path) => {
      const text = await readHostFile(path, true)
      if (text === undefined) {
        if (deleteFileState(path))
          changed.push(path)
        return
      }
      const hash = hashText(text)
      const previous = files.get(path)
      if (previous?.hash === hash)
        return
      if (host.cache) {
        const cacheKey = `scan:${scanSignature}:${path}:${hash}`
        cacheKeys.set(path, cacheKey)
        const cached = await host.cache.get(cacheKey)
        const result = cached === undefined
          ? undefined
          : parseJson<ScanResult>(cached)
        if (result !== undefined) {
          setFileState(path, {
            hash,
            text,
            result,
            error: undefined,
          }) // written by this function below
          changed.push(path)
          return
        }
      }
      pending.push({
        file: {
          path,
          text,
          extension: extensionOf(path),
        },
        hash,
      })
    })

    const store = (file: SourceFile, hash: string, result: ScanResult | undefined, error?: X18nError): void => {
      setFileState(file.path, {
        hash,
        text: file.text,
        result: result ?? { usages: [] },
        error,
      })
      changed.push(file.path)
      const cacheKey = cacheKeys.get(file.path)
      if (result && cacheKey && host.cache)
        void host.cache.set(cacheKey, JSON.stringify(result))
    }

    await forEachLimit(pending, ioConcurrency, async ({ file, hash }) => {
      try {
        store(file, hash, await scanOne(file))
      }
      catch (error) {
        store(file, hash, undefined, errors.X18N3001({
          path: file.path,
          reason: error instanceof Error
            ? error.message
            : String(error),
          cause: error,
        }))
      }
    })
    return changed
  }

  async function scanAll(): Promise<void> {
    if (registry.scanners.length === 0)
      return
    const include = pathMatcher(config.usage.include)
    const exclude = pathMatcher(config.usage.exclude)
    usageEligible = path => registry.scannersFor(path).length > 0 && include(path) && !exclude(path)
    const paths = (await host.glob(config.usage.include, { ignore: config.usage.exclude, gitignore: config.usage.gitignore }))
      .filter(path => registry.scannersFor(path).length > 0)
    await scanPaths(paths)
    // A full scan rewrites every entry this config can use, so the ones it did not read are stale.
    void host.cache?.prune?.('scan:')
  }

  // ---- Indexes (rebuilt lazily; source edits update the usage index incrementally) ----

  function getSortedFilePaths(): readonly string[] {
    sortedFilePaths ??= [
      ...files.keys(),
    ].sort(comparePath)
    return sortedFilePaths
  }

  function indexResourceState(
    state: ResourceState,
    table: MessageTable,
    nodes: Map<string, ResourceNode[]> | undefined,
    hasTransforms: boolean,
    configJoiner: string,
    keys?: Set<KeyString>,
  ): void {
    const { messages, keyPaths, parents, arrays } = table
    const { resource } = state
    let fileNodes: ResourceNode[] | undefined
    if (nodes !== undefined) {
      fileNodes = nodes.get(resource.path) ?? []
      nodes.set(resource.path, fileNodes)
    }
    const offset = state.offset
    const separator = keySeparatorOf(resource, config.keySeparator)
    const ns = namespaced
      ? resource.namespace ?? config.namespace.default
      : undefined
    const nsPrefixSegments = !namespaced && resource.namespace
      ? resource.namespace.split('.')
      : undefined
    let hasSourceKeys = false
    let needsExtraParents = Boolean(nsPrefixSegments && nsPrefixSegments.length > 0)
    const basePrefix = namespaced
      ? (ns === undefined
          ? ''
          : `${ns}:`)
      : (nsPrefixSegments
          ? `${nsPrefixSegments.join(configJoiner)}${configJoiner}`
          : '')
    const isSource = resource.locale === sourceLocale
    const recordLeaf = (key: KeyString, child: MessageLeaf, storedPath: string[], id: string, range: { readonly key: TextRange, readonly value: TextRange } | undefined, path: string[], splitHere: boolean): void => {
      keys?.add(key)
      if (isSource)
        hasSourceKeys = true
      let byLocale = messages.get(key)
      if (!byLocale) {
        byLocale = new Map<LocaleCode, Message[]>()
        messages.set(key, byLocale)
      }
      let list = byLocale.get(resource.locale)
      if (!list) {
        list = []
        byLocale.set(resource.locale, list)
      }
      list.push(buildLeafMessage(state, key, child, storedPath, id, range))
      if (!keyPaths.has(key)) {
        keyPaths.set(key, !splitHere && !nsPrefixSegments
          ? { namespace: ns, path }
          : keyIdFor(resource, path))
      }
    }
    const recordNode = (key: KeyString, range: NodeRange | undefined, leaf: boolean): void => {
      if (range && fileNodes !== undefined) {
        fileNodes.push({
          key,
          range,
          leaf,
          locale: resource.locale,
          path: resource.path,
        })
      }
    }
    const visit = (tree: MessageTree | readonly MessageNode[], stored: string[], keyPrefix: string, idPrefix: string, hasSplit: boolean): void => {
      for (const [segment, child] of Object.entries(tree)) {
        const path = [...stored, segment]
        const segSplits = separator !== false && segment.includes(separator)
        const splitHere = hasSplit || segSplits
        if (segSplits)
          needsExtraParents = true
        const key = !splitHere && separator === config.keySeparator
          ? (keyPrefix
              ? `${keyPrefix}${configJoiner}${segment}`
              : `${basePrefix}${segment}`)
          : keyFor(resource, path)
        const storedPath = hasTransforms
          ? state.toStored(path)
          : path
        const id = hasTransforms
          ? pathId(storedPath)
          : (idPrefix
              ? `${idPrefix}\u0000${segment}`
              : segment)
        const range = shiftNodeRange(state.ranges.get(id), offset)
        const leaf = isMessageLeaf(child)
        recordNode(key, range, leaf)
        if (leaf) {
          recordLeaf(key, child, storedPath, id, range, path, splitHere)
        }
        else {
          parents.add(key)
          if (Array.isArray(child))
            arrays.add(key)
          visit(child, path, key, id, splitHere)
        }
      }
    }
    visit(state.tree, [], '', '', false)
    table.hasSourceKeys ||= hasSourceKeys
    table.needsExtraParents ||= needsExtraParents
  }

  function createMessageTable(): MessageTable {
    return {
      messages: new Map(),
      keyPaths: new Map(),
      parents: new Set(),
      arrays: new Set(),
      derived: new Map(),
      hasSourceKeys: false,
      needsExtraParents: false,
    }
  }

  function buildResourceIndex(): ResourceIndex {
    const nodes = new Map<string, ResourceNode[]>()
    const hasTransforms = transforms.length > 0
    const configJoiner = keyJoiner(config.keySeparator)
    const global = createMessageTable()
    const files = new Map<string, MessageTable>()
    const fileLayersByKey = new Map<KeyString, FileLayer[]>()
    const tableFor = (host: string): MessageTable => {
      let table = files.get(host)
      if (!table) {
        table = createMessageTable()
        files.set(host, table)
      }
      return table
    }
    for (const state of resourceStates.values()) {
      const { resource } = state
      if (resource.layer !== 'file') {
        indexResourceState(state, global, nodes, hasTransforms, configJoiner)
        continue
      }
      const hosts = resourceHosts(resource)
      if (hosts.length === 0)
        continue
      const keys = new Set<KeyString>()
      if (hosts.length === 1) {
        indexResourceState(state, tableFor(hosts[0]!), nodes, hasTransforms, configJoiner, keys)
      }
      else {
        const own = createMessageTable()
        indexResourceState(state, own, nodes, hasTransforms, configJoiner, keys)
        for (const host of hosts)
          mergeMessageTable(tableFor(host), own)
      }
      for (const key of keys) {
        const list = fileLayersByKey.get(key) ?? []
        if (!list.some(item => item.path === resource.path && item.hosts.join('\u0000') === hosts.join('\u0000'))) {
          const layer: FileLayer = { hosts, path: resource.path, resource: resource.id }
          list.push(layer)
        }
        fileLayersByKey.set(key, list)
      }
    }
    const hasDerived = config.usage.derivedKeys.length > 0
    finishMessageTable(global, config.keySeparator, hasDerived, basesOf)
    for (const table of files.values())
      finishMessageTable(table, config.keySeparator, hasDerived, basesOf)
    return {
      global,
      files,
      nodes,
      fileLayersByKey,
      nodesByKey: indexNodesByKey(nodes),
    }
  }

  function mergeInvalidation<T>(current: 'all' | Set<T> | undefined, items: Iterable<T> | 'all'): 'all' | Set<T> {
    if (items === 'all' || current === 'all')
      return 'all'
    const next = current ?? new Set<T>()
    for (const item of items)
      next.add(item)
    return next
  }

  function invalidateReach(paths: Iterable<string> | 'all'): void {
    reachInvalidation = mergeInvalidation(reachInvalidation, paths)
  }

  function markDirtyResourceKeys(keys: Iterable<KeyString> | 'all'): void {
    dirtyResourceKeys = mergeInvalidation(dirtyResourceKeys, keys)
  }

  function markDirtyUsageFiles(paths: Iterable<string> | 'all'): void {
    dirtyUsageFiles = mergeInvalidation(dirtyUsageFiles, paths)
  }

  function markChangedResourcePaths(paths: Iterable<string> | 'all'): void {
    changedResourcePaths = mergeInvalidation(changedResourcePaths, paths)
  }

  function resIdx(): ResourceIndex {
    return resourceIndex ??= buildResourceIndex()
  }

  function hasIndexedKey(key: KeyString, file?: string): boolean {
    const own = file === undefined
      ? undefined
      : resIdx().files.get(file)
    return hasIn(own, key) || hasIn(resIdx().global, key)
  }

  function hasIn(table: MessageTable | undefined, key: KeyString): boolean {
    return table !== undefined
      && (table.messages.has(key) || table.parents.has(key) || table.derived.has(key))
  }

  function definedIn(table: MessageTable, key: KeyString, locale: LocaleCode): boolean {
    return table.messages.get(key)?.has(locale) === true
      || table.parents.has(key)
      || (table.derived.get(key)?.length ?? 0) > 0
      || (!table.hasSourceKeys && table.messages.has(key))
  }

  function tableAtStep(r: ResourceIndex, step: ResolutionStep, fallbackFile: string | undefined): MessageTable | undefined {
    if (step.layer === 'global')
      return r.global
    const host = step.file ?? fallbackFile
    return host === undefined
      ? undefined
      : r.files.get(host)
  }

  function isKeyDefined(r: ResourceIndex, usage: Usage): boolean {
    if (usage.key === undefined)
      return false
    const query: ResolutionQuery = {
      key: usage.key,
      locale: sourceLocale,
      layer: usage.layer,
      file: usage.layer === 'file'
        ? usage.file
        : undefined,
    }
    return resolveMessage(query).some((step) => {
      const table = tableAtStep(r, step, query.file)
      return table !== undefined && definedIn(table, step.key ?? query.key, step.locale)
    })
  }

  function hostBindingsOf(index: ResourceIndex): ReadonlyMap<string, HostBindingInfo> {
    if (index.hostBindings)
      return index.hostBindings
    const byHost = new Map<string, Resource[]>()
    for (const state of resourceStates.values()) {
      const resource = state.resource
      if (resource.layer !== 'file')
        continue
      for (const host of resourceHosts(resource)) {
        let list = byHost.get(host)
        if (!list) {
          list = []
          byHost.set(host, list)
        }
        list.push(resource)
      }
    }
    const bindings = new Map<string, HostBindingInfo>()
    for (const [host, owned] of byHost) {
      const hostSet = new Set<string>()
      let sourceResource: Resource | undefined
      let sourceCount = 0
      for (const item of owned) {
        for (const h of resourceHosts(item))
          hostSet.add(h)
        if (item.locale === sourceLocale) {
          sourceResource = item
          sourceCount++
        }
      }
      bindings.set(host, {
        hosts: [...hostSet].sort(),
        sourceResource: sourceCount === 1
          ? sourceResource
          : undefined,
      })
    }
    index.hostBindings = bindings
    return bindings
  }

  function callBindingOf(usage: Usage): CallBinding {
    const host = usage.layer === 'file'
      ? usage.file
      : undefined
    const namespace = namespaced
      ? usage.key === undefined
        ? usage.scopeNamespace
        : splitNamespace(usage.key, true).namespace
      : undefined
    const info = host === undefined
      ? undefined
      : hostBindingsOf(resIdx()).get(host)
    const resource = info?.sourceResource
    const hosts = host === undefined
      ? undefined
      : info?.hosts ?? []
    return {
      layer: usage.layer,
      ...host === undefined
        ? {}
        : {
            file: host,
            hosts,
          },
      ...namespace === undefined
        ? {}
        : { namespace },
      ...usage.scopePrefix === undefined
        ? {}
        : { keyPrefix: usage.scopePrefix },
      ...resource === undefined
        ? {}
        : {
            resource: resource.id,
            ...resource.block === undefined
              ? {}
              : { block: resource.block.index },
          },
    }
  }

  function resolvedFile(path: string, state: FileState): ResolvedFile {
    let entry = resolved.get(state)
    if (!entry) {
      if (usageBinders.length > 0 && usageRevisions.length > 0 && !usageRevisionReady)
        refreshUsageRevision()
      const scopes = state.result.scopes ?? []
      const bindingContext = usageBinders.length === 0
        ? undefined
        : {
            path,
            config,
            host,
            cache: finderCacheApi,
            revision: textRevision,
            text: (file: string) => files.get(file)?.text,
            sourcePaths: () => getSortedFilePaths(),
          }
      let projectDependent = false
      let checkedIndex = false
      const fileTargets = new Set<string>()
      const usages: Usage[] = []
      const candidates: { readonly bound: UsageCandidate, readonly host: string | undefined }[] = []
      for (const candidate of state.result.usages) {
        const applied = bindUsageCandidate(candidate, path, usageBinders, bindingContext, fileTargets)
        const { bound, host } = applied
        projectDependent ||= applied.projectDependent
        const target = bound.layer === 'file'
          ? host ?? path
          : undefined
        const usage = resolver.resolve(bound, scopes, path, 'scanner', (key) => {
          checkedIndex = true
          return hasIndexedKey(key, target)
        }, host)
        // A call reads its own file only where that file holds a message of its own; without one it reads the shared messages.
        const ownsLayer = usage.layer === 'file' && resIdx().files.has(usage.file ?? path)
        const resolvedUsage = usage.layer === 'file' && !ownsLayer
          ? {
              ...usage,
              layer: 'global' as const,
              file: undefined,
            }
          : usage
        usages.push({
          ...resolvedUsage,
          binding: callBindingOf(resolvedUsage),
        })
        candidates.push({
          bound,
          host: resolvedUsage.layer === 'file'
            ? resolvedUsage.file
            : undefined,
        })
      }
      if (checkedIndex)
        usageKeyDependents.add(state)
      else
        usageKeyDependents.delete(state)
      setUsageDependencies(path, fileTargets, projectDependent)
      entry = {
        usages,
        candidates,
      }
      resolved.set(state, entry)
    }
    return entry
  }

  function resolveFileUsages(path: string, state: FileState): Usage[] {
    return resolvedFile(path, state).usages
  }

  /** Marks a usage key and every key its resolution can reach as dirty, so an incremental edit refreshes all of them. */
  function markUsageDirty(ui: UsageIndex, usage: Usage): void {
    if (usage.key === undefined)
      return
    const keys = new Set<KeyString>([
      usage.key,
    ])
    for (const locale of locales) {
      const query: ResolutionQuery = {
        key: usage.key,
        locale,
        layer: usage.layer,
        file: usage.layer === 'file'
          ? usage.file
          : undefined,
      }
      for (const step of resolveMessage(query)) {
        if (step.key !== undefined)
          keys.add(step.key)
      }
    }
    for (const key of keys)
      ui.dirtyUsageKeys.add(key)
  }

  function removeStaticUsage(ui: UsageIndex, r: ResourceIndex, usage: Usage, path: string): void {
    const key = usage.key!
    const keyList = ui.usagesByKey.get(key)
    if (keyList) {
      const filtered = keyList.filter(u => u.path !== path)
      if (filtered.length === 0)
        ui.usagesByKey.delete(key)
      else if (filtered.length !== keyList.length)
        ui.usagesByKey.set(key, filtered)
    }
    markUsageDirty(ui, usage)
    if ((usage.subtree || r.global.arrays.has(key)) && decrementCount(ui.subtreeCount, key)) {
      ui.structuralUsageChange = true
      ui.subtreeVersion++
    }
  }

  function removeFileFromUsageIndex(ui: UsageIndex, path: string): Usage[] | undefined {
    const oldList = ui.usagesByFile.get(path)
    if (!oldList)
      return undefined
    ui.usagesByFile.delete(path)
    ui.cachedAllUsages = undefined
    const r = resIdx()
    for (const usage of oldList) {
      if (usage.dynamic === 'unknown' || usage.key === undefined)
        continue
      if (usage.dynamic === 'prefix') {
        if (decrementCount(ui.prefixKeyCount, usage.key)) {
          ui.structuralUsageChange = true
          ui.prefixVersion++
        }
        continue
      }
      removeStaticUsage(ui, r, usage, path)
    }
    if (ui.prefixByFile.delete(path))
      ui.cachedPrefixUsages = undefined
    if (ui.unknownByFile.delete(path)) {
      ui.unknownVersion++
      ui.cachedUnknownUsages = undefined
    }
    if (ui.undefinedByFile.delete(path)) {
      ui.undefinedVersion++
      ui.cachedUndefinedUsages = undefined
    }
    return oldList
  }

  function indexStaticUsage(ui: UsageIndex, r: ResourceIndex, usage: Usage, incremental: boolean): void {
    const key = usage.key!
    const keyList = ui.usagesByKey.get(key)
    if (!keyList)
      ui.usagesByKey.set(key, [usage])
    else if (incremental)
      insertSortedUsage(keyList, usage)
    else
      keyList.push(usage)
    if (incremental)
      markUsageDirty(ui, usage)
    if ((usage.subtree || r.global.arrays.has(key)) && incrementCount(ui.subtreeCount, key) && incremental) {
      ui.structuralUsageChange = true
      ui.subtreeVersion++
    }
  }

  function addFileToUsageIndex(ui: UsageIndex, path: string, state: FileState, incremental: boolean): Usage[] {
    const r = resIdx()
    const list = resolveFileUsages(path, state)
    ui.usagesByFile.set(path, list)
    if (incremental)
      ui.cachedAllUsages = undefined
    let filePrefix: Usage[] | undefined
    let fileUnknown: Usage[] | undefined
    let fileUndefined: Usage[] | undefined
    for (const usage of list) {
      if (usage.dynamic === 'unknown') {
        fileUnknown ??= []
        fileUnknown.push(usage)
        continue
      }
      if (usage.key === undefined)
        continue
      if (usage.dynamic === 'prefix') {
        filePrefix ??= []
        filePrefix.push(usage)
        if (incrementCount(ui.prefixKeyCount, usage.key) && incremental) {
          ui.structuralUsageChange = true
          ui.prefixVersion++
        }
        continue
      }
      indexStaticUsage(ui, r, usage, incremental)
      if (!isKeyDefined(r, usage)) {
        fileUndefined ??= []
        fileUndefined.push(usage)
      }
    }
    if (filePrefix) {
      ui.prefixByFile.set(path, filePrefix)
      if (incremental)
        ui.cachedPrefixUsages = undefined
    }
    if (fileUnknown) {
      ui.unknownByFile.set(path, fileUnknown)
      if (incremental) {
        ui.unknownVersion++
        ui.cachedUnknownUsages = undefined
      }
    }
    if (fileUndefined) {
      ui.undefinedByFile.set(path, fileUndefined)
      if (incremental) {
        ui.undefinedVersion++
        ui.cachedUndefinedUsages = undefined
      }
    }
    return list
  }

  function ensureUsageIndex(): UsageIndex {
    if (usageIndex)
      return usageIndex
    resIdx()
    const ui: UsageIndex = {
      usagesByFile: new Map(),
      usagesByKey: new Map(),
      prefixByFile: new Map(),
      prefixKeyCount: new Map(),
      unknownByFile: new Map(),
      subtreeCount: new Map(),
      undefinedByFile: new Map(),
      dirtyUsageKeys: new Set(),
      structuralUsageChange: true,
      prefixVersion: 1,
      unknownVersion: 1,
      subtreeVersion: 1,
      undefinedVersion: 1,
      cachedAllUsages: undefined,
      cachedPrefixUsages: undefined,
      cachedUnknownUsages: undefined,
      cachedUndefinedUsages: undefined,
    }
    for (const path of getSortedFilePaths()) {
      const state = files.get(path)
      if (state)
        addFileToUsageIndex(ui, path, state, false)
    }
    usageIndex = ui
    return ui
  }

  function collectByFile(byFile: ReadonlyMap<string, Usage[]>): Usage[] {
    if (byFile.size === 0)
      return []
    const out: Usage[] = []
    if (byFile.size <= 32) {
      const paths = [
        ...byFile.keys(),
      ].sort(comparePath)
      for (const path of paths) {
        for (const u of byFile.get(path)!)
          out.push(u)
      }
      return out
    }
    for (const path of getSortedFilePaths()) {
      const list = byFile.get(path)
      if (list) {
        for (const u of list)
          out.push(u)
      }
    }
    return out
  }

  function getAllUsages(ui: UsageIndex): Usage[] {
    if (!ui.cachedAllUsages)
      ui.cachedAllUsages = collectByFile(ui.usagesByFile)
    return ui.cachedAllUsages
  }

  function getPrefixUsages(ui: UsageIndex): Usage[] {
    if (!ui.cachedPrefixUsages)
      ui.cachedPrefixUsages = collectByFile(ui.prefixByFile)
    return ui.cachedPrefixUsages
  }

  function getUnknownUsages(ui: UsageIndex): Usage[] {
    if (!ui.cachedUnknownUsages)
      ui.cachedUnknownUsages = collectByFile(ui.unknownByFile)
    return ui.cachedUnknownUsages
  }

  function getUndefinedUsages(ui: UsageIndex): Usage[] {
    if (!ui.cachedUndefinedUsages)
      ui.cachedUndefinedUsages = collectByFile(ui.undefinedByFile)
    return ui.cachedUndefinedUsages
  }

  /** Every message of a key: one file's layer when named, else both layers, so a delete reaches what it must. */
  function messagesOf(key: KeyString, file?: string): ReadonlyMap<LocaleCode, readonly Message[]> | undefined {
    const index = resIdx()
    if (file !== undefined)
      return index.files.get(file)?.messages.get(key)
    const global = index.global.messages.get(key)
    if (index.files.size === 0)
      return global
    const merged = new Map<LocaleCode, Message[]>()
    for (const [locale, list] of global ?? [])
      merged.set(locale, [...list])
    for (const table of index.files.values()) {
      for (const [locale, list] of table.messages.get(key) ?? []) {
        const existing = merged.get(locale) ?? []
        for (const message of list) {
          if (!existing.some(item => item.resource === message.resource))
            existing.push(message)
        }
        merged.set(locale, existing)
      }
    }
    return merged.size > 0
      ? merged
      : undefined
  }

  function messageList(key: KeyString, locale: LocaleCode, file?: string): readonly Message[] {
    const index = resIdx()
    const table = file === undefined
      ? index.global
      : index.files.get(file)
    return table?.messages.get(key)?.get(locale) ?? []
  }

  function message(key: KeyString, locale: LocaleCode, file?: string, resource?: ResourceId): Message | undefined {
    const list = messageList(key, locale, file)
    return resource === undefined
      ? list[0]
      : list.find(item => item.resource === resource)
  }

  const history = createHistory({
    providers: config.history === false
      ? []
      : [
          ...config.history.providers,
          ...registry.histories,
        ],
    context: (): HistoryContext => ({
      host,
      config,
      resources: [
        ...resourceStates.values(),
      ].map(state => state.resource),
      messagesIn,
    }),
    current: (key, locale, file) => message(key, locale, file)?.value,
    onLoad() {
      historyRevision++
      revision++
      emit({ revision, paths: [], keys: [] })
    },
    logger: host.logger,
  })

  function usageMatches(query: { key?: KeyString | undefined, prefix?: KeyString | undefined, path?: string | undefined, file?: string | undefined } = {}): UsageMatch[] {
    const ui = ensureUsageIndex()
    const inPath = (usage: Usage): boolean => (query.path === undefined || usage.path === query.path)
      && (query.file === undefined || (usage.layer === 'file' && usage.file === query.file))
    if (query.key !== undefined) {
      const key = query.key
      const direct = [
        key,
        ...basesOf(key),
      ].flatMap(k => ui.usagesByKey.get(k) ?? [])
      const prefixes = query.path !== undefined
        ? (ui.prefixByFile.get(query.path) ?? [])
        : getPrefixUsages(ui)
      return [
        ...direct.filter(inPath).map(usage => ({ usage, possible: false })),
        ...prefixes.filter(usage => prefixMatches(usage, key)).map(usage => ({ usage, possible: true })),
      ]
    }
    if (query.prefix !== undefined) {
      const prefix = query.prefix
      const list = query.path !== undefined
        ? (ui.usagesByFile.get(query.path) ?? [])
        : getAllUsages(ui)
      const prefixes = query.path !== undefined
        ? (ui.prefixByFile.get(query.path) ?? [])
        : getPrefixUsages(ui)
      return [
        ...list.filter(usage => usage.dynamic === false && usage.key !== undefined && isKeyUnder(usage.key, prefix, config.keySeparator)).map(usage => ({ usage, possible: false })),
        ...prefixes.filter(usage => usage.key !== undefined && (usage.key.startsWith(prefix) || prefix.startsWith(usage.key))).map(usage => ({ usage, possible: true })),
      ]
    }
    const list = query.path !== undefined
      ? (ui.usagesByFile.get(query.path) ?? [])
      : getAllUsages(ui)
    return list.map(usage => ({ usage, possible: usage.dynamic !== false }))
  }

  const analyzer = createAnalyzer({
    config,
    registry,
    resolve: resolveMessage,
    state: () => {
      const r = resIdx()
      const ui = ensureUsageIndex()
      const scanErrors: { error: X18nError, path: string }[] = []
      for (const path of scanErrorPaths) {
        const err = files.get(path)?.error
        if (err)
          scanErrors.push({ error: err, path })
      }
      return {
        revision,
        resourceRevision,
        resourceKeySetRevision,
        reviewRevision,
        historyRevision,
        usageRevision,
        hardStringsRevision,
        scanErrorRevision,
        textRevision,
        sourceLocale,
        locales,
        fallbacks,
        resources: [
          ...resourceStates.values(),
        ],
        resourceErrors: [
          ...resourceStates.values(),
        ].flatMap(s => s.error
          ? [
              { error: s.error, path: s.resource.path },
            ]
          : []),
        scanErrors,
        discoveryErrors: [
          ...discoveryErrors,
          ...reviewError
            ? [
                { error: reviewError, path: reviewFile },
              ]
            : [],
        ],
        messages: r.global.messages,
        fileMessages: fileMessagesOf(r),
        fileMessageByKey: fileByKeyOf(r),
        filesByKey: r.fileLayersByKey,
        parents: r.global.parents,
        arrays: r.global.arrays,
        usages: () => getAllUsages(ui),
        usagesByFile: ui.usagesByFile,
        usagesByKey: ui.usagesByKey,
        prefixKeys: ui.prefixKeyCount,
        unknownUsages: getUnknownUsages(ui),
        subtreeKeys: ui.subtreeCount,
        undefinedUsages: getUndefinedUsages(ui),
        dirtyUsageKeys: ui.dirtyUsageKeys,
        structuralUsageChange: ui.structuralUsageChange,
        usageChangeVersions: {
          prefix: ui.prefixVersion,
          unknown: ui.unknownVersion,
          subtree: ui.subtreeVersion,
          undefined: ui.undefinedVersion,
        },
        derived: r.global.derived,
        hasScanners: files.size > 0,
        files,
        hardStringPaths,
        history: history.get,
        fresh,
        reviews,
        reachInvalidation,
        clearReachInvalidation() {
          reachInvalidation = undefined
        },
        dirtyResourceKeys,
        clearDirtyResourceKeys() {
          dirtyResourceKeys = undefined
        },
        dirtyUsageFiles,
        clearDirtyUsageFiles() {
          dirtyUsageFiles = undefined
        },
        changedResourcePaths,
        clearChangedResourcePaths() {
          changedResourcePaths = undefined
        },
        clearDirtyUsageKeys() {
          ui.dirtyUsageKeys.clear()
          ui.structuralUsageChange = false
        },
      }
    },
    basesOf,
    formOf,
    localeInfo,
    text: path => fileTexts.get(path) ?? files.get(path)?.text ?? (path === typegenPath
      ? typegenText
      : undefined),
    typegen: typegenResult,
    namespaced: () => namespaced,
  })

  // The analyzer memoizes by revision too, but only after building its state snapshot, which
  // spreads every file and resource. Checking the revision first keeps per-key callers cheap.
  let lastAnalysis: Analysis | undefined
  function analyze(): Analysis {
    if (lastAnalysis?.revision !== revision)
      lastAnalysis = analyzer.analyze()
    return lastAnalysis
  }

  function keys(query: Parameters<Project['keys']>[0] = {}): KeyString[] {
    const index = resIdx()
    const { messages, keyPaths } = query.file === undefined
      ? index.global
      : index.files.get(query.file) ?? {
        messages: new Map(),
        keyPaths: new Map(),
      }
    const match = query.glob
      ? keyMatcher([query.glob], config.keySeparator)
      : undefined
    let list = [
      ...messages.keys(),
    ]
    if (match)
      list = list.filter(key => match(key))
    if (query.namespace !== undefined)
      list = list.filter(key => keyPaths.get(key)?.namespace === query.namespace)
    if (query.missing !== undefined) {
      const locale = query.missing
      list = list.filter((key) => {
        const value = message(key, locale)?.value
        return message(key, sourceLocale) !== undefined && (value === undefined || value === '') && needs(key, locale)
      })
    }
    if (query.unused) {
      const unused = new Set(analyze().unused)
      list = list.filter(key => unused.has(key))
    }
    return list.sort()
  }

  function search(query: string, options: SearchOptions = {}): SearchMatch[] {
    if (!query)
      return []
    const lower = query.toLowerCase()
    // A substring scores at most 2000 and a subsequence at most twice the query length.
    // All projects use the same bands for this query when a surface merges their results.
    const band = Math.max(2001, 2 * lower.length + 1)
    const templateScore = options.matchTemplates
      ? createTemplateScorer(query, registry.messageSyntax, registry.placeholders)
      : undefined
    function score(value: string): number {
      if (!templateScore) {
        return !options.exact || value.toLowerCase().includes(lower)
          ? fuzzyScore(query, value)
          : -1
      }
      const stored = value.toLowerCase()
      if (stored === lower)
        return 4 * band
      if (stored.includes(lower))
        return 3 * band + fuzzyScore(query, value)
      const fixed = templateScore(value)
      if (fixed >= 0)
        return 2 * band + fixed
      return options.exact
        ? -1
        : fuzzyScore(query, value)
    }
    /** The best match of one layer: the global table, or the messages one source file owns. */
    const searchTable = (file: string | undefined, table: MessageTable): SearchMatch[] => {
      const out: SearchMatch[] = []
      for (const key of table.messages.keys()) {
        let best: SearchMatch | undefined
        for (const locale of locales) {
          const leaf = message(key, locale, file)?.value
          if (leaf === undefined || leaf === null)
            continue
          const value = String(leaf)
          const s = score(value)
          if (s >= 0 && (!best || s > best.score)) {
            best = {
              key,
              locale,
              value,
              score: s,
              ...file === undefined
                ? {}
                : { file },
            }
          }
        }
        if (best)
          out.push(best)
      }
      return out
    }
    const index = resIdx()
    // Both layers: a block message is a message like any other, and `file` says which one it is.
    const found = [
      ...searchTable(undefined, index.global),
      ...[...index.files].flatMap(([file, table]) => searchTable(file, table)),
    ]
    return found.sort((a, b) => b.score - a.score || a.value.length - b.value.length || a.key.localeCompare(b.key) || (a.file ?? '').localeCompare(b.file ?? ''))
  }

  // Diagnostics grouped by key, built once per analysis so `get` stays cheap when called for every key.
  let diagnosticIndex: { analysis: Analysis, byKey: Map<KeyString, Diagnostic[]> } | undefined
  function diagnosticsOf(key: KeyString): Diagnostic[] {
    const analysis = analyze()
    if (diagnosticIndex?.analysis !== analysis) {
      const byKey = new Map<KeyString, Diagnostic[]>()
      for (const d of analysis.diagnostics) {
        if (d.key === undefined)
          continue
        const list = byKey.get(d.key)
        if (list)
          list.push(d)
        else
          byKey.set(d.key, [d])
      }
      diagnosticIndex = { analysis, byKey }
    }
    return [
      ...diagnosticIndex.byKey.get(key) ?? [],
    ]
  }

  /** The calls that resolve to a message: its own file's when it holds the key, else the shared message. */
  function usagesOfMessage(key: KeyString, file?: string): UsageMatch[] {
    const matches = usageMatches({ key })
    const layers = resIdx().fileLayersByKey.get(key)
    if (file !== undefined) {
      const matched = layers?.filter(item => item.hosts.includes(file)) ?? []
      if (matched.length === 0)
        return []
      return matches.filter(({ usage }) => usage.layer === 'file' && usage.file !== undefined && matched.some(layer => layer.hosts.includes(usage.file!)))
    }
    return matches.filter(({ usage }) => usage.layer === 'global' || (usage.file !== undefined && layers?.some(layer => layer.hosts.includes(usage.file!)) !== true))
  }

  function diagnosticInFile(diagnostic: Diagnostic, file: string): boolean {
    if (diagnostic.file === file || (diagnostic.file === undefined && diagnostic.location?.path === file))
      return true
    if (diagnostic.resource === undefined)
      return false
    const resource = resourceStates.get(diagnostic.resource)?.resource
    return resource !== undefined && resourceHosts(resource).includes(file)
  }

  function get(key: KeyString, file?: string, resource?: ResourceId): KeyInfo | undefined {
    const index = resIdx()
    const { messages, keyPaths } = file === undefined
      ? index.global
      : index.files.get(file) ?? {
        messages: new Map(),
        keyPaths: new Map(),
      }
    const raw: ReadonlyMap<LocaleCode, readonly Message[]> | undefined = messages.get(key)
    if (!raw)
      return undefined
    let byLocale: ReadonlyMap<LocaleCode, readonly Message[]> = raw
    if (resource !== undefined) {
      const filtered = new Map<LocaleCode, Message[]>()
      for (const [locale, list] of raw) {
        const found = list.filter(item => item.resource === resource)
        if (found.length > 0)
          filtered.set(locale, found)
      }
      byLocale = filtered
    }
    if (byLocale.size === 0)
      return undefined
    const id = keyPaths.get(key)!
    const list = locales.flatMap(locale => (byLocale.get(locale) ?? []).slice(0, 1))
    return {
      key,
      namespace: id.namespace,
      path: id.path,
      label: list.find(m => m.label !== undefined)?.label,
      messages: list,
      missing: locales.filter(locale => !byLocale.has(locale) && needs(key, locale)),
      usages: usagesOfMessage(key, file),
      diagnostics: diagnosticsOf(key).filter(d => file === undefined
        ? d.file === undefined
        : diagnosticInFile(d, file)),
      reviews: reviews({ key, file }),
    }
  }

  function keyAt(path: string, offset: number): KeyTarget | undefined {
    const fileNodes = resIdx().nodes.get(path)
    if (fileNodes) {
      let best: ResourceNode | undefined
      for (const node of fileNodes) {
        const hit = rangeContains(node.range.key, offset) || (node.leaf && rangeContains(node.range.value, offset))
        if (hit && (!best || node.range.key.start > best.range.key.start))
          best = node
      }
      if (best) {
        return best.leaf
          ? {
              type: 'key',
              key: best.key,
              range: best.range.key,
              source: 'resource',
            }
          : {
              type: 'subtree',
              key: best.key,
              range: best.range.key,
              source: 'resource',
            }
      }
    }
    const state = files.get(path)
    if (state) {
      const usage = ensureUsageIndex().usagesByFile.get(path)?.find(u => u.key !== undefined && rangeContains(u.range, offset))
      if (usage?.key !== undefined) {
        return {
          type: 'key',
          key: usage.key,
          range: usage.range,
          source: 'usage',
          usage,
        }
      }
    }
    return undefined
  }

  function explain(): ProjectExplanation {
    const resources = [
      ...resourceStates.values(),
    ]
    return {
      name: config.name,
      root: host.root,
      presets: setup.presets,
      plugins: registry.plugins.map(plugin => plugin.name),
      skipped: setup.skipped,
      finders: finderResults,
      duplicates,
      formats: registry.formats.map(format => ({
        id: format.id,
        extensions: format.extensions,
        resources: resources.filter(state => state.resource.format === format.id).length,
      })),
      scanners: registry.scanners.map(scanner => ({
        id: scanner.id,
        extensions: scanner.extensions,
        files: [
          ...files.keys(),
        ].filter(path => registry.scannersFor(path).includes(scanner)).length,
      })),
      conflicts: registry.conflicts,
      configMigrations: setup.configMigrations,
      errors: [
        ...discoveryErrors,
        ...reviewError
          ? [
              { error: reviewError, path: reviewFile },
            ]
          : [],
        ...resources.flatMap(state => state.error
          ? [
              { error: state.error, path: state.resource.path },
            ]
          : []),
        ...[...files].flatMap(([path, state]) => state.error
          ? [
              { error: state.error, path },
            ]
          : []),
      ].map(({ error, path }) => ({
        ...toErrorInfo(error),
        path,
      })),
      config,
    }
  }

  function emit(change: ProjectChange): void {
    for (const listener of listeners)
      listener(change)
  }

  /** Reloads the review file and returns the keys whose reviews or records it had or has. */
  async function reloadReviews(): Promise<KeyString[]> {
    const keysOf = (data: ReviewData): string[] => [
      ...Object.keys(data.threads),
      ...Object.keys(data.sources),
      ...Object.keys(data.machine ?? {}),
    ]
    const old = keysOf(reviewData)
    await loadReviews()
    return [
      ...old,
      ...keysOf(reviewData),
    ]
  }

  function collectResourceTouched(paths: Iterable<string>, touched: Set<KeyString>): void {
    const r = resIdx()
    for (const path of paths) {
      for (const node of r.nodes.get(path) ?? [])
        touched.add(node.key)
    }
  }

  function applySourceUpdateToIndex(
    deletedPaths: readonly string[],
    changedSourcePaths: readonly string[],
    oldUnindexed: ReadonlyMap<string, FileState> | undefined,
    touched: Set<KeyString>,
  ): void {
    const ui = usageIndex
    if (ui) {
      for (const path of deletedPaths)
        addUsageKeys(touched, removeFileFromUsageIndex(ui, path))
      for (const path of changedSourcePaths) {
        addUsageKeys(touched, removeFileFromUsageIndex(ui, path))
        const nextState = files.get(path)
        if (nextState)
          addUsageKeys(touched, addFileToUsageIndex(ui, path, nextState, true))
      }
      if (deletedPaths.length > 0 || changedSourcePaths.length > 0) {
        markDirtyUsageFiles([
          ...deletedPaths,
          ...changedSourcePaths,
        ])
        usageRevision++
      }
      return
    }
    if (deletedPaths.length === 0 && changedSourcePaths.length === 0)
      return
    markDirtyUsageFiles([
      ...deletedPaths,
      ...changedSourcePaths,
    ])
    usageRevision++
    if (oldUnindexed) {
      for (const [path, state] of oldUnindexed)
        addUsageKeys(touched, resolveFileUsages(path, state))
    }
    for (const path of changedSourcePaths) {
      const state = files.get(path)
      if (state)
        addUsageKeys(touched, resolveFileUsages(path, state))
    }
  }

  async function reloadTouchedResources(structural: boolean, paths: ReadonlySet<string>, touched: Set<KeyString>): Promise<ResourceChangeKind> {
    collectResourceTouched(paths, touched)
    const ui = usageIndex
    if (ui) {
      for (const path of paths)
        addUsageKeys(touched, ui.usagesByFile.get(path))
    }
    const rediscoverAll = [...paths].some(isGitignorePath)
    const candidates = structural
      ? await discover(rediscoverAll || paths.size === 0
          ? undefined
          : [...paths])
      : [
          ...resourceStates.values(),
        ].map(state => ({
          ...state.resource,
          execute: state.execute,
          format: state.resource.format === 'unknown'
            ? undefined
            : state.resource.format,
        }))
    return loadResources(candidates, paths)
  }

  function updateUsageAfterResourceChange(
    touchesResources: boolean,
    resourceChange: ResourceChangeKind,
    deletedPaths: readonly string[],
    changedSourcePaths: readonly string[],
    oldUnindexed: ReadonlyMap<string, FileState> | undefined,
    touched: Set<KeyString>,
    paths: ReadonlySet<string>,
    scanTargets: readonly string[],
  ): void {
    if (!touchesResources) {
      applySourceUpdateToIndex(deletedPaths, changedSourcePaths, oldUnindexed, touched)
      return
    }
    collectResourceTouched(paths, touched)
    if (resourceChange === 'none' || resourceChange === 'global' || resourceChange === 'global-keys') {
      applySourceUpdateToIndex(deletedPaths, changedSourcePaths, oldUnindexed, touched)
      return
    }
    if (resourceChange === 'block') {
      applySourceUpdateToIndex(deletedPaths, changedSourcePaths, oldUnindexed, touched)
      if (scanTargets.length === 0)
        usageRevision++
      return
    }
    if (scanTargets.length > 0) {
      const built = ensureUsageIndex()
      for (const path of scanTargets)
        addUsageKeys(touched, built.usagesByFile.get(path))
    }
    markDirtyUsageFiles('all')
    usageRevision++
  }

  function resourceHostsForPaths(paths: ReadonlySet<string>): Set<string> {
    const hosts = new Set<string>()
    for (const state of resourceStates.values()) {
      const resource = state.resource
      const candidates = resource.file !== undefined
        ? [resource.file]
        : resource.hosts ?? []
      if (candidates.length > 0 && (paths.has(resource.path) || candidates.some(host => paths.has(host)))) {
        for (const host of candidates)
          hosts.add(host)
      }
    }
    return hosts
  }

  function addResourceHosts(target: Set<string>, paths: ReadonlySet<string>): void {
    for (const host of resourceHostsForPaths(paths))
      target.add(host)
  }

  function usageProjectInvalidated(
    scannedPaths: readonly string[],
    deletedPaths: readonly string[],
    resourceChange: ResourceChangeKind,
  ): boolean {
    if (usageBinders.length === 0)
      return false
    const changed = scannedPaths.length > 0 || deletedPaths.length > 0 || resourceChange !== 'none'
    const revisionChanged = usageRevisions.length > 0 && refreshUsageRevision()
    if (hasUnversionedUsageBinder)
      return changed || revisionChanged
    if (usageRevisions.length > 0)
      return revisionChanged
    return changed
  }

  function dependentRebuildPaths(
    scannedPaths: readonly string[],
    deletedPaths: readonly string[],
    affectedResourceHosts: ReadonlySet<string>,
    projectInvalidated: boolean,
  ): string[] {
    if (usageBinders.length === 0)
      return []
    const scanned = new Set(scannedPaths)
    const rebuild = new Set<string>()
    for (const target of [
      ...scannedPaths,
      ...deletedPaths,
      ...affectedResourceHosts,
    ]) {
      for (const source of targetDependents.get(target) ?? []) {
        if (!scanned.has(source) && files.has(source))
          rebuild.add(source)
      }
    }
    if (projectInvalidated) {
      for (const source of projectDependents) {
        if (!scanned.has(source) && files.has(source))
          rebuild.add(source)
      }
    }
    return [...rebuild]
  }

  async function refreshTypegenText(events: readonly FileEvent[], paths: ReadonlySet<string>): Promise<void> {
    if (!typegenEnabled || !paths.has(typegenPath))
      return
    const deleted = events.some(event => event.path === typegenPath && event.type === 'delete')
    typegenText = deleted
      ? undefined
      : await host.readFile(typegenPath)
    textRevision++
  }

  async function updateIsStructural(events: readonly FileEvent[], paths: ReadonlySet<string>): Promise<boolean> {
    // An edited source file stays a source file; only other files with a format may have become resources.
    // The typegen output is a generated `.d.ts` / declaration file, never a locale resource.
    const typegenOutput = (path: string): boolean => typegenEnabled && path === typegenPath
    const maybeResource = (path: string): boolean => path !== reviewFile && !typegenOutput(path) && !resourcePathsSet.has(path) && registry.formatIdFor(path) !== undefined && !usageEligible(path)
    // A `.gitignore` edit is a content change, but guessed resources and ignored sources both depend on it.
    if ([...paths].some(isGitignorePath) || events.some(event => (event.type !== 'change' && !typegenOutput(event.path)) || maybeResource(event.path) || blockPathsSet.has(event.path)))
      return true
    // A file that gains its first block was a plain source file until now: ask the finders whether one is in its text.
    if (blockFinders.length === 0)
      return false
    for (const event of events) {
      if (event.type !== 'change' || blockPathsSet.has(event.path))
        continue
      const text = await readHostFile(event.path)
      if (text !== undefined && blockFinders.some(finder => finder.holdsBlock?.(text) === true))
        return true
    }
    return false
  }

  let current = Promise.resolve()
  async function update(events: readonly FileEvent[]): Promise<ProjectChange | undefined> {
    const run = current.then(async () => {
      if (events.length === 0)
        return undefined
      refreshHostCaches(events)
      const prevCache = discoverReadCache
      const prevCaching = cachingDiscoverReads
      discoverReadCache = new Map()
      cachingDiscoverReads = true
      try {
        const paths = new Set(events.map(event => event.path))
        await refreshTypegenText(events, paths)
        const reviewKeys = paths.has(reviewFile)
          ? await reloadReviews()
          : []
        const structural = await updateIsStructural(events, paths)
        const touchesResources = structural || [...paths].some(path => resourcePathsSet.has(path))
        const touched = new Set<KeyString>(reviewKeys)
        const affectedResourceHosts = resourceHostsForPaths(paths)
        const resourceChange: ResourceChangeKind = touchesResources
          ? await reloadTouchedResources(structural, paths, touched)
          : 'none'
        if (touchesResources)
          addResourceHosts(affectedResourceHosts, paths)
        cachingDiscoverReads = false
        const ignoredLoaded: string[] = []
        const ignoreRulesStable = !ignoreRulesChanged(events)
        const scanTargets = await collectScanTargets(paths, ignoredLoaded, ignoreRulesStable)
        const oldUnindexed = !touchesResources && !usageIndex && scanTargets.length > 0
          ? new Map(scanTargets.flatMap((path) => {
              const state = files.get(path)
              return state
                ? [
                    [path, state] as const,
                  ]
                : []
            }))
          : undefined
        const deletedPaths = events.filter(event => event.type === 'delete' && deleteFileState(event.path)).map(event => event.path)
        for (const path of ignoredLoaded) {
          if (deleteFileState(path))
            deletedPaths.push(path)
        }
        const toScan = scanTargets.filter(path => events.some(event => event.path === path && event.type !== 'delete'))
        const scannedPaths = await scanPaths(toScan)
        await rescanAfterIgnoreChange(paths, deletedPaths, scannedPaths)
        // Re-resolve files whose bound target changed, and project-dependent files when the preset's project revision changed.
        const projectInvalidated = usageProjectInvalidated(scannedPaths, deletedPaths, resourceChange)
        const dependentRebuild = dependentRebuildPaths(scannedPaths, deletedPaths, affectedResourceHosts, projectInvalidated)
        for (const path of dependentRebuild) {
          const state = files.get(path)
          if (state)
            resolved.delete(state)
        }
        const changedSourcePaths = dependentRebuild.length > 0
          ? [
              ...scannedPaths,
              ...dependentRebuild,
            ]
          : scannedPaths
        if (deletedPaths.length > 0 || changedSourcePaths.length > 0) {
          invalidateReach([
            ...deletedPaths,
            ...changedSourcePaths,
          ])
        }
        updateUsageAfterResourceChange(touchesResources, resourceChange, deletedPaths, changedSourcePaths, oldUnindexed, touched, paths, scanTargets)
        const changed = resourceChange !== 'none'
          || deletedPaths.length > 0
          || scannedPaths.length > 0
          || dependentRebuild.length > 0
          || paths.has(reviewFile)
          || reviewKeys.length > 0
          || (typegenEnabled && paths.has(typegenPath))
        if (!changed)
          return undefined
        revision++
        const change: ProjectChange = {
          revision,
          paths: [...paths],
          keys: [...touched],
        }
        emit(change)
        return change
      }
      finally {
        cachingDiscoverReads = prevCaching
        discoverReadCache = prevCache
      }
    })
    current = run.then(() => undefined, () => undefined)
    return run
  }

  const planner = createPlanner({
    host,
    config,
    registry,
    state: () => ({
      revision,
      sourceLocale,
      locales,
      fallbacks,
      namespaced,
      resources: [
        ...resourceStates.values(),
      ],
      fileTexts,
      reviews: reviewSource(),
      reviewProblem: reviewProblem(),
    }),
    resolveBlock: (input) => {
      const ctx = finderContext()
      const inserting = registry.finders.filter(finder => finder.insertBlock !== undefined)
      const holding = input.text === undefined
        ? []
        : inserting.filter(finder => finder.holdsBlock?.(input.text!) === true)
      for (const finder of holding.length > 0
        ? holding
        : inserting) {
        const resources = input.resources.filter(resource => resource.finder === finder.id)
        const insertion = finder.insertBlock?.({ ...input, resources }, ctx)
        if (insertion)
          return insertion
      }
      return undefined
    },
    message: (key, locale, file, resource) => message(key, locale, file, resource),
    messagesInLayer: (key, locale, file) => messageList(key, locale, file),
    messages: (key, file) => messagesOf(key, file),
    allKeys: () => {
      // Both layers: a rename or a prefix delete without a file reaches the messages a component owns too.
      const index = resIdx()
      const keys = new Set<KeyString>(index.global.messages.keys())
      for (const table of index.files.values()) {
        for (const key of table.messages.keys())
          keys.add(key)
      }
      return [...keys]
    },
    parents: () => resIdx().global.parents,
    keyIdFor,
    readTree: (target, raw) => transforms.reduce((tree, transform) =>
      transform.applies?.(target) === false
        ? tree
        : transform.read(tree, target), raw),
    isTransformed: target => transforms.some(transform => transform.applies?.(target) !== false),
    usageMatches,
    text: path => fileTexts.get(path) ?? files.get(path)?.text ?? (path === typegenPath
      ? typegenText
      : undefined),
    basesOf,
    toStored: (target, path) => storedPathOf(target)(path),
    resolveNew: newResourcePath,
    resolveKey: keyFile,
    update,
  })

  const ready = (async () => {
    discoverReadCache = new Map()
    cachingDiscoverReads = true
    try {
      const candidates = await discover()
      cachingDiscoverReads = false
      await Promise.all([
        loadResources(candidates, 'all'),
        loadReviews(),
      ])
      if (typegenConfig.enabled) {
        typegenEnabled = await hasTypeScriptProject(host)
        if (!typegenEnabled) {
          host.logger?.warn('x18n typegen: ignored because the project has no TypeScript config or dependency')
        }
        else if (typegenTarget !== undefined) {
          try {
            typegenText = await host.readFile(typegenPath)
          }
          catch {
            typegenText = undefined
          }
        }
      }
      await scanAll()
      revision++
    }
    finally {
      cachingDiscoverReads = false
      discoverReadCache = undefined
    }
  })()

  const machine = (key: KeyString, locale: LocaleCode): MachineRecord | undefined => {
    const global = machineOf(reviewData, key, locale, message(key, locale)?.value)
    if (global !== undefined || reviewData.files === undefined)
      return global
    // A thread of a component's own block records its translator in that file's section, and no other one.
    for (const file of Object.keys(reviewData.files)) {
      const record = machineOf(reviewData, key, locale, message(key, locale, file)?.value, file)
      if (record !== undefined)
        return record
    }
    return undefined
  }

  // Created on first use: most runs never translate.
  let translations: Translation | undefined

  function sourceTypegenEntries(): { readonly key: KeyString, readonly value: MessageLeaf }[] {
    return keys().flatMap((key) => {
      const value = message(key, sourceLocale)?.value
      return value === undefined
        ? []
        : [
            { key, value },
          ]
    })
  }

  function typegenContent(entries: readonly { readonly key: KeyString, readonly value: MessageLeaf }[]): string {
    const data = buildTypegenData({
      sourceLocale,
      namespaced,
      keySeparator: config.keySeparator,
      namespaceSeparator: config.namespace.separator,
      defaultNamespace: config.namespace.default,
      entries,
      placeholderSyntaxes: registry.placeholders,
    })
    return typegenTarget!.emit(data)
  }

  function typegenResult(): TypegenResult | undefined {
    if (!typegenEnabled || typegenTarget === undefined)
      return undefined
    if (cachedTypegen?.revision === revision)
      return cachedTypegen.result
    const content = typegenContent(sourceTypegenEntries())
    const result: TypegenResult = {
      path: typegenPath,
      content,
      current: typegenText,
      stale: typegenText !== content,
      target: typegenTarget.id,
    }
    cachedTypegen = { revision, result }
    return result
  }

  function typegenResultAfter(ops: readonly EditOp[]): TypegenResult | undefined {
    if (!typegenEnabled || typegenTarget === undefined)
      return undefined
    let entries = sourceTypegenEntries()
    for (const op of ops) {
      if (op.type === 'rename' || op.type === 'rename-prefix') {
        entries = entries.map((entry) => {
          const key = op.type === 'rename'
            ? entry.key === op.from
              ? op.to
              : entry.key
            : isKeyUnder(entry.key, op.from, config.keySeparator)
              ? replaceKeyPrefix(entry.key, op.from, op.to)
              : entry.key
          return {
            ...entry,
            key,
          }
        })
      }
      else if (op.type === 'delete') {
        entries = entries.filter((entry) => {
          if (entry.key !== op.key && !isKeyUnder(entry.key, op.key, config.keySeparator))
            return true
          return op.locales !== undefined && op.locales !== 'all' && !op.locales.includes(sourceLocale)
        })
      }
    }
    const content = typegenContent(entries)
    return {
      path: typegenPath,
      content,
      current: typegenText,
      stale: typegenText !== content,
      target: typegenTarget.id,
    }
  }

  async function writeTypegen(): Promise<TypegenResult | undefined> {
    const result = typegenResult()
    if (!result)
      return undefined
    if (!result.stale)
      return result
    await host.writeFile(typegenPath, result.content)
    typegenText = result.content
    textRevision++
    revision++
    cachedTypegen = undefined
    return {
      ...result,
      current: typegenText,
      stale: false,
    }
  }

  function sourceKeyAt(path: string, range: TextRange, key: KeyString, binding?: SourceKeyBinding, pending?: () => ReadonlySet<KeyString>): ReturnType<Project['sourceKeyAt']> {
    const scopes = files.get(path)?.result.scopes ?? []
    const scope = resolver.scopeAt(scopes, path, range)
    const bindingNamespace = namespaced
      ? binding?.namespace
      : undefined
    const bindingPrefix = binding?.keyPrefix
    if (!namespaced && !scope.keyPrefix && !bindingPrefix && !normalizers.length)
      return { raw: key, scope }
    const { namespace, rest } = splitNamespace(key, namespaced)
    const { separator } = config.namespace
    const explicit = namespace !== undefined && separator !== false
      ? `${namespace}${separator}${rest}`
      : undefined
    const namespaceMatches = namespace === config.namespace.default || (bindingNamespace !== undefined && bindingNamespace === namespace)
    const stripped: string[] = []
    for (const prefix of [
      bindingPrefix,
      scope.keyPrefix,
      ...scope.otherPrefixes ?? [],
    ]) {
      const start = prefix && prefix + keyJoiner(config.keySeparator)
      if (start && rest.startsWith(start))
        stripped.push(rest.slice(start.length))
    }
    const spellings = namespaceMatches
      ? [rest, ...stripped, explicit]
      : [explicit, rest, ...stripped]
    // Resolve as if extraction has already stored the selected message. Do not rely on namespace fallback.
    const raw = spellings.find((spelling) => {
      if (spelling === undefined)
        return false
      const candidate = {
        raw: spelling,
        range,
        kind: 'call',
        dynamic: false,
        ...bindingNamespace === undefined
          ? {}
          : { namespace: bindingNamespace },
        ...bindingPrefix === undefined
          ? {}
          : { keyPrefix: bindingPrefix },
      } as const
      const usage = resolver.resolve(candidate, scopes, path, 'scanner', k => k === key || hasIndexedKey(k) || pending?.().has(k) === true)
      return usage.key === key && (!namespaced || spelling === explicit || namespace === scope.namespace || namespace === bindingNamespace)
    })
    return { raw, scope }
  }

  function completionSpellings(key: KeyString, prefixes: readonly string[], joiner: string): string[] {
    const { namespace, rest } = splitNamespace(key, namespaced)
    const spellings: string[] = []
    for (const prefix of prefixes) {
      if (rest.startsWith(prefix + joiner)) {
        const stripped = rest.slice(prefix.length + joiner.length)
        if (stripped)
          spellings.push(stripped)
      }
    }
    spellings.push(rest)
    if (namespaced && namespace !== undefined && config.namespace.separator !== false)
      spellings.push(`${namespace}${config.namespace.separator}${rest}`)
    return spellings
  }

  function resolveKeyInsert(key: KeyString, spellings: readonly string[], bound: UsageCandidate, usage: Usage, slot: TextRange, scopes: readonly Scope[], path: string, has: (key: KeyString) => boolean): string | undefined {
    for (const raw of new Set(spellings)) {
      const candidate: UsageCandidate = {
        ...bound,
        raw,
        range: slot,
        dynamic: false,
        layer: usage.layer,
      }
      if (resolver.resolve(candidate, scopes, path, 'scanner', has).key === key)
        return raw
    }
    return undefined
  }

  function keyCompletionsOf(path: string, offset: number): KeyCompletion[] {
    const state = files.get(path)
    const slot = state?.result.keySlots?.find(range => offset >= range.start && offset <= range.end)
    if (!state || !slot)
      return []
    const file = resolvedFile(path, state)
    let index = file.usages.findIndex(usage => usage.range.start === slot.start && usage.range.end === slot.end)
    if (index === -1)
      index = file.usages.findIndex(usage => usage.range.start === slot.start)
    if (index === -1)
      return []
    const usage = file.usages[index]!
    const { bound } = file.candidates[index]!
    const scopes = state.result.scopes ?? []
    const scope = resolver.scopeAt(scopes, path, slot)
    const target = usage.layer === 'file'
      ? usage.file ?? path
      : undefined
    const fileKeys = target === undefined
      ? []
      : keys({ file: target })
    const fileSet = new Set(fileKeys)
    const prefixes = [
      ...new Set([
        ...bound.keyPrefix === undefined
          ? []
          : [bound.keyPrefix],
        ...scope.keyPrefix === undefined
          ? []
          : [scope.keyPrefix],
        ...scope.otherPrefixes ?? [],
      ]),
    ]
    const has = (key: KeyString): boolean => hasIndexedKey(key, target)
    const joiner = keyJoiner(config.keySeparator)
    const candidates: KeyCompletion[] = []
    for (const key of new Set([
      ...keys(),
      ...fileKeys,
    ])) {
      const insert = resolveKeyInsert(key, completionSpellings(key, prefixes, joiner), bound, usage, slot, scopes, path, has)
      if (insert === undefined)
        continue
      const owner = fileSet.has(key)
        ? target
        : undefined
      candidates.push({
        key,
        insert,
        ...owner === undefined
          ? {}
          : { file: owner },
        range: slot,
      })
    }
    return candidates
  }

  function lookupMessage(key: KeyString, locale: LocaleCode, file: string | undefined, resource?: ResourceId): Message | undefined {
    const query: ResolutionQuery = {
      key,
      locale,
      layer: file === undefined
        ? 'global'
        : 'file',
      file,
    }
    const steps = resolveMessage(query)
    const read = (step: ResolutionStep, k: KeyString): Message | undefined => {
      if (step.layer === 'file') {
        const host = step.file ?? file
        return host === undefined
          ? undefined
          : message(k, step.locale, host, resource)
      }
      return message(k, step.locale, undefined, resource)
    }
    for (const step of steps) {
      const exact = read(step, step.key ?? key)
      if (exact)
        return exact
    }
    // Derived forms follow the same chain: the nearest step and then the shortest derived key it has.
    const index = resIdx()
    for (const step of steps) {
      const base = step.key ?? key
      const table = tableAtStep(index, step, file)
      const derived = [
        ...new Set(table?.derived.get(base) ?? []),
      ]
        .filter(k => read(step, k) !== undefined)
        .sort((a, b) => a.length - b.length || a.localeCompare(b))
      const other = derived.find(k => /[._-]other$/.test(k)) ?? derived[0]
      if (other !== undefined)
        return read(step, other)
    }
    return undefined
  }

  const project: Project = {
    get name() {
      return config.name
    },
    config,
    ready,
    get revision() {
      return revision
    },
    get locales() {
      return locales
    },
    get sourceLocale() {
      return sourceLocale
    },
    get resources() {
      return [
        ...resourceStates.values(),
      ].map(state => state.resource)
    },
    get namespaced() {
      return namespaced
    },
    reporters: registry.reporters,
    checkIds: [
      ...registry.checks.keys(),
    ],
    formatIds: registry.formats.map(format => format.id),
    placeholderSyntaxes: registry.placeholders,
    messageSyntax: registry.messageSyntax,
    extractTemplates: [
      ...(config.extract.templates ?? []).map(template => typeof template === 'string'
        ? { template }
        : template),
      ...registry.extractors.flatMap(extractor => extractor.templates),
    ],
    keys,
    search,
    get,
    message,
    staticText(key, locale) {
      const found = message(key, locale)
      if (typeof found?.value !== 'string')
        return undefined
      return resolveStaticText({
        value: found.value,
        syntax: registry.messageSyntax,
        placeholders: registry.placeholders,
      })
    },
    typegen: typegenResult,
    typegenAfter: typegenResultAfter,
    writeTypegen,
    parseKey(input) {
      const separator = config.namespace.separator
      if (!namespaced)
        return input
      const index = input.indexOf(':')
      // Without a separator in code a key may hold `:`, so only a known namespace counts as one.
      if (index > 0 && (separator !== false || [
        ...resourceStates.values(),
      ].some(state => state.resource.namespace === input.slice(0, index)))) {
        return input
      }
      if (separator !== ':' && separator !== false) {
        const custom = input.indexOf(separator)
        if (custom > 0)
          return `${input.slice(0, custom)}:${input.slice(custom + separator.length)}`
      }
      return config.namespace.default
        ? `${config.namespace.default}:${input}`
        : input
    },
    usages: usageMatches,
    keyAt,
    nodes: path => resIdx().nodes.get(path) ?? [],
    locations(key) {
      const order = new Map(locales.map((locale, i) => [locale, i]))
      const r = resIdx()
      const found = [
        ...(r.nodesByKey.get(key) ?? []),
      ]
      // A base key used with plural or context suffixes lives in its derived keys.
      if (found.length === 0) {
        for (const derived of r.global.derived.get(key) ?? [])
          found.push(...(r.nodesByKey.get(derived) ?? []))
      }
      return found.sort((a, b) => (order.get(a.locale) ?? 0) - (order.get(b.locale) ?? 0))
    },
    lookup: lookupMessage,
    sourceKeyAt: (path, range, key, binding) => sourceKeyAt(path, range, key, binding),
    sourceKeysAt(selections) {
      // Only optional prefixes and fallback namespaces need to query the prospective index.
      let pending: Set<KeyString> | undefined
      const pendingKeys = (): Set<KeyString> => {
        if (pending)
          return pending
        pending = new Set<KeyString>()
        for (const { key, target, relative } of planner.newKeyPaths(selections.map(s => s.key))) {
          pending.add(key)
          const { namespace, path } = keyIdFor(target, relative)
          for (let i = 1; i < path.length; i++)
            pending.add(joinKey(namespace, path.slice(0, i), config.keySeparator))
          for (const base of basesOf(key))
            pending.add(base)
        }
        return pending
      }
      return selections.map(({ path, range, key, binding }) => sourceKeyAt(path, range, key, binding, pendingKeys).raw)
    },
    keySlots: path => files.get(path)?.result.keySlots ?? [],
    keyCompletions: keyCompletionsOf,
    messageParams: (key, locale, file) => paramsOf(lookupMessage(key, locale, file)?.value, registry.placeholders),
    hardStrings(path) {
      if (path !== undefined) {
        return (files.get(path)?.result.hardStrings ?? []).map(h => ({ ...h, path }))
      }
      return [...hardStringPaths].sort(comparePath).flatMap(p => (files.get(p)?.result.hardStrings ?? []).map(h => ({ ...h, path: p })))
    },
    analyze,
    async loadHistory(historyOptions = {}) {
      await ready
      await history.load(historyOptions)
    },
    history: history.get,
    valueAt: history.valueAt,
    reviews,
    reviewFile: reviewStore && reviewFile,
    async reviewAuthor() {
      return config.review.author ?? await host.identity?.()
    },
    machine,
    planApprovals: query => planApprovals({ project, config, machine }, query),
    translators: registry.translators,
    planTranslation: translateOptions => (translations ??= createTranslation({ project, config, registry, host })).planTranslation(translateOptions),
    translate: (job, runOptions) => (translations ??= createTranslation({ project, config, registry, host })).translate(job, runOptions),
    prompt: (kind, locale, promptOptions = {}) => buildPrompt(project, kind, locale, promptOptions, {
      config,
      fallbacks,
      hooks: registry.plugins.flatMap(plugin => plugin.translatePrompt
        ? [plugin.translatePrompt]
        : []),
    }),
    explain,
    get typegenEnabled() {
      return typegenEnabled
    },
    localeInfo,
    text: path => fileTexts.get(path) ?? files.get(path)?.text ?? (path === reviewFile
      ? reviewText
      : path === typegenPath
        ? typegenText
        : undefined),
    owns: path => fileTexts.has(path) || files.has(path) || usageEligible(path) || (typegenEnabled && path === typegenPath),
    plan: (ops, options) => planner.plan(ops, options?.answers),
    planUnused: query => planUnusedDeletion({
      unused: analyze().unusedMessages,
      usages: getAllUsages(ensureUsageIndex()),
      namespaced,
      ignoreKeys: config.ignoreKeys,
      messages: (key, file, resource, resourcePath) => {
        const table = file === undefined
          ? resIdx().global
          : resIdx().files.get(file)
        const messages: { readonly locale: LocaleCode, readonly path: string }[] = []
        for (const [locale, list] of table?.messages.get(key) ?? []) {
          const message = resourcePath !== undefined
            ? list.find(item => (resourceStates.get(item.resource)?.resource.path ?? item.resource) === resourcePath)
            : resource === undefined
              ? list[0]
              : list.find(item => item.resource === resource)
          if (message) {
            messages.push({
              locale,
              path: resourceStates.get(message.resource)?.resource.path ?? message.resource,
            })
          }
        }
        return messages.sort((a, b) => locales.indexOf(a.locale) - locales.indexOf(b.locale))
      },
      plan: ops => planner.plan(ops),
    }, query),
    planFixes: (diagnostics, query) => planFixes(diagnostics, {
      usages: getAllUsages(ensureUsageIndex()),
      namespaced,
      plan: ops => planner.plan(ops),
    }, query),
    apply: (plan, applyOptions) => planner.apply(plan, applyOptions?.answers ?? {}),
    update,
    watch() {
      if (watcher || !host.watch)
        return
      watcher = host.watch(['**/*'], (events) => {
        void update(events)
      })
    },
    onChange(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    dispose() {
      watcher?.dispose()
      history.dispose()
      listeners.clear()
    },
  }
  return project
}
