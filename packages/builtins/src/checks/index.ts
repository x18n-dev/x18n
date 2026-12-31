import type { Check, CheckContext, DiagnosticInput, GlossaryEntry, KeyString, LocaleCode, Message, MessageChange, Placeholder, Plugin, ResolvedConfig, Resource, Usage } from '@x18n/core'
import { createPlaceholderComparer, ignoreLocaleOrigin, localeSpellingKey, resourceHosts } from '@x18n/core'
import { extractableHardStrings } from '../extractors'
import { prefixedCheckIds } from '../shared/check-ids'

function list(items: readonly string[]): string {
  return items.join(', ')
}

type CheckLayer = Pick<DiagnosticInput, 'file' | 'resource'>

const emptyLayer: CheckLayer = {}

function layerOfResource(resource: Resource): CheckLayer {
  const hosts = resourceHosts(resource)
  if (hosts[0] === undefined)
    return emptyLayer
  return hosts.length > 1
    ? { file: hosts[0], resource: resource.id }
    : { file: hosts[0] }
}

/** The layer of each resource, so a diagnostic about a message names its host and exact multi-host resource. */
function filesOf(ctx: CheckContext): ReadonlyMap<string, CheckLayer> {
  const map = new Map<string, CheckLayer>()
  for (const resource of ctx.resources)
    map.set(resource.id, layerOfResource(resource))
  return map
}

function lazyFilesOf(ctx: CheckContext): () => ReadonlyMap<string, CheckLayer> {
  let map: ReadonlyMap<string, CheckLayer> | undefined
  return () => map ??= filesOf(ctx)
}

function layerFor(files: ReadonlyMap<string, CheckLayer>, resourceId: string, file: string | undefined): CheckLayer {
  const layer = files.get(resourceId)
  if (layer !== undefined)
    return layer
  return file === undefined
    ? emptyLayer
    : { file }
}

/**
 * The message a call or a check reads through the project's resolution chain, so a check never compares a call against
 * another layer or locale than the call resolves to.
 */
function readMessage(ctx: CheckContext, key: KeyString, locale: LocaleCode, file: string | undefined): Message | undefined {
  return ctx.lookup(key, locale, file)
}

/** Every key with the layer that owns it: the shared layer first, then each file. */
function* keysByLayer(ctx: CheckContext): Generator<readonly [KeyString, string | undefined]> {
  for (const key of ctx.keys())
    yield [key, undefined]
  for (const file of ctx.layers()) {
    for (const key of ctx.keysOf(file))
      yield [key, file]
  }
}

function usageFile(usage: Pick<Usage, 'layer' | 'file'>): string | undefined {
  return usage.layer === 'file'
    ? usage.file
    : undefined
}

export const missingKey: Check = {
  id: prefixedCheckIds.missingKey,
  defaultSeverity: 'error',
  description: 'A usage whose key is not defined in the source locale.',
  * run(ctx) {
    for (const usage of ctx.undefinedUsages()) {
      const file = usageFile(usage)
      yield {
        key: usage.key,
        ...file === undefined
          ? {}
          : { file },
        locale: ctx.sourceLocale,
        location: { path: usage.path, range: usage.range },
        message: `"${usage.key}" is not defined in ${ctx.sourceLocale}.`,
        fixes: [
          {
            title: `Add "${usage.key}" to ${ctx.sourceLocale}`,
            // Only adds: `replace: false` skips the key, with a warning, where it would replace a message or other keys.
            level: 'safe',
            ops: [
              {
                type: 'set',
                key: usage.key!,
                locale: ctx.sourceLocale,
                value: usage.defaultValue ?? '',
                ...file === undefined
                  ? {}
                  : { file },
                replace: false,
              },
            ],
          },
        ],
      }
    }
  },
}

type KeyLayers = ReadonlyMap<KeyString, string | string[]>

interface LayerIndex {
  readonly hosts: ReadonlyMap<string, readonly string[]>
  readonly resources: ReadonlyMap<Resource['id'], string>
  readonly keys: KeyLayers
}

interface LayerMessages {
  readonly layers: ReadonlyMap<string, ReadonlyMap<KeyString, Message>>
  readonly sources: Map<string, Message | null>
  readonly owners: Map<KeyString, string[]>
}

function markKeyLayer(keys: Map<KeyString, string | string[]>, key: KeyString, layerId: string): void {
  const previous = keys.get(key)
  if (previous === undefined) {
    keys.set(key, layerId)
    return
  }
  if (typeof previous === 'string') {
    if (previous !== layerId)
      keys.set(key, [previous, layerId])
    return
  }
  if (!previous.includes(layerId))
    previous.push(layerId)
}

/** Every file layer host set and the layers that hold a key, without reading message values. */
function buildLayerIndex(ctx: CheckContext): LayerIndex {
  const hosts = new Map<string, readonly string[]>()
  const resources = new Map<Resource['id'], string>()
  for (const resource of ctx.resources) {
    if (resource.layer !== 'file')
      continue
    const list = [
      ...(resource.hosts ?? (resource.file === undefined
        ? []
        : [resource.file])),
    ].sort()
    if (list.length === 0)
      continue
    const id = `file:${list.join('\u0000')}`
    hosts.set(id, list)
    resources.set(resource.id, id)
  }
  const keys = new Map<KeyString, string | string[]>()
  for (const key of ctx.keys())
    markKeyLayer(keys, key, '')
  const keysByHost = new Map<string, readonly KeyString[]>()
  for (const [id, list] of hosts) {
    const host = list[0]!
    let found = keysByHost.get(host)
    if (!found) {
      found = ctx.keysOf(host)
      keysByHost.set(host, found)
    }
    for (const key of found)
      markKeyLayer(keys, key, id)
  }
  return {
    hosts,
    resources,
    keys,
  }
}

function layersOfKey(index: LayerIndex, key: KeyString): readonly string[] {
  const value = index.keys.get(key)
  return value === undefined
    ? []
    : typeof value === 'string'
      ? [value]
      : value
}

