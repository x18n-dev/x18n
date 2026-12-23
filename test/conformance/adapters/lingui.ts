import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import { setupI18n } from '@lingui/core'
import { parse } from '@messageformat/parser'
import { flattenMessages, isRecord } from './shared'
import { packageVersion } from './version'

function messageFormatPlaceholders(ast: unknown): string[] {
  const names = new Set<string>()
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node)
        visit(item)
      return
    }
    if (!isRecord(node))
      return
    if (typeof node.arg === 'string')
      names.add(node.arg)
    for (const [key, value] of Object.entries(node)) {
      if (key === 'ctx' || key === 'location')
        continue
      if (typeof value === 'object' && value !== null)
        visit(value)
    }
  }
  visit(ast)
  return [...names].sort()
}

export const linguiAdapter: RuntimeAdapter = {
  id: 'lingui',
  family: 'icu',
  packageName: '@lingui/core',
  preset: 'lingui',
  version: packageVersion('@lingui/core'),
  placeholderSyntaxIds: ['x18n:icu'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: true,
  supportsPluralCategories: true,
  parseMessage(message) {
    try {
      return {
        placeholders: messageFormatPlaceholders(parse(message)),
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
  create(fixture: ResolvedFixture): RuntimeInstance {
    const messages: Record<string, Record<string, string>> = {}
    for (const locale of fixture.locales)
      messages[locale] = flattenMessages(fixture.messages[locale] ?? {})
    const i18n = setupI18n({
      locale: fixture.sourceLocale,
      messages,
    })
    return {
      has(key, locale) {
        i18n.activate(locale)
        return Object.hasOwn(i18n.messages, key)
      },
      render(query: RenderQuery): RenderResult {
        i18n.activate(query.locale)
        const missing = !Object.hasOwn(i18n.messages, query.key)
        try {
          const text = String(i18n._(query.key, query.params))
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
