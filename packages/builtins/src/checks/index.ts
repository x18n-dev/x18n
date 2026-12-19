import type { Check, CheckContext, DiagnosticInput, GlossaryEntry, KeyString, LocaleCode, Message, MessageChange, Placeholder, Plugin, ResolvedConfig, Resource, Usage } from '@x18n/core'
import { createPlaceholderComparer, ignoreLocaleOrigin, localeSpellingKey, resourceHosts } from '@x18n/core'
import { extractableHardStrings } from '../extractors'
import { prefixedCheckIds } from '../shared/check-ids'

function list(items: readonly string[]): string {
  return items.join(', ')
}

type CheckLayer = Pick<DiagnosticInput, 'file' | 'resource'>

function layerFields(layer: CheckLayer | undefined): CheckLayer {
  if (layer === undefined)
    return {}
  return {
    ...layer.file === undefined
      ? {}
      : { file: layer.file },
    ...layer.resource === undefined
      ? {}
      : { resource: layer.resource },
  }
}

function layerOfResource(resource: Resource): CheckLayer {
  const hosts = resourceHosts(resource)
  return {
    file: hosts[0],
    ...hosts.length > 1
      ? { resource: resource.id }
      : {},
  }
}

function messageFields(ctx: CheckContext, resourceId: string, file: string | undefined): CheckLayer {
  const resource = ctx.resources.find(item => item.id === resourceId)
  return resource === undefined
    ? (file === undefined
        ? {}
        : { file })
    : layerFields(layerOfResource(resource))
}

