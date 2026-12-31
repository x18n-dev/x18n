import type { X18nError } from '../errors'
import type { PluginRegistry } from '../plugins'
import type { FileLayer } from '../resource-hosts'
import type { CheckSetting, ResolvedConfig } from '../types/config'
import type { Diagnostic, JsonObject, KeyString, LocaleCode, LocaleInfo, Message, MessageRef, MessageState, MessageTree, NodeRange, Placeholder, Resource, ResourceId, Severity, Usage } from '../types/model'
import type { Check, CheckContext, DiagnosticInput, LocaleCoverage, MessageChange, PluralForm, ResolutionQuery, ResolutionStep, ScanResult, TypegenResult } from '../types/plugin'
import type { Analysis } from '../types/project'
import { keyJoiner, keyMatcher } from '../keys'
import { fallbackChain } from '../locale'
import { resourceHosts } from '../resource-hosts'
import { displayResourceId } from '../resource-id'
import { isOutdated } from './history'
import { dynamicReach } from './unused'
import { categoriesOf } from './usages'

interface UnusedLayer {
  readonly file: string | undefined
  readonly hosts: readonly string[]
  readonly resource?: ResourceId | undefined
  readonly resourcePath?: string | undefined
}

export interface ResourceState {
  readonly resource: Resource
  readonly hash: string
  readonly content: string
  /** Offset of the content in the file (non-zero for blocks). */
  readonly offset: number
  /** Keys as the project sees them, after resource transforms. */
  readonly tree: MessageTree
  /** The tree as stored in the file. Edits work on it. */
  readonly rawTree: MessageTree
  /** Maps a key path of `tree` to its path in `rawTree`. */
  readonly toStored: (path: readonly string[]) => string[]
  readonly ranges: ReadonlyMap<string, NodeRange>
  /** Descriptions of messages from the format and the transforms, keyed by `pathId(storedPath)`. */
  readonly descriptions: ReadonlyMap<string, string>
  readonly states: ReadonlyMap<string, MessageState>
  readonly labels: ReadonlyMap<string, string>
  readonly error: X18nError | undefined
  /** Read by running the file (`execute: true`), not by parsing it. */
  readonly execute: boolean
}

interface UsageChangeVersions {
  readonly prefix: number
  readonly unknown: number
  readonly subtree: number
  readonly undefined: number
}

interface AnalyzerState {
  readonly revision: number
  readonly resourceRevision: number
  readonly resourceKeySetRevision: number
  readonly reviewRevision: number
  readonly historyRevision: number
  readonly usageRevision: number
  readonly hardStringsRevision: number
  readonly scanErrorRevision: number
  readonly textRevision: number
  readonly sourceLocale: LocaleCode
  readonly locales: readonly LocaleCode[]
  readonly fallbacks: Readonly<Record<LocaleCode, LocaleCode>>
  readonly resources: readonly ResourceState[]
  readonly resourceErrors: readonly { readonly error: X18nError, readonly path: string }[]
  readonly scanErrors: readonly { readonly error: X18nError, readonly path: string }[]
  readonly discoveryErrors: readonly { readonly error: X18nError, readonly path: string }[]
  readonly messages: ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>>
  /** Messages owned by one source file, by that file's path: the `file` layer. */
  readonly fileMessages: ReadonlyMap<string, ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>>>
  /** The same messages by key and locale, for a lookup that does not name a file. */
  readonly fileMessageByKey: ReadonlyMap<KeyString, ReadonlyMap<LocaleCode, readonly Message[]>>
  /** The host sets of the file-layer resources that own a key, one group per resource. */
  readonly filesByKey: ReadonlyMap<KeyString, readonly FileLayer[]>
  readonly parents: ReadonlySet<KeyString>
  /** The keys of the nodes that are arrays. */
  readonly arrays: ReadonlySet<KeyString>
  readonly usages: () => readonly Usage[]
  readonly usagesByFile: ReadonlyMap<string, readonly Usage[]>
  readonly usagesByKey: ReadonlyMap<KeyString, readonly Usage[]>
  readonly prefixKeys: ReadonlyMap<KeyString, number>
  readonly unknownUsages: readonly Usage[]
  readonly subtreeKeys: ReadonlyMap<KeyString, number>
  readonly undefinedUsages: readonly Usage[]
  readonly dirtyUsageKeys: ReadonlySet<KeyString>
  readonly structuralUsageChange: boolean
  readonly usageChangeVersions: UsageChangeVersions
  readonly derived: ReadonlyMap<KeyString, readonly KeyString[]>
  readonly hasScanners: boolean
  readonly files: ReadonlyMap<string, { readonly result: ScanResult }>
  readonly hardStringPaths: ReadonlySet<string>
  readonly history: (key: KeyString, locale: LocaleCode, file?: string) => MessageChange | undefined
  /** Targets the review records mark as written against the current source value of their layer. */
  readonly fresh: (key: KeyString, locale: LocaleCode, file?: string) => boolean
  readonly reviews: CheckContext['reviews']
  readonly reachInvalidation: 'all' | ReadonlySet<string> | undefined
  readonly clearReachInvalidation: () => void
  readonly dirtyResourceKeys: 'all' | ReadonlySet<KeyString> | undefined
  readonly clearDirtyResourceKeys: () => void
  readonly dirtyUsageFiles: 'all' | ReadonlySet<string> | undefined
  readonly clearDirtyUsageFiles: () => void
  readonly changedResourcePaths: 'all' | ReadonlySet<string> | undefined
  readonly clearChangedResourcePaths: () => void
  readonly clearDirtyUsageKeys: () => void
}

export interface AnalyzerOptions {
  readonly config: ResolvedConfig
  readonly registry: PluginRegistry
  readonly state: () => AnalyzerState
  readonly basesOf: (key: KeyString) => readonly KeyString[]
  readonly formOf: (key: KeyString) => PluralForm | undefined
  readonly localeInfo: (code: LocaleCode) => LocaleInfo
  readonly text: (path: string) => string | undefined
  readonly typegen: () => TypegenResult | undefined
  /** Whether keys carry a namespace; a scoped dynamic usage reaches only keys of its namespace. */
  readonly namespaced: () => boolean
  /** The ordered steps a message lookup walks for a query. */
  readonly resolve: (query: ResolutionQuery) => readonly ResolutionStep[]
}

/** The level and options of a check in a config: the config setting, else the check's default. */
export function checkSetting(check: Check, checks: ResolvedConfig['checks']): { level: Severity | 'off', options: JsonObject } {
  return levelOf(checks[check.id]) ?? { level: check.defaultSeverity, options: {} }
}

function levelOf(setting: CheckSetting | undefined): { level: Severity | 'off', options: JsonObject } | undefined {
  if (setting === undefined)
    return undefined
  if (typeof setting === 'string')
    return { level: setting, options: {} }
  return { level: setting[0], options: setting[1] }
}

/**
 * The keys a locale needs: the reference keys, with plural forms swapped for the categories of the locale's
 * language. Forms the language lacks or may leave out (`item_zero` in English, `item_many` in French) count only where they exist.
 */
function messageAtStep(state: AnalyzerState, query: ResolutionQuery, step: ResolutionStep): Message | undefined {
  const key = step.key ?? query.key
  if (step.layer === 'global')
    return state.messages.get(key)?.get(step.locale)?.[0]
  const host = step.file ?? query.file
  return host === undefined
    ? undefined
    : state.fileMessages.get(host)?.get(key)?.get(step.locale)?.[0]
}

/** Whether a query's resolution reaches a message: non-empty in any step, or any message of the locale itself. */
function resolvesMessage(state: AnalyzerState, options: AnalyzerOptions, query: ResolutionQuery): boolean {
  for (const step of options.resolve(query)) {
    const message = messageAtStep(state, query, step)
    if (!message)
      continue
    if (step.locale === query.locale || (message.value !== undefined && message.value !== ''))
      return true
  }
  return false
}

/** The queries that can supply a key: the shared layer when it holds the key, and each host that owns a file layer of it. */
function coverageQueries(state: AnalyzerState, key: KeyString, locale: LocaleCode): ResolutionQuery[] {
  const queries: ResolutionQuery[] = []
  if (state.messages.has(key)) {
    queries.push({
      key,
      locale,
      layer: 'global',
      file: undefined,
    })
  }
  const hosts = new Set<string>()
  for (const layer of state.filesByKey.get(key) ?? []) {
    for (const host of layer.hosts)
      hosts.add(host)
  }
  for (const host of [...hosts].sort()) {
    queries.push({
      key,
      locale,
      layer: 'file',
      file: host,
    })
  }
  if (queries.length === 0) {
    queries.push({
      key,
      locale,
      layer: 'global',
      file: undefined,
    })
  }
  return queries
}