function sourceMessageOf(ctx: CheckContext, index: LayerIndex, messages: LayerMessages, layerId: string, key: KeyString): Message | undefined {
  const cacheKey = `${layerId}\u0000${key}`
  const cached = messages.sources.get(cacheKey)
  if (cached !== undefined)
    return cached ?? undefined
  let message: Message | undefined
  if (layerId === '') {
    message = ctx.duplicates(key, ctx.sourceLocale)[0]
  }
  else {
    const host = index.hosts.get(layerId)?.[0]
    if (host !== undefined)
      message = ctx.duplicates(key, ctx.sourceLocale, host).find(item => index.resources.get(item.resource) === layerId)
  }
  messages.sources.set(cacheKey, message ?? null)
  return message
}

function ownersOfKey(ctx: CheckContext, index: LayerIndex, messages: LayerMessages, key: KeyString): readonly string[] {
  const cached = messages.owners.get(key)
  if (cached)
    return cached
  const owners: string[] = []
  for (const layerId of layersOfKey(index, key)) {
    if (sourceMessageOf(ctx, index, messages, layerId, key))
      owners.push(layerId)
  }
  messages.owners.set(key, owners)
  return owners
}

/** Whether a layer resolves a key in the locale: its own host set first, then the shared layer, each through locale fallbacks. */
function layerHasMessage(ctx: CheckContext, layerId: string, index: LayerIndex, key: KeyString, locale: LocaleCode): boolean {
  if (layerId === '')
    return ctx.resolves(key, locale)
  const host = index.hosts.get(layerId)?.[0]
  if (host === undefined)
    return false
  const chain = [
    locale,
    ...ctx.fallbacks(locale),
  ]
  for (const at of chain) {
    const message = ctx.duplicates(key, at, host).find(item => index.resources.get(item.resource) === layerId)
    if (message && (at === locale || (message.value !== undefined && message.value !== '')))
      return true
  }
  for (const at of chain) {
    const message = ctx.duplicates(key, at)[0]
    if (message && (at === locale || (message.value !== undefined && message.value !== '')))
      return true
  }
  return false
}

/** The keys a locale needs from one layer: the layer's source keys plus the plural forms of its derived keys. */
function expectedLayerKeys(ctx: CheckContext, sourceKeys: readonly KeyString[], layerId: string, locale: LocaleCode, hasDerived: boolean, layerHas: (layerId: string, key: KeyString, locale: LocaleCode) => boolean): readonly KeyString[] {
  if (!hasDerived)
    return sourceKeys
  const info = ctx.localeInfo(locale)
  const keys = new Set<KeyString>()
  for (const key of sourceKeys) {
    const form = ctx.formOf(key)
    if (!form || layerHas(layerId, key, locale))
      keys.add(key)
    if (!form)
      continue
    const allowed = form.type === 'ordinal'
      ? info.ordinalCategories
      : info.pluralCategories
    const required = form.type === 'ordinal'
      ? info.requiredOrdinalCategories
      : info.requiredPluralCategories
    for (const category of required) {
      if (category === 'other' || allowed.includes(category))
        keys.add(form.keyOf(category))
    }
  }
  return [...keys].sort()
}

function layerMissingKeys(ctx: CheckContext, sourceKeys: readonly KeyString[], layerId: string, targets: readonly LocaleCode[], hasDerived: boolean, layerHas: (layerId: string, key: KeyString, locale: LocaleCode) => boolean): Map<KeyString, LocaleCode[]> {
  const missing = new Map<KeyString, LocaleCode[]>()
  for (const locale of targets) {
    for (const key of expectedLayerKeys(ctx, sourceKeys, layerId, locale, hasDerived, layerHas)) {
      if (layerHas(layerId, key, locale))
        continue
      let locales = missing.get(key)
      if (!locales) {
        locales = []
        missing.set(key, locales)
      }
      locales.push(locale)
    }
  }
  return missing
}

function buildLayerMessages(ctx: CheckContext, index: LayerIndex): LayerMessages {
  const layers = new Map<string, Map<KeyString, Message>>()
  const messages: LayerMessages = {
    layers,
    sources: new Map(),
    owners: new Map(),
  }
  for (const key of index.keys.keys()) {
    if (ctx.removed(key))
      continue
    for (const layerId of layersOfKey(index, key)) {
      const message = sourceMessageOf(ctx, index, messages, layerId, key)
      if (!message)
        continue
      let source = layers.get(layerId)
      if (!source) {
        source = new Map()
        layers.set(layerId, source)
      }
      if (!source.has(key))
        source.set(key, message)
    }
  }
  return messages
}

function addMissing(byLayer: Map<string, Map<KeyString, LocaleCode[]>>, layerId: string, key: KeyString, locale: LocaleCode): void {
  let keys = byLayer.get(layerId)
  if (!keys) {
    keys = new Map()
    byLayer.set(layerId, keys)
  }
  let locales = keys.get(key)
  if (!locales) {
    locales = []
    keys.set(key, locales)
  }
  if (!locales.includes(locale))
    locales.push(locale)
}

function coverageMissing(ctx: CheckContext, targets: readonly LocaleCode[]): { readonly sets: ReadonlyMap<LocaleCode, ReadonlySet<KeyString>>, readonly aggregate: ReadonlyMap<KeyString, readonly LocaleCode[]> } {
  const sets = new Map<LocaleCode, Set<KeyString>>()
  const aggregate = new Map<KeyString, LocaleCode[]>()
  for (const coverage of ctx.coverage()) {
    if (!targets.includes(coverage.locale))
      continue
    sets.set(coverage.locale, new Set(coverage.missing))
    for (const key of coverage.missing) {
      let locales = aggregate.get(key)
      if (!locales) {
        locales = []
        aggregate.set(key, locales)
      }
      locales.push(coverage.locale)
    }
  }
  return {
    sets,
    aggregate,
  }
}

/** Keys missing per layer: coverage settles single-layer keys; overlapping keys ask each layer. */
function missingFromCoverage(ctx: CheckContext, index: LayerIndex, messages: LayerMessages, targets: readonly LocaleCode[], layerHas: (layerId: string, key: KeyString, locale: LocaleCode) => boolean): Map<string, Map<KeyString, LocaleCode[]>> {
  const byLayer = new Map<string, Map<KeyString, LocaleCode[]>>()
  const { sets, aggregate } = coverageMissing(ctx, targets)
  for (const [key, locales] of aggregate) {
    for (const layerId of ownersOfKey(ctx, index, messages, key)) {
      for (const locale of locales)
        addMissing(byLayer, layerId, key, locale)
    }
  }
  for (const [key, value] of index.keys) {
    if (typeof value === 'string')
      continue
    const owners = ownersOfKey(ctx, index, messages, key)
    for (const locale of targets) {
      if (sets.get(locale)?.has(key))
        continue
      for (const layerId of owners) {
        if (!layerHas(layerId, key, locale))
          addMissing(byLayer, layerId, key, locale)
      }
    }
  }
  return byLayer
}