/** The layer of each resource, so a diagnostic about a message names its host and exact multi-host resource. */
function filesOf(ctx: CheckContext): ReadonlyMap<string, CheckLayer> {
  return new Map(ctx.resources.map(resource => [
    resource.id,
    layerOfResource(resource),
  ]))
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
  id: 'missing-key',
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

export const missingTranslation: Check = {
  id: 'missing-translation',
  defaultSeverity: 'warning',
  description: 'A source-locale key that target locales lack, or a plural form their language needs. One diagnostic per key, at the source entry.',
  * run(ctx) {
    const missing = new Map<KeyString, string[]>()
    for (const coverage of ctx.coverage()) {
      if (coverage.locale === ctx.sourceLocale)
        continue
      for (const key of coverage.missing) {
        const locales = missing.get(key) ?? []
        missing.set(key, locales)
        locales.push(coverage.locale)
      }
    }
    for (const [key, locales] of missing) {
      const other = ctx.formOf(key)?.keyOf('other')
      const source = ctx.message(key, ctx.sourceLocale) ?? (other === undefined
        ? undefined
        : ctx.message(other, ctx.sourceLocale))
      // A message of a component's own block stays in that file, in a block the plan inserts when it is missing.
      const resource = source === undefined
        ? undefined
        : ctx.resources.find(r => r.id === source.resource)
      const fields = resource === undefined
        ? {}
        : layerFields(layerOfResource(resource))
      yield {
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

export const staleTranslation: Check = {
  id: 'stale-translation',
  defaultSeverity: 'warning',
  description: 'A translation that last changed before its source message, by the history providers (git).',
  * run(ctx) {
    // A key can be stale in one layer and fresh in the other, so each layer is its own diagnostic.
    const global = new Set(ctx.keys())
    const layerKeys = new Map(ctx.layers().map(file => [
      file,
      new Set(ctx.keysOf(file)),
    ]))
    for (const coverage of ctx.coverage()) {
      for (const key of coverage.outdated) {
        const files: (string | undefined)[] = [
          ...global.has(key)
            ? [undefined]
            : [],
          ...[...layerKeys].filter(([, keys]) => keys.has(key)).map(([file]) => file),
        ]
        for (const file of files) {
          const source = ctx.history(key, ctx.sourceLocale, file)
          const target = ctx.history(key, coverage.locale, file)
          if (source === undefined || target === undefined || target.updatedAt >= source.updatedAt)
            continue
          const message = ctx.message(key, coverage.locale, file) ?? ctx.message(key, ctx.sourceLocale, file)
          const fields = message === undefined
            ? layerFields(file === undefined
                ? undefined
                : { file })
            : messageFields(ctx, message.resource, file)
          yield {
            key,
            ...fields,
            locale: coverage.locale,
            message: `"${key}" in ${coverage.locale} is older than ${ctx.sourceLocale} (source ${changed(source)}).`,
          }
        }
      }
    }
  },
}

export const reviewChangesRequested: Check = {
  id: 'review-changes-requested',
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
  id: 'empty-translation',
  incremental: true,
  defaultSeverity: 'warning',
  description: 'A message with an empty string value.',
  * run(ctx) {
    const hasFallback = new Set<string>()
    for (const locale of ctx.locales) {
      if (ctx.fallbacks(locale).length > 0)
        hasFallback.add(locale)
    }
    const files = filesOf(ctx)
    for (const message of ctx.messages()) {
      // An empty message in a locale with a fallback means "use the fallback".
      // An array item that a delete emptied is gone, not untranslated.
      if (message.value === '' && !hasFallback.has(message.locale) && !ctx.removed(message.key)) {
        yield {
          key: message.key,
          ...layerFields(files.get(message.resource)),
          locale: message.locale,
          message: `"${message.key}" is empty in ${message.locale}.`,
        }
      }
    }
  },
}

export const redundantTranslation: Check = {
  id: 'redundant-translation',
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
    ...layerFields(layer),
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

/** One diagnostic per locale where a key is defined more than once in one layer. */
function* duplicateConflicts(ctx: CheckContext, key: KeyString, file: string | undefined, paths: Map<string, string>): Generator<DiagnosticInput> {
  for (const locale of ctx.locales) {
    const copies = ctx.duplicates(key, locale, file)
    if (copies.length < 2)
      continue
    if (paths.size === 0) {
      for (const resource of ctx.resources)
        paths.set(resource.id, resource.path)
    }
    const files = [
      ...new Set(copies.map(m => paths.get(m.resource) ?? m.resource)),
    ]
    const fields = messageFields(ctx, copies[0]!.resource, file)
    yield {
      key,
      ...fields,
      locale,
      message: `"${key}" is defined ${copies.length} times in ${locale} (${list(files)}).`,
    }
  }
}

export const keyConflict: Check = {
  id: 'key-conflict',
  defaultSeverity: 'error',
  description: 'A key that is both a leaf and a parent, or is duplicated across files of one locale.',
  * run(ctx) {
    const keyList = ctx.keys()
    const keys = new Set(keyList)
    // Literal keys (`keySeparator: false`) have no parents, so `a` and `a.b` are two keys.
    const separator = ctx.config.keySeparator
    const sepLen = separator === false
      ? 0
      : separator.length
    const paths = new Map<string, string>()
    // A `file` layer key is a different message from the global one with the same spelling, so each layer is a group.
    for (const file of [
      undefined,
      ...ctx.layers(),
    ]) {
      for (const key of ctx.keysOf(file)) {
        if (file === undefined && separator !== false && sepLen > 0) {
          let pos = key.indexOf(separator)
          while (pos !== -1) {
            const parent = key.slice(0, pos)
            if (keys.has(parent))
              yield { key: parent, message: `"${parent}" is a message and also the parent of "${key}".` }
            pos = key.indexOf(separator, pos + sepLen)
          }
        }
        yield* duplicateConflicts(ctx, key, file, paths)
      }
    }
  },
}

export const localeCodeConflict: Check = {
  id: 'locale-code-conflict',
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
  id: 'unused-key',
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
function* placeholderConflicts(ctx: CheckContext, key: KeyString, file: string | undefined, compare: ReturnType<typeof createPlaceholderComparer>): Generator<DiagnosticInput> {
  const source = readMessage(ctx, key, ctx.sourceLocale, file)
  if (source?.locale !== ctx.sourceLocale || typeof source.value !== 'string')
    return
  const fields = messageFields(ctx, source.resource, file)
  for (const locale of ctx.locales) {
    if (locale === ctx.sourceLocale)
      continue
    const target = readMessage(ctx, key, locale, file)
    if (target?.locale !== locale || typeof target.value !== 'string' || target.value === '')
      continue
    const { missing, extra } = compare(source.value, target.value)
    if (!missing.length && !extra.length)
      continue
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
  id: 'placeholder-mismatch',
  incremental: true,
  defaultSeverity: 'error',
  description: 'Target value placeholders differ from the source value.',
  * run(ctx) {
    const compare = createPlaceholderComparer(ctx.placeholderSyntaxes, ctx.placeholders)
    for (const [key, file] of keysByLayer(ctx))
      yield* placeholderConflicts(ctx, key, file, compare)
  },
}

/** After the interpolation check of i18next-cli (MIT), src/linter.ts: https://github.com/i18next/i18next-cli */
export const paramMismatch: Check = {
  id: 'param-mismatch',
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

export const invalidSyntax: Check = {
  id: 'invalid-syntax',
  defaultSeverity: 'error',
  description: 'Message syntax errors (ICU, linked messages, nesting).',
  * run(ctx) {
    const hasValidators = ctx.placeholderSyntaxes.some(syntax => syntax.validate !== undefined)
    const hasLinked = ctx.placeholderSyntaxes.some(syntax => syntax.id === 'linked')
    if (!hasValidators && !hasLinked)
      return
    const cache = new Map<string | undefined, (key: string) => boolean>()
    const files = filesOf(ctx)
    for (const message of ctx.messages()) {
      if (typeof message.value !== 'string')
        continue
      const layer = files.get(message.resource)
      const file = layer?.file
      const input = (text: string): DiagnosticInput => ({
        key: message.key,
        ...layerFields(layer),
        locale: message.locale,
        message: text,
      })
      if (hasValidators) {
        for (const error of ctx.syntaxErrors(message.value))
          yield input(`"${message.key}" in ${message.locale}: ${error}.`)
      }
      if (hasLinked && message.value.includes('@')) {
        for (const placeholder of ctx.placeholders(message.value)) {
          if (placeholder.syntax === 'linked' && !keyExistsIn(ctx, cache, file)(placeholder.name))
            yield input(`"${message.key}" in ${message.locale}: linked message "${placeholder.name}" does not exist.`)
        }
      }
    }
  },
}

export const dynamicKey: Check = {
  id: 'dynamic-key',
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
  id: 'identical-to-source',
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
          ...layerFields(layer),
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
  id: 'key-style',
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
    for (const [key, file] of keysByLayer(ctx)) {
      const path = key.slice(key.indexOf(':') + 1)
      const segments = ctx.config.keySeparator === false
        ? [path]
        : path.split(ctx.config.keySeparator)
      const source = file === undefined
        ? undefined
        : ctx.message(key, ctx.sourceLocale, file)
      const layer = source === undefined
        ? layerFields(file === undefined
            ? undefined
            : { file })
        : messageFields(ctx, source.resource, file)
      if (rule && !segments.every(segment => rule.test(segment))) {
        yield {
          key,
          ...layer,
          message: `"${key}" is not ${String(ctx.options.case)} case.`,
        }
      }
      else if (pattern && !pattern.test(key)) {
        yield {
          key,
          ...layer,
          message: `"${key}" does not match ${pattern.source}.`,
        }
      }
    }
  },
}

export const hardString: Check = {
  id: 'hard-string',
  defaultSeverity: 'info',
  description: 'A hard-coded string that should probably be a message. On with `extract.autoDetect`.',
  * run(ctx) {
    if (!ctx.config.extract.autoDetect && ctx.config.checks['hard-string'] === undefined)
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

/**
 * A term as a whole word, so "Home" does not match "Homepage". A plain substring at edges in unspaced scripts,
 * and next to their letters, so "x18n" matches "x18n에".
 */
function wordPattern(term: string): RegExp {
  const after = endsUnspaced.test(term)
    ? ''
    : `(?!${spacedWordChar})`
  return new RegExp(`${wordStart(term)}${escapeRegExp(term)}${after}`, 'iu')
}

/** A form at the start of a word, so "datoen" matches "datoene" and the stem "bestillings" matches "bestillingssiden". */
function formPattern(form: string): RegExp {
  return new RegExp(`${wordStart(form)}${escapeRegExp(form)}`, 'iu')
}

/** Whether a value holds the word as a whole word, or one of its forms at the start of a word. */
function matcher(word: string, forms: readonly string[] = []): (value: string) => boolean {
  const patterns = [
    wordPattern(word),
    ...forms.map(formPattern),
  ]
  return value => patterns.some(pattern => pattern.test(value))
}

function* glossaryDiagnostics(ctx: Parameters<Check['run']>[0], entry: GlossaryEntry): Generator<DiagnosticInput> {
  const inSource = matcher(entry.term, entry.forms?.[ctx.sourceLocale])
  const targets = ctx.locales.flatMap((locale) => {
    const expected = entry.doNotTranslate ? entry.term : entry.translations?.[locale]
    return locale === ctx.sourceLocale || !expected
      ? []
      : [
          {
            locale,
            expected,
            inValue: matcher(expected, entry.forms?.[locale]),
          },
        ]
  })
  for (const [key, file] of keysByLayer(ctx)) {
    const sourceMessage = readMessage(ctx, key, ctx.sourceLocale, file)
    const source = sourceMessage?.locale === ctx.sourceLocale
      ? sourceMessage.value
      : undefined
    if (typeof source !== 'string' || !inSource(source))
      continue
    const fields = sourceMessage === undefined
      ? layerFields(file === undefined
          ? undefined
          : { file })
      : messageFields(ctx, sourceMessage.resource, file)
    for (const { locale, expected, inValue } of targets) {
      const target = readMessage(ctx, key, locale, file)
      const value = target?.locale === locale
        ? target.value
        : undefined
      if (typeof value !== 'string' || value === '' || inValue(value))
        continue
      yield {
        key,
        ...fields,
        locale,
        message: `"${key}" in ${locale} should use "${expected}" for "${entry.term}".`,
      }
    }
  }
}

export const glossary: Check = {
  id: 'glossary',
  incremental: true,
  defaultSeverity: 'warning',
  description: 'A glossary term translated differently from the glossary.',
  * run(ctx) {
    for (const entry of ctx.config.glossary)
      yield* glossaryDiagnostics(ctx, entry)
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
]

/** Every built-in check with its `recommended` severity. */
export function recommended(): Plugin {
  return { name: 'x18n:checks', checks: allChecks }
}
