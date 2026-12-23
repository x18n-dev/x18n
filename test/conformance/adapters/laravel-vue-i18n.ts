import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { I18n } from 'laravel-vue-i18n'
import { flattenMessages } from './shared'
import { packageVersion } from './version'

function colonPlaceholders(message: string): string[] {
  const names = new Set<string>()
  for (const match of message.matchAll(/(?<![\w:]):([a-z_]\w*)/gi)) {
    if (match[1])
      names.add(match[1])
  }
  return [...names].sort()
}

function hasKey(tree: Readonly<Record<string, string>> | undefined, key: string): boolean {
  if (!tree)
    return false
  return Object.hasOwn(tree, key) || Object.hasOwn(tree, key.replace(/\//g, '.'))
}

export const laravelVueI18nAdapter: RuntimeAdapter = {
  id: 'laravel-vue-i18n',
  family: 'colon',
  packageName: 'laravel-vue-i18n',
  preset: 'laravel-vue-i18n',
  version: packageVersion('laravel-vue-i18n'),
  placeholderSyntaxIds: ['x18n:colon'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage: message => ({
    placeholders: colonPlaceholders(message),
  }),
  create(fixture: ResolvedFixture): RuntimeInstance {
    const flattened = new Map<string, Record<string, string>>()
    for (const locale of fixture.locales)
      flattened.set(locale, flattenMessages(fixture.messages[locale] ?? {}))
    const fallback = typeof fixture.fallbackLocale === 'string'
      ? fixture.fallbackLocale
      : undefined
    const fallbackEnabled = fallback !== undefined
    I18n.loaded = []
    const instance = new I18n({
      lang: fixture.sourceLocale,
      fallbackLang: fallback ?? fixture.sourceLocale,
      fallbackMissingTranslations: fallbackEnabled,
      resolve: (lang: string) => flattened.get(lang) ?? {},
    })

    function activate(locale: string): void {
      instance.setOptions({ lang: locale })
      instance.loadLanguage(locale)
    }

    function found(locale: string, key: string): boolean {
      return hasKey(flattened.get(locale), key)
        || (fallbackEnabled && fallback !== locale && hasKey(flattened.get(fallback), key))
    }

    return {
      has(key, locale) {
        return hasKey(flattened.get(locale), key)
      },
      render(query: RenderQuery): RenderResult {
        activate(query.locale)
        const missing = !found(query.locale, query.key)
        try {
          const replacements = (query.params ?? {}) as never
          const count = Number(query.params?.count ?? 0)
          const text = query.choice
            ? String(instance.transChoice(query.key, count, replacements))
            : String(instance.trans(query.key, replacements))
          return {
            text,
            missing,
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