function missingLayerDiagnostic(ctx: CheckContext, files: ReadonlyMap<string, CheckLayer>, source: Message | undefined, key: KeyString, locales: readonly LocaleCode[]): DiagnosticInput {
  // A message of a component's own block stays in that file, in a block the plan inserts when it is missing.
  const fields = source === undefined
    ? emptyLayer
    : files.get(source.resource) ?? emptyLayer
  return {
    key,
    ...fields,
    locale: ctx.sourceLocale,
    message: `"${key}" is missing in ${list(locales)}.`,
    fixes: [
      {
        title: `Add empty values in ${list(locales)}`,
        level: 'safe' as const,
        ops: locales.map(locale => ({
          type: 'set' as const,
          key,
          locale,
          value: '',
          ...fields.file === undefined
            ? {}
            : { file: fields.file },
        })),
      },
      ...source
        ? [
            {
              title: 'Copy the source value',
              level: 'safe' as const,
              ops: locales.map(locale => ({
                type: 'set' as const,
                key,
                locale,
                value: source.value,
                ...fields.file === undefined
                  ? {}
                  : { file: fields.file },
              })),
            },
          ]
        : [],
    ],
  }
}

export const missingTranslation: Check = {
  id: prefixedCheckIds.missingTranslation,
  defaultSeverity: 'warning',
  description: 'A source-locale key that target locales lack, or a plural form their language needs. One diagnostic per key and layer, at the source entry.',
  * run(ctx) {
    const targets = ctx.locales.filter(locale => locale !== ctx.sourceLocale)
    if (targets.length === 0)
      return
    const files = filesOf(ctx)
    const index = buildLayerIndex(ctx)
    const messages: LayerMessages = {
      layers: new Map(),
      sources: new Map(),
      owners: new Map(),
    }
    const has = (layerId: string, key: KeyString, locale: LocaleCode): boolean => layerHasMessage(ctx, layerId, index, key, locale)
    if (ctx.config.usage.derivedKeys.length > 0) {
      const layers = buildLayerMessages(ctx, index)
      for (const [layerId, source] of [
        ...layers.layers.entries(),
      ].sort(([a], [b]) => a.localeCompare(b))) {
        const sourceKeys = [
          ...source.keys(),
        ].sort()
        for (const [key, locales] of layerMissingKeys(ctx, sourceKeys, layerId, targets, true, has)) {
          const other = ctx.formOf(key)?.keyOf('other')
          const message = source.get(key) ?? (other === undefined
            ? undefined
            : source.get(other))
          yield missingLayerDiagnostic(ctx, files, message, key, locales)
        }
      }
      return
    }
    for (const [layerId, missing] of missingFromCoverage(ctx, index, messages, targets, has)) {
      for (const key of [
        ...missing.keys(),
      ].sort())
        yield missingLayerDiagnostic(ctx, files, sourceMessageOf(ctx, index, messages, layerId, key), key, missing.get(key)!)
    }
  },
}

function changed(change: MessageChange): string {
  if (!Number.isFinite(change.updatedAt))
    return 'changed locally'
  const revision = change.revision
    ? ` in ${change.revision.slice(0, 7)}`
    : ''
  return `changed ${new Date(change.updatedAt).toISOString().slice(0, 10)}${revision}`
}

function staleLayerDiagnostic(ctx: CheckContext, getFiles: () => ReadonlyMap<string, CheckLayer>, key: KeyString, locale: LocaleCode, file: string | undefined): DiagnosticInput | undefined {
  if (ctx.fresh(key, locale, file))
    return undefined
  const source = ctx.history(key, ctx.sourceLocale, file)
  const target = ctx.history(key, locale, file)
  if (source === undefined || target === undefined || target.updatedAt >= source.updatedAt)
    return undefined
  const message = ctx.message(key, locale, file) ?? ctx.message(key, ctx.sourceLocale, file)
  const fields = message === undefined
    ? (file === undefined
        ? emptyLayer
        : { file })
    : layerFor(getFiles(), message.resource, file)
  return {
    key,
    ...fields,
    locale,
    message: `"${key}" in ${locale} is older than ${ctx.sourceLocale} (source ${changed(source)}).`,
  }
}

export const staleTranslation: Check = {
  id: prefixedCheckIds.staleTranslation,
  defaultSeverity: 'warning',
  description: 'A translation that last changed before its source message, by the history providers (git).',
  * run(ctx) {
    const coverages = ctx.coverage()
    if (!coverages.some(coverage => coverage.outdated.length > 0))
      return
    // A key can be stale in one layer and fresh in the other, so each layer is its own diagnostic.
    const global = new Set(ctx.keys())
    const layerKeys = new Map(ctx.layers().map(file => [
      file,
      new Set(ctx.keysOf(file)),
    ]))
    const getFiles = lazyFilesOf(ctx)
    for (const coverage of coverages) {
      for (const key of coverage.outdated) {
        const files: (string | undefined)[] = [
          ...global.has(key)
            ? [undefined]
            : [],
          ...[...layerKeys].filter(([, keys]) => keys.has(key)).map(([file]) => file),
        ]
        for (const file of files) {
          const diagnostic = staleLayerDiagnostic(ctx, getFiles, key, coverage.locale, file)
          if (diagnostic)
            yield diagnostic
        }
      }
    }
  },
}

export const reviewChangesRequested: Check = {
  id: prefixedCheckIds.reviewChangesRequested,
  defaultSeverity: 'info',
  description: 'A message with an open "request change" review.',
  * run(ctx) {
    for (const thread of ctx.reviews({ open: true })) {
      if (thread.state !== 'changes-requested')
        continue
      const request = thread.comments.findLast(comment => comment.type === 'request-change')!
      const by = request.author?.name
        ? ` by ${request.author.name}`
        : ''
      yield {
        key: thread.key,
        ...thread.file === undefined
          ? {}
          : { file: thread.file },
        locale: thread.locale,
        message: `Change requested${by} for "${thread.key}" in ${thread.locale}${request.text
          ? `: ${request.text}`
          : '.'}`,
        fixes: [
          {
            title: 'Resolve the review',
            ops: [
              { type: 'resolve-review', id: request.id },
            ],
          },
        ],
      }
    }
  },
}

