import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { formatters, I18nManager } from '@adonisjs/i18n'
import { parse } from '@formatjs/icu-messageformat-parser'
import { icuPlaceholders } from './icu'
import { flattenMessages } from './shared'
import { packageVersion } from './version'

export const adonisjsAdapter: RuntimeAdapter = {
  id: 'adonisjs',
  family: 'icu',
  packageName: '@adonisjs/i18n',
  preset: 'adonisjs',
  version: packageVersion('@adonisjs/i18n'),
  placeholderSyntaxIds: ['x18n:icu'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: true,
  supportsPluralCategories: true,
  parseMessage(message) {
    try {
      return {
        placeholders: icuPlaceholders(parse(message)),
        valid: true,
      }
    }
    catch {
      return {
        placeholders: [],
        valid: false,
      }
    }
  },
  async create(fixture: ResolvedFixture): Promise<RuntimeInstance> {
    const translations: Record<string, Record<string, string>> = {}
    for (const locale of fixture.locales) {
      const named = Object.fromEntries(Object.entries(fixture.namespaces?.[locale] ?? {}).flatMap(([namespace, tree]) => Object.entries(flattenMessages(tree, namespace))))
      translations[locale] = {
        ...flattenMessages(fixture.messages[locale] ?? {}),
        ...named,
      }
    }
    const fallback = typeof fixture.fallbackLocale === 'string'
      ? fixture.fallbackLocale
      : undefined
    const fallbackLocales = fallback === undefined
      ? undefined
      : Object.fromEntries(fixture.locales
          .filter(locale => locale !== fallback)
          .map(locale => [locale, fallback]))
    const formatter = await formatters.icu().resolver(null as never)
    const manager = new I18nManager({
      emit: () => {},
    } as never, {
      defaultLocale: fixture.sourceLocale,
      supportedLocales: [...fixture.locales],
      ...(fallbackLocales === undefined
        ? {}
        : { fallbackLocales }),
      formatter: formatter as never,
      loaders: [
        () => ({
          load: async () => translations,
        }),
      ],
    })
    await manager.loadTranslations()
    return {
      has(key, locale) {
        return manager.locale(locale).hasMessage(key)
      },
      render(query: RenderQuery): RenderResult {
        try {
          const i18n = manager.locale(query.locale)
          const text = String(i18n.t(
            query.key,
            query.params === undefined
              ? undefined
              : { ...query.params },
            query.defaultMessage,
          ))
          return {
            text,
            missing: !i18n.hasMessage(query.key),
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
