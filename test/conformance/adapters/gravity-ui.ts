import type { Fixture, LookupOptions, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { I18N } from '@gravity-ui/i18n'
import { flattenMessages } from './shared'
import { packageVersion } from './version'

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

function keysetsOf(fixture: Fixture, locale: string): Record<string, Record<string, string>> {
  const groups = fixture.keysets?.[locale]
  const keysets: Record<string, Record<string, string>> = {
    default: flattenMessages(fixture.messages[locale] ?? {}),
  }
  if (groups) {
    for (const [name, tree] of Object.entries(groups))
      keysets[name] = flattenMessages(tree)
  }
  return keysets
}

export const gravityUiAdapter: RuntimeAdapter = {
  id: 'gravity-ui-i18n',
  family: 'gravity',
  packageName: '@gravity-ui/i18n',
  preset: 'gravity-ui-i18n',
  version: packageVersion('@gravity-ui/i18n'),
  placeholderSyntaxIds: ['double-braces'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    return {
      placeholders: gravityPlaceholders(message),
    }
  },
  create(fixture: Fixture): RuntimeInstance {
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