export const emptyTranslation: Check = {
  id: prefixedCheckIds.emptyTranslation,
  incremental: true,
  defaultSeverity: 'warning',
  description: 'A message with an empty string value.',
  * run(ctx) {
    const hasFallback = new Set<string>()
    for (const locale of ctx.locales) {
      if (ctx.fallbacks(locale).length > 0)
        hasFallback.add(locale)
    }
    const getFiles = lazyFilesOf(ctx)
    for (const message of ctx.messages()) {
      // An empty message in a locale with a fallback means "use the fallback".
      // An array item that a delete emptied is gone, not untranslated.
      if (message.value === '' && !hasFallback.has(message.locale) && !ctx.removed(message.key)) {
        yield {
          key: message.key,
          ...(getFiles().get(message.resource) ?? emptyLayer),
          locale: message.locale,
          message: `"${message.key}" is empty in ${message.locale}.`,
        }
      }
    }
  },
}

export const redundantTranslation: Check = {
  id: prefixedCheckIds.redundantTranslation,
  incremental: true,
  defaultSeverity: 'warning',
  description: 'A message in a locale with a fallback that equals the message it falls back to, so it can be removed.',
  * run(ctx) {
    const fallbacksByLocale = new Map<string, readonly string[]>()
    for (const locale of ctx.locales) {
      const chain = ctx.fallbacks(locale)
      if (chain.length > 0)
        fallbacksByLocale.set(locale, chain)
    }
    if (fallbacksByLocale.size === 0)
      return
    const files = filesOf(ctx)
    for (const message of ctx.messages()) {
      if (message.value === '')
        continue
      const chain = fallbacksByLocale.get(message.locale)
      const code = chain?.[0]
      if (code === undefined)
        continue
      const found = redundantMessage(ctx, message, files.get(message.resource), code)
      if (found)
        yield found
    }
  },
}

/** The diagnostic for a message that repeats the value of the locale it falls back to, or undefined when it differs. */
function redundantMessage(ctx: CheckContext, message: Message, layer: CheckLayer | undefined, code: LocaleCode): DiagnosticInput | undefined {
  const file = layer?.file
  const inherited = readMessage(ctx, message.key, code, file)
  if (!inherited || inherited.locale === message.locale || inherited.value === '')
    return undefined
  const same = typeof inherited.value === typeof message.value && typeof message.value !== 'object'
    ? inherited.value === message.value
    : JSON.stringify(inherited.value) === JSON.stringify(message.value)
  if (!same)
    return undefined
  return {
    key: message.key,
    ...(layer ?? emptyLayer),
    locale: message.locale,
    message: `"${message.key}" in ${message.locale} is the same as in ${inherited.locale}, which it falls back to.`,
    fixes: [
      {
        title: `Remove "${message.key}" from ${message.locale}`,
        level: 'unsafe',
        ops: [
          {
            type: 'delete',
            key: message.key,
            locales: [message.locale],
            ...file === undefined
              ? { layer: 'global' as const }
              : { file, resource: message.resource },
          },
        ],
      },
    ],
  }
}

function parentConflictDiagnostics(key: KeyString, keys: ReadonlySet<KeyString>, separator: string): DiagnosticInput[] {
  const out: DiagnosticInput[] = []
  const sepLen = separator.length
  let pos = key.indexOf(separator)
  while (pos !== -1) {
    const parent = key.slice(0, pos)
    if (keys.has(parent))
      out.push({ key: parent, message: `"${parent}" is a message and also the parent of "${key}".` })
    pos = key.indexOf(separator, pos + sepLen)
  }
  return out
}

function duplicateDiagnostics(
  ctx: CheckContext,
  key: KeyString,
  file: string | undefined,
  getPaths: () => ReadonlyMap<string, string>,
  getFiles: () => ReadonlyMap<string, CheckLayer>,
): DiagnosticInput[] {
  const out: DiagnosticInput[] = []
  for (const locale of ctx.locales) {
    const copies = ctx.duplicates(key, locale, file)
    if (copies.length < 2)
      continue
    const paths = getPaths()
    const files = [
      ...new Set(copies.map(m => paths.get(m.resource) ?? m.resource)),
    ]
    out.push({
      key,
      ...layerFor(getFiles(), copies[0]!.resource, file),
      locale,
      message: `"${key}" is defined ${copies.length} times in ${locale} (${list(files)}).`,
    })
  }
  return out
}

export const keyConflict: Check = {
  id: prefixedCheckIds.keyConflict,
  defaultSeverity: 'error',
  description: 'A key that is both a leaf and a parent, or is duplicated across files of one locale.',
  * run(ctx) {
    const keys = new Set(ctx.keys())
    // Literal keys (`keySeparator: false`) have no parents, so `a` and `a.b` are two keys.
    const separator = ctx.config.keySeparator
    const hasSep = separator !== false && separator.length > 0
    let paths: Map<string, string> | undefined
    const getPaths = (): ReadonlyMap<string, string> => {
      if (!paths) {
        paths = new Map()
        for (const resource of ctx.resources)
          paths.set(resource.id, resource.path)
      }
      return paths
    }
    const getFiles = lazyFilesOf(ctx)
    // A `file` layer key is a different message from the global one with the same spelling, so each layer is a group.
    for (const file of [
      undefined,
      ...ctx.layers(),
    ]) {
      const checkParents = file === undefined && hasSep
      for (const key of ctx.keysOf(file)) {
        if (checkParents) {
          for (const diag of parentConflictDiagnostics(key, keys, separator))
            yield diag
        }
        for (const diag of duplicateDiagnostics(ctx, key, file, getPaths, getFiles))
          yield diag
      }
    }
  },
}

