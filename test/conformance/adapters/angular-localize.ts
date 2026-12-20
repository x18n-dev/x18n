import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { clearTranslations, ɵcomputeMsgId as computeMsgId, loadTranslations, ɵ$localize as localize } from '@angular/localize'
import { flattenMessages } from './shared'
import { packageVersion } from './version'

Reflect.set(globalThis, '$localize', localize)

function angularPlaceholders(message: string): string[] {
  const names = new Set<string>()
  for (const match of message.matchAll(/\{\$([A-Z][A-Z0-9_]*)\}/g)) {
    if (match[1])
      names.add(match[1])
  }
  return [...names].sort()
}

function templateOf(message: string): TemplateStringsArray {
  return Object.assign([message], {
    raw: [message],
  }) as TemplateStringsArray
}

export const angularLocalizeAdapter: RuntimeAdapter = {
  id: 'angular-localize',
  family: 'angular',
  packageName: '@angular/localize',
  preset: 'angular-localize',
  version: packageVersion('@angular/localize'),
  placeholderSyntaxIds: ['angular'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage: message => ({
    placeholders: angularPlaceholders(message),
  }),
  create(fixture: ResolvedFixture): RuntimeInstance {
    const flattened = new Map<string, Record<string, string>>()
    for (const locale of fixture.locales)
      flattened.set(locale, flattenMessages(fixture.messages[locale] ?? {}))

    return {
      has(key, locale) {
        return Object.hasOwn(flattened.get(locale) ?? {}, key)
      },
      render(query: RenderQuery): RenderResult {
        const messages = flattened.get(query.locale) ?? {}
        if (!Object.hasOwn(messages, query.key)) {
          return {
            text: query.key,
            missing: true,
          }
        }
        try {
          clearTranslations()
          const translations: Record<string, string> = {}
          for (const [key, value] of Object.entries(messages))
            translations[computeMsgId(key)] = value
          loadTranslations(translations)
          const text = String(localize(templateOf(query.key)))
          clearTranslations()
          return {
            text,
            missing: false,
          }
        }
        catch (error) {
          clearTranslations()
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
