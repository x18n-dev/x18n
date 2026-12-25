import type { RenderQuery, RenderResult, ResolvedFixture, RuntimeAdapter, RuntimeInstance } from './types'
import Polyglot from 'node-polyglot'
import { flattenMessages } from './shared'
import { packageVersion } from './version'

// node-polyglot exposes `tokenRegex` at runtime, but @types/node-polyglot omits it.
interface InterpolatingPolyglot extends Polyglot {
  readonly tokenRegex: RegExp
}

function createPolyglot(locale: string, messages: Readonly<Record<string, unknown>>): InterpolatingPolyglot {
  return new Polyglot({
    locale,
    phrases: flattenMessages(messages),
    onMissingKey: key => key,
  }) as InterpolatingPolyglot
}

function polyglotPlaceholders(message: string): string[] {
  const instance = createPolyglot('en', {})
  const regex = instance.tokenRegex
  regex.lastIndex = 0
  const names = new Set<string>()
  for (;;) {
    const match = regex.exec(message)
    if (!match)
      break
    if (match[1])
      names.add(match[1])
  }
  return [...names].sort()
}

export const polyglotAdapter: RuntimeAdapter = {
  id: 'polyglot',
  family: 'polyglot',
  packageName: 'node-polyglot',
  preset: 'polyglot',
  version: packageVersion('node-polyglot'),
  placeholderSyntaxIds: ['x18n:percent-braces'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    return {
      placeholders: polyglotPlaceholders(message),
    }
  },
  create(fixture: ResolvedFixture): RuntimeInstance {
    const instances = new Map<string, InterpolatingPolyglot>()
    for (const locale of fixture.locales)
      instances.set(locale, createPolyglot(locale, fixture.messages[locale] ?? {}))
    return {
      has(key, locale) {
        return instances.get(locale)?.has(key) ?? false
      },
      render(query: RenderQuery): RenderResult {
        const instance = instances.get(query.locale)
        if (!instance) {
          return {
            text: '',
            missing: true,
            error: `Unknown locale ${query.locale}`,
          }
        }
        try {
          const text = String(instance.t(query.key, { ...query.params }))
          return {
            text,
            missing: !instance.has(query.key),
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