function hasOwnMessage(state: AnalyzerState, options: AnalyzerOptions, key: KeyString, locale: LocaleCode): boolean {
  for (const query of coverageQueries(state, key, locale)) {
    for (const step of options.resolve(query)) {
      if (step.locale === locale && messageAtStep(state, query, step) !== undefined)
        return true
    }
  }
  return false
}

function expectedKeys(state: AnalyzerState, options: AnalyzerOptions, reference: readonly KeyString[], locale: LocaleCode, hasDerived: boolean): readonly KeyString[] {
  if (!hasDerived)
    return reference
  const info = options.localeInfo(locale)
  const keys = new Set<KeyString>()
  for (const key of reference) {
    const form = options.formOf(key)
    if (!form || hasOwnMessage(state, options, key, locale))
      keys.add(key)
    form && categoriesOf(info, form.type, true).forEach(category => keys.add(form.keyOf(category)))
  }
  return [...keys].sort()
}

interface CoverageMessage {
  readonly message?: Message | undefined
  readonly present: boolean
  readonly empty?: boolean | undefined
  /** The message comes from a fallback step, so it counts as translated without being a message of this locale. */
  readonly inherited?: boolean | undefined
}

function coverageMessage(state: AnalyzerState, options: AnalyzerOptions, key: KeyString, locale: LocaleCode): CoverageMessage {
  let own: Message | undefined
  let inherited = false
  for (const query of coverageQueries(state, key, locale)) {
    for (const step of options.resolve(query)) {
      const message = messageAtStep(state, query, step)
      if (!message)
        continue
      const empty = message.value === undefined || message.value === ''
      if (step.locale === locale) {
        if (!empty) {
          return {
            message,
            present: true,
          }
        }
        own ??= message
      }
      else if (!empty) {
        inherited = true
      }
    }
  }
  if (own !== undefined) {
    return inherited
      ? {
          present: true,
          inherited: true,
        }
      : {
          message: own,
          present: true,
          empty: true,
        }
  }
  return inherited
    ? {
        present: true,
        inherited: true,
      }
    : { present: false }
}

interface CoverageFlags {
  readonly missing: boolean
  readonly empty: boolean
  readonly outdated: boolean
  readonly needsReview: boolean
  readonly reviewed: boolean
}

interface CoverageSnapshot {
  readonly value: LocaleCoverage[]
  readonly entries: ReadonlyMap<LocaleCode, Map<KeyString, CoverageFlags>>
}

function coverageFlags(state: AnalyzerState, options: AnalyzerOptions, key: KeyString, locale: LocaleCode): CoverageFlags {
  const base = {
    missing: false,
    empty: false,
    outdated: false,
    needsReview: false,
    reviewed: false,
  }
  const found = coverageMessage(state, options, key, locale)
  if (!found.present)
    return { ...base, missing: true }
  if (found.empty)
    return { ...base, empty: true }
  if (found.inherited || found.message === undefined)
    return base
  const message = found.message
  let outdated = false
  if (locale !== state.sourceLocale) {
    // A key can be stale or fresh in each layer, so each layer is asked; coverage still lists the key once.
    const staleAt = (file?: string): boolean =>
      !state.fresh(key, locale, file)
      && isOutdated(state.history(key, state.sourceLocale, file), state.history(key, locale, file))
    outdated = staleAt() || (state.filesByKey.get(key) ?? []).some(layer => layer.hosts.some(file => staleAt(file)))
  }
  return {
    ...base,
    outdated,
    needsReview: message.state === 'needs-review',
    reviewed: message.state === 'reviewed',
  }
}

function buildCoverage(locale: LocaleCode, reference: readonly KeyString[], entries: ReadonlyMap<KeyString, CoverageFlags>): LocaleCoverage {
  const missing: KeyString[] = []
  const empty: KeyString[] = []
  const outdated: KeyString[] = []
  const needsReview: KeyString[] = []
  const reviewed: KeyString[] = []
  for (const key of reference) {
    const flags = entries.get(key)
    if (!flags)
      continue
    if (flags.missing)
      missing.push(key)
    else if (flags.empty)
      empty.push(key)
    if (flags.outdated)
      outdated.push(key)
    if (flags.needsReview)
      needsReview.push(key)
    else if (flags.reviewed)
      reviewed.push(key)
  }
  return {
    locale,
    total: reference.length,
    translated: reference.length - missing.length - empty.length,
    missing,
    empty,
    outdated,
    needsReview,
    reviewed,
  }
}

function computeCoverage(state: AnalyzerState, options: AnalyzerOptions, sourceKeys: readonly KeyString[], removed: ReadonlySet<KeyString>, hasDerived: boolean): CoverageSnapshot {
  const hasRemoved = removed.size > 0
  const entries = new Map<LocaleCode, Map<KeyString, CoverageFlags>>()
  const value = state.locales.map((locale) => {
    // An item that a delete emptied is gone in every locale, so it is not part of the count either.
    const expected = expectedKeys(state, options, sourceKeys, locale, hasDerived)
    const reference = hasRemoved
      ? expected.filter(key => !removed.has(key))
      : expected
    const flags = new Map<KeyString, CoverageFlags>()
    for (const key of reference)
      flags.set(key, coverageFlags(state, options, key, locale))
    entries.set(locale, flags)
    return buildCoverage(locale, reference, flags)
  })
  return { value, entries }
}

function sameCoverageFlags(a: CoverageFlags | undefined, b: CoverageFlags): boolean {
  return a !== undefined
    && a.missing === b.missing
    && a.empty === b.empty
    && a.outdated === b.outdated
    && a.needsReview === b.needsReview
    && a.reviewed === b.reviewed
}

function updateCoverage(snapshot: CoverageSnapshot, state: AnalyzerState, options: AnalyzerOptions, reference: readonly KeyString[], dirtyKeys: ReadonlySet<KeyString>, sameReference: boolean): CoverageSnapshot & { readonly changed: boolean } {
  if (sameReference) {
    let anyChanged = false
    const localeChanges = new Map<LocaleCode, Map<KeyString, CoverageFlags>>()
    for (const locale of state.locales) {
      const prev = snapshot.entries.get(locale)
      for (const key of dirtyKeys) {
        if (!prev?.has(key))
          continue
        const next = coverageFlags(state, options, key, locale)
        if (!sameCoverageFlags(prev.get(key), next)) {
          anyChanged = true
          let changedForLocale = localeChanges.get(locale)
          if (!changedForLocale) {
            changedForLocale = new Map()
            localeChanges.set(locale, changedForLocale)
          }
          changedForLocale.set(key, next)
        }
      }
    }
    if (!anyChanged)
      return { value: snapshot.value, entries: snapshot.entries, changed: false }
    const entries = new Map<LocaleCode, Map<KeyString, CoverageFlags>>()
    const value = state.locales.map((locale, i) => {
      const changedForLocale = localeChanges.get(locale)
      const prev = snapshot.entries.get(locale) ?? new Map<KeyString, CoverageFlags>()
      if (!changedForLocale) {
        entries.set(locale, prev)
        return snapshot.value[i]!
      }
      const flags = new Map(prev)
      for (const [key, next] of changedForLocale)
        flags.set(key, next)
      entries.set(locale, flags)
      return buildCoverage(locale, reference, flags)
    })
    return { value, entries, changed: true }
  }
  const referenceSet = new Set(reference)
  const entries = new Map<LocaleCode, Map<KeyString, CoverageFlags>>()
  const value = state.locales.map((locale) => {
    const flags = new Map(snapshot.entries.get(locale) ?? [])
    for (const key of dirtyKeys) {
      if (referenceSet.has(key))
        flags.set(key, coverageFlags(state, options, key, locale))
      else
        flags.delete(key)
    }
    for (const key of reference) {
      if (!flags.has(key))
        flags.set(key, coverageFlags(state, options, key, locale))
    }
    entries.set(locale, flags)
    return buildCoverage(locale, reference, flags)
  })
  return { value, entries, changed: true }
}

function errorDiagnostics(state: AnalyzerState): Diagnostic[] {
  const out: Diagnostic[] = []
  for (const list of [state.discoveryErrors, state.resourceErrors, state.scanErrors]) {
    for (const { error, path } of list) {
      out.push({
        code: 'invalid-resource',
        severity: error.code.startsWith('X18N3')
          ? 'warning'
          : 'error',
        message: `${error.message} (${error.code})`,
        key: undefined,
        locale: undefined,
        location: {
          path,
          range: { start: 0, end: 0 },
        },
        fixes: [],
      })
    }
  }
  return out
}

const collator = new Intl.Collator()

