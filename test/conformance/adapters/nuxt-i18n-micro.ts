import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { hasTranslationValue, interpolate, resolveTranslation, tokenize } from '@i18n-micro/core'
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
  placeholderSyntaxIds: ['braces'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    return {
      placeholders: microPlaceholders(message),
    }
  },
  create(fixture: Fixture): RuntimeInstance {
    const trees = new Map<string, Record<string, unknown>>()
    for (const locale of fixture.locales) {
      trees.set(locale, {
        ...(fixture.messages[locale] ?? {}),
      })
    }
    return {
      has(key, locale) {
        return hasTranslationValue(trees.get(locale), key)
      },
      render(query: RenderQuery): RenderResult {
        const tree = trees.get(query.locale)
        const value = resolveTranslation(tree, query.key)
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
