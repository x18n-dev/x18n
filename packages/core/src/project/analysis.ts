import type { X18nError } from '../errors'
import type { PluginRegistry } from '../plugins'
import type { CheckSetting, ResolvedConfig } from '../types/config'
import type { Diagnostic, JsonObject, KeyString, LocaleCode, LocaleInfo, Message, MessageState, MessageTree, NodeRange, Placeholder, Resource, Severity, Usage } from '../types/model'
import type { Check, CheckContext, DiagnosticInput, LocaleCoverage, MessageChange, PluralForm, ScanResult } from '../types/plugin'
import type { Analysis } from '../types/project'
import { keyJoiner, keyMatcher } from '../keys'
import { fallbackChain } from '../locale'
import { isOutdated } from './history'
import { dynamicReach } from './unused'
import { categoriesOf } from './usages'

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
  readonly parents: ReadonlySet<KeyString>
  /** The keys of the nodes that are arrays. */
  readonly arrays: ReadonlySet<KeyString>
  readonly usages: () => readonly Usage[]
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
  readonly history: (key: KeyString, locale: LocaleCode) => MessageChange | undefined
  /** Targets the review records mark as written against the current source value. */
  readonly fresh: (key: KeyString, locale: LocaleCode) => boolean
  readonly reviews: CheckContext['reviews']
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
  /** Whether keys carry a namespace; a scoped dynamic usage reaches only keys of its namespace. */
  readonly namespaced: () => boolean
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
function expectedKeys(state: AnalyzerState, options: AnalyzerOptions, reference: readonly KeyString[], locale: LocaleCode, hasDerived: boolean): readonly KeyString[] {
  if (!hasDerived)
    return reference
  const info = options.localeInfo(locale)
  const keys = new Set<KeyString>()
  for (const key of reference) {
    const form = options.formOf(key)
    if (!form || state.messages.get(key)?.has(locale))
      keys.add(key)
    form && categoriesOf(info, form.type, true).forEach(category => keys.add(form.keyOf(category)))
  }
  return [...keys].sort()
}