export const localeCodeConflict: Check = {
  id: prefixedCheckIds.localeCodeConflict,
  defaultSeverity: 'warning',
  description: 'Locale codes that differ only in spelling, such as zh_CN and zh-CN.',
  * run(ctx) {
    const groups = new Map<string, string[]>()
    for (const locale of ctx.locales) {
      const id = localeSpellingKey(locale)
      const group = groups.get(id) ?? []
      groups.set(id, group)
      group.push(locale)
    }
    for (const group of groups.values()) {
      if (group.length > 1) {
        const resource = ctx.resources.find(r => r.locale === group[1])
        yield {
          locale: group[1],
          location: resource
            ? {
                path: resource.path,
                range: { start: 0, end: 0 },
              }
            : undefined,
          message: `Locale codes ${list(group)} differ only in spelling; they are separate locales.`,
        }
      }
    }
  },
}

/** A locale filter, naming the layer that set it when it is not the project's own config. */
function filterName(config: ResolvedConfig, key: 'locales' | 'ignoreLocales', locale: string): string {
  const origin = key === 'ignoreLocales'
    ? ignoreLocaleOrigin(config.origins, locale)
    : config.origins[key]
  if (origin === 'parent')
    return `"${key}" set in the root config`
  return origin?.startsWith('plugin:')
    ? `"${key}" set by the plugin ${origin.slice('plugin:'.length)}`
    : `"${key}"`
}

function isLocaleList(value: unknown): value is readonly string[] {
  if (!Array.isArray(value) || value.length === 0)
    return false
  for (const locale of value) {
    if (typeof locale !== 'string' || locale.length === 0)
      return false
  }
  return true
}

export const requiredLocales: Check = {
  id: prefixedCheckIds.requiredLocales,
  defaultSeverity: 'off',
  description: 'A required locale has no resource in the project or a filter excludes it.',
  * run(ctx) {
    const { locales } = ctx.options
    if (!isLocaleList(locales)) {
      yield { severity: 'error', message: 'Expected "locales" to be a non-empty array of non-empty strings.' }
      return
    }

    // ctx.locales includes the source locale even when it has no resource.
    const found = new Set(ctx.resources.map(resource => resource.locale))
    for (const locale of new Set(locales)) {
      const filters: string[] = []
      if (ctx.config.locales && !ctx.config.locales.includes(locale))
        filters.push(filterName(ctx.config, 'locales', locale))
      if (ctx.config.ignoreLocales.includes(locale))
        filters.push(filterName(ctx.config, 'ignoreLocales', locale))
      if (filters.length) {
        yield { locale, severity: 'error', message: `Required locale "${locale}" is excluded by ${filters.join(' and ')}.` }
      }
      else if (!found.has(locale)) {
        yield { locale, message: `No resource found for required locale "${locale}".` }
      }
    }
  },
}

export const unusedKey: Check = {
  id: prefixedCheckIds.unusedKey,
  defaultSeverity: 'warning',
  description: 'A key with no usage, after keysInUse, derived keys and dynamic prefixes.',
  * run(ctx) {
    if (!ctx.hasScanners)
      return
    for (const { key, file, hosts, resource, resourcePath } of ctx.unusedMessages()) {
      const fields: CheckLayer = {
        ...file === undefined
          ? {}
          : { file },
        ...resource === undefined
          ? {}
          : { resource },
      }
      yield {
        key,
        ...fields,
        message: file === undefined
          ? `"${key}" is not used.`
          : `"${key}" in ${file} is not used.`,
        fixes: [
          {
            title: file === undefined
              ? `Delete "${key}" in every locale`
              : `Delete "${key}" from ${file}`,
            // A scoped dynamic usage may still reach the key: `delete --unused` keeps it, so the fix is offered, not applied in bulk.
            level: ctx.dynamicUsages(key).length > 0
              ? undefined
              : 'unsafe',
            ops: [
              {
                type: 'delete',
                key,
                locales: 'all',
                ...file === undefined
                  ? { layer: 'global' as const }
                  : { file },
                ...hosts === undefined
                  ? {}
                  : { hosts },
                ...resourcePath === undefined
                  ? {}
                  : { resourcePath },
              },
            ],
          },
        ],
      }
    }
  },
}

/** The placeholder differences of one message against the source of its layer. */
function* placeholderConflicts(ctx: CheckContext, key: KeyString, file: string | undefined, compare: ReturnType<typeof createPlaceholderComparer>, getFiles: () => ReadonlyMap<string, CheckLayer>): Generator<DiagnosticInput> {
  const source = readMessage(ctx, key, ctx.sourceLocale, file)
  if (source?.locale !== ctx.sourceLocale || typeof source.value !== 'string')
    return
  let fields: CheckLayer | undefined
  for (const locale of ctx.locales) {
    if (locale === ctx.sourceLocale)
      continue
    const target = readMessage(ctx, key, locale, file)
    if (target?.locale !== locale || typeof target.value !== 'string' || target.value === '')
      continue
    const { missing, extra } = compare(source.value, target.value)
    if (!missing.length && !extra.length)
      continue
    fields ??= layerFor(getFiles(), source.resource, file)
    const parts = [
      missing.length
        ? `missing ${list(missing)}`
        : '',
      extra.length
        ? `unexpected ${list(extra)}`
        : '',
    ].filter(Boolean)
    yield {
      key,
      ...fields,
      locale,
      message: `"${key}" in ${locale} has different placeholders than ${ctx.sourceLocale}: ${parts.join('; ')}.`,
    }
  }
}

export const placeholderMismatch: Check = {
  id: prefixedCheckIds.placeholderMismatch,
  incremental: true,
  defaultSeverity: 'error',
  description: 'Target value placeholders differ from the source value.',
  * run(ctx) {
    const compare = createPlaceholderComparer(ctx.placeholderSyntaxes, ctx.placeholders)
    const getFiles = lazyFilesOf(ctx)
    for (const [key, file] of keysByLayer(ctx))
      yield* placeholderConflicts(ctx, key, file, compare, getFiles)
  },
}