function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  const pa = a.location?.path ?? ''
  const pb = b.location?.path ?? ''
  if (pa !== pb)
    return collator.compare(pa, pb)
  const diff = (a.location?.range.start ?? 0) - (b.location?.range.start ?? 0)
  if (diff !== 0)
    return diff
  return a.code === b.code
    ? 0
    : collator.compare(a.code, b.code)
}

function insertDiagnosticSorted(list: Diagnostic[], item: Diagnostic): void {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (compareDiagnostics(list[mid]!, item) <= 0)
      lo = mid + 1
    else
      hi = mid
  }
  list.splice(lo, 0, item)
}

interface ResourceSnapshot {
  readonly revision: number
  readonly keySetRevision: number
  readonly sourceKeys: readonly KeyString[]
  readonly allKeys: readonly KeyString[]
  readonly reference: readonly KeyString[]
  readonly tombstones: ReadonlySet<KeyString>
  readonly referenced: ReadonlySet<KeyString>
  readonly resourcePaths: ReadonlyMap<string, string>
  readonly resources: readonly Resource[]
  readonly resourceById: ReadonlyMap<ResourceId, Resource>
  readonly multiHostResources: ReadonlySet<ResourceId>
  readonly layerPaths: readonly string[]
  allMessages?: readonly Message[] | undefined
}

interface CheckDeps {
  usages: boolean
  unused: boolean
  dynamic: boolean
  undefinedUsages: boolean
  hardStrings: boolean
  text: boolean
  coverage: boolean
  removed: boolean
  history: boolean
  reviews: boolean
  messageValues: boolean
  messagesOrKeys: boolean
  aliasedLookup: boolean
}

interface DepVersions {
  readonly resource: number
  readonly resourceKeySet: number
  readonly usages: number
  readonly unused: number
  readonly dynamic: number
  readonly undefinedUsages: number
  readonly hardStrings: number
  readonly text: number
  readonly coverage: number
  readonly removed: number
  readonly history: number
  readonly reviews: number
}

interface CachedCheck {
  readonly diagnostics: readonly Diagnostic[]
  readonly deps: CheckDeps
  readonly versions: DepVersions
  readonly allHaveKey: boolean
  readonly allHaveLocationPath: boolean
  readonly failed?: boolean
}

interface CheckDelta {
  readonly removed: readonly Diagnostic[]
  readonly added: readonly Diagnostic[]
}

function onlyResourceChanged(cached: CachedCheck | undefined, current: DepVersions): boolean {
  return cached !== undefined
    && !cached.failed
    && cached.versions.resource !== current.resource
    && (!cached.deps.usages || cached.versions.usages === current.usages)
    && (!cached.deps.unused || cached.versions.unused === current.unused)
    && (!cached.deps.dynamic || cached.versions.dynamic === current.dynamic)
    && (!cached.deps.undefinedUsages || cached.versions.undefinedUsages === current.undefinedUsages)
    && (!cached.deps.hardStrings || cached.versions.hardStrings === current.hardStrings)
    && (!cached.deps.text || cached.versions.text === current.text)
    && (!cached.deps.coverage || cached.versions.coverage === current.coverage)
    && (!cached.deps.removed || cached.versions.removed === current.removed)
    && (!cached.deps.history || cached.versions.history === current.history)
    && (!cached.deps.reviews || cached.versions.reviews === current.reviews)
}

function onlyUsagesChanged(cached: CachedCheck | undefined, current: DepVersions): boolean {
  return cached !== undefined
    && !cached.failed
    && cached.versions.resource === current.resource
    && cached.deps.usages
    && cached.versions.usages !== current.usages
    && (!cached.deps.unused || cached.versions.unused === current.unused)
    && (!cached.deps.dynamic || cached.versions.dynamic === current.dynamic)
    && (!cached.deps.undefinedUsages || cached.versions.undefinedUsages === current.undefinedUsages)
    && (!cached.deps.hardStrings || cached.versions.hardStrings === current.hardStrings)
    && (!cached.deps.text || cached.versions.text === current.text)
    && (!cached.deps.coverage || cached.versions.coverage === current.coverage)
    && (!cached.deps.removed || cached.versions.removed === current.removed)
    && (!cached.deps.history || cached.versions.history === current.history)
    && (!cached.deps.reviews || cached.versions.reviews === current.reviews)
}

function cacheValid(cached: CachedCheck, current: DepVersions): boolean {
  if (cached.versions.resourceKeySet !== current.resourceKeySet)
    return false
  if (cached.failed && cached.versions.resource !== current.resource)
    return false
  const { deps, versions } = cached
  if (deps.messageValues && versions.resource !== current.resource)
    return false
  if (deps.usages && versions.usages !== current.usages)
    return false
  if (deps.unused && versions.unused !== current.unused)
    return false
  if (deps.dynamic && versions.dynamic !== current.dynamic)
    return false
  if (deps.undefinedUsages && versions.undefinedUsages !== current.undefinedUsages)
    return false
  if (deps.hardStrings && versions.hardStrings !== current.hardStrings)
    return false
  if (deps.text && versions.text !== current.text)
    return false
  if (deps.coverage && versions.coverage !== current.coverage)
    return false
  if (deps.removed && versions.removed !== current.removed)
    return false
  if (deps.history && versions.history !== current.history)
    return false
  if (deps.reviews && versions.reviews !== current.reviews)
    return false
  return true
}

function resolveMessageLocation(
  item: { readonly key?: KeyString | undefined, readonly file?: string | undefined, readonly locale?: LocaleCode | undefined },
  state: AnalyzerState,
  resourcePaths: ReadonlyMap<string, string>,
  formOf: (key: KeyString) => PluralForm | undefined,
): Diagnostic['location'] {
  if (item.key === undefined)
    return undefined
  // A plural form only a target locale needs (`item_few`) sits at the source's `other` form.
  const form = formOf(item.key)
  const key = form?.keyOf('other') ?? item.key
  // A message of a component's own block sits at that file, not in the shared table.
  const own = item.file === undefined
    ? undefined
    : state.fileMessages.get(item.file)?.get(item.key) ?? state.fileMessages.get(item.file)?.get(key)
  const byLocale = own ?? state.messages.get(item.key) ?? state.messages.get(key)
  const found = byLocale?.get(item.locale ?? state.sourceLocale)?.[0] ?? byLocale?.get(state.sourceLocale)?.[0]
  if (!found)
    return undefined
  return {
    path: resourcePaths.get(found.resource) ?? displayResourceId(found.resource),
    range: found.range?.key ?? { start: 0, end: 0 },
  }
}

function sameLocation(a: Diagnostic['location'], b: Diagnostic['location']): boolean {
  if (a === b)
    return true
  if (!a || !b)
    return false
  return a.path === b.path && a.range.start === b.range.start && a.range.end === b.range.end
}

function refreshAutoLocation(
  diagnostic: Diagnostic,
  state: AnalyzerState,
  resourcePaths: ReadonlyMap<string, string>,
  formOf: (key: KeyString) => PluralForm | undefined,
  changedPaths: 'all' | ReadonlySet<string> | undefined,
  autoLocated: WeakSet<Diagnostic>,
): Diagnostic {
  if (changedPaths === undefined
    || !autoLocated.has(diagnostic)
    || diagnostic.location === undefined
    || (changedPaths !== 'all' && !changedPaths.has(diagnostic.location.path))) {
    return diagnostic
  }
  const refreshed = resolveMessageLocation(diagnostic, state, resourcePaths, formOf)
  if (sameLocation(diagnostic.location, refreshed))
    return diagnostic
  const updated: Diagnostic = { ...diagnostic, location: refreshed }
  if (refreshed !== undefined)
    autoLocated.add(updated)
  return updated
}

function collectDiagnostics(
  check: Check,
  level: Severity,
  inputs: Iterable<DiagnosticInput>,
  config: ResolvedConfig,
  state: AnalyzerState,
  resourcePaths: ReadonlyMap<string, string>,
  formOf: (key: KeyString) => PluralForm | undefined,
  ignored: (key: KeyString) => boolean,
  autoLocated: WeakSet<Diagnostic>,
): Diagnostic[] {
  const out: Diagnostic[] = []
  const seen = new Set<string>()
  for (const item of inputs) {
    if (item.key !== undefined && ignored(item.key))
      continue
    const severity = config.strict && (item.severity ?? level) === 'warning'
      ? 'error'
      : item.severity ?? level
    let location = item.location
    let resolvedAutomatically = false
    if (!location && item.key !== undefined) {
      location = resolveMessageLocation(item, state, resourcePaths, formOf)
      resolvedAutomatically = location !== undefined
    }
    const diagnostic: Diagnostic = {
      code: check.id,
      severity,
      message: item.message,
      key: item.key,
      ...item.file === undefined
        ? {}
        : { file: item.file },
      ...item.resource === undefined
        ? {}
        : { resource: item.resource },
      locale: item.locale,
      location,
      fixes: item.fixes ?? [],
    }
    const id = `${diagnostic.code}\u0000${diagnostic.key ?? '\u0001'}\u0000${diagnostic.resource ?? diagnostic.file ?? '\u0001'}\u0000${diagnostic.locale ?? '\u0001'}\u0000${diagnostic.message}\u0000${diagnostic.location?.path ?? '\u0001'}\u0000${diagnostic.location?.range.start ?? '\u0001'}\u0000${diagnostic.location?.range.end ?? '\u0001'}`
    if (seen.has(id))
      continue
    seen.add(id)
    if (resolvedAutomatically)
      autoLocated.add(diagnostic)
    out.push(diagnostic)
  }
  return out
}