function computeCoverage(state: AnalyzerState, options: AnalyzerOptions, sourceKeys: readonly KeyString[], removed: ReadonlySet<KeyString>, hasDerived: boolean): LocaleCoverage[] {
  const { messages, sourceLocale } = state
  const hasRemoved = removed.size > 0
  return state.locales.map((locale) => {
    // An item that a delete emptied is gone in every locale, so it is not part of the count either.
    const expected = expectedKeys(state, options, sourceKeys, locale, hasDerived)
    const reference = hasRemoved
      ? expected.filter(key => !removed.has(key))
      : expected
    const chain = fallbackChain(state.fallbacks, locale)
    const hasFallbacks = chain.length > 0
    // A variant holds overrides only: what its fallbacks have is inherited, not missing.
    const inherited = (key: KeyString): boolean => hasFallbacks && chain.some((code) => {
      const value = messages.get(key)?.get(code)?.[0]?.value
      return value !== undefined && value !== ''
    })
    const missing: KeyString[] = []
    const empty: KeyString[] = []
    const outdated: KeyString[] = []
    const needsReview: KeyString[] = []
    const reviewed: KeyString[] = []
    const checkOutdated = locale !== sourceLocale
    for (const key of reference) {
      const message = messages.get(key)?.get(locale)?.[0]
      const value = message?.value
      if (value === undefined || value === '') {
        if (inherited(key))
          continue
        (value === undefined
          ? missing
          : empty).push(key)
        continue
      }
      if (checkOutdated && isOutdated(state.history(key, sourceLocale), state.history(key, locale)) && !state.fresh(key, locale))
        outdated.push(key)
      if (message?.state === 'needs-review')
        needsReview.push(key)
      else if (message?.state === 'reviewed')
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
  })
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

function compareDiagnostics(a: Diagnostic, b: Diagnostic): number {
  const pa = a.location?.path ?? ''
  const pb = b.location?.path ?? ''
  if (pa !== pb)
    return pa.localeCompare(pb)
  const diff = (a.location?.range.start ?? 0) - (b.location?.range.start ?? 0)
  if (diff !== 0)
    return diff
  return a.code === b.code
    ? 0
    : a.code.localeCompare(b.code)
}

interface ResourceSnapshot {
  readonly revision: number
  readonly sourceKeys: readonly KeyString[]
  readonly allKeys: readonly KeyString[]
  readonly reference: readonly KeyString[]
  readonly tombstones: ReadonlySet<KeyString>
  readonly referenced: ReadonlySet<KeyString>
  readonly resourcePaths: ReadonlyMap<string, string>
  readonly resources: readonly Resource[]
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
}

interface DepVersions {
  readonly resource: number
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
}

function cacheValid(cached: CachedCheck, current: DepVersions): boolean {
  if (cached.versions.resource !== current.resource)
    return false
  const { deps, versions } = cached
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

function collectDiagnostics(
  check: Check,
  level: Severity,
  inputs: Iterable<DiagnosticInput>,
  config: ResolvedConfig,
  state: AnalyzerState,
  resourcePaths: ReadonlyMap<string, string>,
  formOf: (key: KeyString) => PluralForm | undefined,
  ignored: (key: KeyString) => boolean,
): Diagnostic[] {
  const out: Diagnostic[] = []
  for (const item of inputs) {
    if (item.key !== undefined && ignored(item.key))
      continue
    const severity = config.strict && (item.severity ?? level) === 'warning'
      ? 'error'
      : item.severity ?? level
    let location = item.location
    if (!location && item.key !== undefined) {
      // A plural form only a target locale needs (`item_few`) sits at the source's `other` form.
      const byLocale = state.messages.get(item.key) ?? state.messages.get(formOf(item.key)?.keyOf('other') ?? item.key)
      const found = byLocale?.get(item.locale ?? state.sourceLocale)?.[0] ?? byLocale?.get(state.sourceLocale)?.[0]
      if (found) {
        location = {
          path: resourcePaths.get(found.resource) ?? found.resource,
          range: found.range?.key ?? { start: 0, end: 0 },
        }
      }
    }
    out.push({
      code: check.id,
      severity,
      message: item.message,
      key: item.key,
      locale: item.locale,
      location,
      fixes: item.fixes ?? [],
    })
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

  const syntaxErrors = hasValidators
    ? (value: string): string[] => registry.placeholders.flatMap(syntax => syntax.validate?.(value) ?? [])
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
    readonly version: number
    readonly value: LocaleCoverage[]
  } | undefined
  let coverageCounter = 0
  let cachedReach: {
    readonly resourceRevision: number
    readonly unknownVersion: number
    readonly value: ReturnType<typeof dynamicReach>
  } | undefined

  let unusedSet: Set<KeyString> | undefined
  let unusedList: KeyString[] = []
  let unusedResourceRevision = -1
  let unusedHasScanners = false
  let unusedVersion = 0
  let removedSet: Set<KeyString> = new Set()
  let removedVersion = 0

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

  function getResourceSnapshot(state: AnalyzerState): ResourceSnapshot {
    if (resourceSnap && resourceSnap.revision === state.resourceRevision)
      return resourceSnap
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
    const resources: Resource[] = []
    for (const s of state.resources) {
      resourcePaths.set(s.resource.id, s.resource.path)
      resources.push(s.resource)
    }
    resourceSnap = {
      revision: state.resourceRevision,
      sourceKeys,
      allKeys,
      reference,
      tombstones,
      referenced: collectReferenced(messages, sourceLocale),
      resourcePaths,
      resources,
    }
    return resourceSnap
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

  function updateUnused(state: AnalyzerState, allKeys: readonly KeyString[], isUsed: (key: KeyString) => boolean): void {
    const hasScanners = state.hasScanners
    if (!unusedSet || unusedResourceRevision !== state.resourceRevision || unusedHasScanners !== hasScanners || state.structuralUsageChange) {
      const nextSet = new Set<KeyString>()
      const nextList: KeyString[] = []
      if (hasScanners) {
        for (const key of allKeys) {
          if (!isUsed(key) && !removedSet.has(key)) {
            nextSet.add(key)
            nextList.push(key)
          }
        }
      }
      unusedSet = nextSet
      unusedList = nextList
      unusedResourceRevision = state.resourceRevision
      unusedHasScanners = hasScanners
      unusedVersion++
      return
    }
    if (!hasScanners || state.dirtyUsageKeys.size === 0)
      return
    let changed = false
    const checkKey = (key: KeyString): void => {
      if (!state.messages.has(key))
        return
      const shouldBeUnused = !isUsed(key) && !removedSet.has(key)
      if (shouldBeUnused === unusedSet!.has(key))
        return
      if (shouldBeUnused)
        unusedSet!.add(key)
      else
        unusedSet!.delete(key)
      changed = true
    }
    for (const key of state.dirtyUsageKeys) {
      checkKey(key)
      if (hasDerived) {
        for (const d of state.derived.get(key) ?? [])
          checkKey(d)
      }
    }
    if (changed) {
      unusedList = [...unusedSet].sort()
      unusedVersion++
    }
  }

  function runCheckEntry(
    entry: { readonly check: Check, readonly level: Severity, readonly options: JsonObject },
    state: AnalyzerState,
    snap: ResourceSnapshot,
    coverage: LocaleCoverage[],
    reach: ReturnType<typeof dynamicReach>,
    currentVersions: DepVersions,
    fallbacksOf: (locale: LocaleCode) => readonly LocaleCode[],
  ): boolean {
    const { check, level, options: checkOptions } = entry
    const cached = checkCache.get(check.id)
    if (cached && cacheValid(cached, currentVersions))
      return false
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
    }
    const { messages, fileMessages, fileMessageByKey, sourceLocale, locales, hasScanners, undefinedUsages } = state
    const layerPaths = [
      ...fileMessages.keys(),
    ].sort()
    const messagesIn = (key: KeyString, locale: LocaleCode, file?: string): readonly Message[] =>
      (file === undefined
        ? messages.get(key)
        : fileMessages.get(file)?.get(key))?.get(locale) ?? []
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
      keys: () => snap.allKeys,
      keysOf: file => file === undefined
        ? [
            ...messages.keys(),
          ]
        : [
            ...fileMessages.get(file)?.keys() ?? [],
          ],
      layers: () => layerPaths,
      * messages(locale) {
        for (const table of [
          messages,
          ...fileMessages.values(),
        ]) {
          for (const byLocale of table.values()) {
            if (locale !== undefined) {
              const list = byLocale.get(locale)
              if (list)
                yield list[0]!
            }
            else {
              for (const list of byLocale.values())
                yield list[0]!
            }
          }
        }
      },
      message: (key, locale) => messages.get(key)?.get(locale)?.[0] ?? fileMessageByKey.get(key)?.get(locale)?.[0],
      duplicates: (key, locale, file) => messagesIn(key, locale, file),
      formOf: options.formOf,
      usages: () => {
        deps.usages = true
        return state.usages()
      },
      coverage: () => {
        deps.coverage = true
        return coverage
      },
      unused: () => {
        deps.unused = true
        return unusedList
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
      syntaxErrors: value => [
        ...syntaxErrors(value),
      ],
      localeInfo: options.localeInfo,
      text: (path) => {
        deps.text = true
        return options.text(path)
      },
      history: (key, locale) => {
        deps.history = true
        return state.history(key, locale)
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
    try {
      checkDiags = collectDiagnostics(check, level, check.run(ctx), config, state, snap.resourcePaths, options.formOf, ignored)
    }
    catch (error) {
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
    checkCache.set(check.id, {
      diagnostics: checkDiags,
      deps,
      versions: currentVersions,
    })
    return true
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

    const isUsed = (key: KeyString): boolean => {
      if (state.usagesByKey.has(key) || inUse(key) || referenced.has(key))
        return true
      if (state.subtreeKeys.size > 0 && getSubtrees().some(subtree => key.startsWith(subtree)))
        return true
      if (hasDerived && options.basesOf(key).some(base => state.usagesByKey.has(base) || inUse(base)))
        return true
      return state.prefixKeys.size > 0 && getPrefixes().some(prefix => key.startsWith(prefix))
    }

    updateRemoved(tombstones, isUsed)
    updateUnused(state, allKeys, isUsed)
    state.clearDirtyUsageKeys()

    if (!cachedCoverage
      || cachedCoverage.resourceRevision !== state.resourceRevision
      || cachedCoverage.historyRevision !== state.historyRevision
      || cachedCoverage.reviewRevision !== state.reviewRevision
      || cachedCoverage.removedVersion !== removedVersion) {
      cachedCoverage = {
        resourceRevision: state.resourceRevision,
        historyRevision: state.historyRevision,
        reviewRevision: state.reviewRevision,
        removedVersion,
        version: ++coverageCounter,
        value: computeCoverage(state, options, reference, removedSet, hasDerived),
      }
    }
    const coverage = cachedCoverage.value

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
      usages: state.usageRevision,
      unused: unusedVersion,
      dynamic: state.usageChangeVersions.unknown,
      undefinedUsages: state.usageChangeVersions.undefined,
      hardStrings: state.hardStringsRevision,
      text: state.textRevision,
      coverage: cachedCoverage.version,
      removed: removedVersion,
      history: state.historyRevision,
      reviews: state.reviewRevision,
    }

    const errorKey = `${state.resourceRevision}:${state.reviewRevision}:${state.scanErrorRevision}`
    let anyChanged = false
    if (errorKey !== lastErrorKey) {
      lastErrors = errorDiagnostics(state)
      lastErrorKey = errorKey
      anyChanged = true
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

    for (const entry of activeChecks) {
      if (runCheckEntry(entry, state, snap, coverage, reach, currentVersions, fallbacksOf))
        anyChanged = true
    }

    if (anyChanged || !hasDiagnostics) {
      const diagnostics: Diagnostic[] = [...lastErrors]
      for (const { check } of activeChecks) {
        const list = checkCache.get(check.id)?.diagnostics
        if (list)
          diagnostics.push(...list)
      }
      if (diagnostics.length > 1)
        diagnostics.sort(compareDiagnostics)
      lastDiagnostics = diagnostics
      hasDiagnostics = true
    }

    memo = {
      revision: state.revision,
      diagnostics: lastDiagnostics,
      coverage,
      unused: unusedList,
      undefinedUsages: state.undefinedUsages,
    }
    return memo
  }

  return { analyze }
}