/** After the interpolation check of i18next-cli (MIT), src/linter.ts: https://github.com/i18next/i18next-cli */
export const paramMismatch: Check = {
  id: prefixedCheckIds.paramMismatch,
  incremental: true,
  defaultSeverity: 'warning',
  description: 'A translate call whose params differ from the placeholders of the source message.',
  * run(ctx) {
    const options = new Set(ctx.config.usage.calls.flatMap(call => call.params?.options ?? []))
    const references = new Set(ctx.placeholderSyntaxes.filter(syntax => syntax.reference).map(syntax => syntax.id))
    const implicit = new Set(ctx.placeholderSyntaxes.flatMap(syntax => syntax.implicit ?? []))
    const sources = new Map<string, { used: Set<string>, nested: boolean } | null>()
    for (const usage of ctx.usages()) {
      if (!usage.params || usage.key === undefined || usage.dynamic !== false)
        continue
      const sourceId = `${usage.layer}\u0000${usage.file ?? ''}\u0000${usage.key}`
      let source = sources.get(sourceId)
      if (source === undefined) {
        const message = readMessage(ctx, usage.key, ctx.sourceLocale, usageFile(usage))
        if (typeof message?.value !== 'string') {
          sources.set(sourceId, null)
          continue
        }
        const found = ctx.placeholders(message.value)
        // `{{author.name}}` reads the `author` param.
        source = {
          used: new Set(found.filter(p => !references.has(p.syntax)).map(p => p.name.split('.')[0]!)),
          nested: found.some(p => references.has(p.syntax)),
        }
        sources.set(sourceId, source)
      }
      if (!source || source.used.size === 0)
        continue
      if (usage.params.length === 1 && source.used.size === 1 && source.used.has(usage.params[0]!))
        continue
      const missing = [...source.used].filter(name => !implicit.has(name) && !usage.params!.includes(name))
      // Unused params count only in a message with placeholders, and without nested messages (`$t(key)`), which may use any param.
      const extra = source.used.size === 0 || source.nested
        ? []
        : usage.params.filter(name => !source.used.has(name) && !options.has(name) && !implicit.has(name))
      if (missing.length || extra.length) {
        const parts = [
          missing.length
            ? `missing ${list(missing)}`
            : '',
          extra.length
            ? `unused ${list(extra)}`
            : '',
        ].filter(Boolean)
        yield {
          key: usage.key,
          location: { path: usage.path, range: usage.range },
          message: `The params of "${usage.key}" differ from its placeholders in ${ctx.sourceLocale}: ${parts.join('; ')}.`,
        }
      }
    }
  },
}

function keyExistsLookup(allKeys: () => readonly string[]): (key: string) => boolean {
  let keys: Set<string> | undefined
  let parents: Set<string> | undefined
  return (key: string): boolean => {
    if (!keys) {
      const all = allKeys()
      keys = new Set(all)
      parents = new Set()
      for (const k of all) {
        let pos = k.indexOf('.')
        while (pos !== -1) {
          parents.add(k.slice(0, pos))
          pos = k.indexOf('.', pos + 1)
        }
      }
    }
    return keys.has(key) || parents!.has(key)
  }
}

/** Key existence for one layer: a block message links to its own file's keys and the shared ones. */
function keyExistsIn(ctx: CheckContext, cache: Map<string | undefined, (key: string) => boolean>, file: string | undefined): (key: string) => boolean {
  let exists = cache.get(file)
  if (!exists) {
    exists = keyExistsLookup(file === undefined
      ? ctx.keys
      : () => [
          ...ctx.keys(),
          ...ctx.keysOf(file),
        ])
    cache.set(file, exists)
  }
  return exists
}

function linkedSyntaxDiagnostics(
  ctx: CheckContext,
  message: Message,
  value: string,
  cache: Map<string | undefined, (key: string) => boolean>,
  getFiles: () => ReadonlyMap<string, CheckLayer>,
): DiagnosticInput[] {
  const out: DiagnosticInput[] = []
  let layer: CheckLayer | undefined
  for (const placeholder of ctx.placeholders(value)) {
    if (placeholder.syntax !== 'x18n:linked')
      continue
    layer ??= getFiles().get(message.resource) ?? emptyLayer
    if (!keyExistsIn(ctx, cache, layer.file)(placeholder.name)) {
      out.push({
        key: message.key,
        ...layer,
        locale: message.locale,
        message: `"${message.key}" in ${message.locale}: linked message "${placeholder.name}" does not exist.`,
      })
    }
  }
  return out
}

export const invalidSyntax: Check = {
  id: prefixedCheckIds.invalidSyntax,
  defaultSeverity: 'error',
  description: 'Message syntax errors (ICU, linked messages, nesting).',
  * run(ctx) {
    const hasValidators = ctx.placeholderSyntaxes.some(syntax => syntax.validate !== undefined)
    const hasLinked = ctx.placeholderSyntaxes.some(syntax => syntax.id === 'x18n:linked')
    if (!hasValidators && !hasLinked)
      return
    const cache = new Map<string | undefined, (key: string) => boolean>()
    const getFiles = lazyFilesOf(ctx)
    for (const message of ctx.messages()) {
      const value = message.value
      if (typeof value !== 'string')
        continue
      if (hasValidators) {
        const errors = ctx.syntaxErrors(value)
        if (errors.length > 0) {
          const layer = getFiles().get(message.resource) ?? emptyLayer
          for (const error of errors) {
            yield {
              key: message.key,
              ...layer,
              locale: message.locale,
              message: `"${message.key}" in ${message.locale}: ${error}.`,
            }
          }
        }
      }
      if (hasLinked && value.includes('@')) {
        for (const diag of linkedSyntaxDiagnostics(ctx, message, value, cache, getFiles))
          yield diag
      }
    }
  },
}

export const dynamicKey: Check = {
  id: prefixedCheckIds.dynamicKey,
  incremental: true,
  defaultSeverity: 'off',
  description: 'A fully dynamic key that no check can follow.',
  * run(ctx) {
    for (const usage of ctx.usages()) {
      if (usage.dynamic === 'unknown') {
        yield {
          location: { path: usage.path, range: usage.range },
          message: `Dynamic key "${usage.raw}" cannot be checked.`,
        }
      }
    }
  },
}

