import type { Fixture, RenderQuery, RenderResult, RuntimeAdapter, RuntimeInstance } from './types'
import { FluentBundle, FluentResource } from '@fluent/bundle'
import { isRecord } from './shared'
import { packageVersion } from './version'

function collectVars(node: unknown, found: Set<string>): void {
  if (Array.isArray(node)) {
    for (const item of node)
      collectVars(item, found)
    return
  }
  if (!isRecord(node))
    return
  if (node.type === 'var' && typeof node.name === 'string')
    found.add(node.name)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'location' || key === 'span')
      continue
    if (typeof value === 'object' && value !== null)
      collectVars(value, found)
  }
}

function fluentPlaceholders(message: string): string[] {
  const resource = new FluentResource(`message = ${message}`)
  const found = new Set<string>()
  collectVars(resource.body, found)
  return [...found].sort()
}

function toFluentResource(messages: Readonly<Record<string, unknown>>): string {
  return Object.entries(messages)
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    .map(([key, value]) => `${key} = ${value}`)
    .join('\n')
}

function createBundle(locale: string, messages: Readonly<Record<string, unknown>>): FluentBundle {
  const bundle = new FluentBundle(locale)
  const errors = bundle.addResource(new FluentResource(toFluentResource(messages)))
  if (errors.length)
    throw new Error(`Fluent syntax errors for ${locale}: ${errors.map(String).join(', ')}`)
  return bundle
}

export const fluentAdapter: RuntimeAdapter = {
  id: 'fluent-vue',
  family: 'fluent',
  packageName: '@fluent/bundle',
  preset: 'fluent-vue',
  version: packageVersion('@fluent/bundle'),
  placeholderSyntaxIds: ['fluent'],
  supportsLocaleFallback: false,
  supportsSyntaxValidation: false,
  supportsPluralCategories: false,
  parseMessage(message) {
    try {
      return {
        placeholders: fluentPlaceholders(message),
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
  create(fixture: Fixture): RuntimeInstance {
    const bundles = new Map<string, FluentBundle>()
    for (const locale of fixture.locales) {
      try {
        bundles.set(locale, createBundle(locale, fixture.messages[locale] ?? {}))
      }
      catch {
        // A fixture message with syntax the bundle rejects counts as missing for this locale.
      }
    }
    return {
      has(key, locale) {
        return bundles.get(locale)?.hasMessage(key) ?? false
      },
      render(query: RenderQuery): RenderResult {
        const bundle = bundles.get(query.locale)
        const message = bundle?.getMessage(query.key)
        if (!bundle || !message || message.value === null) {
          return {
            text: query.key,
            missing: true,
          }
        }
        try {
          const args: Record<string, string | number> = {}
          for (const [key, value] of Object.entries(query.params ?? {})) {
            args[key] = value instanceof Date
              ? value.toISOString()
              : value
          }
          const text = bundle.formatPattern(message.value, args)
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
