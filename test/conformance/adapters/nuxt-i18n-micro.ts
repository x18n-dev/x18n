import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { interpolate, tokenize, TranslationHelper } from '@i18n-micro/core'
import { packageVersion } from './version'

function microPlaceholders(message: string): string[] {
  const tokens = tokenize(message)
  const names = new Set<string>()
  for (let i = 1; i < tokens.length; i += 2) {
    const name = tokens[i]
    if (name)
      names.add(name)
  }
  return [...names].sort()
}

export const nuxtI18nMicroAdapter: RuntimeAdapter = {
  id: 'nuxt-i18n-micro',
  family: 'braces',
  packageName: '@i18n-micro/core',
  preset: 'nuxt-i18n-micro',
  version: packageVersion('@i18n-micro/core'),
  placeholderSyntaxIds: ['x18n:braces'],
  supportsLocaleFallback: true,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    return {
      placeholders: microPlaceholders(message),
    }
  },
  create(fixture: ResolvedFixture): RuntimeInstance {
    const helper = new TranslationHelper()
    const fallback = fixture.fallbackLocale || undefined
    for (const locale of fixture.locales) {
      const routes = fixture.routes?.[locale]
      const root = routes?.index ?? fixture.messages[locale] ?? {}
      helper.setTranslations(locale, root as never, 'index')
      for (const [route, tree] of Object.entries(routes ?? {})) {
        if (route !== 'index')
          helper.setTranslations(locale, tree as never, route)
      }
    }

    function lookupLocal(locale: string, route: string, key: string): unknown | null {
      const routes = route === 'index' || route === ''
        ? ['index']
        : [route, 'index']
      for (const name of routes) {
        const value = helper.getTranslation(locale, name, key)
        if (value !== null)
          return value
      }
      return null
    }

    function lookup(locale: string, route: string, key: string): unknown | null {
      const local = lookupLocal(locale, route, key)
      if (local !== null || !fallback || fallback === locale)
        return local
      return lookupLocal(fallback, route, key)
    }

    return {
      has(key, locale, options) {
        return lookupLocal(locale, options?.route ?? 'index', key) !== null
      },
      render(query: RenderQuery): RenderResult {
        const route = query.route || 'index'
        const value = lookup(query.locale, route, query.key)
        if (typeof value !== 'string') {
          return {
            text: query.key,
            missing: true,
          }
        }
        try {
          const params: Record<string, string | number> = {}
          for (const [key, param] of Object.entries(query.params ?? {})) {
            params[key] = param instanceof Date
              ? param.toISOString()
              : param
          }
          const text = interpolate(value, params)
          return {
            text,
            missing: false,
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