export function createAnalyzer(options: AnalyzerOptions): { readonly analyze: () => Analysis } {
  const { config, registry } = options
  let memo: Analysis | undefined
  const ignored = keyMatcher(config.ignoreKeys, config.keySeparator)
  const inUse = keyMatcher(config.usage.keysInUse, config.keySeparator)
  const hasDerived = config.usage.derivedKeys.length > 0
  const hasValidators = registry.placeholders.some(syntax => syntax.validate !== undefined)
  const referenceSyntaxes = registry.placeholders.filter(syntax => syntax.reference)
  const joiner = keyJoiner(config.keySeparator)
  // Values rarely change between revisions; finding placeholders is the cost of several checks.
  const placeholderCache = new Map<string, readonly Placeholder[]>()
  const emptyPlaceholders: readonly Placeholder[] = []
  const emptySyntaxErrors: readonly string[] = []
  const emptyMessages: readonly Message[] = []

  const placeholders = (value: string): readonly Placeholder[] => {
    let found = placeholderCache.get(value)
    if (!found) {
      if (registry.placeholders.length === 0) {
        found = emptyPlaceholders
      }
      else if (registry.placeholders.length === 1) {
        found = registry.placeholders[0]!.find(value)
        if (found.length > 1)
          found = [...found].sort((a, b) => a.range.start - b.range.start)
      }
      else {
        const list: Placeholder[] = []
        for (const syntax of registry.placeholders) {
          const items = syntax.find(value)
          for (const item of items)
            list.push(item)
        }
        if (list.length > 1)
          list.sort((a, b) => a.range.start - b.range.start)
        found = list.length === 0
          ? emptyPlaceholders
          : list
      }
      if (placeholderCache.size > 100_000)
        placeholderCache.clear()
      placeholderCache.set(value, found)
    }
    return found
  }

  const syntaxErrorCache = new Map<string, readonly string[]>()
  const syntaxErrors = hasValidators
    ? (value: string): readonly string[] => {
        let found = syntaxErrorCache.get(value)
        if (!found) {
          found = registry.placeholders.flatMap(syntax => syntax.validate?.(value) ?? [])
          if (syntaxErrorCache.size > 100_000)
            syntaxErrorCache.clear()
          syntaxErrorCache.set(value, found)
        }
        return found
      }
    : (): readonly string[] => emptySyntaxErrors

  // Enabled checks resolved once, since config is frozen.
  const activeChecks: { readonly check: Check, readonly level: Severity, readonly options: JsonObject }[] = []
  for (const check of registry.checks.values()) {
    const setting = checkSetting(check, config.checks)
    if (setting.level !== 'off')
      activeChecks.push({ check, level: setting.level, options: setting.options })
  }

  let resourceSnap: ResourceSnapshot | undefined
  let cachedCoverage: {
    readonly resourceRevision: number
    readonly historyRevision: number
    readonly reviewRevision: number
    readonly removedVersion: number
    readonly locales: readonly LocaleCode[]
    readonly reference: readonly KeyString[]
    readonly version: number
    readonly value: LocaleCoverage[]
    readonly entries: CoverageSnapshot['entries']
  } | undefined
  let coverageCounter = 0
  let cachedReach: {
    readonly resourceRevision: number
    readonly unknownVersion: number
    readonly value: ReturnType<typeof dynamicReach>
  } | undefined

  /** The layers static usages reach across project locales, rebuilt when resources or usages change. */
  let reachedCache: { usageRevision: number, readonly byPath: Map<string, Set<string>>, readonly counts: Map<string, number> } | undefined
  /** The unused messages by identity, and the keys of which every layer is unused, kept between analyzes. */
  let unusedById = new Map<string, MessageRef>()
  let unusedKeys = new Set<KeyString>()
  let unusedRefsCache: MessageRef[] | undefined
  let unusedListCache: KeyString[] | undefined
  let unusedKeySetRevision = -1
  let unusedReferencedVersion = -1
  let unusedRemovedVersion = -1
  let unusedHasScanners = false
  let unusedComputed = false
  let unusedVersion = 0
  let referencedVersion = 0
  let removedSet: Set<KeyString> = new Set()
  let removedVersion = 0

  const autoLocated = new WeakSet<Diagnostic>()
  const checkCache = new Map<string, CachedCheck>()
  let lastErrorKey = ''
  let lastErrors: Diagnostic[] = []
  let lastDiagnostics: Diagnostic[] = []
  let hasDiagnostics = false

  function collectReferenced(messages: AnalyzerState['messages'], sourceLocale: LocaleCode): Set<KeyString> {
    const referenced = new Set<KeyString>()
    if (referenceSyntaxes.length === 0)
      return referenced
    for (const byLocale of messages.values()) {
      const value = byLocale.get(sourceLocale)?.[0]?.value
      if (typeof value !== 'string')
        continue
      for (const syntax of referenceSyntaxes) {
        for (const p of syntax.find(value))
          referenced.add(p.name)
      }
    }
    return referenced
  }

  function sameKeySet(a: ReadonlySet<KeyString>, b: ReadonlySet<KeyString>): boolean {
    if (a.size !== b.size)
      return false
    for (const key of b) {
      if (!a.has(key))
        return false
    }
    return true
  }

  function collectTombstones(state: AnalyzerState): Set<KeyString> {
    const tombstones = new Set<KeyString>()
    if (state.arrays.size === 0)
      return tombstones
    const { sourceLocale, messages } = state
    const check = (key: KeyString, byLocale: ReadonlyMap<LocaleCode, readonly Message[]>): void => {
      const sourceEntry = byLocale.get(sourceLocale)
      if (sourceEntry !== undefined && sourceEntry[0]?.value === '' && state.arrays.has(key.slice(0, key.lastIndexOf(joiner))))
        tombstones.add(key)
    }
    for (const [key, byLocale] of messages)
      check(key, byLocale)
    for (const table of state.fileMessages.values()) {
      for (const [key, byLocale] of table)
        check(key, byLocale)
    }
    return tombstones
  }

  function getResourceSnapshot(state: AnalyzerState): ResourceSnapshot {
    if (resourceSnap && resourceSnap.revision === state.resourceRevision)
      return resourceSnap
    if (resourceSnap && resourceSnap.keySetRevision === state.resourceKeySetRevision) {
      const tombstones = state.arrays.size > 0
        ? collectTombstones(state)
        : resourceSnap.tombstones
      const referenced = referenceSyntaxes.length > 0
        ? collectReferenced(state.messages, state.sourceLocale)
        : resourceSnap.referenced
      if (referenceSyntaxes.length > 0 && !sameKeySet(resourceSnap.referenced, referenced))
        referencedVersion++
      resourceSnap = {
        ...resourceSnap,
        revision: state.resourceRevision,
        tombstones,
        referenced,
        allMessages: undefined,
      }
      return resourceSnap
    }
    const { sourceLocale, messages } = state
    const sourceKeys: KeyString[] = []
    const allKeys: KeyString[] = []
    const tombstones = new Set<KeyString>()
    const hasArrays = state.arrays.size > 0
    // Both layers in one pass, with sets for the keys that must appear once: `includes` here was quadratic.
    const seen = new Set<KeyString>()
    const seenSource = new Set<KeyString>()
    const add = (key: KeyString, byLocale: ReadonlyMap<LocaleCode, readonly Message[]>): void => {
      if (!seen.has(key)) {
        seen.add(key)
        allKeys.push(key)
      }
      const sourceEntry = byLocale.get(sourceLocale)
      if (sourceEntry === undefined)
        return
      if (!seenSource.has(key)) {
        seenSource.add(key)
        sourceKeys.push(key)
      }
      if (hasArrays && sourceEntry[0]?.value === '' && state.arrays.has(key.slice(0, key.lastIndexOf(joiner))))
        tombstones.add(key)
    }
    for (const [key, byLocale] of messages)
      add(key, byLocale)
    for (const table of state.fileMessages.values()) {
      for (const [key, byLocale] of table)
        add(key, byLocale)
    }
    allKeys.sort()
    sourceKeys.sort()
    const reference = sourceKeys.length > 0
      ? sourceKeys
      : allKeys
    const resourcePaths = new Map<string, string>()
    const resourceById = new Map<ResourceId, Resource>()
    const multiHostResources = new Set<ResourceId>()
    const layerSet = new Set<string>()
    const resources: Resource[] = []
    for (const s of state.resources) {
      const resource = s.resource
      resourcePaths.set(resource.id, resource.path)
      resourceById.set(resource.id, resource)
      resources.push(resource)
      if ((resource.hosts?.length ?? 0) > 1)
        multiHostResources.add(resource.id)
      if (resource.layer === 'file') {
        const host = resourceHosts(resource)[0]
        if (host !== undefined)
          layerSet.add(host)
      }
    }
    const layerPaths = [...layerSet].sort()
    const referenced = collectReferenced(messages, sourceLocale)
    if (!resourceSnap || !sameKeySet(resourceSnap.referenced, referenced))
      referencedVersion++
    resourceSnap = {
      revision: state.resourceRevision,
      keySetRevision: state.resourceKeySetRevision,
      sourceKeys,
      allKeys,
      reference,
      tombstones,
      referenced,
      resourcePaths,
      resources,
      resourceById,
      multiHostResources,
      layerPaths,
    }
    return resourceSnap
  }

  function getAllMessages(state: AnalyzerState, snap: ResourceSnapshot): readonly Message[] {
    if (snap.allMessages !== undefined)
      return snap.allMessages
    const out: Message[] = []
    const multiHost = snap.multiHostResources
    const seen = multiHost.size > 0
      ? new Set<string>()
      : undefined
    for (const byLocale of state.messages.values()) {
      for (const list of byLocale.values())
        out.push(list[0]!)
    }
    for (const table of state.fileMessages.values()) {
      for (const byLocale of table.values()) {
        for (const list of byLocale.values()) {
          const msg = list[0]!
          if (seen !== undefined && multiHost.has(msg.resource)) {
            const id = `${msg.resource}\u0000${msg.key}\u0000${msg.locale}`
            if (seen.has(id))
              continue
            seen.add(id)
          }
          out.push(msg)
        }
      }
    }
    snap.allMessages = out
    return out
  }

  function updateRemoved(tombstones: ReadonlySet<KeyString>, isUsed: (key: KeyString) => boolean): void {
    if (tombstones.size === 0) {
      if (removedSet.size > 0) {
        removedSet = new Set()
        removedVersion++
      }
      return
    }
    const nextRemoved = new Set<KeyString>()
    for (const key of tombstones) {
      if (!isUsed(key))
        nextRemoved.add(key)
    }
    if (nextRemoved.size !== removedSet.size || [...nextRemoved].some(k => !removedSet.has(k))) {
      removedSet = nextRemoved
      removedVersion++
    }
  }

  /** One id per message: its file-layer resource group, or the shared layer. */
  function unusedLayerId(key: KeyString, layer: UnusedLayer): string {
    return layer.file === undefined
      ? key
      : `${layer.resourcePath ?? layer.file}\u0000${layer.hosts.join(',')}\u0000${key}`
  }

  function unusedRef(key: KeyString, layer: UnusedLayer): MessageRef {
    if (layer.file === undefined)
      return { key, file: undefined }
    return {
      key,
      file: layer.file,
      ...layer.resource === undefined
        ? {}
        : { resource: layer.resource },
      ...layer.resourcePath === undefined
        ? {}
        : { resourcePath: layer.resourcePath },
      ...layer.hosts.length > 1
        ? { hosts: layer.hosts }
        : {},
    }
  }

  function unusedLayerOfGroup(groups: readonly FileLayer[], index: number): UnusedLayer {
    const layer = groups[index]!
    const file = layer.hosts[0]
    const overlap = groups.some((other, i) => i !== index && other.hosts.some(host => layer.hosts.includes(host)))
    const exact = layer.hosts.length > 1 || overlap
    return {
      file,
      hosts: layer.hosts,
      ...exact
        ? { resource: layer.resource, resourcePath: layer.path }
        : {},
    }
  }

  /** The layers of a key that exist: the global one, then one entry per file-layer resource group. */
  function unusedLayersOf(state: AnalyzerState, key: KeyString): UnusedLayer[] {
    const layers: UnusedLayer[] = []
    if (state.messages.has(key))
      layers.push({ file: undefined, hosts: [] })
    const groups = state.filesByKey.get(key) ?? []
    for (const index of groups.keys()) {
      if (groups[index]!.hosts[0] === undefined)
        continue
      layers.push(unusedLayerOfGroup(groups, index))
    }
    return layers
  }

  /** The unused-layer id a resolved message belongs to, or undefined when its resource is not indexed under the key. */
  function messageLayerId(state: AnalyzerState, resourceById: ReadonlyMap<ResourceId, Resource>, key: KeyString, message: Message): string | undefined {
    const resource = resourceById.get(message.resource)
    if (!resource || resource.layer === 'global')
      return key
    const groups = state.filesByKey.get(key) ?? []
    const hosts = resourceHosts(resource)
    const index = groups.findIndex(group =>
      group.resource === resource.id
      || (group.path === resource.path && group.hosts.length === hosts.length && group.hosts.every((host, i) => host === hosts[i])),
    )
    if (index < 0)
      return undefined
    return unusedLayerId(key, unusedLayerOfGroup(groups, index))
  }

  /** The unused layers of one key. Nothing is unused when a dynamic or derived spelling reaches it. */
  function unusedLayersOfKey(state: AnalyzerState, key: KeyString, reached: (key: KeyString) => boolean, isUnusedAt: (key: KeyString, layer: UnusedLayer) => boolean): { readonly layers: UnusedLayer[], readonly unused: UnusedLayer[] } {
    const layers = unusedLayersOf(state, key)
    if (removedSet.has(key) || reached(key))
      return { layers, unused: [] }
    return {
      layers,
      unused: layers.filter(layer => isUnusedAt(key, layer)),
    }
  }

  /**
   * Recomputes the unused state of one key, and says whether anything a caller can see changed. A key no layer reads is
   * added to `unusedKeys`; the same spelling read by one layer keeps its entry on the other.
   */
  function refreshKeyUnused(state: AnalyzerState, key: KeyString, reached: (key: KeyString) => boolean, isUnusedAt: (key: KeyString, layer: UnusedLayer) => boolean): boolean {
    const { layers, unused } = unusedLayersOfKey(state, key, reached, isUnusedAt)
    const unusedIds = new Set(unused.map(layer => unusedLayerId(key, layer)))
    let changed = false
    for (const layer of layers) {
      const id = unusedLayerId(key, layer)
      const want = unusedIds.has(id)
      if (want === unusedById.has(id))
        continue
      if (want)
        unusedById.set(id, unusedRef(key, layer))
      else
        unusedById.delete(id)
      changed = true
    }
    const complete = layers.length > 0 && unused.length === layers.length
    if (complete !== unusedKeys.has(key)) {
      if (complete)
        unusedKeys.add(key)
      else
        unusedKeys.delete(key)
      changed = true
    }
    return changed
  }

  function unusedStale(state: AnalyzerState): boolean {
    return !unusedComputed
      || unusedKeySetRevision !== state.resourceKeySetRevision
      || unusedReferencedVersion !== referencedVersion
      || unusedRemovedVersion !== removedVersion
      || unusedHasScanners !== state.hasScanners
      || state.structuralUsageChange
  }

  function sameUnused(
    refs: ReadonlyMap<string, MessageRef>,
    keys: ReadonlySet<KeyString>,
    nextRefs: ReadonlyMap<string, MessageRef>,
    nextKeys: ReadonlySet<KeyString>,
  ): boolean {
    if (refs.size !== nextRefs.size || keys.size !== nextKeys.size)
      return false
    for (const id of nextRefs.keys()) {
      if (!refs.has(id))
        return false
    }
    for (const key of nextKeys) {
      if (!keys.has(key))
        return false
    }
    return true
  }

  /**
   * Every key, from scratch: a resource or removed change can move any of them, and a key that went away has to leave the
   * lists even when it was the only one.
   */
  function rebuildUnused(state: AnalyzerState, allKeys: readonly KeyString[], reached: (key: KeyString) => boolean, isUnusedAt: (key: KeyString, layer: UnusedLayer) => boolean): boolean {
    const nextRefs = new Map<string, MessageRef>()
    const nextKeys = new Set<KeyString>()
    if (state.hasScanners) {
      for (const key of allKeys) {
        const { layers, unused } = unusedLayersOfKey(state, key, reached, isUnusedAt)
        for (const layer of unused)
          nextRefs.set(unusedLayerId(key, layer), unusedRef(key, layer))
        if (layers.length > 0 && unused.length === layers.length)
          nextKeys.add(key)
      }
    }
    const changed = !unusedComputed || !sameUnused(unusedById, unusedKeys, nextRefs, nextKeys)
    unusedById = nextRefs
    unusedKeys = nextKeys
    unusedKeySetRevision = state.resourceKeySetRevision
    unusedReferencedVersion = referencedVersion
    unusedRemovedVersion = removedVersion
    unusedHasScanners = state.hasScanners
    unusedComputed = true
    return changed
  }

  /** The keys a usage change touched, and the derived keys that read them. */
  function refreshDirtyKeys(state: AnalyzerState, reached: (key: KeyString) => boolean, isUnusedAt: (key: KeyString, layer: UnusedLayer) => boolean): boolean {
    let changed = false
    for (const key of state.dirtyUsageKeys) {
      if (refreshKeyUnused(state, key, reached, isUnusedAt))
        changed = true
      if (!hasDerived)
        continue
      for (const derived of state.derived.get(key) ?? []) {
        if (refreshKeyUnused(state, derived, reached, isUnusedAt))
          changed = true
      }
    }
    return changed
  }

  /**
   * Records the unused messages, by identity and by key. A resource change rebuilds every key, a usage change refreshes
   * the keys that usage touched, so an edit does not walk the project.
   */
  function updateUnused(state: AnalyzerState, allKeys: readonly KeyString[], reached: (key: KeyString) => boolean, isUnusedAt: (key: KeyString, layer: UnusedLayer) => boolean): void {
    const stale = unusedStale(state)
    if (!stale && state.dirtyUsageKeys.size === 0)
      return
    const changed = stale
      ? rebuildUnused(state, allKeys, reached, isUnusedAt)
      : refreshDirtyKeys(state, reached, isUnusedAt)
    if (!changed)
      return
    unusedRefsCache = undefined
    unusedListCache = undefined
    unusedVersion++
  }

  function unusedRefs(): readonly MessageRef[] {
    return unusedRefsCache ??= [
      ...unusedById.values(),
    ]
  }

  function unusedList(): readonly KeyString[] {
    return unusedListCache ??= [
      ...unusedKeys,
    ].sort()
  }

  function refreshCachedLocations(
    checkId: string,
    cached: CachedCheck,
    state: AnalyzerState,
    snap: ResourceSnapshot,
    currentVersions: DepVersions,
  ): CheckDelta | undefined {
    const changedPaths = state.changedResourcePaths
    if (cached.versions.resource === currentVersions.resource || changedPaths === undefined || cached.diagnostics.length === 0)
      return undefined
    let updatedList: Diagnostic[] | undefined
    const removed: Diagnostic[] = []
    const added: Diagnostic[] = []
    for (let i = 0; i < cached.diagnostics.length; i++) {
      const diagnostic = cached.diagnostics[i]!
      const updated = refreshAutoLocation(diagnostic, state, snap.resourcePaths, options.formOf, changedPaths, autoLocated)
      if (updated !== diagnostic) {
        updatedList ??= [...cached.diagnostics]
        updatedList[i] = updated
        removed.push(diagnostic)
        added.push(updated)
      }
    }
    if (!updatedList)
      return undefined
    checkCache.set(checkId, {
      ...cached,
      diagnostics: updatedList,
      versions: currentVersions,
    })
    return { removed, added }
  }

  function filterKeysFor(table: ReadonlyMap<KeyString, unknown> | undefined, onlyKeys: ReadonlySet<KeyString> | undefined): KeyString[] {
    if (!table)
      return []
    if (!onlyKeys) {
      return [
        ...table.keys(),
      ]
    }
    const out: KeyString[] = []
    if (onlyKeys.size <= table.size) {
      for (const key of onlyKeys) {
        if (table.has(key))
          out.push(key)
      }
    }
    else {
      for (const key of table.keys()) {
        if (onlyKeys.has(key))
          out.push(key)
      }
    }
    return out
  }

  function collectScopedMessages(
    state: AnalyzerState,
    snap: ResourceSnapshot,
    onlyKeys: ReadonlySet<KeyString> | undefined,
    locale: LocaleCode | undefined,
  ): readonly Message[] {
    if (!onlyKeys && locale === undefined)
      return getAllMessages(state, snap)
    const { messages, fileMessages } = state
    const out: Message[] = []
    const multiHost = snap.multiHostResources
    const seen = multiHost.size > 0
      ? new Set<string>()
      : undefined
    const pushMessage = (msg: Message, checkMulti: boolean): void => {
      if (checkMulti && seen !== undefined && multiHost.has(msg.resource)) {
        const id = `${msg.resource}\u0000${msg.key}\u0000${msg.locale}`
        if (seen.has(id))
          return
        seen.add(id)
      }
      out.push(msg)
    }
    const pushByLocale = (byLocale: ReadonlyMap<LocaleCode, readonly Message[]>, checkMulti: boolean): void => {
      if (locale !== undefined) {
        const list = byLocale.get(locale)
        if (list)
          pushMessage(list[0]!, checkMulti)
        return
      }
      for (const list of byLocale.values())
        pushMessage(list[0]!, checkMulti)
    }
    if (onlyKeys) {
      for (const key of onlyKeys) {
        const globalByLocale = messages.get(key)
        if (globalByLocale)
          pushByLocale(globalByLocale, false)
        for (const layer of state.filesByKey.get(key) ?? []) {
          for (const host of layer.hosts) {
            const fileByLocale = fileMessages.get(host)?.get(key)
            if (fileByLocale)
              pushByLocale(fileByLocale, true)
          }
        }
      }
      return out
    }
    for (const byLocale of messages.values())
      pushByLocale(byLocale, false)
    for (const table of fileMessages.values()) {
      for (const byLocale of table.values())
        pushByLocale(byLocale, true)
    }
    return out
  }

  function mergeIncrementalDiags(
    cached: CachedCheck,
    next: Diagnostic[],
    onlyKeys: ReadonlySet<KeyString> | undefined,
    onlyFiles: ReadonlySet<string> | undefined,
    state: AnalyzerState,
    snap: ResourceSnapshot,
  ): { readonly diagnostics: Diagnostic[], readonly delta: CheckDelta } {
    const kept: Diagnostic[] = []
    const removed: Diagnostic[] = []
    const added: Diagnostic[] = [...next]
    if (onlyKeys) {
      const changedPaths = state.changedResourcePaths
      for (const diagnostic of cached.diagnostics) {
        if (diagnostic.key === undefined || onlyKeys.has(diagnostic.key)) {
          removed.push(diagnostic)
          continue
        }
        const updated = refreshAutoLocation(diagnostic, state, snap.resourcePaths, options.formOf, changedPaths, autoLocated)
        if (updated !== diagnostic) {
          removed.push(diagnostic)
          added.push(updated)
        }
        kept.push(updated)
      }
    }
    else if (onlyFiles) {
      for (const diagnostic of cached.diagnostics) {
        if (diagnostic.location?.path === undefined || onlyFiles.has(diagnostic.location.path)) {
          removed.push(diagnostic)
          continue
        }
        kept.push(diagnostic)
      }
    }
    return {
      diagnostics: next.length > 0
        ? [
            ...kept,
            ...next,
          ]
        : kept,
      delta: { removed, added },
    }
  }

  function collectScopedUsages(
    state: AnalyzerState,
    onlyFiles: ReadonlySet<string> | undefined,
    onlyKeys: ReadonlySet<KeyString> | undefined,
  ): readonly Usage[] {
    if (onlyFiles) {
      const out: Usage[] = []
      for (const path of onlyFiles) {
        for (const usage of state.usagesByFile.get(path) ?? [])
          out.push(usage)
      }
      return out
    }
    if (onlyKeys) {
      const out: Usage[] = []
      for (const key of onlyKeys) {
        for (const usage of state.usagesByKey.get(key) ?? [])
          out.push(usage)
      }
      return out
    }
    return state.usages()
  }

  function runCheckEntry(
    entry: { readonly check: Check, readonly level: Severity, readonly options: JsonObject },
    state: AnalyzerState,
    snap: ResourceSnapshot,
    coverage: LocaleCoverage[],
    reach: ReturnType<typeof dynamicReach>,
    currentVersions: DepVersions,
    fallbacksOf: (locale: LocaleCode) => readonly LocaleCode[],
  ): 'full' | CheckDelta | undefined {
    const { check, level, options: checkOptions } = entry
    const cached = checkCache.get(check.id)
    if (cached && cacheValid(cached, currentVersions))
      return refreshCachedLocations(check.id, cached, state, snap, currentVersions)
    const dirtyKeys = state.dirtyResourceKeys
    const dirtyFiles = state.dirtyUsageFiles
    const onlyKeys = check.incremental === true
      && onlyResourceChanged(cached, currentVersions)
      && dirtyKeys instanceof Set
      && (!cached!.deps.usages || (!cached!.deps.messagesOrKeys && cached!.allHaveKey && !cached!.deps.aliasedLookup))
      ? dirtyKeys
      : undefined
    const onlyFiles = onlyKeys === undefined
      && check.incremental === true
      && onlyUsagesChanged(cached, currentVersions)
      && !cached!.deps.messagesOrKeys
      && cached!.allHaveLocationPath
      && dirtyFiles instanceof Set
      ? dirtyFiles
      : undefined
    const deps: CheckDeps = {
      usages: false,
      unused: false,
      dynamic: false,
      undefinedUsages: false,
      hardStrings: false,
      text: false,
      coverage: false,
      removed: false,
      history: false,
      reviews: false,
      messageValues: false,
      messagesOrKeys: false,
      aliasedLookup: false,
    }
    const { messages, fileMessages, fileMessageByKey, sourceLocale, locales, hasScanners, undefinedUsages } = state
    const messagesIn = (key: KeyString, locale: LocaleCode, file?: string): readonly Message[] =>
      (file === undefined
        ? messages.get(key)
        : fileMessages.get(file)?.get(key))?.get(locale) ?? emptyMessages
    const ctx: CheckContext = {
      config,
      options: checkOptions,
      sourceLocale,
      locales,
      fallbacks: fallbacksOf,
      resources: snap.resources,
      get hasScanners() {
        deps.unused = true
        return hasScanners
      },
      // The shared layer only: file layer keys are read through `keysOf(file)`.
      keys: () => {
        deps.messagesOrKeys = true
        return filterKeysFor(messages, onlyKeys)
      },
      keysOf: (file) => {
        deps.messagesOrKeys = true
        return filterKeysFor(file === undefined
          ? messages
          : fileMessages.get(file), onlyKeys)
      },
      layers: () => snap.layerPaths,
      messages: (locale) => {
        deps.messageValues = true
        deps.messagesOrKeys = true
        return collectScopedMessages(state, snap, onlyKeys, locale)
      },
      message: (key, locale, file) => {
        deps.messageValues = true
        return file === undefined
          ? messages.get(key)?.get(locale)?.[0] ?? fileMessageByKey.get(key)?.get(locale)?.[0]
          : fileMessages.get(file)?.get(key)?.get(locale)?.[0]
      },
      lookup: (key, locale, file) => {
        deps.messageValues = true
        const query: ResolutionQuery = {
          key,
          locale,
          layer: file === undefined
            ? 'global'
            : 'file',
          file,
        }
        for (const step of options.resolve(query)) {
          if (step.key !== undefined && step.key !== query.key)
            deps.aliasedLookup = true
          const message = messageAtStep(state, query, step)
          if (message)
            return message
        }
        return undefined
      },
      resolves: (key, locale, file) => {
        deps.messageValues = true
        const query: ResolutionQuery = {
          key,
          locale,
          layer: file === undefined
            ? 'global'
            : 'file',
          file,
        }
        for (const step of options.resolve(query)) {
          if (step.key !== undefined && step.key !== query.key)
            deps.aliasedLookup = true
        }
        return resolvesMessage(state, options, query)
      },
      duplicates: (key, locale, file) => {
        deps.messageValues = true
        deps.messagesOrKeys = true
        return onlyKeys && !onlyKeys.has(key)
          ? emptyMessages
          : messagesIn(key, locale, file)
      },
      formOf: options.formOf,
      usages: () => {
        deps.usages = true
        return collectScopedUsages(state, onlyFiles, onlyKeys)
      },
      coverage: () => {
        deps.coverage = true
        return coverage
      },
      unused: () => {
        deps.unused = true
        return unusedList()
      },
      unusedMessages: () => {
        deps.unused = true
        return unusedRefs()
      },
      removed: (key) => {
        deps.removed = true
        return removedSet.has(key)
      },
      dynamicUsages: (key) => {
        deps.dynamic = true
        return reach.reaching(key)
      },
      undefinedUsages: () => {
        deps.undefinedUsages = true
        return undefinedUsages
      },
      placeholders,
      placeholderSyntaxes: registry.placeholders,
      syntaxErrors,
      localeInfo: options.localeInfo,
      get typegen() {
        deps.messageValues = true
        deps.text = true
        return options.typegen()
      },
      text: (path) => {
        deps.text = true
        return options.text(path)
      },
      history: (key, locale, file) => {
        deps.history = true
        return state.history(key, locale, file)
      },
      fresh: (key, locale, file) => {
        deps.reviews = true
        deps.messageValues = true
        return state.fresh(key, locale, file)
      },
      reviews: (filter) => {
        deps.reviews = true
        return state.reviews(filter)
      },
      * hardStrings() {
        deps.hardStrings = true
        for (const path of state.hardStringPaths) {
          const file = state.files.get(path)
          if (!file)
            continue
          for (const hard of file.result.hardStrings ?? [])
            yield { ...hard, path }
        }
      },
    }
    let checkDiags: Diagnostic[]
    let failed = false
    let delta: 'full' | CheckDelta = 'full'
    try {
      const next = collectDiagnostics(check, level, check.run(ctx), config, state, snap.resourcePaths, options.formOf, ignored, autoLocated)
      if ((onlyKeys || onlyFiles) && cached) {
        const merged = mergeIncrementalDiags(cached, next, onlyKeys, onlyFiles, state, snap)
        checkDiags = merged.diagnostics
        delta = merged.delta
      }
      else {
        checkDiags = next
      }
    }
    catch (error) {
      failed = true
      checkDiags = [
        {
          code: check.id,
          severity: 'error',
          message: `Check failed: ${error instanceof Error
            ? error.message
            : String(error)}`,
          key: undefined,
          locale: undefined,
          location: undefined,
          fixes: [],
        },
      ]
    }
    const mergedDeps = { ...deps }
    if ((onlyKeys || onlyFiles) && cached) {
      for (const key of Object.keys(mergedDeps) as (keyof CheckDeps)[]) {
        if (cached.deps[key])
          mergedDeps[key] = true
      }
    }
    checkCache.set(check.id, {
      diagnostics: checkDiags,
      deps: mergedDeps,
      versions: currentVersions,
      allHaveKey: checkDiags.every(diagnostic => diagnostic.key !== undefined),
      allHaveLocationPath: checkDiags.every(diagnostic => diagnostic.location?.path !== undefined),
      ...failed
        ? { failed: true }
        : {},
    })
    return delta
  }

  function ensureCoverage(state: AnalyzerState, reference: readonly KeyString[]): NonNullable<typeof cachedCoverage> {
    const dirtyCoverageKeys = cachedCoverage
      && !hasDerived
      && removedSet.size === 0
      && state.dirtyResourceKeys instanceof Set
      && cachedCoverage.locales.length === state.locales.length
      && cachedCoverage.locales.every((locale, i) => locale === state.locales[i])
      ? state.dirtyResourceKeys
      : undefined
    if (!cachedCoverage
      || cachedCoverage.historyRevision !== state.historyRevision
      || cachedCoverage.reviewRevision !== state.reviewRevision
      || cachedCoverage.removedVersion !== removedVersion) {
      const snapshot = computeCoverage(state, options, reference, removedSet, hasDerived)
      cachedCoverage = {
        resourceRevision: state.resourceRevision,
        historyRevision: state.historyRevision,
        reviewRevision: state.reviewRevision,
        removedVersion,
        locales: [...state.locales],
        reference,
        version: ++coverageCounter,
        value: snapshot.value,
        entries: snapshot.entries,
      }
      return cachedCoverage
    }
    if (cachedCoverage.resourceRevision !== state.resourceRevision) {
      if (dirtyCoverageKeys) {
        const snapshot = updateCoverage(cachedCoverage, state, options, reference, dirtyCoverageKeys, cachedCoverage.reference === reference)
        cachedCoverage = {
          ...cachedCoverage,
          resourceRevision: state.resourceRevision,
          reference,
          version: snapshot.changed
            ? ++coverageCounter
            : cachedCoverage.version,
          value: snapshot.value,
          entries: snapshot.entries,
        }
      }
      else {
        const snapshot = computeCoverage(state, options, reference, removedSet, hasDerived)
        cachedCoverage = {
          resourceRevision: state.resourceRevision,
          historyRevision: state.historyRevision,
          reviewRevision: state.reviewRevision,
          removedVersion,
          locales: [...state.locales],
          reference,
          version: ++coverageCounter,
          value: snapshot.value,
          entries: snapshot.entries,
        }
      }
    }
    return cachedCoverage
  }

  function mergeDiagnostics(canPatch: boolean, removedDiags: readonly Diagnostic[], addedDiags: readonly Diagnostic[]): void {
    if (canPatch && removedDiags.length + addedDiags.length <= 256 && lastDiagnostics.length > 256) {
      if (removedDiags.length > 0 || addedDiags.length > 0) {
        const removedSet = removedDiags.length > 0
          ? new Set(removedDiags)
          : undefined
        const next = removedSet
          ? lastDiagnostics.filter(diagnostic => !removedSet.has(diagnostic))
          : [...lastDiagnostics]
        for (const item of addedDiags)
          insertDiagnosticSorted(next, item)
        lastDiagnostics = next
      }
      return
    }
    const diagnostics: Diagnostic[] = [...lastErrors]
    for (const { check } of activeChecks) {
      const list = checkCache.get(check.id)?.diagnostics
      if (list)
        diagnostics.push(...list)
    }
    if (diagnostics.length > 1)
      diagnostics.sort(compareDiagnostics)
    lastDiagnostics = diagnostics
  }

  function analyze(): Analysis {
    const state = options.state()
    if (memo && memo.revision === state.revision)
      return memo
    const snap = getResourceSnapshot(state)
    const { allKeys, reference, tombstones, referenced } = snap

    let prefixes: KeyString[] | undefined
    let subtrees: KeyString[] | undefined
    const getPrefixes = (): KeyString[] => prefixes ??= [
      ...state.prefixKeys.keys(),
    ]
    const getSubtrees = (): KeyString[] => subtrees ??= [
      ...state.subtreeKeys.keys(),
    ].map(k => `${k}${joiner}`)

    /** A dynamic, subtree, derived or referenced spelling reaches a key without naming its layer, so it marks the key used. */
    const reachedBySpelling = (key: KeyString): boolean => {
      if (inUse(key) || referenced.has(key))
        return true
      if (hasDerived && options.basesOf(key).some(base => state.usagesByKey.has(base) || inUse(base)))
        return true
      if (state.subtreeKeys.size > 0 && getSubtrees().some(subtree => key.startsWith(subtree)))
        return true
      return state.prefixKeys.size > 0 && getPrefixes().some(prefix => key.startsWith(prefix))
    }

    const reachedIdsOf = (usages: Iterable<Usage>): Set<string> => {
      const ids = new Set<string>()
      for (const usage of usages) {
        if (usage.dynamic !== false || usage.key === undefined)
          continue
        for (const locale of state.locales) {
          const query: ResolutionQuery = {
            key: usage.key,
            locale,
            layer: usage.layer,
            file: usage.layer === 'file'
              ? usage.file
              : undefined,
          }
          for (const step of options.resolve(query)) {
            const message = messageAtStep(state, query, step)
            if (!message)
              continue
            const id = messageLayerId(state, snap.resourceById, step.key ?? query.key, message)
            if (id !== undefined)
              ids.add(id)
            break
          }
        }
      }
      return ids
    }

    const rebuildReach = (): { readonly byPath: Map<string, Set<string>>, readonly counts: Map<string, number> } => {
      const byPath = new Map<string, Set<string>>()
      const counts = new Map<string, number>()
      for (const [path, usages] of state.usagesByFile) {
        const ids = reachedIdsOf(usages)
        if (ids.size === 0)
          continue
        byPath.set(path, ids)
        for (const id of ids)
          counts.set(id, (counts.get(id) ?? 0) + 1)
      }
      const cache = {
        usageRevision: state.usageRevision,
        byPath,
        counts,
      }
      reachedCache = cache
      state.clearReachInvalidation()
      return cache
    }

    const applyReachPath = (cache: { readonly byPath: Map<string, Set<string>>, readonly counts: Map<string, number> }, path: string, ids: Set<string>): void => {
      const previous = cache.byPath.get(path)
      if (previous) {
        for (const id of previous) {
          const count = (cache.counts.get(id) ?? 0) - 1
          if (count <= 0)
            cache.counts.delete(id)
          else
            cache.counts.set(id, count)
        }
      }
      if (ids.size > 0) {
        cache.byPath.set(path, ids)
        for (const id of ids)
          cache.counts.set(id, (cache.counts.get(id) ?? 0) + 1)
      }
      else {
        cache.byPath.delete(path)
      }
    }

    let pendingReachInvalidation = state.reachInvalidation
    const reachedLayers = (): ReadonlyMap<string, number> => {
      const invalidation = pendingReachInvalidation
      pendingReachInvalidation = undefined
      if (reachedCache && invalidation instanceof Set) {
        for (const path of invalidation)
          applyReachPath(reachedCache, path, reachedIdsOf(state.usagesByFile.get(path) ?? []))
        reachedCache.usageRevision = state.usageRevision
        state.clearReachInvalidation()
        return reachedCache.counts
      }
      if (!reachedCache || invalidation === 'all' || reachedCache.usageRevision !== state.usageRevision)
        return rebuildReach().counts
      return reachedCache.counts
    }

    /**
     * A message is unused when no call resolves to its layer in any project locale. What a dynamic, subtree, derived or
     * referenced spelling reaches is asked once per key, not once per layer.
     */
    const isUnusedAt = (key: KeyString, layer: UnusedLayer): boolean => !reachedLayers().has(unusedLayerId(key, layer))

    /** True when any layer of the key is read, which is what keeps an emptied array item rather than dropping it. */
    const anyUsed = (key: KeyString): boolean => {
      if (reachedBySpelling(key))
        return true
      const ids = reachedLayers()
      return unusedLayersOf(state, key).some(layer => ids.has(unusedLayerId(key, layer)))
    }

    updateRemoved(tombstones, anyUsed)
    updateUnused(state, allKeys, reachedBySpelling, isUnusedAt)
    state.clearDirtyUsageKeys()

    const activeCoverage = ensureCoverage(state, reference)
    const coverage = activeCoverage.value

    if (!cachedReach
      || cachedReach.resourceRevision !== state.resourceRevision
      || cachedReach.unknownVersion !== state.usageChangeVersions.unknown) {
      cachedReach = {
        resourceRevision: state.resourceRevision,
        unknownVersion: state.usageChangeVersions.unknown,
        value: dynamicReach(state.unknownUsages, options.namespaced()),
      }
    }
    const reach = cachedReach.value

    const currentVersions: DepVersions = {
      resource: state.resourceRevision,
      resourceKeySet: state.resourceKeySetRevision,
      usages: state.usageRevision,
      unused: unusedVersion,
      dynamic: state.usageChangeVersions.unknown,
      undefinedUsages: state.usageChangeVersions.undefined,
      hardStrings: state.hardStringsRevision,
      text: state.textRevision,
      coverage: activeCoverage.version,
      removed: removedVersion,
      history: state.historyRevision,
      reviews: state.reviewRevision,
    }

    const errorKey = `${state.resourceRevision}:${state.reviewRevision}:${state.scanErrorRevision}`
    let anyChanged = false
    let canPatchDiagnostics = hasDiagnostics
    if (errorKey !== lastErrorKey) {
      const nextErrors = errorDiagnostics(state)
      if (nextErrors.length > 0 || lastErrors.length > 0) {
        lastErrors = nextErrors
        anyChanged = true
        canPatchDiagnostics = false
      }
      lastErrorKey = errorKey
    }

    const fallbackCache = new Map<LocaleCode, LocaleCode[]>()
    const fallbacksOf = (locale: LocaleCode): readonly LocaleCode[] => {
      let chain = fallbackCache.get(locale)
      if (!chain) {
        chain = fallbackChain(state.fallbacks, locale)
        fallbackCache.set(locale, chain)
      }
      return chain
    }

    const removedDiags: Diagnostic[] = []
    const addedDiags: Diagnostic[] = []
    for (const entry of activeChecks) {
      const result = runCheckEntry(entry, state, snap, coverage, reach, currentVersions, fallbacksOf)
      if (result === undefined)
        continue
      anyChanged = true
      if (result === 'full') {
        canPatchDiagnostics = false
      }
      else if (canPatchDiagnostics) {
        for (const item of result.removed)
          removedDiags.push(item)
        for (const item of result.added)
          addedDiags.push(item)
      }
    }
    state.clearDirtyResourceKeys()
    state.clearDirtyUsageFiles()
    state.clearChangedResourcePaths()

    if (anyChanged || !hasDiagnostics) {
      mergeDiagnostics(canPatchDiagnostics, removedDiags, addedDiags)
      hasDiagnostics = true
    }

    memo = {
      revision: state.revision,
      diagnostics: lastDiagnostics,
      coverage,
      unused: unusedList(),
      unusedMessages: unusedRefs(),
      undefinedUsages: state.undefinedUsages,
    }
    return memo
  }

  return { analyze }
}
