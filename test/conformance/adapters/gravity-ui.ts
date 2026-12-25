import type { KeysData, KeysetData, PluralValue } from '@gravity-ui/i18n'
import type { LookupOptions, RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { I18N } from '@gravity-ui/i18n'
import { isRecord } from './shared'
import { packageVersion } from './version'

const pluralForms = new Set([
  'zero',
  'one',
  'two',
  'few',
  'many',
  'other',
])

function isPluralValue(value: unknown): value is PluralValue {
  if (!isRecord(value))
    return false
  const entries = Object.entries(value)
  return entries.length > 0 && entries.every(([key, form]) => pluralForms.has(key) && typeof form === 'string')
}

function flattenGravityMessages(tree: unknown, prefix = '', out: KeysData = {}): KeysData {
  if (!isRecord(tree))
    return out
  for (const [key, value] of Object.entries(tree)) {
    const id = prefix
      ? `${prefix}.${key}`
      : key
    if (typeof value === 'string' || isPluralValue(value))
      out[id] = value
    else if (isRecord(value))
      flattenGravityMessages(value, id, out)
  }
  return out
}

function gravityPlaceholders(message: string): string[] {
  const i18n = new I18N()
  i18n.setLang('en')
  i18n.registerKeysets('en', {
    default: { message },
  })
  const names = new Set<string>()
  const params = new Proxy({}, {
    get(_target, prop) {
      if (typeof prop === 'string')
        names.add(prop)
      return typeof prop === 'string'
        ? `PROBE_${prop}`
        : undefined
    },
    getOwnPropertyDescriptor(_target, prop) {
      if (typeof prop === 'string')
        names.add(prop)
      return { configurable: true, enumerable: true, value: `PROBE_${String(prop)}` }
    },
  })
  i18n.i18n('default', 'message', params)
  return [...names].sort()
}

function keysetsOf(fixture: ResolvedFixture, locale: string): KeysetData {
  const groups = fixture.keysets?.[locale]
  const keysets: KeysetData = {
    default: flattenGravityMessages(fixture.messages[locale] ?? {}),
  }
  if (groups) {
    for (const [name, tree] of Object.entries(groups))
      keysets[name] = flattenGravityMessages(tree)
  }
  return keysets
}

export const gravityUiAdapter: RuntimeAdapter = {
  id: 'gravity-ui-i18n',
  family: 'gravity',
  packageName: '@gravity-ui/i18n',
  preset: 'gravity-ui-i18n',
  version: packageVersion('@gravity-ui/i18n'),
  placeholderSyntaxIds: ['x18n:double-braces'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    return {
      placeholders: gravityPlaceholders(message),
    }
  },
  create(fixture: ResolvedFixture): RuntimeInstance {
    const fallback = fixture.fallbackLocale || undefined
    const i18n = new I18N({
      ...(fallback
        ? { fallbackLang: fallback }
        : {}),
    })
    for (const locale of fixture.locales)
      i18n.registerKeysets(locale, keysetsOf(fixture, locale))
    return {
      has(key: string, locale: string, lookup: LookupOptions = {}) {
        return i18n.has(lookup.keyset ?? 'default', key, locale)
      },
      render(query: RenderQuery): RenderResult {
        const keyset = query.keyset ?? 'default'
        try {
          const direct = i18n.has(keyset, query.key, query.locale)
          const inherited = fallback !== undefined && fallback !== query.locale && i18n.has(keyset, query.key, fallback)
          i18n.setLang(query.locale)
          const text = String(i18n.i18n(keyset, query.key, { ...query.params }))
          return {
            text,
            missing: !direct && !inherited,
          }
        }
        catch (error) {
          return {
            text: '',
            missing: true,
            ...(error instanceof Error
              ? { error: error.message }
              : {}),
          }
        }
      },
    }
  },
}