// Skip rules after i18next-cli (MIT), status.checkIdentical: https://github.com/i18next/i18next-cli
/** A value that reads the same in every language: no letters once placeholders and tags are removed, a URL, an e-mail address, a short all-caps word or a do-not-translate glossary term. */
function staysTheSame(value: string, placeholders: readonly Placeholder[], terms: ReadonlySet<string>): boolean {
  const chars = value.split('')
  // Placeholders with sub-messages (`{count, plural, one {# item} other {# items}}`) keep their text.
  for (const placeholder of placeholders) {
    if (!/[^{]\{/.test(placeholder.text))
      chars.fill(' ', placeholder.range.start, placeholder.range.end)
  }
  const text = chars.join('').replace(/<[^>]*>/g, ' ').trim()
  const letters = text.match(/\p{L}/gu)?.length ?? 0
  if (!letters || terms.has(text.toLowerCase()))
    return true
  if (/^(?:https?:\/\/|www\.|mailto:)\S*$|^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/i.test(text))
    return true
  return letters <= 5 && !/\p{Ll}/u.test(text)
}

export const identicalToSource: Check = {
  id: prefixedCheckIds.identicalToSource,
  incremental: true,
  defaultSeverity: 'info',
  description: 'A target value that equals the source value, except values that stay the same in every language.',
  * run(ctx) {
    // `ctx.localeInfo` is cached; `parseLocaleInfo` builds `Intl` objects, and the analysis reruns on every edit.
    const language = ctx.localeInfo(ctx.sourceLocale).language
    const skipped = new Set(ctx.locales.filter(locale => locale === ctx.sourceLocale || (language !== undefined && ctx.localeInfo(locale).language === language)))
    const terms = new Set(ctx.config.glossary.filter(entry => entry.doNotTranslate).map(entry => entry.term.toLowerCase()))
    const files = filesOf(ctx)
    for (const message of ctx.messages()) {
      if (skipped.has(message.locale) || typeof message.value !== 'string' || message.value === '')
        continue
      const layer = files.get(message.resource)
      const file = layer?.file
      const source = readMessage(ctx, message.key, ctx.sourceLocale, file)
      if (source?.locale === ctx.sourceLocale && source.value === message.value && !staysTheSame(message.value, ctx.placeholders(message.value), terms)) {
        yield {
          key: message.key,
          ...(layer ?? emptyLayer),
          locale: message.locale,
          message: `"${message.key}" in ${message.locale} is the same as in ${ctx.sourceLocale}.`,
        }
      }
    }
  },
  * message(input) {
    const language = input.sourceLocaleInfo.language
    if (language !== undefined && input.localeInfo.language === language)
      return
    const terms = new Set(input.glossary.filter(entry => entry.doNotTranslate).map(entry => entry.term.toLowerCase()))
    if (input.value === input.source && !staysTheSame(input.value, input.placeholders(input.value), terms))
      yield { message: `The translation is the same as the ${input.sourceLocale} source.` }
  },
}

const caseRules: Readonly<Record<string, RegExp>> = {
  camel: /^[a-z][a-zA-Z0-9]*$/,
  snake: /^[a-z][a-z0-9_]*$/,
  kebab: /^[a-z][a-z0-9-]*$/,
  pascal: /^[A-Z][a-zA-Z0-9]*$/,
}

export const keyStyle: Check = {
  id: prefixedCheckIds.keyStyle,
  incremental: true,
  defaultSeverity: 'off',
  description: 'A key that does not match a naming rule (options: case, pattern).',
  * run(ctx) {
    const rule = typeof ctx.options.case === 'string'
      ? caseRules[ctx.options.case]
      : undefined
    const pattern = typeof ctx.options.pattern === 'string'
      ? new RegExp(ctx.options.pattern)
      : undefined
    if (!rule && !pattern)
      return
    const getFiles = lazyFilesOf(ctx)
    const layerOf = (key: KeyString, file: string | undefined): CheckLayer => {
      if (file === undefined)
        return emptyLayer
      const source = ctx.message(key, ctx.sourceLocale, file)
      return source === undefined
        ? { file }
        : layerFor(getFiles(), source.resource, file)
    }
    for (const [key, file] of keysByLayer(ctx)) {
      const path = key.slice(key.indexOf(':') + 1)
      const segments = ctx.config.keySeparator === false
        ? [path]
        : path.split(ctx.config.keySeparator)
      if (rule && !segments.every(segment => rule.test(segment))) {
        yield {
          key,
          ...layerOf(key, file),
          message: `"${key}" is not ${String(ctx.options.case)} case.`,
        }
      }
      else if (pattern && !pattern.test(key)) {
        yield {
          key,
          ...layerOf(key, file),
          message: `"${key}" does not match ${pattern.source}.`,
        }
      }
    }
  },
}

export const hardString: Check = {
  id: prefixedCheckIds.hardString,
  defaultSeverity: 'info',
  description: 'A hard-coded string that should probably be a message. On with `extract.autoDetect`.',
  * run(ctx) {
    if (!ctx.config.extract.autoDetect && ctx.config.checks['x18n:hard-string'] === undefined)
      return
    for (const hard of extractableHardStrings(ctx.config.extract, ctx.hardStrings(), ctx.text)) {
      yield {
        location: { path: hard.path, range: hard.range },
        message: `Hard-coded string "${hard.text}".`,
      }
    }
  },
}

// Scripts written without spaces between words (or, for Hangul, with particles attached),
// where letters next to a term do not mean it is part of a longer word.
const unspaced = '\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}'
const startsUnspaced = new RegExp(`^[${unspaced}]`, 'u')
const endsUnspaced = new RegExp(`[${unspaced}]$`, 'u')

// A letter or digit of a spaced script, which next to a term makes it part of a longer word.
const spacedWordChar = `(?![${unspaced}])[\\p{L}\\p{N}]`

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function wordStart(term: string): string {
  return startsUnspaced.test(term)
    ? ''
    : `(?<!${spacedWordChar})`
}

// Characters whose `.toLowerCase()` differs from another member of their Unicode `/iu` simple case-folding class
// (e.g. long s `ſ`/s, Greek final sigma `ς`/`σ`, micro `µ`/`μ`, dotted capital I `İ`). When neither the needle nor
// the value contains one, `valueLower.includes(needleLower)` is an exact superset of `/needle/iu`.
const ambiguousCaseFold = /[\u0345\u00B5\u0130\u017F\u0390-\u03FF\u1C80-\u1C88\u1E9B\u1FBE\u212A]/

const maxPatternCache = 10_000
const wordPatternCache = new Map<string, RegExp>()
const formPatternCache = new Map<string, RegExp>()

function cachedPattern(cache: Map<string, RegExp>, key: string, build: (key: string) => RegExp): RegExp {
  let pattern = cache.get(key)
  if (pattern === undefined) {
    if (cache.size >= maxPatternCache)
      cache.clear()
    pattern = build(key)
    cache.set(key, pattern)
  }
  return pattern
}

/**
 * A term as a whole word, so "Home" does not match "Homepage". A plain substring at edges in unspaced scripts,
 * and next to their letters, so "x18n" matches "x18n에".
 */
function wordPattern(term: string): RegExp {
  return cachedPattern(wordPatternCache, term, (value) => {
    const after = endsUnspaced.test(value)
      ? ''
      : `(?!${spacedWordChar})`
    return new RegExp(`${wordStart(value)}${escapeRegExp(value)}${after}`, 'iu')
  })
}

/** A form at the start of a word, so "datoen" matches "datoene" and the stem "bestillings" matches "bestillingssiden". */
function formPattern(form: string): RegExp {
  return cachedPattern(formPatternCache, form, value => new RegExp(`${wordStart(value)}${escapeRegExp(value)}`, 'iu'))
}

interface CompiledTerm {
  readonly lower: string
  readonly exactLower: boolean
  readonly pattern: RegExp
}

function compileMatcher(word: string, forms: readonly string[] = []): readonly CompiledTerm[] {
  const compiled: CompiledTerm[] = [
    {
      lower: word.toLowerCase(),
      exactLower: !ambiguousCaseFold.test(word),
      pattern: wordPattern(word),
    },
  ]
  for (const form of forms) {
    compiled.push({
      lower: form.toLowerCase(),
      exactLower: !ambiguousCaseFold.test(form),
      pattern: formPattern(form),
    })
  }
  return compiled
}

/** Whether a value holds the word as a whole word, or one of its forms at the start of a word. */
function matchesCompiled(terms: readonly CompiledTerm[], value: string, valueLower: string, valueExactLower: boolean): boolean {
  for (const { lower, exactLower, pattern } of terms) {
    if (valueExactLower && exactLower && !valueLower.includes(lower))
      continue
    if (pattern.test(value))
      return true
  }
  return false
}

interface CompiledGlossaryTarget {
  readonly locale: LocaleCode
  readonly expected: string
  readonly terms: readonly CompiledTerm[]
}

interface CompiledGlossaryEntry {
  readonly entry: GlossaryEntry
  readonly sourceTerms: readonly CompiledTerm[]
  readonly targets: readonly CompiledGlossaryTarget[]
}

function compileGlossaryEntries(ctx: CheckContext): CompiledGlossaryEntry[] {
  const active: CompiledGlossaryEntry[] = []
  for (const entry of ctx.config.glossary) {
    const targets: CompiledGlossaryTarget[] = []
    for (const locale of ctx.locales) {
      const expected = entry.doNotTranslate
        ? entry.term
        : entry.translations?.[locale]
      if (locale === ctx.sourceLocale || !expected)
        continue
      targets.push({
        locale,
        expected,
        terms: compileMatcher(expected, entry.forms?.[locale]),
      })
    }
    if (targets.length === 0)
      continue
    active.push({
      entry,
      sourceTerms: compileMatcher(entry.term, entry.forms?.[ctx.sourceLocale]),
      targets,
    })
  }
  return active
}

interface LoweredValue {
  readonly value: string
  readonly lower: string
  readonly exactLower: boolean
}

function readLoweredTarget(
  ctx: CheckContext,
  cache: Map<LocaleCode, LoweredValue | null>,
  key: KeyString,
  locale: LocaleCode,
  file: string | undefined,
): LoweredValue | null {
  let cached = cache.get(locale)
  if (cached === undefined) {
    const target = readMessage(ctx, key, locale, file)
    const value = target?.locale === locale
      ? target.value
      : undefined
    cached = typeof value === 'string' && value !== ''
      ? {
          value,
          lower: value.toLowerCase(),
          exactLower: !ambiguousCaseFold.test(value),
        }
      : null
    cache.set(locale, cached)
  }
  return cached
}

export const glossary: Check = {
  id: prefixedCheckIds.glossary,
  incremental: true,
  defaultSeverity: 'warning',
  description: 'A glossary term translated differently from the glossary.',
  * run(ctx) {
    if (ctx.config.glossary.length === 0)
      return
    const active = compileGlossaryEntries(ctx)
    if (active.length === 0)
      return
    const getFiles = lazyFilesOf(ctx)
    const targetCache = new Map<LocaleCode, LoweredValue | null>()
    for (const [key, file] of keysByLayer(ctx)) {
      const sourceMessage = readMessage(ctx, key, ctx.sourceLocale, file)
      const source = sourceMessage?.locale === ctx.sourceLocale
        ? sourceMessage.value
        : undefined
      if (typeof source !== 'string')
        continue
      const sourceLower = source.toLowerCase()
      const sourceExactLower = !ambiguousCaseFold.test(source)
      let fields: CheckLayer | undefined
      targetCache.clear()
      for (const { entry, sourceTerms, targets } of active) {
        if (!matchesCompiled(sourceTerms, source, sourceLower, sourceExactLower))
          continue
        for (const { locale, expected, terms } of targets) {
          const cached = readLoweredTarget(ctx, targetCache, key, locale, file)
          if (!cached || matchesCompiled(terms, cached.value, cached.lower, cached.exactLower))
            continue
          fields ??= layerFor(getFiles(), sourceMessage!.resource, file)
          yield {
            key,
            ...fields,
            locale,
            message: `"${key}" in ${locale} should use "${expected}" for "${entry.term}".`,
          }
        }
      }
    }
  },
}

export const typegenStale: Check = {
  id: prefixedCheckIds.typegenStale,
  defaultSeverity: 'error',
  description: 'The generated typegen file is out of date.',
  * run(ctx) {
    const result = ctx.typegen
    if (!result?.stale)
      return
    yield {
      message: `${result.path} is out of date. Run \`x18n typegen\` to update it.`,
      location: {
        path: result.path,
        range: { start: 0, end: 0 },
      },
    }
  },
}

export const allChecks: readonly Check[] = [
  missingKey,
  invalidSyntax,
  placeholderMismatch,
  paramMismatch,
  keyConflict,
  missingTranslation,
  staleTranslation,
  reviewChangesRequested,
  emptyTranslation,
  redundantTranslation,
  unusedKey,
  localeCodeConflict,
  requiredLocales,
  dynamicKey,
  identicalToSource,
  keyStyle,
  hardString,
  glossary,
  typegenStale,
]

/** Every built-in check with its `recommended` severity. */
export function recommended(): Plugin {
  return { name: 'x18n:checks', checks: allChecks }
}
